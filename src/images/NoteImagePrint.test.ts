import { packed } from "./NoteImageFollow";
import { targetAt } from "../inline/InkAttachments";
import { afterEach, beforeEach, vi, expect, it } from "vitest";
import { initEmbedImages, embedInkChanged, attachEmbedInk, disarmPrintSwaps, initEmbedInkColumnWidth, initEmbedInkRefresh, teardownEmbedInk } from "../inline/EmbedInk";
import { recordLines } from "../inline/EmbedInkMeasure";
import { aboveOf, lineKey, newAboveRun } from "../inline/LineAnchor";
import type { InkStroke } from "../ink/Stroke";
import { loadImages, drawImages, forgetImages } from "./NoteImageExport";
import { installPluginOnloadReload } from "../PluginOnloadReload";
import { Platform } from "obsidian";

const LINE = 24;
const FIRST_TOP = 100;
const ROOM = "handwriting-embed-ink-room";
const STRIP = "handwriting-embed-ink-strip";
import { inlineInk } from "../inline/InkOverlay";
import { PageStore } from "../persistence/PageStore";
import type { HandwritingPlugin } from "../main";
import { armMobileExport, buildMobileExport, mobileExportWait } from "../inline/EmbedInkMobileExport";

type Css = Record<string, string | undefined> & { getPropertyValue(p: string): string; setProperty(p: string, v: string): void; removeProperty(p: string): void };
const camel = (p: string): string => p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

class FEl {
	readonly attrs = new Map<string, string>();
	readonly children: FEl[] = [];
	private styleText: string | null = null;
	private readonly props: Record<string, string> = {};
	readonly style: Css = new Proxy(this.props, {
		get: (t, k) => {
			if (k === "getPropertyValue") return (p: string) => t[camel(p)] ?? "";
			if (k === "getPropertyPriority") return () => "";
			if (k === "setProperty") return (p: string, v: string) => this.put(camel(p), v);
			if (k === "removeProperty") return (p: string) => this.put(camel(p), "");
			return typeof k === "string" ? t[k] : undefined;
		},
		set: (_t, k, v: unknown) => {
			if (typeof k === "string") this.put(k, v === undefined || v === null ? "" : String(v));
			return true;
		},
	}) as unknown as Css;
	parentElement: FEl | null = null;
	isConnected = true;
	offsetParent: unknown = null;
	offsetTop = 0;
	offsetLeft = 0;
	offsetHeight = 24;
	offsetWidth = 0;
	constructor(readonly tag: string, readonly ownerDocument: FDoc) {}
	private put(k: string, v: string): void {
		if (v === "") delete this.props[k];
		else this.props[k] = v;
		const keys = Object.keys(this.props);
		this.styleText = keys.length > 0 ? keys.map((p) => `${p}: ${this.props[p]};`).join(" ") : this.styleText === null ? null : "";
	}
	get tagName(): string {
		return this.tag.toUpperCase();
	}
	get firstChild(): FEl | null {
		return this.children[0] ?? null;
	}
	get firstElementChild(): FEl | null {
		return this.children[0] ?? null;
	}
	get lastElementChild(): FEl | null {
		return this.children[this.children.length - 1] ?? null;
	}
	get classList() {
		const names = (): string[] => (this.attrs.get("class") ?? "").split(" ").filter(Boolean);
		return {
			contains: (c: string) => names().includes(c),
			add: (c: string) => {
				if (!names().includes(c)) this.attrs.set("class", [...names(), c].join(" "));
			},
			remove: (c: string) => this.attrs.set("class", names().filter((n) => n !== c).join(" ")),
		};
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return k === "style" ? this.styleText : this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		if (k !== "style") {
			this.attrs.delete(k);
			return;
		}
		for (const p of Object.keys(this.props)) delete this.props[p];
		this.styleText = null;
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
		for (const [k, v] of Object.entries(s)) this.style[k] = v;
	}
	getBoundingClientRect() {
		const room = this.classList.contains(ROOM);
		return { left: 0, top: 0, width: 300, height: room ? parseFloat(this.attrs.get("height") ?? "") || 0 : 300 };
	}
	textContent = "";
	draws: unknown[][] = [];
	toDataURL() { return "data:image/png;base64,CQ=="; }
	getContext() {
		return new Proxy({ drawImage: (...xs: unknown[]) => this.draws.push(xs) } as Record<string, unknown>, {
			get: (t, k) => (k in t ? t[k as string] : () => {}),
			set: (t, k, v) => ((t[k as string] = v), true),
		});
	}
	contains(el:FEl):boolean {
		return el===this || this.children.some(c=>c.contains(el));
	}
	matches(selector:string):boolean {
		return selector.split(",").some(s=>{
			const [tag,cls]=s.trim().split(".");
			return (!tag || this.tag===tag) && (!cls || this.classList.contains(cls));
		});
	}
	closest(selector:string):FEl|null {
		for(let p:FEl|null=this;p instanceof FEl;p=p.parentElement) if(p.matches(selector)) return p;
		return null;
	}
	querySelectorAll(selector:string):FEl[] {
		if(selector.startsWith(":scope > * > ")) return this.children.flatMap(c=>c.children.filter(n=>n.matches(selector.slice(13))));
		return this.children.flatMap(c=>[...(c.matches(selector)?[c]:[]),...c.querySelectorAll(selector)]);
	}
}

class FDoc {
	readonly body = {classList:{contains: () => false}};
	createElement(tag: string) { return new FEl(tag, this); }
	readonly listeners = new Map<string, Array<() => void>>();
	readonly documentElement = { clientHeight: 0 };
	printMedia = false;
	computed: Record<string, unknown> = {
		position: "relative",
		paddingLeft: "32px",
		paddingRight: "32px",
		boxSizing: "border-box",
		lineHeight: `${LINE}px`,
		getPropertyValue: (p: string) => (p.startsWith("margin") ? "0px" : ""),
	};
	readonly defaultView = {
		devicePixelRatio: 1,
		getComputedStyle: () => this.computed,
		addEventListener: (type: string, fn: () => void): void => {
			this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
		},
		removeEventListener: (type: string, fn: () => void): void => {
			this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
		},
		matchMedia: () => ({ matches: this.printMedia, addEventListener: () => {}, removeEventListener: () => {} }),
		setTimeout: (): number => 0,
		clearTimeout: (): void => {},
	};
	createElementNS(_ns: string, tag: string): FEl {
		const el = new FEl(tag, this);
		if (tag === "div") el.offsetParent = {};
		return el;
	}
	fire(type: string): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
	}
}

let doc: FDoc;
let ink: InkStroke[];

beforeEach(() => {
	doc = new FDoc();
	ink = [];
	initEmbedInkRefresh(() => ink);
	initEmbedInkColumnWidth(() => 700);
});
afterEach(() => {
	disarmPrintSwaps();
	teardownEmbedInk();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

interface Span {
	start: number;
	end: number;
	screenRows: number;
	printRows: number;
}

function column(note: readonly string[], spans: readonly Span[]): { root: FEl; blocks: FEl[] } {
	const root = new FEl("div", doc);
	root.attrs.set("class", "markdown-preview-view markdown-rendered");
	root.offsetParent = {};
	root.offsetWidth = 816;
	const blocks: FEl[] = [], ps: FEl[] = [];
	const own = (el: FEl, p: string): number => parseFloat(el.style.getPropertyValue(p)) || 0;
	const para = (p: FEl, side: "top" | "bottom"): number => {
		const v = p.style.getPropertyValue(`margin-${side}`);
		return v === "" ? 16 : parseFloat(v) || 0;
	};
	const height = (k: number): number => (doc.printMedia ? spans[k]!.printRows : spans[k]!.screenRows) * LINE;
	const outBottom = (k: number): number => Math.max(own(blocks[k]!, "margin-bottom"), para(ps[k]!, "bottom"));
	const inTop = (k: number): number => Math.max(own(blocks[k]!, "margin-top"), para(ps[k]!, "top"));
	const tops = (): number[] => {
		const out: number[] = [];
		for (let k = 0; k < blocks.length; k++) out.push(k === 0 ? FIRST_TOP + inTop(0) - 16 : out[k - 1]! + height(k - 1) + Math.max(outBottom(k - 1), inTop(k)));
		return out;
	};
	spans.forEach((s, k) => {
		const block = root.appendChild(new FEl("div", doc));
		block.offsetParent = root;
		block.offsetLeft = 32;
		Object.defineProperty(block, "offsetTop", { get: () => tops()[k]! });
		Object.defineProperty(block, "offsetHeight", { get: () => height(k) });
		block.getBoundingClientRect = () => {
			const top = tops()[k]!, tall = height(k);
			return { left: 0, top, width: 700, height: tall, bottom: top + tall } as ReturnType<FEl["getBoundingClientRect"]>;
		};
		const p = block.appendChild(new FEl(s.end > s.start ? "div" : "p", doc));
		blocks.push(block);
		ps.push(p);
		recordLines(root as unknown as HTMLElement, block as unknown as HTMLElement, {
			section: () => ({ text: note.join("\n"), lineStart: s.start, lineEnd: s.end }),
			cached: () => null,
		});
	});
	return { root, blocks };
}

function onLine(lines: readonly string[], i: number, top: number): InkStroke {
	const y = top + 4;
	const above = aboveOf(newAboveRun(), i + 1, (k) => lineKey(lines[k - 1]!));
	return {
		id: `k${i}`,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 40, y, pressure: 0.5, t: 0 },
			{ x: 40, y: y + 8, pressure: 0.5, t: 8 },
		],
		bbox: { x: 40, y, width: 2, height: 8 },
		createdAt: 0,
		lineAnchor: { line: i + 1, top, y, key: lineKey(lines[i]!), width: 700, fontPx: 16, above },
	} as InkStroke;
}

const photo = { id: "photo", x: 10, y: 26, width: 80, height: 60, z: -2 };
const SHOWN = 42;
const STORED = photo.y;
const first = { start: 0, end: 0, screenRows: 1, printRows: 1 };
const second = { ...first, start: 1, end: 1 };
let count = 0;
function page(strokes: InkStroke[] = []) {
	const path = "sheets-" + count++ + ".md";
	const rec = inlineInk.record(path);
	rec.pageId = "book";
	rec.images = [photo];
	const adapter = { exists: vi.fn(async () => true), readBinary: vi.fn(async () => new Uint8Array([9]).buffer) };
	const store = new PageStore({ vault: { adapter: adapter as unknown as ConstructorParameters<typeof PageStore>[0]["vault"]["adapter"] } });
	vi.spyOn(store, "resolvePath").mockResolvedValue(".handwriting/book.json");
	vi.spyOn(inlineInk, "isLoaded").mockReturnValue(true);
	const { root, blocks } = column(["one", "two"], [first, second]);
	const html = root as unknown as HTMLElement;
	const registerMarkdownPostProcessor = vi.fn();
	const plugin = {
		registerMarkdownPostProcessor, registerEvent: vi.fn(), settings: {},
		app: Object.assign(store.app, { metadataCache: { on: vi.fn() } }),
	} as unknown as HandwritingPlugin;
	initEmbedImages(plugin, inlineInk);
	installPluginOnloadReload(plugin);
	plugin.onloadEmbeds();
	const close = vi.fn();
	const decode = vi.fn(async () => ({ close }));
	vi.stubGlobal("createImageBitmap", decode);
	vi.stubGlobal("document", doc);
	vi.stubGlobal("activeWindow", doc.defaultView);
	vi.stubGlobal("createEl", (tag: string) => new FEl(tag, doc));
	ink = strokes;
	const attach = () => attachEmbedInk(html, path, ink);
	const section = (printing: boolean): Promise<void> | undefined => {
		const div = { classList: { contains: () => true }, tagName: "DIV", parentElement: doc.body };
		const el = { closest: () => printing ? div : null, ownerDocument: doc };
		return registerMarkdownPostProcessor.mock.calls.at(-1)![0](el, { sourcePath: path, addChild() {} });
	};
	const prepare = async () => { await section(true); };
	const sheet = () => root.children.find(c => c.tag === "svg");
	const pixels = () => root.children.find(c => c.tag === "canvas")?.draws ?? [];
	return { root, html, blocks, attach, path, rec, sheet, section, prepare, pixels, decode, adapter, close };
}

it("the single section processor waits for a pending image before export", async () => {
	const p = page();
	let finish!: (bytes: ArrayBuffer) => void;
	let started!: () => void;
	const reading = new Promise<void>(done => { started = done; });
	p.adapter.readBinary.mockImplementationOnce(() => new Promise(done => { finish = done; started(); }));
	p.attach();
	const wait = p.section(true);
	expect(wait).toBeDefined();
	let settled = false;
	void wait!.then(() => { settled = true; });
	await reading;
	expect(p.adapter.readBinary).toHaveBeenCalledOnce();
	expect(settled).toBe(false);
	finish(new Uint8Array([17]).buffer);
	await wait;
	expect(settled).toBe(true);
	expect(p.pixels().at(-1)?.slice(-4)).toEqual([10, STORED, 80, 60]);
});
it("returns no wait for a loaded note without images", () => {
	const p = page();
	p.rec.images = [];
	expect(p.section(true)).toBeUndefined();
	expect(p.adapter.readBinary).not.toHaveBeenCalled();
});
it("returns no wait outside an export even when the note has images", () => {
	const p = page();
	expect(p.section(false)).toBeUndefined();
	expect(p.adapter.readBinary).not.toHaveBeenCalled();
});
it("holds a mobile export for images that arrive with a cold ink load", async () => {
	const p = page();
	const mobile = Platform.isMobileApp;
	try {
		Platform.isMobileApp = true;
		const div = { classList: { contains: () => true }, tagName: "DIV", parentElement: doc.body };
		const el = { closest: () => div, ownerDocument: doc } as unknown as HTMLElement;
		p.rec.images = [];
		const inkLoad = Promise.resolve().then(() => { p.rec.images = [photo]; });
		await mobileExportWait(el, inkLoad, p.path);
		expect(p.close).toHaveBeenCalledOnce();
	} finally {
		Platform.isMobileApp = mobile;
	}
});
it("keeps the mobile cap when an image read never completes", async () => {
	const p = page();
	const mobile = Platform.isMobileApp;
	vi.useFakeTimers();
	try {
		Platform.isMobileApp = true;
		Object.assign(doc.defaultView, { setTimeout, clearTimeout });
		p.adapter.readBinary.mockImplementationOnce(() => new Promise(() => {}));
		const wait = p.section(true);
		expect(wait).toBeDefined();
		let settled = false;
		void wait!.then(() => { settled = true; });
		await vi.advanceTimersByTimeAsync(4999);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toBe(true);
	} finally {
		Platform.isMobileApp = mobile;
		vi.useRealTimers();
	}
});

it("reads one image on an otherwise blank note in Reading view", async () => {
	const p = page();
	p.attach();
	await p.prepare();
	expect(p.pixels().at(-1)?.slice(-4)).toEqual([10, STORED, 80, 60]);
	expect(p.root.children.filter(c => c.tag === "canvas")).toHaveLength(1);
});
it("draws the image once in a narrower note embed", async () => {
	const p = page();
	p.root.classList.add("markdown-embed-content");
	p.root.offsetWidth = 110;
	await p.prepare();
	p.attach();
	expect(p.pixels()).toHaveLength(1);
	expect(p.pixels()[0]?.slice(-4)).toEqual([10, STORED, 80, 60]);
	expect(p.root.style.minHeight).toBe("86px");
});
it("grows an image only print layer and clips one continuous image at the cut", async () => {
	const p = page();
	p.rec.images = [{ ...photo, y: 10 }];
	await p.prepare();
	p.attach();
	doc.fire("beforeprint");
	expect(p.sheet()?.getAttribute("viewBox")).toBe("0 0 90 70");
	doc.printMedia = true;
	doc.fire("beforeprint");
	const cuts = p.blocks.flatMap(b => b.children.filter(c => c.classList.contains(STRIP)));
	expect(cuts).toHaveLength(2);
	expect(cuts.map(s => s.getAttribute("viewBox"))).toEqual(["0 0 90 40", "0 40 90 30"]);
	for (const strip of cuts) {
		const part = strip.children[0]!;
		expect(part.tag).toBe("image");
		expect(part.getAttribute("y")).toBe("10");
		expect(part.getAttribute("height")).toBe("60");
		expect(part.getAttribute("href")).toMatch(/^data:image\//);
	}
});
it("composites an image underneath ink on the note PDF path", async () => {
	const p = page([onLine(["one", "two"], 1, 40)]);
	await p.prepare();
	p.attach();
	doc.fire("beforeprint");
	const tags = p.sheet()?.children.map(c => c.tag);
	expect(tags).toEqual(["image", "path"]);
});
function phonePage() {
	return page([onLine(["one", "two"], 0, FIRST_TOP)]);
}

async function onPhone(check: () => Promise<void>) {
	const mobile = Platform.isMobileApp;
	vi.useFakeTimers();
	try {
		Platform.isMobileApp = true;
		Object.assign(doc.defaultView, { setTimeout, clearTimeout });
		await check();
	} finally {
		Platform.isMobileApp = mobile;
		vi.useRealTimers();
	}
}

function atZoom(p: ReturnType<typeof page>) {
	const div = new FEl("div", doc);
	div.style.zoom = "1.1";
	buildMobileExport(p.html, p.path, div as unknown as HTMLElement);
	return div;
}

it("at phone zoom a ready image and the ink are both in the vector layer", () => onPhone(async () => {
	const p = phonePage();
	p.attach();
	await p.prepare();
	atZoom(p);
	expect(p.sheet()?.children.map(c => c.tag)).toEqual(["image", "path"]);
}));

it("phone ink survives a read beyond the five second cap", () => onPhone(async () => {
	const p = phonePage();
	p.adapter.readBinary.mockImplementationOnce(() => new Promise(() => {}));
	p.attach();
	const wait = p.section(true);
	expect(wait).toBeDefined();
	await vi.advanceTimersByTimeAsync(5000);
	await wait;
	atZoom(p);
	await vi.advanceTimersByTimeAsync(200);
	expect(p.sheet()?.children.map(c => c.tag)).toEqual(["path"]);
}));

it("phone ink survives a missing image retry at zoom", () => onPhone(async () => {
	const p = phonePage();
	p.adapter.readBinary.mockRejectedValueOnce(new Error("gone"));
	p.adapter.readBinary.mockImplementationOnce(() => new Promise(done => setTimeout(() => done(new Uint8Array([7]).buffer), 1000)));
	p.attach();
	await p.prepare();
	await vi.advanceTimersByTimeAsync(1600);
	atZoom(p);
	await vi.advanceTimersByTimeAsync(200);
	expect(p.sheet()?.children.map(c => c.tag)).toEqual(["path"]);
}));

it("keeps a decoded sibling and the same ink when another image retries", () => onPhone(async () => {
	const p = phonePage();
	p.rec.images = [photo, { ...photo, id: "missing", x: 120 }];
	p.adapter.readBinary.mockResolvedValueOnce(new Uint8Array([9]).buffer).mockRejectedValueOnce(new Error("gone"));
	p.attach();
	await p.prepare();
	expect(p.decode).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(1600);
	let finish!: (b: ArrayBuffer) => void;
	p.adapter.readBinary.mockImplementationOnce(() => new Promise(done => { finish = done; }));
	const retry = loadImages(p.path);
	await vi.advanceTimersByTimeAsync(0);
	const div = atZoom(p);
	await vi.advanceTimersByTimeAsync(200);
	expect(p.sheet()?.children.map(c => c.tag)).toEqual(["image", "path"]);
	const inkPath = p.sheet()!.children[1]!.getAttribute("d");
	expect(inkPath).toBeTruthy();
	finish(new Uint8Array([8]).buffer);
	await retry;
	buildMobileExport(p.html, p.path, div as unknown as HTMLElement);
	expect(p.sheet()?.children.map(c => c.tag)).toEqual(["image", "path"]);
	expect(p.sheet()!.children[1]!.getAttribute("d")).toBe(inkPath);
	expect(p.decode).toHaveBeenCalledTimes(2);
}));

for (const late of [false, true]) it(late ? "a late canvas gets its phone ink immediately" : "the phone zoom observer builds ink without waiting for images", () => onPhone(async () => {
	const p = phonePage();
	p.adapter.readBinary.mockImplementationOnce(() => new Promise(() => {}));
	const div = Object.assign(new FEl("div", doc), {
		parentElement: doc.body, contains: (el: unknown) => el === p.root,
	});
	div.classList.add("print");
	const observers: Array<(records: unknown[]) => void> = [];
	class Observer {
		constructor(call: (records: unknown[]) => void) { observers.push(call); }
		observe() {}
		disconnect() {}
	}
	const body = Object.assign(doc.body, { querySelectorAll: () => [div] });
	const stop = armMobileExport({ document: { body }, MutationObserver: Observer } as unknown as Window);
	try {
		if (!late) p.attach();
		div.style.zoom = "1.1";
		observers[1]!([]);
		if (late) {
			p.attach();
			const canvas = p.root.children.find(c => c.tag === "canvas")!;
			Object.assign(canvas, { matches: () => true });
			observers[2]!([{ addedNodes: [canvas] }]);
		}
		await vi.advanceTimersByTimeAsync(200);
		expect(p.sheet()?.children.map(c => c.tag)).toEqual(["path"]);
	} finally { stop?.(); }
}));

it("waits for the current mobile image before a vector swap", async () => {
	const p = page();
	let finish!: (bytes: ArrayBuffer) => void;
	const slow = new Promise<ArrayBuffer>(done => { finish = done; });
	p.adapter.readBinary.mockImplementationOnce(() => slow);
	let ready = false;
	const wait = p.prepare().then(() => { ready = true; });
	p.attach();
	const div = new FEl("div", doc);
	div.style.zoom = "";
	await Promise.resolve();
	await Promise.resolve();
	expect(ready).toBe(false);
	expect(p.sheet()).toBeUndefined();
	finish(new Uint8Array([18]).buffer);
	await wait;
	div.style.zoom = "1.1";
	buildMobileExport(p.html, p.path, div as unknown as HTMLElement);
	expect(p.sheet()?.children[0]?.tag).toBe("image");
});
it("cannot put a delayed image back after removal", async () => {
	const p = page();
	let finish!: (bytes: ArrayBuffer) => void;
	const slow = new Promise<ArrayBuffer>(done => { finish = done; });
	p.adapter.readBinary.mockImplementationOnce(() => slow);
	p.attach();
	const ready = p.prepare();
	p.rec.images = [];
	embedInkChanged(p.path);
	finish(new Uint8Array([19]).buffer);
	await ready;
	expect(p.root.children.some(c => c.tag === "canvas")).toBe(false);
	expect(p.pixels()).toEqual([]);
});
it("uses the existing missing frame when export cannot read the bytes", async () => {
	const p = page();
	p.adapter.exists.mockResolvedValue(false);
	await p.prepare();
	p.attach();
	doc.fire("beforeprint");
	expect(p.sheet()?.children.map(c => c.tag)).toEqual(["rect", "text"]);
	expect(p.sheet()?.children[1]?.textContent).toBe("Missing image");
});

it("uses the tile transform for an image above a long empty reach", async () => {
	const p = page();
	const sizer = p.root.createEl("div");
	sizer.offsetParent = p.root;
	sizer.offsetWidth = 700;
	const select = p.root.querySelector.bind(p.root);
	p.root.querySelector = (s: string) => s === ":scope > .markdown-preview-sizer" ? sizer : select(s);
	Object.assign(p.root, { clientWidth: 700, clientHeight: 400, scrollLeft: 0, scrollTop: 0,
		addEventListener: vi.fn(), removeEventListener: vi.fn() });
	p.rec.images = [photo, { ...photo, id: "bottom", x: 690, y: 40000 }];
	await p.prepare();
	p.attach();
	const canvas = p.root.children.find(c => c.tag === "canvas");
	expect(canvas?.style.boxSizing).toBe("content-box");
	expect(p.pixels()).toHaveLength(1);
	expect(p.pixels()[0]?.slice(-4)).toEqual([10, FIRST_TOP + SHOWN, 80, 60]);
});
it("folds the same gap in the reading layer and the note PDF", async () => {
	const lines = ["one", "", "", "", "two"];
	const mark = onLine(lines, 4, 96);
	const p = page([mark, { ...onLine(lines, 0, 110), lineAnchor: undefined }]);
	const c = column(lines, [first, { ...second, start: 4, end: 4 }]);
	p.rec.images = [{ ...photo, y: 110 }];
	await p.prepare();
	attachEmbedInk(c.root as unknown as HTMLElement, p.path, ink);
	const canvas = c.root.children.find(c => c.tag === "canvas");
	expect(canvas?.draws[0]?.slice(-4)).toEqual([10, 54, 80, 60]);
	doc.fire("beforeprint");
	const svg = c.root.children.find(c => c.tag === "svg");
	expect(svg?.children.map(c => c.tag)).toEqual(["image", "path", "path"]);
	expect(svg?.children[0]?.getAttribute("y")).toBe("54");
});
it("starts a fresh export when the note is renamed during a delayed read", async () => {
	const p = page();
	let finish!: (bytes: ArrayBuffer) => void;
	const old = new Promise<ArrayBuffer>(done => { finish = done; });
	p.adapter.readBinary.mockImplementationOnce(() => old);
	const firstLoad = loadImages(p.path);
	expect(firstLoad).toBeDefined();
	const next = "renamed-" + p.path;
	inlineInk.byPath.delete(p.path);
	inlineInk.byPath.set(next, p.rec);
	const secondLoad = loadImages(next);
	finish(new Uint8Array([5]).buffer);
	await Promise.all([firstLoad, secondLoad]);
	expect(secondLoad).toBeDefined();
	expect(secondLoad).not.toBe(firstLoad);
	expect(loadImages(next)).toBeUndefined();
	attachEmbedInk(p.html, next, []);
	expect(p.pixels().at(-1)?.slice(-4)).toEqual([10, STORED, 80, 60]);
	expect(p.close).toHaveBeenCalledTimes(2);
});
it("does not reuse the prior image decode when the page changes during a mobile wait", async () => {
	const p = page();
	let finish!: (bytes: ArrayBuffer) => void;
	const old = new Promise<ArrayBuffer>(done => { finish = done; });
	p.adapter.readBinary.mockImplementationOnce(() => old);
	const ready = p.prepare();
	p.attach();
	p.rec.pageId = "other";
	p.rec.images = [{ ...photo, id: "next", x: 44 }];
	embedInkChanged(p.path);
	finish(new Uint8Array([5]).buffer);
	await ready;
	expect(p.pixels().at(-1)?.slice(-4)).toEqual([44, STORED, 80, 60]);
	expect(p.pixels().some(call => call[1] === 10)).toBe(false);
	expect(p.close).toHaveBeenCalledTimes(2);
});


function printParent(root:FEl) {
	const div=new FEl("div",doc);
	Object.assign(div,{parentElement:doc.body});
	div.classList.add("print");
	div.appendChild(root);
	return div;
}

function visiblePrint(root:FEl) {
	const escape=(s:string)=>s.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;");
	const html=(el:FEl):string=>{
		const attrs=new Map(el.attrs);
		attrs.set("style",el.getAttribute("style")??"");
		const text=[...attrs].map(([k,v])=>k+'="'+escape(v)+'"').join(" ");
		return "<"+el.tag+" "+text+">"+el.children.map(html).join("")+"</"+el.tag+">";
	};
	const read=(s:string)=>Object.fromEntries([...s.matchAll(/([\w:-]+)="([^"]*)"/g)].map(m=>[m[1]!,m[2]!])) as Record<string,string>;
	const sheets=[];
	for(const m of html(root).matchAll(/<svg ([^>]*)>([\s\S]*?)<\/svg>/g)){
		const attrs=read(m[1]!);
		if(attrs.class?.split(" ").includes("is-stripped")) continue;
		const parts=(tag:string)=>[...m[2]!.matchAll(/<(path|image) ([^>]*)>/g)].filter(p=>p[1]===tag).map(p=>read(p[2]!));
		sheets.push({box:attrs.viewBox,style:attrs.style,paths:parts("path"),images:parts("image")});
	}
	return sheets;
}

function printInk(root:FEl){
	const sheets=visiblePrint(root);
	const paths=sheets.flatMap(s=>s.paths.map(p=>p.d));
	expect(paths.length).toBeGreaterThan(0);
	expect(paths.every(Boolean)).toBe(true);
	return sheets.map(({box,style,paths})=>({box,style,paths}));
}

const sibling={...photo,id:"sibling",x:120};
const urls=(root:FEl)=>visiblePrint(root).flatMap(s=>s.images.map(i=>[i.x,i.href]));

function observePrint(div:FEl) {
	const observers: Array<(records: unknown[]) => void> = [];
	class Observer {
		constructor(call: (records: unknown[]) => void) { observers.push(call); }
		observe() {}
		disconnect() {}
	}
	const body=Object.assign(doc.body,{querySelectorAll:()=>[div]});
	const stop=armMobileExport({document:{body},MutationObserver:Observer} as unknown as Window);
	return {
		zoom:()=>{div.style.zoom="1.1";observers[1]!([]);},
		add:(root:FEl)=>observers[2]!([{addedNodes:[root.children.find(c=>c.tag==="canvas")!]}]),
		stop,
	};
}

for(const slowFirst of [true,false]) it("P5H1 a slow "+(slowFirst?"first":"last")+" bitmap cannot hide its sibling or ink",()=>onPhone(async()=>{
	const p=phonePage(), div=printParent(p.root);
	p.rec.images=slowFirst?[photo,sibling]:[sibling,photo];
	const ready={close:p.close};
	let finish!: (v:typeof ready)=>void;
	const stalled=new Promise<typeof ready>(done=>{finish=done;});
	if(!slowFirst) p.decode.mockResolvedValueOnce(ready);
	p.decode.mockImplementationOnce(()=>stalled);
	p.attach();
	const wait=p.section(true);
	expect(wait).toBeDefined();
	await vi.advanceTimersByTimeAsync(5000);
	await wait;
	const view=observePrint(div);
	try{
		view.zoom();
		expect.soft(p.decode).toHaveBeenCalledTimes(2);
		const baseline=printInk(p.root);
		const visible=urls(p.root);
		expect(visible.length).toBeGreaterThan(0);
		expect(visible.every(([x,url])=>x==="120" && url==="data:image/png;base64,CQ==")).toBe(true);
		for(const delay of [199,1]){
			await vi.advanceTimersByTimeAsync(delay);
			expect(printInk(p.root)).toEqual(baseline);
			expect(urls(p.root)).toEqual(visible);
		}
		finish(ready);
		await vi.advanceTimersByTimeAsync(0);
		expect(printInk(p.root)).toEqual(baseline);
		expect(urls(p.root)).toEqual(visible);
		const allReady=column(["one","two"],[first,second]).root;
		const fresh=printParent(allReady);
		attachEmbedInk(allReady as unknown as HTMLElement,p.path,ink);
		fresh.style.zoom="1.1";
		buildMobileExport(allReady as unknown as HTMLElement,p.path,fresh as unknown as HTMLElement);
		expect(printInk(allReady)).toEqual(baseline);
		expect(urls(allReady).filter(([x])=>x==="120")).toEqual(visible);
		expect(urls(allReady)).toContainEqual(["10","data:image/png;base64,CQ=="]);
	} finally {view.stop?.();finish(ready);}
}));

it("P5H2 the visible phone strips match ready ink and a nested canvas added at 150 ms",()=>onPhone(async()=>{
	const p=phonePage(), div=printParent(p.root);
	p.attach();
	await p.prepare();
	const control=column(["one","two"],[first,second]).root;
	const nestedControl=column(["one","two"],[first,second]).root;
	nestedControl.classList.add("markdown-embed-content");
	div.appendChild(control);
	div.createEl("div",{cls:"inline-embed"}).appendChild(nestedControl);
	const plain=p.path+"-ink";
	inlineInk.record(plain).images=[];
	for(const root of [control,nestedControl]) attachEmbedInk(root as unknown as HTMLElement,plain,ink);
	const view=observePrint(div);
	try{
		view.zoom();
		const baseline=printInk(p.root);
		const paths=(root:FEl)=>printInk(root).flatMap(s=>s.paths.map(path=>path.d));
		expect(paths(p.root)).toEqual(paths(control));
		expect(paths(control)[0]).toContain(" 4 L");
		expect(p.sheet()?.classList.contains("is-stripped")).toBe(true);
		expect(baseline.every(s=>s.box && s.style?.includes("top"))).toBe(true);
		expect(urls(p.root)).toContainEqual(["10","data:image/png;base64,CQ=="]);
		await vi.advanceTimersByTimeAsync(150);
		const inner=column(["one","two"],[first,second]).root;
		inner.classList.add("markdown-embed-content");
		div.createEl("div",{cls:"inline-embed"}).appendChild(inner);
		attachEmbedInk(inner as unknown as HTMLElement,p.path,ink);
		view.add(inner);
		const nested=printInk(inner);
		expect(paths(inner)).toEqual(paths(nestedControl));
		expect(paths(inner)[0]).toContain(" "+(FIRST_TOP+4)+" L");
		expect(urls(inner)).toContainEqual(["10","data:image/png;base64,CQ=="]);
		for(const delay of [49,1]){
			await vi.advanceTimersByTimeAsync(delay);
			expect(printInk(p.root)).toEqual(baseline);
			expect(printInk(inner)).toEqual(nested);
		}
	}finally{view.stop?.();}
}));

for(const delay of [80,250]) it("P5M1 a retry at "+delay+" ms repaints without changing the clone",()=>onPhone(async()=>{
	const p=phonePage(), div=printParent(p.root);
	p.rec.images=[photo,sibling];
	p.adapter.readBinary.mockResolvedValueOnce(new Uint8Array([9]).buffer).mockRejectedValueOnce(new Error("missing"));
	p.attach();
	await p.prepare();
	expect(p.adapter.readBinary).toHaveBeenCalledTimes(2);
	const calls=p.adapter.readBinary.mock.calls as unknown as string[][];
	expect(calls[0]![0]).not.toBe(calls[1]![0]);
	await vi.advanceTimersByTimeAsync(1499);
	expect(loadImages(p.path)).toBeUndefined();
	await vi.advanceTimersByTimeAsync(1);
	p.decode.mockImplementationOnce(()=>new Promise(done=>setTimeout(()=>done({close:p.close}),delay)));
	const retry=loadImages(p.path);
	await vi.advanceTimersByTimeAsync(0);
	expect(calls).toHaveLength(3);
	expect(calls[2]).toEqual(calls[1]);
	const view=observePrint(div);
	try{
		view.zoom();
		const original=p.sheet(), baseline=printInk(p.root), visible=urls(p.root);
		expect(visible).toContainEqual(["10","data:image/png;base64,CQ=="]);
		expect(visible.every(([x])=>x==="10")).toBe(true);
		for(const advance of [199,1,51]){
			await vi.advanceTimersByTimeAsync(advance);
			expect(printInk(p.root)).toEqual(baseline);
			expect(urls(p.root)).toEqual(visible);
		}
		await retry;
		expect(p.sheet()).not.toBe(original);
		expect(p.decode).toHaveBeenCalledTimes(2);
	} finally {view.stop?.();}
}));

for(const replace of ["page","record","placements"]) it("P5M2 same path with new "+replace+" never prints old pixels",()=>onPhone(async()=>{
	const p=phonePage(), div=printParent(p.root);
	p.attach();
	await p.prepare();
	const view=observePrint(div);
	try{
		view.zoom();
		expect(urls(p.root)).toContainEqual(["10","data:image/png;base64,CQ=="]);
		const rec=replace==="record"?{...p.rec}:p.rec;
		if(replace==="record") inlineInk.byPath.set(p.path,rec);
		if(replace==="page") rec.pageId="other";
		if(replace==="placements") rec.images=[{...photo,x:44},sibling];
		vi.spyOn(FEl.prototype,"toDataURL").mockReturnValue("data:image/png;base64,CA==");
		await loadImages(p.path);
		const now=urls(p.root);
		expect(now).toContainEqual([replace==="placements"?"44":"10","data:image/png;base64,CA=="]);
		if(replace==="placements") expect(now).toContainEqual(["120","data:image/png;base64,CA=="]);
		expect(now.every(([,url])=>url==="data:image/png;base64,CA==")).toBe(true);
		printInk(p.root);
	} finally {view.stop?.();}
}));

it("F9 a move keeps ready pixels until the next decode and drops removed canvas storage", async () => {
	const p = page();
	p.decode.mockResolvedValue({ close: p.close, width: 80, height: 60 } as {close: typeof p.close});
	await loadImages(p.path);
	const drawImage = vi.fn();
	const ctx = { drawImage, save: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
		strokeRect: vi.fn(), fillText: vi.fn(), restore: vi.fn() } as unknown as CanvasRenderingContext2D;
	drawImages(ctx, p.path, [photo], 1);
	const original = drawImage.mock.calls[0]![0] as HTMLCanvasElement;
	expect(original.width).toBe(80);
	p.rec.images = [{ ...photo, x: 50 }];
	const pending = loadImages(p.path);
	drawImage.mockClear();
	drawImages(ctx, p.path, p.rec.images, 1);
	expect.soft(drawImage).toHaveBeenCalledWith(original, 50, 26, 80, 60);
	await pending;
	p.rec.images = [];
	await loadImages(p.path);
	expect([original.width, original.height]).toEqual([0, 0]);
});

it("F9 repeated moves keep the ready picture only on the original page and free it on teardown", async () => {
	const p = page();
	p.decode.mockResolvedValue({ close: p.close, width: 80, height: 60 } as {close: typeof p.close});
	await loadImages(p.path);
	const drawImage = vi.fn();
	const ctx = { drawImage, save: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
		strokeRect: vi.fn(), fillText: vi.fn(), restore: vi.fn() } as unknown as CanvasRenderingContext2D;
	const read = () => {
		drawImage.mockClear();
		drawImages(ctx, p.path, p.rec.images!, 1);
		return drawImage.mock.calls[0]?.[0] as HTMLCanvasElement | undefined;
	};
	const old = read()!;
	const loads = [24, 48].map(x => {
		p.rec.images = [{ ...photo, x }];
		const pending = loadImages(p.path);
		expect.soft(read()).toBe(old);
		return pending;
	});
	p.rec.pageId = "other";
	const replacement = loadImages(p.path);
	expect(read()).toBeUndefined();
	expect.soft([old.width, old.height]).toEqual([0, 0]);
	await Promise.all([...loads, replacement]);
	const next = read()!;
	expect(next).not.toBe(old);
	expect(next.width).toBe(80);
	forgetImages();
	expect([next.width, next.height]).toEqual([0, 0]);
});

it("F12 a pinned picture and its ink shift together across a page break inside a block", async () => {
	const s = onLine(["one", "two"], 0, 0), p = page([s]);
	p.rec.images = [{ ...photo, y: 6, height: 16 }];
	p.rec.attachments = [
		packed({ v: 3, id: "pin", image: photo.id, ref: { x: 0, y: 0 }, target: targetAt("one\ntwo", 0, 3, "range"),
			layout: { width: 700, font: 16 }, probe: { id: photo.id, x: 10, y: 6 } }),
		packed({ v: 3, id: "ride", strokeIds: [s.id], target: { kind: "image", image: photo.id },
			ref: { x: 10, y: 0 }, shown: { dx: 0, dy: 6 } }),
	];
	await p.prepare();
	p.attach();
	const block = p.blocks[0]!;
	Object.assign(doc, {
		createTreeWalker: (el: FEl) => {
			let read = false;
			return { nextNode: () => {
				if (read || el !== block) return null;
				read = true;
				return { nodeType: 3 };
			} };
		},
		createRange: () => ({ selectNodeContents: () => {}, getClientRects: () =>
			[0, 16 + (doc.printMedia ? 72 : 0)].map(y => {
				const top = block.getBoundingClientRect().top + y;
				return { top, bottom: top + 8, height: 8 };
			}) }),
	});
	doc.fire("beforeprint");
	doc.printMedia = true;
	doc.fire("beforeprint");
	const strips = block.children.filter(c => c.classList.contains(STRIP));
	expect(strips).toHaveLength(2);
	const row = (strip: FEl) => {
		const image = strip.children.find(c => c.tag === "image")!;
		const path = strip.children.find(c => c.tag === "path")!;
		expect(image.getAttribute("href")).toMatch(/^data:image\//);
		const points = path.getAttribute("d")!.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
		return { y: Number(image.getAttribute("y")), ink: points[1]! };
	};
	const [upper, lower] = strips.map(row);
	expect(lower!.y - upper!.y).toBe(72);
	expect(lower!.ink - upper!.ink).toBeCloseTo(72);
});
