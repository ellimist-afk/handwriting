import { describe, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { imageCorrections, lineTopIn, shownStrokes } from "./EmbedInkLines";
import { measureSpans, tellPlacedBlock, type HeldTops } from "./EmbedInkMeasure";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { editorLineLayout, lineKey, takeAnchor, type LineView } from "./LineAnchor";
import { readOnlyView, type ViewKind, type ViewSection } from "./readOnlyTableDom.testutil";
import { FDoc, FEl, FText } from "./tableWidgetDom.testutil";

const LINE = 24, MARGIN = 16, PICTURE = 100;
const SIG = { width: 668, fontPx: 16, charWidth: 0 };

type Block = number | readonly number[] | "end" | null;
const standsAt = (block: Block, i: number): boolean => (typeof block === "object" && block !== null ? block.includes(i) : block === i);

interface Shape {
	picture: number;
	editor: number;
}

const rect = (top: number, height: number) => ({ left: 0, top, right: 600, bottom: top + height, width: 600, height, x: 0, y: top });

function sectionEl(doc: FDoc, words: readonly string[], top: number): FEl {
	const rule = words[0] === "---";
	const el = new FEl(rule ? "hr" : "p", "", doc);
	el.rect = rect(top, rule ? 2 : words.length * LINE);
	Object.defineProperty(el, "clientTop", { value: 0 });
	if (rule) return el;
	words.forEach((line, k) => {
		if (k > 0) el.append(new FEl("br", "", doc));
		const t = new FText(line, doc), y = top + k * LINE + 3;
		t.chars = [...line].map((_, i) => ({ left: i * 8, right: i * 8 + 8, top: y, bottom: y + 18, width: 8, height: 18, x: i * 8, y }));
		el.append(t);
	});
	return el;
}

function view(kind: ViewKind, text: string, block: Block, pagedBy = 0, shape?: Shape) {
	const PICTURE = shape?.picture ?? 100, room = PICTURE > 0 ? PICTURE + MARGIN : 0;
	const doc = new FDoc();
	Object.assign(doc.defaultView, { getComputedStyle: () => ({ display: "block", lineHeight: `${LINE}px`, fontSize: "16px", getPropertyValue: () => "" }) });
	const lines = text.split("\n");
	const sections: ViewSection[] = [];
	const pictures: { k: number; top: number; first: boolean; bare: boolean }[] = [];
	const told: { k: number; line: number }[] = [];
	const tops = new Map<number, number>();
	let y = 0;
	for (let i = 0; i < lines.length; i++) {
		if (lines[i] === "") continue;
		let end = i;
		while (lines[end + 1]) end++;
		const words = lines.slice(i, end + 1), over = standsAt(block, i), last = lines.slice(end + 1).every((l) => l === "");
		const bare = kind === "embed" || (kind === "print" && words[0] === "---");
		const above = shape && over && kind === "print" ? sections[sections.length - 1] : undefined, inAbove = above?.type === "paragraph";
		if (over) {
			told.push({ k: sections.length, line: i });
			if (PICTURE > 0) pictures.push(inAbove ? { k: sections.length - 1, top: y, first: false, bare: false } : { k: sections.length, top: y, first: true, bare });
			if (inAbove && PICTURE > 0) above!.height = y + PICTURE - above!.top;
		}
		const own = y + (over ? room : 0), top = bare || inAbove ? own : y;
		const el = sectionEl(doc, words, own);
		words.forEach((_, k) => tops.set(i + k, own + k * LINE));
		let foot = own + el.rect.height;
		const height = foot - top;
		if (block === "end" && last) {
			told.push({ k: sections.length, line: lines.length });
			if (PICTURE > 0) {
				pictures.push({ k: sections.length, top: foot + MARGIN, first: false, bare });
				foot += MARGIN + PICTURE;
			}
		}
		sections.push({ lineStart: i, lineEnd: end, type: words[0] === "---" ? "thematicBreak" : "paragraph", el, top, height: bare ? height : foot - top });
		y = foot + MARGIN;
		i = end;
	}
	const v = readOnlyView(doc, kind, lines, sections, { pagedBy, pagedFrom: pictures[0]?.k ?? 0 });
	const root = v.root as unknown as FEl;
	const widths: number[] = [];
	told.forEach((t, n) => {
		if (!shape) return;
		const whole = kind !== "reading", el = (whole ? root : v.blocks[t.k]!) as unknown as HTMLElement;
		tellPlacedBlock(el, { pageId: `block${n + 1}`, at: whole ? t.line : t.line - sections[t.k]!.lineStart, height: (width, row) => (widths.push(width, row), shape.editor) });
	});
	pictures.forEach((p, n) => {
		const section = v.blocks[p.k]!, holder = new FEl("div", "handwriting-block-picture", doc), parent = p.bare ? root : section;
		holder.rect = rect(p.top, PICTURE);
		holder.attrs["data-handwriting-block"] = `block${n + 1}`;
		holder.parentNode = parent;
		Object.defineProperty(holder, "nextElementSibling", { get: () => parent.children[parent.children.indexOf(holder) + 1] ?? null });
		if (p.bare) root.childNodes.splice(root.childNodes.indexOf(section) + (p.first ? 0 : 1), 0, holder);
		else if (p.first) section.childNodes.unshift(holder);
		else section.childNodes.push(holder);
	});
	const zero = kind === "print" ? sections[0]!.top : 0;
	const held: HeldTops | undefined = v.held && { blocks: v.held.blocks, tops: v.held.tops.map((t) => t - zero) };
	return { ...v, held, lines, widths, pictureTops: pictures.map((p) => p.top - zero), lineTops: new Map([...tops].map(([i, t]) => [i, t - zero])) };
}

const editorTop = (i: number, block: Block, height = PICTURE): number =>
	i * LINE + height * (typeof block === "number" ? [block] : typeof block === "object" ? block ?? [] : []).filter((b) => b <= i).length;

function inkOn(lines: readonly string[], i: number, block: Block, height = PICTURE): InkStroke {
	const top = editorTop(i, block, height);
	const points = [0, 1, 2, 3].map((k) => ({ x: 10 + k * 4, y: top + 8 + (k % 2) * 4, pressure: 0.5, t: k }));
	const bbox = computeBBox(points, 2);
	return { id: `ink${i}`, tool: "pen", color: "#111", width: 1, points, bbox, createdAt: 1, lineAnchor: { line: i + 1, top: i * LINE, y: bbox.y, key: lineKey(lines[i]!), width: SIG.width, fontPx: SIG.fontPx } };
}

const px = (v: number): number => Math.round(v * 100) / 100 + 0;

type View = ReturnType<typeof view>;

function offWords(v: View, block: Block, on: readonly number[]): number[] {
	const ink = on.map((i) => inkOn(v.lines, i, block));
	const shown = shownStrokes(ink, measureSpans(v.root, v.held), 1, SIG);
	return on.map((i, k) => px(shown[k]!.bbox.y - v.lineTops.get(i)! - (ink[k]!.bbox.y - editorTop(i, block))));
}

function attachedOff(v: View): number[] {
	const text = v.lines.join("\n"), from = text.indexOf("Second");
	const ink = ["a", "b"].map((id): InkStroke => {
		return { ...inkOn(v.lines, 2, null), id };
	});
	const record: AttachmentRecord = {
		v: 1, id: "g1", strokeIds: ["a", "b"], target: targetAt(text, from, from + "Second".length, "range"), ref: { x: 0, y: 2 * LINE },
		layout: { width: SIG.width, font: SIG.fontPx }, probe: { id: "a", x: ink[0]!.points[0]!.x, y: ink[0]!.points[0]!.y }, shown: { dx: 0, dy: PICTURE },
	};
	const shown = shownStrokes(ink, measureSpans(v.root, v.held), 1, SIG, [record]);
	return ink.map((s, k) => px(shown[k]!.bbox.y - v.lineTops.get(2)! - (s.bbox.y - 2 * LINE)));
}

const TWO = "First paragraph.\n\nSecond paragraph.";
const TWO_LINES = "First paragraph.\n\nSecond paragraph.\nIts second line.";
const RULE = "First paragraph.\n\n---\n\nSecond paragraph.\nIts second line.";
const RULE_FIRST = "---\n\nFirst paragraph.\nIts second line.";
const RULES = "First paragraph.\n\n---\n\n---\n\nSecond paragraph.";

describe("note ink on the words under a placed block", () => {
	it.each<[ViewKind, string, string, Block, number[]]>([
		["reading", "a block over the first paragraph", TWO, 0, [0, 2]],
		["reading", "a block between two paragraphs", TWO, 2, [0, 2]],
		["reading", "the second line of the paragraph under a block", TWO_LINES, 2, [0, 2, 3]],
		["print", "a block at the note's top", TWO, 0, [0, 2]],
		["print", "a block right after a rule, both lines of the paragraph under it", RULE, 4, [0, 4, 5]],
		["embed", "a block over the first paragraph", TWO, 0, [0, 2]],
		["embed", "a block between two paragraphs", TWO, 2, [0, 2]],
		["embed", "the second line of the paragraph under a block", TWO_LINES, 2, [0, 2, 3]],
		["print", "a block over a rule that starts the note", RULE_FIRST, 0, [0, 2, 3]],
	])("%s, %s: the ink is 0 px off its words", (kind, _case, text, block, on) => {
		expect(offWords(view(kind, text, block), block, on)).toEqual(on.map(() => 0));
	});

	it("print, a page break between a block's picture and the rule under it: the ink over and under the picture is 0 px off", () => {
		expect(offWords(view("print", RULES, 4, 300), 4, [0, 2, 4, 6])).toEqual([0, 0, 0, 0]);
	});

	it("embed: ink attached to a word under a block is 0 px off the word", () => {
		expect(attachedOff(view("embed", TWO, 2))).toEqual([0, 0]);
	});

	it("reading: a section the view has since taken out keeps its words' place under the picture", () => {
		const v = view("reading", TWO, 2);
		expect(offWords(v, 2, [2]), "laid out").toEqual([0]);
		Object.defineProperty(v.blocks[1]!, "offsetParent", { value: null });
		expect(offWords(v, 2, [2]), "taken out").toEqual([0]);
	});

	it("a later line with no row of its own shares the height under the picture, not the picture's", () => {
		const block = { lineStart: 0, lineEnd: 1, box: () => ({ top: 40, height: PICTURE + MARGIN + 2 * LINE, textTop: 40 + PICTURE + MARGIN }), lineHeight: () => LINE };
		expect([0, 1].map((i) => lineTopIn({ lines: ["> one", "> two"], blocks: [block], skip: [] }, i))).toEqual([156, 180]);
	});

	it("reading: a free picture beside the paragraph under a block moves with that paragraph's ink", () => {
		const v = view("reading", TWO, 2), ink = inkOn(v.lines, 2, 2), spans = measureSpans(v.root)!;
		const inkMove = shownStrokes([ink], spans, 1, SIG)[0]!.bbox.y - ink.bbox.y;
		const moves = imageCorrections([ink], spans, 1, SIG, [], [{ id: "chart", y: editorTop(2, 2) + 6 }], new Map(), new Map());
		const want = v.lineTops.get(2)! - editorTop(2, 2);
		expect([px(inkMove), px(moves.get("chart") ?? NaN)]).toEqual([want, want]);
	});
});

const KINDS = ["reading", "print", "embed"] as const;
const SEVEN = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh"].map((w) => `${w} paragraph.`).join("\n\n");
const LAST = 12;
const SHAPES: [string, Shape][] = [
	["three rows", { editor: 72, picture: 68.4 }],
	["ten rows", { editor: 240, picture: 227.7 }],
	["thirty rows", { editor: 720, picture: 682.3 }],
	["ten rows, no picture", { editor: 240, picture: 0 }],
];

const shownIn = (v: View, ink: InkStroke[], records?: AttachmentRecord[]): InkStroke[] => [...shownStrokes(ink, measureSpans(v.root, v.held), 1, SIG, records)];

describe.each(SHAPES)("a block of %s in the editor, drawn at another height here", (_name, shape) => {
	const H = shape.editor;

	it.each(KINDS)("%s: free ink written with the block in is 0 px off its words, over the block and under it", (kind) => {
		const v = view(kind, SEVEN, 4, 0, shape), on = [0, 2, 4, 6, LAST], ink = on.map((i) => inkOn(v.lines, i, 4, H));
		const off = shownIn(v, ink).map((s, k) => px(s.bbox.y - v.lineTops.get(on[k]!)! - (ink[k]!.bbox.y - editorTop(on[k]!, 4, H))));
		expect(off).toEqual(on.map(() => 0));
	});

	it.each(KINDS)("%s: free ink written before the block went in is as far off its words as in the editor, under the block, and as far under the picture's top as under the block's, over it", (kind) => {
		const v = view(kind, SEVEN, 4, 0, shape), on = [4, 6, 8, 10, LAST], ink = on.map((i) => inkOn(v.lines, i, null));
		const top = 4 * LINE, start = shape.picture > 0 ? v.pictureTops[0]! : v.lineTops.get(4)!;
		const got = shownIn(v, ink).map((s, k) => px(s.bbox.y - (ink[k]!.bbox.y >= top + H ? v.lineTops.get(on[k]!)! : start)));
		expect(got).toEqual(ink.map((s, k) => px(s.bbox.y >= top + H ? s.bbox.y - editorTop(on[k]!, 4, H) : s.bbox.y - top)));
	});

	it.each(KINDS)("%s: a stroke that rises from the words into the block goes with the words", (kind) => {
		const v = view(kind, SEVEN, 4, 0, shape), s = inkOn(v.lines, 4, 4, H), up = 14;
		const points = s.points.map((p, k) => ({ ...p, y: p.y - (k === 0 ? up : 0) })), bbox = computeBBox(points, 2);
		const [shown] = shownIn(v, [{ ...s, points, bbox, lineAnchor: { ...s.lineAnchor!, y: bbox.y } }]);
		expect(px(shown!.bbox.y - v.lineTops.get(4)!)).toBe(px(bbox.y - editorTop(4, 4, H)));
	});

	it.each(KINDS)("%s: two blocks, the ink over, between and under them is 0 px off its words", (kind) => {
		const at = [4, 8], v = view(kind, SEVEN, at, 0, shape), on = [0, 2, 4, 6, 8, 10, LAST], ink = on.map((i) => inkOn(v.lines, i, at, H));
		const off = shownIn(v, ink).map((s, k) => px(s.bbox.y - v.lineTops.get(on[k]!)! - (ink[k]!.bbox.y - editorTop(on[k]!, at, H))));
		expect(off).toEqual(on.map(() => 0));
	});

	it.each(KINDS)("%s: ink attached to a word under the block is 0 px off the word", (kind) => {
		expect(attachedOff(view(kind, TWO, 2, 0, shape))).toEqual([0, 0]);
	});

	it.each(KINDS)("%s: a free picture beside a line stays beside it, over the block and under it", (kind) => {
		const v = view(kind, SEVEN, 4, 0, shape), on = [2, 4, 8, LAST], images = on.map((i) => ({ id: `chart${i}`, y: editorTop(i, 4, H) + 6 }));
		const moves = imageCorrections([inkOn(v.lines, 2, 4, H)], measureSpans(v.root, v.held), 1, SIG, [], images, new Map(), new Map());
		expect(on.map((i, k) => px(images[k]!.y + (moves.get(`chart${i}`) ?? NaN) - v.lineTops.get(i)!))).toEqual(on.map(() => 6));
	});

	it.each(KINDS)("%s: a free picture over the block is as far under the picture's top as under the block's", (kind) => {
		const v = view(kind, SEVEN, 4, 0, shape), start = shape.picture > 0 ? v.pictureTops[0]! : v.lineTops.get(4)!;
		const moves = imageCorrections([inkOn(v.lines, 2, 4, H)], measureSpans(v.root, v.held), 1, SIG, [], [{ id: "chart", y: 4 * LINE + 20 }], new Map(), new Map());
		expect(px(4 * LINE + 20 + (moves.get("chart") ?? NaN) - start)).toBe(20);
	});

	it.each(KINDS)("%s: ink under a block that ends the note stays under it", (kind) => {
		const v = view(kind, TWO, "end", 0, shape), foot = 3 * LINE, y = foot + H + 10;
		const words = inkOn(v.lines, 2, null), points = words.points.map((p, k) => ({ ...p, y: y + 1 + (k % 2) * 4 })), bbox = computeBBox(points, 2);
		const under: InkStroke = { ...words, id: "under", points, bbox, lineAnchor: { ...words.lineAnchor!, y: bbox.y } }, bare: InkStroke = { ...under, id: "bare" };
		delete bare.lineAnchor;
		const got = shownIn(v, [words, under, bare]), end = shape.picture > 0 ? v.pictureTops[0]! + shape.picture : v.lineTops.get(2)! + LINE;
		expect(got.slice(1).map((s) => px(s.bbox.y - end))).toEqual([px(bbox.y - foot - H), px(bbox.y - foot - H)]);
	});
});

describe("loose ink with no line under the end of the text, beside ink tied to the last paragraph", () => {
	function under(kind: ViewKind, n: number, at: (foot: number) => number, shape?: Shape, over = true) {
		const text = [...Array.from({ length: n }, (_, k) => `Typed row ${k + 1}.`), TWO].join("\n"), last = n + 2, by = n * LINE, H = shape?.editor ?? 0, block = shape ? (over ? last : "end") : null;
		const v = view(kind, text, block, 0, shape), words = "Second paragraph.", from = text.indexOf(words), top = editorTop(last, block, H), stroke = inkOn(v.lines, last, block, H);
		const points = stroke.points.map((p) => ({ ...p, y: p.y - by })), bbox = computeBBox(points, 2);
		const tied: InkStroke = { ...stroke, id: "tied", points, bbox, lineAnchor: { ...stroke.lineAnchor!, top: top - by, y: bbox.y } };
		const record: AttachmentRecord = {
			v: 1, id: "g1", strokeIds: ["tied"], target: targetAt(text, from, from + words.length, "paragraph"), ref: { x: 0, y: top - by },
			layout: { width: SIG.width, font: SIG.fontPx }, probe: { id: "tied", x: points[0]!.x, y: points[0]!.y }, ...(n > 0 && { shown: { dx: 0, dy: by } }),
		};
		const y = at(top + LINE), low = stroke.points.map((p, k) => ({ ...p, y: y + (k % 2) * 4 })), loose: InkStroke = { ...stroke, id: "loose", points: low, bbox: computeBBox(low, 2) };
		delete loose.lineAnchor;
		const [t, l] = shownIn(v, [tied, loose], [record]), line = v.lineTops.get(last)!;
		return { v, tied: px(t!.bbox.y - line - (stroke.bbox.y - top)), shown: l!.bbox.y, stored: loose.bbox.y, line, top };
	}

	it.each(KINDS.flatMap((kind) => [0, 1, 10].map((n) => [kind, n] as const)))("%s, %i rows typed above after the tie: as far under the last line as in the editor", (kind, n) => {
		const { tied, shown, stored, line, top } = under(kind, n, (foot) => foot + 30);
		expect([tied, px(shown - line)]).toEqual([0, px(stored - top)]);
	});

	it.each(KINDS.flatMap((kind) => SHAPES.map(([name, shape]) => [kind, name, shape] as const)))("%s, the last paragraph under a block of %s, ten rows typed: as far under the last line as in the editor", (kind, _name, shape) => {
		const { tied, shown, stored, line, top } = under(kind, 10, (foot) => foot + 30, shape);
		expect([tied, px(shown - line)]).toEqual([0, px(stored - top)]);
	});

	it.each(KINDS.flatMap((kind) => SHAPES.map(([name, shape]) => [kind, name, shape] as const)))("%s, a block of %s ends the note, ten rows typed: as far under the block as in the editor", (kind, _name, shape) => {
		const { v, tied, shown, stored, line, top } = under(kind, 10, (foot) => foot + shape.editor + 30, shape, false);
		const end = shape.picture > 0 ? v.pictureTops[0]! + shape.picture : line + LINE;
		expect([tied, px(shown - end)]).toEqual([0, px(stored - top - LINE - shape.editor)]);
	});
});

describe("a block and the lines beside it", () => {
	it.each(KINDS)("%s: the block's height is asked for the editor's text column and this view's rows", (kind) => {
		const v = view(kind, TWO, 2, 0, { editor: 240, picture: 227.7 });
		shownIn(v, [inkOn(v.lines, 2, 2, 240)]);
		expect(v.widths.slice(0, 2)).toEqual([SIG.width, LINE]);
	});

	it.each(KINDS)("%s: free ink written before a block went in over a rule is as far under the picture's top as under the block's, on every line from the rule down", (kind) => {
		const v = view(kind, "First paragraph.\n\n---\n\nSecond paragraph.\n\nThird paragraph.", 2, 0, { editor: 240, picture: 227.7 });
		const ink = [2, 4, 5, 6].map((i) => inkOn(v.lines, i, null));
		expect(shownIn(v, ink).map((s) => px(s.bbox.y - v.pictureTops[0]!))).toEqual(ink.map((s) => px(s.bbox.y - 2 * LINE)));
	});

	it.each(["print", "embed"] as const)("%s: ink on the blank line right above a block is over the picture, as in Reading view", (kind) => {
		const place = (b: Block): number => {
			const v = view(kind, TWO, b, 0, { editor: 240, picture: 227.7 });
			return px(shownIn(v, [inkOn(v.lines, 1, b, 240)])[0]!.bbox.y);
		};
		expect(place(2)).toBe(place(null));
	});

	it.each([["a quote", "blockquote", "blockquote"], ["a callout", "callout", "div"], ["a table", "table", "table"]])("%s with a picture first or last in its section shares its own height between its lines", (_name, type, tag) => {
		const text = ["> one", "> two", "> three", "> four"], own = 4 * 40;
		const ink = text.map((_, i): InkStroke => {
			const points = [0, 1].map((k) => ({ x: 10 + k * 4, y: i * 40 + 8 + k * 4, pressure: 0.5, t: k })), bbox = computeBBox(points, 2);
			return { id: `line${i}`, tool: "pen", color: "#111", width: 1, points, bbox, createdAt: 1, lineAnchor: { line: i + 1, top: i * 40, y: bbox.y, key: lineKey(text[i]!), width: SIG.width, fontPx: SIG.fontPx } };
		});
		const tops = (first: number, last: number): (number | null)[] => {
			const doc = new FDoc(), el = new FEl(tag, "", doc);
			Object.assign(doc.defaultView, { getComputedStyle: () => ({ display: "block", lineHeight: `${LINE}px`, fontSize: "16px", getPropertyValue: () => "" }) });
			el.rect = rect(first, own);
			const v = readOnlyView(doc, "reading", text, [{ lineStart: 0, lineEnd: 3, type, el, top: 0, height: first + own + last }]), block = v.blocks[0]!;
			const holder = (top: number, height: number): FEl => {
				const h = new FEl("div", "handwriting-block-picture", doc);
				h.rect = rect(top, height);
				h.parentNode = block;
				Object.defineProperty(h, "nextElementSibling", { get: () => block.children[block.children.indexOf(h) + 1] ?? null });
				return h;
			};
			if (first > 0) block.childNodes.unshift(holder(0, first));
			if (last > 0) block.childNodes.push(holder(first + own, last));
			const spans = measureSpans(v.root)!;
			expect(shownStrokes(ink, spans, 1, SIG).map((s, k) => px(s.bbox.y - ink[k]!.bbox.y)), `moved, pictures of ${first} and ${last}`).toEqual([0, 0, 0, 0]);
			return [0, 1, 2, 3].map((i) => lineTopIn(spans, i));
		};
		const plain = tops(0, 0);
		expect(plain).toEqual([0, 40, 80, 120]);
		expect(tops(200, 0)).toEqual(plain.map((t) => t! + 200));
		expect(tops(0, 200)).toEqual(plain);
	});

	const LINED: [string, string, string][] = [["a quote", "blockquote", "blockquote"], ["a callout", "callout", "div"], ["a table", "table", "table"]];
	const TOLD: [number, number][] = [[72, 68.4], [240, 227.7], [320, 160], [240, 0]];
	it.each(KINDS.flatMap((kind) => LINED.flatMap((lined) => TOLD.map((told) => [kind, ...lined, ...told] as const))))("%s: %s (%s, %s) right under a block %d px tall in the editor and %d px here: free ink on each line is where the editor has it", (kind, _name, type, tag, editor, picture) => {
		const text = ["> one", "> two", "> three", "> four"], ROW = 40, own = text.length * ROW, room = picture > 0 ? picture + MARGIN : 0;
		const doc = new FDoc(), el = new FEl(tag, "", doc), bare = kind === "embed";
		Object.assign(doc.defaultView, { getComputedStyle: () => ({ display: "block", lineHeight: `${LINE}px`, fontSize: "16px", getPropertyValue: () => "" }) });
		el.rect = rect(room, own);
		const v = readOnlyView(doc, kind, text, [{ lineStart: 0, lineEnd: 3, type, el, top: bare ? room : 0, height: bare ? own : room + own }]);
		const root = v.root as unknown as FEl, section = v.blocks[0]!, parent = bare ? root : section;
		if (picture > 0) {
			const holder = new FEl("div", "handwriting-block-picture", doc);
			holder.rect = rect(0, picture);
			holder.attrs["data-handwriting-block"] = "block1";
			holder.parentNode = parent;
			Object.defineProperty(holder, "nextElementSibling", { get: () => parent.children[parent.children.indexOf(holder) + 1] ?? null });
			parent.childNodes.unshift(holder);
		}
		tellPlacedBlock((kind === "reading" ? section : root) as unknown as HTMLElement, { pageId: "block1", at: 0, height: () => editor });
		const stroke = (i: number, after: boolean): InkStroke => {
			const y = i * ROW + (after ? editor : 0) + 8, points = [0, 1].map((k) => ({ x: 10 + k * 4, y: y + k * 4, pressure: 0.5, t: k })), bbox = computeBBox(points, 2);
			return { id: `${after ? "after" : "before"}${i}`, tool: "pen", color: "#111", width: 1, points, bbox, createdAt: 1, lineAnchor: { line: i + 1, top: i * ROW, y: bbox.y, key: lineKey(text[i]!), width: SIG.width, fontPx: SIG.fontPx } };
		};
		const lines = [0, 1, 2, 3], spans = measureSpans(v.root, v.held)!;
		expect(lines.map((i) => lineTopIn(spans, i)), "premise: each line's top here").toEqual(lines.map((i) => room + i * ROW));
		const off = (after: boolean): number[] => {
			const ink = lines.map((i) => stroke(i, after)), shown = shownStrokes(ink, spans, 1, SIG);
			return lines.map((i, k) => {
				const y = ink[k]!.bbox.y, at = shown[k]!.bbox.y;
				return px(y < editor ? at - y : at - (room + i * ROW) - (y - (editor + i * ROW)));
			});
		};
		expect({ after: off(true), before: off(false) }).toEqual({ after: [0, 0, 0, 0], before: [0, 0, 0, 0] });
	});
});

describe("control, the same before and after", () => {
	it.each<[string, number, number[]]>([
		[TWO, 0, [0, 2]],
		[TWO, 2, [0, 2]],
		[TWO_LINES, 2, [0, 2, 3]],
		[RULE, 4, [0, 4, 5]],
	])("the anchors these cells use are the ones the editor takes with the block in (%j, over line %i)", (text, block, on) => {
		const lines = text.split("\n"), from = lines.map((_, n) => lines.slice(0, n).join("\n").length + (n > 0 ? 1 : 0));
		const top = (i: number): number => i * LINE + (i > block ? PICTURE : 0);
		const editor: LineView = {
			state: { doc: { lines: lines.length, length: text.length, line: (n) => ({ from: from[n - 1]!, text: lines[n - 1]! }) } },
			lineBlockAt: (pos) => {
				let i = 0;
				while (i + 1 < lines.length && from[i + 1]! <= pos) i++;
				return { top: top(i), bottom: top(i + 1) };
			},
		};
		const layout = editorLineLayout(editor, 1, [{ top: block * LINE, height: PICTURE }]);
		for (const i of on) {
			const s = inkOn(lines, i, block);
			expect(takeAnchor(s, layout, SIG), `line ${i}`).toMatchObject(s.lineAnchor!);
		}
	});

	it.each(["reading", "print", "embed"] as const)("%s, no block: the ink is 0 px off its words, and no picture is counted", (kind) => {
		const v = view(kind, RULE, null);
		expect(offWords(v, null, [0, 4, 5])).toEqual([0, 0, 0]);
		expect(measureSpans(v.root, v.held)!.placed).toBeUndefined();
	});

	it.each(["reading", "print", "embed"] as const)("%s, a block after the last paragraph: the ink is 0 px off its words", (kind) => {
		expect(offWords(view(kind, TWO, "end"), "end", [0, 2])).toEqual([0, 0]);
	});

	it("reading: ink attached to a word under a block is 0 px off the word", () => {
		expect(attachedOff(view("reading", TWO, 2))).toEqual([0, 0]);
	});

	it.each<[string, string, Block, number]>([
		["the blank line right above a block", TWO, 2, 1],
		["the first of two blank lines the note opens with, over a block", "\n\nFirst paragraph.", 2, 0],
	])("reading, ink on %s is drawn where it is with no block, above the picture", (_case, text, block, line) => {
		const place = (b: Block): number => {
			const v = view("reading", text, b);
			return px(shownStrokes([inkOn(v.lines, line, b)], measureSpans(v.root), 1, SIG)[0]!.bbox.y);
		};
		expect(place(block)).toBe(place(null));
	});
});
