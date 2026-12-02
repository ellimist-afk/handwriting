/** An open deck's reload that takes no pair leaves the baseline where it was, so the next save keeps the other device's file. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SlidesDeck, pageOfSlide, reloadSlidesExternal, sectionHashes, setSlidesInk, slidesReloadCandidate, slidesSidecarId } from "./SlidesInkSurface";
import { setPenToolsMode, resetPenToolsForTest } from "../inline/PenToolsMode";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { type InkPoint, type InkStroke, computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { resetForks } from "../persistence/ForkResolution";

// Every notice the production Slides host gives (it calls blockNotice).
const noticeLog = vi.hoisted(() => [] as string[]);
vi.mock("../view/Notices", async (original) => ({
	...(await original<typeof import("../view/Notices")>()),
	blockNotice: (m: string) => void noticeLog.push(m),
}));

const DECK = "Deck.md";
const DECK_ID = "deck-reload-no-pair";
const DECK_SOURCE = "slide 0\n\n---\n\nslide 1\n\n---\n\nslide 2";
const sidecarPath = (id: string): string => `.handwriting/${id}.json`;

let createdAt = 1_757_700_000_000;
function stroke(id: string, x0: number, y0: number, page: number): InkStroke {
	const points: InkPoint[] = Array.from({ length: 12 }, (_, i) => ({ x: x0 + i * 1.5, y: y0 + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page };
}

function onDisk(adapter: FakeAdapter, id: string): string[] | null {
	const text = adapter.files.get(sidecarPath(id));
	if (text === undefined) return null;
	const parsed = parsePage(text, id);
	expect(parsed.damaged, `ink file ${id} did not parse`).toBeFalsy();
	return parsed.data.strokes.map((s) => s.id);
}

async function drainMicrotasks(): Promise<void> {
	for (let i = 0; i < 400; i++) await Promise.resolve();
}

// ---- a minimal presentation DOM (trimmed from SlidesSyncReplaceKeepsSavedInk.test.ts) ----

interface Rect { left: number; top: number; width: number; height: number }

class FakeEl {
	readonly style: Record<string, string> = { position: "", touchAction: "" };
	readonly children: FakeEl[] = [];
	className = "";
	id = "";
	textContent = "";
	rect: Rect = { left: 0, top: 0, width: 0, height: 0 };
	clientWidth = 0;
	clientHeight = 0;
	isConnected = true;
	isContentEditable = false;
	parentElement: FakeEl | null = null;
	readonly classes = new Set<string>();
	readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
	readonly attributes = new Map<string, string>();
	readonly classList = {
		add: (c: string) => void this.classes.add(c),
		remove: (c: string) => void this.classes.delete(c),
		contains: (c: string) => this.classes.has(c),
		toggle: (c: string, on?: boolean) => {
			const want = on ?? !this.classes.has(c);
			if (want) this.classes.add(c);
			else this.classes.delete(c);
			return want;
		},
	};
	tabIndex = -1;
	width = 0;
	height = 0;
	constructor(readonly tagName: string, readonly ownerDocument: FakeDoc) {}
	createEl(tag: string, options: { text?: string; cls?: string; attr?: Record<string, string> } = {}): FakeEl {
		const child = this.ownerDocument.createElement(tag);
		if (options.text) child.textContent = options.text;
		if (options.cls) for (const cls of options.cls.split(" ")) child.classes.add(cls);
		for (const [name, value] of Object.entries(options.attr ?? {})) child.setAttribute(name, value);
		this.appendChild(child);
		return child;
	}
	createDiv(options: { text?: string; cls?: string; attr?: Record<string, string> } = {}): FakeEl {
		return this.createEl("div", options);
	}
	setText(text: string): void { this.textContent = text; }
	hasAttribute(name: string): boolean { return this.attributes.has(name); }
	getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
	setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
	removeAttribute(name: string): void { this.attributes.delete(name); }
	setCssStyles(styles: Record<string, string>): void { Object.assign(this.style, styles); }
	addEventListener(type: string, fn: (ev: unknown) => void): void { this.listeners.push({ type, fn }); }
	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
		if (i >= 0) this.listeners.splice(i, 1);
	}
	getBoundingClientRect(): Rect { return this.rect; }
	appendChild(child: FakeEl): void {
		if (child.parentElement) child.remove();
		this.children.push(child);
		child.parentElement = this;
	}
	remove(): void {
		const p = this.parentElement;
		if (p) {
			const i = p.children.indexOf(this);
			if (i >= 0) p.children.splice(i, 1);
		}
		this.parentElement = null;
	}
	contains(other: unknown): boolean { return other === this; }
	querySelector(): FakeEl | null { return null; }
	focus(): void { if (this.attributes.has("tabindex")) this.ownerDocument.activeElement = this; }
	blur(): void { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
	setPointerCapture(): void {}
	releasePointerCapture(): void {}
	getContext(): CanvasRenderingContext2D {
		return new Proxy({}, {
			get: (_t, prop) => (prop === "getContextAttributes" ? () => ({ desynchronized: false }) : () => undefined),
			set: () => true,
		}) as unknown as CanvasRenderingContext2D;
	}
	dispatch(ev: Record<string, unknown>): void {
		for (const l of this.listeners.slice()) if (l.type === ev.type) l.fn(ev);
	}
}

class FakeWin {
	devicePixelRatio = 1;
	navigator = undefined;
	setTimeout(): number { return 0; }
	clearTimeout(): void {}
	requestAnimationFrame(): number { return 0; }
	cancelAnimationFrame(): void {}
	getComputedStyle(): { position: string; backgroundColor: unknown } { return { position: "static", backgroundColor: undefined }; }
	matchMedia(query: string): MediaQueryList {
		return { media: query, matches: true, addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as MediaQueryList;
	}
	addEventListener(): void {}
	removeEventListener(): void {}
	readonly MutationObserver = class { observe(): void {} disconnect(): void {} };
}

class FakeDoc {
	activeElement: unknown = null;
	head = undefined;
	defaultView = new FakeWin();
	container: FakeEl | null = null;
	readonly body = {
		classList: { add: () => undefined, remove: () => undefined, contains: () => false },
		querySelector: (sel: string) => (sel === ":scope > .slides-container" ? this.container : null),
	};
	createElement(tag: string): FakeEl { return new FakeEl(tag, this); }
}

let clock = 0;
function presentation(sections = 3) {
	const doc = new FakeDoc();
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000;
	reveal.clientHeight = 800;
	slides.rect = { left: 20, top: 25, width: 480, height: 350 };
	slides.clientWidth = 960;
	slides.clientHeight = 700;
	for (let i = 0; i < sections; i++) {
		const s = new FakeEl("section", doc);
		s.textContent = `slide ${i}`;
		if (i === 0) s.classes.add("present");
		slides.children.push(s);
	}
	container.querySelector = ((sel: string) => (sel === ".reveal" ? reveal : null)) as never;
	reveal.querySelector = ((sel: string) => (sel === ".slides" ? slides : null)) as never;
	doc.container = container;
	const ev = (type: string, x: number, y: number, pressure: number, buttons = 1) => ({
		type, pointerId: 7, pointerType: "pen", isPrimary: true, buttons, button: 0,
		clientX: x, clientY: y, pressure, timeStamp: (clock += 16),
		preventDefault: () => undefined, stopPropagation: () => undefined,
	});
	return {
		doc,
		draw(x0: number, y0: number) {
			const pts = Array.from({ length: 12 }, (_, i) => [x0 - i * 4, y0 - i * 3 + (i % 2) * 2, 0.2 + i * 0.05] as const);
			reveal.dispatch(ev("pointerdown", pts[0]![0], pts[0]![1], pts[0]![2]));
			for (const [x, y, p] of pts.slice(1)) reveal.dispatch(ev("pointermove", x, y, p));
			const last = pts[pts.length - 1]!;
			reveal.dispatch(ev("pointerup", last[0], last[1], 0, 0));
		},
	};
}

function deckModel(deck: SlidesDeck): InkStroke[] {
	return [...(deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes.values()].flat();
}

function liveDeck(): SlidesDeck {
	let found: SlidesDeck | null = null;
	const spy = vi.spyOn(SlidesDeck.prototype, "reloadCandidateSidecarId").mockImplementation(function (this: SlidesDeck) {
		found = this;
		return null;
	});
	slidesReloadCandidate();
	spy.mockRestore();
	if (!found) throw new Error("no live deck mounted: startSlidesInk found no presentation");
	return found;
}

// ---- one deck note, the real plugin's Slides host, the plugin's inline host wiring ----

type Plugin = {
	startSlidesInk(): void;
	pageIds: PageIdIndex;
	ambiguousIds: Map<string, string[]>;
	settings: { pageOwners: Record<string, string> };
};

function vault() {
	const adapter = new FakeAdapter();
	adapter.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter } } as never);
	const texts = new Map<string, string>([[DECK, `---\nhandwriting-page-id: ${DECK_ID}\n---\n${DECK_SOURCE}\n`]]);
	const idOf = (p: string): string | undefined => {
		const t = texts.get(p);
		return t === undefined ? undefined : (parseMarkdownPage(t).pageId ?? undefined);
	};
	const cache = (p: string) => {
		if (!texts.has(p)) return null;
		const id = idOf(p);
		return { frontmatter: id ? { "handwriting-page-id": id } : {}, sections: [{ type: "yaml" }, { type: "paragraph" }] };
	};
	const file = (p: string) => (texts.has(p) ? { path: p, extension: "md", basename: p.slice(0, -3) } : null);
	let activeFile: string | null = null;
	noticeLog.length = 0;
	const plugin = Object.create(HandwritingPlugin.prototype) as Plugin;
	Object.assign(plugin, {
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		settings: { paperStyle: "lined", cameras: {}, pageOwners: {} },
		settingsDirty: false, settingsTimer: null, settingsWriting: null, settingsWriteAgain: false,
		saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
		manifest: { version: "slides-reload-no-pair-test" },
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<unknown>(),
		app: {
			vault: {
				adapter,
				getFileByPath: (p: string) => file(p),
				getAbstractFileByPath: (p: string) => file(p),
				getMarkdownFiles: () => [...texts.keys()].map((p) => file(p)!),
				cachedRead: async () => DECK_SOURCE,
				process: async (f: { path: string }, fn: (data: string) => string) => {
					await Promise.resolve();
					const after = fn(texts.get(f.path)!);
					texts.set(f.path, after);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => cache(p),
				getFileCache: (f: { path: string }) => cache(f.path),
			},
			workspace: { getActiveFile: () => (activeFile ? file(activeFile) : null), iterateAllLeaves: () => {} },
		},
	});
	// The inline host as PluginOnload.ts wires it, adoption pair included.
	const inlineHost = {
		readPageId: (p: string) => idOf(p) ?? null,
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, page: never) => store.schedule(id, page),
		scheduleSidecarNow: (id: string, page: never) => store.saveNow(id, page),
		prepareExternalAdoption: (id: string, outgoing: never) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared: never) => store.acceptExternalAdoption(prepared),
		notify: () => undefined,
	} as unknown as InlineInkHost;
	inlineInk.attachHost(inlineHost);
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	return {
		adapter, store, notices: noticeLog,
		/** A slides ink file for the deck holding `strokes`, as a device writes it. */
		slidesBytes(strokes: InkStroke[]): string {
			const sid = slidesSidecarId(DECK_ID);
			return serializePage({
				...emptyPage(sid), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
				slides: sectionHashes(DECK_SOURCE).map((hash, index) => ({ index, hash })),
				strokes,
			});
		},
		/** Present the deck note through the production host and return the live deck. */
		async present() {
			const show = presentation(3);
			vi.stubGlobal("document", show.doc);
			activeFile = DECK;
			plugin.startSlidesInk();
			const deck = liveDeck();
			await drainMicrotasks();
			return { deck, show };
		},
	};
}

type Vault = ReturnType<typeof vault>;

/** Every ink file on disk that holds stroke `id`, its own strokes or a nested capture, by raw text. */
function filesHolding(adapter: FakeAdapter, id: string): string[] {
	return [...adapter.files.entries()].filter(([p, text]) => p.startsWith(".handwriting/") && text.includes(`"${id}"`)).map(([p]) => p).sort();
}

async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
	await drainMicrotasks();
}

/** An open deck on the shared stroke "a", plus one stroke this device drew and saved. */
async function deckWithSaved(v: Vault) {
	const sid = slidesSidecarId(DECK_ID);
	const live = sidecarPath(sid);
	v.adapter.externalWrite(live, v.slidesBytes([stroke("a", 100, 100, pageOfSlide(0))]));
	const { deck, show } = await v.present();
	show.draw(320, 260);
	await settle();
	const drawn = deckModel(deck).map((s) => s.id).find((id) => id !== "a")!;
	expect(onDisk(v.adapter, sid), "precondition: this device saved its stroke").toEqual(["a", drawn]);
	expect(v.store.hasQueuedWrite(sid), "precondition: nothing queued").toBe(false);
	return { deck, show, sid, live, drawn };
}

/** Each pair step's look, the one after its path resolves, answers "no file" while the file stands (faked: exists answers false for any failure); the deck's reads are recorded. */
function blindPairLooks(v: Vault, sid: string, live: string) {
	const seen = { looks: 0, steps: [] as boolean[], reads: [] as string[][] };
	let stepping = 0;
	let blindNext = false;
	const prepare = v.store.prepareExternalAdoption.bind(v.store);
	const prepSpy = vi.spyOn(v.store, "prepareExternalAdoption").mockImplementation(async (...args: Parameters<PageStore["prepareExternalAdoption"]>) => {
		seen.steps.push(args[3] === true);
		stepping++;
		try {
			return await prepare(...args);
		} finally {
			stepping--;
			blindNext = false;
		}
	});
	const resolve = v.store.resolvePath.bind(v.store);
	const resolveSpy = vi.spyOn(v.store, "resolvePath").mockImplementation(async (id: string) => {
		const path = await resolve(id);
		if (stepping > 0 && id === sid && path === live) blindNext = true;
		return path;
	});
	const exists = v.adapter.exists.bind(v.adapter);
	const existsSpy = vi.spyOn(v.adapter, "exists").mockImplementation(async (p: string) => {
		if (blindNext && p === live && v.adapter.files.has(live)) {
			blindNext = false;
			seen.looks++;
			return false;
		}
		return exists(p);
	});
	const load = v.store.load.bind(v.store);
	const loadSpy = vi.spyOn(v.store, "load").mockImplementation(async (...args: Parameters<PageStore["load"]>) => {
		const result = await load(...args);
		if (args[0] === sid && result && !result.damaged) seen.reads.push(result.data.strokes.map((s) => s.id).sort());
		return result;
	});
	return { seen, restore: (): void => { prepSpy.mockRestore(); resolveSpy.mockRestore(); existsSpy.mockRestore(); loadSpy.mockRestore(); } };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
	setPenToolsMode("hide");
	resetForks();
});
afterEach(async () => {
	setSlidesInk(false);
	await drainMicrotasks();
	inlineInk.handleDelete(DECK);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetPenToolsForTest();
	setEraserWholeStrokes(true);
	resetForks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("an open deck's reload that takes no pair", () => {
	it("red first: first look no file, the deck's read lands, second look no file with the file there, then a save: the other device's file is kept", async () => {
		const v = vault();
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes([stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		// The sync lands the other device's file, written without this device's stroke (faked: the sync, the other device).
		v.adapter.externalWrite(live, remote);
		expect(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "precondition: the poll admits the reload").toBe(true);
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		const blind = blindPairLooks(v, sid, live);
		const took = await reloadSlidesExternal(sid);
		await settle();
		blind.restore();
		expect(blind.seen.steps, "precondition: a first pair step, then the same reload's second").toEqual([false, true]);
		expect(blind.seen.looks, "precondition: each pair step's look answered no file while the file stood").toBe(2);
		expect(blind.seen.reads, "precondition: the deck's read landed on the other device's file").toEqual([["a", "remote"]]);
		expect(took, "precondition: the deck took no pair").toBe(false);
		expect(v.adapter.files.get(live), "precondition: the other device's file still stands").toBe(remote);
		const unchanged = !(await v.store.externallyChanged(sid));
		// This device draws one more stroke, and it saves.
		show.draw(520, 300);
		await settle();
		await v.store.flush();
		await settle();
		const late = deckModel(deck).map((s) => s.id).find((id) => id !== "a" && id !== drawn);
		expect(late, "precondition: one more stroke drawn on this device").toBeDefined();
		expect(onDisk(v.adapter, sid), "precondition: this device's save landed").toContain(late);
		const kept = filesHolding(v.adapter, "remote");
		const facts = `poll after the reload read unchanged ${unchanged}; live file [${onDisk(v.adapter, sid)?.join(",")}]; ` +
			`files holding remote: [${kept.join(", ")}]; ink files: [${[...v.adapter.files.keys()].filter((p) => p.startsWith(".handwriting/")).sort().join(", ")}]`;
		console.info(`reload no pair: ${facts}`);
		expect(kept.length, `the other device's file is on no file on disk: ${facts}`).toBeGreaterThan(0);
	});
});
