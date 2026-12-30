import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "@codemirror/language";
import { Text } from "@codemirror/state";
import { BlockType } from "@codemirror/view";

(globalThis as { window?: unknown }).window ??= globalThis;

import type { InkOverlayPlugin } from "./InkOverlay";
await import("./InkOverlay");
const { rowsAboveSoon } = await import("./RowsAboveRead");

const ROW = 15, WIDTH = 700, SAID = "Handwriting: nothing above the pane was read: ";
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function endsAt(rows: readonly string[], table: readonly [number, number]): string[] {
	const said = vi.spyOn(console, "debug").mockImplementation(() => {}), failed = vi.spyOn(console, "error").mockImplementation(() => {});
	const doc = Text.of([...rows]), start = doc.line(table[0]).from, end = doc.line(table[1]).to, top = (n: number): number => (n - 1) * ROW;
	const blockAt = (pos: number) => {
		const one = doc.lineAt(pos), whole = pos >= start && pos <= end, from = whole ? start : one.from, to = whole ? end : one.to, first = doc.lineAt(from).number;
		return { from, to, length: to - from, type: whole ? BlockType.WidgetRange : BlockType.Text, top: top(first), bottom: top(doc.lineAt(to).number + 1), height: top(doc.lineAt(to).number + 1) - top(first) };
	};
	const places = Array.from({ length: doc.lines }, (_, i) => doc.line(i + 1).from).filter((from) => blockAt(from).from === from);
	const box = (y: number, height: number) => ({ left: 0, right: WIDTH, width: WIDTH, top: y, bottom: y + height, height });
	const drawn = places.map((from) => {
		const { top: y, height } = blockAt(from), className = from === start ? "cm-embed-block cm-table-widget" : "cm-line HyperMD-codeblock";
		return { from, className, isConnected: true, classList: { contains: (name: string) => className.split(" ").includes(name) }, querySelector: () => null, getBoundingClientRect: () => box(y, height) };
	});
	const contentDOM = { ownerDocument: { activeElement: null }, contains: () => false, clientWidth: WIDTH, children: drawn, getBoundingClientRect: () => box(0, top(doc.lines + 1)) };
	const state = { doc, selection: { ranges: [], eq: () => true }, facet: (f: unknown): unknown => (f === language ? null : []), field: () => undefined };
	const view = {
		state, contentDOM, viewport: { from: 0, to: doc.length }, visibleRanges: [{ from: 0, to: doc.length }], contentHeight: top(doc.lines + 1), documentTop: 0, scaleY: 1, composing: false, defaultLineHeight: ROW, defaultCharacterWidth: 5,
		dom: { closest: () => ({}), ownerDocument: {} }, scrollDOM: { clientHeight: 900, scrollTop: 0, addEventListener: () => {}, removeEventListener: () => {}, getBoundingClientRect: () => box(0, 900) },
		lineBlockAt: blockAt, posAtDOM: (el: { from: number }) => el.from,
	};
	const sig = { width: WIDTH, fontPx: 10, charWidth: 5 };
	const o = {
		view, container: {}, destroyed: false, retiring: false, inUpdate: false, pinchScaleNow: 1, pinchHeld: () => false, pinchPreview: false, panAnchorHold: null, measureHold: null, frame: { locked: false }, builder: null, cssScale: 1, fontZoom: 1,
		router: { isStroking: false, hasActiveNavigation: false, liveTouchIds: new Set() }, winRef: globalThis, filePath: () => "note.md", lineDrawnAt: 0, lineOnScreen: () => true, contentStyle: { paddingTop: "0px" }, zoomedText: false, signatureUnread: false, inkAwaitsWidth: false,
		lineLayout: () => ({ lines: doc.lines, lineTop: top, lineText: (n: number) => doc.line(n).text, pxPerWorld: 1 }), readLineSignature: () => sig,
		lineAnchors: { sig, booked: [], asked: 1, halt: 1, doubt: Infinity, measuredThrough: Infinity, measuredFor: () => doc.lines, waitsBelow: () => true, guesses: () => false, topOn: top, windowOpen: false },
	};
	rowsAboveSoon(o as unknown as InkOverlayPlugin, "note.md");
	vi.advanceTimersByTime(10_000);
	expect(failed.mock.calls, "the reading came to its end").toEqual([]);
	return said.mock.calls.map(([line]) => String(line).replace(SAID, ""));
}

const QUOTED_CODE = ["Some words.", "```", "> ```js", "> let made = 1;", "> ```", "```"], NAMED_CODE = ["", "", "```js", "let up = 2;", "```", "More words."];
const table = (cell: string): string[] => ["| made | up |", "| --- | --- |", `| one | ${cell} |`];
const PICTURE = "![[made-up.png]]", PASSED = "a hand has gone past it, and it was not asked for its look";

it.each([
	["under words", ["Some words.", ""], ["", "More words."]],
	["under a block of code that shows a quoted one, with a named block of code further down", QUOTED_CODE, NAMED_CODE],
])("a table with a picture in a cell, %s: the reading ends at the table", (_, over, under) => {
	const said = endsAt([...over, ...table(PICTURE), ...under], [over.length + 1, over.length + 3]), line = Number(/^line (\d+), /.exec(said[0] ?? "")?.[1]);
	expect(said).toHaveLength(1);
	expect(said[0]).not.toContain(PASSED);
	expect([line > over.length, line <= over.length + 3], said[0]).toEqual([true, true]);
});

it.each([
	["under words", ["Some words.", ""], ["", "More words."]],
	["under a block of code that shows a quoted one, with a named block of code further down", QUOTED_CODE, NAMED_CODE],
])("a table with a price in a cell, %s: nothing in it stops the reading", (_, over, under) => {
	const rows = [...over, ...table("$5"), ...under];
	expect(endsAt(rows, [over.length + 1, over.length + 3])).toEqual([`line ${rows.length}, ${PASSED}`]);
});
