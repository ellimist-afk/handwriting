import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Strip = {
	root: unknown;
	host: Record<string, (...a: unknown[]) => unknown>;
	opts: { supportedCommands?: ReadonlySet<string>; additionalButtons?: readonly unknown[] };
	corners: string[];
	refreshes: number;
	destroyed: boolean;
};
const strips = vi.hoisted(() => ({ all: [] as Strip[] }));
vi.mock("../inline/MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		private readonly rec: Strip;
		constructor(root: unknown, host: Strip["host"], opts: Strip["opts"] = {}) {
			this.rec = { root, host, opts, corners: [], refreshes: 0, destroyed: false };
			strips.all.push(this.rec);
		}
		setCorner(c: string): void {
			this.rec.corners.push(c);
		}
		refresh(): void {
			this.rec.refreshes++;
		}
		stale(): boolean {
			return false;
		}
		destroy(): void {
			this.rec.destroyed = true;
		}
	}
	return { ...actual, MobileTools };
});

import { DEFAULT_PEN, HIGHLIGHTER_PEN, setPressureSensitivity, widthForPressure } from "../ink/PenStyle";
import {
	getInlineLassoMode, getInlinePanMode, getInlineSpaceMode, getToolbarCorner, releaseTipModes, setInlineLassoMode,
	setInlinePanMode, setInlineSpaceMode, setInlineTool, setToolbarCorner,
} from "../inline/InkOverlay";
import { BUTTONS } from "../inline/MobileToolsButtons";
import type { MobileToolsHost } from "../inline/MobileToolsHost";
import { resetPenToolsForTest, setPenToolsMode } from "../inline/PenToolsMode";
import type { ToolbarCorner } from "../inline/ToolbarCorner";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import type { BoardToolsTarget } from "./BoardController";
import { setInkShaping } from "../ink/InkShape";
import { resetInkTheme, setInkReadableOnScreen, setLiveInkAsSaved } from "../ink/InkTheme";
import { computeBBox } from "../ink/Stroke";
import { drawCommitted } from "../ink/StrokeRenderer";
import type { BandCanvas } from "./BoardBand";
import { BOARD_TOOL_COMMANDS, boardHead, boardNib, boardStyle, boardWet, mountBoardTools } from "./BoardTools";

function target(over: Partial<BoardToolsTarget> = {}): BoardToolsTarget & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		live: () => true,
		undo: () => void calls.push("undo"),
		redo: () => void calls.push("redo"),
		canUndo: () => false,
		canRedo: () => false,
		endStroke: () => void calls.push("endStroke"),
		...over,
	};
}

const live = (): Strip[] => strips.all.filter((s) => !s.destroyed);

let parent: FakeEl;
let unmounts: Array<() => void> = [];
let cornerBefore: ToolbarCorner;

function mount(t: BoardToolsTarget = target(), exec: (id: string) => void = () => {}): () => void {
	const off = mountBoardTools(parent as unknown as HTMLElement, t, exec, () => {});
	unmounts.push(off);
	return off;
}

beforeEach(() => {
	strips.all.length = 0;
	resetPenToolsForTest();
	parent = new FakeEl("div", new FakeDoc());
	cornerBefore = getToolbarCorner();
});

afterEach(() => {
	for (const off of unmounts.splice(0)) off();
	resetPenToolsForTest();
	setToolbarCorner(cornerBefore);
	releaseTipModes();
	setInlineTool("pen");
	setPressureSensitivity(true);
	setInkShaping(true);
});

describe("board toolbar", () => {
	it("follows the show and hide setting: hide builds no strip, show builds one, hide again takes it down", () => {
		setPenToolsMode("hide");
		mount();
		expect(strips.all, "a strip was built while the toolbar setting is hide").toHaveLength(0);
		setPenToolsMode("show");
		expect(live(), "show built no strip on the board").toHaveLength(1);
		setPenToolsMode("hide");
		expect(live(), "hide left the board's strip up").toHaveLength(0);
	});

	it("sits in the toolbar corner and moves when the corner changes", () => {
		setPenToolsMode("show");
		mount();
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		expect(strip.corners.at(-1)).toBe(getToolbarCorner());
		const next: ToolbarCorner = getToolbarCorner() === "bottom-left" ? "top-left" : "bottom-left";
		setToolbarCorner(next);
		expect(strip.corners.at(-1), "the board's strip stayed in the old corner").toBe(next);
	});

	it("offers pen, highlighter, eraser, undo and redo, and no button of its own", () => {
		setPenToolsMode("show");
		mount();
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		expect([...(strip.opts.supportedCommands ?? [])].sort()).toEqual(
			[
				"editor:redo",
				"editor:undo",
				"handwriting:inline-tool-eraser",
				"handwriting:inline-tool-highlighter",
				"handwriting:inline-tool-pen",
			].sort()
		);
		expect([...BOARD_TOOL_COMMANDS].sort()).toEqual([...(strip.opts.supportedCommands ?? [])].sort());
		expect(strip.opts.additionalButtons ?? []).toEqual([]);
		expect(strip.host.lassoOn!()).toBe(getInlineLassoMode());
		expect(strip.host.spaceOn!()).toBe(getInlineSpaceMode());
		expect(strip.host.panOn!()).toBe(getInlinePanMode());
		expect(strip.host.canPasteInk!()).toBe(false);
		expect(strip.host.hasInkSelection!()).toBe(false);
	});

	it("undo and redo on the strip step the board's own history and light from it", () => {
		setPenToolsMode("show");
		let canUndo = false;
		const t = target({ canUndo: () => canUndo, canRedo: () => true });
		const passed: string[] = [];
		mount(t, (id) => void passed.push(id));
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		expect(strip.host.canUndo!()).toBe(false);
		canUndo = true;
		expect(strip.host.canUndo!()).toBe(true);
		expect(strip.host.canRedo!()).toBe(true);
		strip.host.exec!("editor:undo");
		strip.host.exec!("editor:redo");
		expect(t.calls.filter((c) => c !== "endStroke")).toEqual(["undo", "redo"]);
		expect(passed, "undo or redo went to the app's commands, not the board").toEqual([]);
	});

	it("undo and redo on the strip end the live stroke first, as a tool button does", () => {
		setPenToolsMode("show");
		const t = target({ canUndo: () => true, canRedo: () => true });
		mount(t);
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		strip.host.exec!("editor:undo");
		strip.host.exec!("editor:redo");
		expect(t.calls).toEqual(["endStroke", "undo", "endStroke", "redo"]);
	});

	it("a tool button ends the live stroke before the tool changes", () => {
		setPenToolsMode("show");
		const t = target();
		const order: string[] = [];
		mount(t, (id) => void order.push(`exec ${id}`));
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		const was = t.endStroke;
		t.endStroke = () => {
			order.push("endStroke");
			was();
		};
		strip.host.exec!("handwriting:inline-tool-highlighter");
		expect(order[0]).toBe("endStroke");
		expect(order.length).toBeGreaterThan(0);
	});

	it("does nothing once the board has gone", () => {
		setPenToolsMode("show");
		let on = true;
		const t = target({ live: () => on });
		const passed: string[] = [];
		mount(t, (id) => void passed.push(id));
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		on = false;
		strip.host.exec!("editor:undo");
		strip.host.exec!("handwriting:inline-tool-pen");
		expect(t.calls).toEqual([]);
		expect(passed).toEqual([]);
	});

	it("its removal takes the strip down and stops following the setting", () => {
		setPenToolsMode("show");
		const off = mount();
		expect(live()).toHaveLength(1);
		off();
		expect(live()).toHaveLength(0);
		setPenToolsMode("hide");
		setPenToolsMode("show");
		expect(live(), "a removed board toolbar came back on a setting change").toHaveLength(0);
	});
});

describe("board toolbar while Lasso, Pan or Insert space holds the pen", () => {
	const pen = BUTTONS.find((b) => b.commandId === "handwriting:inline-tool-pen");
	const boardHost = (): MobileToolsHost => {
		setPenToolsMode("show");
		mount();
		const strip = live()[0];
		if (!strip) throw new Error("precondition: show built no strip");
		return strip.host as unknown as MobileToolsHost;
	};

	it("control: nothing holds the pen, so the board's Pen shows as the tool in hand", () => {
		if (!pen?.isActive) throw new Error("precondition: no Pen button in the strip's table");
		setInlineTool("pen");
		expect(pen.isActive(boardHost()), "the board's Pen is not lit with nothing holding the pen").toBe(true);
	});

	it.each([
		{ name: "Lasso", hold: setInlineLassoMode, read: "lassoOn" as const },
		{ name: "Pan", hold: setInlinePanMode, read: "panOn" as const },
		{ name: "Insert space", hold: setInlineSpaceMode, read: "spaceOn" as const },
	])("$name picked on a note: the board's strip reads it and does not light Pen; the mode let go, Pen lights again", ({ name, hold, read }) => {
		if (!pen?.isActive) throw new Error("precondition: no Pen button in the strip's table");
		setInlineTool("pen");
		hold(true);
		const host = boardHost();
		expect(host[read](), `the board's strip does not see ${name} holding the pen`).toBe(true);
		expect(pen.isActive(host), `the board's Pen is lit while ${name} holds the pen, so a tap on it only opens its pop`).toBe(false);
		hold(false);
		expect(host[read](), `the board's strip still sees ${name} after it was let go`).toBe(false);
		expect(pen.isActive(host), `the board's Pen stays unlit after ${name} was let go`).toBe(true);
	});
});

describe("board pen", () => {
	it("a board pen stroke takes the note's pressure law", () => {
		setInlineTool("pen");
		const nib = boardNib();
		expect(nib.tool).toBe("pen");
		const style = boardStyle(nib);
		expect(style.color).toBe(nib.color);
		expect(style.baseWidth).toBe(nib.width);
		for (const k of ["minWidthFactor", "gamma", "maxWidthFactor", "pressureOffWidthFactor"] as const) {
			expect(style[k], k).toBe(DEFAULT_PEN[k]);
		}
		setPressureSensitivity(true);
		expect(widthForPressure(style, 0.9), "a hard press drew as wide as a light one").toBeGreaterThan(widthForPressure(style, 0.1));
	});

	it("a board's wet layer paints colours as the board's saved ink does, smoothed, and takes e-ink mode's smoothing off when it comes", () => {
		const canvas = (): BandCanvas => {
			const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
			return { getContext: () => ctx } as unknown as BandCanvas;
		};
		const style = boardStyle({ tool: "pen", color: "#000000", width: DEFAULT_PEN.baseWidth });
		const run = (wet: ReturnType<typeof boardWet>): number[] => {
			wet.shape = true;
			const out: number[] = [];
			let x = 0;
			wet.beginStroke({ x: 0, y: 0, pressure: 0.6, t: 0 }, style, false, "exp7");
			out.push(wet.liveHalfWidth(style, 0.6));
			for (let i = 1; i < 16; i++) {
				x += 1 + i * 0.9;
				const p = { x, y: 0, pressure: 0.6, t: i * 8 };
				wet.appendPoint({ x: 0, y: 0, zoom: 1 }, style, p);
				out.push(wet.liveHalfWidth(style, p.pressure));
			}
			return out;
		};
		setInkShaping(true);
		const made = boardWet(canvas());
		expect(made.asSaved, "a board's live ink would change colour at pen-up").toBe(false);
		expect(made.smooth).toBe(true);
		const shaped = run(boardWet(canvas()));
		setInkShaping(false);
		const plain = run(boardWet(canvas()));
		expect(plain, "precondition: smoothing off changes nothing on this stroke").not.toEqual(shaped);
		expect(run(made), "a board wet layer kept the smoothing it was made under").toEqual(plain);
		expect(boardHead(canvas())).toBeTruthy();
	});

	it("dark theme with readable ink on: a black pen's live stroke paints the colour its saved stroke paints", () => {
		const recorder = () => {
			const colours: string[] = [];
			const state: Record<string, unknown> = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 1 };
			const ctx = new Proxy({} as Record<string, unknown>, {
				get(_t, p) {
					const key = String(p);
					if (key in state) return state[key];
					if (key === "fill") return () => colours.push(String(state.fillStyle));
					if (key === "stroke") return () => colours.push(String(state.strokeStyle));
					if (key === "getContextAttributes") return () => ({ desynchronized: false });
					if (key === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
					return () => undefined;
				},
				set(_t, p, v) {
					state[String(p)] = v;
					return true;
				},
			}) as unknown as CanvasRenderingContext2D;
			return { canvas: { width: 4000, height: 4000, getContext: () => ctx } as unknown as BandCanvas, ctx, colours };
		};
		vi.stubGlobal("document", { body: { classList: { contains: (c: string) => c === "theme-dark" } } });
		setInkReadableOnScreen(true);
		try {
			const cam = { x: 0, y: 0, zoom: 1 };
			const points = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 100 + i * 12, y: 200 + i * 3, pressure: 0.5, t: i * 8 }));
			const style = boardStyle({ tool: "pen", color: "#000000", width: DEFAULT_PEN.baseWidth });
			const live = recorder();
			const wet = boardWet(live.canvas);
			wet.beginStroke(points[0]!, style, false);
			for (const p of points.slice(1)) wet.appendPoint(cam, style, p);
			wet.finishStroke(cam, style);
			setLiveInkAsSaved(false);
			const saved = recorder();
			const stroke = { id: "s1", tool: "pen" as const, color: "#000000", width: style.baseWidth, points, bbox: computeBBox(points, style.baseWidth), createdAt: 0 };
			drawCommitted(saved.ctx, cam, [stroke], 4000, 4000, true, "pen", false);
			expect(saved.colours.length, "premise: the saved stroke painted").toBeGreaterThan(0);
			expect(new Set(saved.colours).size, "premise: the saved stroke paints one colour").toBe(1);
			expect(saved.colours[0], "premise: readable ink changed the black pen on the dark theme").not.toBe("#000000");
			expect(live.colours.length, "the live stroke painted nothing").toBeGreaterThan(0);
			for (const c of live.colours) expect(c, "the live stroke changes colour at pen-up").toBe(saved.colours[0]);
		} finally {
			vi.unstubAllGlobals();
			resetInkTheme();
		}
	});

	it("a board highlighter takes the note's highlighter", () => {
		setInlineTool("highlighter");
		const nib = boardNib();
		expect(nib.tool).toBe("highlighter");
		const style = boardStyle(nib);
		for (const k of ["minWidthFactor", "gamma", "maxWidthFactor", "pressureOffWidthFactor"] as const) {
			expect(style[k], k).toBe(HIGHLIGHTER_PEN[k]);
		}
		expect(nib.width).toBeGreaterThan(0);
	});
});
