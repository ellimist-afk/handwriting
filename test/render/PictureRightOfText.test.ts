import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INK, MAGENTA, PANE, PIC, TALL, closeBrowser, line, onNote, openBrowser, type Box, type Hand, type Holds, type Mount, type Note, type Pt, type Seen } from "./leftOfTextRig";
import { decodePng } from "./pngInk";

beforeAll(openBrowser, 120_000);
afterAll(closeBrowser);

const WIDE = 1000, NARROW = 360, TWO = "c3c3c3c3-0000-4000-8000-00000000000c";
type Colour = (r: number, g: number, b: number) => boolean;
const RED: Colour = (r, g, b) => r - g > 150 && r - b > 150;
const GREEN: Colour = (r, g, b) => g - r > 150 && g - b > 150;
const GREEN_INK: Colour = (r, g, b) => g - r > 100 && g - b > 100;

interface View { name: string; mount: Mount; zoom?: number; wheel?: number }
const regular = (zoomOn: boolean, more: Partial<Mount> = {}): Mount => ({ canvas: false, zoomOn, paneW: WIDE, ...more });
const infinite = (zoomOn: boolean): Mount => ({ canvas: true, zoomOn, paneW: WIDE, far: true });
const VIEWS: View[] = [
	{ name: "an ordinary note, no zoom in the options, 100 percent", mount: regular(false) },
	{ name: "an ordinary note at 100 percent", mount: regular(true) },
	{ name: "an ordinary note at 50 percent", mount: regular(true), zoom: 0.5 },
	{ name: "an ordinary note at 200 percent, its right side in the pane", mount: regular(true), zoom: 2, wheel: 2000 },
	{ name: "an ordinary note in a narrow pane", mount: regular(true, { paneW: NARROW }) },
	{ name: "an ordinary note at 50 percent in a narrow pane with 24 px of paper beside the text", mount: regular(true, { paneW: NARROW, pad: 24 }), zoom: 0.5 },
	{ name: "Infinite canvas at 100 percent", mount: infinite(true) },
	{ name: "Infinite canvas at 50 percent", mount: infinite(true), zoom: 0.5 },
	{ name: "Infinite canvas at 200 percent, its right side in the pane", mount: infinite(true), zoom: 2, wheel: 600 },
];

interface Choice { name: string; ink: string[]; pictures: string[]; colours: Colour[] }
const PICKS: Choice[] = [
	{ name: "a picture", ink: [], pictures: [PIC], colours: [RED] },
	{ name: "two pictures", ink: [], pictures: [PIC, TWO], colours: [RED, GREEN] },
	{ name: "a picture and ink", ink: [INK], pictures: [PIC], colours: [RED, MAGENTA] },
	{ name: "ink", ink: [INK], pictures: [], colours: [MAGENTA] },
];

const sides = (s: Seen, p: Choice): { left: number; right: number } => {
	const all: Box[] = [...p.ink.map((i) => s.strokes[i]!), ...p.pictures.map((i) => s.images[i]!)];
	return { left: Math.min(...all.map((b) => b.x)), right: Math.max(...all.map((b) => b.x + b.width)) };
};
const saved = (s: Seen): unknown => JSON.parse(JSON.stringify([s.images, s.strokes], (_key, v: unknown) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)));
const sideways = (s: Seen): number => s.scroll.width - s.scroll.client;
const edges = (s: Seen): { left: number; right: number } => ({ left: Math.min(0, s.edge), right: (s.paneRight - s.zero) / s.px });
const near = (s: Seen): number => 1 / s.px + 0.07;

async function go(n: Note, v: { zoom?: number; wheel?: number }): Promise<Seen> {
	if (!v.zoom) return n.seen();
	const at = await n.call<Seen>("zoomTo", v.zoom);
	if (!v.wheel) return at;
	await n.page.mouse.move(at.pane + 200, 300);
	await n.page.mouse.wheel(v.wheel, 0);
	await n.call("still");
	return n.seen();
}

async function pick(n: Note, p: { ink: string[]; pictures: string[] }, hand?: Hand): Promise<Holds & { se: Pt; nw: Pt }> {
	await n.call("mouseInk", hand === "mouse" && p.pictures.length === 0);
	await n.call("pick", p.ink, p.pictures);
	await n.call("settle", 4);
	const h = (await n.call<Holds>("holds"))!, s = await n.seen(), nw = { x: h.far.x - h.box.width * s.px, y: h.far.y };
	return { ...h, nw, se: { x: h.far.x + nw.x - h.foot.x, y: h.foot.y } };
}

async function painted(n: Note, colours: Colour[]): Promise<Array<[number, number]>> {
	if (!colours.length) return [];
	const at = await n.seen(), clip = { x: Math.floor(at.pane), y: PANE.top, width: Math.floor(at.paneRight - at.pane), height: PANE.height };
	const d = decodePng(await n.page.screenshot({ clip }));
	return colours.map((is) => {
		let from = Infinity, to = -Infinity;
		for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
			const i = (y * d.width + x) * d.channels;
			if (is(d.px[i]!, d.px[i + 1]!, d.px[i + 2]!)) { from = Math.min(from, x); to = Math.max(to, x); }
		}
		return [clip.x + from, clip.x + to];
	});
}

function corner(about: Pt, at: Pt, times: number): { path: Pt[]; times: number } {
	const reach = at.x > about.x ? 1490 : 2, k = Math.min(times, (reach - about.x) / (at.x - about.x), (PANE.top + PANE.height - 20 - about.y) / (at.y - about.y));
	return { times: k, path: line(at, { x: about.x + (at.x - about.x) * k, y: about.y + (at.y - about.y) * k }, 12) };
}

const soft = (times: number): number => Math.max(2.5, times);

async function pull(n: Note, hand: Hand, path: Pt[], colours: Colour[], off: number): Promise<Seen> {
	const before = await n.seen();
	let held: Array<[number, number]> = [];
	await n.drag(hand, path, async () => { held = await painted(n, colours); });
	const after = await n.seen(), shown = await painted(n, colours);
	shown.forEach((x, i) => x.forEach((side, j) => expect(Math.abs(side - held[i]![j]!), `the paint moved at the lift: ${held[i]} to ${x}`).toBeLessThanOrEqual(off)));
	expect([after.zero, after.scroll.top], "the page stands still").toEqual([before.zero, before.scroll.top]);
	if (after.undo === before.undo) return after;
	expect(after.undo, "one step to undo").toBe(before.undo + 1);
	expect(await n.call("undo")).toBe(true);
	expect(saved(await n.seen()), "one Undo puts it back").toEqual(saved(before));
	expect(await n.call("redo")).toBe(true);
	expect(saved(await n.seen()), "one Redo gives it again").toEqual(saved(after));
	return after;
}

describe.each(["mouse", "pen", "finger"] as const)("with a %s, past the right", (hand) => {
	it.each(VIEWS.map((v) => [v.name, v] as const))("%s: pictures and ink stop at the edge and the note does not go sideways", async (_name, v) => {
		const rows: string[] = [], wrong: string[] = [];
		try { await onNote(v.mount, async (n, first) => {
			const canvas = v.mount.canvas, edge = edges(first), limit = canvas ? Infinity : edge.right;
			if (!canvas) expect(sideways(first), "premise: the note does not go sideways").toBe(0);
			let at = await go(n, v);
			const edgeAt = at.zero + edge.right * at.px, end = Math.min(at.paneRight, edgeAt) - 29.7;
			await n.call("putPicture", PIC, "#ff0000", { x: end - 100, y: 200 }, 100, 40);
			await n.call("putPicture", TWO, "#00cc00", { x: end - 80, y: 260 }, 60, 30);
			await n.call("putInk", INK, "#ff00ff", { x: end - 80, y: 312 }, { x: end - 25, y: 326 });
			const steps = (await n.seen()).undo;
			rows.push(`${hand}, ${v.name}: edges at 100 percent ${edge.left.toFixed(2)} and ${edge.right.toFixed(2)}, zoom ${at.k}, scrolled ${at.scroll.left}, text ${at.zero.toFixed(1)}, pane ${at.pane} to ${at.paneRight.toFixed(1)}`);
			const say = async (what: string, p: Choice, s: Seen, want: { left: number; right: number }, slack: { left: number; right: number }, reached: boolean): Promise<void> => {
				const got = sides(s, p), wide = canvas ? 0 : sideways(v.zoom ? await n.call<Seen>("zoomTo", 1) : s);
				const row = `${what}: ${got.left.toFixed(2)} to ${got.right.toFixed(2)}, want ${want.left.toFixed(2)} to ${want.right.toFixed(2)}${reached ? " (the edge)" : ""}${canvas ? "" : `, sideways at 100 percent ${wide}`}`;
				rows.push(row);
				if (s.undo !== steps + 1 || wide !== 0 || got.right > limit + 0.005 || got.left < edge.left - 0.02 || Math.abs(got.left - want.left) > slack.left || Math.abs(got.right - want.right) > slack.right) wrong.push(row);
				if (s.undo > steps) await n.call("undo");
				at = canvas ? await n.seen() : await go(n, v);
			};
			for (const p of PICKS) {
				let h = await pick(n, p, hand);
				const edgeNow = at.zero + edge.right * at.px, whole = canvas && !p.pictures.length && edgeNow < at.paneRight - 100;
				const start = sides(await n.seen(), p), size = start.right - start.left, goal = whole ? at.paneRight - 20 : Math.max(at.paneRight, edgeNow) + 60;
				const grab = { x: h.middle.x, y: p.pictures.length ? 220 : h.middle.y }, to = { x: grab.x + goal - h.far.x, y: grab.y + 12 }, free = start.right + (to.x - grab.x) / at.px;
				const right = Math.min(limit, free), box = await pull(n, hand, line(grab, to, 12), p.colours, 1);
				await say(`${p.name} by its box`, p, box, { left: right - size, right }, { left: near(box), right: near(box) }, free > limit);

				const foot = async (side: "right" | "left", times: number): Promise<void> => {
					const about = side === "right" ? h.nw : h.far, c = corner(about, side === "right" ? h.se : h.foot, times), asked = size * c.times;
					const w = Math.min(asked, limit - edge.left), x = side === "right" ? Math.min(start.left, limit - w) : Math.max(edge.left, start.right - w);
					const s = await pull(n, hand, c.path, p.colours, soft(c.times)), reached = asked > w || (side === "right" ? start.left + asked > limit : start.right - asked < edge.left);
					const still = near(s), loose = still + (asked > w ? 0 : 12 / s.px);
					await say(`${p.name} by its ${side} foot, ${c.times.toFixed(2)} times as large`, p, s, { left: x, right: x + w }, (side === "left") === reached ? { left: still, right: loose } : { left: loose, right: still }, reached);
				};
				h = await pick(n, p, hand);
				await foot("right", (goal - h.nw.x) / (h.far.x - h.nw.x));
				h = await pick(n, p, hand);
				await foot("left", (h.far.x - Math.max(8, Math.min(at.zero + edge.left * at.px, at.pane) - 60)) / (h.far.x - h.nw.x));
			}
		}); } finally { console.log(`RIGHT ${rows.join("\nRIGHT   ")}`); }
		expect(wrong, "sides that did not land where they should").toEqual([]);
		if (!v.mount.canvas) expect(rows.filter((r) => r.includes("(the edge)")).length, "premise: every pick reached the edge").toBeGreaterThanOrEqual(PICKS.length * 2);
	});
});

const put = (n: Note, s: Seen, id: string, colour: string, x: number, width: number, y = 200, height = 40): Promise<void> => n.call("putPicture", id, colour, { x: s.zero + x * s.px, y }, width * s.px, height);
const place = (n: Note, s: Seen, p: Choice, from: number, to: number): Promise<void> => p.pictures.length ? put(n, s, PIC, "#ff0000", from, to - from) : n.call("putInk", INK, "#ff00ff", { x: s.zero + from * s.px, y: 205 }, { x: s.zero + to * s.px, y: 235 });
const across = (h: Holds, by: number): Pt[] => line({ x: h.middle.x, y: h.middle.y }, { x: h.middle.x + by, y: h.middle.y }, 10);
const ALONE = PICKS[0]!, WITH_INK = PICKS[2]!, INK_ALONE = PICKS[3]!, EITHER = [ALONE, INK_ALONE];

describe("an ordinary note", () => {
	it.each(EITHER.flatMap((p) => [1, 0.5].map((k) => [p.name, k, p] as const)))("%s from a wide window in a narrower one, at %s times the size: no further out, not moved in by itself, and it may come back", async (_name, k, p) => {
		await onNote(regular(true), async (n, first) => {
			await place(n, first, p, 694, 796);
			const slim = await n.call<Seen>("paneWidth", 800), edge = edges(slim).right, wide = sideways(slim), stood = sides(slim, p);
			expect([edge < 760, stood.left < 700, stood.right > 790, wide > 0], `premise: it stands past the narrower pane's edge at ${edge}`).toEqual([true, true, true, true]);
			const v = k === 1 ? {} : { zoom: k }, at = await go(n, v), x = async (): Promise<number> => sides(await n.seen(), p).left;
			const move = async (...by: number[]): Promise<void> => {
				const h = await pick(n, p), a = { x: h.nw.x + 20 * at.px, y: h.middle.y }, stops = [0, ...by].map((d) => ({ x: a.x + d * at.px, y: a.y }));
				await n.drag("pen", stops.slice(1).flatMap((to, i) => line(stops[i]!, to, 10)));
			};
			await move(60);
			expect(await x(), "no further out by its box").toBeCloseTo(stood.left, 1);
			await move(-40, 60);
			expect(await x(), "in one pull to the left and back to where it stood").toBeCloseTo(stood.left, 1);
			const h = await pick(n, p);
			await n.drag("pen", (k === 1 ? corner(h.far, h.foot, 1.5) : corner(h.nw, h.se, 1.5)).path);
			const grown = sides(await n.seen(), p);
			expect(grown.right - grown.left, "it grew").toBeGreaterThan(145);
			expect(grown.right, "and no further out by its corner").toBeCloseTo(stood.right, 1);
			expect(sideways(k === 1 ? await n.seen() : await n.call<Seen>("zoomTo", 1)), "the note goes no further sideways than before").toBeLessThanOrEqual(wide);
			expect(await n.call("undo")).toBe(true);
			await go(n, v);
			await move(-20);
			const part = await x();
			expect(Math.abs(part - (stood.left - 20)), "part of the way back, not moved the rest").toBeLessThan(near(at));
			await move(60);
			expect(await x(), "a second pull starts from where it lies then").toBeCloseTo(part, 1);
			await move(-150);
			expect(await x(), "and all the way").toBeLessThan(540);
			await move(300);
			const right = sides(await n.seen(), p).right;
			expect(Math.abs(right - edge), `back in, it stops at the narrower pane's edge ${edge}: ${right}`).toBeLessThanOrEqual(near(at));
		});
	});

	it.each(EITHER.map((p) => [p.name, p] as const))("%s wider than the page: as far left as the limit, no further right than it stood at the grab, and a corner makes the note no wider", async (_name, p) => {
		await onNote(regular(true), async (n, first) => {
			await place(n, first, p, 0, 1000);
			const s0 = await n.seen(), wide = sideways(s0), stood = sides(s0, p), edge = edges(first), x = async (): Promise<number> => sides(await n.seen(), p).left;
			expect(wide, "premise: the note goes sideways with it").toBeGreaterThan(100);
			const h = await pick(n, p), from = { x: first.zero + 500, y: h.middle.y };
			const left = { x: from.x - 300, y: from.y }, right = { x: from.x + 100, y: from.y }, steps = (await n.seen()).undo;
			await n.drag("pen", line(from, right, 10));
			expect(await x(), "no further right than it stood").toBeCloseTo(stood.left, 1);
			await n.drag("pen", [...line(from, left, 10), ...line(left, right, 10)]);
			expect(await x(), "in one pull to the left and back to where it stood").toBeCloseTo(stood.left, 1);
			expect((await n.seen()).undo, "neither is a step to undo").toBe(steps);
			await n.drag("pen", line(from, left, 10));
			const lies = await x();
			expect(Math.abs(lies - edge.left), "the left limit counts").toBeLessThan(1);
			await n.drag("pen", line(from, right, 10));
			expect(await x(), "a second pull starts from where it lies then").toBeCloseTo(lies, 1);
			expect(sideways(await n.seen()), "the note goes no further sideways than before").toBeLessThanOrEqual(wide);
			expect(await n.call("undo")).toBe(true);
			expect(await x(), "Undo brings it back").toBeCloseTo(stood.left, 1);
			const g = await pick(n, p), c = corner(g.far, g.foot, 1.5);
			await n.drag("pen", c.path);
			const s = await n.seen(), grown = sides(s, p);
			console.log(`RIGHT ${p.name} wider than the page: ${stood.left.toFixed(2)} to ${stood.right.toFixed(2)}, dragged left ${lies.toFixed(2)}, by a corner ${grown.left.toFixed(2)} to ${grown.right.toFixed(2)}, sideways ${wide} and ${sideways(s)}`);
			expect(grown.right - grown.left, "it grew").toBeGreaterThan(1050);
			expect(grown.right, "its right side goes no further out").toBeLessThanOrEqual(stood.right + 0.05);
			expect(sideways(s)).toBeLessThanOrEqual(wide);
		});
	});

	it.each(EITHER.map((p) => [p.name, p] as const))("%s at the very edge moves up and down freely while the hand goes further right", async (_name, p) => {
		await onNote(regular(true), async (n, first) => {
			await place(n, first, p, 650, 750);
			await n.drag("pen", across(await pick(n, p), 200));
			const there = await n.seen(), box = (s: Seen): Box => (p.pictures.length ? s.images[PIC]! : s.strokes[INK]!);
			expect(Math.abs(sides(there, p).right - edges(first).right), "premise: it stands at the edge").toBeLessThan(near(there));
			const h = await pick(n, p);
			const s = await pull(n, "pen", line(h.middle, { x: h.middle.x + 50, y: h.middle.y + 130 }, 10), p.colours, 1);
			expect(box(s).x, "no further right").toBeCloseTo(box(there).x, 1);
			expect(Math.abs(box(s).y - box(there).y - 130), "as far down as the hand").toBeLessThan(1.1);
			const u = await pull(n, "pen", line({ x: h.middle.x, y: h.middle.y + 130 }, { x: h.middle.x + 50, y: h.middle.y + 30 }, 10), p.colours, 1);
			expect([Math.abs(box(u).x - box(there).x) < 0.1, Math.abs(box(u).y - box(there).y - 30) < 1.6], "and up again").toEqual([true, true]);
		});
	});

	it("a picture and ink attached to a line stop there too, keep their tie and follow their words", async () => {
		await onNote(regular(true), async (n, first) => {
			await put(n, first, PIC, "#ff0000", 500, 100, 300);
			await n.call("putInk", INK, "#ff00ff", { x: first.zero + 510, y: 350 }, { x: first.zero + 580, y: 362 });
			await n.call("pick", [INK], [PIC]);
			await n.call("attach");
			await n.call("settle", 10);
			const tied = (await n.seen()).ties, h = await pick(n, WITH_INK), edge = edges(first).right;
			expect(tied, "premise: they are attached").toBeGreaterThan(0);
			await n.drag("pen", across(h, 500));
			const s = await n.seen(), a = await n.call<{ from: Pt }>("inkBox", INK);
			expect(Math.abs(sides(s, WITH_INK).right - edge), `their right side at ${sides(s, WITH_INK).right}, the edge at ${edge}`).toBeLessThanOrEqual(near(s));
			expect([s.ties, sideways(s)], "still attached, no sideways scroll").toEqual([tied, 0]);
			const top = async (): Promise<number> => (await n.call<Array<{ rect: { top: number } }>>("frames"))[0]!.rect.top, was = await top();
			await n.call("type", 0, "one more line\nand one more\n");
			await n.call("still");
			const t = await n.seen(), b = await n.call<{ from: Pt }>("inkBox", INK);
			expect([t.ties, sideways(t)]).toEqual([tied, 0]);
			expect(b.from.y - a.from.y, "two lines typed above move the ink down with its words").toBeGreaterThan(30);
			expect(Math.abs((await top()) - was - (b.from.y - a.from.y)), "and the picture by as much").toBeLessThanOrEqual(1);
		});
	});

	it.each(EITHER.flatMap((p) => [1, 0.5].map((k) => [p.name, k, p] as const)))("%s with old ink further right than the page, at %s times the size: the edge is the same and the note goes no further sideways", async (_name, k, p) => {
		await onNote(regular(true, { far: true }), async (n, first) => {
			const wide = sideways(first), edge = edges(first).right;
			expect(wide, "premise: the note goes sideways to its old ink").toBeGreaterThan(400);
			await place(n, first, p, 600, 700);
			await go(n, k === 1 ? {} : { zoom: k });
			if (k === 1) {
				await n.page.mouse.move(first.pane + 200, 400);
				await n.page.mouse.wheel(200, 0);
				await n.call("still");
				expect((await n.seen()).scroll.left, "premise: the page is moved to the left").toBeGreaterThan(100);
			}
			const h = await pick(n, p), at = await n.seen();
			const s = await pull(n, "pen", across(h, 400 * at.px), p.colours, 1), right = sides(s, p).right;
			expect(Math.abs(right - edge), `landed at ${right}, the edge at ${edge}`).toBeLessThanOrEqual(near(at));
			expect(sideways(k === 1 ? s : await n.call<Seen>("zoomTo", 1))).toBe(wide);
		});
	});

	it("a picture and ink further out than the edge, made smaller together: the picture does not follow the ink out", async () => {
		await onNote(regular(true), async (n, first) => {
			const edge = edges(first).right;
			await put(n, first, PIC, "#ff0000", 500, 200);
			await n.call("putInk", INK, "#ff00ff", { x: first.zero + 1000, y: 300 }, { x: first.zero + 1090, y: 340 });
			const wide = sideways(await n.seen()), h = await pick(n, WITH_INK);
			expect(h.box.x + h.box.width, "premise: the ink stands past the edge").toBeGreaterThan(edge + 200);
			const s = await pull(n, "pen", corner(h.far, h.foot, 0.2).path, [RED], 2.5), b = s.images[PIC]!;
			console.log(`RIGHT smaller together: the picture ${b.x.toFixed(2)} to ${(b.x + b.width).toFixed(2)}, edge ${edge}, sideways ${wide} and ${sideways(s)}`);
			expect(b.width, "they got smaller").toBeLessThan(180);
			expect(b.x + b.width).toBeLessThanOrEqual(edge + 0.005);
			expect(sideways(s)).toBeLessThanOrEqual(wide);
		});
	});

	const FRONT = `${"x".repeat(24)} `;
	async function besideWords(n: Note, first: Seen, y: number, change: "typed" | "read"): Promise<{ saved: number; shown: number }> {
		const row = await n.call<{ from: number; middle: number; end: number }>("row", y);
		await put(n, first, PIC, "#ff0000", row.end + (change === "typed" ? -60 : 120) - first.zero, 100, row.middle - 7, 14);
		await n.call("pick", [], [PIC]);
		await n.call("attach");
		await n.call("settle", 10);
		expect((await n.seen()).ties, "premise: the picture is attached").toBe(1);
		if (change === "typed") await n.call("edit", row.from, 0, FRONT);
		else await n.call("tieFrom", 180);
		await n.call("still");
		const h = await pick(n, ALONE), saved = (await n.seen()).images[PIC]!.x;
		console.log(`RIGHT beside its saved place, ${change}: saved at ${saved.toFixed(2)}, shown at ${h.box.x.toFixed(2)}`);
		return { saved, shown: h.box.x };
	}

	it("a picture attached to words that moved to the left since it was saved is judged where it is shown: a corner makes it as large as asked", async () => {
		await onNote(regular(true), async (n, first) => {
			const { saved, shown } = await besideWords(n, first, 330, "read"), edge = edges(first);
			expect(saved - shown, "premise: it is shown left of its saved place").toBeGreaterThan(120);
			const h = await pick(n, ALONE), times = 3.4;
			expect([h.box.x + 100 - 100 * times > edge.left, h.box.x + 100 + (saved - shown) * times > edge.right], "premise: free where it is shown, past the edge where it is saved").toEqual([true, true]);
			const s = await pull(n, "pen", corner(h.far, h.foot, times).path, [RED], soft(times));
			expect(Math.abs(s.images[PIC]!.width - 100 * times), `asked for ${100 * times}, got ${s.images[PIC]!.width}`).toBeLessThan(13);
			expect(sideways(s)).toBe(0);
		});
	});

	it("a picture attached to words that moved to the right, made smaller with ink further out: it does not follow the ink out", async () => {
		await onNote(regular(true), async (n, first) => {
			const { saved, shown } = await besideWords(n, first, 330, "typed"), edge = edges(first).right;
			expect([shown - saved > 120, shown + 100 < edge], "premise: it is shown right of its saved place, inside the edge").toEqual([true, true]);
			await n.call("putInk", INK, "#ff00ff", { x: first.zero + 1000, y: 450 }, { x: first.zero + 1090, y: 480 });
			const wide = sideways(await n.seen()), h = await pick(n, WITH_INK), out = h.box.x + h.box.width, times = (out - edge - 60) / (out - shown - 100);
			expect(out - (out - saved - 100) * times, "premise: its saved place would stay inside").toBeLessThan(edge);
			const s = await pull(n, "pen", corner(h.far, h.foot, times).path, [RED], 2.5), now = (await pick(n, ALONE)).box;
			console.log(`RIGHT smaller together beside its words: asked ${times.toFixed(2)}, shown ${now.x.toFixed(2)} to ${(now.x + now.width).toFixed(2)}, edge ${edge}, sideways ${wide} and ${sideways(s)}`);
			expect(now.width, "it got smaller").toBeLessThan(98);
			expect(now.x + now.width, "inside the edge where it is shown").toBeLessThanOrEqual(edge + 0.005);
			expect(sideways(s)).toBeLessThanOrEqual(wide);
		});
	});

	it.each((["mouse", "pen", "finger"] as const).flatMap((hand) => [1, 0.5, 2].map((k) => [hand, k] as const)))("ink alone with a %s at %s times the size: its box, a corner and a turn stop at the edge, and the note does not go sideways at 100 percent", async (hand, k) => {
		const rows: string[] = [], wrong: string[] = [];
		await onNote(regular(true), async (n, first) => {
			const edge = edges(first).right, tall: Choice = { name: "tall ink", ink: [TALL], pictures: [], colours: [GREEN_INK] };
			const v = k === 1 ? {} : k === 2 ? { zoom: 2, wheel: 2000 } : { zoom: k }, at = await go(n, v), edgeAt = at.zero + edge * at.px, end = Math.min(at.paneRight, edgeAt) - 30;
			await n.call("putInk", INK, "#ff00ff", { x: end - 100, y: 200 }, { x: end - 10, y: 220 });
			await n.call("putInk", TALL, "#00cc00", { x: end - 10, y: 320 }, { x: end - 10, y: 600 });
			const past = Math.max(at.paneRight, edgeAt) + 60 - end;
			const say = async (what: string, p: Choice, asked: number, path: Pt[], off: number): Promise<void> => {
				const s = await pull(n, hand, path, p.colours, off), got = sides(s, p), wide = sideways(k === 1 ? s : await n.call<Seen>("zoomTo", 1));
				rows.push(`ink alone, ${hand} at ${k}, ${what}: ${got.left.toFixed(2)} to ${got.right.toFixed(2)}, edge ${edge.toFixed(2)}, sideways at 100 percent ${wide}`);
				expect(asked, "premise: asked past the edge").toBeGreaterThan(edge + 5);
				if (wide !== 0 || got.right > edge + 0.005 || Math.abs(got.right - edge) > near(at)) wrong.push(rows[rows.length - 1]!);
				expect(await n.call("undo")).toBe(true);
				await go(n, v);
			};
			let h = await pick(n, INK_ALONE, hand);
			await say("by its box", INK_ALONE, h.box.x + h.box.width + past / at.px, across(h, past), 1);
			h = await pick(n, INK_ALONE, hand);
			const c = corner(h.nw, h.se, 1 + past / (h.box.width * at.px));
			await say("by its corner", INK_ALONE, h.box.x + h.box.width * c.times, c.path, soft(c.times));
			h = await pick(n, tall, hand);
			const arm = h.middle.y - h.knob.y, arc = Array.from({ length: 13 }, (_, i) => ({ x: h.middle.x + arm * Math.sin((i * Math.PI) / 24), y: h.middle.y - arm * Math.cos((i * Math.PI) / 24) }));
			await say("by its turn knob", tall, h.box.x + h.box.width / 2 + h.box.height / 2, arc, 2.5);
		});
		console.log(`RIGHT ${rows.join("\nRIGHT   ")}`);
		expect(wrong, "pulls that did not stop at the edge").toEqual([]);
	});

	it("a box that holds a picture has no turn knob, so there is no turn to stop", async () => {
		await onNote(regular(true), async (n, first) => {
			await put(n, first, PIC, "#ff0000", 300, 120, 300, 80);
			await n.call("putInk", INK, "#ff00ff", { x: first.zero + 310, y: 400 }, { x: first.zero + 400, y: 420 });
			const knob = async (ink: string[], pictures: string[]): Promise<string | null> => { const h = await pick(n, { ink, pictures }); return n.call("contact", h.knob.x, h.knob.y); };
			expect([await knob([INK], []), await knob([], [PIC]), await knob([INK], [PIC])]).toEqual(["handle", null, null]);
		});
	});
});
