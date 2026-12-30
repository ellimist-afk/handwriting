import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FAR, GREEN, INK, MAGENTA, PANE, PIC, RED, TALL, closeBrowser, line, onNote, openBrowser, type Box, type Hand, type Holds, type Mount, type Note, type Pt, type Seen, type VaultFile } from "./leftOfTextRig";
import { decodePng } from "./pngInk";

beforeAll(openBrowser, 120_000);
afterAll(closeBrowser);

const WIDE = 1000, NARROW = 360, MARGIN = 150;
const WIDEST = "b2b2b2b2-0000-4000-8000-00000000000b";
const SLACK = 20;

interface View { name: string; mount: Mount; zoom?: number; wheel?: number; limit: "paper" | "text" | "padding" }
const regular = (zoomOn: boolean, more: Partial<Mount> = {}): Mount => ({ canvas: false, zoomOn, paneW: WIDE, ...more });
const infinite = (zoomOn: boolean, more: Partial<Mount> = {}): Mount => ({ canvas: true, zoomOn, paneW: WIDE, far: true, ...more });
const VIEWS: View[] = [
	{ name: "an ordinary note, no zoom in the options, 100 percent", mount: regular(false), limit: "paper" },
	{ name: "an ordinary note at 100 percent", mount: regular(true), limit: "paper" },
	{ name: "an ordinary note at 50 percent", mount: regular(true), zoom: 0.5, limit: "paper" },
	{ name: "an ordinary note at 200 percent", mount: regular(true), zoom: 2, limit: "paper" },
	{ name: "an ordinary note at 200 percent, the page moved to the right", mount: regular(true), zoom: 2, wheel: -2000, limit: "paper" },
	{ name: "an ordinary note at 200 percent, the page moved to the left", mount: regular(true), zoom: 2, wheel: 400, limit: "paper" },
	{ name: "Infinite canvas at 100 percent", mount: infinite(true), limit: "paper" },
	{ name: "Infinite canvas at 100 percent, the page moved to the left", mount: infinite(false), wheel: 90, limit: "paper" },
	{ name: "Infinite canvas at 50 percent", mount: infinite(true), zoom: 0.5, limit: "paper" },
	{ name: "Infinite canvas at 200 percent", mount: infinite(false), zoom: 2, limit: "paper" },
	{ name: "Infinite canvas at 200 percent, the page moved to the right", mount: infinite(true), zoom: 2, wheel: -2000, limit: "paper" },
	{ name: "Infinite canvas at 200 percent, the page moved to the left", mount: infinite(true), zoom: 2, wheel: 400, limit: "paper" },
	{ name: "an ordinary note in a narrow pane", mount: regular(true, { paneW: NARROW }), limit: "text" },
	{ name: "Infinite canvas in a narrow pane", mount: infinite(true, { paneW: NARROW }), limit: "text" },
	{ name: "an ordinary note in a narrow pane with 24 px of paper beside the text", mount: regular(true, { paneW: NARROW, pad: 24 }), limit: "padding" },
	{ name: "the same narrow note at 50 percent", mount: regular(true, { paneW: NARROW, pad: 24 }), zoom: 0.5, limit: "padding" },
	{ name: "Infinite canvas in that narrow pane at 50 percent", mount: infinite(true, { paneW: NARROW, pad: 24 }), zoom: 0.5, limit: "padding" },
	{ name: "an ordinary note with line numbers at 50 percent", mount: regular(true, { numbers: true }), zoom: 0.5, limit: "paper" },
	{ name: "Infinite canvas with line numbers at 50 percent", mount: infinite(true, { numbers: true }), zoom: 0.5, limit: "paper" },
];

const PICKS: Array<{ name: string; ink: string[]; pictures: string[] }> = [
	{ name: "a picture", ink: [], pictures: [PIC] },
	{ name: "ink", ink: [INK], pictures: [] },
	{ name: "a picture and ink", ink: [INK], pictures: [PIC] },
];

const boxes = (s: Seen, p: { ink: string[]; pictures: string[] }): Box[] => [...p.ink.map((i) => s.strokes[i]!), ...p.pictures.map((i) => s.images[i]!)];
const leftOf = (s: Seen, p: { ink: string[]; pictures: string[] }): number => Math.min(...boxes(s, p).map((b) => b.x));
const rightOf = (s: Seen, p: { ink: string[]; pictures: string[] }): number => Math.max(...boxes(s, p).map((b) => b.x + b.width));
const near = (s: Seen): number => 1 / s.px + 0.05;

async function reach(n: Note, v: View, first: Seen): Promise<{ limit: number; at: Seen }> {
	const limit = Math.min(0, first.edge);
	if (v.limit === "paper") expect(Math.abs(limit + MARGIN), `premise: about ${MARGIN} px of paper left of the text, got ${limit}`).toBeLessThan(SLACK);
	if (v.limit === "padding") expect(limit, "premise: the note's own padding stands left of the text").toBeCloseTo(-24, 0);
	if (v.limit === "text") expect(limit, "premise: no paper left of the text").toBeGreaterThan(-3);
	let at = first;
	if (v.zoom) at = await n.call<Seen>("zoomTo", v.zoom);
	if (v.wheel) {
		const was = at.zero;
		await n.page.mouse.move(at.pane + 200, 300);
		await n.page.mouse.wheel(v.wheel, 0);
		await n.call("still");
		at = await n.seen();
		expect(Math.sign(was - at.zero), "premise: the wheel moved the page sideways").toBe(Math.sign(v.wheel));
	}
	expect(at.k, "premise: the zoom asked for").toBeCloseTo(v.zoom ?? 1, 3);
	return { limit, at };
}

async function pick(n: Note, hand: Hand, p: { ink: string[]; pictures: string[] }): Promise<Holds> {
	await n.call("mouseInk", hand === "mouse" && p.pictures.length === 0);
	await n.call("pick", p.ink, p.pictures);
	await n.call("settle", 4);
	return (await n.call<Holds>("holds"))!;
}

async function pull(n: Note, hand: Hand, path: Pt[], p: { ink: string[]; pictures: string[] }, colours: Array<typeof RED>, soft: number, right?: number): Promise<number> {
	const before = await n.seen(), held: Array<number | null> = [];
	await n.drag(hand, path, async () => { for (const c of colours) held.push(await n.left(c, right)); });
	const after = await n.seen(), shown: Array<number | null> = [];
	for (const c of colours) shown.push(await n.left(c, right));
	shown.forEach((x, i) => expect(Math.abs((x ?? -9999) - (held[i] ?? -9999)), `the paint moved at the lift: ${held[i]} to ${x}`).toBeLessThanOrEqual(soft));
	expect(after.undo, "one step to undo").toBe(before.undo + 1);
	const wider = rightOf(after, p) > rightOf(before, p) + 0.5;
	const place = ({ zero, scroll: { left, top, width, client } }: Seen) => ({ text: zero, top, ...(right === undefined ? { left, client } : {}), ...(wider ? {} : { width }) });
	expect(place(after), "the pull adds no scroll room and scrolls nothing").toEqual(place(before));
	expect(await n.call("undo")).toBe(true);
	const back = await n.seen();
	expect([back.images, back.strokes], "one Undo puts it back").toEqual([before.images, before.strokes]);
	expect(await n.call("redo")).toBe(true);
	const again = await n.seen();
	expect([again.images, again.strokes], "one Redo gives it again").toEqual([after.images, after.strokes]);
	expect(await n.call("undo")).toBe(true);
	return leftOf(after, p);
}

describe.each(["mouse", "pen", "finger"] as const)("with a %s, beside the text", (hand) => {
	it.each(VIEWS.map((v) => [v.name, v] as const))("%s: the box, a corner and a turn stop at the left edge the pane shows at 100 percent", async (_name, v) => {
		const rows: string[] = [], wrong: string[] = [];
		await onNote(v.mount, async (n, first) => {
			const { limit, at } = await reach(n, v, first);
			const wide = v.mount.paneW === NARROW && v.zoom ? 100 : 200;
			const start = Math.max(at.zero, at.pane) + 40, limitAt = at.zero + limit * at.px, goal = Math.max(8, Math.min(limitAt, at.pane) - 60);
			await n.call("putPicture", PIC, "#ff0000", { x: start, y: 200 }, wide, 60);
			await n.call("putInk", INK, "#ff00ff", { x: start, y: 290 }, { x: start + wide, y: 320 });
			await n.call("putInk", TALL, "#00aa00", { x: Math.max(limitAt, at.pane) + 40, y: 420 }, { x: Math.max(limitAt, at.pane) + 40, y: 640 });
			const say = (what: string, got: number, want: number, slack: number, reached: boolean): void => {
				rows.push(`${what}: left ${got.toFixed(2)}, want ${want.toFixed(2)}${reached ? " (the limit)" : ""}`);
				if (got < Math.min(want, limit) - 0.02 || Math.abs(got - want) > slack) wrong.push(rows[rows.length - 1]!);
			};
			for (const p of PICKS) {
				const colours = [...(p.pictures.length ? [RED] : []), ...(p.ink.length ? [MAGENTA] : [])];
				let h = await pick(n, hand, p);
				const s = await n.seen(), grab = p.pictures.length ? { x: h.box.x, y: 230 } : h.middle, from = leftOf(s, p);
				if (p.pictures.length) grab.x = h.middle.x;
				const to = { x: Math.max(2, grab.x - (start - goal)), y: grab.y + 12 };
				const free = from + (to.x - grab.x) / at.px;
				say(`${p.name} by its box`, await pull(n, hand, line(grab, to, 12), p, colours, 1), Math.max(limit, free), near(s), free < limit);

				h = await pick(n, hand, p);
				const k = Math.min((h.far.x - goal) / (h.box.width * at.px), (h.far.x - 2) / (h.far.x - h.foot.x), (780 - h.far.y) / (h.foot.y - h.far.y));
				const end = { x: h.far.x + (h.foot.x - h.far.x) * k, y: h.far.y + (h.foot.y - h.far.y) * k };
				const pulled = h.box.x + h.box.width - h.box.width * k;
				say(`${p.name} by its corner, ${k.toFixed(2)} times as large`, await pull(n, hand, line(h.foot, end, 12), p, colours, 2.5), Math.max(limit, pulled), near(s) + (pulled < limit ? 0 : 12 / at.px), pulled < limit);
			}
			const tall = { ink: [TALL], pictures: [] }, h = await pick(n, hand, tall), s = await n.seen();
			const arm = h.middle.y - h.knob.y, turned = h.box.x + h.box.width / 2 - h.box.height / 2;
			const arc = Array.from({ length: 13 }, (_, i) => ({ x: h.middle.x - arm * Math.sin((i * Math.PI) / 24), y: h.middle.y - arm * Math.cos((i * Math.PI) / 24) }));
			if (arc[12]!.x < 2) arc.forEach((q) => { q.x = h.middle.x - ((h.middle.x - q.x) * (h.middle.x - 2)) / arm; });
			say("ink by its turn knob, a quarter turn", await pull(n, hand, arc, tall, [GREEN], 2.5), Math.max(limit, turned), near(s) + 3 / at.px, turned < limit);
			if (limitAt < at.pane - 25) {
				const out = { ink: [], pictures: [WIDEST] }, right = at.pane + 160;
				await n.call("putPicture", WIDEST, "#ff0000", { x: limitAt + 20, y: 120 }, right - limitAt - 20, 50);
				await pick(n, hand, out);
				say("a picture part way out by its box", await pull(n, hand, line({ x: right - 30, y: 145 }, { x: right - 120, y: 145 }, 12), out, [], 1), limit, near(await n.seen()), true);
			}
			const end = await n.seen();
			expect(end.strokes[FAR] !== undefined, "premise: the far ink stands where the view asks for it").toBe(v.mount.far === true);
			rows.unshift(`${hand}, ${v.name}: limit ${limit.toFixed(2)}, the pane's edge now ${at.edge.toFixed(2)}, zoom ${at.k}, scrolled ${at.scroll.left}, page ${at.page}, text ${at.zero.toFixed(1)}, pane ${PANE.left} to ${at.paneRight.toFixed(1)}`);
		});
		console.log(`LEFT ${rows.join("\nLEFT   ")}`);
		expect(wrong, "left sides that did not land where they should").toEqual([]);
		expect(rows.some((r) => r.endsWith("(the limit)")), "premise: at least one pull reached the limit").toBe(true);
	});
});

describe("right of the text, with a pen", () => {
	const text = 700, plain = VIEWS.filter((v) => !v.wheel && v.mount.paneW === WIDE && !v.mount.numbers);
	it.each(plain.map((v) => [v.name, v] as const))("%s: a picture and ink land where they are put", async (_name, v) => {
		await onNote(v.mount, async (n, first) => {
			let at = v.zoom ? await n.call<Seen>("zoomTo", v.zoom) : first;
			const over = at.zero + text * at.px - at.pane - 850;
			if (over > 0) {
				await n.page.mouse.move(at.pane + 200, 300);
				await n.page.mouse.wheel(over, 0);
				await n.call("still");
				at = await n.seen();
			}
			const right = at.zero + text * at.px, p = PICKS[2]!, u = Math.min(1, at.k);
			expect(right, "premise: the text's right edge is in the pane, with paper beside it").toBeLessThan(at.paneRight - 100);
			await n.call("putPicture", PIC, "#ff0000", { x: right - 120 * u, y: 200 }, 60 * u, 60);
			await n.call("putInk", INK, "#ff00ff", { x: right - 120 * u, y: 300 }, { x: right - 60 * u, y: 320 });
			await pick(n, "pen", p);
			const s = await n.seen(), want = leftOf(s, p) + (150 * u) / at.px;
			const landed = await pull(n, "pen", line({ x: right - 90 * u, y: 230 }, { x: right + 60 * u, y: 230 }, 12), p, [RED, MAGENTA], 1, right - 30 * at.px);
			expect(Math.abs(landed - want), `landed at ${landed}, put at ${want}`).toBeLessThanOrEqual(near(s));
			expect(landed, "it stands right of the text").toBeGreaterThan(text);
		});
	});
});

const KINDS: Array<[string, Mount]> = [["an ordinary note", regular(true)], ["Infinite canvas", infinite(true)]];
describe.each(KINDS)("a pane made narrower while the note is zoomed, on %s", (kind, mount) => {
	it.each([0.5, 2])("at %s times the size: the limit is the narrower pane's own at 100 percent", async (k) => {
		await onNote(mount, async (n, first) => {
			await n.call("zoomTo", k);
			const at = await n.call<Seen>("paneWidth", 800), p = { ink: [], pictures: [PIC] };
			const from = k < 1 ? Math.max(at.zero, at.pane) + 40 : at.zero - 30 * at.px, right = k < 1 ? from + 200 : Math.max(at.pane + 160, from + 60);
			await n.call("putPicture", PIC, "#ff0000", { x: from, y: 200 }, right - from, 60);
			await pick(n, "pen", p);
			await n.drag("pen", line({ x: right - 20, y: 230 }, { x: k < 1 ? 40 : right - 140, y: 230 }, 12));
			const landed = leftOf(await n.seen(), p), one = await n.call<Seen>("zoomTo", 1), edge = one.edge - one.scroll.left;
			console.log(`LEFT narrower ${kind} at ${k}: landed ${landed.toFixed(2)}, the pane's edge at 100 percent ${edge.toFixed(2)}, it was ${first.edge.toFixed(2)}, scrolled ${one.scroll.left}`);
			expect(edge, "premise: less paper than in the wide pane, and some").toBeGreaterThan(first.edge + 80);
			expect(edge).toBeLessThan(-20);
			expect(Math.abs(landed - edge), `landed at ${landed}, the edge at 100 percent is ${edge}`).toBeLessThanOrEqual(near(at));
		});
	});
});

async function beside(n: Note, s: Seen): Promise<void> {
	await n.call("putPicture", PIC, "#ff0000", { x: s.zero - 125, y: 200 }, 100, 60);
	await n.call("putInk", INK, "#ff00ff", { x: s.zero - 120, y: 300 }, { x: s.zero - 30, y: 320 });
}

describe.each(KINDS)("what stands left of the text on %s", (kind, mount) => {
	it("is picked by a loop, dragged back over the text, and out again", async () => {
		await onNote(mount, async (n, first) => {
			await beside(n, first);
			const z = first.zero, put = await n.seen();
			expect(put.images[PIC]!.x, "premise: the picture stands left of the text").toBeLessThan(-120);
			await n.call("tool", "lasso");
			await n.drag("pen", [{ x: z - 136, y: 185 }, { x: z - 12, y: 185 }, { x: z - 12, y: 335 }, { x: z - 136, y: 335 }, { x: z - 136, y: 185 }].flatMap((a, i, all) => (i ? line(all[i - 1]!, a, 6).slice(1) : [a])));
			expect((await n.seen()).picked.sort(), "a loop in the margin picks both").toEqual([PIC, INK].sort());
			await n.drag("pen", line({ x: z - 75, y: 230 }, { x: z + 125, y: 230 }));
			const over = await n.seen();
			expect([over.images[PIC]!.x - put.images[PIC]!.x, over.strokes[INK]!.x - put.strokes[INK]!.x].map((d) => Math.round(d)), "both came back over the text").toEqual([200, 200]);
			await n.drag("pen", line({ x: z + 125, y: 230 }, { x: z - 75, y: 230 }));
			const out = await n.seen();
			expect([out.images[PIC]!.x, out.strokes[INK]!.x].map((x) => Math.round(x)), "and went out again").toEqual([put.images[PIC]!.x, put.strokes[INK]!.x].map((x) => Math.round(x)));
		});
	});

	it("is picked by a plain click of the mouse, dragged back over the text by it, and out again", async () => {
		await onNote(mount, async (n, first) => {
			await beside(n, first);
			const z = first.zero, put = await n.seen();
			await n.page.mouse.click(z - 75, 230);
			await n.call("settle", 6);
			expect((await n.seen()).picked, "a click picks the picture").toEqual([PIC]);
			await n.drag("mouse", line({ x: z - 75, y: 230 }, { x: z + 125, y: 230 }));
			const over = await n.seen();
			expect(over.images[PIC]!.x - put.images[PIC]!.x, "it came back over the text").toBeCloseTo(200, 0);
			await n.drag("mouse", line({ x: z + 125, y: 230 }, { x: z - 75, y: 230 }));
			const out = await n.seen();
			expect(out.images[PIC]!.x, "and went out again").toBeCloseTo(put.images[PIC]!.x, 0);
			expect(out.strokes, "the ink beside it stood still").toEqual(put.strokes);
		});
	});

	it("stands at the lift where the pull showed it, to the fraction of a px", async () => {
		await onNote(mount, async (n, first) => {
			const left = async (): Promise<number> => (await n.call<Array<{ rect: { left: number } }>>("frames"))[0]!.rect.left;
			await n.call("putPicture", PIC, "#ff0000", { x: first.zero + 40, y: 200 }, 100, 60);
			for (const by of [90.3, 90.5, 90.7]) {
				await pick(n, "pen", PICKS[0]!);
				let held = NaN;
				await n.drag("pen", line({ x: first.zero + 90, y: 230 }, { x: first.zero + 90 - by, y: 230 }, 6), async () => { held = await left(); });
				const s = await n.seen(), after = await left();
				expect(Math.abs(s.images[PIC]!.x - (40 - by)), `a pull of ${by} px landed at ${s.images[PIC]!.x}`).toBeLessThan(0.52);
				expect(after - held, `shown at ${held}, landed at ${after}`).toBeCloseTo(0, 2);
				expect(await n.call("undo")).toBe(true);
			}
		});
	});

	it("already further out than the limit, it goes no further out and may come back", async () => {
		await onNote(mount, async (n, first) => {
			await n.call("putPicture", PIC, "#ff0000", { x: first.pane - 80, y: 200 }, 200, 60);
			await pick(n, "pen", PICKS[0]!);
			const put = (await n.seen()).images[PIC]!, y = 230;
			await n.drag("pen", line({ x: first.pane + 60, y }, { x: first.pane + 5, y }));
			expect((await n.seen()).images[PIC]!.x, "no further out").toBeCloseTo(put.x, 1);
			await n.drag("pen", line({ x: first.pane + 60, y }, { x: first.pane + 90, y }));
			expect((await n.seen()).images[PIC]!.x, "part of the way back").toBeCloseTo(put.x + 30, 0);
		});
	});

	it("is copied, pasted and made a picture of where it stands", async () => {
		await onNote(mount, async (n, first) => {
			await beside(n, first);
			await n.call("pick", [INK], []);
			await n.call("copyPaste");
			await n.call("settle", 10);
			const s = await n.seen(), copy = Object.entries(s.strokes).filter(([id]) => id !== INK && id !== FAR);
			expect(copy.length, "one copy").toBe(1);
			expect(copy[0]![1].x, "the copy stands left of the text too, beside its first").toBeLessThan(0);
			expect(Math.abs(copy[0]![1].x - s.strokes[INK]!.x)).toBeLessThan(60);
			expect(s.scroll, "a paste there scrolls nothing").toEqual(first.scroll);
			await n.call("pick", [], [PIC]);
			const shot = await n.call<{ ok: boolean; png: string; bounds: Box }>("snip");
			expect(shot.ok).toBe(true);
			const d = decodePng(Uint8Array.from(atob(shot.png), (c) => c.charCodeAt(0))), mid = (Math.floor(d.height / 2) * d.width + Math.floor(d.width / 2)) * d.channels;
			expect([d.px[mid], d.px[mid + 1], d.px[mid + 2]], "the picture's own colour is in it").toEqual([255, 0, 0]);
			expect(d.width / d.height, "and the whole of it").toBeCloseTo(100 / 60, 0);
		});
	});

	it("is in the saved file at the same place, and shows there when the note is opened again", async () => {
		let raw = "", vault: VaultFile[] = [], left: Array<number | null> = [], was: Seen | null = null;
		await onNote(mount, async (n, first) => {
			await n.call("putPicture", PIC, "#ff0000", { x: first.zero + 40, y: 200 }, 100, 60);
			await n.call("putInk", INK, "#ff00ff", { x: first.zero + 40, y: 300 }, { x: first.zero + 130, y: 320 });
			await pick(n, "pen", PICKS[2]!);
			await n.drag("pen", line({ x: first.zero + 90, y: 230 }, { x: 40, y: 230 }));
			await n.call("pick", [], []);
			was = await n.seen();
			left = [await n.left(RED), await n.left(MAGENTA)];
			const file = await n.call<{ raw: string; images: Box[] }>("saved");
			raw = file.raw;
			vault = await n.call<VaultFile[]>("vault");
			expect(file.images[0]!.x, "the file holds the picture left of the text").toBeLessThan(-120);
			expect(file.images[0]!.x).toBeCloseTo(was.images[PIC]!.x, 2);
		});
		await onNote({ ...mount, saved: raw, vault }, async (n, first) => {
			expect(first.images[PIC]).toEqual(was!.images[PIC]);
			expect(first.strokes[INK]!.x).toBeCloseTo(was!.strokes[INK]!.x, 2);
			expect(first.scroll, "no scroll room from it").toEqual(was!.scroll);
			await n.call("still");
			const now = [await n.left(RED), await n.left(MAGENTA)];
			now.forEach((x, i) => expect(Math.abs(x! - left[i]!), `painted at ${x}, was ${left[i]}`).toBeLessThanOrEqual(1));
		});
	});

	it("Fit shows the ink whole and a second Fit moves nothing", async () => {
		await onNote(mount, async (n, first) => {
			await n.call("putInk", INK, "#ff00ff", { x: first.zero - 120, y: 300 }, { x: first.zero - 30, y: 320 });
			await n.call("fit");
			await n.call("still");
			const one = await n.seen(), box = await n.call<{ from: Pt; to: Pt }>("inkBox", INK);
			await n.call("fit");
			await n.call("still");
			const two = await n.seen();
			console.log(`LEFT fit ${kind}: zoom ${one.k}, ink from ${box.from.x.toFixed(1)} in a pane from ${one.pane}, scrolled ${one.scroll.left}, second ${two.k} ${two.scroll.left}`);
			expect(box.from.x, "the ink's left side is in the pane").toBeGreaterThanOrEqual(one.pane - 1);
			expect(Math.abs(two.k - one.k), "the same zoom").toBeLessThan(0.002);
			expect([Math.abs(two.scroll.left - one.scroll.left) <= 1, Math.abs(two.scroll.top - one.scroll.top) <= 1, Math.abs(two.zero - one.zero) <= 1], "the same place").toEqual([true, true, true]);
		});
	});

	it("an attached group dragged there keeps its tie and follows its words", async () => {
		await onNote(mount, async (n, first) => {
			await n.call("putInk", INK, "#ff00ff", { x: first.zero + 30, y: 300 }, { x: first.zero + 120, y: 312 });
			await n.call("pick", [INK], []);
			await n.call("attach");
			await n.call("settle", 10);
			expect((await n.seen()).ties, "premise: the ink is attached").toBe(1);
			await n.call("pick", [INK], []);
			const h = (await n.call<Holds>("holds"))!;
			await n.drag("pen", line(h.middle, { x: 60, y: h.middle.y }));
			const s = await n.seen(), a = await n.call<{ from: Pt }>("inkBox", INK);
			expect(s.strokes[INK]!.x, "it went left of the text").toBeLessThan(-120);
			expect(s.ties, "still attached").toBe(1);
			await n.call("type", 0, "one more line\nand one more\n");
			await n.call("still");
			const t = await n.seen(), b = await n.call<{ from: Pt }>("inkBox", INK);
			expect(t.ties).toBe(1);
			expect(b.from.y - a.from.y, "two lines typed above push it down with its words").toBeGreaterThan(30);
			expect(Math.abs(b.from.x - a.from.x), "and it stays as far left").toBeLessThan(1);
		});
	});

	it("shows at the same place after the pane was made narrower and wide again", async () => {
		await onNote(mount, async (n, first) => {
			await n.drag("pen", line({ x: first.zero + 100, y: 500 }, { x: first.zero + 200, y: 520 }));
			await beside(n, first);
			await n.call("still");
			const was = await n.seen(), left = [await n.left(RED), await n.left(MAGENTA)];
			expect(Object.keys(was.strokes).length, "premise: the note has the pen's own stroke, which holds its width").toBe(Object.keys(first.strokes).length + 2);
			const narrow = await n.call<Seen>("paneWidth", NARROW);
			expect([narrow.images, narrow.strokes], "a narrower pane moves nothing in the note").toEqual([was.images, was.strokes]);
			const wide = await n.call<Seen>("paneWidth", WIDE);
			expect([wide.images, wide.strokes]).toEqual([was.images, was.strokes]);
			const now = [await n.left(RED), await n.left(MAGENTA)];
			console.log(`LEFT again ${kind}: the text at ${was.zero}, ${narrow.zero} and ${wide.zero}, painted at ${left.join(" and ")}, then ${now.join(" and ")}`);
			now.forEach((x, i) => expect(Math.abs(x! - wide.zero - (left[i]! - was.zero)), `painted at ${x} beside a text at ${wide.zero}, was ${left[i]} beside ${was.zero}`).toBeLessThanOrEqual(1));
		});
	});
});
