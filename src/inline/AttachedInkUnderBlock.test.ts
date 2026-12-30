import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { BlockType, EditorView } from "@codemirror/view";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "block-ink.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");

const { LineAnchors } = await import("./LineAnchor");
const { InkOverlayPlugin, inlineInk } = await import("./InkOverlay");
const { computeBBox } = await import("../ink/Stroke");
const { bumpInkRevision } = await import("../ink/StrokeRev");
const { emptyPage, parsePage, serializePage } = await import("../model/PageData");
const { shownStrokes } = await import("./EmbedInkLines");
const { measureSpans } = await import("./EmbedInkMeasure");
const { blockEmbedField, dropPlaced, placeDraft } = await import("../blocks/BlockEmbedExtension");
const { newBlockPage } = await import("../blocks/BlockMake");
const { BLOCK_PICTURE_ATTR } = await import("../blocks/BlockPlaceRead");
const { FDoc, FEl } = await import("./tableWidgetDom.testutil");
const { paragraphEl, readOnlyView } = await import("./readOnlyTableDom.testutil");
type InkStroke = import("../ink/Stroke").InkStroke;
type LineLayout = import("./LineAnchor").LineLayout;
type AttachmentRecord = import("./InkAttachments").AttachmentRecord;
type PageData = import("../model/PageData").PageData;
type ParseResult = import("../model/PageData").ParseResult;

const SIG = { width: 892, fontPx: 26, charWidth: 14 };
const PX = 0.5;
const LINE_PX = 20;
const BLOCK_PX = 160;
const NOTE_ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const BLOCK_ID = `${NOTE_ID}.block1`;
const LINES = 8;

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

const onLine = (n: number): number => ((n - 1) * LINE_PX + 2) / PX - 4;

const overlayPaths = new Set<string>();
afterEach(() => {
	for (const p of overlayPaths) inlineInk.handleDelete(p);
	overlayPaths.clear();
});

function placedWidgets(state: EditorState): { pos: number; widget: { pageId: string } }[] {
	const out: { pos: number; widget: { pageId: string } }[] = [];
	for (const src of state.facet(EditorView.decorations)) {
		if (typeof src === "function") continue;
		for (const it = src.iter(); it.value; it.next()) {
			const spec = it.value.spec as { block?: boolean; widget?: { pageId?: string } };
			if (it.from === it.to && spec.block && typeof spec.widget?.pageId === "string") out.push({ pos: it.from, widget: spec.widget as { pageId: string } });
		}
	}
	return out;
}

interface Surface {
	a: InstanceType<typeof LineAnchors>;
	path: string;
	view: { state: EditorState };
	strokes(): readonly InkStroke[];
	ink(id: string): InkStroke;
	dy(id: string): number;
	shownY(id: string): number;
	effect(effects: StateEffect<unknown>[], px?: number): void;
	measure(px?: number): void;
	type(n: number, text: string): void;
	saved(): string;
	draw(id: string, y: number): InkStroke;
}

async function surface(path: string, ink: InkStroke[], opts: { places?: { pageId: string; from: number }[]; blockPx?: number; blank?: (n: number) => boolean } = {}): Promise<Surface> {
	overlayPaths.add(path);
	const pageId = `${path}-id`;
	const blockPage: PageData = newBlockPage(BLOCK_ID, { width: 600, rowPx: 24 });
	inlineInk.attachHost({
		readPageId: (p: string) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes.push(...ink.map((s) => structuredClone(s)));
			return { data: page, recovered: false };
		},
		scheduleSidecar() {},
		scheduleSidecarNow: async () => {},
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(path);
	const places = opts.places ?? [];
	const host = {
		noteFor: (noteId: string) => (noteId === NOTE_ID ? "block-ink.md" : null),
		resolveSvg: (link: string) => link,
		rowPx: () => 24,
		places: { read: () => ({ places, twice: [], unplaced: [] }), picture: () => null, onChange: () => () => {} },
	};
	const field = blockEmbedField(host as never, { peek: () => null, pageOf: (id: string) => (id === BLOCK_ID ? blockPage : null) });
	const extensions: Extension[] = [editorInfoField as unknown as Extension, editorLivePreviewField as unknown as Extension, field];
	const text = [...Array.from({ length: LINES }, (_, i) => (opts.blank?.(i + 1) ? "" : `line ${i + 1} words`)), ""].join("\n");
	const view = {
		state: EditorState.create({ doc: text, extensions }),
		viewport: { from: 0, to: text.length },
		defaultLineHeight: LINE_PX,
		defaultCharacterWidth: 9,
		scaleY: PX,
		documentTop: 0,
		inView: true,
		requestMeasure: (m: unknown) => void asked.add(m),
		domAtPos: (pos: number) => ({ node: lineEls[view.state.doc.lineAt(pos).number - 1]!, offset: 0 }),
		lineBlockAt: (pos: number) => lineBlock(pos),
		contentDOM: null as unknown as object,
		dom: { ownerDocument: { visibilityState: "visible", defaultView: { setTimeout: vi.fn(() => 1), clearTimeout: () => undefined, requestAnimationFrame: () => 1 } } },
	};
	const widgetPx = new Map<string, number>([[BLOCK_ID, opts.blockPx ?? BLOCK_PX]]);
	const widgetsOn = (n: number) => {
		const from = view.state.doc.line(n).from;
		return placedWidgets(view.state).filter((w) => w.pos === from);
	};
	const blockOn = (n: number) => widgetsOn(n).reduce((h, w) => h + (widgetPx.get(w.widget.pageId) ?? 0), 0);
	const topOf = (n: number) => {
		let t = 0;
		for (let k = 1; k < n; k++) t += LINE_PX + blockOn(k);
		return t;
	};
	const lineBlock = (pos: number) => {
		const doc = view.state.doc, line = doc.lineAt(pos), n = line.number, top = topOf(n), b = blockOn(n);
		if (b === 0) return { from: line.from, to: line.to, top, height: LINE_PX, bottom: top + LINE_PX, type: BlockType.Text };
		let at = top;
		const parts: object[] = widgetsOn(n).map((w) => {
			const h = widgetPx.get(w.widget.pageId) ?? 0, part = { from: line.from, to: line.from, top: at, height: h, bottom: at + h, type: BlockType.WidgetBefore, widget: w.widget };
			at += h;
			return part;
		});
		parts.push({ from: line.from, to: line.to, top: at, height: LINE_PX, bottom: at + LINE_PX, type: BlockType.Text, widget: null });
		return { from: line.from, to: line.to, top, height: b + LINE_PX, bottom: top + b + LINE_PX, type: parts };
	};
	const content = {
		get childNodes() { return lineEls; },
		getBoundingClientRect: () => ({ top: 0, left: 0, width: 900 * PX, height: 4000 * PX, right: 900 * PX, bottom: 4000 * PX }),
		offsetWidth: 900,
		offsetHeight: 4000,
	};
	view.contentDOM = content;
	const lineEls = Array.from({ length: LINES + 8 }, (_, i) => ({
		nodeType: 1,
		parentNode: content,
		classList: { contains: (c: string) => c === "cm-line" },
		getBoundingClientRect: () => {
			const t = topOf(i + 1) + blockOn(i + 1);
			return { top: t, bottom: t + LINE_PX, left: 0, right: 900 * PX, width: 900 * PX, height: LINE_PX };
		},
	}));
	const asked = new Set<unknown>();
	let windowAsked = false;
	const lineWindowMeasure = { key: {}, read: () => null, write: () => void overlay.lineAnchors.closeWindow(path, inlineInk.strokes(path)) };
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	const a = new LineAnchors(() => overlay.lineLayout() as LineLayout | null);
	Object.assign(overlay, {
		filePath: () => path, view, lineAnchorState: a, lineAnchorPassTimer: 0, lineDrawnAt: 0, lineWindowMeasure, lineAnchorsMoved: () => undefined,
		fontZoom: 1, pinchScaleNow: 1, cssScale: PX, contentStyle: undefined, container: undefined,
	});
	a.setSignature(SIG);
	const src = () => inlineInk.strokes(path);
	a.tracks(path, src());
	a.drawn(1, view.state.doc.lines);
	a.drawn(1, view.state.doc.lines, true, true);
	const byId = (id: string) => src().find((s) => s.id === id)!;
	for (const s of src()) if (!s.lineAnchor) a.anchorNew(path, s);
	bumpInkRevision();
	type Tr = { effects?: unknown[] };
	const update = (flags: { heightChanged?: boolean; geometryChanged?: boolean; docChanged?: boolean; selectionSet?: boolean }, trs: Tr[], extra: object = {}): void =>
		overlay.updateLineAnchors({ docChanged: false, viewportChanged: false, heightChanged: false, geometryChanged: false, selectionSet: false, ...flags,
			transactions: trs.map((t) => ({ docChanged: !!flags.docChanged, effects: t.effects ?? [], reconfigured: false })),
			state: view.state, startState: view.state, ...extra });
	const boxRead = () => {
		const reqs = [...asked];
		asked.clear();
		for (const m of reqs) {
			if (m === lineWindowMeasure) windowAsked = true;
			else (m as { read(): unknown; write(v: unknown): void }).write((m as { read(): unknown }).read());
		}
		if (windowAsked) {
			windowAsked = false;
			lineWindowMeasure.write();
		}
	};
	return {
		a, path, view,
		strokes: src,
		ink: byId,
		dy: (id) => a.dyOf(byId(id)),
		shownY: (id) => a.shownOf(byId(id)).bbox.y,
		effect: (effects, px) => {
			if (px !== undefined) widgetPx.set(BLOCK_ID, px);
			const was = view.state;
			view.state = was.update({ effects }).state;
			update(px !== undefined ? { heightChanged: true, geometryChanged: true } : {}, [{ effects }]);
		},
		measure: (px) => {
			if (px !== undefined) widgetPx.set(BLOCK_ID, px);
			update({ heightChanged: true, geometryChanged: true }, []);
			boxRead();
		},
		type: (n, text) => {
			const startState = view.state, at = startState.doc.line(n).from;
			const tr = startState.update({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
			view.state = tr.state;
			view.viewport = { from: 0, to: tr.state.doc.length };
			update({ docChanged: true, geometryChanged: true, selectionSet: true }, [{}], { changes: tr.changes, startState });
		},
		saved: () => {
			a.fold();
			const page = emptyPage(pageId);
			page.surface = "inline";
			page.strokes.push(...src());
			return serializePage(page);
		},
		draw: (id, y) => {
			const s = strokeAt(id, 100, y);
			a.anchorNew(path, s);
			inlineInk.commitGesture(path, [s]);
			return byId(id);
		},
	};
}

const insertAt = (o: Surface, n: number): StateEffect<unknown> =>
	placeDraft.of({ pageId: BLOCK_ID, from: o.view.state.doc.line(n).from, page: newBlockPage(BLOCK_ID, { width: 600, rowPx: 24 }), draft: true });

const LINE = LINE_PX / PX, BLOCK = BLOCK_PX / PX;
const NOTE_LINES = [...Array.from({ length: LINES }, (_, i) => `line ${i + 1} words`), ""];
const REST = strokeAt("rest", 100, onLine(1)).bbox.y;

function pictureView(kind: "reading" | "embed" | "print", at: number, pic: number) {
	const doc = new FDoc();
	const sections = NOTE_LINES.slice(0, LINES).map((text, i) => {
		const own = i === at - 1 ? pic : 0, top = i * LINE + (i > at - 1 ? pic : 0);
		return { lineStart: i, lineEnd: i, type: "paragraph", el: paragraphEl(doc, text, 0, top + own, LINE, 10, 20), top, height: LINE + own };
	});
	const v = readOnlyView(doc, kind, NOTE_LINES.slice(0, LINES), sections);
	if (pic > 0) {
		const block = v.blocks[at - 1]!, s = sections[at - 1]!, holder = new FEl("div", "handwriting-block-picture", doc);
		holder.attrs[BLOCK_PICTURE_ATTR] = BLOCK_ID;
		holder.rect = { left: 0, top: s.top, right: 600, bottom: s.top + pic, width: 600, height: pic, x: 0, y: s.top };
		holder.parentNode = block;
		Object.defineProperty(holder, "nextElementSibling", { get: () => block.children[block.children.indexOf(holder) + 1] ?? null });
		block.childNodes.unshift(holder);
	}
	return v;
}

function groupOn(o: Surface, n: number, id = "m", group = "g1"): { rec: AttachmentRecord; read(seen: boolean): void } {
	const view = o.view as unknown as { state: EditorState; lineBlockAt(pos: number): { top: number; bottom: number } };
	const from = (): number => view.state.doc.line(n).from, wordY = () => (view.lineBlockAt(from()).bottom - LINE_PX) / PX;
	const m = o.ink(id), rec = {
		v: 1, id: group, strokeIds: [id], target: { kind: "range", from: from(), to: from() + 4, text: "line", before: "", after: "" }, ref: { x: 100, y: wordY() },
		layout: { width: SIG.width, font: SIG.fontPx }, probe: { id, x: 100, y: m.points[0]!.y }, shown: { dx: 0, dy: 0 },
	} as unknown as AttachmentRecord;
	const { follow } = o.a;
	return {
		rec,
		read: (seen) => {
			const before = follow.snapshot();
			const got = follow.measure({ inView: () => seen, refAt: () => ({ x: 100, y: wordY() }), blockTop: (pos: number) => view.lineBlockAt(pos).top });
			if (got.changed) o.a.retakeMembers(o.path, o.strokes(), before);
		},
	};
}

function attach(o: Surface, n: number): ReturnType<typeof groupOn> {
	const g = groupOn(o, n);
	inlineInk.setAttachments(o.path, [g.rec], false);
	o.a.follow.setList(inlineInk.attachments(o.path));
	g.read(true);
	o.a.retake(o.path, [o.ink("m")], [0], o.strokes());
	return g;
}

function offWord(o: Surface, n: number, kind: "reading" | "embed" | "print", at: number, pic: number): number {
	const s = parsePage(o.saved(), "x").data.strokes.find((t) => t.id === "m")!, v = pictureView(kind, at, pic);
	const rec = { v: 1, id: "g1", strokeIds: ["m"], target: { kind: "range", from: 0, to: 4, text: "line", before: "", after: "" }, ref: { x: 100, y: 0 }, layout: { width: SIG.width, font: SIG.fontPx }, probe: { id: "m", x: 100, y: 0 }, shown: { dx: 0, dy: 0 } } as unknown as AttachmentRecord;
	const [shown] = shownStrokes([s], measureSpans(v.root, v.held), 1, SIG, [rec]);
	return Math.round((shown!.bbox.y - ((n - 1) * LINE + (n >= at ? pic : 0)) - REST) * 100) / 100;
}

const KINDS = ["reading", "embed", "print"] as const;
const PICTURES = [BLOCK, BLOCK * 0.947, BLOCK / 2, 0];

describe("ink attached to a word below a block is on its word in the read-only views, at any height of the picture there", () => {
	it.each(KINDS)("%s: written and attached with the block in, on a line below it and on the block's own line", async (kind) => {
		for (const n of [7, 3]) {
			const o = await surface(`under-${kind}-${n}.md`, [strokeAt("other", 100, onLine(1))]);
			o.effect([insertAt(o, 3)], BLOCK_PX);
			o.measure();
			o.draw("m", onLine(n) + BLOCK);
			attach(o, n);
			expect(PICTURES.map((pic) => offWord(o, n, kind, 3, pic)), `line ${n}`).toEqual(PICTURES.map(() => 0));
		}
	});

	it.each(KINDS)("%s: attached before the block went in, the word on screen then or off it", async (kind) => {
		for (const seen of [true, false]) for (const n of [7, 3]) {
			const o = await surface(`before-${kind}-${seen}-${n}.md`, [strokeAt("m", 100, onLine(n))]), g = attach(o, n);
			o.effect([insertAt(o, 3)], BLOCK_PX);
			o.measure();
			o.a.follow.layoutChanged();
			g.read(seen);
			if (seen) expect(o.a.follow.groupOffset("g1"), "in the editor it rides its word").toEqual({ dx: 0, dy: BLOCK });
			expect(PICTURES.map((pic) => offWord(o, n, kind, 3, pic)), `line ${n}, seen ${seen}`).toEqual(PICTURES.map(() => 0));
		}
	});

	it("the block growing, and going out again, leaves it on its word", async () => {
		const o = await surface("grow.md", [strokeAt("m", 100, onLine(7))]), g = attach(o, 7);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		const step = (px?: number): void => {
			o.measure(px);
			o.a.follow.layoutChanged();
			g.read(true);
		};
		step(BLOCK_PX + 48);
		expect(o.a.follow.groupOffset("g1")).toEqual({ dx: 0, dy: BLOCK + 48 / PX });
		expect(offWord(o, 7, "reading", 3, 300)).toBe(0);
		o.effect([dropPlaced.of(BLOCK_ID)]);
		step();
		expect(o.a.follow.groupOffset("g1")).toEqual({ dx: 0, dy: 0 });
		expect(offWord(o, 7, "reading", 3, 0)).toBe(0);
	});

	it("text typed on its line under the block leaves it on its word", async () => {
		const o = await surface("typed.md", [strokeAt("other", 100, onLine(1))]);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		o.draw("m", onLine(7) + BLOCK);
		attach(o, 7);
		o.type(8, "more ");
		o.type(7, "more ");
		const a = parsePage(o.saved(), "x").data.strokes.find((t) => t.id === "m")!.lineAnchor!;
		expect([a.line, a.top]).toEqual([7, 6 * LINE + BLOCK]);
	});
});

describe("a word the pen paused in, two pieces, on the blank lines between two lines of words", () => {
	const blank = (n: number): boolean => n > 1 && n < 7;
	const word = async (path: string, first: boolean, lines: readonly [number, number]) => {
		const o = await surface(path, [strokeAt("other", 300, onLine(1))], { blank }), y = onLine(4);
		if (first) {
			o.effect([insertAt(o, 3)], BLOCK_PX);
			o.measure();
		}
		o.draw("a", y);
		o.draw("b", y + 20);
		const groups = [groupOn(o, lines[0], "a", "ga"), groupOn(o, lines[1], "b", "gb")];
		const view = o.view as unknown as { state: EditorState; lineBlockAt(pos: number): { top: number; bottom: number } };
		inlineInk.setAttachments(o.path, groups.map((g) => g.rec), false);
		const { follow } = o.a, read = (): void => {
			const before = follow.snapshot();
			follow.layoutChanged();
			const got = follow.measure({ inView: () => true, refAt: (pos) => ({ x: 100, y: (view.lineBlockAt(pos).bottom - LINE_PX) / PX }), blockTop: (pos) => view.lineBlockAt(pos).top });
			if (got.changed) o.a.retakeMembers(o.path, o.strokes(), before);
		};
		follow.setList(inlineInk.attachments(o.path));
		read();
		o.a.retake(o.path, [o.ink("a"), o.ink("b")], [0, 0], o.strokes());
		const at = [o.shownY("a"), o.shownY("b")];
		return { o, read, gone: () => [o.shownY("a") - at[0]!, o.shownY("b") - at[1]!] };
	};
	it("both tied to the words over the block: the word stays whole, where it is, whatever the block does", async () => {
		for (const first of [false, true]) {
			const { o, read, gone } = await word(`whole-${first}.md`, first, [1, 1]);
			if (!first) o.effect([insertAt(o, 3)], BLOCK_PX);
			for (const px of [BLOCK_PX, BLOCK_PX + 48]) {
				o.measure(px);
				read();
				expect(gone(), `${first} ${px}`).toEqual([0, 0]);
			}
			o.effect([dropPlaced.of(BLOCK_ID)]);
			o.measure();
			read();
			expect(gone(), `${first}, taken out`).toEqual([0, 0]);
		}
	});
	it("one tied to the words over the block and one to the words under it: the editor takes that one down and up with its words", async () => {
		const { o, read, gone } = await word("apart.md", false, [1, 7]);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		read();
		expect(gone(), "the block put in between").toEqual([0, BLOCK]);
		o.measure(BLOCK_PX + 48);
		read();
		expect(gone(), "made taller").toEqual([0, BLOCK + 48 / PX]);
		o.effect([dropPlaced.of(BLOCK_ID)]);
		o.measure();
		read();
		expect(gone(), "taken out").toEqual([0, 0]);
	});
	it("the same, written over a block that was there first", async () => {
		const { o, read, gone } = await word("apart-first.md", true, [1, 7]);
		o.measure(BLOCK_PX + 48);
		read();
		expect(gone(), "made taller").toEqual([0, 48 / PX]);
		o.effect([dropPlaced.of(BLOCK_ID)]);
		o.measure();
		read();
		expect(gone(), "taken out").toEqual([0, -BLOCK]);
	});
});

describe("free ink beside it holds still, and its anchor leaves the block out", () => {
	it("a stroke's anchor by what the stroke is: free, attached, free again", async () => {
		const o = await surface("turns.md", [strokeAt("other", 100, onLine(1))]);
		o.effect([insertAt(o, 3)], BLOCK_PX);
		o.measure();
		o.draw("m", onLine(7) + BLOCK);
		const top = (): number => o.ink("m").lineAnchor!.top;
		expect(top(), "free").toBe(6 * LINE);
		attach(o, 7);
		expect(top(), "attached").toBe(6 * LINE + BLOCK);
		inlineInk.setAttachments(o.path, [], false);
		o.a.follow.setList(inlineInk.attachments(o.path));
		o.a.retake(o.path, [o.ink("m")], [0], o.strokes());
		expect(top(), "free again").toBe(6 * LINE);
		expect([o.dy("m"), o.dy("other")]).toEqual([0, 0]);
	});
});
