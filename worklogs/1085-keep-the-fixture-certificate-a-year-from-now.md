# test(federation): keep the fixture certificate a year from now (#1085)

- Commit: `68e701d` (68e701dd935417f6ee2733405c262e87b8095e62)
- Author: Changyong Um
- Date: 2026-12-13T18:23:14+09:00
- Issue: #1085 (PR #1086)

## Situation

The federation test suite uses hardcoded ISO timestamp strings as fixture values for `certificate_expires_at`. The original value `2027-01-13T00:00:00Z` was set far enough in the future at the time of writing, but as of 2026-12-13 it fell within the 30-day certificate renewal warning window that the component logic checks. This caused the test case `'shows only the date when renewal is not due'` to start failing because the component began rendering renewal-due UI instead of the normal date display.

## Task

- Replace the two hardcoded static expiry date strings in `FederationConnectionSetup.test.tsx` with a dynamic value computed at test runtime.
- The new value must stay perpetually outside the 30-day renewal window so the test never fails again due to calendar drift.
- No production code changes allowed; this is a test-fixture-only fix.

## Action

- `packages/cluster/frontend/src/components/FederationConnectionSetup.test.tsx:24`: Added constant `FAR_EXPIRY` computed as `new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()` — always one year from the moment the test runs.
- `FederationConnectionSetup.test.tsx:35`: Replaced hardcoded `'2027-01-13T00:00:00Z'` on `nodeIdentity.certificate_expires_at` with `FAR_EXPIRY`.
- `FederationConnectionSetup.test.tsx:57`: Replaced hardcoded `'2027-01-13T00:00:00Z'` on `cardPreview.certificate_expires_at` with `FAR_EXPIRY`.

## Decisions

- **Dynamic vs. updated static date**: The obvious quick fix is to bump the hardcoded date to, say, `2028-01-01`. That would fail again in ~12 months. Using `Date.now() + 365d` makes the fixture self-healing and eliminates the whole class of calendar-drift failures.
- **365 days vs. a larger margin**: One year keeps the fixture clearly "not due for renewal" while remaining a plausible real-world certificate lifetime. A 10-year value would work too but is less realistic and obscures intent.
- **Shared constant vs. inline**: Both affected fixtures (`federation()` and `cardPreview()`) use the same expiry, so a single module-level constant avoids drift between the two and makes the relationship explicit.
- Assumption: the renewal warning threshold stays at 30 days. If it ever increases significantly (e.g. to 180 days), `FAR_EXPIRY` would need to be widened further.

## Result

- The test `'shows only the date when renewal is not due'` no longer fails due to calendar proximity to the fixture's expiry date.
- No behavior change in production code; test-only fix.
- The fix is self-maintaining: the fixture will remain outside the renewal window for as long as the test suite runs.
