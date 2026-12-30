import { describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "./InkOverlay";
import { paperPlan } from "./PaperPlan";

/* eslint-disable @typescript-eslint/no-explicit-any */
function styleOf() {
	const props = new Map<string, string>();
	return { get: (a: "x" | "y") => props.get(`--handwriting-paper-pan-${a}`), style: { getPropertyValue: (n: string) => props.get(n) ?? "", getPropertyPriority: () => "",
		setProperty: (n: string, v: string) => void props.set(n, v), removeProperty: (n: string) => void props.delete(n) } };
}
function rig(k: number, dpr: number, x: number, y: number, residual = { x: 0, y: 0 }, rows = 24) {
	const host = styleOf(), scroller = styleOf(), box = styleOf(), o = Object.create(InkOverlayPlugin.prototype) as any;
	const view = { dom: { isConnected: true, style: host.style, ownerDocument: { defaultView: { getComputedStyle: () => host.style } } }, scrollDOM: { style: scroller.style } };
	Object.assign(o, { view, paperWritten: new Map(), paperPanWritten: null, paperGridBox: { style: box.style }, paperGridBoxPanX: "", cssScale: k, dpr,
		pinchPreview: false, previewPaperEl: null, paperSnapResidual: residual, panX: () => x * k, panY: () => y * k, paperColumnDrift: 0, paperRewrapY: 0 });
	o.writePaperVars(paperPlan(16, 0, dpr * k, 0, rows));
	o.writePaperPan();
	return { o, written: () => [scroller.get("x"), scroller.get("y")], box: () => box.get("x") };
}

describe("the pan the grid's lines are drawn with while the page stands still", () => {
	for (const [k, dpr] of [[1, 1], [0.5, 2]] as const) {
		it(`${k * 100} percent at screen scale ${dpr}: a page on a half px has its lines on whole ones, both ways, the upright lines' own box too`, () => {
			const r = rig(k, dpr, 10.5, 5.5);
			expect(r.written()).toEqual(["11px", "6px"]);
			expect(r.box()).toBe("11px");
		});
		it(`${k * 100} percent at screen scale ${dpr}: what the phase was moved by is taken back first, so the lines stay within half a px of the text`, () => {
			expect(rig(k, dpr, 10.5, 5.5, { x: 0.4, y: -0.4 }).written()).toEqual(["10px", "6px"]);
			expect(rig(k, dpr, 10.3, 5.7, { x: -0.3, y: 0.3 }).written()).toEqual(["11px", "5px"]);
		});
	}

	it("a line wider than one px of the screen keeps the page's exact pan, so it goes with the text in a drag", () => {
		for (const [k, dpr] of [[1.33, 1], [0.9, 1], [1, 1.5], [1, 2], [0.5, 1]] as const) expect(rig(k, dpr, 10.5, 5.5, { x: 0.4, y: -0.4 }).written(), `${k * 100} percent at screen scale ${dpr}`).toEqual(["10.5px", "5.5px"]);
	});

	it("rows of 25.6 px, no whole number of the screen's: the page's exact pan, so no pan has more lines on half px than it had", () => {
		const lost = (pan: number, pitch: number, phase: number): number => Array.from({ length: 64 }, (_, i) => Math.abs((((pan + phase + i * pitch) % 1) + 1) % 1 - 0.5) < 1 / 128).filter(Boolean).length;
		for (const pan of [10, 10.5, 11, 11.5, 10 + 1 / 64, 10.25 + 1 / 64]) {
			const r = rig(1, 1, pan, pan, { x: 0, y: 0 }, 25.6), read = (n: string): number => Number.parseFloat(r.o.paperWritten.get(`--handwriting-paper-${n}`)), pitch = read("pitch");
			expect([read("rule"), pitch], "premise: a line of one px, rows of 25 19/32").toEqual([1, 25.59375]);
			for (const v of r.written()) expect(lost(Number.parseFloat(v!), pitch, 0), `lines lost at a pan of ${pan}`).toBeLessThanOrEqual(lost(pan, pitch, 0));
			expect(r.written(), `at a pan of ${pan}`).toEqual([`${pan}px`, `${pan}px`]);
		}
	});

	it("a row height the theme writes itself: the page's exact pan", () => {
		const r = rig(1, 1, 10.5, 5.5);
		r.o.paperWritten.delete("--handwriting-paper-pitch");
		r.o.writePaperPan();
		expect(r.written()).toEqual(["10.5px", "5.5px"]);
	});

	it("a page with no pan writes none, whatever the phase was moved by", () => {
		expect(rig(1, 1, 0, 0, { x: 0.5, y: -0.49 }).written()).toEqual([undefined, undefined]);
	});

	it("a pan that comes to no px stays written, so a new phase finds it", () => {
		const r = rig(1, 1, 0.4, 0);
		expect(r.written()).toEqual(["0px", undefined]);
		r.o.paperSnapResidual = { x: -0.3, y: 0 };
		if (r.o.paperPanWritten) r.o.writePaperPan();
		expect(r.written()).toEqual(["1px", undefined]);
	});

	it("a zoom that runs keeps its own exact place", () => {
		const r = rig(1, 1, 10.5, 5.5, { x: 0.25, y: 0 });
		r.o.pinchPreview = true;
		r.o.writePaperPan();
		expect(r.written()).toEqual(["10.25px", "5.5px"]);
	});
});
