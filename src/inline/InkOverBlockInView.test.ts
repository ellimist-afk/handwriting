import { describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { embedInkDy, imageCorrections, shownStrokes, type BlockInEditor, type LineSpans, type LineText } from "./EmbedInkLines";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";

const ZOOM = 1.7, ROW = 15, WORDS = 60, WIDTH = 1175, FONT = 17, SHORT = "The words the ink is attached to.", TEXT = "Some more words of a paragraph that goes on ".repeat(9), LONG = TEXT.slice(0, 263);

interface Block {
	rows: number | null;
	size?: number;
	here?: number;
	tall?: number;
	under?: number;
	drawn?: boolean;
	line?: number;
	left?: number;
	right?: number;
}
interface Note {
	words?: string;
	blocks: Block[];
	told?: boolean;
	rows?: number;
	text?: { shown?: string; wide?: number; mixed?: boolean } | null;
	letters?: number;
	high?: number;
	column?: number;
	row?: number;
	blank?: number;
	tied?: number;
}
const linesOf = (n: Note): string[] => ["The first line.", "", n.words ?? SHORT, ...Array<string>(n.blank ?? 4).fill(""), "The words under it."];

function spansOf(n: Note): LineSpans {
	const lines = linesOf(n), end = lines.length - 1, rows = n.rows ?? 1, px = ROW * ZOOM, own = n.high ?? 1, column = n.column ?? 376.47, row = n.row ?? ROW;
	const text = (line: number, top: number, count = 1, high = 1) => ({ lineStart: line, lineEnd: line, box: () => ({ top, height: count * high * px }), lineHeight: () => high * px });
	let at = 100 + rows * own * px + 29.75;
	const placed = n.blocks.map((b) => {
		const top = at, height = b.tall ?? 255, push = height + (b.under ?? 29.75);
		if (b.drawn !== false) at += push;
		const inEditor = (): BlockInEditor | null => (n.told === false || b.rows === null ? null : { column, row, pitch: 0.5 * (n.letters ?? 1), height: b.rows * row, scale: b.size ?? 1, left: b.left ?? 0, right: b.right ?? column });
		return { line: b.line ?? 3, height: () => (b.rows === null ? null : b.rows * ROW), inEditor, picture: () => (b.drawn === false ? null : { top, height, gap: 2, push, lead: 0, scale: b.here ?? 1 }) };
	});
	const lastText = (): LineText | null => {
		const { shown = lines[2]!.replace(/^(#+|-) /, ""), wide = 8, mixed = false } = n.text ?? {};
		return n.text === null ? null : { words: shown.split(" ").map((w) => [w.length * wide]), space: wide, letters: shown.length, pitch: 0.5, mixed };
	};
	return { lines, blocks: [text(0, 40), { ...text(2, 100, rows, own), lastText }, text(end, at)], skip: [], column: () => ({ width: 640, fontPx: FONT }), blankHeight: () => px, ...(placed.length ? { placed } : {}) };
}
function ink(n: Note, id: string, y: number, top: number, high = 4, line = 4, x = 8, wide = 34): InkStroke {
	const lines = linesOf(n), above = aboveOf(newAboveRun(), line, (k) => lineKey(lines[k - 1]!));
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0, points: [{ x: x + 2, y: y + high / 2, pressure: 0.5, t: 0 }], bbox: { x, y, width: wide, height: high },
		lineAnchor: { line, top, y, key: lineKey(lines[line - 1]!), width: WIDTH, fontPx: FONT, above },
	} as InkStroke;
}
function tie(n: Note, ...strokes: InkStroke[]): AttachmentRecord {
	const text = linesOf(n).join("\n"), words = n.words ?? SHORT, from = text.indexOf(words), last = from + words.lastIndexOf(" ") + 1;
	const target = n.tied === undefined ? targetAt(text, from, from + words.length, "paragraph") : targetAt(text, last, from + words.length, "range");
	return { v: 1, id: "g", strokeIds: strokes.map((s) => s.id), target, ref: { x: 0, y: WORDS + (n.tied ?? 0) * (n.row ?? ROW) + 0.6 }, layout: { width: WIDTH, font: FONT }, probe: { id: strokes[0]!.id, x: 10, y: 0 } };
}
const near = (v: number): number => Math.round(v * 100) / 100;
const moved = (n: Note, strokes: InkStroke[], tied = true): number[] => shownStrokes(strokes, spansOf(n), ZOOM, null, tied ? [tie(n, ...strokes)] : []).map((s, k) => near(s.bbox.y - strokes[k]!.bbox.y));
function pieces(n: Note, ...groups: [InkStroke[], Partial<AttachmentRecord>?][]): number[][] {
	const records = groups.map(([strokes, more], k) => ({ ...tie(n, ...strokes), id: `g${k}`, ...more })), all = groups.flatMap(([strokes]) => strokes), out = shownStrokes(all, spansOf(n), ZOOM, null, records);
	return groups.map(([strokes]) => strokes.map((s) => near(out[all.indexOf(s)]!.bbox.y - s.bbox.y)));
}
const withLine = (n: Note, s: InkStroke): number => near(embedInkDy({ ...s, bbox: { ...s.bbox } }, { ...spansOf(n), placed: undefined }, ZOOM) + (linesOf(n)[s.lineAnchor!.line - 1] === "" ? drawnOver(n) / ZOOM : 0));
const drawnOver = (n: Note): number => n.blocks.reduce((h, b) => h + (b.drawn === false ? 0 : (b.tall ?? 255) + (b.under ?? 29.75)), 0);
const byBlock = (s: InkStroke, b: Block, blockTop: number, pictureTop: number): number => near(pictureTop / ZOOM + ((s.bbox.y + s.bbox.height / 2 - blockTop) * (b.here ?? 1)) / ZOOM / (b.size ?? 1) - s.bbox.y - s.bbox.height / 2);

const FIRST = 100 + ROW * ZOOM + 29.75;
const wrapped = (letters: number, more: Partial<Note> = {}): Note => {
	const words = more.words ?? TEXT.slice(0, letters).trim();
	return { words, rows: Math.ceil((words.length * 8) / 1190), blocks: [{ rows: 16, size: 0.9412 }], ...more };
};

describe("the top of its line holds the block: the ink goes by the block's own ink", () => {
	it.each<[string, Block]>([
		["letters larger than when the block was made, a wide pane: 240 there and 150 here", { rows: 16, size: 0.9412 }],
		["letters larger, a narrow pane: 195 there and 150 here", { rows: 13, size: 0.7586 }],
		["letters smaller: the picture is higher than the block", { rows: 17, here: 2.4, tall: 612 }],
		["the same letters, the block made wider than this page", { rows: 17, here: 1.19, tall: 178.5 }],
		["the same size there and here, and no room under the picture", { rows: 11, here: 1.7, tall: 273.7, under: 0 }],
	])("%s", (_name, block) => {
		const n: Note = { blocks: [block] }, s = ink(n, "a", 91, 75 + block.rows! * ROW);
		expect(moved(n, [s])).toEqual([byBlock(s, block, 75, FIRST)]);
	});

	it("words on more rows than one, and a heading of one row", () => {
		const block = { rows: 16, size: 0.9412 }, n: Note = { words: LONG, rows: 4, blocks: [block] }, s = ink(n, "a", 136, 120 + 240);
		expect(moved(n, [s])).toEqual([byBlock(s, block, 120, 100 + 4 * ROW * ZOOM + 29.75)]);
		const h: Note = { words: `## ${SHORT}`, blocks: [block] }, t = ink(h, "a", 91, 75 + 240);
		expect(moved(h, [t])).toEqual([byBlock(t, block, 75, FIRST)]);
		const l: Note = { words: `- ${SHORT}`, blocks: [block] }, u = ink(l, "a", 91, 75 + 240);
		expect(moved(l, [u])).toEqual([byBlock(u, block, 75, FIRST)]);
	});
	it("a heading whose row is half as high again", () => {
		const block = { rows: 16, size: 0.9412 }, n: Note = { words: `# ${SHORT}`, high: 1.5, blocks: [block] }, s = ink(n, "a", 99, 82.5 + 240);
		expect(moved(n, [s])).toEqual([byBlock(s, block, 82.5, FIRST + 0.5 * ROW * ZOOM)]);
	});

	it("two blocks on four and five rows, the editor's row a fifth higher than this view's", () => {
		const row = 18, a = { rows: 4, here: ZOOM, tall: 4 * row * ZOOM, under: 0 }, b = { rows: 5, here: ZOOM, tall: 5 * row * ZOOM, under: 0 }, n: Note = { row, blocks: [a, b] };
		const s = ink(n, "a", WORDS + 5 * row + 20, WORDS + 10 * row);
		expect(moved(n, [s])).toEqual([byBlock(s, b, WORDS + 5 * row, FIRST + a.tall)]);
	});

	it("words on six rows in a column a sixth as wide as the page", () => {
		const block = { rows: 3, here: ZOOM, tall: 45 * ZOOM, under: 0 }, n: Note = { words: LONG, rows: 6, column: 100, text: { wide: 3.5 }, blocks: [block] }, s = ink(n, "a", 160, WORDS + 9 * ROW);
		expect(moved(n, [s])).toEqual([byBlock(s, block, WORDS + 6 * ROW, 100 + 6 * ROW * ZOOM + 29.75)]);
	});

	it.each([[1, 79], [2, 120], [2, 145], [3, 161], [3, 214], [4, 263], [5, 320]])("words on %i rows in the editor, on fewer in a wider text here", (rows, letters) => {
		const n = wrapped(letters), top = WORDS + rows * ROW, s = ink(n, "a", top + 16, top + 240);
		expect(moved(n, [s])).toEqual([byBlock(s, n.blocks[0]!, top, 100 + n.rows! * ROW * ZOOM + 29.75)]);
	});
	it("a list item on two rows in the editor and one here", () => {
		const words = `- ${"Some more words of a paragraph that goes on ".repeat(3).slice(0, 118).trim()}`, n = wrapped(0, { words, rows: 1 }), s = ink(n, "a", 106, 90 + 240);
		expect(moved(n, [s])).toEqual([byBlock(s, n.blocks[0]!, 90, FIRST)]);
	});
	it("words after a hard break, and a word longer than the half of a row", () => {
		const n = wrapped(200), s = ink(n, "a", 121, 105 + 240), spans = spansOf(n), broken = { ...spans, blocks: spans.blocks.map((b, i) => (i === 1 ? { ...b, lineStart: 1 } : b)) };
		expect(near(shownStrokes([s], broken, ZOOM, null, [tie(n, s)])[0]!.bbox.y - s.bbox.y)).toBe(byBlock(s, n.blocks[0]!, 105, 100 + 2 * ROW * ZOOM + 29.75));
		const long = wrapped(0, { words: `Some words and ${"a".repeat(50)} and more of them.` }), t = ink(long, "a", 106, 90 + 240);
		expect(moved(long, [t])).toEqual([byBlock(t, long.blocks[0]!, 90, FIRST)]);
	});
	it("a word at a row's end needs room for the space after it; one with a hyphen on the edge, broken there or not, is not told", () => {
		const at80 = (words: string): Note => ({ words, rows: 1, blocks: [{ rows: 16, size: 0.9412 }] }), full = at80(`${"a".repeat(39)} ${"b".repeat(39)} c`);
		for (const [rows, right] of [[1, false], [2, true]] as const) {
			const top = WORDS + rows * ROW, s = ink(full, "a", top + 16, top + 240);
			expect(moved(full, [s]), `${rows}`).toEqual([right ? byBlock(s, full.blocks[0]!, top, FIRST) : withLine(full, s)]);
		}
		const n = at80(`${"a".repeat(60)} ${"b".repeat(15)}-${"c".repeat(65)}`), spans = spansOf(n), words = [[480], [128, 520]];
		const parted = { ...spans, blocks: spans.blocks.map((b, i) => (i === 1 ? { ...b, lastText: () => ({ words, space: 8, letters: n.words!.length, pitch: 0.5 }) } : b)) };
		for (const rows of [2, 3]) {
			const top = WORDS + rows * ROW, s = ink(n, "a", top + 16, top + 240);
			expect(near(shownStrokes([s], parted, ZOOM, null, [tie(n, s)])[0]!.bbox.y - s.bbox.y), `${rows}`).toBe(withLine(n, s));
		}
	});

	it("the lower of two blocks", () => {
		const a = { rows: 16, size: 0.9412 }, b = { rows: 3, size: 0.9412, tall: 45 }, n: Note = { blocks: [a, b] }, s = ink(n, "a", 75 + 240 + 20, 75 + 285);
		expect(moved(n, [s])).toEqual([byBlock(s, b, 75 + 240, FIRST + 255 + 29.75)]);
	});

	it.each([[-20, 60], [430, 40], [-30, 520]])("a stroke over a side of the block, its middle on it: from %i, %i long", (x, wide) => {
		const block = { rows: 16, size: 0.9412, left: -24, right: 454 }, n: Note = { blocks: [block] }, s = ink(n, "a", 91, 315, 4, 4, x, wide);
		expect(moved(n, [s])).toEqual([byBlock(s, block, 75, FIRST)]);
	});
	it("tied to the last word of a line on one row", () => {
		const block = { rows: 16, size: 0.9412 }, n: Note = { tied: 0, blocks: [block] }, s = ink(n, "a", 91, 315);
		expect(moved(n, [s])).toEqual([byBlock(s, block, 75, FIRST)]);
	});
	it("a group goes as one, by its middle, and no stroke of it further off its place than with the line", () => {
		const block = { rows: 16, size: 0.9412 }, n: Note = { blocks: [block] }, a = ink(n, "a", 91, 315), b = ink(n, "b", 151, 315);
		const all = moved(n, [a, b]), to = (byBlock(a, block, 75, FIRST) + byBlock(b, block, 75, FIRST)) / 2;
		expect(all[0]).toBe(all[1]);
		expect(all[0]).toBeCloseTo(to, 1);
	});
	it("a group on a picture a third as high: its lowest stroke is as far over its place as it was under it, and no further", () => {
		const block = { rows: 16, here: 0.51, tall: 122.4, under: 30.6 }, n: Note = { blocks: [block] }, a = ink(n, "a", 78, 315), b = ink(n, "b", 298, 315);
		const all = moved(n, [a, b]), right = byBlock(b, block, 75, FIRST);
		expect(all[0]).toBe(all[1]);
		expect(all[0]! - right).toBeCloseTo(right - withLine(n, b), 1);
	});
});

describe("letters of another width in the editor than here", () => {
	const block = { rows: 16, size: 0.9412 };
	it("the words take fewer rows there than here, and ink on the blank line under the block stays there", () => {
		const n: Note = { words: Array<string>(12).fill("abcdefghijklmnop").join(" "), rows: 6, text: { wide: 8.25 }, letters: 8 / 8.25, column: 400 / ZOOM, blocks: [{ rows: 3, tall: 45 * ZOOM }] }, s = ink(n, "a", 170, WORDS + 7 * ROW);
		expect(withLine(n, s), "premise").not.toBe(0);
		expect(moved(n, [s])).toEqual([withLine(n, s)]);
	});
	it.each([[1.0029, true], [0.9971, true], [1.0031, false], [0.9969, false], [Number.NaN, false]])("%f of the editor's here, so the rows are told: %s", (beside, told) => {
		const n = wrapped(120, { letters: 1 / beside }), s = ink(n, "a", 106, 90 + 240), one: Note = { letters: 1 / beside, blocks: [block] }, t = ink(one, "a", 91, 315);
		expect(moved(n, [s])).toEqual([told ? byBlock(s, block, 90, FIRST) : withLine(n, s)]);
		expect(moved(one, [t])).toEqual([told ? byBlock(t, block, 75, FIRST) : withLine(one, t)]);
	});
	it.each([[1, true], [2, false]])("a part of the words in another font here, %i rows of them: told %s", (rows, told) => {
		const words = Array<string>(rows * 5).fill("abcdefghijklmn").join(" "), n = wrapped(0, { words, text: { mixed: true } }), plain = wrapped(0, { words }), under = WORDS + rows * ROW, s = ink(n, "a", under + 16, under + 240);
		const by = byBlock(s, block, under, 100 + n.rows! * ROW * ZOOM + 29.75);
		expect(moved(plain, [s]), "premise: the same words in one font").toEqual([by]);
		expect(moved(n, [s])).toEqual([told ? by : withLine(n, s)]);
	});
	it("a word with no end to its width: its rows are counted to an end", () => {
		const n = wrapped(120), s = ink(n, "a", 106, 90 + 240), spans = spansOf(n), endless = { ...spans, blocks: spans.blocks.map((b, i) => (i === 1 ? { ...b, lastText: () => ({ words: [[8], [Infinity]], space: 8, letters: 120, pitch: 0.5 }) } : b)) };
		expect(near(shownStrokes([s], endless, ZOOM, null, [tie(n, s)])[0]!.bbox.y - s.bbox.y)).not.toBeNaN();
	});
});

describe("there is no room over its line for a block: it went in after the ink, which lies on it now", () => {
	const block = { rows: 16, size: 0.9412 };
	const byMiddle = (by: Block, ...strokes: InkStroke[]): number => {
		const head = Math.min(...strokes.map((s) => s.bbox.y)), foot = Math.max(...strokes.map((s) => s.bbox.y + s.bbox.height));
		return byBlock({ bbox: { y: head, height: foot - head } } as InkStroke, by, 75, FIRST);
	};
	const drawn = (n: Note, ...ys: number[]): InkStroke[] => ys.map((y, k) => {
		const row = Math.floor((y - 75) / (n.row ?? ROW));
		return ink(n, `s${k}`, y, 75 + row * (n.row ?? ROW), 9, 4 + row, 8 + k * 14, 12);
	});
	it.each<[string, Note, number[]]>([
		["a written word, its letters on two blank lines", { blocks: [block] }, [80, 91, 82, 90.5]],
		["a drawing on four", { blank: 6, blocks: [block] }, [77, 93, 108, 122]],
		["the editor's row a fifth higher than this view's", { row: 18, blocks: [{ rows: 16, size: 0.9412 }] }, [80, 94, 80]],
	])("%s: they go as one", (_name, n, ys) => {
		const strokes = drawn(n, ...ys), all = moved(n, strokes);
		expect(new Set(all).size).toBe(1);
		expect(all[0]).toBeCloseTo(byMiddle(block, ...strokes), 1);
	});
	it("a word in two pieces goes as one: at every size of the picture, and where a line was put in over it between the two", () => {
		for (const by of [block, { rows: 16, here: 0.51, tall: 122.4, under: 30.6 }]) {
			const n: Note = { blocks: [by] }, [a, b, c, d] = drawn(n, 80, 91, 82, 90.5) as [InkStroke, InkStroke, InkStroke, InkStroke], to = moved(n, [a, b, c, d])[0]!;
			expect(pieces(n, [[a, b]], [[c, d]])).toEqual([[to, to], [to, to]]);
			const was = [a, b].map((s) => ({ ...s, bbox: { ...s.bbox, y: s.bbox.y - 15 }, lineAnchor: { ...s.lineAnchor!, y: s.bbox.y - 15, top: s.lineAnchor!.top - 15 } })), ref = { x: 0, y: WORDS + 0.6 - 15 };
			expect(pieces(n, [was, { ref, shown: { dx: 0, dy: 15 } }], [[c, d]])).toEqual([[near(to + 15), near(to + 15)], [to, to]]);
		}
	});
	it("pieces whose lines were saved an eighth of a row apart at most go by one move", () => {
		const n: Note = { blocks: [block] }, a = ink(n, "a", 80, 75, 9), b = ink(n, "b", 80, 76.8, 9, 4, 22), far = ink(n, "b", 80, 77, 9, 4, 22);
		expect(pieces(n, [[a]], [[b]])).toEqual([moved(n, [a]), moved(n, [a])]);
		expect(pieces(n, [[a]], [[far]])[0]).toEqual(moved(n, [a]));
	});
	it("a piece tied to the words under the block stays on them, and holds nobody back", () => {
		const n: Note = { blocks: [block] }, [a, b] = drawn(n, 80, 91) as [InkStroke, InkStroke], text = linesOf(n).join("\n"), at = text.indexOf("The words under it."), end = linesOf(n).length;
		const c = ink(n, "c", 96, 135, 9, end, 40), target = targetAt(text, at, at + 19, "paragraph"), alone = pieces(n, [[c], { target, ref: { x: 0, y: 135.6 } }])[0]!;
		expect(pieces(n, [[a, b]], [[c], { target, ref: { x: 0, y: 135.6 } }])).toEqual([moved(n, [a, b]), alone]);
	});
	it("a piece more than half a row from it is a drawing of its own", () => {
		const n: Note = { blocks: [{ ...block, left: -24, right: 454 }] }, beside = ink(n, "b", 76, 75, 9, 4, 446), a = ink(n, "a", 76, 75, 9, 4, 446 - 34 - 8), nearer = ink(n, "a", 76, 75, 9, 4, 446 - 34 - 7);
		expect(moved(n, [a])[0], "premise").not.toBe(withLine(n, a));
		expect(pieces(n, [[a]], [[beside]])).toEqual([moved(n, [a]), [withLine(n, beside)]]);
		expect(pieces(n, [[nearer]], [[beside]])).toEqual([[withLine(n, nearer)], [withLine(n, beside)]]);
	});
	it.each<[string, number, Note]>([
		["words of letters a little wider here than in the editor, so they are told one row too high", 135, wrapped(161, { blocks: [{ rows: 3, tall: 45 }] })],
		["a view of rows half as high again", 100, { row: 10, blocks: [{ rows: 3, tall: 51 }] }],
	])("not a mark on the blank line right under a block that was there first: %s", (_name, top, n) => {
		const s = ink(n, "a", top + 1, top);
		expect(withLine(n, s), "premise").not.toBe(0);
		expect(moved(n, [s])).toEqual([withLine(n, s)]);
	});
	it.each<[string, Note, Block]>([
		["the note's editor has told its lines", { blocks: [block] }, block],
		["no editor has", { told: false, blocks: [block] }, { rows: 16 }],
		["the block's page is not read", { blocks: [{ rows: null }] }, { rows: null }],
	])("%s", (_name, n, by) => {
		const s = ink(n, "a", 76, 75);
		expect(moved(n, [s])).toEqual([byBlock(s, by, 75, FIRST)]);
	});
	it("under a heading, and under words on two rows", () => {
		const h: Note = { words: `# ${SHORT}`, told: false, blocks: [block] }, s = ink(h, "a", 90, 87);
		expect(moved(h, [s])).toEqual([byBlock(s, { rows: 16 }, 87, FIRST)]);
		const n: Note = { words: LONG, rows: 2, told: false, blocks: [block] }, t = ink(n, "a", 92, 90);
		expect(moved(n, [t])).toEqual([byBlock(t, { rows: 16 }, 90, FIRST + ROW * ZOOM)]);
	});
	it.each([[2, 120], [3, 200], [5, 344]])("under words on %i rows in the editor, which has told them, here and in a wider text", (rows, letters) => {
		const top = WORDS + rows * ROW, wide = wrapped(letters), same: Note = { words: LONG, rows, blocks: [block] };
		for (const n of [wide, same]) {
			const s = ink(n, "a", top + 1, top);
			expect(moved(n, [s])).toEqual([byBlock(s, block, top, 100 + n.rows! * ROW * ZOOM + 29.75)]);
		}
	});
	it("a blank line further up than the ink: by the editor's row", () => {
		const n: Note = { blocks: [block] }, s = ink(n, "a", 91, 90, 4, 5);
		expect(moved(n, [s])).toEqual([byBlock(s, block, 75, FIRST)]);
		const no: Note = { told: false, blocks: [block] };
		expect(moved(no, [s])).toEqual([withLine(no, s)]);
	});
	it("two blocks went in: it lies on the upper one", () => {
		const n: Note = { told: false, blocks: [block, { rows: 3, tall: 45 }] }, s = ink(n, "a", 76, 75);
		expect(moved(n, [s])).toEqual([byBlock(s, { rows: 16 }, 75, FIRST)]);
	});
});

describe("the ink goes with its line, as it did", () => {
	const high = { rows: 16, size: 0.9412 };
	const as = (n: Note, s: InkStroke): void => {
		expect(withLine(n, s), "premise").not.toBe(0);
		expect(moved(n, [s])).toEqual([withLine(n, s)]);
	};
	it.each<[string, Note, number, number?]>([
		["the block was put in after, under words that may be on three rows", { words: LONG, rows: 4, told: false, blocks: [high] }, 105],
		["the block has grown since", { blocks: [high] }, 75 + 8 * ROW],
		["the block was emptied since", { blocks: [{ rows: 3, tall: 45 }] }, 315],
		["a second block was put in after", { blocks: [high, { rows: 3, tall: 45 }] }, 315],
		["one of two was taken out since", { blocks: [high] }, 315 + 45],
		["the block is two rows lower since, and the ink still on it", { blocks: [{ ...high, rows: 14 }] }, 315, 120],
	])("the top does not hold the blocks as they are now: %s", (_name, n, top, y) => {
		as(n, ink(n, "a", y ?? 91, top));
	});
	it("words on two rows or three for all that is known, and a list item on one or two", () => {
		const n: Note = { words: TEXT.slice(0, 160).trim(), rows: 2, blocks: [high] }, l: Note = { words: `- ${TEXT.slice(0, 76)}`, blocks: [high] };
		for (const top of [330, 345]) as(n, ink(n, "a", top - 224, top));
		for (const top of [315, 330]) as(l, ink(l, "a", top - 224, top));
	});
	it("words with a long link the editor may show, and a heading on two rows", () => {
		const n: Note = { words: `The words, [a link](https://example.org/${"a-long-way/".repeat(6)}).`, text: { shown: "The words, a link." }, blocks: [high] };
		as(n, ink(n, "a", 91, 315));
		const h: Note = { words: `###### ${LONG}`, rows: 2, blocks: [high] };
		as(h, ink(h, "a", 106, 330));
	});
	it("ink that runs past the foot of its block", () => {
		const n: Note = { blocks: [{ rows: 3, tall: 120 }] }, after: Note = { told: false, blocks: [high] };
		as(n, ink(n, "a", 110, 120, 20));
		as(after, ink(after, "a", 76, 75, 260));
		const hair: Note = { blocks: [{ rows: 3, tall: 45 }] };
		as(hair, ink(hair, "a", 111, 120, 9.15));
	});
	it("ink less than half a unit off by the block", () => {
		const n: Note = { blocks: [{ rows: 16, here: ZOOM, tall: 408, under: 30.25 }] }, s = ink(n, "a", 91, 315);
		expect(withLine(n, s) - byBlock(s, n.blocks[0]!, 75, FIRST)).toBeCloseTo(0.3, 1);
		as(n, s);
	});
	it.each<[string, number, number]>([
		["just room enough", 120, 120],
		["one px short of it", 119.4, 119.4],
		["on rows a fifth lower than here", WORDS + 4 * 12, WORDS + 4 * 12],
		["on rows no higher than their letters", WORDS + 4 * 10, WORDS + 4 * 10],
	])("a block of the fewest rows was there first, and the ink is tight under it: %s", (_name, top, y) => {
		for (const told of [true, false]) {
			const n: Note = { told, row: top < 110 ? (top - WORDS) / 4 : ROW, blocks: [{ rows: 3, tall: 45 }] };
			as(n, ink(n, "a", y, top));
			as(n, ink(n, "a", y + 6, top));
		}
	});
	it("ink older than the block that starts over its line, on the words", () => as({ blocks: [high] }, ink({ blocks: [high] }, "a", 72, 75)));
	it("the block was taken out since", () => as({ blocks: [] }, ink({ blocks: [] }, "a", 91, 315)));
	it("words on three or four rows, and the least rows they can take leave the top short", () => {
		const n: Note = { words: TEXT.slice(0, 200).trim(), rows: 3, text: { shown: TEXT.slice(0, 192).trim() }, blocks: [{ rows: 3, tall: 45 }] };
		as(n, ink(n, "a", 106, 150));
	});
	it.each<[string, Note]>([
		["the block's page is not read", { blocks: [{ rows: null }] }],
		["one of two pages is not read", { blocks: [{ rows: null }, high] }],
		["a block of a small picture is not read", { blocks: [{ rows: null, tall: 30 }] }],
		["no editor of the note has told its lines", { told: false, blocks: [high] }],
		["the words' own rows are not known", { text: null, blocks: [high] }],
		["the top has room for one row of words, and they take four", { words: LONG, rows: 4, blocks: [high] }],
		["no picture", { blocks: [{ ...high, drawn: false }] }],
	])("%s", (_name, n) => as(n, ink(n, "a", 91, 315)));
	it.each<[string, number, Note]>([
		["five rows, and the top has room for four", 4, wrapped(320)],
		["two rows and a hair, and the top has room for two", 2, wrapped(161)],
		["two rows, or three where the space at a row's end needs room", 2, wrapped(160)],
		["the same, and the top has room for three", 3, wrapped(160)],
		["a list item, one row nearly full", 1, wrapped(0, { words: `- ${TEXT.slice(0, 76)}`, rows: 1 })],
		["signs the editor shows and this view does not", 3, wrapped(200, { text: { shown: TEXT.slice(0, 192).trim() } })],
	])("words that wrap in the editor, in a wider text here: %s", (_name, rows, n) => as(n, ink(n, "a", WORDS + rows * ROW + 16, WORDS + (rows + 16) * ROW)));
	it("a dot that starts one unit over its line", () => as({ blocks: [{ rows: 3, tall: 60 }] }, ink({ blocks: [{ rows: 3 }] }, "a", 119, 120, 1)));
	it("text stands between the words and the line", () => {
		const n: Note = { blocks: [high] }, lines = spansOf(n), s = ink(n, "a", 91, 315), other = { ...lines, lines: lines.lines.map((l, i) => (i === 3 ? "Text" : l)) };
		expect(shownStrokes([s], other, ZOOM, null, [tie(n, s)])[0]).toBe(s);
	});
	const low = { rows: 3, tall: 76.5, here: ZOOM, under: 0 };
	it.each<[string, Note, number, number]>([
		["on the words under a block of three rows, tied to the last of three rows of words over it", { words: TEXT.slice(0, 200).trim(), rows: 3, tied: 2, blank: 0, blocks: [low] }, 158, 150],
		["on the blank line under it, tied to that row", { words: TEXT.slice(0, 200).trim(), rows: 3, tied: 2, blocks: [low] }, 158, 150],
		["on the words under a block of four rows, tied to the last of four rows", { words: LONG, rows: 4, tied: 3, blank: 0, blocks: [{ ...low, rows: 4, tall: 102 }] }, 188, 180],
		["on the words under a block, in a view of rows nearly half as high again", { row: 10, blank: 0, blocks: [{ ...low, tall: 51 }] }, 106, 100],
		["on the words under a block, and the words over it take one row more here", { words: TEXT.slice(0, 82).trim(), rows: 2, blank: 0, blocks: [low] }, 128, 120],
		["on the block, tied to the last of four rows", { words: LONG, rows: 4, tied: 3, blocks: [high] }, 136, 360],
	])("ink %s", (_name, n, y, top) => as(n, ink(n, "a", y, top)));
	it.each<[string, number, number, number]>([
		["left of it", -60, 30, 91],
		["right of it", 470, 30, 91],
		["over its left side, the most of it beside", -50, 40, 91],
		["over its right side, the most of it beside", 440, 60, 91],
		["left of it, by its foot", -60, 30, 300],
	])("ink beside a block 478 wide: %s", (_name, x, wide, y) => {
		const n: Note = { blocks: [{ ...high, left: -24, right: 454 }] };
		as(n, ink(n, "a", y, 315, 4, 4, x, wide));
	});
	it("a group on the block with one stroke of it beside the block", () => {
		const n: Note = { blocks: [high] }, a = ink(n, "a", 91, 315), b = ink(n, "b", 95, 315, 4, 4, -40, 30);
		expect(moved(n, [a, b])).toEqual([withLine(n, a), withLine(n, a)]);
	});
	it("a stroke moved to the side since it was tied: by where it is shown", () => {
		const n: Note = { blocks: [{ ...high, left: -24, right: 454 }] }, on = ink(n, "a", 91, 315, 4, 4, 420), off = ink(n, "a", 91, 315, 4, 4, 470);
		expect(pieces(n, [[on], { shown: { dx: 60, dy: 0 } }])).toEqual([[withLine(n, on)]]);
		expect(pieces(n, [[off], { shown: { dx: -60, dy: 0 } }])).toEqual([[byBlock(off, n.blocks[0]!, 75, FIRST)]]);
	});
	it("a group with a stroke that has no line of its own here: none of it goes", () => {
		const n: Note = { blocks: [high] }, a = ink(n, "a", 91, 315), b = ink(n, "b", 95, 315), { lineAnchor: _, ...bare } = b, lost = { ...b, lineAnchor: { ...b.lineAnchor!, key: b.lineAnchor!.key + 1 } };
		expect(moved(n, [a, b])[0], "premise").not.toBe(withLine(n, a));
		for (const other of [bare as InkStroke, lost]) expect(moved(n, [a, other])).toEqual([withLine(n, a), 0]);
	});
	it("a drawing with a piece that may not go stays whole: beside the block, on two tops; one its line takes elsewhere is not of it", () => {
		const n: Note = { blocks: [{ ...high, left: -24, right: 454 }] }, first: Note = { ...n, told: true }, a = ink(first, "a", 76, 75, 9), words = ink(first, "b", 68, 60, 9, 3, 30);
		expect(moved(first, [a])[0], "premise").not.toBe(withLine(first, a));
		expect(pieces(first, [[a]], [[words]])).toEqual([moved(first, [a]), [withLine(first, words)]]);
		const on = ink(n, "a", 91, 315, 4, 4, 410), beside = ink(n, "b", 91, 315, 4, 4, 446);
		expect(pieces(n, [[on]], [[beside]])).toEqual([[withLine(n, on)], [withLine(n, beside)]]);
		const half = ink(n, "b", 151, 315, 60), other = ink(n, "c", 160, 330);
		expect(pieces(n, [[ink(n, "a", 91, 315, 60)]], [[half, other]])).toEqual([[withLine(n, on)], [withLine(n, half), withLine(n, half)]]);
	});
	it("an editor no wider than the letters of a list are set in there", () => {
		const n: Note = { words: `- ${SHORT}`, column: 2 * ROW, blocks: [high] };
		as(n, ink(n, "a", 91, 315));
	});
	it("ink older than the block that lies beside it now, on a text's row, or tied to a later row of words no editor has told", () => {
		const beside: Note = { blocks: [high] }, text: Note = { blank: 0, blocks: [high] }, later: Note = { words: LONG, rows: 2, tied: 1, told: false, blocks: [high] };
		as(beside, ink(beside, "a", 76, 75, 4, 4, -40, 30));
		for (const told of [true, false]) as({ ...text, told }, ink(text, "a", 76, 75));
		as(later, ink(later, "a", 92, 90));
	});
	it("a written word of which one letter's top is on the words over the block, and one of strokes of two states of the note", () => {
		const n: Note = { blocks: [high] }, a = ink(n, "a", 80, 75, 9), text = ink(n, "b", 74, 60, 9, 3), old = ink(n, "b", 80, 90 + 240, 9, 5);
		expect(moved(n, [a, text])).toEqual([withLine(n, text), withLine(n, text)]);
		expect(moved(n, [a, old])).toEqual([withLine(n, a), withLine(n, a)]);
	});
	it("letters on two blank lines, and no editor of the note has told how far these are apart", () => {
		const n: Note = { told: false, blocks: [high] }, a = ink(n, "a", 80, 75, 9), b = ink(n, "b", 91, 90, 9, 5);
		expect(moved(n, [a, b])).toEqual([withLine(n, a), withLine(n, a)]);
	});
	it("a group on the block and under it, and one whose strokes hold their line at two tops", () => {
		const n: Note = { blocks: [high] }, a = ink(n, "a", 91, 315), under = ink(n, "b", 317, 315), other = ink(n, "b", 95, 300);
		expect(moved(n, [a, under])).toEqual([withLine(n, a), withLine(n, a)]);
		expect(moved(n, [a, other])).toEqual([withLine(n, a), withLine(n, a)]);
	});
	it("ink under the block on its own row, ink of no words, and a picture put in the note", () => {
		const n: Note = { blocks: [high] }, under = ink(n, "a", 316, 315), on = ink(n, "a", 91, 315);
		as(n, under);
		expect(moved(n, [ink(n, "a", 91, 75)], false)).toEqual([near((FIRST - 75 * ZOOM) / ZOOM)]);
		const images = (s: InkStroke): Map<string, number> => imageCorrections([s], spansOf(n), ZOOM, null, [tie(n, s)], [{ id: "i", y: 400 }], new Map(), new Map());
		expect(near(images(on).get("i")!)).toBe(withLine(n, on));
	});
});
