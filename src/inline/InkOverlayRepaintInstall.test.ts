import { describe, expect, it } from "vitest";

import { installInkOverlayRepaint } from "./InkOverlayRepaint";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";
import repaintRaw from "./InkOverlayRepaint.ts?raw";

const MOVED = ["committedCtxFor", "paintCommittedWork", "repaint"] as const;

const BACK = ["committedFloorFor", "committedRepaintPlan", "InkOverlayPlugin"] as const;

describe("committed repaint methods on the overlay prototype", () => {
	it("load with the repaint file imported first, and a bare overlay draws the highlighter on its own layer", () => {
		expect(typeof installInkOverlayRepaint).toBe("function");
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		const highlight = {} as CanvasRenderingContext2D;
		const committed = {} as CanvasRenderingContext2D;
		overlay.highlightCtx = highlight;
		overlay.committedCtx = committed;
		expect(overlay.committedCtxFor("highlighter")).toBe(highlight);
		expect(overlay.committedCtxFor("pen")).toBe(committed);
	});

	it("every moved name is a prototype method with a class method's descriptor, declared once in the repaint file and not in the class body", () => {
		const text = overlayRaw.replace(/\r\n/g, "\n");
		const repaint = repaintRaw.replace(/\r\n/g, "\n");
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(InkOverlayPlugin.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
			expect(new RegExp(`^\\t(private )?${name}\\(`, "m").test(text), `${name} is still declared in the class body`).toBe(false);
			expect(repaint.match(new RegExp(`^\\tfunction ${name}\\(`, "gm"))?.length ?? 0, `${name} in InkOverlayRepaint.ts`).toBe(1);
		}
	});

	it("is installed once, after the class body closes, and takes back only its three names", () => {
		const text = overlayRaw.replace(/\r\n/g, "\n");
		const repaint = repaintRaw.replace(/\r\n/g, "\n");
		const call = "installInkOverlayRepaint(InkOverlayPlugin.prototype);";
		expect(text.split(call).length - 1).toBe(1);
		const classStart = text.indexOf("export class InkOverlayPlugin {");
		const classEnd = text.indexOf("\n}\n", classStart);
		expect(classStart).toBeGreaterThan(-1);
		expect(text.indexOf(call)).toBeGreaterThan(classEnd);
		const back = repaint.match(/^import \{([^}]*)\} from "\.\/InkOverlay";/m);
		expect(back?.[1]?.split(",").map((s) => s.trim().replace(/^type /, "")).sort()).toEqual([...BACK].sort());
	});
});
