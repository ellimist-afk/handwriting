/** When the automatic svg copy leaves a file alone: read-only ink, a page that never held a stroke, an empty file at a copy name. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSvgCopy, COPY_EVERY_MS, OPEN_READ_WAIT_MS, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { markOwedOnSaves, svgCopyHost, tellInkReads } from "./AutoSvgCopyHost";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyCopySvg, inkToSvg } from "../ink/SvgExport";
import { emptyPage } from "../model/PageData";
import type { PageStore } from "../persistence/PageStore";
import type { HandwritingPlugin } from "../main";

const ID = "page-guard";
const NOTE = "Guard/Lecture.md";
const COPY = "Guard/Lecture.ink.svg";
const SIBLING = "Guard/Lecture.ink-2.svg";

function stroke(id: string, xs: number[] = [10, 20, 30], y = 40): InkStroke {
	const points = xs.map((x, i) => ({ x, y: y + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e1e1e", width: 4, points, bbox: computeBBox(points, 4), createdAt: 0 };
}

/** A copy another device made of the page's ink, under the stamp of that device's save. */
const theirCopy = (): string => inkToSvg([stroke("theirs"), stroke("more", [5, 15], 80)], undefined, { pageId: ID, stamp: "stamp-theirs" });
const copyOf = (strokes: readonly InkStroke[], stamp: string): string => inkToSvg(strokes, undefined, { pageId: ID, stamp });
/** Every file the copy could have made beside the note. */
const besideNote = (files: Map<string, string>): string[] => [...files.keys()].filter((p) => p.startsWith("Guard/Lecture.ink")).sort();

/** A copier over one note and a vault in memory. A failed create can leave an empty file, as a cut-off write does. */
function rig(seed: Array<[string, string]> = []) {
	const files = new Map(seed);
	let tick = 1;
	const mtimes = new Map<string, number>([...files.keys()].map((p) => [p, tick++]));
	const writes: string[] = [];
	const page = { ink: [] as InkStroke[], stamp: "stamp-mine" as string | undefined };
	const fail = { create: false, modify: false };
	const on = { value: true };
	const host: AutoSvgCopyHost = {
		enabled: () => on.value,
		pathForPageId: (id) => (id === ID ? NOTE : null),
		pageIdForPath: (path) => (path === NOTE ? ID : null),
		noteExists: (path) => path === NOTE,
		strokes: () => page.ink,
		noteInk: () => page.ink,
		landedStamp: () => page.stamp,
		hasQueuedWrite: () => false,
		watchPens: () => {},
		pensDown: () => false,
		untilPensUp: async () => {},
		exists: async (path) => files.has(path),
		read: async (path) => {
			const text = files.get(path);
			if (text === undefined) throw new Error(`no file ${path}`);
			return text;
		},
		stat: async (path) => (files.has(path) ? { mtime: mtimes.get(path)!, size: files.get(path)!.length } : null),
		create: async (path, text) => {
			if (files.has(path)) throw new Error("File already exists.");
			if (fail.create) {
				files.set(path, "");
				mtimes.set(path, tick++);
				writes.push(`create ${path}, cut off`);
				throw new Error("disk full");
			}
			files.set(path, text);
			mtimes.set(path, tick++);
			writes.push(`create ${path}`);
		},
		modify: async (path, text) => {
			if (!files.has(path)) throw new Error(`no file ${path}`);
			if (fail.modify) {
				writes.push(`modify ${path}, refused`);
				throw new Error("disk full");
			}
			files.set(path, text);
			mtimes.set(path, tick++);
			writes.push(`modify ${path}`);
		},
		loadOwed: () => null,
		saveOwed: () => {},
	};
	return { host, files, writes, page, fail, on };
}

/** Lets every timer due within `ms` fire, and the work they start run. */
async function run(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

async function quit(copier: AutoSvgCopy): Promise<void> {
	const done = copier.quit();
	await run();
	await done;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	inlineInk.byPath.delete(NOTE);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("cell 1: a note whose ink is held read-only", () => {
	type Lock = "futureLocked" | "legacyLocked" | "duplicateLocked";
	type Road = "made" | "rewritten" | "emptied";
	const LOCKS: [string, Lock][] = [
		["a newer format", "futureLocked"],
		["a canvas page", "legacyLocked"],
		["a page id another note shares", "duplicateLocked"],
	];
	const ROADS: Road[] = ["made", "rewritten", "emptied"];
	const cases = LOCKS.flatMap(([why, lock]) => ROADS.map((road) => [why, road, lock] as const));

	/** The copier reads the note's ink through the plugin's host, over the real inline ink store. */
	function lockedRig(lock: Lock | null, ink: InkStroke[], seed: Array<[string, string]>) {
		const rec = inlineInk.record(NOTE);
		rec.load = "yes";
		rec.pageId = ID;
		rec.strokes = ink;
		if (lock !== null) rec[lock] = true;
		const plugin = { app: { vault: {} }, exportedStrokes: (path: string) => inlineInk.strokes(path), store: {} } as unknown as HandwritingPlugin;
		const real = svgCopyHost(plugin, () => true);
		const r = rig(seed);
		r.page.stamp = "stamp-mine";
		const copier = new AutoSvgCopy({ ...r.host, strokes: real.strokes, noteInk: real.noteInk, readOnly: real.readOnly });
		return { ...r, copier };
	}

	it.each(cases)("held by %s: no copy is %s, at opening, a save, the hide or the quit", async (_why, road, lock) => {
		const ink = road === "emptied" ? [] : [stroke("mine")];
		const seed: Array<[string, string]> = road === "made" ? [] : [[COPY, theirCopy()]];
		const r = lockedRig(lock, ink, seed);
		// The page held a stroke on this device earlier.
		if (road === "emptied") r.copier.inkRead(ID, [stroke("earlier")]);
		r.copier.opened(NOTE);
		await run(OPEN_READ_WAIT_MS + 1000);
		r.copier.markOwed(ID);
		r.copier.hidden();
		await run();
		await quit(r.copier);
		expect(r.writes, "nothing written").toEqual([]);
		expect(besideNote(r.files), "the files beside the note").toEqual(road === "made" ? [] : [COPY]);
		if (road !== "made") expect(r.files.get(COPY), "the copy byte for byte").toBe(theirCopy());
	});

	it("premise: the same note, writable, has its stale copy rewritten at opening", async () => {
		const r = lockedRig(null, [stroke("mine")], [[COPY, theirCopy()]]);
		r.copier.opened(NOTE);
		await run(OPEN_READ_WAIT_MS + 1000);
		expect(r.writes).toEqual([`modify ${COPY}`]);
		expect(r.files.get(COPY)).toBe(copyOf([stroke("mine")], "stamp-mine"));
	});
});

describe("cell 2: a device whose page never held a stroke", () => {
	const ROADS: [string, (c: AutoSvgCopy) => Promise<void>][] = [
		["at opening", async (c) => {
			c.opened(NOTE);
			await run();
		}],
		["after a paper choice saved the empty page", async (c) => {
			c.markOwed(ID);
			await run(COPY_EVERY_MS);
		}],
		["at the hide", async (c) => {
			c.markOwed(ID);
			c.hidden();
			await run();
		}],
		["at the quit", async (c) => {
			c.markOwed(ID);
			await quit(c);
		}],
	];

	it.each(ROADS)("%s: the copy another device made stays byte for byte, and nothing is owed after", async (_road, act) => {
		const r = rig([[COPY, theirCopy()]]);
		const copier = new AutoSvgCopy(r.host);
		await act(copier);
		await quit(copier);
		expect(r.writes, "nothing written").toEqual([]);
		expect(r.files.get(COPY), "the copy byte for byte").toBe(theirCopy());
		expect(copier.isOwed(ID), "nothing owed").toBe(false);
	});

	it("read empty from its own file, then opened with a stamp the copy does not carry: the copy stays", async () => {
		const r = rig([[COPY, theirCopy()]]);
		const copier = new AutoSvgCopy(r.host);
		copier.inkRead(ID, []);
		copier.opened(NOTE);
		await run();
		await quit(copier);
		expect(r.writes).toEqual([]);
		expect(r.files.get(COPY)).toBe(theirCopy());
	});

	it("a device that read the page with ink and then erased the last stroke still empties the copy", async () => {
		const r = rig([[COPY, theirCopy()]]);
		const copier = new AutoSvgCopy(r.host);
		copier.inkRead(ID, [stroke("theirs")]);
		r.page.ink = [];
		copier.markOwed(ID);
		await quit(copier);
		expect(r.writes).toEqual([`modify ${COPY}`]);
		expect(r.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-mine" }));
	});

	/** The copier behind the plugin's save wrapper: each save hands the page as this device holds it. */
	function saving() {
		const r = rig([[COPY, theirCopy()]]);
		const copier = new AutoSvgCopy(r.host);
		const store = { schedule: vi.fn(), saveNow: vi.fn(async () => {}) } as unknown as PageStore;
		markOwedOnSaves(store, copier);
		const save = (strokes: InkStroke[]): void => {
			r.page.ink = strokes;
			store.schedule(ID, { ...emptyPage(ID), surface: "inline", strokes });
		};
		return { ...r, copier, save };
	}

	it("a paper choice saved through the save wrapper, the page empty: the copy stays at the timer", async () => {
		const s = saving();
		s.save([]);
		await run(COPY_EVERY_MS);
		await quit(s.copier);
		expect(s.writes).toEqual([]);
		expect(s.files.get(COPY)).toBe(theirCopy());
	});

	it("a device that drew a stroke and then erased it, both saved, still empties the copy at the timer", async () => {
		const s = saving();
		s.save([stroke("drawn")]);
		await run();
		s.save([]);
		await run(COPY_EVERY_MS);
		expect(s.writes).toEqual([`modify ${COPY}`]);
		expect(s.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-mine" }));
	});

	it("a stroke saved while the setting was off still counts: turned on, the last stroke erased, the copy is emptied", async () => {
		const s = saving();
		s.on.value = false;
		s.save([stroke("drawn")]);
		await run();
		s.on.value = true;
		s.save([]);
		await quit(s.copier);
		expect(s.writes).toEqual([`modify ${COPY}`]);
		expect(s.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-mine" }));
	});

	it("a read with ink while the page is owed still counts: the last stroke erased, the copy is emptied", async () => {
		const r = rig([[COPY, theirCopy()]]);
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		copier.inkRead(ID, [stroke("theirs")]);
		await quit(copier);
		expect(r.writes).toEqual([`modify ${COPY}`]);
		expect(r.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-mine" }));
	});

	/** The copier behind the plugin's read, adoption and save wrappers; the first read finds `firstRead`, or no file. */
	function syncing(firstRead: InkStroke[] | null) {
		const r = rig([[COPY, copyOf([stroke("theirs")], "stamp-theirs")]]);
		const copier = new AutoSvgCopy(r.host);
		const read = firstRead === null ? null : { data: { ...emptyPage(ID), surface: "inline" as const, strokes: firstRead } };
		const store = {
			load: vi.fn(async () => read),
			acceptExternalAdoption: vi.fn(),
			schedule: vi.fn(),
			saveNow: vi.fn(async () => {}),
		} as unknown as PageStore;
		markOwedOnSaves(store, copier);
		tellInkReads(store, copier);
		const adopt = (strokes: InkStroke[]): void => {
			store.acceptExternalAdoption({ pageId: ID, data: { ...emptyPage(ID), surface: "inline", strokes }, reused: false, mtime: 1, stamp: "stamp-theirs" });
			r.page.ink = strokes;
		};
		const save = (strokes: InkStroke[]): void => {
			r.page.ink = strokes;
			store.schedule(ID, { ...emptyPage(ID), surface: "inline", strokes });
		};
		return { ...r, copier, store, adopt, save };
	}

	it.each([
		["read empty", [] as InkStroke[]],
		["with no file at its first read", null],
	])("ink another device drew, taken in by sync on a page %s, then erased here and saved: the copy is emptied", async (_first, firstRead) => {
		const s = syncing(firstRead);
		await s.store.load(ID);
		await run();
		s.adopt([stroke("theirs")]);
		s.save([]);
		await quit(s.copier);
		expect(s.writes).toEqual([`modify ${COPY}`]);
		expect(s.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-mine" }));
	});

	it.each([
		["taken in by sync", (s: ReturnType<typeof syncing>) => s.adopt([stroke("theirs")])],
		["read", (s: ReturnType<typeof syncing>) => {
			s.page.ink = [stroke("theirs")];
			s.copier.inkRead(ID, [stroke("theirs")]);
		}],
	])("ink %s while its copy is owed, that device's copy synced in, then all erased here: the copy is emptied", async (_road, take) => {
		const s = syncing([]);
		await s.store.load(ID);
		await run();
		s.save([]);
		take(s);
		s.files.set(COPY, theirCopy());
		s.save([]);
		await quit(s.copier);
		expect(s.writes).toEqual([`modify ${COPY}`]);
		expect(s.files.get(COPY)).toBe(emptyCopySvg({ pageId: ID, stamp: "stamp-mine" }));
	});

	it("ink taken in by sync while its copy is owed and being written, that device's copy synced in, then its stroke erased here: the copy is written again", async () => {
		const s = syncing([]);
		await s.store.load(ID);
		await run();
		const modify = s.host.modify;
		let sync = true;
		s.host.modify = async (path, text) => {
			await modify(path, text);
			if (!sync) return;
			sync = false;
			s.adopt([stroke("mine"), stroke("theirs")]);
			s.files.set(COPY, copyOf([stroke("mine"), stroke("theirs")], "stamp-theirs"));
		};
		s.save([stroke("mine")]);
		await run(COPY_EVERY_MS);
		expect(s.copier.isOwed(ID), "the first copy cleared the debt").toBe(false);
		s.save([stroke("mine")]);
		await quit(s.copier);
		expect(s.writes).toEqual([`modify ${COPY}`, `modify ${COPY}`]);
		expect(s.files.get(COPY)).toBe(copyOf([stroke("mine")], "stamp-mine"));
	});
});

describe("cell 3: an empty file at a copy name", () => {
	it("with no marked copy beside the note, the empty file becomes the page's copy and no numbered name is taken", async () => {
		const r = rig([[COPY, ""]]);
		r.page.ink = [stroke("mine")];
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		await quit(copier);
		expect(r.writes, "the empty file written over").toEqual([`modify ${COPY}`]);
		expect(besideNote(r.files), "no numbered name").toEqual([COPY]);
		expect(r.files.get(COPY)).toBe(copyOf([stroke("mine")], "stamp-mine"));
	});

	it("a marked copy at a numbered name is still the page's copy; the empty file stays as it is", async () => {
		const r = rig([
			[COPY, ""],
			[SIBLING, copyOf([stroke("old")], "stamp-old")],
		]);
		r.page.ink = [stroke("mine")];
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		await quit(copier);
		expect(r.writes).toEqual([`modify ${SIBLING}`]);
		expect(r.files.get(COPY), "the empty file untouched").toBe("");
		expect(r.files.get(SIBLING)).toBe(copyOf([stroke("mine")], "stamp-mine"));
	});

	it("an empty file that gains bytes after the name search looked at it stays byte for byte; the copy takes another name", async () => {
		const r = rig([[COPY, ""]]);
		r.page.ink = [stroke("mine")];
		const theirs = "<svg>written by something else</svg>";
		const exists = r.host.exists;
		let filled = false;
		// The search looks at later names after it found the empty file; the file is filled while it does.
		r.host.exists = async (path) => {
			if (path === SIBLING && !filled) {
				filled = true;
				r.files.set(COPY, theirs);
			}
			return exists(path);
		};
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		await quit(copier);
		expect(filled, "premise: the file was filled after the look").toBe(true);
		expect(r.files.get(COPY), "the filled file untouched").toBe(theirs);
		expect(r.writes).toEqual([`create ${SIBLING}`]);
		expect(r.files.get(SIBLING)).toBe(copyOf([stroke("mine")], "stamp-mine"));
	});
});

describe("cell 4: a write that fails on every attempt", () => {
	it("leaves at most one file beside the note", async () => {
		const r = rig();
		r.page.ink = [stroke("mine")];
		r.fail.create = true;
		r.fail.modify = true;
		const copier = new AutoSvgCopy(r.host);
		copier.markOwed(ID);
		await quit(copier);
		expect(r.writes.length, "premise: every attempt was tried").toBe(8);
		expect(besideNote(r.files), "at most one file").toEqual([COPY]);
		expect(r.files.get(COPY), "the cut-off file, empty").toBe("");
	});
});
