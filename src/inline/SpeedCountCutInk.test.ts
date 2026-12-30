import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { ListingAdapter } from "../../test/recover/findHarness";
import { splitStrokeByCircle } from "../ink/Eraser";
import { StrokeIndex } from "../ink/StrokeIndex";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";
import { PageStore } from "../persistence/PageStore";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";

const texts = vi.hoisted(() => [] as number[]);
let looks = 0;
const search = String.prototype.indexOf;
function indexOf(this: string, part: string, from?: number): number {
	if (from === undefined && this.startsWith('{"schemaVersion"') && /^"(strokes":\[|id":".*")$/.test(part)) looks++;
	return search.call(this, part, from);
}
vi.mock("../model/PageData", async (original) => {
	const real = await original<typeof import("../model/PageData")>();
	return {
		...real,
		serializePage: (page: PageData, version?: number): string => {
			const text = real.serializePage(page, version);
			texts.push(text.length);
			return text;
		},
	};
});

const FOLDER = ".handwriting";
let serial = 0;
const opened = new Set<string>();

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	Object.defineProperty(String.prototype, "indexOf", { value: indexOf, configurable: true, writable: true });
});
afterEach(() => {
	Object.defineProperty(String.prototype, "indexOf", { value: search, configurable: true, writable: true });
	for (const path of opened) inlineInk.handleDelete(path);
	opened.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function line(id: string, y: number): InkStroke {
	const points = Array.from({ length: 51 }, (_, i) => ({ x: i * 4, y, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) };
}

async function rig(cut: number, far = 2) {
	const path = `speed-cut-${++serial}.md`;
	const pageId = `speed-cut-id-${serial}`;
	const file = `${FOLDER}/${pageId}.json`;
	opened.add(path);
	const disk = new ListingAdapter();
	disk.dirs.add(FOLDER);
	const page = emptyPage(pageId);
	page.surface = "inline";
	page.strokes = [...Array.from({ length: far }, (_, i) => line(`far-${i}`, 1000 + i * 40)), ...Array.from({ length: cut }, (_, i) => line(`cut-${i}`, 100 + i))];
	disk.externalWrite(file, serializePage(page));
	const store = new PageStore({ vault: { adapter: disk } } as never);
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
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
	});
	await inlineInk.ensureLoaded(path);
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
	const touch = (x: number, y = 100 + cut / 2): void => {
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
	const erase = (x: number, y?: number): void => {
		touch(x, y);
		lift();
	};
	const land = async (): Promise<void> => {
		await vi.advanceTimersByTimeAsync(10_000);
		expect(store.hasQueuedWrite(pageId), "premise: no save waits").toBe(false);
		expect(parsePage(disk.files.get(file)!, pageId).data.strokes.map((s) => s.id), "premise: the file holds the note's ink").toEqual(strokes().map((s) => s.id));
	};
	return {
		overlay,
		strokes,
		pieces: () => strokes().filter((s) => !/^(far-|cut-|top$|new$)/.test(s.id)),
		erase,
		touch,
		lift,
		land,
		saved: () => parsePage(disk.files.get(file)!, pageId).data.strokes,
		liftLock: async (theirs: InkStroke[]): Promise<void> => {
			inlineInk.markDuplicateLocked(path, "copy.md");
			disk.externalWrite(file, serializePage({ ...parsePage(disk.files.get(file)!, pageId).data, strokes: theirs }));
			inlineInk.clearDuplicateLock(path);
			const settled = inlineInk.settle();
			await vi.advanceTimersByTimeAsync(10_000);
			await settled;
		},
		step: (c: StateCommand) => void c({ state, dispatch }),
		draw: (s: InkStroke) => inlineInk.commit(path, s),
		count(run: () => void): { pages: number; looks: number } {
			const from = texts.length, looked = looks;
			run();
			return { pages: texts.length - from, looks: looks - looked };
		},
	};
}

async function cutAndSaved(cut: number, far?: number) {
	const r = await rig(cut, far);
	r.erase(100);
	expect(r.pieces().length, "premise: each line is in two pieces").toBe(2 * cut);
	await r.land();
	return r;
}

describe("ink cut earlier and saved: no change turns the page into text", () => {
	it.each([1, 3, 10])("Undo of a part erase over %i lines: nothing", async (lines) => {
		const r = await cutAndSaved(lines);
		const made = r.count(() => r.step(undo));
		expect(r.pieces().length, "premise: the undo took every piece").toBe(0);
		expect(r.strokes().filter((s) => s.id.startsWith("cut-")).length, "premise: the lines are back").toBe(lines);
		expect(made).toEqual({ pages: 0, looks: 0 });
	});

	it.each([1, 3, 10])("a second part erase over %i pieces: one look for all it cuts", async (pieces) => {
		const r = await cutAndSaved(pieces);
		const before = r.pieces().map((s) => s.id);
		const made = r.count(() => r.erase(40));
		expect(before.filter((id) => !r.strokes().some((s) => s.id === id)).length, "premise: the ring cut one piece of each line").toBe(pieces);
		expect(made).toEqual({ pages: 0, looks: 1 });
	});

	it.each([1, 3, 10])("a recolour of the pieces of %i lines: nothing", async (lines) => {
		const r = await cutAndSaved(lines);
		const ids = r.pieces().map((s) => s.id);
		let done = false;
		const made = r.count(() => void (done = r.overlay.recolourInk(ids, "pen", "#ff0000")));
		expect(done, "premise: the pieces took the colour").toBe(true);
		expect(r.pieces().map((s) => s.color), "premise").toEqual(ids.map(() => "#ff0000"));
		expect(made).toEqual({ pages: 0, looks: 0 });
	});

	it("the number does not grow with the other ink of the note", async () => {
		const big = await cutAndSaved(3, 200);
		expect(big.count(() => big.erase(40))).toEqual({ pages: 0, looks: 1 });
	});

	it("an eraser that goes on over more pieces before it is lifted: one look for the whole sweep, and one more after the next save", async () => {
		const r = await rig(3);
		for (const x of [60, 120]) {
			r.erase(x);
			await r.land();
		}
		const before = r.pieces().length;
		expect(r.count(() => {
			for (const x of [30, 90, 150]) r.touch(x);
			r.lift();
		})).toEqual({ pages: 0, looks: 1 });
		expect(r.pieces().length, "premise: each touch cut one piece of each line").toBe(before + 9);
		await r.land();
		expect(r.count(() => r.erase(182))).toEqual({ pages: 0, looks: 1 });
	});

	it("a ring that takes an uncut line first, drawn since the note was opened: one look for it and the pieces", async () => {
		const r = await cutAndSaved(3);
		r.draw(line("top", 101));
		await r.land();
		const before = r.pieces().map((s) => s.id);
		const made = r.count(() => r.erase(40));
		expect(r.strokes().some((s) => s.id === "top"), "premise: the ring cut the line on top too").toBe(false);
		expect(before.filter((id) => !r.strokes().some((s) => s.id === id)).length, "premise: and one piece of each other line").toBe(3);
		expect(made).toEqual({ pages: 0, looks: 1 });
	});
});

describe("what the look is for", () => {
	async function otherCopyCuts(y: number, topFirst: boolean) {
		const r = await rig(1, 0);
		r.erase(100, y);
		await r.land();
		if (topFirst) {
			r.draw(line("top", 101));
			await r.land();
		}
		r.erase(40, y);
		await r.land();
		expect(r.strokes().some((s) => s.id === "top"), "premise: the ring took the line on top too").toBe(false);
		const middle = r.strokes().filter((s) => s.points[0]!.y === 100 && s.points[0]!.x > 40 && s.points.at(-1)!.x < 100);
		expect(middle.length, "premise: one middle piece").toBe(1);
		const theirs = r.saved().flatMap((s) => {
			let n = 0;
			return s.id === middle[0]!.id ? splitStrokeByCircle(s, 70, 100, 7, () => `their-${++n}`) : [s];
		});
		expect(theirs.filter((s) => s.id.startsWith("their-")).length, "premise: the other copy cut it in two").toBe(2);
		await r.liftLock(theirs);
		return { shown: r.strokes().map((s) => s.id), file: r.saved().map((s) => s.id), theirs: theirs.map((s) => s.id), middle: middle[0]!.id };
	}

	it("guard: rings centred on the line: a piece the other copy cut is shown as its two pieces, once", async () => {
		const { shown, theirs } = await otherCopyCuts(100, false);
		expect(shown).toEqual(theirs);
	});

	it.each([[100, true], [100.5, false]])("premise of the two cells below: rings at %f, a line on top %s: the other copy's two pieces are shown, and the file holds what is shown", async (y, topFirst) => {
		const { shown, file } = await otherCopyCuts(y, topFirst);
		expect(shown.filter((id) => id.startsWith("their-"))).toEqual(["their-1", "their-2"]);
		expect(file).toEqual(shown);
	});

	it("a piece the other copy cut is shown once when the ring took a line on top first", async () => {
		const { shown, middle } = await otherCopyCuts(100, true);
		expect(shown).not.toContain(middle);
	});

	it("a piece the other copy cut is shown once when the rings were not centred on the line", async () => {
		const { shown, middle } = await otherCopyCuts(100.5, false);
		expect(shown).not.toContain(middle);
	});
});

describe("a copy lock lifts, and the other copy's file lacks ink that is saved here", () => {
	async function lookedFor(r: Awaited<ReturnType<typeof rig>>, theirs: InkStroke[]): Promise<number> {
		const from = looks;
		await r.liftLock(theirs);
		return looks - from;
	}

	it.each([3, 30])("%i lines drawn here: nothing is looked for", async (lines) => {
		const r = await rig(0), before = r.saved();
		for (let i = 0; i < lines; i++) r.draw(line(`new-${i}`, 100 + i));
		await r.land();
		expect(await lookedFor(r, before)).toBe(0);
		expect(r.strokes().length, "premise: every line stands").toBe(before.length + lines);
	});

	it.each([["both pieces of each", 0], ["the right piece of each", 100]])("lines cut once here, the file lacks %s: nothing is looked for", async (_, from) => {
		const r = await cutAndSaved(3), pieces = r.pieces().map((s) => s.id);
		const lacks = r.pieces().filter((s) => s.points[0]!.x >= from).map((s) => s.id);
		expect(lacks.length, "premise").toBe(from ? 3 : 6);
		expect(await lookedFor(r, r.saved().filter((s) => !lacks.includes(s.id)))).toBe(0);
		expect(r.pieces().map((s) => s.id).sort(), "premise: every piece stands").toEqual([...pieces].sort());
	});

	it("lines cut twice here, and nothing of them in the file: nothing is looked for", async () => {
		const r = await cutAndSaved(3);
		r.erase(40);
		await r.land();
		const pieces = r.pieces().map((s) => s.id);
		expect(pieces.length, "premise: each line is in three pieces").toBe(9);
		expect(await lookedFor(r, r.saved().filter((s) => !pieces.includes(s.id)))).toBe(0);
		expect(r.pieces().map((s) => s.id).sort(), "premise: every piece stands").toEqual([...pieces].sort());
	});

	it("a line cut twice here and its middle piece cut by the other copy: one look for the piece and the line", async () => {
		const r = await cutAndSaved(1);
		r.erase(40);
		await r.land();
		const middle = r.pieces()[1]!;
		let n = 0;
		const theirs = r.saved().flatMap((s) => (s.id === middle.id ? splitStrokeByCircle(s, 70, 100, 7, () => `their-${++n}`) : [s]));
		expect(n, "premise: the other copy cut it in two").toBe(2);
		expect(await lookedFor(r, theirs)).toBe(1);
		expect(r.strokes().map((s) => s.id), "premise: the other copy's pieces are shown").toEqual(theirs.map((s) => s.id));
	});
});

describe("what costs nothing", () => {
	it("the first part erase, its Undo before the save landed, and a Redo", async () => {
		const r = await rig(3);
		expect(r.count(() => r.erase(100)), "the first cut").toEqual({ pages: 0, looks: 0 });
		expect(r.pieces().length, "premise: each line is in two pieces").toBe(6);
		expect(r.count(() => r.step(undo)), "its Undo, not saved yet").toEqual({ pages: 0, looks: 0 });
		expect(r.pieces().length, "premise: undone").toBe(0);
		await r.land();
		expect(r.count(() => r.step(redo)), "the Redo").toEqual({ pages: 0, looks: 0 });
		expect(r.pieces().length, "premise: cut again").toBe(6);
	});

	it("the first cut of lines that were in the file when the note was opened, after a save", async () => {
		const r = await rig(3);
		r.draw(line("new", 500));
		await r.land();
		expect(r.count(() => r.erase(100))).toEqual({ pages: 0, looks: 0 });
		expect(r.pieces().length, "premise: each line is in two pieces").toBe(6);
	});

	it("a new stroke on a note with ink cut earlier", async () => {
		const r = await cutAndSaved(3);
		expect(r.count(() => r.draw(line("new", 500)))).toEqual({ pages: 0, looks: 0 });
	});
});
