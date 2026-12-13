/**
 * A deck held by a live reload whose read threw (N3-R3-01): while the deck is open it stays silent for 60 s of
 * thrown reads, then tells the reader once if ink is drawn under the hold; a hold with nothing drawn says nothing; a
 * told hold that heals gives the back-on word; at the close the deck reads once more, writing on a landed read and
 * never over the unread file.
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

const NOT_YET =
	"Handwriting: this presentation's ink file could not be read yet. New ink on it is not saved until it loads.";
const BACK_ON =
	"Handwriting: this presentation's ink file is readable again. The saved ink is restored and saving is back on.";
const NOT_SAVED = "Handwriting: this presentation's ink could not be saved.";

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
	armReadFault(): void;
	heal(): void;
	thrownReads(): number;
	pollFor(seconds: number): Promise<void>;
};

async function mount(bytes: string): Promise<Rig> {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	fake.externalWrite(LIVE, bytes);
	let armed = false;
	let passed = 0;
	let thrown = 0;
	const realRead = fake.read.bind(fake);
	fake.read = async (path: string): Promise<string> => {
		if (armed && path === LIVE) {
			if (passed < 1) passed++;
			else {
				thrown++;
				throw Object.assign(new Error(`EBUSY injected ${path}`), { code: "EBUSY" });
			}
		}
		return realRead(path);
	};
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
		buildId: "thrown-reload-notice",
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
		fake, store, deck, reveal, doc, notices, pollFor,
		armReadFault: () => {
			armed = true;
			passed = 0;
		},
		heal: () => {
			armed = false;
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

/** Writes of the live file or its temp file since `from` (an index into the adapter's write list). */
function liveWritesSince(rig: Rig, from: number): string[] {
	return rig.fake.writes().slice(from).filter((w) => w.includes(`${SIDECAR}.json`));
}

function evidence(name: string, rig: Rig): void {
	console.log(`[thrown-reload ${name}] ` + JSON.stringify({
		reloadDamaged: reloadDamaged(rig),
		disk: diskState(rig),
		deck: deckIds(rig),
		thrownReads: rig.thrownReads(),
		notices: rig.notices,
		adapterWrites: rig.fake.writes(),
	}));
}

/** A sound load; another device's change lands; the change check reads it, then every later read throws. */
async function held(): Promise<{ rig: Rig; writesAtArm: number }> {
	const rig = await mount(sound("s1"));
	await rig.pollFor(10);
	expect(deckIds(rig), "premise: the sound file loaded").toEqual(["s1"]);
	expect(rig.store.hasQueuedWrite(SIDECAR), "premise: the load's own save has landed").toBe(false);
	const writesAtArm = rig.fake.writes().length;
	rig.armReadFault();
	rig.fake.externalWrite(LIVE, sound("s1", "x"));
	await rig.pollFor(8);
	expect(rig.thrownReads(), "premise: the live reload's reads threw").toBeGreaterThan(0);
	expect(reloadDamaged(rig), "premise: the deck holds on the thrown reload").toBe(true);
	expect(deckIds(rig), "premise: nothing was adopted from the unread file").toEqual(["s1"]);
	return { rig, writesAtArm };
}

function drawOne(rig: Rig, at = 200): string {
	const before = new Set(deckIds(rig));
	draw(rig, at);
	const drawn = deckIds(rig).find((id) => !before.has(id));
	expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
	return drawn!;
}

async function close(rig: Rig): Promise<void> {
	rig.deck.dispose();
	const drain = (rig.deck as unknown as { teardownDrain: Promise<void> | null }).teardownDrain;
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
	if (drain) await drain;
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(100);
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

describe("a deck held by a live reload whose read threw", () => {
	it("says nothing at a stroke drawn under 60 s of thrown reads", async () => {
		const { rig, writesAtArm } = await held();
		drawOne(rig);
		expect(rig.notices, "a stroke under the hold's first 60 s is silent").toEqual([]);
		await rig.pollFor(40);
		evidence("stroke under 60 s", rig);
		expect(reloadDamaged(rig), "premise: still held").toBe(true);
		expect(rig.notices, "thrown reads under 60 s stay silent with ink drawn").toEqual([]);
		expect(liveWritesSince(rig, writesAtArm), "nothing is written over the unread file while held").toEqual([]);
	});

	it("tells the reader once when the hold's reads have thrown for 60 s with ink drawn under it", async () => {
		const { rig, writesAtArm } = await held();
		drawOne(rig);
		expect(rig.notices, "premise: the stroke itself is silent").toEqual([]);
		await rig.pollFor(65);
		evidence("60 s with ink", rig);
		expect(reloadDamaged(rig), "premise: still held").toBe(true);
		expect(rig.notices, "a thrown read 60 s into the hold tells of the ink drawn under it").toEqual([NOT_YET]);
		drawOne(rig, 300);
		await rig.pollFor(10);
		expect(rig.notices, "once per hold: a second stroke and more thrown reads say nothing more").toEqual([NOT_YET]);
		expect(liveWritesSince(rig, writesAtArm), "nothing is written over the unread file while held").toEqual([]);
	});

	it("tells the reader at a stroke drawn once the hold's reads have thrown for 60 s", async () => {
		const { rig } = await held();
		await rig.pollFor(65);
		expect(rig.notices, "premise: 60 s of thrown reads with nothing drawn are silent").toEqual([]);
		drawOne(rig);
		evidence("stroke after 60 s", rig);
		expect(rig.notices, "the stroke itself tells, in the first-read words").toEqual([NOT_YET]);
	});

	it("says nothing when nothing is drawn, through 70 s of thrown reads and the heal", async () => {
		const { rig } = await held();
		await rig.pollFor(70);
		expect(reloadDamaged(rig), "premise: still held").toBe(true);
		expect(rig.notices, "a hold with nothing drawn is silent").toEqual([]);
		rig.heal();
		await rig.pollFor(15);
		evidence("silent heal", rig);
		expect(reloadDamaged(rig), "premise: the hold lifted on a sound read").toBe(false);
		expect(deckIds(rig).sort(), "premise: the other device's change is adopted").toEqual(["s1", "x"]);
		expect(rig.notices, "a reader who was not told hears nothing when the hold lifts").toEqual([]);
	});

	it("gives the back-on word when a told hold heals, and writes the ink drawn under it", async () => {
		const { rig } = await held();
		const drawn = drawOne(rig);
		await rig.pollFor(65);
		expect(rig.notices, "premise: the reader is told 60 s into the hold").toEqual([NOT_YET]);
		rig.heal();
		await rig.pollFor(15);
		evidence("told heal", rig);
		expect(reloadDamaged(rig), "premise: the hold lifted on a sound read").toBe(false);
		expect(rig.notices, "the told reader hears saving is back on, once").toEqual([NOT_YET, BACK_ON]);
		const disk = diskState(rig);
		expect(Array.isArray(disk) && disk.includes(drawn) && disk.includes("x"), "the drawn ink and the other device's ink are written").toBe(true);
	});

	it("a second hold after a heal starts its own 60 s: a stroke under 60 s into it is silent", async () => {
		const { rig } = await held();
		await rig.pollFor(65);
		rig.heal();
		await rig.pollFor(15);
		expect(reloadDamaged(rig), "premise: the first hold lifted on a sound read").toBe(false);
		rig.armReadFault();
		rig.fake.externalWrite(LIVE, sound("s1", "x", "y"));
		await rig.pollFor(8);
		expect(reloadDamaged(rig), "premise: a second thrown reload holds the deck").toBe(true);
		drawOne(rig);
		await rig.pollFor(20);
		evidence("second hold", rig);
		expect(rig.notices, "the second hold's first 60 s are silent, stroke or not").toEqual([]);
	});

	it("closed inside 60 s while the read still throws: nothing is written over the unread file, and the reader hears it at the close", async () => {
		const { rig, writesAtArm } = await held();
		drawOne(rig);
		await rig.pollFor(5);
		expect(rig.notices, "premise: silent while open, under 60 s").toEqual([]);
		await close(rig);
		evidence("close throwing", rig);
		expect(diskState(rig), "the other device's file is as it was").toEqual(["s1", "x"]);
		expect(liveWritesSince(rig, writesAtArm), "nothing is written over the unread file").toEqual([]);
		expect(rig.notices, "told once, at the close, that the ink was not saved").toEqual([NOT_SAVED]);
	});

	it("says nothing when nothing is drawn and the deck closes while the read still throws", async () => {
		const { rig, writesAtArm } = await held();
		await rig.pollFor(10);
		await close(rig);
		evidence("silent close", rig);
		expect(rig.notices, "nothing drawn, nothing owed: the close is silent").toEqual([]);
		expect(liveWritesSince(rig, writesAtArm), "nothing is written over the unread file").toEqual([]);
	});

	it("the read heals just before the close: the close reads once more and writes the ink drawn under the hold", async () => {
		const { rig } = await held();
		const drawn = drawOne(rig);
		rig.heal();
		await close(rig);
		evidence("close healed", rig);
		const disk = diskState(rig);
		expect(Array.isArray(disk) && disk.includes(drawn) && disk.includes("x"), "the close's read landed and the ink is written with the file's").toBe(true);
		expect(rig.notices, "no word that the ink was not saved").not.toContain(NOT_SAVED);
	});
});
