import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { InkStroke } from "../ink/Stroke";
import type { InlineInkHost } from "./InlineInkStore";

const notices = vi.hoisted((): string[] => []);
vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	class Notice {
		constructor(text: string) {
			notices.push(text);
		}
	}
	return { ...(await importOriginal<object>()), Notice, editorInfoField: field({ file: { path: "space-blocks.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");
const { InkOverlayPlugin, inlineInk } = await import("./InkOverlay");
const { blockEmbedField, placeDraft } = await import("../blocks/BlockEmbedExtension");
const { newBlockPage } = await import("../blocks/BlockMake");

const ROW = 24;
const BLOCK = 120;
const NOTE_ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	notices.length = 0;
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2,
		points: [{ x: 300, y, pressure: 0.5, t: 0 }, { x: 320, y: y + 8, pressure: 0.5, t: 8 }],
		bbox: { x: 300, y, width: 20, height: 8 }, createdAt: 1,
	} as InkStroke;
}

interface Row { from: number; to: number; top: number; text: number; under: number; bottom: number; el: object }

function blocksOf(state: EditorState): { pos: number; after: boolean }[] {
	const out: { pos: number; after: boolean }[] = [];
	for (const set of state.facet(EditorView.decorations)) {
		if (typeof set === "function") continue;
		for (const it = set.iter(); it.value; it.next()) out.push({ pos: it.from, after: (it.value.spec as { side: number }).side > 0 });
	}
	return out;
}

function layout(state: EditorState, hidden: number): Row[] {
	const blocks = blocksOf(state), rows: Row[] = [];
	let top = 0;
	for (let n = 1; n <= state.doc.lines; n++) {
		const line = state.doc.line(n);
		const text = top + BLOCK * blocks.filter((b) => !b.after && b.pos === line.from).length;
		const under = text + (n > hidden ? ROW : 0), bottom = under + BLOCK * blocks.filter((b) => b.after && n === state.doc.lines).length;
		const el = { nodeType: 1, closest(sel: string) { return sel === ".cm-line" ? this : null; }, getBoundingClientRect: () => ({ top: text, left: 0 }) };
		rows.push({ from: line.from, to: line.to, top, text, under, bottom, el });
		top = bottom;
	}
	return rows;
}

async function note(text: string, at: number[], ink: Record<string, number>, hidden = 0) {
	const path = `space-blocks-${++serial}.md`;
	paths.add(path);
	await inlineInk.ensureLoaded(path);
	const host = {
		noteFor: () => "space-blocks.md", resolveSvg: () => null, rowPx: () => ROW,
		places: { read: () => ({ places: [], twice: [], unplaced: [] }), picture: () => null, onChange: () => () => {} },
	};
	const field = blockEmbedField(host as never, { peek: () => null, pageOf: () => null } as never);
	let state = EditorState.create({ doc: text, extensions: [history(), editorInfoField as unknown as Extension, editorLivePreviewField as unknown as Extension, field] });
	at.forEach((n, i) => {
		const pageId = `${NOTE_ID}.block${i + 1}`, from = n > state.doc.lines ? state.doc.length : state.doc.line(n).from;
		state = state.update({ effects: placeDraft.of({ pageId, from, page: newBlockPage(pageId, { width: 600, rowPx: ROW }), draft: true }) }).state;
	});
	expect(blocksOf(state).length, "premise: every block is drawn").toBe(at.length);
	inlineInk.applyAddLive(path, Object.entries(ink).map(([id, y]) => stroke(id, y)));
	const rowOf = (pos: number) => layout(state, hidden)[state.doc.lineAt(pos).number - 1]!;
	const view = {
		get state() { return state; },
		dom: { isConnected: true, ownerDocument: { defaultView: null } },
		contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
		documentTop: 0, scaleX: 1, scaleY: 1, defaultLineHeight: ROW,
		posAtCoords: ({ y }: { y: number }) => {
			const row = layout(state, hidden).find((r) => y < r.bottom);
			return y < 0 ? 0 : !row || y >= row.under ? state.doc.length : row.from;
		},
		coordsAtPos: (pos: number) => { const r = rowOf(pos); return { top: r.text, bottom: r.under, left: 0, right: 0 }; },
		domAtPos: (pos: number) => ({ node: rowOf(pos).el, offset: 0 }),
		lineBlockAt: (pos: number) => { const r = rowOf(pos); return { from: r.from, to: r.to, top: r.top, bottom: r.bottom, height: r.bottom - r.top }; },
		dispatch: (input: Transaction | TransactionSpec) => { state = (input instanceof Transaction ? input : state.update(input)).state; },
	};
	const win = { getComputedStyle: () => ({ lineHeight: `${ROW}px` }), requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
	(view.dom.ownerDocument as { defaultView: unknown }).defaultView = win;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	Object.assign(overlay, {
		view, container: {}, scale: 1, cssScale: 1, contentStyle: undefined,
		spaceTextEnd: null, spacePreview: null, spacePlan: null, spaceHoverY: null, spaceFeedbackRaf: null,
		spaceIds: [], spaceBounds: null, spaceLineY: null, spaceTotalDy: 0, spaceFromY: 0,
		filePath: () => path,
		camera: { screenToWorld: (x: number, y: number) => ({ x, y }) },
		damage: { addRect() {}, addAll() {} },
		selection: { prune() {} },
		showSpaceCursor() {}, scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
	});
	const now = () => {
		const tops: number[] = [], seen = new Map<number, number>(), rows = layout(state, hidden);
		for (const b of blocksOf(state)) {
			const row = rows[state.doc.lineAt(b.pos).number - 1]!, k = seen.get(b.pos) ?? 0;
			seen.set(b.pos, k + 1);
			tops.push((b.after ? row.under : row.top) + k * BLOCK);
		}
		return { text: state.doc.toString(), blocks: tops, ink: Object.fromEntries(inlineInk.strokes(path).map((s) => [s.id, s.points[0]!.y])) };
	};
	return {
		now,
		undo: () => { undo(view as never); return now(); },
		redo: () => { redo(view as never); return now(); },
		drag(y: number, drag: number) {
			overlay.spaceDown({ x: 300, y, pressure: 0.5, t: 0 }, {} as PointerEvent);
			for (let i = 1; i <= 8; i++) overlay.spaceMove([{ x: 300, y: y + (drag * i) / 8, pressure: 0.5, t: i * 8 }]);
			const plan = overlay.spacePlan as { y: number; text?: boolean } | null;
			const shown = plan ? (overlay.spaceTextChange(plan, overlay.spaceTotalDy) as { dy: number }).dy : null;
			overlay.spaceUp();
			return { seam: plan?.y ?? null, gap: plan?.text === false, shown };
		},
	};
}

const blank = (n: number): string => `Title${"\n".repeat(n - 1)}`;
const properties = (n: number): string => `---\ntags: x\n---${"\n".repeat(n)}`;

describe("space opened above a block with no typed text under it", () => {
	it("goes into the text: the block goes down as far as the ink, as the drag showed, and one Undo and one Redo carry both", async () => {
		const r = await note(blank(10), [8], { over: 52, under: 124 });
		const was = r.now();
		expect(was.blocks).toEqual([168]);
		const d = r.drag(98, 70);
		expect(d).toEqual({ seam: 96, gap: false, shown: 72 });
		const after = { text: blank(13), blocks: [240], ink: { over: 52, under: 196 } };
		expect(r.now()).toEqual(after);
		expect({ ...r.undo(), ink: null }).toEqual({ ...was, ink: null });
		expect({ ...r.redo(), ink: null }).toEqual({ ...after, ink: null });
	});

	it("with nothing but the block under the line, the block goes down", async () => {
		const r = await note(blank(10), [8], { over: 52 });
		expect(r.drag(98, 70).shown).toBe(72);
		expect(r.now()).toEqual({ text: blank(13), blocks: [240], ink: { over: 52 } });
	});

	it("a block on the note's last line goes down too", async () => {
		const r = await note(blank(6), [6], { under: 76 });
		r.drag(50, 48);
		expect(r.now()).toEqual({ text: blank(8), blocks: [168], ink: { under: 124 } });
	});

	it("in a note with no words at all the block goes down too", async () => {
		const r = await note("\n".repeat(9), [6], { under: 76 });
		expect(r.now().blocks).toEqual([120]);
		expect(r.drag(50, 48)).toEqual({ seam: 48, gap: false, shown: 48 });
		expect(r.now()).toEqual({ text: "\n".repeat(11), blocks: [168], ink: { under: 124 } });
	});

	it("two blocks: both under the line go down, and the one above the line stays", async () => {
		const both = await note(blank(10), [5, 8], { under: 76 });
		expect(both.now().blocks).toEqual([96, 288]);
		both.drag(50, 48);
		expect(both.now()).toEqual({ text: blank(12), blocks: [144, 336], ink: { under: 124 } });
		const lower = await note(blank(10), [5, 8], { over: 76, under: 268 });
		expect(lower.drag(242, 48).seam).toBe(240);
		expect(lower.now()).toEqual({ text: blank(12), blocks: [96, 336], ink: { over: 76, under: 316 } });
	});

	it("dragged up, the block comes up with the ink as far as the blank lines above the line reach", async () => {
		const r = await note(blank(10), [8], { under: 124 });
		expect(r.drag(98, -160).shown).toBe(-72);
		expect(r.now()).toEqual({ text: blank(7), blocks: [96], ink: { under: 52 } });
	});
});

describe("space closed under a block", () => {
	it("with no blank line under the block nothing moves: the block stays off the ink on the blank lines above it", async () => {
		const r = await note(`${blank(5)}Notes`, [5], { over: 60, under: 230 });
		const was = r.now();
		expect(was.blocks).toEqual([96]);
		for (const y of [100, 218]) {
			expect(r.drag(y, -60), `pen at ${y}`).toEqual({ seam: 216, gap: false, shown: 0 });
			expect(r.now(), `pen at ${y}`).toEqual(was);
		}
	});

	it("takes the blank lines under the block and stops at the block, and one Undo and one Redo carry both", async () => {
		const r = await note(`${blank(6)}Notes`, [3], { over: 30, under: 250 });
		const was = r.now(), after = { text: `${blank(3)}Notes`, blocks: [48], ink: { over: 30, under: 178 } };
		expect(r.drag(242, -170)).toEqual({ seam: 240, gap: false, shown: -72 });
		expect(r.now()).toEqual(after);
		expect({ ...r.undo(), ink: null }).toEqual({ ...was, ink: null });
		expect({ ...r.redo(), ink: null }).toEqual({ ...after, ink: null });
	});
});

describe("what a block does not change (green before and after)", () => {
	it("a block with typed text under it goes down with the text, and up with it from a line above the block", async () => {
		const down = await note(`${blank(8)}Notes`, [6], { under: 100 });
		expect(down.drag(74, 48)).toEqual({ seam: 72, gap: false, shown: 48 });
		expect(down.now()).toEqual({ text: `${blank(10)}Notes`, blocks: [168], ink: { under: 148 } });
		const up = await note(`${blank(8)}Notes`, [7], { under: 124 });
		expect(up.drag(98, -50)).toEqual({ seam: 96, gap: false, shown: -48 });
		expect(up.now()).toEqual({ text: `${blank(6)}Notes`, blocks: [96], ink: { under: 76 } });
	});

	it("on the last block, under it, and in a note with no block, the ink alone moves, by the drag itself, down and up", async () => {
		const empty = "\n".repeat(9);
		for (const [text, at, y] of [[blank(10), [4], 80], [blank(10), [4], 190], [blank(10), [4], 196], [blank(10), [4], 220], [empty, [1], 60], [empty, [1], 130], [blank(10), [], 100]] as const) {
			for (const drag of [50, -30]) {
				const r = await note(text, [...at], { under: 260 });
				const was = r.now(), what = `block on line ${at[0]}, pen at ${y}, drag ${drag}`;
				expect(r.drag(y, drag), what).toEqual({ seam: y, gap: true, shown: drag });
				expect(r.now(), what).toEqual({ ...was, ink: { under: 260 + drag } });
			}
		}
	});

	it("in a note with hidden properties and no typed text, space opened from the title goes into the text, and from the first line on it is the ink's", async () => {
		const title = await note(properties(4), [], { under: 30 }, 3);
		expect(title.drag(-10, 48)).toEqual({ seam: 0, gap: false, shown: 48 });
		expect(title.now()).toEqual({ text: properties(6), blocks: [], ink: { under: 78 } });
		const line = await note(properties(4), [], { under: 30 }, 3);
		expect(line.drag(10, 50)).toEqual({ seam: 10, gap: true, shown: 50 });
		expect(line.now()).toEqual({ text: properties(4), blocks: [], ink: { under: 80 } });
	});

	it("with nothing under the line the notice comes and nothing moves: on the block, at its foot and under it", async () => {
		const last = await note(blank(6), [6], { over: 30 }), mid = await note(blank(10), [4], { over: 30 }), top = await note(properties(4), [4], {}, 3);
		for (const [r, ys] of [[last, [150, 239, 250]], [mid, [100, 193, 230]], [top, [-10, 60, 121]]] as const) {
			const was = r.now();
			for (const y of ys) {
				notices.length = 0;
				expect(r.drag(y, 48), `pen at ${y}`).toEqual({ seam: null, gap: false, shown: null });
				expect(notices, `pen at ${y}`).toEqual(["Handwriting: no content below the line"]);
				expect(r.now(), `pen at ${y}`).toEqual(was);
			}
		}
	});

	it("a block under a last line with words on it: space above that line takes both down, space under the block is the ink's", async () => {
		const text = "Title\n\nLast words";
		const above = await note(text, [9], { under: 60 });
		expect(above.now().blocks).toEqual([72]);
		above.drag(26, 48);
		expect(above.now()).toEqual({ text: "Title\n\n\n\nLast words", blocks: [120], ink: { under: 108 } });
		const under = await note(text, [9], { under: 210 });
		expect(under.drag(200, 50).gap).toBe(true);
		expect(under.now()).toEqual({ text, blocks: [72], ink: { under: 260 } });
	});
});
