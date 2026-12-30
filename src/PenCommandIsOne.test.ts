import { beforeEach, describe, expect, it } from "vitest";
import MANUAL from "../docs/manual.md?raw";
import { codeOnly } from "./CodeOnly";
import { RELEASE_NOTES } from "./update/WhatsNew";
import { ALWAYS_COMMANDS, gatedCommands } from "./CommandPaletteSplit";
import {
	clearGatedCommandActions,
	runGatedCommand,
	setRetiredCommandAction,
} from "./CommandPaletteSplit";
import { PEN_INK_TOGGLE } from "./inline/MobileTools";
import { PenCommandHost, keyboardOnOff, togglePenInput } from "./inline/PenCommand";
import { penInkEnabled, resetPenInkForTest, setPenInk } from "./inline/PenInk";
import {
	clearToolPicked,
	markToolPicked,
	mouseActsAsPen,
	setMouseInk,
	toolIsLit,
	toolPickedHere,
} from "./inline/MouseInk";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

const SHIPPED = Object.entries(ALL_TS).filter(([path]) => !path.endsWith(".test.ts"));

const MAIN = codeOnly([ALL_TS["/src/main.ts"] ?? "", ALL_TS["/src/commands/RegisterCommands.ts"] ?? "", ALL_TS["/src/commands/RegisterExportCommands.ts"] ?? ""].join("\n"));

function occurrences(src: string, needle: string): number {
	return src.split(needle).length - 1;
}

function fakeHost(start: { tool?: string; tipMode?: boolean } = {}): PenCommandHost & {
	flips: boolean[];
	picks: number;
} {
	const state = { tool: start.tool ?? "pen", tipMode: start.tipMode ?? false };
	const h = {
		flips: [] as boolean[],
		picks: 0,
		tool: () => state.tool,
		tipMode: () => state.tipMode,
		pickPen: () => {
			h.picks++;
			state.tool = "pen";
			state.tipMode = false;
			markToolPicked();
		},
		afterFlip: (on: boolean) => {
			h.flips.push(on);
		},
	};
	return h;
}

function mouseDrawsHere(neverSeenAPen: boolean): boolean {
	return mouseActsAsPen("mouse", toolIsLit(penInkEnabled()), neverSeenAPen);
}

beforeEach(() => {
	resetPenInkForTest();
	clearToolPicked();
	setMouseInk(false);
	clearGatedCommandActions();
});

describe("the palette carries one pen command, named for what it does", () => {
	it("`inline-tool-pen` is `Keyboard on / off`, beside `Mouse on / off`, and no `Pen on / off` is left", () => {
		const byId = new Map(ALWAYS_COMMANDS.map((c) => [c.id, c.name]));
		expect(byId.get("inline-tool-pen")).toBe("Keyboard on / off");
		expect(byId.get("mouse-ink-toggle")).toBe("Mouse on / off");
		expect(ALWAYS_COMMANDS.map((c) => c.name)).not.toContain("Pen on / off");
		expect(MAIN).toContain('id: "inline-tool-pen"');
		expect(MAIN).toContain('name: tl("Keyboard on / off")');
		expect(MAIN).not.toContain('name: tl("Pen on / off")');
	});

	it("keeps the id, so a hotkey bound to the old `Pen` still resolves", () => {
		expect(ALWAYS_COMMANDS.map((c) => c.id)).toContain("inline-tool-pen");
	});
});

describe("`pen-ink-toggle` is out of the palette, and out of src", () => {
	it("has no addCommand block in main.ts", () => {
		expect(MAIN).not.toContain('id: "pen-ink-toggle"');
	});

	it("is in neither palette table", () => {
		const ids = [...ALWAYS_COMMANDS.map((c) => c.id), ...gatedCommands().map((c) => c.id)];
		expect(ids).not.toContain("pen-ink-toggle");
	});

	it("no shipped file spells the bare id as a string - a second one is a dangling exec", () => {
		for (const [path, src] of SHIPPED) {
			expect(occurrences(codeOnly(src), '"pen-ink-toggle"'), path).toBe(0);
		}
	});

	it("survives in exactly one place: the strip button's own id", () => {
		const spelt = SHIPPED.filter(([, src]) =>
			codeOnly(src).includes('"handwriting:pen-ink-toggle"')
		);
		expect(spelt.map(([path]) => path)).toEqual(["/src/inline/MobileToolsButtons.ts"]);
		expect(occurrences(codeOnly(spelt[0]?.[1] ?? ""), '"handwriting:pen-ink-toggle"')).toBe(1);
		expect(PEN_INK_TOGGLE).toBe("handwriting:pen-ink-toggle");
	});

	it("the mechanism it used to name is all still here", () => {
		setPenInk(false);
		expect(penInkEnabled()).toBe(false);
		expect(codeOnly(ALL_TS["/src/inline/MobileToolsButtons.ts"] ?? "")).toContain(
			"commandId: PEN_INK_TOGGLE"
		);
	});
});

describe("the strip's keyboard button still reaches the switch by that id", () => {
	it("main.ts files a retired action for it, and both spellings run", () => {
		let ran = 0;
		setRetiredCommandAction(PEN_INK_TOGGLE, () => ran++);
		expect(runGatedCommand(PEN_INK_TOGGLE)).toBe(true);
		expect(runGatedCommand("pen-ink-toggle")).toBe(true);
		expect(ran).toBe(2);
		expect(MAIN).toContain("setRetiredCommandAction(PEN_INK_TOGGLE,");
	});

	it("still means flip the switch and nothing else", () => {
		const h = fakeHost({ tool: "highlighter" });
		expect(togglePenInput(h)).toBe(false);
		expect(penInkEnabled()).toBe(false);
		expect(togglePenInput(h)).toBe(true);
		expect(penInkEnabled()).toBe(true);
		expect(h.picks).toBe(0);
		expect(h.tool()).toBe("highlighter");
	});
});

describe("the hotkey that cannot be migrated is documented instead", () => {
	function flat(s: string): string {
		return s.replace(/`/g, "").replace(/\s+/g, " ").trim();
	}

	const NOTE = "note: rebind hotkeys from the old Pen: on / off to Keyboard on / off. hotkeys bound to Pen now run Keyboard on / off.";

	it("the split-ink check is named the same in main.ts and the manual", () => {
		const NAME = "Diagnostics: check for ink split across folders";
		expect(MAIN, "the command name must be code, not a comment").toContain(
			'"' + NAME + '"'
		);
		expect(flat(MANUAL), "the manual tells people to run it by this name").toContain(NAME);
	});

	it("the manual says it, where it lists the palette", () => {
		expect(flat(MANUAL)).toContain(NOTE);
	});

	it("and the mechanism the sentence promises is still wired", () => {
		expect(MAIN).toContain("setRetiredCommandAction(PEN_INK_TOGGLE, () => {");
		expect(MAIN).toContain("togglePenInput(penInkCommandHost)");
		let flipped: boolean | null = null;
		setRetiredCommandAction(PEN_INK_TOGGLE, () => {
			flipped = togglePenInput(fakeHost());
		});
		expect(runGatedCommand(PEN_INK_TOGGLE)).toBe(true);
		expect(flipped).toBe(false);
		expect(penInkEnabled()).toBe(false);
	});
});

describe("Keyboard on / off across the states", () => {
	interface State {
		readonly tool: string;
		readonly tipMode: boolean;
		readonly picked: boolean;
		readonly penInk: boolean;
	}

	interface Case {
		readonly what: string;
		readonly penInk: boolean;
		readonly picked: boolean;
		readonly tool: string;
		readonly tipMode: boolean;
		readonly lit: boolean;
		readonly after: State;
	}

	const OFF_AND_UNPICKED: State = { tool: "pen", tipMode: false, picked: false, penInk: false };

	const CASES: readonly Case[] = [
		{ what: "on, pen lit", penInk: true, picked: true, tool: "pen", tipMode: false, lit: true,
			after: { tool: "pen", tipMode: false, picked: true, penInk: true } },
		{ what: "on, nothing picked", penInk: true, picked: false, tool: "pen", tipMode: false, lit: false,
			after: OFF_AND_UNPICKED },
		{ what: "on, highlighter lit", penInk: true, picked: true, tool: "highlighter", tipMode: false, lit: true,
			after: { tool: "highlighter", tipMode: false, picked: true, penInk: true } },
		{ what: "on, eraser holding the tip", penInk: true, picked: true, tool: "pen", tipMode: true, lit: true,
			after: { tool: "pen", tipMode: true, picked: true, penInk: true } },
		{ what: "off, nothing picked", penInk: false, picked: false, tool: "pen", tipMode: false, lit: false,
			after: OFF_AND_UNPICKED },
		{ what: "off, pen nominally in hand", penInk: false, picked: true, tool: "pen", tipMode: false, lit: false,
			after: OFF_AND_UNPICKED },
		{ what: "off, highlighter held", penInk: false, picked: false, tool: "highlighter", tipMode: false, lit: false,
			after: { tool: "highlighter", tipMode: false, picked: false, penInk: false } },
	];

	for (const c of CASES) {
		it(`${c.what}: ${c.lit ? "goes to keyboard mode" : "turns pen input on with the same tool"}`, () => {
			setPenInk(c.penInk);
			if (c.picked) markToolPicked();
			else clearToolPicked();
			const h = fakeHost({ tool: c.tool, tipMode: c.tipMode });

			expect(toolIsLit(penInkEnabled())).toBe(c.lit);
			expect(keyboardOnOff(h)).toBe(!c.lit);
			expect(penInkEnabled()).toBe(!c.lit);
			expect(h.picks).toBe(0);
			expect(h.flips).toEqual([!c.lit]);
			expect(h.tool()).toBe(c.tool);
			expect(h.tipMode()).toBe(c.tipMode);
			expect(toolPickedHere()).toBe(!c.lit);
		});
	}

	it("twice over: the tool never changes, and it inks again only where it was lit", () => {
		const roundTripped: string[] = [];
		for (const c of CASES) {
			setPenInk(c.penInk);
			if (c.picked) markToolPicked();
			else clearToolPicked();
			const h = fakeHost({ tool: c.tool, tipMode: c.tipMode });

			const first = keyboardOnOff(h);
			expect(keyboardOnOff(h), c.what).toBe(!first);

			const end = {
				tool: h.tool(),
				tipMode: h.tipMode(),
				picked: toolPickedHere(),
				penInk: penInkEnabled(),
			};
			expect(end, c.what).toEqual(c.after);
			expect(end.tool, c.what).toBe(c.tool);
			expect(end.tipMode, c.what).toBe(c.tipMode);
			expect(end.picked, c.what).toBe(end.penInk);
			expect(end.penInk, c.what).toBe(c.lit);

			const start = { tool: c.tool, tipMode: c.tipMode, picked: c.picked, penInk: c.penInk };
			if (JSON.stringify(end) === JSON.stringify(start)) roundTripped.push(c.what);
		}
		expect(roundTripped).toEqual([
			"on, pen lit",
			"on, highlighter lit",
			"on, eraser holding the tip",
			"off, nothing picked",
			"off, highlighter held",
		]);
	});
});

describe("the mouse-only round trip", () => {
	const NEVER_SEEN_A_PEN = true;

	it("dark, lit and drawing, dark again, lit and drawing again", () => {
		const h = fakeHost();
		expect(mouseDrawsHere(NEVER_SEEN_A_PEN)).toBe(false);

		expect(keyboardOnOff(h)).toBe(true);
		expect(penInkEnabled()).toBe(true);
		expect(toolPickedHere()).toBe(true);
		expect(mouseDrawsHere(NEVER_SEEN_A_PEN)).toBe(true);

		expect(keyboardOnOff(h)).toBe(false);
		expect(penInkEnabled()).toBe(false);
		expect(toolPickedHere()).toBe(false);
		expect(mouseDrawsHere(NEVER_SEEN_A_PEN)).toBe(false);

		expect(keyboardOnOff(h)).toBe(true);
		expect(penInkEnabled()).toBe(true);
		expect(toolPickedHere()).toBe(true);
		expect(mouseDrawsHere(NEVER_SEEN_A_PEN)).toBe(true);
	});

	it("without touching the mouse switch, either way", () => {
		const h = fakeHost();
		const src = codeOnly(ALL_TS["/src/inline/PenCommand.ts"] ?? "");
		keyboardOnOff(h);
		keyboardOnOff(h);
		expect(src).not.toContain("setMouseInk");
		expect(src).not.toContain("armMouseInkQuietly");
		expect(src).not.toContain("disarmMouseInkQuietly");
	});
});

describe("on a device that has seen a pen, the command leaves the mouse alone", () => {
	const HAS_SEEN_A_PEN = false;

	it("the mouse setting alone decides, before and after", () => {
		const h = fakeHost();
		keyboardOnOff(h);
		expect(mouseDrawsHere(HAS_SEEN_A_PEN)).toBe(false);
		keyboardOnOff(h);
		expect(mouseDrawsHere(HAS_SEEN_A_PEN)).toBe(false);

		setMouseInk(true);
		keyboardOnOff(h);
		expect(mouseDrawsHere(HAS_SEEN_A_PEN)).toBe(true);
		keyboardOnOff(h);
		expect(mouseDrawsHere(HAS_SEEN_A_PEN)).toBe(true);
	});
});

describe("the composed pieces are the ones already in the tree", () => {
	it("the router's grant is the expression this file restates", () => {
		expect(codeOnly(ALL_TS["/src/inline/InlinePenRouter.ts"] ?? "")).toContain(
			"mouseActsAsPen(e.pointerType, toolIsLit(!this.penOff()), deviceHasNeverSeenAPen())"
		);
	});

	it("main.ts's pickPen is still setInlineTool, which is what marks the pick", () => {
		const host = MAIN.slice(MAIN.indexOf("const penInkCommandHost"), MAIN.indexOf("afterFlip:"));
		expect(host).toContain('setInlineTool("pen")');
		expect(host).toContain("setInlineEraserMode(false)");
		expect(host).toContain("setInlineLassoMode(false)");
		expect(host).toContain("setInlineSpaceMode(false)");
		expect(host).toContain("setInlinePanMode(false)");
	});

	it("PenCommand.ts adds no state of its own: one flag, read and written", () => {
		const src = codeOnly(ALL_TS["/src/inline/PenCommand.ts"] ?? "");
		expect(src).not.toMatch(/^let /m);
		expect(occurrences(src, "setPenInk(")).toBe(5);
		expect(src).toContain("toolIsLit(penInkEnabled())");
	});
});
