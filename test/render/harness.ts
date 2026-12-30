import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium, webkit, type Browser, type Page } from "playwright";
import type {
	ClearanceProbe,
	DragProbe,
	MobileChromeProbe,
	MoreRowProbe,
	PopBox,
	ReadoutProbe,
	SourceViewStripProbe,
	StripGridProbe,
} from "./stripPage";
import type {
	FoldOrderOptions,
	FoldProbe,
	HiddenBoxProbe,
	ReflowProbe,
	RowWidthProbe,
} from "./foldOrderPage";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import rawStyles from "../../styles.css?raw";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

export const stylesCss = (): string => rawStyles;

export async function openPaperPicker(browser: Browser, width: number, current = "lines", global = "dots", dark = false): Promise<Page> {
	const page = await browser.newPage({ viewport: { width, height: 700 } });
	await injectSheets(page, "paper picker", {});
	await page.addStyleTag({ content: `body { margin:0; padding:12px; box-sizing:border-box; background:${dark ? "#181818" : "#eeeeee"}; }
body { --background-primary:${dark ? "#242424" : "#ffffff"}; --background-secondary:${dark ? "#303030" : "#f6f6f6"}; --background-modifier-border:${dark ? "#606060" : "#cccccc"}; --text-normal:${dark ? "#eeeeee" : "#222222"}; --text-muted:${dark ? "#bbbbbb" : "#666666"}; --text-on-accent:#ffffff; }
.modal { position:relative; box-sizing:border-box; width:700px; margin:12px auto; padding:20px; border:1px solid var(--background-modifier-border); border-radius:12px; background:var(--background-primary); color:var(--text-normal); }
.modal-title { font:600 20px sans-serif; margin:0 32px 6px 0; } .modal-close-button { position:absolute; right:8px; top:8px; } #picker-opener { position:absolute; opacity:0; }
` });
	await page.addScriptTag({ content: await pageBundle("./paperPickerPage.ts") });
	await page.evaluate(({current,global}) => { window.__paperPicker = window.openPaperPicker(current,global); }, {current,global});
	return page;
}

export const hostFixture = (name: string): string =>
	readFileSync(here(`./fixtures/${name}`), "utf8");

export const hostVars = (vars: Readonly<Record<string, string>>): string =>
	`:root {\n${Object.entries(vars)
		.map(([k, v]) => `\t${k}: ${v};`)
		.join("\n")}\n}`;

export const INJECTED = {
	loadBearing: {
		"--font-monospace": "monospace",
		"--background-modifier-border": "#dcddde",
	},
	cosmetic: {
		"--background-primary": "#ffffff",
		"--background-secondary": "#f2f3f5",
		"--text-normal": "#1f1f1f",
		"--text-muted": "#6a6a6a",
		"--text-faint": "#adadad",
		"--text-on-accent": "#ffffff",
		"--interactive-accent": "#7b6cd9",
	},
} as const;

export const BOX_SIZING_RESET = "*, *::before, *::after { box-sizing: border-box; }";

const bundles = new Map<string, string>();

async function pageBundle(entry: string): Promise<string> {
	const held = bundles.get(entry);
	if (held !== undefined) return held;
	const out = await build({
		entryPoints: [here(entry)],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: here(entry === "./paperPickerPage.ts" ? "./paperPickerObsidian.ts" : "../obsidian-stub.ts") },
	});
	const file = out.outputFiles[0];
	if (!file) throw new Error(`esbuild produced no output for ${entry}`);
	bundles.set(entry, file.text);
	return file.text;
}

const stripBundle = (): Promise<string> => pageBundle("./stripPage.ts");

export interface Harness {
	page: Page;
	close(): Promise<void>;
	pop(opts: { tool: "pen" | "highlighter" | "eraser"; presets: number }): Promise<PopBox>;
	readout(opts: { tool: "pen" | "highlighter" | "eraser"; presets: number }): Promise<ReadoutProbe>;
	moreRow(width: number): Promise<MoreRowProbe>;
	grid(opts: { width: number; open?: boolean }): Promise<StripGridProbe>;
	drag(opts: { from: number; to: number; step: number }): Promise<DragProbe>;
}

export interface OpenOptions {
	interfaceFont?: string;
	css?: string;
	hostCss?: string | readonly string[];
	deviceScaleFactor?: number;
}

async function injectSheets(
	page: Page,
	title: string,
	opts: {
		interfaceFont?: string;
		css?: string;
		hostCss?: string | readonly string[];
		skipPluginCss?: boolean;
	}
): Promise<void> {
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic })
		.map(([k, v]) => `${k}: ${v};`)
		.join("\n\t");
	await page.setContent(`<!doctype html><meta charset=utf-8><title>${title}</title>`);
	await page.addStyleTag({
		content: [
			BOX_SIZING_RESET,
			`:root {\n\t${vars}\n}`,
			`body { margin: 0; font-size: 16px; font-family: ${
				opts.interfaceFont ?? "Arial, sans-serif"
			}; }`,
		].join("\n"),
	});
	const host =
		opts.hostCss === undefined
			? []
			: typeof opts.hostCss === "string"
				? [opts.hostCss]
				: opts.hostCss;
	for (const sheet of host) await page.addStyleTag({ content: sheet });
	if (!opts.skipPluginCss) {
		await page.addStyleTag({ content: opts.css ?? stylesCss() });
	}
}

export async function openStrip(browser: Browser, opts: OpenOptions = {}): Promise<Harness> {
	const page = await browser.newPage({
		viewport: { width: 1400, height: 900 },
		...(opts.deviceScaleFactor === undefined
			? {}
			: { deviceScaleFactor: opts.deviceScaleFactor }),
	});
	await injectSheets(page, "chip geometry", opts);
	await page.addScriptTag({ content: await stripBundle() });
	await page.evaluate(() => {
		(window as unknown as { __pane: HTMLElement }).__pane = window.__hw.buildStrip();
	});
	return {
		page,
		close: () => page.close(),
		pop: (o) => page.evaluate((a) => window.__hw.popProbe(a), o),
		readout: (o) => page.evaluate((a) => window.__hw.readoutProbe(a), o),
		moreRow: (w) => page.evaluate((a) => window.__hw.moreRowProbe(a), w),
		grid: (o) => page.evaluate((a) => window.__hw.gridProbe(a), o),
		drag: (o) => page.evaluate((a) => window.__hw.dragProbe(a), o),
	};
}

export interface NoteZoomHarness {
	page: Page;
	close(): Promise<void>;
	probe(o: { mode: "auto" | "show" | "hide"; inking: boolean }): Promise<{
		exists: boolean;
		opacity: string;
		visibility: string;
		display: string;
		buttonCount: number;
		firstButtonFocusable: boolean;
	}>;
}

export async function openNoteZoomStrip(browser: Browser, opts: OpenOptions = {}): Promise<NoteZoomHarness> {
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	await injectSheets(page, "note zoom controls", opts);
	await page.addScriptTag({ content: await stripBundle() });
	await page.evaluate(() => {
		(window as unknown as { __pane: HTMLElement }).__pane = window.__hw.buildNoteZoomStrip();
	});
	return {
		page,
		close: () => page.close(),
		probe: (o) =>
			page.evaluate(
				a => window.__hw.noteZoomVisibilityProbe((window as unknown as { __pane: HTMLElement }).__pane, a),
				o,
			),
	};
}

export async function openSourceViewStrip(browser: Browser, opts: OpenOptions = {}): Promise<{
	page: Page;
	close(): Promise<void>;
	probe(): Promise<SourceViewStripProbe>;
}> {
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	await injectSheets(page, "source view strip", opts);
	await page.addScriptTag({ content: await stripBundle() });
	await page.evaluate(() => {
		(window as unknown as { __pane: HTMLElement }).__pane = window.__hw.buildSourceViewStrip();
	});
	return {
		page,
		close: () => page.close(),
		probe: () =>
			page.evaluate(() => window.__hw.sourceViewStripProbe((window as unknown as { __pane: HTMLElement }).__pane)),
	};
}

export type BrowserEngine = "chromium" | "webkit";

export async function launch(engine: BrowserEngine = "chromium"): Promise<Browser> {
	return (engine === "webkit" ? webkit : chromium).launch();
}

export type { Browser };

export interface LeafHarness {
	page: Page;
	close(): Promise<void>;
	probe(): Promise<ClearanceProbe>;
	reapply(): Promise<void>;
}

export interface LeafOptions {
	header: boolean;
	overlayHeader?: boolean;
	platform?: "android" | "ios";
	corner: ToolbarCorner;
	collapsed: boolean;
	width: number;
	hostCss?: string | readonly string[];
}

export async function openLeaf(browser: Browser, opts: LeafOptions): Promise<LeafHarness> {
	const page = await browser.newPage({
		viewport: { width: Math.max(opts.width + 60, 480), height: 800 },
		...(opts.platform ? { deviceScaleFactor: 3 } : {}),
	});
	await injectSheets(page, "header clearance", { hostCss: opts.hostCss });
	await page.addScriptTag({ content: await stripBundle() });
	await page.evaluate((o) => {
		(window as unknown as { __pane: HTMLElement }).__pane = window.__hw.buildLeaf(o);
	}, opts);
	return {
		page,
		close: () => page.close(),
		probe: () =>
			page.evaluate(
				(c) =>
					window.__hw.clearanceProbe(
						(window as unknown as { __pane: HTMLElement }).__pane,
						c
					),
				opts.collapsed
			),
		reapply: async () => {
			await page.evaluate((c) => window.__hw.reapplyCorner(c), opts.corner);
		},
	};
}

export interface MobileChromeHarness {
	page: Page;
	close(): Promise<void>;
	probe(corner: ToolbarCorner, collapsed?: boolean): Promise<MobileChromeProbe>;
	probeCurrent(collapsed?: boolean): Promise<MobileChromeProbe>;
}

export async function openMobileChrome(
	browser: Browser,
	opts: {
		hostCss?: string | readonly string[];
		platform?: "android" | "ios";
		width?: number;
		height?: number;
		latePluginCss?: boolean;
	} = {}
): Promise<MobileChromeHarness> {
	const page = await browser.newPage({
		viewport: { width: opts.width ?? 360, height: opts.height ?? 780 },
		deviceScaleFactor: 3,
	});
	await injectSheets(page, "mobile toolbar placement", {
		hostCss: opts.hostCss,
		skipPluginCss: opts.latePluginCss,
	});
	await page.addScriptTag({ content: await stripBundle() });
	if (opts.latePluginCss) {
		await page.evaluate(() => {
			const NativeObserver = window.ResizeObserver;
			let delivered!: () => void;
			const firstDelivery = new Promise<void>((resolve) => {
				delivered = resolve;
			});
			let pending = true;
			class DeliveryTrackedObserver extends NativeObserver {
				constructor(callback: ResizeObserverCallback) {
					super((entries, observer) => {
						callback(entries, observer);
						if (pending) {
							pending = false;
							delivered();
						}
					});
				}
			}
			Object.defineProperty(window, "ResizeObserver", {
				configurable: true,
				value: DeliveryTrackedObserver,
			});
			(
				window as unknown as { __hwFirstResizeDelivery: Promise<void> }
			).__hwFirstResizeDelivery = firstDelivery;
		});
	}
	await page.evaluate((platform) => {
		(window as unknown as { __pane: HTMLElement }).__pane =
			window.__hw.buildMobileChrome(platform);
	}, opts.platform ?? "android");
	if (opts.latePluginCss) {
		await page.evaluate(async () => {
			await (
				window as unknown as { __hwFirstResizeDelivery: Promise<void> }
			).__hwFirstResizeDelivery;
			const strip = document.querySelector<HTMLElement>(".handwriting-mobile-tools");
			const button = document.querySelector<HTMLElement>(".handwriting-tools-collapse");
			if (!strip || !button) throw new Error("mobile toolbar startup fixture is incomplete");
			const style = getComputedStyle(strip);
			strip.dataset.startupColumns = style.getPropertyValue("--hw-strip-cols").trim();
			strip.dataset.startupCell = style.getPropertyValue("--hw-strip-cell").trim();
			strip.dataset.startupButtonWidth = String(button.getBoundingClientRect().width);
		});
		await page.addStyleTag({ content: stylesCss() });
		await page.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
				)
		);
	}
	return {
		page,
		close: () => page.close(),
		probeCurrent: (collapsed = false) =>
			page.evaluate(
				(folded) =>
					window.__hw.mobileChromeProbe(
						(window as unknown as { __pane: HTMLElement }).__pane,
						folded
					),
				collapsed
			),
		probe: async (corner, collapsed = false) => {
			await page.evaluate(
				({ placement, folded }) => window.__hw.setMobileChromeState(placement, folded),
				{ placement: corner, folded: collapsed }
			);
			await page.evaluate(
				() =>
					new Promise<void>((resolve) =>
						requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
					)
			);
			return page.evaluate(
				(folded) =>
					window.__hw.mobileChromeProbe(
						(window as unknown as { __pane: HTMLElement }).__pane,
						folded
					),
				collapsed
			);
		},
	};
}

export interface FoldHarness {
	page: Page;
	close(): Promise<void>;
	probe(): Promise<FoldProbe>;
	rowWidths(): Promise<RowWidthProbe>;
	pickUpWidth(): Promise<{ idle: number; dragging: number }>;
	hidden(): Promise<HiddenBoxProbe>;
	setWidth(width: number): Promise<void>;
	setWidthUnsettled(width: number): Promise<void>;
	armReflow(): Promise<void>;
	readReflow(): Promise<ReflowProbe>;
}

export async function openFoldOrder(
	browser: Browser,
	opts: FoldOrderOptions & { viewport: number; hostCss?: string | readonly string[] }
): Promise<FoldHarness> {
	const page = await browser.newPage({ viewport: { width: opts.viewport, height: 900 } });
	await injectSheets(page, "fold order", { hostCss: opts.hostCss });
	await page.addScriptTag({ content: await pageBundle("./foldOrderPage.ts") });
	const { viewport: _viewport, hostCss: _hostCss, ...build } = opts;
	await page.evaluate(() => window.__fold.armReflowCounter());
	await page.evaluate((o) => window.__fold.buildFoldOrder(o), build);
	const settle = async (): Promise<void> => {
		await page.evaluate(
			() =>
				new Promise<void>((done) => {
					requestAnimationFrame(() => requestAnimationFrame(() => done()));
				})
		);
	};
	await settle();
	return {
		page,
		close: () => page.close(),
		probe: () => page.evaluate(() => window.__fold.foldProbe()),
		rowWidths: () => page.evaluate(() => window.__fold.rowWidths()),
		pickUpWidth: () => page.evaluate(() => window.__fold.pickUpWidth()),
		hidden: () => page.evaluate(() => window.__fold.hiddenBoxes()),
		armReflow: () => page.evaluate(() => window.__fold.resetReflowCounter()),
		readReflow: () => page.evaluate(() => window.__fold.readReflowCounter()),
		setWidth: async (width) => {
			await page.setViewportSize({ width, height: 900 });
			await settle();
		},
		setWidthUnsettled: async (width) => {
			await page.setViewportSize({ width, height: 900 });
		},
	};
}
