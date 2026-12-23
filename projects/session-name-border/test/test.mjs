import { createJiti } from "file:///home/julian/.pi/agent/install/releases/1.9.0/node_modules/jiti/lib/jiti.mjs";
import { visibleWidth } from "/home/julian/.pi/agent/install/releases/1.9.0/node_modules/@earendil-works/pi-tui/dist/index.js";

// Mirror pi's own extension loader (loader.js getAliases()) so bare imports
// in the extension resolve exactly as they do inside pi.
const REL = "/home/julian/.pi/agent/install/releases/1.9.0/node_modules";
const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	interopDefault: true,
	alias: {
		"@earendil-works/pi-coding-agent": `${REL}/@earendil-works/pi-coding-agent/dist/index.js`,
		"@earendil-works/pi-tui": `${REL}/@earendil-works/pi-tui/dist/index.js`,
	},
});
const mod = jiti("/home/julian/.pi/agent/extensions/session-name-border.ts");
const modFactory = mod.default ?? mod;

let failures = 0;
function check(label, cond, extra = "") {
	if (cond) console.log(`ok   ${label}`);
	else {
		failures++;
		console.log(`FAIL ${label} ${extra}`);
	}
}

const DASH = "─";
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
// Bottom border = last line when no autocomplete menu is open.
// Top border = first line. The session NAME belongs on the LEFT of the
// BOTTOM border (under the text input); the PATH belongs on the RIGHT
// of the TOP border.
const bottomOf = (t) => t[t.length - 1];
const topOf = (t) => t[0];
// label: /home/julian/projects/demo + HOME=/home/julian -> ~/projects/demo
const PWD = "~/projects/demo"; // 15 cols

// --- mock ExtensionAPI, capture session_start registration -----------------
const handlers = {};
const pi = {
	on(event, handler) {
		(handlers[event] ??= []).push(handler);
		return () => {};
	},
	registerCommand() {},
};
modFactory(pi);
check("factory registers session_start handler", (handlers.session_start ?? []).length === 1);

let sessionName = "My Session";
const factories = [];
const footerFactories = [];
const makeCtx = () => ({
	mode: "tui",
	sessionManager: {
		getCwd: () => "/home/julian/projects/demo",
		getSessionName: () => sessionName,
	},
	model: undefined,
	thinkingLevel: undefined,
	getContextUsage: () => undefined,
	ui: {
		setEditorComponent: (f) => factories.push(f),
		setFooter: (f) => footerFactories.push(f),
	},
});
const ctx = makeCtx();
for (const h of handlers.session_start ?? []) h({ type: "session_start", reason: "startup" }, ctx);
check("setEditorComponent called once on session_start", factories.length === 1);
check("setFooter called once on session_start", footerFactories.length === 1);

// non-tui must not register
for (const h of handlers.session_start ?? [])
	h({ type: "session_start", reason: "startup" }, { mode: "rpc", sessionManager: {}, ui: {} });
check("no editor factory in non-tui mode", factories.length === 1);
check("no footer factory in non-tui mode", footerFactories.length === 1);

// --- mock tui / theme / keybindings ----------------------------------------
const tuiMock = { terminal: { rows: 40 }, requestRender() {} };
const themeMock = { borderColor: (s) => `\x1b[35m${s}\x1b[0m`, selectList: {} };
const kbMock = {};

const editor = factories[0](tuiMock, themeMock, kbMock);
check("editor instance created", editor && typeof editor.render === "function");

// --- blue session name: fallback before the footer factory runs -------------
// The editor factory only receives EditorTheme (borderColor + selectList),
// no blue token. The full Theme is captured when the footer factory runs
// (interactive-mode passes the live theme singleton there). Until then the
// name falls back to borderColor; afterwards it uses theme.fg("mdLink").
sessionName = "My Session";
let bt = editor.render(80);
check(
	"blue: no full theme yet -> name falls back to borderColor",
	bottomOf(bt) === `\x1b[35m${DASH} \x1b[0m\x1b[35mMy Session\x1b[0m\x1b[35m ${DASH.repeat(67)}\x1b[0m`,
	JSON.stringify(bottomOf(bt)),
);
const fullThemeMock = {
	fg: (color, s) => (color === "mdLink" ? `\x1b[34m${s}\x1b[0m` : s),
};
footerFactories[0](tuiMock, fullThemeMock, {});
bt = editor.render(80);
check(
	"blue: session name in theme blue (mdLink), dashes stay borderColor",
	bottomOf(bt) === `\x1b[35m${DASH} \x1b[0m\x1b[34mMy Session\x1b[0m\x1b[35m ${DASH.repeat(67)}\x1b[0m`,
	JSON.stringify(bottomOf(bt)),
);
check(
	"blue: top border path stays borderColor (no blue on top)",
	topOf(bt) === `\x1b[35m${DASH.repeat(62)} ${PWD} ${DASH}\x1b[0m` && !topOf(bt).includes("\x1b[34m"),
	JSON.stringify(topOf(bt)),
);
// Live lookup: changing the captured theme's fg must change the next render.
fullThemeMock.fg = (color, s) => (color === "mdLink" ? `\x1b[36m${s}\x1b[0m` : s);
bt = editor.render(80);
check(
	"blue: color resolved per render (theme switch picked up)",
	bottomOf(bt).includes("\x1b[36mMy Session\x1b[0m"),
	JSON.stringify(bottomOf(bt)),
);
fullThemeMock.fg = (color, s) => (color === "mdLink" ? `\x1b[34m${s}\x1b[0m` : s);

// --- case 0: no name -> path on top right, bottom plain ----------------------
sessionName = undefined;
let t = editor.render(80);
check("no name: 3+ lines", t.length >= 3);
check("no name: top 62 dash + ' ~/projects/demo ' + dash", strip(topOf(t)) === DASH.repeat(62) + ` ${PWD} ` + DASH && visibleWidth(topOf(t)) === 80, strip(topOf(t)));
check("no name: bottom border plain", strip(bottomOf(t)) === DASH.repeat(80) && visibleWidth(bottomOf(t)) === 80, strip(bottomOf(t)));

// --- case 1: short name, wide terminal -> bottom left ------------------------
sessionName = "My Session";
t = editor.render(80);
let plain = strip(bottomOf(t));
check(
	"short name: bottom '─ My Session ' + 67 dash",
	plain === `${DASH} My Session ` + DASH.repeat(67),
	plain,
);
check("short name: bottom width 80", visibleWidth(bottomOf(t)) === 80);
check("short name: top has path on right, no name", strip(topOf(t)) === DASH.repeat(62) + ` ${PWD} ` + DASH && !strip(topOf(t)).includes("My Session"), strip(topOf(t)));
check(
	"short name: bottom = borderColor dashes + blue name + borderColor dashes",
	bottomOf(t) === `\x1b[35m${DASH} \x1b[0m\x1b[34mMy Session\x1b[0m\x1b[35m ${DASH.repeat(67)}\x1b[0m`,
	JSON.stringify(bottomOf(t)),
);

// --- case 2: 100-char name -> capped 70 + dots, still fits width 80 ---------
sessionName = "a".repeat(100);
t = editor.render(80);
plain = strip(bottomOf(t));
check(
	"long name: bottom '─ ' + 70 a + '... ' + 4 dash",
	plain === `${DASH} ` + "a".repeat(70) + "... " + DASH.repeat(4) && visibleWidth(bottomOf(t)) === 80,
	plain,
);
check("long name: top path unaffected", strip(topOf(t)) === DASH.repeat(62) + ` ${PWD} ` + DASH, strip(topOf(t)));

// --- case 3: name exactly 70 chars (no cap dots) -----------------------------
sessionName = "b".repeat(70);
t = editor.render(80);
plain = strip(bottomOf(t));
check(
	"70-char name: no cap dots, filler 7 dash",
	plain === `${DASH} ` + "b".repeat(70) + " " + DASH.repeat(7),
	plain,
);

// --- case 4: name 71 chars (cap 70 + dots) -----------------------------------
sessionName = "c".repeat(71);
t = editor.render(80);
plain = strip(bottomOf(t));
check(
	"71-char name: cap 70 c + dots",
	plain === `${DASH} ` + "c".repeat(70) + "... " + DASH.repeat(4),
	plain,
);

// --- case 5: narrow terminal (60) with 100-char name -------------------------
sessionName = "d".repeat(100);
t = editor.render(60);
plain = strip(bottomOf(t));
check(
	"narrow 60: budget 57 -> 54 d + dots (no filler dash)",
	plain === `${DASH} ` + "d".repeat(54) + "... " && visibleWidth(bottomOf(t)) === 60,
	plain,
);
check("narrow 60: top path right", strip(topOf(t)) === DASH.repeat(42) + ` ${PWD} ` + DASH, strip(topOf(t)));

// --- case 6: very narrow (10) ------------------------------------------------
t = editor.render(10);
plain = strip(bottomOf(t));
check("narrow 10: name start 'dddd' + dots", plain === `${DASH} dddd... `, plain);
check("narrow 10: top path re-truncated '~/pr...'", strip(topOf(t)) === ` ~/pr... ` + DASH, strip(topOf(t)));

// --- case 7: very narrow (6) -> no ellipsis room -----------------------------
t = editor.render(6);
plain = strip(bottomOf(t));
check("narrow 6: 'ddd' only (no dots room)", plain === `${DASH} ddd `, plain);
check("narrow 6: top path '~/p' only (no dots room)", strip(topOf(t)) === ` ~/p ` + DASH, strip(topOf(t)));

// --- case 8: absurdly narrow (3) -> plain bottom border ----------------------
t = editor.render(3);
plain = strip(bottomOf(t));
check("narrow 3: plain bottom border", plain === DASH.repeat(3), plain);
check("narrow 3: plain top border (no room for path)", strip(topOf(t)) === DASH.repeat(3), strip(topOf(t)));

// --- case 9: working-status border (spinner on the TOP border) --------------
sessionName = "work";
editor.setWorkingStatusIndicator({
	renderInBorder: () => "\x1b[1m⠋ thinking...\x1b[0m",
	renderSpinnerInBorder: () => "\x1b[1m⠋\x1b[0m",
});
t = editor.render(70);
check(
	"working border: spinner preserved on top, path at right, no name",
	strip(topOf(t)).startsWith("── ⠋ thinking...") && strip(topOf(t)).endsWith(` ${PWD} ─`) && !strip(topOf(t)).includes("work") && visibleWidth(topOf(t)) === 70,
	strip(topOf(t)),
);
check(
	"working border: name at bottom left",
	strip(bottomOf(t)) === `${DASH} work ` + DASH.repeat(63) && visibleWidth(bottomOf(t)) === 70,
	strip(bottomOf(t)),
);
editor.setWorkingStatusIndicator(undefined);

// --- case 9b: working indicator recolored blue (spinner + message) ----------
// Real pi WorkingStatusIndicator colors via spinnerColorFn/messageColorFn
// (pi passes editor.borderColor for both when embedded). The editor must
// recolor only kind === "working" to the theme blue (mdLink) and refresh
// the cached display immediately; other kinds keep their own colors.
const magenta35 = (s) => `\x1b[35m${s}\x1b[0m`;
const fakeWorking = {
	kind: "working",
	spinnerColorFn: magenta35,
	messageColorFn: magenta35,
	updateCalls: 0,
	updateDisplay() {
		this.updateCalls++;
	},
	renderInBorder() {
		return `${this.spinnerColorFn("⠋")} ${this.messageColorFn("thinking...")}`;
	},
	renderSpinnerInBorder() {
		return this.spinnerColorFn("⠋");
	},
};
editor.setWorkingStatusIndicator(fakeWorking);
t = editor.render(70);
check(
	"working blue: spinner + message in mdLink blue, visible text unchanged",
	topOf(t).includes("\x1b[34m⠋\x1b[0m") &&
		topOf(t).includes("\x1b[34mthinking...\x1b[0m") &&
		!topOf(t).includes("\x1b[35m⠋") &&
		strip(topOf(t)).startsWith("── ⠋ thinking...") &&
		strip(topOf(t)).endsWith(` ${PWD} ─`),
	JSON.stringify(topOf(t)),
);
check(
	"working blue: cached display refreshed immediately on attach",
	fakeWorking.updateCalls >= 1,
	`updateCalls=${fakeWorking.updateCalls}`,
);
editor.setWorkingStatusIndicator(undefined);
const fakeRetry = {
	kind: "retry",
	spinnerColorFn: magenta35,
	messageColorFn: magenta35,
	renderInBorder() {
		return `${this.spinnerColorFn("⠋")} ${this.messageColorFn("retrying...")}`;
	},
	renderSpinnerInBorder() {
		return this.spinnerColorFn("⠋");
	},
};
editor.setWorkingStatusIndicator(fakeRetry);
check(
	"non-working indicator (retry) keeps its own colors",
	fakeRetry.spinnerColorFn("⠋") === magenta35("⠋") && fakeRetry.messageColorFn("x") === magenta35("x"),
	JSON.stringify(fakeRetry.spinnerColorFn("⠋")),
);
editor.setWorkingStatusIndicator(undefined);

// --- case 10: bottom scroll indicator (↓ N more) preserved -------------------
// With the cursor at the end, linesBelow is always 0 in render(), so call
// the bottom-border renderer directly with a hidden-line count — this is
// exactly what render() calls with `linesBelow`.
sessionName = "scroll-test";
// createScrollBorder(40, 8): 15 dash + ' ↓ 8 more ' + 15 dash;
// the leading 15-dash run is spliced, the indicator stays untouched.
plain = strip(editor.renderBottomBorder(40, 8));
check(
	"scroll border: name at bottom left, '↓ 8 more' preserved",
	plain === `${DASH} scroll-test ${DASH} ↓ 8 more ` + DASH.repeat(15) && visibleWidth(plain) === 40,
	plain,
);
check(
	"scroll border: name blue, scroll-indicator remainder untouched",
	editor.renderBottomBorder(40, 8).includes("\x1b[34mscroll-test\x1b[0m") &&
		editor.renderBottomBorder(40, 8).includes(`\x1b[35m ↓ 8 more ` + DASH.repeat(15)),
	JSON.stringify(editor.renderBottomBorder(40, 8)),
);
// integration: scrolled input -> top keeps '↑ 8 more', path spliced
// into the trailing dash run, truncated to '~/project...' (budget 12)
editor.setText(Array.from({ length: 20 }, (_, i) => `line${i}`).join("\n"));
t = editor.render(40);
check("scroll integration: top '↑ 8 more' preserved, path at right truncated", strip(topOf(t)) === DASH.repeat(15) + " ↑ 8 more " + ` ~/project... ` + DASH && !strip(topOf(t)).includes("scroll-test"), strip(topOf(t)));
check("scroll integration: bottom shows name (no scroll indicator, cursor at end)", strip(bottomOf(t)) === `${DASH} scroll-test ` + DASH.repeat(40 - 3 - 11), strip(bottomOf(t)));
editor.setText("");

// --- session switch: fresh ctx re-registers -----------------------------------
const ctx2 = makeCtx();
for (const h of handlers.session_start ?? []) h({ type: "session_start", reason: "resume" }, ctx2);
check("session switch: new factory registered", factories.length === 2);
const editor2 = factories[1](tuiMock, themeMock, kbMock);
// editor2 shares the module-level sessionName var via makeCtx closure
sessionName = "new session";
t = editor2.render(80);
check(
	"new session name at bottom left",
	strip(bottomOf(t)) === `${DASH} new session ` + DASH.repeat(80 - 3 - 11),
	strip(bottomOf(t)),
);

// --- live name update within same session (/name while running) ---------------
sessionName = "renamed via /name";
t = editor.render(80);
check(
	"live name update after /name",
	strip(bottomOf(t)).startsWith(`${DASH} renamed via /name `) && strip(topOf(t)).endsWith(` ${PWD} ─`) && !strip(topOf(t)).includes("renamed"),
	strip(bottomOf(t)),
);

// --- whitespace name -> plain bottom, path still on top -----------------------
sessionName = "   ";
t = editor.render(80);
check("whitespace name -> bottom plain", strip(bottomOf(t)) === DASH.repeat(80), strip(bottomOf(t)));
check("whitespace name -> top path still shown", strip(topOf(t)) === DASH.repeat(62) + ` ${PWD} ` + DASH, strip(topOf(t)));

// --- unicode width: CJK name (2 cols/char) ------------------------------------
sessionName = "会".repeat(40); // 80 visible columns
t = editor.render(90);
plain = strip(bottomOf(t));
check("CJK name: width 90, name at left", plain.startsWith(`${DASH} ` + "会".repeat(35) + "... ") && visibleWidth(bottomOf(t)) === 90, plain);
check("CJK name: capped (35 CJK = 70 cols + dots, no 36th)", plain.includes("会".repeat(35) + "...") && !plain.includes("会".repeat(36)));
check("CJK name: no path on bottom", !plain.includes("~") && !plain.includes("/"), plain);
check("CJK name: top path right", strip(topOf(t)) === DASH.repeat(72) + ` ${PWD} ` + DASH, strip(topOf(t)));

// --- cwd outside home -> raw path on top right, name only on bottom ----------
const ctx3 = {
	mode: "tui",
	sessionManager: {
		getCwd: () => "/opt/data/run",
		getSessionName: () => "outside",
	},
	model: undefined,
	thinkingLevel: undefined,
	getContextUsage: () => undefined,
	ui: {
		setEditorComponent: (f) => factories.push(f),
		setFooter: (f) => footerFactories.push(f),
	},
};
for (const h of handlers.session_start ?? []) h({ type: "session_start", reason: "resume" }, ctx3);
const editor3 = factories[2](tuiMock, themeMock, kbMock);
t = editor3.render(80);
check(
	"cwd outside home: name at bottom left, no path on bottom",
	strip(bottomOf(t)) === `${DASH} outside ` + DASH.repeat(70) && !strip(bottomOf(t)).includes("/opt"),
	strip(bottomOf(t)),
);
check(
	"cwd outside home: raw path on top right",
	strip(topOf(t)) === DASH.repeat(64) + ` /opt/data/run ` + DASH, // 13-col raw path
	strip(topOf(t)),
);

console.log(failures === 0 ? "\nALL PASSED" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
