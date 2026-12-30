import { describe, expect, it } from "vitest";
import { boardCamera, boardOf, boardPathOf, boardViewRect } from "./BoardProbe";

const el = (left = 0, top = 0, width = 800, height = 600) => ({
	getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
	appendChild: <T>(c: T) => c,
});

function fakeBoard(over: Record<string, unknown> = {}) {
	const s = (over.scale as number) ?? 2;
	const cx = (over.x as number) ?? 0;
	const cy = (over.y as number) ?? 0;
	return {
		canvasEl: el(),
		wrapperEl: el(100, 50, 800, 600),
		x: cx,
		y: cy,
		zoom: Math.log2(s),
		scale: s,
		history: { data: [{}], current: 0 },
		undo: () => undefined,
		redo: () => undefined,
		posFromClient: (p: { x: number; y: number }) => ({ x: cx + (p.x - 500) / s, y: cy + (p.y - 350) / s }),
		...over,
	};
}

const view = (canvas: unknown, type = "canvas", path = "Boards/Plan.canvas") => ({ getViewType: () => type, canvas, file: { path } });

describe("board probe", () => {
	it("reads the board of a Canvas view", () => {
		const b = fakeBoard();
		expect(boardOf(view(b))).toBe(b);
		expect(boardPathOf(view(b))).toBe("Boards/Plan.canvas");
	});

	it("a view that is not a board, or a board missing a part the ink reads, gives null", () => {
		expect(boardOf(view(fakeBoard(), "markdown"))).toBeNull();
		expect(boardOf(null)).toBeNull();
		expect(boardOf({ canvas: fakeBoard() })).toBeNull();
		expect(boardOf(view(null))).toBeNull();
		expect(boardOf(view(fakeBoard({ canvasEl: {} })))).toBeNull();
		expect(boardOf(view(fakeBoard({ wrapperEl: undefined })))).toBeNull();
		expect(boardOf(view(fakeBoard({ scale: 0 })))).toBeNull();
		expect(boardOf(view(fakeBoard({ x: Number.NaN })))).toBeNull();
		expect(boardOf(view(fakeBoard({ posFromClient: undefined })))).toBeNull();
		expect(boardOf(view(fakeBoard({ undo: 1 })))).toBeNull();
		expect(boardOf({ getViewType: () => { throw new Error("gone"); }, canvas: fakeBoard() })).toBeNull();
		expect(boardPathOf(view(fakeBoard(), "canvas", "Notes/Plan.md"))).toBeNull();
		expect(boardPathOf({})).toBeNull();
	});

	it("the camera, and what the frame shows in board px", () => {
		const b = fakeBoard({ x: 40, y: -20, scale: 2 });
		expect(boardCamera(b)).toEqual({ x: 40, y: -20, zoom: 1, scale: 2 });
		expect(boardViewRect(b)).toEqual({ x0: -160, y0: -170, x1: 240, y1: 130 });
		expect(boardViewRect(fakeBoard({ posFromClient: () => ({ x: Number.NaN, y: 0 }) }))).toBeNull();
		expect(boardViewRect(fakeBoard({ posFromClient: () => { throw new Error("detached"); } }))).toBeNull();
	});
});
