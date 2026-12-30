import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const PATH = "undo-while-unmounted.md";
const PAGE = "undo-while-unmounted-id";

beforeEach(async () => {
	vi.stubGlobal("window", globalThis);
	inlineInk.attachHost({
		readPageId: (p) => (p === PATH ? PAGE : null),
		claimId: async () => ({ pageId: PAGE }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(PAGE);
			page.surface = "inline";
			return { data: page, recovered: false };
		},
		scheduleSidecar() {},
		notify() {},
	});
	await inlineInk.ensureLoaded(PATH);
});
afterEach(() => {
	inlineInk.handleDelete(PATH);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.unstubAllGlobals();
});

function stroke(id: string): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 10, pressure: 0.5, t: 8 }],
		bbox: { x: 0, y: 0, width: 10, height: 10 },
	};
}

function editorDom() {
	const doc = {};
	let attached = true;
	const sourceView = { ownerDocument: doc, querySelector: (sel: string) => (sel === ".cm-editor" ? dom : null) };
	const dom: Record<string, unknown> = {
		ownerDocument: doc,
		parentElement: { closest: () => null },
		closest: (sel: string) => (sel === ".markdown-source-view" && attached ? sourceView : null),
	};
	return { dom, attach: (on: boolean) => { attached = on; } };
}

function editor() {
	const { dom, attach } = editorDom();
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	const view = {
		dom,
		get state() { return state; },
		dispatch: (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			const startState = state;
			state = tr.state;
			update([tr], startState);
		},
	};
	const update = (transactions: readonly Transaction[], startState = state) => overlay.update({
		view, state, startState, transactions, docChanged: transactions.some(t => t.docChanged),
		geometryChanged: false, viewportChanged: false,
	} as unknown as ViewUpdate);
	Object.assign(overlay, {
		view, container: {} as object | null, panAnchorHold: null, lastPath: PATH, lastFile: null, destroyed: false,
		filePath: () => PATH, currentFile: () => null, selection: new SelectionModel(),
		scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
		mount() { if (!this.container) this.container = {}; },
		unmount() { this.container = null; },
	});
	return {
		overlay, attach,
		quiet: () => update([]),
		run: (c: StateCommand) => c({ state, dispatch: view.dispatch }),
		draw(s: InkStroke) {
			inlineInk.commit(PATH, s);
			overlay.dispatchInk({ type: "add", path: PATH, strokes: [s] });
		},
	};
}

const ids = () => inlineInk.strokes(PATH).map((s) => s.id);

describe("an undo taken while the ink overlay is unmounted reaches the ink", () => {
	it("control: mounted throughout, undo takes the second stroke and redo brings it back", () => {
		const e = editor();
		e.draw(stroke("S1")); e.draw(stroke("S2"));
		expect(ids(), "premise: two strokes drawn").toEqual(["S1", "S2"]);
		expect(e.run(undo)).toBe(true);
		expect(ids(), "mounted undo").toEqual(["S1"]);
		expect(e.run(redo)).toBe(true);
		expect(ids(), "mounted redo").toEqual(["S1", "S2"]);
	});

	it("arm 1: undo while the editor's root is lost and the overlay unmounted", () => {
		const e = editor();
		e.draw(stroke("S1")); e.draw(stroke("S2"));
		e.attach(false);
		e.quiet();
		expect(e.overlay.container, "premise: the overlay unmounted when its root was lost").toBeNull();
		expect(e.run(undo), "the editor took the undo off its history").toBe(true);
		expect(ids(), "UNDO WHILE UNMOUNTED: the store after the undo's own update").toEqual(["S1"]);
		e.quiet();
		expect(ids(), "UNDO WHILE UNMOUNTED: the store one quiet update later (lost, not deferred)").toEqual(["S1"]);
		e.attach(true);
		e.quiet();
		expect(e.overlay.container, "premise: the overlay mounted again when its root came back").not.toBeNull();
		expect(e.run(redo)).toBe(true);
		expect(ids(), "redo after the root came back").toEqual(["S1", "S2"]);
	});

	it("arm 2: undo as the first update after the editor's root comes back", () => {
		const e = editor();
		e.draw(stroke("S1")); e.draw(stroke("S2"));
		e.attach(false);
		e.quiet();
		expect(e.overlay.container, "premise: the overlay unmounted when its root was lost").toBeNull();
		e.attach(true);
		expect(e.run(undo), "the editor took the undo off its history").toBe(true);
		expect(e.overlay.container, "premise: the undo's update mounted the overlay").not.toBeNull();
		expect(ids(), "UNDO ON REMOUNT: the store after the undo's own update").toEqual(["S1"]);
		e.quiet();
		expect(ids(), "UNDO ON REMOUNT: the store one quiet update later (lost, not deferred)").toEqual(["S1"]);
		expect(e.run(redo)).toBe(true);
		expect(ids(), "redo after the remount").toEqual(["S1", "S2"]);
	});
});
