import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.messages.push(message);
			}
		},
	};
});

import { InkOverlayPlugin, inlineInk, setEraserWholeStrokes } from "./InkOverlay";
import { StrokeIndex } from "../ink/StrokeIndex";
import { onInkChanged } from "./InkEvents";
import { inkChangeRearmsNotice } from "./EmptyPageNotice";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { SelectionModel } from "../objects/SelectionModel";
import { InkStroke } from "../ink/Stroke";
import type { InlineInkHost } from "./InlineInkStore";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 10, y: 10, pressure: 0.5, t: 0 },
			{ x: 20, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: 8, y: 8, width: 16, height: 16 },
		createdAt: 0,
	};
}

function makeEraseRig(path: string) {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	const eraseAt = vi.fn();

	view.mode = "ink";
	view.scale = 1;
	view.erased = [];
	view.eraseFrom = [];
	view.eraseWhole = true;
	view.penCursorEl = null;
	view.router = null;
	view.mobileTools = null;
	view.view = { hasFocus: true, focus: () => undefined };
	view.frame = { locked: false, begin: () => undefined, end: () => undefined, cancel: () => undefined };
	view.camera = { screenToWorld: (x: number, y: number) => ({ x, y }) };
	view.selection = new SelectionModel();

	view.syncCamera = () => undefined;
	view.captureProbeGeometry = () => undefined;
	view.recordPenDownState = () => undefined;
	view.redrawSelectionUI = () => undefined;
	view.filePath = () => path;
	view.startFrameTicker = () => undefined;
	view.showEraserCursor = () => undefined;
	view.eraseAt = eraseAt;
	const loadInk = vi.fn();
	view.loadInk = loadInk;

	const proto = InkOverlayPlugin.prototype as unknown as {
		penDown(this: unknown, sample: unknown, ev: unknown): void;
	};
	return {
		view,
		penDown() {
			const sample = { x: 50, y: 50, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
			const ev = { buttons: 1, button: 0, clientX: 50, clientY: 50 };
			proto.penDown.call(view, sample, ev);
		},
		eraseAt,
		loadInk,
		abandonGesture() {
			view.erasePieces = new Set();
			view.selectionDeleteKeys = { reset: () => undefined };
			view.hidePenCursor = () => undefined;
			view.hideEraserCursor = () => undefined;
			(
				InkOverlayPlugin.prototype as unknown as {
					resetGestureState(this: unknown): void;
				}
			).resetGestureState.call(view);
		},
		switchNotes() {
			(view.emptyNotice as { forgetAll(): void }).forgetAll();
		},
	};
}

function makeLassoRig(path: string) {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;

	view.scale = 1;
	view.camera = { screenToWorld: (x: number, y: number) => ({ x, y }) };
	view.selection = new SelectionModel();
	view.selectionBounds = () => null;
	view.showLassoCursor = () => undefined;
	view.redrawSelectionUI = () => undefined;
	view.filePath = () => path;
	view.lassoActive = false;
	view.lassoPts = [];
	view.loadInk = vi.fn();

	const proto = InkOverlayPlugin.prototype as unknown as {
		lassoDown(this: unknown, sample: unknown): void;
	};
	return {
		lassoDown() {
			proto.lassoDown.call(view, { x: 50, y: 50, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
		},
	};
}

describe("empty-page notices on the note surface", () => {
	beforeEach(() => {
		resetTipModeForTest();
		notices.messages = [];
	});
	afterEach(() => resetTipModeForTest());

	it("eraser on an empty note says so and never reaches the hit test", () => {
		setTipMode("eraser");
		const rig = makeEraseRig("empty-erase.md");

		rig.penDown();

		expect(notices.messages).toEqual(["Handwriting: no ink on the page to erase"]);
		expect(rig.eraseAt).toHaveBeenCalledTimes(1);
	});

	it("a gesture abandoned mid-scrub does not make the refusal news again", () => {
		setTipMode("eraser");
		const rig = makeEraseRig("blurred-erase.md");

		rig.penDown();
		expect(notices.messages).toEqual(["Handwriting: no ink on the page to erase"]);

		rig.abandonGesture();
		rig.penDown();

		expect(notices.messages).toEqual(["Handwriting: no ink on the page to erase"]);
	});

	it("a note switch still makes it news again", () => {
		setTipMode("eraser");
		const rig = makeEraseRig("switched-erase.md");

		rig.penDown();
		rig.switchNotes();
		rig.penDown();

		expect(notices.messages).toEqual([
			"Handwriting: no ink on the page to erase",
			"Handwriting: no ink on the page to erase",
		]);
	});

	it("eraser on a note that already has ink stays quiet", () => {
		setTipMode("eraser");
		const path = "has-ink-erase.md";
		inlineInk.commit(path, stroke("s1"));
		const rig = makeEraseRig(path);

		rig.penDown();

		expect(notices.messages).toEqual([]);
	});

	it("lasso on an empty note says so and starts a fresh loop", () => {
		setTipMode("lasso");
		const rig = makeLassoRig("empty-lasso.md");

		rig.lassoDown();

		expect(notices.messages).toEqual(["Handwriting: no ink on the page to select"]);
	});

	it("lasso on a note that already has ink stays quiet, even before the loop closes", () => {
		setTipMode("lasso");
		const path = "has-ink-lasso.md";
		inlineInk.commit(path, stroke("s1"));
		const rig = makeLassoRig(path);

		rig.lassoDown();

		expect(notices.messages).toEqual([]);
	});

	it("an eraser scrub says it once, not once per contact", () => {
		setTipMode("eraser");
		const rig = makeEraseRig("scrubbed.md");

		for (let i = 0; i < 20; i++) rig.penDown();

		expect(notices.messages).toEqual(["Handwriting: no ink on the page to erase"]);
		expect(rig.eraseAt).toHaveBeenCalledTimes(20);
	});

	it("a lasso repeated on the same empty note says it once too", () => {
		setTipMode("lasso");
		const rig = makeLassoRig("scrubbed-lasso.md");

		rig.lassoDown();
		rig.lassoDown();
		rig.lassoDown();

		expect(notices.messages).toEqual(["Handwriting: no ink on the page to select"]);
	});

	it("silence is per note, not a global mute", () => {
		setTipMode("eraser");
		const a = makeEraseRig("scrub-a.md");
		const b = makeEraseRig("scrub-b.md");

		a.penDown();
		a.penDown();
		b.penDown();

		expect(notices.messages).toEqual([
			"Handwriting: no ink on the page to erase",
			"Handwriting: no ink on the page to erase",
		]);
	});
});

describe("successful final erase handles the empty-page episode", () => {
	beforeEach(() => {
		resetTipModeForTest();
		setTipMode("eraser");
		notices.messages = [];
	});
	afterEach(() => {
		resetTipModeForTest();
		setEraserWholeStrokes(true);
	});

	it.each([[true, true], [false, true], [true, false], [false, false]])(
		"handles a final erase but not a miss, whole=%s hit=%s", (whole, hit) => {
		const path = `final-erase-${whole}-${hit}.md`;
		const ink = stroke("final");
		const at = hit ? 50 : 500;
		ink.points = ink.points.map((p) => ({ ...p, x: at, y: at }));
		ink.bbox = { x: at - 1, y: at - 1, width: 2, height: 2 };
		inlineInk.commit(path, ink);
		setEraserWholeStrokes(whole);
		const rig = makeEraseRig(path);
		const view = rig.view;
		delete view.eraseAt;
		view.erasePieces = new Set<string>();
		view.strokeIndex = new StrokeIndex();
		view.indexDirty = true;
		view.damage = { addRect: () => undefined };
		view.scheduleRepaint = () => undefined;
		view.stopFrameTicker = () => undefined;
		view.hideEraserCursor = () => undefined;
		view.frontierCache = { invalidate: () => undefined };
		view.view = { hasFocus: true, dispatch: vi.fn() };
		view.boundReadout = { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0,
			dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false,
			restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false };
		view.viewportPan = { x: 0, y: 0 };
		const changed: string[] = [];
		const off = onInkChanged((p) => {
			if (p !== path) return;
			changed.push(inlineInk.inkPresence(p));
			if (inkChangeRearmsNotice(inlineInk.inkPresence(p))) {
				(view.emptyNotice as { forget(path: string): void }).forget(p);
			}
		});
		const up = () => (InkOverlayPlugin.prototype as unknown as {
			penUp(this: unknown): void;
		}).penUp.call(view);
		try {
			rig.penDown();
			if (!hit) {
				expect(inlineInk.strokes(path)).toEqual([ink]);
				up();
				expect(changed).toEqual([]);
				inlineInk.takeLive(path, [ink.id]);
				inlineInk.save(path);
				rig.penDown(); up();
				expect(notices.messages).toEqual(["Handwriting: no ink on the page to erase"]);
				return;
			}
			expect(inlineInk.strokes(path)).toEqual([]);
			up();
			expect(changed).toEqual(["none"]);
			for (let i = 0; i < 3; i++) { rig.penDown(); up(); }
			expect(notices.messages).toEqual([]);
			(InkOverlayPlugin.prototype as unknown as {
				sayIfPageEmpty(this: unknown, path: string, kind: string): void;
			}).sayIfPageEmpty.call(view, path, "select");
			expect(notices.messages).toEqual(["Handwriting: no ink on the page to select"]);
			inlineInk.commit(path, ink);
			inlineInk.takeLive(path, [ink.id]);
			inlineInk.save(path);
			rig.penDown(); up();
			expect(notices.messages.at(-1)).toBe("Handwriting: no ink on the page to erase");
		} finally { off(); }
	});
});

describe("the refusal never speaks about a note the store has not read", () => {
	const UNREAD = "unread-but-inked.md";

	class Host implements InlineInkHost {
		readPageId(path: string): string | null {
			return path === UNREAD ? "page-1" : null;
		}
		async claimId(_path: string, proposedId: string): Promise<{ pageId: string }> {
			return { pageId: proposedId };
		}
		async loadSidecar(): Promise<null> {
			return null;
		}
		scheduleSidecar(): void {}
		notify(): void {}
	}

	beforeEach(() => {
		resetTipModeForTest();
		notices.messages = [];
		inlineInk.attachHost(new Host());
	});
	afterEach(() => resetTipModeForTest());

	it("stays quiet and goes and reads instead", () => {
		setTipMode("eraser");
		const rig = makeEraseRig(UNREAD);

		rig.penDown();

		expect(notices.messages).toEqual([]);
		expect(rig.loadInk).toHaveBeenCalledWith(UNREAD);
	});

	it("and still refuses on a note that is certainly empty", () => {
		setTipMode("eraser");
		const rig = makeEraseRig("certainly-empty.md");

		rig.penDown();

		expect(notices.messages).toEqual(["Handwriting: no ink on the page to erase"]);
		expect(rig.loadInk).not.toHaveBeenCalled();
	});
});
