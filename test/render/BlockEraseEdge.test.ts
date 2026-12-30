import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import type { At, BlockEraseApi, Rect, Took } from "./blockEraseEdgePage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { countInk, decodePng, type Decoded } from "./pngInk";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const MINIMAL_CSS = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --text-normal: #222; --background-primary: #fff;--size-4-2: 8px; --size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --size-4-12: 48px;
--file-margins-x: var(--size-4-8); --file-margins-y: var(--size-4-8); --file-margins: var(--file-margins-y) var(--file-margins-x); --scrollbar-width: 12px; --scrollbar-height: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const TEXT = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");

interface Arm { name: string; theme: "Minimal" | "default"; infinite: boolean; font: number; zoom: number; paneW: number }
const REPORT: Arm = { name: "text at 62.5 percent, Minimal, Infinite canvas on", theme: "Minimal", infinite: true, font: 10, zoom: 1, paneW: 1096 };
const FULL: Arm = { name: "full size, Minimal, Infinite canvas on", theme: "Minimal", infinite: true, font: 16, zoom: 1, paneW: 1400 };
const ZOOMED: Arm = { name: "note zoomed to 62.5 percent, Obsidian's theme, Infinite canvas off", theme: "default", infinite: false, font: 16, zoom: 0.625, paneW: 1400 };

let script = "", browser: Browser;
beforeAll(async () => {
	const out = await build({ entryPoints: [here("./blockEraseEdgePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Column = <K extends keyof BlockColumnApi>(fn: K, ...args: unknown[]) => Promise<any>;
type Erase = <K extends keyof BlockEraseApi>(fn: K, ...args: Parameters<BlockEraseApi[K]>) => Promise<Awaited<ReturnType<BlockEraseApi[K]>>>;
interface Open { page: Page; column: Column; erase: Erase }

async function note(arm: Arm, run: (o: Open) => Promise<void>, text = TEXT): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light${arm.theme === "Minimal" ? " minimal-theme" : ""}"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css + (arm.theme === "Minimal" ? MINIMAL_CSS : "") });
		await page.addScriptTag({ content: script });
		const column: Column = (fn, ...args) => page.evaluate(([f, a]) => (window as any).blockColumn[f as string](...(a as unknown[])), [fn, args] as const);
		const erase: Erase = (fn, ...args) => page.evaluate(([f, a]) => (window as any).blockErase[f as string](...(a as unknown[])), [fn, args] as const) as Promise<any>;
		await column("mount", { text, readable: true, paneW: arm.paneW, infinite: arm.infinite });
		await column("insert", 7);
		if (arm.font !== 16) await column("fontSize", arm.font);
		if (arm.zoom !== 1) await column("zoom", arm.zoom);
		for (const [v0, v1] of [[30, 62], [100, 133]] as const) expect(added(await erase("letter", 100, 140, v0, v1)), "premise: the letter is the block's").toHaveLength(1);
		await run({ page, column, erase });
		expect((await column("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}
const middle = (r: Rect): At => [(r.l + r.r) / 2, (r.t + r.b) / 2];
const added = (t: Took) => t.after.block.filter((s) => !t.before.block.some((b) => b.id === s.id));
const off = ([ax, ay]: At, [bx, by]: At): number => Math.hypot(ax - bx, ay - by);
function changed(a: Decoded, b: Decoded): number {
	let x0 = Infinity, x1 = -Infinity;
	for (let i = 0; i < a.px.length; i++) if (Math.abs(a.px[i]! - b.px[i]!) > 40) {
		const x = Math.floor(i / a.channels) % a.width;
		x0 = Math.min(x0, x);
		x1 = Math.max(x1, x);
	}
	return x1 < x0 ? 0 : x1 - x0 + 1;
}
async function locked({ erase }: Open): Promise<void> {
	const tap = await erase("contact", [middle((await erase("buttons")).lock)], "pen");
	expect([tap.before.locked, tap.after.locked], "premise: a tap on the padlock closes it").toEqual([false, true]);
}
function notPressed(t: Took): void {
	expect.soft(t.after.locked, "the size lock turned").toBe(t.before.locked);
	expect.soft(t.after.binAsked, "questions to remove the block").toBe(t.before.binAsked);
	expect.soft(t.after.note, "the note's own ink").toEqual(t.before.note);
}
const BUTTONS = [["the padlock", "lock"], ["the bin", "bin"]] as const;

describe.each([REPORT, FULL, ZOOMED])("$name", (arm) => {
	it.each(BUTTONS)("the eraser put down on %s erases the ink under it from its first point, and presses nothing", async (_, key) => {
		await note(arm, async (o) => {
			await locked(o);
			const b = (await o.erase("buttons"))[key], [x, y] = middle(b);
			const ink = added(await o.erase("contact", [[x, b.b + 8], [x, y], [x + 4, y - 4]], "pen"));
			expect(ink, "premise: a stroke that runs up under the button").toHaveLength(1);
			const t = await o.erase("contact", [[x, y], [x + 1, y]], "eraser");
			expect.soft(t.after.block.map((s) => s.id), "the stroke under the button is still there").not.toContain(ink[0]!.id);
			expect.soft(t.after.block, "the other strokes").toHaveLength(2);
			expect.soft(t.after.width, "the block's width").toBe(t.before.width);
			notPressed(t);
		});
	}, 60_000);

	it.each(BUTTONS)("a pen stroke that starts on %s is ink of the block from its first point, seen while the pen is down", async (_, key) => {
		await note(arm, async (o) => {
			const from = middle((await o.erase("buttons"))[key]), to: At = [from[0] - 36, from[1] + 30];
			await o.erase("down", [from, [from[0] - 4, from[1] + 24], to], "pen");
			const seen = countInk(decodePng(await o.page.screenshot({ clip: { x: from[0] - 45, y: from[1] - 10, width: 60, height: 60 } })), "red");
			const t = await o.erase("up"), ink = added(t);
			expect.soft(seen.y0, "the line's top while the pen was down, 10 px below the clip's").toBeLessThan(13);
			expect.soft(ink, "strokes of the block").toHaveLength(1);
			if (ink[0]) {
				expect.soft(off(ink[0].from, from), "px from where the pen came down to the stroke's first point").toBeLessThan(1.5);
				expect.soft(off(ink[0].to, to), "px from where it lifted to the last").toBeLessThan(1.5);
			}
			notPressed(t);
		});
	}, 60_000);

	it("the eraser's ring is on the screen over the block, as wide as what it takes, and gone at the lift", async () => {
		await note(arm, async (o) => {
			const R = 12, [x, top] = await o.erase("at", 40, 40), [, foot] = await o.erase("at", 40, 150), y = (top + foot) / 2;
			await o.erase("eraser", { radius: R });
			const [ink] = added(await o.erase("contact", [[x, top], [x, foot]], "pen"));
			const beside: At = [x + R + 6, y], clip = { x: beside[0] - R - 4, y: y - R - 4, width: 2 * R + 8, height: 2 * R + 8 };
			const bare = decodePng(await o.page.screenshot({ clip }));
			await o.erase("down", [[beside[0], y - 9], beside], "eraser");
			const drawn = changed(bare, decodePng(await o.page.screenshot({ clip }))), miss = await o.erase("up");
			expect.soft(miss.ring?.wide, "the ring's width in px").toBeCloseTo(2 * R, 0);
			expect.soft(miss.ring?.off, "px from the pen to the ring's middle").toBeLessThan(1);
			expect.soft(drawn, "px the ring changes on the screen, across").toBeGreaterThan(2 * R - 3);
			expect.soft(drawn).toBeLessThan(2 * R + 4);
			expect.soft(miss.ringAfter, "the ring after the lift").toBeNull();
			expect.soft(miss.after.block, "a stroke just outside the ring is taken").toEqual(miss.before.block);
			const take = await o.erase("contact", [[x + R - 1.5, y]], "eraser");
			expect.soft(take.after.block.map((s) => s.id), "a stroke just inside the ring stays").not.toContain(ink!.id);
			expect.soft([take.ring === null, take.ringAfter], "the ring of an eraser that only touches").toEqual([false, null]);
		});
	}, 60_000);

	it("a recording says of each contact what took it, on which button it came down, and where the block's frame is", async () => {
		await note(arm, async (o) => {
			await locked(o);
			expect(await o.erase("contactRows"), "rows with recording off").toEqual([]);
			await o.erase("record");
			const { lock, bin, frame } = await o.erase("buttons"), L = middle(lock), B = middle(bin);
			await o.erase("contact", [L], "eraser");
			await o.erase("contact", [B, [B[0] - 30, B[1] + 40]], "pen");
			await o.erase("contact", [L], "pen");
			const open = (await o.erase("buttons")).frame, under: At = [open.l + 60, open.b + 40];
			await o.erase("contact", [under], "eraser");
			const rows = await o.erase("contactRows"), box = /^(.*) x=(\S+) y=(\S+) \[block l=(\S+) t=(\S+) r=(\S+) b=(\S+) (\w+)\]$/;
			const read = rows.map((r) => box.exec(r) ?? [r]), on = arm.infinite ? "on" : "off";
			expect(read.map((m) => `${m[1]}, ${m[8]}`)).toEqual([
				`took=block-erase button=lock infinite=${on}, locked`,
				`took=button-held button=bin infinite=${on}, locked`,
				`took=block-ink button=bin infinite=${on}, locked`,
				`took=button-held button=lock infinite=${on}, locked`,
				`took=button-pressed button=lock infinite=${on}, locked`,
				`took=note-erase button=none infinite=${on}, open`,
			]);
			for (const [i, at] of [L, B, B, L, L, under].entries()) {
				const f = i < 5 ? frame : open, got = read[i]!.slice(2, 8).map(Number), [x, y, l, t, r, b] = [...at, f.l, f.t, f.r, f.b].map((v, k) => Math.abs(v - got[k]!));
				expect(Math.max(x!, y!, l!, t!), `px the numbers of row ${i} are off: ${rows[i]}`).toBeLessThan(0.06);
				expect(Math.max(r!, b!), `px the right or bottom edge of row ${i} is off: ${rows[i]}`).toBeLessThan(0.6);
			}
		});
	}, 60_000);
});

describe("what else comes down on the buttons", () => {
	it("an open block widens for a stroke that starts on its padlock as for one that starts just under it", async () => {
		const widths: number[] = [];
		for (const under of [false, true]) await note(REPORT, async (o) => {
			const b = (await o.erase("buttons")).lock, x = middle(b)[0], y = b.b + 3;
			const t = await o.erase("contact", under ? [[x, y], [x + 22, y + 6]] : [middle(b), [x, y], [x + 22, y + 6]], "pen");
			expect(added(t), "strokes of the block").toHaveLength(1);
			expect(t.after.locked, "the lock closed under the pen").toBe(false);
			expect(t.after.width, "the block's width").toBeGreaterThan(t.before.width);
			widths.push(t.after.width);
		});
		expect(widths[0]).toBeCloseTo(widths[1]!, 1);
	}, 90_000);

	it("an eraser that takes away only what it touches cuts the stroke under the padlock", async () => {
		await note(REPORT, async (o) => {
			await locked(o);
			await o.erase("eraser", { pixel: true, radius: 6 });
			const b = (await o.erase("buttons")).lock, [x, y] = middle(b);
			const ink = added(await o.erase("contact", [[x, b.b + 30], [x, b.t + 4]], "pen")), t = await o.erase("contact", [[x, y], [x + 1, y]], "eraser");
			expect.soft(t.after.block.map((s) => s.id), "the whole stroke is still there").not.toContain(ink[0]!.id);
			expect.soft(added(t).length, "the pieces left of it").toBeGreaterThan(0);
			notPressed(t);
		});
	}, 60_000);

	it("a highlighter line that starts on the padlock is the block's", async () => {
		await note(REPORT, async (o) => {
			const from = middle((await o.erase("buttons")).lock), t = await o.erase("contact", [from, [from[0] - 40, from[1] + 20]], "highlighter"), [ink] = added(t);
			expect.soft(ink?.tool).toBe("highlighter");
			expect.soft(ink ? off(ink.from, from) : null, "px from where it came down to its first point").toBeLessThan(1.5);
			notPressed(t);
		});
	}, 60_000);

	it("a loop drawn with the side button held, begun on the bin, chooses the ink in it", async () => {
		await note(REPORT, async (o) => {
			await locked(o);
			const b = (await o.erase("buttons")).bin, [x, y] = middle(b);
			const [ink] = added(await o.erase("contact", [[x - 30, b.b + 14], [x - 18, b.b + 22]], "pen"));
			const t = await o.erase("contact", [[x, y], [x + 6, b.b + 40], [x - 50, b.b + 40], [x - 50, y], [x - 2, y - 2]], "side button");
			expect.soft(t.after.selected, "the chosen strokes").toEqual([ink!.id]);
			expect.soft(added(t), "a loop is no ink").toEqual([]);
			notPressed(t);
		});
	}, 60_000);

	it("a short tap of the pen, its hand not quite still, presses the padlock at the lift and nothing else", async () => {
		await note(REPORT, async (o) => {
			const b = await o.erase("buttons"), from = middle(b.lock);
			await o.erase("contact", [[b.frame.l + 60, b.frame.t - 30], [b.frame.l + 90, b.frame.t - 22]], "pen");
			const [mine] = (await o.erase("state")).note;
			await o.erase("select", [mine!]);
			const held = await o.erase("down", [from, [from[0] + 3, from[1] + 2]], "pen");
			expect.soft(held.state.locked, "pressed before the lift").toBe(false);
			const t = await o.erase("up");
			expect(t.after.locked, "pressed at the lift").toBe(true);
			expect(added(t), "a dot").toEqual([]);
			expect(t.after.note).toEqual([mine]);
			expect(t.after.selected, "what was chosen before the tap").toEqual([mine]);
		});
	}, 60_000);

	it("a pen that stays on the padlock longer than a tap leaves its dot, as anywhere else, and presses nothing", async () => {
		await note(REPORT, async (o) => {
			const from = middle((await o.erase("buttons")).lock), t = await o.erase("contact", [from], "pen", 560), ink = added(t);
			expect.soft(ink, "the dot").toHaveLength(1);
			if (ink[0]) expect.soft(off(ink[0].from, from)).toBeLessThan(1.5);
			notPressed(t);
		});
	}, 60_000);

	it("a pen the system takes away from the bin before its lift presses nothing and leaves nothing", async () => {
		await note(REPORT, async (o) => {
			await o.erase("down", [middle((await o.erase("buttons")).bin)], "pen");
			const t = await o.erase("up", "pointercancel");
			expect.soft(added(t)).toEqual([]);
			notPressed(t);
		});
	}, 60_000);

	it.each(BUTTONS)("a mouse that draws, away from %s and back onto it, draws; the click the browser makes of it presses nothing", async (_, key) => {
		await note(REPORT, async (o) => {
			await o.erase("mouseInk", true);
			const before = await o.erase("state"), [x, y] = middle((await o.erase("buttons"))[key]);
			await o.page.mouse.move(x, y);
			await o.page.mouse.down();
			await o.page.mouse.move(x - 60, y + 30, { steps: 12 });
			await o.page.mouse.move(x - 2, y + 2, { steps: 12 });
			await o.page.mouse.up();
			const after = await o.erase("settled");
			expect.soft(after.block, "strokes of the block").toHaveLength(before.block.length + 1);
			notPressed({ before, after, ring: null, ringAfter: null });
		});
	}, 60_000);

	it("a loop held on the bin while the page is scrolled chooses the ink it then goes round on the screen", async () => {
		await note(REPORT, async (o) => {
			await locked(o);
			const b = (await o.erase("buttons")).bin, [x, y] = middle(b), up = 50;
			const [ink] = added(await o.erase("contact", [[x - 30, b.b + 14], [x - 18, b.b + 22]], "pen"));
			await o.erase("down", [[x, y]], "side button");
			await o.erase("scroll", up);
			await o.erase("on", [[x, y], [x + 6, b.b + 40 - up], [x - 50, b.b + 40 - up], [x - 50, y - up], [x - 2, y - 2 - up]]);
			const t = await o.erase("up");
			expect.soft(t.after.selected, "the chosen strokes").toEqual([ink!.id]);
			expect.soft(added(t), "a loop is no ink").toEqual([]);
			notPressed(t);
		});
	}, 60_000);

	it("chosen ink is moved by a pen held on the padlock over it while the page moves, as by one beside the padlock", async () => {
		const moved: At[] = [];
		for (const button of [true, false]) await note(REPORT, async (o) => {
			await locked(o);
			const [x, y] = middle((await o.erase("buttons")).lock), all: At[] = [[x + 18, y + 55], [x - 65, y + 55], [x - 65, y - 14], [x + 18, y - 14], [x + 18, y + 50]];
			const [ink] = added(await o.erase("contact", [[x + 10, y + 40], [x - 45, y - 8]], "pen"));
			expect((await o.erase("contact", all, "side button")).after.selected, "premise: the stroke over the padlock is chosen").toEqual([ink!.id]);
			const from: At = button ? [x, y] : [x + 5, y + 30];
			await o.erase("down", [from], "pen");
			await o.erase("higher", 40);
			const was = (await o.erase("state")).block.find((s) => s.id === ink!.id)!;
			await o.erase("on", [from, [from[0] - 60, from[1] + 50]]);
			const t = await o.erase("up"), now = t.after.block.find((s) => s.id === ink!.id)!;
			expect.soft(added(t), "ink drawn by it").toEqual([]);
			notPressed(t);
			moved.push([now.from[0] - was.from[0], now.from[1] - was.from[1]]);
		}, ["[picture]", TEXT].join("\n"));
		for (const [dx, dy] of moved) {
			expect.soft(dx, "px it went across").toBeCloseTo(-60, 0);
			expect.soft(dy, "px it went down").toBeCloseTo(50, 0);
		}
	}, 90_000);

	it.each([["on the padlock", true], ["beside it", false]] as const)("a pan put down %s of a note that still opens takes the page: the place it was last seen at waits no more", async (_, button) => {
		await note({ ...FULL, infinite: false }, async (o) => {
			const [x, y] = middle((await o.erase("buttons")).lock), beside: At = [x - 140, y + 60], from: At = button ? [x, y] : beside;
			await o.erase("contact", [beside], "pan");
			await o.erase("opening");
			await o.erase("settled");
			expect(await o.erase("waits"), "premise: nothing but the pan takes the page").toBe(true);
			await o.erase("down", [from], "pan", 560);
			await o.erase("on", [from, [from[0], from[1] + 1]]);
			expect(await o.erase("waits")).toBe(false);
			notPressed(await o.erase("up"));
		});
	}, 60_000);

	it.each(BUTTONS)("a contact held on %s holds the block's layout, and holds it no more once it has ended, whichever way", async (_, key) => {
		await note(FULL, async (o) => {
			const zoom = async (w: number): Promise<number> => (await o.column("paneWidth", w)).layout.zoom;
			for (const way of await o.erase("ways")) {
				expect.soft(await o.erase("held", middle((await o.erase("buttons"))[key]), way), `${way}: the block counts a contact as down while it is held, and after`).toEqual([true, false]);
				const wide = await zoom(1400), narrow = await zoom(700);
				expect.soft(narrow, `${way}: the layout in a narrower pane after it`).toBeLessThan(wide - 0.05);
				expect.soft(await zoom(1400), `${way}: and in the pane as it was`).toBeCloseTo(wide, 2);
			}
		});
	}, 90_000);

	it.each(BUTTONS.flatMap(([name, key]) => ([[560, 1400], [1400, 560]] as const).map(([a, b]) => [name, key, a, b] as const)))("a line held on %s (%s) while the pane goes from %d to %d px is the block's, from where the pen came down", async (_, key, a, b) => {
		await note({ ...FULL, theme: "default" }, async (o) => {
			await locked(o);
			if (a !== 1400) await o.column("paneWidth", a);
			const from = middle((await o.erase("buttons"))[key]);
			await o.erase("down", [from], "pen");
			await o.column("paneWidth", b);
			await o.erase("on", [from, [from[0] - 60, from[1] + 40]]);
			const t = await o.erase("up"), ink = added(t);
			expect(ink, "strokes of the block").toHaveLength(1);
			notPressed(t);
			await o.column("paneWidth", a);
			const back = (await o.erase("settled")).block.find((s) => s.id === ink[0]!.id)!;
			expect(off(back.from, from), "px from where the pen came down to the stroke's first point").toBeLessThan(1.5);
		});
	}, 60_000);

	it("Pen only: a line held on the padlock while the pane gets so narrow that the strip along its edge comes there is ink, as beside the padlock", async () => {
		for (const button of [false, true]) await note({ ...FULL, theme: "default" }, async (o) => {
			await locked(o);
			await o.erase("penOnly", true);
			const [x, y] = middle((await o.erase("buttons")).lock), from: At = button ? [x, y] : [x, y + 60];
			await o.erase("down", [from], "pen");
			await o.column("paneWidth", Math.round(x) + 24);
			await o.erase("on", [from, [from[0] - 60, from[1] + 40]]);
			const t = await o.erase("up");
			expect.soft(added(t), `strokes of the block, begun ${button ? "on" : "beside"} the padlock`).toHaveLength(1);
			notPressed(t);
		});
	}, 60_000);

	it.each([["that draws", true], ["that does not", false]] as const)("a click of a mouse %s presses the padlock once", async (_, draws) => {
		await note(REPORT, async (o) => {
			await o.erase("mouseInk", draws);
			const before = await o.erase("state"), [x, y] = middle((await o.erase("buttons")).lock);
			await o.page.mouse.click(x, y);
			const after = await o.erase("settled");
			expect(after.locked).toBe(true);
			expect(after.block).toHaveLength(before.block.length);
			expect(after.note).toEqual(before.note);
		});
	}, 60_000);
});
