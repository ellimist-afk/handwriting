/**
 * The automatic svg copy, driven through AutoSvgCopy over a vault, a note store and a pen held in memory. The copy's
 * text is checked against inkToSvg, the text "Export ink as SVG" writes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSvgCopy, COPY_EVERY_MS, SVG_COPY_OWED_KEY, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyCopySvg, inkToSvg, readSvgCopyMarker } from "../ink/SvgExport";

const ID = "page-lecture";
const NOTE = "Notes/Lecture.md";
const COPY = "Notes/Lecture.ink.svg";

function stroke(id: string, tool: "pen" | "highlighter" = "pen", xs: number[] = [10, 20, 30], y = 40, color?: string): InkStroke {
	const points = xs.map((x, i) => ({ x, y: y + i, pressure: 0.5, t: i * 8 }));
	return {
		id,
		tool,
		color: color ?? (tool === "pen" ? "#1e1e1e" : "#ffd60a"),
		width: 4,
		points,
		bbox: computeBBox(points, 4),
		createdAt: 0,
	};
}

interface Rig {
	host: AutoSvgCopyHost;
	files: Map<string, string>;
	/** Every create and modify, in order: [kind, path]. */
	writes: Array<[string, string]>;
	notes: Map<string, string>;
	ink: Map<string, InkStroke[]>;
	unread: Set<string>;
	/** Notes the store still holds whose file is gone. */
	gone: Set<string>;
	stamps: Map<string, string>;
	queued: Set<string>;
	pens: { down: number };
	lift(): void;
	storage: { value: unknown };
	on: { value: boolean };
	failCreate: { value: boolean };
	clock: { step: number; t: number };
}

function rig(seed?: { storage?: unknown; files?: Map<string, string> }): Rig {
	const files = seed?.files ?? new Map<string, string>();
	const mtimes = new Map<string, number>();
	let tick = 1;
	const writes: Array<[string, string]> = [];
	const notes = new Map<string, string>([[NOTE, ID]]);
	const ink = new Map<string, InkStroke[]>([[NOTE, [stroke("a"), stroke("b", "pen", [5, 15], 80)]]]);
	const unread = new Set<string>();
	const gone = new Set<string>();
	const stamps = new Map<string, string>([[ID, "stamp-1"]]);
	const queued = new Set<string>();
	const pens = { down: 0 };
	let waiters: Array<() => void> = [];
	const storage = { value: seed?.storage ?? null };
	const on = { value: true };
	const failCreate = { value: false };
	const clock = { step: 0, t: 0 };
	for (const p of files.keys()) mtimes.set(p, tick++);
	const host: AutoSvgCopyHost = {
		enabled: () => on.value,
		pathForPageId: (id) => [...notes].find(([, pid]) => pid === id)?.[0] ?? null,
		pageIdForPath: (path) => notes.get(path) ?? null,
		noteExists: (path) => notes.has(path) && !gone.has(path),
		strokes: (path) => (unread.has(path) ? null : (ink.get(path) ?? [])),
		noteInk: (path) => (unread.has(path) ? null : (ink.get(path) ?? [])),
		landedStamp: (id) => stamps.get(id),
		hasQueuedWrite: (id) => queued.has(id),
		watchPens: () => {},
		pensDown: () => pens.down > 0,
		untilPensUp: () =>
			new Promise<void>((resolve) => {
				waiters.push(resolve);
			}),
		exists: async (path) => files.has(path),
		read: async (path) => {
			const text = files.get(path);
			if (text === undefined) throw new Error(`no file ${path}`);
			return text;
		},
		stat: async (path) => (files.has(path) ? { mtime: mtimes.get(path)!, size: files.get(path)!.length } : null),
		create: async (path, text) => {
			if (failCreate.value) throw new Error("disk full");
			if (files.has(path)) throw new Error("File already exists.");
			files.set(path, text);
			mtimes.set(path, tick++);
			writes.push(["create", path]);
		},
		modify: async (path, text) => {
			if (!files.has(path)) throw new Error(`no file ${path}`);
			files.set(path, text);
			mtimes.set(path, tick++);
			writes.push(["modify", path]);
		},
		loadOwed: () => storage.value,
		saveOwed: (ids) => {
			storage.value = JSON.stringify(ids);
		},
		now: () => (clock.t += clock.step),
	};
	const lift = (): void => {
		pens.down = 0;
		const w = waiters;
		waiters = [];
		for (const wake of w) wake();
	};
	return { host, files, writes, notes, ink, unread, gone, stamps, queued, pens, lift, storage, on, failCreate, clock };
}

/** Lets every timer due within `ms` fire, and the work they start run. */
async function run(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

const expectedCopy = (strokes: readonly InkStroke[], stamp: string | undefined, pageId = ID): string =>
	inkToSvg(strokes, undefined, stamp !== undefined ? { pageId, stamp } : { pageId });

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("the copy's text", () => {
	it("is the export's text with the page and stamp on the root tag; the export carries no mark", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged("Other.md");
		await run();
		const exported = inkToSvg(r.ink.get(NOTE)!);
		const copy = r.files.get(COPY)!;
		expect(copy).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
		expect(copy).toBe(exported.replace(/^(<svg [^>]*?)>/, `$1 data-handwriting-copy="${ID}" data-handwriting-stamp="stamp-1">`));
		expect(readSvgCopyMarker(copy)).toEqual({ pageId: ID, stamp: "stamp-1" });
		expect(readSvgCopyMarker(exported)).toBeNull();
		expect(exported).not.toContain("data-handwriting");
	});

	it("the sliced build gives the whole build's text, and a pen down mid-build drops it and builds again after the lift", async () => {
		const r = rig();
		const many = Array.from({ length: 40 }, (_, i) =>
			stroke(`s${i}`, i % 5 === 0 ? "highlighter" : "pen", i % 7 === 0 ? [i] : [i, i + 10, i + 20], i * 3, i % 3 === 0 ? "#e03131" : undefined)
		);
		r.ink.set(NOTE, many);
		r.clock.step = 5; // every stroke goes past the slice
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged("Other.md");
		await vi.advanceTimersToNextTimerAsync();
		r.pens.down = 1;
		const atDown = r.clock.t;
		await run();
		expect(r.writes).toEqual([]);
		// With the pen held, every slice's timer turn comes, yet the build stops: the slice in flight and the one that
		// sees the pen read the clock (two reads each at most), not the rest of the strokes.
		await run(1000);
		expect(r.clock.t - atDown).toBeLessThanOrEqual(4 * r.clock.step);
		r.lift();
		// One timer turn per slice: the clock moves so each slice's turn comes.
		await run(1000);
		expect(r.writes).toEqual([["create", COPY]]);
		expect(r.files.get(COPY)).toBe(expectedCopy(many, "stamp-1"));
	});

	it("a hand export with no mark at the copy's name is never written over; the copy goes to -2", async () => {
		const files = new Map([[COPY, inkToSvg([stroke("old")])]]);
		const before = files.get(COPY);
		const r = rig({ files });
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
		expect(r.files.get(COPY)).toBe(before);
		expect(r.writes).toEqual([["create", "Notes/Lecture.ink-2.svg"]]);
		expect(readSvgCopyMarker(r.files.get("Notes/Lecture.ink-2.svg")!)?.pageId).toBe(ID);
	});

	it("an own copy at -2 is found again: the next change writes over it, and no -3 is made", async () => {
		const hand = inkToSvg([stroke("old")]);
		const r = rig({ files: new Map([[COPY, hand]]) });
		const two = "Notes/Lecture.ink-2.svg";
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
		expect(r.writes).toEqual([["create", two]]);
		r.ink.set(NOTE, [...r.ink.get(NOTE)!, stroke("c", "pen", [50, 60])]);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
		expect(r.writes).toEqual([["create", two], ["modify", two]]);
		expect(r.files.get(COPY)).toBe(hand);
		expect(r.files.has("Notes/Lecture.ink-3.svg")).toBe(false);
		expect(r.files.get(two)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
	});

	it("after a restart (a fresh copier) the marked file under the present name is written over; no second file", async () => {
		const files = new Map([[COPY, expectedCopy([stroke("old")], "stamp-0")]]);
		const r = rig({ files });
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
		expect(r.writes).toEqual([["modify", COPY]]);
		expect([...r.files.keys()]).toEqual([COPY]);
		expect(r.files.get(COPY)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
	});

	it("two devices on one vault: the second finds the first's copy by its mark, writes none for the same landed save, and writes over it after a change", async () => {
		const files = new Map<string, string>();
		const one = rig({ files });
		const first = new AutoSvgCopy(one.host);
		first.markOwed(ID);
		first.activeChanged(NOTE);
		first.activeChanged(null);
		await run();
		expect(one.writes).toEqual([["create", COPY]]);
		// The second device: the same vault files, its own copier and store, the same save landed.
		const two = rig({ files });
		const second = new AutoSvgCopy(two.host);
		second.opened(NOTE);
		await run();
		expect(two.writes).toEqual([]);
		two.ink.set(NOTE, [...two.ink.get(NOTE)!, stroke("c", "pen", [50, 60])]);
		two.stamps.set(ID, "stamp-2");
		second.markOwed(ID);
		second.activeChanged(NOTE);
		second.activeChanged(null);
		await run();
		expect(two.writes).toEqual([["modify", COPY]]);
		expect([...files.keys()]).toEqual([COPY]);
		expect(files.get(COPY)).toBe(expectedCopy(two.ink.get(NOTE)!, "stamp-2"));
	});

	it("a rename leaves the old copy byte-same; the next ink change writes the new name and the old stays", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
		const old = r.files.get(COPY);
		// Renamed: the note holds the page under its new name.
		r.notes.delete(NOTE);
		r.notes.set("Notes/Talk.md", ID);
		r.ink.set("Notes/Talk.md", r.ink.get(NOTE)!);
		await run(COPY_EVERY_MS * 2);
		expect(r.writes).toEqual([["create", COPY]]);
		r.ink.get("Notes/Talk.md")!.push(stroke("c", "pen", [1, 2, 3], 200));
		r.stamps.set(ID, "stamp-2");
		copier.markOwed(ID);
		copier.activeChanged("Notes/Talk.md");
		copier.activeChanged(null);
		await run();
		expect(r.writes).toEqual([["create", COPY], ["create", "Notes/Talk.ink.svg"]]);
		expect(r.files.get(COPY)).toBe(old);
	});

	it("a move leaves the old copy byte-same, and a delete writes nothing after it", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
		const old = r.files.get(COPY);
		r.notes.delete(NOTE);
		r.notes.set("Archive/Lecture.md", ID);
		// Moved, then a stroke added: a save of the same ink owes no copy.
		r.ink.set("Archive/Lecture.md", [...r.ink.get(NOTE)!, stroke("c", "pen", [1, 2, 3], 200)]);
		copier.markOwed(ID);
		copier.activeChanged("Archive/Lecture.md");
		copier.activeChanged(null);
		await run();
		expect(r.writes).toEqual([["create", COPY], ["create", "Archive/Lecture.ink.svg"]]);
		expect(r.files.get(COPY)).toBe(old);
		// Drawn on, then deleted while owed: the note is gone, nothing is written, and the debt goes with it.
		const moved = r.files.get("Archive/Lecture.ink.svg");
		r.ink.set("Archive/Lecture.md", [...r.ink.get("Archive/Lecture.md")!, stroke("d", "pen", [4, 5, 6], 220)]);
		copier.markOwed(ID);
		r.gone.add("Archive/Lecture.md");
		copier.hidden();
		await run(COPY_EVERY_MS * 2);
		expect(r.writes).toHaveLength(2);
		expect(r.files.get("Archive/Lecture.ink.svg")).toBe(moved);
		expect(copier.isOwed(ID)).toBe(false);
	});

	it("two notes on one page id each write only under their own name", async () => {
		const r = rig();
		r.notes.set("Notes/Copy of Lecture.md", ID);
		r.ink.set("Notes/Copy of Lecture.md", [stroke("z", "pen", [100, 110], 10)]);
		const theirs = expectedCopy([stroke("other")], "stamp-x");
		r.files.set("Notes/Copy of Lecture.ink.svg", theirs);
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
		expect(r.files.get("Notes/Copy of Lecture.ink.svg")).toBe(theirs);
		// The second note at its opening, with a stale stamp: its own name only.
		copier.opened("Notes/Copy of Lecture.md");
		await run();
		expect(r.writes).toEqual([["create", COPY], ["modify", "Notes/Copy of Lecture.ink.svg"]]);
		expect(r.files.get("Notes/Copy of Lecture.ink.svg")).toBe(expectedCopy([stroke("z", "pen", [100, 110], 10)], "stamp-1"));
		expect(r.files.get(COPY)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
	});
});

describe("when", () => {
	it("turning it on writes nothing: notes with ink, no change made, every trigger", async () => {
		const r = rig();
		r.notes.set("B.md", "page-b");
		r.ink.set("B.md", [stroke("b1")]);
		r.on.value = false;
		const copier = new AutoSvgCopy(r.host);
		r.on.value = true;
		copier.opened(NOTE);
		copier.opened("B.md");
		copier.activeChanged(null);
		copier.hidden();
		await copier.quit();
		await run(COPY_EVERY_MS * 2);
		expect(r.writes).toEqual([]);
		expect(r.files.size).toBe(0);
	});

	it("one ink write, then leaving the note: exactly one copy; a second leave with no change writes none", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.activeChanged(NOTE);
		copier.markOwed(ID);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
		copier.activeChanged(NOTE);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
	});

	it("the copy waits for the page's queued save, and takes the stamp that save landed", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		r.queued.add(ID);
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run(1000);
		expect(r.writes).toEqual([]);
		r.queued.delete(ID);
		r.stamps.set(ID, "stamp-2");
		await run(1000);
		expect(readSvgCopyMarker(r.files.get(COPY)!)).toEqual({ pageId: ID, stamp: "stamp-2" });
	});

	it("ink writes kept up for 5 minutes: a copy at 5 minutes, not before", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.activeChanged(NOTE);
		for (let s = 0; s < 290; s += 10) {
			copier.markOwed(ID);
			await run(10_000);
		}
		expect(r.writes).toEqual([]);
		await run(COPY_EVERY_MS - 290_000);
		expect(r.writes).toEqual([["create", COPY]]);
		// Marks after that copy, for a stroke added, arm a new five minutes.
		r.ink.set(NOTE, [...r.ink.get(NOTE)!, stroke("c", "pen", [50, 60])]);
		copier.markOwed(ID);
		await run(COPY_EVERY_MS - 1000);
		expect(r.writes).toHaveLength(1);
		await run(1000);
		expect(r.writes).toHaveLength(2);
	});

	it("the owed list survives a restart, so the next opening writes the copy", async () => {
		const r = rig();
		const first = new AutoSvgCopy(r.host);
		first.markOwed(ID);
		expect(JSON.parse(r.storage.value as string)).toEqual([ID]);
		first.dispose();
		await run();
		expect(r.writes).toEqual([]);
		const r2 = rig({ storage: r.storage.value, files: r.files });
		const second = new AutoSvgCopy(r2.host);
		expect(second.isOwed(ID)).toBe(true);
		second.opened(NOTE);
		await run();
		expect(r2.writes).toEqual([["create", COPY]]);
		expect(JSON.parse(r2.storage.value as string)).toEqual([]);
		expect(r2.host.loadOwed()).toBe("[]");
		expect(SVG_COPY_OWED_KEY).toBe("handwriting-svg-copy-owed");
	});

	it("a closed note's owed copy outlives a quit: the hide and the quit leave it owed, and the first opening after the restart writes it", async () => {
		const r = rig();
		r.unread.add(NOTE);
		const first = new AutoSvgCopy(r.host);
		first.markOwed(ID);
		first.hidden();
		await first.quit();
		first.dispose();
		await run(COPY_EVERY_MS);
		expect(r.writes, "no copy while the note's ink is not read").toEqual([]);
		expect(JSON.parse(r.storage.value as string)).toEqual([ID]);
		const r2 = rig({ storage: r.storage.value, files: r.files });
		const second = new AutoSvgCopy(r2.host);
		expect(second.isOwed(ID)).toBe(true);
		second.opened(NOTE);
		await run();
		expect(r2.writes).toEqual([["create", COPY]]);
		expect(JSON.parse(r2.storage.value as string)).toEqual([]);
	});

	it("leaving the app starts every owed copy without waiting for a queued save", async () => {
		const r = rig();
		r.queued.add(ID);
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
	});

	it("an owed note not open this session waits for its opening; a note whose ink is not read yet waits for the read", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		const holds = r.notes.get(NOTE)!;
		r.notes.delete(NOTE);
		copier.hidden();
		await run();
		expect(r.writes).toEqual([]);
		expect(copier.isOwed(ID)).toBe(true);
		r.notes.set(NOTE, holds);
		r.unread.add(NOTE);
		copier.opened(NOTE);
		await run(1000);
		expect(r.writes).toEqual([]);
		r.unread.delete(NOTE);
		await run(1000);
		expect(r.writes).toEqual([["create", COPY]]);
	});

	it("a save asked while the copy is being written keeps the page owed: the next leave writes the newer ink", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		const create = r.host.create;
		r.host.create = async (path, text) => {
			await create(path, text);
			r.host.create = create;
			r.ink.set(NOTE, [...r.ink.get(NOTE)!, stroke("d", "pen", [70, 80])]);
			copier.markOwed(ID);
		};
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
		expect(copier.isOwed(ID)).toBe(true);
		copier.activeChanged(NOTE);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([["create", COPY], ["modify", COPY]]);
		expect(r.files.get(COPY)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
	});
});

describe("never", () => {
	it("a copy due with a pen down is held until the lift, then written once", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		r.pens.down = 1;
		copier.markOwed(ID);
		await run(COPY_EVERY_MS);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		copier.hidden();
		await run(5000);
		expect(r.writes).toEqual([]);
		r.lift();
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
	});

	it("a pen down between the build and the write holds the write, and the copy is built again after the lift", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		const realExists = r.host.exists;
		let once = true;
		r.host.exists = async (path) => {
			if (once) {
				once = false;
				r.pens.down = 1;
			}
			return realExists(path);
		};
		copier.hidden();
		await run();
		expect(r.writes).toEqual([]);
		r.ink.get(NOTE)!.push(stroke("late", "pen", [7, 8, 9], 300));
		r.lift();
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
		expect(r.files.get(COPY)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
	});

	it("a copy write that fails is logged once and leaves the page owed", async () => {
		const r = rig();
		r.failCreate.value = true;
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		const logged = vi.mocked(console.error).mock.calls.filter(([m]) => String(m).includes("svg copy"));
		expect(logged).toHaveLength(1);
		expect(copier.isOwed(ID)).toBe(true);
		r.failCreate.value = false;
		copier.hidden();
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
		expect(copier.isOwed(ID)).toBe(false);
	});

	it("only the svg file is written; the note's text is byte-same", async () => {
		const files = new Map([[NOTE, "---\nhandwriting-page-id: page-lecture\n---\n# Lecture\n"]]);
		const before = files.get(NOTE);
		const r = rig({ files });
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		r.ink.set(NOTE, [...r.ink.get(NOTE)!, stroke("c", "pen", [50, 60])]);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		expect(r.files.get(NOTE)).toBe(before);
		expect(r.writes.every(([, p]) => p.endsWith(".svg"))).toBe(true);
		expect(r.writes).toHaveLength(2);
	});
});

describe("a save of the same ink", () => {
	it("the ink read, then a save of that same ink: no copy, and nothing owed after", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.activeChanged(NOTE);
		copier.inkRead(ID, r.ink.get(NOTE)!.map((s) => ({ ...s, createdAt: 99, points: s.points.map((p) => ({ ...p, t: p.t + 1 })) })));
		copier.markOwed(ID);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([]);
		expect(copier.isOwed(ID)).toBe(false);
	});

	it("the ink read, then a stroke added and saved: one copy; a later save of what the copy shows writes none", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.activeChanged(NOTE);
		copier.inkRead(ID, r.ink.get(NOTE)!);
		r.ink.set(NOTE, [...r.ink.get(NOTE)!, stroke("c", "pen", [50, 60])]);
		copier.markOwed(ID);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
		copier.activeChanged(NOTE);
		copier.markOwed(ID);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toHaveLength(1);
		expect(copier.isOwed(ID)).toBe(false);
	});

	it("a colour change, a width change, a moved stroke or a tool change on the same stroke ids is a change: one copy each", async () => {
		const base = (): InkStroke[] => [stroke("a"), stroke("b", "pen", [5, 15], 80)];
		const changes: Array<[string, (s: InkStroke[]) => InkStroke[]]> = [
			["colour", (s) => [{ ...s[0]!, color: "#ff0000" }, s[1]!]],
			["width", (s) => [{ ...s[0]!, width: 9 }, s[1]!]],
			["moved", (s) => [s[0]!, { ...s[1]!, bbox: { ...s[1]!.bbox, x: s[1]!.bbox.x + 30 } }]],
			["tool", (s) => [{ ...s[0]!, tool: "highlighter" }, s[1]!]],
		];
		for (const [name, change] of changes) {
			const r = rig();
			r.ink.set(NOTE, base());
			const copier = new AutoSvgCopy(r.host);
			copier.activeChanged(NOTE);
			copier.inkRead(ID, base());
			r.ink.set(NOTE, change(base()));
			copier.markOwed(ID);
			copier.activeChanged("Other.md");
			await run();
			expect(r.writes, name).toEqual([["create", COPY]]);
		}
	});

	it("a stroke turned 180 degrees about its centre, or flipped across the line through its first, middle and last points, is a change: one copy each", async () => {
		const shaped = (pts: Array<[number, number]>): InkStroke => {
			const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 }));
			return { id: "a", tool: "pen", color: "#1e1e1e", width: 4, points, bbox: computeBBox(points, 4), createdAt: 0 };
		};
		const ell = shaped([[10, 40], [10, 60], [30, 60]]);
		const cx = ell.bbox.x + ell.bbox.width / 2;
		const cy = ell.bbox.y + ell.bbox.height / 2;
		const turned = shaped(ell.points.map((p): [number, number] => [2 * cx - p.x, 2 * cy - p.y]));
		// First, middle and last points sit on y = 50, so the flip leaves them where they were.
		const wave = shaped([[10, 50], [15, 40], [20, 50], [25, 60], [30, 50]]);
		const flipped = shaped(wave.points.map((p): [number, number] => [p.x, 100 - p.y]));
		const cases: Array<[string, InkStroke, InkStroke]> = [
			["turned", ell, turned],
			["flipped", wave, flipped],
		];
		for (const [name, before, after] of cases) {
			// Same id, same box, same point count; a different drawing.
			expect(after.bbox, name).toEqual(before.bbox);
			expect(after.points.length, name).toBe(before.points.length);
			expect(inkToSvg([after]), name).not.toBe(inkToSvg([before]));
			const r = rig();
			r.ink.set(NOTE, [before]);
			const copier = new AutoSvgCopy(r.host);
			copier.activeChanged(NOTE);
			copier.inkRead(ID, [before]);
			r.ink.set(NOTE, [after]);
			copier.markOwed(ID);
			copier.activeChanged("Other.md");
			await run();
			expect(r.writes, name).toEqual([["create", COPY]]);
		}
	});

	it("a read while a copy is owed changes nothing: the change still gets its copy", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.activeChanged(NOTE);
		const before = r.ink.get(NOTE)!;
		copier.inkRead(ID, before);
		const after = [...before, stroke("c", "pen", [50, 60])];
		r.ink.set(NOTE, after);
		copier.markOwed(ID);
		copier.inkRead(ID, after);
		copier.activeChanged("Other.md");
		await run();
		expect(r.writes).toEqual([["create", COPY]]);
	});

	it("a stale copy found at opening is written even when the ink is what was read", async () => {
		const r = rig({ files: new Map([[COPY, expectedCopy([stroke("old")], "stamp-0")]]) });
		const copier = new AutoSvgCopy(r.host);
		copier.inkRead(ID, r.ink.get(NOTE)!);
		copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([["modify", COPY]]);
		expect(r.files.get(COPY)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
	});

	it("record: read while the setting was off, then turned on, then a save of the same ink: one true copy of the note's ink, written once", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		r.on.value = false;
		copier.inkRead(ID, r.ink.get(NOTE)!);
		r.on.value = true;
		copier.activeChanged(NOTE);
		copier.markOwed(ID);
		copier.activeChanged("Other.md");
		await run();
		console.log(`[record] read while off, turned on, same-ink save: writes ${JSON.stringify(r.writes)}`);
		expect(r.writes).toEqual([["create", COPY]]);
		expect(r.files.get(COPY), "a true copy of the note's ink").toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
		copier.activeChanged(NOTE);
		copier.markOwed(ID);
		copier.activeChanged("Other.md");
		await run();
		console.log(`[record] read while off, turned on, a second same-ink save: writes ${JSON.stringify(r.writes)}`);
		expect(r.writes, "written once: the next save of the same ink writes none").toHaveLength(1);
		expect(copier.isOwed(ID)).toBe(false);
	});
});

describe("the stamp at opening", () => {
	it("a copy with an older stamp at opening gives one write", async () => {
		const r = rig({ files: new Map([[COPY, expectedCopy([stroke("old")], "stamp-0")]]) });
		const copier = new AutoSvgCopy(r.host);
		copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([["modify", COPY]]);
		expect(r.files.get(COPY)).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
		copier.opened(NOTE);
		await run();
		expect(r.writes).toHaveLength(1);
	});

	it("an equal stamp gives none, and the file is byte-same", async () => {
		const same = expectedCopy([stroke("drawn elsewhere")], "stamp-1");
		const r = rig({ files: new Map([[COPY, same]]) });
		const copier = new AutoSvgCopy(r.host);
		copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([]);
		expect(r.files.get(COPY)).toBe(same);
	});

	it("no copy and not owed gives none", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([]);
	});

	it("setting off gives none, and turning it off drops what was owed", async () => {
		const r = rig({ files: new Map([[COPY, expectedCopy([stroke("old")], "stamp-0")]]) });
		r.on.value = false;
		const copier = new AutoSvgCopy(r.host);
		copier.opened(NOTE);
		copier.markOwed(ID);
		copier.hidden();
		await run(COPY_EVERY_MS * 2);
		expect(r.writes).toEqual([]);
		r.on.value = true;
		copier.markOwed(ID);
		copier.turnedOff();
		r.on.value = false;
		copier.hidden();
		await run(COPY_EVERY_MS * 2);
		expect(r.writes).toEqual([]);
		expect(copier.isOwed(ID)).toBe(false);
		expect(JSON.parse(r.storage.value as string)).toEqual([]);
	});

	it("a failed data save leaves the old stamp: the copy carries it, and the next opening writes again", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		// A stroke drawn; its save fails, so the landed stamp stays stamp-1.
		r.ink.get(NOTE)!.push(stroke("unsaved", "pen", [3, 4, 5], 400));
		copier.markOwed(ID);
		copier.hidden();
		await run();
		expect(readSvgCopyMarker(r.files.get(COPY)!)?.stamp).toBe("stamp-1");
		// The save lands later (a retry); at the next opening the stamps differ.
		r.stamps.set(ID, "stamp-2");
		const fresh = new AutoSvgCopy(r.host);
		fresh.opened(NOTE);
		await run();
		expect(r.writes).toEqual([["create", COPY], ["modify", COPY]]);
		expect(readSvgCopyMarker(r.files.get(COPY)!)?.stamp).toBe("stamp-2");
	});

	it("a save that lands while the copy is built does not put its stamp on the copy", async () => {
		const r = rig();
		r.clock.step = 5;
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await vi.advanceTimersToNextTimerAsync();
		r.stamps.set(ID, "stamp-2");
		await run();
		expect(readSvgCopyMarker(r.files.get(COPY)!)?.stamp).toBe("stamp-1");
	});

	it("a copy made before any save landed carries no stamp, and is written again at an opening once one has", async () => {
		const r = rig();
		r.stamps.delete(ID);
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		expect(readSvgCopyMarker(r.files.get(COPY)!)).toEqual({ pageId: ID });
		r.stamps.set(ID, "stamp-1");
		copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([["create", COPY], ["modify", COPY]]);
	});
});

describe("what the copy draws", () => {
	it("highlighter strokes sit under the pen in one group with the layer opacity", async () => {
		const r = rig();
		r.ink.set(NOTE, [stroke("p1"), stroke("h1", "highlighter", [0, 50], 10), stroke("h2", "highlighter", [0, 60], 30)]);
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		const copy = r.files.get(COPY)!;
		expect(copy).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
		const group = copy.indexOf('<g opacity="');
		expect(group).toBeGreaterThan(0);
		expect(copy.match(/<g opacity="/g)).toHaveLength(1);
		expect(copy.indexOf('fill="#1e1e1e"')).toBeGreaterThan(copy.indexOf("</g>"));
	});

	it("a one-point stroke becomes a disc", async () => {
		const r = rig();
		r.ink.set(NOTE, [stroke("dot", "pen", [25], 25)]);
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		const copy = r.files.get(COPY)!;
		expect(copy).toBe(expectedCopy(r.ink.get(NOTE)!, "stamp-1"));
		expect(copy).toMatch(/d="M [\d.]+ [\d.]+ a [\d.]+ [\d.]+ 0 1 0 [\d.]+ 0 a /);
	});

	it("a note whose ink was all deleted empties its own copy and makes none where there was none", async () => {
		const r = rig();
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		r.ink.set(NOTE, []);
		copier.markOwed(ID);
		copier.hidden();
		await run();
		expect(r.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-1" }));
		r.notes.set("Blank.md", "page-blank");
		r.ink.set("Blank.md", []);
		copier.markOwed("page-blank");
		copier.hidden();
		await run();
		expect([...r.files.keys()]).toEqual([COPY]);
	});

	it("no stroke lost or doubled: the copy holds one outline per stroke drawn", async () => {
		const r = rig();
		const strokes = Array.from({ length: 25 }, (_, i) => stroke(`n${i}`, "pen", [i, i + 5, i + 9], i * 4, i % 2 ? "#e03131" : undefined));
		r.ink.set(NOTE, strokes);
		r.clock.step = 5;
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.hidden();
		await run(1000);
		const copy = r.files.get(COPY)!;
		expect(copy).toBe(expectedCopy(strokes, "stamp-1"));
		// Each multi-point stroke opens one outline with "M x y L".
		expect(copy.match(/M [-\d.]+ [-\d.]+ L /g)).toHaveLength(25);
	});
});

describe("the mark", () => {
	it("a page id with markup in it is written escaped and read back whole", () => {
		const svg = inkToSvg([stroke("a")], undefined, { pageId: 'x"><script>&', stamp: "1:2:3" });
		expect(svg).not.toContain("<script>");
		expect(readSvgCopyMarker(svg)).toEqual({ pageId: 'x"><script>&', stamp: "1:2:3" });
	});
});
