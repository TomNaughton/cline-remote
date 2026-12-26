# Step 11 — Real-Cline verification, troubleshooting and release gate

Maps to master plan §5 step 11 · Depends on: 10 · Completes the project.

> **Result (0.1.0):** executed — see [`VERIFICATION.md`](../VERIFICATION.md) for the matrix outcomes, the quality-gate output and the fixes made during verification (notably: Cline's data dir is `~/.cline/data`, not `~/.cline`).

## Goal

Prove the product end-to-end against a **real Cline installation on a second machine/context**, capture fixes for anything that only shows up with the real hub, and run the final quality gate so the repo is releasable.

## Prerequisites on the Cline machine (machine B)

1. Node ≥ 22 (this machine: v24.12.0) **or** Docker.
2. Cline CLI installed and authenticated: `npm install -g cline` → `cline auth` (or reuse an existing `~/.cline/data` with saved provider settings). Verify `cline hub status` and that a one-shot `cline "say hi"` works.
3. A workspace directory, e.g. `C:\dev\sandbox-repo` (git repo, non-empty) on Cline's shared trust list (`~/.cline/data/settings/trusted-workspaces.json`). Note: `CLINE_TRUST_WORKSPACE=1` does not exist in `@cline/core@0.2.3`; add the path to that JSON file instead.
4. Network egress to the server's WSS endpoint.

Machine A: Docker Desktop running; repo at `C:\Users\tomna\Documents\Projects\Cline-Remote`.

## Run sequence

```powershell
# Machine A — server
Copy-Item .env.example .env      # set CLINE_REMOTE_ADMIN_PASSWORD (and PUBLIC_URL / TLS as needed)
docker compose up -d --build
curl http://localhost:8080/healthz

# Browser (machine A or C): open http://localhost:8080 → login → Add machine → copy the npx command

# Machine B — agent
npx cline-remote-agent --server http://<machine-A-ip>:8080 --token crp_... --workspace C:\dev\sandbox-repo
#  or: docker run --rm -v "$HOME\.cline:/home/node/.cline" -v "C:\dev\sandbox-repo:/workspace" `
#        cline-remote-agent --server ... --token ... --workspace /workspace --data-dir /home/node/.cline/data
```

## Verification matrix

| # | Scenario | Expected |
|---|---|---|
| 1 | Agent starts with valid token, fresh hub | logs: hub spawned/attached, `welcome`; machine card green within 5 s |
| 2 | Agent starts with a bad/revoked token | 401 before upgrade / close 4403; exit code 4; no reconnect loop |
| 3 | Agent on a machine without Cline credentials | provider catalog empty → UI disables Send with hint "run `cline auth` there"; create returns readable `rpc_failed` |
| 4 | Create session (Act, real provider) | user message shows immediately; text deltas stream; tool cards appear; usage badge at `turn.done` |
| 5 | Approval → **Approve** | modal shows tool + JSON input + countdown; tool executes **on machine B**; card completes; turn continues |
| 6 | Approval → **Reject** with reason | card failed with reason; agent receives rejection; turn ends gracefully |
| 7 | Approval with **no browser open** | stays pending; opening the UI within 10 min shows the modal; after 10 min auto-reject + timeout reason shown |
| 8 | Two browsers, one approves | second tab's modal closes with toast; only one tool execution on B |
| 9 | Plan mode session | no writes on B; mode switch on next `send` works |
| 10 | `send` follow-up in the same session | streams into the same transcript; context retained |
| 11 | Abort mid-turn; Stop session; Delete session | abort → `turn.done aborted`, session stays; stop → terminated; delete → gone after reload |
| 12 | Reload browser mid-turn | rehydrates from `sessions.messages`; replay fills the gap; no duplicates |
| 13 | Agent restart | offline → online; hub reattached, sessions still listed; no orphaned approvals |
| 14 | Server restart (`docker compose restart`) | cookie still valid; machines still listed; agents reconnect with backoff |
| 15 | Revoke token in UI | agent disconnects, exits 4, cannot reconnect; audit shows revocation |
| 16 | Session created from the terminal (`cline`) while agent connected | visible in the remote list; **its approvals still prompt in the terminal** (documented); transcript visible remotely |
| 17 | Hub killed while agent runs (`cline hub stop`) | hub-unhealthy banner; agent recovers when hub returns |
| 18 | Workspace not trusted | Cline's trust error surfaces in the UI; adding the path to `~/.cline/data/settings/trusted-workspaces.json` fixes it (documented) |
| 19 | TLS via reverse proxy | `https://` UI + `wss://` sockets; `Secure` cookies; agent uses `wss://` |
| 20 | Docker-only agent path | same results as `npx`, with `~/.cline` + workspace volumes |

Record each outcome in the final commit message. Any failure → fix in the owning step, add a regression test where feasible, re-run.

## Troubleshooting quick reference

| Symptom | Likely cause | Fix |
|---|---|---|
| Agent exit 5 / "hub unavailable" | hub can't spawn or discovery is stale | `cline hub status`; `cline doctor fix`; check `CLINE_DATA_DIR` |
| UI "No provider configured" | machine B never ran `cline auth` | authenticate on B, or start the agent with `--data-dir <dir>` that has settings |
| Machine stays offline | wrong/revoked token, or `http://` server URL against an HTTPS endpoint | use the exact command from the pairing dialog; read agent stderr |
| Approvals never appear | browser not subscribed to that machine; clock skew | reselect the machine; check server logs for `approval.requested` |
| `ExperimentalWarning: SQLite` | `node:sqlite` | `NODE_OPTIONS=--disable-warning=ExperimentalWarning` (already set in the image) |
| Agent can't write to workspace | Cline workspace trust | add the workspace to `~/.cline/data/settings/trusted-workspaces.json` on B |
| Session missing after hub restart | hub sessions are per-daemon (in-memory) | expected; `cline history` keeps transcripts; documented |

## Final quality gate (run from repo root — all must pass)

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npm run smoke
docker build -t cline-remote .
docker build -t cline-remote-agent --target agent .
docker compose up -d --build ; curl http://localhost:8080/healthz ; docker compose down
```

## Release checklist

- [ ] Verification matrix rows 1–20 pass (or are documented as known limitations in the README).
- [ ] Quality gate green on a clean clone (`git clean -xdf` → `npm ci` → gate).
- [ ] `implementation_plan.md` and `plans/*` updated with any deviation made during implementation.
- [ ] README quickstart re-walked verbatim.
- [ ] Versions: `cline-remote-agent@0.1.0` (npm publish optional), Docker tags `cline-remote:0.1.0` / `cline-remote-agent:0.1.0`.
- [ ] Known limitations listed: VS Code extension unsupported; terminal-owned session approvals stay in the terminal; single admin user; no provider-settings/MCP/schedules/checkpoint UI.
- [ ] Git history clean; final commit `feat: cline-remote 0.1.0`.

