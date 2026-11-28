# Forklift Pre-Shift Inspection Reconciler

A zero-dependency ES module for reconciling scheduled powered industrial truck shifts against operator checklists. It calculates coverage in basis points, flags missing and duplicate checks, and tracks safety lockouts through repair and dated supervisor sign-off. [Interactive GitHub Pages demo](https://shihaowei49-cloud.github.io/forklift-preshift-inspection-reconciler/)

## Use the module

Use Node.js 20 or later, or import the module in a modern browser. Import `./src/index.js` from this checkout.

```js
import { reconcileInspections } from './src/index.js';

const shift = {
  truckId: 'FL-02', shiftId: '2026-11-28/18',
  opensAt: '2026-11-28T17:30:00Z', startsAt: '2026-11-28T18:00:00Z',
};
const input = {
  asOf: '2026-11-28T19:00:00Z',
  schedule: [shift],
  checklists: [{
    truckId: shift.truckId,
    shiftId: shift.shiftId,
    operator: 'J. Lee',
    checkedAt: '2026-11-28T17:45:00Z',
    defects: [{ defectId: 'hose', severity: 'safety', description: 'Hydraulic hose leaking' }],
  }],
};

const open = reconcileInspections(input);
console.log(open.coverage.basisPoints, open.lockedOutTruckIds);
// 10000 [ 'FL-02' ]

const closed = reconcileInspections({
  ...input,
  closeouts: [{
    truckId: 'FL-02', defectId: 'hose', repairedAt: '2026-11-28T18:30:00Z',
    signedAt: '2026-11-28T18:45:00Z', supervisor: 'M. Rivera',
  }],
});
console.log(closed.audit.ready);
// true
```

## API

### `reconcileInspections({ asOf, schedule, checklists, closeouts = [] })`

All times are UTC ISO strings in `YYYY-MM-DDTHH:mm:ssZ` or `YYYY-MM-DDTHH:mm:ss.sssZ` format, with Gregorian years 0001 through 9999. Provide `asOf` to reproduce an audit snapshot. Identifiers and names are trimmed and case-sensitive.

| Input | Fields and behavior |
| --- | --- |
| `schedule` | Each row needs `truckId`, `shiftId`, `opensAt`, and `startsAt`. Set the window to match your program and use a unique shift ID per truck occurrence, such as a date and shift code. The window includes both endpoints and may cross midnight. |
| `checklists` | Each row needs `truckId`, `shiftId`, `operator`, and the time the examination was completed, `checkedAt`. The optional `defects` array defaults to empty. Each defect needs a `defectId`, `description`, and `severity` of `critical`, `safety`, or `minor`. Classify any defect affecting safe operation as `critical` or `safety`. |
| `closeouts` | Each row identifies a `truckId` and `defectId`. Closure requires `repairedAt`, `signedAt`, and a nonempty `supervisor` name or ID. Drafts can omit those three evidence fields or use `null`. |

Checks completed at or before `asOf` appear in the report. Every due truck-shift with an on-time check counts once toward coverage. A checklist can count while its truck remains locked out. Early and late checks still appear in the records, and any pair of submitted checks on the same scheduled truck-shift triggers the duplicate flag.

Every observed `critical` or `safety` finding can trigger a lockout, including findings on duplicate, early, late, and unmatched checks. Use the same defect ID on a truck when reporting the same issue again. A valid closeout records a repair at or after the latest blocking report, followed by a dated supervisor sign-off at or before `asOf`. Equal timestamps are accepted. When multiple closeouts qualify, the latest sign-off is used. A truck stays locked out while any of its safety defects remains unresolved. Include earlier records for unresolved defects that carry into the audit period.

Invalid field types and blank required text throw `TypeError`. Invalid timestamps, inverted shift windows, duplicate scheduled truck-shifts, and unsupported severities throw `RangeError`. Incomplete, mismatched, or out-of-sequence closeout evidence leaves the applicable lockout open. The input stays unmodified.

### Report fields

- `asOf` is the supplied snapshot cutoff.
- `coverage` contains `scheduled`, `covered`, `missing`, `basisPoints`, and `percent`. Only shifts starting at or before `asOf` are due. Coverage rounds half up to the nearest basis point. Eleven of twelve due shifts gives `9167` basis points and `91.67` percent. Both rate fields are `null` when zero shifts are due.
- `shifts` follows schedule order. Each row includes `status` of `checked`, `missing`, or `pending`, a `duplicate` flag, and the linked `checklists` with `timing` of `on-time`, `early`, or `late`.
- `unmatchedChecklists` contains observed checklists with no scheduled truck-shift match.
- `safetyDefects` contains the latest blocking finding per truck and defect ID, with `status` of `locked-out` or `closed` and the accepted `closeout` or `null`. `lockouts` contains the unresolved findings and `lockedOutTruckIds` lists each affected truck once.
- `audit.blockers` counts `missingShifts`, `duplicateShifts`, `unmatchedChecklists`, and `unresolvedLockouts`. `audit.ready` requires at least one due shift and zero blockers.

## OSHA compliance note

Federal OSHA 29 CFR 1910.178(q)(7) requires examination before putting a truck into service and at least daily. Trucks used around the clock must also be examined after each shift. This workflow records the handoff examination against the incoming shift. Report and correct defects immediately and keep unsafe trucks out of service until restored to safe operating condition under (p)(1) and (q)(1). [OSHA powered industrial trucks standard](https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.178)

The dated supervisor sign-off and checklist records are this tool's workflow controls. The audit flag summarizes supplied records. Confirm inspection procedures, recordkeeping, and return-to-service authorization with your site-specific safety program and applicable OSHA State Plan. [OSHA checklist interpretation](https://www.osha.gov/laws-regs/standardinterpretations/2004-07-28) · [OSHA State Plans](https://www.osha.gov/stateplans)

## Development

Run `node --test` from this checkout. After an engine change, copy `src/index.js` to `docs/lib.js` and verify parity with `cmp -s src/index.js docs/lib.js`.

Preview the demo by serving `docs/` over HTTP, for example with `python3 -m http.server 8000 --directory docs`. For GitHub Pages, select your branch and `/docs` as the source. The demo opens with eleven of twelve checks and one hydraulic hose lockout. Toggle the sample sign-off to clear the lockout while the missing check continues to flag the audit.

[MIT license](./LICENSE)

## Related Full Workbenches

- [ForkliftCheck](https://forkliftcheck.cairndock.com/?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_9)
- [Forklift pre-shift inspection guide](https://forkliftcheck.cairndock.com/guides/forklift-pre-shift-inspection-checklist-guide?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_9)
- [FreightAuditPack](https://freightaudit.cairndock.com/?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_9)
