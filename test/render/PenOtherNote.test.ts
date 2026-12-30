import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import { linePoints, penMove, penPress, penRelease } from "./cdpPen";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

/* eslint-disable @typescript-eslint/no-explicit-any */
type At = { x: number; y: number };
type Kept = { id: string; points: [number, number][] };
type Ink = { live: Kept[]; disk: Kept[]; lines: string[] };

let browser: Browser, script = "";
beforeAll(async () => {
	const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url));
	const b = await build({ entryPoints: [here("./penOtherNotePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

interface Hand {
	do<T = void>(step: string, ...args: unknown[]): Promise<T>;
	ink(note: "a" | "b" | "c"): Promise<Ink>;
	down(at: At): Promise<void>;
	on(from: At, to: At, steps?: number): Promise<void>;
	up(): Promise<void>;
	draw(from: At, to: At): Promise<void>;
	ownWindow(): Promise<void>;
	errors: string[];
}

async function run(act: (hand: Hand) => Promise<void>, after?: (hand: Hand) => Promise<void>): Promise<{ was: Record<"a" | "b" | "c", Ink>; now: Record<"a" | "b" | "c", Ink>; order: string[]; errors: string[] }> {
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } }), errors: string[] = [];
	page.on("pageerror", (e) => { if (!e.message.includes("ResizeObserver loop")) errors.push(e.message.slice(0, 300)); });
	page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
	try {
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		let cdp: CDPSession = await page.context().newCDPSession(page);
		const step = <T>(name: string, ...args: unknown[]): Promise<T> => page.evaluate(([n, a]) => (window as any).other[n as string](...(a as unknown[])), [name, args] as const) as Promise<T>;
		let last: At = { x: 0, y: 0 }, drawnFrom: { note: At; screen: At } | null = null;
		const place = async (p: At): Promise<At> => {
			if (!drawnFrom) return step<At>("at", p.x, p.y);
			return { x: drawnFrom.screen.x + (p.x - drawnFrom.note.x) * px, y: drawnFrom.screen.y + (p.y - drawnFrom.note.y) * px };
		};
		const hand: Hand = {
			do: step, errors,
			ink: (note) => step<Ink>("ink", note),
			async down(at) { drawnFrom = null; last = await place(at); drawnFrom = { note: at, screen: last }; await penPress(cdp, last.x, last.y); },
			async on(from, to, steps = 6) { for (const p of linePoints(from, to, steps).slice(1)) { last = await place(p); await penMove(cdp, last.x, last.y); } },
			async up() { await penRelease(cdp, last.x, last.y); await step("rest"); },
			async draw(from, to) {
				const c = await step<At>("corner");
				for (const [i, p] of linePoints(from, to, 6).entries()) { last = { x: c.x + p.x, y: c.y + p.y }; await (i ? penMove : penPress)(cdp, last.x, last.y); }
			},
			async ownWindow() { const opened = page.waitForEvent("popup"); await step("into", "window"); cdp = await page.context().newCDPSession(await opened); },
		};
		expect(await step("mount"), "premise: the ink of the three notes, and note a mounted").toEqual({ a: 2, b: 1, c: 2, ready: true });
		const px = ((await step<At>("at", 100, 0)).x - (await step<At>("at", 0, 0)).x) / 100;
		const all = async (): Promise<Record<"a" | "b" | "c", Ink>> => ({ a: await hand.ink("a"), b: await hand.ink("b"), c: await hand.ink("c") });
		const was = await all();
		await act(hand);
		await step("settled");
		const now = await all(), order = await step<string[]>("order"), seen = [...errors];
		await after?.(hand);
		return { was, now, order, errors: seen };
	} finally { await page.close(); }
}

const FROM = { x: 300, y: 260 }, CUT = { x: 360, y: 260 }, END = { x: 420, y: 260 };
function added(was: Ink, now: Ink, what: string): Kept[] {
	expect(now.live.slice(0, was.live.length), `${what}: the ink from before`).toEqual(was.live);
	const more = now.live.slice(was.live.length);
	expect(now.disk.map((s) => s.id), `${what}: on the disk what stands in memory`).toEqual(now.live.map((s) => s.id));
	return more;
}
const ends = (s: Kept): [number, number] => [s.points[0]![0], s.points.at(-1)![0]];
function runs(list: Kept[], from: At, to: At): void {
	expect(list.length, "strokes").toBe(1);
	const [a, b] = ends(list[0]!);
	expect([Math.abs(a - from.x) < 3, Math.abs(b - to.x) < 3], `from ${a} to ${b}`).toEqual([true, true]);
}

function firstPartKept(r: Awaited<ReturnType<typeof run>>, twin: { stroke: Kept; line: string }): void {
	const more = added(r.was.a, r.now.a, "note a");
	expect(added(r.was.b, r.now.b, "note b"), "strokes that went into the note that opened").toEqual([]);
	expect(added(r.was.c, r.now.c, "note c"), "strokes that went into the third note").toEqual([]);
	expect(more.length, "strokes the note under the pen got").toBe(1);
	expect([ends(more[0]!), r.now.a.lines.at(-1)], "from where the pen landed to where the switch met it, on its line").toEqual([ends(twin.stroke), twin.line]);
	expect(r.errors, "console errors").toEqual([]);
}

describe("the pen is down while the pane opens another note", () => {
	let twin: { stroke: Kept; line: string };
	beforeAll(async () => {
		const r = await run(async (h) => { await h.down(FROM); await h.on(FROM, CUT); await h.up(); });
		const more = added(r.was.a, r.now.a, "note a");
		runs(more, FROM, CUT);
		twin = { stroke: more[0]!, line: r.now.a.lines.at(-1)! };
	}, 120_000);

	it("the order of a switch: the old note's unload while it is still named, then the new name, then the new text", async () => {
		const r = await run(async (h) => { await h.do("begin", "b", false); await h.do("land"); });
		expect(r.order).toEqual(["unload a.md named a.md", "named b.md", "text b.md"]);
	}, 60_000);

	it("lifted after the new name and before the new text: the first part is the old note's", async () => {
		firstPartKept(await run(async (h) => {
			await h.down(FROM); await h.on(FROM, CUT);
			await h.do("begin", "b", false);
			await h.on(CUT, END); await h.up();
			await h.do("land");
		}), twin);
	}, 60_000);

	it("the new text comes under the pen: the first part is the old note's, the rest is nowhere, and the next stroke is the new note's", async () => {
		let next: Kept[] = [], before: Ink;
		firstPartKept(await run(async (h) => {
			await h.down(FROM); await h.on(FROM, CUT);
			await h.do("begin", "b", false);
			await h.do("land");
			await h.on(CUT, END); await h.up();
		}, async (h) => {
			before = await h.ink("b");
			await h.down(FROM); await h.on(FROM, CUT); await h.up();
			next = added(before, await h.ink("b"), "note b after a stroke of its own");
			expect((await h.ink("a")).live.length, "note a after a stroke in note b").toBe(3);
		}), twin);
		runs(next, FROM, CUT);
	}, 60_000);

	it("the overlay takes the switch by itself before the new text: the first part is the old note's", async () => {
		firstPartKept(await run(async (h) => {
			await h.down(FROM); await h.on(FROM, CUT);
			await h.do("begin", "b", false);
			await h.do("nudge");
			await h.on(CUT, END); await h.up();
			await h.do("land");
		}), twin);
	}, 60_000);

	it("the tab closes under the pen: what was drawn is the note's, and its room and view are kept as after a lift", async () => {
		const rooms: string[] = [];
		await run(async (h) => { await h.down(FROM); await h.on(FROM, CUT); await h.up(); await h.do("close"); rooms.push(await h.do<string>("room", "a")); });
		firstPartKept(await run(async (h) => { await h.down(FROM); await h.on(FROM, CUT); await h.do("close"); rooms.push(await h.do<string>("room", "a")); }), twin);
		expect(rooms[1]).toBe(rooms[0]);
	}, 60_000);

	type Last = { line: number; top: number; long: number; from: [number, number]; to: [number, number]; ref: number; zoom: number };
	const DOWN = { x: 300, y: 260 }, LIFT = { x: 360, y: 260 };
	const sizeUnderPen = async (h: Hand): Promise<void> => {
		await h.do("early");
		await h.draw(DOWN, LIFT);
		expect(await h.do("read"), "premise: the size is held for the pen").toEqual({ held: "d.md", stored: 20, ref: 16, editor: "16px" });
	};
	const OFF_PAGE = { held: "d.md", stored: 20, ref: 16, zoom: 1, onPage: false, retiring: false, factor: 1.25, zoomAfter: expect.any(Number) as number };
	const wherePenDrew = (s: Last): boolean => Math.abs(s.from[1] - DOWN.y) < 1 && Math.abs(s.to[1] - LIFT.y) < 1 && Math.abs(s.from[0] - DOWN.x) < 3 && Math.abs(s.to[0] - LIFT.x) < 3;

	it("the note's letter size comes in under the pen and the tab closes: the stroke hangs on the line a lift gives it, and stands where it was drawn when the note opens again", async () => {
		const got: Last[] = [], told: unknown[] = [];
		for (const cut of [false, true]) {
			const r = await run(async (h) => {
				await sizeUnderPen(h);
				if (!cut) await h.up();
				await h.do("close");
				if (cut) await h.up();
				told.push(await h.do("letGo"));
				await h.do("tab", "d");
				got.push(await h.do<Last>("last"));
			});
			expect(r.errors, "console errors").toEqual([]);
		}
		const [lifted, closed] = got as [Last, Last];
		console.info(`LETTER SIZE, TAB CLOSED: let go ${JSON.stringify(told[1])}; lifted ${JSON.stringify(lifted)}; closed under the pen ${JSON.stringify(closed)}; ${closed.from[1] - lifted.from[1]} px lower than after a lift`);
		expect(told[1], "premise: the size was let go in a pane off the page that was not unmounted yet").toEqual([OFF_PAGE]);
		expect(wherePenDrew(lifted), "premise: after a lift it stands where the pen drew it").toBe(true);
		expect(closed).toEqual(lifted);
	}, 60_000);

	for (const place of ["split", "window"] as const) it(`the note's letter size comes in under the pen, which lifts while the pane is carried to a ${place === "split" ? "split" : "window of its own"}: the pane has that size, and the next stroke is in it`, async () => {
		let told: unknown, next!: Last, again!: Last;
		const r = await run(async (h) => {
			await sizeUnderPen(h);
			await h.do("out");
			await h.up();
			told = await h.do("letGo");
			await (place === "window" ? h.ownWindow() : h.do("into", place));
			await h.draw(DOWN, LIFT); await h.up();
			next = await h.do<Last>("last");
			await h.do("close"); await h.do("tab", "d");
			again = await h.do<Last>("last");
		});
		console.info(`LETTER SIZE, ${place.toUpperCase()}: let go ${JSON.stringify(told)}; next stroke ${JSON.stringify(next)}; opened again ${JSON.stringify(again)}`);
		expect(told, "premise: the size was let go in a pane off the page").toEqual([OFF_PAGE]);
		expect([next.ref, next.zoom], "the pane has the note's size").toEqual([20, 0.8]);
		expect(Math.abs(next.long - 60 / 0.8) < 3, `60 px on the screen are 75 in the note, here ${next.long}`).toBe(true);
		expect(wherePenDrew(again), "opened again it stands where the pen drew it").toBe(true);
		expect(r.errors, "console errors").toEqual([]);
	}, 60_000);

	it("the pen lands while an earlier save of the old note still holds the switch: what was drawn until the new name is the old note's", async () => {
		firstPartKept(await run(async (h) => {
			await h.do("begin", "b", true);
			await h.down(FROM); await h.on(FROM, CUT);
			await h.do("saved");
			await h.on(CUT, END); await h.up();
			await h.do("land");
		}), twin);
	}, 60_000);

	const untouched = (r: Awaited<ReturnType<typeof run>>): void => {
		expect(r.now.c, "the copy that opened").toEqual(r.was.c);
		expect(r.now.a, "the note under the pen").toEqual(r.was.a);
		expect(r.errors, "console errors").toEqual([]);
	};

	for (const lift of ["before", "after"]) it(`an eraser held through the switch to a copy of the note, lifted ${lift} the new text: neither note loses a stroke`, async () => {
		untouched(await run(async (h) => {
			await h.do("tool", "eraser");
			await h.down({ x: 130, y: 250 }); await h.on({ x: 130, y: 250 }, { x: 130, y: 270 }, 3);
			await h.do("begin", "c", false);
			await h.on({ x: 130, y: 270 }, { x: 130, y: 370 }, 20);
			if (lift === "before") await h.up();
			await h.do("land");
			if (lift === "after") { await h.on({ x: 130, y: 370 }, { x: 130, y: 280 }, 20); await h.up(); }
		}));
	}, 60_000);

	it("an eraser that lands while an earlier save holds the switch: the copy that opens loses nothing", async () => {
		untouched(await run(async (h) => {
			await h.do("tool", "eraser");
			await h.do("begin", "c", true);
			await h.down({ x: 130, y: 250 }); await h.on({ x: 130, y: 250 }, { x: 130, y: 270 }, 3);
			await h.do("saved");
			await h.on({ x: 130, y: 270 }, { x: 130, y: 370 }, 20); await h.up();
			await h.do("land");
		}));
	}, 60_000);

	it("an eraser that took a stroke before the switch: the stroke is back in its note, and the copy has its own", async () => {
		untouched(await run(async (h) => {
			await h.do("tool", "eraser");
			await h.down({ x: 130, y: 280 }); await h.on({ x: 130, y: 280 }, { x: 130, y: 310 }, 6);
			expect((await h.ink("a")).live.length, "premise: the eraser took one stroke").toBe(1);
			await h.do("begin", "c", false);
			await h.on({ x: 130, y: 310 }, { x: 130, y: 370 }, 12); await h.up();
			await h.do("land");
		}));
	}, 60_000);

	for (const lands of ["before", "after"]) it(`a lasso drag that lands ${lands} the new name of a copy: no stroke moves in either note`, async () => {
		untouched(await run(async (h) => {
			await h.do("tool", "lasso");
			if (lands === "after") await h.do("begin", "c", false);
			await h.down({ x: 150, y: 320 }); await h.on({ x: 150, y: 320 }, { x: 180, y: 350 }, 5);
			if (lands === "before") await h.do("begin", "c", false);
			await h.on({ x: 180, y: 350 }, { x: 260, y: 420 }, 8); await h.up();
			await h.do("land");
		}));
	}, 60_000);

	for (const lands of ["before", "after"]) it(`an insert space that lands ${lands} the new name: no text and no ink moves in either note`, async () => {
		let old = "", text = "";
		untouched(await run(async (h) => {
			await h.do("tool", "space");
			old = await h.do<string>("doc");
			if (lands === "after") await h.do("begin", "c", false);
			await h.down({ x: 200, y: 250 }); await h.on({ x: 200, y: 250 }, { x: 200, y: 330 }, 8);
			if (lands === "before") await h.do("begin", "c", false);
			await h.on({ x: 200, y: 330 }, { x: 200, y: 400 }, 8); await h.up();
			text = await h.do<string>("doc");
			await h.do("land");
		}));
		expect(text, "the old text while the pane names the next note").toBe(old);
	}, 60_000);

	it("a scribble cut by the switch, scribble to erase on: it takes nothing in the note that opens", async () => {
		const r = await run(async (h) => {
			await h.do("tool", "scribble");
			await h.down({ x: 320, y: 194 });
			for (let leg = 0; leg < 8; leg++) await h.on({ x: leg % 2 ? 478 : 320, y: 194 + leg * 1.5 }, { x: leg % 2 ? 320 : 478, y: 195.5 + leg * 1.5 }, 20);
			await h.do("begin", "b", false);
			await h.do("land");
			await h.up();
		});
		expect(added(r.was.b, r.now.b, "note b"), "strokes the note that opened got").toEqual([]);
		expect(added(r.was.a, r.now.a, "note a").length, "the scribble, over empty page in its own note, is one stroke there").toBe(1);
		expect(r.errors, "console errors").toEqual([]);
	}, 60_000);

	it("a rename under the pen is no switch: the whole stroke is the note's, under its new name", async () => {
		const r = await run(async (h) => {
			await h.down(FROM); await h.on(FROM, CUT);
			await h.do("rename");
			await h.on(CUT, END); await h.up();
		});
		runs(added(r.was.a, r.now.a, "note a"), FROM, END);
		expect(r.errors, "console errors").toEqual([]);
	}, 60_000);

	it("an ordinary stroke: one stroke, one Undo, and what its pen-down costs", async () => {
		const r = await run(async (h) => { await h.down(FROM); await h.on(FROM, END); await h.up(); }, async (h) => {
			expect(await h.do<boolean>("undo"), "one undo").toBe(true);
			await h.do("rest");
			expect((await h.ink("a")).live.length, "after one undo").toBe(2);
			await h.do("watch");
			for (let i = 0; i < 30; i++) { const y = 380 + (i % 6) * 12, x = 300 + Math.floor(i / 6) * 60; await h.down({ x, y }); await h.on({ x, y }, { x: x + 40, y }, 4); await h.up(); }
			expect((await h.ink("a")).live.length, "thirty strokes").toBe(32);
			const { ms, reads } = await h.do<{ ms: number[]; reads: number[] }>("watched"), mid = (l: number[]): number => [...l].sort((a, b) => a - b)[l.length >> 1]!;
			console.info(`PEN DOWN of ${ms.length}: ms median ${mid(ms).toFixed(2)}, most ${Math.max(...ms).toFixed(2)}; layout reads median ${mid(reads)}, most ${Math.max(...reads)}`);
		});
		runs(added(r.was.a, r.now.a, "note a"), FROM, END);
	}, 120_000);
});
