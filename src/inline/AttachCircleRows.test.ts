import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { AUTO_ATTACH_PAUSE_MS, autoAttachLifted, setAutoAttach } from "./AutoAttach";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import { isOpaqueAttachment, targetsNote, type AttachmentRecord } from "./InkAttachments";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";

type Way = "auto" | "lasso";
type Pts = [number, number][];
type Pic = { text: string; w: number; h: number };
type Opts = { hide?: RegExp; pics?: Pic[] };

const ROW = 24, LET = 19, CW = 9, FONT = 16, COLS = 30, WIDE = COLS * CW;
const THIN = 2, THICK = 6.6, HIGHLIGHTER = 16;

function lay(text: string, { hide, pics = [] }: Opts) {
	const hidden = new Set<number>(), pic = new Map<number, { i: number; first: boolean }>();
	if (hide) for (const m of text.matchAll(hide)) for (let i = 0; i < m[0].length; i++) hidden.add(m.index + i);
	pics.forEach((p, i) => {
		const at = text.indexOf(p.text);
		if (at >= 0) for (let k = 0; k < p.text.length; k++) pic.set(at + k, { i, first: k === 0 });
	});
	const widthOf = (i: number) => {
		const p = pic.get(i);
		return p ? (p.first ? pics[p.i]!.w : 0) : hidden.has(i) ? 0 : CW;
	};
	const ch: { x: number; w: number; row: number; pic: number }[] = [], heights = [ROW];
	let x = 0;
	const put = (i: number) => {
		ch.push({ x, w: widthOf(i), row: heights.length - 1, pic: pic.get(i)?.i ?? -1 });
		x += widthOf(i);
	};
	for (const m of text.matchAll(/\s*\S+|\s+$/g)) {
		const lead = m[0].length - m[0].trimStart().length, at = Array.from({ length: m[0].length }, (_, i) => m.index + i);
		const sum = (is: number[]) => is.reduce((w, i) => w + widthOf(i), 0), wraps = x > 0 && x + sum(at) > WIDE && sum(at.slice(lead)) > 0;
		at.slice(0, lead).forEach(put);
		if (wraps) {
			heights.push(ROW);
			x = 0;
		}
		at.slice(lead).forEach(put);
	}
	for (const c of ch) if (c.pic >= 0) heights[c.row] = Math.max(heights[c.row]!, pics[c.pic]!.h);
	let height = 0;
	const rows = heights.map((h) => ({ top: (height += h) - h, h }));
	return { ch, rows, height };
}

let made = 0;
function rig(way: Way, lines: string[], o: Opts = {}) {
	const path = `rows-${way}-${++made}.md`, rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	let state = EditorState.create({ doc: lines.join("\n"), extensions: [history(), inkHistorySupport()] });
	const laid = (n: number) => lay(state.doc.line(n).text, o);
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += laid(i).height;
		return top;
	};
	const blockOf = (n: number) => {
		const l = state.doc.line(n), top = topOf(n), { height } = laid(n);
		return { from: l.from, to: l.to, top, bottom: top + height, height, type: BlockType.Text };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: topOf, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: WIDE, fontPx: FONT, charWidth: CW });
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel(), noop = () => {}, frames: FrameRequestCallback[] = [];
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const dispatch = (spec: TransactionSpec) => {
		const tr = state.update(spec), startState = state;
		state = tr.state;
		if (!tr.annotation(inkApplied)) for (const e of tr.effects) if (e.is(inkEffect)) overlay.applyInkOp(e.value as InkOp, tr.docChanged);
		if (!tr.docChanged) return;
		overlay.followDocChanged(path, { changes: tr.changes, startState, state, docChanged: true } as unknown as ViewUpdate);
		overlay.requestFollowMeasure();
	};
	const view = {
		scaleX: 1,
		scaleY: 1,
		defaultLineHeight: ROW,
		get state() { return state; },
		get viewport() { return { from: 0, to: state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n < state.doc.lines; n++) if (h < blockOf(n).bottom) return blockOf(n);
			return blockOf(state.doc.lines);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const l = state.doc.lineAt(pos), v = laid(l.number), q = pos - l.from, i = side > 0 ? Math.min(q, v.ch.length - 1) : Math.max(0, q - 1), c = v.ch[i];
			const edge = (x: number, top: number, bottom: number) => ({ left: x, right: x, top: topOf(l.number) + top, bottom: topOf(l.number) + bottom });
			if (!c) return edge(0, (ROW - LET) / 2, (ROW + LET) / 2);
			const row = v.rows[c.row]!;
			if (c.pic >= 0) {
				const p = o.pics![c.pic]!, from = l.text.indexOf(p.text), x = v.ch[from]!.x;
				return edge(q <= from ? x : x + p.w, row.top, row.top + row.h);
			}
			const mid = row.top + row.h - ROW / 2;
			return edge(side < 0 || q > i ? c.x + c.w : c.x, mid - LET / 2, mid + LET / 2);
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
		dispatch,
		hasFocus: true,
		focus: noop,
		scrollDOM: { contains: () => true },
		dom: { isConnected: true, ownerDocument: {
			defaultView: { requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb), cancelAnimationFrame: noop },
			addEventListener: noop, removeEventListener: noop,
		} },
	};
	Object.assign(overlay, {
		lineAnchorState: anchors, view, selection, filePath: () => path,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) },
		inkInputPanX: () => 0, inkInputPanY: () => 0, pinchScaleNow: 1, pinchRefScale: null, pinchPreview: false, builder: null,
		canvasMode: false, cssScale: 1, scale: 1, fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop, scheduleRepaint: noop, repaintPath: noop, redrawSelectionUI: noop, lineAnchorsMoved: noop,
		followMoved: noop, currentIndexes: () => [], frontierCache: { invalidate: noop }, spaceSnapshot: null, lineAnchorPassTimer: 0,
		lineDrawnAt: 0, frame: { end: noop, begin: noop, locked: false }, damage: { addRect: noop }, refreshStrip: noop,
	});
	const records = () => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a));
	const word = (w: string) => {
		const from = state.doc.toString().indexOf(w), a = view.coordsAtPos(from, 1), b = view.coordsAtPos(from + w.length, -1);
		return { left: a.left, right: b.right, cx: (a.left + b.right) / 2, cy: (a.top + a.bottom) / 2 };
	};
	const draw = async (pen: number, ...strokes: Pts[]): Promise<string[] | null> => {
		const ids: string[] = [];
		for (const pts of strokes) {
			vi.advanceTimersByTime(100);
			const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
			const s: InkStroke = { id: `r${++made}`, tool: pen === HIGHLIGHTER ? "highlighter" : "pen", color: "#111", width: pen, points, bbox: computeBBox(points, pen * 2), createdAt: Date.now() };
			inlineInk.record(path).strokes = [...inlineInk.strokes(path), s];
			overlay.dispatchInk({ type: "add", path, strokes: [s] });
			ids.push(s.id);
			if (way === "auto") autoAttachLifted(overlay, path, [s]);
		}
		if (way === "auto") vi.advanceTimersByTime(AUTO_ATTACH_PAUSE_MS);
		else {
			selection.selectExactly(ids);
			overlay.attachSelected();
		}
		for (let i = 0; i < 3; i++) await Promise.resolve();
		for (const cb of frames.splice(0)) cb(0);
		const r = records()[0];
		return r ? [r.target.kind, r.target.text] : null;
	};
	const type = (pos: number, insert: string) => dispatch({ changes: { from: pos, insert } });
	return { records, word, draw, type, moved: () => anchors.follow.groupOffset(records()[0]!.id), rows: (n: number) => laid(n).rows.length };
}

const ring = (cx: number, cy: number, w: number, h: number): Pts =>
	Array.from({ length: 25 }, (_, i) => [cx + (w / 2) * Math.sin((i * Math.PI) / 12), cy - (h / 2) * Math.cos((i * Math.PI) / 12)]);
const round = (r: ReturnType<typeof rig>, w: string, h: number): Pts => {
	const a = r.word(w);
	return ring(a.cx, a.cy, a.right - a.left + 8, h);
};
const flat = (x0: number, x1: number, y: number): Pts => [[x0, y - 1], [(x0 + x1) / 2, y + 1], [x1, y]];

const PARA = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november";
const NOTE = ["words right above it", PARA, "words right below it"];
const LIST = ["- buy apples", "- buy butter", "- buy plums"];
const MARKS = /\[\[[^\]|]+\||\]\]|\[(?=l)|\]\([^)]*\)/g;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	setAutoAttach(true);
});
afterEach(() => {
	setAutoAttach(false);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

for (const way of ["auto", "lasso"] as const) describe(way === "auto" ? "automatic attaching" : "the lasso's Attach", () => {
	describe("a link that runs over two rows, one word of it circled on its second row", () => {
		for (const [name, link] of [["a web link", "[long title of the paper that matters](https://x.y/z)"], ["a note link", "[[Paper|long title of the paper that matters]]"]] as const)
			for (const [pen, h] of [[THIN, 26], [THICK, 30]] as const) {
				it(`${name}, a ${pen} px pen: words typed in front, the ink stays on its word`, async () => {
					const r = rig(way, [`go and read ${link} today`, "words below"], { hide: MARKS });
					expect(r.rows(1), "premise: two rows").toBe(2);
					const was = r.word("paper"), at = "go and ".length;
					expect(was.cy - r.word("long").cy, "premise: the word on the second row, the link's start on the first").toBe(ROW);
					const got = await r.draw(pen, round(r, "paper", h)), seen: unknown[] = [], wanted: unknown[] = [];
					for (const typed of ["to ", "then sit down to "]) {
						r.type(at, typed);
						seen.push(r.moved());
						wanted.push({ dx: r.word("paper").left - was.left, dy: r.word("paper").cy - was.cy });
					}
					expect(seen, `tied to ${JSON.stringify(got)}`).toEqual(wanted);
				});
			}
	});

	describe("ink on two rows is the paragraph's, not one of the two words'", () => {
		for (const pen of [THIN, THICK]) for (const rows of [1.8, 2, 2.2, 2.4]) {
			it(`a ${pen} px pen, one loop round words on two rows, ${rows} rows tall`, async () => {
				const got: unknown[] = [];
				for (const off of [-2, 0, 2]) {
					const r = rig(way, NOTE), a = r.word("golf"), b = r.word("lima");
					expect(b.cy - a.cy, "premise: one row apart").toBe(ROW);
					got.push(await r.draw(pen, ring(120, (a.cy + b.cy) / 2 + off, 120, rows * ROW)));
				}
				expect(got, "its middle 2 px over the edge between the rows, on it, and 2 px under it").toEqual([0, 1, 2].map(() => ["paragraph", PARA]));
			});
		}

		for (const [apart, on] of [[0.6, "- buy butter"], [0.7, "- buy butter"], [0.8, "- buy apples"], [1, "- buy butter"]] as const) {
			it(`the highlighter over one word on each row, the two marks ${apart} of a row apart: the paragraph it was`, async () => {
				const r = rig(way, LIST), a = r.word("apples"), b = r.word("butter"), low = ((1 - apart) / 2) * ROW;
				expect(await r.draw(HIGHLIGHTER, flat(a.left, a.right, a.cy + low), flat(b.left, b.right, b.cy - low))).toEqual(["paragraph", on]);
			});
		}

		it("control: a circle and a line under the same word, drawn in one go: the word", async () => {
			const r = rig(way, NOTE), a = r.word("golf");
			expect(await r.draw(THICK, round(r, "golf", 30), flat(a.left, a.right, a.cy + 0.45 * ROW))).toEqual(["range", "golf"]);
		});

		it("control: a wide drawing on one row's words, up to two and a half rows tall: those words; a taller one: the paragraph", async () => {
			const got: unknown[] = [];
			for (const rows of [1.2, 1.6, 2, 2.4, 2.6, 4]) {
				const r = rig(way, NOTE);
				got.push(await r.draw(THICK, ring(130, r.word("golf").cy, 240, rows * ROW)));
			}
			const row = ["range", "foxtrot golf hotel india"], all = ["paragraph", PARA];
			expect(got).toEqual([row, row, row, row, all, all]);
		});
	});

	describe("a drawing over the row of a picture 160 px high, by its height in pictures", () => {
		const PIC = "![[pic.png]]", FIRST = `${PIC} with some words`, LAST = `with words ${PIC}`, pics = [{ text: PIC, w: 90, h: 160 }];
		for (const [name, text, over, small] of [
			["the picture first, over the words beside it", FIRST, "some", ["range", "some"]], ["the picture first, over the picture", FIRST, PIC, ["range", PIC]],
			["the picture last, over the words beside it", LAST, "words", ["paragraph", LAST]], ["the picture last, over the picture", LAST, PIC, ["paragraph", LAST]],
		] as const) {
			it(name, async () => {
				const got: unknown[] = [];
				for (const tall of [0.5, 1.4, 1.8, 2.4]) {
					const r = rig(way, [text, "words below"], { pics }), a = r.word(over);
					got.push(await r.draw(THIN, ring(a.cx, 80, a.right - a.left + 8, tall * 160)));
				}
				expect(got).toEqual([small, small, ["paragraph", text], ["paragraph", text]]);
			});
		}

		it("a thick circle round a word beside the picture, before it or after it: the word", async () => {
			const after = rig(way, [FIRST, "words below"], { pics }), before = rig(way, [LAST, "words below"], { pics });
			expect([await after.draw(THICK, round(after, "some", 30)), await before.draw(THICK, round(before, "words", 30))]).toEqual([["range", "some"], ["range", "words"]]);
		});
	});

	it("a circle round one word of a note link on one row: a thin one takes that word, as before; a thick one, on the paragraph before, takes the whole link, and so has the symbol that opens the note", async () => {
		for (const [pen, h, on, symbol] of [[THIN, 26, "more", false], [THICK, 30, "[[Big Note|two more words]]", true]] as const) {
			const r = rig(way, ["go [[Big Note|two more words]] now", "words below"], { hide: MARKS });
			expect(await r.draw(pen, round(r, "more", h))).toEqual(["range", on]);
			expect(targetsNote(r.records()[0]!)).toBe(symbol);
		}
	});

	describe("a link on one row, one word of it marked, then words typed in front until the link wraps before that word", () => {
		for (const [name, link] of [["a web link", "[long title paper](https://x.y/z)"], ["a note link", "[[Paper|long title paper]]"]] as const) {
			const wrapped = async (pen: number, mark: (r: ReturnType<typeof rig>) => Pts) => {
				const r = rig(way, [`go and ${link} x`, "words below"], { hide: MARKS }), was = r.word("paper"), first = r.word("long");
				expect([r.rows(1), was.cy - first.cy], "premise: all on one row").toEqual([1, 0]);
				const tied = await r.draw(pen, mark(r));
				r.type("go ".length, "right now ");
				const word = r.word("paper"), start = r.word("long");
				expect([r.rows(1), word.cy - start.cy], "premise: the word a row under the link's start").toEqual([2, ROW]);
				return { tied, ink: r.moved(), word: { dx: word.left - was.left, dy: word.cy - was.cy }, start: { dx: start.left - first.left, dy: start.cy - first.cy } };
			};
			for (const [mark, of] of [["a thin circle 26 px tall", (r) => round(r, "paper", 26)], ["an underline", (r) => flat(r.word("paper").left, r.word("paper").right, r.word("paper").cy + 0.4 * ROW)]] as [string, (r: ReturnType<typeof rig>) => Pts][]) {
				it(`${name}, ${mark}: the ink stays on its word`, async () => {
					const w = await wrapped(THIN, of);
					expect(w.ink, `tied to ${JSON.stringify(w.tied)}`).toEqual(w.word);
				});
			}
			it(`${name}, a thick circle 30 px tall, on the paragraph before: known limit, it takes the whole link and stays with the link's start`, async () => {
				const w = await wrapped(THICK, (r) => round(r, "paper", 30));
				expect([w.tied, w.ink]).toEqual([["range", link], w.start]);
			});
		}
	});
});
