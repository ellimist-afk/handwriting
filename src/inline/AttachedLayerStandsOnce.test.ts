import { describe, expect, it } from "vitest";
import { AttachedLayer, type AttachedGroup } from "./InkOverlayAttachedLayer";
import { shiftedStroke } from "./LineAnchor";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import { bumpStrokeRev } from "../ink/StrokeRev";

type Rect = [left: number, top: number, right: number, bottom: number];
interface Grid { el: HTMLCanvasElement; width: number; px: string[]; wiped: number }
const grids = new WeakMap<HTMLCanvasElement, Grid>();

function gridCanvas(): Grid {
	let width = 0, height = 0, m: Rect = [1, 1, 0, 0], clips: Rect[][] = [], path: Rect[] = [], saved: { m: Rect; clips: Rect[][] }[] = [], colour = "";
	const blank = () => { g.px = new Array<string>(width * height).fill(""); g.width = width; m = [1, 1, 0, 0]; clips = []; path = []; saved = []; };
	const onPx = (x0: number, y0: number, x1: number, y1: number): Rect => [m[0] * x0 + m[2], m[1] * y0 + m[3], m[0] * x1 + m[2], m[1] * y1 + m[3]];
	const low = (v: number) => Math.floor(v + 1e-6), high = (v: number) => Math.ceil(v - 1e-6);
	const each = (parts: Rect[], put: (i: number, x: number, y: number) => void) => {
		const hit = new Set<number>();
		for (const r of parts) for (let y = Math.max(0, low(r[1])); y < Math.min(height, high(r[3])); y++) for (let x = Math.max(0, low(r[0])); x < Math.min(width, high(r[2])); x++) {
			if ((parts.length === 1 || !hit.has(y * width + x)) && clips.every((union) => union.some((c) => x >= low(c[0]) && x < high(c[2]) && y >= low(c[1]) && y < high(c[3])))) { if (parts.length > 1) hit.add(y * width + x); put(y * width + x, x, y); }
		}
	};
	const reach = (x0: number, y0: number, x1: number, y1: number) => { const r = onPx(x0, y0, x1, y1), p = path.at(-1)!; path[path.length - 1] = [Math.min(p[0], r[0]), Math.min(p[1], r[1]), Math.max(p[2], r[2]), Math.max(p[3], r[3])]; };
	const calls: Record<string, (...a: never[]) => unknown> = {
		setTransform: (a: number, _b: number, _c: number, d: number, e: number, f: number) => { m = [a, d, e, f]; },
		save: () => { saved.push({ m, clips }); },
		restore: () => { const was = saved.pop(); if (was) ({ m, clips } = was); },
		beginPath: () => { path = []; },
		rect: (x: number, y: number, w: number, h: number) => { path.push(onPx(x, y, x + w, y + h)); },
		moveTo: (x: number, y: number) => { path.push(onPx(x, y, x, y)); },
		lineTo: (x: number, y: number) => { reach(x, y, x, y); },
		arc: (x: number, y: number, r: number) => { reach(x - r, y - r, x + r, y + r); },
		clip: () => { clips = [...clips, path]; },
		fill: () => { each(path, (i) => { g.px[i] += colour; }); },
		clearRect: (x: number, y: number, w: number, h: number) => { each([onPx(x, y, x + w, y + h)], (i) => { g.px[i] = ""; g.wiped++; }); },
		drawImage: (img: HTMLCanvasElement, x: number, y: number) => { const from = grids.get(img)!, [left, top, right, bottom] = onPx(x, y, x + img.width, y + img.height); each([[left, top, right, bottom]], (i, px, py) => { g.px[i] += from.px[(py - Math.round(top)) * from.width + px - Math.round(left)]!; }); },
	};
	const ctx = new Proxy({} as Record<string, unknown>, {
		get: (target, key) => { if (key in calls) return calls[key as string]; if (key in target) return target[key as string]; throw new Error(`the board has no ${String(key)}`); },
		set: (target, key, value) => { if (key === "fillStyle") colour = String(value); target[key as string] = value; return true; },
	});
	const el = {
		get width() { return width; }, set width(v: number) { width = v; blank(); },
		get height() { return height; }, set height(v: number) { height = v; blank(); },
		getContext: () => ctx,
	} as unknown as HTMLCanvasElement;
	const g: Grid = { el, width: 0, px: [], wiped: 0 };
	grids.set(el, g);
	return g;
}

interface Glass { backing: number; cam: { x: number; y: number; zoom: number } }
const PLAIN: Glass = { backing: 1, cam: { x: 0, y: 0, zoom: 1 } };
function strokeAt(id: string, color: string, x: number, y: number, tool: InkStroke["tool"] = "pen"): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool, color, width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}
const group = (id: string, members: InkStroke[], dy = 0): AttachedGroup => ({ id, members, offset: { dx: 0, dy }, shown: () => members.map((s) => shiftedStroke(s, dy, 0)) });
const BLUE = [strokeAt("s1", "#0000f1", 20, 20)], PINK = [strokeAt("s2", "#f100f1", 28, 21)], GREEN = [strokeAt("s3", "#00f100", 12, 61)], MARKER = [strokeAt("h", "#f1f100", 20, 20, "highlighter")];
const blue = (dy = 0) => group("blue", BLUE, dy), pink = (dy = 0) => group("pink", PINK, dy), green = () => group("green", GREEN);
const mark = (g: AttachedGroup): BBox => { const b = g.members[0]!.bbox; return { x: b.x - 4, y: b.y + g.offset.dy - 4, width: b.width + 8, height: b.height + 8 }; };

function rig(at = PLAIN) {
	const pen = gridCanvas(), hl = gridCanvas(), layer = new AttachedLayer(pen.el, hl.el, () => gridCanvas().el), { backing } = at, asked = { n: 0 };
	const paint = (groups: AttachedGroup[], all = false, note: AttachedGroup[] = groups, cam = at.cam, kept: string[] = []) =>
		layer.paint(cam, groups, all, undefined, { backingW: 160 * backing, backingH: 120 * backing, backing, cssW: 160, cssH: 120 }, true, new Set([...note.map((g) => g.id), ...kept]),
			() => { asked.n++; return new Map(note.map((g) => [g.id, g.members])); });
	return { layer, pen, hl, paint, asked };
}
function differ(got: Grid, want: Grid) {
	const out: string[] = [];
	let n = 0;
	for (let i = 0; i < Math.max(got.px.length, want.px.length); i++) if (got.px[i] !== want.px[i] && ++n <= 3) out.push(`${i % got.width},${Math.floor(i / got.width)}: ${got.px[i] || "blank"} for ${want.px[i] || "blank"}`);
	return { n, out };
}
const NONE = { n: 0, out: [] };
function fresh(groups: AttachedGroup[], at = PLAIN) {
	const r = rig(at);
	r.paint(groups, true);
	for (const g of groups) expect([...r.pen.px, ...r.hl.px].filter((p) => p.includes(g.members[0]!.color)).length, `premise: ${g.id} on the measure`).toBeGreaterThan(20 * Math.min(1, at.cam.zoom * at.backing) ** 2);
	return r;
}

describe("tied ink stands at one place on its layer", () => {
	it("painted at one place, then at another with its new place alone marked: it stands at the new one alone, in one paint and not a whole one", () => {
		const r = rig();
		r.paint([blue()], true);
		r.layer.moved([mark(blue(40))]);
		r.paint([blue(40)]);
		expect([r.layer.counts.paints, r.layer.counts.whole], "one paint more, in part").toEqual([2, 1]);
		expect(differ(r.pen, fresh([blue(40)]).pen)).toEqual(NONE);
	});

	it("the ink of its neighbours at both places is whole, and laid once", () => {
		const r = rig(), at = (dy: number) => [blue(dy), pink(), green()];
		r.paint(at(0), true);
		r.layer.moved([mark(blue(40))]);
		r.paint(at(40));
		expect(r.layer.counts.whole, "in part").toBe(1);
		expect(differ(r.pen, fresh(at(40)).pen)).toEqual(NONE);
	});

	it("moved with nothing marked at all: it goes in the next paint", () => {
		const r = rig(), at = (dy: number) => [blue(dy), pink(), green()];
		r.paint(at(0), true);
		r.paint(at(40));
		expect(r.layer.counts.whole, "in part").toBe(1);
		expect(differ(r.pen, fresh(at(40)).pen)).toEqual(NONE);
	});

	it("moved by parts of a pixel, on glass of other scales: no rim of it stays, and no neighbour is cut", () => {
		for (const backing of [1, 1.5, 2, 3]) for (const zoom of [0.45, 1, 1.37]) for (const y of [0, 0.37]) {
			const glass = { backing, cam: { x: y / 2, y, zoom } }, r = rig(glass), at = (dy: number) => [blue(dy), pink(), green()];
			r.paint(at(0), true);
			for (const dy of [0.4, 7.3, 40.61, 39.9, 0]) {
				r.paint(at(dy));
				expect(differ(r.pen, fresh(at(dy), glass).pen), `backing ${backing}, zoom ${zoom}, camera ${y}, moved to ${dy}`).toEqual(NONE);
			}
			expect(r.layer.counts.whole, "in part, each of them").toBe(1);
		}
	});

	it.each<[string, (dy: number) => AttachedGroup]>([
		["taken back: the same ink as another stroke", (dy) => group("blue", [strokeAt("s1", "#0000f1", 20, 20)], dy)],
		["rubbed out in part: its first end is left", (dy) => { const s = strokeAt("s1a", "#0000f1", 20, 20), points = s.points.slice(0, 3); return group("blue", [{ ...s, points, bbox: computeBBox(points, 2) }], dy); }],
		["read from the file: stored at another place", (dy) => group("blue", [strokeAt("s1", "#0000f1", 20, 26)], dy - 6)],
	])("moved in the very paint in which its ink comes anew, %s: its first place is empty and it stands whole at the new one", (_name, anew) => {
		const r = rig();
		r.paint([blue(), pink(), green()], true);
		r.paint([anew(40), pink(), green()]);
		expect(r.layer.counts.whole, "in part").toBe(1);
		expect(differ(r.pen, fresh([anew(40), pink(), green()]).pen), "in that paint").toEqual(NONE);
		r.paint([anew(9), pink(), green()]);
		expect(differ(r.pen, fresh([anew(9), pink(), green()]).pen), "moved once more").toEqual(NONE);
		r.paint([anew(9), pink(), green()], true);
		expect(differ(r.pen, fresh([anew(9), pink(), green()]).pen), "painted whole after it").toEqual(NONE);
	});

	it("gone from the note: nothing of it stays, and its neighbour is whole", () => {
		const r = rig();
		r.paint([blue(), pink(), green()], true);
		r.paint([pink(), green()]);
		expect(differ(r.pen, fresh([pink(), green()]).pen)).toEqual(NONE);
		const { paints } = r.layer.counts;
		r.paint([pink(), green()]);
		expect(r.layer.counts.paints, "and it is forgotten").toBe(paints);
	});

	it("in the note but not read yet: it stays where it is until it is painted again, and then stands there alone", () => {
		const r = rig(), note = [blue(), pink(), green()], before = fresh(note);
		r.paint(note, true);
		r.paint([pink(), green()], false, note);
		expect(differ(r.pen, before.pen), "it stays").toEqual(NONE);
		r.layer.moved([mark(blue(40))]);
		r.paint([blue(40), pink(), green()]);
		expect(differ(r.pen, fresh([blue(40), pink(), green()]).pen), "it went").toEqual(NONE);
	});

	it.each([["at its place in the file", 0], ["at a correction", 3]])("in the note but not read yet, standing %s, across the first place of one that moves: no part of it is missing in any paint", (_name, dy) => {
		const r = rig(), note = (d: number) => [blue(d), pink(dy), green()];
		r.paint(note(0), true);
		r.paint([blue(40), green()], false, note(40));
		expect(r.layer.counts.whole, "in part").toBe(1);
		expect(differ(r.pen, fresh(note(40)).pen), "it stands whole, under and over the same ink as before").toEqual(NONE);
		r.layer.moved([mark(blue(0))]);
		r.paint([blue(40), green()], false, note(40));
		expect(differ(r.pen, fresh(note(40)).pen), "a place wiped there by a mark").toEqual(NONE);
		r.paint([blue(40), pink(12), green()]);
		expect(differ(r.pen, fresh([blue(40), pink(12), green()]).pen), "read, it goes").toEqual(NONE);
	});

	it("two groups not read yet, one over the other, both across that place: they stand as they stood", () => {
		const across = group("across", [strokeAt("s4", "#f10000", 24, 19)]), r = rig(), note = (d: number) => [pink(), across, blue(d), green()];
		r.paint(note(0), true);
		r.paint([blue(40), green()], false, note(40));
		expect(differ(r.pen, fresh(note(40)).pen)).toEqual(NONE);
	});

	it("one of two not read yet is crossed, the other far off, read ink between them and over them: all stand in the note's order", () => {
		const far = group("far", [strokeAt("s4", "#f10000", 120, 90)]), across = group("across", [strokeAt("s5", "#f15500", 24, 19)]), over = group("over", [strokeAt("s6", "#00f1f1", 26, 20)]);
		const r = rig(), note = (d: number) => [far, blue(d), pink(), across, over, green()];
		r.paint(note(0), true);
		r.paint([blue(40), pink(), over, green()], false, note(40));
		expect(r.layer.counts.whole, "in part").toBe(1);
		expect(differ(r.pen, fresh(note(40)).pen)).toEqual(NONE);
	});

	it.each([["at its place in the file", 0], ["at a correction", 3]])("two groups, one standing %s rubbed out whole while the note's list still names it: nothing of it comes back, and undo brings it once", (_name, dy) => {
		const r = rig(), all = [blue(), pink(dy), green()], left = [blue(), green()];
		r.paint(all, true);
		r.layer.moved([mark(pink(dy))]);
		r.paint(left, false, left, undefined, ["pink"]);
		expect(r.layer.counts.whole, "in part").toBe(1);
		expect(differ(r.pen, fresh(left).pen), "rubbed out").toEqual(NONE);
		r.layer.moved([mark(blue())]);
		r.paint(left, false, left, undefined, ["pink"]);
		expect(differ(r.pen, fresh(left).pen), "its neighbour painted once more").toEqual(NONE);
		r.layer.moved([mark(pink(dy))]);
		r.paint(all);
		expect(differ(r.pen, fresh(all).pen), "taken back").toEqual(NONE);
	});

	it.each<[string, (a: InkStroke, b: InkStroke) => InkStroke[]]>([
		["one of its two strokes rubbed out, or lifted by a drag", (a) => [a]],
		["the stroke across that place rubbed out", (_a, b) => [b]],
		["one rubbed out in part", (a, b) => { const points = b.points.slice(0, 3); return [a, { ...b, id: "s5a", points, bbox: computeBBox(points, 2) }]; }],
		["one moved", (a, b) => { for (const p of b.points) p.y += 20; Object.assign(b, { bbox: computeBBox(b.points, 2) }); bumpStrokeRev(b); return [a, b]; }],
		["one of another colour", (a, b) => [a, { ...b, color: "#005555" }]],
	])("in the note but not read yet, and no longer as it stood, %s: it stands as the note has it now, or not at all", (_name, anew) => {
		for (const dy of [0, 3]) for (const by of ["one moves across it", "a mark elsewhere"]) {
			const r = rig(), a = strokeAt("s2", "#f100f1", 28, 21), b = strokeAt("s5", "#f15500", 60, 22), to = by === "a mark elsewhere" ? 0 : 40;
			r.paint([blue(), group("pair", [a, b], dy), green()], true);
			const now = anew(a, b), note = (at: number) => [blue(to), group("pair", now, at), green()];
			if (to === 0) r.layer.moved([mark(green())]);
			r.paint([blue(to), green()], false, note(dy));
			expect(r.layer.counts.whole, "in part").toBe(1);
			expect(differ(r.pen, fresh(note(dy)).pen), `${by}, at ${dy}`).toEqual(NONE);
			r.paint(note(12));
			expect(differ(r.pen, fresh(note(12)).pen), `${by}, at ${dy}, then read`).toEqual(NONE);
		}
	});

	it("a highlighter stroke goes in the same way", () => {
		const at = (dy: number) => [group("marker", MARKER, dy)], r = rig();
		r.paint(at(0), true);
		r.layer.moved([mark(at(40)[0]!)]);
		r.paint(at(40));
		expect(r.hl.px.some((p) => p !== ""), "premise: on the highlighter's canvas").toBe(true);
		expect(differ(r.hl, fresh(at(40)).hl)).toEqual(NONE);
	});

	it("nothing moved: no paint, and a mark for another group wipes no pixel more than that mark", () => {
		const r = rig(), all = () => [blue(), pink(), green()], b = mark(green());
		r.paint(all(), true);
		const { paints } = r.layer.counts, wiped = r.pen.wiped;
		r.paint(all());
		expect([r.layer.counts.paints, r.pen.wiped]).toEqual([paints, wiped]);
		r.layer.moved([b]);
		r.paint(all());
		expect(r.pen.wiped - wiped).toBe(b.width * b.height);
		expect(r.asked.n, "and the note's strokes are not asked for").toBe(0);
		expect(differ(r.pen, fresh(all()).pen)).toEqual(NONE);
	});

	it("written to the file where it is shown, its correction gone with that: no paint", () => {
		const r = rig(), now = group("blue", [strokeAt("s1", "#0000f1", 20, 60)]);
		r.paint([blue(40), green()], true);
		const { paints } = r.layer.counts;
		r.paint([now, green()]);
		expect(r.layer.counts.paints).toBe(paints);
		expect(differ(r.pen, fresh([now, green()]).pen)).toEqual(NONE);
	});

	it("a place painted before the canvases moved, or were let go, is worth nothing", () => {
		for (const between of ["moved", "let go"]) {
			const r = rig(), cam = between === "moved" ? { x: 0, y: 8, zoom: 1 } : PLAIN.cam, b = mark(green());
			r.paint([blue(), green()], true);
			if (between === "let go") r.layer.release();
			r.paint([blue(40), green()], false, undefined, cam);
			expect(r.layer.counts.whole, `${between}: whole`).toBe(2);
			const wiped = r.pen.wiped;
			r.layer.moved([b]);
			r.paint([blue(40), green()], false, undefined, cam);
			expect(r.pen.wiped - wiped, `${between}: the mark alone`).toBe(b.width * b.height);
			expect(differ(r.pen, fresh([blue(40), green()], { backing: 1, cam }).pen), between).toEqual(NONE);
		}
	});
});
