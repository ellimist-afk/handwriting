import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	return { ...actual, Notice };
});

import HandwritingPlugin from "../main";
import { TFile, Notice } from "obsidian";
import pluginSettingsSource from "../settings/PluginSettings.ts?raw";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { parsePage, READ_SCHEMA_VERSION, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const NOT_IDENTIFIED = "Handwriting: could not identify this PDF - ink is disabled for it. Reopening the file retries.";
const CARRIED_NOTICE = "Handwriting: this PDF changed on disk. Your ink was carried over to its new version.";
const INK = ".handwriting";
const OWED_KEY = "handwriting-pdf-owed-leaves";
const LISTING_FAILED = /^could not list the ink folder /;

function refusedAsDesigned(there: { id: string | undefined; failed: boolean; error: unknown }) {
	expect(there.failed, "precondition: the open was refused").toBe(true);
	expect(there.error, "the open was refused by something other than an error").toBeInstanceOf(Error);
	expect((there.error as Error).message, "the open was refused by another error than the failed listing's").toMatch(LISTING_FAILED);
	expect(there.id, "a refused open gave the pane an ink id").toBeUndefined();
}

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

function doc(tag: string): Uint8Array {
	return new TextEncoder().encode(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\n` + "x".repeat(5000) + "\n%%EOF\n");
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	shown.length = 0;
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Vault = ReturnType<typeof vault>;

type Host = "desktop" | "mobile";

function vault(host: Host = "desktop") {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const failing = { left: 0, calls: 0 };
	const absent: string[] = [];
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		const files = inFolder(folder);
		if (files.length === 0 && !adapter.dirs.has(folder)) {
			absent.push(folder);
			if (host === "mobile") throw new Error(`could not open folder ${folder}`);
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		if (folder === INK) {
			failing.calls++;
			if (failing.left > 0) {
				failing.left--;
				if (host === "mobile") throw new Error(`could not stat ${folder}/pdf-sync.json.tmp`);
				throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${folder}/pdf-sync.json.tmp'`), { code: "ENOENT" });
			}
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	adapter.exists = async (p: string) => (await exists(p)) || inFolder(p).length > 0;
	const files = new Map<string, Uint8Array>();
	const local = new Map<string, unknown>();
	function sidecar(id: string) {
		const bytes = adapter.files.get(`${INK}/${id}.json`);
		return bytes === undefined ? undefined : parsePage(bytes, id).data;
	}
	function trashInk(): string[][] {
		return [...adapter.files.entries()]
			.filter(([p]) => p.includes("/trash/"))
			.map(([p, bytes]) => parsePage(bytes, p).data.strokes.map((s) => s.id))
			.sort();
	}
	function listingFails(n: number) {
		failing.left = n;
	}
	function listingWorks() {
		failing.left = 0;
	}
	function claims(): Record<string, string[]> {
		const out: Record<string, string[]> = {};
		for (const [p, bytes] of adapter.files) {
			const n = p.slice(INK.length + 1);
			if (!p.startsWith(INK + "/") || n.includes("/") || !n.endsWith(".json")) continue;
			out[n] = [...(parsePage(bytes, n).data.pdfPaths ?? [])].sort();
		}
		return out;
	}
	function trashed(path: string, id: string) {
		files.delete(path);
		adapter.files.set(`${INK}/trash/${id}-5000000.json`, adapter.files.get(`${INK}/${id}.json`)!);
		adapter.files.delete(`${INK}/${id}.json`);
	}
	return { adapter, files, local, sidecar, trashInk, listingFails, listingWorks, failing, absent, claims, trashed };
}

function pdfFile(path: string) {
	return Object.assign(new TFile(), {
		path,
		extension: path.split(".").pop(),
		name: path.split("/").pop(),
		basename: path.replace(/\.[^.]+$/, ""),
	});
}

function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never);
	const pdfStore = new PdfInkStore();
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const app = {
		vault: {
			adapter: v.adapter,
			getFiles: () => [...v.files.entries()].map(([path, bytes]) => ({ path, extension: "pdf", stat: { size: bytes.length } })),
			readBinary: async (file: { path: string }) => {
				const bytes = v.files.get(file.path);
				if (!bytes) throw new Error(`no file at ${file.path}`);
				return bytes.slice().buffer;
			},
			getFileByPath: (p: string) => (v.files.has(p) ? { path: p, extension: "pdf" } : null),
			on: (name: string, handler: (...a: unknown[]) => unknown) => {
				vaultOn.set(name, [...(vaultOn.get(name) ?? []), handler]);
				return {};
			},
		},
		workspace: { layoutReady: true, onLayoutReady: (f: () => void) => f() },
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
	async function open(path: string) {
		expect(v.files.has(path), `precondition: ${path} exists in the vault`).toBe(true);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, idle: true };
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		let failed = false;
		let error: unknown;
		await plugin.resolvePdfId({ view: { file: { path } } }, root, controller).catch((e: unknown) => {
			failed = true;
			error = e;
			new Notice(NOT_IDENTIFIED);
		});
		await store.flush();
		return { root, id: plugin.pdfIds.get(root) as string | undefined, failed, error };
	}
	function close(root: HTMLElement) {
		(root as unknown as { isConnected: boolean }).isConnected = false;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
	}
	function draw(id: string, s: InkStroke) {
		pdfStore.replaceAll(id, [...pdfStore.strokes(id), s]);
	}
	async function deleteFile(path: string) {
		v.files.delete(path);
		await plugin.onFileDeleted(pdfFile(path));
	}
	async function createFile(path: string, bytes: Uint8Array) {
		v.files.set(path, bytes);
		for (const handler of vaultOn.get("create") ?? []) await handler(pdfFile(path));
	}
	async function renameFile(from: string, to: string) {
		const bytes = v.files.get(from);
		expect(bytes, `precondition: ${from} exists before the rename`).toBeDefined();
		v.files.delete(from);
		v.files.set(to, bytes!);
		for (const handler of vaultOn.get("rename") ?? []) await handler(pdfFile(to), from);
		await Promise.all(moves.splice(0));
		await store.flush();
	}
	async function inkAt(path: string): Promise<{ id: string | undefined; strokes: string[]; failed: boolean; error: unknown }> {
		const o = await open(path);
		const strokes = o.id === undefined ? [] : pdfStore.strokes(o.id).map((x) => x.id);
		close(o.root);
		return { id: o.id, strokes, failed: o.failed, error: o.error };
	}
	return { app, store, pdfStore, plugin, open, close, draw, deleteFile, createFile, renameFile, inkAt };
}

type Session = ReturnType<typeof session>;

async function inkOn(s: Session, path: string, strokeId: string, x = 10): Promise<string> {
	const o = await s.open(path);
	expect(o.id, `precondition: ${path} opened on an ink id`).toBeDefined();
	s.draw(o.id!, stroke(x, strokeId));
	await s.store.flush();
	s.close(o.root);
	return o.id!;
}

async function twoInkedCopies(v: Vault) {
	v.files.set("A.pdf", doc("template"));
	v.files.set("B.pdf", doc("template"));
	const first = session(v);
	const a = await inkOn(first, "A.pdf", "on-a");
	const b = await inkOn(first, "B.pdf", "on-b", 40);
	expect(b, "precondition: the two copies share one ink id").not.toBe(a);
	return { a, b };
}

async function settleGrace(s: Session) {
	await vi.advanceTimersByTimeAsync(10_001);
	await s.store.flush();
}

describe("the ink folder's listing fails at an open", () => {
	it("once: the copy opens on its own ink, with no notice, and the other copy's ink file does not take its name", async () => {
		const v = vault();
		const { a, b } = await twoInkedCopies(v);
		const s = session(v);
		v.listingFails(1);
		shown.length = 0;
		const there = await s.inkAt("B.pdf");
		expect(v.failing.left, "precondition: the listing failed at the open").toBe(0);
		expect(there.failed, "a listing that failed once made the open fail").toBe(false);
		expect(shown, "a listing that failed once showed a notice").toEqual([]);
		expect(there.id, "the copy opened on another ink than its own").toBe(b);
		expect(there.strokes, "the copy opened without its own stroke, or with the other copy's").toEqual(["on-b"]);
		expect(v.sidecar(a)?.pdfPaths ?? [], "the other copy's ink file took the copy's name").not.toContain("B.pdf");
		expect((await session(v).inkAt("A.pdf")).strokes, "the other copy lost its ink").toEqual(["on-a"]);
	});

	it("again and again: the copy whose ink is the family's second opens on it, found by name, with no notice, never on the other copy's ink, and keeps it once the listing works", async () => {
		const v = vault();
		const { a, b } = await twoInkedCopies(v);
		const s = session(v);
		v.listingFails(Infinity);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await s.inkAt("B.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.strokes, "the copy opened wearing the other copy's stroke").not.toContain("on-a");
		expect(there.failed, "a listing that keeps failing made the open of a copy whose ink claims it fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a copy whose ink claims it").toEqual([]);
		expect(there.id, "the copy opened on another ink than its own").toBe(b);
		expect(there.strokes, "the copy opened without its own stroke").toEqual(["on-b"]);
		expect(v.sidecar(a)?.pdfPaths ?? [], "the other copy's ink file took the copy's name").not.toContain("B.pdf");
		v.listingWorks();
		const again = await s.inkAt("B.pdf");
		expect(again.id, "opened again with the listing working, the copy opened on another ink than its own").toBe(b);
		expect(again.strokes, "opened again with the listing working, the copy opened without its own stroke").toEqual(["on-b"]);
		expect(v.sidecar(a)?.pdfPaths ?? [], "the other copy's ink file took the copy's name").not.toContain("B.pdf");
	});

	it("once, the copy's ink past a gap in the family (its second gone to the trash): it opens on its own ink, with no notice", async () => {
		const v = vault();
		v.files.set("A.pdf", doc("template"));
		v.files.set("X.pdf", doc("template"));
		v.files.set("B.pdf", doc("template"));
		const first = session(v);
		const a = await inkOn(first, "A.pdf", "on-a");
		const x = await inkOn(first, "X.pdf", "on-x", 25);
		const b = await inkOn(first, "B.pdf", "on-b", 40);
		expect([x, b], "precondition: the copies took the second and third ids").toEqual([`${a}-2`, `${a}-3`]);
		v.trashed("X.pdf", x);
		const s = session(v);
		v.listingFails(1);
		shown.length = 0;
		const there = await s.inkAt("B.pdf");
		expect(v.failing.left, "precondition: the listing failed at the open").toBe(0);
		expect(there.failed, "a listing that failed once made the open of a copy past a gap fail").toBe(false);
		expect(shown, "a listing that failed once showed a notice for a copy past a gap").toEqual([]);
		expect(there.id, "past the gap, the copy opened on another ink than its own").toBe(b);
		expect(there.strokes, "past the gap, the copy opened without its own stroke, or with another's").toEqual(["on-b"]);
		expect(v.sidecar(a)?.pdfPaths ?? [], "the family's first took the copy's name").not.toContain("B.pdf");
		expect(v.sidecar(x), "the trashed ink came back out of the trash").toBeUndefined();
	});
});

describe.each(["desktop", "mobile"] as const)("the ink folder's listing keeps failing, on the %s host", (host) => {
	it("a PDF whose own ink is the family's first: it still opens on that ink, with no notice", async () => {
		const v = vault(host);
		const { a } = await twoInkedCopies(v);
		const s = session(v);
		v.listingFails(Infinity);
		shown.length = 0;
		const there = await s.inkAt("A.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(0);
		expect(there.failed, "a listing that keeps failing made the open of the family's first fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for the family's first").toEqual([]);
		expect(there.id, "the family's first opened on another ink than its own").toBe(a);
		expect(there.strokes, "the family's first opened without its own stroke, or with the other copy's").toEqual(["on-a"]);
		v.listingWorks();
		expect((await s.inkAt("A.pdf")).id, "opened again with the listing working, it opened on another ink than its own").toBe(a);
	});

	it("a family with a gap (its second ink gone to the trash, its third claiming this PDF): it opens on the third, or says it could not identify the PDF, never on a fresh second", async () => {
		const v = vault(host);
		v.files.set("A.pdf", doc("template"));
		v.files.set("X.pdf", doc("template"));
		v.files.set("B.pdf", doc("template"));
		const first = session(v);
		const a = await inkOn(first, "A.pdf", "on-a");
		const x = await inkOn(first, "X.pdf", "on-x", 25);
		const b = await inkOn(first, "B.pdf", "on-b", 40);
		expect([x, b], "precondition: the copies took the second and third ids").toEqual([`${a}-2`, `${a}-3`]);
		v.trashed("X.pdf", x);
		v.listingFails(Infinity);
		shown.length = 0;
		const s = session(v);
		const before = v.claims();
		const there = await s.inkAt("B.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(0);
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
			expect(v.claims(), "a refused open changed an ink file's claims").toEqual(before);
		} else {
			expect(there.id, "past the gap, the copy opened on another ink than its own").toBe(b);
			expect(there.strokes, "past the gap, the copy opened without its own stroke").toEqual(["on-b"]);
		}
		expect(v.sidecar(x)?.pdfPaths ?? [], "a fresh second ink file took the copy's name").not.toContain("B.pdf");
		expect(v.sidecar(a)?.pdfPaths ?? [], "the family's first took the copy's name").not.toContain("B.pdf");
		v.listingWorks();
		const again = await session(v).inkAt("B.pdf");
		expect(again.id, "once the listing works, the copy opened on another ink than its own").toBe(b);
		expect(again.strokes, "once the listing works, the copy opened without its own stroke").toEqual(["on-b"]);
	});

	it("an inked PDF with no copy of the same bytes opens on its own ink, with no notice, also after the next launch", async () => {
		const v = vault(host);
		v.files.set("Lone.pdf", doc("lone"));
		const own = await inkOn(session(v), "Lone.pdf", "on-lone");
		v.listingFails(Infinity);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await session(v).inkAt("Lone.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.failed, "a listing that keeps failing made the open fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a PDF with no copy").toEqual([]);
		expect(there.id, "the PDF opened on another ink than its own").toBe(own);
		expect(there.strokes, "the PDF opened without its own stroke").toEqual(["on-lone"]);
		const again = await session(v).inkAt("Lone.pdf");
		expect(shown, "after the next launch, a listing that keeps failing showed a notice").toEqual([]);
		expect(again.strokes, "after the next launch, the PDF opened without its own stroke").toEqual(["on-lone"]);
	});

	it("a lone PDF whose ink is the family's second, the family's own file in the trash: it opens on that ink or blank, never on the trashed ink, with no notice, and keeps its ink once the listing works", async () => {
		const v = vault(host);
		v.files.set("A.pdf", doc("template"));
		v.files.set("X.pdf", doc("template"));
		const first = session(v);
		const a = await inkOn(first, "A.pdf", "on-a");
		const x = await inkOn(first, "X.pdf", "on-x", 25);
		expect(x, "precondition: X took the family's second id").toBe(`${a}-2`);
		v.trashed("A.pdf", a);
		v.listingFails(Infinity);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await session(v).inkAt("X.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.failed, "a listing that keeps failing made the open of a PDF with no copy fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a PDF with no copy").toEqual([]);
		expect(there.strokes, "the PDF opened wearing the trashed ink of the deleted copy").not.toContain("on-a");
		if (there.id === x) expect(there.strokes, "on its own ink, the PDF opened without its own stroke").toEqual(["on-x"]);
		else expect(there.strokes, "opened blank, the PDF showed strokes").toEqual([]);
		expect(v.sidecar(a), "the trashed ink came back out of the trash").toBeUndefined();
		v.listingWorks();
		const again = await session(v).inkAt("X.pdf");
		expect(again.id, "once the listing works, the PDF opened on another ink than its own").toBe(x);
		expect(again.strokes, "once the listing works, the PDF opened without its own stroke").toEqual(["on-x"]);
	});

	it("a PDF with no ink yet, the ink folder holding another document's ink: it opens blank, takes a stroke, and keeps it once the listing works", async () => {
		const v = vault(host);
		v.files.set("Other.pdf", doc("other"));
		v.files.set("Fresh.pdf", doc("fresh"));
		await inkOn(session(v), "Other.pdf", "on-other");
		v.listingFails(Infinity);
		shown.length = 0;
		const s = session(v);
		const calls = v.failing.calls;
		const o = await s.open("Fresh.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(o.failed, "a listing that keeps failing made the open fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a PDF with no ink and no copy").toEqual([]);
		expect(o.id, "the PDF opened with no ink id to take a stroke").toBeDefined();
		expect(s.pdfStore.strokes(o.id!), "the PDF opened wearing another document's ink").toEqual([]);
		s.draw(o.id!, stroke(10, "on-fresh"));
		await s.store.flush();
		s.close(o.root);
		v.listingWorks();
		const later = session(v);
		expect((await later.inkAt("Fresh.pdf")).strokes, "once the listing works, the PDF lost its stroke").toEqual(["on-fresh"]);
		expect((await later.inkAt("Other.pdf")).strokes, "the other document lost its ink").toEqual(["on-other"]);
	});

	it.each([
		["renamed while Obsidian was closed, its ink still claiming the old name", "renamed"],
		["whose ink file claims no path, as one written before claims were kept", "claimless"],
	] as const)("a PDF with no copy of the same bytes, %s, opened in the next session: it opens on its own ink, with no notice, and keeps it once the listing works", async (_label, how) => {
		const v = vault(host);
		v.files.set("Paper.pdf", doc("paper"));
		v.files.set("Other.pdf", doc("pap3r"));
		expect(v.files.get("Other.pdf")!.length, "precondition: the other document has the same size").toBe(v.files.get("Paper.pdf")!.length);
		const own = await inkOn(session(v), "Paper.pdf", "ink-0");
		let path = "Paper.pdf";
		if (how === "renamed") {
			path = "Paper final.pdf";
			v.files.set(path, v.files.get("Paper.pdf")!);
			v.files.delete("Paper.pdf");
			expect(v.sidecar(own)?.pdfPaths ?? [], "precondition: the ink still claims the old name").toEqual(["Paper.pdf"]);
		} else {
			const file = `${INK}/${own}.json`;
			const page = parsePage(v.adapter.files.get(file)!, own).data;
			v.adapter.files.set(file, serializePage({ ...page, pdfPaths: [] }));
			expect(v.sidecar(own)?.pdfPaths ?? [], "precondition: the ink file claims no path").toEqual([]);
		}
		v.listingFails(Infinity);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await session(v).inkAt(path);
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.failed, "a listing that keeps failing made the open of a PDF with no copy fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a PDF with no copy").toEqual([]);
		expect(there.id, "the PDF opened on another ink than its own").toBe(own);
		expect(there.strokes, "the PDF opened without its own stroke").toEqual(["ink-0"]);
		v.listingWorks();
		const again = await session(v).inkAt(path);
		expect(again.id, "once the listing works, the PDF opened on another ink than its own").toBe(own);
		expect(again.strokes, "once the listing works, the PDF opened without its own stroke").toEqual(["ink-0"]);
	});

	it("two copies of the same bytes, one renamed while Obsidian was closed, its ink still claiming the old name: the other copy, opened in the next session, opens blank or says it could not identify the PDF, never on the renamed copy's ink, and no ink file takes its name", async () => {
		const v = vault(host);
		v.files.set("X.pdf", doc("template"));
		v.files.set("Y.pdf", doc("template"));
		const x = await inkOn(session(v), "X.pdf", "on-x");
		v.files.set("X2.pdf", v.files.get("X.pdf")!);
		v.files.delete("X.pdf");
		expect(v.sidecar(x)?.pdfPaths ?? [], "precondition: the renamed copy's ink still claims the old name").toEqual(["X.pdf"]);
		v.listingFails(Infinity);
		shown.length = 0;
		const before = v.claims();
		const calls = v.failing.calls;
		const there = await session(v).inkAt("Y.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.id, "the other copy opened on the renamed copy's ink").not.toBe(x);
		expect(there.strokes, "the other copy opened wearing strokes, the renamed copy's or any").toEqual([]);
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
		}
		expect(v.claims(), "an ink file took the other copy's name, or another claim changed").toEqual(before);
		v.listingWorks();
		const renamed = await session(v).inkAt("X2.pdf");
		expect(renamed.id, "once the listing works, the renamed copy opened on another ink than its own").toBe(x);
		expect(renamed.strokes, "once the listing works, the renamed copy lost its ink").toEqual(["on-x"]);
	});

	it("two copies of the same bytes, one renamed while Obsidian was closed and unreadable at its new name: the other copy opens blank or says it could not identify the PDF, never on the renamed copy's ink, and no claim changes", async () => {
		const v = vault(host);
		v.files.set("X.pdf", doc("template"));
		v.files.set("Y.pdf", doc("template"));
		const x = await inkOn(session(v), "X.pdf", "on-x");
		v.files.set("X2.pdf", v.files.get("X.pdf")!);
		v.files.delete("X.pdf");
		expect(v.sidecar(x)?.pdfPaths ?? [], "precondition: the renamed copy's ink still claims the old name").toEqual(["X.pdf"]);
		const s = session(v);
		const read = s.app.vault.readBinary.bind(s.app.vault);
		let blocked = 0;
		s.app.vault.readBinary = async (file: { path: string }) => {
			if (file.path === "X2.pdf") {
				blocked++;
				throw new Error("EBUSY injected");
			}
			return read(file);
		};
		v.listingFails(Infinity);
		shown.length = 0;
		const before = v.claims();
		const there = await s.inkAt("Y.pdf");
		expect(blocked, "precondition: the open tried to read the renamed copy").toBeGreaterThan(0);
		expect(there.id, "the other copy opened on the renamed copy's ink").not.toBe(x);
		expect(there.strokes, "the other copy opened wearing strokes, the renamed copy's or any").toEqual([]);
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
		}
		expect(v.claims(), "an ink file took the other copy's name, or another claim changed").toEqual(before);
	});
});

describe("the ink folder's listing fails behind an open, a deletion or a rename", () => {
	it("a deletion whose grace ends while the listing fails: it keeps waiting, saved, and once the listing works its ink goes to the trash and a copy of the same bytes opens blank", async () => {
		const v = vault();
		v.files.set("Notes.pdf", doc("notes"));
		const inked = await inkOn(session(v), "Notes.pdf", "ink-0");
		const s = session(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		v.listingFails(Infinity);
		await settleGrace(s);
		expect(v.failing.calls, "precondition: the grace's end listed the ink folder").toBeGreaterThan(0);
		expect(s.pdfStore.pendingClaims().size, "the deletion ended while the listing failed").toBe(1);
		expect(v.local.get("handwriting-pdf-pending-deletes") ?? null, "the waiting deletion is not saved").not.toBeNull();
		expect(v.sidecar(inked)?.strokes.map((x) => x.id), "the deleted PDF's ink file was lost while the listing failed").toEqual(["ink-0"]);
		v.listingWorks();
		await settleGrace(s);
		await vi.waitFor(() => expect(s.pdfStore.pendingClaims().size).toBe(0));
		await s.store.flush();
		expect(v.sidecar(inked), "once the listing worked, the deleted PDF's ink file is still outside the trash").toBeUndefined();
		expect(v.trashInk(), "the trash holds the deleted PDF's ink, strokes whole, and nothing else").toEqual([["ink-0"]]);
		vi.useRealTimers();
		await s.createFile("Notes again.pdf", doc("notes"));
		const later = await session(v).inkAt("Notes again.pdf");
		expect(later.strokes, "a copy of the same bytes opened wearing the deleted PDF's ink").toEqual([]);
		expect(v.sidecar(inked)?.strokes ?? [], "the copy's open brought the deleted PDF's ink back out of the trash").toEqual([]);
		expect(v.trashInk(), "the copy's open changed the trashed ink").toEqual([["ink-0"]]);
	});

	it("a PDF changed on disk while closed, opened with its carry's listing failing: the carry stays owed, and once the listing works it opens with its ink carried over", async () => {
		const v = vault();
		v.files.set("Report.pdf", doc("version 1"));
		await inkOn(session(v), "Report.pdf", "ink-0");
		v.files.set("Report.pdf", doc("version 2"));
		const s = session(v);
		const before = v.failing.calls;
		const realList = v.adapter.list.bind(v.adapter);
		v.adapter.list = async (folder: string) => {
			if (folder === INK && v.failing.calls === before + 1) v.listingFails(Infinity);
			return realList(folder);
		};
		shown.length = 0;
		const first = await s.inkAt("Report.pdf");
		expect(v.failing.calls, "precondition: the carry listed the ink folder after the open did").toBeGreaterThan(before + 1);
		expect(first.failed, "the carry's failed listing made the open fail").toBe(false);
		expect(first.strokes, "with the carry's listing failing, the new version opened wearing ink").toEqual([]);
		expect(shown, "with the carry's listing failing, it said the ink was carried over").not.toContain(CARRIED_NOTICE);
		v.adapter.list = realList;
		v.listingWorks();
		shown.length = 0;
		const again = await s.inkAt("Report.pdf");
		expect(again.strokes, "once the listing worked, it opened without its older version's ink").toEqual(["ink-0"]);
		expect(shown, "once the listing worked, it did not say the ink was carried over").toContain(CARRIED_NOTICE);
		const later = await session(v).inkAt("Report.pdf");
		expect(later.strokes, "after the next launch it opened without its older version's ink").toEqual(["ink-0"]);
	});

	it("a PDF renamed in Obsidian while no pane shows it, the listing failing: once the listing works its claim moves, and a copy of the same bytes at the old name opens blank", async () => {
		const v = vault();
		v.files.set("Paper.pdf", doc("paper"));
		const inked = await inkOn(session(v), "Paper.pdf", "ink-0");
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		const calls = v.failing.calls;
		await s.renameFile("Paper.pdf", "Paper final.pdf");
		expect(v.failing.calls, "precondition: the rename's claim move listed the ink folder").toBeGreaterThan(calls);
		v.listingWorks();
		await vi.advanceTimersByTimeAsync(60_000);
		await vi.waitFor(async () => {
			await s.store.flush();
			expect(v.sidecar(inked)?.pdfPaths ?? [], "once the listing worked, the ink file does not claim the new name").toContain("Paper final.pdf");
		});
		vi.useRealTimers();
		expect(v.sidecar(inked)?.pdfPaths ?? [], "once the listing worked, the ink file still claims the old name").not.toContain("Paper.pdf");
		await s.createFile("Paper.pdf", doc("paper"));
		const copy = await s.inkAt("Paper.pdf");
		expect(copy.id, "a copy of the same bytes at the old name opened on the renamed PDF's ink file").not.toBe(inked);
		expect(copy.strokes, "a copy of the same bytes at the old name opened wearing the renamed PDF's ink").toEqual([]);
		expect((await s.inkAt("Paper final.pdf")).strokes, "the renamed PDF lost its ink").toEqual(["ink-0"]);
	});

	it.each([
		["the family's first beside it", false],
		["the family's own file in the trash", true],
	] as const)("a copy of the same bytes renamed while no pane shows it, the listing failing, %s: once the listing works its own ink claims the new name", async (_label, firstTrashed) => {
		const v = vault();
		const { a, b } = await twoInkedCopies(v);
		if (firstTrashed) v.trashed("A.pdf", a);
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		const calls = v.failing.calls;
		await s.renameFile("B.pdf", "B final.pdf");
		expect(v.failing.calls, "precondition: the rename's claim move listed the ink folder").toBeGreaterThan(calls);
		v.listingWorks();
		await vi.advanceTimersByTimeAsync(60_000);
		await vi.waitFor(async () => {
			await s.store.flush();
			expect(v.sidecar(b)?.pdfPaths ?? [], "once the listing worked, the copy's ink file does not claim the new name").toContain("B final.pdf");
		});
		vi.useRealTimers();
		expect(v.sidecar(b)?.pdfPaths ?? [], "once the listing worked, the copy's ink file still claims the old name").not.toContain("B.pdf");
		if (!firstTrashed) expect(v.sidecar(a)?.pdfPaths ?? [], "the other copy's ink file took a claim of the renamed copy").toEqual(["A.pdf"]);
		else expect(v.sidecar(a), "the trashed ink came back out of the trash").toBeUndefined();
		const renamed = await session(v).inkAt("B final.pdf");
		expect(renamed.id, "the renamed copy opened on another ink than its own").toBe(b);
		expect(renamed.strokes, "the renamed copy lost its ink").toEqual(["on-b"]);
	});
});

describe("the ink folder's listing still fails while a rename waits, a leave is owed, or a deletion waits", () => {
	it.each([
		["with no copy of the same bytes", false],
		["beside a copy of the same bytes", true],
	] as const)("a PDF renamed in Obsidian while no pane shows it, %s, opened at its new name while the listing still fails: it opens on its own ink, with no notice, and once the listing works its claim moves", async (_label, withCopy) => {
		const v = vault();
		let own: string;
		let from: string;
		let to: string;
		let mine: string;
		let copy: { id: string; path: string; stroke: string } | undefined;
		if (withCopy) {
			const { a, b } = await twoInkedCopies(v);
			[own, from, to, mine] = [a, "A.pdf", "A final.pdf", "on-a"];
			copy = { id: b, path: "B.pdf", stroke: "on-b" };
		} else {
			v.files.set("Paper.pdf", doc("paper"));
			own = await inkOn(session(v), "Paper.pdf", "ink-0");
			[from, to, mine] = ["Paper.pdf", "Paper final.pdf", "ink-0"];
		}
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		const calls = v.failing.calls;
		await s.renameFile(from, to);
		expect(v.failing.calls, "precondition: the rename's claim move listed the ink folder").toBeGreaterThan(calls);
		expect(v.sidecar(own)?.pdfPaths ?? [], "precondition: the claim move waits, the ink still claims the old name").toEqual([from]);
		shown.length = 0;
		const there = await s.inkAt(to);
		expect(there.failed, "a listing that keeps failing made the open of the renamed PDF fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for the renamed PDF").toEqual([]);
		expect(there.id, "the renamed PDF opened on another ink than its own").toBe(own);
		expect(there.strokes, "the renamed PDF opened without its own stroke").toEqual([mine]);
		if (copy) expect(v.sidecar(copy.id)?.pdfPaths ?? [], "the copy's ink file took the renamed PDF's name").toEqual([copy.path]);
		v.listingWorks();
		await vi.advanceTimersByTimeAsync(60_000);
		await vi.waitFor(async () => {
			await s.store.flush();
			expect(v.sidecar(own)?.pdfPaths ?? [], "once the listing worked, the ink file still claims the old name").not.toContain(from);
		});
		vi.useRealTimers();
		expect(v.sidecar(own)?.pdfPaths ?? [], "once the listing worked, the ink file does not claim the new name alone").toEqual([to]);
		const later = session(v);
		expect((await later.inkAt(to)).strokes, "after the next launch the renamed PDF lost its ink").toEqual([mine]);
		if (copy) {
			const other = await later.inkAt(copy.path);
			expect(other.id, "after the next launch the copy opened on another ink than its own").toBe(copy.id);
			expect(other.strokes, "after the next launch the copy lost its ink").toEqual([copy.stroke]);
		}
	});

	it.each([
		["the family's first the ink of a copy deleted while Obsidian was closed", "deleted"],
		["the family's first ink claiming no path", "claimless"],
	] as const)("a lone PDF renamed in Obsidian while no pane shows it, %s, opened at its new name while the listing still fails: it opens on its own ink, with no notice", async (_label, how) => {
		const v = vault();
		v.files.set("Old.pdf", doc("template"));
		v.files.set("Paper.pdf", doc("template"));
		const first = session(v);
		const old = await inkOn(first, "Old.pdf", "on-old");
		const own = await inkOn(first, "Paper.pdf", "on-p", 40);
		expect(own, "precondition: the PDF's own ink is the family's second").toBe(`${old}-2`);
		v.files.delete("Old.pdf");
		if (how === "claimless") {
			const f = `${INK}/${old}.json`;
			const page = parsePage(v.adapter.files.get(f)!, old).data;
			v.adapter.files.set(f, serializePage({ ...page, pdfPaths: [] }));
			expect(v.sidecar(old)?.pdfPaths ?? [], "precondition: the family's first claims no path").toEqual([]);
		} else {
			expect(v.sidecar(old)?.pdfPaths ?? [], "precondition: the family's first claims the deleted copy").toEqual(["Old.pdf"]);
		}
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		await s.renameFile("Paper.pdf", "Paper final.pdf");
		expect(v.sidecar(own)?.pdfPaths ?? [], "precondition: the claim move waits, the ink still claims the old name").toEqual(["Paper.pdf"]);
		expect([...v.files.keys()], "precondition: no other PDF in the vault").toEqual(["Paper final.pdf"]);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await s.inkAt("Paper final.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.failed, "a listing that keeps failing made the open of a lone renamed PDF fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a lone renamed PDF").toEqual([]);
		expect(there.id, "the renamed PDF opened on another ink than its own").toBe(own);
		expect(there.strokes, "the renamed PDF opened without its own stroke").toEqual(["on-p"]);
	});

	it.each([
		["its own ink the family's first, the deleted copy's the second", "own-first"],
		["the deleted copy's ink the family's first, its own the second", "stale-first"],
	] as const)("a lone PDF renamed in Obsidian while no pane shows it onto the name of a copy deleted while Obsidian was closed, %s, opened while the listing still fails: never on the deleted copy's ink", async (_label, order) => {
		const v = vault();
		v.files.set("A.pdf", doc("template"));
		v.files.set("X.pdf", doc("template"));
		const first = session(v);
		let own: string;
		let stale: string;
		if (order === "own-first") {
			own = await inkOn(first, "A.pdf", "on-a");
			stale = await inkOn(first, "X.pdf", "on-x", 40);
		} else {
			stale = await inkOn(first, "X.pdf", "on-x");
			own = await inkOn(first, "A.pdf", "on-a", 40);
		}
		expect(own, "precondition: two inks").not.toBe(stale);
		expect(v.sidecar(stale)?.pdfPaths ?? [], "precondition: the copy's ink claims X.pdf").toEqual(["X.pdf"]);
		v.files.delete("X.pdf");
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		await s.renameFile("A.pdf", "X.pdf");
		expect(v.sidecar(own)?.pdfPaths ?? [], "precondition: the claim move waits, the ink still claims the old name").toEqual(["A.pdf"]);
		expect([...v.files.keys()], "precondition: no other PDF in the vault").toEqual(["X.pdf"]);
		shown.length = 0;
		const there = await s.inkAt("X.pdf");
		expect(there.strokes, "the renamed PDF opened on the deleted copy's ink").not.toContain("on-x");
		expect(there.failed, "a listing that keeps failing made the open of a lone renamed PDF fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for a lone renamed PDF").toEqual([]);
		if (there.strokes.length > 0) expect(there.id, "the renamed PDF opened on another ink than its own").toBe(own);
	});

	it("two copies of the same bytes, one renamed while no pane shows it, the listing failing: the other copy, opened while it still fails, opens on its own ink or says it could not identify the PDF, never on the renamed copy's ink", async () => {
		const v = vault();
		const { a, b } = await twoInkedCopies(v);
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		await s.renameFile("A.pdf", "A2.pdf");
		expect(v.sidecar(a)?.pdfPaths ?? [], "precondition: the claim move waits, the renamed copy's ink still claims the old name").toEqual(["A.pdf"]);
		shown.length = 0;
		const before = v.claims();
		const there = await s.inkAt("B.pdf");
		expect(there.id, "the other copy opened on the renamed copy's ink").not.toBe(a);
		expect(there.strokes, "the other copy opened wearing the renamed copy's stroke").not.toContain("on-a");
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
			expect(v.claims(), "a refused open changed an ink file's claims").toEqual(before);
		} else {
			expect(there.id, "the other copy opened on another ink than its own").toBe(b);
			expect(there.strokes, "the other copy opened without its own stroke").toEqual(["on-b"]);
		}
		expect(v.sidecar(a)?.pdfPaths ?? [], "the renamed copy's ink file took the other copy's name").not.toContain("B.pdf");
		v.listingWorks();
		await vi.advanceTimersByTimeAsync(60_000);
		await vi.waitFor(async () => {
			await s.store.flush();
			expect(v.sidecar(a)?.pdfPaths ?? [], "once the listing worked, the renamed copy's ink does not claim its new name").toContain("A2.pdf");
		});
		vi.useRealTimers();
		const later = session(v);
		const other = await later.inkAt("B.pdf");
		expect(other.id, "after the next launch the other copy opened on another ink than its own").toBe(b);
		expect(other.strokes, "after the next launch the other copy lost its ink").toEqual(["on-b"]);
		expect((await later.inkAt("A2.pdf")).strokes, "after the next launch the renamed copy lost its ink").toEqual(["on-a"]);
	});

	it("two copies of the same bytes, only one inked, that one renamed while no pane shows it, the listing failing: the other copy, opened while it still fails, opens blank or says it could not identify the PDF, never on the renamed copy's ink", async () => {
		const v = vault();
		v.files.set("A.pdf", doc("template"));
		v.files.set("B.pdf", doc("template"));
		const a = await inkOn(session(v), "A.pdf", "on-a");
		const s = session(v);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		await s.renameFile("A.pdf", "A2.pdf");
		expect(v.sidecar(a)?.pdfPaths ?? [], "precondition: the claim move waits, the renamed copy's ink still claims the old name").toEqual(["A.pdf"]);
		shown.length = 0;
		const before = v.claims();
		const calls = v.failing.calls;
		const there = await s.inkAt("B.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.id, "the other copy opened on the renamed copy's ink").not.toBe(a);
		expect(there.strokes, "the other copy opened wearing strokes, the renamed copy's or any").toEqual([]);
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
		}
		expect(v.claims(), "an ink file took the other copy's name, or another claim changed").toEqual(before);
		v.listingWorks();
		await vi.advanceTimersByTimeAsync(60_000);
		await vi.waitFor(async () => {
			await s.store.flush();
			expect(v.sidecar(a)?.pdfPaths ?? [], "once the listing worked, the renamed copy's ink does not claim its new name").toContain("A2.pdf");
		});
		vi.useRealTimers();
		expect(v.sidecar(a)?.pdfPaths ?? [], "once the listing worked, the renamed copy's ink claims the other copy's name").not.toContain("B.pdf");
		const later = session(v);
		expect((await later.inkAt("A2.pdf")).strokes, "after the next launch the renamed copy lost its ink").toEqual(["on-a"]);
		expect((await later.inkAt("B.pdf")).strokes, "after the next launch the other copy opened wearing the renamed copy's ink").toEqual([]);
	});

	it.each([
		["the kept ink the family's second", false],
		["the kept ink past a gap in the family", true],
	] as const)("a leave owed at a quit, its run at the launch unable to move the found ink to the trash, %s, the copy opened while the listing fails: on the kept ink with its stroke, or the notice, never on the found ink's older stroke", async (_label, gap) => {
		const v = vault();
		v.files.set("P.pdf", doc("owed"));
		v.files.set("Q.pdf", doc("owed"));
		if (gap) v.files.set("X.pdf", doc("owed"));
		const first = session(v);
		const found = await inkOn(first, "P.pdf", "old");
		const x = gap ? await inkOn(first, "X.pdf", "gone", 25) : undefined;
		const kept = await inkOn(first, "Q.pdf", "new", 40);
		expect(kept, "precondition: the kept ink is the family's second, or its third past a gap").toBe(gap ? `${found}-3` : `${found}-2`);
		if (x !== undefined) {
			expect(x, "precondition: the deleted copy's ink is the family's second").toBe(`${found}-2`);
			v.trashed("X.pdf", x);
		}
		v.files.delete("Q.pdf");
		const keptFile = `${INK}/${kept}.json`;
		const keptPage = parsePage(v.adapter.files.get(keptFile)!, kept).data;
		v.adapter.files.set(keptFile, serializePage({ ...keptPage, pdfPaths: ["P.pdf"] }));
		v.local.set(OWED_KEY, JSON.stringify([{ id: found, path: "P.pdf", from: kept, had: ["old"], keptPaths: ["P.pdf"], foundPaths: ["P.pdf"] }]));
		expect(v.claims(), "precondition: both ink files claim the copy").toEqual({ [`${found}.json`]: ["P.pdf"], [`${kept}.json`]: ["P.pdf"] });
		const rename = v.adapter.rename.bind(v.adapter);
		let tries = 0;
		v.adapter.rename = async (src: string, dest: string) => {
			if (src === `${INK}/${found}.json`) {
				tries++;
				throw new Error("EBUSY injected");
			}
			return rename(src, dest);
		};
		const s = session(v);
		await vi.waitFor(() => expect(tries, "precondition: the launch's run tried to move the found ink to the trash").toBeGreaterThan(0));
		await s.pdfStore.settle();
		await s.store.flush();
		const owed = JSON.parse((v.local.get(OWED_KEY) as string | undefined) ?? "[]") as { id: string; path: string; from: string }[];
		expect(owed.map((o) => [o.id, o.path, o.from]), "precondition: the leave is still owed after the launch's run").toEqual([[found, "P.pdf", kept]]);
		expect(v.sidecar(found)?.pdfPaths ?? [], "precondition: the found ink still claims the copy").toEqual(["P.pdf"]);
		v.listingFails(Infinity);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await s.inkAt("P.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.strokes, "the copy opened on the found ink's older stroke, the kept ink's hidden").not.toContain("old");
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
		} else {
			expect(there.id, "the copy opened on another ink than the kept one").toBe(kept);
			expect(there.strokes, "the copy opened without the kept ink's stroke").toEqual(["new"]);
		}
	});

	it.each([
		["the kept ink the family's second", false],
		["the kept ink past a gap in the family", true],
	] as const)("a leave owed at a quit, its run at the launch unable to move the found ink to the trash, %s, the copy then renamed in Obsidian while no pane shows it and the listing fails: opened at its new name while the listing still fails, on the kept ink with its stroke, or the notice, never on the found ink's older stroke", async (_label, gap) => {
		const v = vault();
		v.files.set("P.pdf", doc("owed"));
		v.files.set("Q.pdf", doc("owed"));
		if (gap) v.files.set("X.pdf", doc("owed"));
		const first = session(v);
		const found = await inkOn(first, "P.pdf", "old");
		const x = gap ? await inkOn(first, "X.pdf", "gone", 25) : undefined;
		const kept = await inkOn(first, "Q.pdf", "new", 40);
		expect(kept, "precondition: the kept ink is the family's second, or its third past a gap").toBe(gap ? `${found}-3` : `${found}-2`);
		if (x !== undefined) {
			expect(x, "precondition: the deleted copy's ink is the family's second").toBe(`${found}-2`);
			v.trashed("X.pdf", x);
		}
		v.files.delete("Q.pdf");
		const keptFile = `${INK}/${kept}.json`;
		const keptPage = parsePage(v.adapter.files.get(keptFile)!, kept).data;
		v.adapter.files.set(keptFile, serializePage({ ...keptPage, pdfPaths: ["P.pdf"] }));
		v.local.set(OWED_KEY, JSON.stringify([{ id: found, path: "P.pdf", from: kept, had: ["old"], keptPaths: ["P.pdf"], foundPaths: ["P.pdf"] }]));
		const rename = v.adapter.rename.bind(v.adapter);
		let tries = 0;
		v.adapter.rename = async (src: string, dest: string) => {
			if (src === `${INK}/${found}.json`) {
				tries++;
				throw new Error("EBUSY injected");
			}
			return rename(src, dest);
		};
		const s = session(v);
		await vi.waitFor(() => expect(tries, "precondition: the launch's run tried to move the found ink to the trash").toBeGreaterThan(0));
		await s.pdfStore.settle();
		await s.store.flush();
		const owedAt = () =>
			(JSON.parse((v.local.get(OWED_KEY) as string | undefined) ?? "[]") as { id: string; path: string; from: string }[]).map((o) => [o.id, o.path, o.from]);
		expect(owedAt(), "precondition: the leave is still owed after the launch's run").toEqual([[found, "P.pdf", kept]]);
		vi.useFakeTimers();
		v.listingFails(Infinity);
		await s.renameFile("P.pdf", "P2.pdf");
		expect(owedAt(), "precondition: the leave follows the rename").toEqual([[found, "P2.pdf", kept]]);
		expect(v.sidecar(found)?.pdfPaths ?? [], "precondition: the claim move waits, the found ink still claims P").toEqual(["P.pdf"]);
		expect(v.sidecar(kept)?.pdfPaths ?? [], "precondition: the claim move waits, the kept ink still claims P").toEqual(["P.pdf"]);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await s.inkAt("P2.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.strokes, "the renamed copy opened on the found ink's older stroke, the kept ink's hidden").not.toContain("old");
		if (there.failed) {
			expect(shown, "the open failed without the shipped notice").toContain(NOT_IDENTIFIED);
			refusedAsDesigned(there);
		} else {
			expect(there.id, "the renamed copy opened on another ink than the kept one").toBe(kept);
			expect(there.strokes, "the renamed copy opened without the kept ink's stroke").toEqual(["new"]);
		}
	});

	it("a leave owed at a quit and run at the launch, the found ink gone to the trash, the kept ink past a gap in the family: the copy opened while the listing fails opens on the kept ink with its stroke, with no notice", async () => {
		const v = vault();
		v.files.set("P.pdf", doc("owed"));
		v.files.set("Q.pdf", doc("owed"));
		v.files.set("X.pdf", doc("owed"));
		const first = session(v);
		const found = await inkOn(first, "P.pdf", "old");
		const x = await inkOn(first, "X.pdf", "gone", 25);
		const kept = await inkOn(first, "Q.pdf", "new", 40);
		expect([x, kept], "precondition: the deleted copy's ink is the second, the kept ink the third").toEqual([`${found}-2`, `${found}-3`]);
		v.trashed("X.pdf", x);
		v.files.delete("Q.pdf");
		const keptFile = `${INK}/${kept}.json`;
		const keptPage = parsePage(v.adapter.files.get(keptFile)!, kept).data;
		v.adapter.files.set(keptFile, serializePage({ ...keptPage, pdfPaths: ["P.pdf"] }));
		v.local.set(OWED_KEY, JSON.stringify([{ id: found, path: "P.pdf", from: kept, had: ["old"], keptPaths: ["P.pdf"], foundPaths: ["P.pdf"] }]));
		const s = session(v);
		await vi.waitFor(() => expect(v.sidecar(found), "precondition: the launch's run moved the found ink to the trash").toBeUndefined());
		await s.pdfStore.settle();
		await s.store.flush();
		const owed = JSON.parse((v.local.get(OWED_KEY) as string | undefined) ?? "[]") as { id: string }[];
		expect(owed.filter((o) => o.id === found), "precondition: the leave is owed no more").toEqual([]);
		expect(v.sidecar(kept)?.pdfPaths ?? [], "precondition: the kept ink claims the copy").toEqual(["P.pdf"]);
		v.listingFails(Infinity);
		shown.length = 0;
		const calls = v.failing.calls;
		const there = await s.inkAt("P.pdf");
		expect(v.failing.calls, "precondition: the open listed the ink folder").toBeGreaterThan(calls);
		expect(there.failed, "a listing that keeps failing made the open of the copy fail").toBe(false);
		expect(shown, "a listing that keeps failing showed a notice for the copy").toEqual([]);
		expect(there.id, "the copy opened on another ink than the kept one").toBe(kept);
		expect(there.strokes, "the copy opened without the kept ink's stroke").toEqual(["new"]);
	});

	it("a deletion whose grace ends while the listing fails, a copy of the same bytes made long after: once the listing works the deleted ink goes to the trash whole, and the copy opens blank", async () => {
		const v = vault();
		v.files.set("Doc.pdf", doc("doc"));
		const inked = await inkOn(session(v), "Doc.pdf", "ink-0");
		const s = session(v);
		vi.useFakeTimers();
		await s.deleteFile("Doc.pdf");
		v.listingFails(Infinity);
		await settleGrace(s);
		expect(v.failing.calls, "precondition: the grace's end listed the ink folder").toBeGreaterThan(0);
		expect(s.pdfStore.pendingClaims().size, "precondition: the deletion waits for the listing").toBe(1);
		await vi.advanceTimersByTimeAsync(80_000);
		expect(s.pdfStore.pendingClaims().size, "precondition: the deletion still waits").toBe(1);
		await s.createFile("Doc copy.pdf", doc("doc"));
		v.listingWorks();
		await vi.advanceTimersByTimeAsync(6 * 60_000);
		await vi.waitFor(() => expect(s.pdfStore.pendingClaims().size, "once the listing worked, the deletion still waits").toBe(0));
		await s.store.flush();
		vi.useRealTimers();
		expect(v.sidecar(inked)?.pdfPaths ?? [], "the deleted PDF's ink file took the copy made long after its grace").not.toContain("Doc copy.pdf");
		expect(v.trashInk(), "the trash does not hold the deleted PDF's ink, strokes whole, and nothing else").toEqual([["ink-0"]]);
		const copy = await session(v).inkAt("Doc copy.pdf");
		expect(copy.strokes, "a copy made long after the grace opened wearing the deleted PDF's ink").toEqual([]);
	});
});

describe.each(["desktop", "mobile"] as const)("the ink folder that is not there, on the %s host", (host) => {
	it("an absent other folder is no failure: a lone PDF opens on its ink, with no notice, and its next stroke is kept", async () => {
		const v = vault(host);
		v.files.set("Solo.pdf", doc("solo"));
		const inked = await inkOn(session(v), "Solo.pdf", "ink-0");
		shown.length = 0;
		const s = session(v);
		const there = await s.inkAt("Solo.pdf");
		expect(shown, "an absent folder showed a notice").toEqual([]);
		expect(there.failed, "an absent folder made the open fail").toBe(false);
		expect(there.id, "an absent folder gave the PDF another ink id").toBe(inked);
		expect(there.strokes).toEqual(["ink-0"]);
		await inkOn(s, "Solo.pdf", "ink-1", 40);
		expect((await session(v).inkAt("Solo.pdf")).strokes, "the next stroke was not kept").toEqual(["ink-0", "ink-1"]);
	});

	it("an absent ink folder is an empty one: a PDF in a vault with no ink yet opens blank, with no notice, and its first stroke is kept", async () => {
		const v = vault(host);
		v.files.set("New.pdf", doc("new"));
		shown.length = 0;
		const s = session(v);
		const there = await s.inkAt("New.pdf");
		expect(shown, "an absent folder showed a notice").toEqual([]);
		expect(there.failed, "an absent folder made the open fail").toBe(false);
		expect(there.strokes).toEqual([]);
		await inkOn(s, "New.pdf", "first");
		expect((await session(v).inkAt("New.pdf")).strokes, "the first stroke was not kept").toEqual(["first"]);
	});

	it("an absent other folder beside two copies of the same bytes: the copy whose ink is the family's second opens on it, with no notice", async () => {
		const v = vault(host);
		const { a, b } = await twoInkedCopies(v);
		shown.length = 0;
		v.absent.length = 0;
		const there = await session(v).inkAt("B.pdf");
		expect(v.absent, "precondition: the open listed the other folder, which is not there").toContain("handwriting");
		expect(v.failing.left, "precondition: the live folder's listing worked").toBe(0);
		expect(there.failed, "an absent folder made the open fail").toBe(false);
		expect(shown, "an absent folder showed a notice").toEqual([]);
		expect(there.id, "an absent folder gave the copy another ink than its own").toBe(b);
		expect(there.strokes, "an absent folder made the copy open without its own stroke").toEqual(["on-b"]);
		expect(v.sidecar(a)?.pdfPaths ?? [], "the other copy's ink file took the copy's name").not.toContain("B.pdf");
	});
});

function lookFails(v: Vault, file: string, road: "stat" | "exists", keep = false) {
	const a = v.adapter;
	const exists = a.exists.bind(a);
	const stat = a.stat.bind(a);
	const seen = { failing: true, existsFalse: 0, statThrows: 0 };
	a.exists = async (p: string) => {
		if (seen.failing && p === file) {
			seen.existsFalse++;
			return false;
		}
		return exists(p);
	};
	a.stat = async (p: string) => {
		if (seen.failing && road === "stat" && p === file) {
			if (!keep) seen.failing = false;
			seen.statThrows++;
			throw Object.assign(new Error(`EBUSY: resource busy or locked, stat '${file}'`), { code: "EBUSY" });
		}
		return stat(p);
	};
	return {
		seen,
		works() {
			seen.failing = false;
		},
	};
}

function statRejectsMissing(v: Vault, host: Host): string[] {
	const a = v.adapter;
	const stat = a.stat.bind(a);
	const rejected: string[] = [];
	a.stat = async (p: string) => {
		const st = await stat(p);
		if (st) return st;
		rejected.push(p);
		if (host === "mobile") throw new Error(`${p} does not exist`);
		throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${p}'`), { code: "ENOENT" });
	};
	return rejected;
}

function owedAt(v: Vault): string[][] {
	const saved = JSON.parse((v.local.get(OWED_KEY) as string | undefined) ?? "[]") as { id: string; path: string; from: string }[];
	return saved.map((o) => [o.id, o.path, o.from]);
}

async function leaveOwedAtQuit(v: Vault) {
	v.files.set("P.pdf", doc("owed"));
	v.files.set("Q.pdf", doc("owed"));
	const first = session(v);
	const found = await inkOn(first, "P.pdf", "old");
	const kept = await inkOn(first, "Q.pdf", "new", 40);
	expect(kept, "precondition: the kept ink is the family's second").toBe(`${found}-2`);
	v.files.delete("Q.pdf");
	const keptFile = `${INK}/${kept}.json`;
	const keptPage = parsePage(v.adapter.files.get(keptFile)!, kept).data;
	v.adapter.files.set(keptFile, serializePage({ ...keptPage, pdfPaths: ["P.pdf"] }));
	v.local.set(OWED_KEY, JSON.stringify([{ id: found, path: "P.pdf", from: kept, had: ["old"], keptPaths: ["P.pdf"], foundPaths: ["P.pdf"] }]));
	return { found, kept };
}

async function launchRunningLeaves(v: Vault) {
	const leaves = vi.spyOn(HandwritingPlugin.prototype, "pairedInkLeaves");
	leaves.mockClear();
	const s = session(v);
	await vi.waitFor(() => expect(leaves, "precondition: the launch ran the owed leave").toHaveBeenCalled());
	await Promise.allSettled(leaves.mock.results.map((r) => r.value as Promise<void>));
	await s.pdfStore.settle();
	await s.store.flush();
	return s;
}

async function retirementRuns(s: Session, ms = 10_001) {
	const runs = vi.spyOn(PdfInkStore.prototype as never as { retireDeletedPath(...a: unknown[]): Promise<void> }, "retireDeletedPath");
	runs.mockClear();
	await vi.advanceTimersByTimeAsync(ms);
	await vi.waitFor(() => expect(runs, "precondition: a retirement ran").toHaveBeenCalled());
	await Promise.allSettled(runs.mock.results.map((r) => r.value as Promise<void>));
	await s.store.flush();
}

type Fault = { count(): number; works(): void };

function statThrows(v: Vault, file: string, keep = false): Fault {
	const look = lookFails(v, file, "stat", keep);
	return { count: () => look.seen.statThrows + look.seen.existsFalse, works: () => look.works() };
}

function unseen(v: Vault, file: string): Fault {
	const look = lookFails(v, file, "exists");
	return { count: () => look.seen.existsFalse, works: () => look.works() };
}

function readFails(v: Vault, file: string, times = Infinity): Fault {
	const a = v.adapter;
	const read = a.read.bind(a);
	let left = times;
	let thrown = 0;
	a.read = async (p: string) => {
		if (left > 0 && p === file) {
			left--;
			thrown++;
			throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${file}'`), { code: "EBUSY" });
		}
		return read(p);
	};
	return {
		count: () => thrown,
		works() {
			left = 0;
		},
	};
}

function anyOf(...faults: Fault[]): Fault {
	return { count: () => faults.reduce((n, f) => n + f.count(), 0), works: () => faults.forEach((f) => f.works()) };
}

function faultAt(s: Session, v: Vault, id: string, file: string, when: "scan" | "read" | "look", arm: (v: Vault, file: string) => Fault): Fault {
	let fault = when === "scan" ? arm(v, file) : undefined;
	if (when !== "scan") {
		const load = s.store.load.bind(s.store);
		s.store.load = (async (...args: Parameters<typeof load>) => {
			if (when === "read" && args[0] === id && fault === undefined) fault = arm(v, file);
			const out = await load(...args);
			if (when === "look" && args[0] === id && fault === undefined) fault = arm(v, file);
			return out;
		}) as typeof s.store.load;
	}
	return { count: () => fault?.count() ?? 0, works: () => fault?.works() };
}

function unparseable(raw: string): string {
	return raw.slice(0, 40);
}

function lossy(raw: string): string {
	const page = JSON.parse(raw) as { strokes: Record<string, unknown>[] };
	page.strokes.push({ ...page.strokes[0], id: null });
	return JSON.stringify(page);
}

function newer(raw: string): string {
	return JSON.stringify({ ...(JSON.parse(raw) as Record<string, unknown>), schemaVersion: READ_SCHEMA_VERSION + 1 });
}

async function inkedNotes(v: Vault) {
	v.files.set("Notes.pdf", doc("notes"));
	const inked = await inkOn(session(v), "Notes.pdf", "ink-0");
	const file = `${INK}/${inked}.json`;
	return { inked, file, bytes: v.adapter.files.get(file), s: session(v) };
}

async function opensBlank(s: Session, v: Vault, file: string, path: string, inked: string, when: string, opts: { orRefused?: boolean } = {}) {
	const live = v.adapter.files.has(file);
	const there = await s.inkAt(path);
	expect(there.strokes, `${when} the copy opened on the deleted PDF's ink`).toEqual([]);
	if (live) expect(there.id, `${when} the copy opened on the deleted PDF's ink id`).not.toBe(inked);
	if (opts.orRefused && there.failed) expect(there.id, `${when} a refused open gave the pane an ink id`).toBeUndefined();
	else expect(there.failed, `${when} the copy's open failed`).toBe(false);
}

function deletionWaits(s: Session, v: Vault, file: string, bytes: string | undefined, when: string) {
	expect(s.pdfStore.pendingClaims().has("Notes.pdf"), `${when}, the deletion ended with its ink left live`).toBe(true);
	expect(v.adapter.files.get(file), `${when}, the ink's file changed or went`).toBe(bytes);
	expect(v.trashInk(), `${when}, the ink went to the trash`).toEqual([]);
}

function deletionEnded(s: Session, v: Vault, file: string, when: string) {
	expect(s.pdfStore.pendingClaims().has("Notes.pdf"), `${when}, the deletion still waits`).toBe(false);
	expect(v.trashInk(), `${when}, the trash does not hold the deleted PDF's ink, strokes whole, and nothing else`).toEqual([["ink-0"]]);
	expect(v.adapter.files.has(file), `${when}, the deleted PDF's ink file is still live`).toBe(false);
}

describe("the look at an ink file fails while its claim is read", () => {
	it.each([
		["the stat of the kept ink's file throws once", "stat"],
		["the kept ink's file in the other ink folder and its exists failing", "exists"],
	] as const)("a leave owed at a quit and run at the launch, %s: the leave stays owed, both inks as they were, and the next launch runs it", async (_label, road) => {
		const v = vault();
		const { found, kept } = await leaveOwedAtQuit(v);
		let keptFile = `${INK}/${kept}.json`;
		if (road === "exists") {
			const other = `handwriting/${kept}.json`;
			await v.adapter.rename(keptFile, other);
			keptFile = other;
		}
		const keptBytes = v.adapter.files.get(keptFile);
		const look = lookFails(v, keptFile, road);
		await launchRunningLeaves(v);
		if (road === "stat") expect(look.seen.statThrows, "precondition: the stat of the kept ink's file threw").toBe(1);
		expect(look.seen.existsFalse, "precondition: an exists of the kept ink's file failed").toBeGreaterThan(0);
		expect(owedAt(v), "a failed look at the kept ink's file was read as no file, and the leave was forgotten").toEqual([[found, "P.pdf", kept]]);
		expect(v.sidecar(found)?.strokes.map((x) => x.id), "the found ink's file lost its stroke").toEqual(["old"]);
		expect(v.sidecar(found)?.pdfPaths ?? [], "the found ink's claim changed").toEqual(["P.pdf"]);
		expect(v.adapter.files.get(keptFile), "the kept ink's file changed").toBe(keptBytes);
		look.works();
		const later = await launchRunningLeaves(v);
		await vi.waitFor(() => expect(v.sidecar(found), "once the look worked, the next launch's leave left the found ink outside the trash").toBeUndefined());
		await later.store.flush();
		expect(owedAt(v), "once the leave ran, it is still owed").toEqual([]);
		expect(v.trashInk(), "the trash holds the found ink, strokes whole, and nothing else").toEqual([["old"]]);
		const there = await later.inkAt("P.pdf");
		expect(there.id, "once the leave ran, the copy opened on another ink than the kept one").toBe(kept);
		expect(there.strokes, "once the leave ran, the copy opened without the kept ink's stroke").toEqual(["new"]);
	});

	it("a leave owed at a quit and run at the launch, the kept ink's file gone from every ink folder: the leave is forgotten, and the copy keeps the found ink", async () => {
		const v = vault();
		const { found, kept } = await leaveOwedAtQuit(v);
		v.adapter.files.delete(`${INK}/${kept}.json`);
		expect([...v.adapter.files.keys()].filter((p) => p.includes(kept)), "precondition: no file of the kept ink anywhere").toEqual([]);
		const s = await launchRunningLeaves(v);
		expect(owedAt(v), "a leave whose kept ink's file is gone everywhere stayed owed").toEqual([]);
		expect(v.sidecar(found)?.pdfPaths ?? [], "the found ink's claim changed").toEqual(["P.pdf"]);
		const there = await s.inkAt("P.pdf");
		expect(there.id, "the copy opened on another ink than the found one").toBe(found);
		expect(there.strokes, "the copy opened without the found ink's stroke").toEqual(["old"]);
	});

	it.each(["desktop", "mobile"] as const)("a leave owed at a quit and run at the launch, the kept ink's file gone from every ink folder and the %s host's stat rejecting for a file not there: the leave is forgotten, and the copy keeps the found ink", async (host) => {
		const v = vault(host);
		const { found, kept } = await leaveOwedAtQuit(v);
		v.adapter.files.delete(`${INK}/${kept}.json`);
		expect([...v.adapter.files.keys()].filter((p) => p.includes(kept)), "precondition: no file of the kept ink anywhere").toEqual([]);
		const rejected = statRejectsMissing(v, host);
		const s = await launchRunningLeaves(v);
		expect(rejected.filter((p) => p.includes(kept)), "precondition: a stat of the kept ink's file rejected").not.toEqual([]);
		expect(owedAt(v), "a leave whose kept ink's file is gone everywhere stayed owed").toEqual([]);
		expect(v.sidecar(found)?.pdfPaths ?? [], "the found ink's claim changed").toEqual(["P.pdf"]);
		const there = await s.inkAt("P.pdf");
		expect(there.id, "the copy opened on another ink than the found one").toBe(found);
		expect(there.strokes, "the copy opened without the found ink's stroke").toEqual(["old"]);
	});

	it.each([
		["the stat of the ink's file throws once", "stat"],
		["the ink's file in the other ink folder and its exists failing", "exists"],
	] as const)("a deletion whose grace ends, its last look at the deleted PDF's ink failing, %s: the ink's file is left as it was, outside the trash", async (_label, road) => {
		const v = vault();
		v.files.set("Notes.pdf", doc("notes"));
		const inked = await inkOn(session(v), "Notes.pdf", "ink-0");
		let file = `${INK}/${inked}.json`;
		if (road === "exists") {
			const other = `handwriting/${inked}.json`;
			await v.adapter.rename(file, other);
			file = other;
		}
		const bytes = v.adapter.files.get(file);
		const s = session(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		let look: ReturnType<typeof lookFails> | undefined;
		const load = s.store.load.bind(s.store);
		s.store.load = (async (...args: Parameters<typeof load>) => {
			const out = await load(...args);
			if (args[0] === inked && look === undefined) look = lookFails(v, file, road);
			return out;
		}) as typeof s.store.load;
		await retirementRuns(s);
		vi.useRealTimers();
		expect(look, "precondition: the deletion read the ink in").toBeDefined();
		if (road === "stat") expect(look!.seen.statThrows, "precondition: the stat of the ink's file threw").toBe(1);
		expect(look!.seen.existsFalse, "precondition: an exists of the ink's file failed").toBeGreaterThan(0);
		expect(v.trashInk(), "the deletion moved the ink whose last look failed to the trash").toEqual([]);
		expect(v.adapter.files.get(file), "the deletion changed or removed the file of the ink whose last look failed").toBe(bytes);
	});

	it("a deleted PDF's grace ends, every look working: its ink goes to the trash whole, and a copy of the same bytes added then opens blank, also after a relaunch", async () => {
		const v = vault();
		const { inked, file, s } = await inkedNotes(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		await retirementRuns(s);
		deletionEnded(s, v, file, "every look working");
		await s.createFile("Copy.pdf", doc("notes"));
		await opensBlank(s, v, file, "Copy.pdf", inked, "added after the deletion ended,");
		vi.useRealTimers();
		s.pdfStore.cancelPendingDeletes();
		await opensBlank(session(v), v, file, "Copy.pdf", inked, "after a relaunch,");
	});

	it.each([
		["the stat of its ink's file throwing once at the last look", "look", (v: Vault, file: string) => statThrows(v, file)],
		["its ink's file unseen by exists at the last look, the stat working", "look", (v: Vault, file: string) => unseen(v, file)],
		["the read of its ink's file throwing at the last look, the stat working", "look", (v: Vault, file: string) => readFails(v, file)],
		["the read of its ink's file throwing once at the retirement's read of it", "read", (v: Vault, file: string) => readFails(v, file, 1)],
		[
			"its ink's file unseen by exists and its read throwing from the delete on, with no record of it held",
			"scan",
			(v: Vault, file: string) => anyOf(unseen(v, file), readFails(v, file)),
		],
	] as const)("a deleted PDF's grace ends, %s: the deletion waits, the ink as it was; a copy of the same bytes added then opens blank, also after a relaunch, and the relaunch's retirement sends the ink to the trash whole", async (_label, when, arm) => {
		const v = vault();
		const { inked, file, bytes, s } = await inkedNotes(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		const fault = faultAt(s, v, inked, file, when, arm);
		await retirementRuns(s);
		expect(fault.count(), "precondition: the look at the ink's file failed").toBeGreaterThan(0);
		fault.works();
		await s.createFile("Copy.pdf", doc("notes"));
		await opensBlank(s, v, file, "Copy.pdf", inked, "added after the failed look,");
		deletionWaits(s, v, file, bytes, "after the failed look");
		s.pdfStore.cancelPendingDeletes();
		const r = session(v);
		expect(r.pdfStore.pendingClaims().has("Notes.pdf"), "the relaunch lost the waiting deletion").toBe(true);
		await opensBlank(r, v, file, "Copy.pdf", inked, "after a relaunch,");
		await retirementRuns(r);
		deletionEnded(r, v, file, "once the look worked");
		vi.useRealTimers();
		await opensBlank(r, v, file, "Copy.pdf", inked, "once the deletion ended,");
	});

	it("a deleted PDF's grace ends, every look at its ink's file failing until it works: the deletion waits through each try, saved across a relaunch, the ink as it was; a copy of the same bytes added meanwhile never opens on its ink; once the look works the next try sends the ink to the trash whole", async () => {
		const v = vault();
		const { inked, file, bytes, s } = await inkedNotes(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		const fault = faultAt(s, v, inked, file, "look", (w, f) => statThrows(w, f, true));
		await retirementRuns(s);
		let failed = fault.count();
		expect(failed, "precondition: the look at the ink's file failed").toBeGreaterThan(0);
		deletionWaits(s, v, file, bytes, "at the grace's end, the look failing");
		await retirementRuns(s, 10_001);
		expect(fault.count(), "precondition: the look failed at the retry too").toBeGreaterThan(failed);
		deletionWaits(s, v, file, bytes, "at the retry, the look failing");
		await s.createFile("Copy.pdf", doc("notes"));
		await opensBlank(s, v, file, "Copy.pdf", inked, "added while the look kept failing,", { orRefused: true });
		s.pdfStore.cancelPendingDeletes();
		const r = session(v);
		expect(r.pdfStore.pendingClaims().has("Notes.pdf"), "the relaunch lost the deletion waiting on the look").toBe(true);
		await opensBlank(r, v, file, "Copy.pdf", inked, "after a relaunch, the look still failing,", { orRefused: true });
		failed = fault.count();
		await retirementRuns(r);
		expect(fault.count(), "precondition: the look failed at the relaunch's try too").toBeGreaterThan(failed);
		deletionWaits(r, v, file, bytes, "after a relaunch, the look failing");
		fault.works();
		await retirementRuns(r, 10_001);
		deletionEnded(r, v, file, "once the look worked");
		vi.useRealTimers();
		await opensBlank(r, v, file, "Copy.pdf", inked, "once the deletion ended,");
	});

	it.each([
		["does not parse, met at the scan", "scan", unparseable, false],
		["decodes with loss, met at the scan", "scan", lossy, false],
		["does not parse, met at the retirement's read", "read", unparseable, false],
		["decodes with loss, met at the retirement's read", "read", lossy, false],
		["does not parse, met at the last look", "look", unparseable, false],
		["decodes with loss, met at the last look", "look", lossy, false],
		["does not parse, its mtime read as 0, met at the last look", "look", unparseable, true],
	] as const)("a deleted PDF's grace ends, its ink's file one that %s: the file is left as it was, outside the trash, and the deletion ends", async (_label, when, spoil, mtime0) => {
		const v = vault();
		const { inked, file, s } = await inkedNotes(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		let spoilt: string | undefined;
		const fault = faultAt(s, v, inked, file, when, (w, f) => {
			spoilt = spoil(w.adapter.files.get(f)!);
			w.adapter.externalWrite(f, spoilt);
			if (mtime0) w.adapter.setMtime(f, 0);
			return { count: () => 1, works: () => {} };
		});
		await retirementRuns(s);
		vi.useRealTimers();
		expect(fault.count(), "precondition: the file was spoilt").toBe(1);
		expect(parsePage(spoilt!, inked).damaged, "precondition: the file cannot be read whole").toBe(true);
		expect(v.adapter.files.get(file), "the file that cannot be read was changed or removed").toBe(spoilt);
		expect(v.trashInk(), "the file that cannot be read went to the trash").toEqual([]);
		expect(s.pdfStore.pendingClaims().has("Notes.pdf"), "the deletion of a PDF whose ink file is there and cannot be read still waits").toBe(false);
	});

	it("a deleted PDF's grace ends, its ink's file one a newer version wrote, met at the retirement's read: the file is left as it was, outside the trash, and the deletion ends", async () => {
		const v = vault();
		const { inked, file, s } = await inkedNotes(v);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		let written: string | undefined;
		const fault = faultAt(s, v, inked, file, "read", (w, f) => {
			written = newer(w.adapter.files.get(f)!);
			w.adapter.externalWrite(f, written);
			return { count: () => 1, works: () => {} };
		});
		await retirementRuns(s);
		vi.useRealTimers();
		expect(fault.count(), "precondition: the newer version's file synced in").toBe(1);
		expect(parsePage(written!, inked).futureVersion, "precondition: the file is a newer version's").toBe(READ_SCHEMA_VERSION + 1);
		expect(v.adapter.files.get(file), "the newer version's file was changed or removed").toBe(written);
		expect(v.trashInk(), "the newer version's file went to the trash").toEqual([]);
		expect(s.pdfStore.pendingClaims().has("Notes.pdf"), "the deletion of a PDF whose ink file a newer version wrote still waits").toBe(false);
	});

	it.each(["desktop", "mobile"] as const)("a deleted PDF's grace ends, its ink's file gone from every ink folder, its record held, and the %s host's stat rejecting for a file not there: the deletion ends, nothing in the trash", async (host) => {
		const v = vault(host);
		v.files.set("Notes.pdf", doc("notes"));
		const s = session(v);
		const inked = await inkOn(s, "Notes.pdf", "ink-0");
		const file = `${INK}/${inked}.json`;
		v.adapter.files.delete(file);
		expect([...v.adapter.files.keys()].filter((p) => p.includes(inked)), "precondition: no file of the ink anywhere").toEqual([]);
		const rejected = statRejectsMissing(v, host);
		vi.useFakeTimers();
		await s.deleteFile("Notes.pdf");
		await retirementRuns(s);
		vi.useRealTimers();
		expect(rejected.filter((p) => p.includes(inked)), "precondition: a stat of the ink's file rejected").not.toEqual([]);
		expect(s.pdfStore.pendingClaims().has("Notes.pdf"), "the deletion of a PDF whose ink file is gone everywhere still waits").toBe(false);
		expect(v.trashInk(), "the trash holds something").toEqual([]);
		expect(v.adapter.files.has(file), "the ink's file came back").toBe(false);
	});
});
