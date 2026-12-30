import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk as ink } from "../inline/InkOverlay";
import { InlineInkStore, type InlineInkHost } from "../inline/InlineInkStore";
import { AttachFollow } from "../inline/AttachFollow";
import { targetAt, type AttachmentData } from "../inline/InkAttachments";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { emptyPage, parsePage, serializePage, type ImageData, type PageData } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";
import { automaticRides, carryRides, changeTies } from "./NoteImageAttach";
import { applyImageChange, imageOp, insertNoteImages } from "./NoteImageStore";
import { isRide, packed, ties } from "./NoteImageFollow";
import { pageImages } from "./NoteImageSelection";

const path = "pictures.md";
const a = { id: "A", x: 10, y: 12, width: 40, height: 60, z: 0 };
const b = { ...a, id: "B", x: 40, y: 32, z: 1 };
const text = "first\nsecond";
const target = targetAt(text, 6, 12, "range");
const ref = { x: 0, y: 0 };
const pin = packed({ v: 3, id: "pin", image: b.id, target, ref, layout: { width: 500, font: 16 },
	probe: { id: b.id, x: b.x, y: b.y }, shown: { dx: 0, dy: 24 } });

function stroke(id: string, y = 40, xs = [22, 26, 30, 34, 38, 42]): InkStroke {
	return { id, createdAt: y, tool: "pen", color: "#112233", width: 2,
		bbox: { x: xs[0]! - 1, y: y - 1, width: xs.at(-1)! - xs[0]! + 2, height: 2 },
		points: xs.map(x => ({ x, y, t: x - 22, pressure: 0.5 })) };
}

function ride(image: string, strokeIds: string[], dx = 0, dy = 0) {
	return packed({ v: 3, id: "ride-" + strokeIds[0], target: { kind: "image", image }, ref, strokeIds, shown: { dx, dy } });
}

function gate() {
	let release!: () => void;
	const wait = new Promise<void>(resolve => { release = resolve; });
	return { wait, release };
}

const prior = ink.host;
beforeEach(() => { vi.stubGlobal("window", globalThis); });
afterEach(() => {
	ink.byPath.delete(path);
	ink.host = prior;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Contents = Pick<PageData, "images" | "strokes" | "attachments">;

async function note(initial: Contents | null) {
	let id = initial ? "page" : null;
	let bytes = initial ? serializePage({ ...emptyPage("page"), surface: "inline", ...initial }) : null;
	const landed = new WeakSet<PageData>();
	const sessions = new WeakMap<PageData, AbortSignal>();
	const verified = new WeakMap<AbortSignal, string>();
	const writes: { page: PageData; bytes: string }[] = [];
	let paused = false, fail = false, reads = 0;
	let held = false;
	let delay: ReturnType<typeof gate> | undefined;
	const first = gate(), complete = gate();
	const land = (index = writes.length - 1) => {
		const w = writes[index]!;
		bytes = w.bytes;
		landed.add(w.page);
		const lifetime = sessions.get(w.page);
		if (lifetime && !lifetime.aborted) verified.set(lifetime, w.bytes);
	};
	function save(pageId: string, page: PageData) {
		expect(pageId).toBe(id);
		writes.push({ page, bytes: serializePage(page) });
		if (!paused) land();
	}
	const host: InlineInkHost = {
		readPageId: () => id,
		claimId: async (_, proposed) => {
			expect(id).toBeNull();
			id = proposed;
			return { pageId: proposed, written: true };
		},
		loadSidecar: async pageId => {
			const file = bytes, waiting = delay;
			delay = undefined;
			reads++;
			if (waiting) await waiting.wait;
			if (fail) throw new Error("interrupted read");
			return file === null ? null : parsePage(file, pageId);
		},
		scheduleSidecar: save,
		scheduleSidecarNow: async (pageId, page) => {
			save(pageId, page);
			first.release();
			if (paused) await complete.wait;
		},
		sidecarLanded: page => landed.has(page),
		copySaveHold: () => (held ? { used: false } : null),
		watchInlineSave: (page, lifetime) => {
			sessions.set(page, lifetime);
			return () => lifetime.aborted ? undefined : verified.get(lifetime);
		},
		notify: vi.fn(),
	};
	ink.attachHost(host);
	await ink.ensureLoaded(path);
	const rec = ink.record(path);
	const history: InkOp[] = [], follow = new AttachFollow();
	let top = 24;
	const o: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype, { lineAnchors: { writable: true } }), {
		selection: new SelectionModel(), filePath: () => path,
		view: { state: { doc: Text.of(text.split("\n")) }, lineBlockAt: () => ({ top }) },
		lineAnchors: { sig: { width: 500, fontPx: 16 }, follow, shownOne: (s: InkStroke) => follow.shown(s) ?? s },
		dispatchInk: (op: InkOp) => history.push(o.stampInkIdentity(op)),
		requestFollowMeasure: vi.fn(), lineAnchorsMoved: vi.fn(), redrawSelectionUI: vi.fn(), refreshStrip: vi.fn(),
		endLiveGestureForHistory: vi.fn(), scheduleRepaint: vi.fn(), repaintPath: vi.fn(),
	}) as InkOverlayPlugin;
	function attach(ids: string[], image?: string) {
		o.selection.selectExactly(ids, image ? [image] : []);
		const anchor = top === 24 ? target : targetAt("extra\n" + text, 12, 18, "range");
		const anchors = image ? new Map([[image, { target: anchor, ref: { x: 0, y: top } }]]) : undefined;
		expect(changeTies(o, ink, path, anchors)).toBe(true);
		return history.at(-1)!;
	}
	function move(dx: number, image = a.id) {
		const from = ink.images(path).find(i => i.id === image)!;
		const change = { before: [from], after: [{ ...from, x: from.x + dx }] };
		follow.setList(ink.attachments(path));
		carryRides(ink.attachments(path), change, [], follow);
		expect(applyImageChange(rec, change)).toBe(true);
		ink.save(path);
		return o.stampInkIdentity(imageOp(path, change));
	}
	function editAbove(dy: number) {
		follow.setList(ink.attachments(path));
		follow.measure({ inView: () => true, refAt: () => ({ x: 0, y: top }), blockTop: () => top });
		top += dy;
		const list = follow.docChanged(ChangeSet.of({ from: 0, insert: "extra\n" }, text.length), () => top, 1);
		ink.setAttachments(path, list, true, false);
		return pageImages(o, ink)[0]!.y;
	}
	const file = () => parsePage(bytes!, id!).data;
	const peer = (next: Partial<Contents>) => { bytes = serializePage({ ...(bytes === null ? { ...emptyPage(id!), surface: "inline" as const } : file()), ...next }); };
	const lock = () => ink.markDuplicateLocked(path, "other.md");
	async function clear(failures = 0, moved = false) {
		const count = writes.length;
		fail = failures > 0;
		if (fail) vi.spyOn(console, "error").mockImplementation(() => undefined);
		ink.clearDuplicateLock(path, moved);
		await ink.settle();
		for (let n = failures; n > 0; n--) {
			expect(rec.damagedLocked).toBe(true);
			expect(writes).toHaveLength(count);
			fail = n > 1;
			const retry = ink.retryDamaged(rec);
			if (fail) await expect(retry).rejects.toThrow("interrupted read");
			else await retry;
			await ink.settle();
		}
	}
	function live(store: InlineInkStore) {
		return { images: store.images(path), strokes: store.strokes(path), attachments: store.attachments(path) };
	}
	async function states() {
		const cold = new InlineInkStore();
		cold.attachHost({ ...host, scheduleSidecar: () => { throw new Error("unexpected write on reopen"); } });
		await cold.ensureLoaded(path);
		return [live(ink), file(), live(cold)];
	}
	return { host, o, rec, writes, lock, attach, move, editAbove, clear, states, peer, file, land,
		get reads() { return reads; }, get bytes() { return bytes; },
		pause() { paused = true; }, resume() { paused = false; complete.release(); },
		missing() { bytes = null; }, failNext(value: boolean) { fail = value; }, hold(on: boolean) { held = on; },
		blockRead() { delay = gate(); return delay; }, first: first.wait,
	};
}

type Note = Awaited<ReturnType<typeof note>>;
type State = Awaited<ReturnType<Note["states"]>>[number];
function links(s: State) {
	return ties(s.attachments ?? []).flatMap(t => isRide(t) ?
		t.strokeIds.map(id => [id, t.target.image, t.shown?.dx ?? 0, t.shown?.dy ?? 0]) : []).sort();
}
function placements(s: State) {
	return s.images.map(i => [i.id, i.x, i.y]);
}
async function check(f: Note, images: ImageData[], strokes: InkStroke[], expected: ReturnType<typeof links>) {
	const seen = (await f.states()).map(s => ({ pictures: placements(s), ink: links(s),
		points: s.strokes.map(p => [p.id, p.points]) }));
	const wanted = { pictures: images.map(i => [i.id, i.x, i.y]), ink: expected, points: strokes.map(p => [p.id, p.points]) };
	expect(seen).toEqual([wanted, wanted, wanted]);
}
const p = stroke("p"), q = stroke("q", 60, [120, 126]);
const split = [stroke("p1", 40, [22, 26, 30, 31]), stroke("p2", 40, [33, 34, 38, 42])];
const movedA = { ...a, x: 30 };

async function claim(withRider: boolean, images = [a]) {
	const f = await note(null);
	expect(applyImageChange(f.rec, { before: [], after: images })).toBe(true);
	ink.save(path);
	await ink.settle();
	expect(f.reads).toBe(0);
	expect(f.file().images).toEqual(images);
	if (withRider) {
		ink.commit(path, p);
		expect(automaticRides(f.o, ink, path, [p])).toEqual([]);
		expect(links(f.file())).toEqual([["p", "A", 0, 0]]);
	}
	return f;
}

async function release(mode: "claimed" | "pending" | "landed" | "reread", failures: number) {
	const f = mode === "claimed" || mode === "reread" ? await claim(true) : await note({ images: [a], strokes: [] });
	if (mode === "reread") await ink.adoptSidecar(f.rec, f.rec.pageId!);
	if (mode === "pending" || mode === "landed") {
		ink.commit(path, p);
		expect(automaticRides(f.o, ink, path, [p])).toEqual([]);
		f.pause();
		ink.commit(path, q);
		expect(f.file().strokes.map(s => s.id)).toEqual(["p"]);
		if (mode === "landed") f.land();
	}
	f.lock();
	if (mode === "pending") f.land();
	f.resume();
	const before = f.bytes;
	f.attach(["p"]);
	f.move(20);
	expect(f.bytes).toBe(before);
	expect(ink.attachments(path)).toEqual([]);
	expect(ink.images(path)).toEqual([movedA]);
	await f.clear(failures);
	await check(f, [movedA], mode === "pending" || mode === "landed" ? [p, q] : [p], []);
}

it("1 D1 a released stroke stays free after the first save", () => release("claimed", 0));
it("1 D1 a released stroke stays free after retrying the first read", () => release("claimed", 1));
it("1 D1 reopening before release leaves the ink where it was drawn", () => release("reread", 0));
it("2 D1 a pending second stroke cannot put released ink back on a picture", () => release("pending", 0));
it("2 D1 a second stroke saved before the lock leaves released ink free", () => release("landed", 0));

it("1 a new rider follows a moved picture once on the first read", async () => {
	const f = await claim(false);
	f.lock();
	f.move(20);
	expect(f.rec.attachments).toBeUndefined();
	f.peer({ strokes: [q], attachments: [ride("A", ["q"])] });
	await f.clear();
	await check(f, [movedA], [q], [["q", "A", 20, 0]]);
});

it("1 both halves follow the chosen picture before the first reread", async () => {
	const f = await claim(true, [a, b]);
	f.lock();
	f.attach(["p"], "B");
	f.peer({ strokes: split, attachments: [ride("A", ["p1", "p2"])] });
	await f.clear(1);
	await check(f, [a, b], split, [["p1", "B", 0, 0], ["p2", "B", 0, 0]]);
});

async function firstWrite(lands: boolean) {
	const f = await note(null);
	f.pause();
	expect(applyImageChange(f.rec, { before: [], after: [a] })).toBe(true);
	ink.save(path);
	await f.first;
	expect(f.bytes).toBeNull();
	expect(f.reads).toBe(0);
	f.lock();
	if (lands) f.land();
	f.move(20);
	f.move(-20);
	f.resume();
	await ink.settle();
	f.peer({ images: [], strokes: [], attachments: [] });
	await f.clear();
	await check(f, lands ? [] : [a], [], []);
}
it("1 a first picture saved during the lock yields to its deletion", () => firstWrite(true));
it("1 a never saved first picture stays when the other note is empty", () => firstWrite(false));

async function savedMove(when: "before" | "during" | "pending", dx: number, failures = 0) {
	const f = await note({ images: [a], strokes: [p], attachments: [ride("A", ["p"])] });
	f.pause();
	f.move(20);
	if (when === "before") f.land();
	f.lock();
	if (when === "during") f.land();
	f.resume();
	if (dx) f.move(dx);
	const x = when === "pending" ? 10 : 30;
	expect(f.file().images[0]?.x).toBe(x);
	await f.clear(failures);
	await check(f, [{ ...a, x: 30 + dx }], [p], [["p", "A", 20 + dx, 0]]);
}
it("3 a move back counts when the first move finishes saving during the lock", () => savedMove("during", -20));
it("14 a saved picture and its ink move back together", () => savedMove("before", -20));
it("14 a saved picture and its ink move farther after retry", () => savedMove("before", 10, 1));
it("14 a pending move shifts ink just once", () => savedMove("pending", 0));
it("14 a saved picture and its ink move back together after retry", () => savedMove("before", -20, 1));
it("14 a saved picture and its ink move farther on the first read", () => savedMove("before", 10));
it("14 a pending move shifts ink just once after retry", () => savedMove("pending", 0, 1));

it("2 a second pending move undone during the lock cannot revive a deleted picture", async () => {
	const f = await note({ images: [a], strokes: [] });
	f.move(20);
	f.pause();
	f.move(20);
	expect(f.file().images).toEqual([movedA]);
	f.lock();
	f.resume();
	f.move(-20);
	f.peer({ images: [] });
	await f.clear();
	await check(f, [], [], []);
});

it("3 both halves follow the chosen picture when the original stroke saves during the lock", async () => {
	const f = await note({ images: [a, b], strokes: [] });
	f.pause();
	ink.commit(path, p);
	automaticRides(f.o, ink, path, [p]);
	f.lock();
	f.land();
	f.resume();
	expect(links(f.file())).toEqual([["p", "A", 0, 0]]);
	f.attach(["p"], "B");
	f.peer({ strokes: split, attachments: [ride("A", ["p1", "p2"])] });
	await f.clear();
	await check(f, [a, b], split, [["p1", "B", 0, 0], ["p2", "B", 0, 0]]);
});

async function overlap(early: boolean, deleted: boolean) {
	const f = await note({ images: [a], strokes: [] });
	f.pause();
	f.move(20);
	if (early) f.land(0);
	ink.commit(path, q);
	if (!early) f.land(0);
	expect(f.writes).toHaveLength(2);
	expect(f.file().images).toEqual([movedA]);
	expect(f.file().strokes).toEqual([]);
	f.lock();
	f.resume();
	const images = deleted ? [] : [{ ...a, x: 50 }];
	f.peer({ images });
	await f.clear();
	await check(f, images, [q], []);
}
it("4 a pending stroke cannot undo a later move on the other copy", () => overlap(true, false));
it("4 a move saved behind another request cannot restore a deleted picture", () => overlap(false, true));

async function conversion(action: "attach" | "unpin" | "queued", peer: "delete" | "move" | "same", dy = 24, retry = 0, reread = false) {
	const f = await note({ images: [b], strokes: [p, q], attachments: [pin] });
	if (action === "queued") f.pause();
	f.attach(["p"], "B");
	expect(ink.images(path)[0]?.y).toBe(56);
	if (action !== "queued") {
		expect(f.file().images[0]?.y).toBe(56);
		if (reread) await ink.adoptSidecar(f.rec, f.rec.pageId!);
		f.lock();
	}
	expect(f.editAbove(dy)).toBe(56 + dy);
	if (action === "unpin") {
		f.o.selection.selectExactly([], ["B"]);
		expect(f.o.detachSelected()).toBe(true);
	} else f.attach(["q"], "B");
	expect(ink.images(path)[0]?.y).toBe(56 + dy);
	if (action === "queued") {
		expect(f.file().images[0]?.y).toBe(32);
		expect(f.writes.at(-1)?.page.images[0]?.y).toBe(56 + dy);
		f.land(0);
		f.lock();
		f.resume();
	}
	expect(f.file().images[0]?.y).toBe(56);
	if (peer === "delete") {
		const other = new InlineInkStore();
		other.attachHost(f.host);
		await other.ensureLoaded(path);
		const follow = new AttachFollow(), list = other.attachments(path);
		follow.setList(list);
		const removal = { before: other.images(path).slice(), after: [] };
		carryRides(list, removal, [], follow);
		expect(applyImageChange(other.record(path), removal)).toBe(true);
		other.save(path);
		await other.settle();
		expect(f.file().images).toEqual([]);
		expect(links(f.file())).toEqual([["p", "B", 0, 0]]);
	}
	if (peer === "move") f.peer({ images: [{ ...b, y: 200 }], attachments: [ride("B", ["p"], 0, 144)] });
	await f.clear(retry);
	const expected = peer === "delete" ? [] : [["B", 40, peer === "move" ? 200 : 56 + dy]];
	const results = (await f.states()).map(s => ({
		pictures: placements(s), pins: ties(s.attachments ?? []).filter(t => !isRide(t)).length,
		ink: links(s), points: s.strokes.map(st => st.points),
	}));
	const riders = peer === "delete" ? [["p", "", 0, dy]] :
		peer === "move" ? [["p", "B", 0, 144]] : [["p", "B", 0, dy], ["q", "B", 0, 0]];
	const wanted = { pictures: expected, pins: peer === "same" && action !== "unpin" ? 1 : 0,
		ink: riders, points: [p.points, q.points] };
	expect(results).toEqual([wanted, wanted, wanted]);
}
it("5 D2 attaching twice keeps the other copy’s deletion", () => conversion("attach", "delete"));
it("5 D2 attaching twice keeps the other copy’s deletion on retry", () => conversion("attach", "delete", 24, 1));
it("5 D2 the second attachment stays when the other copy is unchanged", () => conversion("attach", "same"));
it("5 unpinning after a saved attachment keeps the other copy’s move", () => conversion("unpin", "move", 10));
it("5 a second queued attachment cannot revive a deleted picture", () => conversion("queued", "delete", 10));

it("5 D2 reopening after the first attachment respects the other copy’s deletion", () => conversion("attach", "delete", 24, 0, true));
it("5 reopening before unpinning respects the other copy’s move", () => conversion("unpin", "move", 10, 0, true));

async function resize(undo: boolean) {
	const f = await note({ images: [b], strokes: [], attachments: [pin] });
	const change = { before: [b], after: [{ ...b, width: 40.125, height: 60.125 }] };
	const follow = new AttachFollow();
	follow.setList(ink.attachments(path));
	carryRides(ink.attachments(path), change, [], follow);
	expect(applyImageChange(f.rec, change)).toBe(true);
	const op = f.o.stampInkIdentity(imageOp(path, change));
	ink.save(path);
	expect(f.file().images[0]?.width).toBe(40.13);
	if (undo) {
		await ink.reloadExternal(path);
		expect(ink.images(path)[0]?.width).toBe(40.13);
		const applied = f.o.applyInkOp(invertInkOp(op));
		const widths = (await f.states()).map(s => [s.images[0]?.width, s.images[0]?.height]);
		expect({ applied, widths }).toEqual({ applied: true, widths: [[40, 60], [40, 60], [40, 60]] });
	} else {
		f.lock();
		f.o.selection.selectExactly([], ["B"]);
		expect(f.o.detachSelected()).toBe(true);
		await f.clear();
		const state = (await f.states()).map(s => [s.images[0]?.y, ties(s.attachments ?? []).length]);
		expect(state).toEqual([[56, 0], [56, 0], [56, 0]]);
	}
}
it("6 a rounded width cannot put an unpinned picture back on its line", () => resize(false));
it("6 Undo restores the picture size after rereading its rounded width", () => resize(true));

async function relock(undo: boolean) {
	const f = await note({ images: [a], strokes: [] });
	f.lock();
	const op = f.move(undo ? 20 : 40);
	const barrier = f.blockRead();
	f.peer({ images: [{ ...a, x: 50 }] });
	ink.clearDuplicateLock(path);
	expect(f.reads).toBe(2);
	f.lock();
	barrier.release();
	await ink.settle();
	expect(ink.isDuplicateLocked(path)).toBe(true);
	expect(f.writes).toHaveLength(0);
	if (undo) expect(f.o.applyInkOp(invertInkOp(op))).toBe(true);
	else f.peer({ images: [{ ...a, x: 80 }] });
	await f.clear();
	await check(f, [{ ...a, x: 50 }], [], []);
}
it("7 Undo during a second lock leaves the other copy’s move alone", () => relock(true));
it("7 a second lock preserves a real local move", () => relock(false));

it("8 clearing during a reload reads the latest copy before saving", async () => {
	const f = await note({ images: [a], strokes: [] });
	const barrier = f.blockRead();
	const reload = ink.reloadExternal(path);
	expect(f.rec.load).toBe("loading");
	f.hold(true);
	ink.commit(path, q);
	f.lock();
	f.hold(false);
	f.peer({ images: [movedA] });
	ink.clearDuplicateLock(path);
	const held = ink.isHeldReadOnly(path);
	barrier.release();
	await reload;
	await ink.settle();
	const reads = f.reads;
	const results = (await f.states()).map(s => [s.images[0]?.x, s.strokes.map(t => t.id)]);
	expect({ held, reads, results }).toEqual({ held: true, reads: 3, results: Array(3).fill([30, ["q"]]) });
});

async function absent(retry: boolean, own: boolean) {
	const f = await note({ images: [a], strokes: [p] });
	f.lock();
	if (own) f.move(20);
	if (retry) {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		f.failNext(true);
		ink.clearDuplicateLock(path);
		await ink.settle();
		expect(f.rec.damagedLocked).toBe(true);
		expect(f.writes).toHaveLength(0);
		f.failNext(false);
	}
	f.missing();
	if (retry) await ink.retryDamaged(f.rec);
	else await f.clear();
	const first = { held: ink.isDamagedLocked(path), writes: f.writes.length };
	await ink.ensureLoaded(path);
	await ink.settle();
	expect({ first, reads: f.reads, held: ink.isDamagedLocked(path) }).toEqual({
		first: { held: true, writes: 0 }, reads: retry ? 4 : 3, held: false,
	});
}
it("12 G32 one missing file at clear cannot overwrite a replacement", () => absent(false, true));
it("12 G32 a missing file on retry still owes a read with local ink", () => absent(true, true));
it("12 G32 missing ink on retry stays held even without edits", () => absent(true, false));

it("12 G32 moving the file ourselves allows the page to be saved immediately", async () => {
	const f = await note({ images: [a], strokes: [p] });
	f.lock();
	f.missing();
	await f.clear(0, true);
	expect(f.writes).toHaveLength(1);
	await check(f, [a], [p], []);
});

for (const failures of [0, 1]) {
	const when = failures ? " after retry" : " on the first read";
	for (const action of ["delete", "move", "keep"]) {
		it("15 a single attachment respects the other copy’s choice to " + action + " the picture" + when, async () => {
			const f = await note({ images: [b], strokes: [p, q], attachments: [pin, ride("B", ["q"], 0, 24)] });
			f.lock();
			f.attach(["p"], "B");
			const to = { ...b, x: 140, y: 232 };
			if (action === "delete") f.peer({ images: [], attachments: [ride("", ["q"], 0, 24)] });
			if (action === "move") f.peer({ images: [to], attachments: [ride("B", ["q"], 100, 200)] });
			await f.clear(failures);
			if (action === "delete") await check(f, [], [p, q], [["q", "", 0, 24]]);
			if (action === "move") await check(f, [to], [p, q], [["p", "B", 100, 176], ["q", "B", 100, 200]]);
			if (action === "keep") await check(f, [{ ...b, y: 56 }], [p, q], [["p", "B", 0, 0], ["q", "B", 0, 24]]);
		});
	}
	for (const attached of [true, false]) {
		it("16 a moved picture " + (attached ? "carries new ink once" : "leaves new loose ink alone") + when, async () => {
			const f = await note({ images: [a], strokes: [] });
			f.lock();
			f.move(20);
			expect(f.rec.attachments).toBeUndefined();
			f.peer({ strokes: [q], attachments: attached ? [ride("A", ["q"])] : [] });
			await f.clear(failures);
			await check(f, [movedA], [q], attached ? [["q", "A", 20, 0]] : []);
		});
	}
}

it("17 two interrupted reads keep split ink on its own picture and respect a competing owner", async () => {
	const c = { ...b, id: "C", x: 150 }, d = { ...b, id: "D", x: 250 }, r = stroke("r", 90);
	const f = await note({ images: [a, b, c, d], strokes: [p, q, r], attachments: [ride("A", ["p", "q", "r"])] });
	f.lock();
	f.attach(["p"], "B");
	f.attach(["q"], "C");
	f.attach(["r"], "D");
	f.peer({ strokes: [...split, q], attachments: [ride("A", ["p1", "p2"]), ride("D", ["q"])] });
	await f.clear(2);
	await check(f, [a, b, c, d], [...split, q], [["p1", "B", 0, 0], ["p2", "B", 0, 0], ["q", "D", 0, 0]]);
});

it("19 a second clear waits for the first read before reading the newer picture", async () => {
	const f = await note({ images: [a], strokes: [] });
	f.lock();
	const barrier = f.blockRead();
	ink.clearDuplicateLock(path);
	f.lock();
	f.peer({ images: [movedA] });
	ink.clearDuplicateLock(path);
	expect(f.reads).toBe(2);
	expect(ink.isHeldReadOnly(path)).toBe(true);
	barrier.release();
	await ink.settle();
	expect(f.reads).toBe(3);
	expect(ink.isHeldReadOnly(path)).toBe(false);
	await check(f, [movedA], [], []);
});

it("19 the second viewer waits for the same read and reload refuses a locked note", async () => {
	const f = await note({ images: [a], strokes: [] });
	f.peer({ strokes: [q] });
	const barrier = f.blockRead();
	const reload = ink.reloadExternal(path), joined = ink.ensureLoaded(path);
	expect(await ink.reloadExternal(path)).toBe(false);
	expect(f.reads).toBe(2);
	barrier.release();
	expect(await joined).toBe(true);
	await reload;
	f.lock();
	expect(await ink.reloadExternal(path)).toBe(false);
	expect(f.reads).toBe(2);
	await check(f, [a], [q], []);
});

it("19 a stroke drawn during an external read survives the stale result", async () => {
	const f = await note({ images: [a], strokes: [] });
	const wait = gate(), accepted = vi.fn();
	f.host.prepareExternalAdoption = async pageId => {
		await wait.wait;
		return { kind: "prepared", prepared: { pageId, data: f.file(), stamp: "incoming", mtime: 3, reused: false } };
	};
	f.host.acceptExternalAdoption = accepted;
	const pending = ink.adoptExternal(path, () => true);
	ink.commit(path, q);
	wait.release();
	expect((await pending).outcome).toBe("held");
	expect(accepted).not.toHaveBeenCalled();
	await check(f, [a], [q], []);
});

for (const locked of [true, false]) {
	it("20 a picture waits for its own file " + (locked ? "when the note locks" : "while ink is saved"), async () => {
		const f = await note({ images: [], strokes: [] });
		const binary = gate();
		const files = await import("./NoteImageFiles");
		const write = vi.spyOn(files, "writeImageBytes").mockReturnValue(binary.wait);
		const store = new PageStore({ vault: { adapter: {} } } as ConstructorParameters<typeof PageStore>[0]);
		const step = insertNoteImages(ink, f.rec.historyIdentity, store, [{ image: a, bytes: new ArrayBuffer(4) }]);
		expect(step).not.toBeNull();
		expect(write).toHaveBeenCalledOnce();
		ink.commit(path, q);
		expect(f.file().images).toEqual([]);
		expect(f.file().strokes[0]?.id).toBe("q");
		if (locked) f.lock();
		const count = f.writes.length;
		binary.release();
		await binary.wait;
		await ink.settle();
		if (locked) {
			expect(f.writes).toHaveLength(count);
			expect(f.file().images).toEqual([]);
		} else await check(f, [a], [q], []);
	});
}

it("21 Undo cannot move a picture out from under newly attached ink", async () => {
	const f = await note({ images: [a], strokes: [] });
	const op = f.move(20);
	const rider = stroke("new", 41, [34, 40]);
	ink.commit(path, rider);
	expect(automaticRides(f.o, ink, path, [rider])).toEqual([]);
	expect(f.o.applyInkOp(invertInkOp(op))).toBe(false);
	await check(f, [movedA], [rider], [["new", "A", 0, 0]]);
});

it("21 Undo cannot put released ink on a picture that another pane moved", async () => {
	const f = await note({ images: [a], strokes: [p], attachments: [ride("A", ["p"])] });
	const detach = f.attach(["p"]);
	f.move(20);
	expect(f.o.applyInkOp(invertInkOp(detach))).toBe(false);
	await check(f, [movedA], [p], []);
});

it("a missing answer from a prior clear cannot hide a replacement from the next clear", async () => {
	const f = await note({ images: [a], strokes: [p] });
	f.lock();
	f.missing();
	const wait = f.blockRead();
	ink.clearDuplicateLock(path);
	expect(f.reads).toBe(2);
	f.hold(true);
	ink.commit(path, q);
	f.lock();
	f.hold(false);
	ink.clearDuplicateLock(path);
	expect(f.writes).toHaveLength(0);
	f.peer({ images: [movedA], strokes: [p] });
	wait.release();
	await ink.settle();
	expect(f.reads).toBe(3);
	expect(f.rec.damagedLocked).toBe(false);
	expect(ink.isDuplicateLocked(path)).toBe(false);
	expect(f.writes.length).toBeGreaterThan(0);
	for (const w of f.writes) {
		const data = parsePage(w.bytes, "page").data;
		expect(data.images).toEqual([movedA]);
		expect(data.strokes.map(s => s.id)).toEqual(["p", "q"]);
	}
	await check(f, [movedA], [p, q], []);
});
