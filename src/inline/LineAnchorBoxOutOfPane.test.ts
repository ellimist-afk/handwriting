import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const LINES = 10;
const PITCH = 40;
const OVER = 24;
const WIDTH = 600;
const doc = Text.of(Array.from({ length: LINES }, (_, i) => `line ${i + 1} words`));

function strokeAt(id: string, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: 10 + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

type Req = { key: object; read: () => unknown; write: (m: unknown) => void };
const layoutUpdate = { transactions: [], docChanged: false, geometryChanged: true, heightChanged: true, viewportChanged: false, startState: { doc }, state: { doc }, changes: undefined } as unknown as ViewUpdate;

function rig(path: string) {
	const at = { up: 0 };
	const layout = (): LineLayout => ({ lines: doc.lines, lineText: (n) => doc.line(n).text, lineTop: (n) => (n - 1) * PITCH - at.up, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
	const src = [2, 5].map((n) => strokeAt(`s${n}`, (n - 1) * PITCH + OVER + 4));
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.strokes = src;

	const frames: Array<() => void> = [];
	const win = { requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => undefined, setTimeout: () => 1, clearTimeout: () => undefined };
	const measures = new Map<object, Req>(), document = { visibilityState: "visible", defaultView: win };
	const content = { offsetWidth: WIDTH, offsetHeight: LINES * PITCH, childNodes: [] as unknown[], getBoundingClientRect: () => ({ left: 0, top: 0, width: content.offsetWidth, height: content.offsetWidth ? LINES * PITCH : 0 }) };
	content.childNodes = Array.from({ length: LINES }, (_, i) => ({
		parentNode: content, nodeType: 1, classList: { contains: (c: string) => c === "cm-line" },
		getBoundingClientRect: () => ({ top: content.offsetWidth ? i * PITCH + OVER - at.up : 0 }),
	}));
	const view = {
		scaleY: 1, state: { doc }, viewport: { from: 0, to: doc.length }, inView: true, hasFocus: true, documentTop: 0, contentDOM: content, dom: { isConnected: true, ownerDocument: document },
		domAtPos: (pos: number) => ({ node: content, offset: doc.lineAt(pos).number - 1 }), requestMeasure: (req: Req) => { measures.set(req.key, req); },
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, { lineAnchorState: anchors, view, cssScale: 1, scale: 1, fontZoom: 1, filePath: () => path, lineAnchorsMoved: () => {}, lineAnchorPassTimer: 1, lineDrawnAt: 0, destroyed: false });
	function frame(): boolean {
		const own = frames.splice(0);
		for (const f of own) f();
		const reqs = [...measures.values()];
		measures.clear();
		const read = reqs.map((r) => r.read());
		reqs.forEach((r, i) => r.write(read[i]));
		return own.length + reqs.length > 0;
	}
	const pen = (s: InkStroke) => { if (!src.includes(s)) src.push(s); overlay.anchorNewInk(path, [s]); };
	for (const s of src) anchors.anchorNew(path, s);
	anchors.tracks(path, src);
	anchors.drawn(1, LINES);
	overlay.requestLineBoxes();
	for (let i = 0; i < 4; i++) frame();
	for (const s of src) anchors.anchorNew(path, s);
	const save = vi.spyOn(inlineInk, "save").mockImplementation(() => {});
	expect(src.map((s) => s.lineAnchor?.line), "premise: each stroke is on its line").toEqual([2, 5]);
	expect(src.map((s) => s.lineAnchor?.top), "premise: each anchor stands on its line's box").toEqual([PITCH + OVER, 4 * PITCH + OVER]);
	return { at, overlay, anchors, view, document, content, src, frame, frames, measures, save, pen, dy: () => src.map((s) => anchors.dyOf(s)) };
}
function linesMove(r: ReturnType<typeof rig>): number {
	const before = r.anchors.boxCounts.measures;
	r.at.up = 60;
	r.overlay.updateLineAnchors(layoutUpdate);
	return before;
}

afterEach(() => { vi.restoreAllMocks(); });

describe("the lines' boxes while the text is scrolled out of the pane", () => {
	it("are read once for a change of the lines' heights, so each stroke stays on its line; nothing is read at rest and nothing is saved", () => {
		const r = rig("box-out-shown.md");
		r.view.inView = false;
		const before = linesMove(r), anchors = r.src.map((s) => ({ ...s.lineAnchor }));
		expect(r.frame(), "premise: the change asked for a read").toBe(true);
		expect(r.dy(), "each stroke went up with its line").toEqual([-60, -60]);
		for (let i = 0; i < 30; i++) r.frame();
		expect(r.anchors.boxCounts.measures - before, "reads for the change and over 30 frames at rest").toBe(1);
		expect(r.src.map((s) => ({ ...s.lineAnchor })), "the anchors are as they were").toEqual(anchors);
		expect(r.save, "saves").not.toHaveBeenCalled();
	});

	it("are not read in a hidden window, and no later frame is asked for", () => {
		const r = rig("box-out-hidden.md");
		r.view.inView = false;
		r.document.visibilityState = "hidden";
		const before = linesMove(r);
		r.frame();
		expect(r.frames.length, "frames asked for").toBe(0);
		for (let i = 0; i < 30; i++) r.frame();
		expect(r.anchors.boxCounts.measures - before, "reads").toBe(0);
		expect(r.save, "saves").not.toHaveBeenCalled();
	});

	it("are not read in a pane with no layout, and no later frame is asked for", () => {
		const r = rig("box-out-no-layout.md");
		r.view.inView = false;
		r.content.offsetWidth = 0;
		const before = linesMove(r);
		r.frame();
		expect(r.frames.length, "frames asked for").toBe(0);
		for (let i = 0; i < 30; i++) r.frame();
		expect(r.anchors.boxCounts.measures - before, "reads").toBe(0);
		expect(r.save, "saves").not.toHaveBeenCalled();
	});

	it("are not read once the overlay is gone, and no later frame is asked for", () => {
		const r = rig("box-out-gone.md");
		r.view.inView = false;
		const before = linesMove(r);
		Object.assign(r.overlay, { cssScale: 2, destroyed: true });
		expect(r.frame(), "premise: its read was still asked for").toBe(true);
		expect(r.frames.length, "frames asked for").toBe(0);
		for (let i = 0; i < 30; i++) r.frame();
		expect(r.anchors.boxCounts.measures - before, "reads").toBe(0);
		expect(r.save, "saves").not.toHaveBeenCalled();
	});

	it("are not asked for by a frame that was waiting when the overlay went", () => {
		const r = rig("box-out-gone-waiting.md");
		r.view.inView = false;
		linesMove(r);
		Object.assign(r.overlay, { cssScale: 2 });
		r.frame();
		expect(r.frames.length, "premise: the read waits for the scale, a frame is asked for").toBe(1);
		Object.assign(r.overlay, { destroyed: true });
		for (const f of r.frames.splice(0)) f();
		expect(r.measures.size, "measures asked for").toBe(0);
	});

	it("save the note once for a stroke just made whose line was never read, with the line's place; the old strokes' anchors stay", () => {
		const r = rig("box-out-fresh.md"), old = r.src.map((s) => ({ ...s.lineAnchor }));
		const fresh = strokeAt("fresh", 6 * PITCH + OVER + 4);
		r.pen(fresh);
		expect({ line: fresh.lineAnchor!.line, top: fresh.lineAnchor!.top }, "premise: taken on line 7, where the height map has it").toEqual({ line: 7, top: 6 * PITCH });
		r.view.inView = false;
		for (let i = 0; i < 30; i++) r.frame();
		expect(fresh.lineAnchor!.top, "its anchor stands on the line's box").toBe(6 * PITCH + OVER);
		expect(r.anchors.dyOf(fresh), "it is shown where it was made").toBe(0);
		expect(r.src.slice(0, 2).map((s) => ({ ...s.lineAnchor })), "the old strokes' anchors").toEqual(old);
		expect(r.save, "saves").toHaveBeenCalledTimes(1);
	});
});
