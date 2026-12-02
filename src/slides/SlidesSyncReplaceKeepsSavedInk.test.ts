/** Another device's ink file replacing this device's, on an open deck or note, leaves this device's saved strokes on disk. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { SlidesDeck, pageOfSlide, reloadSlidesExternal, sectionHashes, setSlidesInk, slidesReloadCandidate, slidesSidecarId } from "./SlidesInkSurface";
import { setPenToolsMode, resetPenToolsForTest } from "../inline/PenToolsMode";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { type InkPoint, type InkStroke, computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, READ_SCHEMA_VERSION, serializePage } from "../model/PageData";
import { applyForkDecision, describeFork, forkHostFor, listForks, resetForks, scanForForks } from "../persistence/ForkResolution";
import { contentStamp, recoverExactPage } from "../persistence/PageStore";
import { slidesDeckHolds, slidesNoteIdChanged } from "./SlidesPersistence";

// Every notice the production Slides host gives (it calls blockNotice).
const noticeLog = vi.hoisted(() => [] as string[]);
vi.mock("../view/Notices", async (original) => ({
	...(await original<typeof import("../view/Notices")>()),
	blockNotice: (m: string) => void noticeLog.push(m),
}));

const DECK = "Deck.md";
const NOTE = "Note.md";
const DECK_ID = "deck-two-devices";
const NOTE_ID = "note-two-devices";
const DECK_SOURCE = "slide 0\n\n---\n\nslide 1\n\n---\n\nslide 2";
const sidecarPath = (id: string): string => `.handwriting/${id}.json`;

let createdAt = 1_757_700_000_000;
function stroke(id: string, x0: number, y0: number, page: number): InkStroke {
	const points: InkPoint[] = Array.from({ length: 12 }, (_, i) => ({ x: x0 + i * 1.5, y: y0 + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page };
}

// A note stroke: the same shape with no slide page.
function noteStroke(id: string, x0: number, y0: number): InkStroke {
	const { page: _page, ...s } = stroke(id, x0, y0, 0);
	return s as InkStroke;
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

// ---- a minimal presentation DOM (trimmed from SlidesRejectedRead.test.ts) ----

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
		/** The pen's eraser end (buttons 32) scrubbed down through (x, y0) to (x, y1), screen px; `mid` runs before the lift. */
		erase(x: number, y0: number, y1: number, mid?: () => void) {
			const pts = Array.from({ length: 12 }, (_, i) => [x, y0 + ((y1 - y0) * i) / 11] as const);
			reveal.dispatch(ev("pointerdown", pts[0]![0], pts[0]![1], 0.5, 33));
			for (const [px, py] of pts.slice(1)) reveal.dispatch(ev("pointermove", px, py, 0.5, 33));
			mid?.();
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

// ---- one deck note and one plain note, the real plugin's Slides host, the plugin's inline host wiring ----

type Plugin = {
	startSlidesInk(): void;
	finishPersistence(): Promise<void>;
	pageIds: PageIdIndex;
	ambiguousIds: Map<string, string[]>;
	settings: { pageOwners: Record<string, string> };
};

function vault(ids: Record<string, string>) {
	const adapter = new FakeAdapter();
	adapter.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter } } as never);
	const texts = new Map<string, string>(Object.entries(ids).map(([p, id]) => [p, `---\nhandwriting-page-id: ${id}\n---\n${DECK_SOURCE}\n`]));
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
	const inlineNotices: string[] = [];
	const plugin = Object.create(HandwritingPlugin.prototype) as Plugin;
	Object.assign(plugin, {
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		settings: { paperStyle: "lined", cameras: {}, pageOwners: {} },
		settingsDirty: false, settingsTimer: null, settingsWriting: null, settingsWriteAgain: false,
		saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
		manifest: { version: "slides-sync-replace-test" },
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
		notify: (m: string) => void inlineNotices.push(m),
	} as unknown as InlineInkHost;
	inlineInk.attachHost(inlineHost);
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	return {
		adapter, store, plugin, notices: noticeLog, inlineNotices,
		/** A slides ink file for `id` holding `strokes`, as a device writes it. */
		slidesBytes(id: string, strokes: InkStroke[]): string {
			const sid = slidesSidecarId(id);
			return serializePage({
				...emptyPage(sid), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
				slides: sectionHashes(DECK_SOURCE).map((hash, index) => ({ index, hash })),
				strokes,
			});
		},
		/** A note ink file for `id` holding `strokes`, as a device writes it. */
		inlineBytes(id: string, strokes: InkStroke[]): string {
			const page = emptyPage(id);
			page.surface = "inline";
			page.strokes = strokes;
			return serializePage(page);
		},
		/** Present `note` through the production host and return the live deck. */
		async present(note: string) {
			const show = presentation(3);
			vi.stubGlobal("document", show.doc);
			activeFile = note;
			plugin.startSlidesInk();
			const deck = liveDeck();
			await drainMicrotasks();
			return { deck, show };
		},
	};
}

/** Every ink file on disk that holds stroke `id`, its own strokes or a nested capture, by raw text. */
function filesHolding(adapter: FakeAdapter, id: string): string[] {
	return [...adapter.files.entries()].filter(([p, text]) => p.startsWith(".handwriting/") && text.includes(`"${id}"`)).map(([p]) => p).sort();
}

async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
	await drainMicrotasks();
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
	for (const p of [DECK, NOTE]) inlineInk.handleDelete(p);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetPenToolsForTest();
	setEraserWholeStrokes(true);
	resetForks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("another device's ink file replaces this device's while the deck or note is open", () => {
	it("SYNC-11 deck, red first: strokes this device saved on an open deck stay on disk when the other device's file replaces its file", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const sid = slidesSidecarId(DECK_ID);
		const live = sidecarPath(sid);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0))]));
		const { deck, show } = await v.present(DECK);
		expect(deckModel(deck).map((s) => s.id), "precondition: the deck loaded the shared stroke").toEqual(["a"]);
		// This device draws one stroke and saves it.
		show.draw(320, 260);
		await settle();
		const mine = deckModel(deck).map((s) => s.id).filter((id) => id !== "a");
		expect(mine, "precondition: one stroke drawn on this device").toHaveLength(1);
		const drawn = mine[0]!;
		expect(onDisk(v.adapter, sid), "precondition: this device saved its stroke").toEqual(["a", drawn]);
		expect(v.store.hasQueuedWrite(sid), "precondition: nothing queued").toBe(false);
		// The sync lands the other device's file, written without this device's stroke (faked: the sync, the other device).
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		// The poll's Slides leg, in PluginOnloadReload.ts's order.
		const candidate = slidesReloadCandidate();
		expect(candidate, "precondition: the open deck is the poll's candidate").toBe(sid);
		expect(await v.store.externallyChanged(sid), "precondition: the store sees the other device's file").toBe(true);
		expect(slidesReloadCandidate() === sid && !v.store.hasQueuedWrite(sid), "precondition: the re-check admits the reload").toBe(true);
		const reloaded = await reloadSlidesExternal(sid);
		await settle();
		const shown = deckModel(deck).map((s) => s.id);
		const kept = filesHolding(v.adapter, drawn);
		const facts = `reloaded ${reloaded}; deck shows [${shown.join(",")}]; live file [${onDisk(v.adapter, sid)?.join(",")}]; ` +
			`files holding ${drawn}: [${kept.join(", ")}]; ink files: [${[...v.adapter.files.keys()].filter((p) => p.startsWith(".handwriting/")).sort().join(", ")}]; ` +
			`notices: [${v.notices.join(" | ")}]`;
		console.debug(`SYNC-11 deck: ${facts}`);
		expect(kept.length, `the stroke this device saved is on no file on disk: ${facts}`).toBeGreaterThan(0);
	});

	it("SYNC-11 note road, control: strokes this device saved on an open note stay on disk when the other device's file replaces its file", async () => {
		const v = vault({ [NOTE]: NOTE_ID });
		const live = sidecarPath(NOTE_ID);
		v.adapter.externalWrite(live, v.inlineBytes(NOTE_ID, [noteStroke("a", 100, 100)]));
		expect(await inlineInk.ensureLoaded(NOTE), "precondition: the note loaded").toBe(true);
		// This device draws one stroke and saves it.
		inlineInk.commit(NOTE, noteStroke("mine", 320, 260));
		await settle();
		expect(onDisk(v.adapter, NOTE_ID), "precondition: this device saved its stroke").toEqual(["a", "mine"]);
		expect(v.store.hasQueuedWrite(NOTE_ID), "precondition: nothing queued").toBe(false);
		// The sync lands the other device's file, written without this device's stroke (faked: the sync, the other device).
		v.adapter.externalWrite(live, v.inlineBytes(NOTE_ID, [noteStroke("a", 100, 100), noteStroke("remote", 200, 150)]));
		// The poll's inline leg, in PluginOnloadReload.ts's order; the pane check is faked as current.
		expect(inlineInk.pageIdOf(NOTE), "precondition: the open note's id").toBe(NOTE_ID);
		expect(await v.store.externallyChanged(NOTE_ID), "precondition: the store sees the other device's file").toBe(true);
		expect(v.store.hasQueuedWrite(NOTE_ID), "precondition: nothing queued at the adopt").toBe(false);
		const adoption = await inlineInk.adoptExternal(NOTE, () => inlineInk.pageIdOf(NOTE) === NOTE_ID && !v.store.hasQueuedWrite(NOTE_ID));
		await settle();
		const kept = filesHolding(v.adapter, "mine");
		const facts = `outcome ${adoption.outcome}; live file [${onDisk(v.adapter, NOTE_ID)?.join(",")}]; ` +
			`files holding mine: [${kept.join(", ")}]; forks ${listForks().length}; notices: [${v.inlineNotices.join(" | ")}]`;
		console.debug(`SYNC-11 note: ${facts}`);
		expect(adoption.outcome, `the note adopted the other device's file: ${facts}`).toBe("adopted");
		expect(kept.some((p) => p.includes("-outgoing")), `the stroke this device saved is in no -outgoing copy: ${facts}`).toBe(true);
	});
});

// ---- the pair an open deck keeps: what each leg holds, when it is written, and what the tools do with it ----

type Vault = ReturnType<typeof vault>;

/** An open deck on the shared stroke "a", plus one stroke this device drew and saved. */
async function deckWithSaved(v: Vault) {
	const sid = slidesSidecarId(DECK_ID);
	const live = sidecarPath(sid);
	v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0))]));
	const { deck, show } = await v.present(DECK);
	show.draw(320, 260);
	await settle();
	const drawn = deckModel(deck).map((s) => s.id).find((id) => id !== "a")!;
	expect(onDisk(v.adapter, sid), "precondition: this device saved its stroke").toEqual(["a", drawn]);
	expect(v.store.hasQueuedWrite(sid), "precondition: nothing queued").toBe(false);
	return { deck, show, sid, live, drawn };
}

/** The poll's Slides leg, in PluginOnloadReload.ts's order. */
async function pollDeck(v: Vault, sid: string): Promise<boolean> {
	if (slidesReloadCandidate() !== sid || !(await v.store.externallyChanged(sid))) return false;
	if (slidesReloadCandidate() !== sid || v.store.hasQueuedWrite(sid)) return false;
	return reloadSlidesExternal(sid);
}

/** The deck pair's legs on disk, by name. */
function legs(adapter: FakeAdapter, sid: string): { outgoing: string[]; incoming: string[] } {
	const all = [...adapter.files.keys()].filter((p) => p.startsWith(`.handwriting/${sid}.conflict-external-`)).sort();
	return { outgoing: all.filter((p) => p.endsWith("-outgoing.json")), incoming: all.filter((p) => p.endsWith("-incoming.json")) };
}

/** The strokes a leg gives back, as a recovery tool reads it (the exact capture first). */
function legStrokes(adapter: FakeAdapter, path: string, sid: string): string[] {
	const parsed = parsePage(adapter.files.get(path)!, sid);
	expect(parsed.damaged, `leg ${path} did not parse`).toBeFalsy();
	return recoverExactPage(parsed.data).strokes.map((s) => s.id).sort();
}

const shownIds = (deck: SlidesDeck): string[] => deckModel(deck).map((s) => s.id).sort();
const newerBytes = (text: string): string => JSON.stringify({ ...JSON.parse(text), schemaVersion: READ_SCHEMA_VERSION + 1 });
const DAMAGED_WORDS = "Handwriting: this presentation's ink file could not be read, so new ink is not being saved.";
const NEWER_WORDS = "Handwriting: this presentation's ink was written by a newer Handwriting. It is shown here but new ink is not being saved.";

/** Run `poll` with the adapter's next write held at a gate until `during` has run. */
async function withLegWriteHeld(v: Vault, poll: () => Promise<boolean>, during: () => void | Promise<void>): Promise<boolean> {
	const g = gate();
	v.adapter.writeGate = g.promise;
	const attempts = v.adapter.writeAttempts;
	const running = poll();
	for (let i = 0; i < 50 && v.adapter.writeAttempts === attempts; i++) await drainMicrotasks();
	expect(v.adapter.writeAttempts, "precondition: the pair's first leg is being written").toBeGreaterThan(attempts);
	await during();
	v.adapter.writeGate = null;
	g.release();
	return running;
}

describe("an open deck keeps the pair when another device's ink file replaces its file", () => {
	it("the pair holds the deck's whole page and the other device's bytes, then the deck shows the other device's file", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, remote);
		expect(await pollDeck(v, sid), "the poll reloaded the deck").toBe(true);
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing, "one -outgoing leg").toHaveLength(1);
		expect(pair.incoming, "one -incoming leg").toHaveLength(1);
		expect(legStrokes(v.adapter, pair.outgoing[0]!, sid), "-outgoing holds the deck's whole held page").toEqual(["a", drawn].sort());
		expect(v.adapter.files.get(pair.incoming[0]!), "-incoming is the other device's file byte for byte").toBe(remote);
		expect(v.adapter.files.get(live), "the live file is the other device's file byte for byte").toBe(remote);
		expect(shownIds(deck), "the deck shows the other device's strokes, no union").toEqual(["a", "remote"]);
		expect(await v.store.externallyChanged(sid), "the baseline moved to the file taken").toBe(false);
		await settle();
		expect(onDisk(v.adapter, sid)?.sort(), "after the poll settles, the live file still holds the other device's strokes").toEqual(["a", "remote"]);
		const forks = listForks();
		expect(forks.map((f) => [f.pageId, f.path, f.outgoingPath, f.incomingPath]), "the pair is listed by the deck's note")
			.toEqual([[sid, DECK, pair.outgoing[0], pair.incoming[0]]]);
		expect(v.notices, "no new screen text").toEqual([]);
	});

	it("with the deck's writes held after the swap, the baseline already sits on the file taken, and the next stroke saves with no conflict copy", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { show, sid, live } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, remote);
		expect(await pollDeck(v, sid), "precondition: the poll reloaded the deck").toBe(true);
		const g = gate();
		v.adapter.writeGate = g.promise;
		const attempts = v.adapter.writeAttempts;
		await settle();
		expect(v.adapter.writeAttempts, "precondition: the deck's save after the swap is held at the write").toBeGreaterThan(attempts);
		expect(v.adapter.files.get(live), "precondition: no write landed while held").toBe(remote);
		const inner = v.store as unknown as { knownMtime: Map<string, number>; knownHash: Map<string, string> };
		expect(inner.knownHash.get(sid), "the baseline's hash is the file taken before any save lands").toBe(contentStamp(remote));
		expect(inner.knownMtime.get(sid), "the baseline's mtime is the file taken before any save lands").toBe((await v.adapter.stat(live))?.mtime);
		v.adapter.writeGate = null;
		g.release();
		await settle();
		const copies = (): string[] => [...v.adapter.files.keys()].filter((p) => p.startsWith(`.handwriting/${sid}.conflict-`) && !p.startsWith(`.handwriting/${sid}.conflict-external-`)).sort();
		const before = copies();
		show.draw(420, 300);
		await settle();
		await v.store.flush();
		await settle();
		expect(onDisk(v.adapter, sid), "precondition: the next stroke's save landed over the file taken").toContain("remote");
		expect(copies().filter((p) => !before.includes(p)), "the next save set the file taken aside as a conflict copy").toEqual([]);
		expect(v.notices, "no new screen text").toEqual([]);
	});

	it("a pair that cannot be written keeps every stroke on the deck and the baseline where it was; the next poll pairs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, remote);
		v.adapter.failWriteTimes = 1;
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		expect(await pollDeck(v, sid), "the poll held").toBe(false);
		expect(shownIds(deck), "no stroke left the deck").toEqual(["a", drawn].sort());
		expect(v.adapter.files.get(live), "the live file is untouched").toBe(remote);
		expect(await v.store.externallyChanged(sid), "the baseline did not move").toBe(true);
		expect(slidesReloadCandidate(), "the deck is still loaded and the poll's candidate").toBe(sid);
		expect(await pollDeck(v, sid), "the next poll reloaded").toBe(true);
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing.map((p) => legStrokes(v.adapter, p, sid)), "the next poll kept the deck's page").toEqual([["a", drawn].sort()]);
		expect(shownIds(deck), "then the deck shows the other device's file").toEqual(["a", "remote"]);
	});

	it("a third revision landing while the pair is written: no swap this poll, and the next poll pairs against the newest file", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const second = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		const third = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("third", 260, 180, pageOfSlide(0))]);
		v.adapter.externalWrite(live, second);
		const held = await withLegWriteHeld(v, () => pollDeck(v, sid), () => v.adapter.externalWrite(live, third));
		expect(held, "no swap this poll").toBe(false);
		expect(shownIds(deck), "the deck holds what it held").toEqual(["a", drawn].sort());
		expect(v.adapter.files.get(live), "the newest file is untouched").toBe(third);
		expect(await pollDeck(v, sid), "the next poll reloaded").toBe(true);
		const incoming = legs(v.adapter, sid).incoming.map((p) => v.adapter.files.get(p));
		expect(incoming, "a pair against the newest file is on disk").toContain(third);
		expect(shownIds(deck), "the deck shows the newest file").toEqual(["a", "third"]);
		expect(await v.store.externallyChanged(sid), "the baseline is the newest file").toBe(false);
	});

	it("a stroke drawn while the pair is written stays on the deck and reaches disk; the other device's file is kept", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, remote);
		const before = new Set(deckModel(deck).map((s) => s.id));
		const held = await withLegWriteHeld(v, () => pollDeck(v, sid), () => show.draw(520, 300));
		const late = deckModel(deck).map((s) => s.id).find((id) => !before.has(id));
		expect(late, "precondition: a stroke was drawn during the pair write").toBeDefined();
		expect(held, "no swap under a stroke drawn meanwhile").toBe(false);
		await settle();
		expect(shownIds(deck), "the deck holds its strokes and the late one").toEqual(["a", drawn, late!].sort());
		expect(filesHolding(v.adapter, late!).length, "the late stroke reached disk").toBeGreaterThan(0);
		expect(filesHolding(v.adapter, drawn).length, "the saved stroke is on disk").toBeGreaterThan(0);
		expect(filesHolding(v.adapter, "remote").length, "the other device's stroke is on disk").toBeGreaterThan(0);
	});

	it("a second poll while the pair is written starts nothing; the first poll's swap lands once", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, remote);
		let during: string | null | undefined;
		let second: Promise<boolean> | null = null;
		const first = await withLegWriteHeld(v, () => pollDeck(v, sid), () => {
			during = slidesReloadCandidate();
			second = pollDeck(v, sid);
		});
		expect(during, "the deck is not a poll's candidate while its pair is written").toBeNull();
		expect(await second, "the second poll reloaded nothing").toBe(false);
		expect(first, "the first poll reloaded the deck").toBe(true);
		const pair = legs(v.adapter, sid);
		expect([pair.outgoing.length, pair.incoming.length], "one pair on disk").toEqual([1, 1]);
		expect(legStrokes(v.adapter, pair.outgoing[0]!, sid), "-outgoing holds the deck's page").toEqual(["a", drawn].sort());
		expect(shownIds(deck), "the deck shows the other device's file").toEqual(["a", "remote"]);
		expect(slidesReloadCandidate(), "the deck takes polls again").toBe(sid);
	});

	it("the other device only added: no pair, and the deck shows its file", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const own = parsePage(v.adapter.files.get(live)!, sid).data.strokes;
		const added = serializePage({ ...parsePage(v.adapter.files.get(live)!, sid).data, strokes: [...own, stroke("remote", 200, 150, pageOfSlide(0))] });
		v.adapter.externalWrite(live, added);
		expect(await pollDeck(v, sid), "the poll reloaded").toBe(true);
		expect(legs(v.adapter, sid), "no pair for an add").toEqual({ outgoing: [], incoming: [] });
		expect(shownIds(deck), "the deck shows the file").toEqual(["a", drawn, "remote"].sort());
		expect(listForks(), "nothing listed").toEqual([]);
	});

	it("a stroke that went round the file once and is gone from the other device's file is kept in the pair", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const own = parsePage(v.adapter.files.get(live)!, sid).data;
		v.adapter.externalWrite(live, serializePage({ ...own, strokes: [...own.strokes, stroke("x", 50, 60, pageOfSlide(0))] }));
		expect(await pollDeck(v, sid), "precondition: a read that returned the deck's stroke").toBe(true);
		expect(legs(v.adapter, sid).outgoing, "precondition: no pair for that add").toEqual([]);
		await settle();
		expect(v.store.hasQueuedWrite(sid), "precondition: nothing queued").toBe(false);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("x", 50, 60, pageOfSlide(0))]));
		expect(await pollDeck(v, sid), "the poll reloaded").toBe(true);
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing.map((p) => legStrokes(v.adapter, p, sid)), "-outgoing holds the stroke the file dropped").toEqual([["a", drawn, "x"].sort()]);
		expect(shownIds(deck), "the deck shows the file").toEqual(["a", "x"]);
	});

	it("a newer build's file over a deck with a saved stroke: the copy first, then the lock and its words", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const newer = newerBytes(v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		v.adapter.externalWrite(live, newer);
		await pollDeck(v, sid);
		await settle();
		const pair = legs(v.adapter, sid);
		const facts = `legs [${[...pair.outgoing, ...pair.incoming].join(", ")}]; deck [${shownIds(deck).join(",")}]; notices [${v.notices.join(" | ")}]`;
		expect(pair.outgoing.map((p) => legStrokes(v.adapter, p, sid)), `-outgoing holds the deck's page: ${facts}`).toEqual([["a", drawn].sort()]);
		expect(pair.incoming.map((p) => v.adapter.files.get(p)), `-incoming is the newer file byte for byte: ${facts}`).toEqual([newer]);
		expect(v.adapter.files.get(live), "the newer file is untouched").toBe(newer);
		expect(v.notices, "the lock's words, as today").toEqual([NEWER_WORDS]);
		expect(shownIds(deck), "the deck shows the newer file's ink, as today").toEqual(["a", "remote"]);
		expect(listForks().map((f) => f.path), "the copy is listed by the deck's note").toEqual([DECK]);
	});

	it("a damaged file over a deck with a saved stroke: no pair, nothing leaves the deck, the words as today; the healed file pairs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		v.adapter.externalWrite(live, "{ not an ink file");
		await pollDeck(v, sid);
		await settle();
		expect(legs(v.adapter, sid), "no pair for a damaged file").toEqual({ outgoing: [], incoming: [] });
		expect(shownIds(deck), "nothing left the deck").toEqual(["a", drawn].sort());
		expect(v.notices, "the damaged words, as today").toEqual([DAMAGED_WORDS]);
		expect(v.adapter.files.get(live), "the damaged file is untouched").toBe("{ not an ink file");
		const healed = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, healed);
		expect(await pollDeck(v, sid), "the healed file is read").toBe(true);
		expect(legs(v.adapter, sid).outgoing.map((p) => legStrokes(v.adapter, p, sid)), "the healed file pairs first").toEqual([["a", drawn].sort()]);
		expect(shownIds(deck), "then the deck shows it").toEqual(["a", "remote"]);
	});

	it("a deck held on a damaged file, a stroke drawn while the healed file's pair is written: no swap this poll, and the next poll keeps that stroke in the pair", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		v.adapter.externalWrite(live, "{ not an ink file");
		await pollDeck(v, sid);
		await settle();
		expect(v.notices, "precondition: the deck is held on the damaged file").toEqual([DAMAGED_WORDS]);
		const healed = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, healed);
		const before = new Set(deckModel(deck).map((s) => s.id));
		const held = await withLegWriteHeld(v, () => pollDeck(v, sid), () => show.draw(520, 300));
		const late = deckModel(deck).map((s) => s.id).find((id) => !before.has(id));
		expect(late, "precondition: a stroke was drawn during the pair write").toBeDefined();
		expect(shownIds(deck), "the stroke drawn during the pair write left the deck").toEqual(["a", drawn, late!].sort());
		expect(held, "no swap under a stroke drawn meanwhile").toBe(false);
		await settle();
		if (slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid))) await reloadSlidesExternal(sid);
		const kept = legs(v.adapter, sid).outgoing.map((p) => legStrokes(v.adapter, p, sid));
		expect(kept.some((ids) => ids.includes(late!) && ids.includes(drawn)), "no pair holds the late stroke and the saved one").toBe(true);
	});

	it("a file damaged at the pair step and whole at the deck's read is paired before the read takes it", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, "{ half a file");
		expect(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "precondition: the poll admits the reload").toBe(true);
		// The sync finishes the file right after the pair step reads it (faked: the sync).
		const read = v.adapter.read.bind(v.adapter);
		let reads = 0;
		vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			const text = await read(p);
			if (p === live && reads++ === 0) v.adapter.externalWrite(live, remote);
			return text;
		});
		expect(await reloadSlidesExternal(sid), "the deck took the whole file").toBe(true);
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing.map((p) => legStrokes(v.adapter, p, sid)), "-outgoing holds the deck's page").toEqual([["a", drawn].sort()]);
		expect(pair.incoming.map((p) => v.adapter.files.get(p)), "-incoming is the whole file").toEqual([remote]);
		expect(shownIds(deck), "the deck shows the whole file").toEqual(["a", "remote"]);
		expect(v.notices, "no words").toEqual([]);
	});

	/** The first pair step reads a half-written file; the sync finishes it before the deck's own read; `second` runs at the second pair step. */
	function halfThenWhole(v: Vault, live: string, remote: string, second: { readThrows?: boolean; pairWriteFails?: boolean }) {
		const read = v.adapter.read.bind(v.adapter);
		const write = v.adapter.write.bind(v.adapter);
		const seen = { reads: 0, pairWriteFailed: false, readThrew: false };
		let armed = false;
		const readSpy = vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			if (p !== live) return read(p);
			const n = seen.reads++;
			if (n === 2 && second.readThrows) {
				seen.readThrew = true;
				throw new Error("the sync is replacing the file");
			}
			const text = await read(p);
			if (n === 0) v.adapter.externalWrite(live, remote);
			if (n === 1) armed = true;
			return text;
		});
		const writeSpy = vi.spyOn(v.adapter, "write").mockImplementation(async (p: string, data: string) => {
			if (armed && second.pairWriteFails && p.includes(".conflict-external-") && !seen.pairWriteFailed) {
				seen.pairWriteFailed = true;
				throw new Error("disk full");
			}
			return write(p, data);
		});
		return { seen, restore: (): void => { readSpy.mockRestore(); writeSpy.mockRestore(); } };
	}

	it("a file damaged at the pair step, whole at the deck's read, and the pair then cannot be written: nothing leaves the deck, the baseline stays, the next poll pairs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, "{ half a file");
		expect(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "precondition: the poll admits the reload").toBe(true);
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		const faults = halfThenWhole(v, live, remote, { pairWriteFails: true });
		expect(await reloadSlidesExternal(sid), "the deck held").toBe(false);
		faults.restore();
		expect(faults.seen.pairWriteFailed, "precondition: the second pair step's write was made and failed").toBe(true);
		expect(shownIds(deck), "no stroke left the deck").toEqual(["a", drawn].sort());
		expect(v.adapter.files.get(live), "the live file is untouched").toBe(remote);
		expect(await v.store.externallyChanged(sid), "the baseline did not move").toBe(true);
		expect(await pollDeck(v, sid), "the next poll reloaded").toBe(true);
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing.map((p) => legStrokes(v.adapter, p, sid)), "the next poll kept the deck's page").toEqual([["a", drawn].sort()]);
		expect(shownIds(deck), "then the deck shows the other device's file").toEqual(["a", "remote"]);
		await settle();
		expect(onDisk(v.adapter, sid)?.sort(), "the other device's strokes are still on disk").toEqual(["a", "remote"]);
	});

	it("a file damaged at the pair step, whole at the deck's read, and the second pair step's read throws: nothing leaves the deck, the baseline stays, the next poll pairs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, "{ half a file");
		expect(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "precondition: the poll admits the reload").toBe(true);
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		const faults = halfThenWhole(v, live, remote, { readThrows: true });
		const took = await reloadSlidesExternal(sid);
		faults.restore();
		expect(faults.seen.readThrew, "precondition: the second pair step's read was made and threw").toBe(true);
		expect(shownIds(deck), "a saved stroke left the deck with no pair on disk").toEqual(["a", drawn].sort());
		expect(took, "the deck held").toBe(false);
		expect(legs(v.adapter, sid).outgoing, "no pair yet").toEqual([]);
		expect(await v.store.externallyChanged(sid), "the baseline did not move").toBe(true);
		expect(await pollDeck(v, sid), "the next poll reloaded").toBe(true);
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing.map((p) => legStrokes(v.adapter, p, sid)), "the next poll kept the deck's page").toEqual([["a", drawn].sort()]);
		expect(shownIds(deck), "then the deck shows the other device's file").toEqual(["a", "remote"]);
	});

	it("a deck host without the pair methods reads as at the base", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid, live } = await deckWithSaved(v);
		const host = deck.host as { prepareExternalAdoption?: unknown; acceptExternalAdoption?: unknown };
		expect(typeof host.prepareExternalAdoption, "precondition: the production deck host has prepare").toBe("function");
		expect(typeof host.acceptExternalAdoption, "precondition: the production deck host has accept").toBe("function");
		delete host.prepareExternalAdoption;
		delete host.acceptExternalAdoption;
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		expect(await pollDeck(v, sid), "the poll reloaded").toBe(true);
		expect(legs(v.adapter, sid), "no pair without the methods").toEqual({ outgoing: [], incoming: [] });
		expect(shownIds(deck), "the read as at the base").toEqual(["a", "remote"]);
	});

	it("the store prepares a deck's file for the slides caller alone, and a newer build's file for no other caller", async () => {
		const v = vault({});
		const sid = slidesSidecarId(DECK_ID);
		const outgoing = { ...emptyPage(sid), surface: "slides" as const, strokes: [stroke("mine", 10, 10, pageOfSlide(0))] };
		v.adapter.externalWrite(sidecarPath(sid), v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0))]));
		expect((await v.store.prepareExternalAdoption(sid, outgoing)).kind, "a note caller refuses a deck's file").toBe("unavailable");
		expect((await v.store.prepareExternalAdoption(sid, outgoing, "pdf")).kind, "a PDF caller refuses a deck's file").toBe("unavailable");
		expect((await v.store.prepareExternalAdoption(sid, outgoing, "slides")).kind, "the slides caller prepares it").toBe("prepared");
		const note = emptyPage(NOTE_ID);
		note.surface = "inline";
		v.adapter.externalWrite(sidecarPath(NOTE_ID), newerBytes(v.inlineBytes(NOTE_ID, [noteStroke("n", 1, 1)])));
		const refused = await v.store.prepareExternalAdoption(NOTE_ID, note);
		expect(refused.kind === "unavailable" && refused.reason, "a note caller still refuses a newer build's file").toBe("incoming-unusable");
		v.adapter.externalWrite(sidecarPath(sid), newerBytes(v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0))])));
		const newer = await v.store.prepareExternalAdoption(sid, outgoing, "slides");
		expect(newer.kind === "prepared" && newer.prepared.futureVersion, "the slides caller is told the file is newer").toBe(READ_SCHEMA_VERSION + 1);
	});

	it("an incoming read that throws still throws for the note and PDF callers, and is a hold for the slides caller alone", async () => {
		const v = vault({});
		const note = { ...emptyPage(NOTE_ID), surface: "inline" as const, strokes: [noteStroke("mine", 10, 10)] };
		v.adapter.externalWrite(sidecarPath(NOTE_ID), v.inlineBytes(NOTE_ID, [noteStroke("n", 1, 1)]));
		const read = v.adapter.read.bind(v.adapter);
		vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			if (p === sidecarPath(NOTE_ID)) throw new Error("the sync is replacing the file");
			return read(p);
		});
		await expect(v.store.prepareExternalAdoption(NOTE_ID, note), "a note caller's thrown read was swallowed").rejects.toThrow("the sync is replacing the file");
		await expect(v.store.prepareExternalAdoption(NOTE_ID, note, "pdf"), "a PDF caller's thrown read was swallowed").rejects.toThrow("the sync is replacing the file");
		const held = await v.store.prepareExternalAdoption(NOTE_ID, note, "slides");
		expect(held.kind, "the slides caller holds on a thrown read").toBe("unavailable");
	});

	it("the conflicts tools on a deck's pair while the deck is open: listed by the note, keep mine refused, take the other keeps both legs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { sid, live } = await deckWithSaved(v);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		expect(await pollDeck(v, sid), "precondition: the poll paired and reloaded").toBe(true);
		await settle();
		const host = forkTools(v);
		const scanned = (await scanForForks(host, ".handwriting")).filter((f) => f.pageId === sid && !f.kept);
		expect(scanned, "a rescan finds the deck's pair").toHaveLength(1);
		expect((await describeFork(host, scanned[0]!)).path, "a rescanned pair is named by the deck's note").toBe(DECK);
		const [rec] = listForks();
		expect(rec?.path, "the live record names the deck's note").toBe(DECK);
		const refused = await applyForkDecision(host, rec!, "keep-mine");
		expect([refused.kind, refused.wrote, refused.stillListed], "keep mine is refused while the deck is open").toEqual(["refused", false, true]);
		expect(onDisk(v.adapter, sid)?.sort(), "the live file is untouched").toEqual(["a", "remote"]);
		const legsBefore = [...legs(v.adapter, sid).outgoing, ...legs(v.adapter, sid).incoming].map((p) => v.adapter.files.get(p));
		const taken = await applyForkDecision(host, scanned[0]!, "take-theirs");
		expect([taken.kind, taken.wrote], "take the other writes nothing").toEqual(["applied", false]);
		const resolved = [...v.adapter.files.keys()].filter((p) => p.startsWith(`.handwriting/${sid}.conflict-resolved-`)).sort();
		expect(resolved.map((p) => v.adapter.files.get(p)).sort(), "both legs stay on disk under the decided name").toEqual(legsBefore.sort());
		expect(onDisk(v.adapter, sid)?.sort(), "the live file is still the other device's").toEqual(["a", "remote"]);
	});

	it("keep mine on a deck's pair once the deck is closed writes the deck's page back and keeps both legs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { sid, live, drawn } = await deckWithSaved(v);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		expect(await pollDeck(v, sid), "precondition: the poll paired and reloaded").toBe(true);
		await settle();
		setSlidesInk(false);
		await settle();
		expect(slidesDeckHolds(sid), "precondition: the deck is closed").toBe(false);
		const legsBefore = [...legs(v.adapter, sid).outgoing, ...legs(v.adapter, sid).incoming].map((p) => v.adapter.files.get(p));
		const [rec] = listForks();
		const kept = await applyForkDecision(forkTools(v), rec!, "keep-mine");
		expect([kept.kind, kept.wrote], "keep mine writes the deck's page").toEqual(["applied", true]);
		const restored = parsePage(v.adapter.files.get(live)!, sid);
		expect([restored.data.surface, restored.data.strokes.map((s) => s.id).sort()], "the live file is the deck's page").toEqual(["slides", ["a", drawn].sort()]);
		const resolved = [...v.adapter.files.keys()].filter((p) => p.startsWith(`.handwriting/${sid}.conflict-resolved-`));
		expect(resolved.map((p) => v.adapter.files.get(p)).sort(), "both legs stay on disk under the decided name").toEqual(legsBefore.sort());
	});
});

describe("the word for the deck's own note, no lock ever on it: a held pair step owes nothing and writes nothing of this device's own", () => {
	/** The ids the deck shows that are not in `known`: the one stroke just drawn. */
	const newStroke = (deck: SlidesDeck, known: string[]): string | undefined => deckModel(deck).map((s) => s.id).find((id) => !known.includes(id));
	/** Copies the store's write guard set aside, not the pair's legs. */
	const conflictCopies = (v: Vault, sid: string): string[] =>
		[...v.adapter.files.keys()].filter((p) => p.startsWith(`.handwriting/${sid}.conflict-`) && !p.startsWith(`.handwriting/${sid}.conflict-external-`)).sort();

	it("the word comes while a stroke still waits to save: no pair of this device's own ink, and the stroke reaches the file", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, drawn } = await deckWithSaved(v);
		show.draw(520, 300);
		const late = newStroke(deck, ["a", drawn]);
		expect(late, "precondition: a stroke drawn").toBeDefined();
		expect(v.store.hasQueuedWrite(sid), "precondition: its save still waits").toBe(true);
		slidesNoteIdChanged(DECK);
		await settle();
		await v.store.flush();
		await settle();
		expect(legs(v.adapter, sid), "a pair of this device's own ink was written").toEqual({ outgoing: [], incoming: [] });
		expect(onDisk(v.adapter, sid)?.sort(), "the stroke did not reach the file").toEqual(["a", drawn, late!].sort());
		expect(shownIds(deck), "a stroke left the deck").toEqual(["a", drawn, late!].sort());
		expect(v.notices, "no new screen text").toEqual([]);
	});

	/**
	 * Another device's file lands and reads of it throw. One poll, then a stroke drawn (held, on no file), then a second
	 * poll. A lift's read gives its words at that second poll; a plain reload's says nothing.
	 */
	async function thrownPollsUnderNewStroke(v: Vault, deck: SlidesDeck, show: { draw(x: number, y: number): void }, sid: string, live: string, known: string[]) {
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		const read = v.adapter.read.bind(v.adapter);
		const reads = { throwing: true };
		vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			if (reads.throwing && p === live) throw new Error("EBUSY injected");
			return read(p);
		});
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		expect(slidesReloadCandidate(), "precondition: the deck takes the first poll").toBe(sid);
		expect(await reloadSlidesExternal(sid), "precondition: the first poll's read threw").toBe(false);
		show.draw(620, 340);
		const next = newStroke(deck, known);
		expect(next, "precondition: a stroke drawn after the thrown read").toBeDefined();
		await settle();
		expect(filesHolding(v.adapter, next!), "precondition: that stroke is held, on no file").toEqual([]);
		expect(slidesReloadCandidate(), "precondition: the deck takes the second poll").toBe(sid);
		expect(await reloadSlidesExternal(sid), "precondition: the second poll's read threw").toBe(false);
		return { next: next!, reads };
	}

	/** Reads go through again: the next poll lands, and the stroke held meanwhile is saved. */
	async function healedPollSaves(v: Vault, sid: string, held: { next: string; reads: { throwing: boolean } }): Promise<void> {
		held.reads.throwing = false;
		expect(slidesReloadCandidate(), "precondition: the deck takes the healed poll").toBe(sid);
		await reloadSlidesExternal(sid);
		await settle();
		await v.store.flush();
		await settle();
		expect(onDisk(v.adapter, sid), "the stroke held while reads threw did not reach the file").toContain(held.next);
		expect(v.notices, "no new screen text").toEqual([]);
	}

	it("the word held by a stroke still waiting to save owes no read: later poll reads that throw give no lift's words", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		show.draw(520, 300);
		const late = newStroke(deck, ["a", drawn]);
		expect(v.store.hasQueuedWrite(sid), "precondition: a stroke's save still waits").toBe(true);
		slidesNoteIdChanged(DECK);
		await settle();
		await v.store.flush();
		await settle();
		expect(onDisk(v.adapter, sid)?.sort(), "precondition: the waiting stroke saved").toEqual(["a", drawn, late!].sort());
		const held = await thrownPollsUnderNewStroke(v, deck, show, sid, live, ["a", drawn, late!]);
		expect(v.notices, "a thrown poll read gave a lift's words for a word that read nothing").toEqual([]);
		await healedPollSaves(v, sid, held);
	});

	it("the word's first pair step held, its pair not written: no read is owed, and later poll reads that throw give no lift's words", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		v.adapter.failWriteTimes = 1;
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		slidesNoteIdChanged(DECK);
		await settle();
		expect(v.adapter.failWriteTimes, "precondition: the pair's write was made and failed").toBe(0);
		expect(legs(v.adapter, sid), "precondition: no pair on disk").toEqual({ outgoing: [], incoming: [] });
		expect(shownIds(deck), "precondition: nothing left the deck").toEqual(["a", drawn].sort());
		const held = await thrownPollsUnderNewStroke(v, deck, show, sid, live, ["a", drawn]);
		expect(v.notices, "a thrown poll read gave a lift's words for a word that read nothing").toEqual([]);
		await healedPollSaves(v, sid, held);
	});

	it("the word's second pair step held after the deck's read: no read landed, and later poll reads that throw give no lift's words", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		const remote = v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		v.adapter.externalWrite(live, "{ half a file");
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		// The pair step reads the half file and the sync then finishes it; the deck's read takes it whole; the second pair step's write fails.
		const read = v.adapter.read.bind(v.adapter);
		const write = v.adapter.write.bind(v.adapter);
		let reads = 0;
		let failed = false;
		const readSpy = vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			const text = await read(p);
			if (p === live && reads++ === 0) v.adapter.externalWrite(live, remote);
			return text;
		});
		const writeSpy = vi.spyOn(v.adapter, "write").mockImplementation(async (p: string, data: string) => {
			if (p.includes(".conflict-external-") && !failed) {
				failed = true;
				throw new Error("disk full");
			}
			return write(p, data);
		});
		slidesNoteIdChanged(DECK);
		await settle();
		readSpy.mockRestore();
		writeSpy.mockRestore();
		expect(failed, "precondition: the second pair step's write was made and failed").toBe(true);
		expect(shownIds(deck), "precondition: nothing left the deck").toEqual(["a", drawn].sort());
		const held = await thrownPollsUnderNewStroke(v, deck, show, sid, live, ["a", drawn]);
		expect(v.notices, "a thrown poll read gave a lift's words for a word whose read was put off").toEqual([]);
		await healedPollSaves(v, sid, held);
	});

	it("a baseline a held poll kept does not outlive it: the word's held step on this device's later save leaves that save the baseline, and the next stroke saves with no conflict copy", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		v.adapter.failWriteTimes = 1;
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		expect(await pollDeck(v, sid), "precondition: the poll held, its pair not written").toBe(false);
		show.draw(520, 300);
		const late = newStroke(deck, ["a", drawn]);
		await settle();
		await v.store.flush();
		await settle();
		expect(onDisk(v.adapter, sid), "precondition: this device's save landed").toContain(late);
		expect(await v.store.externallyChanged(sid), "precondition: the baseline is this device's save").toBe(false);
		const copies = conflictCopies(v, sid);
		// The word's pair step reads the file while a stroke is drawn, and that read throws: the step holds, with no read.
		const g = gate();
		const read = v.adapter.read.bind(v.adapter);
		let entered = false;
		vi.spyOn(v.adapter, "read").mockImplementation(async (p: string) => {
			if (!entered && p === live) {
				entered = true;
				await g.promise;
				throw new Error("EBUSY injected");
			}
			return read(p);
		});
		slidesNoteIdChanged(DECK);
		for (let i = 0; i < 50 && !entered; i++) await drainMicrotasks();
		expect(entered, "precondition: the word's pair step is reading").toBe(true);
		show.draw(620, 340);
		const next = newStroke(deck, ["a", drawn, late!]);
		expect(next, "precondition: a stroke drawn while the step reads").toBeDefined();
		g.release();
		await settle();
		await v.store.flush();
		await settle();
		expect(onDisk(v.adapter, sid), "precondition: the next stroke reached the file").toContain(next);
		expect(conflictCopies(v, sid).filter((p) => !copies.includes(p)), "this device's own save was set aside as another device's file").toEqual([]);
	});

	/** A deck that drew nothing, on the file's one stroke; then the id's Slides file is gone (faked: this session's move of another note's files took it). */
	async function cleanDeckFileTaken(v: Vault) {
		const sid = slidesSidecarId(DECK_ID);
		v.adapter.externalWrite(sidecarPath(sid), v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0))]));
		const { deck, show } = await v.present(DECK);
		expect(shownIds(deck), "precondition: the deck shows the file's stroke and drew nothing").toEqual(["a"]);
		await v.adapter.remove(sidecarPath(sid));
		expect(onDisk(v.adapter, sid), "precondition: no Slides file under the id").toBeNull();
		return { deck, show, sid };
	}

	it("pin: the word for a note whose Slides file was moved away, on a quiet deck: the deck saves what it shows under the id", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, sid } = await cleanDeckFileTaken(v);
		slidesNoteIdChanged(DECK, false, undefined, true, true);
		await settle();
		await v.store.flush();
		await settle();
		expect(shownIds(deck), "a stroke left the deck").toEqual(["a"]);
		expect(onDisk(v.adapter, sid), "the deck's ink is in no file under its note's id").toEqual(["a"]);
		expect(v.notices, "no new screen text").toEqual([]);
	});

	it("the word for a note whose Slides file was moved away comes with the eraser down on bare slide: the deck still saves what it shows under the id", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid } = await cleanDeckFileTaken(v);
		let candidate: string | null = "not asked";
		show.erase(700, 500, 560, () => {
			candidate = slidesReloadCandidate();
			slidesNoteIdChanged(DECK, false, undefined, true, true);
		});
		expect(candidate, "precondition: the eraser was down when the word came, so the deck was no poll's candidate").toBeNull();
		await settle();
		await v.store.flush();
		await settle();
		expect(shownIds(deck), "precondition: the eraser took nothing").toEqual(["a"]);
		expect(onDisk(v.adapter, sid), "the deck's ink is in no file under its note's id").toEqual(["a"]);
		expect(v.notices, "no new screen text").toEqual([]);
	});

	it("pin: any other word that comes with the eraser down while another device's file sits there reads nothing: no saved stroke leaves the deck, and the next poll pairs", async () => {
		const v = vault({ [DECK]: DECK_ID });
		const { deck, show, sid, live, drawn } = await deckWithSaved(v);
		v.adapter.externalWrite(live, v.slidesBytes(DECK_ID, [stroke("a", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]));
		let candidate: string | null = "not asked";
		show.erase(700, 500, 560, () => {
			candidate = slidesReloadCandidate();
			slidesNoteIdChanged(DECK);
		});
		expect(candidate, "precondition: the eraser was down when the word came").toBeNull();
		await settle();
		expect(shownIds(deck), "a saved stroke left the deck with no pair on disk").toEqual(["a", drawn].sort());
		expect(legs(v.adapter, sid), "the held word wrote a pair").toEqual({ outgoing: [], incoming: [] });
		expect(await pollDeck(v, sid), "precondition: the next poll reloads").toBe(true);
		await settle();
		const pair = legs(v.adapter, sid);
		expect(pair.outgoing, "the poll wrote no pair").toHaveLength(1);
		expect(legStrokes(v.adapter, pair.outgoing[0]!, sid), "the pair's own leg lacks the saved stroke").toContain(drawn);
		expect(shownIds(deck), "the deck does not show the other device's file").toEqual(["a", "remote"]);
	});
});

/** The conflicts tools' host, as RegisterCommands builds it, on this vault. */
function forkTools(v: Vault) {
	const plugin = v.plugin as unknown as { notePathFor(pageId: string): string | null };
	return forkHostFor({
		adapter: {
			read: (p) => v.adapter.read(p),
			stat: (p) => v.adapter.stat(p),
			rename: (a, b) => v.adapter.rename(a, b),
			list: async (folder) => ({ files: [...v.adapter.files.keys()].filter((p) => p.startsWith(`${folder}/`)) }),
		},
		store: v.store,
		pathForNote: (pageId) => plugin.notePathFor(pageId),
		deckHolds: (pageId) => slidesDeckHolds(pageId),
	});
}
