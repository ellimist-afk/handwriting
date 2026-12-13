/**
 * The notice an export, print or snip gives when "Ink color in exports" is on Keep original colors and a pen stroke
 * has contrast under 1.5 to 1 against the page the run paints. The PDF export and the snip run through the real
 * registered command and the real snipSelection; the print runs three real embed roots through the print swap.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const real = await importOriginal<Record<string, unknown>>();
	return { ...real, Notice: class { constructor(message: string) { notices.push(message); } } };
});

import { Platform } from "obsidian";
import { HandwritingPlugin } from "../main";
import { inlineInk, InkOverlayPlugin } from "../inline/InkOverlay";
import { attachEmbedInk, disarmPrintSwaps, initEmbedInkRefresh, teardownEmbedInk } from "../inline/EmbedInk";
import { embedInkPrintSwaps } from "../inline/EmbedInkPrint";
import { resetInkTheme, setInkExportReadability } from "../ink/InkTheme";
import type { InkStroke } from "../ink/Stroke";

const NEAR_WHITE = "#f4f4f2";
const text = (x: string) => `Handwriting: some ink can't be seen in this ${x}. Ink color in exports is set to Keep original colors. Set it to Automatic and ${x} again.`;
const unseen = () => notices.filter((n) => n.includes("can't be seen"));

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
		bbox: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + 2 * pad, height: Math.max(...ys) - Math.min(...ys) + 2 * pad },
	};
}

const pen = (color: string) => [line("p", color, "pen", [10, 20], [160, 60])];

type Command = { id: string; checkCallback(checking: boolean): boolean };

/** A plugin without its constructor, its commands registered, the vault stubbed. */
function commandsWith(settings: Record<string, unknown>, strokes: readonly InkStroke[]) {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	const commands = new Map<string, Command>();
	plugin.addCommand = (command: Command) => (commands.set(command.id, command), command);
	plugin.settings = settings;
	plugin.app = {
		workspace: { getActiveFile: () => ({ path: "note.md", extension: "md" }) },
		vault: { createBinary: async () => ({}), create: async () => ({}) },
	};
	plugin.firstFreePath = async (candidate: (n: number) => string) => candidate(1);
	plugin.exportedStrokes = () => strokes;
	vi.spyOn(inlineInk, "strokes").mockReturnValue(strokes);
	(plugin as unknown as HandwritingPlugin).registerExportSelectionCommands();
	return commands;
}

/** Run one export command and let its write settle. */
async function run(id: string, settings: Record<string, unknown>, strokes: readonly InkStroke[]): Promise<void> {
	const command = commandsWith(settings, strokes).get(id);
	expect(command, `premise: ${id} is registered`).toBeDefined();
	expect(command!.checkCallback(false)).toBe(true);
	// Every step of the stubbed write is a resolved promise, so draining the microtask queue settles it.
	for (let turn = 0; turn < 50; turn++) await Promise.resolve();
	expect(notices.some((n) => n.startsWith("Handwriting: exported")), "premise: the export was written").toBe(true);
}

/** The real snipSelection on a note, the selection at 8,8 160x60, the canvas stubbed. */
async function snip(settings: Record<string, unknown>, strokes: InkStroke[]): Promise<void> {
	commandsWith(settings, strokes);
	const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : () => undefined), set: (t, k, v) => ((t[k as string] = v), true) });
	vi.stubGlobal("createEl", () => ({ width: 0, height: 0, getContext: () => ctx, toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1])], { type: "image/png" })) }));
	const overlay = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	overlay.selection = { isEmpty: false };
	overlay.selectionBounds = () => ({ x: 8, y: 8, width: 160, height: 60 });
	overlay.strokesHere = () => strokes;
	Object.defineProperty(overlay, "winRef", { value: { devicePixelRatio: 1 } });
	const result = await (overlay as unknown as InkOverlayPlugin).snipSelection();
	expect(result.ok, "premise: the snip produced an image").toBe(true);
}

beforeEach(() => {
	notices.length = 0;
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	resetInkTheme();
});

describe("Flatten and export ink as a PDF", () => {
	it("Keep original colors, near-white pen ink, the white page: the notice, once, in the exact words", async () => {
		setInkExportReadability(false);
		await run("export-ink-pdf", { exportPage: "white" }, pen(NEAR_WHITE));
		expect(unseen()).toEqual([text("export")]);
	});

	it("Automatic: no notice", async () => {
		await run("export-ink-pdf", { exportPage: "white" }, pen(NEAR_WHITE));
		expect(unseen()).toEqual([]);
	});

	it("grey #9e9e9e on the white page: no notice", async () => {
		setInkExportReadability(false);
		await run("export-ink-pdf", { exportPage: "white" }, pen("#9e9e9e"));
		expect(unseen()).toEqual([]);
	});

	it("a near-white highlighter alone: no notice", async () => {
		setInkExportReadability(false);
		await run("export-ink-pdf", { exportPage: "white" }, [line("h", NEAR_WHITE, "highlighter", [20, 40], [180, 46])]);
		expect(unseen()).toEqual([]);
	});

	it("black pen ink on the dark export page: the notice", async () => {
		setInkExportReadability(false);
		await run("export-ink-pdf", { exportPage: "dark" }, pen("#000000"));
		expect(unseen()).toEqual([text("export")]);
	});
});

describe("Flatten and export ink as an SVG", () => {
	it("Keep original colors, near-white pen ink: no notice (the SVG has no page)", async () => {
		setInkExportReadability(false);
		await run("export-ink-svg", { exportPage: "white" }, pen(NEAR_WHITE));
		expect(unseen()).toEqual([]);
	});
});

describe("Snip the selection to an image, on a note", () => {
	it("Keep original colors, near-white pen ink, the white page: the notice", async () => {
		setInkExportReadability(false);
		await snip({ exportPage: "white" }, pen(NEAR_WHITE));
		expect(unseen()).toEqual([text("snip")]);
	});

	it("near-white ink outside the snip and black ink inside: no notice", async () => {
		setInkExportReadability(false);
		await snip({ exportPage: "white" }, [...pen("#000000"), line("far", NEAR_WHITE, "pen", [900, 900], [1000, 950])]);
		expect(unseen()).toEqual([]);
	});

	it("Automatic: no notice", async () => {
		await snip({ exportPage: "white" }, pen(NEAR_WHITE));
		expect(unseen()).toEqual([]);
	});
});

class FEl {
	readonly attrs = new Map<string, string>();
	readonly children: FEl[] = [];
	readonly style: Record<string, string> & { removeProperty(p: string): void } = Object.assign({} as Record<string, string>, {
		removeProperty(p: string): void {
			delete (this as unknown as Record<string, string>)[p];
		},
	});
	parentElement: FEl | null = null;
	width = 0;
	height = 0;
	isConnected = true;
	constructor(readonly tag: string, readonly ownerDocument: FDoc) {}
	get firstChild(): FEl | null {
		return this.children[0] ?? null;
	}
	get classList() {
		return { contains: (c: string) => (this.attrs.get("class") ?? "").split(" ").includes(c) };
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
	appendChild(c: FEl): FEl {
		c.parentElement?.removeChild(c);
		this.children.push(c);
		c.parentElement = this;
		return c;
	}
	removeChild(c: FEl): FEl {
		const i = this.children.indexOf(c);
		if (i >= 0) this.children.splice(i, 1);
		c.parentElement = null;
		return c;
	}
	remove(): void {
		this.parentElement?.removeChild(this);
	}
	querySelector(sel: string): FEl | null {
		const m = /^:scope > ([a-z]+)\.([a-zA-Z0-9_-]+)$/.exec(sel);
		if (!m) return null;
		return this.children.find((k) => k.tag === m[1] && (k.attrs.get("class") ?? "").split(" ").includes(m[2]!)) ?? null;
	}
	createEl(tag: string, opts: { cls?: string } = {}): FEl {
		const el = new FEl(tag, this.ownerDocument);
		if (opts.cls) el.attrs.set("class", opts.cls);
		return this.appendChild(el);
	}
	setCssStyles(s: Record<string, string>): void {
		Object.assign(this.style, s);
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, width: 300, height: 300 };
	}
	getContext() {
		return new Proxy({} as Record<string, unknown>, {
			get: (t, k) => (k in t ? t[k as string] : () => {}),
			set: (t, k, v) => ((t[k as string] = v), true),
		});
	}
	closest(_sel?: string): FEl | null {
		return null;
	}
}

class FDoc {
	readonly listeners = new Map<string, Array<() => void>>();
	readonly mqFns: Array<(e: { matches: boolean }) => void> = [];
	readonly mq = {
		matches: false,
		addEventListener: (_t: string, fn: (e: { matches: boolean }) => void): void => {
			this.mqFns.push(fn);
		},
		removeEventListener: (_t: string, fn: (e: { matches: boolean }) => void): void => {
			this.mqFns.splice(0, this.mqFns.length, ...this.mqFns.filter((f) => f !== fn));
		},
	};
	media(matches: boolean): void {
		for (const fn of [...this.mqFns]) fn({ matches });
	}
	readonly defaultView = {
		devicePixelRatio: 1,
		getComputedStyle: () => ({ position: "relative" }),
		addEventListener: (type: string, fn: () => void): void => {
			this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
		},
		removeEventListener: (type: string, fn: () => void): void => {
			this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
		},
		matchMedia: () => this.mq,
		setTimeout: (): number => 0,
		clearTimeout: (): void => {},
	};
	createElementNS(_ns: string, tag: string): FEl {
		return new FEl(tag, this);
	}
	fire(type: string): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
	}
}

describe("a print", () => {
	afterEach(() => {
		disarmPrintSwaps();
		teardownEmbedInk();
	});

	it("three ink blocks with near-white pen ink, Keep original colors: one notice per print", () => {
		setInkExportReadability(false);
		initEmbedInkRefresh(() => pen(NEAR_WHITE));
		const doc = new FDoc();
		const roots = ["a.md", "b.md", "c.md"].map((path) => {
			const root = new FEl("div", doc);
			attachEmbedInk(root as unknown as HTMLElement, path, pen(NEAR_WHITE));
			return root;
		});
		doc.fire("beforeprint");
		doc.media(true);
		for (const root of roots) expect(root.querySelector(":scope > svg.handwriting-embed-ink"), "premise: each block printed its ink").not.toBeNull();
		expect(unseen()).toEqual([text("print")]);
		doc.fire("afterprint");
		doc.media(false);
		doc.fire("beforeprint");
		expect(unseen(), "the next print is its own run").toEqual([text("print"), text("print")]);
	});

	it("Automatic: no notice", () => {
		initEmbedInkRefresh(() => pen(NEAR_WHITE));
		const doc = new FDoc();
		attachEmbedInk(new FEl("div", doc) as unknown as HTMLElement, "a.md", pen(NEAR_WHITE));
		doc.fire("beforeprint");
		expect(unseen()).toEqual([]);
	});
});

/** Whether `el` matches a comma list of `tag.class` selectors. */
function matchesSel(el: FEl, sel: string): boolean {
	return sel.split(",").some((one) => {
		const m = /^([a-z]*)((?:\.[a-zA-Z0-9_-]+)*)$/.exec(one.trim());
		if (!m || (!m[1] && !m[2])) return false;
		const classes = (el.attrs.get("class") ?? "").split(" ");
		return (!m[1] || el.tag === m[1]) && m[2]!.split(".").filter(Boolean).every((c) => classes.includes(c));
	});
}

/** An element the phone export can walk: tagName, closest, contains, matches, querySelectorAll. */
class MEl extends FEl {
	readonly nodeType = 1;
	constructor(tag: string, ownerDocument: FDoc) {
		super(tag, ownerDocument);
		const style = this.style as Record<string, unknown>;
		Object.assign(style, {
			getPropertyValue: (p: string) => (typeof style[p] === "string" ? style[p] : ""),
			setProperty: (p: string, v: string) => void (style[p] = v),
		});
	}
	get tagName(): string {
		return this.tag.toUpperCase();
	}
	createEl(tag: string, opts: { cls?: string } = {}): MEl {
		const el = new MEl(tag, this.ownerDocument);
		if (opts.cls) el.attrs.set("class", opts.cls);
		return this.appendChild(el) as MEl;
	}
	matches(sel: string): boolean {
		return matchesSel(this, sel);
	}
	closest(sel = ""): FEl | null {
		for (let el: FEl | null = this; el; el = el.parentElement) if (matchesSel(el, sel)) return el;
		return null;
	}
	contains(node: FEl): boolean {
		for (let el: FEl | null = node; el; el = el.parentElement) if (el === this) return true;
		return false;
	}
	querySelectorAll(sel: string): FEl[] {
		if (sel.startsWith(":scope > ")) return this.children.filter((c) => matchesSel(c, sel.slice(9)));
		const out: FEl[] = [];
		const walk = (el: FEl) => el.children.forEach((c) => (matchesSel(c, sel) && out.push(c), walk(c)));
		walk(this);
		return out;
	}
}

type Records = Array<{ addedNodes: FEl[]; removedNodes: FEl[] }>;
type Watcher = { fn: (records: Records) => void; target?: FEl; opts?: { attributes?: boolean; childList?: boolean } };

/** A phone or tablet window: its body, and a MutationObserver the test fires by hand. */
class MDoc extends FDoc {
	readonly watchers: Watcher[] = [];
	readonly body = new MEl("body", this);
	constructor() {
		super();
		const watchers = this.watchers;
		Object.assign(this.defaultView, {
			document: this,
			getComputedStyle: () => ({ position: "relative", getPropertyValue: () => "" }),
			MutationObserver: class {
				readonly w: Watcher;
				constructor(fn: (records: Records) => void) {
					this.w = { fn };
					watchers.push(this.w);
				}
				observe(target: FEl, opts: Watcher["opts"]): void {
					Object.assign(this.w, { target, opts });
				}
				disconnect(): void {
					watchers.splice(watchers.indexOf(this.w), 1);
				}
			},
		});
	}
	createElementNS(_ns: string, tag: string): MEl {
		return new MEl(tag, this);
	}
	watcher(target: FEl, attributes: boolean): Watcher {
		const w = this.watchers.find((x) => x.target === target && !!x.opts?.attributes === attributes);
		expect(w, "premise: the export div is watched").toBeDefined();
		return w!;
	}
	/** Obsidian adds an export div to the body (`armMobileExport` watches it), or drops one. */
	bodyChange(added: FEl[], removed: FEl[] = []): void {
		this.watcher(this.body, false).fn([{ addedNodes: added, removedNodes: removed }]);
	}
	/** Obsidian writes the export div's zoom once print() has resolved: the zoom build. */
	zoom(div: FEl): void {
		div.style.zoom = "0.5";
		this.watcher(div, true).fn([]);
	}
	/** A node enters the export div after the zoom (a late attach). */
	late(div: FEl, node: FEl): void {
		this.watcher(div, false).fn([{ addedNodes: [node], removedNodes: [] }]);
	}
}

/** A root with near-white pen ink in `div` (body > div.print > view > root), as an embed's attach adds it. */
function phoneRoot(div: MEl, path: string): { view: MEl; root: MEl } {
	const view = div.createEl("div");
	const root = view.createEl("div");
	attachEmbedInk(root as unknown as HTMLElement, path, pen(NEAR_WHITE));
	return { view, root };
}

const printed = (root: FEl) => root.querySelector(":scope > svg.handwriting-embed-ink") !== null;

describe("a phone or tablet export", () => {
	const mobile = Platform.isMobileApp;
	beforeEach(() => {
		Platform.isMobileApp = true;
		setInkExportReadability(false);
		initEmbedInkRefresh(() => pen(NEAR_WHITE));
	});
	afterEach(() => {
		disarmPrintSwaps();
		teardownEmbedInk();
		Platform.isMobileApp = mobile;
	});

	it("near-white pen ink, the zoom build and a late root's build of the same export: one notice", () => {
		const doc = new MDoc();
		const div = doc.body.createEl("div", { cls: "print" });
		const first = phoneRoot(div, "a.md");
		const swaps = embedInkPrintSwaps();
		doc.zoom(div);
		expect(printed(first.root), "premise: the zoom build printed the first root's ink").toBe(true);
		const late = phoneRoot(div, "b.md");
		doc.late(div, late.view);
		expect(printed(late.root), "premise: the late root's build printed its ink").toBe(true);
		expect(embedInkPrintSwaps() - swaps, "premise: two builds of the one export").toBe(2);
		expect(unseen()).toEqual([text("print")]);
	});

	it("a new export of the same note: the notice again", () => {
		const doc = new MDoc();
		const div = doc.body.createEl("div", { cls: "print" });
		phoneRoot(div, "a.md");
		doc.zoom(div);
		div.remove();
		const next = doc.body.createEl("div", { cls: "print" });
		const again = phoneRoot(next, "a.md");
		doc.bodyChange([next], [div]);
		doc.zoom(next);
		expect(printed(again.root), "premise: the second export printed its ink").toBe(true);
		expect(unseen()).toEqual([text("print"), text("print")]);
	});

	it("a zoom build that finds no root, then a late root with near-white pen ink: the notice still shows", () => {
		const doc = new MDoc();
		const div = doc.body.createEl("div", { cls: "print" });
		phoneRoot(div, "a.md");
		doc.zoom(div);
		div.remove();
		const next = doc.body.createEl("div", { cls: "print" });
		doc.bodyChange([next], [div]);
		const swaps = embedInkPrintSwaps();
		doc.zoom(next);
		expect(embedInkPrintSwaps(), "premise: the zoom build found no root").toBe(swaps);
		const late = phoneRoot(next, "a.md");
		doc.late(next, late.view);
		expect(printed(late.root), "premise: the late root's build printed its ink").toBe(true);
		expect(unseen()).toEqual([text("print"), text("print")]);
	});
});

/** Each .ts file under src that is not a test, as forward-slash paths. */
function sources(dir: string, out: string[] = []): string[] {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, e.name);
		if (e.isDirectory()) sources(path, out);
		else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(path.split("\\").join("/"));
	}
	return out;
}

describe("where the notice can come from", () => {
	it("only the note's PDF export, the note snip and the print call it: never the SVG, a flatten or a PDF snip", () => {
		const callers = sources("src").flatMap((file) =>
			[...readFileSync(file, "utf8").matchAll(/(?<!function )noticeUnseenInk\(.*"(export|print|snip)"\)/g)].map((m) => `${file} ${m[1]}`),
		);
		expect(callers.sort()).toEqual([
			"src/commands/RegisterExportCommands.ts export",
			"src/inline/EmbedInkPrint.ts print",
			"src/inline/InkOverlayClipboard.ts snip",
		]);
	});
});
