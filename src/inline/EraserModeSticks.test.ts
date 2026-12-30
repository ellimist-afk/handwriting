import { afterEach, beforeEach, describe, expect, it } from "vitest";

import HandwritingPlugin from "../main";
import {
	InkOverlayPlugin,
	getEraserWholeStrokes,
	releaseTipModes,
	setEraserWholeStrokes,
	setInlineEraserMode,
	setPersistEraserMode,
} from "./InkOverlay";
import { Camera } from "../camera/Camera";
import { SelectionModel } from "../objects/SelectionModel";
import { StrokeFrame } from "./StrokeFrame";
import type { PenSample } from "../input/PointerRouter";

const noop = (): void => undefined;

interface Proto {
	penDown(this: unknown, s: PenSample, ev: PointerEvent): void;
}
const overlayProto = InkOverlayPlugin.prototype as unknown as Proto;

function sample(x: number, y: number): PenSample {
	return { x, y, p: 0.5, t: 0 } as unknown as PenSample;
}

function tipDown(x: number, y: number): PointerEvent {
	return {
		clientX: x,
		clientY: y,
		buttons: 1,
		button: 0,
		pointerType: "pen",
		pointerId: 1,
		pressure: 0.5,
	} as unknown as PointerEvent;
}

function makeOverlay(): Record<string, unknown> {
	const inst = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;

	inst.mode = "ink";
	inst.camera = new Camera();
	inst.scale = 1;
	inst.cssScale = 1;
	inst.selection = new SelectionModel();
	inst.lassoPts = [];
	inst.lassoActive = false;
	inst.dragFrom = null;
	inst.dragTotal = null;
	inst.spaceLineY = null;
	inst.spaceIds = [];
	inst.spaceBounds = null;
	inst.spaceClient = null;
	inst.panLast = null;
	inst.spaceFromY = 0;
	inst.spaceTotalDy = 0;
	inst.mobileTools = null;
	inst.hoverWatchdog = null;
	inst.mouseStroke = false;
	inst.frame = new StrokeFrame();
	inst.erased = [];
	inst.erasePieces = new Set<string>();
	inst.eraseFrom = [];

	inst.penCursorEl = {
		setAttribute: noop,
		classList: { add: noop, remove: noop },
		setCssStyles: noop,
	};
	inst.view = {
		dom: { ownerDocument: { defaultView: { setTimeout: () => 1, clearTimeout: noop } } },
		hasFocus: true,
		focus: noop,
		scrollDOM: {
			classList: { add: noop, remove: noop },
			scrollLeft: 0,
			scrollTop: 0,
		},
	};
	inst.container = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
	inst.router = { refreshRect: noop, isStroking: false };

	inst.ensurePenTools = noop;
	inst.syncCamera = noop;
	inst.recordPenDownState = noop;
	inst.redrawSelectionUI = noop;
	inst.updateExtent = noop;
	inst.sayIfPageEmpty = noop;
	inst.startFrameTicker = noop;
	inst.showEraserCursor = noop;
	inst.filePath = (): string | null => null;

	return inst;
}

function eraserContact(inst: Record<string, unknown>): void {
	overlayProto.penDown.call(inst, sample(200, 200), tipDown(200, 200));
}

describe("LEG A - the eraser mode a chip click sets is the mode the next gesture erases with", () => {
	beforeEach(() => {
		releaseTipModes();
		setPersistEraserMode(null);
		setEraserWholeStrokes(true);
	});

	afterEach(() => {
		releaseTipModes();
		setPersistEraserMode(null);
		setEraserWholeStrokes(true);
		setInlineEraserMode(false);
	});

	it("a mid-session flip to reticle reaches the gesture that follows it", () => {
		setInlineEraserMode(true);
		const inst = makeOverlay();

		expect(getEraserWholeStrokes(), "the default is stroke").toBe(true);
		eraserContact(inst);
		expect(inst.mode, "the contact was not recognised as an erase").toBe("erase");
		expect(inst.eraseWhole, "a stroke-mode gesture erases whole strokes").toBe(true);

		setEraserWholeStrokes(false);

		expect(getEraserWholeStrokes(), "the chip would still ring Stroke").toBe(false);

		eraserContact(inst);
		expect(
			inst.eraseWhole,
			"the chip says reticle and the gesture still erases whole strokes"
		).toBe(false);
	});

	it("an abandoned gesture's reset does not strand the next contact on the wrong mode", () => {
		setInlineEraserMode(true);
		const inst = makeOverlay();

		setEraserWholeStrokes(false);
		eraserContact(inst);
		expect(inst.eraseWhole).toBe(false);

		inst.eraseWhole = false;

		setEraserWholeStrokes(true);
		eraserContact(inst);
		expect(
			inst.eraseWhole,
			"a reset left the gesture on reticle after the chip said stroke"
		).toBe(true);
	});
});

const pluginProto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
};

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } },
	};
}

function fakePlugin(raw: unknown): Record<string, unknown> {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saved = null;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saved = data;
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

describe("LEG B - reticle survives a restart", () => {
	afterEach(() => {
		setEraserWholeStrokes(true);
	});

	it("the bytes a reticle choice writes load back as reticle, and re-apply the runtime flag", async () => {
		ensureDocument();

		const first = fakePlugin({});
		await pluginProto.loadSettings.call(first);
		expect((first.settings as Record<string, unknown>).eraserMode).toBe("stroke");
		(first.settings as Record<string, unknown>).eraserMode = "reticle";
		await pluginProto.persistSettings.call(first);

		const bytes = first.saved as Record<string, unknown> | null;
		if (!bytes) throw new Error("persistSettings wrote nothing");
		expect(bytes.eraserMode, "data.json would not hold the choice").toBe("reticle");

		setEraserWholeStrokes(true);
		const second = fakePlugin(JSON.parse(JSON.stringify(bytes)));
		await pluginProto.loadSettings.call(second);
		expect((second.settings as Record<string, unknown>).eraserMode).toBe("reticle");
		expect(getEraserWholeStrokes(), "the restart re-applied stroke over the stored reticle").toBe(
			false
		);
	});

	it("a vault that never stored the key still starts on stroke", async () => {
		ensureDocument();
		setEraserWholeStrokes(false);
		const plugin = fakePlugin({ mouseInk: true });
		await pluginProto.loadSettings.call(plugin);
		expect((plugin.settings as Record<string, unknown>).eraserMode).toBe("stroke");
		expect(getEraserWholeStrokes()).toBe(true);
	});
});
