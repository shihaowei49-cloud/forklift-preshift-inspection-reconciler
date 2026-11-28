import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileInspections } from '../src/index.js';

const day = '2026-11-28';
const asOf = `${day}T23:59:59Z`;
const defect = { defectId: 'hose', severity: 'safety', description: 'Hydraulic hose leaking' };
const closeout = {
  truckId: 'FL-02', defectId: 'hose', repairedAt: `${day}T18:30:00Z`,
  signedAt: `${day}T18:45:00Z`, supervisor: 'M. Rivera',
};

function fixture() {
  const schedule = ['FL-01', 'FL-02', 'FL-03'].flatMap((truckId) =>
    ['00', '06', '12', '18'].map((hour) => ({
      truckId,
      shiftId: `${day}/${hour}`,
      opensAt: new Date(Date.parse(`${day}T${hour}:00:00Z`) - 30 * 60_000).toISOString(),
      startsAt: `${day}T${hour}:00:00Z`,
    })),
  );
  const checklists = schedule.slice(0, -1).map(({ truckId, shiftId, opensAt }) => ({
    truckId, shiftId, operator: 'J. Lee', checkedAt: opensAt,
    defects: truckId === 'FL-02' && shiftId.endsWith('/18') ? [defect] : [],
  }));
  return { asOf, schedule, checklists };
}

test('reconciles eleven of twelve scheduled truck-shifts at 9,167 basis points', () => {
  const report = reconcileInspections(fixture());
  assert.deepEqual(report.coverage, {
    scheduled: 12, covered: 11, missing: 1, basisPoints: 9_167, percent: 91.67,
  });
  const missing = report.shifts.filter((shift) => shift.status === 'missing');
  assert.deepEqual(missing.map(({ truckId, shiftId }) => [truckId, shiftId]), [['FL-03', `${day}/18`]]);
  assert.deepEqual(report.audit, {
    ready: false,
    blockers: { missingShifts: 1, duplicateShifts: 0, unmatchedChecklists: 0, unresolvedLockouts: 1 },
  });
  assert.deepEqual(report.lockedOutTruckIds, ['FL-02']);
  assert.equal(report.lockouts[0].description, defect.description);
  assert.equal(report.lockouts[0].closeout, null);
});

test('repair plus dated supervisor sign-off clears a defect without changing coverage', () => {
  const input = fixture();
  for (const draft of [
    { signedAt: null },
    { supervisor: undefined },
    { repairedAt: null },
    { signedAt: `${day}T18:15:00Z` },
    { repairedAt: `${day}T17:00:00Z` },
    { signedAt: '2026-11-29T00:00:00Z' },
    { truckId: 'FL-01' },
    { defectId: 'different-defect' },
  ]) {
    const report = reconcileInspections({ ...input, closeouts: [{ ...closeout, ...draft }] });
    assert.deepEqual(report.lockedOutTruckIds, ['FL-02'], JSON.stringify(draft));
  }
  const report = reconcileInspections({ ...input, closeouts: [closeout] });
  assert.deepEqual(report.lockouts, []);
  assert.deepEqual(report.lockedOutTruckIds, []);
  assert.equal(report.safetyDefects[0].status, 'closed');
  assert.deepEqual(report.safetyDefects[0].closeout, {
    repairedAt: closeout.repairedAt, signedAt: closeout.signedAt, supervisor: closeout.supervisor,
  });
  assert.equal(report.coverage.percent, 91.67);
  assert.equal(report.audit.ready, false);
  assert.equal(report.audit.blockers.unresolvedLockouts, 0);

  const { truckId, shiftId, startsAt } = input.schedule.at(-1);
  input.checklists.push({ truckId, shiftId, checkedAt: startsAt, operator: 'A. Reed' });
  assert.equal(reconcileInspections({ ...input, closeouts: [closeout] }).audit.ready, true);
});

test('duplicate shift logs count once for coverage and retain all distinct blocking findings', () => {
  const input = fixture();
  const original = input.checklists[7];
  input.checklists.push(original, {
    ...original,
    defects: [
      { defectId: 'brake', severity: 'critical', description: 'Brake pedal sticks' },
      { defectId: 'paint', severity: 'minor', description: 'Paint chipped' },
    ],
  });
  const report = reconcileInspections({ ...input, closeouts: [closeout] });
  assert.equal(report.coverage.covered, 11);
  assert.equal(report.audit.blockers.duplicateShifts, 1);
  assert.equal(report.shifts[7].duplicate, true);
  assert.equal(report.shifts[7].checklists.length, 3);
  assert.deepEqual(report.safetyDefects.map((item) => item.defectId), ['hose', 'brake']);
  assert.deepEqual(report.lockouts.map((item) => item.defectId), ['brake']);
  assert.deepEqual(report.lockedOutTruckIds, ['FL-02']);
});

test('a repeat safety finding after repair requires a fresh closeout', () => {
  const input = fixture();
  input.checklists.push({ ...input.checklists[7], checkedAt: `${day}T19:00:00Z` });
  const stale = reconcileInspections({ ...input, closeouts: [closeout] });
  assert.equal(stale.lockouts[0].checkedAt, `${day}T19:00:00Z`);

  const newer = {
    ...closeout, repairedAt: `${day}T20:00:00Z`, signedAt: `${day}T20:15:00Z`, supervisor: 'A. Reed',
  };
  const report = reconcileInspections({ ...input, closeouts: [newer, closeout] });
  assert.equal(report.lockouts.length, 0);
  assert.equal(report.safetyDefects[0].closeout.supervisor, 'A. Reed');
});

test('pre-shift windows accept their endpoints and flag early, late, and unmatched checks', () => {
  const input = fixture();
  const [first, second, third] = input.checklists;
  first.checkedAt = input.schedule[0].startsAt;
  second.checkedAt = `${day}T05:29:59.999Z`;
  third.checkedAt = `${day}T12:00:00.001Z`;
  third.defects = [defect];
  input.checklists.push({ ...first, shiftId: 'unplanned', truckId: 'FL-04', defects: [defect] });

  const report = reconcileInspections(input);
  assert.deepEqual(report.shifts.slice(0, 3).map((row) => [row.status, row.checklists[0].timing]), [
    ['checked', 'on-time'], ['missing', 'early'], ['missing', 'late'],
  ]);
  assert.equal(report.coverage.covered, 9);
  assert.equal(report.audit.blockers.unmatchedChecklists, 1);
  assert.deepEqual(report.lockedOutTruckIds, ['FL-01', 'FL-02', 'FL-04']);
});

test('future shifts are pending and future observations do not affect the snapshot', () => {
  const input = fixture();
  const report = reconcileInspections({ ...input, asOf: `${day}T17:30:00Z` });
  assert.deepEqual(report.coverage, { scheduled: 9, covered: 9, missing: 0, basisPoints: 10_000, percent: 100 });
  assert.equal(report.shifts[7].status, 'pending');
  assert.deepEqual(report.lockedOutTruckIds, ['FL-02']);

  const earlier = reconcileInspections({ ...input, asOf: `${day}T17:29:59.999Z` });
  assert.equal(earlier.shifts[7].checklists.length, 0);
  assert.equal(earlier.lockouts.length, 0);
  assert.equal(earlier.audit.ready, true);
});

test('coverage rounds exact half basis points up and has no percentage for zero due shifts', () => {
  const input = fixture();
  const schedule = Array.from({ length: 32 }, (_, index) => ({
    ...input.schedule[0], shiftId: String(index),
  }));
  const checklists = [{ ...input.checklists[0], shiftId: '0' }];
  const report = reconcileInspections({ asOf, schedule, checklists });
  assert.equal(report.coverage.basisPoints, 313);
  assert.equal(report.coverage.percent, 3.13);
  assert.equal(reconcileInspections({ ...input, checklists: [] }).coverage.percent, 0);

  const empty = reconcileInspections({ asOf, schedule: [], checklists: [] });
  assert.equal(empty.coverage.percent, null);
  assert.equal(empty.coverage.basisPoints, null);
  assert.equal(empty.audit.ready, false);
});

test('composite identities keep trucks and shifts distinct and input remains unmodified', () => {
  const { schedule: [shift], checklists: [checklist] } = fixture();
  const schedule = [Object.freeze({ ...shift, truckId: 'A/B', shiftId: 'C' }),
    Object.freeze({ ...shift, truckId: 'A', shiftId: 'B/C' })];
  const checklists = [Object.freeze({ ...checklist, truckId: 'A/B', shiftId: 'C' })];
  const input = Object.freeze({ asOf, schedule: Object.freeze(schedule), checklists: Object.freeze(checklists) });
  assert.deepEqual(reconcileInspections(input).shifts.map((row) => row.status), ['checked', 'missing']);
  assert.deepEqual(reconcileInspections(input), reconcileInspections(input));
  assert.equal('timing' in checklists[0], false);
});

test('rejects malformed input, noncanonical dates, duplicate schedule rows, and invalid defects', () => {
  const input = fixture();
  const [shift] = input.schedule;
  const [checklist] = input.checklists;
  const cases = [
    [null, TypeError, /input/],
    [{ ...input, asOf: '2026-02-29T00:00:00Z' }, RangeError, /asOf/],
    [{ ...input, asOf: '2026-11-28T24:00:00Z' }, RangeError, /asOf/],
    [{ ...input, asOf: `${asOf}\n` }, RangeError, /asOf/],
    [{ ...input, schedule: null }, TypeError, /schedule/],
    [{ ...input, schedule: [shift, { ...shift, truckId: ' FL-01 ' }] }, RangeError, /duplicates/],
    [{ ...input, schedule: [{ ...shift, opensAt: asOf }] }, RangeError, /at or before/],
    [{ ...input, checklists: new Array(1) }, TypeError, /checklists\[0\]/],
    [{ ...input, checklists: [null] }, TypeError, /checklists\[0\]/],
    [{ ...input, checklists: [{ ...checklist, operator: ' ' }] }, TypeError, /operator/],
    [{ ...input, checklists: [{ ...checklist, checkedAt: `${day}T06:00:00+00:00` }] }, RangeError, /checkedAt/],
    [{ ...input, checklists: [{ ...checklist, defects: null }] }, TypeError, /defects/],
    [{ ...input, checklists: [{ ...checklist, defects: [{ ...defect, severity: 'unknown' }] }] }, RangeError, /severity/],
    [{ ...input, closeouts: null }, TypeError, /closeouts/],
    [{ ...input, closeouts: [{ ...closeout, signedAt: day }] }, RangeError, /signedAt/],
    [{ ...input, closeouts: [{ ...closeout, supervisor: ' ' }] }, TypeError, /supervisor/],
  ];
  for (const [value, type, message] of cases) {
    assert.throws(() => reconcileInspections(value), { name: type.name, message });
  }
});
