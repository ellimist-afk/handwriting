import { history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { StateEffect } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import "./blockEraseEdgePage";
import { placeDraft } from "../../src/blocks/BlockEmbedExtension";
import { blockHitFor } from "../../src/blocks/BlockHits";
import { beginBlockRead, binBlock, binBlockEnded, bindBlockPermission, changeBlockStrokes, drawBlockChanges, finishBlockRead, isBlockInkOp, liveBlockPage } from "../../src/blocks/BlockInkSession";
import { measureBlockSize } from "../../src/blocks/BlockInsert";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { inkApplied, inkEffect, type InkOp } from "../../src/inline/InkHistory";
import { inlineInk, instances } from "../../src/inline/InkOverlay";
import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { parsePage, serializePage } from "../../src/model/PageData";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import type { At, BlockEraseApi, Rect } from "./blockEraseEdgePage";

export interface Ink { note: string[]; block: string[] }
export interface Both { live: Ink; files: Ink }
export type Step = string[];

const BLOCK = "11111111-2222-3333-4444-555555555555.block1", OTHER = "11111111-2222-3333-4444-555555555555.block2", PATH = "notes/block-column.md";
const column = (): BlockColumnApi => (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
const edge = (): BlockEraseApi => (window as unknown as { blockErase: BlockEraseApi }).blockErase;
const frames = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
};
const overlay = (): any => [...instances][0]!;
const view = (): EditorView => overlay().view;
const line = (s: InkStroke): string => `${s.id} ${JSON.stringify([s.tool, s.color, s.width, s.points.map((p) => [p.x, p.y, p.pressure])])}`;
const saved = (bytes: string | null | undefined, id: string): string[] => (bytes ? parsePage(bytes, id).data.strokes.map(line) : []);
let steps: Step[] = [], drawn: string[] | null = null;
const name = (op: InkOp): string => `${op.path === PATH ? "note" : op.path === BLOCK ? "block" : "other block"} ${op.type}${op.type === "replace" ? ` -${op.removed.length} +${op.inserted.length}` : ""}`;

function ink(): Both {
	const f = column().files();
	return {
		live: { note: inlineInk.strokes(PATH).map(line), block: (liveBlockPage(BLOCK)?.strokes ?? []).map(line) },
		files: { note: saved(f.note, "block-column"), block: saved(f.blocks[BLOCK], BLOCK) },
	};
}

class OneQueue extends FakeAdapter {
	refuseRenameOntoFile = true;
	seen: FakeAdapter[] = [];
	last: Promise<unknown> = Promise.resolve();
	constructor() {
		super();
		for (const step of ["exists", "read", "write", "rename", "remove", "mkdir", "stat"] as const) {
			const own = (FakeAdapter.prototype[step] as (...args: string[]) => Promise<unknown>).bind(this);
			(this as Record<string, unknown>)[step] = (...args: string[]) => {
				const done = this.last.then(() => frames(1)).then(() => own(...args)).finally(() => void this.seen.push(this.now()));
				this.last = done.catch(() => {}).then(() => frames(1));
				return done;
			};
		}
	}
	now(): FakeAdapter {
		return Object.assign(new FakeAdapter(), { files: new Map(this.files), mtimes: new Map(this.mtimes), dirs: new Set(this.dirs), clock: this.clock, refuseRenameOntoFile: true });
	}
}
const disk = new OneQueue();
const storeOn = (adapter: FakeAdapter): PageStore => new PageStore({ vault: { adapter } } as never);
let store: PageStore | null = null;

const takesAll = {
	ink,
	keepsHistory(): void {
		drawBlockChanges(BLOCK, (page) => { drawn = page.strokes.map(line); });
		view().dispatch({ effects: StateEffect.appendConfig.of([history(), keymap.of(historyKeymap), EditorView.updateListener.of((u) => {
			for (const tr of u.transactions) if (tr.annotation(inkApplied)) steps.push(tr.effects.filter((e) => e.is(inkEffect)).map((e) => name(e.value as InkOp)));
		})]) });
	},
	drawn(): Both { const now = ink(); return { ...now, live: { ...now.live, block: drawn ?? now.live.block } }; },
	focus: (): void => view().contentDOM.focus(),
	settled: async (): Promise<Both> => { await frames(20); return ink(); },
	since(): { steps: Step[]; saves: string[] } {
		const out = { steps, saves: column().files().saves.map((id) => (id === "block-column" ? "note" : id === BLOCK ? "block" : "other block")) };
		steps = [];
		column().forgetSaves();
		return out;
	},
	async oneStep(first: At[], second: At[]): Promise<{ steps: number; ink: Both }> {
		const o = overlay(), ops: InkOp[] = [];
		o.dispatchInk = (op: InkOp) => void ops.push(isBlockInkOp(op) ? op : o.stampInkIdentity(op));
		try {
			await edge().contact(first, "eraser");
			await edge().contact(second, "eraser");
		} finally {
			delete o.dispatchInk;
		}
		view().dispatch({ effects: ops.map((op) => inkEffect.of(op)), annotations: [inkApplied.of(true), isolateHistory.of("full")] });
		return { steps: ops.length, ink: ink() };
	},
	binned: (): void => { binBlock(BLOCK); binBlockEnded(BLOCK, true); },
	async synced(where: "note" | "block", bytes: string): Promise<Both> {
		const pageId = where === "note" ? "block-column" : BLOCK, { data } = parsePage(bytes, pageId);
		if (where === "block") finishBlockRead(BLOCK, beginBlockRead(BLOCK, liveBlockPage(BLOCK)), data);
		else {
			Object.assign((inlineInk as any).host, { prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId, data, reused: false, mtime: 1, stamp: "1" } }), acceptExternalAdoption: () => {} });
			const took = await inlineInk.adoptExternal(PATH, () => true);
			if (took.outcome !== "adopted") throw new Error(`the note's file was not read: ${JSON.stringify(took)}`);
		}
		await frames(20);
		return ink();
	},
	async takenElsewhere(by: "another pane" | "another device", where: "note" | "block", id: string): Promise<Both> {
		if (by === "another device") {
			const f = column().files(), { data } = parsePage(where === "note" ? f.note! : f.blocks[BLOCK]!, where === "note" ? "block-column" : BLOCK);
			return takesAll.synced(where, serializePage({ ...data, strokes: data.strokes.filter((s) => s.id !== id) }));
		}
		if (where === "note") inlineInk.applyRemove(PATH, [id]);
		else changeBlockStrokes(BLOCK, (list) => list.filter((s) => s.id !== id), liveBlockPage(BLOCK), 24, undefined, PATH);
		await frames(20);
		return ink();
	},
	shut(how: "not read yet" | "no measure yet" | "locked copy"): void {
		if (how === "not read yet") bindBlockPermission(() => false, undefined, undefined, () => true);
		else if (how === "no measure yet") (blockHitFor(view(), BLOCK) as { layout: () => null }).layout = () => null;
		else inlineInk.record(PATH).duplicateLocked = true;
	},
	async otherBlock(n: number, word: At[]): Promise<void> {
		view().dispatch({ effects: placeDraft.of({ pageId: OTHER, from: view().state.doc.line(n).from, page: newBlockPage(OTHER, measureBlockSize(view(), inlineInk.fontRefPx(PATH))), draft: true }) });
		await frames(24);
		const r = blockHitFor(view(), OTHER)!.wrap.getBoundingClientRect();
		await edge().contact(word.map(([x, y]): At => [r.left + x, r.top + y]), "pen");
	},
	other: (): { live: string[]; file: string[]; top: number } => ({ live: (liveBlockPage(OTHER)?.strokes ?? []).map(line), file: saved(column().files().blocks[OTHER], OTHER), top: blockHitFor(view(), OTHER)!.wrap.getBoundingClientRect().top }),
	async blocksInBoth(at: number, other: number): Promise<void> {
		const v: EditorView = ([...instances][1] as any).view;
		for (const [pageId, n] of [[BLOCK, at], [OTHER, other]] as const) v.dispatch({ effects: placeDraft.of({ pageId, from: v.state.doc.line(n).from, page: liveBlockPage(pageId)!, draft: true }) });
		await frames(24);
	},
	async noteInk(id: string, points: At[]): Promise<void> {
		const o = overlay(), at = o.container.getBoundingClientRect(), k = o.cssScale;
		const line = points.map(([x, y], i) => ({ ...o.camera.screenToWorld((x - at.left) / k, (y - at.top) / k), pressure: 0.5, t: i * 8 }));
		inlineInk.applyAdd(PATH, [{ id, tool: "pen", color: "#ff0000", width: 3, createdAt: 1, points: line, bbox: computeBBox(line, 4) } as InkStroke]);
		o.updateExtent(true);
		o.scheduleRepaint();
		await frames(20);
	},
	async scroll(by: number): Promise<void> { view().scrollDOM.scrollTop += by; await frames(12); },
	async higher(by: number): Promise<number> {
		const picture = view().contentDOM.querySelector<HTMLElement>(".image-embed > div")!, was = view().scrollDOM.scrollTop;
		picture.style.height = `${Number.parseFloat(picture.style.height) + by}px`;
		view().requestMeasure();
		await frames(12);
		return view().scrollDOM.scrollTop - was;
	},
	picture({ l, t, r, b }: Rect): void {
		const o = overlay(), at = o.container.getBoundingClientRect(), k = o.cssScale;
		const p = o.camera.screenToWorld((l - at.left) / k, (t - at.top) / k), q = o.camera.screenToWorld((r - at.left) / k, (b - at.top) / k);
		inlineInk.record(PATH).images = [{ id: "picture", x: p.x, y: p.y, width: q.x - p.x, height: q.y - p.y, z: 1 }] as never;
	},
	on: (points: At[]): Promise<void> => edge().on(points),
	blur: (): void => void window.dispatchEvent(new Event("blur")),
	close: (): void => view().destroy(),
	open: (): boolean => instances.size > 0,
	async openedAnew(files: { note: string; block: string } = { note: column().files().note!, block: column().files().blocks[BLOCK]! }): Promise<Both> {
		await column().reopen(files.note, files.block);
		await frames(20);
		return ink();
	},
	async onDisk(): Promise<void> {
		const f = column().files();
		disk.dirs.add(".handwriting");
		disk.externalWrite(".handwriting/block-column.json", f.note!);
		disk.externalWrite(`.handwriting/${BLOCK}.json`, f.blocks[BLOCK]!);
		store = storeOn(disk);
		for (const id of ["block-column", BLOCK]) await store.load(id);
		disk.seen = [];
		column().savesTo((id, page) => store!.schedule(id, page));
	},
	async ends(): Promise<{ ink: Ink; bytes: { note: string; block: string } }[]> {
		while (store!.hasAnyQueuedWrite()) await frames(1);
		await disk.last;
		const out = new Map<string, { ink: Ink; bytes: { note: string; block: string } }>();
		for (const at of disk.seen.splice(0)) {
			const read = async (id: string): Promise<string> => serializePage((await storeOn(at).load(id))!.data);
			const bytes = { note: await read("block-column"), block: await read(BLOCK) };
			out.set(JSON.stringify(bytes), { ink: { note: saved(bytes.note, "block-column"), block: saved(bytes.block, BLOCK) }, bytes });
		}
		return [...out.values()];
	},
};
export type TakesAllApi = typeof takesAll;
(window as unknown as { takesAll: TakesAllApi }).takesAll = takesAll;
