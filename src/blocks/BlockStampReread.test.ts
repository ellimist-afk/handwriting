import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { gate } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { A, BLOCK_1, SHARED, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";
import { BlockPages, blockEmbedsIn } from "./BlockEmbedExtension";
import { beginBlockContact, bindBlockPermission, changeBlockStrokes, endBlockContact, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { blockEmbedHost } from "./BlockSvgWiring";

const PATH = `.handwriting/${BLOCK_1}.json`;

function lifted(): InkStroke {
	const width = 2;
	const points = [{ x: 200, y: 30, pressure: 0.5, t: 0 }, { x: 260, y: 60, pressure: 0.5, t: 8 }];
	return { id: "lifted", color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

function peerPage(): PageData {
	const page = parsePage(serializePage(emptyPage(BLOCK_1)), BLOCK_1).data;
	page.surface = "block";
	page.blockBox = { width: 600, height: 120 };
	const width = 2;
	const one = [{ x: 40, y: 10, pressure: 0.5, t: 0 }, { x: 50, y: 20, pressure: 0.5, t: 8 }];
	const peer = [{ x: 400, y: 30, pressure: 0.5, t: 0 }, { x: 420, y: 40, pressure: 0.5, t: 8 }];
	page.strokes = [
		{ id: "block-one", color: "#000", width, tool: "pen", points: one, bbox: computeBBox(one, width * 2), createdAt: 1 } as InkStroke,
		{ id: "peer", color: "#000", width, tool: "pen", points: peer, bbox: computeBBox(peer, width * 2), createdAt: 3 } as InkStroke,
	];
	return page;
}

function drawAndLift(): void {
	beginBlockContact(BLOCK_1);
	const next = changeBlockStrokes(BLOCK_1, (list) => [...list, lifted()], undefined, 24, 1000, A);
	endBlockContact(BLOCK_1);
	expect(next, "precondition: the stroke went into the block").not.toBeNull();
	expect(liveBlockPage(BLOCK_1)?.strokes.some((s) => s.id === "lifted"), "precondition: the lifted stroke is drawn").toBe(true);
}

async function cold(r: Rig): Promise<{ strokes: string[] }> {
	const page = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
	return { strokes: page?.data.strokes.map((s) => s.id) ?? [] };
}

describe("A block stamp whose read came back empty is read again", () => {
	let r: Rig;
	let pages: BlockPages;
	let loads: ReturnType<typeof vi.spyOn>;
	let actual: (id: string) => Promise<PageData | null>;

	beforeEach(async () => {
		setUpRig();
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		Object.assign(r.plugin.app.vault, { on: () => ({}), offref: () => undefined });
		r.plugin.register = () => undefined;
		r.plugin.settings.pageOwners = { [SHARED]: A };
		r.plugin.notePageId = (p: string) => (p === A ? SHARED : null);
		const host = blockEmbedHost(r.plugin);
		actual = host.loadBlock.bind(host);
		loads = vi.spyOn(host, "loadBlock");
		pages = new BlockPages(host);
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
		expect(await pages.load(BLOCK_1, "stamp-1"), "precondition: the first read").toBe(true);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(["block-one"]);
	});

	afterEach(() => {
		setBlockSaves(null);
		tearDownRig();
	});

	async function readNewStampWithLift(fileAtRead: "missing" | "half" | "peer"): Promise<boolean> {
		if (fileAtRead === "missing") r.fake.files.delete(PATH);
		else if (fileAtRead === "half") r.fake.externalWrite(PATH, serializePage(peerPage()).slice(0, 40));
		else r.fake.externalWrite(PATH, serializePage(peerPage()));
		const entered = gate(), release = gate();
		loads.mockImplementationOnce(async (key: string) => {
			const result = await actual(key);
			entered.release();
			await release.promise;
			return result;
		});
		const done = pages.load(BLOCK_1, "stamp-2");
		await entered.promise;
		drawAndLift();
		release.release();
		return done;
	}

	function widgets(): number {
		return look().widgets;
	}

	function look(): { widgets: number; asked: Array<string | undefined> } {
		const doc = { sliceString: () => "![[Original.block1.svg]]", length: 24 } as never;
		const unloaded = new Map<string, { pageId: string; stamp: string | undefined }>();
		const widgets = blockEmbedsIn(doc, [{ from: 0, to: 24 }], A, (s) => s, () => ({ pageId: BLOCK_1, stamp: "stamp-2" }),
			pages.peek.bind(pages), [], new Set(), unloaded, undefined, pages.held.bind(pages)).length;
		return { widgets, asked: [...unloaded.values()].map((u) => u.stamp) };
	}

	async function fileLandsAndTimePasses(): Promise<{ again: boolean; widgets: number }> {
		r.fake.externalWrite(PATH, serializePage(peerPage()));
		await vi.advanceTimersByTimeAsync(60_000);
		const again = await pages.load(BLOCK_1, "stamp-2");
		await vi.advanceTimersByTimeAsync(5_000);
		return { again, widgets: widgets() };
	}

	async function hideThenEnded(): Promise<void> {
		r.plugin.flushOnHide();
		await vi.advanceTimersByTimeAsync(2_000);
	}

	async function quit(): Promise<void> {
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
		const all = Promise.all(tasks.map((run) => run()));
		await vi.advanceTimersByTimeAsync(3_500);
		await all;
	}

	for (const fileAtRead of ["missing", "half"] as const) {
		it(`(${fileAtRead} page file at the new stamp's read) the stamp is read again once the file lands, and a hide keeps the stroke in the block page`, async () => {
			expect(await readNewStampWithLift(fileAtRead), "precondition: the empty reply was taken for the stamp").toBe(true);
			expect(pages.peek(BLOCK_1, "stamp-2"), "precondition: the stamp shows as unreadable").toBeNull();
			expect(look(), "no editable block while the page is unreadable, and the field asks for the stamp again").toEqual({ widgets: 0, asked: ["stamp-2"] });
			const { again, widgets: drawn } = await fileLandsAndTimePasses();
			expect(again, "the stamp is read again once its file is readable").toBe(true);
			expect(drawn, "the block is editable again at the new stamp").toBe(1);
			await hideThenEnded();
			const where = await cold(r);
			expect(where.strokes, "the block page holds the other device's lines and the lifted stroke").toEqual(expect.arrayContaining(["block-one", "peer", "lifted"]));
		});

		it(`(${fileAtRead} page file at the new stamp's read) once the file lands, a quit finds the stroke in the block page`, async () => {
			expect(await readNewStampWithLift(fileAtRead)).toBe(true);
			const { again } = await fileLandsAndTimePasses();
			expect(again, "the stamp is read again once its file is readable").toBe(true);
			await quit();
			const where = await cold(r);
			expect(where.strokes, "the block page holds the other device's lines and the lifted stroke").toEqual(expect.arrayContaining(["block-one", "peer", "lifted"]));
		});
	}

	it("while the page is still unreadable, asking again changes nothing and the block stays read-only", async () => {
		expect(await readNewStampWithLift("missing")).toBe(true);
		expect(await pages.load(BLOCK_1, "stamp-2"), "a second empty read changes nothing the field draws").toBe(false);
		expect(pages.peek(BLOCK_1, "stamp-2")).toBeNull();
		expect(widgets(), "no editable block while the page is unreadable").toBe(0);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list, lifted()], undefined, 24, 1000, A), "no new ink over an unread page").toBeNull();
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "the stroke drawn during the read still waits").toEqual(["block-one", "lifted"]);
	});

	it("the new stamp's read finds the page file: the lift reaches the block page before the hide", async () => {
		expect(await readNewStampWithLift("peer")).toBe(true);
		await vi.advanceTimersByTimeAsync(60_000);
		await hideThenEnded();
		const where = await cold(r);
		expect(where.strokes, "the lifted stroke is in the block page").toContain("lifted");
	});

	it("a third picture after the file landed is read: the waiting lift reaches the block page", async () => {
		expect(await readNewStampWithLift("missing")).toBe(true);
		r.fake.externalWrite(PATH, serializePage(peerPage()));
		expect(await pages.load(BLOCK_1, "stamp-3"), "the new stamp is read").toBe(true);
		await vi.advanceTimersByTimeAsync(60_000);
		await hideThenEnded();
		const where = await cold(r);
		expect(where.strokes, "the lifted stroke is in the block page").toContain("lifted");
	});
});
