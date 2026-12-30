import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { history } from "@codemirror/commands";
import { installFakeWindow } from "../../test/routerHarness";
import onloadSource from "../PluginOnload.ts?raw";

interface StripHost {
	exec(id: string): void;
	canInsertBlock?(): boolean;
}
const strips = vi.hoisted(() => ({ built: [] as StripHost[] }));
vi.mock("./MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		constructor(_parent: unknown, host: StripHost) {
			strips.built.push(host);
		}
		setCorner(): void {}
		refresh(): void {}
		setInking(): void {}
		closeInkSliders(): void {}
		setCollapsed(): void {}
		stale(): boolean {
			return false;
		}
		destroy(): void {}
	}
	return { ...actual, MobileTools };
});

import { MarkdownView, TFile } from "obsidian";
import { InkOverlayPlugin } from "./InkOverlay";
import * as lifecycle from "./InkOverlayLifecycle";
import { resetPenToolsForTest, setPenToolsMode } from "./PenToolsMode";
import { BLOCK_INSERT_SEEN_KEY } from "../blocks/BlockInsertAsk";
import { canInsertBlock, insertHandwritingBlock } from "../blocks/BlockInsert";
import { placeDraft } from "../blocks/BlockEmbedExtension";
import { clearDrafts } from "../blocks/BlockMake";
import { writeBlockPicturesOnSaves } from "../blocks/BlockSvgWiring";
import { BlockSvgWriter, type BlockSvgHost } from "../blocks/BlockSvgWriter";
import type { HandwritingPlugin } from "../main";
import type { PageData } from "../model/PageData";

const INSERT = "handwriting:insert-block";
const BLOCK_IN_B = /^bid\.block\d+$/;

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const noteText = (id: string): string => `---\nhandwriting-page-id: ${id}\n---\nFirst\n\nSecond\n\nThird`;

function noteFile(path: string, extension = "md"): TFile {
	const f = new TFile() as unknown as { path: string; extension: string; name: string; parent: unknown };
	f.path = path;
	f.extension = extension;
	f.name = path.slice(path.lastIndexOf("/") + 1);
	f.parent = { children: [] };
	return f as unknown as TFile;
}

function fakeCm(doc: string, cursor: number) {
	const specs: TransactionSpec[] = [];
	const cm = {
		state: EditorState.create({ doc, extensions: [history()], selection: { anchor: cursor } }),
		specs,
		focused: 0,
		dispatch(spec: TransactionSpec) {
			specs.push(spec);
			cm.state = cm.state.update(spec).state;
		},
		focus() {
			cm.focused++;
		},
		contentDOM: {
			clientWidth: 640,
			focus() {
				cm.focused++;
			},
		},
		defaultLineHeight: 24,
		dom: { isConnected: true },
	};
	return cm;
}

class PaneView extends MarkdownView {
	constructor(
		public mode: "source" | "preview",
		public file: TFile,
		readonly cm: ReturnType<typeof fakeCm>,
		readonly sourceFace = false
	) {
		super(undefined as never);
		(this as unknown as { editor: unknown }).editor = { cm };
	}
	getMode(): "source" | "preview" {
		return this.mode;
	}
	getState(): { mode: string; source: boolean } {
		return { mode: this.mode, source: this.sourceFace };
	}
}

interface Workspace {
	active: PaneView | null;
	madeActive: number;
	ran: string[];
	inserts: Promise<void>[];
}

function fakePlugin(notes: Record<string, string>, ws: Workspace) {
	const local = new Map<string, unknown>([[BLOCK_INSERT_SEEN_KEY, true]]);
	const files = new Map<string, string>();
	const noteFiles = new Map(Object.keys(notes).map((path) => [path, noteFile(path)]));
	const owners = new Map(Object.entries(notes).map(([path, id]) => [id, path]));
	const saved = new Map<string, PageData>();
	const svgHost: BlockSvgHost = {
		noteForId: (noteId) => owners.get(noteId) ?? null,
		svgEmbedsOf: () => [],
		hasQueuedWrite: () => false,
		landedPage: (pageId) => (saved.has(pageId) ? { page: saved.get(pageId)!, stamp: "s1" } : null),
		exists: async (p) => files.has(p),
		read: async (p) => files.get(p) ?? "",
		stat: async (p) => (files.has(p) ? { mtime: 1, size: files.get(p)!.length } : null),
		create: async (p, text) => void files.set(p, text),
		modify: async (p, text) => void files.set(p, text),
	};
	const writer = new BlockSvgWriter(svgHost);
	const fileAt = (p: string): TFile | null => noteFiles.get(p) ?? (files.has(p) ? noteFile(p, "svg") : null);
	const plugin = {
		app: {
			loadLocalStorage: (k: string) => (local.has(k) ? local.get(k) : null),
			saveLocalStorage: (k: string, v: unknown) => void local.set(k, v),
			workspace: {
				getActiveViewOfType: () => ws.active,
				setActiveLeaf: () => void ws.madeActive++,
				on: () => ({}),
			},
			vault: {
				getFileByPath: fileAt,
				getAbstractFileByPath: fileAt,
				adapter: { list: async () => ({ files: [], folders: [] }), exists: async () => false },
			},
			metadataCache: { fileToLinktext: (f: TFile & { path: string }) => f.path.slice(f.path.lastIndexOf("/") + 1) },
		},
		pageIds: { owner: (noteId: string) => owners.get(noteId) },
		store: {
			searchFolders: () => [".handwriting"],
			trashDirIn: (f: string) => `${f}/trash`,
			schedule: () => {
				throw new Error("the insert scheduled a write");
			},
			saveNow: async (pageId: string, page: PageData) => void saved.set(pageId, page),
			hasQueuedWrite: () => false,
			latestUnlanded: () => null,
		},
		notePageId: (path: string) => notes[path] ?? null,
		claimNotePageId: async (_path: string, proposed: string) => ({ pageId: proposed }),
		blockPictures: writer,
		registerEvent: () => {},
	};
	writeBlockPicturesOnSaves(plugin.store as never, writer, new Map());
	return { plugin: plugin as unknown as HandwritingPlugin, files, noteFiles };
}

function registeredCommand(plugin: HandwritingPlugin, ws: Workspace): (id: string) => void {
	return (id) => {
		ws.ran.push(id);
		if (id !== INSERT) return;
		const view = ws.active;
		if (!canInsertBlock(view)) return;
		ws.inserts.push(insertHandwritingBlock(plugin, view));
	};
}

function mountPane(view: PaneView, executeCommandById: (id: string) => void): { overlay: InkOverlayPlugin; host: StripHost } {
	let mounted = false;
	const noop = (): void => undefined;
	(view as unknown as { app: unknown }).app = { commands: { executeCommandById } };
	const zoomChrome = () => ({
		createEl: () => ({ addEventListener: noop, textContent: "", disabled: false }),
		toggleClass: noop,
		remove: noop,
	});
	const dom = {
		parentElement: { setCssStyles: noop, createDiv: zoomChrome },
		ownerDocument: {
			defaultView: { getComputedStyle: () => ({ position: "relative" }), cancelAnimationFrame: noop },
		},
		style: { removeProperty: noop },
		setCssStyles: noop,
	};
	const editor: Record<string, unknown> = {
		dom,
		scrollDOM: {
			removeEventListener: noop,
			addEventListener: noop,
			classList: { add: noop, remove: noop },
			setCssStyles: noop,
			style: { removeProperty: noop },
		},
		state: { field: () => (mounted ? view : undefined) },
		focus: () => void view.cm.focused++,
	};
	const overlay = new InkOverlayPlugin(editor as never) as unknown as Record<string, unknown>;
	mounted = true;
	overlay.container = { nodeType: 1, remove: noop };
	overlay.mobileTools = null;
	overlay.applyToolbarCorner = noop;
	overlay.filePath = () => view.file.path;
	overlay.redrawSelectionUI = noop;
	overlay.scheduleRepaint = noop;
	overlay.repaintPath = noop;
	const before = strips.built.length;
	(overlay as unknown as { ensurePenTools(): void }).ensurePenTools();
	const host = strips.built[before];
	if (!host) throw new Error("the pane built no toolbar");
	return { overlay: overlay as unknown as InkOverlayPlugin, host };
}

function placed(cm: ReturnType<typeof fakeCm>): { pageId: string; draft: boolean; before: string[]; after: string[] } | null {
	if (cm.specs.length !== 1) return null;
	const effects = cm.specs[0]!.effects === undefined ? [] : [cm.specs[0]!.effects].flat();
	const block = effects.find((e) => e.is(placeDraft))?.value as { pageId: string; from: number; draft: boolean } | undefined;
	if (block === undefined) return null;
	const doc = cm.state.doc.toString();
	const names = (text: string): string[] => ["First", "Second", "Third"].filter((word) => text.includes(word));
	return { pageId: block.pageId, draft: block.draft, before: names(doc.slice(0, block.from)), after: names(doc.slice(block.from)) };
}

type SetNoteBlockInsert = (fns: { can(view: unknown): boolean; insert(view: unknown): Promise<void> } | null) => void;
const setNoteBlockInsert = (lifecycle as unknown as { setNoteBlockInsert?: SetNoteBlockInsert }).setNoteBlockInsert;

describe("the note toolbar's Insert handwriting block button acts on its own pane", () => {
	let restoreWindow: () => void;
	let live: InkOverlayPlugin[] = [];
	let ws: Workspace;
	let plugin: HandwritingPlugin;
	let files: Map<string, string>;
	let noteFiles: Map<string, TFile>;

	const A = "Notes/A.md";
	const B = "Notes/B.md";

	beforeEach(() => {
		restoreWindow = installFakeWindow();
		g.getComputedStyle = () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px" });
		strips.built = [];
		live = [];
		ws = { active: null, madeActive: 0, ran: [], inserts: [] };
		({ plugin, files, noteFiles } = fakePlugin({ [A]: "aid", [B]: "bid" }, ws));
		setNoteBlockInsert?.({
			can: canInsertBlock,
			insert: (view) => {
				const done = canInsertBlock(view) ? insertHandwritingBlock(plugin, view) : Promise.resolve();
				ws.inserts.push(done);
				return done;
			},
		});
		resetPenToolsForTest();
		setPenToolsMode("show");
	});

	afterEach(async () => {
		await Promise.all(ws.inserts);
		for (const o of live) (o as unknown as { destroy(): void }).destroy();
		setNoteBlockInsert?.(null);
		resetPenToolsForTest();
		restoreWindow();
		clearDrafts();
	});

	function pane(path: string, id: string, cursorIn: string, mode: "source" | "preview" = "source", sourceFace = false) {
		const text = noteText(id);
		const view = new PaneView(mode, noteFiles.get(path)!, fakeCm(text, text.indexOf(cursorIn) + 2), sourceFace);
		const { overlay, host } = mountPane(view, registeredCommand(plugin, ws));
		live.push(overlay);
		return { view, host, text };
	}

	it.each([
		["Live Preview", false],
		["Source", true],
	] as const)("%s: the pane says a block can go in, and a tap puts one in its note at its cursor", async (_name, sourceFace) => {
		const b = pane(B, "bid", "Second", "source", sourceFace);
		ws.active = b.view;
		expect(b.host.canInsertBlock?.()).toBe(true);

		b.host.exec(INSERT);
		await Promise.all(ws.inserts);

		const got = placed(b.view.cm);
		expect(got?.pageId).toMatch(BLOCK_IN_B);
		expect(got?.draft, "a new block, owed its first save").toBe(true);
		expect([got?.before, got?.after]).toEqual([["First", "Second"], ["Third"]]);
		expect(b.view.cm.state.doc.toString()).toBe(b.text);
		expect([...files.keys()]).toEqual([]);
		expect(ws.ran).toEqual([]);
	});

	it("two panes, the tap in the one that is not active: the block is in the tapped pane's note, the other note is byte-same, the active pane does not change", async () => {
		const a = pane(A, "aid", "First");
		const b = pane(B, "bid", "Third");
		ws.active = a.view;

		b.host.exec(INSERT);
		await Promise.all(ws.inserts);

		expect(a.view.cm.state.doc.toString()).toBe(a.text);
		expect(a.view.cm.specs).toEqual([]);
		const got = placed(b.view.cm);
		expect(got?.pageId).toMatch(BLOCK_IN_B);
		expect(got?.draft, "a new block, owed its first save").toBe(true);
		expect([got?.before, got?.after]).toEqual([["First", "Second", "Third"], []]);
		expect(b.view.cm.state.doc.toString()).toBe(b.text);
		expect([...files.keys()]).toEqual([]);
		expect(ws.active).toBe(a.view);
		expect(ws.madeActive).toBe(0);
		expect(ws.ran).toEqual([]);
		expect([a.view.cm.focused, b.view.cm.focused]).toEqual([0, 0]);
	});

	it("beside an active PDF, no Markdown view active at all: the tap still puts the block in its own pane's note", async () => {
		const b = pane(B, "bid", "First");
		ws.active = null;

		b.host.exec(INSERT);
		await Promise.all(ws.inserts);

		const got = placed(b.view.cm);
		expect(got?.pageId).toMatch(BLOCK_IN_B);
		expect([got?.before, got?.after]).toEqual([["First"], ["Second", "Third"]]);
		expect(b.view.cm.state.doc.toString()).toBe(b.text);
		expect(ws.ran).toEqual([]);
	});

	it("Reading view: the pane says no block can go in, and a tap changes no note, even with another note active in Live Preview", async () => {
		const a = pane(A, "aid", "First");
		const b = pane(B, "bid", "Second", "preview");
		ws.active = a.view;
		expect(b.host.canInsertBlock?.()).toBe(false);

		b.host.exec(INSERT);
		await Promise.all(ws.inserts);

		expect(a.view.cm.state.doc.toString()).toBe(a.text);
		expect(b.view.cm.state.doc.toString()).toBe(b.text);
		expect([a.view.cm.specs, b.view.cm.specs]).toEqual([[], []]);
		expect([...files.keys()]).toEqual([]);
		expect(ws.ran).toEqual([]);
	});

	it("with nothing handed in by the plugin the pane says no and a tap does nothing", async () => {
		expect(setNoteBlockInsert).toBeTypeOf("function");
		setNoteBlockInsert?.(null);
		const b = pane(B, "bid", "Second");
		ws.active = b.view;
		expect(b.host.canInsertBlock?.()).toBe(false);
		b.host.exec(INSERT);
		await Promise.all(ws.inserts);
		expect(b.view.cm.state.doc.toString()).toBe(b.text);
		expect(b.view.cm.specs).toEqual([]);
		expect(ws.ran).toEqual([]);
	});

	it("the plugin hands the toolbar the command's own check and insert, once, at load", () => {
		const lines = onloadSource.split("\n").filter((line) => line.includes("setNoteBlockInsert("));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("can: canInsertBlock");
		expect(lines[0]).toContain("insertHandwritingBlock(this, view)");
	});
});
