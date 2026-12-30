import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { AUTO_ATTACH_PAUSE_MS, autoAttachLifted, setAutoAttach } from "./AutoAttach";
import { inkApplied, inkEffect, inkHistorySupport, type InkOp } from "./InkHistory";
import { isOpaqueAttachment, resolveTarget, targetAt, type AttachmentRecord } from "./InkAttachments";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";

type Geo = { font: number; row: number; letters: number; cw: number };
type Way = "auto" | "lasso";
type Pts = [number, number][];

const COLS = 30;
const PX10: Geo = { font: 10, row: 15, letters: 12, cw: 6 }, PX16: Geo = { font: 16, row: 24, letters: 19, cw: 9 };
const THIN = 2, THICK = 6.6;
const PARA = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november";
const NOTE = ["words right above it", PARA, "words right below it"];

function rowsOf(text: string): { start: number; end: number }[] {
	const rows: { start: number; end: number }[] = [];
	let start = 0;
	for (const m of text.matchAll(/\S+\s*/g)) {
		const at = m.index, len = m[0].trimEnd().length;
		if (at > start && at - start + len > COLS) {
			rows.push({ start, end: at });
			start = at;
		}
	}
	rows.push({ start, end: text.length });
	return rows;
}

const ring = (cx: number, cy: number, w: number, h: number): Pts =>
	Array.from({ length: 25 }, (_, i) => [cx + (w / 2) * Math.sin((i * Math.PI) / 12), cy - (h / 2) * Math.cos((i * Math.PI) / 12)]);
const line = (x0: number, x1: number, y: number): Pts => [[x0, y - 1], [(x0 + x1) / 2, y + 1], [x1, y]];

let made = 0;
function rig(way: Way, geo: Geo, lines: string[], { zoom = 1, saved = "" } = {}) {
	const path = saved || `circle-${way}-${++made}.md`;
	if (!saved) {
		const rec = inlineInk.record(path);
		rec.pageId = `page-${path}`;
		rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
		Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	}
	let state = EditorState.create({ doc: lines.join("\n"), extensions: [history(), inkHistorySupport()] });
	const at = { zoom };
	const rowsAt = (n: number) => rowsOf(state.doc.line(n).text);
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += rowsAt(i).length * geo.row;
		return top * at.zoom;
	};
	const blockOf = (n: number) => {
		const l = state.doc.line(n), top = topOf(n), height = rowsAt(n).length * geo.row * at.zoom;
		return { from: l.from, to: l.to, top, bottom: top + height, height, type: BlockType.Text };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: topOf, pxPerWorld: at.zoom });
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: COLS * geo.cw, fontPx: geo.font, charWidth: geo.cw });
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel(), noop = () => {}, frames: FrameRequestCallback[] = [];
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const dispatch = (spec: Transaction | TransactionSpec) => {
		const tr = spec instanceof Transaction ? spec : state.update(spec), startState = state;
		state = tr.state;
		if (!tr.annotation(inkApplied)) for (const e of tr.effects) if (e.is(inkEffect)) overlay.applyInkOp(e.value as InkOp, tr.docChanged);
		if (!tr.docChanged) return;
		overlay.followDocChanged(path, { changes: tr.changes, startState, state, docChanged: true } as unknown as ViewUpdate);
		overlay.requestFollowMeasure();
	};
	const view = {
		get scaleX() { return at.zoom; },
		get scaleY() { return at.zoom; },
		get defaultLineHeight() { return geo.row * at.zoom; },
		get state() { return state; },
		get viewport() { return { from: 0, to: state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n < state.doc.lines; n++) if (h < blockOf(n).bottom) return blockOf(n);
			return blockOf(state.doc.lines);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const l = state.doc.lineAt(pos), o = pos - l.from, rows = rowsAt(l.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = (o - rows[r]!.start) * geo.cw * at.zoom, top = topOf(l.number) + (r * geo.row + (geo.row - geo.letters) / 2) * at.zoom;
			return { left, right: left, top, bottom: top + geo.letters * at.zoom };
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
		inkInputPanX: () => 0, inkInputPanY: () => 0, pinchScaleNow: zoom, pinchRefScale: null, pinchPreview: false, builder: null,
		canvasMode: false, cssScale: zoom, scale: 1, fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop, scheduleRepaint: noop, repaintPath: noop, redrawSelectionUI: noop, lineAnchorsMoved: noop,
		followMoved: noop, currentIndexes: () => [], frontierCache: { invalidate: noop }, spaceSnapshot: null, lineAnchorPassTimer: 0,
		lineDrawnAt: 0, frame: { end: noop, begin: noop, locked: false }, damage: { addRect: noop }, refreshStrip: noop,
	});
	const records = () => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a));
	const word = (w: string) => {
		const from = state.doc.toString().indexOf(w), a = view.coordsAtPos(from, 1), b = view.coordsAtPos(from + w.length, -1), k = at.zoom;
		const cy = (a.top + a.bottom) / 2 / k;
		return { left: a.left / k, right: b.right / k, cx: (a.left + b.right) / 2 / k, cy, foot: cy + geo.row / 2 };
	};
	const draw = async (pen: number, ...strokes: Pts[]): Promise<string[] | null> => {
		const before = new Set(records().map((r) => r.id)), ids: string[] = [];
		for (const pts of strokes) {
			vi.advanceTimersByTime(100);
			const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
			const s: InkStroke = { id: `s${++made}`, tool: "pen", color: "#111", width: pen, points, bbox: computeBBox(points, pen * 2), createdAt: Date.now() };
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
		const r = records().find((x) => !before.has(x.id));
		return r ? [r.target.kind, r.target.text] : null;
	};
	const type = (pos: number, insert: string) => dispatch({ changes: { from: pos, insert } });
	const step = (cmd: typeof undo) => cmd({ state, dispatch });
	const setZoom = (k: number) => {
		at.zoom = k;
		Object.assign(overlay, { cssScale: k, pinchScaleNow: k });
		overlay.requestFollowMeasure();
	};
	return { path, overlay, anchors, records, word, draw, type, step, setZoom, text: () => state.doc.toString() };
}

const round = (r: ReturnType<typeof rig>, w: string, h: number, last = w): Pts => {
	const a = r.word(w), b = r.word(last);
	return ring((a.left + b.right) / 2, a.cy, b.right - a.left + 8, h);
};
const under = (r: ReturnType<typeof rig>, w: string): Pts => line(r.word(w).left, r.word(w).right, r.word(w).foot);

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
	describe("a circle takes the word inside it", () => {
		it("10 px text, a 6.6 px pen, a circle 27.5 px tall: the word", async () => {
			const r = rig(way, PX10, NOTE);
			expect(await r.draw(THICK, round(r, "golf", 27.5))).toEqual(["range", "golf"]);
		});

		for (const pen of [THIN, THICK]) {
			for (const [where, w] of [["first", "bravo"], ["middle", "golf"], ["last", "kilo"]] as const) {
				it(`16 px text, a ${pen} px pen, a circle 30 px tall on the paragraph's ${where} row: the word`, async () => {
					const r = rig(way, PX16, NOTE);
					expect(await r.draw(pen, round(r, w, 30))).toEqual(["range", w]);
				});
			}

			it(`a ${pen} px pen, a circle drawn a third of a row too high round a word, a word right above it: its own word`, async () => {
				const r = rig(way, PX16, ["golf over the other", "golf under it"]), g = r.word("golf under"), up = r.word("golf over");
				expect(g.left, "premise: the two words stand one above the other").toBe(up.left);
				expect(await r.draw(pen, ring(g.left + 2 * PX16.cw, g.cy - PX16.row / 3, 44, 36))).toEqual(["range", "golf"]);
				expect(r.text().slice(r.records()[0]!.target.from).startsWith("golf under"), "the lower one").toBe(true);
			});

			it(`a ${pen} px pen, a circle round two words: both`, async () => {
				const r = rig(way, PX16, NOTE);
				expect(await r.draw(pen, round(r, "golf", 30, "hotel"))).toEqual(["range", "golf hotel"]);
			});

			it(`a ${pen} px pen, a circle in a paragraph of one row: the word`, async () => {
				const r = rig(way, PX16, ["one row of plain words"]);
				expect(await r.draw(pen, round(r, "plain", 30))).toEqual(["range", "plain"]);
			});

			it(`a ${pen} px pen, a circle drawn as two halves: the word`, async () => {
				const r = rig(way, PX16, NOTE), all = round(r, "golf", 40);
				expect(await r.draw(pen, all.slice(0, 13), all.slice(12))).toEqual(["range", "golf"]);
			});

			it(`a ${pen} px pen, just under two and a half rows tall: the word`, async () => {
				const r = rig(way, PX16, NOTE);
				expect(await r.draw(pen, round(r, "golf", 2.5 * PX16.row - 0.5))).toEqual(["range", "golf"]);
			});

			it(`a ${pen} px pen, just over two and a half rows tall: the paragraph, as before`, async () => {
				const r = rig(way, PX16, NOTE);
				expect(await r.draw(pen, round(r, "golf", 2.5 * PX16.row + 0.5))).toEqual(["paragraph", PARA]);
			});

			it(`a ${pen} px pen, a drawing over four rows: the paragraph, as before`, async () => {
				const r = rig(way, PX16, NOTE);
				expect(await r.draw(pen, round(r, "golf", 4 * PX16.row))).toEqual(["paragraph", PARA]);
			});
		}
	});

	describe("an underline takes the word over it", () => {
		for (const [name, geo] of [["10", PX10], ["16", PX16]] as const) for (const pen of [THIN, THICK]) for (const [where, w] of [["a middle", "golf"], ["the last", "kilo"]] as const) {
			it(`${name} px text, a ${pen} px pen, on ${where} row: the word`, async () => {
				const r = rig(way, geo, NOTE);
				expect(await r.draw(pen, under(r, w))).toEqual(["range", w]);
			});
		}

		it("a thick pen under a word beside a one-letter word: that word alone, not what the pen's width reaches", async () => {
			const r = rig(way, PX16, ["he saw a fox run by"]), f = r.word("fox"), a = r.word("a fox").left + PX16.cw / 2;
			expect(f.left - 2 - 2 * THICK < a && a < f.left - 2, "premise: the stored box passes the middle of the word before, the line does not").toBe(true);
			expect(await r.draw(THICK, line(f.left - 2, f.right + 2, f.foot))).toEqual(["range", "fox"]);
		});
	});

	describe("ink over no word's middle goes where it went", () => {
		for (const pen of [THIN, THICK]) {
			it(`a ${pen} px pen in the margin, right of a row: the paragraph`, async () => {
				const r = rig(way, PX16, NOTE), x = COLS * PX16.cw + 40;
				expect(await r.draw(pen, ring(x, r.word("golf").cy, 30, 30))).toEqual(["paragraph", PARA]);
			});

			it(`a ${pen} px pen between two paragraphs: the nearer one`, async () => {
				const r = rig(way, PX16, ["upper words here", "", "", "lower words here"]), foot = r.word("upper").foot;
				expect(await r.draw(pen, ring(60, foot + 14, 30, 8)), "nearer the upper one").toEqual(["paragraph", "upper words here"]);
				expect(await r.draw(pen, ring(60, foot + 34, 30, 8)), "nearer the lower one").toEqual(["paragraph", "lower words here"]);
			});
		}

		it("a dot whose stored box reaches the word's middle and the dot does not: the word, as before", async () => {
			const r = rig(way, PX16, NOTE), g = r.word("golf");
			expect(await r.draw(THIN, [[g.cx - 3, g.cy], [g.cx - 2, g.cy]])).toEqual(["range", "golf"]);
		});
	});

	it("at 62 and 150 percent the same ink goes where it goes at 100", async () => {
		const at = async (zoom: number) => {
			const out: (string[] | null)[] = [];
			for (const pen of [THIN, THICK]) for (const pts of [(r: ReturnType<typeof rig>) => round(r, "golf", 30), (r: ReturnType<typeof rig>) => under(r, "kilo"),
				(r: ReturnType<typeof rig>) => round(r, "golf", 59.5), (r: ReturnType<typeof rig>) => round(r, "golf", 60.5)]) {
				const r = rig(way, PX16, NOTE, { zoom });
				out.push(await r.draw(pen, pts(r)));
			}
			return out;
		};
		const each = [["range", "golf"], ["range", "kilo"], ["range", "golf"], ["paragraph", PARA]];
		expect([await at(0.62), await at(1), await at(1.5)]).toEqual([1, 2, 3].map(() => [...each, ...each]));
	});

	it("words typed in front of the word on its row: the circle goes with the word", async () => {
		const r = rig(way, PX16, ["one row of plain words"]);
		await r.draw(THICK, round(r, "plain", 30));
		const was = r.word("plain");
		r.type("one ".length, "all in ");
		expect(r.anchors.follow.groupOffset(r.records()[0]!.id), "the circle's move").toEqual({ dx: r.word("plain").left - was.left, dy: 0 });
		expect(r.word("plain").left - was.left, "premise: the word moved by what was typed").toBe(7 * PX16.cw);
	});

	it("one undo, as before", async () => {
		const r = rig(way, PX16, NOTE);
		expect(await r.draw(THICK, round(r, "golf", 30))).toEqual(["range", "golf"]);
		expect(r.step(undo), "an undo ran").toBe(true);
		if (way === "auto") expect(inlineInk.strokes(r.path), "the circle is gone").toEqual([]);
		else expect([r.records(), inlineInk.strokes(r.path).length], "[ties, strokes]").toEqual([[], 1]);
		expect(r.step(redo), "a redo ran").toBe(true);
		expect([r.records().map((a) => a.target.text), inlineInk.strokes(r.path).length], "back on its word").toEqual([["golf"], 1]);
	});

	describe("what keeps the tie it had", () => {
		it("two words marked on two rows in one go with a thick pen: the paragraph, not one of the two words", async () => {
			const r = rig(way, PX16, ["- buy apples", "- buy butter", "- buy plums"]);
			expect(await r.draw(THICK, under(r, "apples"), under(r, "butter"))).toEqual(["paragraph", "- buy butter"]);
			const s = rig(way, PX16, ["- buy apples", "- buy butter", "- buy plums"]), a = s.word("apples"), b = s.word("butter");
			expect(await s.draw(THICK, line(a.left, a.right, a.cy + 1), line(b.left, b.right, b.cy + 1))).toEqual(["paragraph", "- buy butter"]);
		});

		it("two words circled on two rows in one go: the paragraph, not one of the two words", async () => {
			const r = rig(way, PX16, ["- buy apples", "- buy butter", "- buy plums"]), a = r.word("apples"), b = r.word("butter");
			expect(await r.draw(THICK, ring(a.cx, a.cy + 1, 62, 28), ring(b.cx, b.cy + 1, 62, 28))).toEqual(["paragraph", "- buy butter"]);
		});

		it("a heading: a circle the stored box makes taller than a row and a half goes to the whole heading, a smaller one to the word", async () => {
			const r = rig(way, PX16, ["## Some big heading", "words below"]);
			expect(await r.draw(THICK, round(r, "big", 30))).toEqual(["paragraph", "## Some big heading"]);
			expect(await r.draw(THIN, round(r, "big", 26))).toEqual(["range", "big"]);
		});

		it("a picture in the text: the same", async () => {
			const r = rig(way, PX16, ["see ![[pic.png]] and more", "words below"]);
			expect(await r.draw(THICK, round(r, "![[pic.png]]", 30))).toEqual(["paragraph", "see ![[pic.png]] and more"]);
			expect(await r.draw(THIN, round(r, "![[pic.png]]", 26))).toEqual(["range", "![[pic.png]]"]);
		});

		it("a table's row in Source mode: a tall circle goes to the cell's text, a smaller one to the word", async () => {
			const r = rig(way, PX16, ["| name | what |", "| --- | --- |", "| fox | big red bun |", "", "words below"]);
			expect(await r.draw(THICK, round(r, "red", 30))).toEqual(["range", "big red bun"]);
			expect(await r.draw(THIN, round(r, "red", 26))).toEqual(["range", "red"]);
		});
	});

	it("a thick circle 30 px tall, on the paragraph before, round a piece of a link: the linked note renamed while this one is closed, the ink still finds its words", async () => {
		const lines = ["go [[Big Note|two words]] now", "words below"], r = rig(way, PX16, lines);
		await r.draw(THICK, round(r, "Note|two", 30));
		const { target } = r.records()[0]!, renamed = lines.join("\n").replace("Big Note", "Another Name"), found = resolveTarget(target, renamed);
		expect(found && renamed.slice(found.from, found.to), `tied to ${target.text}`).toContain("[[Another Name|two words]]");
	});

	it("a thin circle inside a row and a half, round a piece of a link: that piece, as before", async () => {
		const r = rig(way, PX16, ["go [[Big Note|two words]] now", "words below"]);
		expect(await r.draw(THIN, round(r, "Note|two", 26))).toEqual(["range", "Note|two"]);
	});

	it("a circle saved on its whole paragraph keeps that tie, byte for byte: opened, zoomed, written beside and saved", async () => {
		const path = `circle-saved-${way}.md`, pageId = `page-saved-${way}`, doc = NOTE.join("\n"), from = doc.indexOf(PARA);
		const bare = rig(way, PX16, NOTE), pts = round(bare, "golf", 30);
		const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i })), first = points[0]!;
		const page = emptyPage(pageId);
		page.surface = "inline";
		page.strokes = [{ id: "old", tool: "pen", color: "#111", width: THICK, points, bbox: computeBBox(points, THICK * 2), createdAt: 1 }];
		page.attachments = [{
			v: 1, id: "att-old", strokeIds: ["old"], target: targetAt(doc, from, from + PARA.length, "paragraph"),
			ref: { x: 0, y: PX16.row + (PX16.row - PX16.letters) / 2 }, layout: { width: COLS * PX16.cw, font: PX16.font }, probe: { id: "old", x: first.x, y: first.y },
		}];
		let file = serializePage(parsePage(serializePage(page), pageId).data);
		const tie = (text: string) => JSON.stringify((JSON.parse(text) as { attachments: { id: string }[] }).attachments.find((a) => a.id === "att-old"));
		const was = tie(file);
		expect(was, "premise: the file holds the tie").toContain('"kind":"paragraph"');
		const opened = file, keep = (_id: string, p: Parameters<typeof serializePage>[0]) => void (file = serializePage(p));
		const host = { readPageId: () => pageId, claimId: async () => ({ pageId }), loadSidecar: async () => parsePage(opened, pageId), scheduleSidecar: keep,
			scheduleSidecarNow: async (id: string, p: Parameters<typeof serializePage>[0]) => keep(id, p), notify: () => {} } as unknown as InlineInkHost;
		Reflect.deleteProperty(inlineInk, "persist");
		inlineInk.attachHost(host);
		try {
			await inlineInk.ensureLoaded(path);
			const r = rig(way, PX16, NOTE, { saved: path }), old = () => JSON.stringify(r.records().find((a) => a.id === "att-old"));
			const read = old();
			r.anchors.follow.setList(inlineInk.attachments(path));
			r.overlay.lineAnchorInkLoaded(path);
			for (const k of [0.62, 1.5, 1]) r.setZoom(k);
			expect(old(), "opened and zoomed").toBe(read);
			expect(await r.draw(THIN, round(r, "kilo", 26)), "a circle drawn beside it now").toEqual(["range", "kilo"]);
			expect(old(), "after writing beside it").toBe(read);
			inlineInk.save(path);
			for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(2000);
			expect(file === opened, "premise: the note was saved").toBe(false);
			expect(tie(file), "the tie in the file").toBe(was);
		} finally {
			(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
		}
	});
});
