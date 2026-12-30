import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";

import { HandwritingPlugin, HandwritingSettingTab } from "../main";
import { inlineInk, InkOverlayPlugin } from "../inline/InkOverlay";
import { armPrintSwap, disarmPrintSwaps, printing, printInkPage } from "../inline/EmbedInkPrint";
import { contrastRatio, EXPORT_MIN_CONTRAST, exportInkColor, relativeLuminance, resetInkTheme, setInkExportReadability } from "../ink/InkTheme";
import { DEFAULT_SETTINGS } from "../settings/SettingsModel";
import type { InkStroke } from "../ink/Stroke";
import { sha256 } from "../pdf/Sha256";

const DARK = "#1e1e1e";
const WHITE = "#ffffff";
const PEN_BLACK = "#000000";
const PEN_WHITE = "#f4f4f2";

type Settings = Record<string, unknown>;
type Command = { id: string; checkCallback(checking: boolean): boolean };

function line(id: string, color: string, tool: InkStroke["tool"], from: [number, number], to: [number, number]): InkStroke {
	const points = [
		{ x: from[0], y: from[1], pressure: 0.5, t: 0 },
		{ x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2 + 7, pressure: 0.5, t: 8 },
		{ x: to[0], y: to[1], pressure: 0.5, t: 16 },
	];
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const pad = tool === "highlighter" ? 9 : 2;
	return {
		id, tool, color, width: tool === "highlighter" ? 18 : 4, createdAt: 1, points,
		bbox: {
			x: Math.min(...xs) - pad, y: Math.min(...ys) - pad,
			width: Math.max(...xs) - Math.min(...xs) + 2 * pad, height: Math.max(...ys) - Math.min(...ys) + 2 * pad,
		},
	};
}

const SMALL = [line("h", "#ffd60a", "highlighter", [20, 40], [180, 46]), line("p", PEN_BLACK, "pen", [10, 20], [160, 60])];
const TALL = [line("t", PEN_BLACK, "pen", [30, 10], [60, 25000])];
const NEGATIVE = [line("n", PEN_BLACK, "pen", [-40, -25], [70, 50])];

const NOTES = { small: SMALL, tall: TALL, negative: NEGATIVE } as const;

const BASE_SHA = {
	small: "576a990970fdebec3a50467c97c9e4a11068ec1f5c203943d488180630c7c606",
	tall: "05bb6d4624c6de0dd25aeebe7f763ea7aaa86b325d055dbfc344df0b5d595ca6",
	negative: "004237ada95f37b5e4b1b4957b97986e368bd1a1cc96694a85bccd4a5e79837a",
} as const;

const DARK_SHA = {
	small: "a598c295d0bb47e96b022b882f8b42429ef0478f37c439a96cbfc6c5d5f3b66f",
	tall: "5aaddde2762f66309123fdb66a9f236d01ea67f75a056826d7931f6b4dc46250",
	negative: "74be044520de3559cda0994fca621c31334cad0661fc456896a1d4a94da6c567",
} as const;

const SNIP_WHITE_INK: readonly string[] = ["#000000", "#000000", "#000000", "#000000"];

function pluginWith(settings: Settings, strokes: readonly InkStroke[] = []) {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	const commands = new Map<string, Command>();
	plugin.addCommand = (command: Command) => {
		commands.set(command.id, command);
		return command;
	};
	plugin.settings = settings;
	const writes: Uint8Array[] = [];
	let wrote!: (bytes: Uint8Array) => void;
	const written = new Promise<Uint8Array>((resolve) => (wrote = resolve));
	const waiting: ((bytes: Uint8Array) => void)[] = [];
	const nextWrite = () => new Promise<Uint8Array>((resolve) => waiting.push(resolve));
	plugin.app = {
		workspace: { getActiveFile: () => ({ path: "note.md", extension: "md" }) },
		vault: {
			createBinary: async (_path: string, data: ArrayBuffer) => {
				const bytes = new Uint8Array(data.slice(0));
				writes.push(bytes);
				wrote(bytes);
				waiting.shift()?.(bytes);
				return {};
			},
		},
	};
	plugin.firstFreePath = async (candidate: (n: number) => string) => candidate(1);
	plugin.exportedStrokes = () => strokes;
	vi.spyOn(inlineInk, "strokes").mockReturnValue(strokes);
	(plugin as unknown as HandwritingPlugin).registerExportSelectionCommands();
	return { commands, written, writes, nextWrite };
}

function shaOf(bytes: Uint8Array): string {
	return Array.from(sha256(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function inTheme(dark: boolean): { reads: number; set(dark: boolean): void } {
	const theme = {
		reads: 0,
		set(next: boolean): void {
			dark = next;
		},
	};
	const contains = (name: string): boolean => {
		theme.reads++;
		return dark && name === "theme-dark";
	};
	vi.stubGlobal("document", { body: { classList: { contains } } });
	return theme;
}

async function exportPdf(settings: Settings, strokes: readonly InkStroke[]): Promise<{ text: string; sha: string }> {
	const { commands, written } = pluginWith(settings, strokes);
	const command = commands.get("export-ink-pdf");
	expect(command, "premise: the PDF export is registered").toBeDefined();
	expect(command!.checkCallback(false)).toBe(true);
	const bytes = await written;
	let text = "";
	for (const b of bytes) text += String.fromCharCode(b);
	return { text, sha: shaOf(bytes) };
}

function page(text: string): { w: string; h: string; unit: number; body: string } {
	const box = text.match(/\/MediaBox \[0 0 ([0-9.]+) ([0-9.]+)\]/);
	expect(box, "premise: the page has a MediaBox").not.toBeNull();
	const unit = text.match(/\/UserUnit ([0-9]+)/);
	const stream = text.match(/stream\n([\s\S]*?)\nendstream/);
	expect(stream, "premise: the page has a content stream").not.toBeNull();
	return { w: box![1]!, h: box![2]!, unit: unit ? Number(unit[1]) : 1, body: stream![1]! };
}

const PATH_OPS = new Set(["m", "l", "c", "v", "y", "re", "h"]);
const PAINT_OPS = new Set(["f", "F", "f*", "B", "B*", "b", "b*", "S", "s", "n", "sh", "Do", "BT"]);

function firstPaint(body: string) {
	const operands: string[] = [];
	const path: { op: string; args: string[] }[] = [];
	let fill: string[] | null = null;
	let transformed = false;
	for (const t of body.trim().split(/\s+/)) {
		if (/^-?[0-9.]+$/.test(t) || t.startsWith("/")) {
			operands.push(t);
			continue;
		}
		const args = operands.splice(0);
		if (t === "rg") fill = args;
		else if (t === "cm") transformed = true;
		else if (PATH_OPS.has(t)) path.push({ op: t, args });
		else if (PAINT_OPS.has(t)) return { op: t, path, fill, transformed };
	}
	return null;
}

function fills(body: string): string[] {
	const out: string[] = [];
	const re = /(-?[0-9.]+) (-?[0-9.]+) (-?[0-9.]+) rg/g;
	for (let m = re.exec(body); m; m = re.exec(body)) out.push(hex([m[1]!, m[2]!, m[3]!]));
	return out;
}

function hex(rgb: readonly string[]): string {
	return "#" + rgb.map((v) => Math.round(Number(v) * 255).toString(16).padStart(2, "0")).join("");
}

function lum(color: string): number {
	const n = Number.parseInt(color.slice(1), 16);
	return relativeLuminance((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
}

function expectDarkPage(text: string): void {
	const { w, h, body } = page(text);
	const first = firstPaint(body);
	expect(first, "the page paints something").not.toBeNull();
	expect(first!.op, "the first paint is a fill").toBe("f");
	expect(first!.path, "the first fill is one rectangle covering the whole MediaBox").toEqual([{ op: "re", args: ["0", "0", w, h] }]);
	expect(first!.transformed, "no transform before the page rectangle: it is in the MediaBox's units").toBe(false);
	expect(first!.fill && hex(first!.fill), "the page rectangle is #1e1e1e").toBe(DARK);
}

async function snip(strokes: InkStroke[]) {
	const log: { op: string; prop?: string; value?: unknown }[] = [];
	const target: Record<string, unknown> = {};
	const ctx = new Proxy(target, {
		get: (_t, prop: string) => (prop in target ? target[prop] : () => void log.push({ op: prop })),
		set: (_t, prop: string, value) => {
			target[prop] = value;
			if (prop === "fillStyle" || prop === "strokeStyle") log.push({ op: "set", prop, value });
			return true;
		},
	});
	vi.stubGlobal("createEl", () => ({
		width: 0, height: 0,
		getContext: () => ctx,
		toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })),
	}));
	const overlay = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	overlay.selection = { isEmpty: false };
	overlay.selectionBounds = () => ({ x: 8, y: 8, width: 160, height: 60 });
	overlay.strokesHere = () => strokes;
	Object.defineProperty(overlay, "winRef", { value: { devicePixelRatio: 1 } });
	const result = await (overlay as unknown as InkOverlayPlugin).snipSelection();
	expect(result.ok, "premise: the snip produced an image").toBe(true);
	const at = log.findIndex((e) => e.op === "fillRect");
	expect(at, "premise: the snip fills its page").toBeGreaterThan(-1);
	const before = [...log.slice(0, at)].reverse().find((e) => e.op === "set" && e.prop === "fillStyle");
	const ink = log.slice(at + 1).filter((e) => e.op === "set").map((e) => cssHex(e.value));
	return { fill: cssHex(before?.value), ink, fillRects: log.filter((e) => e.op === "fillRect").length };
}

function cssHex(css: unknown): string {
	const s = String(css).trim().toLowerCase();
	if (/^#[0-9a-f]{6}$/.test(s)) return s;
	const m = s.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
	if (!m) throw new Error(`unreadable colour ${s}`);
	return "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("");
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	resetInkTheme();
});

describe("Export ink as a PDF (handwriting only), on a dark page", () => {
	it("paints one #1e1e1e rectangle over the whole page before anything else", async () => {
		const { text } = await exportPdf({ exportPage: "dark" }, SMALL);
		expect(page(text).unit, "premise: a page inside the size limit").toBe(1);
		expectDarkPage(text);
	});

	it("covers the whole page past the page-size limit, where the page carries a UserUnit", async () => {
		const { text } = await exportPdf({ exportPage: "dark" }, TALL);
		expect(page(text).unit, "premise: the page is past the limit").toBe(2);
		expectDarkPage(text);
	});

	it("covers the whole page when the ink starts left of and above the origin", async () => {
		const { text } = await exportPdf({ exportPage: "dark" }, NEGATIVE);
		expect(page(text).body, "premise: the ink is moved onto the page").toMatch(/q 1 0 0 1 [0-9.]+ -?[0-9.]+ cm/);
		expectDarkPage(text);
	});

	it("writes a black pen in a colour that reads on the dark page, and as drawn under Keep original colors", async () => {
		const pen = [line("p", PEN_BLACK, "pen", [10, 20], [160, 60])];
		const readable = fills(page((await exportPdf({ exportPage: "dark" }, pen)).text).body);
		expect(readable[0], "premise: the page is the first colour set").toBe(DARK);
		const ink = readable.slice(1);
		expect(ink, "premise: the pen set its colour").toHaveLength(1);
		expect(ink[0], "the black pen is not left black on the dark page").not.toBe(PEN_BLACK);
		expect(contrastRatio(lum(ink[0]!), lum(DARK)), `pen colour ${ink[0]} reads on ${DARK}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);

		setInkExportReadability(false);
		const kept = (await exportPdf({ exportPage: "dark" }, pen)).text;
		expectDarkPage(kept);
		expect(fills(page(kept).body), "under Keep original colors the pen stays black, on the same dark page").toEqual([DARK, PEN_BLACK]);
	});
});

describe("Snip the selection to an image, on a note, on a dark page", () => {
	it("fills #1e1e1e under the ink and makes the ink readable on it", async () => {
		pluginWith({ exportPage: "dark" });
		const { fill, ink, fillRects } = await snip([line("b", PEN_BLACK, "pen", [10, 20], [160, 60])]);
		expect(fill, "the snip's page is #1e1e1e").toBe(DARK);
		expect(fillRects, "one page fill, before the ink").toBeGreaterThan(0);
		expect(ink.length, "premise: the ink set a colour").toBeGreaterThan(0);
		for (const c of ink) {
			expect(contrastRatio(lum(c), lum(DARK)), `ink colour ${c} reads on ${DARK}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		}
	});
});

describe("White, and in a light app a missing or unknown value (Automatic), write what the writer wrote before the setting", () => {
	for (const [label, settings] of [
		["white", { exportPage: "white" }],
		["missing", {}],
		["unknown", { exportPage: "purple" }],
		["not a string", { exportPage: 1 }],
	] as const) {
		for (const name of Object.keys(NOTES) as (keyof typeof NOTES)[]) {
			it(`${label}: the ${name} note's PDF is the base writer's bytes`, async () => {
				const { sha } = await exportPdf(settings, NOTES[name]);
				expect(sha).toBe(BASE_SHA[name]);
			});
		}

		it(`${label}: the note snip fills white and adapts the ink to white`, async () => {
			pluginWith(settings);
			const shot = await snip([line("w", PEN_WHITE, "pen", [10, 20], [160, 60]), line("b", PEN_BLACK, "pen", [10, 40], [160, 70])]);
			expect(shot.fill).toBe(WHITE);
			expect(shot.ink).toEqual(SNIP_WHITE_INK);
		});
	}
});

describe("Dark writes its pinned bytes", () => {
	for (const name of Object.keys(NOTES) as (keyof typeof NOTES)[]) {
		it(`the ${name} note's dark PDF is the pinned bytes`, async () => {
			expect((await exportPdf({ exportPage: "dark" }, NOTES[name])).sha).toBe(DARK_SHA[name]);
		});
	}
});

describe("Automatic: each export takes the page of Obsidian's theme at that moment", () => {
	for (const name of Object.keys(NOTES) as (keyof typeof NOTES)[]) {
		it(`in a dark theme, the ${name} note's PDF is Dark's bytes`, async () => {
			inTheme(true);
			const dark = await exportPdf({ exportPage: "dark" }, NOTES[name]);
			expect(dark.sha, "premise: Dark writes its pinned bytes in a dark theme too").toBe(DARK_SHA[name]);
			expect((await exportPdf({ exportPage: "theme" }, NOTES[name])).sha).toBe(dark.sha);
		});

		it(`in a dark theme, the ${name} note's PDF with no value for the row is Dark's bytes`, async () => {
			inTheme(true);
			expect((await exportPdf({}, NOTES[name])).sha).toBe(DARK_SHA[name]);
		});

		it(`in a light theme, the ${name} note's PDF is White's bytes`, async () => {
			inTheme(false);
			expect((await exportPdf({ exportPage: "theme" }, NOTES[name])).sha).toBe(BASE_SHA[name]);
		});
	}

	const PENS = () => [line("w", PEN_WHITE, "pen", [10, 20], [160, 60]), line("b", PEN_BLACK, "pen", [10, 40], [160, 70])];

	it("in a dark theme, the note snip is Dark's: the #1e1e1e fill and Dark's ink colours", async () => {
		inTheme(true);
		pluginWith({ exportPage: "dark" });
		const dark = await snip(PENS());
		expect(dark.fill, "premise: Dark fills #1e1e1e in a dark theme too").toBe(DARK);
		pluginWith({ exportPage: "theme" });
		const shot = await snip(PENS());
		expect(shot.fill).toBe(DARK);
		expect(shot.ink).toEqual(dark.ink);
		expect(shot.fillRects).toBe(dark.fillRects);
	});

	it("in a light theme, the note snip is White's: a white fill and the ink adapted to white", async () => {
		inTheme(false);
		pluginWith({ exportPage: "theme" });
		const shot = await snip(PENS());
		expect(shot.fill).toBe(WHITE);
		expect(shot.ink).toEqual(SNIP_WHITE_INK);
	});

	it("reads the theme once at each export, so a theme change holds from the next export", async () => {
		const theme = inTheme(true);
		const { commands, nextWrite } = pluginWith({ exportPage: "theme" }, SMALL);
		const command = commands.get("export-ink-pdf")!;

		let wrote = nextWrite();
		theme.reads = 0;
		expect(command.checkCallback(false)).toBe(true);
		expect(shaOf(await wrote), "the first PDF, in a dark theme, is Dark's").toBe(DARK_SHA.small);
		expect(theme.reads, "one theme read for the PDF export").toBe(1);

		theme.set(false);
		wrote = nextWrite();
		theme.reads = 0;
		expect(command.checkCallback(false)).toBe(true);
		expect(shaOf(await wrote), "the next PDF, after a switch to a light theme, is White's").toBe(BASE_SHA.small);
		expect(theme.reads, "one theme read for the next PDF export").toBe(1);

		theme.set(true);
		theme.reads = 0;
		expect((await snip(PENS())).fill, "the snip, back in a dark theme, is Dark's").toBe(DARK);
		expect(theme.reads, "one theme read for the snip").toBe(1);
		theme.set(false);
		theme.reads = 0;
		expect((await snip(PENS())).fill, "the next snip, in a light theme, is White's").toBe(WHITE);
		expect(theme.reads, "one theme read for the next snip").toBe(1);
	});
});

describe("the export page setting", () => {
	function tab(settings: Settings) {
		const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
		plugin.manifest = { version: "1.5.2" };
		plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false, ...settings };
		plugin.removeCommand = undefined;
		plugin.app = { commands: {} };
		plugin.saveSettingsNow = () => undefined;
		const t = Object.create(HandwritingSettingTab.prototype) as {
			plugin: { settings: Settings };
			getSettingDefinitions(): Row[];
			getControlValue(key: string): unknown;
			setControlValue(key: string, value: unknown): void;
		};
		t.plugin = plugin as never;
		return t;
	}
	type Row = { name?: string; desc?: string; heading?: string; items?: Row[]; control?: { type: string; key: string; options?: Record<string, string> } };

	it("is a White, Dark or Automatic dropdown in the Files group, Automatic by default, and anything unknown reads Automatic", () => {
		expect("exportPage" in DEFAULT_SETTINGS, "no value until the user picks").toBe(false);
		const t = tab({});
		const exportGroup = t.getSettingDefinitions().find((row) => row.heading === "Files");
		expect(exportGroup, "premise: a Files group").toBeDefined();
		const row = exportGroup!.items!.find((item) => item.control?.key === "exportPage");
		expect(row, "the Files group has the page row").toBeDefined();
		expect(row!.control).toEqual({
			type: "dropdown", key: "exportPage", options: { white: "White", dark: "Dark", theme: "Automatic" },
		});
		expect(row!.name).toBe("Color of page background in exports");

		expect(t.getControlValue("exportPage"), "missing reads Automatic").toBe("theme");
		t.setControlValue("exportPage", "dark");
		expect(t.plugin.settings.exportPage).toBe("dark");
		expect(t.getControlValue("exportPage")).toBe("dark");
		t.setControlValue("exportPage", "purple");
		expect(t.plugin.settings.exportPage, "an unknown choice is stored as Automatic").toBe("theme");
		expect(tab({ exportPage: "purple" }).getControlValue("exportPage"), "a stored unknown value reads Automatic").toBe("theme");
	});

	it("stores Automatic as its own value and shows it back", () => {
		const t = tab({});
		t.setControlValue("exportPage", "theme");
		expect(t.plugin.settings.exportPage).toBe("theme");
		expect(t.getControlValue("exportPage")).toBe("theme");
		expect(tab({ exportPage: "theme" }).getControlValue("exportPage"), "a stored Automatic reads back").toBe("theme");
	});
});

const THEME_VALUES = {
	dark: { blend: "lighten", code: "hsl(0, 0%, calc(15% - 2%))", page: "rgb(28, 28, 28)" },
	light: { blend: "darken", code: "#fafafa", page: "rgb(255, 255, 255)" },
} as const;

type ExportWindowOpts = { print?: boolean; exportDiv?: boolean; darkPage?: string; sheets?: "none" | "throws" };

type FakeEl = {
	tagName: string;
	parentElement: unknown;
	style: Map<string, string>;
	setCssProps(props: Record<string, string>): void;
	remove(): void;
};

const cssProps = (style: Map<string, string>) => (props: Record<string, string>) => {
	for (const [p, v] of Object.entries(props)) {
		if (v) style.set(p, v);
		else style.delete(p);
	}
};

function exportWindow(opts: ExportWindowOpts = {}) {
	const classes = new Set(["is-popout-window", "theme-light"]);
	const htmlClasses = new Set<string>();
	const htmlStyle = new Map<string, string>();
	const theme = () => (classes.has("theme-dark") ? THEME_VALUES.dark : THEME_VALUES.light);
	const bodyStyle = new Map<string, string>();
	const attrs = new Map<string, string>();
	const listeners = new Map<string, Set<() => void>>();
	let created = 0, shown = 0;
	const doc: Record<string, unknown> & { adoptedStyleSheets: { text: string }[] } = { adoptedStyleSheets: [{ text: "theirs" }] };
	const body: Record<string, unknown> = {
		tagName: "BODY",
		ownerDocument: doc,
		classList: {
			contains: (c: string) => classes.has(c),
			add: (c: string) => classes.add(c),
			remove: (c: string) => classes.delete(c),
			toggle: (c: string, on: boolean) => on ? classes.add(c) : classes.delete(c),
		},
		setCssProps: cssProps(bodyStyle),
		setAttribute: (n: string, v: string) => void attrs.set(n, v),
		removeAttribute: (n: string) => void attrs.delete(n),
		createDiv: () => {
			const el = make("div");
			el.parentElement = body;
			return el;
		},
		querySelector: (sel: string) => (sel === ":scope > div.print" && opts.exportDiv !== false ? (shown > 0 ? { ...div, note: shown } : div) : null),
	};
	const div: Record<string, unknown> = { tagName: "DIV", parentElement: body, ownerDocument: doc, classList: { contains: (c: string) => c === "print" }, closest: (s: string) => (s === ".print" ? div : null) };
	const root = { tagName: "DIV", parentElement: div, ownerDocument: doc, closest: (s: string) => (s === ".print" ? div : null) };
	const make = (tag: string): FakeEl => {
		created++;
		const style = new Map<string, string>();
		const el: FakeEl = { tagName: tag.toUpperCase(), parentElement: null, style, setCssProps: cssProps(style), remove: () => void (el.parentElement = null) };
		return el;
	};
	const win = {
		document: doc,
		CSSStyleSheet: opts.sheets === "none" ? undefined : class {
			text = "";
			replaceSync(text: string) {
				if (opts.sheets === "throws") throw new Error("no sheet");
				this.text = text;
			}
		},
		addEventListener: (type: string, fn: () => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
		removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn),
		matchMedia: (q: string) => ({ matches: q === "print" && opts.print === true, addEventListener: () => undefined, removeEventListener: () => undefined }),
		getComputedStyle: (el: unknown) => ({
			color: el !== body && (el as FakeEl).parentElement === body && (el as FakeEl).style.get("color") === "var(--background-primary)" ? (theme() === THEME_VALUES.dark ? opts.darkPage ?? theme().page : theme().page) : "",
			getPropertyValue: (p: string) => (el !== body ? "" : p === "--highlight-mix-blend-mode" ? theme().blend : p === "--code-background" ? theme().code : ""),
		}),
	};
	const html = { tagName: "HTML", setCssProps: cssProps(htmlStyle), classList: { contains: (c: string) => htmlClasses.has(c), add: (c: string) => htmlClasses.add(c), remove: (...cs: string[]) => cs.forEach((c) => htmlClasses.delete(c)) } };
	Object.assign(doc, { body, documentElement: html, defaultView: win });
	return {
		win: win as unknown as Window,
		root: root as unknown as HTMLElement,
		classes: () => [...classes].sort(),
		htmlClasses: () => [...htmlClasses].sort(),
		htmlVars: () => Object.fromEntries(htmlStyle),
		sheets: () => doc.adoptedStyleSheets.map((s) => s.text),
		addSheet: (text: string) => void (doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, { text }]),
		nextNote: () => void shown++,
		dropRootClass: () => htmlClasses.clear(),
		dropBodyClass: () => void classes.delete("handwriting-dark-export"),
		marks: () => ({ vars: Object.fromEntries(bodyStyle), attrs: Object.fromEntries(attrs) }),
		fire: (type: string) => [...(listeners.get(type) ?? [])].forEach((fn) => fn()),
		created: () => created,
	};
}

const SHEET = "@page { background-color: var(--handwriting-export-paper); }";
const NO_MARKS = { vars: {}, attrs: {} };

function darkExportCss(): { blocks: string[]; mentions: number } {
	const css = readFileSync("styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
	const blocks: string[] = [];
	for (let at = css.indexOf("@media print"); at >= 0; at = css.indexOf("@media print", at + 1)) {
		const open = css.indexOf("{", at);
		let depth = 0, end = open;
		for (; end < css.length; end++) {
			if (css[end] === "{") depth++;
			else if (css[end] === "}" && --depth === 0) break;
		}
		const inner = css.slice(open + 1, end);
		if (inner.includes("handwriting-dark-export")) blocks.push(inner);
	}
	return { blocks, mentions: css.split(/handwriting-dark-export|handwriting-export-(?:blend|code)/).length - 1 };
}

function exportedWith(settings: Settings, opts: ExportWindowOpts = {}) {
	pluginWith(settings);
	const w = exportWindow(opts);
	armPrintSwap(w.win);
	return w;
}

describe("Obsidian's Export to PDF of a note, on the desktop", () => {
	afterEach(() => disarmPrintSwaps());

	it("Dark: the print page takes the dark theme and its class, with the blend and code background read under it", () => {
		const w = exportedWith({ exportPage: "dark" });
		expect(w.classes(), "the dark theme's class and the dark export page's").toEqual(["handwriting-dark-export", "is-popout-window", "theme-dark"]);
		expect(w.htmlClasses(), "the dark export page's class on html too, and the mark of its painted sheet").toEqual(["handwriting-dark-export", "handwriting-dark-export-sheet"]);
		expect(w.sheets(), "the sheet's rule, after the ones there").toEqual(["theirs", SHEET]);
		expect(w.marks(), "the two values read under the dark theme, and the ink took the page colour read").toEqual({
			vars: { "--handwriting-export-blend": "lighten", "--handwriting-export-code": "hsl(0, 0%, calc(15% - 2%))" },
			attrs: { "data-handwriting-ink-page": "read" },
		});

		const page = printInkPage(w.root);
		expect(w.htmlVars()).toEqual({ "--handwriting-export-paper": page });
		expect(page, "the ink is made readable on the page colour read under the dark theme").toBe(THEME_VALUES.dark.page);
		const pen = exportInkColor(PEN_BLACK, page, "pen");
		expect(contrastRatio(lum(pen), lum(cssHex(page))), `pen colour ${pen} reads on ${page}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
	});

	it("styles.css paints the dark export page to the edge in one print-only block, every rule behind the class", () => {
		const { blocks, mentions } = darkExportCss();
		expect(blocks, "one @media print block").toHaveLength(1);
		const block = blocks[0]!;
		expect(block.split(/handwriting-dark-export|handwriting-export-(?:blend|code)/).length - 1, "no mention of the class or the two values outside it").toBe(mentions);
		expect(block, "no relational selector").not.toContain(":has(");
		const rules = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(",").map((s) => s.trim()), body: m[2]!.replace(/\s+/g, " ").trim() }));
		expect(rules.flatMap((r) => r.selectors).filter((s) => !/^html\.handwriting-dark-export(-sheet)?$/.test(s) && !s.includes("body.handwriting-dark-export")), "every selector is behind the class on html or body").toEqual([]);
		const decls = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body);
		for (const edge of ["html.handwriting-dark-export", "body.handwriting-dark-export", "body.handwriting-dark-export > div.print"]) {
			expect(decls(edge), `${edge}: the page colour to the edge`).toContain("background: var(--handwriting-export-paper) !important; -webkit-print-color-adjust: exact; print-color-adjust: exact;");
		}
		expect(decls("body.handwriting-dark-export > div.print .markdown-preview-view"), "the text in the theme's colour").toEqual(["color: var(--text-normal) !important;"]);
		for (const pin of ["body.handwriting-dark-export", "body.handwriting-dark-export > div.print"]) {
			expect(decls(pin), `${pin}: the blend read under the dark theme`).toContain("--highlight-mix-blend-mode: var(--handwriting-export-blend) !important;");
		}
		expect(decls("html body.handwriting-dark-export > div.print"), "the code background read under the dark theme").toEqual(["--code-background: var(--handwriting-export-code) !important;"]);
		expect(block, "no colour in the block but the theme's and the ones read").not.toMatch(/#[0-9a-f]{3}|rgb|hsl/i);
	});

	it("Dark in a light app gives the print page Dark gives in a dark app", () => {
		const out = (appDark: boolean) => {
			inTheme(appDark);
			const w = exportedWith({ exportPage: "dark" });
			return { classes: w.classes(), marks: w.marks(), page: printInkPage(w.root) };
		};
		const light = out(false);
		expect(light.classes, "premise: Dark painted the page").toContain("handwriting-dark-export");
		expect(light).toEqual(out(true));
	});

	it("Automatic: a dark app gives Dark's print page, a light app White's", () => {
		inTheme(true);
		const dark = exportedWith({ exportPage: "dark" });
		const match = exportedWith({ exportPage: "theme" });
		expect([match.classes(), match.marks(), printInkPage(match.root)]).toEqual([dark.classes(), dark.marks(), printInkPage(dark.root)]);
		inTheme(false);
		const white = exportedWith({ exportPage: "theme" });
		expect([white.classes(), white.htmlClasses(), white.marks(), white.sheets(), printInkPage(white.root)]).toEqual([["is-popout-window", "theme-light"], [], NO_MARKS, ["theirs"], WHITE]);
	});

	it("Dark: a page colour the ink code cannot read as opaque makes the ink readable on the dark export page instead", () => {
		for (const darkPage of ["color(srgb 0.11 0.11 0.11)", "oklch(0.2 0 0)", "rgba(28, 28, 28, 0.5)", "#1c1c1c80", ""]) {
			const w = exportedWith({ exportPage: "dark" }, { darkPage });
			expect(w.classes(), `${darkPage}: the page is still painted from the theme`).toEqual(["handwriting-dark-export", "is-popout-window", "theme-dark"]);
			expect(Object.values(w.marks().vars).join(" "), `${darkPage}: the dark export page is never painted`).not.toMatch(/#[0-9a-f]{3}|rgb/i);
			expect(w.marks().attrs, `${darkPage}: the mark says the ink took the fallback`).toEqual({ "data-handwriting-ink-page": "fallback" });
			expect(printInkPage(w.root), darkPage).toBe(DARK);
			const pen = exportInkColor(PEN_BLACK, printInkPage(w.root), "pen");
			expect(contrastRatio(lum(pen), lum(DARK)), `${darkPage}: pen colour ${pen}`).toBeGreaterThanOrEqual(EXPORT_MIN_CONTRAST);
		}
		const read = exportedWith({ exportPage: "dark" });
		expect([printInkPage(read.root), read.marks().attrs], "an opaque rgb() read is the ink's page").toEqual([THEME_VALUES.dark.page, { "data-handwriting-ink-page": "read" }]);
	});

	it("White starts with a clean page even when the dark export never finished", () => {
		const settings = { exportPage: "dark" };
		const w = exportedWith(settings);
		expect(printInkPage(w.root)).toBe(THEME_VALUES.dark.page);
		w.fire("beforeprint");
		expect(printing.has(w.win)).toBe(true);
		settings.exportPage = "white";
		armPrintSwap(w.win);
		expect(printing.has(w.win)).toBe(false);
		expect([w.htmlClasses(), w.htmlVars(), w.classes(), w.marks(), printInkPage(w.root)])
			.toEqual([[], {}, ["is-popout-window", "theme-light"], NO_MARKS, WHITE]);
		expect(w.sheets(), "no rule of the dark sheet's in a light print").toEqual(["theirs"]);
	});

	it("Dark: two notes printed in one window hold the sheet's rule once, and other people's rules keep their order", () => {
		const w = exportedWith({ exportPage: "dark" });
		w.addSheet("later");
		w.nextNote();
		armPrintSwap(w.win);
		expect([w.sheets(), w.htmlClasses()]).toEqual([["theirs", "later", SHEET], ["handwriting-dark-export", "handwriting-dark-export-sheet"]]);
		w.addSheet("last");
		w.fire("beforeprint");
		w.fire("afterprint");
		expect([w.sheets(), w.htmlClasses()]).toEqual([["theirs", "later", "last"], []]);
	});

	it("Dark: a copy of the document's sheets set back after the export has no rule of ours in it", () => {
		const w = exportedWith({ exportPage: "dark" }), copy = [...w.win.document.adoptedStyleSheets];
		expect(w.sheets(), "premise: the copy holds the dark sheet").toEqual(["theirs", SHEET]);
		w.fire("beforeprint");
		w.fire("afterprint");
		w.win.document.adoptedStyleSheets = copy;
		expect(w.sheets()).toEqual(["theirs", ""]);
	});

	it("Dark: a document that will not take its sheets back still loses every mark, and nothing throws", () => {
		const w = exportedWith({ exportPage: "dark" }), held = w.win.document.adoptedStyleSheets;
		Object.defineProperty(w.win.document, "adoptedStyleSheets", { get: () => held, set: () => { throw new Error("not now"); } });
		w.fire("beforeprint");
		expect(() => w.fire("afterprint")).not.toThrow();
		expect([w.htmlClasses(), w.htmlVars(), w.sheets(), w.classes(), w.marks(), printInkPage(w.root)])
			.toEqual([[], {}, ["theirs", ""], ["is-popout-window", "theme-light"], NO_MARKS, WHITE]);
	});

	it.each(["none", "throws"] as const)("Dark in a window that can make no style sheet object (%s): the page keeps its own dark fill", (sheets) => {
		const w = exportedWith({ exportPage: "dark" }, { sheets });
		expect([w.htmlClasses(), w.htmlVars(), w.classes(), w.sheets()])
			.toEqual([["handwriting-dark-export"], { "--handwriting-export-paper": THEME_VALUES.dark.page }, ["handwriting-dark-export", "is-popout-window", "theme-dark"], ["theirs"]]);
		w.fire("beforeprint");
		w.fire("afterprint");
		expect([w.htmlClasses(), w.htmlVars(), w.classes(), w.sheets()]).toEqual([[], {}, ["is-popout-window", "theme-light"], ["theirs"]]);
	});

	it("Dark reads the paper once per export and restores a window already dark", () => {
		pluginWith({ exportPage: "dark" });
		const w = exportWindow({ darkPage: "rgb(9, 21, 46)" });
		const body = w.win.document.body;
		body.classList.remove("theme-light");
		body.classList.add("theme-dark");
		armPrintSwap(w.win);
		armPrintSwap(w.win);
		expect(w.created()).toBe(1);
		expect(w.htmlVars()).toEqual({ "--handwriting-export-paper": "rgb(9, 21, 46)" });
		w.fire("pagehide");
		expect([w.classes(), w.htmlVars(), w.marks(), printInkPage(w.root)])
			.toEqual([["is-popout-window", "theme-dark"], {}, NO_MARKS, WHITE]);
	});

	it("Dark: the export ending takes the class, the two values, the ink page mark and the held page off", () => {
		const w = exportedWith({ exportPage: "dark" });
		expect(w.classes(), "premise: Dark painted the page").toContain("handwriting-dark-export");
		w.fire("beforeprint");
		w.fire("afterprint");
		expect([w.classes(), w.marks(), printInkPage(w.root)]).toEqual([["is-popout-window", "theme-light"], NO_MARKS, WHITE]);
	});

	it("Dark: the export window closing with no afterprint takes them off too", () => {
		const w = exportedWith({ exportPage: "dark" });
		expect(w.classes(), "premise: Dark painted the page").toContain("handwriting-dark-export");
		w.fire("pagehide");
		expect([w.classes(), w.marks(), printInkPage(w.root)]).toEqual([["is-popout-window", "theme-light"], NO_MARKS, WHITE]);
	});

	it("Dark: the plugin unloading mid-export takes them off too", () => {
		const w = exportedWith({ exportPage: "dark" });
		expect(w.classes(), "premise: Dark painted the page").toContain("handwriting-dark-export");
		disarmPrintSwaps();
		expect([w.classes(), w.marks(), printInkPage(w.root)]).toEqual([["is-popout-window", "theme-light"], NO_MARKS, WHITE]);
	});

	it("Dark restores the original theme and clears the paper even if either export class was removed early", () => {
		const ends: Array<[string, (w: ReturnType<typeof exportWindow>) => void]> = [
			["afterprint", (w) => { w.fire("beforeprint"); w.fire("afterprint"); }],
			["window gone", (w) => w.fire("pagehide")],
			["plugin unload", () => disarmPrintSwaps()],
		];
		for (const [path, end] of ends) {
			for (const removed of ["neither", "html", "body", "both"]) {
				const w = exportedWith({ exportPage: "dark" });
				expect([w.htmlClasses(), w.sheets()]).toEqual([["handwriting-dark-export", "handwriting-dark-export-sheet"], ["theirs", SHEET]]);
				expect(w.htmlVars()).toEqual({ "--handwriting-export-paper": THEME_VALUES.dark.page });
				if (removed === "html" || removed === "both") w.dropRootClass();
				if (removed === "body" || removed === "both") w.dropBodyClass();
				end(w);
				expect.soft([w.htmlClasses(), w.htmlVars(), w.sheets(), w.classes(), w.marks(), printInkPage(w.root)], `${path}, removed ${removed}`)
					.toEqual([[], {}, ["theirs"], ["is-popout-window", "theme-light"], NO_MARKS, WHITE]);
			}
		}
	});

	for (const [label, settings] of [
		["white", { exportPage: "white" }],
		["missing", {}],
		["unknown", { exportPage: "purple" }],
		["not a string", { exportPage: 1 }],
	] as const) {
		it(`${label}, in a light app: the print page is left as Obsidian made it and the ink is made readable on white`, () => {
			const w = exportedWith(settings);
			expect(w.classes()).toEqual(["is-popout-window", "theme-light"]);
			expect(w.htmlClasses(), "html untouched").toEqual([]);
			expect(w.marks()).toEqual(NO_MARKS);
			expect(w.created(), "nothing made in the export window").toBe(0);
			expect(printInkPage(w.root)).toBe(WHITE);
		});
	}

	it("Dark leaves a window with no export div, an export already in print media, and a phone or tablet as they were", () => {
		for (const w of [exportedWith({ exportPage: "dark" }, { exportDiv: false }), exportedWith({ exportPage: "dark" }, { print: true })]) {
			expect([w.classes(), w.htmlClasses(), w.marks(), w.created(), printInkPage(w.root)]).toEqual([["is-popout-window", "theme-light"], [], NO_MARKS, 0, WHITE]);
		}
		const mobile = Platform.isMobileApp;
		Platform.isMobileApp = true;
		try {
			const w = exportedWith({ exportPage: "dark" });
			expect([w.classes(), w.htmlClasses(), w.marks(), w.created(), printInkPage(w.root)]).toEqual([["is-popout-window", "theme-light"], [], NO_MARKS, 0, WHITE]);
		} finally {
			Platform.isMobileApp = mobile;
		}
	});
});
