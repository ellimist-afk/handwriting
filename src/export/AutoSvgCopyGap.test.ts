/** The copy's own file found past a free name: a hand export deleted before it. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutoSvgCopy, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inkToSvg, readSvgCopyMarker } from "../ink/SvgExport";

const ID = "page-lecture";
const NOTE = "Notes/Lecture.md";
const COPY = "Notes/Lecture.ink.svg";
const TWO = "Notes/Lecture.ink-2.svg";

function stroke(id: string, xs: number[] = [10, 20, 30], y = 40): InkStroke {
	const points = xs.map((x, i) => ({ x, y: y + i, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#1e1e1e", width: 4, points, bbox: computeBBox(points, 4), createdAt: 0 };
}

function host(files: Map<string, string>, ink: InkStroke[], writes: Array<[string, string]>): AutoSvgCopyHost {
	let tick = 1;
	const mtimes = new Map<string, number>([...files.keys()].map((p) => [p, tick++]));
	let owed: unknown = null;
	return {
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
		exists: async (path) => files.has(path),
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
}

async function run(): Promise<void> {
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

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

it("the hand export at the copy's name deleted: the next change writes over the own copy at -2, and makes no second copy", async () => {
	const files = new Map([[COPY, inkToSvg([stroke("old")])]]);
	const ink = [stroke("a")];
	const writes: Array<[string, string]> = [];
	const copier = new AutoSvgCopy(host(files, ink, writes));
	copier.markOwed(ID);
	copier.activeChanged(NOTE);
	copier.activeChanged(null);
	await run();
	expect(writes).toEqual([["create", TWO]]);
	// The user deletes the hand export; the auto copy at -2 is the one their embed shows.
	files.delete(COPY);
	ink.push(stroke("c", [50, 60]));
	copier.markOwed(ID);
	copier.activeChanged(NOTE);
	copier.activeChanged(null);
	await run();
	expect(writes).toEqual([["create", TWO], ["modify", TWO]]);
	expect(files.has(COPY)).toBe(false);
	expect(readSvgCopyMarker(files.get(TWO)!)?.pageId).toBe(ID);
	expect(files.get(TWO)).toBe(inkToSvg(ink, undefined, { pageId: ID, stamp: "stamp-1" }));
});
