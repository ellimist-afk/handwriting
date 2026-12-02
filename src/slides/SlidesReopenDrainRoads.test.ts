/** Measure: a presentation closed with ink waiting and opened again, while another device's ink file arrives; is that device's stroke still on disk. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { PageStore, contentStamp } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SlidesDeck, pageOfSlide, reloadSlidesExternal, scanForSlides, sectionHashes, setSlidesInk, slidesReloadCandidate, slidesSidecarId } from "./SlidesInkSurface";
import { setPenToolsMode, resetPenToolsForTest } from "../inline/PenToolsMode";
import { setEraserWholeStrokes } from "../inline/InkOverlayToolState";
import { type InkPoint, type InkStroke, computeBBox } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { resetForks } from "../persistence/ForkResolution";

const noticeLog = vi.hoisted(() => [] as string[]);
vi.mock("../view/Notices", async (original) => ({
	...(await original<typeof import("../view/Notices")>()),
	blockNotice: (m: string) => void noticeLog.push(m),
}));

const DECK = "Deck.md";
const DECK_ID = "deck-reopen-drain-roads";
const DECK_SOURCE = "slide 0\n\n---\n\nslide 1\n\n---\n\nslide 2";
const sidecarPath = (id: string): string => `.handwriting/${id}.json`;

let createdAt = 1_757_800_000_000;
function stroke(id: string, x0: number, y0: number, page: number): InkStroke {
	const points: InkPoint[] = Array.from({ length: 12 }, (_, i) => ({ x: x0 + i * 1.5, y: y0 + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e2a3b", width: 2.2, points, bbox: computeBBox(points, 4.4), createdAt: createdAt++, page };
}

function onDisk(adapter: FakeAdapter, id: string): string[] | null {
	const text = adapter.files.get(sidecarPath(id));
	if (text === undefined) return null;
	const parsed = parsePage(text, id);
	expect(parsed.damaged, `ink file ${id} did not parse`).toBeFalsy();
	return parsed.data.strokes.map((s) => s.id).sort();
}

async function drainMicrotasks(): Promise<void> {
	for (let i = 0; i < 400; i++) await Promise.resolve();
}

/** A step the row needs did not happen: the row did not reach its road. */
function reach(ok: boolean, what: string): void {
	if (!ok) throw new Error(`ROAD NOT REACHED: ${what}`);
}

// ---- a minimal presentation DOM (as in SlidesReloadNoPairKeepsBaseline.test.ts) ----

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
function presentation(sections = 3, doc = new FakeDoc()) {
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

function ids(deck: SlidesDeck): string[] {
	return [...(deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes.values()].flat().map((s) => s.id).sort();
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

// ---- one deck note, the real plugin's Slides host (startSlidesInk), the plugin's inline host wiring ----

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
		manifest: { version: "slides-reopen-drain-roads-test" },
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

/** Close the presentation and open it again on the same note: the old container leaves, a new one comes, the controller scans. */
async function closeAndReopen(show: ReturnType<typeof presentation>) {
	show.doc.container!.isConnected = false;
	const again = presentation(3, show.doc);
	scanForSlides();
	await drainMicrotasks();
	return { deck: liveDeck(), show: again };
}

/** Every ink file on disk that holds stroke `id`, its own strokes or a nested capture, by raw text. */
function filesHolding(adapter: FakeAdapter, id: string): string[] {
	return [...adapter.files.entries()].filter(([p, text]) => p.startsWith(".handwriting/") && text.includes(`"${id}"`)).map(([p]) => p).sort();
}

function inkFiles(adapter: FakeAdapter): string[] {
	return [...adapter.files.keys()].filter((p) => p.startsWith(".handwriting/")).sort();
}

/** Each ink file on disk with the strokes it holds, long ids given short names. */
function inkMap(adapter: FakeAdapter, named: Record<string, string>): string {
	return inkFiles(adapter).map((p) => {
		const parsed = parsePage(adapter.files.get(p)!, p.slice(".handwriting/".length, -".json".length));
		const held = parsed.data.strokes.map((s) => named[s.id] ?? s.id).sort().join(",");
		return `${p.slice(".handwriting/".length)} {${held}}${parsed.damaged ? " DAMAGED" : ""}`;
	}).join("; ");
}

async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2_000);
	await drainMicrotasks();
}

/** A slow disk read: the store reads at the call, the deck gets the answer when the row lets it go (while `hold` is on). */
function heldReads(v: Vault, sid: string) {
	const r = { hold: false, reads: [] as Array<{ release: () => void; saw: string[] }> };
	const load = v.store.load.bind(v.store);
	vi.spyOn(v.store, "load").mockImplementation(async (...args: Parameters<PageStore["load"]>) => {
		const answer = load(...args);
		if (args[0] !== sid || !r.hold) return answer;
		let release!: () => void;
		const gate = new Promise<void>((yes) => { release = yes; });
		const entry = { release, saw: [] as string[] };
		r.reads.push(entry);
		const got = await answer;
		entry.saw = got?.data.strokes.map((s) => s.id).sort() ?? [];
		await gate;
		return got;
	});
	return r;
}

/** Names for the files' content stamps, so a baseline reads as the file it sits on. */
function stampNames() {
	const names = new Map<string, string>();
	return {
		add(label: string, text: string): void { names.set(contentStamp(text), label); },
		of(stamp: string | undefined): string { return stamp === undefined ? "none" : (names.get(stamp) ?? `other:${stamp.slice(0, 8)}`); },
	};
}

/**
 * Each pair step's look, the one after its path resolves, answers "no file" while the file stands (faked as in
 * SlidesReloadNoPairKeepsBaseline.test.ts). Each step is logged with the baseline when it was called and when it ended.
 */
function blindPairLooks(v: Vault, sid: string, live: string, names: ReturnType<typeof stampNames>) {
	const steps: Array<{ again: boolean; at: string; after: string; kind: string }> = [];
	let looks = 0;
	let stepping = 0;
	let blindNext = false;
	const baseline = (): string => names.of(v.store.knownHash.get(sid));
	const prepare = v.store.prepareExternalAdoption.bind(v.store);
	vi.spyOn(v.store, "prepareExternalAdoption").mockImplementation(async (...args: Parameters<PageStore["prepareExternalAdoption"]>) => {
		const step = { again: args[3] === true, at: baseline(), after: "", kind: "" };
		steps.push(step);
		stepping++;
		try {
			const prep = await prepare(...args);
			step.kind = prep.kind;
			return prep;
		} finally {
			stepping--;
			blindNext = false;
			step.after = baseline();
		}
	});
	const resolve = v.store.resolvePath.bind(v.store);
	vi.spyOn(v.store, "resolvePath").mockImplementation(async (id: string) => {
		const path = await resolve(id);
		if (stepping > 0 && id === sid && path === live) blindNext = true;
		return path;
	});
	const exists = v.adapter.exists.bind(v.adapter);
	vi.spyOn(v.adapter, "exists").mockImplementation(async (p: string) => {
		if (blindNext && p === live && v.adapter.files.has(live)) {
			blindNext = false;
			looks++;
			return false;
		}
		return exists(p);
	});
	return { steps, looks: () => looks };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
	vi.spyOn(console, "debug").mockImplementation(() => undefined);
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

describe("a presentation closed with ink waiting and opened again, while another device's ink file arrives", () => {
	it("road A: the closed presentation's write lands while the new one's read sits on the other device's file; after the new one saves, is that device's stroke on disk", async () => {
		const v = vault();
		const sid = slidesSidecarId(DECK_ID);
		const live = sidecarPath(sid);
		const names = stampNames();
		const h0 = v.slidesBytes([stroke("x", 100, 100, pageOfSlide(0))]);
		names.add("H0 (x)", h0);
		v.adapter.externalWrite(live, h0);
		const reads = heldReads(v, sid);
		reads.hold = true;

		// Presentation A opens; its first read is slow. One stroke is drawn on it and waits behind that read.
		const { deck: a, show } = await v.present();
		reach(reads.reads.length === 1, "A's first read is made and held");
		show.draw(320, 260);
		const drawnA = ids(a).find((id) => id !== "x");
		reach(drawnA !== undefined && a.saveAfterLoad, "A's stroke waits behind its read");

		// Closed and opened again at once: B. A's write stays parked on its read.
		const opened = await closeAndReopen(show);
		const b = opened.deck;
		reach(b !== a && a.disposed && a.teardownDrain !== null && !a.stale(), "A is closed, its write parked, and it is draining");
		reach(reads.reads.length === 2, "B's first read is made");
		reads.reads[1]!.release();
		await drainMicrotasks();
		reach(ids(b).join(",") === "x", `B loaded x (B holds [${ids(b).join(",")}])`);

		// The other device's file lands: x and its stroke "remote", without A's stroke.
		const f1 = v.slidesBytes([stroke("x", 100, 100, pageOfSlide(0)), stroke("remote", 200, 150, pageOfSlide(0))]);
		names.add("F1 (x, remote)", f1);
		v.adapter.externalWrite(live, f1);
		reach(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "B's poll admits the reload");

		// B's poll: its first look sees no file (faked), then its read lands on F1, held before its second step.
		const blind = blindPairLooks(v, sid, live, names);
		const tookB = reloadSlidesExternal(sid);
		await drainMicrotasks();
		reach(blind.steps.length === 1 && !blind.steps[0]!.again && blind.looks() === 1, `B's first pair step ran with its look blind (steps ${JSON.stringify(blind.steps)})`);
		reach(reads.reads.length === 3 && reads.reads[2]!.saw.join(",") === "remote,x", "B's read is made on F1 and held");
		const baselineInWindow = names.of(v.store.knownHash.get(sid));
		reach(baselineInWindow === "F1 (x, remote)" && v.adapter.files.get(live) === f1, `in the window the baseline sits on F1 and F1 is on disk (baseline ${baselineInWindow})`);

		// A's read lands; its parked write runs before B's second step.
		const drainA = a.teardownDrain!;
		reads.reads[0]!.release();
		await drainA;
		await drainMicrotasks();
		const aWrite = v.adapter.files.get(live);
		if (aWrite !== undefined) names.add("A's write", aWrite);
		const afterDrain = onDisk(v.adapter, sid);
		const keptAfterDrain = filesHolding(v.adapter, "remote");
		const inkAfterDrain = inkMap(v.adapter, { [drawnA!]: "A-stroke" });
		reach(afterDrain !== null && afterDrain.includes(drawnA!), `A's parked write landed (live file [${afterDrain?.join(",")}])`);

		// B's read goes on to its second step; then B draws one more stroke and it saves.
		reads.reads[2]!.release();
		const took = await tookB;
		await settle();
		reach(blind.steps.length === 2 && blind.steps[1]!.again, `B's second pair step ran (steps ${JSON.stringify(blind.steps)})`);
		opened.show.draw(520, 300);
		await settle();
		await v.store.flush();
		await settle();
		const late = ids(b).find((id) => id !== "x" && id !== drawnA && id !== "remote");
		reach(late !== undefined && (onDisk(v.adapter, sid) ?? []).includes(late), "B's own later stroke saved");

		const kept = filesHolding(v.adapter, "remote");
		const facts = `ROAD-A FACTS: A drawn ${drawnA}; B later ${late}; B took the reload ${took}; ` +
			`pair steps ${JSON.stringify(blind.steps)}; blind looks ${blind.looks()}; baseline in the window ${baselineInWindow}; ` +
			`after A's write: live [${afterDrain?.join(",")}], files holding remote [${keptAfterDrain.join(", ")}], ink ${inkAfterDrain}; ` +
			`end: ink ${inkMap(v.adapter, { [drawnA!]: "A-stroke", [late!]: "B-later" })}; ` +
			`live [${onDisk(v.adapter, sid)?.join(",")}], B holds [${ids(b).join(",")}], files holding remote [${kept.join(", ")}], ` +
			`conflict copies [${inkFiles(v.adapter).filter((p) => p.includes(".conflict-")).join(", ")}], ink files [${inkFiles(v.adapter).join(", ")}], ` +
			`notices ${JSON.stringify(v.notices)}`;
		console.log(facts);
		expect(kept.length, `RESULT road A: the other device's stroke "remote" is on no file on disk. ${facts}`).toBeGreaterThan(0);
	});

	it("road B: the new presentation's first pair step takes the closed one's held baseline; after the new one saves, is the other device's newer stroke on disk", async () => {
		const v = vault();
		const sid = slidesSidecarId(DECK_ID);
		const live = sidecarPath(sid);
		const names = stampNames();
		const h0 = v.slidesBytes([stroke("x", 100, 100, pageOfSlide(0))]);
		names.add("H0 (x)", h0);
		v.adapter.externalWrite(live, h0);
		const reads = heldReads(v, sid);

		// Presentation A opens and loads x.
		const { deck: a, show } = await v.present();
		await settle();
		reach(ids(a).join(",") === "x" && a.loaded, `A loaded x (A holds [${ids(a).join(",")}])`);

		// The other device's file F1 lands; A's poll: first look blind (faked), A holds the baseline, A's read on F1 is slow.
		const f1 = v.slidesBytes([stroke("x", 100, 100, pageOfSlide(0)), stroke("r1", 200, 150, pageOfSlide(0))]);
		names.add("F1 (x, r1)", f1);
		v.adapter.externalWrite(live, f1);
		reach(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "A's poll admits the reload");
		const blind = blindPairLooks(v, sid, live, names);
		reads.hold = true;
		const tookA = reloadSlidesExternal(sid);
		await drainMicrotasks();
		reach(blind.steps.length === 1 && !blind.steps[0]!.again, `A's first pair step ran (steps ${JSON.stringify(blind.steps)})`);
		reach(reads.reads.length === 1, "A's read is made and held");

		// One stroke is drawn on A while its read is out, and the presentation is closed and opened again: B.
		show.draw(320, 260);
		const drawnA = ids(a).find((id) => id !== "x");
		reach(drawnA !== undefined && a.saveAfterLoad, "A's stroke waits behind its reload's read");
		const opened = await closeAndReopen(show);
		const b = opened.deck;
		reach(b !== a && a.disposed && a.teardownDrain !== null && !a.stale(), "A is closed mid-reload, its write parked, and it is draining");
		reach(reads.reads.length === 2, "B's first read is made");
		reads.reads[1]!.release();
		await drainMicrotasks();
		reach(ids(b).join(",") === "r1,x", `B loaded F1 (B holds [${ids(b).join(",")}])`);

		// The file changes once more: F2 adds r2. B's poll: first look blind (faked), B's read on F2 is slow.
		const f2 = v.slidesBytes([stroke("x", 100, 100, pageOfSlide(0)), stroke("r1", 200, 150, pageOfSlide(0)), stroke("r2", 260, 180, pageOfSlide(0))]);
		names.add("F2 (x, r1, r2)", f2);
		v.adapter.externalWrite(live, f2);
		reach(slidesReloadCandidate() === sid && (await v.store.externallyChanged(sid)) && !v.store.hasQueuedWrite(sid), "B's poll admits the reload");
		const tookB = reloadSlidesExternal(sid);
		await drainMicrotasks();
		reach(blind.steps.length === 2 && !blind.steps[1]!.again, `B's first pair step ran between A's two (steps ${JSON.stringify(blind.steps)})`);
		reach(reads.reads.length === 3 && reads.reads[2]!.saw.join(",") === "r1,r2,x", "B's read is made on F2 and held");

		// A's read lands: A's second step runs between B's two steps, then A's parked write.
		const drainA = a.teardownDrain!;
		reads.reads[0]!.release();
		await tookA;
		await drainA;
		await drainMicrotasks();
		const aWrite = v.adapter.files.get(live);
		if (aWrite !== undefined) names.add("A's write", aWrite);
		reach(blind.steps.length === 3 && blind.steps[2]!.again, `A's second pair step ran (steps ${JSON.stringify(blind.steps)})`);
		const afterDrain = onDisk(v.adapter, sid);
		const keptAfterDrain = filesHolding(v.adapter, "r2");
		const inkAfterDrain = inkMap(v.adapter, { [drawnA!]: "A-stroke" });
		const crossTake = blind.steps[2]!.after;

		// B's read goes on to its second step; then B draws one more stroke and it saves.
		reads.reads[2]!.release();
		const took = await tookB;
		await settle();
		reach(blind.steps.length === 4 && blind.steps[3]!.again, `B's second pair step ran (steps ${JSON.stringify(blind.steps)})`);
		const bSecond = blind.steps[3]!;
		opened.show.draw(520, 300);
		await settle();
		await v.store.flush();
		await settle();
		const late = ids(b).find((id) => !["x", "r1", "r2", drawnA].includes(id));
		reach(late !== undefined && (onDisk(v.adapter, sid) ?? []).includes(late), "B's own later stroke saved");

		const kept = filesHolding(v.adapter, "r2");
		const facts = `ROAD-B FACTS: A drawn ${drawnA}; B later ${late}; B took the reload ${took}; ` +
			`pair steps (A1, B1, A2, B2) ${JSON.stringify(blind.steps)}; blind looks ${blind.looks()}; ` +
			`A's second step left the baseline on ${crossTake} (A's own hold was H0 (x)); B's second step baseline ${bSecond.at} -> ${bSecond.after}; ` +
			`after A's write: live [${afterDrain?.join(",")}], files holding r2 [${keptAfterDrain.join(", ")}], ink ${inkAfterDrain}; ` +
			`end: ink ${inkMap(v.adapter, { [drawnA!]: "A-stroke", [late!]: "B-later" })}; ` +
			`live [${onDisk(v.adapter, sid)?.join(",")}], B holds [${ids(b).join(",")}], files holding r2 [${kept.join(", ")}], ` +
			`conflict copies [${inkFiles(v.adapter).filter((p) => p.includes(".conflict-")).join(", ")}], ink files [${inkFiles(v.adapter).join(", ")}], ` +
			`notices ${JSON.stringify(v.notices)}`;
		console.log(facts);
		expect(kept.length, `RESULT road B: the other device's newer stroke "r2" is on no file on disk. ${facts}`).toBeGreaterThan(0);
	});
});
