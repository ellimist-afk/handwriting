// On an iPad in Infinite Canvas a band move and a pan bake at rest draw no canvas onto itself and paint the layer whole.
import { afterEach, describe, expect, it } from "vitest";
import { Platform } from "obsidian";
import { Text } from "@codemirror/state";
import { committedRepaintPlan, InkOverlayPlugin, type RasterCamera } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { DamageLedger } from "../ink/DamageLedger";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { clearScrollProbe, formatScrollProbe } from "./ScrollProbe";
import { fakeCanvas, openRepaintRig, type FakeCanvas, type RigHooks } from "./overlayRig.testutil";

type Host = "desktop" | "ipad" | "iphone" | "android-tablet" | "ipad-canvas-off";
const HOOKS: RigHooks = { onCommittedDraw: () => {}, onPostDraw: () => {} };
const FLAGS = { isIosApp: Platform.isIosApp, isTablet: Platform.isTablet };

function setHost(host: Host): void {
	Platform.isIosApp = host === "ipad" || host === "iphone" || host === "ipad-canvas-off";
	Platform.isTablet = host === "ipad" || host === "android-tablet" || host === "ipad-canvas-off";
}

function canvasOn(host: Host): boolean {
	return host !== "ipad-canvas-off";
}

function selfCopies(layers: readonly FakeCanvas[]): number {
	return layers.reduce((n, c) => n + c.images.filter((src) => src === c.el).length, 0);
}

/** A scroll past the band's slack and inside its height, through one real repaint; with a stroke down when `stroke`. */
async function bandMove(host: Host, stroke: boolean): Promise<{ copies: number; line: string }> {
	const r = await openRepaintRig(3, HOOKS, { sized: true, dpr: 2 });
	const o = r.overlay as Record<string, unknown> & { frame: { begin(): void; end(): void } };
	Object.assign(o, { canvasMode: canvasOn(host), predReal: [], predLastTail: [] });
	const c = r.canvases!;
	const layers = [c.committed, c.highlight, c.wet, c.highlightWet, c.tail];
	const before = selfCopies(layers);
	setHost(host);
	setDiagnosticsEnabled(true);
	clearScrollProbe();
	if (stroke) o.frame.begin();
	r.scrollTo(700);
	r.repaintNow();
	if (stroke) o.frame.end();
	const lines = formatScrollProbe().split("\n").filter((l) => / repaint {2}\+/.test(l));
	setDiagnosticsEnabled(false);
	return { copies: selfCopies(layers) - before, line: lines.at(-1) ?? "" };
}

const LINES = 40, LH = 40, ZOOM = 0.5, BACKING = 1, PAST_TOP = 37.3;
const LAST: RasterCamera = { x: 0, y: 100, zoom: ZOOM };

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

/** A pan bake at 50 percent with the page held past its top edge, as repaint() runs it (BakeCarryFreeCount.test.ts's rig). */
function panBake(host: Host, path: string): { copies: number; work: string } {
	const text = Array.from({ length: LINES }, (_, i) => `line ${i + 1} words`).join("\n");
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.strokes = [strokeAt("f1", 10, 20 * LH + 1), strokeAt("f2", 60, 22 * LH + 1)];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const state = { doc: Text.of(text.split("\n")) };
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => (n - 1) * LH, pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
	anchors.drawn(1, LINES);
	anchors.drawn(1, LINES, true, true);
	anchors.strokesFor(path, inlineInk.strokes(path));
	const committed = fakeCanvas([]), highlight = fakeCanvas([]);
	committed.el.width = highlight.el.width = 1600;
	committed.el.height = highlight.el.height = 2000;
	const damage = new DamageLedger();
	// The last whole paint took the ledger's first-paint mark.
	damage.take();
	const o = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin & Record<string, unknown>;
	Object.assign(o, {
		lineAnchorState: anchors, fontZoom: ZOOM, cssScale: ZOOM, cssWidth: 800, cssHeight: 1000, dpr: 2, committedBacking: BACKING,
		rasterPan: { x: 0, y: 0 }, viewportPan: { x: 0, y: PAST_TOP }, lastPaintCam: { ...LAST }, camera: { snapshot: { ...LAST } },
		spaceSnapshot: null, canvasMode: canvasOn(host), highlightPairDeferred: false, damage,
		committedCanvas: committed.el, highlightCanvas: highlight.el, committedCtx: committed.el.getContext("2d"), highlightCtx: highlight.el.getContext("2d"),
		view: { scaleY: 1, state, lineBlockAt: (pos: number) => ({ top: (state.doc.lineAt(pos).number - 1) * LH, bottom: state.doc.lineAt(pos).number * LH }), dispatch: () => {} },
		filePath: () => path, requestFollowMeasure: () => {}, scheduleRepaint: () => {},
	});
	anchors.follow.setList(inlineInk.attachments(path));
	const strokes = o.committedStrokes(o.freeStrokes(path));
	o.paintedStrokeCount = strokes.length;
	setHost(host);
	const to = o.rasterPanTarget();
	o.rasterPan = to;
	const cam = { x: LAST.x - to.x / ZOOM, y: LAST.y - to.y / ZOOM, zoom: ZOOM };
	(o.camera as { snapshot: RasterCamera }).snapshot = cam;
	o.carryBakedPan(cam, strokes.length);
	const plan = committedRepaintPlan(o.lastPaintCam, cam, damage.take(), BACKING);
	return { copies: selfCopies([committed, highlight]), work: plan.work === "all" ? "all" : `${plan.work.length} rect` };
}

describe("an iPad in Infinite Canvas copies no canvas onto itself at rest", () => {
	afterEach(() => {
		Platform.isIosApp = FLAGS.isIosApp;
		Platform.isTablet = FLAGS.isTablet;
		setDiagnosticsEnabled(false);
		clearScrollProbe();
	});

	it("band move and pan bake: no self-copy on an iPad, the layer painted whole; a desktop and a stroke still carry", async () => {
		const desk = await bandMove("desktop", false);
		expect(desk.copies, `premise: a desktop band move carries its pixels; probe: ${desk.line}`).toBeGreaterThan(0);
		expect(desk.line, "premise: the probe line names the carry").toContain(" band=moved carry=yes");
		const deskPan = panBake("desktop", "band-carry-pan-desktop.md");
		expect(deskPan.copies, "premise: a desktop pan bake at 50 percent carries its pixels").toBe(2);
		expect(deskPan.work, "premise: the carried frame owes only the uncovered strip").not.toBe("all");
		const ipad = await bandMove("ipad", false);
		const pen = await bandMove("ipad", true);
		const ipadPan = panBake("ipad", "band-carry-pan-ipad.md");
		const seen = {
			bandSelfCopies: ipad.copies,
			bandFrame: / work=all band=moved carry=no /.test(ipad.line) ? "whole, moved, no carry" : ipad.line,
			panSelfCopies: ipadPan.copies,
			panFrame: ipadPan.work,
			strokeStillCarries: pen.copies > 0,
		};
		expect(seen, "an iPad at rest: no self-copy on either road, the layer painted whole; under a stroke the carry stays").toEqual({
			bandSelfCopies: 0,
			bandFrame: "whole, moved, no carry",
			panSelfCopies: 0,
			panFrame: "all",
			strokeStillCarries: true,
		});
	});

	it("an iPhone, an Android tablet and an iPad with Infinite Canvas off still carry on both roads at rest", async () => {
		const seen: Record<string, { band: string; pan: string }> = {};
		for (const host of ["iphone", "android-tablet", "ipad-canvas-off"] as const) {
			const band = await bandMove(host, false);
			const pan = panBake(host, `band-carry-pan-${host}.md`);
			seen[host] = {
				band: band.copies > 0 && band.line.includes(" band=moved carry=yes") ? "carried" : `${band.copies} self-copies; ${band.line}`,
				pan: pan.copies === 2 && pan.work !== "all" ? "carried" : `${pan.copies} self-copies, ${pan.work}`,
			};
		}
		expect(seen, "each of these hosts carries its pixels on the band and pan roads, as before").toEqual({
			iphone: { band: "carried", pan: "carried" },
			"android-tablet": { band: "carried", pan: "carried" },
			"ipad-canvas-off": { band: "carried", pan: "carried" },
		});
	});
});
