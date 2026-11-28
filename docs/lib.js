/*
MIT License

Copyright (c) 2026 shihaowei49-cloud contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/

const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const severities = new Set(['critical', 'safety', 'minor']);

function record(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value;
}

function array(value, label) {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array.`);
  return value;
}

function nonemptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a nonempty string.`);
  }
  return value.trim();
}

function timestamp(value, label) {
  const message = `${label} must be a valid UTC timestamp (YYYY-MM-DDTHH:mm:ss[.sss]Z).`;
  if (typeof value !== 'string') throw new TypeError(message);
  if (!utcTimestamp.test(value) || value.startsWith('0000')) throw new RangeError(message);

  const millis = Date.parse(value);
  const canonical = value.length === 20 ? `${value.slice(0, -1)}.000Z` : value;
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== canonical) {
    throw new RangeError(message);
  }
  return millis;
}

function key(truckId, id) {
  return JSON.stringify([truckId, id]);
}

function readShifts(schedule) {
  const shifts = new Map();
  for (const [index, row] of array(schedule, 'schedule').entries()) {
    const label = `schedule[${index}]`;
    const { truckId, shiftId, startsAt, opensAt } = record(row, label);
    const truck = nonemptyString(truckId, `${label}.truckId`);
    const shift = nonemptyString(shiftId, `${label}.shiftId`);
    const startTime = timestamp(startsAt, `${label}.startsAt`);
    const openTime = timestamp(opensAt, `${label}.opensAt`);
    if (openTime > startTime) throw new RangeError(`${label}.opensAt must be at or before startsAt.`);

    const shiftKey = key(truck, shift);
    if (shifts.has(shiftKey)) throw new RangeError(`${label} duplicates a scheduled truck-shift.`);
    shifts.set(shiftKey, {
      truckId: truck, shiftId: shift, startsAt, opensAt, startTime, openTime, checklists: [],
    });
  }
  return shifts;
}

function readChecklist(row, label) {
  const { truckId, shiftId, operator, checkedAt, defects = [] } = record(row, label);
  return {
    truckId: nonemptyString(truckId, `${label}.truckId`),
    shiftId: nonemptyString(shiftId, `${label}.shiftId`),
    operator: nonemptyString(operator, `${label}.operator`),
    checkedAt,
    defects: Array.from(array(defects, `${label}.defects`), (finding, index) => {
      const path = `${label}.defects[${index}]`;
      const { defectId, severity, description } = record(finding, path);
      if (!severities.has(severity)) {
        throw new RangeError(`${path}.severity must be critical, safety, or minor.`);
      }
      return {
        defectId: nonemptyString(defectId, `${path}.defectId`),
        severity,
        description: nonemptyString(description, `${path}.description`),
      };
    }),
  };
}

function collectFindings(checklists, shifts, cutoff) {
  const findings = new Map();
  const unmatchedChecklists = [];
  for (const [index, row] of array(checklists, 'checklists').entries()) {
    const label = `checklists[${index}]`;
    const checklist = readChecklist(row, label);
    const { truckId, shiftId, checkedAt, defects } = checklist;
    const checkedTime = timestamp(checkedAt, `${label}.checkedAt`);
    if (checkedTime > cutoff) continue;

    const shift = shifts.get(key(truckId, shiftId));
    if (shift) {
      let timing = 'on-time';
      if (checkedTime < shift.openTime) timing = 'early';
      if (checkedTime > shift.startTime) timing = 'late';
      shift.checklists.push({ ...checklist, timing });
    } else {
      unmatchedChecklists.push(checklist);
    }

    // Duplicate and out-of-window checklists still carry safety findings.
    for (const defect of defects) {
      if (defect.severity === 'minor') continue;
      const defectKey = key(truckId, defect.defectId);
      const previous = findings.get(defectKey);
      if (!previous || previous.checkedTime < checkedTime) {
        findings.set(defectKey, { ...defect, truckId, shiftId, checkedAt, checkedTime });
      }
    }
  }
  return { findings, unmatchedChecklists };
}

function applyCloseouts(closeouts, findings, cutoff) {
  for (const [index, row] of array(closeouts, 'closeouts').entries()) {
    const label = `closeouts[${index}]`;
    const { truckId, defectId, repairedAt, signedAt, supervisor } = record(row, label);
    const truck = nonemptyString(truckId, `${label}.truckId`);
    const defect = nonemptyString(defectId, `${label}.defectId`);
    // Draft records can omit any evidence field while the truck stays locked out.
    const repairTime = repairedAt == null ? null : timestamp(repairedAt, `${label}.repairedAt`);
    const signTime = signedAt == null ? null : timestamp(signedAt, `${label}.signedAt`);
    const signer = supervisor == null ? null : nonemptyString(supervisor, `${label}.supervisor`);
    if (repairTime === null || signTime === null || signer === null) continue;

    const finding = findings.get(key(truck, defect));
    if (!finding || repairTime < finding.checkedTime || signTime < repairTime || signTime > cutoff) continue;
    if (finding.signTime !== undefined && signTime <= finding.signTime) continue;
    finding.signTime = signTime;
    finding.closeout = { repairedAt, signedAt, supervisor: signer };
  }
}

function reportShifts(shifts, cutoff) {
  let scheduled = 0;
  let covered = 0;
  let duplicateShifts = 0;
  const rows = [];
  for (const shift of shifts.values()) {
    const { startTime, openTime, checklists, ...identity } = shift;
    const duplicate = checklists.length > 1;
    let status = 'pending';
    if (startTime <= cutoff) {
      scheduled += 1;
      status = checklists.some((checklist) => checklist.timing === 'on-time') ? 'checked' : 'missing';
      if (status === 'checked') covered += 1;
    }
    if (duplicate) duplicateShifts += 1;
    rows.push({ ...identity, status, duplicate, checklists });
  }

  const missing = scheduled - covered;
  // Integer arithmetic rounds half up to the nearest basis point.
  const basisPoints = scheduled === 0
    ? null
    : Math.floor((covered * 10_000 + Math.floor(scheduled / 2)) / scheduled);
  const percent = basisPoints === null ? null : basisPoints / 100;
  return { rows, coverage: { scheduled, covered, missing, basisPoints, percent }, duplicateShifts };
}

/**
 * Reconcile submitted forklift checklists and safety closeouts as of a UTC cutoff.
 * Coverage is independent of whether a documented safety finding stays open.
 */
export function reconcileInspections(input) {
  const { asOf, schedule, checklists, closeouts = [] } = record(input, 'input');
  const cutoff = timestamp(asOf, 'asOf');
  const shifts = readShifts(schedule);
  const { findings, unmatchedChecklists } = collectFindings(checklists, shifts, cutoff);
  applyCloseouts(closeouts, findings, cutoff);

  const { rows, coverage, duplicateShifts } = reportShifts(shifts, cutoff);
  const safetyDefects = Array.from(findings.values(), (finding) => ({
    truckId: finding.truckId,
    shiftId: finding.shiftId,
    defectId: finding.defectId,
    severity: finding.severity,
    description: finding.description,
    checkedAt: finding.checkedAt,
    status: finding.closeout ? 'closed' : 'locked-out',
    closeout: finding.closeout ?? null,
  }));
  const lockouts = safetyDefects.filter((defect) => defect.status === 'locked-out');
  const lockedOutTruckIds = [...new Set(lockouts.map((defect) => defect.truckId))];
  const blockers = {
    missingShifts: coverage.missing,
    duplicateShifts,
    unmatchedChecklists: unmatchedChecklists.length,
    unresolvedLockouts: lockouts.length,
  };
  const ready = coverage.scheduled > 0 && Object.values(blockers).every((count) => count === 0);
  return {
    asOf, coverage, shifts: rows, unmatchedChecklists, safetyDefects, lockouts, lockedOutTruckIds,
    audit: { ready, blockers },
  };
}
