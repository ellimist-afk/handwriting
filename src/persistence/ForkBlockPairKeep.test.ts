import { stat } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import { splitStrokeByCircle } from "../ink/Eraser";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { PageStore, recoverExactPage } from "./PageStore";
import {
	applyForkDecision, describeFork, forkHostFor, listForks, refreshForks, resetForks,
	type ForkHost, type ForkHostSources, type ForkRecord,
} from "./ForkResolution";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { findInkOffPage } from "../recover/FindInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, BLOCK_1, BLOCK_2, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import {
	applyBlockInkOp, beginBlockRead, bindBlockPermission, blockEraseOp, changeBlockStrokes, finishBlockRead, liveBlockPage, movedStroke, setBlockSaves,
} from "../blocks/BlockInkSession";

declare module "node:fs" { export function stat(path: string, done: (err: unknown) => void): void; }

const F = ".handwriting";
const DEVICE = "this-device";

function lifted(id = "lifted", x = 200): InkStroke {
	const width = 2;
	const points = [{ x, y: 30, pressure: 0.5, t: 0 }, { x: x + 60, y: 60, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

function pluginHost(self: unknown, ink: InlineInkStore): ForkHost {
	const from = "const host: ForkHost = forkHostFor({";
	const to = "runDetached(\n\t\t\t\t\t(async () => {\n\t\t\t\t\t\tfor (const folder of this.store.inkFolders()) await refreshForks(host, folder);";
	const source = commandsSource.replace(/\r\n/g, "\n");
	const at = source.indexOf(from);
	const end = source.indexOf(to, at);
	expect(at, "the fork host is built in RegisterCommands.ts").toBeGreaterThan(0);
	const js = transformSync(`${source.slice(at, end)}\nreturn host;`, { loader: "ts" }).code;
	const build = (src: ForkHostSources): ForkHost => forkHostFor(src);
	return new Function("self", "forkHostFor", "inlineInk", "inkExternallyReloaded", "slidesDeckHolds", js.replace(/\bthis\b/g, "self"))(
		self, build, ink, () => {}, () => false,
	) as ForkHost;
}

function ids(text: string | undefined, id: string): string[] {
	if (text === undefined) return [];
	return recoverExactPage(parsePage(text, id).data).strokes.map((s) => s.id);
}

async function quitWithWaitingStroke(r: Rig, waiting: (list: InkStroke[]) => InkStroke[] = (list) => [...list, lifted()]): Promise<void> {
	const page = (await r.plugin.store.load(BLOCK_1))!.data as PageData;
	const first = beginBlockRead(BLOCK_1, undefined, undefined, (id, p, base) => r.plugin.store.keepWaitingBlock(id, p, base));
	finishBlockRead(BLOCK_1, first, page);
	expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(page.strokes.map((s) => s.id));
	const held = beginBlockRead(BLOCK_1, undefined, undefined, (id, p, base) => r.plugin.store.keepWaitingBlock(id, p, base));
	expect(changeBlockStrokes(BLOCK_1, waiting, undefined, 24, 1000), "precondition: lifted").not.toBeNull();
	finishBlockRead(BLOCK_1, held, null);
	await quitKeepsPair(r);
}

async function quitKeepsPair(r: Rig): Promise<void> {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	await Promise.all(tasks.map((run) => run()));
	expect(tasks.length, "precondition: the quit added a task").toBeGreaterThan(0);
	const pair = [...r.fake.files.keys()].filter((p) => p.includes(".conflict-external-"));
	expect(pair.length, "precondition: the quit wrote a pair").toBe(2);
}

async function reopen(r: Rig) {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	setBlockSaves(null);
	const store = new PageStore({ vault: { adapter: disk } } as never);
	store.useDeviceId(DEVICE);
	const self = Object.assign(Object.create(r.plugin) as object, {
		app: { ...r.plugin.app, vault: { ...r.plugin.app.vault, adapter: disk, getFileByPath: () => null } },
		store,
		installId: () => DEVICE,
		pdfStore: new PdfInkStore(),
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
	});
	const host = pluginHost(self, inlineInk as unknown as InlineInkStore);
	const open = await store.load(BLOCK_1);
	return { disk, store, host, openIds: open?.data.strokes.map((s) => s.id) ?? null };
}

async function recoverRows(disk: ListingAdapter, strokeId: string) {
	const copy = new ListingAdapter();
	copy.dirs.add(F);
	for (const [path, text] of disk.files) copy.externalWrite(path, text);
	const hits = await findInkOffPage(copy, [F], { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
	return hits.rows
		.filter((row) => row.pageId === BLOCK_1 && ids(copy.files.get(row.path), BLOCK_1).includes(strokeId))
		.map((row) => ({ path: row.path, kind: row.kind, canPutBack: row.canPutBack }));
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

async function editBlock(v: Awaited<ReturnType<typeof reopen>>, edit: (strokes: InkStroke[]) => InkStroke[]): Promise<void> {
	const open = (await v.store.load(BLOCK_1))!.data;
	await v.store.saveNow(BLOCK_1, { ...open, strokes: edit([...open.strokes]) });
	await pastEveryTimer();
}

function pairFiles(disk: ListingAdapter): { external: string[]; resolved: string[] } {
	const names = [...disk.files.keys()].filter((p) => p.includes(".block1."));
	return {
		external: names.filter((p) => p.includes(".conflict-external-")).sort(),
		resolved: names.filter((p) => p.includes(".conflict-resolved-")).sort(),
	};
}

describe("a block's pair kept at quit, through Fix ink de-sync", () => {
	let r: Rig;

	beforeEach(() => {
		setUpRig();
		resetForks();
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		r.plugin.store.useDeviceId(DEVICE);
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
		const write = r.fake.write.bind(r.fake);
		vi.spyOn(r.fake, "write").mockImplementation(async (path: string, data: string) => {
			await new Promise<void>((resolve) => stat(".", () => resolve()));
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

	it("c1: a stroke drawn on the block after the reopen stays on it when this device's ink is kept", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		await editBlock(v, (list) => [...list, lifted("drawn-after-reopen", 400)]);
		const forks = await listBlockForks(v.host, v.store);
		expect(forks.length, "precondition: Fix ink de-sync lists the block's pair").toBe(1);
		const rec = forks[0]!;
		const account = await describeFork(v.host, rec);
		const outcome = await applyForkDecision(v.host, rec, "keep-mine", account);
		await pastEveryTimer();
		const blockIds = await blockIdsOnDisk(v.disk);
		const relisted = (await listBlockForks(v.host, v.store)).length;
		console.log("CELL c1", JSON.stringify({ outcome, blockIds, relisted, files: pairFiles(v.disk) }));
		expect.soft(outcome.wrote, "Keep this device's ink wrote the block page").toBe(true);
		expect.soft(relisted, "the decided pair is not listed again").toBe(0);
		expect(blockIds, "the block holds the base, the kept stroke and the stroke drawn after the reopen").toEqual(
			["block-one", "drawn-after-reopen", "lifted"]);
	});

	it("c2: Take the other writes nothing and leaves the pair listed; Keep this device's ink then puts the stroke back", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		const before = pairFiles(v.disk);
		const forks = await listBlockForks(v.host, v.store);
		const rec = forks[0]!;
		const taken = await applyForkDecision(v.host, rec, "take-theirs", await describeFork(v.host, rec));
		await pastEveryTimer();
		const afterTake = await blockIdsOnDisk(v.disk);
		const files = pairFiles(v.disk);
		const again = await listBlockForks(v.host, v.store);
		const second = again[0];
		const kept = second ? await applyForkDecision(v.host, second, "keep-mine", await describeFork(v.host, second)) : null;
		await pastEveryTimer();
		const afterKeep = await blockIdsOnDisk(v.disk);
		console.log("CELL c2", JSON.stringify({ taken, afterTake, files, relisted: again.length, kept, afterKeep }));
		expect.soft(taken.wrote, "Take the other wrote nothing").toBe(false);
		expect.soft(afterTake, "the block page is as it was").toEqual(["block-one"]);
		expect.soft(taken.stillListed, "the pair stays listed").toBe(true);
		expect.soft(files, "the pair's files are left as they were").toEqual(before);
		expect.soft(again.length, "Fix ink de-sync lists the pair again").toBe(1);
		expect(afterKeep, "Keep this device's ink then puts the stroke on the block").toEqual(["block-one", "lifted"]);
	});

	it("c3 (record): Keep both on a block pair", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		const forks = await listBlockForks(v.host, v.store);
		const rec = forks[0]!;
		const both = await applyForkDecision(v.host, rec, "keep-both", await describeFork(v.host, rec));
		await pastEveryTimer();
		const afterBoth = await blockIdsOnDisk(v.disk);
		const files = pairFiles(v.disk);
		const rows = await recoverRows(v.disk, "lifted");
		const again = await listBlockForks(v.host, v.store);
		const second = again[0];
		const kept = second ? await applyForkDecision(v.host, second, "keep-mine", await describeFork(v.host, second)) : null;
		await pastEveryTimer();
		const afterKeep = await blockIdsOnDisk(v.disk);
		console.log("CELL c3", JSON.stringify({ both, afterBoth, files, rowsForLifted: rows, relisted: again.length, kept, afterKeep }));
		expect.soft(both.wrote, "Keep both wrote nothing").toBe(false);
		expect.soft(afterBoth, "the block page is as it was").toEqual(["block-one"]);
		expect.soft(again.length, "Fix ink de-sync lists the pair again").toBe(1);
		expect(afterKeep, "a later Keep this device's ink puts the stroke on the block").toEqual(["block-one", "lifted"]);
	});

	it("g1: the plain keep puts the stroke on the block and touches nothing else", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		await inlineInk.ensureLoaded(A);
		const noteBefore = inlineInk.strokes(A).map((s) => s.id);
		const others = [`${F}/${SHARED}.json`, `${F}/${BLOCK_2}.json`, "Original.block1.svg", "Original.block2.svg"];
		const before = new Map(others.map((p) => [p, v.disk.files.get(p)]));
		const forks = await listBlockForks(v.host, v.store);
		const rec = forks[0]!;
		const account = await describeFork(v.host, rec);
		const outcome = await applyForkDecision(v.host, rec, "keep-mine", account);
		await pastEveryTimer();
		const blockIds = await blockIdsOnDisk(v.disk);
		const changed = others.filter((p) => v.disk.files.get(p) !== before.get(p));
		const relisted = (await listBlockForks(v.host, v.store)).length;
		console.log("CELL g1", JSON.stringify({ outcome, blockIds, changed, relisted, files: pairFiles(v.disk) }));
		expect.soft(v.openIds, "the reopened block lacks the stroke").toEqual(["block-one"]);
		expect.soft(forks.length, "Fix ink de-sync lists the block's pair").toBe(1);
		expect.soft(account.needsDecision, "the pair is put to the user").toBe(true);
		expect.soft(outcome.wrote, "Keep this device's ink wrote the block page").toBe(true);
		expect.soft(blockIds, "the block page holds the stroke").toEqual(["block-one", "lifted"]);
		expect.soft(changed, "no other page or picture changed").toEqual([]);
		expect.soft(inlineInk.strokes(A).map((s) => s.id), "the open note's ink is untouched").toEqual(noteBefore);
		expect.soft(relisted, "the decided pair is not listed again").toBe(0);
		expect.soft(pairFiles(v.disk).external, "both legs are renamed").toEqual([]);
		expect(pairFiles(v.disk).resolved.length, "both legs are kept under the resolved name").toBe(2);
	});

	it("g2a: a stroke drawn and erased after the reopen stays erased after the keep", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		await editBlock(v, (list) => [...list, lifted("short-lived", 400)]);
		await editBlock(v, (list) => list.filter((s) => s.id !== "short-lived"));
		const rec = (await listBlockForks(v.host, v.store))[0]!;
		const outcome = await applyForkDecision(v.host, rec, "keep-mine", await describeFork(v.host, rec));
		await pastEveryTimer();
		const blockIds = await blockIdsOnDisk(v.disk);
		console.log("CELL g2a", JSON.stringify({ outcome, blockIds }));
		expect(blockIds, "the erased stroke stays erased, the kept stroke comes back").toEqual(["block-one", "lifted"]);
	});

	it("g2b: a stroke both sides held, erased after the reopen, stays erased; the kept stroke still comes back", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		await editBlock(v, (list) => [...list.filter((s) => s.id !== "block-one"), lifted("drawn-after-reopen", 400)]);
		const rec = (await listBlockForks(v.host, v.store))[0]!;
		const outcome = await applyForkDecision(v.host, rec, "keep-mine", await describeFork(v.host, rec));
		await pastEveryTimer();
		const blockIds = await blockIdsOnDisk(v.disk);
		console.log("CELL g2b", JSON.stringify({ outcome, blockIds }));
		expect(blockIds, "block-one stays erased; the stroke only the outgoing side held comes back").toEqual(["drawn-after-reopen", "lifted"]);
	});

	it("c4: a kept stroke's field this build does not know stays with it after the keep and after a later save", async () => {
		await quitWithWaitingStroke(r);
		const v = await reopen(r);
		const leg = [...v.disk.files.keys()].find((p) => p.includes(".block1.conflict-external-") && p.endsWith("-outgoing.json"))!;
		const raw = JSON.parse(v.disk.files.get(leg)!) as Record<string, unknown> & { strokes: Array<Record<string, unknown>> };
		const exact = raw["handwriting:exactOutgoing"] as { unknownByObject?: Record<string, Record<string, unknown>> };
		expect(exact, "precondition: the outgoing side has its exact capture").toBeTruthy();
		exact.unknownByObject = { ...exact.unknownByObject, lifted: { laterField: "kept" } };
		for (const s of raw.strokes) if (s.id === "lifted") s.laterField = "kept";
		v.disk.externalWrite(leg, JSON.stringify(raw));
		const fieldOf = (): unknown => {
			const page = JSON.parse(v.disk.files.get(`${F}/${BLOCK_1}.json`)!) as { strokes: Array<Record<string, unknown>> };
			return page.strokes.find((s) => s.id === "lifted")?.laterField;
		};
		const rec = (await listBlockForks(v.host, v.store))[0]!;
		const outcome = await applyForkDecision(v.host, rec, "keep-mine", await describeFork(v.host, rec));
		await pastEveryTimer();
		const afterKeep = fieldOf();
		await editBlock(v, (list) => [...list, lifted("after-keep", 400)]);
		const afterSave = fieldOf();
		console.log("CELL c4", JSON.stringify({ outcome, afterKeep, afterSave, blockIds: await blockIdsOnDisk(v.disk) }));
		expect.soft(outcome.wrote, "Keep this device's ink wrote the block page").toBe(true);
		expect.soft(afterKeep, "the field is on the kept stroke after the keep").toBe("kept");
		expect(afterSave, "the field is on the kept stroke after a later save").toBe("kept");
	});

	it("c5 (record): a stroke moved while the block's read was out: the keep leaves it where the block has it, and the moved form is only in the retired pair", async () => {
		await quitWithWaitingStroke(r, (list) => [...list.map((s) => (s.id === "block-one" ? movedStroke(s, 40, 10) : s)), lifted()]);
		const v = await reopen(r);
		const firstX = (path: string | undefined): number | null => {
			const text = path === undefined ? undefined : v.disk.files.get(path);
			if (text === undefined) return null;
			return recoverExactPage(parsePage(text, BLOCK_1).data).strokes.find((s) => s.id === "block-one")?.points[0]?.x ?? null;
		};
		const page = `${F}/${BLOCK_1}.json`;
		const legs = pairFiles(v.disk).external;
		const before = { page: firstX(page), outgoing: firstX(legs.find((p) => p.endsWith("-outgoing.json"))), incoming: firstX(legs.find((p) => p.endsWith("-incoming.json"))) };
		const rec = (await listBlockForks(v.host, v.store))[0]!;
		const outcome = await applyForkDecision(v.host, rec, "keep-mine", await describeFork(v.host, rec));
		await pastEveryTimer();
		const blockIds = await blockIdsOnDisk(v.disk);
		const files = pairFiles(v.disk);
		const relisted = (await listBlockForks(v.host, v.store)).length;
		const movedIn = [...v.disk.files.keys()].filter((p) => p.includes(".block1.") && firstX(p) === before.outgoing).sort();
		const after = { page: firstX(page) };
		console.log("CELL c5", JSON.stringify({ before, outcome, blockIds, after, relisted, files, movedIn }));
		expect.soft(before.outgoing, "precondition: the outgoing side holds the stroke moved").toBe((before.incoming ?? NaN) + 40);
		expect.soft(before.page, "precondition: the block page holds it unmoved").toBe(before.incoming);
		expect.soft(outcome, "the keep is applied and the pair retired").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
		expect.soft(relisted, "the pair is not listed again").toBe(0);
		expect.soft(blockIds, "the kept stroke comes back, no stroke twice").toEqual(["block-one", "lifted"]);
		expect.soft(after.page, "the block page keeps the stroke where the block had it").toBe(before.page);
		expect.soft(files.external, "both legs are renamed").toEqual([]);
		expect(movedIn, "the moved form is only in the retired outgoing side").toEqual(files.resolved.filter((p) => p.endsWith("-outgoing.json")));
	});

	describe("a partial erase kept at quit: the pieces stay and the whole line goes", () => {
		function cut(s: InkStroke): InkStroke[] {
			const first = s.points[0]!;
			const last = s.points[s.points.length - 1]!;
			const mid = { ...first, x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 };
			const piece = (id: string, points: typeof s.points): InkStroke =>
				({ ...s, id, points: points.map((p) => ({ ...p })), bbox: computeBBox(points, s.width * 2) }) as InkStroke;
			return [piece(`${s.id}-a`, [first, mid]), piece(`${s.id}-b`, [mid, last])];
		}
		const cutBlockOne = (list: InkStroke[]): InkStroke[] => list.flatMap((s) => (s.id === "block-one" ? cut(s) : [s]));

		function doubled(blockIds: string[] | null): boolean {
			const list = blockIds ?? [];
			return list.includes("block-one") && list.some((id) => id.startsWith("block-one-"));
		}

		function resolvedIds(v: Awaited<ReturnType<typeof reopen>>, end: string): string[] {
			const path = pairFiles(v.disk).resolved.find((p) => p.endsWith(end));
			return ids(path === undefined ? undefined : v.disk.files.get(path), BLOCK_1);
		}

		async function keepMine(v: Awaited<ReturnType<typeof reopen>>) {
			const forks = await listBlockForks(v.host, v.store);
			expect(forks.length, "precondition: Fix ink de-sync lists the block's pair").toBe(1);
			const rec = forks[0]!;
			const outcome = await applyForkDecision(v.host, rec, "keep-mine", await describeFork(v.host, rec));
			await pastEveryTimer();
			return { outcome, blockIds: await blockIdsOnDisk(v.disk), relisted: (await listBlockForks(v.host, v.store)).length };
		}

		it("k1: Keep this device's ink after a partial erase kept at quit holds the two pieces, not the whole line under them", async () => {
			await quitWithWaitingStroke(r, cutBlockOne);
			const v = await reopen(r);
			const { outcome, blockIds, relisted } = await keepMine(v);
			const wholeKept = resolvedIds(v, "-incoming.json");
			console.log("CELL k1", JSON.stringify({ openIds: v.openIds, outcome, blockIds, relisted, wholeKept }));
			expect.soft(v.openIds, "precondition: the reopened block shows the line whole").toEqual(["block-one"]);
			expect.soft(outcome, "the keep is applied and the pair retired").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
			expect.soft(relisted, "the pair is not listed again").toBe(0);
			expect.soft(wholeKept, "the whole line is still in the retired incoming side").toContain("block-one");
			expect.soft(doubled(blockIds), "the block holds a line and its own pieces over it").toBe(false);
			expect(blockIds, "the block holds the pieces only").toEqual(["block-one-a", "block-one-b"]);
		});

		it("k2: a highlighter line cut by the eraser while the read was out comes back as its pieces only", async () => {
			const path = `${F}/${BLOCK_1}.json`;
			const saved = parsePage(r.fake.files.get(path)!, BLOCK_1).data;
			const points = [40, 90, 140, 190, 240].map((x, i) => ({ x, y: 30, pressure: 0.5, t: i * 8 }));
			saved.strokes = saved.strokes.map((s) =>
				({ ...s, tool: "highlighter", color: "#f5d90a", width: 12, points, bbox: computeBBox(points, 12) }) as InkStroke);
			r.fake.externalWrite(path, serializePage(saved));
			let n = 0;
			const erase = (list: InkStroke[]): InkStroke[] =>
				list.flatMap((s) => (s.id === "block-one" ? splitStrokeByCircle(s, 140, 30, 4, () => `block-one-${++n}`) : [s]));
			await quitWithWaitingStroke(r, erase);
			const v = await reopen(r);
			const { outcome, blockIds } = await keepMine(v);
			const after = (await new PageStore({ vault: { adapter: v.disk } } as never).load(BLOCK_1))?.data.strokes ?? [];
			console.log("CELL k2", JSON.stringify({ n, outcome, blockIds, tools: after.map((s) => s.tool) }));
			expect.soft(n, "precondition: the eraser left two pieces").toBe(2);
			expect.soft(outcome, "the keep is applied").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
			expect.soft(doubled(blockIds), "the block holds the highlighter line and its own pieces over it").toBe(false);
			expect.soft(after.map((s) => s.tool), "both pieces are highlighter ink").toEqual(["highlighter", "highlighter"]);
			expect(blockIds, "the block holds the pieces only").toEqual(["block-one-1", "block-one-2"]);
		});

		it("k3: a stroke drawn after the reopen stays on the block with the pieces", async () => {
			await quitWithWaitingStroke(r, cutBlockOne);
			const v = await reopen(r);
			await editBlock(v, (list) => [...list, lifted("drawn-after-reopen", 400)]);
			const { outcome, blockIds } = await keepMine(v);
			console.log("CELL k3", JSON.stringify({ outcome, blockIds }));
			expect.soft(doubled(blockIds), "the block holds a line and its own pieces over it").toBe(false);
			expect(blockIds, "the stroke drawn after the reopen and the pieces").toEqual(["drawn-after-reopen", "block-one-a", "block-one-b"]);
		});

		it("k4: a line moved after the reopen stays where it was moved; its pieces are only in the retired outgoing side", async () => {
			await quitWithWaitingStroke(r, cutBlockOne);
			const v = await reopen(r);
			await editBlock(v, (list) => list.map((s) => (s.id === "block-one" ? movedStroke(s, 40, 10) : s)));
			const movedX = (await v.store.load(BLOCK_1))!.data.strokes[0]!.points[0]!.x;
			const { outcome, blockIds } = await keepMine(v);
			const x = (await new PageStore({ vault: { adapter: v.disk } } as never).load(BLOCK_1))?.data.strokes[0]?.points[0]?.x;
			const piecesKept = resolvedIds(v, "-outgoing.json");
			console.log("CELL k4", JSON.stringify({ outcome, blockIds, movedX, x, piecesKept }));
			expect.soft(outcome, "the keep is applied and the pair retired").toMatchObject({ kind: "applied", stillListed: false });
			expect.soft(doubled(blockIds), "the block holds a line and its own pieces over it").toBe(false);
			expect.soft(x, "the line stays where it was moved").toBe(movedX);
			expect.soft(piecesKept, "the pieces are in the retired outgoing side").toEqual(["block-one-a", "block-one-b"]);
			expect(blockIds, "the moved line only").toEqual(["block-one"]);
		});

		it("k5 (control): a new stroke kept at quit, then Keep this device's ink, as before", async () => {
			await quitWithWaitingStroke(r);
			const v = await reopen(r);
			const { outcome, blockIds } = await keepMine(v);
			console.log("CELL k5", JSON.stringify({ outcome, blockIds }));
			expect(blockIds).toEqual(["block-one", "lifted"]);
		});

		describe("each line is decided on its own, and new strokes always come", () => {
			let n = 0;
			const split = (s: InkStroke, x = 160, y = 30): InkStroke[] => splitStrokeByCircle(s, x, y, 7, () => `fragment-${++n}`);
			const drawn = (id: string, createdAt: number, at: (i: number) => { x: number; y: number }): InkStroke => {
				const points = [0, 1, 2, 3, 4].map((i) => ({ ...at(i), pressure: 0.25 + i / 10, t: i * 9 }));
				return { ...lifted(id), points, bbox: computeBBox(points, 4), createdAt };
			};
			const across = (id: string, y: number, createdAt: number): InkStroke => drawn(id, createdAt, (i) => ({ x: 40 + i * 60, y }));
			const down = (id: string, x: number, createdAt: number): InkStroke => drawn(id, createdAt, (i) => ({ x, y: 5 + i * 15 }));
			const rows = (text: string | undefined): unknown[] => (text === undefined ? [] : (JSON.parse(text) as { strokes: unknown[] }).strokes);
			const yOf = async (v: Awaited<ReturnType<typeof reopen>>, id: string): Promise<number | undefined> =>
				(await new PageStore({ vault: { adapter: v.disk } } as never).load(BLOCK_1))?.data.strokes.find((s) => s.id === id)?.points[0]?.y;

			function longLine(...others: InkStroke[]): void {
				n = 0;
				const path = `${F}/${BLOCK_1}.json`;
				const saved = parsePage(r.fake.files.get(path)!, BLOCK_1).data;
				const points = [40, 100, 160, 220, 280].map((x, i) => ({ x, y: 30, pressure: 0.25 + i / 10, t: i * 9 }));
				saved.strokes = [{ ...saved.strokes[0]!, color: "#315482", points, bbox: computeBBox(points, 4) } as InkStroke, ...others];
				r.fake.externalWrite(path, serializePage(saved));
			}

			it("k6: a failed read of the incoming side during the keep decides nothing; the next keep holds the pieces only", async () => {
				longLine();
				await quitWithWaitingStroke(r, (list) => list.flatMap((s) => (s.id === "block-one" ? split(s) : [s])));
				const v = await reopen(r);
				const rec = (await listBlockForks(v.host, v.store))[0]!;
				const account = await describeFork(v.host, rec);
				const before = new Map(v.disk.files);
				const disk = v.disk as unknown as { read(path: string): Promise<string | null> };
				const read = disk.read.bind(v.disk);
				let faults = 0;
				disk.read = async (path: string) => {
					if (path === rec.incomingPath && !faults) {
						faults++;
						throw new Error("one failed read");
					}
					return read(path);
				};
				const outcome = await applyForkDecision(v.host, rec, "keep-mine", account);
				await pastEveryTimer();
				const after = new Map(v.disk.files);
				const listed = (await listBlockForks(v.host, v.store)).length;
				const again = listed === 1 ? await keepMine(v) : { blockIds: await blockIdsOnDisk(v.disk) };
				console.log("CELL k6", JSON.stringify({ faults, outcome, listed, again }));
				expect.soft(faults, "precondition: the incoming side's read failed once").toBe(1);
				expect.soft(outcome, "the keep decides nothing").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
				expect.soft(after, "no file is written or renamed").toEqual(before);
				expect.soft(listed, "the pair is still listed").toBe(1);
				expect(again.blockIds, "the next keep holds the pieces only").toEqual(["fragment-1", "fragment-2"]);
			});

			it("k7: a move of another line after the reopen leaves this line's cut standing", async () => {
				longLine(lifted("other-line", 400));
				await quitWithWaitingStroke(r, (list) => split(list[0]!));
				const v = await reopen(r);
				await editBlock(v, (list) => [list[0]!, movedStroke(list[1]!, 0, 35)]);
				const movedY = (await v.store.load(BLOCK_1))!.data.strokes[1]!.points[0]!.y;
				const { outcome, blockIds } = await keepMine(v);
				const y = await yOf(v, "other-line");
				console.log("CELL k7", JSON.stringify({ outcome, blockIds, movedY, y }));
				expect.soft(outcome, "the keep is applied").toMatchObject({ kind: "applied", stillListed: false });
				expect.soft(y, "the other line stays where it was moved").toBe(movedY);
				expect(blockIds, "the moved other line and this line's pieces").toEqual(["other-line", "fragment-1", "fragment-2"]);
			});

			it("k8: a stroke drawn beside a cut while waiting comes even though the cut line moved after the reopen", async () => {
				longLine();
				await quitWithWaitingStroke(r, (list) => [...split(list[0]!), lifted("fresh", 330)]);
				const v = await reopen(r);
				await editBlock(v, (list) => [movedStroke(list[0]!, 0, 40), lifted("later", 450)]);
				const { outcome, blockIds } = await keepMine(v);
				const piecesKept = resolvedIds(v, "-outgoing.json");
				console.log("CELL k8", JSON.stringify({ outcome, blockIds, piecesKept }));
				expect.soft(doubled(blockIds), "the block holds a line and its own pieces over it").toBe(false);
				expect.soft(piecesKept, "the pieces are in the retired outgoing side").toEqual(["fragment-1", "fragment-2", "fresh"]);
				expect(blockIds, "the moved line, the stroke drawn after the reopen and the new stroke").toEqual(["block-one", "later", "fresh"]);
			});

			it("k9: a stroke drawn beside a whole erase while waiting comes even though the line moved after the reopen", async () => {
				longLine();
				await quitWithWaitingStroke(r, () => [lifted("fresh", 330)]);
				const v = await reopen(r);
				await editBlock(v, (list) => [movedStroke(list[0]!, 0, 40), lifted("later", 450)]);
				const { outcome, blockIds } = await keepMine(v);
				console.log("CELL k9", JSON.stringify({ outcome, blockIds }));
				expect(blockIds, "the moved line, the stroke drawn after the reopen and the new stroke").toEqual(["block-one", "later", "fresh"]);
			});

			it("k10: a whole erase with a new stroke while waiting keeps the line, byte for byte as before, and adds the stroke", async () => {
				longLine();
				await quitWithWaitingStroke(r, () => [lifted("fresh", 330)]);
				const v = await reopen(r);
				const live = rows(v.disk.files.get(`${F}/${BLOCK_1}.json`));
				const leg = pairFiles(v.disk).external.find((p) => p.endsWith("-outgoing.json"));
				const fresh = rows(leg === undefined ? undefined : v.disk.files.get(leg)).find((s) => (s as { id: string }).id === "fresh");
				const { outcome, blockIds } = await keepMine(v);
				const written = rows(v.disk.files.get(`${F}/${BLOCK_1}.json`));
				console.log("CELL k10", JSON.stringify({ outcome, blockIds }));
				expect.soft(blockIds, "the line and the new stroke").toEqual(["block-one", "fresh"]);
				expect(JSON.stringify(written), "the block's strokes are the live line and the new stroke, byte for byte").toBe(JSON.stringify([...live, fresh]));
			});

			it("k11: a cut and a new stroke kept at quit, the cut line moved after the reopen: the new stroke reaches the block", async () => {
				await quitWithWaitingStroke(r, (list) => [...cutBlockOne(list), lifted()]);
				const v = await reopen(r);
				await editBlock(v, (list) => list.map((s) => (s.id === "block-one" ? movedStroke(s, 40, 10) : s)));
				const { outcome, blockIds } = await keepMine(v);
				console.log("CELL k11", JSON.stringify({ outcome, blockIds }));
				expect(blockIds, "the moved line and the new stroke").toEqual(["block-one", "lifted"]);
			});

			it("k12: a whole erase and a new stroke kept at quit: the line stays and the new stroke comes", async () => {
				await quitWithWaitingStroke(r, (list) => [...list.filter((s) => s.id !== "block-one"), lifted()]);
				const v = await reopen(r);
				const { outcome, blockIds } = await keepMine(v);
				console.log("CELL k12", JSON.stringify({ outcome, blockIds }));
				expect(blockIds).toEqual(["block-one", "lifted"]);
			});

			it("k14: pieces moved, resized and recoloured while waiting still take their line's place", async () => {
				longLine();
				await quitWithWaitingStroke(r, (list) => {
					const [a, b] = split(list[0]!) as [InkStroke, InkStroke];
					const points = b.points.map((p) => ({ ...p, x: 300 + p.x * 1.5, y: 60 + p.y * 1.5 }));
					return [movedStroke(a, 12, 50), { ...b, color: "#aa2211", width: b.width * 1.5, points, bbox: computeBBox(points, b.width * 3) }];
				});
				const v = await reopen(r);
				const { outcome, blockIds } = await keepMine(v);
				console.log("CELL k14", JSON.stringify({ outcome, blockIds }));
				expect(blockIds, "the pieces only, where they were left").toEqual(["fragment-1", "fragment-2"]);
			});

			it("k15: of two lines lifted together, the cut one goes and the one erased whole stays", async () => {
				longLine({ ...lifted("block-two", 400), createdAt: 1 });
				await quitWithWaitingStroke(r, (list) => split(list[0]!));
				const v = await reopen(r);
				const { outcome, blockIds } = await keepMine(v);
				console.log("CELL k15", JSON.stringify({ outcome, blockIds }));
				expect(blockIds, "the line erased whole and the pieces of the other").toEqual(["block-two", "fragment-1", "fragment-2"]);
			});

			it("k13: a cut kept at quit with the incoming side's bytes damaged decides nothing", async () => {
				await quitWithWaitingStroke(r, cutBlockOne);
				const v = await reopen(r);
				const leg = pairFiles(v.disk).external.find((p) => p.endsWith("-incoming.json"))!;
				v.disk.externalWrite(leg, "{ not json");
				const rec = (await listBlockForks(v.host, v.store))[0]!;
				const before = new Map(v.disk.files);
				const outcome = await applyForkDecision(v.host, rec, "keep-mine", await describeFork(v.host, rec));
				await pastEveryTimer();
				const after = new Map(v.disk.files);
				const listed = (await listBlockForks(v.host, v.store)).length;
				const blockIds = await blockIdsOnDisk(v.disk);
				console.log("CELL k13", JSON.stringify({ outcome, listed, blockIds }));
				expect.soft(doubled(blockIds), "the block holds a line and its own pieces over it").toBe(false);
				expect.soft(outcome, "the keep decides nothing").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
				expect.soft(after, "no file is written or renamed").toEqual(before);
				expect(listed, "the pair is still listed").toBe(1);
			});

			it("k16: a line the block cut itself since keeps the block's cut; a line it erased whole beside it still comes back as its pieces", async () => {
				longLine(across("two", 90, 77));
				await quitWithWaitingStroke(r, (list) => [...split(list[0]!), ...split(list[1]!, 160, 90)]);
				const v = await reopen(r);
				let m = 0;
				await editBlock(v, (list) => splitStrokeByCircle(list[0]!, 100, 30, 7, () => `block-${++m}`));
				const { outcome, blockIds } = await keepMine(v);
				const piecesKept = resolvedIds(v, "-outgoing.json");
				console.log("CELL k16", JSON.stringify({ outcome, blockIds, piecesKept }));
				expect.soft(piecesKept, "all four pieces are in the retired outgoing side").toEqual(["fragment-1", "fragment-2", "fragment-3", "fragment-4"]);
				expect(blockIds, "the block's own cut of one line, and the kept pieces of the other").toEqual(["block-1", "block-2", "fragment-3", "fragment-4"]);
			});

			it("k17: lines that cross the cut line, or lie close along it, are lines of their own", async () => {
				longLine(down("crossing", 220, 3), across("close", 31, 5));
				await quitWithWaitingStroke(r, (list) => [...split(list[0]!), down("fresh", 100, 7)]);
				const v = await reopen(r);
				const { outcome, blockIds } = await keepMine(v);
				console.log("CELL k17", JSON.stringify({ outcome, blockIds }));
				expect(blockIds, "both lines erased whole, the pieces and the new crossing stroke").toEqual(["crossing", "close", "fragment-1", "fragment-2", "fresh"]);
			});

			describe("a saved cut undone while the block was waiting", () => {
				let m = 0;
				beforeEach(() => { m = 0; });

				async function cutSavedThenQuit(
					waiting: (step: InkOp, before: InkStroke[]) => void, x = 160, then = (list: InkStroke[]): InkStroke[] => list,
				): Promise<string[]> {
					const keep = (id: string, p: PageData, base: PageData) => r.plugin.store.keepWaitingBlock(id, p, base);
					const page = (await r.plugin.store.load(BLOCK_1))!.data as PageData;
					finishBlockRead(BLOCK_1, beginBlockRead(BLOCK_1, undefined, undefined, keep), page);
					const before = liveBlockPage(BLOCK_1)!.strokes;
					const after = then(before.flatMap((s) => (s.id === "block-one" ? split(s, x) : [s])));
					const step = blockEraseOp(BLOCK_1, before, after)!;
					expect(changeBlockStrokes(BLOCK_1, () => after, undefined, 24, 1000), "precondition: cut").not.toBeNull();
					await pastEveryTimer();
					await r.plugin.store.flush();
					expect(ids(r.fake.files.get(`${F}/${BLOCK_1}.json`), BLOCK_1), "precondition: the cut is saved").toEqual(after.map((s) => s.id));
					expect(after.slice(0, 2).map((s) => s.id), "precondition: two pieces").toEqual(["fragment-1", "fragment-2"]);
					const held = beginBlockRead(BLOCK_1, undefined, undefined, keep);
					waiting(step, before);
					const shown = liveBlockPage(BLOCK_1)!.strokes.map((s) => s.id);
					finishBlockRead(BLOCK_1, held, null);
					await quitKeepsPair(r);
					return shown;
				}

				const undo = (step: InkOp): void => { expect(applyBlockInkOp(invertInkOp(step)), "precondition: Undo ran").toBe(true); };
				const change = (to: (list: InkStroke[]) => InkStroke[]): void => {
					expect(changeBlockStrokes(BLOCK_1, to, undefined, 24, 1000), "precondition: changed while waiting").not.toBeNull();
				};
				const cutAgain = (): void => change((list) => list.flatMap((s) => splitStrokeByCircle(s, 220, 30, 7, () => `again-${++m}`)));
				const strokesOn = async (v: Awaited<ReturnType<typeof reopen>>): Promise<InkStroke[]> =>
					(await new PageStore({ vault: { adapter: v.disk } } as never).load(BLOCK_1))?.data.strokes ?? [];

				it("u1: the whole line comes back without the pieces under it", async () => {
					longLine();
					const shown = await cutSavedThenQuit(undo);
					const v = await reopen(r);
					const { outcome, blockIds, relisted } = await keepMine(v);
					const piecesKept = resolvedIds(v, "-incoming.json");
					console.log("CELL u1", JSON.stringify({ shown, openIds: v.openIds, outcome, blockIds, relisted, piecesKept }));
					expect.soft(shown, "precondition: Undo put the whole line back").toEqual(["block-one"]);
					expect.soft(v.openIds, "precondition: the reopened block shows the pieces").toEqual(["fragment-1", "fragment-2"]);
					expect.soft(outcome, "the keep is applied and the pair retired").toMatchObject({ kind: "applied", wrote: true, stillListed: false });
					expect.soft(relisted, "the pair is not listed again").toBe(0);
					expect.soft(piecesKept, "the pieces are in the retired incoming side").toEqual(["fragment-1", "fragment-2"]);
					expect(blockIds, "the whole line only").toEqual(["block-one"]);
				});

				it("u2: the line cut again in another place holds the new pieces only", async () => {
					longLine();
					const shown = await cutSavedThenQuit((step) => { undo(step); cutAgain(); });
					const v = await reopen(r);
					const { outcome, blockIds } = await keepMine(v);
					console.log("CELL u2", JSON.stringify({ shown, outcome, blockIds }));
					expect.soft(shown, "precondition: the line is cut elsewhere").toEqual(["again-1", "again-2"]);
					expect(blockIds, "the new cut only").toEqual(["again-1", "again-2"]);
				});

				it("u2b: two pieces over each other, neither holding the other, are of one line", async () => {
					longLine();
					const shown = await cutSavedThenQuit((step) => { undo(step); cutAgain(); change((list) => list.slice(0, 1)); }, 130);
					const v = await reopen(r);
					const { outcome, blockIds } = await keepMine(v);
					console.log("CELL u2b", JSON.stringify({ shown, outcome, blockIds }));
					expect.soft(shown, "precondition: the left piece of the new cut").toEqual(["again-1"]);
					expect(blockIds, "that piece only").toEqual(["again-1"]);
				});

				it("u3: a new stroke drawn after the undo comes with the whole line", async () => {
					longLine();
					const shown = await cutSavedThenQuit((step) => { undo(step); change((list) => [...list, lifted("fresh", 330)]); });
					const v = await reopen(r);
					const { outcome, blockIds } = await keepMine(v);
					console.log("CELL u3", JSON.stringify({ shown, outcome, blockIds }));
					expect(blockIds, "the whole line and the new stroke").toEqual(["block-one", "fresh"]);
				});

				it("u4 (control): a piece cut again gives way to its smaller pieces, and the other piece stays", async () => {
					longLine();
					const shown = await cutSavedThenQuit(cutAgain);
					const v = await reopen(r);
					const { outcome, blockIds } = await keepMine(v);
					console.log("CELL u4", JSON.stringify({ shown, outcome, blockIds }));
					expect(blockIds, "the uncut piece and the smaller pieces").toEqual(["fragment-1", "again-1", "again-2"]);
				});

				it.each<[string, (s: InkStroke) => InkStroke[]]>([
					["moved", (s) => [movedStroke(s, 0, 40)]],
					["recoloured", (s) => [{ ...s, color: "#aa2211" }]],
					["cut", (s) => splitStrokeByCircle(s, 90, 30, 7, () => `block-${++m}`)],
					["erased", () => []],
				])("u5: with a piece %s on the block since, the block stays as it is and the whole line is held back", async (name, edit) => {
					longLine();
					await cutSavedThenQuit(undo);
					const v = await reopen(r);
					await editBlock(v, (list) => list.flatMap((s) => (s.id === "fragment-1" ? edit(s) : [s])));
					const onBlock = await strokesOn(v);
					const { outcome, blockIds } = await keepMine(v);
					const lineKept = resolvedIds(v, "-outgoing.json");
					console.log("CELL u5", name, JSON.stringify({ onBlock: onBlock.map((s) => s.id), outcome, blockIds, lineKept }));
					expect.soft(outcome, "the keep is applied and the pair retired").toMatchObject({ kind: "applied", stillListed: false });
					expect.soft(onBlock.map((s) => s.id), "precondition: the other piece is on the block").toContain("fragment-2");
					expect.soft(lineKept, "the whole line is in the retired outgoing side").toEqual(["block-one"]);
					expect(await strokesOn(v), "the block's strokes are as they were").toEqual(onBlock);
				});

				it.each<[string, string, () => void, string[]]>([
					["the line cut again, its left piece moved since", "fragment-1", cutAgain, ["fragment-1", "fragment-2"]],
					["the line cut again, its right piece moved since", "fragment-2", cutAgain, ["fragment-1", "fragment-2"]],
					["a new stroke beside the line, a piece moved since", "fragment-1", () => change((list) => [...list, lifted("fresh", 330)]), ["fragment-1", "fragment-2", "fresh"]],
				])("u6: %s: every piece stays, and only new ink comes", async (name, moved, waiting, expected) => {
					longLine();
					await cutSavedThenQuit((step) => { undo(step); waiting(); });
					const v = await reopen(r);
					await editBlock(v, (list) => list.map((s) => (s.id === moved ? movedStroke(s, 0, 40) : s)));
					const { outcome, blockIds } = await keepMine(v);
					const y = await yOf(v, moved);
					console.log("CELL u6", name, JSON.stringify({ outcome, blockIds, y }));
					expect.soft(y, "the piece stays where it was moved").toBe(70);
					expect(blockIds).toEqual(expected);
				});

				it("u7: a piece moved before the save goes too when the whole line comes back", async () => {
					longLine();
					const shown = await cutSavedThenQuit((_step, before) => change(() => before), 160,
						(list) => list.map((s) => (s.id === "fragment-1" ? movedStroke(s, 0, 50) : s)));
					const v = await reopen(r);
					const { outcome, blockIds } = await keepMine(v);
					console.log("CELL u7", JSON.stringify({ shown, outcome, blockIds }));
					expect.soft(shown, "precondition: the whole line is back").toEqual(["block-one"]);
					expect(blockIds, "the whole line only").toEqual(["block-one"]);
				});

				it("u8: lines that cross the line, or lie close along it, stay when the undone cut goes", async () => {
					longLine(down("crossing", 220, 3), across("close", 31, 5));
					const shown = await cutSavedThenQuit((step) => {
						undo(step);
						change((list) => [...list.filter((s) => s.id === "block-one"), down("fresh", 100, 7)]);
					});
					const v = await reopen(r);
					const { outcome, blockIds } = await keepMine(v);
					console.log("CELL u8", JSON.stringify({ shown, outcome, blockIds }));
					expect.soft(shown, "precondition: the whole line and the new crossing stroke").toEqual(["block-one", "fresh"]);
					expect(blockIds, "both lines erased whole, the whole line and the new crossing stroke").toEqual(["crossing", "close", "block-one", "fresh"]);
				});
			});
		});
	});
});

const NOTE_ID = "504fdb34-aed8-42a0-8df8-66f7db7a02de";
const PDF_ID = "pdf-0a1b2c3d";

function sidecar(pageId: string, strokeIds: string[]): string {
	return JSON.stringify({
		schemaVersion: 1,
		pageId,
		surface: pageId === PDF_ID ? "pdf" : "inline",
		textBoxes: [],
		images: [],
		strokes: strokeIds.map((id, i) => ({
			id, tool: "pen", color: "#5f6673", width: 2.86, createdAt: 1788853814257 + i,
			pts: [10 + i, 20 + i, 0.5, 0, 11 + i, 21 + i, 0.5, 1],
		})),
	});
}

function memoryHost(seed: Record<string, string>): ForkHost & { files: Map<string, string> } {
	const files = new Map(Object.entries(seed));
	return {
		files,
		read: async (p) => files.get(p) ?? null,
		stat: async (p) => (files.has(p) ? { mtime: 1000 + files.get(p)!.length } : null),
		saveNow: async (id, data) => { files.set(`${F}/${id}.json`, serializePage(data)); },
		rename: async (from, to) => { files.set(to, files.get(from)!); files.delete(from); },
	};
}

describe.each([["note", NOTE_ID], ["PDF", PDF_ID]])("a %s pair decides as before", (_kind, pageId) => {
	const out = `${F}/${pageId}.conflict-external-t-outgoing.json`;
	const inc = `${F}/${pageId}.conflict-external-t-incoming.json`;
	const live = `${F}/${pageId}.json`;
	const record = (): ForkRecord => ({ pageId, path: pageId, outgoingPath: out, incomingPath: inc, at: 1 });

	beforeEach(() => resetForks());

	it("g3: Keep this device's ink writes the outgoing side whole, as before", async () => {
		const host = memoryHost({
			[out]: sidecar(pageId, ["base", "mine-only"]),
			[inc]: sidecar(pageId, ["base"]),
			[live]: sidecar(pageId, ["base", "drawn-since"]),
		});
		const outcome = await applyForkDecision(host, record(), "keep-mine");
		expect.soft(outcome, "applied, written, not listed").toEqual({ kind: "applied", wrote: true, stillListed: false });
		expect.soft(ids(host.files.get(live), pageId), "the live page is the outgoing side").toEqual(["base", "mine-only"]);
		expect([...host.files.keys()].filter((p) => p.includes(".conflict-resolved-")).length, "both legs renamed").toBe(2);
	});

	it("g3: Take the other that writes nothing retires the pair, as before", async () => {
		const host = memoryHost({
			[out]: sidecar(pageId, ["base", "mine-only"]),
			[inc]: sidecar(pageId, ["base"]),
			[live]: sidecar(pageId, ["base"]),
		});
		const outcome = await applyForkDecision(host, record(), "take-theirs");
		expect.soft(outcome, "applied, nothing written, not listed").toEqual({ kind: "applied", wrote: false, stillListed: false });
		expect.soft(ids(host.files.get(live), pageId), "the live page is as it was").toEqual(["base"]);
		expect([...host.files.keys()].filter((p) => p.includes(".conflict-resolved-")).length, "both legs renamed").toBe(2);
	});
});
