/** A recorded lasso move, its undo and a zoom write lasso, undo and zoom rows, each with the store and painted counts. */
import { afterEach, describe, expect, it } from "vitest";
import { undo } from "@codemirror/commands";
import type { Transaction } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { setDiagnosticsEnabled } from "./DiagSwitch";
import { clearInlinePenTrace, formatInlinePenTrace } from "../inline/InlinePenRouterTrace";
import { openMixRig, type MixRig } from "../inline/overlayRig.testutil";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { NoteZoomControls } from "../inline/NoteZoomControls";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { PenSample } from "../input/PointerRouter";

type P = { x: number; y: number };

/** Three strokes under the pane's centre, in note px. */
function stroke(i: number): InkStroke {
	const points = [0, 1, 2, 3].map((j) => ({ x: 360 + i * 20 + j * 4, y: 380 + (j % 2) * 6, pressure: 0.5, t: j * 8 }));
	return { id: `s${i}`, tool: "pen", color: `#a0000${i}`, width: DEFAULT_PEN.baseWidth, points, bbox: computeBBox(points, DEFAULT_PEN.baseWidth), createdAt: i };
}

const NUM = "-?\\d+(?:\\.\\d+)?";
const BOX = `box x=${NUM} y=${NUM} w=${NUM} h=${NUM}`;
const COUNTS = "; store=3 painted=(?:\\d+|\\?)$";

const rows = (type: string): string[] =>
	formatInlinePenTrace()
		.split("\n")
		.filter((line) => new RegExp(`ms {2}${type} `).test(line));

/** The rig's pen, as the lasso mix cell drives it: down, a frame per move, up. */
function pen(rig: MixRig) {
	const o = rig.overlay as Record<string, any>;
	let t = 0;
	const sample = (w: P): PenSample => {
		const s = o.camera.worldToScreen(w.x, w.y) as P;
		return { x: s.x, y: s.y, pressure: 0.5, timestamp: ++t * 8, tiltX: 0, tiltY: 0 };
	};
	const settle = () => {
		for (let i = 0; i < 20 && rig.mix.frame() > 0; i++);
	};
	return (from: P, path: P[]): void => {
		o.mode = "lasso";
		o.lassoDown(sample(from), "pen");
		for (const p of path) {
			o.lassoMove([sample(p)], false);
			settle();
		}
		o.mode = "ink";
		o.lassoUp(false);
		settle();
	};
}

/** A ring around `b`, four points a side. */
function ring(b: BBox): P[] {
	const out: P[] = [];
	for (let i = 0; i <= 4; i++) out.push({ x: b.x + (b.width * i) / 4, y: b.y });
	for (let i = 1; i <= 4; i++) out.push({ x: b.x + b.width, y: b.y + (b.height * i) / 4 });
	for (let i = 1; i <= 4; i++) out.push({ x: b.x + b.width - (b.width * i) / 4, y: b.y + b.height });
	for (let i = 1; i <= 4; i++) out.push({ x: b.x, y: b.y + b.height - (b.height * i) / 4 });
	return out;
}

/** The editor's undo through the overlay's own update, on the note it last saw, its root check answered yes. */
function undoThroughUpdate(rig: MixRig): boolean {
	const o = rig.overlay as Record<string, any>;
	const view = o.view as Record<string, unknown>;
	const startState = rig.mix.state();
	o.lastPath = rig.path;
	o.ownsMarkdownEditorRoot = () => true;
	try {
		return undo({
			state: startState,
			dispatch: (tr: Transaction) => {
				Object.defineProperty(view, "state", { get: () => tr.state, configurable: true });
				o.update({ transactions: [tr], docChanged: tr.docChanged, state: tr.state, startState, view } as unknown as ViewUpdate);
			},
		});
	} finally {
		delete o.ownsMarkdownEditorRoot;
	}
}

/** The zoom bar on fake elements, over the rig's overlay; returns a click on the named button. */
function zoomBar(rig: MixRig): { click(label: string): void; destroy(): void } {
	const o = rig.overlay as Record<string, any>;
	const clicks = new Map<string, () => void>();
	const el: Record<string, unknown> = {
		createDiv: () => el,
		createEl: (_tag: string, opts: { attr?: Record<string, string> }) => {
			const label = opts.attr?.["aria-label"] ?? "";
			return {
				disabled: false,
				textContent: "",
				addEventListener: (type: string, fn: () => void) => {
					if (type === "click") clicks.set(label, fn);
				},
			};
		},
		addEventListener() {},
		toggleClass() {},
		addClass() {},
		removeClass() {},
		hasClass: () => false,
		setAttr() {},
		remove() {},
	};
	const controls = new NoteZoomControls(el as unknown as HTMLElement, {
		noteViewport: {
			getNoteViewportState: () => o.getNoteViewportState(),
			zoomNoteBy: (f: number) => o.zoomNoteBy(f),
			resetNoteZoom: () => o.resetNoteZoom(),
			fitHandwriting: () => o.fitHandwriting(),
		},
		notePath: () => o.filePath(),
	} as never);
	return {
		click(label) {
			const fn = clicks.get(label);
			if (!fn) throw new Error(`no zoom bar button labelled ${label}`);
			fn();
		},
		destroy: () => controls.destroy(),
	};
}

let open: MixRig | null = null;
afterEach(() => {
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	if (open) inlineInk.handleDelete(open.path);
	open = null;
});

/** Loop the three strokes, drag them, undo the drag, then one tap of the zoom bar's +. */
async function moveUndoZoom(): Promise<{ rig: MixRig; selected: number; undone: boolean; zoomed: [number, number] }> {
	const rig = (open = await openMixRig([0, 1, 2].map(stroke)));
	const o = rig.overlay as Record<string, any>;
	// The real selection redraw, with no insert space preview, in place of the rig's.
	delete o.redrawSelectionUI;
	o.spacePreview = null;
	o.spacePlan = null;
	const drive = pen(rig);
	drive({ x: 345, y: 365 }, ring({ x: 345, y: 365, width: 90, height: 40 }).slice(1));
	const selected = o.selection.size as number;
	const box = o.selectionBounds() as BBox;
	const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	drive(c, [1, 2, 3, 4].map((i) => ({ x: c.x + 7.5 * i, y: c.y + 5 * i })));
	const undone = undoThroughUpdate(rig);
	const bar = zoomBar(rig);
	const before = o.pinchScaleNow as number;
	bar.click("Zoom in");
	bar.destroy();
	return { rig, selected, undone, zoomed: [before, o.pinchScaleNow as number] };
}

describe("lasso, undo and zoom record rows", () => {
	it("a recorded lasso move, its undo and a zoom give lasso, undo and zoom rows, each with the store and painted counts", async () => {
		setDiagnosticsEnabled(true);
		clearInlinePenTrace();
		const { selected, undone, zoomed } = await moveUndoZoom();
		expect(selected, "precondition: the loop selected the three strokes").toBe(3);
		expect(undone, "precondition: the undo took a step").toBe(true);
		expect(zoomed[1], "precondition: the + tap zoomed").toBeGreaterThan(zoomed[0]);

		const lasso = rows("lasso");
		const want = [
			new RegExp(`select: 3 strokes, ${BOX}${COUNTS}`),
			new RegExp(`drag start: move, 3 strokes, picture=(?:yes|no), ${BOX}${COUNTS}`),
			new RegExp(`drag end: move dx=${NUM} dy=${NUM}${COUNTS}`),
			new RegExp(`write move: 3 strokes, dx=${NUM} dy=${NUM}, ${BOX}${COUNTS}`),
		];
		for (const re of want) expect(lasso.some((r) => re.test(r)), `a lasso row matching ${re}\n${lasso.join("\n")}`).toBe(true);
		const order = want.map((re) => lasso.findIndex((r) => re.test(r)));
		expect(order, "select, drag start, drag end, write move, in that order").toEqual([...order].sort((a, b) => a - b));

		const history = rows("ink-history");
		expect(history, "one undo row").toHaveLength(1);
		expect(history[0]).toMatch(new RegExp(`undo: move, 3 strokes${COUNTS}`));

		const zoom = rows("zoom");
		expect(zoom, "one zoom row for one tap").toHaveLength(1);
		expect(zoom[0]).toMatch(new RegExp(`from 100\\.0% to ${(zoomed[1] * 100).toFixed(1).replace(".", "\\.")}%, via bar${COUNTS}`));
		expect(rows("toolbar-press")).toEqual([expect.stringMatching(/zoom bar: zoom in$/)]);

		const all = [...lasso, ...history, ...zoom].join("\n");
		expect(all, "no note path in the rows").not.toMatch(/mix-\d+|\.md/);
	});

	it("with recording off the same steps write none of these rows", async () => {
		clearInlinePenTrace();
		const { selected, undone, zoomed } = await moveUndoZoom();
		expect([selected, undone, zoomed[1] > zoomed[0]], "precondition: the same steps ran").toEqual([3, true, true]);
		for (const type of ["lasso", "ink-history", "zoom", "toolbar-press"]) expect(rows(type), type).toEqual([]);
	});
});
