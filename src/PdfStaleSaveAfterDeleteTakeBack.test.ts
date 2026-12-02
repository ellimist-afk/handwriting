// A save held then failing as the PDF is deleted, a later batch that adds a stroke drawn after it, then back and opened.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { installFakeWindow } from "../test/routerHarness";
import { FakeAdapter } from "./persistence/FakeAdapter";
import type { InkStroke } from "./ink/Stroke";
import pluginManifest from "../manifest.json";
import HandwritingPlugin from "./main";

// Every Notice the plugin shows, by its text.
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

const P = "Docs/Lecture.pdf";
const PDF_BYTES = new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${"x".repeat(5000)}\n%%EOF\n`);
const GRACE = 10_000;
const NOW = Date.parse("2026-11-26T12:00:00Z");

// A fake disk that lists folders, answers a folder stat and keeps a trail of each ink write and rename with its strokes.
class DiskAdapter extends FakeAdapter {
	failed: string[] = [];
	trail: string[] = [];

	async write(path: string, data: string): Promise<void> {
		const ink = path.startsWith(`${INK}/`);
		if (ink) this.trail.push(`write start ${path} ${strokeIds(data)}`);
		try {
			await super.write(path, data);
			if (ink) this.trail.push(`write done ${path}`);
		} catch (e) {
			this.failed.push(`${path} ${strokeIds(data)}`);
			if (ink) this.trail.push(`write failed ${path}`);
			throw e;
		}
	}

	async rename(from: string, to: string): Promise<void> {
		this.trail.push(`rename ${from} ${strokeIds(this.files.get(from))} -> ${to}`);
		await super.rename(from, to);
	}

	async remove(path: string): Promise<void> {
		this.trail.push(`remove ${path} ${strokeIds(this.files.get(path))}`);
		await super.remove(path);
	}

	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const at = path.replace(/\/$/, "");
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
		const f = this.files.get(path);
		if (f !== undefined) return { mtime: this.mtimes.get(path) ?? 0, size: f.length };
		if (this.dirs.has(path) || [...this.files.keys()].some((p) => p.startsWith(`${path}/`))) return { type: "folder", mtime: 0, size: 0 };
		return null;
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
			getName: () => "pdferaseall",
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
	store: { flush(): Promise<void> };
	pdfStore: {
		replaceAll(id: string, s: readonly InkStroke[]): void;
		strokes(id: string): readonly InkStroke[];
	};
};

// The real plugin on the stand-in app; faked: the app, the disk (a held then failing write) and the clock.
async function start(disk: DiskAdapter, local: Map<string, unknown>, problems: string[]) {
	const host = standInApp(disk, local, problems);
	host.seed(P);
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
	await host.finishStartup();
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
	// The open, then every retry run out (10 s doubling to 5 min): the stroke ids the pane shows after.
	const look = async (path: string) => {
		const o = await open(path);
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		await plugin.store.flush();
		const idAfter = plugin.pdfIds.get(o.root) ?? "";
		const ids = plugin.pdfStore.strokes(idAfter).map((s) => s.id);
		close(o.root);
		return { ...o, idAfter, ids };
	};
	return { plugin, host, open, close, look };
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
const ADDED = [...INK_A.slice(0, 2), stroke("b1", 100)];

// That ink file with its strokes renamed old1, old2 and cut to two: the same writer's shape, one field changed.
function olderCopy(text: string): string {
	const obj = JSON.parse(text) as Record<string, unknown> & { strokes: Record<string, unknown>[] };
	const shape = [(o: unknown) => JSON.stringify(o), (o: unknown) => JSON.stringify(o, null, 2), (o: unknown) => JSON.stringify(o, null, "\t")]
		.find((f) => f(obj) === text);
	if (!shape) throw new Error("precondition: the ink file round-trips through JSON");
	return shape({ ...obj, strokes: obj.strokes.slice(0, 2).map((s, i) => ({ ...s, id: `old${i + 1}` })) });
}

function trashOf(disk: DiskAdapter, id: string): string[] {
	return [...disk.files.keys()].filter((k) => k.includes("/trash/") && (k.split("/").pop() ?? "").startsWith(`${id}-`)).sort();
}

function strokeIds(text: string | undefined): string {
	if (text === undefined) return "absent";
	try {
		return JSON.stringify((JSON.parse(text) as { strokes?: { id: string }[] }).strokes?.map((s) => s.id) ?? null);
	} catch {
		return "unparseable";
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(NOW));
	shown.length = 0;
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// "closed": P closed before its delete; "open": P left open, its delete takes the later batch; "none": no later batch.
type Where = "closed" | "open" | "none";
const AT_REMOVE: Record<Where, string> = {
	closed: "pending false, in flight 2",
	open: "pending false, in flight 2",
	none: "pending false, in flight 1",
};

// P drawn on and saved, an older plain copy of its id in trash/; one stroke erased, its save held at the disk; `later`
// drawn after it (or, with "none", nothing more); P closed (left open with "open") and deleted, the wait run out;
// the held save fails. Then P back and opened.
async function failThenDeleteThenOpen(cell: string, later: readonly InkStroke[], where: Where) {
	const disk = new DiskAdapter();
	const problems: string[] = [];
	const s = await start(disk, new Map<string, unknown>(), problems);
	// Each call of the store's delete is put on the trail with where the later batch sits, then runs as it is.
	const store = s.plugin.store as unknown as {
		remove(id: string): Promise<boolean>;
		pending: Map<string, unknown>;
		inFlight: Map<string, unknown[]>;
	};
	const remove = store.remove.bind(store);
	const atRemove: string[] = [];
	store.remove = (id: string) => {
		atRemove.push(`pending ${store.pending.has(id)}, in flight ${store.inFlight.get(id)?.length ?? 0}`);
		disk.trail.push(`mark: store remove ${id} called, ${atRemove[atRemove.length - 1]}`);
		return remove(id);
	};
	await vi.advanceTimersByTimeAsync(5_000);
	const first = await s.open(P);
	expect(first.id, "precondition: the PDF got an ink id").toMatch(/^pdf-/);
	s.plugin.pdfStore.replaceAll(first.id, INK_A);
	await s.plugin.store.flush();
	const live = `${INK}/${first.id}.json`;
	const bytes = disk.files.get(live);
	expect(bytes, `precondition: ${live} was written`).toBeDefined();
	const older = { name: `${INK}/trash/${first.id}-${NOW - 60_000}.json`, text: olderCopy(bytes!) };
	disk.files.set(older.name, older.text);

	let release: () => void = () => {};
	disk.writeGate = new Promise<void>((r) => (release = r));
	const attempts = disk.writeAttempts;
	const trailAt = disk.trail.length;
	disk.trail.push("mark: save of the first erase to be held");
	s.plugin.pdfStore.replaceAll(first.id, INK_A.slice(0, 2));
	await vi.advanceTimersByTimeAsync(800);
	expect(disk.writeAttempts, "precondition: the save of the first erase reached the disk and is held").toBe(attempts + 1);
	disk.writeGate = null;
	if (where !== "none") s.plugin.pdfStore.replaceAll(first.id, later);
	if (where !== "open") s.close(first.root);
	disk.trail.push("mark: P deleted");
	let handled = false;
	const deleted = s.host.deletePdf(P).then(() => { handled = true; disk.trail.push("mark: delete handlers done"); });
	await vi.advanceTimersByTimeAsync(GRACE + 1_000);
	disk.trail.push(`mark: wait out, handlers done ${handled}; held save let go to fail`);
	expect(atRemove[0], "precondition: where the later batch sits at the store's delete").toBe(AT_REMOVE[where]);
	expect(disk.writeAttempts, "precondition: only the held save has reached the disk").toBe(attempts + 1);
	disk.failWriteTimes = 1;
	release();
	await deleted;
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2_000);
	await s.plugin.store.flush();
	const trashed = trashOf(disk, first.id);
	console.log(`CELL ${cell}: at the delete ${atRemove.join(" | ")}; after it, live ${strokeIds(disk.files.get(live))}; trash ${trashed.map((p) => `${p} ${strokeIds(disk.files.get(p))}`).join(" | ")}; failed ${disk.failed.join(" | ") || "none"}`);
	for (const row of disk.trail.slice(trailAt)) console.log(`CELL ${cell}: disk ${row}`);
	expect(disk.failed, "precondition: the failure was the held save of the first erase").toEqual([`${live}.tmp ["a1","a2"]`]);
	expect(disk.files.has(live), `precondition: ${live} left its live name`).toBe(false);
	expect(disk.files.get(older.name), "precondition: the older plain copy is in trash/").toBe(older.text);

	await s.host.createPdf(P);
	const seen = await s.look(P);
	console.log(`CELL ${cell}: P back, opened on ${seen.idAfter}: shows ${JSON.stringify(seen.ids)}; notices: ${shown.join(" | ") || "none"}`);
	expect(problems, "the plugin used a part of the app this stand-in does not have").toEqual([]);
	expect(seen.idAfter, "the open takes back the PDF's own id").toBe(first.id);
	return seen.ids;
}

it("a later batch that adds a stroke, P closed, the batch in the page chain at the delete; the held save fails; P back and opened shows the added stroke", async () => {
	expect(await failThenDeleteThenOpen("pdf stale, closed", ADDED, "closed"), "the open shows the later batch").toEqual(["a1", "a2", "b1"]);
});

it("control: no later batch; the held save fails; P back and opened shows the failed save, the newest state", async () => {
	expect(await failThenDeleteThenOpen("pdf stale control", [], "none"), "the open shows the failed save").toEqual(["a1", "a2"]);
});

