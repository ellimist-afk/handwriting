// "Fix ink de-sync" puts a kept version onto an open note through the plugin's own fork host: an Undo pressed after it
// does not bring ink from the page before back onto the page the restore wrote, and a step made after it still undoes.
//
// The rig is ReplaceInkNoteUndo.test.ts's: the real store, applyInkOp and CodeMirror history, host I/O in memory. The
// fork host is the forkHostFor call in RegisterCommands.ts, sliced out as FlushConflictFork.test.ts does.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { transformSync } from "esbuild";
import commandsSource from "./RegisterCommands.ts?raw";
import { InkOverlayPlugin, inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "../inline/InkHistory";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { forkHostFor, type ForkHost } from "../persistence/ForkResolution";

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

/** The plugin's fork host: the forkHostFor call in RegisterCommands.ts, run with `this` stood in. */
function pluginHost(self: unknown): ForkHost {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "// Every folder a page can be served from";
	const source = commandsSource.replace(/\r\n/g, "\n");
	expect(source.split(from), "the fork host is built once in RegisterCommands.ts").toHaveLength(2);
	const at = source.indexOf(from);
	const end = source.indexOf(to, at);
	expect(end, "the fork host's sources end where the folder scan starts").toBeGreaterThan(at);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		self,
		forkHostFor,
		inlineInk,
		inkExternallyReloaded,
		() => false,
	) as ForkHost;
}

/** The members of the note's pane this rig calls or sets. */
type Pane = { applyInkOp(op: InkOp): void; dispatchInk(op: InkOp): void; view: unknown };

/** One open note with its editor history, and the plugin's fork host over the same ink store. */
async function rig() {
	const path = `fork-restore-undo-${++serial}.md`;
	paths.add(path);
	const pageId = `fork-restore-undo-id-${serial}`;
	const written: string[][] = [];
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: inlinePage(pageId, []), recovered: false }),
		scheduleSidecar(_id: string, page: PageData) { written.push(ids(page.strokes)); },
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
	const copied: string[] = [];
	const host = pluginHost({
		app: { vault: { adapter: { read: async () => "", stat: async () => null }, getFileByPath: () => null } },
		store: {
			saveNow: async () => { throw new Error("the open note takes the page, not the store"); },
			preserve: async (id: string) => (copied.push(id), null),
			readPdfPaths: async () => null,
			scheduled: new Map<string, number>(),
			resolvePath: async (id: string) => `.handwriting/${id}.json`,
			fileMark: () => "unchanged",
		},
		installId: () => "this-device",
		notePathFor: () => null,
		pdfStore: { restoreRevision: () => false, generation: () => null, inkReady: () => true, damagedLockLosesNothing: () => true },
		pdfInk: new Map(),
		pdfIds: new Map(),
	});
	return {
		strokes: () => ids(inlineInk.strokes(path)),
		lastWrite: () => written[written.length - 1] ?? null,
		undo: () => undo({ state, dispatch }),
		redo: () => redo({ state, dispatch }),
		/** The note's text. */
		doc: () => state.doc.toString(),
		/** Text typed at the end of the note: an editor step of its own. */
		type(text: string) { dispatch({ changes: { from: state.doc.length, insert: text } }); },
		draw(s: InkStroke) { inlineInk.commit(path, s); overlay.dispatchInk({ type: "add", path, strokes: [s] }); },
		/** The eraser's lift on a stroke it took whole. */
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
		/** The fork host's own restore of a kept version: the copy first, then the open note takes the page. */
		async restoreWith(strokes: InkStroke[]) {
			if (host.restore === undefined) throw new Error("the plugin's fork host has no restore");
			await host.restore(pageId, inlinePage(pageId, strokes));
			expect(copied, "the page before was copied first, once").toEqual([pageId]);
		},
	};
}

type Rig = Awaited<ReturnType<typeof rig>>;
const S = stroke("whole");
const R = [stroke("r1", 40), stroke("r2", 70)];
/** Each way one step takes a whole stroke off the note. */
const TAKES: Record<string, (r: Rig) => void> = {
	"a whole-stroke erase": (r) => r.wholeErase(S),
	"a lasso delete": (r) => r.lassoDelete(S),
};

describe("a kept version restored onto an open note, through the plugin's fork host", () => {
	for (const [name, take] of Object.entries(TAKES)) {
		it(`${name} on the open note, then the restore, then Undo: the stroke taken does not come back, in the note or in its write`, async () => {
			// Control, with no restore: this Undo is live and brings the stroke back.
			const c = await rig();
			c.draw(S);
			take(c);
			expect(c.strokes(), "control: the stroke is gone").toEqual([]);
			expect(c.undo()).toBe(true);
			expect(c.strokes(), "control: with no restore, Undo brings the stroke back").toEqual(["whole"]);

			const r = await rig();
			r.draw(S);
			take(r);
			expect(r.strokes(), "precondition: the stroke is gone").toEqual([]);
			await r.restoreWith(R);
			expect(r.strokes(), "precondition: the note shows the restored page").toEqual(["r1", "r2"]);
			r.undo();
			expect(r.strokes(), "the note after Undo").toEqual(["r1", "r2"]);
			expect(r.lastWrite(), "the last write after Undo").toEqual(["r1", "r2"]);
		});
	}

	it("a stroke drawn after the restore still undoes, and the steps from before it change nothing", async () => {
		const r = await rig();
		r.draw(S);
		r.wholeErase(S);
		await r.restoreWith(R);
		r.draw(stroke("after", 100));
		expect(r.strokes(), "precondition: drawn on the restored page").toEqual(["r1", "r2", "after"]);
		expect(r.undo()).toBe(true);
		expect(r.strokes(), "the stroke drawn after the restore is undone").toEqual(["r1", "r2"]);
		r.undo();
		expect(r.strokes(), "the erase from before the restore changes nothing").toEqual(["r1", "r2"]);
		r.undo();
		expect(r.strokes(), "nor does the draw from before it").toEqual(["r1", "r2"]);
		expect(r.lastWrite()).toEqual(["r1", "r2"]);
	});

	it("a stroke drawn on the open note, Undo, then the restore, then Redo: the note and its write stay as restored", async () => {
		// Control, with no restore: this Redo is live and brings the stroke back.
		const c = await rig();
		c.draw(S);
		expect(c.undo(), "control: Undo has the draw").toBe(true);
		expect(c.strokes(), "control: the stroke is undone").toEqual([]);
		expect(c.redo(), "control: Redo has the draw").toBe(true);
		expect(c.strokes(), "control: with no restore, Redo brings the stroke back").toEqual(["whole"]);

		const r = await rig();
		r.draw(S);
		r.undo();
		expect(r.strokes(), "precondition: the stroke is undone").toEqual([]);
		await r.restoreWith(R);
		expect(r.strokes(), "precondition: the note shows the restored page").toEqual(["r1", "r2"]);
		r.redo();
		expect(r.strokes(), "the note after Redo").toEqual(["r1", "r2"]);
		expect(r.lastWrite(), "the last write after Redo").toEqual(["r1", "r2"]);
	});

	it("a text edit made before the restore still undoes after it; the ink and its write stay as restored", async () => {
		const r = await rig();
		r.draw(S);
		r.wholeErase(S);
		r.type("!");
		expect(r.doc(), "precondition: the edit").toBe("note!");
		await r.restoreWith(R);
		expect(r.undo(), "Undo has the text step").toBe(true);
		expect(r.doc(), "the text step undone after the restore").toBe("note");
		expect(r.strokes(), "the note's ink after Undo").toEqual(["r1", "r2"]);
		expect(r.lastWrite(), "the last write after Undo").toEqual(["r1", "r2"]);
	});
});
