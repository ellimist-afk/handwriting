// The pen size slider's new bottom (0.165 px, multiplier 0.075): slider, clamp, save, load, presets, stored stroke width.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import HandwritingPlugin from "../main";
import { MobileTools, type MobileToolsHost, multToPx, pxToMult } from "../inline/MobileTools";
import { applyInkSize, getInkSizeMult, setInkSizeMult, setPersistInkSize } from "../inline/InkOverlay";
import { pdfPenWidth } from "../pdf/PdfInkController";
import { emptyPage, serializePage } from "../model/PageData";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { clampInkSize } from "./InkSize";
import { normalizeInkPresets } from "./InkPresets";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "./PenStyle";
import { StrokeBuilder } from "./StrokeBuilder";

const BOTTOM_PX = 0.165;
const BOTTOM_MULT = 0.075;

const g = globalThis as unknown as Record<string, unknown>;
g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };

type Sized = { tool: string; mult: number; commit: boolean };

function host(sized: Sized[]): MobileToolsHost {
	return {
		exec: () => {},
		activeTool: () => "pen",
		setPlacement: () => {},
		eraserOn: () => false,
		eraserWholeStroke: () => false,
		setEraserWholeStroke: () => {},
		lassoOn: () => false,
		spaceOn: () => false,
		panOn: () => false,
		toolColor: () => "#000000",
		eraserRadiusPx: () => 10,
		setEraserRadiusPx: () => {},
		inkSizeMult: () => 1,
		setInkSizeMult: (tool: string, mult: number, commit: boolean) => {
			sized.push({ tool, mult, commit });
		},
		canUndo: () => false,
		canRedo: () => false,
		canPasteInk: () => false,
		mouseInkOn: () => false,
		armMouseInkQuietly: () => {},
		disarmMouseInkQuietly: () => {},
		toast: () => {},
		recordingOn: () => false,
		hasInkSelection: () => false,
		paletteFor: () => [],
		pickColor: () => {},
		presetsFor: () => [],
		applyPreset: () => {},
		starPreset: () => {},
		forgetPreset: () => {},
		setEditorFocus: () => {},
		penInksHere: () => true,
		hasTouch: () => true,
	} as MobileToolsHost;
}

function findByAria(el: FakeEl, aria: string): FakeEl | null {
	for (const kid of el.children) {
		if (kid.getAttribute("aria-label") === aria) return kid;
		const deep = findByAria(kid, aria);
		if (deep) return deep;
	}
	return null;
}

function slider(aria: string): { input: FakeEl; sized: Sized[]; destroy: () => void } {
	const sized: Sized[] = [];
	const pane = new FakeEl("div", new FakeDoc());
	const strip = new MobileTools(pane as unknown as HTMLElement, host(sized));
	const input = findByAria(pane, aria);
	expect(input, `no ${aria} slider was built`).not.toBeNull();
	return { input: input!, sized, destroy: () => strip.destroy() };
}

const pluginProto = HandwritingPlugin.prototype as unknown as { loadSettings(this: unknown): Promise<void> };
type FakePlugin = Record<string, unknown> & { saves: Array<Record<string, unknown>>; settings: Record<string, unknown> };
function fakePlugin(raw: unknown): FakePlugin {
	const plugin = Object.create(HandwritingPlugin.prototype) as FakePlugin;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saves = [];
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saves.push(JSON.parse(JSON.stringify(data)) as Record<string, unknown>);
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	plugin.applyPaperTo = () => {};
	plugin.applyPaper = () => {};
	plugin.applyBooxMode = () => {};
	return plugin;
}
async function loaded(raw: unknown): Promise<FakePlugin> {
	const p = fakePlugin(raw);
	await pluginProto.loadSettings.call(p);
	return p;
}
const sizesOf = (rec: Record<string, unknown>): Record<string, number> => rec.inkSizes as Record<string, number>;

function storedWidth(width: number): number {
	const b = new StrokeBuilder("pen", "#000000", width);
	b.start(0);
	b.add(0, 0, 0.5, 0, 0, 0);
	b.add(40, 0, 0.5, 8, 0, 0);
	const stroke = b.finish();
	expect(stroke, "no stroke was built").not.toBeNull();
	const page = emptyPage("fine");
	page.strokes.push(stroke!);
	const json = JSON.parse(serializePage(page)) as { strokes: Array<{ width: number }> };
	return json.strokes[0]!.width;
}

beforeEach(() => {
	setPersistInkSize(null);
	setInkSizeMult("pen", 1);
	setInkSizeMult("highlighter", 1);
});
afterEach(() => {
	setPersistInkSize(null);
	setInkSizeMult("pen", 1);
	setInkSizeMult("highlighter", 1);
});

describe("pen size bottom: the slider goes down to a quarter of the old bottom", () => {
	it("the pen slider's bottom is 0.165 px and a release there asks for multiplier 0.075", () => {
		const s = slider("Pen size");
		try {
			expect(s.input.getAttribute("min"), "pen slider bottom").toBe(String(BOTTOM_PX));
			s.input.value = s.input.getAttribute("min")!;
			s.input.fire("change");
			expect(s.sized.at(-1), "release at the bottom").toEqual({ tool: "pen", mult: BOTTOM_MULT, commit: true });
		} finally {
			s.destroy();
		}
	});

	it("the pen holds multiplier 0.075 in the session", () => {
		setInkSizeMult("pen", BOTTOM_MULT);
		expect(getInkSizeMult("pen"), "session pen size after a bottom release").toBe(BOTTOM_MULT);
		expect(clampInkSize(BOTTOM_MULT, "pen"), "pen clamp at the bottom").toBe(BOTTOM_MULT);
		expect(clampInkSize(0.01, "pen"), "pen clamp under the bottom").toBe(BOTTOM_MULT);
	});

	it("a save and a load keep 0.075", async () => {
		const first = await loaded({ inkSizes: { pen: 1, highlighter: 1 } });
		applyInkSize("pen", BOTTOM_MULT);
		await Promise.resolve();
		const bytes = first.saves.at(-1) ?? first.settings;
		expect(sizesOf(bytes).pen, "data.json pen size after a bottom release").toBe(BOTTOM_MULT);
		setInkSizeMult("pen", 1);
		const second = await loaded(JSON.parse(JSON.stringify(bytes)));
		expect(sizesOf(second.settings).pen, "settings pen size after reload").toBe(BOTTOM_MULT);
		expect(getInkSizeMult("pen"), "session pen size after reload").toBe(BOTTOM_MULT);
	});

	it("a quick pen saved at the bottom keeps 0.075", () => {
		const [p] = normalizeInkPresets([{ tool: "pen", hex: "#000000", name: "fine", size: BOTTOM_MULT }]);
		expect(p?.size, "quick pen size at the bottom").toBe(BOTTOM_MULT);
	});
});

describe("pen size bottom: the highlighter does not move", () => {
	it("the highlighter slider keeps its bounds and step", () => {
		const s = slider("Highlighter size");
		try {
			expect(s.input.getAttribute("min")).toBe(String(multToPx(0.25, HIGHLIGHTER_PEN.baseWidth)));
			expect(s.input.getAttribute("max")).toBe(String(Math.ceil(multToPx(1.8, HIGHLIGHTER_PEN.baseWidth))));
			expect(s.input.getAttribute("step")).toBe("1");
		} finally {
			s.destroy();
		}
	});

	it("the highlighter's stored floor stays 0.25 in the session, the load and quick pens", async () => {
		expect(clampInkSize(0.01, "highlighter"), "highlighter clamp").toBe(0.25);
		setInkSizeMult("highlighter", BOTTOM_MULT);
		expect(getInkSizeMult("highlighter"), "session highlighter size").toBe(0.25);
		const p = await loaded({ inkSizes: { pen: 1, highlighter: BOTTOM_MULT } });
		expect(sizesOf(p.settings).highlighter, "loaded highlighter size").toBe(0.25);
		const [q] = normalizeInkPresets([{ tool: "highlighter", hex: "#ffd60a", name: "hl", size: BOTTOM_MULT }]);
		expect(q?.size, "quick highlighter size").toBe(0.25);
	});
});

describe("pen size bottom: a stroke drawn at the bottom stores its width", () => {
	it("a note stroke stores width 0.165", () => {
		setInkSizeMult("pen", BOTTOM_MULT);
		expect(storedWidth(DEFAULT_PEN.baseWidth * getInkSizeMult("pen"))).toBe(0.165);
	});

	it("a PDF stroke stores half of that as the save writes it", () => {
		setInkSizeMult("pen", BOTTOM_MULT);
		expect(storedWidth(pdfPenWidth(DEFAULT_PEN.baseWidth, getInkSizeMult("pen")))).toBe(0.083);
	});
});

describe("pen size bottom: default and top land exactly from the new bottom", () => {
	it("bottom 0.165, default 2.2 and top 6.6 are all on the slider's grid", () => {
		const s = slider("Pen size");
		try {
			const min = Number(s.input.getAttribute("min"));
			const max = Number(s.input.getAttribute("max"));
			const step = Number(s.input.getAttribute("step"));
			expect(min, "bottom").toBe(BOTTOM_PX);
			expect(max, "top").toBe(multToPx(3, DEFAULT_PEN.baseWidth));
			for (const px of [multToPx(1, DEFAULT_PEN.baseWidth), max]) {
				const n = (px - min) / step;
				expect(Math.abs(n - Math.round(n)), `${px}px off the grid from ${min} by ${step}`).toBeLessThan(1e-6);
				expect(pxToMult(min + Math.round(n) * step, DEFAULT_PEN.baseWidth), `${px}px as a multiplier`).toBe(
					pxToMult(px, DEFAULT_PEN.baseWidth)
				);
			}
		} finally {
			s.destroy();
		}
	});
});

function readout(input: FakeEl): FakeEl {
	const find = (el: FakeEl): FakeEl | null => {
		for (const kid of el.children) {
			if (kid.classList.contains("handwriting-slider-num")) return kid;
			const deep = find(kid);
			if (deep) return deep;
		}
		return null;
	};
	for (let at = input.parentElement; at; at = at.parentElement) {
		const n = find(at);
		if (n) return n;
	}
	throw new Error("the pen slider has no readout");
}

describe("pen size bottom: the readout under the slider", () => {
	it("reads 0.2px at the bottom and the same as before at the default and the top", () => {
		const s = slider("Pen size");
		try {
			const read = (v: string): string => {
				s.input.value = v;
				s.input.fire("input");
				return readout(s.input).textContent;
			};
			expect(read(s.input.getAttribute("min")!), "bottom").toBe("0.2px");
			expect(read(String(multToPx(1, DEFAULT_PEN.baseWidth))), "default").toBe("2.2px");
			expect(read(s.input.getAttribute("max")!), "top").toBe("6.6px");
		} finally {
			s.destroy();
		}
	});
});

describe("pen size bottom: a settings file from the last release loads unchanged", () => {
	it.each([0.25, 0.3, 0.6, 1, 1.8, 3, 4])("pen %s loads unchanged", async (pen) => {
		const p = await loaded({ inkSizes: { pen, highlighter: 1 } });
		expect(sizesOf(p.settings).pen).toBe(pen);
		expect(getInkSizeMult("pen")).toBe(pen);
	});
});
