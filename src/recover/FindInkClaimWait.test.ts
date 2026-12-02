/** Find orphaned ink while a renamed PDF's claim write waits, the PDF open at its new name: its ink is not listed and Replace refuses. */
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
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { FIND_INK_RULE_WORDS, findInkOffPage, type FindInkAdapter, type FindInkLookups } from "./FindInk";
import { findInkLookups } from "./FindInkModal";
import { replaceHostFor } from "./ReplaceInkHost";
import { replaceRow } from "./ReplaceInk";

const OLD = "Old.pdf";
const NEW = "New.pdf";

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

/** One device's vault: its PDFs, its ink folder and its local storage. */
function vault() {
	const ink = SYNCED_INK_FOLDER;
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
	return { ink, adapter, files, local, stat, page, writesTo };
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
			getMarkdownFiles: () => [],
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
	installPdfHost.call(plugin, Notice, (m: string) => new Notice(m));
	plugin.onloadVaultEvents();
	plugin.attachPdfPendingDeletes();
	workspace.onLayoutReady(() => plugin.notePdfPathsListed());
	async function drain() {
		for (let i = 0; i < 5; i++) {
			await tick();
			await pdfStore.settle();
			await store.flush();
		}
	}
	/** The PDF opens in a pane that becomes the active one. */
	async function open(path: string) {
		expect(v.files.has(path), `precondition: ${path} exists in the vault`).toBe(true);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, forgetHistory() {}, idle: true };
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller);
		await store.flush();
		plugin.activeInkSurface = () => ({ kind: "pdf", controller });
		return { root, id: plugin.pdfIds.get(root) as string | undefined };
	}
	async function close(root: HTMLElement) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		const id = plugin.pdfIds.get(root) as string | undefined;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
		if (id) plugin.releasePdfId(id);
		await drain();
	}
	async function deleteFile(path: string) {
		v.files.delete(path);
		for (const handler of vaultOn.get("delete") ?? []) await handler(pdfFile(v, path));
	}
	async function createFile(path: string, bytes: Uint8Array) {
		v.files.set(path, bytes);
		for (const handler of vaultOn.get("create") ?? []) await handler(pdfFile(v, path));
	}
	function unload() {
		plugin.unloaded = true;
		pdfStore.cancelPendingDeletes();
	}
	return { store, pdfStore, plugin, open, close, deleteFile, createFile, drain, unload };
}

type Session = ReturnType<typeof session>;

/** The fake clock runs `ms` on; each retirement it started is waited for, and the store flushed. */
async function clock(s: Session, ms: number) {
	const seen = retirements.mock.results.length;
	await vi.advanceTimersByTimeAsync(ms);
	for (let i = 0; i < 10; i++) {
		const n = retirements.mock.results.length;
		await Promise.allSettled(retirements.mock.results.slice(seen).map((r) => r.value as Promise<void>));
		await vi.advanceTimersByTimeAsync(0);
		await s.store.flush();
		if (retirements.mock.results.length === n) break;
	}
}

/** The list's census is ready and nothing else holds an id. */
function listReady(plugin: any) {
	plugin.pageIdWatchReady = true;
	plugin.pendingRecycle ??= new Map();
	plugin.declaimTimers ??= new Map();
	plugin.pageIds ??= { idsOf: () => [], owner: () => undefined };
	plugin.settings ??= {};
	plugin.settings.partDoneFollows ??= {};
}

function listAdapter(v: Vault): FindInkAdapter {
	return {
		exists: (p) => v.adapter.exists(p),
		list: (p) => v.adapter.list(p),
		stat: async (p) => {
			const st = await v.adapter.stat(p);
			return st ? { mtime: st.mtime, size: st.size } : null;
		},
		read: (p) => v.adapter.read(p),
	};
}

/** A PDF's ink saved on its old name, renamed by a sync (a delete, then a create 2 s later), 38 s on; `relaunch` quits and starts again in the wait. */
async function inTheWait(relaunch: boolean) {
	const v = vault();
	v.files.set(OLD, doc("notes"));
	let s = session(v);
	const first = await s.open(OLD);
	expect(first.id, "precondition: the PDF opened on an ink id").toBeDefined();
	const id = first.id!;
	const file = `${v.ink}/${id}.json`;
	s.pdfStore.replaceAll(id, [stroke(10, "ink-0")]);
	await s.store.flush();
	await s.close(first.root);
	expect(v.page(file), "precondition: the ink file after the stroke").toBe(`[ink-0] claims ${OLD}`);
	vi.useFakeTimers();
	await s.deleteFile(OLD);
	await clock(s, 2_000);
	await s.createFile(NEW, doc("notes"));
	await clock(s, 38_000);
	if (relaunch) {
		s.unload();
		s = session(v);
		await clock(s, 12_000);
	}
	const opened = await s.open(NEW);
	expect(opened.id, "precondition: the new name opens on the same ink").toBe(id);
	const waits = (s.pdfStore as unknown as { claimWaits: Map<string, unknown> }).claimWaits;
	expect(waits.has(id), "precondition: the claim write of the pairing waits").toBe(true);
	expect(s.pdfStore.restoredClaimWaits(id), "precondition: the wait was restored at launch, or not").toBe(relaunch);
	expect(v.page(file), "precondition: in the wait the ink file still claims the old name").toBe(`[ink-0] claims ${OLD}`);
	listReady(s.plugin);
	return { v, s, id, file };
}

/** The list's rows for `id`, Replace on the row the list makes when it does not see a wait, and the ink file after. */
async function listThenReplace(v: Vault, s: Session, id: string, file: string) {
	const look: FindInkLookups = findInkLookups(s.plugin);
	const listed = (await findInkOffPage(listAdapter(v), s.store.inkFolders(), look)).rows.filter((r) => r.pageId === id);
	const blind = await findInkOffPage(listAdapter(v), s.store.inkFolders(), { ...look, pending: undefined });
	const row = blind.rows.find((r) => r.pageId === id && r.kind === "live");
	expect(row, "precondition: with no wait seen, the list makes a row of the live ink").toBeDefined();
	expect(row!.pdfGone, "precondition: that row reads the PDF as gone").toBe(true);
	const from = v.adapter.log.length;
	const result = await replaceRow(row!, replaceHostFor(s.plugin, findInkLookups(s.plugin)));
	return {
		listed: listed.map((r) => `${r.kind} ${r.where}`),
		replace: result.replaced ? "written" : result.reason,
		writes: v.writesTo(file, from).length,
		file: v.page(file),
	};
}

describe("Find orphaned ink while a renamed PDF's claim write waits", () => {
	it("in the wait and after a relaunch in it: the open PDF's ink is not listed, Replace refuses, the file keeps its claim; after the wait it claims the new name", async () => {
		const live = await inTheWait(false);
		const during = await listThenReplace(live.v, live.s, live.id, live.file);
		await clock(live.s, 150_000);
		vi.useRealTimers();
		await live.s.drain();
		const ended = (await findInkOffPage(listAdapter(live.v), live.s.store.inkFolders(), findInkLookups(live.s.plugin))).rows.filter((r) => r.pageId === live.id);
		const after = { listed: ended.map((r) => `${r.kind} ${r.where}`), file: live.v.page(live.file) };

		const back = await inTheWait(true);
		const relaunched = await listThenReplace(back.v, back.s, back.id, back.file);
		vi.useRealTimers();

		const row = `CLAIM-WAIT | in the wait: ${JSON.stringify(during)} | after the wait: ${JSON.stringify(after)} | relaunched in the wait: ${JSON.stringify(relaunched)}`;
		console.info(row);
		const held = { listed: [], replace: FIND_INK_RULE_WORDS.moving, writes: 0, file: `[ink-0] claims ${OLD}` };
		expect(during, `in the wait (${row})`).toEqual(held);
		expect(relaunched, `relaunched in the wait (${row})`).toEqual(held);
		expect(after, `after the wait (${row})`).toEqual({ listed: [], file: `[ink-0] claims ${NEW}` });
	});
});
