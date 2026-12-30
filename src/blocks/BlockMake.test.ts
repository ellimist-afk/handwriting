import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { resetForks } from "../persistence/ForkResolution";
import { deviceNamePart, parseSaveTmpName, saveTmpFileName } from "../persistence/InkFolder";
import { PageStore } from "../persistence/PageStore";
import { BlockPictureFailed, blockNumbersUsed, freeBlockNumber, makeBlock, makeDraft, newBlockPage, type BlockMakeHost } from "./BlockMake";
import { blockFrame, type BlockPictureOutcome } from "./BlockSvgWriter";
import { blockLayout } from "./BlockEmbed";

type Step = "read" | "claim" | "names" | "save" | "picture";

function fakeHost(opts: { held?: string | null; claimTo?: string; fail?: Step; ink?: string[]; beside?: string[]; future?: boolean; skip?: string; ownerLag?: number } = {}) {
	const steps: string[] = [];
	const saved = new Map<string, PageData>();
	let minted = 0;
	let notePath = "";
	let lag = opts.ownerLag ?? 0;
	const waiting = new Map<string, (o: BlockPictureOutcome) => void>();
	const failAt = (s: Step): void => {
		if (opts.fail === s) throw new Error(`planted ${s}`);
	};
	const host: BlockMakeHost = {
		readPageId: (path) => {
			notePath = path;
			steps.push("read");
			failAt("read");
			return opts.held ?? null;
		},
		claimId: async (_path, proposed) => {
			steps.push(`claim ${proposed}`);
			failAt("claim");
			return opts.future ? { pageId: proposed, futureVersion: 99 } : { pageId: opts.claimTo ?? proposed };
		},
		newPageId: () => `minted-${++minted}`,
		inkFileNames: async () => {
			steps.push("ink names");
			failAt("names");
			return opts.ink ?? [];
		},
		namesBesideNote: async () => opts.beside ?? [],
		savePage: async (pageId, page) => {
			steps.push(`save ${pageId}`);
			failAt("save");
			saved.set(pageId, page);
			steps.push(`picture ${pageId}`);
			const n = pageId.slice(pageId.lastIndexOf("block") + 5);
			waiting.get(pageId)?.(
				opts.fail === "picture"
					? { kind: "failed" }
					: opts.skip !== undefined
						? { kind: "skipped", why: opts.skip }
						: { kind: "written", path: `${notePath.replace(/\.md$/, "")}.block${n}.svg` }
			);
			return true;
		},
		pictureOutcome: (pageId) => new Promise((resolve) => void waiting.set(pageId, resolve)),
		noteHolding: () => {
			if (lag > 0) {
				lag--;
				return null;
			}
			return notePath;
		},
		sleep: async () => {
			steps.push("sleep");
		},
	};
	return { host, steps, saved };
}

const SIZE = { width: 640, rowPx: 24 };

describe("the note's page id", () => {
	it("a note with an id keeps it: no claim", async () => {
		const { host, steps } = fakeHost({ held: "held-a" });
		const made = await makeBlock(host, "A.md", SIZE);
		expect(made.pageId).toBe("held-a.block1");
		expect(steps.some((s) => s.startsWith("claim"))).toBe(false);
	});

	it("a note with no id gets one through the claim call, with an id the host mints", async () => {
		const { host, steps } = fakeHost({ held: null });
		const made = await makeBlock(host, "B.md", SIZE);
		expect(steps[1]).toBe("claim minted-1");
		expect(made.pageId).toBe("minted-1.block1");
	});

	it("a claim that finds an id already written takes that id", async () => {
		const { host } = fakeHost({ held: null, claimTo: "found-c" });
		expect((await makeBlock(host, "C.md", SIZE)).pageId).toBe("found-c.block1");
	});

	it("a note that declares a newer format makes nothing", async () => {
		const { host, steps } = fakeHost({ held: null, future: true });
		await expect(makeBlock(host, "D.md", SIZE)).rejects.toThrow("newer Handwriting format");
		expect(steps.some((s) => s.startsWith("save"))).toBe(false);
	});
});

describe("the block's number", () => {
	it("pages, tmp, conflict and trash copies of a number take it, for this note's id only", () => {
		const used = blockNumbersUsed("nid", "f/Note.md", [
			"nid.block1.json",
			"nid.block2-tmp",
			"nid.block3.conflict-17.json",
			"nid.block4-1700000000000.json",
			"nid.json",
			"other.block5.json",
			"nid.block6x.json",
			"xnid.block7.json",
		], []);
		expect([...used].sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
	});

	it("a picture beside the note takes its number, its -k copies too, any case", () => {
		const used = blockNumbersUsed("nid", "f/Note.md", [], ["Note.block1.svg", "Note.block2-2.svg", "note.BLOCK3.svg", "Note.block4.png", "Other.block5.svg"]);
		expect([...used].sort((a, b) => a - b)).toEqual([1, 2, 3]);
	});

	it("block 10's files do not take block 1", () => {
		expect([...blockNumbersUsed("nid", "Note.md", ["nid.block10.json"], ["Note.block10.svg"])]).toEqual([10]);
	});

	it("the make takes the first number no page, trash copy or picture has", async () => {
		const { host } = fakeHost({ held: "e-id", ink: ["e-id.block1.json", "e-id.block2-1700000000000.json"], beside: ["E.block3.svg"] });
		expect((await makeBlock(host, "E.md", SIZE)).pageId).toBe("e-id.block4");
	});

	it("two makes started together take two numbers", async () => {
		const { host, saved } = fakeHost({ held: "f-id" });
		const [one, two] = await Promise.all([makeBlock(host, "F.md", SIZE), makeBlock(host, "F.md", SIZE)]);
		expect(new Set([one.pageId, two.pageId])).toEqual(new Set(["f-id.block1", "f-id.block2"]));
		expect(saved.size).toBe(2);
	});
});

describe("the block's number beside a save cut off on disk", () => {
	const FOLDER = ".handwriting";
	const DEV_D = "d0d0d0d0-0000-4000-8000-00000000000d";
	const DEV_E = "e0e0e0e0-0000-4000-8000-00000000000e";

	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
		resetForks();
	});
	afterEach(() => {
		resetForks();
		vi.unstubAllGlobals();
	});

	class Disk extends FakeAdapter {
		constructor() {
			super();
			this.refuseRenameOntoFile = true;
			this.dirs.add(FOLDER);
		}
		async list(dir: string) {
			const direct = (x: string) => x.slice(0, x.lastIndexOf("/")) === dir;
			return { files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) };
		}
		touches(path: string): string[] {
			return this.log.filter((l) => l === `write ${path}` || l === `remove ${path}` || l.startsWith(`rename ${path} -> `) || l.endsWith(` -> ${path}`));
		}
	}

	function storeOn(disk: Disk, device: string): PageStore {
		const local = new Map<string, unknown>();
		const app = {
			vault: { adapter: disk },
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => {
				if (value === null || value === undefined) local.delete(key);
				else local.set(key, value);
			},
		};
		const store = new PageStore(app as never);
		store.useDeviceId(device);
		return store;
	}

	function hostOn(disk: Disk, store: PageStore, held: string) {
		const rig = fakeHost({ held });
		const names = async (dir: string) => (await disk.list(dir)).files.map((f) => f.slice(f.lastIndexOf("/") + 1));
		rig.host.inkFileNames = async () => {
			const out: string[] = [];
			for (const folder of store.searchFolders()) out.push(...(await names(folder)), ...(await names(store.trashDirIn(folder))));
			return out;
		};
		const answerPicture = rig.host.savePage;
		rig.host.savePage = async (pageId, page, notePath) => {
			await store.saveNow(pageId, page);
			const landed = !store.hasQueuedWrite(pageId) && store.latestUnlanded(pageId) === null;
			await answerPicture(pageId, page, notePath);
			return landed;
		};
		return rig;
	}

	function stroke(id: string): InkStroke {
		const points = [
			{ x: 12.17, y: 23.01, pressure: 0.412, t: 0 },
			{ x: 40.92, y: 31.25, pressure: 0.893, t: 21 },
		];
		return { id, createdAt: 900, tool: "pen", color: "#235aa1", width: 1.219, points, bbox: computeBBox(points, 2.438) };
	}

	async function makeBesideCutOffSave(noteId: string, maker: string): Promise<void> {
		const disk = new Disk();
		const prior: PageData = { ...newBlockPage(`${noteId}.block1`, SIZE), strokes: [stroke("old-1"), stroke("old-2")] };
		const pendingText = serializePage(prior);
		const pending = `${FOLDER}/${noteId}.block1+save-${deviceNamePart(DEV_D)}.json.tmp`;
		disk.externalWrite(pending, pendingText);
		const store = storeOn(disk, maker);
		const told: string[] = [];
		store.onConflict = (pageId, kept) => void told.push(`${pageId} ${kept}`);
		const { host, saved } = hostOn(disk, store, noteId);
		const first = `${noteId}.block1`;
		const second = `${noteId}.block2`;
		expect([...disk.files.keys()], "precondition: the cut-off save is the only file").toEqual([pending]);
		expect(await host.inkFileNames(), "precondition: the host lists it").toEqual([pending.slice(FOLDER.length + 1)]);
		expect(await host.namesBesideNote(`${noteId}.md`)).toEqual([]);
		const seed = parsePage(disk.files.get(pending)!, first);
		expect(seed.damaged).toBeFalsy();
		expect(seed.data.pageId).toBe(first);
		expect(seed.data.strokes.map((s) => s.id)).toEqual(["old-1", "old-2"]);

		const made = await makeBlock(host, `${noteId}.md`, SIZE);

		expect(made.pageId, "the number the cut-off save names is used").toBe(second);
		expect([...saved.keys()]).toEqual([second]);
		expect(disk.touches(pending), "no write, rename or remove named the cut-off save").toEqual([]);
		expect(disk.files.get(pending), "its bytes are the same").toBe(pendingText);
		expect(disk.files.has(`${FOLDER}/${first}.json`), "no page was made under number 1").toBe(false);
		expect([...disk.files.keys()].filter((path) => path.includes(".conflict-")), "no conflict copy").toEqual([]);
		expect(told, "no conflict told").toEqual([]);
		const fresh = parsePage(disk.files.get(`${FOLDER}/${second}.json`)!, second);
		expect(fresh.damaged).toBeFalsy();
		expect(fresh.data.strokes).toEqual([]);
		const later = await storeOn(disk, DEV_D).load(first);
		expect(later?.damaged).toBeFalsy();
		expect(later?.data.strokes.map((s) => s.id)).toEqual(["old-1", "old-2"]);
	}

	it("cut off on this install: the new block takes 2 and no write touches that save", () => makeBesideCutOffSave("n-own", DEV_D));

	it("cut off on another install: the new block takes 2 and no write touches that save", () => makeBesideCutOffSave("n-peer", DEV_E));

	it("block 10's cut-off save and another note's do not hold number 1", async () => {
		const disk = new Disk();
		const device = deviceNamePart(DEV_D);
		const block10 = `${FOLDER}/n-ctl.block10+save-${device}.json.tmp`;
		const otherNote = `${FOLDER}/xn-ctl.block1+save-${device}.json.tmp`;
		disk.externalWrite(block10, serializePage(newBlockPage("n-ctl.block10", SIZE)));
		disk.externalWrite(otherNote, serializePage(newBlockPage("xn-ctl.block1", SIZE)));
		const { host } = hostOn(disk, storeOn(disk, DEV_D), "n-ctl");
		expect((await makeBlock(host, "n-ctl.md", SIZE)).pageId).toBe("n-ctl.block1");
		expect(disk.touches(block10)).toEqual([]);
		expect(disk.touches(otherNote)).toEqual([]);
	});

	it("a cut-off save's name takes its own number: 10 takes 10 and leaves 1, another note's takes none here", () => {
		const names = [saveTmpFileName({ pageId: "nid.block10", device: "local" }), saveTmpFileName({ pageId: "other.block1", device: "peer" }), saveTmpFileName({ pageId: "xnid.block2", device: "peer" })];
		for (const name of names) expect(parseSaveTmpName(name), `precondition: ${name} is a save's own name`).not.toBeNull();
		expect([...blockNumbersUsed("nid", "Note.md", names, [])]).toEqual([10]);
		expect([...blockNumbersUsed("nid", "Note.md", [saveTmpFileName({ pageId: "nid.block1", device: "peer" })], [])]).toEqual([1]);
	});

	it.each(["makeBlock", "makeDraft", "freeBlockNumber"] as const)("%s takes 2 when only a cut-off save names 1", async (path) => {
		const noteId = `cut-${path}`;
		const pending = saveTmpFileName({ pageId: `${noteId}.block1`, device: "peer" });
		expect(parseSaveTmpName(pending)?.pageId, "precondition: a save's own name").toBe(`${noteId}.block1`);
		const { host } = fakeHost({ held: noteId, ink: [pending] });
		const taken =
			path === "makeBlock"
				? (await makeBlock(host, "Cut.md", SIZE)).pageId
				: path === "makeDraft"
					? (await makeDraft(host, () => "Cut.md", SIZE)).pageId
					: `${noteId}.block${await freeBlockNumber(host, noteId, "Cut.md")}`;
		expect(taken).toBe(`${noteId}.block2`);
	});

	it.each(["makeBlock", "makeDraft", "freeBlockNumber"] as const)("%s takes 2 when only a saved place names 1", async (path) => {
		const noteId = `placed-${path}`;
		const { host, saved } = fakeHost({ held: noteId });
		host.placedIds = () => [`${noteId}.block1`, `other-${noteId}.block3`];
		const taken =
			path === "makeBlock"
				? (await makeBlock(host, "Placed.md", SIZE)).pageId
				: path === "makeDraft"
					? (await makeDraft(host, () => "Placed.md", SIZE)).pageId
					: `${noteId}.block${await freeBlockNumber(host, noteId, "Placed.md")}`;
		expect(taken, "1 is the placed block's").toBe(`${noteId}.block2`);
		expect(saved.has(`${noteId}.block1`), "nothing is written for the placed block").toBe(false);
	});

	it.each(["makeBlock", "makeDraft", "freeBlockNumber"] as const)("%s takes 11 when 1 to 9 are live and only a cut-off save names 10", async (path) => {
		const noteId = `ten-${path}`;
		const live = Array.from({ length: 9 }, (_, i) => `${noteId}.block${i + 1}.json`);
		const pending = saveTmpFileName({ pageId: `${noteId}.block10`, device: "local" });
		expect(parseSaveTmpName(pending)?.pageId, "precondition: a save's own name").toBe(`${noteId}.block10`);
		expect([...blockNumbersUsed(noteId, "Ten.md", [...live, pending], [])].sort((a, b) => a - b), "precondition: 1 to 10 are used").toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		const { host, saved } = fakeHost({ held: noteId, ink: [...live, pending] });
		const taken =
			path === "makeBlock"
				? (await makeBlock(host, "Ten.md", SIZE)).pageId
				: path === "makeDraft"
					? (await makeDraft(host, () => "Ten.md", SIZE)).pageId
					: `${noteId}.block${await freeBlockNumber(host, noteId, "Ten.md")}`;
		expect(taken, "10 is the cut-off save's").toBe(`${noteId}.block11`);
		expect(saved.has(`${noteId}.block10`), "nothing is written under 10").toBe(false);
	});
});

describe("the order and the page", () => {
	it("id, then numbers, then the page saved, then the picture", async () => {
		const { host, steps } = fakeHost({ held: "g-id" });
		await makeBlock(host, "G.md", SIZE);
		expect(steps).toEqual(["read", "ink names", "save g-id.block1", "picture g-id.block1"]);
	});

	it.each(["read", "claim", "names", "save", "picture"] as const)("a failure planted at %s stops every later step", async (step) => {
		const { host, steps } = fakeHost({ held: step === "claim" ? null : "h-id", fail: step });
		const made = makeBlock(host, `H-${step}.md`, SIZE);
		if (step === "picture") await expect(made).rejects.toBeInstanceOf(BlockPictureFailed);
		else await expect(made).rejects.toThrow(`planted ${step}`);
		const order = ["read", "claim", "ink names", "save", "picture"];
		const last = order.indexOf(step === "names" ? "ink names" : step);
		for (const later of order.slice(last + 1)) expect(steps.some((s) => s.startsWith(later))).toBe(false);
	});

	it("a picture the writer skipped makes nothing, and says why", async () => {
		const { host } = fakeHost({ held: "s-id", skip: "no note holds its note's page id" });
		await expect(makeBlock(host, "S.md", SIZE)).rejects.toThrow("its picture was not written: no note holds its note's page id");
	});

	it("waits until the note's id is found as this note's, then saves", async () => {
		const { host, steps } = fakeHost({ held: "w-id", ownerLag: 2 });
		await makeBlock(host, "W.md", SIZE);
		expect(steps).toEqual(["read", "sleep", "sleep", "ink names", "save w-id.block1", "picture w-id.block1"]);
	});

	it("an id never found as this note's makes nothing", async () => {
		const { host, steps } = fakeHost({ held: "x-id", ownerLag: 1_000_000 });
		await expect(makeBlock(host, "X.md", SIZE)).rejects.toThrow("not found as this note's");
		expect(steps.some((s) => s.startsWith("save"))).toBe(false);
	});

	it("a save that did not land stops before the picture", async () => {
		const { host, steps } = fakeHost({ held: "i-id" });
		host.savePage = async () => false;
		await expect(makeBlock(host, "I.md", SIZE)).rejects.toThrow("not saved");
		expect(steps.some((s) => s.startsWith("picture"))).toBe(false);
	});

	it("only the new block's page is saved", async () => {
		const { host, saved } = fakeHost({ held: "j-id" });
		await makeBlock(host, "J.md", SIZE);
		expect([...saved.keys()]).toEqual(["j-id.block1"]);
	});

	it("a width or line height that is not a number makes nothing", async () => {
		const { host, steps } = fakeHost({ held: "k-id" });
		await expect(makeBlock(host, "K.md", { width: Number.NaN, rowPx: 24 })).rejects.toThrow("could not be read");
		expect(steps).toEqual([]);
	});
});

describe("the new page", () => {
	const STRIP = ((1 + Math.sqrt(5)) / 2) * SIZE.rowPx;

	it("surface block, no strokes, the box the strip plus the text width by three rows, and it reads back the same", () => {
		const page = newBlockPage("l-id.block1", SIZE);
		expect(page.surface).toBe("block");
		expect(page.strokes).toEqual([]);
		expect(page.blockBox).toEqual({ width: STRIP + 640, height: 72, strip: STRIP });
		const back = parsePage(serializePage(page), "l-id.block1");
		expect(back.damaged).toBeFalsy();
		expect(back.data.surface).toBe("block");
		expect(back.data.blockBox!.width).toBeCloseTo(STRIP + 640, 2);
		expect(back.data.blockBox!.height).toBe(72);
		expect(back.data.blockBox!.strip).toBeCloseTo(STRIP, 2);
	});

	it("draws at the note's width as three rows with its outline frame, the strip left of the text", () => {
		const page = newBlockPage("m-id.block1", SIZE);
		const frame = blockFrame(page);
		expect(frame).not.toBeNull();
		expect(frame!.width, "the picture's frame holds the strip too").toBeCloseTo(STRIP + 640, 6);
		const layout = blockLayout(page.blockBox!, SIZE.width, SIZE.rowPx)!;
		expect(layout).toMatchObject({ rows: 3, cssHeight: 72 });
		expect(layout.left).toBeCloseTo(STRIP, 6);
		expect(layout.cssWidth).toBeCloseTo(STRIP + 640, 6);
	});
});

it("a transfer during the listings refuses the new page and picture", async () => {
	const { host, saved } = fakeHost({ held: "moving-id" });
	host.namesBesideNote = async () => {
		host.noteHolding = () => "other.md";
		return [];
	};
	await expect(makeBlock(host, "A.md", SIZE)).rejects.toThrow();
	expect(saved.size).toBe(0);
});
