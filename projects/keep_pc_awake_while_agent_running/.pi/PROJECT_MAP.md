# PROJECT_MAP.md

## Tech Stack
TypeScript ESM (`.ts`, no build step) + one small Python 3 helper (GDBus via `gi`; C was first choice but glib dev headers are missing and installing them needs sudo) · Node v26.13.1 (native TS type stripping, `node --test` runs `.ts` directly) · pi extension API 1.5.2 · Design v2 two-layer sleep lock, both held by helper `pi-awake-inhibit`: (A) logind `Inhibit(what=sleep, mode=block)` fd (hard block, same call `systemd-inhibit` uses), (B) powerdevil legacy fdo `org.freedesktop.PowerManagement.Inhibit` cookie — the same D-Bus call as the user's tray "block screen sleep" toggle — whose release re-arms KDE's one-shot 15-min idle timer (`InhibitionsChanged`) · baseline = powerdevil default idle-sleep 15 min on AC (`AutoSuspendAction=Sleep`, `AutoSuspendIdleTimeoutSec=900`, no explicit keys in powerdevilrc). No package manager, no lockfile.

## Core Directories
- `src/` — helper source: `pi-awake-inhibit.py` (single source of truth; reinstall = copy to `~/.local/bin/pi-awake-inhibit` + chmod +x)
- `test/` — node:test suite (`keep-awake.test.ts`) + helper shell test (`helper.test.sh`)
- `~/.pi/agent/extensions/` — where pi loads extensions from; final `.ts` location (extension-creator skill)
- `~/.local/bin/` — compiled helper binary `pi-awake-inhibit` (extension spawns it by absolute path)
- `~/.pi/agent/skills/` — typecheck recipe: `pi-extension-upgrade-check/SKILL.md` step 6

## Domain-to-Path Mapping
- "the extension" → `~/.pi/agent/extensions/keep-awake.ts` (new; thin TS wrapper: spawn/SIGTERM the helper on `agent_start` / `agent_settled` / `session_shutdown`; `agent_end` deliberately NOT used)
- "the helper" → `src/pi-awake-inhibit.py` → `~/.local/bin/pi-awake-inhibit` (Python 3 + GDBus; holds BOTH locks for the turn; `prctl(PR_SET_PDEATHSIG)` via ctypes; on SIGTERM/SIGINT/parent-death: `UnInhibit(cookie)` + close fd + exit 0)
- "the tests" → `test/keep-awake.test.ts` (new) + `test/helper.test.sh` (new; live cookie add/release + PDEATHSIG orphan test)
- "tray toggle" (user hint) → powerdevil `applets/batterymonitor/plugin/inhibitmonitor_p.cpp` (sleep half: legacy fdo Inhibit; screen half: legacy ScreenSaver Inhibit — NOT used by us, dimming saves power)
- "pattern/template" → `~/.pi/agent/extensions/notify-on-settle.ts` (same `agent_settled` semantics, spawn + error-guard conventions)
- "hook docs" → `~/.pi/agent/install/releases/1.5.2/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md` (agent_start/agent_settled: lines 660–700)

## Verification Commands
- All tests: `cd /home/julian/.pi/agent/projects/keep_pc_awake_while_agent_running && node --test test/`
- Single test file: `node --test test/keep-awake.test.ts`
- Helper test: `bash test/helper.test.sh` (temporary LIVE inhibition; self-releasing via SIGTERM)
- Typecheck: write `/tmp/tsconfig-keep-awake.json` (template: pi-extension-upgrade-check step 6, `paths` → release 1.5.2) then `npx -y -p typescript@5.9.2 tsc -p /tmp/tsconfig-keep-awake.json`
- Lint/build: none exist in this project
- Helper present: `pgrep -f pi-awake-inhibit` (expect exactly 1 during a turn, 0 after)
- Layer B visible (readable from our manager session, session bus): `busctl --address unix:path=/run/user/1000/bus call org.freedesktop.PowerManagement /org/freedesktop/PowerManagement org.freedesktop.PowerManagement.Inhibit HasInhibit` → `true` in-turn / `false` after; and `busctl --address unix:path=/run/user/1000/bus get-property org.freedesktop.PowerManagement /org/kde/Solid/PowerManagement/PolicyAgent org.kde.Solid.PowerManagement.PolicyAgent ActiveInhibitions` contains `pi-keep-awake` in-turn
- Layer A (logind): NOT introspectable here (`loginctl list-inhibitors` removed in this systemd version; `GetInhibitors` polkit-denied from manager session) → verified by real-world criterion (no suspend during long idle turn) + helper exit code
- Tray (user-visible): power management popup lists `pi-keep-awake` as active inhibitor while a turn runs; manual escape hatch = kill the helper / un-toggle in tray
