/**
 * One id, two presses: the palette's Keyboard on / off and the toolbar's Pen
 * button both name `inline-tool-pen`. The real registerCommands runs on a bare
 * plugin; the strip press is the three toolbar routes' own shape, filed action
 * first and the registry after.
 */
import { beforeEach, describe, expect, it } from "vitest";

import NOTE_ROUTE from "../inline/InkOverlayLifecycle.ts?raw";
import PDF_ROUTE from "../pdf/PdfClaims.ts?raw";
import SLIDES_ROUTE from "../slides/SlidesTools.ts?raw";
import { codeOnly } from "../CodeOnly";
import { runGatedCommand } from "../CommandPaletteSplit";
import { HandwritingPlugin } from "../main";
import { clearToolPicked, markToolPicked, toolPickedHere } from "../inline/MouseInk";
import type { PenCommandHost } from "../inline/PenCommand";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "../inline/PenInk";
import { markPenHardwareSeen, resetPenToolsForTest } from "../inline/PenToolsMode";

type Deps = Parameters<HandwritingPlugin["registerCommands"]>[0];
type Cmd = { id: string; callback?: () => void };

type BarePlugin = {
	addCommand(command: Cmd): unknown;
	settings: { colorSizeCommands: boolean; devDiagnostics: boolean };
	gatedCommandDefs: Map<string, unknown>;
	registerCommands(deps: Deps): void;
};

const PEN_ID = "handwriting:inline-tool-pen";

/** main.ts's host with the chrome counted: pickPen is the pen pick and the four tip-mode exits. */
function makeHost(start: { tool: string; tipMode: boolean }) {
	const state = { ...start, picks: 0 };
	const host: PenCommandHost = {
		tool: () => state.tool,
		tipMode: () => state.tipMode,
		pickPen: () => {
			state.picks++;
			state.tool = "pen";
			state.tipMode = false;
			markToolPicked();
		},
		afterFlip: () => {},
	};
	return { state, host };
}

/** Registers the real commands and hands back the palette press and the strip press. */
function register(host: PenCommandHost) {
	const registry = new Map<string, Cmd>();
	const plugin = Object.create(HandwritingPlugin.prototype) as BarePlugin;
	plugin.addCommand = (command) => {
		registry.set(command.id, command);
		return command;
	};
	plugin.settings = { colorSizeCommands: false, devDiagnostics: false };
	plugin.gatedCommandDefs = new Map();
	const quiet = (): void => {};
	plugin.registerCommands({
		TRACE_UPLOAD_URL: "",
		loadedBuild: (version) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
		penInkCommandHost: host,
		penToggleNoticeText: (on) => String(on),
		platformOs: () => "",
		showPenToggleNotice: quiet,
		showEraserToggleNotice: quiet,
		showLassoToggleNotice: quiet,
		showSpaceToggleNotice: quiet,
		showPanToggleNotice: quiet,
		showMouseInkToggleNotice: quiet,
	});
	const executeCommandById = (id: string): void => {
		registry.get(id.slice("handwriting:".length))?.callback?.();
	};
	return {
		palette: (): void => executeCommandById(PEN_ID),
		strip: (): void => {
			if (!runGatedCommand(PEN_ID)) executeCommandById(PEN_ID);
		},
	};
}

/** Pen input on and a tool picked, or pen input off (which unpicks). */
function startWith(penInk: boolean): void {
	setPenInk(penInk);
	if (penInk) markToolPicked();
}

beforeEach(() => {
	resetPenToolsForTest();
	resetPenInkForTest();
	clearToolPicked();
});

const HELD = [
	{ what: "highlighter lit", tool: "highlighter", tipMode: false },
	{ what: "eraser on the tip", tool: "pen", tipMode: true },
	{ what: "pen lit", tool: "pen", tipMode: false },
] as const;

describe("Keyboard on / off from the palette", () => {
	for (const held of HELD) {
		it(`${held.what}: press one goes to keyboard mode, press two brings the same tool back`, () => {
			startWith(true);
			const { state, host } = makeHost(held);
			const run = register(host);

			run.palette();
			expect(penInkEnabled(), "press one left pen input on").toBe(false);
			expect([state.tool, state.tipMode]).toEqual([held.tool, held.tipMode]);

			run.palette();
			expect(penInkEnabled()).toBe(true);
			expect(toolPickedHere()).toBe(true);
			expect([state.tool, state.tipMode]).toEqual([held.tool, held.tipMode]);
			expect(state.picks).toBe(0);
		});
	}

	it("a pen has written here, nothing picked: press one goes to keyboard mode, press two turns pen input on", () => {
		markPenHardwareSeen();
		setPenInk(true);
		expect(toolPickedHere(), "start has a tool picked").toBe(false);
		const { state, host } = makeHost({ tool: "pen", tipMode: false });
		const run = register(host);

		run.palette();
		expect(penInkEnabled(), "press one left pen input on").toBe(false);

		run.palette();
		expect(penInkEnabled()).toBe(true);
		expect(toolPickedHere()).toBe(true);
		expect([state.tool, state.tipMode, state.picks]).toEqual(["pen", false, 0]);
	});
});

describe("the toolbar Pen button still picks the pen", () => {
	const STARTS = [
		{ what: "highlighter lit", penInk: true, tool: "highlighter", tipMode: false },
		{ what: "eraser on the tip", penInk: true, tool: "pen", tipMode: true },
		{ what: "keyboard mode holding the highlighter", penInk: false, tool: "highlighter", tipMode: false },
	] as const;
	for (const s of STARTS) {
		it(`${s.what}: one press is the pen, lit and inking`, () => {
			startWith(s.penInk);
			const { state, host } = makeHost(s);
			register(host).strip();
			expect(penInkEnabled()).toBe(true);
			expect(toolPickedHere()).toBe(true);
			expect([state.tool, state.tipMode, state.picks]).toEqual(["pen", false, 1]);
		});
	}

	it("pen lit: one press puts it down, as it always has", () => {
		startWith(true);
		const { state, host } = makeHost({ tool: "pen", tipMode: false });
		register(host).strip();
		expect(penInkEnabled()).toBe(false);
		expect(state.picks).toBe(0);
	});

	const ROUTES = [
		["note", NOTE_ROUTE, "else if (!runGatedCommand(id)) commands.executeCommandById(id);"],
		["PDF", PDF_ROUTE, "if (runGatedCommand(commandId)) return;"],
		["slides", SLIDES_ROUTE, "if (!runGatedCommand(id)) exec(id);"],
	] as const;
	for (const [where, src, line] of ROUTES) {
		it(`the ${where} toolbar tries the filed action before the command registry`, () => {
			expect(codeOnly(src)).toContain(line);
		});
	}
});
