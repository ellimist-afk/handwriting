/**
 * A deck held on a damaged live reload, with ink drawn under the hold: its look at the ink file (SlidesPersistence.ts
 * armGoneLook). Rig as R25DamagedReloadFileGone.test.ts: real deck, PageStore and production poll; fake adapter and DOM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SlidesDeck, type SlidesInkHost, slidesSidecarId } from "./SlidesInkSurface";
import { goneLookArmedForTest } from "./SlidesPersistence";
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

/** How the rig's host answers "is the file there". */
type Answer = "store" | "throws" | "none";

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
	/** Set: the next pair step waits on it before the store answers. */
	prepareGate: Promise<void> | null;
	pollFor(seconds: number): Promise<void>;
};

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
	const pair = { prepares: 0, gate: null as Promise<void> | null };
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
			const gate = pair.gate;
			if (!gate) return store.prepareExternalAdoption(id, outgoing, "slides", again);
			pair.gate = null;
			return gate.then(() => store.prepareExternalAdoption(id, outgoing, "slides", again));
		},
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		saveSidecarNow: (id, page) => store.saveNow(id, page),
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: (message) => void notices.push(message),
		buildId: "slides-gone-look",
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
	}
	const deck = new SlidesDeck(
		container as unknown as HTMLElement,
		reveal as unknown as HTMLElement,
		slides as unknown as HTMLElement,
		host
	);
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
		get prepareGate() { return pair.gate; },
		set prepareGate(gate: Promise<void> | null) { pair.gate = gate; },
	};
}

let time = 0;

/** Dispatches one pen event on slide 0. */
function pen(rig: Rig, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number): void {
	rig.reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons: type === "pointerup" ? 0 : 1, button: 0,
		clientX: x, clientY: y, pressure: type === "pointerup" ? 0 : 0.5, timeStamp: (time += 20), preventDefault: () => {}, stopPropagation: () => {} });
}

/** Pen down and past the slop, held on the glass. */
function penDown(rig: Rig, at: number): void {
	pen(rig, "pointerdown", at, at);
	pen(rig, "pointermove", at + 30, at + 20);
	pen(rig, "pointermove", at + 60, at + 60);
	rig.doc.flushFrames();
}

/** The held pen lifted. */
function penUp(rig: Rig, at: number): void {
	pen(rig, "pointermove", at + 100, at + 100);
	pen(rig, "pointerup", at + 100, at + 100);
	rig.doc.flushFrames();
}

/** One whole pen stroke on slide 0. */
function draw(rig: Rig, at = 200): void {
	penDown(rig, at);
	penUp(rig, at);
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

function evidence(name: string, rig: Rig): void {
	console.log(`[GONE-LOOK ${name}] ` + JSON.stringify({
		reloadDamaged: reloadDamaged(rig),
		disk: diskState(rig),
		deck: deckIds(rig),
		loads: rig.loads.length,
		asks: rig.asks.length,
		prepares: rig.prepares,
		notices: rig.notices,
		adapterWrites: rig.fake.writes(),
		pollErrors: rig.pollErrors.map((e) => String(e[e.length - 1])),
	}));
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

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "debug").mockImplementation(() => {});
	resetTipModeForTest();
	time = 0;
});

afterEach(() => {
	resetTipModeForTest();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("a deck held on a damaged live reload: the look at its ink file", () => {
	it("no ink drawn under the hold: no look is asked", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.pollFor(35);
		evidence("no ink", rig);
		expect(rig.asks, "no look without owed ink").toEqual([]);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
	});

	it("the damaged file stays through three looks: no read, the hold stays, nothing written", async () => {
		const rig = await heldOnDamagedReload("store");
		draw(rig);
		const loads = rig.loads.length;
		const writes = rig.fake.writes();
		await rig.pollFor(35);
		evidence("stays", rig);
		expect(rig.pollErrors, "the poll ran clean").toEqual([]);
		expect(rig.asks.length, "three looks asked").toBeGreaterThanOrEqual(3);
		expect(rig.loads.length - loads, "no read by a look").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(rig.fake.files.get(LIVE), "the damaged file is as it was").toBe(BAD);
		expect(rig.fake.writes(), "nothing written").toEqual(writes);
		expect(rig.notices, "no new words").toEqual([DAMAGE_TEXT]);
	});

	it("the file gone at two looks in a row: one read, the hold lifts, the ink drawn is written, no look stays armed", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.fake.remove(LIVE);
		draw(rig);
		const drawn = deckIds(rig).find((id) => id !== "s1");
		expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
		const loads = rig.loads.length;
		await rig.pollFor(15);
		evidence("gone one look", rig);
		expect(rig.asks.length, "premise: one look so far").toBe(1);
		expect(rig.loads.length - loads, "no read at the first gone look").toBe(0);
		expect(reloadDamaged(rig), "held after one gone look").toBe(true);
		await rig.pollFor(10);
		evidence("gone two looks", rig);
		expect(rig.pollErrors, "the poll ran clean").toEqual([]);
		expect(rig.loads.length - loads, "one read, the second look's").toBe(1);
		expect(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect(diskState(rig), "the ink drawn is written").toEqual(expect.arrayContaining(["s1", drawn]));
		expect(rig.notices, "no new words").toEqual([DAMAGE_TEXT]);
		expect(goneLookArmedForTest(rig.deck), "no look armed after the lift").toBe(false);
	});

	it("gone at one look, damaged bytes back before the next: no read, the hold stays, nothing written", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.fake.remove(LIVE);
		draw(rig);
		const loads = rig.loads.length;
		await rig.pollFor(12);
		expect(rig.asks.length, "premise: the first look found it gone").toBe(1);
		rig.fake.externalWrite(LIVE, BAD);
		const writes = rig.fake.writes();
		await rig.pollFor(20);
		evidence("gone then back", rig);
		expect(rig.asks.length, "later looks asked").toBeGreaterThanOrEqual(3);
		expect(rig.loads.length - loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(rig.fake.files.get(LIVE), "the damaged file is as it came back").toBe(BAD);
		expect(rig.fake.writes(), "nothing written").toEqual(writes);
	});

	it("closed with the file gone, before any look: the close looks once, the hold lifts and the ink is written", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.fake.remove(LIVE);
		draw(rig);
		const drawn = deckIds(rig).find((id) => id !== "s1");
		expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
		const loads = rig.loads.length;
		await rig.pollFor(2);
		expect(rig.asks, "premise: no look before the close").toEqual([]);
		rig.deck.dispose();
		const drain = (rig.deck as unknown as { teardownDrain: Promise<void> | null }).teardownDrain;
		expect(drain, "the close waits on its look").not.toBeNull();
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
		await drain;
		evidence("closed gone", rig);
		expect(rig.asks.length, "one look at the close").toBe(1);
		expect(rig.loads.length - loads, "one read, the close's").toBe(1);
		expect(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect(diskState(rig), "the ink drawn is written").toEqual(expect.arrayContaining(["s1", drawn]));
		expect(rig.notices, "no new words").toEqual([DAMAGE_TEXT]);
		expect(goneLookArmedForTest(rig.deck), "no look armed after the close").toBe(false);
		await rig.pollFor(30);
		expect(rig.asks.length, "no look after the close").toBe(1);
	});

	it("closed with the damaged file still there: the close looks once, nothing read or written", async () => {
		const rig = await heldOnDamagedReload("store");
		draw(rig);
		const loads = rig.loads.length;
		const writes = rig.fake.writes();
		rig.deck.dispose();
		const drain = (rig.deck as unknown as { teardownDrain: Promise<void> | null }).teardownDrain;
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
		await drain;
		evidence("closed there", rig);
		expect(rig.asks.length, "one look at the close").toBe(1);
		expect(rig.loads.length - loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(rig.fake.files.get(LIVE), "the damaged file is as it was").toBe(BAD);
		expect(rig.fake.writes(), "nothing written").toEqual(writes);
		expect(goneLookArmedForTest(rig.deck), "no look armed after the close").toBe(false);
	});

	it("the answer throws: no read, the look comes again, the hold stays", async () => {
		const rig = await heldOnDamagedReload("throws");
		await rig.fake.remove(LIVE);
		draw(rig);
		const loads = rig.loads.length;
		await rig.pollFor(35);
		evidence("throws", rig);
		expect(rig.asks.length, "asked again after a throw").toBeGreaterThanOrEqual(3);
		expect(rig.loads.length - loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(diskState(rig), "nothing written").toBeNull();
	});

	it("a host with no answer: no read, the hold stays", async () => {
		const rig = await heldOnDamagedReload("none");
		await rig.fake.remove(LIVE);
		draw(rig);
		const loads = rig.loads.length;
		await rig.pollFor(35);
		evidence("none", rig);
		expect(rig.loads.length - loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(diskState(rig), "nothing written").toBeNull();
	});

	it("a pen on the glass at the look: no read under it; the next look lifts and writes both strokes", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.fake.remove(LIVE);
		draw(rig);
		const first = deckIds(rig).find((id) => id !== "s1");
		const loads = rig.loads.length;
		await rig.pollFor(18);
		penDown(rig, 400);
		await rig.pollFor(4);
		evidence("pen down", rig);
		expect(rig.asks.length, "premise: the second gone look came while the pen was down").toBe(2);
		expect(rig.loads.length - loads, "no read under the pen").toBe(0);
		expect(reloadDamaged(rig), "the hold stays under the pen").toBe(true);
		penUp(rig, 400);
		const second = deckIds(rig).find((id) => id !== "s1" && id !== first);
		expect(second, "premise: the second stroke is on the slide").toBeDefined();
		await rig.pollFor(15);
		evidence("pen up", rig);
		expect(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect(diskState(rig), "both strokes written").toEqual(expect.arrayContaining(["s1", first, second]));
	});
});

function teardownDrain(rig: Rig): Promise<void> | null {
	return (rig.deck as unknown as { teardownDrain: Promise<void> | null }).teardownDrain;
}

function loadInFlight(rig: Rig): Promise<void> | null {
	return (rig.deck as unknown as { loadInFlight: Promise<void> | null }).loadInFlight;
}

/** Held with ink drawn after the file went, one gone look done; the second gone look is stopped inside its pair step. */
async function inSecondLooksPairStep(rig: Rig): Promise<{ loads: number; drawn: string; release: () => void }> {
	await rig.fake.remove(LIVE);
	draw(rig);
	const drawn = deckIds(rig).find((id) => id !== "s1");
	expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
	const loads = rig.loads.length;
	await rig.pollFor(15);
	expect(rig.asks.length, "premise: one gone look so far").toBe(1);
	let release: () => void = () => {};
	rig.prepareGate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const prepares = rig.prepares;
	for (let i = 0; i < 10 && rig.prepares === prepares; i++) await rig.pollFor(1);
	expect(rig.prepares - prepares, "premise: the second gone look is in its pair step").toBe(1);
	expect(rig.asks.length, "premise: two looks asked").toBe(2);
	expect(loadInFlight(rig), "premise: the pair step is the deck's load").not.toBeNull();
	return { loads, drawn: drawn!, release };
}

describe("FIX 12 n2: a close inside a look's pair step, a read that keeps the hold", () => {
	it("B1 closed inside the second gone look's pair step: one look at the close, the hold lifts and the ink drawn is written", async () => {
		const rig = await heldOnDamagedReload("store");
		const { loads, drawn, release } = await inSecondLooksPairStep(rig);
		rig.deck.dispose();
		const drain = teardownDrain(rig);
		expect(drain, "the close waits on the parked step").not.toBeNull();
		release();
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
		await drain;
		evidence("B1 closed in the pair step", rig);
		expect(rig.asks.length, "one look at the close").toBe(3);
		expect(rig.loads.length - loads, "one read, the close's").toBe(1);
		expect(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect(diskState(rig), "the ink drawn is written").toEqual(expect.arrayContaining(["s1", drawn]));
		expect(rig.notices, "no new words").toEqual([DAMAGE_TEXT]);
		expect(goneLookArmedForTest(rig.deck), "no look armed after the close").toBe(false);
		await rig.pollFor(30);
		expect(rig.asks.length, "no look after the close").toBe(3);
	});

	it("closed inside the pair step with damaged bytes back at the close: one look, nothing read or written, the hold stays", async () => {
		const rig = await heldOnDamagedReload("store");
		const { loads, release } = await inSecondLooksPairStep(rig);
		rig.fake.externalWrite(LIVE, BAD);
		const writes = rig.fake.writes();
		rig.deck.dispose();
		const drain = teardownDrain(rig);
		expect(drain, "the close waits on the parked step").not.toBeNull();
		release();
		for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
		await drain;
		evidence("closed in the pair step, damaged back", rig);
		expect(rig.asks.length, "one look at the close").toBe(3);
		expect(rig.loads.length - loads, "no read").toBe(0);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(rig.fake.files.get(LIVE), "the damaged file is as it came back").toBe(BAD);
		expect(rig.fake.writes(), "nothing written").toEqual(writes);
	});

	it("B3 the live name gone and the load answering damaged: three gone looks, one read, the hold stays", async () => {
		const rig = await heldOnDamagedReload("store");
		await rig.fake.remove(LIVE);
		// A damaged interrupted save beside the gone live name: the load answers damaged (PageStoreLoad findInterruptedSave).
		rig.fake.externalWrite(`${LIVE}.tmp`, BAD);
		draw(rig);
		const loads = rig.loads.length;
		await rig.pollFor(25);
		evidence("B3 two looks", rig);
		expect(rig.asks.length, "premise: two gone looks").toBe(2);
		expect(rig.loads.length - loads, "premise: the second gone look read").toBe(1);
		expect(reloadDamaged(rig), "premise: the read answered damaged and the hold stays").toBe(true);
		await rig.pollFor(10);
		evidence("B3 three looks", rig);
		expect(rig.asks.length, "three looks asked").toBe(3);
		expect(rig.loads.length - loads, "one read in three gone looks").toBe(1);
		expect(reloadDamaged(rig), "the hold stays").toBe(true);
		expect(diskState(rig), "nothing at the live name").toBeNull();
	});
});
