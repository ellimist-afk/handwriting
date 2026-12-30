import { expect, vi } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { ListingAdapter } from "../../test/recover/findHarness";
import { rig as pluginRig } from "../blocks/blockDuplicateMoveRig.test.util";
import { splitStrokeByCircle } from "../ink/Eraser";
import { StrokeIndex } from "../ink/StrokeIndex";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import type { FakeAdapter } from "../persistence/FakeAdapter";
import { copySaveHold } from "../persistence/PageIdentity";
import { PageStore } from "../persistence/PageStore";
import { copyInk, pasteInk } from "./InkClipboard";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { InlineInkStore, type InlineInkHost } from "./InlineInkStore";
import { cutSource } from "./InlineInkStoreCommit";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";

const FOLDER = ".handwriting";
const fileOf = (id: string): string => `${FOLDER}/${id}.json`;
const opened = new Set<string>();
let notes = 0, ids = 0;

export function startDevices(): void {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	ids = 0;
}

export function stopDevices(): void {
	for (const path of opened) inlineInk.handleDelete(path);
	opened.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
}

export const LINE = 1, TOP = 2, NEW = 3;

export type Kind = "flat" | "pen" | "slope" | "still" | "frozen" | "stillfrozen" | "few" | "two";

export function inkOf(kind: Kind, id: string, createdAt: number, y0 = 100): InkStroke {
	let points: InkStroke["points"];
	if (kind === "two") points = [{ x: 0, y: y0, pressure: 0.5, t: 0 }, { x: 400, y: y0, pressure: 0.5, t: 800 }];
	else if (kind === "few") points = [0, 48, 160, 230, 400].map((x, i) => ({ x, y: y0, pressure: 0.5, t: i * 16 }));
	else points = Array.from({ length: 101 }, (_, i) => {
		const x = i * 4;
		if (kind === "pen") return { x: x + 0.123, y: y0 + 3 * Math.sin((x + 0.123) / 20), pressure: 0.3 + i / 270, t: i * 8 + 0.4, tiltX: 20 + i / 10, tiltY: 5 };
		if (kind === "slope") return { x, y: y0 + x / 4, pressure: 0.5, t: i * 8 };
		if (kind === "still") return { x: Math.floor(i / 3) * 12, y: y0, pressure: 0.5, t: i * 8 };
		if (kind === "frozen") return { x, y: y0, pressure: 0.5, t: 0 };
		if (kind === "stillfrozen") return { x: Math.floor(i / 3) * 12, y: y0, pressure: 0.5, t: 0 };
		return { x, y: y0, pressure: 0.5, t: i * 8 };
	});
	if (kind === "still") points.push({ x: 400, y: y0, pressure: 0.5, t: 900 });
	const s: InkStroke = { id, tool: "pen", color: "#000000", width: 2, createdAt, points, bbox: computeBBox(points, 4) };
	if (kind === "pen") s.lineAnchor = { line: 3, top: 80.12345, y: s.bbox.y, key: 77, width: 700, fontPx: 16, above: 5 };
	return s;
}

export const x0 = (s: InkStroke): number => Math.min(...s.points.map((p) => p.x));
export const x1 = (s: InkStroke): number => Math.max(...s.points.map((p) => p.x));

export function yAt(s: InkStroke, x: number): number {
	for (let i = 1; i < s.points.length; i++) {
		const a = s.points[i - 1]!, b = s.points[i]!;
		if (x >= a.x && x <= b.x && b.x > a.x) return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
	}
	return s.points[0]!.y;
}

export const like = (s: InkStroke, id: string, createdAt: number, by = 0, from = 0, to = s.points.length): InkStroke => {
	const points = s.points.slice(from, to).map((p) => ({ ...p, x: p.x + by }));
	return { ...s, id, createdAt, points, bbox: computeBBox(points, 4) };
};

export const middleOf = (list: readonly InkStroke[]): InkStroke => list.filter((s) => s.createdAt === LINE && x0(s) > 100 && x1(s) < 300)[0]!;

export const REACH = 17.5;

export class Book {
	private readonly spans: { at: number; from: number; to: number }[] = [];
	private readonly rings: { x: number; reach: number }[] = [];
	add(s: InkStroke): void { this.spans.push({ at: s.createdAt, from: x0(s), to: x1(s) }); }
	ring(x: number, reach: number): void { this.rings.push({ x, reach }); }
	check(strokes: readonly InkStroke[]): { lost: string[]; twice: string[] } {
		const lost: string[] = [], twice: string[] = [];
		for (const at of new Set(this.spans.map((s) => s.at))) {
			const now = strokes.filter((s) => s.createdAt === at).map((s) => ({ from: x0(s), to: x1(s) }));
			const made = this.spans.filter((s) => s.at === at);
			for (let x = 1.3; x < 400; x += 1.7) {
				if (this.rings.some((r) => Math.abs(r.x - x) < r.reach)) continue;
				if (made.some((s) => Math.abs(s.from - x) < 0.6 || Math.abs(s.to - x) < 0.6)) continue;
				const want = made.filter((s) => s.from < x && s.to > x).length, have = now.filter((s) => s.from < x && s.to > x).length;
				if (have < want) lost.push(`${at}@${x.toFixed(1)}:${have}/${want}`);
				if (have > want) twice.push(`${at}@${x.toFixed(1)}:${have}/${want}`);
			}
		}
		return { lost, twice };
	}
}

function hostOf(store: PageStore, note: Pick<InlineInkHost, "readPageId" | "claimId"> & Partial<InlineInkHost>): InlineInkHost {
	return {
		loadSidecar: (id) => store.load(id),
		scheduleSidecar: (id, p) => store.schedule(id, p),
		scheduleSidecarNow: (id, p) => store.saveNow(id, p),
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		sidecarChanged: (id) => store.externallyChanged(id),
		hasQueuedWrite: (id) => store.hasQueuedWrite(id),
		sidecarLanded: (p) => store.hasLanded(p),
		watchInlineSave: (p, lifetime) => store.watchInlineSave(p, lifetime),
		notify() {},
		...note,
	};
}

export function pane(path: string) {
	opened.add(path);
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const dispatch = (input: Transaction | TransactionSpec): void => {
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
	};
	Object.assign(overlay, {
		filePath: () => path,
		selection: new SelectionModel(),
		scheduleRepaint() {},
		repaintPath() {},
		redrawSelectionUI() {},
		retakeLineAnchors() {},
		mode: "ink",
		scale: 1,
		eraseWhole: false,
		erased: [],
		erasePieces: new Set<string>(),
		strokeIndex: new StrokeIndex(),
		indexDirty: true,
		damage: { addRect() {}, addAll() {} },
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		view: { get state() { return state; }, dispatch },
	});
	const live = overlay as unknown as { mode: string; eraseWhole: boolean; erased: { stroke: InkStroke; index: number }[]; erasePieces: Set<string>; indexDirty: boolean };
	const strokes = (): readonly InkStroke[] => inlineInk.strokes(path);
	const touch = (x: number, y: number): void => {
		live.mode = "erase";
		live.indexDirty = true;
		overlay.eraseAt({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 } as never);
	};
	const lift = (): void => {
		const erased = live.erased;
		const inserted: InkStroke[] = [];
		const insertedAt: number[] = [];
		strokes().forEach((s, i) => {
			if (!live.erasePieces.has(s.id)) return;
			inserted.push(s);
			insertedAt.push(i);
		});
		live.erased = [];
		live.erasePieces = new Set();
		inlineInk.save(path);
		overlay.dispatchInk({ type: "replace", path, removed: erased.map((e) => e.stroke), removedAt: erased.map((e) => e.index), inserted, insertedAt });
		live.mode = "ink";
	};
	return {
		strokes,
		draw: (s: InkStroke) => inlineInk.commit(path, s),
		undo: () => void (undo as StateCommand)({ state, dispatch }),
		redo: () => void (redo as StateCommand)({ state, dispatch }),
		touch,
		lift,
		erase: (x: number, y: number): void => { touch(x, y); lift(); },
		eraseWhole: (x: number, y: number): void => {
			live.eraseWhole = true;
			touch(x, y);
			live.eraseWhole = false;
			lift();
		},
	};
}

export async function noteHere(inFile: InkStroke[]) {
	const path = `cut-twice-${++notes}.md`, id = `cut-twice-id-${notes}`, file = fileOf(id), disk = new ListingAdapter();
	disk.dirs.add(FOLDER);
	disk.externalWrite(file, serializePage({ ...emptyPage(id), surface: "inline", strokes: inFile }));
	const store = new PageStore({ vault: { adapter: disk } } as never);
	const host = hostOf(store, { readPageId: (p) => (p === path ? id : null), claimId: async () => ({ pageId: id }) });
	inlineInk.attachHost(host);
	await inlineInk.ensureLoaded(path);
	const here = pane(path);
	const bytes = (): string => disk.files.get(file)!;
	const saved = (): InkStroke[] => parsePage(bytes(), id).data.strokes;
	return {
		...here, path, id, host, saved, bytes,
		land: async (): Promise<void> => {
			await vi.advanceTimersByTimeAsync(10_000);
			expect(store.hasQueuedWrite(id), "premise: no save waits").toBe(false);
			expect(saved().map((s) => s.id), "premise: the file holds the note's ink").toEqual(here.strokes().map((s) => s.id));
		},
		meet: async (text: string): Promise<void> => {
			inlineInk.markDuplicateLocked(path, "copy.md");
			disk.externalWrite(file, text);
			inlineInk.clearDuplicateLock(path);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(inlineInk.isDuplicateLocked(path), "premise: the lock is gone").toBe(false);
		},
	};
}

export async function newNote(first: InkStroke[]) {
	const path = `New-${++notes}.md`, copy = `New-${notes} 1.md`;
	const r = pluginRig([]), disk = r.fake as FakeAdapter, store = r.plugin.store as PageStore;
	r.texts.set(path, "Words\n");
	const host = hostOf(store, {
		readPageId: (p) => r.plugin.notePageId(p),
		claimId: (p, proposed, paste) => (paste ? r.plugin.claimNotePageId(p, proposed, undefined, paste) : r.plugin.claimNotePageId(p, proposed)),
		copySaveHold: (p, id, waiting) => copySaveHold(r.plugin, p, id, waiting),
		inkTaken: (id) => r.plugin.endCopyWaits(id),
	});
	inlineInk.attachHost(host);
	const locks = vi.spyOn(inlineInk, "markDuplicateLocked");
	opened.add(copy);
	await inlineInk.ensureLoaded(path);
	const here = pane(path);
	for (const s of first) here.draw(s);
	await vi.advanceTimersByTimeAsync(10_000);
	const id = parseMarkdownPage(r.texts.get(path)!).pageId!;
	expect(id, "premise: the note has its page id").toBeTruthy();
	const bytes = (): string => disk.files.get(fileOf(id))!;
	const saved = (): InkStroke[] => parsePage(bytes(), id).data.strokes;
	return {
		...here, r, path, copy, id, host, store, saved, bytes,
		land: async (): Promise<void> => {
			await vi.advanceTimersByTimeAsync(10_000);
			expect(store.hasQueuedWrite(id), "premise: no save waits").toBe(false);
			expect(saved().map((s) => s.id), "premise: the file holds the note's ink").toEqual(here.strokes().map((s) => s.id));
		},
		meet: async (text: string): Promise<void> => {
			disk.externalWrite(fileOf(id), text);
			r.texts.set(copy, r.texts.get(path)!);
			r.plugin.checkPageIdentity(copy);
			await vi.advanceTimersByTimeAsync(20_000);
			const own = parseMarkdownPage(r.texts.get(copy)!).pageId;
			expect(own, "premise: the copy has an id of its own").toBeTruthy();
			expect(own).not.toBe(id);
			expect(locks, "premise: no lock").not.toHaveBeenCalled();
			await inlineInk.ensureLoaded(path, true);
			await vi.advanceTimersByTimeAsync(10_000);
		},
	};
}

export const ROADS = ["a lock lifts, in the file", "a lock lifts, drawn here", "copied in the file list"] as const;
export type Road = (typeof ROADS)[number];

export async function startOn(road: Road, list: InkStroke[]) {
	if (road === "copied in the file list") return newNote(list);
	if (road === "a lock lifts, in the file") return noteHere(list);
	const d = await noteHere([]);
	for (const s of list) d.draw(s);
	await d.land();
	return d;
}

type Note = Pick<Awaited<ReturnType<typeof noteHere>>, "path" | "strokes" | "draw">;

export function cutOne(d: { path: string }, id: string, x: number, y: number, r = 14): InkStroke[] {
	const [taken] = inlineInk.takeLive(d.path, [id]);
	const pieces = splitStrokeByCircle(taken!.stroke, x, y, r, () => `mine-${++ids}`);
	inlineInk.reinsertLive(d.path, [{ index: taken!.index, pieces, parent: id }]);
	inlineInk.save(d.path);
	return pieces;
}

export async function otherDevice(id: string, text: string) {
	const path = "there.md", disk = new ListingAdapter();
	disk.dirs.add(FOLDER);
	disk.externalWrite(fileOf(id), text);
	const store = new PageStore({ vault: { adapter: disk } } as never), ink = new InlineInkStore();
	ink.attachHost(hostOf(store, { readPageId: () => id, claimId: async () => ({ pageId: id }) }));
	await ink.ensureLoaded(path);
	const land = async (): Promise<void> => {
		ink.save(path);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(store.hasQueuedWrite(id), "premise: the other device saved").toBe(false);
	};
	return {
		strokes: () => ink.strokes(path),
		bytes: () => disk.files.get(fileOf(id))!,
		meet: async (text: string): Promise<void> => {
			ink.markDuplicateLocked(path, "copy.md");
			disk.externalWrite(fileOf(id), text);
			ink.clearDuplicateLock(path);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(ink.isDuplicateLocked(path), "premise: the lock is gone there").toBe(false);
		},
		paste: async (strokes: readonly InkStroke[], anchor?: InkStroke["lineAnchor"]): Promise<InkStroke[]> => {
			copyInk(parsePage(serializePage({ ...emptyPage("third"), surface: "inline", strokes: [...strokes] }), "third").data.strokes, "Third.md");
			const pasted = pasteInk(path);
			expect(pasted.length, "premise: pasted").toBe(strokes.length);
			if (anchor) for (const s of pasted) s.lineAnchor = { ...anchor };
			ink.applyAdd(path, pasted);
			await land();
			return pasted;
		},
		cut: async (stroke: string, x: number, r = 7): Promise<InkStroke[]> => {
			const [taken] = ink.takeLive(path, [stroke]);
			const pieces = splitStrokeByCircle(taken!.stroke, x, yAt(taken!.stroke, x), r, () => `there-${++ids}`);
			ink.reinsertLive(path, [{ index: taken!.index, pieces, parent: stroke }]);
			await land();
			return pieces;
		},
		draw: async (s: InkStroke): Promise<void> => {
			ink.commit(path, s);
			await land();
		},
		take: async (stroke: string): Promise<void> => {
			expect(ink.applyRemove(path, [stroke]).length, "premise: it was there").toBe(1);
			await land();
		},
		move: async (stroke: string, dy: number): Promise<void> => {
			expect(ink.moveStrokes(path, [stroke], 0, dy), "premise: it moved").toBe(true);
			await land();
		},
	};
}

export function ringOn(strokes: InkStroke[], x: number, y: number, r: number, only?: string): InkStroke[] {
	return strokes.flatMap((s) => (only !== undefined && s.id !== only ? [s] : splitStrokeByCircle(s, x, y, r, () => `peer-${++ids}`)));
}

export const textWith = (id: string, text: string, strokes: InkStroke[]): string => serializePage({ ...parsePage(text, id).data, strokes });

export interface Case {
	name: string;
	kind: Kind;
	more?: (main: InkStroke) => InkStroke[];
	between?: (d: Note, book: Book) => void;
	last?: (d: Note, book: Book) => void;
	unsaved?: (d: Note, book: Book) => void;
	later?: (d: Note, book: Book) => void;
	only?: boolean;
	there?: (theirs: InkStroke[], book: Book) => InkStroke[];
}

const paste = (d: Note, book: Book, s: InkStroke, id: string, by = 0): void => { const c = like(s, id, s.createdAt, by); book.add(c); d.draw(c); };
const drawAlong = (d: Note, book: Book, createdAt: number, from: number, to: number): void => { const s = like(inkOf("flat", "x", createdAt), "along", createdAt, 0, from, to); book.add(s); d.draw(s); };
const cutAgainHere = (d: Note, book: Book): void => { const m = middleOf(d.strokes()), x = x0(m) + 24; book.ring(x, 9.5); cutOne(d, m.id, x, yAt(m, x), 3); };
const cutInTheirPlace = (d: Note, book: Book): void => { const m = middleOf(d.strokes()); book.ring(201, 9.5); cutOne(d, m.id, 201, yAt(m, 201), 7); };
const pastedThere = (by: number, instead: boolean) => (theirs: InkStroke[], book: Book): InkStroke[] => {
	const m = middleOf(theirs);
	if (!m) return theirs;
	const copy = like(structuredClone(m), "their-paste", m.createdAt, by);
	if (!instead) book.add(copy);
	return [...theirs.filter((s) => !instead || s.id !== m.id), copy];
};
const pasteHere = (by = 0) => (d: Note, book: Book): void => paste(d, book, middleOf(d.strokes()), "copy", by);
const twin = (m: InkStroke): InkStroke[] => [like(m, "twin", LINE)];
const over = (m: InkStroke): InkStroke[] => [like(m, "over", TOP)];

export const CASES: Case[] = [
	{ name: "a line alone, flat", kind: "flat" },
	{ name: "a line alone, a pen's", kind: "pen" },
	{ name: "two lines by hand over each other, both under every ring, a pen's", kind: "pen", more: over },
	{ name: "two lines by hand over each other, both under every ring, flat", kind: "flat", more: over },
	{ name: "two lines by hand over each other, one cut here", kind: "flat", more: over, only: true },
	{ name: "a copy pasted in the same place before the cuts, both under every ring", kind: "flat", more: twin },
	{ name: "a copy pasted in the same place before the cuts, one cut here", kind: "flat", more: twin, only: true },
	{ name: "a copy a hundredth beside it, one cut here", kind: "flat", more: (m) => [like(m, "twin", LINE, 0.01)], only: true },
	{ name: "the left piece pasted in place between the cuts", kind: "flat", between: (d, book) => paste(d, book, d.strokes()[0]!, "copy"), only: true },
	{ name: "a line drawn along the cut one with the same pen, between the cuts", kind: "flat", between: (d, book) => drawAlong(d, book, TOP, 30, 70), only: true },
	{ name: "a line drawn along the middle piece with the same pen, after the cuts", kind: "flat", last: (d, book) => { const s = like(middleOf(d.strokes()), "along", TOP); book.add(s); d.draw(s); } },
	{ name: "a line along a part of the middle piece, of the same moment", kind: "flat", last: (d, book) => drawAlong(d, book, LINE, 32, 52) },
	{ name: "a line along the middle piece past both its ends, of the same moment", kind: "flat", last: (d, book) => drawAlong(d, book, LINE, 27, 73) },
	{ name: "a ruler line of five points", kind: "few" },
	{ name: "a ruler line of two points", kind: "two" },
	{ name: "a ruler line of two points and another by hand over it", kind: "two", more: over },
	{ name: "a ruler line of two points and another by hand over it, one cut here", kind: "two", more: over, only: true },
	{ name: "a ruler line of five points and another by hand over it, both under every ring", kind: "few", more: over },
	{ name: "two ruler lines of one moment, one cut here", kind: "few", more: twin, only: true },
	{ name: "two ruler lines of one moment, both cut here", kind: "two", more: twin },
	{ name: "points that stand still", kind: "still" },
	{ name: "points that stand still, and one over it of the same moment, one cut here", kind: "still", more: twin, only: true },
	{ name: "points that stand still, and one by hand over it", kind: "still", more: over },
	{ name: "points that stand still, all at one time", kind: "stillfrozen" },
	{ name: "points that stand still, all at one time, and one by hand over it", kind: "stillfrozen", more: over },
	{ name: "points that stand still, all at one time, and one over it of the same moment, one cut here", kind: "stillfrozen", more: twin, only: true },
	{ name: "a slanted line where every place fits", kind: "slope" },
	{ name: "a straight line with no time in it", kind: "frozen" },
	{ name: "a straight line with no time in it, and one over it of the same moment", kind: "frozen", more: twin, only: true },
	{ name: "the middle piece cut here in another place, not saved", kind: "flat", unsaved: cutAgainHere },
	{ name: "the middle piece cut here in another place, a pen's line, not saved", kind: "pen", unsaved: cutAgainHere },
	{ name: "the middle piece cut here in another place, saved, the other file from before", kind: "flat", later: cutAgainHere },
	{ name: "the middle piece cut here in another place, saved, the other file from before, a pen's line", kind: "pen", later: cutAgainHere },
	{ name: "the middle piece cut here in another place, saved, the other file from before, a ruler line of two points", kind: "two", later: cutAgainHere },
	{ name: "the middle piece cut here in the very place of the other device's cut, not saved", kind: "flat", unsaved: cutInTheirPlace },
	{ name: "the middle piece cut here in the very place of the other device's cut, saved", kind: "flat", last: cutInTheirPlace },
	{ name: "the middle piece pasted in place after the cuts", kind: "flat", last: pasteHere() },
	{ name: "the middle piece pasted in place after the cuts, a pen's line", kind: "pen", last: pasteHere() },
	{ name: "the middle piece pasted in place after the cuts, a slanted line", kind: "slope", last: pasteHere() },
	{ name: "the middle piece pasted a hundredth beside it after the cuts", kind: "flat", last: pasteHere(0.01) },
	{ name: "the middle piece pasted in place, not saved when the other file comes", kind: "flat", unsaved: pasteHere() },
	{ name: "the middle piece of a ruler line pasted in place", kind: "two", last: pasteHere() },
	{ name: "the middle piece of points that stand still pasted in place", kind: "still", last: pasteHere() },
	{ name: "the other device pasted the middle piece in place, then its eraser", kind: "flat", there: pastedThere(0, false) },
	{ name: "the other device pasted the middle piece in place, then its eraser, a pen's line", kind: "pen", there: pastedThere(0, false) },
	{ name: "the other device pasted the middle piece a hundredth beside it, then its eraser", kind: "flat", there: pastedThere(0.01, false) },
	{ name: "the other device pasted the middle piece in place, then its eraser, a ruler line of two points", kind: "two", there: pastedThere(0, false) },
	{ name: "the other device pasted the middle piece in place, then its eraser, points that stand still", kind: "still", there: pastedThere(0, false) },
	{ name: "the other device erased the middle piece and pasted it in place, then its eraser", kind: "flat", there: pastedThere(0, true) },
	{ name: "the middle piece pasted in place by both devices", kind: "flat", last: pasteHere(), there: pastedThere(0, false) },
];

export const AGES = ["latest", "after the second cut", "after the first cut", "before the cuts"] as const;
export const TAKES = ["one", "all", "last", "none"] as const;

export async function runCase(c: Case, road: Road, age: (typeof AGES)[number], takes: (typeof TAKES)[number]) {
	const main = inkOf(c.kind, "line", LINE), book = new Book(), list = [main, ...(c.more?.(main) ?? [])];
	const d = await startOn(road, list);
	for (const s of list) book.add(s);
	const files = [d.bytes()];
	const keep = async (): Promise<void> => { await d.land(); files.push(d.bytes()); };
	const ring = (x: number): void => {
		const s = d.strokes().find((t) => t.createdAt === LINE && x0(t) < x && x1(t) > x)!;
		book.ring(x, REACH);
		if (c.only) cutOne(d, s.id, x, yAt(s, x)); else d.erase(x, yAt(s, x));
	};
	ring(300);
	await keep();
	if (c.between) { c.between(d, book); await d.land(); }
	ring(100);
	await keep();
	const rec = inlineInk.record(d.path);
	expect(cutSource(rec, cutSource(rec, middleOf(d.strokes()).id) ?? ""), "premise: the middle piece comes of two cuts").toBeTruthy();
	if (c.last) { c.last(d, book); await keep(); }
	const text = files[age === "latest" ? files.length - 1 : age === "after the second cut" ? 2 : age === "after the first cut" ? 1 : 0]!;
	if (c.later) { c.later(d, book); await d.land(); }
	c.unsaved?.(d, book);
	let theirs = parsePage(text, d.id).data.strokes;
	if (c.there) theirs = c.there(theirs, book);
	if (takes !== "none") {
		const under = theirs.filter((t) => t.createdAt === LINE && x0(t) < 201 && x1(t) > 201), s = takes === "last" ? under.at(-1) : under[0];
		if (!s) return undefined;
		book.ring(201, 9.5);
		theirs = ringOn(theirs, 201, yAt(s, 201), 7, takes === "all" ? undefined : s.id);
	}
	await d.meet(textWith(d.id, text, theirs));
	return { d, book };
}
