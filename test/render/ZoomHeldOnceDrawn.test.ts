import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { holds, named, start, stop, zoomed, ZOOMS, type Aim, type Case, type Zoom } from "./zoomLiftRig";

beforeAll(start, 180_000);
afterAll(stop);

const out125: Zoom = { name: "150 to 125 percent", from: 1.5, to: 1.25, close: 0, open: 0 }, out100: Zoom = { name: "125 to 100 percent", from: 1.25, to: 1, close: 0, open: 0 };
const in185: Zoom = { name: "100 to 185 percent", from: 1, to: 1.85, close: 200, open: 400 };
const CASES: Case[] = [
	...[5, 7, 9].map(nth => ({ zoom: out125, on: "a table" as const, nth, close: "a table" as const, by: "buttons" as const })),
	...[5, 7].map(nth => ({ zoom: out125, on: "a callout" as const, nth, close: "a callout" as const, by: "buttons" as const })),
	...[5, 7].map(nth => ({ zoom: out100, on: "a picture" as const, nth, by: "buttons" as const })),
	{ zoom: out100, on: "a table", nth: 7, close: "a table", by: "buttons" },
	...([["a picture", 9], ["a picture", 11], ["the line under a handwriting block", 10]] as const).map(([on, nth]) => ({ zoom: { name: "100 to 80 percent", from: 1, to: 0.8, close: 0, open: 0 }, on, nth, by: "buttons" as const })),
	{ zoom: { name: "156 to 195 percent", from: 1.5625, to: 1.953125, close: 0, open: 0 }, on: "a table", nth: 11, close: "a table", by: "buttons" },
	{ zoom: in185, on: "a paragraph far from any block", gap: 60 },
	{ zoom: in185, on: "a handwriting block", nth: 5, close: "a table", gap: 60 },
];
for (const c of CASES) it(`${named(c)}: it stays where it was`, ({ task }) => holds(c, task.meta), 120_000);

for (const by of ["buttons", "fingers", "wheel"] as const) for (const runOut of [2, 3]) {
	const c: Case = { zoom: ZOOMS.to200, on: "a paragraph far from any block", nth: 8, canvas: true, by, gap: by === "fingers" ? 40 : undefined, runOut };
	it(`${named(c)}, the editor's loop used up ${runOut} times: it stays where it was, and drawn`, ({ task }) => holds(c, task.meta), 120_000);
}

const press = CASES[0]!;
for (const next of ["a wheel step", "a page down"] as const) it(`${next} in the frame the zoom ends in keeps its scroll`, async ({ task }) => {
	const { aim, end } = await zoomed({ ...press, next });
	Object.assign(task.meta, { from: aim.y, about: end.about, stepped: end.stepped });
	expect(Math.abs(end.stepped), "premise: it scrolled the page").toBeGreaterThan(50);
	expect(Math.abs(end.stood - (aim.y - end.stepped)), "premise: from its place").toBeLessThanOrEqual(3);
	expect(Math.abs(end.about - end.stood), `the point was at ${aim.y.toFixed(1)}, ${next} took it ${end.stepped.toFixed(1)} px up, and it is at ${end.about.toFixed(1)}`).toBeLessThanOrEqual(3);
}, 120_000);
it("another press of plus in the frame the zoom ends in goes through, and the point stays where it was through both", async ({ task }) => {
	const { aim, end } = await zoomed({ ...press, next: "another press of plus" });
	Object.assign(task.meta, { from: aim.y, about: end.about, k: end.k });
	expect(end.k, "premise: both presses count").toBeCloseTo(press.zoom.to * 1.25, 3);
	expect(end.y, "it is still drawn").not.toBeNull();
	expect(Math.abs(end.y! - aim.y), `the point was at ${aim.y.toFixed(1)} and is at ${end.y!.toFixed(1)}`).toBeLessThanOrEqual(3);
}, 120_000);

interface Frame { pen: boolean; off: number | null; behind: boolean }
interface Looks { behind: boolean[]; frames: Frame[]; words: string; row: number; part: number; line: number | null; off: number | null; ink: string; text: string; css: string }
const watchPen = (page: Page, { y }: Aim): Promise<void> => page.evaluate(y => {
	const w = window as any, view = (document.querySelector(".cm-content") as any).cmView.rootView.view, send = EventTarget.prototype.dispatchEvent, all = { l: 0, t: 0, r: innerWidth, b: innerHeight };
	const drawn = () => Array.from(view.contentDOM.children as HTMLElement[]).filter(b => !b.classList.contains("cm-gap")), on = drawn().find(b => { const r = b.getBoundingClientRect(); return y >= r.top && y < r.bottom; })!, box = on.getBoundingClientRect();
	const words = on.textContent!, row = view.state.doc.lineAt(view.posAtDOM(on)).number, part = (y - box.top) / box.height, behind: boolean[] = [], frames: Frame[] = [], look = () => behind.push(w.zl.page().behind);
	const place = () => { const r = drawn().find(b => b.textContent === words)?.getBoundingClientRect(); return r ? r.top + part * r.height : null; };
	let tip = NaN, pen = false;
	w.penLooks = (): Looks => {
		const ink = w.zc.inkNear(all, 0), at = place(), strokes = w.zc.inkBytes(), css = Array.from(document.querySelectorAll("style")).map(s => s.textContent!).find(s => s.includes("--file-margins"))!;
		return { behind, frames, words, row, part, line: JSON.parse(strokes)[0]?.lineAnchor?.line ?? null, off: ink && at !== null ? (ink.t + ink.b) / 2 - at : null, ink: strokes, text: view.state.doc.toString(), css };
	};
	const beat = document.body.appendChild(document.createElement("div"));
	beat.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none";
	new ResizeObserver(() => { if (!Number.isNaN(tip)) { const at = place(); frames.push({ pen, off: at === null ? null : at - tip, behind: w.zl.page().behind }); } }).observe(beat);
	const pump = () => { requestAnimationFrame(pump); beat.style.width = beat.style.width === "1px" ? "2px" : "1px"; };
	requestAnimationFrame(pump);
	EventTarget.prototype.dispatchEvent = function (this: EventTarget, e: Event) {
		if ((e as PointerEvent).pointerType !== "pen") return send.call(this, e);
		if (e.type === "pointerdown") look();
		const got = send.call(this, e);
		if (e.type === "pointerdown") tip = (e as PointerEvent).clientY;
		pen = e.type !== "pointerup";
		if (pen) look();
		return got;
	};
}, y);

interface Anew { line: number | null; off: number | null }
let anewScript = "";
beforeAll(async () => {
	const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url));
	anewScript = (await build({ entryPoints: [here("./noteOpenedAnewPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
}, 60_000);
async function openedAnew(page: Page, { css, text, ink, row, part }: Looks): Promise<Anew> {
	const anew = await page.context().newPage();
	await anew.setContent(`<!doctype html><body class="theme-light"></body>`);
	await anew.addStyleTag({ content: css });
	await anew.addScriptTag({ content: anewScript });
	return anew.evaluate(([text, ink, row, part]) => (window as any).openAnew(text, ink, row, part), [text, ink, row, part] as const) as Promise<Anew>;
}

const PEN_CASES: Case[] = [{ zoom: ZOOMS.to200, on: "a paragraph far from any block" }, { zoom: ZOOMS.to150, on: "a heading far from any block", nth: 5 }];
for (const end of ["pen", "eraser"] as const) for (const c of PEN_CASES) {
	const plain = c.on === "a paragraph far from any block", asks = plain ? "nothing is drawn or scrolled under it, and once after the lift" : "nothing is drawn or scrolled under it once the first frame is painted";
	it(`${c.zoom.name}, the ${end} down on ${c.on} in the task of the step: ${asks}; the words it was put on stand under it${end === "pen" ? ", and the stroke is on them, saved and opened anew" : ""}`, async ({ task }) => {
		const got: { looks?: Looks; anew?: Anew } = {};
		const { pen, shown } = await zoomed({ ...c, by: "buttons", runOut: 99, typed: 40, pen: end }, {
			before: async (page, aim) => { await watchPen(page, aim); return aim; },
			rest: async page => { got.looks = await page.evaluate(() => (window as any).penLooks()) as Looks; if (end === "pen") got.anew = await openedAnew(page, got.looks); },
		});
		const looks = got.looks!, anew = got.anew ?? null, [, left, ...moves] = looks.behind, under = looks.frames.filter(f => f.pen), after = looks.frames.filter(f => !f.pen), waits = moves.at(-1)!;
		const far = (all: Frame[]): number => Math.max(...all.map(f => Math.abs(f.off ?? Infinity))), away = (px: number | null | undefined): number => Math.abs(px ?? Infinity), px = (n: number | null | undefined): string => (n === null || n === undefined ? "not told" : `${n.toFixed(2)} px`);
		const way = `${left ? "a line is undrawn" : "no line is undrawn"} once the pen has landed, ${waits ? "and waits for the lift" : "none as it lifts"}`, words = `"${looks.words.slice(0, 24)}", line ${looks.row}`;
		Object.assign(task.meta, { pen, white: shown.white, looks: { ...looks, css: "", text: "", ink: "" }, anew });
		console.log(`UNDER THE PEN ${c.zoom.name}, the ${end} on ${c.on}: ${way}; behind before the landing, after it and after each move: ${looks.behind.join(", ")}; ${JSON.stringify(pen)}; a second later ${JSON.stringify({ white: shown.white, behind: shown.behind })}; the words it was put on, ${words}: off the tip at most ${px(far(under))} in ${under.length} painted frames under it and ${px(far(after))} in ${after.length} after it${end === "pen" ? `; the stroke on line ${looks.line}, ${px(looks.off)} off them, saved on line ${anew!.line}, ${px(anew!.off)} off them opened anew` : ""}`);
		expect(pen!.down, "premise: the contact is ours").toBe(true);
		expect({ asked: pen!.asked, scrolled: pen!.scrolled }, "while the pen is down").toEqual({ asked: 0, scrolled: 0 });
		expect(looks.behind.length, "premise: looked at right before the landing, right after it and after six moves").toBe(8);
		expect([under.length >= 5, after.length >= 5], `premise: painted frames under the pen and after it (${under.length} and ${after.length})`).toEqual([true, true]);
		expect.soft(far(under), `px ${words}, stood at most from where the pen was put on it, in a painted frame under the pen; Infinity: not drawn`).toBeLessThanOrEqual(1);
		expect.soft(far(after), "the same in the second after its lift").toBeLessThanOrEqual(1);
		if (plain) {
			expect(left, "premise: the editor was behind with a line as the pen began to write").toBe(true);
			expect.soft(moves, `no line is drawn under the pen (${way})`).toEqual(Array(6).fill(true));
		}
		expect.soft(under.map(f => f.behind), `no line is drawn between two frames under the pen (${way})`).toEqual(under.map(() => under[0]!.behind));
		expect.soft(pen!.strokes, `the stroke is kept (${way})`).toBe(end === "pen" ? 1 : 0);
		if (end === "pen") {
			expect.soft([looks.line, anew!.line], `the stroke's line, at rest and in the file: that of ${words}`).toEqual([looks.row, looks.row]);
			expect.soft(away(looks.off), `px up or down the stroke is off the place of the words it was put on (${words})`).toBeLessThanOrEqual(3);
			expect.soft(away(anew!.off), "the same in the note opened anew").toBeLessThanOrEqual(3);
		}
		expect.soft(pen!.redraws, `asked for after the lift (${way})`).toBe(end === "eraser" && waits ? 1 : 0);
		expect.soft({ white: shown.white, behind: shown.behind }, `a second later (${way})`).toEqual({ white: 0, behind: false });
	}, 120_000);
}
