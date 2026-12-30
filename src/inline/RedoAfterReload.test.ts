import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Compartment, EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import type { InkOp } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";

interface Load {
	ov: typeof import("./InkOverlay");
	hist: typeof import("./InkHistory");
	sel: typeof import("../objects/SelectionModel");
}

async function load(): Promise<Load> {
	vi.resetModules();
	const ov = await import("./InkOverlay");
	const hist = await import("./InkHistory");
	const sel = await import("../objects/SelectionModel");
	return { ov, hist, sel };
}

let serial = 0;
const loads: Load[] = [];
const PATHS: string[] = [];
beforeAll(async () => {
	vi.stubGlobal("window", globalThis);
	await load();
	vi.unstubAllGlobals();
}, 120_000);
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	for (const l of loads) {
		for (const p of PATHS) l.ov.inlineInk.handleDelete(p);
		(l.ov.inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	}
	loads.length = 0;
	PATHS.length = 0;
	vi.unstubAllGlobals();
});

function stroke(id: string, x: number): InkStroke {
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x, y: 20, pressure: 0.5, t: 0 }, { x: x + 10, y: 30, pressure: 0.5, t: 8 }],
		bbox: { x, y: 20, width: 10, height: 10 } };
}
const copy = (s: InkStroke): InkStroke => ({ ...s, points: s.points.map((p) => ({ ...p })), bbox: { ...s.bbox } });

async function note() {
	const path = `redo-after-reload-${++serial}.md`;
	const pageId = `redo-after-reload-id-${serial}`;
	PATHS.push(path);
	let file: InkStroke[] = [stroke("K", 200)];
	let L = await load();
	loads.push(L);
	const attach = async (l: Load) => {
		const page = (): PageData => {
			const p = emptyPage(pageId);
			p.surface = "inline";
			p.strokes = file.map(copy);
			return p;
		};
		l.ov.inlineInk.attachHost({
			readPageId: (p) => (p === path ? pageId : null),
			claimId: async () => ({ pageId }),
			loadSidecar: async (): Promise<ParseResult> => ({ data: page(), recovered: false }),
			scheduleSidecar() {},
			notify() {},
		});
		await l.ov.inlineInk.ensureLoaded(path);
	};
	await attach(L);

	function pane() {
		const slot = new Compartment();
		let state = EditorState.create({ doc: "note", extensions: [history(), slot.of(L.hist.inkHistorySupport())] });
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		let overlay: any;
		const dispatch = (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			if (tr.annotation(L.hist.inkApplied)) return;
			const ops = tr.effects.filter((e) => e.is(L.hist.inkEffect)).map((e) => e.value as InkOp);
			let changed = false;
			for (const op of ops) changed = (overlay.applyInkOp(op) as boolean) || changed;
			if (ops.length > 0 && !changed) (tr.isUserEvent("undo") ? undo : redo)({ state, dispatch });
		};
		const mount = () => {
			overlay = Object.create(L.ov.InkOverlayPlugin.prototype);
			Object.assign(overlay, { filePath: () => path, selection: new L.sel.SelectionModel(),
				scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, retakeLineAnchors() {} });
			overlay.view = { get state() { return state; }, dispatch };
		};
		mount();
		return {
			run: (c: StateCommand) => c({ state, dispatch }),
			draw(...strokes: InkStroke[]) {
				for (const s of strokes) L.ov.inlineInk.commit(path, s);
				overlay.dispatchInk({ type: "add", path, strokes } as InkOp);
			},
			delete(s: InkStroke) {
				const at = L.ov.inlineInk.strokes(path).findIndex((x) => x.id === s.id);
				L.ov.inlineInk.applyRemove(path, [s.id]);
				overlay.dispatchInk({ type: "remove", path, strokes: [s], indices: [at] } as InkOp);
			},
			remount() {
				state = state.update({ effects: slot.reconfigure(L.hist.inkHistorySupport()) }).state;
				mount();
			},
		};
	}

	return {
		pane,
		ids: () => L.ov.inlineInk.strokes(path).map((s) => s.id),
		async reload(...panes: ReturnType<typeof pane>[]) {
			file = L.ov.inlineInk.strokes(path).map(copy);
			L = await load();
			loads.push(L);
			await attach(L);
			for (const p of panes) p.remount();
		},
		newEffectType: () => loads.length === 2 && loads[0]!.hist.inkEffect !== loads[1]!.hist.inkEffect,
	};
}

it("a Redo after a reload does not bring back a stroke the other pane deleted before the Undo", async () => {
	const n = await note();
	const a = n.pane(), b = n.pane();
	const s = stroke("S", 10);
	a.draw(s);
	b.delete(s);
	expect(n.ids(), "premise: pane B deleted S").toEqual(["K"]);
	a.run(undo);
	expect(n.ids(), "premise: pane A's Undo found nothing to take").toEqual(["K"]);
	await n.reload(a, b);
	expect(n.newEffectType(), "premise: the reload defined a new ink effect type").toBe(true);
	expect(n.ids(), "premise: the new load read the note as the first left it").toEqual(["K"]);
	a.run(redo);
	console.log(`redo after reload, deleted elsewhere: ids=${JSON.stringify(n.ids())}`);
	expect(n.ids(), "pane A's Redo brought back the stroke pane B deleted").toEqual(["K"]);
});

it("a Redo after a reload of a paste, one of whose strokes the other pane deleted, puts back only the one the Undo took", async () => {
	const n = await note();
	const a = n.pane(), b = n.pane();
	const p1 = stroke("P1", 10), p2 = stroke("P2", 40);
	a.draw(p1, p2);
	b.delete(p2);
	a.run(undo);
	expect(n.ids(), "premise: pane A's Undo took P1, the one still there").toEqual(["K"]);
	await n.reload(a, b);
	a.run(redo);
	console.log(`redo after reload, paste: ids=${JSON.stringify(n.ids())}`);
	expect(n.ids(), "the Redo put back P1 and not P2, which pane B deleted").toEqual(["K", "P1"]);
});

it("control: a Redo after a reload puts back the stroke the Undo before the reload took", async () => {
	const n = await note();
	const a = n.pane();
	a.draw(stroke("S", 10));
	a.run(undo);
	expect(n.ids(), "premise: the Undo took S").toEqual(["K"]);
	await n.reload(a);
	a.run(redo);
	expect(n.ids(), "the Redo put S back").toEqual(["K", "S"]);
	a.run(undo);
	expect(n.ids(), "and Undo takes it again").toEqual(["K"]);
});

it("control: the same steps with no reload; the Redo brings back nothing the other pane deleted", async () => {
	const n = await note();
	const a = n.pane(), b = n.pane();
	const s = stroke("S", 10);
	a.draw(s);
	b.delete(s);
	a.run(undo);
	a.run(redo);
	expect(n.ids()).toEqual(["K"]);
	b.run(undo);
	expect(n.ids(), "pane B's own Undo still puts S back, once").toEqual(["K", "S"]);
});
