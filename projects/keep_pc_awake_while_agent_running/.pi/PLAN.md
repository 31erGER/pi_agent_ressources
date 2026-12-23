# PLAN.md — Active Technical Implementation Plan & State Anchor
> Created: 2026-11-18 17:37 · Baseline: `.pi/baseline/2026-11-18_1737/` · Git: none · Status: **IMPLEMENTED (2026-11-18) — all automated checks green; awaiting user real-world criterion 8** · Last verified: 2026-11-18 (tests + typecheck)
> After a compaction or in a new session: read this file and `tail -n 60 .pi/LOG.md` before doing anything else.

## 1. Human Requirement (Original Intent)
Keep the PC (bare metal, KDE) from sleeping **only while the pi agent is working** (inference/turns in progress, incl. mid-turn approval prompts). The moment the agent's work is fully done, hand control back to KDE's normal behavior: **sleep after 15 min of inactivity**.
**Hardened requirements (user clarification 2026-11-18, "Risk 2" rejection):**
- Sessions regularly exceed 15 minutes (up to ~1 h); a one-shot "keep awake for the turn then rely on KDE's already-consumed timer" design is **unacceptable**.
- **Guarantee: the machine sleeps within 15 minutes of the last activity** (last user input or last agent work — agent work counts as activity), so leaving the PC for the weekend costs almost nothing.
- The extension must not change any KDE/logind *behavioral* setting (making the already-active 15-min default *explicit* in powerdevilrc is a separate, asked-about question — see open questions).

## 2. Verified Mechanism (Phase-2 findings, all evidence in LOG.md)
1. **The user's 15-min idle-sleep IS active on this machine — via powerdevil defaults.** `powerdevilrc` has no `AutoSuspend*` keys; defaults for bare-metal (non-VM) + `canSuspend=true` + AC are `AutoSuspendAction=Sleep(1)` and `AutoSuspendIdleTimeoutSec=900` (verified: `daemon/powerdevilsettingsdefaults.cpp`). powerdevil runs (pid 3247, session bus `unix:path=/run/user/1000/bus`, owns `org.freedesktop.PowerManagement`).
2. **KDE's 15-min idle timer is ONE-SHOT on Wayland.** powerdevil registers it via KF6 `KIdleTime` → `kidletime` Wayland plugin (`src/plugins/wayland/poller.cpp`) → creates an `ext_idle_notification_v1` protocol object per timeout; the object emits `idled` **once** and is then dead. If the 15-min attempt fires while the machine must stay awake and the suspend is blocked, **the timer is consumed and never re-arms** → machine never sleeps again (until daemon restart/profile/session change). This kills design v1 (logind lock only) for long turns.
3. **powerdevil re-arms ALL action idle timeouts on `InhibitionsChanged`** (`daemon/powerdevilcore.cpp`: "Refresh action timers during inhibition change") — emitted by `PolicyAgent::AddInhibition` (after a **5 s grace**) and `ReleaseInhibition` (**immediate**). Re-arm = unregister + re-register → a **fresh 15-min countdown** (KWin resets it on real user activity).
4. **powerdevil's idle-suspend is policy-gated:** `SuspendSession::onIdleTimeout` → `requirePolicyCheck(InterruptSession)` → aborts while an active `InterruptSession(=1)` inhibition exists (`daemon/actions/bundled/suspendsession.cpp`, `daemon/powerdevilpolicyagent.cpp`).
5. **Inhibition cookies are bound to the caller's D-Bus connection** (`m_cookieToBusService` + `QDBusServiceWatcher` → auto `ReleaseInhibition` when the caller's bus name vanishes). ⇒ A one-shot `busctl call` is useless; the caller must **hold a live connection for the whole turn** (video players do exactly this).
6. **Powerdevil's own logind inhibitor covers only `handle-power-key:handle-suspend-key:handle-hibernate-key:handle-lid-switch`** — NOT `sleep`. ⇒ a PolicyAgent cookie alone does not hard-block sleep at logind level; a real logind `sleep` inhibitor is still required.
7. **Logind-level `sleep` inhibitor works from this context** (verified: `systemd-inhibit --what=sleep … sleep 2` → exit 0; powerdevil/`systemd-sleep` suspend path proven working on 2026-11-13 per journal).
8. No other auto-sleep path exists on this machine: logind `IdleAction` unset, no display-idle (AC DPMS off), KWin `GetSessionIdleTime` = "not supported on this platform" (Wayland), logind `IdleHint` never set.
9. **The user's tray toggle ("block screen sleep and screen locking", also middle-click) IS this same mechanism, via legacy fdo interfaces** (verified in `applets/batterymonitor/plugin/inhibitmonitor_p.cpp` + `daemon/powerdevilfdoconnector.cpp`):
   - Sleep half: service `org.freedesktop.PowerManagement.Inhibit`, path `/org/freedesktop/PowerManagement/Inhibit`, iface `org.freedesktop.PowerManagement.Inhibit`, `Inhibit(s who, s why) → u cookie`, `UnInhibit(u cookie)`. `FdoConnector::Inhibit` → `PolicyAgent::addInhibitionWithExplicitDBusService(InterruptSession, who, why, message().service())` — i.e. caller-connection-bound cookie + policy block + re-arm on release, exactly as in 3–6 above. (Screen half: legacy `org.freedesktop.ScreenSaver.Inhibit` — we do NOT use it, see §3.)
   - Side benefits: while our cookie is active the tray icon shows the "sleep blocked" state and the tray popup lists `pi-keep-awake` as an active inhibitor (free user-visible status + manual `UnInhibit` escape hatch), and method `org.freedesktop.PowerManagement` `/org/freedesktop/PowerManagement` (iface `org.freedesktop.PowerManagement.Inhibit`) `HasInhibit()` (session bus, callable from our session) returns true/false with the turn (our clean machine-readable verification handle).
10. D-Bus targets (for the helper), session bus `unix:path=/run/user/1000/bus`:
    - Layer B (KDE-native): `org.freedesktop.PowerManagement.Inhibit` `/org/freedesktop/PowerManagement/Inhibit` `Inhibit("pi-keep-awake", "pi agent turn in progress") → u cookie`; release via `UnInhibit(u cookie)`; status via `HasInhibit()` method (same path, iface `org.freedesktop.PowerManagement.Inhibit`) + `PolicyAgent` `ActiveInhibitions` property (both readable).
    - Layer A (logind): system bus `org.freedesktop.login1` `/org/freedesktop/login1` — **iface `org.freedesktop.login1.Manager`** (this box's hardened dbus policy denies the root-interface variant) — `Inhibit(s what, s who, s why, s mode) → h` (fd passing, `what="sleep"`, `mode="block"`) — same call `systemd-inhibit` uses (verified working on this machine).

## 3. Technical Architecture & Data Flow (Design v2 — two layers, one helper)
**Core mechanism:** the extension spawns a single small helper process **`pi-awake-inhibit`** on `agent_start`; the helper holds BOTH locks for the turn's lifetime and releases both on exit (SIGTERM/SIGINT/parent-death):
- **Layer A (hard, logind level):** logind `Inhibit(what="sleep", who="pi-keep-awake", why="pi agent turn in progress", mode="block")` → holds the returned fd. Blocks **every** automatic sleep (powerdevil attempts, future logind idle, anything) for the whole turn. Released when the fd closes (helper exit, even on crash).
- **Layer B (KDE-native re-arm, session-bus level) — same legacy fdo call the user's tray toggle uses:** `org.freedesktop.PowerManagement.Inhibit` → `Inhibit("pi-keep-awake", "pi agent turn in progress") → u cookie`; **keeps the bus connection open** for the turn (cookie is bound to our connection — verified in `FdoConnector::Inhibit` → `addInhibitionWithExplicitDBusService(..., message().service())`). Maps to `PolicyAgent` `InterruptSession(=1)`: (a) powerdevil's idle-suspend aborts via policy check (redundant safety over A, incl. the 5 s add-grace gap which A covers); (b) **on `UnInhibit(cookie)`, `InhibitionsChanged` makes powerdevil re-register all idle timeouts → the user's 15-min KDE timer starts fresh** ⇒ sleep guaranteed ≤15 min after turn end (reset by real user input via KWin). If the helper dies without releasing, powerdevil's bus-watcher auto-releases the cookie (crash-safe). The applet's *screen* half (legacy `org.freedesktop.ScreenSaver.Inhibit`) is deliberately NOT taken: dimming the screen during long idle turns saves power; only system sleep is blocked. While active, the tray icon/popup shows `pi-keep-awake` (user-visible status + manual escape hatch via the toggle's uninhibit or killing the helper).
- **Orphan safety:** helper calls `prctl(PR_SET_PDEATHSIG, SIGTERM)` → if the pi process is SIGKILLed, the kernel terminates the helper → both locks released automatically (no manual `pkill` needed, unlike v1).
- **Hook semantics (unchanged from v1):** acquire on `agent_start`; release on `agent_settled` (final boundary — retries/auto-compaction/queued follow-ups exhausted) and `session_shutdown` (safety net). `agent_end` is NOT used (documented pitfall).

**Data / Control Flow:**
`agent_start → spawn /home/julian/.local/bin/pi-awake-inhibit (stdio ignore, unref, PDEATHSIG) → helper: system-bus logind Inhibit(fd) + session-bus AddInhibition(cookie) + g_main loop`
→ work → `agent_settled | session_shutdown → SIGTERM helper → helper: ReleaseInhibition(cookie), close(fd), exit 0 → locks gone → powerdevil re-armed 15-min timer governs`.

**Helper implementation (RESOLVED 2026-11-18):** preference order was C+GDBus → Python3+GDBus → pure-Node. Probe found gcc 15.2 but **no glib dev headers** (installing them needs sudo) → **Python 3 + GDBus** (fallback #2) implemented and verified: `src/pi-awake-inhibit.py` (~200 lines) installed to `~/.local/bin/pi-awake-inhibit` (executable, shebang `#!/usr/bin/env python3`). GDBus handles the logind fd-passing transparently; `prctl` via ctypes.
**Extension stays a thin TS wrapper** (spawn / SIGTERM / state / error handling; type-only imports, dependency-free, `notify-on-settle.ts` conventions).

**Graceful degradation:** helper missing or both locks failing → `ctx.ui.notify` warning once per turn, extension logs, turn proceeds (worst case = today's behavior: no protection).

**Acceptance Criteria:**
 1. After `agent_start`: `pgrep -f pi-awake-inhibit` → exactly 1 process.
 2. During a turn (after ~6 s): `busctl --address unix:path=/run/user/1000/bus call org.freedesktop.PowerManagement /org/freedesktop/PowerManagement org.freedesktop.PowerManagement.Inhibit HasInhibit` → `true`, and `... /org/kde/Solid/PowerManagement/PolicyAgent ... ActiveInhibitions` contains `pi-keep-awake`; tray popup lists `pi-keep-awake` (user-visible).
 3. After `agent_settled`: process gone; property no longer contains `pi-keep-awake`.
 4. Double `agent_start` does not create a second helper.
 5. `session_shutdown` mid-run kills the helper.
 6. Helper with SIGKILLed parent (PDEATHSIG test) exits and releases.
 7. Typecheck: 0 errors, pinned `typescript@5.9.2`, release 1.5.2 types.
 8. Real-world (user): turn >15 min with idle user → no suspend mid-turn; after turn end, machine suspends ~15 min after the last input.

## 4. Open Questions (Phase 3 — awaiting user, max 3, defaults in brackets)
- **Q1:** Approve design v2 (two layers: logind hard lock + powerdevil inhibition whose release re-arms KDE's own 15-min timer)? [yes]
- **Q2:** Make the 15-min setting **explicit** in `~/.config/powerdevilrc` (`[AC][SuspendAndShutdown]`: `AutoSuspendAction=1`, `AutoSuspendIdleTimeoutSec=900` — identical to the active default, protects against future KDE default changes)? [yes]
  - Clarification given to user (2026-11-18): the 15 min is the KDE factory default (no user keys exist in powerdevilrc yet); the explicit key is a normal user setting — System Settings → Power Management overwrites it whenever the user changes the timer, so freedom is untouched. Extension always follows the configured value N (guarantee = sleep ≤ N min after turn end); "no" to Q2 is equally acceptable.
- **Q3:** Approve compiling the helper into `~/.local/bin/pi-awake-inhibit` (source kept in project; probe gcc/glib first, fallbacks per §3)? [yes]

## 5. Surgical File Map (Strict Scope Boundary)
- `/home/julian/.local/bin/pi-awake-inhibit` (new; Python 3 + GDBus helper; both locks; PDEATHSIG; reinstall = copy from project `src/`)
- `/home/julian/.pi/agent/projects/keep_pc_awake_while_agent_running/src/pi-awake-inhibit.py` (new; helper source; single source of truth for reinstalls)
- `/home/julian/.pi/agent/extensions/keep-awake.ts` (new; ~80 lines: module-level `holder: ChildProcess | null`, `acquire()`, `release()`, registrations for `agent_start`, `agent_settled`, `session_shutdown`, spawn with absolute helper path, `child.on("error")` → state reset + one-shot `ctx.ui.notify`)
- `/home/julian/.pi/agent/projects/keep_pc_awake_while_agent_running/test/keep-awake.test.ts` (new; node:test; criteria 1,3,4,5,7 via process + busctl property checks; `after()` cleanup so a failing run cannot leak locks)
- `/home/julian/.pi/agent/projects/keep_pc_awake_while_agent_running/test/helper.test.sh` (new; criteria 2,6: live add→assert property→SIGTERM→assert gone; PDEATHSIG: wrapper parent SIGKILL → helper exits)
- (pending Q2) `~/.config/powerdevilrc` — two explicit keys under `[AC][SuspendAndShutdown]`, values identical to current effective defaults.

## 6. Atomic Execution Checklist
> Bookkeeping: tick a box only when the step's verification command passed (and new files exist / diff vs baseline matches). Move `(CURRENT)`, update §6.5 Next Action + `Last verified`, append LOG.md entry. Every failed attempt → LOG.md + §6.4.
- [x] **Step 1:** Probe toolchain → gcc 15.2 + glib 2.88 present but **glib DEV HEADERS MISSING** (no sudo → no C build) → **helper language: Python 3 + GDBus** (fallback #2, verified working; `src/pi-awake-inhibit.py`).
- [x] **Step 2:** `test/helper.test.sh` (red: no binary) → `src/pi-awake-inhibit.py` → installed to `~/.local/bin/pi-awake-inhibit` → **T1–T4 PASS** (cookie visible after 5 s grace; `HasInhibit` true; SIGTERM exit 0 + released; PDEATHSIG orphan self-terminate + released).
- [x] **Step 3:** `test/keep-awake.test.ts` written → run → **failed as expected** (`ERR_MODULE_NOT_FOUND` for the extension).
- [x] **Step 4:** `extensions/keep-awake.ts` implemented (thin wrapper, type-only imports, spawn non-detached + `unref`) → `node --test test/` → **6/6 pass**.
- [x] **Step 5:** Typecheck `/tmp/tsconfig-keep-awake.json` + `npx -y -p typescript@5.9.2 tsc` → **0 errors**; both suites re-run green.
- [x] **Step 6 (Q2 approved):** `~/.config/powerdevilrc` backup → `powerdevilrc.bak-2026-11-18`; added `[AC][SuspendAndShutdown]` `AutoSuspendAction=1`, `AutoSuspendIdleTimeoutSec=900` (identical to active defaults; overridable in System Settings anytime). No powerdevil reload log (normal; KConfig file-watcher applies; real proof = criterion 8).
- [ ] **Step 7 (CURRENT, user-driven):** End-to-end real-world: (a) fresh pi session (extension loads at session start) → any turn → tray power popup should list `pi-keep-awake` (criterion 2, user-visible) and machine must NOT sleep during a long idle turn; (b) after turn settle, leave machine untouched → it must suspend ~15 min later (criterion 8). Escape hatch: `pkill -f pi-awake-inhibit`.

### 6.4 Negative Knowledge (Guardrails & Taboos)
- **Do NOT touch:** other extensions, pi release dir, KDE/logind *behavioral* config (Q2 item is the only exception, user-gated).
- **KDE timer is ONE-SHOT:** never rely on "KDE will retry a blocked idle-suspend" — it won't. Re-arm happens only via `InhibitionsChanged` (inhibition add/release), profile change, session active/inactive, daemon restart.
- **Never call AddInhibition via one-shot tools** (`busctl call`, `dbus-send`): cookie bound to caller connection; anonymous connection dies → powerdevil auto-releases immediately. Must hold a live connection (helper).
- **5 s add-grace on `AddInhibition`** (powerdevil de-bounce): Layer A (logind) is what protects the first 5 s of a turn.
- **RequiredPolicy values (powerdevil2):** `InterruptSession=1`, `ChangeScreenSettings=4` (NOT the old 2). Use 1.
- **Powerdevil's own logind inhibitor ≠ sleep inhibitor** (power-key handling only) — Layer A is mandatory, not redundant.
- No other idle-sleep path exists (logind IdleAction unset, AC DPMS off, KWin `GetSessionIdleTime` unsupported on Wayland, `IdleHint` unused) — do not build idle-time *query* machinery; the re-arm mechanism makes it unnecessary.
- **Do NOT take the applet's ScreenSaver (`org.freedesktop.ScreenSaver.Inhibit`) half** — screen dim/lock during idle turns is desired (power saving); only the `org.freedesktop.PowerManagement.Inhibit` (sleep) half.
- Prefer the **legacy fdo `Inhibit/UnInhibit`** interface for Layer B (proven by the user's own working tray toggle; no `types` bitmask needed) over the newer `PolicyAgent.AddInhibition` directly — both land in the same PolicyAgent state.
- `loginctl list-inhibitors` removed in this systemd version; `busctl … GetInhibitors` (logind) = polkit Access denied from our session. Verify via: helper process presence + `ActiveInhibitions` property (session bus, readable) + real-world criterion 8.
- **Hardened system-bus dbus policy here:** `Inhibit` is allowed ONLY via iface `org.freedesktop.login1.Manager`; the root-interface variant is denied by dbus-daemon ("2 matched rules") — that's why `systemd-inhibit` (Manager) works while busctl/GDBus root-interface calls fail.
- **GLib 2.88 `Gio.DBusConnection.new_for_address_sync` is broken against this machine's dbus-broker** ("tried to send a message other than Hello without being registered" even after sync connect). Use the well-worn path instead: set `DBUS_SESSION_BUS_ADDRESS` + `Gio.bus_get_sync(Gio.BusType.SESSION)` (verified working). Also: no `g-signal-disconnect` signal in this GLib's Python bindings — do NOT wire it (bus drop is handled by powerdevil's own service watcher + logind fd lifetime).
- `agent_end` is the WRONG release point (auto-continuation) — use `agent_settled`.
- Extension imports stay **type-only** (Node 26 native TS stripping, no package resolution).

### 6.5 Next Immediate Action
- Q1–Q3 all approved ("yes to all"); Steps 1–6 done and verified (evidence in LOG.md 2026-11-18 18:5x entry).
- **Now:** user performs Step 7 real-world verification in a FRESH pi session (extension loads at session start). If anything misbehaves: `pkill -f pi-awake-inhibit` (manual escape), then `bash test/helper.test.sh` + `node --test test/` to localize; helper manual debug: run `~/.local/bin/pi-awake-inhibit` in a terminal (logs to stderr).
