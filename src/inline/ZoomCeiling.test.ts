import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

const ceiling = vi.hoisted(() => ({ moved: null as number | null }));
vi.mock("./PinchScale", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		get MAX_PINCH_SCALE(): number {
			return ceiling.moved ?? (actual.MAX_PINCH_SCALE as number);
		},
	};
});

import stripSource from "./MobileTools.ts?raw";
import zoomControlsSource from "./NoteZoomControls.ts?raw";
import { InkOverlayPlugin } from "./InkOverlay";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE, PINCH_GIVE } from "./PinchScale";

const strip = [stripSource, zoomControlsSource].join("\n").replace(/\r\n/g, "\n");

type Phase = "start" | "move" | "end";
type Point = { x: number; y: number };
type Fields = Record<string, unknown>;

interface OverlayMethods {
	pinch(phase: Phase, ratio: number, centroid: Point): void;
	zoomNoteBy(factor: number): boolean;
	commitCameraScale(next: number, scroll?: { left: number; top: number }): boolean;
}

function makeRig(start: number) {
	let nextFrame = 1;
	const frames = new Map<number, FrameRequestCallback>();
	const win = {
		requestAnimationFrame: vi.fn((callback: FrameRequestCallback): number => { const id = nextFrame++; frames.set(id, callback); return id; }),
		cancelAnimationFrame: vi.fn((id: number): void => { frames.delete(id); }),
		setTimeout: vi.fn((): number => 0),
		clearTimeout: vi.fn(),
	};
	const hostStyles: Record<string, string> = {};
	const host = {
		clientWidth: 640, clientHeight: 480,
		ownerDocument: { defaultView: win },
		getBoundingClientRect: () => ({ left: 0, top: 0 }),
		style: {
			getPropertyValue(name: string): string { return hostStyles[name] ?? ""; },
			setProperty(name: string, value: string): void { hostStyles[name] = value; },
			removeProperty(name: string): void { delete hostStyles[name]; },
		},
		setCssStyles(styles: Record<string, string>): void { Object.assign(hostStyles, styles); },
	};
	const scroller = { scrollLeft: 0, scrollTop: 0, scrollWidth: 64000, scrollHeight: 48000, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }) };

	const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
	overlay.view = { dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] as unknown[] }, posAtCoords: () => null, requestMeasure: vi.fn(), measure: vi.fn() };
	overlay.container = { setCssStyles: vi.fn() };
	overlay.frame = { locked: false };
	overlay.canvasMode = true;
	overlay.cssScale = start; overlay.fontZoom = 1; overlay.scale = start;
	overlay.pinchScaleNow = start;
	overlay.zoomFloor = MIN_PINCH_SCALE;
	overlay.pinchRasterScale = start;
	overlay.pinchRefScale = null;
	overlay.pinchStartPan = { x: 0, y: 0 };
	overlay.pinchBand = { history: [] as number[], lastPan: { x: 0, y: 0 } };
	overlay.pinchAnchor = null;
	overlay.pinchPending = null;
	overlay.pinchRaf = 0;
	overlay.pinchScrollAt = 0;
	overlay.pinchHiddenCanvases = new Map();
	overlay.viewportGeneration = 0;
	overlay.retiring = false;
	overlay.panAnchorHold = null;
	overlay.scrollExpansion = null;
	overlay.getNoteViewportState = () => ({ zoom: overlay.pinchScaleNow, busy: false, fitAvailable: true });
	overlay.prepareViewportLayout = () => true;
	overlay.viewportLayout = { width: 640, height: 480, baseTransform: "none" };
	overlay.filePath = () => "note.md";
	overlay.panX = () => 0;
	overlay.panY = () => 0;
	for (const name of ["restorePinchLayers", "retirePanSettle", "releaseMeasures", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "updateExtent", "reanchorPan", "scheduleRepaint", "handleResize"]) overlay[name] = vi.fn();
	overlay.applyViewportBox = (next: number) => host.setCssStyles({ transform: `scale(${next})`, transformOrigin: "0 0" });
	overlay.setViewportScroll = (left: number, top: number) => { scroller.scrollLeft = left; scroller.scrollTop = top; };
	overlay.syncBand = () => "none";
	overlay.firstSettleConsumer = () => false;

	const methods = InkOverlayPlugin.prototype as unknown as OverlayMethods;
	const centroid = { x: 320, y: 240 };
	const scale = (): number => overlay.pinchScaleNow as number;
	const runFrame = (): void => {
		const entry = frames.entries().next().value as [number, FrameRequestCallback] | undefined;
		if (!entry) throw new Error("expected one requested animation frame");
		frames.delete(entry[0]);
		entry[1](0);
	};
	const pinch = (phase: Phase, ratio: number): void => methods.pinch.call(overlay, phase, ratio, centroid);
	const commit = (next: number): boolean => methods.commitCameraScale.call(overlay, next, { left: 0, top: 0 });
	const button = (factor: number): boolean => methods.zoomNoteBy.call(overlay, factor);
	const previewTo = (target: number): number => {
		const from = scale();
		pinch("start", 1);
		pinch("move", target / from);
		if (frames.size > 0) runFrame();
		return scale();
	};
	return { scale, commit, button, previewTo };
}

function plusButtonCeiling(): string {
	const m = strip.match(/i\s*===\s*2\s*&&\s*state\.zoom\s*>=\s*(\w+)/);
	expect(m, "the plus button's disable check was not found in MobileTools.ts or NoteZoomControls.ts; update this pin with it").not.toBeNull();
	return m![1]!;
}

describe("the note's zoom ceiling is one constant, referenced everywhere", () => {
	describe("with MAX_PINCH_SCALE moved to 5 for the overlay", () => {
		const MOVED = 5;
		beforeEach(() => {
			ceiling.moved = MOVED;
		});
		afterEach(() => {
			ceiling.moved = null;
		});

		it("applyPinchScale's preview guard reads MAX_PINCH_SCALE", () => {
			expect(makeRig(4).previewTo(MOVED), "precondition: a preview frame under the moved ceiling paints").toBe(MOVED);
			expect(
				makeRig(4).previewTo(6),
				"the preview branch painted past the moved ceiling; it still refuses at a literal"
			).toBe(4);
			expect(6).toBeGreaterThan(MOVED * PINCH_GIVE);
		});

		it("zoomNoteBy bounds at MAX_PINCH_SCALE", () => {
			const rig = makeRig(4);
			expect(rig.button(2), "the plus step from 400% was refused outright").toBe(true);
			expect(rig.scale(), "zoomNoteBy still caps at its own literal; MAX_PINCH_SCALE moved without it").toBe(MOVED);
		});

		it("commitCameraScale refuses above MAX_PINCH_SCALE", () => {
			expect(makeRig(4).commit(MOVED), "precondition: a commit at the moved ceiling lands").toBe(true);
			const rig = makeRig(4);
			expect(rig.commit(5.5), "commitCameraScale still refuses at its own literal; MAX_PINCH_SCALE moved without it").toBe(false);
			expect(rig.scale()).toBe(4);
		});
	});

	it("the plus button disables at MAX_PINCH_SCALE", () => {
		expect(plusButtonCeiling(), "the plus button still disables at its own literal; MAX_PINCH_SCALE moved without it").toBe("MAX_PINCH_SCALE");
	});

	it("the ceiling is 800%, and the floor is still below it", () => {
		expect(MAX_PINCH_SCALE).toBe(8);
		expect(MIN_PINCH_SCALE).toBeGreaterThan(0);
		expect(MAX_PINCH_SCALE).toBeGreaterThan(MIN_PINCH_SCALE);
	});
});

describe("MAX_VIEWPORT_LAYOUT only gets MORE permissive as the ceiling rises", () => {
	it("a pane already representable at 400% stays representable at 600%, and the reverse never happens", () => {
		const MAX_VIEWPORT_LAYOUT = 8_000_000;
		for (const paneWidthLayoutPx of [3000, 100_000, 7_999_999, 8_000_000 * 4, 8_000_000 * 6]) {
			const passesAt4 = paneWidthLayoutPx / 4 <= MAX_VIEWPORT_LAYOUT;
			const passesAt6 = paneWidthLayoutPx / MAX_PINCH_SCALE <= MAX_VIEWPORT_LAYOUT;
			if (passesAt4) expect(passesAt6, `${paneWidthLayoutPx} passed at 400% but not 600%`).toBe(true);
			if (!passesAt6) expect(passesAt4, `${paneWidthLayoutPx} failed at 600% but passed at 400%`).toBe(false);
		}
		expect((8_000_000 * 4) / 4).toBe(MAX_VIEWPORT_LAYOUT);
		expect((8_000_000 * 4) / MAX_PINCH_SCALE).toBeLessThan(MAX_VIEWPORT_LAYOUT);
	});
});
