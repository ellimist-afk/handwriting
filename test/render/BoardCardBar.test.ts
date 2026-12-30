import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, openLeaf, stylesCss, type Browser } from "./harness";

interface Rect { left: number; top: number; right: number; bottom: number }
interface Read { strip: Rect; pane: Rect; cardBar: Rect; controls: Rect }

const PX = 0.5;
const HEIGHT = 760;
const WIDTHS = [390, 820, 1440] as const;
const SPOTS = [
	"top-right", "top-left", "top-center", "middle-right", "middle-left", "middle-center",
	"bottom-right", "bottom-left", "bottom-center", "left-edge", "right-edge",
] as const;

const canvasCss = `
html, body { height: 100%; }
.workspace-leaf-content, .view-content { position: relative; width: 100%; height: 100%; }
.workspace-leaf-content { --size-4-2: 8px; --size-4-4: 16px; --icon-s: 16px; --icon-xl: 32px; --radius-s: 4px;
	--canvas-controls-icon-size: var(--icon-s); --layer-cover: 5; }
.canvas-wrapper, .canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.canvas-wrapper { overflow: hidden; contain: strict; touch-action: none; }
.canvas { transform-origin: 0 0; pointer-events: none; }
.canvas-controls, .canvas-card-menu { display: flex; position: absolute; z-index: var(--layer-cover); }
.canvas-controls { inset-inline-end: var(--size-4-2); top: var(--size-4-2); gap: var(--size-4-2); flex-direction: column; }
.canvas-control-group { border: 1px solid currentColor; display: flex; flex-direction: column; overflow: hidden; }
.canvas-control-item { display: flex; line-height: 1; align-items: center; justify-content: center;
	padding: var(--size-4-2); border-bottom: 1px solid currentColor; --icon-size: var(--canvas-controls-icon-size); }
.canvas-control-item:last-child { border-bottom: none; }
.canvas-card-menu { border-radius: var(--radius-s); bottom: var(--size-4-4); left: 50%; transform: translate(-50%);
	align-items: stretch; }
.canvas-card-menu .canvas-card-menu-divider { width: 1px; background-color: currentColor; }
.canvas-card-menu .canvas-card-menu-button { height: auto; display: flex; line-height: 1; align-items: center;
	justify-content: center; padding: var(--size-4-2); --icon-size: var(--icon-xl); }
.canvas-control-item svg.svg-icon, .canvas-card-menu-button svg.svg-icon { width: var(--icon-size); height: var(--icon-size); }
`;

let browser: Browser;
let boardScript: string;
const open: Page[] = [];

beforeAll(async () => {
	const out = await build({
		stdin: {
			resolveDir: fileURLToPath(new URL(".", import.meta.url)),
			contents: `
				import { mountBoardTools } from "../../src/board/BoardTools";
				import { setToolbarCorner } from "../../src/inline/InkOverlay";
				import { liveStrips } from "../../src/inline/MobileTools";
				import { setPenToolsMode } from "../../src/inline/PenToolsMode";
				import { installObsidianDom } from "./obsidianDom";
				installObsidianDom();
				setPenToolsMode("show");
				window.mountForSpot = (parent, spot, collapsed) => {
					setToolbarCorner(spot);
					const noop = () => {};
					const remove = mountBoardTools(parent, {
						live: () => true, undo: noop, redo: noop,
						canUndo: () => true, canRedo: () => true, endStroke: noop,
					}, noop, noop);
					if (collapsed) for (const strip of liveStrips) strip.setCollapsed(true);
					return remove;
				};`,
		},
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	boardScript = out.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);

afterEach(async () => {
	for (const p of open.splice(0)) await p.close();
});

afterAll(async () => {
	await browser?.close();
});

async function page(width: number): Promise<{ page: Page; errors: string[] }> {
	const p = await browser.newPage({ viewport: { width, height: HEIGHT } });
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>board card bar</title>");
	await p.addStyleTag({
		content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n"),
	});
	await p.addStyleTag({ content: stylesCss() });
	await p.addStyleTag({ content: canvasCss });
	await p.addScriptTag({ content: boardScript });
	return { page: p, errors };
}

async function measure(p: Page, spot: string, bars: boolean, collapsed = false): Promise<Read> {
	return p.evaluate(async ([at, show, folded]) => {
		document.body.replaceChildren();
		const add = (parent: HTMLElement, cls: string) => {
			const el = document.createElement("div");
			el.className = cls;
			parent.appendChild(el);
			return el;
		};
		const icon = (parent: HTMLElement, name: string) => {
			const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
			svg.setAttribute("class", "svg-icon lucide-" + name);
			parent.appendChild(svg);
		};
		const rect = (e: Element) => {
			const { left, top, right, bottom } = e.getBoundingClientRect();
			return { left, top, right, bottom };
		};
		const leaf = add(document.body, "workspace-leaf-content");
		leaf.dataset.type = "canvas";
		const content = add(leaf, "view-content");
		const wrapper = add(content, "canvas-wrapper");
		const controls = add(wrapper, "canvas-controls");
		for (const icons of [["settings"], ["plus", "rotate-cw", "maximize", "minus"], ["undo-2", "redo-2"], ["help-circle"]]) {
			const group = add(controls, "canvas-control-group mod-raised");
			for (const name of icons) icon(add(group, "canvas-control-item"), name);
		}
		const cardBar = add(wrapper, "canvas-card-menu");
		for (const name of ["sticky-note", "file-text", "image-plus"]) icon(add(cardBar, "canvas-card-menu-button mod-draggable"), name);
		add(cardBar, "canvas-card-menu-divider");
		icon(add(cardBar, "canvas-card-menu-button"), "box-select");
		add(wrapper, "canvas");
		if (!show) for (const bar of [controls, cardBar]) bar.style.display = "none";
		const host = window as unknown as { mountForSpot(parent: HTMLElement, spot: string, collapsed: boolean): () => void };
		const remove = host.mountForSpot(content, at, folded);
		await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
		const strip = content.querySelector(".handwriting-board-tools .handwriting-mobile-tools");
		const pill = content.querySelector(".handwriting-board-tools .handwriting-pen-pill");
		if (!strip || !pill) throw new Error("the board toolbar did not mount");
		const shown = strip.classList.contains("is-collapsed") ? pill : strip;
		for (const bar of [controls, cardBar]) bar.style.display = "";
		const read = { strip: rect(shown), pane: rect(content), cardBar: rect(cardBar), controls: rect(controls) };
		remove();
		return read;
	}, [spot, bars, collapsed] as const);
}

const inside = (inner: Rect, outer: Rect): boolean =>
	inner.left >= outer.left - PX && inner.right <= outer.right + PX && inner.top >= outer.top - PX && inner.bottom <= outer.bottom + PX;
const meets = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const near = (a: Rect, b: Rect): boolean =>
	Math.abs(a.left - b.left) <= PX && Math.abs(a.right - b.right) <= PX && Math.abs(a.top - b.top) <= PX && Math.abs(a.bottom - b.bottom) <= PX;

describe("a board's toolbar and Canvas's add-card bar", () => {
	it("bottom-center at 1440 px: the toolbar does not cover the add-card bar", async () => {
		const { page: p, errors } = await page(1440);
		const read = await measure(p, "bottom-center", true);
		console.log("bottom-center 1440 " + JSON.stringify(read));
		expect(read.cardBar.right - read.cardBar.left, "the card bar laid out").toBeGreaterThan(100);
		expect(meets(read.strip, read.cardBar), "toolbar box crosses the card bar").toBe(false);
		expect(inside(read.strip, read.pane), "toolbar inside the pane").toBe(true);
		expect(errors).toEqual([]);
	});
});

describe("every spot on a board, at 390, 820 and 1440 px", () => {
	it.each(SPOTS)("%s: clear of the card bar and the controls, inside the pane; a spot clear of both stays put", async (spot) => {
		for (const width of WIDTHS) {
			const { page: p, errors } = await page(width);
			const free = await measure(p, spot, false);
			const read = await measure(p, spot, true);
			console.log(spot + " " + width + " " + JSON.stringify({ free: free.strip, read }));
			const at = spot + " at " + width;
			expect.soft(meets(read.strip, read.cardBar), at + ": crosses the card bar").toBe(false);
			expect.soft(meets(read.strip, read.controls), at + ": crosses the controls").toBe(false);
			expect.soft(inside(read.strip, read.pane), at + ": inside the pane").toBe(true);
			if (!meets(free.strip, read.cardBar) && !meets(free.strip, read.controls)) {
				expect.soft(near(read.strip, free.strip), at + ": clear of both, so it stays where it rests").toBe(true);
			}
			expect(errors, at).toEqual([]);
		}
	});

	it("bottom-center folded to its pill: the pill is clear of the card bar and inside the pane", async () => {
		for (const width of WIDTHS) {
			const { page: p, errors } = await page(width);
			const free = await measure(p, "bottom-center", false, true);
			const read = await measure(p, "bottom-center", true, true);
			console.log("pill " + width + " " + JSON.stringify({ free: free.strip, read }));
			const at = "pill at " + width;
			expect(free.strip.right - free.strip.left, at + ": the pill shows, not the strip").toBeLessThan(60);
			expect(meets(free.strip, read.cardBar), at + ": at rest it sits on the card bar").toBe(true);
			expect.soft(meets(read.strip, read.cardBar), at + ": crosses the card bar").toBe(false);
			expect.soft(inside(read.strip, read.pane), at + ": inside the pane").toBe(true);
			expect(errors, at).toEqual([]);
		}
	});
});

describe("a note's and a PDF's strip keep no Canvas bars clear", () => {
	for (const [surface, header] of [["note", false], ["PDF", true]] as const) {
		it(surface + ": Canvas's two bars put over its bottom-center strip move nothing", async () => {
			const leaf = await openLeaf(browser, { header, corner: "bottom-center", collapsed: false, width: 820 });
			try {
				const before = await leaf.probe();
				await leaf.page.evaluate((s) => {
					const host = document.querySelector<HTMLElement>(".workspace-leaf-content");
					if (!host) throw new Error("no leaf was built");
					const origin = host.getBoundingClientRect();
					for (const cls of ["canvas-card-menu", "canvas-controls"]) {
						const bar = document.createElement("div");
						bar.className = cls;
						bar.style.cssText = `position:absolute;left:${s.left - origin.left}px;top:${s.top - origin.top}px;` +
							`width:${s.right - s.left}px;height:${s.bottom - s.top}px;`;
						host.appendChild(bar);
					}
				}, before.strip);
				await leaf.reapply();
				const after = await leaf.probe();
				console.log(surface + " " + JSON.stringify({ before: before.strip, after: after.strip }));
				expect(near(after.strip, before.strip), surface + ": the strip stays where it was").toBe(true);
			} finally {
				await leaf.close();
			}
		});
	}
});
