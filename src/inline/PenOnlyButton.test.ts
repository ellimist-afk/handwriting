// The pen only toolbar button: a fold list row like the rest, on no toolbar while it is the bottom row; real strips, sliced command and load text.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { transformSync } from "esbuild";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import onloadSource from "../PluginOnload.ts?raw";
import {
	DEFAULT_FOLD_ORDER,
	foldOrder,
	MobileTools,
	normalizeFoldOrder,
	PEN_INK_TOGGLE,
	setStripFoldOrder,
	stripButtonFace,
	type MobileToolsHost,
} from "./MobileTools";
import * as mobileTools from "./MobileTools";
import { addStripSurface, refreshAllStrips } from "./InkOverlay";
import { clearToolPicked } from "./MouseInk";
import { deviceHasNeverSeenAPen, penHardwareEverSeen, resetPenToolsForTest, restorePenHardwareEverSeen } from "./PenToolsMode";
import { penInkEnabled, resetPenInkForTest } from "./PenInk";
import * as penOnly from "./PenOnlyTouch";
import {
	penOnlyEnabled,
	resetPenOnlyForTest,
	setPenOnly,
	setPenOnlyStore,
	togglePenOnly,
	type PenOnlyStore,
} from "./PenOnlyTouch";
import penOnlySource from "./PenOnlyTouch.ts?raw";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { tl } from "../i18n/tl";

const ID = "handwriting:pen-only-toggle";
const NAME = "Pen only mode (touch off)";
const KEYBOARD = "Keyboard mode (pen input off)";

/** The toolbar at base 3d22c819 on a device that has held a pen, button for button, in build order. */
const BASE_BUTTONS = [
	"handwriting:inline-tool-pen",
	"handwriting:inline-tool-highlighter",
	"handwriting:inline-tool-eraser",
	"handwriting:inline-tool-lasso",
	"handwriting:inline-tool-space",
	"handwriting:inline-tool-pan",
	PEN_INK_TOGGLE,
	"handwriting:delete-selected-ink",
	"handwriting:copy-selected-ink",
	"handwriting:paste-ink",
	"editor:undo",
	"editor:redo",
];

const PEN = "handwriting:inline-tool-pen";
const HIGHLIGHTER = "handwriting:inline-tool-highlighter";
const ERASER = "handwriting:inline-tool-eraser";
const LASSO = "handwriting:inline-tool-lasso";
const SPACE = "handwriting:inline-tool-space";
const PAN = "handwriting:inline-tool-pan";
const DELETE = "handwriting:delete-selected-ink";
const COPY = "handwriting:copy-selected-ink";
const PASTE = "handwriting:paste-ink";
const UNDO = "editor:undo";
const REDO = "editor:redo";

// The toolbars below are its PLACES, in the order they are built: this suite's fake runs no layout pass, and the
// layout (unchanged) fills the movable places from the saved order. The render test reads the laid-out row.
/** 1.5.4's toolbar on a pen device: three movable places after Lasso, two after Delete, one after Undo. */
const ROW_154 = [PEN, HIGHLIGHTER, ERASER, LASSO, SPACE, PAN, PEN_INK_TOGGLE, DELETE, COPY, PASTE, UNDO, REDO];
/** Alan's picture, state 2, as a fold order (first leaves first): the list reads Space, Copy, Paste, Keyboard, pen only, Redo, Pan. */
const STATE_2 = [PAN, REDO, ID, PEN_INK_TOGGLE, PASTE, COPY, SPACE];
/** State 2's toolbar: pen only built in Pan's place, the same length. */
const ROW_STATE_2 = [PEN, HIGHLIGHTER, ERASER, LASSO, SPACE, ID, PEN_INK_TOGGLE, DELETE, COPY, PASTE, UNDO, REDO];
/** Pen only dragged from the bottom to row 5 and nothing else: Redo becomes the bottom row. */
const UP = [REDO, PAN, ID, PEN_INK_TOGGLE, PASTE, COPY, SPACE];
/** Its toolbar: Redo off and pen only in its place, so still three after Lasso, two after Delete, one after Undo. */
const ROW_UP = [PEN, HIGHLIGHTER, ERASER, LASSO, SPACE, PAN, PEN_INK_TOGGLE, DELETE, COPY, PASTE, UNDO, ID];
/** A 1.5.4 saved order, the user's own, with no pen only in it. */
const SAVED_154 = [SPACE, REDO, PEN_INK_TOGGLE, COPY, PASTE, PAN];
/** 1.5.4's toolbar for that order: the same places. */
const ROW_SAVED_154 = ROW_154;
/** The device key df112e49 saved for its switch: never read now. */
const OLD_SWITCH_KEY = "handwriting-device-pen-only-button";

/** This device's local store, kept in a map so a reload can read back what was saved. */
function deviceStore(seed: Record<string, string> = {}): { saved: Map<string, string>; store: PenOnlyStore } {
	const saved = new Map(Object.entries(seed));
	return { saved, store: { load: (key) => saved.get(key) ?? null, save: (key, value) => void saved.set(key, value) } };
}

/** The strips' listener for a new fold order, looked up by name so a build without it reads as absent. */
function foldHook(): ((fn: (() => void) | null) => void) | null {
	const hook = (mobileTools as unknown as Record<string, unknown>).onStripFoldOrderChange;
	return typeof hook === "function" ? (hook as (fn: (() => void) | null) => void) : null;
}

/** The load's listener for a new fold order, sliced out of PluginOnload.ts and run with the given surfaces. */
function wireFoldLikeLoad(rebuildNotes: () => void, pdfs: Array<{ ensureTools(): void }>): void {
	const src = onloadSource.replace(/\r\n/g, "\n");
	const at = src.indexOf("onStripFoldOrderChange(");
	expect(at, "the load wires a new fold order to every open toolbar").toBeGreaterThan(0);
	const close = "\n\t\t});";
	const end = src.indexOf(close, at);
	expect(end).toBeGreaterThan(at);
	const js = transformSync(src.slice(at, end + close.length), { loader: "ts", target: "es2022" }).code;
	const plugin = { pdfInk: new Map(pdfs.map((p, i) => [i, p] as const)) };
	new Function("onStripFoldOrderChange", "refreshPenToolsAll", js).call(plugin, foldHook(), rebuildNotes);
}

/** The registered pen only command's callback, sliced out of RegisterCommands.ts and run against the real module. */
function penOnlyCommand(): () => void {
	const src = commandsSource.replace(/\r\n/g, "\n");
	const at = src.indexOf('id: "pen-only-toggle",');
	expect(at, "the pen only command is registered").toBeGreaterThan(0);
	const end = src.indexOf("\n\t\t});", at);
	expect(end).toBeGreaterThan(at);
	const js = transformSync(`return { ${src.slice(at, end)} };`, { loader: "ts", target: "es2022" }).code;
	const names = ["togglePenOnly", "refreshAllStrips", "tl"];
	const spec = new Function(...names, js)(togglePenOnly, refreshAllStrips, tl) as { callback: () => void };
	return spec.callback;
}

/** What the plugin's load wires between the pen only switch and the open toolbars. */
function wireLikeLoad(): void {
	const src = onloadSource.replace(/\r\n/g, "\n");
	const hook = (penOnly as unknown as Record<string, unknown>).onPenOnlyChange;
	if (typeof hook === "function" && src.includes("onPenOnlyChange(refreshAllStrips)")) (hook as (fn: () => void) => void)(refreshAllStrips);
}

const host = (over: Partial<MobileToolsHost>): MobileToolsHost => ({
	exec: () => {},
	activeTool: () => "pen",
	setPlacement: () => {},
	eraserOn: () => false,
	eraserWholeStroke: () => false,
	setEraserWholeStroke: () => {},
	lassoOn: () => false,
	spaceOn: () => false,
	panOn: () => false,
	toolColor: () => "#000000",
	eraserRadiusPx: () => 10,
	setEraserRadiusPx: () => {},
	inkSizeMult: () => 1,
	setInkSizeMult: () => {},
	canUndo: () => false,
	canRedo: () => false,
	canPasteInk: () => false,
	mouseInkOn: () => false,
	armMouseInkQuietly: () => {},
	disarmMouseInkQuietly: () => {},
	toast: () => {},
	recordingOn: () => false,
	hasInkSelection: () => false,
	paletteFor: () => [],
	pickColor: () => {},
	presetsFor: () => [],
	applyPreset: () => {},
	starPreset: () => {},
	forgetPreset: () => {},
	setEditorFocus: () => {},
	penInksHere: () => penInkEnabled(),
	hasTouch: () => true,
	...over,
});

interface Built {
	doc: FakeDoc;
	pane: FakeEl;
	execs: string[];
	button: FakeEl | null;
	strip: MobileTools;
	close(): void;
}

const open: Array<() => void> = [];

/** One open toolbar, registered for the all-strips repaint the way a surface registers its own. */
function build(over: Partial<MobileToolsHost> = {}): Built {
	const doc = new FakeDoc();
	const pane = new FakeEl("div", doc);
	const execs: string[] = [];
	const command = penOnlyCommand();
	const strip = new MobileTools(
		pane as unknown as HTMLElement,
		host({
			exec: (id) => {
				execs.push(id);
				if (id === ID) command();
			},
			...over,
		})
	);
	const unregister = addStripSurface(() => strip.refresh());
	let closed = false;
	const close = (): void => {
		if (closed) return;
		closed = true;
		unregister();
		strip.destroy();
	};
	open.push(close);
	doc.flushFrames();
	return { doc, pane, execs, button: pane.findByTipLabel(NAME), strip, close };
}

/** An open toolbar and its surface's rebuild: a strip whose buttons no longer match is dropped and built again. */
function surface(over: Partial<MobileToolsHost> = {}): { now(): Built; ensure(): void } {
	let b = build(over);
	return {
		now: () => b,
		ensure: () => {
			if (!b.strip.stale()) return;
			b.close();
			b = build(over);
		},
	};
}

const ids = (b: Built): string[] => b.strip.buttons.map((x) => x.spec.commandId);

/** The toolbar's first row in DOM order, left to right, by command id (with no layout pass: its places). */
function laidOut(b: Built): string[] {
	const out: string[] = [];
	for (const el of (b.strip.face as unknown as FakeEl).children) {
		const hit = b.strip.buttons.find((x) => (x.el as unknown) === el);
		if (hit) out.push(hit.spec.commandId);
	}
	return out;
}

function tap(b: Built, pointerType: "pen" | "touch" | "mouse"): void {
	if (!b.button) throw new Error("no pen only button on this toolbar");
	b.button.fire("pointerdown", { pointerType });
	b.button.fire("click", { pointerType });
	b.doc.flushFrames();
}

const lit = (b: Built): boolean | null => (b.button ? b.button.classes.has("is-active") : null);

function flush(...all: Built[]): void {
	for (const b of all) b.doc.flushFrames();
}

describe("pen only button, dragged up the Settings list", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		resetPenOnlyForTest();
		clearToolPicked();
		wireLikeLoad();
		setStripFoldOrder(STATE_2);
	});
	afterEach(() => {
		for (const done of open.splice(0)) done();
		setStripFoldOrder(DEFAULT_FOLD_ORDER);
		resetPenOnlyForTest();
		resetPenInkForTest();
		resetPenToolsForTest();
		clearToolPicked();
	});

	it("cell 1: on a device that has held a pen it is built in Pan's place, just before Keyboard; with no pen it is not built", () => {
		const noPen = deviceHasNeverSeenAPen();
		const mouseOnly = build({ hasTouch: () => false });
		const touch = build({ hasTouch: () => true });
		const fingerInk = build({ hasTouch: () => true, fingerInkAvailable: () => true });
		const absent = { mouseOnly: mouseOnly.button, touch: touch.button, fingerInk: fingerInk.button };
		const fingerInkKeyboard = fingerInk.pane.findByTipLabel(KEYBOARD) !== null;

		restorePenHardwareEverSeen();
		const pen = build({ hasTouch: () => true });
		const keyboard = pen.pane.findByTipLabel(KEYBOARD);
		const row = keyboard?.parentElement?.children ?? [];
		const face = stripButtonFace(ID);
		expect(
			{
				noPen,
				absent,
				fingerInkKeyboard,
				penSeen: penHardwareEverSeen(),
				built: pen.button !== null,
				inPansPlace: pen.button !== null && keyboard !== null && row.indexOf(pen.button) === row.indexOf(keyboard) - 1,
				face: face && { label: face.label, icon: face.icon },
			},
			"absent with no pen, built in Pan's place once a pen has been held, named like the Settings row"
		).toEqual({
			noPen: true,
			absent: { mouseOnly: null, touch: null, fingerInk: null },
			fingerInkKeyboard: true,
			penSeen: true,
			built: true,
			inPansPlace: true,
			face: { label: NAME, icon: "pointer-off" },
		});
	});

	it("cell 2: a tap runs the pen only command, turns the mode on and lights the button; the Settings row's value agrees", () => {
		restorePenHardwareEverSeen();
		const b = build();
		const before = { on: penOnlyEnabled(), lit: lit(b) };
		tap(b, "touch");
		expect(
			{ before, after: { on: penOnlyEnabled(), lit: lit(b) }, execs: b.execs },
			"off and dark, then one command run: on and lit"
		).toEqual({ before: { on: false, lit: false }, after: { on: true, lit: true }, execs: [ID] });
	});

	it("cell 3: the command, the Settings row's switch and the button on another toolbar light it on every open toolbar", () => {
		restorePenHardwareEverSeen();
		const a = build();
		const b = build({ hasTouch: () => false });
		penOnlyCommand()();
		flush(a, b);
		const command = [lit(a), lit(b)];
		setPenOnly(false);
		flush(a, b);
		const rowOff = [lit(a), lit(b)];
		setPenOnly(true);
		flush(a, b);
		const rowOn = [lit(a), lit(b)];
		const noticeCalls = penOnlySource.includes('button.addEventListener("click", () => setPenOnly(false));');
		setPenOnly(false);
		flush(a, b);
		const noticeTurnOff = [lit(a), lit(b)];
		tap(a, "touch");
		flush(a, b);
		const otherButton = [lit(a), lit(b)];
		expect(
			{ command, rowOff, rowOn, noticeCalls, noticeTurnOff, otherButton },
			"each switch repaints both toolbars"
		).toEqual({
			command: [true, true],
			rowOff: [false, false],
			rowOn: [true, true],
			noticeCalls: true,
			noticeTurnOff: [false, false],
			otherButton: [true, true],
		});
	});

	it("cell 3b: a toolbar built with the mode already saved on is lit", () => {
		restorePenHardwareEverSeen();
		setPenOnlyStore({ load: () => "true", save: () => {} });
		const b = build();
		expect({ on: penOnlyEnabled(), lit: lit(b) }, "saved on, built lit").toEqual({ on: true, lit: true });
	});

	it("cell 5: with the mode on, a pen tap on it turns the mode off, and so does a finger tap", () => {
		restorePenHardwareEverSeen();
		setPenOnly(true);
		const b = build();
		const before = lit(b);
		tap(b, "pen");
		const pen = { on: penOnlyEnabled(), lit: lit(b) };
		setPenOnly(true);
		flush(b);
		tap(b, "touch");
		const finger = { on: penOnlyEnabled(), lit: lit(b) };
		expect({ before, pen, finger }, "lit while on; either tap turns it off and darkens it").toEqual({
			before: true,
			pen: { on: false, lit: false },
			finger: { on: false, lit: false },
		});
	});
});

describe("pen only, a normal row: the list's bottom row is on no toolbar", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetPenInkForTest();
		resetPenOnlyForTest();
		clearToolPicked();
		wireLikeLoad();
		setStripFoldOrder(DEFAULT_FOLD_ORDER);
	});
	afterEach(() => {
		for (const done of open.splice(0)) done();
		foldHook()?.(null);
		setStripFoldOrder(DEFAULT_FOLD_ORDER);
		resetPenOnlyForTest();
		resetPenInkForTest();
		resetPenToolsForTest();
		clearToolPicked();
	});

	it("row cell 3: fresh, and with a 1.5.4 saved order, every toolbar is 1.5.4's button for button and pen only is the bottom row", () => {
		restorePenHardwareEverSeen();
		const fresh = [build(), build({ hasTouch: () => false })].map(laidOut);
		setStripFoldOrder(normalizeFoldOrder(SAVED_154));
		const saved154 = [build(), build({ hasTouch: () => false })].map(laidOut);
		setStripFoldOrder(DEFAULT_FOLD_ORDER);
		setPenOnlyStore(deviceStore({ [OLD_SWITCH_KEY]: "true" }).store);
		const oldSwitchOn = laidOut(build());
		expect(
			{
				bottom: DEFAULT_FOLD_ORDER[0],
				nothingSaved: normalizeFoldOrder(undefined)[0],
				read154: normalizeFoldOrder(SAVED_154),
				fresh,
				saved154,
				oldSwitchOn,
			},
			"pen only leaves first, so it is the bottom row, and no toolbar gains a button"
		).toEqual({
			bottom: ID,
			nothingSaved: ID,
			read154: [ID, ...SAVED_154],
			fresh: [ROW_154, ROW_154],
			saved154: [ROW_SAVED_154, ROW_SAVED_154],
			oldSwitchOn: ROW_154,
		});
	});

	it("row cell 4: pen only dragged up, then back down: a note's and a PDF's toolbar follow at once, the same length, and a reload keeps each", () => {
		restorePenHardwareEverSeen();
		const note = surface();
		const pdf = surface({ hasTouch: () => false });
		wireFoldLikeLoad(() => note.ensure(), [{ ensureTools: () => pdf.ensure() }]);
		const both = (): string[][] => [laidOut(note.now()), laidOut(pdf.now())];
		/** A plugin load: the saved order read back off disk, then fresh toolbars. */
		const reload = (): string[][] => {
			setStripFoldOrder(normalizeFoldOrder(JSON.parse(JSON.stringify(foldOrder))));
			return [laidOut(build()), laidOut(build({ hasTouch: () => false }))];
		};
		const before = both();
		setStripFoldOrder(UP);
		const up = both();
		const upReload = reload();
		setStripFoldOrder(STATE_2);
		const state2 = both();
		const state2Reload = reload();
		setStripFoldOrder(DEFAULT_FOLD_ORDER);
		const down = both();
		const downReload = reload();
		expect(
			{ before, up, upReload, state2, state2Reload, down, downReload },
			"each new order rebuilds both toolbars: pen only takes the bottom row's place and nothing else leaves"
		).toEqual({
			before: [ROW_154, ROW_154],
			up: [ROW_UP, ROW_UP],
			upReload: [ROW_UP, ROW_UP],
			state2: [ROW_STATE_2, ROW_STATE_2],
			state2Reload: [ROW_STATE_2, ROW_STATE_2],
			down: [ROW_154, ROW_154],
			downReload: [ROW_154, ROW_154],
		});
	});

	it("row cell 6: with no pen ever seen there is no pen only button and nothing is off; a toolbar that cannot carry pen only never loses a button", () => {
		const noPen = [DEFAULT_FOLD_ORDER, STATE_2, UP].map((order) => {
			setStripFoldOrder(order);
			return [ids(build({ hasTouch: () => true })), ids(build({ hasTouch: () => true, fingerInkAvailable: () => true }))];
		});
		restorePenHardwareEverSeen();
		const SLIDES = new Set([PEN, HIGHLIGHTER, ERASER, UNDO, REDO]);
		const slides = [DEFAULT_FOLD_ORDER, STATE_2, UP].map((order) => {
			setStripFoldOrder(order);
			const doc = new FakeDoc();
			const pane = new FakeEl("div", doc);
			const strip = new MobileTools(pane as unknown as HTMLElement, host({}), { supportedCommands: SLIDES });
			open.push(() => strip.destroy());
			return strip.buttons.map((x) => x.spec.commandId);
		});
		const touchOnly = BASE_BUTTONS.filter((id) => id !== PEN_INK_TOGGLE);
		expect(
			{ noPen, slides },
			"with no pen every order builds the whole set; the slides toolbar keeps every button it supports"
		).toEqual({
			noPen: [
				[touchOnly, BASE_BUTTONS],
				[touchOnly, BASE_BUTTONS],
				[touchOnly, BASE_BUTTONS],
			],
			slides: [
				[PEN, HIGHLIGHTER, ERASER, UNDO, REDO],
				[PEN, HIGHLIGHTER, ERASER, UNDO, REDO],
				[PEN, HIGHLIGHTER, ERASER, UNDO, REDO],
			],
		});
	});
});

