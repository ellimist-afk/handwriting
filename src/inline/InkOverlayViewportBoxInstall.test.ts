import { describe, expect, it } from "vitest";

import { installInkOverlayViewportBox } from "./InkOverlayViewportBox";
import { InkOverlayPlugin } from "./InkOverlay";
import overlayRaw from "./InkOverlay.ts?raw";
import panSettleRaw from "./InkOverlayPanSettle.ts?raw";
import boxRaw from "./InkOverlayViewportBox.ts?raw";

const MOVED = [
	"restoreViewportLayout",
	"prepareViewportLayout",
	"scheduleViewportStyleRefresh",
	"refreshViewportColumn",
	"measureNaturalColumn",
	"measureColumnAuto",
	"setViewportScroll",
	"setScrollResidual",
	"hostTransform",
	"scrollbarUnscaleAt",
	"scrollbarLocalAt",
	"placeCanvasLayers",
	"applyViewportBox",
	"columnAutoLeftAt",
	"blockShiftAt",
	"blockReachAt",
	"pageShiftAt",
	"measureBlockLeftEdge",
] as const;

const BACK = ["PAN_FIT_SLACK_PX", "SCALE_EPSILON", "PAPER_PROPERTIES", "inlineInk", "InkOverlayPlugin"] as const;

type Layout = NonNullable<InkOverlayPlugin["viewportLayout"]>;

function bareOverlay(styledScrollbars = false): InkOverlayPlugin {
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const body = { classList: { contains: (name: string) => styledScrollbars && name === "styled-scrollbars" } };
	overlay.view = { dom: { ownerDocument: { body } } } as unknown as InkOverlayPlugin["view"];
	overlay.zoomFormAt = () => false;
	return overlay;
}

describe("viewport layout and box methods on the overlay prototype", () => {
	it("load with the box file imported first, and a bare overlay writes the host transform the page shows", () => {
		expect(typeof installInkOverlayViewportBox).toBe("function");
		const overlay = bareOverlay();
		overlay.viewportLayout = { baseTransform: "none" } as Layout;
		overlay.scrollResidual = { x: 0, y: 0, left: 0, top: 0 };
		expect(overlay.hostTransform(2)).toBe("scale(2)");
		overlay.viewportLayout = { baseTransform: "translateX(4px)" } as Layout;
		overlay.scrollResidual = { x: 3, y: -1, left: 0, top: 0 };
		expect(overlay.hostTransform(2)).toBe("translateX(4px) translate(-6px, 2px) scale(2)");
	});

	it("a running zoom below 100 percent carries the hair's step in the host transform, and nothing else does", () => {
		const overlay = bareOverlay(), at = (k: number) => overlay.hostTransform(k);
		overlay.viewportLayout = { baseTransform: "none" } as Layout;
		overlay.scrollResidual = { x: 0, y: 0, left: 0, top: 0 };
		overlay.liveForm = true;
		expect([at(0.1), at(0.5), at(1), at(1.4)]).toEqual(["translate(0.001px, 0px) scale(0.1)", "translate(0.001px, 0px) scale(0.5)", "scale(1)", "scale(1.4)"]);
		overlay.scrollResidual = { x: 3, y: -1, left: 0, top: 0 };
		expect(at(0.5)).toBe("translate(-1.5px, 0.5px) scale(0.5)");
		overlay.scrollResidual = { x: 0, y: 0, left: 0, top: 0 };
		overlay.liveForm = false;
		expect([at(0.5), at(2)]).toEqual(["scale(0.5)", "scale(2)"]);
	});

	it("a styled scrollbar is unscaled off a zoom of one, and its local width is the bar times that unscale", () => {
		const styled = bareOverlay(true);
		expect(styled.scrollbarUnscaleAt(2)).toBe(0.5);
		expect(styled.scrollbarUnscaleAt(1)).toBeNull();
		expect(styled.scrollbarLocalAt(10, 2)).toBe(10 * 0.5);
		expect(styled.scrollbarLocalAt(10, 1)).toBe(10);
		const plain = bareOverlay(false);
		expect(plain.scrollbarUnscaleAt(2)).toBeNull();
		expect(plain.scrollbarLocalAt(10, 2)).toBe(10);
		plain.zoomFormAt = () => true;
		expect(plain.scrollbarLocalAt(10, 2)).toBe(5);
	});

	it("handing the layout back at rest still clears the pan, the preview offset and the measures", () => {
		const overlay = bareOverlay();
		const calls: string[] = [];
		for (const name of ["clearOwnPaperVars", "releaseMeasures", "clearViewportPan", "clearPreviewInkOffset", "clearDeferredRepaint"] as const) {
			(overlay as unknown as Record<string, () => void>)[name] = () => void calls.push(name);
		}
		overlay.viewportLayout = null;
		overlay.restoreViewportLayout();
		expect(calls).toEqual(["clearOwnPaperVars", "releaseMeasures", "clearViewportPan", "clearPreviewInkOffset", "clearDeferredRepaint"]);
		expect(overlay.scrollResidual).toEqual({ x: 0, y: 0, left: 0, top: 0 });
	});

	it("every moved name is a prototype method with a class method's descriptor, declared once in the box file and not in the class body or the pan settle file", () => {
		const text = overlayRaw.replace(/\r\n/g, "\n");
		const pan = panSettleRaw.replace(/\r\n/g, "\n");
		const box = boxRaw.replace(/\r\n/g, "\n");
		for (const name of MOVED) {
			const d = Object.getOwnPropertyDescriptor(InkOverlayPlugin.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect(
				{ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable },
				name
			).toEqual({ writable: true, enumerable: false, configurable: true });
			expect(new RegExp(`^\\t(private )?${name}\\(`, "m").test(text), `${name} is still declared in the class body`).toBe(false);
			expect(pan.match(new RegExp(`^[\\t ]function ${name}\\(`, "gm"))?.length ?? 0, `${name} in InkOverlayPanSettle.ts`).toBe(0);
			expect(box.match(new RegExp(`^[\\t ]function ${name}\\(`, "gm"))?.length ?? 0, `${name} in InkOverlayViewportBox.ts`).toBe(1);
		}
	});

	it("is installed once, after the class body closes, and takes back only its five names", () => {
		const text = overlayRaw.replace(/\r\n/g, "\n");
		const box = boxRaw.replace(/\r\n/g, "\n");
		const call = "installInkOverlayViewportBox(InkOverlayPlugin.prototype);";
		expect(text.split(call).length - 1).toBe(1);
		const classStart = text.indexOf("export class InkOverlayPlugin {");
		const classEnd = text.indexOf("\n}\n", classStart);
		expect(classStart).toBeGreaterThan(-1);
		expect(text.indexOf(call)).toBeGreaterThan(classEnd);
		const back = box.match(/^import \{([^}]*)\} from "\.\/InkOverlay";/m);
		expect(back?.[1]?.split(",").map((s) => s.trim().replace(/^type /, "")).sort()).toEqual([...BACK].sort());
	});
});
