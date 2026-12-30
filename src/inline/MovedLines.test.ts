import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { ChangeSet, EditorState, Text, type ChangeSpec, type Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { computeBBox, translatedAnchor, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { beginContentStamp, PageStore } from "../persistence/PageStore";
import { mapAttachments, targetAt } from "./InkAttachments";
import { packed } from "../images/NoteImageFollow";
import { InlineInkStore } from "./InlineInkStore";
import { inlineInk } from "./InkOverlay";
import { rowsWereRead } from "./InkOverlayLineAnchors";
import { aboveOf, lineKey, LineAnchors, newAboveRun, takeAnchor, type LineLayout } from "./LineAnchor";
import { CHARS_MAX, keepMovedLines, linesLanded, NOTES_MAX, noteLeft, noteTextChanged, noteUpdated, RUNS_MAX, setMovedLineStore, setShownTexts, TYPED_REST_MS } from "./MovedLines";
import { stillGrows } from "./ReadRowsFirst";

const SIG = { width: 892, fontPx: 26, charWidth: 14 }, ROW = 40, NOTE = "typed.md", ID = "0a1b2c3d-0000-4000-8000-000000000001", KEY = "handwriting-moved-lines";
const fileOf = (id: string) => `.handwriting/${id}.json`, FILE = fileOf(ID);
const clock = performance.now.bind(performance);
const WRITTEN_MS = 1000;
const layoutOf = (doc: Text, size = 1, tall = 0): LineLayout => ({ lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: (n) => ((n - 1) * ROW + (n > 2 ? tall : 0)) * size, pxPerWorld: size });
const sumOver = (doc: Text, line: number) => aboveOf(newAboveRun(), line, (k) => lineKey(doc.line(k).text));
function strokeOn(line: number, doc: Text, id = `on-${line}`): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 10 + i * 4, y: (line - 1) * ROW + 4.3337 + (i % 2) * 2, pressure: 0.5, t: i }));
	const s: InkStroke = { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
	return { ...s, lineAnchor: takeAnchor(s, layoutOf(doc), SIG)! };
}
const words = (n: number) => Text.of(Array.from({ length: n }, (_, i) => `line ${i + 1} words`));

interface Disk { adapter: FakeAdapter; local: Map<string, string>; text: Text }
const inkText = (d: Disk, id = ID): string => d.adapter.files.get(fileOf(id))!;
const recordsOf = (d: Disk): [string, string, string, number[]][] => JSON.parse(d.local.get(KEY) ?? "[]");
function diskWith(text: Text, page: Partial<PageData>): Disk {
	const adapter = new FakeAdapter();
	adapter.externalWrite(FILE, serializePage({ ...emptyPage(ID), surface: "inline", ...page }));
	return { adapter, local: new Map(), text };
}

beforeEach(() => { vi.stubGlobal("window", globalThis); vi.useFakeTimers(); });
afterEach(() => { setMovedLineStore(null); setShownTexts(() => []); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function started(disk: Disk, path = NOTE, id = ID) {
	setMovedLineStore({ load: (k) => JSON.parse(disk.local.get(k) ?? "null"), save: (k, v) => void (v === null ? disk.local.delete(k) : disk.local.set(k, JSON.stringify(v))) });
	const pages = new PageStore({ vault: { adapter: disk.adapter } } as never), ink = new InlineInkStore(), before = disk.adapter.writes().length, busy = { pen: false, ime: false }, told: string[] = [];
	pages.onLanded = linesLanded;
	ink.attachHost({ readPageId: () => id, claimId: async () => ({ pageId: id }), loadSidecar: (i: string) => pages.load(i), scheduleSidecar: (i: string, p: PageData) => pages.schedule(i, p),
		scheduleSidecarNow: (i: string, p: PageData) => pages.saveNow(i, p), sidecarStamp: (i: string) => pages.knownHash.get(i), noteText: async () => disk.text.toString(),
		prepareExternalAdoption: (i: string, out: PageData) => pages.prepareExternalAdoption(i, out), acceptExternalAdoption: (p: never) => pages.acceptExternalAdoption(p), panesQuiet: () => !busy.pen, notify: (message: string) => void told.push(message) } as never);
	const state = { doc: disk.text, size: 1, tall: 0, zoomed: false, pane: true, fold: [] as number[] }, asked: number[][] = [], anchors = new LineAnchors(() => layoutOf(state.doc, state.size, state.tall));
	setShownTexts((p) => (p === path ? [state.doc] : []), () => busy.ime, (p, at) => p === path && state.pane && !state.fold.includes(state.doc.lineAt(at).number),
		(p, doc, lines) => { if (!p) return stillGrows(p, doc, lines); asked.push([...lines]); return state.tall === 0 && lines.some((l) => doc.line(l).text.startsWith("![[")); });
	await ink.ensureLoaded(path);
	anchors.setSignature(SIG);
	const change = (changes: ChangeSpec): void => {
		const was = state.doc, tr = EditorState.create({ doc: was }).update({ changes });
		noteTextChanged(ink, path, was, tr.newDoc, false, tr.changes.desc);
		disk.text = state.doc = tr.newDoc;
		ink.setAttachments(path, mapAttachments([...ink.attachments(path)], tr.changes), false);
		if (anchors.tracks(path, ink.strokes(path))) anchors.docChanged(path, ink.strokes(path), was, tr.changes, tr.newDoc);
	};
	const update = (heightChanged: boolean) => (): void => noteUpdated(ink, path, { docChanged: false, heightChanged } as ViewUpdate, false, state.zoomed), heights = update(true);
	return {
		ink, pages, state, anchors, busy, told, change, asked, heights,
		idle: update(false),
		picture() {
			this.read(state.doc.lines);
			change({ from: state.doc.line(1).to, insert: "\n![[pic.png]]" });
			anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
			anchors.drawn(1, state.doc.lines, true, true);
			anchors.layoutChanged(path, ink.strokes(path), "measure");
		},
		comes(px: number) {
			state.tall = px;
			heights();
			anchors.drawn(1, state.doc.lines, true, true);
			anchors.layoutChanged(path, ink.strokes(path), "measure");
		},
		off() {
			anchors.tracks(path, ink.strokes(path));
			anchors.layoutChanged(path, ink.strokes(path), "box");
			return ink.strokes(path).map((s) => Math.round(anchors.dyOf(s) * 100) / 100);
		},
		type: (line: number, insert: string) => change({ from: state.doc.line(line).to, insert }),
		back: (line: number, letters: number) => change({ from: state.doc.line(line).to - letters, to: state.doc.line(line).to }),
		pen: (line: number, strokeId: string) => ink.commitGesture(path, [strokeOn(line, state.doc, strokeId)]),
		writes: () => disk.adapter.writes().length - before,
		lines: () => ink.strokes(path).map((s) => s.lineAnchor!.line),
		sound: () => ink.strokes(path).every((s) => s.lineAnchor!.key === lineKey(state.doc.line(s.lineAnchor!.line).text) && s.lineAnchor!.above === sumOver(state.doc, s.lineAnchor!.line)),
		async quit() { keepMovedLines(); await pages.flush(); },
		killed() { vi.clearAllTimers(); },
		read(to: number) {
			anchors.tracks(path, ink.strokes(path));
			anchors.drawn(1, to);
			anchors.drawn(1, to, true, true);
			anchors.anchorMeasured(path, ink.strokes(path));
		},
	};
}
const rested = (): Promise<unknown> => vi.advanceTimersByTimeAsync(TYPED_REST_MS + 10);
const textStamp = (doc: Text): string => { const s = beginContentStamp(); for (const part of doc.iter()) s.push(part); return s.end(); };
const file = (d: Disk, id = ID): PageData => parsePage(inkText(d, id), id).data;

const said: string[] = [];
afterAll(() => console.log(said.join("\n")));

describe("a line typed above ink", () => {
	it("goes into this device's record once the typing has rested, and not a byte into the ink file", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), was = inkText(disk), n = await started(disk);
		for (const letter of "\na line more") { n.type(3, letter); await vi.advanceTimersByTimeAsync(200); }
		expect(disk.local.size, "none while the letters come").toBe(0);
		await rested();
		expect(recordsOf(disk).map((r) => [r[0], r[3]])).toEqual([[ID, [2, 1, ROW]]]);
		await vi.advanceTimersByTimeAsync(60_000);
		await n.quit();
		expect([n.writes(), inkText(disk) === was]).toEqual([0, true]);
	});
	it("is where the strokes stand at the next start, and reading them there writes nothing", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), was = inkText(disk), n = await started(disk);
		n.type(3, "\na line more");
		await n.quit();
		const kept = disk.local.get(KEY), again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([[13, 16], true]);
		expect(again.ink.strokes(NOTE).map((s) => s.lineAnchor!.top)).toEqual([12 * ROW, 15 * ROW]);
		await vi.advanceTimersByTimeAsync(60_000);
		await again.quit();
		expect([again.writes(), inkText(disk) === was, disk.local.get(KEY)]).toEqual([0, true, kept]);
	});
	it("is counted from the file's line after a second sitting", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] });
		for (const at of [3, 5]) { const n = await started(disk); n.type(at, "\na line more"); await n.quit(); }
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[1, 2, 2 * ROW]]);
		const again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([[14], true]);
	});
	it("one word, no new line, moves the sum alone", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, " more");
		await n.quit();
		const again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([[12], true]);
	});
	it("strokes written at every zoom and text size, on an empty line, under the text's end, and one with no sum over the text above it: all of them go along", async () => {
		const doc = Text.of([...words(20).toJSON().slice(0, 13), "", ...words(20).toJSON().slice(14)]), big = { width: SIG.width * 1.25 + 1, fontPx: SIG.fontPx * 1.25, charWidth: SIG.charWidth * 1.25 };
		const at = (line: number, size: number, sig = SIG): InkStroke => { const s = strokeOn(line, doc, `on-${line}-at-${size}`); return { ...s, lineAnchor: takeAnchor(s, layoutOf(doc, size), sig)! }; };
		const bare = strokeOn(17, doc, "no-sum"), strokes = [at(9, 1), at(10, 0.25), at(11, 3), at(12, 1.25, big), at(13, 1, { ...SIG, width: SIG.width + 1 }), at(14, 1), bare, strokeOn(26, doc, "under")];
		delete bare.lineAnchor!.above;
		const disk = diskWith(doc, { strokes }), n = await started(disk);
		expect(n.lines(), "premise").toEqual([9, 10, 11, 12, 13, 14, 17, 20]);
		n.type(3, "\na line more");
		await n.quit();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[8, 1, ROW]]);
		const again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([[10, 11, 12, 13, 14, 15, 18, 21], true]);
		const shown = (): number[] => again.ink.strokes(NOTE).map((s) => Math.round(again.anchors.dyOf(s) * 100) / 100);
		again.anchors.tracks(NOTE, again.ink.strokes(NOTE));
		again.anchors.layoutChanged(NOTE, again.ink.strokes(NOTE));
		const before = shown();
		again.state.tall = 30;
		again.anchors.layoutChanged(NOTE, again.ink.strokes(NOTE));
		expect([before, shown()]).toEqual([before.map(() => 0), before.map(() => 30)]);
	});
	it("letters in the stroke's own row move its words", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(12, " more");
		await n.quit();
		const again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([[12], true]);
	});
	it("a second pane on the note, told of the same change after the first, leaves one record", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		noteTextChanged(n.ink, NOTE, doc, Text.of(n.state.doc.toString().split("\n")), false);
		await rested();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[1, 1, ROW]]);
	});
	it("a line typed in the second of two panes, and a letter put for another there: both are in the record", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk), twin = (d: Text): Text => Text.of(d.toString().split("\n"));
		let other = twin(doc);
		setShownTexts(() => [other, n.state.doc]);
		const over = (): void => {
			const was = other;
			other = twin(n.state.doc);
			noteTextChanged(n.ink, NOTE, was, other, false);
			[other, n.state.doc] = [n.state.doc, other];
		};
		n.type(3, " more");
		over();
		n.type(3, "\na line more");
		over();
		const from = n.state.doc.line(4).from;
		n.change({ from, to: from + 1, insert: "A" });
		await n.quit();
		const again = await started(disk);
		expect([again.state.doc.line(4).text, again.lines(), again.sound()]).toEqual(["A line more", [13], true]);
	});
	it("letters in a long note in two panes: neither pane's letter holds the two texts against each other whole", async () => {
		const doc = words(12_000), disk = diskWith(doc, { strokes: [strokeOn(400, doc)] }), n = await started(disk), eq = Text.prototype.eq;
		let other = Text.of(doc.toString().split("\n")), whole = 0, longest = 0, all = 0;
		setShownTexts(() => [n.state.doc, other]);
		Text.prototype.eq = function (this: Text, to: Text) { if (this !== to && this.length === to.length && this.lines === to.lines) whole++; return eq.call(this, to); };
		try {
			for (let i = 0; i < 200; i++) {
				const at = n.state.doc.line(3).to;
				n.type(3, "a");
				const next = EditorState.create({ doc: other }).update({ changes: { from: at, insert: "a" } }).newDoc, t = clock();
				noteTextChanged(n.ink, NOTE, other, next, false);
				const ms = clock() - t;
				other = next;
				all += ms;
				longest = Math.max(longest, ms);
			}
		} finally { Text.prototype.eq = eq; }
		said.push(`SUM two panes, 12,000 rows, 200 letters | the second pane's hearing of one: ${(all / 200).toFixed(3)} ms, at most ${longest.toFixed(2)} ms`);
		expect([whole, n.state.doc.eq(other)]).toEqual([0, true]);
		await n.quit();
		expect((await started(disk)).sound()).toBe(true);
	});
	it.each(["pen", "ime"] as const)("a rest that ends under a hand at work (%s) waits for the next one; the app closing does not", async (hand) => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		n.busy[hand] = true;
		for (let i = 0; i < 5; i++) await rested();
		expect(disk.local.size, "still at work").toBe(0);
		n.busy[hand] = false;
		await rested();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[1, 1, ROW]]);
		n.busy[hand] = true;
		n.type(3, "\nand one");
		await n.quit();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[1, 2, 2 * ROW]]);
	});
	it("another note in the pane: the record is there at once", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		noteLeft(n.ink, NOTE);
		await vi.advanceTimersByTimeAsync(0);
		expect(recordsOf(disk)).toHaveLength(1);
	});
});

describe("a picture put in above ink, which comes late", () => {
	const LATE = 126, DAY = [["told to end", true], ["ended by the system", false]] as const;
	const next = async (disk: Disk): Promise<{ kept: number[]; bare: number[] }> => {
		const look = async (d: Disk): Promise<number[]> => { const n = await started(d); n.state.tall = LATE; return n.off(); };
		return { kept: await look(disk), bare: await look({ ...disk, local: new Map() }) };
	};
	const sitting = async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), n = await started(disk);
		n.picture();
		expect([n.state.doc.line(2).text, n.off()], "premise: the picture's row is in, and the ink stands where it stood").toEqual(["![[pic.png]]", [0, 0]]);
		return { disk, n };
	};
	for (const [ms, when] of [[1000, "1 s after it was typed"], [3000, "3 s after it was typed"]] as const) it.each(DAY)(`the app %s ${when}, the picture not there yet: at the next start the ink stands where it stood`, async (_, told) => {
		const { disk, n } = await sitting();
		await vi.advanceTimersByTimeAsync(ms);
		if (told) await n.quit();
		else n.killed();
		expect([await next(disk), disk.local.size]).toEqual([{ kept: [0, 0], bare: [0, 0] }, 0]);
	});
	it.each([["told to end right after it", 0, true], ["ended by the system 3 s after it", 3000, false]] as const)("the picture comes 3 s after it was typed, the app %s: the record has the ink's place of then", async (_, ms, told) => {
		const { disk, n } = await sitting();
		await vi.advanceTimersByTimeAsync(3000);
		n.comes(LATE);
		await vi.advanceTimersByTimeAsync(ms);
		if (told) await n.quit();
		else n.killed();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[2, 1, ROW + LATE]]);
		expect([(await next(disk)).kept, (await started(disk)).lines(), n.writes()]).toEqual([[0, 0], [13, 16], 0]);
	});
	it("it comes in two steps, the first before the record is made: the record is made again for the second", async () => {
		const { disk, n } = await sitting();
		n.comes(20);
		await rested();
		expect(recordsOf(disk).map((r) => r[3]), "premise: a record").toEqual([[2, 1, ROW + 20]]);
		n.comes(LATE);
		await rested();
		n.killed();
		expect([recordsOf(disk).map((r) => r[3]), (await next(disk)).kept]).toEqual([[[2, 1, ROW + LATE]], [0, 0]]);
	});
	it("it comes while the rows above are read in one go, and the pane hears of that only once it is over: the record has the ink's place of then", async () => {
		const { disk, n } = await sitting(), { anchors, state } = n;
		await rested();
		expect(disk.local.size, "premise: no record yet").toBe(0);
		state.tall = LATE;
		inlineInk.byPath.set(NOTE, n.ink.byPath.get(NOTE)!);
		try {
			rowsWereRead({ lineAnchors: anchors, view: { state }, lineAnchorsDrawn: () => anchors.drawn(1, state.doc.lines, true, true), lineAnchorsMoved() {}, requestFollowMeasure() {}, requestLineBoxes() {} } as never, NOTE);
		} finally { inlineInk.byPath.delete(NOTE); }
		await rested();
		n.killed();
		expect([recordsOf(disk).map((r) => r[3]), (await next(disk)).kept]).toEqual([[[2, 1, ROW + LATE]], [0, 0]]);
	});
	it("it comes while a save is on its way to the disk: the record is counted from the file's own lines", async () => {
		const { disk, n } = await sitting(), put = disk.adapter.rename.bind(disk.adapter);
		disk.adapter.rename = async (from: string, to: string) => { if (to === FILE) n.comes(LATE); return put(from, to); };
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect(n.writes(), "premise: one save").toBe(1);
		await rested();
		n.killed();
		const top = (l: number): number => (l - 1) * ROW + LATE;
		expect((await started(disk)).ink.strokes(NOTE).slice(0, 2).map((s) => [s.lineAnchor!.line, s.lineAnchor!.top])).toEqual([[13, top(13)], [16, top(16)]]);
	});
	it("the ink saved while the picture is not there yet: of rows put in after that alone it is asked, and the picture's height goes into the record once it comes", async () => {
		const { disk, n } = await sitting();
		await rested();
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect([n.asked, disk.local.size, n.writes()], "premise: no record for the picture's row, and one save").toEqual([[[2]], 0, 1]);
		n.type(3, "\na line more");
		await rested();
		expect([n.asked, recordsOf(disk).map((r) => r[3])]).toEqual([[[2], [4]], [[3, 1, ROW]]]);
		n.comes(LATE);
		await rested();
		n.killed();
		expect([recordsOf(disk).map((r) => r[3]), (await next(disk)).kept]).toEqual([[[3, 1, ROW + LATE]], [0, 0, 0]]);
	});
	type App = Awaited<ReturnType<typeof started>>;
	it.each<[string, (n: App) => void, boolean]>([
		["a row typed above it", (n) => n.type(3, "\na line more"), false],
		["a letter typed", (n) => n.type(6, "s"), true],
		["heights read, as the page is scrolled on,", (n) => n.heights(), true],
	])("the ink saved while the picture is not there yet, and %s before that save is on the disk: of rows put in after the stroke alone it is asked", async (_, meanwhile, then) => {
		const { disk, n } = await sitting(), put = disk.adapter.rename.bind(disk.adapter);
		await rested();
		n.type(8, "\na row before it");
		await rested();
		n.asked.length = 0;
		let landed = false;
		disk.adapter.rename = async (from: string, to: string) => { if (!landed && to === FILE) { landed = true; meanwhile(n); } return put(from, to); };
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect([n.asked, disk.local.size, n.writes(), landed], "premise: no record yet, and one save").toEqual([[], 0, 1, true]);
		if (then) n.type(3, "\na line more");
		await rested();
		n.killed();
		expect([n.asked, recordsOf(disk).map((r) => r[3])]).toEqual([[[4]], [[3, 1, ROW]]]);
	});
	it("the ink saved while the picture is not there yet, a row typed above it 0.2 s after the stroke, and the app told to end: the save has the lines of now, and no record is needed", async () => {
		const { disk, n } = await sitting();
		await rested();
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(200);
		n.type(3, "\na line more");
		expect([disk.local.size, n.writes()], "premise: no record yet, and the save on its way").toEqual([0, 0]);
		await n.quit();
		expect([n.asked, n.writes(), disk.local.size]).toEqual([[[2], [2, 4], [4]], 1, 0]);
		const lines = n.lines(), again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([lines, true]);
	});
	it("the ink saved while the picture is not there yet, a row typed above it as that save is on its way, which takes longer than the rest: once it has landed the row typed is asked alone, and the record is there", async () => {
		const { disk, n } = await sitting(), put = disk.adapter.rename.bind(disk.adapter);
		await rested();
		let landed = 0;
		disk.adapter.rename = async (from: string, to: string) => {
			if (!landed && to === FILE) { landed = 1; n.type(3, "\na line more"); await new Promise((r) => setTimeout(r, TYPED_REST_MS + 1000)); landed = 2; }
			return put(from, to);
		};
		n.pen(18, "new");
		while (!landed) await vi.advanceTimersByTimeAsync(10);
		await rested();
		expect([n.asked, disk.local.size, landed], "premise: asked once while the save is on its way, of the picture's row too, and no record").toEqual([[[2], [2, 4]], 0, 1]);
		await vi.advanceTimersByTimeAsync(1000);
		await rested();
		n.killed();
		expect([n.asked, recordsOf(disk).map((r) => r[3])]).toEqual([[[2], [2, 4], [4]], [[3, 1, ROW]]]);
	});
	it("a picture put in while a save is on its way to the disk: its row is asked, and there is no record until it comes", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		n.type(5, "\na line before");
		let landed = false;
		disk.adapter.rename = async (from: string, to: string) => { if (!landed && to === FILE) { landed = true; n.picture(); } return put(from, to); };
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		await rested();
		expect([n.asked, disk.local.size, landed]).toEqual([[[2]], 0, true]);
		n.comes(LATE);
		await rested();
		n.killed();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[3, 1, ROW + LATE]]);
	});
	it("a row that is done with no height read, as the caret leaves it: the record is there after the next rest, and is asked for once in each rest until then", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		let done = false, asked = 0;
		setShownTexts(() => [n.state.doc], () => false, () => true, (p) => { if (p) asked++; return !done; });
		n.type(3, "\n[a link](somewhere far away)");
		await rested();
		expect([asked, disk.local.size], "premise: no record yet").toEqual([1, 0]);
		for (let i = 0; i < 100; i++) { n.idle(); await vi.advanceTimersByTimeAsync(16); }
		expect(asked).toBe(1);
		done = true;
		await rested();
		n.killed();
		expect([asked, (await started(disk)).lines()]).toEqual([2, [13]]);
	});
	it("a row put in out of view, its height guessed: no record until it was read, and then the record has the height read", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		setShownTexts(() => [n.state.doc], () => false, () => true, (_, __, lines) => n.anchors.guesses(lines));
		n.read(20);
		n.type(1, "\nmany words");
		await rested();
		expect(disk.local.size, "not read yet").toBe(0);
		n.comes(LATE);
		n.comes(LATE);
		await rested();
		n.killed();
		expect([recordsOf(disk).map((r) => r[3]), (await next(disk)).kept]).toEqual([[[1, 1, ROW + LATE]], [0]]);
	});
	it("a record made, then the note zoomed, its rows a hair higher there: the record stays byte for byte, and back at 100 percent too", async () => {
		const { disk, n } = await sitting();
		n.comes(LATE);
		await rested();
		const was = disk.local.get(KEY);
		n.state.zoomed = true;
		n.comes(LATE + 0.4);
		await rested();
		expect([typeof was, disk.local.get(KEY)]).toEqual(["string", was]);
		n.state.zoomed = false;
		n.comes(LATE);
		await rested();
		n.killed();
		expect([disk.local.get(KEY), (await next(disk)).kept]).toEqual([was, [0, 0]]);
	});
	it("a line typed while zoomed: none until the note is back at 100 percent", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.state.zoomed = true;
		n.type(3, "\na line more");
		n.heights();
		await rested();
		expect([disk.local.size, n.asked]).toEqual([0, []]);
		n.state.zoomed = false;
		n.idle();
		await rested();
		n.killed();
		expect((await started(disk)).lines()).toEqual([13]);
	});
	it.each([["zoomed", true], ["with a row that can still grow", false]] as const)("the note left for another one %s: none is made as no pane can tell any more", async (_, zoomed) => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		let shown = true;
		setShownTexts(() => (shown ? [n.state.doc] : []), () => false, () => true, () => shown && !zoomed);
		n.state.zoomed = zoomed;
		n.type(3, "\na line more");
		n.heights();
		await rested();
		n.type(5, " more");
		shown = false;
		noteLeft(n.ink, NOTE);
		await rested();
		await n.quit();
		expect(disk.local.size).toBe(0);
	});
	it("left the window, back, a stroke, and heights read before its save lands: the landing itself makes nothing, the rest after it does", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		n.type(3, "\na line more");
		keepMovedLines();
		const asked = n.asked.length;
		let landed = false;
		disk.adapter.rename = async (from: string, to: string) => { if (to === FILE) { n.heights(); landed = true; } return put(from, to); };
		n.pen(16, "new");
		n.busy.pen = true;
		while (!landed) await vi.advanceTimersByTimeAsync(10);
		await vi.advanceTimersByTimeAsync(TYPED_REST_MS * 2);
		expect(n.asked.length, "under the pen").toBe(asked);
		n.busy.pen = false;
		await rested();
		expect(n.asked.length, "after it").toBe(asked + 1);
	});
	it("heights read while nothing of the ink moves: looked at once in each rest, and nothing is made or given to the storage", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		for (let i = 0; i < 50; i++) n.heights();
		await rested();
		expect(n.asked, "no change of the text yet: none at all").toEqual([]);
		n.type(3, "\na line more");
		await rested();
		const kept = disk.local.get(KEY), save = vi.spyOn(disk.local, "set");
		expect(n.asked, "of the line typed").toEqual([[4]]);
		for (let i = 0; i < 500; i++) { n.heights(); await vi.advanceTimersByTimeAsync(16); }
		await rested();
		expect([n.asked.length, save.mock.calls.length, disk.local.get(KEY)]).toEqual([1, 0, kept]);
	});
	it("asked of the lines put in whole above the lowest ink alone: not of one a letter was typed in, nor of one under the ink", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, " more");
		n.type(5, "\none\ntwo");
		n.type(18, "\nunder");
		await rested();
		expect(n.asked).toEqual([[6, 7]]);
	});
});

describe("what can stand higher a moment after it was put in above ink, and is taken out again", () => {
	const GROWN = 85, PICTURE = "![[pic.png]]";
	type App = Awaited<ReturnType<typeof started>>;
	const editor = (n: App) => {
		let now = EditorState.create({ doc: n.state.doc, extensions: [history()] });
		const take = (tr: Transaction, tall: number): void => {
			now = tr.state;
			n.state.tall = tall;
			n.change(tr.changes);
			n.anchors.drawn(n.anchors.changedLines.from, n.anchors.changedLines.to, false);
			n.anchors.closeWindow(NOTE, n.ink.strokes(NOTE));
		};
		n.read(n.state.doc.lines);
		return {
			put: (line: number, insert: string, tall = 0): void => take(now.update({ changes: { from: now.doc.line(line).to, insert }, userEvent: "input" }), tall),
			back: (line: number, letters: number, tall = 0): void => take(now.update({ changes: { from: now.doc.line(line).to - letters, to: now.doc.line(line).to }, userEvent: "delete" }), tall),
			cut: (from: number, to: number): void => take(now.update({ changes: { from, to }, userEvent: "delete" }), 0),
			change: (changes: ChangeSpec, tall: number): void => take(now.update({ changes, userEvent: "input" }), tall),
			caret(line: number, tall: number): void {
				n.anchors.selected([{ from: line, to: line }]);
				n.state.tall = tall;
				n.anchors.layoutChanged(NOTE, n.ink.strokes(NOTE), "selection");
				n.anchors.drawn(1, n.state.doc.lines, true, false);
				n.comes(tall);
			},
			undo: (tall = 0): boolean => undo({ state: now, dispatch: (tr) => take(tr, tall) }),
			redo: (tall = 0): boolean => redo({ state: now, dispatch: (tr) => take(tr, tall) }),
		};
	};
	type Note = ReturnType<typeof editor>;
	const open = async (...lines: number[]) => {
		const doc = words(20), disk = diskWith(doc, { strokes: lines.map((l) => strokeOn(l, doc)) }), n = await started(disk);
		return { doc, disk, n, note: editor(n), named: file(disk).strokes.map((s) => s.lineAnchor) };
	};
	const openWith = async (row: string, tall = GROWN) => {
		const rows = words(20).toJSON();
		rows.splice(1, 1, ...row.split("\n"));
		const doc = Text.of(rows), s = strokeOn(12, doc), points = s.points.map((p) => ({ ...p, y: p.y + tall })), lower = { ...s, points, bbox: computeBBox(points, 2) };
		const disk = diskWith(doc, { strokes: [{ ...lower, lineAnchor: takeAnchor(lower, layoutOf(doc, 1, tall), SIG)! }] }), n = await started(disk);
		n.state.tall = tall;
		return { doc, disk, n, note: editor(n), named: file(disk).strokes.map((k) => k.lineAnchor) };
	};
	const linesOf = (n: App) => n.ink.strokes(NOTE).map((s) => s.lineAnchor), runsOf = (disk: Disk) => recordsOf(disk).map((r) => r[3]);
	const next = async (what: string, disk: Disk, n: App, tall = 0): Promise<App> => {
		await rested();
		const shown = n.off(), tops = linesOf(n).map((a) => a!.top), runs = runsOf(disk);
		n.killed();
		const again = await started(disk);
		again.state.tall = tall;
		said.push(`SUM ${what} | before the end: shown off by ${shown}, tops ${tops}, record ${JSON.stringify(runs)} | at the next start: shown off by ${again.off()}, tops ${linesOf(again).map((a) => a!.top)}`);
		return again;
	};

	it.each<[string, boolean, (note: Note) => void]>([
		["by one step back", true, (note) => void note.undo()],
		["by one step back before the note has rested", false, (note) => void note.undo()],
		["by hand, letter by letter", true, (note) => { for (let i = 0; i < PICTURE.length; i++) note.back(2, 1); }],
		["by hand, all of it", true, (note) => note.back(2, PICTURE.length)],
	])("taken out %s: at the next start the ink has the line and the top its file names", async (how, rest, out) => {
		const { doc, disk, n, note, named } = await open(12), was = inkText(disk);
		note.put(2, PICTURE);
		expect([n.state.doc.line(2).text, n.off()], "premise: the picture is in the row, and the ink stands where it stood").toEqual([`line 2 words${PICTURE}`, [0]]);
		n.comes(GROWN);
		if (rest) await rested();
		out(note);
		expect([n.state.doc.eq(doc), inkText(disk) === was], "premise: the text is as it was, and so is the ink file").toEqual([true, true]);
		const again = await next(`taken out ${how}`, disk, n);
		expect([linesOf(again), again.off()]).toEqual([named, [0]]);
	});
	it.each<[string, (note: Note) => void, (note: Note) => void]>([
		["a line typed above the ink after it", () => undefined, (note) => note.put(3, "\na line more")],
		["a letter typed above the ink after it", () => undefined, (note) => note.put(5, "s")],
		["a letter typed above the ink before it", (note) => note.put(5, "s"), () => undefined],
		["a line typed below the ink after it", () => undefined, (note) => note.put(14, "\na line more")],
		["1,001 letters typed below the ink before it and after it", (note) => { for (let i = 0; i <= 1000; i++) note.put(16, "a"); }, (note) => { for (let i = 0; i <= 1000; i++) note.put(16, "a"); }],
	])("taken out by one step back, and %s: at the next start the ink stands where it was drawn", async (what, before, after) => {
		const { disk, n, note } = await open(12);
		before(note);
		note.put(2, PICTURE);
		n.comes(GROWN);
		await rested();
		expect([note.undo(), n.state.doc.line(2).text], "premise").toEqual([true, "line 2 words"]);
		after(note);
		expect((await next(what, disk, n)).off()).toEqual([0]);
	});
	const LATER: [string, string][] = [
		["a named block of code", "\n```mermaid\ngraph TD\n```"], ["a handwriting block", "\n```handwriting-ink\n0a1b2c3d\n```"], ["HTML with a picture", '\n<p>\n<img src="pic.png">\n</p>'], ["a table", "\n| a | b |\n| --- | --- |\n| 1 | 2 |"],
		["a callout", "\n> [!note] Title\n> words"], ["a formula on rows of its own", "\n$$\nx^2\n$$"], ["a formula in a row of text", " $$x^2$$"], ["a picture as HTML in a row of text", ' <img src="pic.png">'], ["a picture on a row of its own", `\n${PICTURE}`],
	];
	const WAYS: [string, (note: Note, from: number, to: number) => void][] = [
		["by one step back", (note) => void note.undo()],
		["by hand, the caret not in it before", (note, from, to) => note.cut(from, to)],
		["by hand, the caret in it before, so that it stands as its words", (note, from, to) => { note.caret(2, 0); note.cut(from, to); }],
	];
	it.each(LATER.flatMap(([what, text]) => WAYS.flatMap(([how, out]) => ["", ", another update of the editor before it grew"].map((other) => [what, how, other, text, out] as const))))("%s taken out %s%s: at the next start the ink has the line and the top its file names", async (what, how, other, text, out) => {
		const { doc, disk, n, note, named } = await open(12), row = text.startsWith("\n") ? 1 : 2, from = doc.line(row).to, last = row + text.split("\n").length - 1;
		n.anchors.selected([{ from: last, to: last }]);
		note.put(row, text);
		expect(n.off(), "premise: the ink stands where it stood").toEqual([0]);
		if (other) n.anchors.layoutChanged(NOTE, n.ink.strokes(NOTE), "transaction");
		note.caret(1, GROWN);
		await rested();
		const grown = n.off();
		out(note, from, from + text.length);
		expect(n.state.doc.eq(doc), "premise: the text is as it was").toBe(true);
		const again = await next(`${what} taken out ${how}${other}, off by ${grown} once it had grown`, disk, n);
		expect([linesOf(again), again.off()]).toEqual([named, [0]]);
	});
	const NAMELESS: [string, string][] = [["a note", "![[a note]]"], ["a pdf", "![[a.pdf]]"], ["a picture from the web without an ending", "![](https://x.org/pic?id=3)"]];
	const BESIDE: [string, (e: string) => string, boolean][] = [
		["in a row of its own right before another one's", (e) => `${e}\n`, false], ["right before another one in its row", (e) => e, false], ["right behind another one in its row", (e) => e, true], ["with one more, both right before another one in its row", (e) => `${e}![[b note]]`, false],
	];
	it.each(NAMELESS.flatMap(([what, e]) => BESIDE.flatMap(([where, put, behind]) => WAYS.slice(0, 2).map(([how, out]) => [what, where, how, put(e), behind, out] as const))))("%s put in %s, taken out %s once it had grown: at the next start the ink has the line and the top its file names", async (what, where, how, text, behind, out) => {
		const { doc, disk, n, note, named } = await openWith(PICTURE, 0), from = behind ? doc.line(2).to : doc.line(2).from;
		n.anchors.selected([{ from: 2, to: 2 }]);
		note.change({ from, insert: text }, 0);
		n.anchors.layoutChanged(NOTE, n.ink.strokes(NOTE), "transaction");
		note.caret(1, GROWN);
		await rested();
		const grown = n.off();
		out(note, from, from + text.length);
		expect(n.state.doc.eq(doc), "premise: the text is as it was").toBe(true);
		const again = await next(`${what} ${where}, taken out ${how}, off by ${grown} once it had grown`, disk, n);
		expect([linesOf(again), again.off()]).toEqual([named, [0]]);
	});
	it.each(NAMELESS.flatMap(([what, e]) => [["its last bracket taken out and left out", e.length - 1, 0], ["all between its brackets taken out", e.startsWith("![[") ? 3 : 4, e.startsWith("![[") ? 2 : 1]].map(([how, from, end]) => [what, how as string, e, from as number, end as number] as const)))("%s put in, then %s once it had grown: at the next start the ink has the line and the place its file names", async (what, how, e, from, end) => {
		const { disk, n, note } = await open(12), at = n.state.doc.line(2).to;
		note.put(2, e);
		n.comes(GROWN);
		await rested();
		note.cut(at + from, at + e.length - (end || 0));
		const again = await next(`${what}, ${how}: ${n.state.doc.line(2).text}`, disk, n);
		expect([again.lines(), linesOf(again).map((a) => a!.top), again.off()]).toEqual([[12], [11 * ROW], [0]]);
	});
	it("a picture put in by a list after two letters, all of it, right before another one: the record is there", async () => {
		const { doc, disk, n, note } = await openWith("![[two.png]]", 0), { from } = doc.line(2);
		note.change({ from, insert: "![[pi]]" }, 0);
		note.change({ from, to: from + 7, insert: PICTURE }, 0);
		n.comes(GROWN);
		await rested();
		const shown = n.off();
		expect([n.state.doc.line(2).text, recordsOf(disk).length], "it stands, and a record").toEqual([`${PICTURE}![[two.png]]`, 1]);
		expect((await next("put in by a list right before another one", disk, n, GROWN)).off()).toEqual(shown);
	});
	it("a stroke drawn and saved while it is in, then taken out by one step back: at the next start the ink stands where it was drawn", async () => {
		const { disk, n, note } = await open(12);
		note.put(2, PICTURE);
		n.comes(GROWN);
		await rested();
		n.pen(1, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect(n.writes(), "premise: one save").toBe(1);
		note.undo();
		expect((await next("saved while it is in, then taken out", disk, n)).off()).toEqual([0, 0]);
	});
	it("taken out, and another one put in its place, which stays: at the next start the ink stands where it was drawn", async () => {
		const { disk, n, note } = await open(12);
		note.put(2, PICTURE);
		n.comes(GROWN);
		note.undo();
		note.put(2, "![[two.png]]", GROWN);
		const again = await next("another one in its place", disk, n, GROWN);
		expect(again.off()).toEqual([0]);
	});

	it.each([["there at once", GROWN], ["late again", 0]] as const)("taken out by one step back and put in again, its height %s: no record, and at the next start the ink stands where it was drawn", async (how, tall) => {
		for (const put of [PICTURE, ` ${PICTURE}\nwords put in with it`]) {
			const { disk, n, note } = await open(12);
			note.put(2, put);
			n.comes(GROWN);
			await rested();
			expect([note.undo(), note.redo(tall)], "premise").toEqual([true, true]);
			n.comes(GROWN);
			await rested();
			expect(disk.local.size, "no record").toBe(0);
			expect((await next(`put in again, its height ${how}`, disk, n, GROWN)).off()).toEqual([0]);
		}
	});
	it.each<[string, (doc: Text, note: Note) => void]>([
		["taken out", (doc, note) => note.cut(doc.line(2).to - PICTURE.length, doc.line(2).to)],
		["with its last bracket taken out", (_, note) => note.back(2, 1)],
		["with a letter of its name taken out", (doc, note) => note.cut(doc.line(2).to - 3, doc.line(2).to - 2)],
		["with a width typed into it", (doc, note) => note.change({ from: doc.line(2).to - 2, insert: "|300" }, 0)],
	])("one the ink file has already, %s, one step back, and it comes late again: at the next start the ink has the line and the top its file names", async (how, slip) => {
		const { doc, disk, n, note, named } = await openWith(`line 2 words${PICTURE}`);
		expect([n.lines(), n.off()], "premise").toEqual([[12], [0]]);
		slip(doc, note);
		await rested();
		note.undo();
		n.comes(GROWN);
		expect(n.state.doc.eq(doc), "premise: the text is as it was").toBe(true);
		const again = await next(`one the file has already, ${how}, one step back`, disk, n, GROWN);
		expect([linesOf(again), again.off()]).toEqual([named, [0]]);
	});
	it("a table the ink file has already, the dashes under its head taken out, one step back, and it comes late again: at the next start the ink has the line and the top its file names", async () => {
		const { doc, disk, n, note, named } = await openWith("| a | b |\n| --- | --- |\n| 1 | 2 |");
		note.cut(doc.line(3).from + 2, doc.line(3).from + 5);
		note.undo();
		n.comes(GROWN);
		const again = await next("the dashes of a table", disk, n, GROWN);
		expect([linesOf(again), again.off()]).toEqual([named, [0]]);
	});
	it.each<[string, (doc: Text) => ChangeSpec]>([
		["all of the text put in anew, a line more at its end", (doc) => ({ from: 0, to: doc.length, insert: `${doc.toString()}\na line more` })],
		["its row moved one row down", (doc) => [{ from: doc.line(2).from, to: doc.line(3).from }, { from: doc.line(4).from, insert: `${doc.line(2).text}\n` }]],
	])("one the ink file has already, %s in one change, and it comes late again: at the next start the ink has the line and the place its file names", async (how, changes) => {
		const { doc, disk, n, note } = await openWith(PICTURE);
		note.change(changes(doc), 0);
		n.comes(GROWN);
		const again = await next(how, disk, n, GROWN);
		expect([again.lines(), again.off()]).toEqual([[12], [0]]);
	});
	it.each<[string, string, number, number]>([
		["the words beside a picture", `words${PICTURE}`, 2, 3], ["a formula", "words $x+abc$ and more", 2, 9], ["the title of a callout", "> [!note] Title", 2, 13], ["the words of a callout", "> [!note] Title\n> words", 3, 4], ["the rows of a diagram", "```mermaid\ngraph TD\n```", 3, 3],
	])("a letter typed in %s, and one taken out, then a line typed under it: the record is there", async (what, row, line, at) => {
		const { doc, disk, n, note } = await openWith(row), from = doc.line(line).from + at;
		note.change({ from, insert: "s" }, GROWN);
		note.change({ from, to: from + 2 }, GROWN);
		note.put(8, "\na line more", GROWN);
		await rested();
		said.push(`SUM a letter in ${what} | ${n.state.doc.line(line).text} | shown off by ${n.off()} | record ${JSON.stringify(runsOf(disk))}`);
		expect(runsOf(disk)).toEqual([[1, 1, ROW]]);
	});
	it("a plain row of before taken out above the ink: the record is there", async () => {
		const { doc, disk, n, note } = await open(12);
		note.cut(doc.line(5).from, doc.line(6).from);
		await rested();
		expect(runsOf(disk)).toEqual([[1, -1, -ROW]]);
		expect((await next("a plain row taken out", disk, n)).lines()).toEqual([11]);
	});
	it("what a letter costs in a note of 20,000 rows", async () => {
		const rows = words(20_000).toJSON();
		rows.splice(4, 1, `words $x$ ${PICTURE}`);
		const doc = Text.of(rows), disk = diskWith(doc, { strokes: [strokeOn(400, doc)] }), n = await started(disk), took: string[] = [];
		for (const line of [7, 5]) {
			let now = doc;
			const typed: number[] = [], out: number[] = [], told = (changes: ChangeSpec, times: number[]): void => {
				const tr = EditorState.create({ doc: now }).update({ changes }), t = clock();
				noteTextChanged(n.ink, NOTE, now, tr.newDoc, false, tr.changes.desc);
				times.push(clock() - t);
				now = tr.newDoc;
			};
			for (let i = 0; i < 300; i++) {
				told({ from: now.line(line).from + 2, insert: "s" }, typed);
				told({ from: now.line(line).from + 2, to: now.line(line).from + 3 }, out);
			}
			for (const [what, times] of [["typed", typed], ["taken out", out]] as const) took.push(`${what} in ${line === 7 ? "a plain row" : "a row with a formula and a picture"} ${(times.sort((a, b) => a - b)[150]! * 1000).toFixed(1)} us in the middle, ${(times[299]! * 1000).toFixed(0)} at most`);
		}
		n.killed();
		const many = words(20_000).toJSON().map((row, i) => (i % 10 === 0 ? `![[${i}.png]]` : row)), old = Text.of(many), anew = Text.of([...many, "a line more"]), other = await started(diskWith(old, { strokes: [strokeOn(400, old)] })), t = clock();
		noteTextChanged(other.ink, NOTE, old, anew, false, ChangeSet.of({ from: 0, to: old.length, insert: anew }, old.length).desc);
		took.push(`all of the text put in anew with 2,000 pictures in it ${(clock() - t).toFixed(1)} ms`);
		other.killed();
		said.push(`SUM what a letter costs, 20,000 rows | ${took.join(" | ")}`);
		expect(took).toHaveLength(5);
	});
	it("on a row of its own, a stroke saved before it has come, then it comes: the text is the file's, and the record has the top of now", async () => {
		const { disk, n, note } = await open(12);
		note.put(1, `\n${PICTURE}`);
		await rested();
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect([n.writes(), disk.local.size], "premise: one save, and no record yet").toEqual([1, 0]);
		n.comes(GROWN);
		await rested();
		expect(runsOf(disk)).toEqual([[2, 0, GROWN]]);
		expect((await next("saved before it has come", disk, n, GROWN)).off()).toEqual([0, 0]);
	});
	it.each([["in another row", 5], ["in its row, behind it", 2]] as const)("it stays, and a letter typed %s and taken out: the record is there, and at the next start the ink stands where it stood", async (where, line) => {
		const { disk, n, note } = await open(12);
		note.put(2, PICTURE);
		n.comes(GROWN);
		await rested();
		note.put(line, "s", GROWN);
		note.undo(GROWN);
		await rested();
		const shown = n.off();
		expect([n.state.doc.line(2).text, recordsOf(disk).length], "it stands, and a record").toEqual([`line 2 words${PICTURE}`, 1]);
		expect((await next(`it stays, a letter ${where}`, disk, n, GROWN)).off()).toEqual(shown);
	});
	it.each<[string, (n: App, note: Note) => void]>([
		["letter by letter in brackets that close themselves", (n, note) => ["!", "[]", "[]", ..."pic.png"].forEach((put, i) => note.change({ from: n.state.doc.line(2).to - ([0, 0, 1][i] ?? 2), insert: put }, 0))],
		["its name taken from a list after two letters, with the brackets behind it", (n, note) => { note.put(2, "![[pi]]"); const { to } = n.state.doc.line(2); note.change({ from: to - 4, to, insert: "pic.png]]" }, 0); }],
		["all of it put in by a list after two letters", (n, note) => { note.put(2, "![[pi]]"); const { to } = n.state.doc.line(2); note.change({ from: to - 7, to, insert: PICTURE }, 0); }],
	])("a picture typed into a row by hand, %s, and it comes: the record is there, and at the next start the ink stands where it stood", async (how, typed) => {
		const { disk, n, note } = await open(12);
		typed(n, note);
		n.comes(GROWN);
		await rested();
		const shown = n.off();
		expect([n.state.doc.line(2).text, recordsOf(disk).length], "it stands, and a record").toEqual([`line 2 words${PICTURE}`, 1]);
		expect((await next(`typed by hand, ${how}`, disk, n, GROWN)).off()).toEqual(shown);
	});
	it("a size typed into a picture that stands: no record", async () => {
		const { doc, disk, n, note } = await openWith(`line 2 words${PICTURE}`);
		note.change({ from: doc.line(2).to - 2, insert: "|300" }, GROWN);
		await rested();
		expect([n.state.doc.line(2).text, disk.local.size]).toEqual(["line 2 words![[pic.png|300]]", 0]);
	});
	it("a letter typed wrong and taken back, then a line typed above: the record is there", async () => {
		const { disk, n, note } = await open(12);
		note.put(5, "s");
		note.back(5, 1);
		note.put(3, "\na line more");
		await rested();
		expect(runsOf(disk)).toEqual([[1, 1, ROW]]);
		expect((await next("a letter typed wrong", disk, n)).lines()).toEqual([13]);
	});
	it("put in and taken out below the ink, then a line typed above: the record is there", async () => {
		const { disk, n, note } = await open(12);
		note.put(16, PICTURE);
		note.undo();
		note.put(3, "\na line more");
		await rested();
		expect(runsOf(disk)).toEqual([[1, 1, ROW]]);
	});
	it("a letter typed above the ink that makes its row one row higher, and left there: at the next start the ink has its line at the top of now", async () => {
		const { disk, n, note } = await open(12);
		note.put(2, "s", ROW);
		const again = await next("a row one row higher", disk, n, ROW);
		expect([again.lines(), again.sound(), linesOf(again).map((a) => a!.top), again.off()]).toEqual([[12], true, [12 * ROW], [0]]);
	});
	it("a line typed above two strokes and taken back, then one typed between them: the lower one goes along, and the upper one stands as its file has it", async () => {
		const { disk, n, note, named } = await open(5, 15);
		note.put(3, "\na line more");
		await rested();
		note.undo();
		note.put(9, "\na line more");
		const again = await next("a line between two strokes", disk, n), [upper, lower] = linesOf(again);
		expect([upper, lower!.line, lower!.top, again.off()]).toEqual([named[0], 16, 15 * ROW, [0, 0]]);
	});
	it("taken out, and then a stroke drawn and saved: the file has the lines of now, and a line typed above goes into a record again", async () => {
		const { disk, n, note } = await open(12);
		note.put(2, PICTURE);
		n.comes(GROWN);
		note.undo();
		await rested();
		n.pen(18, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		note.put(3, "\na line more");
		await rested();
		expect([n.writes(), runsOf(disk)]).toEqual([1, [[2, 1, ROW]]]);
	});
});

describe("two places in one embed changed at once, as a replace of all does it", () => {
	const HEAD = `---\nhandwriting-page-id: ${ID}\n---\n`, AT = HEAD.length, LONG = "A very long name of a lecture that somebody gave to a folder and to its note";
	type App = Awaited<ReturnType<typeof started>>;
	const textOf = (text: string): Text => Text.of(text.split("\n"));
	const allOf = (doc: Text, what: string, from = 0, insert = ""): { from: number; to: number; insert: string }[] =>
		[...doc.toString().matchAll(new RegExp(what, "g"))].filter((m) => m.index >= from).map(({ index }) => ({ from: index, to: index + what.length, insert }));
	const paneOf = (n: App) => {
		const seen = { told: 0, ended: 0 }, plugin = ViewPlugin.define(() => ({
			update(u: ViewUpdate) { seen.told++; noteUpdated(n.ink, NOTE, u, false); n.change(u.changes); },
			destroy() { seen.ended++; },
		}));
		const view = { state: EditorState.create({ doc: n.state.doc }), plugins: [], pluginMap: new Map(), inputState: { ensureHandlers() {} } };
		const run = (state: EditorState, trs: Transaction[]): void => {
			const u = (ViewUpdate as never as { create(...a: unknown[]): ViewUpdate }).create(view, state, trs);
			(EditorView.prototype as never as { updatePlugins(u: ViewUpdate): void }).updatePlugins.call(view as never, u);
			view.state = state;
		};
		run(EditorState.create({ doc: n.state.doc, extensions: [plugin] }), []);
		return { seen, doc: () => view.state.doc, change(changes: ChangeSpec): void { const tr = view.state.update({ changes }); run(tr.state, [tr]); } };
	};
	const errorsIn = async (run: () => void | Promise<unknown>): Promise<number> => {
		const fault = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try { await run(); return fault.mock.calls.length; } finally { fault.mockRestore(); }
	};

	it.each<[string, string, string | null, (doc: Text) => ChangeSpec]>([
		["every a of a note's embed that is the first of a text with no ink and no page id", "![[Banana]] x", null, (doc) => allOf(doc, "a")],
		["every a of a picture from the web without an ending, the first of such a text", "![](https://x.org/a/pic?id=a3) x", null, (doc) => allOf(doc, "a")],
		["every a of a note's embed under a short heading in such a text", "# T\n\n![[Banana]] x", null, (doc) => allOf(doc, "a")],
		["a word of 6 letters that stands twice in an embed there", "# T\n\n![[Banana/Banana]] x", null, (doc) => allOf(doc, "Banana")],
		["every a of a note's embed under the page id of a note with ink", `${HEAD}![[Banana]] x\none\ntwo\nthree`, ID, (doc) => allOf(doc, "a", AT)],
		["a long name that stands twice in an embed there", `${HEAD}![[${LONG}/${LONG}]] x\none\ntwo\nthree`, ID, (doc) => allOf(doc, LONG)],
		["the page id and every a of the embed under it", `${HEAD}![[Banana]] x\none\ntwo\nthree`, ID, (doc) => [{ from: 0, to: AT }, ...allOf(doc, "a", AT)]],
	])("%s taken out: the pane's plugin lives, and hears of the next letter", async (_, text, id, changes) => {
		const doc = textOf(text), disk: Disk = id ? diskWith(doc, { strokes: [strokeOn(6, doc)] }) : { adapter: new FakeAdapter(), local: new Map(), text: doc }, n = await started(disk, NOTE, id as string), pane = paneOf(n);
		const errors = await errorsIn(() => {
			pane.change(changes(doc));
			pane.change({ from: pane.doc().length, insert: "s" });
			return rested();
		});
		expect([pane.seen, errors]).toEqual([{ told: 2, ended: 0 }, 0]);
	});
	it.each<[string, (doc: Text) => ChangeSpec, number[][]]>([
		["a letter of its name taken out: the record is there", (doc) => allOf(doc, "a", AT).slice(0, 1), [[1, 1, ROW]]],
		["three letters of its name taken out: the record is there", (doc) => allOf(doc, "a", AT), [[1, 1, ROW]]],
		["two letters put for each of three: the record is there", (doc) => allOf(doc, "a", AT, "oo"), [[1, 1, ROW]]],
		["words put in right before it and a letter of its name taken out: the record is there", () => [{ from: AT, insert: "words " }, { from: AT + 4, to: AT + 5 }], [[1, 1, ROW]]],
		["another one put in its place: the record is there", () => ({ from: AT, to: AT + 11, insert: "![[Other]]" }), [[1, 1, ROW]]],
		["its ! and a letter of its name taken out: no record", () => [{ from: AT, to: AT + 1 }, { from: AT + 4, to: AT + 5 }], []],
		["its ![ and a letter of its name taken out: no record", () => [{ from: AT, to: AT + 2 }, { from: AT + 4, to: AT + 5 }], []],
		["words put for its ! and a letter of its name taken out: no record", () => [{ from: AT, to: AT + 1, insert: "words " }, { from: AT + 4, to: AT + 5 }], []],
		["a letter of its name and its last bracket taken out: no record", () => [{ from: AT + 4, to: AT + 5 }, { from: AT + 10, to: AT + 11 }], []],
	])("the embed of a note above the ink, then a line typed under it, %s", async (_, changes, runs) => {
		const doc = textOf(`${HEAD}![[Banana]] ![[b note]] x\n${words(12).toString()}`), disk = diskWith(doc, { strokes: [strokeOn(10, doc)] }), n = await started(disk);
		n.read(doc.lines);
		n.change(changes(doc));
		n.type(6, "\na line more");
		await rested();
		expect(recordsOf(disk).map((r) => r[3])).toEqual(runs);
	});
	it("a long name that stands twice in an embed taken out and a row put in above the ink, then another note and back: the next stroke saves the ink of before on the row it was drawn on", async () => {
		const doc = textOf(`${HEAD}![[${LONG}/${LONG}]] x\n${words(12).toString()}`), disk = diskWith(doc, { strokes: [strokeOn(10, doc)] }), n = await started(disk), pane = paneOf(n);
		n.read(doc.lines);
		await errorsIn(() => pane.change([...allOf(doc, LONG), { from: doc.line(5).to, insert: "\na row more" }]));
		const now = (n.state.doc = disk.text = pane.doc()), anew = new LineAnchors(() => layoutOf(now)), strokes = n.ink.strokes(NOTE);
		anew.setSignature(SIG);
		anew.tracks(NOTE, strokes);
		anew.drawn(1, now.lines);
		anew.drawn(1, now.lines, true, true);
		anew.anchorMeasured(NOTE, strokes);
		n.pen(14, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect(n.writes(), "premise: one save").toBe(1);
		expect(file(disk).strokes.map((s) => [s.id, now.line(s.lineAnchor!.line).text, s.lineAnchor!.key === lineKey(now.line(s.lineAnchor!.line).text)])).toEqual([["on-10", "line 6 words", true], ["new", "line 9 words", true]]);
	});
	it("the question what was taken out fails: the pane's plugin lives, one error is told, and there is no record until the ink file is written anew", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk), pane = paneOf(n), shown = (grows: (path: string) => boolean): void => setShownTexts(() => [n.state.doc], () => false, () => true, grows);
		shown((path) => { if (!path) throw new Error("not now"); return false; });
		const errors = await errorsIn(() => pane.change({ from: doc.line(3).to, insert: "\na line more" }));
		shown(() => false);
		pane.change({ from: pane.doc().line(5).to, insert: "s" });
		await rested();
		expect([pane.seen, errors, disk.local.size]).toEqual([{ told: 2, ended: 0 }, 1, 0]);
		n.pen(16, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		pane.change({ from: pane.doc().line(3).to, insert: "\nand one" });
		await rested();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[2, 1, ROW]]);
	});
});

describe("ink and text in one breath", () => {
	it.each([["the app closed", true], ["the app ended by the system once the save and the rest are over", false]])("a stroke, a line typed 0.2 s later, %s", async (_, told) => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.pen(15, "new");
		await vi.advanceTimersByTimeAsync(200);
		n.type(3, "\na line more");
		if (told) await n.quit();
		else { await vi.advanceTimersByTimeAsync(WRITTEN_MS + TYPED_REST_MS); n.killed(); }
		const again = await started(disk);
		expect([again.lines(), again.sound(), n.writes()]).toEqual([[13, 16], true, 1]);
	});
	it("a line typed while the save is on its way to the disk", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		let typed = false;
		disk.adapter.rename = async (from: string, to: string) => { if (!typed && to === FILE) { typed = true; n.type(3, "\na line more"); } return put(from, to); };
		n.pen(15, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect([typed, file(disk).strokes.map((s) => s.lineAnchor!.line)], "premise: the file has the lines of before").toEqual([true, [12, 15]]);
		await rested();
		n.killed();
		const again = await started(disk);
		expect([again.lines(), again.sound()]).toEqual([[13, 16], true]);
	});
	it("a save that lands late does not put off the record: it is there 2 s after the last letter", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		let typed = false;
		disk.adapter.rename = async (from: string, to: string) => {
			if (!typed && to === FILE) { typed = true; n.type(3, "\na line more"); await new Promise((r) => setTimeout(r, 1500)); }
			return put(from, to);
		};
		n.pen(15, "new");
		while (!typed) await vi.advanceTimersByTimeAsync(10);
		await vi.advanceTimersByTimeAsync(TYPED_REST_MS + 100);
		expect(file(disk).strokes.map((s) => s.lineAnchor!.line), "premise: the save has landed, with the lines of before").toEqual([12, 15]);
		n.killed();
		expect((await started(disk)).lines()).toEqual([13, 16]);
	});
	it("a stroke after the last letter: the file names the lines of now, and the record is gone", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		await rested();
		expect(recordsOf(disk)).toHaveLength(1);
		n.pen(16, "later");
		await vi.advanceTimersByTimeAsync(60_000);
		expect([n.writes(), file(disk).strokes.map((s) => s.lineAnchor!.line), disk.local.size]).toEqual([1, [13, 16], 0]);
	});
	it("a note without a page id gets none, and no write", async () => {
		const doc = words(20), disk: Disk = { adapter: new FakeAdapter(), local: new Map(), text: doc }, n = await started(disk, NOTE, null as never);
		n.type(3, "\na line more");
		await rested();
		await n.quit();
		expect([disk.local.size, disk.adapter.writes().length]).toEqual([0, 0]);
	});
});

describe("no record, or none taken", () => {
	const asTheFile = async (disk: Disk, path = NOTE, id = ID): Promise<void> => {
		const named = file(disk, id).strokes.map((s) => s.lineAnchor), again = await started(disk, path, id);
		expect(again.ink.strokes(path).map((s) => s.lineAnchor)).toEqual(named);
		expect(again.writes()).toBe(0);
	};
	const typedAbove = async (): Promise<Disk> => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		await n.quit();
		expect(recordsOf(disk), "premise: a record").toHaveLength(1);
		return disk;
	};
	it("typed below the ink", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(13, "\na line more");
		await n.quit();
		expect(disk.local.size).toBe(0);
	});
	it("typed above it and taken back, before the record is made and after", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		for (const ms of [1000, TYPED_REST_MS + 10]) {
			n.type(3, " more");
			await vi.advanceTimersByTimeAsync(ms);
			expect(disk.local.size).toBe(ms > TYPED_REST_MS ? 1 : 0);
			n.back(3, 5);
			await rested();
			expect([n.state.doc.eq(doc), disk.local.size]).toEqual([true, 0]);
		}
	});
	it.each([
		["alone", false, 0, "words", []],
		["beside a free stroke: that one goes along, and the attached one stays with its words", true, 0, "words", [[-1, 0, 0, 1, 1, ROW]]],
		["to words that are gone, beside a free stroke: none of it goes in", true, 200, "words", []],
		["to a picture that is on words, beside a free stroke: that one goes along", true, 0, "picture", [[-1, 0, 0, 1, 1, ROW]]],
		["to a picture whose words are gone, beside a free stroke: none of it goes in", true, 200, "picture", []],
		["to a picture on no words, beside a free stroke: none of it goes in", true, 0, "picture alone", []],
		["to words in a closed fold, beside a free stroke: none of it goes in", true, 0, "words", [], { fold: [13] }],
		["to words, beside a free stroke, and a closed fold elsewhere: the free one goes along", true, 0, "words", [[-1, 0, 0, 1, 1, ROW]], { fold: [15] }],
		["to words, beside a free stroke, the pane gone: none of it goes in", true, 0, "words", [], { pane: false }],
	] as [string, boolean, number, string, number[][], object?][])("attached ink, %s", async (_, beside, off, to, runs, pane) => {
		const doc = words(20), s = strokeOn(12, doc), from = doc.line(12).from, at = s.points[0]!;
		const target = targetAt(off ? "other words ".repeat(40) : doc.toString(), from, from + 4, "range");
		const on = { target, ref: { x: 0, y: 0 }, layout: { width: 892, font: 26 }, probe: { id: s.id, x: at.x, y: at.y } };
		const ride = { v: 3, id: "ride", strokeIds: [s.id], target: { kind: "image", image: "pic" }, ref: { x: 0, y: 0 } }, pin = { v: 3, id: "pin", image: "pic", ...on };
		const attachments = to === "words" ? [{ v: 1, id: "tie", strokeIds: [s.id], ...on }] : [to === "picture" && packed(pin as never), packed(ride as never)].filter(Boolean);
		const disk = diskWith(doc, { strokes: beside ? [s, strokeOn(15, doc)] : [s], attachments: attachments as never }), n = await started(disk);
		Object.assign(n.state, pane);
		n.type(3, "\na line more");
		await n.quit();
		expect(recordsOf(disk).map((r) => r[3])).toEqual(runs);
		expect((await started(disk)).lines()).toEqual(!beside ? [12] : runs.length ? [12, 16] : [12, 15]);
	});
	const onWord = (twice: boolean) => {
		const rows = Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`), same = ["a paragraph of the note that stands here", "these words", "and a paragraph that follows upon it all"];
		rows.splice(6, 3, ...same);
		if (twice) rows.splice(12, 3, ...same);
		const doc = Text.of(rows), s = strokeOn(8, doc), from = doc.line(8).from + 6, at = s.points[0]!;
		const tie = { v: 1, id: "tie", strokeIds: [s.id], target: targetAt(doc.toString(), from, from + 5, "range"), ref: { x: 0, y: 0 }, layout: { width: 892, font: 26 }, probe: { id: s.id, x: at.x, y: at.y } };
		return { doc, tie, strokes: [s, strokeOn(18, doc)] };
	};
	it.each([
		["stands once, a letter typed above: the free ink goes along", false, 3, "a", [[-1, 0, 0, 1, 0, 0]]],
		["stands twice, a letter typed above both, so the next start finds none of the two: none of it goes in", true, 3, "a", []],
		["stands twice, a line typed under it, so it is where the file has it: the free ink goes along", true, 16, "\na line more", [[-1, 0, 0, 1, 1, ROW]]],
	] as [string, boolean, number, string, number[][]][])("attached ink whose word %s", async (_, twice, line, letters, runs) => {
		const { doc, tie, strokes } = onWord(twice), disk = diskWith(doc, { strokes, attachments: [tie] as never }), n = await started(disk);
		n.type(line, letters);
		await n.quit();
		expect(recordsOf(disk).map((r) => r[3])).toEqual(runs);
	});
	it("ink tied to a word since the ink file was written, and that not in it yet: it goes in as the free ink the file has", async () => {
		const { doc, tie, strokes } = onWord(false), disk = diskWith(doc, { strokes }), n = await started(disk);
		n.ink.setAttachments(NOTE, [tie] as never, false);
		n.type(3, "\na line more");
		await n.quit();
		expect([recordsOf(disk).map((r) => r[3]), (await started(disk)).lines()]).toEqual([[[2, 1, ROW]], [9, 19]]);
	});
	it("a stroke of the file with no line at all, beside one that has its line: none of the two goes in", async () => {
		const doc = words(20), old = strokeOn(12, doc);
		delete old.lineAnchor;
		for (const read of [false, true]) {
			const disk = diskWith(doc, { strokes: [old, strokeOn(15, doc)] }), n = await started(disk);
			if (read) n.read(20);
			n.type(3, "\na line more");
			await n.quit();
			expect([disk.local.size, n.writes()]).toEqual([0, 0]);
			await asTheFile(disk);
		}
	});
	it("a stroke wiped out, and its save not on the disk yet: it does not stand in the way", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		n.ink.record(NOTE).strokes.shift();
		keepMovedLines();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[-1, 0, 0, 1, 1, ROW]]);
	});
	it("one tied anew in a narrow pane after the record was made: the next line typed takes the record away", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		await rested();
		expect(recordsOf(disk), "premise: a record").toHaveLength(1);
		n.anchors.setSignature({ ...SIG, width: 700 });
		n.read(14);
		n.type(3, "\nand one");
		expect(recordsOf(disk)[0]![2], "until then it is of another text than the note's").not.toBe(textStamp(n.state.doc));
		await rested();
		expect(disk.local.size).toBe(0);
		await asTheFile(disk);
	});
	it("one tied anew in a narrow pane above the line typed: the file's line still names its words, and the rest goes along", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(5, doc), strokeOn(15, doc)] }), n = await started(disk);
		n.anchors.setSignature({ ...SIG, width: 700 });
		n.read(6);
		n.anchors.setSignature(SIG);
		expect(n.ink.strokes(NOTE).map((s) => s.lineAnchor!.width), "premise").toEqual([700, SIG.width]);
		n.type(9, "\na line more");
		await n.quit();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[-1, 0, 0, 1, 1, ROW]]);
		expect((await started(disk)).lines()).toEqual([5, 16]);
	});
	it("one of the file in a text column of another width, above the line typed: none goes in", async () => {
		const doc = words(20), other = strokeOn(5, doc);
		other.lineAnchor!.width = 700;
		const disk = diskWith(doc, { strokes: [other, strokeOn(15, doc)] }), n = await started(disk);
		n.type(9, "\na line more");
		await n.quit();
		expect(disk.local.size).toBe(0);
		await asTheFile(disk);
	});
	it.each([["", false], [", tied since to the row it stood on", true]] as const)("a line of the file that no longer named its words%s, beside one that did: none of the two goes in", async (_, read) => {
		const doc = words(20), stale = strokeOn(12, doc, "stale");
		stale.lineAnchor!.above = (stale.lineAnchor!.above! ^ 1) >>> 0;
		const disk = diskWith(doc, { strokes: [stale, strokeOn(15, doc)] }), n = await started(disk);
		if (read) n.read(20);
		expect(n.sound(), "premise").toBe(read);
		n.type(3, "\na line more");
		await n.quit();
		expect(disk.local.size).toBe(0);
		await asTheFile(disk);
	});
	it("a line of the file with no sum over the text above it goes along, and has one at the next start", async () => {
		const doc = words(20), bare = strokeOn(12, doc);
		delete bare.lineAnchor!.above;
		const disk = diskWith(doc, { strokes: [bare] }), n = await started(disk);
		n.type(3, "\na line more");
		await n.quit();
		const again = await started(disk);
		expect([again.lines(), again.sound(), again.writes()]).toEqual([[13], true, 0]);
		disk.text = Text.of([...disk.text.toString().split("\n"), "a line from elsewhere"]);
		await asTheFile(disk);
	});
	it("a line taken anew between the writing of a save and its landing: the record is not counted from a line the file does not name", async () => {
		const doc = words(20), far = strokeOn(14, doc).lineAnchor!, stale = { ...strokeOn(12, doc), lineAnchor: { ...far, above: (far.above! ^ 1) >>> 0 } };
		const disk = diskWith(doc, { strokes: [stale] }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		disk.adapter.rename = async (from: string, to: string) => {
			if (to === FILE) n.read(20);
			return put(from, to);
		};
		n.pen(17, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect([file(disk).strokes.map((s) => s.lineAnchor!.line), n.lines()], "premise: the file has the line of before").toEqual([[14, 17], [12, 17]]);
		n.type(3, "\na line more");
		await n.quit();
		n.killed();
		expect(recordsOf(disk).map((r) => r[3]), "premise: a record, counted from the line in memory").toEqual([[2, 1, ROW]]);
		await asTheFile(disk);
	});
	describe("typed in a pane of another width than the ink was written at", () => {
		const narrow = { ...SIG, width: 700 };
		const widths = (n: Awaited<ReturnType<typeof started>>): number[] => n.ink.strokes(NOTE).map((s) => s.lineAnchor!.width);
		it.each([["the ink not tied again there", 0, false], ["some of it tied again there", 13, false], ["all of it tied again there", 16, false], ["some of it tied again there, and the pane as wide as before again", 13, true]] as const)("%s: none of it goes in", async (_, read, back) => {
			const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), n = await started(disk);
			n.anchors.setSignature(narrow);
			if (read > 0) n.read(read);
			expect(widths(n), "premise").toEqual([12, 15].map((line) => (line < read ? narrow : SIG).width));
			if (back) n.anchors.setSignature(SIG);
			n.type(3, "\na line more");
			await n.quit();
			said.push(`SUM typed above at another width, lines to ${read} read there${back ? ", back at the file's" : ""} | now on ${n.lines().join(" ")}`);
			expect(disk.local.size).toBe(0);
			await asTheFile(disk);
		});
		it("one old stroke tied at another width in the file, and tied again at this one since: none of the note's ink goes in", async () => {
			const doc = words(20), old = strokeOn(12, doc);
			old.lineAnchor!.width = narrow.width;
			const disk = diskWith(doc, { strokes: [old, strokeOn(15, doc)] }), n = await started(disk);
			n.read(20);
			expect(widths(n), "premise").toEqual([SIG.width, SIG.width]);
			n.type(3, "\na line more");
			await n.quit();
			expect(disk.local.size).toBe(0);
			await asTheFile(disk);
		});
	});
	it("the ink's own row parted in two at another text size: its line goes along, at the top it has in the ink's own size", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc), strokeOn(15, doc)] }), n = await started(disk), row = doc.line(12);
		n.state.size = 1.25;
		n.anchors.setSignature({ width: SIG.width * 1.25, fontPx: SIG.fontPx * 1.25, charWidth: SIG.charWidth * 1.25 }, false, 1.25);
		n.read(20);
		n.change({ from: row.from + 4, insert: "\n" });
		n.type(3, "\na line more");
		await n.quit();
		const ends = n.ink.strokes(NOTE).map((s) => s.lineAnchor!);
		expect(ends.map((a) => a.fontPx), "premise: the ink of that row is tied anew at that size").toEqual([SIG.fontPx * 1.25, SIG.fontPx]);
		const again = await started(disk);
		expect([again.lines(), again.sound(), again.ink.strokes(NOTE).map((s) => s.lineAnchor!.top)]).toEqual([[13, 17], true, ends.map((a) => a.top)]);
		expect(ends.map((a) => a.top)).toEqual([12 * ROW, 16 * ROW]);
	});
	it("a landed save whose lines cannot be read: no record, nobody is told, and the save stands", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter), fault = vi.spyOn(console, "error").mockImplementation(() => undefined);
		disk.adapter.rename = async (from: string, to: string) => { if (to === FILE) n.type(3, "\na line more"); return put(from, to); };
		n.pages.onLanded = (id, page, json) => linesLanded(id, page, json.slice(0, -40));
		n.pen(15, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		await rested();
		await n.quit();
		const faults = fault.mock.calls.length;
		fault.mockRestore();
		expect([n.writes(), file(disk).strokes.map((s) => s.id), disk.local.size, n.told, faults > 0]).toEqual([1, ["on-12", "new"], 0, [], true]);
		await asTheFile(disk);
	});
	it.each([
		["nothing of this device's waits to be saved", false, -1], ["a stroke of this device's waits to be saved", true, -1],
		["half a second after a word was typed in the ink's own row", false, 500], ["3 s after a word was typed in the ink's own row", false, 3000],
	] as const)("another device's ink file with one stroke more comes in after the record was taken, %s: the strokes and the files as with nothing kept", async (_, waits, typed) => {
		const walk = async (kept: boolean): Promise<unknown> => {
			const disk = await typedAbove();
			if (!kept) disk.local.clear();
			const n = await started(disk);
			expect(n.lines(), "premise").toEqual([kept ? 13 : 12]);
			if (waits) n.pen(17, "mine");
			if (typed >= 0) { n.type(13, " more"); await vi.advanceTimersByTimeAsync(typed); }
			disk.adapter.externalWrite(FILE, serializePage({ ...file(disk), strokes: [...file(disk).strokes, strokeOn(18, words(20), "theirs")] }));
			const took = await n.ink.adoptExternal(NOTE, () => true);
			await vi.advanceTimersByTimeAsync(60_000);
			if (!waits) n.pen(17, "mine");
			await vi.advanceTimersByTimeAsync(60_000);
			await n.quit();
			const ids = file(disk).strokes.map((s) => s.id);
			expect(new Set(ids).size, "each once").toBe(ids.length);
			if (!waits) expect(disk.adapter.files.size, "the files").toBe(1);
			return { took: took.outcome, ids, held: n.ink.strokes(NOTE).map((s) => s.id), files: disk.adapter.files.size, writes: n.writes() };
		};
		const bare = await walk(false);
		said.push(`SUM another device's file after the record was taken, ${waits ? "a stroke waiting" : "nothing waiting"} | ${JSON.stringify(bare)}`);
		expect(await walk(true)).toEqual(bare);
	});
	it.each([["text typed above it and in its own row", false, 1], ["text typed, and the stroke moved here", true, 3]] as const)("another device's ink file comes in, and since this device's own there was %s: files in the end", async (_, moved, files) => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		n.type(13, " more");
		if (moved) {
			const list = n.ink.record(NOTE).strokes, s = list[0]!, points = s.points.map((p) => ({ ...p, y: p.y + 3 }));
			list[0] = { ...s, points, bbox: computeBBox(points, 2), lineAnchor: translatedAnchor(s.lineAnchor!, 3) };
		}
		disk.adapter.externalWrite(FILE, serializePage({ ...file(disk), strokes: [...file(disk).strokes, strokeOn(18, doc, "theirs")] }));
		expect((await n.ink.adoptExternal(NOTE, () => true)).outcome).toBe("adopted");
		expect(disk.adapter.files.size).toBe(files);
	});
	it("another device's ink file comes in after a word was typed in the row of a stroke written here, whose save was on its way then: one ink file, and none beside it", async () => {
		const doc = words(20), disk = diskWith(doc, {}), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		let typed = false;
		disk.adapter.rename = async (from: string, to: string) => { if (!typed && to === FILE) { typed = true; n.type(12, " more"); } return put(from, to); };
		n.pen(12, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		await rested();
		const [here, filed] = [n.ink.strokes(NOTE)[0]!.lineAnchor!, file(disk).strokes[0]!.lineAnchor!];
		expect([typed, here.y !== filed.y, Math.abs(here.y - filed.y) < 0.01, here.key !== filed.key], "premise: the file has it rounded, on the row as it was").toEqual([true, true, true, true]);
		disk.adapter.externalWrite(FILE, serializePage({ ...file(disk), strokes: [...file(disk).strokes, strokeOn(18, doc, "theirs")] }));
		expect((await n.ink.adoptExternal(NOTE, () => true)).outcome).toBe("adopted");
		expect(disk.adapter.files.size).toBe(1);
	});
	it("another device's ink file put in place of the one it was made against", async () => {
		const disk = await typedAbove();
		disk.adapter.externalWrite(FILE, serializePage({ ...file(disk), strokes: [...file(disk).strokes, strokeOn(17, words(20), "theirs")] }));
		await asTheFile(disk);
		expect(disk.local.size, "and it does not come back").toBe(0);
	});
	it("another device's ink file taken in while the note is open, and a line typed after it: the record is made against that file", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		const theirs = serializePage({ ...file(disk), strokes: [...file(disk).strokes, strokeOn(17, doc, "theirs")] });
		disk.adapter.externalWrite(FILE, theirs);
		expect(await n.ink.adoptExternal(NOTE, () => true)).toMatchObject({ outcome: "adopted" });
		n.type(3, "\na line more");
		await n.quit();
		const again = await started(disk);
		expect([again.lines(), again.sound(), inkText(disk) === theirs]).toEqual([[13, 18], true, true]);
	});
	it("another device's ink file taken in while the note is open: its strokes are all there, and nothing is written", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), n = await started(disk);
		n.type(3, "\na line more");
		await rested();
		expect(recordsOf(disk), "premise: a record").toHaveLength(1);
		const theirs = serializePage({ ...file(disk), strokes: [...file(disk).strokes, strokeOn(17, doc, "theirs")] });
		disk.adapter.externalWrite(FILE, theirs);
		expect(await n.ink.adoptExternal(NOTE, () => true)).toMatchObject({ outcome: "adopted" });
		await n.quit();
		expect([inkText(disk) === theirs, disk.local.size]).toEqual([true, 0]);
		await asTheFile(disk);
		expect(file(disk).strokes.map((s) => s.id)).toEqual(["on-12", "theirs"]);
	});
	it("the text changed while the app was closed; with the text back as it was, the record holds again", async () => {
		const disk = await typedAbove(), text = disk.text;
		disk.text = Text.of(["a line from elsewhere", ...text.toString().split("\n")]);
		await asTheFile(disk);
		disk.text = text;
		expect((await started(disk)).lines()).toEqual([13]);
	});
	it("a copy of the note with a page of its own", async () => {
		const disk = await typedAbove(), copy = "0a1b2c3d-0000-4000-8000-000000000002";
		disk.adapter.externalWrite(fileOf(copy), serializePage({ ...file(disk), pageId: copy }));
		await asTheFile(disk, "copy.md", copy);
	});
	it("the note renamed: its record goes with it", async () => {
		const disk = await typedAbove();
		expect((await started(disk, "renamed.md")).lines()).toEqual([13]);
	});
	it("the note deleted: its record goes too", async () => {
		const disk = await typedAbove(), n = await started(disk), before = disk.local.size;
		n.ink.handleDelete(NOTE);
		expect([before, disk.local.size]).toEqual([1, 0]);
	});
	it("a storage that is full or refuses", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), was = inkText(disk), n = await started(disk);
		let refused = 0;
		setMovedLineStore({ load: () => null, save: () => { refused++; throw new Error("quota"); } });
		n.type(3, "\na line more");
		await n.quit();
		expect([refused, n.writes(), inkText(disk) === was]).toEqual([1, 0, true]);
		await asTheFile(disk);
	});
	it("a storage that cannot be read once: the records of other notes stay in it, and this note's comes with the next change", async () => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] }), other = ["another note", "f", "t", [1, 1, 1]], fault = vi.spyOn(console, "error").mockImplementation(() => undefined);
		disk.local.set(KEY, JSON.stringify([other]));
		const n = await started(disk), get = disk.local.get.bind(disk.local);
		let broken = true;
		setMovedLineStore({ load: (k) => { if (broken) throw new Error("not now"); return JSON.parse(get(k) ?? "null"); }, save: (k, v) => void disk.local.set(k, JSON.stringify(v)) });
		n.type(3, "\na line more");
		await rested();
		const faults = fault.mock.calls.length;
		fault.mockRestore();
		expect([recordsOf(disk), faults > 0]).toEqual([[other], true]);
		broken = false;
		n.type(3, "\nand one");
		await rested();
		expect(recordsOf(disk).map((r) => [r[0], r[3]])).toEqual([["another note", [1, 1, 1]], [ID, [1, 2, 2 * ROW]]]);
	});
	it.each([["not a list", { a: 1 }], ["records of another form", [[ID, "x"], [ID, "x", "y", [1, 2]], 7, null]]])("a storage that holds %s", async (_, junk) => {
		const doc = words(20), disk = diskWith(doc, { strokes: [strokeOn(12, doc)] });
		disk.local.set(KEY, JSON.stringify(junk));
		await asTheFile(disk);
	});
});

describe("how much is kept", () => {
	const many = (count: number, doc: Text): InkStroke[] => Array.from({ length: count }, (_, i) => strokeOn(400 + i, doc));
	it.each([550, 2000])("%i strokes that moved alike are one run", async (count) => {
		const doc = words(2500), disk = diskWith(doc, { strokes: many(count, doc) }), n = await started(disk);
		n.type(5, "\na line more");
		await n.quit();
		expect(recordsOf(disk).map((r) => r[3])).toEqual([[count, 1, ROW]]);
		said.push(`SUM ${count} strokes moved alike | ${disk.local.get(KEY)!.length} letters`);
	});
	it("a note with more runs than the cap gets none, one at the cap gets its whole record", async () => {
		const doc = words(200);
		for (const [count, held] of [[550, 1], [RUNS_MAX, 1], [RUNS_MAX + 1, 0]] as const) {
			const disk = diskWith(doc, { strokes: Array.from({ length: count }, (_, i) => strokeOn(i % 2 ? 3 : 30 + (i % 100), doc, `s${i}`)) }), n = await started(disk);
			n.type(20, "\na line more");
			await n.quit();
			expect(recordsOf(disk)).toHaveLength(held);
			said.push(`SUM ${count} strokes, every one a run | ${disk.local.get(KEY)?.length ?? 0} letters`);
			if (held) expect((await started(disk)).lines().slice(0, 4)).toEqual([31, 3, 33, 3]);
		}
	});
	it("the oldest record goes first over the cap of notes, and over the cap of letters", async () => {
		const doc = words(20), of = (id: string, text: string): unknown => [id, "f", text, [1, 1, 1]];
		for (const old of [Array.from({ length: NOTES_MAX }, (_, i) => of(`note ${i}`, "t")), [of("note 0", "x".repeat(CHARS_MAX - 100)), of("note 1", "t")]]) {
			const disk = diskWith(doc, { strokes: [strokeOn(12, doc)] });
			disk.local.set(KEY, JSON.stringify(old));
			const n = await started(disk);
			n.type(3, "\na line more");
			await n.quit();
			const ids = recordsOf(disk).map((r) => r[0]);
			expect([ids.includes("note 0"), ids.includes("note 1"), ids.at(-1), ids.length]).toEqual([false, true, ID, old.length]);
		}
	});
	it("a save landed around a letter: the record reads what was written", async () => {
		const doc = words(5000), strokes = many(1500, doc).map((s) => ({ ...s, points: Array.from({ length: 170 }, (_, i) => ({ ...s.points[i % 4]!, x: 10 + i * 1.37, pressure: 0.3 + (i % 7) / 20, t: i * 4 })) }));
		const disk = diskWith(doc, { strokes: strokes.map((s) => ({ ...s, bbox: computeBBox(s.points, 2) })) }), n = await started(disk), put = disk.adapter.rename.bind(disk.adapter);
		disk.adapter.rename = async (from: string, to: string) => { if (to === FILE) n.type(3, "\na line more"); return put(from, to); };
		n.pen(300, "new");
		await vi.advanceTimersByTimeAsync(WRITTEN_MS);
		expect(n.writes(), "premise: one save").toBe(1);
		const t = clock();
		keepMovedLines();
		said.push(`SUM a save landed around a letter, 1,500 strokes, 5,000 rows, an ink file of ${(inkText(disk).length / 1e6).toFixed(1)} MB | the record ${(clock() - t).toFixed(1)} ms, ${disk.local.get(KEY)?.length} letters`);
		n.killed();
		expect((await started(disk)).sound()).toBe(true);
	});
	it("what the question costs whether every stroke can go in: 2,000 strokes, 12,000 rows, the last one in the way", async () => {
		const doc = words(12_000), strokes = many(2000, doc), last = strokes[1999]!, text = doc.toString();
		last.lineAnchor!.above = (last.lineAnchor!.above! ^ 1) >>> 0;
		const groups = Array.from({ length: 100 }, (_, g) => ({ v: 1, id: `g${g}`, strokeIds: Array.from({ length: 10 }, (_, k) => strokes[g * 20 + k * 2]!.id), target: targetAt(text, doc.line(400 + g * 20).from, doc.line(400 + g * 20).to, "range"), ref: { x: 0, y: 0 }, layout: { width: 892, font: 26 }, probe: { id: strokes[g * 20]!.id, x: 0, y: 0 } }));
		const disk = diskWith(doc, { strokes, attachments: groups as never }), n = await started(disk), took: number[] = [];
		for (let i = 0; i < 20; i++) {
			n.type(5, i % 5 ? "a" : "\na line more");
			const t = clock();
			keepMovedLines();
			took.push(clock() - t);
		}
		said.push(`SUM the question, 2,000 strokes, 100 groups of ten on their words, 12,000 rows, the last stroke in the way | the first ${took[0]!.toFixed(1)} ms, then ${took.slice(1).sort((a, b) => a - b)[9]!.toFixed(1)} in the middle, ${Math.max(...took.slice(1)).toFixed(1)} at most`);
		expect(disk.local.size).toBe(0);
		const whole = diskWith(doc, { strokes: many(2000, doc), attachments: groups as never }), m = await started(whole);
		m.type(5, "\na line more");
		keepMovedLines();
		expect(recordsOf(whole).map((r) => [r[3].length / 3, r[3].slice(0, 6)])).toEqual([[2000, [-1, 0, 0, 1, 1, ROW]]]);
	});
	it("ten minutes of typing above 2,000 strokes write no ink file, and a record at each long rest", async () => {
		const doc = Text.of(Array.from({ length: 12_000 }, (_, i) => `line ${i + 1} with words enough to fill a row of the page from side to side`));
		const disk = diskWith(doc, { strokes: many(2000, doc) }), was = inkText(disk), n = await started(disk), took: number[] = [];
		let ms = 0, letters = 0, most = 0, made = 0;
		const save = disk.local.set.bind(disk.local);
		disk.local.set = (k, v) => { made++; return save(k, v); };
		for (let sentence = 1; ms < 600_000; sentence++) {
			for (let i = 0; i < 40; i++) {
				const t = clock();
				n.type(5, i === 39 ? "\nnext" : "a");
				most = Math.max(most, clock() - t);
				letters++;
				await vi.advanceTimersByTimeAsync(200);
				ms += 200;
			}
			const wait = sentence % 5 === 0 ? 12_000 : 1500;
			if (wait > TYPED_REST_MS) { const t = clock(); keepMovedLines(); took.push(clock() - t); }
			await vi.advanceTimersByTimeAsync(wait);
			ms += wait;
		}
		said.push(`SUM ten minutes, 2,000 strokes, 12,000 rows | ${letters} letters typed, ${n.writes()} writes of the ink file, ${made} records, the longest letter ${most.toFixed(1)} ms, the records ${took.map((r) => r.toFixed(1)).join(" ")} ms`);
		const hash = Array.from({ length: 20 }, () => { const t = clock(); textStamp(n.state.doc); return clock() - t; }).sort((a, b) => a - b);
		said.push(`SUM the hash of the whole text alone, 12,000 rows, ${n.state.doc.length} letters | ${hash[10]!.toFixed(2)} ms in the middle, ${hash[19]!.toFixed(2)} ms at most`);
		expect([n.writes(), inkText(disk) === was, made]).toEqual([0, true, Math.floor(ms / 58_000)]);
	}, 60_000);
});
