# Simulation tests

Tests the Supabase server functions and the Android kiosk app on one computer with stand-in
servers, and type-checks and bundles all four apps: no phone, no keys, no real data. The new
server's tests are in `backend/` (docs/SERVER.md).

```bash
scripts/sim/run-all.sh
```

Needs Node 22.18 or newer and Google Chrome (or set `CHROME_BIN`). Written and run on Linux with
Node 26; on Windows use Git Bash. Not tried on Windows or Mac.

- The written test report is kept outside this public repository.
- Plain-English explanation: [docs/how-it-works.md](../../docs/how-it-works.md)
- Details for AI agents: [docs/agents-guide.md](../../docs/agents-guide.md)
