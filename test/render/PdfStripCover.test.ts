import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { TOOLBAR_COLUMNS, TOOLBAR_CORNERS, type ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import type { CoverBuild, CoverProbe, Rect } from "./pdfStripCoverPage";

const PX = 0.5;

const OBSIDIAN_LEAF_CSS = `
:root {
	--header-height: 40px;
	--size-2-2: 4px;
	--size-2-3: 6px;
	--size-4-1: 4px;
	--size-4-2: 8px;
	--size-4-3: 12px;
	--file-header-font-size: 13px;
	--file-header-justify: start;
}
.workspace-leaf-content { width: 100%; height: 100%; overflow: hidden; position: relative; display: flex; flex-direction: column; }
.view-header { height: var(--header-height); display: flex; z-index: 1; position: relative; gap: var(--size-4-2); padding: 0 var(--size-4-3); }
.view-header-left { display: flex; align-items: center; justify-content: flex-start; }
.view-header-nav-buttons { align-items: center; display: flex; }
.view-header-title-container { font-size: var(--file-header-font-size); flex: 1 1 auto; overflow: hidden; position: relative; justify-content: var(--file-header-justify); display: flex; align-items: center; gap: var(--size-4-1); min-width: 0; }
.view-header-title-parent { flex: 0 100 auto; display: flex; gap: 0; overflow: hidden; white-space: nowrap; }
.view-header-title { flex: 0 0 auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
.view-actions { display: flex; justify-content: center; gap: 0; align-items: center; }
.clickable-icon { display: flex; align-items: center; justify-content: center; padding: var(--size-2-2) var(--size-2-3); }
.view-content { width: 100%; height: calc(100% - var(--header-height)); }
.pdf-container { flex-grow: 1; min-width: 350px; overflow: hidden; position: relative; }
.pdf-toolbar { align-items: stretch; border-bottom: 1px solid; display: flex; justify-content: space-between; overflow: auto; padding: var(--size-4-1) var(--size-4-3); position: relative; }
.pdf-toolbar-left, .pdf-toolbar-center, .pdf-toolbar-right { display: flex; align-items: center; gap: var(--size-4-1); }
.pdf-findbar.mod-hidden { display: none; }
`;

const PLACEMENTS: readonly ToolbarCorner[] = [...TOOLBAR_CORNERS, ...TOOLBAR_COLUMNS];

interface Size {
	name: string;
	width: number;
	height: number;
	justify: "start" | "center";
}

const SIZES: readonly Size[] = [
	{ name: "a computer's tab", width: 1000, height: 900, justify: "start" },
	{ name: "a split pane", width: 560, height: 900, justify: "start" },
	{ name: "a phone-wide tab", width: 390, height: 760, justify: "center" },
];

let browser: Browser;
let script: string;
const open: Page[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./pdfStripCoverPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);

afterEach(async () => {
	for (const page of open.splice(0)) await page.close();
});

afterAll(async () => {
	await browser?.close();
});

async function page(size: Size): Promise<{ page: Page; errors: string[] }> {
	const p = await browser.newPage({ viewport: { width: size.width + 60, height: size.height + 60 } });
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic })
		.map(([k, v]) => `${k}: ${v};`)
		.join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>pdf strip cover</title>");
	await p.addStyleTag({
		content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n"),
	});
	await p.addStyleTag({ content: OBSIDIAN_LEAF_CSS + `:root { --file-header-justify: ${size.justify}; }` });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	return { page: p, errors };
}

async function cover(p: Page, opts: CoverBuild): Promise<CoverProbe> {
	await p.evaluate((o) => window.__cover.build(o), opts);
	return p.evaluate(() => window.__cover.measure());
}

const area = (r: Rect): boolean => r.right - r.left > 0 && r.bottom - r.top > 0;
const meets = (a: Rect, b: Rect): boolean =>
	area(a) && area(b) && a.left < b.right - PX && b.left < a.right - PX && a.top < b.bottom - PX && b.top < a.bottom - PX;
const inside = (inner: Rect, outer: Rect): boolean =>
	inner.left >= outer.left - PX &&
	inner.right <= outer.right + PX &&
	inner.top >= outer.top - PX &&
	inner.bottom <= outer.bottom + PX;

const box = (r: Rect): string => `[${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.right)},${Math.round(r.bottom)}]`;

function misses(at: string, probe: CoverProbe): string[] {
	const out: string[] = [];
	const hit = (what: string, r: Rect): void => {
		if (meets(probe.box, r)) out.push(`${at}: covers ${what} ${box(r)} with ${box(probe.box)}`);
	};
	hit("the PDF toolbar", probe.pdfToolbar);
	hit("the title path", probe.title);
	hit("the three dots", probe.actions);
	if (!inside(probe.box, probe.leaf)) out.push(`${at}: leaves the tab ${box(probe.box)} of ${box(probe.leaf)}`);
	return out;
}

describe("PDF-STRIP-COVER-01: on a PDF tab the strip covers none of the PDF toolbar, the title path or the three dots", () => {
	for (const size of SIZES) {
		for (const collapsed of [false, true]) {
			const state = collapsed ? "collapsed to its pill" : "open";
			it(`on ${size.name} (${size.width}px), ${state}, at every placement`, async () => {
				const { page: p, errors } = await page(size);
				const found: string[] = [];
				for (const corner of PLACEMENTS) {
					const probe = await cover(p, { corner, width: size.width, height: size.height, collapsed });
					expect(probe.leaf.right - probe.leaf.left, `${corner} leaf width`).toBeCloseTo(size.width, 0);
					expect(area(probe.title) && area(probe.actions) && area(probe.pdfToolbar), `${corner}: every obstacle laid out`).toBe(true);
					expect(Math.abs(probe.viewer.top - probe.pdfToolbar.bottom), `${corner}: the pages start under the toolbar`).toBeLessThanOrEqual(PX);
					found.push(...misses(`${corner} ${state} @${size.width}`, probe));
				}
				expect(found, "every placement that covers").toEqual([]);
				expect(errors, "page errors").toEqual([]);
			}, 120_000);
		}
	}
});

describe("B edge selection in a short PDF pane", () => {
	for (const corner of ["left-edge", "right-edge"] as const) {
		it(corner + " clears the PDF toolbar without moving the page or clipping the column", async () => {
			const size: Size = { name: "short", width: 390, height: 420, justify: "center" };
			const { page: p, errors } = await page(size);
			let challenged = false;
			for (const height of [420, 380, 340]) {
				const probe = await cover(p, { corner, width: size.width, height, collapsed: false });
				expect(area(probe.box) && area(probe.pdfToolbar) && area(probe.actions) && area(probe.title)).toBe(true);
				expect(probe.leaf.bottom - probe.leaf.top).toBeCloseTo(height, 0);
				challenged ||= meets(probe.undodged, probe.pdfToolbar);
				const inset = corner === "left-edge" ? probe.box.left - probe.leaf.left : probe.leaf.right - probe.box.right;
				expect(inset).toBeCloseTo(8, 0);
				expect(misses(corner + " at " + height, probe)).toEqual([]);
				expect(Math.abs(probe.viewer.top - probe.pdfToolbar.bottom)).toBeLessThanOrEqual(PX);
			}
			expect(challenged, "the column before clearance must cross the toolbar").toBe(true);
			expect(errors).toEqual([]);
		});
	}
});

describe("B page position on a PDF", () => {
	let positionScript: string;
	beforeAll(async () => {
		const out = await build({
			stdin: {
				resolveDir: fileURLToPath(new URL(".", import.meta.url)),
				contents: `
					import { installHostDom } from "./penMarks";
					import { applyToolbarPlacement } from "../../src/inline/InkOverlay";
					import { setPenToolsMode } from "../../src/inline/PenToolsMode";

					installHostDom();
					setPenToolsMode("show");
					let writes = 0;
					const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
					const settle = async () => {
						for (let frame = 0; frame < 8; frame++) await nextFrame();
					};

					import { PdfInkController } from "../../src/pdf/PdfInkController";
					import { addStripSurface } from "../../src/inline/InkOverlay";
					import { computeBBox } from "../../src/ink/Stroke";

					const mount = async (width, height) => {
						const leaf = document.body.createDiv({ cls: "workspace-leaf-content" });
						leaf.dataset.type = "pdf";
						leaf.style.cssText = "width:" + width + "px;height:" + height + "px";
						const icons = (parent, group, cls, count) => {
							const box = parent.createDiv({ cls: group });
							for (let i = 0; i < count; i++) {
								const item = box.createDiv({ cls: "clickable-icon " + cls });
								item.createSpan().style.cssText = "display:block;width:16px;height:16px";
							}
						};
						const head = leaf.createDiv({ cls: "view-header" });
						icons(head, "view-header-left", "nav-back", 2);
						const title = head.createDiv({ cls: "view-header-title-container" });
						title.createDiv({ cls: "view-header-title-parent", text: "Papers / Reading /" });
						title.createDiv({ cls: "view-header-title", text: "Paper" });
						icons(head, "view-actions", "view-action", 3);
						const container = leaf.createDiv({ cls: "view-content" }).createDiv({ cls: "pdf-container" });
						container.style.cssText = "display:flex;flex-direction:column;height:100%";
						const bar = container.createDiv({ cls: "pdf-toolbar" });
						bar.style.flexShrink = "0";
						for (const side of ["left", "right"]) icons(bar, "pdf-toolbar-" + side, "pdf-toolbar-button", 2);
						const scroll = container.createDiv({ cls: "pdf-viewer-container pdfViewer" });
						scroll.style.cssText = "position:relative;overflow:auto;flex:1;--scale-factor:0.5";
						for (let n = 1; n <= 4; n++) {
							const page = scroll.createDiv({ cls: "page" });
							page.dataset.pageNumber = String(n);
							page.style.cssText = "position:relative;margin:10px auto;width:300px;height:400px";
							const canvas = page.createDiv({ cls: "canvasWrapper" }).createEl("canvas");
							canvas.width = 300;
							canvas.height = 400;
							const g = canvas.getContext("2d");
							g.fillStyle = "white";
							g.fillRect(0, 0, 300, 400);
							g.fillStyle = "black";
							g.fillRect(144, 150, n + 8, 9);
						}
						const target = scroll.querySelector('[data-page-number="2"]');
						const sheet = target.querySelector(".canvasWrapper canvas");
						const points = Array.from({ length: 21 }, (_, i) => ({ x: 200 + 10 * i, y: 400, pressure: .5, t: 8 * i }));
						const ink = [{ id: "page-two", page: 2, tool: "pen", width: 6, color: "#000000", createdAt: 1, points, bbox: computeBBox(points, 6) }];
						const touch = () => { writes++; };
						const controller = new PdfInkController(leaf, window, n => ink.filter(s => s.page === n),
							() => "page-position", () => ink, touch, () => {}, () => {}, touch);
						controller.mount();
						addStripSurface(() => controller.refreshStrip());
						await settle();
						scroll.scrollTop = 260;
						await settle();
						if (controller.boundScroller !== scroll) throw Error("PDF scroll binding missing");
						return {
							scroll, target,
							point: () => {
								const r = sheet.getBoundingClientRect();
								return [r.left + r.width / 2, r.top + r.height * 154 / 400];
							},
							zoom: () => [getComputedStyle(scroll).getPropertyValue("--scale-factor"), sheet.getBoundingClientRect().width / 600],
							content: () => [target.dataset.pageNumber, sheet.toDataURL()],
							strokes: () => ink,
							canvases: () => Array.from(target.querySelectorAll("canvas.handwriting-pdf-ink")),
							controls: ".view-header .clickable-icon, .pdf-toolbar-button",
							obstacles: ".view-header-title-parent, .view-header-title, .view-actions, .pdf-toolbar",
						};
					};

					window.positionProof = async (width, height, dark) => {
						document.body.className = dark ? "theme-dark" : "theme-light";
						applyToolbarPlacement("top-right");
						const rig = await mount(width, height);
						const { scroll, target } = rig;
						const strip = document.querySelector(".handwriting-mobile-tools");
						const bounds = el => {
							const r = el.getBoundingClientRect();
							return [r.left, r.top, r.width, r.height];
						};
						const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === "visible";
						const hit = el => {
							const r = el.getBoundingClientRect();
							return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth &&
								r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
						};
						const read = () => {
							const pixels = rig.canvases();
							const buttons = Array.from(strip.querySelectorAll(".handwriting-mobile-tools-face > button, .handwriting-tools-grip")).filter(visible);
							const controls = Array.from(document.querySelectorAll(rig.controls));
							const obstacles = Array.from(document.querySelectorAll(rig.obstacles));
							const box = strip.getBoundingClientRect();
							const transforms = [];
							for (let node = target; node; node = node.parentElement) {
								const css = getComputedStyle(node);
								transforms.push([css.transform, css.translate, css.zoom, node.scrollLeft, node.scrollTop]);
							}
							const [x, y] = rig.point();
							const viewport = scroll.getBoundingClientRect();
							return {
								point: [x, y],
								visible: scroll.isConnected && target.isConnected && scroll.contains(target) && strip.isConnected &&
									x >= viewport.left && x < viewport.right && y >= viewport.top && y < viewport.bottom &&
									!strip.contains(document.elementFromPoint(x, y)),
								state: {
									scroll: [scroll.scrollLeft, scroll.scrollTop, scroll.scrollWidth, scroll.scrollHeight, window.scrollX, window.scrollY],
									zoom: rig.zoom(), transforms, viewport: bounds(scroll), target: bounds(target), content: rig.content(),
									controls: controls.map(bounds), obstacles: obstacles.map(bounds),
									strokes: JSON.stringify(rig.strokes()), writes,
									ink: pixels.map(c => [bounds(c), c.toDataURL()]),
								},
								painted: pixels.some(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((a, i) => i % 4 === 3 && a > 0)),
								strip: bounds(strip), buttons: buttons.length,
								blocked: [...controls, ...buttons].filter(el => !hit(el)).map(el => el.outerHTML.slice(0, 100)),
								overlap: obstacles.filter(el => {
									const r = el.getBoundingClientRect();
									return r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
								}).map(el => el.className),
								corner: Array.from(strip.classList).filter(c => c.startsWith("handwriting-corner-")),
							};
						};
						const first = read();
						const results = [];
						for (const corner of ["top-right", "left-edge", "right-edge", "top-right"]) {
							if (results.length) applyToolbarPlacement(corner);
							await settle();
							const now = read();
							const changed = Object.keys(first.state).filter(key => JSON.stringify(now.state[key]) !== JSON.stringify(first.state[key]));
							results.push({ corner, point: now.point, visible: now.visible, scroll: now.state.scroll, zoom: now.state.zoom,
								writes, ids: rig.strokes().map(s => s.id), painted: now.painted, changed, strip: now.strip,
								controls: now.state.controls.length, buttons: now.buttons, blocked: now.blocked, overlap: now.overlap, actual: now.corner });
						}
						return results;
					};
				`,
			},
			bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
			alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
		});
		positionScript = out.outputFiles[0]!.text;
	});

	for (const width of [390, 560, 700, 1000]) {
		for (const dark of [false, true]) {
			it(width + (dark ? " dark" : " light") + " keeps the scrolled PDF point and ink fixed", async () => {
				const height = width <= 390 ? 760 : 900;
				const { page: p, errors } = await page({ name: "position", width, height, justify: width <= 390 ? "center" : "start" });
				await p.setViewportSize({ width, height });
				await p.addScriptTag({ content: positionScript });
				const steps = await p.evaluate(([w, h, d]) => {
					type Step = {
						corner: string; point: number[]; visible: boolean; scroll: number[]; zoom: (number | string)[];
						writes: number; ids: string[]; painted: boolean; changed: string[]; strip: number[];
						controls: number; buttons: number; blocked: string[]; overlap: string[]; actual: string[];
					};
					const host = window as unknown as { positionProof(w: number, h: number, d: boolean): Promise<Step[]> };
					return host.positionProof(w, h, d);
				}, [width, height, dark] as const);
				console.log(JSON.stringify({ width, dark, steps }));
				expect(errors).toEqual([]);
				expect(steps.map(s => s.corner)).toEqual(["top-right", "left-edge", "right-edge", "top-right"]);
				for (const step of steps) {
					expect(step.point, "same scrolled PDF point at " + step.corner).toEqual(steps[0]!.point);
					expect(step.changed).toEqual([]);
					expect(step.scroll[1]).toBeGreaterThan(0);
					expect(Number(step.zoom[0])).toBe(0.5);
					expect(step.visible).toBe(true);
					expect(step.ids).toEqual(["page-two"]);
					expect(step.painted).toBe(true);
					expect(step.writes).toBe(0);
					expect(step.actual).toEqual(["handwriting-corner-" + step.corner]);
					expect(step.controls).toBe(9);
					expect(step.buttons).toBeGreaterThan(0);
					expect(step.blocked).toEqual([]);
					expect(step.overlap).toEqual([]);
					const [left, top, w, h] = step.strip as [number, number, number, number];
					expect(left >= 0 && top >= 0 && w > 0 && h > 0 && left + w <= width && top + h <= height).toBe(true);
					if (step.corner.endsWith("-edge")) expect(step.corner === "left-edge" ? left : width - left - w).toBeCloseTo(8, 0);
				}
				expect(steps[3]!.strip).toEqual(steps[0]!.strip);
			}, 60_000);
		}
	}
});
