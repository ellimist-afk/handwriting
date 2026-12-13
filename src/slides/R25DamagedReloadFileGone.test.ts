/**
 * A deck held on a damaged live reload, whose ink file then goes.
 *
 * Steps, the row page's: the deck loads a sound file; another device's write lands damaged and the live-reload poll
 * re-reads it (the deck holds and says so once); the file is removed; the poll ticks on; the reader draws.
 * Bound: the poll's own tick lifts the hold as the gone-file lift does
 * (SlidesPersistence.ts:1325-1333), and the stroke drawn is written by the normal save.
 * Red as named: reloadDamaged still true and nothing written; the poll answers "unchanged" for a gone file whose
 * failed read left a stamp (PageStore.ts:942).
 *
 * Control: the same steps with sound bytes landing in place of the removal. The poll says "changed", the hold lifts,
 * the stroke is written: this rig's poll, pen and save reach the disk.
 *
 * Real: SlidesDeck input and persistence, PageStore, and the production live-reload tick (installLiveReloadPoll runs
 * PluginOnloadReload.ts's own registration and stride). The Slides host is PluginLifecycle.ts:518-523's store wiring
 * without a writer. Synthetic: FakeAdapter, the fake DOM, and the poll's two Slides hooks bound to this deck (the
 * module's own hooks forward to its live deck, SlidesController.ts:158-167). No reload is called by hand.
 *
 * v2: the first load's remap save (SlidesPersistence.ts:636-637, the file carries no section hashes) is let land
 * before the damaged bytes arrive; in v1 it was still queued, the poll answered "unchanged", and the save put the
 * deck's page back over them. Evidence is logged before each premise.
 * v3: the files the rig writes are slides pages (surface "slides", coordSpace "slide-logical", as the deck's own
 * snapshot writes, SlidesPersistence.ts:1151-1152). In v2 the control's sound bytes had no surface, so the store's
 * pair step answered "unavailable" (PageStoreAdopt.ts:242, :245-262) on both steps and the reload held every poll.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SlidesDeck, type SlidesInkHost, slidesSidecarId } from "./SlidesInkSurface";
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
	pollErrors: unknown[][];
	pollStats: { ticks: number; hidden: number; spaced: number; checks: number };
	pollFor(seconds: number): Promise<void>;
};

async function mount(bytes: string): Promise<Rig> {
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
	const host: SlidesInkHost = {
		activeFilePath: () => "Deck.md",
		readSource: async () => SOURCE,
		readPageId: () => PAGE_ID,
		claimId: async (_path, proposed) => ({ pageId: proposed }),
		newPageId: () => PAGE_ID,
		loadSidecar: (id, options) => store.load(id, options),
		scheduleSidecar: (id, page) => store.schedule(id, page),
		hasQueuedSidecar: (id) => store.hasQueuedWrite(id),
		sidecarThere: async (id) => (await store.resolveFor(id)).found,
		prepareExternalAdoption: (id, outgoing, again) => store.prepareExternalAdoption(id, outgoing, "slides", again),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		saveSidecarNow: (id, page) => store.saveNow(id, page),
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: (message) => void notices.push(message),
		buildId: "r25-damaged-reload-file-gone",
	};
	const deck = new SlidesDeck(
		container as unknown as HTMLElement,
		reveal as unknown as HTMLElement,
		slides as unknown as HTMLElement,
		host
	);
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);

	// The production tick, its Slides leg bound to this deck.
	let fireTick: () => void = () => {
		throw new Error("the poll registered no interval");
	};
	let pending: Promise<void> = Promise.resolve();
	const pollErrors: unknown[][] = [];
	const pollStats = { ticks: 0, hidden: 0, spaced: 0, checks: 0 };
	installLiveReloadPoll.call(
		{ store, pdfInk: new Map(), pdfIds: new Map(), pollStats, registerInterval: (handle: number) => handle },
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
	/** One tick per simulated second, as the 1000 ms interval fires. */
	async function pollFor(seconds: number): Promise<void> {
		for (let i = 0; i < seconds; i++) {
			await vi.advanceTimersByTimeAsync(1000);
			fireTick();
			await pending;
			for (let j = 0; j < 20; j++) await vi.advanceTimersByTimeAsync(0);
		}
	}
	return { fake, store, deck, reveal, doc, notices, pollErrors, pollStats, pollFor };
}

let time = 0;
/** One pen stroke on slide 0: down, moves past the slop, lift. */
function draw(rig: Rig): void {
	for (const [type, x, y, b] of [
		["pointerdown", 200, 200, 1], ["pointermove", 230, 220, 1], ["pointermove", 260, 260, 1], ["pointermove", 300, 300, 1],
		["pointerup", 300, 300, 0],
	] as const) {
		rig.reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons: b, button: 0, clientX: x, clientY: y,
			pressure: type === "pointerup" ? 0 : 0.5, timeStamp: (time += 20), preventDefault: () => {}, stopPropagation: () => {} });
	}
	rig.doc.flushFrames();
}

function deckIds(rig: Rig): string[] {
	const map = (rig.deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes;
	return [...map.values()].flat().map((s) => s.id);
}

function reloadDamaged(rig: Rig): boolean {
	return (rig.deck as unknown as { reloadDamaged: boolean }).reloadDamaged;
}

/** What the live file holds, never asserting: stroke ids, "damaged", or null with no file. */
function diskState(rig: Rig): string[] | "damaged" | null {
	const text = rig.fake.files.get(LIVE);
	if (text === undefined) return null;
	const parsed = parsePage(text, SIDECAR);
	return parsed.damaged ? "damaged" : parsed.data.strokes.map((s) => s.id);
}

/** Stroke ids in the live file, or null with no file. */
function onDisk(rig: Rig): string[] | null {
	const state = diskState(rig);
	expect(state, "the live file parses").not.toBe("damaged");
	return state === "damaged" ? null : state;
}

function evidence(name: string, rig: Rig, drawn?: string): void {
	console.log(`[R25-01 ${name}] ` + JSON.stringify({
		reloadDamaged: reloadDamaged(rig),
		candidate: rig.deck.reloadCandidateSidecarId(),
		queued: rig.store.hasQueuedWrite(SIDECAR),
		observation: rig.store.externalChangeObservation(SIDECAR),
		disk: diskState(rig),
		drawn,
		deck: deckIds(rig),
		notices: rig.notices,
		files: [...rig.fake.files.keys()],
		adapterWrites: rig.fake.writes(),
		pollStats: rig.pollStats,
		pollErrors: rig.pollErrors.map((e) => String(e[e.length - 1])),
	}));
}

/** The deck held on a damaged live reload, from a sound load: steps 1 and 2 of both cells. */
async function heldOnDamagedReload(name: string): Promise<Rig> {
	const rig = await mount(sound("s1"));
	await rig.pollFor(10);
	evidence(`${name} loaded`, rig);
	expect(deckIds(rig), "premise: the sound file loaded").toEqual(["s1"]);
	expect(rig.notices, "premise: a sound load says nothing").toEqual([]);
	expect(rig.store.hasQueuedWrite(SIDECAR), "premise: the load's own save has landed").toBe(false);
	expect(diskState(rig), "premise: the live file is the deck's, sound").toEqual(["s1"]);
	expect(rig.deck.reloadCandidateSidecarId(), "premise: the deck is on the poll").toBe(SIDECAR);
	rig.fake.externalWrite(LIVE, BAD);
	await rig.pollFor(8);
	evidence(`${name} damaged`, rig);
	expect(rig.notices, "premise: the damaged reload was told once").toEqual([DAMAGE_TEXT]);
	expect(reloadDamaged(rig), "premise: the deck holds on the damaged reload").toBe(true);
	expect(deckIds(rig), "premise: the adopted ink stays on screen").toEqual(["s1"]);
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

describe("R25-01: a deck held on a damaged live reload, its ink file then removed", () => {
	it("the poll's own tick lifts the hold, and the stroke drawn after is written", async () => {
		const rig = await heldOnDamagedReload("gone");
		await rig.fake.remove(LIVE);
		expect(rig.fake.files.has(LIVE), "premise: the file is gone").toBe(false);
		await rig.pollFor(30);
		draw(rig);
		const drawn = deckIds(rig).find((id) => id !== "s1");
		expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
		await rig.pollFor(30);
		evidence("gone end", rig, drawn);
		expect(rig.pollErrors, "the poll ran clean").toEqual([]);
		expect.soft(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect.soft(onDisk(rig) ?? [], "the stroke drawn is written").toContain(drawn);
	});

	it("control: sound bytes land in place of the removal, the hold lifts and the stroke is written", async () => {
		const rig = await heldOnDamagedReload("sound");
		rig.fake.externalWrite(LIVE, sound("s1", "s2"));
		await rig.pollFor(30);
		draw(rig);
		const drawn = deckIds(rig).find((id) => id !== "s1" && id !== "s2");
		expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
		await rig.pollFor(30);
		evidence("sound end", rig, drawn);
		expect(rig.pollErrors, "the poll ran clean").toEqual([]);
		expect.soft(reloadDamaged(rig), "the hold lifted").toBe(false);
		expect.soft(onDisk(rig) ?? [], "the stroke drawn is written").toContain(drawn);
	});
});
