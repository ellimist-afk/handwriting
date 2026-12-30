import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InkOp } from "../inline/InkHistory";
import { InkStroke, computeBBox } from "../ink/Stroke";
import { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest, setTipMode, tipMode } from "../inline/TipMode";
import { clearInkClipboard } from "../inline/InkClipboard";
import { clearToolPicked, setMouseInk } from "../inline/MouseInk";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
	wholePageCanvasOf: () => null,
}));

import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";

const SCALE = 2;

class Doc {
	readonly body: El;
	activeElement: El | null;
	constructor() {
		this.body = new El(this, "BODY", "");
		this.activeElement = this.body;
	}
}

class El {
	parent: El | null = null;
	readonly isConnected = true;
	readonly isContentEditable = false;
	scrollLeft = 0;
	scrollTop = 0;
	readonly classList = { add: () => {}, remove: () => {} };
	lost = 0;
	onLost: (() => void) | null = null;
	private readonly attrs = new Map<string, string>();
	constructor(
		readonly ownerDocument: Doc,
		readonly tagName: string,
		readonly className: string,
		readonly type = ""
	) {}
	add(child: El): El {
		child.parent = this;
		return child;
	}
	contains(n: unknown): boolean {
		for (let c = n as El | null; c; c = c.parent) if (c === this) return true;
		return false;
	}
	closest(selector: string): El | null {
		const cls = selector.replace(/^\./, "");
		for (let c: El | null = this; c; c = c.parent) if (c.className.split(" ").includes(cls)) return c;
		return null;
	}
	focus(): void {
		const doc = this.ownerDocument;
		const before = doc.activeElement;
		if (before === this) return;
		if (before) before.lost++;
		doc.activeElement = this;
		before?.onLost?.();
	}
	blur(): void {
		const doc = this.ownerDocument;
		if (doc.activeElement !== this) return;
		this.lost++;
		doc.activeElement = doc.body;
	}
	querySelector(): null {
		return null;
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	hasAttribute(k: string): boolean {
		return this.attrs.has(k);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, String(v));
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
}

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function inkAt(id: string): InkStroke {
	const points = [100, 105, 110].map((v, i) => ({ x: v, y: v, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 4), createdAt: 0, page: 1 };
}

describe("a pdf pen-down takes the keys from every control in the pane but the find bar", () => {
	let doc: Doc;
	let strokes: InkStroke[];
	let ops: InkOp[];
	let docId: string | null;
	let controller: PdfInkController;
	let pen: { penDown(s: PenSample): void; penRaw(s: PenSample[]): void; penUp(): void };
	let keys: { handleKeyDown(ev: KeyboardEvent): void };
	let pane: { scroller: El; formField: El; pageBox: El; findInput: El; slider: El; otherFindInput: El };

	beforeEach(() => {
		resetTipModeForTest();
		clearInkClipboard();
		setMouseInk(false);
		clearToolPicked();
		strokes = [inkAt("s1")];
		ops = [];
		docId = "doc-1";
		doc = new Doc();
		const other = doc.body.add(new El(doc, "DIV", "workspace-leaf-content"));
		const otherFindInput = other.add(new El(doc, "DIV", "pdf-findbar")).add(new El(doc, "INPUT", "pdf-findbar-input"));
		const root = doc.body.add(new El(doc, "DIV", "workspace-leaf-content"));
		const container = root.add(new El(doc, "DIV", "view-content")).add(new El(doc, "DIV", "pdf-container"));
		const pageBox = container.add(new El(doc, "DIV", "pdf-toolbar")).add(new El(doc, "INPUT", "pdf-page-input"));
		const findInput = container.add(new El(doc, "DIV", "pdf-findbar")).add(new El(doc, "INPUT", "pdf-findbar-input"));
		const scroller = container
			.add(new El(doc, "DIV", "pdf-content-container"))
			.add(new El(doc, "DIV", "pdf-viewer-container"));
		const formField = scroller
			.add(new El(doc, "DIV", "pdfViewer"))
			.add(new El(doc, "DIV", "page"))
			.add(new El(doc, "DIV", "annotationLayer"))
			.add(new El(doc, "INPUT", ""));
		const slider = root
			.add(new El(doc, "DIV", "handwriting-mobile-tools"))
			.add(new El(doc, "INPUT", "handwriting-eraser-slider", "range"));
		pane = { scroller, formField, pageBox, findInput, slider, otherFindInput };
		probe.current = {
			scroller,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
		};
		const win = {
			devicePixelRatio: 1,
			clearTimeout: () => {},
			setTimeout: () => 0,
			cancelAnimationFrame: () => {},
			requestAnimationFrame: () => 0,
			getSelection: () => null,
		};
		controller = new PdfInkController(
			root as unknown as HTMLElement,
			win as unknown as Window,
			() => strokes,
			() => docId,
			() => strokes,
			(op) => {
				ops.push(op);
				strokes = applyOp(strokes, op);
			},
			() => {},
			() => {}
		);
		pen = controller as unknown as typeof pen;
		keys = controller as unknown as typeof keys;
		(controller as unknown as { boundScroller: unknown }).boundScroller = scroller;
	});

	afterEach(() => {
		clearInkClipboard();
	});

	function press(key: string, mods: { ctrl?: boolean; code?: string } = {}): boolean {
		let prevented = false;
		const ev = {
			key,
			code: mods.code ?? "",
			ctrlKey: mods.ctrl ?? false,
			metaKey: false,
			altKey: false,
			shiftKey: false,
			target: doc.activeElement,
			preventDefault: () => {
				prevented = true;
			},
			stopPropagation: () => {},
		};
		keys.handleKeyDown(ev as unknown as KeyboardEvent);
		return prevented;
	}

	function select(): void {
		setTipMode("lasso");
		const corners: [number, number][] = [
			[150, 150],
			[250, 150],
			[250, 250],
			[150, 250],
		];
		pen.penDown(sample(corners[0]![0], corners[0]![1]));
		for (const [x, y] of corners.slice(1)) pen.penRaw([sample(x, y)]);
		pen.penRaw([sample(corners[0]![0], corners[0]![1])]);
		pen.penUp();
		expect(controller.hasSelection, "premise: s1 is lassoed").toBe(true);
	}

	function keysReachInkAfterLasso(control: El, name: string): void {
		control.focus();
		expect(doc.activeElement, `premise: the ${name} has focus`).toBe(control);
		select();
		expect(doc.activeElement === pane.scroller, `the ${name} kept focus through the pen-down`).toBe(true);
		expect(control.lost, `the ${name} did not let go of focus once`).toBe(1);
		expect(press("Delete"), `Delete went to the ${name}`).toBe(true);
		expect(ops.map((o) => o.type), "Delete did not take the lassoed ink").toEqual(["remove"]);
		expect(press("z", { ctrl: true, code: "KeyZ" }), `Ctrl+Z went to the ${name}`).toBe(true);
		expect(ops.map((o) => o.type), "Ctrl+Z did not put the ink back").toEqual(["remove", "add"]);
		expect(press("Escape"), `Escape went to the ${name}`).toBe(true);
		expect(tipMode(), "Escape did not hand the lasso back to the nib").toBe("nib");
	}

	it("after a lasso with a form field in the document focused, Delete, Ctrl+Z and Escape act on the ink", () => {
		keysReachInkAfterLasso(pane.formField, "form field");
	});

	it("after a lasso with the toolbar's page-number box focused, Delete, Ctrl+Z and Escape act on the ink", () => {
		keysReachInkAfterLasso(pane.pageBox, "page-number box");
	});

	it("after a lasso with the strip's size slider focused, Delete, Ctrl+Z and Escape act on the ink", () => {
		keysReachInkAfterLasso(pane.slider, "size slider");
	});

	it("the find bar keeps focus through a stroke; another pane's find bar does not", () => {
		pane.findInput.focus();
		select();
		expect(doc.activeElement === pane.findInput, "the find bar lost focus to the pen").toBe(true);
		expect(pane.findInput.lost).toBe(0);
		expect(press("Backspace"), "Backspace in the find bar was taken by the lasso").toBe(false);
		expect(ops).toEqual([]);
		pane.otherFindInput.focus();
		select();
		expect(doc.activeElement === pane.scroller, "another pane's find bar kept focus").toBe(true);
		expect(pane.otherFindInput.lost).toBe(1);
	});

	it("a pen-down refused early (no id, no viewer, no page under the pen) leaves a focused form field alone", () => {
		pane.formField.focus();
		docId = null;
		pen.penDown(sample(200, 200));
		pen.penUp();
		docId = "doc-1";
		const fresh = (viewer: unknown) => {
			probe.current = viewer;
			(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
		};
		const probed = probe.current;
		fresh(null);
		pen.penDown(sample(200, 200));
		pen.penUp();
		fresh({ ...(probed as object), pages: [] });
		pen.penDown(sample(200, 200));
		pen.penUp();
		fresh(probed);
		expect(doc.activeElement === pane.formField, "a refused pen-down moved focus").toBe(true);
		expect(pane.formField.lost).toBe(0);
		expect(ops).toEqual([]);
	});

	it("on a phone, a stroke with the page-number box focused puts its keyboard away at pen-down and stores the stroke where it was drawn", () => {
		pane.pageBox.focus();
		pen.penDown(sample(200, 200));
		expect(pane.pageBox.lost, "the page-number box kept focus, so its keyboard stayed up").toBe(1);
		expect(doc.activeElement === pane.scroller).toBe(true);
		pen.penRaw([sample(230, 230), sample(260, 260)]);
		pen.penUp();
		const add = ops.find((op) => op.type === "add") as { strokes: InkStroke[] } | undefined;
		expect(add, "the stroke was not stored").toBeDefined();
		const stored = add!.strokes[0]!;
		expect(stored.page).toBe(1);
		expect(stored.points[0]!.x).toBeCloseTo(100, 5);
		expect(stored.points[0]!.y).toBeCloseTo(100, 5);
	});

	function typedPageThree(): void {
		const at = (n: number) => ({ pageNumber: n, leftPx: 0, topPx: 810 * (n - 1), widthPx: 600, heightPx: 800, hasCanvas: n === 1 });
		probe.current = { ...(probe.current as object), pages: [at(1), at(2), at(3)] };
		(controller as unknown as { invalidateProbe(): void }).invalidateProbe();
		pane.pageBox.onLost = () => {
			pane.scroller.scrollTop = 1620;
		};
		pane.pageBox.focus();
	}

	it("with a page number typed and not confirmed, the stroke is stored on the page the viewer jumped to, under the pen", () => {
		typedPageThree();
		pen.penDown(sample(200, 200));
		pen.penRaw([sample(230, 230), sample(260, 260)]);
		pen.penUp();
		expect(pane.scroller.scrollTop, "premise: the viewer jumped at the touch").toBe(1620);
		expect(pane.pageBox.lost).toBe(1);
		const added = ops.filter((op) => op.type === "add") as { strokes: InkStroke[] }[];
		expect(added.length, "one stroke for one contact").toBe(1);
		const stored = added[0]!.strokes[0]!;
		expect(stored.page).toBe(3);
		expect(stored.points[0]!.x).toBeCloseTo(100, 5);
		expect(stored.points[0]!.y).toBeCloseTo(100, 5);
		expect(Math.max(...stored.points.map((p) => p.y)), "all of it is on the page").toBeLessThan(400);
	});

	it("a refused pen-down leaves a typed page number in its box, and the viewer where it is", () => {
		typedPageThree();
		(controller as unknown as { rotated: Set<number> }).rotated.add(1);
		pen.penDown(sample(200, 200));
		pen.penUp();
		expect(doc.activeElement === pane.pageBox, "a refused pen-down moved focus").toBe(true);
		expect(pane.scroller.scrollTop).toBe(0);
		expect(ops).toEqual([]);
	});
});
