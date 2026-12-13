/**
 * A deck held on a thrown live reload with ink drawn under the hold, then a poll whose pair step's read throws while the
 * reload's own read passes and the second pair step's read throws again. That poll judges no read, so the deck keeps its
 * thrown mark: silent under 60 s, and closed while reads still throw, the ink is written or the reader is told. The rig
 * is the one in SlidesThrownReloadNotice.test.ts, with a read fault that can throw on the pair step's reads alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SlidesDeck, type SlidesInkHost, slidesSidecarId } from "./SlidesInkSurface";
import { slidesHeldInkOwed, thrownHoldOwed } from "./SlidesPersistence";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { installLiveReloadPoll } from "../testUtils/LiveReloadTestHarness";
import { resetTipModeForTest } from "../inline/TipMode";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const PAGE_ID = "note-1";
const SIDECAR = slidesSidecarId(PAGE_ID);
const LIVE = `.handwriting/${SIDECAR}.json`;
const SOURCE = "slide 0\n\n---\n\nslide 1";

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

/** off: no fault. held: the next read passes, every later one throws (the branch cells' fault). pair: only reads inside the pair step throw. */
type Mode = "off" | "held" | "pair";

type Rig = {
	fake: FakeAdapter;
	store: PageStore;
	deck: SlidesDeck;
	reveal: FakeEl;
	doc: FakeDoc;
	notices: string[];
	reads: string[];
	setMode(m: Mode): void;
	thrownReads(): number;
	pollFor(seconds: number): Promise<void>;
};

async function mount(bytes: string): Promise<Rig> {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	fake.externalWrite(LIVE, bytes);
	let mode: Mode = "off";
	let passed = 0;
	let thrown = 0;
	let inPrepare = 0;
	const reads: string[] = [];
	const realRead = fake.read.bind(fake);
	fake.read = async (path: string): Promise<string> => {
		if (path === LIVE && mode !== "off") {
			const where = inPrepare > 0 ? "pair" : "read";
			let throwIt = false;
			if (mode === "held") {
				if (passed < 1) passed++;
				else throwIt = true;
			} else throwIt = inPrepare > 0;
			reads.push(`${where}:${throwIt ? "T" : "P"}`);
			if (throwIt) {
				thrown++;
				throw Object.assign(new Error(`EBUSY injected ${path}`), { code: "EBUSY" });
			}
		}
		return realRead(path);
	};
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	const prepare = store.prepareExternalAdoption.bind(store);
	(store as unknown as { prepareExternalAdoption: typeof prepare }).prepareExternalAdoption = async (...args) => {
		inPrepare++;
		try {
			return await prepare(...args);
		} finally {
			inPrepare--;
		}
	};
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
		buildId: "slides-thrown-pair-hold",
	};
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
			pending = promise.catch(() => {});
		},
		() => [],
		{},
		() => {},
		() => {},
		() => deck.reloadCandidateSidecarId(),
		(id: string) => deck.reloadExternal(id),
		{ error: () => {} },
		() => () => true
	);
	async function pollFor(seconds: number): Promise<void> {
		for (let i = 0; i < seconds; i++) {
			await vi.advanceTimersByTimeAsync(1000);
			fireTick();
			await pending;
			for (let j = 0; j < 20; j++) await vi.advanceTimersByTimeAsync(0);
		}
	}
	return {
		fake, store, deck, reveal, doc, notices, reads, pollFor,
		setMode: (m) => {
			mode = m;
			passed = 0;
		},
		thrownReads: () => thrown,
	};
}

let time = 0;

function pen(rig: Rig, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number): void {
	rig.reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons: type === "pointerup" ? 0 : 1, button: 0,
		clientX: x, clientY: y, pressure: type === "pointerup" ? 0 : 0.5, timeStamp: (time += 20), preventDefault: () => {}, stopPropagation: () => {} });
}

function draw(rig: Rig, at = 200): void {
	pen(rig, "pointerdown", at, at);
	pen(rig, "pointermove", at + 30, at + 20);
	pen(rig, "pointermove", at + 60, at + 60);
	rig.doc.flushFrames();
	pen(rig, "pointermove", at + 100, at + 100);
	pen(rig, "pointerup", at + 100, at + 100);
	rig.doc.flushFrames();
}

function deckIds(rig: Rig): string[] {
	const map = (rig.deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes;
	return [...map.values()].flat().map((s) => s.id);
}

function reloadDamaged(rig: Rig): boolean {
	return (rig.deck as unknown as { reloadDamaged: boolean }).reloadDamaged;
}

function diskState(rig: Rig): string[] | "damaged" | null {
	const text = rig.fake.files.get(LIVE);
	if (text === undefined) return null;
	const parsed = parsePage(text, SIDECAR);
	return parsed.damaged ? "damaged" : parsed.data.strokes.map((s) => s.id);
}

async function close(rig: Rig): Promise<void> {
	rig.deck.dispose();
	const drain = (rig.deck as unknown as { teardownDrain: Promise<void> | null }).teardownDrain;
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
	if (drain) await drain;
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
}

/** A sound load; another device's change lands; the change check reads it, every later read throws; a stroke. */
async function heldWithStroke(): Promise<{ rig: Rig; drawn: string }> {
	const rig = await mount(sound("s1"));
	await rig.pollFor(10);
	expect(deckIds(rig), "premise: the sound file loaded").toEqual(["s1"]);
	rig.setMode("held");
	rig.fake.externalWrite(LIVE, sound("s1", "x"));
	await rig.pollFor(8);
	expect(reloadDamaged(rig), "premise: the deck holds on the thrown reload").toBe(true);
	const before = new Set(deckIds(rig));
	draw(rig);
	const drawn = deckIds(rig).find((id) => !before.has(id));
	expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
	expect(thrownHoldOwed(rig.deck), "premise: the hold is marked thrown with ink owed").toBe(true);
	return { rig, drawn: drawn! };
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

/** Polls with only the pair step's reads throwing until one poll reads pair (thrown), own (passed), pair again (thrown), the deck still held with ink owed. */
async function pairAgainHeld(rig: Rig): Promise<boolean> {
	rig.reads.length = 0;
	rig.setMode("pair");
	for (let i = 0; i < 20; i++) {
		await rig.pollFor(1);
		if (reloadDamaged(rig) && slidesHeldInkOwed(rig.deck) && rig.reads.join(" ").includes("pair:T read:P pair:T")) return true;
	}
	return false;
}

describe("a held deck whose pair step's read throws while its own read passes", () => {
	it("keeps its thrown mark after that poll, and stays silent under 60 s", async () => {
		const { rig } = await heldWithStroke();
		expect(await pairAgainHeld(rig), "premise: a poll took the pair-again road, the deck still held with ink owed").toBe(true);
		expect(thrownHoldOwed(rig.deck), "the thrown mark stands: that poll judged no read").toBe(true);
		expect(rig.notices, "silent under 60 s").toEqual([]);
	});

	it("then a close while reads throw: the ink drawn under the hold is written, or the reader is told", async () => {
		const { rig, drawn } = await heldWithStroke();
		expect(await pairAgainHeld(rig), "premise: a poll took the pair-again road, the deck still held with ink owed").toBe(true);
		rig.setMode("held");
		await close(rig);
		const disk = diskState(rig);
		const written = Array.isArray(disk) && disk.includes(drawn);
		expect(written || rig.notices.length > 0, "the ink drawn under the hold is written, or the reader is told").toBe(true);
	});

	it("control: the same hold and stroke, every poll read throwing, then the same close: told", async () => {
		const { rig, drawn } = await heldWithStroke();
		await rig.pollFor(5);
		expect(thrownHoldOwed(rig.deck), "control premise: still marked thrown").toBe(true);
		await close(rig);
		const disk = diskState(rig);
		const written = Array.isArray(disk) && disk.includes(drawn);
		expect(written || rig.notices.length > 0, "control: the ink drawn under the hold is written, or the reader is told").toBe(true);
	});
});
