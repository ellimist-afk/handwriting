/**
 * Closing the desktop app while a presentation is held after a damaged reload, with ink drawn under the hold: the quit
 * takes one look at its ink file, as a close does. Driven through the real quit wiring (onloadFlushAndForeground's
 * "quit" handler and a double of Obsidian's task list, as QuitFlush.test.ts) with the real slides half: the
 * controller's own deck over a real PageStore and the production poll; fake adapter and DOM. Substituted: inline ink's
 * settle and parked answer, the PDF store, the settings flush.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { SlidesDeck, type SlidesInkHost, setSlidesInk, slidesReloadCandidate, slidesSidecarId } from "./SlidesInkSurface";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { installLiveReloadPoll } from "../testUtils/LiveReloadTestHarness";
import { resetTipModeForTest } from "../inline/TipMode";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const PAGE_ID = "note-1";
const SIDECAR = slidesSidecarId(PAGE_ID);
const LIVE = `.handwriting/${SIDECAR}.json`;
const SOURCE = "slide 0\n\n---\n\nslide 1";
const DAMAGE_TEXT = "Handwriting: this presentation's ink file could not be read, so new ink is not being saved.";
const BAD = '{"schemaVersion":1,"pageId":"' + SIDECAR + '","strokes":[';
const CAP_MS = 3000;

/** How the rig's host answers "is the file there". */
type Answer = "store" | "throws" | "none" | "hangs";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#123456",
		width: 2,
		page: 1,
		points: [
			{ x: 10, y: 10, pressure: 0.5, t: 0 },
			{ x: 40, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: 10, y: 10, width: 30, height: 10 },
		createdAt: 0,
	} as InkStroke;
}

function sound(...ids: string[]): string {
	const page = { ...emptyPage(SIDECAR), surface: "slides" as const, coordSpace: "slide-logical" };
	page.strokes = ids.map(stroke);
	return serializePage(page);
}

type Rig = {
	fake: FakeAdapter;
	store: PageStore;
	deck: SlidesDeck;
	reveal: FakeEl;
	doc: FakeDoc;
	notices: string[];
	loads: string[];
	asks: string[];
	pollErrors: unknown[][];
	/** Pair steps entered (the prepare half called). */
	prepares: number;
	pollFor(seconds: number): Promise<void>;
};

/** The controller is on for this test; afterEach turns it off. */
let controllerOn = false;
/** Asks the "hangs" host has not answered; afterEach answers them "there". */
const hung: Array<() => void> = [];
let hangsReleased = false;

/** The deck the controller made; found as the live-reload poll finds it. */
function controllerDeck(): SlidesDeck {
	let found: SlidesDeck | null = null;
	const spy = vi.spyOn(SlidesDeck.prototype, "reloadCandidateSidecarId").mockImplementation(function (this: SlidesDeck) {
		found = this;
		return null;
	});
	slidesReloadCandidate();
	spy.mockRestore();
	if (!found) throw new Error("the controller made no deck");
	return found;
}

/** The app's own deck: made by the controller over the rig's store, then the production poll. */
async function mount(bytes: string, answer: Answer): Promise<Rig> {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	fake.externalWrite(LIVE, bytes);
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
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
	for (let i = 0; i < 2; i++) {
		const s = new FakeEl("section", doc);
		s.textContent = `slide ${i}`;
		if (i === 0) s.classes.add("present");
		slides.children.push(s);
	}
	(container as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
		sel === ".reveal" ? reveal : null;
	(reveal as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
		sel === ".slides" ? slides : null;
	(container as unknown as { isConnected: boolean }).isConnected = true;
	doc.container = container;
	const notices: string[] = [];
	const loads: string[] = [];
	const asks: string[] = [];
	const pair = { prepares: 0 };
	const host: SlidesInkHost = {
		activeFilePath: () => "Deck.md",
		readSource: async () => SOURCE,
		readPageId: () => PAGE_ID,
		claimId: async (_path, proposed) => ({ pageId: proposed }),
		newPageId: () => PAGE_ID,
		loadSidecar: (id, options) => {
			loads.push(id);
			return store.load(id, options);
		},
		scheduleSidecar: (id, page) => store.schedule(id, page),
		hasQueuedSidecar: (id) => store.hasQueuedWrite(id),
		prepareExternalAdoption: (id, outgoing, again) => {
			pair.prepares++;
			return store.prepareExternalAdoption(id, outgoing, "slides", again);
		},
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		saveSidecarNow: (id, page) => store.saveNow(id, page),
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: (message) => void notices.push(message),
		buildId: "slides-quit-look",
	};
	if (answer === "store") {
		host.sidecarThere = async (id) => {
			asks.push(id);
			return (await store.resolveFor(id)).found;
		};
	} else if (answer === "throws") {
		host.sidecarThere = async (id) => {
			asks.push(id);
			throw new Error("stat failed");
		};
	} else if (answer === "hangs") {
		host.sidecarThere = (id) => {
			asks.push(id);
			if (hangsReleased) return Promise.resolve(true);
			return new Promise<boolean>((resolve) => void hung.push(() => resolve(true)));
		};
	}
	vi.stubGlobal("document", doc);
	controllerOn = true;
	setSlidesInk(true, host);
	const deck = controllerDeck();
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);

	let fireTick: () => void = () => {
		throw new Error("the poll registered no interval");
	};
	let pending: Promise<void> = Promise.resolve();
	const pollErrors: unknown[][] = [];
	installLiveReloadPoll.call(
		{ store, pdfInk: new Map(), pdfIds: new Map(), pollStats: { ticks: 0, hidden: 0, spaced: 0, checks: 0 }, registerInterval: (handle: number) => handle },
		{
			setInterval(fn: () => void) {
				fireTick = fn;
				return 1;
			},
		},
		{ hidden: false },
		(promise: Promise<void>) => {
			pending = promise.catch((e: unknown) => {
				pollErrors.push([e]);
			});
		},
		() => [],
		{},
		() => {},
		() => {},
		() => deck.reloadCandidateSidecarId(),
		(id: string) => deck.reloadExternal(id),
		{ error: (...args: unknown[]) => pollErrors.push(args) },
		() => () => true
	);
	/** One poll tick per simulated second. */
	async function pollFor(seconds: number): Promise<void> {
		for (let i = 0; i < seconds; i++) {
			await vi.advanceTimersByTimeAsync(1000);
			fireTick();
			await pending;
			for (let j = 0; j < 20; j++) await vi.advanceTimersByTimeAsync(0);
		}
	}
	return {
		fake, store, deck, reveal, doc, notices, loads, asks, pollErrors, pollFor,
		get prepares() { return pair.prepares; },
	};
}

/** Obsidian's Tasks: add calls the callback at once and keeps its promise; promise waits on all of them, no timeout. */
class TasksDouble {
	readonly list: Promise<unknown>[] = [];
	add(callback: () => Promise<unknown>): void {
		this.list.push(callback());
	}
	promise(): Promise<unknown[]> {
		return Promise.all(this.list);
	}
}

type Handler = (...args: unknown[]) => unknown;

/** The plugin's real quit wiring over the rig's store; the returned call triggers "quit" as Obsidian's quit hook does. */
function quitWiring(store: PageStore, flushSettings: () => Promise<void> = async () => {}): () => TasksDouble {
	const handlers = new Map<string, Handler[]>();
	const workspace = {
		on(name: string, callback: Handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), callback]);
			return { name, callback };
		},
		onLayoutReady() {},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { workspace },
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		flushSettings,
		registerEvent: () => {},
		registerDomEvent: () => {},
		register: () => {},
	});
	plugin.onloadFlushAndForeground();
	return () => {
		const tasks = new TasksDouble();
		for (const h of handlers.get("quit") ?? []) h(tasks);
		return tasks;
	};
}

type QuitEnd = {
	/** Tasks the quit added. */
	tasks: number;
	ended: boolean;
	rejected: boolean;
	/** Simulated ms from the quit to the tasks settling (10 ms steps), or -1 when they had not by 6 s. */
	endedAt: number;
	/** The live file the moment the tasks settled. */
	diskAtEnd: string[] | "damaged" | null;
	writesAtEnd: number;
};

/** Triggers the quit, then runs time in 10 ms steps until every task settles (6 s at most); the disk is read then. */
async function runQuit(rig: Rig, quit: () => TasksDouble): Promise<QuitEnd> {
	const tasks = quit();
	const state = { ended: false, rejected: false };
	tasks.promise().then(
		() => void (state.ended = true),
		() => void (state.rejected = true)
	);
	let elapsed = 0;
	await vi.advanceTimersByTimeAsync(0);
	while (!state.ended && !state.rejected && elapsed < 6000) {
		await vi.advanceTimersByTimeAsync(10);
		elapsed += 10;
	}
	const done = state.ended || state.rejected;
	return {
		tasks: tasks.list.length,
		ended: state.ended,
		rejected: state.rejected,
		endedAt: done ? elapsed : -1,
		diskAtEnd: diskState(rig),
		writesAtEnd: rig.fake.writes().length,
	};
}

let time = 0;

/** Dispatches one pen event on slide 0. */
function pen(rig: Rig, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number): void {
	rig.reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons: type === "pointerup" ? 0 : 1, button: 0,
		clientX: x, clientY: y, pressure: type === "pointerup" ? 0 : 0.5, timeStamp: (time += 20), preventDefault: () => {}, stopPropagation: () => {} });
}

/** One whole pen stroke on slide 0; returns its id. */
function draw(rig: Rig, at = 200): string {
	pen(rig, "pointerdown", at, at);
	pen(rig, "pointermove", at + 30, at + 20);
	pen(rig, "pointermove", at + 60, at + 60);
	rig.doc.flushFrames();
	pen(rig, "pointermove", at + 100, at + 100);
	pen(rig, "pointerup", at + 100, at + 100);
	rig.doc.flushFrames();
	const drawn = deckIds(rig).find((id) => id !== "s1");
	expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
	return drawn as string;
}

function deckIds(rig: Rig): string[] {
	const map = (rig.deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes;
	return [...map.values()].flat().map((s) => s.id);
}

function reloadDamaged(rig: Rig): boolean {
	return (rig.deck as unknown as { reloadDamaged: boolean }).reloadDamaged;
}

/** Stroke ids in the live file, "damaged", or null with no file. */
function diskState(rig: Rig): string[] | "damaged" | null {
	const text = rig.fake.files.get(LIVE);
	if (text === undefined) return null;
	const parsed = parsePage(text, SIDECAR);
	return parsed.damaged ? "damaged" : parsed.data.strokes.map((s) => s.id);
}

function evidence(name: string, rig: Rig, end: QuitEnd, before: { asks: number; loads: number; prepares: number }): void {
	console.log(`[QUIT-LOOK ${name}] ` + JSON.stringify({
		...end,
		asksAtQuit: rig.asks.length - before.asks,
		readsAtQuit: rig.loads.length - before.loads,
		pairStepsAtQuit: rig.prepares - before.prepares,
		reloadDamaged: reloadDamaged(rig),
		deck: deckIds(rig),
		disposed: rig.deck.disposed,
		notices: rig.notices,
		pollErrors: rig.pollErrors.map((e) => String(e[e.length - 1])),
	}));
}

function counts(rig: Rig): { asks: number; loads: number; prepares: number } {
	return { asks: rig.asks.length, loads: rig.loads.length, prepares: rig.prepares };
}

/** A sound load, then damaged bytes the poll re-reads: the deck holds and says so once. */
async function heldOnDamagedReload(answer: Answer): Promise<Rig> {
	const rig = await mount(sound("s1"), answer);
	await rig.pollFor(10);
	expect(deckIds(rig), "premise: the sound file loaded").toEqual(["s1"]);
	expect(rig.store.hasQueuedWrite(SIDECAR), "premise: the load's own save has landed").toBe(false);
	rig.fake.externalWrite(LIVE, BAD);
	await rig.pollFor(8);
	expect(rig.notices, "premise: the damaged reload was told once").toEqual([DAMAGE_TEXT]);
	expect(reloadDamaged(rig), "premise: the deck holds on the damaged reload").toBe(true);
	return rig;
}

/** Held, the ink file gone, a stroke drawn under the hold. */
async function heldGoneWithInk(answer: Answer): Promise<{ rig: Rig; drawn: string }> {
	const rig = await heldOnDamagedReload(answer);
	await rig.fake.remove(LIVE);
	const drawn = draw(rig);
	expect(rig.store.hasAnyQueuedWrite(), "premise: the ink drawn under the hold is in no write").toBe(false);
	return { rig, drawn };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "debug").mockImplementation(() => {});
	vi.spyOn(inlineInk, "settle").mockResolvedValue(true);
	vi.spyOn(inlineInk, "parkedInk").mockReturnValue(false);
	resetTipModeForTest();
	hangsReleased = false;
	time = 0;
});

afterEach(async () => {
	// A hung ask is answered "there", so the close's look below ends; then the controller's deck closes and its work ends.
	hangsReleased = true;
	for (const release of hung.splice(0)) release();
	if (controllerOn) {
		setSlidesInk(false);
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
		controllerOn = false;
	}
	resetTipModeForTest();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("DAY-R25-03: the app quit while a deck is held after a damaged reload, with ink drawn under the hold", () => {
	it("a: the file gone, quit before any look: one task, one look, the hold lifts and the ink is written before the task ends; the deck stays open", async () => {
		const { rig, drawn } = await heldGoneWithInk("store");
		expect(rig.asks.length, "premise: no look yet").toBe(0);
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("a gone, no look yet", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(rig.asks.length - before.asks, "one look at the quit").toBe(1);
		expect(rig.loads.length - before.loads, "one read, the look's").toBe(1);
		expect(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect(end.diskAtEnd, "the ink drawn is in the file when the task ends").toEqual(expect.arrayContaining(["s1", drawn]));
		expect(end.endedAt, "ended before the cap").toBeLessThan(CAP_MS);
		expect(rig.notices, "no new words").toEqual([DAMAGE_TEXT]);
		expect(rig.deck.disposed, "e: the deck stays open").toBe(false);
		expect(controllerDeck(), "e: it is still the app's live deck").toBe(rig.deck);
	});

	it("f: the file gone, quit inside the look window after one gone look (B2): one more look, the ink drawn reaches the file", async () => {
		const { rig, drawn } = await heldGoneWithInk("store");
		await rig.pollFor(12);
		expect(rig.asks.length, "premise: one gone look; the quit comes before the second").toBe(1);
		expect(reloadDamaged(rig), "premise: the deck holds").toBe(true);
		expect(diskState(rig), "premise: nothing at the live name").toBeNull();
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("f B2 one gone look", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(rig.asks.length - before.asks, "one look at the quit").toBe(1);
		expect(rig.loads.length - before.loads, "one read, the look's").toBe(1);
		expect(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect(end.diskAtEnd, "the ink drawn is in the file when the task ends").toEqual(expect.arrayContaining(["s1", drawn]));
		expect(rig.deck.disposed, "e: the deck stays open").toBe(false);
	});

	it("b: the damaged file still there: one task, one look, no read, nothing written, the hold stays", async () => {
		const rig = await heldOnDamagedReload("store");
		draw(rig);
		const writes = rig.fake.writes().length;
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("b damaged there", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(rig.asks.length - before.asks, "one look at the quit").toBe(1);
		expect(rig.loads.length - before.loads, "no read").toBe(0);
		expect(rig.prepares - before.prepares, "no pair step").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(rig.fake.files.get(LIVE), "the damaged file is as it was").toBe(BAD);
		expect(end.writesAtEnd, "nothing written").toBe(writes);
		expect(rig.deck.disposed, "the deck stays open").toBe(false);
	});

	it("b: the answer throws: one task, one look, no read, nothing written, the hold stays, no reject", async () => {
		const { rig } = await heldGoneWithInk("throws");
		const writes = rig.fake.writes().length;
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("b answer throws", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(rig.asks.length - before.asks, "one look at the quit").toBe(1);
		expect(rig.loads.length - before.loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(end.diskAtEnd, "nothing at the live name").toBeNull();
		expect(end.writesAtEnd, "nothing written").toBe(writes);
	});

	it("b: a host with no answer: one task, no read, nothing written, the hold stays", async () => {
		const { rig } = await heldGoneWithInk("none");
		const writes = rig.fake.writes().length;
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("b no answer", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(rig.loads.length - before.loads, "no read").toBe(0);
		expect(rig.prepares - before.prepares, "no pair step").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(end.diskAtEnd, "nothing at the live name").toBeNull();
		expect(end.writesAtEnd, "nothing written").toBe(writes);
	});

	it("c: the settings flush never ends: the ink is written and the task ends at the cap, without a reject", async () => {
		const { rig, drawn } = await heldGoneWithInk("store");
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store, () => new Promise<void>(() => {})));
		evidence("c settings hang", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(end.endedAt, "not before the cap").toBeGreaterThanOrEqual(CAP_MS);
		expect(end.endedAt, "at the cap").toBeLessThanOrEqual(CAP_MS + 20);
		expect(end.diskAtEnd, "the ink drawn is in the file").toEqual(expect.arrayContaining(["s1", drawn]));
	});

	it("c: the look's answer never comes: the task still ends by the cap, no read, nothing written, the hold stays", async () => {
		const { rig } = await heldGoneWithInk("hangs");
		const writes = rig.fake.writes().length;
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("c answer hangs", rig, end, before);
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(end.endedAt, "never past the cap").toBeLessThanOrEqual(CAP_MS + 20);
		expect(rig.asks.length - before.asks, "one look asked").toBe(1);
		expect(rig.loads.length - before.loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(end.writesAtEnd, "nothing written").toBe(writes);
	});

	it("g: the look never ends, a page queued for another note: that page is in its file and the settings flush has run when the task ends, by the cap; no read, nothing written to the held deck's file, the hold stays", async () => {
		const { rig } = await heldGoneWithInk("hangs");
		const other = "note-2";
		const page = emptyPage(other);
		page.strokes = [stroke("o1")];
		rig.store.schedule(other, page);
		expect(rig.store.hasQueuedWrite(other), "premise: the other note's page is queued at the quit").toBe(true);
		const deckFileOps = (): number => rig.fake.log.filter((l) => !l.startsWith("remove ") && l.includes(SIDECAR)).length;
		const opsBefore = deckFileOps();
		let settingsFlushes = 0;
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store, async () => void settingsFlushes++));
		const settingsAtEnd = settingsFlushes;
		const otherText = rig.fake.files.get(rig.store.path(other));
		const otherAtEnd = otherText === undefined ? null : parsePage(otherText, other).data.strokes.map((s) => s.id);
		evidence("g look hangs, other page queued", rig, end, before);
		console.log("[QUIT-LOOK g extra] " + JSON.stringify({ settingsAtEnd, otherAtEnd, deckFileOpsAtQuit: deckFileOps() - opsBefore }));
		expect(end.tasks, "the quit adds its task").toBe(1);
		expect(end.ended && !end.rejected, "the task settles and does not reject").toBe(true);
		expect(end.endedAt, "by the cap").toBeLessThanOrEqual(CAP_MS + 20);
		expect(settingsAtEnd, "the settings flush has run when the task ends").toBe(1);
		expect(otherAtEnd, "the other note's page is in its file when the task ends").toEqual(["o1"]);
		expect(rig.asks.length - before.asks, "one look asked").toBe(1);
		expect(rig.loads.length - before.loads, "no read on the held deck").toBe(0);
		expect(deckFileOps() - opsBefore, "nothing written to the held deck's file").toBe(0);
		expect(end.diskAtEnd, "nothing at the held deck's live name").toBeNull();
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
	});

	it("d: a deck not held, nothing owed: no task, no look", async () => {
		const rig = await mount(sound("s1"), "store");
		await rig.pollFor(10);
		expect(deckIds(rig), "premise: the sound file loaded").toEqual(["s1"]);
		expect(rig.store.hasAnyQueuedWrite(), "premise: no write queued").toBe(false);
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("d not held", rig, end, before);
		expect(end.tasks, "no task").toBe(0);
		expect(rig.asks.length - before.asks, "no look").toBe(0);
		expect(rig.loads.length - before.loads, "no read").toBe(0);
	});

	it("d: held with no ink drawn under the hold: no task, no look", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.fake.remove(LIVE);
		const before = counts(rig);
		const end = await runQuit(rig, quitWiring(rig.store));
		evidence("d held, nothing drawn", rig, end, before);
		expect(end.tasks, "no task").toBe(0);
		expect(rig.asks.length - before.asks, "no look").toBe(0);
		expect(rig.loads.length - before.loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
	});
});
