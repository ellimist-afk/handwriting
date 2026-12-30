import { createHash } from "node:crypto";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { invertInkOp } from "../inline/InkHistory";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { inlineInk, instances } from "../inline/InkOverlayRegistry";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { BlockInkWidget, blockEmbedExtension, type BlockEmbedHost } from "./BlockEmbedExtension";
import * as Hits from "./BlockHits";
import { noteIdOfBlock } from "./BlockIdentity";
import { applyBlockInkOp, changeBlockStrokes, forgetBlockPage, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { BlockPenContact } from "./BlockPenContact";
import { clearDrafts, draftHeldBy, newBlockPage } from "./BlockMake";
import { registerPlacedBlockPictures } from "./BlockPlaceRead";
import { markPlaced } from "./BlockPlaceSave";
import lifecycleSource from "../PluginLifecycle.ts?raw";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { blockKeeper } from "./BlockKeepWiring";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockPicturesFollowNote, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import onloadSource from "../PluginOnload.ts?raw";
import { parseSaveTmpName, saveTmpFileName } from "../persistence/InkFolder";
import { contentStamp } from "../persistence/PageStore";
import { FIND_INK_RULE_WORDS, findInkOffPage, rowLine, rowReason } from "../recover/FindInk";
import { canRecover, recoverRow } from "../recover/RecoverInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { expectAtTextEdge } from "../../test/recover/blockPlace";
import { recoverRig } from "../../test/recover/recoverHarness";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, B, BLOCK_1, BODY, SHARED, pastEveryTimer, repairDuplicate, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const shown = vi.hoisted(() => ({ file: { path: "Original.md" }, live: true }));
const ui = vi.hoisted(() => {
	class El {
		text = "";
		kids: El[] = [];
		onClick: (() => void) | null = null;
		isConnected = true;
		readonly win = { requestAnimationFrame: (): number => 0 };
		constructor(readonly tag: string, opts?: { text?: string; cls?: string }) {
			this.text = opts?.text ?? "";
			this.cls = opts?.cls ?? "";
		}
		cls: string;
		createEl(tag: string, opts?: { text?: string; cls?: string }): El {
			const el = new El(tag, opts);
			this.kids.push(el);
			return el;
		}
		createDiv(opts?: { text?: string; cls?: string }): El {
			return this.createEl("div", opts);
		}
		setText(text: string): void {
			this.text = text;
		}
		empty(): void {
			this.kids = [];
		}
		addEventListener(type: string, fn: () => void): void {
			if (type === "click") this.onClick = fn;
		}
		focus(): void {}
		all(tag: string): El[] {
			return this.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...k.all(tag)]);
		}
	}
	const opened: Modal[] = [];
	class Modal {
		titleEl = new El("div");
		contentEl = new El("div");
		open_ = false;
		constructor(readonly app: unknown) {}
		open(): void {
			this.open_ = true;
			opened.push(this);
			this.onOpen();
		}
		close(): void {
			if (!this.open_) return;
			this.open_ = false;
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	}
	return { El, Modal, opened };
});

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await original<object>()),
		Modal: ui.Modal,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => shown.live, update: (v) => v }),
	};
});
const { editorInfoField, editorLivePreviewField, MarkdownView, TFile } = await import("obsidian");

interface FakeEl {
	tag: string;
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	attrs: Record<string, string>;
	listeners: Record<string, Array<(e: unknown) => void>>;
	classList: { toggle(name: string, on?: boolean): boolean; contains(name: string): boolean };
	createEl(tag: string, o?: { cls?: string; attr?: Record<string, string> }): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	setAttribute(name: string, value: string): void;
	addEventListener(type: string, fn: (e: unknown) => void): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

function el(tag = "div", className = ""): FakeEl {
	const classes = new Set(className.split(" ").filter(Boolean));
	const e: FakeEl = {
		tag,
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		isConnected: true,
		attrs: {},
		listeners: {},
		classList: {
			toggle(name, on) {
				const want = on ?? !classes.has(name);
				if (want) classes.add(name);
				else classes.delete(name);
				return want;
			},
			contains: (name) => classes.has(name),
		},
		createEl(childTag, o) {
			const c = el(childTag, o?.cls ?? "");
			Object.assign(c.attrs, o?.attr ?? {});
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		setAttribute(name, value) {
			e.attrs[name] = value;
		},
		addEventListener(type, fn) {
			(e.listeners[type] ??= []).push(fn);
		},
		getContext: () => null,
		getBoundingClientRect() {
			if (e.tag !== "button") return { left: 0, top: 0, right: e.clientWidth, bottom: parseFloat(e.style.height ?? "0") || 0 };
			const left = parseFloat(e.style.left ?? "0") || 0;
			return { left, top: 4, right: left + 32, bottom: 36 };
		},
	};
	return e;
}

function penStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

function pinDraws(): void {
	let next = 0;
	vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(((into: Uint32Array) => {
		into[0] = ++next;
		return into;
	}) as never);
}

type Measure = { read: () => unknown; write?: (v: unknown) => void };
type Reader = { update(u: ViewUpdate): void; destroy(): void };
interface Drawn {
	widget: BlockInkWidget;
	wrap: FakeEl;
	firstHeight: string | undefined;
	from: number;
	to: number;
	lock: FakeEl | undefined;
	bin: FakeEl | undefined;
}

const unload: (() => void)[] = [];
let r: Rig;
let p: Rig["plugin"];
let host: BlockEmbedHost;
let extension: ReturnType<typeof blockEmbedExtension>;
let trashed: string[];
const head = `---\nhandwriting-page-id: ${SHARED}\n---\n`;
const PLAIN = `${head}First paragraph.\n\nSecond paragraph.\n\nThird.\n`;

beforeEach(() => {
	setUpRig();
	shown.file.path = A;
	shown.live = true;
	ui.opened.length = 0;
	trashed = [];
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el("div", o?.cls));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	r = rig([A]);
	p = r.plugin;
	const noteAt = (path: string) => (r.texts.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(path.lastIndexOf("/") + 1, -3), extension: "md", parent: null }) : null);
	const svgAt = (path: string) => (path.endsWith(".svg") && r.fake.files.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(0, -4), extension: "svg" }) : null);
	const fileAt = (path: string) => noteAt(path) ?? svgAt(path);
	const folderAt = (path: string) => {
		const prefix = path === "/" ? "" : `${path}/`;
		const names = [...r.fake.files.keys(), ...r.texts.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/") && !k.startsWith("."));
		return names.length ? { path, children: names.map((k) => fileAt(k)!).filter(Boolean) } : null;
	};
	p.app.vault.getFileByPath = fileAt;
	p.app.vault.getAbstractFileByPath = (path: string) => fileAt(path) ?? folderAt(path);
	p.app.vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
	p.register = (run: () => void) => void unload.push(run);
	type Listener = { event: string; run: (file: unknown) => void };
	const listeners = new Set<Listener>();
	p.app.vault.on = (event: string, run: Listener["run"]): Listener => {
		const listener = { event, run };
		listeners.add(listener);
		return listener;
	};
	p.app.vault.offref = (listener: Listener) => void listeners.delete(listener);
	const written = async (event: "create" | "modify", path: string, text: string): Promise<void> => {
		r.fake.externalWrite(path, text);
		for (const listener of [...listeners]) if (listener.event === event) listener.run(fileAt(path));
	};
	p.app.workspace.getLeavesOfType = () => [];
	p.app.metadataCache.resolvedLinks = {};
	p.app.metadataCache.getFirstLinkpathDest = (path: string) => svgAt(path);
	p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
	p.app.vault.create = (path: string, text: string) => written("create", path, text);
	p.app.vault.modify = (f: { path: string }, text: string) => written("modify", f.path, text);
	p.app.vault.adapter.list = async (folder: string) => ({
		files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	p.app.fileManager = {
		trashFile: async (f: { path: string }) => {
			trashed.push(f.path);
			r.fake.files.delete(f.path);
		},
		renameFile: async (f: { path: string }, to: string) => {
			r.fake.files.set(to, r.fake.files.get(f.path)!);
			r.fake.files.delete(f.path);
		},
	};
	p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
	p.app.saveLocalStorage = () => {};
	host = blockEmbedHost(p);
	const asked: AskedBlockSaves = new Map();
	const writer = new BlockSvgWriter(blockSvgHost(p, asked));
	unload.push(() => writer.dispose());
	writeBlockPicturesOnSaves(p.store, writer, asked);
	p.blockPictures = writer;
	setBlockSaves(writer.savesFor);
	extension = blockEmbedExtension(host);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	for (const stop of unload.splice(0)) stop();
	setBlockSaves(null);
	inlineInk.handleDelete("Renamed.md");
	inlineInk.handleDelete("Folder/Original.md");
	tearDownRig();
});

function note(text: string): void {
	r.texts.set(shown.file.path, text);
	p.buildPageIdIndex();
}

async function pane(caret = 0) {
	const measures: Measure[] = [];
	let measureAsks = 0;
	let reader: Reader;
	const doc = r.texts.get(shown.file.path)!;
	const view = {
		state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		get viewport() {
			return { from: 0, to: view.state.doc.length };
		},
		contentDOM: { clientWidth: 640 },
		defaultLineHeight: 24,
		dom: { isConnected: true },
		requestMeasure: (m?: Measure) => {
			if (m?.write) measures.push(m);
			else measureAsks++;
		},
		dispatch(spec: TransactionSpec) {
			const tr = view.state.update(spec);
			view.state = tr.state;
			reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	const cm = view as unknown as EditorView;
	reader = (extension as unknown as { create(view: EditorView): Reader }).create(cm);
	unload.push(() => reader.destroy());
	await pastEveryTimer();
	let live: Drawn[] = [];
	const flush = (): void => {
		for (const m of measures.splice(0)) m.write!(m.read());
	};
	const blocks = (): { from: number; to: number; id: string }[] => {
		const out: { from: number; to: number; id: string }[] = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (from, to, d) => {
				const w = (d as { widget?: unknown }).widget;
				if (w instanceof BlockInkWidget) out.push({ from, to, id: w.pageId });
			});
		}
		return out;
	};
	const draw = (): Drawn[] => {
		for (const d of live) {
			d.widget.destroy(d.wrap as unknown as HTMLElement);
			d.wrap.isConnected = false;
		}
		live = [];
		for (const source of view.state.facet(EditorView.decorations)) {
			const set = typeof source === "function" ? source(cm) : source;
			set.between(0, view.state.doc.length, (from, to, d) => {
				const widget = (d as { widget?: unknown }).widget;
				if (!(widget instanceof BlockInkWidget)) return;
				const wrap = widget.toDOM(cm) as unknown as FakeEl;
				const firstHeight = wrap.style.height;
				wrap.clientWidth = 640;
				const button = (cls: string) => wrap.children.find((c) => c.tag === "button" && c.className.split(" ").includes(cls));
				live.push({ widget, wrap, firstHeight, from, to, lock: button("handwriting-block-lock"), bin: button("handwriting-block-bin") });
			});
		}
		flush();
		return live;
	};
	unload.push(() => {
		for (const d of live) d.widget.destroy(d.wrap as unknown as HTMLElement);
	});
	const noteFiles: { path: string; name: string; basename: string }[] = [];
	const renamedTo = (to: string): void => {
		for (const f of noteFiles) Object.assign(f, { path: to, name: to, basename: to.slice(0, -3) });
	};
	const insert = async (): Promise<void> => {
		const file = Object.assign(new TFile(), { path: shown.file.path, name: shown.file.path, basename: shown.file.path.slice(0, -3), extension: "md" });
		class NoteView extends MarkdownView {
			constructor() {
				super(undefined as never);
				(this as unknown as { editor: unknown }).editor = { cm: view };
				(this as unknown as { file: unknown }).file = file;
			}
			getMode(): "source" {
				return "source";
			}
		}
		noteFiles.push(file);
		const run = insertHandwritingBlock(p, new NoteView());
		await pastEveryTimer();
		await run;
		await pastEveryTimer();
	};
	const write = async (id = "pen-in-block"): Promise<string> => {
		const first = draw()[0];
		if (!first) throw new Error("no block is drawn to write in");
		const hit = Hits.blockAt(cm, 100, 10);
		if (!hit || !hit.pen) throw new Error("the pen route finds no block");
		const layout = hit.layout()!;
		changeBlockStrokes(hit.pageId, (list) => [...list, penStroke(id)], hit.pen.page(), layout.rowPx, undefined, hit.sourcePath);
		await pastEveryTimer();
		await p.store.flushPage(hit.pageId);
		await p.store.flushPage(SHARED);
		await pastEveryTimer();
		return hit.pageId;
	};
	return { view, cm, blocks, draw, flush, insert, renamedTo, write, text: () => view.state.doc.toString(), measureAsks: () => measureAsks };
}

type Pane = Awaited<ReturnType<typeof pane>>;

const disk = (): Record<string, string> => Object.fromEntries([...r.fake.files, ...[...r.texts].map(([k, v]) => [`note:${k}`, v] as [string, string])].sort(([a], [b]) => (a < b ? -1 : 1)));
const inkTrash = (): string[] => [...r.fake.files.keys()].filter((k) => k.startsWith(".handwriting/trash/"));
const savedPlaces = (): { pageId: string; from: number }[] => {
	const raw = JSON.parse(r.fake.files.get(`.handwriting/${SHARED}.json`)!) as { blockPlaces?: { pageId: string; from: number; out?: boolean }[] };
	return (raw.blockPlaces ?? []).filter((e) => !e.out).map((e) => ({ pageId: e.pageId, from: e.from }));
};
const pictureOf = (pageId: string, notePath = A): string => `${notePath.slice(0, -3)}${pageId.slice(pageId.lastIndexOf(".block"))}.svg`;
const lineStart = (text: string, at: number): boolean => at === 0 || text[at - 1] === "\n";

function pressBin(e: Pane): void {
	const d = e.draw()[0]!;
	const rect = d.bin!.getBoundingClientRect();
	Hits.blockLockAt(e.cm, rect.left + 16, rect.top + 16)!.lock!.press();
}

function box() {
	const modal = ui.opened[ui.opened.length - 1]!;
	const buttons = modal.contentEl.all("button");
	return { modal, title: modal.titleEl.text, body: modal.contentEl.all("p").map((x) => x.text), buttons, press: (text: string) => buttons.find((b) => b.text === text)!.onClick!() };
}

async function writeIn(e: Pane, pageId: string, strokeId: string): Promise<void> {
	const drawn = e.draw().find((d) => d.widget.pageId === pageId);
	if (!drawn) throw new Error(`no block ${pageId} is drawn to write in`);
	const page = liveBlockPage(pageId) ?? (drawn.widget as unknown as { page: PageData }).page;
	changeBlockStrokes(pageId, (list) => [...list, penStroke(strokeId)], page, 24, undefined, nameOn(drawn));
	await settleAll(e);
}

const nameOn = (d: Drawn): string | undefined => (d.widget as unknown as { sourcePath?: string }).sourcePath;

type RenameHandler = (file: unknown, from: string) => void;

function ledgerRename(): RenameHandler {
	const vault = p.app.vault, cache = p.app.metadataCache, was = [p.registerEvent, vault.on, cache.on];
	let run: RenameHandler | undefined;
	p.registerEvent = () => {};
	cache.on = () => ({});
	vault.on = (name: string, handler: RenameHandler) => {
		if (name === "rename") run = handler;
		return {};
	};
	try {
		p.onloadPageIdWatch();
	} finally {
		[p.registerEvent, vault.on, cache.on] = was;
	}
	if (!run) throw new Error("the plugin registers no rename handler for its id ledger");
	return run;
}

function rename(to: string, ...panes: Pane[]): void {
	const from = shown.file.path, ledger = ledgerRename();
	r.texts.set(to, r.texts.get(from)!);
	r.texts.delete(from);
	shown.file.path = to;
	for (const e of panes) e.renamedTo(to);
	unload.push(() => inlineInk.handleDelete(to));
	inlineInk.handleRename(from, to);
	blockPicturesFollowNote(p, from, to);
	ledger(Object.assign(new TFile(), { path: to, extension: "md" }), from);
}

async function settleAll(e: Pane): Promise<void> {
	await pastEveryTimer();
	for (const b of e.blocks()) await p.store.flushPage(b.id);
	const held = p.notePageId(shown.file.path);
	if (held) await p.store.flushPage(held);
	await pastEveryTimer();
}

const strokesOnDisk = (pageId: string): string[] | null => {
	const text = r.fake.files.get(`.handwriting/${pageId}.json`);
	return text === undefined ? null : parsePage(text, pageId).data.strokes.map((s) => s.id);
};

const trashStrokes = (path: string): string[] => parsePage(r.fake.files.get(path)!, "in-trash").data.strokes.map((s) => s.id);

const livePages = (): string[] =>
	[...r.fake.files.keys()].filter((k) => /^\.handwriting\/[^/]*\.block[0-9]+\.json$/.test(k)).map((k) => k.slice(".handwriting/".length, -5)).sort();

const placesIn = (noteId: string): { pageId: string; from: number; out?: boolean }[] => {
	const text = r.fake.files.get(`.handwriting/${noteId}.json`);
	return text === undefined ? [] : ((JSON.parse(text) as { blockPlaces?: { pageId: string; from: number; out?: boolean }[] }).blockPlaces ?? []);
};

function section() {
	type Node = { attrs: Record<string, string>; kids: Node[]; tag: string; style: Record<string, string> };
	const make = (tag: string, attrs: Record<string, string> = {}): Node & Record<string, unknown> => {
		const n: Node & Record<string, unknown> = { tag, attrs, kids: [], style: {} };
		n.createEl = (t: string, o?: { attr?: Record<string, string> }) => {
			const c = make(t, o?.attr);
			n.kids.push(c);
			return c;
		};
		n.createDiv = (o?: { cls?: string; attr?: Record<string, string> }) => {
			const c = (n.createEl as (t: string, o?: unknown) => Node)("div", o);
			Object.defineProperty(c, "nextSibling", { get: () => n.kids[n.kids.indexOf(c) + 1] ?? null });
			return Object.assign(c, { classList: { contains: (name: string) => (o?.cls ?? "").split(" ").includes(name) } });
		};
		n.setCssStyles = (s: Record<string, string>) => Object.assign(n.style, s);
		return n;
	};
	const root = make("div");
	const all = (n: Node): Node[] => n.kids.flatMap((k) => [k, ...all(k)]);
	Object.assign(root, {
		isConnected: true,
		parentElement: null,
		classList: { contains: () => false },
		insertBefore(child: Node, before: Node | null) {
			if (child === before) return;
			root.kids.splice(root.kids.indexOf(child), 1);
			root.kids.splice(before === null ? root.kids.length : root.kids.indexOf(before), 0, child);
		},
		querySelector(sel: string) {
			const m = /^\[([^=]+)="(.*)"\]$/.exec(sel);
			return m ? (all(root).find((n) => n.attrs[m[1]!] === m[2]) ?? null) : null;
		},
	});
	Object.defineProperty(root, "firstChild", { get: () => root.kids[0] ?? null });
	return { el: root as unknown as HTMLElement, srcs: () => all(root).filter((n) => n.tag === "img").map((n) => n.attrs.src ?? "") };
}

async function rendered(path: string): Promise<string[]> {
	let post: ((el: HTMLElement, ctx: unknown) => unknown) | undefined;
	const was = (p as { registerMarkdownPostProcessor?: unknown }).registerMarkdownPostProcessor;
	(p as { registerMarkdownPostProcessor: unknown }).registerMarkdownPostProcessor = (fn: typeof post) => (post = fn);
	try {
		registerPlacedBlockPictures(p);
	} finally {
		(p as { registerMarkdownPostProcessor?: unknown }).registerMarkdownPostProcessor = was;
	}
	const text = r.texts.get(path)!;
	const lines = text.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i]!.trim() === "") continue;
		const s = section();
		await post!(s.el, { sourcePath: path, getSectionInfo: () => ({ text, lineStart: i, lineEnd: i }) });
		out.push(...s.srcs());
	}
	return out;
}

async function oneBlock(text = PLAIN, caret = text.indexOf("Second")): Promise<{ e: Pane; id: string; picture: string }> {
	note(text);
	const e = await pane(caret);
	await e.insert();
	const id = await e.write();
	return { e, id, picture: pictureOf(id) };
}

describe("blocks beside each other: a Reading view shows them in the order the editor does", () => {
	const GAP = `${head}First paragraph.\n\n\n\n\nSecond paragraph.\n`;
	const blank = (n: number): number => GAP.indexOf("First paragraph.") + "First paragraph.".length + n;
	async function putIn(e: Pane, ...lines: number[]): Promise<string[]> {
		const ids: string[] = [];
		for (const n of lines) {
			const had = new Set(e.blocks().map((b) => b.id));
			e.view.dispatch({ selection: { anchor: blank(n) } });
			await e.insert();
			const draft = e.blocks().find((b) => !had.has(b.id))!.id;
			await writeIn(e, draft, `pen-${ids.length}`);
			ids.push(e.blocks().find((b) => !had.has(b.id))!.id);
		}
		return ids;
	}
	async function orders(e: Pane) {
		const pictures = async (at: Pane): Promise<string[]> => at.blocks().map((b) => `app://vault/${pictureOf(b.id)}`);
		return { view: await rendered(A), open: await pictures(e), anew: await pictures(await pane(0)) };
	}

	it.each<[string, number[], number[]]>([
		["the upper one put in first", [1, 3], [0, 1]],
		["the lower one put in first", [3, 1], [1, 0]],
		["two on one line", [2, 2], [0, 1]],
		["two on one line, then one over them", [3, 3, 1], [2, 0, 1]],
		["two under the second paragraph, which ends the note, then one between the two", [5, 5, 2], [2, 0, 1]],
	])("%s", async (_name, lines, want) => {
		note(GAP);
		const e = await pane(0), ids = await putIn(e, ...lines);
		expect(new Set(ids).size, "premise: a block for each insert").toBe(lines.length);
		const got = await orders(e), top = want.map((k) => `app://vault/${pictureOf(ids[k]!)}`);
		expect([got.open, got.anew], "the editor's order, open since and opened anew").toEqual([top, top]);
		expect(got.view, "a Reading view's").toEqual(top);
	});

	it("a block moved up past another: the view follows the editor, and the saved list keeps its own order", async () => {
		note(GAP);
		const e = await pane(0), [upper, lower] = await putIn(e, 2, 4);
		p.blockPlaced.move(A, new Map([[lower!, blank(1)]]));
		await settleAll(e);
		expect(savedPlaces().map((s) => s.pageId), "premise: the list is in the order they were put in").toEqual([upper, lower]);
		const got = await orders(e), top = [lower!, upper!].map((id) => `app://vault/${pictureOf(id)}`), was = disk();
		expect(got.anew, "the editor's order").toEqual(top);
		expect(got.view, "a Reading view's").toEqual(top);
		await rendered(A);
		expect(disk(), "drawing it writes nothing").toEqual(was);
	});

	describe("put in one after the other, and written in later", () => {
		async function putInEmpty(e: Pane, ...lines: number[]): Promise<string[]> {
			const ids: string[] = [];
			for (const n of lines) {
				e.view.dispatch({ selection: { anchor: blank(n) } });
				await e.insert();
				ids.push(e.blocks().find((b) => !ids.includes(b.id))!.id);
			}
			return ids;
		}
		async function onOneLine(e: Pane, count: number): Promise<string[]> {
			const ids = await putInEmpty(e, ...Array<number>(count).fill(2));
			expect(order(e), "premise: they stand in the order they were put in").toEqual(ids);
			return ids;
		}
		const order = (e: Pane): string[] => e.blocks().map((b) => b.id);
		async function erase(e: Pane, id: string): Promise<void> {
			changeBlockStrokes(id, () => [], liveBlockPage(id), 24, undefined, A);
			await settleAll(e);
		}
		async function openedAgain(ids: string[]): Promise<Pane> {
			inlineInk.handleDelete(A);
			for (const id of ids) forgetBlockPage(id);
			p.buildPageIdIndex();
			const read = inlineInk.ensureLoaded(A);
			await pastEveryTimer();
			await read;
			return pane(0);
		}
		async function expectOrder(e: Pane, ids: string[]): Promise<void> {
			const top = ids.map((id) => `app://vault/${pictureOf(id)}`);
			expect(await orders(e)).toEqual({ view: top, open: top, anew: top });
			expect(savedPlaces().map((s) => s.pageId), "the note's ink file").toEqual(ids);
		}

		it.each<[string, number[]]>([
			["two, the lower one written in first", [1, 0]],
			["two, the upper one first", [0, 1]],
			["three, the middle one first, then the upper", [1, 0, 2]],
			["three, the middle one first, then the lower", [1, 2, 0]],
			["three, the lowest first, then the upper", [2, 0, 1]],
			["three, from the lowest up", [2, 1, 0]],
		])("on one line, %s: each stays where it stands from its first stroke on, in both panes, and the next stroke at that place is in the same block", async (_name, written) => {
			note(GAP);
			const e = await pane(0), other = await pane(0), ids = await onOneLine(e, written.length);
			for (const [i, k] of written.entries()) {
				await writeIn(e, order(e)[k]!, `first-${k}`);
				expect(order(e), `after the first stroke in number ${k + 1}`).toEqual(ids);
				expect(order(other), "the other pane, which shows the ones written in").toEqual(ids.filter((_id, n) => written.indexOf(n) <= i));
				await writeIn(e, order(e)[k]!, `second-${k}`);
			}
			expect(ids.map(strokesOnDisk)).toEqual(ids.map((_id, k) => [`first-${k}`, `second-${k}`]));
			await expectOrder(e, ids);
		});

		it.each([2, 3])("%i on one line, written in from the lowest up, and the note opened again from its files: each stands where it stood, and the next stroke at that place is in the same block", async (count) => {
			note(GAP);
			const e = await pane(0), ids = await onOneLine(e, count);
			for (const id of [...ids].reverse()) await writeIn(e, id, `first-${ids.indexOf(id)}`);
			const again = await openedAgain(ids);
			expect(order(again)).toEqual(ids);
			for (let k = count - 1; k >= 0; k--) await writeIn(again, order(again)[k]!, `second-${k}`);
			expect(ids.map(strokesOnDisk)).toEqual(ids.map((_id, k) => [`first-${k}`, `second-${k}`]));
			await expectOrder(again, ids);
		});

		it("control: only the lower one written in, and the note opened again from its files: the empty one is gone, and a new one stands under the other", async () => {
			note(GAP);
			const e = await pane(0), lower = (await onOneLine(e, 2))[1]!;
			await writeIn(e, lower, "pen-1");
			const again = await openedAgain([lower]);
			expect(order(again)).toEqual([lower]);
			again.view.dispatch({ selection: { anchor: blank(2) } });
			await again.insert();
			const both = order(again);
			expect(both, "the new one stands under it").toEqual([lower, expect.not.stringMatching(lower)]);
			await writeIn(again, both[1]!, "pen-2");
			await expectOrder(again, both);
		});

		it("control: a note saved with two on one line keeps the order its ink file lists them in, whichever is written in", async () => {
			const file = `.handwriting/${SHARED}.json`, saved = [`${SHARED}.block8`, `${SHARED}.block7`];
			const list = saved.map((pageId) => ({ pageId, from: blank(2) }));
			for (const id of saved) r.fake.externalWrite(`.handwriting/${id}.json`, serializePage(markPlaced({ ...newBlockPage(id, { width: 640, rowPx: 24 }), strokes: [penStroke(`old-${id}`)] })));
			r.fake.externalWrite(file, JSON.stringify({ ...(JSON.parse(r.fake.files.get(file)!) as object), blockPlaces: list }));
			note(GAP);
			const e = await pane(0);
			expect(order(e)).toEqual(saved);
			for (const k of [1, 0]) {
				await writeIn(e, order(e)[k]!, `new-${k}`);
				expect(order(e)).toEqual(saved);
			}
			expect(saved.map(strokesOnDisk)).toEqual(saved.map((id, k) => [`old-${id}`, `new-${k}`]));
			expect(placesIn(SHARED)).toEqual(list);
			await expectOrder(e, saved);
		});

		it("in a note with no page id, the lower one written in first: each stays where it stands", async () => {
			const text = GAP.slice(head.length);
			note(text);
			const e = await pane(text.indexOf("Second") - 2);
			await e.insert();
			await e.insert();
			const inks = (at: Pane): string[][] => at.draw().map((d) => (liveBlockPage(d.widget.pageId) ?? (d.widget as unknown as { page: PageData }).page).strokes.map((s) => s.id));
			expect(inks(e), "premise: two blocks, both empty").toEqual([[], []]);
			await writeIn(e, order(e)[1]!, "in-lower");
			expect(inks(e), "after the first stroke in the lower one").toEqual([[], ["in-lower"]]);
			await writeIn(e, order(e)[0]!, "in-upper");
			expect([inks(e), inks(await pane(0))], "open since, and opened anew").toEqual([[["in-upper"], ["in-lower"]], [["in-upper"], ["in-lower"]]]);
		});

		it("Undo and Redo of the lower one's insert, written in first: it is back under the upper one, and stays there", async () => {
			note(GAP);
			const e = await pane(0), ids = await onOneLine(e, 2), [upper, lower] = ids as [string, string];
			await writeIn(e, lower, "pen-1");
			await erase(e, lower);
			expect(undo(e.view), "premise: there is a step to undo").toBe(true);
			await settleAll(e);
			expect(order(e), "premise: the Undo took the lower one out").toEqual([upper]);
			expect(redo(e.view), "premise: there is a step to redo").toBe(true);
			await settleAll(e);
			expect(order(e), "after the Redo").toEqual(ids);
			await writeIn(e, lower, "pen-2");
			await writeIn(e, upper, "pen-0");
			await expectOrder(e, ids);
		});

		it("both written in, the lower one first: Undo of each insert and Redo of each put them back as they stood", async () => {
			note(GAP);
			const e = await pane(0), ids = await onOneLine(e, 2), [upper, lower] = ids as [string, string];
			for (const id of [lower, upper]) await writeIn(e, id, `first-${id}`);
			for (const id of ids) await erase(e, id);
			for (const left of [[upper], []]) {
				expect(undo(e.view), "premise: there is a step to undo").toBe(true);
				await settleAll(e);
				expect(order(e), "after an Undo").toEqual(left);
			}
			for (const back of [[upper], ids]) {
				expect(redo(e.view), "premise: there is a step to redo").toBe(true);
				await settleAll(e);
				expect(order(e), "after a Redo").toEqual(back);
			}
			for (const id of [lower, upper]) await writeIn(e, id, `second-${id}`);
			await expectOrder(e, ids);
		});

		it("Undo and Redo of the upper one's insert, the lower one put in by another pane: it is back over the lower one", async () => {
			note(GAP);
			const e = await pane(0), other = await pane(0), [upper] = await onOneLine(e, 1);
			await writeIn(e, upper!, "pen-0");
			other.view.dispatch({ selection: { anchor: blank(2) } });
			await other.insert();
			const lower = order(other)[1]!;
			await writeIn(other, lower, "pen-1");
			await erase(e, upper!);
			expect(undo(e.view), "premise: there is a step to undo").toBe(true);
			await settleAll(e);
			expect([order(e), order(other)], "premise: the Undo took the upper one out").toEqual([[lower], [lower]]);
			expect(redo(e.view), "premise: there is a step to redo").toBe(true);
			await settleAll(e);
			expect([order(e), order(other)], "after the Redo").toEqual([[upper, lower], [upper, lower]]);
			await writeIn(e, upper!, "pen-2");
			await expectOrder(e, [upper!, lower]);
		});

		it("the upper one of three goes by its bin, the middle one written in: the other two stay as they stand", async () => {
			note(GAP);
			const e = await pane(0), ids = await onOneLine(e, 3);
			await writeIn(e, ids[1]!, "pen-1");
			pressBin(e);
			await pastEveryTimer();
			box().press("Remove");
			await pastEveryTimer();
			expect(order(e)).toEqual(ids.slice(1));
			await writeIn(e, ids[2]!, "pen-2");
			await expectOrder(e, ids.slice(1));
		});

		it.each([
			["over", 0],
			["under", 1],
		] as const)("a block of another device comes in on the same line, %s the lower one, which was written in: the two stay as they stand", async (_where, at) => {
			note(GAP);
			const e = await pane(0), [upper, lower] = await onOneLine(e, 2), far = `${SHARED}.block7`;
			await writeIn(e, lower!, "pen-1");
			r.fake.externalWrite(`.handwriting/${far}.json`, serializePage(markPlaced({ ...newBlockPage(far, { width: 640, rowPx: 24 }), strokes: [penStroke("from-afar")] })));
			await inlineInk.setBlockPlaces(A, (list) => [...list.slice(0, at), { pageId: far, from: savedPlaces()[0]!.from }, ...list.slice(at)]);
			await settleAll(e);
			const all = order(e);
			expect([...all].sort(), "premise: all three are drawn").toEqual([upper, lower, far].sort());
			expect(all.filter((id) => id !== far)).toEqual([upper, lower]);
			await writeIn(e, upper!, "pen-0");
			expect([order(e), order(await pane(0)), savedPlaces().map((s) => s.pageId)], "after the first stroke in the upper one: open since, opened anew, in the file").toEqual([all, all, all]);
		});

		it("a new place goes in over the one it stands over, and every other entry of the note's ink file stays as it is", async () => {
			const file = `.handwriting/${SHARED}.json`;
			const kept = [{ pageId: `${SHARED}.block7`, from: blank(1), later: "kept" }, "no place", { pageId: `${SHARED}.block8`, from: blank(2), out: true }];
			r.fake.externalWrite(file, JSON.stringify({ ...(JSON.parse(r.fake.files.get(file)!) as object), blockPlaces: kept }));
			note(GAP);
			const e = await pane(0), [upper, lower] = await onOneLine(e, 2);
			await writeIn(e, lower!, "pen-1");
			expect(placesIn(SHARED), "the lower one").toEqual([...kept, { pageId: lower, from: blank(2) }]);
			await writeIn(e, upper!, "pen-0");
			expect(placesIn(SHARED), "the upper one").toEqual([...kept, { pageId: upper, from: blank(2) }, { pageId: lower, from: blank(2) }]);
		});

		it("control: on two lines, the lower one written in first: the file lists them as they were written in, and each stands at its line", async () => {
			note(GAP);
			const e = await pane(0), [upper, lower] = await putInEmpty(e, 1, 3);
			await writeIn(e, lower!, "pen-1");
			await writeIn(e, upper!, "pen-0");
			expect(savedPlaces()).toEqual([{ pageId: lower, from: blank(3) }, { pageId: upper, from: blank(1) }]);
			const top = [upper!, lower!].map((id) => `app://vault/${pictureOf(id)}`);
			expect(await orders(e)).toEqual({ view: top, open: top, anew: top });
		});

		const takenOut = (e: Pane, from: number, to: number): void => e.view.dispatch({ changes: { from, to }, annotations: Transaction.addToHistory.of(false) });
		async function step(e: Pane, run: typeof undo): Promise<void> {
			expect(run(e.view), "premise: there is a step to take").toBe(true);
			await settleAll(e);
		}
		async function redoOnSlowDisk(e: Pane): Promise<{ meanwhile: string[]; after: string[] }> {
			const ink = (inlineInk as unknown as { host: { sidecarChanged?: (id: string) => Promise<boolean> } }).host;
			const answers: ((changed: boolean) => void)[] = [];
			ink.sidecarChanged = () => new Promise((resolve) => answers.push(resolve));
			expect(redo(e.view), "premise: there is a step to redo").toBe(true);
			await vi.advanceTimersByTimeAsync(200);
			const meanwhile = order(e);
			expect(answers.length, "premise: the disk was asked").toBeGreaterThan(0);
			delete ink.sidecarChanged;
			for (const answer of answers) answer(false);
			await settleAll(e);
			return { meanwhile, after: order(e) };
		}
		async function upperUndone(e: Pane, other: Pane): Promise<[string, string]> {
			const upper = (await onOneLine(e, 1))[0]!;
			await writeIn(e, upper, "pen-0");
			other.view.dispatch({ selection: { anchor: blank(2) } });
			await other.insert();
			const lower = order(other)[1]!;
			await writeIn(other, lower, "pen-1");
			await erase(e, upper);
			await step(e, undo);
			expect([order(e), order(other)], "premise: the Undo took the upper one out").toEqual([[lower], [lower]]);
			return [upper, lower];
		}

		it("Undo and Redo of the upper one's insert, an empty one under it that came up from another line: it is back over the empty one, and stays there", async () => {
			note(GAP);
			const e = await pane(0), [lower, upper] = await putInEmpty(e, 3, 1), ids = [upper!, lower!];
			await writeIn(e, upper!, "pen-0");
			takenOut(e, blank(1), blank(3));
			await settleAll(e);
			expect(e.blocks(), "premise: at one place, as they stood").toEqual(ids.map((id) => ({ from: blank(1), to: blank(1), id })));
			await step(e, undo);
			expect(savedPlaces(), "premise: the Undo took the upper one's place out").toEqual([]);
			await step(e, redo);
			expect(order(e), "after the Redo").toEqual(ids);
			await writeIn(e, lower!, "pen-1");
			r.texts.set(A, e.text());
			await expectOrder(e, ids);
		});

		it("Undo and Redo of the upper one's insert, the lower one put in by another pane, on a slow disk: it is over the lower one at once", async () => {
			note(GAP);
			const e = await pane(0), ids = await upperUndone(e, await pane(0));
			expect(await redoOnSlowDisk(e)).toEqual({ meanwhile: ids, after: ids });
		});

		it("the empty one under it written in between the Undo and the Redo, and saved under another name than it was put in with: the upper one is back over it at once", async () => {
			const text = GAP.slice(head.length), line = (n: number): number => blank(n) - head.length;
			note(text);
			const e = await pane(0);
			for (const n of [3, 1]) {
				e.view.dispatch({ selection: { anchor: line(n) } });
				await e.insert();
			}
			await writeIn(e, order(e)[0]!, "pen-0");
			takenOut(e, line(1), line(3));
			await settleAll(e);
			const [upper, empty] = order(e);
			expect(liveBlockPage(upper!)?.strokes.map((s) => s.id), "premise: the one written in stands over the empty one").toEqual(["pen-0"]);
			await erase(e, upper!);
			await step(e, undo);
			expect(order(e), "premise: the Undo took the upper one out").toEqual([empty]);
			await writeIn(e, empty!, "pen-1");
			const lower = order(e)[0]!;
			expect(lower, "premise: its first save gave it another name").not.toBe(empty);
			expect(await redoOnSlowDisk(e)).toEqual({ meanwhile: [upper, lower], after: [upper, lower] });
		});

		it("Undo of the upper one's insert, then the note's ink file comes from another device without its place: Redo lists it over the lower one", async () => {
			note(GAP);
			const e = await pane(0), other = await pane(0), ids = await upperUndone(e, other);
			await inlineInk.setBlockPlaces(A, (list) => list.filter((s) => (s as { pageId: string }).pageId !== ids[0]));
			await settleAll(e);
			expect(placesIn(SHARED).map((s) => s.pageId), "premise: the file names the lower one alone").toEqual([ids[1]]);
			await step(e, redo);
			expect([order(e), order(other)], "after the Redo").toEqual([ids, ids]);
			await writeIn(e, ids[0], "pen-2");
			await expectOrder(e, ids);
		});

		it("the lines between the two go after the Undo of the upper one's insert and before its Redo: it is back over the empty one, and stays there", async () => {
			note(GAP);
			const e = await pane(0), [empty, upper] = await putInEmpty(e, 3, 1), ids = [upper!, empty!];
			await writeIn(e, upper!, "pen-0");
			await erase(e, upper!);
			await step(e, undo);
			expect(e.blocks(), "premise: the empty one is left, on its own line").toEqual([{ from: blank(3), to: blank(3), id: empty }]);
			takenOut(e, blank(1), blank(3));
			await settleAll(e);
			await step(e, redo);
			expect(e.blocks(), "after the Redo, at one place").toEqual(ids.map((id) => ({ from: blank(1), to: blank(1), id })));
			await writeIn(e, empty!, "pen-1");
			r.texts.set(A, e.text());
			await expectOrder(e, ids);
		});

		it("Undo and Redo of the middle one of three on one line, the lowest put in by another pane: it is back under the upper one and over the lowest", async () => {
			note(GAP);
			const e = await pane(0), other = await pane(0), [top, middle] = await onOneLine(e, 2);
			await writeIn(e, top!, "pen-0");
			await writeIn(e, middle!, "pen-1");
			other.view.dispatch({ selection: { anchor: blank(2) } });
			await other.insert();
			const low = order(other)[2]!, ids = [top!, middle!, low];
			await writeIn(other, low, "pen-2");
			await erase(e, middle!);
			await step(e, undo);
			expect(order(e), "premise: the Undo took the middle one out").toEqual([top, low]);
			await step(e, redo);
			expect([order(e), order(other)], "after the Redo").toEqual([ids, ids]);
			await writeIn(e, middle!, "pen-3");
			await expectOrder(e, ids);
		});

		it("control: one on a lower line put in first, then two on one line: Undo and Redo of the last one's insert put it back under the one it stood under", async () => {
			note(GAP);
			const e = await pane(0), [low, top, middle] = await putInEmpty(e, 3, 1, 1), ids = [top, middle, low];
			expect(order(e), "premise: as put in").toEqual(ids);
			await step(e, undo);
			expect(order(e), "premise: the Undo took the last one out").toEqual([top, low]);
			await step(e, redo);
			expect(order(e), "after the Redo").toEqual(ids);
		});

		describe("on lines of their own, and the lines between them go", () => {
			function deleteLines(from: number, to: number, ...panes: Pane[]): void {
				for (const at of panes) at.view.dispatch({ changes: { from: blank(from), to: blank(to) }, userEvent: "delete.selection" });
				r.texts.set(A, panes[0]!.text());
			}
			function savedNote(ids: string[], list: unknown[]): void {
				const file = `.handwriting/${SHARED}.json`;
				for (const id of ids) r.fake.externalWrite(`.handwriting/${id}.json`, serializePage(markPlaced({ ...newBlockPage(id, { width: 640, rowPx: 24 }), strokes: [penStroke(`old-${id}`)] })));
				r.fake.externalWrite(file, JSON.stringify({ ...(JSON.parse(r.fake.files.get(file)!) as object), blockPlaces: list }));
				note(GAP);
			}
			const placesOf = (e: Pane): number[] => e.blocks().map((b) => b.from);

			it.each<[string, number[], number[]]>([
				["two, the lower one put in first and written in first", [3, 1], [1, 0]],
				["two, the upper one put in first, the lower one written in first", [1, 3], [1, 0]],
				["two, the upper one first", [1, 3], [0, 1]],
				["three, from the lowest up", [4, 2, 1], [2, 1, 0]],
				["three, the middle one put in and written in first", [2, 1, 4], [1, 0, 2]],
			])("%s: they stay in the order they stood in, in both panes, in a Reading view, in the file and opened again, and the next stroke at each spot is in the same block", async (_name, lines, written) => {
				note(GAP);
				const e = await pane(0), other = await pane(0);
				await putInEmpty(e, ...lines);
				const ids = order(e);
				for (const k of written) await writeIn(e, ids[k]!, `first-${k}`);
				expect([order(e), order(other)], "premise: each on its line, in both panes").toEqual([ids, ids]);
				deleteLines(1, 4, e, other);
				expect([order(e), order(other)], "at once").toEqual([ids, ids]);
				await settleAll(e);
				expect(placesOf(e), "premise: at one place").toEqual(ids.map(() => blank(1)));
				await expectOrder(e, ids);
				expect(order(other), "the other pane, once the places are saved").toEqual(ids);
				for (let k = ids.length - 1; k >= 0; k--) await writeIn(e, order(e)[k]!, `second-${k}`);
				expect(ids.map(strokesOnDisk)).toEqual(ids.map((_id, k) => [`first-${k}`, `second-${k}`]));
				await expectOrder(await openedAgain(ids), ids);
			});

			it.each([
				["upper", 0],
				["lower", 1],
			] as const)("only the %s one written in, then the other: they stay in the order they stood in", async (_which, first) => {
				note(GAP);
				const e = await pane(0);
				await putInEmpty(e, 3, 1);
				const ids = order(e);
				await writeIn(e, ids[first]!, "pen-a");
				deleteLines(1, 3, e);
				await settleAll(e);
				expect(order(e), "with the other one empty").toEqual(ids);
				await writeIn(e, ids[1 - first]!, "pen-b");
				await expectOrder(e, ids);
			});

			it("Undo of the deletion puts each back on its line, and Redo brings them to one place again, in the order they stood in", async () => {
				note(GAP);
				const e = await pane(0), [low, mid, top] = await putInEmpty(e, 4, 3, 1), ids = [top!, mid!, low!];
				for (const id of [low, mid, top]) await writeIn(e, id!, `first-${id}`);
				deleteLines(1, 4, e);
				await settleAll(e);
				for (const [run, at] of [[undo, [1, 3, 4]], [redo, [1, 1, 1]], [undo, [1, 3, 4]]] as [typeof undo, number[]][]) {
					await step(e, run);
					expect(e.blocks().map((b) => [b.id, b.from])).toEqual(ids.map((id, k) => [id, blank(at[k]!)]));
					r.texts.set(A, e.text());
					await expectOrder(e, ids);
				}
			});

			it("the saved places are read again before the new ones are saved: they stay in the order they stood in", async () => {
				note(GAP);
				const e = await pane(0), [lower, upper] = await putInEmpty(e, 3, 1), ids = [upper!, lower!], far = `${SHARED}.block7`;
				for (const id of [lower, upper]) await writeIn(e, id!, `first-${id}`);
				deleteLines(1, 3, e);
				await inlineInk.setBlockPlaces(A, (list) => [...list, { pageId: far, from: blank(4) }]);
				expect(inlineInk.blockPlaces(A), "premise: the list still has each on its line").toEqual([{ pageId: lower, from: blank(3) }, { pageId: upper, from: blank(1) }, { pageId: far, from: blank(4) }]);
				expect(order(e), "after the read").toEqual(ids);
				await settleAll(e);
				expect([order(e), savedPlaces().map((s) => s.pageId)]).toEqual([ids, [...ids, far]]);
			});

			it("two put in on one line, which moves up, and the lower one's first save is before the new place of the upper one is saved: they stay as they stand", async () => {
				note(GAP);
				const e = await pane(0), ids = await onOneLine(e, 2);
				await writeIn(e, ids[0]!, "pen-0");
				deleteLines(1, 2, e);
				changeBlockStrokes(ids[1]!, (list) => [...list, penStroke("pen-1")], (e.draw()[1]!.widget as unknown as { page: PageData }).page, 24, undefined, A);
				await vi.advanceTimersByTimeAsync(300);
				expect(inlineInk.blockPlaces(A), "premise: the list has the upper one where it was").toEqual([{ pageId: ids[0], from: blank(2) }, { pageId: ids[1], from: blank(1) }]);
				expect(order(e), "after that save").toEqual(ids);
				await settleAll(e);
				await expectOrder(e, ids);
			});

			it("the whole text is replaced in one change by one without those lines: they stay in the order they stood in", async () => {
				note(GAP);
				const e = await pane(0), [lower, upper] = await putInEmpty(e, 3, 1), ids = [upper!, lower!];
				for (const id of [lower, upper]) await writeIn(e, id!, `first-${id}`);
				const text = GAP.slice(0, blank(1)) + GAP.slice(blank(5));
				e.view.dispatch({ changes: { from: 0, to: GAP.length, insert: text }, userEvent: "set" });
				r.texts.set(A, text);
				await settleAll(e);
				expect(placesOf(e), "premise: at one place").toEqual([blank(1), blank(1)]);
				await expectOrder(e, ids);
			});

			it("the list keeps every other entry at its spot as it is: one taken out, one named twice, one that is no place", async () => {
				const [upper, lower, out, twice] = [7, 8, 9, 6].map((n) => `${SHARED}.block${n}`);
				savedNote([upper!, lower!], [
					{ pageId: lower, from: blank(3), later: "kept" },
					"no place",
					{ pageId: out, from: blank(1), out: true },
					{ pageId: twice, from: blank(1) },
					{ pageId: upper, from: blank(1) },
					{ pageId: twice, from: blank(3) },
				]);
				const e = await pane(0);
				expect(order(e), "premise: each on its line").toEqual([upper, lower]);
				deleteLines(1, 3, e);
				await settleAll(e);
				expect(order(e)).toEqual([upper, lower]);
				expect(placesIn(SHARED)).toEqual([
					{ pageId: upper, from: blank(1) },
					"no place",
					{ pageId: out, from: blank(1), out: true },
					{ pageId: twice, from: blank(1) },
					{ pageId: lower, from: blank(1), later: "kept" },
					{ pageId: twice, from: blank(3) },
				]);
			});

			it("two a note was saved with on one line keep the order its ink file lists them in when their line moves and a third comes up to it, and text typed under them writes nothing", async () => {
				const [low, a, b] = [6, 8, 7].map((n) => `${SHARED}.block${n}`), ids = [a!, b!, low!];
				savedNote(ids, [{ pageId: low, from: blank(4) }, { pageId: a, from: blank(2) }, { pageId: b, from: blank(2) }]);
				const e = await pane(0);
				expect(order(e), "premise: as the file has them").toEqual(ids);
				deleteLines(1, 4, e);
				await settleAll(e);
				expect(placesIn(SHARED)).toEqual(ids.map((pageId) => ({ pageId, from: blank(1) })));
				for (const id of ids) await writeIn(e, id, `new-${id}`);
				await expectOrder(e, ids);
				const was = r.fake.files.get(`.handwriting/${SHARED}.json`);
				e.view.dispatch({ changes: { from: e.view.state.doc.length, insert: "more" }, userEvent: "input.type" });
				await settleAll(e);
				expect(r.fake.files.get(`.handwriting/${SHARED}.json`), "the note's ink file").toBe(was);
			});

			it("control: two on one line, and another device's list of them comes in the other way round: the editor shows them as that list has them", async () => {
				const ids = [8, 7].map((n) => `${SHARED}.block${n}`), list = ids.map((pageId) => ({ pageId, from: blank(2) }));
				savedNote(ids, list);
				const e = await pane(0);
				expect(order(e), "premise: as the file has them").toEqual(ids);
				await inlineInk.setBlockPlaces(A, () => [...list].reverse());
				await settleAll(e);
				for (const id of ids) await writeIn(e, id, `new-${id}`);
				await expectOrder(e, [...ids].reverse());
			});

			it("control: two saved at places in one table draw after it in the list's order, and keep it when text is typed over the table", async () => {
				const text = `${head}First paragraph.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n\nSecond paragraph.\n`, ids = [8, 7].map((n) => `${SHARED}.block${n}`);
				savedNote(ids, [{ pageId: ids[0], from: text.indexOf("| 3") }, { pageId: ids[1], from: text.indexOf("| 1") }]);
				note(text);
				const e = await pane(0);
				expect(order(e), "premise: as the list has them").toEqual(ids);
				expect(new Set(placesOf(e)).size, "premise: both after the table").toBe(1);
				e.view.dispatch({ changes: { from: head.length, insert: "The " }, userEvent: "input.type" });
				expect(order(e), "at once").toEqual(ids);
				await settleAll(e);
				expect(order(e), "once saved").toEqual(ids);
			});
		});
	});
});

describe("placement", () => {
	it("rule 1: the insert changes no text, claims no id and writes no file, and one Undo takes the block out alone", async () => {
		note("First paragraph.\n\nSecond paragraph.\n");
		const e = await pane(0);
		e.view.dispatch(e.view.state.update(e.view.state.replaceSelection("Typed "), { userEvent: "input.type" }));
		const typed = e.text();
		const before = disk();
		await e.insert();
		expect(e.text(), "the note's text is the same bytes").toBe(typed);
		expect(disk(), "no page id line, no page, no picture").toEqual(before);
		expect(e.blocks()).toHaveLength(1);
		expect(undo(e.view), "one Undo").toBe(true);
		expect(e.blocks(), "the block is gone").toEqual([]);
		expect(e.text(), "the typed word stays").toBe(typed);
		expect(redo(e.view), "one Redo").toBe(true);
		expect(e.blocks(), "the block is back").toHaveLength(1);
		expect(e.text()).toBe(typed);
		expect(disk()).toEqual(before);
	});

	it("rule 2: a new block is one point at a line start, outside frontmatter and fences; an embed line draws as before", async () => {
		const fenced = `${head}Top\n\n~~~ts\nlet x = 1;\n~~~\n\n![[Original.block1.svg]]\n\nEnd\n`;
		for (const [where, caret] of [["the frontmatter", 6], ["a code fence", fenced.indexOf("let")], ["a paragraph", fenced.indexOf("Top")]] as const) {
			note(fenced);
			const e = await pane(caret);
			const old = e.blocks();
			expect(old, `${where}: the embed line draws its block over its own text`).toEqual([{ from: fenced.indexOf("![["), to: fenced.indexOf("]]") + 2, id: BLOCK_1 }]);
			await e.insert();
			const added = e.blocks().filter((b) => b.id !== BLOCK_1);
			expect(added, `${where}: one new block`).toHaveLength(1);
			const at = added[0]!.from;
			expect(added[0]!.to, `${where}: of no length`).toBe(at);
			expect(lineStart(fenced, at), `${where}: at a line start`).toBe(true);
			expect(at, `${where}: under the frontmatter`).toBeGreaterThanOrEqual(head.length);
			const fence = { from: fenced.indexOf("~~~ts"), to: fenced.lastIndexOf("~~~") + 3 };
			expect(at <= fence.from || at > fence.to, `${where}: not in the fence`).toBe(true);
			expect(e.blocks().filter((b) => b.id === BLOCK_1), `${where}: the embed line still draws over its text`).toEqual(old);
			expect(e.text(), `${where}: the text is the same bytes`).toBe(fenced);
		}
	});

	it("rule 3: the block has its height before the first measure, and tells the editor when its height changes", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		await e.insert();
		const d = e.draw()[0]!;
		expect(d.firstHeight, "three rows of the note's 24 px lines, before any measure").toBe("72px");
		expect(d.wrap.style.height, "and after the first measure").toBe("72px");
		const asked = e.measureAsks();
		vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "30px", fontSize: "16px", getPropertyValue: () => "" }));
		const widgetNow = (): BlockInkWidget => {
			let found: BlockInkWidget | undefined;
			for (const source of e.view.state.facet(EditorView.decorations)) {
				const set = typeof source === "function" ? source(e.cm) : source;
				set.between(0, e.view.state.doc.length, (_f, _t, deco) => {
					const w = (deco as { widget?: unknown }).widget;
					if (w instanceof BlockInkWidget) found = w;
				});
			}
			return found!;
		};
		const before = widgetNow();
		Hits.blockAt(e.cm, 100, 10)!.measure!();
		e.flush();
		expect(d.wrap.style.height, "three rows of 30 px lines").toBe("90px");
		expect(e.measureAsks(), "the editor was asked to read heights again").toBeGreaterThan(asked);
		await Promise.resolve();
		expect(widgetNow().eq(before), "the editor is given a new widget for the new height").toBe(false);
		expect(widgetNow().updateDOM(d.wrap as unknown as HTMLElement, e.cm), "over the same DOM").toBe(true);
		expect(e.text()).toBe(PLAIN);
	});

	it("rule 4: note bytes stay the originals through the insert, a stroke, a reopen and Undo; typing at either edge types there", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		await e.insert();
		expect(e.text()).toBe(PLAIN);
		const id = await e.write();
		expect(e.text(), "after the stroke").toBe(PLAIN);
		expect(r.texts.get(A), "the note's file").toBe(PLAIN);
		const at = e.blocks()[0]!.from;
		expect(e.blocks(), "the gap is one block, once").toEqual([{ from: at, to: at, id }]);
		e.view.dispatch({ changes: { from: at, insert: "X" }, userEvent: "input.type" });
		expect(e.text()).toBe(PLAIN.slice(0, at) + "X" + PLAIN.slice(at));
		expect(e.blocks()[0]!.from, "the block stays over the typed letter, at the line's start").toBe(at);
		e.view.dispatch({ changes: { from: at - 1, insert: "Y" }, userEvent: "input.type" });
		expect(e.blocks()[0]!.from, "the block moves down with its line").toBe(at + 1);
		expect(lineStart(e.text(), e.blocks()[0]!.from)).toBe(true);
		expect(undo(e.view)).toBe(true);
		expect(undo(e.view)).toBe(true);
		expect(e.text(), "Undo of the typing gives the bytes back").toBe(PLAIN);
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		const cold = await pane(0);
		expect(cold.text()).toBe(PLAIN);
		expect(cold.blocks()).toEqual([{ from: at, to: at, id }]);
		expect(onloadSource).toContain("registerPlacedBlockPictures(this);");
	});

	it("rule 5: the place is saved in the note's ink file and counts as shown; a place whose page is missing is kept and nothing is written", async () => {
		const { e, id, picture } = await oneBlock();
		const at = e.blocks()[0]!.from;
		expect(savedPlaces(), "the place is in the note's ink file").toEqual([{ pageId: id, from: at }]);
		expect(await host.keep!.shown(id, picture), "the keeper counts the place").toBe(true);
		await host.keep!.trashIfGone(id, picture);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
		const page = `.handwriting/${id}.json`;
		const bytes = r.fake.files.get(page)!;
		r.fake.files.delete(page);
		const before = disk();
		const cold = await pane(0);
		await pastEveryTimer();
		expect(savedPlaces()).toEqual([{ pageId: id, from: at }]);
		expect(disk(), "nothing written for a place with no page").toEqual(before);
		expect(cold.text()).toBe(PLAIN);
		r.fake.files.set(page, bytes);
	});
});

describe("the bin and its box", () => {
	it("R1: the bin shows beside the lock, on a block with no embed line only, and its press makes no stroke", async () => {
		const { e, id } = await oneBlock();
		const d = e.draw()[0]!;
		expect(d.lock, "the lock").toBeDefined();
		expect(d.bin, "the bin").toBeDefined();
		expect(d.bin!.attrs.type).toBe("button");
		expect(parseFloat(d.bin!.style.left!)).toBe(parseFloat(d.lock!.style.left!) - 36);
		const rect = d.bin!.getBoundingClientRect();
		const strokes = () => parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id).data.strokes.map((s) => s.id);
		const before = strokes();
		const press = Hits.blockLockAt(e.cm, rect.left + 16, rect.top + 16);
		expect(press?.lock, "the pen route finds the bin as a press, not a block to ink").toBeDefined();
		expect(press!.pen, "a press area has no pen surface").toBeUndefined();
		press!.lock!.press();
		await pastEveryTimer();
		expect(ui.opened, "the box opens").toHaveLength(1);
		expect(strokes(), "no stroke").toEqual(before);
		box().press("Cancel");
		await pastEveryTimer();
		note(`${head}${BODY}`);
		const old = await pane(0);
		const drawn = old.draw();
		expect(drawn.map((b) => b.widget.pageId)).toContain(BLOCK_1);
		expect(drawn.filter((b) => b.widget.pageId !== id).every((b) => b.lock !== undefined && b.bin === undefined), "no bin on an embed line's block").toBe(true);
	});

	it("R2: Cancel leaves the note, the note's ink file and both block files byte-equal", async () => {
		const { e, id } = await oneBlock();
		const before = disk();
		pressBin(e);
		await pastEveryTimer();
		expect(ui.opened).toHaveLength(1);
		expect(box().title).toBe("Remove handwriting block?");
		expect(box().body).toEqual(["You can get its ink back in the Ink recovery window."]);
		expect(box().buttons.map((b) => [b.text, b.cls])).toEqual([["Cancel", ""], ["Remove", "mod-warning"]]);
		box().press("Cancel");
		await pastEveryTimer();
		expect(disk(), "no byte changed anywhere").toEqual(before);
		expect(e.blocks().map((b) => b.id)).toEqual([id]);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
	});

	it("R3: Remove takes the place out, sends both files to the trash, leaves the note's bytes, and the page is found again by its id", async () => {
		const { e, id, picture } = await oneBlock();
		const pageBytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		await pastEveryTimer();
		expect(savedPlaces(), "the place is gone from the note's ink file").toEqual([]);
		expect(r.fake.files.has(`.handwriting/${id}.json`), "no live page").toBe(false);
		expect(trashed, "the picture went to the trash").toEqual([picture]);
		const inTrash = inkTrash().filter((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`));
		expect(inTrash, "the page is in the ink trash under its own id").toHaveLength(1);
		expect(r.fake.files.get(inTrash[0]!), "byte-same there").toBe(pageBytes);
		expect(e.text(), "the note's text is the same bytes").toBe(PLAIN);
		expect(r.texts.get(A)).toBe(PLAIN);
		expect(e.blocks(), "the gap closes").toEqual([]);
		while (undo(e.view)) await pastEveryTimer();
		while (redo(e.view)) await pastEveryTimer();
		expect(e.blocks()).toEqual([]);
		expect(r.fake.files.has(`.handwriting/${id}.json`)).toBe(false);
	});

	it("R4: Source mode draws a new block as Live Preview does, and the note's bytes hold there", async () => {
		shown.live = false;
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		expect(e.view.state.field(editorLivePreviewField)).toBe(false);
		await e.insert();
		expect(e.blocks(), "the block is drawn in Source mode").toHaveLength(1);
		const id = await e.write();
		const at = e.blocks()[0]!.from;
		expect(e.blocks()).toEqual([{ from: at, to: at, id }]);
		expect(lineStart(PLAIN, at)).toBe(true);
		expect(e.text()).toBe(PLAIN);
		expect(r.texts.get(A)).toBe(PLAIN);
		const d = e.draw()[0]!;
		expect(d.bin, "with its bin").toBeDefined();
		expect(d.lock, "and its lock").toBeDefined();
		e.view.dispatch({ changes: { from: at, insert: "X" }, userEvent: "input.type" });
		expect(e.blocks()[0]!.from).toBe(at);
		shown.live = true;
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		const live = await pane(0);
		expect(live.blocks().map((b) => b.id)).toEqual([id]);
	});

	it("R5: Source mode shows an embed line as its text, with no ink", async () => {
		shown.live = false;
		note(`${head}${BODY}`);
		const e = await pane(0);
		await pastEveryTimer();
		expect(e.blocks(), "no block is drawn over an embed line in Source mode").toEqual([]);
		expect(e.text()).toBe(`${head}${BODY}`);
		shown.live = true;
		const live = await pane(0);
		expect(live.blocks().map((b) => b.id), "Live Preview draws both, as before").toEqual([BLOCK_1, `${SHARED}.block2`]);
	});
});

describe("old pages, the bin's trash path, two panes, a rename and a folder move", () => {
	it("P1: an embed line taken out sends nothing to any trash, and nothing draws at the note's end", async () => {
		note(`${head}${BODY}`);
		const e = await pane(0);
		const before = disk();
		const text = e.text();
		const line = "![[Original.block1.svg]]\n";
		e.view.dispatch({ changes: { from: text.indexOf(line), to: text.indexOf(line) + line.length }, userEvent: "delete" });
		for (let i = 0; i < 3; i++) await pastEveryTimer();
		expect(inkTrash(), "nothing in the ink trash").toEqual([]);
		expect(trashed, "nothing in the trash").toEqual([]);
		const after = disk();
		delete before[`note:${A}`];
		delete after[`note:${A}`];
		expect(after, "every ink file and picture is byte-same").toEqual(before);
		expect(e.blocks().map((b) => b.id), "only the other embed line's block is drawn: nothing at the note's end").toEqual([`${SHARED}.block2`]);
		const cold = await pane(0);
		expect(cold.blocks().some((b) => b.from === cold.text().length), "nor in an editor opened after").toBe(false);
	});

	it("P2: a new page with its place lost draws once at the note's end and is never trashed", async () => {
		const { e, id, picture } = await oneBlock();
		const pageBytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await (inlineInk as unknown as { setBlockPlaces?: (path: string, change: () => unknown[]) => Promise<boolean> }).setBlockPlaces?.(A, () => []);
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		await pastEveryTimer();
		expect(savedPlaces()).toEqual([]);
		const end = e.text().length;
		expect(e.blocks(), "drawn once, at the end of the note").toEqual([{ from: end, to: end, id }]);
		const cold = await pane(0);
		await pastEveryTimer();
		expect(cold.blocks()).toEqual([{ from: end, to: end, id }]);
		expect(await host.keep!.shown(id, picture)).toBe(true);
		await host.keep!.trashIfGone(id, picture);
		for (let i = 0; i < 3; i++) await pastEveryTimer();
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
		expect(r.fake.files.get(`.handwriting/${id}.json`), "its page is byte-same").toBe(pageBytes);
		expect(e.text()).toBe(PLAIN);
	});

	it("P3: the bin's Remove trashes both files though the keeper's own check says the block is shown", async () => {
		const { e, id, picture } = await oneBlock();
		vi.spyOn(host.keep!, "shown").mockResolvedValue(true);
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		expect(r.fake.files.has(`.handwriting/${id}.json`), "the page left the ink folder").toBe(false);
		expect(inkTrash().filter((k) => k.includes(`${id}-`))).toHaveLength(1);
		expect(trashed).toEqual([picture]);
	});

	it("P4: a place made, moved by a text edit, or removed shows the same way in both panes of the note", async () => {
		note(PLAIN);
		const one = await pane(PLAIN.indexOf("Second"));
		const two = await pane(0);
		await one.insert();
		const id = await one.write();
		const at = one.blocks()[0]!.from;
		expect(two.blocks(), "made: the other pane shows it at the same place").toEqual([{ from: at, to: at, id }]);
		const edit = { changes: { from: head.length, insert: "New line.\n" }, userEvent: "input.type" };
		one.view.dispatch(edit);
		two.view.dispatch(edit);
		expect(one.blocks()).toEqual([{ from: at + 10, to: at + 10, id }]);
		expect(two.blocks()).toEqual(one.blocks());
		expect(one.text()).toBe(two.text());
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		expect(savedPlaces(), "moved: the saved place follows").toEqual([{ pageId: id, from: at + 10 }]);
		pressBin(one);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		expect(one.blocks(), "removed in the pane the bin was pressed in").toEqual([]);
		expect(two.blocks(), "and in the other").toEqual([]);
		expect(two.text()).toBe(one.text());
	});

	for (const [name, to] of [["P5: a note renamed", "Renamed.md"], ["P6: a note moved to a folder", "Folder/Original.md"]] as const) {
		it(`${name} still draws its block at its place, leaves no picture under the old name, and its bin still trashes both files`, async () => {
			const { e, id, picture } = await oneBlock();
			const at = e.blocks()[0]!.from;
			const pageBytes = r.fake.files.get(`.handwriting/${id}.json`)!;
			expect(r.fake.files.has(picture), "the picture is beside the note").toBe(true);
			expect(onloadSource, "the plugin's rename handler tells the blocks").toContain("blockPicturesFollowNote(this, oldPath, file.path);");
			rename(to, e);
			await pastEveryTimer();
			e.view.dispatch({ selection: { anchor: 0 } });
			await pastEveryTimer();
			const moved = pictureOf(id, to);
			expect(r.fake.files.has(picture), "no picture is left under the old name").toBe(false);
			expect(readSvgCopyMarker(r.fake.files.get(moved) ?? "")?.pageId, "the picture is beside the note under its new name").toBe(id);
			expect(e.blocks(), "the block still draws at its place").toEqual([{ from: at, to: at, id }]);
			expect(savedPlaces(), "its place still matches").toEqual([{ pageId: id, from: at }]);
			expect(r.fake.files.get(`.handwriting/${id}.json`), "the block's ink bytes did not change").toBe(pageBytes);
			await e.write("after-rename");
			expect([...r.fake.files.keys()].filter((k) => k.endsWith(".svg") && readSvgCopyMarker(r.fake.files.get(k)!)?.pageId === id)).toEqual([moved]);
			expect(trashed, "the rename and the stroke sent nothing to any trash").toEqual([]);
			expect(inkTrash()).toEqual([]);
			pressBin(e);
			await pastEveryTimer();
			box().press("Remove");
			await pastEveryTimer();
			expect(r.fake.files.has(`.handwriting/${id}.json`), "the page went to the ink trash").toBe(false);
			expect(inkTrash().filter((k) => k.includes(`${id}-`))).toHaveLength(1);
			expect(trashed, "the picture went to the trash from its new name").toEqual([moved]);
			expect(e.blocks()).toEqual([]);
		});
	}

	it("a note renamed where another file already has its picture's new name: that file stays byte-same, the picture takes the next free name byte-same, Reading view and exports draw only the block's own picture, and the bin trashes only it", async () => {
		const { e, id, picture } = await oneBlock();
		const to = "Renamed.md";
		const taken = pictureOf(id, to);
		const free = taken.replace(/\.svg$/, "-2.svg");
		const other = '<svg xmlns="http://www.w3.org/2000/svg"><title>another file</title></svg>';
		r.fake.externalWrite(taken, other);
		const pictureBytes = r.fake.files.get(picture)!;
		const pageBytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		rename(to, e);
		await pastEveryTimer();
		expect(r.fake.files.get(taken), "the file already under the new name is byte-same").toBe(other);
		expect(r.fake.files.has(picture), "no picture is left under the old name").toBe(false);
		expect(r.fake.files.get(free), "the block's picture took the next free name, byte-same").toBe(pictureBytes);
		expect(r.fake.files.get(`.handwriting/${id}.json`), "the block's ink bytes did not change").toBe(pageBytes);
		expect(trashed, "nothing went to the trash").toEqual([]);
		expect(inkTrash(), "nothing went to the ink trash").toEqual([]);
		expect(await rendered(to), "the block's own picture, once").toEqual([`app://vault/${free}`]);
		e.view.dispatch({ selection: { anchor: 0 } });
		await pastEveryTimer();
		await e.write("after-rename");
		expect(r.fake.files.get(taken), "the other file is byte-same after a stroke").toBe(other);
		expect([...r.fake.files.keys()].filter((k) => k.endsWith(".svg") && readSvgCopyMarker(r.fake.files.get(k)!)?.pageId === id), "one picture of the block, under its own name").toEqual([free]);
		expect(await rendered(to), "and still only it after the stroke").toEqual([`app://vault/${free}`]);
		expect(trashed).toEqual([]);
		expect(inkTrash()).toEqual([]);
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		expect(inkTrash().filter((k) => k.includes(`${id}-`)), "the page went to the ink trash").toHaveLength(1);
		expect(trashed, "the block's own picture went to the trash, and nothing else").toEqual([free]);
		expect(r.fake.files.get(taken), "the other file is byte-same after the bin").toBe(other);
		expect(e.blocks()).toEqual([]);
	});

	it("a picture under the block's name whose mark names another block: Reading view and exports draw nothing for the block, and the bin trashes no picture", async () => {
		const { e, id, picture } = await oneBlock();
		const own = r.fake.files.get(picture)!;
		const foreign = own.split(id).join(`${SHARED}.block9`);
		expect(readSvgCopyMarker(foreign)?.pageId, "precondition: the file's mark names another block").toBe(`${SHARED}.block9`);
		r.fake.files.set(picture, foreign);
		expect(await rendered(A), "no picture is drawn for the block").toEqual([]);
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		expect(inkTrash().filter((k) => k.includes(`${id}-`)), "the page went to the ink trash").toHaveLength(1);
		expect(trashed, "no picture went to the trash").toEqual([]);
		expect(r.fake.files.get(picture), "the other block's picture is byte-same").toBe(foreign);
	});
});

describe("control, green before and after", () => {
	function stampPictures(): void {
		for (const [path, svg] of r.blocks) {
			if (!path.endsWith(".svg")) continue;
			const { pageId, stamp } = readSvgCopyMarker(svg)!;
			const stamped = svg.replace(stamp!, contentStamp(r.fake.files.get(`.handwriting/${pageId}.json`)!));
			r.fake.externalWrite(path, stamped);
			r.blocks.set(path, stamped);
		}
	}

	it("control: an embed line's block draws over its line, a stroke in it saves its page as before, and the note's ink file and text stay byte-same", async () => {
		stampPictures();
		note(`${head}${BODY}`);
		const text = `${head}${BODY}`;
		const e = await pane(0);
		const from = text.indexOf("![[Original.block1.svg]]");
		expect(e.blocks()[0], "drawn over the embed's own text").toEqual({ from, to: from + "![[Original.block1.svg]]".length, id: BLOCK_1 });
		expect(e.blocks().map((b) => b.id)).toEqual([BLOCK_1, `${SHARED}.block2`]);
		const opened = disk();
		for (const [path, bytes] of r.blocks) expect(opened[path], `${path} is byte-same after the note opened`).toBe(bytes);
		const notePage = r.fake.files.get(`.handwriting/${SHARED}.json`)!;
		const keysBefore = Object.keys(JSON.parse(r.fake.files.get(`.handwriting/${BLOCK_1}.json`)!) as object).sort();
		const id = await e.write("pen-in-old-block");
		expect(id).toBe(BLOCK_1);
		const saved = JSON.parse(r.fake.files.get(`.handwriting/${BLOCK_1}.json`)!) as { strokes: { id: string }[] };
		expect(saved.strokes.map((s) => s.id), "the stroke joined the block's own").toEqual(["block-one", "pen-in-old-block"]);
		expect(Object.keys(saved).sort(), "the page keeps the same fields: no new mark").toEqual(keysBefore);
		expect(r.fake.files.get(`.handwriting/${SHARED}.json`), "the note's ink file is byte-same").toBe(notePage);
		expect(r.fake.files.get(`.handwriting/${SHARED}.block2.json`), "the other block's page is byte-same").toBe(r.blocks.get(`.handwriting/${SHARED}.block2.json`));
		expect(e.text(), "the note's text is byte-same").toBe(text);
		expect(r.texts.get(A)).toBe(text);
		expect(e.blocks().map((b) => b.id), "both still drawn, each once").toEqual([BLOCK_1, `${SHARED}.block2`]);
	});

	it("control: no page reaches any trash by an insert, a stroke, an undo of them, or an embed line taken out", async () => {
		stampPictures();
		note(`${head}${BODY}`);
		const e = await pane(head.length);
		await e.insert();
		await e.write();
		while (undo(e.view)) await pastEveryTimer();
		const text = e.text();
		const line = "![[Original.block2.svg]]\n";
		if (text.includes(line)) e.view.dispatch({ changes: { from: text.indexOf(line), to: text.indexOf(line) + line.length }, userEvent: "delete" });
		for (let i = 0; i < 3; i++) await pastEveryTimer();
		expect(inkTrash(), "the ink trash is empty").toEqual([]);
		expect(trashed, "the trash is empty").toEqual([]);
		for (const [path, bytes] of r.blocks) expect(r.fake.files.get(path), `${path} is byte-same`).toBe(bytes);
	});
});

describe("an embed line of a block placed in its own note", () => {
	function embedAtEnd(e: Pane, picture: string, userEvent: string | undefined): { from: number; to: number } {
		const line = `![[${picture.slice(picture.lastIndexOf("/") + 1)}]]`;
		const end = e.text().length;
		e.view.dispatch({ changes: { from: end, insert: `\n${line}\n` }, selection: { anchor: 0 }, ...(userEvent === undefined ? {} : { userEvent }) });
		return { from: end + 1, to: end + 1 + line.length };
	}

	async function longAfter(e: Pane): Promise<void> {
		await settleAll(e);
		for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1000);
		await settleAll(e);
	}

	it.each([
		["a drop of its picture", "input.drop"],
		["a paste of its link", "input.paste"],
		["a change from the file", undefined],
	] as const)("%s: the block is drawn once, at its place; the embed line draws no block, and no copy is made", async (_road, userEvent) => {
		const { e, id, picture } = await oneBlock();
		const at = e.blocks()[0]!.from;
		expect(e.blocks(), "precondition: the block is drawn once, at its place").toEqual([{ from: at, to: at, id }]);
		const pages = livePages();
		embedAtEnd(e, picture, userEvent);
		const text = e.text();
		await longAfter(e);
		expect(e.blocks(), "once, at its place: nothing over the embed line").toEqual([{ from: at, to: at, id }]);
		expect(e.text(), "the embed line stays as it came").toBe(text);
		expect(livePages(), "no copy: no new block page").toEqual(pages);
		await writeIn(e, id, "after-the-embed");
		expect(strokesOnDisk(id)).toContain("after-the-embed");
		expect(e.blocks()).toEqual([{ from: at, to: at, id }]);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
	});

	it("an editor opened on the note with the embed line saved draws the block once, at its place", async () => {
		const { e, id, picture } = await oneBlock();
		const at = e.blocks()[0]!.from;
		embedAtEnd(e, picture, "input.drop");
		await longAfter(e);
		r.texts.set(A, e.text());
		const cold = await pane(0);
		await longAfter(cold);
		expect(cold.blocks(), "once, at its place").toEqual([{ from: at, to: at, id }]);
	});

	it("a block whose place is lost is the block back on its embed line, drawn once there and not again at the note's end, and a stroke in it lands in its own page", async () => {
		const { e, id, picture } = await oneBlock();
		await (inlineInk as unknown as { setBlockPlaces?: (path: string, change: () => unknown[]) => Promise<boolean> }).setBlockPlaces?.(A, () => []);
		await longAfter(e);
		expect(savedPlaces(), "precondition: no place saved").toEqual([]);
		const pages = livePages();
		const embed = embedAtEnd(e, picture, "input.drop");
		const text = e.text();
		await longAfter(e);
		expect(e.blocks(), "the embed line draws the block, and nothing else draws it").toEqual([{ ...embed, id }]);
		expect(e.text(), "the embed line stays as it came").toBe(text);
		expect(livePages(), "no copy: no new block page").toEqual(pages);
		await writeIn(e, id, "on-the-embed-line");
		expect(strokesOnDisk(id)).toContain("on-the-embed-line");
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
	});

	it("control: a block whose place is lost and that no embed line draws is drawn once, at the note's end, and is back there when its embed line is taken out", async () => {
		const { e, id, picture } = await oneBlock();
		await (inlineInk as unknown as { setBlockPlaces?: (path: string, change: () => unknown[]) => Promise<boolean> }).setBlockPlaces?.(A, () => []);
		await longAfter(e);
		expect(savedPlaces(), "precondition: no place saved").toEqual([]);
		const end = e.text().length;
		expect(e.blocks(), "drawn once, at the note's end").toEqual([{ from: end, to: end, id }]);
		const cold = await pane(0);
		await longAfter(cold);
		expect(cold.blocks(), "and so in an editor opened after").toEqual([{ from: end, to: end, id }]);
		const embed = embedAtEnd(e, picture, "input.drop");
		await longAfter(e);
		expect(e.blocks().some((b) => b.from === embed.from && b.to === embed.to && b.id === id), "precondition: the embed line draws it").toBe(true);
		e.view.dispatch({ changes: { from: embed.from - 1, to: embed.to + 1 }, userEvent: "delete" });
		await longAfter(e);
		expect(e.text(), "the note as before the drop").toBe(PLAIN);
		expect(e.blocks(), "never hidden: drawn once, at the note's end again").toEqual([{ from: end, to: end, id }]);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
	});

	async function lostBlock(): Promise<{ e: Pane; id: string; picture: string; name: string }> {
		const { e, id, picture } = await oneBlock();
		await (inlineInk as unknown as { setBlockPlaces?: (path: string, change: () => unknown[]) => Promise<boolean> }).setBlockPlaces?.(A, () => []);
		await longAfter(e);
		expect(savedPlaces(), "precondition: no place saved").toEqual([]);
		return { e, id, picture, name: picture.slice(picture.lastIndexOf("/") + 1) };
	}

	function embedLines(name: string, n: number): { text: string; at: { from: number; to: number }[] } {
		const line = `![[${name}]]`;
		const at: { from: number; to: number }[] = [];
		let text = `${PLAIN}\n`;
		for (let i = 0; i < n; i++) {
			if (i > 0) text += "\n\n";
			at.push({ from: text.length, to: text.length + line.length });
			text += line;
		}
		return { text: `${text}\n`, at };
	}

	it.each([2, 3])("a lost place and %i embed lines of its picture saved, in an editor opened cold: drawn live once, on the first line", async (n) => {
		const { id, name } = await lostBlock();
		const pages = livePages();
		const { text, at } = embedLines(name, n);
		r.texts.set(A, text);
		const cold = await pane(0);
		await longAfter(cold);
		expect(cold.blocks(), "once, on the first line; every later line keeps Obsidian's picture").toEqual([{ ...at[0]!, id }]);
		await writeIn(cold, id, "after-the-lines");
		expect(strokesOnDisk(id)).toContain("after-the-lines");
		expect(cold.blocks(), "still once, on the first line").toEqual([{ ...at[0]!, id }]);
		expect(cold.text(), "the lines stay as they are").toBe(text);
		expect(livePages(), "no copy: no new block page").toEqual(pages);
	});

	it("a lost place and two embed lines of its picture come into an open editor by a change from the file: drawn live once, on the first line", async () => {
		const { e, id, name } = await lostBlock();
		const { text, at } = embedLines(name, 2);
		expect(e.text(), "precondition: the note as it was").toBe(PLAIN);
		e.view.dispatch({ changes: { from: PLAIN.length, insert: text.slice(PLAIN.length) }, selection: { anchor: 0 } });
		await longAfter(e);
		expect(e.text()).toBe(text);
		expect(e.blocks(), "once, on the first line").toEqual([{ ...at[0]!, id }]);
	});

	it("the caret on the first of two embed lines of a lost-place block: drawn once, at the note's end, and never live on the second line; on the first line again once the caret leaves", async () => {
		const { id, name } = await lostBlock();
		const { text, at } = embedLines(name, 2);
		r.texts.set(A, text);
		const cold = await pane(0);
		await longAfter(cold);
		expect(cold.blocks(), "once, on the first line").toEqual([{ ...at[0]!, id }]);
		cold.view.dispatch({ selection: { anchor: at[0]!.from + 3 } });
		await longAfter(cold);
		expect(cold.blocks(), "the caret on the first line: at the note's end alone").toEqual([{ from: text.length, to: text.length, id }]);
		cold.view.dispatch({ selection: { anchor: 0 } });
		await longAfter(cold);
		expect(cold.blocks(), "the caret gone: on the first line again").toEqual([{ ...at[0]!, id }]);
	});

	it("control: a lost place and its picture dropped in twice: the second drop is a copy with a page of its own, and each line draws its own block once", async () => {
		const { e, id, picture } = await lostBlock();
		const before = livePages();
		const one = embedAtEnd(e, picture, "input.drop");
		await longAfter(e);
		embedAtEnd(e, picture, "input.drop");
		await longAfter(e);
		const made = livePages().filter((pid) => !before.includes(pid));
		expect(made, "a copy: one new block page").toHaveLength(1);
		const copy = made[0]!;
		const drawn = e.blocks();
		expect(drawn.filter((b) => b.id === id), "the block on the first line").toEqual([{ ...one, id }]);
		expect(drawn.filter((b) => b.id === copy), "the copy on the second line").toHaveLength(1);
		expect(drawn, "nothing else drawn").toHaveLength(2);
	});
});

describe("a save cut off on disk, a change the note refuses, and a binned block's way back", () => {
	async function removeByBin(e: Pane): Promise<void> {
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		await pastEveryTimer();
	}

	it.each(["local", "peer"])("a first stroke beside block 1's save cut off on a %s install: the new block takes 3, and that save keeps its bytes", async (device) => {
		pinDraws();
		const noteId = `cut-${device}`;
		const first = `${noteId}.block1`;
		const live = `.handwriting/${first}.json`;
		const pending = `.handwriting/${saveTmpFileName({ pageId: first, device })}`;
		expect(parseSaveTmpName(pending.slice(pending.lastIndexOf("/") + 1))?.pageId, "precondition: a save's own name").toBe(first);
		const bytes = r.fake.files.get(`.handwriting/${BLOCK_1}.json`)!.replace(BLOCK_1, first);
		expect(parsePage(bytes, first).data.strokes.map((s) => s.id), "precondition: the cut-off save holds ink").toEqual(["block-one"]);
		r.fake.externalWrite(pending, bytes);
		r.fake.externalWrite(`.handwriting/${noteId}.block2.json`, r.fake.files.get(`.handwriting/${SHARED}.block2.json`)!.replace(`${SHARED}.block2`, `${noteId}.block2`));
		for (const n of [1, 2]) r.fake.files.delete(`Original.block${n}.svg`);
		const text = PLAIN.replace(SHARED, noteId);
		note(text);
		const e = await pane(text.indexOf("Second"));
		await e.insert();
		const id = await e.write();
		await p.store.flushPage(noteId);
		await pastEveryTimer();
		expect(id, "1 is the cut-off save's and 2 is live").toBe(`${noteId}.block100001`);
		expect(r.fake.files.get(pending), "the cut-off save is byte-same").toBe(bytes);
		expect(r.fake.files.has(live), "no page was made under number 1").toBe(false);
		expect([...r.fake.files.keys()].filter((k) => k.includes(".conflict-")), "no conflict copy").toEqual([]);
		const made = parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id);
		expect(made.data.strokes.map((s) => s.id), "the stroke is in the new block's own page").toEqual(["pen-in-block"]);
		const places = (JSON.parse(r.fake.files.get(`.handwriting/${noteId}.json`)!) as { blockPlaces?: { pageId: string }[] }).blockPlaces ?? [];
		expect(places.map((x) => x.pageId), "its place is saved in the note's ink file").toEqual([id]);
		expect(e.blocks().map((b) => b.id)).toEqual([id]);
	});

	it("a change the note refuses: Remove sends nothing to any trash, the place stays saved and the block stays drawn; the bin works again after", async () => {
		const { e, id, picture } = await oneBlock();
		const before = disk();
		const places = savedPlaces();
		const drawn = e.blocks();
		expect(places.map((x) => x.pageId)).toEqual([id]);
		pressBin(e);
		await pastEveryTimer();
		const rec = inlineInk.record(A);
		expect(rec.futureLocked, "precondition: the note took changes until now").toBe(false);
		const asked = vi.spyOn(inlineInk, "setBlockPlaces");
		rec.futureLocked = true;
		try {
			box().press("Remove");
			await pastEveryTimer();
			await p.store.flushPage(SHARED);
			await pastEveryTimer();
			expect(await Promise.all(asked.mock.results.map((x) => x.value as Promise<boolean>)), "precondition: the note refused the change").toEqual([false]);
			expect(inkTrash(), "no page in the ink trash").toEqual([]);
			expect(trashed, "no picture in the trash").toEqual([]);
			expect(savedPlaces(), "the saved place stays").toEqual(places);
			expect(disk(), "no byte changed anywhere").toEqual(before);
			expect(e.blocks(), "the block stays drawn at its place").toEqual(drawn);
		} finally {
			rec.futureLocked = false;
			asked.mockRestore();
		}
		await removeByBin(e);
		expect(savedPlaces(), "the bin removes once the note takes the change").toEqual([]);
		expect(trashed).toEqual([picture]);
		expect(e.blocks()).toEqual([]);
	});

	it("a binned block's way back: Recover ink gives its row New note, and the new note holds its strokes at the text's edge", async () => {
		const { e, id } = await oneBlock();
		const pageBytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		await removeByBin(e);
		const src = inkTrash().find((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`))!;
		expect(r.fake.files.get(src), "precondition: the bin's page is in the ink trash, byte-same").toBe(pageBytes);
		const d = new ListingAdapter();
		for (const dir of r.fake.dirs) d.dirs.add(dir);
		for (const [path, text] of r.fake.files) d.externalWrite(path, text);
		d.externalWrite(A, r.texts.get(A)!);
		const back = recoverRig(d, ".handwriting", () => Date.now(), { notes: { [SHARED]: [A] }, ids: ["page-back"] });
		const found = await findInkOffPage(d, [".handwriting"], back.host.lookups);
		const row = found.rows.find((x) => x.path === src)!;
		expect(row, "the list has the binned block's row").toMatchObject({ pageId: id, where: "trash", kind: "trash", readable: true, strokes: 1, notes: [A] });
		expect(row.canPutBack, "no Restore: nothing takes a block back to its old place").toBe(false);
		expect(canRecover(row), "New note is offered").toBe(true);
		expect(rowLine(row), "its line is its count and the note the block is from").toBe('1 stroke · from a handwriting block in the note "Original"');
		const before = new Map(d.files);
		const result = await recoverRow(row, back.host);
		expect(result).toEqual({ recovered: true, path: "Original.recover.md", pageId: "page-back", line: null });
		for (const [path, text] of before) expect(d.files.get(path), `${path} is byte-same`).toBe(text);
		const made = d.files.get(await back.store.resolvePath("page-back"))!;
		expectAtTextEdge(pageBytes, made);
		expect((JSON.parse(pageBytes) as { strokes: unknown[] }).strokes).toHaveLength(1);
		const page = JSON.parse(made) as Record<string, unknown>;
		expect([page.pageId, page.surface, page.blockBox, page.blockPlaced]).toEqual(["page-back", "inline", undefined, undefined]);
		expect(back.opened).toEqual(["Original.recover.md"]);
	});
});

describe("an undo that would hide ink, first strokes held in memory, and the bin on a block still claiming", () => {
	const RETRY_MS = 30_000;
	const NO_ID = "First paragraph.\n\nSecond paragraph.\n\nThird.\n";

	async function undoUntilGone(e: Pane, id: string, at: number): Promise<number> {
		let presses = 0;
		while (presses < 4 && e.blocks().some((b) => b.id === id && b.from === at)) {
			if (!undo(e.view)) break;
			presses++;
			await settleAll(e);
		}
		return presses;
	}

	async function strokeIn(e: Pane, pageId: string, strokeId: string): Promise<void> {
		const drawn = e.draw().find((d) => d.widget.pageId === pageId)!;
		changeBlockStrokes(pageId, (list) => [...list, penStroke(strokeId)], liveBlockPage(pageId) ?? (drawn.widget as unknown as { page: PageData }).page, 24, undefined, nameOn(drawn));
		await vi.advanceTimersByTimeAsync(1000);
	}

	async function atClose(): Promise<boolean> {
		const asked = p.blockDraftsAtClose!();
		await vi.advanceTimersByTimeAsync(5000);
		return asked;
	}

	it("item 1, two panes: an Undo of the insert in pane 1 after pane 2 drew keeps the block drawn once at the note's end in both, and Redo puts it back", async () => {
		note(PLAIN);
		const one = await pane(PLAIN.indexOf("Second"));
		const two = await pane(0);
		await one.insert();
		const id = await one.write("pen-in-one");
		const at = one.blocks()[0]!.from;
		expect(two.blocks(), "precondition: pane 2 shows the block").toEqual([{ from: at, to: at, id }]);
		await two.write("pen-in-two");
		expect(strokesOnDisk(id), "precondition: both panes' strokes are saved").toEqual(["pen-in-one", "pen-in-two"]);
		expect(await undoUntilGone(one, id, at), "pane 1's Undo reaches its insert").toBeGreaterThan(0);
		const end = PLAIN.length;
		expect(strokesOnDisk(id), "pane 2's stroke is still in the page").toContain("pen-in-two");
		expect(one.blocks(), "pane 1: the block draws once, at the note's end").toEqual([{ from: end, to: end, id }]);
		expect(two.blocks(), "pane 2: the same").toEqual([{ from: end, to: end, id }]);
		const cold = await pane(0);
		await pastEveryTimer();
		expect(cold.blocks(), "an editor opened after: the same").toEqual([{ from: end, to: end, id }]);
		expect(await rendered(A), "Reading view and exports draw it too").toEqual([`app://vault/${pictureOf(id)}`]);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
		expect(one.text(), "the note's text is the same bytes").toBe(PLAIN);
		expect(r.texts.get(A)).toBe(PLAIN);
		expect(redo(one.view)).toBe(true);
		await settleAll(one);
		expect(one.blocks()).toEqual([{ from: at, to: at, id }]);
		expect(two.blocks()).toEqual([{ from: at, to: at, id }]);
		expect(placesIn(SHARED), "its place is saved again, shown").toEqual([{ pageId: id, from: at }]);
	});

	it("item 1, an id move: an Undo of the insert of a block whose first save moved under the note's own id keeps its ink drawn at the note's end", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		e.view.dispatch({ selection: { anchor: NO_ID.indexOf("Third") } });
		await e.insert();
		const [first, second] = e.blocks().map((b) => b.id);
		expect(noteIdOfBlock(first!), "precondition: two blocks, each under a note id of its own").not.toBe(noteIdOfBlock(second!));
		await writeIn(e, first!, "in-first");
		const held = p.notePageId(A);
		expect(held, "precondition: the first block's first save gave the note its id").toBe(noteIdOfBlock(first!));
		await writeIn(e, second!, "in-second");
		const moved = e.blocks().map((b) => b.id).find((x) => x !== first)!;
		expect(moved, "precondition: the second block's first save moved").not.toBe(second);
		expect(noteIdOfBlock(moved), "under the note's own id").toBe(held);
		expect(strokesOnDisk(moved), "precondition: its stroke is in its page").toEqual(["in-second"]);
		const at = e.blocks().find((b) => b.id === moved)!.from;
		expect(await undoUntilGone(e, moved, at), "the Undo reaches its insert").toBeGreaterThan(0);
		const end = e.text().length;
		expect(strokesOnDisk(moved), "its ink is still in its page").toEqual(["in-second"]);
		expect(e.blocks().filter((b) => b.id === moved), "it draws once, at the note's end").toEqual([{ from: end, to: end, id: moved }]);
		const cold = await pane(0);
		await pastEveryTimer();
		const coldEnd = cold.text().length;
		expect(cold.blocks().filter((b) => b.id === moved), "an editor opened after: the same").toEqual([{ from: coldEnd, to: coldEnd, id: moved }]);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
	});

	it("item 1, one pane: an Undo of the insert after the block's strokes were undone takes the empty block out, drawn nowhere, and nothing goes to any trash", async () => {
		const { e, id } = await oneBlock();
		const at = e.blocks()[0]!.from;
		changeBlockStrokes(id, () => [], liveBlockPage(id), 24, undefined, A);
		await settleAll(e);
		expect(strokesOnDisk(id), "precondition: the page holds no stroke").toEqual([]);
		expect(await undoUntilGone(e, id, at)).toBeGreaterThan(0);
		expect(e.blocks(), "the empty block leaves").toEqual([]);
		const cold = await pane(0);
		await pastEveryTimer();
		expect(cold.blocks(), "nor drawn in an editor opened after").toEqual([]);
		expect(await rendered(A), "nor in Reading view").toEqual([]);
		expect(placesIn(SHARED), "its place is kept, taken out").toEqual([{ pageId: id, from: at, out: true }]);
		expect(strokesOnDisk(id), "its page stays").toEqual([]);
		expect(inkTrash()).toEqual([]);
		expect(trashed).toEqual([]);
	});

	it.each([
		["shares its page id with another note", PLAIN, () => vi.spyOn(inlineInk, "isDuplicateLocked").mockImplementation((path: string) => path === A)],
		["holds no page id and has a frontmatter Obsidian cannot read", `---\ntitle: [unclosed\n---\n${NO_ID}`, () => vi.spyOn(p.app.metadataCache, "getFileCache").mockImplementation(() => ({}))],
		["holds no page id and declares a newer Handwriting format", `---\nhandwriting-version: 99\n---\n${NO_ID}`, () => ({ mockRestore: () => undefined })],
	] as const)("item 2: a note that %s gets no block: nothing drawn, nothing written", async (_what, text, plant) => {
		note(text);
		const planted = plant();
		try {
			const e = await pane(text.indexOf("Second"));
			const before = disk();
			await e.insert();
			expect(e.blocks(), "no block").toEqual([]);
			expect(disk(), "nothing written").toEqual(before);
			expect(e.text()).toBe(text);
		} finally {
			planted.mockRestore();
		}
	});

	it("item 2: the pen may not write in a new block while its note shares its page id with another note", async () => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		expect(draftHeldBy(id, A), "precondition: the pen may write in it").toBe(true);
		const locked = vi.spyOn(inlineInk, "isDuplicateLocked").mockImplementation((path: string) => path === A);
		try {
			expect(draftHeldBy(id, A), "refused while the note shares its id").toBe(false);
		} finally {
			locked.mockRestore();
		}
		expect(draftHeldBy(id, A), "allowed again after").toBe(true);
	});

	it("item 2: a first save whose page id write fails keeps its strokes in memory and saves them on a timed try once the write goes through", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValue(new Error("the note is held by another program"));
		await strokeIn(e, id, "first-stroke");
		expect(claim, "precondition: the write was tried").toHaveBeenCalledTimes(1);
		expect(strokesOnDisk(id), "precondition: no page is saved").toBeNull();
		claim.mockRestore();
		await vi.advanceTimersByTimeAsync(RETRY_MS + 1000);
		await settleAll(e);
		const saved = e.blocks()[0]!.id;
		expect(strokesOnDisk(saved), "the stroke is saved in the block's page").toEqual(["first-stroke"]);
		expect(placesIn(noteIdOfBlock(saved)!).map((x) => x.pageId), "and its place in the note's ink file").toEqual([saved]);
		expect(p.notePageId(A)).toBe(noteIdOfBlock(saved));
	});

	it("item 2: a first save that keeps failing gets three timed tries, then one at close, and the close says the newest ink may not be saved", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValue(new Error("the note is held by another program"));
		await strokeIn(e, id, "first-stroke");
		expect(claim, "precondition: the write was tried once").toHaveBeenCalledTimes(1);
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(RETRY_MS + 1000);
		expect(claim, "three timed tries after it, and no more").toHaveBeenCalledTimes(4);
		expect(strokesOnDisk(id), "nothing saved").toBeNull();
		clearDrafts();
		expect(typeof p.blockDraftsAtClose, "the close saves ask for the blocks' first strokes").toBe("function");
		const owed = await atClose();
		expect(claim, "one more try at close").toHaveBeenCalledTimes(5);
		expect(owed, "still held only in memory: the close says so").toBe(true);
		expect(lifecycleSource, "an owed first save counts as ink the unload gave up on").toContain(
			"if ((await this.blockDraftsAtClose?.()) === true || (settled === false && inlineInk.parkedInk()) || inlineInk.claimOwed() || hasOwedRead(inlineInk) || copySavePending(inlineInk)) gaveUp = true;"
		);
		claim.mockRestore();
	});

	it("item 2: the unload never drops a new block's strokes held by a failed page id write: the try at close saves them", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValueOnce(new Error("the note is held by another program"));
		await strokeIn(e, id, "first-stroke");
		expect(claim, "precondition: the write was tried once").toHaveBeenCalledTimes(1);
		expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
		clearDrafts();
		expect(typeof p.blockDraftsAtClose, "the close saves ask for the blocks' first strokes").toBe("function");
		const owed = await atClose();
		await pastEveryTimer();
		await p.store.flushPage(id);
		expect(owed, "nothing is owed after the close's try").toBe(false);
		expect(strokesOnDisk(id), "the stroke is saved").toEqual(["first-stroke"]);
		claim.mockRestore();
	});

	it("item 6: the bin on a new block whose first save waits on the note's page id: the block stays till its ink is saved, then its page goes to the ink trash and nothing of the block is drawn or saved after", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		const pagesBefore = livePages();
		const pictures = [...r.fake.files.keys()].filter((k) => k.endsWith(".svg"));
		let release: (() => void) | undefined;
		const realClaim = p.claimNotePageId.bind(p);
		const claim = vi.spyOn(p, "claimNotePageId").mockImplementation(async (...args: unknown[]) => {
			await new Promise<void>((resolve) => (release = resolve));
			return realClaim(...(args as Parameters<typeof realClaim>));
		});
		await strokeIn(e, id, "first-stroke");
		expect(release, "precondition: the first save waits on the page id write").toBeDefined();
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		expect(e.blocks().map((b) => b.id), "the block stays while only memory holds its ink").toEqual([id]);
		release!();
		await settleAll(e);
		expect(e.blocks(), "saved, the block leaves").toEqual([]);
		for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(RETRY_MS + 1000);
		await settleAll(e);
		expect(livePages(), "no live page is left for it, under any id").toEqual(pagesBefore);
		expect(placesIn(p.notePageId(A)!), "no place").toEqual([]);
		const cold = await pane(0);
		await pastEveryTimer();
		expect(cold.blocks(), "nothing drawn at the note's end").toEqual([]);
		expect(inkTrash().map(trashStrokes), "its ink is in the ink trash, once").toEqual([["first-stroke"]]);
		expect([...r.fake.files.keys()].filter((k) => k.endsWith(".svg") && !pictures.includes(k)), "no picture of it is left").toEqual([]);
		claim.mockRestore();
	});

	describe("a new block whose first save fails says its ink is not being saved, as the note's own ink does", () => {
		const NOT_WRITTEN = "Handwriting: could not write the page id into this note, so its ink is not being saved.";
		const BROKEN = "Handwriting: Obsidian cannot read this note's frontmatter, so its ink is not being saved. Fix the frontmatter to save it.";
		const NEWER = "Handwriting: this note declares a newer Handwriting format. Ink drawn on it is not saved.";
		async function newBlock(): Promise<{ e: Pane; id: string; said: string[] }> {
			note(NO_ID);
			const e = await pane(NO_ID.indexOf("Second"));
			await e.insert();
			const said: string[] = [];
			vi.spyOn(inlineInk.host!, "notify").mockImplementation((message: string) => void said.push(message));
			return { e, id: e.blocks()[0]!.id, said };
		}
		const locked = () => vi.spyOn(p, "claimNotePageId").mockRejectedValue(new Error("EBUSY: resource busy or locked"));
		const timedTry = () => vi.advanceTimersByTimeAsync(RETRY_MS + 5000);
		const noteStroke = async (id: string): Promise<void> => {
			inlineInk.commitGesture(A, [penStroke(id)]);
			await vi.advanceTimersByTimeAsync(1000);
		};

		it("a note another program holds locked: said at the first failure, once, through three timed tries and more strokes", async () => {
			const { e, id, said } = await newBlock();
			const claim = locked();
			await strokeIn(e, id, "one");
			expect(said).toEqual([NOT_WRITTEN]);
			for (let i = 0; i < 4; i++) await timedTry();
			await strokeIn(e, id, "two");
			await strokeIn(e, id, "three");
			expect(claim.mock.calls.length, "precondition: every try failed").toBeGreaterThanOrEqual(6);
			expect(said).toEqual([NOT_WRITTEN]);
			await noteStroke("note-ink");
			expect(said, "nor does the note's own ink say it again").toEqual([NOT_WRITTEN]);
		});

		it.each([
			["a frontmatter broken after the insert", `---\ntitle: [unclosed\n---\n${NO_ID}`, BROKEN],
			["a newer format declared after the insert", `---\nhandwriting-version: 99\n---\n${NO_ID}`, NEWER],
		] as const)("%s: said in its own words", async (_what, text, sentence) => {
			const { e, id, said } = await newBlock();
			r.texts.set(A, text);
			if (sentence === BROKEN) vi.spyOn(p.app.metadataCache, "getFileCache").mockImplementation(() => ({ sections: [{ type: "yaml" }] }));
			await strokeIn(e, id, "one");
			expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
			expect(said).toEqual([sentence]);
			await strokeIn(e, id, "two");
			expect(said, "once").toEqual([sentence]);
		});

		it("a page id written but not found as the note's in time: silent at the first failure, said once the first timed try fails too", async () => {
			const { e, id, said } = await newBlock();
			const held = vi.spyOn(p.blockPictures!, "heldBy").mockReturnValue(false);
			await strokeIn(e, id, "one");
			await vi.advanceTimersByTimeAsync(5000);
			expect(strokesOnDisk(id), "precondition: the first save gave up").toBeNull();
			expect(said).toEqual([]);
			await timedTry();
			expect(said).toEqual([NOT_WRITTEN]);
			await timedTry();
			expect(said).toEqual([NOT_WRITTEN]);
			held.mockRestore();
		});

		it("a page id not found as the note's while the user writes on: silent for 30 s from the first failure, then said once, though each stroke puts the timed try off", async () => {
			const { e, id, said } = await newBlock();
			const held = vi.spyOn(p.blockPictures!, "heldBy").mockReturnValue(false);
			const heard: number[] = [];
			for (let i = 0; i < 8; i++) {
				await strokeIn(e, id, `s${i}`);
				await vi.advanceTimersByTimeAsync(19_000);
				heard.push(said.length);
			}
			expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
			expect(heard, "after the strokes at 0, 20, 40 s and on").toEqual([0, 0, 1, 1, 1, 1, 1, 1]);
			expect(said).toEqual([NOT_WRITTEN]);
			held.mockRestore();
		});

		it("a notice that cannot be made does not cost the ink its timed try", async () => {
			const { e, id } = await newBlock();
			vi.spyOn(inlineInk.host!, "notify").mockImplementation(() => {
				throw new Error("no notice can be made");
			});
			let fail: (() => void) | undefined;
			const claim = vi.spyOn(p, "claimNotePageId").mockImplementation(() => new Promise((_done, reject) => (fail = () => reject(new Error("EBUSY")))));
			await strokeIn(e, id, "one");
			const quit = p.blockDraftsAtQuit!().then(() => "ended", (err: unknown) => String(err));
			claim.mockRestore();
			fail!();
			await vi.advanceTimersByTimeAsync(1000);
			expect(await quit, "precondition: the notice threw").toContain("no notice can be made");
			expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
			await timedTry();
			await settleAll(e);
			expect(strokesOnDisk(id), "the timed try saved it").toEqual(["one"]);
		});

		it("the control: a page id found late but before the first timed try, and a save that lands at once, say nothing", async () => {
			const { e, id, said } = await newBlock();
			const held = vi.spyOn(p.blockPictures!, "heldBy").mockReturnValue(false);
			await strokeIn(e, id, "one");
			await vi.advanceTimersByTimeAsync(5000);
			held.mockRestore();
			await timedTry();
			await settleAll(e);
			expect(strokesOnDisk(id), "the timed try saved it").toEqual(["one"]);
			e.view.dispatch({ selection: { anchor: e.text().indexOf("Third") } });
			await e.insert();
			const other = e.blocks().map((b) => b.id).find((x) => x !== id)!;
			await writeIn(e, other, "at-once");
			expect(said).toEqual([]);
		});

		it("the note's own ink said it first: the block does not say it again", async () => {
			const { e, id, said } = await newBlock();
			locked();
			await noteStroke("note-ink");
			expect(said, "precondition: the note's ink said it").toEqual([NOT_WRITTEN]);
			await strokeIn(e, id, "one");
			expect(strokesOnDisk(id), "precondition: the block's save failed too").toBeNull();
			expect(said).toEqual([NOT_WRITTEN]);
		});

		it("a block whose ink is erased again before the save fails, and a note deleted meanwhile, say nothing", async () => {
			const { e, id, said } = await newBlock();
			let fail: (() => void) | undefined;
			vi.spyOn(p, "claimNotePageId").mockImplementation(() => new Promise((_done, reject) => (fail = () => reject(new Error("EBUSY")))));
			await strokeIn(e, id, "one");
			changeBlockStrokes(id, () => [], liveBlockPage(id), 24, undefined, A);
			fail!();
			await vi.advanceTimersByTimeAsync(1000);
			expect(said, "no ink is waiting").toEqual([]);
			await strokeIn(e, id, "two");
			r.texts.delete(A);
			fail!();
			await vi.advanceTimersByTimeAsync(1000);
			expect(said, "the note is gone").toEqual([]);
			r.texts.set(A, NO_ID);
		});

		it.each(["the next stroke", "the close"])("the first save and its three timed tries fail, told once; the note can be written again, and %s saves the whole block", async (then) => {
			const { e, id, said } = await newBlock();
			const claim = locked();
			await strokeIn(e, id, "one");
			await strokeIn(e, id, "two");
			for (let i = 0; i < 5; i++) await timedTry();
			const spent = claim.mock.calls.length;
			await timedTry();
			expect(claim.mock.calls.length, "precondition: no timed try is left").toBe(spent);
			expect(said).toEqual([NOT_WRITTEN]);
			expect(liveBlockPage(id)!.strokes.map((s) => s.id), "the ink stays in memory").toEqual(["one", "two"]);
			claim.mockRestore();
			if (then === "the next stroke") {
				await strokeIn(e, id, "three");
				await settleAll(e);
			} else {
				clearDrafts();
				expect(await atClose(), "nothing is owed after the close").toBe(false);
				await pastEveryTimer();
				await p.store.flushPage(id);
			}
			expect(strokesOnDisk(id)).toEqual(then === "the next stroke" ? ["one", "two", "three"] : ["one", "two"]);
			expect(said).toEqual([NOT_WRITTEN]);
		});
	});

	function quitTasks(): (() => Promise<unknown>)[] {
		const tasks: (() => Promise<unknown>)[] = [];
		(p as unknown as { flushOnQuit(t: { add(task: () => Promise<unknown>): void }): void }).flushOnQuit({ add: (task) => void tasks.push(task) });
		return tasks;
	}

	it("closing the app with a new block's first strokes held by a failed page id write: the quit is held by a task, its try saves the strokes, and an editor opened cold draws them", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValueOnce(new Error("the note is held by another program"));
		await strokeIn(e, id, "first-stroke");
		expect(claim, "precondition: the write was tried once").toHaveBeenCalledTimes(1);
		expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
		const tasks = quitTasks();
		expect(tasks.length, "the strokes only memory holds hold the window: one task").toBe(1);
		const done = Promise.all(tasks.map((run) => run()));
		await vi.advanceTimersByTimeAsync(2500);
		expect(claim, "one more try, at the quit").toHaveBeenCalledTimes(2);
		expect(strokesOnDisk(id), "the stroke is in the block's page on disk before the window goes").toEqual(["first-stroke"]);
		const noteId = noteIdOfBlock(id)!;
		expect(p.notePageId(A), "the note holds the id").toBe(noteId);
		expect(placesIn(noteId).map((x) => x.pageId), "and its place is in the note's ink file on disk").toEqual([id]);
		await vi.advanceTimersByTimeAsync(1000);
		await done;
		const cold = await pane(0);
		await pastEveryTimer();
		expect(cold.blocks().map((b) => b.id), "an editor opened after draws the block").toEqual([id]);
		expect(r.texts.get(A)!.endsWith(NO_ID), "the note's own text is as it was, under its id line").toBe(true);
		expect(inkTrash()).toEqual([]);
		claim.mockRestore();
	});

	it("closing the app while a new block's first save is still writing the note's page id: the quit is held by a task and waits for that try, which saves the strokes", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		let release: (() => void) | undefined;
		const realClaim = p.claimNotePageId.bind(p);
		const claim = vi.spyOn(p, "claimNotePageId").mockImplementation(async (...args: unknown[]) => {
			await new Promise<void>((resolve) => (release = resolve));
			return realClaim(...(args as Parameters<typeof realClaim>));
		});
		await strokeIn(e, id, "first-stroke");
		expect(release, "precondition: the first save waits on the page id write").toBeDefined();
		expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
		const tasks = quitTasks();
		expect(tasks.length, "the strokes only memory holds hold the window: one task").toBe(1);
		const done = Promise.all(tasks.map((run) => run()));
		await vi.advanceTimersByTimeAsync(200);
		release!();
		await vi.advanceTimersByTimeAsync(2300);
		expect(claim, "the try running is the one waited for: no second write").toHaveBeenCalledTimes(1);
		expect(strokesOnDisk(id), "the stroke is in the block's page on disk before the window goes").toEqual(["first-stroke"]);
		expect(placesIn(noteIdOfBlock(id)!).map((x) => x.pageId), "and its place is in the note's ink file on disk").toEqual([id]);
		await vi.advanceTimersByTimeAsync(1000);
		await done;
		claim.mockRestore();
	});

	it("closing the app with no new block's strokes unsaved adds no task for them", async () => {
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const id = e.blocks()[0]!.id;
		expect(quitTasks().length, "an empty new block holds no window").toBe(0);
		await writeIn(e, id, "first-stroke");
		expect(strokesOnDisk(e.blocks()[0]!.id), "precondition: the stroke is saved").toEqual(["first-stroke"]);
		expect(quitTasks().length, "a saved block holds no window").toBe(0);
	});

	it.each(["a timed try", "the try at close", "the try at the app's quit"] as const)(
		"a first save whose page id write failed, then the note renamed: %s writes the id in the note under its new name and saves the strokes there",
		async (which) => {
			note(NO_ID);
			const e = await pane(NO_ID.indexOf("Second"));
			await e.insert();
			const id = e.blocks()[0]!.id;
			const noteId = noteIdOfBlock(id)!;
			const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValueOnce(new Error("the note is held by another program"));
			await strokeIn(e, id, "first-stroke");
			expect(claim, "precondition: the write was tried once").toHaveBeenCalledTimes(1);
			expect(claim.mock.calls[0]![0], "precondition: under the old name").toBe(A);
			expect(strokesOnDisk(id), "precondition: nothing saved").toBeNull();
			const to = "Renamed.md";
			rename(to, e);
			await vi.advanceTimersByTimeAsync(1000);
			expect(claim, "precondition: the rename itself tries nothing").toHaveBeenCalledTimes(1);
			if (which === "a timed try") await vi.advanceTimersByTimeAsync(RETRY_MS + 1000);
			else if (which === "the try at close") {
				clearDrafts();
				expect(await atClose(), "nothing is owed after the close's try").toBe(false);
			} else {
				const done = Promise.all(quitTasks().map((run) => run()));
				await vi.advanceTimersByTimeAsync(3500);
				await done;
			}
			expect(claim, "one more write").toHaveBeenCalledTimes(2);
			expect(claim.mock.calls[1]![0], "asked of the note under its new name").toBe(to);
			await pastEveryTimer();
			await p.store.flushPage(id);
			await p.store.flushPage(noteId);
			await pastEveryTimer();
			expect(claim, "and no write after it").toHaveBeenCalledTimes(2);
			expect(r.texts.has(A), "nothing is made under the old name").toBe(false);
			expect(p.notePageId(to), "the renamed note holds the id").toBe(noteId);
			expect(strokesOnDisk(id), "the stroke is saved in the block's page").toEqual(["first-stroke"]);
			if (which !== "the try at close") expect(placesIn(noteId).map((x) => x.pageId), "and its place in the renamed note's ink file").toEqual([id]);
			const pictures = [...r.fake.files.keys()].filter((k) => k.endsWith(".svg") && readSvgCopyMarker(r.fake.files.get(k)!)?.pageId === id);
			expect(pictures.filter((k) => !k.startsWith("Renamed.block")), "no picture of it under the old name").toEqual([]);
			expect(inkTrash()).toEqual([]);
			claim.mockRestore();
		}
	);

	it("a note that holds a page id and declares a newer Handwriting format gets no block: nothing drawn, nothing written", async () => {
		const text = `---\nhandwriting-version: 99\nhandwriting-page-id: ${SHARED}\n---\n${NO_ID}`;
		note(text);
		const meta = { frontmatter: { "handwriting-version": 99, "handwriting-page-id": SHARED } };
		const file = vi.spyOn(p.app.metadataCache, "getFileCache").mockReturnValue(meta);
		const cache = vi.spyOn(p.app.metadataCache, "getCache").mockReturnValue(meta);
		try {
			p.buildPageIdIndex();
			expect(p.notePageId(A), "precondition: the note holds its page id").toBe(SHARED);
			const e = await pane(text.indexOf("Second"));
			const before = disk();
			await e.insert();
			expect(e.blocks(), "no block").toEqual([]);
			expect(disk(), "nothing written").toEqual(before);
			expect(e.text()).toBe(text);
			expect(vi.mocked(console.error).mock.calls.map((c) => String(c[0])), "the one line says why").toContain("[handwriting] the handwriting block was not made: newer-format");
		} finally {
			file.mockRestore();
			cache.mockRestore();
		}
	});

	function noteWithAbsentBlockOne(id: string, late: boolean, text: string): { absent: string; from: number; release: () => void; reads: () => number } {
		const absent = `${id}.block1`;
		const from = text.indexOf("Third");
		const seed = JSON.parse(r.fake.files.get(`.handwriting/${SHARED}.json`)!) as Record<string, unknown>;
		r.fake.externalWrite(`.handwriting/${id}.json`, JSON.stringify({ ...seed, pageId: id, blockPlaces: [{ pageId: absent, from }] }));
		let release = (): void => undefined;
		const hold = new Promise<void>((resolve) => (release = resolve));
		let reads = 0;
		const read = p.store.load.bind(p.store);
		vi.spyOn(p.store, "load").mockImplementation(async (...args: Parameters<typeof read>) => {
			if (args[0] === id) {
				reads++;
				if (late) await hold;
			}
			return read(...args);
		});
		return { absent, from, release, reads: () => reads };
	}

	it.each([
		["read before the paste", false],
		["still being read when the paste comes", true],
	] as const)("a block pasted into a note whose saved place names block 1, its page not on this device, the note's ink file %s: the copy takes number 2, and number 1 stays free with no page", async (_when, late) => {
		pinDraws();
		const id = late ? "late-keeper" : "early-keeper";
		const text = PLAIN.replace(SHARED, id);
		const { absent, from, release, reads } = noteWithAbsentBlockOne(id, late, text);
		note(text);
		const e = await pane(0);
		const pending = blockKeeper(p).came(A, () => ({ link: "Original.block1.svg", others: [], noteId: id }), e.cm);
		await pastEveryTimer();
		release();
		await pastEveryTimer();
		const made = await pending;
		await settleAll(e);
		expect(reads(), "precondition: the note's ink file was read").toBeGreaterThan(0);
		expect(made.kind, "precondition: the paste made a copy").toBe("copied");
		expect((made as { pageId?: string }).pageId, "the copy is block 2").toBe(`${id}.block100001`);
		expect(strokesOnDisk(absent), "no page is written under number 1").toBeNull();
		expect(livePages().filter((x) => x.startsWith(`${id}.block`)), "the copy's page alone").toEqual([`${id}.block100001`]);
		expect(placesIn(id).filter((x) => x.pageId === absent), "block 1's place is as it was").toEqual([{ pageId: absent, from }]);
		expect(inkTrash()).toEqual([]);
	});

	it.each([
		["read before the first stroke", false],
		["still being read at the first stroke", true],
	] as const)("a new block in a note that then takes a page id whose saved place names block 1, its page not on this device, the ink file %s: the first save takes number 2, and number 1 stays free with no page", async (_when, late) => {
		pinDraws();
		const id = late ? "arrived-late" : "arrived-early";
		const text = PLAIN.replace(SHARED, id);
		note(NO_ID);
		const e = await pane(NO_ID.indexOf("Second"));
		await e.insert();
		const draft = e.blocks()[0]!.id;
		const { absent, from, release, reads } = noteWithAbsentBlockOne(id, late, text);
		r.texts.set(A, text);
		p.checkPageIdentity(A);
		e.view.dispatch({ changes: { from: 0, insert: text.slice(0, text.indexOf("First")) } });
		await pastEveryTimer();
		expect(p.notePageId(A), "precondition: the note holds the id now").toBe(id);
		await strokeIn(e, draft, "moved-pen");
		release();
		await pastEveryTimer();
		await settleAll(e);
		expect(reads(), "precondition: the note's ink file was read").toBeGreaterThan(0);
		expect(livePages().filter((x) => x.startsWith(`${id}.block`)), "the block is saved as block 2, and alone").toEqual([`${id}.block100002`]);
		expect(strokesOnDisk(`${id}.block100002`), "with its stroke").toEqual(["moved-pen"]);
		expect(strokesOnDisk(absent), "no page is written under number 1").toBeNull();
		expect(placesIn(id).filter((x) => x.pageId === absent), "block 1's place is as it was").toEqual([{ pageId: absent, from }]);
		expect(placesIn(id).map((x) => x.pageId).sort(), "and the new block has a place of its own").toEqual([absent, `${id}.block100002`]);
		expect(inkTrash()).toEqual([]);
	});
});

describe("a new block, and the note gets another name before the block's first save", () => {
	const NO_ID = "First paragraph.\n\nSecond paragraph.\n\nThird.\n";
	const TO = "Renamed.md";
	const soon = () => vi.advanceTimersByTimeAsync(0);

	async function open(path = A, text = NO_ID): Promise<Pane> {
		shown.file.path = path;
		note(text);
		return pane(text.indexOf("Second"));
	}

	function stack(e: Pane): Drawn[] {
		const drawn = e.draw();
		drawn.forEach((d, k) => {
			for (const part of [d.wrap, d.lock!, d.bin!]) {
				const rect = part.getBoundingClientRect.bind(part);
				part.getBoundingClientRect = () => ({ ...rect(), top: rect().top + 1000 * k, bottom: rect().bottom + 1000 * k });
			}
		});
		return drawn;
	}

	const tip = (x: number, y: number, timestamp: number): PenSample => ({ x, y, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 });

	function penDownIn(e: Pane, k = 0): BlockPenContact | null {
		stack(e);
		const y = 1000 * k + 10, hit = Hits.blockAt(e.cm, 100, y);
		if (!hit?.pen) return null;
		vi.spyOn(hit.pen, "wet").mockReturnValue(null);
		const contact = BlockPenContact.start(hit, tip(100, y, 0), { clientX: 100, clientY: y, pointerType: "pen" }, 1, false);
		contact?.move([tip(130, y + 4, 8), tip(160, y + 8, 16)]);
		return contact;
	}

	const lineOf = (step: ReturnType<BlockPenContact["lift"]>): string[] => (step?.type === "add" ? step.strokes.map((s) => s.id) : []);

	const lockShown = (d: Drawn): boolean => d.lock!.attrs["aria-pressed"] === "true";

	async function use(e: Pane, k = 0): Promise<string[]> {
		const d = stack(e)[k]!, id = d.widget.pageId;
		const press = (button: FakeEl): void => {
			const at = button.getBoundingClientRect();
			Hits.blockLockAt(e.cm, at.left + 16, at.top + 16)?.lock?.press();
		};
		const boxes = ui.opened.length;
		press(d.bin!);
		await soon();
		const bin = ui.opened.length === boxes + 1;
		if (bin) box().modal.close();
		await soon();
		const drawn = stack(e), at = drawn.findIndex((x) => x.widget.pageId === id), now = drawn[at]!;
		const was = lockShown(now);
		press(now.lock!);
		const padlock = lockShown(now) !== was;
		const step = penDownIn(e, at)?.lift() ?? null;
		expect({ bin, padlock, pen: step?.path }, `block ${k + 1}: its bin, its padlock and the pen in it`).toEqual({ bin: true, padlock: true, pen: id });
		return lineOf(step);
	}

	function savedIn(e: Pane, path: string, lines: string[][], old = A): void {
		const noteId = p.notePageId(path)!, ids = e.blocks().map((b) => b.id);
		expect(r.texts.get(path), "the note holds a page id").toContain(`handwriting-page-id: ${noteId}\n`);
		expect(ids.map(noteIdOfBlock), "its blocks are under that id").toEqual(lines.map(() => noteId));
		expect(ids.map(strokesOnDisk), "each line is in its block's page").toEqual(lines);
		const locks = ids.map((id) => parsePage(r.fake.files.get(`.handwriting/${id}.json`)!, id).data.blockBox?.locked === true);
		expect(stack(e).map(lockShown), "each padlock shows what its block's page holds").toEqual(locks);
		expect(placesIn(noteId).map((x) => x.pageId).sort(), "their places are in the note's ink file").toEqual([...ids].sort());
		const pictures = [...r.fake.files].filter(([k, text]) => k.endsWith(".svg") && ids.includes(readSvgCopyMarker(text)?.pageId ?? "")).map(([k]) => k);
		expect(pictures.sort(), "their pictures have the note's name").toEqual(ids.map((id) => pictureOf(id, path)).sort());
		expect(inlineInk.strokes(path).map((s) => s.id).filter((id) => lines.flat().includes(id)), "no line is the note's own ink too").toEqual([]);
		const left = { file: r.texts.has(old), id: p.notePageId(old), ids: p.pageIds.idsOf(old), ink: inlineInk.strokes(old).length, held: ids.filter((id) => draftHeldBy(id, old)) };
		expect(left, "nothing hangs on the old name").toEqual({ file: false, id: null, ids: [], ink: 0, held: [] });
	}

	it.each([
		["the note named while it is open, in its title or in the file list", A, TO],
		["the note moved to a folder", A, "Folder/Original.md"],
		["the note's folder renamed", "Notes/Original.md", "Trips/Original.md"],
	])("%s: its bin, padlock and pen work at once, and its ink is saved in the note's own files", async (_how, from, to) => {
		const e = await open(from);
		await e.insert();
		rename(to, e);
		await soon();
		const first = await use(e);
		await settleAll(e);
		savedIn(e, to, [first], from);
		const second = await use(e);
		await settleAll(e);
		savedIn(e, to, [[...first, ...second]], from);
	});

	it.each(["before the block goes in", "while the block is going in"])("the note named %s: they work at once, and its ink is saved in the note's own files", async (when) => {
		const e = await open();
		if (when === "before the block goes in") rename(TO, e);
		const going = e.insert();
		if (when === "while the block is going in") rename(TO, e);
		await going;
		const line = await use(e);
		await settleAll(e);
		savedIn(e, TO, [line]);
	});

	it("a note made from a template, with properties and no page id, then named: they work at once, its ink is saved in the note's own files, and its properties stay as they were", async () => {
		const text = `---\ntags: [trip]\n---\n${NO_ID}`;
		const e = await open(A, text);
		await e.insert();
		rename(TO, e);
		await soon();
		const line = await use(e);
		await settleAll(e);
		savedIn(e, TO, [line]);
		expect(r.texts.get(TO)!.replace(/^handwriting-page-id: .*\n/m, "")).toBe(text);
	});

	it("a note made from a template that holds a page id, given an id of its own, then named: they work at once, its ink is saved in its own files, and the template's ink stays byte-same", async () => {
		r.texts.set(A, PLAIN);
		r.texts.set(B, PLAIN);
		const own = await repairDuplicate(r), template = r.fake.files.get(`.handwriting/${SHARED}.json`);
		shown.file.path = B;
		const e = await pane(r.texts.get(B)!.indexOf("Second"));
		await e.insert();
		rename(TO, e);
		await soon();
		const line = await use(e);
		await settleAll(e);
		savedIn(e, TO, [line], B);
		expect(p.notePageId(TO)).toBe(own);
		expect([r.texts.get(A), r.fake.files.get(`.handwriting/${SHARED}.json`)]).toEqual([PLAIN, template]);
	});

	it("two new blocks in the note: each takes its own lines at once, and after its save", async () => {
		const e = await open();
		await e.insert();
		e.view.dispatch({ selection: { anchor: NO_ID.indexOf("Third") } });
		await e.insert();
		rename(TO, e);
		await soon();
		const upper = await use(e, 0), lower = await use(e, 1);
		await settleAll(e);
		savedIn(e, TO, [upper, lower]);
		const lower2 = await use(e, 1), upper2 = await use(e, 0);
		await settleAll(e);
		savedIn(e, TO, [[...upper, ...upper2], [...lower, ...lower2]]);
	});

	it("the note in two panes, a new block put in from each: each pane's works at once, and once saved both work in both", async () => {
		const one = await open(), two = await pane(NO_ID.indexOf("Third"));
		await one.insert();
		await two.insert();
		expect([one.blocks().length, two.blocks().length], "premise: a pane shows its own new block alone").toEqual([1, 1]);
		rename(TO, one, two);
		await soon();
		const upper = await use(one), lower = await use(two);
		await settleAll(one);
		await settleAll(two);
		for (const e of [one, two]) expect(e.blocks().map((b) => strokesOnDisk(b.id)), "each pane shows both blocks, each with its line in its page").toEqual([upper, lower]);
		lower.push(...(await use(two, 1)));
		await settleAll(two);
		for (const e of [one, two]) savedIn(e, TO, [upper, lower]);
		const upper2 = await use(two, 0), lower2 = await use(one, 1);
		await settleAll(one);
		for (const e of [one, two]) savedIn(e, TO, [[...upper, ...upper2], [...lower, ...lower2]]);
	});

	it("a pen down in the block while the note is named: its line is saved in the block, once, and the block works at once after the lift", async () => {
		const e = await open();
		await e.insert();
		const id = e.blocks()[0]!.id, pen = penDownIn(e)!;
		rename(TO, e);
		await soon();
		pen.move([tip(190, 22, 24)]);
		const step = pen.lift(), first = lineOf(step);
		expect([step?.path, first.length], "the lift's step is the block's").toEqual([id, 1]);
		const second = await use(e);
		await settleAll(e);
		savedIn(e, TO, [[...first, ...second]]);
	});

	it("a first line whose save failed, then the note named: the block works at once, and both lines are saved", async () => {
		const e = await open();
		await e.insert();
		const id = e.blocks()[0]!.id;
		const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValueOnce(new Error("the note is held by another program"));
		const first = lineOf(penDownIn(e)!.lift());
		await vi.advanceTimersByTimeAsync(1000);
		expect([claim.mock.calls.length, strokesOnDisk(id)], "premise: one try, and nothing saved").toEqual([1, null]);
		rename(TO, e);
		await soon();
		const second = await use(e);
		await settleAll(e);
		savedIn(e, TO, [[...first, ...second]]);
	});

	it("control: another note with no page id is named beside it: no block is asked to look again", async () => {
		const e = await open();
		await e.insert();
		r.texts.set("Else.md", NO_ID);
		let asked = 0;
		unload.push(p.pageIds.onChange(() => asked++));
		ledgerRename()(Object.assign(new TFile(), { path: "Else.md", extension: "md" }), "Other.md");
		expect(asked).toBe(0);
	});
});

function storedStrokes(text: string): string {
	const key = text.indexOf('"strokes":');
	if (key < 0) throw new Error("the file holds no stroke list");
	const start = text.indexOf("[", key);
	let depth = 0;
	let inString = false;
	for (let i = start; i < text.length; i++) {
		const c = text[i];
		if (inString) {
			if (c === "\\") i++;
			else if (c === '"') inString = false;
			continue;
		}
		if (c === '"') inString = true;
		else if (c === "[" || c === "{") depth++;
		else if (c === "]" || c === "}") {
			depth--;
			if (depth === 0) return text.slice(start, i + 1);
		}
	}
	throw new Error("the file's stroke list does not close");
}

describe("a page under a block's name that is not a block's page, a block's number taken before its first stroke, and the way back by bytes", () => {
	function recoverVault(extra: Record<string, string> = {}): ListingAdapter {
		const d = new ListingAdapter();
		for (const dir of r.fake.dirs) d.dirs.add(dir);
		for (const [path, text] of r.fake.files) d.externalWrite(path, text);
		for (const [path, text] of Object.entries(extra)) d.externalWrite(path, text);
		d.externalWrite(A, r.texts.get(A)!);
		return d;
	}

	it("an inline page in the ink trash whose id has a block's suffix: Recover ink offers it no New note and keeps its old reason, so the button and the press agree; a block's own page there still gets New note", async () => {
		note(PLAIN);
		const inlineId = `${SHARED}.block7`;
		const blockId = `${SHARED}.block8`;
		const inline: PageData = { ...emptyPage(inlineId), strokes: [penStroke("inline-one")] };
		const block: PageData = { ...newBlockPage(blockId, { width: 640, rowPx: 24 }), strokes: [penStroke("block-one")] };
		expect([inline.surface, inline.blockBox, block.surface, block.blockBox !== undefined], "precondition: one inline page, one block page").toEqual([undefined, undefined, "block", true]);
		const inlinePath = `.handwriting/trash/${inlineId}-5000.json`;
		const blockPath = `.handwriting/trash/${blockId}-5000.json`;
		const d = recoverVault({ [inlinePath]: serializePage(inline), [blockPath]: serializePage(block) });
		const back = recoverRig(d, ".handwriting", () => Date.now(), { notes: { [SHARED]: [A] }, ids: ["page-back"] });
		const found = await findInkOffPage(d, [".handwriting"], back.host.lookups);
		const row = found.rows.find((x) => x.path === inlinePath)!;
		expect(row, "the list has the inline page's row").toMatchObject({ pageId: inlineId, where: "trash", kind: "trash", readable: true, strokes: 1, notes: [A] });
		expect(row.canPutBack, "no Restore, as before").toBe(false);
		expect(canRecover(row), "no New note: it is not a block's page").toBe(false);
		expect(rowReason(row), "its reason as before").toBe(FIND_INK_RULE_WORDS.fromBlock);
		const before = new Map(d.files);
		expect(await recoverRow(row, back.host), "the press, were it made, refuses with the same words").toEqual({ recovered: false, reason: FIND_INK_RULE_WORDS.fromBlock });
		for (const [path, text] of before) expect(d.files.get(path), `${path} is byte-same`).toBe(text);
		expect(back.opened, "no note opened").toEqual([]);
		const blockRow = found.rows.find((x) => x.path === blockPath)!;
		expect(canRecover(blockRow), "a block's page keeps New note").toBe(true);
		expect(rowReason(blockRow)).toBe(FIND_INK_RULE_WORDS.fromBlock);
	});

	it.each(["a live page", "a save cut off on disk", "a saved place"] as const)(
		"%s under a new block's number arrives before its first stroke: the first save moves the block to a free number, and what arrived keeps its bytes",
		async (what) => {
			note(PLAIN);
			const e = await pane(PLAIN.indexOf("Second"));
			await e.insert();
			const { id: draft, from: at } = e.blocks()[0]!;
			expect(noteIdOfBlock(draft), "precondition: the new block is numbered under the note's own id").toBe(SHARED);
			expect(livePages(), "precondition: no page under its number").not.toContain(draft);
			const bytes = r.fake.files.get(`.handwriting/${BLOCK_1}.json`)!.split(BLOCK_1).join(draft);
			expect(parsePage(bytes, draft).data.strokes.map((s) => s.id), "precondition: it holds ink").toEqual(["block-one"]);
			const arrived = what === "a live page" ? `.handwriting/${draft}.json` : what === "a save cut off on disk" ? `.handwriting/${saveTmpFileName({ pageId: draft, device: "peer" })}` : null;
			const elsewhere = PLAIN.length;
			if (arrived !== null) r.fake.externalWrite(arrived, bytes);
			else expect(await inlineInk.setBlockPlaces(A, (list) => [...list, { pageId: draft, from: elsewhere }]), "precondition: the place is saved").toBe(true);
			await settleAll(e);
			await writeIn(e, draft, "pen-in-block");
			const moved = e.blocks().find((b) => b.from === at)?.id;
			expect(moved, "the block at the insert's place moved off the taken number").not.toBe(draft);
			expect(noteIdOfBlock(moved!), "under the note's own id").toBe(SHARED);
			expect(strokesOnDisk(moved!), "the stroke is in its own page").toEqual(["pen-in-block"]);
			expect(placesIn(SHARED).filter((x) => x.pageId === moved), "its place is saved").toEqual([{ pageId: moved, from: at }]);
			expect(r.fake.files.has(pictureOf(moved!)), "its picture is written under its own number").toBe(true);
			expect(r.fake.files.has(pictureOf(draft)), "no picture under the taken number").toBe(false);
			expect([...r.fake.files.keys()].filter((k) => k.includes(".conflict-")), "no conflict copy").toEqual([]);
			if (arrived !== null) {
				expect(r.fake.files.get(arrived), "what arrived is byte-same").toBe(bytes);
				expect(livePages().includes(draft), "no page made under the taken number").toBe(what === "a live page");
			} else {
				expect(placesIn(SHARED).filter((x) => x.pageId === draft), "the arrived place stays as it came").toEqual([{ pageId: draft, from: elsewhere }]);
				expect(livePages(), "nothing is written for the arrived place").not.toContain(draft);
			}
		}
	);

	const sha256 = (text: string | undefined): string | null => (text === undefined ? null : createHash("sha256").update(new TextEncoder().encode(text)).digest("hex"));
	const penSample = (x: number, y: number, timestamp: number): PenSample => ({ x, y, pressure: 0.5, timestamp, tiltX: 0, tiltY: 0 });

	function penDown(e: Pane, x: number): BlockPenContact {
		const hit = Hits.blockAt(e.cm, 100, 10);
		if (!hit || !hit.pen) throw new Error("the pen route finds no block");
		vi.spyOn(hit.pen, "wet").mockReturnValue(null);
		const contact = BlockPenContact.start(hit, penSample(x, 8, 0), { clientX: x, clientY: 8, pointerType: "pen" }, 1, false);
		if (!contact) throw new Error("the block takes no pen contact");
		contact.move([penSample(x + 30, 12, 8), penSample(x + 60, 16, 16)]);
		return contact;
	}

	type Arrival = "a live page" | "a save cut off on disk" | "a saved place";

	async function blockUnderArrivedNumber(what: Arrival) {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		await e.insert();
		const { id: draft, from: at } = e.blocks()[0]!;
		expect(noteIdOfBlock(draft), "precondition: the new block is numbered under the note's own id").toBe(SHARED);
		const bytes = r.fake.files.get(`.handwriting/${BLOCK_1}.json`)!.split(BLOCK_1).join(draft);
		expect(parsePage(bytes, draft).data.strokes.map((s) => s.id), "precondition: what arrives holds ink").toEqual(["block-one"]);
		const arrived = what === "a live page" ? `.handwriting/${draft}.json` : what === "a save cut off on disk" ? `.handwriting/${saveTmpFileName({ pageId: draft, device: "peer" })}` : null;
		const elsewhere = PLAIN.length;
		if (arrived !== null) r.fake.externalWrite(arrived, bytes);
		else expect(await inlineInk.setBlockPlaces(A, (list) => [...list, { pageId: draft, from: elsewhere }]), "precondition: the place is saved").toBe(true);
		await settleAll(e);
		const names = (text: string): boolean => text.split(draft).slice(1).some((rest) => !/^[0-9]/.test(rest));
		const named = (): string[] => [...r.fake.files.keys()].filter(names).sort();
		const placeOf = (): string => JSON.stringify(placesIn(SHARED).filter((x) => x.pageId === draft));
		const before = { sha: sha256(arrived === null ? placeOf() : r.fake.files.get(arrived)), named: named(), place: placeOf() };
		expect(before.sha, "precondition: what arrived is there to hash").toBe(sha256(arrived === null ? JSON.stringify([{ pageId: draft, from: elsewhere }]) : bytes));
		expect(before.named, "precondition: only what arrived names the number").toEqual(arrived === null ? [] : [arrived]);
		const land = async (): Promise<void> => {
			await settleAll(e);
			await p.store.flushPage(draft);
			await pastEveryTimer();
		};
		const untouched = (when: string): void => {
			expect(r.fake.log.filter(names), `${when}: nothing is written, renamed or removed under the old number`).toEqual([]);
			expect(named(), `${when}: no file is made under the old number`).toEqual(before.named);
			expect(sha256(arrived === null ? placeOf() : r.fake.files.get(arrived)), `${when}: what arrived is byte-same, by sha256`).toBe(before.sha);
			expect(placeOf(), `${when}: the old number's place is as it came`).toBe(before.place);
			expect(r.fake.files.has(pictureOf(draft)), `${when}: no picture under the old number`).toBe(false);
			expect(p.store.hasQueuedWrite(draft), `${when}: no save is waiting under the old number`).toBe(false);
		};
		return { e, draft, at, land, untouched };
	}

	it.each(["a live page", "a save cut off on disk", "a saved place"] as const)(
		"%s under a new block's number arrives before its first stroke, the first save moves the block, then Undo and Redo of that stroke: nothing is written under the old number, and the block keeps the stroke under its new one",
		async (what) => {
			const { e, draft, at, land, untouched } = await blockUnderArrivedNumber(what);
			e.draw();
			const step = penDown(e, 60).lift();
			expect(step, "precondition: the lift gives a step").not.toBeNull();
			expect([step!.type, step!.path], "precondition: the step is recorded under the number the block had then").toEqual(["add", draft]);
			const first = (step as { strokes: InkStroke[] }).strokes.map((s) => s.id);
			expect(first.length, "precondition: the step holds the stroke").toBe(1);
			await land();
			const moved = e.blocks().find((b) => b.from === at)?.id;
			expect(moved, "precondition: the first save moved the block off the taken number").not.toBe(draft);
			expect(noteIdOfBlock(moved!), "precondition: under the note's own id").toBe(SHARED);
			expect(strokesOnDisk(moved!), "precondition: the stroke is in the block's own page").toEqual(first);
			untouched("after the move");
			const movedBytes = r.fake.files.get(`.handwriting/${moved}.json`)!;
			const undone = applyBlockInkOp(invertInkOp(step!));
			await land();
			untouched("after Undo");
			expect(strokesOnDisk(moved!), "after Undo: the new number still holds the stroke").toEqual(first);
			expect(r.fake.files.get(`.handwriting/${moved}.json`), "after Undo: the block's page is byte-same").toBe(movedBytes);
			expect(undone, "Undo: the step is the old number's, and the key stops there").toBe(true);
			const redone = applyBlockInkOp(step!);
			await land();
			untouched("after Redo");
			expect(strokesOnDisk(moved!), "after Redo: the new number still holds the stroke, once").toEqual(first);
			expect(r.fake.files.get(`.handwriting/${moved}.json`), "after Redo: the block's page is byte-same").toBe(movedBytes);
			expect(redone, "Redo: the key stops there too").toBe(true);
			expect(liveBlockPage(draft), "the session keeps no page under the old number").toBeUndefined();
			expect([...r.fake.files.keys()].filter((k) => k.includes(".conflict-")), "no conflict copy").toEqual([]);
			expect(inkTrash()).toEqual([]);
		}
	);

	it.each(["a live page", "a save cut off on disk", "a saved place"] as const)(
		"%s under a new block's number arrives before its first stroke, and a second stroke's pen goes down before the first save moves the block and lifts after: nothing is written under the old number, and the note keeps that stroke once",
		async (what) => {
			const { e, draft, at, land, untouched } = await blockUnderArrivedNumber(what);
			await inlineInk.ensureLoaded(A);
			const overlay = {
				view: e.cm,
				filePath: () => shown.file.path,
				camera: { screenToWorld: (x: number, y: number) => ({ x, y }), snapshot: { x: 0, y: 0, zoom: 1 } },
				indexDirty: false,
				anchorNewInk() {},
				updateHandwritingPageClass() {},
				scheduleRepaint() {},
				repaintPath() {},
			} as unknown as InkOverlayPlugin;
			instances.add(overlay);
			try {
				e.draw();
				const step = penDown(e, 60).lift();
				expect(step, "precondition: the first stroke's lift gives a step").not.toBeNull();
				const first = (step as { strokes: InkStroke[] }).strokes.map((s) => s.id);
				const late = penDown(e, 200);
				expect(late.pageId, "precondition: the pen went down under the number the block had then").toBe(draft);
				expect(e.blocks().find((b) => b.from === at)?.id, "precondition: the block has not moved yet").toBe(draft);
				await land();
				const moved = e.blocks().find((b) => b.from === at)?.id;
				expect(moved, "precondition: the first save moved the block off the taken number while the pen was down").not.toBe(draft);
				expect(strokesOnDisk(moved!), "precondition: the first stroke is in the block's own page").toEqual(first);
				untouched("after the move");
				const noteHad = inlineInk.strokes(A).map((s) => s.id);
				const lifted = late.lift();
				await land();
				await p.store.flushPage(SHARED);
				await pastEveryTimer();
				untouched("after the lift");
				expect(lifted, "the lift gives a step").not.toBeNull();
				expect([lifted!.type, lifted!.path], "and it is the note's, not the old number's").toEqual(["add", A]);
				const took = inlineInk.strokes(A).map((s) => s.id).filter((id) => !noteHad.includes(id));
				expect(took.length, "the note keeps the stroke, once").toBe(1);
				const onDisk = parsePage(r.fake.files.get(`.handwriting/${SHARED}.json`)!, SHARED).data.strokes.map((s) => s.id);
				expect(onDisk.filter((id) => id === took[0]).length, "and it is in the note's ink file, once").toBe(1);
				expect(strokesOnDisk(moved!), "the block under its new number holds its first stroke alone").toEqual(first);
				const holders = [...r.fake.files].filter(([k, text]) => k.endsWith(".json") && text.includes(`"${took[0]}"`)).map(([k]) => k);
				expect(holders, "no other file holds the stroke").toEqual([`.handwriting/${SHARED}.json`]);
				expect(liveBlockPage(draft), "the session keeps no page under the old number").toBeUndefined();
				expect([...r.fake.files.keys()].filter((k) => k.includes(".conflict-")), "no conflict copy").toEqual([]);
				expect(inkTrash()).toEqual([]);
			} finally {
				instances.delete(overlay);
			}
		}
	);

	async function clickBin(e: Pane, id: string): Promise<void> {
		const d = e.draw().find((x) => x.widget.pageId === id)!;
		d.bin!.listeners.click![0]!({ preventDefault() {}, stopPropagation() {} });
		await pastEveryTimer();
	}
	function strokeNow(e: Pane, id: string, strokeId: string): void {
		const d = e.draw().find((x) => x.widget.pageId === id)!;
		changeBlockStrokes(id, (list) => [...list, penStroke(strokeId)], liveBlockPage(id) ?? (d.widget as unknown as { page: PageData }).page, 24, undefined, A);
	}
	async function twoNew(): Promise<{ e: Pane; first: string; second: string }> {
		const text = "First paragraph.\n\nSecond paragraph.\n\nThird.\n";
		note(text);
		const e = await pane(text.indexOf("Second"));
		await e.insert();
		e.view.dispatch({ selection: { anchor: text.indexOf("Third") } });
		await e.insert();
		const [first, second] = e.blocks().map((b) => b.id);
		return { e, first: first!, second: second! };
	}
	const BACK = ["You can get its ink back in the Ink recovery window."];

	it("the bin pressed at once after the first stroke of a new block, before any save: Remove leaves the ink listed in the Ink recovery window, and New note brings it back", async () => {
		const { e, first } = await twoNew();
		const before = livePages();
		const realClaim = p.claimNotePageId.bind(p);
		let release: (() => void) | undefined;
		const claim = vi.spyOn(p, "claimNotePageId").mockImplementation(async (...args: unknown[]) => {
			await new Promise<void>((resolve) => (release = resolve));
			return realClaim(...(args as Parameters<typeof realClaim>));
		});
		strokeNow(e, first, "just-written");
		const d = e.draw().find((x) => x.widget.pageId === first)!;
		d.bin!.listeners.click![0]!({ preventDefault() {}, stopPropagation() {} });
		await vi.advanceTimersByTimeAsync(50);
		expect(box().body, "the box says where the ink can be found").toEqual(BACK);
		expect(strokesOnDisk(first), "precondition: no file holds the stroke").toBeNull();
		box().press("Remove");
		await pastEveryTimer();
		release!();
		await settleAll(e);
		claim.mockRestore();
		expect(e.blocks().map((b) => b.id), "the block leaves").not.toContain(first);
		expect(livePages(), "no live page of it").toEqual(before);
		const noteId = p.notePageId(A)!;
		const back = recoverRig(recoverVault(), ".handwriting", () => Date.now(), { notes: { [noteId]: [A] }, ids: ["page-back"] });
		const rows = (await findInkOffPage(back.disk, [".handwriting"], back.host.lookups)).rows.filter((x) => x.where === "trash");
		expect(rows.map((x) => [x.strokes, rowLine(x), canRecover(x)]), "one row, with New note").toEqual([[1, '1 stroke · from a handwriting block in the note "Original"', true]]);
		expect(await recoverRow(rows[0]!, back.host)).toMatchObject({ recovered: true });
		const made = parsePage(back.disk.files.get(await back.store.resolvePath("page-back"))!, "page-back").data;
		expect(made.strokes.map((s) => s.id)).toEqual(["just-written"]);
	});

	it("Remove on a new block that cannot be saved keeps the block and its ink; once it can, the bin removes it and its ink is in the ink trash", async () => {
		const { e, first, second } = await twoNew();
		const claim = vi.spyOn(p, "claimNotePageId").mockRejectedValue(new Error("the note is held by another program"));
		strokeNow(e, first, "cannot-save");
		await clickBin(e, first);
		box().press("Remove");
		await pastEveryTimer();
		expect(e.blocks().map((b) => b.id), "both blocks stay").toEqual([first, second]);
		expect(liveBlockPage(first)!.strokes.map((s) => s.id), "with the ink").toEqual(["cannot-save"]);
		expect([inkTrash(), trashed], "nothing in any trash").toEqual([[], []]);
		claim.mockRestore();
		const now = e.blocks()[0]!.id;
		await clickBin(e, now);
		box().press("Remove");
		await settleAll(e);
		expect(e.blocks().map((b) => b.id), "removed").toEqual([second]);
		expect(inkTrash().map(trashStrokes)).toEqual([["cannot-save"]]);
	});

	it.each(["with its box open", "at Remove"])("a new block whose first save gives it another id %s: that block goes, and no other", async (when) => {
		const { e, first, second } = await twoNew();
		await writeIn(e, first, "in-first");
		const kept = r.fake.files.get(`.handwriting/${first}.json`)!;
		const trashBefore = inkTrash();
		let release: (() => void) | undefined;
		const realClaim = p.claimNotePageId.bind(p);
		const claim = vi.spyOn(p, "claimNotePageId").mockImplementation(async (...args: unknown[]) => {
			await new Promise<void>((resolve) => (release = resolve));
			return realClaim(...(args as Parameters<typeof realClaim>));
		});
		strokeNow(e, second, "in-second");
		await clickBin(e, second);
		expect(release, "precondition: the save waits").toBeDefined();
		if (when === "with its box open") {
			release!();
			await settleAll(e);
			expect(e.blocks().map((b) => b.id), "precondition: the block has another id").not.toContain(second);
			box().press("Remove");
		} else {
			box().press("Remove");
			await pastEveryTimer();
			release!();
		}
		await settleAll(e);
		claim.mockRestore();
		expect(e.blocks().map((b) => b.id), "only the first block is left").toEqual([first]);
		expect(r.fake.files.get(`.handwriting/${first}.json`), "its page is as it was").toBe(kept);
		expect(inkTrash().filter((k) => !trashBefore.includes(k)).map(trashStrokes), "the other block's ink is in the ink trash").toEqual([["in-second"]]);
		expect(placesIn(p.notePageId(A)!).map((x) => x.pageId), "one place").toEqual([first]);
	});

	it("the box of a block with no ink says nothing of getting ink back: one never written in, and one whose ink was all erased", async () => {
		const { e, first, second } = await twoNew();
		await clickBin(e, first);
		expect([box().title, box().body, box().buttons.map((b) => b.text)]).toEqual(["Remove handwriting block?", [], ["Cancel", "Remove"]]);
		const before = disk();
		box().press("Remove");
		await pastEveryTimer();
		expect(e.blocks().map((b) => b.id), "it leaves at once").toEqual([second]);
		expect(disk(), "and nothing is written").toEqual(before);
		await writeIn(e, second, "one");
		const saved = e.blocks()[0]!.id;
		await clickBin(e, saved);
		expect(box().body, "the control: a block with ink").toEqual(BACK);
		box().press("Cancel");
		changeBlockStrokes(saved, () => [], liveBlockPage(saved), 24, undefined, A);
		await settleAll(e);
		await clickBin(e, saved);
		expect(box().body, "erased empty").toEqual([]);
		box().press("Cancel");
		await pastEveryTimer();
	});

	it("a block with ink this session has not touched, read from its file alone: the box says where the ink can be found", async () => {
		const { e, id } = await oneBlock();
		forgetBlockPage(id);
		expect(liveBlockPage(id), "precondition: the session holds no page of it").toBeUndefined();
		const cold = await pane(0);
		await clickBin(cold, id);
		expect(box().body).toEqual(BACK);
		box().press("Cancel");
		await settleAll(e);
	});

	function folderShut(): () => void {
		const no = async (): Promise<never> => {
			throw new Error("EACCES: permission denied");
		};
		const { process: change, create } = p.app.vault;
		const { trashFile } = p.app.fileManager;
		Object.assign(p.app.vault, { process: no, create: no });
		p.app.fileManager.trashFile = no;
		r.fake.failWriteTimes = r.fake.failRenameTimes = Infinity;
		return () => {
			Object.assign(p.app.vault, { process: change, create });
			p.app.fileManager.trashFile = trashFile;
			r.fake.failWriteTimes = r.fake.failRenameTimes = 0;
		};
	}
	const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
	const standing = (e: Pane, id: string): { from: number; strokes: string[] } | null => {
		const d = e.draw().find((x) => x.widget.pageId === id);
		return d ? { from: d.from, strokes: (liveBlockPage(id) ?? (d.widget as unknown as { page: PageData }).page).strokes.map((s) => s.id) } : null;
	};
	async function pressRemove(e: Pane, id: string): Promise<void> {
		await clickBin(e, id);
		box().press("Remove");
		await pastEveryTimer();
	}

	it.each([
		["a block that was never on disk", 0],
		["a block on disk with three strokes, and a fourth", 3],
	] as const)("the folder cannot be written, Remove on %s: it stands where it was with its ink in both panes; once the folder works the ink is saved with no stroke, and Remove then takes it", async (_what, saved) => {
		note(PLAIN);
		const e = await pane(PLAIN.indexOf("Second"));
		const other = await pane(0);
		await e.insert();
		const id = e.blocks()[0]!.id;
		const onDisk = ["one", "two", "three"].slice(0, saved);
		for (const s of onDisk) await writeIn(e, id, s);
		expect(strokesOnDisk(id), "precondition").toEqual(saved ? onDisk : null);
		const heal = folderShut();
		strokeNow(e, id, "last");
		await minutes(2);
		const stood = standing(e, id)!;
		expect(stood.strokes, "precondition: the ink is on the screen").toEqual([...onDisk, "last"]);
		const files = disk();
		await pressRemove(e, id);
		expect(standing(e, id), "it stands where it was").toEqual(stood);
		expect(standing(other, id), "in the other pane too").toEqual(stood);
		await minutes(10);
		expect(standing(e, id), "and goes on standing").toEqual(stood);
		expect(disk(), "no file made or changed").toEqual(files);
		heal();
		await minutes(1);
		expect(strokesOnDisk(id), "saved by itself").toEqual([...onDisk, "last"]);
		expect(savedPlaces(), "its place, too").toEqual([{ pageId: id, from: stood.from }]);
		expect([standing(e, id), standing(other, id)], "it still stands").toEqual([stood, stood]);
		const writes = r.fake.log.length;
		await minutes(5);
		expect(r.fake.log.length, "landed: nothing is saved again").toBe(writes);
		await pressRemove(e, id);
		await settleAll(e);
		expect([e.blocks(), other.blocks()], "Remove takes it now").toEqual([[], []]);
		expect([strokesOnDisk(id), savedPlaces()]).toEqual([null, []]);
		expect(inkTrash().map(trashStrokes)).toEqual([[...onDisk, "last"]]);
		expect([...r.fake.files.keys()].filter((k) => k === pictureOf(id)), "no picture is left behind").toEqual([]);
		const back = recoverRig(recoverVault(), ".handwriting", () => Date.now(), { notes: { [SHARED]: [A] } });
		const rows = (await findInkOffPage(back.disk, [".handwriting"], back.host.lookups)).rows.filter((x) => x.where === "trash");
		expect(rows.map((x) => [x.pageId, x.strokes, canRecover(x)]), "the recovery window lists it").toEqual([[id, saved + 1, true]]);
	});

	it("text typed above the block while a Remove runs whose page cannot go: the block stands over the line it stood over, in both panes, and that place is saved", async () => {
		const { e, id } = await oneBlock();
		const other = await pane(0);
		const at = e.blocks()[0]!.from;
		let release: (() => void) | undefined;
		const remove = vi.spyOn(p.store, "remove").mockImplementation(async () => {
			await new Promise<void>((resolve) => (release = resolve));
			return false;
		});
		await clickBin(e, id);
		box().press("Remove");
		await pastEveryTimer();
		expect(release, "precondition: the Remove is out").toBeDefined();
		const typed = "Typed meanwhile.\n\n";
		for (const one of [e, other]) one.view.dispatch({ changes: { from: head.length, insert: typed }, userEvent: "input.type" });
		r.texts.set(A, e.text());
		release!();
		await pastEveryTimer();
		remove.mockRestore();
		await settleAll(e);
		for (const one of [e, other]) expect(one.blocks(), "moved with its line").toEqual([{ from: at + typed.length, to: at + typed.length, id }]);
		expect(savedPlaces()).toEqual([{ pageId: id, from: at + typed.length }]);
		expect(strokesOnDisk(id)).toEqual(["pen-in-block"]);
		const cold = await pane(0);
		await pastEveryTimer();
		expect(cold.blocks(), "an editor opened after").toEqual([{ from: at + typed.length, to: at + typed.length, id }]);
	});

	it("a view that reads the block between its page and its picture going does not bring the page back from the ink trash", async () => {
		const { e, id, picture } = await oneBlock();
		forgetBlockPage(id);
		const { trashFile } = p.app.fileManager;
		let release: (() => void) | undefined;
		p.app.fileManager.trashFile = async (f: { path: string }) => {
			await new Promise<void>((resolve) => (release = resolve));
			return trashFile(f);
		};
		await clickBin(e, id);
		box().press("Remove");
		await pastEveryTimer();
		expect([release === undefined, strokesOnDisk(id)], "precondition: the page is gone, its picture is not").toEqual([false, null]);
		expect(await host.loadBlock(id), "nothing to show").toBeNull();
		release!();
		await settleAll(e);
		expect([strokesOnDisk(id), inkTrash().map(trashStrokes), trashed, e.blocks(), savedPlaces()]).toEqual([null, [["pen-in-block"]], [picture], [], []]);
	});

	it("a binned block's way back, by bytes: the new note's stored stroke list is the binned page's but for one move sideways", async () => {
		const { e, id } = await oneBlock();
		const pageBytes = r.fake.files.get(`.handwriting/${id}.json`)!;
		pressBin(e);
		await pastEveryTimer();
		box().press("Remove");
		await pastEveryTimer();
		await p.store.flushPage(SHARED);
		await pastEveryTimer();
		const src = inkTrash().find((k) => k.slice(k.lastIndexOf("/") + 1).startsWith(`${id}-`))!;
		expect(r.fake.files.get(src), "precondition: the bin's page is in the ink trash, byte-same").toBe(pageBytes);
		const d = recoverVault();
		const back = recoverRig(d, ".handwriting", () => Date.now(), { notes: { [SHARED]: [A] }, ids: ["page-back"] });
		const row = (await findInkOffPage(d, [".handwriting"], back.host.lookups)).rows.find((x) => x.path === src)!;
		expect(canRecover(row), "precondition: New note is offered").toBe(true);
		expect(await recoverRow(row, back.host)).toEqual({ recovered: true, path: "Original.recover.md", pageId: "page-back", line: null });
		const made = d.files.get(await back.store.resolvePath("page-back"))!;
		const stored = storedStrokes(pageBytes);
		expect(JSON.parse(stored), "precondition: the list read is the page's own stroke list").toEqual(JSON.parse(pageBytes).strokes);
		expect(stored.length, "precondition: it holds the stroke").toBeGreaterThan(2);
		expect(storedStrokes(made).length, "the new note's list is read, too").toBeGreaterThan(2);
		expectAtTextEdge(pageBytes, made);
	});
});

describe("a pane that still has the old text gets the new one, written elsewhere, in one change", () => {
	const OLD = `${head}First words.\n\nSecond words.\n\nThird words.\n\nFourth words.\n\nFifth words.\n`;
	type Change = { from: number; to: number; insert: string };
	const differs = (now: string): Change => {
		const most = Math.min(OLD.length, now.length);
		let a = 0, z = 0;
		while (a < most && OLD[a] === now[a]) a++;
		while (z < most - a && OLD[OLD.length - 1 - z] === now[now.length - 1 - z]) z++;
		return { from: a, to: OLD.length - z, insert: now.slice(a, now.length - z) };
	};
	const roads: [string, (now: string) => Change][] = [["the whole text", (now) => ({ from: 0, to: OLD.length, insert: now })], ["only the part that differs", differs]];
	const rows: [string, [string, string][]][] = [
		["nothing typed", []],
		["a letter in the first paragraph", [["First words.", "First words.x"]]],
		["a letter in the last paragraph", [["Fifth words.", "Fifth words.x"]]],
		["a letter in the paragraph over the block and one in the block's own", [["Second words.", "Second words.x"], ["Third words.", "Third words.x"]]],
		["a letter in the first paragraph and one in the last", [["First words.", "First words.x"], ["Fifth words.", "Fifth words.x"]]],
		["a new paragraph at the top and a letter at the end", [["First words.", "New words.\n\nFirst words."], ["Fifth words.", "Fifth words.x"]]],
	];

	describe.each(roads)("%s", (_road, change) => {
		it.each(rows)("%s: the block is over the same words in that pane, in the note's ink file a second later, and in a new pane", async (_what, words) => {
			const { e: other, id } = await oneBlock(OLD, OLD.indexOf("Third")), behind = await pane(0);
			for (const [was, now] of words) other.view.dispatch({ changes: { from: other.text().indexOf(was), to: other.text().indexOf(was) + was.length, insert: now } });
			const text = other.text(), wordsUnder = (at: number | undefined): string => text.slice(at).trimStart().split("\n")[0]!;
			r.texts.set(A, text);
			await settleAll(other);
			expect(savedPlaces().map((s) => wordsUnder(s.from)), "premise: where the pane that typed it has it").toEqual(["Fourth words."]);
			behind.view.dispatch({ changes: change(text), userEvent: "set" });
			expect(behind.blocks().map((b) => [b.id, wordsUnder(b.from)]), "at once").toEqual([[id, "Fourth words."]]);
			await settleAll(behind);
			expect(savedPlaces().map((s) => [s.pageId, wordsUnder(s.from)]), "saved").toEqual([[id, "Fourth words."]]);
			expect((await pane(0)).blocks().map((b) => [b.id, wordsUnder(b.from)]), "a new pane").toEqual([[id, "Fourth words."]]);
		});
	});
});
