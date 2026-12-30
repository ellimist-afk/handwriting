import { afterEach, describe, expect, it } from "vitest";
import type { InkStroke, LineAnchor } from "../ink/Stroke";
import { emptyPage, serializePage, type ImageData } from "../model/PageData";
import { forgetImages, provideImages } from "../images/NoteImageExport";
import { packed } from "../images/NoteImageFollow";
import { initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkLineSignature, placeStrokes } from "./EmbedInk";
import { splitLines } from "./EmbedInkLines";
import { blocksAboveRuns, holdsBlankRoom, lineSources, type HeldTops } from "./EmbedInkMeasure";
import { targetAt, type AttachmentData } from "./InkAttachments";
import type { InlineInkStore } from "./InlineInkStore";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";

const LINE = 24;
const MARGIN = 16;
const PATH = "pictures.md";
const NEAR = 2;

interface Note {
	text: string;
	blocks: readonly (readonly [number, number, string?, number?])[];
	editorTop(i: number): number;
	unrendered?: readonly number[];
	column?: number;
}

const RAIN: Note = {
	text: "# Rain chart\n\nRain fell most in the winter months.\n\nThe dry months were June and July.\n\n\n\n\n\n\n\n\n\nSummer storms were short but heavy.\n",
	blocks: [[0, 30, "H1"], [2, LINE], [4, LINE], [14, LINE]],
	editorTop: (i) => (i === 0 ? 0 : 32 + (i - 1) * LINE),
};
const SUMMER = 3;
const CHART: ImageData = { id: "chart", x: 150, y: 150, width: 400, height: 240, z: 0 };

const plain = (text: string, blocks: Note["blocks"]): Note => ({ text, blocks, editorTop: (i) => i * LINE });

type Kind = "own" | "embed" | "popover" | "print";

function rig(note: Note, kind: Kind = "own") {
	const writes: string[] = [];
	const view = {
		print: false,
		getComputedStyle: () => ({ getPropertyValue: () => "0px", lineHeight: `${LINE}px`, fontSize: "16px" }),
		matchMedia: () => ({ matches: view.print }),
	};
	const boxed = kind === "embed" || kind === "popover";
	const root = {
		classList: { contains: (c: string) => c === (boxed ? "markdown-embed-content" : "markdown-preview-view") },
		querySelector: (sel: string) => (kind === "own" && sel.includes("markdown-preview-sizer") ? { offsetParent: null } : null),
		closest: (sel: string) => (boxed && sel.includes(".markdown-embed")) || (kind === "popover" && sel.includes(".popover")) ? {} : null,
		ownerDocument: { defaultView: view },
	} as unknown as HTMLElement;
	const els: HTMLElement[] = [];
	const column = note.column === undefined ? null : { clientWidth: note.column, ownerDocument: { defaultView: view } };
	const own = (el: HTMLElement, prop: string) => parseFloat(el.style.getPropertyValue(prop)) || 0;
	const tops = () => {
		const out: number[] = [];
		let bottom = 0;
		for (let k = 0; k < els.length; k++) {
			const mt = own(els[k]!, "margin-top");
			const gap = k === 0 ? mt : Math.max(MARGIN, mt, own(els[k - 1]!, "margin-bottom"));
			out.push(bottom + gap);
			bottom = out[k]! + note.blocks[k]![1];
		}
		return out;
	};
	note.blocks.forEach(([, height, tag], k) => {
		const props = new Map<string, string>();
		let attr: string | null = null;
		const text = () => [...props].map(([p, v]) => `${p}: ${v};`).join(" ");
		els.push({
			offsetParent: root,
			...(column ? { parentElement: column } : {}),
			get offsetTop() { return tops()[k]!; },
			offsetHeight: height,
			isConnected: true,
			firstElementChild: { tagName: tag ?? "P", ownerDocument: { defaultView: view } },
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
				setProperty: (p: string, v: string) => (writes.push(`${k}:${p}=${v}`), props.set(p, v), (attr = text())),
				removeProperty: (p: string) => {
					writes.push(`${k}:${p}-`);
					if (props.delete(p)) attr = text();
				},
			},
		} as unknown as HTMLElement);
	});
	lineSources.set(root, new Map(els.flatMap((el, k) => {
		if (note.unrendered?.includes(k)) return [];
		const [line, , , last] = note.blocks[k]!;
		return [[el, { section: () => ({ text: note.text, lineStart: line, lineEnd: last ?? line }), cached: () => null }] as const];
	})));
	const gaps = () => tops().slice(1).map((t, k) => t - (tops()[k]! + note.blocks[k]![1]));
	return { root, els, writes, tops, gaps, view };
}

let images: ImageData[] = [];
let records: AttachmentData[] = [];
provideImages({ images: () => images, byPath: new Map() } as unknown as InlineInkStore, {}, () => {});
initEmbedInkAttachments(() => records);
afterEach(() => {
	images = [];
	records = [];
	initEmbedInkLineSignature(null);
	initEmbedInkColumnWidth(() => null);
});

function place(r: ReturnType<typeof rig>, strokes: readonly InkStroke[], held?: HeldTops) {
	return placeStrokes(r.root, strokes, held, 1, PATH);
}
const shownY = (placed: ReturnType<typeof place>, id: string) => placed.images?.find((i) => i.id === id)?.y ?? NaN;

function anchored(note: Note, id: string, i: number, dy = 4, height = 12): InkStroke {
	const lines = splitLines(note.text);
	const y = note.editorTop(i) + dy;
	const a: LineAnchor = { line: i + 1, top: note.editorTop(i), y, key: lineKey(lines[i]!), width: 668, fontPx: 16, above: aboveOf(newAboveRun(), i + 1, (k) => lineKey(lines[k - 1]!)) };
	return { id, tool: "pen", color: "#000", width: 2, createdAt: 1, points: [{ x: 300, y: y + 2, pressure: 0.5, t: 0 }, { x: 340, y: y + height - 2, pressure: 0.5, t: 1 }], bbox: { x: 298, y, width: 44, height }, lineAnchor: a } as InkStroke;
}

function moved(note: Note, id: string, i: number, move: number, dy = 4): InkStroke {
	const s = anchored(note, id, i, dy - move);
	return { ...s, lineAnchor: { ...s.lineAnchor!, top: note.editorTop(i) - move } };
}

function lineTarget(note: Note, i: number) {
	const lines = splitLines(note.text);
	const from = lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
	return targetAt(note.text, from, from + lines[i]!.length, "range");
}

function pinTo(note: Note, image: ImageData, i: number): AttachmentData {
	const lines = splitLines(note.text);
	const from = lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
	return packed({ v: 3, id: "pin-" + image.id, image: image.id, ref: { x: 0, y: note.editorTop(i) }, probe: { id: image.id, x: image.x, y: image.y },
		layout: { width: 668, font: 16 }, target: targetAt(note.text, from, from + lines[i]!.length, "range") });
}

describe("cells: a picture keeps its lines in reading view and print", () => {
	it("picture-across-run-ink-above: the rain chart, the last paragraph stays 194 px under the picture's top", () => {
		const r = rig(RAIN);
		images = [CHART];
		const placed = place(r, [anchored(RAIN, "phrase", 2)]);
		expect(RAIN.editorTop(14) - CHART.y, "premise: the editor's distance").toBe(194);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194), `last paragraph ${r.tops()[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
	});

	it("picture-across-run-no-ink: the rain chart with no stroke, the same within the heading's 2 px", () => {
		const r = rig(RAIN);
		images = [CHART];
		const placed = place(r, []);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194), `last paragraph ${r.tops()[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
	});

	it("pinned-picture-across-run: a picture pinned to \"The dry months\" keeps the run under it open", () => {
		const r = rig(RAIN);
		images = [CHART];
		records = [pinTo(RAIN, CHART, 4)];
		const placed = place(r, []);
		expect(r.gaps()[2], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194)).toBeLessThanOrEqual(NEAR);
	});

	it("picture-beside-eleventh-paragraph-no-ink: the picture's top is at the top of the paragraph it sits beside", () => {
		const blocks = Array.from({ length: 11 }, (_, k) => [2 * k, LINE] as const);
		const note = plain(Array.from({ length: 11 }, (_, k) => `Paragraph ${k + 1}.`).join("\n\n"), blocks);
		const r = rig(note);
		images = [{ id: "beside", x: 400, y: note.editorTop(20), width: 200, height: LINE, z: 0 }];
		const placed = place(r, []);
		expect(r.tops()[10], "premise: the view lays the paragraphs 40 px apart").toBe(400);
		expect(Math.abs(shownY(placed, "beside") - r.tops()[10]!)).toBeLessThanOrEqual(NEAR);
	});

	it("picture-under-empty-run: a run nothing lies across folds, and the picture stays beside the paragraph under it", () => {
		const note = plain("Alpha.\n\n\n\n\n\nBeta.\n\nGamma.\n", [[0, LINE], [6, LINE], [8, LINE]]);
		const r = rig(note);
		images = [{ id: "gamma", x: 400, y: note.editorTop(8), width: 200, height: LINE, z: 0 }];
		const placed = place(r, [anchored(note, "alpha", 0)]);
		expect(r.gaps()[0], "the run nothing lies across keeps its paragraph margin").toBe(MARGIN);
		expect(Math.abs(shownY(placed, "gamma") - r.tops()[2]!), `Gamma ${r.tops()[2]}, picture ${shownY(placed, "gamma")}`).toBeLessThanOrEqual(NEAR);
	});

	it("picture-run-room-laid-once: nine lines of room, a second placement writes nothing, removing the picture gives the margin back", () => {
		const r = rig(RAIN);
		const ink = [anchored(RAIN, "phrase", 2)];
		images = [CHART];
		place(r, ink);
		expect(r.gaps()[2], "the room is nine body lines").toBeCloseTo(9 * LINE, 0);
		const n = r.writes.length;
		place(r, ink);
		expect(r.writes.length, "a second placement writes nothing").toBe(n);
		images = [];
		place(r, ink);
		expect(r.gaps()[2], "the picture removed, the margin is given back").toBe(MARGIN);
		expect(r.els[2]!.style.getPropertyValue("margin-bottom")).toBe("");
	});

	it("picture-run-room-in-print: the print folds the room into the block above, and the paged placement keeps the block below's distance", () => {
		const r = rig(RAIN);
		images = [CHART];
		place(r, []);
		expect(blocksAboveRuns(r.root), "the block above the run carries the room a print folds").toEqual([r.els[2]]);
		const tops = r.tops();
		r.view.print = true;
		const placed = place(r, [], { blocks: r.els, tops: tops.map((t) => t - tops[0]!) });
		expect(Math.abs(tops[SUMMER]! - tops[0]! - shownY(placed, "chart") - 194), `held ${tops[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
	});

	it("two-disjoint-runs: only the run a picture lies across keeps its editor height", () => {
		const note = plain("Alpha.\n\n\n\n\nBeta.\n\n\n\n\nGamma.\n", [[0, LINE], [5, LINE], [10, LINE]]);
		const r = rig(note);
		images = [{ id: "second", x: 300, y: note.editorTop(6) + 6, width: 200, height: 60, z: 0 }];
		const placed = place(r, []);
		expect(r.gaps(), "the first run folds, the second keeps its four lines").toEqual([MARGIN, 4 * LINE]);
		expect(Math.abs(r.tops()[2]! - shownY(placed, "second") - (note.editorTop(10) - note.editorTop(6) - 6))).toBeLessThanOrEqual(NEAR);
	});

	it("two-pictures-in-one-run: the run gets one margin, laid once", () => {
		const r = rig(RAIN);
		const small: ImageData = { id: "small", x: 20, y: 200, width: 100, height: 60, z: 1 };
		images = [CHART, small];
		const placed = place(r, []);
		expect(r.gaps()[2], "one room of nine lines, not two").toBeCloseTo(9 * LINE, 0);
		expect(new Set(r.writes.map((w) => w.split("=")[0])), "one margin carries it").toEqual(new Set(["2:margin-bottom"]));
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "small") - (RAIN.editorTop(14) - small.y))).toBeLessThanOrEqual(NEAR);
		const n = r.writes.length;
		place(r, []);
		expect(r.writes.length).toBe(n);
	});

	it("move-away-then-undo: the room goes when the picture moves off the run and comes back once on undo", () => {
		const r = rig(RAIN);
		images = [CHART];
		place(r, []);
		expect(r.gaps()[2], "across the run: kept").toBeCloseTo(9 * LINE, 0);
		images = [{ ...CHART, y: RAIN.editorTop(14) + 6, height: 12 }];
		const moved = place(r, []);
		expect(r.gaps()[2], "moved away: folded").toBe(MARGIN);
		expect(Math.abs(shownY(moved, "chart") - r.tops()[SUMMER]! - 6)).toBeLessThanOrEqual(NEAR);
		images = [CHART];
		const back = place(r, []);
		expect(r.gaps()[2], "undo: kept again").toBeCloseTo(9 * LINE, 0);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(back, "chart") - 194)).toBeLessThanOrEqual(NEAR);
		const n = r.writes.length;
		place(r, []);
		expect(r.writes.length, "laid once").toBe(n);
	});
});

const TYPED = plain("Intro.\n\nNew one.\n\nBeta.\n\nGamma.\n\n\n\n\nDelta.\n", [[0, LINE], [2, LINE], [4, LINE], [6, LINE], [11, LINE]]);
const MOVE = 2 * LINE;
const GAMMA: ImageData = { id: "gamma", x: 400, y: TYPED.editorTop(6), width: 200, height: 20, z: 0 };
const ACROSS: ImageData = { id: "across", x: 400, y: TYPED.editorTop(9) + 6, width: 200, height: 30, z: 0 };

function keptMoveCell(ink: readonly InkStroke[], others: readonly ImageData[]) {
	const r = rig(TYPED);
	images = [...others, GAMMA];
	const beside = place(r, ink);
	expect(beside.strokes[0]!.bbox.y - r.tops()[2]!, "premise: the ink is shown on Beta").toBeCloseTo(4, 6);
	expect(Math.abs(shownY(beside, "gamma") - r.tops()[3]!), `Gamma ${r.tops()[3]}, picture ${shownY(beside, "gamma")}`).toBeLessThanOrEqual(NEAR);
	expect(r.gaps(), "a picture beside Gamma keeps no run open").toEqual([MARGIN, MARGIN, MARGIN, MARGIN]);
	images = [...others, ACROSS];
	const across = place(r, ink);
	expect(r.gaps()[3], "a picture across the run under Gamma keeps it at its editor height").toBeCloseTo(4 * LINE, 0);
	expect(Math.abs(r.tops()[4]! - shownY(across, "across") - (TYPED.editorTop(11) - ACROSS.y)), `Delta ${r.tops()[4]}, picture ${shownY(across, "across")}`).toBeLessThanOrEqual(NEAR);
}

describe("cells: ink shown at a kept move above a free picture, and a list", () => {
	it("attached-ink-kept-move-above-free-picture: a group shown 48 lower than stored leaves the picture under it on its line", () => {
		const ink = [moved(TYPED, "beta-a", 4, MOVE), moved(TYPED, "beta-b", 4, MOVE, 8)];
		records = [{ v: 1, id: "att-beta", strokeIds: ["beta-a", "beta-b"], target: lineTarget(TYPED, 4), ref: { x: 0, y: TYPED.editorTop(4) - MOVE },
			layout: { width: 668, font: 16 }, probe: { id: "beta-a", x: 300, y: ink[0]!.points[0]!.y }, shown: { dx: 0, dy: MOVE } }];
		keptMoveCell(ink, []);
	});

	it("riding-stroke-kept-move-above-free-picture: a stroke riding a picture pinned to Beta, both shown 48 lower, the same", () => {
		const stamp: ImageData = { id: "stamp", x: 20, y: TYPED.editorTop(4) - MOVE + 2, width: 40, height: 16, z: 1 };
		const ref = { x: 0, y: TYPED.editorTop(4) - MOVE }, shown = { dx: 0, dy: MOVE };
		records = [
			packed({ v: 3, id: "pin-stamp", image: "stamp", ref, probe: { id: "stamp", x: stamp.x, y: stamp.y }, layout: { width: 668, font: 16 }, target: lineTarget(TYPED, 4), shown }),
			packed({ v: 3, id: "ride-stamp", strokeIds: ["ride"], target: { kind: "image", image: "stamp" }, ref, shown }),
		];
		keptMoveCell([moved(TYPED, "ride", 4, MOVE)], [stamp]);
	});

	it("picture-beside-a-list-item: a picture beside a list's third item sits beside it, and keeps the run under the list open", () => {
		const note = plain("Intro.\n\n- one\n- two\n- three\n\n\n\n\nOutro.\n", [[0, LINE], [2, 3 * LINE, "UL", 4], [9, LINE]]);
		const r = rig(note);
		const three: ImageData = { id: "three", x: 400, y: note.editorTop(4), width: 200, height: 100, z: 0 };
		images = [three];
		const placed = place(r, []);
		expect(r.gaps()[1], "the run under the list at its editor height").toBeCloseTo(4 * LINE, 0);
		expect(Math.abs(shownY(placed, "three") - (r.tops()[1]! + 2 * LINE)), `third item ${r.tops()[1]! + 2 * LINE}, picture ${shownY(placed, "three")}`).toBeLessThanOrEqual(NEAR);
		expect(Math.abs(r.tops()[2]! - shownY(placed, "three") - (note.editorTop(9) - three.y))).toBeLessThanOrEqual(NEAR);
	});
});

describe("controls", () => {
	it("control-stroke-in-run-keeps-run: ink anchored on a run line keeps it, no picture", () => {
		const r = rig(RAIN);
		place(r, [anchored(RAIN, "in-run", 7)]);
		expect(r.gaps()[2]).toBeCloseTo(9 * LINE, 0);
	});

	it("control-ink-only-note: the placement key and the margins written are as before, with an empty run present", () => {
		const note = plain("Alpha.\n\n\n\nBeta.\n\n\n\nGamma.\n", [[0, LINE], [4, LINE], [8, LINE]]);
		const r = rig(note);
		const placed = place(r, [anchored(note, "k0", 2), anchored(note, "k1", 8)]);
		expect(placed.key).toBe("1:-56.00;");
		expect(r.writes).toEqual(["0:margin-bottom=56.00px", "0:margin-bottom=72.00px"]);
		expect(r.gaps()).toEqual([72, MARGIN]);
	});

	it("control-single-blank-line-never-kept: ink on a single blank line keeps nothing", () => {
		const note = plain("Alpha.\n\nBeta.\n", [[0, LINE], [2, LINE]]);
		const r = rig(note);
		place(r, [anchored(note, "between", 1)]);
		expect(holdsBlankRoom(r.root)).toBe(false);
		expect(r.writes).toEqual([]);
	});

	it("control-picture-across-no-run: a picture beside a paragraph above an empty run lays no room", () => {
		const note = plain("Alpha.\n\n\n\n\nBeta.\n", [[0, LINE], [5, LINE]]);
		const r = rig(note);
		images = [{ id: "alpha", x: 300, y: 2, width: 100, height: 20, z: 0 }];
		place(r, []);
		expect(holdsBlankRoom(r.root)).toBe(false);
		expect(r.writes).toEqual([]);
	});

	it("control-picture-beside-one-empty-line: a picture across a single blank line lays no room", () => {
		const note = plain("Alpha.\n\nBeta.\n\nGamma.\n", [[0, LINE], [2, LINE], [4, LINE]]);
		const r = rig(note);
		images = [{ id: "one", x: 300, y: note.editorTop(1) + 4, width: 100, height: 16, z: 0 }];
		place(r, []);
		expect(holdsBlankRoom(r.root)).toBe(false);
		expect(r.writes).toEqual([]);
	});

	it("control-picture-over-a-paragraph: a picture over a paragraph lays no room", () => {
		const note = plain("Alpha.\n\nBeta is a longer paragraph.\n\n\n\nGamma.\n", [[0, LINE], [2, LINE], [6, LINE]]);
		const r = rig(note);
		images = [{ id: "over", x: 0, y: note.editorTop(2), width: 600, height: LINE, z: 0 }];
		place(r, []);
		expect(holdsBlankRoom(r.root)).toBe(false);
		expect(r.writes).toEqual([]);
	});

	it("control-anchored-ink-under-a-picture-run: ink on the last paragraph stays on its line", () => {
		const r = rig(RAIN);
		images = [CHART];
		const ink = anchored(RAIN, "summer", 14);
		const placed = place(r, [ink]);
		const shown = placed.strokes[0]!;
		expect(shown.bbox.y - r.tops()[SUMMER]!).toBeCloseTo(4, 6);
	});

	it("control-saved-bytes: placing a note's ink and pictures in reading view and print writes nothing stored", () => {
		const r = rig(RAIN);
		const ink = [anchored(RAIN, "phrase", 2), anchored(RAIN, "summer", 14)];
		images = [CHART, { id: "pinned", x: 20, y: 110, width: 60, height: 40, z: 1 }];
		records = [pinTo(RAIN, images[1]!, 4)];
		const page = { ...emptyPage("6a670000-0000-4000-8000-0000000000aa"), strokes: ink, images, attachments: records };
		const bytes = serializePage(page);
		const tops = r.tops();
		place(r, ink);
		r.view.print = true;
		place(r, ink, { blocks: r.els, tops: tops.map((t) => t - tops[0]!) });
		expect(serializePage(page)).toBe(bytes);
	});
});

describe("a walk that cannot be exact: the picture placed as before, no run kept", () => {
	function noFurtherOff(placed: ReturnType<typeof place>, id: string, y: number, borrowed: number, paragraph: number): number {
		const before = Math.abs(y + borrowed - paragraph);
		expect(Math.abs(shownY(placed, id) - paragraph), `paragraph ${paragraph}, picture ${shownY(placed, id)}, before ${y + borrowed}`).toBeLessThanOrEqual(before + 1e-6);
		return before;
	}

	const NARROW: Note = { ...plain("Alpha is a sentence long enough to wrap onto two rows in a narrow view.\n\nBeta.\n\nGamma.\n\n\n\n\nDelta.\n",
		[[0, 2 * LINE], [2, LINE], [4, LINE], [9, LINE]]), column: 400 };

	it("narrower-view-rewraps: in a view narrower than the anchors' column, pictures beside Gamma and beside Delta are placed as before, and the run above Delta stays folded", () => {
		const r = rig(NARROW);
		const ink = anchored(NARROW, "alpha", 0);
		images = [{ id: "gamma", x: 300, y: NARROW.editorTop(4), width: 100, height: 20, z: 0 }];
		const gamma = place(r, [ink]);
		const borrowed = gamma.strokes[0]!.bbox.y - ink.bbox.y;
		expect(borrowed, "premise: the ink on Alpha is shown where it was drawn").toBe(0);
		expect(r.gaps(), "no run kept").toEqual([MARGIN, MARGIN, MARGIN]);
		expect(noFurtherOff(gamma, "gamma", NARROW.editorTop(4), borrowed, r.tops()[2]!), "premise: before, 8 px off Gamma").toBe(8);
		images = [{ id: "delta", x: 300, y: NARROW.editorTop(9), width: 100, height: 20, z: 0 }];
		const delta = place(r, [ink]);
		expect(r.gaps(), "the run above Delta stays folded: nothing lies across it in the editor").toEqual([MARGIN, MARGIN, MARGIN]);
		expect(noFurtherOff(delta, "delta", NARROW.editorTop(9), borrowed, r.tops()[3]!), "premise: before, 72 px off Delta").toBe(72);
	});

	it("control-view-at-the-anchors-column: a view as wide as the anchors' column walks, and the rain chart's last paragraph stays 194 px under the picture", () => {
		const r = rig({ ...RAIN, column: 668 });
		images = [CHART];
		const placed = place(r, [anchored(RAIN, "phrase", 2)]);
		expect(r.gaps()[2], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194), `last paragraph ${r.tops()[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
	});

	const LONG = "A long paragraph that the editor wraps onto five rows, above the part of the note the view has drawn so far.";
	const virtualised = (text: string, blocks: Note["blocks"]): Note => ({ text, blocks, unrendered: [0], editorTop: (i) => (i === 0 ? 0 : (i + 4) * LINE) });
	const SHORT = virtualised(`${LONG}\n\nBeta.\n\nGamma.\n`, [[0, 5 * LINE], [2, LINE], [4, LINE]]);
	const RUN = virtualised(`${LONG}\n\nBeta.\n\nGamma.\n\n\n\n\nDelta.\n`, [[0, 5 * LINE], [2, LINE], [4, LINE], [9, LINE]]);

	it("virtualised-view-unrendered-paragraph: a five-row paragraph above, not drawn yet, leaves the picture beside Gamma where it was placed before", () => {
		const r = rig(SHORT);
		images = [{ id: "gamma", x: 300, y: SHORT.editorTop(4), width: 100, height: 20, z: 0 }];
		const placed = place(r, []);
		expect(r.gaps(), "no run kept").toEqual([MARGIN, MARGIN]);
		expect(noFurtherOff(placed, "gamma", SHORT.editorTop(4), 0, r.tops()[2]!), "premise: before, 16 px off Gamma").toBe(16);
	});

	it("virtualised-view-delta-stays: with the five-row paragraph not drawn yet, a picture beside Gamma keeps the run under Gamma folded, and Delta does not drop", () => {
		const r = rig(RUN);
		images = [{ id: "gamma", x: 300, y: RUN.editorTop(4), width: 100, height: 20, z: 0 }];
		const placed = place(r, []);
		expect(r.gaps(), "Delta does not drop: nothing lies across the run in the editor").toEqual([MARGIN, MARGIN, MARGIN]);
		expect(noFurtherOff(placed, "gamma", RUN.editorTop(4), 0, r.tops()[2]!), "premise: before, 16 px off Gamma").toBe(16);
	});

	it("control-virtualised-ink-under-the-unrendered-paragraph: ink on Beta starts the walk under the paragraph not drawn, so pictures keep their lines and the run", () => {
		const r = rig(RUN);
		const ink = [anchored(RUN, "beta", 2)];
		images = [{ id: "gamma", x: 300, y: RUN.editorTop(4), width: 100, height: 20, z: 0 }];
		const beside = place(r, ink);
		expect(Math.abs(shownY(beside, "gamma") - r.tops()[2]!), `Gamma ${r.tops()[2]}, picture ${shownY(beside, "gamma")}`).toBeLessThanOrEqual(NEAR);
		expect(r.gaps(), "a picture beside Gamma keeps no run").toEqual([MARGIN, MARGIN, MARGIN]);
		const across: ImageData = { id: "across", x: 300, y: RUN.editorTop(6) + 6, width: 100, height: 60, z: 0 };
		images = [across];
		const placed = place(r, ink);
		expect(r.gaps()[2], "a picture across the run under Gamma keeps it at its editor height").toBeCloseTo(4 * LINE, 0);
		expect(Math.abs(r.tops()[3]! - shownY(placed, "across") - (RUN.editorTop(9) - across.y)), `Delta ${r.tops()[3]}, picture ${shownY(placed, "across")}`).toBeLessThanOrEqual(NEAR);
	});

	it("control-comment-and-footnote-walked: a two-line comment and a footnote definition above, which no view draws in place, are walked as the editor's lines", () => {
		const note = plain("%% A comment that runs\nover two lines. %%\n\n[^1]: A footnote, drawn at the note's end.\n\nBeta.\n\nGamma.\n", [[5, LINE], [7, LINE]]);
		const r = rig(note);
		images = [{ id: "gamma", x: 300, y: note.editorTop(7), width: 100, height: 20, z: 0 }];
		const placed = place(r, []);
		expect(Math.abs(shownY(placed, "gamma") - r.tops()[1]!), `Gamma ${r.tops()[1]}, picture ${shownY(placed, "gamma")}`).toBeLessThanOrEqual(NEAR);
	});

	const BESIDE_GAMMA: ImageData = { id: "gamma", x: 300, y: NARROW.editorTop(4), width: 100, height: 20, z: 0 };
	const BESIDE_DELTA: ImageData = { id: "delta", x: 300, y: NARROW.editorTop(9), width: 100, height: 20, z: 0 };

	it("narrower-embed-no-ink: an embed of the note at another width, no ink and no editor open, places the picture beside Gamma as before and keeps no run", () => {
		const r = rig(NARROW, "embed");
		images = [BESIDE_GAMMA];
		const placed = place(r, []);
		expect(r.gaps(), "no run kept").toEqual([MARGIN, MARGIN, MARGIN]);
		expect(noFurtherOff(placed, "gamma", BESIDE_GAMMA.y, 0, r.tops()[2]!), "premise: before, 8 px off Gamma").toBe(8);
	});

	it("narrower-hover-or-print-no-ink: a hover preview and a print at another width, no ink and no editor open, place the picture beside Gamma as before and keep no run", () => {
		for (const kind of ["popover", "print"] as const) {
			const r = rig(NARROW, kind);
			images = [BESIDE_GAMMA];
			const placed = place(r, []);
			expect(r.gaps(), `${kind}: no run kept`).toEqual([MARGIN, MARGIN, MARGIN]);
			expect(noFurtherOff(placed, "gamma", BESIDE_GAMMA.y, 0, r.tops()[2]!), `${kind}: premise: before, 8 px off Gamma`).toBe(8);
		}
	});

	it("narrower-delta-stays-no-ink: a picture beside Delta in an embed, a hover preview and a print at another width, no ink: the run above Delta stays folded and Delta does not drop", () => {
		for (const kind of ["embed", "popover", "print"] as const) {
			const r = rig(NARROW, kind);
			images = [BESIDE_DELTA];
			const placed = place(r, []);
			expect(r.gaps(), `${kind}: Delta does not drop, nothing lies across the run in the editor`).toEqual([MARGIN, MARGIN, MARGIN]);
			expect(noFurtherOff(placed, "delta", BESIDE_DELTA.y, 0, r.tops()[3]!), `${kind}: premise: before, 72 px off Delta`).toBe(72);
		}
	});

	it("control-own-reading-view-no-ink: the note's own Reading view, no ink and no editor open, walks at any width: the rain chart keeps its run and its last paragraph 194 px under the picture", () => {
		const r = rig({ ...RAIN, column: 400 }, "own");
		images = [CHART];
		const placed = place(r, []);
		expect(r.gaps()[2], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194), `last paragraph ${r.tops()[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
	});

	it("control-embed-at-the-anchors-column: an embed as wide as the anchors' column walks, as before: its anchors give a width to check", () => {
		const r = rig({ ...RAIN, column: 668 }, "embed");
		images = [CHART];
		const placed = place(r, [anchored(RAIN, "phrase", 2)]);
		expect(r.gaps()[2], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194), `last paragraph ${r.tops()[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
	});
});

describe("a print at the editor's text column", () => {
	function printCell(sig: { width: number; fontPx: number; charWidth: number }, line: number) {
		initEmbedInkLineSignature(() => sig);
		initEmbedInkColumnWidth(() => line);
		const r = rig({ ...RAIN, column: line }, "print");
		images = [CHART];
		const placed = place(r, []);
		expect(r.gaps()[2], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
		expect(Math.abs(r.tops()[SUMMER]! - shownY(placed, "chart") - 194), `last paragraph ${r.tops()[SUMMER]}, picture ${shownY(placed, "chart")}`).toBeLessThanOrEqual(NEAR);
		const tops = r.tops();
		r.view.print = true;
		const paged = place(r, [], { blocks: r.els, tops: tops.map((t) => t - tops[0]!) });
		expect(Math.abs(tops[SUMMER]! - tops[0]! - shownY(paged, "chart") - 194), `paged: held ${tops[SUMMER]}, picture ${shownY(paged, "chart")}`).toBeLessThanOrEqual(NEAR);
	}

	it("print-at-the-line-box-minimal: under a theme whose .cm-content is the whole pane, the print keeps the run and the picture's line", () => {
		printCell({ width: 1383, fontPx: 16, charWidth: 8 }, 648);
	});

	it("control-print-default-theme: where .cm-content is the line box, the print keeps the run and the picture's line, as before", () => {
		printCell({ width: 668, fontPx: 16, charWidth: 8 }, 668);
	});
});

