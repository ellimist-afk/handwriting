/**
 * Blank lines that hold ink keep their editor height in read-only views: which runs
 * are kept, where their lines sit, and the room laid for them on a modelled layout whose margins collapse.
 */
import { describe, expect, it } from "vitest";
import type { InkStroke, LineAnchor } from "../ink/Stroke";
import { keptRuns, lineTopIn, splitLines, type BlockLines, type LineSpans } from "./EmbedInkLines";
import { holdBlankRoom, leadRoomOf, releaseBlankRoom } from "./EmbedInkMeasure";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";

const LINE = 24;
const SIG = { width: 668, fontPx: 16, charWidth: 0 };
const FM = ["---", "handwriting-page-id: 6a670000-0000-4000-8000-00000000000b", "---"];
const RUN1 = ["Warm air rises.", "", "", "", "", "Droplets merge."];

/** A stroke anchored on 1-based line n of `lines`, as the editor takes it. */
function anchored(lines: readonly string[], n: number, over: Partial<LineAnchor> = {}): InkStroke {
	const y = (n - 1) * LINE + 4;
	const above = aboveOf(newAboveRun(), n, (k) => lineKey(lines[k - 1]!));
	const a: LineAnchor = { line: n, top: (n - 1) * LINE, y, key: lineKey(lines[n - 1]!), width: 668, fontPx: 16, above, ...over };
	return { id: `k${n}`, tool: "pen", color: "#000", width: 2, createdAt: 0, points: [], bbox: { x: 8, y, width: 30, height: 4 }, lineAnchor: a } as InkStroke;
}

/** Spans of `lines` with one block per text line at the given tops, 24 px tall. */
function spansOf(lines: readonly string[], tops: readonly number[], skip: LineSpans["skip"] = []): LineSpans {
	const blocks: BlockLines[] = [];
	let k = 0;
	lines.forEach((t, i) => {
		if (t === "" || skip.some((r) => i >= r.from && i <= r.to)) return;
		const top = tops[k++]!;
		blocks.push({ lineStart: i, lineEnd: i, box: () => ({ top, height: LINE }), lineHeight: () => LINE });
	});
	return { lines, blocks, skip };
}

describe("which runs are kept", () => {
	const lines = splitLines(RUN1.join("\n"));
	const spans = spansOf(lines, [0, 40]);
	it("a stroke on a run line other than its last keeps the run, between its blocks", () => {
		expect(keptRuns([anchored(lines, 3)], spans, SIG)).toEqual([{ from: 1, to: 4, above: 0, below: 1 }]);
	});
	it("ink on the run's last line, on a word, or failing a guard keeps nothing", () => {
		expect(keptRuns([anchored(lines, 5)], spans, SIG)).toEqual([]);
		expect(keptRuns([anchored(lines, 1), anchored(lines, 6)], spans, SIG)).toEqual([]);
		expect(keptRuns([anchored(lines, 3, { key: 12345 })], spans, SIG)).toEqual([]);
		expect(keptRuns([anchored(lines, 3, { width: 400 })], spans, SIG)).toEqual([]);
	});
	it("a single blank line is never kept", () => {
		const one = splitLines("a\n\nb");
		expect(keptRuns([anchored(one, 2)], spansOf(one, [0, 40]), SIG)).toEqual([]);
	});
	it("a run that starts the note is kept from below the frontmatter", () => {
		const fm = splitLines([...FM, "", "", "", "Testing123"].join("\n"));
		const s = spansOf(fm, [0], [{ from: 0, to: 2 }]);
		expect(keptRuns([anchored(fm, 5)], s, SIG)).toEqual([{ from: 3, to: 5, above: -1, below: 0 }]);
	});
});

describe("a kept run's lines sit at their editor distance", () => {
	const lines = splitLines(RUN1.join("\n"));
	it("down from the block above, body lines", () => {
		const s = { ...spansOf(lines, [0, 120]), kept: [{ from: 1, to: 4, above: 0, below: 1, lineHeight: LINE }] };
		expect([1, 2, 3].map((i) => lineTopIn(s, i))).toEqual([24, 48, 72]);
		expect(lineTopIn(s, 4)).toBe(96);
	});
	it("up from the block below when the run starts the note", () => {
		const b = splitLines("\n\n\nTesting123");
		const s = { ...spansOf(b, [72]), kept: [{ from: 0, to: 2, above: -1, below: 0, lineHeight: LINE }] };
		expect([0, 1].map((i) => lineTopIn(s, i))).toEqual([0, 24]);
	});
});

/** A length as a browser's style keeps it: six significant digits, no trailing zeros ("144.00px" reads back "144px"). */
const browserLength = (v: string) => (Number.isFinite(parseFloat(v)) ? `${+parseFloat(v).toPrecision(6)}px` : v);

/**
 * A modelled column: blocks stacked, each child's 16 px margin collapsing with its own, our margins inline. `browser`: the
 * style keeps a length in its own text and the computed margin is the inline one, as in a browser. `line`: the line height.
 */
function column(n: number, browser = false, line = LINE) {
	const writes: string[] = [];
	const root = { tag: "root" } as unknown as HTMLElement;
	const els: HTMLElement[] = [];
	const own = (el: HTMLElement, prop: string) => parseFloat(el.style.getPropertyValue(prop)) || 0;
	const tops = () => {
		const out: number[] = [];
		let bottom = 0;
		for (let k = 0; k < els.length; k++) {
			const mt = Math.max(16, own(els[k]!, "margin-top"));
			const gap = k === 0 ? mt : Math.max(mt, Math.max(16, own(els[k - 1]!, "margin-bottom")));
			out.push(bottom + gap);
			bottom = out[k]! + line;
		}
		return out;
	};
	const view = {
		getComputedStyle: (el: HTMLElement) => ({
			getPropertyValue: (p: string) => (browser && el.style?.getPropertyValue(p)) || "0px",
			lineHeight: `${line}px`,
			fontSize: "16px",
		}),
	};
	for (let k = 0; k < n; k++) {
		const props = new Map<string, string>();
		// The style attribute as a browser keeps it: absent until a property is set, "" once the last one is removed.
		let attr: string | null = null;
		const text = () => [...props].map(([p, v]) => `${p}: ${v};`).join(" ");
		const el = {
			offsetParent: root,
			get offsetTop() { return tops()[k]!; },
			offsetHeight: line,
			firstElementChild: { tagName: "P", ownerDocument: { defaultView: view } },
			ownerDocument: { defaultView: view },
			getAttribute: (name: string) => (name === "style" ? attr : null),
			removeAttribute: (name: string) => {
				if (name !== "style") return;
				writes.push(`${k}:style-`);
				props.clear();
				attr = null;
			},
			style: {
				getPropertyValue: (p: string) => props.get(p) ?? "",
				setProperty: (p: string, v: string) => (writes.push(`${k}:${p}=${v}`), props.set(p, browser ? browserLength(v) : v), (attr = text())),
				removeProperty: (p: string) => {
					writes.push(`${k}:${p}-`);
					if (props.delete(p)) attr = text();
				},
			},
		} as unknown as HTMLElement;
		els.push(el);
	}
	return { root, els, writes, tops };
}

function blocksOf(els: readonly HTMLElement[], starts: readonly number[], line = LINE): BlockLines[] {
	return els.map((el, k) => ({ lineStart: starts[k]!, lineEnd: starts[k]!, node: el, box: () => null, lineHeight: () => line }));
}

describe("the room laid for a kept run", () => {
	it("puts the block below the run's lines under the block above, once, and gives it back", () => {
		const c = column(3);
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [0, 5, 7]), skip: [] };
		const run = { from: 1, to: 4, above: 0, below: 1 };
		const out = holdBlankRoom(c.root, spans, [run], true);
		expect(out).toEqual([{ ...run, lineHeight: LINE }]);
		const t = c.tops();
		expect(Math.abs(t[1]! - (t[0]! + LINE) - 4 * LINE)).toBeLessThan(0.5);
		expect(t[2]! - (t[1]! + LINE)).toBe(16);
		const n = c.writes.length;
		holdBlankRoom(c.root, spans, [run], true);
		expect(c.writes.length).toBe(n);
		holdBlankRoom(c.root, spans, [], true);
		expect(c.tops()[1]! - (c.tops()[0]! + LINE)).toBe(16);
		expect(c.els[0]!.style.getPropertyValue("margin-bottom")).toBe("");
	});
	it("reads only when told not to write", () => {
		const c = column(2);
		holdBlankRoom(c.root, { lines: [], blocks: blocksOf(c.els, [0, 4]), skip: [] }, [{ from: 1, to: 3, above: 0, below: 1 }], false);
		expect(c.writes).toEqual([]);
	});
	it("a run that starts the note moves the first block down by its lines, and the print frame keeps the room's top", () => {
		const c = column(1);
		const base = c.tops()[0]!;
		holdBlankRoom(c.root, { lines: [], blocks: blocksOf(c.els, [8]), skip: [] }, [{ from: 0, to: 7, above: -1, below: 0 }], true);
		expect(Math.abs(c.tops()[0]! - base - 8 * LINE)).toBeLessThan(0.5);
		expect(Math.abs(leadRoomOf(c.root, c.els[0]!) - 8 * LINE)).toBeLessThan(0.5);
		releaseBlankRoom(c.root);
		expect(c.tops()[0]).toBe(base);
		expect(leadRoomOf(c.root, c.els[0]!)).toBe(0);
	});
	it("a run that starts the note keeps one run's room through repeated placements when the style rewrites the margin's text, and gives it back", () => {
		const c = column(1, true);
		const base = c.tops()[0]!;
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [8]), skip: [] };
		const run = { from: 0, to: 7, above: -1, below: 0 };
		for (let k = 0; k < 6; k++) holdBlankRoom(c.root, spans, [run], true);
		expect(Math.abs(c.tops()[0]! - base - 8 * LINE)).toBeLessThan(0.5);
		expect(Math.abs(leadRoomOf(c.root, c.els[0]!) - 8 * LINE)).toBeLessThan(0.5);
		const n = c.writes.length;
		holdBlankRoom(c.root, spans, [run], true);
		expect(c.writes.length).toBe(n);
		releaseBlankRoom(c.root);
		expect(c.tops()[0]).toBe(base);
		expect(c.els[0]!.style.getPropertyValue("margin-top")).toBe("");
	});
	it("a run between blocks keeps its room through repeated placements when the style rewrites the margin's text, and gives it back", () => {
		const c = column(3, true);
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [0, 5, 7]), skip: [] };
		const run = { from: 1, to: 4, above: 0, below: 1 };
		for (let k = 0; k < 6; k++) holdBlankRoom(c.root, spans, [run], true);
		const t = c.tops();
		expect(Math.abs(t[1]! - (t[0]! + LINE) - 4 * LINE)).toBeLessThan(0.5);
		releaseBlankRoom(c.root);
		expect(c.tops()[1]! - (c.tops()[0]! + LINE)).toBe(16);
		expect(c.els[0]!.style.getPropertyValue("margin-bottom")).toBe("");
	});
	it("a run that starts the note keeps one run's room when the margin's text loses a trailing zero (159.50px reads 159.5px), and gives it back", () => {
		const half = 20.5;
		const c = column(1, true, half);
		const base = c.tops()[0]!;
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [7], half), skip: [] };
		const run = { from: 0, to: 6, above: -1, below: 0 };
		for (let k = 0; k < 6; k++) holdBlankRoom(c.root, spans, [run], true);
		expect(c.els[0]!.style.getPropertyValue("margin-top")).toBe("159.5px");
		expect(Math.abs(c.tops()[0]! - base - 7 * half)).toBeLessThan(0.5);
		expect(Math.abs(leadRoomOf(c.root, c.els[0]!) - 7 * half)).toBeLessThan(0.5);
		releaseBlankRoom(c.root);
		expect(c.tops()[0]).toBe(base);
		expect(c.els[0]!.style.getPropertyValue("margin-top")).toBe("");
	});
	it("a run between blocks keeps its room when the margin's text loses a trailing zero (61.50px reads 61.5px), and gives it back", () => {
		const half = 20.5;
		const c = column(3, true, half);
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [0, 4, 6], half), skip: [] };
		const run = { from: 1, to: 3, above: 0, below: 1 };
		for (let k = 0; k < 6; k++) holdBlankRoom(c.root, spans, [run], true);
		expect(c.els[0]!.style.getPropertyValue("margin-bottom")).toBe("61.5px");
		const t = c.tops();
		expect(Math.abs(t[1]! - (t[0]! + half) - 3 * half)).toBeLessThan(0.5);
		releaseBlankRoom(c.root);
		expect(c.tops()[1]! - (c.tops()[0]! + half)).toBe(16);
		expect(c.els[0]!.style.getPropertyValue("margin-bottom")).toBe("");
	});
	it("the first block holds a leading run's room and the room of a run right under it, once, and gives each back", () => {
		const c = column(3);
		const base = c.tops()[0]!;
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [2, 5, 7]), skip: [] };
		const lead = { from: 0, to: 1, above: -1, below: 0 }, mid = { from: 3, to: 4, above: 0, below: 1 };
		holdBlankRoom(c.root, spans, [lead, mid], true);
		const t = c.tops();
		expect(Math.abs(t[1]! - (t[0]! + LINE) - 2 * LINE)).toBeLessThan(0.5);
		expect(Math.abs(t[0]! - base - 2 * LINE)).toBeLessThan(0.5);
		expect(Math.abs(leadRoomOf(c.root, c.els[0]!) - 2 * LINE)).toBeLessThan(0.5);
		const n = c.writes.length;
		holdBlankRoom(c.root, spans, [lead, mid], true);
		expect(c.writes.length).toBe(n);
		holdBlankRoom(c.root, spans, [mid], true);
		expect(c.tops()[0]).toBe(base);
		expect(leadRoomOf(c.root, c.els[0]!)).toBe(0);
		expect(Math.abs(c.tops()[1]! - (c.tops()[0]! + LINE) - 2 * LINE)).toBeLessThan(0.5);
		releaseBlankRoom(c.root);
		expect(c.tops()[1]! - (c.tops()[0]! + LINE)).toBe(16);
		expect(c.els[0]!.style.getPropertyValue("margin-top")).toBe("");
		expect(c.els[0]!.style.getPropertyValue("margin-bottom")).toBe("");
	});
	it("a room given back leaves no style attribute on a block that had none, by a placement or by the release", () => {
		const c = column(3, true);
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [2, 5, 7]), skip: [] };
		const lead = { from: 0, to: 1, above: -1, below: 0 }, mid = { from: 3, to: 4, above: 0, below: 1 };
		holdBlankRoom(c.root, spans, [mid], true);
		expect(c.els[0]!.getAttribute("style")).not.toBeNull();
		holdBlankRoom(c.root, spans, [], true);
		expect(c.els[0]!.getAttribute("style")).toBeNull();
		holdBlankRoom(c.root, spans, [lead], true);
		expect(c.els[0]!.getAttribute("style")).not.toBeNull();
		releaseBlankRoom(c.root);
		expect(c.els[0]!.getAttribute("style")).toBeNull();
	});
	it("a room given back keeps the style attribute a block had of its own", () => {
		const c = column(3, true);
		c.els[0]!.style.setProperty("color", "red");
		const own = c.els[0]!.getAttribute("style");
		const spans: LineSpans = { lines: [], blocks: blocksOf(c.els, [0, 5, 7]), skip: [] };
		holdBlankRoom(c.root, spans, [{ from: 1, to: 4, above: 0, below: 1 }], true);
		holdBlankRoom(c.root, spans, [], true);
		expect(c.els[0]!.getAttribute("style")).toBe(own);
	});
});
