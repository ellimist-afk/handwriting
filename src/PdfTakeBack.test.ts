// PDF take-back: the plugin's own start-up on a stand-in app, a PDF whose ink went to trash/ comes back at its path.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform, TFile } from "obsidian";
import { installFakeWindow } from "../test/routerHarness";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { parsePage } from "./model/PageData";
import type { InkStroke } from "./ink/Stroke";
import pluginManifest from "../manifest.json";
import HandwritingPlugin from "./main";

declare const process: { env: Record<string, string | undefined> };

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
	pdfStore: { replaceAll(id: string, s: readonly InkStroke[]): void; strokes(id: string): readonly InkStroke[] };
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
		const end = v.report ? ["REPORT (no pass line: A1 rules from it)"] : v.red.length ? v.red.map((l) => `RED ${l}`) : ["PASS"];
		fs.writeFileSync(`${dir}/verdict.txt`, `${[`build ${pluginManifest.version} cell ${v.cell}`, ...v.steps, ...end].join("\n")}\n`);
	}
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

it("late-same-path: the same bytes back at P after the wait open with every stroke, nothing of it left in trash/", async () => {
	const { disk, local, problems, v } = cellState("late-same-path");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`open ${P}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min (id ${seen.idAfter})`);
	if (seen.after !== INK_A.length) v.red.push(`the open at P shows ${seen.after} of ${INK_A.length} strokes`);
	if (seen.idAfter !== set.id) v.red.push(`the open used ${seen.idAfter}, not ${set.id}`);
	if (trashOf(disk, set.id).length) v.red.push(`ink in trash/: ${trashOf(disk, set.id).join(", ")}`);
	if (disk.files.has(set.live) && parsePage(disk.files.get(set.live) ?? "", set.id).data.strokes.length !== INK_A.length) v.red.push("the live file lost strokes");
	await finish(v);
});

it("late-new-path: the same bytes at P2, made after the wait, open with the ink from trash/", async () => {
	const { disk, local, problems, v } = cellState("late-new-path");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P2);
	const seen = await s.look(P2);
	v.steps.push(`open ${P2}: id ${seen.id}, ${seen.atOpen} at open, ${seen.after} after 11 min`);
	if (seen.after === 0) v.red.push(`the open at P2 shows no strokes`);
	if (disk.files.has(set.trash)) v.red.push(`${set.trash} is still in trash/`);
	await finish(v);
});

it("PDF-TAKEBACK-TEMPLATE-RECOPY (E1, pinned as designed): a template with ink deleted, copied in again a day later after a restart, opens with that ink", async () => {
	const { disk, local, problems, v } = cellState("E1-template-recopy");
	const s1 = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s1, disk, v);
	await s1.quit();
	vi.setSystemTime(new Date(NOW + DAY));
	const s2 = await start(disk, local, problems, []);
	await vi.advanceTimersByTimeAsync(5_000);
	await s2.host.createPdf(P);
	const seen = await s2.look(P);
	v.steps.push(`day 2, restart, template copied to ${P}: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (seen.after !== INK_A.length) v.red.push(`the recopied template shows ${seen.after} of ${INK_A.length} strokes`);
	if (trashOf(disk, set.id).length) v.red.push(`ink in trash/: ${trashOf(disk, set.id).join(", ")}`);
	await finish(v);
});

it("PDF-TAKEBACK-AFTER-DELETE-ALL (E2): older ink in trash/, Delete all on the newer ink, the PDF deleted and back: it opens blank", async () => {
	const { disk, local, problems, v } = cellState("E2-after-delete-all");
	const ink = await realInk([INK_A, INK_B]);
	const X = ink.family;
	const g0 = trashName(INK, X, NOW - 2 * DAY);
	disk.files.set(g0, as(ink.texts[0]!, X, [P]));
	disk.files.set(`${INK}/${X}.json`, as(ink.texts[1]!, X, [P]));
	const s = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const o = await s.open(P);
	expect(o.id, "precondition: P opens its live ink").toBe(X);
	expect(s.plugin.pdfStore.strokes(X).length, "precondition: the live ink shows").toBe(INK_B.length);
	await s.plugin.deleteAllPdfInk(X, P);
	await s.plugin.store.flush();
	const wipes = trashOf(disk, X).filter((k) => k.endsWith("-wipe.json"));
	expect(wipes.length, "precondition: Delete all left one -wipe copy").toBe(1);
	const wipeBytes = disk.files.get(wipes[0]!)!;
	s.close(o.root);
	await vi.advanceTimersByTimeAsync(5_000);
	await s.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s.plugin.store.flush();
	v.steps.push(`setup: ${g0} (A, claims P), live ${X} (B) Delete all -> ${wipes[0]}, P deleted, wait out; live there: ${disk.files.has(`${INK}/${X}.json`)}`);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`P back: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes, not 0: older ink came back after Delete all`);
	stays(v, g0, as(ink.texts[0]!, X, [P]), "older generation");
	stays(v, wipes[0]!, wipeBytes, "-wipe copy");
	await finish(v);
});

// A leave file and a -wipe copy, both claiming P, as the disk holds them after a restart.
async function leaveAndWipe(cell: string, leaveAfterWipe: boolean) {
	const { disk, local, problems, v } = cellState(cell);
	const ink = await realInk([INK_B, INK_C]);
	const X = ink.family;
	const L = `${X}-2`;
	const tLeave = leaveAfterWipe ? NOW - DAY : NOW - 2 * DAY;
	const tWipe = leaveAfterWipe ? NOW - 2 * DAY : NOW - DAY;
	const leave = trashName(INK, L, tLeave);
	const wipe = trashName(INK, X, tWipe, "wipe");
	disk.files.set(leave, as(ink.texts[1]!, L, [P]));
	disk.files.set(wipe, as(ink.texts[0]!, X, [P]));
	v.steps.push(`disk after a restart: leave file ${leave} (${INK_C.length} strokes, claims P), -wipe ${wipe} (${INK_B.length}, claims P), no live ink`);
	const s = await start(disk, local, problems, []);
	await vi.advanceTimersByTimeAsync(5_000);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`P back: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	v.steps.push(`leave file: ${disk.files.get(leave) === as(ink.texts[1]!, L, [P]) ? "in trash, same bytes" : "not in trash as it was"}; live ${L}: ${disk.files.has(`${INK}/${L}.json`)}`);
	return { v, seen, leave, leaveText: as(ink.texts[1]!, L, [P]), wipe, wipeText: as(ink.texts[0]!, X, [P]) };
}

it("PDF-TAKEBACK-NOT-A-LEAVE (E3): a leave file older than the -wipe copy, after a restart: it does not come back", async () => {
	const c = await leaveAndWipe("E3-not-a-leave", false);
	if (c.seen.after !== 0) c.v.red.push(`P shows ${c.seen.after} strokes, not 0: the leave file came back`);
	stays(c.v, c.leave, c.leaveText, "leave file");
	stays(c.v, c.wipe, c.wipeText, "-wipe copy");
	await finish(c.v);
});

it("PDF-TAKEBACK-NOT-A-LEAVE (E3 reverse): the leave file newer than the -wipe copy of another id, after a restart: P opens blank, both stay", async () => {
	const c = await leaveAndWipe("E3-reverse-leave-after-wipe", true);
	if (c.seen.after !== 0) c.v.red.push(`P shows ${c.seen.after} strokes, not 0: the leave file came back`);
	stays(c.v, c.leave, c.leaveText, "leave file");
	stays(c.v, c.wipe, c.wipeText, "-wipe copy");
	await finish(c.v);
});

it("PDF-TAKEBACK-WIPE-THEN-NEW-INK (control): Delete all on P's ink, new strokes on the same id, P deleted and back after a restart: it opens with the new strokes", async () => {
	const { disk, local, problems, v } = cellState("wipe-then-new-ink");
	const s1 = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const o = await s1.open(P);
	s1.plugin.pdfStore.replaceAll(o.id, INK_A);
	await s1.plugin.store.flush();
	await vi.advanceTimersByTimeAsync(5_000);
	await s1.plugin.deleteAllPdfInk(o.id, P);
	await s1.plugin.store.flush();
	const wipes = trashOf(disk, o.id).filter((k) => k.endsWith("-wipe.json"));
	expect(wipes.length, "precondition: Delete all left one -wipe copy").toBe(1);
	const wipeBytes = disk.files.get(wipes[0]!)!;
	expect(parsePage(wipeBytes, o.id).data.pdfPaths, "precondition: the -wipe copy claims P").toContain(P);
	await vi.advanceTimersByTimeAsync(5_000);
	s1.plugin.pdfStore.replaceAll(o.id, INK_C);
	await s1.plugin.store.flush();
	const live = `${INK}/${o.id}.json`;
	expect(s1.plugin.pdfIds.get(o.root), "precondition: the new strokes are on the same id").toBe(o.id);
	expect(parsePage(disk.files.get(live) ?? "", live).data.strokes.length, "precondition: the live file holds the new strokes").toBe(INK_C.length);
	s1.close(o.root);
	await vi.advanceTimersByTimeAsync(5_000);
	await s1.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s1.plugin.store.flush();
	const plain = trashOf(disk, o.id).filter((k) => !k.endsWith("-wipe.json"));
	expect(plain.length, "precondition: the new ink went into trash/").toBe(1);
	await s1.quit();
	v.steps.push(`session 1: ${o.id} ${INK_A.length} strokes, Delete all -> ${wipes[0]}, ${INK_C.length} new strokes on ${o.id}, P deleted -> ${plain[0]}, quit`);
	const s2 = await start(disk, local, problems, []);
	await vi.advanceTimersByTimeAsync(5_000);
	await s2.host.createPdf(P);
	const seen = await s2.look(P);
	v.steps.push(`session 2, P back: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (seen.after !== INK_C.length) v.red.push(`P shows ${seen.after} strokes, not the ${INK_C.length} drawn after Delete all`);
	if (trashOf(disk, o.id).some((k) => !k.endsWith("-wipe.json"))) v.red.push(`the new ink is still in trash/: ${trashOf(disk, o.id).join(", ")}`);
	stays(v, wipes[0]!, wipeBytes, "-wipe copy");
	await finish(v);
});

it("PDF-TAKEBACK-ID-HELD-ELSEWHERE (E4, live file): the trashed id taken by a copy at Q and drawn on; P back: Q's file unchanged, P blank", async () => {
	const { disk, local, problems, v } = cellState("E4-id-held-live-file");
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	const q = await s.open(Q);
	expect(q.id, "precondition: the copy at Q is handed the trashed id").toBe(set.id);
	s.plugin.pdfStore.replaceAll(q.id, INK_B);
	await s.plugin.store.flush();
	const qBytes = disk.files.get(set.live);
	expect(qBytes, "precondition: Q's ink file is written under that id").toBeDefined();
	v.steps.push(`Q opened as ${q.id}, ${INK_B.length} strokes, live ${set.live}`);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`P back: id ${seen.idAfter}, ${seen.after} strokes after 11 min; Q id now ${s.plugin.pdfIds.get(q.root)}`);
	if (seen.idAfter === set.id) v.red.push(`P opened on ${set.id}, Q's id`);
	if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes, not 0`);
	stays(v, set.live, qBytes!, "Q's live file");
	stays(v, set.trash, set.bytes, "trash copy");
	if (s.plugin.pdfStore.strokes(q.id).length !== INK_B.length) v.red.push("Q's pane lost its strokes");
	await finish(v);
});

it("PDF-TAKEBACK-ID-HELD-ELSEWHERE (E4, session claim): the trashed id handed to an undrawn copy at Q; P back: P blank, trash copy stays", async () => {
	const { disk, local, problems, v } = cellState("E4-id-held-session-claim");
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	const q = await s.open(Q);
	expect(q.id, "precondition: the copy at Q is handed the trashed id").toBe(set.id);
	expect(disk.files.has(set.live), "precondition: the undrawn copy wrote no ink file").toBe(false);
	v.steps.push(`Q opened as ${q.id}, undrawn, pane open, no live file`);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`P back: id ${seen.idAfter}, ${seen.after} strokes after 11 min; Q id now ${s.plugin.pdfIds.get(q.root)}`);
	if (seen.idAfter === set.id) v.red.push(`P opened on ${set.id}, held by Q's pane`);
	if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes, not 0`);
	stays(v, set.trash, set.bytes, "trash copy");
	if (disk.files.has(set.live)) v.red.push(`a live ${set.live} appeared while Q holds the id undrawn`);
	await finish(v);
});

it("PDF-TAKEBACK-NEWEST-ACROSS-INSTANCES (E5): two instances' trash both claim P; the newest by its stamp comes back under its own id, the other stays", async () => {
	const { disk, local, problems, v } = cellState("E5-newest-across-instances");
	const ink = await realInk([INK_A, INK_C]);
	const X = ink.family;
	const X2 = `${X}-2`;
	const older = trashName(INK, X, NOW - 2 * DAY);
	const newer = trashName(INK, X2, NOW - DAY);
	const olderText = as(ink.texts[0]!, X, [P]);
	const newerText = as(ink.texts[1]!, X2, [P]);
	disk.files.set(older, olderText);
	disk.files.set(newer, newerText);
	v.steps.push(`trash: ${older} (A, ${INK_A.length}), ${newer} (C, ${INK_C.length}); both claim P; no live ink`);
	const s = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const seen = await s.look(P);
	v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (seen.idAfter !== X2) v.red.push(`P opened on ${seen.idAfter}, not ${X2}`);
	if (seen.after !== INK_C.length) v.red.push(`P shows ${seen.after} of ${INK_C.length} strokes`);
	const back = disk.files.get(`${INK}/${X2}.json`);
	if (back === undefined || parsePage(back, X2).data.strokes.length !== INK_C.length) v.red.push(`${INK}/${X2}.json does not hold the newer ink`);
	if (disk.files.has(newer)) v.red.push(`${newer} is still in trash/`);
	stays(v, older, olderText, "older instance's trash");
	if (disk.files.has(`${INK}/${X}.json`)) v.red.push(`a live ${INK}/${X}.json appeared`);
	await finish(v);
});

it("PDF-TAKEBACK-NEWEST-ACROSS-FOLDERS (E5): the newest trash copy is in the other ink folder; it comes back in that folder", async () => {
	const { disk, local, problems, v } = cellState("E5-newest-across-folders");
	const ink = await realInk([INK_A, INK_C]);
	const X = ink.family;
	const older = trashName(INK, X, NOW - 2 * DAY);
	const newer = trashName(SYNCED, X, NOW - DAY);
	const olderText = as(ink.texts[0]!, X, [P]);
	const newerText = as(ink.texts[1]!, X, [P]);
	disk.files.set(older, olderText);
	disk.files.set(newer, newerText);
	v.steps.push(`trash: ${older} (A), ${newer} (C); both claim P; no live ink`);
	const s = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const seen = await s.look(P);
	v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (seen.after !== INK_C.length) v.red.push(`P shows ${seen.after} of ${INK_C.length} strokes`);
	if (disk.files.get(`${SYNCED}/${X}.json`) !== newerText) v.red.push(`${SYNCED}/${X}.json is not the newer copy, bytes untouched`);
	stays(v, older, olderText, "older copy");
	if (disk.files.has(`${INK}/${X}.json`)) v.red.push(`a second live ${INK}/${X}.json appeared`);
	await finish(v);
});

// One trash copy claiming P, no live ink, P in the vault: the base for E6 to E8.
async function oneInTrash(cell: string, tag = "") {
	const { disk, local, problems, v } = cellState(cell);
	const ink = await realInk([INK_A]);
	const X = ink.family;
	const trash = trashName(INK, X, NOW - DAY, tag);
	const text = as(ink.texts[0]!, X, [P]);
	disk.files.set(trash, text);
	v.steps.push(`trash: ${trash} (${INK_A.length} strokes, claims P); no live ink`);
	return { disk, local, problems, v, X, trash, text };
}

for (const folder of [INK, `${INK}/trash`]) {
	it(`PDF-TAKEBACK-NOT-ON-UNLISTED (E6): the listing of ${folder} fails; P opens without taking back, the trash copy stays`, async () => {
		const c = await oneInTrash(`E6-not-on-unlisted-${folder === INK ? "ink-folder" : "trash-folder"}`);
		c.disk.listFails.add(folder);
		const s = await start(c.disk, c.local, c.problems, [[P]]);
		await vi.advanceTimersByTimeAsync(5_000);
		let after = -1;
		let id = "";
		try {
			const seen = await s.look(P);
			after = seen.after;
			id = seen.idAfter;
		} catch (e) {
			c.v.steps.push(`open refused: ${(e as Error).message}`);
		}
		c.v.steps.push(`open P with ${folder} unlisted: id ${id || "none"}, ${after} strokes (-1 = refused)`);
		if (after > 0) c.v.red.push(`P shows ${after} strokes from an unlisted folder`);
		stays(c.v, c.trash, c.text, "trash copy");
		if (c.disk.files.has(`${INK}/${c.X}.json`)) c.v.red.push(`the trash copy was moved to ${INK}/${c.X}.json`);
		await finish(c.v);
	});
}

it("PDF-TAKEBACK-NEVER-OVER-LIVE (E6): a live file under that name arrives after the trash copy is read; no rename over it", async () => {
	const c = await oneInTrash("E6-never-over-live");
	const live = `${INK}/${c.X}.json`;
	const arriving = as(c.text, c.X, [P2]);
	let arrived = false;
	c.disk.onRead = (path) => {
		if (arrived || !path.includes("/trash/")) return;
		arrived = true;
		c.disk.externalWrite(live, arriving);
	};
	const s = await start(c.disk, c.local, c.problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const seen = await s.look(P);
	c.v.steps.push(`a live ${live} (claims P2) arrives at the first read of a trash file: ${arrived ? "arrived" : "never read, never arrived"}`);
	c.v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (!arrived) c.v.red.push("no trash file was read: the take-back never looked, so this cell tests nothing");
	if (arrived) stays(c.v, live, arriving, "arrived live file");
	stays(c.v, c.trash, c.text, "trash copy");
	await finish(c.v);
});

for (const how of ["read-fails", "damaged-bytes"] as const) {
	it(`PDF-TAKEBACK-DAMAGED-NEWEST-NOTHING (E7, ${how}): the newest copy cannot be read, an older one is sound; P opens blank, both stay`, async () => {
		const { disk, local, problems, v } = cellState(`E7-damaged-newest-${how}`);
		const ink = await realInk([INK_A, INK_C]);
		const X = ink.family;
		const older = trashName(INK, X, NOW - 2 * DAY);
		const newest = trashName(INK, X, NOW - DAY);
		const olderText = as(ink.texts[0]!, X, [P]);
		const full = as(ink.texts[1]!, X, [P]);
		const newestText = how === "damaged-bytes" ? full.slice(0, Math.floor(full.length / 2)) : full;
		disk.files.set(older, olderText);
		disk.files.set(newest, newestText);
		if (how === "read-fails") disk.readFails.set(newest, Number.POSITIVE_INFINITY);
		v.steps.push(`trash: ${older} (A, sound), ${newest} (${how}); no live ink`);
		const s = await start(disk, local, problems, [[P]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const seen = await s.look(P);
		v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min; reads of the newest: ${disk.reads.get(newest) ?? 0}`);
		if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes, not 0: an older copy came back past the newest`);
		if (how === "read-fails" && disk.reads.get(newest) !== 2) v.red.push(`the newest was read ${disk.reads.get(newest) ?? 0} times, not 2`);
		stays(v, older, olderText, "older copy");
		stays(v, newest, newestText, "newest copy");
		await finish(v);
	});
}

for (const tag of ["external", "superseded"]) {
	it(`PDF-TAKEBACK-EXTERNAL-RULE (E8, -${tag}): a tagged copy alone in trash/ claiming P stays there; P opens blank`, async () => {
		const c = await oneInTrash(`E8-tagged-${tag}`, tag);
		const s = await start(c.disk, c.local, c.problems, [[P]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const seen = await s.look(P);
		c.v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
		if (seen.after !== 0) c.v.red.push(`P shows ${seen.after} strokes, not 0: a -${tag} copy came back`);
		stays(c.v, c.trash, c.text, `-${tag} copy`);
		await finish(c.v);
	});
}

// A restart with another PDF's deletion still in its wait, so the vault's list is not full at launch; P's tab is restored.
for (const drawn of [false, true]) {
	it(`PDF-TAKEBACK-RESTORED-TAB (${drawn ? "drawn on" : "undrawn"}): P's tab restored before the list is full on the trash copy's own id; ${drawn ? "drawn on, it keeps its own ink" : "it stays blank"}, the trash copy stays`, async () => {
		const c = await oneInTrash(`restored-tab-${drawn ? "drawn" : "undrawn"}`);
		const s1 = await start(c.disk, c.local, c.problems, [[R, OTHER_BYTES]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const r = await s1.open(R);
		s1.plugin.pdfStore.replaceAll(r.id, INK_B);
		await s1.plugin.store.flush();
		s1.close(r.root);
		await s1.host.deletePdf(R);
		await vi.advanceTimersByTimeAsync(2_000);
		await s1.quit();
		c.v.steps.push(`session 1: ${R} with ink deleted, quit 2 s into its wait`);
		const s2 = await start(c.disk, c.local, c.problems, [[P]], { defer: true });
		const tab = await s2.open(P);
		const early = s2.plugin.pdfStore.strokes(tab.id).length;
		const store = s2.plugin.pdfStore as unknown as { listPending: boolean; isEarlyBlank(id: string): boolean };
		expect(store.listPending, "precondition: the vault's list is not full at the tab's open").toBe(true);
		expect(store.isEarlyBlank(tab.id), "precondition: the tab opened as a blank before the list").toBe(true);
		if (drawn) {
			s2.plugin.pdfStore.replaceAll(tab.id, [stroke("d1", 30)]);
			await s2.plugin.store.flush();
		}
		c.v.steps.push(`session 2: P's tab opened before the layout: id ${tab.id}, ${early} strokes${drawn ? "; one stroke drawn" : ""}`);
		await s2.host.finishStartup();
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		await s2.plugin.store.flush();
		const id = s2.plugin.pdfIds.get(tab.root) ?? "";
		const shown = s2.plugin.pdfStore.strokes(id).length;
		c.v.steps.push(`list full, 11 min later: tab id ${id}, ${shown} strokes`);
		if (shown !== (drawn ? 1 : 0)) c.v.red.push(`the ${drawn ? "drawn" : "undrawn"} tab shows ${shown} strokes, not ${drawn ? "its own 1" : "0"}`);
		stays(c.v, c.trash, c.text, "trash copy");
		await finish(c.v);
	});
}

it("PDF-TAKEBACK-LEFT-THIS-SESSION: ink that left P by a leave in this session, its kept ink gone since; P opens blank, the leave file stays", async () => {
	const { disk, local, problems, v } = cellState("left-this-session");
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
	expect(parsePage(leftText, X2).data.pdfPaths, "precondition: the leave file still claims P").toContain(P);
	disk.files.delete(`${INK}/${X}.json`);
	v.steps.push(`leave this session: ${X2} (${INK_C.length} strokes) -> ${left[0]}, claims P; kept ink ${INK}/${X}.json gone from disk since`);
	const seen = await s.look(P);
	v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes, not 0: the leave file came back`);
	stays(v, left[0]!, leftText, "leave file");
	if (disk.files.has(`${INK}/${X2}.json`)) v.red.push(`a live ${INK}/${X2}.json appeared`);
	await finish(v);
});

it("PDF-TAKEBACK-ID-HELD-ELSEWHERE (E4, pane still opening): a copy at Q mid-open holds the trashed id; P back: P blank, the trash copy stays", async () => {
	const { disk, local, problems, v } = cellState("E4-id-held-pane-opening");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(Q);
	let met = false;
	let letGo = (): void => {};
	disk.listHold = { path: `${INK}/trash`, until: new Promise<void>((r) => (letGo = r)), met: () => { met = true; } };
	const qOpen = s.open(Q);
	await vi.waitFor(() => expect(met, "precondition: Q's open reached its look in trash/").toBe(true));
	const resolving = (s.plugin as unknown as { pdfResolving?: Map<HTMLElement, { id: string; path: string }> }).pdfResolving;
	expect([...(resolving?.values() ?? [])].some((r) => r.id === set.id && r.path === Q), "precondition: Q's opening holds the trashed id").toBe(true);
	v.steps.push(`Q opening on ${set.id}, held in its look at ${INK}/trash`);
	await s.host.createPdf(P);
	const seen = await s.look(P);
	v.steps.push(`P back while Q opens: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
	letGo();
	const q = await qOpen;
	const qShown = s.plugin.pdfStore.strokes(q.id).length;
	v.steps.push(`Q opened: id ${q.id}, ${qShown} strokes`);
	if (seen.idAfter === set.id) v.red.push(`P opened on ${set.id}, held by Q's opening`);
	if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes, not 0`);
	if (qShown !== 0) v.red.push(`Q shows ${qShown} strokes, not 0`);
	stays(v, set.trash, set.bytes, "trash copy");
	if (disk.files.has(set.live)) v.red.push(`a live ${set.live} appeared`);
	await finish(v);
});

// Live ink files, not in trash/, that claim `path`, with their stroke counts.
function liveClaiming(disk: DiskAdapter, path: string): [string, number][] {
	const out: [string, number][] = [];
	for (const [k, text] of [...disk.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
		if (!(k.startsWith(`${INK}/`) || k.startsWith(`${SYNCED}/`)) || k.includes("/trash/") || !k.endsWith(".json")) continue;
		try {
			const d = parsePage(text, k).data;
			if (d.pdfPaths?.includes(path)) out.push([k, d.strokes.length]);
		} catch {
			continue;
		}
	}
	return out;
}

// A second pane opens P while the first pane's take-back waits on the trash list, read or rename.
for (const phase of ["list", "read", "rename"] as const) {
	it(`PDF-TAKEBACK-TWO-PANES (${phase}): a second pane opens P while the first pane's take-back waits on the trash ${phase}; the ink comes back, both end on its id with its strokes, one live ink file claims P`, async () => {
		const { disk, local, problems, v } = cellState(`two-panes-${phase}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		await s.host.createPdf(P);
		const at = holdAt(phase === "list" ? `${INK}/trash` : set.trash);
		if (phase === "list") disk.listHold = at.h;
		else if (phase === "read") disk.readHold = at.h;
		else disk.renameHold = at.h;
		const first = s.open(P);
		await vi.waitFor(() => expect(at.reached(), `precondition: the first pane's take-back reached the trash ${phase}`).toBe(true));
		let secondDone = false;
		const second = s.open(P).then((o) => ((secondDone = true), o));
		await vi.advanceTimersByTimeAsync(1_000);
		v.steps.push(`first pane held at the trash ${phase}; second pane opened on P, settled before the hold ended: ${secondDone}`);
		at.letGo();
		const [a, b] = await Promise.all([first, second]);
		const read = (when: string) => {
			const ids = [a.root, b.root].map((r) => s.plugin.pdfIds.get(r) ?? "");
			const shown = ids.map((id) => s.plugin.pdfStore.strokes(id).length);
			const taken = disk.files.has(set.live);
			v.steps.push(`${when}: first ${ids[0]} (${shown[0]} strokes), second ${ids[1]} (${shown[1]} strokes); ${set.live} live: ${taken}`);
			if (!taken) v.red.push(`${when}: ${set.live} is not live, the ink was not taken back`);
			if (ids.some((id) => id !== set.id) || shown.some((n) => n !== INK_A.length)) v.red.push(`${when}: the panes are on ${ids.join("/")} with ${shown.join("/")} strokes, not both on ${set.id} with ${INK_A.length}`);
		};
		read("both opened");
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		await s.plugin.store.flush();
		read("11 min later");
		const live = liveClaiming(disk, P);
		v.steps.push(`live ink files claiming P: ${live.map(([p, n]) => `${p} (${n} strokes)`).join(", ") || "none"}`);
		if (live.length !== 1 || live[0]![0] !== set.live || live[0]![1] !== INK_A.length) v.red.push(`live ink files claiming P are not ${set.live} alone with ${INK_A.length} strokes`);
		// Both closed, P opened again: the ink is there whole.
		s.close(a.root);
		s.close(b.root);
		const again = await s.look(P);
		const liveNow = disk.files.has(set.live);
		v.steps.push(`both closed, P again: id ${again.idAfter}, ${again.after} strokes; ${set.live} live: ${liveNow}`);
		if (again.after !== INK_A.length) v.red.push(`P opened again shows ${again.after} strokes, not ${INK_A.length}`);
		const conflicts = [...disk.files.keys()].filter((k) => k.includes(".conflict-"));
		if (conflicts.length) v.red.push(`conflict copies: ${conflicts.join(", ")}`);
		await finish(v);
	});
}

// Another pane already on P, under an id that is neither the pick nor the open's fresh id.
it("PDF-TAKEBACK-PATH-HELD: pane A shows P's other bytes when a sync puts back the bytes whose ink is in trash/; pane B opens P before that change settles: P blank, the trash copy stays", async () => {
	const { disk, local, problems, v } = cellState("path-held-other-pane");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P, OTHER_BYTES);
	const a = await s.open(P);
	expect(a.id, "precondition: pane A has an id").toMatch(/^pdf-/);
	expect(a.id.startsWith(set.id), "precondition: pane A's id is of the other bytes' family").toBe(false);
	expect(s.plugin.pdfStore.strokes(a.id).length, "precondition: pane A is blank").toBe(0);
	await s.host.modifyPdf(P);
	v.steps.push(`P back with other bytes, pane A on ${a.id}; a sync writes P's old bytes back under pane A (modify)`);
	const b = await s.open(P);
	const aAtB = s.plugin.pdfIds.get(a.root) ?? "";
	expect(aAtB, "precondition: pane A is still on its id when pane B's open ends, inside the change's settle").toBe(a.id);
	expect(b.id, "precondition: pane B's id is not pane A's").not.toBe(a.id);
	const atOpen = s.plugin.pdfStore.strokes(b.id).length;
	v.steps.push(`pane B opened P inside the settle: id ${b.id}, ${atOpen} strokes; pane A still on ${aAtB}`);
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	// Wait until both panes on P are identified again.
	await vi.waitFor(() => expect([a.root, b.root].map((r) => s.plugin.pdfIds.get(r) ?? ""), "precondition: both panes on P were identified again").not.toContain(""));
	await s.plugin.store.flush();
	const ids = [a.root, b.root].map((r) => s.plugin.pdfIds.get(r) ?? "");
	expect(ids, "precondition: both panes on P were identified again before the end is read").not.toContain("");
	const shown = ids.map((id) => s.plugin.pdfStore.strokes(id).length);
	v.steps.push(`11 min later: A ${ids[0]} (${shown[0]} strokes), B ${ids[1]} (${shown[1]} strokes); ${set.live} live: ${disk.files.has(set.live)}`);
	if (atOpen !== 0) v.red.push(`pane B opened with ${atOpen} strokes, not 0: the take-back ran with pane A on P`);
	if (shown.some((n) => n !== 0)) v.red.push(`a pane on P shows ${shown.join("/")} strokes, not 0`);
	if (disk.files.has(set.live)) v.red.push(`a live ${set.live} appeared`);
	stays(v, set.trash, set.bytes, "trash copy");
	await finish(v);
});

// A restart with another PDF's deletion still in its wait (the list is not full at launch), or with none; P's tab restored.
async function restoredTab(c: { disk: DiskAdapter; local: Map<string, unknown>; problems: string[]; v: Verdict }, waiting = true) {
	if (waiting) {
		const s1 = await start(c.disk, c.local, c.problems, [[R, OTHER_BYTES]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const r = await s1.open(R);
		s1.plugin.pdfStore.replaceAll(r.id, INK_B);
		await s1.plugin.store.flush();
		s1.close(r.root);
		await s1.host.deletePdf(R);
		await vi.advanceTimersByTimeAsync(2_000);
		await s1.quit();
		c.v.steps.push(`session 1: ${R} with ink deleted, quit 2 s into its wait`);
	}
	const s2 = await start(c.disk, c.local, c.problems, [[P]], { defer: true });
	const tab = await s2.open(P);
	const store = s2.plugin.pdfStore as unknown as { isEarlyBlank(id: string): boolean; commit(id: string, s: InkStroke): void; waitsForLayout(): boolean };
	expect(store.waitsForLayout(), "precondition: the tab opened before the layout").toBe(true);
	expect(store.isEarlyBlank(tab.id), `precondition: the tab is ${waiting ? "" : "not "}an early blank`).toBe(waiting);
	return { s2, tab, store };
}

// Up to 1 s for a held disk call to be reached; false when nothing reaches it.
async function reachedWithin(at: { reached(): boolean }): Promise<boolean> {
	for (let i = 0; i < 20 && !at.reached(); i++) await vi.advanceTimersByTimeAsync(50);
	return at.reached();
}

// A stroke drawn on the restored blank as the layout settles.
it("PDF-TAKEBACK-STROKE-ON-RESTORED-BLANK: a stroke on the restored blank as the layout settles stays on the page and in its file; the trash copy stays; no other ink file", async () => {
	const c = await oneInTrash("stroke-on-restored-blank");
	const { s2, tab, store } = await restoredTab(c);
	expect(tab.id, "precondition: the blank is on the trash copy's id").toBe(c.X);
	await s2.host.finishStartup();
	store.commit(tab.id, stroke("d1", 30));
	c.v.steps.push(`restored blank ${tab.id}; the layout ready; stroke d1 drawn there`);
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await s2.plugin.store.flush();
	const id = s2.plugin.pdfIds.get(tab.root) ?? "";
	const page = s2.plugin.pdfStore.strokes(id).map((x) => x.id);
	const others = [...c.disk.files.keys()].filter((k) => (k.startsWith(`${INK}/`) || k.startsWith(`${SYNCED}/`)) && !k.includes("/trash/") && k.endsWith(".json") && k !== `${INK}/${c.X}.json`);
	const file = c.disk.files.get(`${INK}/${c.X}.json`);
	const inFile = file === undefined ? [] : parsePage(file, c.X).data.strokes.map((x) => x.id);
	c.v.steps.push(`11 min later: tab id ${id}, page [${page.join(",")}], live file [${inFile.join(",")}], other live ink files: ${others.join(", ") || "none"}`);
	if (page.join(",") !== "d1") c.v.red.push(`the page is [${page.join(",")}], not [d1]`);
	if (inFile.join(",") !== "d1") c.v.red.push(`${INK}/${c.X}.json holds [${inFile.join(",")}], not [d1]`);
	stays(c.v, c.trash, c.text, "trash copy");
	if (others.length) c.v.red.push(`other ink files: ${others.join(", ")}`);
	await finish(c.v);
});

function statError(bare: boolean): Error {
	return bare ? new Error("stat failed") : Object.assign(new Error("EIO injected stat"), { code: "EIO" });
}

// A stat that throws reads as a file there unless its code says ENOENT; an error with no code is no proof of nothing there.
for (const bare of [true, false]) {
	it(`PDF-TAKEBACK-STAT-ERROR-LIVE (${bare ? "no code" : "EIO"}): a live file arrives after the trash copy is read and its stat throws; no rename over it`, async () => {
		const c = await oneInTrash(`stat-error-live-${bare ? "no-code" : "eio"}`);
		const live = `${INK}/${c.X}.json`;
		const arriving = as(c.text, c.X, [P2]);
		let arrived = false;
		c.disk.onRead = (path) => {
			if (arrived || !path.includes("/trash/")) return;
			arrived = true;
			c.disk.externalWrite(live, arriving);
			c.disk.statFails.set(live, statError(bare));
		};
		const s = await start(c.disk, c.local, c.problems, [[P]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const seen = await s.look(P);
		c.disk.statFails.clear();
		c.v.steps.push(`a live ${live} (claims P2) arrives at the first trash read, its stat throws ${bare ? "with no code" : "EIO"}: ${arrived ? "arrived" : "never arrived"}; stat threw at: ${[...new Set(c.disk.statThrown)].join(", ") || "none"}`);
		c.v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
		if (!arrived) c.v.red.push("no trash file was read: the take-back never looked, so this cell tests nothing");
		if (!c.disk.statThrown.includes(live)) c.v.red.push(`the stat of ${live} never threw, so this cell tests nothing`);
		stays(c.v, live, arriving, "arrived live file");
		stays(c.v, c.trash, c.text, "trash copy");
		await finish(c.v);
	});
}

for (const bare of [true, false]) {
	it(`PDF-TAKEBACK-STAT-ERROR-TRASH (${bare ? "no code" : "EIO"}): ${INK}/trash will not list and its stat throws; an older copy in ${SYNCED}/trash does not come back, both stay`, async () => {
		const { disk, local, problems, v } = cellState(`stat-error-trash-${bare ? "no-code" : "eio"}`);
		const ink = await realInk([INK_A, INK_C]);
		const X = ink.family;
		const older = trashName(SYNCED, X, NOW - 2 * DAY);
		const newer = trashName(INK, X, NOW - DAY);
		const olderText = as(ink.texts[0]!, X, [P]);
		const newerText = as(ink.texts[1]!, X, [P]);
		disk.files.set(older, olderText);
		disk.files.set(newer, newerText);
		v.steps.push(`trash: ${older} (older, ${INK_A.length} strokes), ${newer} (newer, ${INK_C.length} strokes); no live ink`);
		const s = await start(disk, local, problems, [[P]]);
		await vi.advanceTimersByTimeAsync(5_000);
		disk.listFails.add(`${INK}/trash`);
		disk.statFails.set(`${INK}/trash`, statError(bare));
		const seen = await s.look(P);
		disk.listFails.clear();
		disk.statFails.clear();
		v.steps.push(`${INK}/trash unlisted, its stat throws ${bare ? "with no code" : "EIO"}; stat threw at: ${[...new Set(disk.statThrown)].join(", ") || "none"}`);
		v.steps.push(`open P: id ${seen.idAfter}, ${seen.after} strokes after 11 min`);
		if (!disk.statThrown.includes(`${INK}/trash`)) v.red.push(`the stat of ${INK}/trash never threw, so this cell tests nothing`);
		if (seen.after !== 0) v.red.push(`P shows ${seen.after} strokes while ${INK}/trash would not list`);
		stays(v, older, olderText, "older copy");
		stays(v, newer, newerText, "newer copy");
		await finish(v);
	});
}

// X-2's copy alone in trash/ claiming P, no live ink, X (the family id) free.
async function x2InTrash(cell: string) {
	const st = cellState(cell);
	const ink = await realInk([INK_C]);
	const X = ink.family;
	const X2 = `${X}-2`;
	const trash = trashName(INK, X2, NOW - DAY);
	const text = as(ink.texts[0]!, X2, [P]);
	st.disk.files.set(trash, text);
	st.v.steps.push(`trash: ${trash} (${INK_C.length} strokes, id ${X2}, claims P); no live ink; ${X} free`);
	return { ...st, X, X2, trash, text };
}

// P's tab restored before the layout on the family id X; the only copy claiming P is X-2's. With a deletion still
// waiting the tab is an early blank, without one a plain blank. The tab stays blank and X-2's copy stays in trash/; a
// stroke drawn there, as the layout settles or a moment after, stays on the page in X's own file.
for (const waiting of [true, false]) {
	for (const when of ["undrawn", "drawn at the layout", "drawn after the layout"] as const) {
		it(`PDF-TAKEBACK-RESTORED-OTHER-ID (${when}, ${waiting ? "deletion waiting" : "no deletion waiting"}): P's tab restored on X, X-2's copy in trash/ claims P; the tab stays on X${when === "undrawn" ? " blank" : " with its stroke"}, X-2's copy stays in trash/ with the same bytes`, async () => {
			const c = await x2InTrash(`restored-other-id-${waiting ? "" : "no-wait-"}${when.replace(/[^a-z]+/g, "-")}`);
			const { s2, tab, store } = await restoredTab(c, waiting);
			expect(tab.id, "precondition: the blank is on the family id, not the trash copy's").toBe(c.X);
			const at = holdAt(c.trash);
			c.disk.renameHold = at.h;
			await s2.host.finishStartup();
			const renaming = await reachedWithin(at);
			if (when === "drawn after the layout" && renaming) {
				at.letGo();
				for (let i = 0; i < 20 && !c.disk.files.has(`${INK}/${c.X2}.json`); i++) await vi.advanceTimersByTimeAsync(0);
			}
			if (when !== "undrawn") store.commit(tab.id, stroke("d1", 30));
			at.letGo();
			c.v.steps.push(`restored blank ${c.X}; a rename of ${c.trash} reached in the 1 s after the layout: ${renaming}${when === "undrawn" ? "" : `; stroke d1 drawn ${when}`}`);
			await vi.advanceTimersByTimeAsync(11 * 60_000);
			await s2.plugin.store.flush();
			const id = s2.plugin.pdfIds.get(tab.root) ?? "";
			const page = s2.plugin.pdfStore.strokes(id).map((x) => x.id);
			const live = liveClaiming(c.disk, P);
			c.v.steps.push(`11 min later: tab id ${id}, page [${page.join(",")}]; live ink files claiming P: ${live.map(([p, n]) => `${p} (${n} strokes)`).join(", ") || "none"}`);
			c.v.steps.push(...(await inkListing(c.disk)));
			const want = when === "undrawn" ? "" : "d1";
			if (id !== c.X) c.v.red.push(`the tab is on ${id}, not ${c.X}`);
			if (page.join(",") !== want) c.v.red.push(`the page is [${page.join(",")}], not [${want}]`);
			const wantLive = when === "undrawn" ? [] : [`${INK}/${c.X}.json (1)`];
			const liveNow = live.map(([p, n]) => `${p} (${n})`);
			if (liveNow.join(", ") !== wantLive.join(", ")) c.v.red.push(`live ink files claiming P: ${liveNow.join(", ") || "none"}, not ${wantLive.join(", ") || "none"}`);
			stays(c.v, c.trash, c.text, `${c.X2}'s trash copy`);
			const conflicts = [...c.disk.files.keys()].filter((k) => k.includes(".conflict-"));
			if (conflicts.length) c.v.red.push(`conflict copies: ${conflicts.join(", ")}`);
			await finish(c.v);
		});
	}
}

// Report: the restored tab that stayed blank is closed, then P opened again with the list full; what P opens with.
for (const other of [false, true]) {
	it(`PDF-TAKEBACK-RESTORED-TAB-REOPENED (report, ${other ? "X-2's copy" : "own id's copy"}): the restored blank tab closed, P opened again once the list is full`, async () => {
		const c = other ? await x2InTrash("restored-reopened-other-id") : await oneInTrash("restored-reopened-own-id");
		const { s2, tab } = await restoredTab(c);
		await s2.host.finishStartup();
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		await s2.plugin.store.flush();
		const id = s2.plugin.pdfIds.get(tab.root) ?? "";
		c.v.steps.push(`restored tab, list full, 11 min later: id ${id}, ${s2.plugin.pdfStore.strokes(id).length} strokes; trash copy there: ${c.disk.files.has(c.trash)}`);
		s2.close(tab.root);
		const again = await s2.look(P);
		const live = liveClaiming(c.disk, P);
		c.v.steps.push(`tab closed, P opened again: id ${again.idAfter}, ${again.atOpen} strokes at the open, ${again.after} after 11 min; trash copy there: ${c.disk.files.has(c.trash)}; live ink files claiming P: ${live.map(([p, n]) => `${p} (${n} strokes)`).join(", ") || "none"}`);
		c.v.steps.push(...(await inkListing(c.disk)));
		c.v.report = true;
		await finish(c.v);
	});
}

// Report: P with ink shown in two tabs, deleted (both tabs close), its ink gone to trash/, then P back and opened in two tabs at once.
it("PDF-TAKEBACK-TWO-TABS-DELETED-BACK (report): P with ink in two tabs, deleted, back after the wait, two tabs open it at once", async () => {
	const { disk, local, problems, v } = cellState("two-tabs-deleted-back");
	const s = await start(disk, local, problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const a = await s.open(P);
	const b = await s.open(P);
	s.plugin.pdfStore.replaceAll(a.id, INK_A);
	await s.plugin.store.flush();
	v.steps.push(`two tabs on P: ${a.id} and ${b.id}, ${INK_A.length} strokes drawn`);
	s.close(a.root);
	s.close(b.root);
	await s.host.deletePdf(P);
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s.plugin.store.flush();
	v.steps.push(`P deleted, the wait run out: trash ${trashOf(disk, a.id).join(", ") || "none"}`);
	await s.host.createPdf(P);
	const [x, y] = await Promise.all([s.open(P), s.open(P)]);
	v.steps.push(`P back, two tabs at once: ${x.id} (${s.plugin.pdfStore.strokes(x.id).length} strokes), ${y.id} (${s.plugin.pdfStore.strokes(y.id).length} strokes)`);
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await s.plugin.store.flush();
	const ids = [x.root, y.root].map((r) => s.plugin.pdfIds.get(r) ?? "");
	const live = liveClaiming(disk, P);
	v.steps.push(`11 min later: ${ids.map((id) => `${id} (${s.plugin.pdfStore.strokes(id).length} strokes)`).join(", ")}; trash ${trashOf(disk, a.id).join(", ") || "none"}; live ink files claiming P: ${live.map(([p, n]) => `${p} (${n} strokes)`).join(", ") || "none"}`);
	v.report = true;
	await finish(v);
});

// The pane root a pending open made for `path`.
function rootOn(s: Session, path: string): HTMLElement {
	const hit = [...s.plugin.pdfFiles].find(([, p]) => p === path);
	if (!hit) throw new Error(`precondition: a pane is on ${path}`);
	return hit[0];
}

// The first pane closes while its take-back's rename is under way; a second pane on P waits on it and ends on that ink.
it("PDF-TAKEBACK-FIRST-PANE-CLOSES: the first pane on P closes during its take-back's rename, a second pane waiting on it opens on the ink that came back; one live ink file claims P after a stroke", async () => {
	const c = await x2InTrash("first-pane-closes");
	const s = await start(c.disk, c.local, c.problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const at = holdAt(c.trash);
	c.disk.renameHold = at.h;
	const first = s.open(P);
	await vi.waitFor(() => expect(at.reached(), "precondition: the first pane's take-back reached its rename").toBe(true));
	const rootA = rootOn(s, P);
	let secondDone = false;
	const second = s.open(P).then((o) => ((secondDone = true), o));
	await vi.advanceTimersByTimeAsync(1_000);
	expect(secondDone, "precondition: the second pane waits on the take-back").toBe(false);
	s.close(rootA);
	at.letGo();
	await first;
	const b = await second;
	const live = () => liveClaiming(c.disk, P).map(([p, n]) => `${p} (${n})`).join(", ") || "none";
	c.v.steps.push(`first pane closed, the rename landed: second ${b.id} (${s.plugin.pdfStore.strokes(b.id).length} strokes); live claiming P: ${live()}`);
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await s.plugin.store.flush();
	const idB = s.plugin.pdfIds.get(b.root) ?? "";
	const shownB = s.plugin.pdfStore.strokes(idB).length;
	c.v.steps.push(`11 min later: second ${idB} (${shownB} strokes); live claiming P: ${live()}`);
	if (!c.disk.files.has(`${INK}/${c.X2}.json`)) c.v.red.push(`${c.X2}.json is not live: the take-back did not land, so this cell tests nothing`);
	if (idB !== c.X2 || shownB !== INK_C.length) c.v.red.push(`the second pane is on ${idB} with ${shownB} strokes, not ${c.X2} with ${INK_C.length}`);
	s.plugin.pdfStore.replaceAll(idB, [...s.plugin.pdfStore.strokes(idB), stroke("d1", 30)]);
	await s.plugin.store.flush();
	const after = liveClaiming(c.disk, P);
	c.v.steps.push(`a stroke on the second pane: live claiming P: ${live()}`);
	if (after.length !== 1) c.v.red.push(`${after.length} live ink files claim P after one stroke`);
	await finish(c.v);
});

// A pane closed while its take-back lists trash/ reads no trash copy after that.
it("PDF-TAKEBACK-CLOSED-PANE-STOPS: the pane on P closes while its take-back lists trash/; the take-back reads no trash copy after that and takes nothing", async () => {
	const c = await x2InTrash("closed-pane-stops");
	const extra = trashName(INK, c.X, NOW - 3 * DAY);
	const extraText = as(c.text, c.X, [P]);
	c.disk.files.set(extra, extraText);
	const s = await start(c.disk, c.local, c.problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const at = holdAt(`${INK}/trash`);
	c.disk.listHold = at.h;
	const first = s.open(P);
	await vi.waitFor(() => expect(at.reached(), "precondition: the take-back reached its trash list").toBe(true));
	s.close(rootOn(s, P));
	const before = [c.trash, extra].map((p) => c.disk.reads.get(p) ?? 0);
	at.letGo();
	await first;
	await vi.advanceTimersByTimeAsync(1_000);
	const after = [c.trash, extra].map((p) => c.disk.reads.get(p) ?? 0);
	c.v.steps.push(`pane closed during the trash list; trash reads before ${before.join("/")}, after ${after.join("/")}`);
	if (after.some((n, i) => n > before[i]!)) c.v.red.push(`the closed pane's take-back read the trash copies ${after.map((n, i) => n - before[i]!).join("/")} more times`);
	stays(c.v, c.trash, c.text, `${c.X2}'s trash copy`);
	stays(c.v, extra, extraText, `${c.X}'s trash copy`);
	await finish(c.v);
});

// A pane closed during its take-back's first trash read, a second copy still to read, reads no trash copy after that.
it("PDF-TAKEBACK-CLOSED-PANE-MID-READ: the pane on P closes during its take-back's first trash read, a second copy still to read; no trash read after that, both copies keep their bytes, nothing taken", async () => {
	const c = await x2InTrash("closed-pane-mid-read");
	// Newer than X-2's copy, so read first; it claims Q, so the scan goes on to X-2's.
	const first = trashName(INK, c.X, NOW - DAY / 2);
	const firstText = as(c.text, c.X, [Q]);
	c.disk.files.set(first, firstText);
	const s = await start(c.disk, c.local, c.problems, [[P]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const at = holdAt(first);
	c.disk.readHold = at.h;
	const opening = s.open(P);
	await vi.waitFor(() => expect(at.reached(), "precondition: the take-back reached its first trash read").toBe(true));
	s.close(rootOn(s, P));
	const before = [first, c.trash].map((p) => c.disk.reads.get(p) ?? 0);
	at.letGo();
	await opening;
	await vi.advanceTimersByTimeAsync(1_000);
	const more = [first, c.trash].map((p, i) => (c.disk.reads.get(p) ?? 0) - before[i]!);
	c.v.steps.push(`pane closed during the read of ${first}; reads since the close: ${more.join("/")} (${c.X}'s, the read under way, then ${c.X2}'s)`);
	if (more[0] !== 1 || more[1] !== 0) c.v.red.push(`the closed pane's take-back read the trash copies ${more.join("/")} times since the close, not 1/0`);
	stays(c.v, first, firstText, `${c.X}'s trash copy`);
	stays(c.v, c.trash, c.text, `${c.X2}'s trash copy`);
	if (c.disk.files.has(`${INK}/${c.X2}.json`)) c.v.red.push(`${c.X2}.json is live: the closed pane's take-back took it`);
	await finish(c.v);
});

// Two copies of P's bytes deleted together, each with ink: a second pane opens P and pairs by name. Its pairing reads
// run past their grace; a first pane opens P after it, pairs with nothing, and its take-back starts. The second pane's
// reads end while that take-back runs: its wait after those reads takes the id in.
// A second pane's pairing reads on P end while a first pane's take-back of P runs ("runs"), or only once that take-back
// has ended: with the first pane closed during its rename ("ended-closed"), and the control with it left open.
async function secondWait(how: "runs" | "ended-closed" | "ended-open"): Promise<void> {
	const { disk, local, problems, v } = cellState(how === "runs" ? "second-wait" : `second-wait-${how}`);
	const ink = await realInk([INK_C]);
	const X = ink.family;
	const X5 = `${X}-5`;
	const trash = trashName(INK, X5, NOW - DAY);
	const text = as(ink.texts[0]!, X5, [P]);
	disk.files.set(trash, text);
	const Q2 = "Docs/Lecture copy 2.pdf";
	const s = await start(disk, local, problems, [[P], [Q], [Q2], [R, OTHER_BYTES]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const ids: string[] = [];
	for (const [path, set] of [[Q, INK_A], [Q2, INK_B], [R, [stroke("r1", 25)]]] as const) {
		const o = await s.open(path);
		s.plugin.pdfStore.replaceAll(o.id, set);
		await s.plugin.store.flush();
		s.close(o.root);
		ids.push(o.id);
	}
	await vi.advanceTimersByTimeAsync(5_000);
	await s.plugin.store.flush();
	const [idQ, idQ2, idR] = ids as [string, string, string];
	v.steps.push(`setup: ${trash} (${INK_C.length} strokes, id ${X5}, claims P); Q on ${idQ}, Q2 on ${idQ2}, R on ${idR}, each drawn and closed`);
	expect([idQ, idQ2].map((i) => i.startsWith(X)), "precondition: Q and Q2 are P's family").toEqual([true, true]);
	expect(idR.startsWith(X), "precondition: R is another family").toBe(false);
	for (const id of ids) expect(disk.files.has(`${INK}/${id}.json`), `precondition: ${id}.json was written`).toBe(true);
	const waiting = () => (s.plugin.pdfStore as unknown as { waitingDeletions(): ReadonlyMap<string, unknown> }).waitingDeletions().size;
	await s.host.deletePdf(Q);
	await s.host.deletePdf(Q2);
	expect(waiting(), "precondition: both deletions wait in their grace").toBe(2);
	// R's ink file is read by no open of P but in its pairing reads (every ink file's claims).
	const pairing = holdAt(`${INK}/${idR}.json`);
	let readBy = "";
	const met = pairing.h.met;
	pairing.h.met = () => { readBy = new Error().stack ?? ""; met(); };
	disk.readHold = pairing.h;
	let secondDone = false;
	const second = s.open(P).then((o) => ((secondDone = true), o));
	await vi.waitFor(() => expect(pairing.reached(), "precondition: the second pane's pairing reads reached R's ink file").toBe(true));
	v.steps.push(`second pane on P held at its read of ${idR}.json; the read's stack names inkClaims: ${readBy.includes("inkClaims")}`);
	expect(readBy, "precondition: the held read is the pairing reads' claim read").toContain("inkClaims");
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	await s.plugin.store.flush();
	const gone = [idQ, idQ2].map((id) => !disk.files.has(`${INK}/${id}.json`));
	v.steps.push(`the grace ran out while the second pane read: deletions waiting ${waiting()}; ${idQ}.json and ${idQ2}.json gone: ${gone.join("/")}`);
	expect(waiting(), "precondition: no deletion waits once the grace ran out").toBe(0);
	const at = holdAt(trash);
	if (how === "runs") disk.readHold = at.h;
	else disk.renameHold = at.h;
	const others = new Set(s.plugin.pdfFiles.keys());
	const first = s.open(P);
	await vi.waitFor(() => expect(at.reached(), `precondition: the first pane's take-back reached its ${how === "runs" ? "read" : "rename"} of the trash copy`).toBe(true));
	if (how === "runs") {
		pairing.letGo();
		await vi.advanceTimersByTimeAsync(1_000);
		v.steps.push(`first pane's take-back held at the trash read; the second pane's reads let go, settled before the take-back ended: ${secondDone}`);
		at.letGo();
	} else {
		const rootA = [...s.plugin.pdfFiles.keys()].find((r) => !others.has(r));
		if (!rootA) throw new Error("precondition: the first pane is on P");
		if (how === "ended-closed") s.close(rootA);
		at.letGo();
		await first;
		for (let i = 0; i < 20 && s.plugin.pdfTakeBackWait?.(P) !== undefined; i++) await vi.advanceTimersByTimeAsync(0);
		const runLeft = s.plugin.pdfTakeBackWait?.(P) !== undefined;
		v.steps.push(`first pane ${how === "ended-closed" ? "closed" : "left open"}; rename landed: ${disk.files.has(`${INK}/${X5}.json`)}; take-back over: ${!runLeft}; second pane done yet: ${secondDone}`);
		if (runLeft) v.red.push("precondition: the first pane's take-back had not ended when the second pane's reads were let go, so this cell tests nothing");
		if (secondDone) v.red.push("precondition: the second pane went on before its pairing reads were let go, so this cell tests nothing");
		pairing.letGo();
	}
	const [a, b] = await Promise.all([first, second]);
	const read = (when: string) => {
		const on = [a.root, b.root].map((r) => s.plugin.pdfIds.get(r) ?? "");
		const shown = on.map((id) => s.plugin.pdfStore.strokes(id).length);
		const taken = disk.files.has(`${INK}/${X5}.json`);
		v.steps.push(`${when}: first ${on[0]} (${shown[0]} strokes), second ${on[1]} (${shown[1]} strokes); ${X5}.json live: ${taken}`);
		if (!taken) v.red.push(`${when}: ${X5}.json is not live, the ink was not taken back`);
		if (how === "ended-closed") {
			if (on[1] !== X5 || shown[1] !== INK_C.length) v.red.push(`${when}: the second pane is on ${on[1]} with ${shown[1]} strokes, not ${X5} with ${INK_C.length}`);
		} else if (on.some((id) => id !== X5) || shown.some((n) => n !== INK_C.length)) v.red.push(`${when}: the panes are on ${on.join("/")} with ${shown.join("/")} strokes, not both on ${X5} with ${INK_C.length}`);
	};
	read("both opened");
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await s.plugin.store.flush();
	read("11 min later");
	const live = liveClaiming(disk, P);
	v.steps.push(`live ink files claiming P: ${live.map(([p, n]) => `${p} (${n} strokes)`).join(", ") || "none"}`);
	if (live.length !== 1 || live[0]![0] !== `${INK}/${X5}.json` || live[0]![1] !== INK_C.length) v.red.push(`live ink files claiming P are not ${INK}/${X5}.json alone with ${INK_C.length} strokes`);
	const conflicts = [...disk.files.keys()].filter((k) => k.includes(".conflict-"));
	if (conflicts.length) v.red.push(`conflict copies: ${conflicts.join(", ")}`);
	if (how !== "runs") {
		const idB = s.plugin.pdfIds.get(b.root) ?? "";
		s.plugin.pdfStore.replaceAll(idB, [...s.plugin.pdfStore.strokes(idB), stroke("d1", 30)]);
		await s.plugin.store.flush();
		const after = liveClaiming(disk, P);
		v.steps.push(`a stroke on the second pane: live claiming P: ${after.map(([p, n]) => `${p} (${n})`).join(", ") || "none"}`);
		if (after.length !== 1) v.red.push(`${after.length} live ink files claim P after one stroke`);
	}
	await finish(v);
}

it("PDF-TAKEBACK-SECOND-WAIT: a second pane's pairing reads on P end while a first pane's take-back of P runs; both end on the ink that came back, one live ink file claims P", () => secondWait("runs"));

for (const how of ["ended-closed", "ended-open"] as const) {
	it(`PDF-TAKEBACK-SECOND-WAIT-ENDED${how === "ended-open" ? " (control)" : ""}: a first pane's take-back of P ends${how === "ended-closed" ? ", its pane closed during the rename," : ", its pane left open,"} before a second pane's pairing reads on P end; the second pane ends on the ink that came back, one live ink file claims P after a stroke`, () => secondWait(how));
}

// A second pane's ink-folder list is made before a first pane's take-back renames X-2 back, and handed to it only once
// that take-back has ended. With the first pane closed during the rename, and the control with it left open.
for (const closeA of [true, false]) {
	it(`PDF-TAKEBACK-LIST-BEFORE-RENAME${closeA ? "" : " (control)"}: a second pane's ink list is made before the first pane's take-back renames X-2 back; ${closeA ? "the first pane closes, " : "the first pane stays, "}the rename lands and the take-back ends before the second pane goes on; it ends on X-2, one live ink file claims P after a stroke`, async () => {
		const c = await x2InTrash(`list-before-rename${closeA ? "" : "-control"}`);
		const s = await start(c.disk, c.local, c.problems, [[P]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const at = holdAt(c.trash);
		c.disk.renameHold = at.h;
		const first = s.open(P);
		await vi.waitFor(() => expect(at.reached(), "precondition: the first pane's take-back reached its rename").toBe(true));
		const rootA = rootOn(s, P);
		const list = c.disk.list.bind(c.disk);
		let armed = true;
		let listed = "";
		let caller = "";
		let release = (): void => {};
		const gate = new Promise<void>((r) => (release = r));
		c.disk.list = async (path: string) => {
			const res = await list(path);
			if (armed && path.replace(/\/$/, "") === INK) {
				armed = false;
				listed = res.files.join(",");
				caller = (new Error().stack ?? "").split("\n").slice(2, 7).map((l) => l.trim()).join(" | ");
				await gate;
			}
			return res;
		};
		let secondDone = false;
		const second = s.open(P).then((o) => ((secondDone = true), o));
		await vi.waitFor(() => expect(armed, "precondition: the second pane listed the ink folder").toBe(false));
		c.v.steps.push(`the second pane's ink-folder list, made before the rename: [${listed}]; caller: ${caller}`);
		if (closeA) s.close(rootA);
		at.letGo();
		const a = await first;
		for (let i = 0; i < 20 && s.plugin.pdfTakeBackWait?.(P) !== undefined; i++) await vi.advanceTimersByTimeAsync(0);
		const runLeft = s.plugin.pdfTakeBackWait?.(P) !== undefined;
		c.v.steps.push(`first pane ${closeA ? "closed" : `on ${s.plugin.pdfIds.get(a.root) ?? "none"}`}; rename landed: ${c.disk.files.has(`${INK}/${c.X2}.json`)}; take-back over: ${!runLeft}; second pane done yet: ${secondDone}`);
		if (runLeft) c.v.red.push("precondition: the first pane's take-back had not ended when the second pane went on, so this cell tests nothing");
		if (listed.includes(`${c.X2}.json`)) c.v.red.push("precondition: the second pane's list already held X-2, so this cell tests nothing");
		release();
		const b = await second;
		const live = () => liveClaiming(c.disk, P).map(([p, n]) => `${p} (${n})`).join(", ") || "none";
		c.v.steps.push(`second pane opened on ${b.id} (${s.plugin.pdfStore.strokes(b.id).length} strokes); live claiming P: ${live()}`);
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		await s.plugin.store.flush();
		const idB = s.plugin.pdfIds.get(b.root) ?? "";
		const shownB = s.plugin.pdfStore.strokes(idB).length;
		c.v.steps.push(`11 min later: second pane ${idB} (${shownB} strokes); live claiming P: ${live()}`);
		if (!c.disk.files.has(`${INK}/${c.X2}.json`)) c.v.red.push(`${c.X2}.json is not live: the take-back did not land, so this cell tests nothing`);
		if (idB !== c.X2 || shownB !== INK_C.length) c.v.red.push(`the second pane is on ${idB} with ${shownB} strokes, not ${c.X2} with ${INK_C.length}`);
		s.plugin.pdfStore.replaceAll(idB, [...s.plugin.pdfStore.strokes(idB), stroke("d1", 30)]);
		await s.plugin.store.flush();
		const after = liveClaiming(c.disk, P);
		c.v.steps.push(`a stroke on the second pane: live claiming P: ${live()}`);
		if (after.length !== 1) c.v.red.push(`${after.length} live ink files claim P after one stroke`);
		await finish(c.v);
	});
}

// A first pane's take-back of P held at its rename, and a second pane's open of `path` held at its ink list, made before that rename.
async function heldAtList(cell: string, path: string) {
	const c = await x2InTrash(cell);
	const s = await start(c.disk, c.local, c.problems, path === P ? [[P]] : [[P], [path]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const at = holdAt(c.trash);
	c.disk.renameHold = at.h;
	const first = s.open(P);
	await vi.waitFor(() => expect(at.reached(), "precondition: the first pane's take-back reached its rename").toBe(true));
	const rootA = rootOn(s, P);
	const list = c.disk.list.bind(c.disk);
	let armed = true;
	let listed = "";
	let release = (): void => {};
	const gate = new Promise<void>((r) => (release = r));
	c.disk.list = async (dir: string) => {
		const res = await list(dir);
		if (armed && dir.replace(/\/$/, "") === INK) {
			armed = false;
			listed = res.files.join(",");
			await gate;
		}
		return res;
	};
	let secondDone = false;
	const second = s.open(path).then((o) => ((secondDone = true), o));
	await vi.waitFor(() => expect(armed, "precondition: the second pane listed the ink folder").toBe(false));
	const rootB = [...s.plugin.pdfFiles.keys()].find((r) => r !== rootA);
	if (!rootB) throw new Error("precondition: the second pane is open");
	// The first pane's take-back lands and ends while the second pane still waits on its list.
	const land = async (closeA: boolean) => {
		if (closeA) s.close(rootA);
		at.letGo();
		const a = await first;
		for (let i = 0; i < 20 && s.plugin.pdfTakeBackWait?.(P) !== undefined; i++) await vi.advanceTimersByTimeAsync(0);
		const runLeft = s.plugin.pdfTakeBackWait?.(P) !== undefined;
		const landed = c.disk.files.has(`${INK}/${c.X2}.json`);
		c.v.steps.push(`second pane's ink list, made before the rename: [${listed}]; first pane ${closeA ? "closed" : `on ${s.plugin.pdfIds.get(a.root) ?? "none"}`}; rename landed: ${landed}; take-back over: ${!runLeft}; second pane done yet: ${secondDone}`);
		if (runLeft) c.v.red.push("precondition: the first pane's take-back had not ended, so this cell tests nothing");
		if (!landed) c.v.red.push(`precondition: ${c.X2}.json is not live: the take-back did not land, so this cell tests nothing`);
		if (secondDone) c.v.red.push("precondition: the second pane went on before its list was let go, so this cell tests nothing");
		if (listed.includes(`${c.X2}.json`)) c.v.red.push("precondition: the second pane's list already held X-2, so this cell tests nothing");
		return a;
	};
	return { ...c, s, rootB, second, land, release };
}

it("PDF-TAKEBACK-HEARD-LEFT-FOR-TRASH: a take-back of P ends while a second pane on P waits on its ink list, then X-2 leaves P for trash/ by a leave before that pane goes on; it does not end on X-2, the leave file stays", async () => {
	const h = await heldAtList("heard-left-for-trash", P);
	await h.land(true);
	h.disk.files.set(`${INK}/${h.X}.json`, as(h.text, h.X, [P]));
	const leaves = h.s.plugin as unknown as { pairedInkLeaves(id: string, path: string, from: string): Promise<void> };
	await leaves.pairedInkLeaves(h.X2, P, h.X);
	await h.s.plugin.store.flush();
	const left = trashOf(h.disk, h.X2);
	const stillLive = h.disk.files.has(`${INK}/${h.X2}.json`);
	const known = h.s.plugin.pdfLeftForTrash?.(h.X2) === true;
	h.v.steps.push(`${h.X}.json put down claiming P, then ${h.X2} left P by a leave: ${h.X2}.json live: ${stillLive}; trash copies: ${left.join(", ") || "none"}; the session knows that leave: ${known}`);
	if (stillLive || left.length !== 1 || !known) h.v.red.push(`precondition: ${h.X2} did not leave for the trash, so this cell tests nothing`);
	const leftText = h.disk.files.get(left[0] ?? "");
	h.release();
	const b = await h.second;
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await h.s.plugin.store.flush();
	const idB = h.s.plugin.pdfIds.get(b.root) ?? "";
	const shown = h.s.plugin.pdfStore.strokes(idB).length;
	h.v.steps.push(`second pane opened on ${b.id}, 11 min later on ${idB} (${shown} strokes)`);
	if (b.id === h.X2 || idB === h.X2) h.v.red.push(`the second pane is on ${h.X2}, whose ink left for the trash`);
	else if (idB !== h.X || shown !== INK_C.length) h.v.red.push(`the second pane is on ${idB} with ${shown} strokes, not the kept ink ${h.X} with ${INK_C.length}`);
	if (h.disk.files.has(`${INK}/${h.X2}.json`)) h.v.red.push(`a live ${INK}/${h.X2}.json appeared`);
	if (left[0] !== undefined && leftText !== undefined) stays(h.v, left[0], leftText, "leave file");
	await finish(h.v);
});

it("PDF-TAKEBACK-HEARD-OTHER-PATH: a second pane on P has heard a take-back of P; an ask on that pane for another path gets nothing and takes nothing from it; the pane ends on X-2 with its strokes", async () => {
	const h = await heldAtList("heard-other-path", P);
	await h.land(true);
	const asked = h.s.plugin.pdfHeardTakeBacks?.(h.rootB, Q) ?? ["the plugin has no such ask"];
	h.v.steps.push(`asked on the second pane for ${Q}: [${asked.join(",")}]`);
	if (asked.length) h.v.red.push(`an ask for ${Q} on a pane that hears for P got [${asked.join(",")}]`);
	h.release();
	const b = await h.second;
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await h.s.plugin.store.flush();
	const idB = h.s.plugin.pdfIds.get(b.root) ?? "";
	const shown = h.s.plugin.pdfStore.strokes(idB).length;
	h.v.steps.push(`second pane opened on ${b.id}, 11 min later on ${idB} (${shown} strokes)`);
	if (idB !== h.X2 || shown !== INK_C.length) h.v.red.push(`the second pane is on ${idB} with ${shown} strokes, not ${h.X2} with ${INK_C.length}`);
	await finish(h.v);
});

it("PDF-TAKEBACK-END-OTHER-PATH: a pane opening Q, a copy of P's bytes, waits on its ink list while a take-back of P ends; it does not end on X-2, and after a stroke X-2 claims P alone with its own strokes", async () => {
	const h = await heldAtList("end-other-path", Q);
	const a = await h.land(false);
	h.release();
	const b = await h.second;
	await vi.advanceTimersByTimeAsync(11 * 60_000);
	await h.s.plugin.store.flush();
	const idA = h.s.plugin.pdfIds.get(a.root) ?? "";
	const idB = h.s.plugin.pdfIds.get(b.root) ?? "";
	const shown = h.s.plugin.pdfStore.strokes(idB).length;
	h.v.steps.push(`pane on P: ${idA}; pane on Q opened on ${b.id}, 11 min later on ${idB} (${shown} strokes)`);
	if (idA !== h.X2) h.v.red.push(`precondition: the pane on P is on ${idA}, not ${h.X2}, so this cell tests nothing`);
	if (idB === h.X2 || shown !== 0) h.v.red.push(`the pane on Q is on ${idB} with ${shown} strokes: it took P's ink`);
	if (idB !== h.X2) {
		h.s.plugin.pdfStore.replaceAll(idB, [stroke("q1", 30)]);
		await h.s.plugin.store.flush();
	}
	const onP = liveClaiming(h.disk, P);
	const onQ = liveClaiming(h.disk, Q);
	const say = (rows: [string, number][]) => rows.map(([p, n]) => `${p} (${n})`).join(", ") || "none";
	h.v.steps.push(`a stroke on Q's pane: live claiming P: ${say(onP)}; live claiming Q: ${say(onQ)}`);
	if (onP.length !== 1 || onP[0]![0] !== `${INK}/${h.X2}.json` || onP[0]![1] !== INK_C.length) h.v.red.push(`live ink files claiming P are not ${INK}/${h.X2}.json alone with ${INK_C.length} strokes`);
	if (onQ.length !== 1 || onQ[0]![0] === `${INK}/${h.X2}.json` || onQ[0]![1] !== 1) h.v.red.push(`live ink files claiming Q are not one file of its own with 1 stroke: ${say(onQ)}`);
	await finish(h.v);
});
