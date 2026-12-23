/**
 * Session name in the chat input's bottom border + nameless built-in footer.
 *
 * Two related display behaviors in ONE file, so deleting this single file
 * restores pi's original look and feel:
 *
 *  1. TOP BORDER (right side of the colored line above the text input):
 *         ─────────────────────────── ~/some/path ─
 *     Just the path (no session name), with `~` home abbreviation (same
 *     logic as the original footer). Stuck to the left: the beginning is
 *     always shown, only the right end gets `...`. When the agent is
 *     working, the spinner + message at the top left are rendered in the
 *     same theme blue as the session name (pi colors them via the
 *     indicator's spinnerColorFn/messageColorFn, recolored here for the
 *     `working` kind only; retry/compaction keep their own colors).
 *
 *  2. BOTTOM BORDER (left side of the colored line under the text input):
 *         ─ my session name ───────────────────────────
 *     Just the session name (no path); capped at 70 visible columns and
 *     "stuck to the left" — the beginning is always shown, only the right
 *     end gets `...`. No name set -> plain border. The name text itself is
 *     rendered in the theme's blue (`theme.fg("mdLink")` — blue in the
 *     dark/light/system themes) while the dashes stay border-colored. The
 *     editor factory only receives EditorTheme (borderColor + selectList,
 *     no blue token), so the full Theme is captured when the footer
 *     factory runs (interactive-mode passes the live theme singleton
 *     there); until then the name falls back to borderColor.
 *
 *  3. FOOTER: the original built-in footer minus its first (path/branch)
 *     line, which is gone entirely to save a row of UI space — the path
 *     is already shown in the top border:
 *         ↑12.3k ↓1.8k R9.8k W2.3k CH60% $0.12 CTX34%(auto)  model  2providers
 *
 *     Implemented by wrapping pi's real FooterComponent (exported from the
 *     package root) with a session shim and dropping its first line (the
 *     pwd/branch line) — so the token stats, context usage, model info and
 *     extension-status lines stay byte-identical to pi's built-in footer
 *     (including future pi footer updates).
 *
 * Pure display: does not touch session files and does not enter the LLM
 * context. Non-TUI modes are unaffected (setEditorComponent / setFooter are
 * no-ops outside the TUI).
 */

import path from "node:path";
import {
    FooterComponent,
    type AgentSession,
    CustomEditor,
    type ExtensionAPI,
    type ExtensionContext,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    sliceByColumn,
    stripTerminalSequences,
    visibleWidth,
} from "@earendil-works/pi-tui";

const MAX_NAME_WIDTH = 70;
const ELLIPSIS = "...";
const DASH = "─";

/**
 * Same `~` abbreviation as the built-in footer (formatCwdForFooter in
 * dist/modes/interactive/components/footer.js, not exported from the root):
 * home prefix becomes `~`, paths outside home stay raw.
 */
function formatCwd(cwd: string, home: string | undefined): string {
    if (!home) return cwd;
    const rel = path.relative(path.resolve(home), path.resolve(cwd));
    if (rel === "") return "~";
    if (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
        return `~${path.sep}${rel}`;
    }
    return cwd;
}

/**
 * Keep the beginning of the name ("stuck to the left"); when the name
 * exceeds MAX_NAME_WIDTH visible columns, keep the first 70 and append `...`.
 */
function capName(name: string): string {
    // If the name is wider than the cap, the 70-column slice is always a
    // proper prefix (some visible content lies beyond column 70), so the
    // truncation dots are always appended.
    if (visibleWidth(name) <= MAX_NAME_WIDTH) return name;
    return sliceByColumn(name, 0, MAX_NAME_WIDTH) + ELLIPSIS;
}

/**
 * Splice `label` into the LEADING run of border dashes of a single-line
 * (possibly ANSI-colored) border, left-anchored: `─ <label> <filler>`.
 * Only the leading run is touched, so everything after it (e.g. the
 * ` ↓ N more ` scroll indicator of a scrolled input) stays byte-identical.
 * When the label is wider than the run it is re-truncated from the right
 * (`...`), so the beginning of the name is never the part that gets cut.
 * Returns the original line when there is no room at all.
 */
function prependSessionName(
    borderLine: string,
    label: string,
    borderColor: (text: string) => string,
    labelColor: (text: string) => string = borderColor,
): string {
    const text = stripTerminalSequences(borderLine);
    const width = visibleWidth(text);

    // The leading run of border dashes (plain borders are all dashes; the
    // scroll-indicator variant starts with a dash run too).
    let runEnd = 0;
    while (runEnd < width && text[runEnd] === DASH) runEnd++;
    if (runEnd === 0) return borderLine;

    let outLabel = label;
    const budget = runEnd - 3; // 1 opening dash + 2 padding spaces
    if (budget <= 0) return borderLine; // no room at all
    if (visibleWidth(outLabel) > budget) {
        // Left-anchored: keep the beginning, truncate only the right end.
        outLabel =
            budget >= 4
                ? sliceByColumn(label, 0, budget - ELLIPSIS.length) + ELLIPSIS
                : sliceByColumn(label, 0, budget); // no room for dots: as much as fits
    }

    const fill = runEnd - visibleWidth(outLabel) - 3;
    // Dashes stay border-colored; only the name text gets labelColor (blue).
    const head =
        borderColor(`${DASH} `) +
        labelColor(outLabel) +
        borderColor(` ${DASH.repeat(fill)}`);
    if (runEnd === width) return head; // plain border: head only
    // Keep the remainder (scroll indicator + trailing dashes) untouched.
    return `${head}${sliceByColumn(borderLine, runEnd, width - runEnd)}`;
}

/**
 * Splice `label` into the TRAILING run of border dashes of a single-line
 * (possibly ANSI-colored) border, right-anchored: `<filler>─ <label> ─`.
 * The label text itself is left-anchored: when the label is wider than the
 * available run it is re-truncated from the right (`...`), so the beginning
 * of the path is never the part that gets cut. Everything before the
 * trailing run (spinner, ` ↑ N more ` scroll indicator) is kept
 * byte-identical. Returns the original line when there is no room at all.
 */
function appendPath(
    borderLine: string,
    label: string,
    borderColor: (text: string) => string,
): string {
    const text = stripTerminalSequences(borderLine);
    const width = visibleWidth(text);

    // The trailing run of border dashes (all top-border variants end in one).
    let runStart = width;
    while (runStart > 0 && text[runStart - 1] === DASH) runStart--;
    const trailing = width - runStart;
    if (trailing === 0) return borderLine;

    let outLabel = label;
    const budget = trailing - 3; // 2 padding spaces + 1 closing dash
    if (budget <= 0) return borderLine; // no room at all
    if (visibleWidth(outLabel) > budget) {
        // Left-anchored: keep the beginning, truncate only the right end.
        outLabel =
            budget >= 4
                ? sliceByColumn(label, 0, budget - ELLIPSIS.length) + ELLIPSIS
                : sliceByColumn(label, 0, budget); // no room for dots: as much as fits
    }

    const fill = trailing - visibleWidth(outLabel) - 3;
    const prefix = sliceByColumn(borderLine, 0, runStart);
    // One single colored segment for the spliced tail, like the plain border.
    return `${prefix}${borderColor(`${DASH.repeat(fill)} ${outLabel} ${DASH}`)}`;
}

/**
 * The border extension: same as pi's editor, but the top border shows the
 * path on the right and the bottom border shows just the session name on
 * the left (under the text input).
 */
class SessionNameEditor extends CustomEditor {
    constructor(
        tui: ConstructorParameters<typeof CustomEditor>[0],
        theme: ConstructorParameters<typeof CustomEditor>[1],
        keybindings: ConstructorParameters<typeof CustomEditor>[2],
        private readonly getNameLabel: () => string,
        private readonly getPathLabel: () => string,
        private readonly getTheme: () => Theme | undefined,
    ) {
        super(tui, theme, keybindings, { embedWorkingStatus: true });
    }

    /**
     * Blue per the current theme (resolved live per call, so theme
     * switches are picked up); borderColor fallback when no full Theme
     * has been captured yet or fg() throws.
     */
    private blueColor(text: string): string {
        const theme = this.getTheme();
        if (!theme) return this.borderColor(text);
        try {
            return theme.fg("mdLink", text);
        } catch {
            return this.borderColor(text);
        }
    }

    override setWorkingStatusIndicator(
        indicator: Parameters<CustomEditor["setWorkingStatusIndicator"]>[0],
    ): void {
        // Pi's WorkingStatusIndicator colors the spinner glyph and the
        // message via spinnerColorFn/messageColorFn (editor.borderColor
        // when embedded). Recolor only the `working` kind to the theme
        // blue, then refresh the cached display so the new color shows
        // immediately instead of on the next animation tick.
        if (indicator) {
            const duck = indicator as unknown as {
                kind?: unknown;
                spinnerColorFn?: unknown;
                messageColorFn?: unknown;
                updateDisplay?: () => void;
            };
            if (
                duck.kind === "working" &&
                typeof duck.spinnerColorFn === "function" &&
                typeof duck.messageColorFn === "function"
            ) {
                duck.spinnerColorFn = (text: string) => this.blueColor(text);
                duck.messageColorFn = (text: string) => this.blueColor(text);
                try {
                    duck.updateDisplay?.();
                } catch {
                    // Cached text refreshes on the next animation tick anyway.
                }
            }
        }
        super.setWorkingStatusIndicator(indicator);
    }

    protected override renderTopBorder(
        width: number,
        hiddenLineCount: number,
    ): string {
        const line = super.renderTopBorder(width, hiddenLineCount);
        const label = this.getPathLabel();
        return visibleWidth(label) > 0
            ? appendPath(line, label, this.borderColor)
            : line;
    }

    protected override renderBottomBorder(
        width: number,
        hiddenLineCount: number,
    ): string {
        const line = super.renderBottomBorder(width, hiddenLineCount);
        const label = this.getNameLabel();
        if (visibleWidth(label) === 0) return line;
        return prependSessionName(
            line,
            label,
            this.borderColor,
            (text) => this.blueColor(text),
        );
    }
}

/**
 * Session shim for the footer: satisfies everything FooterComponent reads,
 * with live getters (values are resolved at call time, so model switches
 * etc. are picked up), and masks sessionManager.getSessionName() so the
 * footer's first line never shows the `• <session name>` suffix.
 *
 * Not available to extensions (so the shim omits them, with graceful
 * fallbacks inside the footer): `routedModel` (virtual-model routing
 * indicator) and `modelRuntime` (subscription indicator).
 */
function createNamelessSession(ctx: ExtensionContext): AgentSession {
    const maskedSessionManager = new Proxy(ctx.sessionManager as object, {
        get(target, prop) {
            if (prop === "getSessionName") return () => undefined;
            const value = Reflect.get(target, prop);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });

    const shim = {
        get state() {
            return { model: ctx.model, thinkingLevel: ctx.thinkingLevel };
        },
        get model() {
            return ctx.model;
        },
        get routedModel() {
            return undefined;
        },
        modelRuntime: {
            isUsingSubscription: (_provider: string) => false,
        },
        getContextUsage: () => ctx.getContextUsage(),
        sessionManager: maskedSessionManager,
    };
    return shim as unknown as AgentSession;
}

/**
 * The built-in FooterComponent with the session name hidden. Delegates all
 * rendering to the real component, so output is identical to the default
 * footer apart from the name suffix. If a future pi version changes the
 * footer internals in a way the shim cannot satisfy, degrade to the last
 * good frame instead of throwing into the TUI render loop.
 */
class NamelessFooter {
    private readonly inner: FooterComponent;
    private lastLines: string[] = [];

    constructor(inner: FooterComponent) {
        this.inner = inner;
    }

    render(width: number): string[] {
        try {
            const lines = this.inner.render(width);
            // The real footer's first line is always the pwd/branch line;
            // drop it to save a row of UI space (stats + status lines stay).
            this.lastLines = lines.length > 1 ? lines.slice(1) : lines;
        } catch {
            // keep last good frame
        }
        return this.lastLines;
    }

    invalidate(): void {
        this.inner.invalidate();
    }

    dispose(): void {
        this.inner.dispose();
    }
}

export default function sessionNameBorder(pi: ExtensionAPI) {
    pi.on("session_start", (_event, ctx) => {
        if (ctx.mode !== "tui") return;

        // 1) Top border: just the path, on the right.
        const home = process.env.HOME ?? process.env.USERPROFILE;
        const getPathLabel = () => formatCwd(ctx.sessionManager.getCwd(), home);
        // 2) Bottom border: just the session name, on the left.
        const getNameLabel = () => {
            const name = (ctx.sessionManager.getSessionName() ?? "").trim();
            return name ? capName(name) : "";
        };
        // Captured from the footer factory below (the only factory that
        // receives the full Theme). The theme singleton is a live proxy,
        // so this stays current across theme switches.
        let capturedTheme: Theme | undefined;
        ctx.ui.setEditorComponent(
            (tui, theme, keybindings) =>
                new SessionNameEditor(
                    tui,
                    theme,
                    keybindings,
                    getNameLabel,
                    getPathLabel,
                    () => capturedTheme,
                ),
        );

        // 3) Footer: the original built-in footer without the `• name` suffix.
        ctx.ui.setFooter((_tui, theme, footerData) => {
            capturedTheme = theme;
            return new NamelessFooter(
                new FooterComponent(createNamelessSession(ctx), footerData),
            );
        });
    });
}
