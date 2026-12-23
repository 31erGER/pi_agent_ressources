# SPEC.md — Active Technical Specification & State Anchor

## 1. Human Requirement (Original Intent)
> Show the current session's name (the one set with `/name <name>`) on the
> right side of the colored top line of the chat input field. The label text
> is stuck to the left: the beginning of the name is always shown, the name
> text is not bigger than 70 characters, and if it is longer, `...` dots are
> appended at the end of the (truncated) session name.

**v2:** the border label is footer-styled: `~/some/path • session name`
(`~` home-abbreviation, ` • ` separator, same path formatting as the
original footer).

**v3:** the built-in footer is **overridden in the SAME file** so that
deleting this single extension file restores pi's original look and feel.

**v4:** the footer override now drops the entire first
(path/branch) line of the built-in footer — not just the ` • name`
suffix — saving a row of UI space, since the path (and the name) are
already shown in the top border. The custom footer is the built-in footer
minus that pwd line, byte-identical on every remaining line.

**v9 (current):** the working animation (spinner + message) at the
top-left of the top border uses the same theme blue as the session
name. Pi's `WorkingStatusIndicator` colors both via
`spinnerColorFn`/`messageColorFn` (editor.borderColor when embedded);
`SessionNameEditor.setWorkingStatusIndicator()` recolors only
`kind === "working"` to `mdLink` blue and calls `updateDisplay()`
for an immediate refresh. Retry/compaction/branchSummary keep their
own colors; indicators without the colorFns are left untouched.

**v8:** the session NAME text on the bottom border is
rendered in the theme's blue (`theme.fg("mdLink")`, blue in the
built-in dark/light/system themes); the dashes stay border-colored.
The editor factory only receives `EditorTheme` (borderColor +
selectList — no blue token), so the full `Theme` is captured when the
footer factory runs (interactive-mode passes the live theme singleton
there) and resolved per render; before capture (or if `fg()` throws)
the name falls back to borderColor.

**v7:** split the two pieces of info across the two borders:
the session NAME on the LEFT of the BOTTOM border (under the text
input): `─ name ─────…` (no name → plain bottom border), and the
PATH back on the RIGHT of the TOP border: `────── ~/some/path ─`
(`~` abbreviation, path only — no name, no ` • `).

## 2. Technical Architecture & Data Flow
- **Top border (v7):** `SessionNameEditor` overrides
  `CustomEditor.renderTopBorder(width, hiddenLineCount)` (protected,
  called polymorphically by `Editor.render()`). `appendPath()` finds the
  TRAILING `─` run in the ANSI-stripped line and replaces it with one
  `borderColor`-colored segment `<filler>─ <path> ─`; everything before
  it (working-status spinner, ` ↑ N more ` scroll indicator) stays
  byte-identical via `sliceByColumn(line, 0, runStart)`.
- **Bottom border (v6):** `SessionNameEditor` overrides
  `Editor.renderBottomBorder(width, hiddenLineCount)` (protected, called
  polymorphically by `Editor.render()` — so autocomplete lines after the
  border are irrelevant). `prependSessionName()` finds the LEADING `─`
  run in the ANSI-stripped line and replaces it with one
  `borderColor`-colored segment `─ <label> <filler>`; the remainder of
  the line (e.g. the ` ↓ N more ` scroll indicator) is kept
  byte-identical via `sliceByColumn(line, runEnd, width - runEnd)`.
- **Labels (v7):** top = `formatCwd(cwd, HOME)` only (home → `~`,
  outside home → raw; git branch intentionally not shown), independent
  of whether a session name is set. Bottom = just `capName(name)` when
  a non-empty name is set; no/whitespace name → empty label → plain
  bottom border. The path is back in the top border, so the footer's
  pwd-line drop (v4) is justified again.
- **Truncation (labels "stuck to the left"):**
  1. Name part: `visibleWidth > 70` → first 70 visible columns + `...`
     (dots always appended on truncation — see fixed bug in §5).
  2. Bottom label wider than the leading-run budget (`runEnd - 3`):
     re-truncate from the right with `...` (no dots when budget < 4:
     show as much as fits; budget ≤ 0: plain border). On the
     scroll-indicator variant the budget is only the leading run
     (~half the width), so the name truncates before the ` ↓ N more `
     indicator is ever touched.
  3. Top path wider than the trailing-run budget (`trailing - 3`):
     re-truncate from the right with `...` (same rules). On the
     scroll-indicator variant the budget is only the trailing run, so
     the path truncates before the ` ↑ N more ` indicator is touched.
- **Footer (v4):** `ctx.ui.setFooter(factory)` — the factory wraps pi's
  **real `FooterComponent`** (root-exported) with a session shim and drops
  the first rendered line (always the pwd/branch line in the built-in
  component, `lines = [pwdLine, statsLine, ...statusLines]`):
  - shim getters resolve LIVE at call time from `ctx` (pi resolves
    ExtensionContext values at call time — verified in `runner.js
    createContext()`), so model/thinking-level/context-usage changes are
    picked up without extra event wiring;
  - `sessionManager` is a `Proxy` over `ctx.sessionManager` that masks
    **only** `getSessionName()` → `undefined`; every other method is bound
    and forwarded, so usage stats, cwd, etc. come from the real manager;
  - the wrapper `NamelessFooter` implements pi-tui `Component`
    (`render` + `invalidate`) and `dispose`; `render()` is guarded with
    try/catch → on any error it returns the last good frame instead of
    throwing into the TUI render loop.
  - Consequence: the custom footer's line 1 IS the token-stats line
    (context %, model info); line 2+ are the extension status lines. All
    byte-identical to the built-in footer's lines 2+ — golden-tested.
  - Not in the shim (not exposed to extensions): `routedModel`
    (virtual-model routing indicator) and `modelRuntime` (subscription
    `(sub)` indicator) → both fall back to plain-model display;
    `autoCompactEnabled` stays `true` → `(auto)` shown even if the user
    disabled auto-compact in settings (minor cosmetic edge).
- **Data / Control Flow:**
  ```
  /name <name> → setSessionName → session_info entry + session_info_changed
              → TUI re-render (built-in) → renderBottomBorder() [label live]
              (footer re-renders too, but its name getter is masked → no change)

  session_start(tui) → ctx.ui.setEditorComponent(editorFactory)
                      → ctx.ui.setFooter(footerFactory)   [both re-bound per session]
  footerFactory(tui, theme, footerData)
              → new NamelessFooter(new FooterComponent(shim(ctx), footerData))
  git branch change → interactive-mode's own onBranchChange subscription
              → requestRender → footer re-reads getGitBranch() [no wiring needed]
  ```
- **Acceptance Criteria:**
  1. Borders (v7): name only, LEFT of the BOTTOM border (no-name →
     plain bottom border, ` ↓ N more ` intact); path only, RIGHT of
     the TOP border (`~` abbreviation, raw outside home, spinner and
     ` ↑ N more ` intact). Mock suite green vs pi 1.9.0.
  2. Footer: equal to the real `FooterComponent` (same session, name
     hidden) **minus its first line** — golden differential at widths
     200/100/60/30; no path text anywhere in the custom footer; name
     changes do not affect it; the real footer does follow renames.
  3. Single-file footprint: deleting
     `~/.pi/agent/extensions/session-name-border.ts` restores BOTH the
     original border and the original footer.
  4. Non-TUI modes unaffected (setEditorComponent + setFooter are no-ops in
     the runner; handler is also guarded by `ctx.mode !== "tui"`).

## 3. Surgical File Map (Strict Scope Boundary)
- `~/.pi/agent/extensions/session-name-border.ts` — **the single extension**:
  - `formatCwd()` — `~` abbreviation (replicated, unexported in pi).
  - `capName()` — 70-column name cap + `...`.
  - `appendPath()` — trailing-dash-run splice of the TOP border.
  - `prependSessionName()` — leading-dash-run splice of the BOTTOM
    border, left-anchored fitting, remainder kept byte-identical.
  - `SessionNameEditor extends CustomEditor` — `renderTopBorder()` +
    `renderBottomBorder()` overrides (v7; v1–v5 spliced the top border
    via `render()`).
  - `createNamelessSession(ctx)` — live session shim + name-masking Proxy.
  - `NamelessFooter` — Component wrapper around the real `FooterComponent`
    (`render` drops the pwd line + last-good-frame fallback, `invalidate`,
    `dispose`).
  - factory: `pi.on("session_start", …)` → setEditorComponent + setFooter.
- `~/.pi/agent/projects/session-name-border/.pi/SPEC.md` — this spec.
- `~/.pi/agent/projects/session-name-border/test/` — `test.mjs` (mock
  checks, real CustomEditor + mock theme), `test-real-loader.mjs` (real
  loader + golden footer differential), `tsconfig.json` (strict vs 1.9.0).
- (read-only refs — active pi **1.9.0**; tests were re-pointed from
  1.5.0, whose release dir no longer exists)
  - `dist/modes/interactive/components/footer.js` — real `FooterComponent`:
    `getSessionStats()` (entry scan + `getContextUsage()`), `render()`
    (pwd/branch/name line, stats line, extension statuses); uses the
    **module-global** interactive `theme` (needs `initTheme()` outside TUI);
    `invalidate()`/`dispose()` are no-ops (provider owns the git watcher).
  - `dist/core/footer-data-provider.d.ts` — `ReadonlyFooterDataProvider =
    Pick<FooterDataProvider, getGitBranch | getExtensionStatuses |
    getAvailableProviderCount | onBranchChange>` (what `setFooter` passes).
  - `dist/modes/interactive/interactive-mode.js:2041-2058` —
    `setExtensionFooter`: dispose old, clear container, `factory(this.ui,
    theme, this.footerDataProvider)`, addChild; line 817: its own
    `onBranchChange` → requestRender (independent of the footer instance).
  - `dist/core/extensions/runner.js` — `setFooter: () => {}` no-op outside
    TUI; `createContext()` — **all ExtensionContext values are live
    getters** ("resolved at call time").
  - `dist/core/extensions/loader.js` — `loadExtensions(paths, cwd,
    eventBus?, runtime?)` is **async** and NOT root-exported in 1.5.0.
  - `Extension.handlers: Map<string, HandlerFn[]>` (array of functions).

## 4. Atomic Execution Checklist
- [x] **Step 1:** v1 recon (name storage/event, border, editor wiring).
- [x] **Step 2:** v1 extension + verification (all green).
- [x] **Step 3 (v2):** `~/path • name` border label, re-verified all green.
- [x] **Step 10 (v9):** working animation (spinner + message) in the
  same theme blue via `setWorkingStatusIndicator()` recolor of the
  `working` kind only. `test.mjs` 49 checks + real-loader +
  `tsc --strict` green vs 1.9.0.
- [x] **Step 8 (v8):** session name in theme blue (`mdLink`) on the
  bottom border, dashes stay borderColor; full Theme captured via the
  footer factory, resolved per render, borderColor fallback.
  `test.mjs` 46 checks + real-loader + `tsc --strict` green vs 1.9.0.
- [x] **Step 7 (v7):** path back on the RIGHT of the TOP border
  (`formatCwd`, path only); name stays LEFT of the bottom border. Both
  suites + `tsc --strict` green vs pi 1.9.0.
- [x] **Step 5 (v6):** name-only, LEFT of the BOTTOM border (under the
  input); top border untouched; tests re-pointed 1.5.0 → 1.9.0, both
  suites + `tsc --strict` green.
- [x] **Step 4 (v3→v4):** footer override in the same file (v4: pwd line
  dropped, not just the name suffix):
  - recon: `setFooter` API + `ReadonlyFooterDataProvider` surface;
    `FooterComponent` root-exported; ExtensionContext live getters;
    interactive-mode footer wiring (no `invalidate` calls on custom footers).
  - implementation: `createNamelessSession` + `NamelessFooter` wrapper.
  - verification (all green vs live pi 1.5.0):
    - `test.mjs` 34 checks (border: no-name path, short/70/71/100-char,
      widths 3–100, spinner border, `↑ 8 more` scroll border, session
      switch, live `/name`, whitespace name, CJK, non-home cwd).
    - `test-real-loader.mjs` 20 checks: real loader zero errors;
      **golden differential**: custom footer == real `FooterComponent`
      (masked name) minus its pwd line at widths 200/100/60/30; no path
      text anywhere in the custom footer (line 1 starts with `↑`);
      rename leaves custom footer unchanged while real footer follows;
      nameless case == real nameless footer minus pwd line; dispose ok.
    - `tsc --strict` vs 1.5.0 `.d.ts`: clean (required adding
      `invalidate()` to the wrapper — pi-tui `Component` mandates it).
- [ ] **Step 9 (user):** live-TUI smoke test (v7/v8):
  - bottom border: session name in blue, dashes in border color.
  - top border: `~/…` on the RIGHT above the input (raw path outside
    home); spinner still works when thinking; scrolled input →
    ` ↑ N more ` intact with the path truncated after it.
  - bottom border: `/name short` → `─ short ─…` on the LEFT under the
    input; 100-char name → 70 + `...`; `/name ''` → plain bottom
    border; narrow terminal.
  - footer: unchanged from v4 (one row shorter, no path/branch line).
  - delete the extension file → both borders and footer revert to stock.

## 5. Negative Knowledge (Guardrails & Taboos)
- **Single file is a hard requirement** (user: deleting the one file must
  restore original behavior — no companion files).
- **Do NOT** replicate the footer render logic by hand: wrap the real
  `FooterComponent` instead — byte-identical by construction and immune to
  pi footer updates. (Fallback last-good-frame guard covers the case where
  a future pi change breaks the shim.)
- **Do NOT** import deep `dist/` paths from the extension (jiti only
  aliases package roots): `formatCwdForFooter` and `initTheme` stay
  replicated/absent in the extension; the real `FooterComponent` is fine
  because it IS root-exported.
- **Found & fixed (v3):** `capName` dropped the `...` when the 70-column
  slice landed exactly on 70 cols (the `width < 70` condition) — a 100-char
  name rendered 70 chars with NO dots. Now: dots always appended whenever
  `visibleWidth(name) > 70` (the slice is then always a proper prefix).
- **Found (v3, pi 1.5.0 API drift vs 1.4.0):**
  - `loadExtensions` no longer root-exported → deep import
    `dist/core/extensions/loader.js` (tests only); it is now `async`.
  - `ext.handlers.get(event)` values are `HandlerFn[]` (arrays), not single
    functions.
  - pi-tui `Component` **requires** `invalidate()` — missing it fails
    `tsc` and the `setFooter` signature.
  - Rendering `FooterComponent` outside the TUI throws "Theme not
    initialized" until `initTheme()` (deep import
    `dist/modes/interactive/theme/theme.js`) — tests only; in the real TUI
    the theme is already initialized.
- **Known footer-shim limitations (accepted):** no virtual-model routing
  indicator (`routedModel`), no `(sub)` subscription suffix
  (`modelRuntime`), `(auto)` always shown (`autoCompactEnabled` not
  reachable from extensions).
- **Do NOT** touch: session files, LLM context,
  `sendMessage`/`appendEntry`, working-status/scroll logic, git-branch
  caching (provider-owned). Both borders are ours now (v7) — via the
  `renderTopBorder`/`renderBottomBorder` overrides only; the top border
  must still go through `embedWorkingStatus` for the spinner.
- **Do NOT** add an extension-side `session_info_changed` handler: the TUI
  already re-renders on it; all label/footer data is read live.
- **Do NOT** use the official example's `fitBorder` (truncates the wrong
  side for a left-anchored label).
- **Do NOT** construct the editor with `paddingX`/`autocompleteMaxVisible`
  (copied from the default editor by `setCustomEditorComponent`); only
  `embedWorkingStatus: true` must be set explicitly.
- **Known pitfall:** working-status / `↑ N more` border variants are built
  from separate colored segments → splice by visible columns
  (`sliceByColumn`), never string indices.
- **Known pitfall:** the bottom border's LEADING `─` run and the top
  border's TRAILING `─` run are the ONLY regions to splice into;
  everything outside them (` ↓ N more ` / ` ↑ N more ` scroll
  indicators, spinner) must stay byte-identical. `sliceByColumn`'s
  3rd arg is a LENGTH, not an end column.

## 6. Next Immediate Action
- **Target:** v9 (v8 + blue working animation, top-left) code
  complete and verified vs pi 1.9.0 — both suites ALL PASSED (49 mock
  checks), `tsc --strict` clean.
- **Next Command:** user live-TUI smoke test of both borders (path
  top-right; name bottom-left; `/name ''` → plain bottom border),
  then delete-file revert check. Re-run harness any time:
  `cd ~/.pi/agent/projects/session-name-border/test &&
  node test.mjs && node test-real-loader.mjs` (tsc:
  `npx -y -p typescript@5 tsc -p test/tsconfig.json`).
