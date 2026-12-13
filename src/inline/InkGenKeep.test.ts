/** New ink (a stroke's `gen`) stays new ink through save and reload, snap, lasso move and resize, erase, paste and their undo and redo. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { handedBefore, landedVersions, unsavedChanges } from "./InlineInkStoreCommit";
import type { StrokeShape } from "./LassoTransform";
import { clearInkClipboard, copyInk, inkClipboardMarker, pasteInk } from "./InkClipboard";
import { keepWordCut } from "./AttachSelection";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, parsePage, serializePage, type PageData, type ParseResult } from "../model/PageData";
import { DWELL_MS, snapStroke } from "../ink/ShapeSnap";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { splitStrokeByCircle } from "../ink/Eraser";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";

// ---- strokes

/** The stroke's gen as it stands, read without leaning on the field's type. */
const genOf = (s: object): unknown => (s as { gen?: unknown }).gen;

/** The same stroke marked as new ink of generation `gen`. */
const marked = (s: InkStroke, gen = 1): InkStroke => ({ ...s, gen } as InkStroke);

/** A deep copy: the stroke as it stands now, kept apart from it. */
const copyOf = (s: InkStroke): InkStroke => ({ ...s, points: s.points.map((p) => ({ ...p })), bbox: { ...s.bbox } });

/** A copy of the stroke as an older build holds it: no gen key. */
function older(s: InkStroke): InkStroke {
	const c = copyOf(s);
	delete (c as { gen?: unknown }).gen;
	return c;
}

/** A five-sample stroke along x from (x, y), 10 apart. */
function line(id: string, x = 0, y = 0): InkStroke {
	const points: InkPoint[] = [0, 1, 2, 3, 4].map((i) => ({ x: x + i * 10, y, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) };
}

const ids = (s: readonly InkStroke[]): string[] => s.map((x) => x.id);
const shown = (s: readonly InkStroke[]): string =>
	JSON.stringify(s.map((x) => ({ id: x.id, color: x.color, width: x.width, gen: genOf(x), points: x.points })));

// ---- the ink file

/** One stroke record as an ink file holds it, before any mark. */
const RECORD = { id: "s1", tool: "pen", color: "#4b7bec", width: 2.2, createdAt: 1, pts: [0, 0, 0.5, 0, 10, 0, 0.5, 8] };

/** An ink file holding these stroke records. */
function fileOf(strokes: Record<string, unknown>[]): string {
	return JSON.stringify({ schemaVersion: 1, pageId: "p1", surface: "inline", strokes, textBoxes: [], images: [] });
}

/** The stroke records of a saved page, in order, as the JSON holds them. */
function savedStrokes(text: string): Record<string, unknown>[] {
	return (JSON.parse(text) as { strokes: Record<string, unknown>[] }).strokes;
}

/** A page holding these strokes, saved at `version`. */
function saved(strokes: InkStroke[], version = 1): string {
	const page = emptyPage("p1");
	page.strokes = strokes;
	return serializePage(page, version);
}

// ---- the note rig

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	vi.restoreAllMocks();
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	keepWordCut(null);
	clearInkClipboard();
	vi.unstubAllGlobals();
});

const inlinePage = (id: string, strokes: InkStroke[]): PageData => {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokes;
	return p;
};

/** A note whose file holds `fileStrokes`, loaded, with one pane on it; saves are kept and land when the cell says so. */
async function rig(fileStrokes: readonly InkStroke[] = []) {
	const path = `gen-keep-${++serial}.md`;
	paths.add(path);
	const pageId = `gen-keep-id-${serial}`;
	let incoming: PageData | null = null;
	const handed: PageData[] = [];
	const landed = new Set<PageData>();
	const host: InlineInkHost = {
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => ({ data: inlinePage(pageId, fileStrokes.map(copyOf)), recovered: false }),
		scheduleSidecar: (_id, page) => void handed.push(page),
		sidecarLanded: (page) => landed.has(page),
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: {
			pageId, data: incoming!, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	};
	inlineInk.attachHost(host);
	await inlineInk.ensureLoaded(path);
	/** One pane on the note: its own editor state and history, an overlay that replays its ink steps. */
	const pane = () => {
		let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(),
			scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, retakeLineAnchors() {} });
		const dispatch = (input: Transaction | TransactionSpec): void => {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
		};
		Object.assign(overlay, { view: { get state() { return state; }, dispatch } });
		return {
			overlay,
			/** Run undo or redo here; how many saves it made. */
			step(c: StateCommand): number {
				const save = vi.spyOn(inlineInk, "save");
				c({ state, dispatch });
				const n = save.mock.calls.length;
				save.mockRestore();
				return n;
			},
			/** A lasso move as the live gesture records it: the store moved first, then one move step. */
			move(id: string, dx: number, dy: number): void {
				inlineInk.moveStrokes(path, [id], dx, dy);
				overlay.dispatchInk({ type: "move", path, strokeIds: [id], dx, dy });
			},
			/** A lasso resize by `k` as the live gesture records it: the store reshaped first, then one transform step. */
			resize(id: string, k: number): void {
				const s = inlineInk.strokes(path).find((x) => x.id === id)!;
				const before: StrokeShape = { points: s.points.map((p) => ({ ...p })), width: s.width, bbox: { ...s.bbox } };
				const points = s.points.map((p) => ({ ...p, x: p.x * k, y: p.y * k }));
				const after: StrokeShape = { points, width: s.width * k, bbox: computeBBox(points, s.width * k * 2) };
				inlineInk.rewriteStrokes(path, [{ id, shape: after }]);
				overlay.dispatchInk({ type: "transform", path, strokeIds: [id], before: [before], after: [after] });
			},
		};
	};
	const one = pane();
	return {
		one,
		path,
		handed,
		strokes: () => inlineInk.strokes(path),
		live: (id: string): InkStroke => inlineInk.strokes(path).find((s) => s.id === id)!,
		/** The pen's lift: the store holds the stroke, then one add step. */
		draw(s: InkStroke): void {
			inlineInk.commit(path, s);
			one.overlay.dispatchInk({ type: "add", path, strokes: [s] });
		},
		/** A partial erase as the live gesture records it: the store changed first, then one replace step. */
		erase(s: InkStroke, pieces: InkStroke[]): void {
			const at = inlineInk.strokes(path).findIndex((x) => x.id === s.id);
			inlineInk.takeLive(path, [s.id]);
			inlineInk.applyAddLive(path, pieces, pieces.map((_, i) => at + i));
			inlineInk.save(path);
			one.overlay.dispatchInk({ type: "replace", path, removed: [s], removedAt: [at], inserted: pieces, insertedAt: pieces.map((_, i) => at + i) });
		},
		/** The other device's page, adopted by the sync poll; `viaFile` reads it back through the file format first. */
		async otherDeviceWrote(strokes: InkStroke[], viaFile = false): Promise<void> {
			const page = inlinePage(pageId, strokes);
			incoming = viaFile ? parsePage(serializePage(page), pageId).data : page;
			expect((await inlineInk.adoptExternal(path, () => true)).outcome).toBe("adopted");
		},
		/** The newest save handed is seen to land, and a save after it takes its changes in. */
		landNewest(): void {
			expect(handed.length, "premise: a save was handed").toBeGreaterThan(0);
			landed.add(handed[handed.length - 1]!);
			inlineInk.save(path);
		},
	};
}
type Rig = Awaited<ReturnType<typeof rig>>;

/** Undo or redo in pane one is spent: the note as it was, no save. */
function spent(r: Rig, c: StateCommand): void {
	const before = shown(r.strokes());
	const saves = r.one.step(c);
	expect(shown(r.strokes()), "the note as it was").toBe(before);
	expect(saves, "nothing written").toBe(0);
}

/** Every copy the note keeps of how stroke `id` stood before a change: unsaved, handed to a save, and put in the file. */
function keptCopies(path: string, id: string): InkStroke[] {
	const rec = inlineInk.record(path);
	const out: InkStroke[] = [];
	const unsaved = unsavedChanges(rec)?.get(id);
	if (unsaved) out.push(unsaved);
	for (const [k, v] of handedBefore(rec)) if (k === id) out.push(v);
	out.push(...landedVersions(rec, id));
	return out;
}

// ---- A. save and reload

describe("new ink survives a save and a reload", () => {
	for (const version of [1, 2]) {
		it(`v${version}: gen 1 loads as 1 and gen 2 as 2, both save back as they were, and older ink saves with no gen`, () => {
			const first = parsePage(fileOf([{ ...RECORD, id: "a", gen: 1 }, { ...RECORD, id: "b", gen: 2 }, { ...RECORD, id: "c" }]), "p1");
			expect(first.damaged).toBeFalsy();
			const read = new Map(first.data.strokes.map((s) => [s.id, genOf(s)]));
			expect(read.get("a"), "gen 1 loads").toBe(1);
			expect(read.get("b"), "gen 2 loads").toBe(2);
			expect(first.data.strokes.find((s) => s.id === "c"), "older ink loads with no gen").not.toHaveProperty("gen");

			const text = serializePage(first.data, version);
			const written = savedStrokes(text);
			expect(written.find((s) => s.id === "a"), "gen 1 is saved as 1").toHaveProperty("gen", 1);
			expect(written.find((s) => s.id === "b"), "gen 2 is saved as 2").toHaveProperty("gen", 2);
			expect(written.find((s) => s.id === "c"), "older ink saves with no gen").not.toHaveProperty("gen");

			expect(parsePage(text, "p1").data.strokes.map(genOf), "the next load").toEqual([1, 2, undefined]);
		});

		it(`v${version}: a gen of 0, -1, 1.5, "1", null or true loads as older ink and saves back exactly as written`, () => {
			const unread: ReadonlyArray<readonly [string, unknown]> = [["0", 0], ["-1", -1], ["1.5", 1.5], ['"1"', "1"], ["null", null], ["true", true]];
			const file = fileOf(unread.map(([, value], i) => ({ ...RECORD, id: `u${i}`, gen: value, pts: [i * 20, 0, 0.5, 0, i * 20 + 10, 0, 0.5, 8] })));
			const first = parsePage(file, "p1");
			expect(first.damaged).toBeFalsy();
			expect(first.data.strokes.length, "premise: every stroke loaded").toBe(unread.length);
			first.data.strokes.forEach((s, i) => expect(s, `${unread[i]![0]} loads as older ink`).not.toHaveProperty("gen"));

			const once = savedStrokes(serializePage(first.data, version));
			unread.forEach(([name, value], i) => expect(once.find((s) => s.id === `u${i}`), `${name} is written back as found`).toHaveProperty("gen", value));
			const twice = savedStrokes(serializePage(parsePage(serializePage(first.data, version), "p1").data, version));
			unread.forEach(([name, value], i) => expect(twice.find((s) => s.id === `u${i}`), `${name} after a second save`).toHaveProperty("gen", value));
		});

		it(`v${version}: new ink saved, loaded and saved again is written byte for byte the same`, () => {
			const once = saved([marked(line("new")), marked(line("later", 60), 2)], version);
			expect(savedStrokes(once).map((s) => s.gen), "premise: the first save holds each gen").toEqual([1, 2]);
			const loaded = parsePage(once, "p1");
			expect(loaded.data.unknownByObject["new"], "a gen this build reads is not kept aside as unknown").toBeUndefined();
			const twice = serializePage(loaded.data, version);
			expect(savedStrokes(twice).map((s) => JSON.stringify(s))).toEqual(savedStrokes(once).map((s) => JSON.stringify(s)));
		});
	}

	it("older ink saves with no gen key at all, made here or loaded from its file", () => {
		const made = saved([line("old")], 1);
		expect(made, "made here").not.toContain('"gen"');
		expect(Object.keys(savedStrokes(made)[0]!), "made here").toEqual(["id", "tool", "color", "width", "createdAt", "pts"]);
		const resaved = serializePage(parsePage(fileOf([RECORD]), "p1").data, 1);
		expect(resaved, "loaded and saved again").not.toContain('"gen"');
		expect(Object.keys(savedStrokes(resaved)[0]!), "loaded and saved again").toEqual(["id", "tool", "color", "width", "createdAt", "pts"]);
	});
});

// ---- B. shape snap

/** Deterministic jitter so the cells never flake. */
function jitter(i: number, amp: number): number {
	return Math.sin(i * 12.9898) * amp;
}

/** A wobbly line held still at its end, so the snap is asked for. */
function heldLine(): InkStroke {
	const pts: InkPoint[] = [];
	for (let i = 0; i <= 40; i++) pts.push({ x: i * 5, y: 50 + jitter(i, 2), pressure: 0.4, t: i * 10 });
	const last = pts[pts.length - 1]!;
	for (let i = 1; i <= 6; i++) pts.push({ x: last.x + jitter(i, 0.4), y: last.y + jitter(i + 3, 0.4), pressure: 0.4, t: last.t + i * (DWELL_MS / 5) });
	return { id: "raw", tool: "pen", color: "#4b7bec", width: 2.2, points: pts, bbox: computeBBox(pts, 4.4), createdAt: 1, pressureProfile: "exp7" };
}

describe("a snapped shape keeps whether its stroke was new ink", () => {
	for (const gen of [1, 2]) {
		it(`a snapped new stroke stays new ink (gen ${gen})`, () => {
			const s = snapStroke(marked(heldLine(), gen));
			expect(s, "premise: the stroke snapped").not.toBe(null);
			expect(genOf(s!)).toBe(gen);
		});
	}

	it("a snapped older stroke stays older ink", () => {
		const s = snapStroke(heldLine());
		expect(s, "premise: the stroke snapped").not.toBe(null);
		expect(s).not.toHaveProperty("gen");
	});

	it("a freshly drawn circle is new ink, and so are its snap and its save", () => {
		const b = new StrokeBuilder("pen", "#000", 2.2);
		b.start(0);
		for (let i = 0; i <= 64; i++) {
			const a = (i / 64) * Math.PI * 2;
			b.add(50 + 30 * Math.cos(a), 50 + 30 * Math.sin(a), 0.8, i * 8);
		}
		const drawn = b.finish()!;
		expect(genOf(drawn), "the drawn stroke").toBe(1);
		const snapped = snapStroke(drawn, true);
		expect(snapped, "premise: the circle snapped").not.toBeNull();
		expect(genOf(snapped!), "the snapped circle").toBe(1);
		expect(savedStrokes(saved([snapped!]))[0], "the saved circle").toHaveProperty("gen", 1);
	});
});

// ---- C. lasso move and resize, undo and redo

/** From the note's file, S moved, resized, both undone, both redone, and the saves landed; `check` after each. */
async function movedAndResized(s: InkStroke, check: (label: string, r: Rig) => void): Promise<Rig> {
	const r = await rig([s]);
	const x0 = r.live("S").points[0]!.x;
	r.one.move("S", 3.3, 7.7);
	expect(unsavedChanges(inlineInk.record(r.path))?.get("S"), "premise: the move kept how the stroke stood").toBeTruthy();
	check("after the move", r);
	r.one.resize("S", 1.5);
	expect(r.live("S").width, "premise: resized").toBe(3);
	check("after the resize", r);
	r.one.step(undo);
	expect(r.live("S").width, "premise: the resize undone").toBe(2);
	check("after the resize's undo", r);
	r.one.step(undo);
	expect(r.live("S").points[0]!.x, "premise: the move undone").toBeCloseTo(x0, 9);
	check("after the move's undo", r);
	r.one.step(redo);
	expect(r.live("S").points[0]!.x, "premise: the move redone").toBeCloseTo(x0 + 3.3, 9);
	check("after the move's redo", r);
	r.one.step(redo);
	expect(r.live("S").width, "premise: the resize redone").toBe(3);
	check("after the resize's redo", r);
	r.landNewest();
	expect(landedVersions(inlineInk.record(r.path), "S").length, "premise: a landed save kept how the stroke stood").toBeGreaterThan(0);
	check("after the saves landed", r);
	return r;
}

describe("a lasso move and resize keep whether ink is new, through undo and redo", () => {
	it("new ink from the note's file stays new ink, and so does every copy the note keeps of how it stood", async () => {
		const r = await movedAndResized(marked(line("S", 5.3, 100.37)), (label, rr) => {
			expect(genOf(rr.live("S")), `${label}: the stroke`).toBe(1);
			const kept = keptCopies(rr.path, "S");
			expect(kept.length, `${label}: premise, a copy of how it stood is kept`).toBeGreaterThan(0);
			kept.forEach((v, i) => expect(genOf(v), `${label}: kept copy ${i + 1}`).toBe(1));
		});
		expect(savedStrokes(serializePage(r.handed.at(-1)!)).find((s) => s.id === "S"), "the last save").toHaveProperty("gen", 1);
	});

	it("older ink from the note's file stays older ink, and so does every copy the note keeps of how it stood", async () => {
		const r = await movedAndResized(line("S", 5.3, 100.37), (label, rr) => {
			expect(rr.live("S"), `${label}: the stroke`).not.toHaveProperty("gen");
			const kept = keptCopies(rr.path, "S");
			expect(kept.length, `${label}: premise, a copy of how it stood is kept`).toBeGreaterThan(0);
			kept.forEach((v, i) => expect(genOf(v), `${label}: kept copy ${i + 1}`).toBeUndefined());
		});
		expect(savedStrokes(serializePage(r.handed.at(-1)!)).find((s) => s.id === "S"), "the last save").not.toHaveProperty("gen");
	});
});

// ---- D. a history step notices a change of gen

describe("undo and redo notice a stroke whose gen changed since the step", () => {
	it("a drawn new stroke: the undo takes it, and the redo puts it back as new ink", async () => {
		const r = await rig();
		r.draw(marked(line("S")));
		r.one.step(undo);
		expect(ids(r.strokes()), "the undo took it").toEqual([]);
		r.one.step(redo);
		expect(r.strokes().map(genOf), "the redo").toEqual([1]);
	});

	it("a drawn new stroke the other device saved back as older ink, nothing else changed: the undo of the draw leaves it", async () => {
		const r = await rig();
		const s = marked(line("S"));
		r.draw(s);
		await r.otherDeviceWrote([older(s)]);
		spent(r, undo);
		expect(ids(r.strokes())).toEqual(["S"]);
		expect(r.strokes()[0]).not.toHaveProperty("gen");
	});

	it("a drawn older stroke the other device saved back as new ink, nothing else changed: the undo of the draw leaves it", async () => {
		const r = await rig();
		const s = line("S");
		r.draw(s);
		await r.otherDeviceWrote([marked(copyOf(s))]);
		spent(r, undo);
		expect(r.strokes().map(genOf)).toEqual([1]);
	});

	it("a partial erase of new ink, then the other device saved one piece back as older ink: the undo of the erase is spent", async () => {
		const r = await rig();
		const s = marked(line("S"));
		r.draw(s);
		const names = ["piece-a", "piece-b"];
		const pieces = splitStrokeByCircle(s, 20, 0, 5, () => names.shift() ?? "piece-x");
		expect(ids(pieces), "premise: the erase cut two pieces").toEqual(["piece-a", "piece-b"]);
		r.erase(s, pieces);
		await r.otherDeviceWrote([older(pieces[0]!), copyOf(pieces[1]!)]);
		spent(r, undo);
		expect(ids(r.strokes())).toEqual(["piece-a", "piece-b"]);
	});

	it("guard: the other device's page holds the same new ink, read through its file: the undo of the draw takes it", async () => {
		const r = await rig();
		const s = marked(line("S"));
		r.draw(s);
		await r.otherDeviceWrote([copyOf(s)], true);
		expect(r.strokes().map(genOf), "premise: the file's copy is new ink").toEqual([1]);
		r.one.step(undo);
		expect(ids(r.strokes())).toEqual([]);
	});
});

// ---- E. erase, copy and paste, word cut

describe("erased pieces keep whether their stroke was new ink", () => {
	it("pieces of a new stroke are new ink", () => {
		let n = 0;
		const pieces = splitStrokeByCircle(marked(line("S")), 20, 0, 5, () => `piece-${++n}`);
		expect(pieces.length, "premise: the erase cut two pieces").toBe(2);
		pieces.forEach((p, i) => expect(genOf(p), `piece ${i + 1}`).toBe(1));
	});

	it("pieces of an older stroke are older ink", () => {
		let n = 0;
		const pieces = splitStrokeByCircle(line("S"), 20, 0, 5, () => `piece-${++n}`);
		expect(pieces.length, "premise: the erase cut two pieces").toBe(2);
		pieces.forEach((p, i) => expect(p, `piece ${i + 1}`).not.toHaveProperty("gen"));
	});

	it("a partial erase of new ink on a note: its pieces, the undo's stroke and the redo's pieces are all new ink", async () => {
		const r = await rig();
		const s = marked(line("S"));
		r.draw(s);
		let n = 0;
		r.erase(s, splitStrokeByCircle(s, 20, 0, 5, () => `piece-${++n}`));
		expect(r.strokes().map(genOf), "the pieces").toEqual([1, 1]);
		r.one.step(undo);
		expect(ids(r.strokes()), "premise: the undo put the stroke back").toEqual(["S"]);
		expect(r.strokes().map(genOf), "the undo's stroke").toEqual([1]);
		r.one.step(redo);
		expect(ids(r.strokes()), "premise: the redo put the pieces back").toEqual(["piece-1", "piece-2"]);
		expect(r.strokes().map(genOf), "the redo's pieces").toEqual([1, 1]);
	});
});

describe("copy and paste keep whether ink is new", () => {
	it("a copied new stroke pastes as new ink, into another note and back into its own, every paste", () => {
		copyInk([marked(line("a")), marked(line("b", 60), 2)], "one.md");
		for (const into of ["two.md", "two.md", "one.md"]) {
			const out = pasteInk(into);
			expect(ids(out), `premise: fresh copies in ${into}`).not.toContain("a");
			expect(out.map(genOf), `pasted into ${into}`).toEqual([1, 2]);
		}
	});

	it("a copied older stroke pastes as older ink", () => {
		copyInk([line("a")], "one.md");
		for (const into of ["two.md", "one.md"]) {
			const out = pasteInk(into);
			expect(out.length, "premise: one stroke pasted").toBe(1);
			expect(out[0], `pasted into ${into}`).not.toHaveProperty("gen");
		}
	});
});

describe("a cut word pasted back keeps whether its ink is new", () => {
	/** The word's ink was cut from this note, then the word is pasted back in it. */
	async function wordPastedBack(s: InkStroke): Promise<Rig> {
		const r = await rig();
		// The pane is the note's own mounted editor: a word paste takes word edits only there.
		Object.assign(r.one.overlay, { container: {}, ownsMarkdownEditorRoot: () => true });
		copyInk([s], r.path);
		keepWordCut({ text: "word", tie: "cut-1", marker: inkClipboardMarker(), from: 0, records: [], strokes: [s], fontRefPx: null, minted: [] });
		// The paste reads the word and the cut's tie off the clipboard, where the cut left them.
		const clip = new Map([["text/plain", "word"], ["application/x-handwriting-word-cut", "cut-1"]]);
		const data = { getData: (t: string) => clip.get(t) ?? "" } as unknown as DataTransfer;
		expect(r.one.overlay.pasteCutWord(data), "premise: the paste brought the word's ink back").toBe(true);
		expect(r.strokes().length, "premise: one stroke pasted").toBe(1);
		expect(r.strokes()[0]!.id, "premise: the paste is a fresh copy").not.toBe(s.id);
		return r;
	}

	it("new ink pastes back as new ink, through the paste's undo and redo", async () => {
		const r = await wordPastedBack(marked(line("W")));
		expect(r.strokes().map(genOf), "the paste").toEqual([1]);
		r.one.step(undo);
		expect(ids(r.strokes()), "the undo took the paste").toEqual([]);
		r.one.step(redo);
		expect(r.strokes().map(genOf), "the redo").toEqual([1]);
	});

	it("older ink pastes back as older ink, through the paste's undo and redo", async () => {
		const r = await wordPastedBack(line("W"));
		expect(r.strokes()[0], "the paste").not.toHaveProperty("gen");
		r.one.step(undo);
		expect(ids(r.strokes()), "the undo took the paste").toEqual([]);
		r.one.step(redo);
		expect(r.strokes().length, "premise: the redo put it back").toBe(1);
		expect(r.strokes()[0], "the redo").not.toHaveProperty("gen");
	});
});
