// A recolour on a note: the production store, the overlay's call and replay, CodeMirror history; host I/O in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Text, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { LineAnchors, aboveOf, lineKey, newAboveRun, type LineLayout } from "./LineAnchor";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, serializePage, type PageData, type ParseResult } from "../model/PageData";
import { computeBBox, type InkStroke, type InkTool } from "../ink/Stroke";
import { strokeRev } from "../ink/StrokeRev";
import { onInkChanged } from "./InkEvents";
import { AttachFollow } from "./AttachFollow";
import { shownStrokes, splitLines, type BlockLines, type LineSpans } from "./EmbedInkLines";

const DOC = "One line of words.\nThe word benzene sits here.\nLast line.";
const RED = "#e03131", GREEN = "#2f9e44", ORANGE = "#f08c00", BLACK = "#000000", BLUE = "#1971c2", YELLOW = "#ffd60a";

let serial = 0;
const paths = new Set<string>();
const offs: Array<() => void> = [];
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	for (const off of offs.splice(0)) off();
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.unstubAllGlobals();
});

function strokeAt(id: string, tool: InkTool, color: string, x = 10, y = 41): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool, color, width: tool === "highlighter" ? 18 : 2, points, bbox: computeBBox(points, 2), createdAt: 1 };
}
const pen = (id: string, color: string, x?: number, y?: number) => strokeAt(id, "pen", color, x, y);
const hl = (id: string, color: string, x?: number, y?: number) => strokeAt(id, "highlighter", color, x, y);

function group(members: string[]): AttachmentRecord {
	const from = DOC.indexOf("benzene");
	return { v: 1, id: "att-g", strokeIds: members, target: { ...targetAt(DOC, from, from + 7, "range") }, ref: { x: 0, y: 40 },
		layout: { width: 600, font: 16 }, probe: { id: members[0]!, x: 10, y: 45 } };
}

type Rec = { localStrokeIds: Set<string> };

async function rig(strokes: InkStroke[], extra: Partial<PageData> = {}) {
	let path = `recolour-${++serial}.md`;
	paths.add(path);
	const pageId = `recolour-id-${serial}`;
	const page = (s: InkStroke[]): PageData => ({ ...emptyPage(pageId), surface: "inline", strokes: s, ...extra });
	let disk = page(strokes);
	let incoming: PageData | null = null;
	let changedOnDisk = false;
	const written: PageData[] = [];
	const landed = new Set<PageData>();
	/** Other notes in the vault, by path: their id and file. */
	const others = new Map<string, { id: string; data: PageData }>();
	inlineInk.attachHost({
		readPageId: (p: string) => (p === path ? pageId : others.get(p)?.id ?? null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (id: string): Promise<ParseResult> => ({ data: [...others.values()].find((o) => o.id === id)?.data ?? disk, recovered: false }),
		scheduleSidecar(_id: string, snap: PageData) { written.push(snap); },
		sidecarLanded: (snap: PageData) => landed.has(snap),
		sidecarChanged: async () => changedOnDisk,
		prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId, data: incoming!, reused: false, mtime: 1, stamp: "s" } as never }),
		acceptExternalAdoption() {},
		notify() {},
	} as unknown as InlineInkHost);
	await inlineInk.ensureLoaded(path);
	const told: string[] = [];
	offs.push(onInkChanged((p) => told.push(p)));
	/** One editor pane on the note: its own state and history, the production overlay's methods. */
	const pane = () => {
		let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
		const repainted: string[] = [];
		const overlay = Object.create(InkOverlayPlugin.prototype) as any;
		Object.assign(overlay, { filePath: () => path, selection: new SelectionModel(), redrawSelectionUI() {},
			scheduleRepaint() { repainted.push("this pane"); }, repaintPath(p: string) { repainted.push(p); } });
		const dispatch = (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
		};
		overlay.view = { get state() { return state; }, dispatch };
		return {
			overlay, repainted,
			depth: () => undoDepth(state),
			run: (c: StateCommand) => c({ state, dispatch }),
			recolour: (ids: string[], tool: InkTool, color: string): boolean => overlay.recolourInk(ids, tool, color),
		};
	};
	const main = pane();
	const rec = (): Rec => (inlineInk as unknown as { record(p: string): Rec }).record(path);
	return {
		...main,
		get path() { return path; },
		written, told, pane, rec,
		strokes: () => inlineInk.strokes(path),
		colours: () => inlineInk.strokes(path).map((s) => `${s.id}=${s.color}`),
		generation: () => inlineInk.generation(path),
		rename(to: string) { inlineInk.handleRename(path, to); paths.delete(path); path = to; paths.add(to); },
		async otherNote(p: string, s: InkStroke[]) {
			others.set(p, { id: `other-${p}`, data: { ...emptyPage(`other-${p}`), surface: "inline", strokes: s } });
			paths.add(p);
			await inlineInk.ensureLoaded(p);
		},
		fileNowHolds(s: InkStroke[]) { disk = page(s); },
		async otherDeviceWrote(s: InkStroke[]) { incoming = page(s); return inlineInk.adoptExternal(path, () => true); },
		/** The note's file was written while the note was closed: a reopen asks, is told it changed, and adopts this. */
		fileChangedOnDisk(s: InkStroke[]) { incoming = page(s); changedOnDisk = true; },
		/** The merge after a read of the note's file. */
		async read(s: InkStroke[]) {
			disk = page(s);
			await (inlineInk as unknown as { adoptSidecar(r: object, id: string): Promise<boolean> }).adoptSidecar(rec(), pageId);
			return inlineInk.strokes(path).map((k) => k.id);
		},
		/** The newest save handed is seen to land, and a save after it takes that in. */
		landNewest() { landed.add(written.at(-1)!); inlineInk.save(path); },
	};
}

describe("a colour change that arrives in the file", () => {
	it("the sync poll's adoption reads it as a change, so the open panes repaint with no other edit", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLACK)]);
		const res = await r.otherDeviceWrote([pen("p1", RED), pen("p2", BLACK)]);
		expect(res.outcome).toBe("adopted");
		expect(res.changed).toBe(true);
		expect(r.colours()).toEqual([`p1=${RED}`, `p2=${BLACK}`]);
	});
	it("a reload of the file reads it as a change", async () => {
		const r = await rig([pen("p1", BLACK)]);
		r.fileNowHolds([pen("p1", RED)]);
		expect(await inlineInk.reloadExternal(r.path)).toBe(true);
		expect(r.colours()).toEqual([`p1=${RED}`]);
	});
	it("the same file read again is still no change", async () => {
		const r = await rig([pen("p1", BLACK)]);
		expect((await r.otherDeviceWrote([pen("p1", BLACK)])).changed).toBe(false);
		expect(await inlineInk.reloadExternal(r.path)).toBe(false);
	});
	it("the note opened again takes it as a change and tells the note's other panes to repaint; the same colours tell none", async () => {
		const same = await rig([pen("p1", BLACK), pen("p2", BLACK)]);
		same.fileChangedOnDisk([pen("p1", BLACK), pen("p2", BLACK)]);
		expect(await inlineInk.ensureLoaded(same.path)).toBe(false);
		expect(same.told).toEqual([]);
		const r = await rig([pen("p1", BLACK), pen("p2", BLACK)]);
		r.fileChangedOnDisk([pen("p1", RED), pen("p2", BLACK)]);
		expect(await inlineInk.ensureLoaded(r.path)).toBe(true);
		expect(r.colours()).toEqual([`p1=${RED}`, `p2=${BLACK}`]);
		expect(r.told, "the note's embeds and other views are told to repaint").toEqual([r.path]);
	});
});

describe("the saved file after a recolour", () => {
	it("differs from the file before in the recoloured strokes' colour only; groups, text boxes and other stroke fields kept", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLUE), hl("h1", YELLOW, 10, 90)], {
			attachments: [group(["p1"])],
			textBoxes: [{ id: "tb1", x: 300, y: 20, width: 120, z: 1 }],
			unknownByObject: { p1: { recognised: "benzene" }, h1: { recognised: "toluene" } },
		});
		inlineInk.setAttachments(r.path, inlineInk.attachments(r.path), false);
		inlineInk.save(r.path);
		const before = JSON.parse(serializePage(r.written.at(-1)!));
		const objects = [...r.strokes()];
		expect(r.recolour(["p1", "p2", "h1"], "pen", RED)).toBe(true);
		const after = JSON.parse(serializePage(r.written.at(-1)!));
		const byId = (page: { strokes: Array<{ id: string; color: string }> }, id: string) => page.strokes.find((s) => s.id === id)!;
		expect([byId(after, "p1").color, byId(after, "p2").color, byId(after, "h1").color]).toEqual([RED, RED, YELLOW]);
		expect(JSON.stringify(byId(after, "h1")), "the untouched stroke's record, byte for byte").toBe(JSON.stringify(byId(before, "h1")));
		// The new file with the two old colours written back is the old file, byte for byte.
		byId(after, "p1").color = BLACK;
		byId(after, "p2").color = BLUE;
		expect(JSON.stringify(after)).toBe(JSON.stringify(before));
		expect(r.strokes()).toEqual(objects.map((s) => (s.tool === "pen" ? { ...s, color: RED } : s)));
		r.strokes().forEach((s, i) => expect(s).toBe(objects[i]));
		expect(inlineInk.attachments(r.path)).toEqual([group(["p1"])]);
	});
});

describe("undo and redo of a recolour", () => {
	it("three colour changes are three steps; each undo gives every stroke the colour it had before, mixed colours mixed", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLUE), hl("h1", YELLOW)]);
		const ids = ["p1", "p2", "h1"];
		const d0 = r.depth();
		for (const c of [RED, GREEN, ORANGE]) expect(r.recolour(ids, "pen", c)).toBe(true);
		expect(r.depth()).toBe(d0 + 3);
		const seen = [r.colours()];
		for (let i = 0; i < 3; i++) {
			expect(r.run(undo)).toBe(true);
			seen.push(r.colours());
		}
		for (let i = 0; i < 3; i++) {
			expect(r.run(redo)).toBe(true);
			seen.push(r.colours());
		}
		const at = (a: string, b: string) => [`p1=${a}`, `p2=${b}`, `h1=${YELLOW}`];
		expect(seen).toEqual([at(ORANGE, ORANGE), at(GREEN, GREEN), at(RED, RED), at(BLACK, BLUE), at(RED, RED), at(GREEN, GREEN), at(ORANGE, ORANGE)]);
	});
	it("an undo after the note was renamed gives the old colours back on the renamed note; a new note at the old name is untouched", async () => {
		const r = await rig([pen("p1", BLACK)]);
		const old = r.path;
		expect(r.recolour(["p1"], "pen", RED)).toBe(true);
		r.rename(`renamed-${serial}.md`);
		await r.otherNote(old, [pen("p1", BLUE)]);
		const other = () => inlineInk.strokes(old).map((s) => `${s.id}=${s.color}`);
		expect([r.colours(), other()]).toEqual([[`p1=${RED}`], [`p1=${BLUE}`]]);
		expect(r.run(undo)).toBe(true);
		expect([r.colours(), other()]).toEqual([[`p1=${BLACK}`], [`p1=${BLUE}`]]);
		expect(r.run(redo)).toBe(true);
		expect([r.colours(), other()]).toEqual([[`p1=${RED}`], [`p1=${BLUE}`]]);
	});
	it("an undo whose stroke another device recoloured since is spent and changes nothing", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLACK)]);
		expect(r.recolour(["p1", "p2"], "pen", RED)).toBe(true);
		await r.otherDeviceWrote([pen("p1", RED), pen("p2", GREEN)]);
		expect(r.run(undo)).toBe(true);
		expect(r.colours()).toEqual([`p1=${RED}`, `p2=${GREEN}`]);
	});
	it("an undo whose stroke another pane recoloured since is spent: no colour goes back, no stroke added or taken", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLACK), pen("p3", BLACK)]);
		expect(r.recolour(["p1", "p2", "p3"], "pen", RED)).toBe(true);
		expect(r.pane().recolour(["p2"], "pen", GREEN)).toBe(true);
		expect(r.run(undo)).toBe(true);
		expect(r.colours()).toEqual([`p1=${RED}`, `p2=${GREEN}`, `p3=${RED}`]);
	});
	it("an undo after another device erased one of its strokes brings no stroke back", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLACK)]);
		expect(r.recolour(["p1", "p2"], "pen", RED)).toBe(true);
		await r.otherDeviceWrote([pen("p1", RED)]);
		expect(r.run(undo)).toBe(true);
		expect(r.colours()).toEqual([`p1=${RED}`]);
	});
});

describe("a recolour with none of that kind to change", () => {
	it("no stroke of that kind listed: the store, the file, the history and the selection stay as they are", async () => {
		const r = await rig([hl("h1", YELLOW), pen("p1", BLACK)]);
		r.overlay.selection.selectExactly(["h1"]);
		const objects = [...r.strokes()], revs = objects.map(strokeRev), json = JSON.stringify(r.strokes());
		const writes = r.written.length, d0 = r.depth();
		expect(r.recolour(["h1"], "pen", RED)).toBe(false);
		expect(JSON.stringify(r.strokes())).toBe(json);
		r.strokes().forEach((s, i) => expect(s).toBe(objects[i]));
		expect(r.strokes().map(strokeRev)).toEqual(revs);
		expect([r.written.length, r.depth()]).toEqual([writes, d0]);
		expect(r.overlay.selection.strokeIds).toEqual(["h1"]);
		expect(r.repainted).toEqual([]);
	});
	it("every listed stroke of that kind already that colour: no change, no step, nothing marked as this note's, and the other device's move then stands", async () => {
		const r = await rig([pen("p1", RED), hl("h1", YELLOW)]);
		const json = JSON.stringify(r.strokes()), writes = r.written.length, d0 = r.depth(), gen = r.generation();
		expect(r.recolour(["p1", "h1"], "pen", RED)).toBe(false);
		expect(JSON.stringify(r.strokes())).toBe(json);
		expect([r.written.length, r.depth(), r.generation(), [...r.rec().localStrokeIds]]).toEqual([writes, d0, gen, []]);
		const moved = pen("p1", RED, 60);
		expect((await r.otherDeviceWrote([moved, hl("h1", YELLOW)])).outcome).toBe("adopted");
		expect(r.strokes()[0]!.points).toEqual(moved.points);
	});
});

describe("every open pane after a recolour", () => {
	it("two panes show a stroke moved with its line in the new colour, and the other panes are told to repaint; undo the old, nothing moved", async () => {
		const r = await rig([pen("p1", BLACK, 10, 205)]);
		const doc = Text.of(Array.from({ length: 30 }, (_, i) => `line ${i + 1} words`));
		let heights = Array.from({ length: 30 }, () => 40);
		const layout = (): LineLayout => {
			const tops = [0];
			for (const h of heights) tops.push(tops.at(-1)! + h);
			return { lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: (n) => tops[n - 1]!, pxPerWorld: 1 };
		};
		const src = r.strokes(), s = src[0]!;
		const panes = [0, 1].map((i) => new LineAnchors(layout, () => i === 0));
		for (const p of panes) p.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
		panes[0]!.anchorNew(r.path, s);
		for (const p of panes) {
			p.tracks(r.path, src);
			p.drawn(1, doc.lines);
		}
		heights = heights.map((x, i) => (i === 0 ? 34 : x));
		for (const p of panes) {
			p.drawn(1, doc.lines, true, true);
			p.layoutChanged(r.path, src, "measure");
		}
		for (const p of panes) expect([p.dyOf(s) !== 0, p.shownOf(s) !== s, p.shownOf(s).color]).toEqual([true, true, BLACK]);
		const rev = strokeRev(s);
		expect(r.recolour(["p1"], "pen", RED)).toBe(true);
		expect(strokeRev(s)).toBeGreaterThan(rev);
		for (const p of panes) expect(p.shownOf(s).color).toBe(RED);
		for (const p of panes) expect(p.strokesFor(r.path, src).map((k) => k.color)).toEqual([RED]);
		expect(r.repainted).toEqual(["this pane", r.path]);
		expect(r.told).toEqual([r.path]);
		const points = r.strokes()[0]!.points.map((q) => ({ ...q }));
		const shown = panes.map((p) => p.shownOf(s).points.map((q) => ({ ...q })));
		expect(r.run(undo)).toBe(true);
		for (const p of panes) expect(p.shownOf(s).color).toBe(BLACK);
		expect(r.strokes()[0]!.points, "a colour undo moves no point").toEqual(points);
		expect(panes.map((p) => p.shownOf(s).points), "nor any shown copy").toEqual(shown);
	});
	it("an attached group shown moved, and an embed of the note, show the recoloured members in the new colour; undo the old", async () => {
		// The attached layer's sprite is kept while each member's revision matches, so the revision rise above rebuilds it.
		const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1} words`), text = lines.join("\n");
		const r = await rig([pen("s1", BLACK, 10, 85), embedded("e1", 60, 4, splitLines(text))]);
		const [s1, e1] = r.strokes() as InkStroke[];
		const from = text.indexOf("line 3 words");
		const g: AttachmentRecord = { v: 1, id: "att-1", strokeIds: ["s1"], target: targetAt(text, from, from + 12, "range"), ref: { x: 0, y: 80 },
			layout: { width: 892, font: 26 }, probe: { id: "s1", x: 10, y: 89 } };
		const follow = new AttachFollow();
		follow.setList([g]);
		follow.attached(g, 80);
		follow.shown(s1!);
		follow.layoutChanged();
		expect(follow.measure({ inView: () => true, refAt: () => ({ x: 0, y: 120 }), blockTop: () => 40 }).changed).toBe(true);
		const inEmbed: AttachmentRecord = { ...g, id: "att-e", strokeIds: ["e1"], probe: { id: "e1", x: 62, y: 6 }, shown: { dx: 30, dy: 0 } };
		const embed = () => shownStrokes([e1!], spansOf(splitLines(text)), 1, null, [inEmbed])[0]!;
		expect([follow.shown(s1!) !== s1, embed() !== e1], "premise: both are shown as moved copies").toEqual([true, true]);
		const seen = () => [follow.shown(s1!)!.color, embed().color];
		expect(seen()).toEqual([BLACK, BLACK]);
		const rev = strokeRev(s1!);
		expect(r.recolour(["s1", "e1"], "pen", RED)).toBe(true);
		expect(strokeRev(s1!), "the attached member's revision rises").toBeGreaterThan(rev);
		expect(seen()).toEqual([RED, RED]);
		expect(r.run(undo)).toBe(true);
		expect(seen()).toEqual([BLACK, BLACK]);
	});
});

const EMBED_LINE = 20;
const spansOf = (lines: readonly string[]): LineSpans => ({
	lines,
	blocks: lines.map((_, i): BlockLines => ({ lineStart: i, lineEnd: i, box: () => ({ top: i * EMBED_LINE, height: EMBED_LINE }), lineHeight: () => EMBED_LINE })),
	skip: [],
});

/** A stroke at x, y with the line anchor the editor takes for it, as an embed of the note reads it. */
function embedded(id: string, x: number, y: number, lines: readonly string[]): InkStroke {
	const line = Math.floor(y / EMBED_LINE) + 1;
	const above = aboveOf(newAboveRun(), line, (k) => lineKey(lines[k - 1]!));
	const points = [{ x: x + 2, y: y + 2, pressure: 0.5, t: 0 }, { x: x + 30, y: y + 2, pressure: 0.5, t: 9 }];
	return { id, tool: "pen", color: BLACK, width: 2, createdAt: 1, points, bbox: computeBBox(points, 2),
		lineAnchor: { line, top: (line - 1) * EMBED_LINE, y, key: lineKey(lines[line - 1]!), width: 668, fontPx: 16, above } } as InkStroke;
}

/** A stroke of 21 samples, so the eraser's pieces of it hold inner samples. */
function longPen(id: string, color: string): InkStroke {
	const points = Array.from({ length: 21 }, (_, i) => ({ x: 10 + i * 3, y: 45 + (i % 3), pressure: 0.5, t: i * 4 }));
	return { id, tool: "pen", color, width: 2, points, bbox: computeBBox(points, 2), createdAt: 7 };
}
/** A piece the eraser cut from `s` as it stands now: samples `from` to `to`, a new id. */
function cut(s: InkStroke, id: string, from: number, to: number): InkStroke {
	const points = s.points.slice(from, to + 1).map((p) => ({ ...p }));
	return { ...s, id, points, bbox: computeBBox(points, 2) };
}

describe("a recolour here and the other device's erase through that stroke", () => {
	it("not yet saved: the merge after the read draws the line once, never the stroke beside a piece of it", async () => {
		const s = longPen("S", BLACK);
		const r = await rig([s]);
		const pieces = [cut(s, "P1", 0, 8), cut(s, "P2", 12, 20)];
		expect(r.recolour(["S"], "pen", RED)).toBe(true);
		expect([["S"], ["P1", "P2"]]).toContainEqual(await r.read(pieces));
	});
	it("its save seen landed before the read: the same", async () => {
		const s = longPen("S", BLACK);
		const r = await rig([s]);
		const pieces = [cut(s, "P1", 0, 8), cut(s, "P2", 12, 20)];
		expect(r.recolour(["S"], "pen", RED)).toBe(true);
		r.landNewest();
		expect([["S"], ["P1", "P2"]]).toContainEqual(await r.read(pieces));
	});
});

describe("the colour a recolour stores", () => {
	it("is the swatch's form, six hex digits in lower case; any other form is refused and changes nothing", async () => {
		const r = await rig([pen("p1", BLACK), pen("p2", BLACK)]);
		expect(r.recolour(["p1"], "pen", "#FF0000")).toBe(true);
		expect(r.colours()).toEqual(["p1=#ff0000", `p2=${BLACK}`]);
		const json = JSON.stringify(r.strokes()), writes = r.written.length, d0 = r.depth(), gen = r.generation();
		for (const bad of ["#f00", "red", "", "#ff000080", "#gg0000", " #00ff00"]) expect(r.recolour(["p2"], "pen", bad), bad).toBe(false);
		expect([JSON.stringify(r.strokes()), r.written.length, r.depth(), r.generation()]).toEqual([json, writes, d0, gen]);
	});
});

describe("ink another build wrote with a tool this build does not know", () => {
	it("is left alone by the pen colour", async () => {
		const r = await rig([pen("m1", BLACK), pen("p1", BLACK)], { unknownByObject: { m1: { tool: "marker" } } });
		expect(r.recolour(["m1", "p1"], "pen", RED)).toBe(true);
		expect(r.colours()).toEqual([`m1=${BLACK}`, `p1=${RED}`]);
		const saved = JSON.parse(serializePage(r.written.at(-1)!)).strokes.find((s: { id: string }) => s.id === "m1");
		expect([saved.tool, saved.color]).toEqual(["marker", BLACK]);
	});
});
