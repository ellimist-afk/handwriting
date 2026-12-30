import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { BLOCK_SLICE_MS, BlockSvgWriter, blockFrame } from "./BlockSvgWriter";
import { blockSvgHost, landedRoundTrip, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { inkToSvgSliced, readSvgCopyMarker } from "../ink/SvgExport";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { bumpStrokeRev } from "../ink/StrokeRev";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const NOTE = "n.md";

function fineStroke(id: string, shift = 0): InkStroke {
	const width = 2.5;
	const points = Array.from({ length: 9 }, (_, i) => ({ x: 20.123456 + shift + i * 7.33371, y: 30.987654 + i * 3.11117, pressure: 0.411237 + i * 0.033371, t: i * 8 }));
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function blockPage(strokes: InkStroke[]): PageData {
	const page = emptyPage(BLOCK_1);
	page.surface = "block";
	page.blockBox = { width: 600, height: 120 };
	page.strokes = strokes;
	return page;
}

function fixture(name: string): { page: PageData; id: string } {
	const json = readFileSync(`test/render/fixtures/${name}`, "utf8");
	const id = (JSON.parse(json) as { pageId: string }).pageId;
	return { page: parsePage(json, id).data, id };
}

const LINKED = "22222222-3333-4444-5555-666666666666";

function linkedPage(unknown: boolean): { page: PageData; id: string } {
	const strokes = Array.from({ length: 600 }, (_, i) => fineStroke(`s${i}`, i % 40));
	const raw = JSON.parse(serializePage({ ...emptyPage(LINKED), strokes })) as Record<string, unknown> & { strokes: Record<string, unknown>[] };
	raw.textBoxes = [
		{ id: "tb1", x: 10, y: 400, width: 320, z: 1 },
		{ id: "tb2", x: 40, y: 900, width: 200, z: 2 },
	];
	raw.images = [{ id: "im1", x: 5, y: 5, width: 64, height: 48, z: 3 }];
	const group = (id: string, strokeIds: string[]) => ({
		v: 1,
		id,
		strokeIds,
		target: { kind: "range", from: 4, to: 11, text: "benzene", before: "The ", after: " ring." },
		ref: { x: 0, y: 40.5 },
		layout: { width: 672, font: 19 },
		probe: { id: strokeIds[0], x: 10, y: 20 },
	});
	const groups: Record<string, unknown>[] = [
		group("att-first", ["s0", "s1", "s2"]),
		group("att-across", ["s3", "s599", "s300"]),
		group("att-gone", ["s300"]),
		{ v: 2, id: "att-later", strokeIds: ["s598"], anchor: { line: 3, kind: "future" } },
	];
	raw.attachments = groups;
	if (unknown) {
		Object.assign(raw.strokes[0]!, { future: { seen: 0 } });
		Object.assign(raw.strokes[3]!, { future: [3, "named"] });
		Object.assign(raw.strokes[150]!, { tool: "marker" });
		Object.assign(raw.strokes[299]!, { future: { seen: 299 }, device: "stylus" });
		Object.assign(raw.strokes[598]!, { later: true });
		Object.assign((raw.textBoxes as Record<string, unknown>[])[1]!, { future: "box" });
		Object.assign((raw.images as Record<string, unknown>[])[0]!, { future: "image" });
		Object.assign(groups[1]!, { future: "group" });
		Object.assign(groups[2]!, { future: "gone group" });
		raw.futureTop = { kept: 1 };
	}
	const page = parsePage(JSON.stringify(raw), LINKED).data;
	page.strokes = page.strokes.filter((s) => s.id !== "s300");
	return { page, id: LINKED };
}

async function readInPieces(page: PageData, id: string): Promise<{ pieced: PageData | null; pauses: number }> {
	let pauses = 0;
	const pieced = await landedRoundTrip(page, page.strokes.slice(), id, async () => {
		pauses++;
		return true;
	});
	return { pieced, pauses };
}

function rig() {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const pageIds = new PageIdIndex();
	pageIds.register(NOTE, NOTE_ID);
	const makeFile = (path: string) => Object.assign(new TFile(), { path, extension: path.split(".").pop() });
	let note = makeFile(NOTE);
	const file = (p: string) => p === NOTE ? note : fake.files.has(p) ? makeFile(p) : null;
	const replaceNote = () => {
		const previous = note;
		note = makeFile(NOTE);
		expect(file(NOTE)).not.toBe(previous);
		expect(pageIds.owner(NOTE_ID)).toBe(note.path);
	};
	const plugin = {
		store,
		pageIds,
		pageIdWatchReady: true,
		notePageId: () => NOTE_ID,
		app: {
			vault: {
				adapter: fake,
				cachedRead: async () => "---\nhandwriting-page-id: " + NOTE_ID + "\n---\nBody",
				getAbstractFileByPath: file,
				create: async (p: string, t: string) => fake.externalWrite(p, t),
				modify: async (f: { path: string }, t: string) => fake.externalWrite(f.path, t),
			},
			metadataCache: { getFileCache: () => ({ embeds: [] }), getFirstLinkpathDest: () => null },
		},
	};
	const asked: AskedBlockSaves = new Map();
	const host = blockSvgHost(plugin as never, asked);
	const writer = new BlockSvgWriter(host);
	writeBlockPicturesOnSaves(store, writer, asked);
	return { fake, store, host, writer, replaceNote };
}

async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(2_000);
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("the pieced read is the whole round trip", () => {
	const cases: [string, () => { page: PageData; id: string }][] = [
		["the largest ink page fixture (1527 strokes, text boxes)", () => fixture("alan-ink-75d1627a.json")],
		["a page with text boxes and attachments", () => fixture("drift-test-ink-a0af7bc7.json")],
		["a block page", () => ({ page: blockPage(Array.from({ length: 40 }, (_, i) => fineStroke(`b${i}`, i))), id: BLOCK_1 })],
	];
	it.each(cases)("%s", async (_name, make) => {
		const { page, id } = make();
		let pauses = 0;
		const pieced = await landedRoundTrip(page, page.strokes.slice(), id, async () => {
			pauses++;
			return true;
		});
		expect(pauses, "premise: the read paused before its pieces").toBeGreaterThan(0);
		expect(pieced).toEqual(parsePage(serializePage(page), id).data);
	});

	it("the largest page is read in more than one piece", async () => {
		const { page, id } = fixture("alan-ink-75d1627a.json");
		let pauses = 0;
		await landedRoundTrip(page, page.strokes.slice(), id, async () => {
			pauses++;
			return true;
		});
		expect(pauses).toBeGreaterThan(1);
	});

	it("ink attached to text keeps the strokes it names across pieces, and drops the ones the page no longer holds", async () => {
		const { page, id } = linkedPage(false);
		const whole = parsePage(serializePage(page), id).data;
		expect(
			whole.attachments?.map((a) => [a.id, "strokeIds" in a ? a.strokeIds : null]),
			"premise: the codec keeps the named strokes the page holds, drops a group left with none, keeps the unread group"
		).toEqual([
			["att-first", ["s0", "s1", "s2"]],
			["att-across", ["s3", "s599"]],
			["att-later", null],
		]);
		expect(whole.textBoxes.map((b) => b.id), "premise: the text boxes and the image ride along").toEqual(["tb1", "tb2"]);
		expect(whole.images.map((im) => im.id)).toEqual(["im1"]);
		const { pieced, pauses } = await readInPieces(page, id);
		expect(pauses, "premise: two pieces at least, and the groups after them").toBeGreaterThanOrEqual(3);
		expect(pieced?.attachments).toEqual(whole.attachments);
		expect(pieced).toEqual(whole);
	});

	it("fields this build does not know, on strokes in every piece and on the other objects, come back as the whole read gives them", async () => {
		const { page, id } = linkedPage(true);
		expect(
			Object.keys(page.unknownByObject).sort(),
			"premise: the page carries unknown fields on strokes in both pieces, a box, an image and two groups"
		).toEqual(["att-across", "att-gone", "im1", "s0", "s150", "s299", "s3", "s598", "tb2"]);
		expect(page.unknownTop, "premise: and on the page").toEqual({ futureTop: { kept: 1 } });
		const whole = parsePage(serializePage(page), id).data;
		const { pieced, pauses } = await readInPieces(page, id);
		expect(pauses, "premise: two pieces at least, and the groups after them").toBeGreaterThanOrEqual(3);
		expect(pieced?.unknownByObject).toEqual(whole.unknownByObject);
		expect(pieced?.unknownTop).toEqual(whole.unknownTop);
		expect(pieced).toEqual(whole);
	});
});

describe("a block save at the same note path and page id", () => {
	it.each(["same file", "replacement before dispatch", "replacement during the write"])("%s keeps the page and its picture", async (when) => {
		vi.stubGlobal("window", globalThis);
		vi.useFakeTimers();
		const r = rig();
		const page = blockPage([fineStroke("saved"), fineStroke("latest", 9)]);
		const saves = r.writer.savesFor(NOTE);
		const outcome = r.writer.outcomeOf(BLOCK_1);
		const write = gate();
		r.fake.writeGate = write.promise;
		if (when === "replacement before dispatch") r.replaceNote();
		saves.schedule(BLOCK_1, page);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(r.fake.writeAttempts).toBeGreaterThan(0);
		expect(r.store.hasQueuedWrite(BLOCK_1)).toBe(true);
		if (when === "replacement during the write") r.replaceNote();
		expect(r.writer.heldBy(BLOCK_1, NOTE)).toBe(true);
		write.release();
		await pastEveryTimer();

		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes).toEqual(parsePage(serializePage(page), BLOCK_1).data.strokes);
		const stamp = r.store.knownHash.get(BLOCK_1);
		expect(stamp).toBeDefined();
		const marker = { pageId: BLOCK_1, stamp };
		const svg = await inkToSvgSliced(loaded!.data.strokes, marker, async () => true, BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
		expect.soft(await outcome).toEqual({ kind: "written", path: "n.block1.svg" });
		expect(r.fake.files.get("n.block1.svg")).toBe(svg);
	});
});

describe("a save that lands during a pause", () => {
	it("makes the read null, and the picture comes from the newer landing", async () => {
		vi.stubGlobal("window", globalThis);
		vi.useFakeTimers();
		const r = rig();
		r.writer.savesFor(NOTE).schedule(BLOCK_1, blockPage([fineStroke("f1"), fineStroke("f2", 3)]));
		await pastEveryTimer();
		expect(r.fake.files.has("n.block1.svg"), "premise: the first landing wrote its picture").toBe(true);
		const newer = blockPage([fineStroke("g1"), fineStroke("g2", 5), fineStroke("g3", 9), fineStroke("g4", 13)]);
		let landedMidRead = false;
		const read = await r.host.landedPage(BLOCK_1, async () => {
			if (!landedMidRead) {
				landedMidRead = true;
				r.writer.savesFor(NOTE).schedule(BLOCK_1, newer);
				await pastEveryTimer();
			}
			return true;
		});
		expect(landedMidRead, "premise: the read paused, and a newer save landed in that pause").toBe(true);
		expect(read, "a read across a newer landing was handed on").toBeNull();
		await pastEveryTimer();
		const stamp = r.store.knownHash.get(BLOCK_1);
		const written = r.fake.files.get("n.block1.svg");
		expect(readSvgCopyMarker(written!)?.stamp, "the picture is not stamped with the newer landing").toBe(stamp);
		const loaded = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
		expect(loaded?.data.strokes.length, "premise: the newer page loads back").toBe(4);
		const marker = stamp !== undefined ? { pageId: BLOCK_1, stamp } : { pageId: BLOCK_1 };
		const again = await inkToSvgSliced(loaded!.data.strokes, marker, async () => true, BLOCK_SLICE_MS, () => 0, blockFrame(loaded!.data)!);
		expect(written, "the picture is not the picture of the newer landing").toBe(again);
	});
});

describe("anything that moves during a pause makes the read null", () => {
	const movingPage = (): PageData => blockPage(Array.from({ length: 300 }, (_, i) => fineStroke(`r${i}`, i % 40)));
	function hostRig() {
		const fake = new FakeAdapter();
		fake.dirs.add(".handwriting");
		const store = new PageStore({ vault: { adapter: fake } } as never);
		const plugin = {
			store,
			pageIds: new PageIdIndex(),
			app: {
				vault: { adapter: fake, getAbstractFileByPath: () => null },
				metadataCache: { getFileCache: () => ({ embeds: [] }), getFirstLinkpathDest: () => null },
			},
		};
		const asked: AskedBlockSaves = new Map();
		return { store, asked, host: blockSvgHost(plugin as never, asked) };
	}
	type HostRig = ReturnType<typeof hostRig>;
	async function readDuring(page: PageData, during: (n: number, r: HostRig) => boolean | void) {
		const r = hostRig();
		r.asked.set(BLOCK_1, page);
		let pauses = 0;
		const got = await r.host.landedPage(BLOCK_1, async () => during(++pauses, r) !== false);
		return { got, pauses };
	}

	it("premise: with nothing moving, the read is the whole round trip, paused twice at least", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, () => {});
		expect(pauses).toBeGreaterThanOrEqual(2);
		expect(got).not.toBeNull();
		expect(got?.page).toEqual(parsePage(serializePage(page), BLOCK_1).data);
	});

	it("a stroke the first piece read, changed in place with its rev bumped", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n) => {
			if (n !== 2) return;
			const s = page.strokes[0]!;
			s.points[0]!.x += 3;
			bumpStrokeRev(s);
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("a stroke the first piece read, replaced in place by a new one under its id", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n) => {
			if (n === 2) page.strokes[0] = fineStroke("r0", 7);
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("a stroke added to the page", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n) => {
			if (n === 2) page.strokes.push(fineStroke("r300", 1));
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("the page asked again", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n, r) => {
			if (n === 2) r.asked.set(BLOCK_1, blockPage(page.strokes.slice()));
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("a write of the page queued", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n, r) => {
			if (n === 2) vi.spyOn(r.store, "hasQueuedWrite").mockReturnValue(true);
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("a save of the page asked and not landed", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n, r) => {
			if (n === 2) vi.spyOn(r.store, "latestUnlanded").mockReturnValue(page);
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("the content stamp of the page changed", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n, r) => {
			if (n === 2) r.store.knownHash.set(BLOCK_1, "newer");
		});
		expect(pauses, "premise").toBeGreaterThanOrEqual(2);
		expect(got).toBeNull();
	});

	it("a pause that says stop at the second stroke piece: null, and no pause after it", async () => {
		const page = movingPage();
		const { got, pauses } = await readDuring(page, (n) => n < 2);
		expect(pauses).toBe(2);
		expect(got).toBeNull();
	});

	it("a pause that says stop before the ink attached to text: null", async () => {
		const { page, id } = linkedPage(false);
		let all = 0;
		const whole = await landedRoundTrip(page, page.strokes.slice(), id, async () => (all++, true), () => 0);
		expect(whole, "premise: the whole round trip").toEqual(parsePage(serializePage(page), id).data);
		expect(all, "premise: two stroke pieces, then the groups").toBe(3);
		let n = 0;
		const got = await landedRoundTrip(page, page.strokes.slice(), id, async () => ++n < 3, () => 0);
		expect(n).toBe(3);
		expect(got).toBeNull();
	});
});

describe("a page that repeats a stroke id", () => {
	it("is read whole, with no pause, and says so once", async () => {
		const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
		const page = blockPage([fineStroke("d1"), fineStroke("d1", 4), fineStroke("d2", 8)]);
		let pauses = 0;
		const got = await landedRoundTrip(page, page.strokes.slice(), BLOCK_1, async () => {
			pauses++;
			return true;
		});
		expect(got?.strokes.map((s) => s.id), "premise: the codec names the second d1 on its own").toEqual(["d1", "d1-2", "d2"]);
		expect(got).toEqual(parsePage(serializePage(page), BLOCK_1).data);
		expect(pauses, "the whole read paused").toBe(0);
		expect(debug).toHaveBeenCalledTimes(1);
		expect(String(debug.mock.calls[0]?.[0])).toMatch(/repeats a stroke id/);
	});
});
