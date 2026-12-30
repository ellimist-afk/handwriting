import { codeFolding, foldEffect } from "@codemirror/language";
import { history } from "@codemirror/commands";
import { EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { vi } from "vitest";
import { findInkOffPage } from "../recover/FindInk";
import { findInkLookups } from "../recover/FindInkModal";
import { hasFrontmatterBlock } from "../inline/InlineClaim";
import { inlineInk } from "../inline/InkOverlay";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension } from "./BlockEmbedExtension";
import { changeBlockStrokes, forgetBlockPage, setBlockSaves } from "./BlockInkSession";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockPicturesFollowNote, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { rig, type Rig } from "./blockDuplicateMoveRig.test.util";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { markOf, rendered } from "./blockNamesDevice.test.util";

export const A = "Original.md";
export const B = "Original 1.md";
export const ID = "0a670000-0000-4000-8000-00000000000a";
export const page = (id: string): string => `.handwriting/${id}.json`;
export const withId = (body: string, id = ID): string => `---\nhandwriting-page-id: ${id}\n---\n${body}`;
export const BODY = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nLast paragraph.\n";

export function stroke(id: string, x = 10): InkStroke {
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

export interface Vault {
	files: Map<string, string>;
	mtimes: Map<string, number>;
	texts: Map<string, string>;
	storage: Map<string, string>;
	owners: Record<string, string>;
}

export function blockPage(id: string, strokes: string[], more: Partial<PageData> = {}): string {
	return serializePage({ ...emptyPage(id), surface: "block", blockBox: { width: 600, height: 120 }, strokes: strokes.map((s) => stroke(s)), unknownTop: { blockPlaced: true }, ...more });
}

export function notePage(id: string, places: unknown[] | null, strokes: string[] = ["loose"]): string {
	return serializePage({ ...emptyPage(id), surface: "inline", strokes: strokes.map((s) => stroke(s, 200)), unknownTop: places ? { blockPlaces: places } : {} });
}

export interface NoteWith {
	body?: string;
	over?: (string | number)[];
	more?: unknown[];
	loose?: string[];
	id?: string;
	path?: string;
}

export async function vaultWith(shown: Shown, note: NoteWith = {}): Promise<Vault> {
	const v: Vault = { files: new Map(), mtimes: new Map(), texts: new Map(), storage: new Map(), owners: {} };
	addNote(v, note);
	const s = start(v, shown);
	for (const id of blockIdsIn(v)) s.p.store.schedule(id, (await s.p.store.load(id)).data);
	await s.settle();
	s.end();
	return v;
}

export const blockIdsIn = (v: Vault): string[] => inkFiles(v).map((f) => f.slice(".handwriting/".length, -".json".length)).filter((id) => /\.block[0-9]+$/.test(id));

export function addNote(v: Vault, { body = BODY, over = ["Second", "Third", "end"], more = [], loose, id = ID, path = A }: NoteWith): void {
	const text = withId(body, id), plain = text.replace(/\r\n/g, "\n");
	const at = (line: string | number): number =>
		typeof line === "number" ? startOfLine(plain, line) : line === "end" ? plain.length : plain.indexOf(`\n${line}`) + 1;
	const places = [...over.map((line, i) => ({ pageId: `${id}.block${i + 1}`, from: at(line) })), ...more];
	const put = (file: string, bytes: string): void => void (v.files.set(file, bytes), v.mtimes.set(file, 1 + v.mtimes.size));
	put(page(id), notePage(id, places.length > 0 ? places : null, loose));
	over.forEach((_, i) => {
		const block = `${id}.block${i + 1}`;
		put(page(block), blockPage(block, [`ink${i + 1}`]));
	});
	v.texts.set(path, text);
	v.owners[id] = path;
}

export const startOfLine = (text: string, n: number): number => text.split("\n").slice(0, 3 + n).join("\n").length + 1;

const standsAt = (text: string, from: number): string => (from >= text.length ? "end" : from !== 0 && text[from - 1] !== "\n" ? `inside a line at ${from}` : text.slice(from).split("\n")[0]!);

export function listOf(v: Vault, path: string): { block: string; line: string; out?: true }[] {
	const text = v.texts.get(path)!.replace(/\r\n/g, "\n"), id = idOf(v, path);
	const raw = JSON.parse(v.files.get(page(id)) ?? "{}") as { blockPlaces?: { pageId?: string; from?: number; out?: boolean }[] };
	return (raw.blockPlaces ?? []).map((e) => ({ block: (e.pageId ?? "?").replace(id, "own"), line: standsAt(text, e.from ?? -1), ...(e.out ? { out: true as const } : {}) }));
}
export const placesOf = (v: Vault, path: string): { block: string; from: number }[] => {
	const id = idOf(v, path), raw = JSON.parse(v.files.get(page(id)) ?? "{}") as { blockPlaces?: { pageId: string; from: number }[] };
	return (raw.blockPlaces ?? []).map((e) => ({ block: e.pageId.replace(id, "own"), from: e.from }));
};

export const idOf = (v: Vault, path: string): string => parseMarkdownPage(v.texts.get(path)!).pageId ?? "none";
export const strokesOf = (v: Vault, id: string): string[] | null => {
	const bytes = v.files.get(page(id));
	return bytes === undefined ? null : parsePage(bytes, id).data.strokes.map((s) => s.id);
};

export type Step = (op: string, path: string, to?: string) => Promise<void> | void;
export interface Shown {
	file: TFile | null;
	notices: string[];
}

export function inTurn(ms: number, { every = 0, fails, takes }: { every?: number; fails?: (op: string, path: string) => number | undefined; takes?: (op: string, path: string) => number | undefined } = {}): Step {
	let last: Promise<void> = Promise.resolve(), n = 0;
	const wait = (time: number): Promise<void> => new Promise((go) => void setTimeout(go, time));
	const turn = (step: () => Promise<void>): Promise<void> => {
		const mine = last.then(step);
		last = mine.catch(() => undefined);
		return mine;
	};
	return (op, path) => {
		const after = fails?.(op, path), time = after ?? takes?.(op, path) ?? ms;
		const mine = turn(async () => {
			await wait(time);
			if (after !== undefined) throw new Error("EBUSY");
		});
		if (every > 0 && ++n % every === 0) void turn(() => wait(ms));
		return mine;
	};
}

const open = new Set<() => void>();
export function endSessions(): void {
	for (const end of [...open]) end();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
}

const OPS = ["exists", "read", "write", "rename", "remove", "mkdir", "stat", "list"] as const;

export function start(v: Vault, shown: Shown, { lag = 20 }: { lag?: number } = {}) {
	vi.stubGlobal("window", globalThis);
	if (!vi.isFakeTimers()) vi.useFakeTimers();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	const errors: string[] = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")));
	const r: Rig = rig([]);
	const p = r.plugin, disk = r.fake;
	Object.assign(disk, { files: v.files, mtimes: v.mtimes, clock: 1000 + v.mtimes.size });
	(r as { texts: Map<string, string> }).texts = v.texts;
	(p.settings as { pageOwners: Record<string, string> }).pageOwners = { ...v.owners };

	const unload: (() => void)[] = [];
	const trace: string[] = [];
	const s = { step: null as Step | null, processed: null as ((path: string) => void) | null, lag };
	let dead = false;
	const never = (): Promise<never> => new Promise(() => {});
	const through = async <T>(op: string, path: string, to: string | undefined, run: () => T | Promise<T>): Promise<T> => {
		if (dead) return never();
		trace.push(to === undefined ? `${op} ${path}` : `${op} ${path} -> ${to}`);
		try {
			await s.step?.(op, path, to);
		} catch (err) {
			if (op === "exists") return false as T;
			throw err;
		}
		if (dead) return never();
		return run();
	};
	Object.assign(disk, {
		list: async (folder: string) => {
			const under = [...v.files.keys()].filter((k) => k.startsWith(`${folder}/`)).map((k) => k.slice(folder.length + 1));
			return { files: under.filter((k) => !k.includes("/")).map((k) => `${folder}/${k}`), folders: [...new Set(under.filter((k) => k.includes("/")).map((k) => `${folder}/${k.slice(0, k.indexOf("/"))}`))] };
		},
	});
	const straight = { exists: disk.exists.bind(disk), read: disk.read.bind(disk), stat: disk.stat.bind(disk), list: (disk as unknown as { list: (f: string) => Promise<{ files: string[]; folders: string[] }> }).list };
	for (const op of OPS) {
		const own = (disk as unknown as Record<string, (...args: string[]) => Promise<unknown>>)[op]!.bind(disk);
		Object.assign(disk, { [op]: (a: string, b?: string) => through(op, a, op === "rename" ? b : undefined, () => own(a, b!)) });
	}

	const notes = new Map<string, TFile>();
	const fileAt = (path: string): TFile | null => {
		if (!v.texts.has(path) && !(path.endsWith(".svg") && v.files.has(path))) return null;
		const dot = path.lastIndexOf(".");
		const file = notes.get(path) ?? Object.assign(new TFile(), { path, name: path, basename: path.slice(0, dot), extension: path.slice(dot + 1) });
		notes.set(path, file);
		return file;
	};
	const seen = new Map(v.texts);
	const cacheAt = (path: string): object | null => {
		const text = seen.get(path);
		if (text === undefined || !v.texts.has(path)) return null;
		if (!hasFrontmatterBlock(text)) return { sections: [{ type: "paragraph" }] };
		if (/^tags: \[x$/m.test(text)) return { sections: [{ type: "yaml" }, { type: "paragraph" }] };
		const id = parseMarkdownPage(text).pageId;
		return { frontmatter: id ? { "handwriting-page-id": id } : {}, sections: [{ type: "yaml" }, { type: "paragraph" }], embeds: [] };
	};
	const index = (path: string): void => {
		const file = fileAt(path);
		const run = (): void => {
			if (dead || !file || !v.texts.has(file.path)) return;
			seen.set(file.path, v.texts.get(file.path)!);
			p.checkPageIdentity(file.path);
		};
		if (s.lag < 0) run();
		else window.setTimeout(run, s.lag);
	};
	const heard: { name: string; run: (file: { path: string }) => void }[] = [];
	const tell = (name: string, path: string): void => {
		for (const h of heard) if (h.name === name) h.run(fileAt(path) ?? { path });
	};
	Object.assign(p.app.metadataCache, {
		getCache: cacheAt,
		getFileCache: (f: { path: string }) => cacheAt(f.path),
		getFirstLinkpathDest: (link: string) => (link.endsWith(".svg") ? fileAt(link) : null),
		fileToLinktext: (f: { path: string }) => f.path,
		resolvedLinks: {},
	});
	const readNote = async (path: string): Promise<string> => {
		if (dead) return never();
		const text = v.texts.get(path);
		if (text === undefined) throw new Error(`ENOENT ${path}`);
		return text;
	};
	interface Pane { path: () => string; take: (before: string, after: string) => void; view: object }
	const panes = new Set<Pane>(), readers = new Set<{ destroy(): void }>();
	Object.assign(p.app.vault, {
		getFileByPath: fileAt,
		getAbstractFileByPath: (path: string) => (path === "/" ? { children: [...v.files.keys()].filter((k) => k.endsWith(".svg")).map(fileAt) } : fileAt(path)),
		getMarkdownFiles: () => [...v.texts.keys()].map((path) => fileAt(path)!),
		getFiles: () => [...v.texts.keys()].map((path) => fileAt(path)!),
		getResourcePath: (f: { path: string }) => `app://vault/${f.path}`,
		on: (name: string, run: (file: { path: string }) => void) => (heard.push({ name, run }), {}),
		offref: () => {},
		cachedRead: (f: { path: string }) => readNote(f.path),
		read: (f: { path: string }) => readNote(f.path),
		process: (f: { path: string }, change: (data: string) => string) => through("process", f.path, undefined, () => {
			const before = v.texts.get(f.path);
			if (before === undefined) throw new Error(`ENOENT ${f.path}`);
			const after = change(before);
			v.texts.set(f.path, after);
			if (after !== before) {
				for (const pane of panes) if (pane.path() === f.path) window.setTimeout(() => pane.take(before, after), 10);
				index(f.path);
			}
			return after;
		}),
		create: async (path: string, bytes: string) => {
			await through("create", path, undefined, () => (v.files.set(path, bytes), v.mtimes.set(path, ++disk.clock)));
			tell("create", path);
		},
		modify: async (f: { path: string }, bytes: string) => {
			await through("modify", f.path, undefined, () => (v.files.set(f.path, bytes), v.mtimes.set(f.path, ++disk.clock)));
			tell("modify", f.path);
		},
	});
	p.app.fileManager = {
		trashFile: async (f: { path: string }) => {
			v.files.delete(f.path);
			tell("delete", f.path);
		},
		renameFile: async (f: { path: string }, to: string) => {
			v.files.set(to, v.files.get(f.path)!);
			v.files.delete(f.path);
			notes.delete(f.path);
			tell("rename", to);
		},
	};
	p.app.workspace.getLeavesOfType = (type: string) => (type === "markdown" ? [...panes].map((pane) => ({ view: pane.view })) : []);
	p.app.loadLocalStorage = (key: string): unknown => (key === BLOCK_INSERT_SEEN_KEY ? true : v.storage.has(key) ? (JSON.parse(v.storage.get(key)!) as unknown) : null);
	p.app.saveLocalStorage = (key: string, value: unknown) => {
		if (dead) return;
		if (value === null) v.storage.delete(key);
		else v.storage.set(key, JSON.stringify(value));
	};
	p.register = (run: () => void) => void unload.push(run);
	p.registerEvent = () => {};
	p.persistOwners = () => {
		p.settings.pageOwners = p.pageIds.snapshot();
		if (!dead) v.owners = { ...p.settings.pageOwners };
	};
	Object.assign(p.settings, { partDoneFollows: {}, boardOwners: {}, boardReleased: {} });
	p.pendingRecycle = new Map();
	p.pdfPathById = new Map();
	p.pdfStore.waitingDeletions = () => new Map();
	(inlineInk as unknown as { host: { notify: (m: string) => void } }).host.notify = (m) => void shown.notices.push(m);
	const extension = blockEmbedExtension(blockEmbedHost(p));
	const asked: AskedBlockSaves = new Map();
	let goes = (): void => {};
	const gone = new Promise<never>((_, stop) => (goes = () => stop(new Error("the app is gone"))));
	gone.catch(() => undefined);
	const pictures = blockSvgHost(p, asked) as unknown as Record<string, unknown>;
	for (const [name, own] of Object.entries(pictures)) {
		if (typeof own !== "function") continue;
		pictures[name] = (...args: unknown[]): unknown => {
			const out: unknown = Reflect.apply(own, pictures, args);
			return out instanceof Promise ? Promise.race([out, gone]) : out;
		};
	}
	const writer = new BlockSvgWriter(pictures as unknown as ConstructorParameters<typeof BlockSvgWriter>[0]);
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	const paths = new Set(v.texts.keys());
	p.buildPageIdIndex();
	const keep = { load: (key: string): unknown => p.app.loadLocalStorage(key) as unknown, save: (key: string, value: unknown): void => p.app.saveLocalStorage(key, value) };
	void writer.keepOwed(keep, () => p.pageIdWatchReady, (id) => p.store.load(id, { restore: false }));

	const end = (): void => {
		if (!open.delete(end)) return;
		dead = true;
		goes();
		vi.clearAllTimers();
		for (const left of readers) left.destroy();
		for (const stop of unload.splice(0)) stop();
		setBlockSaves(null);
		for (const path of [...paths, ...v.texts.keys()]) inlineInk.handleDelete(path);
		for (const left of [inlineInk.pendingPersists, inlineInk.firstWrites]) left.clear();
		for (const file of v.files.keys()) if (file.includes(".block")) forgetBlockPage(file.slice(file.lastIndexOf("/") + 1, -".json".length));
		vi.clearAllTimers();
	};
	open.add(end);

	const quit = async (): Promise<number> => {
		const tasks: (() => Promise<void>)[] = [], from = Date.now();
		let done = false;
		p.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
		void Promise.all(tasks.map((task) => task())).finally(() => (done = true));
		for (let i = 0; i < 4000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
		const took = Date.now() - from;
		end();
		return took;
	};

	const settle = async (ms = 16000): Promise<void> => {
		for (let t = 0; t < ms; t += 1000) await vi.advanceTimersByTimeAsync(Math.min(1000, ms - t));
	};

	const put = (path: string, text: string): void => {
		paths.add(path);
		v.texts.set(path, text);
		index(path);
	};
	const rename = (from: string, to: string): void => {
		paths.add(to);
		const file = fileAt(from)!;
		v.texts.set(to, v.texts.get(from)!);
		v.texts.delete(from);
		if (seen.has(from)) seen.set(to, seen.get(from)!);
		seen.delete(from);
		notes.delete(from);
		notes.set(to, Object.assign(file, { path: to, name: to, basename: to.slice(0, -3) }));
		inlineInk.handleRename(from, to);
		blockPicturesFollowNote(p, from, to);
		p.pageIds.handleRename(from, to);
		p.persistOwners();
	};
	const trash = async (path: string): Promise<void> => {
		const file = fileAt(path)!;
		v.texts.delete(path);
		seen.delete(path);
		notes.delete(path);
		const heardIt = p.onFileDeleted(file) as Promise<void>;
		inlineInk.handleDelete(path);
		await heardIt;
	};

	const openPane = (path: string, more: Extension = [], ownPane = true) => {
		const file = fileAt(path)!;
		shown.file = file;
		void inlineInk.ensureLoaded(path, true).catch(() => undefined);
		type Reader = { update(u: ViewUpdate): void; destroy(): void };
		let reader: Reader | undefined, saving: ReturnType<typeof setTimeout> | undefined;
		const doc = v.texts.get(path)!.replace(/\r\n/g, "\n");
		const view = {
			state: EditorState.create({ doc, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), codeFolding(), extension, more] }),
			get viewport() {
				return { from: 0, to: view.state.doc.length };
			},
			contentDOM: { clientWidth: 640 },
			defaultLineHeight: 24,
			dom: { isConnected: true },
			requestMeasure: () => {},
			dispatch: (spec: TransactionSpec) => {
				const tr = view.state.update(spec);
				view.state = tr.state;
				reader?.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
			},
		};
		const cm = view as unknown as EditorView;
		reader = (extension as unknown as { create(view: EditorView): Reader }).create(cm);
		readers.add(reader);
		const pane: Pane = {
			path: () => file.path,
			view: { file, editor: { cm }, getMode: () => "source", getViewData: () => view.state.doc.toString() },
			take: (before, after) => {
				if (dead) return;
				let from = 0, tail = 0;
				while (before[from] === after[from] && from < before.length) from++;
				while (tail < Math.min(before.length, after.length) - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
				view.dispatch({ changes: { from, to: before.length - tail, insert: after.slice(from, after.length - tail) } });
			},
		};
		if (ownPane) panes.add(pane);
		const save = (): void => {
			clearTimeout(saving);
			saving = undefined;
			if (dead) return;
			v.texts.set(file.path, view.state.doc.toString());
			index(file.path);
		};
		return {
			blocks: (): { block: string; line: string }[] => {
				const out: { block: string; line: string }[] = [], text = view.state.doc.toString(), id = idOf(v, file.path);
				for (const source of view.state.facet(EditorView.decorations)) {
					(typeof source === "function" ? source(cm) : source).between(0, text.length, (from, _to, d) => {
						const widget = (d as { widget?: unknown }).widget;
						if (widget instanceof BlockInkWidget) out.push({ block: widget.pageId.replace(id, "own"), line: standsAt(text, from) });
					});
				}
				return out;
			},
			type: (line: string, insert: string): void => {
				const text = view.state.doc.toString(), at = line === "end" ? text.length : text.indexOf(`\n${line}`) + 1;
				view.dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
				clearTimeout(saving);
				saving = setTimeout(save, 2000);
			},
			fold: (first: string, last: string): void => {
				const text = view.state.doc.toString();
				view.dispatch({ effects: foldEffect.of({ from: text.indexOf(first) + first.length, to: text.indexOf(last) + last.length }) });
			},
			save,
			close: (): void => {
				if (saving !== undefined) save();
				panes.delete(pane);
				readers.delete(reader!);
				reader!.destroy();
			},
		};
	};
	const draws = async (path: string): Promise<{ block: string; line: string }[]> => {
		const pane = openPane(path);
		await settle();
		const out = pane.blocks();
		pane.close();
		return out;
	};

	const inBlock = (path: string, block: string, change: (strokes: InkStroke[]) => InkStroke[]): void => {
		const base = p.store.latestUnlanded(block) ?? parsePage(v.files.get(page(block))!, block).data;
		changeBlockStrokes(block, change, base, 24, undefined, path);
	};
	const reading = async (path: string): Promise<string[]> => {
		await rendered(r, path);
		await settle();
		return (await rendered(r, path)).map((picture) => (markOf(v.files, picture) ?? "no mark").replace(idOf(v, path), "own"));
	};
	const recover = async (): Promise<string[]> => {
		const turn = s.step;
		s.step = null;
		const result = await findInkOffPage(straight, p.store.inkFolders(), findInkLookups(p)).finally(() => (s.step = turn));
		return result.rows.map((row) => row.path).sort();
	};
	return Object.assign(s, { p, r, v, disk, trace, errors, end, quit, settle, put, rename, trash, openPane, draws, inBlock, reading, recover, file: fileAt, index });
}
export type Session = ReturnType<typeof start>;

export const inkFiles = (v: Vault): string[] => [...v.files.keys()].filter((f) => /^\.handwriting\/[^/]+$/.test(f)).sort();
