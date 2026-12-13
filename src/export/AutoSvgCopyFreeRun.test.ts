/** The copy's search beside a note: its own copy past free names, the first free name without one, and how many names it looks at. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSvgCopy, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inkToSvg } from "../ink/SvgExport";

const ID = "page-lecture";
const OTHER = "page-other";
const NOTE = "Notes/Lecture.md";
const name = (n: number): string => (n === 1 ? "Notes/Lecture.ink.svg" : `Notes/Lecture.ink-${n}.svg`);
const names = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => name(from + i));

function stroke(id: string, xs: number[] = [10, 20, 30], y = 40): InkStroke {
	const points = xs.map((x, i) => ({ x, y: y + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e1e1e", width: 4, points, bbox: computeBBox(points, 4), createdAt: 0 };
}

const hand = (): string => inkToSvg([stroke("hand")]);
const ownCopy = (stamp: string): string => inkToSvg([stroke("old")], undefined, { pageId: ID, stamp });
const otherCopy = (): string => inkToSvg([stroke("other")], undefined, { pageId: OTHER, stamp: "stamp-9" });

function rig(seed: Array<[string, string]>) {
	const files = new Map(seed);
	const ink = [stroke("a")];
	const writes: Array<[string, string]> = [];
	/** Every name the copier asked about, in order. */
	const looked: string[] = [];
	let tick = 1;
	const mtimes = new Map<string, number>([...files.keys()].map((p) => [p, tick++]));
	let owed: unknown = null;
	const host: AutoSvgCopyHost = {
		enabled: () => true,
		pathForPageId: (id) => (id === ID ? NOTE : null),
		pageIdForPath: (path) => (path === NOTE ? ID : null),
		noteExists: (path) => path === NOTE,
		strokes: () => ink,
		noteInk: () => ink,
		landedStamp: () => "stamp-1",
		hasQueuedWrite: () => false,
		watchPens: () => {},
		pensDown: () => false,
		untilPensUp: async () => {},
		exists: async (path) => {
			looked.push(path);
			return files.has(path);
		},
		read: async (path) => {
			const text = files.get(path);
			if (text === undefined) throw new Error(`no file ${path}`);
			return text;
		},
		stat: async (path) => (files.has(path) ? { mtime: mtimes.get(path)!, size: files.get(path)!.length } : null),
		create: async (path, text) => {
			if (files.has(path)) throw new Error("File already exists.");
			files.set(path, text);
			mtimes.set(path, tick++);
			writes.push(["create", path]);
		},
		modify: async (path, text) => {
			files.set(path, text);
			mtimes.set(path, tick++);
			writes.push(["modify", path]);
		},
		loadOwed: () => owed,
		saveOwed: (ids) => {
			owed = JSON.stringify(ids);
		},
	};
	const copier = new AutoSvgCopy(host);
	/** One change to the note, then the note left: one copy write. */
	const change = async (): Promise<void> => {
		copier.markOwed(ID);
		copier.activeChanged(NOTE);
		copier.activeChanged(null);
		await run();
	};
	return { files, ink, writes, looked, copier, change };
}

async function run(): Promise<void> {
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

const expected = (ink: readonly InkStroke[]): string => inkToSvg(ink, undefined, { pageId: ID, stamp: "stamp-1" });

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

describe("an own copy past more than one free name", () => {
	it("two hand exports deleted from before the copy: the next change writes over the copy at -3, and makes no second copy", async () => {
		const r = rig([
			[name(1), hand()],
			[name(2), hand()],
		]);
		await r.change();
		expect(r.writes).toEqual([["create", name(3)]]);
		r.files.delete(name(1));
		r.files.delete(name(2));
		r.ink.push(stroke("c", [50, 60]));
		r.looked.length = 0;
		await r.change();
		expect(r.writes).toEqual([["create", name(3)], ["modify", name(3)]]);
		expect([...r.files.keys()]).toEqual([name(3)]);
		expect(r.files.get(name(3))).toBe(expected(r.ink));
		expect(r.looked).toEqual(names(1, 3));
	});

	it("a copy at -4 past three free names, left from an earlier session, is written over", async () => {
		const r = rig([[name(4), ownCopy("stamp-0")]]);
		await r.change();
		expect(r.writes).toEqual([["modify", name(4)]]);
		expect([...r.files.keys()]).toEqual([name(4)]);
		expect(r.files.get(name(4))).toBe(expected(r.ink));
	});

	it("at an opening, a copy at -3 past two free names with an older stamp is found and written again", async () => {
		const r = rig([[name(3), ownCopy("stamp-0")]]);
		r.copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([["modify", name(3)]]);
		expect([...r.files.keys()]).toEqual([name(3)]);
		expect(r.files.get(name(3))).toBe(expected(r.ink));
		// One search at the opening, one at the write.
		expect(r.looked).toEqual([...names(1, 3), ...names(1, 3)]);
	});

	it("at an opening, a copy at -3 past two free names with the loaded stamp is left as it is", async () => {
		const r = rig([[name(3), ownCopy("stamp-1")]]);
		const before = r.files.get(name(3));
		r.copier.opened(NOTE);
		await run();
		expect(r.writes).toEqual([]);
		expect(r.files.get(name(3))).toBe(before);
		expect(r.copier.isOwed(ID)).toBe(false);
	});
});

describe("no own copy beside the note", () => {
	it("the copy is made at the first free name, before a hand export and another page's copy further on", async () => {
		const seed: Array<[string, string]> = [
			[name(1), hand()],
			[name(3), hand()],
			[name(4), otherCopy()],
		];
		const r = rig(seed);
		await r.change();
		expect(r.writes).toEqual([["create", name(2)]]);
		for (const [path, text] of seed) expect(r.files.get(path)).toBe(text);
		expect(r.files.get(name(2))).toBe(expected(r.ink));
		// Up to the last taken name, then sixteen free names in a row.
		expect(r.looked).toEqual(names(1, 20));
	});
});

describe("files without this page's mark", () => {
	it("hand exports and another page's copy between free names are never written; only the own copy at -6 is", async () => {
		const seed: Array<[string, string]> = [
			[name(1), hand()],
			[name(3), hand()],
			[name(4), otherCopy()],
			[name(6), ownCopy("stamp-0")],
		];
		const r = rig(seed);
		await r.change();
		expect(r.writes).toEqual([["modify", name(6)]]);
		for (const [path, text] of seed.slice(0, 3)) expect(r.files.get(path)).toBe(text);
		expect([...r.files.keys()].sort()).toEqual(seed.map(([path]) => path).sort());
		expect(r.files.get(name(6))).toBe(expected(r.ink));
	});
});

describe("names looked at per write", () => {
	it("nothing beside the note: sixteen names, and the copy goes to the first", async () => {
		const r = rig([]);
		await r.change();
		expect(r.writes).toEqual([["create", name(1)]]);
		expect(r.looked).toEqual(names(1, 16));
	});

	it("the own copy at the first name: one name", async () => {
		const r = rig([[name(1), ownCopy("stamp-0")]]);
		await r.change();
		expect(r.writes).toEqual([["modify", name(1)]]);
		expect(r.looked).toEqual([name(1)]);
	});

	it("an own copy past fifteen free names is found at the sixteenth name looked at", async () => {
		const r = rig([[name(16), ownCopy("stamp-0")]]);
		await r.change();
		expect(r.writes).toEqual([["modify", name(16)]]);
		expect(r.looked).toEqual(names(1, 16));
	});

	it("sixteen free names in a row end the search: a copy past them is not looked at, and the first free name is used", async () => {
		const far = ownCopy("stamp-0");
		const r = rig([[name(17), far]]);
		await r.change();
		expect(r.looked).toEqual(names(1, 16));
		expect(r.writes).toEqual([["create", name(1)]]);
		expect(r.files.get(name(17))).toBe(far);
	});

	it("every name taken by files without the mark: 999 names, nothing written, and the page stays owed", async () => {
		const seed: Array<[string, string]> = names(1, 999).map((path): [string, string] => [path, hand()]);
		const r = rig(seed);
		await r.change();
		expect(r.looked).toEqual(names(1, 999));
		expect(r.writes).toEqual([]);
		expect(r.copier.isOwed(ID)).toBe(true);
		expect(r.files.size).toBe(999);
	});
});
