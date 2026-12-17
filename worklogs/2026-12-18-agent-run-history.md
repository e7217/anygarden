# Agent run history and approvals

## Journey

A workspace administrator selects an agent on the map and checks their last run. They follow a delegated request, inspect a submission, decide whether it should proceed and open its triggering message. Returning to the run preserves the filters and shows the server's latest decision.

## Implementation

- The map reads three recent turns. Runs reads one page and the selected detail. View runs keeps the agent filter. The main tab focuses the agent's latest request inside the full history.
- Room content availability governs the search, title, source link and related requests. Each approval must identify the requesting or delivering turn. The room decision endpoint remains authoritative.
- Activity uses its existing cursor and grouping with a request filter. The detail keeps delivery status separate from the engine outcome and decision.
- The browser cancels obsolete history reads, pauses polling in hidden tabs and clears privileged results on denial. The new route is behind the admin gate. Existing room and settings URLs remain unchanged.

## Verification

The [implementation plan](../docs/plans/2026-12-17-agent-workspace-v2.md) records the acceptance checks and screenshots. The Playwright suite uses sample API responses. A separate loopback check served the production build with FastAPI and a temporary SQLite database. It used the project execution test harness, rejected a test submission, reloaded the page, opened the original message and returned to the resolved approval. No external submission was sent.

Run Python tests from `packages/cluster` to load its asynchronous test configuration. Run the build, Vitest, design checks and browser tests from `packages/cluster/frontend`. The schema and release version are unchanged.
