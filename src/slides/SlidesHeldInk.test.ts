import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";

import { slideRecovery, type SlideEdit, type SlideRecord } from "./SlidesRecovery";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { SlidesDeck, pageOfSlide, reloadSlidesExternal, scanForSlides, sectionHashes, setSlidesInk, settleSlidesInk, slidesReloadCandidate, slidesSidecarId } from "./SlidesInkSurface";
import { setPenToolsMode, resetPenToolsForTest } from "../inline/PenToolsMode";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { type InkPoint, type InkStroke, computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { applyForkDecision, forkHostFor, listForks, refreshForks, resetForks } from "../persistence/ForkResolution";
import * as slidesPersistence from "./SlidesPersistence";
import { findInkOffPage } from "../recover/FindInk";

const noticeLog = vi.hoisted(() => [] as string[]);
vi.mock("../view/Notices", async (original) => ({
	...(await original<typeof import("../view/Notices")>()),
	blockNotice: (m: string) => void noticeLog.push(m),
}));

const ORIG = "Deck.md";
const COPY = "Deck 1.md";
const SHARED = "shared-deck-id";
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
	expect(parsed.damaged, `sidecar ${id} did not parse`).toBeFalsy();
	return parsed.data.strokes.map((s) => s.id);
}

async function drainMicrotasks(): Promise<void> {
	for (let i = 0; i < 400; i++) await Promise.resolve();
}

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
function presentation(sections: number | readonly string[] = 3, wide = false) {
	const words = typeof sections === "number" ? Array.from({ length: sections }, (_, i) => `slide ${i}`) : sections;
	const doc = new FakeDoc();
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000;
	reveal.clientHeight = 800;
	slides.clientWidth = wide ? 1280 : 960;
	slides.clientHeight = wide ? 720 : 700;
	slides.rect = { left: 20, top: 25, width: slides.clientWidth / 2, height: slides.clientHeight / 2 };
	for (let i = 0; i < words.length; i++) {
		const s = new FakeEl("section", doc);
		s.textContent = words[i]!;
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
		erase(x: number, y0: number, y1: number) {
			const pts = Array.from({ length: 12 }, (_, i) => [x, y0 + ((y1 - y0) * i) / 11] as const);
			reveal.dispatch(ev("pointerdown", pts[0]![0], pts[0]![1], 0.5, 33));
			for (const [px, py] of pts.slice(1)) reveal.dispatch(ev("pointermove", px, py, 0.5, 33));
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

type Plugin = {
	startSlidesInk(): void;
	finishPersistence(): Promise<void>;
	flushOnQuit(tasks: { add: (run: () => Promise<void>) => void }): void;
	flushOnHide(): void;
	buildPageIdIndex(): void;
	checkPageIdentity(path: string): void;
	recheckCollision(id: string): void;
	resolveDuplicate(copyPath: string, id: string, ownerPath: string): Promise<void>;
	onFileDeleted(file: TFile): Promise<void>;
	pageIds: PageIdIndex;
	ambiguousIds: Map<string, string[]>;
	settings: { pageOwners: Record<string, string> };
};

function vault(ids: Record<string, string>, opts: { cacheLags?: boolean } = {}) {
	const adapter = new FakeAdapter();
	adapter.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter } } as never);
	const texts = new Map<string, string>(Object.entries(ids).map(([p, id]) => [p, `---\nhandwriting-page-id: ${id}\n---\n${DECK_SOURCE}\n`]));
	const idIn = (t: string | undefined): string | undefined =>
		t === undefined ? undefined : (parseMarkdownPage(t).pageId ?? undefined);
	const idOf = (p: string): string | undefined => idIn(texts.get(p));
	const behind = new Map<string, string>();
	const cache = (p: string) => {
		if (!texts.has(p)) return null;
		const id = behind.has(p) ? idIn(behind.get(p)) : idOf(p);
		return { frontmatter: id ? { "handwriting-page-id": id } : {}, sections: [{ type: "yaml" }, { type: "paragraph" }] };
	};
	const unlisted = new Set<string>();
	const occupants = new Map<string, TFile>();
	const file = (p: string) => {
		if (!texts.has(p) || unlisted.has(p)) return null;
		let f = occupants.get(p);
		if (!f) {
			f = Object.assign(new TFile(), { path: p, extension: "md", basename: p.slice(0, -3) });
			occupants.set(p, f);
		}
		return f;
	};
	const changes: { file: TFile; before: string; after: string }[] = [];
	const reads: { file: TFile; cached: boolean }[] = [];
	const proof = {
		beforeWrite: undefined as undefined | (() => Promise<void>),
		onRead: undefined as undefined | ((file: TFile, bytes: string, cached: boolean) => Promise<string>),
	};
	const read = async (f: TFile, cached: boolean) => {
		if (file(f.path) !== f) throw new Error("no longer the same file");
		reads.push({ file: f, cached });
		const bytes = texts.get(f.path)!;
		return proof.onRead ? proof.onRead(f, bytes, cached) : bytes;
	};
	let activeFile: string | null = null;
	noticeLog.length = 0;
	const notices = noticeLog;
	const inlineNotices: string[] = [];
	const plugin = Object.create(HandwritingPlugin.prototype) as Plugin;
	Object.assign(plugin, {
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		settings: { paperStyle: "lined", cameras: {}, pageOwners: {} },
		settingsDirty: false, settingsTimer: null, settingsWriting: null, settingsWriteAgain: false,
		saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
		manifest: { version: "slides-held-ink-test" },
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
				getMarkdownFiles: () => [...texts.keys()].filter((p) => !unlisted.has(p)).map((p) => file(p)!),
				cachedRead: (f: TFile) => read(f, true),
				read: (f: TFile) => read(f, false),
				process: async (f: TFile, fn: (data: string) => string) => {
					await proof.beforeWrite?.();
					if (file(f.path) !== f) throw new Error("no longer the same file");
					const before = texts.get(f.path)!;
					const after = fn(before);
					if (after !== before) changes.push({ file: f, before, after });
					if (opts.cacheLags && !behind.has(f.path)) {
						behind.set(f.path, before);
						setTimeout(() => behind.delete(f.path), 1);
					}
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
	const inlineHost = {
		readPageId: (p: string) => idOf(p) ?? null,
		claimId: async (_p: string, proposed: string) => ({ pageId: proposed }),
		loadSidecar: (id: string) => store.load(id),
		scheduleSidecar: (id: string, page: never) => store.schedule(id, page),
		scheduleSidecarNow: (id: string, page: never) => store.saveNow(id, page),
		notify: (m: string) => void inlineNotices.push(m),
	} as unknown as InlineInkHost;
	inlineInk.attachHost(inlineHost);
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	return {
		adapter, store, texts, unlisted, plugin, notices, inlineNotices, idOf, file, occupants, changes, reads, proof,
		seedSlides(id: string, strokeId: string, more: InkStroke[] = []): string {
			const sid = slidesSidecarId(id);
			const bytes = serializePage({
				...emptyPage(sid), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
				slides: sectionHashes(DECK_SOURCE).map((hash, index) => ({ index, hash })),
				strokes: [stroke(strokeId, 100, 100, pageOfSlide(0)), ...more],
			});
			adapter.externalWrite(sidecarPath(sid), bytes);
			return bytes;
		},
		async present(note: string, wide = false, slides?: readonly string[]) {
			const show = presentation(slides ?? 3, wide);
			vi.stubGlobal("document", show.doc);
			activeFile = note;
			plugin.startSlidesInk();
			const deck = liveDeck();
			await drainMicrotasks();
			return { deck, show };
		},
		async closeAndFlush(): Promise<void> {
			for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
			setSlidesInk(false);
			const done = plugin.finishPersistence();
			for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
			await done;
		},
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
	setPenToolsMode("hide");
});
afterEach(async () => {
	setSlidesInk(false);
	await drainMicrotasks();
	for (const p of [ORIG, COPY, "Other.md"]) inlineInk.handleDelete(p);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetPenToolsForTest();
	setEraserWholeStrokes(true);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function giveInlineInk(v: ReturnType<typeof vault>, id: string): void {
	const inline = emptyPage(id);
	inline.surface = "inline";
	const { page: _page, ...inlineStroke } = stroke("inline-saved", 10, 10, 0);
	inline.strokes = [inlineStroke as InkStroke];
	v.adapter.externalWrite(sidecarPath(id), serializePage(inline));
}

async function deleteIdLine(v: ReturnType<typeof vault>, path: string): Promise<void> {
	v.texts.set(path, `${DECK_SOURCE}\n`);
	v.plugin.checkPageIdentity(path);
	for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(2_000);
	await drainMicrotasks();
}

async function openBothInline(): Promise<void> {
	await inlineInk.ensureLoaded(ORIG);
	await inlineInk.ensureLoaded(COPY);
	await drainMicrotasks();
	expect(inlineInk.pageIdOf(COPY), "precondition: the copy's inline record holds the shared id").toBe(SHARED);
	expect(inlineInk.pageIdOf(ORIG), "precondition: the original's inline record holds the shared id").toBe(SHARED);
}

function asSaved(s: InkStroke): InkStroke {
	const page = { ...emptyPage("probe"), surface: "slides" as const, coordSpace: "slide-logical" as const, strokes: [s] };
	return parsePage(serializePage(page), "probe").data.strokes[0]!;
}

async function inOneShownFile(v: ReturnType<typeof vault>, strokes: InkStroke[]): Promise<string[]> {
	const cold = new FakeAdapter();
	cold.dirs.add(".handwriting");
	for (const [p, bytes] of v.adapter.files) cold.files.set(p, bytes);
	for (const [p, time] of v.adapter.mtimes) cold.mtimes.set(p, time);
	const shown = new Set<string>();
	const copyId = v.idOf(COPY);
	if (copyId) shown.add(sidecarPath(slidesSidecarId(copyId)));
	const listing = await findInkOffPage({
		exists: (p) => cold.exists(p),
		read: (p) => cold.read(p),
		stat: (p) => cold.stat(p),
		list: async (folder) => ({
			files: [...cold.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
			folders: [],
		}),
	}, [".handwriting"], {
		censusReady: true,
		notesFor: (id) => [...v.texts.keys()].filter((p) => v.idOf(p) === id),
		pdfHeadAt: async () => null,
	});
	for (const row of listing.rows) if (row.presentation && row.readable) shown.add(row.path);
	const reopened = new PageStore({ vault: { adapter: cold } } as never);
	const holders: string[] = [];
	for (const s of strokes) {
		const files = [...cold.files].filter(([p, raw]) => p.endsWith(".json") && raw.includes(JSON.stringify(s.id))).map(([p]) => p);
		expect(files, `stroke ${s.id} is in exactly one saved file, not ${files.join(", ") || "none"}`).toHaveLength(1);
		const file = files[0]!;
		expect(shown.has(file), `${file} is a file a reopen shows`).toBe(true);
		const page = await reopened.load(file.slice(".handwriting/".length, -".json".length));
		expect(page?.data.strokes.filter((x) => x.id === s.id), `${file} gives the stroke back unchanged`).toEqual([asSaved(s)]);
		holders.push(file);
	}
	return holders;
}

function inCopyFileAndForkPair(v: ReturnType<typeof vault>, strokes: InkStroke[], sid: string): void {
	const fork = listForks().find((f) => f.pageId === sid);
	expect(fork, `the reload recorded a fork pair for ${sid}`).toBeTruthy();
	for (const s of strokes) {
		const files = [...v.adapter.files].filter(([p, raw]) => p.endsWith(".json") && raw.includes(JSON.stringify(s.id))).map(([p]) => p);
		expect(files.sort(), `stroke ${s.id} is in the copy's file and its fork pair only`).toEqual([sidecarPath(sid), fork!.outgoingPath, fork!.incomingPath].sort());
	}
}

function onlyHolderWritten(adapter: FakeAdapter, before: Iterable<[string, string]>, ...holders: string[]): void {
	const want = new Map(before);
	const now = new Map(adapter.files);
	for (const holder of holders) {
		want.delete(holder);
		now.delete(holder);
	}
	expect.soft([...now].sort(([a], [b]) => a.localeCompare(b))).toEqual([...want].sort(([a], [b]) => a.localeCompare(b)));
}

describe("a note given a fresh id while its presentation is open", () => {
	it("a stroke drawn after the fresh id does not write the original's slides ink", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const before = v.seedSlides(SHARED, "orig-saved");
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		const { deck, show } = await v.present(COPY);
		expect(deckModel(deck).map((s) => s.id)).toEqual(["orig-saved"]);

		await v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		await drainMicrotasks();
		const fresh = v.idOf(COPY)!;
		expect(fresh, "precondition: the copy has a fresh id").toBeTruthy();
		expect(fresh).not.toBe(SHARED);
		expect(onDisk(v.adapter, slidesSidecarId(fresh)), "precondition: the slides ink was cloned").toEqual(["orig-saved"]);

		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the copy's stroke reached the original's slides ink file").toBe(before);
		expect(onDisk(v.adapter, slidesSidecarId(fresh)), "the copy's stroke was not saved under its new id").toEqual(["orig-saved", local.id]);
	});

	it("control: a presentation opened after the fresh id saves under the new id", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		await v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		await drainMicrotasks();
		const fresh = v.idOf(COPY)!;
		expect(fresh, "precondition: the copy has a fresh id").toBeTruthy();
		expect(fresh).not.toBe(SHARED);

		const { deck, show } = await v.present(COPY);
		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		expect(local).toBeDefined();
		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the copy's stroke reached the original's slides ink file").toBe(before);
		expect(onDisk(v.adapter, slidesSidecarId(fresh))).toEqual(["orig-saved", local.id]);
	});
});

describe("a presentation opened on a copy that still waits for the original's delete", () => {
	it("ends the wait: its stroke is saved under the copy's new id, never in the original's slides ink", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		const repair = vi.spyOn(v.plugin, "resolveDuplicate");
		v.plugin.checkPageIdentity(COPY);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(repair, "precondition: the copy waits").not.toHaveBeenCalled();
		const { deck, show } = await v.present(COPY);
		expect(repair, "the presentation ended the wait").toHaveBeenCalledTimes(1);
		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		await v.closeAndFlush();
		const fresh = v.idOf(COPY)!;
		expect(fresh, "the copy has a fresh id").not.toBe(SHARED);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the original's slides ink file changed").toBe(before);
		expect(await inOneShownFile(v, [local])).toEqual([sidecarPath(slidesSidecarId(fresh))]);
	});
});

describe("a presentation open on a copy before the startup check", () => {
	it("a stroke drawn after the startup check gives the copy a fresh id does not write the original's slides ink", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.settings.pageOwners = { [SHARED]: ORIG };
		const { deck, show } = await v.present(COPY);
		expect(deckModel(deck).map((s) => s.id)).toEqual(["orig-saved"]);

		v.plugin.buildPageIdIndex();
		for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		const fresh = v.idOf(COPY)!;
		expect(fresh, "precondition: the startup check gave the copy a fresh id").toBeTruthy();
		expect(fresh).not.toBe(SHARED);
		expect(v.idOf(ORIG), "precondition: the original keeps the id").toBe(SHARED);

		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		expect(local, "precondition: the stroke is on the deck").toBeDefined();
		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the copy's stroke reached the original's slides ink file").toBe(before);
		expect(onDisk(v.adapter, slidesSidecarId(fresh)), "the copy's stroke was not saved under its new id").toEqual(["orig-saved", local.id]);
	});
});

describe("an open presentation on a copy while the written note is being checked", () => {
	const faults = ["verified", "stale cache only", "old bytes", "missing ID", "different ID", "changed body",
		"read failed", "path reused", "before write", "teardown pending", "quit pending"] as const;
	for (const route of ["direct", "startup"] as const) {
		const repairCase = (lockOnly: boolean) => async (fault: typeof faults[number]) => {
				const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
				const source = slidesSidecarId(SHARED), original = v.seedSlides(SHARED, "orig-saved");
				const note = v.texts.get(ORIG)!, prior = v.texts.get(COPY)!;
				if (route === "direct") {
					giveInlineInk(v, SHARED);
					v.plugin.pageIds.register(ORIG, SHARED);
				} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
				const { deck, show } = await v.present(COPY);
				const capture = collectEdits(deck);
				expect(deckModel(deck).map(s => s.id)).toEqual(["orig-saved"]);
				const scheduled = vi.spyOn(v.store, "schedule"), immediate = vi.spyOn(v.store, "saveNow");
				const written = vi.spyOn(v.adapter, "write"), moved = vi.spyOn(v.adapter, "rename");
				const wait = gate();
				let checking = false, started = false;
				const handle = v.file(COPY)!;
				const first = v.reads.length;
				if (fault === "before write") v.proof.beforeWrite = async () => {
					started = true;
					await wait.promise;
				};
				v.proof.onRead = async (f, bytes, cached) => {
					if (f !== handle || !v.changes.some(w => w.file === f)) return bytes;
					checking = true;
					await wait.promise;
					if (fault === "old bytes" || (fault === "stale cache only" && cached)) return prior;
					if (fault === "missing ID") return DECK_SOURCE;
					if (fault === "different ID") return bytes.replace(v.idOf(COPY)!, "other-deck-id");
					if (fault === "changed body") return bytes + "\nLater";
					if (fault === "read failed") throw new Error("EBUSY");
					return bytes;
				};
				const repair = vi.spyOn(v.plugin, "resolveDuplicate");
				if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
				else v.plugin.buildPageIdIndex();
				await drainMicrotasks();
				expect(repair).toHaveBeenCalledWith(COPY, SHARED, ORIG);
				const settled = Promise.resolve(repair.mock.results[0]!.value).catch(() => undefined);
				expect(fault === "before write" ? started : checking).toBe(true);
				expect.soft(deck.snapshot()).toBeNull();
				const pending = fault === "teardown pending" || fault === "quit pending";
				const verified = fault === "verified" || fault === "stale cache only" || fault === "before write";
				const inventory = [...v.adapter.files];
				const safe = () => {
					expect.soft(v.texts.get(ORIG)).toBe(note);
					expect.soft(v.changes.some(w => w.file.path === ORIG)).toBe(false);
					expect.soft(scheduled.mock.calls.filter(([id]) => id === source)).toEqual([]);
					expect.soft(immediate.mock.calls.filter(([id]) => id === source)).toEqual([]);
					expect.soft(written.mock.calls.some(([p]) => p === sidecarPath(source))).toBe(false);
					expect.soft(moved.mock.calls.some(([a,b]) => a === sidecarPath(source) || b === sidecarPath(source))).toBe(false);
					expect.soft(v.adapter.files.get(sidecarPath(source))).toBe(original);
				};
				try {
					if (!verified && !pending && fault !== "path reused") {
						wait.release();
						await settled;
						await drainMicrotasks();
					}
					show.draw(300, 300);
					const local = structuredClone(deckModel(deck).filter(s => s.id !== "orig-saved"));
					expect(local).toHaveLength(1);
					safe();
					if (fault === "path reused") {
						v.occupants.delete(COPY);
						v.texts.set(COPY, prior);
						expect(v.file(COPY)).not.toBe(handle);
					}
					if (!pending) {
						wait.release();
						await settled;
						await drainMicrotasks();
					}
					expect(v.changes).toHaveLength(1);
					const change = v.changes[0]!;
					expect(change.file).toBe(handle);
					const fresh = parseMarkdownPage(change.after).pageId!;
					expect(fresh).toBeTruthy();
					expect(fresh).not.toBe(SHARED);
					expect(change.before).toBe(prior);
					expect(change.after).toBe(prior.replace(SHARED, fresh));
					expect.soft(v.reads.slice(first).some(r => !r.cached && r.file === handle)).toBe(true);
					if (verified) {
						expect.soft(v.plugin.pageIds.owner(fresh)).toBe(COPY);
						expect.soft(inlineInk.isDuplicateLocked(COPY)).toBe(false);
					} else {
						expect.soft(v.plugin.pageIds.owner(fresh)).not.toBe(COPY);
						if (lockOnly) {
							expect(inlineInk.isDuplicateLocked(COPY)).toBe(true);
							return;
						}
						if (fault !== "path reused" && !pending) expect.soft(inlineInk.isDuplicateLocked(COPY)).toBe(true);
					}
					if (fault === "quit pending") {
						const tasks: (() => Promise<void>)[] = [];
						v.plugin.flushOnQuit({ add: task => tasks.push(task) });
						let closed = false;
						void Promise.all(tasks.map(task => task())).then(() => { closed = true; });
						await vi.advanceTimersByTimeAsync(2900);
						expect.soft(closed).toBe(true);
					} else if (fault === "teardown pending") {
						setSlidesInk(false);
						const finish = v.plugin.finishPersistence();
						await vi.advanceTimersByTimeAsync(2900);
						await finish;
					} else await v.closeAndFlush();
					safe();
					const cold = new FakeAdapter();
					for (const [p, bytes] of v.adapter.files) cold.files.set(p, bytes);
					for (const [p, time] of v.adapter.mtimes) cold.mtimes.set(p, time);
					const reopened = new PageStore({ vault: { adapter: cold } } as never);
					const orig = await reopened.load(source);
					const old = parsePage(original, source).data;
					expect.soft(orig?.data).toEqual(old);
					const sid = slidesSidecarId(fresh);
					const saved = await reopened.load(sid);
					const [holder] = await inOneShownFile(v, local);
					expect.soft(holder).not.toBe(sidecarPath(source));
					if (verified) {
						expect.soft(holder).toBe(sidecarPath(sid));
						expect.soft(saved?.data.strokes).toEqual([...old.strokes, ...local.map(asSaved)]);
					} else {
						expect.soft(holder).not.toBe(sidecarPath(sid));
						expect.soft(saved?.data.strokes).toEqual(old.strokes);
					}
					expect.soft(saved?.data.deck).toEqual(old.deck);
					expect.soft(saved?.data.slides).toEqual(old.slides);
					expect.soft(v.texts.get(COPY)).toBe(fault === "path reused" ? prior : change.after);
					{
						expectHeldAddition(capture, old.strokes, local);
						const untouched = () => {
							onlyHolderWritten(v.adapter, inventory, holder!);
							if (!verified) expect.soft([...scheduled.mock.calls, ...immediate.mock.calls].filter(([id]) => id === sid)).toEqual([]);
							expect.soft(v.store.hasAnyQueuedWrite()).toBe(false);
						};
						untouched();
						const closed = [...v.adapter.files];
						const atClose = capture.image();
						if (pending) {
							wait.release();
							await settled;
							await drainMicrotasks();
							await vi.advanceTimersByTimeAsync(2900);
							untouched();
							expect.soft([...v.adapter.files]).toEqual(closed);
							expect(await inOneShownFile(v, local)).toEqual([holder]);
							expectHeldAddition(capture, old.strokes, local);
						}
						setSlidesInk(false);
						await capture.cold(atClose);
						if (pending) await capture.cold();
					}
				} finally {
					wait.release();
					await settled;
					await drainMicrotasks();
					safe();
				}
			};
		it.each(faults)(route + " repair keeps the original deck untouched (%s)", repairCase(false));
		it.fails.each(["teardown pending", "quit pending"] as const)(
			"known limit: " + route + " repair locks the copy while its check is still running (%s)", repairCase(true));
	}
});

describe("the destination deck at the verified handoff", () => {
	for (const route of ["direct", "startup"] as const) {
		it.each(["peer stroke", "newer version", "unreadable", "missing clone", "failed read", "original", "unrelated"] as const)(
			route + " rechecks the destination and preserves independent work (%s)", async kind => {
				const other = "Other.md", otherId = "different-slides";
				const v = vault({ [ORIG]: SHARED, [COPY]: SHARED, [other]: otherId }, { cacheLags: true });
				const source = slidesSidecarId(SHARED), original = v.seedSlides(SHARED, "orig-saved");
				const unrelated = v.seedSlides(otherId, "other-saved"), before = v.texts.get(ORIG)!;
				const separate = kind === "original" || kind === "unrelated";
				const note = kind === "original" ? ORIG : kind === "unrelated" ? other : COPY;
				if (route === "direct") {
					giveInlineInk(v, SHARED);
					v.plugin.pageIds.register(ORIG, SHARED);
				} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
				const { deck, show } = await v.present(note);
				const capture = collectEdits(deck);
				const old = deckModel(deck).map(s => s.id);
				expect(old).toEqual([kind === "unrelated" ? "other-saved" : "orig-saved"]);
				const schedule = vi.spyOn(v.store, "schedule"), save = vi.spyOn(v.store, "saveNow");
				const check = gate();
				let started = false;
				v.proof.onRead = async (f, bytes) => {
					if (f.path === COPY && v.changes.length) { started = true; await check.promise; }
					return bytes;
				};
				const run = vi.spyOn(v.plugin, "resolveDuplicate");
				if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
				else v.plugin.buildPageIdIndex();
				try {
					await drainMicrotasks();
					expect(started).toBe(true);
					const fresh = v.idOf(COPY)!;
					expect(fresh).not.toBe(SHARED);
					const sid = slidesSidecarId(fresh), path = sidecarPath(sid);
					const bytes = v.adapter.files.get(path)!;
					const prior = parsePage(bytes, sid).data;
					expect(prior.strokes.map(s => s.id)).toEqual(["orig-saved"]);
					const peer = stroke("peer-saved", 210, 220, pageOfSlide(0));
					if (kind === "peer stroke") v.adapter.externalWrite(path, serializePage({ ...prior, strokes: [...prior.strokes, peer] }));
					if (kind === "unreadable") v.adapter.externalWrite(path, "{broken");
					if (kind === "newer version") v.adapter.externalWrite(path, JSON.stringify({ ...JSON.parse(bytes), schemaVersion: 999 }));
					if (kind === "missing clone") v.adapter.files.delete(path);
					const actual = v.adapter.files.get(path);
					const inventory = [...v.adapter.files];
					const read = v.store.load.bind(v.store);
					const loads = vi.spyOn(v.store, "load").mockImplementation(async (id, opt) => {
						if (id === sid && kind === "failed read") throw new Error("EBUSY");
						return read(id, opt);
					});
					show.draw(300, 300);
					const local = structuredClone(deckModel(deck).filter(s => !old.includes(s.id)));
					expect(local).toHaveLength(1);
					check.release();
					await run.mock.results[0]!.value;
					await drainMicrotasks();
					expect(v.plugin.pageIds.owner(fresh)).toBe(COPY);
					if (!separate) expect(loads.mock.calls.some(([id]) => id === sid)).toBe(true);
					await v.closeAndFlush();
					const requests = [...schedule.mock.calls, ...save.mock.calls].map(([id, page]) => [id, serializePage(page)]);
					const cold = new FakeAdapter();
					for (const [p, text] of v.adapter.files) cold.files.set(p, text);
					for (const [p, time] of v.adapter.mtimes) cold.mtimes.set(p, time);
					const reopened = new PageStore({ vault: { adapter: cold } } as never);
					const originalNow = await reopened.load(source), copyNow = await reopened.load(sid);
					const otherNow = await reopened.load(slidesSidecarId(otherId));
					expect.soft(v.texts.get(ORIG)).toBe(before);
					expect.soft(v.changes.map(w => w.file.path)).toEqual([COPY]);
					if (kind !== "original") {
						expect.soft(requests.some(([id]) => id === source)).toBe(false);
						expect.soft(v.adapter.files.get(sidecarPath(source))).toBe(original);
						expect.soft(originalNow?.data).toEqual(parsePage(original, source).data);
					}
					if (kind !== "unrelated") expect.soft(v.adapter.files.get(sidecarPath(slidesSidecarId(otherId)))).toBe(unrelated);
					if (kind !== "peer stroke") {
						expect.soft(requests.some(([id]) => id === sid)).toBe(false);
						expect.soft(v.adapter.files.get(path)).toBe(actual);
					}
					if (separate) {
						const active = kind === "original" ? originalNow : otherNow;
						expect.soft(active?.data.strokes.map(s => s.id)).toEqual([...old, local[0]!.id]);
						expect.soft(copyNow?.data).toEqual(prior);
					} else if (kind === "peer stroke") {
						const expected = parsePage(serializePage({ ...prior, strokes: [...prior.strokes, peer, ...local] }), sid).data;
						expectHeldAddition(capture, prior.strokes, local);
						await capture.cold();
						expect(await inOneShownFile(v, local)).toEqual([path]);
						onlyHolderWritten(v.adapter, inventory, path);
						expect.soft(copyNow?.data.strokes).toEqual(expected.strokes);
						expect.soft(copyNow?.data.deck).toEqual(expected.deck);
						expect.soft(copyNow?.data.slides).toEqual(expected.slides);
					} else {
						expectHeldAddition(capture, prior.strokes, local);
						await capture.cold();
						const [spare] = await inOneShownFile(v, local);
						expect.soft([sidecarPath(source), path]).not.toContain(spare);
						onlyHolderWritten(v.adapter, inventory, spare!);
						expect.soft(v.store.hasAnyQueuedWrite()).toBe(false);
					}
				} finally {
					check.release();
					await drainMicrotasks();
				}
			});
	}
});

describe("the copy proof arrives during shutdown", () => {
	for (const route of ["direct", "startup"] as const) {
		it.each(["quit", "unload"] as const)(route + " releases after disposal begins during %s", async end => {
			const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
			const source = slidesSidecarId(SHARED), original = v.seedSlides(SHARED, "orig-saved");
			const note = v.texts.get(ORIG)!, prior = v.texts.get(COPY)!;
			if (route === "direct") {
				giveInlineInk(v, SHARED);
				v.plugin.pageIds.register(ORIG, SHARED);
			} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
			const { deck, show } = await v.present(COPY);
			const capture = collectEdits(deck);
			const handle = v.file(COPY)!;
			const gateRead = gate();
			let started = false;
			v.proof.onRead = async (f, bytes, cached) => {
				if (f === handle && v.changes.length && !cached) {
					started = true;
					await gateRead.promise;
				}
				return bytes;
			};
			const schedule = vi.spyOn(v.store, "schedule"), save = vi.spyOn(v.store, "saveNow");
			const run = vi.spyOn(v.plugin, "resolveDuplicate");
			if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
			else v.plugin.buildPageIdIndex();
			try {
				await drainMicrotasks();
				expect(started).toBe(true);
				show.draw(300, 300);
				const local = structuredClone(deckModel(deck).filter(s => s.id !== "orig-saved"));
				expect(local).toHaveLength(1);
				const fresh = v.idOf(COPY)!, sid = slidesSidecarId(fresh);
				const path = sidecarPath(sid), previous = parsePage(v.adapter.files.get(path)!, sid).data;
				const peer = stroke("peer-after-close", 210, 220, pageOfSlide(0));
				expect(v.plugin.pageIds.owner(fresh)).not.toBe(COPY);
				expect(deck.snapshot()).toBeNull();
				const tasks: (() => Promise<void>)[] = [];
				if (end === "quit") v.plugin.flushOnQuit({ add: task => tasks.push(task) });
				setSlidesInk(false);
				expect(deck.disposed).toBe(true);
				const paint = vi.spyOn(deck, "repaint"), actions = vi.spyOn(deck, "actionsChanged");
				let finished = false;
				const closing = (end === "quit" ? Promise.all(tasks.map(task => task())) : v.plugin.finishPersistence())
					.then(() => { finished = true; });
				await vi.advanceTimersByTimeAsync(500);
				if (end === "quit") expect.soft(tasks.length).toBeGreaterThan(0);
				expect.soft(finished).toBe(false);
				expect.soft(schedule).not.toHaveBeenCalled();
				expect.soft(save).not.toHaveBeenCalled();
				expect.soft(deck.snapshot()).toBeNull();
				v.adapter.externalWrite(path, serializePage({ ...previous, strokes: [...previous.strokes, peer] }));
				const inventory = [...v.adapter.files];
				gateRead.release();
				await run.mock.results[0]!.value;
				await vi.advanceTimersByTimeAsync(2400);
				expect.soft(finished).toBe(true);
				await closing;
				expect.soft(paint).not.toHaveBeenCalled();
				expect.soft(actions).not.toHaveBeenCalled();
				expect.soft(v.plugin.pageIds.owner(fresh)).toBe(COPY);
				expect.soft(v.file(COPY)).toBe(handle);
				expect.soft(v.changes).toEqual([{ file: handle, before: prior, after: prior.replace(SHARED, fresh) }]);
				expect.soft(v.texts.get(ORIG)).toBe(note);
				const requests = [...schedule.mock.calls, ...save.mock.calls].map(([id, page]) => [id, serializePage(page)]);
				expect.soft(requests.filter(([id]) => id !== sid)).toEqual([]);
				expect(await inOneShownFile(v, local)).toEqual([path]);
				onlyHolderWritten(v.adapter, inventory, path);
				expectHeldAddition(capture, previous.strokes, local);
				await capture.cold();
				expect.soft(v.adapter.files.get(sidecarPath(source))).toBe(original);
				const cold = new FakeAdapter();
				for (const [p, bytes] of v.adapter.files) cold.files.set(p, bytes);
				for (const [p, time] of v.adapter.mtimes) cold.mtimes.set(p, time);
				const reopened = new PageStore({ vault: { adapter: cold } } as never);
				const orig = await reopened.load(source), copy = await reopened.load(sid);
				const expected = parsePage(serializePage({ ...previous, strokes: [...previous.strokes, peer, ...local] }), sid).data;
				expect.soft(orig?.data).toEqual(parsePage(original, source).data);
				expect.soft(copy?.data.strokes).toEqual(expected.strokes);
				expect.soft(copy?.data.deck).toEqual(expected.deck);
				expect.soft(copy?.data.slides).toEqual(expected.slides);
			} finally {
				gateRead.release();
				await drainMicrotasks();
			}
		});
	}
});

describe("a slide stroke parked on the copy's first load", () => {
	for (const route of ["direct", "startup"] as const) {
		it.each(["live", "teardown", "quit", "locked teardown", "close after notification", "source read during teardown",
			"source read during teardown, Obsidian shows the new ID first", "source read while live, Obsidian shows the new ID first"] as const)(
			route + " repair releases the new ID before the deck load finishes (%s)", async end => {
				const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
				const source = slidesSidecarId(SHARED), bytes = v.seedSlides(SHARED, "orig-saved");
				const note = v.texts.get(ORIG)!, prior = v.texts.get(COPY)!;
				if (route === "direct") {
					giveInlineInk(v, SHARED);
					v.plugin.pageIds.register(ORIG, SHARED);
				} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
				const loading = gate(), writing = gate();
				let parked = false, processing = false;
				const sourceRead = end.startsWith("source read");
				if (sourceRead) v.proof.onRead = async (file, text, cached) => {
					if (!parked && file === v.file(COPY) && cached) {
						parked = true;
						await loading.promise;
					}
					return text;
				};
				const load = v.store.load.bind(v.store);
				vi.spyOn(v.store, "load").mockImplementation(async (id, options) => {
					const loaded = await load(id, options);
					if (id === source && !parked) {
						parked = true;
						await loading.promise;
					}
					return loaded;
				});
				const { deck, show } = await v.present(COPY);
				const capture = collectEdits(deck);
				expect(parked).toBe(true);
				expect(deckModel(deck)).toEqual([]);
				const writes: { operation: string; id: string; payload: string }[] = [];
				const schedule = v.store.schedule.bind(v.store), saveNow = v.store.saveNow.bind(v.store);
				const scheduled = vi.spyOn(v.store, "schedule").mockImplementation((...args) => {
					writes.push({ operation: "schedule", id: args[0], payload: serializePage(args[1]) });
					return schedule(...args);
				});
				const immediate = vi.spyOn(v.store, "saveNow").mockImplementation((...args) => {
					writes.push({ operation: "saveNow", id: args[0], payload: serializePage(args[1]) });
					return saveNow(...args);
				});
				const idChanged = vi.spyOn(deck, "noteIdChanged");
				const repair = vi.spyOn(v.plugin, "resolveDuplicate");
				v.proof.beforeWrite = async () => { processing = true; await writing.promise; };
				if (end === "locked teardown") inlineInk.markDuplicateLocked(COPY, ORIG);
				if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
				else v.plugin.buildPageIdIndex();
				await drainMicrotasks();
				expect(repair).toHaveBeenCalledWith(COPY, SHARED, ORIG);
				const repaired = Promise.resolve(repair.mock.results[0]!.value);
				try {
					expect(processing).toBe(true);
					expect(v.texts.get(COPY)).toBe(prior);
					show.draw(300, 300);
					const local = structuredClone(deckModel(deck));
					expect(local).toHaveLength(1);
					expect(local[0]!.id).not.toBe("orig-saved");
					expect(scheduled).not.toHaveBeenCalled();
					expect(immediate).not.toHaveBeenCalled();
					const tasks: (() => Promise<void>)[] = [];
					if (end === "quit") v.plugin.flushOnQuit({ add: task => tasks.push(task) });
					const closing = end === "teardown" || end === "locked teardown" || end.startsWith("source read during teardown");
					if (closing) setSlidesInk(false);
					const finish = closing ? v.plugin.finishPersistence() : Promise.all(tasks.map(run => run()));
					await drainMicrotasks();
					expect(deck.disposed).toBe(closing);
					expect(v.texts.get(COPY)).toBe(prior);
					writing.release();
					await repaired;
					await drainMicrotasks();
					const fresh = v.idOf(COPY)!;
					expect(fresh).toBeTruthy();
					expect(fresh).not.toBe(SHARED);
					expect(v.texts.get(COPY)).toBe(prior.replace(SHARED, fresh));
					if (sourceRead) expect.soft(v.reads.some(r => !r.cached && r.file === v.file(COPY))).toBe(true);
					const callbacks = idChanged.mock.calls.length;
					expect(v.plugin.pageIds.owner(fresh)).toBe(COPY);
					if (end === "close after notification") {
						expect(idChanged.mock.calls.some(([path, , id]) => path === COPY && id === fresh)).toBe(true);
						expect(deck.disposed).toBe(false);
						setSlidesInk(false);
						expect(deck.disposed).toBe(true);
					}
					const late = end === "close after notification" ? v.plugin.finishPersistence() : Promise.resolve();
					const inventory = [...v.adapter.files];
					if (end.endsWith("Obsidian shows the new ID first")) {
						await vi.advanceTimersByTimeAsync(5);
						v.plugin.checkPageIdentity(COPY);
					}
					loading.release();
					await vi.advanceTimersByTimeAsync(2900);
					await Promise.all([finish, late]);
					if (end === "live" || end.startsWith("source read while live")) await v.closeAndFlush();
					const sid = slidesSidecarId(fresh);
					const cold = new FakeAdapter();
					for (const [p, text] of v.adapter.files) cold.files.set(p, text);
					for (const [p, time] of v.adapter.mtimes) cold.mtimes.set(p, time);
					const reopened = new PageStore({ vault: { adapter: cold } } as never);
					const original = await reopened.load(source), saved = await reopened.load(sid);
					const old = parsePage(bytes, source).data;
					expect.soft(v.texts.get(ORIG)).toBe(note);
					expect.soft(v.changes.map(w => w.file.path)).toEqual([COPY]);
					expect.soft(scheduled.mock.calls.map(([id]) => id)).not.toContain(source);
					expect.soft(immediate.mock.calls.map(([id]) => id)).not.toContain(source);
					expect.soft(v.adapter.files.get(sidecarPath(source))).toBe(bytes);
					expect.soft(original?.data).toEqual(old);
					expect(await inOneShownFile(v, local)).toEqual([sidecarPath(sid)]);
					expect.soft(saved?.data.strokes).toEqual([...old.strokes, ...local.map(asSaved)]);
					expect.soft(writes.filter(w => w.id !== sid)).toEqual([]);
					onlyHolderWritten(v.adapter, inventory, sidecarPath(sid));
					const atClose = capture.image();
					setSlidesInk(false);
					const records = await capture.cold(atClose);
					expect(records).toHaveLength(1);
					expect(records[0]!.edit.after.ink).toEqual([[0, local]]);
					expect(records[0]!.edit.after.loaded).toBe(false);
					expect.soft(saved?.data.deck).toEqual(old.deck);
					expect.soft(saved?.data.slides).toEqual(old.slides);
				} finally {
					writing.release();
					loading.release();
					await drainMicrotasks();
				}
			});
	}
});

describe("the notice's hand fix, deleting the id line", () => {
	it("deleting the id line from the note whose presentation is open does not send its held stroke to the other note's slides ink", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		await openBothInline();
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the copy is locked").toBe(true);
		const { deck, show } = await v.present(COPY);
		show.draw(300, 300);
		const held = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		expect(held, "precondition: the stroke is held in memory").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "precondition: nothing written while locked").toBe(before);

		await deleteIdLine(v, COPY);
		expect(v.idOf(COPY), "precondition: the copy no longer carries the shared id").not.toBe(SHARED);
		expect(v.plugin.ambiguousIds.has(SHARED), "precondition: the original now owns the id alone").toBe(false);

		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the copy's held stroke reached the original's slides ink file").toBe(before);
		const fresh = v.idOf(COPY);
		expect(fresh, "the copy's held stroke was not given a fresh id").toBeTruthy();
		expect(fresh).not.toBe(SHARED);
		expect(onDisk(v.adapter, slidesSidecarId(fresh!)), "only the deck's own stroke reaches the fresh id").toEqual([held.id]);
	});

	it("control: deleting the id line from the other note lets the open presentation save its held stroke under the id", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		await openBothInline();
		const { deck, show } = await v.present(COPY);
		show.draw(300, 300);
		const held = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "precondition: nothing written while locked").toBe(before);

		await deleteIdLine(v, ORIG);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock cleared").toBe(false);

		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(SHARED)), "held stroke was lost").toEqual(["orig-saved", held.id]);
	});
});

describe("held Slides ink when the shared id is resolved with the presentation open", () => {
	it("the held stroke is saved when the lock clears, without another stroke or a close", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		const { deck, show } = await v.present(COPY);
		show.draw(300, 300);
		const held = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "precondition: nothing written while locked").toBe(before);

		v.texts.delete(ORIG);
		v.plugin.recheckCollision(SHARED);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock cleared").toBe(false);

		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await v.store.flush();
		expect(onDisk(v.adapter, slidesSidecarId(SHARED)), "the held stroke waited for another stroke or a close").toEqual(["orig-saved", held.id]);
	});

	it("the held stroke is saved when the original is deleted, without another stroke or a close", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		const { deck, show } = await v.present(COPY);
		show.draw(300, 300);
		const held = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "precondition: nothing written while locked").toBe(before);

		v.unlisted.add(ORIG);
		await v.plugin.onFileDeleted(Object.assign(new TFile(), { path: ORIG, extension: "md", basename: "Deck" }));
		v.texts.delete(ORIG);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock cleared").toBe(false);

		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await v.store.flush();
		expect(onDisk(v.adapter, slidesSidecarId(SHARED)), "the held stroke waited for another stroke or a close").toEqual(["orig-saved", held.id]);
	});

	it("a held erase, whole and partial, is saved when the lock clears, without another stroke or a close", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const points: InkPoint[] = Array.from({ length: 61 }, (_, i) => ({ x: 100 + i * 4, y: 400, pressure: 0.5, t: i * 8 }));
		const long: InkStroke = { id: "long-saved", tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page: pageOfSlide(0) };
		const before = v.seedSlides(SHARED, "orig-saved", [long]);
		v.plugin.buildPageIdIndex();
		const { deck, show } = await v.present(COPY);
		expect(deckModel(deck).map((s) => s.id).sort(), "precondition: the copy's deck shows both stored strokes").toEqual(["long-saved", "orig-saved"]);

		setEraserWholeStrokes(true);
		show.erase(74, 70, 86);
		setEraserWholeStrokes(false);
		show.erase(130, 215, 235);
		const left = deckModel(deck);
		expect(left.some((s) => s.id === "orig-saved"), "precondition: the whole erase took the stroke off the deck").toBe(false);
		expect(left.some((s) => s.id === "long-saved"), "precondition: the partial erase cut the long stroke").toBe(false);
		expect(left.length, "precondition: the partial erase left two pieces").toBe(2);
		const pieces = left.map((s) => s.id).sort();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "precondition: nothing written while locked").toBe(before);

		v.texts.delete(ORIG);
		v.plugin.recheckCollision(SHARED);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock cleared").toBe(false);

		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await v.store.flush();
		expect(onDisk(v.adapter, slidesSidecarId(SHARED))?.sort(), "the held erase waited for another stroke or a close").toEqual(pieces);
	});

	it("control: the held stroke lands in the id's slides ink at close", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		const { deck, show } = await v.present(COPY);
		show.draw(300, 300);
		const held = deckModel(deck).find((s) => s.id !== "orig-saved")!;
		v.texts.delete(ORIG);
		v.plugin.recheckCollision(SHARED);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock cleared").toBe(false);

		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(SHARED)), "held stroke was lost").toEqual(["orig-saved", held.id]);
	});
});

describe("a note's edited id is followed by its Slides ink", () => {
	const OWN = "own-deck-id";
	const EDITED = "edited-deck-id";

	function listing(fake: FakeAdapter): FakeAdapter {
		return Object.assign(Object.create(fake) as FakeAdapter, {
			async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
				const prefix = dir.endsWith("/") ? dir : dir + "/";
				return { files: [...fake.files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")), folders: [] };
			},
		});
	}

	async function editId(v: ReturnType<typeof vault>, path: string, id: string): Promise<void> {
		v.texts.set(path, `---\nhandwriting-page-id: ${id}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(path);
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
	}

	async function ownNote() {
		const v = vault({ [ORIG]: OWN });
		v.seedSlides(OWN, "drawn-here");
		giveInlineInk(v, OWN);
		v.plugin.buildPageIdIndex();
		await inlineInk.ensureLoaded(ORIG);
		await drainMicrotasks();
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note is open under its own id").toBe(OWN);
		return v;
	}

	afterEach(() => resetForks());

	it("with the presentation closed, the Slides ink drawn here is under the new id", async () => {
		const v = await ownNote();
		await editId(v, ORIG, EDITED);
		await v.store.flush();
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)), "the Slides ink stayed under the old id").toEqual(["drawn-here"]);
		expect(v.adapter.files.has(sidecarPath(slidesSidecarId(OWN))), "the old Slides file did not stay under its name").toBe(true);
	});

	it("when the new id already has Slides ink, the ink drawn here is listed beside it by fix ink de-sync", async () => {
		const v = await ownNote();
		v.seedSlides(EDITED, "drawn-there");
		await editId(v, ORIG, EDITED);
		await v.store.flush();
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)), "the other device's Slides ink was written over").toEqual(["drawn-there"]);
		const host = forkHostFor({ adapter: listing(v.adapter), store: v.store } as never);
		resetForks();
		await refreshForks(host, ".handwriting");
		const rec = listForks().find((f) => f.pageId === slidesSidecarId(EDITED));
		expect(rec, "the Slides ink drawn here sits in a file nothing lists").toBeDefined();
		expect(parsePage(v.adapter.files.get(rec!.incomingPath)!, slidesSidecarId(EDITED)).data.strokes.map((s) => s.id)).toEqual(["drawn-here"]);
	});

	it("with the presentation open, a stroke drawn after the change is saved under the new id", async () => {
		const v = await ownNote();
		const { deck, show } = await v.present(ORIG);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck shows the saved Slides ink").toEqual(["drawn-here"]);
		await editId(v, ORIG, EDITED);
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "drawn-here")!;
		expect(local, "precondition: the stroke is on the deck").toBeDefined();
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)) ?? [], "the stroke drawn after the change went to a file the note does not name").toEqual(["drawn-here", local.id]);
		expect(onDisk(v.adapter, slidesSidecarId(OWN)) ?? [], "the deck kept writing the old id's Slides file").not.toContain(local.id);
	});

	it("control: a duplicate-locked copy that edits its id leaves the shared Slides file as it was", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		await openBothInline();
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the copy is locked").toBe(true);
		await editId(v, COPY, EDITED);
		await v.store.flush();
		expect(inlineInk.pageIdOf(COPY), "precondition: the copy followed its new id").toBe(EDITED);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the original's Slides ink was moved or rewritten").toBe(before);
		expect(v.adapter.files.has(sidecarPath(slidesSidecarId(EDITED))), "the original's Slides ink was copied to the copy's new id").toBe(false);
	});

	it("with the presentation open on a duplicate-locked copy, an edited id takes only the ink drawn here, under the new id", async () => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED });
		const before = v.seedSlides(SHARED, "orig-saved");
		v.plugin.buildPageIdIndex();
		await openBothInline();
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the copy is locked").toBe(true);
		const { deck, show } = await v.present(COPY);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck shows the shared Slides ink").toEqual(["orig-saved"]);
		show.draw(300, 300);
		const first = deckModel(deck).find((s) => s.id !== "orig-saved");
		expect(first, "precondition: the stroke is on the deck").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "precondition: nothing written while locked").toBe(before);

		await editId(v, COPY, EDITED);
		expect(inlineInk.pageIdOf(COPY), "precondition: the copy followed its new id").toBe(EDITED);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock went with the old id").toBe(false);
		show.draw(200, 200);
		const second = deckModel(deck).find((s) => s.id !== "orig-saved" && s.id !== first!.id);
		expect(second, "precondition: the second stroke is on the deck").toBeDefined();
		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the copy's deck wrote into the original's Slides ink").toBe(before);
		expect(onDisk(v.adapter, slidesSidecarId(EDITED))?.sort() ?? [], "the copy's Slides ink under the new id is not the ink drawn here").toEqual([first!.id, second!.id].sort());
	});

	async function underIdOrListed(v: ReturnType<typeof vault>, id: string): Promise<string[]> {
		await v.store.flush();
		const host = forkHostFor({ adapter: listing(v.adapter), store: v.store } as never);
		resetForks();
		await refreshForks(host, ".handwriting");
		const listed = listForks()
			.filter((f) => f.pageId === id)
			.flatMap((f) => parsePage(v.adapter.files.get(f.incomingPath)!, id).data.strokes.map((s) => s.id));
		return [...(onDisk(v.adapter, id) ?? []), ...listed];
	}

	function holdWritesTo(fake: FakeAdapter, path: string) {
		const g = gate();
		let waiting = 0;
		const write = fake.write.bind(fake);
		vi.spyOn(fake, "write").mockImplementation(async (p: string, d: string) => {
			if (p === path || p.startsWith(`${path.slice(0, -".json".length)}+from-`)) {
				waiting++;
				await g.promise;
			}
			return write(p, d);
		});
		return { release: g.release, waiting: () => waiting };
	}

	function inlineStroke(id: string): InkStroke {
		const { page: _page, ...s } = stroke(id, 40, 40, 0);
		return s as InkStroke;
	}

	it("63a: when the new id already has Slides ink, the open deck drops the old id's strokes and its next save keeps them out of the new id's file", async () => {
		const v = await ownNote();
		v.seedSlides(EDITED, "drawn-there");
		const { deck, show } = await v.present(ORIG);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck shows the saved Slides ink").toEqual(["drawn-here"]);
		await editId(v, ORIG, EDITED);
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "drawn-here" && s.id !== "drawn-there");
		expect(local, "precondition: the stroke is on the deck").toBeDefined();
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(EDITED))?.sort() ?? [], "the set-aside ink went live in the new id's Slides file").toEqual(["drawn-there", local!.id].sort());
		const listed = (await underIdOrListed(v, slidesSidecarId(EDITED))).filter((s) => s === "drawn-here");
		expect(listed, "the old id's Slides ink is not in the copy listed beside the new id, once").toEqual(["drawn-here"]);
	});

	it("63b: when the old id passes to another note before the edit settles, the open deck does not copy that note's Slides ink to the new id", async () => {
		const v = await ownNote();
		const theirs = v.adapter.files.get(sidecarPath(slidesSidecarId(OWN)));
		v.seedSlides(EDITED, "drawn-there");
		const { deck, show } = await v.present(ORIG);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck shows the old id's Slides ink").toEqual(["drawn-here"]);
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		v.plugin.pageIds.transfer(OWN, "Other.md");
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "drawn-here" && s.id !== "drawn-there");
		expect(local, "precondition: the stroke is on the deck").toBeDefined();
		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(OWN))), "the other note's Slides file was moved or rewritten").toBe(theirs);
		expect(onDisk(v.adapter, slidesSidecarId(EDITED))?.sort() ?? [], "the other note's Slides ink was copied to this note's new id").toEqual(["drawn-there", local!.id].sort());
	});

	it("keep: with the presentation open and no Slides file under the new id, a stroke drawn before the change can still be undone after it", async () => {
		const v = await ownNote();
		const { deck, show } = await v.present(ORIG);
		show.draw(300, 300);
		const before = deckModel(deck).find((s) => s.id !== "drawn-here");
		expect(before, "precondition: the stroke is on the deck").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(onDisk(v.adapter, slidesSidecarId(OWN))?.sort(), "precondition: the stroke is saved under the old id").toEqual(["drawn-here", before!.id].sort());
		await editId(v, ORIG, EDITED);
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		expect(deckModel(deck).map((s) => s.id).sort(), "the deck's own Slides ink left the screen").toEqual(["drawn-here", before!.id].sort());
		expect(deck.status().undoLabel, "the deck forgot what undo takes back").not.toBeNull();
		expect(deck.run("undo"), "undo did nothing after the change").toBe(true);
		expect(deckModel(deck).map((s) => s.id), "undo did not take back the stroke drawn before the change").toEqual(["drawn-here"]);
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)) ?? [], "the undo was not saved under the new id").toEqual(["drawn-here"]);
	});

	it("66-inline: a note stroke queued while the inline file moves is under the new id or listed beside it, with no further text edit", async () => {
		const v = await ownNote();
		const hold = holdWritesTo(v.adapter, sidecarPath(EDITED));
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		await vi.advanceTimersByTimeAsync(5_000);
		await drainMicrotasks();
		expect(hold.waiting(), "precondition: the inline file's move is under way").toBe(1);
		inlineInk.commit(ORIG, inlineStroke("drawn-in-the-move"));
		await vi.advanceTimersByTimeAsync(2_000);
		hold.release();
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(await underIdOrListed(v, EDITED), "the stroke drawn during the move sits where nothing names or lists it").toContain("drawn-in-the-move");
		expect(inlineInk.pageIdOf(ORIG), "the note stayed on the old id after a part-done move").toBe(EDITED);
	});

	it("66-slides: a deck stroke queued while the Slides file moves is under the new id or listed beside it, with no further text edit", async () => {
		const v = await ownNote();
		const { deck, show } = await v.present(ORIG);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck shows the saved Slides ink").toEqual(["drawn-here"]);
		const hold = holdWritesTo(v.adapter, sidecarPath(slidesSidecarId(EDITED)));
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		await vi.advanceTimersByTimeAsync(5_000);
		await drainMicrotasks();
		expect(hold.waiting(), "precondition: the Slides file's move is under way").toBe(1);
		show.draw(300, 300);
		const local = deckModel(deck).find((s) => s.id !== "drawn-here");
		expect(local, "precondition: the stroke is on the deck").toBeDefined();
		await vi.advanceTimersByTimeAsync(2_000);
		hold.release();
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(deckModel(deck).map((s) => s.id), "the stroke drawn during the move left the open deck").toContain(local!.id);
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)) ?? [], "the new id's live Slides file lacks the stroke drawn during the move").toContain(local!.id);
		const followed = inlineInk.pageIdOf(ORIG);
		await v.closeAndFlush();
		expect(await underIdOrListed(v, slidesSidecarId(EDITED)), "the deck stroke drawn during the move sits where nothing names or lists it").toContain(local!.id);
		expect(followed, "the note stayed on the old id after a part-done move").toBe(EDITED);
	});

	it("63c: a deck stroke saved before the edit stays out of the new id's live Slides file when the old file is set aside", async () => {
		const v = await ownNote();
		v.seedSlides(EDITED, "drawn-there");
		const { deck, show } = await v.present(ORIG);
		show.draw(300, 300);
		const before = deckModel(deck).find((s) => s.id !== "drawn-here");
		expect(before, "precondition: the stroke is on the deck").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		expect(onDisk(v.adapter, slidesSidecarId(OWN))?.sort(), "precondition: the stroke is saved under the old id").toEqual(["drawn-here", before!.id].sort());
		await editId(v, ORIG, EDITED);
		expect(inlineInk.pageIdOf(ORIG), "precondition: the note followed its new id").toBe(EDITED);
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)) ?? [], "the stroke saved under the old id went live in the new id's Slides file").not.toContain(before!.id);
		expect(await underIdOrListed(v, slidesSidecarId(EDITED)), "the stroke saved under the old id is not in the copy listed beside the new id").toContain(before!.id);
	});

	it("66-cap: a queue that will not write is retried a few times, not every grace for the session, and the next identity check still follows", async () => {
		const v = await ownNote();
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
		inlineInk.commit(ORIG, inlineStroke("queued-under-old"));
		v.adapter.failWriteTimes = 1_000_000;
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		const rounds = errors.mock.calls.filter((c) => String(c[0]).includes("could not move the old id's ink")).length;
		expect(inlineInk.pageIdOf(ORIG), "precondition: the queue held the note on the old id").toBe(OWN);
		expect(rounds, "the part-done move was not retried on a timer").toBeGreaterThan(1);
		expect(rounds, "the part-done move is retried every grace, without end").toBeLessThanOrEqual(4);
		v.adapter.failWriteTimes = 0;
		v.plugin.checkPageIdentity(ORIG);
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(inlineInk.pageIdOf(ORIG), "the next identity check did not follow the new id").toBe(EDITED);
		expect(await underIdOrListed(v, EDITED), "the queued stroke sits where nothing names or lists it").toContain("queued-under-old");
	});

	it("owner-moved: when the old id passes to another note during the move, that note's Slides file stays where it is", async () => {
		const v = await ownNote();
		const theirs = v.adapter.files.get(sidecarPath(slidesSidecarId(OWN)));
		const hold = holdWritesTo(v.adapter, sidecarPath(EDITED));
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		await vi.advanceTimersByTimeAsync(5_000);
		await drainMicrotasks();
		expect(hold.waiting(), "precondition: the inline file's move is under way").toBe(1);
		v.plugin.pageIds.transfer(OWN, "Other.md");
		hold.release();
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		await v.store.flush();
		expect(v.adapter.files.get(sidecarPath(slidesSidecarId(OWN))), "the other note's Slides file was moved to this note's new id").toBe(theirs);
		expect(v.adapter.files.has(sidecarPath(slidesSidecarId(EDITED))), "the other note's Slides ink was copied to this note's new id").toBe(false);
		expect(inlineInk.pageIdOf(ORIG), "the note did not follow its new id").toBe(EDITED);
	});

	it("a note stroke lifted while the Slides file moves is under the new id or listed beside it, with no further text edit", async () => {
		const v = await ownNote();
		const hold = holdWritesTo(v.adapter, sidecarPath(slidesSidecarId(EDITED)));
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		await vi.advanceTimersByTimeAsync(5_000);
		await drainMicrotasks();
		expect(hold.waiting(), "precondition: the Slides file's move is under way").toBe(1);
		inlineInk.commit(ORIG, inlineStroke("drawn-in-slides-move"));
		await vi.advanceTimersByTimeAsync(2_000);
		hold.release();
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(await underIdOrListed(v, EDITED), "the note stroke lifted during the Slides move sits where nothing names or lists it").toContain("drawn-in-slides-move");
		expect(inlineInk.pageIdOf(ORIG), "the note stayed on the old id after a part-done move").toBe(EDITED);
	});

	it("a note stroke lifted 300 ms before the Slides file's move ends, still queued, is under the new id or listed beside it, with no further text edit", async () => {
		const v = await ownNote();
		const hold = holdWritesTo(v.adapter, sidecarPath(slidesSidecarId(EDITED)));
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		await vi.advanceTimersByTimeAsync(5_000);
		await drainMicrotasks();
		expect(hold.waiting(), "precondition: the Slides file's move is under way").toBe(1);
		inlineInk.commit(ORIG, inlineStroke("drawn-in-slides-move"));
		await vi.advanceTimersByTimeAsync(300);
		hold.release();
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(await underIdOrListed(v, EDITED), "the note stroke lifted during the Slides move sits where nothing names or lists it").toContain("drawn-in-slides-move");
		expect(inlineInk.pageIdOf(ORIG), "the note stayed on the old id after a part-done move").toBe(EDITED);
	});

	async function followReadHeld() {
		const v = await ownNote();
		const points: InkPoint[] = Array.from({ length: 61 }, (_, i) => ({ x: 100 + i * 4, y: 400, pressure: 0.5, t: i * 8 }));
		const long: InkStroke = { id: "long-saved", tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page: pageOfSlide(0) };
		v.seedSlides(OWN, "drawn-here", [long]);
		const { deck, show } = await v.present(ORIG);
		expect(deckModel(deck).map((s) => s.id).sort(), "precondition: the deck shows both saved strokes").toEqual(["drawn-here", "long-saved"]);
		const g = gate();
		let waiting = 0;
		const host = deck.host;
		const load = host.loadSidecar.bind(host);
		vi.spyOn(host, "loadSidecar").mockImplementation(async (sid: string) => {
			if (sid === slidesSidecarId(EDITED)) {
				waiting++;
				await g.promise;
			}
			return load(sid);
		});
		v.texts.set(ORIG, `---\nhandwriting-page-id: ${EDITED}\n---\n${DECK_SOURCE}\n`);
		v.plugin.checkPageIdentity(ORIG);
		await vi.advanceTimersByTimeAsync(5_000);
		await drainMicrotasks();
		expect(waiting, "precondition: the deck's read of the new id's Slides file is under way").toBe(1);
		expect(onDisk(v.adapter, slidesSidecarId(EDITED))?.sort(), "precondition: the old Slides file became the new id's live file").toEqual(["drawn-here", "long-saved"]);
		return {
			v, deck, show,
			async release(): Promise<void> {
				g.release();
				for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(2_000);
				await drainMicrotasks();
			},
		};
	}

	function snapshotIds(deck: SlidesDeck): string[] {
		return (deck.snapshot()?.strokes ?? []).map((s) => s.id).sort();
	}

	it("a stroke erased while the deck reads the new id's Slides file stays erased, on screen and saved", async () => {
		const { v, deck, show, release } = await followReadHeld();
		setEraserWholeStrokes(true);
		show.erase(74, 70, 86);
		expect(deckModel(deck).map((s) => s.id), "precondition: the whole erase took the stroke off the deck").toEqual(["long-saved"]);
		await release();
		expect(deckModel(deck).map((s) => s.id), "the erased stroke came back on screen when the read landed").toEqual(["long-saved"]);
		expect(snapshotIds(deck), "the deck's snapshot holds the erased stroke").toEqual(["long-saved"]);
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(EDITED)) ?? [], "the erased stroke was saved under the new id").toEqual(["long-saved"]);
	});

	it("a stroke cut while the deck reads the new id's Slides file keeps only its pieces, on screen and saved", async () => {
		const { v, deck, show, release } = await followReadHeld();
		setEraserWholeStrokes(false);
		show.erase(130, 215, 235);
		const left = deckModel(deck).map((s) => s.id);
		expect(left, "precondition: the partial erase cut the long stroke").not.toContain("long-saved");
		const pieces = left.filter((id) => id !== "drawn-here").sort();
		expect(pieces.length, "precondition: the partial erase left two pieces").toBe(2);
		const want = ["drawn-here", ...pieces].sort();
		await release();
		expect(deckModel(deck).map((s) => s.id).sort(), "the cut stroke came back whole beside its pieces when the read landed").toEqual(want);
		expect(snapshotIds(deck), "the deck's snapshot holds the cut stroke whole").toEqual(want);
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(EDITED))?.sort() ?? [], "the cut stroke was saved whole under the new id").toEqual(want);
	});
});

describe("fix ink de-sync with the presentation open", () => {
	const OWN = "own-deck-id";

	function listing(fake: FakeAdapter): FakeAdapter {
		return Object.assign(Object.create(fake) as FakeAdapter, {
			async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
				const prefix = dir.endsWith("/") ? dir : dir + "/";
				return { files: [...fake.files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")), folders: [] };
			},
		});
	}

	const deckHolds = (slidesPersistence as unknown as { slidesDeckHolds?: (pageId: string) => boolean }).slidesDeckHolds;

	function hostFor(v: ReturnType<typeof vault>) {
		return forkHostFor({
			adapter: listing(v.adapter),
			store: v.store,
			restoreOpen: async (pageId: string, data: never) => (await inlineInk.restoreRevision(pageId, data)) !== null,
			duplicateLocked: (pageId: string) => inlineInk.duplicateLockedOn(pageId),
			...(deckHolds ? { deckHolds: (pageId: string) => deckHolds(pageId) } : {}),
		} as never);
	}

	async function openDeck() {
		const v = vault({ [ORIG]: OWN });
		v.seedSlides(OWN, "drawn-here");
		giveInlineInk(v, OWN);
		v.plugin.buildPageIdIndex();
		await inlineInk.ensureLoaded(ORIG);
		await drainMicrotasks();
		const { deck, show } = await v.present(ORIG);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck shows the saved Slides ink").toEqual(["drawn-here"]);
		return { v, deck, show, host: hostFor(v) };
	}

	async function keptSlidesCopy(v: ReturnType<typeof vault>, host: ReturnType<typeof hostFor>) {
		const sid = slidesSidecarId(OWN);
		const keptPath = sidecarPath(`${sid}.conflict-1757700000000`);
		const theirs = serializePage({
			...emptyPage(sid), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
			slides: sectionHashes(DECK_SOURCE).map((hash, index) => ({ index, hash })),
			strokes: [stroke("t-other", 100, 100, pageOfSlide(0))],
		});
		v.adapter.externalWrite(keptPath, theirs);
		resetForks();
		await refreshForks(host, ".handwriting");
		const rec = listForks().find((f) => f.pageId === sid);
		expect(rec, "precondition: fix ink de-sync lists the kept copy").toBeDefined();
		expect(rec!.kept, "precondition: the listed fork is the save guard's kept copy").toBeTruthy();
		return { sid, keptPath, theirs, rec: rec! };
	}

	afterEach(() => resetForks());

	it("take the other on the deck's kept copy: refused, nothing copied or written, the deck's next save lands; with the deck closed the same choice applies", async () => {
		const { v, deck, show, host } = await openDeck();
		const { sid, keptPath, theirs, rec } = await keptSlidesCopy(v, host);
		const live = v.adapter.files.get(sidecarPath(sid));
		const files = [...v.adapter.files.keys()].sort();

		const refused = await applyForkDecision(host, rec, "take-theirs");
		await drainMicrotasks();
		expect(refused, "the choice applied while the open deck holds the page it would replace").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(v.adapter.files.get(sidecarPath(sid)), "the live Slides file was written").toBe(live);
		expect(v.adapter.files.get(keptPath), "the kept copy was changed or moved").toBe(theirs);
		expect([...v.adapter.files.keys()].sort(), "a file was copied, renamed or removed").toEqual(files);
		expect(listForks().some((f) => f.pageId === sid), "the fork left the list").toBe(true);

		show.draw(300, 300);
		const drawn = deckModel(deck).find((s) => s.id !== "drawn-here");
		expect(drawn, "precondition: the new stroke is on the deck").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await v.store.flush();
		expect(onDisk(v.adapter, sid), "the deck's next save did not land").toEqual(["drawn-here", drawn!.id]);

		await v.closeAndFlush();
		const applied = await applyForkDecision(host, rec, "take-theirs");
		await drainMicrotasks();
		expect(applied, "the same choice did not apply once the deck was closed").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(onDisk(v.adapter, sid), "the live Slides file does not hold the chosen side").toEqual(["t-other"]);
	});

	it("take the other with no deck open, and the presentation opens while the current page is copied aside: refused with the file left to the deck, or the file keeps the chosen side after the deck draws", async () => {
		const v = vault({ [ORIG]: OWN });
		v.seedSlides(OWN, "drawn-here");
		giveInlineInk(v, OWN);
		v.plugin.buildPageIdIndex();
		await inlineInk.ensureLoaded(ORIG);
		await drainMicrotasks();
		const host = hostFor(v);
		const { sid, keptPath, theirs, rec } = await keptSlidesCopy(v, host);
		let held = false;
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		const write = v.adapter.write.bind(v.adapter);
		vi.spyOn(v.adapter, "write").mockImplementation(async (p: string, d: string) => {
			if (p.includes(sid) && p.endsWith("-restore.json")) {
				held = true;
				await gate;
			}
			await write(p, d);
		});

		const deciding = applyForkDecision(host, rec, "take-theirs");
		await drainMicrotasks();
		expect(held, "precondition: the choice is copying the current page aside").toBe(true);
		const { deck, show } = await v.present(ORIG);
		await drainMicrotasks();
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck opened on the page the choice would replace").toEqual(["drawn-here"]);
		release();
		const out = await deciding;
		await drainMicrotasks();
		show.draw(300, 300);
		const drawn = deckModel(deck).find((s) => s.id !== "drawn-here");
		expect(drawn, "precondition: the new stroke is on the deck").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await v.store.flush();
		await drainMicrotasks();

		if (out.kind === "refused") {
			expect(out, "a refused choice claimed a write or left the list").toMatchObject({ wrote: false, stillListed: true });
			expect(v.adapter.files.get(keptPath), "a refused choice changed or moved the kept copy").toBe(theirs);
			expect(onDisk(v.adapter, sid), "the deck's next save did not land after the refused choice").toEqual(["drawn-here", drawn!.id]);
		} else {
			expect(onDisk(v.adapter, sid), "the choice applied, and the deck opened meanwhile saved the page it replaced back over it").toContain("t-other");
		}
	});

	it("take the other while the opening presentation is still reading the page: refused, nothing copied or written, and the deck's load and next save land", async () => {
		const v = vault({ [ORIG]: OWN });
		v.seedSlides(OWN, "drawn-here");
		giveInlineInk(v, OWN);
		v.plugin.buildPageIdIndex();
		await inlineInk.ensureLoaded(ORIG);
		await drainMicrotasks();
		const host = hostFor(v);
		const { sid, keptPath, theirs, rec } = await keptSlidesCopy(v, host);
		let reading = false;
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		const read = v.adapter.read.bind(v.adapter);
		vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			if (p === sidecarPath(sid) && !reading) {
				reading = true;
				await gate;
			}
			return read(p);
		});
		const { deck, show } = await v.present(ORIG);
		expect(reading, "precondition: the opening deck is reading its Slides file").toBe(true);
		expect(deckModel(deck), "precondition: the deck has not loaded yet").toEqual([]);
		const live = v.adapter.files.get(sidecarPath(sid));
		const files = [...v.adapter.files.keys()].sort();

		const out = await applyForkDecision(host, rec, "take-theirs");
		await drainMicrotasks();
		release();
		await drainMicrotasks();
		expect(out, "the choice applied while the opening deck was reading the page it would replace").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect(v.adapter.files.get(sidecarPath(sid)), "the live Slides file was written").toBe(live);
		expect(v.adapter.files.get(keptPath), "the kept copy was changed or moved").toBe(theirs);
		expect([...v.adapter.files.keys()].sort(), "a file was copied, renamed or removed").toEqual(files);
		expect(deckModel(deck).map((s) => s.id), "the deck's load did not land").toEqual(["drawn-here"]);

		show.draw(300, 300);
		const drawn = deckModel(deck).find((s) => s.id !== "drawn-here");
		expect(drawn, "precondition: the new stroke is on the deck").toBeDefined();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await v.store.flush();
		expect(onDisk(v.adapter, sid), "the deck's next save did not land").toEqual(["drawn-here", drawn!.id]);
	});

	it("pin: keep mine on the deck's kept copy writes nothing and applies with the deck open", async () => {
		const { v, host } = await openDeck();
		const { sid, keptPath, rec } = await keptSlidesCopy(v, host);
		const live = v.adapter.files.get(sidecarPath(sid));

		const out = await applyForkDecision(host, rec, "keep-mine");
		await drainMicrotasks();
		expect(out, "keep mine did not apply").toMatchObject({ kind: "applied", wrote: false, stillListed: false });
		expect(v.adapter.files.get(sidecarPath(sid)), "keep mine wrote the live Slides file").toBe(live);
		expect(v.adapter.files.has(keptPath), "the kept copy was not retired").toBe(false);
	});

	it("pin: a fork of the note's own ink applies with the note's presentation open", async () => {
		const { v, host } = await openDeck();
		const keptPath = sidecarPath(`${OWN}.conflict-1757700000001`);
		const page = emptyPage(OWN);
		page.surface = "inline";
		const { page: _page, ...s } = stroke("t-inline", 20, 20, 0);
		page.strokes = [s as InkStroke];
		v.adapter.externalWrite(keptPath, serializePage(page));
		resetForks();
		await refreshForks(host, ".handwriting");
		const rec = listForks().find((f) => f.pageId === OWN);
		expect(rec, "precondition: fix ink de-sync lists the note's kept copy").toBeDefined();

		const out = await applyForkDecision(host, rec!, "take-theirs");
		await drainMicrotasks();
		expect(out, "the note's own fork did not apply with its presentation open").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect(onDisk(v.adapter, OWN), "the note's live ink file does not hold the chosen side").toEqual(["t-inline"]);
	});
});

describe("verified copy slot projection", () => {
	const shared = slidesSidecarId(SHARED);
	const hashes = sectionHashes(DECK_SOURCE);
	const held = "7a3800af";
	type Route = "direct" | "startup";
	function retained(text: string, sid: string): string {
		const p = parsePage(text, sid).data;
		return serializePage({ ...p, unknownTop: { ...p.unknownTop, extra: { keep: 12 } },
			slides: [{ index: 0, hash: held }, ...p.slides!.slice(1), { index: 3, hash: hashes[0]! }],
			strokes: [stroke("retained-only", 100, 80, 1), ...p.strokes.map(s => ({ ...s, page: 4 }))] });
	}
	async function cold(adapter: FakeAdapter, sid: string) {
		const fresh = new FakeAdapter();
		for (const [path, text] of adapter.files) fresh.files.set(path, text);
		for (const [path, time] of adapter.mtimes) fresh.mtimes.set(path, time);
		return (await new PageStore({ vault: { adapter: fresh } } as never).load(sid))!.data;
	}

	async function parked(route: Route, back: boolean, long = false, wide = false, interleaved = false) {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const points = Array.from({ length: 61 }, (_, i) => ({ x: 100 + i * 4, y: 400, pressure: 0.5, t: i * 8 }));
		const line = { ...stroke("long-saved", 100, 400, 1), points, bbox: computeBBox(points, 4.4) };
		const initial = v.seedSlides(SHARED, "saved-A", long ? [line] : []);
		const baseline = interleaved ? serializePage({ ...parsePage(initial, shared).data,
			strokes: [line, stroke("B", 200, 140, 2), stroke("C", 120, 70, 1), stroke("D", 400, 310, 2)] })
			: back ? retained(initial, shared) : initial;
		const original = wide ? serializePage({ ...parsePage(baseline, shared).data, deck: { width: 1280, height: 720 } }) : baseline;
		if (back || interleaved) v.adapter.externalWrite(sidecarPath(shared), original);
		const source = v.texts.get(ORIG);
		if (route === "direct") {
			giveInlineInk(v, SHARED);
			v.plugin.pageIds.register(ORIG, SHARED);
		} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
		const scheduled = vi.spyOn(v.store, "schedule"), immediate = vi.spyOn(v.store, "saveNow");
		const { deck, show } = await v.present(COPY, wide);
		const capture = collectEdits(deck);
		const wait = gate(), file = v.file(COPY);
		let checking = false;
		v.proof.onRead = async (f, text, cached) => {
			if (file === f && !cached && v.changes.length) {
				checking = true;
				await wait.promise;
			}
			return text;
		};
		const repair = vi.spyOn(v.plugin, "resolveDuplicate");
		if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		else v.plugin.buildPageIdIndex();
		await drainMicrotasks();
		expect(checking).toBe(true);
		const fresh = v.idOf(COPY)!, sid = slidesSidecarId(fresh), path = sidecarPath(sid);
		const bytes = v.adapter.files.get(path)!;
		const release = async () => {
			wait.release();
			await repair.mock.results[0]!.value;
			await drainMicrotasks();
		};
		const finish = async () => {
			await release();
			await v.closeAndFlush();
			expect(v.texts.get(ORIG)).toBe(source);
			expect(v.adapter.files.get(sidecarPath(shared))).toBe(original);
			expect([...scheduled.mock.calls, ...immediate.mock.calls].filter(([id]) => id === shared)).toEqual([]);
		};
		const draw = (index: number, x: number) => {
			deck.sections().forEach((el, i) => el.classList.toggle("present", i === index));
			deck.remount();
			expect(deck.status().index).toBe(index);
			const before = new Set(deckModel(deck));
			show.draw(x, x);
			const added = deckModel(deck).filter(s => !before.has(s));
			expect(added).toHaveLength(1);
			const ink = added[0]!;
			return { ink, before: structuredClone(ink), page: ink.page };
		};
		return { v, deck, show, sid, path, bytes, release, finish, draw, scheduled, immediate, capture };
	}

	for (const route of ["direct", "startup"] as const) {
		it.each(["retained", "reverse", "swap", "two then one", "with peer"] as const)(
			route + " local ink follows the verified slide (%s)", async kind => {
				const back = kind === "reverse";
				const { v, deck, sid, path, bytes, release, finish, draw, scheduled, immediate, capture } = await parked(route, back);
				try {
					const swap = kind === "swap";
					const target = parsePage(swap || back ? bytes : retained(bytes, sid), sid).data;
					if (swap || back) {
						const other = swap ? 1 : 3;
						const slots = target.slides!;
						[slots[0]!.hash, slots[other]!.hash] = [slots[other]!.hash, slots[0]!.hash];
						for (const s of target.strokes) s.page = s.page === 1 ? other + 1 : 1;
						if (back) target.strokes.reverse();
						else target.strokes.push(stroke("peer-second", 210, 240, 1));
					}
					if (kind === "with peer") target.strokes.push(stroke("peer", 130, 120, 4));
					v.adapter.externalWrite(path, serializePage(target));
					const before = structuredClone(target);
					const inventory = [...v.adapter.files];
					const accepted = kind === "two then one" ? [draw(1, 380), draw(0, 300)] : [draw(0, 300)];
					const last = accepted.at(-1)!;
					expect(last.page).toBe(back ? 4 : 1);
					const prior = before.strokes.map(s => swap ? { ...s, page: s.page === 2 ? 1 : 2 } : s);
					const added = accepted.map(({ before: s }) => ({ ...s, page: s.page === 2 ? 2 : swap || back ? 1 : 4 }));
					const expected = [...prior, ...added];
					await release();
					for (const a of accepted) expect(a.ink).toEqual(a.before);
					const page = deck.snapshot()!;
					expect(page.pageId).toBe(sid);
					expect(page.deck).toEqual(before.deck);
					expect(page.unknownTop).toEqual(before.unknownTop);
					expect(page.slides).toEqual(swap ? hashes.map((hash, index) => ({ hash, index })) : before.slides);
					expect(deckModel(deck).find(s => s.id === last.ink.id)?.page).toBe(added.at(-1)!.page);
					for (const n of [1, 2, 3, 4]) {
						expect(deckModel(deck).filter(s => s.page === n)).toEqual(expected.filter(s => s.page === n));
					}
					expect(page.strokes).toEqual(expected);
					const saving = (strokes: InkStroke[]) => parsePage(serializePage({ ...before, slides: page.slides, strokes }), sid).data;
					expect.soft([...scheduled.mock.calls, ...immediate.mock.calls].filter(([id]) => id !== sid)).toEqual([]);
					expect(deck.run("undo")).toBe(true);
					expect(deck.snapshot()!.strokes).toEqual(expected.slice(0, -1));
					expect(deck.run("redo")).toBe(true);
					expect(deck.snapshot()!.strokes).toEqual(expected);
					await v.store.flushPage(sid);
					const landed = await cold(v.adapter, sid);
					expect.soft(landed).toEqual(saving(expected));
					const next = draw(0, 430);
					expect(next.page).toBe(added.at(-1)!.page);
					expect(deck.snapshot()!.strokes).toEqual([...expected, next.before]);
					await v.closeAndFlush();
					const reopened = await cold(v.adapter, sid);
					expect.soft(reopened).toEqual(saving([...expected, next.before]));
					expect(await inOneShownFile(v, [...added, next.before])).toEqual([...added, next].map(() => path));
					onlyHolderWritten(v.adapter, inventory, path);
					const records = await capture.cold();
					for (const [i, mark] of accepted.entries()) expect(records[i]!.edit.after.ink.flatMap(([, list]) => list)).toContainEqual(mark.before);
					expect(records).toHaveLength(accepted.length);
				} finally { await finish(); }
			});

		it.each(["ambiguous", "absent", "collision", "peer erase", "size", "replacement"] as const)(
			route + " refuses an unproved rebind (%s)", async kind => {
				const { v, deck, sid, path, bytes, release, finish, draw, scheduled, immediate } = await parked(route, false);
				try {
					const p = parsePage(retained(bytes, sid), sid).data;
					const mark = draw(0, 320);
					if (kind === "ambiguous") p.slides!.push({ index: 4, hash: hashes[0]! });
					if (kind === "absent") p.slides![3]!.hash = "fcbbffff";
					if (kind === "collision") p.strokes.push({ ...mark.ink, color: "#cdcdcd" });
					if (kind === "peer erase") p.strokes = p.strokes.filter(s => s.id !== "saved-A");
					if (kind === "size") p.deck = { width: 800, height: 700 };
					if (kind === "replacement") v.occupants.delete(COPY);
					const incoming = serializePage(p), live = structuredClone(deckModel(deck));
					v.adapter.externalWrite(path, incoming);
					await release();
					expect(deckModel(deck)).toEqual(live);
					expect(deck.snapshot()).toBeNull();
					expect(mark.ink).toEqual(mark.before);
					await v.closeAndFlush();
					expect([...scheduled.mock.calls, ...immediate.mock.calls].filter(([id]) => id === sid)).toEqual([]);
					expect(v.adapter.files.get(path)).toBe(incoming);
				} finally { await finish(); }
			});
	}

	for (const route of ["direct", "startup"] as const) it.each(["leave", "quit", "unload"] as const)(
		route + " unchanged retained slots survive two closes (%s)", async end => {
			const { v, deck, sid, path, bytes, release, finish } = await parked(route, false);
			let expected = "";
			const fresh = v.idOf(COPY)!;
			try {
				v.adapter.externalWrite(path, retained(bytes, sid));
				await release();
				expect(deck.sidecarId).toBe(sid);
				await v.closeAndFlush();
				const record = JSON.parse(v.adapter.files.get(path)!);
				const index = record.strokes.findIndex((s: { id: string }) => s.id === "saved-A");
				record.strokes[index].pts[2] = 0.30000000000000004;
				expected = JSON.stringify(record);
			} finally { await finish(); }
			for (let cycle = 0; cycle < 2; cycle++) {
				const current = vault({ [ORIG]: SHARED, [COPY]: fresh });
				current.adapter.externalWrite(path, expected);
				const schedule = vi.spyOn(current.store, "schedule"), save = vi.spyOn(current.store, "saveNow");
				const write = vi.spyOn(current.adapter, "write"), rename = vi.spyOn(current.adapter, "rename");
				const { deck: reopened } = await current.present(COPY);
				expect(reopened.visualSlots.get(0)).toBe(3);
				expect(reopened.snapshot()).toEqual(parsePage(expected, sid).data);
				expect(deckModel(reopened).find(s => s.id === "saved-A")!.points[0]!.pressure).toBe(0.30000000000000004);
				if (end === "quit") {
					const tasks: (() => Promise<void>)[] = [];
					current.plugin.flushOnQuit({ add: fn => tasks.push(fn) });
					const closed = Promise.all(tasks.map(fn => fn()));
					await vi.advanceTimersByTimeAsync(2900);
					await closed;
				}
				if (end === "unload") setSlidesInk(false);
				await current.closeAndFlush();
				expect.soft(schedule).not.toHaveBeenCalled();
				expect.soft(save).not.toHaveBeenCalled();
				expect.soft(write).not.toHaveBeenCalled();
				expect.soft(rename).not.toHaveBeenCalled();
				expect(current.adapter.files.get(path)).toBe(expected);
				expect(await cold(current.adapter, sid)).toEqual(parsePage(expected, sid).data);
			}
		});

	it.each(["metadata", "conflicting slot", "reserved slots", "previously deleted", "edit during load"] as const)(
		"distinguishes retained maintenance from %s", async kind => {
			const v = vault({ [ORIG]: SHARED }), path = sidecarPath(shared);
			const initial = v.seedSlides(SHARED, "saved-A");
			const p = parsePage(retained(initial, shared), shared).data;
			if (kind === "previously deleted") p.slides!.push({ index: 6, hash: "712ca123" });
			if (kind === "reserved slots") {
				p.slides![1]!.hash = hashes[2]!;
				p.slides![2]!.hash = "ae123aaa";
			}
			const bytes = serializePage(p);
			v.adapter.externalWrite(path, bytes);
			const schedule = vi.spyOn(v.store, "schedule"), immediate = vi.spyOn(v.store, "saveNow");
			const wait = gate(), load = v.store.load.bind(v.store);
			vi.spyOn(v.store, "load").mockImplementation(async (id, options) => {
				const result = await load(id, options);
				if (id === shared) await wait.promise;
				return result;
			});
			const { deck, show } = await v.present(ORIG);
			expect(deck.loaded).toBe(false);
			if (kind === "edit during load") show.draw(300, 300);
			const repaint = deck.repaint.bind(deck);
			let injected = false;
			vi.spyOn(deck, "repaint").mockImplementation(() => {
				if (!injected && deck.basePage) {
					injected = true;
					if (kind === "metadata") deck.deckSize = { width: 1024, height: 700 };
					if (kind === "conflicting slot") deck.retainedSlides.set(3, { index: 3, hash: "98e011ff" });
				}
				repaint();
			});
			wait.release();
			await drainMicrotasks();
			expect(injected).toBe(true);
			expect(deck.loaded).toBe(true);
			if (kind === "previously deleted") {
				expect(deck.retainedSlides.has(6)).toBe(true);
				expect(schedule).not.toHaveBeenCalled();
			} else expect(schedule).toHaveBeenCalledTimes(1);
			if (kind === "reserved slots") {
				expect(deck.visualSlots.get(2)).toBe(1);
				expect(deck.visualSlots.get(1)).toBeGreaterThan(3);
			}
			await v.closeAndFlush();
			const result = await cold(v.adapter, shared);
			if (kind === "previously deleted") {
				expect(immediate).not.toHaveBeenCalled();
				expect(v.adapter.files.get(path)).toBe(bytes);
			}
			if (kind === "metadata") expect(result.deck?.width).toBe(1024);
			if (kind === "edit during load") expect(result.strokes.map(s => s.page)).toEqual([4, 1, 4]);
		});

	for (const route of ["direct", "startup"] as const) it(route + " keeps an undone local gesture available without reviving it", async () => {
		const { v, deck, sid, path, bytes, release, finish, draw, capture } = await parked(route, false);
		try {
			const target = retained(bytes, sid);
			v.adapter.externalWrite(path, target);
			const first = draw(0, 300), second = draw(0, 388);
			expect(deck.run("undo")).toBe(true);
			await release();
			const previous = parsePage(target, sid).data.strokes;
			expect(deck.snapshot()?.strokes).toEqual([...previous, { ...first.before, page: 4 }]);
			expect(deck.run("redo")).toBe(true);
			expect(deck.snapshot()?.strokes).toEqual([...previous, { ...first.before, page: 4 }, { ...second.before, page: 4 }]);
			expect(second.ink.page).toBe(1);
			expect(deck.run("undo")).toBe(true);
			await v.closeAndFlush();
			expect((await cold(v.adapter, sid)).strokes).toEqual([...previous, { ...first.before, page: 4 }].map(asSaved));
			expect(await inOneShownFile(v, [{ ...first.before, page: 4 }])).toEqual([path]);
			expect([...v.adapter.files.values()].some(raw => raw.includes(second.before.id))).toBe(false);
			await capture.cold();
		} finally { await finish(); }
	});

	for (const route of ["direct", "startup"] as const) {
		it(route + " keeps both children in the interleaved parent position", async () => {
			const { v, show, deck, finish } = await parked(route, false, false, false, true);
			try {
				const capture = collectEdits(deck);
				const original = structuredClone(deck.basePage!.strokes);
				expect(original.map(s => s.id)).toEqual(["long-saved", "B", "C", "D"]);
				expect(original.map(s => s.page)).toEqual([1, 2, 1, 2]);
				setEraserWholeStrokes(false);
				show.erase(130, 215, 235);
				const split = structuredClone(deck.strokes.get(0)!);
				expect(split).toHaveLength(3);
				expect(split[2]).toEqual(original[2]);
				expect(deck.run("undo")).toBe(true);
				expect(deck.run("redo")).toBe(true);
				const edits = capture.read();
				expect(edits.map(e => e.operation)).toEqual(["erase", "undo", "redo"]);
				const after = [split[0]!, split[1]!, original[1]!, original[2]!, original[3]!];
				for (const [i, list] of [after, original, after].entries()) {
					const edit = edits[i]!;
					expect.soft(edit.after.order).toEqual(list.map(s => s.id));
					expect(new Map(edit.after.ink).get(0)).toEqual(list.filter(s => s.page === 1));
					expect(new Map(edit.after.ink).get(1)).toEqual(list.filter(s => s.page === 2));
					if (i) expect(edit.before).toEqual(edits[i - 1]!.after);
					else expect(edit.before.order).toEqual(original.map(s => s.id));
				}
				v.occupants.delete(COPY);
			} finally { await finish(); }
		});
		it(route + " stores split, Undo, Redo and empty head in order", async () => {
			const { v, deck, show, draw, finish } = await parked(route, false, true);
			try {
				const capture = collectEdits(deck);
				draw(0, 340);
				const original = structuredClone(deckModel(deck));
				setEraserWholeStrokes(false);
				show.erase(130, 215, 235);
				const split = structuredClone(deckModel(deck));
				expect(split).toHaveLength(4);
				expect(deck.run("undo")).toBe(true);
				expect(deck.run("redo")).toBe(true);
				expect(deck.run("clear-current")).toBe(true);
				const batch = capture.read();
				expect(batch.map(e => e.operation)).toEqual(["draw", "erase", "undo", "redo", "clear"]);
				for (const [i, list] of [original, split, original, split, []].entries()) {
					expect(batch[i]!.after.ink).toEqual(list.length ? [[0, list]] : []);
					expect(batch[i]!.after.order).toEqual(list.map(s => s.id));
					if (i) expect(batch[i]!.before).toEqual(batch[i - 1]!.after);
				}
				v.occupants.delete(COPY);
			} finally { await finish(); }
		});
		it(route + " preserves alternate size, visual two then one and exact samples", async () => {
			const { v, deck, show, finish } = await parked(route, true, false, true);
			const capture = collectEdits(deck);
			try {
				expect(deck.deckSize).toEqual({ width: 1280, height: 720 });
				expect(deck.visualSlots.get(0)).toBe(3);
				const expected: InkStroke[] = [];
				for (const index of [1, 0]) {
					deck.sections().forEach((el, i) => el.classList.toggle("present", i === index));
					deck.remount();
					expect(deck.status().index).toBe(index);
					const node = (show.doc.container!.querySelector as (selector: string) => FakeEl | null)(".reveal")!;
					for (let i = 0; i < 14; i++) {
						const type = !i ? "pointerdown" : i === 13 ? "pointerup" : "pointermove";
						node.dispatch({ type, pointerId: 7, pointerType: "pen", isPrimary: true, buttons: i === 13 ? 0 : 1, button: 0,
							clientX: 330 - i * 4, clientY: 310 - i * 3, pressure: i === 13 ? 0 : 0.30000000000000004,
							timeStamp: 100 + index * 500 + Math.floor(i / 2) * 16, preventDefault: () => {}, stopPropagation: () => {} });
					}
					const ink = structuredClone(deck.strokes.get(index)!.at(-1)!);
					expect(ink.page).toBe(index === 1 ? 2 : 4);
					expect(ink.points.some((p, i) => i > 0 && p.t === ink.points[i - 1]!.t)).toBe(true);
					expect(ink.points.some(p => p.pressure === 0.30000000000000004)).toBe(true);
					expected.push(ink);
				}
				expect(deck.run("undo")).toBe(true);
				expect(deck.run("redo")).toBe(true);
				const events = capture.read();
				expect(events.map(e => e.operation)).toEqual(["draw", "draw", "undo", "redo"]);
				expect(events.slice(0, 2).map(e => e.visual)).toEqual([1, 0]);
				const state = events[1]!.after;
				expect(state.size).toEqual({ width: 1280, height: 720 });
				expect(state.retained).toContainEqual({ index: 0, hash: held });
				expect(state.visualSlots).toContainEqual([0, 3]);
				expect(state.order).toEqual(["retained-only", "saved-A", ...expected.map(s => s.id)]);
				expect(new Map(state.ink).get(1)).toEqual([expected[0]]);
				expect(new Map(state.ink).get(0)!.at(-1)).toEqual(expected[1]);
				expect(events[3]!.after).toEqual(state);
				v.occupants.delete(COPY);
			} finally { await finish(); }
		});
		it.each(["whole", "cut"] as const)(route + " keeps erase history across a changed mapping (%s)", async kind => {
			const { v, deck, show, sid, path, bytes, release, finish, draw, capture } = await parked(route, false, kind === "cut");
			try {
				const text = retained(bytes, sid);
				v.adapter.externalWrite(path, text);
				const local = draw(0, 340);
				const prior = parsePage(text, sid).data.strokes;
				setEraserWholeStrokes(kind === "whole");
				if (kind === "whole") show.erase(74, 70, 86);
				else show.erase(130, 215, 235);
				const removed = kind === "whole" ? "saved-A" : "long-saved";
				const pieces = deckModel(deck).filter(s => s.id !== local.ink.id && s.id !== "saved-A");
				expect(pieces).toHaveLength(kind === "whole" ? 0 : 2);
				expect(deckModel(deck).some(s => s.id === removed)).toBe(false);
				const changed = [...prior.filter(s => s.id !== removed), ...pieces.map(s => ({ ...s, page: 4 })), { ...local.before, page: 4 }];
				const restored = [...prior, { ...local.before, page: 4 }];
				await release();
				expect(deck.snapshot()?.strokes).toEqual(changed);
				expect(deck.run("undo")).toBe(true);
				expect(deck.snapshot()?.strokes).toEqual(restored);
				expect(deck.run("redo")).toBe(true);
				expect(deck.snapshot()?.strokes).toEqual(changed);
				await v.closeAndFlush();
				expect((await cold(v.adapter, sid)).strokes).toEqual(changed.map(asSaved));
				expect(await inOneShownFile(v, [{ ...local.before, page: 4 }])).toEqual([path]);
				await capture.cold();
			} finally { await finish(); }
		});
		it(route + " cut undone before repair keeps its layer on later redo", async () => {
			const { v, deck, show, sid, path, bytes, release, finish, draw, capture } = await parked(route, false, true);
			try {
				const text = retained(bytes, sid);
				v.adapter.externalWrite(path, text);
				const mark = draw(0, 340);
				setEraserWholeStrokes(false);
				show.erase(130, 215, 235);
				const cut = structuredClone(deckModel(deck));
				expect(cut).toHaveLength(4);
				expect(cut[0]!.id).toBe("saved-A");
				expect(cut.at(-1)!.id).toBe(mark.ink.id);
				expect(cut.some(s => s.id === "long-saved")).toBe(false);
				const original = parsePage(text, sid).data;
				const after = [original.strokes[0]!, ...cut.map(s => ({ ...s, page: 4 }))];
				expect(deck.run("undo")).toBe(true);
				expect(deckModel(deck).map(s => s.id)).toEqual(["saved-A", "long-saved", mark.ink.id]);
				await release();
				expect(deck.snapshot()?.strokes).toEqual([...original.strokes, { ...mark.before, page: 4 }]);
				expect(deck.run("redo")).toBe(true);
				expect.soft(deckModel(deck)).toEqual(after);
				expect.soft(deckModel(deck).filter(s => s.page === 4)).toEqual(after.slice(1));
				expect.soft(deck.snapshot()?.strokes).toEqual(after);
				const atClose = deck.snapshot()!;
				await v.closeAndFlush();
				expect(await cold(v.adapter, sid)).toEqual(parsePage(serializePage({ ...original, slides: atClose.slides, strokes: after }), sid).data);
				expect(await inOneShownFile(v, after.filter(s => s.id === mark.ink.id))).toEqual([path]);
				await capture.cold();
			} finally { await finish(); }
		});
		it.each(["cut stands", "cut undone first"] as const)(
			route + " keeps the pieces of a cut stroke drawn here under the stroke drawn after it (%s)", async arm => {
				const { v, deck, show, sid, path, bytes, release, finish, draw, capture } = await parked(route, false);
				try {
					const target = parsePage(retained(bytes, sid), sid).data;
					target.strokes.push(stroke("peer", 130, 120, 4));
					const text = serializePage(target);
					v.adapter.externalWrite(path, text);
					const first = draw(0, 300), other = draw(1, 340), last = draw(0, 380);
					expect([first.page, other.page, last.page]).toEqual([1, 2, 1]);
					setEraserWholeStrokes(false);
					show.erase(278, 270, 298);
					const shown = structuredClone(deck.strokes.get(0)!);
					const pieces = shown.filter(s => s.id !== "saved-A" && s.id !== last.ink.id);
					expect(pieces).toHaveLength(2);
					expect(shown.map(s => s.id)).toEqual(["saved-A", pieces[0]!.id, pieces[1]!.id, last.ink.id]);
					const here = (list: InkStroke[]) => list.map(s => ({ ...s, page: s.page === 1 ? 4 : s.page }));
					const cut = [...target.strokes, ...here([...pieces, other.before, last.before])];
					const whole = [...target.strokes, ...here([first.before, other.before, last.before])];
					if (arm === "cut undone first") expect(deck.run("undo")).toBe(true);
					await release();
					if (arm === "cut undone first") {
						expect.soft(deck.snapshot()?.strokes).toEqual(whole);
						expect(deck.run("redo")).toBe(true);
					}
					for (const list of [cut, whole, cut]) {
						if (list === whole) expect(deck.run("undo")).toBe(true);
						else if (list === cut && deckModel(deck).some(s => s.id === first.ink.id)) expect(deck.run("redo")).toBe(true);
						expect.soft(deck.snapshot()?.strokes).toEqual(list);
						for (const n of [1, 2, 3, 4]) {
							expect.soft(deckModel(deck).filter(s => s.page === n)).toEqual(list.filter(s => s.page === n));
						}
					}
					await v.closeAndFlush();
					expect((await cold(v.adapter, sid)).strokes).toEqual(cut.map(asSaved));
					expect(await inOneShownFile(v, cut.filter(s => !target.strokes.some(t => t.id === s.id)))).toEqual(cut.slice(target.strokes.length).map(() => path));
					await capture.cold();
				} finally { await finish(); }
			});
		it(route + " a missing old slot proof cannot bypass copy validation", async () => {
			const { v, deck, sid, path, bytes, release, finish, draw } = await parked(route, false);
			try {
				const text = retained(bytes, sid);
				v.adapter.externalWrite(path, text);
				const persist = deck.persist.bind(deck);
				vi.spyOn(deck, "persist").mockImplementationOnce(() => {
					deck.visualSlots.set(0, 2);
					persist();
				});
				draw(0, 300);
				const heldInk = structuredClone(deckModel(deck));
				await release();
				expect(deckModel(deck)).toEqual(heldInk);
				expect(deck.snapshot()).toBeNull();
				await v.closeAndFlush();
				expect(v.adapter.files.get(path)).toBe(text);
			} finally { await finish(); }
		});
	}

	for (const route of ["direct", "startup"] as const) it(route + " interleaved Redo survives two presentation closes and a real edit", async () => {
		const { v, deck, sid, path, bytes, release, finish, draw, capture } = await parked(route, false);
		const fresh = v.idOf(COPY)!;
		const initial = retained(bytes, sid);
		try {
			v.adapter.externalWrite(path, initial);
			const second = draw(1, 385), first = draw(0, 307);
			await release();
			expect(deck.run("undo")).toBe(true);
			expect(deck.run("redo")).toBe(true);
			expect(deck.snapshot()!.strokes.map(s => s.id)).toEqual(["retained-only", "saved-A", second.before.id, first.before.id]);
		} finally { await finish(); }
		const restored = await capture.cold();
		expect((await cold(v.adapter, sid)).strokes.map(s => s.id)).toEqual(["retained-only", "saved-A", restored[0]!.edit.after.order.at(-1), restored[1]!.edit.after.order.at(-1)]);
		const ordinary = parsePage(initial, sid).data;
		ordinary.strokes.push(stroke("second-slide", 385, 385, 2), stroke("first-slide", 307, 307, 4));
		const raw = JSON.parse(serializePage(ordinary));
		raw.strokes[3].pts[2] = 0.30000000000000004;
		const exact = JSON.stringify(raw), before = parsePage(exact, sid).data;
		expect(before.strokes.map(s => s.page)).toEqual([1, 4, 2, 4]);
		let previous = exact;
		for (let cycle = 0; cycle < 3; cycle++) {
			const next = vault({ [ORIG]: SHARED, [COPY]: fresh });
			next.adapter.externalWrite(path, previous);
			const scheduled = vi.spyOn(next.store, "schedule"), saved = vi.spyOn(next.store, "saveNow");
			const written = vi.spyOn(next.adapter, "write"), renamed = vi.spyOn(next.adapter, "rename");
			const { deck: live, show } = await next.present(COPY);
			expect(live.visualSlots.get(0)).toBe(3);
			expect(live.strokes.get(0)).toEqual([before.strokes[0], before.strokes[1], before.strokes[3]]);
			expect(live.strokes.get(1)).toEqual([before.strokes[2]]);
			expect.soft(live.snapshot()?.strokes).toEqual(before.strokes);
			if (cycle < 2) {
				await next.closeAndFlush();
				expect.soft(scheduled).not.toHaveBeenCalled();
				expect.soft(saved).not.toHaveBeenCalled();
				expect.soft(written).not.toHaveBeenCalled();
				expect.soft(renamed).not.toHaveBeenCalled();
				previous = next.adapter.files.get(path)!;
				expect(previous).toBe(exact);
				expect(await cold(next.adapter, sid)).toEqual(before);
			} else {
				show.draw(410, 420);
				const added = live.strokes.get(0)!.at(-1)!;
				expect(added.page).toBe(4);
				expect(scheduled.mock.calls.at(-1)?.[1].strokes).toEqual([...before.strokes, added]);
				await next.closeAndFlush();
				const expected = serializePage({ ...before, strokes: [...before.strokes, added] });
				expect(await cold(next.adapter, sid)).toEqual(parsePage(expected, sid).data);
			}
		}
	});

	it.each(["extra", "missing", "mutated", "reordered", "different object"] as const)(
		"does not suppress a changed retained member (%s)", async kind => {
			const v = vault({ [ORIG]: SHARED });
			const initial = v.seedSlides(SHARED, "saved-A", [stroke("saved-B", 160, 130, 1)]);
			v.adapter.externalWrite(sidecarPath(shared), retained(initial, shared));
			const wait = gate(), load = v.store.load.bind(v.store);
			vi.spyOn(v.store, "load").mockImplementation(async (id, options) => {
				const read = await load(id, options);
				if (id === shared) await wait.promise;
				return read;
			});
			const schedule = vi.spyOn(v.store, "schedule");
			const { deck } = await v.present(ORIG);
			const paint = deck.repaint.bind(deck);
			let changed = false;
			vi.spyOn(deck, "repaint").mockImplementation(() => {
				const list = deck.strokes.get(0);
				if (!changed && list?.length === 3) {
					changed = true;
					if (kind === "extra") list.push(stroke("new", 150, 125, 4));
					if (kind === "missing") list.pop();
					if (kind === "mutated") list[1]!.points[1]!.pressure = 0.5000000000000001;
					if (kind === "reordered") [list[1], list[2]] = [list[2]!, list[1]!];
					if (kind === "different object") list[1] = structuredClone(list[1]!);
				}
				paint();
			});
			wait.release();
			await drainMicrotasks();
			expect(changed).toBe(true);
			expect(schedule).toHaveBeenCalledTimes(1);
			await v.closeAndFlush();
		});

	it.each(["empty swap", "insert", "new text", "edit", "held pen"] as const)(
		"real changes still save (%s)", async kind => {
			const v = vault({ [ORIG]: SHARED });
			const path = sidecarPath(shared);
			const initial = v.seedSlides(SHARED, "saved-A");
			const p = parsePage(retained(initial, shared), shared).data;
			if (kind === "empty swap") {
				p.strokes = [];
				p.slides = [1, 0, 2].map((n, index) => ({ index, hash: hashes[n]! }));
			}
			if (kind === "insert") p.slides!.splice(2, 1);
			if (kind === "new text") p.slides![2]!.hash = "88aa11ff";
			v.adapter.externalWrite(path, serializePage(p));
			const scheduled = vi.spyOn(v.store, "schedule"), immediate = vi.spyOn(v.store, "saveNow");
			const { show } = await v.present(ORIG);
			if (kind === "edit") show.draw(310, 380);
			if (kind === "held pen") {
				const el = (show.doc.container!.querySelector as (selector: string) => FakeEl | null)(".reveal")!;
				for (let i = 0; i < 13; i++) {
					const type = i ? "pointermove" : "pointerdown";
					el.dispatch({ type, pointerId: 7, pointerType: "pen", isPrimary: true, buttons: 1, button: 0,
						clientX: 330 - i * 3, clientY: 300 - i * 3, pressure: 0.45, timeStamp: 100 + i * 16,
						preventDefault: () => {}, stopPropagation: () => {} });
				}
				setSlidesInk(false);
			}
			await v.closeAndFlush();
			expect([...scheduled.mock.calls, ...immediate.mock.calls].some(([id]) => id === shared)).toBe(true);
			const stored = await cold(v.adapter, shared);
			if (kind === "edit" || kind === "held pen") {
				expect(stored.strokes).toHaveLength(3);
				expect(stored.strokes.at(-1)!.page).toBe(4);
			} else for (const hash of hashes) expect(stored.slides!.some(s => s.hash === hash)).toBe(true);
		});
});

const { hash } = await vi.importActual<{
	hash(algorithm: string, data: Uint8Array, output: "buffer"): Uint8Array;
}>("node:crypto");
const { serialize, deserialize } = await vi.importActual<{
	serialize(value: unknown): Uint8Array;
	deserialize(bytes: Uint8Array): any;
}>("node:v8");

type DeviceImage = {
	local: Map<string, string>;
	databases: Map<string, Map<string, Map<string, unknown>>>;
};

function isolatedDevice(bytes?: Uint8Array, abortFirstWrite = false) {
	let armed = abortFirstWrite;
	const disk: DeviceImage = bytes ? deserialize(bytes) : {
		local: new Map([["handwriting-install-id", "isolated-vault"]]), databases: new Map(),
	};
	const app = {
		loadLocalStorage: (key: string) => disk.local.get(key),
		saveLocalStorage: (key: string, value: string) => { disk.local.set(key, value); },
	};
	const factory = {
		open(name: string) {
			const existing = disk.databases.get(name);
			const stores = existing ?? new Map<string, Map<string, unknown>>();
			let cancelled = false;
			const db = {
				close() {},
				createObjectStore(key: string) {
					const rows = new Map<string, unknown>();
					stores.set(key, rows);
					return { add(value: unknown, id: string) { rows.set(JSON.stringify(id), structuredClone(value)); } };
				},
				transaction(_names: string[], mode: string, options: IDBTransactionOptions) {
					const writes: (() => void)[] = [];
					let aborted = false;
					const tx = {
						durability: options.durability,
						oncomplete() {}, onabort() {},
						abort() { aborted = true; },
						objectStore(key: string) {
							const rows = stores.get(key)!;
							return {
								transaction: tx as unknown as IDBTransaction,
								add(value: SlideRecord, id?: unknown) {
									const k = JSON.stringify(id ?? [value.branch, value.generation]);
									if (mode !== "readwrite" || rows.has(k)) throw Error("duplicate");
									const copy = structuredClone(value);
									writes.push(() => rows.set(k, copy));
									return { result: JSON.parse(k) };
								},
								get(id: unknown) { return { result: structuredClone(rows.get(JSON.stringify(id))) }; },
								getAllKeys() { return { result: [...rows.keys()].map(k => JSON.parse(k)) }; },
								getAll() { return { result: structuredClone([...rows.values()]) }; },
							};
						},
					};
					void Promise.resolve().then(() => {
						if (armed && mode === "readwrite" && writes.length) { armed = false; aborted = true; }
						if (aborted) return tx.onabort();
						writes.forEach(apply => apply());
						tx.oncomplete();
					});
					return tx;
				},
			};
			const req = { result: db, transaction: { abort() { cancelled = true; } }, onupgradeneeded() {}, onsuccess() {}, onerror() {} };
			void Promise.resolve().then(() => {
				if (!existing) req.onupgradeneeded();
				if (cancelled) return req.onerror();
				disk.databases.set(name, stores);
				req.onsuccess();
			});
			return req;
		},
	} as unknown as IDBFactory;
	return { service: slideRecovery(app, app.loadLocalStorage("handwriting-install-id")!, factory)!, image: () => serialize(disk) };
}

async function coldDevice(bytes: Uint8Array, edits: SlideEdit[]) {
	const branches = await isolatedDevice(bytes).service.discover();
	expect(branches).toHaveLength(1);
	const { records, current } = branches[0]!;
	expect(edits.length).toBeGreaterThan(0);
	expect(records.map(r => r.edit)).toStrictEqual(edits);
	expect(current).toStrictEqual(records.at(-1));
	for (const [i, entry] of records.entries()) {
		expect(entry.generation).toBe(i + 1);
		expect(entry.parent).toBe(records[i - 1]?.digest ?? null);
		for (const state of [entry.edit.before, entry.edit.after]) {
			const all = state.ink.flatMap(([, list]) => list);
			expect(state.order).toHaveLength(all.length);
			for (const [, list] of state.ink) {
				const ids = list.map(s => s.id);
				expect(state.order.filter(id => ids.includes(id))).toEqual(ids);
			}
		}
	}
	return records;
}

function collectEdits(deck: SlidesDeck, device = isolatedDevice()) {
	if (!vi.isMockFunction(crypto.subtle.digest)) {
		const digest = crypto.subtle.digest.bind(crypto.subtle);
		vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
			if (algorithm !== "SHA-256" || !(data instanceof Uint8Array)) return digest(algorithm, data);
			return Uint8Array.from(hash("sha256", data, "buffer")).buffer;
		});
	}
	const files: Uint8Array[] = [];
	const attempts: number[] = [];
	const recorder = vi.fn((batch: SlideEdit, write: ReturnType<typeof device.service.begin>, attempt: number) => {
		files.push(serialize(batch));
		attempts.push(attempt);
		return write.record(batch);
	});
	let calls = 0;
	deck.host.recovery = { ...device.service, begin() {
		const write = device.service.begin();
		const attempt = ++calls;
		return { record: batch => recorder(batch, write, attempt) };
	} };
	const read = (): SlideEdit[] => files.map(s => deserialize(s));
	const cold = async (bytes = device.image()) => {
		expect(calls).toBe(1);
		expect(attempts).toEqual(files.map(() => 1));
		return coldDevice(bytes, read());
	};
	return { recorder, read, image: device.image, cold };
}

function assertEditOrder(state: import("./SlidesRecovery").SlideInkState, flat: InkStroke[]) {
	expect.soft(state.order).toEqual(flat.map(s => s.id));
	expect.soft(state.ink.flatMap(([, list]) => list).length).toBe(flat.length);
	for (const [, list] of state.ink) {
		const ids = new Set(list.map(s => s.id));
		expect.soft(state.order.filter(id => ids.has(id))).toEqual(list.map(s => s.id));
		expect.soft(flat.filter(s => ids.has(s.id))).toEqual(list);
	}
}

function expectHeldAddition(capture: ReturnType<typeof collectEdits>, saved: InkStroke[], local: InkStroke[]) {
	const events = capture.read();
	expect(events).toHaveLength(1);
	const event = events[0]!;
	expect(event.operation).toBe("draw");
	expect(event.origin).toBe(COPY);
	expect(event.sourceId).toBe(SHARED);
	expect(event.selected).toBe(true);
	expect(event.visual).toBe(0);
	expect(event.before.loaded).toBe(true);
	expect(event.before.sections).toEqual(sectionHashes(DECK_SOURCE));
	expect(event.before.size).toEqual({ width: 960, height: 700 });
	expect(event.before.retained).toEqual([]);
	expect(event.before.visualSlots).toEqual([]);
	expect(event.before.order).toEqual(saved.map(s => s.id));
	expect(event.before.ink).toEqual([[0, saved]]);
	expect(event.after).toEqual({ ...event.before, ink: [[0, [...saved, ...local]]], order: [...saved, ...local].map(s => s.id) });
}

describe("copy edit custody before delivery", () => {
	it("an aborted first edit is never the current one after a cold read, and the edit after it is kept", async () => {
		const state = { sections: ["a"], visualSlots: [], retained: [], size: null, loaded: false, ink: [], order: [] };
		const edit = (visual: number): SlideEdit => ({ origin: COPY, sourceId: SHARED, selected: true, operation: "clear-all", visual, before: state, after: state });
		const device = isolatedDevice(undefined, true);
		const writer = device.service.begin();
		expect(await Promise.all([writer.record(edit(0)), writer.record(edit(1))])).toEqual([false, false]);
		const branches = await isolatedDevice(device.image()).service.discover();
		expect(branches.map(b => [b.current, b.records.map(r => [r.generation, r.parent, r.edit])])).toEqual([[null, [[2, null, edit(1)]]]]);
	});
	async function pendingDeck(route: "direct" | "startup", baseline: boolean, device = isolatedDevice()) {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const source = slidesSidecarId(SHARED);
		const original = baseline ? v.seedSlides(SHARED, "prior") : undefined;
		giveInlineInk(v, SHARED);
		if (route === "direct") v.plugin.pageIds.register(ORIG, SHARED);
		else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
		const { deck, show } = await v.present(COPY);
		const capture = collectEdits(deck, device);
		const gateRead = gate(), file = v.file(COPY);
		let reading = false;
		v.proof.onRead = async (f, b, c) => {
			if (f === file && !c && v.changes.length) { reading = true; await gateRead.promise; }
			return b;
		};
		const run = vi.spyOn(v.plugin, "resolveDuplicate");
		if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		else v.plugin.buildPageIdIndex();
		await drainMicrotasks();
		expect(reading).toBe(true);
		const sid = slidesSidecarId(v.idOf(COPY)!), path = sidecarPath(sid);
		const release = async () => { gateRead.release(); await run.mock.results[0]!.value; await drainMicrotasks(); };
		const finish = async () => {
			await release();
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source))).toBe(original);
		};
		return { v, deck, show, capture, release, finish, path, sid };
	}
	for (const route of ["direct", "startup"] as const) {
		it(route + " rejects a source selected after shutdown and preserves the unbound edit", async () => {
			const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
			v.seedSlides(SHARED, "saved-before-selection");
			if (route === "direct") {
				giveInlineInk(v, SHARED);
				v.plugin.pageIds.register(ORIG, SHARED);
			} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
			const read = gate(), proof = gate();
			let parked = false, checking = false;
			v.proof.onRead = async (file, text, cached) => {
				if (!parked && file === v.file(COPY) && cached) {
					parked = true;
					await read.promise;
				} else if (!cached && file === v.file(COPY) && v.changes.length) {
					checking = true;
					await proof.promise;
				}
				return text;
			};
			const { deck, show } = await v.present(COPY);
			expect(parked).toBe(true);
			expect(deck.basePage).toBeNull();
			const capture = collectEdits(deck);
			const scheduled = vi.spyOn(v.store, "schedule"), immediate = vi.spyOn(v.store, "saveNow");
			const repair = vi.spyOn(v.plugin, "resolveDuplicate");
			if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
			else v.plugin.buildPageIdIndex();
			try {
				await drainMicrotasks();
				expect(checking).toBe(true);
				show.draw(338, 340);
				const raw = structuredClone(deckModel(deck));
				expect(raw).toHaveLength(1);
				const before = [...v.adapter.files];
				setSlidesInk(false);
				const done = v.plugin.finishPersistence();
				await vi.advanceTimersByTimeAsync(2900);
				await done;
				proof.release();
				await repair.mock.results[0]!.value;
				read.release();
				await vi.advanceTimersByTimeAsync(4000);
				await v.store.flush();
				const [spare] = await inOneShownFile(v, raw);
				expect.soft([sidecarPath(slidesSidecarId(SHARED)), sidecarPath(slidesSidecarId(v.idOf(COPY)!))]).not.toContain(spare);
				expect.soft([...scheduled.mock.calls, ...immediate.mock.calls].map(([id]) => sidecarPath(id))).toEqual([spare]);
				onlyHolderWritten(v.adapter, before, spare!);
				expect.soft(capture.read()).toHaveLength(1);
				expect.soft(capture.read()[0]?.after.ink).toEqual([[0, raw]]);
				expect.soft(capture.read()[0]?.after.loaded).toBe(false);
				expect(capture.read()[0]).toMatchObject({ selected: false, origin: "", sourceId: "" });
			} finally { proof.release(); read.release(); await v.closeAndFlush(); }
		});
		it.each(["toolbar", "close"] as const)(route + " captures the held pen before %s", async end => {
			const { v, deck, show, capture, finish } = await pendingDeck(route, true);
			try {
				const node = (show.doc.container!.querySelector as (selector: string) => FakeEl | null)(".reveal")!;
				for (let i = 0; i < 12; i++) node.dispatch({ type: i ? "pointermove" : "pointerdown",
					pointerId: 7, pointerType: "pen", isPrimary: true, buttons: 1, button: 0, clientX: 314 - i * 4,
					clientY: 310 - i * 3, pressure: 0.45, timeStamp: 100 + i * 16, preventDefault() {}, stopPropagation() {} });
				expect(capture.read()).toHaveLength(0);
				if (end === "toolbar") expect(deck.run("clear-all")).toBe(true);
				else setSlidesInk(false);
				const events = capture.read();
				expect(events.map(e => e.operation)).toEqual(end === "toolbar" ? ["draw", "clear-all"] : ["draw"]);
				expect(events[0]!.after.ink[0]![1]).toHaveLength(2);
				if (end === "toolbar") {
					expect(events[1]!.before).toEqual(events[0]!.after);
					expect(events[1]!.after.ink).toEqual([]);
				}
				v.occupants.delete(COPY);
			} finally { await finish(); }
		});
		it(route + " records every accepted edit beyond the Undo limit", async () => {
			const { v, show, deck, capture, finish } = await pendingDeck(route, true);
			try {
				for (let i = 0; i < 101; i++) show.draw(310 + i, 330);
				const edits = capture.read();
				expect(edits).toHaveLength(101);
				expect(edits.at(-1)!.after.ink).toEqual([[0, deckModel(deck)]]);
				for (const [i, event] of edits.entries()) {
					expect(event.after.order).toHaveLength(i + 2);
					if (i) expect(event.before.order).toEqual(edits[i - 1]!.after.order);
				}
				v.occupants.delete(COPY);
			} finally { await finish(); }
		});
		it(route + " live settle timeout keeps a verified delivery eligible", async () => {
			const { v, deck, show, capture, release, finish, path } = await pendingDeck(route, true);
			try {
				show.draw(330, 330);
				const local = deckModel(deck).at(-1)!;
				const timeout = settleSlidesInk(20);
				await vi.advanceTimersByTimeAsync(25);
				expect(await timeout).toBe(false);
				await release();
				await v.closeAndFlush();
				const page = JSON.parse(v.adapter.files.get(path)!);
				expect(page.strokes.map((s: InkStroke) => s.id)).toEqual(["prior", local.id]);
				expect(await inOneShownFile(v, [local])).toEqual([path]);
				expect((await capture.cold())[0]!.edit.after.ink[0]![1].at(-1)).toEqual(local);
			} finally { await finish(); }
		});
		it(route + " refuses to count an interrupted transaction as success", async () => {
			const { v, deck, show, capture, release, finish } = await pendingDeck(route, true);
			const pending = gate();
			try {
				capture.recorder.mockImplementationOnce(() => pending.promise.then(() => false));
				show.draw(310, 310);
				v.occupants.delete(COPY);
				await release();
				setSlidesInk(false);
				await drainMicrotasks();
				expect(deck.teardownDrain).toBeNull();
				const closing = settleSlidesInk(100);
				pending.release();
				expect(await closing).toBe(false);
				expect(deck.snapshot()).toBeNull();
			} finally { pending.release(); await finish(); }
		});
		it.each(["replaced","peer erased","next edit"] as const)(route + " never repeats a submitted repair at close (%s)", async arm => {
			const { v, deck, show, capture, release, finish, path, sid } = await pendingDeck(route, true);
			const base = v.adapter.files.get(path)!;
			if (arm === "peer erased") {
				const peer = parsePage(base, sid).data;
				peer.strokes.push(stroke("peer", 50, 60, 1));
				v.adapter.externalWrite(path, serializePage(peer));
			}
			const first = v.adapter.files.get(path)!;
			const schedule = vi.spyOn(v.store, "schedule"), save = vi.spyOn(v.store, "saveNow");
			try {
				show.draw(320, 350);
				const local = structuredClone(deckModel(deck).at(-1)!);
				await release();
				await v.store.flushPage(sid);
				const delivered = parsePage(first, sid).data;
				expect.soft(v.adapter.files.get(path)).toBe(serializePage({ ...delivered, strokes: [...delivered.strokes, asSaved(local)] }));
				const accepted = capture.read()[0]!;
				if (arm === "peer erased") {
					const now = parsePage(v.adapter.files.get(path)!, sid).data;
					v.adapter.externalWrite(path, serializePage({ ...now, strokes: now.strokes.filter(s => s.id !== "peer") }));
					await reloadSlidesExternal(sid);
					await drainMicrotasks();
				}
				if (arm === "replaced") {
					const old = v.file(COPY);
					v.occupants.delete(COPY);
					expect(v.file(COPY)).not.toBe(old);
				}
				const scheduled = schedule.mock.calls.length, immediate = save.mock.calls.length;
				if (arm !== "peer erased") show.draw(270, 390);
				const latest = structuredClone(deckModel(deck).at(-1)!);
				await v.closeAndFlush();
				expect(capture.read()).toEqual([accepted]);
				const disk = parsePage(v.adapter.files.get(path)!, sid).data.strokes;
				const records = await capture.cold();
				expect(records[0]!.edit.after.ink[0]![1].at(-1)).toEqual(local);
				expect([...schedule.mock.calls.slice(scheduled), ...save.mock.calls.slice(immediate)].filter(([id]) => id !== sid)).toEqual([]);
				if (arm === "peer erased") {
					expect(disk.map(s => s.id)).toEqual(["prior", local.id]);
					inCopyFileAndForkPair(v, [local], sid);
				} else {
					expect(latest.id).not.toBe(local.id);
					expect(disk.map(s => s.id)).toEqual(["prior", local.id, latest.id]);
					expect(await inOneShownFile(v, [local, latest])).toEqual([path, path]);
				}
			} finally { await finish(); }
		});
		it.each(["valid", "replaced", "erased", "nested"] as const)(route + " independently checks both sides of adoption (%s)", async arm => {
			const { v, deck, show, capture, release, finish, sid, path } = await pendingDeck(route, true);
			const prior = structuredClone(deckModel(deck));
			const expected: InkStroke[][] = [prior];
			const add = (x: number) => {
				show.draw(x, 315);
				const latest = structuredClone(deckModel(deck).at(-1)!);
				expected.push([...expected.at(-1)!, latest]);
			};
			try {
				add(315);
				const original = capture.read()[0];
				if (arm === "nested") {
					const paint = deck.repaint.bind(deck);
					let done = false;
					vi.spyOn(deck, "repaint").mockImplementation(() => {
						paint();
						if (done || deck.basePage?.pageId !== sid) return;
						done = true;
						add(395);
					});
				}
				await release();
				if (arm !== "nested") add(395);
				expect(expected).toHaveLength(3);
				if (arm === "valid") {
					expect(deck.run("undo")).toBe(true);
					expect(deck.run("redo")).toBe(true);
					expected.push(expected[1]!, expected[2]!);
				} else if (arm === "replaced") {
					v.occupants.delete(COPY);
					add(355);
				} else if (arm === "erased") {
					await v.store.flushPage(sid);
					const page = parsePage(v.adapter.files.get(path)!, sid).data;
					v.adapter.externalWrite(path, serializePage({ ...page, strokes: page.strokes.filter(s => s.id !== expected[1]![1]!.id) }));
					await reloadSlidesExternal(sid);
					await drainMicrotasks();
				}
				await v.closeAndFlush();
				const events = capture.read();
				await capture.cold();
				expect(events[0]).toEqual(original);
				expect(events).toHaveLength(arm === "nested" ? 2 : 1);
				for (const [i, event] of events.entries()) {
					assertEditOrder(event.before, expected[i]!);
					assertEditOrder(event.after, expected[i + 1]!);
				}
				const erased = arm === "erased" ? expected[1]![1]!.id : null;
				const shown = expected.at(-1)!.filter(s => s.id !== erased);
				expect(parsePage(v.adapter.files.get(path)!, sid).data.strokes.map(s => s.id)).toEqual(shown.map(s => s.id));
				const drawn = shown.filter(s => !prior.some(p => p.id === s.id));
				if (arm === "erased") inCopyFileAndForkPair(v, drawn, sid);
				else expect(await inOneShownFile(v, drawn)).toEqual(drawn.map(() => path));
			} finally { await finish(); }
		});
		it.each(["absent", "empty wrong size"] as const)(route + " preserves a real missing baseline (%s)", async kind => {
			const { v, deck, show, capture, release, finish, path, sid } = await pendingDeck(route, false);
			try {
				expect(deck.basePage).toBeNull();
				show.draw(320, 336);
				const ink = structuredClone(deckModel(deck)), undo = deck.history.undoLabel;
				expect(ink).toHaveLength(1);
				expect(undo).toBeTruthy();
				expect(v.adapter.files.has(path)).toBe(false);
				if (kind !== "absent") v.adapter.externalWrite(path, serializePage({ ...emptyPage(sid), surface: "slides",
					coordSpace: "slide-logical", deck: { width: 1280, height: 720 }, slides: [], strokes: [] }));
				const initial = [...v.adapter.files];
				const save = vi.spyOn(v.store, "saveNow"), schedule = vi.spyOn(v.store, "schedule");
				await release();
				expect.soft(deck.deckSize).toEqual({ width: 960, height: 700 });
				expect.soft(deck.history.undoLabel).toBe(undo);
				expect.soft(deckModel(deck)).toEqual(ink);
				expect.soft([...deck.visualSlots]).toEqual([]);
				expect.soft([...deck.retainedSlides]).toEqual([]);
				await v.closeAndFlush();
				expect.soft([...save.mock.calls, ...schedule.mock.calls].filter(([id]) => id === sid)).toEqual([]);
				const [spare] = await inOneShownFile(v, ink);
				expect.soft([sidecarPath(slidesSidecarId(SHARED)), path]).not.toContain(spare);
				expect.soft(parsePage(v.adapter.files.get(spare!)!, "spare").data.deck).toEqual({ width: 960, height: 700 });
				onlyHolderWritten(v.adapter, initial, spare!);
				const [entry] = await capture.cold();
				expect(entry!.edit.after).toMatchObject({ size: { width: 960, height: 700 }, loaded: false,
					ink: [[0, ink]], visualSlots: [], retained: [], sections: sectionHashes(DECK_SOURCE) });
			} finally { await finish(); }
		});
		it.each(["missing", "corrupt", "reordered", "only ID"] as const)(route + " refuses an incomplete committed record (%s)", async fault => {
			const { v, deck, show, capture, finish } = await pendingDeck(route, true);
			try {
				show.draw(310, 320);
				v.occupants.delete(COPY);
				await finish();
				expect(deck.disposed).toBe(true);
				const bytes = capture.image();
				const [entry] = await capture.cold(bytes);
				const disk: DeviceImage = deserialize(bytes);
				const rows = [...disk.databases.values()][0]!.get("edits")!;
				const [key, value] = [...rows][0]!;
				const record = value as SlideRecord;
				expect(record).toStrictEqual(entry);
				const stroke = record.edit.after.ink[0]![1].at(-1)!;
				expect(stroke.points.length).toBeGreaterThan(2);
				if (fault === "missing") rows.delete(key);
				if (fault === "corrupt") stroke.points[0]!.pressure += 0.012;
				if (fault === "reordered") stroke.points.reverse();
				if (fault === "only ID") record.edit.after.ink[0]![1][1] = { id: stroke.id } as InkStroke;
				const result = await isolatedDevice(serialize(disk)).service.discover();
				expect(result).toHaveLength(1);
				expect(result[0]!.current).toBeNull();
				expect(result[0]!.records).toEqual([]);
			} finally { await finish(); }
		});
		it.each(["later copy", "first matches"] as const)(route + " checks deferred candidate selection (%s)", async kind => {
			const other = "Other.md", distinct = "unrelated-deck";
			const v = vault({ [ORIG]: SHARED, [COPY]: SHARED, [other]: distinct }, { cacheLags: true });
			if (kind === "later copy") v.texts.set(other, "# Not this deck");
			v.seedSlides(SHARED, "saved");
			v.seedSlides(distinct, "independent");
			if (route === "direct") {
				giveInlineInk(v, SHARED);
				v.plugin.pageIds.register(ORIG, SHARED);
			} else v.plugin.settings.pageOwners = { [SHARED]: ORIG };
			Object.assign(v.plugin, { slidesMenuFile: { path: other, at: Date.now() } });
			const wait = gate();
			let blocked = false;
			v.proof.onRead = async (file, text, cached) => {
				if (!blocked && cached && file === v.file(other)) { blocked = true; await wait.promise; }
				return text;
			};
			const { deck, show } = await v.present(COPY);
			expect(blocked).toBe(true);
			const capture = collectEdits(deck);
			const started = vi.spyOn(v.plugin, "resolveDuplicate");
			if (route === "direct") void v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
			else v.plugin.buildPageIdIndex();
			try {
				await drainMicrotasks();
				expect(started).toHaveBeenCalled();
				await started.mock.results[0]!.value;
				const pending = [...v.adapter.files];
				const immediate = vi.spyOn(v.store, "saveNow"), scheduled = vi.spyOn(v.store, "schedule");
				show.draw(360, 330);
				const raw = structuredClone(deckModel(deck));
				expect(raw).toHaveLength(1);
				setSlidesInk(false);
				const closing = v.plugin.finishPersistence();
				await vi.advanceTimersByTimeAsync(2900);
				await closing;
				const atClose = capture.image();
				wait.release();
				await vi.advanceTimersByTimeAsync(3000);
				await v.store.flush();
				const requests = [...scheduled.mock.calls, ...immediate.mock.calls];
				if (kind === "later copy") {
					const [spare] = await inOneShownFile(v, raw);
					expect.soft([SHARED, distinct, v.idOf(COPY)!].map(id => sidecarPath(slidesSidecarId(id)))).not.toContain(spare);
					expect.soft(requests.map(([id]) => sidecarPath(id))).toEqual([spare]);
					onlyHolderWritten(v.adapter, pending, spare!);
					expect.soft(capture.read()).toHaveLength(1);
					const records = await capture.cold(atClose);
					expect(records[0]!.edit).toMatchObject({ selected: false, sourceId: "", origin: "", after: { ink: [[0, raw]] } });
					await capture.cold();
				} else {
					const sid = slidesSidecarId(distinct);
					expect(requests.map(([id]) => id)).toEqual([sid]);
					expect(parsePage(v.adapter.files.get(sidecarPath(sid))!, sid).data.strokes.map(s => s.id)).toContain(raw[0]!.id);
				}
			} finally { wait.release(); await v.closeAndFlush(); }
		});
		for (const end of ["quit", "unload"] as const) it.each(["queued", "carrier", "scratch", "rename", "physical", "settled", "changed owner", "erased"] as const)(
			route + " blocks repair handoff at " + end + " (%s)", async arm => {
				const { v, deck, show, capture, release, finish, path, sid } = await pendingDeck(route, true);
				const base = v.adapter.files.get(path)!;
				if (arm === "erased") {
					const page = parsePage(base, sid).data;
					page.strokes.push(stroke("peer", 200, 130, 1));
					v.adapter.externalWrite(path, serializePage(page));
				}
				const before = [...v.adapter.files], file = v.file(COPY);
				const write = vi.spyOn(v.adapter, "write"), move = vi.spyOn(v.adapter, "rename"), remove = vi.spyOn(v.adapter, "remove");
				const schedule = vi.spyOn(v.store, "schedule"), now = vi.spyOn(v.store, "saveNow");
				try {
					show.draw(335, 335);
					const first = structuredClone(deckModel(deck).at(-1)!);
					await release();
					expect(deck.pageId).toBe(v.idOf(COPY));
					expect(deck.snapshot()!.strokes.at(-1)).toEqual(first);
					if (arm === "changed owner") {
						v.occupants.delete(COPY);
						expect(v.file(COPY)).not.toBe(file);
					}
					show.draw(410, 316);
					const second = structuredClone(deckModel(deck).at(-1)!);
					expect(second.id).not.toBe(first.id);
					if (arm === "carrier") v.store.flushDispatch();
					if (arm !== "queued") await v.store.flushPage(sid);
					if (arm === "erased") {
						const current = parsePage(v.adapter.files.get(path)!, sid).data;
						expect(current.strokes.map(s => s.id)).toContain("peer");
						v.adapter.externalWrite(path, serializePage({ ...current, strokes: current.strokes.filter(s => s.id !== "peer") }));
						await reloadSlidesExternal(sid);
						await drainMicrotasks();
					}
					const tasks: (() => Promise<void>)[] = [];
					if (end === "quit") v.plugin.flushOnQuit({ add: f => tasks.push(f) });
					setSlidesInk(false);
					let returned = false;
					const done = (end === "quit" ? Promise.all(tasks.map(f => f())) : v.plugin.finishPersistence()).then(() => { returned = true; });
					await vi.advanceTimersByTimeAsync(2900);
					expect(returned).toBe(true);
					await done;
					const records = await capture.cold();
					expect(records).toHaveLength(1);
					expect(records[0]!.edit.after.ink[0]![1].at(-1)).toEqual(first);
					await vi.advanceTimersByTimeAsync(4000);
					await v.store.flush();
					expect([...schedule.mock.calls, ...now.mock.calls].filter(([id]) => id !== sid)).toEqual([]);
					expect(v.store.latestUnlanded(sid)).toBeNull();
					expect(v.store.hasQueuedWrite(sid)).toBe(false);
					const saved = [...parsePage(base, sid).data.strokes.map(s => s.id), first.id, second.id];
					expect(parsePage(v.adapter.files.get(path)!, sid).data.strokes.map(s => s.id)).toEqual(saved);
					const fork = listForks().find((f) => f.pageId === sid);
					if (arm === "erased") inCopyFileAndForkPair(v, [first, second], sid);
					else expect(await inOneShownFile(v, [first, second])).toEqual([path, path]);
					onlyHolderWritten(v.adapter, before, path, ...(arm === "erased" && fork ? [fork.outgoingPath, fork.incomingPath] : []));
					const closed = [...v.adapter.files];
					await vi.advanceTimersByTimeAsync(4000);
					expect([...v.adapter.files]).toEqual(closed);
					expect([...write.mock.calls, ...move.mock.calls, ...remove.mock.calls].every(([p]) => String(p).includes(sid))).toBe(true);
					if (arm === "queued") {
						const opened = await v.present(COPY);
						expect(deckModel(opened.deck).map(s => s.id)).toEqual(saved);
						opened.show.draw(280, 290);
						const third = deckModel(opened.deck).at(-1)!;
						await v.closeAndFlush();
						expect(schedule.mock.calls.some(([id]) => id === sid)).toBe(true);
						expect(now.mock.calls.some(([id]) => id === sid)).toBe(true);
						expect(parsePage(v.adapter.files.get(path)!, sid).data.strokes.map(s => s.id)).toEqual([...saved, third.id]);
						await capture.cold();
					}
				} finally { await finish(); }
			});
		it(route + " starts two independent roots on one device", async () => {
			const device = isolatedDevice();
			const expected: SlideEdit[][] = [];
			for (const x of [305, 356]) {
				const { show, capture, release, finish } = await pendingDeck(route, true, device);
				try {
					show.draw(x, 330);
					await release();
					show.draw(x + 20, 280);
					expected.push(capture.read());
				} finally { await finish(); }
			}
			const branches = await isolatedDevice(device.image()).service.discover();
			expect(branches).toHaveLength(2);
			for (const edits of expected) {
				const branch = branches.find(b => b.records[0]!.edit.after.order.at(-1) === edits[0]!.after.order.at(-1))!;
				expect(branch.records.map(r => r.edit)).toStrictEqual(edits);
				expect(branch.records.map(r => r.parent)).toEqual([null]);
				expect(branch.current!.generation).toBe(1);
			}
		});
		it(route + " holds an addition without a baseline when retained ink arrives", async () => {
			const { v, deck, show, capture, release, finish, path, sid } = await pendingDeck(route, false);
			const save = vi.spyOn(v.store, "saveNow"), schedule = vi.spyOn(v.store, "schedule");
			try {
				expect(deck.basePage).toBeNull();
				show.draw(300, 300);
				const mark = structuredClone(deckModel(deck));
				expect(mark).toHaveLength(1);
				const originalUndo = deck.history.undoLabel;
				expect(originalUndo).toBeTruthy();
				const slides = sectionHashes(DECK_SOURCE).map((hash, index) => ({ hash, index }));
				slides.push({ index: 3, hash: slides[0]!.hash });
				slides[0]!.hash = "740b00fa";
				const incoming = serializePage({ ...emptyPage(sid), surface: "slides", coordSpace: "slide-logical",
					deck: { width: 960, height: 700 }, slides, strokes: [stroke("retained", 100, 140, 1), stroke("peer", 300, 310, 4)] });
				v.adapter.externalWrite(path, incoming);
				const initial = [...v.adapter.files];
				await release();
				expect.soft(deck.history.undoLabel).toBe(originalUndo);
				expect.soft(deckModel(deck)).toEqual(mark);
				expect.soft(deck.snapshot()).toBeNull();
				await v.closeAndFlush();
				expect.soft([...save.mock.calls, ...schedule.mock.calls].filter(([id]) => id === sid)).toEqual([]);
				const [spare] = await inOneShownFile(v, mark);
				expect.soft([sidecarPath(slidesSidecarId(SHARED)), path]).not.toContain(spare);
				expect.soft(v.adapter.files.get(path)).toBe(incoming);
				onlyHolderWritten(v.adapter, initial, spare!);
				expect(capture.read()).toHaveLength(1);
				expect(capture.read()[0]!.after.loaded).toBe(false);
				expect(capture.read()[0]!.after.ink).toEqual([[0, mark]]);
			} finally { await finish(); }
		});
		it(route + " freezes before repaint and nested listeners, including history and empty state", async () => {
			const { v, deck, show, capture, release, finish } = await pendingDeck(route, true);
			try {
				const paint = deck.repaint.bind(deck);
				let independent: InkStroke[] = [];
				vi.spyOn(deck, "repaint").mockImplementation(() => {
					if (!independent.length && deckModel(deck).length === 2) {
						independent = structuredClone(deckModel(deck));
						expect.soft(capture.read()[0]?.after.ink).toEqual([[0, independent]]);
					}
					paint();
				});
				show.draw(340, 355);
				expect(deck.run("undo")).toBe(true);
				expect(deck.run("redo")).toBe(true);
				expect(deck.run("clear-all")).toBe(true);
				const all = capture.read();
				expect(all.map(r => r.operation)).toEqual(["draw", "undo", "redo", "clear-all"]);
				expect(all[0]!.after.ink).toEqual([[0, independent]]);
				expect(all[2]!.after.ink).toEqual(all[0]!.after.ink);
				expect(all[3]!.after.ink).toEqual([]);
				for (let i = 1; i < all.length; i++) expect(all[i]!.before).toEqual(all[i - 1]!.after);
				v.occupants.delete(COPY);
				await release();
			} finally { await finish(); }
		});
		for (const end of ["quit", "unload"] as const) it(route + " " + end + " observes only the detached transaction", async () => {
			const { v, deck, show, capture, release, finish } = await pendingDeck(route, true);
			const pending = gate();
			try {
				capture.recorder.mockImplementationOnce(() => pending.promise.then(() => true));
				show.draw(310, 310);
				v.occupants.delete(COPY);
				await release();
				setSlidesInk(false);
				await drainMicrotasks();
				expect(deck.disposed).toBe(true);
				expect(deck.teardownDrain).toBeNull();
				expect(v.store.hasAnyQueuedWrite()).toBe(false);
				const tasks: (() => Promise<void>)[] = [];
				if (end === "quit") v.plugin.flushOnQuit({ add: fn => tasks.push(fn) });
				let finished = false;
				const closing = (end === "quit" ? Promise.all(tasks.map(fn => fn())) : v.plugin.finishPersistence()).then(() => { finished = true; });
				await vi.advanceTimersByTimeAsync(100);
				expect(finished).toBe(false);
				pending.release();
				await closing;
				expect(finished).toBe(true);
				expect(capture.recorder).toHaveBeenCalledTimes(1);
			} finally { pending.release(); await finish(); }
		});
	}
});

describe("ordinary publication observers", () => {
	it.each(["carrier", "scratch", "rename", "physical", "settled"] as const)("observes a real ordinary %s", async arm => {
		const v = vault({ [ORIG]: SHARED });
		const initial = v.seedSlides(SHARED, "prior");
		const { show, deck } = await v.present(ORIG);
		const sid = slidesSidecarId(SHARED), path = sidecarPath(sid);
		const originalWrite = v.adapter.write.bind(v.adapter), originalMove = v.adapter.rename.bind(v.adapter);
		const pause = gate();
		const events: string[] = [];
		const write = vi.spyOn(v.adapter, "write").mockImplementation(async (target, bytes) => {
			events.push("write");
			if (arm === "scratch" && target !== path) await pause.promise;
			return originalWrite(target, bytes);
		});
		vi.spyOn(v.adapter, "rename").mockImplementation(async (a, b) => {
			if (b === path) {
				events.push("rename");
				if (arm === "rename") await pause.promise;
			}
			await originalMove(a, b);
			if (b === path) {
				events.push("physical");
				if (arm === "physical") await pause.promise;
				events.push("settled");
			}
		});
		try {
			show.draw(310, 335);
			const local = deckModel(deck).at(-1)!;
			expect(v.store.hasQueuedWrite(sid)).toBe(true);
			expect(v.store.latestUnlanded(sid)?.strokes.at(-1)?.id).toBe(local.id);
			expect((await v.store.load(sid))!.data.strokes.at(-1)?.id).toBe(local.id);
			if (arm === "carrier") {
				v.store.flushDispatch();
				expect(write.mock.calls.some(([p, text]) => p === v.store.carrierFor(path) && text.includes(local.id))).toBe(true);
			}
			const drain = v.store.flushPage(sid);
			await drainMicrotasks();
			expect(write.mock.calls.some(([p,b]) => p !== path && b.includes(local.id))).toBe(true);
			if (arm === "rename" || arm === "scratch") expect(events).not.toContain("physical");
			if (arm === "rename") expect(events).toContain("rename");
			if (arm === "physical") {
				expect(events).toContain("physical");
				expect(events).not.toContain("settled");
				expect(v.adapter.files.get(path)).not.toBe(initial);
			}
			pause.release();
			await drain;
			await v.closeAndFlush();
			expect(events).toContain("settled");
			expect(parsePage(v.adapter.files.get(path)!, sid).data.strokes.map(s => s.id)).toEqual(["prior", local.id]);
		} finally { pause.release(); await v.closeAndFlush(); }
	});
});

describe("a stroke drawn on a copy's deck around its repair is in one saved file after the close", () => {
	function copyRig() {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const source = slidesSidecarId(SHARED), original = v.seedSlides(SHARED, "orig-saved");
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		return { v, source, original, handle: v.file(COPY)! };
	}

	it("a stroke drawn while the copy's deck loads is kept when the repair ends unverified", async () => {
		const { v, source, original, handle } = copyRig();
		const load = gate(), check = gate();
		let deckRead = false, checking = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== handle) return bytes;
			if (cached && !deckRead) {
				deckRead = true;
				await load.promise;
				return bytes;
			}
			if (!cached && v.changes.some((w) => w.file === f)) {
				checking = true;
				await check.promise;
				throw new Error("EBUSY");
			}
			return bytes;
		};
		try {
			const { deck, show } = await v.present(COPY);
			collectEdits(deck);
			expect(deckRead, "precondition: the deck is still reading its note").toBe(true);
			expect(deckModel(deck)).toEqual([]);
			show.draw(300, 300);
			const local = structuredClone(deckModel(deck));
			expect(local).toHaveLength(1);
			const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
			expect(checking, "precondition: the repair is checking the written note").toBe(true);
			load.release();
			await drainMicrotasks();
			expect(deckModel(deck).map((s) => s.id).sort()).toEqual(["orig-saved", local[0]!.id].sort());
			expect(deck.snapshot(), "precondition: the repair holds the deck's writes").toBeNull();
			check.release();
			await settled;
			await drainMicrotasks();
			expect(inlineInk.isDuplicateLocked(COPY), "precondition: the repair ended unverified").toBe(true);
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
			const [held] = await inOneShownFile(v, local);
			expect(held).not.toBe(sidecarPath(slidesSidecarId(v.idOf(COPY)!)));
		} finally {
			load.release();
			check.release();
		}
	});

	it("with no usable device store, a stroke drawn during the repair is kept when it ends unverified", async () => {
		const { v, source, original, handle } = copyRig();
		const check = gate();
		let checking = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== handle || cached || !v.changes.some((w) => w.file === f)) return bytes;
			checking = true;
			await check.promise;
			throw new Error("EBUSY");
		};
		try {
			const { deck, show } = await v.present(COPY);
			expect(deck.host.recovery ?? null, "precondition: this device has no usable store").toBeNull();
			expect(deckModel(deck).map((s) => s.id)).toEqual(["orig-saved"]);
			const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
			expect(checking, "precondition: the repair is checking the written note").toBe(true);
			expect(deck.snapshot(), "precondition: the repair holds the deck's writes").toBeNull();
			show.draw(300, 300);
			const local = structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved"));
			expect(local).toHaveLength(1);
			expect(slidesPersistence.hasPrivateSlides(deck), "precondition: the edit is kept off every file").toBe(true);
			check.release();
			await settled;
			await drainMicrotasks();
			expect(inlineInk.isDuplicateLocked(COPY), "precondition: the repair ended unverified").toBe(true);
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
			const [held] = await inOneShownFile(v, local);
			expect(held).not.toBe(sidecarPath(slidesSidecarId(v.idOf(COPY)!)));
		} finally {
			check.release();
		}
	});

	it("a stroke drawn during the repair, then a verified follow, is saved in the copy's own Slides file", async () => {
		const { v, source, original, handle } = copyRig();
		const check = gate();
		let checking = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== handle || cached || !v.changes.some((w) => w.file === f)) return bytes;
			checking = true;
			await check.promise;
			return bytes;
		};
		try {
			const { deck, show } = await v.present(COPY);
			collectEdits(deck);
			const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
			expect(checking, "precondition: the repair is checking the written note").toBe(true);
			expect(deck.snapshot(), "precondition: the repair holds the deck's writes").toBeNull();
			show.draw(300, 300);
			const during = structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved"));
			expect(during).toHaveLength(1);
			expect(slidesPersistence.hasPrivateSlides(deck), "precondition: the edit is held during the repair").toBe(true);
			check.release();
			await settled;
			await drainMicrotasks();
			const fresh = v.idOf(COPY)!;
			expect(fresh).not.toBe(SHARED);
			expect(v.plugin.pageIds.owner(fresh), "precondition: the repair was verified").toBe(COPY);
			expect(inlineInk.isDuplicateLocked(COPY)).toBe(false);
			await vi.advanceTimersByTimeAsync(100);
			await drainMicrotasks();
			show.draw(420, 330);
			const after = structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved" && s.id !== during[0]!.id));
			expect(after).toHaveLength(1);
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
			const held = await inOneShownFile(v, [...during, ...after]);
			expect(held).toEqual([sidecarPath(slidesSidecarId(fresh)), sidecarPath(slidesSidecarId(fresh))]);
			expect(onDisk(v.adapter, slidesSidecarId(fresh))).toEqual(["orig-saved", during[0]!.id, after[0]!.id]);
		} finally {
			check.release();
		}
	});

	it("a deck opened on the copy before the rewrite lands follows the verified repair, and its stroke never reaches the original", async () => {
		const { v, source, original } = copyRig();
		const write = gate();
		let writing = false;
		v.proof.beforeWrite = async () => {
			writing = true;
			await write.promise;
		};
		try {
			const first = await v.present(COPY);
			const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
			expect(writing, "precondition: the rewrite has not landed").toBe(true);
			expect(first.deck.snapshot(), "precondition: the first deck is held by the repair").toBeNull();
			setSlidesInk(false);
			await drainMicrotasks();
			const second = await v.present(COPY);
			expect(second.deck).not.toBe(first.deck);
			expect(deckModel(second.deck).map((s) => s.id)).toEqual(["orig-saved"]);
			write.release();
			await settled;
			await drainMicrotasks();
			const fresh = v.idOf(COPY)!;
			expect(fresh).not.toBe(SHARED);
			expect(v.plugin.pageIds.owner(fresh), "precondition: the repair was verified").toBe(COPY);
			await vi.advanceTimersByTimeAsync(100);
			await drainMicrotasks();
			second.show.draw(300, 300);
			const local = structuredClone(deckModel(second.deck).filter((s) => s.id !== "orig-saved"));
			expect(local).toHaveLength(1);
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
			const held = await inOneShownFile(v, local);
			expect(held).toEqual([sidecarPath(slidesSidecarId(fresh))]);
			expect(onDisk(v.adapter, slidesSidecarId(fresh))).toEqual(["orig-saved", local[0]!.id]);
		} finally {
			write.release();
		}
	});

	async function strokeOnDeckOpenedDuringRepair(verified: boolean, end: "close" | "quit") {
		const { v, source, original, handle } = copyRig();
		const check = gate();
		let checking = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== handle || cached || !v.changes.some((w) => w.file === f)) return bytes;
			checking = true;
			await check.promise;
			if (!verified) throw new Error("EBUSY");
			return bytes;
		};
		try {
			const first = await v.present(COPY);
			const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
			expect(checking, "precondition: the repair is checking the written note").toBe(true);
			expect(first.deck.snapshot(), "precondition: the first deck is held by the repair").toBeNull();
			setSlidesInk(false);
			await drainMicrotasks();
			const second = await v.present(COPY);
			expect(second.deck).not.toBe(first.deck);
			expect(deckModel(second.deck).map((s) => s.id)).toEqual(["orig-saved"]);
			second.show.draw(300, 300);
			const local = structuredClone(deckModel(second.deck).filter((s) => s.id !== "orig-saved"));
			expect(local).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(2_000);
			await drainMicrotasks();
			expect(checking, "precondition: the check has not ended").toBe(true);
			check.release();
			await settled;
			await drainMicrotasks();
			if (verified) {
				const fresh = v.idOf(COPY)!;
				expect(fresh).not.toBe(SHARED);
				expect(v.plugin.pageIds.owner(fresh), "precondition: the repair was verified").toBe(COPY);
			} else expect(inlineInk.isDuplicateLocked(COPY), "precondition: the repair ended unverified").toBe(true);
			await vi.advanceTimersByTimeAsync(100);
			await drainMicrotasks();
			if (end === "quit") {
				const tasks: (() => Promise<void>)[] = [];
				v.plugin.flushOnQuit({ add: (task) => tasks.push(task) });
				const quitting = Promise.all(tasks.map((task) => task()));
				await vi.advanceTimersByTimeAsync(2900);
				await quitting;
				expect(second.deck.disposed, "precondition: the quit leaves the deck open").toBe(false);
			} else await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
			const [held] = await inOneShownFile(v, local);
			const own = sidecarPath(slidesSidecarId(v.idOf(COPY)!));
			if (verified) {
				expect(held).toBe(own);
				expect(onDisk(v.adapter, slidesSidecarId(v.idOf(COPY)!))).toEqual(["orig-saved", local[0]!.id]);
			} else expect(held).not.toBe(own);
		} finally {
			check.release();
		}
	}

	it("a stroke drawn on a deck opened during the repair, before it is verified, is saved once in the copy's own Slides file after the close", async () => {
		await strokeOnDeckOpenedDuringRepair(true, "close");
	});

	it("a stroke drawn on a deck opened during the repair is kept once in a spare when the repair ends unverified", async () => {
		await strokeOnDeckOpenedDuringRepair(false, "close");
	});

	it("a stroke drawn on a deck opened during the repair, before it is verified, is saved once in the copy's own Slides file at quit", async () => {
		await strokeOnDeckOpenedDuringRepair(true, "quit");
	});

	async function strokeOnFirstDeckOpenedDuringRepair(verified: boolean) {
		const { v, source, original, handle } = copyRig();
		const check = gate();
		let checking = false;
		v.proof.onRead = async (f, bytes) => {
			if (f !== handle || checking || !v.changes.some((w) => w.file === f)) return bytes;
			checking = true;
			await check.promise;
			if (!verified) throw new Error("EBUSY");
			return bytes;
		};
		try {
			const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
			expect(checking, "precondition: the repair is checking the written note").toBe(true);
			const { deck, show } = await v.present(COPY);
			expect(deckModel(deck).map((s) => s.id), "precondition: the deck reads the shared Slides file").toEqual(["orig-saved"]);
			show.draw(300, 300);
			const local = structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved"));
			expect(local).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(2_000);
			await drainMicrotasks();
			expect(checking, "precondition: the check has not ended").toBe(true);
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed while the repair ran").toBe(original);
			check.release();
			await settled;
			await drainMicrotasks();
			if (verified) {
				const fresh = v.idOf(COPY)!;
				expect(fresh).not.toBe(SHARED);
				expect(v.plugin.pageIds.owner(fresh), "precondition: the repair was verified").toBe(COPY);
			} else expect(inlineInk.isDuplicateLocked(COPY), "precondition: the repair ended unverified").toBe(true);
			await vi.advanceTimersByTimeAsync(100);
			await drainMicrotasks();
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
			const [held] = await inOneShownFile(v, local);
			const own = sidecarPath(slidesSidecarId(v.idOf(COPY)!));
			if (verified) {
				expect(held).toBe(own);
				expect(onDisk(v.adapter, slidesSidecarId(v.idOf(COPY)!))).toEqual(["orig-saved", local[0]!.id]);
			} else expect(held).not.toBe(own);
		} finally {
			check.release();
		}
	}

	it("a presentation first opened on the copy during the repair keeps its stroke out of the original, and saves it in the copy's own Slides file once verified", async () => {
		await strokeOnFirstDeckOpenedDuringRepair(true);
	});

	it("a presentation first opened on the copy during the repair keeps its stroke once, never in the original, when the repair ends unverified", async () => {
		await strokeOnFirstDeckOpenedDuringRepair(false);
	});

	it("a presentation first opened during the repair checks the written copy on disk before saving its stroke", async () => {
		const { v, source, original, handle } = copyRig();
		const write = gate();
		let writing = false;
		v.proof.beforeWrite = () => {
			writing = true;
			return write.promise;
		};
		const repair = v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		try {
			await drainMicrotasks();
			expect(writing, "precondition: the repair reached the rewrite without a presentation").toBe(true);
			const { deck, show } = await v.present(COPY);
			expect(deckModel(deck).map((s) => s.id)).toEqual(["orig-saved"]);
			show.draw(300, 300);
			const local = structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved"));
			expect(local).toHaveLength(1);

			const beforeWrite = v.reads.length;
			write.release();
			await repair;
			const check = v.reads.slice(beforeWrite).find((r) => r.file === handle);
			expect(check?.cached, "the copy must be verified from disk while presenting").toBe(false);
			const fresh = v.idOf(COPY)!;
			expect(fresh).not.toBe(SHARED);
			expect(v.plugin.pageIds.owner(fresh)).toBe(COPY);
			await v.closeAndFlush();
			expect(v.adapter.files.get(sidecarPath(source))).toBe(original);
			expect(await inOneShownFile(v, local)).toEqual([sidecarPath(slidesSidecarId(fresh))]);
			expect(onDisk(v.adapter, slidesSidecarId(fresh))).toEqual(["orig-saved", local[0]!.id]);
		} finally {
			write.release();
		}
	});

	it("control: a presentation opened on the copy after its repair ended saves its stroke straight into the copy's own Slides file", async () => {
		const { v, source, original } = copyRig();
		await v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		await vi.advanceTimersByTimeAsync(100);
		await drainMicrotasks();
		const fresh = v.idOf(COPY)!;
		expect(fresh).not.toBe(SHARED);
		expect(v.plugin.pageIds.owner(fresh), "precondition: the repair was verified").toBe(COPY);
		const { deck, show } = await v.present(COPY);
		expect(deck.snapshot(), "the deck is not held by the ended repair").not.toBeNull();
		show.draw(300, 300);
		const local = structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved"));
		expect(local).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(onDisk(v.adapter, slidesSidecarId(fresh)), "the stroke is saved without waiting for the close").toEqual(["orig-saved", local[0]!.id]);
		await v.closeAndFlush();
		expect(v.adapter.files.get(sidecarPath(source)), "the original's Slides file changed").toBe(original);
		expect(await inOneShownFile(v, local)).toEqual([sidecarPath(slidesSidecarId(fresh))]);
	});

	it("control: a presentation on a note that is no copy saves its stroke as before", async () => {
		const own = "own-deck-id";
		const v = vault({ [ORIG]: own }, { cacheLags: true });
		v.seedSlides(own, "own-saved");
		v.plugin.pageIds.register(ORIG, own);
		const { deck, show } = await v.present(ORIG);
		expect(deck.snapshot(), "the deck is not held").not.toBeNull();
		show.draw(300, 300);
		const local = structuredClone(deckModel(deck).filter((s) => s.id !== "own-saved"));
		expect(local).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
		expect(onDisk(v.adapter, slidesSidecarId(own)), "the stroke is saved without waiting for the close").toEqual(["own-saved", local[0]!.id]);
		await v.closeAndFlush();
		expect(onDisk(v.adapter, slidesSidecarId(own))).toEqual(["own-saved", local[0]!.id]);
	});
});

describe("ink on a copied note's presentation that no save may write is in a page of its own", () => {
	type Repair = "running" | "unverified";
	const REPAIRS: Repair[] = ["running", "unverified"];
	const newer = (bytes: string): string => serializePage(parsePage(bytes, slidesSidecarId(SHARED)).data, 3);
	const damaged = (): string => "{ this is not json";
	const flat = (deck: SlidesDeck): InkStroke[] => structuredClone(deckModel(deck).filter((s) => s.id !== "orig-saved"));
	const spares = (v: ReturnType<typeof vault>): string[] => {
		const own = [SHARED, v.idOf(COPY)!].flatMap((id) => [sidecarPath(id), sidecarPath(slidesSidecarId(id))]);
		return [...v.adapter.files.keys()].filter((p) => p.endsWith(".slides.json") && !own.includes(p));
	};

	async function copyInRepair(shared?: (bytes: string) => string, before?: (o: Awaited<ReturnType<ReturnType<typeof vault>["present"]>>, sharedReads: { fail: boolean }) => Promise<void>) {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const path = sidecarPath(slidesSidecarId(SHARED));
		let original = v.seedSlides(SHARED, "orig-saved");
		if (shared) v.adapter.externalWrite(path, original = shared(original));
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		const handle = v.file(COPY)!;
		const check = gate();
		let checking = false;
		let verifies = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== handle || cached || !v.changes.some((w) => w.file === f)) return bytes;
			checking = true;
			await check.promise;
			if (!verifies) throw new Error("EBUSY");
			return bytes;
		};
		const sharedReads = { fail: false };
		let waits = false;
		const read = v.adapter.read.bind(v.adapter);
		vi.spyOn(v.adapter, "read").mockImplementation(async (p) => {
			if (p === path && waits) {
				waits = false;
				checking = true;
				await check.promise;
			}
			if (p === path && sharedReads.fail) throw new Error("EIO injected read");
			return read(p);
		});
		const opened = await v.present(COPY);
		await before?.(opened, sharedReads);
		waits = !!(shared || before);
		const settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
		await drainMicrotasks();
		expect(checking, "precondition: the repair is running").toBe(true);
		expect(opened.deck.snapshot(), "precondition: the deck may write no file").toBeNull();
		return {
			v, ...opened, original,
			async end(ok: boolean): Promise<void> {
				verifies = ok;
				check.release();
				await settled;
				await drainMicrotasks();
				if (ok) expect(v.plugin.pageIds.owner(v.idOf(COPY)!), "precondition: the repair was verified").toBe(COPY);
				else expect(inlineInk.isDuplicateLocked(COPY), "precondition: the repair ended unverified").toBe(true);
			},
			async release(): Promise<void> {
				check.release();
				await settled;
			},
		};
	}
	type Copy = Awaited<ReturnType<typeof copyInRepair>>;

	function ended(c: Copy): Copy {
		const adapter = Object.assign(new FakeAdapter(), { files: new Map(c.v.adapter.files), mtimes: new Map(c.v.adapter.mtimes) });
		return { ...c, v: { ...c.v, adapter } };
	}
	async function hide(c: Copy): Promise<Copy> {
		c.v.plugin.flushOnHide();
		const atOnce = ended(c);
		await drainMicrotasks();
		return atOnce;
	}
	async function quit(c: Copy): Promise<void> {
		const tasks: (() => Promise<void>)[] = [];
		c.v.plugin.flushOnQuit({ add: (task) => tasks.push(task) });
		const quitting = Promise.all(tasks.map((task) => task()));
		await vi.advanceTimersByTimeAsync(3100);
		await quitting;
		await drainMicrotasks();
	}
	async function close(c: Copy): Promise<void> {
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		setSlidesInk(false);
		void c.v.plugin.finishPersistence();
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
		await drainMicrotasks();
	}
	const ENDS = { close, quit, hide } as const;
	type End = keyof typeof ENDS;

	async function expectKept(c: Copy, ink: InkStroke[]): Promise<string> {
		const held = new Set(await inOneShownFile(c.v, ink));
		expect([...held], "one page of its own").toHaveLength(1);
		const path = [...held][0]!;
		expect(spares(c.v), "and no other").toEqual([path]);
		expect(parsePage(c.v.adapter.files.get(path)!, "spare").data.strokes.map((s) => s.id).sort(), "with nothing else in it").toEqual(ink.map((s) => s.id).sort());
		expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED))), "the original's Slides file changed").toBe(c.original);
		return path;
	}

	for (const repair of REPAIRS) {
		it(`at a hide with no close (repair ${repair})`, async () => {
			const c = await copyInRepair();
			try {
				if (repair === "unverified") await c.end(false);
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				expect(ink).toHaveLength(1);
				const atOnce = await hide(c);
				const path = await expectKept(c, ink);
				expect(await expectKept(atOnce, ink), "there the moment the hide returns").toBe(path);
				const bytes = c.v.adapter.files.get(path);
				const writes = vi.spyOn(c.v.adapter, "write");
				await vi.advanceTimersByTimeAsync(4_000);
				await hide(c);
				await vi.advanceTimersByTimeAsync(4_000);
				expect(writes.mock.calls.filter(([p]) => p.includes(".slides")), "a second hide with no new stroke writes no Slides page").toEqual([]);
				await close(c);
				expect(await expectKept(c, ink), "a close after the hide leaves that one page").toBe(path);
				expect(c.v.adapter.files.get(path)).toBe(bytes);
			} finally {
				await c.release();
			}
		});

		it(`a stroke drawn after a hide joins the first in the same page at the close (repair ${repair})`, async () => {
			const c = await copyInRepair();
			try {
				if (repair === "unverified") await c.end(false);
				c.show.draw(300, 300);
				await hide(c);
				const path = await expectKept(c, flat(c.deck));
				c.show.draw(420, 330);
				const ink = flat(c.deck);
				expect(ink).toHaveLength(2);
				await close(c);
				expect(await expectKept(c, ink)).toBe(path);
			} finally {
				await c.release();
			}
		});
	}

	it.each([["after the repair began: kept at the hide", true], ["before the repair began: kept once that read lands", false]] as const)("at a hide while the copy's deck still reads its note, drawn %s", async (_name, repairFirst) => {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const original = v.seedSlides(SHARED, "orig-saved");
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		const handle = v.file(COPY)!, load = gate(), check = gate();
		let deckRead = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== handle) return bytes;
			if (cached && !deckRead) {
				deckRead = true;
				await load.promise;
			} else if (!cached && v.changes.some((w) => w.file === f)) await check.promise;
			return bytes;
		};
		const { deck, show } = await v.present(COPY);
		expect(deckRead, "precondition: the deck is still reading its note").toBe(true);
		let settled = Promise.resolve<unknown>(undefined);
		const repair = async (): Promise<void> => {
			settled = v.plugin.resolveDuplicate(COPY, SHARED, ORIG).catch(() => undefined);
			await drainMicrotasks();
		};
		try {
			if (repairFirst) await repair();
			show.draw(300, 300);
			if (!repairFirst) await repair();
			const ink = structuredClone(deckModel(deck));
			expect(ink).toHaveLength(1);
			v.plugin.flushOnHide();
			await drainMicrotasks();
			expect(spares(v), "the page is there at the hide only when the deck knows the repair holds its ink").toHaveLength(repairFirst ? 1 : 0);
			load.release();
			await drainMicrotasks();
			expect(deck.snapshot(), "fixture: the repair holds the deck's writes").toBeNull();
			await vi.advanceTimersByTimeAsync(4_000);
			await drainMicrotasks();
			const [held] = await inOneShownFile(v, ink);
			expect(spares(v)).toEqual([held]);
			expect(v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(original);
		} finally {
			load.release();
			check.release();
			await settled;
		}
	});

	describe.each([["newer", newer], ["damaged", damaged]] as const)("with the shared Slides file %s", (_name, shared) => {
		for (const repair of REPAIRS) it.each(Object.keys(ENDS) as End[])(`at %s (repair ${repair})`, async (end) => {
			const c = await copyInRepair(shared);
			try {
				expect(c.deck.futureLocked, "fixture: the deck is held on the file").toBe(true);
				if (repair === "unverified") await c.end(false);
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				expect(ink).toHaveLength(1);
				await ENDS[end](c);
				const path = await expectKept(c, ink);
				if (end !== "close") await close(c);
				expect(await expectKept(c, ink), "a close after it leaves that one page").toBe(path);
			} finally {
				await c.release();
			}
		});

		it.each(Object.keys(ENDS) as End[])("at %s, for a stroke drawn before the repair began", async (end) => {
			let ink: InkStroke[] = [];
			const c = await copyInRepair(shared, async ({ show, deck }) => {
				show.draw(300, 300);
				ink = flat(deck);
			});
			try {
				expect(ink).toHaveLength(1);
				await ENDS[end](c);
				await expectKept(c, ink);
			} finally {
				await c.release();
			}
		});
	});

	it.each(Object.keys(ENDS) as End[])("at %s, drawn on a live reload whose read throws, before the repair began", async (end) => {
		let ink: InkStroke[] = [];
		const c = await copyInRepair(undefined, async ({ show, deck }, sharedReads) => {
			sharedReads.fail = true;
			await deck.reloadExternal(slidesSidecarId(SHARED));
			await drainMicrotasks();
			expect(deck.reloadDamaged, "fixture: the reload holds the deck").toBe(true);
			show.draw(300, 300);
			ink = flat(deck);
		});
		try {
			expect(ink).toHaveLength(1);
			await ENDS[end](c);
			await expectKept(c, ink);
		} finally {
			await c.release();
		}
	});

	describe("the presentation closed while the repair still runs", () => {
		async function shut({ show, deck }: Pick<Copy, "show" | "deck">): Promise<void> {
			show.doc.container!.isConnected = false;
			show.doc.container = null;
			scanForSlides();
			await drainMicrotasks();
			expect(deck.disposed, "fixture: the presentation closed").toBe(true);
		}
		async function repairEnds(c: Copy): Promise<void> {
			await c.release();
			await vi.advanceTimersByTimeAsync(4_000);
			await drainMicrotasks();
		}

		it.each(Object.keys(ENDS) as End[])("then %s: the ink is in one page, and the repair's end adds none", async (end) => {
			const c = await copyInRepair();
			try {
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				expect(ink).toHaveLength(1);
				await shut(c);
				expect(spares(c.v), "fixture: the close waits on the repair").toEqual([]);
				await ENDS[end](c);
				const path = await expectKept(c, ink);
				const bytes = c.v.adapter.files.get(path);
				await repairEnds(c);
				expect(await expectKept(c, ink)).toBe(path);
				expect(c.v.adapter.files.get(path)).toBe(bytes);
			} finally {
				await c.release();
			}
		});

		it.each([["the moment the hide returns", 0], ["1 s later, while the hide still waits for its saves", 1_000]] as const)("then a hide, and the app ends %s: the next start has the ink in one page", async (_name, ms) => {
			const c = await copyInRepair();
			try {
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				await shut(c);
				let end = await hide(c);
				if (ms > 0) {
					await vi.advanceTimersByTimeAsync(ms);
					end = ended(c);
				}
				await expectKept(end, ink);
			} finally {
				await c.release();
			}
		});

		it("then a hide, and the repair verifies: the ink is in the copy's own Slides file once, and the kept page stays", async () => {
			const c = await copyInRepair();
			try {
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				await shut(c);
				await hide(c);
				const path = await expectKept(c, ink);
				const bytes = c.v.adapter.files.get(path);
				await c.end(true);
				await vi.advanceTimersByTimeAsync(100);
				await drainMicrotasks();
				expect(onDisk(c.v.adapter, slidesSidecarId(c.v.idOf(COPY)!))).toEqual(["orig-saved", ink[0]!.id]);
				expect(spares(c.v), "no second page").toEqual([path]);
				expect(c.v.adapter.files.get(path)).toBe(bytes);
				expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(c.original);
				setSlidesInk(false);
				const again = await c.v.present(COPY);
				expect(deckModel(again.deck).map((s) => s.id), "a reopened presentation shows it once").toEqual(["orig-saved", ink[0]!.id]);
			} finally {
				await c.release();
			}
		});

		it.each([["with nothing drawn on it", false], ["drawn on too", true]] as const)("twice, and a third presentation of the copy is open, %s, at a hide: each one's ink is in a page of its own", async (_name, draws) => {
			const c = await copyInRepair();
			const again = async (): Promise<Pick<Copy, "show" | "deck">> => {
				setSlidesInk(false);
				const opened = await c.v.present(COPY);
				expect(opened.deck.snapshot(), "fixture: the repair holds this presentation too").toBeNull();
				return opened;
			};
			try {
				const inks: InkStroke[] = [];
				const draw = ({ show, deck }: Pick<Copy, "show" | "deck">, x: number): void => {
					show.draw(x, 300);
					const ink = flat(deck);
					expect(ink).toHaveLength(1);
					inks.push(...ink);
				};
				draw(c, 300);
				await shut(c);
				const second = await again();
				draw(second, 360);
				await shut(second);
				const open = await again();
				if (draws) draw(open, 420);
				const atOnce = await hide(c);
				const pages = await inOneShownFile(atOnce.v, inks);
				expect(new Set(pages).size, "a page for each presentation drawn on").toBe(draws ? 3 : 2);
				expect(spares(atOnce.v).sort()).toEqual([...pages].sort());
				await repairEnds(c);
				expect(await inOneShownFile(c.v, inks)).toEqual(pages);
				expect(spares(c.v).sort()).toEqual([...pages].sort());
				expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(c.original);
			} finally {
				await c.release();
			}
		});

		it.each([["open", false], ["closed", true]] as const)("a page that cannot be built at a hide is said in the console, and the next hide writes it (presentation %s)", async (_name, closed) => {
			const c = await copyInRepair();
			const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
			try {
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				if (closed) await shut(c);
				const slots = vi.spyOn(c.deck.visualSlots, "get").mockImplementation(() => {
					throw new Error("injected: no slide table");
				});
				await hide(c);
				slots.mockRestore();
				expect(spares(c.v), "fixture: the hide built no page").toEqual([]);
				expect(errors).toHaveBeenCalledWith("[handwriting] held slides ink at hide failed", expect.any(Error));
				await expectKept(await hide(c), ink);
			} finally {
				await c.release();
			}
		});

		it("control: a hide before the close and one after it leave one page, written once", async () => {
			const c = await copyInRepair();
			try {
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				await hide(c);
				const path = await expectKept(c, ink);
				const bytes = c.v.adapter.files.get(path);
				await shut(c);
				const writes = vi.spyOn(c.v.adapter, "write");
				await hide(c);
				await repairEnds(c);
				expect(writes.mock.calls.filter(([p]) => p === path)).toEqual([]);
				expect(await expectKept(c, ink)).toBe(path);
				expect(c.v.adapter.files.get(path)).toBe(bytes);
			} finally {
				await c.release();
			}
		});

		it("control: closed with no ink drawn, then a hide: nothing is written", async () => {
			const c = await copyInRepair();
			try {
				await shut(c);
				await hide(c);
				await repairEnds(c);
				expect(spares(c.v)).toEqual([]);
				expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(c.original);
			} finally {
				await c.release();
			}
		});
	});

	describe("controls", () => {
		it.each([["as saved", undefined], ["newer", newer], ["damaged", damaged]] as const)("no ink drawn here writes nothing at hide, quit and close (shared file %s)", async (_name, shared) => {
			const c = await copyInRepair(shared);
			try {
				await c.end(false);
				await hide(c);
				await quit(c);
				await close(c);
				expect(spares(c.v)).toEqual([]);
				expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(c.original);
			} finally {
				await c.release();
			}
		});

		it.each([["writes nothing", false], ["and a stroke drawn here: only the stroke is kept", true]] as const)("a cut of the newer file's own stroke, at hide, quit and close: %s", async (_name, draws) => {
			const c = await copyInRepair((bytes) => {
				const page = parsePage(bytes, slidesSidecarId(SHARED)).data;
				const points = Array.from({ length: 61 }, (_, i) => ({ x: 100 + i * 4, y: 400, pressure: 0.5, t: i * 8 }));
				page.strokes.push({ ...stroke("long-saved", 100, 400, pageOfSlide(0)), points, bbox: computeBBox(points, 4.4) });
				return serializePage(page, 3);
			});
			try {
				await c.end(false);
				let ink: InkStroke[] = [];
				if (draws) {
					c.show.draw(300, 300);
					ink = structuredClone(deckModel(c.deck).filter((s) => !["orig-saved", "long-saved"].includes(s.id)));
					expect(ink).toHaveLength(1);
				}
				setEraserWholeStrokes(false);
				c.show.erase(130, 215, 235);
				const ids = deckModel(c.deck).map((s) => s.id);
				expect(ids, "fixture: the eraser cut the file's stroke").not.toContain("long-saved");
				expect(ids, "fixture: in two").toHaveLength(3 + ink.length);
				await hide(c);
				await quit(c);
				await close(c);
				if (draws) await expectKept(c, ink);
				else expect(spares(c.v)).toEqual([]);
				expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(c.original);
			} finally {
				await c.release();
			}
		});

		it("a presentation on a note that is no copy goes only to its own Slides file at a hide", async () => {
			const own = "own-deck-id";
			const v = vault({ [ORIG]: own }, { cacheLags: true });
			v.seedSlides(own, "own-saved");
			v.plugin.pageIds.register(ORIG, own);
			const { deck, show } = await v.present(ORIG);
			show.draw(300, 300);
			const ink = deckModel(deck).map((s) => s.id);
			expect(ink).toHaveLength(2);
			const before = [...v.adapter.files];
			v.plugin.flushOnHide();
			await vi.advanceTimersByTimeAsync(4_000);
			await v.closeAndFlush();
			expect(onDisk(v.adapter, slidesSidecarId(own))).toEqual(ink);
			onlyHolderWritten(v.adapter, before, sidecarPath(slidesSidecarId(own)));
		});

		it("a repair that verifies after the hide saves the ink to the copy's own Slides file once, and the kept page stays", async () => {
			const c = await copyInRepair();
			try {
				c.show.draw(300, 300);
				const ink = flat(c.deck);
				await hide(c);
				const kept = spares(c.v);
				const bytes = kept.map((p) => c.v.adapter.files.get(p));
				await c.end(true);
				await vi.advanceTimersByTimeAsync(100);
				await drainMicrotasks();
				await close(c);
				expect(onDisk(c.v.adapter, slidesSidecarId(c.v.idOf(COPY)!)), "drawn once").toEqual(["orig-saved", ink[0]!.id]);
				expect(spares(c.v), "no second page").toEqual(kept);
				expect(kept.map((p) => c.v.adapter.files.get(p))).toEqual(bytes);
				expect(c.v.adapter.files.get(sidecarPath(slidesSidecarId(SHARED)))).toBe(c.original);
				const again = await c.v.present(COPY);
				expect(deckModel(again.deck).map((s) => s.id), "a reopened presentation shows it once").toEqual(["orig-saved", ink[0]!.id]);
			} finally {
				await c.release();
			}
		});
	});
});

describe("a saved stroke that comes in on the slide a mark was drawn on", () => {
	const OPENING = "Opening words for the room", CLOSING = "Closing words and thanks", ANSWER = "The answer in one line";
	const REWORDED = "Questions from the audience", PAUSE = "Pause here for a moment";
	const source = sidecarPath(slidesSidecarId(SHARED));
	const saved = stroke("saved-answer", 400, 120, 0), wiped = stroke("saved-wiped", 100, 100, 1);
	const body = (slides: readonly string[]) => slides.join("\n\n---\n\n");
	const file = (slides: readonly string[], strokes: InkStroke[]) => serializePage({
		...emptyPage(slidesSidecarId(SHARED)), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
		slides: sectionHashes(body(slides)).map((hash, index) => ({ index, hash })), strokes,
	});
	const holding = (v: ReturnType<typeof vault>, s: InkStroke) =>
		[...v.adapter.files].filter(([p, raw]) => p.endsWith(".json") && raw.includes(JSON.stringify(s.id))).map(([p]) => p);

	async function lockedCopy(before: readonly string[], shows: readonly string[], ink: InkStroke[]) {
		const v = vault({ [ORIG]: SHARED, [COPY]: SHARED }, { cacheLags: true });
		const text = (slides: readonly string[]) => `---\nhandwriting-page-id: ${SHARED}\n---\n${body(slides)}\n`;
		v.texts.set(ORIG, text(before));
		v.texts.set(COPY, text(shows));
		giveInlineInk(v, SHARED);
		v.plugin.pageIds.register(ORIG, SHARED);
		v.adapter.externalWrite(source, "{broken");
		await v.plugin.resolveDuplicate(COPY, SHARED, ORIG);
		expect(inlineInk.isDuplicateLocked(COPY), "precondition: the copy is locked").toBe(true);
		v.adapter.externalWrite(source, file(before, ink));
		const { deck, show } = await v.present(COPY, false, shows);
		const on = (index: number) => (deck.strokes.get(index) ?? []).map((s) => s.id);
		const turnTo = (index: number) => {
			deck.sections().forEach((el, i) => el.classList.toggle("present", i === index));
			deck.remount();
			expect(deck.status().index).toBe(index);
		};
		const draw = (index: number) => {
			turnTo(index);
			const had = new Set(deckModel(deck));
			show.draw(300, 300);
			const added = deckModel(deck).filter((s) => !had.has(s));
			expect(added, "precondition: one mark is drawn").toHaveLength(1);
			return added[0]!;
		};
		const ownPage = async () => {
			const repair = vi.spyOn(v.plugin, "resolveDuplicate");
			v.plugin.checkPageIdentity(COPY);
			expect(repair, "precondition: the repair runs again").toHaveBeenCalledTimes(1);
			await repair.mock.results[0]!.value;
			await drainMicrotasks();
			const id = v.idOf(COPY)!;
			expect(id, "precondition: the copy has a page of its own").not.toBe(SHARED);
			expect(inlineInk.isDuplicateLocked(COPY), "precondition: the lock is off").toBe(false);
			return slidesSidecarId(id);
		};
		const reopened = async () => {
			const next = vault({ [ORIG]: SHARED, [COPY]: SHARED });
			for (const [p, t] of v.texts) next.texts.set(p, t);
			for (const [p, bytes] of v.adapter.files) next.adapter.externalWrite(p, bytes);
			const again = await next.present(COPY, false, shows);
			return deckModel(again.deck).map((s) => s.id).sort();
		};
		return { v, deck, show, on, turnTo, draw, ownPage, reopened };
	}

	const rows = [
		["a slide reworded in the copy", [OPENING, CLOSING, ANSWER], 3, [OPENING, CLOSING, REWORDED], [OPENING, ANSWER, CLOSING], 2, 1],
		["a slide taken out of the copy", [OPENING, CLOSING, ANSWER], 3, [OPENING, CLOSING], [OPENING, ANSWER, CLOSING], 2, 1],
		["two alike slides", [PAUSE, PAUSE, CLOSING], 2, [PAUSE, PAUSE, CLOSING], [PAUSE, CLOSING, PAUSE], 3, 2],
	] as const;
	for (const end of ["undone", "redone"] as const) {
		it.each(rows)(`one Undo takes only the mark, and Redo brings back only the mark (%s, closed with the mark ${end})`, async (_name, before, from, shows, after, to, index) => {
			const { v, deck, show, on, turnTo, draw, ownPage, reopened } = await lockedCopy(before, shows, [wiped, { ...saved, page: from }]);
			expect(deckModel(deck).map((s) => s.id).sort()).toEqual([saved.id, wiped.id]);
			turnTo(0);
			show.erase(74, 70, 86);
			expect(deckModel(deck).map((s) => s.id)).toEqual([saved.id]);
			const mark = draw(index);
			const original = file(after, [wiped, { ...saved, page: to }]);
			v.adapter.externalWrite(source, original);

			const sid = await ownPage();
			expect(deck.sidecarId, "precondition: the presentation is on the copy's own page").toBe(sid);
			expect(on(index), "precondition: the saved stroke is shown on the slide with the mark").toEqual([saved.id, mark.id]);

			expect(deck.run("undo")).toBe(true);
			expect.soft(on(index), "Undo of the mark: what the slide shows").toEqual([saved.id]);
			expect.soft(deckModel(deck).some((s) => s.id === wiped.id), "the erased stroke came back").toBe(false);
			if (end === "redone") {
				expect(deck.run("redo")).toBe(true);
				expect.soft(on(index), "Redo of the mark: what the slide shows").toEqual([saved.id, mark.id]);
				expect.soft(deckModel(deck).some((s) => s.id === wiped.id), "the erased stroke came back").toBe(false);
			}
			await v.closeAndFlush();
			const want = end === "redone" ? [saved.id, mark.id] : [saved.id];
			expect.soft(onDisk(v.adapter, sid), "the copy's file after the close").toEqual(want);
			expect.soft(await reopened(), "the copy presented again").toEqual([...want].sort());
			expect.soft(v.adapter.files.get(source), "the original's Slides file changed").toBe(original);
		});
	}

	it("a mark undone before the copy has its own page: its Redo and Undo leave the saved stroke", async () => {
		const { v, deck, on, draw, ownPage, reopened } = await lockedCopy([OPENING, CLOSING, ANSWER], [OPENING, CLOSING, REWORDED], [{ ...saved, page: 3 }]);
		const original = file([OPENING, ANSWER, CLOSING], [{ ...saved, page: 2 }]);
		v.adapter.externalWrite(source, original);
		const check = gate();
		let checking = false;
		v.proof.onRead = async (f, bytes, cached) => {
			if (f !== v.file(COPY) || cached || !v.changes.length) return bytes;
			checking = true;
			await check.promise;
			return bytes;
		};
		try {
			const owned = ownPage();
			await drainMicrotasks();
			expect(checking, "precondition: the repair is checking the written note").toBe(true);
			const mark = draw(1);
			expect(deck.run("undo")).toBe(true);
			check.release();
			const sid = await owned;
			expect(deck.sidecarId, "precondition: the presentation is on the copy's own page").toBe(sid);
			expect(on(1), "precondition: the saved stroke is shown on the slide the mark was on").toEqual([saved.id]);
			expect(deck.run("redo")).toBe(true);
			expect.soft(on(1), "Redo of the mark: what the slide shows").toEqual([saved.id, mark.id]);
			expect(deck.run("undo")).toBe(true);
			expect.soft(on(1), "Undo of the mark: what the slide shows").toEqual([saved.id]);
			await v.closeAndFlush();
			expect.soft(onDisk(v.adapter, sid), "the copy's file after the close").toEqual([saved.id]);
			expect.soft(await reopened(), "the copy presented again").toEqual([saved.id]);
			expect.soft(v.adapter.files.get(source), "the original's Slides file changed").toBe(original);
		} finally {
			check.release();
		}
	});

	it("a stroke erased on the slide whose ink comes in elsewhere stays erased through Undo and Redo", async () => {
		const { v, deck, show, on, turnTo, draw, ownPage, reopened } = await lockedCopy([OPENING, CLOSING, ANSWER], [OPENING, CLOSING, REWORDED],
			[{ ...wiped, page: 3 }, { ...saved, page: 3 }]);
		turnTo(2);
		show.erase(74, 70, 86);
		expect(deckModel(deck).map((s) => s.id)).toEqual([saved.id]);
		const mark = draw(1);
		const original = file([OPENING, ANSWER, CLOSING], [{ ...wiped, page: 2 }, { ...saved, page: 2 }]);
		v.adapter.externalWrite(source, original);
		const sid = await ownPage();
		expect(deck.sidecarId, "precondition: the presentation is on the copy's own page").toBe(sid);
		expect(on(1)).toEqual([saved.id, mark.id]);
		expect(deck.run("undo")).toBe(true);
		expect.soft(on(1), "Undo of the mark: what the slide shows").toEqual([saved.id]);
		expect(deck.run("redo")).toBe(true);
		expect.soft(on(1), "Redo of the mark: what the slide shows").toEqual([saved.id, mark.id]);
		await v.closeAndFlush();
		expect.soft(onDisk(v.adapter, sid), "the copy's file after the close").toEqual([saved.id, mark.id]);
		expect.soft(await reopened(), "the copy presented again").toEqual([saved.id, mark.id].sort());
		expect.soft(v.adapter.files.get(source), "the original's Slides file changed").toBe(original);
	});

	it.each([["the saved stroke's slide", 1], ["the slide it changed places with", 2]] as const)("the copy's slides in another order than its saved ink, a mark on %s: Undo and Redo leave the saved stroke", async (_name, index) => {
		const { v, deck, on, draw, ownPage, reopened } = await lockedCopy([OPENING, CLOSING, ANSWER], [OPENING, ANSWER, CLOSING], [{ ...saved, page: 3 }]);
		const original = v.adapter.files.get(source)!;
		expect(on(1), "precondition: the saved stroke is on its slide").toEqual([saved.id]);
		const mark = draw(index);
		const sid = await ownPage();
		expect(deck.run("undo")).toBe(true);
		expect.soft(deckModel(deck).map((s) => s.id), "Undo of the mark: what the deck holds").toEqual([saved.id]);
		expect.soft(on(1)).toEqual([saved.id]);
		expect(deck.run("redo")).toBe(true);
		expect.soft(deckModel(deck).map((s) => s.id).sort(), "Redo of the mark: what the deck holds").toEqual([saved.id, mark.id].sort());
		await v.closeAndFlush();
		expect.soft(onDisk(v.adapter, sid), "the copy's file after the close").toContain(saved.id);
		expect.soft(await reopened(), "the copy presented again").toContain(saved.id);
		await inOneShownFile(v, [mark]);
		expect.soft(v.adapter.files.get(source), "the original's Slides file changed").toBe(original);
	});

	it("a presentation closed at any step of the copy getting its own page has the mark in one saved file", async () => {
		const seen: string[] = [], lost: string[] = [];
		const slides = [OPENING, CLOSING, ANSWER];
		for (let steps = 0, after = 0; after < 8 && steps < 600; steps++) {
			const { v, deck, draw } = await lockedCopy(slides, slides, [{ ...saved, page: 3 }]);
			const mark = draw(1);
			const repair = vi.spyOn(v.plugin, "resolveDuplicate");
			v.plugin.checkPageIdentity(COPY);
			for (let i = 0; i < steps; i++) await Promise.resolve();
			const followed = deck.sidecarId !== slidesSidecarId(SHARED);
			const at = inlineInk.isDuplicateLocked(COPY) ? "locked" : followed ? "on the copy's own page" : "lock off, own page not read yet";
			if (seen.at(-1) !== at) seen.push(at);
			if (followed) after++;
			setSlidesInk(false);
			await repair.mock.results[0]!.value;
			await v.closeAndFlush();
			const files = holding(v, mark);
			if (files.length !== 1 || files[0] === source) lost.push(`closed after ${steps} steps (${at}): in ${files.join(", ") || "no file"}`);
			for (const p of [ORIG, COPY]) inlineInk.handleDelete(p);
		}
		expect(lost).toEqual([]);
		expect(seen).toEqual(["locked", "lock off, own page not read yet", "on the copy's own page"]);
	}, 120_000);
});
