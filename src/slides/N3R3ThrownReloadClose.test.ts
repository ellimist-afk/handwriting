/**
 * Tests a deck held by a live reload whose read
 * threw, with ink drawn under the hold, closed while the read still throws. Rig copied from SlidesGoneLook.test.ts:
 * real deck, PageStore and production poll; fake adapter and DOM. The only change to the rig is a read fault:
 * once armed, the first read of the live file passes (the poll's change check, PageStore.ts:886) and every later one
 * throws EBUSY (the pair step's read and the reload's read, then each retry).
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
	pollErrors: unknown[][];
	/** Arms the read fault: the next read of the live file passes, every later one throws, until `heal`. */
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
	const loads: string[] = [];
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
		sidecarThere: async (id) => (await store.resolveFor(id)).found,
		prepareExternalAdoption: (id, outgoing, again) => store.prepareExternalAdoption(id, outgoing, "slides", again),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		saveSidecarNow: (id, page) => store.saveNow(id, page),
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: (message) => void notices.push(message),
		buildId: "n3-r3-thrown-reload-close",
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
	async function pollFor(seconds: number): Promise<void> {
		for (let i = 0; i < seconds; i++) {
			await vi.advanceTimersByTimeAsync(1000);
			fireTick();
			await pending;
			for (let j = 0; j < 20; j++) await vi.advanceTimersByTimeAsync(0);
		}
	}
	return {
		fake, store, deck, reveal, doc, notices, loads, pollErrors, pollFor,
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

/** Stroke ids in the live file (read past the fault), "damaged", or null with no file. */
function diskState(rig: Rig): string[] | "damaged" | null {
	const text = rig.fake.files.get(LIVE);
	if (text === undefined) return null;
	const parsed = parsePage(text, SIDECAR);
	return parsed.damaged ? "damaged" : parsed.data.strokes.map((s) => s.id);
}

function evidence(name: string, rig: Rig): void {
	console.log(`[N3-R3-01 ${name}] ` + JSON.stringify({
		reloadDamaged: reloadDamaged(rig),
		disk: diskState(rig),
		deck: deckIds(rig),
		loads: rig.loads.length,
		thrownReads: rig.thrownReads(),
		notices: rig.notices,
		adapterWrites: rig.fake.writes(),
		pollErrors: rig.pollErrors.map((e) => String(e[e.length - 1])),
	}));
}

/** A sound load; another device's change lands; the change check reads it, then every later read throws. */
async function heldOnThrownReload(): Promise<{ rig: Rig; drawn: string }> {
	const rig = await mount(sound("s1"));
	await rig.pollFor(10);
	expect(deckIds(rig), "premise: the sound file loaded").toEqual(["s1"]);
	expect(rig.store.hasQueuedWrite(SIDECAR), "premise: the load's own save has landed").toBe(false);
	rig.armReadFault();
	rig.fake.externalWrite(LIVE, sound("s1", "x"));
	await rig.pollFor(8);
	expect(rig.thrownReads(), "premise: the live reload's reads threw").toBeGreaterThan(0);
	expect(reloadDamaged(rig), "premise: the deck holds on the thrown reload").toBe(true);
	expect(deckIds(rig), "premise: nothing was adopted from the unread file").toEqual(["s1"]);
	draw(rig);
	const drawn = deckIds(rig).find((id) => id !== "s1");
	expect(drawn, "premise: the pen stroke is on the slide").toBeDefined();
	return { rig, drawn: drawn! };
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

describe("N3-R3-01: a deck held by a live reload whose read threw, closed while it still throws", () => {
	it("cell: the ink drawn under the hold is written, or the reader is told", async () => {
		const { rig, drawn } = await heldOnThrownReload();
		await rig.pollFor(30);
		expect(reloadDamaged(rig), "premise: still held after 30 s of throwing reads").toBe(true);
		await close(rig);
		evidence("cell closed", rig);
		const disk = diskState(rig);
		const written = Array.isArray(disk) && disk.includes(drawn);
		const told = rig.notices.length > 0;
		expect(written || told, "the ink drawn under the hold is written, or the reader is told").toBe(true);
	});

	it("control: the read heals before the close; the hold lifts and the ink drawn is written", async () => {
		const { rig, drawn } = await heldOnThrownReload();
		await rig.pollFor(10);
		rig.heal();
		await rig.pollFor(15);
		evidence("control healed", rig);
		expect(reloadDamaged(rig), "the hold lifted on a sound read").toBe(false);
		await close(rig);
		evidence("control closed", rig);
		const disk = diskState(rig);
		expect(Array.isArray(disk) && disk.includes(drawn), "the ink drawn is written").toBe(true);
	});
});
