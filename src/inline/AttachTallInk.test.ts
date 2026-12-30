import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { BlockType } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors } from "./LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

type Block = { from: number; to: number; top: number; bottom: number; type: BlockType };
type Box = { x: number; y: number; width: number; height: number };

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

function textBlocks(doc: Text, lh: number, first = 1, top = 0): Block[] {
	const out: Block[] = [];
	for (let n = first; n <= doc.lines; n++) {
		const l = doc.line(n);
		out.push({ from: l.from, to: l.to, top: top + (n - first) * lh, bottom: top + (n - first + 1) * lh, type: BlockType.Text });
	}
	return out;
}

function attach(path: string, doc: Text, blocks: Block[], box: Box, o: { scaleY?: number; fontZoom?: number; lineHeight: number; pictures?: Record<string, Box> }) {
	const rec = inlineInk.record(path), pictures = Object.entries(o.pictures ?? {});
	rec.images = pictures.map(([id, at], z) => ({ id, ...at, z }));
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.strokes = [strokeAt("s1", 10, 36)];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const lineBlockAtHeight = (h: number) =>
		blocks.find((b) => h >= b.top && (h < b.bottom || b.top === b.bottom)) ?? (h < blocks[0]!.top ? blocks[0]! : blocks[blocks.length - 1]!);
	const lineBlockAt = (pos: number) => blocks.find((b) => pos >= b.from && pos <= b.to) ?? blocks[blocks.length - 1]!;
	const measures: { read: () => unknown }[] = [];
	const view = { scaleY: o.scaleY ?? 1, defaultLineHeight: o.lineHeight, state: { doc }, lineBlockAtHeight, lineBlockAt, requestMeasure: (m: { read: () => unknown }) => measures.push(m) };
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const anchors = new LineAnchors(() => null, () => false);
	anchors.sig = { width: 600, fontPx: 16, charWidth: 8 };
	const selection = new SelectionModel();
	selection.selectExactly(["s1"], pictures.map(([id]) => id));
	Object.assign(overlay, {
		pinchRefScale: null, pinchPreview: false,
		view, fontZoom: o.fontZoom ?? 1, lineAnchorState: anchors, selection, filePath: () => path, selectionBounds: () => box,
		followRefAt: () => ({ x: 0, y: 0 }),
	});
	anchors.tracks(path, inlineInk.strokes(path));
	const answered = overlay.attachSelected();
	type Pick = { target: { kind: string; from: number; to: number; text: string } };
	const read = measures[0]?.read();
	if (read instanceof Map) return { answered, target: null, lines: Object.fromEntries([...(read as Map<string, Pick>)].map(([id, p]) => [id, p.target.text])) };
	if (read === "empty") return { answered, target: null, lines: read };
	const m = read as Pick | null | undefined;
	return { answered, target: m ? { kind: m.target.kind, from: m.target.from, to: m.target.to, text: m.target.text } : null };
}

const ORION_NOTE = Text.of(["---", "handwriting-page-id: a0af7bc7-bddb-4c6c-86b2-1737d50ad6dd", "---", "", "This is the test"]);
const ORION_LH = 34.8;
const ORION = { scaleY: 2.32, fontZoom: 10 / 12, lineHeight: ORION_LH };
const ORION_BLOCKS: Block[] = [
	{ from: 0, to: ORION_NOTE.line(3).to, top: 0, bottom: 0, type: BlockType.WidgetRange },
	...textBlocks(ORION_NOTE, ORION_LH, 4),
];

describe("attach with a selection taller than its line", () => {
	it("tall ink through the words of the note's last line, its centre under that line: attaches to that line", () => {
		const r = attach("tall-orion.md", ORION_NOTE, ORION_BLOCKS, { x: 85.8, y: -26.57, width: 34, height: 177.33 }, ORION);
		expect(r.answered, "tall ink on a text line attaches").toBe(true);
		expect(r.target, "to the note's line").toEqual({ kind: "paragraph", from: 67, to: 83, text: "This is the test" });
	});

	it("tall ink over two text lines takes the one nearest its centre, not the first it overlaps", () => {
		const doc = Text.of(["Title words", "", "This is the test"]);
		const r = attach("tall-two-lines.md", doc, textBlocks(doc, 30), { x: 10, y: 6, width: 30, height: 255 }, { lineHeight: 30 });
		expect(r.answered, "tall ink attaches").toBe(true);
		expect(r.target?.text, "to the line nearest the box's centre").toBe("This is the test");
	});

	it("a centre on a blank line between two overlapped text lines takes the nearer one", () => {
		const doc = Text.of(["Alpha", "", "Beta"]);
		const r = attach("blank-between-nearer.md", doc, textBlocks(doc, 30), { x: 10, y: 20, width: 30, height: 60 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches").toBe(true);
		expect(r.target?.text, "to the nearer line, Beta").toBe("Beta");
	});

	it("a centre on a blank line as far from both overlapped text lines takes the upper one", () => {
		const doc = Text.of(["Alpha", "", "Beta"]);
		const r = attach("blank-between-tie.md", doc, textBlocks(doc, 30), { x: 10, y: 15, width: 30, height: 60 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches").toBe(true);
		expect(r.target?.text, "a tie takes the upper line, Alpha").toBe("Alpha");
	});

	it("a centre above the note's first line, the box overlapping it: attaches to the first line", () => {
		const doc = Text.of(["First line", "Second line"]);
		const r = attach("above-first.md", doc, textBlocks(doc, 30), { x: 10, y: -60, width: 30, height: 80 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches").toBe(true);
		expect(r.target?.text, "to line 1").toBe("First line");
	});

	it("a box that overlaps only a widget block attaches nothing", () => {
		const doc = Text.of(["Alpha", "![[embed]]"]);
		const blocks: Block[] = [
			{ from: 0, to: 5, top: 0, bottom: 30, type: BlockType.Text },
			{ from: 6, to: 16, top: 30, bottom: 90, type: BlockType.WidgetRange },
		];
		const r = attach("widget-only.md", doc, blocks, { x: 10, y: 40, width: 30, height: 100 }, { lineHeight: 30 });
		expect(r.answered, "a widget is not a text line: nothing attaches").toBe(false);
	});

	it("Orion's two saved strokes, 235 px under the note's last line, attach nothing", () => {
		const r = attach("saved-strokes-below.md", ORION_NOTE, ORION_BLOCKS, { x: 80.84, y: 136.05, width: 62.27, height: 43.18 }, ORION);
		expect(r.answered, "ink under all the text attaches nothing").toBe(false);
	});

	it("control: a box whose centre is on a text line still takes that line", () => {
		const doc = Text.of(["Alpha", "Beta", "Gamma"]);
		const r = attach("centre-on-line.md", doc, textBlocks(doc, 30), { x: 10, y: 25, width: 30, height: 45 }, { lineHeight: 30 });
		expect(r.target?.text, "the centre's line").toBe("Beta");
	});

	it("control: a box a quarter line under a text line's bottom still takes that line (an underline)", () => {
		const doc = Text.of(["Alpha", "", "Beta"]);
		const r = attach("underline.md", doc, textBlocks(doc, 30), { x: 10, y: 31, width: 30, height: 10 }, { lineHeight: 30 });
		expect(r.target?.text, "the line above").toBe("Alpha");
	});
});

describe("attach with a picture selected: the line under its top edge, else the line ink in its place would take, else text it touches", () => {
	const doc = Text.of(["Alpha", "", "Beta", "Gamma"]);
	const at = (y: number, height: number): Box => ({ x: 10, y, width: 80, height });
	const pin = (path: string, pictures: Record<string, Box>, note = doc, blocks = textBlocks(note, 30)) =>
		attach(path, note, blocks, at(0, 1), { lineHeight: 30, pictures }).lines;

	it("only its top edge over an empty line: pinned to the text line under its middle", () => {
		expect(pin("picture-empty-line.md", { pic: at(40, 70) })).toEqual({ pic: "Beta" });
	});

	it("only its top edge over a table, a callout or an embed: pinned to the text line under its middle", () => {
		const note = Text.of(["Alpha", "![[note]]", "Beta"]);
		const blocks: Block[] = [
			{ from: 0, to: 5, top: 0, bottom: 30, type: BlockType.Text },
			{ from: 6, to: 15, top: 30, bottom: 90, type: BlockType.WidgetRange },
			{ from: 16, to: 20, top: 90, bottom: 120, type: BlockType.Text },
		];
		expect(pin("picture-widget.md", { pic: at(80, 60) }, note, blocks)).toEqual({ pic: "Beta" });
		expect(pin("picture-on-widget.md", { pic: at(35, 40) }, note, blocks)).toBe("empty");
	});

	it("its top edge and its middle over no text, the middle over a table, a callout or an embed: pinned to the text line it touches nearest its middle", () => {
		const note = Text.of(["", "Alpha", "![[note]]", "Beta", "Gamma"]);
		const blocks: Block[] = [
			{ from: 0, to: 0, top: 0, bottom: 30, type: BlockType.Text },
			{ from: 1, to: 6, top: 30, bottom: 60, type: BlockType.Text },
			{ from: 7, to: 16, top: 60, bottom: 150, type: BlockType.WidgetRange },
			{ from: 17, to: 21, top: 150, bottom: 180, type: BlockType.Text },
			{ from: 22, to: 27, top: 180, bottom: 210, type: BlockType.Text },
		];
		expect(pin("picture-foot.md", { pic: at(80, 110) }, note, blocks)).toEqual({ pic: "Beta" });
		expect(pin("picture-round-widget.md", { pic: at(20, 185) }, note, blocks)).toEqual({ pic: "Beta" });
		expect(pin("picture-round-widget-2.md", { pic: at(20, 140) }, note, blocks)).toEqual({ pic: "Alpha" });
	});

	describe("a drawn callout", () => {
		const note = Text.of(["Alpha", "> [!note] Title", "> Body words", "", "Beta"]);
		const blocks: Block[] = [
			{ from: 0, to: 5, top: 0, bottom: 30, type: BlockType.Text },
			{ from: note.line(2).from, to: note.line(3).to, top: 30, bottom: 120, type: BlockType.WidgetRange },
			...textBlocks(note, 30, 4, 120),
		];

		it("under its top edge, its middle or its foot on text: pinned to that text", () => {
			expect(pin("picture-callout-middle.md", { pic: at(100, 110) }, note, blocks), "100..210, its middle 155").toEqual({ pic: "Beta" });
			expect(pin("picture-callout-foot.md", { pic: at(40, 120) }, note, blocks), "40..160, its middle 100").toEqual({ pic: "Beta" });
		});

		it("wholly on it, or down to the empty line under it: refused with \"No text under the ink\"", () => {
			expect(pin("picture-on-callout.md", { pic: at(40, 70) }, note, blocks), "40..110").toBe("empty");
			expect(pin("picture-callout-empty-line.md", { pic: at(100, 45) }, note, blocks), "100..145").toBe("empty");
		});
	});

	it("hidden front matter under its top edge: pinned to the text line within two lines, as ink there", () => {
		const r = attach("picture-front-matter.md", ORION_NOTE, ORION_BLOCKS, at(0, 1), { ...ORION, pictures: { pic: at(-20, 15) } });
		expect(r.lines).toEqual({ pic: "This is the test" });
	});

	it("several pictures: each its own line, and one with no text in reach refuses them all, as before", () => {
		expect(pin("pictures-own.md", { top: at(10, 100), low: at(40, 70) })).toEqual({ top: "Alpha", low: "Beta" });
		const long = Text.of(["Alpha", "", "", "", "", "", "", ""]);
		expect(pin("picture-no-text.md", { top: at(10, 20), low: at(150, 50) }, long)).toBe("empty");
	});

	it("control: text under its top edge is its line, wherever its middle is", () => {
		expect(pin("picture-top-edge.md", { pic: at(10, 110) })).toEqual({ pic: "Alpha" });
	});
});

describe("attach across a gap: the nearest text line up to two lines from the box", () => {
	const para = (doc: Text, n: number) => ({ kind: "paragraph", from: doc.line(n).from, to: doc.line(n).to, text: doc.line(n).text });

	it("a: Alan's case, a box starting a few px under the note's last line and running ten lines down, attaches to it", () => {
		const r = attach("gap-orion.md", ORION_NOTE, ORION_BLOCKS, { x: 85.8, y: 39, width: 34, height: 180 }, ORION);
		expect(r.answered, "a box a few px under the text attaches").toBe(true);
		expect(r.target, "to the note's line, as a paragraph").toEqual({ kind: "paragraph", from: 67, to: 83, text: "This is the test" });
	});

	it("b: one blank line between the box and the text above, a gap under two lines: attaches to that line", () => {
		const doc = Text.of(["Alpha", "", "", "", "", "Omega"]);
		const r = attach("gap-blank-above.md", doc, textBlocks(doc, 30), { x: 10, y: 65, width: 30, height: 20 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches across the blank line").toBe(true);
		expect(r.target, "to Alpha, as a paragraph").toEqual(para(doc, 1));
	});

	it("c: a box in a blank gap between two paragraphs, nearer the lower: takes the lower", () => {
		const doc = Text.of(["Alpha", "", "", "", "Beta"]);
		const r = attach("gap-between-nearer.md", doc, textBlocks(doc, 30), { x: 10, y: 75, width: 30, height: 25 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches").toBe(true);
		expect(r.target, "to the nearer line, Beta, as a paragraph").toEqual(para(doc, 5));
	});

	it("c: a box in a blank gap as far from both paragraphs: takes the upper", () => {
		const doc = Text.of(["Alpha", "", "", "", "Beta"]);
		const r = attach("gap-between-tie.md", doc, textBlocks(doc, 30), { x: 10, y: 60, width: 30, height: 30 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches").toBe(true);
		expect(r.target, "a tie takes the upper line, Alpha, as a paragraph").toEqual(para(doc, 1));
	});

	it("d: a gap of two lines exactly attaches", () => {
		const doc = Text.of(["Alpha", "", "", "", ""]);
		const r = attach("gap-two-lines.md", doc, textBlocks(doc, 30), { x: 10, y: 90, width: 30, height: 20 }, { lineHeight: 30 });
		expect(r.answered, "two lines away attaches").toBe(true);
		expect(r.target, "to Alpha").toEqual(para(doc, 1));
	});

	it("d: a gap of two lines and 2 px attaches nothing", () => {
		const doc = Text.of(["Alpha", "", "", "", ""]);
		const r = attach("gap-past-reach.md", doc, textBlocks(doc, 30), { x: 10, y: 92, width: 30, height: 20 }, { lineHeight: 30 });
		expect(r.answered, "past two lines: nothing attaches").toBe(false);
	});

	it("e: a widget block between the box and the only text line in reach attaches nothing", () => {
		const doc = Text.of(["Alpha", "![[pic]]", ""]);
		const blocks: Block[] = [
			{ from: 0, to: 5, top: 0, bottom: 30, type: BlockType.Text },
			{ from: 6, to: 14, top: 30, bottom: 60, type: BlockType.WidgetRange },
			{ from: 15, to: 15, top: 60, bottom: 90, type: BlockType.Text },
		];
		const r = attach("gap-widget-between.md", doc, blocks, { x: 10, y: 65, width: 30, height: 20 }, { lineHeight: 30 });
		expect(r.answered, "a picture in the way: nothing attaches").toBe(false);
	});

	it("e-down: a widget block between the box and the only text line in reach below attaches nothing", () => {
		const doc = Text.of(["", "![[note]]", "Omega"]);
		const blocks: Block[] = [
			{ from: 0, to: 0, top: 0, bottom: 30, type: BlockType.Text },
			{ from: 1, to: 10, top: 30, bottom: 60, type: BlockType.WidgetRange },
			{ from: 11, to: 16, top: 60, bottom: 90, type: BlockType.Text },
		];
		const r = attach("gap-widget-below.md", doc, blocks, { x: 10, y: 5, width: 30, height: 20 }, { lineHeight: 30 });
		expect(r.answered, "a note embed in the way below: nothing attaches").toBe(false);
	});

	it("f: a box above the note's first line, a gap under two lines: attaches to the first line", () => {
		const doc = Text.of(["First line", "Second line"]);
		const r = attach("gap-above-first.md", doc, textBlocks(doc, 30), { x: 10, y: -50, width: 30, height: 30 }, { lineHeight: 30 });
		expect(r.answered, "the box attaches downward").toBe(true);
		expect(r.target, "to line 1, as a paragraph").toEqual(para(doc, 1));
	});

	it("h: hidden front matter (a widget with no height) between the box and the first text line does not stop the reach", () => {
		const r = attach("gap-front-matter.md", ORION_NOTE, ORION_BLOCKS, { x: 85.8, y: -20, width: 34, height: 15 }, ORION);
		expect(r.answered, "the box attaches across hidden front matter").toBe(true);
		expect(r.target, "to the note's line, as a paragraph").toEqual({ kind: "paragraph", from: 67, to: 83, text: "This is the test" });
	});
});
