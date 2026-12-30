import { describe, expect, it } from "vitest";
import { MIN_CURSOR_VISUAL_PX } from "./PenCursor";
import css from "../../styles.css?raw";
import { codeOnly } from "../CodeOnly";
import { mountOverlay } from "./mountRig.test.util";
import { setTipMode, type TipMode } from "./TipMode";
import { surfaceCode } from "./surfaceFiles.testutil";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function cursorCss(): string {
	return codeOnly(css);
}

function scrollerCursorFor(sheet: string, cls: string): string | null {
	const rules = codeOnly(sheet).match(/[^{}]+\{[^}]*\}/g) ?? [];
	for (const rule of rules) {
		const brace = rule.indexOf("{");
		if (!new RegExp(`\\.${cls}(?![-\\w])`).test(rule.slice(0, brace))) continue;
		const declared = /cursor:\s*([\w-]+)/.exec(rule.slice(brace));
		if (declared?.[1]) return declared[1];
	}
	return null;
}

function penCursorDefaultsToHidden(sheet: string): boolean {
	const rules = codeOnly(sheet).match(/[^{}]+\{[^}]*\}/g) ?? [];
	return rules.some((rule) => {
		const brace = rule.indexOf("{");
		if (!/\.handwriting-pen-cursor(?![-\w.])/.test(rule.slice(0, brace))) return false;
		return /display:\s*none/.test(rule.slice(brace));
	});
}

import {
	PAN_DRAG_CLASS,
	PEN_HOVER_CLASS,
	isPenCompatMouseMove,
	penCursorLayout,
	penReticleShown,
} from "./PenCursor";

describe("inline pen cursor layout", () => {
	it("centers a visible minimum-size cursor under a thin pen", () => {
		const cursor = penCursorLayout({
			x: 100,
			y: 50,
			strokeWidth: 2,
			cameraZoom: 1,
			cssScale: 1,
		});

		const d = MIN_CURSOR_VISUAL_PX;
		expect(cursor).toEqual({ x: 100 - d / 2, y: 50 - d / 2, diameter: d });
	});

	it("keeps the minimum diameter constant in VISUAL pixels under page scaling", () => {
		const cursor = penCursorLayout({
			x: 100,
			y: 50,
			strokeWidth: 2,
			cameraZoom: 1,
			cssScale: 1.25,
		});

		expect(cursor.diameter * 1.25).toBeCloseTo(MIN_CURSOR_VISUAL_PX);
		expect(cursor.x + cursor.diameter / 2).toBe(100);
		expect(cursor.y + cursor.diameter / 2).toBe(50);
	});

	it("shows the selected stroke width when it is larger than the minimum", () => {
		const cursor = penCursorLayout({
			x: 40,
			y: 30,
			strokeWidth: 18,
			cameraZoom: 1.2,
			cssScale: 1,
		});

		expect(cursor.diameter).toBeCloseTo(21.6);
		expect(cursor.x + cursor.diameter / 2).toBeCloseTo(40);
		expect(cursor.y + cursor.diameter / 2).toBeCloseTo(30);
	});
});

describe("inline pen cursor ownership", () => {
	it("keeps the pen cursor through an immediate same-point mouse-compatible move", () => {
		expect(
			isPenCompatMouseMove({
				now: 1050,
				lastPenHoverAt: 1000,
				mouseX: 401,
				mouseY: 299,
				penX: 400,
				penY: 300,
			})
		).toBe(true);
	});

	it("lets a real mouse at another point restore the editor cursor", () => {
		expect(
			isPenCompatMouseMove({
				now: 1050,
				lastPenHoverAt: 1000,
				mouseX: 450,
				mouseY: 300,
				penX: 400,
				penY: 300,
			})
		).toBe(false);
	});

	it("lets a later mouse move restore the editor cursor at the same point", () => {
		expect(
			isPenCompatMouseMove({
				now: 1201,
				lastPenHoverAt: 1000,
				mouseX: 400,
				mouseY: 300,
				penX: 400,
				penY: 300,
			})
		).toBe(false);
	});
});

describe("the cursors have to be shown with a real display value", () => {
	it("never uses an empty display string to reveal a cursor", () => {
		const m = mountOverlay("pen-cursor-display.md");
		try {
			const o = m.o as Record<string, unknown> & {
				showPenCursor(s: unknown, pointerType?: string): void;
				hidePenCursor(): void;
				showEraserCursor(s: unknown): void;
			};
			const sample = { x: 40, y: 40, pressure: 0.5, t: 0 };
			const pen = (o.penCursorEl as { style: Record<string, string> }).style;
			const eraser = (o.eraserEl as { style: Record<string, string> }).style;

			expect(pen.display, "the reticle was created without a real display value").toBe("block");
			o.showPenCursor(sample, "pen");
			expect(Number(pen.opacity), "precondition: the reticle really was shown").toBeGreaterThan(0);
			expect(pen.display, "showing the reticle left it without a real display value").toBe("block");
			o.hidePenCursor();
			o.showPenCursor(sample, "pen");
			expect(pen.display, "showing the reticle again left it without a real display value").toBe("block");

			const modes: readonly TipMode[] = ["nib", "eraser", "lasso", "space", "pan"];
			for (const mode of modes) {
				setTipMode(mode);
				o.hidePenCursor();
				expect(Number(pen.opacity), `precondition: the reticle was hidden before the ${mode} tip showed it`).toBe(0);
				o.showPenCursor(sample, "pen");
				expect(Number(pen.opacity), `the ${mode} tip did not show the reticle`).toBeGreaterThan(0);
				expect(pen.display, `the ${mode} tip showed the reticle without a real display value`).toBe("block");
			}

			o.showEraserCursor(sample);
			expect(eraser.display, "the eraser ring was shown with an empty display string").toBe("block");
		} finally {
			setTipMode("nib");
			m.destroy();
		}
	});

	it("keeps the stylesheet default that made the bug possible", () => {
		expect(penCursorDefaultsToHidden(css)).toBe(true);
	});
});

describe("the pan drag's reticle rule", () => {
	it("shows the ring for a pan tip that is only hovering", () => {
		expect(penReticleShown("pan", false)).toBe(true);
	});

	it("refuses it once the pan drag is live", () => {
		expect(penReticleShown("pan", true)).toBe(false);
	});

	it("leaves every other tip alone, dragging or not", () => {
		for (const tip of ["nib", "eraser", "lasso", "space"] as const) {
			expect(penReticleShown(tip, true), `${tip} lost its reticle to the pan rule`).toBe(true);
			expect(penReticleShown(tip, false)).toBe(true);
		}
	});
});

describe("the pan drag's move handler positions nothing, and the hand is on the scroller", () => {
	it("the stylesheet gives the drag a cursor, and the rule that makes it necessary is still there", () => {
		expect(scrollerCursorFor(css, PAN_DRAG_CLASS)).toBe("grabbing");
		expect(scrollerCursorFor(css, PEN_HOVER_CLASS)).toBe("none");
	});

	it("and the pdf surface carries the same ruling, class for class", () => {
		expect(scrollerCursorFor(css, "handwriting-pdf-pan-drag")).toBe("grabbing");
		expect(scrollerCursorFor(css, "handwriting-pdf-hover")).toBe("none");
		const pdf = surfaceCode("pdf", ALL_TS);
		expect(pdf).toContain('classList.add("handwriting-pdf-pan-drag")');
		expect(pdf, "nothing takes the grabbing hand off the pdf viewer again").toContain(
			'classList.remove("handwriting-pdf-pan-drag")'
		);
		expect(pdf, "the pdf surface decides the pan reticle rule for itself").toContain(
			"penReticleShown(tipMode(), this.panLast !== null)"
		);
	});
});

describe("both scans read code, not the sentences beside it", () => {
	it("does NOT accept a retired copy of the stylesheet default", () => {
		const live = ".handwriting-pen-cursor,\n.handwriting-eraser-cursor {\n\tdisplay: none;\n}\n";
		expect(penCursorDefaultsToHidden(live)).toBe(true);
		expect(penCursorDefaultsToHidden(`/*\n${live}*/\n`)).toBe(false);
	});

	it("does NOT accept a display: none belonging to some other rule", () => {
		const elsewhere =
			".handwriting-pen-cursor {\n\tposition: absolute;\n}\n\n.handwriting-whats-new {\n\tdisplay: none;\n}\n";
		expect(penCursorDefaultsToHidden(elsewhere)).toBe(false);
		expect(/\.handwriting-pen-cursor[\s\S]*?display:\s*none/.test(elsewhere)).toBe(true);
	});

	it("does NOT accept it from a hover-state rule that merely extends the class", () => {
		const hoverOnly = ".handwriting-pen-cursor.handwriting-pen-hover-space {\n\tdisplay: none;\n}\n";
		expect(penCursorDefaultsToHidden(hoverOnly)).toBe(false);
	});

	it("reads a scroller cursor from its own rule and nowhere else", () => {
		const sheet =
			".cm-scroller.handwriting-pan-drag,\n.cm-scroller.handwriting-pan-drag * {\n\tcursor: grabbing;\n}\n";
		expect(scrollerCursorFor(sheet, "handwriting-pan-drag")).toBe("grabbing");
		expect(scrollerCursorFor(sheet, "handwriting-pen-hover")).toBe(null);
		expect(scrollerCursorFor(`/*\n${sheet}*/\n`, "handwriting-pan-drag")).toBe(null);
		expect(
			scrollerCursorFor(`.something-else {\n\tcursor: grabbing;\n}\n`, "handwriting-pan-drag")
		).toBe(null);
	});
});
