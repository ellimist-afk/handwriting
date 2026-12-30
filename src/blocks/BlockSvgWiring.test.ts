import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { BLOCK_SLICE_MS, BlockSvgWriter, blockFrame } from "./BlockSvgWriter";
import { blockSvgHost, landedRoundTrip, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { bindBlockPermission, blockPageRead, blockReadStart, changeBlockStrokes, setBlockSaves } from "./BlockInkSession";
import { applyForkDecision, forkHostFor, resetForks } from "../persistence/ForkResolution";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { inkToSvgSliced, readSvgCopyMarker } from "../ink/SvgExport";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const NOTE = "n.md";

function stroke(id: string): InkStroke {
	const width = 2;
	const points = [{ x: 20, y: 20, pressure: 0.5, t: 0 }, { x: 50, y: 40, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function rig(beforeCount = false) {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const pageIds = new PageIdIndex();
	pageIds.register(NOTE, NOTE_ID);
	const created: { path: string; landed: boolean }[] = [];
	const note = Object.assign(new TFile(), { path: NOTE, extension: "md" });
	const file = (p: string) => p === note.path ? note : (fake.files.has(p) ? Object.assign(new TFile(), { path: p, extension: p.split(".").pop() }) : null);
	const plugin = {
		store,
		pageIds,
		pageIdWatchReady: !beforeCount,
		notePageId: (): string | null => NOTE_ID,
		settings: { pageOwners: { [NOTE_ID]: NOTE } },
		app: {
			vault: {
				adapter: fake,
				getAbstractFileByPath: file,
				cachedRead: async () => "---\nhandwriting-page-id: " + NOTE_ID + "\n---\nBody",
				create: async (p: string, t: string) => {
					created.push({ path: p, landed: fake.files.has(`.handwriting/${BLOCK_1}.json`) });
					fake.externalWrite(p, t);
				},
				modify: async (f: { path: string }, t: string) => fake.externalWrite(f.path, t),
			},
			metadataCache: { getFileCache: () => ({ embeds: [] }), getFirstLinkpathDest: () => null },
		},
	};
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(plugin as never, asked));
	writeBlockPicturesOnSaves(store, writer, asked);
	return { fake, store, created, writer, pageIds, asked, note, plugin };
}

function blockPage(): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 600, height: 120 };
	page.strokes = [stroke("s1")];
	return page;
}

async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(2_000);
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});
afterEach(() => {
	setBlockSaves(null);
	resetForks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("the block picture follows the landed save", () => {
	it("a scheduled save of a block page: no picture until it lands, then one, stamped with the landed file", async () => {
		const r = rig();
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
		expect(r.created, "a picture was written on the ask alone").toEqual([]);
		await pastEveryTimer();
		expect(r.fake.files.has(`.handwriting/${BLOCK_1}.json`), "precondition: the block page's save landed").toBe(true);
		expect(r.created).toEqual([{ path: "n.block1.svg", landed: true }]);
		const marker = readSvgCopyMarker(r.fake.files.get("n.block1.svg")!);
		expect(marker?.pageId).toBe(BLOCK_1);
		expect(marker?.stamp, "the picture's stamp is not the landed save's").toBe(r.store.knownHash.get(BLOCK_1));
		expect(marker?.stamp).toBeDefined();
	});

	it("keeps local and incoming ink in the renamed note's picture when the read finishes", async () => {
		const r = rig();
		setBlockSaves(r.writer.savesFor);
		bindBlockPermission((id, path) => r.writer.heldBy(id, path));
		const page = blockPage();
		const read = blockReadStart(BLOCK_1, page);
		expect(changeBlockStrokes(BLOCK_1, ss => [...ss, stroke("local")], page, 20, undefined, NOTE)).not.toBeNull();
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
		blockPageRead(BLOCK_1, { ...page, strokes: [...page.strokes, stroke("incoming")] }, read);
		await pastEveryTimer();
		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes.map(s => s.id)).toEqual(["s1", "incoming", "local"]);
		const stamp = r.store.knownHash.get(BLOCK_1)!;
		expect(stamp).toBeDefined();
		const svg = await inkToSvgSliced(loaded!.data.strokes, { pageId: BLOCK_1, stamp }, async () => true, BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
		expect(r.fake.files.get("Renamed.block1.svg")).toBe(svg);
		expect(r.fake.files.has("n.block1.svg")).toBe(false);
	});

	it("saves both edits without a picture if the renamed note disappears and its old name is reused", async () => {
		const r = rig();
		setBlockSaves(r.writer.savesFor);
		bindBlockPermission((id, path) => r.writer.heldBy(id, path));
		const page = blockPage();
		const read = blockReadStart(BLOCK_1, page);
		expect(changeBlockStrokes(BLOCK_1, ss => [...ss, stroke("local")], page, 20, undefined, NOTE)).not.toBeNull();
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
		const replacement = Object.assign(new TFile(), { path: NOTE, extension: "md" });
		r.plugin.app.vault.getAbstractFileByPath = path => path === NOTE ? replacement : null;
		r.pageIds.transfer(NOTE_ID, NOTE);
		blockPageRead(BLOCK_1, { ...page, strokes: [...page.strokes, stroke("incoming")] }, read);
		await pastEveryTimer();
		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes.map(s => s.id)).toEqual(["s1", "incoming", "local"]);
		expect(r.created).toEqual([]);
		expect(r.writer.isOwed(BLOCK_1)).toBe(false);
	});

	it("finishes a queued picture when the renamed note's id is slow to appear", async () => {
		const r = rig();
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
		r.plugin.notePageId = () => null;
		Object.assign(r.plugin.app.vault, { cachedRead: async () => "---\nhandwriting-page-id: " + NOTE_ID + "\n---\nBody" });
		Object.assign(r.plugin.app.metadataCache, { getFileCache: () => null });
		await vi.advanceTimersByTimeAsync(1600);
		r.plugin.notePageId = () => NOTE_ID;
		await pastEveryTimer();
		expect(r.created).toEqual([{ path: "Renamed.block1.svg", landed: true }]);
		expect(readSvgCopyMarker(r.fake.files.get("Renamed.block1.svg")!)?.stamp).toBe(r.store.knownHash.get(BLOCK_1));
	});

	it("follows a rename during the final search for the picture", async () => {
		const r = rig();
		const exists = r.fake.exists.bind(r.fake);
		vi.spyOn(r.fake, "exists").mockImplementation(async path => {
			if (path === "n.block1.svg") {
				r.note.path = "Renamed.md";
				r.pageIds.handleRename(NOTE, r.note.path);
			}
			return exists(path);
		});
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
		await pastEveryTimer();
		expect(r.created).toEqual([{ path: "Renamed.block1.svg", landed: true }]);
	});

	it.each(["another id", "no id", "deleted", "waiting copy"])("leaves no picture or pending work after replacement by a note with %s", async state => {
		const r = rig();
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
		expect(r.store.hasQueuedWrite(BLOCK_1)).toBe(true);
		const replacement = Object.assign(new TFile(), { path: NOTE, extension: "md" });
		const file = r.plugin.app.vault.getAbstractFileByPath;
		r.plugin.app.vault.getAbstractFileByPath = p => p === NOTE ? (state === "deleted" ? null : replacement) : file(p);
		if (state === "another id" || state === "no id") r.plugin.notePageId = () => state === "no id" ? null : "22222222-3333-4444-5555-666666666666";
		if (state === "waiting copy") r.pageIds.transfer(NOTE_ID, "Original.md");
		await pastEveryTimer();
		expect(r.fake.files.has(`.handwriting/${BLOCK_1}.json`)).toBe(true);
		expect(r.writer.isOwed(BLOCK_1)).toBe(false);
		expect(r.created).toEqual([]);
	});

	it("does not write a restored picture when the note no longer has an id", async () => {
		const r = rig();
		r.plugin.notePageId = () => null;
		await r.store.saveNow(BLOCK_1, blockPage());
		await pastEveryTimer();
		expect(r.fake.files.has(`.handwriting/${BLOCK_1}.json`)).toBe(true);
		expect(r.writer.isOwed(BLOCK_1)).toBe(false);
		expect(r.created).toEqual([]);
	});

	it("checks the new name when a note moves before the save is requested", async () => {
		const r = rig();
		const save = r.writer.savesFor(NOTE);
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
		save.schedule(BLOCK_1, blockPage());
		await pastEveryTimer();
		expect(r.created).toEqual([{ path: "Renamed.block1.svg", landed: true }]);
	});

	it("a joined save keeps both revisions after the requesting note loses the block", async () => {
		const r = rig();
		const page = blockPage();
		r.writer.savesFor(NOTE).schedule(BLOCK_1, page);
		expect(r.store.hasQueuedWrite(BLOCK_1)).toBe(true);
		r.pageIds.transfer(NOTE_ID, "Other.md");
		expect(() => r.writer.savesFor(NOTE).schedule(BLOCK_1, page)).toThrow();
		const joined = { ...page, strokes: [stroke("remote"), ...page.strokes] };
		r.writer.savesFor(NOTE, true).schedule(BLOCK_1, joined);
		await pastEveryTimer();
		const reopened = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(reopened?.data.strokes.map(s => s.id)).toEqual(["remote", "s1"]);
		expect(r.created).toEqual([]);
	});

	it.each(["schedule", "saveNow"] as const)("the picture matches the saved page when its note is renamed before the save lands (%s)", async route => {
		const r = rig();
		const pending = r.writer.savesFor(NOTE)[route](BLOCK_1, blockPage());
		expect(r.store.hasQueuedWrite(BLOCK_1)).toBe(true);
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
		await pending;
		await pastEveryTimer();
		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes.map(s => s.id)).toEqual(["s1"]);
		const stamp = r.store.knownHash.get(BLOCK_1)!;
		expect(stamp).toBeDefined();
		const svg = await inkToSvgSliced(loaded!.data.strokes, { pageId: BLOCK_1, stamp }, async () => true, BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
		expect(r.fake.files.get("Renamed.block1.svg")).toBe(svg);
		expect(r.fake.files.has("n.block1.svg")).toBe(false);
	});

	it.each(["saveNow", "restore", "conflict choice"] as const)("the picture matches a block saved by fork %s", async (route) => {
		const r = rig();
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
		await pastEveryTimer();
		const before = r.fake.files.get("n.block1.svg");
		expect(before).toBeDefined();
		const fork = forkHostFor({ adapter: r.fake, store: r.store });
		const page = blockPage();
		page.strokes.push(stroke("recovered"));
		if (route === "conflict choice") {
			const prefix = `.handwriting/${BLOCK_1}.conflict-external-pick`;
			const outgoingPath = prefix + "-outgoing.json";
			const incomingPath = prefix + "-incoming.json";
			r.fake.externalWrite(outgoingPath, serializePage(blockPage()));
			r.fake.externalWrite(incomingPath, serializePage(page));
			const result = await applyForkDecision(fork, { pageId: BLOCK_1, path: NOTE, outgoingPath, incomingPath, at: 5 }, "take-theirs");
			expect(result.wrote).toBe(true);
		} else await fork[route]!(BLOCK_1, page);
		await pastEveryTimer();
		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes.map(s => s.id)).toEqual(["s1", "recovered"]);
		const stamp = r.store.knownHash.get(BLOCK_1)!;
		expect(stamp).toBeDefined();
		const svg = await inkToSvgSliced(loaded!.data.strokes, { pageId: BLOCK_1, stamp }, async () => true, BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
		expect(svg).not.toBe(before);
		expect(r.fake.files.get("n.block1.svg")).toBe(svg);
	});

	it("a saveNow of a block page writes the picture after it lands", async () => {
		const r = rig();
		await r.writer.savesFor(NOTE).saveNow(BLOCK_1, blockPage());
		await pastEveryTimer();
		expect(r.created).toEqual([{ path: "n.block1.svg", landed: true }]);
	});

	it("a save of the note's own page asks for no block picture", async () => {
		const r = rig();
		const note = emptyPage(NOTE_ID);
		note.strokes = [stroke("n1")];
		r.store.schedule(NOTE_ID, note);
		await pastEveryTimer();
		expect(r.fake.files.has(`.handwriting/${NOTE_ID}.json`), "precondition: the note's save landed").toBe(true);
		expect(r.created).toEqual([]);
	});
});

describe("the block picture comes from the numbers its page stores", () => {
	function fineStroke(id: string): InkStroke {
		const width = 2.5;
		const points = Array.from({ length: 9 }, (_, i) => ({ x: 20.123456 + i * 7.33371, y: 30.987654 + i * 3.11117, pressure: 0.411237 + i * 0.033371, t: i * 8 }));
		return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
	}

	it("the picture of a landed save is byte-same with the picture drawn from the page loaded back from the store", async () => {
		const r = rig();
		const page = blockPage();
		page.strokes = [fineStroke("f1"), fineStroke("f2")];
		r.writer.savesFor(NOTE).schedule(BLOCK_1, page);
		await pastEveryTimer();
		const written = r.fake.files.get("n.block1.svg");
		expect(written, "premise: the picture was written").toBeDefined();
		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes.length, "premise: the page loads back").toBe(2);
		const stamp = r.store.knownHash.get(BLOCK_1);
		const marker = stamp !== undefined ? { pageId: BLOCK_1, stamp } : { pageId: BLOCK_1 };
		const again = await inkToSvgSliced(loaded!.data.strokes, marker, async () => true, BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
		expect(written, "the picture of the landed save is not the picture of the stored page").toBe(again);
	});
});

describe("the landed picture reads attached ink in pieces", () => {
	const raw = readFileSync("test/render/fixtures/alan-ink-75d1627a.json", "utf8");
	const id = (JSON.parse(raw) as { pageId: string }).pageId;
	const base = parsePage(raw, id).data;
	const ids = base.strokes.map((s) => s.id);
	const group = (name: string, strokeIds: string[]) => ({
		v: 1 as const, id: name, strokeIds,
		target: { kind: "range" as const, from: 4, to: 11, text: "benzene", before: "The ", after: " ring." },
		ref: { x: 0, y: 40.5 }, layout: { width: 672, font: 19 },
		probe: { id: strokeIds[0]!, x: 10, y: 20 },
	});
	const groups = Array.from({ length: Math.ceil(ids.length / 20) }, (_, i) => group("att-" + i, ids.slice(i * 20, i * 20 + 20)));
	const cases: [string, NonNullable<PageData["attachments"]>, number][] = [
		["all 1527 strokes in 77 groups of up to 20", groups, 8],
		["one group spans every stroke piece and shares strokes with its neighbours", [
			group("left", ids.slice(0, 20)),
			{ opaque: true, id: "future", raw: { v: 2, id: "future", anchor: { line: 3 } } },
			group("across", ids),
			group("right", ids.slice(-20)),
		], 3],
	];
	it.each(cases)("%s", async (_name, attachments, pieces) => {
		expect(ids).toHaveLength(1527);
		const page = { ...base, attachments, unknownByObject: { ...base.unknownByObject, [attachments.at(-1)!.id]: { extra: 42 } } };
		let clock = 0;
		let pauses = 0;
		const pause = async () => { pauses++; return true; };
		const now = () => (clock += BLOCK_SLICE_MS / 2);
		await landedRoundTrip({ ...page, attachments: [] }, page.strokes, id, pause, now);
		const strokePieces = pauses;
		expect(strokePieces).toBeGreaterThan(1);
		pauses = 0;
		const result = await landedRoundTrip(page, page.strokes, id, pause, now);
		expect(result).toEqual(parsePage(serializePage(page), id).data);
		expect(pauses - strokePieces, "one pause before each attachment piece").toBe(pieces);
	});
});

it("losing the holder during the last picture lookup prevents a write", async () => {
	const r = rig();
	const exists = r.fake.exists.bind(r.fake);
	let checked = false;
	vi.spyOn(r.fake, "exists").mockImplementation(async (path) => {
		if (path.endsWith(".svg")) {
			checked = true;
			r.pageIds.release(NOTE, NOTE_ID);
		}
		return exists(path);
	});
	r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
	await pastEveryTimer();
	expect(checked).toBe(true);
	expect(r.created).toEqual([]);
});

it.each([NOTE, "Copy.md"])("a copy claimed first before the count, picture requested by %s", async (source) => {
	const r = rig(true);
	r.fake.externalWrite("Copy.md", "Copy");
	r.pageIds.release(NOTE, NOTE_ID);
	r.pageIds.register("Copy.md", NOTE_ID);
	expect(r.pageIds.owner(NOTE_ID)).toBe("Copy.md");
	const page = blockPage();
	const disk = new PageStore({ vault: { adapter: r.fake } } as never);
	await disk.saveNow(BLOCK_1, page);
	r.store.knownHash.set(BLOCK_1, disk.knownHash.get(BLOCK_1)!);
	r.store.resolved.set(BLOCK_1, disk.resolved.get(BLOCK_1)!);
	r.asked.set(BLOCK_1, page);
	const written = r.writer.saved(BLOCK_1, source);
	await pastEveryTimer();
	await written;
	expect(r.created.map((entry) => entry.path)).toEqual(source === NOTE ? ["n.block1.svg"] : []);
});

it.each([undefined, "Copy.md"])("a missing or foreign requester cannot schedule or create the page (%s)", async (source) => {
	const r = rig();
	const saves = r.writer.savesFor(source);
	expect(() => saves.schedule(BLOCK_1, blockPage())).toThrow();
	if (!source) expect(() => r.writer.savesFor(source, true).schedule(BLOCK_1, blockPage())).toThrow();
	expect(await saves.saveNow(BLOCK_1, blockPage())).toBe(false);
	await pastEveryTimer();
	expect(r.store.hasQueuedWrite(BLOCK_1)).toBe(false);
	expect(r.fake.files.has(".handwriting/" + BLOCK_1 + ".json")).toBe(false);
	expect(r.created).toEqual([]);
});

for (const gap of [0, 100, 1600]) {
	it.each(["schedule", "saveNow", "restore", "conflict choice", "editor"] as const)(
		`refreshes the recovered picture after the note ID is missing for ${gap} ms (%s)`, async route => {
			const r = rig();
			const path = "n.block1.svg";
			r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
			await pastEveryTimer();
			const before = r.fake.files.get(path)!;
			expect(readSvgCopyMarker(before)?.pageId).toBe(BLOCK_1);
			const writes = vi.spyOn(r.plugin.app.vault, "modify");
			const page = blockPage();
			page.strokes.push(stroke("recovered"));
			const cache = r.plugin.app.metadataCache.getFileCache;
			if (route === "editor") r.writer.savesFor(NOTE).schedule(BLOCK_1, page);
			if (gap) {
				r.plugin.notePageId = () => null;
				if (route !== "editor") Object.assign(r.plugin.app.metadataCache, { getFileCache: () => null });
				Object.assign(r.plugin.app.vault, { cachedRead: async () => "---\nhandwriting-page-id: " + NOTE_ID + "\n---\nBody" });
			}
			const fork = forkHostFor({ adapter: r.fake, store: r.store });
			if (route === "conflict choice") {
				const prefix = `.handwriting/${BLOCK_1}.conflict-external-pick`;
				const outgoingPath = prefix + "-outgoing.json", incomingPath = prefix + "-incoming.json";
				r.fake.externalWrite(outgoingPath, serializePage(blockPage()));
				r.fake.externalWrite(incomingPath, serializePage(page));
				expect((await applyForkDecision(fork, { pageId: BLOCK_1, path: NOTE, outgoingPath, incomingPath, at: 5 }, "take-theirs")).wrote).toBe(true);
			} else if (route === "schedule") r.store.schedule(BLOCK_1, page);
			else if (route !== "editor") await fork[route]!(BLOCK_1, page);
			await vi.advanceTimersByTimeAsync(gap);
			if (gap) expect.soft(r.fake.files.get(path)).toBe(before);
			const owed = r.writer.isOwed(BLOCK_1);
			r.plugin.notePageId = () => NOTE_ID;
			r.plugin.app.metadataCache.getFileCache = cache;
			await pastEveryTimer();
			const restart = new PageStore({ vault: { adapter: r.fake } } as never);
			const loaded = await restart.load(BLOCK_1);
			expect(loaded?.data.strokes.map(s => s.id)).toEqual(["s1", "recovered"]);
			const stamp = restart.knownHash.get(BLOCK_1)!;
			const svg = await inkToSvgSliced(loaded!.data.strokes, { pageId: BLOCK_1, stamp }, async () => true,
				BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
			expect.soft(writes).toHaveBeenCalledOnce();
			expect.soft(r.fake.files.get(path)).toBe(svg);
			expect(r.writer.isOwed(BLOCK_1)).toBe(false);
		});
}

describe.each(["Pictures/renamed.svg", "Notes/OldName.block1.svg"])("the picture linked at %s", path => {
	it.each(["unresolved", "stale empty", "unreadable"])("waits for the actual link when %s", async state => {
		const r = rig();
		const { vault, metadataCache } = r.plugin.app;
		const old = `<svg xmlns="http://www.w3.org/2000/svg" data-handwriting-copy="${BLOCK_1}"></svg>`;
		r.fake.externalWrite(path, old);
		const markdown = (await vault.cachedRead()) + "\n![[" + path + "]]";
		let ready = false;
		vault.cachedRead = async () => {
			if (!ready && state === "unreadable") throw Error("note unavailable");
			return markdown;
		};
		Object.assign(metadataCache, {
			getFileCache: () => ({ embeds: !ready && state === "stale empty" ? [] : [{ link: path }] }),
			getFirstLinkpathDest: (link: string) => ready && link === path ? vault.getAbstractFileByPath(path) : null,
		});
		const modified = vi.spyOn(vault, "modify");
		try {
			r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
			await r.store.flushPage(BLOCK_1);
			await vi.advanceTimersByTimeAsync(1600);
			expect.soft(r.writer.isOwed(BLOCK_1)).toBe(true);
			expect.soft(r.fake.files.get(path)).toBe(old);
			expect.soft(r.created).toEqual([]);
			ready = true;
			await pastEveryTimer();
			expect.soft((await r.writer.markerAt(path))?.stamp).toBe(r.store.knownHash.get(BLOCK_1));
			expect.soft(modified.mock.calls.map(([f]) => f.path)).toEqual([path]);
			expect.soft(r.created).toEqual([]);
			expect.soft(r.writer.isOwed(BLOCK_1)).toBe(false);
		} finally { r.writer.dispose(); }
	});
});

it.each(["lookup gap", "late rename", "recreated", "other ID", "stale ID"])("only updates the verified note's picture after a save (%s)", async state => {
	const r = rig();
	const vault = r.plugin.app.vault;
	const lookup = vault.getAbstractFileByPath;
	const page = blockPage();
	page.strokes.push(stroke("local"));
	if (state === "lookup gap") {
		const seen = vi.fn(lookup);
		vault.getAbstractFileByPath = seen.mockReturnValueOnce(null);
	}
	r.writer.savesFor(NOTE).schedule(BLOCK_1, page);
	if (state === "lookup gap" || state === "late rename") {
		if (state === "late rename") {
			r.plugin.notePageId = () => null;
			Object.assign(r.plugin.app.metadataCache, { getFileCache: () => null });
			await vi.advanceTimersByTimeAsync(4750);
		}
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
		if (state === "late rename") await vi.advanceTimersByTimeAsync(3000);
	} else {
		const next = Object.assign(new TFile(), { path: NOTE, extension: "md" });
		vault.getAbstractFileByPath = p => p === NOTE ? next : lookup(p);
		if (state === "recreated") {
			r.pageIds.handleDelete(NOTE);
			r.plugin.notePageId = () => null;
			await vi.advanceTimersByTimeAsync(1600);
			r.pageIds.register(NOTE, NOTE_ID);
		} else {
			Object.assign(vault, { cachedRead: async () => "---\nhandwriting-page-id: other-id\n---\nBody" });
			if (state === "other ID") r.plugin.notePageId = () => "other-id";
			await vi.advanceTimersByTimeAsync(1600);
		}
	}
	const foreign = state === "other ID" || state === "stale ID";
	r.plugin.notePageId = () => foreign ? "other-id" : NOTE_ID;
	await pastEveryTimer();
	const fresh = new PageStore({ vault: { adapter: r.fake } } as never);
	expect((await fresh.load(BLOCK_1))?.data.strokes.map(s => s.id)).toEqual(["s1", "local"]);
	const target = state === "recreated" ? "n.block1.svg" : "Renamed.block1.svg";
	expect.soft(r.created.map(c => c.path)).toEqual(foreign ? [] : [target]);
	if (!foreign) expect.soft(readSvgCopyMarker(r.fake.files.get(target) ?? "")?.stamp).toBe(fresh.knownHash.get(BLOCK_1));
});

it("refreshes an outdated picture when the block reopens after the writer stops", async () => {
	const r = rig();
	const path = "n.block1.svg";
	r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
	await pastEveryTimer();
	const before = r.fake.files.get(path);
	const page = blockPage();
	page.strokes.push(stroke("later"));
	r.writer.dispose();
	r.writer.savesFor(NOTE).schedule(BLOCK_1, page);
	await r.store.flush();
	await pastEveryTimer();
	expect(r.fake.files.get(path)).toBe(before);
	const store = new PageStore({ vault: { adapter: r.fake } } as never);
	const asked = new Map();
	const writer = new BlockSvgWriter(blockSvgHost({ ...r.plugin, store } as never, asked));
	writeBlockPicturesOnSaves(store, writer, asked);
	try {
		expect((await store.load(BLOCK_1))?.data.strokes.map(s => s.id)).toEqual(["s1", "later"]);
		await writer.markerAt(path);
		await pastEveryTimer();
		expect(readSvgCopyMarker(r.fake.files.get(path)!)?.stamp).toBe(store.knownHash.get(BLOCK_1));
	} finally { writer.dispose(); }
});

it.each([false, true])("keeps the latest page and picture together across a second reading pause (peer change %s)", async changed => {
	const r = rig();
	const path = "n.block1.svg";
	r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
	await pastEveryTimer();
	const next = blockPage();
	next.strokes = Array.from({ length: 1001 }, (_, n) => stroke("line-" + n));
	const host = blockSvgHost(r.plugin as never, r.asked);
	const landed = host.landedPage;
	let pauses = 0;
	host.landedPage = (id, pause) => landed(id, async () => {
		if (++pauses === 2 && changed) {
			const peer = blockPage();
			peer.strokes.push(stroke("peer"));
			r.fake.externalWrite(`.handwriting/${id}.json`, serializePage(peer));
			await r.store.load(id);
		}
		return pause();
	});
	const writer = new BlockSvgWriter(host);
	writeBlockPicturesOnSaves(r.store, writer, r.asked);
	try {
		writer.savesFor(NOTE).schedule(BLOCK_1, next);
		await pastEveryTimer();
		expect(pauses).toBeGreaterThanOrEqual(2);
		const fresh = new PageStore({ vault: { adapter: r.fake } } as never);
		const saved = await fresh.load(BLOCK_1);
		expect(saved?.data.strokes.at(-1)?.id).toBe(changed ? "peer" : "line-1000");
		const stamp = fresh.knownHash.get(BLOCK_1);
		const marker = readSvgCopyMarker(r.fake.files.get(path)!);
		expect(marker?.stamp).toBe(stamp);
	} finally { writer.dispose(); }
});

it.each(["verified", "lost at dispatch", "last retry"])("follows the renamed file through the final picture search (%s)", async state => {
	const r = rig();
	const vault = r.plugin.app.vault, cache = r.plugin.app.metadataCache;
	const lookup = vault.getAbstractFileByPath;
	const page = blockPage();
	const saves = r.writer.savesFor(NOTE);
	const exists = r.fake.exists.bind(r.fake);
	let misses = 0, lookups = 0, checks = 0;
	const rename = () => {
		r.note.path = "Renamed.md";
		r.pageIds.handleRename(NOTE, r.note.path);
	};
	vault.getAbstractFileByPath = path => {
		if (path === NOTE && ++lookups === 2 && state === "lost at dispatch") {
			misses++;
			return null;
		}
		return lookup(path);
	};
	saves.schedule(BLOCK_1, page);
	if (state === "last retry") {
		Object.assign(cache, { getFileCache: () => null });
		r.plugin.notePageId = () => { checks++; return null; };
		await vi.advanceTimersByTimeAsync(4750);
		r.plugin.notePageId = () => NOTE_ID;
		vi.spyOn(r.fake, "exists").mockImplementation(async path => {
			if (path === "n.block1.svg" && r.note.path === NOTE) {
				rename();
				r.plugin.notePageId = () => null;
			}
			return exists(path);
		});
		await vi.advanceTimersByTimeAsync(3500);
		r.plugin.notePageId = () => NOTE_ID;
	} else rename();
	await pastEveryTimer();
	const pageOnDisk = new PageStore({ vault: { adapter: r.fake } } as never);
	expect((await pageOnDisk.load(BLOCK_1))?.data.strokes.map(s => s.id)).toEqual(["s1"]);
	expect(misses).toBe(state === "lost at dispatch" ? 1 : 0);
	expect(r.note.path).toBe("Renamed.md");
	expect.soft(r.created.map(c => c.path)).toEqual(["Renamed.block1.svg"]);
	expect.soft(readSvgCopyMarker(r.fake.files.get("Renamed.block1.svg") ?? "")?.stamp).toBe(pageOnDisk.knownHash.get(BLOCK_1));
});

it.each(["quit", "unload", "hide", "drained"])("reopens the picture from the last saved ink after %s during the save delay", async end => {
	const { rig: noteRig, tearDownRig } = await import("./blockDuplicateMoveRig.test.util");
	const { plugin } = noteRig([NOTE]);
	const r = rig();
	plugin.store = r.store;
	plugin.blockPictures = r.writer;
	const path = "n.block1.svg";
	try {
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage());
		await pastEveryTimer();
		const before = r.fake.files.get(path)!;
		const latest = blockPage();
		latest.strokes.push(stroke("added"));
		r.writer.savesFor(NOTE).schedule(BLOCK_1, latest);
		expect(r.store.hasQueuedWrite(BLOCK_1)).toBe(true);
		if (end === "drained") await pastEveryTimer();
		if (end === "quit") {
			const tasks: Array<() => Promise<void>> = [];
			plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
			await Promise.all(tasks.map(run => run()));
		}
		if (end === "unload") {
			r.writer.dispose();
			await plugin.finishPersistence();
		}
		if (end === "hide") plugin.flushOnHide();
		const immediate = r.fake.files.get(path) === before;
		const queued = r.store.hasQueuedWrite(BLOCK_1);
		if (end === "quit") r.writer.dispose();
		await pastEveryTimer();
		r.writer.dispose();
		const store = new PageStore({ vault: { adapter: r.fake } } as never);
		const asked: AskedBlockSaves = new Map();
		const next = new BlockSvgWriter(blockSvgHost({ ...r.plugin, store } as never, asked));
		writeBlockPicturesOnSaves(store, next, asked);
		try {
			const page = await store.load(BLOCK_1);
			expect(page?.data.strokes.map(s => s.id)).toEqual(["s1", "added"]);
			const marker = await next.markerAt(path);
			await pastEveryTimer();
			const stamp = store.knownHash.get(BLOCK_1);
			expect(readSvgCopyMarker(r.fake.files.get(path)!)?.stamp).toBe(stamp);
		} finally { next.dispose(); }
	} finally {
		r.writer.dispose();
		tearDownRig();
	}
});
