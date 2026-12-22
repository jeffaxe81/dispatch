# Central #265 — candidate, NO_GO

Preserves the existing `incidents.list` contract when `cursor` is absent. In
isolated lab only (`AXE_INCIDENT_CURSOR_LAB_ENABLED=true`, never NODE_ENV=production),
send `cursor: null, page: 1` for the first page; subsequently send the returned
`nextCursor` with the same page size, tenant, team and filters. A null next
cursor means the window is exhausted. Optional mode supports default/newest
and oldest opening-order with the existing ID tie-break; it does not mix
cursor requests with numeric OFFSET or priority/stage order.

The first authorized query freezes at most 10,000 ordered IDs. Each page
reads current rows under the authorized tenant/team/filter, restores the
frozen order and revalidates the current session and access before return.
The signed opaque cursor binds the current window and position; its window
binds the session and normalized authorization/filter scope. No raw search
text, identities or coordinates are persisted in the window. A removed
member, invalid cursor, changed scope, expired/evicted window, or process
restart returns an error; no silent fallback to OFFSET or partial page.

Limits: five-minute non-renewing lifetime, 64 concurrent windows per process,
no shared cross-instance cache, no immutable copy of live incident details.
A lab cursor reports the frozen total and no stage aggregate (null), so a
live aggregate is never presented as frozen. Multi-instance/restart behavior
and load acceptance must be homologated before release. Mobile opt-in is
not activated. Production authorization and GPS gates stay NO_GO.

The isolated MySQL workflow is intended to test the actual route and
session against 106 inserted rows (including a delayed commit), scope
changes, session revocation, missing member, disabled flag, and unchanged
legacy mode. Check the actual workflow results before claiming approval.
