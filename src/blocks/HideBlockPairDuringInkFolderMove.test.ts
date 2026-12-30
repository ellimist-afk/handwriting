import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage, type PageData } from "../model/PageData";
import { PageStore, recoverExactPage } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, BLOCK_1, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";
import { beginBlockRead, bindBlockPermission, changeBlockStrokes, finishBlockRead, liveBlockPage, setBlockSaves, type BlockRead } from "./BlockInkSession";

type Keep = (id: string, page: PageData, base: PageData) => Promise<boolean>;

const FROM = ".handwriting";
const TO = "handwriting";

function lifted(id = "lifted", x = 200): InkStroke {
	const width = 2;
	const points = [{ x, y: 30, pressure: 0.5, t: 0 }, { x: x + 60, y: 60, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

async function turns(): Promise<void> {
	for (let i = 0; i < 200; i++) await Promise.resolve();
}

function pairs(files: Map<string, string>, folder: string): Array<{ name: string; outgoing: PageData; incoming: string | undefined }> {
	const out: Array<{ name: string; outgoing: PageData; incoming: string | undefined }> = [];
	for (const [name, text] of files) {
		if (!name.startsWith(`${folder}/${BLOCK_1}.conflict-external-`) || !name.endsWith("-outgoing.json")) continue;
		const outgoing = recoverExactPage(parsePage(text, BLOCK_1).data);
		if (outgoing.strokes.some((s) => s.id === "lifted")) out.push({ name, outgoing, incoming: files.get(name.replace(/-outgoing\.json$/, "-incoming.json")) });
	}
	return out;
}

describe("a block stroke waiting on a read when the app is hidden as an ink folder move takes its hold", () => {
	let r: Rig;
	let keep: Keep;

	beforeEach(() => {
		setUpRig();
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		keep = (id, page, base) => r.plugin.store.keepWaitingBlock(id, page, base);
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		setBlockSaves(null);
		tearDownRig();
	});

	async function waitingInOwnFolder(state: "refused" | "out" = "refused"): Promise<{ page: PageData; listed: () => boolean; go: () => void; saved: () => string; answer: () => void }> {
		const { plugin, fake } = r;
		for (const [path, text] of [...fake.files]) {
			if (!path.startsWith(`${FROM}/`)) continue;
			fake.externalWrite(`Ink/${path.slice(FROM.length + 1)}`, text);
			fake.files.delete(path);
		}
		fake.dirs.delete(FROM);
		fake.dirs.add("Ink");
		plugin.store.useInkFolder("Ink");
		let go!: () => void;
		const gate = new Promise<void>((resolve) => (go = resolve));
		let seen = false;
		const list = ListingAdapter.prototype.list.bind(fake);
		Object.assign(fake, {
			list: async (path: string) => {
				const listing = await list(path);
				if (plugin.store.movingFolder) {
					seen = true;
					await gate;
				}
				return listing;
			},
			exists: ListingAdapter.prototype.exists.bind(fake),
		});
		let named = "Ink";
		const persistSettings = async (): Promise<void> => {
			named = plugin.settings.inkFolder;
		};
		Object.assign(plugin, { settingsReadFailed: false, inkFolderMoveInFlight: false, persistSettings });
		plugin.settings.inkFolder = "Ink";
		const page0 = (await plugin.store.load(BLOCK_1))!.data as PageData;
		const first = beginBlockRead(BLOCK_1, undefined, undefined, keep);
		finishBlockRead(BLOCK_1, first, page0);
		const read: BlockRead = beginBlockRead(BLOCK_1, undefined, undefined, keep);
		const page = changeBlockStrokes(BLOCK_1, (strokes) => [...strokes, lifted()], undefined, 24, 1000);
		expect(page, "precondition: the stroke went into the block").not.toBeNull();
		if (state === "refused") finishBlockRead(BLOCK_1, read, null);
		expect(plugin.store.hasAnyQueuedWrite(), "precondition: the edit is in no queue").toBe(false);
		return { page: page!, listed: () => seen, go: () => go(), saved: () => named, answer: () => void finishBlockRead(BLOCK_1, read, page0) };
	}

	async function moveUpToListing(listed: () => boolean): Promise<{ done: Promise<void> }> {
		const done = r.plugin.changeInkFolder("New") as Promise<void>;
		for (let i = 0; i < 50 && !listed(); i++) await vi.advanceTimersByTimeAsync(1);
		expect(listed(), "precondition: the move has listed Ink").toBe(true);
		return { done };
	}

	function quit(): { done: () => boolean } {
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
		expect(tasks.length, "precondition: the quit holds the window for the waiting stroke").toBeGreaterThan(0);
		let ended = false;
		void Promise.all(tasks.map((run) => run())).then(() => (ended = true));
		return { done: () => ended };
	}

	async function foundAtNextStart(folder: string, page: PageData): Promise<void> {
		const disk = new ListingAdapter();
		for (const dir of r.fake.dirs) disk.dirs.add(dir);
		for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
		const cold = new PageStore({ vault: { adapter: disk } } as never);
		cold.useInkFolder(folder);
		console.log("as the window goes", JSON.stringify({ setting: folder, Ink: pairs(disk.files, "Ink").map((p) => p.name), New: pairs(disk.files, "New").map((p) => p.name) }));
		const found = await findInkOffPage(disk, cold.inkFolders(), { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
		expect(found.ready, "precondition: the listing ran").toBe(true);
		const kept = pairs(disk.files, folder).filter((p) => found.rows.some((row) => row.path === p.name));
		expect(kept, "the next start finds the stroke in the folder the setting names").toHaveLength(1);
		expect(kept[0]!.outgoing).toEqual(page);
		expect(kept[0]!.incoming, "with its incoming copy beside it").toBeDefined();
	}

	it(`${FROM} to ${TO}: the move waits for the hide's pair, and the pair is in ${TO} as the move ends`, async () => {
		const { plugin, fake } = r;
		let listed = 0;
		const list = ListingAdapter.prototype.list.bind(fake);
		Object.assign(fake, {
			list: async (path: string) => {
				listed++;
				return list(path);
			},
			exists: ListingAdapter.prototype.exists.bind(fake),
		});
		Object.assign(plugin, { settingsReadFailed: false, inkFolderMoveInFlight: false, persistSettings: async () => {} });
		plugin.settings.inkFolder = FROM;
		expect(plugin.store.inkFolder(), "precondition: the ink is in the hidden folder").toBe(FROM);
		const page0 = (await plugin.store.load(BLOCK_1))!.data as PageData;
		const first = beginBlockRead(BLOCK_1, undefined, undefined, keep);
		finishBlockRead(BLOCK_1, first, page0);
		expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(["block-one"]);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		const page = changeBlockStrokes(BLOCK_1, (list) => [...list, lifted()], undefined, 24, 1000);
		expect(page, "precondition: the stroke went into the block").not.toBeNull();
		let land!: () => void;
		const landed = new Promise<void>((resolve) => (land = resolve));
		let out = false;
		const write = fake.write.bind(fake);
		fake.write = async (path: string, data: string) => {
			if (!out && path.startsWith(`${FROM}/${BLOCK_1}.conflict-external-`) && path.endsWith("-outgoing.json")) {
				out = true;
				await landed;
			}
			return write(path, data);
		};
		let hidden = false;
		const hold = plugin.store.holdWrites.bind(plugin.store);
		plugin.store.holdWrites = () => {
			if (!hidden) {
				hidden = true;
				plugin.flushOnHide();
			}
			hold();
		};
		const before = listed;
		const done = plugin.changeInkFolder(TO) as Promise<void>;
		for (let i = 0; i < 50 && !hidden; i++) await vi.advanceTimersByTimeAsync(1);
		expect(hidden, "precondition: the hide came inside the move").toBe(true);
		expect(out, "precondition: the hide's pair is on its way to the disk").toBe(true);
		await turns();
		const listedWhileOut = listed > before;
		land();
		await turns();
		await done;
		await turns();
		expect(plugin.store.inkFolder(), "precondition: the move ran to its end").toBe(TO);
		const kept = pairs(fake.files, TO);
		console.log("as the move ends", JSON.stringify({ [FROM]: pairs(fake.files, FROM).map((p) => p.name), [TO]: kept.map((p) => p.name) }));
		expect(kept, `the hide's pair is in ${TO} as the move ends`).toHaveLength(1);
		expect(kept[0]!.outgoing).toEqual(page);
		expect(kept[0]!.incoming, "with its incoming copy beside it").toBeDefined();
		const copy = new ListingAdapter();
		for (const dir of fake.dirs) copy.dirs.add(dir);
		for (const [path, text] of fake.files) copy.externalWrite(path, text);
		const found = await findInkOffPage(copy, [TO, FROM], { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
		expect(found.ready, "precondition: the listing ran").toBe(true);
		expect(found.rows.some((row) => row.path === kept[0]!.name), "Find Ink lists the kept pair in the new folder").toBe(true);
		expect(listedWhileOut, "the move did not list the old folder while the hide's pair was on its way").toBe(false);
	});

	it("Ink to New: a pair a hide wrote after the move listed Ink does not count as kept, and the next hide writes it in New", async () => {
		const { plugin, fake } = r;
		const { page, listed, go } = await waitingInOwnFolder();
		const done = plugin.changeInkFolder("New") as Promise<void>;
		for (let i = 0; i < 50 && !listed(); i++) await vi.advanceTimersByTimeAsync(1);
		expect(listed(), "precondition: the move has listed Ink").toBe(true);
		plugin.flushOnHide();
		await turns();
		expect(pairs(fake.files, "Ink"), "a freeze during the move leaves the stroke in the folder the setting still names").toHaveLength(1);
		go();
		await turns();
		await done;
		expect(plugin.store.inkFolder(), "precondition: the move ran to its end").toBe("New");
		plugin.flushOnHide();
		await pastEveryTimer();
		const kept = pairs(fake.files, "New");
		console.log("after the next hide", JSON.stringify({ Ink: pairs(fake.files, "Ink").map((p) => p.name), New: kept.map((p) => p.name) }));
		expect(kept, "the next hide keeps the stroke as one pair in New").toHaveLength(1);
		expect(kept[0]!.outgoing).toEqual(page);
		expect(kept[0]!.incoming, "with its incoming copy beside it").toBeDefined();
	});

	it("Ink to New: the app is hidden after the move listed Ink, then closed while it is hidden: once the move has ended, the next start finds the stroke", async () => {
		const { plugin, fake } = r;
		const { page, listed, go, saved } = await waitingInOwnFolder();
		const { done } = await moveUpToListing(listed);
		plugin.flushOnHide();
		await turns();
		expect(pairs(fake.files, "Ink"), "a close during the move leaves the stroke in the folder the setting still names").toHaveLength(1);
		go();
		await turns();
		await done;
		await pastEveryTimer();
		expect(saved(), "precondition: the setting names New").toBe("New");
		await foundAtNextStart(saved(), page);
	});

	it("Ink to New: two hides during one move, a newer stroke at the second: one wait, and the next start finds both strokes in one pair", async () => {
		const { plugin } = r;
		const { listed, go, saved } = await waitingInOwnFolder("out");
		const { done } = await moveUpToListing(listed);
		plugin.flushOnHide();
		await turns();
		const timers = vi.getTimerCount();
		const newer = changeBlockStrokes(BLOCK_1, (strokes) => [...strokes, lifted("newer", 300)], undefined, 24, 1000);
		expect(newer?.strokes.map((s) => s.id), "precondition: the newer stroke went into the block").toEqual(["block-one", "lifted", "newer"]);
		plugin.flushOnHide();
		await turns();
		expect(vi.getTimerCount(), "the second hide starts no wait of its own").toBe(timers);
		go();
		await turns();
		await done;
		await pastEveryTimer();
		expect(saved(), "precondition: the setting names New").toBe("New");
		await foundAtNextStart(saved(), newer!);
	});

	it("Ink to New: the hide's writes into Ink fail while the move runs: once the move has ended, the next start finds the stroke", async () => {
		const { plugin, fake } = r;
		const { page, listed, go, saved } = await waitingInOwnFolder();
		const write = fake.write.bind(fake);
		fake.write = async (path: string, data: string) => {
			if (path.startsWith("Ink/") && path.includes(".conflict-external-")) throw new Error("the disk refused the write");
			return write(path, data);
		};
		const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { done } = await moveUpToListing(listed);
		plugin.flushOnHide();
		await turns();
		expect(pairs(fake.files, "Ink"), "precondition: nothing of the stroke is on the disk").toHaveLength(0);
		expect(said, "the failed write is on the console").toHaveBeenCalled();
		go();
		await turns();
		await done;
		await pastEveryTimer();
		expect(saved(), "precondition: the setting names New").toBe("New");
		await foundAtNextStart(saved(), page);
	});

	it("Ink to New: the hide's sends fail just before the move takes the hold, and the pair written in their place lands in Ink after the move: the next start finds the stroke", async () => {
		const { plugin, fake } = r;
		const { page, listed, go, saved } = await waitingInOwnFolder();
		let land!: () => void;
		const landed = new Promise<void>((resolve) => (land = resolve));
		let sends = 0;
		const write = fake.write.bind(fake);
		fake.write = async (path: string, data: string) => {
			if (path.startsWith(`Ink/${BLOCK_1}.conflict-external-`)) {
				if (++sends <= 2) throw new Error("the disk refused the write");
				await landed;
			}
			return write(path, data);
		};
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let hidden = false;
		const flush = plugin.store.flush.bind(plugin.store);
		plugin.store.flush = async () => {
			await flush();
			if (hidden) return;
			hidden = true;
			expect(plugin.store.movingFolder, "precondition: the move does not hold the saves yet").toBe(false);
			plugin.flushOnHide();
			await turns();
		};
		const { done } = await moveUpToListing(listed);
		expect(sends, "precondition: both sends failed, and a pair in their place is on its way to Ink").toBeGreaterThan(2);
		go();
		await turns();
		await done;
		expect(saved(), "precondition: the move has ended and the setting names New").toBe("New");
		land();
		await pastEveryTimer();
		await foundAtNextStart(saved(), page);
	});

	it("Ink to New: the block's other work is held up from before the hide until after the move: the next start still finds the stroke", async () => {
		const { plugin } = r;
		const { page, listed, go, saved } = await waitingInOwnFolder();
		const { done } = await moveUpToListing(listed);
		void plugin.store.chain(BLOCK_1, () => new Promise<void>(() => undefined));
		plugin.flushOnHide();
		await turns();
		go();
		await turns();
		await done;
		await pastEveryTimer();
		expect(saved(), "precondition: the setting names New").toBe("New");
		await foundAtNextStart(saved(), page);
	});

	for (const when of ["while the move runs", "just after the move has ended"]) {
		it(`control, Ink to New: a hide during the move, and the block's read lands ${when}: the stroke is saved in New and gets no pair there`, async () => {
			const { plugin, fake } = r;
			const { listed, go, answer } = await waitingInOwnFolder("out");
			const { done } = await moveUpToListing(listed);
			plugin.flushOnHide();
			await turns();
			if (when === "while the move runs") answer();
			go();
			await turns();
			await done;
			if (when !== "while the move runs") answer();
			await pastEveryTimer();
			expect(parsePage(fake.files.get(`New/${BLOCK_1}.json`)!, BLOCK_1).data.strokes.map((s) => s.id), "the block's page in New holds the stroke").toEqual(["block-one", "lifted"]);
			expect(pairs(fake.files, "New"), "no pair in New").toHaveLength(0);
		});
	}

	it("control, no move: a hide starts no timer and writes one pair", async () => {
		const { plugin, fake } = r;
		const { page } = await waitingInOwnFolder();
		const timers = vi.getTimerCount();
		plugin.flushOnHide();
		await turns();
		expect(vi.getTimerCount(), "the hide starts no timer").toBe(timers);
		await pastEveryTimer();
		const kept = pairs(fake.files, "Ink");
		expect(kept, "one pair").toHaveLength(1);
		expect(kept[0]!.outgoing).toEqual(page);
	});

	it("Ink to New: the desktop app is closed after the move listed Ink: once the quit's work is done, the next start finds the stroke", async () => {
		const { plugin } = r;
		const { page, listed, go, saved } = await waitingInOwnFolder();
		const done = plugin.changeInkFolder("New") as Promise<void>;
		for (let i = 0; i < 50 && !listed(); i++) await vi.advanceTimersByTimeAsync(1);
		expect(listed(), "precondition: the move has listed Ink").toBe(true);
		const closing = quit();
		await turns();
		expect(pairs(r.fake.files, "Ink"), "a close cut short during the move leaves the stroke in the folder the setting still names").toHaveLength(1);
		go();
		for (let ms = 0; ms < 3500 && !closing.done(); ms += 50) await vi.advanceTimersByTimeAsync(50);
		expect(closing.done(), "precondition: the quit's work is done").toBe(true);
		await done;
		expect(saved(), "precondition: the setting names New").toBe("New");
		await foundAtNextStart(saved(), page);
	});

	it("Ink to New: the desktop app is closed as the move takes the hold, the pair's write out until the move has ended: the next start finds the stroke", async () => {
		const { plugin, fake } = r;
		const { page, listed, go, saved } = await waitingInOwnFolder();
		let land!: () => void;
		const landed = new Promise<void>((resolve) => (land = resolve));
		let out = false;
		const write = fake.write.bind(fake);
		fake.write = async (path: string, data: string) => {
			if (!out && path.startsWith(`Ink/${BLOCK_1}.conflict-external-`)) {
				out = true;
				await landed;
			}
			return write(path, data);
		};
		const closing: Array<{ done: () => boolean }> = [];
		const hold = plugin.store.holdWrites.bind(plugin.store);
		plugin.store.holdWrites = () => {
			if (closing.length === 0) closing.push(quit());
			hold();
		};
		const done = plugin.changeInkFolder("New") as Promise<void>;
		for (let i = 0; i < 50 && !listed(); i++) await vi.advanceTimersByTimeAsync(1);
		expect(listed(), "precondition: the move has listed Ink").toBe(true);
		await turns();
		expect(out, "precondition: the quit's pair is on its way to the disk").toBe(true);
		go();
		await turns();
		await done;
		expect(saved(), "precondition: the move has ended and the setting names New").toBe("New");
		land();
		for (let ms = 0; ms < 3500 && !closing[0]!.done(); ms += 50) await vi.advanceTimersByTimeAsync(50);
		expect(closing[0]!.done(), "precondition: the quit's work is done").toBe(true);
		await foundAtNextStart(saved(), page);
	});
});
