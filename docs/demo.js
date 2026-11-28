import { reconcileInspections } from './lib.js';

const day = '2026-11-28';
const truckIds = ['FL-01', 'FL-02', 'FL-03'];
const hours = ['00', '06', '12', '18'];
const schedule = truckIds.flatMap((truckId) => hours.map((hour) => {
  const startsAt = `${day}T${hour}:00:00Z`;
  return {
    truckId, shiftId: `${day}/${hour}`, startsAt,
    opensAt: new Date(Date.parse(startsAt) - 30 * 60_000).toISOString(),
  };
}));
const hose = { defectId: 'hose', severity: 'safety', description: 'Hydraulic hose leaking' };
const checklists = schedule.slice(0, -1).map(({ truckId, shiftId, opensAt }) => ({
  truckId, shiftId, operator: 'J. Lee', checkedAt: opensAt,
  defects: truckId === 'FL-02' && shiftId.endsWith('/18') ? [hose] : [],
}));
const repair = { truckId: 'FL-02', defectId: 'hose', repairedAt: `${day}T18:30:00Z` };
const signOff = { signedAt: `${day}T18:45:00Z`, supervisor: 'M. Rivera' };
const asOf = `${day}T23:59:59Z`;

const byId = (id) => document.getElementById(id);
const toggle = byId('sign-off');
const statusLabel = { checked: 'Checked', missing: 'Missing', pending: 'Pending' };

function element(tag, value) {
  const item = document.createElement(tag);
  item.textContent = value;
  return item;
}

function renderCoverage({ coverage, shifts, audit, lockedOutTruckIds }) {
  byId('coverage').textContent = `${coverage.percent.toFixed(2)}%`;
  byId('coverage-count').textContent = `${coverage.covered} of ${coverage.scheduled} truck-shifts`;
  byId('missing-count').textContent = coverage.missing;
  byId('lockout-count').textContent = lockedOutTruckIds.length;
  byId('audit-status').textContent = audit.ready ? 'Ready' : 'Needs review';

  const rows = truckIds.map((truckId) => {
    const row = document.createElement('tr');
    const label = element('th', truckId);
    label.scope = 'row';
    row.append(label);
    for (const shift of shifts.filter((item) => item.truckId === truckId)) {
      const cell = document.createElement('td');
      const badge = element('span', statusLabel[shift.status]);
      badge.classList.add('badge', shift.status);
      cell.append(badge);
      row.append(cell);
    }
    return row;
  });
  byId('shift-rows').replaceChildren(...rows);

  const missing = shifts.filter((shift) => shift.status === 'missing');
  byId('missing-detail').textContent = missing.map(({ truckId, startsAt }) =>
    `Missing pre-shift check for ${truckId} at ${startsAt.slice(11, 16)} UTC.`,
  ).join(' ');
}

function render() {
  const closeouts = [toggle.checked ? { ...repair, ...signOff } : repair];
  const report = reconcileInspections({ asOf, schedule, checklists, closeouts });
  renderCoverage(report);

  const [finding] = report.safetyDefects;
  const signed = finding.closeout;
  byId('defect-description').textContent = `${finding.truckId} · ${finding.description}`;
  byId('repair-time').textContent = `${repair.repairedAt.slice(11, 16)} UTC`;
  byId('signature').textContent = signed
    ? `${signed.supervisor} · ${signed.signedAt.slice(0, 10)} ${signed.signedAt.slice(11, 16)} UTC`
    : 'Awaiting sign-off';
  const status = byId('lockout-status');
  status.dataset.state = finding.status;
  status.textContent = signed ? 'Lockout cleared in sample records.' : 'Truck locked out pending supervisor sign-off.';
}

const headings = document.createElement('tr');
for (const label of ['Truck', ...hours.map((hour) => `${hour}:00`)]) {
  const heading = element('th', label);
  heading.scope = 'col';
  headings.append(heading);
}
byId('shift-head').append(headings);
toggle.checked = false;
toggle.addEventListener('change', render);
render();
toggle.disabled = false;
