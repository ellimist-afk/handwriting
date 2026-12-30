import { InkOverlayPlugin } from "../inline/InkOverlay";
import type { EditorView } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { describe, expect, it } from "vitest";
import { instances, setScrollExpansionEnabled } from "../inline/InkOverlayRegistry";
import { blockLayout } from "./BlockEmbed";
import type { BlockEmbedHost } from "./BlockEmbedExtension";
import { withNoteFontZoom } from "./BlockFontZoom";
import { listBlock } from "./BlockHits";

const ROW = 24;
const MADE = 600;
const PATH = "notes/sideways.md";
const BLOCK_1 = "11111111-2222-3333-4444-555555555555.block1";

const STOP = new Error("the extent pass reached its first layout read");

function reachTakenIn(canvasMode: boolean): number {
	const contentDOM = {
		get parentElement(): never {
			throw STOP;
		},
		getBoundingClientRect(): never {
			throw STOP;
		},
	};
	const view = { scrollDOM: { scrollLeft: 0, scrollTop: 0, scrollHeight: 800 }, contentDOM } as unknown as EditorView;
	const wrap = { isConnected: true, clientWidth: MADE, getBoundingClientRect: () => ({ left: 0, top: 0, right: MADE, bottom: 72, width: MADE, height: 72 }) } as unknown as HTMLElement;
	const layout = blockLayout({ width: 1400, height: 72, madeWidth: MADE }, MADE, ROW, 2, { room: 1000, infinite: true });
	const unlist = listBlock(view, { wrap, pageId: BLOCK_1, layout: () => layout });
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin & { pageInkX: number };
	const fields: Record<string, unknown> = {
		view,
		container: {},
		frame: { locked: false },
		canvasMode,
		fontZoom: 2,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 } },
		pinchScaleNow: 1,
		cssScale: 1,
		cssWidth: 800,
		cssHeight: 600,
		scrollExpansion: null,
		lastExtentInputs: null,
		pageInkX: 0,
		deferPinchRaster: () => false,
		filePath: () => PATH,
		inkReach: () => ({ frontier: { x: 100, y: 50 } }),
	};
	for (const [k, value] of Object.entries(fields)) Object.defineProperty(overlay, k, { value, writable: true, configurable: true });
	try {
		overlay.updateExtent(true);
	} catch (e) {
		if (e !== STOP) throw e;
	} finally {
		unlist();
	}
	return overlay.pageInkX;
}

function measuresAtSwitch(was: boolean, on: boolean): number[] {
	const view = { scrollDOM: {}, contentDOM: {} } as unknown as EditorView;
	const asked = [0, 0];
	const unlist = asked.map((_, i) => {
		const wrap = { isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, right: MADE, bottom: 72, width: MADE, height: 72 }) } as unknown as HTMLElement;
		return listBlock(view, { wrap, pageId: `${BLOCK_1}${i}`, layout: () => null, measure: () => void asked[i]!++ });
	});
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const noop = (): void => {};
	const fields: Record<string, unknown> = {
		view,
		canvasMode: was,
		pinchScaleNow: 1,
		canvasOffResetPending: false,
		filePath: () => PATH,
		applyColumnHold: noop,
		scheduleCanvasOffLand: noop,
		syncPageGuideBox: noop,
		scheduleRepaint: noop,
	};
	for (const [k, value] of Object.entries(fields)) Object.defineProperty(overlay, k, { value, writable: true, configurable: true });
	setScrollExpansionEnabled(on);
	try {
		overlay.applyCanvasMode();
	} finally {
		setScrollExpansionEnabled(false);
		for (const u of unlist) u();
	}
	return asked;
}

describe("handwriting blocks sideways: the wiring to the note's overlay", () => {
	const rows: Array<[string, () => void]> = [
		["an Infinite canvas switch has each drawn block of the note measure again once, as the switch runs, while no pen is down", () => {
			expect(measuresAtSwitch(true, false), "on to off").toEqual([1, 1]);
			expect(measuresAtSwitch(false, true), "off to on").toEqual([1, 1]);
			expect(measuresAtSwitch(false, false), "no switch: none").toEqual([0, 0]);
		}],
		["the block host says Infinite canvas is on when the note's overlay has it on, off when it is off or no overlay shows the note", () => {
			const view = { state: { field: (f: unknown) => (f === editorInfoField ? { file: { path: PATH } } : undefined) } } as unknown as EditorView;
			const host = withNoteFontZoom({ rowPx: () => ROW, guideColor: () => "#999" } as unknown as BlockEmbedHost);
			const overlay = { showsPath: (p: string) => p === PATH, canvasMode: true, fontZoom: 1 };
			instances.add(overlay as unknown as InkOverlayPlugin);
			try {
				expect(host.infiniteCanvas?.(view), "on").toBe(true);
				overlay.canvasMode = false;
				expect(host.infiniteCanvas?.(view), "off").toBe(false);
			} finally {
				instances.delete(overlay as unknown as InkOverlayPlugin);
			}
			expect(host.infiniteCanvas?.(view), "no overlay shows the note").toBe(false);
		}],
		["case 2: with Infinite canvas on, the note's extent takes in a block widened past the pane; off, the note's own ink alone", () => {
			expect(reachTakenIn(true), "on: the block's right edge, 1400 css px at font zoom 2").toBe(700);
			expect(reachTakenIn(false), "off: the ink's own frontier").toBe(100);
		}],
	];
	it.each(rows)("%s", (_name, run) => {
		run();
	});
});
