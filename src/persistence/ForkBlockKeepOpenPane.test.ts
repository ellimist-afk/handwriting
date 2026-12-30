import { stat } from "node:fs";
import { transformSync } from "esbuild";
import { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commandsSource from "../commands/RegisterCommands.ts?raw";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkStore } from "../inline/InlineInkStore";
import { parsePage, type PageData } from "../model/PageData";
import { PageStore, recoverExactPage } from "./PageStore";
import {
	applyForkDecision, describeFork, forkHostFor, listForks, refreshForks, resetForks,
	type ForkHost, type ForkHostSources, type ForkRecord,
} from "./ForkResolution";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { ListingAdapter } from "../../test/recover/findHarness";
import { findInkOffPage } from "../recover/FindInk";
import { A, BLOCK_1, SHARED, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import {
	beginBlockContact, beginBlockRead, bindBlockPermission, changeBlockStrokes, endBlockContact, finishBlockRead,
	liveBlockPage, setBlockSaves, drawBlockChanges,
} from "../blocks/BlockInkSession";
import { BlockPages } from "../blocks/BlockEmbedExtension";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "../blocks/BlockSvgWiring";
import { BlockSvgWriter } from "../blocks/BlockSvgWriter";

declare module "node:fs" { export function stat(path: string, done: (err: unknown) => void): void; }

const F = ".handwriting";
const DEVICE = "this-device";
const PIC = "Original.block1.svg";
const PAGE = `${F}/${BLOCK_1}.json`;
function cell(name: string, value: unknown): void {
	console.log(`CELL ${name} ${JSON.stringify(value)}`);
}

function lifted(id = "lifted", x = 200): InkStroke {
	const width = 2;
	const points = [{ x, y: 30, pressure: 0.5, t: 0 }, { x: x + 60, y: 60, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

const fsTurn = () => new Promise<void>((resolve) => stat(".", () => resolve()));

async function settle(rounds = 40): Promise<void> {
	for (let i = 0; i < rounds; i++) {
		await fsTurn();
		await vi.advanceTimersByTimeAsync(500);
	}
}

async function until<T>(p: Promise<T>): Promise<T> {
	let done = false;
	let value: T | undefined;
	let error: unknown;
	p.then((v) => { done = true; value = v; }, (e: unknown) => { done = true; error = e; });
	for (let i = 0; i < 2000 && !done; i++) {
		await fsTurn();
		await vi.advanceTimersByTimeAsync(20);
	}
	if (!done) throw new Error("never settled");
	if (error) throw error;
	return value as T;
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

function dupes(list: readonly string[] | null | undefined): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const s of list ?? []) {
		if (seen.has(s)) out.push(s);
		seen.add(s);
	}
	return out;
}

async function quitWithWaitingStroke(r: Rig, waiting: InkStroke = lifted()): Promise<void> {
	const page = (await r.plugin.store.load(BLOCK_1))!.data as PageData;
	const first = beginBlockRead(BLOCK_1, undefined, undefined, (id, p, base) => r.plugin.store.keepWaitingBlock(id, p, base));
	finishBlockRead(BLOCK_1, first, page);
	expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(["block-one"]);
	const held = beginBlockRead(BLOCK_1, undefined, undefined, (id, p, base) => r.plugin.store.keepWaitingBlock(id, p, base));
	expect(changeBlockStrokes(BLOCK_1, (list) => [...list, waiting], undefined, 24, 1000), "precondition: lifted").not.toBeNull();
	finishBlockRead(BLOCK_1, held, null);
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	await Promise.all(tasks.map((run) => run()));
	expect(tasks.length, "precondition: the quit added a task").toBeGreaterThan(0);
	const pair = [...r.fake.files.keys()].filter((p) => p.includes(".conflict-external-"));
	expect(pair.length, "precondition: the quit wrote a pair").toBe(2);
}

interface Pane {
	name: string;
	reader: { destroyed: boolean };
	drawn: string[][];
	loads: Array<Promise<boolean>>;
	stops: Array<() => void>;
}

async function reopen(r: Rig, unload: Array<() => void>) {
	const disk = new ListingAdapter();
	disk.dirs.add(F);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	setBlockSaves(null);
	await settle(4);
	const write = disk.write.bind(disk);
	vi.spyOn(disk, "write").mockImplementation(async (path: string, data: string) => {
		await fsTurn();
		return write(path, data);
	});
	const note = r.texts.get(A)!;
	const files = new Map<string, TFile>();
	const fileAt = (p: string): TFile | null => {
		if (p !== A && !(p.endsWith(".svg") && disk.files.has(p))) return null;
		let f = files.get(p);
		if (!f) {
			const name = p.split("/").pop()!;
			f = Object.assign(new TFile(), { path: p, name, basename: name.replace(/\.[^.]+$/, ""), extension: name.split(".").pop() });
			files.set(p, f);
		}
		return f;
	};
	type Listener = (file: { path: string }, oldPath?: string) => void;
	const listeners = new Map<string, Set<Listener>>();
	const emit = (name: string, file: { path: string }) => {
		for (const run of [...(listeners.get(name) ?? [])]) run(file);
	};
	const pictureWrites: string[] = [];
	const cache = {
		frontmatter: { "handwriting-page-id": SHARED },
		sections: [{ type: "yaml" }, { type: "paragraph" }],
		embeds: [{ link: "Original.block1.svg" }, { link: "Original.block2.svg" }],
	};
	const vault = {
		adapter: disk,
		getAbstractFileByPath: fileAt,
		getFileByPath: fileAt,
		getMarkdownFiles: () => [fileAt(A)!],
		cachedRead: async (f: { path: string }) => (f.path === A ? note : ""),
		read: async (f: { path: string }) => (f.path === A ? note : ""),
		process: async (_f: { path: string }, fn: (data: string) => string) => fn(note),
		on: (name: string, run: Listener) => {
			let set = listeners.get(name);
			if (!set) listeners.set(name, (set = new Set()));
			set.add(run);
			return { name, run };
		},
		offref: (ref: { name: string; run: Listener }) => void listeners.get(ref.name)?.delete(ref.run),
		create: async (p: string, text: string) => {
			disk.externalWrite(p, text);
			pictureWrites.push(`create ${p}`);
			emit("create", fileAt(p)!);
			return fileAt(p);
		},
		modify: async (f: { path: string }, text: string) => {
			disk.externalWrite(f.path, text);
			pictureWrites.push(`modify ${f.path}`);
			emit("modify", f);
		},
		getResourcePath: (f: { path: string }) => `app://local/${f.path}?${Date.now()}`,
	};
	const metadataCache = {
		getCache: (p: string) => (p === A ? cache : null),
		getFileCache: (f: { path: string }) => (f.path === A ? cache : null),
		getFirstLinkpathDest: (link: string) => fileAt(link),
	};
	const store = new PageStore({ vault: { adapter: disk } } as never);
	store.useDeviceId(DEVICE);
	const self = Object.assign(Object.create(r.plugin) as object, {
		app: { ...r.plugin.app, vault, metadataCache },
		store,
		installId: () => DEVICE,
		pdfStore: new PdfInkStore(),
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
		pageIdWatchReady: true,
		register: (run: () => void) => void unload.push(run),
	});
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(self as never, asked));
	writeBlockPicturesOnSaves(store, writer, asked);
	unload.push(() => writer.dispose());
	setBlockSaves(writer.savesFor);
	const embedHost = blockEmbedHost(self as never);
	const pages = new BlockPages(embedHost);
	const host = pluginHost(self, inlineInk as unknown as InlineInkStore);

	function openPane(name: string): Pane {
		const pane: Pane = { name, reader: { destroyed: false }, drawn: [], loads: [], stops: [] };
		pane.stops.push(drawBlockChanges(BLOCK_1, (p) => void pane.drawn.push(p.strokes.map((s) => s.id))));
		pane.stops.push(embedHost.onSvgChange!((path) => {
			queueMicrotask(() => {
				if (pane.reader.destroyed || path !== PIC) return;
				void disk.read(PIC).then((text) => {
					const marker = readSvgCopyMarker(text);
					if (marker?.pageId !== BLOCK_1) return;
					pane.loads.push(pages.load(BLOCK_1, marker.stamp, pane.reader));
				});
			});
		}));
		unload.push(() => {
			pane.reader.destroyed = true;
			for (const s of pane.stops) s();
		});
		return pane;
	}

	async function firstRead(pane: Pane): Promise<void> {
		const marker = readSvgCopyMarker(disk.files.get(PIC) ?? "");
		pane.loads.push(pages.load(BLOCK_1, marker?.stamp, pane.reader));
		await until(Promise.all(pane.loads));
		await settle(8);
	}

	const draw = (id: string, x: number) =>
		changeBlockStrokes(BLOCK_1, (list) => [...list, lifted(id, x)], undefined, 24, 1000, A);

	async function pick(atButton?: () => void): Promise<{ rec: ForkRecord | undefined; outcome: unknown }> {
		resetForks();
		for (const folder of store.inkFolders()) await refreshForks(host, folder);
		const rec = listForks().find((f) => f.pageId === BLOCK_1);
		if (!rec) return { rec, outcome: "no pair listed" };
		const account = await describeFork(host, rec);
		atButton?.();
		const outcome = await applyForkDecision(host, rec, "keep-mine", account);
		return { rec, outcome };
	}

	async function look(panes: Pane[], strokesOfNote: string[]) {
		await settle(20);
		for (const p of panes) await until(Promise.all(p.loads));
		await settle(20);
		const cold = await new PageStore({ vault: { adapter: disk } } as never).load(BLOCK_1);
		const coldIds = cold?.data.strokes.map((s) => s.id) ?? null;
		const where: Record<string, string[]> = {};
		for (const s of strokesOfNote) {
			where[s] = [...disk.files.keys()].filter((p) => p.startsWith(`${F}/`) && p.includes(".block1") && ids(disk.files.get(p), BLOCK_1).includes(s)).sort();
		}
		const marker = readSvgCopyMarker(disk.files.get(PIC) ?? "");
		const copy = new ListingAdapter();
		copy.dirs.add(F);
		for (const [p, text] of disk.files) copy.externalWrite(p, text);
		const hits = await findInkOffPage(copy, [F], { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
		const recover: Record<string, Array<{ path: string; kind: string; canPutBack: boolean }>> = {};
		for (const s of strokesOfNote) {
			recover[s] = hits.rows
				.filter((row) => row.pageId === BLOCK_1 && ids(copy.files.get(row.path), BLOCK_1).includes(s))
				.map((row) => ({ path: row.path, kind: String(row.kind), canPutBack: !!row.canPutBack }));
		}
		return {
			recover,
			onDisk: ids(disk.files.get(PAGE), BLOCK_1),
			coldOpen: coldIds,
			live: liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id) ?? null,
			panes: Object.fromEntries(panes.map((p) => [p.name, { last: p.drawn.at(-1) ?? null, draws: p.drawn.length, dupes: dupes(p.drawn.at(-1)) }])),
			pictureStampIsLanded: marker?.stamp === store.knownHash.get(BLOCK_1),
			queued: store.hasQueuedWrite(BLOCK_1),
			unlanded: store.latestUnlanded(BLOCK_1) !== null,
			where,
			pictureWrites: pictureWrites.slice(),
			dupesOnDisk: dupes(ids(disk.files.get(PAGE), BLOCK_1)),
		};
	}

	return { disk, store, host, pages, embedHost, openPane, firstRead, draw, pick, look, pictureWrites };
}

describe("keep on a block pair with the block pane open", () => {
	let r: Rig;
	let unload: Array<() => void>;

	beforeEach(() => {
		setUpRig();
		resetForks();
		unload = [];
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		r.plugin.store.useDeviceId(DEVICE);
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
		const write = r.fake.write.bind(r.fake);
		vi.spyOn(r.fake, "write").mockImplementation(async (path: string, data: string) => {
			await fsTurn();
			return write(path, data);
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
	});

	afterEach(() => {
		for (const run of unload.splice(0).reverse()) {
			try { run(); } catch { }
		}
		setBlockSaves(null);
		resetForks();
		tearDownRig();
	});

	it("1: pane open, idle; keep; then a stroke after the redraw", async () => {
		await quitWithWaitingStroke(r);
		const w = await reopen(r, unload);
		const pane = w.openPane("pane");
		await w.firstRead(pane);
		const opened = pane.drawn.at(-1) ?? null;
		const { outcome } = await w.pick();
		const afterKeep = await w.look([pane], ["lifted"]);
		expect.soft(w.draw("after-redraw", 500), "precondition: a stroke after the redraw").not.toBeNull();
		const afterNext = await w.look([pane], ["lifted", "after-redraw"]);
		cell("1", { opened, outcome, afterKeep, afterNext });
		expect.soft(afterKeep.onDisk, "the block page holds the kept stroke").toEqual(["block-one", "lifted"]);
		expect.soft(afterKeep.coldOpen).toEqual(["block-one", "lifted"]);
		expect.soft(afterKeep.panes.pane?.last, "the open pane draws the kept stroke").toEqual(["block-one", "lifted"]);
		expect.soft(afterNext.onDisk, "a later stroke keeps the kept stroke").toEqual(["block-one", "lifted", "after-redraw"]);
		expect.soft(afterNext.panes.pane?.last).toEqual(["block-one", "lifted", "after-redraw"]);
	});

	it("2: pane open, a stroke drawn just before the pick with its save still queued", async () => {
		await quitWithWaitingStroke(r);
		const w = await reopen(r, unload);
		const pane = w.openPane("pane");
		await w.firstRead(pane);
		expect(w.draw("queued", 500), "precondition: the stroke is drawn").not.toBeNull();
		const queuedAtPick = w.store.hasQueuedWrite(BLOCK_1);
		const diskAtPick = ids(w.disk.files.get(PAGE), BLOCK_1);
		const { outcome } = await w.pick();
		const after = await w.look([pane], ["lifted", "queued"]);
		cell("2", { queuedAtPick, diskAtPick, outcome, after });
		expect.soft(queuedAtPick, "precondition: the save was queued at the pick").toBe(true);
		expect.soft(after.onDisk.includes("queued") && after.onDisk.includes("lifted"), "the block page holds both strokes").toBe(true);
		expect.soft(after.coldOpen?.includes("queued") && after.coldOpen?.includes("lifted"), "cold open holds both").toBe(true);
		expect.soft(after.panes.pane?.last?.includes("queued") && after.panes.pane?.last?.includes("lifted"), "the pane draws both").toBe(true);
		expect.soft(after.live?.includes("queued") && after.live?.includes("lifted"), "the session holds both").toBe(true);
		expect.soft([after.dupesOnDisk, dupes(after.live), after.panes.pane?.dupes], "no stroke twice").toEqual([[], [], []]);
	});

	it("3: a stroke down at the moment of the pick refuses the keep; a keep after the lift puts both on the block", async () => {
		await quitWithWaitingStroke(r);
		const w = await reopen(r, unload);
		const pane = w.openPane("pane");
		await w.firstRead(pane);
		beginBlockContact(BLOCK_1);
		const picking = w.pick();
		const { outcome } = await until(picking);
		const diskAfterPick = ids(w.disk.files.get(PAGE), BLOCK_1);
		const liveBeforeLift = liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id) ?? null;
		const picturesBeforeLift = w.pictureWrites.slice();
		const saved = w.draw("pen-down", 500);
		endBlockContact(BLOCK_1);
		const afterLift = await w.look([pane], ["lifted", "pen-down"]);
		const again = await until(w.pick());
		const after = await w.look([pane], ["lifted", "pen-down"]);
		cell("3", {
			outcome, diskAfterPick, liveBeforeLift, picturesBeforeLift, savedAtLift: saved?.strokes.map((s) => s.id) ?? null,
			afterLift, again: again.outcome, after,
		});
		expect.soft(saved, "precondition: the lift saved").not.toBeNull();
		expect.soft(outcome, "the keep at pen down is refused and the pair stays listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect.soft(again.outcome, "the keep after the lift is applied").toMatchObject({ kind: "applied", wrote: true });
		expect.soft(after.coldOpen?.includes("pen-down") && after.coldOpen?.includes("lifted"), "cold open holds both").toBe(true);
		expect.soft(after.onDisk.includes("pen-down") && after.onDisk.includes("lifted"), "the block page holds both").toBe(true);
		expect.soft(after.panes.pane?.last?.includes("pen-down") && after.panes.pane?.last?.includes("lifted"), "the pane draws both").toBe(true);
		expect.soft([after.dupesOnDisk, dupes(after.live), after.panes.pane?.dupes], "no stroke twice").toEqual([[], [], []]);
	});

	it("3b: no pen down at the pick; a stroke the moment the decision returns, before the picture is read again", async () => {
		await quitWithWaitingStroke(r);
		const w = await reopen(r, unload);
		const pane = w.openPane("pane");
		await w.firstRead(pane);
		const { outcome } = await w.pick();
		const diskAtDraw = ids(w.disk.files.get(PAGE), BLOCK_1);
		const liveAtDraw = liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id) ?? null;
		const picturesAtDraw = w.pictureWrites.slice();
		beginBlockContact(BLOCK_1);
		const saved = w.draw("right-after", 500);
		endBlockContact(BLOCK_1);
		const after = await w.look([pane], ["lifted", "right-after"]);
		cell("3b", { outcome, diskAtDraw, liveAtDraw, picturesAtDraw, savedAtLift: saved?.strokes.map((s) => s.id) ?? null, after });
		expect.soft(saved, "precondition: the lift saved").not.toBeNull();
		expect.soft(after.onDisk.includes("lifted") && after.onDisk.includes("right-after"), "the block page holds both").toBe(true);
		expect.soft(after.panes.pane?.last?.includes("lifted") && after.panes.pane?.last?.includes("right-after"), "the pane draws both").toBe(true);
		expect.soft([after.dupesOnDisk, dupes(after.live), after.panes.pane?.dupes], "no stroke twice").toEqual([[], [], []]);
	});

	it("4: two panes on the same block, both idle; keep; then a stroke in the second pane", async () => {
		await quitWithWaitingStroke(r);
		const w = await reopen(r, unload);
		const one = w.openPane("one");
		const two = w.openPane("two");
		await w.firstRead(one);
		await w.firstRead(two);
		const opened = { one: one.drawn.at(-1) ?? null, two: two.drawn.at(-1) ?? null };
		const { outcome } = await w.pick();
		const afterKeep = await w.look([one, two], ["lifted"]);
		expect.soft(w.draw("in-two", 520), "precondition: a stroke in pane two").not.toBeNull();
		const afterNext = await w.look([one, two], ["lifted", "in-two"]);
		cell("4", { opened, outcome, afterKeep, afterNext });
		expect.soft(afterKeep.onDisk).toEqual(["block-one", "lifted"]);
		expect.soft(afterKeep.panes.one?.last, "pane one draws the kept stroke").toEqual(["block-one", "lifted"]);
		expect.soft(afterKeep.panes.two?.last, "pane two draws the kept stroke").toEqual(["block-one", "lifted"]);
		expect.soft(afterNext.onDisk).toEqual(["block-one", "lifted", "in-two"]);
		expect.soft(afterNext.panes.one?.last).toEqual(["block-one", "lifted", "in-two"]);
		expect.soft(afterNext.panes.two?.last).toEqual(["block-one", "lifted", "in-two"]);
	});

	it("5: a kept stroke below the base box: after the keep the box holds it whole, live and on a cold open", async () => {
		const points = [{ x: 200, y: 200, pressure: 0.5, t: 0 }, { x: 260, y: 260, pressure: 0.5, t: 8 }];
		const low = { ...lifted("low"), points, bbox: computeBBox(points, 4) } as InkStroke;
		await quitWithWaitingStroke(r, low);
		const w = await reopen(r, unload);
		const pane = w.openPane("pane");
		await w.firstRead(pane);
		const boxBefore = liveBlockPage(BLOCK_1)?.blockBox ?? null;
		const { outcome } = await w.pick();
		const after = await w.look([pane], ["low"]);
		const cold = (await new PageStore({ vault: { adapter: w.disk } } as never).load(BLOCK_1))?.data;
		const liveBox = liveBlockPage(BLOCK_1)?.blockBox ?? null;
		const coldBox = cold?.blockBox ?? null;
		const bottom = low.bbox.y + low.bbox.height;
		const right = low.bbox.x + low.bbox.width;
		cell("5", { boxBefore, outcome, liveBox, coldBox, bottom, right, onDisk: after.onDisk });
		expect.soft(boxBefore?.height ?? 0, "precondition: the stroke is below the base box").toBeLessThan(bottom);
		expect.soft(after.onDisk, "the block page holds the kept stroke").toEqual(["block-one", "low"]);
		expect.soft((liveBox?.height ?? 0) >= bottom && (liveBox?.width ?? 0) >= right, "the live box holds the stroke whole").toBe(true);
		expect.soft((coldBox?.height ?? 0) >= bottom && (coldBox?.width ?? 0) >= right, "a cold open's box holds the stroke whole").toBe(true);
		expect.soft(coldBox?.locked, "the box stays unlocked").toBeUndefined();
	});

	it("6: a pen lift after the keep has read the block page refuses the keep; the stroke stays, and a later keep carries the kept stroke", async () => {
		await quitWithWaitingStroke(r);
		const w = await reopen(r, unload);
		const pane = w.openPane("pane");
		await w.firstRead(pane);
		let step: "idle" | "button" | "page read" | "done" = "idle";
		let saved: PageData | null = null;
		let liveAtLift: string[] | null = null;
		const read = w.disk.read.bind(w.disk);
		vi.spyOn(w.disk, "read").mockImplementation(async (path: string) => {
			const text = await read(path);
			if (step === "button" && path === PAGE) step = "page read";
			else if (step === "page read" && path.includes(".conflict-external-") && path.endsWith("-incoming.json")) {
				step = "done";
				beginBlockContact(BLOCK_1);
				saved = w.draw("in-window", 500);
				endBlockContact(BLOCK_1);
				liveAtLift = liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id) ?? null;
			}
			return text;
		});
		const { outcome } = await until(w.pick(() => { step = "button"; }));
		const stepAfterPick = step;
		const afterPick = await w.look([pane], ["lifted", "in-window"]);
		const relisted = listForks().filter((f) => f.pageId === BLOCK_1).length;
		const again = await until(w.pick());
		const after = await w.look([pane], ["lifted", "in-window"]);
		cell("6", { outcome, stepAfterPick, savedAtLift: (saved as PageData | null)?.strokes.map((s) => s.id) ?? null, liveAtLift, afterPick, relisted, again: again.outcome, after });
		expect.soft(stepAfterPick, "precondition: the lift landed after the block page was read").toBe("done");
		expect.soft(saved, "precondition: the lift saved").not.toBeNull();
		expect.soft(outcome, "the keep is refused and the pair stays listed").toMatchObject({ kind: "refused", wrote: false, stillListed: true });
		expect.soft(relisted, "the pair is still listed").toBe(1);
		expect.soft(afterPick.live, "the stroke stays in the session").toEqual(["block-one", "in-window"]);
		expect.soft(afterPick.panes.pane?.last, "the stroke stays in the pane").toEqual(["block-one", "in-window"]);
		expect.soft(afterPick.onDisk, "the stroke is on the block page after its save").toEqual(["block-one", "in-window"]);
		expect.soft(afterPick.coldOpen, "a cold open holds the stroke").toEqual(["block-one", "in-window"]);
		expect.soft(again.outcome, "a later keep is applied").toMatchObject({ kind: "applied", wrote: true });
		expect.soft(after.onDisk, "the block page holds the stroke and the kept stroke").toEqual(["block-one", "in-window", "lifted"]);
		expect.soft(after.coldOpen, "a cold open holds both").toEqual(["block-one", "in-window", "lifted"]);
		expect.soft(after.live, "the session holds both").toEqual(["block-one", "in-window", "lifted"]);
		expect.soft(after.panes.pane?.last, "the pane draws both").toEqual(["block-one", "in-window", "lifted"]);
		expect.soft([after.dupesOnDisk, dupes(after.live), after.panes.pane?.dupes], "no stroke twice").toEqual([[], [], []]);
	});
});
