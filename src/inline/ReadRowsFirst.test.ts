import { afterEach, describe, expect, it, vi } from "vitest";
import { language } from "@codemirror/language";
import { Text } from "@codemirror/state";
import { BlockType, Decoration, EditorView, WidgetType } from "@codemirror/view";
import { blockPageId } from "../blocks/BlockIdentity";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import type { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { timingBound } from "../../test/ciBounds";
import { rowsCanGrow } from "./PageUnderPen";
import { heightsDrawn, readRowsFirst, rowsBeingRead } from "./ReadRowsFirst";
import { linesTold } from "./ToldLines";

const NOT_READ = "Handwriting: the rows above the ink were not read for the export", ROW = 15, PATH = "rows-first.md", WIDTH = 700, FONT = 10;
const stroke = (line: number | undefined, width = WIDTH, fontPx = FONT): InkStroke => {
	const points = [{ x: 0, y: 4500, pressure: 0.5, t: 0 }, { x: 40, y: 4500, pressure: 0.5, t: 1 }];
	return { id: `s-${line}`, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1, ...(line === undefined ? {} : { lineAnchor: { line, top: (line - 1) * ROW, y: 4500, key: 0, width, fontPx } }) } as InkStroke;
};
interface Row { text?: string; height?: number; type?: unknown }

const reaching = (line: number, px: number): InkStroke => { const s = stroke(line), y = (line - 1) * ROW - px, points = s.points.map((p) => ({ ...p, y })); return { ...s, id: `reaching-${line}`, points, bbox: computeBBox(points, 2) }; };

function pane(ink: InkStroke = stroke(300), rows: Record<number, Row> = {}, count = 400) {
	const doc = Text.of(Array.from({ length: count }, (_, i) => rows[i + 1]?.text ?? `Line ${i + 1}.`)), strokes = [ink], asked = { measures: 0, scrolls: 0 }, groups: object[] = [], said = vi.spyOn(console, "debug").mockImplementation(() => {});
	vi.spyOn(inlineInk, "strokes").mockReturnValue(strokes);
	const box = () => ({ top: 0, bottom: 900, left: 0, right: WIDTH, height: 900 }), field = {};
	const contentDOM = { ownerDocument: { activeElement: null as object | null, createRange: () => ({ setStart: (_node: unknown, _at: number) => {}, setEnd: (_node: unknown, _at: number) => {}, getClientRects: () => [] as object[], toString: () => "" }) }, contains: (el: object) => el === field, clientWidth: WIDTH, children: [] as object[], getBoundingClientRect: box };
	const at = { clientHeight: 900, clientWidth: WIDTH, scrollLeft: 0, style: {}, getBoundingClientRect: box, get scrollTop() { return 0; }, set scrollTop(_v: number) { asked.scrolls++; } };
	const view = {
		contentDOM, dom: { closest: () => ({}) }, scrollDOM: at, composing: false, viewport: { from: 0, to: doc.line(100).to }, state: { doc, facet: (f: unknown): unknown => (f === language ? null : []) }, documentTop: 0, scaleY: 1, defaultLineHeight: ROW, defaultCharacterWidth: 5,
		posAtDOM: () => doc.line(350).from, lineBlockAtHeight: (h: number): { from: number } => ({ from: doc.line(Math.floor(h / ROW) + 1).from }),
		lineBlockAt: (pos: number) => { const { from, to, number } = doc.lineAt(pos), { height = ROW, type = BlockType.Text } = rows[number] ?? {}; return { from, to, height, type, top: 0, bottom: 0 }; },
		domAtPos: (offset: number) => ({ node: contentDOM, offset }),
		coordsAtPos: () => { asked.measures++; return null; },
		requestMeasure: () => { asked.measures++; }, elementAtHeight: () => null,
	};
	const o = {
		view, container: {}, retiring: false, inUpdate: false, pinchScaleNow: 1, pinchHeld: () => false, pinchPreview: false, panAnchorHold: null, measureHold: null, frame: { locked: false }, builder: null, cssScale: 1, fontZoom: 1,
		router: { isStroking: false, hasActiveNavigation: false }, lineLayout: () => ({ lines: count, lineTop: (n: number) => (n - 1) * ROW, lineText: () => "", pxPerWorld: 1 }),
		noteStrokes: () => [], readLineSignature: () => ({ width: WIDTH, fontPx: FONT, charWidth: 5 }),
		lineAnchors: { guesses: (_lines: readonly number[]): boolean => false, follow: { memberMap: new Map<string, string>(), attachments: [], paneText: null, groups: () => groups[Symbol.iterator](), followsText: () => true } },
	};
	const read = () => readRowsFirst(o as unknown as InkOverlayPlugin, PATH, strokes);
	return { o, view, strokes, asked, groups, field, read, said };
}
function between(rows: Record<number, Row>) {
	const p = pane(stroke(300), rows);
	p.strokes.push(stroke(150));
	return p;
}
function over({ view }: ReturnType<typeof pane>, a: number, b: number) {
	const { doc } = view.state, alone = view.lineBlockAt;
	view.lineBlockAt = (pos) => (pos >= doc.line(a).from && pos <= doc.line(b).to ? { ...alone(doc.line(a).from), to: doc.line(b).to } : alone(pos));
}
function scrolledTo({ view }: ReturnType<typeof pane>, down: number) {
	const alone = view.lineBlockAt;
	view.lineBlockAt = (pos) => { const block = alone(pos), top = (view.state.doc.lineAt(pos).number - 1) * ROW; return { ...block, top, bottom: top + block.height }; };
	view.documentTop = -down;
}
function attached(layout: { width: number; font: number }, rows: Record<number, Row> = {}, line = 1) {
	const p = pane(stroke(300), rows), { from } = p.view.state.doc.line(line);
	p.strokes.push({ ...stroke(undefined), id: "tied" });
	p.o.lineAnchors.follow.memberMap.set("tied", "group-1");
	p.groups.push({ id: "group-1", layout, ref: { x: 0, y: 4500 }, target: { from, to: from + 4 } });
	return p;
}
function goes({ o, asked, strokes, read, said }: ReturnType<typeof pane>) {
	const out = read();
	expect(said.mock.calls).toEqual([[`${NOT_READ}: the editor measured nothing`]]);
	expect(asked).toEqual({ measures: 1, scrolls: 0 });
	expect(out.length === strokes.length && out.every((s, i) => s === strokes[i]), "the same strokes").toBe(true);
	expect(rowsBeingRead(o as unknown as InkOverlayPlugin)).toBe(false);
}
function stays({ asked, strokes, read, said }: ReturnType<typeof pane>, why?: string) {
	expect(read()).toBe(strokes);
	expect(said.mock.calls).toEqual(why === undefined ? [] : [[`${NOT_READ}: ${why}`]]);
	expect(asked).toEqual({ measures: 0, scrolls: 0 });
}

afterEach(() => { vi.restoreAllMocks(); });

describe("the rows above the ink before an export of the ink alone", () => {
	it("are asked for with the pane at rest; an editor that measures nothing leaves the export and the page as they were", () => goes(pane()));

	type Pane = ReturnType<typeof pane>;
	it.each<[string, (p: Pane) => void]>([
		["a pen is down", ({ o }) => { o.router.isStroking = true; }],
		["a stroke is not finished", ({ o }) => { (o as { builder: unknown }).builder = {}; }],
		["a finger moves the page", ({ o }) => { o.router.hasActiveNavigation = true; }],
		["two fingers are down", ({ o }) => { o.pinchHeld = () => true; }],
		["a zoom is on its way", ({ o }) => { o.pinchPreview = true; }],
		["the page is zoomed", ({ o }) => { o.pinchScaleNow = 0.5; }],
		["rows can still grow after a zoom", ({ o }) => rowsCanGrow(o as unknown as InkOverlayPlugin, 60_000)],
		["a place is held for a pan", ({ o }) => { (o as { panAnchorHold: unknown }).panAnchorHold = {}; }],
		["the editor's measure is held", ({ o }) => { (o as { measureHold: unknown }).measureHold = {}; }],
		["the frame is locked", ({ o }) => { o.frame.locked = true; }],
		["an input method is composing", ({ view }) => { view.composing = true; }],
		["the editor is in an update", ({ o }) => { o.inUpdate = true; }],
		["the pane goes", ({ o }) => { o.retiring = true; }],
		["a changed row waits for its first measure", ({ o }) => { (o.lineAnchors as { windowOpen?: boolean }).windowOpen = true; }],
		["the pane is hidden", ({ view }) => { view.scrollDOM.clientHeight = 0; }],
		["a field inside the text has the focus", ({ view, field }) => { view.contentDOM.ownerDocument.activeElement = field; }],
		["every row down to the ink is drawn", ({ view }) => { view.viewport.to = view.state.doc.length; }],
	])("are not asked for while %s", (name, set) => {
		const p = pane();
		set(p);
		stays(p, name === "every row down to the ink is drawn" ? undefined : "the pane is not at rest");
	});

	it("are asked for again once the rows can no longer grow after a zoom", () => {
		const p = pane();
		rowsCanGrow(p.o as unknown as InkOverlayPlugin, -1);
		goes(p);
	});

	it("are not asked for where no ink goes by a line", () => stays(pane(stroke(undefined))));

	class Chart {}
	it.each<[string, Row, string]>([
		["an embedded note", { text: "![[Other note]]" }, "!["],
		["an embedded note drawn before", { text: "![[Other note]]", height: 300, type: BlockType.WidgetRange }, "!["],
		["a drawing's svg, drawn before", { text: "![[page.svg]]", height: 300 }, "!["],
		["a picture never drawn", { text: "![[photo.png]]" }, "a picture not drawn yet"],
		["a picture amid text, drawn before", { text: "See ![[photo.png]] there.", height: 300 }, "!["],
		["a shut callout", { text: "> [!note]- Made up" }, "> ["],
		["a callout that can be shut", { text: "> [!note]+ Made up" }, "> ["],
		["a callout with a picture", { text: "> [!note] Made up ![[photo.png]]" }, "!["],
		["a callout with a formula", { text: "> [!note] So $x^2$ it is" }, "> ["],
		["a callout with code", { text: "> [!note] So `x` it is" }, "> ["],
		["a callout with HTML", { text: "> [!note] So <u>it</u> is" }, "> ["],
		["HTML", { text: "Some <u>words</u>." }, "<u"],
		["a formula block", { text: "$$" }, "$$"],
		["a formula in a line", { text: "So $x^2$ it is." }, "$x^"],
		["a block of code under a name a plugin may draw", { text: "```chart" }, "```"],
		["a block of code whose name begins as plain code's", { text: "```python run" }, "```"],
		["a query in a row", { text: "So `= this.file.name` it is." }, "`="],
		["a query of the other kind in a row", { text: "So `$= dv.current()` it is." }, "`$="],
		["plain code by its name, with another plugin's block in its place", { text: "```js", type: BlockType.WidgetRange }, "a block ()"],
		["another plugin's block", { type: BlockType.WidgetRange }, "a block ()"],
		["another plugin's block, drawn before", { height: 200, type: BlockType.WidgetRange }, "a block ()"],
		["a block of no height further down", { height: 0, type: BlockType.WidgetRange }, "a block ()"],
		["a block between two rows", { type: [{ type: BlockType.Text }, { type: BlockType.WidgetAfter, widget: new Chart() }] }, "a block (Chart)"],
	])("are not asked for with %s between two pieces of ink, and are with it above them all", (_name, row, why) => {
		const rows: Record<number, Row> = row.text?.startsWith("```") ? { 200: row, 201: { text: "```" } } : { 200: row };
		stays(between(rows), `line 200, ${why}`);
		vi.restoreAllMocks();
		goes(pane(stroke(300), rows));
	});
	it.each<[string, Record<number, Row>, string]>([
		["a shut callout", { 200: { text: "> [!note]- Made up" }, 201: { text: "> More." }, 202: { text: "> And more." } }, "> ["],
		["a callout with code in it", { 200: { text: "> [!note] Made up" }, 201: { text: "> ```" }, 202: { text: "> x" }, 203: { text: "> ```" } }, "> ["],
		["a block of code a plugin may draw", { 200: { text: "```chart" }, 201: { text: "Made up." }, 202: { text: "More." }, 203: { text: "```" } }, "```"],
		["another plugin's block over three rows", { 200: { height: 200, type: BlockType.WidgetRange } }, "a block ()"],
	])("are not asked for with the first ink on the third row of %s", (_name, rows, why) => {
		const p = pane(stroke(300), rows);
		p.strokes.push(stroke(202));
		if (rows[200]!.type !== undefined) over(p, 200, 202);
		stays(p, `line 200, ${why}`);
	});
	it.each<[string, string[], string]>([
		["a picture in a further row of it", ["> [!note] Made up", "> ![[photo.png]]"], "line 200, > ["], ["another callout in it", ["> [!note] Made up", "> > [!note] Another"], "line 200, > ["], ["a block of code in it", ["> [!note] Made up", "> ```", "> x", "> ```"], "line 200, > ["],
		["another right under it", ["> [!note] Made up", "> [!note] Another"], "line 200, > ["], ["a quote right over it", ["> Made up.", "> [!note] Made up"], "line 201, > ["],
	])("are not asked for with a callout between two pieces of ink that has %s", (_name, texts, why) => stays(between(Object.fromEntries(texts.map((text, i) => [200 + i, { text }]))), why));
	it.each<[string, string[], string]>([
		["a picture in it", ["<div>", "<img src=\"photo.png\">", "</div>"], "line 200, <d"], ["a page in it", ["<div><iframe src=\"other.html\"></iframe></div>"], "line 200, <d"], ["a look of its own", ["<div style=\"height:auto\">", "Made up.", "</div>"], "line 200, <d"],
		["parts to open in it", ["<details><summary>Made up</summary>", "More.", "</details>"], "line 200, <d"], ["a formula in it", ["<div>", "So $x^2$ it is.", "</div>"], "line 200, <d"],
	])("are not asked for with HTML between two pieces of ink that has %s", (_name, texts, why) => stays(between(Object.fromEntries(["", ...texts, ""].map((text, i) => [199 + i, { text }]))), why));
	it("are asked for with one look at each run of rows without an empty one, however many of them hold a formula or HTML", () => {
		const rows: Record<number, Row> = { 149: { text: "" }, 302: { text: "" } };
		for (let n = 1; n <= 400; n++) rows[n] ??= { text: n > 149 && n < 302 ? "<div>Made <b>up</b>.</div>" : "So $x$ it is." };
		const p = between(rows), looked = vi.spyOn(p.view.state.doc, "line");
		p.strokes[1] = stroke(160);
		goes(p);
		expect(looked.mock.calls.length, "rows looked at, for the 400 of the note").toBeLessThan(2000);
	});
	it("are asked for in a tenth of a second at most in a note of 12,000 rows, all of them HTML with words alone and none empty", () => {
		const rows: Record<number, Row> = {}, bar = timingBound(100);
		for (let n = 1; n <= 12000; n++) rows[n] = { text: `<p>Made <b>up</b>, row ${n}.</p>` };
		let least = Infinity;
		for (let i = 0; i < 8 && least > bar && (i === 0 || least < 1000); i++) {
			const p = pane(stroke(11999), rows, 12000);
			p.strokes.push(stroke(2));
			const start = performance.now();
			p.read();
			least = Math.min(least, performance.now() - start);
			expect(p.said.mock.calls.at(-1), "premise: the whole note was asked for").toEqual([`${NOT_READ}: the editor measured nothing`]);
		}
		console.log(`LOOK the question for 12,000 rows | ${Math.round(least * 10) / 10} ms`);
		expect(least, "ms, the least of the rounds").toBeLessThan(bar);
	}, 60_000);
	it("are asked for with a divider between the ink, drawn in the place of its row", () => goes(between({ 200: { text: "---", type: BlockType.WidgetRange }, 210: { text: "***", height: 20, type: BlockType.WidgetRange } })));
	it("are not asked for with HTML under a block of code that has ended", () => stays(between({ 200: { text: "```" }, 201: { text: "<u>words</u>" }, 202: { text: "```" }, 203: { text: "<i>words</i>" } }), "line 203, <i"));
	it("are not asked for with HTML under a block of code that began behind a list's mark and has ended", () => stays(between({ 200: { text: "- ```js" }, 201: { text: "  <u>words</u>" }, 202: { text: "  ```" }, 203: { text: "<i>words</i>" } }), "line 203, <i"));
	it("are not asked for with HTML under a quote that ends with a block of code nobody ended", () => stays(between({ 200: { text: "> ```js" }, 201: { text: "> let a = 1;" }, 203: { text: "<i>words</i>" } }), "line 203, <i"));
	it("are not asked for with a callout on the first ink's own row, or on the row its top reaches up to", () => {
		stays(pane(stroke(300), { 300: { text: "> [!note]- Made up" } }), "line 300, > [");
		vi.restoreAllMocks();
		stays(pane(reaching(300, 10), { 299: { text: "> [!note]- Made up" } }), "line 299, > [");
		vi.restoreAllMocks();
		goes(pane(reaching(300, 10), { 298: { text: "> [!note]- Made up" } }));
		vi.restoreAllMocks();
		const p = pane(reaching(300, -3), { 299: { text: "> [!note]- Made up" } }), a = p.strokes[0]!.lineAnchor!;
		[a.line, a.top] = [299, 298 * ROW];
		stays(p, "line 299, > [");
	});
	it("are not asked for with a handwriting block above the ink, whose height free ink leaves out and attached words do not", () => {
		const p = pane(), widget = Object.assign(new (class extends WidgetType { toDOM(): HTMLElement { throw new Error("not drawn here"); } })(), { pageId: blockPageId("made-up-note-0001", 1) });
		(p.view.state as { facet: unknown }).facet = (f: unknown) => (f === EditorView.decorations ? [Decoration.set([Decoration.widget({ widget, block: true }).range(p.view.state.doc.line(100).from)])] : []);
		stays(p, "line 100, a handwriting block");
	});

	it.each<[string, Record<number, Row>]>([
		["a picture drawn before", { 200: { text: "![[photo.png|300]]", height: 300 } }],
		["a picture drawn before, in a list and by its link", { 200: { text: "- ![a photo](files/photo.jpg)", height: 300, type: BlockType.WidgetRange } }],
		["a table", { 200: { text: "| a | b |", type: BlockType.WidgetRange }, 201: { text: "| - | - |", type: BlockType.WidgetRange } }],
		["plain code under its name", { 200: { text: "```js" }, 201: { text: "if (a<b) say('$x$', '![[Other note]]');" }, 202: { text: "![[photo.png]]" }, 203: { text: "```" }, 210: { text: "~~~ Python" }, 212: { text: "~~~" }, 220: { text: "- ```js" }, 221: { text: "  if (a<b) c();" }, 222: { text: "  ```" }, 230: { text: "1. ```" }, 231: { text: "   ```" } }],
		["a block of plain code, prices, a smaller sign and a link", { 200: { text: "```" }, 201: { text: "From $5 to $6, a < b, [[Other note]]" }, 202: { text: "```" } }],
		["a block of no height at the note's top, whatever its lines say", { 1: { text: "---", height: 0, type: BlockType.WidgetRange }, 2: { text: "![[Other note]]" } }],
		["another plugin's block below the ink, out of the pane", { 350: { height: 200, type: BlockType.WidgetRange } }],
		["an open callout with words alone", { 200: { text: "> [!note] Made up" }, 201: { text: "> Some **words**, a [[Other note]], from $5 to $6" }, 202: { text: ">" }, 203: { text: "> - and a list" } }],
		["HTML with words alone", { 199: { text: "" }, 200: { text: "<div align=\"center\">" }, 201: { text: "Some <b>words</b>.<br>" }, 202: { text: "</div>" }, 203: { text: "" } }],
		["a callout below the ink", { 350: { text: "> [!note] Made up" } }],
	])("are asked for with %s", (_name, rows) => {
		const p = between(rows);
		if (rows[201]?.type !== undefined) over(p, 200, 201);
		if (rows[1]) over(p, 1, 2);
		goes(p);
	});
	it.each<[string, Row]>([["at the app's own guess", { text: "![[photo.png]]", height: 100 }], ["higher than any guess, in a list", { text: "- ![a photo](files/photo.jpg)", height: 300, type: BlockType.WidgetRange }]])("are not asked for with a picture that was never read, %s", (_name, row) => {
		const p = between({ 200: row });
		p.o.lineAnchors.guesses = (lines) => lines.includes(200);
		stays(p, "line 200, a picture not drawn yet");
	});
	it("are asked for with two pictures in a row, both drawn before; the reading of the rows above the pane is asked whether it goes past them", () => {
		const row = { 200: { text: "![[photo.png]] ![[other.png]]", height: 300 } }, asked: [number, boolean, string][] = [];
		goes(between(row));
		vi.restoreAllMocks();
		heightsDrawn(between(row).o as unknown as InkOverlayPlugin, 150, 300, new Set(), (...why) => asked.push(why) > 0);
		expect(asked).toEqual([[200, false, "more than one picture in a row"]]);
	});
	it("a block is held at a height that was read, and at none that the app only guesses for one of its rows", () => {
		const p = between({ 200: { text: "| a | b |", height: 160, type: BlockType.WidgetRange }, 201: { text: "| - | - |" } }), { doc } = p.view.state, drawn = () => heightsDrawn(p.o as unknown as InkOverlayPlugin, 150, 300, new Set());
		over(p, 200, 201);
		expect(drawn()).toEqual(new Map([[doc.line(200).from, 160]]));
		p.o.lineAnchors.guesses = (lines) => lines.includes(201);
		expect(drawn()).toEqual(new Map());
	});
	it("are not asked for with a block at the note's top that has a height, and ink on it", () => {
		const p = pane(stroke(300), { 1: { height: 40, type: BlockType.WidgetRange } });
		p.strokes.push(stroke(1));
		over(p, 1, 2);
		stays(p, "line 1, a block ()");
	});
	it("are not asked for with an embed on the note's first row that has no height yet, and ink on it", () => {
		const p = pane(stroke(300), { 1: { text: "![[Other note]]", height: 0, type: BlockType.WidgetRange } });
		p.strokes.push(stroke(1));
		stays(p, "line 1, ![");
	});

	it("are not asked for with another plugin's block in the pane, below the ink: it would begin anew", () => {
		const p = pane(stroke(300), { 350: { height: 200, type: BlockType.WidgetRange } });
		p.view.contentDOM.children.push({ classList: { contains: () => false }, getBoundingClientRect: () => ({ top: 100, bottom: 300 }) });
		stays(p, "line 350, a block ()");
	});

	it.each<[string, Row, string]>([["a picture", { text: "![[photo.png]]", height: 300 }, "a picture in the pane or close above it"], ["an embedded note", { text: "![[Other note]]", height: 300, type: BlockType.WidgetRange }, "!["]])("are not asked for with %s drawn before that ends less than 1,000 px above the pane, and are with it further up", (_name, row, why) => {
		const p = pane(stroke(300), { 200: row });
		scrolledTo(p, 4200);
		stays(p, `line 200, ${why}`);
		vi.restoreAllMocks();
		const further = pane(stroke(300), { 200: row });
		scrolledTo(further, 4300);
		goes(further);
	});
	it("are not asked for with a picture in the pane, below the ink", () => {
		const p = pane(stroke(300), { 350: { text: "![[photo.png]]" } });
		p.view.contentDOM.children.push({ classList: { contains: () => false }, getBoundingClientRect: () => ({ top: 100, bottom: 300 }) });
		stays(p, "line 350, a picture in the pane or close above it");
	});

	const showing = (className: string, rows: Record<number, Row>) => {
		const p = pane(stroke(300), rows);
		p.view.contentDOM.children.push({ className, classList: { contains: (c: string) => className.split(" ").includes(c) }, getBoundingClientRect: () => ({ top: 100, bottom: 115 }) });
		return p;
	};
	const CODE = { 349: { text: "```" }, 350: { text: "let a = 1;" }, 351: { text: "```" } };
	it.each<[string, string, Record<number, Row>]>([["a heading", "HyperMD-header", { 350: { text: "## Part" } }], ["a block of code", "HyperMD-codeblock", CODE]])("are not asked for with %s in the pane, below the ink, that has no look yet, and are once it has it", (name, look, rows) => {
		stays(showing("cm-line", rows), `line 350, ${name} has no look yet, and it shows in the pane`);
		vi.restoreAllMocks();
		goes(showing(`cm-line ${look}`, rows));
	});
	it("are not asked for while the pane shows a row the editor told nobody of, and are where only rows out of the pane are such", () => {
		const toldTo = (line: number) => {
			const p = showing("cm-line", {}), view = p.view as unknown as EditorView & { visibleRanges: object[] }, { doc } = p.view.state;
			view.visibleRanges = [{ from: 0, to: doc.line(line).to }];
			linesTold(view);
			view.visibleRanges = [{ from: 0, to: doc.line(390).to }];
			return p;
		};
		stays(toldTo(349), "line 350 shows in the pane, and the app was not told of it");
		vi.restoreAllMocks();
		goes(toldTo(350));
	});
	it("are asked for with a row in the pane that begins with a long hidden part and is the first one drawn: the editor names what is drawn only from behind that part on, and told of just that", () => {
		const p = showing("cm-line", { 350: { text: "[[Some folder/Some name|Name]] and more." } }), view = p.view as unknown as EditorView & { visibleRanges: object[] }, { doc } = p.view.state;
		view.visibleRanges = [{ from: doc.line(350).from + 24, to: doc.line(390).to }];
		linesTold(view);
		goes(p);
	});
	it.each(["[[Some folder/Some name|Name]]", "[Name](Some-folder/Some-name.md)", "[Name](https://example.org/Name_(made_up))", "[Name](Some-name.md 'Some name')", "[Name](Some name.md)", "[Name [1]](Some-name.md)"])("are not asked for with a row of two on the screen in the pane whose link %s shows its signs yet, and are once it hides them, also with an arrow in their place; the editor runs no measure for that", (link) => {
		const wide = (width: number, letters: string) => {
			const p = showing("cm-line", { 350: { text: `See ${link} there.` } });
			p.view.contentDOM.ownerDocument.createRange = () => ({ setStart: () => {}, setEnd: () => {}, getClientRects: () => [{ top: 100, bottom: 115, width }, { top: 115, bottom: 130, width }], toString: () => letters });
			Object.assign(p.view.state, { selection: { ranges: [] } });
			return p;
		};
		stays(wide(12, link.startsWith("[[") ? "[[" : "]("), "line 350, a link has no look yet");
		for (const [width, letters] of [[0, ""], [16, ""], [0, "]("]] as const) {
			vi.restoreAllMocks();
			goes(wide(width, letters));
		}
	});
	const long = (text: string, letters: string, width: number) => {
		const p = showing("cm-line", { 350: { text } });
		p.view.contentDOM.ownerDocument.createRange = () => ({ setStart: () => {}, setEnd: () => {}, getClientRects: () => [{ top: 100, bottom: 115, width }, { top: 115, bottom: 130, width }], toString: () => letters });
		Object.assign(p.view.state, { selection: { ranges: [] } });
		return p;
	};
	it.each(["**", "__", "==", "~~", "*", "_", "`"])("are not asked for with a row of two on the screen in the pane whose words show the %s on both sides of them yet, and are once those are hidden", (signs) => {
		stays(long(`See ${signs}some words${signs} there.`, signs, 6 * signs.length), `line 350, ${signs === "`" ? "code in a row" : "a marked word"} has no look yet`);
		vi.restoreAllMocks();
		goes(long(`See ${signs}some words${signs} there.`, "", 0));
	});
	it.each(["`[[Some name]]`", "%%[Name](Some-name.md)%%", "\\[Name\\](Some-name.md)", "a list[0] (of some)", "2 ** 3", "2 ** 3 ** 4", "a == b == c", "some__name__here", "some_name_here", "a lone * or _", "some\\* words\\*", "\\*some words\\*", "%%*some* `words`%%", "5*2 and 6*3", "[[_Some name_]]", "a **(word)**s", "Name: ______________ Date: ______", "I have ___ dogs and ___ cats", "fill in _____ here", "Rating: *****", "a **** b **** c", "a === b && c === d", "==== part ====", "file:///C:/_notes_/a.md", "obsidian://open?file=_b_", "https://example.org/__name__/_made_/*up*"])("are asked for with a row of two on the screen in the pane that has %s in it, whose signs stay", (words) => {
		const p = long(`See ${words} there.`, "", 12), shown: [number, number][] = [];
		p.view.contentDOM.ownerDocument.createRange = () => { let at = 0; return { setStart: (_: unknown, n: number) => { at = n; }, setEnd: (_: unknown, to: number) => { shown.push([at, to]); }, getClientRects: () => [{ top: 100, bottom: 115, width: 12 }, { top: 115, bottom: 130, width: 12 }], toString: () => "" }; };
		p.view.domAtPos = (offset: number) => ({ node: p.view.contentDOM, offset });
		goes(p);
		const { from, text } = p.view.state.doc.line(350);
		expect(shown.map(([a, b]) => text.slice(a - from, b - from)).filter((signs) => signs.length < 3 && signs !== "`" && signs !== "[["), "signs looked for, but those of a link and of code").toEqual([]);
	});
	it("are not asked for where the text is not parsed to the end of what the pane shows, and are where it is", () => {
		const parsedTo = (line: number) => {
			const p = showing("cm-line", {}), { state } = p.view as unknown as { state: { doc: Text; facet: unknown; field: unknown } }, end = state.doc.line(line).to;
			[state.facet, state.field] = [(f: unknown) => (f === language ? {} : []), () => ({ context: { isDone: (to: number) => to <= end } })];
			return p;
		};
		stays(parsedTo(349), "the text is not parsed to the end of the pane");
		vi.restoreAllMocks();
		goes(parsedTo(350));
	});

	const off = stroke(300);
	off.lineAnchor!.top -= 40;
	it.each([["has no line", [stroke(undefined)], 1], ["goes by a line past the note's end", [stroke(401)], 1], ["stands off the place its line gives it", [off], 1], ["has none, twice", [stroke(undefined), stroke(undefined)], 2]])("are not asked for beside free ink that %s", (_name, more, n) => {
		const p = pane();
		p.strokes.push(...more);
		stays(p, `ink without a line of its own (${n})`);
	});
	it.each([["a line taken at another width", stroke(300, 500)], ["a line taken at another text size", stroke(300, WIDTH, 16)]])("are not asked for with free ink that has %s", (_name, ink) => stays(pane(ink), "ink of another width or text size"));
	it.each([["width", { width: 500, font: FONT }], ["text size", { width: WIDTH, font: 16 }]])("are not asked for with ink attached at another %s", (_name, layout) => {
		const p = attached(layout);
		stays(p, "ink of another width or text size");
	});
	const HERE = { width: WIDTH, font: FONT };
	it("are asked for with attached ink of this width and text size", () => goes(attached(HERE)));
	it("are asked for with attached ink in a table", () => {
		const p = attached(HERE, { 200: { text: "| a | b |", type: BlockType.WidgetRange }, 201: { text: "| - | - |", type: BlockType.WidgetRange } }, 201);
		over(p, 200, 201);
		goes(p);
	});
	it("are asked for with words another width is named for, where no ink goes by them", () => {
		const p = pane();
		p.groups.push({ id: "group-1", layout: { width: 500, font: FONT }, target: { from: 0, to: 4 } });
		goes(p);
	});
	it("are not asked for with attached ink whose words are gone, whatever width its record names", () => {
		const p = attached({ width: 0, font: 0 });
		p.o.lineAnchors.follow.followsText = () => false;
		stays(p, "attached ink whose words are gone (1)");
	});
	it("are not asked for with attached ink in a closed fold", () => {
		const p = attached(HERE, {}, 200);
		over(p, 198, 205);
		stays(p, "attached ink in a closed fold (1)");
	});

	it("are not asked for while a measure waits that would move the strokes as they were taken: these go out to the letter", () => {
		const p = between({ 200: { text: "![[Other note]]" } }), was = JSON.stringify(p.strokes);
		for (const ask of ["lineBlockAtHeight", "elementAtHeight"]) (p.view as unknown as Record<string, unknown>)[ask] = () => { for (const s of p.strokes) s.bbox.y += 40; return { from: 0 }; };
		stays(p, "line 200, ![");
		expect(JSON.stringify(p.strokes)).toBe(was);
	});
	it("that cannot be read at all leave the export as it was, and it is said in the console", () => {
		const said = vi.spyOn(console, "error").mockImplementation(() => {}), p = pane();
		p.view.requestMeasure = () => { throw new Error("no measure"); };
		expect(p.read()).toEqual(p.strokes);
		expect(said).toHaveBeenCalledTimes(1);
	});
});
