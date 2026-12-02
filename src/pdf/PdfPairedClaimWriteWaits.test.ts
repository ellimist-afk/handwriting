/** A PDF's ink paired to its new name by a delete then a create: the pairing holds, unsaved ink writes, an unsynced folder writes once. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(_message: string) {}
	},
}));

import HandwritingPlugin from "../main";
import { TFile, Notice } from "obsidian";
import pluginSettingsSource from "../settings/PluginSettings.ts?raw";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { PdfInkStore, type PdfDeleteContext } from "./PdfInkStore";
import { familyOf } from "./PdfIdentity";
import { awaitWork, holdDigests } from "./digestHold.testutil";
import { parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const OLD = "Old.pdf";
const NEW = "New.pdf";
const COPY = "Copy.pdf";

// The production host registration, run as written.
const source = pluginSettingsSource.replace(/\r\n/g, "\n");
const hostStart = "\t\tthis.pdfStore.attachHost({";
expect(source.split(hostStart)).toHaveLength(2);
const hostAt = source.indexOf(hostStart);
const hostEnd = source.indexOf("\n\t\t});", hostAt);
expect(hostEnd).toBeGreaterThan(hostAt);
const installPdfHost = new Function("Notice", "blockNotice", source.slice(hostAt, hostEnd + "\n\t\t});".length));

function stroke(x: number, id: string): InkStroke {
	return {
		id,
		page: 1,
		tool: "pen",
		color: "#111111",
		width: 2,
		createdAt: 0,
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 10, width: 10, height: 10 },
	};
}

/** The bytes of one small document. */
function doc(tag: string): Uint8Array {
	return new TextEncoder().encode(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\n` + "x".repeat(5000) + "\n%%EOF\n");
}

type RetireSpy = { mock: { results: { value: unknown }[] } };
let retirements: RetireSpy;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	retirements = vi.spyOn(PdfInkStore.prototype as never as { retireDeletedPath(...a: unknown[]): Promise<void> }, "retireDeletedPath");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Vault = ReturnType<typeof vault>;

/** One device's vault: its PDFs, its ink folder `ink` and its local storage. */
function vault(ink: string) {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		const files = inFolder(folder);
		if (files.length === 0 && !adapter.dirs.has(folder)) {
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	adapter.exists = async (p: string) => (await exists(p)) || inFolder(p).length > 0;
	const files = new Map<string, Uint8Array>();
	const local = new Map<string, unknown>();
	const stat = (path: string) => ({ size: files.get(path)?.length ?? 0, mtime: 1, ctime: 0 });
	/** Every file in the ink folder, trash and recovery copies too, that holds `strokeId`. */
	function holding(strokeId: string): string[] {
		const out: string[] = [];
		for (const [p, text] of adapter.files) {
			if (!p.startsWith(ink + "/") || !p.endsWith(".json")) continue;
			const rest = p.slice(ink.length + 1);
			if (parsePage(text, rest).data.strokes.some((s) => s.id === strokeId)) out.push(rest);
		}
		return out.sort();
	}
	/** The strokes and the names one ink file holds. */
	function page(file: string): string {
		const text = adapter.files.get(file);
		if (text === undefined) return "no file";
		const data = parsePage(text, file).data;
		return `[${data.strokes.map((s) => s.id).join(",")}] claims ${[...(data.pdfPaths ?? [])].sort().join(" + ") || "no name"}`;
	}
	/** Writes that put bytes at `file`, straight or by a rename onto it, from log entry `from` on. */
	function writesTo(file: string, from: number): string[] {
		return adapter.log.slice(from).filter((l) => l === `write ${file}` || l.endsWith(`-> ${file}`));
	}
	return { ink, adapter, files, local, stat, holding, page, writesTo };
}

function pdfFile(v: Vault, path: string) {
	return Object.assign(new TFile(), {
		path,
		extension: path.split(".").pop(),
		name: path.split("/").pop(),
		basename: path.replace(/\.[^.]+$/, ""),
		stat: v.stat(path),
	});
}

/** A turn of the event loop, on the fake clock while it runs. */
async function tick() {
	if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
	else await new Promise((r) => setTimeout(r, 0));
}

/** One plugin session over a device's vault, with the plugin's own vault events, opens and closes. */
function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never, v.ink);
	const workspace = { layoutReady: true, onLayoutReady: (f: () => void) => f() };
	const pdfStore = new PdfInkStore({ afterLayout: (start) => workspace.onLayoutReady(start) });
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const app = {
		vault: {
			adapter: v.adapter,
			getFiles: () => [...v.files.keys()].map((path) => ({ path, extension: "pdf", stat: v.stat(path) })),
			readBinary: async (file: { path: string }) => {
				const bytes = v.files.get(file.path);
				if (!bytes) throw new Error(`no file at ${file.path}`);
				return bytes.slice().buffer;
			},
			getFileByPath: (p: string) => (v.files.has(p) ? { path: p, extension: "pdf", stat: v.stat(p) } : null),
			on: (name: string, handler: (...a: unknown[]) => unknown) => {
				vaultOn.set(name, [...(vaultOn.get(name) ?? []), handler]);
				return {};
			},
		},
		workspace,
		loadLocalStorage: (key: string) => v.local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => {
			if (value === null) v.local.delete(key);
			else v.local.set(key, value);
		},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app,
		store,
		pdfStore,
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
		registerEvent: () => {},
		register: () => {},
	});
	// The claim move the rename handler starts in the background, run unchanged and kept so a rename can await it.
	const moves: Promise<void>[] = [];
	const moveClaim = HandwritingPlugin.prototype.movePdfClaimOnRename;
	plugin.movePdfClaimOnRename = (file: TFile, oldPath: string) => {
		const move = moveClaim.call(plugin, file, oldPath);
		moves.push(move);
		return move;
	};
	installPdfHost.call(plugin, Notice, (m: string) => new Notice(m));
	plugin.onloadVaultEvents();
	plugin.attachPdfPendingDeletes();
	workspace.onLayoutReady(() => plugin.notePdfPathsListed());
	/** Background saves and let-goes run to their end. */
	async function drain() {
		for (let i = 0; i < 5; i++) {
			await tick();
			await pdfStore.settle();
			await store.flush();
		}
	}
	async function open(path: string) {
		expect(v.files.has(path), `precondition: ${path} exists in the vault`).toBe(true);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, idle: true };
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		let failed = false;
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller).catch(() => {
			failed = true;
		});
		await store.flush();
		return { root, id: plugin.pdfIds.get(root) as string | undefined, failed };
	}
	/** The pane closes as main.ts closes one; `wait` false leaves its save and let-go running. */
	async function close(root: HTMLElement, wait = true) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		const id = plugin.pdfIds.get(root) as string | undefined;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
		if (id) plugin.releasePdfId(id);
		if (wait) await drain();
	}
	function draw(id: string, s: InkStroke) {
		pdfStore.replaceAll(id, [...pdfStore.strokes(id), s]);
	}
	async function deleteFile(path: string) {
		v.files.delete(path);
		for (const handler of vaultOn.get("delete") ?? []) await handler(pdfFile(v, path));
	}
	async function createFile(path: string, bytes: Uint8Array) {
		v.files.set(path, bytes);
		for (const handler of vaultOn.get("create") ?? []) await handler(pdfFile(v, path));
	}
	/** The vault moves the file and its bytes, then every rename handler runs, and the claim move it starts. */
	async function renameFile(from: string, to: string) {
		const bytes = v.files.get(from);
		expect(bytes, `precondition: ${from} exists before the rename`).toBeDefined();
		v.files.delete(from);
		v.files.set(to, bytes!);
		for (const handler of vaultOn.get("rename") ?? []) await handler(pdfFile(v, to), from);
		await awaitWork(Promise.all(moves.splice(0)));
		await drain();
	}
	/** Open `path`, read the ink it shows, close it. */
	async function inkAt(path: string): Promise<string> {
		const o = await open(path);
		const strokes = o.id === undefined ? [] : pdfStore.strokes(o.id).map((x) => x.id);
		await close(o.root);
		return o.failed ? "open failed" : strokes.length ? `ink [${strokes.join(",")}]` : "blank";
	}
	/** Quit, as the plugin's unload does for PDF ink: the timers stop, the saved deletions stay. */
	function unload() {
		plugin.unloaded = true;
		pdfStore.cancelPendingDeletes();
	}
	return { store, pdfStore, plugin, open, close, draw, deleteFile, createFile, renameFile, inkAt, drain, unload };
}

/** What the host says at a delete of the old name: a leave owed off it, or a claim move of an older name waiting. */
function atOldDelete(s: { plugin: any }, said: Pick<PdfDeleteContext, "leavesOff" | "renamedFrom">) {
	const wired = s.plugin.pdfDeleteContext.bind(s.plugin) as () => PdfDeleteContext;
	s.plugin.pdfDeleteContext = (): PdfDeleteContext => {
		const c = wired();
		return {
			...c,
			leavesOff: (p) => (p === OLD && said.leavesOff ? said.leavesOff(p) : (c.leavesOff?.(p) ?? [])),
			renamedFrom: (p) => (p === OLD && said.renamedFrom ? said.renamedFrom(p) : (c.renamedFrom?.(p) ?? [])),
		};
	};
}

type Session = ReturnType<typeof session>;

/** The fake clock runs `ms` on; each retirement it started is waited for, and the store flushed unless `flush` is false. */
async function clock(s: Session, ms: number, flush = true) {
	const seen = retirements.mock.results.length;
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 10; i++) {
		const n = retirements.mock.results.length;
		await Promise.allSettled(retirements.mock.results.slice(seen).map((r) => r.value as Promise<void>));
		await vi.advanceTimersByTimeAsync(0);
		if (flush) await s.store.flush();
		if (retirements.mock.results.length === n) break;
	}
}

/** One device's PDF with ink-0 saved on it; `copy` adds a same-bytes file that was never opened. */
async function inked(ink: string, copy = false) {
	const v = vault(ink);
	v.files.set(OLD, doc("notes"));
	if (copy) v.files.set(COPY, doc("notes"));
	const s = session(v);
	const o = await s.open(OLD);
	expect(o.id, "precondition: the PDF opened on an ink id").toBeDefined();
	const id = o.id!;
	const file = `${ink}/${id}.json`;
	s.draw(id, stroke(10, "ink-0"));
	await s.store.flush();
	return { v, s, id, file, root: o.root };
}

/** The rename as a sync delivers it: a delete of the old name, a create of the new one 2 s later, then `ms` more. */
async function renamedBySync(v: Vault, s: Session, ms: number, flush = true) {
	await s.deleteFile(OLD);
	await clock(s, 2_000, flush);
	await s.createFile(NEW, v.files.get(COPY) ?? doc("notes"));
	await clock(s, ms, flush);
}

describe("ink paired to a PDF's new name by a delete then a create", () => {
	it("in the wait and after a relaunch in it: the ink is not trashed, a same-bytes copy does not take it, the new name opens on it", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER, true);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 38_000);
		const live = file.slice(SYNCED_INK_FOLDER.length + 1);
		const during = { kept: v.holding("ink-0"), copy: await s.inkAt(COPY), renamed: await s.inkAt(NEW) };
		await clock(s, 8_000);
		s.unload();
		const after = session(v);
		await clock(after, 12_000);
		const relaunched = { kept: v.holding("ink-0"), copy: await after.inkAt(COPY), renamed: await after.inkAt(NEW) };
		await clock(after, 150_000);
		vi.useRealTimers();
		await after.drain();
		const row = `PAIR-HOLDS | in the wait: ${JSON.stringify(during)} | after a relaunch: ${JSON.stringify(relaunched)} | ink file at the end: ${v.page(file)}`;
		console.info(row);
		expect(during, `in the wait (${row})`).toEqual({ kept: [live], copy: "blank", renamed: "ink [ink-0]" });
		expect(relaunched, `after a relaunch in the wait (${row})`).toEqual({ kept: [live], copy: "blank", renamed: "ink [ink-0]" });
		expect(v.page(file), `the ink file at the end (${row})`).toBe(`[ink-0] claims ${NEW}`);
	});

	it("ink drawn and not yet saved when the pairing comes is written with the new name before the wait ends", async () => {
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the first stroke").toBe(`[ink-0] claims ${OLD}`);
		const o = await s.open(OLD);
		expect(o.id, "precondition: the PDF opens on the same ink").toBe(id);
		vi.useFakeTimers();
		const held = gate();
		v.adapter.writeGate = held.promise;
		s.draw(id, stroke(40, "ink-b"));
		await s.close(o.root, false);
		await clock(s, 6_000, false);
		expect(s.store.hasQueuedWrite(id), "precondition: the stroke's save has not landed").toBe(true);
		await renamedBySync(v, s, 10_000, false);
		v.adapter.writeGate = null;
		held.release();
		await clock(s, 2_000);
		const row = `UNSAVED-WRITES | 14 s after the delete: ${v.page(file)}`;
		console.info(row);
		expect(v.page(file), `the ink file before the wait ends (${row})`).toBe(`[ink-0,ink-b] claims ${NEW}`);
	});

	it("with the ink folder not synced, the ink file claims the new name after the wait, written once, and opens there after a relaunch", async () => {
		const { v, s, file, root } = await inked(DEFAULT_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		const from = v.adapter.log.length;
		vi.useFakeTimers();
		// The retirement ends with the clock run its grace ends in; the wait's end falls in the next one.
		await renamedBySync(v, s, 8_000);
		await clock(s, 140_000);
		vi.useRealTimers();
		await s.drain();
		const writes = v.writesTo(file, from);
		s.unload();
		const relaunch = await session(v).inkAt(NEW);
		const row = `UNSYNCED-ONCE | ink file: ${v.page(file)} | writes since the delete: ${writes.length} | relaunch opens ${NEW}: ${relaunch}`;
		console.info(row);
		expect({ file: v.page(file), writes: writes.length, relaunch }, row).toEqual({ file: `[ink-0] claims ${NEW}`, writes: 1, relaunch: "ink [ink-0]" });
	});
});

describe("a later change inside the wait of a paired ink", () => {
	it("the new name deleted in the wait: the ink goes to the trash, no live file is left, a same-bytes copy opens blank", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER, true);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 18_000);
		await s.deleteFile(NEW);
		await clock(s, 20_000);
		const live = file.slice(SYNCED_INK_FOLDER.length + 1);
		const kept = v.holding("ink-0");
		const end = v.page(file);
		const copy = await s.inkAt(COPY);
		await clock(s, 150_000);
		vi.useRealTimers();
		await s.drain();
		const row = `NEW-DELETED-IN-WAIT | 20 s after the delete of ${NEW}: files holding ink-0 ${JSON.stringify(kept)}, live ${end}, ${COPY} ${copy} | at the end: live ${v.page(file)}, holding ${JSON.stringify(v.holding("ink-0"))}`;
		console.info(row);
		expect({ live: kept.includes(live), elsewhere: kept.length, end, copy }, `20 s after the delete (${row})`).toEqual({ live: false, elsewhere: 1, end: "no file", copy: "blank" });
		expect(v.page(file), `the live ink file at the end (${row})`).toBe("no file");
	});

	it("the ink file gone from this device in the wait: nothing writes it back", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 18_000);
		expect(v.adapter.files.has(file), "precondition: the ink file is there in the wait").toBe(true);
		const from = v.adapter.log.length;
		v.adapter.files.delete(file);
		await clock(s, 150_000);
		vi.useRealTimers();
		await s.drain();
		const writes = v.writesTo(file, from);
		const row = `GONE-IN-WAIT | ink file at the end: ${v.page(file)} | writes since it went: ${writes.length}`;
		console.info(row);
		expect({ file: v.page(file), writes: writes.length }, row).toEqual({ file: "no file", writes: 0 });
	});

	it("renamed twice by the sync in the wait, then a relaunch: the ink file claims the last name, a same-bytes copy opens blank", async () => {
		const NEWER = "Newer.pdf";
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER, true);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 18_000);
		await s.deleteFile(NEW);
		await clock(s, 2_000);
		await s.createFile(NEWER, doc("notes"));
		await clock(s, 18_000);
		s.unload();
		const after = session(v);
		await clock(after, 12_000);
		await clock(after, 138_000);
		vi.useRealTimers();
		await after.drain();
		const end = v.page(file);
		const copy = await after.inkAt(COPY);
		const renamed = await after.inkAt(NEWER);
		const row = `TWICE-THEN-RELAUNCH | ink file: ${end} | ${COPY} ${copy} | ${NEWER} ${renamed}`;
		console.info(row);
		expect({ end, copy, renamed }, row).toEqual({ end: `[ink-0] claims ${NEWER}`, copy: "blank", renamed: "ink [ink-0]" });
	});

	it("a read of the ink out when the wait ends: once it lands the file claims the new name only", async () => {
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 97_000);
		const held = gate();
		v.adapter.readGate = held.promise;
		// The read, called straight on the store.
		const reading = s.pdfStore.reloadExternal(id);
		await clock(s, 5_000, false);
		v.adapter.readGate = null;
		held.release();
		await reading;
		await clock(s, 150_000);
		vi.useRealTimers();
		await s.drain();
		const row = `READ-OUT-AT-LOOK | ink file at the end: ${v.page(file)}`;
		console.info(row);
		expect(v.page(file), row).toBe(`[ink-0] claims ${NEW}`);
	});

	it("a file of other bytes comes to the old name and goes late in the wait, then a relaunch: the ink stays, the file claims the new name", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 91_000);
		await s.createFile(OLD, doc("other"));
		await clock(s, 2_000);
		await s.deleteFile(OLD);
		await clock(s, 1_000);
		s.unload();
		const after = session(v);
		await clock(after, 150_000);
		vi.useRealTimers();
		await after.drain();
		const live = file.slice(SYNCED_INK_FOLDER.length + 1);
		const kept = v.holding("ink-0");
		const end = v.page(file);
		const renamed = await after.inkAt(NEW);
		const row = `OLD-CAME-AND-WENT | files holding ink-0 ${JSON.stringify(kept)} | ink file: ${end} | ${NEW} ${renamed}`;
		console.info(row);
		expect({ kept, end, renamed }, row).toEqual({ kept: [live], end: `[ink-0] claims ${NEW}`, renamed: "ink [ink-0]" });
	});

	it("a file of other bytes standing at the old name at a relaunch in the wait: the new name opens on the ink, the file claims it", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 38_000);
		await s.createFile(OLD, doc("other"));
		await clock(s, 5_000);
		s.unload();
		const after = session(v);
		await clock(after, 150_000);
		vi.useRealTimers();
		await after.drain();
		const end = v.page(file);
		const renamed = await after.inkAt(NEW);
		const row = `OLD-TAKEN-AT-RELAUNCH | ink file: ${end} | ${NEW} ${renamed}`;
		console.info(row);
		expect({ end, renamed }, row).toEqual({ end: `[ink-0] claims ${NEW}`, renamed: "ink [ink-0]" });
	});

	it("a file of other bytes made at the old name in the wait: the ink file claims the new name only at once, not after the wait", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
		vi.useFakeTimers();
		await renamedBySync(v, s, 28_000);
		expect(v.page(file), "precondition: the ink file still claims the old name in the wait").toBe(`[ink-0] claims ${OLD}`);
		await s.createFile(OLD, doc("other"));
		await clock(s, 2_000);
		// 32 s after the delete: the wait has most of its 90 s to run.
		const atOnce = v.page(file);
		await clock(s, 150_000);
		vi.useRealTimers();
		await s.drain();
		const row = `OLD-MADE-IN-WAIT | ink file 2 s after the file at ${OLD}: ${atOnce} | at the end: ${v.page(file)}`;
		console.info(row);
		expect({ atOnce, end: v.page(file) }, row).toEqual({ atOnce: `[ink-0] claims ${NEW}`, end: `[ink-0] claims ${NEW}` });
	});

	it("a relaunch in the wait and no open: nothing is written to the ink file until the restored wait ends, then it claims the new name, written once", async () => {
		const { v, s, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		vi.useFakeTimers();
		await renamedBySync(v, s, 28_000);
		s.unload();
		const from = v.adapter.log.length;
		const after = session(v);
		await clock(after, 60_000);
		const inWait = v.writesTo(file, from).length;
		await clock(after, 90_000);
		vi.useRealTimers();
		await after.drain();
		const writes = v.writesTo(file, from).length;
		const end = v.page(file);
		const renamed = await after.inkAt(NEW);
		const row = `RELAUNCH-NO-OPEN | writes in the restored wait: ${inWait} | ink file: ${end} | writes since the relaunch: ${writes} | ${NEW} ${renamed}`;
		console.info(row);
		expect({ inWait, end, writes, renamed }, row).toEqual({ inWait: 0, end: `[ink-0] claims ${NEW}`, writes: 1, renamed: "ink [ink-0]" });
	});

	for (const opened of [false, true]) {
		it(`a relaunch in the wait while a sync replaces the ink file${opened ? ", the new name opened once it is back" : ""}: after the wait the file holds its strokes and claims the new name, and no conflict copy is made`, async () => {
			const { v, s, file, root } = await inked(SYNCED_INK_FOLDER);
			await s.close(root);
			vi.useFakeTimers();
			await renamedBySync(v, s, 28_000);
			s.unload();
			expect(v.page(file), "precondition: the ink file claims the old name in the wait").toBe(`[ink-0] claims ${OLD}`);
			const bytes = v.adapter.files.get(file) as string;
			v.adapter.files.delete(file);
			const after = session(v);
			await clock(after, 5_000);
			v.adapter.externalWrite(file, bytes);
			const shown = opened ? await after.inkAt(NEW) : "not opened";
			// The open writes nothing: the ink file is the other device's bytes back, claiming the old name.
			await after.store.flush();
			const atOpen = v.page(file);
			await clock(after, 145_000);
			await after.drain();
			const end = v.page(file);
			const conflicts = [...v.adapter.files.keys()].filter((p) => p.includes("conflict"));
			const renamed = await after.inkAt(NEW);
			const row = `GONE-AT-RELAUNCH${opened ? "-OPENED" : ""} | in the wait ${NEW} ${shown} | ink file at the open: ${atOpen} | ink file: ${end} | conflict copies ${JSON.stringify(conflicts)} | ${NEW} ${renamed}`;
			console.info(row);
			expect({ shown, atOpen, end, conflicts, renamed }, row).toEqual({
				shown: opened ? "ink [ink-0]" : "not opened",
				atOpen: `[ink-0] claims ${OLD}`,
				end: `[ink-0] claims ${NEW}`,
				conflicts: [],
				renamed: "ink [ink-0]",
			});
		});
	}

	it("a relaunch in the wait, the ink read while its file still claims the old name, then drawn on at the new name: the file claims the new name only", async () => {
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		vi.useFakeTimers();
		await renamedBySync(v, s, 28_000);
		s.unload();
		const after = session(v);
		await clock(after, 5_000);
		expect(after.pdfStore.inkReady(id), "precondition: the restored wait's read landed").toBe(true);
		expect(v.page(file), "precondition: the ink file claims the old name at that read").toBe(`[ink-0] claims ${OLD}`);
		const o = await after.open(NEW);
		expect(o.id, "precondition: the new name opened on an ink").toBeDefined();
		after.draw(o.id!, stroke(40, "ink-1"));
		await after.close(o.root);
		const inWait = v.page(file);
		await clock(after, 150_000);
		vi.useRealTimers();
		await after.drain();
		const row = `READ-THEN-DRAWN-IN-RESTORED-WAIT | opened on the ink: ${o.id === id} | ink file after the stroke: ${inWait} | at the end: ${v.page(file)}`;
		console.info(row);
		expect({ opened: o.id === id, end: v.page(file) }, row).toEqual({ opened: true, end: `[ink-0,ink-1] claims ${NEW}` });
	});

	it("renamed by the vault in the wait, then a relaunch and a stroke on the last name in the restored wait: the file claims the last name only", async () => {
		const NEWER = "Newer.pdf";
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		vi.useFakeTimers();
		await renamedBySync(v, s, 28_000);
		// The digests held from the rename to the quit: the claim move lands only because the rename awaits it.
		const held = holdDigests();
		await s.renameFile(NEW, NEWER);
		await clock(s, 2_000);
		s.unload();
		held.free();
		const after = session(v);
		await clock(after, 5_000);
		const o = await after.open(NEWER);
		expect(o.id, "precondition: the last name opened on an ink").toBeDefined();
		after.draw(o.id!, stroke(40, "ink-1"));
		await after.close(o.root);
		await clock(after, 150_000);
		vi.useRealTimers();
		await after.drain();
		const row = `RENAMED-IN-WAIT-THEN-DRAWN | opened on the ink: ${o.id === id} | ink file at the end: ${v.page(file)}`;
		console.info(row);
		expect({ opened: o.id === id, end: v.page(file) }, row).toEqual({ opened: true, end: `[ink-0,ink-1] claims ${NEWER}` });
	});
});

describe("the other claim moves of a pairing wait with it", () => {
	it("a found ink whose leave of the old name is owed follows the pairing: the other device's newer strokes in its file land in the wait and stay in its live file", async () => {
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		const found = `${familyOf(id)}-2`;
		const foundFile = `${SYNCED_INK_FOLDER}/${found}.json`;
		const base = parsePage(v.adapter.files.get(file) as string, id).data;
		const mine = serializePage({ ...base, pageId: found, strokes: [stroke(60, "f-0")], pdfPaths: [OLD] });
		v.adapter.externalWrite(foundFile, mine);
		s.unload();
		const b = session(v);
		atOldDelete(b, { leavesOff: () => [{ found, kept: id }] });
		const moves: string[] = [];
		const renamePath = b.pdfStore.renamePath.bind(b.pdfStore);
		b.pdfStore.renamePath = (i: string, from: string, to: string, ...rest: unknown[]) => {
			moves.push(`${i === id ? "kept" : i === found ? "found" : i} ${from} -> ${to}`);
			return (renamePath as (...a: unknown[]) => void)(i, from, to, ...rest);
		};
		vi.useFakeTimers();
		await renamedBySync(v, b, 28_000);
		expect(moves, "precondition: the pairing moved both inks' claims to the new name").toEqual([`kept ${OLD} -> ${NEW}`, `found ${OLD} -> ${NEW}`]);
		// The other device's file of the found ink: one more stroke, the new name. The sync keeps a file changed here since.
		const theirs = serializePage({ ...base, pageId: found, strokes: [stroke(60, "f-0"), stroke(80, "f-1")], pdfPaths: [NEW] });
		const here = v.adapter.files.get(foundFile);
		const landed = here === mine ? "sender's taken" : "receiver's kept, sent back";
		if (here === mine) v.adapter.externalWrite(foundFile, theirs);
		await clock(b, 150_000);
		vi.useRealTimers();
		await b.drain();
		const row = `FOLLOWER-WAITS | at the landing (t0+30 s): ${landed} | found ink file at the end: ${v.page(foundFile)} | kept ink file: ${v.page(file)}`;
		console.info(row);
		expect(v.page(foundFile), row).toBe(`[f-0,f-1] claims ${NEW}`);
	});

	for (const order of ["name order", "reverse name order"] as const) {
		it(`a relaunch in the wait of a pairing a found ink followed, the ink folder listed in ${order}: the new name opens on the kept ink, and after the wait both ink files claim the new name`, async () => {
			const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
			await s.close(root);
			const found = `${familyOf(id)}-2`;
			const foundFile = `${SYNCED_INK_FOLDER}/${found}.json`;
			const base = parsePage(v.adapter.files.get(file) as string, id).data;
			v.adapter.externalWrite(foundFile, serializePage({ ...base, pageId: found, strokes: [stroke(60, "f-0")], pdfPaths: [OLD] }));
			s.unload();
			const b = session(v);
			atOldDelete(b, { leavesOff: () => [{ found, kept: id }] });
			const moves: string[] = [];
			const renamePath = b.pdfStore.renamePath.bind(b.pdfStore);
			b.pdfStore.renamePath = (i: string, from: string, to: string, ...rest: unknown[]) => {
				moves.push(`${i === id ? "kept" : i === found ? "found" : i} ${from} -> ${to}`);
				return (renamePath as (...a: unknown[]) => void)(i, from, to, ...rest);
			};
			vi.useFakeTimers();
			await renamedBySync(v, b, 28_000);
			expect(moves, "precondition: the pairing moved both inks' claims to the new name").toEqual([`kept ${OLD} -> ${NEW}`, `found ${OLD} -> ${NEW}`]);
			b.unload();
			// The leave as the app keeps it across the quit: moved with the pairing onto the new name (leaveFollowedOnto).
			v.local.set("handwriting-pdf-owed-leaves", JSON.stringify([{ id: found, path: NEW, from: id, had: ["f-0"], was: [OLD] }]));
			const c = session(v);
			const list = c.store.listIds.bind(c.store);
			const sign = order === "name order" ? 1 : -1;
			c.store.listIds = (async (prefix: string) =>
				[...(await list(prefix))].sort((x, y) => sign * (`${x}.json` < `${y}.json` ? -1 : `${x}.json` > `${y}.json` ? 1 : 0))) as typeof c.store.listIds;
			const renamed = await c.inkAt(NEW);
			await clock(c, 150_000);
			vi.useRealTimers();
			await c.drain();
			// After the wait the leave may run: the found ink then goes to the trash whole.
			const held = v.holding("f-0");
			const gone = v.page(foundFile) === "no file" && held.length > 0 && held.every((p) => p.includes("trash"));
			const end = { renamed, kept: v.page(file), found: gone ? "in the trash whole" : v.page(foundFile) };
			const row = `FOLLOWER-RELAUNCH ${order} | ${JSON.stringify(end)}`;
			console.info(row);
			expect({ renamed: end.renamed, kept: end.kept }, row).toEqual({ renamed: "ink [ink-0]", kept: `[ink-0] claims ${NEW}` });
			expect([`[f-0] claims ${NEW}`, "in the trash whole"], row).toContain(end.found);
		});
	}

	it("a relaunch in the wait with a found ink's leave of the new name owed: once the wait ends the leave runs, the found ink goes to the trash whole and the kept ink file claims the new name", async () => {
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		vi.useFakeTimers();
		await renamedBySync(v, s, 28_000);
		s.unload();
		const found = `${familyOf(id)}-2`;
		const foundFile = `${SYNCED_INK_FOLDER}/${found}.json`;
		const base = parsePage(v.adapter.files.get(file) as string, id).data;
		v.adapter.externalWrite(foundFile, serializePage({ ...base, pageId: found, strokes: [stroke(60, "f-0")], pdfPaths: [NEW] }));
		v.local.set("handwriting-pdf-owed-leaves", JSON.stringify([{ id: found, path: NEW, from: id, had: ["f-0"] }]));
		const c = session(v);
		await clock(c, 150_000);
		vi.useRealTimers();
		await c.drain();
		const held = v.holding("f-0");
		const end = {
			found: v.page(foundFile) === "no file" && held.length > 0 && held.every((p) => p.includes("trash")) ? "in the trash whole" : v.page(foundFile),
			kept: v.page(file),
		};
		const row = `LEAVE-AFTER-RESTORED-WAIT | ${JSON.stringify(end)} | files holding f-0 ${JSON.stringify(held)}`;
		console.info(row);
		expect(end, row).toEqual({ found: "in the trash whole", kept: `[ink-0] claims ${NEW}` });
	});

	it("a pairing that also moves an older name of the deleted file: nothing is written in the wait, and after it the ink file claims the new name only, written once", async () => {
		const OLDER = "Older.pdf";
		const { v, s, id, file, root } = await inked(SYNCED_INK_FOLDER);
		await s.close(root);
		const page = parsePage(v.adapter.files.get(file) as string, id).data;
		v.adapter.externalWrite(file, serializePage({ ...page, pdfPaths: [OLD, OLDER] }));
		s.unload();
		const b = session(v);
		atOldDelete(b, { renamedFrom: () => [{ path: OLDER, family: familyOf(id) }] });
		const moves: string[] = [];
		const renamePath = b.pdfStore.renamePath.bind(b.pdfStore);
		b.pdfStore.renamePath = (i: string, from: string, to: string, ...rest: unknown[]) => {
			if (i === id) moves.push(`${from} -> ${to}`);
			return (renamePath as (...a: unknown[]) => void)(i, from, to, ...rest);
		};
		const from = v.adapter.log.length;
		vi.useFakeTimers();
		await renamedBySync(v, b, 38_000);
		expect(moves, "precondition: the pairing moved both names to the new one").toEqual([`${OLD} -> ${NEW}`, `${OLDER} -> ${NEW}`]);
		const inWait = v.writesTo(file, from).length;
		await clock(b, 150_000);
		vi.useRealTimers();
		await b.drain();
		const writes = v.writesTo(file, from).length;
		const row = `OLDER-NAME-WAITS | writes in the wait: ${inWait} | ink file at the end: ${v.page(file)} | writes since the delete: ${writes}`;
		console.info(row);
		expect({ inWait, end: v.page(file), writes }, row).toEqual({ inWait: 0, end: `[ink-0] claims ${NEW}`, writes: 1 });
	});
});
