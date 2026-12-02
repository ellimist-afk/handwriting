/** A PDF moved by a sync; ink drawn and saved on its new name; another device's older save takes the ink file, naming the old name; the ink is read again. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			notices.push(String(message));
		}
	},
}));

import HandwritingPlugin from "../main";
import { TFile, Notice } from "obsidian";
import pluginSettingsSource from "../settings/PluginSettings.ts?raw";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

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
	notices.length = 0;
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
	/** Every place on this device that holds `strokeId`: any file the adapter has, any folder, and local storage. */
	function anywhere(strokeId: string): string[] {
		const needle = JSON.stringify(strokeId);
		const out: string[] = [];
		for (const [p, text] of adapter.files) if (typeof text === "string" && text.includes(needle)) out.push(p);
		for (const [k, value] of local) if (JSON.stringify(value ?? null).includes(needle)) out.push(`local:${k}`);
		return out.sort();
	}
	/** The strokes and the names one ink file holds. */
	function page(file: string): string {
		const text = adapter.files.get(file);
		if (text === undefined) return "no file";
		const data = parsePage(text, file).data;
		return `[${data.strokes.map((s) => s.id).join(",")}] claims ${[...(data.pdfPaths ?? [])].sort().join(" + ") || "no name"}`;
	}
	return { ink, adapter, files, local, stat, anywhere, page };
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
	/** The pane closes as main.ts closes one. */
	async function close(root: HTMLElement) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		const id = plugin.pdfIds.get(root) as string | undefined;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
		if (id) plugin.releasePdfId(id);
		await drain();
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
	return { store, pdfStore, plugin, open, close, draw, deleteFile, createFile, drain };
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

/** A sync move of `from` to `to`: a delete, a create of the same bytes 2 s later, then `ms` more. */
async function syncMove(s: Session, from: string, to: string, ms: number) {
	await s.deleteFile(from);
	await clock(s, 2_000);
	await s.createFile(to, doc("notes"));
	await clock(s, ms);
}

/** Ink-0 saved on OLD and closed in a first session: the vault, the session, the ink file's path. */
async function inkedOld() {
	const v = vault(SYNCED_INK_FOLDER);
	v.files.set(OLD, doc("notes"));
	const s = session(v);
	const o = await s.open(OLD);
	const id = o.id ?? "no id";
	const file = `${SYNCED_INK_FOLDER}/${id}.json`;
	s.draw(id, stroke(10, "ink-0"));
	await s.store.flush();
	await s.close(o.root);
	return { v, s, id, file, live: file.slice(SYNCED_INK_FOLDER.length + 1) };
}

/** Another device's save from before this device's stroke: ink-0 and its own ink-2, naming the old name. */
function olderSaveFromAnotherDevice(v: Vault, file: string) {
	const page = JSON.parse(v.adapter.files.get(file)!) as { strokes: InkStroke[]; pdfPaths?: string[] };
	const first = page.strokes.find((s) => s.id === "ink-0")!;
	page.strokes = [first, { ...first, id: "ink-2" }];
	page.pdfPaths = [OLD];
	v.adapter.files.set(file, JSON.stringify(page));
}

/** The same older save, with ink-0 erased on that device: only its own ink-2, naming the old name. */
function olderSaveThatErased(v: Vault, file: string) {
	olderSaveFromAnotherDevice(v, file);
	const page = JSON.parse(v.adapter.files.get(file)!) as { strokes: InkStroke[] };
	page.strokes = page.strokes.filter((s) => s.id !== "ink-0");
	v.adapter.files.set(file, JSON.stringify(page));
}

const held = (s: Session, id: string) => s.pdfStore.strokes(id).map((x) => x.id);

/**
 * Ink-0 on OLD; a sync moves OLD to NEW; NEW opened in a pane, `waitOn`: inside the claim move's wait, else after it;
 * ink-1 drawn and its save landed; another device's older save replaces the ink file; the ink of the id read again.
 */
async function road(label: string, waitOn: boolean, theirSave = olderSaveFromAnotherDevice) {
	const { v, s, id, file, live } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, NEW, 28_000);
	// The control runs the clock on, 10 s at a time, until the wait is over (at most 600 s after the create).
	let sinceCreate = 28_000;
	const waitAt28s = s.pdfStore.claimWaiting(id);
	while (!waitOn && s.pdfStore.claimWaiting(id) && sinceCreate < 600_000) {
		await clock(s, 10_000);
		sinceCreate += 10_000;
	}
	const waitOffBy = waitOn ? "not run on" : s.pdfStore.claimWaiting(id) ? "still on at 600 s" : `${sinceCreate / 1000} s after the create`;
	const waitAtOpen = s.pdfStore.claimWaiting(id);
	const pane = await s.open(NEW);
	s.draw(id, stroke(30, "ink-1"));
	await s.store.flush();
	const atSave = { file: v.page(file), saveOut: s.store.hasQueuedWrite(id), readOut: s.pdfStore.readOut(id), wait: s.pdfStore.claimWaiting(id), held: held(s, id) };
	theirSave(v, file);
	const replaced = v.page(file);
	// The read again, as an open or a re-identification of the id asks it; no clock runs between the replace and it.
	await s.pdfStore.ensureLoaded(id);
	const atRead = { held: held(s, id), kept: v.anywhere("ink-1"), wait: s.pdfStore.claimWaiting(id), file: v.page(file) };
	const ink1 = atRead.held.includes("ink-1") ? "in record" : atRead.kept.length > 0 ? "kept copy" : "lost";
	// The live-reload poll's steps for a PDF a pane shows.
	const changed = await s.store.externallyChanged(id);
	const adoption = !changed ? "not seen changed" : s.store.hasQueuedWrite(id) ? "save out" : (await s.pdfStore.adoptExternal(id, () => !s.store.hasQueuedWrite(id))).outcome;
	const atPoll = { adoption, held: held(s, id), kept: v.anywhere("ink-1") };
	await clock(s, 150_000);
	const atWaitEnd = { wait: s.pdfStore.claimWaiting(id), held: held(s, id), file: v.page(file), kept: v.anywhere("ink-1") };
	await s.close(pane.root);
	vi.useRealTimers();
	await s.drain();
	const end = { file: v.page(file), kept: v.anywhere("ink-1"), said: [...notices] };
	const seen = { paneId: pane.id === id ? "same id" : String(pane.id), waitAt28s, waitOffBy, waitAtOpen, atSave, replaced, atRead, ink1, atPoll, atWaitEnd, end, live };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

/** What each road must have reached before its read again means anything. */
function reached(seen: Awaited<ReturnType<typeof road>>) {
	return {
		paneId: seen.paneId,
		waitAtOpen: seen.waitAtOpen,
		waitAtSave: seen.atSave.wait,
		saveOut: seen.atSave.saveOut,
		readOut: seen.atSave.readOut,
		savedInk: seen.atSave.file.split(" ")[0],
		replaced: seen.replaced,
	};
}

/** Where a road ends: the poll's answer, what the record holds once the wait is over, the ink file's strokes, and whether a conflict copy holds ink-1. */
function ended(seen: Awaited<ReturnType<typeof road>>) {
	return {
		adoption: seen.atPoll.adoption,
		held: seen.atWaitEnd.held,
		strokes: seen.end.file.split(" ")[0],
		copy: seen.end.kept.some((p) => p.includes("conflict")),
	};
}

/** Another device's next save: ink-0, its ink-2 and ink-3, naming the old name. */
function nextSaveFromAnotherDevice(v: Vault, file: string) {
	olderSaveFromAnotherDevice(v, file);
	const page = JSON.parse(v.adapter.files.get(file)!) as { strokes: InkStroke[] };
	const first = page.strokes.find((s) => s.id === "ink-0")!;
	page.strokes = [...page.strokes, { ...first, id: "ink-3" }];
	v.adapter.files.set(file, JSON.stringify(page));
}

/**
 * Ink-0 on OLD; a sync moves OLD to NEW; NEW opened inside the claim move's wait; another device's save lands and the
 * ink is read again, but that device's next save is mid-sync when the read runs, so the record is locked; ink-1 is
 * drawn under the lock; the next save lands whole; the live-reload poll re-reads the locked record of a shown PDF.
 */
async function lockRoad(label: string) {
	const { v, s, id, file } = await inkedOld();
	vi.useFakeTimers();
	await syncMove(s, OLD, NEW, 28_000);
	const pane = await s.open(NEW);
	const store = s.pdfStore as never as { claimWaits: Map<string, { stamp: string }> };
	const pairing = store.claimWaits.get(id)?.stamp;
	olderSaveFromAnotherDevice(v, file);
	const first = v.page(file);
	const half = (() => {
		const sound = v.adapter.files.get(file)!;
		nextSaveFromAnotherDevice(v, file);
		const next = v.adapter.files.get(file)!;
		v.adapter.files.set(file, sound);
		return { next, damaged: next.slice(0, Math.floor(next.length / 2)) };
	})();
	// The next save starts to land between the wait's look at the file and the read of it.
	const proto = PdfInkStore.prototype as never as { fileLook(...a: unknown[]): Promise<unknown> };
	const look = proto.fileLook;
	let armed = true;
	vi.spyOn(proto, "fileLook").mockImplementation(async function (this: unknown, ...a: unknown[]) {
		const out = await look.apply(this, a);
		if (armed) {
			armed = false;
			v.adapter.files.set(file, half.damaged);
		}
		return out;
	});
	await s.pdfStore.ensureLoaded(id);
	s.draw(id, stroke(30, "ink-1"));
	await s.drain();
	const underLock = {
		wait: s.pdfStore.claimWaiting(id),
		ready: s.pdfStore.inkReady(id),
		owed: s.pdfStore.lockedWithUnsavedInk().includes(id),
		held: held(s, id).includes("ink-1"),
		savedSincePairing: s.store.knownHash.get(id) !== pairing,
	};
	v.adapter.files.set(file, half.next);
	const replaced = v.page(file);
	// The poll's steps for a shown PDF whose record is locked (PluginOnloadReload).
	const changed = await s.store.externallyChanged(id);
	const reread = s.pdfStore.inkReady(id) === false ? await s.pdfStore.reloadExternal(id) : "not locked";
	await s.drain();
	const kept = v.anywhere("ink-1");
	const atRead = { reread, held: held(s, id), file: v.page(file), kept, wait: s.pdfStore.claimWaiting(id), ready: s.pdfStore.inkReady(id) };
	const inFile = atRead.file.startsWith("[") && atRead.file.includes("ink-1");
	const copy = kept.some((p) => p !== file && !p.startsWith("local:"));
	const ink1 = atRead.held.includes("ink-1") && inFile ? "in record and saved" : copy ? "kept copy" : atRead.held.includes("ink-1") ? "in record, not saved" : "lost";
	await clock(s, 150_000);
	await s.close(pane.root);
	vi.useRealTimers();
	await s.drain();
	const end = { file: v.page(file), kept: v.anywhere("ink-1"), said: [...notices] };
	const seen = { paneId: pane.id === id ? "same id" : String(pane.id), first, underLock, replaced, changed, atRead, ink1, end };
	console.info(`CELL ${label} | ${JSON.stringify(seen)}`);
	return seen;
}

describe("a PDF moved by a sync, the ink read again inside the claim move's wait while another device's save is mid-sync so the record is locked, ink drawn under the lock, then that save whole and the poll's re-read", () => {
	it("the stroke drawn under the lock is in the record and saved, or kept in a copy", async () => {
		const seen = await lockRoad("LOCK-WAIT-ON");
		expect({ paneId: seen.paneId, first: seen.first, underLock: seen.underLock, replaced: seen.replaced, changed: seen.changed }, "precondition: the wait on, the record locked with ink-1 owed and nothing saved here since the pairing, the file then whole, the poll sees it").toEqual({
			paneId: "same id",
			first: `[ink-0,ink-2] claims ${OLD}`,
			underLock: { wait: true, ready: false, owed: true, held: true, savedSincePairing: false },
			replaced: `[ink-0,ink-2,ink-3] claims ${OLD}`,
			changed: true,
		});
		expect(["in record and saved", "kept copy"], "the stroke drawn under the lock, right after the poll's re-read").toContain(seen.ink1);
		expect(seen.end.kept.length, "the stroke drawn under the lock, once the wait is over and the pane closed").toBeGreaterThan(0);
	});
});

describe("a PDF moved by a sync, ink drawn and saved on its new name, then another device's older save of its ink file naming the old name, and the ink read again", () => {
	it("inside the claim move's wait: the stroke drawn and saved here is still held or kept in a copy after the read", async () => {
		const seen = await road("WAIT-ON", true);
		expect(reached(seen), "precondition: the wait on at the open and at the save, the save landed, no read or save out, the file replaced").toEqual({
			paneId: "same id",
			waitAtOpen: true,
			waitAtSave: true,
			saveOut: false,
			readOut: false,
			savedInk: "[ink-0,ink-1]",
			replaced: `[ink-0,ink-2] claims ${OLD}`,
		});
		expect(seen.ink1, "the stroke drawn and saved here, right after the read again").not.toBe("lost");
	});

	it("control, the wait over before the open: the stroke drawn and saved here is still held or kept in a copy after the read", async () => {
		const seen = await road("WAIT-OFF", false);
		expect(reached(seen), "precondition: no wait at the open or the save, the save landed, no read or save out, the file replaced").toEqual({
			paneId: "same id",
			waitAtOpen: false,
			waitAtSave: false,
			saveOut: false,
			readOut: false,
			savedInk: "[ink-0,ink-1]",
			replaced: `[ink-0,ink-2] claims ${OLD}`,
		});
		expect(seen.ink1, "the stroke drawn and saved here, right after the read again").not.toBe("lost");
	});

	it("inside the claim move's wait, then the poll and the wait's end: the other device's file is taken and the stroke drawn here kept in a conflict copy, as with the wait over", async () => {
		const on = await road("WAIT-ON-END", true);
		const off = await road("WAIT-OFF-END", false);
		expect([reached(on).waitAtSave, reached(off).waitAtSave, on.replaced, off.replaced], "precondition: the wait on, then over, at the save; the file replaced").toEqual([
			true,
			false,
			`[ink-0,ink-2] claims ${OLD}`,
			`[ink-0,ink-2] claims ${OLD}`,
		]);
		expect(ended(on), "where the road ends, against the road with the wait over").toEqual(ended(off));
		expect(ended(on), "where the road ends").toEqual({ adoption: "adopted", held: ["ink-0", "ink-2"], strokes: "[ink-0,ink-2]", copy: true });
	});

	it("inside the claim move's wait, another device's save erased a stroke: once the poll and the wait are over it is in neither the record nor the ink file, as with the wait over", async () => {
		const on = await road("WAIT-ON-ERASED", true, olderSaveThatErased);
		const off = await road("WAIT-OFF-ERASED", false, olderSaveThatErased);
		expect([reached(on).waitAtSave, reached(off).waitAtSave, on.replaced, off.replaced], "precondition: the wait on, then over, at the save; the file replaced by a save without ink-0").toEqual([
			true,
			false,
			`[ink-2] claims ${OLD}`,
			`[ink-2] claims ${OLD}`,
		]);
		expect({ held: on.atWaitEnd.held.includes("ink-0"), file: on.end.file.includes("ink-0") }, "the stroke the other device erased").toEqual({ held: false, file: false });
		expect(ended(on), "where the road ends, against the road with the wait over").toEqual(ended(off));
	});
});
