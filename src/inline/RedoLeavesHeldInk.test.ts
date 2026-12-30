import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { history, redo, undo } from "@codemirror/commands";

const notices: string[] = [];
vi.hoisted(() => { vi.stubGlobal("window", globalThis); });
const picks = vi.hoisted(() => ({ open: [] as { resolve(file: unknown): void }[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const { StateField } = await import("@codemirror/state");
	const editorInfoField = StateField.define<unknown>({ create: () => null, update: (value) => value });
	return { ...actual, editorInfoField, Notice: class { constructor(message: string) { notices.push(message); } } };
});
const spentSteps = vi.hoisted(() => new WeakSet<object>());
vi.mock("./InkHistory", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./InkHistory")>();
	return { ...actual, reportSpentStep: (tr: Transaction) => { spentSteps.add(tr); actual.reportSpentStep(tr); } };
});
vi.mock("../commands/LassoLinkPicker", () => ({
	pickLinkTarget: () => new Promise((resolve) => void picks.open.push({ resolve })),
}));

import { TFile, editorInfoField } from "obsidian";
import { InkOverlayPlugin } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { inlineInk } from "./InkOverlayRegistry";
import type { InlineInkHost } from "./InlineInkStore";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage, serializePage, type ImageData, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { StrokeIndex } from "../ink/StrokeIndex";
import { SelectionModel } from "../objects/SelectionModel";
import { isOpaqueAttachment, targetsNote, type AttachmentData } from "./InkAttachments";
import { isRide, shownImages, tie } from "../images/NoteImageFollow";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

const CW = 14, LH = 40, FH = 26, COLS = 30;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
const ROOMY = "short line", LINK = "[[Target]]";
const DOC = [ROOMY, "", "", "other words", "", "", "", "last words"];
const TARGET = Object.assign(Object.create(TFile.prototype), { path: "Target.md", name: "Target.md", basename: "Target", extension: "md" }) as TFile;

type Measure = { key?: unknown; read: () => unknown; write: (m: unknown) => void };
type Pt = { x: number; y: number };

function rowsOf(text: string): { start: number; end: number }[] {
	const rows: { start: number; end: number }[] = [];
	let start = 0;
	for (const m of text.matchAll(/\S+\s*/g)) {
		const at = m.index!, len = m[0].trimEnd().length;
		if (at > start && at - start + len > COLS) {
			rows.push({ start, end: at });
			start = at;
		}
	}
	rows.push({ start, end: text.length });
	return rows;
}

function dash(id: string, x: number, y: number): InkStroke {
	const points = Array.from({ length: 11 }, (_, i) => ({ x: x + 10 * i, y, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}
const picture = (id: string, n: number, x = 200): ImageData => ({ id, x, y: (n - 1) * LH + 4, width: 160, height: 32, z: 1 });
const onPicture = (id: string, n: number, x = 220, dy = 20) => dash(id, x, (n - 1) * LH + dy);

let disk: FakeAdapter, pages: PageStore, sequence = 0;
let here: unknown = null;
const pageOf = (path: string) => `page-${path.replace(/\.md$/, "")}`;
const fileOf = (path: string) => `.handwriting/${pageOf(path)}.json`;

async function note(strokes: InkStroke[], images: ImageData[]): Promise<string> {
	const path = `held${sequence++}.md`;
	const page: PageData = { ...emptyPage(pageOf(path)), surface: "inline", strokes, images };
	disk.externalWrite(fileOf(path), serializePage(page));
	await inlineInk.ensureLoaded(path);
	premise(inlineInk.strokes(path).map((s) => s.id), strokes.map((s) => s.id), "the note opened with its ink");
	return path;
}

function pane(path: string, lines: string[]) {
	const rec = inlineInk.record(path), self = {};
	here = self;
	const file = Object.assign(Object.create(TFile.prototype), { path, name: path, basename: path.replace(/\.md$/, ""), extension: "md" }) as TFile;
	const app = {
		workspace: { openLinkText: vi.fn(), getActiveFile: () => file },
		fileManager: { generateMarkdownLink: (f: TFile) => `[[${f.basename}]]` },
		vault: { getAbstractFileByPath: () => null, getMarkdownFiles: () => [file, TARGET] },
		metadataCache: { getFirstLinkpathDest: () => null },
	};
	let state = EditorState.create({
		doc: lines.join("\n"),
		extensions: [history(), inkHistorySupport(), editorInfoField.init(() => ({ app, file, editor: {} }) as never)],
	});
	const rowsAt = (n: number) => rowsOf(state.doc.line(n).text);
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += rowsAt(i).length * LH;
		return top;
	};
	const blockOf = (n: number) => {
		const line = state.doc.line(n), top = topOf(n), height = rowsAt(n).length * LH;
		return { from: line.from, to: line.to, top, bottom: top + height, height, type: BlockType.Text };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout, () => here === self);
	anchors.setSignature(SIG);
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel();
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const queue: Measure[] = [];
	const noop = () => {};
	let spent = false;
	const dispatch = (...input: (Transaction | TransactionSpec)[]) => {
		const first = input[0];
		const tr = first instanceof Transaction ? first : state.update(...(input as TransactionSpec[]));
		const startState = state;
		state = tr.state;
		const update = { changes: tr.changes, startState, state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate;
		if (tr.effects.some((e) => e.is(inkEffect)) && !tr.annotation(inkApplied)) {
			overlay.updateInner(update);
			spent = spentSteps.has(tr) && !tr.docChanged;
		}
		if (tr.docChanged) {
			overlay.followDocChanged(path, update);
			overlay.requestFollowMeasure();
		}
	};
	const win = { requestAnimationFrame: () => 1, cancelAnimationFrame: noop, setTimeout: () => 1, clearTimeout: noop, navigator: {} };
	const view = {
		scaleX: 1, scaleY: 1, defaultLineHeight: LH,
		get state() { return state; },
		get viewport() { return { from: 0, to: state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n <= state.doc.lines; n++) if (h < blockOf(n).bottom || n === state.doc.lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const line = state.doc.lineAt(pos), o = pos - line.from, rows = rowsAt(line.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = (o - rows[r]!.start) * CW, top = topOf(line.number) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: Measure) => {
			const i = req.key === undefined ? -1 : queue.findIndex((q) => q.key === req.key);
			if (i >= 0) queue[i] = req;
			else queue.push(req);
		},
		dispatch,
		get hasFocus() { return here === self; },
		focus: noop,
		dom: { isConnected: true, ownerDocument: { defaultView: win } },
	};
	Object.assign(overlay, {
		lineAnchorState: anchors, view, selection,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: SIG.width, bottom: 900, width: SIG.width, height: 900 }) },
		inkInputPanX: () => 0, inkInputPanY: () => 0, pinchScaleNow: 1, pinchRefScale: null, pinchPreview: false,
		cssScale: 1, scale: 1, fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		filePath: () => path,
		endLiveGestureForHistory: noop, scheduleRepaint: noop, repaintPath: noop, redrawSelectionUI: noop, lineAnchorsMoved: noop,
		armLineAnchorPass: noop, adoptStoredFontRef: noop, currentIndexes: () => [], frontierCache: { invalidate: noop }, spaceSnapshot: null,
		lineAnchorPassTimer: 0, lineDrawnAt: 0, frame: { end: noop, begin: noop, locked: false }, damage: { addRect: noop, addAll: noop },
		refreshStrip: noop, dropExtentBuild: noop, updateExtent: noop, band: null, mobileTools: null, emptyNoticeGate: { claim: noop, forget: noop, forgetAll: noop },
		strokeIndex: new StrokeIndex(), indexDirty: true, erased: [], eraseFrom: [], erasePieces: new Set<string>(), eraseWhole: false,
		dragFrom: null, dragTotal: null, dragBox: null, dragIds: [], mode: "ink",
		ownsMarkdownEditorRoot: () => false, unmount: noop, retryCanvasOffReset: noop, releaseHeldFontRef: () => 1, replayDeferredResize: noop, stopFrameTicker: noop, hideEraserCursor: noop,
	});
	const flush = async () => {
		for (let i = 0; i < 6; i++) {
			overlay.attachedGroups(path);
			for (let round = 0; round < 10 && queue.length > 0; round++) {
				const now = queue.splice(0), reads = now.map((q) => q.read());
				now.forEach((q, k) => q.write(reads[k]));
			}
			for (let tick = 0; tick < 20; tick++) await Promise.resolve();
		}
	};
	const act = async <T>(run: () => T | Promise<T>): Promise<T> => {
		here = self;
		await flush();
		const out = await run();
		await flush();
		return out;
	};
	const shownStroke = (s: InkStroke): InkStroke => {
		overlay.attachedGroups(path);
		return anchors.shownOf(s);
	};
	const list = () => inlineInk.attachments(path);
	const key = (cmd: typeof undo): Promise<boolean> => act(async () => {
		for (let i = 0; i < 40; i++) {
			spent = false;
			const ran = cmd({ state, dispatch });
			await flush();
			if (!ran) return false;
			if (!spent) return true;
		}
		throw new Error("the key press never ended");
	});
	return {
		path, rec, list,
		ids: () => inlineInk.strokes(path).map((s) => s.id),
		at: (id: string): Pt | null => {
			const mine = inlineInk.strokes(path).filter((s) => s.id === id);
			if (mine.length !== 1) return null;
			const p = shownStroke(mine[0]!).points[0]!;
			return { x: p.x, y: p.y };
		},
		box: (s: InkStroke) => shownStroke(s).bbox,
		pictures: () => shownImages(inlineInk.images(path), list(), anchors.follow).map((i) => ({ id: i.id, x: i.x, y: i.y, w: i.width, h: i.height })),
		text: () => state.doc.toString(),
		line: (n: number) => state.doc.line(n).text,
		undo: () => key(undo),
		redo: () => key(redo),
		link: (ids: string[]) => act(async () => {
			selection.selectExactly(ids);
			const p = overlay.linkSelected();
			if (!p) return null;
			await flush();
			picks.open.shift()!.resolve(TARGET);
			await flush();
			return await p;
		}),
		attach: (ids: string[], images: string[] = []) => act(() => {
			selection.selectExactly(ids, images);
			return overlay.attachSelected();
		}),
		detach: (ids: string[], images: string[] = []) => act(() => {
			selection.selectExactly(ids, images);
			return overlay.detachSelected();
		}),
		del: (ids: string[], images: string[] = []) => act(() => {
			selection.selectExactly(ids, images);
			return overlay.deleteSelectedInk().kind as string;
		}),
	};
}
type Pane = ReturnType<typeof pane>;

function owners(list: readonly AttachmentData[], id: string): string[] {
	const out: string[] = [];
	for (const a of list) {
		if (!isOpaqueAttachment(a)) {
			if (a.strokeIds.includes(id)) out.push(targetsNote(a) ? "link" : "line");
			continue;
		}
		const t = tie(a);
		if (t && isRide(t) && t.strokeIds.includes(id)) out.push(t.target.image === "" ? "let go" : `picture ${t.target.image}`);
	}
	return out;
}

const round = (n: number) => Math.round(n * 1e4) / 1e4;
function state(r: Pane) {
	const live = new Set(r.ids());
	return {
		lines: r.list().flatMap((a) => (isOpaqueAttachment(a) ? [] : [a.strokeIds.filter((id) => live.has(id)).sort().join("+")])).filter((g) => g !== "").sort(),
		text: r.text(),
		ink: r.rec.strokes.map((s) => {
			const b = r.box(s);
			return { id: s.id, x: round(b.x), y: round(b.y), w: round(b.width), h: round(b.height), owners: owners(r.list(), s.id) };
		}),
		pictures: r.pictures(),
	};
}

const premise = (got: unknown, want: unknown, what: string): void => expect(got, `premise: ${what}`).toEqual(want);
type Step = [name: string, run: (r: Pane) => Promise<unknown>];
async function walk(r: Pane, steps: Step[]): Promise<void> {
	const stops = [state(r)];
	for (const [name, run] of steps) {
		await run(r);
		stops.push(state(r));
		premise(JSON.stringify(stops.at(-1)) === JSON.stringify(stops.at(-2)), false, `${name} changed the note`);
		premise(stops.at(-1)!.ink.filter((s) => s.owners.length > 1), [], `one owner a stroke after ${name}`);
	}
	for (let i = steps.length - 1; i >= 0; i--) {
		await r.undo();
		expect(state(r), `one Undo of ${steps[i]![0]}`).toEqual(stops[i]);
	}
	for (let i = 0; i < steps.length; i++) {
		await r.redo();
		expect(state(r), `one Redo of ${steps[i]![0]}`).toEqual(stops[i + 1]);
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	notices.length = 0;
	picks.open.length = 0;
	disk = new FakeAdapter();
	pages = new PageStore({ vault: { adapter: disk } });
	const host: InlineInkHost = {
		readPageId: pageOf,
		claimId: async (path) => ({ pageId: pageOf(path) }),
		loadSidecar: (id) => pages.load(id),
		scheduleSidecar: (id, page) => pages.schedule(id, page),
		scheduleSidecarNow: (id, page) => pages.saveNow(id, page),
		sidecarLanded: (page) => pages.hasLanded(page),
		prepareExternalAdoption: (id, outgoing) => pages.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared) => pages.acceptExternalAdoption(prepared),
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
});
afterEach(async () => {
	await vi.advanceTimersByTimeAsync(4000);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("no Undo or Redo gives a stroke a second owner", () => {
	const two = async (): Promise<[Pane, Pane]> => {
		const a = pane(await note([onPicture("s", 1), dash("t", 20, 20)], [picture("P", 1)]), DOC);
		return [a, pane(a.path, DOC)];
	};
	it("a link undone, the ink attached to a picture in the other pane, one Redo: the link's words are back and the picture keeps the ink", async () => {
		const [a, b] = await two();
		premise(await a.link(["s"]), "linked", "the link took");
		await a.undo();
		premise(await b.attach(["s"], ["P"]), true, "Attach took");
		await a.redo();
		expect.soft(a.line(1)).toBe(`${ROOMY} ${LINK}`);
		expect(owners(a.list(), "s")).toEqual(["picture P"]);
	});
	it("the same, then the ink deleted and one Undo: the ink is back", async () => {
		const [a, b] = await two(), at = a.at("s");
		await a.link(["s"]);
		await a.undo();
		await b.attach(["s"], ["P"]);
		await a.redo();
		premise(await a.del(["s"]), "deleted", "the ink went");
		await a.undo();
		expect(a.at("s")).toEqual(at);
	});
	it("an Attach to a line undone, the ink attached to a picture in the other pane, one Redo: the picture keeps the ink", async () => {
		const [a, b] = await two();
		premise(await a.attach(["s"]), true, "Attach took");
		await a.undo();
		premise(owners(a.list(), "s"), [], "Undo let the ink go");
		await b.attach(["s"], ["P"]);
		await a.redo();
		expect(owners(a.list(), "s")).toEqual(["picture P"]);
	});
	it("a Detach from a line, the ink attached to a picture in the other pane, one Undo: the picture keeps the ink", async () => {
		const [a, b] = await two();
		await a.attach(["s"]);
		premise(await a.detach(["s"]), true, "Detach took");
		await b.attach(["s"], ["P"]);
		await a.undo();
		expect(owners(a.list(), "s")).toEqual(["picture P"]);
	});
	it("an Attach to a line undone, the ink attached to a line in the other pane, one Redo: one line holds the ink", async () => {
		const [a, b] = await two();
		await a.attach(["s"]);
		await a.undo();
		premise(await b.attach(["s"]), true, "Attach took");
		await a.redo();
		expect(owners(a.list(), "s")).toEqual(["line"]);
	});
	it("control: an Attach to a picture undone, the ink attached to a line in the other pane, one Redo: the line keeps the ink", async () => {
		const [a, b] = await two();
		premise(await a.attach(["s"], ["P"]), true, "Attach took");
		await a.undo();
		premise(await b.attach(["s"]), true, "Attach took");
		await a.redo();
		expect(owners(a.list(), "s")).toEqual(["line"]);
	});
	it("control: two groups made one by Attach, back and forth", async () => {
		const [a] = await two();
		await walk(a, [["attach s", (r) => r.attach(["s"])], ["attach t", (r) => r.attach(["t"])], ["attach both", (r) => r.attach(["s", "t"])], ["detach both", (r) => r.detach(["s", "t"])]]);
	});
	it("control: attached, detached and linked with nothing changed since, back and forth", async () => {
		const [a] = await two();
		await walk(a, [["attach to the picture", (r) => r.attach(["s"], ["P"])], ["attach to the line", (r) => r.attach(["s"])], ["detach", (r) => r.detach(["s"])], ["link", (r) => r.link(["s"])]]);
	});
});
