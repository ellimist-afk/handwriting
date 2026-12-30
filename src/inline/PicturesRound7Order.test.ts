import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { splitStrokeByCircle } from "../ink/Eraser";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import { clearInkClipboard } from "./InkClipboard";
import { invertInkOp, type InkOp } from "./InkHistory";
import { InkOverlayPlugin, inlineInk as ink } from "./InkOverlay";
import { InlineInkStore, type InlineInkHost } from "./InlineInkStore";
import { ListingAdapter } from "../../test/recover/findHarness";
import { PageStore } from "../persistence/PageStore";
import { cutSource, lastVerifiedText } from "./InlineInkStoreCommit";
import { packed } from "../images/NoteImageFollow";
import { LineAnchors } from "./LineAnchor";

const path = "crossing.md";
const prior = ink.host;
beforeEach(() => { vi.stubGlobal("window", globalThis); });
afterEach(() => {
	clearInkClipboard();
	ink.byPath.delete(path);
	ink.host = prior;
	vi.unstubAllGlobals();
});

function blue(id: string, createdAt = 1): InkStroke {
	return { id, createdAt, tool: "pen", width: 2, color: "#1122bb",
		bbox: { x: 16, y: 36, width: 168, height: 8 },
		points: Array.from({ length: 41 }, (_, i) => ({ x: 20 + i * 4, y: 40, pressure: 0.5, t: 4 * i })) };
}
function crossing(id: string): InkStroke {
	return { ...blue(id, 2), color: "#bb1122", bbox: { x: 56, y: 16, width: 88, height: 48 },
		points: [[60, 20], [60, 40], [60, 60], [140, 60], [140, 40], [140, 20]]
			.map(([x, y], t) => ({ x: x!, y: y!, pressure: 0.5, t })) };
}

const ids = (strokes: readonly InkStroke[]) => strokes.map(s => s.id);
const samples = (strokes: readonly InkStroke[]) => strokes.map(s => [s.id, s.color, s.points]);
function halves(source: InkStroke, x: number) {
	let next = 0;
	const parts = splitStrokeByCircle(source, x, 40, 7, () => source.id + ++next);
	expect(ids(parts)).toEqual([source.id + "1", source.id + "2"]);
	return parts;
}

async function note(strokes: InkStroke[], claimed = false) {
	let id: string | null = claimed ? null : "page";
	const encode = (list: InkStroke[], attachments?: ReturnType<typeof packed>[]) =>
		serializePage({ ...emptyPage(id!), surface: "inline", strokes: list, attachments });
	let bytes = claimed ? "" : encode(strokes);
	const landed = new WeakSet<object>();
	let held = false;
	const host: InlineInkHost = {
		readPageId: () => id,
		claimId: async (_, proposed) => { id = proposed; return { pageId: id, written: true }; },
		loadSidecar: async key => parsePage(bytes, key),
		scheduleSidecar: (_, page) => { bytes = serializePage(page); landed.add(page); },
		sidecarLanded: page => landed.has(page),
		copySaveHold: () => (held ? { used: false } : null),
		notify: vi.fn(),
	};
	ink.attachHost(host);
	await ink.ensureLoaded(path);
	if (claimed) {
		for (const s of strokes) {
			ink.commit(path, s);
			await ink.settle();
		}
		expect(ink.record(path).basePage).toBeNull();
	}
	const history: InkOp[] = [];
	const anchors = new LineAnchors(() => null, () => true);
	anchors.sig = { width: 500, fontPx: 16, charWidth: 8 };
	const o: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype, {
		lineAnchors: { value: anchors }, winRef: { value: { navigator: {} } },
	}), {
		selection: new SelectionModel(), filePath: () => path, dispatchInk: (op: InkOp) => history.push(o.stampInkIdentity(op)),
		endLiveGestureForHistory: vi.fn(), redrawSelectionUI: vi.fn(), scheduleRepaint: vi.fn(), repaintPath: vi.fn(),
	}) as InkOverlayPlugin;
	const file = () => parsePage(bytes, id!).data.strokes;
	const live = () => ink.strokes(path);
	expect(ids(live())).toEqual(ids(strokes));
	expect(ids(file())).toEqual(ids(strokes));
	async function copies() {
		const cold = new InlineInkStore();
		cold.attachHost(host);
		await cold.ensureLoaded(path);
		return [live(), file(), cold.strokes(path)];
	}
	function split(id: string, x = 60) {
		const [taken] = ink.takeLive(path, [id]);
		expect(taken?.stroke.id).toBe(id);
		const parts = halves(taken!.stroke, x);
		const index = taken!.index;
		ink.reinsertLive(path, [{ index, pieces: parts, parent: id }]);
		expect(parts.map(part => cutSource(ink.record(path), part.id))).toEqual([id, id]);
		ink.save(path);
		const op = o.stampInkIdentity({ type: "replace", path, removed: [taken!.stroke], removedAt: [index],
			inserted: parts, insertedAt: [index, index + 1] });
		return { parts, op };
	}
	function cut() {
		o.selection.selectExactly(["s"], []);
		expect(o.cutSelectedInk()).toEqual({ kind: "cut", count: 1 });
		expect(history[0]?.type).toBe("remove");
		return invertInkOp(history[0]!);
	}
	async function verify(list: InkStroke[], groups: ReturnType<typeof packed>[]) {
		const cold = new InlineInkStore();
		cold.attachHost(host);
		await cold.ensureLoaded(path);
		const saved = parsePage(bytes, id!).data;
		for (const strokes of [live(), saved.strokes, cold.strokes(path)]) {
			expect(ids(strokes)).toEqual(ids(list));
			expect(strokes).toEqual(list);
		}
		for (const links of [ink.attachments(path), saved.attachments ?? [], cold.attachments(path)]) {
			expect(links).toEqual(groups);
		}
	}
	return { cut, split, copies, live, file, o, verify,
		peer(list: InkStroke[], groups?: ReturnType<typeof packed>[]) { bytes = encode(list, groups); },
		lock() { held = true; },
		async clear() {
			held = false;
			ink.markDuplicateLocked(path, "copy.md");
			ink.clearDuplicateLock(path);
			await ink.settle();
		} };
}

async function whole(claimed: boolean, split: boolean, upper = false) {
	const lower = blue("A"), s = crossing("s"), top = blue("B", 3);
	const f = await note(upper ? [lower, s, top] : [lower, s], claimed);
	const undo = f.cut();
	if (upper) {
		ink.takeLive(path, ["B"]);
		ink.save(path);
	}
	const bottom = split ? f.split("A", 100).parts : [lower];
	const before = await f.copies();
	for (const list of before) expect(samples(list)).toEqual(samples(bottom));
	expect(bottom.at(-1)!.points.some(pt => pt.x === 140 && pt.y === 40)).toBe(true);
	for (const restore of [true, false, true]) {
		expect(f.o.applyInkOp(restore ? undo : invertInkOp(undo))).toBe(true);
		const expected = samples(restore ? [...bottom, s] : bottom);
		expect((await f.copies()).map(samples)).toEqual([expected, expected, expected]);
	}
}
it("9 D3 Undo on a new note keeps the red crossing above both blue halves", () => whole(true, true));
it("9 D3 Undo keeps the crossing on top when its upper neighbour disappeared", () => whole(true, true, true));
it("9 D3 Undo on a new note keeps the crossing above unchanged ink", () => whole(true, false));
it("18 Undo after opening the note keeps the crossing above both halves", () => whole(false, true));

it("9 a shorter upper copy stays above the restored crossing when the lower stroke is gone", async () => {
	const a = blue("A"), s = crossing("s"), shorter = halves(a, 100)[0]!;
	const f = await note([a, s, shorter]);
	const undo = f.cut();
	ink.takeLive(path, ["A"]);
	ink.save(path);
	expect(f.o.applyInkOp(undo)).toBe(true);
	for (const list of await f.copies()) expect(ids(list)).toEqual(["s", shorter.id]);
});

it("18 a local split stays below the restored crossing even with an identical stroke above", async () => {
	const f = await note([blue("A"), crossing("s"), blue("D")]);
	const undo = f.cut();
	f.split("A");
	for (const restore of [true, false, true]) {
		expect(f.o.applyInkOp(restore ? undo : invertInkOp(undo))).toBe(true);
		const order = restore ? ["A1", "A2", "s", "D"] : ["A1", "A2", "D"];
		for (const list of await f.copies()) expect(ids(list)).toEqual(order);
	}
});

it("10 G17 a locally split stroke stays under the crossing when the other copy erased it", async () => {
	const a = blue("A", 4), s = blue("s"), b = crossing("B");
	const f = await note([a, s, b]);
	f.lock();
	const { parts } = f.split("s");
	expect(ids(f.live())).toEqual(["A", "s1", "s2", "B"]);
	f.peer([a, b]);
	await f.clear();
	const wanted = samples([a, ...parts, b]);
	expect((await f.copies()).map(samples)).toEqual([wanted, wanted, wanted]);
});

async function twins(sameTime: boolean, undo: boolean) {
	const p = blue("P"), r = crossing("R"), q = blue("Q", sameTime ? 1 : 3);
	const f = await note([p, r, q]);
	f.lock();
	const { parts, op } = f.split("P");
	expect(ids(f.live())).toEqual(["P1", "P2", "R", "Q"]);
	const remote = halves(q, 140);
	f.peer([r, ...remote]);
	await f.clear();
	const after = await f.copies();
	if (undo) {
		expect(f.o.applyInkOp(invertInkOp(op))).toBe(true);
		const wanted = samples([p, r, ...remote]);
		expect((await f.copies()).map(samples)).toEqual([wanted, wanted, wanted]);
	} else {
		const wanted = samples([...parts, r, ...remote]);
		expect(after.map(samples)).toEqual([wanted, wanted, wanted]);
	}
}
it("10 G17 and 11 G21 the untouched twin keeps both pieces above the crossing", () => twins(true, false));
it("11 G21 Undo of the lower cut leaves both upper pieces alone", () => twins(true, true));
it("10 G17 different creation times isolate the lower cut’s drawing order", () => twins(false, false));
it("11 G21 Undo leaves the later stroke’s pieces above the crossing", () => twins(false, true));

async function keepTwin(distinct: boolean) {
	const p = blue("P"), q = blue("Q", distinct ? 3 : 1);
	const f = await note([p, q]);
	f.lock();
	ink.takeLive(path, ["P"]);
	ink.save(path);
	const peer = halves(q, 140);
	f.peer(peer);
	await f.clear();
	const wanted = samples(peer);
	expect((await f.copies()).map(samples)).toEqual([wanted, wanted, wanted]);
}
it("11 G21 erasing one of two identical strokes keeps the other stroke’s halves", () => keepTwin(false));
it("11 G21 erasing one stroke keeps the later stroke’s halves", () => keepTwin(true));

it("11 G21 opening the other copy first leaves the upper halves and no lower stroke to cut", async () => {
	const p = blue("P"), r = crossing("R"), q = blue("Q");
	const f = await note([p, r, q]);
	const remote = [r, ...halves(q, 140)];
	f.peer(remote);
	await ink.reloadExternal(path);
	expect(ink.takeLive(path, ["P"])).toEqual([]);
	const wanted = samples(remote);
	expect((await f.copies()).map(samples)).toEqual([wanted, wanted, wanted]);
});

function peerGroup(members: string[]) {
	return packed({ v: 3, id: "kept", target: { kind: "image", image: "" },
		ref: { x: 35, y: 7 }, strokeIds: members, shown: { dx: -3, dy: 12 } });
}

for (const identical of [true, false]) {
	it("11 G21 Undo and Redo keep both attached halves of the " + (identical ? "identical" : "later") + " stroke", async () => {
		const p = blue("u4"), q = blue("h9", identical ? 1 : 7), r = crossing("x");
		const f = await note([p, r, q]);
		f.lock();
		const { parts, op } = f.split(p.id);
		const remote = halves(q, 140).map((piece, i) => ({ ...piece, id: ["x7", "3b"][i]! }));
		const groups = [peerGroup(ids(remote))];
		f.peer([r, ...remote], groups);
		await f.clear();
		await f.verify([...parts, r, ...remote], groups);
		expect(f.o.applyInkOp(invertInkOp(op))).toBe(true);
		await f.verify([p, r, ...remote], groups);
		expect(f.o.applyInkOp(op)).toBe(true);
		await f.verify([...parts, r, ...remote], groups);
	});
}

it("11 G21 one changed parent replaces its own remote pieces just once", async () => {
	const p = blue("P"), r = crossing("R");
	const f = await note([p, r]);
	f.lock();
	const { parts } = f.split(p.id);
	f.peer([...halves(p, 140).map((s, i) => ({ ...s, id: "peer" + i })), r]);
	await f.clear();
	await f.verify([...parts, r], []);
});

it("10 G17 a second cut stays between the surviving neighbours", async () => {
	const a = blue("A", 7), s = blue("s"), b = crossing("B");
	const f = await note([a, s, b]);
	f.lock();
	const { parts } = f.split(s.id);
	const next = f.split(parts[1]!.id, 140);
	f.peer([a, b]);
	await f.clear();
	await f.verify([a, parts[0]!, ...next.parts, b], []);
});

it("10 G17 new ink in the gap survives beside both halves and can still be erased", async () => {
	const a = blue("A", 7), s = blue("s"), b = crossing("B"), t = blue("T", 8);
	const f = await note([a, s, b]);
	f.lock();
	const { parts } = f.split(s.id);
	const group = peerGroup(["T"]);
	const order = structuredClone([a, t, ...parts, b]);
	const links = structuredClone([group]);
	expect(ids(order)).toEqual(["A", "T", "s1", "s2", "B"]);
	const atCrossing = (strokes: readonly InkStroke[]) => strokes
		.filter(st => st.points.some(pt => pt.x === 140 && pt.y === 40))
		.map(st => [st.id, st.color]);
	const expected = [["A", "#1122bb"], ["T", "#1122bb"], ["s2", "#1122bb"], ["B", "#bb1122"]];
	expect(atCrossing(order)).toEqual(expected);
	f.peer([a, t, b], [group]);
	for (let pass = 0; pass < 2; pass++) {
		if (pass) f.lock();
		await f.clear();
		for (const list of await f.copies()) {
			expect.soft(ids(list)).toEqual(["A", "T", "s1", "s2", "B"]);
			expect.soft(atCrossing(list)).toEqual(expected);
		}
		await f.verify(order, links);
	}
	const [removed] = ink.takeLive(path, ["s2"]);
	expect(removed?.stroke).toEqual(order[3]);
	ink.save(path);
	await f.verify(order.filter(st => st.id !== "s2"), links);
});

it("10 G17 without a lower neighbour new peer ink stays before both pieces", async () => {
	const s = blue("s"), b = crossing("B"), t = blue("T", 8);
	const f = await note([s, b]);
	f.lock();
	const { parts } = f.split(s.id);
	const group = peerGroup(["T"]);
	const order = structuredClone([t, ...parts, b]);
	const links = structuredClone([group]);
	expect(ids(order)).toEqual(["T", "s1", "s2", "B"]);
	f.peer([t, b], [group]);
	await f.clear();
	await f.verify(order, links);
});

it("10 G17 both split runs follow the peer ink once and stay below the crossing", async () => {
	const a = blue("A", 7), s = blue("s"), r = blue("r", 5), b = crossing("B");
	const t = blue("T", 8), u = blue("U", 9);
	const f = await note([a, s, r, b]);
	f.lock();
	const first = f.split(s.id);
	const second = f.split(r.id, 100);
	const group = peerGroup(["T", "U"]);
	const order = structuredClone([a, t, u, ...first.parts, ...second.parts, b]);
	const links = structuredClone([group]);
	expect(ids(order)).toEqual(["A", "T", "U", "s1", "s2", "r1", "r2", "B"]);
	f.peer([a, t, u, b], [group]);
	await f.clear();
	await f.verify(order, links);
	f.lock();
	await f.clear();
	await f.verify(order, links);
});

it("10 G17 without an upper neighbour the split stays after the peer’s new ink", async () => {
	const a = blue("A", 7), s = blue("s"), b = crossing("B"), t = blue("T", 8);
	const f = await note([a, s, b]);
	f.lock();
	const { parts } = f.split(s.id);
	const group = peerGroup(["T"]);
	const order = structuredClone([a, t, ...parts]);
	const links = structuredClone([group]);
	f.peer([a, t], [group]);
	await f.clear();
	await f.verify(order, links);
});

for (const variant of ["upper cut", "lower cut", "both neighbours cut", "higher survivor", "new peer ink"]) {
	it("10 G17 two local cuts keep the crossing order with " + variant, async () => {
		const s = blue("s"), b = crossing("B");
		const lower = variant === "lower cut";
		const before = variant === "both neighbours cut" ? [blue("A", 5)] : [];
		const after = variant === "higher survivor" ? [blue("C", 7)] : [];
		const peer = variant === "new peer ink" ? [blue("T", 8)] : [];
		const f = await note([...before, ...(lower ? [b, s] : [s, b]), ...after]);
		f.lock();
		const left = before.length ? f.split("A").parts : [];
		const blueParts = f.split("s").parts;
		const redParts = f.split("B").parts;
		const order = structuredClone([...left, ...peer,
			...(lower ? [...redParts, ...blueParts] : [...blueParts, ...redParts]), ...after]);
		const wanted = [...ids(left), ...ids(peer),
			...(lower ? ["B1", "B2", "s1", "s2"] : ["s1", "s2", "B1", "B2"]), ...ids(after)];
		const links = peer.length ? [peerGroup(["T"])] : [];
		f.peer([...before, ...peer, b, ...after], structuredClone(links));
		for (let pass = 0; pass < 2; pass++) {
			if (pass) f.lock();
			await f.clear();
			for (const list of await f.copies()) {
				expect.soft(ids(list)).toEqual(wanted);
				const crossed = list.filter(st => (st.id === "B2" || st.id === "s2") &&
					st.points.some(pt => pt.x === 140 && pt.y === 40));
				expect.soft(crossed.map(st => st.color)).toEqual(lower ? ["#bb1122", "#1122bb"] : ["#1122bb", "#bb1122"]);
			}
			await f.verify(order, links);
		}
	});
}

it("11 G21 a landed cut cannot make a second identical stroke prove the local halves were erased", async () => {
	const p = blue("u"), r = crossing("x"), q = blue("v");
	const f = await note([p, r, q]);
	const { parts } = f.split(p.id);
	expect(ids(f.file())).toEqual(["u1", "u2", "x", "v"]);
	f.lock();
	const remote = halves(q, 140);
	f.peer([r, ...remote]);
	await f.clear();
	await f.verify([...parts, r, ...remote], []);
});

for (const undo of [false, true]) {
	it("11 G21 an identical twin’s recut pieces survive " + (undo ? "Undo of the saved cut" : "beside the saved cut"), async () => {
		const p = blue("p"), q = blue("q"), r = crossing("r");
		const f = await note([p, r, q]);
		const { parts, op } = f.split(p.id);
		expect(ids(f.file())).toEqual(["p1", "p2", "r", "q"]);
		f.lock();
		if (undo) expect(f.o.applyInkOp(invertInkOp(op))).toBe(true);

		const [left, right] = halves(q, 60);
		const peer = [left!, ...halves(right!, 140)];
		const groups = [peerGroup(ids(peer))];
		f.peer(undo ? [p, r, ...peer] : [r, ...peer], groups);
		const expected = [...(undo ? [p] : parts), r, ...peer];
		await f.clear();
		await f.verify(expected, groups);
		f.lock();
		await f.clear();
		await f.verify(expected, groups);

		ink.byPath.delete(path);
		const a = blue("A"), b = crossing("B");
		const single = await note([a, b]);
		const saved = single.split(a.id);
		expect(ids(single.file())).toEqual(["A1", "A2", "B"]);
		single.lock();
		if (undo) expect(single.o.applyInkOp(invertInkOp(saved.op))).toBe(true);
		const pieces = halves(undo ? a : saved.parts[1]!, 140).map((s, i) => ({ ...s, id: "peer" + i }));
		const links = [peerGroup(undo ? ["B"] : ids(pieces))];
		const file = undo ? [...pieces, b] : [saved.parts[0]!, ...pieces, b];
		single.peer(file, links);
		await single.clear();
		await single.verify(undo ? [a, b] : file, links);
		single.lock();
		await single.clear();
		await single.verify(undo ? [a, b] : file, links);
	});
}

it.each(["first save", "later save"])("a split keeps its verified slot after peer erasure on the %s", async phase => {
	const d = new ListingAdapter();
	d.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: d } });
	const key = "p1", live = ".handwriting/p1.json";
	const a = blue("A", 4), s = blue("s"), b = crossing("B");
	const page = (strokes: InkStroke[]) => serializePage({ ...emptyPage(key), surface: "inline", strokes });
	let id = phase === "first save" ? null : key;
	if (id) d.externalWrite(live, page([a]));
	let held = false;
	ink.attachHost({
		readPageId: () => id,
		claimId: async () => { id = key; return { pageId: key, written: true }; },
		loadSidecar: k => store.load(k),
		scheduleSidecar: (k, data) => store.schedule(k, data),
		scheduleSidecarNow: (k, data) => store.saveNow(k, data),
		watchInlineSave: (data, lifetime) => store.watchInlineSave(data, lifetime),
		sidecarLanded: data => store.hasLanded(data),
		hasQueuedWrite: k => store.hasQueuedWrite(k),
		copySaveHold: () => (held ? { used: false } : null),
		notify: vi.fn(),
	});
	await ink.ensureLoaded(path);
	const rec = ink.record(path);
	await rec.loadInFlight;
	if (!id) {
		ink.commit(path, a);
		await ink.settle();
	}
	ink.commit(path, s);
	ink.commit(path, b);
	await ink.settle();
	await store.flushPage(key);
	expect(rec.basePage?.strokes.map(x => x.id) ?? null).toEqual(phase === "first save" ? null : ["A"]);
	expect(lastVerifiedText(rec, ink.host!)).toBe(d.files.get(live));
	expect(parsePage(d.files.get(live)!, key).data.strokes).toEqual([a, s, b]);
	held = true;
	const [taken] = ink.takeLive(path, ["s"]);
	const parts = halves(taken!.stroke, 60);
	ink.reinsertLive(path, [{ index: taken!.index, pieces: parts, parent: "s" }]);
	ink.save(path);
	const wanted = [a, ...parts, b];
	expect(ink.strokes(path)).toEqual(wanted);
	d.externalWrite(live, page([a, b]));
	held = false;
	ink.markDuplicateLocked(path, "copy.md");
	ink.clearDuplicateLock(path);
	await ink.settle();
	await store.flushPage(key);
	const cold = await new PageStore({ vault: { adapter: d } }).load(key);
	for (const list of [ink.strokes(path), parsePage(d.files.get(live)!, key).data.strokes, cold!.data.strokes]) {
		expect.soft(ids(list)).toEqual(ids(wanted));
		expect.soft(samples(list)).toEqual(samples(wanted));
	}
});

function crossingColors(list: readonly InkStroke[]) {
	return list.filter(s => s.points.some(p => p.x === 140 && p.y === 40)).map(s => [s.id, s.color]);
}

it("a third cut leaves its gap after two landed splits", async () => {
	const f = await note([blue("A")]);
	const rec = ink.record(path);
	const first = f.split("A", 60);
	await ink.settle();
	await f.verify(first.parts, []);
	const next = f.split("A2", 100);
	await ink.settle();
	await f.verify([first.parts[0]!, ...next.parts], []);
	expect(ink.record(path)).toBe(rec);
	expect(lastVerifiedText(rec, ink.host!)).toBeUndefined();
	f.lock();
	const peer = halves(next.parts[1]!, 140).map((s, i) => ({ ...s, id: i ? "K" : "J" }));
	const wanted = structuredClone([first.parts[0]!, next.parts[0]!, ...peer]);
	expect(ids(wanted)).toEqual(["A1", "A21", "J", "K"]);
	const groups = [peerGroup(["J", "K"])];
	f.peer(wanted, groups);
	for (let i = 0; i < 2; i++) {
		if (i) f.lock();
		await f.clear();
		for (const list of await f.copies()) expect.soft(crossingColors(list)).toEqual([]);
		await f.verify(wanted, groups);
	}
});

it("a third cut leaves its gap after two verified saves", async () => {
	const d = new ListingAdapter();
	d.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: d } });
	const key = "p1", live = ".handwriting/p1.json";
	const page = (strokes: InkStroke[]) => serializePage({ ...emptyPage(key), surface: "inline", strokes });
	d.externalWrite(live, page([blue("A")]));
	ink.attachHost({
		readPageId: () => key,
		claimId: async () => ({ pageId: key, written: true }),
		loadSidecar: k => store.load(k),
		scheduleSidecar: (k, data) => store.schedule(k, data),
		scheduleSidecarNow: (k, data) => store.saveNow(k, data),
		watchInlineSave: (data, lifetime) => store.watchInlineSave(data, lifetime),
		sidecarLanded: data => store.hasLanded(data),
		hasQueuedWrite: k => store.hasQueuedWrite(k),
		notify: vi.fn(),
	});
	await ink.ensureLoaded(path);
	const rec = ink.record(path);
	await rec.loadInFlight;
	const file = () => parsePage(d.files.get(live)!, key).data.strokes;
	for (const [parent, x, expected] of [["A", 60, ["A1", "A2"]], ["A2", 100, ["A1", "A21", "A22"]]] as const) {
		const [taken] = ink.takeLive(path, [parent]);
		const parts = halves(taken!.stroke, x);
		ink.reinsertLive(path, [{ index: taken!.index, pieces: parts, parent }]);
		expect(parts.map(p => cutSource(rec, p.id))).toEqual([parent, parent]);
		ink.save(path);
		await ink.settle();
		await store.flushPage(key);
		expect(ink.record(path)).toBe(rec);
		expect(ids(file())).toEqual(expected);
		expect(ink.strokes(path)).toEqual(file());
		expect(lastVerifiedText(rec, ink.host!)).toBe(d.files.get(live));
	}
	ink.markDuplicateLocked(path, "copy.md");
	const [a, b, c] = file();
	const peer = halves(c!, 140).map((s, i) => ({ ...s, id: i ? "K" : "J" }));
	const wanted = [a!, b!, ...peer];
	expect(ids(wanted)).toEqual(["A1", "A21", "J", "K"]);
	d.externalWrite(live, page(wanted));
	for (let i = 0; i < 2; i++) {
		if (i) ink.markDuplicateLocked(path, "copy.md");
		ink.clearDuplicateLock(path);
		await ink.settle();
		await store.flushPage(key);
		const cold = await new PageStore({ vault: { adapter: d } }).load(key);
		for (const list of [ink.strokes(path), file(), cold!.data.strokes]) {
			expect.soft(crossingColors(list)).toEqual([]);
			expect.soft(list).toEqual(wanted);
		}
	}
});

for (const control of ["twin", "missing link", "unsaved edit", "Undo"]) {
	it("a third cut cannot discard a " + control, async () => {
		const a = blue("A"), twin = blue("T");
		const f = await note(control === "twin" ? [a, twin] : [a]);
		const first = f.split("A");
		await ink.settle();
		const second = halves(first.parts[1]!, 100);
		let undo: InkOp | undefined;
		if (control === "missing link") {
			const [taken] = ink.takeLive(path, ["A2"]);
			ink.reinsertLive(path, [{ index: taken!.index, pieces: second }]);
			ink.save(path);
		} else undo = invertInkOp(f.split("A2", 100).op);
		await ink.settle();
		expect(ids(f.file()).slice(0, 3)).toEqual(["A1", "A21", "A22"]);
		f.lock();
		if (control === "Undo") expect(f.o.applyInkOp(undo!)).toBe(true);
		if (control === "unsaved edit") {
			const [taken] = ink.takeLive(path, ["A22"]);
			ink.reinsertLive(path, [{ index: taken!.index, pieces: [{ ...taken!.stroke, color: "#008844" }] }]);
			ink.save(path);
		}
		const peer = halves(second[1]!, 140).map((s, i) => ({ ...s, id: i ? "K" : "J" }));
		const protectedStroke = structuredClone(f.live().find(s => s.id === (control === "Undo" ? "A2" : "A22"))!);
		expect(protectedStroke).toBeDefined();
		f.peer([first.parts[0]!, ...(control === "Undo" ? [] : [second[0]!]), ...peer]);
		await f.clear();
		for (const list of await f.copies()) {
			expect(list.filter(s => s.id === protectedStroke.id)).toEqual([protectedStroke]);
			expect(list.filter(s => s.id === "A1")).toEqual([first.parts[0]]);
			if (control === "twin" || control === "missing link") {
				expect(list.filter(s => s.id === "J" || s.id === "K")).toEqual(peer);
			}
		}
	});
}

for (const variant of ["crossing", "peer prefix", "reverse", "twin", "partial", "time", "pressure", "end", "metadata", "paste", "duplicate run"]) {
	it("a peer-only cut retains drawing order with " + variant, async () => {
		const s = blue("s"), b = crossing("B"), t = blue("T", 5);
		const twin = variant === "twin" ? [crossing("C")] : [];
		const reverse = variant === "reverse";
		const f = await note([...(reverse ? [b, s] : [s, b]), ...twin]);
		f.lock();
		const { parts } = f.split("s");
		const peer = halves(b, 60);
		const prefix = variant === "peer prefix" ? [t] : [];
		if (variant === "partial") peer.shift();
		if (variant === "pressure") peer[1]!.points.at(-2)!.pressure = 0.6;
		if (variant === "time") peer[1]!.points.at(-2)!.t++;
		if (variant === "end") peer[0]!.points.at(-1)!.x++;
		if (variant === "metadata") peer[0]!.pressureSensitivity = "off";
		if (variant === "paste") peer.push(crossing("P"));
		if (variant === "duplicate run") peer.push(...halves(crossing("P"), 60));
		const groups = [peerGroup([peer[peer.length - 1]!.id])];
		const before = variant === "crossing" || variant === "peer prefix";
		const ordered = [...prefix, ...(before ? [...parts, ...peer] : [...peer, ...parts])];
		const wanted = parsePage(serializePage({ ...emptyPage("page"), surface: "inline", strokes: ordered }), "page").data.strokes;
		if (variant === "crossing") expect(ids(wanted)).toEqual(["s1", "s2", "B1", "B2"]);
		if (before) expect(crossingColors(wanted).at(-1)).toEqual(["B2", "#bb1122"]);
		f.peer([...prefix, ...peer], structuredClone(groups));
		for (let i = 0; i < 2; i++) {
			if (i) f.lock();
			await f.clear();
			for (const list of await f.copies()) expect.soft(crossingColors(list)).toEqual(crossingColors(wanted));
			await f.verify(wanted, groups);
		}
	});
}

async function orderDisk(initial: InkStroke[]) {
	const d = new ListingAdapter(), key = "page", live = ".handwriting/page.json";
	d.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: d } });
	const write = (strokes: InkStroke[], attachments: ReturnType<typeof packed>[] = []) =>
		d.externalWrite(live, serializePage({ ...emptyPage(key), surface: "inline", strokes, attachments }));
	write(initial);
	const offered: ReturnType<typeof emptyPage>[] = [];
	let held = false;
	ink.attachHost({
		readPageId: () => key, claimId: async () => ({ pageId: key, written: true }),
		loadSidecar: k => store.load(k),
		scheduleSidecar: (k, data) => { offered.push(data); store.schedule(k, data); },
		scheduleSidecarNow: (k, data) => store.saveNow(k, data),
		watchInlineSave: (data, lifetime) => store.watchInlineSave(data, lifetime),
		sidecarLanded: data => store.hasLanded(data),
		hasQueuedWrite: k => store.hasQueuedWrite(k), notify: vi.fn(),
		copySaveHold: () => (held ? { used: false } : null),
	});
	await ink.ensureLoaded(path);
	await ink.record(path).loadInFlight;
	const saved = () => parsePage(d.files.get(live)!, key).data;
	const flush = async () => { await ink.settle(); await store.flushPage(key); };
	const split = (id: string, x = 60) => {
		const [taken] = ink.takeLive(path, [id]);
		const parts = halves(taken!.stroke, x);
		ink.reinsertLive(path, [{ index: taken!.index, pieces: parts, parent: id }]);
		ink.save(path);
		return { parts };
	};
	const fresh = async () => (await new PageStore({ vault: { adapter: d } }).load(key))!.data;
	return {
		offered, store, split, flush, saved, peer: write, file: () => saved().strokes,
		lock: () => { held = true; },
		clear: async () => {
			held = false;
			ink.markDuplicateLocked(path, "copy.md");
			ink.clearDuplicateLock(path);
			await flush();
		},
		copies: async () => [ink.strokes(path), saved().strokes, (await fresh()).strokes],
		verify: async (expected: InkStroke[], links: ReturnType<typeof packed>[]) => {
			const reopened = await fresh();
			for (const strokes of [ink.strokes(path), saved().strokes, reopened.strokes]) expect.soft(strokes).toEqual(expected);
			for (const groups of [ink.attachments(path), saved().attachments, reopened.attachments]) expect.soft(groups ?? []).toEqual(links);
		},
	};
}

for (const queued of [true, false]) {
	const cases = ["just J", "just K", "pressure", "time", "paste"];
	if (queued) cases.push("both");
	it.each(cases)("third cut evidence with " + (queued ? "coalesced" : "separate") + " saves and %s", async phase => {
		const f = await orderDisk([blue("A")]);
		f.split("A");
		await ink.settle();
		if (!queued) await f.flush();
		expect(ids(f.file())).toEqual(queued ? ["A"] : ["A1", "A2"]);
		f.split("A2", 100);
		await f.flush();
		expect(f.offered.map(p => f.store.hasLanded(p))).toEqual([!queued, true]);
		const [a, b, c] = f.file();
		expect(ids(f.file())).toEqual(["A1", "A21", "A22"]);
		const pair = halves(c!, 140).map((s, i) => ({ ...s, id: i ? "K" : "J" }));
		if (phase === "just J") pair.pop();
		if (phase === "just K") pair.shift();
		if (phase === "pressure") pair[0]!.points[1]!.pressure = 0.7;
		if (phase === "time") pair[1]!.points[1]!.t++;
		if (phase === "paste") pair[0]!.createdAt++;
		const peer = [a!, b!, ...pair], leaf = structuredClone(c!);
		f.lock();
		f.peer(peer);
		const read = f.file();
		await f.clear();
		const versions = await f.copies();
		console.info("THIRD_EVIDENCE", JSON.stringify({ phase, queued, ordered: versions.map(ids), landed: f.offered.slice(0, 2).map(p => f.store.hasLanded(p)) }));
		for (const strokes of versions) {
			expect.soft(strokes.filter(s => s.id === "A22")).toEqual([leaf]);
			expect.soft(strokes.filter(s => s.id !== "A22")).toEqual(read);
		}
	});
}

for (const disk of [false, true]) {
	const variants = ["moved", "direct bounds", "pasted whole"];
	if (disk) variants.push("original crossing");
	it.each(variants)("crossing proof in " + (disk ? "verified store" : "landed host") + " with %s", async phase => {
		const s = blue("s"), b = crossing("B"), l = blue("L", 6);
		const u = { ...crossing("U"), color: "#11bb22", createdAt: 9 };
		const direct = phase === "direct bounds", moved = phase === "moved", pasted = phase === "pasted whole";
		if (moved) b.points[4]!.y = 39;
		const pieces = halves(b, 60);
		const twin = { ...structuredClone(pieces[1]!), id: "T" };
		if (pasted) pieces[1]!.id = "P";
		const held = direct ? [l, s, b, u] : pasted ? [twin, s, b] : [s, b];
		const f = disk ? await orderDisk(held) : await note(held);
		const original = structuredClone(f.file());
		f.lock();
		f.split("s");
		if (moved) { ink.moveStrokes(path, ["s1", "s2"], 0, 20); ink.save(path); }
		const local = structuredClone(ink.strokes(path).filter(st => st.id === "s1" || st.id === "s2"));
		if (moved) {
			expect(original.find(st => st.id === "s")!.points.every(p => p.y === 40)).toBe(true);
			expect(local.every(st => st.points.every(p => p.y === 60))).toBe(true);
			expect(crossingColors(pieces)).toEqual([]);
		}
		const peer = direct ? [...pieces, l, u] : pieces;
		const groups = [peerGroup(ids(pieces))];
		const order = direct ? [...pieces, l, ...local, u] : moved || pasted ? [...pieces, ...local] : [...local, ...pieces];
		const wanted = parsePage(serializePage({ ...emptyPage("page"), surface: "inline", strokes: order }), "page").data.strokes;
		f.peer(peer, structuredClone(groups));
		await f.clear();
		const copies = await f.copies();
		console.info("BOUNDS", JSON.stringify({ disk, phase, original: ids(original), live: copies.map(ids), expected: ids(wanted), colors: copies.map(crossingColors) }));
		for (const strokes of copies) {
			if (direct) expect.soft(crossingColors(strokes).at(-1)).toEqual(["U", "#11bb22"]);
			expect.soft(ids(strokes)).toEqual(ids(wanted));
		}
		await f.verify(wanted, groups);
	});
}

it.each(["changed member", "expired", "changed host", "compacted"])("third cut retains its leaf with %s proof", async phase => {
	const { retireSave } = await import("./InlineInkStoreCommit");
	const f = await orderDisk([blue("A")]);
	const rec = ink.record(path);
	if (phase === "changed member") {
		const reconcile = f.store.reconcileInProcess.bind(f.store);
		vi.spyOn(f.store, "reconcileInProcess").mockImplementationOnce(async (...args) => {
			const page = structuredClone(await reconcile(...args));
			page.strokes.find(st => st.id === "A2")!.points[1]!.pressure = 0.8;
			return page;
		});
	}
	f.split("A");
	await ink.settle();
	if (phase !== "compacted") {
		await f.flush();
		expect(f.store.hasLanded(f.offered[0]!)).toBe(true);
		expect(ids(f.file())).toEqual(["A1", "A2"]);
		expect(f.file()[1]!.points[1]!.pressure).toBe(phase === "changed member" ? 0.8 : 0.5);
		expect(ink.strokes(path)[1]!.points[1]!.pressure).toBe(0.5);
	}
	if (phase === "expired") retireSave(rec);
	f.split("A2", 100);
	if (phase === "compacted") {
		for (let i = 0; i < 65; i++) ink.save(path);
		expect(f.offered.length).toBeGreaterThan(64);
	}
	await f.flush();
	expect(f.store.hasLanded(f.offered[0]!)).toBe(phase !== "compacted");
	expect(f.store.hasLanded(f.offered.at(-1)!)).toBe(true);
	if (phase === "changed host") ink.host = { ...ink.host! };
	const [a, b, c] = f.file();
	expect(ids(f.file())).toEqual(["A1", "A21", "A22"]);
	const peer = halves(c!, 140).map((s, i) => ({ ...s, id: i ? "K" : "J" }));
	f.lock();
	f.peer([a!, b!, ...peer]);
	const read = f.file();
	await f.clear();
	for (const list of await f.copies()) {
		expect.soft(list.filter(s => s.id === "A22")).toEqual([c]);
		expect.soft(list.filter(s => s.id !== "A22")).toEqual(read);
	}
});

for (const disk of [false, true]) {
	it.each(["left", "right", "both", "neither"])("whole peer copy in " + (disk ? "verified store" : "landed host") + " on %s", async side => {
		const a = blue("A");
		const pieces = halves(halves(halves(a, 60)[1]!, 100)[1]!, 140);
		const held = pieces.flatMap((part, i) => side === "both" || side === (i ? "right" : "left")
			? [{ ...structuredClone(part), id: i ? "U" : "T" }] : []);
		const f = disk ? await orderDisk([a, ...held]) : await note([a, ...held]);
		const flush = async () => { if ("flush" in f) await f.flush(); else await ink.settle(); };
		const first = f.split("A", 60);
		await flush();
		await f.verify([...first.parts, ...held], []);
		const second = f.split("A2", 100);
		await flush();
		await f.verify([first.parts[0]!, ...second.parts, ...held], []);
		if ("offered" in f) expect(f.offered.map(p => f.store.hasLanded(p))).toEqual([true, true]);
		const leaf = structuredClone(second.parts[1]!);
		const additions = halves(leaf, 140).map((p, i) => ({ ...p, id: i ? "K" : "J" }));
		for (const twin of held) expect({ ...twin, id: twin.id === "T" ? "J" : "K" }).toEqual(additions[twin.id === "T" ? 0 : 1]);
		const peer = structuredClone([first.parts[0]!, second.parts[0]!, ...additions]);
		const groups = [peerGroup(["J", "K"])];
		f.lock();
		f.peer(peer, groups);
		expect(f.file()).toEqual(peer);
		await f.clear();
		const wanted = [...peer, ...(held.length ? [leaf] : [])];
		const before = structuredClone(await f.copies());
		const pen = crossing("new");
		ink.commit(path, pen);
		await flush();
		const after = await f.copies();
		console.info("WHOLE_COPY", JSON.stringify({ side, disk, held, leaf, peer, before, after }));
		for (const strokes of before) expect.soft(strokes).toEqual(wanted);
		for (const strokes of after) expect.soft(strokes).toEqual([...wanted, pen]);
		await f.verify([...wanted, pen], groups);
	});
}
