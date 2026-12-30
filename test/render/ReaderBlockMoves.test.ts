import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { At, BlockEraseApi, Rect } from "./blockEraseEdgePage";
import type { Pick, ReaderApi } from "./readerBlockPressPage";
import type { MovesApi, Raw, What } from "./readerBlockMovesPage";
import { readerBreak } from "./readerBreak";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --text-normal: #222; --background-primary: #fff;--size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
--file-margins-x: var(--size-4-8); --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); --scrollbar-width: 12px; --scrollbar-height: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const TEXT = Array.from({ length: 300 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");
type Dev = "pen" | "mouse" | "finger";
type Where = "beside" | "lock" | "bin";
const WHERES: Where[] = ["beside", "lock", "bin"];

let script = "", browser: Browser;
beforeAll(async () => {
	const out = await build({ entryPoints: [here("./readerBlockMovesPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") }, plugins: readerBreak() });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Call<A> = <K extends keyof A>(fn: K, ...args: A[K] extends (...a: infer P) => unknown ? P : never) => Promise<A[K] extends (...a: never[]) => infer R ? Awaited<R> : never>;
interface Open { page: Page; cdp: CDPSession; reader: Call<ReaderApi>; erase: Call<BlockEraseApi>; moves: Call<MovesApi>; column: (fn: string, ...a: unknown[]) => Promise<any>; hand: Hand }

class Hand {
	at: At = [0, 0];
	constructor(private readonly cdp: CDPSession, readonly dev: Dev) {}
	private send(type: "mousePressed" | "mouseMoved" | "mouseReleased", [x, y]: At, down: boolean): Promise<unknown> {
		const pen = this.dev === "pen" ? { pointerType: "pen" as const, force: down ? 0.5 : 0 } : {};
		return this.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !down ? "none" : "left", buttons: down ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, ...pen });
	}
	touch(type: "touchStart" | "touchMove" | "touchEnd", ats: At[]): Promise<unknown> {
		return this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: ats.map(([x, y], i) => ({ x, y, radiusX: 5, radiusY: 5, force: 0.5, id: i + 1 })) });
	}
	async down(at: At): Promise<void> {
		this.at = at;
		if (this.dev === "finger") return void (await this.touch("touchStart", [at]));
		await this.send("mouseMoved", at, false);
		await this.send("mousePressed", at, true);
	}
	async jump(at: At): Promise<void> {
		this.at = at;
		await (this.dev === "finger" ? this.touch("touchMove", [at]) : this.send("mouseMoved", at, true));
	}
	async move(to: At, step = 5): Promise<void> {
		const [ax, ay] = this.at, n = Math.max(1, Math.ceil(Math.hypot(to[0] - ax, to[1] - ay) / step));
		for (let i = 1; i <= n; i++) await this.jump([ax + ((to[0] - ax) * i) / n, ay + ((to[1] - ay) * i) / n]);
	}
	async up(): Promise<void> { await (this.dev === "finger" ? this.touch("touchEnd", []) : this.send("mouseReleased", this.at, false)); }
}

async function open(arm: { infinite: boolean; zoom?: number }, dev: Dev, run: (o: Open) => Promise<void>, touch = dev === "finger"): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 1, hasTouch: touch });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const call = (api: string) => (fn: string, ...args: unknown[]): Promise<any> => page.evaluate(([p, f, a]) => (window as any)[p as string][f as string](...(a as unknown[])), [api, fn, args] as const);
		const reader = call("reader") as Open["reader"], erase = call("blockErase") as Open["erase"], moves = call("moves") as Open["moves"], column = call("blockColumn");
		if (dev === "finger") await reader("phone");
		await column("mount", { text: TEXT, readable: true, paneW: 1400, infinite: arm.infinite });
		await column("insert", 12);
		if (dev === "mouse") await erase("mouseInk", true);
		await reader("ready");
		const cdp = await context.newCDPSession(page), hand = new Hand(cdp, dev);
		for (const [v0, v1] of [[30, 62], [100, 133]] as const) {
			await hand.down(await erase("at", 100, v0));
			for (const [u, v] of [[113, v1], [126, v0], [140, v1]] as const) await hand.move(await erase("at", u, v));
			await hand.up();
			await reader("wait", 60);
		}
		expect((await reader("full")).block, "premise: two letters in the block").toHaveLength(2);
		if (arm.zoom && arm.zoom !== 1) await column("zoom", arm.zoom);
		await run({ page, cdp, reader, erase, moves, column, hand });
		expect((await column("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

const middle = (r: Rect): At => [(r.l + r.r) / 2, (r.t + r.b) / 2];
const plus = ([x, y]: At, [dx, dy]: At): At => [x + dx, y + dy];
const less = (a: At, b: At): At => [a[0] - b[0], a[1] - b[1]];
const round = (p: At | null | undefined): At | null => (p ? [+p[0].toFixed(1), +p[1].toFixed(1)] : null);
const say = (...row: unknown[]): void => console.log("READER " + row.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" | "));
const fresh = (a: Raw, b: Raw, but: string | null = null): Raw["strokes"] => a.strokes.filter((q) => q.id !== but && !b.strokes.some((w) => w.id === q.id));
const startOf = async (o: Open, where: Where, off: At = [-140, 60]): Promise<At> => {
	const b = await o.erase("buttons");
	return where === "beside" ? plus(middle(b.lock), off) : middle(b[where]);
};
async function close(o: Open): Promise<void> {
	await o.reader("pick", "pen");
	await o.hand.down(middle((await o.erase("buttons")).lock));
	await o.hand.up();
	await o.reader("wait", 900);
	expect((await o.reader("full")).locked, "premise: a tap closes the padlock").toBe(true);
}

const ALL: What[] = ["nothing", "scrolled 30 down", "scrolled 56 up", "picture above 40 higher", "pane narrower", "text larger", "canvas switched", "scrolled out of sight", "ink of another pane widens it"];
const SOME: What[] = ["nothing", "scrolled 56 up", "picture above 40 higher", "pane narrower", "ink of another pane widens it"];
const ROWS = [
	...[true, false].flatMap((infinite) => ALL.map((what) => ["pen", infinite, what] as const)),
	...SOME.map((what) => ["mouse", true, what] as const),
	...SOME.map((what) => ["finger", false, what] as const),
];

describe("a line begun on the padlock or the bin is the line begun beside them, whatever happens while it is held", () => {
	it.each(ROWS)("%s, canvas %s, %s", async (dev, infinite, what) => {
		const wrong: string[] = [];
		await open({ infinite }, dev, async (o) => {
			await o.reader("pictureOver", 11);
			await o.reader("bring");
			let ref: { delta: At; wide: number } | null = null;
			for (const where of WHERES) {
				await o.reader("bring");
				const from = await startOf(o, where), u0 = await o.moves("units", from), was = await o.moves("raw");
				await o.hand.down(from);
				await o.hand.jump(plus(from, [3, 0]));
				await o.moves("happen", what);
				const mid = await o.moves("now"), changed = await o.moves("raw");
				const to = plus(from, [-60, 40]);
				await o.hand.move(to, 3);
				await o.reader("wait", 40);
				await o.hand.up();
				await o.reader("wait", 120);
				const is = await o.moves("raw"), ink = fresh(is, was, await o.moves("far")), pts = ink[0]?.points;
				const first = pts ? less(pts[0]!, u0) : null, delta = pts ? less(pts.at(-1)!, pts[0]!) : null, z = is.zoom * is.k;
				const shown = pts && is.drawn ? less([is.left + pts.at(-1)![0] * z, is.top + pts.at(-1)![1] * z], to) : null;
				say("moves", dev, `canvas ${infinite}`, what, where, `held ${mid.held}`, `block moved ${JSON.stringify(round([changed.left - was.left, changed.top - was.top]))} zoom ${was.zoom.toFixed(3)}->${changed.zoom.toFixed(3)}->${is.zoom.toFixed(3)} canvas ${was.canvas}->${changed.canvas} drawn ${changed.drawn}`, `strokes ${ink.length} note ${is.note - was.note}`, "first point off its landing (units)", round(first), "first to last", round(delta), "end off the pointer (px)", round(shown), `box ${was.box.width.toFixed(0)}x${was.box.height.toFixed(0)}->${is.box.width.toFixed(0)}x${is.box.height.toFixed(0)}`, `lock ${was.box.locked}->${is.box.locked} bin ${is.bin - was.bin}`);
				const bad = (t: string): void => void wrong.push(`${where}: ${t}`);
				if (ink.length !== 1 || is.note !== was.note) bad(`${ink.length} strokes in the block, ${is.note - was.note} in the note`);
				if (is.box.locked !== was.box.locked || is.bin !== was.bin) bad("a button was pressed");
				if (first && delta) {
					const room = dev === "mouse" ? 4 : 1.5;
					if (Math.hypot(...first) > 1.5) bad(`the first point is ${JSON.stringify(round(first))} units off its landing`);
					if (where === "beside") ref = { delta, wide: is.box.width - was.box.width };
					else if (ref) {
						const off = less(delta, ref.delta);
						if (Math.hypot(...off) > room) bad(`the line goes ${JSON.stringify(round(delta))}, beside the button ${JSON.stringify(round(ref.delta))}`);
						if (is.box.width - was.box.width > Math.max(0, ref.wide) + 100) bad(`the block grew ${(is.box.width - was.box.width).toFixed(0)} units wide, beside the button ${ref.wide.toFixed(0)}`);
					}
				}
				await o.moves("back", what);
				if (ink.length || is.note !== was.note) await o.reader("undo");
				await o.reader("wait", 60);
				const back = await o.moves("raw");
				if (back.strokes.length !== was.strokes.length || back.note !== was.note) bad(`one undo: ${was.strokes.length} strokes before, ${back.strokes.length} back, note ${back.note - was.note}`);
			}
		});
		expect(wrong).toEqual([]);
	}, 90_000);
});

describe("the pane gets another width while a line is held on a button: the line shows after, as one begun beside it", () => {
	it.each([true, false].flatMap((infinite) => ([[1400, 560], [560, 1400], [1400, 700]] as const).flatMap(([a, b]) => WHERES.map((where) => [infinite, a, b, where] as const))))("canvas %s, %d to %d px, %s", async (infinite, a, b, where) => {
		await open({ infinite }, "pen", async (o) => {
			if (a !== 1400) await o.column("paneWidth", a);
			await o.reader("bring");
			const from = await startOf(o, where, [-80, 50]), u0 = await o.moves("units", from), was = await o.moves("raw");
			await o.hand.down(from);
			await o.hand.jump(plus(from, [3, 0]));
			await o.column("paneWidth", b);
			await o.hand.move(plus(from, [-60, 40]), 3);
			await o.reader("wait", 40);
			await o.hand.up();
			await o.reader("wait", 400);
			const is = await o.moves("raw"), ink = fresh(is, was), id = ink[0]?.id;
			const after = id ? await o.moves("shows", id) : null;
			await o.column("paneWidth", a);
			await o.reader("wait", 300);
			const back = id ? await o.moves("shows", id) : null, end = await o.moves("raw");
			say("pane width", `canvas ${infinite} ${a}->${b}`, where, `strokes ${ink.length} note ${is.note - was.note}`, `zoom ${was.zoom.toFixed(3)}->${is.zoom.toFixed(3)}->${end.zoom.toFixed(3)}`, `box ${was.box.width.toFixed(0)}->${is.box.width.toFixed(0)}`, "landed at (units)", round(u0), "first point (units)", round(ink[0]?.points[0]), "after the lift", after, "the pane back", back);
			expect(ink, "strokes of the block").toHaveLength(1);
			expect.soft(after?.painted, "share of the line painted after the lift").toBeGreaterThan(0.9);
			expect.soft(back?.painted, "share of the line painted with the pane as it was").toBeGreaterThan(0.9);
			expect.soft(Math.hypot(...less(ink[0]!.points[0]!, u0)), "units the first point is off its landing").toBeLessThan(1.5);
		});
	}, 60_000);
});

const alike = (a: string, b: string): boolean => a.replace(/^line \d+/, "line") === b.replace(/^line \d+/, "line") || (a.startsWith("scrolled") && Math.abs(Number.parseInt(a.slice(9), 10) - Number.parseInt(b.slice(9), 10)) <= 2);

describe("the other tools begun on a button while the page moves do what they do beside it", () => {
	it.each((["lasso", "space", "pan"] as const).flatMap((tool) => (["nothing", "scrolled 30 down", "scrolled 56 up", "picture above 40 higher"] as const).map((what) => [tool, what] as const)))("%s, %s", async (tool: Pick, what: What) => {
		const wrong: string[] = [];
		await open({ infinite: true }, "pen", async (o) => {
			await o.reader("pictureOver", 11);
			await o.reader("bring");
			await close(o);
			let ref = "";
			for (const where of WHERES) {
				await o.reader("bring");
				let mark: string | null = null, m: At = [0, 0];
				if (tool === "lasso") {
					await o.reader("pick", "pen");
					const was = await o.moves("raw");
					m = plus(await startOf(o, "lock"), [-60, 80]);
					await o.hand.down(plus(m, [-8, -8]));
					await o.hand.move(plus(m, [8, 8]), 3);
					await o.hand.up();
					await o.reader("wait", 120);
					mark = fresh(await o.moves("raw"), was)[0]?.id ?? null;
					expect(mark, "premise: a mark to go round").not.toBeNull();
				}
				await o.reader("pick", tool);
				const from = await startOf(o, where, tool === "lasso" ? [-150, 30] : [-140, 0]), was = await o.moves("raw"), text = (await o.reader("full")).text;
				await o.hand.down(from);
				await o.hand.jump(plus(from, [2, 0]));
				await o.moves("happen", what);
				const held = (await o.moves("now")).held, now = await o.moves("raw"), at = plus(m, [now.left - was.left, now.top - was.top]);
				if (tool === "lasso") for (const d of [[35, -30], [35, 30], [-35, 30], [-35, -30], [30, -30]] as At[]) await o.hand.move(plus(at, d), 4);
				else await o.hand.move(plus(from, [0, 60]), 4);
				await o.reader("wait", 40);
				const mid = await o.reader("full");
				await o.hand.up();
				await o.reader("wait", 120);
				const after = await o.reader("full"), is = await o.moves("raw");
				const got = tool === "lasso" ? `chosen ${after.selected.length === 1 && after.selected[0] === mark ? "the mark" : after.selected.length}, strokes ${is.strokes.length - was.strokes.length}`
					: tool === "pan" ? `scrolled ${Math.round(after.scroll[1] - was.scroll[1])}, ${Math.round(after.scroll[0] - was.scroll[0])}`
					: `line ${mid.space === null ? null : Math.round(mid.space)}, text ${after.text.length - text.length} at ${[...after.text].findIndex((c, i) => c !== text[i])}, strokes ${is.strokes.length - was.strokes.length}`;
				say("tool", tool, what, where, `held ${held}`, got, `lock ${was.box.locked}->${is.box.locked} bin ${is.bin - was.bin}`);
				if (where === "beside") ref = got;
				else if (!alike(got, ref)) wrong.push(`${where}: ${got}; beside it: ${ref}`);
				if (is.box.locked !== was.box.locked || is.bin !== was.bin) wrong.push(`${where}: a button was pressed`);
				if (tool === "lasso") { await o.reader("clearSelection"); await o.moves("back", what); await o.reader("undo"); }
				else { await o.moves("back", what); if (after.text !== text) await o.reader("undo"); }
				await o.reader("wait", 60);
			}
		});
		expect(wrong).toEqual([]);
	}, 90_000);
});

const HELD_MAX_MS = 450;
const LATE_MS = Number(process.env.READER_LATE_MS ?? 0);

describe("a second contact while one is held on a button", () => {
	it.each((["lock", "bin"] as const).flatMap((key) => (["goes on", "lifts still"] as const).map((then) => [key, then] as const)))("a pen on the %s, a finger lands on the page and lifts, the pen %s", async (key, then) => {
		await open({ infinite: true }, "pen", async (o) => {
			await o.reader("bring");
			const from = await startOf(o, key), was = await o.moves("raw"), pane = await o.reader("paneBox");
			await o.hand.down(from);
			await o.hand.touch("touchStart", [[pane.l + 120, pane.t + 640]]);
			const mid = await o.moves("now");
			await o.hand.touch("touchEnd", []);
			if (then === "goes on") await o.hand.move(plus(from, [-60, 40]), 4);
			await o.hand.up();
			await o.reader("wait", 900);
			const is = await o.moves("raw");
			say("second contact", `pen on the ${key}, finger on the page, pen ${then}`, mid, `strokes ${fresh(is, was).length} note ${is.note - was.note}`, `lock ${was.box.locked}->${is.box.locked} bin ${is.bin - was.bin}`, "scrolled", less(is.scroll, was.scroll));
			const press = then === "lifts still";
			expect([fresh(is, was).length, is.note - was.note, is.box.locked, is.bin - was.bin]).toEqual([press ? 0 : 1, 0, press && key === "lock", press && key === "bin" ? 1 : 0]);
		}, true);
	}, 60_000);

	it.each(["lock", "bin", "beside"] as const)("a finger that inks on the %s, a second one lands and both spread: nothing is written or pressed", async (where) => {
		await open({ infinite: false }, "finger", async (o) => {
			await o.reader("bring");
			const from = await startOf(o, where), two = plus(from, [-200, 120]), was = await o.moves("raw");
			await o.hand.down(from);
			await o.hand.touch("touchStart", [from, two]);
			const mid = await o.moves("now");
			for (let i = 1; i <= 8; i++) await o.hand.touch("touchMove", [plus(from, [i * 2, -i]), plus(two, [-i * 4, i * 3])]);
			await o.hand.touch("touchEnd", []);
			await o.reader("wait", 900);
			const is = await o.moves("raw");
			say("second contact", `two fingers, the first on the ${where}`, mid, `strokes ${fresh(is, was).length} note ${is.note - was.note}`, `lock ${was.box.locked}->${is.box.locked} bin ${is.bin - was.bin}`, `zoom ${was.k}->${is.k}`);
			expect([fresh(is, was).length, is.note - was.note, is.box.locked, is.bin - was.bin]).toEqual([0, 0, false, 0]);
		});
	}, 60_000);

	it.each(["lock", "bin"] as const)("a pen held on the %s, a second pen comes down on the other button and lifts: it presses nothing, the first presses once", async (key) => {
		const slow: number[] = [];
		while (slow.length < 3) {
			let held = 0;
			await open({ infinite: true }, "pen", async (o) => {
				await o.reader("bring");
				const from = await startOf(o, key), other = await startOf(o, key === "lock" ? "bin" : "lock"), was = await o.moves("raw");
				await o.reader("seen");
				await o.hand.down(from);
				await o.erase("down", [other], "pen");
				const mid = await o.moves("now");
				await o.erase("up", "pointerup", 5);
				const between = await o.moves("raw");
				if (LATE_MS > 0) await o.reader("wait", LATE_MS);
				await o.hand.up();
				await o.reader("wait", 900);
				const is = await o.moves("raw"), seen = await o.reader("seen");
				const time = (type: string, first: boolean): number => seen.find((e) => e.type === type && e.trusted === first)?.t ?? NaN;
				held = time("pointerup", true) - time("pointerdown", true);
				say("second contact", `two pens, the first on the ${key}`, mid, `after the second's lift: lock ${between.box.locked} bin ${between.bin - was.bin}`, `after the first's: lock ${is.box.locked} bin ${is.bin - was.bin}`, `strokes ${fresh(is, was).length} note ${is.note - was.note}`, `the first down ${Math.round(held)} ms, ${Math.round(time("pointerup", true) - time("pointerup", false))} of them after the second's lift`);
				expect(held, "premise: the page saw the first pen land and lift").toBeGreaterThan(0);
				if (held > HELD_MAX_MS) return;
				expect([fresh(is, was).length, is.note - was.note]).toEqual([0, 0]);
				expect(key === "lock" ? [between.bin - was.bin, is.bin - was.bin] : [between.box.locked, is.box.locked], "the second pen's button").toEqual(key === "lock" ? [0, 0] : [false, false]);
			});
			if (held <= HELD_MAX_MS) return;
			slow.push(Math.round(held));
		}
		throw new Error(`too slow a machine: ${slow.join(", ")} ms`);
	}, 180_000);
});

describe("the capture is taken from a contact held on a button", () => {
	it.each((["pen", "mouse", "finger"] as const).flatMap((dev) => (["lock", "bin"] as const).map((key) => [dev, key] as const)))("%s on the %s: nothing is pressed or written while it is still down", async (dev, key) => {
		await open({ infinite: dev !== "finger" }, dev, async (o) => {
			await o.reader("bring");
			const from = await startOf(o, key), was = await o.moves("raw");
			await o.hand.down(from);
			await o.hand.jump(plus(from, [1, 0]));
			await o.reader("seen");
			const mid = await o.moves("now"), id = await o.reader("loseCapture");
			await o.hand.jump(plus(from, [2, 0]));
			await o.reader("wait", 60);
			const gone = await o.moves("raw"), types = (await o.reader("seen")).map((e) => e.type);
			await o.hand.up();
			await o.reader("wait", 900);
			const is = await o.moves("raw");
			say("capture", dev, key, mid, `id ${id}`, types.join(" "), `still down: lock ${gone.box.locked} bin ${gone.bin - was.bin}`, `lifted: lock ${is.box.locked} bin ${is.bin - was.bin}`, `strokes ${fresh(is, was).length} note ${is.note - was.note}`);
			expect([gone.box.locked, gone.bin - was.bin, fresh(gone, was).length, gone.note - was.note]).toEqual([false, 0, 0, 0]);
		});
	}, 60_000);
});

describe("the tap's 8 px on both buttons", () => {
	it.each((["mouse", "pen"] as const).flatMap((dev) => (["lock", "bin"] as const).flatMap((key) => ([[6, 2, true], [10, 5, false], [12, 3, false]] as const).map(([px, n, tap]) => [dev, key, px, n, tap] as const))))("%s on the %s, %d px in %d samples: a tap is %s", async (dev, key, px, n, tap) => {
		await open({ infinite: true }, dev, async (o) => {
			await o.reader("bring");
			const from = await startOf(o, key), was = await o.moves("raw");
			await o.hand.down(from);
			for (let i = 1; i <= n; i++) await o.hand.jump(plus(from, [(-px * i) / n, 0]));
			await o.hand.up();
			await o.reader("wait", 900);
			const is = await o.moves("raw"), pressed = key === "lock" ? is.box.locked : is.bin - was.bin === 1;
			say("tap", dev, key, `${px} px in ${n}`, `pressed ${pressed}`, `strokes ${fresh(is, was).length}`);
			expect([pressed, fresh(is, was).length, is.note - was.note]).toEqual([tap, tap ? 0 : 1, 0]);
		});
	}, 60_000);
});

describe("zoomed in, one gesture on each button and beside them", () => {
	it.each([1.5, 2.5].flatMap((zoom) => [true, false].flatMap((infinite) => (["pen", "mouse", "finger"] as const).map((dev) => [zoom, infinite, dev] as const))))("zoom %s, canvas %s, %s", async (zoom, infinite, dev) => {
		const wrong: string[] = [];
		await open({ infinite, zoom }, dev, async (o) => {
			await o.reader("bring");
			const b = await o.erase("buttons"), pane = await o.reader("paneBox"), r = (q: Rect): number[] => [q.l, q.t, q.r, q.b].map(Math.round);
			say("zoomed", `${zoom} canvas ${infinite} ${dev}`, "lock", r(b.lock), "bin", r(b.bin), "frame", r(b.frame), "pane", r(pane));
			const inside = (p: At): boolean => p[0] > pane.l && p[0] < pane.r && p[1] > pane.t && p[1] < pane.b;
			for (const where of ["beside", "bin", "lock"] as const) {
				await o.reader("bring");
				const from = await startOf(o, where, [-60 * zoom, 45 * zoom]), u0 = await o.moves("units", from), was = await o.moves("raw");
				const under = await o.moves("under", from);
				await o.hand.down(from);
				const held = await o.moves("now");
				await o.hand.move(plus(from, [-60, 40]), 4);
				await o.reader("wait", 40);
				const mid = await o.moves("now");
				await o.hand.up();
				await o.reader("wait", 120);
				const is = await o.moves("raw"), ink = fresh(is, was), pts = ink[0]?.points, first = pts ? less(pts[0]!, u0) : null;
				say("zoomed", `${zoom} canvas ${infinite} ${dev}`, where, "at", round(from), `in the pane ${inside(from)}`, `under ${under}`, held, mid, `strokes ${ink.length} note ${is.note - was.note}`, "first off (units)", round(first), "first to last (units)", pts ? round(less(pts.at(-1)!, pts[0]!)) : null, `lock ${was.box.locked}->${is.box.locked} bin ${is.bin - was.bin}`, "scrolled", round(less(is.scroll, was.scroll)));
				if (inside(from) && (ink.length !== 1 || is.note !== was.note || !first || Math.hypot(...first) > 1 || is.box.locked || is.bin !== was.bin)) wrong.push(`${where}: strokes ${ink.length}, note ${is.note - was.note}, first off ${JSON.stringify(round(first))}, lock ${is.box.locked}, bin ${is.bin - was.bin}`);
				if (ink.length || is.note !== was.note) await o.reader("undo");
			}
			for (const key of ["bin", "lock"] as const) {
				await o.reader("bring");
				const from = await startOf(o, key), was = await o.moves("raw");
				await o.hand.down(from);
				await o.hand.up();
				await o.reader("wait", 900);
				const is = await o.moves("raw"), once = key === "lock" ? is.box.locked : is.bin - was.bin === 1;
				say("zoomed", `${zoom} canvas ${infinite} ${dev}`, `tap on the ${key}`, `in the pane ${inside(from)}`, `lock ${was.box.locked}->${is.box.locked} bin ${is.bin - was.bin}`);
				if (inside(from) && !once) wrong.push(`a tap on the ${key} did not press it once`);
			}
		});
		expect(wrong).toEqual([]);
	}, 90_000);
});
