import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { inlineInk, inkOverlayExtension, overlayForPath } from "../../src/inline/InkOverlay";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

installObsidianDom();
const ids = new Map<string, string>();
inlineInk.attachHost({
	readPageId: path => ids.get(path) ?? null,
	claimId: async (path, id) => { ids.set(path, id); return { pageId: id }; },
	loadSidecar: async () => null,
	scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {},
});
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise<void>(r => requestAnimationFrame(() => r())); };

function committedCanvas(overlay: { committedCanvas?: HTMLCanvasElement }): HTMLCanvasElement {
	const c = overlay.committedCanvas;
	if (!c) throw new Error("committed canvas missing");
	return c;
}
function alphaStats(c: HTMLCanvasElement): { peakAlpha: number; countAtLeast128: number; countAboveZero: number } {
	const ctx = c.getContext("2d");
	if (!ctx || c.width === 0 || c.height === 0) return { peakAlpha: 0, countAtLeast128: 0, countAboveZero: 0 };
	const d = ctx.getImageData(0, 0, c.width, c.height).data;
	let peakAlpha = 0, countAtLeast128 = 0, countAboveZero = 0;
	for (let i = 3; i < d.length; i += 4) {
		const a = d[i]!;
		if (a > peakAlpha) peakAlpha = a;
		if (a >= 128) countAtLeast128++;
		if (a > 0) countAboveZero++;
	}
	return { peakAlpha, countAtLeast128, countAboveZero };
}

async function oneStrokeAt(targetZoom: number, label: string, pressure: number) {
	const path = `ribbon-floor-${label}.md`, pageId = `ribbon-floor-${label}`;
	ids.set(path, pageId);
	surfaceExtents.grow(path, { x: 2000, y: 2000 });
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "workspace-leaf-content camera-proof-pane";
	pane.style.cssText = "width:640px;height:480px;display:flex;flex:0 0 640px;overflow:hidden;";
	const host = pane.appendChild(document.createElement("div"));
	host.className = "markdown-source-view camera-proof";
	host.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;display:flex;flex:1 1 auto;overflow:hidden;";
	const view = new EditorView({
		parent: host,
		state: EditorState.create({
			doc: "untitled repro", extensions: [
				EditorView.lineWrapping,
				editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })),
				inkOverlayExtension(),
				EditorView.theme({ "&": { width: "640px", height: "480px" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } }),
			],
		}),
	});
	await settle();
	const overlay = overlayForPath(path)! as any;
	if (!overlay) throw new Error(`overlay missing: ${label}`);
	let steps = 0;
	while (overlay.pinchScaleNow > targetZoom * 1.0001 && steps < 20) { overlay.zoomNoteBy(.5); await settle(); steps++; }
	const zoomBefore = overlay.pinchScaleNow;
	const rect = pane.getBoundingClientRect();
	const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
	setPenInk(true);
	const t = document.elementFromPoint(cx, cy);
	if (!t) return { label, zoomBefore, targetZoom, steps, error: "no element at point", stats: null as any };
	for (const [type, x, y, buttons, p] of [["pointerdown", cx, cy, 1, pressure], ["pointermove", cx + 20, cy + 20, 1, pressure], ["pointerup", cx + 20, cy + 20, 0, 0]] as const)
		t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 700 + steps, clientX: x, clientY: y, buttons, pressure: p }));
	await settle();
	const strokeCount = inlineInk.strokes(path).length;
	const stats = alphaStats(committedCanvas(overlay));
	const backing = overlay.committedBacking;
	const dpr = overlay.dpr;
	view.destroy(); pane.remove();
	return { label, zoomBefore, targetZoom, steps, strokeCount, pressure, backing, dpr, stats };
}

async function lockedStaleBackingCheck(pressure: number) {
	const control = await oneStrokeAt(0.125, `locked-control-${pressure}`, pressure);
	const path = `ribbon-floor-locked-${pressure}.md`, pageId = `ribbon-floor-locked-${pressure}`;
	ids.set(path, pageId);
	surfaceExtents.grow(path, { x: 2000, y: 2000 });
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "workspace-leaf-content camera-proof-pane";
	pane.style.cssText = "width:640px;height:480px;display:flex;flex:0 0 640px;overflow:hidden;";
	const host = pane.appendChild(document.createElement("div"));
	host.className = "markdown-source-view camera-proof";
	host.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;display:flex;flex:1 1 auto;overflow:hidden;";
	const view = new EditorView({
		parent: host,
		state: EditorState.create({
			doc: "untitled repro", extensions: [
				EditorView.lineWrapping,
				editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })),
				inkOverlayExtension(),
				EditorView.theme({ "&": { width: "640px", height: "480px" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } }),
			],
		}),
	});
	await settle();
	const overlay = overlayForPath(path)! as any;
	let steps = 0;
	while (overlay.pinchScaleNow > 0.125 * 1.0001 && steps < 20) { overlay.zoomNoteBy(.5); await settle(); steps++; }
	const backingBeforeMutation = overlay.committedBacking;
	overlay.cssScale = 8;
	const rect = pane.getBoundingClientRect();
	const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
	setPenInk(true);
	const t = document.elementFromPoint(cx, cy);
	if (!t) return { error: "no element at point" };
	for (const [type, x, y, buttons, p] of [["pointerdown", cx, cy, 1, pressure], ["pointermove", cx + 20, cy + 20, 1, pressure], ["pointerup", cx + 20, cy + 20, 0, 0]] as const)
		t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 900, clientX: x, clientY: y, buttons, pressure: p }));
	await settle();
	const backingAfterMutation = overlay.committedBacking;
	const stats = alphaStats(committedCanvas(overlay));
	view.destroy(); pane.remove();
	return { control: control.stats, mutated: stats, backingBeforeMutation, backingAfterMutation, mutatedCssScale: 8 };
}
(window as any).ribbonWidthFloorLockedCheck = lockedStaleBackingCheck;

async function run() {
	const at100Default = await oneStrokeAt(1, "100-default", 0.5);
	const at12_5Default = await oneStrokeAt(0.125, "12.5-default", 0.5);
	const at100Thin = await oneStrokeAt(1, "100-thin", 0.05);
	const at12_5Thin = await oneStrokeAt(0.125, "12.5-thin", 0.05);
	return { at100Default, at12_5Default, at100Thin, at12_5Thin };
}
(window as any).ribbonWidthFloorRun = run;

import { fillRibbon } from "../../src/ink/RibbonRenderer";
import type { RibbonPt } from "../../src/ink/Ribbon";
async function identityAt100() {
	const pts: RibbonPt[] = [
		{ x: 10, y: 10, hw: 1.1 }, { x: 40, y: 15, hw: 1.32 }, { x: 70, y: 40, hw: 0.33 }, { x: 90, y: 60, hw: 1.32 },
	];
	const cam = { x: 0, y: 0, zoom: 1 };
	const make = () => { const c = document.createElement("canvas"); c.width = 200; c.height = 200; return c; };
	const a = make(), b = make();
	fillRibbon(a.getContext("2d")!, cam, pts, "#000000", false, undefined);
	fillRibbon(b.getContext("2d")!, cam, pts, "#000000", false, { backing: 1, dpr: 1 });
	const da = a.getContext("2d")!.getImageData(0, 0, 200, 200).data;
	const db = b.getContext("2d")!.getImageData(0, 0, 200, 200).data;
	let identical = da.length === db.length;
	let firstDiffAt = -1;
	if (identical) {
		for (let i = 0; i < da.length; i++) {
			if (da[i] !== db[i]) { identical = false; firstDiffAt = i; break; }
		}
	}
	return { identical, firstDiffAt, length: da.length };
}
(window as any).ribbonWidthFloorIdentity = identityAt100;
