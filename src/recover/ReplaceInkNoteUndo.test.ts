import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import HandwritingPlugin from "../main";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "../inline/InkHistory";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { lookups } from "../../test/recover/findHarness";
import { replaceHostFor } from "./ReplaceInkHost";

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});

function stroke(id: string, x = 0): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x, y: 0, pressure: 0.5, t: 0 }, { x: x + 10, y: 10, pressure: 0.5, t: 8 }],
		bbox: { x, y: 0, width: 10, height: 10 },
	};
}
const ids = (s: readonly InkStroke[]): string[] => s.map((x) => x.id);
const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};

type Pane = { applyInkOp(op: InkOp): void; dispatchInk(op: InkOp): void; view: unknown };

async function rig(saved?: Promise<void>) {
	const path = `replace-note-undo-${++serial}.md`;
	paths.add(path);
	const pageId = `replace-note-undo-id-${serial}`;
	const written: string[][] = [];
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: inlinePage(pageId, []), recovered: false }),
		scheduleSidecar(_id: string, page: PageData) { written.push(ids(page.strokes)); },
		...(saved ? { scheduleSidecarNow(_id: string, page: PageData) { written.push(ids(page.strokes)); return saved; } } : {}),
		prepareExternalAdoption: async () => ({ kind: "missing" }) as never,
		acceptExternalAdoption() {},
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	const overlay = Object.create(InkOverlayPlugin.prototype) as Pane;
	Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(),
		scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {} });
	const dispatch = (input: Transaction | TransactionSpec) => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
	};
	overlay.view = { get state() { return state; }, dispatch };
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { vault: { adapter: {} } }, store: {},
		pdfStore: { restoreRevision: () => false }, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
	});
	const host = replaceHostFor(plugin, lookups());
	return {
		strokes: () => ids(inlineInk.strokes(path)),
		lastWrite: () => written[written.length - 1] ?? null,
		undo: () => undo({ state, dispatch }),
		draw(s: InkStroke) { inlineInk.commit(path, s); overlay.dispatchInk({ type: "add", path, strokes: [s] }); },
		wholeErase(s: InkStroke) {
			inlineInk.takeLive(path, [s.id]);
			inlineInk.save(path);
			overlay.dispatchInk({ type: "replace", path, removed: [s], removedAt: [0], inserted: [], insertedAt: [] });
		},
		lassoDelete(s: InkStroke) {
			const removed = inlineInk.applyRemove(path, [s.id]);
			inlineInk.save(path);
			overlay.dispatchInk({ type: "remove", path, strokes: removed.map((r) => r.stroke), indices: removed.map((r) => r.index) });
		},
		async replaceWith(strokes: InkStroke[]) {
			expect(await host.restoreOpen?.(pageId, inlinePage(pageId, strokes)), "the open note took the page").toBe(true);
		},
	};
}

type Rig = Awaited<ReturnType<typeof rig>>;
const S = stroke("whole");
const R = [stroke("r1", 40), stroke("r2", 70)];
const TAKES: Record<string, (r: Rig) => void> = {
	"a whole-stroke erase": (r) => r.wholeErase(S),
	"a lasso delete": (r) => r.lassoDelete(S),
};

describe("Replace onto an open note, through the plugin's host", () => {
	for (const [name, take] of Object.entries(TAKES)) {
		it(`${name} on the open note, then Replace onto it, then Undo: the stroke taken does not come back, in the note or in its write`, async () => {
			const c = await rig();
			c.draw(S);
			take(c);
			expect(c.strokes(), "control: the stroke is gone").toEqual([]);
			expect(c.undo()).toBe(true);
			expect(c.strokes(), "control: with no Replace, Undo brings the stroke back").toEqual(["whole"]);

			const r = await rig();
			r.draw(S);
			take(r);
			expect(r.strokes(), "precondition: the stroke is gone").toEqual([]);
			await r.replaceWith(R);
			expect(r.strokes(), "precondition: the note shows the page Replace wrote").toEqual(["r1", "r2"]);
			r.undo();
			expect(r.strokes(), "the note after Undo").toEqual(["r1", "r2"]);
			expect(r.lastWrite(), "the last write after Undo").toEqual(["r1", "r2"]);
		});
	}

	it("an erase on the open note, then Undo while Replace still waits for its save: the erased stroke does not come back, in the note or in its write", async () => {
		let land!: () => void;
		const r = await rig(new Promise<void>((done) => (land = done)));
		r.draw(S);
		r.wholeErase(S);
		const replacing = r.replaceWith(R);
		expect(r.strokes(), "precondition: the note holds the page Replace wrote").toEqual(["r1", "r2"]);
		expect(r.lastWrite(), "precondition: its save is asked for and has not landed").toEqual(["r1", "r2"]);
		r.undo();
		land();
		await replacing;
		expect(r.strokes(), "the note after Undo").toEqual(["r1", "r2"]);
		expect(r.lastWrite(), "the last write after Undo").toEqual(["r1", "r2"]);
	});

	it("a stroke drawn after Replace still undoes, and the steps from before it change nothing", async () => {
		const r = await rig();
		r.draw(S);
		r.wholeErase(S);
		await r.replaceWith(R);
		r.draw(stroke("after", 100));
		expect(r.strokes(), "precondition: drawn on the page Replace wrote").toEqual(["r1", "r2", "after"]);
		expect(r.undo()).toBe(true);
		expect(r.strokes(), "the stroke drawn after Replace is undone").toEqual(["r1", "r2"]);
		r.undo();
		expect(r.strokes(), "the erase from before Replace changes nothing").toEqual(["r1", "r2"]);
		r.undo();
		expect(r.strokes(), "nor does the draw from before it").toEqual(["r1", "r2"]);
		expect(r.lastWrite()).toEqual(["r1", "r2"]);
	});
});
