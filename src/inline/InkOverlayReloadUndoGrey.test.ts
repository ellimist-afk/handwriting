// Undo and Redo on the strip show the new answer by the next frame after a hotkey step, with no further press.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { history, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import type { FakeDoc, FakeEl } from "../testUtils/fakeDom";

// The real strip, built on a fake pane in place of the host element each surface passes.
const rig = vi.hoisted(() => ({ panes: [] as unknown[] }));
vi.mock("./MobileTools", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./MobileTools")>();
	const dom = await import("../testUtils/fakeDom");
	class MobileTools extends actual.MobileTools {
		constructor(_parent: HTMLElement, host: ConstructorParameters<typeof actual.MobileTools>[1]) {
			const pane = new dom.FakeEl("div", new dom.FakeDoc());
			super(pane as unknown as HTMLElement, host);
			rig.panes.push(pane);
		}
	}
	return { ...actual, MobileTools };
});

import { InkOverlayPlugin } from "./InkOverlay";
import { resetPenToolsForTest, setPenToolsMode } from "./PenToolsMode";
import { PdfInkController } from "../pdf/PdfInkController";
import { applyOp } from "../pdf/PdfInkHistory";
import type { InkOp } from "./InkHistory";
import type { InkStroke } from "../ink/Stroke";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const PATH = "undo-grey.md";
const noop = (): void => undefined;

/** The strip's buttons as a user sees them: greyed or lit, by class and by aria-disabled. */
function stripOf(pane: FakeEl) {
	const doc = pane.ownerDocument as FakeDoc;
	const button = (label: string): FakeEl => {
		const all = pane.querySelectorAll("button");
		const b = all.find((k) => (k.dataset.tipLabel ?? k.getAttribute("aria-label")) === label);
		if (!b) throw new Error(`no ${label} button`);
		return b;
	};
	return {
		doc,
		/** One frame: the callbacks queued so far run, and none queued by them. */
		frame(): number {
			const due = doc.frames.splice(0, doc.frames.length);
			for (const cb of due) cb();
			return due.length;
		},
		grey(label: "Undo" | "Redo"): { cls: boolean; aria: string | null } {
			const b = button(label);
			return { cls: b.classList.contains("is-disabled"), aria: b.getAttribute("aria-disabled") };
		},
	};
}

const live: Array<{ destroy(): void }> = [];
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	rig.panes = [];
	resetPenToolsForTest();
	setPenToolsMode("show");
});
afterEach(() => {
	for (const o of live.splice(0)) o.destroy();
	resetPenToolsForTest();
	vi.unstubAllGlobals();
});

/** A note's overlay with its real strip, and an editor whose every transaction runs the real update. */
function note() {
	const zoomChrome = () => ({ createEl: () => ({ addEventListener: noop, textContent: "", disabled: false }), toggleClass: noop, remove: noop });
	const dom = {
		parentElement: { setCssStyles: noop, createDiv: zoomChrome },
		ownerDocument: { defaultView: { getComputedStyle: () => ({ position: "relative" }), cancelAnimationFrame: noop } },
		style: { removeProperty: noop },
		setCssStyles: noop,
	};
	let mounted = false;
	const view: Record<string, unknown> = {
		dom,
		scrollDOM: { removeEventListener: noop, addEventListener: noop, classList: { add: noop, remove: noop }, setCssStyles: noop, style: { removeProperty: noop } },
		state: { field: (f: unknown) => (mounted && f === editorInfoField ? { app: { commands: { executeCommandById: noop } } } : undefined) },
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = new InkOverlayPlugin(view as never) as any;
	live.push(overlay);
	mounted = true;
	Object.assign(overlay, {
		container: { nodeType: 1, remove: noop }, mobileTools: null, applyToolbarCorner: noop,
		filePath: () => PATH, lastPath: PATH, currentFile: () => null, ownsMarkdownEditorRoot: () => true,
		redrawSelectionUI: noop, scheduleRepaint: noop, repaintPath: noop, clearSpaceFeedback: noop, updateLineAnchors: noop,
	});
	overlay.ensurePenToolsInner();
	expect(rig.panes, "the overlay built one strip").toHaveLength(1);
	const strip = stripOf(rig.panes[0] as FakeEl);
	let state = EditorState.create({ doc: "", extensions: [history()] });
	const dispatch = (input: Transaction | TransactionSpec): void => {
		const tr = input instanceof Transaction ? input : state.update(input);
		const startState = state;
		state = tr.state;
		view.state = state;
		overlay.update({
			view, state, startState, transactions: [tr], docChanged: tr.docChanged, selectionSet: tr.selection !== undefined,
			focusChanged: false, geometryChanged: false, viewportChanged: false, heightChanged: false,
		} as unknown as ViewUpdate);
	};
	view.state = state;
	view.dispatch = dispatch;
	strip.doc.flushFrames();
	return {
		strip,
		dispatch,
		state: () => state,
		/** A letter typed at the end, its own undo step. */
		type(text: string): void {
			const at = state.doc.length;
			dispatch({ changes: { from: at, insert: text }, selection: EditorSelection.cursor(at + text.length), userEvent: "input.type", annotations: isolateHistory.of("full") });
		},
		moveCursor(to: number): void {
			dispatch({ selection: EditorSelection.cursor(to), userEvent: "select" });
		},
		/** Ctrl+Z or Ctrl+Y: the overlay's key handler first, then the editor's own keymap command when it passes the key on. */
		hotkey(redoKey: boolean): boolean {
			const ev = {
				key: redoKey ? "y" : "z", code: redoKey ? "KeyY" : "KeyZ", repeat: false, altKey: false, ctrlKey: true, metaKey: false, shiftKey: false,
				defaultPrevented: false, target: null, preventDefault() { this.defaultPrevented = true; }, stopPropagation: noop,
			};
			const taken = overlay.handleKeyDown(ev) === true || ev.defaultPrevented;
			if (!taken) (redoKey ? redo : undo)({ state, dispatch });
			return taken;
		},
		/** What any press on the strip does after it runs: a strip repaint. */
		press(): void {
			overlay.mobileTools.refresh();
			strip.doc.flushFrames();
		},
	};
}

const LIT = { cls: false, aria: "false" };
const GREY = { cls: true, aria: "true" };

describe("a note's Undo and Redo after a hotkey step", () => {
	it("hotkey undo to an empty stack: one frame, Undo greyed with no further press", () => {
		const n = note();
		n.type("a");
		n.press();
		expect(n.strip.grey("Undo"), "lit before the step").toEqual(LIT);
		expect(n.hotkey(false), "the key reaches the editor's undo").toBe(false);
		expect(undoDepth(n.state())).toBe(0);
		n.strip.frame();
		expect(n.strip.grey("Undo"), "Undo greyed by the next frame").toEqual(GREY);
		expect(n.strip.grey("Redo"), "Redo lit by the same frame").toEqual(LIT);
	});

	it("hotkey redo to an empty stack: one frame, Redo greyed with no further press", () => {
		const n = note();
		n.type("a");
		n.hotkey(false);
		n.press();
		expect(n.strip.grey("Redo"), "lit before the step").toEqual(LIT);
		expect(n.hotkey(true), "the key reaches the editor's redo").toBe(false);
		expect(redoDepth(n.state())).toBe(0);
		n.strip.frame();
		expect(n.strip.grey("Redo"), "Redo greyed by the next frame").toEqual(GREY);
		expect(n.strip.grey("Undo"), "Undo lit by the same frame").toEqual(LIT);
	});

	it("a transaction that changes neither answer asks for no strip repaint", () => {
		const n = note();
		const answers = (): boolean[] => [undoDepth(n.state()) > 0, redoDepth(n.state()) > 0];
		const asked = (what: string, act: () => void): void => {
			const before = answers();
			act();
			expect(answers(), `${what}: neither answer changed`).toEqual(before);
			expect(n.strip.doc.frames, `${what}: no strip repaint asked`).toHaveLength(0);
		};
		n.type("a");
		n.type("b");
		n.type("c");
		n.hotkey(false);
		n.hotkey(false);
		n.press();
		asked("a cursor move", () => n.moveCursor(0));
		asked("a redo with undo and redo left", () => n.hotkey(true));
		asked("an undo with undo and redo left", () => n.hotkey(false));
		asked("a change kept out of history", () => n.dispatch({ changes: { from: 0, insert: "z" }, annotations: Transaction.addToHistory.of(false) }));
		n.type("x");
		n.press();
		asked("a letter typed with undo left and no redo", () => n.type("y"));
	});
});

describe("check only: a PDF's Undo after the key step", () => {
	it("the key to an empty stack: one frame, Undo greyed with no further press", () => {
		const s: InkStroke = {
			id: "s1", tool: "pen", color: "#000000", width: 3, createdAt: 0, page: 1,
			points: [{ x: 100, y: 200, pressure: 0.5, t: 0 }, { x: 160, y: 204, pressure: 0.5, t: 8 }],
			bbox: { x: 100, y: 200, width: 60, height: 4 },
		};
		let ink: InkStroke[] = [];
		const win = { devicePixelRatio: 1, setTimeout: () => 0, clearTimeout: noop, requestAnimationFrame: () => 0, cancelAnimationFrame: noop };
		const controller = new PdfInkController({ querySelector: () => null } as unknown as HTMLElement, win as unknown as Window,
			() => ink, () => "pdf-id", () => ink, (op) => { ink = applyOp(ink, op); }, noop, noop, noop, () => false);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const c = controller as any;
		live.push({ destroy: () => c.tools?.destroy() });
		c.buildTools();
		expect(rig.panes, "the PDF built one strip").toHaveLength(1);
		const strip = stripOf(rig.panes[0] as FakeEl);
		const op: InkOp = { type: "add", path: "pdf-id", strokes: [s], indices: [0] };
		ink = applyOp(ink, op);
		c.recordOp(op);
		c.tools.refresh();
		strip.doc.flushFrames();
		expect(strip.grey("Undo"), "lit before the step").toEqual(LIT);
		const ev = { key: "z", code: "KeyZ", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, target: null, preventDefault: noop, stopPropagation: noop };
		c.handleKeyDown(ev);
		expect(c.history.depth.done).toBe(0);
		strip.frame();
		expect(strip.grey("Undo"), "Undo greyed by the next frame").toEqual(GREY);
	});
});
