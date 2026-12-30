import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { blockLayout, paintBlockGuides, paintBlockInk, svgEmbedsIn, BLOCK_MIN_ROWS } from "./BlockEmbed";
import { BlockMarks, BlockPages, blockEmbedsIn } from "./BlockEmbedExtension";
import { drawCommitted } from "../ink/StrokeRenderer";
import { committedFloorFor } from "../inline/InkOverlayRegistry";
import { inkToSvgSliced, type SvgCopyMarker } from "../ink/SvgExport";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, type PageData } from "../model/PageData";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;

function stroke(id: string, tool: "pen" | "highlighter" = "pen", x = 20): InkStroke {
	const width = 2;
	const points = [{ x, y: 20, pressure: 0.5, t: 0 }, { x: x + 30, y: 40, pressure: 0.5, t: 8 }, { x: x + 60, y: 30, pressure: 0.5, t: 16 }];
	return { id, color: "#123456", width, tool, points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function recorder() {
	const log: string[] = [];
	const t: Record<string, unknown> = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 0, lineCap: "", lineJoin: "" };
	const ctx = new Proxy(t, {
		get: (o, k) => (k in o ? o[k as string] : (...a: unknown[]) => void log.push(`${String(k)}(${a.map((v) => (typeof v === "number" ? v.toFixed(4) : String(v))).join(",")})`)),
		set: (o, k, v) => {
			o[k as string] = v;
			log.push(`${String(k)}=${String(v)}`);
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, log };
}

describe("D1: an svg embed draws as a block only by its file's block mark", () => {
	const marks: Record<string, SvgCopyMarker | null> = {
		"Pictures/renamed by hand.svg": { pageId: BLOCK_1, stamp: "s1" },
		"Notes/plain.svg": null,
		"Notes/n.ink.svg": { pageId: NOTE_ID },
	};
	const resolve = (link: string): string | null => (link === "elsewhere.svg" ? null : link);
	const peek = (path: string): SvgCopyMarker | null | undefined => (path in marks ? marks[path] : undefined);
	const doc = Text.of([
		"# Note",
		"![[Pictures/renamed by hand.svg]]",
		"![[Notes/plain.svg]] and ![[Notes/n.ink.svg|300]]",
		"![[Notes/unread.svg]] ![[elsewhere.svg]] [[Pictures/renamed by hand.svg]]",
	]);
	const all = [{ from: 0, to: doc.length }];
	const boxed = { ...emptyPage(BLOCK_1), surface: "block", blockBox: { width: 600, height: 120 }, strokes: [stroke("p1")] } as PageData;
	const pageOf = (pageId: string, stamp: string | undefined): PageData | null | undefined =>
		pageId === BLOCK_1 && stamp === "s1" ? boxed : undefined;

	it("a renamed picture with a block's mark draws that block, found by the mark alone", () => {
		const found = blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, pageOf, []);
		expect(found.map((f) => [f.pageId, f.stamp, doc.sliceString(f.from, f.to)])).toEqual([[BLOCK_1, "s1", "![[Pictures/renamed by hand.svg]]"]]);
		expect(found[0]!.page).toBe(boxed);
	});

	it("an svg with no mark, or a note copy's mark, or not read yet, keeps Obsidian's embed", () => {
		const unread = new Set<string>();
		const found = blockEmbedsIn(doc, [{ from: doc.line(3).from, to: doc.length }], "Notes/n.md", resolve, peek, pageOf, [], unread);
		expect(found).toEqual([]);
		expect([...unread]).toEqual(["Notes/unread.svg"]);
	});

	it("a block page not read yet, unreadable, or with no usable box keeps Obsidian's embed", () => {
		const unloaded = new Map<string, { pageId: string; stamp: string | undefined }>();
		expect(blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, () => undefined, [], new Set(), unloaded)).toEqual([]);
		expect([...unloaded.values()]).toEqual([{ pageId: BLOCK_1, stamp: "s1" }]);
		expect(blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, () => null, [])).toEqual([]);
		const noBox = { ...boxed, blockBox: undefined } as PageData;
		expect(blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, () => noBox, [])).toEqual([]);
		const badBox = { ...boxed, blockBox: { width: 0, height: 120 } } as PageData;
		expect(blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, () => badBox, [])).toEqual([]);
	});

	it("with the cursor on the embed, its text shows", () => {
		const at = doc.line(2).from + 4;
		expect(blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, pageOf, [{ from: at, to: at }])).toEqual([]);
		const before = doc.line(1).from;
		expect(blockEmbedsIn(doc, all, "Notes/n.md", resolve, peek, pageOf, [{ from: before, to: before }])).toHaveLength(1);
	});

	it("reads the link out of an embed with a size or heading part", () => {
		expect(svgEmbedsIn("x ![[a b.svg|300]] ![[c.svg#x]] ![[d.png]]").map((e) => e.link)).toEqual(["a b.svg", "c.svg"]);
	});

	it("a mark is read again only when the file's time or size changed", async () => {
		let st = { mtime: 1, size: 10 };
		let reads = 0;
		const m = new BlockMarks({
			stat: async () => st,
			read: async () => {
				reads++;
				return `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_1}"></svg>`;
			},
		});
		expect(m.peek("p.svg")).toBeUndefined();
		expect(await m.refresh("p.svg")).toBe(true);
		expect(m.peek("p.svg")?.pageId).toBe(BLOCK_1);
		expect(await m.refresh("p.svg")).toBe(false);
		expect(reads).toBe(1);
		st = { mtime: 2, size: 10 };
		await m.refresh("p.svg");
		expect(reads).toBe(2);
	});

	const pagesRead = (): { pages: BlockPages; loads: string[] } => {
		const loads: string[] = [];
		const pages = new BlockPages({
			loadBlock: async (pageId) => {
				loads.push(pageId);
				return { ...emptyPage(pageId), surface: "block", blockBox: { width: 600, height: 120 } } as PageData;
			},
		});
		return { pages, loads };
	};

	it("two copies of one block at different stamps: both pages are kept, and asked again, neither is read again", async () => {
		const { pages, loads } = pagesRead();
		expect(await pages.load(BLOCK_1, "s1")).toBe(true);
		expect(await pages.load(BLOCK_1, "s2")).toBe(true);
		expect(pages.peek(BLOCK_1, "s1")?.pageId).toBe(BLOCK_1);
		expect(pages.peek(BLOCK_1, "s2")?.pageId).toBe(BLOCK_1);
		for (let i = 0; i < 3; i++) {
			expect(await pages.load(BLOCK_1, "s1")).toBe(false);
			expect(await pages.load(BLOCK_1, "s2")).toBe(false);
		}
		expect(loads).toEqual([BLOCK_1, BLOCK_1]);
	});

	it("past four stamps of one block, the stamp read first is let go; another block keeps its own", async () => {
		const { pages } = pagesRead();
		const other = `${NOTE_ID}.block2`;
		await pages.load(other, "s1");
		for (const s of ["s1", "s2", "s3", "s4", "s5"]) await pages.load(BLOCK_1, s);
		expect(["s1", "s2", "s3", "s4", "s5"].map((s) => pages.peek(BLOCK_1, s) !== undefined)).toEqual([false, true, true, true, true]);
		expect(pages.peek(other, "s1")?.pageId).toBe(other);
	});

	it("the page held for a block while a newer picture is read is the newest one read", async () => {
		const { pages } = pagesRead();
		await pages.load(BLOCK_1, "s1");
		await pages.load(BLOCK_1, "s2");
		expect(pages.held(BLOCK_1)?.stamp, "read at s1, then at s2").toBe("s2");
	});

	it("a newer picture that cannot be read: the page held is the one read before it", async () => {
		const got: PageData[] = [];
		const pages = new BlockPages({
			loadBlock: async (pageId) => {
				if (got.length === 1) throw new Error("unreadable");
				const p = { ...emptyPage(pageId), surface: "block", blockBox: { width: 600, height: 120 } } as PageData;
				got.push(p);
				return p;
			},
		});
		await pages.load(BLOCK_1, "s1");
		await pages.load(BLOCK_1, "s2");
		expect(pages.peek(BLOCK_1, "s2"), "premise: the picture at s2 cannot be read").toBeNull();
		expect(pages.held(BLOCK_1)?.stamp, "the held stamp is not the one read before").toBe("s1");
		expect(pages.held(BLOCK_1)?.page, "the held page is not the one read at s1").toBe(got[0]);
	});

	it("a mark at a stamp that could not be read: no block, and the held page is not drawn", () => {
		const one = Text.of(["# Note", "![[b.svg]]"]);
		const atS2 = (path: string): SvgCopyMarker | null | undefined => (path === "b.svg" ? { pageId: BLOCK_1, stamp: "s2" } : undefined);
		const held = () => ({ stamp: "s1" as string | undefined, page: boxed });
		const found = blockEmbedsIn(one, [{ from: 0, to: one.length }], "n.md", (link) => link, atS2, () => null, [], new Set(), new Map(), () => false, held);
		expect(found, "a picture that could not be read drew the held page").toEqual([]);
	});
});

describe("D2: the block's ink goes through the note's committed paint", () => {
	const strokes = [stroke("h", "highlighter", 10), stroke("p1"), stroke("p2", "pen", 200)];
	const notePaint = (cam: { x: number; y: number; zoom: number }, w: number, h: number) => {
		const note = { h: recorder(), p: recorder() };
		const floor = committedFloorFor(2, 2);
		drawCommitted(note.h.ctx, cam, strokes, w, h, true, "highlighter", undefined, floor);
		drawCommitted(note.p.ctx, cam, strokes, w, h, true, "pen", false, floor);
		return note;
	};

	it.each([
		["1:1, a box narrower than the text", { width: 500, height: 120 }, 600, 1],
		["scaled down, a box twice the text width", { width: 1200, height: 240 }, 600, 0.5],
	])("%s: call for call the paint a note makes of the same strokes at that one factor", (_name, box, textWidth, zoom) => {
		const layout = blockLayout(box, textWidth, 24)!;
		expect(layout.cam, "the block's one factor").toEqual({ x: 0, y: 0, zoom });
		const block = { h: recorder(), p: recorder() };
		paintBlockInk(block.h.ctx, block.p.ctx, strokes, layout, 2, 2);
		const note = notePaint({ x: 0, y: 0, zoom }, layout.cssWidth, layout.cssHeight);
		expect(block.p.log.length, "precondition: the pen layer painted").toBeGreaterThan(2);
		expect(block.h.log.length, "precondition: the highlighter layer painted").toBeGreaterThan(2);
		expect(block.h.log).toEqual(note.h.log);
		expect(block.p.log).toEqual(note.p.log);
	});
});

describe("D3: the frame is whole rows at the note's line height, never under 3", () => {
	it("rows from the scaled box; the outline is the full text width; a wider box scales down, a narrower one never up", () => {
		expect(blockLayout({ width: 600, height: 40 }, 600, 24)!.rows).toBe(BLOCK_MIN_ROWS);
		expect(blockLayout({ width: 600, height: 96 }, 600, 24)!.rows).toBe(4);
		expect(blockLayout({ width: 600, height: 200 }, 600, 24)!.rows).toBe(9);
		const half = blockLayout({ width: 600, height: 200 }, 300, 24)!;
		expect(half.cam).toEqual({ x: 0, y: 0, zoom: 0.5 });
		expect(half.cssWidth).toBe(300);
		expect(half.rows).toBe(5);
		expect(half.cssHeight).toBe(5 * 24);
		const narrow = blockLayout({ width: 300, height: 100 }, 600, 24)!;
		expect(narrow.cam.zoom, "a narrower box was scaled up").toBe(1);
		expect(narrow.cssWidth, "the outline is not the full text width").toBe(600);
		expect(narrow.rows).toBe(5);
		expect(blockLayout({ width: 0, height: 10 }, 600, 24)).toBeNull();
		expect(blockLayout({ width: 600, height: 10 }, 600, Number.NaN)).toBeNull();
	});

	it("a hundredth of the box's own units over whole rows is no row, as a file rounds a height to one; two hundredths are", () => {
		for (const [row, zoom] of [[24, 1], [25.5, 1], [27.506, 1], [27.506, 1.7], [48, 2]] as const) for (const n of [3, 6, 40]) {
			const rows = (over: number): number => blockLayout({ width: 300, height: (n * row) / zoom + over }, 600, row, zoom)!.rows;
			expect([rows(-0.01), rows(0), rows(0.01), rows(0.02), rows(1)], `${n} rows of ${row} px at ${zoom}`).toEqual([n, n, n, n + 1, n + 1]);
		}
	});

	it("a faint outline round the frame and a line under each row but the last", () => {
		const layout = blockLayout({ width: 600, height: 40 }, 600, 24)!;
		const g = recorder();
		paintBlockGuides(g.ctx, layout, "#888888");
		expect(g.log.filter((l) => l.startsWith("strokeRect("))).toEqual(["strokeRect(0.5000,0.5000,599.0000,71.0000)"]);
		expect(g.log.filter((l) => l.startsWith("moveTo("))).toEqual(["moveTo(0.0000,24.5000)", "moveTo(0.0000,48.5000)"]);
		expect(g.log).toContain("globalAlpha=0.25");
	});
});

describe("D4, pin: the picture Reading view shows is the ink alone", () => {
	it("no outline and no lines in the block's picture, only the ink's paths", async () => {
		const svg = await inkToSvgSliced([stroke("p1"), stroke("h", "highlighter", 10)], { pageId: BLOCK_1 }, async () => true, 4, () => 0, {
			x: 0,
			y: 0,
			width: 600,
			height: 120,
		});
		expect(svg).not.toBeNull();
		const tags = [...svg!.matchAll(/<([a-zA-Z]+)\b/g)].map((m) => m[1]);
		expect(new Set(tags)).toEqual(new Set(["svg", "g", "path"]));
	});
});
