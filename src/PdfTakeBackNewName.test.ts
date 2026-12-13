// PDF take-back under a new name: a PDF deleted with the app open, back after the wait at a path new for that deletion.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform, TFile } from "obsidian";
import { installFakeWindow } from "../test/routerHarness";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { parsePage } from "./model/PageData";
import type { InkStroke } from "./ink/Stroke";
import pluginManifest from "../manifest.json";
import HandwritingPlugin from "./main";
import { PdfInkStore } from "./pdf/PdfInkStore";

declare const process: { env: Record<string, string | undefined> };

// Every Notice the plugin shows, by its text: no open in this file may show one.
const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: unknown) {
			shown.push(typeof message === "string" ? message : "(a fragment)");
		}
		hide() {}
		setMessage() {
			return this;
		}
	},
}));

installFakeWindow();
const classSink = { add: () => {}, remove: () => {}, contains: () => false, toggle: () => false };
const fakeDocument = {
	body: { classList: classSink, querySelector: () => null, querySelectorAll: () => [], appendChild: () => {} },
	documentElement: { classList: classSink },
	head: { appendChild: () => {} },
	createElement: () => ({ classList: classSink, style: {}, appendChild: () => {}, setAttribute: () => {} }),
	addEventListener: () => {},
	removeEventListener: () => {},
	querySelector: () => null,
	querySelectorAll: () => [],
	visibilityState: "visible",
};
vi.stubGlobal("document", fakeDocument);
vi.stubGlobal("MutationObserver", class {
	observe() {}
	disconnect() {}
	takeRecords() { return []; }
});
// Obsidian's createFragment global: a sink that takes any element call.
const domSink: unknown = new Proxy(() => {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : domSink), apply: () => domSink });
vi.stubGlobal("createFragment", (fill?: (f: unknown) => void) => { fill?.(domSink); return domSink; });
// window.setInterval built on window.setTimeout, so the fake clock drives intervals too.
const intervalTimers = new Map<number, number>();
let nextInterval = 1;
Object.assign(window, {
	setInterval: (fn: () => void, ms?: number) => {
		const id = nextInterval++;
		const arm = () => { intervalTimers.set(id, window.setTimeout(() => { arm(); fn(); }, ms)); };
		arm();
		return id;
	},
	clearInterval: (id: number) => {
		const t = intervalTimers.get(id);
		if (t !== undefined) window.clearTimeout(t);
		intervalTimers.delete(id);
	},
	document: fakeDocument,
	matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
	crypto,
});

const CONFIG_DIR = ".vault-config";
const PLUGIN_DIR = `${CONFIG_DIR}/plugins/handwriting`;
const DATA_JSON = `${PLUGIN_DIR}/data.json`;
const INK = ".handwriting";
const SYNCED = "handwriting";

const P = "Docs/Lecture.pdf";
const P2 = "Docs/Lecture (synced).pdf";
const Q = "Docs/Lecture copy.pdf";
const R = "Docs/Other.pdf";
const PDF_BYTES = new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${"x".repeat(5000)}\n%%EOF\n`);
const OTHER_BYTES = new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${"y".repeat(4000)}\n%%EOF\n`);
const GRACE = 10_000;
const NOW = Date.parse("2026-11-26T12:00:00Z");
const DAY = 86_400_000;

// One call on the disk held at `path` until let go; `met` runs when the call reaches it.
type Hold = { path: string; until: Promise<void>; met: () => void };

function holdAt(path: string) {
	let reached = false;
	let letGo = (): void => {};
	const h: Hold = { path, until: new Promise<void>((r) => (letGo = r)), met: () => { reached = true; } };
	return { h, reached: () => reached, letGo: () => letGo() };
}

// A fake disk that lists folders, answers a folder stat, and can fail a listing, read or stat, act on a read, or hold a call.
class DiskAdapter extends FakeAdapter {
	listFails = new Set<string>();
	readFails = new Map<string, number>();
	reads = new Map<string, number>();
	onRead: ((path: string) => void) | undefined;
	listHold: Hold | undefined;
	readHold: Hold | undefined;
	renameHold: Hold | undefined;
	// A stat of `path` held, only when `when` says so at the call.
	statHold: (Hold & { when: () => boolean }) | undefined;
	statFails = new Map<string, Error>();
	statThrown: string[] = [];

	async rename(from: string, to: string): Promise<void> {
		const hold = this.renameHold;
		if (hold?.path === from) {
			this.renameHold = undefined;
			hold.met();
			await hold.until;
		}
		return super.rename(from, to);
	}

	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const at = path.replace(/\/$/, "");
		const hold = this.listHold;
		if (hold?.path === at) {
			this.listHold = undefined;
			hold.met();
			await hold.until;
		}
		if (this.listFails.has(at)) throw Object.assign(new Error(`EIO injected list ${at}`), { code: "EIO" });
		const pre = at === "" ? "" : `${at}/`;
		const files = new Set<string>();
		const folders = new Set<string>();
		for (const p of [...this.files.keys(), ...this.dirs]) {
			if (!p.startsWith(pre) || p === at) continue;
			const rest = p.slice(pre.length);
			const cut = rest.indexOf("/");
			if (cut >= 0) folders.add(pre + rest.slice(0, cut));
			else if (this.files.has(p)) files.add(p);
			else folders.add(p);
		}
		return { files: [...files].sort(), folders: [...folders].sort() };
	}

	async stat(path: string): Promise<{ type?: "folder"; mtime: number; size?: number } | null> {
		const hold = this.statHold;
		if (hold?.path === path && hold.when()) {
			this.statHold = undefined;
			hold.met();
			await hold.until;
		}
		const fail = this.statFails.get(path);
		if (fail) {
			this.statThrown.push(path);
			throw fail;
		}
		const f = this.files.get(path);
		if (f !== undefined) return { mtime: this.mtimes.get(path) ?? 0, size: f.length };
		if (this.dirs.has(path) || [...this.files.keys()].some((p) => p.startsWith(`${path}/`))) return { type: "folder", mtime: 0, size: 0 };
		return null;
	}

	async read(path: string): Promise<string> {
		const hold = this.readHold;
		if (hold?.path === path) {
			this.readHold = undefined;
			hold.met();
			await hold.until;
		}
		this.reads.set(path, (this.reads.get(path) ?? 0) + 1);
		this.onRead?.(path);
		const left = this.readFails.get(path) ?? 0;
		if (left > 0) {
			this.readFails.set(path, left - 1);
			throw Object.assign(new Error(`EIO injected read ${path}`), { code: "EIO" });
		}
		return super.read(path);
	}
}

function pdfTfile(path: string, size: number): TFile {
	const name = path.split("/").pop() ?? path;
	const parentPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "/";
	return Object.assign(new TFile(), {
		path,
		name,
		extension: "pdf",
		basename: name.replace(/\.pdf$/, ""),
		parent: { path: parentPath, name: parentPath.split("/").pop() },
		stat: { mtime: Date.now(), ctime: Date.now(), size },
	});
}

type Handler = (...a: unknown[]) => unknown;
type Leaf = { view: { containerEl: HTMLElement; file: TFile } };

function standInApp(disk: DiskAdapter, local: Map<string, unknown>, problems: string[]) {
	const pdfs = new Map<string, { bytes: Uint8Array; file: TFile }>();
	const unreadable = new Set<string>();
	const leaves: Leaf[] = [];
	const vaultOn = new Map<string, Handler[]>();
	const metaOn = new Map<string, Handler[]>();
	const wsOn = new Map<string, Handler[]>();
	const layoutCbs: (() => void)[] = [];
	const add = (m: Map<string, Handler[]>) => (n: string, h: Handler) => { m.set(n, [...(m.get(n) ?? []), h]); return { n, h }; };
	const offref = (m: Map<string, Handler[]>) => (ref: { n: string; h: Handler }) => { m.set(ref.n, (m.get(ref.n) ?? []).filter((h) => h !== ref.h)); };
	const fire = async (m: Map<string, Handler[]>, n: string, ...args: unknown[]) => { for (const h of m.get(n) ?? []) await h(...args); };
	const missing = (what: string) => (...a: unknown[]) => { problems.push(`stand-in has no ${what}: ${JSON.stringify(a).slice(0, 200)}`); return undefined; };
	const files = () => [...pdfs.values()].map((f) => f.file);
	const workspace = {
		layoutReady: false,
		on: add(wsOn),
		offref: offref(wsOn),
		onLayoutReady: (fn: () => void) => (workspace.layoutReady ? fn() : void layoutCbs.push(fn)),
		getLeavesOfType: (t: string) => (t === "pdf" ? [...leaves] : []),
		getActiveFile: () => null,
		getActiveViewOfType: () => null,
		getMostRecentLeaf: () => null,
		activeLeaf: null,
		iterateAllLeaves: () => {},
		trigger: () => {},
	};
	const metadataCache = { resolved: false, on: add(metaOn), offref: offref(metaOn), getFileCache: () => null, getCache: () => null };
	const app = {
		loadLocalStorage: (k: string) => (local.has(k) ? local.get(k) : null),
		saveLocalStorage: (k: string, v: unknown) => { if (v === null || v === undefined) local.delete(k); else local.set(k, v); },
		vault: {
			adapter: disk,
			configDir: CONFIG_DIR,
			on: add(vaultOn),
			offref: offref(vaultOn),
			getName: () => "pdftakeback",
			getFileByPath: (p: string) => pdfs.get(p)?.file ?? null,
			getAbstractFileByPath: (p: string) => pdfs.get(p)?.file ?? null,
			getMarkdownFiles: () => [],
			getFiles: files,
			getAllLoadedFiles: files,
			cachedRead: missing("vault.cachedRead"),
			read: missing("vault.read"),
			readBinary: async (f: TFile) => {
				const got = pdfs.get(f.path);
				if (!got) throw new Error(`ENOENT: ${f.path}`);
				if (unreadable.has(f.path)) throw new Error(`EIO: ${f.path}`);
				return got.bytes.slice().buffer;
			},
			modify: missing("vault.modify"),
			process: missing("vault.process"),
			getConfig: () => undefined,
			trash: missing("vault.trash"),
			delete: missing("vault.delete"),
			create: missing("vault.create"),
			createFolder: async (p: string) => { await disk.mkdir(p); },
		},
		workspace,
		metadataCache,
		keymap: { pushScope: () => {}, popScope: () => {} },
		scope: {},
		fileManager: { processFrontMatter: missing("fileManager.processFrontMatter") },
	};
	return {
		app,
		leaves,
		finishStartup: async () => {
			workspace.layoutReady = true;
			for (const cb of layoutCbs.splice(0)) cb();
			metadataCache.resolved = true;
			await fire(metaOn, "resolved");
		},
		// A PDF on disk before the app starts: no create event, as at a vault load.
		seed: (path: string, bytes = PDF_BYTES) => { pdfs.set(path, { bytes, file: pdfTfile(path, bytes.length) }); },
		// A PDF the vault lists whose bytes cannot be read.
		breakRead: (path: string) => { unreadable.add(path); },
		// Its bytes read again.
		mendRead: (path: string) => { unreadable.delete(path); },
		deletePdf: async (path: string) => {
			const got = pdfs.get(path);
			expect(got, `precondition: ${path} is in the vault`).toBeDefined();
			pdfs.delete(path);
			expect((vaultOn.get("delete") ?? []).length, "precondition: the plugin registered a delete handler").toBeGreaterThan(0);
			await fire(vaultOn, "delete", got?.file);
		},
		// A sync or a copy wrote the bytes at a path: the file is there, then every create handler hears it.
		createPdf: async (path: string, bytes = PDF_BYTES) => {
			const file = pdfTfile(path, bytes.length);
			pdfs.set(path, { bytes, file });
			await fire(vaultOn, "create", file);
		},
		// A sync wrote other bytes over a PDF already there: the same file, a new stat, then every modify handler hears it.
		modifyPdf: async (path: string, bytes = PDF_BYTES) => {
			const got = pdfs.get(path);
			if (!got) throw new Error(`precondition: the vault lists ${path}`);
			got.bytes = bytes;
			got.file.stat = { ...got.file.stat, mtime: Date.now(), size: bytes.length };
			await fire(vaultOn, "modify", got.file);
		},
		// The vault renamed a PDF (a file, or one file of a folder renamed): the same file under a new path, then every rename handler.
		renamePdf: async (from: string, to: string) => {
			const got = pdfs.get(from);
			if (!got) throw new Error(`precondition: the vault lists ${from}`);
			pdfs.delete(from);
			const name = to.split("/").pop() ?? to;
			const parentPath = to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : "/";
			Object.assign(got.file, { path: to, name, basename: name.replace(/\.pdf$/, ""), parent: { path: parentPath, name: parentPath.split("/").pop() } });
			pdfs.set(to, got);
			expect((vaultOn.get("rename") ?? []).length, "precondition: the plugin registered a rename handler").toBeGreaterThan(0);
			await fire(vaultOn, "rename", got.file, from);
		},
	};
}

type Plugin = Record<string, unknown> & {
	onload(): Promise<void>;
	onunload(): void;
	pdfFiles: Map<HTMLElement, string>;
	pdfInk: Map<HTMLElement, unknown>;
	pdfIds: Map<HTMLElement, string>;
	resolvePdfId(leaf: unknown, root: HTMLElement, controller: unknown): Promise<void>;
	syncPdfControllers(): void;
	deleteAllPdfInk(id: string, path?: string): Promise<void>;
	pdfTakeBackWait?(path: string): Promise<string[]> | undefined;
	pdfHeardTakeBacks?(root: HTMLElement, path: string): string[];
	pdfLeftForTrash?(id: string): boolean;
	store: { flush(): Promise<void> };
	pdfStore: { replaceAll(id: string, s: readonly InkStroke[]): void; strokes(id: string): readonly InkStroke[]; deletionAt(path: string): unknown };
};

type Session = Awaited<ReturnType<typeof start>>;

async function start(disk: DiskAdapter, local: Map<string, unknown>, problems: string[], seed: [string, typeof PDF_BYTES?][], opts: { defer?: boolean } = {}) {
	const host = standInApp(disk, local, problems);
	for (const [p, b] of seed) host.seed(p, b);
	const plugin = new (HandwritingPlugin as unknown as new (a: unknown, m: unknown) => Plugin)(host.app, {});
	const noop = () => {};
	Object.assign(plugin, {
		app: host.app,
		manifest: { id: "handwriting", version: pluginManifest.version, dir: PLUGIN_DIR },
		addCommand: (c: unknown) => c, registerView: noop, addSettingTab: noop, addRibbonIcon: () => ({ addClass: noop }),
		registerEvent: noop, registerDomEvent: noop, registerEditorExtension: noop,
		registerMarkdownPostProcessor: noop, registerObsidianProtocolHandler: noop,
		registerInterval: (id: number) => id,
		register: noop,
		addStatusBarItem: () => ({ addClass: noop, setText: noop, toggleClass: noop, remove: noop }),
		loadData: async (): Promise<unknown> => { const text = disk.files.get(DATA_JSON); return text === undefined ? null : (JSON.parse(text) as unknown); },
		saveData: async (d: unknown) => { await disk.write(DATA_JSON, JSON.stringify(d, null, 2)); },
	});
	await plugin.onload();
	if (!opts.defer) await host.finishStartup();
	// A PDF pane opened as the plugin sees one: a leaf, its controller, then the plugin's own identification.
	const open = async (path: string) => {
		const file = host.app.vault.getFileByPath(path);
		if (!(file instanceof TFile)) throw new Error(`precondition: the vault lists ${path}`);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, syncForTool() {}, unmount() {}, forgetHistory() {}, idle: true };
		host.leaves.push({ view: { containerEl: root, file } });
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await plugin.resolvePdfId({ view: { file } }, root, controller);
		return { root, id: plugin.pdfIds.get(root) ?? "" };
	};
	const close = (root: HTMLElement) => {
		host.leaves.splice(host.leaves.findIndex((l) => l.view.containerEl === root), 1);
		(root as unknown as { isConnected: boolean }).isConnected = false;
		plugin.syncPdfControllers();
	};
	// The open, then every retry run out (10 s doubling to 5 min): what the pane shows at the open and after.
	const look = async (path: string, keepOpen = false) => {
		const o = await open(path);
		const atOpen = plugin.pdfStore.strokes(o.id).length;
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		await plugin.store.flush();
		const idAfter = plugin.pdfIds.get(o.root) ?? "";
		const after = plugin.pdfStore.strokes(idAfter).length;
		if (!keepOpen) close(o.root);
		return { ...o, atOpen, idAfter, after };
	};
	const quit = async () => {
		await plugin.store.flush();
		plugin.onunload();
	};
	return { plugin, host, open, close, look, quit };
}

async function sha(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function stroke(id: string, x: number): InkStroke {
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
		bbox: { x: x - 4, y: 6, width: 18, height: 18 },
	};
}
const INK_A = [stroke("a1", 10), stroke("a2", 40), stroke("a3", 70)];
const INK_B = [stroke("b1", 15), stroke("b2", 45)];
const INK_C = [stroke("c1", 20), stroke("c2", 50), stroke("c3", 80), stroke("c4", 110)];

// The ink folders as path, sha256, and for an ink file its pageId, claimed paths and stroke count.
async function inkListing(disk: DiskAdapter): Promise<string[]> {
	const rows = ["path\tsha256\tpageId\tpdfPaths\tstrokes"];
	for (const p of [...disk.files.keys()].filter((k) => k.startsWith(`${INK}/`) || k.startsWith(`${SYNCED}/`)).sort()) {
		const text = disk.files.get(p) ?? "";
		let page = "\t\t";
		try {
			const d = parsePage(text, p).data as { pageId?: string; pdfPaths?: string[]; strokes: unknown[] };
			page = `${d.pageId ?? ""}\t${(d.pdfPaths ?? []).join("|")}\t${d.strokes.length}`;
		} catch {
			page = "\t\tunparsed";
		}
		rows.push(`${p}\t${await sha(text)}\t${page}`);
	}
	return rows;
}

// Real ink files, as the plugin writes them: a run on a disk of its own draws each stroke set on P and flushes.
async function realInk(sets: readonly (readonly InkStroke[])[]): Promise<{ family: string; texts: string[] }> {
	const disk = new DiskAdapter();
	const s = await start(disk, new Map(), [], [[P]]);
	await vi.advanceTimersByTimeAsync(1_000);
	const o = await s.open(P);
	const texts: string[] = [];
	for (const set of sets) {
		s.plugin.pdfStore.replaceAll(o.id, set);
		await s.plugin.store.flush();
		const text = disk.files.get(`${INK}/${o.id}.json`);
		if (text === undefined) throw new Error("precondition: the run wrote its ink file");
		texts.push(text);
	}
	s.close(o.root);
	await s.quit();
	return { family: o.id, texts };
}

// That file under another id or claim: the same writer's shape, two fields changed.
function as(text: string, pageId: string, paths: string[]): string {
	const obj = JSON.parse(text) as Record<string, unknown>;
	const shape = [(o: unknown) => JSON.stringify(o), (o: unknown) => JSON.stringify(o, null, 2), (o: unknown) => JSON.stringify(o, null, "\t")]
		.find((f) => f(obj) === text);
	if (!shape) throw new Error("precondition: the ink file round-trips through JSON");
	expect(obj.pageId, "precondition: the ink file names its pageId").toBeTypeOf("string");
	return shape({ ...obj, pageId, pdfPaths: paths });
}

function trashName(folder: string, id: string, stamp: number, tag = ""): string {
	return `${folder}/trash/${id}-${stamp}${tag ? `-${tag}` : ""}.json`;
}

// Node's file system for the evidence files; the stand-in is desktop, as the stub's Platform says.
async function nodeFs() {
	if (Platform.isDesktop) return await import("node:fs");
	throw new Error("the evidence files need a desktop run");
}

type Verdict = { cell: string; steps: string[]; red: string[]; disk: DiskAdapter; problems: string[]; errors: string[]; report?: boolean };

async function finish(v: Verdict): Promise<void> {
	const out = process.env.PDFTB_OUT ?? "";
	if (out) {
		const fs = await nodeFs();
		const dir = `${out}/${pluginManifest.version}-${v.cell}`;
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(`${dir}/list-end.tsv`, `${(await inkListing(v.disk)).join("\n")}\n`);
		fs.writeFileSync(`${dir}/log.txt`, `${v.disk.log.join("\n")}\n`);
		fs.writeFileSync(`${dir}/console.txt`, `${[...v.problems, ...v.errors].join("\n")}\n`);
		const end = v.report ? ["REPORT (no pass line: read by hand)"] : v.red.length ? v.red.map((l) => `RED ${l}`) : ["PASS"];
		fs.writeFileSync(`${dir}/verdict.txt`, `${[`build ${pluginManifest.version} cell ${v.cell}`, ...v.steps, ...end].join("\n")}\n`);
	}
	v.steps.push(`notices: ${shown.length ? shown.join(" | ") : "none"}`);
	if (shown.length) v.red.push(`a Notice showed: ${shown.join(" | ")}`);
	expect(v.problems, "the plugin used a part of the app this stand-in does not have").toEqual([]);
	if (!v.report) expect(v.red, `${v.cell}: the pass line`).toEqual([]);
}

function cellState(cell: string) {
	const disk = new DiskAdapter();
	const local = new Map<string, unknown>();
	const problems: string[] = [];
	const errors: string[] = [];
	for (const level of ["error", "warn"] as const) {
		vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { errors.push(`${level}: ${a.map((x) => (x instanceof Error ? x.stack ?? x.message : String(x))).join(" ")}`); });
	}
	const v: Verdict = { cell, steps: [], red: [], disk, problems, errors };
	shown.length = 0;
	return { disk, local, problems, v };
}

// Every check a cell makes on a file it put down: still there, at that name, with those bytes.
function stays(v: Verdict, path: string, text: string, what: string): void {
	const now = v.disk.files.get(path);
	v.steps.push(`${what} ${path}: ${now === undefined ? "gone" : now === text ? "same bytes" : "changed"}`);
	if (now !== text) v.red.push(`${what} ${path} ${now === undefined ? "is gone" : "changed"}`);
}

function trashOf(disk: DiskAdapter, id: string): string[] {
	return [...disk.files.keys()].filter((k) => k.includes("/trash/") && (k.split("/").pop() ?? "").startsWith(`${id}-`)).sort();
}

type RetireSpy = { mock: { results: { value: unknown }[] } };

// Each retirement begun since `from` awaited to its end; while `pending()`, the clock a minute on and again, `rounds` times at most.
async function retiredOut(s: Session, spy: RetireSpy, from: number, pending: () => boolean, rounds: number): Promise<number> {
	for (let round = 0; ; round++) {
		for (let i = 0; i < 10; i++) {
			const n = spy.mock.results.length;
			await Promise.allSettled(spy.mock.results.slice(from).map((r) => r.value as Promise<void>));
			await vi.advanceTimersByTimeAsync(0);
			if (spy.mock.results.length === n) break;
		}
		await s.plugin.store.flush();
		if (!pending() || round === rounds) return round;
		await vi.advanceTimersByTimeAsync(60_000);
	}
}

// Organic setup: P with ink, closed, deleted, and the 10 s wait run out, so the ink file went whole into trash/.
async function inkRetired(s: Session, disk: DiskAdapter, v: Verdict) {
	await vi.advanceTimersByTimeAsync(5_000);
	const first = await s.open(P);
	expect(first.id, "precondition: the PDF got an ink id").toMatch(/^pdf-/);
	s.plugin.pdfStore.replaceAll(first.id, INK_A);
	await s.plugin.store.flush();
	s.close(first.root);
	await vi.advanceTimersByTimeAsync(5_000);
	await s.plugin.store.flush();
	const live = `${INK}/${first.id}.json`;
	const bytes = disk.files.get(live);
	expect(bytes, `precondition: ${live} was written`).toBeDefined();
	await s.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s.plugin.store.flush();
	const trashed = trashOf(disk, first.id);
	expect(trashed.length, "precondition: the ink file went into trash/").toBe(1);
	expect(disk.files.get(trashed[0]!), "precondition: the trash copy has the live bytes").toBe(bytes);
	expect(disk.files.has(live), "precondition: nothing is left under the live name").toBe(false);
	v.steps.push(`setup: ${live} (${INK_A.length} strokes, claims ${P}) retired to ${trashed[0]}`);
	return { id: first.id, live, trash: trashed[0]!, bytes: bytes! };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// Every live ink file in either folder that claims `path`, with its stroke count.
function liveClaiming(disk: DiskAdapter, path: string): [string, number][] {
	const out: [string, number][] = [];
	for (const [k, text] of disk.files) {
		if (k.includes("/trash/") || !(k.startsWith(`${INK}/`) || k.startsWith(`${SYNCED}/`)) || !k.endsWith(".json")) continue;
		const d = parsePage(text, k).data;
		if ((d.pdfPaths ?? []).includes(path)) out.push([k, d.strokes.length]);
	}
	return out.sort();
}

it("PDF-BACK-NEW-NAME (bound 1, red first): P with ink deleted with the app open, the wait out, its ink in trash/; the same bytes at P2, no file there at the deletion, opened: it shows its strokes", async () => {
	const { disk, local, problems, v } = cellState("new-name-red-first");
	const s = await start(disk, local, problems, [[P]]);
	await inkRetired(s, disk, v);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.after !== INK_A.length) v.red.push(`the open at P2 shows ${seen.after} of ${INK_A.length} strokes`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 2): the ink comes back under its own id, claims P2 and not P, its strokes byte-same as the trash copy; no copy stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-whole");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	const trashStrokes = JSON.stringify(parsePage(set.bytes, set.id).data.strokes);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.idAfter !== set.id) v.red.push(`the open used ${seen.idAfter}, not ${set.id}`);
	if (seen.after !== INK_A.length) v.red.push(`the open at P2 shows ${seen.after} of ${INK_A.length} strokes`);
	const text = disk.files.get(set.live);
	if (text === undefined) v.red.push(`no live file at ${set.live}`);
	else {
		const d = parsePage(text, set.id).data;
		const claims = d.pdfPaths ?? [];
		v.steps.push(`${set.live}: claims ${claims.join("|")}, ${d.strokes.length} strokes`);
		if (claims.length !== 1 || claims[0] !== P2) v.red.push(`${set.live} claims ${claims.join("|") || "nothing"}, not ${P2} alone`);
		if (JSON.stringify(d.strokes) !== trashStrokes) v.red.push("the live strokes are not the trash copy's");
	}
	if (trashOf(disk, set.id).length) v.red.push(`ink in trash/: ${trashOf(disk, set.id).join(", ")}`);
	const claimers = liveClaiming(disk, P2);
	if (claimers.length !== 1) v.red.push(`live ink files claiming ${P2}: ${claimers.map(([k, n]) => `${k} (${n})`).join(", ") || "none"}`);
	await finish(v);
});

const P3 = "Docs/Lecture (2).pdf";
const N1 = "Docs/Lecture (a).pdf";
const N2 = "Docs/Lecture (b).pdf";
const Z = "Docs/Gone.pdf";

// The stamp in a trash name `<id>-<stamp>.json`.
function stampOf(trash: string, id: string): number {
	const name = trash.split("/").pop() ?? "";
	return Number(name.slice(id.length + 1).replace(/\.json$/, "").split("-")[0]);
}

function allTrash(disk: DiskAdapter): string[] {
	return [...disk.files.keys()].filter((k) => k.includes("/trash/")).sort();
}

function claimsIn(disk: DiskAdapter, path: string): string[] | undefined {
	const text = disk.files.get(path);
	return text === undefined ? undefined : parsePage(text, path).data.pdfPaths ?? [];
}

// The open at `at` after every retry: no stroke shown, each trash copy byte-same, nothing live under `live`.
async function blankAt(s: Session, v: Verdict, at: string, kept: readonly (readonly [string, string])[], live?: string): Promise<void> {
	const seen = await s.look(at);
	v.steps.push(`open ${at}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.atOpen !== 0 || seen.after !== 0) v.red.push(`the open at ${at} shows ${seen.atOpen} at open, ${seen.after} after, not 0`);
	for (const [path, text] of kept) stays(v, path, text, "trash copy");
	if (live !== undefined && v.disk.files.has(live)) v.red.push(`a live ${live} appeared`);
}

// Open `at`, draw `ink`, close, and let the save land: the id and its live name.
async function drawOn(s: Session, at: string, ink: readonly InkStroke[]): Promise<{ id: string; live: string }> {
	const o = await s.open(at);
	s.plugin.pdfStore.replaceAll(o.id, ink);
	await s.plugin.store.flush();
	s.close(o.root);
	await vi.advanceTimersByTimeAsync(5_000);
	await s.plugin.store.flush();
	return { id: o.id, live: `${INK}/${o.id}.json` };
}

for (const row of ["stood", "other-bytes"] as const) {
	it(`PDF-BACK-NEW-NAME (bound 3, ${row}): ${row === "stood" ? "Q, the same bytes, stood at P's deletion" : "R held other bytes at P's deletion and takes P's bytes after the wait"}; opened: blank, P's ink stays in trash/`, async () => {
		const { disk, local, problems, v } = cellState(`new-name-${row}`);
		const s = await start(disk, local, problems, row === "stood" ? [[P], [Q]] : [[P], [R, OTHER_BYTES]]);
		const set = await inkRetired(s, disk, v);
		const at = row === "stood" ? Q : R;
		if (row === "other-bytes") await s.host.modifyPdf(R, PDF_BYTES);
		await blankAt(s, v, at, [[set.trash, set.bytes]], set.live);
		await finish(v);
	});
}

it("PDF-BACK-NEW-NAME (bound 4, claims first): a trash copy of another id that claims P2, older than P's, comes back at P2; P's copy stays", async () => {
	const { disk, local, problems, v } = cellState("new-name-claims-first");
	const ink = await realInk([INK_C]);
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	expect(ink.family, "precondition: the same bytes give the same family").toBe(set.id);
	const X2 = `${set.id}-2`;
	const own = trashName(INK, X2, stampOf(set.trash, set.id) - DAY);
	disk.files.set(own, as(ink.texts[0]!, X2, [P2]));
	v.steps.push(`trash: ${own} (${INK_C.length} strokes, claims ${P2}), a day older than ${set.trash}`);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.idAfter !== X2) v.red.push(`the open used ${seen.idAfter}, not ${X2}`);
	if (seen.after !== INK_C.length) v.red.push(`the open at P2 shows ${seen.after} of ${INK_C.length} strokes`);
	stays(v, set.trash, set.bytes, "P's trash copy");
	if (disk.files.has(set.live)) v.red.push(`a live ${set.live} appeared`);
	await finish(v);
});

for (const row of ["wipe-newer", "wipe-other-id"] as const) {
	it(`PDF-BACK-NEW-NAME (bound 4, ${row}): P's ink retired, a Delete all copy ${row === "wipe-newer" ? "of the same id, newer" : "of another id, older"}, both claiming P; P2 opens blank, both stay`, async () => {
		const { disk, local, problems, v } = cellState(`new-name-${row}`);
		const ink = await realInk([INK_B]);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		expect(ink.family, "precondition: the same bytes give the same family").toBe(set.id);
		const stamp = stampOf(set.trash, set.id);
		const wid = row === "wipe-newer" ? set.id : `${set.id}-2`;
		const wipe = trashName(INK, wid, row === "wipe-newer" ? stamp + 1_000 : stamp - DAY, "wipe");
		const wipeText = as(ink.texts[0]!, wid, [P]);
		disk.files.set(wipe, wipeText);
		v.steps.push(`trash: ${wipe} (${INK_B.length} strokes, claims ${P})`);
		await s.host.createPdf(P2);
		await blankAt(s, v, P2, [[set.trash, set.bytes], [wipe, wipeText]], set.live);
		await finish(v);
	});
}

// Q is deleted before P2 opens (P2 made first, so not new for Q's deletion): no other PDF of these bytes stands, and
// only the block under test keeps P's ink in trash/.
it("PDF-BACK-NEW-NAME (bound 4, live file): Q, which stood, opened after the wait on the trashed id and drawn on, then deleted; P2, made before that, opened in Q's wait: blank, Q's file and the trash copy stay", async () => {
	const { disk, local, problems, v } = cellState("new-name-live-file");
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	const q = await drawOn(s, Q, INK_B);
	expect(q.id, "precondition: Q is handed the trashed id").toBe(set.id);
	const qBytes = disk.files.get(set.live);
	expect(qBytes, "precondition: Q's ink file is written under that id").toBeDefined();
	await s.host.createPdf(P2);
	// Past the 90 s create mark, so P2 stood at Q's delete.
	await vi.advanceTimersByTimeAsync(91_000);
	await s.host.deletePdf(Q);
	v.steps.push(`Q opened as ${q.id}, ${INK_B.length} strokes, closed; live ${set.live}; ${P2} made; 91 s; Q deleted`);
	const o = await s.open(P2);
	const shown = s.plugin.pdfStore.strokes(o.id).length;
	v.steps.push(`open ${P2} in Q's wait: id ${o.id}, ${shown} strokes`);
	if (shown !== 0) v.red.push(`the open at ${P2} shows ${shown} strokes, not 0`);
	stays(v, set.trash, set.bytes, "trash copy");
	stays(v, set.live, qBytes!, "Q's live file");
	s.close(o.root);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 4, held id): Q, which stood, open undrawn on the trashed id, then deleted, its pane still open; P2, made before that, opens blank, the trash copy stays", async () => {
	const { disk, local, problems, v } = cellState("new-name-held-id");
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	const q = await s.open(Q);
	expect(q.id, "precondition: Q is handed the trashed id").toBe(set.id);
	expect(disk.files.has(set.live), "precondition: the undrawn copy wrote no ink file").toBe(false);
	await s.host.createPdf(P2);
	// Past the 90 s create mark, so P2 stood at Q's delete.
	await vi.advanceTimersByTimeAsync(91_000);
	await s.host.deletePdf(Q);
	expect(s.plugin.pdfIds.get(q.root), "precondition: Q's pane still holds the trashed id").toBe(set.id);
	v.steps.push(`Q opened as ${q.id}, undrawn, pane open; ${P2} made; 91 s; Q deleted`);
	await blankAt(s, v, P2, [[set.trash, set.bytes]], set.live);
	if (s.plugin.pdfIds.get(q.root) !== set.id) v.red.push(`Q's pane moved off ${set.id}`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 4, a leave): ink that left P by a leave this session, P deleted and its wait out; P2 opens blank, the leave file stays", async () => {
	const { disk, local, problems, v } = cellState("new-name-leave");
	const ink = await realInk([INK_B, INK_C]);
	const X = ink.family;
	const X2 = `${X}-2`;
	disk.files.set(`${INK}/${X}.json`, as(ink.texts[0]!, X, [P]));
	disk.files.set(`${INK}/${X2}.json`, as(ink.texts[1]!, X2, [P]));
	const s = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const leaves = s.plugin as unknown as { pairedInkLeaves(id: string, path: string, from: string): Promise<void>; pdfLeftForTrash(id: string): boolean };
	await leaves.pairedInkLeaves(X2, P, X);
	await s.plugin.store.flush();
	const left = trashOf(disk, X2);
	expect(left.length, "precondition: the leave moved the found ink into trash/").toBe(1);
	expect(leaves.pdfLeftForTrash(X2), "precondition: the session knows that leave").toBe(true);
	const leftText = disk.files.get(left[0]!)!;
	disk.files.delete(`${INK}/${X}.json`);
	await s.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s.plugin.store.flush();
	v.steps.push(`leave: ${X2} -> ${left[0]}, claims P; ${INK}/${X}.json gone; P deleted, wait out; trash now ${allTrash(disk).join(", ")}`);
	expect(allTrash(disk), "precondition: the leave file is the only trash copy").toEqual(left);
	await s.host.createPdf(P2);
	await blankAt(s, v, P2, [[left[0]!, leftText]], `${INK}/${X2}.json`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 4, moved on): the pane on P2 closes as its take-back reads P's trash copy; nothing comes back, the copy stays", async () => {
	const { disk, local, problems, v } = cellState("new-name-moved-on");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P2);
	let closed = false;
	disk.onRead = (path) => {
		const leaf = s.host.leaves.find((l) => l.view.file.path === P2);
		if (path !== set.trash || !leaf) return;
		s.close(leaf.view.containerEl);
		closed = true;
		disk.onRead = undefined;
	};
	await s.open(P2);
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await s.plugin.store.flush();
	v.steps.push(`pane on ${P2} closed at the read of ${set.trash}: ${closed}`);
	expect(closed, "precondition: the open read P's trash copy").toBe(true);
	stays(v, set.trash, set.bytes, "trash copy");
	if (disk.files.has(set.live)) v.red.push(`a live ${set.live} appeared`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 5): P and P3, the same bytes on two ids, both deleted and retired; P2 opens blank, both copies stay", async () => {
	const { disk, local, problems, v } = cellState("new-name-two-ids");
	const s = await start(disk, local, problems, [[P], [P3]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const drawn = [await drawOn(s, P, INK_A), await drawOn(s, P3, INK_B)];
	expect(new Set(drawn.map((d) => d.id)).size, "precondition: P and P3 hold two ids").toBe(2);
	for (const at of [P, P3]) {
		await s.host.deletePdf(at);
		await vi.advanceTimersByTimeAsync(GRACE + 1_000);
		await s.plugin.store.flush();
	}
	const kept = allTrash(disk).map((k) => [k, disk.files.get(k)!] as const);
	v.steps.push(`P (${drawn[0]!.id}) and P3 (${drawn[1]!.id}) deleted, each wait out; trash ${kept.map(([k]) => k).join(", ")}`);
	expect(kept.length, "precondition: both inks went into trash/").toBe(2);
	await s.host.createPdf(P2);
	await blankAt(s, v, P2, kept);
	for (const d of drawn) if (disk.files.has(d.live)) v.red.push(`a live ${d.live} appeared`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 6, relaunch): P's ink retired, the app quit and started again; P2 opened: blank, the ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-relaunch");
	const s1 = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s1, disk, v);
	await s1.quit();
	const s2 = await start(disk, local, problems, []);
	await vi.advanceTimersByTimeAsync(5_000);
	await s2.host.createPdf(P2);
	await blankAt(s2, v, P2, [[set.trash, set.bytes]], set.live);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 6, restored at load): P deleted, the app quit inside the wait, the deletion restored and retired in the next session; P2 opened: blank, the ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-restored");
	const s1 = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const d = await drawOn(s1, P, INK_A);
	const bytes = disk.files.get(d.live);
	expect(bytes, `precondition: ${d.live} was written`).toBeDefined();
	await s1.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(3_000);
	await s1.quit();
	expect(disk.files.get(d.live), "precondition: the ink is still live at the quit").toBe(bytes);
	const s2 = await start(disk, local, problems, []);
	await vi.advanceTimersByTimeAsync(GRACE + 5_000);
	await s2.plugin.store.flush();
	const trashed = trashOf(disk, d.id);
	v.steps.push(`P deleted, quit 3 s in; next session: trash ${trashed.join(", ")}`);
	expect(trashed.length, "precondition: the restored deletion retired the ink in the next session").toBe(1);
	await s2.host.createPdf(P2);
	await blankAt(s2, v, P2, [[trashed[0]!, disk.files.get(trashed[0]!)!]], d.live);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (claims off the road): P back at its own name takes a copy that claims P and a gone name; the ink still claims both", async () => {
	const { disk, local, problems, v } = cellState("new-name-road-one-claims");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	disk.files.set(set.trash, as(set.bytes, set.id, [P, Z]));
	v.steps.push(`${set.trash} set to claim ${P}|${Z}`);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`open ${P}: id ${seen.idAfter}, ${seen.after} strokes after 11 min; ${set.live} claims ${claimsIn(disk, set.live)?.join("|") ?? "(no file)"}`);
	if (seen.after !== INK_A.length) v.red.push(`P shows ${seen.after} of ${INK_A.length} strokes`);
	if (JSON.stringify(claimsIn(disk, set.live)) !== JSON.stringify([P, Z])) v.red.push(`${set.live} claims ${claimsIn(disk, set.live)?.join("|") ?? "(no file)"}, not ${P}|${Z}`);
	await finish(v);
});

// R holds other bytes: the other ink claims a standing file, and no other PDF of these bytes stands (bound 9).
it("PDF-BACK-NEW-NAME (claims off the road): another ink of these bytes claims R and P; P2 takes P's ink back; that ink still claims R and P, byte-same", async () => {
	const { disk, local, problems, v } = cellState("new-name-other-claims-stay");
	const ink = await realInk([INK_B]);
	const s = await start(disk, local, problems, [[P], [R, OTHER_BYTES]]);
	const set = await inkRetired(s, disk, v);
	expect(ink.family, "precondition: the same bytes give the same family").toBe(set.id);
	const other = `${INK}/${set.id}-3.json`;
	const otherText = as(ink.texts[0]!, `${set.id}-3`, [R, P]);
	disk.files.set(other, otherText);
	v.steps.push(`${other} (${INK_B.length} strokes) claims ${R}|${P}`);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.idAfter}, ${seen.after} strokes after 11 min; ${set.live} claims ${claimsIn(disk, set.live)?.join("|") ?? "(no file)"}`);
	if (seen.after !== INK_A.length) v.red.push(`the open at P2 shows ${seen.after} of ${INK_A.length} strokes`);
	stays(v, other, otherText, "the other ink");
	await finish(v);
});

// The held claim comes back as the opened path and `from` loses it; the unheld one rides `from`.
it("PDF-BACK-NEW-NAME (claims off the road): another ink of these bytes claims R and P; P's ink claims P and a gone name Z; P2 takes it back: it claims P2 once, its trash copy set aside byte-same", async () => {
	const { disk, local, problems, v } = cellState("new-name-held-beside-unheld");
	const ink = await realInk([INK_B]);
	const s = await start(disk, local, problems, [[P], [R, OTHER_BYTES]]);
	const set = await inkRetired(s, disk, v);
	const both = as(set.bytes, set.id, [P, Z]);
	disk.files.set(set.trash, both);
	const other = `${INK}/${set.id}-3.json`;
	const otherText = as(ink.texts[0]!, `${set.id}-3`, [R, P]);
	disk.files.set(other, otherText);
	v.steps.push(`${set.trash} set to claim ${P}|${Z}; ${other} (${INK_B.length} strokes) claims ${R}|${P}`);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	await s.plugin.store.flush();
	const claims = claimsIn(disk, set.live);
	const aside = [...disk.files.keys()].filter((k) => k.includes("/trash/") && (k.split("/").pop() ?? "").startsWith(`${set.id}-`) && k.endsWith("-superseded.json"));
	v.steps.push(`open ${P2}: id ${seen.idAfter}, ${seen.after} strokes after 11 min; ${set.live} claims ${claims?.join("|") ?? "(no file)"}; set aside: ${aside.join(", ") || "none"}`);
	if (seen.after !== INK_A.length) v.red.push(`the open at P2 shows ${seen.after} of ${INK_A.length} strokes`);
	if (JSON.stringify(claims) !== JSON.stringify([P2])) v.red.push(`${set.live} claims ${claims?.join("|") ?? "(no file)"}, not ${P2} once`);
	if (aside.length !== 1 || disk.files.get(aside[0]!) !== both) v.red.push(`the trash copy is not set aside byte-same (set aside: ${aside.join(", ") || "none"})`);
	stays(v, other, otherText, "the other ink");
	await finish(v);
});

for (const [row, to] of [["file", "Docs/Lecture copy moved.pdf"], ["folder", "Moved/Lecture copy.pdf"]] as const) {
	it(`PDF-BACK-NEW-NAME (stood, renamed after, ${row}): Q stood at P's deletion and is renamed after the wait; opened under its new name: blank, P's ink stays in trash/`, async () => {
		const { disk, local, problems, v } = cellState(`new-name-stood-renamed-${row}`);
		const s = await start(disk, local, problems, [[P], [Q]]);
		const set = await inkRetired(s, disk, v);
		await s.host.renamePdf(Q, to);
		v.steps.push(`${Q} renamed to ${to}`);
		await blankAt(s, v, to, [[set.trash, set.bytes]], set.live);
		await finish(v);
	});
}

it("PDF-BACK-NEW-NAME (renamed during the open): P2 renamed to P3 while its take-back reads P's trash copy; it shows its strokes and the ink claims P3 alone", async () => {
	const { disk, local, problems, v } = cellState("new-name-renamed-mid-open");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P2);
	const at = holdAt(set.trash);
	disk.readHold = at.h;
	const opening = s.open(P2);
	await vi.waitFor(() => expect(at.reached(), "precondition: the open reached P's trash copy").toBe(true));
	await s.host.renamePdf(P2, P3);
	at.letGo();
	const o = await opening;
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await s.plugin.store.flush();
	const idAfter = s.plugin.pdfIds.get(o.root) ?? "";
	const after = s.plugin.pdfStore.strokes(idAfter).length;
	v.steps.push(`${P2} renamed to ${P3} during the trash read: id ${idAfter}, ${after} strokes after 11 min; ${set.live} claims ${claimsIn(disk, set.live)?.join("|") ?? "(no file)"}`);
	if (after !== INK_A.length) v.red.push(`the pane shows ${after} of ${INK_A.length} strokes`);
	if (JSON.stringify(claimsIn(disk, set.live)) !== JSON.stringify([P3])) v.red.push(`${set.live} claims ${claimsIn(disk, set.live)?.join("|") ?? "(no file)"}, not ${P3} alone`);
	await finish(v);
});

// Other bytes at P: no copy of these bytes comes (bound 9), so only the rule looked at again keeps the ink.
for (const [row, bytes] of [["other bytes", OTHER_BYTES], ["these bytes", PDF_BYTES]] as const) it(`PDF-BACK-NEW-NAME (P back during the take-back, ${row}): a PDF of ${row} is made at P while P2's take-back checks the live name; P2 opens blank, the ink stays in trash/`, async () => {
	const { disk, local, problems, v } = cellState(`new-name-p-back-mid-${row.replace(" ", "-")}`);
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P2);
	const at = holdAt(set.live);
	disk.statHold = { ...at.h, when: () => /at (async )?absent \(.*PdfTakeBack\.ts/.test(new Error().stack ?? "") };
	let done = false;
	const seeing = s.look(P2).finally(() => {
		done = true;
	});
	await vi.waitFor(() => expect(at.reached() || done).toBe(true));
	if (at.reached()) await s.host.createPdf(P, bytes);
	else v.red.push(`the take-back at ${P2} never checked ${set.live}`);
	v.steps.push(`take-back checked ${set.live}: ${at.reached()}; ${P} made then: ${at.reached()}`);
	at.letGo();
	const seen = await seeing;
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.after !== 0) v.red.push(`the open at P2 shows ${seen.after} strokes, not 0`);
	stays(v, set.trash, set.bytes, "trash copy");
	await finish(v);
});

it("PDF-BACK-NEW-NAME (newest of the id): a newer trash copy of the same id claims a name no deletion this session ended; P2 opens blank, both stay", async () => {
	const { disk, local, problems, v } = cellState("new-name-newest-of-id");
	const ink = await realInk([INK_C]);
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	expect(ink.family, "precondition: the same bytes give the same family").toBe(set.id);
	const newer = trashName(INK, set.id, stampOf(set.trash, set.id) + 1_000);
	const newerText = as(ink.texts[0]!, set.id, [Z]);
	disk.files.set(newer, newerText);
	v.steps.push(`trash: ${newer} (${INK_C.length} strokes, claims ${Z}), newer than ${set.trash}`);
	await s.host.createPdf(P2);
	await blankAt(s, v, P2, [[set.trash, set.bytes], [newer, newerText]], set.live);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (tied in the wait): P and P3 on two ids deleted; N1 and N2 opened in the wait tie blank; P3's ink comes back at P3; N1 opened again: blank, P's ink stays", async () => {
	const { disk, local, problems, v } = cellState("new-name-tied");
	const retirements = vi.spyOn(PdfInkStore.prototype as never as { retireDeletedPath(...a: unknown[]): Promise<void> }, "retireDeletedPath");
	const s = await start(disk, local, problems, [[P], [P3]]);
	// Past the 90 s create mark, so P and P3 stood at each other's delete.
	await vi.advanceTimersByTimeAsync(91_000);
	const [d1, d2] = [await drawOn(s, P, INK_A), await drawOn(s, P3, INK_B)];
	expect(d1!.id, "precondition: P and P3 hold two ids").not.toBe(d2!.id);
	await s.host.deletePdf(P);
	await s.host.deletePdf(P3);
	await vi.advanceTimersByTimeAsync(1_000);
	await s.host.createPdf(N1);
	await s.host.createPdf(N2);
	const n = [await s.open(N1), await s.open(N2)];
	const shownAt = n.map((o) => s.plugin.pdfStore.strokes(o.id).length);
	v.steps.push(`in the wait: ${N1} id ${n[0]!.id} (${shownAt[0]}), ${N2} id ${n[1]!.id} (${shownAt[1]})`);
	expect(shownAt, "precondition: the tied opens are blank").toEqual([0, 0]);
	for (const o of n) s.close(o.root);
	// Either delete can run past its grace (a retry, or a read on real time); the cell awaits each retirement to its end.
	const waitingAt = (p: string) => (s.plugin.pdfStore as unknown as { deletionAt(p: string): unknown }).deletionAt(p) !== undefined;
	const from = retirements.mock.results.length;
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	const extra = await retiredOut(s, retirements, from, () => waitingAt(P) || waitingAt(P3), 12);
	v.steps.push(`P's or P3's delete still waiting after the grace: ${extra} more minutes`);
	// Both deletions' state, for each precondition below.
	const state = () => {
		const inkFiles = [...disk.files.keys()].filter((k) => k.endsWith(".json") && !k.includes("/trash/")).join(", ");
		return `trash ${allTrash(disk).join(", ")}; ink ${inkFiles}; ${d1!.id} claims ${JSON.stringify(claimsIn(disk, d1!.live))}; ${d2!.id} claims ${JSON.stringify(claimsIn(disk, d2!.live))}; P delete pending ${waitingAt(P)}; P3 delete pending ${waitingAt(P3)} after ${extra} more minutes`;
	};
	expect(waitingAt(P) || waitingAt(P3), `precondition: P's and P3's deletes ended; ${state()}`).toBe(false);
	const t1 = trashOf(disk, d1!.id).filter((k) => !trashOf(disk, d2!.id).includes(k));
	expect(t1.length, `precondition: P's ink went into trash/; ${state()}`).toBe(1);
	expect(trashOf(disk, d2!.id).length, `precondition: P3's ink went into trash/; ${state()}`).toBe(1);
	const t1Text = disk.files.get(t1[0]!)!;
	await s.host.createPdf(P3);
	const back = await s.look(P3);
	v.steps.push(`${P3} back: id ${back.idAfter}, ${back.after} strokes`);
	expect(back.after, "precondition: P3's own ink came back at P3").toBe(INK_B.length);
	// No other PDF of these bytes may stand at N1's open (bound 9): P3 and N2 deleted, P3's ink retired a second time.
	await s.host.deletePdf(P3);
	await s.host.deletePdf(N2);
	const again = retirements.mock.results.length;
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	const extra2 = await retiredOut(s, retirements, again, () => waitingAt(P3) || waitingAt(N2), 12);
	expect(waitingAt(P3) || waitingAt(N2), `precondition: P3's and N2's deletes ended; P3 pending ${waitingAt(P3)}, N2 pending ${waitingAt(N2)} after ${extra2} more minutes; trash ${allTrash(disk).join(", ")}`).toBe(false);
	expect(trashOf(disk, d2!.id).filter((k) => !t1.includes(k)).length, "precondition: P3's ink went into trash/ again").toBe(1);
	v.steps.push(`${P3} and ${N2} deleted, wait out; trash ${allTrash(disk).join(", ")}`);
	await blankAt(s, v, N1, [[t1[0]!, t1Text]], d1!.live);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (heard before the layout): P deleted before the vault's list is full, the wait out; Q of these bytes, there all along, listed only then; Q opened: blank, P's ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-before-layout");
	const s1 = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const d = await drawOn(s1, P, INK_A);
	await s1.quit();
	const s2 = await start(disk, local, problems, [[P]], { defer: true });
	await s2.host.deletePdf(P);
	await s2.host.finishStartup();
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s2.plugin.store.flush();
	const trashed = trashOf(disk, d.id);
	expect(trashed.length, "precondition: P's ink went into trash/").toBe(1);
	s2.host.seed(Q);
	v.steps.push(`P deleted before the layout, wait out, trash ${trashed.join(", ")}; Q listed after`);
	await blankAt(s2, v, Q, [[trashed[0]!, disk.files.get(trashed[0]!)!]], d.live);
	await finish(v);
});

const Q2 = "Docs/Lecture copy 2.pdf";
const U = "Docs/Unread.pdf";

it("PDF-BACK-NEW-NAME (bound 9, a copy stands): P with ink and Q, the same bytes, no ink; P deleted, the wait out; Q duplicated to Q2, Q2 opened: blank, P's ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-copy-stands");
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(Q2);
	v.steps.push(`${Q} duplicated to ${Q2}`);
	await blankAt(s, v, Q2, [[set.trash, set.bytes]], set.live);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (bound 9, unreadable): P's ink retired; a PDF the vault lists, its bytes unreadable, stands; P2 opened: blank, P's ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-copy-unreadable");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	s.host.seed(U);
	s.host.breakRead(U);
	await s.host.createPdf(P2);
	v.steps.push(`${U} listed, unreadable; ${P2} made`);
	await blankAt(s, v, P2, [[set.trash, set.bytes]], set.live);
	await finish(v);
});

// Whether the saved list of waiting deletions has the one at `path` as tried and put off.
function putOff(local: Map<string, unknown>, path: string): boolean {
	return [...local.values()].some((text) => {
		if (typeof text !== "string" || !text.startsWith("[")) return false;
		try {
			return (JSON.parse(text) as { path?: string; deferred?: unknown }[]).some((d) => d.path === path && Array.isArray(d.deferred));
		} catch {
			return false;
		}
	});
}

// Organic setup: P with ink, closed, deleted with the app open; U, other bytes, unreadable at the 10 s, so the deletion is put off.
async function inkPutOff(s: Session, disk: DiskAdapter, local: Map<string, unknown>, v: Verdict) {
	await vi.advanceTimersByTimeAsync(5_000);
	const first = await s.open(P);
	expect(first.id, "precondition: the PDF got an ink id").toMatch(/^pdf-/);
	s.plugin.pdfStore.replaceAll(first.id, INK_A);
	await s.plugin.store.flush();
	s.close(first.root);
	await vi.advanceTimersByTimeAsync(5_000);
	await s.plugin.store.flush();
	const live = `${INK}/${first.id}.json`;
	const bytes = disk.files.get(live);
	expect(bytes, `precondition: ${live} was written`).toBeDefined();
	await s.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(1_000);
	s.host.breakRead(U);
	await s.host.createPdf(U, OTHER_BYTES);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await vi.waitFor(() => expect(putOff(local, P), "precondition: the deletion was tried at its 10 s and put off").toBe(true));
	await s.plugin.store.flush();
	expect(trashOf(disk, first.id), "precondition: the deletion waits past its grace, U unread").toEqual([]);
	expect(disk.files.get(live), "precondition: the ink file stands while the deletion waits").toBe(bytes);
	expect(s.plugin.pdfStore.deletionAt(P), "precondition: the deletion still waits").toBeDefined();
	v.steps.push(`setup: ${live} (${INK_A.length} strokes, claims ${P}); ${P} deleted; ${U} unread at the 10 s, the deletion put off`);
	return { id: first.id, live, bytes: bytes! };
}

// Fake time in 1 s steps until no deletion waits at `path`, each step given real time to end: the fake seconds, or -1 past `mostMs`.
async function untilEnded(s: Session, path: string, mostMs: number): Promise<number> {
	const ended = (): boolean => s.plugin.pdfStore.deletionAt(path) === undefined;
	for (let spent = 0; spent <= mostMs; spent += 1_000) {
		if (await vi.waitFor(() => expect(ended()).toBe(true), { timeout: 30, interval: 1 }).then(() => true, () => false)) return spent;
		await vi.advanceTimersByTimeAsync(1_000);
	}
	return -1;
}

it("PDF-BACK-NEW-NAME (bound 10, deferred once): P deleted with the app open; U, other bytes, made in the wait and unreadable, so the deletion waits one retry; U read again, the wait ends clean; the same bytes at P2, made after, opened: it shows its strokes", async () => {
	const { disk, local, problems, v } = cellState("new-name-deferred-once");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkPutOff(s, disk, local, v);
	s.host.mendRead(U);
	const waited = await untilEnded(s, P, 11 * 60_000);
	await s.plugin.store.flush();
	const trashed = trashOf(disk, set.id);
	v.steps.push(`${U} read again; the deletion ended ${waited < 0 ? "at no retry in 11 min" : `${waited / 1000} s on`}; trash ${trashed.join(", ") || "none"}`);
	expect(trashed.length, "precondition: a retry ended clean and the ink file went into trash/").toBe(1);
	expect(disk.files.get(trashed[0]!), "precondition: the trash copy has the live bytes").toBe(set.bytes);
	expect(disk.files.has(set.live), "precondition: nothing is left under the live name").toBe(false);
	await vi.advanceTimersByTimeAsync(60_000);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.idAfter !== set.id) v.red.push(`the open used ${seen.idAfter}, not ${set.id}`);
	if (seen.after !== INK_A.length) v.red.push(`the open at P2 shows ${seen.after} of ${INK_A.length} strokes`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (opened while put off): P deleted with the app open; U, other bytes, unreadable, so the deletion is put off; the same bytes at P2, made after that, opened while the deletion waits: blank, P's ink file stays as it was", async () => {
	const { disk, local, problems, v } = cellState("new-name-opened-while-put-off");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkPutOff(s, disk, local, v);
	await s.host.createPdf(P2);
	v.steps.push(`${P2} made after the deletion was put off`);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter}); a deletion waits at ${P}: ${s.plugin.pdfStore.deletionAt(P) !== undefined}`);
	if (seen.atOpen !== 0 || seen.after !== 0) v.red.push(`the open at ${P2} shows ${seen.atOpen} at open, ${seen.after} after, not 0`);
	if (seen.id === set.id || seen.idAfter === set.id) v.red.push(`the open at ${P2} used ${set.id}`);
	stays(v, set.live, set.bytes, "ink file");
	const claims = claimsIn(disk, set.live);
	v.steps.push(`${set.live}: claims ${claims?.join("|") ?? "no file"}`);
	if (claims?.length !== 1 || claims[0] !== P) v.red.push(`${set.live} claims ${claims?.join("|") ?? "no file"}, not ${P} alone`);
	const trash = allTrash(disk);
	if (trash.length) v.red.push(`trash/ holds ${trash.join(", ")}`);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (old path back): P2 takes P's ink back; P's bytes back at P after, opened: blank; P2 opened again: it keeps its strokes, the ink claims P2 alone", async () => {
	const { disk, local, problems, v } = cellState("new-name-old-path-back");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P2);
	const took = await s.look(P2);
	v.steps.push(`open ${P2}: id ${took.idAfter}, ${took.after} after 11 min`);
	expect(took.after, "precondition: P2 took P's ink back").toBe(INK_A.length);
	await s.host.createPdf(P);
	const atP = await s.look(P);
	v.steps.push(`open ${P}: id ${atP.id}, ${atP.atOpen} at open, ${atP.after} after 11 min (id ${atP.idAfter})`);
	if (atP.atOpen !== 0 || atP.after !== 0) v.red.push(`the open at ${P} shows ${atP.atOpen} at open, ${atP.after} after, not 0`);
	if (atP.idAfter === set.id) v.red.push(`the open at ${P} took ${set.id}`);
	const again = await s.look(P2);
	v.steps.push(`open ${P2} again: id ${again.idAfter}, ${again.after} after 11 min`);
	if (again.idAfter !== set.id || again.after !== INK_A.length) v.red.push(`${P2} again shows ${again.after} of ${INK_A.length} strokes on ${again.idAfter}`);
	const claims = claimsIn(disk, set.live);
	v.steps.push(`${set.live}: claims ${claims?.join("|") ?? "no file"}`);
	if (claims?.length !== 1 || claims[0] !== P2) v.red.push(`${set.live} claims ${claims?.join("|") ?? "no file"}, not ${P2} alone`);
	await finish(v);
});

// P's ink retired, then another PDF at P deleted too: the second deletion of the path P's ink claims.
async function pathDeletedAgain(s: Session, disk: DiskAdapter, v: Verdict) {
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P, OTHER_BYTES);
	await s.host.deletePdf(P);
	v.steps.push(`${P} made again with other bytes and deleted`);
	return set;
}

it("PDF-BACK-NEW-NAME (waiting now): P's ink retired; another PDF at P deleted; P2, the same bytes as P's ink, made and opened in that wait: blank, P's ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-waiting-now");
	const s = await start(disk, local, problems, [[P]]);
	const set = await pathDeletedAgain(s, disk, v);
	await vi.advanceTimersByTimeAsync(1_000);
	await s.host.createPdf(P2);
	v.steps.push(`${P2} made 1 s into the wait`);
	await blankAt(s, v, P2, [[set.trash, set.bytes]], set.live);
	await finish(v);
});

it("PDF-BACK-NEW-NAME (deleted twice): P's ink retired; another PDF at P deleted, that wait out too; P2, the same bytes as P's ink, made and opened: blank, P's ink stays in trash/", async () => {
	const { disk, local, problems, v } = cellState("new-name-deleted-twice");
	const s = await start(disk, local, problems, [[P]]);
	const set = await pathDeletedAgain(s, disk, v);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s.plugin.store.flush();
	await s.host.createPdf(P2);
	v.steps.push(`second wait out; ${P2} made`);
	await blankAt(s, v, P2, [[set.trash, set.bytes]], set.live);
	await finish(v);
});
