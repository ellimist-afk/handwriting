import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PageStore, newPageWriter } from "../persistence/PageStore";
import { gate } from "../persistence/FakeAdapter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { findInkOffPage } from "../recover/FindInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { activeSlidesActions, sectionHash, setSlidesInk, settleSlidesInk, slidesSidecarId, type SlidesDeck, type SlidesInkHost } from "./SlidesInkSurface";
import { slidesNoteIdChanged } from "./SlidesPersistence";
import { pageOfSlide } from "./SlidesSections";

const DECK = "Deck.md";
const ID = slidesSidecarId("note-1");
const LIVE = `.handwriting/${ID}.json`;
const NOT_JSON = "{ this is not json";

class FlakyAdapter extends ListingAdapter {
	failLive = false;
	liveGate: Promise<void> | null = null;
	async read(path: string): Promise<string> {
		if (path === LIVE && this.liveGate) await this.liveGate;
		if (path === LIVE && this.failLive) throw new Error("EIO injected read");
		return super.read(path);
	}
}

function storedStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 40, pressure: 0.5, t: 0 }, { x: 80, y: 70, pressure: 0.5, t: 10 }, { x: 120, y: 100, pressure: 0.5, t: 20 }];
	return { id, page: pageOfSlide(0), tool: "pen", color: "#123456", width: 2, points, bbox: computeBBox(points, 2),
		createdAt: 1000, widthMode: "uniform", pressureProfile: "exp7", pressureSensitivity: "on" };
}

function storedPage(ids = ["x"]): PageData {
	return { ...emptyPage(ID), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
		slides: [{ index: 0, hash: sectionHash("slide 0") }], strokes: ids.map(storedStroke) };
}
const sound = (ids?: string[]): string => serializePage(storedPage(ids));
const newer = (ids?: string[]): string => serializePage(storedPage(ids), 3);

type Plugin = {
	flushOnQuit(tasks: { add: (run: () => Promise<void>) => void }): void;
	flushOnHide(): void;
	finishPersistence(): Promise<void>;
};
type Open = { deck: SlidesDeck; reveal: FakeEl; container: FakeEl };

function rig(bytes: string, opts: { failLive?: boolean; locked?: boolean; partialErase?: boolean; newerNote?: boolean } = {}) {
	const fake = new FlakyAdapter();
	fake.dirs.add(".handwriting");
	fake.externalWrite(LIVE, bytes);
	fake.failLive = opts.failLive ?? false;
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	const writer = newPageWriter("slides");
	const doc = new FakeDoc();
	const scans: Array<() => void> = [];
	vi.stubGlobal("MutationObserver", class {
		constructor(cb: () => void) { scans.push(cb); }
		observe(): void {}
		disconnect(): void {}
	});
	vi.stubGlobal("activeDocument", doc);
	const notices: string[] = [];
	const lock = { on: opts.locked ?? false };
	let fresh = 0;
	const host: SlidesInkHost = {
		documents: () => [doc as unknown as Document],
		activeFilePath: () => DECK,
		readSource: async () => "slide 0",
		readPageId: () => (opts.newerNote ? null : "note-1"),
		claimId: async () => (opts.newerNote ? { pageId: "note-1", futureVersion: 99 } : { pageId: "note-1" }),
		newPageId: () => `kept-${++fresh}`,
		loadSidecar: (id, options) => store.load(id, options),
		scheduleSidecar: (id, page) => store.schedule(id, page, writer),
		hasQueuedSidecar: (id) => store.hasQueuedWrite(id),
		sidecarThere: async (id) => (await store.resolveFor(id)).found,
		saveSidecarNow: (id, page) => store.saveNow(id, page, writer),
		duplicateLockedWith: () => (lock.on ? "Other.md" : null),
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => !opts.partialErase,
		notify: (m) => void notices.push(m),
		buildId: "slides-keep-held",
	};
	setSlidesInk(true, host);
	const plugin = Object.create(HandwritingPlugin.prototype) as Plugin;
	Object.assign(plugin, {
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		settings: { pageOwners: {} },
		flushSettings: async () => {},
		manifest: { version: "slides-keep-held" },
	});
	let time = 0;
	const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0); };
	const open = async (): Promise<Open> => {
		const container = new FakeEl("div", doc);
		const reveal = new FakeEl("div", doc);
		const slides = new FakeEl("div", doc);
		reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
		reveal.clientWidth = 1000; reveal.clientHeight = 800;
		slides.rect = { left: 20, top: 25, width: 480, height: 350 };
		slides.clientWidth = 960; slides.clientHeight = 700;
		const section = new FakeEl("section", doc);
		section.textContent = "slide 0";
		section.classes.add("present");
		slides.children.push(section);
		(container as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => s === ".reveal" ? reveal : null;
		(reveal as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => s === ".slides" ? slides : null;
		doc.container = container;
		for (const scan of scans) scan();
		const deck = activeSlidesActions(doc as unknown as Document) as unknown as SlidesDeck;
		expect(deck, "the scan built a live deck").not.toBeNull();
		await settle();
		doc.flushFrames();
		return { deck, reveal, container };
	};
	const pointer = (reveal: FakeEl, type: string, x: number, y: number, buttons: number): void => {
		reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons, button: 0,
			clientX: x, clientY: y, pressure: 0.5, timeStamp: (time += 20), preventDefault: () => undefined, stopPropagation: () => undefined });
	};
	const ids = (o: Open): string[] => [...o.deck.strokes.values()].flat().map((s) => s.id);
	const draw = (o: Open, at = 200): string => {
		const before = new Set(ids(o));
		pointer(o.reveal, "pointerdown", at, at, 1);
		pointer(o.reveal, "pointermove", at + 50, at + 50, 1);
		pointer(o.reveal, "pointermove", at + 100, at + 100, 1);
		doc.flushFrames();
		pointer(o.reveal, "pointerup", at + 100, at + 100, 0);
		doc.flushFrames();
		const added = ids(o).filter((id) => !before.has(id));
		expect(added, "the stroke committed on the deck").toHaveLength(1);
		return added[0]!;
	};
	const cut = (o: Open, x: number, y: number): string[] => {
		const before = new Set(ids(o));
		for (let i = 0; i <= 10; i++) pointer(o.reveal, i === 0 ? "pointerdown" : "pointermove", x, y - 20 + i * 4, 33);
		pointer(o.reveal, "pointerup", x, y + 20, 0);
		doc.flushFrames();
		const pieces = ids(o).filter((id) => !before.has(id));
		expect(pieces, "fixture: the eraser cut the stroke in two").toHaveLength(2);
		return pieces;
	};
	const close = async (o: Open): Promise<void> => {
		(o.container as unknown as { isConnected: boolean }).isConnected = false;
		doc.container = null as never;
		for (const scan of scans) scan();
		await settle();
		await settleSlidesInk(2000);
		await vi.advanceTimersByTimeAsync(3000);
		await store.flush();
		await settle();
	};
	const quit = async (): Promise<number> => {
		const tasks: Array<() => Promise<void>> = [];
		plugin.flushOnQuit({ add: (run) => tasks.push(run) });
		let done = false;
		void Promise.all(tasks.map((run) => run())).then(() => { done = true; });
		for (let i = 0; i < 40 && !done; i++) await vi.advanceTimersByTimeAsync(100);
		expect(done, "the quit's tasks settled").toBe(true);
		return tasks.length;
	};
	const hide = async (): Promise<void> => {
		plugin.flushOnHide();
		await settle();
	};
	const unload = async (): Promise<void> => {
		setSlidesInk(false);
		const done = plugin.finishPersistence();
		for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(500);
		await done;
		await settle();
	};
	const others = (): string[] => [...fake.files.keys()].filter((path) => path.startsWith(".handwriting/") && path !== LIVE);
	const keptHolding = (id: string): string[] => others().filter((path) => fake.files.get(path)!.includes(id));
	const listed = async (path: string) => {
		const found = await findInkOffPage(fake, [".handwriting"], { censusReady: true, notesFor: (id) => (id === "note-1" ? [DECK] : []), pdfHeadAt: async () => null });
		expect(found.ready).toBe(true);
		return found.rows.find((row) => row.path === path) ?? null;
	};
	const strokesIn = (path: string): string[] => {
		const text = fake.files.get(path);
		if (text === undefined) return [];
		const parsed = parsePage(text, path.slice(".handwriting/".length, -".json".length));
		expect(parsed.damaged, `${path} reads`).toBeFalsy();
		return parsed.data.strokes.map((s) => s.id);
	};
	return { fake, store, lock, open, draw, cut, ids, close, quit, hide, unload, keptHolding, others, listed, strokesIn, notices, settle };
}

type Rig = ReturnType<typeof rig>;

async function expectKept(r: Rig, ids: string[], live: string): Promise<string> {
	const kept = r.keptHolding(ids[0]!);
	expect(kept, "the ink drawn on the presentation is in one page of its own").toHaveLength(1);
	const path = kept[0]!;
	expect(path, "under a fresh Slides id").toMatch(/^\.handwriting\/kept-\d+\.slides\.json$/);
	expect(r.strokesIn(path).sort(), "that page holds the ink drawn here, whole, and not the file's own").toEqual([...ids].sort());
	expect(await r.listed(path), "Recover ink lists the kept page").toMatchObject({ kind: "live", notes: [], presentation: true });
	expect(r.fake.files.get(LIVE), "the deck's own file keeps its bytes").toBe(live);
	return path;
}

async function reloadHeld(bytes: string, failLive: boolean): Promise<{ r: Rig; o: Open }> {
	const r = rig(sound());
	const o = await r.open();
	expect(o.deck.futureLocked || o.deck.reloadDamaged, "fixture: the file loaded sound").toBe(false);
	r.fake.externalWrite(LIVE, bytes);
	r.fake.failLive = failLive;
	await o.deck.reloadExternal(ID);
	await r.settle();
	expect(o.deck.reloadDamaged, "fixture: the live reload holds the deck").toBe(true);
	return { r, o };
}

const HOLDS: Record<string, () => Promise<{ r: Rig; o: Open; id: string; live: string }>> = {
	"a newer file": async () => {
		const live = newer();
		const r = rig(live);
		const o = await r.open();
		expect(o.deck.futureLocked, "fixture: the deck is read-only").toBe(true);
		expect(r.ids(o), "fixture: the newer file's ink is shown").toEqual(["x"]);
		const id = r.draw(o);
		expect(r.notices.join(" | "), "fixture: the reader was told").toMatch(/newer Handwriting/);
		return { r, o, id, live };
	},
	"a damaged file": async () => {
		const r = rig(NOT_JSON);
		const o = await r.open();
		expect(o.deck.futureLocked, "fixture: the deck holds its writes").toBe(true);
		const id = r.draw(o);
		expect(r.notices.join(" | "), "fixture: the reader was told").toMatch(/could not be read/);
		return { r, o, id, live: NOT_JSON };
	},
	"a file not read yet": async () => {
		const live = sound();
		const r = rig(live, { failLive: true });
		const o = await r.open();
		expect(o.deck.coldReadPending, "fixture: the first read threw and has not landed").toBe(true);
		const id = r.draw(o);
		expect(r.notices.join(" | "), "fixture: the reader was told").toMatch(/could not be read yet/);
		return { r, o, id, live };
	},
	"a live reload whose reads throw": async () => {
		const live = sound(["x", "y"]);
		const { r, o } = await reloadHeld(live, true);
		return { r, o, id: r.draw(o), live };
	},
	"a live reload that found the file damaged": async () => {
		const { r, o } = await reloadHeld(NOT_JSON, false);
		return { r, o, id: r.draw(o), live: NOT_JSON };
	},
	"a duplicate lock that lifted onto a file whose reads throw": async () => {
		const live = sound();
		const r = rig(live, { locked: true });
		const o = await r.open();
		const id = r.draw(o);
		r.fake.failLive = true;
		r.lock.on = false;
		slidesNoteIdChanged(DECK, true);
		await r.settle();
		expect(o.deck.reloadDamaged, "fixture: the lift's read threw and holds the deck").toBe(true);
		return { r, o, id, live };
	},
	"a note that declares a newer format": async () => {
		const live = sound();
		const r = rig(live, { newerNote: true });
		const o = await r.open();
		const id = r.draw(o);
		await r.settle();
		expect(o.deck.futureLocked, "fixture: the claim found a newer note").toBe(true);
		return { r, o, id, live };
	},
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "debug").mockImplementation(() => undefined);
});
afterEach(() => {
	setSlidesInk(false);
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe.each(Object.keys(HOLDS))("ink drawn on a presentation held on %s is kept as a page of its own", (hold) => {
	it("at the close", async () => {
		const { r, o, id, live } = await HOLDS[hold]!();
		await r.close(o);
		await expectKept(r, [id], live);
	});

	it("at quit", async () => {
		const { r, id, live } = await HOLDS[hold]!();
		expect(await r.quit(), "the quit waits on the ink drawn here").toBeGreaterThan(0);
		await expectKept(r, [id], live);
	});

	it("at hide, and a close with nothing new does not write it again", async () => {
		const { r, o, id, live } = await HOLDS[hold]!();
		await r.hide();
		const path = await expectKept(r, [id], live);
		const writes = (): number => r.fake.writes().filter((w) => w.includes(path)).length;
		await vi.advanceTimersByTimeAsync(3000);
		const afterHide = writes();
		await r.close(o);
		expect(writes(), "the close does not write the kept page again").toBe(afterHide);
		await expectKept(r, [id], live);
	});

	it("at hide, and a quit while the hide's write is still on its way waits for it", async () => {
		const { r, id, live } = await HOLDS[hold]!();
		const write = r.fake.write.bind(r.fake);
		let sent = 0;
		r.fake.write = async (path, data) => {
			if (sent++ === 0) await new Promise<void>((done) => void window.setTimeout(done, 400));
			await write(path, data);
		};
		await r.hide();
		expect(sent, "premise: sent").toBe(1);
		expect(r.keptHolding(id), "premise: not landed").toEqual([]);
		expect(await r.quit(), "the quit waits for it").toBeGreaterThan(0);
		await expectKept(r, [id], live);
	});

	it("at unload", async () => {
		const { r, id, live } = await HOLDS[hold]!();
		await r.unload();
		await expectKept(r, [id], live);
	});
});

describe("the page a held presentation's ink is kept in", () => {
	it("is one per deck: a stroke drawn after a hide joins the first in the same page at the close", async () => {
		const { r, o, id, live } = await HOLDS["a newer file"]!();
		await r.hide();
		const first = await expectKept(r, [id], live);
		const second = r.draw(o, 300);
		await r.close(o);
		expect(await expectKept(r, [id, second], live), "the same page").toBe(first);
	});

	it("is written at the close when it could not be built at a hide", async () => {
		const { r, o, id, live } = await HOLDS["a newer file"]!();
		const slots = vi.spyOn(o.deck.visualSlots, "get").mockImplementation(() => {
			throw new Error("injected: no slide table");
		});
		await r.hide();
		slots.mockRestore();
		expect(r.others(), "fixture: the hide built no page").toEqual([]);
		expect(console.error).toHaveBeenCalledWith("[handwriting] held slides ink at hide failed", expect.any(Error));
		await r.close(o);
		await expectKept(r, [id], live);
	});

	it("is not written over by the next presentation of the same note", async () => {
		const { r, o, id, live } = await HOLDS["a newer file"]!();
		await r.close(o);
		const first = await expectKept(r, [id], live);
		const again = await r.open();
		const next = r.draw(again, 300);
		await r.close(again);
		expect(await expectKept(r, [next], live), "a page of its own").not.toBe(first);
		await expectKept(r, [id], live);
	});

	it("is written while hidden when a read open at the hide lands on a newer file", async () => {
		const live = newer();
		const r = rig(live);
		const read = gate();
		r.fake.liveGate = read.promise;
		const o = await r.open();
		expect(o.deck.loaded, "fixture: the first read is still open").toBe(false);
		const id = r.draw(o);
		await r.hide();
		expect(r.others(), "fixture: nothing is kept while the read may still land").toEqual([]);
		r.fake.liveGate = null;
		read.release();
		await r.settle();
		expect(o.deck.futureLocked, "fixture: the read landed on a newer file").toBe(true);
		await expectKept(r, [id], live);
	});

	it("holds a stroke drawn here in the pieces the eraser left, and no piece of the file's own strokes", async () => {
		const live = newer();
		const r = rig(live, { partialErase: true });
		const o = await r.open();
		r.draw(o);
		const pieces = r.cut(o, 250, 250);
		r.cut(o, 60, 60);
		await r.close(o);
		await expectKept(r, pieces, live);
	});
});

describe("controls", () => {
	it("a writable deck saves the stroke to its own file at the close, and writes nothing else", async () => {
		const r = rig(sound());
		const o = await r.open();
		const id = r.draw(o);
		await r.close(o);
		expect(r.strokesIn(LIVE), "the deck's own file holds the stroke").toEqual(["x", id]);
		expect(r.others(), "no page of its own").toEqual([]);
	});

	it.each(["a file not read yet", "a live reload whose reads throw"])("%s, read again before the close: the ink goes to the deck's own file, and nothing else is written", async (hold) => {
		const { r, o, id } = await HOLDS[hold]!();
		r.fake.failLive = false;
		await o.deck.reloadExternal(ID);
		await r.close(o);
		expect(r.strokesIn(LIVE), "the deck's own file holds the stroke").toContain(id);
		expect(r.others(), "no page of its own").toEqual([]);
	});

	it.each([["a sound file", sound()], ["a newer file", newer()]])("a duplicate-locked deck on %s keeps its ink off every file at hide, quit and close, as before", async (_name, bytes) => {
		const r = rig(bytes, { locked: true });
		const o = await r.open();
		r.draw(o);
		await r.hide();
		await r.quit();
		await r.close(o);
		expect(r.fake.files.get(LIVE), "the shared file is as it was").toBe(bytes);
		expect(r.others(), "no page of its own").toEqual([]);
	});

	it.each([["nothing done", false], ["only a stroke of the file's cut", true]])("a deck held on a newer file with %s writes nothing at hide, quit and close", async (_name, erase) => {
		const live = newer();
		const r = rig(live, { partialErase: true });
		const o = await r.open();
		if (erase) r.cut(o, 60, 60);
		await r.hide();
		expect(await r.quit(), "nothing for the quit to wait on").toBe(0);
		await r.close(o);
		expect(r.fake.files.get(LIVE), "the deck's own file is as it was").toBe(live);
		expect(r.others(), "no page of its own").toEqual([]);
	});
});
