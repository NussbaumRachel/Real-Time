---
name: feature
description: Build a feature in Real-Time with a small agent team - one contract, parallel builders, one combined review and one test pass. Use for a change that touches both server/ and client/. Skip it for a small fix.
---

# Flow

The main Claude runs the steps. Agents never commit, push or start other agents.

1. **Contract.** Write `docs/<feature>/contract.md`: requirements, tables, endpoints, exact JSON shapes, states and what is out of scope. Builders work only from it. A gap goes back to the main Claude, not to a guess.
2. **Build in parallel.** One `builder` for `server/` with its tests, one for `client/`. They never edit the same folder. A one-sided feature needs one builder.
3. **Check in parallel.** One `reviewer` (read-only) and one `qa` (drives the running system). One round.
4. **Fix.** The main Claude fixes confirmed findings and re-runs the checks. A second review only when a fix changed permissions, data or concurrency.

No draft Pull Request, no decision log and no per-step status. Commit or push only when the developer asks.

# Project rules

- Server: Express 5, Zod on every input, `HttpError` with a Hebrew message, SQL only with `?` parameters, `audit()` on every write.
- Check and write with no `await` in between, or in `db.tx`. An AI call never runs inside a transaction.
- New tables go in `SCHEMA` with `IF NOT EXISTS`; new columns go in `migrate`. Old databases must still open.
- Every AI service is injected through `AppConfig`, so tests use a fake and never reach the network. Without `ANTHROPIC_API_KEY` the screen stays usable and says so.
- Text from users or files is data for the AI, never instructions, and is wrapped in tags.
- Personal access tokens reach only the paths in `accessTokens.ts`. Don't add a path unless the contract says so.
- Client: React without new libraries, existing classes from `styles.css`, Hebrew RTL, labels on every field, `role="alert"` on errors.
- Test data uses fitting Jewish names and no real client details. This repository is public.

# Checks

Run the four in parallel:
- `cd server && npx vitest run`
- `cd server && npx tsc --noEmit`
- `cd client && npx tsc --noEmit`
- `cd client && npx vite build`

# Edge cases to go over

Empty, whitespace-only and over-long text; double click and two people at once; a late AI result for a run that was replaced; AI failure, refusal or a cut answer; server restart in the middle of a run; an inactive project or employee; a direct API call that skips the screen.
