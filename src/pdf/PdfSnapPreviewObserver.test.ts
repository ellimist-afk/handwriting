/**
 * The held shape's preview canvas sits on the PDF page div (PdfSnapPreview.test.ts). Its coming and going and its own
 * style writes are this controller's, and the root observer must not read them as the viewer changing: each would drop
 * the probe and ask for a sync, once per shown frame of a drag. A canvas the viewer adds to the same page still does.
 * The observer is the controller's own, fed records as CX5Observer.test.ts feeds them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const probe = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => { probe.calls++; return null; } }));
vi.mock("../inline/MobileTools", () => ({ MobileTools: class {
	setCorner() {} refresh() {} setInking() {} closeInkSliders() {} stale() { return false; } destroy() {}
} }));
import { PdfInkController } from "./PdfInkController";

class ElementModel {
	constructor(readonly classes: string[] = [], readonly parentElement: ElementModel | null = null) {}
	classList = { contains: (name: string) => this.classes.includes(name), add() {}, remove() {} };
	instanceOf() { return true; }
	closest(selector: string): ElementModel | null {
		const classes = selector.split(",").map((s) => s.trim().slice(1));
		for (let node: ElementModel | null = this; node; node = node.parentElement) {
			if (node.classes.some((name) => classes.includes(name))) return node;
		}
		return null;
	}
	setAttribute() {} hasAttribute() { return false; } addEventListener() {} removeEventListener() {}
	querySelector() { return null; }
	readonly nodeType = 1;
	readonly tagName = "CANVAS";
	readonly parentNode = null;
}

/** The class the preview canvas wears on a PDF page (SnapPreviewCanvas's own, and the PDF overlay class). */
const PREVIEW = ["handwriting-snap-preview", "handwriting-pdf-ink"];

describe("the PDF root observer and the held shape's preview canvas", () => {
	let controller: PdfInkController;
	let notify: (records: MutationRecord[]) => void;
	let frames: Array<() => void>;
	let root: ElementModel;
	beforeEach(() => {
		vi.useFakeTimers(); probe.calls = 0; frames = []; root = new ElementModel();
		vi.stubGlobal("Element", ElementModel);
		vi.stubGlobal("MutationObserver", class {
			constructor(fn: (records: MutationRecord[]) => void) { notify = fn; }
			observe() {} disconnect() {}
		});
		const win = { devicePixelRatio: 1, navigator: { userAgent: "test", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout,
			requestAnimationFrame: (fn: () => void) => { frames.push(fn); return frames.length; }, cancelAnimationFrame() {} };
		controller = new PdfInkController(root as unknown as HTMLElement, win as unknown as Window, () => [], () => "pdf-id", () => []);
		controller.mount(); flush(); probe.calls = 0;
	});
	afterEach(() => { controller.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); });
	function flush() { const pending = frames.splice(0); pending.forEach((fn) => fn()); }
	function feed(record: Partial<MutationRecord>) {
		notify([{ addedNodes: [], removedNodes: [], ...record } as unknown as MutationRecord]);
		vi.advanceTimersByTime(300); flush();
	}

	it("the preview canvas added to and taken off a page asks for no sync", () => {
		const page = new ElementModel(["page"], root);
		const canvas = new ElementModel(PREVIEW, page);
		feed({ type: "childList", target: page as unknown as Node, addedNodes: [canvas] as unknown as NodeList });
		feed({ type: "childList", target: page as unknown as Node, removedNodes: [canvas] as unknown as NodeList });
		expect(probe.calls).toBe(0);
	});

	it("the preview canvas's own style writes ask for no sync", () => {
		const page = new ElementModel(["page"], root);
		const canvas = new ElementModel(PREVIEW, page);
		feed({ type: "attributes", target: canvas as unknown as Node, attributeName: "style" });
		feed({ type: "attributes", target: canvas as unknown as Node, attributeName: "width" });
		expect(probe.calls).toBe(0);
	});

	it("a canvas of the viewer's added to the same page still asks for one", () => {
		const page = new ElementModel(["page"], root);
		const theirs = new ElementModel([], page);
		feed({ type: "childList", target: page as unknown as Node, addedNodes: [theirs] as unknown as NodeList });
		expect(probe.calls).toBe(1);
	});

	it("a record holding the preview canvas and a canvas of the viewer's still asks for one", () => {
		const page = new ElementModel(["page"], root);
		const canvas = new ElementModel(PREVIEW, page);
		const theirs = new ElementModel([], page);
		feed({ type: "childList", target: page as unknown as Node, addedNodes: [canvas, theirs] as unknown as NodeList });
		expect(probe.calls).toBe(1);
	});
});
