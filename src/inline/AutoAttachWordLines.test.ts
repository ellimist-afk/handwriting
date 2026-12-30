import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";
import { isOpaqueAttachment, type AttachmentRecord } from "./InkAttachments";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(_message: string) {}
	}
	return { ...actual, Notice };
});

interface AutoApi {
	AUTO_ATTACH_PAUSE_MS: number;
	setAutoAttach(on: boolean): void;
	autoAttachLifted(o: InkOverlayPlugin, path: string, strokes: readonly InkStroke[]): void;
}
type ModuleGlob = { glob(pattern: string, options: { eager: true }): Record<string, unknown> };
const api = (Object.values((import.meta as unknown as ModuleGlob).glob("./AutoAttach.ts", { eager: true }))[0] ?? null) as AutoApi | null;

const CW = 14, LH = 40, FH = 26, COLS = 70;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
const FILLER = "This is filler text so the note runs onto a second page when it is exported. It is plain prose with ordinary punctuation, long enough to wrap across several lines at the editor column width, and it carries no marks, so you do not draw on it.";
const LINES = ["After the image comes MARK4 and nothing else on this line.", "", FILLER, "", FILLER];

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

function rig(path: string, lines: readonly string[] = LINES) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = [];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const es = EditorState.create({ doc: Text.of([...lines]) });
	const doc = () => es.doc;
	const rowsAt = (n: number) => rowsOf(doc().line(n).text);
	const heightOf = (n: number) => rowsAt(n).length * LH;
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += heightOf(i);
		return top;
	};
	const blockOf = (n: number) => {
		const line = doc().line(n), top = topOf(n);
		return { from: line.from, to: line.to, top, bottom: top + heightOf(n), height: heightOf(n), type: 0 };
	};
	const layout = (): LineLayout => ({ lines: doc().lines, lineText: (n) => doc().line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, doc().lines);
	anchors.drawn(1, doc().lines, true, true);
	const sent: TransactionSpec[] = [];
	const frames: FrameRequestCallback[] = [];
	const frame = () => {
		for (const cb of frames.splice(0)) cb(Date.now());
	};
	const noop = () => {};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const view = {
		scaleY: 1,
		defaultLineHeight: LH,
		get state() { return es; },
		get viewport() { return { from: 0, to: doc().length }; },
		lineBlockAt: (pos: number) => blockOf(doc().lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n <= doc().lines; n++) if (h < blockOf(n).bottom || n === doc().lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const line = doc().lineAt(pos), o = pos - line.from, rows = rowsAt(line.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = (o - rows[r]!.start) * CW, top = topOf(line.number) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
		dispatch: (spec: TransactionSpec) => { sent.push(spec); },
		hasFocus: true,
		focus: noop,
		scrollDOM: { contains: () => false },
		dom: {
			isConnected: true,
			ownerDocument: {
				defaultView: { requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb), cancelAnimationFrame: noop },
				addEventListener: noop,
				removeEventListener: noop,
			},
		},
	};
	Object.assign(overlay, {
		lineAnchorState: anchors,
		view,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 2000, bottom: 900, width: 2000, height: 900 }) },
		inkInputPanX: () => 0,
		inkInputPanY: () => 0,
		pinchScaleNow: 1,
		pinchRefScale: null,
		pinchPreview: false,
		builder: null,
		canvasMode: false,
		cssScale: 1,
		scale: 1,
		fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		filePath: () => path,
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop,
		scheduleRepaint: noop,
		repaintPath: noop,
		redrawSelectionUI: noop,
		lineAnchorsMoved: noop,
		followMoved: noop,
		currentIndexes: () => [],
		frontierCache: { invalidate: noop },
		spaceSnapshot: null,
		selection: new SelectionModel(),
		lineAnchorPassTimer: 0,
		lineDrawnAt: 0,
		frame: { end: noop, begin: noop, locked: false },
		damage: { addRect: noop },
		refreshStrip: noop,
	});
	const records = () => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a));
	const lineOf = (r: AttachmentRecord) => doc().lineAt(r.target.from).number;
	const points = () => JSON.stringify(inlineInk.strokes(path).map((s) => [s.id, s.points]));
	const write = (id: string, pts: readonly (readonly [number, number])[], ms: number) => {
		vi.advanceTimersByTime(ms);
		const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: Math.round((i * ms) / Math.max(pts.length - 1, 1)) }));
		const s: InkStroke = { id, tool: "pen", color: "#111", width: 2, points, bbox: computeBBox(points, 2), createdAt: Date.now() };
		rec.strokes = [...inlineInk.strokes(path), s];
		api?.autoAttachLifted(overlay, path, [s]);
		return s;
	};
	const pause = async (ms: number) => {
		vi.advanceTimersByTime(ms);
		await Promise.resolve();
		await Promise.resolve();
		frame();
	};
	return { records, lineOf, points, write, pause };
}

const AT = (x: number, y: number) => [Math.round(((x - 21) * 40) / 36), Math.round(((y - 243) * 40) / 36 + 20)] as const;
const ATTACH: readonly { id: string; pts: readonly (readonly [number, number])[] }[] = [
	{ id: "A-legs", pts: [AT(1233, 355), AT(1270, 278), AT(1305, 200), AT(1333, 272), AT(1360, 345)] },
	{ id: "A-bar", pts: [AT(1255, 290), AT(1310, 287), AT(1368, 283)] },
	{ id: "t1-stem", pts: [AT(1415, 197), AT(1418, 285), AT(1422, 372), AT(1445, 375)] },
	{ id: "t1-bar", pts: [AT(1393, 283), AT(1430, 282), AT(1470, 280)] },
	{ id: "t2-stem", pts: [AT(1497, 218), AT(1494, 295), AT(1490, 370), AT(1510, 372)] },
	{ id: "t2-bar", pts: [AT(1455, 290), AT(1500, 291), AT(1545, 292)] },
	{ id: "a", pts: [AT(1528, 318), AT(1495, 325), AT(1490, 360), AT(1515, 372), AT(1530, 330), AT(1532, 372)] },
	{ id: "c", pts: [AT(1580, 318), AT(1560, 330), AT(1562, 365), AT(1590, 370)] },
	{ id: "h", pts: [AT(1597, 232), AT(1593, 300), AT(1590, 372), AT(1600, 320), AT(1630, 272), AT(1650, 300), AT(1655, 370)] },
];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	api?.setAutoAttach(false);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("one handwritten word in the margin, between two text lines", () => {
	it("his \"Attach\", nine strokes at his size and pace, attaches as one group on one line, every point as drawn", async () => {
		const r = rig("auto-word-lines.md");
		api?.setAutoAttach(true);
		for (const s of ATTACH) {
			r.write(s.id, s.pts, 150);
			vi.advanceTimersByTime(250 - 150);
		}
		const before = r.points();
		await r.pause((api?.AUTO_ATTACH_PAUSE_MS ?? 0) + 1);
		const list = r.records();
		console.info(`SEEN word-lines groups ${JSON.stringify(list.map((a) => [a.strokeIds, r.lineOf(a)]))}`);
		expect(list.map((a) => [[...a.strokeIds].sort(), r.lineOf(a)]).length, "one group").toBe(1);
		expect([...list[0]!.strokeIds].sort(), "every stroke of the word in it").toEqual(ATTACH.map((s) => s.id).sort());
		expect(new Set(list.map((a) => r.lineOf(a))).size, "on one line").toBe(1);
		expect(r.points(), "zero snap: stored points unchanged").toBe(before);
	});

	const sized = (k: number) => {
		const all = ATTACH.flatMap((s) => s.pts), ox = Math.min(...all.map((p) => p[0])), oy = Math.min(...all.map((p) => p[1]));
		return ATTACH.map((s) => ({ id: s.id, pts: s.pts.map(([x, y]) => [ox + (x - ox) * k, oy + (y - oy) * k] as const) }));
	};
	for (const [name, k] of [["half", 0.5], ["double", 2]] as const) {
		it(`the same word at ${name} size attaches as one group, every point as drawn`, async () => {
			const r = rig(`auto-word-${name}.md`);
			api?.setAutoAttach(true);
			for (const s of sized(k)) {
				r.write(s.id, s.pts, 150);
				vi.advanceTimersByTime(100);
			}
			const before = r.points();
			await r.pause((api?.AUTO_ATTACH_PAUSE_MS ?? 0) + 1);
			const list = r.records();
			console.info(`SEEN word-${name} groups ${JSON.stringify(list.map((a) => [a.strokeIds, r.lineOf(a)]))}`);
			expect(list.length, "one group").toBe(1);
			expect([...list[0]!.strokeIds].sort(), "every stroke of the word in it").toEqual(ATTACH.map((s) => s.id).sort());
			expect(r.points(), "zero snap: stored points unchanged").toBe(before);
		});
	}
});

const ROWS = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of plain words`);

describe("the reach has an upper limit, however tall the writing", () => {
	const groupsAfter = async (path: string, lines: number) => {
		const r = rig(path, ROWS);
		api?.setAutoAttach(true);
		const tall = r.write("tall", [[300, 200], [302, 600], [300, 1000]], 300);
		expect(tall.points.at(-1)!.y - tall.points[0]!.y, "premise: the first stroke is 20 lines tall").toBe(20 * LH);
		vi.advanceTimersByTime(100);
		const x = tall.bbox.x + tall.bbox.width + lines * LH;
		const short = r.write("short", [[x, 600], [x + 10, 594], [x + 20, 604], [x + 30, 600]], 100);
		expect(short.points[0]!.x - (tall.bbox.x + tall.bbox.width), "premise: the short stroke starts this far right of the tall one's box").toBe(lines * LH);
		await r.pause((api?.AUTO_ATTACH_PAUSE_MS ?? 0) + 1);
		const list = r.records();
		console.info(`SEEN limit-${lines} groups ${JSON.stringify(list.map((a) => [a.strokeIds, r.lineOf(a)]))}`);
		return list.map((a) => [...a.strokeIds].sort());
	};

	it("a stroke starting 4 lines off opens a new piece", async () => {
		expect(await groupsAfter("auto-limit-4.md", 4), "a group each").toEqual([["tall"], ["short"]]);
	});

	it("a stroke starting 2.5 lines off joins", async () => {
		expect(await groupsAfter("auto-limit-2-5.md", 2.5), "one group").toEqual([["short", "tall"]]);
	});
});

describe("the reach grows with the new stroke's own height too", () => {
	it("a short stroke, then inside the pause a tall one starting 2 lines off (more than a line, less than half its own height): one group, every point as drawn", async () => {
		const r = rig("auto-tall-after-short.md", ROWS);
		api?.setAutoAttach(true);
		const short = r.write("short", [[300, 600], [310, 594], [320, 604], [330, 600]], 100);
		vi.advanceTimersByTime(100);
		const x = short.bbox.x + short.bbox.width + 2 * LH;
		const tall = r.write("tall", [[x, 600], [x + 2, 700], [x, 800]], 200);
		const off = tall.points[0]!.x - (short.bbox.x + short.bbox.width), half = tall.bbox.height / 2;
		console.info(`SEEN tall-after-short off ${off} short height ${short.bbox.height} tall half ${half}`);
		expect(off, "premise: the tall stroke starts 2 lines right of the short one's box").toBe(2 * LH);
		expect(LH < off && off < half && half < 3 * LH, "premise: more than one line off, less than half the tall stroke's height, that half under 3 lines").toBe(true);
		expect(short.bbox.height / 2 < LH, "premise: half the short stroke's height is under a line, so its own box alone reaches one line").toBe(true);
		const before = r.points();
		await r.pause((api?.AUTO_ATTACH_PAUSE_MS ?? 0) + 1);
		const list = r.records();
		console.info(`SEEN tall-after-short groups ${JSON.stringify(list.map((a) => [a.strokeIds, r.lineOf(a)]))}`);
		expect(list.map((a) => [...a.strokeIds].sort()), "one group").toEqual([["short", "tall"]]);
		expect(r.points(), "zero snap: stored points unchanged").toBe(before);
	});
});
