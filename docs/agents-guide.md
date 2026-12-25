# Agent guide: system map, invariants, tests

> On this branch the Campus, Super and parent apps use the new Rust server ([OVERVIEW.md](OVERVIEW.md), [SERVER.md](SERVER.md)). This page describes the system that is **live today** (Supabase, all four apps), which the Android kiosk app still uses.

Read `CLAUDE.md` first; it wins on any conflict. The written test report is kept outside this public repository.

## Map

| Area | Path |
|---|---|
| Apps (Expo, separate `node_modules`, copied not shared) | `apps/{admin,super,kiosk,parent}/src` |
| Call screens | `apps/kiosk/src/app/call.tsx`, `apps/parent/src/app/call.tsx`, `*/components/CallMedia(.native).tsx` |
| Server functions (Deno) | `supabase/functions/<name>/index.ts`, shared `_shared/livekit.ts` |
| Rules | `supabase/migrations/*.sql`. Later files redefine functions: read the **last** definition |
| SQL tests (rollback) | `scripts/tests/*.sql` |
| Simulation tests | `scripts/sim/` |

Call path: `start-call` → `kiosk_start_call` → participant insert trigger → `push` →
`answer-call` → `parent_answer_call` → LiveKit join → `livekit-webhook` → `call_parent_joined`
(sets `connected`, `bill_call`) → `bill_all_calls` (cron, 5 s) → `end_call_at` → `close-rooms`.

Identities: kiosk `kiosk`; parent `parent-<slot>-<ring id>`; room `hb-<call id>`.

## Must not break

1. Balances change only in server SQL. A new balance-changing function goes into
   `log_balance_change()` (and `balance_mismatches()`).
2. New tables/functions: RLS on, no app write rights, explicit `grant`, `security definer` +
   `set search_path = ''` + caller check. Migrations only; `supabase db push --remote`.
3. A minute is charged at its start; nothing before a parent joins; rate locked at call start.
4. Claimed-once: pushes (`push_sent_at`), recharge/undo rows are never edited.
5. Only a ringing or still-connected family member may be in a room (webhook removes others).
6. Limits kept in two places: see the table in `CLAUDE.md` ("Rules live in two places").
7. Grace 15 s (`call_leave_grace`), ring 45 s, idle logout 120 s, pass 15 min.
8. Screen text says "campus", code says "zone". Apps named "Hello Bheta".
9. LiveKit `singlePeerConnection: false`; do not remove the camera restarts or `video-decoder`.
10. `raise exception` text is what users see (`dbErrorMessage` passes only `P0001`).

## Do not, without the owner's yes

Push, merge to `main`, deploy, `eas update`, EAS build, run SQL on the real database, start a
local or Docker database, install anything big, run `expo lint`, touch the test phones.

## Tests

```bash
scripts/sim/run-all.sh                      # everything below, clean install if needed
scripts/sim/check-apps.sh [app…]            # tsc + expo export (android, web; ios for parent)
cd scripts/sim && npm run test:functions    # Edge Functions, ~15 s
scripts/sim/build-web.sh                    # needed after any app code change
cd scripts/sim && npm run test:apps         # Chrome journeys, ~3 min
cd scripts/sim && node --test --test-name-pattern=K4 e2e/kiosk.test.mjs   # one test
```

`SIM_VERBOSE=1` shows the functions' own log lines.

| File | Role |
|---|---|
| `lib/load-function.mjs` | loads a real `index.ts`, swaps `npm:` imports, captures `Deno.serve` |
| `lib/fake-supabase.mjs` | scripted database/login; unscripted calls throw |
| `lib/livekit-shim.mjs` | real `AccessToken`/`WebhookReceiver`; scripted room commands |
| `lib/sim-server.mjs` | HTTP stand-in for Supabase + static web server; `server.log` |
| `lib/chrome.mjs` | dependency-free DevTools driver; `skip(seconds)` moves `Date.now`, `offline()` |
| `e2e/*.test.mjs` | journeys: `K*` kiosk, `P*` parent, `A*` Campus, `S*` Super |

Writing tests:

- A known bug is `{ todo: 'BUG: …' }` and asserts the **correct** behaviour.
- Give each test its own `chrome.newPhone` (separate storage).
- `skip()` moves only `Date.now`; `setInterval`/`setTimeout` still run in real time.
- Status stand-ins must return a fresh `server_now` on every poll.
- A dropped socket makes Chrome resend the POST; model a lost reply with a 5xx.
- With no LiveKit server, `/rtc` is held open: the app's connect fails after ~15 s and ends the
  call, so keep in-call assertions shorter than that.
- Web builds are not the phone builds: `.native.ts` files and `modules/` never run here.
- The Campus web build must be `--dev` with `EXPO_NO_BUNDLE_SPLITTING=1` (for "Simulate card").

SQL tests (need the real project or an approved temporary database): see `CLAUDE.md`
"Run one rollback SQL test"; results come back inside a deliberate error.

## Not covered

SQL rules, real LiveKit, native code, push delivery, phones. See the report before claiming
anything about billing or connection stability.
