import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { inlineInk, inkOverlayExtension, overlayForPath, setInkSizeMult, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

// Painted thickness of one pen stroke at 800% zoom: on the wet layer before the lift, on the committed layer after.
installObsidianDom();
const ids = new Map<string, string>();
inlineInk.attachHost({
	readPageId: path => ids.get(path) ?? null,
	claimId: async (path, id) => { ids.set(path, id); return { pageId: id }; },
	loadSidecar: async () => null,
	scheduleSidecar: () => {}, scheduleSidecarNow: async () => {}, notify: () => {},
});
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const settle = async () => { for (let i = 0; i < 8; i++) await frame(); };

/** Ink coverage across one screen column, in device px: alpha summed over the rows near `sy`, scaled from backing to device. */
function coverage(c: HTMLCanvasElement | undefined, sx: number, sy: number, reachCss: number): number {
	if (!c || c.width === 0 || c.height === 0) return 0;
	const rect = c.getBoundingClientRect();
	if (rect.width === 0 || rect.height === 0) return 0;
	const ctx = c.getContext("2d");
	if (!ctx) return 0;
	const sxB = c.width / rect.width, syB = c.height / rect.height;
	const bx = Math.floor((sx - rect.left) * sxB);
	const y0 = Math.max(0, Math.floor((sy - reachCss - rect.top) * syB));
	const y1 = Math.min(c.height, Math.ceil((sy + reachCss - rect.top) * syB));
	if (bx < 0 || bx >= c.width || y1 <= y0) return 0;
	let sum = 0, cols = 0;
	for (const dx of [-2, -1, 0, 1, 2]) {
		const x = bx + dx;
		if (x < 0 || x >= c.width) continue;
		const d = ctx.getImageData(x, y0, 1, y1 - y0).data;
		let a = 0;
		for (let i = 3; i < d.length; i += 4) a += d[i]! / 255;
		sum += a; cols++;
	}
	return cols === 0 ? 0 : (sum / cols) * devicePixelRatio / syB;
}

async function strokeAt(mult: number, label: string) {
	const path = `fine-pen-${label}.md`, pageId = `fine-pen-${label}`;
	ids.set(path, pageId);
	surfaceExtents.grow(path, { x: 2000, y: 2000 });
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "workspace-leaf-content camera-proof-pane";
	pane.style.cssText = "width:640px;height:480px;display:flex;flex:0 0 640px;overflow:hidden;";
	const host = pane.appendChild(document.createElement("div"));
	host.className = "markdown-source-view camera-proof";
	host.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;display:flex;flex:1 1 auto;overflow:hidden;";
	// Infinite Canvas and pen ink on before the note mounts: a note zooms only with the canvas on, and the zoom step is refused without it.
	setScrollExpansionEnabled(true);
	setPenInk(true);
	const view = new EditorView({
		parent: host,
		state: EditorState.create({
			doc: "fine pen", extensions: [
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
	for (let i = 0; i < 60 && !overlay.lineAnchors?.sig; i++) await frame();
	const canvas = overlay.canvasModeOn(), busy = overlay.getNoteViewportState().busy;
	// One zoom bar step from 100 percent to 800, then the zoom at rest: no settle hold, no preview, no repaint owed.
	const stepped = overlay.zoomNoteBy(8);
	let steps = 0;
	while (steps < 120 && !(overlay.pinchScaleNow === 8 && overlay.panAnchorHold === null && !overlay.pinchPreview && !overlay.repaintQueued)) { await frame(); steps++; }
	await settle();
	const zoom = overlay.pinchScaleNow;
	setInkSizeMult("pen", mult);
	const rect = pane.getBoundingClientRect();
	const y = rect.y + rect.height / 2, x0 = rect.x + 160, x1 = rect.x + 480;
	const t = document.elementFromPoint(x0, y);
	if (!t) throw new Error("no element at the stroke start");
	const pe = (type: string, x: number, buttons: number, pressure: number) =>
		t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 41, clientX: x, clientY: y, buttons, pressure }));
	pe("pointerdown", x0, 1, 0.5);
	for (let x = x0 + 8; x <= x1; x += 8) { pe("pointermove", x, 1, 0.5); await frame(); }
	await frame(); await frame();
	const mid = (x0 + x1) / 2, reach = 40;
	const wet = Math.max(coverage(overlay.wetCanvas, mid, y, reach), coverage(overlay.tailCanvas, mid, y, reach));
	const committedBefore = coverage(overlay.committedCanvas, mid, y, reach);
	pe("pointerup", x1, 0, 0);
	await settle();
	const settled = coverage(overlay.committedCanvas, mid, y, reach);
	const wetAfter = coverage(overlay.wetCanvas, mid, y, reach);
	const strokes = inlineInk.strokes(path);
	const width = strokes.length ? strokes[strokes.length - 1]!.width : null;
	const backing = overlay.committedBacking;
	view.destroy(); pane.remove();
	setInkSizeMult("pen", 1);
	return { label, mult, canvas, busy, stepped, zoom, steps, dpr: devicePixelRatio, backing, strokeCount: strokes.length, width, wet, committedBefore, settled, wetAfter };
}

(window as any).finePenRun = async () => ({ control: await strokeAt(1, "control"), bottom: await strokeAt(0.075, "bottom") });
