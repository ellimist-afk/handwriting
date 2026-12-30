import { describe, expect, it } from "vitest";
import type { InkOverlayPlugin } from "./InkOverlay";
import "./InkOverlay";
import { settleAnchorAt } from "./InkOverlayPinch";

type Piece = { top: number; bottom: number; cls: string; pos: number };
function noteEnding(last: Piece[], length = 40, canvasMode = false): InkOverlayPlugin {
	const els = [{ top: 100, bottom: 112, cls: "cm-line", pos: 0 }, ...last].map(p => ({ p, classList: { contains: (c: string) => p.cls === c }, getBoundingClientRect: () => ({ top: p.top, bottom: p.bottom }) })) as any[];
	els.forEach((el, i) => { el.previousElementSibling = els[i - 1] ?? null; el.nextElementSibling = els[i + 1] ?? null; });
	const starts = [0, 10, 41].filter(l => l <= length);
	const view = {
		contentDOM: { firstElementChild: els[0], lastElementChild: els.at(-1), getBoundingClientRect: () => ({ top: 100 }) }, documentTop: 100, scaleY: 0.5, state: { doc: { length } },
		posAtDOM: (el: any) => el.p.pos, lineBlockAt: (pos: number) => ({ from: starts.filter(l => l <= pos).at(-1), to: (starts.find(l => l > pos) ?? length + 1) - 1 }),
	};
	return { view, cssScale: 0.5, dpr: 2, canvasMode, filePath: () => null } as unknown as InkOverlayPlugin;
}
const LINE: Piece[] = [{ top: 112, bottom: 124, cls: "cm-line", pos: 10 }], TABLE: Piece[] = [{ top: 112, bottom: 160, cls: "cm-table-widget", pos: 10 }];
const INK: Piece[] = [{ top: 112, bottom: 212, cls: "ink", pos: 10 }, { top: 212, bottom: 224, cls: "cm-line", pos: 10 }, { top: 224, bottom: 324, cls: "ink", pos: 40 }];
const GAP: Piece[] = [{ top: 112, bottom: 900, cls: "cm-gap", pos: 10 }];

describe("what a zoom holds under a note's text", () => {
	it.each([["its last line", LINE, 124], ["its last line, from far under it", LINE, 5000], ["the table it ends with", TABLE, 160], ["its last line between two handwriting blocks, by the first of them", INK, 330]])(
		"a regular note: %s", (_, last, y) => expect(settleAnchorAt(noteEnding(last), y)).toMatchObject({ pos: 10, top: 24, paintScale: 0.5, dpr: 2 }));

	it("an infinite canvas: its last line", () => expect(settleAnchorAt(noteEnding(LINE, 40, true), 130)).toMatchObject({ pos: 10, top: 24 }));
	it("a note that goes on after the last line drawn: nothing", () => expect(settleAnchorAt(noteEnding(LINE, 900), 130)).toBeNull());
	it("a note whose end is not drawn: nothing", () => expect(settleAnchorAt(noteEnding(GAP), 950)).toBeNull());
	it("above the note: nothing", () => expect(settleAnchorAt(noteEnding(LINE), 90)).toBeNull());
});
