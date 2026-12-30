import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { CDPSession, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, stylesCss, type Browser } from "./harness";
declare const process: { env: Record<string, string | undefined> };

type Pt = { x: number; y: number };
interface Surface {
	name: string;
	page: string;
	obsidian: string;
	css?: string;
	noLassoRing?: boolean;
	mount(p: Page): Promise<Pt>;
}
const call = <T>(p: Page, code: string): Promise<T> => p.evaluate(code) as Promise<T>;
const SURFACES: Surface[] = [
	{
		name: "a note", page: "./penNotPrimaryPage.ts", obsidian: "./mouseUndoObsidianStub.ts",
		mount: async (p) => {
			expect((await call<{ overlay: boolean }>(p, "__np.setupNote()")).overlay, "premise: the overlay is on the note").toBe(true);
			return { x: 120, y: 300 };
		},
	},
	{
		name: "a handwriting block", page: "./blockColumnWidthPage.ts", obsidian: "./blockColumnWidthObsidian.ts", noLassoRing: true,
		mount: async (p) => {
			await call(p, `blockColumn.mount({ text: Array.from({ length: 40 }, (_, i) => "line " + (i + 1) + " of a note to write on").join("\\n"), readable: true, paneW: 1000 })`);
			const box = (await call<{ frame: { l: number; r: number; t: number; b: number } | null }>(p, "blockColumn.insert(6)")).frame;
			expect(box, "premise: the block is on the note").not.toBeNull();
			return { x: box!.l + 40, y: (box!.t + box!.b) / 2 };
		},
	},
	{
		name: "a PDF", page: "./pdfHoverLoopPage.ts", obsidian: "../obsidian-stub.ts",
		css: ".textLayer{position:absolute;inset:0}.textLayer span{position:absolute;inset:0;cursor:text}",
		mount: async (p) => {
			await call(p, `pdfHoverLoop.open({ arm: "white", paneW: 1000, paneH: 700, scale: 1, styledBars: false })`);
			await call(p, `void document.querySelector(".pdfViewer .page").insertAdjacentHTML("beforeend", '<div class="textLayer"><span></span></div>')`);
			return { x: 260, y: 300 };
		},
	},
	{
		name: "a board", page: "./pointerInStrokeBoardPage.ts", obsidian: "../obsidian-stub.ts",
		css: ".canvas-wrapper .canvas-node .canvas-node-container{cursor:grab}",
		mount: async (p) => {
			expect(await call(p, "pointerBoard.mountBoard()"), "premise: the board took its ink").toBe(true);
			return { x: 260, y: 300 };
		},
	},
];

let browser: Browser;
beforeAll(async () => { browser = await launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });

const scripts = new Map<string, Promise<string>>();
function scriptOf(s: Surface): Promise<string> {
	const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const made = scripts.get(s.name) ?? build({
		stdin: {
			resolveDir: here("."),
			contents: `import "${s.page}"; import { setTipMode } from "../../src/inline/TipMode"; import { setMouseInk } from "../../src/inline/MouseInk"; import { markPenHardwareSeen } from "../../src/inline/PenToolsMode"; markPenHardwareSeen(); window.__set = { tip: setTipMode, mouseInk: setMouseInk };`,
		},
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", keepNames: true, alias: { obsidian: here(s.obsidian) },
	}).then((out) => out.outputFiles[0]!.text);
	scripts.set(s.name, made);
	return made;
}

interface Heard { type: string; by: string; buttons: number; x: number; y: number; to: string | null; prevented: boolean }
interface Seen { after: string; cursor: string; mark: boolean }

function watch(): void {
	const w = window as any, heard: { e: PointerEvent; row: any }[] = [], at = { x: 0, y: 0 };
	let clock = performance.now();
	performance.now = () => clock;
	for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "pointerleave"]) window.addEventListener(type, (ev) => {
		const e = ev as PointerEvent, to = e.relatedTarget as Element | null;
		if (type === "pointerleave" && heard.at(-1)?.e === e) return;
		if (type !== "pointerleave") clock += 4;
		if (type !== "pointerleave" && e.pointerType === "pen") Object.assign(at, { x: e.clientX, y: e.clientY });
		heard.push({ e, row: { type, by: e.pointerType, buttons: e.buttons, x: e.clientX, y: e.clientY, to: to ? String(to.className || to.tagName) : null } });
	}, true);
	const shown = (el: Element): boolean => {
		const s = getComputedStyle(el);
		return el.getClientRects().length > 0 && s.visibility !== "hidden" && Number(s.opacity) > 0;
	};
	w.__seen = (x = at.x, y = at.y) => {
		const under = document.elementFromPoint(x, y);
		return {
			cursor: under ? getComputedStyle(under).cursor : "nothing there",
			mark: [...document.querySelectorAll(".handwriting-pen-cursor, .handwriting-eraser-cursor, .handwriting-pdf-cursor")].some(shown),
		};
	};
	w.__heard = () => heard.map(({ e, row }) => ({ ...row, prevented: e.defaultPrevented }));
}

const STEP = 12, STEPS = 24;
function pathFrom(start: Pt): (gone: number) => Pt {
	const at = (u: number): Pt => ({ x: start.x + u, y: start.y + 10 * Math.sin(u / 14) });
	const marks: { gone: number; p: Pt }[] = [{ gone: 0, p: at(0) }];
	while (marks.at(-1)!.gone < STEP * STEPS * 2) {
		const last = marks.at(-1)!, p = at(marks.length * 0.25);
		marks.push({ gone: last.gone + Math.hypot(p.x - last.p.x, p.y - last.p.y), p });
	}
	return (gone) => marks.find((m) => m.gone >= gone)!.p;
}

interface Rig {
	p: Page;
	path: (gone: number) => Pt;
	start: Pt;
	seen: Seen[];
	pen(type: "mouseMoved" | "mousePressed" | "mouseReleased", at: Pt, down: boolean): Promise<void>;
	mouse(at: Pt, name?: string): Promise<void>;
	set(what: { tip?: string; mouseInk?: boolean }): Promise<void>;
	heard(): Promise<Heard[]>;
}

const round = (p: Pt): string => `${Math.round(p.x)},${Math.round(p.y)}`;
async function on(s: Surface, cell: string, body: (r: Rig) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
	const seen: Seen[] = [], errors: string[] = [];
	const p = await context.newPage(), hear = (): Promise<Heard[]> => call<Heard[]>(p, "window.__heard ? __heard() : []");
	try {
		p.on("pageerror", (e) => errors.push(e.message));
		await p.setContent("<!doctype html><meta charset=utf-8><body class='theme-light' style='margin:0'></body>");
		await p.addStyleTag({ content: (s.css ?? "") + stylesCss() });
		await p.addScriptTag({ content: await scriptOf(s) });
		const start = await s.mount(p), cdp: CDPSession = await context.newCDPSession(p);
		await p.evaluate(watch);
		const send = async (type: string, at: Pt, pointerType: "pen" | "mouse", down: boolean, after: string): Promise<void> => {
			await cdp.send("Input.dispatchMouseEvent", {
				type, ...at, pointerType, button: down || type === "mouseReleased" ? "left" : "none", buttons: down ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, force: down ? 0.5 : 0,
			} as never);
			seen.push({ after, ...(await call<{ cursor: string; mark: boolean }>(p, "__seen()")) });
		};
		await body({
			p, start, path: pathFrom(start), seen,
			pen: (type, at, down) => send(type, at, "pen", down, `pen ${type === "mouseMoved" ? (down ? "writes" : "hovers") : type === "mousePressed" ? "lands" : "lifts"} ${round(at)}`),
			mouse: (at, name = "its mouse move") => send("mouseMoved", at, "mouse", false, `${name} ${round(at)}`),
			set: (what) => p.evaluate((o) => {
				const set = (window as any).__set;
				if (o.tip) set.tip(o.tip);
				if (o.mouseInk !== undefined) set.mouseInk(o.mouseInk);
			}, what),
			heard: hear,
		});
		expect(errors, "page errors").toEqual([]);
	} finally {
		const dir = process.env.HW_POINTER_EVIDENCE;
		if (dir) writeFileSync(`${dir}/${`${s.name} ${cell}`.replace(/[^a-z0-9]+/gi, "-")}.json`, JSON.stringify({ surface: s.name, cell, errors, seen, heard: await hear().catch(() => []) }, null, 1));
		await context.close();
	}
}

function flicker(rows: Seen[]): { pointer: string[]; pointerFlips: number; markFlips: number } {
	const flips = (of: (r: Seen) => unknown): number => rows.filter((r, i) => i > 0 && of(r) !== of(rows[i - 1]!)).length;
	return { pointer: rows.filter((r) => r.cursor !== "none").map((r) => `${r.cursor} after ${r.after}`), pointerFlips: flips((r) => r.cursor !== "none"), markFlips: flips((r) => r.mark) };
}
const STEADY = { pointer: [], pointerFlips: 0, markFlips: 0 };

async function hoverIn(r: Rig): Promise<void> {
	await r.pen("mouseMoved", { x: r.start.x - 6, y: r.start.y }, false);
	await r.pen("mouseMoved", r.start, false);
	expect(r.seen.at(-1), "premise: the pen's hover shows its mark and no system pointer").toMatchObject({ cursor: "none", mark: true });
}
async function write(r: Rig, lag: number | null, steps = STEPS, only?: number): Promise<number> {
	await r.pen("mousePressed", r.start, true);
	for (let i = 1; i <= steps; i++) {
		await r.pen("mouseMoved", r.path(i * STEP), true);
		if (lag !== null && (only === undefined || i === only)) await r.mouse(r.path(Math.max(0, i * STEP - lag)));
	}
	const heard = await r.heard(), down = heard.find((h) => h.type === "pointerdown");
	expect(down, "premise: the pen landed on the ink, and the ink took it").toMatchObject({ by: "pen", prevented: true });
	expect(heard.filter((h) => h.type === "pointermove" && h.by === "pen" && h.buttons === 1).length, "premise: every point of the stroke was heard").toBe(steps);
	expect(heard.some((h) => h.type === "pointerup" || h.type === "pointercancel"), "premise: the pen is still down").toBe(false);
	expect(heard.filter((h) => h.type === "pointermove" && h.by === "mouse").length, "premise: every mouse move was heard").toBe(lag === null ? 0 : only === undefined ? steps : 1);
	return steps * STEP;
}

for (const s of SURFACES) describe(`${s.name}: a pen's own mouse move that lags`, () => {
	it.each([10, 20, 40])("%d px behind, all through a stroke: no system pointer, and nothing goes on and off", async (lag) => {
		await on(s, `stroke ${lag}`, async (r) => {
			await hoverIn(r);
			const from = r.seen.length;
			await write(r, lag);
			expect(flicker(r.seen.slice(from))).toEqual(STEADY);
		});
	});

	it("once, 40 px behind: the system pointer does not stay up for the rest of the stroke", async () => {
		await on(s, "once in a stroke", async (r) => {
			await hoverIn(r);
			const from = r.seen.length;
			await write(r, 40, STEPS, 8);
			expect(flicker(r.seen.slice(from)).pointer).toEqual([]);
		});
	});

	it("after the lift of a quick stroke: no system pointer", async () => {
		await on(s, "lift", async (r) => {
			await hoverIn(r);
			const end = await write(r, null), from = r.seen.length;
			await r.pen("mouseReleased", r.path(end), false);
			for (const lag of [40, 20, 10, 0]) await r.mouse(r.path(end - lag));
			expect(flicker(r.seen.slice(from)).pointer).toEqual([]);
		});
	});

	it.each([0, 10, 20, 40])("%d px behind, all through a quick hover: no system pointer, and the pen's dot stays", async (lag) => {
		await on(s, `hover ${lag}`, async (r) => {
			await hoverIn(r);
			const from = r.seen.length;
			for (let i = 1; i <= STEPS; i++) {
				await r.pen("mouseMoved", r.path(i * STEP), false);
				await r.mouse(r.path(Math.max(0, i * STEP - lag)));
			}
			expect((await r.heard()).filter((h) => h.type === "pointermove" && h.by === "mouse").length, "premise: every mouse move was heard").toBe(STEPS);
			expect(flicker(r.seen.slice(from))).toEqual(STEADY);
		});
	});

	it.each([0, 20])("with mouse ink on, %d px behind in a hover: no system pointer, and the pen's dot stays", async (lag) => {
		await on(s, `mouse ink hover ${lag}`, async (r) => {
			await r.set({ mouseInk: true });
			await hoverIn(r);
			const from = r.seen.length;
			for (let i = 1; i <= STEPS; i++) {
				await r.pen("mouseMoved", r.path(i * STEP), false);
				await r.mouse(r.path(Math.max(0, i * STEP - lag)));
			}
			expect(flicker(r.seen.slice(from))).toEqual(STEADY);
		});
	});

	it("20 px behind, all through a Lasso loop: no system pointer, and nothing goes on and off", async () => {
		await on(s, "lasso", async (r) => {
			await r.set({ tip: "lasso" });
			await hoverIn(r);
			await write(r, 20);
			const rows = r.seen.slice(3);
			if (!s.noLassoRing) expect(rows[0]!.mark, "premise: the lasso shows its ring in contact").toBe(true);
			expect(flicker(rows)).toEqual(STEADY);
		});
	});

	it.each(["hover", "lift"])("a real mouse somewhere else right after a pen's %s has its pointer at its first move", async (after) => {
		await on(s, `real mouse after a ${after}`, async (r) => {
			await hoverIn(r);
			if (after === "lift") await r.pen("mouseReleased", r.path(await write(r, null, 8)), false);
			const away = { x: r.start.x + 60, y: r.start.y + 90 };
			await r.mouse(away, "a real mouse");
			const { cursor } = await call<{ cursor: string }>(r.p, `__seen(${away.x}, ${away.y})`);
			expect(cursor, "a real mouse was left with no pointer").not.toBe("none");
		});
	});
});
