import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockSvgWriter, type BlockSvgHost } from "./BlockSvgWriter";
import { emptyPage, type PageData } from "../model/PageData";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const BLOCK_2 = `${NOTE_ID}.block2`;

function stroke(id: string, x = 20): InkStroke {
	const width = 2;
	const points = [{ x, y: 20, pressure: 0.5, t: 0 }, { x: x + 30, y: 40, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function blockPage(id: string, box: { width: number; height: number } | null = { width: 600, height: 120 }): PageData {
	const page = emptyPage(id);
	page.surface = "block";
	if (box) page.blockBox = box;
	page.strokes = [stroke("s1")];
	return page;
}

function vault(opts: { note?: string | null; embeds?: string[] } = {}) {
	const files = new Map<string, string>();
	const mtimes = new Map<string, number>();
	let clock = 1;
	const put = (p: string, t: string): void => {
		files.set(p, t);
		mtimes.set(p, ++clock);
	};
	const reads: string[] = [];
	const created: string[] = [];
	const modified: string[] = [];
	const state = {
		note: opts.note === undefined ? "Notes/n.md" : opts.note,
		embeds: opts.embeds ?? [],
		queued: new Set<string>(),
		landed: new Map<string, { page: PageData; stamp: string | undefined }>(),
	};
	const host: BlockSvgHost = {
		noteForId: (id) => (id === NOTE_ID ? state.note : null),
		svgEmbedsOf: (p) => (p === state.note ? state.embeds : []),
		hasQueuedWrite: (id) => state.queued.has(id),
		landedPage: (id) => (state.queued.has(id) ? null : (state.landed.get(id) ?? null)),
		exists: async (p) => files.has(p),
		read: async (p) => {
			reads.push(p);
			const t = files.get(p);
			if (t === undefined) throw new Error(`ENOENT ${p}`);
			return t;
		},
		stat: async (p) => (files.has(p) ? { mtime: mtimes.get(p)!, size: files.get(p)!.length } : null),
		create: async (p, t) => {
			if (files.has(p)) throw new Error(`exists ${p}`);
			created.push(p);
			put(p, t);
		},
		modify: async (p, t) => {
			modified.push(p);
			put(p, t);
		},
		now: () => 0,
	};
	return { host, files, put, reads, created, modified, state };
}

const viewBoxOf = (svg: string): string | undefined => /viewBox="([^"]*)"/.exec(svg)?.[1];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("the block picture is written after the landed save", () => {
	it("in the block's box, with the block's id on its root tag, beside the note", async () => {
		const v = vault();
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, v.state.note);
		expect(v.created).toEqual(["Notes/n.block1.svg"]);
		const svg = v.files.get("Notes/n.block1.svg")!;
		expect(viewBoxOf(svg)).toBe("0 0 600 120");
		expect(readSvgCopyMarker(svg)).toEqual({ pageId: BLOCK_1, stamp: "st1" });
		expect(svg).toContain("<path");
	});

	it("never on the ask alone: nothing is written while the save is queued, then the landed page is; one owed list, one timer", async () => {
		const v = vault();
		v.state.queued.add(BLOCK_1);
		v.state.queued.add(BLOCK_2);
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		v.state.landed.set(BLOCK_2, { page: blockPage(BLOCK_2), stamp: "st2" });
		const writer = new BlockSvgWriter(v.host);
		await writer.saved(BLOCK_1, v.state.note);
		await writer.saved(BLOCK_2, v.state.note);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(v.created, "a picture was written before the save landed").toEqual([]);
		expect(writer.isOwed(BLOCK_1) && writer.isOwed(BLOCK_2), "a queued page left the owed list").toBe(true);
		expect(vi.getTimerCount(), "a timer per owed page, not one for the list").toBe(1);
		v.state.queued.delete(BLOCK_1);
		await vi.advanceTimersByTimeAsync(500);
		await writer.idle();
		expect(v.created).toEqual(["Notes/n.block1.svg"]);
		expect(writer.isOwed(BLOCK_1)).toBe(false);
		expect(writer.isOwed(BLOCK_2), "the page still queued stays owed").toBe(true);
		v.state.queued.delete(BLOCK_2);
		await vi.advanceTimersByTimeAsync(500);
		await writer.idle();
		expect(v.created).toEqual(["Notes/n.block1.svg", "Notes/n.block2.svg"]);
		expect(vi.getTimerCount(), "a look again left running with nothing owed").toBe(0);
	});

	it("a block page with no box gets no picture", async () => {
		const v = vault();
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1, null), stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, v.state.note);
		expect(v.created).toEqual([]);
		expect(v.modified).toEqual([]);
	});

	it("no note holds the block's note id: nothing is written and nothing is owed", async () => {
		const v = vault({ note: null });
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		const writer = new BlockSvgWriter(v.host);
		await writer.saved(BLOCK_1, v.state.note);
		v.state.note = "Notes/n.md";
		await vi.advanceTimersByTimeAsync(60_000);
		expect(v.created, "a picture was written with no note, or later with no new save").toEqual([]);
	});

	it("an id that is not a block's is not written", async () => {
		const v = vault();
		v.state.landed.set(NOTE_ID, { page: blockPage(NOTE_ID), stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(NOTE_ID, v.state.note);
		expect(v.created).toEqual([]);
	});
});

describe("the block picture is found by its mark", () => {
	it("tries the next free name when the chosen empty file fills before the write", async () => {
		const v = vault();
		const first = "Notes/n.block1.svg";
		const next = "Notes/n.block1-2.svg";
		v.put(first, "");
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "saved" });
		const exists = v.host.exists;
		v.host.exists = async path => {
			if (path === next && v.files.get(first) === "") v.put(first, "someone else's picture");
			return exists(path);
		};
		await new BlockSvgWriter(v.host).saved(BLOCK_1, v.state.note);
		expect(v.files.get(first)).toBe("someone else's picture");
		expect(v.modified).toEqual([]);
		expect(v.created).toEqual([next]);
		expect(readSvgCopyMarker(v.files.get(next)!)).toEqual({ pageId: BLOCK_1, stamp: "saved" });
	});

	it("first among the note's own embeds: a renamed picture elsewhere is written over, no second file", async () => {
		const v = vault({ embeds: ["Pictures/renamed.svg"] });
		v.put("Pictures/renamed.svg", `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_1}"></svg>`);
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st2" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, v.state.note);
		expect(v.created).toEqual([]);
		expect(v.modified).toEqual(["Pictures/renamed.svg"]);
		expect(readSvgCopyMarker(v.files.get("Pictures/renamed.svg")!)).toEqual({ pageId: BLOCK_1, stamp: "st2" });
	});

	it("an embed whose mark is another block's, or a prefix of this one, is not taken", async () => {
		const v = vault({ embeds: ["Notes/other.svg", "Notes/ten.svg"] });
		v.put("Notes/other.svg", `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_2}"></svg>`);
		v.put("Notes/ten.svg", `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_1}0"></svg>`);
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, v.state.note);
		expect(v.modified).toEqual([]);
		expect(v.created).toEqual(["Notes/n.block1.svg"]);
	});

	it("the note moved to another folder: a landed save rewrites the embedded picture, no second file", async () => {
		const v = vault({ embeds: ["Notes/n.block1.svg"] });
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		const writer = new BlockSvgWriter(v.host);
		await writer.saved(BLOCK_1, v.state.note);
		expect(v.created).toEqual(["Notes/n.block1.svg"]);
		v.state.note = "Archive/n.md";
		v.state.landed.set(BLOCK_1, { page: { ...blockPage(BLOCK_1), strokes: [stroke("s1"), stroke("s2", 200)] }, stamp: "st2" });
		await writer.saved(BLOCK_1, v.state.note);
		expect(v.created, "a second picture was made beside the moved note").toEqual(["Notes/n.block1.svg"]);
		expect(v.modified).toEqual(["Notes/n.block1.svg"]);
		expect(readSvgCopyMarker(v.files.get("Notes/n.block1.svg")!)).toEqual({ pageId: BLOCK_1, stamp: "st2" });
		expect([...v.files.keys()].filter((p) => p.startsWith("Archive/"))).toEqual([]);
	});

	it("then by name: a name holding another block's picture is passed, an empty file is taken", async () => {
		const v = vault();
		v.put("Notes/n.block1.svg", `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_2}"></svg>`);
		v.put("Notes/n.block1-2.svg", "");
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		await new BlockSvgWriter(v.host).saved(BLOCK_1, v.state.note);
		expect(v.created).toEqual([]);
		expect(v.modified).toEqual(["Notes/n.block1-2.svg"]);
		expect(readSvgCopyMarker(v.files.get("Notes/n.block1.svg")!)?.pageId).toBe(BLOCK_2);
	});

	it("a mark is read again only when the file's time or size changed", async () => {
		const v = vault({ embeds: ["Notes/other.svg"] });
		v.put("Notes/other.svg", `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_2}"></svg>`);
		v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
		const writer = new BlockSvgWriter(v.host);
		await writer.saved(BLOCK_1, v.state.note);
		await writer.saved(BLOCK_1, v.state.note);
		expect(v.reads.filter((p) => p === "Notes/other.svg").length, "an unchanged picture's mark was read twice").toBe(1);
		v.put("Notes/other.svg", `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_2}" ></svg>`);
		await writer.saved(BLOCK_1, v.state.note);
		expect(v.reads.filter((p) => p === "Notes/other.svg").length).toBe(2);
	});
});

it.each(["foreign mark", "same mark", "unreadable"])("a second save preserves a replaced picture with the same size and time (%s)", async (reason) => {
	const v = vault();
	const writer = new BlockSvgWriter(v.host);
	v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
	await writer.saved(BLOCK_1, "Notes/n.md");
	const path = v.created[0]!;
	const before = v.files.get(path)!;
	const replacement = reason === "foreign mark" ? before.replace(BLOCK_1, BLOCK_2) : before.replace("600", "610");
	expect(replacement).not.toBe(before);
	expect(replacement.length).toBe(before.length);
	v.files.set(path, replacement);
	if (reason === "unreadable") v.host.read = async () => { throw new Error("read failed"); };
	v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st2" });
	await writer.saved(BLOCK_1, "Notes/n.md");
	expect(v.files.get(path)).toBe(replacement);
	expect(v.modified).toEqual([]);
});

it("an unidentified save cannot borrow the current holder for a picture", async () => {
	const v = vault();
	v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "st1" });
	await new BlockSvgWriter(v.host).saved(BLOCK_1);
	expect(v.created).toEqual([]);
});

it.each(["missing stat", "foreign marker", "same marker", "unreadable", "stable"])("preserves the file found at the last picture check (%s)", async state => {
	const v = vault();
	const writer = new BlockSvgWriter(v.host);
	v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "first" });
	await writer.saved(BLOCK_1, v.state.note);
	const path = v.created[0]!, before = v.files.get(path)!;
	const replacement = state === "foreign marker" ? before.replace(BLOCK_1, BLOCK_2) : before.replace("600", "610");
	const stat = v.host.stat;
	const read = v.host.read;
	const attempts: string[] = [];
	v.host.stat = async p => {
		attempts.push("stat " + p);
		if (state === "missing stat" && attempts.length === 1) return null;
		return stat(p);
	};
	v.host.read = async p => {
		attempts.push("read " + p);
		if (p === path && state === "unreadable") throw new Error("Picture unavailable");
		if (p === path && (state === "same marker" || state === "foreign marker")) v.files.set(path, replacement);
		return read(p);
	};
	v.state.landed.set(BLOCK_1, { page: blockPage(BLOCK_1), stamp: "second" });
	await writer.saved(BLOCK_1, v.state.note);
	expect(v.files.has(path)).toBe(true);
	if (state === "stable") expect(readSvgCopyMarker(v.files.get(path)!)?.stamp).toBe("second");
	else if (state === "missing stat") expect([before, v.files.get(path)!].every(t => readSvgCopyMarker(t)?.pageId === BLOCK_1)).toBe(true);
	else {
		expect(attempts).toContain("read " + path);
		expect(v.files.get(path)).toBe(state === "unreadable" ? before : replacement);
		expect(v.modified).toEqual([]);
	}
	writer.dispose();
});
