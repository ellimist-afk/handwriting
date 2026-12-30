import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Mount, Read } from "./regularNoteRoomPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PANE = 900, INK = 5000, ROOM = 0.75 * PANE;

let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./regularNoteRoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Pen = { added: number; bottom: number; first: number[]; places: number };
const call = <T = Read>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
async function note(m: Mount, run: (page: Page, start: Read) => Promise<void>): Promise<void> {
	const page = await browser.newPage({ viewport: { width: 960, height: 960 } }), errors: string[] = [];
	try {
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}" });
		await page.addScriptTag({ content: script });
		await run(page, await call(page, "mount", m));
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}
const reach = (r: Read) => (r.pane[1] + (r.height - r.top) * (r.pane[3] - r.pane[1]) / r.client - r.origin[1]) / r.px;

describe("a long handwritten note, no typed text, a pane of 900 px", () => {
	const OLD: Mount = { lines: 1, inkTo: INK, paneH: PANE };
	it("opens at its top with three quarters of a pane of paper under its last line, and the pen writes there without adding any", async () => {
		await note(OLD, async (page, start) => {
			expect(start.top, "the scroll place at opening").toBe(0);
			expect(reach(start), "the page's end, note px").toBeGreaterThanOrEqual(INK + ROOM);
			const end = await call(page, "scroll", 1e6);
			const ink = end.origin[1] + INK * end.px;
			expect(end.pane[3] - ink, "paper on the screen under the last line, scrolled to the end").toBeGreaterThanOrEqual(ROOM - 1);
			const y = end.pane[3] - 60, wrote = await call<Pen>(page, "pen", [[200, y], [260, y - 20], [320, y], [380, y - 20]]);
			expect(wrote.added, "the pen's stroke is taken").toBe(1);
			expect(wrote.bottom, "and stands under the old last line").toBeGreaterThan(INK + 500);
			expect(await call<number>(page, "painted", 190, y - 30, 390, y + 10), "and is shown").toBeGreaterThan(50);
			const after = await call(page, "read");
			expect([after.height, after.top, after.grant], "the page's end, the scroll and the room").toEqual([end.height, end.top, end.grant]);
		});
	}, 60_000);

	it("closed and opened again, and left for another note and back: counted again from the ink written meanwhile", async () => {
		await note(OLD, async (page, start) => {
			let was = start;
			for (const back of ["reopen", "there"]) {
				const end = await call(page, "scroll", 1e6), y = end.pane[3] - 30;
				const wrote = await call<Pen>(page, "pen", [[200, y], [260, y - 20], [320, y]]);
				expect(wrote.added, "premise: written at the foot").toBe(1);
				expect((await call(page, "read")).height, "premise: writing there added nothing").toBe(end.height);
				const again = await call(page, back);
				expect(again.strokes, `${back}: premise: the note is back with its ink`).toBe(was.strokes + 1);
				expect(reach(again), `${back}: paper under the new last line`).toBeGreaterThanOrEqual(wrote.bottom + ROOM);
				was = again;
			}
		});
	}, 60_000);

	it("the ink lands late: the view does not move, and the room is there", async () => {
		await note({ ...OLD, lines: 60, late: true }, async (page, start) => {
			expect(start.strokes, "premise: no ink yet").toBe(0);
			await call(page, "scroll", 40);
			const tops = await call<number[]>(page, "land"), end = await call(page, "read");
			expect(end.strokes, "premise: the ink landed").toBeGreaterThan(100);
			expect(new Set(tops), "the scroll place on every frame").toEqual(new Set([40]));
			expect(reach(end), "the page's end, note px").toBeGreaterThanOrEqual(INK + ROOM);
		});
	}, 60_000);

	it("opening a note writes nothing into its ink file", async () => {
		await note(OLD, async page => {
			const before = await call<string>(page, "file");
			await call(page, "scroll", 1e6);
			await call(page, "reopen");
			expect(await call<string>(page, "file")).toBe(before);
		});
	}, 60_000);
});

describe("what the pen wrote in this opening adds no room when it comes back from the file", () => {
	const write = async (page: Page): Promise<Read> => {
		const line = (y: number) => [[200, y], [260, y - 8], [320, y], [380, y - 8]];
		expect((await call<Pen>(page, "pen", line(200))).added, "premise: the first line").toBe(1);
		const end = await call(page, "scroll", 1e6);
		expect((await call<Pen>(page, "pen", line(end.pane[3] - 20))).added, "premise: a line at the foot").toBe(1);
		const wrote = await call(page, "rest", 60);
		expect(wrote.height, "premise: writing there adds nothing").toBe(end.height);
		return wrote;
	};
	it("all of it erased, then put back by Recover ink", async () => {
		await note({ lines: 1, inkTo: 0, paneH: PANE }, async page => {
			const wrote = await write(page), back = await call(page, "recover");
			expect(back.strokes, "premise: the ink is back").toBe(wrote.strokes);
			expect(back.height, "the page's end").toBe(wrote.height);
		});
	}, 60_000);

	it("written before the note's empty ink file was read", async () => {
		await note({ lines: 1, inkTo: 0, empty: true, late: true, paneH: PANE }, async page => {
			const wrote = await write(page);
			await call(page, "land");
			expect((await call(page, "read")).height, "the page's end").toBe(wrote.height);
		});
	}, 60_000);
});

describe("a long typed note left zoomed in on handwriting far under its text, its ink read late", () => {
	const LONG: Mount = { lines: 250, wrap: true, inkTo: 0, paneH: PANE };
	let text = 0;
	beforeAll(async () => { await note(LONG, async page => { text = Math.round((await call(page, "scroll", 1e6)).typed); }); }, 60_000);
	const open = async (zoom: number, run: (page: Page, start: Read, left: { zoom: number; left: number; top: number }) => Promise<void>) => {
		const camera = { zoom, left: 0, top: text + 2000 };
		expect(text, "premise: several screens of text").toBeGreaterThan(5 * PANE);
		await note({ ...LONG, inkTo: text + 3000, late: true, camera }, async page => {
			const start = await call(page, "rest");
			expect([start.k, start.strokes], "premise: opened at the zoom it was left at, no ink yet").toEqual([zoom, 0]);
			expect(start.page![3], "premise: the page's foot is in the pane").toBeLessThanOrEqual(start.pane[3] + 1);
			await run(page, start, camera);
		});
	};
	type Kept = { zoom: number; left: number; top: number };
	for (const zoom of [2, 1.7]) it(`at ${zoom * 100} percent: it goes to the place it was left at when the ink is there, and that place stays the remembered one`, async () => {
		await open(zoom, async (page, _, left) => {
			expect(await call<Kept>(page, "remembered"), "remembered while the ink is not read").toEqual(left);
			await call(page, "land");
			const end = await call(page, "rest");
			expect(end.strokes, "premise: the ink is there").toBeGreaterThan(100);
			expect(Math.abs((end.pane[1] - end.origin[1]) / zoom - left.top), `the place, note px: ${(end.pane[1] - end.origin[1]) / zoom}, left at ${left.top}`).toBeLessThanOrEqual(1);
			const kept = await call<Kept>(page, "remembered");
			expect(kept.zoom, "remembered after it").toBe(zoom);
			expect(Math.abs(kept.top - left.top), "remembered after it").toBeLessThanOrEqual(1);
		});
	}, 60_000);

	const HANDS: [string, (page: Page, start: Read) => Promise<Read>][] = [
		["the wheel", page => call(page, "wheel", -200, 3)],
		["the scrollbar", page => call(page, "scrollbar", 400)],
		["a jump to a heading", page => call(page, "jump", 200)],
	];
	for (const [name, hand] of HANDS) it(`moved by ${name} before the ink is there: the view stays where the hand put it, and that is the place remembered`, async () => {
		await open(2, async (page, start, left) => {
			await hand(page, start);
			const at = await call(page, "rest");
			await call(page, "land");
			const end = await call(page, "rest");
			expect(end.strokes, "premise: the ink is there").toBeGreaterThan(100);
			expect([end.k, end.text], "the zoom and the text's place").toEqual([at.k, at.text]);
			expect(Math.abs((await call<Kept>(page, "remembered")).top - left.top), "remembered: no longer the place it was left at").toBeGreaterThan(500);
		});
	}, 60_000);
});

describe("the page of a regular note is the same page at every zoom", () => {
	const foot = (r: Read) => (r.page ? (r.page[3] - r.origin[1]) / r.px : reach(r));
	const mid = (r: Read) => (r.pane[0] + r.pane[2]) / 2;
	const NOTES: [string, Mount][] = [
		["a short note with ink", { lines: 3, inkTo: 200, paneH: PANE }],
		["a long handwritten note", { lines: 1, inkTo: INK, paneH: PANE }],
		["a long typed note with a little ink", { lines: 250, inkTo: 200, paneH: PANE }],
		["a long typed note of wrapped lines with a little ink", { lines: 250, wrap: true, inkTo: 200, paneH: PANE }],
		["a typed note no pen has touched", { lines: 250, inkTo: 0, paneH: PANE }],
		["a short typed note no pen has touched", { lines: 3, inkTo: 0, paneH: PANE }],
	];
	for (const [name, m] of NOTES) it(`${name}: its foot stands where it does at 100 percent, and a zoom out to 25 and in to 300 percent leaves the 100 percent page as it was`, async () => {
		await note(m, async (page, start) => {
			const end = foot(start);
			let back = 0;
			for (const k of [0.5, 0.25, 1, 3, 1, 1.5, 0.75, 1]) {
				const r = await call(page, "bar", k);
				expect(r.k, "premise: the zoom asked for").toBeCloseTo(k, 6);
				if (k === 1) {
					expect([r.height, r.grant], "back at 100 percent: the scroller's height and the room").toEqual([start.height, start.grant]);
					if (!back++) expect(r.top, "the scroll place").toBe(Math.min(1800 - PANE / 2, r.height - r.client));
					if (start.height === start.client) expect([r.top, r.origin[1]], "a page no higher than the pane: scrolled to the top, its text on the screen").toEqual([0, start.origin[1]]);
				}
				else expect(Math.abs(foot(r) - end), `at ${k * 100} percent the page ends ${foot(r)} px down the note, ${end} at 100`).toBeLessThanOrEqual(2);
			}
		});
	}, 60_000);

	for (const [name, m] of NOTES.slice(0, 2)) for (const k of [0.5, 1.5]) it(`${name} at ${k * 100} percent: the pen writes in the room at the page's foot, adds none, and at 100 percent the ink stands where it was written`, async () => {
		await note(m, async (page, start) => {
			await call(page, "bar", k);
			await call(page, "scroll", 1e6);
			const at = await call(page, "wheel", 200, 12);
			expect(at.page![3], "premise: the foot is on the screen").toBeLessThanOrEqual(at.pane[3] + 1);
			const x = at.page![0] + 200, y = at.page![3] - 40, wrote = await call<Pen>(page, "pen", [[x, y], [x + 60, y - 20], [x + 120, y]]);
			expect(wrote.added, "the pen's stroke is taken").toBe(1);
			expect(Math.abs(wrote.bottom - (y - at.origin[1]) / at.px), "where the pen was, note px").toBeLessThanOrEqual(2);
			expect(wrote.bottom, "premise: under every line the note had").toBeGreaterThan((m.inkTo > 1000 ? INK : 900) + 300);
			expect(await call<number>(page, "painted", x - 10, y - 30, x + 130, y + 10), "and is shown").toBeGreaterThan(20);
			const after = await call(page, "read");
			expect([after.grant, after.height, after.top], "the room, the scroller and the scroll").toEqual([at.grant, at.height, at.top]);
			if (k < 1 && at.page![3] < at.pane[3] - 60) expect((await call<Pen>(page, "pen", [[x, at.page![3] + 30], [x + 60, at.page![3] + 40]])).added, "under the page").toBe(0);
			const back = await call(page, "bar", 1);
			expect([back.height, back.grant], "back at 100 percent: the page before the zoom").toEqual([start.height, start.grant]);
			const there = await call(page, "scroll", wrote.bottom - 400), inkY = there.origin[1] + wrote.bottom * there.px, inkX = there.origin[0] + (x - at.origin[0]) / at.px * there.px;
			expect(await call<number>(page, "painted", inkX - 10, inkY - 60, inkX + 180, inkY + 10), "the ink where it was written").toBeGreaterThan(20);
		});
	}, 60_000);

	const FIRST: [string, Mount, number, boolean?][] = [
		["a long typed note nobody wrote on at 150 percent", { lines: 400, inkTo: 0, paneH: PANE }, 1.5],
		["a long typed note nobody wrote on at 150 percent", { lines: 400, inkTo: 0, paneH: PANE }, 1.5, true],
		["a short typed note nobody wrote on at 50 percent, in a theme that keeps no place for the scrollbar", { lines: 3, inkTo: 0, bar: true, paneH: PANE }, 0.5],
	];
	for (const [name, m, k, hover = false] of FIRST) it(`${name}, a pen the screen ${hover ? "feels" : "does not feel"} before it touches: its first stroke under the page's foot is taken where the pen is, and so is the next`, async () => {
		await note(m, async page => {
			await call(page, "bar", k);
			await call(page, "scroll", 1e6);
			const at = await call(page, "wheel", 300, 20), x = at.page![0] + 200, y = at.page![3] + 40;
			expect([at.strokes, at.grant], "premise: no ink and no room").toEqual([0, 0]);
			expect(y + 10, "premise: 40 px under the foot is in the pane").toBeLessThan(at.pane[3]);
			const line = [[x, y], [x + 60, y - 6], [x + 120, y]], first = await call<Pen>(page, "pen", line, hover), after = await call(page, "read");
			expect(first.added, "the first contact").toBe(1);
			expect(at.pane[2] - after.pane[2] > 1, "premise: the room brings a scrollbar that takes width").toBe(!!m.bar);
			expect([first.places, after.text], "the text stays under the pen").toEqual([1, at.text]);
			for (const ax of [0, 1]) expect(Math.abs(at.origin[ax]! + first.first[ax]! * at.px - [x, y][ax]!), `the first point ${ax ? "down" : "across"}, client px off the pen`).toBeLessThanOrEqual(0.5);
			expect(await call<number>(page, "painted", x - 10, y - 16, x + 130, y + 10), "and is shown").toBeGreaterThan(20);
			expect((await call<Pen>(page, "pen", line, hover)).added, "the second contact").toBe(1);
		});
	}, 60_000);

	it("a short note at 25 percent: the whole page shows, in the middle of the pane sideways, from the top down", async () => {
		await note(NOTES[0]![1], async page => {
			const r = await call(page, "bar", 0.25);
			expect(Math.abs((r.page![0] + r.page![2]) / 2 - mid(r)), "the page's middle and the pane's").toBeLessThanOrEqual(1);
			expect(Math.abs(r.page![1] - r.pane[1]), "the page's top and the pane's").toBeLessThanOrEqual(1);
			expect(r.page![3], "its foot").toBeLessThan(r.pane[3]);
			const pulled = await call(page, "wheel", 200, 6);
			expect(pulled.page, "and a scroll does not take it away").toEqual(r.page);
		});
	}, 60_000);

	it("Fit on a long handwritten note: all of its ink is in the pane, on the page it has at 100 percent", async () => {
		await note(NOTES[1]![1], async (page, start) => {
			const r = await call<Read & { done: string }>(page, "fit");
			expect(r.done, "premise: Fit took").toBe("fit");
			expect(r.origin[1], "the first line's top, client px").toBeGreaterThanOrEqual(r.pane[1] - 1);
			expect(r.origin[1] + INK * r.px, "the last line, client px").toBeLessThanOrEqual(r.pane[3]);
			expect(Math.abs(foot(r) - foot(start)), "the page's end, note px").toBeLessThanOrEqual(4);
			const back = await call(page, "bar", 1);
			expect([back.height, back.grant], "back at 100 percent").toEqual([start.height, start.grant]);
		});
	}, 60_000);

	it("zoomed in, the page comes to rest with its foot in the pane by the gap it has at every edge, and no further down", async () => {
		await note(NOTES[1]![1], async page => {
			await call(page, "bar", 2);
			await call(page, "scroll", 1e6);
			const r = await call(page, "wheel", 300, 20), gap = r.pane[3] - r.page![3];
			expect(gap, "px of blank under the foot").toBeGreaterThanOrEqual(-1);
			expect(gap, "px of blank under the foot").toBeLessThanOrEqual(65);
			expect(foot(r), "premise: that is the whole room").toBeGreaterThanOrEqual(INK + ROOM);
		});
	}, 60_000);

	const OPENINGS: [string, Mount, { zoom: number; left: number; top: number }][] = [
		...[0.25, 0.5, 1.5, 2].map((zoom): [string, Mount, { zoom: number; left: number; top: number }] => ["a long handwritten note", NOTES[1]![1], { zoom, left: 0, top: 2000 }]),
		...[0.25, 0.5, 1.5, 2].map((zoom): [string, Mount, { zoom: number; left: number; top: number }] => ["a short note with ink", NOTES[0]![1], { zoom, left: 0, top: 0 }]),
		["a long handwritten note, its ink read ten frames late,", { ...NOTES[1]![1], late: 10 }, { zoom: 2, left: 0, top: 3000 }],
		["a long handwritten note, its ink read ten frames late,", { ...NOTES[1]![1], late: 10 }, { zoom: 0.5, left: 0, top: 2000 }],
	];
	for (const [name, m, camera] of OPENINGS) it(`${name} opened at the ${camera.zoom * 100} percent it was left at: the page it has opened at 100 percent, and it does not move once it stands`, async () => {
		let at100!: Read;
		await note({ ...m, late: undefined }, async (_, start) => { at100 = start; });
		await note({ ...m, camera }, async page => {
			const end = await call(page, "rest", 60), frames = (await call<Read[]>(page, "opening")).filter(f => f.strokes > 0 && f.k === camera.zoom);
			expect(end.k, "premise: opened at the zoom it was left at").toBe(camera.zoom);
			expect(Math.abs(end.pane[1] - end.origin[1] - camera.top * camera.zoom), "the scroll place it was left at, client px").toBeLessThanOrEqual(1);
			expect(Math.abs(foot(end) - foot(at100)), `the page ends ${foot(end)} px down the note, opened at 100 percent ${foot(at100)}`).toBeLessThanOrEqual(2);
			expect(frames.length, "premise: frames at that zoom with the ink").toBeGreaterThan(5);
			expect(new Set(frames.map(f => f.text)), "the text's place on each of them").toEqual(new Set([end.text]));
			const back = await call(page, "bar", 1);
			expect([back.height, back.grant], "taken to 100 percent: the page of the note opened there").toEqual([at100.height, at100.grant]);
		});
	}, 60_000);

	for (const k of [1, 2]) it(`written on at its foot at ${k * 100} percent, closed there and opened again: more room under the new ink, and the page stands where it was left`, async () => {
		await note(NOTES[1]![1], async page => {
			if (k > 1) await call(page, "bar", k);
			await call(page, "scroll", 1e6);
			const at = await call(page, "wheel", 300, 20), y = (at.page ?? at.pane)[3] - 30;
			if (k > 1) expect(at.pane[3] - at.page![3], "premise: left with the gap under the foot").toBeGreaterThan(5);
			expect((await call<Pen>(page, "pen", [[300, y], [360, y - 20], [420, y]])).added, "premise: written there").toBe(1);
			await call(page, "rest");
			const again = await call(page, "reopen"), all = await call<Read[]>(page, "opening"), frames = all.slice(all.findIndex(f => f.k === k && f.top > 0));
			expect(again.k, "premise: opened at the zoom it was left at").toBe(k);
			expect(foot(again), "counted again").toBeGreaterThan(foot(at) + ROOM / 2);
			expect(Math.abs(again.origin[1] - at.origin[1]), "the page's place, client px").toBeLessThanOrEqual(1);
			expect(new Set(frames.map(f => f.text)), "the text's place on each frame of the opening").toEqual(new Set([again.text]));
		});
	}, 60_000);

	it("typing at the end of a note at 150 percent with the page's foot in view: the text runs into the room and the view stays", async () => {
		await note(NOTES[2]![1], async page => {
			await call(page, "bar", 1.5);
			await call(page, "scroll", 1e6);
			const at = await call(page, "wheel", 300, 20), tops = await call<number[]>(page, "type", 40), end = await call(page, "read");
			expect(foot(end), "premise: the 40 lines end inside the room").toBe(foot(at));
			expect(new Set(tops.concat(end.origin[1])), "the paper's place on each frame").toEqual(new Set([at.origin[1]]));
		});
	}, 60_000);

	it("a note scrolled far with Infinite canvas on, then turned off: zoomed, the page ends where the note ends at 100 percent", async () => {
		await note({ ...NOTES[0]![1], canvas: true }, async page => {
			for (let i = 0; i < 6; i++) await call(page, "scroll", 1e6);
			await call(page, "canvas", false);
			const at = await call(page, "scroll", 0);
			expect(at.grant, "premise: the note keeps room far under its text and ink").toBeGreaterThan(2500);
			for (const k of [0.5, 0.25, 2]) expect(Math.abs(foot(await call(page, "bar", k)) - foot(at)), `at ${k * 100} percent`).toBeLessThanOrEqual(2);
			const back = await call(page, "bar", 1);
			expect([back.height, back.grant], "back at 100 percent").toEqual([at.height, at.grant]);
		});
	}, 60_000);

	it("a pane turned from tall to wide and to narrow, at 100 percent and zoomed: the page ends where the note ends at 100 percent in that pane", async () => {
		await note({ lines: 14, wrap: true, inkTo: 200, paneH: PANE }, async page => {
			for (const [w, h] of [[900, 400], [500, 900], [900, 900]] as const) {
				const at = await call(page, "size", w, h);
				for (const k of [0.5, 2]) expect(Math.abs(foot(await call(page, "bar", k)) - foot(at)), `${w} by ${h} at ${k * 100} percent`).toBeLessThanOrEqual(2);
				const back = await call(page, "bar", 1);
				expect([back.height, back.grant], `${w} by ${h}, back at 100 percent`).toEqual([at.height, at.grant]);
			}
			for (const k of [0.5, 1.5]) for (const [w, h] of [[900, 400], [500, 900]] as const) {
				await call(page, "bar", k);
				const zoomed = await call(page, "size", w, h), there = await call(page, "bar", 1);
				expect(Math.abs(foot(zoomed) - foot(there)), `turned to ${w} by ${h} at ${k * 100} percent`).toBeLessThanOrEqual(2);
			}
		});
	}, 60_000);

	it("a placed picture far under the last line lies on the page at every zoom", async () => {
		await note({ lines: 3, inkTo: 200, picture: 4000, paneH: PANE }, async (page, start) => {
			const end = foot(start);
			expect(end, "premise: the picture is on the page at 100 percent").toBeGreaterThanOrEqual(4000);
			for (const k of [0.5, 1.5]) expect(Math.abs(foot(await call(page, "bar", k)) - end), `at ${k * 100} percent`).toBeLessThanOrEqual(2);
		});
	}, 60_000);
});
