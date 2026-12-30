import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history, undo } from "@codemirror/commands";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { ListingAdapter } from "../../test/recover/findHarness";
import { rig as pluginRig } from "../blocks/blockDuplicateMoveRig.test.util";
import { splitStrokeByCircle } from "../ink/Eraser";
import { StrokeIndex } from "../ink/StrokeIndex";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import { PdfInkStore } from "../pdf/PdfInkStore";
import type { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { installLiveReloadPoll } from "../testUtils/LiveReloadTestHarness";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { InlineInkStore, type InlineInkHost } from "./InlineInkStore";
import { cutReadFor, lastVerifiedText } from "./InlineInkStoreCommit";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { shapeOf } from "./LassoTransform";

const FOLDER = ".handwriting";
const fileOf = (id: string): string => `${FOLDER}/${id}.json`;
let serial = 0;
const opened = new Set<string>();

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	for (const path of opened) inlineInk.handleDelete(path);
	opened.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const LINE = 1, TOP = 2, NEW = 3;

function line(id: string, y: number, createdAt: number): InkStroke {
	const points = Array.from({ length: 51 }, (_, i) => ({ x: i * 4, y, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt, points, bbox: computeBBox(points, 4) };
}

function penLine(slant = 0, from = 0.123): InkStroke {
	const points = Array.from({ length: 51 }, (_, i) => {
		const x = i * 4 + from;
		return { x, y: 100 + slant * (x - 100) + 3 * Math.sin(x / 20), pressure: 0.4 + i / 170, t: i * 8 + 0.4, tiltX: 20 + i / 10, tiltY: 5 };
	});
	const bbox = computeBBox(points, 4);
	return { ...line("line", 100, LINE), points, bbox, lineAnchor: { line: 3, top: 80.12345, y: bbox.y, key: 77, width: 700, fontPx: 16, above: 5 } };
}

function twice(strokes: readonly InkStroke[]): string[] {
	const spans = strokes.filter((s) => s.createdAt === LINE).map((s) => {
		const xs = s.points.map((p) => p.x);
		return { from: Math.min(...xs), to: Math.max(...xs) };
	}).sort((a, b) => a.from - b.from);
	return spans.flatMap((a, i) => spans.slice(i + 1).filter((b) => b.from < a.to - 0.05).map((b) => `${a.from} to ${a.to} and ${b.from} to ${b.to}`));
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

function pane(path: string) {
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
	const live = overlay as unknown as { mode: string; erased: { stroke: InkStroke; index: number }[]; erasePieces: Set<string>; indexDirty: boolean };
	const strokes = (): readonly InkStroke[] => inlineInk.strokes(path);
	return {
		strokes,
		draw: (s: InkStroke) => inlineInk.commit(path, s),
		undo: () => void (undo as StateCommand)({ state, dispatch }),
		erase(x: number, y: number, before?: { x: number; y: number }): void {
			live.mode = "erase";
			live.indexDirty = true;
			for (const at of before ? [before, { x, y }] : [{ x, y }]) overlay.eraseAt({ ...at, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 } as never);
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
		},
	};
}

function livePoll(store: PageStore, open: () => string[]) {
	let callback!: () => void;
	let running: Promise<void> = Promise.resolve();
	const errors: unknown[] = [];
	installLiveReloadPoll.call(
		{ store, pdfStore: new PdfInkStore(), pdfInk: new Map(), pdfIds: new Map(), pollStats: { ticks: 0, hidden: 0, spaced: 0, checks: 0 }, registerInterval() {} },
		{ setInterval: (fn: () => void) => ((callback = fn), 1) },
		{ hidden: false },
		(run: Promise<void>) => void (running = run),
		open,
		inlineInk,
		() => {},
		() => {},
		() => null,
		async () => false,
		{ error: (...args: unknown[]) => errors.push(args) },
		(path: string) => () => open().includes(path)
	);
	return async (seconds: number): Promise<void> => {
		for (let i = 0; i < seconds; i++) {
			callback();
			await vi.advanceTimersByTimeAsync(1000);
			await running;
		}
		expect(errors, "premise: the poll ran clean").toEqual([]);
	};
}

async function otherDeviceCutsTheMiddle(id: string, bytes: string, y = 100, from = 40): Promise<{ bytes: string; strokes: InkStroke[] }> {
	const disk = new ListingAdapter();
	disk.dirs.add(FOLDER);
	disk.externalWrite(fileOf(id), bytes);
	const store = new PageStore({ vault: { adapter: disk } } as never);
	const ink = new InlineInkStore();
	ink.attachHost(hostOf(store, { readPageId: () => id, claimId: async () => ({ pageId: id }) }));
	await ink.ensureLoaded("there.md");
	const middle = ink.strokes("there.md").filter((s) => s.createdAt === LINE && s.points[0]!.x > from && s.points.at(-1)!.x < 100);
	expect(middle.length, "premise: one middle piece").toBe(1);
	const [taken] = ink.takeLive("there.md", [middle[0]!.id]);
	let n = 0;
	const pieces = splitStrokeByCircle(taken!.stroke, 70, y, 7, () => `their-${++n}`);
	expect(pieces.length, "premise: the other device cut it in two").toBe(2);
	ink.reinsertLive("there.md", [{ index: taken!.index, pieces, parent: taken!.stroke.id }]);
	ink.save("there.md");
	await vi.advanceTimersByTimeAsync(10_000);
	expect(store.hasQueuedWrite(id), "premise: the other device saved").toBe(false);
	const saved = disk.files.get(fileOf(id))!;
	const strokes = parsePage(saved, id).data.strokes;
	expect(strokes.map((s) => s.id), "premise: with both pieces").toEqual(expect.arrayContaining(["their-1", "their-2"]));
	expect(twice(strokes), "premise: its own file draws the line once").toEqual([]);
	return { bytes: saved, strokes };
}

async function noteHere(inFile: InkStroke[]) {
	const path = `twice-${++serial}.md`;
	const id = `twice-id-${serial}`;
	const file = fileOf(id);
	const disk = new ListingAdapter();
	disk.dirs.add(FOLDER);
	disk.externalWrite(file, serializePage({ ...emptyPage(id), surface: "inline", strokes: inFile }));
	const store = new PageStore({ vault: { adapter: disk } } as never);
	const host = hostOf(store, { readPageId: (p) => (p === path ? id : null), claimId: async () => ({ pageId: id }) });
	inlineInk.attachHost(host);
	const locks = vi.spyOn(inlineInk, "markDuplicateLocked");
	await inlineInk.ensureLoaded(path);
	const here = pane(path);
	let shown = [path];
	const poll = livePoll(store, () => shown);
	const saved = (): InkStroke[] => parsePage(disk.files.get(file)!, id).data.strokes;
	const land = async (): Promise<void> => {
		await vi.advanceTimersByTimeAsync(10_000);
		expect(store.hasQueuedWrite(id), "premise: no save waits").toBe(false);
		expect(saved().map((s) => s.id), "premise: the file holds the note's ink").toEqual(here.strokes().map((s) => s.id));
	};
	return {
		...here, path, id, disk, store, poll, saved, land,
		bytes: () => disk.files.get(file)!,
		arrive: (bytes: string) => disk.externalWrite(file, bytes),
		close: () => void (shown = []),
		open: async (): Promise<void> => {
			shown = [path];
			await inlineInk.ensureLoaded(path, true);
		},
		onDisk: () => new Set([...disk.files.values()].flatMap((text) => parsePage(text, id).data.strokes.map((s) => s.id))),
		lockLifts: async (bytes: string): Promise<void> => {
			inlineInk.markDuplicateLocked(path, "copy.md");
			disk.externalWrite(file, bytes);
			inlineInk.clearDuplicateLock(path);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(inlineInk.isDuplicateLocked(path), "premise: the lock is gone").toBe(false);
			locks.mockClear();
		},
		once(when: string): void {
			expect(locks, `${when}: premise: no lock`).not.toHaveBeenCalled();
			expect(twice(here.strokes()), `${when}: drawn twice on the screen`).toEqual([]);
			expect(twice(saved()), `${when}: drawn twice in the file`).toEqual([]);
		},
	};
}

async function cutTwiceHere(y: number, topFirst = false, ink = line("line", 100, LINE), drawnHere = false, y2 = y) {
	const d = await noteHere(drawnHere ? [] : [ink]);
	if (drawnHere) {
		d.draw(ink);
		await d.land();
	}
	d.erase(100, y);
	await d.land();
	if (topFirst) {
		d.draw(line("top", 101, TOP));
		await d.land();
	}
	d.erase(40, y2);
	await d.land();
	expect(d.strokes().filter((s) => s.createdAt === LINE).length, "premise: the line is in three pieces").toBe(3);
	expect(d.strokes().filter((s) => s.createdAt === TOP).length, "premise: the ring cut the line on top too").toBe(topFirst ? 2 : 0);
	return d;
}

const rings = [["centred on the line", 100], ["half a pixel off it", 100.5]] as const;

describe.each(rings)("the other device's cut of the middle piece arrives by plain sync, rings %s", (_, y) => {
	it("nothing unsaved here: its two pieces are shown, once, and Undo draws nothing twice", async () => {
		const d = await cutTwiceHere(y);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		d.arrive(theirs.bytes);
		await d.poll(10);
		expect(d.strokes().map((s) => s.id), "the other device's ink is shown").toEqual(theirs.strokes.map((s) => s.id));
		d.once("after the sync");
		for (const step of ["the first Undo", "the second Undo"]) {
			d.undo();
			await d.poll(10);
			d.once(step);
		}
	});

	it.each([["", false], [", the second ring took an uncut line first", true]] as const)("a stroke not saved here yet%s: the line stands once and every stroke is on the disk", async (_name, topFirst) => {
		const d = await cutTwiceHere(y, topFirst);
		const mine = d.strokes().map((s) => s.id);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		d.draw(line("new", 500, NEW));
		expect(d.store.hasQueuedWrite(d.id), "premise: the stroke waits for its save").toBe(true);
		d.arrive(theirs.bytes);
		await d.poll(10);
		expect(d.store.hasQueuedWrite(d.id), "premise: the save is over").toBe(false);
		d.once("after the save");
		expect(d.strokes().map((s) => s.id), "the new stroke is shown").toContain("new");
		for (const id of [...mine, "new", "their-1", "their-2"]) expect(d.onDisk(), "gone from the disk").toContain(id);
		for (const step of ["the first Undo", "the second Undo"]) {
			d.undo();
			await d.poll(10);
			d.once(step);
		}
	});

	it("nothing unsaved here, the second ring took an uncut line first: its two pieces are shown, once", async () => {
		const d = await cutTwiceHere(y, true);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		d.arrive(theirs.bytes);
		await d.poll(10);
		expect(d.strokes().map((s) => s.id), "the other device's ink is shown").toEqual(theirs.strokes.map((s) => s.id));
		d.once("after the sync");
	});

	it("the note closed, the file synced, the note opened: its two pieces are shown, once", async () => {
		const d = await cutTwiceHere(y);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		d.close();
		d.arrive(theirs.bytes);
		await d.poll(10);
		await d.open();
		await d.poll(10);
		expect(d.strokes().map((s) => s.id), "the other device's ink is shown").toEqual(theirs.strokes.map((s) => s.id));
		d.once("after the open");
	});

	it("the note closed, the file synced, the note opened and written in at once: the line stands once and every stroke is on the disk", async () => {
		const d = await cutTwiceHere(y);
		const mine = d.strokes().map((s) => s.id);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		d.close();
		d.arrive(theirs.bytes);
		const opening = d.open();
		d.draw(line("new", 500, NEW));
		await opening;
		await d.poll(10);
		d.once("after the save");
		expect(d.strokes().map((s) => s.id), "the new stroke is shown").toContain("new");
		for (const id of [...mine, "new", "their-1", "their-2"]) expect(d.onDisk(), "gone from the disk").toContain(id);
	});

	it("the file synced while the app was closed: its two pieces are shown, once", async () => {
		const d = await cutTwiceHere(y);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		d.arrive(theirs.bytes);
		inlineInk.handleDelete(d.path);
		const store = new PageStore({ vault: { adapter: d.disk } } as never);
		inlineInk.attachHost(hostOf(store, { readPageId: () => d.id, claimId: async () => ({ pageId: d.id }) }));
		await inlineInk.ensureLoaded(d.path);
		expect(d.strokes().map((s) => s.id), "the other device's ink is shown").toEqual(theirs.strokes.map((s) => s.id));
		d.once("after the start");
	});
});

describe("plain sync, and a change here is not saved, or not known there, when the other device's file comes", () => {
	const stands = (d: Awaited<ReturnType<typeof noteHere>>, when: string): void => {
		d.once(when);
		for (const x of [10, 20, 60, 80, 120, 180]) expect(d.strokes().filter((s) => s.createdAt === LINE && s.points[0]!.x < x && s.points.at(-1)!.x > x).length, `${when}: ink at ${x}`).toBe(1);
	};
	const middle = (d: { strokes: () => readonly InkStroke[] }): InkStroke => d.strokes().filter((s) => s.createdAt === LINE && s.points[0]!.x > 40 && s.points.at(-1)!.x < 100)[0]!;
	const reshaped = (path: string, s: InkStroke): (() => void) => {
		const before = shapeOf(s), points = s.points.map((p) => ({ ...p, y: p.y * 1.5 }));
		inlineInk.rewriteStrokes(path, [{ id: s.id, shape: { ...before, width: 3, points, bbox: computeBBox(points, 4) } }]);
		return () => inlineInk.rewriteStrokes(path, [{ id: s.id, shape: before }]);
	};
	it.each<[string, (path: string, s: InkStroke) => () => void]>([
		["moved", (path, s) => { inlineInk.moveStrokes(path, [s.id], 0, 40); return () => void inlineInk.moveStrokes(path, [s.id], 0, -40); }],
		["given another colour", (path, s) => { inlineInk.recolourStrokes(path, [s.id], ["#ff0000"]); return () => inlineInk.recolourStrokes(path, [s.id], ["#000000"]); }],
		["resized", reshaped],
	])("the middle piece %s here, not saved when the other device's cut of it comes, and that undone: the line stands once", async (_, step) => {
		const d = await cutTwiceHere(100), mine = d.strokes().map((s) => s.id), theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		const back = step(d.path, middle(d));
		inlineInk.save(d.path);
		expect(d.store.hasQueuedWrite(d.id), "premise: the change waits for its save").toBe(true);
		d.arrive(theirs.bytes);
		await d.poll(10);
		expect(d.store.hasQueuedWrite(d.id), "premise: the save is over").toBe(false);
		stands(d, "after the save");
		for (const id of [...mine, "their-1", "their-2"]) expect(d.onDisk(), "gone from the disk").toContain(id);
		back();
		inlineInk.save(d.path);
		await d.poll(10);
		stands(d, "after it was undone");
	});

	it("the middle piece cut here, not saved when the other device's cut of it comes, and that undone: the line stands once", async () => {
		const d = await cutTwiceHere(100), theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes()), text = d.bytes();
		d.erase(70, 100);
		expect(d.bytes(), "premise: not saved").toBe(text);
		d.arrive(theirs.bytes);
		await d.poll(10);
		d.once("after the save");
		for (const step of ["the first Undo", "the second Undo", "the third Undo"]) {
			d.undo();
			await d.poll(10);
			d.once(step);
		}
	});

	it.each([["saved", true], ["not saved", false]])("both devices cut the longer piece before they meet, ours %s: the line stands once, and after Undo too", async (_, saved) => {
		const d = await noteHere([line("line", 100, LINE)]);
		d.erase(100, 100);
		await d.land();
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes(), 100, -1), text = d.bytes();
		d.erase(40, 100);
		if (saved) await d.land();
		expect(d.bytes() === text, "premise").toBe(!saved);
		d.arrive(theirs.bytes);
		await d.poll(10);
		d.once("after the sync");
		for (const step of ["the first Undo", "the second Undo"]) {
			d.undo();
			await d.poll(10);
			d.once(step);
		}
	});
});

describe("the other copy of a locked note cuts the middle piece, and the lock lifts", () => {
	it.each([
		["a flat line, rings centred on it", 100, line("line", 100, LINE), false],
		["a flat line, rings half a pixel off it", 100.5, line("line", 100, LINE), false],
		["a pen's line in the file when the note was opened", 100, penLine(), false],
		["a pen's line drawn since the note was opened", 100, penLine(), true],
	] as const)("%s: the other copy's two pieces are shown, once, and Undo draws nothing twice", async (_, y, ink, drawnHere) => {
		const d = await cutTwiceHere(y, false, ink, drawnHere);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		await d.lockLifts(theirs.bytes);
		expect.soft(d.strokes().map((s) => s.id), "the other copy's ink is shown").toEqual(theirs.strokes.map((s) => s.id));
		d.once("after the lock");
		for (const step of ["the first Undo", "the second Undo"]) {
			d.undo();
			await d.land();
			d.once(step);
		}
	});

	it("a pen's line at 48 slants and places: none is drawn twice", async () => {
		const wrong: string[] = [];
		for (const slant of [-3, -1.7, -1, -0.45, 0.3, 0.8, 1.2, 2.4]) {
			for (const from of [0, 0.123, 0.777, 1.31, 2.006, 3.4]) {
				const d = await cutTwiceHere(100, false, penLine(slant, from), true, 100 - 60 * slant);
				const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes(), 100 - 30 * slant);
				await d.lockLifts(theirs.bytes);
				if (twice(d.strokes()).length > 0 || twice(d.saved()).length > 0) wrong.push(`${slant} from ${from}`);
				else expect(d.strokes().map((s) => s.id), "the other copy's ink is shown").toEqual(theirs.strokes.map((s) => s.id));
			}
		}
		expect(wrong, "drawn twice").toEqual([]);
	});

	it("the second ring took an uncut line first: the other copy's two pieces are shown, once", async () => {
		const d = await cutTwiceHere(100, true);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		await d.lockLifts(theirs.bytes);
		d.once("after the lock");
	});

	it("the second erase took an uncut line at an earlier sample: the other copy's two pieces are shown, once", async () => {
		const d = await noteHere([penLine(), line("low", 300, TOP)]);
		d.erase(100, 100);
		await d.land();
		d.erase(40, 100, { x: 40, y: 300 });
		await d.land();
		expect(d.strokes().filter((s) => s.createdAt === TOP).length, "premise: the erase cut the uncut line").toBe(2);
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		await d.lockLifts(theirs.bytes);
		d.once("after the lock");
	});
});

describe.each([["", false], [", every stroke on another line of the text since its save", true]])("the piece stays after the lock lifts%s", (_, typed) => {
	const lift = async (d: Awaited<ReturnType<typeof noteHere>>, file: string): Promise<void> => {
		if (typed) for (const s of d.strokes()) s.lineAnchor = { line: 12, top: 288, y: s.bbox.y, key: 82, width: 700, fontPx: 16, above: 9 };
		await d.lockLifts(file);
	};
	async function cutByBoth(ink?: InkStroke) {
		const d = await cutTwiceHere(100.5, false, ink);
		const middle = d.strokes().find((s) => s.points[0]!.x > 40 && s.points.at(-1)!.x < 100)!;
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		return { d, middle: structuredClone(middle), theirs: theirs.strokes };
	}
	const text = (id: string, strokes: InkStroke[]): string => serializePage({ ...emptyPage(id), surface: "inline", strokes });
	const kept = (d: Awaited<ReturnType<typeof noteHere>>, ids: string[]): void => {
		for (const list of [d.strokes(), d.saved()]) for (const id of ids) expect(list.filter((s) => s.id === id).length, `${id} stands`).toBe(1);
	};

	it.each(["their-1", "their-2"])("when only one of its halves stands in the file: %s", async (half) => {
		const { d, middle, theirs } = await cutByBoth();
		await lift(d, text(d.id, theirs.filter((s) => !s.id.startsWith("their-") || s.id === half)));
		kept(d, [middle.id, half]);
	});

	it("when the two halves in the file are pastes", async () => {
		const { d, middle, theirs } = await cutByBoth();
		await lift(d, text(d.id, theirs.map((s) => (s.id.startsWith("their-") ? { ...s, createdAt: 9 } : s))));
		kept(d, [middle.id, "their-1", "their-2"]);
	});

	it("when it was recoloured here and not saved: once, in its new colour", async () => {
		const { d, middle, theirs } = await cutByBoth();
		inlineInk.recolourStrokes(d.path, [middle.id], ["#ff0000"]);
		await lift(d, text(d.id, theirs));
		kept(d, [middle.id]);
		for (const list of [d.strokes(), d.saved()]) expect(list.find((s) => s.id === middle.id)!.color).toBe("#ff0000");
	});

	it.each(["their-1", "their-2"])("when the note holds a copy of a half that stands at another line of the text: %s", async (half) => {
		const { d, middle, theirs } = await cutByBoth(penLine());
		const of = structuredClone(theirs.find((s) => s.id === half)!);
		const copy = { ...of, id: "copy", lineAnchor: { line: 9, top: 300.5, y: of.bbox.y + 7, key: 5, width: 500, fontPx: 20, above: 8 } };
		expect(of.lineAnchor?.line, "premise: the half stands at a line of its own").toBe(3);
		d.draw({ ...copy, points: copy.points.map((p) => ({ ...p, x: p.x + 0.003 })) });
		await d.land();
		await lift(d, text(d.id, [...theirs, copy]));
		kept(d, [middle.id, "copy", "their-1", "their-2"]);
	});

	it("when the note holds a second line just like the first", async () => {
		const twin = { ...line("twin", 100, LINE) };
		const d = await noteHere([line("line", 100, LINE), twin]);
		const cut = async (id: string, x: number): Promise<InkStroke[]> => {
			const [taken] = inlineInk.takeLive(d.path, [id]);
			const pieces = splitStrokeByCircle(taken!.stroke, x, 100.5, 14, () => `mine-${x}-${++serial}`);
			inlineInk.reinsertLive(d.path, [{ index: taken!.index, pieces, parent: id }]);
			inlineInk.save(d.path);
			await d.land();
			return pieces;
		};
		const [left] = await cut("line", 100);
		const middle = (await cut(left!.id, 40))[1]!;
		let n = 0;
		const theirs = d.saved().flatMap((s) => (s.id === middle.id ? splitStrokeByCircle(s, 70, 100, 7, () => `their-${++n}`) : [s]));
		expect(n, "premise: the other copy cut it in two").toBe(2);
		await lift(d, text(d.id, theirs));
		kept(d, [middle.id, "twin", "their-1", "their-2"]);
	});

	it("when the file never held the line whole: it was drawn and cut before its first save", async () => {
		const d = await noteHere([]);
		const writes = vi.spyOn(d.disk, "write");
		d.draw(penLine());
		d.erase(100, 100);
		await d.land();
		expect(writes.mock.calls.filter((c) => c[1].includes('"id":"line"')).length, "premise: no save held the line whole").toBe(0);
		d.erase(40, 100);
		await d.land();
		const middle = d.strokes().find((s) => s.points[0]!.x > 40 && s.points.at(-1)!.x < 100)!.id;
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		await lift(d, theirs.bytes);
		kept(d, [middle, "their-1", "their-2"]);
	});

	it("when the line, drawn since the note was opened, was first cut while a later save was on its way", async () => {
		const d = await noteHere([]);
		d.draw(penLine());
		await d.land();
		d.draw(line("new", 500, NEW));
		expect(d.store.hasQueuedWrite(d.id), "premise: a later save is on its way").toBe(true);
		d.erase(100, 100);
		await d.land();
		d.erase(40, 100);
		await d.land();
		const middle = d.strokes().find((s) => s.createdAt === LINE && s.points[0]!.x > 40 && s.points.at(-1)!.x < 100)!.id;
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		await lift(d, theirs.bytes);
		kept(d, [middle, "their-1", "their-2", "new"]);
	});

	it("when its left piece was cut while a later save was on its way", async () => {
		const d = await noteHere([penLine()]);
		d.erase(100, 100);
		await d.land();
		d.draw(line("new", 500, NEW));
		expect(d.store.hasQueuedWrite(d.id), "premise: a later save is on its way").toBe(true);
		d.erase(40, 100);
		await d.land();
		const middle = d.strokes().find((s) => s.createdAt === LINE && s.points[0]!.x > 40 && s.points.at(-1)!.x < 100)!.id;
		const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
		await lift(d, theirs.bytes);
		kept(d, [middle, "their-1", "their-2", "new"]);
	});
});

it("the read-back proves a piece from its save until a later save is asked, or another file is taken in", async () => {
	const d = await cutTwiceHere(100, false, penLine());
	const proven = (): boolean[] => {
		const read = cutReadFor(inlineInk.record(d.path), inlineInk.host!);
		return d.strokes().filter((s) => s.createdAt === LINE).map(read);
	};
	expect(proven(), "its save landed").toEqual([true, true, true]);
	d.draw(line("new", 500, NEW));
	expect(proven(), "a later save is on its way").toEqual([false, false, false]);
	await d.land();
	expect(proven(), "that save landed too").toEqual([true, true, true]);
	const rec = inlineInk.record(d.path), first = rec.strokes[0]!;
	rec.strokes.push({ ...first, color: "#ff0000" });
	expect(cutReadFor(rec, inlineInk.host!)(first), "another stroke here has its id").toBe(false);
	rec.strokes.pop();
	first.points[1]!.x += 0.01;
	expect(cutReadFor(rec, inlineInk.host!)(first), "it stands a hundredth further here").toBe(false);
	first.points[1]!.x -= 0.01;
	expect(proven(), "as it was").toEqual([true, true, true]);
	d.arrive(serializePage({ ...emptyPage(d.id), surface: "inline", strokes: [...d.saved(), line("late", 600, NEW)] }));
	await d.poll(10);
	expect(d.strokes().map((s) => s.id), "premise: the other device's file was taken in").toContain("late");
	expect(proven(), "another file was taken in").toEqual([false, false, false]);
});

it("a file taken in since the last save here ends what that save's read-back proves, and is the proof from then on", async () => {
	const d = await noteHere([]);
	const readBack = (): string | undefined => lastVerifiedText(inlineInk.record(d.path), inlineInk.host!);
	d.draw(penLine());
	await d.land();
	expect(readBack(), "premise: the save was read back").toBe(d.bytes());
	d.arrive(serializePage({ ...emptyPage(d.id), surface: "inline", strokes: [...d.saved(), line("new", 500, NEW)] }));
	await d.poll(10);
	expect(d.strokes().map((s) => s.id), "premise: the other device's file was taken in").toEqual(["line", "new"]);
	expect(readBack()).toBeUndefined();
	for (const x of [100, 40]) {
		d.erase(x, 100);
		await d.land();
	}
	const theirs = await otherDeviceCutsTheMiddle(d.id, d.bytes());
	await d.lockLifts(theirs.bytes);
	d.once("after the lock");
});

describe.each(rings)("a new note, cut by both devices, is copied in the file list, rings %s", (_, y) => {
	it("the line stands once in the first note", async () => {
		const NOTE = "New.md", COPY = "New 1.md";
		const r = pluginRig([]);
		const disk = r.fake as FakeAdapter;
		const store = r.plugin.store as PageStore;
		r.texts.set(NOTE, "Words\n");
		inlineInk.attachHost(hostOf(store, {
			readPageId: (p) => r.plugin.notePageId(p),
			claimId: (p, proposed, paste) => (paste ? r.plugin.claimNotePageId(p, proposed, undefined, paste) : r.plugin.claimNotePageId(p, proposed)),
			inkTaken: (id) => r.plugin.endCopyWaits(id),
		}));
		const locks = vi.spyOn(inlineInk, "markDuplicateLocked");
		opened.add(COPY);
		await inlineInk.ensureLoaded(NOTE);
		const here = pane(NOTE);
		here.draw(line("line", 100, LINE));
		await vi.advanceTimersByTimeAsync(10_000);
		const id = parseMarkdownPage(r.texts.get(NOTE)!).pageId!;
		expect(id, "premise: the note has its page id").toBeTruthy();
		const saved = (): InkStroke[] => parsePage(disk.files.get(fileOf(id))!, id).data.strokes;
		for (const x of [100, 40]) {
			here.erase(x, y);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(saved().map((s) => s.id), "premise: the file holds the note's ink").toEqual(here.strokes().map((s) => s.id));
		}
		const theirs = await otherDeviceCutsTheMiddle(id, disk.files.get(fileOf(id))!);
		disk.externalWrite(fileOf(id), theirs.bytes);

		r.texts.set(COPY, r.texts.get(NOTE)!);
		r.plugin.checkPageIdentity(COPY);
		await vi.advanceTimersByTimeAsync(20_000);
		const own = parseMarkdownPage(r.texts.get(COPY)!).pageId;
		expect(own, "premise: the copy has an id of its own").toBeTruthy();
		expect(own).not.toBe(id);
		expect(locks, "premise: no lock").not.toHaveBeenCalled();
		await inlineInk.ensureLoaded(NOTE, true);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(here.strokes().map((s) => s.id), "premise: the other device's pieces are shown").toEqual(expect.arrayContaining(["their-1", "their-2"]));
		expect.soft(twice(here.strokes()), "drawn twice on the screen").toEqual([]);
		expect.soft(twice(saved()), "drawn twice in the file").toEqual([]);
	});
});
