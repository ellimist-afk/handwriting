// Issue 68 stand-in for the 1.5.2 cells: the plugin's own start-up over a fake disk, with notes an outside writer changes or brings in mid-run.
import { expect, vi } from "vitest";
import { Platform, TFile } from "obsidian";
import { installFakeWindow } from "../routerHarness";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import pluginManifest from "../../manifest.json";
import HandwritingPlugin from "../../src/main";
import { inlineInk } from "../../src/inline/InkOverlay";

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

/** The globals the plugin's load reaches for, as the chain cell sets them. */
export function installStandInGlobals(): void {
	installFakeWindow();
	vi.stubGlobal("document", fakeDocument);
	vi.stubGlobal("MutationObserver", class {
		observe() {}
		disconnect() {}
		takeRecords() { return []; }
	});
	// Obsidian's createFragment global: a sink that takes any element call, so the what's-new notice can be built.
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
	});
}

// The stand-in vault's config folder, a user-chosen name as Obsidian allows.
const CONFIG_DIR = ".vault-config";
const PLUGIN_DIR = `${CONFIG_DIR}/plugins/handwriting`;
export const DATA_JSON = `${PLUGIN_DIR}/data.json`;

// A fake disk that also lists folders and answers a folder stat, as the vault adapter does.
export class DiskAdapter extends FakeAdapter {
	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const pre = path === "" || path === "/" ? "" : `${path.replace(/\/$/, "")}/`;
		const files = new Set<string>();
		const folders = new Set<string>();
		for (const p of [...this.files.keys(), ...this.dirs]) {
			if (!p.startsWith(pre) || p === path) continue;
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

function tfile(path: string, disk: DiskAdapter): TFile {
	const name = path.split("/").pop() ?? path;
	const dot = name.lastIndexOf(".");
	const parentPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "/";
	return Object.assign(new TFile(), {
		path,
		name,
		extension: dot >= 0 ? name.slice(dot + 1) : "",
		basename: dot >= 0 ? name.slice(0, dot) : name,
		parent: { path: parentPath, name: parentPath.split("/").pop() },
		stat: { get mtime() { return disk.mtimes.get(path) ?? 0; }, ctime: 0, get size() { return disk.files.get(path)?.length ?? 0; } },
	});
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

// Frontmatter as key: value lines, enough for the page id and a tag.
export function frontmatter(text: string | undefined): Record<string, unknown> | undefined {
	if (text === undefined) return undefined;
	const m = FRONT.exec(text);
	if (!m) return /^---\r?\n---(\r?\n|$)/.test(text) ? {} : undefined;
	const out: Record<string, unknown> = {};
	for (const line of (m[1] ?? "").split(/\r?\n/)) {
		const [, key, value] = /^([\w-]+):\s*(.*)$/.exec(line) ?? [];
		if (key !== undefined) out[key] = (value ?? "").replace(/^["']|["']$/g, "");
	}
	return out;
}

/** Frontmatter Obsidian cannot parse, as the stand-in tells it: a flow list left open. */
function yamlBroken(text: string | undefined): boolean {
	const m = text === undefined ? null : FRONT.exec(text);
	return m !== null && (m[1] ?? "").split(/\r?\n/).some((line) => /^[\w-]+:\s*\[[^\]]*$/.test(line));
}

type Handler = (...a: unknown[]) => unknown;

function standInApp(disk: DiskAdapter, local: Map<string, unknown>, problems: string[]) {
	const hidden = (p: string) => p.split("/").some((s) => s.startsWith("."));
	const tfiles = new Map<string, TFile>();
	for (const p of disk.files.keys()) if (!hidden(p)) tfiles.set(p, tfile(p, disk));
	// Notes on disk that Obsidian has not parsed yet: no cache entry, no "changed" event.
	const unindexed = new Set<string>();
	const vaultOn = new Map<string, Handler[]>();
	const metaOn = new Map<string, Handler[]>();
	const wsOn = new Map<string, Handler[]>();
	const layoutCbs: (() => void)[] = [];
	const add = (m: Map<string, Handler[]>) => (n: string, h: Handler) => { m.set(n, [...(m.get(n) ?? []), h]); return { n, h }; };
	const offref = (m: Map<string, Handler[]>) => (ref: { n: string; h: Handler }) => { m.set(ref.n, (m.get(ref.n) ?? []).filter((h) => h !== ref.h)); };
	// Obsidian's cache entry: none before the note is indexed; for frontmatter it cannot parse, no frontmatter and a first section of type yaml.
	const cache = (p: string): { frontmatter: Record<string, unknown> | undefined; sections: { type: string }[] } | null => {
		if (!tfiles.has(p) || !p.endsWith(".md") || unindexed.has(p)) return null;
		const text = disk.files.get(p);
		return yamlBroken(text) ? { frontmatter: undefined, sections: [{ type: "yaml" }] } : { frontmatter: frontmatter(text), sections: [] };
	};
	const fire = async (m: Map<string, Handler[]>, n: string, ...args: unknown[]) => { for (const h of m.get(n) ?? []) await h(...args); };
	const changed = (file: TFile) => window.setTimeout(() => { void fire(metaOn, "changed", file, disk.files.get(file.path) ?? "", cache(file.path)); }, 20);
	const missing = (what: string) => (...a: unknown[]) => { problems.push(`stand-in has no ${what}: ${JSON.stringify(a).slice(0, 200)}`); return undefined; };
	const workspace = {
		layoutReady: false,
		on: add(wsOn),
		offref: offref(wsOn),
		onLayoutReady: (fn: () => void) => (workspace.layoutReady ? fn() : void layoutCbs.push(fn)),
		getLeavesOfType: () => [],
		getActiveFile: () => null,
		getActiveViewOfType: () => null,
		getMostRecentLeaf: () => null,
		activeLeaf: null,
		iterateAllLeaves: () => {},
		trigger: () => {},
	};
	const metadataCache = {
		resolved: false,
		on: add(metaOn),
		offref: offref(metaOn),
		getFileCache: (f: TFile) => cache(f.path),
		getCache: (p: string) => cache(p),
	};
	const app = {
		loadLocalStorage: (k: string) => (local.has(k) ? local.get(k) : null),
		saveLocalStorage: (k: string, v: unknown) => { if (v === null || v === undefined) local.delete(k); else local.set(k, v); },
		vault: {
			adapter: disk,
			configDir: CONFIG_DIR,
			on: add(vaultOn),
			offref: offref(vaultOn),
			getName: () => "chain",
			getFileByPath: (p: string) => tfiles.get(p) ?? null,
			getAbstractFileByPath: (p: string) => tfiles.get(p) ?? null,
			getMarkdownFiles: () => [...tfiles.values()].filter((f) => f.extension === "md"),
			getFiles: () => [...tfiles.values()],
			getAllLoadedFiles: () => [...tfiles.values()],
			cachedRead: (f: TFile) => disk.read(f.path),
			read: (f: TFile) => disk.read(f.path),
			modify: async (f: TFile, data: string) => { await disk.write(f.path, data); changed(f); },
			process: async (f: TFile, fn: (data: string) => string) => {
				const out = fn(await disk.read(f.path));
				await disk.write(f.path, out);
				changed(f);
				return out;
			},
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
		fireWorkspace: (n: string, ...a: unknown[]) => fire(wsOn, n, ...a),
		// A cold start finishing: layout ready, then the full metadata index.
		finishStartup: async () => {
			workspace.layoutReady = true;
			for (const cb of layoutCbs.splice(0)) cb();
			metadataCache.resolved = true;
			await fire(metaOn, "resolved");
		},
		// An outside writer (a sync, another tool) changes a note on disk: the vault's modify, then the index's "changed", unless the note is held unindexed.
		outsideWrite: async (path: string, text: string) => {
			const file = tfiles.get(path);
			if (!file) throw new Error(`no note ${path} to write`);
			disk.externalWrite(path, text);
			await fire(vaultOn, "modify", file);
			if (!unindexed.has(path)) changed(file);
		},
		// A note arrives on disk mid-run: the vault's create, then the index's "changed" unless `indexed` is false (not parsed yet).
		arrive: async (path: string, text: string, indexed: boolean) => {
			if (tfiles.has(path)) throw new Error(`${path} is already there`);
			disk.externalWrite(path, text);
			const file = tfile(path, disk);
			tfiles.set(path, file);
			if (!indexed) unindexed.add(path);
			await fire(vaultOn, "create", file);
			if (indexed) changed(file);
		},
		// The index reaches a note it held back.
		index: (path: string) => {
			const file = tfiles.get(path);
			if (!file) throw new Error(`no note ${path} to index`);
			unindexed.delete(path);
			changed(file);
		},
	};
}

export type Host = ReturnType<typeof standInApp>;
type Plugin = Record<string, unknown> & { onload(): Promise<void>; onunload(): void };

/** The plugin's own load on the stand-in, then a cold start finishing (layout ready, index resolved, so the census runs). */
export async function start(disk: DiskAdapter, local: Map<string, unknown>, problems: string[]): Promise<{ host: Host; plugin: Plugin }> {
	const host = standInApp(disk, local, problems);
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
	return { host, plugin };
}

export async function sha(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function consoleInto(lines: string[]): void {
	for (const level of ["error", "warn"] as const) {
		vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { lines.push(`${level}: ${a.map((x) => (x instanceof Error ? x.stack ?? x.message : String(x))).join(" ")}`); });
	}
}

// Node's file system for the evidence files; the stand-in is desktop, as the stub's Platform says.
async function nodeFs() {
	if (Platform.isDesktop) return await import("node:fs");
	throw new Error("the evidence files need a desktop run");
}

// An ink file: one id's file straight under the ink folder, hidden or synced.
const isInk = (p: string) => /^\.?handwriting\/[^/]+\.json$/.test(p);
const fileIn = (dir: string, path: string) => `${dir}/${path}`;

// The 1.5.1 dump read back: bytes, mtimes, folders and local storage, each file checked against its index line.
async function readDump(dir: string) {
	const fs = await nodeFs();
	const disk = new DiskAdapter();
	const rows = fs.readFileSync(fileIn(dir, "index.tsv"), "utf8").trim().split("\n").slice(1);
	for (const row of rows) {
		const [p = "", hash = "", , mtime = "0"] = row.split("\t");
		const text = fs.readFileSync(fileIn(`${dir}/files`, p), "utf8");
		expect(await sha(text), `dump file ${p} does not match its index line`).toBe(hash);
		disk.files.set(p, text);
		disk.mtimes.set(p, Number(mtime));
	}
	for (const d of fs.readFileSync(fileIn(dir, "dirs.txt"), "utf8").split("\n")) if (d) disk.dirs.add(d);
	disk.clock = Math.max(disk.clock, ...disk.mtimes.values());
	const local = new Map<string, unknown>(JSON.parse(fs.readFileSync(fileIn(dir, "localStorage.json"), "utf8")) as [string, unknown][]);
	return { disk, local };
}

async function listing(disk: DiskAdapter): Promise<Map<string, string>> {
	const list = new Map<string, string>();
	for (const p of [...disk.files.keys()].sort()) list.set(p, await sha(disk.files.get(p) ?? ""));
	return list;
}
const tsv = (list: Map<string, string>) => `path\tsha256\n${[...list].map(([p, h]) => `${p}\t${h}`).join("\n")}\n`;

// Every wait the plugin arms, run out on the fake clock: an hour, one minute at a time.
export async function waitsOut(): Promise<void> {
	for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(60_000);
}

/** A note's text with its page id line set to `id`. */
export function withPageId(text: string, id: string): string {
	const old = frontmatter(text)?.["handwriting-page-id"];
	if (typeof old !== "string") throw new Error("the note carries no page id");
	return text.replace(`handwriting-page-id: ${old}`, `handwriting-page-id: ${id}`);
}

/** One step of a cell: what the outside world does, then every wait run out, then a file list. */
export interface Step {
	name: string;
	does: string;
	act: (world: World) => Promise<void>;
}

/** The outside world a step drives. Every note text it writes is kept, so a text change 1.5.2 makes is told apart from the plant's. */
export interface World {
	disk: DiskAdapter;
	outsideWrite(path: string, text: string): Promise<void>;
	arrive(path: string, text: string, indexed: boolean): Promise<void>;
	index(path: string): void;
	advance(ms: number): Promise<void>;
}

export interface Cell {
	/** The id whose ink file must stay under its name. */
	oldId: string;
	/** A note put on the 1.5.1 disk before 1.5.2 starts. */
	preStart?: { path: string; text: string; does: string };
	steps: Step[];
	/** Notes opened at the end, after the last list: what each points at and the strokes it reads. */
	opened: string[];
}

/**
 * Runs one cell at 1.5.2 over the 1.5.1 dump and writes its evidence under `<out>/152-<name>`. Pass line: the old id's ink
 * file is under its name with its bytes at every list, every other ink file of the dump is under its name, nothing is
 * renamed, and no note's text differs from the dump or the plant other than an id line 1.5.2 rewrote (a fact, told apart).
 * Self-check (JA_SELFCHECK=1): the old id's file is taken off the disk by hand before the last list, so the line must go red.
 */
export async function runCell(name: string, cell: Cell, env: { out: string; dump: string; selfCheck: boolean }): Promise<{ red: string[]; problems: string[]; strokes: Record<string, number> }> {
	const dir = fileIn(env.out, `152-${name}${env.selfCheck ? "-selfcheck" : ""}`);
	const problems: string[] = [];
	const errors: string[] = [];
	consoleInto(errors);
	const { disk, local } = await readDump(env.dump);
	const expected = new Map<string, string>();
	if (cell.preStart) {
		disk.externalWrite(cell.preStart.path, cell.preStart.text);
		expected.set(cell.preStart.path, cell.preStart.text);
	}
	const dumpList = await listing(disk);
	const { host, plugin } = await start(disk, local, problems);
	await waitsOut();
	const before = await listing(disk);
	for (const [p] of before) if (p.endsWith(".md") && !expected.has(p)) expected.set(p, disk.files.get(p) ?? "");
	const data0 = JSON.parse(disk.files.get(DATA_JSON) ?? "{}") as { inkFolder?: string };
	const folder = data0.inkFolder ?? ".handwriting";
	const oldFile = `${folder}/${cell.oldId}.json`;
	const oldHash = before.get(oldFile);
	expect(oldHash, `the dump has no ink file under ${cell.oldId}, so this cell proves nothing`).toBeTruthy();

	const world: World = {
		disk,
		outsideWrite: async (p, text) => { expected.set(p, text); await host.outsideWrite(p, text); },
		arrive: async (p, text, indexed) => { expected.set(p, text); await host.arrive(p, text, indexed); },
		index: (p) => host.index(p),
		advance: async (ms) => { await vi.advanceTimersByTimeAsync(ms); },
	};
	const lists: { name: string; does: string; list: Map<string, string> }[] = [];
	let removed = "";
	for (const [i, step] of cell.steps.entries()) {
		await step.act(world);
		await waitsOut();
		if (env.selfCheck && i === cell.steps.length - 1 && disk.files.has(oldFile)) {
			removed = oldFile;
			disk.files.delete(oldFile);
			disk.mtimes.delete(oldFile);
		}
		lists.push({ name: `list-${i + 1}-${step.name}`, does: step.does, list: await listing(disk) });
	}
	const pending = vi.getTimerCount();

	// The notes opened at the end: what each carries, whether its id has a file, its lock, and the strokes it reads.
	for (const p of cell.opened) await inlineInk.ensureLoaded(p);
	await waitsOut();
	const loaded = await listing(disk);
	const points: string[] = ["path\tcarries\tink file there\tduplicate locked\tload\tstrokes"];
	const reads: string[] = [];
	const strokes: Record<string, number> = {};
	for (const p of cell.opened) strokes[p] = inlineInk.strokes(p).length;
	for (const p of [...disk.files.keys()].filter((q) => q.endsWith(".md")).sort()) {
		const id = frontmatter(disk.files.get(p))?.["handwriting-page-id"];
		const there = typeof id === "string" ? String(disk.files.has(`${folder}/${id}.json`)) : "-";
		const read = cell.opened.includes(p) ? `${inlineInk.record(p).load}\t${inlineInk.strokes(p).length}` : "not opened\t-";
		points.push(`${p}\t${typeof id === "string" ? id : "-"}\t${there}\t${String(inlineInk.isDuplicateLocked(p))}\t${read}`);
		if (cell.opened.includes(p)) reads.push(`read: ${p} carries ${typeof id === "string" ? id : "no id"}, reads ${inlineInk.strokes(p).length} strokes`);
	}
	const ledger = plugin as unknown as { pageIds: { snapshot(): Record<string, string> }; ambiguousIds: Map<string, string[]> };
	const owners = Object.entries(ledger.pageIds.snapshot()).map(([id, p]) => `owner\t${id}\t${p}`);
	const shared = [...ledger.ambiguousIds].map(([id, ps]) => `shared\t${id}\t${ps.join(", ")}`);

	// The pass line, per list; facts beside it.
	const red: string[] = [];
	const facts: string[] = [];
	for (const { name: ln, list } of [...lists, { name: "list-opened", list: loaded }]) {
		const fresh = new Map<string, string[]>();
		for (const [p, h] of list) if (!before.has(p)) fresh.set(h, [...(fresh.get(h) ?? []), p]);
		if (list.get(oldFile) !== oldHash) {
			const now = list.has(oldFile) ? "there with other bytes" : "gone";
			red.push(`${ln}: the old id's ink file is not under its name (${now}): ${oldFile}; its bytes now at: ${(fresh.get(oldHash ?? "") ?? []).join(", ") || "no new name"}`);
		}
		for (const [p, h] of before) {
			if (p !== oldFile && isInk(p) && !list.has(p)) red.push(`${ln}: ink file missing under its name: ${p}`);
			if (p !== oldFile && !list.has(p) && fresh.has(h)) red.push(`${ln}: renamed: ${p} -> ${(fresh.get(h) ?? []).join(", ")}`);
			if (p.endsWith(".md") && !list.has(p)) red.push(`${ln}: note missing: ${p}`);
			if (isInk(p) && list.has(p) && list.get(p) !== h) facts.push(`${ln}: ink bytes changed: ${p}`);
		}
		for (const p of list.keys()) if (!before.has(p)) facts.push(`${ln}: new name: ${p}`);
	}
	for (const [p, text] of expected) {
		const now = disk.files.get(p);
		if (now === undefined || now === text) continue;
		const was = frontmatter(text)?.["handwriting-page-id"];
		const is = frontmatter(now)?.["handwriting-page-id"];
		if (typeof was === "string" && typeof is === "string" && withPageId(text, is) === now) facts.push(`id line rewritten by 1.5.2: ${p}: ${was} -> ${is}`);
		else red.push(`note text changed by 1.5.2: ${p}`);
	}

	const fs = await nodeFs();
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(fileIn(dir, "dump.tsv"), tsv(dumpList));
	fs.writeFileSync(fileIn(dir, "before.tsv"), tsv(before));
	for (const { name: ln, list } of lists) fs.writeFileSync(fileIn(dir, `${ln}.tsv`), tsv(list));
	fs.writeFileSync(fileIn(dir, "list-opened.tsv"), tsv(loaded));
	fs.writeFileSync(fileIn(dir, "points.tsv"), `${points.join("\n")}\n`);
	fs.writeFileSync(fileIn(dir, "ledger.tsv"), `${[...owners, ...shared].join("\n")}\n`);
	fs.writeFileSync(fileIn(dir, "log-152.txt"), `${disk.log.join("\n")}\n`);
	fs.writeFileSync(fileIn(dir, "console-152.txt"), `${[...problems, ...errors].join("\n")}\n`);
	fs.writeFileSync(fileIn(dir, "verdict.txt"), `${[
		`cell ${name} at 1.5.2; old id ${cell.oldId}, its ink file ${oldFile} (${oldHash ?? "-"})`,
		...(cell.preStart ? [`before 1.5.2 starts: ${cell.preStart.does}`] : []),
		`before.tsv: after 1.5.2's start-up and every wait run out, before the first step; ${before.size} files`,
		...lists.map(({ name: ln, does }) => `${ln}.tsv: ${does}, then every wait run out (an hour on the fake clock)`),
		`list-opened.tsv: after ${cell.opened.join(" and ")} opened and every wait run out; timers left before the opens: ${pending}`,
		...(removed ? [`self-check: removed by hand before the last list: ${removed}`] : []),
		...(red.length ? red.map((l) => `RED ${l}`) : [`PASS: ${oldFile} under its name with its bytes at every list; every other ink file under its name; 0 renames; no note text changed but by the plant`]),
		...facts.map((l) => `fact ${l}`),
		...reads.map((l) => `fact ${l}`),
	].join("\n")}\n`);
	return { red, problems, strokes };
}
