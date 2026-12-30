import { describe, expect, it } from "vitest";
import type { InkOverlayPlugin } from "./InkOverlay";
import "./InkOverlay";
import { settleAnchorAt } from "./InkOverlayPinch";

type Piece = { top: number; bottom: number; cls: string; pos: number };
function overlay(pieces: Piece[], lines: number[]): InkOverlayPlugin {
	const els = pieces.map(p => ({ p, classList: { contains: (c: string) => p.cls === c }, getBoundingClientRect: () => ({ top: p.top, bottom: p.bottom }) })) as any[];
	els.forEach((el, i) => { el.previousElementSibling = els[i - 1] ?? null; el.nextElementSibling = els[i + 1] ?? null; });
	const view = { contentDOM: { firstElementChild: els[0] ?? null, getBoundingClientRect: () => ({ top: 90 }) }, documentTop: 100, scaleY: 0.5, posAtDOM: (el: any) => el.p.pos, lineBlockAt: (pos: number) => ({ from: lines.filter(l => l <= pos).at(-1) }) };
	return { view, cssScale: 0.5, dpr: 2 } as unknown as InkOverlayPlugin;
}
const NOTE = overlay([
	{ top: 100, bottom: 112, cls: "cm-line", pos: 0 },
	{ top: 112, bottom: 160, cls: "cm-table-widget", pos: 10 },
	{ top: 160, bottom: 260, cls: "ink", pos: 50 },
	{ top: 260, bottom: 272, cls: "cm-line", pos: 50 },
	{ top: 272, bottom: 284, cls: "cm-line", pos: 70 },
	{ top: 284, bottom: 384, cls: "ink", pos: 78 },
	{ top: 384, bottom: 900, cls: "cm-gap", pos: 79 },
], [0, 10, 50, 70, 79]);

describe("what a zoom holds at a client height", () => {
	it.each([
		["a text line", 105, { pos: 0, top: 0 }],
		["a table, on its first row", 112, { pos: 10, top: 24 }],
		["a table, on its last row", 159, { pos: 10, top: 24 }],
		["a handwriting block over a line", 200, { pos: 50, top: 120 }],
		["the line under it: the same block, by the same top", 265, { pos: 50, top: 120 }],
		["a line with a handwriting block under it", 275, { pos: 70, top: 344 }],
		["the block under that line: the same block, by the line's top", 300, { pos: 70, top: 344 }],
	])("%s", (_, y, held) => expect(settleAnchorAt(NOTE, y)).toMatchObject({ ...held, paintScale: 0.5, dpr: 2, local: held.top + 20 }));

	it.each([["the room kept for what is not drawn", 500], ["above the note", 90], ["below it", 950]])("nothing over %s", (_, y) => expect(settleAnchorAt(NOTE, y)).toBeNull());
	it("nothing in an editor that has drawn nothing", () => expect(settleAnchorAt(overlay([], [0]), 200)).toBeNull());
});
