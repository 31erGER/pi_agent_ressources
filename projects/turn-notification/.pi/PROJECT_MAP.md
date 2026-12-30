# PROJECT_MAP.md — Domain → Code Map

Project: **turn-notification**
Project dir (state): `~/.pi/agent/projects/turn-notification/`
Stack: single-file TypeScript Pi extension (loaded via `jiti`, no build step); FFmpeg/`ffplay` for audio; **`notify-send` / session D-Bus (`org.freedesktop.Notifications`) for visual toasts** (Linux/KDE Plasma 6.6.7, verified live).

| Human term | Technical mapping |
|---|---|
| "Play the sound when my turn is done" | `pi.on("agent_settled", ...)` handler in `notify-on-settle.ts` — the true "waiting for user input" moment. NOT `turn_end` / `agent_end`. |
| "The extension" | `~/.pi/agent/extensions/notify-on-settle.ts` (default-export factory; also exports `chime()` used by `confirmation-dialog.ts`). **Not inside the project dir.** |
| "The notification file" | `~/.pi/agent/notification/notification.wav` (existing 562 KB asset, played directly). |
| "Volume from 0 to 100" | `const VOLUME` at top of `notify-on-settle.ts`, passed 1:1 to `ffplay -volume`. |
| "Daemon" | Spawned subprocess with `{ detached: true, stdio: "ignore" }` + `unref()` — fire-and-forget. |
| "Make it active" | Auto-discovery: the file sits in `~/.pi/agent/extensions/` (global auto-discover dir, docs/extensions.md). The stale `settings.json` `extensions` entry was removed 2026-12-24 (user-approved cleanup). |
| "A toast / visual notification" | `notify-send -a "Pi" "<summary>" "<body>"` → session D-Bus → Plasma. Verified caps: body, body-hyperlinks, body-markup, icon-static, actions, persistence, inline-reply, sound. |
| "Toast on turn done (which context finished)" | `agent_settled` handler in `notify-on-settle.ts` calls `toast()`: TUI settle → title "Turn done", body "Session: <session name>" (`/name`, fallback "Pi"); if `PAPERCLIP_AGENT_ID` set → title "Paperclip", body = agent's human-readable name via `paperclipAgentName()` → `GET {PAPERCLIP_API_URL}/api/agents/me` (Bearer `PAPERCLIP_API_KEY`, 1.5 s cap, success-only cache), fallback `Agent <8-char ID>`; company dropped. Dialog toasts keep session-name title + their own body: risky-bash → "Command-Confirmation needed" (toast at the `ringBell()` spot in `confirmation-dialog.ts`); plan dialog → "Plan needs confirmation" (`plan-confirm.ts` `runPlanConfirmation`, title via `setSessionTitle()` seam). Runner env has IDs but no name — the API fetch is the bridge (future cleanup: runner injects `PAPERCLIP_AGENT_NAME`, Paperclip repo). The extension demonstrably loads in the user's Paperclip runs (observed 2026-12-24). |

## Verification Commands (no test suite / lint / build — jiti loads the file directly)
- Notification server reachable: `gdbus call --session --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications --method org.freedesktop.Notifications.GetServerInformation`
- Fire a test toast: `notify-send -a "Pi" "Pi"; echo exit=$?`
- Player present: `command -v ffplay`

## Out of scope / must not touch
- `~/.pi/agent/extensions/lmstudio.ts`, `token-counter.ts`, `confirmation-dialog.ts` (existing user extensions), `settings.json` (except approved `extensions` entries), `notification.wav`, anything under `~/.pi/agent/install/`.
