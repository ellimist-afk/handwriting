import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { penPress, penRelease } from "./cdpPen";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import type { PanelBuild, PanelFrame, PanelProbe, Rect } from "./pdfPagePanelPage";

const OBSIDIAN_PDF_CSS = `
:root { --header-height: 40px; }
.workspace-leaf-content { overflow: hidden; position: relative; display: flex; flex-direction: column; }
.view-header { height: var(--header-height); display: flex; z-index: 1; position: relative; gap: 8px; padding: 0 12px; }
.view-header-left { display: flex; align-items: center; justify-content: flex-start; }
.view-header-title-container { font-size: 13px; flex: 1 1 auto; overflow: hidden; position: relative; display: flex; align-items: center; gap: 4px; min-width: 0; }
.view-header-title-parent { flex: 0 100 auto; display: flex; overflow: hidden; white-space: nowrap; }
.view-header-title { flex: 0 0 auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
.view-actions { display: flex; justify-content: center; align-items: center; }
.clickable-icon { display: flex; align-items: center; justify-content: center; padding: 4px 6px; }
.view-content { width: 100%; height: calc(100% - var(--header-height)); }
.workspace-leaf-content[data-type="pdf"] .view-content { display: flex; flex-direction: column; overflow: hidden; padding: 0; }
.pdf-toolbar { align-items: stretch; border-bottom: 1px solid; display: flex; justify-content: space-between; overflow: auto; padding: 4px 12px; position: relative; }
.pdf-toolbar-left, .pdf-toolbar-right { display: flex; align-items: center; gap: 4px; }
.pdf-container { flex-grow: 1; min-width: 350px; overflow: hidden; position: relative; }
.pdf-content-container { --sidebar-width: 140px; min-width: 350px; position: absolute; top: 0; bottom: 0; inset-inline-start: 0; inset-inline-end: 0; }
.pdf-viewer-container { outline: none; overflow: auto; position: absolute; top: 0; bottom: 0; inset-inline-start: 0; inset-inline-end: 0; z-index: 0; }
.pdf-sidebar-container { background-color: #eee; border-inline-end: 1px solid; display: flex; flex-direction: column; position: absolute; top: 0; bottom: 0; inset-inline-start: calc(-1 * var(--sidebar-width)); transition-property: inset-inline-start; visibility: hidden; width: var(--sidebar-width); z-index: 100; }
.pdf-content-container.sidebarMoving .pdf-sidebar-container, .pdf-content-container.sidebarOpen .pdf-sidebar-container { visibility: visible; }
.pdf-content-container.sidebarOpen .pdf-sidebar-container { inset-inline-start: 0; }
.pdf-content-container.sidebarOpen .pdf-viewer-container { inset-inline-start: var(--sidebar-width); transition-property: inset-inline-start; }
.is-mobile .pdf-sidebar-container[data-view="1"] { inset-inline-start: -140px; width: 140px; }
.is-mobile .pdf-sidebar-container[data-view="2"] { inset-inline-start: -275px; width: 275px; }
.is-mobile .pdf-content-container.sidebarOpen .pdf-sidebar-container, .is-mobile .pdf-content-container.sidebarOpen .pdf-viewer-container { inset-inline-start: 0; }
.pdf-content-container .pdf-sidebar-container, .pdf-content-container .pdf-viewer-container { transition-duration: 275ms; transition-timing-function: cubic-bezier(0, 0.55, 0.45, 1); }
.pdf-content-container.sidebarResizing .pdf-sidebar-container, .pdf-content-container.sidebarResizing .pdf-viewer-container { transition-duration: 0s; }
.pdf-sidebar-content-wrapper { position: relative; flex-grow: 1; }
.pdf-sidebar-resizer { position: absolute; top: 0; bottom: 0; width: 3px; inset-inline-end: -3px; }
`;

const LEFT = ["top-left", "middle-left", "bottom-left", "left-edge"] as const;
const OTHERS = ["top-center", "middle-center", "bottom-center", "top-right", "middle-right", "bottom-right", "right-edge"] as const;
const FORMS = [["the strip", false], ["the round button", true]] as const;

const PX = 0.6;

let browser: Browser;
let script: string;
const pages: Page[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./pdfPagePanelPage.ts", import.meta.url))],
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
	for (const page of pages.splice(0)) await page.close();
});

afterAll(async () => {
	await browser?.close();
});

async function sheet(width: number, height: number): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: width + 60, height: height + 60 } });
	pages.push(p);
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>pdf page panel</title>");
	await p.addStyleTag({ content: `${BOX_SIZING_RESET}\n:root {\n\t${vars}\n}\nbody { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }` });
	await p.addStyleTag({ content: OBSIDIAN_PDF_CSS });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	return p;
}

async function leaf(opts: PanelBuild): Promise<Page> {
	const p = await sheet(opts.width, opts.height);
	await p.evaluate((o) => window.__panel.build(o), opts);
	return p;
}

async function rest(p: Page): Promise<void> {
	await p.waitForTimeout(450);
	await p.evaluate(() => window.__panel.frames(3));
}

const read = (p: Page): Promise<PanelProbe> => p.evaluate(() => window.__panel.read());

async function loaded(opts: PanelBuild, panel: "shut" | "open", wide?: number): Promise<Page> {
	const p = await leaf(opts);
	await p.evaluate((how) => window.__panel.load(how), panel);
	if (wide !== undefined) {
		await p.evaluate((px) => {
			window.__panel.widen(px);
			window.__panel.widened();
		}, wide);
	}
	await rest(p);
	await p.evaluate((c) => window.__panel.tidy(c), opts.collapsed);
	return p;
}

const inPane = (r: Rect, pane: Rect): boolean =>
	r.left >= pane.left - PX && r.right <= pane.right + PX && r.top >= pane.top - PX && r.bottom <= pane.bottom + PX;

function wrong(at: string, probe: PanelProbe): string[] {
	const out: string[] = [];
	if (probe.middle !== "the toolbar") out.push(`${at}: a press on its middle meets ${probe.middle}`);
	if (probe.blocked.length > 0) out.push(`${at}: ${probe.blocked.length} of ${probe.controls} buttons are out of reach (${probe.blocked[0]})`);
	if (!inPane(probe.box, probe.pane)) out.push(`${at}: leaves the pane`);
	return out;
}

async function deadTaps(p: Page, at: string, collapsed: boolean, colours = true): Promise<string[]> {
	const cdp = await p.context().newCDPSession(p);
	const tap = async (spot: { x: number; y: number }): Promise<void> => {
		await penPress(cdp, spot.x, spot.y);
		await penRelease(cdp, spot.x, spot.y);
		await p.evaluate(() => window.__panel.frames(3));
	};
	try {
		if (collapsed) {
			await tap(await p.evaluate(() => window.__panel.handle()));
			if ((await read(p)).controls < 2) return [`${at}: a pen tap on the round button did nothing`];
		}
		const nib = await p.evaluate(() => window.__panel.nib());
		await tap(nib);
		if ((await p.evaluate(() => window.__panel.swatch())) === null) await tap(nib);
		if ((await p.evaluate(() => window.__panel.tool())) !== nib.tool) return [`${at}: a pen tap on the ${nib.tool} button did nothing`];
		if (!colours) return [];
		const swatch = await p.evaluate(() => window.__panel.swatch());
		if (!swatch) return [`${at}: a second pen tap on the ${nib.tool} button opened no pop`];
		const before = await p.evaluate(() => window.__panel.colour());
		await tap(swatch);
		return (await p.evaluate(() => window.__panel.colour())) === before ? [`${at}: a pen tap on a colour did nothing`] : [];
	} finally {
		await p.evaluate((c) => window.__panel.tidy(c), collapsed);
	}
}

async function take(p: Page, dx: number, dy = 0): Promise<() => Promise<void>> {
	const from = await p.evaluate(() => window.__panel.handle());
	await p.mouse.move(from.x, from.y);
	await p.mouse.down();
	await p.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
	return () => p.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
}

async function drop(p: Page, dx: number, dy = 0): Promise<string> {
	await (await take(p, dx, dy))();
	await p.mouse.up();
	await rest(p);
	return p.evaluate(() => window.__panel.saved());
}

const round = (r: Rect): number[] => [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 10) / 10);

function late(film: readonly PanelFrame[], inset: number): string[] {
	const out: string[] = [];
	film.forEach((f, i) => {
		const reaches = [f.reach, film[i - 1]?.reach ?? f.reach];
		if (f.under) out.push(`frame ${i}: under the panel (${f.left} at ${f.reach})`);
		else if (!reaches.some((reach) => Math.abs(f.left - reach - inset) <= 1)) out.push(`frame ${i}: at ${f.left} with the panel at ${reaches.join(" and ")}`);
	});
	return out;
}

describe("PDF-PAGE-PANEL-01: the page panel does not cover the toolbar", () => {
	for (const corner of LEFT) {
		for (const [what, collapsed] of FORMS) {
			const opts = { corner, width: 1000, height: 900, collapsed };
			it(`${corner}, ${what}: free with the panel shut`, async () => {
				const p = await loaded(opts, "shut");
				const now = await read(p);
				expect(now.saved).toBe(corner);
				expect(now.reach).toBe(0);
				expect(wrong("panel shut", now)).toEqual([]);
				expect(await deadTaps(p, "panel shut", collapsed)).toEqual([]);
			});

			it(`${corner}, ${what}: free with the panel open, and back at its place when it shuts`, async () => {
				const p = await loaded(opts, "shut");
				const before = await read(p);
				const found: string[] = [];
				for (const wide of [140, 260, 500]) {
					await p.evaluate((px) => {
						window.__panel.widen(px);
						window.__panel.widened();
						window.__panel.open();
					}, wide);
					await rest(p);
					const open = await read(p);
					console.log(JSON.stringify({ corner, what, reach: open.reach, box: round(open.box), middle: open.middle, blocked: open.blocked.length, of: open.controls }));
					expect(open.reach, "the panel is open").toBeCloseTo(wide, 0);
					expect(open.saved, "the saved place").toBe(corner);
					found.push(...wrong(`panel ${wide}`, open));
					if (open.box.left - open.reach - (before.box.left - before.pane.left) > 1) found.push(`panel ${wide}: further from the panel than from the pane's edge`);
					found.push(...(await deadTaps(p, `panel ${wide}`, collapsed)));
					await p.evaluate(() => window.__panel.shut());
					await rest(p);
					expect(round((await read(p)).box), "back at its place").toEqual(round(before.box));
				}
				expect(found).toEqual([]);
			});
		}
	}
});

describe("PDF-PAGE-PANEL-01: the toolbar moves with the panel", () => {
	for (const corner of ["top-left", "left-edge"] as const) {
		for (const [what, collapsed] of FORMS) {
			const opts = { corner, width: 1000, height: 900, collapsed };
			const inset = collapsed ? 11 : 8;

			it(`${corner}, ${what}: with the slide, out and back`, async () => {
				const p = await loaded(opts, "shut");
				const out = await p.evaluate(() => window.__panel.film(500, () => window.__panel.open()));
				const back = await p.evaluate(() => window.__panel.film(500, () => window.__panel.shut()));
				console.log(JSON.stringify({ corner, what, out: out.length, moving: new Set(out.map((f) => f.reach)).size, last: out[out.length - 1], back: back[back.length - 1] }));
				expect(new Set(out.map((f) => f.reach)).size, "a slide was filmed").toBeGreaterThan(4);
				expect(out[out.length - 1]!.reach).toBeCloseTo(140, 0);
				expect(late(out, inset)).toEqual([]);
				expect(late(back, inset)).toEqual([]);
			});

			it(`${corner}, ${what}: with a drag on the panel's edge`, async () => {
				const p = await loaded(opts, "open");
				const film = await p.evaluate(() =>
					window.__panel.film(500, () => {
						const widths = [150, 170, 200, 230, 260, 240, 210, 190, 175];
						const step = (): void => {
							const px = widths.shift();
							if (px === undefined) return window.__panel.widened();
							window.__panel.widen(px);
							requestAnimationFrame(step);
						};
						step();
					})
				);
				expect(film[film.length - 1]!.reach).toBeCloseTo(175, 0);
				expect(late(film, inset)).toEqual([]);
			});

			it(`${corner}, ${what}: from the first frame of a PDF that opens with the panel out`, async () => {
				const p = await leaf(opts);
				const film = await p.evaluate(() => window.__panel.film(400, () => window.__panel.load("open")));
				expect(film[0]!.reach).toBeCloseTo(140, 0);
				expect(late(film, inset)).toEqual([]);
			});

			it(`${corner}, ${what}: with the slide of a PDF that opens and brings the panel out`, async () => {
				const p = await leaf(opts);
				const film = await p.evaluate(() =>
					window.__panel.film(700, () => {
						window.__panel.load("shut");
						requestAnimationFrame(() => window.__panel.open());
					})
				);
				expect(film[film.length - 1]!.reach).toBeCloseTo(140, 0);
				expect(late(film, inset)).toEqual([]);
			});

			it(`${corner}, ${what}: into a second PDF in the same tab, and with the first one gone`, async () => {
				const p = await loaded(opts, "open", 260);
				const second = await p.evaluate(() =>
					window.__panel.film(500, () => {
						window.__panel.unload();
						window.__panel.load("open");
					})
				);
				expect(second[0]!.reach).toBeCloseTo(140, 0);
				expect(late(second, inset)).toEqual([]);
				const gone = await p.evaluate(() => window.__panel.film(300, () => window.__panel.unload()));
				expect(gone[0]!.reach).toBe(0);
				expect(late(gone, inset)).toEqual([]);
			});

			it(`${corner}, ${what}: when the toolbar comes up with the panel already open`, async () => {
				const p = await loaded(opts, "open");
				await p.evaluate(() => window.__panel.mode("hide"));
				await rest(p);
				const film = await p.evaluate(() => window.__panel.film(300, () => window.__panel.mode("show")));
				expect(film[0]!.reach).toBeCloseTo(140, 0);
				expect(late(film, inset)).toEqual([]);
			});
		}

		it(`${corner}: never while the pen is down, and right after the lift`, async () => {
			const p = await loaded({ corner, width: 1000, height: 900, collapsed: false }, "shut");
			await p.evaluate(() => {
				window.__panel.pen("pointerdown", 100, 150);
				for (let i = 1; i <= 10; i++) window.__panel.pen("pointermove", 100 + 5 * i, 150);
			});
			const down = await p.evaluate(() => window.__panel.film(500, () => window.__panel.open()));
			expect(down[down.length - 1]!.reach).toBeCloseTo(140, 0);
			expect([...new Set(down.map((f) => f.left))], "it stood still under the pen").toEqual([8]);
			const up = await p.evaluate(() => window.__panel.film(300, () => window.__panel.pen("pointerup", 150, 150)));
			expect(late(up, 8)).toEqual([]);
		});

	}
});

describe("PDF-PAGE-PANEL-01: a tab behind another one", () => {
	const WAYS: [string, (opts: PanelBuild) => Promise<Page>][] = [
		["the first pen of the session lands in a note", async (opts) => {
			const p = await loaded(opts, "open");
			await p.evaluate(() => window.__panel.front(false));
			await rest(p);
			expect(await p.evaluate(() => window.__panel.penInANote()), "the toolbar was built anew").toBe(true);
			return p;
		}],
		["the tab is left 80 ms after the panel was opened", async (opts) => {
			const p = await loaded(opts, "shut");
			await p.evaluate(() => window.__panel.open());
			await p.waitForTimeout(80);
			await p.evaluate(() => window.__panel.front(false));
			return p;
		}],
		["the PDF is loaded there", async (opts) => {
			const p = await leaf(opts);
			await p.evaluate(() => {
				window.__panel.front(false);
				window.__panel.load("open");
			});
			return p;
		}],
	];
	for (const [way, go] of WAYS) {
		it(`${way}: right of the panel from the first frame it is seen again`, async () => {
			const found: string[] = [];
			for (const [corner, collapsed] of [["top-left", false], ["top-left", true], ["left-edge", false]] as const) {
				const p = await go({ corner, width: 1000, height: 900, collapsed });
				await rest(p);
				const film = await p.evaluate(() => window.__panel.film(300, () => window.__panel.front(true)));
				expect(film[0]!.reach).toBeCloseTo(140, 0);
				found.push(...late(film, collapsed ? 11 : 8).slice(0, 2).map((line) => `${corner}, ${collapsed ? "the round button" : "the strip"}: ${line}`));
				found.push(...wrong(corner, await read(p)));
			}
			expect(found).toEqual([]);
		});
	}
});

describe("PDF-PAGE-PANEL-01: little room beside the panel", () => {
	for (const width of [396, 300, 217, 200]) {
		for (const [what, collapsed] of FORMS) {
			it(`a pane ${width} px wide with the panel as wide as it goes: ${what} stays inside and can be pressed`, async () => {
				const found: string[] = [];
				for (const corner of LEFT) {
					const p = await loaded({ corner, width, height: 900, collapsed }, "open", 9999);
					const now = await read(p);
					console.log(JSON.stringify({ width, corner, what, reach: now.reach, box: round(now.box), middle: now.middle, blocked: now.blocked.length, of: now.controls }));
					expect(now.reach).toBeCloseTo(Math.floor(Math.max(350, width) / 2), 0);
					found.push(...wrong(corner, now), ...(await deadTaps(p, corner, collapsed, width >= 300)));
				}
				expect(found).toEqual([]);
			});
		}
	}

	it("with room enough beside the panel the middle and right places do not move", async () => {
		await Promise.all(OTHERS.flatMap((corner) => FORMS.map(async ([what, collapsed]) => {
			const p = await loaded({ corner, width: 1000, height: 900, collapsed }, "shut");
			const before = await read(p);
			await p.evaluate(() => window.__panel.open());
			await rest(p);
			const now = await read(p);
			expect(now.reach).toBeCloseTo(140, 0);
			expect(round(now.box), `${corner}, ${what}`).toEqual(round(before.box));
		})));
	});

	for (const width of [1000, 700, 560, 390]) {
		it(`a pane ${width} px wide with the panel as wide as it goes: the middle and right places are free too`, async () => {
			const found: string[] = [];
			for (const corner of OTHERS) {
				const p = await loaded({ corner, width, height: 900, collapsed: false }, "open", 9999);
				const now = await read(p);
				console.log(JSON.stringify({ width, corner, reach: now.reach, box: round(now.box), blocked: now.blocked.length, of: now.controls }));
				found.push(...wrong(corner, now));
				if (now.box.left < now.reach - PX) found.push(`${corner}: its left end is under the panel (${Math.round(now.box.left)} at ${now.reach})`);
			}
			expect(found).toEqual([]);
		});
	}
});

describe("PDF-PAGE-PANEL-01: pops and drag spots", () => {
	for (const [width, wide, places] of [[1000, 260, LEFT], [560, 280, LEFT], [396, 198, LEFT], [360, 180, LEFT.slice(0, 3)]] as const) {
		for (const tool of ["pen", "highlighter"] as const) {
			it(`a pane ${width} px wide, panel ${wide}: the ${tool}'s pop stands beside the panel, inside the pane`, async () => {
				const found: string[] = [];
				for (const corner of places) {
					const p = await loaded({ corner, width, height: 900, collapsed: false }, "shut", wide);
					await p.evaluate((t) => window.__panel.pop(t), tool);
					await p.evaluate(() => window.__panel.open());
					await rest(p);
					found.push(...wrong(`${corner}, the strip`, await read(p)));
					const went = await p.evaluate((t) => window.__panel.pop(t, true), tool);
					const pop = await p.evaluate((t) => window.__panel.pop(t), tool);
					console.log(JSON.stringify({ width, corner, tool, reach: pop.reach, went: round(went.box), pop: round(pop.box), middle: pop.middle }));
					if (`${round(went.box)}` !== `${round(pop.box)}`) found.push(`${corner}: open while the panel came out it went to ${round(went.box)}, a fresh one opens at ${round(pop.box)}`);
					if (pop.box.left < pop.reach - PX) found.push(`${corner}: under the panel (${Math.round(pop.box.left)} at ${pop.reach})`);
					if (!inPane(pop.box, pop.pane)) found.push(`${corner}: leaves the pane ${round(pop.box)} of ${round(pop.pane)}`);
					if (pop.middle !== "a pop") found.push(`${corner}: its middle meets ${pop.middle}`);
				}
				expect(found).toEqual([]);
			});
		}
	}

	for (const [width, wide] of [[1000, 260], [396, 198]] as const) for (const how of ["the page busy for all of the slide", "a style sheet that turns the slide off"] as const) {
		it(`a pane ${width} px wide, panel ${wide}, out and shut in one step, ${how}: a pop that is open stands where a fresh one opens`, async () => {
			const found: string[] = [], busy = how === "the page busy for all of the slide";
			for (const tool of ["pen", "highlighter"] as const) {
				const p = await loaded({ corner: "top-left", width, height: 900, collapsed: false }, "shut", wide);
				if (!busy) await p.addStyleTag({ content: ".pdf-content-container, .pdf-content-container * { transition: none !important; }" });
				await p.evaluate((t) => window.__panel.pop(t), tool);
				for (const way of ["open", "shut"] as const) {
					const reach = (await p.evaluate(([w, held]) => window.__panel.film(600, () => {
						window.__panel[w]();
						if (held) requestAnimationFrame(() => { const end = performance.now() + 320; while (performance.now() < end); });
					}), [way, busy] as const)).map((f) => Math.round(f.reach));
					expect(reach.filter((r) => r > 0 && r < wide), "premise: no frame shows the panel on its way").toEqual([]);
					await rest(p);
					const went = await p.evaluate((t) => window.__panel.pop(t, true), tool);
					const pop = await p.evaluate((t) => window.__panel.pop(t), tool);
					console.log(JSON.stringify({ width, tool, way, reach: pop.reach, went: round(went.box), pop: round(pop.box), middle: went.middle }));
					expect(pop.reach, "premise: the panel is there, or gone").toBeCloseTo(way === "open" ? wide : 0, 0);
					if (`${round(went.box)}` !== `${round(pop.box)}`) found.push(`${tool}, ${way}: it went to ${round(went.box)}, a fresh one opens at ${round(pop.box)}`);
					if (!inPane(went.box, went.pane)) found.push(`${tool}, ${way}: ${Math.round(went.box.right - went.pane.right)} px past the pane's right edge`);
				}
			}
			expect(found).toEqual([]);
		});
	}

	it("a round button let go beside the panel takes the left place, and one let go on the middle place takes that", async () => {
		const opts = { corner: "top-right", width: 700, height: 900, collapsed: true };
		const beside = await loaded(opts, "open", 200);
		expect(await drop(beside, 270 - 672)).toBe("top-left");
		const there = await read(beside);
		expect(wrong("dropped", there)).toEqual([]);
		expect(await drop(beside, 350 - 228)).toBe("top-center");
		expect(await drop(beside, 640 - 350)).toBe("top-right");
	});

	for (const [width, wide, mobile, collapsed, strays] of [
		[700, 140, false, false, 0], [760, 140, false, false, 0], [900, 240, false, false, 0], [600, 140, false, false, 20], [780, 140, false, false, -20],
		[820, 275, true, false, 0], [390, 140, true, false, 0], [390, 275, true, true, 0],
		[390, 140, true, true, 20], [360, 140, true, true, 20], [390, 140, false, true, 23], [360, 275, true, true, -20],
	] as const) {
		it(`a pane ${width} px wide, panel ${wide}${collapsed ? ", the round button" : ""}${mobile ? " in the app" : ""}: dragged straight down the toolbar keeps its side`, async () => {
			await Promise.all((collapsed ? ["left", "center", "right"] : ["left", "center"]).map(async (side) => {
				const p = await loaded({ corner: `top-${side}`, width, height: 760, collapsed, mobile }, "shut", mobile ? undefined : wide);
				const before = await read(p);
				await p.evaluate((px) => {
					if (px === 275) window.__panel.outline();
					window.__panel.open();
				}, wide);
				await rest(p);
				expect((await read(p)).reach).toBeCloseTo(wide, 0);
				expect(await drop(p, strays, 610), `from the top, ${side}`).toBe(`bottom-${side}`);
				await p.evaluate(() => window.__panel.shut());
				await rest(p);
				const after = await read(p);
				expect(after.reach).toBe(0);
				expect(after.box.left, `${side}, with the panel shut again`).toBeCloseTo(before.box.left, 0);
			}));
		});
	}

	it("a round button let go beside the panel stands there when a setting lays it out again in flight", async () => {
		const p = await loaded({ corner: "top-right", width: 700, height: 900, collapsed: true }, "open", 200);
		await p.evaluate(() => window.__panel.refreshInFlight());
		expect(await drop(p, 270 - 672)).toBe("top-left");
		expect(await p.evaluate(() => window.__panel.caught()), "laid out again in flight").toBe(true);
		const now = await read(p);
		expect(now.box.left).toBeCloseTo(now.reach + 11, 0);
		expect(wrong("dropped", now)).toEqual([]);
	});

	it("the round button's name stands at the button, with the panel open as with it shut", async () => {
		for (const corner of ["top-left", "left-edge"]) {
			const p = await loaded({ corner, width: 1000, height: 900, collapsed: true }, "shut");
			const hovered = async (): Promise<{ shown: boolean; dx: number; dy: number }> => {
				const on = await p.evaluate(() => window.__panel.handle());
				await p.mouse.move(700, 600);
				await p.mouse.move(on.x, on.y);
				await p.waitForTimeout(450);
				return p.evaluate(() => window.__panel.name());
			};
			const shut = await hovered();
			expect(shut.shown, corner).toBe(true);
			await p.evaluate(() => window.__panel.open());
			await rest(p);
			expect(await hovered(), corner).toEqual(shut);
		}
	});

	it("a round button let go left of the middle takes the left place with the panel shut, as before", async () => {
		const shut = await loaded({ corner: "top-right", width: 700, height: 900, collapsed: true }, "shut");
		expect(await drop(shut, 200 - 672)).toBe("top-center");
		expect(await drop(shut, 180 - 350)).toBe("top-left");
	});
});

describe("PDF-PAGE-PANEL-01: the panel comes or goes while the toolbar is held", () => {
	const middle = (r: Rect): { x: number; y: number } => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

	for (const [width, wide, corner, collapsed, first, dx, dy, mobile] of [
		[1000, 140, "top-left", false, "shut", 150, 60, false], [1000, 140, "top-left", false, "open", 0, 250, false],
		[1000, 140, "left-edge", false, "shut", 500, 30, false], [1000, 140, "right-edge", true, "open", -500, 30, false],
		[700, 140, "top-left", false, "shut", 150, 60, false], [700, 140, "top-left", false, "open", 0, 250, false],
		[700, 350, "top-left", false, "open", -86, 30, false],
		[700, 200, "top-right", true, "shut", -402, 0, false], [700, 200, "top-right", true, "open", -402, 0, false],
		[390, 140, "top-left", true, "shut", 20, 300, true], [390, 140, "top-left", false, "open", 0, 300, true],
	] as const) {
		const last: "open" | "shut" = first === "shut" ? "open" : "shut";
		it(`a pane ${width} px wide, ${collapsed ? "the round button" : "the strip"} from ${corner} moved ${dx},${dy}, the panel ${last}s: still in the hand, then at the nearest place`, async () => {
			const p = await loaded({ corner, width, height: 900, collapsed, mobile }, last, mobile ? undefined : wide);
			const places = await p.evaluate(() => window.__panel.places());
			await p.evaluate((how) => window.__panel[how](), first);
			await rest(p);
			const found: string[] = [];
			const on = await take(p, dx, dy);
			const held = await read(p);
			const film = await p.evaluate((how) => window.__panel.film(500, () => window.__panel[how]()), last);
			const off = film.filter((f) => Math.abs(f.left - held.box.left) > PX || Math.abs(f.right - held.box.right) > PX);
			if (off.length > 0) found.push(`in the hand it goes from ${round(held.box)} to ${off[off.length - 1]!.left}`);
			await on();
			const seen = middle((await read(p)).box);
			await p.mouse.up();
			await rest(p);
			const now = await read(p);
			expect(now.reach).toBeCloseTo(last === "open" ? wide : 0, 0);
			const far = (place: string): number => Math.round(Math.hypot(places[place]!.x - seen.x, places[place]!.y - seen.y));
			const best = Object.keys(places).filter((place) => place.endsWith("edge") === corner.endsWith("edge")).reduce((a, b) => (far(b) < far(a) ? b : a));
			console.log(JSON.stringify({ width, corner, collapsed, last, seen, best, far: far(best), saved: now.saved, goes: far(now.saved), box: round(now.box) }));
			if (far(now.saved) - far(best) > 24) found.push(`let go ${far(best)} px from ${best} it goes to ${now.saved}, ${far(now.saved)} px away`);
			const [at, its] = [middle(now.box), places[now.saved]!];
			if (Math.hypot(at.x - its.x, at.y - its.y) > 1) found.push(`it stands at ${round(now.box)}, not at its place`);
			found.push(...wrong("let go", now));
			expect(found).toEqual([]);
		});
	}

	it("let go while the pen writes on the page: the place beside the panel that came out, and there after the lift", async () => {
		const p = await loaded({ corner: "top-right", width: 700, height: 900, collapsed: true }, "shut", 200);
		const pen = (type: string, x: number): Promise<void> => p.evaluate(([t, px]) => window.__panel.pen(t, px, 300), [type, x] as const);
		for (const type of ["pointerdown", "pointerup"]) await pen(type, 100);
		await rest(p);
		await p.evaluate(() => window.__panel.tidy(true));
		await (await take(p, 270 - 672))();
		await pen("pointerdown", 100);
		await pen("pointermove", 120);
		await p.evaluate(() => window.__panel.open());
		await rest(p);
		await p.mouse.up();
		await rest(p);
		expect((await read(p)).saved).toBe("top-left");
		await pen("pointerup", 120);
		await rest(p);
		const now = await read(p);
		expect(now.box.left).toBeCloseTo(now.reach + 11, 0);
		expect(wrong("after the lift", now)).toEqual([]);
	});

	const comes = async (p: Page): Promise<void> => {
		await p.evaluate(() => window.__panel.open());
		await rest(p);
	};
	const ENDS: [string, "shut" | "open", (p: Page) => Promise<unknown>][] = [
		["the system takes the pointer", "shut", async (p) => {
			await comes(p);
			await p.evaluate(() => window.__panel.cancel());
		}],
		["Escape", "shut", async (p) => {
			await comes(p);
			await p.keyboard.press("Escape");
		}],
		["Escape, the panel gone", "open", async (p) => {
			await p.evaluate(() => window.__panel.shut());
			await rest(p);
			await p.keyboard.press("Escape");
		}],
		["the tab left, let go, the tab shown again", "shut", async (p) => {
			await comes(p);
			await p.evaluate(() => window.__panel.front(false));
			await rest(p);
			await p.mouse.up();
			await rest(p);
			await p.evaluate(() => window.__panel.front(true));
		}],
		["the tab left and shown again, let go", "shut", async (p) => {
			await comes(p);
			await p.evaluate(() => window.__panel.front(false));
			await rest(p);
			await p.evaluate(() => window.__panel.front(true));
			await rest(p);
			await p.mouse.up();
		}],
		["the PDF closed, let go", "open", async (p) => {
			await p.evaluate(() => window.__panel.unload());
			await rest(p);
			await p.mouse.up();
		}],
		["another PDF with its panel out, let go", "shut", async (p) => {
			await p.evaluate(() => window.__panel.load("open"));
			await rest(p);
			await p.mouse.up();
		}],
		["the toolbar built anew", "shut", async (p) => {
			await comes(p);
			expect(await p.evaluate(() => window.__panel.penInANote()), "the toolbar was built anew").toBe(true);
		}],
	];
	for (const [how, first, end] of ENDS) {
		it(`${how}: at its place beside the panel, and it can be taken again`, async () => {
			const found: string[] = [];
			await Promise.all(([["top-left", false], ["left-edge", true]] as const).map(async ([corner, collapsed]) => {
				const p = await loaded({ corner, width: 1000, height: 900, collapsed }, first);
				await take(p, first === "open" ? -200 : 60, 40);
				await end(p);
				await rest(p);
				const now = await read(p);
				const inset = now.controls === 1 ? 11 : 8;
				if (Math.abs(now.box.left - now.reach - inset) > 1) found.push(`${corner}: at ${now.box.left} with the panel at ${now.reach}`);
				if (now.saved !== corner) found.push(`${corner}: the saved place is ${now.saved}`);
				found.push(...wrong(corner, now));
				await p.mouse.up();
				const taken = await drop(p, 800);
				if (taken !== corner.replace("left", "right")) found.push(`${corner}: dragged to the right it takes ${taken}`);
			}));
			expect(found).toEqual([]);
		});
	}
});

describe("PDF-PAGE-PANEL-01: a note's and a board's toolbar drop as before", () => {
	for (const [kind, collapsed] of [["note", false], ["note", true], ["board", false]] as const) {
		it(`${kind}, ${collapsed ? "the round button" : "the strip"}: each drop takes the nearest place, the numbers`, async () => {
			const p = await sheet(1000, 900);
			await p.evaluate(([k, c]) => window.__panel.other(k, "top-left", c), [kind, collapsed] as const);
			const boxes = [round((await read(p)).box)];
			for (const [dx, dy, place] of [[20, 700, "bottom-left"], [0, -430, "middle-left"], [900, 0, "middle-right"], [-900, -20, "middle-left"]] as const) {
				expect(await drop(p, dx, dy), `moved ${dx},${dy}`).toBe(place);
				const now = await read(p);
				expect(wrong(place, now)).toEqual([]);
				boxes.push(round(now.box));
			}
			console.log(`PLACE ${kind} ${collapsed ? "button" : "strip"} ${JSON.stringify(boxes)}`);
		});
	}
});

describe("PDF-PAGE-PANEL-01: phones, tablets, and an app that reads right to left", () => {
	for (const [width, height] of [[820, 1100], [390, 760]] as const) {
		it(`the mobile app, ${width} px wide: the left places are free of the thumbnails and of the outline`, async () => {
			const found: string[] = [];
			await Promise.all(LEFT.flatMap((corner) => FORMS.map(async ([what, collapsed]) => {
				const p = await loaded({ corner, width, height, collapsed, mobile: true }, "open");
				const thumbs = await read(p);
				expect(thumbs.reach).toBeCloseTo(140, 0);
				found.push(...wrong(`${corner}, ${what}, thumbnails`, thumbs));
				await p.evaluate(() => window.__panel.outline());
				await rest(p);
				const outline = await read(p);
				expect(outline.reach).toBeCloseTo(275, 0);
				found.push(...wrong(`${corner}, ${what}, outline`, outline));
			})));
			expect(found).toEqual([]);
		});
	}

	it("right to left: the panel stands at the right and the left places do not move", async () => {
		for (const corner of LEFT) {
			const p = await loaded({ corner, width: 1000, height: 900, collapsed: false, rtl: true }, "shut");
			const before = await read(p);
			await p.evaluate(() => window.__panel.open());
			await rest(p);
			const now = await read(p);
			expect(round(now.box)).toEqual(round(before.box));
			expect(wrong(corner, now)).toEqual([]);
		}
	});
});

describe("PDF-PAGE-PANEL-01: what stays as it was", () => {
	it("every place, with no panel out: strip, round button and pop, the numbers", async () => {
		for (const width of [1000, 390]) {
			await Promise.all([...LEFT, ...OTHERS].map(async (corner) => {
				const p = await loaded({ corner, width, height: 900, collapsed: false }, "shut");
				const numbers = async (): Promise<unknown[]> => {
					const strip = round((await read(p)).box);
					const pop = round((await p.evaluate(() => window.__panel.pop("pen"))).box);
					await p.evaluate(() => window.__panel.fold(true));
					const button = round((await read(p)).box);
					await p.evaluate(() => window.__panel.fold(false));
					return [strip, pop, button];
				};
				const fresh = await numbers();
				console.log(`PLACE ${width} ${corner} ${JSON.stringify(fresh)}`);
				await p.evaluate(() => window.__panel.open());
				await rest(p);
				await p.evaluate(() => window.__panel.shut());
				await rest(p);
				expect(await numbers(), `${corner} at ${width} after the panel was out`).toEqual(fresh);
			}));
		}
	});

	it("the panel's box is read for a change of the panel, never for a scroll or a stroke", async () => {
		const p = await loaded({ corner: "left-edge", width: 1000, height: 900, collapsed: false }, "open");
		const count = (): Promise<number> => p.evaluate(() => window.__panel.reads());
		const rebuilt = await p.evaluate(async () => {
			const { frames, pen } = window.__panel;
			const strip = document.querySelector(".handwriting-mobile-tools");
			for (const type of ["pointerdown", "pointermove", "pointerup"]) pen(type, 60, 60);
			await frames(30);
			return strip !== document.querySelector(".handwriting-mobile-tools");
		});
		expect(rebuilt, "the first pen contact is behind us").toBe(true);
		const before = await count();
		await p.evaluate(async () => {
			const { scroller, frames, pen } = window.__panel;
			for (let i = 0; i < 90; i++) {
				scroller().scrollTop += i < 45 ? 20 : -20;
				await frames(1);
			}
			pen("pointerdown", 60, 100);
			for (let i = 1; i <= 240; i++) {
				pen("pointermove", 60 + (i % 180), 100 + i / 2);
				if (i % 3 === 0) await frames(1);
			}
			pen("pointerup", 120, 220);
			await frames(30);
		});
		expect((await count()) - before, "reads over 90 scrolled frames and a stroke of 240 samples").toBe(0);
		const painted = await p.evaluate(async () => (await window.__panel.film(500, () => window.__panel.shut())).filter((f) => f.reach > 0).length);
		const reads = (await count()) - before;
		console.log(JSON.stringify({ reads, painted }));
		expect(reads, "reads over one slide").toBeLessThanOrEqual(painted + 4);
	});
});
