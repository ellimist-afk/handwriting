// A theme switch with the readable-ink switch on repaints Reading view and embed ink; with it off, they are left alone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./PluginOnload";
import { HandwritingPlugin } from "./main";
import * as InkTheme from "./ink/InkTheme";
import { resetInkTheme } from "./ink/InkTheme";
import { attachEmbedInk, embedInkChanged, initEmbedInkRefresh, teardownEmbedInk } from "./inline/EmbedInk";
import { onInkChanged } from "./inline/InkEvents";
import { InlineInkStore } from "./inline/InlineInkStore";
import { InkStroke } from "./ink/Stroke";
import { emptyPage, PageData } from "./model/PageData";

const theme = InkTheme as unknown as { setInkReadableOnScreen?: (on: boolean) => void };

function switchTo(on: boolean): void {
	expect(typeof theme.setInkReadableOnScreen, "the switch has a setter").toBe("function");
	theme.setInkReadableOnScreen!(on);
}

const BLACK = "#000000";
const LIGHT_INK = "#E6E6E6";

/** The body's theme, flipped in place the way Obsidian flips the body class. */
let dark = false;
function stubBody(): void {
	vi.stubGlobal("document", {
		get body() {
			return { classList: { contains: (c: string) => c === (dark ? "theme-dark" : "theme-light") } };
		},
	});
}

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: BLACK,
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 40, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 40 },
		createdAt: 0,
	} as InkStroke;
}

function page(id: string, ...strokes: InkStroke[]): PageData {
	const p = emptyPage(id);
	(p as PageData & { surface: string }).surface = "inline";
	p.strokes = strokes;
	return p;
}

/** A laid-out root (an embed's content box, or a Reading view's) whose canvas keeps the colour of every fill and stroke. */
function inkRoot(embed: boolean) {
	const attrs = new Map<string, string>();
	const style = { position: "relative", minHeight: "", removeProperty(k: string): void {
		if (k === "min-height") style.minHeight = "";
	} };
	const colours: string[] = [];
	let canvas: unknown = null;
	const root = {
		style,
		colours,
		isConnected: true,
		parentElement: null,
		classList: { contains: (c: string) => embed && c === "markdown-embed-content" },
		setCssStyles(s: Record<string, string>): void {
			if ("minHeight" in s) style.minHeight = s.minHeight ?? "";
		},
		getBoundingClientRect: () => ({ width: 300, height: 300 }),
		querySelector: (sel: string) => (sel.includes("canvas") ? canvas : null),
		getAttribute: (k: string) => attrs.get(k) ?? null,
		setAttribute: (k: string, v: string) => void attrs.set(k, v),
		removeAttribute: (k: string) => void attrs.delete(k),
		createEl: () => {
			const state: Record<string, unknown> = { fillStyle: "", strokeStyle: "" };
			const ctx = new Proxy({} as Record<string, unknown>, {
				get: (_t, k) => {
					const key = String(k);
					if (key in state) return state[key];
					if (key === "fill") return () => colours.push(String(state.fillStyle));
					if (key === "stroke") return () => colours.push(String(state.strokeStyle));
					return () => {};
				},
				set: (_t, k, v) => ((state[String(k)] = v), true),
			});
			canvas = {
				style: {} as Record<string, string>,
				width: 0,
				height: 0,
				setCssStyles(this: { style: Record<string, string> }, s: Record<string, string>) {
					Object.assign(this.style, s);
				},
				getContext: () => ctx,
				remove: () => void (canvas = null),
			};
			return canvas;
		},
		ownerDocument: {
			defaultView: {
				addEventListener() {},
				removeEventListener() {},
				getComputedStyle: () => ({ position: "relative" }),
				devicePixelRatio: 1,
			},
		},
	};
	return root;
}

/** The plugin's workspace phase run for real against a recording workspace; returns its css-change handler. */
function workspacePhase(): () => void {
	const on = new Map<string, Array<(...a: unknown[]) => void>>();
	const listen = (name: string, cb: (...a: unknown[]) => void) => {
		on.set(name, [...(on.get(name) ?? []), cb]);
		return { name };
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	const own: Record<string, unknown> = {
		app: {
			workspace: { on: listen, onLayoutReady: () => {}, getActiveViewOfType: () => null, getActiveFile: () => null },
			metadataCache: { on: listen },
		},
		settings: { slidesInk: false },
		pdfInk: new Map(),
		unloaded: false,
		registerEvent: () => {},
		register: (fn: () => void) => void disposers.push(fn),
		applyStatusBarVisibility: () => {},
		syncPdfControllers: () => {},
		startSlidesInk: () => {},
		syncRecordingBadge: () => {},
	};
	for (const [k, v] of Object.entries(own)) Object.defineProperty(plugin, k, { value: v, writable: true, configurable: true });
	plugin.onloadWorkspace();
	const handlers = on.get("css-change") ?? [];
	expect(handlers.length, "one css-change handler").toBe(1);
	return () => handlers[0]!();
}

let disposers: Array<() => void> = [];
let store: InlineInkStore;
let ids: Map<string, string>;
let disk: Map<string, PageData>;
let unsubscribe: () => void;

beforeEach(() => {
	resetInkTheme();
	dark = false;
	stubBody();
	disposers = [];
	ids = new Map();
	disk = new Map();
	store = new InlineInkStore();
	store.attachHost({
		readPageId: (p: string) => ids.get(p) ?? null,
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: async (id: string) => {
			const d = disk.get(id);
			return d ? { data: d, recovered: false } : null;
		},
		scheduleSidecar: () => {},
		sidecarChanged: async () => false,
		notify: () => {},
	} as never);
	initEmbedInkRefresh((p) => store.strokes(p));
	unsubscribe = onInkChanged((p) => embedInkChanged(p));
});

afterEach(() => {
	for (const d of disposers.splice(0)) d();
	unsubscribe();
	teardownEmbedInk();
	resetInkTheme();
	vi.unstubAllGlobals();
});

async function attached(path: string, embed: boolean) {
	ids.set(path, `pid-${path}`);
	disk.set(`pid-${path}`, page(`pid-${path}`, stroke("s1")));
	await store.ensureLoaded(path);
	const root = inkRoot(embed);
	attachEmbedInk(root as unknown as HTMLElement, path, store.strokes(path));
	return root;
}

describe("a theme switch and the readable-ink switch", () => {
	it("switch on: light to dark repaints the embed and the Reading view in the dark theme's colour", async () => {
		switchTo(true);
		const fire = workspacePhase();
		const embed = await attached("embedded.md", true);
		const reading = await attached("read.md", false);
		for (const [name, r] of [["embed", embed], ["reading view", reading]] as const) {
			expect(r.colours.length, `${name} painted at attach`).toBeGreaterThan(0);
			for (const c of r.colours) expect(c, `${name} on light`).toBe(BLACK);
		}
		const before = [embed.colours.length, reading.colours.length];
		dark = true;
		fire();
		for (const [name, r, from] of [["embed", embed, before[0]!], ["reading view", reading, before[1]!]] as const) {
			const after = r.colours.slice(from);
			expect(after.length, `${name} repainted on the theme switch`).toBeGreaterThan(0);
			for (const c of after) expect(c, `${name} on dark`).toBe(LIGHT_INK);
		}
	});

	it("switch off: a theme switch leaves the embed and the Reading view unpainted", async () => {
		switchTo(false);
		const fire = workspacePhase();
		const embed = await attached("embedded-off.md", true);
		const reading = await attached("read-off.md", false);
		const before = [embed.colours.length, reading.colours.length];
		expect(before[0], "embed painted at attach").toBeGreaterThan(0);
		expect(before[1], "reading view painted at attach").toBeGreaterThan(0);
		dark = true;
		fire();
		expect(embed.colours.length, "embed repainted with the switch off").toBe(before[0]);
		expect(reading.colours.length, "reading view repainted with the switch off").toBe(before[1]);
	});
});
