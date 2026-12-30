import { stat } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "./FakeAdapter";
import { ADOPTED_BY_KEY, PageStore } from "./PageStore";
import {
	applyForkDecision, describeFork, FORK_COPY_PLACEHOLDER, forkHostFor, forkLabels, listForks, refreshForks, resetForks, scanForForks,
	type ForkHost, type ForkHostSources, type ForkRecord,
} from "./ForkResolution";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, BLOCK_1, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import { beginBlockRead, bindBlockPermission, changeBlockStrokes, finishBlockRead, liveBlockPage, setBlockSaves } from "../blocks/BlockInkSession";

declare module "node:fs" { export function stat(path: string, done: (err: unknown) => void): void; }

const F = ".handwriting";
const DEVICE_A = "device-a";
const DEVICE_B = "device-b";

function lifted(id = "lifted", x = 200): InkStroke {
	const width = 2;
	const points = [{ x, y: 30, pressure: 0.5, t: 0 }, { x: x + 60, y: 60, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

const tick = (): Promise<void> => new Promise<void>((resolve) => stat(".", () => resolve()));

function pluginHost(self: unknown, ink: InlineInkStore): ForkHost {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "runDetached(\n\t\t\t\t\t(async () => {\n\t\t\t\t\t\tfor (const folder of this.store.inkFolders()) await refreshForks(host, folder);";
	const source = commandsSource.replace(/\r\n/g, "\n");
	const at = source.indexOf(from);
	const end = source.indexOf(to, at);
	expect(at, "the fork host is built in RegisterCommands.ts").toBeGreaterThan(0);
	expect(end, "the fork host's sources end where the folder scan starts").toBeGreaterThan(at);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	const build = (src: ForkHostSources): ForkHost => forkHostFor(src);
	return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		self, build, ink, () => {}, () => false,
	) as ForkHost;
}

function pairFiles(r: Rig): string[] {
	return [...r.fake.files.keys()].filter((p) => p.includes(".conflict-external-"));
}

async function editWhileReadIsOut(r: Rig, waiting: (list: InkStroke[]) => InkStroke[]): Promise<void> {
	const keep = (id: string, p: PageData, base: PageData) => r.plugin.store.keepWaitingBlock(id, p, base);
	const page = (await r.plugin.store.load(BLOCK_1))!.data as PageData;
	const first = beginBlockRead(BLOCK_1, undefined, undefined, keep);
	finishBlockRead(BLOCK_1, first, page);
	expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(["block-one"]);
	const held = beginBlockRead(BLOCK_1, undefined, undefined, keep);
	expect(changeBlockStrokes(BLOCK_1, waiting, undefined, 24, 1000), "precondition: the edit is made").not.toBeNull();
	finishBlockRead(BLOCK_1, held, null);
}

async function quitWithWaitingEdit(r: Rig, waiting: (list: InkStroke[]) => InkStroke[]): Promise<void> {
	await editWhileReadIsOut(r, waiting);
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	await Promise.all(tasks.map((run) => run()));
	expect(pairFiles(r).length, "precondition: the quit wrote a pair").toBe(2);
}

async function hideWithWaitingEdit(r: Rig, waiting: (list: InkStroke[]) => InkStroke[]): Promise<void> {
	await editWhileReadIsOut(r, waiting);
	r.plugin.flushOnHide();
	for (let i = 0; i < 400 && pairFiles(r).length < 2; i++) await tick();
	for (let i = 0; i < 40; i++) await tick();
	await pastEveryTimer();
	expect(pairFiles(r).length, "precondition: the hide wrote a pair").toBe(2);
}

async function openOn(r: Rig, device: string, blockSince: (strokes: InkStroke[]) => InkStroke[]) {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	for (const [path, text] of r.fake.files) {
		if (path.endsWith(`/${BLOCK_1}.json`)) {
			const page = parsePage(text, BLOCK_1).data;
			disk.externalWrite(path, serializePage({ ...page, strokes: blockSince(page.strokes) }));
		} else disk.externalWrite(path, text);
	}
	setBlockSaves(null);
	const store = new PageStore({ vault: { adapter: disk } } as never);
	store.useDeviceId(device);
	const self = Object.assign(Object.create(r.plugin) as object, {
		app: { ...r.plugin.app, vault: { ...r.plugin.app.vault, adapter: disk, getFileByPath: () => null } },
		store,
		installId: () => device,
		pdfStore: new PdfInkStore(),
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
	});
	const host = pluginHost(self, inlineInk as unknown as InlineInkStore);
	const open = await store.load(BLOCK_1);
	return { disk, store, host, openIds: open?.data.strokes.map((s) => s.id) ?? null };
}

async function listBlockForks(host: ForkHost, store: PageStore): Promise<ForkRecord[]> {
	resetForks();
	for (const folder of store.inkFolders()) await refreshForks(host, folder);
	return listForks().filter((rec) => rec.pageId === BLOCK_1);
}

async function blockIdsOnDisk(disk: ListingAdapter): Promise<string[] | null> {
	const after = await new PageStore({ vault: { adapter: disk } } as never).load(BLOCK_1);
	return after?.data.strokes.map((s) => s.id) ?? null;
}

async function keepThisDevicesInk(r: Rig, device: string) {
	const v = await openOn(r, device, erasedAgain);
	expect(v.openIds, `precondition: on ${device} the block opens with block-one erased`).not.toContain("block-one");
	const forks = await listBlockForks(v.host, v.store);
	expect(forks.length, `precondition: Fix ink de-sync lists the block's pair on ${device}`).toBe(1);
	const rec = forks[0]!;
	const account = await describeFork(v.host, rec);
	const outcome = await applyForkDecision(v.host, rec, "keep-mine", account);
	await pastEveryTimer();
	const blockIds = await blockIdsOnDisk(v.disk);
	console.log(`CELL ${device}`, JSON.stringify({ openIds: v.openIds, outgoing: rec.outgoingPath, incoming: rec.incomingPath, needsDecision: account.needsDecision, outcome: outcome.kind, blockIds }));
	return { rec, account, outcome, blockIds };
}

const eraseAndDraw = (list: InkStroke[]) => [...list.filter((s) => s.id !== "block-one"), lifted()];
const erasedAgain = (strokes: InkStroke[]) => strokes.filter((s) => s.id !== "block-one");

describe("a block's pair read on another device that syncs the same ink folder", () => {
	let r: Rig;

	beforeEach(() => {
		setUpRig();
		resetForks();
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		r.plugin.store.useDeviceId(DEVICE_A);
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
		const write = r.fake.write.bind(r.fake);
		vi.spyOn(r.fake, "write").mockImplementation(async (path: string, data: string) => {
			await tick();
			return write(path, data);
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
	});

	afterEach(() => {
		setBlockSaves(null);
		resetForks();
		tearDownRig();
	});

	for (const [kind, keepPair] of [["quit", quitWithWaitingEdit], ["hide", hideWithWaitingEdit]] as const) {
		it(`control (${kind} pair): on the writing device, Keep this device's ink gives the block the edit`, async () => {
			await keepPair(r, eraseAndDraw);
			const a = await keepThisDevicesInk(r, DEVICE_A);
			expect(a.rec.outgoingPath, "the outgoing leg is the edit").toMatch(/-outgoing\.json$/);
			expect(a.account.needsDecision).toBe(true);
			expect(a.blockIds).toEqual(["lifted"]);
		});

		it(`(${kind} pair) on another device, Keep this device's ink gives the block the writing device would get`, async () => {
			await keepPair(r, eraseAndDraw);
			const b = await keepThisDevicesInk(r, DEVICE_B);
			expect(b.account.needsDecision, "precondition: B is asked").toBe(true);
			expect(b.rec.outgoingPath, "the edit is read as the outgoing leg on B too").toMatch(/-outgoing\.json$/);
			expect(b.rec.incomingPath, "the base is read as the incoming leg on B too").toMatch(/-incoming\.json$/);
			expect(b.blockIds, "a stroke the edit erased does not come back").not.toContain("block-one");
			expect(b.blockIds, "the block is as on the writing device").toEqual(["lifted"]);
			const words = forkLabels(b.rec);
			expect([words.mine, words.theirs, words.keepMine], "the screen's words are as on the writing device").toEqual([
				FORK_COPY_PLACEHOLDER.mine, FORK_COPY_PLACEHOLDER.theirs, FORK_COPY_PLACEHOLDER.keepMine,
			]);
		});
	}
});

describe("which pairs another install wrote are read the other way round", () => {
	const NOTE = "6f1c2a90-5d3e-4b7a-9c21-0e8f4d6b3a17";
	const PDF = "pdf-0123456789abcdef";
	const BLOCK = `${NOTE}.block1`;

	function page(id: string, strokeId: string, writer?: string): string {
		const text = JSON.stringify({ schemaVersion: 1, pageId: id, surface: "inline", textBoxes: [], images: [],
			strokes: [{ id: strokeId, tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1700000000000,
				pts: [10, 20, 0.5, 0, 11, 21, 0.5, 1] }],
		});
		return writer === undefined ? text : JSON.stringify({ ...JSON.parse(text), [ADOPTED_BY_KEY]: writer });
	}

	async function scanned(id: string, writer: string | undefined, deviceId: string | null): Promise<ForkRecord> {
		const disk = new FakeAdapter();
		disk.externalWrite(`${F}/${id}.conflict-external-t1-outgoing.json`, page(id, "outgoing-leg", writer));
		disk.externalWrite(`${F}/${id}.conflict-external-t1-incoming.json`, page(id, "incoming-leg"));
		disk.externalWrite(`${F}/${id}.json`, page(id, "live"));
		const host: ForkHost = {
			...(deviceId === null ? {} : { deviceId }),
			read: async (p) => (disk.files.has(p) ? disk.read(p) : null),
			stat: (p) => disk.stat(p),
			list: async () => [...disk.files.keys()].map((p) => p.slice(p.lastIndexOf("/") + 1)),
			saveNow: async () => {},
			restore: async () => { throw new Error("not in this cell"); },
			rename: (a, b) => disk.rename(a, b),
		};
		const found = await scanForForks(host, F);
		expect(found.length, "precondition: one pair listed").toBe(1);
		return found[0]!;
	}

	const legs = (rec: ForkRecord) => [rec.outgoingPath.replace(/^.*-(outgoing|incoming)\.json$/, "$1"), rec.incomingPath.replace(/^.*-(outgoing|incoming)\.json$/, "$1")];

	for (const [name, id] of [["note", NOTE], ["PDF", PDF]] as const) {
		it(`control: a ${name} pair another install wrote is read the other way round, as in 1.5.5`, async () => {
			const rec = await scanned(id, DEVICE_A, DEVICE_B);
			expect(legs(rec)).toEqual(["incoming", "outgoing"]);
			expect(rec.writerUnknown).toBeUndefined();
		});

		it(`control: a ${name} pair this install wrote is read as it lies`, async () => {
			expect(legs(await scanned(id, DEVICE_A, DEVICE_A))).toEqual(["outgoing", "incoming"]);
		});
	}

	it("a block's pair another install wrote is read as it lies", async () => {
		const rec = await scanned(BLOCK, DEVICE_A, DEVICE_B);
		expect(legs(rec)).toEqual(["outgoing", "incoming"]);
		expect(rec.writerUnknown, "its sides are named by device as before").toBeUndefined();
	});

	it("control: a block's pair this install wrote is read as it lies", async () => {
		const rec = await scanned(BLOCK, DEVICE_A, DEVICE_A);
		expect(legs(rec)).toEqual(["outgoing", "incoming"]);
		expect(rec.writerUnknown).toBeUndefined();
	});

	it("control: a block's pair with no writer recorded, or read with no device id, is one this device cannot place, as before", async () => {
		expect((await scanned(BLOCK, undefined, DEVICE_B)).writerUnknown).toBe(true);
		expect((await scanned(BLOCK, DEVICE_A, null)).writerUnknown).toBe(true);
		expect(legs(await scanned(BLOCK, DEVICE_A, null))).toEqual(["outgoing", "incoming"]);
	});
});
