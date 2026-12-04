// The readable-ink switch on the editor's committed repaint, in the main window and in a popout window.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as InkTheme from "../ink/InkTheme";
import { resetInkTheme } from "../ink/InkTheme";
import { openRepaintRig, type RepaintRig } from "./overlayRig.testutil";

const theme = InkTheme as unknown as { setInkReadableOnScreen?: (on: boolean) => void };

function switchTo(on: boolean): void {
	expect(typeof theme.setInkReadableOnScreen, "the switch has a setter").toBe("function");
	theme.setInkReadableOnScreen!(on);
}

const WHITE = "#f4f4f2";
const BLACK = "#000000";
const LIGHT_INK = "#E6E6E6";
const HOOKS = { onCommittedDraw: () => undefined, onPostDraw: () => undefined };

/** A body whose theme class follows `dark`, the way Obsidian flips it. */
let dark = false;
const body = () => ({ classList: { contains: (c: string) => c === (dark ? "theme-dark" : "theme-light") } });

beforeEach(() => {
	resetInkTheme();
	dark = false;
	vi.stubGlobal("document", {
		get body() {
			return body();
		},
	});
});

afterEach(() => {
	resetInkTheme();
	vi.unstubAllGlobals();
});

/** One full repaint of the committed layer; the colour of every fill and stroke it made, in order. */
function repaintColours(rig: RepaintRig): string[] {
	const seen = rig.canvases!.committed.styles;
	const from = seen.length;
	rig.damageAll();
	rig.repaintNow();
	return seen.slice(from);
}

const open = (colour: string) => openRepaintRig(2, HOOKS, { sized: true }, () => false, () => colour);

function expectEvery(colours: string[], want: string, label: string): void {
	expect(colours.length, `${label}: painted`).toBeGreaterThan(0);
	for (const c of colours) expect(c, label).toBe(want);
}

/** The overlay's view moved into a second window: its own document, whose body Obsidian keeps on the same theme. */
function inPopout(rig: RepaintRig): void {
	const view = rig.overlay.view as { dom: { ownerDocument: Record<string, unknown> } };
	const win = view.dom.ownerDocument.defaultView;
	view.dom.ownerDocument = { defaultView: win, get body() { return body(); } };
}

describe("the editor's committed repaint follows the switch", () => {
	for (const where of ["main window", "popout window"] as const) {
		it(`${where}: switch on, the white pen paints black on light and the black pen light on dark`, async () => {
			switchTo(true);
			const white = await open(WHITE);
			if (where === "popout window") inPopout(white);
			expectEvery(repaintColours(white), BLACK, `${where}, white pen, light`);
			dark = true;
			expectEvery(repaintColours(white), WHITE, `${where}, white pen, dark`);
			const black = await open(BLACK);
			if (where === "popout window") inPopout(black);
			expectEvery(repaintColours(black), LIGHT_INK, `${where}, black pen, dark`);
			dark = false;
			expectEvery(repaintColours(black), BLACK, `${where}, black pen, light`);
		});

		it(`${where}: switch off, every stroke paints as saved on both themes`, async () => {
			switchTo(false);
			for (const c of [WHITE, BLACK]) {
				const rig = await open(c);
				if (where === "popout window") inPopout(rig);
				for (const d of [false, true]) {
					dark = d;
					expectEvery(repaintColours(rig), c, `${where}, ${c}, switch off, ${d ? "dark" : "light"}`);
				}
			}
		});
	}
});
