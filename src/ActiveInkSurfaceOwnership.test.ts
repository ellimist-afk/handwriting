import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction } from "@codemirror/state";
import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { transformSync } from "esbuild";
import mainSource from "./main.ts?raw";
import claimsSource from "./pdf/PdfClaims.ts?raw";
import commandsSource from "./commands/RegisterCommands.ts?raw";
import exportCommandsSource from "./commands/RegisterExportCommands.ts?raw";
import type { InkStroke } from "./ink/Stroke";
import { tl } from "./i18n/tl";

const notices = vi.hoisted(() => ({ said: [] as string[] }));

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	class Notice {
		constructor(message: string) {
			notices.said.push(message);
		}
	}
	const editorInfoField = StateField.define<unknown>({
		create: () => null,
		update: (value) => value,
	});
	return { ...actual, Notice, editorInfoField };
});

import { Notice, TFile, editorInfoField } from "obsidian";
import type { Editor, MarkdownFileInfo } from "obsidian";
import * as InkOverlayModule from "./inline/InkOverlay";
import {
	InkOverlayPlugin,
	copySelectionNotice,
	copySelectionNoticeIsRoutine,
	cutSelectionNotice,
	cutSelectionNoticeIsRoutine,
	inlineInk,
	overlayForPath,
} from "./inline/InkOverlay";
import { clearInkClipboard, clipboardSize, pasteInk } from "./inline/InkClipboard";
import { lassoDeleteNotice } from "./inline/InlineSelectionDelete";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./inline/InkHistory";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const source = mainSource.replace(/\r\n/g, "\n");
const claims = claimsSource.replace(/\r\n/g, "\n");
const commands = [commandsSource, exportCommandsSource].join("\n").replace(/\r\n/g, "\n");

function slice(startMarker: string, endMarker: string, from: string = source): string {
	expect(from.split(startMarker), `start marker not unique: ${startMarker}`).toHaveLength(2);
	const start = from.indexOf(startMarker);
	const end = from.indexOf(endMarker, start + startMarker.length);
	expect(end, `end marker missing after: ${startMarker}`).toBeGreaterThan(start);
	return from.slice(start, end + endMarker.length);
}

const SURFACE_BLOCK = slice(
	'\tactiveInkSurface(): { kind: "inline"; overlay: InkOverlayPlugin } | { kind: "pdf"; controller: PdfInkController } | null {',
	"\n\t}",
);
const PDF_SELECTION_BLOCK = slice(
	"\tfunction pdfControllerWithSelection(this: HandwritingPlugin, path: string): PdfInkController | null {",
	"\n\t}",
	claims,
);
const DELETE_BLOCK = slice('\t\tthis.addCommand({\n\t\t\tid: "delete-selected-ink",', "\n\t\t});", commands);
const COPY_BLOCK = slice('\t\tthis.addCommand({\n\t\t\tid: "copy-selected-ink",', "\n\t\t});", commands);
const CUT_BLOCK = slice('\t\tthis.addCommand({\n\t\t\tid: "cut-selected-ink",', "\n\t\t});", commands);
const PASTE_BLOCK = slice('\t\tthis.addCommand({\n\t\t\tid: "paste-ink",', "\n\t\t});", commands);

expect(SURFACE_BLOCK).toContain("getActiveFile()");
for (const block of [DELETE_BLOCK, COPY_BLOCK, CUT_BLOCK, PASTE_BLOCK]) {
	expect(block.match(/this\.activeInkSurface\(\)/g)).toHaveLength(1);
}

const js = (code: string): string => transformSync(code, { loader: "ts", target: "es2022" }).code;

type Deps = Record<string, unknown>;
const build = (code: string, given: Deps): unknown => {
	const deps: Deps = { tl, ...given };
	const names = Object.keys(deps);
	return new Function(...names, js(code))(...names.map((n) => deps[n]));
};

type PdfController = {
	hasSelection: boolean;
	identified: boolean;
	acted: string[];
	deleteSelectionCommand(): void;
	copySelection(): void;
	cutSelectionCommand(): void;
	pasteFromClipboard(): void;
};

type Surface = { kind: "inline"; overlay: InkOverlayPlugin } | { kind: "pdf"; controller: PdfController } | null;

const methods = build(`class Lifted { ${SURFACE_BLOCK} }\n${PDF_SELECTION_BLOCK}\nLifted.prototype.pdfControllerWithSelection = pdfControllerWithSelection;\nreturn Lifted.prototype;`, {
	...InkOverlayModule,
	View: class {},
}) as {
	activeInkSurface(this: unknown): Surface;
	pdfControllerWithSelection(this: unknown, path: string): PdfController | null;
};

type CommandSpec = { id: string; checkCallback: (checking: boolean) => boolean };
type PluginStub = Record<string, unknown>;

function registerCommands(host: PluginStub, routineNotices = true): Record<string, CommandSpec> {
	const captured: Record<string, CommandSpec> = {};
	const self = { ...host, addCommand: (spec: CommandSpec) => void (captured[spec.id] = spec) };
	(
		build(`return function () { ${DELETE_BLOCK}\n${COPY_BLOCK}\n${CUT_BLOCK}\n${PASTE_BLOCK} }`, {
			Notice,
			lassoDeleteNotice,
			copySelectionNotice,
			cutSelectionNotice,
			routineNoticesVisible: () => routineNotices,
			copySelectionNoticeIsRoutine,
			cutSelectionNoticeIsRoutine,
			clipboardSize,
		}) as (this: unknown) => void
	).call(self);
	for (const id of ["delete-selected-ink", "copy-selected-ink", "cut-selected-ink", "paste-ink"]) {
		expect(captured[id], `the registration did not add ${id}`).toBeDefined();
	}
	return captured;
}

function pdfController(hasSelection: boolean, identified = true): PdfController {
	const acted: string[] = [];
	return {
		hasSelection,
		identified,
		acted,
		deleteSelectionCommand: () => void acted.push("delete"),
		copySelection: () => void acted.push("copy"),
		cutSelectionCommand: () => void acted.push("cut"),
		pasteFromClipboard: () => void acted.push("paste"),
	};
}

function stroke(id: string, x: number): InkStroke {
	return {
		id,
		color: "#000",
		width: 2,
		tool: "pen",
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: 8, width: 16, height: 16 },
		createdAt: 1,
	} as InkStroke;
}

type FakeFile = TFile & { path: string; extension: string; basename: string };

function tfile(path: string): FakeFile {
	const file = new TFile() as FakeFile;
	file.path = path;
	file.extension = path.split(".").pop() ?? "md";
	file.basename = path.replace(/\.[^.]+$/, "");
	return file;
}

function editorNamed(name: string): Editor {
	return { name } as unknown as Editor;
}

function info(file: TFile | null, editor: Editor | undefined): MarkdownFileInfo {
	return { app: {}, file, editor, hoverPopover: null } as unknown as MarkdownFileInfo;
}

type Fixture = {
	overlay: InkOverlayPlugin;
	editor: Editor;
	info: MarkdownFileInfo;
	state: () => EditorState;
	dispatch: (tr: Transaction) => void;
	unmount(): void;
};

function mountOverlay(file: TFile, editor: Editor): Fixture {
	const noop = (): void => undefined;
	const dom: Record<string, unknown> = {
		closest: (sel: string) => (sel === ".markdown-source-view" ? dom : null),
		parentElement: { setCssStyles: noop, closest: () => null },
		ownerDocument: {
			defaultView: { getComputedStyle: () => ({ position: "relative" }), cancelAnimationFrame: noop },
		},
		style: { removeProperty: noop },
		setCssStyles: noop,
	};
	const view: Record<string, unknown> = {
		dom,
		scrollDOM: {
			removeEventListener: noop,
			addEventListener: noop,
			classList: { add: noop, remove: noop },
			setCssStyles: noop,
			style: { removeProperty: noop },
			getBoundingClientRect: () => ({ left: 0, top: 0 }),
			clientHeight: 800,
			clientWidth: 800,
			clientLeft: 0,
			clientTop: 0,
			scrollTop: 0,
			scrollLeft: 0,
		},
		state: { field: () => undefined },
	};
	const overlay = new InkOverlayPlugin(view as never) as unknown as Record<string, unknown>;
	overlay.container = { nodeType: 1, remove: noop, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
	overlay.mobileTools = null;
	overlay.applyToolbarCorner = noop;
	overlay.redrawSelectionUI = noop;
	overlay.scheduleRepaint = noop;
	overlay.repaintPath = noop;
	overlay.updateExtent = noop;
	overlay.syncCamera = noop;
	overlay.selectionBounds = () => null;

	const mine = info(file, editor);
	let cm = EditorState.create({
		doc: "",
		extensions: [history(), inkHistorySupport(), editorInfoField.init(() => mine)],
	});
	view.state = cm;
	const dispatch = (trOrSpec: unknown): void => {
		const tr = trOrSpec instanceof Transaction ? trOrSpec : cm.update(trOrSpec as never);
		cm = tr.state;
		view.state = cm;
		if (!tr.annotation(inkApplied)) {
			for (const effect of tr.effects) {
				if (effect.is(inkEffect)) {
					(overlay as unknown as { applyInkOp(op: InkOp): void }).applyInkOp(effect.value as InkOp);
				}
			}
		}
	};
	view.dispatch = dispatch;

	return {
		overlay: overlay as unknown as InkOverlayPlugin,
		editor,
		info: mine,
		state: () => cm,
		dispatch: dispatch as (tr: Transaction) => void,
		unmount: () => void ((overlay as unknown as { container: unknown }).container = null),
	};
}

const EMPTY_NOTICE = "Handwriting: lasso some ink first";

describe("the registered ink commands act on the ACTIVE editor", () => {
	let live: InkOverlayPlugin[] = [];

	beforeEach(() => {
		notices.said = [];
		live = [];
		clearInkClipboard();
	});

	afterEach(() => {
		for (const o of live) (o as unknown as { destroy(): void }).destroy();
		clearInkClipboard();
	});

	function mount(file: TFile, editor: Editor): Fixture {
		const f = mountOverlay(file, editor);
		live.push(f.overlay);
		return f;
	}

	function selection(overlay: InkOverlayPlugin): { selectExactly(ids: string[]): void; strokeIds: string[] } {
		return (overlay as unknown as { selection: { selectExactly(ids: string[]): void; strokeIds: string[] } })
			.selection;
	}

	function commandsFor(opts: {
		activeFile: TFile | null;
		activeEditor?: MarkdownFileInfo | null;
		pdf?: { root: object; path: string; controller: PdfController }[];
		activeLeafRoot?: object;
		routineNotices?: boolean;
	}): Record<string, CommandSpec> {
		const pdfFiles = new Map<object, string>();
		const pdfInk = new Map<object, PdfController>();
		for (const entry of opts.pdf ?? []) {
			pdfFiles.set(entry.root, entry.path);
			pdfInk.set(entry.root, entry.controller);
		}
		return registerCommands({
			app: {
				workspace: {
					getActiveFile: () => opts.activeFile,
					activeEditor: opts.activeEditor ?? null,
					getActiveViewOfType: () => opts.activeLeafRoot ? { containerEl: opts.activeLeafRoot } : null,
				},
			},
			pdfFiles,
			pdfInk,
			activeInkSurface: methods.activeInkSurface,
			pdfControllerWithSelection: methods.pdfControllerWithSelection,
		}, opts.routineNotices);
	}

	function ids(path: string): string[] {
		return inlineInk.strokes(path).map((s) => s.id);
	}

	function clipboardXs(): number[] {
		return pasteInk("clipboard-probe.md").map((s) => s.points[0]!.x);
	}

	function undoIn(f: Fixture): void {
		undo({ state: f.state(), dispatch: f.dispatch } as never);
	}
	function redoIn(f: Fixture): void {
		redo({ state: f.state(), dispatch: f.dispatch } as never);
	}

	function twoPanes(path: string): { file: FakeFile; a: Fixture; b: Fixture } {
		const file = tfile(path);
		inlineInk.applyAdd(file.path, [stroke("a", 10), stroke("b", 110)]);
		const a = mount(file, editorNamed("A"));
		const b = mount(file, editorNamed("B"));
		selection(a.overlay).selectExactly(["a"]);
		selection(b.overlay).selectExactly(["b"]);
		return { file, a, b };
	}

	it("Delete removes ONLY b, and the sole undo step is B's", () => {
		const { file, a, b } = twoPanes("case-delete.md");

		expect(commandsFor({ activeFile: file, activeEditor: b.info })["delete-selected-ink"]!.checkCallback(false)).toBe(
			true,
		);

		expect(ids(file.path)).toEqual(["a"]);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(1);
		expect(notices.said).toEqual([]);
	});

	it("the history step goes into B, and A's history stays empty", () => {
		const { file, a, b } = twoPanes("case-history-owner.md");

		commandsFor({ activeFile: file, activeEditor: b.info })["delete-selected-ink"]!.checkCallback(false);

		expect({ A: undoDepth(a.state()), B: undoDepth(b.state()) }).toEqual({ A: 0, B: 1 });
	});

	it("B's own Undo restores exactly what B's Delete took, and Redo removes only b", () => {
		const { file, a, b } = twoPanes("case-undo.md");
		commandsFor({ activeFile: file, activeEditor: b.info })["delete-selected-ink"]!.checkCallback(false);
		expect(ids(file.path)).toEqual(["a"]);

		undoIn(b);

		expect(ids(file.path).sort()).toEqual(["a", "b"]);
		const restored = inlineInk.strokes(file.path).find((s) => s.id === "b");
		expect(restored?.points[0]?.x).toBe(110);
		expect(undoDepth(a.state())).toBe(0);
		expect(redoDepth(a.state())).toBe(0);

		redoIn(b);

		expect(ids(file.path)).toEqual(["a"]);
	});

	it("Copy takes B's ink (x110), not A's (x10), and changes no ink or history", () => {
		const { file, a, b } = twoPanes("case-copy.md");

		commandsFor({ activeFile: file, activeEditor: b.info })["copy-selected-ink"]!.checkCallback(false);

		expect(clipboardXs()).toEqual([110]);
		expect(ids(file.path)).toEqual(["a", "b"]);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(0);
		expect(notices.said).toEqual(["Handwriting: copied 1 stroke(s)"]);
	});

	it("Cut takes B's ink and removes only b, with the step in B", () => {
		const { file, a, b } = twoPanes("case-cut.md");

		commandsFor({ activeFile: file, activeEditor: b.info })["cut-selected-ink"]!.checkCallback(false);

		expect(clipboardXs()).toEqual([110]);
		expect(ids(file.path)).toEqual(["a"]);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(1);
		expect(notices.said).toEqual(["Handwriting: cut 1 stroke(s)"]);
	});

	it("A holds a selection and the active B is empty: every command says so and touches nothing", () => {
		const file = tfile("case-empty.md");
		inlineInk.applyAdd(file.path, [stroke("a", 10)]);
		const a = mount(file, editorNamed("A"));
		const b = mount(file, editorNamed("B"));
		selection(a.overlay).selectExactly(["a"]);
		const commands = commandsFor({ activeFile: file, activeEditor: b.info });

		commands["delete-selected-ink"]!.checkCallback(false);
		commands["copy-selected-ink"]!.checkCallback(false);
		commands["cut-selected-ink"]!.checkCallback(false);

		expect(notices.said).toEqual([EMPTY_NOTICE, EMPTY_NOTICE, EMPTY_NOTICE]);
		expect(ids(file.path)).toEqual(["a"]);
		expect(clipboardSize()).toBe(0);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(0);
	});

	function expectRefused(commands: Record<string, CommandSpec>, path: string, before: string[]): void {
		for (const id of ["delete-selected-ink", "copy-selected-ink", "cut-selected-ink", "paste-ink"]) {
			expect(commands[id]!.checkCallback(true), `${id} should be unavailable`).toBe(false);
		}
		expect(ids(path)).toEqual(before);
		expect(clipboardSize()).toBe(0);
		expect(notices.said).toEqual([]);
	}

	it("no active editor at all: refused, and A is not reached instead", () => {
		const { file, a } = twoPanes("case-no-active.md");
		expectRefused(commandsFor({ activeFile: file, activeEditor: null }), file.path, ["a", "b"]);
		expect(undoDepth(a.state())).toBe(0);
	});

	it("the active editor has no editor: refused", () => {
		const { file } = twoPanes("case-no-editor.md");
		expectRefused(commandsFor({ activeFile: file, activeEditor: info(file, undefined) }), file.path, ["a", "b"]);
	});

	it("an active editor no overlay owns: refused, never redirected to A", () => {
		const { file } = twoPanes("case-unknown-editor.md");
		const stranger = info(file, editorNamed("stranger"));
		expectRefused(commandsFor({ activeFile: file, activeEditor: stranger }), file.path, ["a", "b"]);
	});

	it("SAME PATH, DIFFERENT TFile: refused, because identity is not a path", () => {
		const { file, b } = twoPanes("case-twin.md");
		const twin = tfile(file.path);
		expect(twin.path).toBe(file.path);
		expect(twin).not.toBe(file);

		expectRefused(commandsFor({ activeFile: twin, activeEditor: info(twin, b.editor) }), file.path, ["a", "b"]);
	});

	it("a reused editor carrying old metadata: refused", () => {
		const { file, b } = twoPanes("case-reused.md");
		const elsewhere = tfile("some-other-note.md");
		expectRefused(commandsFor({ activeFile: elsewhere, activeEditor: info(elsewhere, b.editor) }), file.path, [
			"a",
			"b",
		]);
	});

	it("the active overlay is unmounted: refused, not handed to the mounted A", () => {
		const { file, b } = twoPanes("case-unmounted.md");
		b.unmount();
		expectRefused(commandsFor({ activeFile: file, activeEditor: b.info }), file.path, ["a", "b"]);
	});

	it("checking=true never mutates", () => {
		const { file, a, b } = twoPanes("case-checking.md");
		const commands = commandsFor({ activeFile: file, activeEditor: b.info });

		for (const id of ["delete-selected-ink", "copy-selected-ink", "cut-selected-ink"]) {
			expect(commands[id]!.checkCallback(true)).toBe(true);
		}

		expect(ids(file.path)).toEqual(["a", "b"]);
		expect(clipboardSize()).toBe(0);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(0);
		expect(notices.said).toEqual([]);
	});

	it("one editor: an ordinary delete still works", () => {
		const file = tfile("case-single.md");
		inlineInk.applyAdd(file.path, [stroke("x", 10)]);
		const only = mount(file, editorNamed("only"));
		selection(only.overlay).selectExactly(["x"]);

		commandsFor({ activeFile: file, activeEditor: only.info })["delete-selected-ink"]!.checkCallback(false);

		expect(ids(file.path)).toEqual([]);
		expect(undoDepth(only.state())).toBe(1);
		expect(notices.said).toEqual([]);
	});

	it("two different notes, only the active one's selection is taken", () => {
		const noteA = tfile("case-note-a.md");
		const noteB = tfile("case-note-b.md");
		inlineInk.applyAdd(noteA.path, [stroke("a", 10)]);
		inlineInk.applyAdd(noteB.path, [stroke("b", 110)]);
		const a = mount(noteA, editorNamed("A"));
		const b = mount(noteB, editorNamed("B"));
		selection(a.overlay).selectExactly(["a"]);
		selection(b.overlay).selectExactly(["b"]);

		commandsFor({ activeFile: noteB, activeEditor: b.info })["delete-selected-ink"]!.checkCallback(false);

		expect(ids(noteA.path)).toEqual(["a"]);
		expect(ids(noteB.path)).toEqual([]);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(1);
	});

	it("an ordinary rename keeps the same TFile, so the command still lands in B", () => {
		const { file, a, b } = twoPanes("case-rename.md");
		file.path = "case-renamed.md";
		inlineInk.applyAdd(file.path, [stroke("a", 10), stroke("b", 110)]);
		selection(a.overlay).selectExactly(["a"]);
		selection(b.overlay).selectExactly(["b"]);

		commandsFor({ activeFile: file, activeEditor: b.info })["delete-selected-ink"]!.checkCallback(false);

		expect(ids("case-renamed.md")).toEqual(["a"]);
		expect(undoDepth(b.state())).toBe(1);
		expect(undoDepth(a.state())).toBe(0);
	});

	it("Paste lands in the ACTIVE editor's note, owns its undo step and shows success with the switch ON", () => {
		const { file, a, b } = twoPanes("case-paste.md");
		const commands = commandsFor({ activeFile: file, activeEditor: b.info, routineNotices: true });
		commands["copy-selected-ink"]!.checkCallback(false);
		notices.said = [];

		expect(commands["paste-ink"]!.checkCallback(false)).toBe(true);

		expect(ids(file.path)).toHaveLength(3);
		expect(undoDepth(b.state())).toBe(1);
		expect(undoDepth(a.state())).toBe(0);
		expect(notices.said).toEqual(["Handwriting: pasted 1 stroke(s)"]);
	});

	it("Paste still acts but keeps its routine success toast quiet when the switch is OFF", () => {
		const { file, a, b } = twoPanes("case-paste-routine-off.md");
		const commands = commandsFor({ activeFile: file, activeEditor: b.info, routineNotices: false });
		commands["copy-selected-ink"]!.checkCallback(false);
		notices.said = [];

		expect(commands["paste-ink"]!.checkCallback(false)).toBe(true);

		expect(ids(file.path)).toHaveLength(3);
		expect(undoDepth(b.state())).toBe(1);
		expect(undoDepth(a.state())).toBe(0);
		expect(notices.said).toEqual([]);
	});

	it("Paste refuses on an identity mismatch rather than pasting into A", () => {
		const { file, a, b } = twoPanes("case-paste-mismatch.md");
		commandsFor({ activeFile: file, activeEditor: b.info })["copy-selected-ink"]!.checkCallback(false);
		notices.said = [];
		const twin = tfile(file.path);

		const commands = commandsFor({ activeFile: twin, activeEditor: info(twin, b.editor) });

		expect(commands["paste-ink"]!.checkCallback(true)).toBe(false);
		expect(ids(file.path)).toEqual(["a", "b"]);
		expect(undoDepth(a.state())).toBe(0);
		expect(undoDepth(b.state())).toBe(0);
	});

	it("Paste with an empty clipboard is still listed and says the clipboard is empty", () => {
		const file = tfile("case-paste-empty.md");
		const only = mount(file, editorNamed("only"));

		const commands = commandsFor({ activeFile: file, activeEditor: only.info });
		expect(commands["paste-ink"]!.checkCallback(false)).toBe(true);

		expect(notices.said).toEqual(["Handwriting: the ink clipboard is empty, copy selected ink first"]);
		expect(ids(file.path)).toEqual([]);
	});

	it("the ACTIVE pdf pane wins even with an empty selection, over a background pane holding one", () => {
		const pdf = tfile("doc.pdf");
		const activeRoot = {};
		const backgroundRoot = {};
		const activeController = pdfController(false);
		const backgroundController = pdfController(true);

		const commands = commandsFor({
			activeFile: pdf,
			activeLeafRoot: activeRoot,
			pdf: [
				{ root: backgroundRoot, path: pdf.path, controller: backgroundController },
				{ root: activeRoot, path: pdf.path, controller: activeController },
			],
		});
		commands["delete-selected-ink"]!.checkCallback(false);

		expect(activeController.acted).toEqual(["delete"]);
		expect(backgroundController.acted).toEqual([]);
	});

	it("no active pdf controller: the pane holding a selection on that path answers", () => {
		const pdf = tfile("doc2.pdf");
		const holdingRoot = {};
		const idleRoot = {};
		const holding = pdfController(true);
		const idle = pdfController(false);

		const commands = commandsFor({
			activeFile: pdf,
			pdf: [
				{ root: idleRoot, path: pdf.path, controller: idle },
				{ root: holdingRoot, path: pdf.path, controller: holding },
			],
		});
		commands["cut-selected-ink"]!.checkCallback(false);

		expect(holding.acted).toEqual(["cut"]);
		expect(idle.acted).toEqual([]);
	});

	it("a pdf with no controller at all: refused", () => {
		const pdf = tfile("doc3.pdf");
		const commands = commandsFor({ activeFile: pdf });
		for (const id of ["delete-selected-ink", "copy-selected-ink", "cut-selected-ink", "paste-ink"]) {
			expect(commands[id]!.checkCallback(true)).toBe(false);
		}
	});

	it("paste stays unavailable until the pdf is identified", () => {
		const pdf = tfile("doc4.pdf");
		const root = {};
		const commands = commandsFor({
			activeFile: pdf,
			activeLeafRoot: root,
			pdf: [{ root, path: pdf.path, controller: pdfController(false, false) }],
		});
		expect(commands["paste-ink"]!.checkCallback(true)).toBe(false);
		expect(commands["delete-selected-ink"]!.checkCallback(true)).toBe(true);
	});

	it("overlayForPath still answers the FIRST mounted overlay, unchanged", () => {
		const { file, a, b } = twoPanes("case-policy.md");
		void b;
		expect(overlayForPath(file.path)).toBe(a.overlay);
	});
});
