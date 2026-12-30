import { activeSlidesActions } from "./SlidesInkSurface";
import { isSlidesControl } from "./SlidesActions";
import { presentationCommands } from "./SlidesTools";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { treeHasNotes } from "../treeNotes.testutil";

vi.mock("../inline/MobileTools", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class MobileTools {
		setCorner(): void {}
		refresh(): void {}
		stale(): boolean {
			return false;
		}
		destroy(): void {}
	}
	return { ...actual, MobileTools };
});

import stylesSrc from "../../styles.css?raw";
import surfaceSrc from "./SlidesInkSurface.ts?raw";
import mainOnly from "../main.ts?raw";
import lifecycleSrc from "../PluginLifecycle.ts?raw";
import onloadSrc from "../PluginOnload.ts?raw";
import { codeOnly } from "../CodeOnly";
import { surfaceFiles } from "../inline/surfaceFiles.testutil";
import {
	IDLE_SESSION,
	NOTE_CHECK_CHARS,
	NOTE_CHECK_NEEDLE_CHARS,
	PALM_CONTACT_SWALLOW_PX,
	ScreenRect,
	SlidesDeck,
	SlidesInkHost,
	type SlideNib,
	PEN_CONTACT_GUARDED_EVENTS,
	PEN_GUARDED_EVENTS,
	PEN_GUARD_TAIL_MS,
	PEN_NEAR_TAIL_MS,
	PEN_RELEASE_TAIL_MS,
	SILENT_LIFT_QUIET_MS,
	SLIDES_DESYNCHRONIZED,
	SLIDES_SIDECAR_SUFFIX,
	STROKE_HOLD_MS,
	StrokeSession,
	TAP_MS,
	TAP_SLOP_PX,
	claimsContact,
	contactBecameStroke,
	deckSectionText,
	eraserHitsInSlide,
	eraserIntent,
	insideRect,
	isEraserContact,
	isPenHoverEvent,
	palmShapedContact,
	penIsNear,
	suppressDeckContextMenu,
	withinPalmReleaseTail,
	keptSlides,
	mapScreenToSlide,
	noteMatchesDeck,
	onSlidesCssChange,
	pageOfSlide,
	partialEraseInSlide,
	presentIndex,
	remapSlides,
	remapStrokes,
	settleSlidesInk,
	reloadSlidesExternal,
	scanForSlides,
	sectionHash,
	sectionHashes,
	setSlidesInk,
	silentLift,
	slideCamera,
	slideEraseCircle,
	slideOfPage,
	slideScale,
	slidesBackingScale,
	slidesSidecarId,
	splitSlideSections,
	strokeSessionReducer,
	swallowDuringPenContact,
} from "./SlidesInkSurface";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { silentLift as routerSilentLift } from "../input/PointerRouter";
import { GUARD_SUBTREE_CLASS } from "../inline/GuardStyle";
import { type PenToolsMode, resetPenToolsForTest, setPenToolsMode } from "../inline/PenToolsMode";
import { claimMarkdown } from "../inline/InlineClaim";
import { MAX_BACKING_AREA } from "../inline/ZoomScale";
import { mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { getEraserRadiusPx, setEraserRadiusPx } from "../inline/InkOverlay";
import { DEFAULT_ERASER_RADIUS_PX } from "../ink/EraserSize";
import { runGatedCommand } from "../CommandPaletteSplit";
import { HandwritingPlugin } from "../main";
import { mountSlidesTools } from "./SlidesTools";
import { hideCursorSurfaces } from "../inline/InkOverlayToolState";
import { FakeDoc as ToolsDoc, FakeEl as ToolsEl } from "../testUtils/fakeDom";
import { setPredictionEink } from "../inline/StrokePrediction";
import { setSideButtonErases, setTipMode } from "../inline/TipMode";
import { PageData, ParseResult, emptyPage, isSafePageId } from "../model/PageData";
import { inkThemeOverride, setInkReadableOnScreen, setInkThemeOverride } from "../ink/InkTheme";
import { InkStroke, type InkPoint } from "../ink/Stroke";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { setInkShaping } from "../ink/InkShape";

const mainSrc = [mainOnly, lifecycleSrc, onloadSrc].join("\n");

const TEST_BUILD_ID = "test-build";

const SLIDES_TS = import.meta.glob("/src/slides/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function surfaceAllSrc(): string {
	return surfaceFiles("slides")
		.map((file) => {
			expect(SLIDES_TS[file], `${file} is not in the glob`).toBeDefined();
			return SLIDES_TS[file]!;
		})
		.join("\n");
}

function slice(from: string, to: string, source: string = surfaceSrc): string {
	const src = source.replace(/\r\n/g, "\n");
	const start = src.indexOf(from);
	expect(start, `anchor not found: ${from}`).toBeGreaterThan(-1);
	const rest = src.slice(start + from.length);
	const end = rest.indexOf(to);
	expect(end, `closing anchor not found: ${to}`).toBeGreaterThan(-1);
	return rest.slice(0, end);
}

describe("the mapping", () => {
	it("inverts reveal's scale and letterbox offset", () => {
		const rect = { left: 100, top: 200, width: 480, height: 350 };
		expect(slideScale(rect, 960)).toBe(0.5);
		expect(mapScreenToSlide(340, 375, rect, 960)).toEqual({ x: 480, y: 350 });
	});

	it("keeps the letterbox negative rather than clamping it", () => {
		const rect = { left: 100, top: 200, width: 480, height: 350 };
		expect(mapScreenToSlide(80, 200, rect, 960)).toEqual({ x: -40, y: 0 });
	});

	it("returns k=1 rather than NaN for a deck with no layout yet", () => {
		expect(slideScale({ left: 0, top: 0, width: 0, height: 0 }, 960)).toBe(1);
		expect(slideScale({ left: 0, top: 0, width: 480, height: 0 }, 0)).toBe(1);
	});

	it("places the camera so deck-logical ink lands on a viewport canvas", () => {
		const deck = { left: 100, top: 200, width: 480, height: 350 };
		const viewport = { left: 20, top: 50, width: 640, height: 480 };
		const cam = slideCamera(deck, viewport, 0.5);
		expect((0 - cam.x) * cam.zoom).toBeCloseTo(80);
		expect((0 - cam.y) * cam.zoom).toBeCloseTo(150);
		expect(cam.zoom).toBe(0.5);
	});

	it("includes the edges of the viewport in the hit test", () => {
		const r = { left: 10, top: 10, width: 100, height: 50 };
		expect(insideRect(10, 10, r)).toBe(true);
		expect(insideRect(110, 60, r)).toBe(true);
		expect(insideRect(9.9, 30, r)).toBe(false);
	});

	it("finds the present slide, and answers -1 before reveal marks one", () => {
		const s = (...classes: string[]) => ({ classList: { contains: (c: string) => classes.includes(c) } });
		expect(presentIndex([s("past"), s("present"), s("future")])).toBe(1);
		expect(presentIndex([s("future"), s("future")])).toBe(-1);
		expect(presentIndex([s("present"), s("present")])).toBe(0);
	});
});

describe("tap vs stroke (Alan's ruling, §3.3)", () => {
	it("is a tap when the pen neither moved nor lingered", () => {
		expect(contactBecameStroke(0, 0, 10)).toBe(false);
		expect(contactBecameStroke(3, 3, 200)).toBe(false);
		expect(contactBecameStroke(TAP_SLOP_PX, 0, TAP_MS)).toBe(false);
	});

	it("is a stroke past the slop, whatever the clock says", () => {
		expect(contactBecameStroke(TAP_SLOP_PX + 0.1, 0, 1)).toBe(true);
		expect(contactBecameStroke(0, -20, 5)).toBe(true);
		expect(contactBecameStroke(5, 5, 0)).toBe(true);
	});

	it("is a stroke past the clock, even with no movement: the deliberate dot", () => {
		expect(contactBecameStroke(0, 0, TAP_MS + 1)).toBe(true);
	});

	it("swallows reveal's navigation only while a stroke is live", () => {
		for (const type of PEN_GUARDED_EVENTS) {
			expect(swallowDuringPenContact(false, true, type, "pen")).toBe(true);
			expect(swallowDuringPenContact(false, false, type, "pen")).toBe(false);
		}
	});

	it("never swallows a PEN or MOUSE pointerdown, or the deck loses its keyboard", () => {
		expect(PEN_GUARDED_EVENTS).not.toContain("pointerdown");
		for (const penDown of [false, true]) {
			for (const strokeLive of [false, true]) {
				expect(swallowDuringPenContact(penDown, strokeLive, "pointerdown", "pen")).toBe(false);
				expect(swallowDuringPenContact(penDown, strokeLive, "pointerdown", "mouse")).toBe(false);
			}
		}
		expect(swallowDuringPenContact(true, true, "keydown", undefined)).toBe(false);
	});

	it("has no target whitelist: the two flags are the only gate", () => {
		const guard = slice("function onGuardedEvent(this: SlidesDeck, ev: Event): void {", "\n\t}\n", SLIDES_TS["/src/slides/SlidesPenGuards.ts"]);
		expect(guard).toContain("swallowDuringPenContact(");
		expect(guard).toContain("this.penContact && this.penStroke");
		expect(guard).toContain("ev.type");
		expect(guard).toContain("pointerType");
		expect(guard).toContain("ev.stopPropagation()");
		expect(guard).not.toContain("closest");
		expect(guard).not.toContain("preventDefault");
	});
});

describe("palm guard (Alan, 2026-09-05: \"palm during a stroke ... so it is bullet proof\")", () => {
	it("swallows a touch pointermove while the pen is down: the palm cannot swipe", () => {
		expect(swallowDuringPenContact(true, true, "pointermove", "touch")).toBe(true);
	});

	it("swallows a touch pointerdown while the pen is down", () => {
		expect(swallowDuringPenContact(true, true, "pointerdown", "touch")).toBe(true);
		expect(swallowDuringPenContact(true, true, "pointerup", "touch")).toBe(true);
		expect(swallowDuringPenContact(true, true, "pointercancel", "touch")).toBe(true);
	});

	it("swallows the touch* three while the pen is down, pointerType or not", () => {
		for (const type of ["touchstart", "touchmove", "touchend"]) {
			expect(swallowDuringPenContact(true, false, type, undefined)).toBe(true);
		}
	});

	it("swallows a touch pointermove for an UNPROMOTED contact: contact, not stroke", () => {
		expect(swallowDuringPenContact(true, false, "pointermove", "touch")).toBe(true);
	});

	it("swallows nothing touch-shaped with no pen down: a finger alone still swipes", () => {
		for (const type of PEN_CONTACT_GUARDED_EVENTS) {
			expect(swallowDuringPenContact(false, false, type, "touch")).toBe(false);
		}
		expect(swallowDuringPenContact(false, false, "pointermove", "touch")).toBe(false);
	});

	it("never swallows pen or mouse by the palm rule", () => {
		for (const type of PEN_CONTACT_GUARDED_EVENTS.filter((t) => t.startsWith("pointer"))) {
			expect(swallowDuringPenContact(true, false, type, "pen")).toBe(false);
			expect(swallowDuringPenContact(true, false, type, "mouse")).toBe(false);
		}
		expect(swallowDuringPenContact(true, true, "pointerup", "pen")).toBe(true);
		expect(swallowDuringPenContact(true, true, "pointermove", "pen")).toBe(false);
	});

	it("reads a pen pointermove with no buttons as a hover sample, and nothing else", () => {
		expect(isPenHoverEvent("pointermove", "pen", 0)).toBe(true);
		expect(isPenHoverEvent("pointermove", "pen", 1)).toBe(false);
		expect(isPenHoverEvent("pointermove", "touch", 0)).toBe(false);
		expect(isPenHoverEvent("pointermove", "mouse", 0)).toBe(false);
		expect(isPenHoverEvent("pointerdown", "pen", 0)).toBe(false);
		expect(isPenHoverEvent("pointermove", undefined, undefined)).toBe(false);
	});

	it("keeps PalmGate's two windows: 300 ms of hover, 250 ms after a lift", () => {
		expect(PEN_NEAR_TAIL_MS).toBe(300);
		expect(PEN_RELEASE_TAIL_MS).toBe(250);
		expect(penIsNear(1000, 1000 + PEN_NEAR_TAIL_MS - 1)).toBe(true);
		expect(penIsNear(1000, 1000 + PEN_NEAR_TAIL_MS)).toBe(false);
		expect(withinPalmReleaseTail(1000, 1000 + PEN_RELEASE_TAIL_MS - 1)).toBe(true);
		expect(withinPalmReleaseTail(1000, 1000 + PEN_RELEASE_TAIL_MS)).toBe(false);
		expect(penIsNear(-Infinity, 0)).toBe(false);
		expect(withinPalmReleaseTail(-Infinity, 0)).toBe(false);
	});

	it("reads PalmShield's radius threshold as a pointer DIAMETER", () => {
		expect(PALM_CONTACT_SWALLOW_PX).toBe(32);
		expect(palmShapedContact(PALM_CONTACT_SWALLOW_PX, 4)).toBe(true);
		expect(palmShapedContact(4, PALM_CONTACT_SWALLOW_PX)).toBe(true);
		expect(palmShapedContact(PALM_CONTACT_SWALLOW_PX - 1, 4)).toBe(false);
		expect(palmShapedContact(1, 1)).toBe(false);
		expect(palmShapedContact(undefined, undefined)).toBe(false);
	});

	it("keeps the two lists separate, which is what makes S4 survivable", () => {
		expect(PEN_GUARDED_EVENTS).not.toContain("pointerdown");
		expect(PEN_CONTACT_GUARDED_EVENTS).toContain("pointerdown");
		expect(PEN_CONTACT_GUARDED_EVENTS).toContain("pointermove");
		expect(PEN_CONTACT_GUARDED_EVENTS).toContain("pointercancel");
	});
});

describe("suppressDeckContextMenu (InlinePenRouter.contextMenuSuppressed's shape)", () => {
	const base = { penDown: false, strokeLive: false, penNear: false, pointerType: "mouse" };

	it("suppresses while a claimed gesture owns the moment", () => {
		expect(suppressDeckContextMenu({ ...base, strokeLive: true })).toBe(true);
		expect(suppressDeckContextMenu({ ...base, penDown: true })).toBe(true);
	});

	it("suppresses a pen-sourced menu and one raised while the pen hovers", () => {
		expect(suppressDeckContextMenu({ ...base, pointerType: "pen" })).toBe(true);
		expect(suppressDeckContextMenu({ ...base, penNear: true, pointerType: "touch" })).toBe(true);
	});

	it("never suppresses an ordinary right-click away from the pen", () => {
		expect(suppressDeckContextMenu(base)).toBe(false);
		expect(suppressDeckContextMenu({ ...base, pointerType: "touch" })).toBe(false);
		expect(suppressDeckContextMenu({ ...base, pointerType: undefined })).toBe(false);
	});
});

describe("mouse ink claim (roadmap: mouse input; Alan/Paladin, mouse-only, 2026-09-05)", () => {
	it("claims a primary pen contact whether or not mouse ink is on", () => {
		expect(claimsContact("pen", true, 0, false)).toBe(true);
		expect(claimsContact("pen", true, 0, true)).toBe(true);
	});

	it("claims a pen contact that is not the primary pointer", () => {
		expect(claimsContact("pen", false, 0, false)).toBe(true);
		expect(claimsContact("pen", false, 0, true)).toBe(true);
	});

	it("does not claim a mouse contact while mouse ink is off - today's behaviour, unchanged", () => {
		expect(claimsContact("mouse", true, 1, false)).toBe(false);
	});

	it("claims a mouse LEFT-button contact once mouse ink is on", () => {
		expect(claimsContact("mouse", true, 1, true)).toBe(true);
	});

	it("never claims a mouse right or middle button, mouse ink on or not", () => {
		expect(claimsContact("mouse", true, 2, true)).toBe(false);
		expect(claimsContact("mouse", true, 4, true)).toBe(false);
	});

	it("never claims touch, mouse ink on or not", () => {
		expect(claimsContact("touch", true, 1, false)).toBe(false);
		expect(claimsContact("touch", true, 1, true)).toBe(false);
	});
});

describe("mouse ink: the tap rule applies unchanged (§3.3, A1)", () => {
	it("a mouse tap passes its click through: no movement, no lingering, not swallowed", () => {
		expect(claimsContact("mouse", true, 1, true)).toBe(true);
		const becameStroke = contactBecameStroke(2, 1, 40);
		expect(becameStroke).toBe(false);
		expect(swallowDuringPenContact(true, becameStroke, "click", "mouse")).toBe(false);
	});

	it("a mouse drag swallows its click: past the slop, the stroke owns the contact", () => {
		expect(claimsContact("mouse", true, 1, true)).toBe(true);
		const becameStroke = contactBecameStroke(40, 0, 60);
		expect(becameStroke).toBe(true);
		expect(swallowDuringPenContact(true, becameStroke, "click", "mouse")).toBe(true);
	});
});

describe("eraser (§3.7, item B1)", () => {
	it("classifies both browsers' encodings of the tail eraser end as erasing, same as InlinePenRouter", () => {
		expect(isEraserContact(32, 0)).toBe(true);
		expect(isEraserContact(0, 5)).toBe(true);
		expect(isEraserContact(32 | 1, 0)).toBe(true);
	});

	it("does not classify the tip or a barrel-held side button as erasing", () => {
		expect(isEraserContact(1, 0)).toBe(false);
		expect(isEraserContact(2, 0)).toBe(false);
		expect(isEraserContact(0, -1)).toBe(false);
	});

	it("erases with the mouse only under eraser mode, mouse ink, and the left button (pinned to BandEraser.test.ts)", () => {
		expect(eraserIntent("mouse", 1, 0, true, true)).toBe(true);
		expect(eraserIntent("mouse", 1, 0, true, false)).toBe(false);
		expect(eraserIntent("mouse", 1, 0, false, true)).toBe(false);
		expect(eraserIntent("mouse", 2, 2, true, true)).toBe(false);
		expect(eraserIntent("touch", 1, 0, true, true)).toBe(false);
	});

	it("gives the pen arm eraser-mode widening too, exactly as bandEraserIntent has it", () => {
		expect(eraserIntent("pen", 32, 0, false, false)).toBe(true);
		expect(eraserIntent("pen", 1, 0, true, false)).toBe(true);
	});

	it("pen eraser end claims: buttons bit (pinned to BandEraser.test.ts)", () => {
		expect(eraserIntent("pen", 32, 0, false, false)).toBe(true);
	});

	it("pen eraser end claims: button 5 on the transition event (pinned to BandEraser.test.ts)", () => {
		expect(eraserIntent("pen", 0, 5, false, false)).toBe(true);
	});

	it("pen tip in eraser mode claims (pinned to BandEraser.test.ts)", () => {
		expect(eraserIntent("pen", 1, 0, true, false)).toBe(true);
	});

	it("pen tip outside eraser mode inks instead (pinned to BandEraser.test.ts)", () => {
		expect(eraserIntent("pen", 1, 0, false, false)).toBe(false);
	});

	it("pen side button is not an eraser (pinned to BandEraser.test.ts)", () => {
		expect(eraserIntent("pen", 2, 0, false, false)).toBe(false);
	});

	it("does not import the router to get that rule - src/slides restates it", () => {
		expect(surfaceSrc.replace(/\r\n/g, "\n")).not.toMatch(
			/^import[^\n]*InlinePenRouter/m
		);
	});

	function stroke(id: string, x: number, y: number): InkStroke {
		const p = { x, y, pressure: 0.5, t: 0 };
		return {
			id,
			tool: "pen",
			color: "#000",
			width: 2,
			points: [p, { ...p, x: x + 1 }],
			bbox: { x, y, width: 1, height: 0 },
			createdAt: 0,
		};
	}

	it("hits a stroke under the eraser circle, in deck-logical coordinates", () => {
		const rect = { left: 100, top: 200, width: 480, height: 350 };
		const s = stroke("a", 490, 360);
		const clientX = 100 + 490 * 0.5;
		const clientY = 200 + 360 * 0.5;
		const hits = eraserHitsInSlide([s], clientX, clientY, rect, 960, 14);
		expect(hits).toEqual(["a"]);
	});

	it("misses a stroke outside the circle once the radius is scaled by k", () => {
		const rect = { left: 100, top: 200, width: 480, height: 350 };
		const s = stroke("far", 690, 360);
		const clientX = 100 + 490 * 0.5;
		const clientY = 200 + 360 * 0.5;
		expect(eraserHitsInSlide([s], clientX, clientY, rect, 960, 14)).toEqual([]);
	});

	it("scales the radius with k exactly like the tip's own mapping", () => {
		const rect = { left: 0, top: 0, width: 960, height: 700 };
		const s = stroke("close", 10, 0);
		expect(eraserHitsInSlide([s], 0, 0, rect, 960, 14)).toEqual(["close"]);
		expect(eraserHitsInSlide([s], 0, 0, rect, 960, 8)).toEqual([]);
	});
});

describe("the eraser move path costs one repaint (§3.2)", () => {
	it("leaves the repaint to the caller instead of doing one per hit sample", () => {
		const eraseAt = slice("function eraseAt(this: SlidesDeck, clientX: number, clientY: number): boolean {", "\n\t}\n", SLIDES_TS["/src/slides/SlidesPointerPath.ts"]);
		expect(eraseAt).toContain("eraserHitsInSlide(");
		expect(eraseAt).not.toContain("this.repaint()");
	});

	it("marks the slide dirty once AFTER the coalesced loop, and never repaints inside it", () => {
		const branch = slice("if (this.erasing) {", "ev.preventDefault();", SLIDES_TS["/src/slides/SlidesPointerPath.ts"]);
		expect(branch).toContain("for (const s of list) {");
		expect(branch).toContain("if (this.eraseAt(s.clientX, s.clientY)) erased = true;");
		expect(branch).not.toContain("this.repaint()");
		expect(branch.split("this.markErased()").length - 1).toBe(1);
		expect(branch.indexOf("if (erased) this.markErased();")).toBeGreaterThan(
			branch.indexOf("for (const s of list) {")
		);
	});

	it("no longer touches anything on pointerdown - promotion decides it (regression: eraser ate the close button)", () => {
		const down = slice("this.erasedCount = 0;", "return;", SLIDES_TS["/src/slides/SlidesPointerPath.ts"]);
		expect(down).not.toContain("eraseAt(");
		expect(down).not.toContain("markErased(");
	});

	it("measures the deck on no move at all: the ink path reads the cache", () => {
		const ink = slice("const style = this.activeStyle;", "ev.preventDefault();", SLIDES_TS["/src/slides/SlidesPointerPath.ts"]);
		expect(ink.split("this.geometry()").length - 1).toBe(1);
		expect(ink).not.toContain(".getBoundingClientRect()");
		expect(ink).toContain("this.samplePoint");
	});
});

describe("the touch guard styles.css arms for this surface", () => {
	it("no longer carries a subtree rule for the deck, and still names the right file", () => {
		const css = stylesSrc.replace(/\r\n/g, "\n");
		expect(css).not.toContain(`.reveal.${GUARD_SUBTREE_CLASS} * {`);
		const rulesOnly = css.replace(/\/\*[\s\S]*?\*\//g, "");
		expect(rulesOnly).not.toMatch(/\.reveal\b[^{}]*\{[^}]*touch-action/);
		const editorRule = `.cm-scroller.${GUARD_SUBTREE_CLASS} * {`;
		expect(css).toContain(editorRule);
		expect(css).toContain(`.pdfViewer.${GUARD_SUBTREE_CLASS} *`);
		expect(css).not.toContain("SlidesInkProbe");
		for (const name of new Set(css.match(/\bSlidesInk[A-Za-z]+/g) ?? [])) {
			expect(Object.keys(SLIDES_TS), `the sheet names ${name}`).toContain(`/src/slides/${name}.ts`);
		}
		const editorEnd = css.indexOf("}", css.indexOf(editorRule)) + 1;
		const gap = /^(?:\s+|\/\*[\s\S]*?\*\/)*/.exec(css.slice(editorEnd))?.[0] ?? "";
		const notes = gap.match(/\/\*[\s\S]*?\*\//g) ?? [];
		if (treeHasNotes) {
			expect(css).toContain("SlidesInkSurface");
			expect(notes.length, "no notes stand where the deck's rule stood").toBeGreaterThan(0);
			expect(notes.join("\n")).toContain("SlidesInkSurface");
		} else {
			expect(notes).toEqual([]);
		}
	});
});

describe("section identity", () => {
	const note = `---
title: deck
---
# one

body one

---

# two

---

# three
`;

	it("splits the body on `---` lines outside the frontmatter", () => {
		const sections = splitSlideSections(note);
		expect(sections).toHaveLength(3);
		expect(sections[0]).toContain("# one");
		expect(sections[1]).toContain("# two");
		expect(sections[2]).toContain("# three");
		expect(sections[0]).not.toContain("title: deck");
	});

	describe("counting the way Obsidian's presenter counts", () => {
		it("keeps the empty group a leading `---` under the frontmatter makes", () => {
			expect(splitSlideSections("---\ntitle: d\n---\n\n---\n\n# one\n\n---\n\n# two\n")).toEqual([
				"",
				"\n# one\n",
				"\n# two\n",
			]);
		});

		it("drops the empty group between doubled breaks", () => {
			expect(splitSlideSections("a\n\n---\n\n---\n\nb\n")).toHaveLength(2);
		});

		it("drops the empty group a trailing break makes", () => {
			expect(splitSlideSections("a\n\n---\n\nb\n\n---\n")).toHaveLength(2);
		});

		it("counts `***` and `___` as breaks too", () => {
			expect(splitSlideSections("a\n\n***\n\nb\n")).toHaveLength(2);
			expect(splitSlideSections("a\n\n___\n\nb\n")).toHaveLength(2);
			expect(splitSlideSections("a\n\n- - -\n\nb\n")).toHaveLength(2);
		});

		it("never breaks on a `---` inside a fenced code block", () => {
			const fenced = "# one\n\n```yaml\n---\nkey: value\n---\n```\n\n---\n\n# two\n";
			const sections = splitSlideSections(fenced);
			expect(sections).toHaveLength(2);
			expect(sections[0]).toContain("key: value");
			expect(splitSlideSections("a\n\n~~~\n---\n~~~\n")).toHaveLength(1);
		});

		it("reads a `---` directly under a paragraph as a setext underline", () => {
			expect(splitSlideSections("one\n---\ntwo\n---\nthree\n")).toHaveLength(1);
			expect(splitSlideSections("one\n\n---\n\ntwo\n")).toHaveLength(2);
			expect(splitSlideSections("one\n- - -\ntwo\n")).toHaveLength(2);
			expect(splitSlideSections("# one\n---\n# two\n")).toHaveLength(2);
		});

		it("a single line of text over `---` is a heading: ONE section", () => {
			expect(splitSlideSections("text\n---")).toEqual(["text\n---"]);
			expect(splitSlideSections("text\n---\nmore")).toHaveLength(1);
		});

		it("two lines of text over `---` is a break: TWO sections", () => {
			expect(splitSlideSections("line one\nline two\n---")).toEqual(["line one\nline two"]);
			expect(splitSlideSections("line one\nline two\n---\nmore")).toHaveLength(2);
		});

		it("`--- ` with a trailing space is a break: TWO sections", () => {
			expect(splitSlideSections("text\n--- ")).toEqual(["text"]);
			expect(splitSlideSections("text\n--- \nmore")).toHaveLength(2);
		});

		it("a list item over `---` is a break: TWO sections", () => {
			expect(splitSlideSections("- item\n---")).toEqual(["- item"]);
			expect(splitSlideSections("- item\n---\nmore")).toHaveLength(2);
		});

		it("hands sectionHashes the same count it hands splitSlideSections", () => {
			const deck = "---\ntitle: d\n---\n\n---\n\n# one\n\n---\n\n---\n\n# two\n\n---\n";
			expect(sectionHashes(deck)).toHaveLength(splitSlideSections(deck).length);
			expect(sectionHashes(deck)).toHaveLength(3);
		});
	});

	describe("a bare `---` right under the frontmatter (Paladin, 2026-09-05)", () => {
		const rest = "\n\n# Slide one\n\nDraw here.\n\n---\n\n# Slide two\n\n---\n\n# Slide three\n";

		it("counts the frontmatter's own slide: 4 sections, the first blank", () => {
			const note = "---\nhandwriting-page-id: abc\n---\n---" + rest;
			const sections = splitSlideSections(note);
			expect(sections).toHaveLength(4);
			expect(sections[0]).toBe("");
		});

		it("without frontmatter the leading blank group is still dropped: 3 sections", () => {
			const note = "\n---" + rest;
			const sections = splitSlideSections(note);
			expect(sections).toHaveLength(3);
			expect(sections[0]).toContain("Slide one");
		});

		it("a blank line before the `---` makes no difference to the presenter: still 4", () => {
			const note = "---\nhandwriting-page-id: abc\n---\n\n---" + rest;
			expect(splitSlideSections(note)).toHaveLength(4);
		});

		it("text before the first break is unchanged: 4 sections, the first has words", () => {
			const note = "---\nhandwriting-page-id: abc\n---\nIntro line\n\n---" + rest;
			const sections = splitSlideSections(note);
			expect(sections).toHaveLength(4);
			expect(sections[0]).toContain("Intro line");
		});
	});

	describe("Obsidian comments (Alan, 2026-09-06)", () => {
		it("drops an inline `%%...%%` from the section text", () => {
			expect(splitSlideSections("%%rel%%# Slide one\n\nDraw here.\n")).toEqual([
				"# Slide one\n\nDraw here.\n",
			]);
		});

		it("drops a block comment spanning two lines without changing the count", () => {
			const note = "# one\n\n%%a note\nover two lines%%\n\nbody\n\n---\n\n# two\n";
			const sections = splitSlideSections(note);
			expect(sections).toHaveLength(2);
			expect(sections[0]).not.toContain("over two lines");
			expect(sections[0]).toContain("body");
		});

		it("leaves `%%` inside a fenced code block alone", () => {
			const note = "# one\n\n```\n%% not a comment %%\n```\n\nbody\n";
			const sections = splitSlideSections(note);
			expect(sections).toHaveLength(1);
			expect(sections[0]).toContain("%% not a comment %%");
			expect(sections[0]).toContain("body");
		});

		it("drops an HTML comment before the first heading", () => {
			expect(splitSlideSections("<!-- draft -->\n# Slide one\n")).toEqual(["\n# Slide one\n"]);
		});

		it("keeps a rule inside a block comment out of the slide count", () => {
			const note = "# one\n\n%%hidden\n\n---\n\nstill hidden%%\n\n# two\n";
			expect(splitSlideSections(note)).toHaveLength(1);
		});
	});

	it("hashes the trimmed text, so re-indenting the end does not detach ink", () => {
		expect(sectionHash("# one")).toBe(sectionHash("  # one\n\n"));
		expect(sectionHash("# one")).not.toBe(sectionHash("# two"));
		expect(sectionHash("# one")).toMatch(/^[0-9a-f]{8}$/);
	});

	it("keeps every slide in place when nothing changed", () => {
		const hashes = sectionHashes(note);
		const stored = hashes.map((hash, index) => ({ index, hash }));
		expect(remapSlides(stored, hashes).size).toBe(0);
	});

	it("follows a slide inserted ABOVE it - the case an index alone gets wrong", () => {
		const before = sectionHashes(note);
		const stored = before.map((hash, index) => ({ index, hash }));
		const after = sectionHashes(`---\ntitle: deck\n---\n# zero\n\n---\n\n# one\n\nbody one\n\n---\n\n# two\n\n---\n\n# three\n`);
		const moved = remapSlides(stored, after);
		expect(moved.get(0)).toBe(1);
		expect(moved.get(1)).toBe(2);
		expect(moved.get(2)).toBe(3);
	});

	it("remaps ink onto index 1 when a bare `---` under the frontmatter inserts a blank slide 0", () => {
		const before = sectionHashes(note);
		const stored = [{ index: 0, hash: before[0]! }];
		const afterNote = note.replace("---\ntitle: deck\n---\n", "---\ntitle: deck\n---\n---\n");
		const after = sectionHashes(afterNote);
		expect(after).toHaveLength(4);
		const moved = remapSlides(stored, after);
		expect(moved.get(0)).toBe(1);
		const strokes = [{ page: pageOfSlide(0) } as InkStroke];
		expect(remapStrokes(strokes, moved)).toBe(1);
		expect(strokes[0]!.page).toBe(pageOfSlide(1));
	});

	it("leaves a slide alone when the edit was BELOW it", () => {
		const before = sectionHashes(note);
		const stored = before.map((hash, index) => ({ index, hash }));
		const after = sectionHashes(note.replace("# three", "# three edited"));
		const moved = remapSlides(stored, after);
		expect(moved.size).toBe(0);
	});

	it("refuses to guess when two sections are identical", () => {
		const dup = "# same\n\n---\n\n# same\n";
		const hashes = sectionHashes(dup);
		expect(hashes[0]).toBe(hashes[1]);
		const moved = remapSlides([{ index: 5, hash: hashes[0]! }], hashes);
		expect(moved.size).toBe(0);
	});

	it("counts the kept slides, and which of them land on a slide the deck shows", () => {
		const dup = sectionHashes("# same\n\n---\n\n# same\n");
		const stored = [
			{ index: 5, hash: dup[0]! },
			{ index: 1, hash: "deadbeef" },
		];
		const moved = remapSlides(stored, dup);
		expect(moved.size).toBe(0);
		expect(keptSlides(stored, dup, moved)).toEqual({ kept: 2, visible: 1 });
	});

	it("does not count a slide that is where it belongs, or one it could place", () => {
		const hashes = sectionHashes(note);
		const stored = hashes.map((hash, index) => ({ index, hash }));
		expect(keptSlides(stored, hashes, remapSlides(stored, hashes))).toEqual({
			kept: 0,
			visible: 0,
		});
		const after = sectionHashes(`---\ntitle: deck\n---\n# zero\n\n---\n\n# one\n\nbody one\n\n---\n\n# two\n\n---\n\n# three\n`);
		expect(keptSlides(stored, after, remapSlides(stored, after))).toEqual({
			kept: 0,
			visible: 0,
		});
	});

	it("never deletes ink for a slide that was removed", () => {
		const before = sectionHashes(note);
		const stored = before.map((hash, index) => ({ index, hash }));
		const after = sectionHashes(`# one\n\nbody one\n\n---\n\n# three\n`);
		const moved = remapSlides(stored, after);
		expect(moved.has(1)).toBe(false);
		expect(moved.has(2)).toBe(false);
	});

	it("moves the strokes with the slides, on 1-based page numbers", () => {
		const strokes = [
			{ page: pageOfSlide(0) } as InkStroke,
			{ page: pageOfSlide(2) } as InkStroke,
			{ page: undefined } as unknown as InkStroke,
		];
		const n = remapStrokes(strokes, new Map([[0, 1], [2, 3]]));
		expect(n).toBe(3);
		expect(strokes[0]!.page).toBe(pageOfSlide(1));
		expect(strokes[1]!.page).toBe(pageOfSlide(3));
		expect(strokes[2]!.page).toBe(pageOfSlide(1));
	});

	it("round-trips a slide index through the 1-based page field", () => {
		for (const i of [0, 1, 7]) expect(slideOfPage(pageOfSlide(i))).toBe(i);
		expect(slideOfPage(0)).toBe(0);
		expect(slideOfPage(undefined)).toBe(0);
	});
});

describe("the sidecar is not a note page (§3.1)", () => {
	it("uses an id of its own that a path can be built from", () => {
		const pageId = "11111111-2222-3333-4444-555555555555";
		expect(slidesSidecarId(pageId)).toBe(`${pageId}${SLIDES_SIDECAR_SUFFIX}`);
		expect(isSafePageId(slidesSidecarId(pageId))).toBe(true);
		expect(slidesSidecarId(pageId)).not.toBe(pageId);
	});

	it("never puts the suffixed id in a note's frontmatter", () => {
		const pageId = "11111111-2222-3333-4444-555555555555";
		const claimed = claimMarkdown("# a note\n", pageId);
		expect(claimed.content).toContain(`handwriting-page-id: ${pageId}`);
		expect(claimed.content).not.toContain(SLIDES_SIDECAR_SUFFIX);
		expect(claimed.pageId).toBe(pageId);
	});

	it("claims the bare page id and suffixes only for the sidecar", () => {
		const persist = slice("function persist(this: SlidesDeck): void {", "\n\t}\n", SLIDES_TS["/src/slides/SlidesPersistence.ts"]);
		expect(persist).toContain(".claimId(path, proposed)");
		expect(persist).not.toContain("claimId(path, slidesSidecarId");
		expect(persist).toContain("slidesSidecarId(result.pageId)");
		const src = surfaceAllSrc().replace(/\r\n/g, "\n");
		const applications = src.split("`${pageId}${SLIDES_SIDECAR_SUFFIX}`").length - 1;
		expect(applications).toBe(1);
	});

	it("declares the surface and coordinate space on every page it writes", () => {
		const snapshot = slice("function snapshot(this: SlidesDeck): PageData | null {", "\n\t}\n", SLIDES_TS["/src/slides/SlidesPersistence.ts"]);
		expect(snapshot).toContain('surface: "slides"');
		expect(snapshot).toContain('coordSpace: "slide-logical"');
		expect(snapshot).toContain("pageId: sidecarId");
	});
});

describe("the stroke session (a cancel is not a lift)", () => {
	const down = (t = 0, captured = true): StrokeSession =>
		strokeSessionReducer(IDLE_SESSION, { kind: "down", pointerId: 1, t, captured }).state;

	it("begins on the first contact and commits on the lift", () => {
		const step = strokeSessionReducer(IDLE_SESSION, {
			kind: "down",
			pointerId: 1,
			t: 0,
			captured: true,
		});
		expect(step.begin).toBe(true);
		expect(step.state.phase).toBe("drawing");
		const up = strokeSessionReducer(step.state, { kind: "up", pointerId: 1, t: 50 });
		expect(up.end).toBe("up");
		expect(up.state).toEqual(IDLE_SESSION);
	});

	it("holds the stroke open through a cancel and carries on with the next move", () => {
		const cancelled = strokeSessionReducer(down(), { kind: "cancel", pointerId: 1, t: 10 });
		expect(cancelled.end).toBeNull();
		expect(cancelled.state.holdSince).toBe(10);
		const move = strokeSessionReducer(cancelled.state, { kind: "move", pointerId: 1, t: 20 });
		expect(move.sample).toBe(true);
		expect(move.recapture).toBe(true);
		expect(move.state.holdSince).toBeNull();
	});

	it("commits with the reason once the hold window runs out", () => {
		const cancelled = strokeSessionReducer(down(), { kind: "cancel", pointerId: 1, t: 10 });
		expect(strokeSessionReducer(cancelled.state, { kind: "tick", t: 10 + STROKE_HOLD_MS - 1 }).end).toBeNull();
		expect(strokeSessionReducer(cancelled.state, { kind: "tick", t: 10 + STROKE_HOLD_MS }).end).toBe("cancel");
	});

	it("ignores events addressed to another pointer", () => {
		const state = down();
		expect(strokeSessionReducer(state, { kind: "up", pointerId: 2, t: 5 }).end).toBeNull();
		expect(strokeSessionReducer(state, { kind: "down", pointerId: 2, t: 5, captured: true }).begin).toBe(
			false
		);
	});

	it("never re-acquires a capture that was deliberately never taken (A3)", () => {
		const tap = down(0, false);
		expect(tap.captured).toBe(false);
		const move = strokeSessionReducer(tap, { kind: "move", pointerId: 1, t: 10 });
		expect(move.recapture).toBe(false);
		expect(move.state.captured).toBe(false);
	});

	it("still re-acquires after a real theft on an uncaptured contact", () => {
		const stolen = strokeSessionReducer(down(0, false), {
			kind: "lost-capture",
			pointerId: 1,
			t: 10,
		});
		expect(stolen.state.holdSince).toBe(10);
		const move = strokeSessionReducer(stolen.state, { kind: "move", pointerId: 1, t: 20 });
		expect(move.recapture).toBe(true);
		expect(move.state.captured).toBe(true);
	});
});

type AnyEvent = Record<string, unknown> & { type: string };

const deckLogs: string[] = [];

beforeEach(() => {
	setDiagnosticsEnabled(false);
	deckLogs.length = 0;
	vi.spyOn(console, "debug").mockImplementation((...args: unknown[]) => {
		deckLogs.push(args.map(String).join(" "));
	});
});

afterEach(() => {
	setDiagnosticsEnabled(false);
	vi.restoreAllMocks();
	setInkThemeOverride(null);
});

class FakeEl {
	createEl(tag: string): FakeEl {
		const child = this.ownerDocument.createElement(tag);
		this.appendChild(child);
		return child;
	}
	createDiv(): FakeEl {
		return this.createEl("div");
	}
	readonly style: Record<string, string> = { position: "", touchAction: "" };
	readonly children: FakeEl[] = [];
	className = "";
	id = "";
	textContent = "";
	rect: ScreenRect = { left: 0, top: 0, width: 0, height: 0 };
	clientWidth = 0;
	clientHeight = 0;
	rectCalls = 0;
	backingWrites = 0;
	readonly classes = new Set<string>();
	readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
	readonly captured: number[] = [];
	readonly captureCalls: number[] = [];
	readonly classList = {
		add: (c: string) => void this.classes.add(c),
		remove: (c: string) => void this.classes.delete(c),
		contains: (c: string) => this.classes.has(c),
	};
	isContentEditable = false;
	readonly attributes = new Map<string, string>();
	private _tabIndex = -1;

	get tabIndex(): number {
		return this._tabIndex;
	}

	set tabIndex(v: number) {
		this._tabIndex = v;
		this.attributes.set("tabindex", String(v));
	}

	constructor(
		readonly tagName: string,
		readonly ownerDocument: FakeDoc
	) {}

	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(name, value);
	}

	setCssStyles(styles: Record<string, string>): void {
		Object.assign(this.style, styles);
	}

	addEventListener(type: string, fn: (ev: unknown) => void): void {
		this.listeners.push({ type, fn });
	}

	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
		if (i >= 0) this.listeners.splice(i, 1);
	}

	getBoundingClientRect(): ScreenRect {
		this.rectCalls++;
		return this.rect;
	}

	appendChild(child: FakeEl): void {
		if (child.parentElement) child.remove();
		this.children.push(child);
		child.parentElement = this;
	}

	parentElement: FakeEl | null = null;

	remove(): void {
		const p = this.parentElement;
		if (p) {
			const i = p.children.indexOf(this);
			if (i >= 0) p.children.splice(i, 1);
		}
		this.parentElement = null;
	}

	contains(other: unknown): boolean {
		return other === this;
	}

	readonly focusCalls: unknown[] = [];

	focus(options?: unknown): void {
		this.focusCalls.push(options);
		if (this.attributes.has("tabindex")) this.ownerDocument.activeElement = this;
	}

	blur(): void {
		if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
	}

	setPointerCapture(id: number): void {
		this.captured.push(id);
		this.captureCalls.push(id);
	}

	releasePointerCapture(id: number): void {
		const i = this.captured.indexOf(id);
		if (i >= 0) this.captured.splice(i, 1);
	}

	dispatch(ev: AnyEvent): void {
		for (const l of this.listeners.slice()) if (l.type === ev.type) l.fn(ev);
	}
}

function fakeCtx(counts: ClearCounts, granted: () => boolean, el: FakeEl): CanvasRenderingContext2D {
	const style = { fillStyle: "", strokeStyle: "" };
	return new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "clearRect")
					return (x: number, y: number, w: number, h: number) => {
						counts.clears++;
						counts.rects.push({ el, x, y, w, h });
					};
				if (prop === "getContextAttributes") return () => ({ desynchronized: granted() });
				if (prop === "fill") return () => void counts.paints.push({ el, colour: style.fillStyle });
				if (prop === "stroke") return () => void counts.paints.push({ el, colour: style.strokeStyle });
				return () => undefined;
			},
			set: (_t, prop, value) => {
				if (prop === "fillStyle" || prop === "strokeStyle") style[prop] = String(value);
				return true;
			},
		}
	) as unknown as CanvasRenderingContext2D;
}

interface ClearCounts {
	clears: number;
	rects: Array<{ el: FakeEl; x: number; y: number; w: number; h: number }>;
	paints: Array<{ el: FakeEl; colour: string }>;
}

class FakeDoc {
	refusedContextClass: string | undefined;
	activeElement: unknown = null;
	readonly clearCounts: ClearCounts = { clears: 0, rects: [], paints: [] };
	grantedDesynchronized = false;
	defaultView!: FakeWin;
	head: { querySelector: (selectors: string) => unknown } | undefined;

	createElement(tag: string): FakeEl {
		const el = new FakeEl(tag, this);
		const counts = this.clearCounts;
		const doc = this;
		const canvas = el as unknown as {
			getContext: () => CanvasRenderingContext2D | null;
			width: number;
			height: number;
		};
		canvas.getContext = () => el.className === doc.refusedContextClass ? null : fakeCtx(counts, () => doc.grantedDesynchronized, el);
		let w = 0;
		let h = 0;
		Object.defineProperty(el, "width", {
			configurable: true,
			get: () => w,
			set: (v: number) => {
				w = v;
				el.backingWrites++;
			},
		});
		Object.defineProperty(el, "height", {
			configurable: true,
			get: () => h,
			set: (v: number) => {
				h = v;
				el.backingWrites++;
			},
		});
		canvas.width = 0;
		canvas.height = 0;
		el.backingWrites = 0;
		return el;
	}
}

class FakeWin {
	devicePixelRatio = 1;
	computedPosition = "static";
	navigator: { userAgent?: string; platform?: string; maxTouchPoints?: number } | undefined =
		undefined;
	computedBackground: unknown = undefined;
	readonly timers = new Map<number, { fn: () => void; delay: number }>();
	readonly frames = new Map<number, () => void>();
	private nextTimer = 1;
	private nextFrame = 1;

	setTimeout(fn: () => void, delay = 0): number {
		const id = this.nextTimer++;
		this.timers.set(id, { fn, delay });
		return id;
	}

	clearTimeout(id: number): void {
		this.timers.delete(id);
	}

	requestAnimationFrame(fn: () => void): number {
		const id = this.nextFrame++;
		this.frames.set(id, fn);
		return id;
	}

	cancelAnimationFrame(id: number): void {
		this.frames.delete(id);
	}

	getComputedStyle(): { position: string; backgroundColor: unknown } {
		return { position: this.computedPosition, backgroundColor: this.computedBackground };
	}

	readonly mediaQueries: Array<{ query: string; listeners: Array<() => void> }> = [];

	matchMedia(query: string): MediaQueryList {
		const entry = { query, listeners: [] as Array<() => void> };
		this.mediaQueries.push(entry);
		return {
			media: query,
			matches: true,
			addEventListener: (_type: string, fn: () => void) => void entry.listeners.push(fn),
			removeEventListener: (_type: string, fn: () => void) => {
				const i = entry.listeners.indexOf(fn);
				if (i >= 0) entry.listeners.splice(i, 1);
			},
		} as unknown as MediaQueryList;
	}

	resolutionListenerCount(): number {
		return this.mediaQueries.reduce((n, q) => n + q.listeners.length, 0);
	}

	changeResolution(dpr: number): void {
		this.devicePixelRatio = dpr;
		for (const q of [...this.mediaQueries]) for (const fn of [...q.listeners]) fn();
	}

	readonly listeners: Array<{ type: string; fn: () => void }> = [];

	addEventListener(type: string, fn: () => void): void {
		this.listeners.push({ type, fn });
	}

	removeEventListener(type: string, fn: () => void): void {
		const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
		if (i >= 0) this.listeners.splice(i, 1);
	}

	fire(type: string): void {
		for (const l of this.listeners.slice()) if (l.type === type) l.fn();
	}

	readonly MutationObserver = class {
		observe(): void {
		}
		disconnect(): void {
		}
	};

	runTimers(maxDelay = Number.POSITIVE_INFINITY): void {
		for (const [id, t] of [...this.timers].sort((a, b) => a[0] - b[0])) {
			if (t.delay > maxDelay) continue;
			this.timers.delete(id);
			t.fn();
		}
	}

	runFrames(): void {
		for (const [id, fn] of [...this.frames].sort((a, b) => a[0] - b[0])) {
			this.frames.delete(id);
			fn();
		}
	}
}

interface Rig {
	deck: SlidesDeck;
	reveal: FakeEl;
	slides: FakeEl;
	win: FakeWin;
	doc: FakeDoc;
	scheduled: Array<{ id: string; page: PageData }>;
	savedNow: Array<{ id: string; page: PageData }>;
	claims: string[];
	loads: string[];
	reads: string[];
	notices: string[];
	logs: string[];
	wholeReads(): number;
	down(over?: Partial<AnyEvent>): void;
	move(x: number, y: number, over?: Partial<AnyEvent>): void;
	moveCoalesced(points: Array<{ x: number; y: number }>, over?: Partial<AnyEvent>): void;
	end(type: string, over?: Partial<AnyEvent>): void;
	click(): { stopped: boolean };
}

interface RigOptions {
	sidecarPending?: () => boolean;
	sections?: number;
	source?: string | null;
	candidatePaths?: string[];
	sourceForPath?: (path: string) => string | null;
	pageIdForPath?: (path: string) => string | null;
	pageId?: string | null;
	load?: (sidecarId: string) => Promise<ParseResult | null>;
	nib?: () => SlideNib;
	devicePixelRatio?: number;
	grantedDesynchronized?: boolean;
	refusedContextClass?: string;
	claim?: (path: string, proposed: string) => Promise<{ pageId: string; futureVersion?: number }>;
	saveNow?: (sidecarId: string, page: PageData) => Promise<void>;
	sectionText?: (i: number) => string;
	revealPosition?: string;
	revealTabIndex?: number;
	eraseWhole?: boolean;
	deckBackground?: unknown;
	deckStylesheet?: "black" | "white";
	bodyDark?: boolean;
	navigator?: { userAgent?: string; platform?: string; maxTouchPoints?: number };
	mountTools?: SlidesInkHost["mountTools"];
	eraserRadiusPx?: () => number;
}

function makeRig(opts: RigOptions = {}): Rig {
	const doc = new FakeDoc();
	const win = new FakeWin();
	doc.defaultView = win;
	win.computedBackground = opts.deckBackground;
	win.navigator = opts.navigator;
	if (opts.devicePixelRatio !== undefined) win.devicePixelRatio = opts.devicePixelRatio;
	if (opts.grantedDesynchronized !== undefined) doc.grantedDesynchronized = opts.grantedDesynchronized;
	doc.refusedContextClass = opts.refusedContextClass;
	if (opts.deckStylesheet !== undefined) {
		const href = `app://obsidian.md/lib/reveal/${opts.deckStylesheet}.css`;
		doc.head = {
			querySelector: (sel: string) => {
				const m = /^link\[href\*="([^"]+)"\]$/.exec(sel);
				return m && href.includes(m[1]!) ? { href } : null;
			},
		};
	}
	if (opts.bodyDark !== undefined) {
		const dark = opts.bodyDark;
		(doc as unknown as { body: unknown }).body = {
			classList: { contains: (c: string) => dark && c === "theme-dark" },
		};
	}
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	if (opts.revealPosition !== undefined) reveal.style.position = opts.revealPosition;
	if (opts.revealTabIndex !== undefined) reveal.tabIndex = opts.revealTabIndex;
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000;
	reveal.clientHeight = 800;
	slides.rect = { left: 20, top: 25, width: 480, height: 350 };
	slides.clientWidth = 960;
	slides.clientHeight = 700;
	const n = opts.sections ?? 2;
	for (let i = 0; i < n; i++) {
		const s = new FakeEl("section", doc);
		s.textContent = opts.sectionText ? opts.sectionText(i) : `slide ${i}`;
		if (i === 0) s.classes.add("present");
		slides.children.push(s);
	}
	const scheduled: Array<{ id: string; page: PageData }> = [];
	const savedNow: Array<{ id: string; page: PageData }> = [];
	const claims: string[] = [];
	const loads: string[] = [];
	const reads: string[] = [];
	const notices: string[] = [];
	let wholeReads = 0;
	const source =
		opts.source === undefined
			? Array.from({ length: n }, (_, i) => `slide ${i}`).join("\n\n---\n\n")
			: opts.source;
	const host: SlidesInkHost = {
		activeFilePath: () => "Deck.md",
		...(opts.candidatePaths ? { candidatePaths: () => opts.candidatePaths! } : {}),
		readSource: async path => { reads.push(path); return opts.sourceForPath ? opts.sourceForPath(path) : source; },
		readPageId: path => opts.pageIdForPath ? opts.pageIdForPath(path) : (opts.pageId === undefined ? "note-1" : opts.pageId),
		claimId: async (path, proposed) => {
			claims.push(path);
			if (opts.claim) return opts.claim(path, proposed);
			return { pageId: proposed };
		},
		newPageId: () => "note-1",
		loadSidecar: async (sidecarId) => {
			loads.push(sidecarId);
			return opts.load ? opts.load(sidecarId) : null;
		},
		scheduleSidecar: (id, page) => void scheduled.push({ id, page }),
		...{ hasQueuedSidecar: () => opts.sidecarPending?.() ?? true },
		saveSidecarNow: async (id, page) => {
			savedNow.push({ id, page });
			await opts.saveNow?.(id, page);
		},
		nib: () => opts.nib?.() ?? { tool: "pen", color: "#123456", width: 2 },
		eraserRadiusPx: () => opts.eraserRadiusPx?.() ?? 12,
		eraseWholeStrokes: () => {
			wholeReads++;
			return opts.eraseWhole ?? true;
		},
		notify: (message) => void notices.push(message),
		buildId: TEST_BUILD_ID,
		...(opts.mountTools ? { mountTools: opts.mountTools } : {}),
	};
	const deck = new SlidesDeck(
		container as unknown as HTMLElement,
		reveal as unknown as HTMLElement,
		slides as unknown as HTMLElement,
		host
	);
	let t = 0;
	const ev = (type: string, over: Partial<AnyEvent> = {}): AnyEvent => ({
		type,
		pointerId: 1,
		pointerType: "pen",
		isPrimary: true,
		buttons: 1,
		button: 0,
		clientX: 200,
		clientY: 200,
		pressure: 0.5,
		timeStamp: (t += 20),
		preventDefault: () => undefined,
		stopPropagation: () => undefined,
		...over,
	});
	return {
		deck,
		reveal,
		slides,
		win,
		doc,
		scheduled,
		savedNow,
		claims,
		loads,
		reads,
		notices,
		logs: deckLogs,
		wholeReads: () => wholeReads,
		down: (over) => reveal.dispatch(ev("pointerdown", over)),
		move: (x, y, over) => reveal.dispatch(ev("pointermove", { clientX: x, clientY: y, ...over })),
		moveCoalesced: (points, over) => {
			const last = points[points.length - 1]!;
			const base = ev("pointermove", { clientX: last.x, clientY: last.y, ...over });
			const list = points.map((p, i) => ({
				...base,
				clientX: p.x,
				clientY: p.y,
				timeStamp: (base.timeStamp as number) - (points.length - 1 - i) * 4,
			}));
			base.getCoalescedEvents = () => list;
			reveal.dispatch(base);
		},
		end: (type, over) => reveal.dispatch(ev(type, over)),
		click: () => {
			const seen = { stopped: false };
			reveal.dispatch(ev("click", { stopPropagation: () => void (seen.stopped = true) }));
			return seen;
		},
	};
}

function storedPage(id: string, strokeId: string): ParseResult {
	return {
		data: {
			...emptyPage(id),
			surface: "slides",
			coordSpace: "slide-logical",
			slides: [
				{ index: 0, hash: sectionHash("slide 0") },
				{ index: 1, hash: sectionHash("slide 1") },
			],
			strokes: [
				{
					id: strokeId,
					tool: "pen",
					color: "#000",
					width: 2,
					page: 1,
					points: [{ x: 1, y: 1, pressure: 0.5, t: 0 }],
					bbox: { x: 1, y: 1, width: 0, height: 0 },
					createdAt: 0,
				},
			],
		},
		recovered: false,
	};
}

function drawStrokeOn(rig: Rig): void {
	rig.down();
	rig.move(260, 260);
	rig.move(300, 300);
	rig.end("pointerup");
}

describe("routine diagnostics", () => {
	it("preserves mount and stroke behavior while routine logging work stays off", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		const totalStrokes = vi.spyOn(
			rig.deck as unknown as { totalStrokes(): number },
			"totalStrokes"
		);
		drawStrokeOn(rig);

		expect(rig.scheduled).toHaveLength(1);
		expect(rig.scheduled[0]!.page.strokes).toHaveLength(1);
		expect(rig.logs.join("\n")).not.toContain("deck found:");
		expect(rig.logs.join("\n")).not.toContain("mount: four canvases");
		expect(rig.logs.join("\n")).not.toContain("deck took focus");
		expect(rig.logs.join("\n")).not.toContain("focus at stroke end:");
		expect(rig.logs.join("\n")).not.toContain("stroke end on slide 0:");
		expect(totalStrokes).not.toHaveBeenCalled();

		totalStrokes.mockRestore();
		rig.deck.dispose();
	});

	it("emits the paired mount, focus, stroke and save lines when recording is on", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		const totalStrokes = vi.spyOn(
			rig.deck as unknown as { totalStrokes(): number },
			"totalStrokes"
		);
		drawStrokeOn(rig);

		const lines = rig.logs.join("\n");
		expect(lines).toContain("deck found: container div, reveal div, slides div, 2 section(s)");
		expect(lines).toContain("mount: four canvases on div, starting on slide 0");
		expect(lines).toContain("deck took focus from none");
		expect(lines).toContain("focus at stroke end: active=div, insideDeck=true");
		expect(lines).toContain("stroke end on slide 0: reason=up, samples=3, +1");
		expect(lines).toContain("save scheduled: note-1.slides, 1 stroke(s)");
		expect(totalStrokes).toHaveBeenCalledTimes(1);

		totalStrokes.mockRestore();
		rig.deck.dispose();
	});

	it("retains load and save failures, notices and persistence outcomes while off", async () => {
		const readFailure = makeRig({
			load: async () => {
				throw new Error("read exploded");
			},
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(readFailure.logs.join("\n")).toContain(
			"sidecar load failed for note-1.slides: Error: read exploded"
		);
		expect(readFailure.notices).toEqual([
			"Handwriting: this presentation's ink file could not be read, so new ink is not being saved.",
		]);
		drawStrokeOn(readFailure);
		expect(readFailure.scheduled).toHaveLength(0);
		readFailure.deck.dispose();
		expect(readFailure.savedNow).toHaveLength(0);

		let writes = 0;
		const writeFailure = makeRig({
			pageId: null,
			saveNow: async () => {
				if (++writes === 1) throw new Error("write exploded");
			},
		});
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(writeFailure);
		for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
		expect(writeFailure.logs.join("\n")).toContain(
			"save failed: note-1.slides: Error: write exploded"
		);
		expect(writeFailure.notices).toEqual([
			"Handwriting: this presentation's ink could not be saved.",
		]);
		expect(writeFailure.savedNow).toHaveLength(1);
		expect(writeFailure.scheduled).toEqual([]);
		writeFailure.deck.dispose();
	});
});

describe("the load window (a stroke drawn before the sidecar lands)", () => {
	it("merges the early stroke into the stored ink instead of overwriting it", async () => {
		let release!: (r: ParseResult) => void;
		const pending = new Promise<ParseResult>((res) => {
			release = res;
		});
		const rig = makeRig({ load: () => pending });
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		release(storedPage("note-1.slides", "stored-1"));
		await new Promise((r) => setTimeout(r, 0));
		const writes = [...rig.scheduled, ...rig.savedNow];
		expect(writes.length).toBeGreaterThan(0);
		const page = writes[writes.length - 1]!.page;
		expect(page.pageId).toBe("note-1.slides");
		const ids = page.strokes.map((s) => s.id);
		expect(ids).toContain("stored-1");
		expect(ids).toHaveLength(2);
		rig.deck.dispose();
	});

	it("refuses the write outright when the load came back damaged", async () => {
		const rig = makeRig({
			load: async () => ({ ...storedPage("note-1.slides", "stored-1"), damaged: true }),
		});
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		rig.deck.dispose();
	});
});

describe("the deck-side gather (§3.5: the frontmatter is not slide text)", () => {
	function sectionWith(frontmatterClass: string): FakeEl {
		const doc = new FakeDoc();
		const section = new FakeEl("section", doc);
		const fm = new FakeEl("div", doc);
		fm.classes.add(frontmatterClass);
		fm.textContent = "handwriting-page-id: 07b2c6dd-5179-4628-a396-ae034c7c5711";
		const h1 = new FakeEl("h1", doc);
		h1.textContent = "Slide one";
		const p = new FakeEl("p", doc);
		p.textContent = "Draw here with the pen, then press the right arrow.";
		section.children.push(fm, h1, p);
		section.textContent = `${fm.textContent}${h1.textContent}${p.textContent}`;
		return section;
	}

	const body = "Slide oneDraw here with the pen, then press the right arrow.";

	it("leaves out a child carrying class `frontmatter`", () => {
		expect(deckSectionText(sectionWith("frontmatter"))).toBe(body);
	});

	it("leaves out a child carrying class `metadata-container`", () => {
		expect(deckSectionText(sectionWith("metadata-container"))).toBe(body);
	});

	it("finds a frontmatter block that is not a direct child", () => {
		const doc = new FakeDoc();
		const section = new FakeEl("section", doc);
		const wrapper = new FakeEl("div", doc);
		const fm = new FakeEl("div", doc);
		fm.classes.add("frontmatter");
		fm.textContent = "handwriting-page-id: 07b2c6dd";
		wrapper.children.push(fm);
		const p = new FakeEl("p", doc);
		p.textContent = "Slide one";
		wrapper.textContent = fm.textContent;
		section.children.push(wrapper, p);
		section.textContent = `${fm.textContent}${p.textContent}`;
		expect(deckSectionText(section)).toBe("Slide one");
	});

	it("hands back a plain section's text unchanged", () => {
		const doc = new FakeDoc();
		const section = new FakeEl("section", doc);
		const h1 = new FakeEl("h1", doc);
		h1.textContent = "Slide one";
		section.children.push(h1);
		section.textContent = "Slide one";
		expect(deckSectionText(section)).toBe("Slide one");
	});
});

describe("the note check (§3.5: is this the note on the screen?)", () => {
	it("accepts the note the deck was built from, markdown syntax and all", () => {
		expect(
			noteMatchesDeck(
				["# Quarterly review\n\nSee **[the plan](notes/plan.md)**", "## Numbers"],
				["Quarterly review\nSee the plan", "Numbers"]
			)
		).toBe(true);
	});

	it("accepts a rendered section with no whitespace between its blocks", () => {
		expect(
			noteMatchesDeck(
				["# Slide one\n\nDraw here with the pen."],
				["Slide oneDraw here with the pen."]
			)
		).toBe(true);
	});

	it("still refuses a genuinely different note once separators are gone", () => {
		expect(noteMatchesDeck(["# Slide one\n\nDraw here."], ["Shopping listMilk"])).toBe(false);
	});

	it("refuses a note with a different number of sections", () => {
		expect(noteMatchesDeck(["a", "b", "c"], ["a", "b"])).toBe(false);
		expect(noteMatchesDeck(["a"], ["a", "b"])).toBe(false);
	});

	it("refuses a note whose first slide is somebody else's", () => {
		expect(noteMatchesDeck(["# Shopping list"], ["Quarterly review"])).toBe(false);
	});

	it("lets a first slide with no words through on the count alone", () => {
		expect(noteMatchesDeck(["![[cover.png]]"], [""])).toBe(true);
		expect(noteMatchesDeck(["", "b"], ["anything", "b"])).toBe(true);
	});

	it("matches when both sides' first section is blank (the frontmatter-only slide)", () => {
		expect(noteMatchesDeck(["", "# Slide one"], ["", "Slide one"])).toBe(true);
	});

	it("compares only the first NOTE_CHECK_CHARS of the note, so a long slide still matches", () => {
		const long = "word ".repeat(200);
		expect(noteMatchesDeck([long + "tail"], [long + "different tail"])).toBe(true);
	});

	it("accepts the deck from Alan's log, whose first slide renders the frontmatter", () => {
		expect(
			noteMatchesDeck(
				["# Slide one\n\nDraw here with the pen, then press the right arrow."],
				[
					"handwriting-page-id: 07b2c6dd-5179-4628-a396-ae034c7c5711" +
						"Slide oneDraw here with the pen, then press the right arrow.",
				]
			)
		).toBe(true);
	});

	it("accepts a deck whose frontmatter is longer than NOTE_CHECK_CHARS", () => {
		const properties = "property-name: value ".repeat(40);
		expect(properties.replace(/[^a-z0-9]/g, "").length).toBeGreaterThan(NOTE_CHECK_CHARS);
		expect(noteMatchesDeck(["# Slide one\n\nDraw here."], [properties + "Slide oneDraw here."])).toBe(
			true
		);
	});

	it("still refuses a genuinely different note now the relation is `contains`", () => {
		expect(
			noteMatchesDeck(
				["# Slide one\n\nDraw here with the pen, then press the right arrow."],
				[
					"handwriting-page-id: 07b2c6dd-5179-4628-a396-ae034c7c5711" +
						"Shopping listMilk, eggs, and a bag of flour for the weekend.",
				]
			)
		).toBe(false);
		const agreed = "a".repeat(30);
		expect(agreed.length).toBeGreaterThanOrEqual(NOTE_CHECK_NEEDLE_CHARS);
		expect(noteMatchesDeck([agreed + "note tail abc"], [agreed + "deck tail xyz"])).toBe(false);
	});

	it("matches when exactly 3 in 4 of the letters are covered", () => {
		const agreed = "a".repeat(30);
		expect(noteMatchesDeck([agreed + "note tail ab"], [agreed + "deck tail xy"])).toBe(true);
	});

	it("treats two empty decks as a match", () => {
		expect(noteMatchesDeck([], [])).toBe(true);
	});

	it("accepts the deck from Alan's second log, whose note opens with a comment", () => {
		expect(
			noteMatchesDeck(
				splitSlideSections("%%rel%%# Slide one\n\nDraw here with the pen, then press the right arrow."),
				["Slide oneDraw here with the pen, then press the right arrow."]
			)
		).toBe(true);
	});
});

describe("a deck whose note is not the note on screen", () => {
	it("keeps the ink in memory, claims nothing, and says so once", async () => {
		const rig = makeRig({ sections: 2, source: "one\n\n---\n\ntwo\n\n---\n\nthree" });
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.logs.join("\n")).toContain(
			"note check failed: Deck.md, deck 2 sections vs note 3; ink kept in memory"
		);
		expect(rig.logs.join("\n")).toContain('note "one" vs deck "slide0"');
		drawStrokeOn(rig);
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.claims).toEqual([]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
	});

	it("tells the reader once that the ink is not being saved", async () => {
		const rig = makeRig({ sections: 2, source: "one\n\n---\n\ntwo\n\n---\n\nthree" });
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		drawStrokeOn(rig);
		rig.reveal.dispatch({ type: "slidechanged" });
		drawStrokeOn(rig);
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.notices).toHaveLength(1);
		expect(rig.notices[0]).toContain("not being saved");
		expect(rig.notices[0]).toContain("the note does not match the deck");
		rig.deck.dispose();
	});

	it("says nothing at all when the note does match", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.notices).toEqual([]);
		rig.deck.dispose();
	});
});

describe("the geometry cache (§3.2: nothing measured per sample)", () => {
	it("takes zero getBoundingClientRect across 100 pointermoves", () => {
		const rig = makeRig();
		rig.down();
		rig.slides.rectCalls = 0;
		rig.reveal.rectCalls = 0;
		for (let i = 0; i < 100; i++) rig.move(200 + i, 200 + (i % 7));
		expect(rig.slides.rectCalls).toBe(0);
		expect(rig.reveal.rectCalls).toBe(0);
		rig.end("pointerup");
		rig.deck.dispose();
	});

	it("takes zero getBoundingClientRect across 100 erase moves either", () => {
		const rig = makeRig();
		rig.down({ buttons: 32 });
		rig.slides.rectCalls = 0;
		rig.reveal.rectCalls = 0;
		for (let i = 0; i < 100; i++) rig.move(200 + i, 200 + (i % 7));
		expect(rig.slides.rectCalls).toBe(0);
		expect(rig.reveal.rectCalls).toBe(0);
		rig.end("pointerup");
		rig.deck.dispose();
	});

	it("re-measures when the deck moves under it, so the ink still lands right", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		rig.slides.rect = { left: 0, top: 0, width: 960, height: 700 };
		rig.reveal.dispatch({ type: "resize" });
		drawStrokeOn(rig);
		rig.deck.dispose();
		const strokes = rig.savedNow[rig.savedNow.length - 1]!.page.strokes;
		expect(strokes).toHaveLength(2);
		expect(strokes[0]!.points[0]!.x).not.toBeCloseTo(strokes[1]!.points[0]!.x);
	});

	it("reuses one point object without smearing every sample onto the last", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		rig.deck.dispose();
		const stroke = rig.savedNow[rig.savedNow.length - 1]!.page.strokes[0]!;
		const xs = new Set(stroke.points.map((p) => p.x));
		expect(xs.size).toBeGreaterThan(1);
	});
});

describe("teardown with the pen still down", () => {
	it("commits the stroke in progress instead of dropping it", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.deck.dispose();
		const page = rig.savedNow[rig.savedNow.length - 1]!.page;
		expect(page.strokes).toHaveLength(1);
		expect(page.strokes[0]!.page).toBe(1);
	});

	it("flushes an erase gesture that never lifted", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 21, clientY: 26 });
		rig.move(30, 26, { buttons: 32 });
		rig.deck.dispose();
		const page = rig.savedNow[rig.savedNow.length - 1]!.page;
		expect(page.strokes).toEqual([]);
	});

	it("is still idempotent: a second dispose writes nothing more", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		rig.deck.dispose();
		const writes = rig.savedNow.length;
		rig.deck.dispose();
		expect(rig.savedNow).toHaveLength(writes);
	});
});

function storedRow(id: string, n: number): ParseResult {
	return {
		data: {
			...emptyPage(id),
			surface: "slides",
			coordSpace: "slide-logical",
			slides: [
				{ index: 0, hash: sectionHash("slide 0") },
				{ index: 1, hash: sectionHash("slide 1") },
			],
			strokes: Array.from({ length: n }, (_, i) => ({
				id: `s${i}`,
				tool: "pen" as const,
				color: "#000",
				width: 2,
				page: 1,
				points: [{ x: 100 + i * 100, y: 100, pressure: 0.5, t: 0 }],
				bbox: { x: 100 + i * 100, y: 100, width: 0, height: 0 },
				createdAt: 0,
			})),
		},
		recovered: false,
	};
}

describe("the erase frame (§3.2: once per rAF, not once per move)", () => {
	const sx = (logicalX: number): number => logicalX * 0.5 + 20;
	const sy = 100 * 0.5 + 25;

	it("repaints once for a whole burst of erase moves, on the frame", async () => {
		const rig = makeRig({ load: async () => storedRow("note-1.slides", 12) });
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.down({ buttons: 32, clientX: sx(100), clientY: sy });
		const before = rig.doc.clearCounts.clears;
		for (let i = 1; i < 11; i++) {
			rig.move(sx(100 + i * 100), sy, { buttons: 32 });
		}
		expect(rig.doc.clearCounts.clears).toBe(before);
		rig.win.runFrames();
		expect(rig.doc.clearCounts.clears).toBe(before + 2);
		expect(rig.win.frames.size).toBe(0);
		rig.deck.dispose();
	});

	it("persists at the lift, never on an erase move", async () => {
		const rig = makeRig({ load: async () => storedRow("note-1.slides", 12) });
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		const writesBefore = rig.scheduled.length + rig.savedNow.length;
		rig.down({ buttons: 32, clientX: sx(100), clientY: sy });
		for (let i = 1; i < 6; i++) rig.move(sx(100 + i * 100), sy, { buttons: 32 });
		expect(rig.scheduled.length + rig.savedNow.length).toBe(writesBefore);
		rig.end("pointerup", { buttons: 0 });
		expect(rig.scheduled.length + rig.savedNow.length).toBe(writesBefore + 1);
		const page = rig.scheduled[rig.scheduled.length - 1]!.page;
		expect(page.strokes).toHaveLength(6);
		rig.deck.dispose();
	});

	it("paints the last hit at the lift rather than leaving it to a frame", async () => {
		const rig = makeRig({ load: async () => storedRow("note-1.slides", 12) });
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.down({ buttons: 32, clientX: sx(100), clientY: sy });
		const before = rig.doc.clearCounts.clears;
		rig.end("pointerup", { buttons: 0 });
		expect(rig.doc.clearCounts.clears).toBeGreaterThan(before);
		expect(rig.win.frames.size).toBe(0);
		rig.deck.dispose();
	});
});

describe("the navigation guard's tail (a commit is not a lift)", () => {
	it("keeps the guard up after a leave commits the stroke, until the real lift", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.end("pointercancel");
		rig.win.runTimers();
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(true);
		rig.end("pointerup", { buttons: 0 });
		expect(rig.click().stopped).toBe(true);
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});

	it("drops the guard on its own if the lift never comes", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.end("pointercancel");
		rig.win.runTimers();
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(true);
		rig.win.runTimers(PEN_GUARD_TAIL_MS);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});

	it("still lets a tap's click through, guard tail and all", () => {
		const rig = makeRig();
		rig.down();
		rig.end("pointerup", { buttons: 0 });
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});
});

describe("the silent lift (S5 extended: a lift is not always an event)", () => {
	function lastPage(rig: Rig): PageData {
		const all = [...rig.scheduled, ...rig.savedNow];
		expect(all.length, "nothing was written").toBeGreaterThan(0);
		return all[all.length - 1]!.page;
	}

	it("agrees with PointerRouter's predicate on every contact-bit combination", () => {
		const router = (pressure: number, buttons: number): boolean =>
			routerSilentLift({ pressure, buttons });

		const named: ReadonlyArray<readonly [number, number, string]> = [
			[0, 0, "the hover signature: pressure and BOTH contact bits at zero"],
			[0, 1, "a mid-stroke pressure dip still carries the tip bit (1)"],
			[0, 32, "the eraser end on the glass (32)"],
			[0.4, 0, "a buttons glitch still carries pressure"],
			[0, 2, "the side button is HELD THROUGH a lift, so bit 2 is ignored"],
		];
		for (const [pressure, buttons, why] of named) {
			expect(silentLift(pressure, buttons), why).toBe(router(pressure, buttons));
		}

		for (const pressure of [0, 0.0001, 0.4, 1]) {
			for (let buttons = 0; buttons < 64; buttons++) {
				expect(
					silentLift(pressure, buttons),
					`pressure ${pressure}, buttons ${buttons}`
				).toBe(router(pressure, buttons));
			}
		}
	});

	it("ends the stroke on a hover sample, with the samples drawn so far", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.move(400, 400, { buttons: 0, pressure: 0 });
		const page = lastPage(rig);
		expect(page.strokes).toHaveLength(1);
		expect(page.strokes[0]!.points, "lift point stored: on a whole-pixel grid each point is the mean of its sample and the one before, and the lift stores the last sample as itself").toHaveLength(4);
		expect(page.strokes[0]!.points.some((p) => p.x === 760 && p.y === 750)).toBe(false);
		expect(
			rig.logs.some((l) => l.includes("stroke end on slide 0: reason=silent-lift"))
		).toBe(true);
		rig.deck.dispose();
	});

	it("ends the stroke after SILENT_LIFT_QUIET_MS of complete silence", async () => {
		setDiagnosticsEnabled(true);
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(1000);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		expect(rig.scheduled.length + rig.savedNow.length).toBe(0);
		clock.mockReturnValue(1000 + SILENT_LIFT_QUIET_MS + 1);
		rig.win.runTimers(SILENT_LIFT_QUIET_MS);
		const page = lastPage(rig);
		expect(page.strokes).toHaveLength(1);
		expect(page.strokes[0]!.points, "lift point stored: on a whole-pixel grid each point is the mean of its sample and the one before, and the lift stores the last sample as itself").toHaveLength(4);
		expect(
			rig.logs.some((l) => l.includes("stroke end on slide 0: reason=silent-lift"))
		).toBe(true);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("does not end a stroke whose contact was heard from inside the window", async () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(1000);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		clock.mockReturnValue(1000 + SILENT_LIFT_QUIET_MS - 1);
		rig.win.runTimers(SILENT_LIFT_QUIET_MS);
		expect(rig.scheduled.length + rig.savedNow.length).toBe(0);
		rig.move(340, 340);
		rig.end("pointerup", { buttons: 0, pressure: 0 });
		const page = lastPage(rig);
		expect(page.strokes).toHaveLength(1);
		expect(page.strokes[0]!.points, "lift point stored: on a whole-pixel grid each point is the mean of its sample and the one before, and the lift stores the last sample as itself").toHaveLength(5);
		expect(rig.logs.some((l) => l.includes("reason=silent-lift"))).toBe(false);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("leaves a stroke that got its pointerup alone (no second commit)", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.end("pointerup", { buttons: 0, pressure: 0 });
		const writes = rig.scheduled.length + rig.savedNow.length;
		expect(writes).toBe(1);
		rig.move(400, 400, { buttons: 0, pressure: 0 });
		rig.win.runTimers();
		expect(rig.scheduled.length + rig.savedNow.length).toBe(writes);
		expect(lastPage(rig).strokes).toHaveLength(1);
		rig.deck.dispose();
	});

	it("frees the surface: the next contact is a new stroke and a tap still navigates", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.move(400, 400, { buttons: 0, pressure: 0 });
		expect(rig.click().stopped).toBe(true);
		rig.win.runTimers(PEN_GUARD_TAIL_MS);
		expect(rig.click().stopped).toBe(false);
		rig.down();
		rig.move(500, 500);
		rig.move(540, 540);
		rig.end("pointerup", { buttons: 0, pressure: 0 });
		expect(lastPage(rig).strokes).toHaveLength(2);
		rig.down();
		rig.end("pointerup", { buttons: 0, pressure: 0 });
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});

	it("ends an erase gesture the same way", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 21, clientY: 26 });
		rig.move(30, 26, { buttons: 32 });
		rig.move(40, 26, { buttons: 0, pressure: 0 });
		expect(lastPage(rig).strokes).toEqual([]);
		expect(
			rig.logs.some((l) => l.includes("erase end on slide 0: reason=silent-lift"))
		).toBe(true);
		rig.deck.dispose();
	});
});

describe("a slide change under a live stroke (the note surface's abandon rule)", () => {
	function lastPage(rig: Rig): PageData {
		const all = [...rig.scheduled, ...rig.savedNow];
		expect(all.length, "nothing was written").toBeGreaterThan(0);
		return all[all.length - 1]!.page;
	}

	function layersOf(rig: Rig): {
		wet: { clear(w: number, h: number): void };
		tail: { clearAll(w: number, h: number): void };
		index: number;
	} {
		const l = (
			rig.deck as unknown as {
				layers: {
					wet: { clear(w: number, h: number): void };
					tail: { clearAll(w: number, h: number): void };
					index: number;
				} | null;
			}
		).layers;
		expect(l, "the deck never mounted").not.toBeNull();
		return l!;
	}

	function advance(rig: Rig, to: number): void {
		for (const s of rig.slides.children) s.classes.delete("present");
		rig.slides.children[to]!.classes.add("present");
		rig.reveal.dispatch({ type: "slidechanged" });
	}

	it("commits to the OLD slide, clears the live layers, and repaints the new one", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		const l = layersOf(rig);
		const wetClear = vi.spyOn(l.wet, "clear");
		const tailClear = vi.spyOn(l.tail, "clearAll");
		advance(rig, 1);
		const page = lastPage(rig);
		expect(page.strokes).toHaveLength(1);
		expect(page.strokes[0]!.page).toBe(1);
		expect(page.strokes[0]!.points, "lift point stored: on a whole-pixel grid each point is the mean of its sample and the one before, and the lift stores the last sample as itself").toHaveLength(4);
		expect(wetClear).toHaveBeenCalled();
		expect(tailClear).toHaveBeenCalled();
		expect(l.index).toBe(1);
		expect(
			rig.logs.some((line) => line.includes("stroke end on slide 0: reason=slide-change"))
		).toBe(true);
		rig.deck.dispose();
	});

	it("adds nothing more from the contact that is still down, and starts nothing on the lift", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		advance(rig, 1);
		const writes = rig.scheduled.length + rig.savedNow.length;
		rig.move(340, 340);
		rig.move(380, 380);
		expect(rig.scheduled.length + rig.savedNow.length).toBe(writes);
		expect(lastPage(rig).strokes).toHaveLength(1);
		expect(rig.click().stopped).toBe(true);
		rig.end("pointerup", { buttons: 0, pressure: 0 });
		expect(rig.click().stopped).toBe(true);
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(false);
		expect(lastPage(rig).strokes).toHaveLength(1);
		expect(lastPage(rig).strokes[0]!.page).toBe(1);
		rig.deck.dispose();
	});

	it("lets the next contact draw on the new slide, under the new index", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		advance(rig, 1);
		rig.end("pointerup", { buttons: 0, pressure: 0 });
		rig.win.runTimers(0);
		drawStrokeOn(rig);
		const pages = lastPage(rig).strokes.map((s) => s.page);
		expect(pages).toEqual([1, 2]);
		rig.deck.dispose();
	});

	it("ends a live ERASE gesture the same way", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 21, clientY: 26 });
		rig.move(30, 26, { buttons: 32 });
		advance(rig, 1);
		expect(lastPage(rig).strokes).toEqual([]);
		expect(
			rig.logs.some((line) => line.includes("erase end on slide 0: reason=slide-change"))
		).toBe(true);
		rig.move(40, 26, { buttons: 32 });
		expect(
			rig.logs.some((line) => line.includes("erase end on slide 1"))
		).toBe(false);
		rig.deck.dispose();
	});

	it("changes slide exactly as before when no stroke is live", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		const writes = rig.scheduled.length + rig.savedNow.length;
		advance(rig, 1);
		expect(rig.scheduled.length + rig.savedNow.length).toBe(writes);
		expect(rig.logs.some((line) => line.includes("reason=slide-change"))).toBe(false);
		expect(rig.logs.some((line) => line.includes("slide 1 now present"))).toBe(true);
		expect(layersOf(rig).index).toBe(1);
		rig.deck.dispose();
	});

	it("parks behind a claim in flight rather than writing past it", async () => {
		let release!: (r: { pageId: string }) => void;
		const claim = new Promise<{ pageId: string }>((res) => {
			release = res;
		});
		const rig = makeRig({ pageId: null, claim: () => claim });
		await new Promise((r) => setTimeout(r, 0));
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		advance(rig, 1);
		expect(rig.claims).toEqual(["Deck.md"]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		release({ pageId: "note-1" });
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.id).toBe("note-1.slides");
		expect(rig.savedNow[0]!.page.strokes).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes[0]!.page).toBe(1);
		rig.deck.dispose();
	});
});

describe("the palm guard on the capture path (a palm cannot swipe mid-stroke)", () => {
	function fire(rig: Rig, type: string, over: Partial<AnyEvent> = {}): boolean {
		const seen = { stopped: false };
		rig.reveal.dispatch({
			type,
			pointerId: 9,
			pointerType: "touch",
			isPrimary: false,
			buttons: 1,
			button: 0,
			clientX: 400,
			clientY: 400,
			pressure: 0.5,
			timeStamp: 1000,
			preventDefault: () => undefined,
			...over,
			stopPropagation: () => void (seen.stopped = true),
		});
		return seen.stopped;
	}

	it("swallows a touch pointermove while the pen is down", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		expect(fire(rig, "pointermove")).toBe(true);
		rig.deck.dispose();
	});

	it("swallows a touch pointerdown while the pen is down", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		expect(fire(rig, "pointerdown")).toBe(true);
		rig.deck.dispose();
	});

	it("lets a touch pointermove through with no pen down: a finger still swipes", () => {
		const rig = makeRig();
		expect(fire(rig, "pointermove")).toBe(false);
		expect(fire(rig, "pointerdown")).toBe(false);
		rig.deck.dispose();
	});

	it("swallows a touch pointermove for a contact that is still only a TAP", () => {
		const rig = makeRig();
		rig.down();
		expect(fire(rig, "pointermove")).toBe(true);
		rig.end("pointerup", { buttons: 0 });
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});

	it("lets a MOUSE pointermove through while the pen is down", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		expect(fire(rig, "pointermove", { pointerType: "mouse" })).toBe(false);
		rig.deck.dispose();
	});

	it("never swallows a pen pointerdown, stroke live or not (S4)", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		expect(fire(rig, "pointerdown", { pointerType: "pen", isPrimary: true })).toBe(false);
		rig.deck.dispose();
	});

	it("holds touch off for the release tail after a lift, then lets it flow again", () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(1000);
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		expect(fire(rig, "pointermove")).toBe(true);
		rig.end("pointerup", { buttons: 0 });
		rig.win.runTimers(0);
		expect(rig.click().stopped).toBe(false);
		clock.mockReturnValue(1000 + PEN_RELEASE_TAIL_MS - 1);
		expect(fire(rig, "pointermove")).toBe(true);
		expect(fire(rig, "touchmove", { pointerType: undefined })).toBe(true);
		clock.mockReturnValue(1000 + PEN_RELEASE_TAIL_MS + 1);
		expect(fire(rig, "pointermove")).toBe(false);
		expect(fire(rig, "touchmove", { pointerType: undefined })).toBe(false);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("swallows the touch* three while the pen is down, pointerType or not", () => {
		const rig = makeRig();
		rig.down();
		for (const type of ["touchstart", "touchmove", "touchend"]) {
			expect(fire(rig, type, { pointerType: undefined })).toBe(true);
		}
		rig.deck.dispose();
	});

	function hover(rig: Rig): void {
		fire(rig, "pointermove", { pointerType: "pen", isPrimary: true, buttons: 0, pointerId: 3 });
	}

	it("swallows a touch pointerdown while the pen merely HOVERS", () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(5000);
		const rig = makeRig();
		expect(fire(rig, "pointerdown")).toBe(false);
		hover(rig);
		expect(fire(rig, "pointerdown")).toBe(true);
		expect(fire(rig, "pointermove")).toBe(true);
		expect(fire(rig, "touchstart", { pointerType: undefined })).toBe(true);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("never swallows a pen pointerdown while the pen hovers (S4)", () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(5000);
		const rig = makeRig();
		hover(rig);
		expect(fire(rig, "pointerdown", { pointerType: "pen", isPrimary: true })).toBe(false);
		expect(fire(rig, "pointerdown", { pointerType: "mouse" })).toBe(false);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("expires the hover key after PEN_NEAR_TAIL_MS: a finger alone still swipes", () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(5000);
		const rig = makeRig();
		hover(rig);
		clock.mockReturnValue(5000 + PEN_NEAR_TAIL_MS - 1);
		expect(fire(rig, "pointerdown")).toBe(true);
		clock.mockReturnValue(5000 + PEN_NEAR_TAIL_MS + 1);
		expect(fire(rig, "pointerdown")).toBe(false);
		expect(fire(rig, "pointermove")).toBe(false);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("does not take a pen pointermove WITH buttons down as a hover sample", () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(5000);
		const rig = makeRig();
		fire(rig, "pointermove", { pointerType: "pen", isPrimary: true, buttons: 1, pointerId: 3 });
		clock.mockReturnValue(5000 + PEN_NEAR_TAIL_MS + 1);
		expect(fire(rig, "pointerdown")).toBe(false);
		clock.mockRestore();
		rig.deck.dispose();
	});
});

describe("the palm shield on the deck (a hand on the glass with no pen in the room)", () => {
	const WINDOWS = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32" };
	const IPAD = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", platform: "MacIntel", maxTouchPoints: 5 };

	function fireShape(
		rig: Rig,
		type: string,
		over: Partial<AnyEvent> & { width?: number; height?: number } = {}
	): boolean {
		const seen = { stopped: false };
		rig.reveal.dispatch({
			type,
			pointerId: 9,
			pointerType: "touch",
			isPrimary: false,
			buttons: 1,
			button: 0,
			clientX: 400,
			clientY: 400,
			pressure: 0.5,
			timeStamp: 1000,
			preventDefault: () => undefined,
			...over,
			stopPropagation: () => void (seen.stopped = true),
		} as AnyEvent);
		return seen.stopped;
	}

	it("swallows a palm-SHAPED touch pointerdown with no pen anywhere near", () => {
		const rig = makeRig({ navigator: WINDOWS });
		expect(fireShape(rig, "pointerdown", { width: PALM_CONTACT_SWALLOW_PX + 8, height: 20 })).toBe(
			true
		);
		expect(fireShape(rig, "pointermove", { width: 20, height: PALM_CONTACT_SWALLOW_PX })).toBe(true);
		rig.deck.dispose();
	});

	it("lets a FINGER-shaped touch through: Reveal's swipe is touch's own", () => {
		const rig = makeRig({ navigator: WINDOWS });
		expect(fireShape(rig, "pointerdown", { width: 8, height: 8 })).toBe(false);
		expect(fireShape(rig, "pointerdown", { width: 1, height: 1 })).toBe(false);
		expect(fireShape(rig, "pointerdown")).toBe(false);
		rig.deck.dispose();
	});

	it("never swallows a palm-sized PEN or MOUSE contact by shape (S4)", () => {
		const rig = makeRig({ navigator: WINDOWS });
		const big = { width: PALM_CONTACT_SWALLOW_PX + 8, height: PALM_CONTACT_SWALLOW_PX + 8 };
		expect(fireShape(rig, "pointerdown", { ...big, pointerType: "pen", isPrimary: true })).toBe(
			false
		);
		expect(fireShape(rig, "pointerdown", { ...big, pointerType: "mouse" })).toBe(false);
		rig.deck.dispose();
	});

	it("stays off where the radii are not calibrated (iPad) and where there is no navigator", () => {
		resetPenToolsForTest();
		const big = { width: PALM_CONTACT_SWALLOW_PX + 8, height: PALM_CONTACT_SWALLOW_PX + 8 };
		const ipad = makeRig({ navigator: IPAD });
		expect(fireShape(ipad, "pointerdown", big)).toBe(false);
		expect(ipad.reveal.listeners.filter((l) => l.type === "touchstart")).toHaveLength(1);
		ipad.deck.dispose();
		const blind = makeRig();
		expect(fireShape(blind, "pointerdown", big)).toBe(false);
		blind.deck.dispose();
	});

	it("attaches PalmShield itself to `.reveal` for the touch* half", () => {
		resetPenToolsForTest();
		const rig = makeRig({ navigator: WINDOWS });
		expect(rig.reveal.listeners.filter((l) => l.type === "touchstart")).toHaveLength(2);
		let prevented = false;
		rig.reveal.dispatch({
			type: "touchstart",
			cancelable: true,
			changedTouches: [{ identifier: 1, radiusX: 30, radiusY: 30 }],
			preventDefault: () => void (prevented = true),
			stopPropagation: () => undefined,
			stopImmediatePropagation: () => undefined,
		} as unknown as AnyEvent);
		expect(prevented).toBe(true);
		rig.deck.dispose();
		expect(rig.reveal.listeners.filter((l) => l.type === "touchstart")).toHaveLength(0);
	});

	it("a touchstart the browser will not let be cancelled is not prevented, and is still stopped", () => {
		resetPenToolsForTest();
		const rig = makeRig({ navigator: WINDOWS });
		let prevented = false;
		let stopped = false;
		rig.reveal.dispatch({
			type: "touchstart",
			cancelable: false,
			changedTouches: [{ identifier: 1, radiusX: 30, radiusY: 30 }],
			preventDefault: () => void (prevented = true),
			stopPropagation: () => undefined,
			stopImmediatePropagation: () => void (stopped = true),
		} as unknown as AnyEvent);
		expect(prevented, "not prevented").toBe(false);
		expect(stopped, "still stopped").toBe(true);
		rig.deck.dispose();
	});
});

describe("native menus over a live deck (contextmenu)", () => {
	function fireMenu(rig: Rig, over: Partial<AnyEvent> = {}): { prevented: boolean; stopped: boolean } {
		const seen = { prevented: false, stopped: false };
		rig.reveal.dispatch({
			type: "contextmenu",
			pointerId: 9,
			pointerType: "mouse",
			isPrimary: true,
			buttons: 2,
			button: 2,
			clientX: 400,
			clientY: 400,
			pressure: 0,
			timeStamp: 1000,
			...over,
			preventDefault: () => void (seen.prevented = true),
			stopPropagation: () => void (seen.stopped = true),
		} as AnyEvent);
		return seen;
	}

	function hover(rig: Rig): void {
		rig.reveal.dispatch({
			type: "pointermove",
			pointerId: 3,
			pointerType: "pen",
			isPrimary: true,
			buttons: 0,
			button: -1,
			clientX: 400,
			clientY: 400,
			pressure: 0,
			timeStamp: 1000,
			preventDefault: () => undefined,
			stopPropagation: () => undefined,
		} as AnyEvent);
	}

	it("suppresses a contextmenu raised during a live pen stroke", () => {
		const rig = makeRig();
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		const seen = fireMenu(rig);
		expect(seen.prevented).toBe(true);
		expect(seen.stopped).toBe(true);
		rig.deck.dispose();
	});

	it("suppresses the barrel-button menu Windows fires AFTER the pointerup", () => {
		const rig = makeRig();
		rig.down({ buttons: 3 });
		rig.move(260, 260);
		rig.move(300, 300);
		rig.end("pointerup", { buttons: 0 });
		rig.win.runTimers(0);
		expect(fireMenu(rig, { pointerType: "pen" }).prevented).toBe(true);
		rig.deck.dispose();
	});

	it("suppresses a menu raised while the pen merely hovers, and stops when it leaves", () => {
		const clock = vi.spyOn(performance, "now");
		clock.mockReturnValue(7000);
		const rig = makeRig();
		hover(rig);
		expect(fireMenu(rig, { pointerType: "touch" }).prevented).toBe(true);
		clock.mockReturnValue(7000 + PEN_NEAR_TAIL_MS + 1);
		expect(fireMenu(rig, { pointerType: "touch" }).prevented).toBe(false);
		clock.mockRestore();
		rig.deck.dispose();
	});

	it("lets a MOUSE right-click through when no pen has been near", () => {
		const rig = makeRig();
		const seen = fireMenu(rig);
		expect(seen.prevented).toBe(false);
		expect(seen.stopped).toBe(false);
		rig.deck.dispose();
	});

	it("lets a plain touch long-press keep its menu with no pen in the session", () => {
		const rig = makeRig();
		expect(fireMenu(rig, { pointerType: "touch" }).prevented).toBe(false);
		rig.deck.dispose();
	});

	it("unbinds the listener on dispose", () => {
		const rig = makeRig();
		expect(rig.reveal.listeners.filter((l) => l.type === "contextmenu")).toHaveLength(1);
		rig.deck.dispose();
		expect(rig.reveal.listeners.filter((l) => l.type === "contextmenu")).toHaveLength(0);
	});
});

describe("A3: capture is taken at promotion, not at contact", () => {
	it.each(["pen", "mouse", "touch"])("a held %s Exit press stays a control gesture", async (pointerType) => {
		setMouseInk(true);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		const exit = new FakeEl("button", rig.doc);
		exit.classes.add("slides-close-btn");
		rig.reveal.appendChild(exit);
		const icon = new FakeEl("svg", rig.doc);
		exit.appendChild(icon);
		let prevented = false;
		rig.down({ target: icon, pointerType, preventDefault: () => { prevented = true; } });
		rig.move(210, 210, { target: icon, pointerType });
		rig.end("pointerup", { target: icon, pointerType, buttons: 0, timeStamp: 10_000 });
		expect(prevented).toBe(false);
		expect(rig.reveal.captureCalls).toEqual([]);
		expect(rig.scheduled).toEqual([]);
		rig.deck.dispose();
	});
	it("never captures a contact that lifts under both the slop and the clock", () => {
		const rig = makeRig();
		rig.down();
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.move(202, 201);
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.end("pointerup", { buttons: 0 });
		rig.win.runTimers(0);
		expect(rig.reveal.captureCalls).toEqual([]);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});

	it("captures exactly once, on the move that crosses the slop", () => {
		const rig = makeRig();
		rig.down();
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.move(203, 202);
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.move(260, 260);
		expect(rig.reveal.captureCalls).toEqual([1]);
		rig.move(300, 300);
		rig.move(340, 340);
		expect(rig.reveal.captureCalls).toEqual([1]);
		rig.end("pointerup", { buttons: 0 });
		expect(rig.reveal.captured).toEqual([]);
		rig.deck.dispose();
	});

	it("captures a motionless contact held past TAP_MS - the deliberate dot", () => {
		const rig = makeRig();
		rig.down();
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.end("pointerup", { buttons: 0, timeStamp: 10_000 });
		expect(rig.reveal.captureCalls).toEqual([1]);
		expect(rig.click().stopped).toBe(true);
		rig.deck.dispose();
	});

	it("(a) an eraser tap - down and up within TAP_MS, no move - touches nothing and its click passes through", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 21, clientY: 26 });
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.end("pointerup", { buttons: 0, clientX: 21, clientY: 26 });
		expect(rig.reveal.captureCalls).toEqual([]);
		expect(rig.click().stopped).toBe(false);
		expect(
			rig.logs.some((l) =>
				l.includes("erase end on slide 0: reason=tap, samples=1, nothing touched (click passed through)")
			)
		).toBe(true);
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
	});

	it("(b) an eraser drag past the slop is promoted, captured, and erases what its path crosses", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 5, clientY: 5 });
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.move(21, 26, { buttons: 32 });
		expect(rig.reveal.captureCalls).toEqual([1]);
		rig.end("pointerup", { buttons: 0 });
		expect(rig.click().stopped).toBe(true);
		rig.deck.dispose();
		expect(rig.savedNow[rig.savedNow.length - 1]!.page.strokes).toEqual([]);
	});

	it("(c) an eraser held past TAP_MS without moving is promoted at the clock and erases what is under it", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 21, clientY: 26 });
		expect(rig.reveal.captureCalls).toEqual([]);
		rig.end("pointerup", { buttons: 0, clientX: 21, clientY: 26, timeStamp: 999_999 });
		expect(rig.reveal.captureCalls).toEqual([1]);
		rig.deck.dispose();
		expect(rig.savedNow[rig.savedNow.length - 1]!.page.strokes).toEqual([]);
	});

	it("(d, unchanged) a pen-tip tap still passes its click through - the eraser fix does not touch this path", () => {
		const rig = makeRig();
		rig.down();
		rig.end("pointerup", { buttons: 0 });
		expect(rig.reveal.captureCalls).toEqual([]);
		expect(rig.click().stopped).toBe(false);
		rig.deck.dispose();
	});

	it("keeps S4 intact: pointerdown is preventDefaulted and never stopped", () => {
		const rig = makeRig();
		const seen = { prevented: false, stopped: false };
		rig.reveal.dispatch({
			type: "pointerdown",
			pointerId: 1,
			pointerType: "pen",
			isPrimary: true,
			buttons: 1,
			button: 0,
			clientX: 200,
			clientY: 200,
			pressure: 0.5,
			timeStamp: 1,
			preventDefault: () => void (seen.prevented = true),
			stopPropagation: () => void (seen.stopped = true),
		});
		expect(seen.prevented).toBe(true);
		expect(seen.stopped).toBe(false);
		rig.end("pointerup", { buttons: 0 });
		rig.deck.dispose();
	});
});

describe("two stored slides that share a hash (§3.6 never merges)", () => {
	const A = sectionHash("A");
	const B = sectionHash("B");

	it("moves only the nearest claimant onto the surviving section", () => {
		const stored = [
			{ index: 0, hash: A },
			{ index: 4, hash: A },
		];
		const current = [B, B, B, A];
		const moved = remapSlides(stored, current);
		expect(moved.get(4)).toBe(3);
		expect(moved.has(0)).toBe(false);
		expect(keptSlides(stored, current, moved)).toEqual({ kept: 1, visible: 1 });
	});

	it("leaves a section that still holds its own stored slide alone", () => {
		const stored = [
			{ index: 0, hash: A },
			{ index: 1, hash: A },
		];
		const current = [B, A];
		const moved = remapSlides(stored, current);
		expect(moved.size).toBe(0);
		expect(keptSlides(stored, current, moved)).toEqual({ kept: 1, visible: 1 });
	});

	it("breaks a tie at equal distance on the lower index, deterministically", () => {
		const stored = [
			{ index: 0, hash: A },
			{ index: 4, hash: A },
		];
		const current = [B, B, A];
		const moved = remapSlides(stored, current);
		expect(moved.get(0)).toBe(2);
		expect(moved.has(4)).toBe(false);
	});

	it("still moves a lone slide the whole way, which is the case that matters", () => {
		const stored = [{ index: 0, hash: A }];
		expect(remapSlides(stored, [B, A]).get(0)).toBe(1);
	});

	it("keeps the strokes of the unplaced twin on their old page number", () => {
		const stored = [
			{ index: 0, hash: A },
			{ index: 4, hash: A },
		];
		const current = [B, B, B, A];
		const strokes: InkStroke[] = [
			{
				id: "a",
				tool: "pen",
				color: "#000",
				width: 2,
				page: 1,
				points: [],
				bbox: { x: 0, y: 0, width: 0, height: 0 },
				createdAt: 0,
			},
			{
				id: "b",
				tool: "pen",
				color: "#000",
				width: 2,
				page: 5,
				points: [],
				bbox: { x: 0, y: 0, width: 0, height: 0 },
				createdAt: 0,
			},
		];
		expect(remapStrokes(strokes, remapSlides(stored, current))).toBe(1);
		expect(strokes[0]!.page).toBe(1);
		expect(strokes[1]!.page).toBe(4);
	});
});

describe("the surface leaves no trace on reveal's own element", () => {
	it("never touches touch-action or the guard class, and restores position on dispose", () => {
		resetPenToolsForTest();
		const rig = makeRig();
		expect(rig.reveal.style.position).toBe("relative");
		expect(rig.reveal.style.touchAction).toBe("");
		expect(rig.reveal.classes.has(GUARD_SUBTREE_CLASS)).toBe(false);
		rig.deck.dispose();
		expect(rig.reveal.style.position).toBe("");
	});

	it("registers no touchstart listener of its own until a pen has been seen", () => {
		resetPenToolsForTest();
		const rig = makeRig();
		const before = rig.reveal.listeners.filter((l) => l.type === "touchstart").length;

		rig.down({ pointerType: "pen", isPrimary: true });

		const after = rig.reveal.listeners.filter((l) => l.type === "touchstart").length;
		expect(after).toBe(before + 1);
		rig.deck.dispose();
		expect(rig.reveal.listeners.filter((l) => l.type === "touchstart")).toHaveLength(0);
	});

	it("prevents a pen's touchstart and leaves a finger's alone", () => {
		resetPenToolsForTest();
		const rig = makeRig();
		rig.down({ pointerType: "pen", isPrimary: true });

		const fire = (): boolean => {
			let prevented = false;
			rig.reveal.dispatch({
				type: "touchstart",
				changedTouches: [{ identifier: 1, radiusX: 2, radiusY: 2 }],
				preventDefault: () => void (prevented = true),
				stopPropagation: () => undefined,
				stopImmediatePropagation: () => undefined,
			} as unknown as AnyEvent);
			return prevented;
		};

		expect(fire()).toBe(true);

		rig.down({ pointerType: "touch", isPrimary: true });
		expect(fire()).toBe(false);

		rig.deck.dispose();
	});

	it("puts back whatever position was already there, not a blank", () => {
		const rig = makeRig({ revealPosition: "absolute" });
		expect(rig.reveal.style.position).toBe("relative");
		rig.deck.dispose();
		expect(rig.reveal.style.position).toBe("absolute");
	});
});

describe("the wet layer asks for a plain (non-desynchronized) canvas", () => {
	it("is built from SLIDES_DESYNCHRONIZED, never a bare `true`", () => {
		expect(SLIDES_DESYNCHRONIZED).toBe(false);
		const src = SLIDES_TS["/src/slides/SlidesMount.ts"]!.replace(/\r\n/g, "\n");
		expect(src).toMatch(/new WetInkRenderer\(wetCanvas, SLIDES_DESYNCHRONIZED\)/);
		expect(src).not.toMatch(/new WetInkRenderer\(wetCanvas,\s*true\s*\)/);
	});

	it("mounts with the requested state and reports it on the mount log line", () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		const l = (
			rig.deck as unknown as {
				layers: { wet: { requested: boolean; actualDesynchronized: boolean | undefined } } | null;
			}
		).layers;
		if (!l) throw new Error("no layers mounted; the assertion below would be vacuous");
		expect(l.wet.requested).toBe(false);
		const mountLine = rig.logs.find((line) => line.includes("mount: four canvases"));
		expect(mountLine).toBeDefined();
		expect(mountLine).toContain(`wet desynchronized: requested ${l.wet.requested}`);
		expect(mountLine).toContain(`actual ${l.wet.actualDesynchronized}`);
	});
});

describe("the deck takes the keyboard even when a note's caret never let go (Alan, mouse-only)", () => {
	function makeEditor(rig: Rig): FakeEl {
		const editor = new FakeEl("div", rig.doc);
		editor.className = "cm-content";
		editor.isContentEditable = true;
		return editor;
	}

	function callEnsureDeckFocused(rig: Rig): void {
		(rig.deck as unknown as { ensureDeckFocused: () => void }).ensureDeckFocused();
	}

	it("(a) grabs focus from a contentEditable left focused when the deck mounts", () => {
		const rig = makeRig();
		const editor = makeEditor(rig);
		rig.doc.activeElement = editor;
		rig.win.runTimers();
		expect(rig.doc.activeElement).toBe(rig.reveal);
		expect(rig.reveal.tabIndex).toBe(-1);
	});

	it("(b) leaves an existing tabindex on .reveal alone", () => {
		const rig = makeRig({ revealTabIndex: 0 });
		expect(rig.reveal.tabIndex).toBe(0);
		expect(rig.reveal.getAttribute("tabindex")).toBe("0");
	});

	it("(c) does nothing when focus is already inside .reveal", () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		rig.doc.activeElement = rig.reveal;
		callEnsureDeckFocused(rig);
		expect(rig.doc.activeElement).toBe(rig.reveal);
		expect(rig.logs.some((l) => l.includes("deck took focus"))).toBe(false);
	});

	it("(d) still blurs a stuck contentEditable when .reveal cannot take focus itself", () => {
		const rig = makeRig();
		rig.reveal.focus = () => undefined;
		const editor = makeEditor(rig);
		rig.doc.activeElement = editor;
		callEnsureDeckFocused(rig);
		expect(rig.doc.activeElement).toBeNull();
	});

	it("(e) logs the tabindex patch once", () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		const hits = rig.logs.filter((l) => l.includes("reveal element had no tabindex; patched to -1"));
		expect(hits).toHaveLength(1);
	});

	it("(f) a full stroke still ends with focus on .reveal, caret in the note before the down", () => {
		const rig = makeRig();
		const editor = makeEditor(rig);
		rig.doc.activeElement = editor;
		drawStrokeOn(rig);
		rig.win.runTimers();
		expect(rig.doc.activeElement).toBe(rig.reveal);
	});

	it("(g) logs active/insideDeck/revealFocused at stroke end", () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		drawStrokeOn(rig);
		const line = rig.logs.find((l) => l.includes("focus at stroke end:"));
		expect(line).toBeDefined();
		expect(line).toContain("active=");
		expect(line).toContain("insideDeck=");
		expect(line).toContain("revealFocused=");
	});
});

describe("the deck's theme is measured, not inherited from the workspace", () => {
	beforeEach(() => setDiagnosticsEnabled(true));

	const themeLines = (rig: Rig): string[] => rig.logs.filter((l) => l.includes("deck theme:"));

	it("reads a black deck off its own paint, with the body still light", () => {
		const rig = makeRig({ deckBackground: "rgb(25, 25, 25)" });
		expect(inkThemeOverride()).toBe(true);
		expect(themeLines(rig)).toEqual(["[slides] deck theme: dark (measured)"]);
		rig.deck.dispose();
		expect(inkThemeOverride()).toBeNull();
	});

	it("reads a white deck the same way, and does not override it dark", () => {
		const rig = makeRig({ deckBackground: "rgb(255, 255, 255)" });
		expect(inkThemeOverride()).toBe(false);
		expect(themeLines(rig)).toEqual(["[slides] deck theme: light (measured)"]);
		rig.deck.dispose();
		expect(inkThemeOverride()).toBeNull();
	});

	it("falls back to the presenter's stylesheet when the paint cannot be read", () => {
		const rig = makeRig({ deckBackground: "rgba(0, 0, 0, 0)", deckStylesheet: "black" });
		expect(inkThemeOverride()).toBe(true);
		expect(themeLines(rig)).toEqual(["[slides] deck theme: dark (link)"]);
		rig.deck.dispose();
		expect(inkThemeOverride()).toBeNull();
	});

	it("does not read transparent as black: white.css over an unreadable paint is light", () => {
		const rig = makeRig({ deckBackground: "rgba(0, 0, 0, 0)", deckStylesheet: "white" });
		expect(inkThemeOverride()).toBe(false);
		expect(themeLines(rig)).toEqual(["[slides] deck theme: light (link)"]);
		rig.deck.dispose();
	});

	it("falls back again to the body when there is neither a paint nor a link", () => {
		const dark = makeRig({ bodyDark: true });
		expect(inkThemeOverride()).toBe(true);
		expect(themeLines(dark)).toEqual(["[slides] deck theme: dark (body)"]);
		dark.deck.dispose();

		dark.logs.length = 0;
		const light = makeRig({ bodyDark: false });
		expect(inkThemeOverride()).toBe(false);
		expect(themeLines(light)).toEqual(["[slides] deck theme: light (body)"]);
		light.deck.dispose();
		expect(inkThemeOverride()).toBeNull();
	});

	it("measures once per deck, not once per repaint or slide", async () => {
		const rig = makeRig({ deckBackground: "rgb(25, 25, 25)" });
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.slides.children[0]!.classes.delete("present");
		rig.slides.children[1]!.classes.add("present");
		rig.reveal.dispatch({ type: "slidechanged" });
		drawStrokeOn(rig);
		expect(themeLines(rig)).toHaveLength(1);
		rig.deck.dispose();
	});

	it("says nothing, and overrides nothing, for a deck reveal has not marked yet", () => {
		const rig = makeRig({ sections: 0, deckBackground: "rgb(25, 25, 25)" });
		expect(themeLines(rig)).toEqual([]);
		expect(inkThemeOverride()).toBeNull();
		rig.deck.dispose();
		expect(inkThemeOverride()).toBeNull();
	});
});

function wetLayerOf(rig: Rig): { shape: boolean } {
	const l = (rig.deck as unknown as { layers: { wet: { shape: boolean } } | null }).layers;
	if (!l) throw new Error("no layers mounted; the shaping assertion would be vacuous");
	return l.wet;
}

describe("a pen tap that rests keeps its contact dot until the lift", () => {
	afterEach(() => setInkShaping(true));

	for (const shaping of [true, false]) {
		it(`shaping ${shaping ? "on" : "off"}: a move the builder takes nothing from leaves the dot at its contact width`, () => {
			setInkShaping(shaping);
			const rig = makeRig();
			const ops: Array<"clear" | number | undefined> = [];
			const head = vi.spyOn(TailRenderer.prototype, "drawHead").mockImplementation((...args) => {
				ops.push(args[5]);
			});
			vi.spyOn(TailRenderer.prototype, "clear").mockImplementation(() => {
				ops.push("clear");
			});

			rig.down({ clientX: 200, clientY: 200, pressure: 0.6 });
			expect(head, "the contact dot is drawn at pointerdown").toHaveBeenCalledTimes(1);
			const contact = ops[ops.length - 1];
			expect(typeof contact).toBe("number");

			rig.move(200.05, 200, { pressure: 0.62 });

			expect(ops.length, "the move reached the head canvas").toBeGreaterThan(2);
			expect(ops[ops.length - 1], "the last head-canvas operation is the dot at its contact width").toBe(contact);
			rig.deck.dispose();
		});
	}
});

describe("live shaping follows the device, per stroke (mouse ink draws flat)", () => {
	afterEach(() => setMouseInk(false));

	it("leaves the wet layer unshaped for a MOUSE stroke, the way it will commit", () => {
		setMouseInk(true);
		const rig = makeRig();
		expect(wetLayerOf(rig).shape).toBe(true);
		rig.down({ pointerType: "mouse" });
		expect(wetLayerOf(rig).shape).toBe(false);
	});

	it("keeps the shaped width law for a PEN stroke, even after a mouse one", () => {
		setMouseInk(true);
		const rig = makeRig();
		rig.down({ pointerType: "mouse" });
		expect(wetLayerOf(rig).shape).toBe(false);
		rig.end("pointerup", { pointerType: "mouse" });
		rig.down({ pointerType: "pen" });
		expect(wetLayerOf(rig).shape).toBe(true);
	});

	it("shapes a plain pen stroke on a deck that never saw a mouse", () => {
		const rig = makeRig();
		rig.down({ pointerType: "pen" });
		expect(wetLayerOf(rig).shape).toBe(true);
	});

	it("sets the flag BEFORE beginStroke, which is where the renderer latches it", () => {
		const down = slice("function beginInkAt(", "\n\t}\n", SLIDES_TS["/src/slides/SlidesPointerPath.ts"]);
		expect(down).toContain("l.wet.shape = !fromMouse;");
		expect(down.indexOf("l.wet.shape = !fromMouse;")).toBeLessThan(
			down.indexOf("l.wet.beginStroke(")
		);
	});
});

function strokesOn(rig: Rig, index: number): InkStroke[] {
	const map = (rig.deck as unknown as { strokes: Map<number, InkStroke[]> }).strokes;
	return map.get(index) ?? [];
}

describe("partial erase follows the note surface's eraser setting (item 3b)", () => {
	function ids(): () => string {
		let n = 0;
		return () => `cut-${n++}`;
	}

	function line(id: string, page: number): InkStroke {
		const points = [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 50, y: 0, pressure: 0.5, t: 10 },
			{ x: 100, y: 0, pressure: 0.5, t: 20 },
		];
		return {
			id,
			tool: "pen",
			color: "#000",
			width: 2,
			page,
			points,
			bbox: { x: -4, y: -4, width: 108, height: 8 },
			createdAt: 0,
		};
	}

	it("cuts a crossed stroke into fresh-id survivors that keep the slide", () => {
		const s = line("orig", 3);
		const out = partialEraseInSlide([s], ["orig"], { x: 50, y: 0, r: 10 }, ids());
		expect(out.touched).toBe(1);
		expect(out.strokes.length).toBeGreaterThan(1);
		expect(out.strokes.some((p) => p.id === "orig")).toBe(false);
		expect(new Set(out.strokes.map((p) => p.id)).size).toBe(out.strokes.length);
		for (const p of out.strokes) expect(p.page).toBe(3);
	});

	it("puts the survivors back AT THE SAME INDEX, which is what holds z-order", () => {
		const before = line("before", 1);
		const cut = line("cut", 1);
		const after = line("after", 1);
		const out = partialEraseInSlide([before, cut, after], ["cut"], { x: 50, y: 0, r: 10 }, ids());
		expect(out.strokes[0]).toBe(before);
		expect(out.strokes[out.strokes.length - 1]).toBe(after);
		expect(out.strokes.slice(1, -1).every((p) => p.id.startsWith("cut-"))).toBe(true);
	});

	it("puts back the SAME OBJECT when the bbox was hit but the line never was", () => {
		const s = line("orig", 2);
		const out = partialEraseInSlide([s], ["orig"], { x: 50, y: 40, r: 10 }, ids());
		expect(out.touched).toBe(0);
		expect(out.strokes).toHaveLength(1);
		expect(out.strokes[0]).toBe(s);
	});

	it("takes the whole stroke when the circle swallows it, leaving nothing", () => {
		const s = line("orig", 1);
		const out = partialEraseInSlide([s], ["orig"], { x: 50, y: 0, r: 500 }, ids());
		expect(out.touched).toBe(1);
		expect(out.strokes).toEqual([]);
	});

	it("cuts with the SAME ring the hit test used, radius scaled by k", () => {
		const c = slideEraseCircle(260, 260, { left: 20, top: 25, width: 480, height: 350 }, 960, 12);
		expect(c).toEqual({ x: 480, y: 470, r: 24 });
	});

	it("on the deck, a partial setting cuts the stroke instead of removing it", () => {
		const rig = makeRig({ eraseWhole: false });
		drawStrokeOn(rig);
		const drawn = strokesOn(rig, 0);
		expect(drawn).toHaveLength(1);
		const original = drawn[0]!;
		rig.down({ buttons: 32, clientX: 260, clientY: 260 });
		rig.end("pointerup", { buttons: 0, clientX: 260, clientY: 260, timeStamp: 999_999 });
		const after = strokesOn(rig, 0);
		expect(after.length).toBeGreaterThan(1);
		expect(after.some((s) => s.id === original.id)).toBe(false);
		expect(after.every((s) => s.page === original.page)).toBe(true);
		rig.deck.dispose();
	});

	it("on the deck, the whole-stroke setting still removes the stroke outright", () => {
		const rig = makeRig();
		drawStrokeOn(rig);
		expect(strokesOn(rig, 0)).toHaveLength(1);
		rig.down({ buttons: 32, clientX: 260, clientY: 260 });
		rig.end("pointerup", { buttons: 0 });
		expect(strokesOn(rig, 0)).toHaveLength(0);
		rig.deck.dispose();
	});

	it("actually READS the host member rather than assuming a default", () => {
		const rig = makeRig({ eraseWhole: false });
		drawStrokeOn(rig);
		expect(rig.wholeReads()).toBe(0);
		rig.down({ buttons: 32, clientX: 260, clientY: 260 });
		expect(rig.wholeReads()).toBe(0);
		rig.end("pointerup", { buttons: 0, clientX: 260, clientY: 260, timeStamp: 999_999 });
		expect(rig.wholeReads()).toBeGreaterThan(0);
		rig.deck.dispose();
	});
});

function layersOf(rig: Rig): {
	highlightGroup: FakeEl;
	highlight: FakeEl;
	committed: FakeEl;
	wetCanvas: FakeEl;
	tailCanvas: FakeEl;
	tail: TailRenderer;
} {
	const l = (
		rig.deck as unknown as {
			layers: {
				highlightGroup: FakeEl;
				highlight: FakeEl;
				committed: FakeEl;
				wetCanvas: FakeEl;
				tailCanvas: FakeEl;
				tail: TailRenderer;
			} | null;
		}
	).layers;
	if (!l) throw new Error("no layers mounted; the head assertions would be vacuous");
	return l;
}

function logical(rig: Rig, x: number, y: number): { x: number; y: number } {
	return mapScreenToSlide(x, y, rig.slides.rect, rig.slides.clientWidth);
}

describe("the live head (Alan, mouse: the commit sprayed backwards out of the pen)", () => {
	it("mounts a third canvas for the head, above the wet layer and below reveal's controls", () => {
		const rig = makeRig();
		const l = layersOf(rig);
		expect(l.tailCanvas.className).toBe("handwriting-slides-tail");
		expect(l.tailCanvas.style.zIndex).toBe("22");
		expect(Number(l.tailCanvas.style.zIndex)).toBeGreaterThan(
			Number(l.wetCanvas.style.zIndex)
		);
		expect(l.tailCanvas.style.pointerEvents).toBe("none");
		expect(rig.reveal.children).toContain(l.tailCanvas);
		rig.deck.dispose();
	});

	it("sizes and scales the head canvas exactly like the wet one", () => {
		const rig = makeRig();
		const l = layersOf(rig);
		const wet = l.wetCanvas as unknown as { width: number; height: number };
		const tail = l.tailCanvas as unknown as { width: number; height: number };
		expect(tail.width).toBe(wet.width);
		expect(tail.height).toBe(wet.height);
		expect(tail.width).toBeGreaterThan(0);
		expect(l.tailCanvas.style.width).toBe(l.wetCanvas.style.width);
		expect(l.tailCanvas.style.height).toBe(l.wetCanvas.style.height);
		rig.deck.dispose();
	});

	it("puts the contact point on screen at pointerdown, from == to == p0", () => {
		const rig = makeRig();
		const spy = vi.spyOn(TailRenderer.prototype, "drawHead");
		rig.down({ clientX: 200, clientY: 200 });
		expect(spy).toHaveBeenCalledTimes(1);
		const [, , from, to] = spy.mock.calls[0]!;
		const p0 = logical(rig, 200, 200);
		expect(from).toEqual(p0);
		expect(to).toEqual(p0);
		rig.deck.dispose();
	});

	it("redraws the head out to the newest sample on every move", () => {
		const rig = makeRig();
		const spy = vi.spyOn(TailRenderer.prototype, "drawHead");
		rig.down({ clientX: 200, clientY: 200 });
		spy.mockClear();
		rig.move(260, 260);
		expect(spy).toHaveBeenCalledTimes(1);
		const to = spy.mock.calls[0]![3];
		const newest = logical(rig, 260, 260);
		const before = logical(rig, 200, 200);
		expect(to, "the mean of the newest sample and the one before").toEqual({ x: (newest.x + before.x) / 2, y: (newest.y + before.y) / 2 });
		expect(Math.abs(to.x - newest.x), "within half the newest sample's own step").toBeLessThanOrEqual(Math.abs(newest.x - before.x) / 2);
		expect(Math.abs(to.y - newest.y), "within half the newest sample's own step").toBeLessThanOrEqual(Math.abs(newest.y - before.y) / 2);
		rig.deck.dispose();
	});

	it("clears the head at lift, and draws none after it", () => {
		const rig = makeRig();
		const clear = vi.spyOn(TailRenderer.prototype, "clearAll");
		const spy = vi.spyOn(TailRenderer.prototype, "drawHead");
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.end("pointerup");
		expect(clear).toHaveBeenCalled();
		const drawn = spy.mock.calls.length;
		rig.end("pointerup");
		expect(spy.mock.calls).toHaveLength(drawn);
		rig.deck.dispose();
	});

	it("clears the head at lift for a MOUSE stroke too", () => {
		setMouseInk(true);
		const rig = makeRig();
		const clear = vi.spyOn(TailRenderer.prototype, "clearAll");
		rig.down({ pointerType: "mouse" });
		expect(wetLayerOf(rig).shape).toBe(false);
		rig.move(260, 260, { pointerType: "mouse" });
		rig.end("pointerup", { pointerType: "mouse" });
		expect(clear).toHaveBeenCalled();
		rig.deck.dispose();
		setMouseInk(false);
	});

	it("takes the head canvas down with the other two", () => {
		const rig = makeRig();
		const l = layersOf(rig);
		const removed = vi.spyOn(l.tailCanvas, "remove");
		const wetRemoved = vi.spyOn(l.wetCanvas, "remove");
		rig.deck.dispose();
		expect(removed).toHaveBeenCalled();
		expect(wetRemoved).toHaveBeenCalled();
	});
});

describe("teardown skips the write when nothing changed", () => {
	it("writes nothing for a presented note with a page id but no sidecar, when nothing was drawn", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
		expect(rig.logs.join("\n")).toContain(
			"teardown: 0 slide(s) inked, 0 stroke(s), nothing changed, no write"
		);
	});

	it("writes nothing when a loaded sidecar is never touched", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
	});

	it("flushes exactly once, with the stroke, when ink was actually drawn", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		rig.deck.dispose();
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes).toHaveLength(1);
	});

	it("keeps an erasure: a stroke erased to nothing still writes the empty page", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		rig.down({ buttons: 32, clientX: 21, clientY: 26 });
		rig.move(30, 26, { buttons: 32 });
		rig.end("pointerup", { buttons: 0 });
		rig.deck.dispose();
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes).toEqual([]);
	});

	it("flushes once when a stroke landed inside the load window and the load then finished", async () => {
		let release!: (r: ParseResult) => void;
		const pending = new Promise<ParseResult>((res) => {
			release = res;
		});
		const rig = makeRig({ load: () => pending });
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		release(storedPage("note-1.slides", "stored-1"));
		await new Promise((r) => setTimeout(r, 0));
		rig.deck.dispose();
		expect(rig.savedNow).toHaveLength(1);
		const page = rig.savedNow[0]!.page;
		expect(page.strokes.map((s) => s.id)).toContain("stored-1");
		expect(page.strokes).toHaveLength(2);
	});
});

describe("the remap's own result is what the next load must see (§3.6, stale hashes)", () => {
	it("persists once when a slide was inserted above: strokes remapped, hashes refreshed, dispose flushes them", async () => {
		const load = async (): Promise<ParseResult> => ({
			data: {
				...emptyPage("note-1.slides"),
				surface: "slides",
				coordSpace: "slide-logical",
				slides: [
					{ index: 0, hash: sectionHash("slide 1") },
					{ index: 1, hash: sectionHash("slide 2") },
				],
				strokes: [
					{
						id: "stored-1",
						tool: "pen",
						color: "#000",
						width: 2,
						page: 1,
						points: [{ x: 1, y: 1, pressure: 0.5, t: 0 }],
						bbox: { x: 1, y: 1, width: 0, height: 0 },
						createdAt: 0,
					},
				],
			},
			recovered: false,
		});
		const rig = makeRig({ sections: 3, load });
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.scheduled).toHaveLength(1);
		const page = rig.scheduled[0]!.page;
		expect(page.strokes.map((s) => s.page)).toEqual([2]);
		expect(page.slides).toEqual([
			{ index: 0, hash: sectionHash("slide 0") },
			{ index: 1, hash: sectionHash("slide 1") },
			{ index: 2, hash: sectionHash("slide 2") },
		]);
		expect(rig.logs.join("\n")).toContain("remap persisted: 1 stroke(s) moved, 3 hash(es) changed");
		rig.deck.dispose();
		expect(rig.savedNow).toHaveLength(1);
	});

	it("schedules nothing when the stored hashes still match and nothing moved", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.scheduled).toEqual([]);
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
	});

	it("persists once when a hash changed but no stroke moved - the hash list is still the remap's next input", async () => {
		const load = async (): Promise<ParseResult> => ({
			data: {
				...emptyPage("note-1.slides"),
				surface: "slides",
				coordSpace: "slide-logical",
				slides: [
					{ index: 0, hash: sectionHash("slide 0") },
					{ index: 1, hash: sectionHash("old slide 1") },
				],
				strokes: [],
			},
			recovered: false,
		});
		const rig = makeRig({ load });
		await new Promise((r) => setTimeout(r, 0));
		expect(rig.scheduled).toHaveLength(1);
		expect(rig.logs.join("\n")).toContain("remap persisted: 0 stroke(s) moved, 1 hash(es) changed");
		rig.deck.dispose();
		expect(rig.savedNow).toHaveLength(1);
	});
});

function storedPageWith(id: string, strokeIds: string[]): ParseResult {
	const one = storedPage(id, "x");
	return {
		...one,
		data: {
			...one.data,
			strokes: strokeIds.map((strokeId, i) => ({
				...one.data.strokes[0]!,
				id: strokeId,
				points: [{ x: 1 + i, y: 1, pressure: 0.5, t: 0 }],
			})),
		},
	};
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("a sidecar from a newer build: read-only, not invisible (InlineInkStore's rule)", () => {
	it("renders the stored ink and schedules no write at all", async () => {
		const rig = makeRig({
			load: async () => ({ ...storedPage("note-1.slides", "stored-1"), futureVersion: 99 }),
		});
		await tick();
		drawStrokeOn(rig);
		rig.deck.dispose();
		expect(rig.logs.join("\n")).toContain("sidecar loaded: READ-ONLY (schema v99)");
		expect(rig.logs.join("\n")).toContain("teardown: 1 slide(s) inked, 2 stroke(s)");
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
	});

	it("says so once per presentation, not once per stroke", async () => {
		const rig = makeRig({
			load: async () => ({ ...storedPage("note-1.slides", "stored-1"), futureVersion: 99 }),
		});
		await tick();
		drawStrokeOn(rig);
		drawStrokeOn(rig);
		drawStrokeOn(rig);
		expect(rig.notices).toHaveLength(1);
		expect(rig.notices[0]).toContain("written by a newer Handwriting");
		expect(rig.notices[0]).toContain("shown here");
	});

	it("still refuses to render a DAMAGED payload - that one really is a placeholder", async () => {
		const rig = makeRig({
			load: async () => ({ ...storedPage("note-1.slides", "stored-1"), damaged: true }),
		});
		await tick();
		rig.deck.dispose();
		expect(rig.logs.join("\n")).toContain("sidecar loaded: REFUSED (damaged)");
		expect(rig.logs.join("\n")).toContain("teardown: 0 slide(s) inked, 0 stroke(s)");
		expect(rig.notices).toEqual([
			"Handwriting: this presentation's ink file could not be read, so new ink is not being saved.",
		]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
	});
});

describe("a claim in flight at teardown (the settle window)", () => {
	it("keeps the first stroke on a never-inked note when the deck closes mid-claim", async () => {
		let release!: (r: { pageId: string }) => void;
		const claim = new Promise<{ pageId: string }>((res) => {
			release = res;
		});
		const rig = makeRig({ pageId: null, claim: () => claim });
		await tick();
		drawStrokeOn(rig);
		expect(rig.claims).toEqual(["Deck.md"]);
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
		release({ pageId: "note-1" });
		expect(await settleSlidesInk()).toBe(true);
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.id).toBe("note-1.slides");
		expect(rig.savedNow[0]!.page.strokes).toHaveLength(1);
		expect(rig.logs.join("\n")).toContain("teardown: parked write flushed to note-1.slides");
	});

	it("reports a parked write dropped by a future note, and keeps the stroke in a page of its own", async () => {
		let release!: (r: { pageId: string; futureVersion: number }) => void;
		const claim = new Promise<{ pageId: string; futureVersion: number }>((res) => {
			release = res;
		});
		const rig = makeRig({ pageId: null, claim: () => claim });
		await tick();
		drawStrokeOn(rig);
		rig.deck.host.newPageId = () => "spare-1";
		rig.deck.dispose();
		release({ pageId: "note-1", futureVersion: 99 });
		expect(await settleSlidesInk()).toBe(true);
		expect(rig.logs.join("\n")).toContain(
			"teardown: parked write dropped - no page id was claimed"
		);
		expect(rig.notices).toEqual([
			"Handwriting: this note declares a newer Handwriting format. Ink drawn on it is not saved.",
		]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow.map((s) => s.id)).toEqual(["spare-1.slides"]);
		expect(rig.savedNow[0]!.page.strokes).toHaveLength(1);
	});

	it("merges the sidecar the note turned out to already have before that write", async () => {
		let release!: (r: { pageId: string }) => void;
		const claim = new Promise<{ pageId: string }>((res) => {
			release = res;
		});
		const rig = makeRig({
			pageId: null,
			claim: () => claim,
			load: async () => storedPage("other-1.slides", "other-device-1"),
		});
		await tick();
		drawStrokeOn(rig);
		rig.deck.dispose();
		release({ pageId: "other-1" });
		expect(await settleSlidesInk()).toBe(true);
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes.map((s) => s.id)).toContain("other-device-1");
		expect(rig.savedNow[0]!.page.strokes).toHaveLength(2);
	});

	it("keeps a stroke parked behind the LOAD window when the deck closes mid-load", async () => {
		let release!: (r: ParseResult) => void;
		const pending = new Promise<ParseResult>((res) => {
			release = res;
		});
		const rig = makeRig({ load: () => pending });
		await tick();
		drawStrokeOn(rig);
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
		release(storedPage("note-1.slides", "stored-1"));
		expect(await settleSlidesInk()).toBe(true);
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes).toHaveLength(2);
	});

	it("still writes nothing at all when there is no claim and nothing changed", async () => {
		const rig = makeRig();
		await tick();
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
		expect(rig.scheduled).toEqual([]);
		expect(await settleSlidesInk()).toBe(true);
		expect(rig.logs.join("\n")).toContain("nothing changed, no write");
	});
});

describe("live reload: another device wrote the .slides sidecar while the deck is up", () => {
	it("offers the sidecar as a reload candidate only when the deck is quiet", async () => {
		const rig = makeRig({ load: async () => storedPage("note-1.slides", "stored-1") });
		await tick();
		expect(rig.deck.reloadCandidateSidecarId()).toBe("note-1.slides");
		rig.down();
		rig.move(260, 260);
		expect(rig.deck.reloadCandidateSidecarId()).toBeNull();
		rig.end("pointerup");
		expect(rig.deck.reloadCandidateSidecarId()).toBe("note-1.slides");
	});

	it("adopts the other device's new stroke without dropping unsaved session ink", async () => {
		let disk = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => disk });
		await tick();
		drawStrokeOn(rig);
		const mine = rig.scheduled.at(-1)!.page.strokes.find((s) => s.id !== "stored-1")!.id;
		disk = storedPageWith("note-1.slides", ["stored-1", "stored-2"]);
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(true);
		rig.deck.dispose();
		const ids = rig.savedNow[0]!.page.strokes.map((s) => s.id);
		expect(ids).toContain("stored-2");
		expect(ids).toContain(mine);
		expect(ids.filter((id) => id === "stored-1")).toHaveLength(1);
		expect(ids).toHaveLength(3);
	});

	it("reports no change when the file is byte-identical, so the poll can back off", async () => {
		const rig = makeRig({ load: async () => storedPageWith("note-1.slides", ["stored-1"]) });
		await tick();
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
		rig.deck.dispose();
		expect(rig.logs.join("\n")).toContain("teardown: 1 slide(s) inked, 1 stroke(s)");
	});

	it("puts the session back when the re-read gives nothing (a half-synced file)", async () => {
		let disk: ParseResult | null = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => disk });
		await tick();
		drawStrokeOn(rig);
		disk = null;
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
		rig.deck.dispose();
		const ids = rig.savedNow[0]!.page.strokes.map((s) => s.id);
		expect(ids).toContain("stored-1");
		expect(ids).toHaveLength(2);
	});

	it("refuses to reload a future-locked deck: re-reading would drop the lock", async () => {
		const rig = makeRig({
			load: async () => ({ ...storedPage("note-1.slides", "stored-1"), futureVersion: 99 }),
		});
		await tick();
		expect(rig.deck.reloadCandidateSidecarId()).toBeNull();
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
	});

	it("refuses while the note is mismatched: that sidecar is some other deck's ink", async () => {
		const rig = makeRig({ sections: 2, source: "only one slide here" });
		await tick();
		expect(rig.deck.reloadCandidateSidecarId()).toBeNull();
	});

	it("tells the reader once that ink is not being saved when a re-read finds the file damaged", async () => {
		let disk: ParseResult | null = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => disk });
		await tick();
		expect(rig.notices).toEqual([]);
		disk = { ...storedPage("note-1.slides", "ignored"), damaged: true };
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
		expect(rig.notices).toHaveLength(1);
		expect(rig.notices[0]).toContain("could not be read");
		expect(rig.notices[0]).toContain("not being saved");
		drawStrokeOn(rig);
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
		expect(rig.notices).toHaveLength(1);
		rig.deck.dispose();
		expect(rig.savedNow, "the damaged file is not overwritten").toEqual([]);
	});
});

describe("scanForSlides: a pop-out window must not kill the live deck (S1)", () => {
	function makeDeckElements(doc: FakeDoc): { container: FakeEl; reveal: FakeEl; slides: FakeEl } {
		const container = new FakeEl("div", doc);
		const reveal = new FakeEl("div", doc);
		const slides = new FakeEl("div", doc);
		reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
		reveal.clientWidth = 1000;
		reveal.clientHeight = 800;
		slides.rect = { left: 20, top: 25, width: 480, height: 350 };
		slides.clientWidth = 960;
		slides.clientHeight = 700;
		const section = new FakeEl("section", doc);
		section.textContent = "slide 0";
		section.classes.add("present");
		slides.children.push(section);
		(container as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".reveal" ? reveal : null;
		(reveal as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".slides" ? slides : null;
		(container as unknown as { isConnected: boolean }).isConnected = true;
		return { container, reveal, slides };
	}

	function makeScanDoc(): { doc: FakeDoc; setDeck: (el: FakeEl | null) => void } {
		const doc = new FakeDoc();
		doc.defaultView = new FakeWin();
		let current: FakeEl | null = null;
		(doc as unknown as { body: { querySelector: (sel: string) => FakeEl | null } }).body = {
			querySelector: (sel: string) => (sel === ":scope > .slides-container" ? current : null),
		};
		return { doc, setDeck: (el: FakeEl | null) => void (current = el) };
	}

	function makeHost(documents?: () => Document[]): SlidesInkHost {
		return {
			...(documents ? { documents } : {}),
			activeFilePath: () => "Deck.md",
			readSource: async () => "slide 0",
			readPageId: () => "note-1",
			claimId: async (_path, proposedId) => ({ pageId: proposedId }),
			newPageId: () => "note-1",
			loadSidecar: async () => null,
			scheduleSidecar: () => undefined,
			saveSidecarNow: async () => undefined,
			nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
			eraserRadiusPx: () => 12,
			eraseWholeStrokes: () => true,
			notify: () => undefined,
			buildId: TEST_BUILD_ID,
		};
	}

	let evClock = 0;
	function ev(type: string, over: Partial<AnyEvent> = {}): AnyEvent {
		return {
			type,
			pointerId: 1,
			pointerType: "pen",
			isPrimary: true,
			buttons: 1,
			button: 0,
			clientX: 200,
			clientY: 200,
			pressure: 0.5,
			timeStamp: (evClock += 20),
			preventDefault: () => undefined,
			stopPropagation: () => undefined,
			...over,
		};
	}

	function drawOn(reveal: FakeEl): void {
		reveal.dispatch(ev("pointerdown"));
		reveal.dispatch(ev("pointermove", { clientX: 260, clientY: 260 }));
		reveal.dispatch(ev("pointermove", { clientX: 300, clientY: 300 }));
		reveal.dispatch(ev("pointerup"));
	}

	beforeEach(() => {
		(globalThis as { MutationObserver?: unknown }).MutationObserver = class {
			observe(): void {
			}
			disconnect(): void {
			}
		};
	});

	afterEach(() => {
		setSlidesInk(false);
		delete (globalThis as { activeDocument?: unknown }).activeDocument;
		delete (globalThis as { document?: unknown }).document;
		delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
	});

	it("command handles belong to the owner document and retire on deck replacement", async () => {
		const main = makeScanDoc(), popout = makeScanDoc();
		const original = makeDeckElements(main.doc);
		main.setDeck(original.container);
		(globalThis as { document?: unknown }).document = main.doc;
		setSlidesInk(true, makeHost());
		await new Promise(r => setTimeout(r, 0));
		const captured = activeSlidesActions(main.doc as unknown as Document)!;
		expect(captured).not.toBeNull();
		expect(activeSlidesActions(popout.doc as unknown as Document)).toBeNull();
		drawOn(original.reveal);
		expect(captured.status().totalCount).toBe(1);
		(original.container as unknown as { isConnected: boolean }).isConnected = false;
		const replacement = makeDeckElements(main.doc);
		main.setDeck(replacement.container);
		scanForSlides();
		await new Promise(r => setTimeout(r, 0));
		const next = activeSlidesActions(main.doc as unknown as Document)!;
		expect(next).not.toBe(captured);
		drawOn(replacement.reveal);
		expect(captured.run("clear-all")).toBe(false);
		expect(next.status().totalCount).toBe(1);
	});

	it("the plugin unloading (slides ink off) takes the eraser ring's element out of the deck, and the deck's ears off the workspace and the tool state", () => {
		const main = makeScanDoc();
		const elements = makeDeckElements(main.doc);
		main.setDeck(elements.container);
		(globalThis as { document?: unknown }).document = main.doc;
		const ws = fakeWorkspace();
		const ears = hideCursorSurfaces.size;
		setPenToolsMode("hide");
		setTipMode("eraser");
		try {
			setSlidesInk(true, {
				...makeHost(),
				mountTools: (_parent, actions) => mountSlidesTools(new ToolsEl("div", new ToolsDoc()) as unknown as HTMLElement, actions, ws.app as never, () => {}, () => {}),
			});
			const rings = () => elements.reveal.children.filter((c) => c.className.includes("eraser"));
			elements.reveal.dispatch(ev("pointermove", { buttons: 0, pressure: 0 }));
			expect(rings().map((c) => c.style.display), "premise: the ring is on screen").toEqual(["block"]);
			expect({ workspace: ws.listening(), toolState: hideCursorSurfaces.size - ears }, "a deck with its toolbar hidden hears neither a focus change nor mouse ink going off").toEqual({ workspace: 1, toolState: 1 });
			setSlidesInk(false);
			expect(rings(), "the ring's element stayed in the deck after the unload").toHaveLength(0);
			expect({ workspace: ws.listening(), toolState: hideCursorSurfaces.size - ears }, "the unloaded deck still hears the workspace or the tool state").toEqual({ workspace: 0, toolState: 0 });
			ws.fire("active-leaf-change");
			expect(rings()).toHaveLength(0);
		} finally {
			setTipMode("nib");
			resetPenToolsForTest();
		}
	});

	it("keeps a live deck when a scan lands on a pop-out that has focus - it is still the same, drawable deck", () => {
		const main = makeScanDoc();
		const popout = makeScanDoc();
		const mainDeck = makeDeckElements(main.doc);
		main.setDeck(mainDeck.container);
		(globalThis as { document?: unknown }).document = main.doc;
		setSlidesInk(true, makeHost());

		(globalThis as { activeDocument?: unknown }).activeDocument = popout.doc;
		deckLogs.length = 0;
		scanForSlides();

		expect(deckLogs.some((l) => l.includes("teardown:"))).toBe(false);
		drawOn(mainDeck.reveal);
		setSlidesInk(false);
		expect(deckLogs.some((l) => l.includes("teardown: 1 slide(s) inked, 1 stroke(s)"))).toBe(true);
	});

	it("still disposes a deck once its own container is actually gone (existing teardown behaviour, preserved)", () => {
		const main = makeScanDoc();
		const mainDeck = makeDeckElements(main.doc);
		main.setDeck(mainDeck.container);
		(globalThis as { document?: unknown }).document = main.doc;
		setSlidesInk(true, makeHost());
		deckLogs.length = 0;

		(mainDeck.container as unknown as { isConnected: boolean }).isConnected = false;
		main.setDeck(null);
		scanForSlides();

		expect(deckLogs.some((l) => l.includes("teardown:"))).toBe(true);
	});

	it("finds and mounts a NEW deck that appears in the pop-out while it is the active document", () => {
		const main = makeScanDoc();
		const popout = makeScanDoc();
		(globalThis as { document?: unknown }).document = main.doc;
		setSlidesInk(true, makeHost(() => [main.doc, popout.doc] as unknown as Document[]));
		deckLogs.length = 0;

		const popoutDeck = makeDeckElements(popout.doc);
		popout.setDeck(popoutDeck.container);
		(globalThis as { activeDocument?: unknown }).activeDocument = popout.doc;
		scanForSlides();

		drawOn(popoutDeck.reveal);
		setSlidesInk(false);
		expect(deckLogs.some((l) => l.includes("teardown: 1 slide(s) inked, 1 stroke(s)"))).toBe(true);
	});
});

describe("the backing stores (a full-viewport canvas, four times over)", () => {
	it.each(["handwriting-slides-highlight", "handwriting-slides-ink", "handwriting-slides-ink-wet", "handwriting-slides-tail"])("removes every layer when %s refuses its context", (cls) => {
		const rig = makeRig({ refusedContextClass: cls });
		expect((rig.deck as unknown as { layers: unknown }).layers).toBeNull();
		expect(rig.reveal.children).toHaveLength(0);
		rig.deck.dispose();
	});

	it("rebuilds a detached highlight backing and removes the old opacity group", () => {
		const rig = makeRig();
		const old = layersOf(rig);
		old.highlight.remove();
		rig.reveal.dispatch({ type: "resize" });
		const fresh = layersOf(rig);
		expect(fresh.highlight).not.toBe(old.highlight);
		expect(old.highlightGroup.parentElement).toBeNull();
		expect(fresh.highlightGroup.parentElement).toBe(rig.reveal);
		expect(fresh.highlight.parentElement).toBe(fresh.highlightGroup);
		rig.deck.dispose();
		expect(fresh.highlightGroup.parentElement).toBeNull();
		expect(rig.reveal.children).toHaveLength(0);
	});
	it("leaves an ordinary display at its full ratio and only reduces past the budget", () => {
		expect(slidesBackingScale(1440, 960, 2)).toBe(2);
		const capped = slidesBackingScale(2560, 1392, 2);
		expect(capped).toBeLessThan(2);
		expect(2560 * capped * 1392 * capped).toBeCloseTo(MAX_BACKING_AREA, 0);
		expect(slidesBackingScale(1000, 800, Number.NaN)).toBe(1);
		expect(slidesBackingScale(1000, 800, 0)).toBe(1);
		expect(slidesBackingScale(0, 0, 2)).toBe(2);
	});

	it("caps the store on a display big enough to blow the budget, and moves no ink doing it", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.reveal.rect = { left: 0, top: 0, width: 5120, height: 2880 };
		rig.reveal.clientWidth = 5120;
		rig.reveal.clientHeight = 2880;
		rig.slides.rect = { left: 100, top: 40, width: 1920, height: 1400 };
		rig.win.devicePixelRatio = 2;
		rig.reveal.dispatch({ type: "resize" });
		const l = layersOf(rig);
		for (const c of [l.highlight, l.committed, l.wetCanvas, l.tailCanvas]) {
			const canvas = c as unknown as { width: number; height: number };
			expect(canvas.width).toBeLessThan(5120 * 2);
			expect(canvas.width * canvas.height).toBeLessThan(MAX_BACKING_AREA * 1.01);
		}
		const expected = logical(rig, 200, 200);
		drawStrokeOn(rig);
		rig.deck.dispose();
		const p = rig.savedNow[rig.savedNow.length - 1]!.page.strokes[0]!.points[0]!;
		expect(p.x).toBeCloseTo(expected.x, 6);
		expect(p.y).toBeCloseTo(expected.y, 6);
	});

	it("derives the css box back from the rounded store, so the ratio is exactly the transform's", () => {
		const rig = makeRig();
		rig.reveal.clientWidth = 1707;
		rig.reveal.clientHeight = 1067;
		rig.win.devicePixelRatio = 1.5;
		rig.reveal.dispatch({ type: "resize" });
		const l = layersOf(rig);
		for (const c of [l.highlight, l.committed, l.wetCanvas, l.tailCanvas]) {
			const canvas = c as unknown as { width: number; height: number };
			expect(canvas.width).toBe(2561);
			expect(canvas.height).toBe(1601);
			const cssW = Number.parseFloat(c.style.width ?? "");
			const cssH = Number.parseFloat(c.style.height ?? "");
			expect(canvas.width / cssW).toBe(1.5);
			expect(canvas.height / cssH).toBe(1.5);
			expect(cssW).not.toBe(1707);
			expect(cssH).not.toBe(1067);
		}
		rig.deck.dispose();
	});

	it("re-sizes all three canvases when the resolution changes under a box that did not move", () => {
		const rig = makeRig();
		const l = layersOf(rig);
		expect((l.committed as unknown as { width: number }).width).toBe(1000);
		expect(rig.win.mediaQueries.at(-1)!.query).toBe("(resolution: 1dppx)");
		expect(rig.win.resolutionListenerCount()).toBe(1);
		rig.win.changeResolution(2);
		for (const c of [l.highlight, l.committed, l.wetCanvas, l.tailCanvas]) {
			const canvas = c as unknown as { width: number; height: number };
			expect(canvas.width).toBe(2000);
			expect(canvas.height).toBe(1600);
		}
		expect(rig.win.mediaQueries.at(-1)!.query).toBe("(resolution: 2dppx)");
		expect(rig.win.resolutionListenerCount()).toBe(1);
		rig.win.changeResolution(1);
		expect((l.committed as unknown as { width: number }).width).toBe(1000);
		expect(rig.win.resolutionListenerCount()).toBe(1);
		rig.deck.dispose();
	});

	it("takes the resolution watcher with it on teardown", () => {
		const rig = makeRig();
		expect(rig.win.resolutionListenerCount()).toBe(1);
		rig.deck.dispose();
		expect(rig.win.resolutionListenerCount()).toBe(0);
		rig.win.changeResolution(3);
		expect(rig.win.resolutionListenerCount()).toBe(0);
	});

	it("notices the canvases are no longer under .reveal and re-mounts them", () => {
		const rig = makeRig();
		const l = layersOf(rig);
		l.highlightGroup.remove();
		l.committed.remove();
		l.wetCanvas.remove();
		l.tailCanvas.remove();
		expect(rig.reveal.children).toHaveLength(0);
		rig.reveal.dispatch({ type: "slidechanged" });
		const after = layersOf(rig);
		expect(after.committed).not.toBe(l.committed);
		expect(rig.reveal.children).toContain(after.committed);
		expect(rig.reveal.children).toContain(after.wetCanvas);
		expect(rig.reveal.children).toContain(after.tailCanvas);
		expect((after.committed as unknown as { width: number }).width).toBe(1000);
		expect((after.tailCanvas as unknown as { height: number }).height).toBe(800);
		expect(rig.logs.some((line) => line.includes("no longer under"))).toBe(true);
		rig.deck.dispose();
	});

	it("re-mounts from a repaint too, so a stroke is the longest anyone draws blind", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		const l = layersOf(rig);
		l.committed.remove();
		l.wetCanvas.remove();
		l.tailCanvas.remove();
		drawStrokeOn(rig);
		const after = layersOf(rig);
		expect(rig.reveal.children).toContain(after.committed);
		expect((after.committed as unknown as { width: number }).width).toBe(1000);
		rig.deck.dispose();
	});
});

describe("onSlidesCssChange (GAP 16): re-arm the deck-theme measurement on css-change", () => {
	function installDeck(background: unknown): { win: FakeWin; doc: FakeDoc } {
		const doc = new FakeDoc();
		const win = new FakeWin();
		win.computedBackground = background;
		doc.defaultView = win;
		const container = new FakeEl("div", doc);
		const reveal = new FakeEl("div", doc);
		const slides = new FakeEl("div", doc);
		reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
		reveal.clientWidth = 1000;
		reveal.clientHeight = 800;
		slides.rect = { left: 20, top: 25, width: 480, height: 350 };
		slides.clientWidth = 960;
		slides.clientHeight = 700;
		const section = new FakeEl("section", doc);
		section.textContent = "slide 0";
		section.classes.add("present");
		slides.children.push(section);
		(container as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".reveal" ? reveal : null;
		(reveal as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".slides" ? slides : null;
		(container as unknown as { isConnected: boolean }).isConnected = true;
		(doc as unknown as { body: { querySelector: (sel: string) => FakeEl | null } }).body = {
			querySelector: (sel: string) => (sel === ":scope > .slides-container" ? container : null),
		};
		(globalThis as { MutationObserver?: unknown }).MutationObserver = class {
			observe(): void {
			}
			disconnect(): void {
			}
		};
		(globalThis as { document?: unknown }).document = doc;
		const host: SlidesInkHost = {
			activeFilePath: () => "Deck.md",
			readSource: async () => "slide 0",
			readPageId: () => "note-1",
			claimId: async (_path, proposed) => ({ pageId: proposed }),
			newPageId: () => "note-1",
			loadSidecar: async () => null,
			scheduleSidecar: () => undefined,
			saveSidecarNow: async () => undefined,
			nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
			eraserRadiusPx: () => 12,
			eraseWholeStrokes: () => true,
			notify: () => undefined,
			buildId: TEST_BUILD_ID,
		};
		setSlidesInk(true, host);
		return { win, doc };
	}

	afterEach(() => {
		setSlidesInk(false);
		delete (globalThis as { document?: unknown }).document;
		delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
	});

	it("(a) with a live deck whose paint flips dark to light, flips inkThemeOverride() and repaints exactly once", () => {
		const { win, doc } = installDeck("rgb(25, 25, 25)");
		expect(inkThemeOverride()).toBe(true);
		const before = doc.clearCounts.clears;
		win.computedBackground = "rgb(255, 255, 255)";
		onSlidesCssChange();
		expect(inkThemeOverride()).toBe(false);
		expect(doc.clearCounts.clears).toBe(before + 2);
	});

	it("(b) is a no-op with no deck live: no throw, no override change", () => {
		setSlidesInk(false);
		expect(inkThemeOverride()).toBeNull();
		expect(() => onSlidesCssChange()).not.toThrow();
		expect(inkThemeOverride()).toBeNull();
	});

	it("does nothing when the deck's paint has not actually changed - the control for (a)", () => {
		const { doc } = installDeck("rgb(25, 25, 25)");
		expect(inkThemeOverride()).toBe(true);
		const before = doc.clearCounts.clears;
		onSlidesCssChange();
		expect(inkThemeOverride()).toBe(true);
		expect(doc.clearCounts.clears).toBe(before);
	});
});

describe("main.ts registers onSlidesCssChange in its css-change handler (GAP 16)", () => {
	const mainCode = codeOnly(mainSrc);

	function cssChangeHandler(): string {
		const startNeedle = 'workspace.on("css-change", () => {';
		const start = mainCode.indexOf(startNeedle);
		expect(start).toBeGreaterThan(-1);
		const rest = mainCode.slice(start);
		const endNeedle = "refreshAllStrips();";
		const endRel = rest.indexOf(endNeedle);
		expect(endRel).toBeGreaterThan(-1);
		const closeRel = rest.indexOf("})", endRel);
		expect(closeRel).toBeGreaterThan(endRel);
		return rest.slice(0, closeRel);
	}

	it("calls onSlidesCssChange() beside the other fan-out, inside the same handler", () => {
		expect(cssChangeHandler()).toContain("onSlidesCssChange();");
	});
});

function deferredClaim(pageId: string): {
	claim: (path: string, proposed: string) => Promise<{ pageId: string; futureVersion?: number }>;
	release: () => void;
} {
	let resolve: (v: { pageId: string }) => void = () => undefined;
	const gate = new Promise<{ pageId: string }>((r) => {
		resolve = r;
	});
	return { claim: () => gate, release: () => resolve({ pageId }) };
}

function slidesHostSource(): string {
	const code = codeOnly(mainSrc).replace(/\r\n/g, "\n");
	const startNeedle = "function startSlidesInk(this: HandwritingPlugin): void {";
	const start = code.indexOf(startNeedle);
	expect(start, "anchor not found: startSlidesInk").toBeGreaterThan(-1);
	const rest = code.slice(start);
	const endNeedle = "setSlidesInk(true, host);";
	const end = rest.indexOf(endNeedle);
	expect(end, "closing anchor not found: setSlidesInk(true, host)").toBeGreaterThan(-1);
	return rest.slice(0, end);
}

describe("the claim identity rule (item 1: a note may already own an id we never saw)", () => {
	it("merges the ADOPTED id's stored ink, and writes only after the claim has resolved", async () => {
		const gate = deferredClaim("note-9");
		const rig = makeRig({
			pageId: null,
			claim: gate.claim,
			load: async (id) => (id === slidesSidecarId("note-9") ? storedPage(id, "was-there") : null),
		});
		await new Promise((r) => setTimeout(r, 0));
		drawStrokeOn(rig);
		expect(rig.scheduled).toHaveLength(0);
		expect(rig.savedNow).toHaveLength(0);
		gate.release();
		for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
		expect(rig.loads).toContain(slidesSidecarId("note-9"));
		const writes = [...rig.scheduled, ...rig.savedNow];
		expect(writes.length).toBeGreaterThan(0);
		const ids = writes[0]!.page.strokes.map((s) => s.id);
		expect(ids).toContain("was-there");
		expect(ids).toHaveLength(2);
		rig.deck.dispose();
	});
});

describe("syncGeometry's two protections (item 2)", () => {
	async function mountedRig(): Promise<Rig> {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		return rig;
	}

	it("does not reallocate a backing store whose size has not changed", async () => {
		const rig = await mountedRig();
		const l = layersOf(rig);
		const total = (): number =>
			l.highlight.backingWrites + l.committed.backingWrites + l.wetCanvas.backingWrites + l.tailCanvas.backingWrites;
		const before = total();
		rig.reveal.dispatch({ type: "resize" });
		rig.reveal.dispatch({ type: "resize" });
		rig.reveal.dispatch({ type: "resize" });
		expect(total()).toBe(before);
		rig.deck.dispose();
	});

	it("re-measures the deck on a resize, with no stroke to force it", async () => {
		const rig = await mountedRig();
		const before = rig.slides.rectCalls;
		rig.reveal.dispatch({ type: "resize" });
		expect(rig.slides.rectCalls).toBeGreaterThan(before);
		rig.deck.dispose();
	});
});

describe("coalesced samples are all consumed (item 3)", () => {
	it("appends every sample a single move carried, not just the last", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.down();
		rig.moveCoalesced([
			{ x: 260, y: 260 },
			{ x: 300, y: 300 },
			{ x: 340, y: 340 },
		]);
		rig.end("pointerup", { buttons: 0 });
		const committed = strokesOn(rig, 0);
		expect(committed).toHaveLength(1);
		expect(committed[0]!.points, "lift point stored: on a whole-pixel grid each point is the mean of its sample and the one before, and the lift stores the last sample as itself").toHaveLength(5);
		rig.deck.dispose();
	});
});

describe("main.ts's slides host writes through the store, with the page writer (item 4)", () => {
	it("routes load, schedule and save through this.store and passes a newPageWriter", () => {
		const src = slidesHostSource();
		expect(src).toContain('const writer = newPageWriter("slides");');
		expect(src).toContain("loadSidecar: (sidecarId, options) => this.store.load(sidecarId, options),");
		expect(src).toContain("this.store.schedule(sidecarId, page, writer)");
		expect(src).toContain("this.store.saveNow(sidecarId, page, writer)");
		expect(src).toContain("buildId: this.manifest.version,");
	});
});

describe("the deck's OWN window owns devicePixelRatio (item 5)", () => {
	it("sizes the backing stores from the deck window's ratio, not the global one", async () => {
		const rig = makeRig({ devicePixelRatio: 2 });
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		const l = layersOf(rig);
		const committed = l.committed as unknown as { width: number; height: number };
		expect(committed.width).toBe(2000);
		expect(committed.height).toBe(1600);
		rig.deck.dispose();
	});
});

describe("focus is retaken at pen-down, at the stroke end and once more 0 ms later (item 7)", () => {
	function caret(rig: Rig): FakeEl {
		const el = new FakeEl("div", rig.doc);
		el.isContentEditable = true;
		el.tabIndex = 0;
		return el;
	}

	async function mountedRig(): Promise<Rig> {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.win.runTimers(0);
		return rig;
	}

	it("takes focus back at pen-down when a caret took it after the mount", async () => {
		const rig = await mountedRig();
		const ce = caret(rig);
		rig.doc.activeElement = ce;
		rig.down();
		expect(rig.doc.activeElement).toBe(rig.reveal);
		rig.deck.dispose();
	});

	it("takes focus back at the stroke end when something stole it mid-stroke", async () => {
		const rig = await mountedRig();
		rig.down();
		rig.move(260, 260);
		const ce = caret(rig);
		rig.doc.activeElement = ce;
		rig.end("pointerup", { buttons: 0 });
		expect(rig.doc.activeElement).toBe(rig.reveal);
		rig.deck.dispose();
	});

	it("takes it back again 0 ms later, for whatever the click's default did after us", async () => {
		const rig = await mountedRig();
		rig.down();
		rig.move(260, 260);
		rig.end("pointerup", { buttons: 0 });
		const ce = caret(rig);
		rig.doc.activeElement = ce;
		rig.win.runTimers(0);
		expect(rig.doc.activeElement).toBe(rig.reveal);
		rig.deck.dispose();
	});
});

describe("the module off-gate (item 8)", () => {
	afterEach(() => {
		setSlidesInk(false);
		delete (globalThis as { document?: unknown }).document;
		delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
	});

	it("builds no deck for a container that appears while slides ink is OFF", () => {
		setDiagnosticsEnabled(true);
		const doc = new FakeDoc();
		const win = new FakeWin();
		doc.defaultView = win;
		const container = new FakeEl("div", doc);
		const reveal = new FakeEl("div", doc);
		const slides = new FakeEl("div", doc);
		reveal.clientWidth = 1000;
		reveal.clientHeight = 800;
		slides.clientWidth = 960;
		slides.clientHeight = 700;
		const section = new FakeEl("section", doc);
		section.textContent = "slide 0";
		section.classes.add("present");
		slides.children.push(section);
		(container as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (
			sel
		) => (sel === ".reveal" ? reveal : null);
		(reveal as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".slides" ? slides : null;
		(container as unknown as { isConnected: boolean }).isConnected = true;
		let present: FakeEl | null = null;
		(doc as unknown as { body: { querySelector: (sel: string) => FakeEl | null } }).body = {
			querySelector: (sel: string) => (sel === ":scope > .slides-container" ? present : null),
		};
		(globalThis as { MutationObserver?: unknown }).MutationObserver = class {
			observe(): void {
			}
			disconnect(): void {
			}
		};
		(globalThis as { document?: unknown }).document = doc;
		const host: SlidesInkHost = {
			activeFilePath: () => "Deck.md",
			readSource: async () => "slide 0",
			readPageId: () => "note-1",
			claimId: async (_path, proposed) => ({ pageId: proposed }),
			newPageId: () => "note-1",
			loadSidecar: async () => null,
			scheduleSidecar: () => undefined,
			saveSidecarNow: async () => undefined,
			nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
			eraserRadiusPx: () => 12,
			eraseWholeStrokes: () => true,
			notify: () => undefined,
			buildId: TEST_BUILD_ID,
		};
		setSlidesInk(true, host);
		setSlidesInk(false);
		present = container;
		deckLogs.length = 0;
		scanForSlides();
		expect(deckLogs.filter((l) => l.includes("mount:"))).toHaveLength(0);
	});
});

describe("the mount line reports the GRANTED desynchronized flag (item 9)", () => {
	it("says actual true when the browser grants what was not requested", async () => {
		setDiagnosticsEnabled(true);
		expect(SLIDES_DESYNCHRONIZED).toBe(false);
		const rig = makeRig({ grantedDesynchronized: true });
		await new Promise((r) => setTimeout(r, 0));
		const mount = rig.logs.find((l) => l.includes("mount: four canvases"));
		expect(mount).toBeDefined();
		expect(mount).toContain("wet desynchronized: requested false actual true");
		rig.deck.dispose();
	});
});

describe("the mount line names the running build (stale-plugin visibility)", () => {
	it("appends the host's buildId to the mount line", async () => {
		setDiagnosticsEnabled(true);
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		const mount = rig.logs.find((l) => l.includes("mount: four canvases"));
		expect(mount).toBeDefined();
		expect(mount).toContain(`build ${TEST_BUILD_ID}`);
		rig.deck.dispose();
	});
});

describe("the committed repaint opts INTO the ribbon cache (item 10)", () => {
	it("passes the cache flag at the slides call site", () => {
		const body = slice("\tfunction repaint(this: SlidesDeck): void {", "\n\t}\n", SLIDES_TS["/src/slides/SlidesMount.ts"]);
		expect(body).toContain("drawStroke(s.tool === \"highlighter\" ? l.highlightCtx : l.ctx, cam, s, undefined, true);");
	});
});

describe("the deck focus does not scroll the presentation (item 11)", () => {
	it("focuses .reveal with preventScroll", async () => {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.reveal.focusCalls.length = 0;
		rig.doc.activeElement = null;
		rig.down();
		expect(rig.reveal.focusCalls.length).toBeGreaterThan(0);
		expect(rig.reveal.focusCalls[0]).toEqual({ preventScroll: true });
		rig.deck.dispose();
	});
});

describe("the hold watchdog and the synchronous refresh (item 12)", () => {
	async function mountedRig(): Promise<Rig> {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		return rig;
	}

	it("commits a stroke that was cancelled and then went quiet for STROKE_HOLD_MS", async () => {
		const rig = await mountedRig();
		rig.down();
		rig.move(260, 260);
		rig.move(300, 300);
		rig.end("pointercancel");
		expect(rig.scheduled).toHaveLength(0);
		rig.win.runTimers(STROKE_HOLD_MS);
		expect(rig.scheduled).toHaveLength(1);
		expect(rig.scheduled[0]!.page.strokes).toHaveLength(1);
		rig.deck.dispose();
	});

	it("repaints inside refresh(), not on a later frame", async () => {
		const rig = await mountedRig();
		const before = rig.doc.clearCounts.clears;
		rig.reveal.dispatch({ type: "resize" });
		expect(rig.doc.clearCounts.clears).toBeGreaterThan(before);
		expect(rig.win.frames.size).toBe(0);
		rig.deck.dispose();
	});
});

describe("the teardown re-checks (item 6: nothing survives dispose)", () => {
	async function mountedRig(): Promise<Rig> {
		const rig = makeRig({ load: async () => storedRow("note-1.slides", 12) });
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.win.runTimers(0);
		return rig;
	}

	const sx = (logicalX: number): number => logicalX * 0.5 + 20;
	const sy = 100 * 0.5 + 25;

	function traceOf(rig: Rig): { active: boolean } {
		return (rig.deck as unknown as { moveTrace: { active: boolean } }).moveTrace;
	}

	it("leaves no erase frame, no repaint and no live trace behind it", async () => {
		setDiagnosticsEnabled(true);
		try {
			const rig = await mountedRig();
			rig.down({ buttons: 32, clientX: sx(100), clientY: sy });
			rig.move(sx(200), sy, { buttons: 32 });
			expect(traceOf(rig).active).toBe(true);
			expect(rig.win.frames.size).toBeGreaterThan(0);
			rig.deck.dispose();
			const after = rig.doc.clearCounts.clears;
			expect(traceOf(rig).active).toBe(false);
			expect(rig.win.frames.size).toBe(0);
			rig.win.runFrames();
			expect(rig.doc.clearCounts.clears).toBe(after);
		} finally {
			setDiagnosticsEnabled(false);
		}
	});

	it("keeps the disposed re-check inside the erase frame", () => {
		const frame = codeOnly(
			slice("this.eraseFrame = win.requestAnimationFrame(() => {", "this.repaint();", SLIDES_TS["/src/slides/SlidesPointerPath.ts"])
		);
		expect(frame).toContain("this.eraseFrame = null;");
		expect(frame).toContain("|| this.disposed) return;");
	});

	it("keeps the flush in dispose()", () => {
		const teardown = codeOnly(slice("function dispose(this: SlidesDeck): void {", "this.disposed = true;", SLIDES_TS["/src/slides/SlidesBind.ts"]));
		expect(teardown).toContain("this.commitStroke(");
		expect(teardown).toContain("this.flushErase();");
		expect(teardown.indexOf("this.commitStroke(")).toBeLessThan(
			teardown.indexOf("this.flushErase();")
		);
	});

	it("keeps the move trace's own teardown in dispose()", () => {
		const teardown = codeOnly(
			slice("setInkThemeOverride(null);", "for (const d of this.disposers.splice(0)) d();", SLIDES_TS["/src/slides/SlidesBind.ts"])
		);
		expect(teardown).toContain("this.moveTrace.dispose();");
	});
});

describe("the pen-up clear (GAP 8: the e-ink branch, GAP 11: the handoff order)", () => {
	async function mountedRig(): Promise<Rig> {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		rig.win.runTimers(0);
		return rig;
	}

	function clearsOn(
		rig: Rig,
		el: FakeEl,
		from: number
	): Array<{ x: number; y: number; w: number; h: number }> {
		return rig.doc.clearCounts.rects
			.slice(from)
			.filter((r) => r.el === el)
			.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
	}

	it("clears the whole viewport at the lift off e-ink, as it always did", async () => {
		const rig = await mountedRig();
		const l = layersOf(rig);
		const from = rig.doc.clearCounts.rects.length;
		drawStrokeOn(rig);
		expect(clearsOn(rig, l.wetCanvas, from)).toEqual([{ x: 0, y: 0, w: 1000, h: 800 }]);
		expect(clearsOn(rig, l.tailCanvas, from)).toContainEqual({ x: 0, y: 0, w: 1000, h: 800 });
		rig.deck.dispose();
	});

	it("clears the stroke's own box in Boox mode, not the full-viewport canvas", async () => {
		setPredictionEink(true);
		try {
			const rig = await mountedRig();
			const l = layersOf(rig);
			const from = rig.doc.clearCounts.rects.length;
			drawStrokeOn(rig);
			const wet = clearsOn(rig, l.wetCanvas, from);
			expect(wet).toHaveLength(1);
			expect(wet[0]!.w).toBeLessThan(1000);
			expect(wet[0]!.h).toBeLessThan(800);
			expect(clearsOn(rig, l.tailCanvas, from)).not.toContainEqual({
				x: 0,
				y: 0,
				w: 1000,
				h: 800,
			});
			rig.deck.dispose();
		} finally {
			setPredictionEink(false);
		}
	});

	it("clears the transient layers BEFORE the committed flatten, not after", async () => {
		const rig = await mountedRig();
		const l = layersOf(rig);
		const from = rig.doc.clearCounts.rects.length;
		drawStrokeOn(rig);
		const seen = rig.doc.clearCounts.rects.slice(from);
		const wetAt = seen.findIndex((r) => r.el === l.wetCanvas);
		const committedAt = seen.findIndex((r) => r.el === l.committed);
		expect(wetAt).toBeGreaterThanOrEqual(0);
		expect(committedAt).toBeGreaterThanOrEqual(0);
		expect(wetAt).toBeLessThan(committedAt);
		rig.deck.dispose();
	});
});

describe("live reload while sidecar I/O is pending", () => {
	it.each([false, true])("keeps an erased session stroke out of a saved remote copy after a read (failed first: %s)", async (missing) => {
		let next: Promise<ParseResult | null> = Promise.resolve(storedPage("note-1.slides", "stored-1"));
		const rig = makeRig({ load: () => next });
		await Promise.all(rig.deck.inFlightWork());
		drawStrokeOn(rig);
		const disk = { data: rig.scheduled[0]!.page, recovered: false };
		const mine = disk.data.strokes.find((s) => s.id !== "stored-1")!.id;
		let release!: (page: ParseResult | null) => void;
		next = new Promise((resolve) => { release = resolve; });
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.down({ buttons: 32, clientX: 260, clientY: 260 });
		rig.end("pointerup", { buttons: 0, clientX: 260, clientY: 260, timeStamp: 999_999 });
		const erased = !strokesOn(rig, 0).some((s) => s.id === mine);
		release(missing ? null : disk);
		await reload;
		next = Promise.resolve(disk);
		await rig.deck.reloadExternal("note-1.slides");
		expect(erased).toBe(true);
		expect(strokesOn(rig, 0).map((s) => s.id)).toEqual(["stored-1"]);
		expect(rig.scheduled.at(-1)!.page.strokes.map((s) => s.id)).toEqual(["stored-1"]);
		rig.deck.dispose();
	});

	it("waits at teardown when the deck was dirty before its reload began", async () => {
		const { rig, release } = await pendingReloadRig();
		drawStrokeOn(rig);
		const mine = strokesOn(rig, 0).find((s) => s.id !== "stored-1")!.id;
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.deck.dispose();
		const earlyFlush = [...rig.savedNow];
		release(storedPageWith("note-1.slides", ["stored-1", "stored-2"]));
		await reload;
		expect(await settleSlidesInk()).toBe(true);
		expect(earlyFlush).toEqual([]);
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes.map((s) => s.id).sort()).toEqual([mine, "stored-1", "stored-2"].sort());
	});
	async function pendingReloadRig(eraseWhole = true): Promise<{
		rig: Rig;
		release: (page: ParseResult | null) => void;
		reject: (error: Error) => void;
	}> {
		let release!: (page: ParseResult | null) => void;
		let reject!: (error: Error) => void;
		const pending = new Promise<ParseResult | null>((resolve, fail) => {
			release = resolve;
			reject = fail;
		});
		let cold = true;
		const rig = makeRig({ eraseWhole, load: () => cold
			? Promise.resolve(storedPageWith("note-1.slides", ["stored-1"]))
			: pending });
		await Promise.all(rig.deck.inFlightWork());
		cold = false;
		expect(strokesOn(rig, 0).map((s) => s.id)).toEqual(["stored-1"]);
		expect(rig.scheduled).toEqual([]);
		return { rig, release, reject };
	}

	it.each(["draw", "whole erase", "partial erase"] as const)("a %s spanning authoritative adoption cannot later undo remote ink", async mode => {
		const { rig, release } = await pendingReloadRig(mode !== "partial erase");
		if (mode !== "draw") drawStrokeOn(rig);
		const reload = rig.deck.reloadExternal("note-1.slides");
		if (mode === "draw") { rig.down(); rig.move(260, 260); }
		else {
			rig.down({ buttons: 32, clientX: 260, clientY: 260 });
			rig.move(270, 270, { buttons: 32 });
		}
		expect(rig.deck.status().pendingGesture).toBe(true);
		release(storedPageWith("note-1.slides", ["remote-new"]));
		await tick();
		expect(rig.deck.status().pendingGesture).toBe(true);
		rig.end("pointerup", { buttons: 0 });
		await reload;
		const admitted = structuredClone(strokesOn(rig, 0));
		expect(admitted.some(s => s.id === "remote-new")).toBe(true);
		expect(admitted.some(s => s.id === "stored-1")).toBe(false);
		if (mode === "draw") expect(admitted).toHaveLength(2);
		if (mode === "partial erase") expect(admitted.length).toBeGreaterThan(1);
		expect(strokesOn(rig, 0)).toEqual(admitted);
		expect(rig.deck.status().undoLabel).toBeNull();
		expect(rig.deck.run("undo")).toBe(false);
		expect(rig.scheduled.at(-1)!.page.strokes).toEqual(admitted);
		drawStrokeOn(rig);
		expect(rig.deck.run("undo")).toBe(true);
		expect(strokesOn(rig, 0)).toEqual(admitted);
		expect(rig.scheduled.at(-1)!.page.strokes).toEqual(admitted);
		rig.deck.dispose();
	});

	it.each(["missing", "rejected", "damaged", "future"] as const)("a %s reload does not end a live gesture or reset completed history", async outcome => {
		const { rig, release, reject } = await pendingReloadRig();
		drawStrokeOn(rig);
		rig.deck.run("clear-current");
		const priorLabel = rig.deck.status().undoLabel;
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.down(); rig.move(260, 260);
		if (outcome === "rejected") reject(Error("offline"));
		else release(outcome === "missing" ? null : { ...storedPageWith("note-1.slides", ["remote-new"]),
			...(outcome === "damaged" ? { damaged: true } : { futureVersion: 999 }) });
		await reload;
		expect(rig.deck.status().pendingGesture).toBe(true);
		expect(rig.deck.status().undoLabel).toBe(priorLabel);
		rig.move(300, 300); rig.end("pointerup", { buttons: 0 });
		expect(rig.deck.status().undoLabel).toBe("Draw on slide 1");
		expect(strokesOn(rig, 0).some(s => s.id !== "remote-new")).toBe(true);
		rig.deck.dispose();
	});

	it("holds saves until remote ink and a stroke drawn during the read are merged", async () => {
		const { rig, release } = await pendingReloadRig();
		const reload = rig.deck.reloadExternal("note-1.slides");
		drawStrokeOn(rig);
		const mine = strokesOn(rig, 0).find((s) => s.id !== "stored-1")!.id;
		const earlyWrites = [...rig.scheduled, ...rig.savedNow];
		const remote = storedPageWith("note-1.slides", ["stored-1", "stored-2"]);
		remote.data.deck = { width: 1200, height: 900 };
		release(remote);
		expect(await reload).toBe(true);
		expect(earlyWrites).toEqual([]);
		expect(rig.scheduled).toHaveLength(1);
		expect(rig.scheduled[0]!.page.strokes.map((s) => s.id).sort()).toEqual([mine, "stored-1", "stored-2"].sort());
		expect(rig.scheduled[0]!.page.deck).toEqual(remote.data.deck);
		rig.deck.dispose();
	});

	it.each(["missing", "rejected", "damaged"] as const)("retains old ink and a read-window stroke after a %s read", async (outcome) => {
		const { rig, release, reject } = await pendingReloadRig();
		const reload = rig.deck.reloadExternal("note-1.slides");
		drawStrokeOn(rig);
		const mine = strokesOn(rig, 0).find((s) => s.id !== "stored-1")!.id;
		const earlyWrites = [...rig.scheduled, ...rig.savedNow];
		if (outcome === "rejected") reject(new Error("held read failed"));
		else release(outcome === "missing" ? null : { ...storedPage("note-1.slides", "ignored"), damaged: true });
		expect(await reload).toBe(false);
		expect(earlyWrites).toEqual([]);
		expect(strokesOn(rig, 0).map((s) => s.id).sort()).toEqual([mine, "stored-1"].sort());
		if (outcome === "damaged") {
			expect(rig.scheduled).toEqual([]);
			expect(rig.deck.reloadCandidateSidecarId()).toBe("note-1.slides");
		} else {
			expect(rig.scheduled).toHaveLength(1);
			expect(rig.scheduled[0]!.page.strokes).toHaveLength(2);
		}
		rig.deck.dispose();
		if (outcome === "damaged") expect(rig.savedNow).toEqual([]);
	});

	it("refuses a second reload while the first read is pending", async () => {
		const { rig, release } = await pendingReloadRig();
		const first = rig.deck.reloadExternal("note-1.slides");
		const candidate = rig.deck.reloadCandidateSidecarId();
		const second = rig.deck.reloadExternal("note-1.slides");
		const reads = rig.loads.length;
		release(storedPageWith("note-1.slides", ["stored-1", "stored-2"]));
		const answers = await Promise.all([first, second]);
		expect(candidate).toBeNull();
		expect(reads).toBe(2);
		expect(answers).toEqual([true, false]);
		expect(strokesOn(rig, 0).map((s) => s.id).sort()).toEqual(["stored-1", "stored-2"]);
		rig.deck.dispose();
	});

	it("drains a pending reload before teardown saves its last local stroke", async () => {
		const { rig, release } = await pendingReloadRig();
		const reload = rig.deck.reloadExternal("note-1.slides");
		drawStrokeOn(rig);
		const mine = strokesOn(rig, 0).find((s) => s.id !== "stored-1")!.id;
		rig.deck.dispose();
		const earlyWrites = [...rig.scheduled, ...rig.savedNow];
		release(storedPageWith("note-1.slides", ["stored-1", "stored-2"]));
		await reload;
		expect(await settleSlidesInk()).toBe(true);
		expect(earlyWrites).toEqual([]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toHaveLength(1);
		expect(rig.savedNow[0]!.page.strokes.map((s) => s.id).sort()).toEqual([mine, "stored-1", "stored-2"].sort());
	});

	it("does not restore a closed clean deck when its pending reload finishes", async () => {
		const { rig, release } = await pendingReloadRig();
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.deck.dispose();
		release(storedPageWith("note-1.slides", ["stored-1", "stored-2"]));
		expect(await reload).toBe(false);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		expect(strokesOn(rig, 0)).toEqual([]);
	});

	it("applies the future-version lock before any read-window stroke can be saved", async () => {
		const { rig, release } = await pendingReloadRig();
		const reload = rig.deck.reloadExternal("note-1.slides");
		drawStrokeOn(rig);
		const mine = strokesOn(rig, 0).find((s) => s.id !== "stored-1")!.id;
		release({ ...storedPageWith("note-1.slides", ["stored-1", "stored-2"]), futureVersion: 99 });
		expect(await reload).toBe(true);
		expect(strokesOn(rig, 0).map((s) => s.id).sort()).toEqual([mine, "stored-1", "stored-2"].sort());
		expect(rig.scheduled).toEqual([]);
		rig.deck.dispose();
		expect(rig.savedNow).toEqual([]);
	});

	it.each([false, true])("keeps an erase made during a pending read (failed read: %s)", async (missing) => {
		const { rig, release } = await pendingReloadRig();
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.down({ buttons: 32, clientX: 20.5, clientY: 25.5 });
		rig.end("pointerup", { buttons: 0, clientX: 20.5, clientY: 25.5, timeStamp: 999_999 });
		const erased = strokesOn(rig, 0).every((s) => s.id !== "stored-1");
		release(missing ? null : storedPageWith("note-1.slides", ["stored-1", "stored-2"]));
		await reload;
		expect(erased).toBe(true);
		expect(strokesOn(rig, 0).some((s) => s.id === "stored-1")).toBe(false);
		expect(rig.scheduled).toHaveLength(1);
		expect(rig.scheduled[0]!.page.strokes.map((s) => s.id)).toEqual(missing ? [] : ["stored-2"]);
		if (!missing) {
			expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
			expect(strokesOn(rig, 0).map((s) => s.id)).toEqual(["stored-2"]);
		}
		rig.deck.dispose();
	});

	it.each(["whole erase", "partial erase"] as const)("a %s made after the read lands, before the lift, stays erased", async (mode) => {
		const withLine = (ids: string[]): ParseResult => {
			const page = storedPageWith("note-1.slides", ids);
			const long = page.data.strokes[0]!;
			long.points = Array.from({ length: 13 }, (_, i) => ({ x: 100 + i * 50, y: 100, pressure: 0.5, t: i * 10 }));
			long.bbox = { x: 100, y: 100, width: 600, height: 0 };
			return page;
		};
		let release!: (page: ParseResult | null) => void;
		const pending = new Promise<ParseResult | null>((resolve) => { release = resolve; });
		let cold = true;
		const rig = makeRig({ eraseWhole: mode === "whole erase", load: () => cold
			? Promise.resolve(withLine(["stored-1"]))
			: pending });
		await Promise.all(rig.deck.inFlightWork());
		cold = false;
		expect(strokesOn(rig, 0).map((s) => s.id)).toEqual(["stored-1"]);
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.down({ buttons: 32, clientX: 260, clientY: 260 });
		rig.move(270, 270, { buttons: 32 });
		expect(strokesOn(rig, 0).map((s) => s.id)).toEqual(["stored-1"]);
		release(withLine(["stored-1", "stored-2"]));
		await tick();
		expect(rig.deck.status().pendingGesture).toBe(true);
		expect((rig.deck as unknown as { reloadAfterStroke: unknown }).reloadAfterStroke).not.toBeNull();
		rig.move(220, 75, { buttons: 32 });
		const onScreen = strokesOn(rig, 0);
		expect(onScreen.some((s) => s.id === "stored-1")).toBe(false);
		if (mode === "partial erase") expect(onScreen.length).toBeGreaterThan(0);
		rig.end("pointerup", { buttons: 0 });
		await reload;
		const ids = strokesOn(rig, 0).map((s) => s.id);
		expect(ids).not.toContain("stored-1");
		expect(ids).toContain("stored-2");
		const saved = rig.scheduled.at(-1)!.page.strokes.map((s) => s.id);
		expect(saved).not.toContain("stored-1");
		expect(saved).toContain("stored-2");
		rig.deck.dispose();
	});
});
describe("the measured presenter comment grammar", () => {
	it("keeps literal comments inside code across a paragraph's soft breaks", () => {
		const code = "`code\n%%literal%%\nend`";
		expect(splitSlideSections(code + "\n\n---\n\nnext")[0]).toContain(code);
	});

	it("strips a valid HTML comment across soft breaks without crossing a paragraph boundary", () => {
		const sections = splitSlideSections("visible <!-- hidden\nend -->\n\n---\n\nnext");
		expect(sections).toHaveLength(2);
		expect(sections[0]).not.toContain("hidden");
		expect(noteMatchesDeck(sections, ["visible", "next"])).toBe(true);
		const broken = splitSlideSections("visible <!-- hidden\n\n---\n\nend -->\n\nnext");
		expect(broken).toHaveLength(2);
		expect(broken[0]).toContain("hidden");
	});
	const corpus = [
  {
    "name": "obsidianBlock",
    "source": "# one\n\n%%\n---\n%%\n\n# two\n\n---\n\n# three",
    "count": 2
  },
  {
    "name": "htmlBlock",
    "source": "# one\n\n<!--\n---\n-->\n\n# two\n\n---\n\n# three",
    "count": 2
  },
  {
    "name": "commentOnly",
    "source": "%%\nhidden\n%%\n\n---\n\n# shown",
    "count": 2
  },
  {
    "name": "inlineComment",
    "source": "%%rel%%# Slide one\n\n---\n\n# two",
    "count": 2
  },
  {
    "name": "inlineCode",
    "source": "`%%literal%%`\n\n---\n\n# two",
    "count": 2
  },
  {
    "name": "normal",
    "source": "# one\n\n---\n\n# two",
    "count": 2
  },
  {
    "name": "existingDecision",
    "source": "# one\n\n%%hidden\n\n---\n\nstill hidden%%\n\n# two\n",
    "count": 1
  },
  {
    "name": "commentTitle",
    "source": "%%hidden%%\n---\n# shown",
    "count": 1
  },
  {
    "name": "inlineMultiline",
    "source": "# one\n\nvisible %%hidden\n---\nend%%\n\n# two",
    "count": 1
  },
  {
    "name": "unclosedInline",
    "source": "# one %%unfinished\n\n---\n\n# two",
    "count": 2
  },
  {
    "name": "unclosedBlock",
    "source": "# one\n\n%%unfinished\n\n---\n\n# two",
    "count": 1
  },
  {
    "name": "htmlNormalBlock",
    "source": "# one\n\n<!-- hidden\n\n---\n\nstill hidden -->\n\n# two",
    "count": 1
  }
];
	it.each(corpus)("matches the presenter slide count for $name", ({ source, count }) => {
		expect(splitSlideSections(source)).toHaveLength(count);
		expect(sectionHashes(source)).toHaveLength(count);
	});

	it.each([
		"`%%literal%%`",
		"``code ` %%literal%%``",
		"\\%%literal%%",
		"    %%literal%%",
		"# one %%unfinished",
		"%%one%two",
	])("preserves code, escapes, and literal percent text: %s", (line) => {
		expect(splitSlideSections(line + "\n\n---\n\n# next")[0]).toContain(line);
	});

	it("does not turn a hidden inline prefix into a structural rule", () => {
		expect(splitSlideSections("%%hidden%%---\n\nnext")).toHaveLength(1);
	});

	it.each([
		{ source: "# one\n\n%%hidden\n\n---\n\nend%%\n\n# two", deck: ["one two"] },
		{ source: "%%\nhidden\n%%\n\n---\n\n# shown", deck: ["", "shown"] },
		{ source: "# one %%unfinished\n\n---\n\n# two", deck: ["one %%unfinished", "two"] },
	])("saves a matched presentation for $source", async ({ source, deck }) => {
		expect(noteMatchesDeck(splitSlideSections(source), deck)).toBe(true);
		const rig = makeRig({ source, sections: deck.length, sectionText: (i) => deck[i]! });
		await Promise.all(rig.deck.inFlightWork());
		drawStrokeOn(rig);
		expect(rig.scheduled).toHaveLength(1);
		expect(rig.scheduled[0]!.page.strokes).toHaveLength(1);
		expect(rig.notices).toEqual([]);
		rig.deck.dispose();
	});

	it("still refuses a different note after comment normalization", async () => {
		const rig = makeRig({ source: "# one\n\n%%hidden\n---\nend%%", sections: 1, sectionText: () => "a different note" });
		await Promise.all(rig.deck.inFlightWork());
		drawStrokeOn(rig);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		expect(rig.notices).toHaveLength(1);
		rig.deck.dispose();
	});
});
describe("reloadSlidesExternal: the wrapper, not the delegate", () => {
	function mountDeck(disk: () => Promise<ParseResult | null>): void {
		const doc = new FakeDoc();
		const win = new FakeWin();
		doc.defaultView = win;
		const container = new FakeEl("div", doc);
		const reveal = new FakeEl("div", doc);
		const slides = new FakeEl("div", doc);
		reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
		reveal.clientWidth = 1000;
		reveal.clientHeight = 800;
		slides.rect = { left: 20, top: 25, width: 480, height: 350 };
		slides.clientWidth = 960;
		slides.clientHeight = 700;
		const section = new FakeEl("section", doc);
		section.textContent = "slide 0";
		section.classes.add("present");
		slides.children.push(section);
		(container as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".reveal" ? reveal : null;
		(reveal as unknown as { querySelector: (sel: string) => FakeEl | null }).querySelector = (sel) =>
			sel === ".slides" ? slides : null;
		(container as unknown as { isConnected: boolean }).isConnected = true;
		(doc as unknown as { body: { querySelector: (sel: string) => FakeEl | null } }).body = {
			querySelector: (sel: string) => (sel === ":scope > .slides-container" ? container : null),
		};
		(globalThis as { MutationObserver?: unknown }).MutationObserver = class {
			observe(): void {
			}
			disconnect(): void {
			}
		};
		(globalThis as { document?: unknown }).document = doc;
		const host: SlidesInkHost = {
			activeFilePath: () => "Deck.md",
			readSource: async () => "slide 0",
			readPageId: () => "note-1",
			claimId: async (_path, proposed) => ({ pageId: proposed }),
			newPageId: () => "note-1",
			loadSidecar: disk,
			scheduleSidecar: () => undefined,
			saveSidecarNow: async () => undefined,
			nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
			eraserRadiusPx: () => 12,
			eraseWholeStrokes: () => true,
			notify: () => undefined,
			buildId: TEST_BUILD_ID,
		};
		setSlidesInk(true, host);
	}

	afterEach(() => {
		setSlidesInk(false);
		delete (globalThis as { document?: unknown }).document;
		delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
	});

	it("answers false, and does not throw, when no deck is live", async () => {
		expect(await reloadSlidesExternal("note-1.slides")).toBe(false);
	});

	it("reaches the deck the MODULE holds", async () => {
		let disk = storedPageWith("note-1.slides", ["stored-1"]);
		mountDeck(async () => disk);
		await tick();
		disk = storedPageWith("note-1.slides", ["stored-1", "stored-2"]);
		expect(await reloadSlidesExternal("note-1.slides")).toBe(true);
	});

	it("re-reads the singleton per call instead of capturing one deck", async () => {
		let disk = storedPageWith("note-1.slides", ["stored-1"]);
		mountDeck(async () => disk);
		await tick();
		expect(await reloadSlidesExternal("note-1.slides")).toBe(false);

		setSlidesInk(false);
		expect(await reloadSlidesExternal("note-1.slides")).toBe(false);

		disk = storedPageWith("note-1.slides", ["stored-1"]);
		mountDeck(async () => disk);
		await tick();
		disk = storedPageWith("note-1.slides", ["stored-1", "stored-2"]);
		expect(
			await reloadSlidesExternal("note-1.slides"),
			"a wrapper holding the disposed deck would answer for it, or throw"
		).toBe(true);
	});
});

describe("CX7 live sidecar reload regressions", () => {
	it.each([false, true])("remote add plus erase respects saved ownership, pending=%s", async pending => {
		let disk = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => structuredClone(disk), sidecarPending: () => pending });
		await tick();
		drawStrokeOn(rig);
		const mine = rig.scheduled.at(-1)!.page.strokes.find(s => s.id !== "stored-1")!.id;
		disk = storedPageWith("note-1.slides", ["stored-1", "remote-new"]);
		await rig.deck.reloadExternal("note-1.slides");
		rig.deck.dispose();
		const ids = rig.savedNow.at(-1)!.page.strokes.map(s => s.id);
		expect(ids).toContain("remote-new");
		expect(ids.includes(mine), "only unsaved local ink survives remote absence").toBe(pending);
	});
	it("first external reload respects erase of an already saved local stroke", async () => {
		let disk = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => structuredClone(disk), sidecarPending: () => false });
		await tick();
		drawStrokeOn(rig);
		const persisted = rig.scheduled.at(-1)!;
		expect(persisted.id).toBe("note-1.slides");
		expect(persisted.page.strokes).toHaveLength(2);
		disk = { data: structuredClone(persisted.page), recovered: false };
		const mine = disk.data.strokes.find(s => s.id !== "stored-1")!.id;
		disk.data.strokes = disk.data.strokes.filter(s => s.id !== mine);
		await rig.deck.reloadExternal("note-1.slides");
		rig.deck.dispose();
		expect(rig.savedNow.at(-1)!.page.strokes.map(s => s.id)).toEqual(["stored-1"]);
	});

	it("removes a locally drawn stroke after it was saved and another device erased it", async () => {
		let disk: ParseResult | null = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => disk });
		await tick();
		drawStrokeOn(rig);
		const mine = strokesOn(rig, 0).find(s => s.id !== "stored-1")!.id;
		disk = storedPageWith("note-1.slides", ["stored-1", mine]);
		await rig.deck.reloadExternal("note-1.slides");
		expect(strokesOn(rig, 0).map(s => s.id)).toContain(mine);
		disk = storedPageWith("note-1.slides", ["stored-1"]);
		await rig.deck.reloadExternal("note-1.slides");
		expect(strokesOn(rig, 0).map(s => s.id)).toEqual(["stored-1"]);
		rig.deck.dispose();
		expect(rig.savedNow.at(-1)?.page.strokes.map(s => s.id)).toEqual(["stored-1"]);
	});

	it("keeps a damaged live reload retryable and saves after a good retry", async () => {
		let disk: ParseResult | null = storedPageWith("note-1.slides", ["stored-1"]);
		const rig = makeRig({ load: async () => disk });
		await tick();
		disk = { ...storedPageWith("note-1.slides", ["ignored"]), damaged: true };
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(false);
		expect(strokesOn(rig, 0).map(s => s.id)).toEqual(["stored-1"]);
		disk = storedPageWith("note-1.slides", ["stored-1", "stored-2"]);
		expect(rig.deck.reloadCandidateSidecarId()).toBe("note-1.slides");
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(true);
		drawStrokeOn(rig);
		expect(rig.scheduled.at(-1)?.page.strokes).toHaveLength(3);
		rig.deck.dispose();
	});

	it("lets a pen stroke finish when a pending live read returns", async () => {
		let release!: (result: ParseResult | null) => void;
		let cold = true;
		const rig = makeRig({ load: () => cold
			? Promise.resolve(storedPageWith("note-1.slides", ["stored-1"]))
			: new Promise(resolve => { release = resolve; }) });
		await tick();
		cold = false;
		const reload = rig.deck.reloadExternal("note-1.slides");
		rig.down();
		rig.move(260, 260);
		release(storedPageWith("note-1.slides", ["stored-1", "remote-new"]));
		await tick();
		expect(rig.deck.status().pendingGesture).toBe(true);
		rig.move(300, 300);
		rig.end("pointerup");
		await reload;
		const ids = strokesOn(rig, 0).map(s => s.id);
		expect(ids).toContain("remote-new");
		expect(ids).toHaveLength(3);
		rig.deck.dispose();
	});
});

describe("CX7 slide content hit targets", () => {
	const root = { tagName: "DIV", parentElement: null } as unknown as HTMLElement;
	const node = (tagName: string, parentElement: HTMLElement, classes: string[] = []): HTMLElement => ({
		tagName,
		parentElement,
		getAttribute: () => null,
		isContentEditable: false,
		classList: { contains: (name: string) => classes.includes(name) },
	} as unknown as HTMLElement);

	it.each(["A", "INPUT", "BUTTON"])("lets a pen start on slide content %s", tag => {
		const section = node("SECTION", root);
		expect(isSlidesControl(node(tag, section), root)).toBe(false);
	});

	it("still leaves Reveal navigation and the close control interactive", () => {
		const nav = node("DIV", root, ["controls"]);
		expect(isSlidesControl(node("BUTTON", nav), root)).toBe(true);
		expect(isSlidesControl(node("BUTTON", root, ["slides-close-btn"]), root)).toBe(true);
	});
});

describe("CX7 slide identity regressions", () => {
  it.each([false, true])("94: ink drawn during cold load keeps C identity after B is restored, replay=%s", async replay => {
    const original = storedPageWith("note-1.slides", ["a-ink", "b-ink", "c-ink"]);
    original.data.slides = ["A", "B", "C"].map((s,index) => ({index,hash:sectionHash(s)}));
    original.data.strokes.forEach((s,i) => {s.page = pageOfSlide(i);});
    let release!: (value: ParseResult) => void;
    const shortened = makeRig({ sections:2, source:"A\n\n---\n\nC", sectionText:i => ["A","C"][i]!, load: () => new Promise(resolve => { release = resolve; }) });
    await tick();
    shortened.slides.children[0]!.classes.delete("present");
    shortened.slides.children[1]!.classes.add("present");
    shortened.reveal.dispatch({type:"slidechanged"});
    expect(shortened.deck.status().index).toBe(1);
    drawStrokeOn(shortened);
    const mine = strokesOn(shortened,1).find(s => !["a-ink","b-ink","c-ink"].includes(s.id))!.id;
    release(structuredClone(original));
    await tick();
    if (replay) {
      expect(shortened.deck.run('undo')).toBe(true);
      expect(shortened.deck.run('redo')).toBe(true);
    }
    shortened.deck.dispose();
    const saved = shortened.savedNow.at(-1)!.page;
    expect(saved.strokes.map(s=>s.id)).toContain(mine);
    const restored = makeRig({ sections:3,source:"A\n\n---\n\nB\n\n---\n\nC",sectionText:i => ["A","B","C"][i]!,load:async()=>({data:structuredClone(saved),recovered:false}) });
    await tick();
    const result = {b:strokesOn(restored,1).map(s=>s.id),c:strokesOn(restored,2).map(s=>s.id)};
    restored.deck.dispose();
    expect(result, "new C ink must not acquire B identity").toEqual({b:["b-ink"],c:[mine,"c-ink"]});
  });

	it("new ink on surviving C stays with C after B is restored", async () => {
		const original = storedPageWith("note-1.slides", ["a-ink", "b-ink", "c-ink"]);
		original.data.slides = ["A", "B", "C"].map((s, index) => ({ index, hash: sectionHash(s) }));
		original.data.strokes.forEach((s, i) => { s.page = pageOfSlide(i); });
		const shortened = makeRig({
			sections: 2, source: "A\n\n---\n\nC", sectionText: i => ["A", "C"][i]!,
			load: async () => structuredClone(original),
		});
		await tick();
		shortened.slides.children[0]!.classes.delete("present");
		shortened.slides.children[1]!.classes.add("present");
		shortened.reveal.dispatch({ type: "slidechanged" });
		expect(shortened.deck.status().index).toBe(1);
		drawStrokeOn(shortened);
		const mine = strokesOn(shortened, 1).find(s => !["a-ink", "b-ink", "c-ink"].includes(s.id))!.id;
		shortened.deck.dispose();
		const saved = shortened.savedNow.at(-1)!.page;
		expect(saved.strokes.map(s => s.id)).toContain(mine);
		const restored = makeRig({
			sections: 3, source: "A\n\n---\n\nB\n\n---\n\nC", sectionText: i => ["A", "B", "C"][i]!,
			load: async () => ({ data: structuredClone(saved), recovered: false }),
		});
		await tick();
		const result = { b: strokesOn(restored, 1).map(s => s.id), c: strokesOn(restored, 2).map(s => s.id) };
		restored.deck.dispose();
		expect(result).toEqual({ b: ["b-ink"], c: ["c-ink", mine] });
	});

	it("splits after a list continuation", () => {
		const list = "- point one\n  second line\n---\n# Slide two\n";
		expect(splitSlideSections(list)).toHaveLength(2);
	});

	it("keeps an HTML line over a rule together", () => {
		const html = '# One\n<img src="a.png">\n---\n# Two\n';
		expect(splitSlideSections(html)).toHaveLength(1);
	});

	it("does not move surviving ink into an unmatched deleted slide's reserved slot", () => {
		const [a, b, c] = ["A", "B", "C"].map(sectionHash);
		const stored = [{ index: 0, hash: a! }, { index: 1, hash: b! }, { index: 2, hash: c! }];
		const moved = remapSlides(stored, [a!, c!]);
		expect(moved.has(2)).toBe(false);
		expect(moved.has(1)).toBe(false);
	});

	it("keeps the deleted slide's hash and ink through a close and restore", async () => {
		const [a, b, c] = ["A", "B", "C"].map(sectionHash);
		const original = storedPageWith("note-1.slides", ["a-ink", "b-ink", "c-ink"]);
		original.data.slides = [{ index: 0, hash: a! }, { index: 1, hash: b! }, { index: 2, hash: c! }];
		original.data.strokes.forEach((stroke, i) => { stroke.page = pageOfSlide(i); });
		const shortened = makeRig({
			sections: 2, source: "A\n\n---\n\nC", sectionText: i => ["A", "C"][i]!,
			load: async () => original,
		});
		await tick();
		shortened.deck.dispose();
		const saved = shortened.savedNow.at(-1)?.page ?? shortened.scheduled.at(-1)?.page;
		expect(saved?.slides).toEqual(original.data.slides);
		expect(saved?.strokes.map(s => [s.id, s.page])).toEqual(original.data.strokes.map(s => [s.id, s.page]));
		const restored = makeRig({
			sections: 3, source: "A\n\n---\n\nB\n\n---\n\nC", sectionText: i => ["A", "B", "C"][i]!,
			load: async () => ({ data: saved!, recovered: false }),
		});
		await tick();
		expect(strokesOn(restored, 1).map(s => s.id)).toEqual(["b-ink"]);
		expect(strokesOn(restored, 2).map(s => s.id)).toEqual(["c-ink"]);
		restored.deck.dispose();
	});
});

describe("CX7 presented note selection", () => {
	const shown = "slide 0\n\n---\n\nslide 1";
	const other = "unrelated zero\n\n---\n\nunrelated one";
	const sources = (matchA: boolean, matchB: boolean) => (path: string): string | null =>
		path === "A.md" ? (matchA ? shown : other) :
		path === "B.md" ? (matchB ? shown : other) : null;
	const ids = (path: string) => path === "A.md" ? "a-id" : "b-id";

	it("saves a right-clicked B presentation to B while A is active", async () => {
		const rig = makeRig({ candidatePaths: ["B.md", "A.md"], sourceForPath: sources(false, true), pageIdForPath: ids });
		await tick();
		expect(rig.loads).toEqual(["b-id.slides"]);
		expect(rig.reads).toEqual(["B.md"]);
		drawStrokeOn(rig);
		expect(rig.scheduled.at(-1)?.id).toBe("b-id.slides");
		expect(rig.claims).not.toContain("A.md");
		rig.deck.dispose();
	});

	it("uses active A when it matches the deck and B is only another open note", async () => {
		const rig = makeRig({ candidatePaths: ["A.md", "B.md"], sourceForPath: sources(true, false), pageIdForPath: ids });
		await tick();
		expect(rig.loads).toEqual(["a-id.slides"]);
		drawStrokeOn(rig);
		expect(rig.scheduled.at(-1)?.id).toBe("a-id.slides");
		rig.deck.dispose();
	});

	it("ignores an expired menu choice so the matching active note is used", async () => {
		const rig = makeRig({ candidatePaths: ["A.md", "B.md"], sourceForPath: sources(true, true), pageIdForPath: ids });
		await tick();
		drawStrokeOn(rig);
		expect(rig.scheduled.at(-1)?.id).toBe("a-id.slides");
		expect(mainSrc).toContain("RECYCLE_GRACE_MS");
		rig.deck.dispose();
	});

	it("keeps ink in memory and writes nothing if no candidate matches", async () => {
		const rig = makeRig({ candidatePaths: ["A.md", "B.md"], sourceForPath: sources(false, false), pageIdForPath: ids });
		await tick();
		drawStrokeOn(rig);
		rig.deck.dispose();
		expect(rig.loads).toEqual([]);
		expect(rig.claims).toEqual([]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
	});

	it("prefers the fresh menu choice when two notes have identical slide text", async () => {
		const rig = makeRig({ candidatePaths: ["B.md", "A.md"], sourceForPath: sources(true, true), pageIdForPath: ids });
		await tick();
		drawStrokeOn(rig);
		expect(rig.scheduled.at(-1)?.id).toBe("b-id.slides");
		expect(rig.reads).toEqual(["B.md"]);
		rig.deck.dispose();
	});
});


describe("presentation actions own the deck history", () => {
	const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
	const last = (rig: Rig) => rig.scheduled.at(-1)?.page.strokes ?? [];
	const navigate = (rig: Rig, index: number) => {
		rig.slides.children.forEach((s, i) => i === index ? s.classes.add("present") : s.classes.delete("present"));
		rig.reveal.dispatch({ type: "slidechanged" });
	};

	it("registered current clear and undo preserve the other slide and exact ink", async () => {
		const rig = makeRig(); await settle();
		drawStrokeOn(rig);
		navigate(rig, 1); drawStrokeOn(rig);
		const before = structuredClone(last(rig));
		const commands = presentationCommands(() => rig.deck, (deck, action) => { deck.run(action); });
		const clear = commands.find(c => c.id === "slides-clear-current")!;
		expect(clear.checkCallback(true)).toBe(true);
		expect(last(rig)).toEqual(before);
		expect(clear.checkCallback(false)).toBe(true);
		expect(last(rig)).toEqual(before.filter(s => s.page === 1));
		expect(rig.deck.run("undo")).toBe(true);
		expect(last(rig)).toEqual(before);
		expect(rig.deck.status().index).toBe(1);
		expect(rig.scheduled.every(s => s.id === "note-1.slides" && s.page.surface === "slides")).toBe(true);
		expect(rig.claims).toEqual([]);
		rig.deck.dispose();
	});

	it("all clear includes retained unmatched ink and is one undoable operation", async () => {
		const stored = storedPage("note-1.slides", "remote");
		stored.data.strokes.push({ ...stored.data.strokes[0]!, id: "unmatched", page: 42 });
		const rig = makeRig({ load: async () => stored }); await settle();
		drawStrokeOn(rig); const before = structuredClone(last(rig));
		expect(rig.deck.status().totalCount).toBe(3);
		expect(rig.deck.run("clear-all")).toBe(true); expect(last(rig)).toEqual([]);
		expect(rig.deck.run("clear-all")).toBe(false);
		expect(rig.deck.run("undo")).toBe(true); expect(last(rig)).toEqual(before);
		expect(rig.deck.run("redo")).toBe(true); expect(last(rig)).toEqual([]);
		rig.deck.dispose();
	});

	it.each([true, false])("draw, erase (whole=%s), clear share chronological history", async eraseWhole => {
		const rig = makeRig({ eraseWhole }); await settle(); drawStrokeOn(rig);
		const drawn = structuredClone(last(rig));
		rig.down({ buttons: 32, clientX: 260, clientY: 260 });
		rig.move(270, 270, { buttons: 32 });
		rig.end("pointerup", { buttons: 0, timeStamp: 10000 });
		const erased = structuredClone(last(rig));
		expect(erased).not.toEqual(drawn);
		expect(rig.deck.status().undoLabel).toBe("Erase on slide 1");
		if (erased.length) { expect(rig.deck.run("clear-current")).toBe(true); rig.deck.run("undo"); expect(last(rig)).toEqual(erased); }
		expect(rig.deck.run("undo")).toBe(true); expect(last(rig)).toEqual(drawn);
		expect(rig.deck.run("undo")).toBe(true); expect(last(rig)).toEqual([]);
		rig.deck.dispose();
	});

	it("finishes live ink on its original slide before clear, with two undo steps", async () => {
		const rig = makeRig(); await settle();
		rig.down(); rig.move(260, 260);
		expect(rig.deck.run("clear-current")).toBe(true); expect(last(rig)).toEqual([]);
		expect(rig.deck.run("undo")).toBe(true); expect(last(rig)).toHaveLength(1);
		expect(last(rig)[0]!.page).toBe(1);
		expect(rig.deck.run("undo")).toBe(true); expect(last(rig)).toEqual([]);
		rig.deck.dispose();
	});

	it("initial adoption rebases local history without removing remote ink on undo", async () => {
		let release!: (p: ParseResult) => void;
		const rig = makeRig({ load: () => new Promise(r => { release = r; }) });
		await settle(); drawStrokeOn(rig);
		expect(rig.deck.run("undo")).toBe(false);
		release(storedPage("note-1.slides", "remote")); await settle();
		expect(rig.deck.run("undo")).toBe(true);
		expect(last(rig).map(s => s.id)).toEqual(["remote"]);
		expect(rig.deck.run("redo")).toBe(true); expect(last(rig)).toHaveLength(2);
		rig.deck.dispose();
	});

	it("successful adoption resets history; failed reads and mere availability checks do not", async () => {
		let response: ParseResult | null = null;
		let fail = false;
		const rig = makeRig({ load: async () => { if (fail) throw Error("offline"); return response; } });
		await settle(); drawStrokeOn(rig);
		const label = rig.deck.status().undoLabel;
		rig.deck.reloadCandidateSidecarId(); expect(rig.deck.status().undoLabel).toBe(label);
		fail = true; await rig.deck.reloadExternal("note-1.slides"); expect(rig.deck.status().undoLabel).toBe(label);
		fail = false; response = storedPage("note-1.slides", "remote");
		await rig.deck.reloadExternal("note-1.slides");
		expect(rig.deck.status().undoLabel).toBeNull(); expect(rig.deck.run("undo")).toBe(false);
		rig.deck.dispose();
	});

	it("callbacks re-resolve on execution and retired deck actions cannot touch a successor", async () => {
		const rig = makeRig(); await settle(); drawStrokeOn(rig);
		let target: SlidesDeck | null = rig.deck;
		const commands = presentationCommands(() => target, (deck, action) => { deck.run(action); });
		const clear = commands.find(c => c.id === "slides-clear-current")!;
		expect(clear.checkCallback(true)).toBe(true);
		target = null;
		expect(clear.checkCallback(false)).toBe(false); expect(last(rig)).toHaveLength(1);
		const retained = rig.deck;
		rig.deck.dispose();
		const successor = makeRig(); await settle(); drawStrokeOn(successor);
		expect(retained.run("clear-all")).toBe(false); expect(last(successor)).toHaveLength(1);
		successor.deck.dispose();
	});

	it("future and damaged data keep new mutation actions disabled", async () => {
		for (const flag of ["futureVersion", "damaged"] as const) {
			const page = storedPage("note-1.slides", "remote");
			if (flag === "futureVersion") page.futureVersion = 999; else page.damaged = true;
			const rig = makeRig({ load: async () => page }); await settle(); drawStrokeOn(rig);
			expect(rig.deck.run("clear-all")).toBe(false); expect(rig.deck.run("undo")).toBe(false);
			expect(rig.scheduled).toEqual([]); rig.deck.dispose();
		}
	});
});

describe("a first ink read that throws is held, not reported as damage", () => {
	const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
	const DAMAGE_TEXT = "Handwriting: this presentation's ink file could not be read, so new ink is not being saved.";
	const TRANSIENT_TEXT =
		"Handwriting: this presentation's ink file could not be read yet. New ink on it is not saved until it loads.";
	const HEAL_TEXT =
		"Handwriting: this presentation's ink file is readable again. The saved ink is restored and saving is back on.";
	const GONE_TEXT =
		"Handwriting: this presentation's ink file is gone. The presentation starts fresh, and saving is back on.";
	const thrown = (id: string): ParseResult =>
		({ data: emptyPage(id), recovered: true, damaged: true, transient: true, problem: "EIO" }) as ParseResult;
	const damaged = (id: string): ParseResult =>
		({ data: emptyPage(id), recovered: true, damaged: true, problem: "bad json" }) as ParseResult;

	it("ink drawn while held is saved with the stored ink once a read succeeds, and stays undoable", async () => {
		const answers = [thrown("note-1.slides"), storedPage("note-1.slides", "stored")];
		const rig = makeRig({ load: async () => answers.shift() ?? null });
		await settle();
		expect(rig.notices).toEqual([]);
		drawStrokeOn(rig);
		expect(rig.notices, "a stroke on a held deck is told at once that it is not saved yet").toEqual([TRANSIENT_TEXT]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
		expect(rig.deck.status().mutable, "undo and clear are refused while the file is unread").toBe(false);
		expect(await rig.deck.reloadExternal("note-1.slides")).toBe(true);
		expect(rig.notices, "the reader who was told hears that saving is back").toEqual([TRANSIENT_TEXT, HEAL_TEXT]);
		expect(rig.scheduled).toHaveLength(1);
		const saved = rig.scheduled[0]!.page.strokes.map(s => s.id);
		expect(saved).toContain("stored");
		expect(saved).toHaveLength(2);
		expect(rig.deck.status().mutable, "the actions are back once the file is read").toBe(true);
		expect(rig.deck.status().undoLabel, "the stroke drawn while held can still be undone").not.toBeNull();
		rig.deck.dispose();
	});

	it("a retry that reads real damage still reports it and locks", async () => {
		const answers = [thrown("note-1.slides"), damaged("note-1.slides")];
		const rig = makeRig({ load: async () => answers.shift() ?? null });
		await settle();
		expect(rig.notices).toEqual([]);
		await rig.deck.reloadExternal("note-1.slides");
		expect(rig.notices).toEqual([DAMAGE_TEXT]);
		expect(rig.deck.reloadCandidateSidecarId()).toBeNull();
		drawStrokeOn(rig);
		expect(rig.scheduled).toEqual([]);
		rig.deck.dispose();
	});

	it("ink drawn while the first read was in flight is told when that read throws, and closing does not repeat it", async () => {
		let release: ((result: ParseResult) => void) | null = null;
		const rig = makeRig({ load: () => new Promise<ParseResult | null>((resolve) => { release = resolve; }) });
		await settle();
		drawStrokeOn(rig);
		expect(release, "premise: the first read is still in flight").not.toBeNull();
		expect(rig.notices, "nothing is said while the read is in flight").toEqual([]);
		release!(thrown("note-1.slides"));
		await settle();
		expect((rig.deck as unknown as { totalStrokes(): number }).totalStrokes(), "premise: the stroke is held").toBe(1);
		expect(rig.notices, "the held stroke is told as soon as the read throws").toEqual([TRANSIENT_TEXT]);
		rig.deck.dispose();
		expect(rig.notices, "closing with the ink held does not repeat it").toEqual([TRANSIENT_TEXT]);
		expect(rig.scheduled).toEqual([]);
		expect(rig.savedNow).toEqual([]);
	});

	it("closing a held deck with no ink drawn says nothing", async () => {
		const rig = makeRig({ load: async (id) => thrown(id) });
		await settle();
		rig.deck.dispose();
		expect(rig.notices).toEqual([]);
	});

	it("a held deck whose ink file is gone on the retry starts fresh, says so once, and saves the ink drawn while held", async () => {
		const answers: Array<ParseResult | null> = [thrown("note-1.slides"), null];
		const rig = makeRig({ load: async () => (answers.length > 0 ? answers.shift()! : null) });
		await settle();
		drawStrokeOn(rig);
		expect(rig.notices, "premise: the held stroke was told").toEqual([TRANSIENT_TEXT]);
		expect(rig.scheduled, "premise: nothing saved while held").toEqual([]);
		await rig.deck.reloadExternal("note-1.slides");
		expect(rig.notices, "the reader who was told hears the file is gone and saving is back").toEqual([
			TRANSIENT_TEXT,
			GONE_TEXT,
		]);
		expect(rig.scheduled, "the stroke drawn while held is saved").toHaveLength(1);
		expect(rig.scheduled[0]!.page.strokes).toHaveLength(1);
		expect(rig.deck.status().mutable, "the actions are back").toBe(true);
		expect(rig.deck.reloadCandidateSidecarId(), "the deck stays on the poll").toBe("note-1.slides");
		rig.deck.dispose();
	});

	it("a held deck nobody was told about heals quietly when its ink file is gone, and saves as normal", async () => {
		const answers: Array<ParseResult | null> = [thrown("note-1.slides"), null];
		const rig = makeRig({ load: async () => (answers.length > 0 ? answers.shift()! : null) });
		await settle();
		await rig.deck.reloadExternal("note-1.slides");
		expect(rig.notices, "a lock the reader never heard of lifts as quietly as it came").toEqual([]);
		expect(rig.deck.status().mutable, "the actions are back").toBe(true);
		drawStrokeOn(rig);
		expect(rig.notices, "a stroke after the heal is not told it is held").toEqual([]);
		expect(rig.scheduled, "the stroke is saved").toHaveLength(1);
		rig.deck.dispose();
	});

	it("a first read of real damage is unchanged: one notice, locked, off the poll", async () => {
		const rig = makeRig({ load: async (id) => damaged(id) });
		await settle();
		expect(rig.notices).toEqual([DAMAGE_TEXT]);
		expect(rig.deck.reloadCandidateSidecarId()).toBeNull();
		drawStrokeOn(rig);
		expect(rig.scheduled).toEqual([]);
		rig.deck.dispose();
	});
});

describe("a mouse release the deck never hears", () => {
	afterEach(() => setMouseInk(false));

	it("control: a mouse stroke whose release IS heard commits one stroke", () => {
		setMouseInk(true);
		const rig = makeRig();
		rig.down({ pointerType: "mouse" });
		rig.move(260, 260, { pointerType: "mouse" });
		rig.move(300, 300, { pointerType: "mouse" });
		rig.end("pointerup", { pointerType: "mouse", buttons: 0 });
		expect(strokesOn(rig, 0)).toHaveLength(1);
		rig.deck.dispose();
	});

	it("a button-up mouse hover after a lost release draws nothing, and the next click saves no stroke", () => {
		setMouseInk(true);
		const rig = makeRig();
		rig.down({ pointerType: "mouse" });
		rig.move(260, 260, { pointerType: "mouse", buttons: 0, pressure: 0 });
		rig.move(320, 300, { pointerType: "mouse", buttons: 0, pressure: 0 });
		const session = (rig.deck as unknown as { session: { phase: string } }).session;
		expect(session.phase).not.toBe("drawing");
		rig.down({ pointerType: "mouse", clientX: 600, clientY: 500 });
		rig.end("pointerup", { pointerType: "mouse", clientX: 600, clientY: 500, buttons: 0 });
		const xs = strokesOn(rig, 0).flatMap((st) => st.points.map((p) => p.x));
		expect(xs.filter((x) => x >= 400)).toEqual([]);
		rig.deck.dispose();
	});
	it("a stroke that was already ink is saved as drawn when its release is lost, at the last point drawn with the button down", () => {
		setMouseInk(true);
		const rig = makeRig();
		rig.down({ pointerType: "mouse" });
		rig.move(260, 260, { pointerType: "mouse" });
		rig.move(300, 300, { pointerType: "mouse" });
		rig.move(400, 400, { pointerType: "mouse", buttons: 0, pressure: 0 });
		rig.move(450, 450, { pointerType: "mouse", buttons: 0, pressure: 0 });
		const session = (rig.deck as unknown as { session: { phase: string } }).session;
		expect(session.phase).not.toBe("drawing");
		expect(strokesOn(rig, 0)).toHaveLength(1);
		const pts = strokesOn(rig, 0)[0]!.points.map((p) => [p.x, p.y]);
		expect(pts).toEqual([
			[360, 350],
			[480, 470],
			[560, 550],
		]);
		rig.deck.dispose();
	});

	it("a move with the left button up and the right button held also ends the stroke at the last point drawn with the left down", () => {
		setMouseInk(true);
		const rig = makeRig();
		rig.down({ pointerType: "mouse" });
		rig.move(260, 260, { pointerType: "mouse" });
		rig.move(300, 300, { pointerType: "mouse" });
		rig.move(400, 400, { pointerType: "mouse", buttons: 2 });
		const session = (rig.deck as unknown as { session: { phase: string } }).session;
		expect(session.phase).not.toBe("drawing");
		expect(strokesOn(rig, 0)).toHaveLength(1);
		expect(strokesOn(rig, 0)[0]!.points.map((p) => [p.x, p.y])).toEqual([
			[360, 350],
			[480, 470],
			[560, 550],
		]);
		rig.deck.dispose();
	});

	it("control: a move with the left button still down and a second button added keeps the stroke going", () => {
		setMouseInk(true);
		const rig = makeRig();
		rig.down({ pointerType: "mouse" });
		rig.move(260, 260, { pointerType: "mouse" });
		rig.move(300, 300, { pointerType: "mouse", buttons: 3 });
		const session = (rig.deck as unknown as { session: { phase: string } }).session;
		expect(session.phase).toBe("drawing");
		rig.end("pointerup", { pointerType: "mouse", buttons: 0 });
		expect(strokesOn(rig, 0)).toHaveLength(1);
		rig.deck.dispose();
	});
});

describe("a resize mid-stroke keeps the drawn part on screen", () => {
	type Entry = { kind: "realloc" | "tail-realloc" | "begin" | "append" | "head"; x?: number; y?: number };

	async function liveRig(): Promise<{ rig: Rig; log: Entry[] }> {
		const rig = makeRig();
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		const l = layersOf(rig);
		const log: Entry[] = [];
		const watch = (el: FakeEl, kind: "realloc" | "tail-realloc") => {
			let w = (el as unknown as { width: number }).width;
			Object.defineProperty(el, "width", {
				configurable: true,
				get: () => w,
				set: (v: number) => {
					w = v;
					el.backingWrites++;
					log.push({ kind });
				},
			});
		};
		watch(l.wetCanvas, "realloc");
		watch(l.tailCanvas, "tail-realloc");
		const begin = WetInkRenderer.prototype.beginStroke;
		vi.spyOn(WetInkRenderer.prototype, "beginStroke").mockImplementation(function (this: WetInkRenderer, ...args) {
			log.push({ kind: "begin", x: args[0].x, y: args[0].y });
			return begin.apply(this, args);
		});
		const append = WetInkRenderer.prototype.appendPoint;
		vi.spyOn(WetInkRenderer.prototype, "appendPoint").mockImplementation(function (this: WetInkRenderer, ...args) {
			log.push({ kind: "append", x: args[2].x, y: args[2].y });
			return append.apply(this, args);
		});
		const head = TailRenderer.prototype.drawHead;
		vi.spyOn(TailRenderer.prototype, "drawHead").mockImplementation(function (this: TailRenderer, ...args) {
			log.push({ kind: "head" });
			return head.apply(this, args);
		});
		return { rig, log };
	}

	const after = (log: Entry[], kind: Entry["kind"]): Entry[] => {
		const i = log.map((e) => e.kind).lastIndexOf(kind);
		return i < 0 ? [] : log.slice(i + 1);
	};

	it("draws the stroke's first samples again after a new pixel ratio resizes the wet canvas", async () => {
		const { rig, log } = await liveRig();
		rig.down();
		for (let i = 1; i <= 9; i++) rig.move(200 + i * 10, 200 + i * 4);
		const drawn = log.filter((e) => e.kind === "begin" || e.kind === "append");
		expect(drawn.map((e) => e.kind)).toEqual(["begin", ...Array(9).fill("append")]);
		log.length = 0;
		rig.win.changeResolution(2);
		expect(log.filter((e) => e.kind === "realloc").length, "the resize reallocated the wet store").toBeGreaterThan(0);
		const redrawn = after(log, "realloc").filter((e) => e.kind === "begin" || e.kind === "append");
		expect(redrawn, "the drawn part is painted again after its pixels were thrown away").toEqual(drawn);
		expect(after(log, "tail-realloc").some((e) => e.kind === "head"), "the head is painted again too").toBe(true);
		rig.move(320, 250);
		rig.end("pointerup", { buttons: 0 });
		const landed = rig.scheduled[rig.scheduled.length - 1]!.page.strokes[0]!.points;
		expect(landed.length).toBeGreaterThan(10);
		expect(landed.slice(0, 10).map((p) => ({ x: p.x, y: p.y }))).toEqual(drawn.map((e) => ({ x: e.x, y: e.y })));
		rig.deck.dispose();
	});

	it("draws nothing on the wet layer when a resize finds no live stroke", async () => {
		const { rig, log } = await liveRig();
		rig.win.changeResolution(2);
		expect(log.filter((e) => e.kind === "realloc").length, "the resize reallocated the wet store").toBeGreaterThan(0);
		expect(log.filter((e) => e.kind !== "realloc" && e.kind !== "tail-realloc")).toEqual([]);
		rig.deck.dispose();
	});
});

describe("the live stroke redraws the way it was drawn, after any refresh", () => {
	type Cam = { x: number; y: number; zoom: number };
	type Entry =
		| { kind: "realloc" | "tail-realloc" | "wet-clear" | "tail-clear" }
		| { kind: "begin"; point: InkPoint; flat: boolean; shape: boolean }
		| { kind: "append"; point: InkPoint; cam: Cam }
		| { kind: "head"; from: { x: number; y: number }; to: { x: number; y: number }; half: number | undefined };

	afterEach(() => setMouseInk(false));

	async function liveRig(opts: RigOptions = {}): Promise<{ rig: Rig; log: Entry[] }> {
		const rig = makeRig(opts);
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		const log: Entry[] = [];
		const watch = (el: FakeEl, kind: "realloc" | "tail-realloc") => {
			let w = (el as unknown as { width: number }).width;
			Object.defineProperty(el, "width", {
				configurable: true,
				get: () => w,
				set: (v: number) => {
					w = v;
					el.backingWrites++;
					log.push({ kind });
				},
			});
		};
		watch(layersOf(rig).wetCanvas, "realloc");
		watch(layersOf(rig).tailCanvas, "tail-realloc");
		const begin = WetInkRenderer.prototype.beginStroke;
		vi.spyOn(WetInkRenderer.prototype, "beginStroke").mockImplementation(function (this: WetInkRenderer, ...args) {
			log.push({ kind: "begin", point: { ...args[0] }, flat: args[2] ?? false, shape: this.shape });
			return begin.apply(this, args);
		});
		const append = WetInkRenderer.prototype.appendPoint;
		vi.spyOn(WetInkRenderer.prototype, "appendPoint").mockImplementation(function (this: WetInkRenderer, ...args) {
			log.push({ kind: "append", point: { ...args[2] }, cam: { ...(args[0] as Cam) } });
			return append.apply(this, args);
		});
		const clear = WetInkRenderer.prototype.clear;
		vi.spyOn(WetInkRenderer.prototype, "clear").mockImplementation(function (this: WetInkRenderer, ...args) {
			log.push({ kind: "wet-clear" });
			return clear.apply(this, args);
		});
		const clearAll = TailRenderer.prototype.clearAll;
		vi.spyOn(TailRenderer.prototype, "clearAll").mockImplementation(function (this: TailRenderer, ...args) {
			log.push({ kind: "tail-clear" });
			return clearAll.apply(this, args);
		});
		const head = TailRenderer.prototype.drawHead;
		vi.spyOn(TailRenderer.prototype, "drawHead").mockImplementation(function (this: TailRenderer, ...args) {
			log.push({ kind: "head", from: { x: args[2].x, y: args[2].y }, to: { x: args[3].x, y: args[3].y }, half: args[5] });
			return head.apply(this, args);
		});
		return { rig, log };
	}

	const drawnOf = (log: Entry[]) => log.filter((e) => e.kind === "begin" || e.kind === "append");
	const pointsOf = (log: Entry[]) => drawnOf(log).map((e) => (e as { point: InkPoint }).point);
	const after = (log: Entry[], kind: Entry["kind"]): Entry[] => {
		const i = log.map((e) => e.kind).lastIndexOf(kind);
		return i < 0 ? [] : log.slice(i + 1);
	};
	const cameraOf = (rig: Rig): Cam => ({ ...(rig.deck as unknown as { geometry(): { camera: Cam } }).geometry().camera });

	function replaceCanvases(rig: Rig): void {
		const old = layersOf(rig);
		old.committed.remove();
		rig.reveal.dispatch({ type: "resize" });
		expect(layersOf(rig).wetCanvas, "the refresh mounted new canvases").not.toBe(old.wetCanvas);
	}

	it("redraws a MOUSE stroke unshaped after the canvases are replaced mid-stroke", async () => {
		setMouseInk(true);
		const { rig, log } = await liveRig();
		rig.down({ pointerType: "mouse" });
		for (let i = 1; i <= 6; i++) rig.move(200 + i * 10, 200 + i * 4, { pointerType: "mouse" });
		const drawn = pointsOf(log);
		expect(drawn.length).toBe(7);
		log.length = 0;
		replaceCanvases(rig);
		const begins = log.filter((e) => e.kind === "begin") as Array<{ shape: boolean }>;
		expect(begins.length, "the drawn part went through the new wet layer once").toBe(1);
		expect(begins[0]!.shape, "latched unshaped, the way a mouse stroke draws and commits").toBe(false);
		expect(wetLayerOf(rig).shape).toBe(false);
		expect(pointsOf(log)).toEqual(drawn);
		rig.deck.dispose();
	});

	it("redraws a PEN stroke shaped after the canvases are replaced mid-stroke", async () => {
		const { rig, log } = await liveRig();
		rig.down({ pointerType: "pen" });
		for (let i = 1; i <= 6; i++) rig.move(200 + i * 10, 200 + i * 4, { pointerType: "pen" });
		const drawn = pointsOf(log);
		expect(drawn.length).toBe(7);
		log.length = 0;
		replaceCanvases(rig);
		const begins = log.filter((e) => e.kind === "begin") as Array<{ shape: boolean }>;
		expect(begins.length, "the drawn part went through the new wet layer once").toBe(1);
		expect(begins[0]!.shape, "latched shaped, the way a pen stroke draws and commits").toBe(true);
		expect(wetLayerOf(rig).shape).toBe(true);
		expect(pointsOf(log)).toEqual(drawn);
		rig.deck.dispose();
	});

	it("redraws a HIGHLIGHTER stroke inside the highlight group after the canvases are replaced", async () => {
		const { rig, log } = await liveRig({ nib: () => ({ tool: "highlighter", color: "#ffee00", width: 12 }) });
		rig.down();
		for (let i = 1; i <= 6; i++) rig.move(200 + i * 10, 200);
		expect(layersOf(rig).wetCanvas.parentElement, "live under the highlight group at pen-down").toBe(layersOf(rig).highlightGroup);
		const drawn = pointsOf(log);
		log.length = 0;
		replaceCanvases(rig);
		const l = layersOf(rig);
		expect(l.wetCanvas.parentElement, "the new wet canvas sits in the highlight group, under the slide").toBe(l.highlightGroup);
		expect(l.tailCanvas.parentElement, "and the new head canvas with it").toBe(l.highlightGroup);
		const begins = log.filter((e) => e.kind === "begin") as Array<{ flat: boolean }>;
		expect(begins.map((b) => b.flat), "drawn flat again, as a highlighter is").toEqual([true]);
		expect(pointsOf(log)).toEqual(drawn);
		rig.deck.dispose();
	});

	it("redraws at the camera measured after a pane resize that moves the deck without a new ratio", async () => {
		const { rig, log } = await liveRig();
		rig.down();
		for (let i = 1; i <= 6; i++) rig.move(200 + i * 10, 200 + i * 4);
		const before = cameraOf(rig);
		log.length = 0;
		rig.slides.rect = { ...rig.slides.rect, left: rig.slides.rect.left + 120, top: rig.slides.rect.top + 30 };
		rig.reveal.dispatch({ type: "resize" });
		const now = cameraOf(rig);
		expect(now, "the move changed the camera, so the cell can tell old from new").not.toEqual(before);
		const appends = log.filter((e) => e.kind === "append") as Array<{ cam: Cam }>;
		expect(appends.length, "the drawn part was redrawn").toBe(6);
		for (const a of appends) expect(a.cam).toEqual(now);
		rig.deck.dispose();
	});

	it("draws nothing after a resize that comes once the stroke has lifted", async () => {
		const { rig, log } = await liveRig();
		rig.down();
		for (let i = 1; i <= 6; i++) rig.move(200 + i * 10, 200 + i * 4);
		rig.end("pointerup", { buttons: 0 });
		log.length = 0;
		rig.win.changeResolution(2);
		expect(log.filter((e) => e.kind === "realloc").length, "the resize reallocated the wet store").toBeGreaterThan(0);
		expect(drawnOf(log), "a landed stroke is the committed layer's, not the wet layer's").toEqual([]);
		expect(log.filter((e) => e.kind === "head")).toEqual([]);
		rig.deck.dispose();
	});

	it("puts a resting contact's dot back on the head canvas after a resize", async () => {
		const { rig, log } = await liveRig();
		rig.down({ clientX: 200, clientY: 200, pressure: 0.6 });
		const first = pointsOf(log)[0]!;
		const dots = log.filter((e) => e.kind === "head");
		expect(dots, "pen-down drew the contact dot once").toHaveLength(1);
		const dot = dots[0] as { half: number | undefined };
		expect(dot.half, "the dot carries its contact width").toBeGreaterThan(0);
		expect(dot).toEqual({ kind: "head", from: { x: first.x, y: first.y }, to: { x: first.x, y: first.y }, half: dot.half });
		log.length = 0;
		rig.win.changeResolution(2);
		const heads = after(log, "tail-realloc").filter((e) => e.kind === "head");
		expect(heads, "the contact dot, drawn again once, at the contact point and width").toEqual([dot]);
		rig.deck.dispose();
	});

	it("feeds the redraw each sample's own time and pressure, not only its place", async () => {
		const { rig, log } = await liveRig();
		rig.down({ pressure: 0.31 });
		for (let i = 1; i <= 8; i++) rig.move(200 + i * 10, 200 + i * 4, { pressure: 0.3 + i * 0.07 });
		const drawn = pointsOf(log);
		expect(new Set(drawn.map((p) => p.pressure)).size, "the samples carry different pressures").toBe(9);
		log.length = 0;
		rig.win.changeResolution(2);
		const redrawn = pointsOf(after(log, "realloc"));
		expect(redrawn.map((p) => ({ x: p.x, y: p.y, t: p.t, pressure: p.pressure }))).toEqual(
			drawn.map((p) => ({ x: p.x, y: p.y, t: p.t, pressure: p.pressure }))
		);
		rig.deck.dispose();
	});

	it("clears before it redraws when a refresh resized nothing, so the stroke is painted once", async () => {
		const { rig, log } = await liveRig();
		rig.down();
		for (let i = 1; i <= 6; i++) rig.move(200 + i * 10, 200 + i * 4);
		const drawn = pointsOf(log);
		log.length = 0;
		rig.reveal.dispatch({ type: "resize" });
		expect(log.filter((e) => e.kind === "realloc" || e.kind === "tail-realloc"), "nothing was resized").toEqual([]);
		const kinds = log.map((e) => e.kind);
		const begin = kinds.indexOf("begin");
		expect(begin, "the stroke was redrawn").toBeGreaterThan(-1);
		expect(kinds.slice(0, begin), "the wet layer is cleared before the redraw").toContain("wet-clear");
		expect(kinds.slice(0, begin), "and the head canvas").toContain("tail-clear");
		expect(pointsOf(after(log, "wet-clear")), "after the last clear the stroke goes down exactly once").toEqual(drawn);
		rig.deck.dispose();
	});
});

describe("the readable-ink switch on a deck", () => {
	const BLACK = "#000000", LIGHT_INK = "#E6E6E6";
	afterEach(() => setInkReadableOnScreen(false));

	for (const on of [true, false]) {
		it(`switch ${on ? "on" : "off"}: on a black deck over a light workspace, the black pen paints ${on ? "light" : "as saved"}, live and kept`, async () => {
			setInkReadableOnScreen(on);
			const rig = makeRig({ deckBackground: "rgb(25, 25, 25)", nib: () => ({ tool: "pen", color: BLACK, width: 2 }) });
			await new Promise((r) => setTimeout(r, 0));
			expect(inkThemeOverride(), "premise: the deck reads dark").toBe(true);
			const paints = rig.doc.clearCounts.paints;
			const from = paints.length;
			drawStrokeOn(rig);
			rig.win.runFrames();
			const colours = paints.slice(from).map((p) => p.colour);
			expect(colours.length, "the stroke painted").toBeGreaterThan(0);
			expect(new Set(paints.slice(from).map((p) => p.el)).size, "the live layer and the kept layer both painted").toBeGreaterThanOrEqual(2);
			for (const c of colours) expect(c, `switch ${on ? "on" : "off"}`).toBe(on ? LIGHT_INK : BLACK);
			rig.deck.dispose();
		});
	}
});

function fakeWorkspace() {
	const handlers = new Map<object, { name: string; fn: () => void }>();
	const workspace = {
		on: (name: string, fn: () => void) => {
			const ref = {};
			handlers.set(ref, { name, fn });
			return ref;
		},
		offref: (ref: object) => void handlers.delete(ref),
	};
	const fire = (name: string): void => {
		for (const h of [...handlers.values()]) if (h.name === name) h.fn();
	};
	return { app: { workspace }, fire, listening: () => handlers.size };
}

describe("the eraser ring under the nib, as on notes", () => {
	const CONTACT_RING = "handwriting-eraser-cursor";
	const HOVER_RING = "handwriting-pen-cursor handwriting-pen-hover-eraser";

	const reset = () => {
		resetPenToolsForTest();
		setTipMode("nib");
		setSideButtonErases(false);
		setMouseInk(false);
		setEraserRadiusPx(DEFAULT_ERASER_RADIUS_PX);
	};
	beforeEach(reset);
	afterEach(() => {
		reset();
		vi.restoreAllMocks();
	});

	function realCommands(): (id: string) => void {
		type Cmd = { id: string; callback?: () => void };
		const registry = new Map<string, Cmd>();
		const plugin = Object.create(HandwritingPlugin.prototype) as {
			addCommand(command: Cmd): unknown;
			settings: Record<string, unknown>;
			gatedCommandDefs: Map<string, unknown>;
			persistSettings(): Promise<void>;
			registerCommands(deps: Parameters<HandwritingPlugin["registerCommands"]>[0]): void;
		};
		plugin.addCommand = (command) => {
			registry.set(command.id, command);
			return command;
		};
		plugin.settings = { colorSizeCommands: false, devDiagnostics: false, mouseInk: mouseInkEnabled(), eraserRadiusPx: getEraserRadiusPx() };
		plugin.gatedCommandDefs = new Map();
		plugin.persistSettings = async () => undefined;
		const quiet = (): void => {};
		plugin.registerCommands({
			TRACE_UPLOAD_URL: "",
			loadedBuild: (version) => ({ version, sourceCommit: "", sourceTree: "", dirtyStatus: "", verified: false }),
			penInkCommandHost: { tool: () => "pen", tipMode: () => false, pickPen: quiet, afterFlip: quiet },
			penToggleNoticeText: (on) => String(on),
			platformOs: () => "",
			showPenToggleNotice: quiet,
			showEraserToggleNotice: quiet,
			showLassoToggleNotice: quiet,
			showSpaceToggleNotice: quiet,
			showPanToggleNotice: quiet,
			showMouseInkToggleNotice: quiet,
		});
		return (id) => {
			if (runGatedCommand(`handwriting:${id}`)) return;
			const command = registry.get(id);
			expect(command?.callback, `no command ${id} was registered`).toBeTypeOf("function");
			command?.callback?.();
		};
	}

	async function mounted(tools?: PenToolsMode) {
		let clock = 10_000;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		const ws = fakeWorkspace();
		if (tools) {
			setPenToolsMode(tools);
			setEraserRadiusPx(12);
		}
		const rig = makeRig(
			tools
				? {
						mountTools: (_parent, actions) => mountSlidesTools(new ToolsEl("div", new ToolsDoc()) as unknown as HTMLElement, actions, ws.app as never, () => {}, () => {}),
						eraserRadiusPx: () => getEraserRadiusPx(),
					}
				: {}
		);
		await new Promise((r) => setTimeout(r, 0));
		rig.win.runFrames();
		rig.win.runFrames();
		let run: ((id: string) => void) | null = null;
		return { rig, tick: (ms: number) => void (clock += ms), ws, cmd: (id: string) => (run ??= realCommands())(id) };
	}
	type Mounted = Awaited<ReturnType<typeof mounted>>;

	function ringOf(rig: Rig) {
		const el = rig.reveal.children.find((c) => c.className.includes("eraser"));
		if (!el || el.style.display !== "block") return null;
		return { cls: el.className, width: el.style.width, height: el.style.height, transform: el.style.transform };
	}

	const ringAt = (x: number, y: number, cls: string, r = 12) => ({ cls, width: `${r * 2}px`, height: `${r * 2}px`, transform: `translate(${x - r}px, ${y - r}px)` });

	const air = { buttons: 0, pressure: 0 };
	const contact = ({ rig }: Mounted) => {
		setTipMode("eraser");
		rig.down();
	};
	const hover = ({ rig }: Mounted) => {
		setTipMode("eraser");
		rig.move(200, 200, air);
	};
	const mouseHover = ({ rig }: Mounted) => {
		setMouseInk(true);
		setTipMode("eraser");
		rig.move(200, 200, { ...air, pointerType: "mouse" });
	};
	const eraseStroke = (m: Mounted) => {
		contact(m);
		m.rig.move(260, 230);
	};

	function advance(rig: Rig, to: number): void {
		for (const s of rig.slides.children) s.classes.delete("present");
		rig.slides.children[to]!.classes.add("present");
		rig.reveal.dispatch({ type: "slidechanged" });
	}

	function line(rig: Rig, y: number): void {
		rig.down({ clientX: 150, clientY: y });
		rig.move(200, y);
		rig.move(250, y);
		rig.end("pointerup", { buttons: 0, clientX: 250, clientY: y });
	}

	it.each([
		{ name: "the Eraser tool in contact", act: contact, want: ringAt(200, 200, CONTACT_RING) },
		{
			name: "a barrel erase in contact (side button set to erase)",
			act: ({ rig }: Mounted) => {
				setSideButtonErases(true);
				rig.down({ buttons: 3 });
			},
			want: ringAt(200, 200, CONTACT_RING),
		},
		{
			name: "an erase contact's move: the ring follows the nib",
			act: (m: Mounted) => {
				contact(m);
				m.rig.move(260, 230);
			},
			want: ringAt(260, 230, CONTACT_RING),
		},
		{ name: "a pen hovering in Eraser mode", act: hover, want: ringAt(200, 200, HOVER_RING) },
		{
			name: "a mouse hovering with mouse ink on, in Eraser mode",
			act: ({ rig }: Mounted) => {
				setMouseInk(true);
				setTipMode("eraser");
				rig.move(200, 200, { ...air, pointerType: "mouse" });
			},
			want: ringAt(200, 200, HOVER_RING),
		},
		{
			name: "a mouse's hover ring outlasts the pen's wait: a mouse cannot leave hover range unseen",
			act: ({ rig, tick }: Mounted) => {
				setMouseInk(true);
				setTipMode("eraser");
				rig.move(200, 200, { ...air, pointerType: "mouse" });
				tick(5000);
				rig.win.runTimers();
			},
			want: ringAt(200, 200, HOVER_RING),
		},
		{
			name: "the pen cursor setting off: no ring in the air, the contact's ring stays",
			act: ({ rig }: Mounted) => {
				(rig.deck as unknown as { host: SlidesInkHost }).host.penReticle = () => false;
				setTipMode("eraser");
				rig.move(180, 180, air);
				expect(ringOf(rig), "a hover ring with the pen cursor off").toBeNull();
				rig.down();
			},
			want: ringAt(200, 200, CONTACT_RING),
		},
	])("shows: $name", async ({ act, want }) => {
		const m = await mounted();
		act(m);
		expect(ringOf(m.rig)).toEqual(want);
		m.rig.deck.dispose();
	});

	it.each([
		{ name: "0.5 (the deck drawn at half its size)", width: 480, height: 350 },
		{ name: "1 (the deck at its own size)", width: 960, height: 700 },
	])("the ring is the circle that erases, centred on the contact, at deck scale $name", async ({ width, height }) => {
		const { rig } = await mounted();
		rig.slides.rect = { left: 20, top: 25, width, height };
		line(rig, 207);
		line(rig, 217);
		const drawn = strokesOn(rig, 0);
		expect(drawn, "premise: two lines on the slide").toHaveLength(2);
		setTipMode("eraser");
		rig.down({ timeStamp: 5000 });
		expect(ringOf(rig)).toEqual(ringAt(200, 200, CONTACT_RING));
		rig.end("pointerup", { buttons: 0, timeStamp: 5000 + TAP_MS + 50 });
		expect(strokesOn(rig, 0).map((s) => s.id), "the circle under the ring takes the line inside it and leaves the one outside").toEqual([drawn[1]!.id]);
		rig.deck.dispose();
	});

	it.each([
		{ name: "the lift", show: contact, hide: ({ rig }: Mounted) => rig.end("pointerup", { buttons: 0 }) },
		{
			name: "a pointercancel: gone at once, while the deck still holds the contact open",
			show: contact,
			hide: ({ rig }: Mounted) => {
				rig.end("pointercancel", { buttons: 0 });
				expect((rig.deck as unknown as { session: StrokeSession }).session.phase, "premise: the cancelled contact is still held open").toBe("drawing");
			},
		},
		{
			name: "the pen out of hover range with no leave: gone at the notes' 1 s wait, not before",
			show: hover,
			hide: ({ rig, tick }: Mounted) => {
				tick(999);
				rig.win.runTimers(1000);
				expect(ringOf(rig), "gone before the wait").not.toBeNull();
				tick(1);
				rig.win.runTimers(1000);
			},
		},
		{ name: "the pen leaving the deck", show: hover, hide: ({ rig }: Mounted) => rig.reveal.dispatch({ type: "pointerleave", target: rig.reveal, pointerType: "pen" }) },
		{
			name: "a tool change with the pen in the air (the deck's toolbar ends the gesture)",
			tools: "show" as const,
			show: hover,
			hide: ({ cmd }: Mounted) => cmd("inline-tool-eraser"),
		},
		{
			name: "a tool change mid-erase (the deck's toolbar ends the gesture)",
			tools: "show" as const,
			show: contact,
			hide: ({ cmd }: Mounted) => cmd("inline-tool-eraser"),
		},
		{ name: "a slide change under the hovering pen", show: hover, hide: ({ rig }: Mounted) => advance(rig, 1) },
		{ name: "a slide change mid-erase", show: contact, hide: ({ rig }: Mounted) => advance(rig, 1) },
		{ name: "the deck moving under the hovering pen (a resize)", show: hover, hide: ({ rig }: Mounted) => rig.reveal.dispatch({ type: "resize" }) },
		{ name: "the presentation closing", show: hover, hide: ({ rig }: Mounted) => rig.deck.dispose() },
	])("hides: $name", async ({ show, hide, tools }: { show: (m: Mounted) => void; hide: (m: Mounted) => void; tools?: PenToolsMode }) => {
		const m = await mounted(tools);
		show(m);
		expect(ringOf(m.rig), "premise: the ring is on screen").not.toBeNull();
		hide(m);
		expect(ringOf(m.rig)).toBeNull();
		m.rig.deck.dispose();
	});

	for (const { name, show, hide, tools } of [
		{
			name: "a mouse erase pressed on the deck that leaves it, to be released outside",
			show: ({ rig }: Mounted) => {
				setMouseInk(true);
				setTipMode("eraser");
				rig.down({ pointerType: "mouse" });
			},
			hide: ({ rig }: Mounted) => rig.reveal.dispatch({ type: "pointerleave", target: rig.reveal, pointerId: 1, pointerType: "mouse" }),
		},
		{
			name: "an erase stroke whose pointer capture is lost: gone at once, while the deck still holds the contact open",
			show: eraseStroke,
			hide: ({ rig }: Mounted) => {
				rig.end("lostpointercapture");
				expect((rig.deck as unknown as { session: StrokeSession }).session.phase, "premise: the contact is still held open").toBe("drawing");
			},
		},
		{
			name: "the focus going to another pane (the workspace's active leaf changes), the deck staying up",
			tools: "hide" as const,
			show: mouseHover,
			hide: ({ rig, ws }: Mounted) => {
				ws.fire("active-leaf-change");
				expect(rig.deck.status().live, "premise: the deck is still up").toBe(true);
			},
		},
		{ name: "the window losing focus with the mouse resting (alt-tab, a dialog)", show: mouseHover, hide: ({ rig }: Mounted) => rig.win.fire("blur") },
		{
			name: "a tool change by command with the toolbar hidden, the mouse resting (Eraser to Lasso)",
			tools: "hide" as const,
			show: mouseHover,
			hide: ({ cmd }: Mounted) => cmd("inline-tool-lasso"),
		},
		{
			name: "mouse ink turned off by its command with the toolbar hidden, the mouse resting",
			tools: "hide" as const,
			show: mouseHover,
			hide: ({ cmd }: Mounted) => cmd("mouse-ink-toggle"),
		},
		{
			name: "mouse ink turned off by its command with a pen resting in the air (the notes' hide, heard with the toolbar hidden)",
			tools: "hide" as const,
			show: (m: Mounted) => {
				setMouseInk(true);
				hover(m);
			},
			hide: ({ cmd }: Mounted) => cmd("mouse-ink-toggle"),
		},
		{
			name: "a tool change under a resting mouse, seen by the deck's own check with no toolbar module to tell it",
			show: mouseHover,
			hide: ({ rig, tick }: Mounted) => {
				setTipMode("lasso");
				tick(100);
				rig.win.runTimers(100);
			},
		},
	] as Array<{ name: string; show: (m: Mounted) => void; hide: (m: Mounted) => void; tools?: PenToolsMode }>) it(`hides with no pointer event: ${name}`, async () => {
		const m = await mounted(tools);
		show(m);
		expect(ringOf(m.rig), "premise: the ring is on screen").not.toBeNull();
		hide(m);
		expect(ringOf(m.rig)).toBeNull();
		m.rig.deck.dispose();
	});

	it("a cancelled erase that goes on shows the ring again at its next move and still erases, and the lift takes the ring", async () => {
		const m = await mounted();
		line(m.rig, 300);
		expect(strokesOn(m.rig, 0), "premise: one line on the slide").toHaveLength(1);
		eraseStroke(m);
		m.rig.end("pointercancel", { clientX: 260, clientY: 230 });
		expect(ringOf(m.rig), "the ring stayed through the deck's hold on the cancelled contact").toBeNull();
		expect(strokesOn(m.rig, 0), "premise: the line is still there at the cancel").toHaveLength(1);
		m.rig.move(200, 300);
		expect(ringOf(m.rig), "the erase went on and showed no ring").toEqual(ringAt(200, 300, CONTACT_RING));
		m.rig.end("pointerup", { buttons: 0, clientX: 200, clientY: 300 });
		expect(ringOf(m.rig)).toBeNull();
		expect(strokesOn(m.rig, 0), "the erase that went on after the cancel took nothing").toHaveLength(0);
		m.rig.deck.dispose();
	});

	for (const { name, show, cls } of [
		{ name: "a resting mouse's hover ring", show: mouseHover, cls: HOVER_RING },
		{ name: "the ring of an erase contact held still", show: contact, cls: CONTACT_RING },
	]) it(`the eraser size command redraws ${name} at the new size, with no pointer event`, async () => {
		const m = await mounted("hide");
		show(m);
		expect(ringOf(m.rig), "premise: the ring at the 12 px eraser").toEqual(ringAt(200, 200, cls));
		m.cmd("eraser-size-cycle");
		const r = getEraserRadiusPx();
		expect(r, "premise: the command changed the eraser's size").not.toBe(12);
		m.tick(100);
		m.rig.win.runTimers(100);
		expect(ringOf(m.rig)).toEqual(ringAt(200, 200, cls, r));
		m.rig.deck.dispose();
	});

});
