/** A PDF drawn on, renamed and closed on one device, synced to a second as a delete then a create: its last strokes stay. */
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
import { PdfInkStore } from "./PdfInkStore";
import { parsePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const INK = SYNCED_INK_FOLDER;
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
	synced.clear();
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
			if (!p.startsWith(INK + "/") || !p.endsWith(".json")) continue;
			const rest = p.slice(INK.length + 1);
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
	return { adapter, files, local, stat, holding, page };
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

/** One plugin session over a device's vault, with the plugin's own vault events, opens, closes and claim moves. */
function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never, INK);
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
	// The claim move a rename starts with no pane open, kept so the rename can be waited for.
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
	/** Background saves and let-goes run to their end, on the fake clock while it runs. */
	async function drain() {
		for (let i = 0; i < 5; i++) {
			if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
			else await new Promise((r) => setTimeout(r, 0));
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
	/** The pane closes as main.ts closes one: its record is let go once saved. */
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
	/** A rename made in the app on this device, and the claim move it starts. */
	async function renameFile(from: string, to: string) {
		const bytes = v.files.get(from);
		expect(bytes, `precondition: ${from} exists before the rename`).toBeDefined();
		v.files.delete(from);
		v.files.set(to, bytes!);
		for (const handler of vaultOn.get("rename") ?? []) await handler(pdfFile(v, to), from);
		await Promise.all(moves.splice(0));
		await drain();
	}
	/** Open `path`, read the ink it shows, close it. */
	async function inkAt(path: string): Promise<string> {
		const o = await open(path);
		const strokes = o.id === undefined ? [] : pdfStore.strokes(o.id).map((x) => x.id);
		await close(o.root);
		return o.failed ? "open failed" : strokes.length ? `ink [${strokes.join(",")}]` : "blank";
	}
	return { store, pdfStore, open, close, draw, deleteFile, createFile, renameFile, inkAt, drain };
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

/** Each ink file's text as both devices last had it from the sync. */
const synced = new Map<string, string>();

/** The sync copies one ink file's bytes from one device to the other. */
function syncInk(from: Vault, to: Vault, file: string) {
	const text = from.adapter.files.get(file);
	expect(text, `precondition: ${file} is on the sending device`).toBeDefined();
	to.adapter.externalWrite(file, text!);
	synced.set(file, text!);
}

/** One sync pass of a non-Markdown file, sender to receiver: a receiver's file changed since the last sync is kept and sent back. */
function syncPass(from: Vault, to: Vault, file: string): string {
	const sent = from.adapter.files.get(file);
	const last = synced.get(file);
	const here = to.adapter.files.get(file);
	if (sent === undefined || sent === last) return "nothing sent";
	if (here !== undefined && here !== last) {
		from.adapter.externalWrite(file, here);
		synced.set(file, here);
		return "receiver's kept, sent back";
	}
	to.adapter.externalWrite(file, sent);
	synced.set(file, sent);
	return "sender's taken";
}

/** The stroke ids in one live ink file (no trash, no copy). */
function liveStrokes(v: Vault, file: string): string[] {
	const text = v.adapter.files.get(file);
	return text === undefined ? [] : parsePage(text, file).data.strokes.map((s) => s.id);
}

describe("a PDF renamed just after drawing, with the ink folder synced to a second device", () => {
	it("drawn on, renamed and closed on device A; device B gets a delete then a create and pairs its older ink: A's last strokes stay in A's live ink file", async () => {
		const a = vault();
		const b = vault();
		a.files.set(OLD, doc("notes"));
		const sa = session(a);

		// A: the first stroke, saved; the PDF and its ink file reach B.
		const first = await sa.open(OLD);
		expect(first.id, "precondition: the PDF opened on an ink id").toBeDefined();
		const id = first.id!;
		const file = `${INK}/${id}.json`;
		sa.draw(id, stroke(10, "ink-0"));
		await sa.store.flush();
		await sa.close(first.root);
		expect(a.page(file), "precondition: A's ink file after the first stroke").toBe(`[ink-0] claims ${OLD}`);
		b.files.set(OLD, a.files.get(OLD)!);
		syncInk(a, b, file);
		const sb = session(b);
		await sb.drain();

		// A: the last stroke, the pane closed, the PDF renamed seconds later. A's ink file has not synced again yet.
		const second = await sa.open(OLD);
		expect(second.id, "precondition: A opens the PDF on the same ink").toBe(id);
		sa.draw(id, stroke(40, "ink-1"));
		await sa.store.flush();
		await sa.close(second.root);
		await sa.renameFile(OLD, NEW);
		expect(a.page(file), "precondition: A's ink file holds both strokes and claims the new name").toBe(`[ink-0,ink-1] claims ${NEW}`);

		// B: the rename lands as a delete of the old name, then a create of the new one 2 s later.
		const moves: string[] = [];
		const renamePath = sb.pdfStore.renamePath.bind(sb.pdfStore);
		sb.pdfStore.renamePath = (i: string, from: string, to: string, ...rest: unknown[]) => {
			if (i === id) moves.push(`${from} -> ${to}`);
			return (renamePath as (...a: unknown[]) => void)(i, from, to, ...rest);
		};
		vi.useFakeTimers();
		await sb.deleteFile(OLD);
		await clock(sb, 2_000);
		await sb.createFile(NEW, a.files.get(NEW)!);
		await clock(sb, 28_000);
		expect(moves, "precondition: B's retirement moved its ink's claim to the new name").toContain(`${OLD} -> ${NEW}`);
		const paired = b.page(file);

		// The sync, 30 s after A's last change: A's newer file goes to B; one B changed since the last sync is kept and sent back.
		const toB = syncPass(a, b, file);
		await clock(sb, 120_000);
		vi.useRealTimers();
		await sb.drain();
		const toA = syncPass(b, a, file);

		// A: the new name opened in the same session, then after a relaunch.
		const here = await sa.inkAt(NEW);
		const relaunch = await session(a).inkAt(NEW);
		const where = [...a.holding("ink-1").map((p) => `A ${p}`), ...b.holding("ink-1").map((p) => `B ${p}`)];
		const row = `SYNC-RENAME | B at the sync: ${paired} | A to B: ${toB} | B to A: ${toA} | A live: ${a.page(file)} | B live: ${b.page(file)} | A opens ${NEW}: here ${here}, relaunch ${relaunch} | ink-1 in: ${where.join("; ") || "no file"}`;
		console.info(row);
		expect(liveStrokes(a, file), `A's last stroke is not in A's live ink file (${row})`).toContain("ink-1");
	});

	it("device B opens the new name after A's file landed, inside the wait, and draws: B's pane shows A's last stroke, and it stays in A's live ink file", async () => {
		const a = vault();
		const b = vault();
		a.files.set(OLD, doc("notes"));
		const sa = session(a);

		// A: the first stroke, saved; the PDF and its ink file reach B.
		const first = await sa.open(OLD);
		expect(first.id, "precondition: the PDF opened on an ink id").toBeDefined();
		const id = first.id!;
		const file = `${INK}/${id}.json`;
		sa.draw(id, stroke(10, "ink-0"));
		await sa.store.flush();
		await sa.close(first.root);
		b.files.set(OLD, a.files.get(OLD)!);
		syncInk(a, b, file);
		const sb = session(b);
		await sb.drain();

		// A: the last stroke, the pane closed, the PDF renamed.
		const second = await sa.open(OLD);
		expect(second.id, "precondition: A opens the PDF on the same ink").toBe(id);
		sa.draw(id, stroke(40, "ink-1"));
		await sa.store.flush();
		await sa.close(second.root);
		await sa.renameFile(OLD, NEW);
		expect(a.page(file), "precondition: A's ink file holds both strokes and claims the new name").toBe(`[ink-0,ink-1] claims ${NEW}`);

		// B: the rename as a delete then a create; A's file lands at t0+30 s; B opens New.pdf at t0+40 s and draws.
		vi.useFakeTimers();
		await sb.deleteFile(OLD);
		await clock(sb, 2_000);
		await sb.createFile(NEW, a.files.get(NEW)!);
		await clock(sb, 28_000);
		const toB = syncPass(a, b, file);
		await clock(sb, 10_000);
		const pane = await sb.open(NEW);
		expect(pane.id, "precondition: B opens New.pdf on the same ink").toBe(id);
		const shown = sb.pdfStore.strokes(id).map((s) => s.id);
		sb.draw(id, stroke(70, "ink-2"));
		await sb.store.flush();
		await sb.close(pane.root);
		await clock(sb, 120_000);
		vi.useRealTimers();
		await sb.drain();
		const toA = syncPass(b, a, file);
		const row = `OPEN-IN-WAIT | A to B: ${toB} | B's pane at t0+40 s: [${shown.join(",")}] | B to A: ${toA} | A live: ${a.page(file)} | B live: ${b.page(file)}`;
		console.info(row);
		expect({ shown, aLive: liveStrokes(a, file) }, row).toEqual({ shown: ["ink-0", "ink-1"], aLive: ["ink-0", "ink-1", "ink-2"] });
	});
});
