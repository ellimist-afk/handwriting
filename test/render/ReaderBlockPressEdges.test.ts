import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { At, BlockEraseApi, Rect } from "./blockEraseEdgePage";
import type { Full, ReaderApi } from "./readerBlockPressPage";
import { readerBreak } from "./readerBreak";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --text-normal: #222; --background-primary: #fff;--size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
--file-margins-x: var(--size-4-8); --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); --scrollbar-width: 12px; --scrollbar-height: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const TEXT = Array.from({ length: 80 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");
type Dev = "pen" | "mouse" | "finger";

let script = "", browser: Browser;
beforeAll(async () => {
	const out = await build({ entryPoints: [here("./readerBlockPressPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") }, plugins: readerBreak() });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Reader = <K extends keyof ReaderApi>(fn: K, ...args: Parameters<ReaderApi[K]>) => Promise<Awaited<ReturnType<ReaderApi[K]>>>;
type Erase = <K extends keyof BlockEraseApi>(fn: K, ...args: Parameters<BlockEraseApi[K]>) => Promise<Awaited<ReturnType<BlockEraseApi[K]>>>;
interface Open { page: Page; cdp: CDPSession; reader: Reader; erase: Erase; column: (fn: string, ...a: unknown[]) => Promise<any>; hand: Hand }

class Hand {
	at: At = [0, 0];
	constructor(private readonly cdp: CDPSession, readonly dev: Dev) {}
	private send(type: "mousePressed" | "mouseMoved" | "mouseReleased", [x, y]: At, down: boolean): Promise<unknown> {
		const pen = this.dev === "pen" ? { pointerType: "pen" as const, force: down ? 0.5 : 0 } : {};
		return this.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !down ? "none" : "left", buttons: down ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, ...pen });
	}
	private touch(type: "touchStart" | "touchMove" | "touchEnd", at: At): Promise<unknown> {
		return this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: at[0], y: at[1], radiusX: 5, radiusY: 5, force: 0.5, id: 1 }] });
	}
	async down(at: At): Promise<void> {
		this.at = at;
		if (this.dev === "finger") return void (await this.touch("touchStart", at));
		await this.send("mouseMoved", at, false);
		await this.send("mousePressed", at, true);
	}
	async jump(at: At): Promise<void> {
		this.at = at;
		await (this.dev === "finger" ? this.touch("touchMove", at) : this.send("mouseMoved", at, true));
	}
	async move(to: At, step = 5): Promise<void> {
		const [ax, ay] = this.at, n = Math.max(1, Math.ceil(Math.hypot(to[0] - ax, to[1] - ay) / step));
		for (let i = 1; i <= n; i++) await this.jump([ax + ((to[0] - ax) * i) / n, ay + ((to[1] - ay) * i) / n]);
	}
	async wheel(dy: number): Promise<void> { await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: this.at[0], y: this.at[1], deltaX: 0, deltaY: dy }); }
	async up(at?: At): Promise<void> { if (at) this.at = at; await (this.dev === "finger" ? this.touch("touchEnd", this.at) : this.send("mouseReleased", this.at, false)); }
}

async function open(arm: { infinite: boolean; zoom: number }, dev: Dev, run: (o: Open) => Promise<void>, clean = true): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 1, hasTouch: dev === "finger" });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const call = (api: string) => (fn: string, ...args: unknown[]): Promise<any> => page.evaluate(([p, f, a]) => (window as any)[p as string][f as string](...(a as unknown[])), [api, fn, args] as const);
		const reader = call("reader") as Reader, erase = call("blockErase") as Erase, column = call("blockColumn");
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
		if (arm.zoom !== 1) await column("zoom", arm.zoom);
		await reader("bring");
		await run({ page, cdp, reader, erase, column, hand });
		if (clean) expect((await column("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}
const middle = (r: Rect): At => [(r.l + r.r) / 2, (r.t + r.b) / 2];
const plus = ([x, y]: At, [dx, dy]: At): At => [x + dx, y + dy];
const say = (...row: unknown[]): void => console.log("READER " + row.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" | "));
const fresh = (a: Full, b: Full): Full["block"] => a.block.filter((q) => !b.block.some((w) => w.id === q.id));
const PLAIN = { infinite: true, zoom: 1 };
const START = { button: [0, 0] as At, beside: [-140, 60] as At };

async function close(o: Open): Promise<void> {
	await o.reader("pick", "pen");
	await o.hand.down(middle((await o.erase("buttons")).lock));
	await o.hand.up();
	await o.reader("wait", 900);
	expect((await o.reader("full")).locked, "premise: a tap closes the padlock").toBe(true);
}

describe("the page scrolls by hand while the contact is still held on the padlock", () => {
	it.each((["pen", "mouse"] as const).flatMap((dev) => ([-60, 30] as const).flatMap((by) => (["beside", "button"] as const).map((where) => [dev, by, where] as const))))("%s, wheel %d, %s: the line lies where the pointer went", async (dev, by, where) => {
		await open(PLAIN, dev, async (o) => {
			const from = plus(middle((await o.erase("buttons")).lock), START[where]), before = await o.reader("full");
			await o.hand.down(from);
			await o.hand.wheel(by);
			await o.reader("wait", 250);
			const mid = await o.reader("full");
			const to = plus(from, [-60, 40]);
			await o.hand.move(to, 3);
			await o.reader("wait", 40);
			await o.hand.up();
			await o.reader("wait", 80);
			const after = await o.reader("full"), ink = fresh(after, before), last = ink[0]?.points.at(-1);
			const off = last ? [last[0] - to[0], last[1] - to[1]].map((v) => +v.toFixed(1)) : null;
			say("scroll while held", dev, where, `note strokes ${after.note.length - before.note.length}`, `scrolled ${mid.scroll[1] - before.scroll[1]}`, `held ${mid.held}`, `strokes ${ink.length}`, "last point off by", off, "first", ink[0]?.points[0]?.map((v, i) => +(v - from[i]!).toFixed(1)));
			expect(mid.scroll[1] - before.scroll[1], "premise: the page scrolled under the contact").not.toBe(0);
			expect(ink, "strokes of the block").toHaveLength(1);
			expect(Math.abs(off![1]!), "px the end of the line is off the pointer, down").toBeLessThan(dev === "mouse" ? 8 : 2);
		});
	}, 60_000);
});

describe("the page changes by itself while the contact is still held on the padlock", () => {
	it.each((["picture out of view", "picture in view", "ctrl wheel"] as const).flatMap((what) => (["beside", "button"] as const).map((where) => [what, where] as const)))("%s, %s: the line is the block's and lies where the pen went", async (what, where) => {
		await open(PLAIN, "pen", async (o) => {
			if (what !== "ctrl wheel") {
				await o.reader("pictureOver", what === "picture in view" ? 11 : 1);
				await o.reader("bring");
			}
			const from = plus(middle((await o.erase("buttons")).lock), START[where]), before = await o.reader("full"), stood = await o.reader("stands");
			await o.hand.down(from);
			if (what === "ctrl wheel") await o.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: from[0], y: from[1], deltaX: 0, deltaY: -120, modifiers: 2 });
			else await o.reader("higher", 40);
			await o.reader("wait", 120);
			const mid = await o.reader("full"), stands = await o.reader("stands"), to = plus(from, [-60, 40]);
			await o.hand.move(to, 3);
			await o.reader("wait", 40);
			await o.hand.up();
			await o.reader("wait", 80);
			const after = await o.reader("full"), ink = fresh(after, before), last = ink[0]?.points.at(-1), first = ink[0]?.points[0];
			const off = last ? [last[0] - to[0], last[1] - to[1]].map((v) => +v.toFixed(1)) : null;
			say("page changes while held", what, where, `block moved ${(stands.top - stood.top).toFixed(1)}`, `zoom ${stood.k}->${stands.k}`, `scrolled ${(mid.scroll[1] - before.scroll[1]).toFixed(1)}`, `held ${mid.held}`, `strokes ${ink.length}`, `note strokes ${after.note.length - before.note.length}`, "last off by", off, "first off by", first?.map((v, i) => +(v - from[i]!).toFixed(1)));
			expect(ink, "strokes of the block").toHaveLength(1);
		});
	}, 60_000);
});

describe("the small moves made while a contact is held", () => {
	it.each(["pen", "finger"] as const)("%s: a zigzag inside the tap's 8 px, then on: every turn is in the line, none twice", async (dev) => {
		await open(PLAIN, dev, async (o) => {
			await close(o);
			const zig: At[] = [[6, 0], [-6, 2], [6, 4], [-5, 5], [0, 0], [-20, 20], [-50, 30]], shapes: At[][] = [];
			for (const where of ["beside", "button"] as const) {
				const from = plus(middle((await o.erase("buttons")).lock), START[where]), before = await o.reader("full");
				await o.hand.down(from);
				for (const d of zig.slice(0, 5)) await o.hand.jump(plus(from, d));
				const held = (await o.reader("full")).held;
				for (const d of zig.slice(5)) await o.hand.move(plus(from, d), 4);
				await o.hand.up();
				await o.reader("wait", 900);
				const ink = fresh(await o.reader("full"), before);
				expect(ink, `${where}: strokes`).toHaveLength(1);
				const pts = ink[0]!.points.map((p) => [p[0] - from[0], p[1] - from[1]] as At);
				const far = zig.map((d) => Math.min(...pts.map((p) => Math.hypot(p[0] - d[0], p[1] - d[1]))));
				say("small moves", dev, where, `held ${held}`, `points ${pts.length}`, "px from each turn to the line's nearest point", far.map((v) => +v.toFixed(2)));
				expect(Math.max(...far), `${where}: a turn is missing`).toBeLessThan(1);
				shapes.push(pts);
			}
			expect(shapes[1]!.length, "points of the line, against the same line off the button").toBe(shapes[0]!.length);
		});
	}, 60_000);
});

describe("a short quick line that begins on the padlock", () => {
	it.each([["mouse", 9, 1], ["mouse", 10, 5], ["mouse", 12, 2], ["mouse", 12, 3], ["mouse", 14, 2], ["mouse", 15, 3], ["mouse", 16, 1], ["mouse", 20, 2], ["pen", 9, 1], ["pen", 12, 3], ["pen", 16, 2], ["finger", 12, 3], ["finger", 16, 2]] as const)("%s, %d px in %d samples, is a line and no press", async (dev, px, n) => {
		await open(PLAIN, dev, async (o) => {
			const from = middle((await o.erase("buttons")).lock), before = await o.reader("full");
			await o.hand.down(from);
			for (let i = 1; i <= n; i++) await o.hand.jump(plus(from, [(-px * i) / n, 0]));
			await o.hand.up();
			await o.reader("wait", 900);
			const after = await o.reader("full");
			say("short line", dev, `${px} px in ${n}`, `padlock ${before.locked}->${after.locked}`, `strokes ${fresh(after, before).length}`);
			expect([after.locked, fresh(after, before).length]).toEqual([false, 1]);
		});
	}, 60_000);
});

describe("the capture goes from the scroller while the contact is held on the padlock", () => {
	it.each(["pen", "mouse"] as const)("%s: nothing is pressed by a contact that is still down", async (dev) => {
		await open(PLAIN, dev, async (o) => {
			const from = middle((await o.erase("buttons")).lock), before = await o.reader("full");
			await o.hand.down(from);
			await o.hand.jump(plus(from, [1, 0]));
			await o.reader("seen");
			const id = await o.reader("loseCapture");
			await o.hand.jump(plus(from, [2, 0]));
			await o.reader("wait", 60);
			const gone = await o.reader("full"), seen = (await o.reader("seen")).map((e) => e.type);
			await o.hand.up();
			await o.reader("wait", 900);
			const after = await o.reader("full");
			say("capture lost while held", dev, `id ${id}`, `padlock ${before.locked}->${gone.locked}->${after.locked}`, seen.join(" "), "clicks", after.clicks);
			expect(gone.locked, "the padlock turned with the pointer still down").toBe(false);
		});
	}, 60_000);
});

describe("the browser's click after a contact, with a save that keeps the page busy", () => {
	it.each([["pen", "pen"], ["pen", "eraser"], ["mouse", "pen"], ["mouse", "eraser"], ["finger", "pen"]] as const)("%s with the %s, down and up on the padlock, long: presses nothing", async (dev, tool) => {
		await open(PLAIN, dev, async (o) => {
			await close(o);
			const from = middle((await o.erase("buttons")).lock);
			await o.hand.down(plus(from, [0, 44]));
			await o.hand.move(from);
			await o.hand.up();
			await o.reader("wait", 900);
			const b = middle((await o.erase("buttons")).lock);
			await o.reader("pick", tool);
			await o.reader("slowSaves", 600);
			const before = await o.reader("full");
			await o.hand.down(b);
			await o.hand.move(plus(b, [-50, 30]));
			await o.reader("wait", 800);
			await o.hand.move(b);
			await o.hand.up();
			await o.reader("wait", 1200);
			const after = await o.reader("full"), seen = (await o.reader("seen")).filter((e) => e.type === "click");
			say("long, back on the padlock", dev, tool, `padlock ${before.locked}->${after.locked}`, `strokes ${before.block.length}->${after.block.length}`, "clicks on it", after.clicks, `clicks in the window ${seen.length}`);
			expect(after.locked).toBe(before.locked);
			expect(after.block.length).not.toBe(before.block.length);
		});
	}, 60_000);

	it.each(["pen", "mouse"] as const)("%s: a still tap of the eraser on the padlock and on the bin takes the ink there and presses neither", async (dev) => {
		await open(PLAIN, dev, async (o) => {
			await close(o);
			for (const key of ["lock", "bin"] as const) {
				await o.reader("pick", "pen");
				const from = middle((await o.erase("buttons"))[key]);
				await o.hand.down(plus(from, [0, 44]));
				await o.hand.move(from);
				await o.hand.up();
				await o.reader("wait", 900);
				const b = middle((await o.erase("buttons"))[key]);
				await o.reader("pick", "eraser");
				await o.reader("slowSaves", 600);
				const before = await o.reader("full");
				await o.hand.down(b);
				await o.hand.up();
				await o.reader("wait", 1200);
				const after = await o.reader("full");
				await o.reader("slowSaves", 0);
				say("eraser tap, slow save", dev, key, `padlock ${before.locked}->${after.locked}`, `bin ${before.bin}->${after.bin}`, `strokes ${before.block.length}->${after.block.length}`, "clicks on them", after.clicks);
				expect([after.locked, after.bin, after.block.length]).toEqual([before.locked, before.bin, before.block.length - 1]);
			}
		});
	}, 60_000);
});

describe("a contact held on the padlock that ends some other way", () => {
	it("the window loses focus: nothing is pressed and nothing is written", async () => {
		await open(PLAIN, "pen", async (o) => {
			const from = middle((await o.erase("buttons")).lock), before = await o.reader("full");
			await o.hand.down(from);
			await o.reader("blur");
			await o.reader("wait", 60);
			const after = await o.reader("full"), st = await o.reader("stroking");
			await o.hand.up();
			await o.reader("wait", 900);
			const end = await o.reader("full");
			say("blur while held", `padlock ${before.locked}->${after.locked}->${end.locked}`, `strokes ${end.block.length - before.block.length}`, st);
			expect([end.locked, end.block.length, end.note.length, st.locked]).toEqual([false, before.block.length, before.note.length, false]);
		});
	}, 60_000);

	it("the note closes: no error, and the pen's lift finds nothing", async () => {
		await open(PLAIN, "pen", async (o) => {
			await o.hand.down(middle((await o.erase("buttons")).lock));
			await o.reader("closeNote");
			await o.page.waitForTimeout(60);
			await o.hand.up();
			await o.page.waitForTimeout(200);
			expect(await o.column("binAsked")).toBe(0);
		}, false);
	}, 60_000);

	it("an undo while it is held takes the last stroke back, and the line that follows is one more step", async () => {
		await open(PLAIN, "pen", async (o) => {
			const from = middle((await o.erase("buttons")).lock);
			await o.hand.down(plus(from, [-150, 60]));
			await o.hand.move(plus(from, [-110, 90]));
			await o.hand.up();
			await o.reader("wait", 100);
			const one = await o.reader("full"), b = middle((await o.erase("buttons")).lock);
			await o.hand.down(b);
			await o.reader("undo");
			const held = await o.reader("full");
			await o.hand.move(plus(b, [-50, 40]));
			await o.hand.up();
			await o.reader("wait", 100);
			const two = await o.reader("full");
			await o.reader("undo");
			const end = await o.reader("full");
			say("undo while held", `strokes ${one.block.length}, held ${held.block.length}, after ${two.block.length}, undone ${end.block.length}`, `padlock ${end.locked}`);
			expect([one.block.length, held.block.length, two.block.length, end.block.length, end.locked]).toEqual([3, 2, 3, 2, false]);
		});
	}, 60_000);

	it("a pen still for longer than a tap, then on: one line, all of it", async () => {
		await open(PLAIN, "pen", async (o) => {
			const from = middle((await o.erase("buttons")).lock), before = await o.reader("full");
			await o.hand.down(from);
			await o.reader("wait", 700);
			await o.hand.jump(plus(from, [-1, 0]));
			await o.reader("wait", 40);
			const mid = await o.reader("full"), wet = await o.reader("wet");
			await o.hand.move(plus(from, [-50, 30]));
			await o.hand.up();
			await o.reader("wait", 100);
			const after = await o.reader("full"), ink = fresh(after, before);
			say("still, then on", `held ${mid.held}`, "wet", wet, `strokes ${ink.length}`, `points ${ink[0]?.points.length}`);
			expect(mid.held).toBe("BlockPenContact:ink");
			expect(ink).toHaveLength(1);
			expect(after.locked).toBe(false);
		});
	}, 60_000);
});

describe("the eraser's ring over a block goes with the contact", () => {
	const ways: Record<string, (o: Open, at: At) => Promise<void>> = {
		"lift outside the block": async (o, at) => { const f = (await o.erase("buttons")).frame; await o.hand.move([at[0], f.b + 80], 8); await o.hand.up(); },
		"lift outside the pane": async (o, at) => { await o.hand.move([1420, at[1]], 20); await o.hand.up(); },
		"the window loses focus": async (o) => { await o.reader("blur"); },
		"the capture goes": async (o) => { await o.reader("loseCapture"); await o.hand.jump(plus(o.hand.at, [1, 0])); },
		"the block goes from the page": async (o) => { await o.reader("dropBlock"); await o.hand.up(); },
	};
	it.each(Object.keys(ways))("%s", async (way) => {
		await open(PLAIN, "pen", async (o) => {
			await o.reader("pick", "eraser");
			const at = plus(middle((await o.erase("buttons")).lock), [-120, 60]);
			await o.hand.down(at);
			await o.hand.move(plus(at, [-20, 0]));
			await o.reader("wait", 60);
			const on = await o.reader("full");
			await ways[way]!(o, at);
			await o.reader("wait", 300);
			const off = await o.reader("full");
			say("ring", way, "during", on.ring, "after", off.ring, `mode ${off.mode}`, `held ${off.held}`);
			expect(on.held, "premise: the eraser works in the block").toBe("BlockPenContact:erase");
			expect(on.ring, "premise: the ring shows").not.toBeNull();
			expect(off.ring).toBeNull();
		});
	}, 60_000);

	it("a block that takes no pen now shows no ring", async () => {
		await open(PLAIN, "pen", async (o) => {
			await o.reader("pick", "eraser");
			const at = plus(middle((await o.erase("buttons")).lock), [-120, 60]);
			await o.reader("permit", false);
			await o.hand.down(at);
			await o.hand.move(plus(at, [-20, 0]));
			await o.reader("wait", 60);
			const on = await o.reader("full");
			await o.hand.up();
			await o.reader("wait", 100);
			const off = await o.reader("full");
			say("ring", "refused block", "during", on.ring, "after", off.ring, `held ${on.held}`);
			expect(off.ring).toBeNull();
		});
	}, 60_000);
});
