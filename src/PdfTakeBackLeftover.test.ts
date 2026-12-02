// PDF take-back beside a leftover copy in trash/: a -tmp, -flush, -external or -superseded copy is never taken and never ends it.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform, TFile } from "obsidian";
import { installFakeWindow } from "../test/routerHarness";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { parsePage } from "./model/PageData";
import type { InkStroke } from "./ink/Stroke";
import pluginManifest from "../manifest.json";
import HandwritingPlugin from "./main";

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
const PDF_BYTES = new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${"x".repeat(5000)}\n%%EOF\n`);
const GRACE = 10_000;
const NOW = Date.parse("2026-11-26T12:00:00Z");

// One call on the disk held at `path` until let go; `met` runs when the call reaches it.
type Hold = { path: string; until: Promise<void>; met: () => void };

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

	// Told of each rename at its call.
	onRename: ((from: string, to: string) => void) | undefined;

	async rename(from: string, to: string): Promise<void> {
		this.onRename?.(from, to);
		const hold = this.renameHold;
		if (hold?.path === from) {
			this.renameHold = undefined;
			hold.met();
			await hold.until;
		}
		return super.rename(from, to);
	}

	// Asked at every listing: a promise to wait on before it answers, or nothing.
	listGate: ((path: string) => Promise<void> | undefined) | undefined;

	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const at = path.replace(/\/$/, "");
		const gate = this.listGate?.(at);
		if (gate) await gate;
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
	pdfResolving?: Map<HTMLElement, { id: string; path: string }>;
	pdfTakeBackOnOpen?(root: HTMLElement, path: string, family: string, fresh: string, ...rest: unknown[]): Promise<{ id: string; taken: boolean } | undefined>;
	store: { flush(): Promise<void> };
	pdfStore: {
		replaceAll(id: string, s: readonly InkStroke[]): void;
		strokes(id: string): readonly InkStroke[];
		claimedInstances(match: (id: string) => boolean): { id: string; paths: string[] }[];
	};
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

// The stamp in a trash name `<id>-<stamp>.json`.
function stampOf(trash: string, id: string): number {
	const name = trash.split("/").pop() ?? "";
	return Number(name.slice(id.length + 1).replace(/\.json$/, "").split("-")[0]);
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

type Retired = Awaited<ReturnType<typeof inkRetired>>;

// The tags a deletion gives a cut-off save, a carrier, a file from elsewhere and a save set aside for a queued state.
const LEFTOVERS = ["tmp", "flush", "external", "superseded"] as const;

// That file with its first `n` strokes only: the same writer's shape, one field changed.
function fewer(text: string, n: number): string {
	const obj = JSON.parse(text) as Record<string, unknown> & { strokes: unknown[] };
	const shape = [(o: unknown) => JSON.stringify(o), (o: unknown) => JSON.stringify(o, null, 2), (o: unknown) => JSON.stringify(o, null, "\t")]
		.find((f) => f(obj) === text);
	if (!shape) throw new Error("precondition: the ink file round-trips through JSON");
	return shape({ ...obj, strokes: obj.strokes.slice(0, n) });
}

// A newer copy of the retired id tagged `tag`, `ahead` ms past it: whole, the copy with its first stroke only; damaged,
// cut off, or for -flush a carrier that does not parse.
function putCopy(disk: DiskAdapter, set: Retired, tag: string, whole: boolean, ahead = 1_000): { name: string; text: string } {
	const name = trashName(INK, set.id, stampOf(set.trash, set.id) + ahead, tag);
	const text = whole ? fewer(set.bytes, 1) : tag === "flush" ? `{"carrier":1,"page":${set.bytes.slice(0, 60)}` : set.bytes.slice(0, 40);
	disk.files.set(name, text);
	expect(parsePage(text, set.id).damaged === true, `precondition: ${name} reads ${whole ? "whole" : "damaged"}`).toBe(!whole);
	return { name, text };
}

// The open at `at` after every retry shows the retired copy's strokes on its own id, and that copy is gone from trash/.
async function takenAt(s: Session, v: Verdict, at: string, set: Retired): Promise<void> {
	const seen = await s.look(at);
	v.steps.push(`open ${at}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.idAfter !== set.id) v.red.push(`the open used ${seen.idAfter}, not ${set.id}`);
	if (seen.after !== INK_A.length) v.red.push(`the open at ${at} shows ${seen.after} of ${INK_A.length} strokes`);
	if (v.disk.files.has(set.trash)) v.red.push(`${set.trash} is still in trash/`);
}

// Bound 1, red first, and bound 4: the good plain copy that claims P is taken, its bytes untouched; the leftover stays.
for (const tag of LEFTOVERS) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 1, red first, ${tag}): P's ink in trash/ with a newer ${tag === "flush" ? "raw" : "damaged"} -${tag} copy of the id; P back, opened: it shows its strokes, the plain copy's bytes live, the -${tag} copy stays in trash/ byte-same`, async () => {
		const { disk, local, problems, v } = cellState(`leftover-damaged-${tag}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		const left = putCopy(disk, set, tag, false);
		await s.host.createPdf(P);
		await takenAt(s, v, P, set);
		stays(v, set.live, set.bytes, "taken copy");
		stays(v, left.name, left.text, "leftover");
		await finish(v);
	});
}

// Bound 2: a whole leftover that claims P too is read past as today, and the plain copy is the pick.
for (const tag of LEFTOVERS) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 2, whole ${tag}): P's ink in trash/ with a newer whole -${tag} copy of the id that also claims P, one stroke; P back, opened: the plain copy's three strokes, the -${tag} copy stays byte-same`, async () => {
		const { disk, local, problems, v } = cellState(`leftover-whole-${tag}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		const left = putCopy(disk, set, tag, true);
		await s.host.createPdf(P);
		await takenAt(s, v, P, set);
		stays(v, set.live, set.bytes, "taken copy");
		stays(v, left.name, left.text, "leftover");
		await finish(v);
	});
}

// Bound 3: a damaged plain or -wipe copy newer than the plain copy ends the take-back as today.
for (const tag of ["", "wipe"] as const) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 3, damaged ${tag || "plain"}): P's ink in trash/ with a newer damaged ${tag ? `-${tag}` : "plain"} copy of the id; P back, opened: blank, both copies stay in trash/ byte-same`, async () => {
		const { disk, local, problems, v } = cellState(`ends-damaged-${tag || "plain"}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		const newer = putCopy(disk, set, tag, false);
		await s.host.createPdf(P);
		await blankAt(s, v, P, [[set.trash, set.bytes], [newer.name, newer.text]], set.live);
		await finish(v);
	});
}

// Bound 4: a whole -wipe copy newer than the pick still blocks it with a damaged leftover newest of all.
it("PDF-TAKEBACK-LEFTOVER (bound 4, wipe block): P's ink in trash/, a newer whole -wipe copy of the id, a damaged -tmp copy newest; P back, opened: blank, all three stay in trash/ byte-same", async () => {
	const { disk, local, problems, v } = cellState("leftover-wipe-block");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	const wipe = putCopy(disk, set, "wipe", true, 500);
	const left = putCopy(disk, set, "tmp", false);
	await s.host.createPdf(P);
	await blankAt(s, v, P, [[set.trash, set.bytes], [wipe.name, wipe.text], [left.name, left.text]], set.live);
	await finish(v);
});

// Note 1 on bound 5: the new-name road reads past a leftover too, whole or damaged; it is never the id's newest there.
for (const tag of LEFTOVERS) {
	for (const whole of [true, false]) {
		it(`PDF-TAKEBACK-LEFTOVER (new name, ${whole ? "whole" : "damaged"} ${tag}): P deleted with the app open, the wait out, a newer ${whole ? "whole" : "damaged"} -${tag} copy of the id beside its ink; P2 opened: it shows its strokes, the -${tag} copy stays in trash/ byte-same`, async () => {
			const { disk, local, problems, v } = cellState(`new-name-${whole ? "whole" : "damaged"}-${tag}`);
			const s = await start(disk, local, problems, [[P]]);
			const set = await inkRetired(s, disk, v);
			const left = putCopy(disk, set, tag, whole);
			await s.host.createPdf(P2);
			await takenAt(s, v, P2, set);
			const claims = claimsIn(disk, set.live);
			v.steps.push(`${set.live}: claims ${claims?.join("|") ?? "(no file)"}`);
			if (claims?.length !== 1 || claims[0] !== P2) v.red.push(`${set.live} claims ${claims?.join("|") ?? "nothing"}, not ${P2} alone`);
			stays(v, left.name, left.text, "leftover");
			await finish(v);
		});
	}
}

const HOPS = 60;

// The roads of P's take-back that cell 7 walks.
const ROADS = {
	nothing: "nothing in trash/",
	taken: "P's ink in trash/ under another id than P's pick, taken back",
	blocked: "P's ink in trash/ with a newer damaged plain copy: blank",
	next: "P's ink in trash/, a live file under that id arriving at the first trash read: the next id",
	layout: "before the layout: nothing comes back",
} as const;
type Road = keyof typeof ROADS;
type Back = { id: string; taken: boolean } | null;

// The disk a road starts from, made by a first run that quit: P's ink retired to trash/, or nothing.
async function roadDisk(road: Road, problems: string[], v: Verdict) {
	const disk = new DiskAdapter();
	const local = new Map<string, unknown>();
	if (road === "nothing" || road === "layout") return { disk, local, set: undefined };
	const s0 = await start(disk, local, problems, [[P], [Q]]);
	await vi.advanceTimersByTimeAsync(5_000);
	// Q's pane holds the family's first id while P is drawn on: P's ink is under the next one.
	const q0 = road === "taken" ? await s0.open(Q) : undefined;
	const set = await inkRetired(s0, disk, v);
	if (q0) {
		expect(set.id, "precondition: P's ink is under another id than Q's").not.toBe(q0.id);
		s0.close(q0.root);
	}
	if (road === "blocked") putCopy(disk, set, "", false);
	await s0.quit();
	return { disk, local, set };
}

// That ink under its live name, claiming another path.
function claimingP2(bytes: string): string {
	return JSON.stringify({ ...(JSON.parse(bytes) as Record<string, unknown>), pdfPaths: [P2] });
}

// A map that tells of each read the plugin makes of all of it (a spread or a for-of), at the read.
class ReadMap<K, V> extends Map<K, V> {
	onRead: (() => void) | undefined;
	override [Symbol.iterator](): ReturnType<Map<K, V>["entries"]> {
		this.onRead?.();
		return super[Symbol.iterator]();
	}
}

type Who = "P" | "Q";
// One read of the holds by an open: where each of P and Q stood, whether a take-back had renamed, and the ids held.
type Look = { at: Record<Who, { called: boolean; ended: boolean; set: boolean }>; renamed: boolean; held: Set<string> };

// Every id held where an open reads: the holds of panes and take-backs, the panes' ids, and the session's claims.
function heldNow(plugin: Plugin, holds: ReadMap<HTMLElement, { id: string; path: string }>): Set<string> {
	const ids = new Set<string>();
	for (const h of holds.values()) ids.add(h.id);
	for (const id of plugin.pdfIds.values()) ids.add(id);
	for (const c of plugin.pdfStore.claimedInstances(() => true)) ids.add(c.id);
	return ids;
}

// One run of cell 7: P's open held at its take-back's trash listing (before the layout, at its first listing), Q's
// open held at its first listing after that; `first` let go, the other `k` hops later. At each read of the holds: where
// P and Q stood (take-back called, ended, id set on the pane) and the ids held.
async function twoOpens(road: Road, problems: string[], v: Verdict, first: Who, k: number) {
	const { disk, local, set } = await roadDisk(road, problems, v);
	const s = await start(disk, local, problems, [[P], [Q]], { defer: road === "layout" });
	await vi.advanceTimersByTimeAsync(5_000);
	const st = { phase: "p" as "p" | "q" | "held", pOpening: false, qOpened: false, pHeldAt: "", qHeldAt: "", layoutAtP: true, renamed: false, watching: true };
	const called: Record<Who, boolean> = { P: false, Q: false };
	const fresh: Record<Who, string> = { P: "", Q: "" };
	const backs: Record<Who, Back | undefined> = { P: undefined, Q: undefined };
	const looks: Look[] = [];
	let letP = (): void => {};
	let letQ = (): void => {};
	disk.listGate = (at) => {
		if (st.phase === "p" && st.pOpening && (road === "layout" || at === `${INK}/trash`)) {
			st.phase = "q";
			st.pHeldAt = at;
			return new Promise<void>((r) => (letP = r));
		}
		if (st.phase === "q" && st.qOpened) {
			st.phase = "held";
			st.qHeldAt = at;
			return new Promise<void>((r) => (letQ = r));
		}
		return undefined;
	};
	if (road === "next" && set) {
		let arrived = false;
		disk.onRead = (path) => {
			if (arrived || !path.includes("/trash/")) return;
			arrived = true;
			disk.files.set(set.live, claimingP2(set.bytes));
		};
	}
	// Passed straight through: the same promise, no hop added.
	const plugin = s.plugin;
	const own = plugin.pdfTakeBackOnOpen!;
	plugin.pdfTakeBackOnOpen = function (this: Plugin, root: HTMLElement, path: string, family: string, pick: string, ...rest: unknown[]) {
		const who: Who | undefined = path === P ? "P" : path === Q ? "Q" : undefined;
		if (who) {
			called[who] = true;
			fresh[who] = pick;
		}
		if (who === "P") st.layoutAtP = s.host.app.workspace.layoutReady;
		const out = own.call(this, root, path, family, pick, ...rest);
		if (who) void out.then((r) => (backs[who] = r ? { id: r.id, taken: r.taken } : null), () => {});
		return out;
	};
	disk.onRename = (from) => {
		if (from.includes("/trash/")) st.renamed = true;
	};
	const holds = new ReadMap<HTMLElement, { id: string; path: string }>(plugin.pdfResolving ?? []);
	plugin.pdfResolving = holds;
	const where = (who: Who) => {
		const root = [...plugin.pdfFiles].find(([, at]) => at === (who === "P" ? P : Q))?.[0];
		return { called: called[who], ended: called[who] && plugin.pdfTakeBackWait?.(who === "P" ? P : Q) === undefined, set: root !== undefined && plugin.pdfIds.has(root) };
	};
	holds.onRead = () => {
		if (st.watching) looks.push({ at: { P: where("P"), Q: where("Q") }, renamed: st.renamed, held: heldNow(plugin, holds) });
	};
	st.pOpening = true;
	const pOpen = s.open(P);
	await vi.waitFor(() => expect(st.phase, `precondition: P's open reached ${road === "layout" ? "a" : "its trash"} listing`).toBe("q"));
	st.qOpened = true;
	const qOpen = s.open(Q);
	await vi.waitFor(() => expect(st.phase, "precondition: Q's open reached a listing").toBe("held"));
	const [early, late] = first === "P" ? [letP, letQ] : [letQ, letP];
	early();
	for (let i = 0; i < k; i++) await Promise.resolve();
	late();
	const [p, q] = await Promise.all([pOpen, qOpen]);
	st.watching = false;
	const left = [...holds.values()].map((h) => `${h.id} for ${h.path}`);
	await s.quit();
	const ids: Record<Who, string> = { P: p.id, Q: q.id };
	// An open's id is its pick from the call on; a take-back's, from its rename; the next id, from the take-back's end.
	const decided = (who: Who, l: Look) => {
		const b = backs[who];
		if (b?.taken) return l.renamed;
		if (b && b.id !== fresh[who]) return l.at[who].ended;
		return true;
	};
	// Reads in an open's hop: its take-back ended, its id not yet set on its pane.
	let hopReads = 0;
	const unheld = new Set<string>();
	for (const l of looks) {
		for (const who of ["P", "Q"] as const) {
			const at = l.at[who];
			if (!at.called || at.set) continue;
			if (at.ended) hopReads++;
			if (ids[who] && decided(who, l) && !l.held.has(ids[who])) unheld.add(`${who}'s id ${ids[who]} in no map ${at.ended ? "after" : "during"} its take-back`);
		}
	}
	return { disk, p: p.id, q: q.id, reads: looks.length, hopReads, unheld: [...unheld], left, back: backs.P, qBack: backs.Q, pFresh: fresh.P, qFresh: fresh.Q, layoutAtP: st.layoutAtP, pHeldAt: st.pHeldAt, qHeldAt: st.qHeldAt };
}
type Run = Awaited<ReturnType<typeof twoOpens>>;

// P's take-back went the road the cell names.
const ON_ROAD: Record<Road, (r: Run) => boolean> = {
	nothing: (r) => !!r.back && !r.back.taken && r.back.id === r.pFresh,
	taken: (r) => !!r.back && r.back.taken && r.back.id !== r.pFresh,
	blocked: (r) => !!r.back && !r.back.taken && r.back.id === r.pFresh,
	next: (r) => !!r.back && !r.back.taken && r.back.id !== r.pFresh,
	layout: (r) => r.back === null && !r.layoutAtP,
};

// Bound 7: two PDFs of the same bytes opened together get two ids, on each road, the other open's reads landing at
// each hop around one take-back's end; from an open's pick to its id on the pane, its id is held at every read of the
// holds; no hold outlives its open.
const cameOf = (b: Back | undefined) => (b === undefined ? "no call" : b === null ? "nothing back" : b.taken ? "taken back" : "not taken");
for (const road of Object.keys(ROADS) as Road[]) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 7, ${road}): P and Q, the same bytes, opened together, ${ROADS[road]}; Q's last listing before its pick let go at each hop around P's take-back's end; every run gives two ids, each open's id held at every read of the holds, no hold left after`, async () => {
		const { problems, v } = cellState(road === "nothing" ? "two-ids" : `two-ids-${road}`);
		let inHop = 0;
		let onRoad = 0;
		for (const first of ["P", "Q"] as const) {
			for (let k = 0; k <= HOPS; k++) {
				const run = await twoOpens(road, problems, v, first, k);
				v.disk = run.disk;
				if (run.hopReads > 0) inHop++;
				if (ON_ROAD[road](run)) onRoad++;
				v.steps.push(`${first} first, k ${k}: P held at list "${run.pHeldAt}", Q at "${run.qHeldAt}"; reads of the holds ${run.reads}, in a hop ${run.hopReads}, with an id in no map: ${run.unheld.join("; ") || "none"}; P ${run.p} (pick ${run.pFresh}, ${cameOf(run.back)}), Q ${run.q} (pick ${run.qFresh}, ${cameOf(run.qBack)}); holds left: ${run.left.join(", ") || "none"}`);
				if (!run.p || !run.q || run.p === run.q) v.red.push(`${first} first, k ${k}: P ${run.p || "(none)"}, Q ${run.q || "(none)"}, not two ids`);
				for (const u of run.unheld) v.red.push(`${first} first, k ${k}: a read of the holds with ${u}`);
				if (run.left.length) v.red.push(`${first} first, k ${k}: a hold outlived its open: ${run.left.join(", ")}`);
			}
		}
		v.steps.push(`runs on the ${road} road: ${onRoad} of ${2 * (HOPS + 1)}; runs with a read in an open's hop after its take-back: ${inHop}`);
		await finish(v);
		expect(onRoad, `precondition: P's take-back went the ${road} road`).toBeGreaterThan(0);
		expect(inHop, "precondition: some run read the holds in an open's hop after its take-back").toBeGreaterThan(0);
	}, 240_000);
}

// P's pane moves on during its take-back, or in the hop after it ends: no hold is left, and P opens again.
for (const road of ["nothing", "taken"] as const) {
	for (const when of ["take-back", "hop"] as const) {
		it(`PDF-TAKEBACK-LEFTOVER (hold ends, ${road}, ${when}): P's pane moves on ${when === "hop" ? "as its take-back ends" : "during its take-back"}; no hold left, P opens again with an id`, async () => {
			const { problems, v } = cellState(`hold-ends-${road}-${when}`);
			const { disk, local } = await roadDisk(road, problems, v);
			v.disk = disk;
			const s = await start(disk, local, problems, [[P], [Q]]);
			await vi.advanceTimersByTimeAsync(5_000);
			let held = false;
			let letP = (): void => {};
			disk.listGate = (at) => {
				if (held || at !== `${INK}/trash`) return undefined;
				held = true;
				return new Promise<void>((r) => (letP = r));
			};
			const own = s.plugin.pdfTakeBackOnOpen!;
			let ended = false;
			if (when === "hop") {
				s.plugin.pdfTakeBackOnOpen = async function (this: Plugin, root: HTMLElement, ...rest: [string, string, string, ...unknown[]]) {
					const out = await own.call(this, root, ...rest);
					ended = true;
					s.close(root);
					return out;
				};
			}
			const pOpen = s.open(P);
			await vi.waitFor(() => expect(held, "precondition: P's take-back reached its trash listing").toBe(true));
			const pRoot = [...s.plugin.pdfFiles].find(([, at]) => at === P)?.[0];
			if (when === "take-back" && pRoot) s.close(pRoot);
			letP();
			const p = await pOpen;
			const left = [...(s.plugin.pdfResolving ?? [])].map(([, h]) => `${h.id} for ${h.path}`);
			v.steps.push(`P's pane moved on ${when}${when === "hop" ? `, after the take-back ended: ${ended}` : ""}; P's open gave "${p.id}"; holds left: ${left.join(", ") || "none"}`);
			if (when === "hop" && !ended) v.red.push("precondition: P's take-back never ended");
			if (left.length) v.red.push(`a hold outlived its open: ${left.join(", ")}`);
			disk.listGate = undefined;
			s.plugin.pdfTakeBackOnOpen = own;
			const again = await s.open(P);
			v.steps.push(`P opened again: ${again.id || "(no id)"}`);
			if (!again.id) v.red.push("P opened again with no id");
			await s.quit();
			await finish(v);
		});
	}
}


// The taken road, P opened alone, read at every microtask from P's rename out of trash/ to P's id on its pane.
it("PDF-TAKEBACK-LEFTOVER (bound 7, taken, every tick): from P's rename out of trash/ to P's id on its pane, the taken id is in a hold, a pane's id or a claim at every microtask", async () => {
	const { problems, v } = cellState("taken-every-tick");
	const { disk, local, set } = await roadDisk("taken", problems, v);
	v.disk = disk;
	const s = await start(disk, local, problems, [[P], [Q]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const plugin = s.plugin;
	let ticks = 0;
	let unheld = 0;
	let reachedSet = false;
	let renamedTo = "";
	const firstUnheld: number[] = [];
	disk.onRename = (from, to) => {
		if (!from.includes("/trash/") || renamedTo) return;
		renamedTo = to;
		const id = (to.split("/").pop() ?? "").replace(/\.json$/, "");
		void (async () => {
			for (let i = 0; i < 400; i++) {
				const pRoot = [...plugin.pdfFiles].find(([, at]) => at === P)?.[0];
				if (pRoot && plugin.pdfIds.has(pRoot)) {
					reachedSet = true;
					break;
				}
				ticks++;
				const held = new Set<string>();
				for (const h of (plugin.pdfResolving ?? new Map<HTMLElement, { id: string; path: string }>()).values()) held.add(h.id);
				for (const x of plugin.pdfIds.values()) held.add(x);
				for (const c of plugin.pdfStore.claimedInstances(() => true)) held.add(c.id);
				if (!held.has(id)) {
					unheld++;
					if (firstUnheld.length < 5) firstUnheld.push(i);
				}
				await Promise.resolve();
			}
		})();
	};
	const p = await s.open(P);
	disk.onRename = undefined;
	v.steps.push(`P ${p.id || "(none)"} (ink ${set?.id ?? "-"}), renamed to ${renamedTo || "(no rename)"}; ticks read ${ticks}, reached P's id on its pane ${reachedSet}; ticks with the taken id in no map ${unheld}${firstUnheld.length ? ` (first at tick ${firstUnheld.join(",")})` : ""}`);
	if (!renamedTo) v.red.push("precondition: P's take-back renamed");
	else if (p.id !== set?.id) v.red.push("precondition: P took back its ink's id");
	else if (!reachedSet) v.red.push("precondition: the reads ran until P's id was on its pane");
	if (unheld) v.red.push(`the taken id was in no map at ${unheld} ticks`);
	await s.quit();
	await finish(v);
});

type HopBack = { id: string; taken: boolean } | undefined;

// Each take-back call for P or Q passes through; `onHop` runs after the take-back ends and before its open goes on.
function spyHop(s: Session, onHop: (who: "P" | "Q", root: HTMLElement, back: HopBack, pick: string) => Promise<void> | void): () => void {
	const plugin = s.plugin;
	const own = plugin.pdfTakeBackOnOpen!;
	plugin.pdfTakeBackOnOpen = function (this: Plugin, root: HTMLElement, path: string, family: string, pick: string, ...rest: unknown[]) {
		const out = own.call(this, root, path, family, pick, ...rest);
		const who = path === P ? "P" : path === Q ? "Q" : undefined;
		if (!who) return out;
		return out.then(async (r) => {
			await onHop(who, root, r ? { id: r.id, taken: r.taken } : undefined, pick);
			return r;
		});
	};
	return () => {
		plugin.pdfTakeBackOnOpen = own;
	};
}

// The ids another open of the family reads as taken: every hold and every claim.
function heldOrClaimed(s: Session): Set<string> {
	const ids = new Set<string>();
	for (const h of (s.plugin.pdfResolving ?? new Map<HTMLElement, { id: string; path: string }>()).values()) ids.add(h.id);
	for (const c of s.plugin.pdfStore.claimedInstances(() => true)) ids.add(c.id);
	return ids;
}

function holdsLeft(s: Session): string[] {
	return [...(s.plugin.pdfResolving ?? [])].map(([, h]) => `${h.id} for ${h.path}`);
}

// One session: P's ink retired in it, P back, a live file under that id arriving at the first trash read.
async function nextRoadSession(disk: DiskAdapter, local: Map<string, unknown>, problems: string[], v: Verdict) {
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P);
	let arrived = false;
	disk.onRead = (path) => {
		if (arrived || !path.includes("/trash/")) return;
		arrived = true;
		disk.files.set(set.live, claimingP2(set.bytes));
	};
	return s;
}

it("PDF-TAKEBACK-LEFTOVER (bound 7, next, hop state): after P's take-back gives the next id and before the open goes on, that id is in a hold or claim another open reads; no hold left after", async () => {
	const { disk, local, problems, v } = cellState("next-hop-state");
	const s = await nextRoadSession(disk, local, problems, v);
	let hop: string | undefined;
	let onNext = false;
	const undo = spyHop(s, (who, root, back, pick) => {
		if (who !== "P") return;
		const id = back?.id ?? pick;
		const held = heldOrClaimed(s);
		onNext = !!back && !back.taken && back.id !== pick;
		hop = `the take-back gave ${back ? `${back.id}${back.taken ? " taken" : ""}` : "nothing"} (pick ${pick}); pane id set ${s.plugin.pdfIds.has(root)}; held ${[...held].join(", ") || "none"}`;
		if (s.plugin.pdfIds.has(root)) v.red.push("the pane had its id already in the hop");
		if (!held.has(id)) v.red.push(`in the hop P's id ${id} is in no hold or claim another open reads`);
	});
	const p = await s.open(P);
	undo();
	disk.onRead = undefined;
	v.steps.push(hop ?? "P's take-back was not called", `P opened on ${p.id || "(none)"}`);
	if (hop === undefined) v.red.push("precondition: P's take-back ran");
	else if (!onNext) v.red.push("precondition: P's take-back went the next road");
	const left = holdsLeft(s);
	v.steps.push(`holds left: ${left.join(", ") || "none"}`);
	if (left.length) v.red.push(`a hold outlived the open: ${left.join(", ")}`);
	await s.quit();
	await finish(v);
}, 60_000);

it("PDF-TAKEBACK-LEFTOVER (bound 7, next, Q in the hop): Q, the same bytes, opens whole after P's take-back gives the next id and before P's open goes on; P and Q get two ids, no hold left", async () => {
	const { disk, local, problems, v } = cellState("next-q-in-hop");
	const s = await nextRoadSession(disk, local, problems, v);
	let qId: string | undefined;
	let qNote = "Q not opened";
	let qOpen: Promise<unknown> = Promise.resolve();
	const undo = spyHop(s, async (who, _root, back, pick) => {
		if (who !== "P" || qId !== undefined) return;
		qId = "";
		qNote = `P's take-back gave ${back ? back.id : "nothing"} (pick ${pick}); `;
		let settled = false;
		qOpen = s.open(Q).then(
			(o) => {
				settled = true;
				qId = o.id;
			},
			(e: unknown) => {
				settled = true;
				qNote += `Q's open threw ${String(e)}; `;
			}
		);
		try {
			await vi.waitFor(() => {
				if (!settled) throw new Error("Q still opening");
			}, { timeout: 20_000, interval: 5 });
			qNote += `Q opened inside P's hop on ${qId || "(none)"}`;
		} catch {
			qNote += "Q did not end inside P's hop (20 s)";
		}
	});
	const p = await s.open(P);
	undo();
	await qOpen;
	disk.onRead = undefined;
	v.steps.push(qNote, `P opened on ${p.id || "(none)"}, Q on ${qId || "(none)"}`);
	if (!qNote.includes("inside P's hop on")) v.red.push(`precondition: ${qNote}`);
	if (!p.id || !qId || p.id === qId) v.red.push(`P ${p.id || "(none)"}, Q ${qId || "(none)"}: not two ids`);
	const left = holdsLeft(s);
	v.steps.push(`holds left: ${left.join(", ") || "none"}`);
	if (left.length) v.red.push(`a hold outlived its open: ${left.join(", ")}`);
	await s.quit();
	await finish(v);
}, 90_000);

// The taken road where the id taken back is not P's pick, in the session that retired it or the next one.
for (const fresh of [true, false] as const) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 7, taken another id, ${fresh ? "next session" : "same session"}): P's take-back takes an id that is not its pick; after it ends and before the open goes on, that id is in a hold or claim another open reads; no hold left after`, async () => {
		const { disk, local, problems, v } = cellState(`taken-other-id-${fresh ? "next" : "same"}`);
		const s0 = await start(disk, local, problems, [[P], [Q]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const q0 = await s0.open(Q);
		const set = await inkRetired(s0, disk, v);
		expect(set.id, "precondition: P's ink is under another id than Q's").not.toBe(q0.id);
		s0.close(q0.root);
		let s = s0;
		if (fresh) {
			await s0.quit();
			s = await start(disk, local, problems, [[P], [Q]]);
			await vi.advanceTimersByTimeAsync(5_000);
		} else {
			await s0.host.createPdf(P);
		}
		let hop: string | undefined;
		let other = false;
		const undo = spyHop(s, (who, root, back, pick) => {
			if (who !== "P") return;
			const id = back?.id ?? pick;
			const held = heldOrClaimed(s);
			other = !!back?.taken && back.id !== pick;
			hop = `the take-back gave ${back ? `${back.id}${back.taken ? " taken" : ""}` : "nothing"} (pick ${pick}); pane id set ${s.plugin.pdfIds.has(root)}; held ${[...held].join(", ") || "none"}`;
			if (!held.has(id)) v.red.push(`in the hop P's id ${id} is in no hold or claim another open reads`);
		});
		const p = await s.open(P);
		undo();
		v.steps.push(hop ?? "P's take-back was not called", `P opened on ${p.id || "(none)"}`);
		if (hop === undefined) v.red.push("precondition: P's take-back ran");
		else if (!other) v.red.push("precondition: P's take-back took an id that is not its pick");
		const left = holdsLeft(s);
		v.steps.push(`holds left: ${left.join(", ") || "none"}`);
		if (left.length) v.red.push(`a hold outlived the open: ${left.join(", ")}`);
		await s.quit();
		await finish(v);
	}, 60_000);
}
