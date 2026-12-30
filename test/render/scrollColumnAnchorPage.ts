import { EditorState, EditorSelection, StateEffect, StateField, Prec, Compartment } from "@codemirror/state";
import { EditorView, Decoration, WidgetType, type DecorationSet } from "@codemirror/view";
import { Platform } from "obsidian";
import { history } from "@codemirror/commands";
import { inlineInk, inkCanvasReallocs, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setRegularNoteZoomEnabled, pickStripColor, setShapeSnap, setInlineTool, setInkSizeMult, getInlineTool, getInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { contentOriginLeft } from "../../src/inline/ContentOrigin";
import { inkEffect } from "../../src/inline/InkHistory";
import { surfaceExtents, inkFrontier } from "../../src/inline/SurfaceExtent";
import { documentAnchorLadder } from "../../src/inline/DocumentAnchor";
import { bandMargin } from "../../src/inline/ScrollBand";
import { MAX_BACKING_AREA } from "../../src/inline/ZoomScale";
import { setPenInk } from "../../src/inline/PenInk";
import { setDiagnosticsEnabled } from "../../src/diag/DiagSwitch";
import { captureInlinePenTrace, summarizeAcquisitions } from "../../src/inline/InlinePenRouter";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { emptyPage, parsePage, serializePage, type PageData } from "../../src/model/PageData";
import { installZ10Recorder } from "./z10Recorder";
import { reticleVisible } from "../../src/testUtils/ReticleShown";
import { PAGE_GUIDES_CSS } from "./pageGuidesCss";

installObsidianDom();
document.head.appendChild(document.createElement("style")).textContent = PAGE_GUIDES_CSS;

const ids = new Map<string, string>();
const seededInkBoxes: { x: number; y: number; width: number; height: number }[] = [];
const sidecars = new Map<string, string>();
let saveCost: { calls: number; ms: number; bytes: number } | null = null;
const save = (id: string, page: PageData) => {
	const t = performance.now(), bytes = serializePage(page); sidecars.set(id, bytes);
	if (saveCost) { saveCost.calls++; saveCost.ms += performance.now() - t; saveCost.bytes += bytes.length; }
};
inlineInk.attachHost({
	readPageId: p => ids.get(p) ?? null,
	claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id)!, id) : null),
	scheduleSidecar: save,
	scheduleSidecarNow: async (id, p) => save(id, p),
	notify: () => {},
});

let protoRef: object | null = null;
const InkOverlayPluginProto = (): object => {
	if (!protoRef) throw new Error("prototype not captured: mount first");
	return protoRef;
};

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };

const LINE_H = 24;
const PANE_W = 1397.5;
const PANE_H = 800;
const HOST_LEFT = 300;

export type Plant = "none" | "scrollbar" | "recentre" | "wide" | "hscroll" | "ic" | "icwide" | "twofinger" | "preview" | "previewPause" | "previewCommit" | "overscroll" | "minimal" | "overscrollNoIc" | "icToggle" | "icwideToggle" | "leftInk" | "leftInkToggle" | "lag" | "lagNoIc" | "lagDense" | "lagFling" | "lagFlingDense" | "lagCreep" | "bandCost" | "pinchFocal" | "pinchFocalIC" | "pinchPointer";

const LAG_PLANTS: readonly Plant[] = ["lag", "lagNoIc", "lagDense", "lagFling", "lagFlingDense", "lagCreep"];
const isLag = (p: Plant): boolean => LAG_PLANTS.includes(p);

function markerText(view: EditorView, y: number): string | null {
	let best: { el: Element; d: number } | null = null;
	for (const el of Array.from(view.contentDOM.querySelectorAll(".cm-line"))) {
		const r = el.getBoundingClientRect();
		const d = Math.abs((r.top + r.bottom) / 2 - y);
		if (!best || d < best.d) best = { el, d };
	}
	const text = best?.el.textContent ?? null;
	return text && text.length > 0 ? text : null;
}
function markerRect(view: EditorView, text: string): DOMRect | null {
	for (const el of Array.from(view.contentDOM.querySelectorAll(".cm-line"))) {
		if (el.textContent === text) return el.getBoundingClientRect();
	}
	return null;
}

interface Sample {
	at: number;
	scrollTop: number;
	inkOriginX: number | null;
	columnX: number | null;
	offBy: number | null;
	scrollerClientWidth: number;
	sizerLeft: number;
	editorWidth: number;
	scrollLeft: number;
	scrollWidth: number;
	scrollHeight: number;
	grantX: number;
	grantY: number;
	pinchPreview: boolean;
	deferArmed: boolean;
	scale: number;
	cssScale: number;
	fontZoom: number;
	pinchNow: number;
	overflowX: string;
	axisClass: boolean;
	hscrollClass: boolean;
	bandLeft: number;
	camX: number;
	paintX: number | null;
}

let pathForSample = "";
function sample(overlay: any, view: EditorView, sizer: HTMLElement, t0: number): Sample {
	const painted = overlay.lastPaintCam;
	const band = overlay.container as HTMLElement | null;
	const scale = overlay.scale || 1;
	const inkEl = (overlay.inkLayer as HTMLElement | null) ?? band;
	const bandLeft = inkEl ? inkEl.getBoundingClientRect().left : NaN;
	const inkOriginX = painted && band ? bandLeft - painted.x * scale : null;
	const columnX = contentOriginLeft(view.contentDOM);
	return {
		at: Math.round(performance.now() - t0),
		scrollTop: Math.round(view.scrollDOM.scrollTop),
		inkOriginX,
		columnX,
		offBy: inkOriginX !== null && columnX !== null ? inkOriginX - columnX : null,
		scrollerClientWidth: view.scrollDOM.clientWidth,
		sizerLeft: sizer.getBoundingClientRect().left,
		editorWidth: view.dom.getBoundingClientRect().width,
		scrollLeft: view.scrollDOM.scrollLeft,
		scrollWidth: view.scrollDOM.scrollWidth,
		scrollHeight: view.scrollDOM.scrollHeight,
		grantX: surfaceExtents.get(pathForSample).x,
		grantY: surfaceExtents.get(pathForSample).y,
		pinchPreview: !!overlay.pinchPreview,
		deferArmed: !!overlay.pinchPreview && performance.now() - overlay.pinchScrollAt < 120,
		scale: overlay.scale,
		cssScale: overlay.cssScale,
		fontZoom: overlay.fontZoom,
		pinchNow: overlay.pinchScaleNow,
		overflowX: getComputedStyle(view.scrollDOM).overflowX,
		axisClass: view.scrollDOM.classList.contains("handwriting-hscroll-axis"),
		hscrollClass: view.scrollDOM.classList.contains("handwriting-hscroll"),
		bandLeft,
		camX: overlay.camera.x,
		paintX: painted ? painted.x : null,
	};
}

function installSizer(view: EditorView): HTMLElement {
	const scroller = view.scrollDOM;
	const content = view.contentDOM;
	const sizer = document.createElement("div");
	sizer.className = "cm-sizer";
	const container = document.createElement("div");
	container.className = "cm-contentContainer";
	content.parentElement!.insertBefore(sizer, content);
	sizer.appendChild(container);
	container.appendChild(content);
	void scroller.clientWidth;
	return sizer;
}

function installMinimalTheme(): void {
	const st = document.head.appendChild(document.createElement("style"));
	st.textContent =
		".markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer{max-width:none !important}" +
		".markdown-source-view.mod-cm6 .cm-content > *{max-width:700px;margin-inline:auto !important}";
}

function installCentringTheme(): void {
	const st = document.head.appendChild(document.createElement("style"));
	st.textContent =
		".cm-editor.handwriting-note-viewport > .cm-scroller > .cm-sizer," +
		".markdown-source-view.mod-cm6 .cm-editor.handwriting-note-viewport > .cm-scroller > .cm-sizer" +
		"{margin-left:auto !important;margin-right:auto !important}";
}

async function mount(tag: string, readable: boolean, infiniteCanvas = false, listenerMode?: "missing" | "nonfirst", hostShell = false, lines = 400, paneSize?: { w: number; h: number }) {
	const paneW = paneSize?.w ?? PANE_W, paneH = paneSize?.h ?? PANE_H;
	setPenInk(true);
	setScrollExpansionEnabled(infiniteCanvas);
	const path = `scroll-anchor-${tag}.md`;
	const seedInk = (globalThis as any).__HW_FAMILYC?.inkBbox as { frontier: number; strokeWidth?: number } | undefined;
	if (seedInk) {
		const w = seedInk.strokeWidth ?? 280;
		const inkId = `${path}-seed`;
		const page = emptyPage(inkId);
		page.surface = "inline";
		seededInkBoxes.length = 0;
		for (let i = 0, x = 40; x + w <= seedInk.frontier; i++, x += w + 90) {
			const box = { x: x + w > seedInk.frontier - w ? seedInk.frontier - w : x, y: 110 + (i % 3) * 60, width: w, height: 34 };
			seededInkBoxes.push(box);
			page.strokes.push({
				id: `family-c-seed-${i}`, tool: "pen", color: "#000000", width: 2, createdAt: i,
				points: Array.from({ length: 12 }, (_, j) => ({ x: box.x + (j / 11) * w, y: box.y + 17 + Math.sin(j) * 8, pressure: 0.5, t: i * 400 + j * 9 })),
				bbox: box,
			});
		}
		ids.set(path, inkId);
		sidecars.set(inkId, serializePage(page));
	}
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6" + (readable ? " is-readable-line-width" : "");
	pane.style.cssText = `position:relative;margin-left:${HOST_LEFT}px;width:${paneW}px;height:${paneH}px;overflow:hidden`;
 if(hostShell){
  const leaf=document.body.appendChild(document.createElement('div'));leaf.className='workspace-leaf';leaf.style.cssText=`position:relative;margin-left:${HOST_LEFT}px;width:${paneW}px;height:${paneH}px`;
  const content=leaf.appendChild(document.createElement('div'));content.className='workspace-leaf-content';content.setAttribute('data-type','markdown');
  const vc=content.appendChild(document.createElement('div'));vc.className='view-content';vc.style.height='100%';vc.appendChild(pane);
  pane.style.cssText='position:relative;width:100%;height:100%;overflow:hidden';
 }

	const doc = Array.from({ length: lines }, (_, i) => `line ${i} alpha beta gamma delta epsilon zeta`).join("\n");

	const overlayExtensions = inkOverlayExtension() as any[];
	const overlayCompartment = new Compartment();
	if (listenerMode === 'missing') overlayExtensions.shift();
	const precedingConsumer = () => false;
	const baseExtensions = [
		history(), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })),
		EditorView.theme({
			"&": { width: `${paneW}px`, height: `${paneH}px` },
			".cm-scroller": { overflowY: "auto", overflowX: "hidden" },
			".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" },
		}),
	];
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc,
		extensions: [baseExtensions.slice(0, 3), listenerMode === "nonfirst" ? Prec.highest(EditorView.scrollHandler.of(precedingConsumer)) : [], overlayCompartment.of(overlayExtensions), baseExtensions[3]!],
	}) });
	const sizer = installSizer(view);
	await settle(12);
	const overlay = overlayForPath(path) as any;
	if (overlay) protoRef = Object.getPrototypeOf(overlay);
	if (!overlay) throw new Error("no overlay for " + path);
	return { pane, view, overlay, path, sizer, overlayCompartment, overlayExtensions, baseExtensions };
}

function drawAt(view: EditorView, x: number, y: number, id: number): void {
	const pen = (type: string, px: number, py: number, buttons: number) =>
		document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true,
			clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0,
		}));
	pen("pointerdown", x, y, 1);
	pen("pointermove", x + 60, y + 20, 1);
	pen("pointermove", x + 120, y - 10, 1);
	pen("pointerup", x + 120, y - 10, 0);
}

function drawAtTimed(view: EditorView, x: number, y: number, id: number, afterMove?: () => void, samples?: { type: string; time: number }[]): number {
	let sampleTime = 0;
	const pen = (type: string, px: number, py: number, buttons: number) => {
		const target = document.elementFromPoint(px, py);
		if (!target || !view.scrollDOM.contains(target)) throw new Error(`pen misses scroller: ${px},${py}`);
		const event = new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true,
			clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0,
		});
		sampleTime = Math.max(event.timeStamp, sampleTime + 1);
		Object.defineProperty(event, "timeStamp", { value: sampleTime });
		samples?.push({ type, time: sampleTime });
		return target.dispatchEvent(event);
	};
	pen("pointerdown", x, y, 1);
	pen("pointermove", x + 60, y + 20, 1);
	pen("pointermove", x + 120, y - 10, 1);
	afterMove?.();
	const t = performance.now();
	pen("pointerup", x + 120, y - 10, 0);
	return Math.round((performance.now() - t) * 1000) / 1000;
}

const LAG_STROKES = 1500;

const LAG_POINTS_SPARSE = 4;
const LAG_POINTS_DENSE = 200;

const LAG_PATH: readonly (readonly [number, number])[] = [[0, 0], [9, 7], [18, 0], [27, 7]];

const FLING_EVENTS = 30;

const CREEP_PX_PER_EVENT = 10;

const FRAMES_PER_STEP = 10;
const VISIBLE_PX = 0.5;

async function run(readable: boolean, plant: Plant = "none", pinch = 1, centringTheme = false, offsetDisabled = false, startScrollTop = 0, zoomTo = 0.25, lagOptions?: { axis: "x" | "y" | "both"; routed?: boolean; far?: boolean; rapid?: boolean; infiniteCanvas?: boolean; frames?: number; distance?: number; pixels?: boolean; farVisual?: number; host?: boolean; zoomCycles?: number; fitCommit?: boolean; fitThenPinch?: number[]; z10?: boolean; z10TransformHost?: boolean; z10PlantLimit?: number; z10External?: number; z10ResizeBy?: number; plantEaseLoop?: boolean }) {
	const fitPinchSteps: { from: number; target: number; pinchScaleNow: number; cssScale: number; offsetWidth: number | null; bounceSyncs: number; bounceResized: number; bounceMoved: number; sameInputSyncs: number; syncs: { r: string; inputs: number[]; band: number[] | null }[] }[] = [];
	if (lagOptions) Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
	if (centringTheme) installCentringTheme();
	if (plant === "minimal") installMinimalTheme();
	const armPinches = (pinch !== 1 || plant === "preview" || plant === "previewPause" || plant === "previewCommit"
		|| plant === "twofinger" || plant === "pinchFocal" || plant === "pinchFocalIC" || plant === "pinchPointer")
		&& plant !== "lagNoIc" && plant !== "overscrollNoIc";
	const rig = await mount(`${readable ? "rll" : "full"}-${plant}-${pinch}`, readable, lagOptions?.infiniteCanvas ?? (armPinches || (isLag(plant) && plant !== "lagNoIc") || plant === "ic" || plant === "icToggle" || plant === "icwide" || plant === "icwideToggle" || plant === "overscroll" || plant === "minimal"), undefined, lagOptions?.host ?? false);
	const { view, overlay, pane, sizer } = rig;
	if (plant === "icToggle" || plant === "icwideToggle") {
		setScrollExpansionEnabled(false);
		await settle(4);
		setScrollExpansionEnabled(true);
		await settle(8);
	}
	if (offsetDisabled) {
		const proto = (InkOverlayPluginProto() as unknown) as Record<string, unknown>;
		proto.applyPreviewInkOffset = function noop(): void {};
	}
	const scroller = view.scrollDOM;
	const z10 = lagOptions?.z10 ? installZ10Recorder(InkOverlayPluginProto() as Record<string, any>, view, overlay, { transformHost: lagOptions.z10TransformHost, plantLimit: lagOptions.z10PlantLimit }) : null;
	if (lagOptions?.z10External && lagOptions.z10External !== 1) { pane.style.transform = `scale(${lagOptions.z10External})`; pane.style.transformOrigin = "0 0"; overlay.handleResize(); await settle(8); }

	const paneRect = pane.getBoundingClientRect();
	const colLeft = contentOriginLeft(view.contentDOM) ?? paneRect.left;
	drawAt(view, Math.round(colLeft + 80), Math.round(paneRect.top + 200), 91);
	await settle(8);
	drawAt(view, Math.round(colLeft + 80), Math.round(paneRect.top + 400), 92);
	await settle(8);
	const geo = () => {
		const g = (el: Element | null) => {
			if (!el) return null;
			const r = el.getBoundingClientRect();
			const c = getComputedStyle(el as HTMLElement);
			return { left: Math.round(r.left * 100) / 100, width: Math.round(r.width * 100) / 100, maxWidth: c.maxWidth, ml: c.marginLeft };
		};
		return {
			cssVar: getComputedStyle(document.body).getPropertyValue("--file-line-width").trim(),
			sizer: g(sizer),
			container: g(pane.querySelector(".cm-contentContainer")),
			content: g(view.contentDOM),
			firstLine: g(view.contentDOM.querySelector(".cm-line")),
			scroller: g(scroller),
		};
	};
	const geoBefore = geo();

	pathForSample = rig.path;
	const strokes = inlineInk.strokes(rig.path).length;

	if (pinch !== 1) {
		if (lagOptions?.fitCommit) {
			if (!(overlay as any).commitCameraScale(pinch, { left: 0, top: 0 }, undefined, false, true)) throw new Error(`fit commit at ${pinch} refused`);
			let bounceSyncs = 0, bounceResized = 0, bounceMoved = 0, sameInputSyncs = 0;
			let syncRecords: { r: string; inputs: number[]; band: number[] | null }[] = [];
			let plantStep = 0;
			const sync = overlay.syncBand.bind(overlay);
			overlay.syncBand = () => {
				if (overlay.bounceState && bounceSyncs > 100) return "none";
				const s = overlay.view.scrollDOM;
				const inputs = [s.scrollLeft, s.scrollTop, s.clientWidth, s.clientHeight, overlay.bandFreeScrollWidth ?? s.scrollWidth, s.scrollHeight, overlay.cssScale];
				if (lagOptions.plantEaseLoop && overlay.bounceState && overlay.bandEase) { plantStep = -plantStep || 1; overlay.bandEase = { ...overlay.bandEase, x: overlay.bandEase.x + plantStep, y: overlay.bandEase.y + plantStep }; }
				const r = sync();
				if (r !== "none" && overlay.bounceState) {
					const prev = syncRecords[syncRecords.length - 1];
					if (prev && prev.inputs.every((v, i) => v === inputs[i])) sameInputSyncs++;
					const b = overlay.band;
					syncRecords.push({ r, inputs, band: b ? [b.left, b.top, b.width, b.height] : null });
					bounceSyncs++; if (r === "resized") bounceResized++; else bounceMoved++;
				}
				return r;
			};
			for (const target of lagOptions.fitThenPinch ?? []) {
				await settle(10);
				bounceSyncs = 0; bounceResized = 0; bounceMoved = 0; sameInputSyncs = 0; syncRecords = [];
				const r = pane.getBoundingClientRect();
				const focal = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
				const from = overlay.pinchScaleNow;
				overlay.pinch("start", 1, focal);
				overlay.pinch("move", target / from, focal);
				overlay.pinch("end", target / from, focal);
				await settle(10);
				fitPinchSteps.push({ from, target, pinchScaleNow: overlay.pinchScaleNow, cssScale: overlay.cssScale, offsetWidth: overlay.container ? (overlay.container as HTMLElement).offsetWidth : null, bounceSyncs, bounceResized, bounceMoved, sameInputSyncs, syncs: syncRecords });
			}
		} else {
			const r = pane.getBoundingClientRect();
			const focal = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
			overlay.pinch("start", 1, focal);
			overlay.pinch("move", pinch, focal);
			overlay.pinch("end", pinch, focal);
		}
		await settle(10);
		await new Promise(r2 => setTimeout(r2, 600));
		await settle(6);
		if (lagOptions?.z10ResizeBy) { pane.style.width = `${pane.clientWidth - lagOptions.z10ResizeBy}px`; overlay.handleResize(); await settle(8); }
	}

	if (plant === "leftInk" || plant === "leftInkToggle") {
		surfaceExtents.grow(rig.path, { x: 4000, y: 2000 });
		overlay.updateExtent?.(true);
		await settle(10);
	}
	if (plant === "wide" || plant === "hscroll" || plant === "icwide" || plant === "icwideToggle" || plant === "twofinger" || plant === "overscroll" || plant === "minimal") {
		surfaceExtents.grow(rig.path, { x: 114822, y: 65483 });
		overlay.scheduleRepaint("extent-plant");
		await settle(10);
	}

	if (plant === "twofinger") {
		const pr0 = pane.getBoundingClientRect();
		overlay.pinch("start", overlay.pinchScaleNow, { x: Math.round(pr0.left + pr0.width / 2), y: Math.round(pr0.top + pr0.height / 2) });
	}

	if (plant === "pinchFocal" || plant === "pinchFocalIC" || plant === "pinchPointer") {
		if (startScrollTop > 0) {
			scroller.scrollTop = startScrollTop;
			scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
			await settle(10);
			await new Promise(r2 => setTimeout(r2, 200));
			await settle(6);
		}
		const pr0 = pane.getBoundingClientRect();
		const fcCfg: { focalFrac?: number; ramp?: number[]; inkPastColumn?: boolean; inkStrokes?: number } = (globalThis as any).__HW_FAMILYC ?? {};
		if (fcCfg.inkPastColumn) {
			const colRight = view.contentDOM.getBoundingClientRect().right;
			const startX = Math.min(colRight + 40, pr0.right - 200);
			for (let i = 0; i < (fcCfg.inkStrokes ?? 2); i++)
				drawAt(view, startX, pr0.top + 120 + i * 60, 900 + i);
			overlay.updateExtent?.(true);
			await settle(10);
			await new Promise(r2 => setTimeout(r2, 400));
			await settle(6);
		}
		const focal = { x: pr0.left + pr0.width * (fcCfg.focalFrac ?? 0.75), y: pr0.top + pr0.height * 0.5 };
		const marker = markerText(view, focal.y);
		const m0 = marker ? markerRect(view, marker) : null;
		const w0 = view.contentDOM.getBoundingClientRect().width;
		if (!marker || !m0 || !(w0 > 0)) throw new Error(`pinchFocal: no marker (${marker}) or no column (${w0}) at start`);
		const dx0 = focal.x - m0.left, dy0 = focal.y - m0.top;
		const inContent0 = m0.top - view.contentDOM.getBoundingClientRect().top;
		const hostLeftAtStart = view.dom.getBoundingClientRect().left;
		const focalAtLeft = focal.x - hostLeftAtStart + scroller.scrollLeft * overlay.cssScale;
		const focalAtTop = focal.y - view.dom.getBoundingClientRect().top + scroller.scrollTop * overlay.cssScale;
		const columnRest = readable && plant === "pinchFocal";
		const columnRightAtStart = view.contentDOM.getBoundingClientRect().right;
		const t1 = performance.now();
		const focalFrames: any[] = [];
		const take = (phase: string): void => {
			const m = markerRect(view, marker);
			const w = view.contentDOM.getBoundingClientRect().width;
			const r = w0 > 0 ? w / w0 : 1;
			const hostEdge = hostLeftAtStart + focalAtLeft * r - focal.x;
			const columnFits = columnRest && w0 * r <= pr0.width + 1;
			const boundBinds = scroller.scrollLeft === 0 && scroller.scrollWidth - scroller.clientWidth === 0;
			const leftBoundaryShift = 0;
			const leftBoundaryShiftUnconditional = Math.min(0, columnFits ? Math.max(hostEdge, pr0.right - (focal.x + (columnRightAtStart - focal.x) * r)) : hostEdge);
			const topBoundaryShift = Math.min(0, focalAtTop * r - focal.y);
			const sc = scroller.getBoundingClientRect();
			const content = view.contentDOM.getBoundingClientRect();
			const restMissX = (content.left + content.right) / 2 - (sc.left + sc.right - (sc.width - scroller.clientWidth * sc.width / scroller.offsetWidth)) / 2;
			const hit = document.elementFromPoint(focal.x, focal.y);
			focalFrames.push({
				phase, r,
				at: Math.round(performance.now() - t1),
				rawOffX: m ? m.left + dx0 * r - focal.x : null, leftBoundaryShift, restMissX,
				boundBinds, leftBoundaryShiftUnconditional,
				offXOldCredit: m ? m.left + dx0 * r - focal.x - leftBoundaryShiftUnconditional : null,
				offX: m ? m.left + dx0 * r - focal.x - leftBoundaryShift : null,
				offY: m ? m.top + dy0 * r - focal.y : null,
				inContent: m ? m.top - view.contentDOM.getBoundingClientRect().top : null,
				topBoundaryShift,
				offYAdj: m ? m.top + dy0 * r - focal.y - topBoundaryShift
					- Math.round(((m.top - view.contentDOM.getBoundingClientRect().top) / r - inContent0) / LINE_H) * LINE_H * r : null,
				offYLine: m ? m.top + dy0 * r - focal.y - topBoundaryShift : null,
				markerLeft: m ? Math.round(m.left * 100) / 100 : null,
				markerTop: m ? Math.round(m.top * 100) / 100 : null,
				markerInContent: m && w0 > 0 && r > 0 ? Math.round(((m.top - view.contentDOM.getBoundingClientRect().top) / r) * 100) / 100 : null,
				scrollLeft: Math.round(scroller.scrollLeft * 100) / 100,
				scrollTop: Math.round(scroller.scrollTop * 100) / 100,
				maxScrollLeft: scroller.scrollWidth - scroller.clientWidth,
				maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
				hostLeft: Math.round(view.dom.getBoundingClientRect().left * 100) / 100,
				hostTop: Math.round(view.dom.getBoundingClientRect().top * 100) / 100,
				scrollerLeft: Math.round(sc.left * 100) / 100,
				scrollerTop: Math.round(sc.top * 100) / 100,
				hitsScroller: !!hit && scroller.contains(hit),
				transform: view.dom.style.transform,
				sizerTransform: (view.dom.querySelector(".cm-sizer") as HTMLElement | null)?.style.transform ?? "",
				layerTransform: (view.dom.querySelector(".handwriting-ink-layer") as HTMLElement | null)?.style.transform ?? "",
				bandTransform: (view.dom.querySelector(".handwriting-ink-overlay") as HTMLElement | null)?.style.transform ?? "",
				pinchNow: overlay.pinchScaleNow,
				pinchPreview: !!overlay.pinchPreview,
				columnX: contentOriginLeft(view.contentDOM),
				settlePans: (globalThis as any).__HW_SETTLE_PAN ? [...(globalThis as any).__HW_SETTLE_PAN] : null,
				fit: (() => { try { const f = overlay.panFitReadout?.(); return f ? { fitsX: f.fitsX, contentX: f.contentX, viewportX: f.viewportX } : null; } catch { return null; } })(),
				marginVar: view.dom.style.getPropertyValue("--handwriting-column-margin-left"),
				grantX: surfaceExtents.get(rig.path)?.x ?? 0,
				inkOnlyX: inkFrontier(inlineInk.strokes(rig.path)).x,
				layerLeft: Math.round(((view.dom.querySelector(".handwriting-ink-layer") as HTMLElement | null)?.getBoundingClientRect().left ?? NaN) * 100) / 100,
				layerRight: Math.round(((view.dom.querySelector(".handwriting-ink-layer") as HTMLElement | null)?.getBoundingClientRect().right ?? NaN) * 100) / 100,
				paneLeft: Math.round(pr0.left * 100) / 100, paneRight: Math.round(pr0.right * 100) / 100,
			});
		};
		const ramp = zoomTo < 1
			? (fcCfg.ramp ?? [0.9, 0.75, 0.6, 0.5, 0.4, 0.3, zoomTo])
			: [1.1, 1.25, 1.4, 1.6, 1.8, 1.9, zoomTo];
		take("start");
		overlay.pinch("start", 1, focal);
		for (const k of ramp) {
			overlay.pinch("move", k, focal);
			await frame();
			take(`k=${k}`);
		}
		const preview = focalFrames[focalFrames.length - 1]!;
		overlay.pinch("end", zoomTo, focal);
		await settle(14);
		take("post1");
		await new Promise(r2 => setTimeout(r2, 400));
		take("post2");
		await settle(8);
		take("settle");
		let penStrokes = 0, penHit = false, penPoint: unknown = null;
		if (plant === "pinchPointer") {
			const penMarker = markerText(view, focal.y);
			const m = penMarker ? markerRect(view, penMarker) : null;
			if (m) {
				const px = Math.round(m.left + Math.min(40, m.width / 3)), py = Math.round((m.top + m.bottom) / 2);
				const el = document.elementFromPoint(px, py);
				penPoint = { x: px, y: py, target: el?.className, marker: { left: m.left, top: m.top, width: m.width, height: m.height }, scroller: scroller.getBoundingClientRect().toJSON() };
				penHit = !!el && scroller.contains(el);
				const before = inlineInk.strokes(rig.path).length;
				drawAt(view, px, py, 93);
				await settle(10);
				penStrokes = inlineInk.strokes(rig.path).length - before;
			}
		}
		const probeZoom = Number.parseFloat(getComputedStyle(view.dom).zoom) || 1;
		const baseTransform = view.dom.style.transform;
		view.dom.style.transform = `translate(${10 / probeZoom}px,${7 / probeZoom}px) ${baseTransform}`;
		take("probe");
		view.dom.style.transform = baseTransform;
		const probe = focalFrames[focalFrames.length - 1]!;
		const gesture = focalFrames.filter((f: any) => f.phase !== "start" && f.phase !== "probe" && !f.phase.startsWith("post"));
		const previewOnly = focalFrames.filter((f: any) => f.phase.startsWith("k="));
		const settled = focalFrames[focalFrames.length - 2]!;
		const restSettle = columnRest && w0 * settled.r <= pr0.width + 1;
		const offG = gesture.filter((f: any) => f.offX === null || f.offYAdj === null || (!(restSettle && f === settled) && Math.abs(f.offX) > 1) || Math.abs(f.offYAdj) > 1);
		const viewportOwned = !!overlay.viewportLayout, pinchNow = overlay.pinchScaleNow;
		view.destroy();
		pane.remove();
		return {
			readable, plant, pinch, strokes, columnLeftAtStart: colLeft,
			focal, samples: focalFrames.length,
			w0, paneW: pr0.width, paneH: pr0.height,
			focalHostDx: focalAtLeft,
			seededInkFrontier: seededInkBoxes.length ? Math.max(...seededInkBoxes.map(b => b.x + b.width)) : null,
			seededInkBoxes: seededInkBoxes.map(b => ({ ...b })),
			startScrollWidth: scroller.scrollWidth, startScrollHeight: scroller.scrollHeight,
			focalFrames,
			offFrames: offG.length,
			maxOffBy: gesture.length ? Math.max(...gesture.map((f: any) => Math.max(Math.abs(f.offX ?? 1e9), Math.abs(f.offY ?? 1e9)))) : 0,
			maxOffX: gesture.length ? Math.max(...gesture.map((f: any) => Math.abs(f.offX ?? 1e9))) : 0,
			maxOffY: gesture.length ? Math.max(...gesture.map((f: any) => Math.abs(f.offYLine ?? 1e9))) : 0,
			maxOffYRaw: gesture.length ? Math.max(...gesture.map((f: any) => Math.abs(f.offY ?? 1e9))) : 0,
			cmEstimateShift: Math.max(...focalFrames.filter((f: any) => f.phase !== "probe" && f.inContent !== null && f.r > 0)
				.map((f: any) => Math.abs(Math.round((f.inContent / f.r - inContent0) / LINE_H) * LINE_H))),
			previewOffFrames: previewOnly.filter((f: any) => f.offX === null || f.offY === null || Math.abs(f.offX) > 1 || Math.abs(f.offY) > 1).length,
			maxPreviewOff: previewOnly.length ? Math.max(...previewOnly.map((f: any) => Math.max(Math.abs(f.offX ?? 1e9), Math.abs(f.offY ?? 1e9)))) : 0,
			settleOffX: settled.offX, settleOffY: settled.offYLine, settleOffYRaw: settled.offY,
			bound: typeof (overlay as any).overscrollBounceReadout === "function"
				? (() => { const b = (overlay as any).overscrollBounceReadout(); return { floorX: b.floorX, floorY: b.floorY, bx: b.bx, width: b.width, rawX: b.rawX, cx: b.cx, rawY: b.rawY, cy: b.cy }; })()
				: null,
			restSettle, settleRestMissX: settled.restMissX,
			endsOff: settled.offX === null || settled.offYAdj === null || Math.abs(restSettle ? settled.restMissX : settled.offX) > 1 || Math.abs(settled.offYAdj) > 1,
			settleJumpX: previewOnly.length && settled.offX !== null && previewOnly[previewOnly.length - 1]!.offX !== null
				? settled.offX - previewOnly[previewOnly.length - 1]!.offX : null,
			settleJumpY: previewOnly.length && settled.offYLine !== null && previewOnly[previewOnly.length - 1]!.offYLine !== null
				? settled.offYLine - previewOnly[previewOnly.length - 1]!.offYLine : null,
			settleJumpYLaw: previewOnly.length ? (previewOnly[previewOnly.length - 1]!.topBoundaryShift ?? 0) : 0,
			scaleRatioSpread: Math.max(...focalFrames.map((f: any) => f.r)) - Math.min(...focalFrames.map((f: any) => f.r)),
			markerMoved: Math.max(...gesture.map((f: any) => Math.hypot((f.markerLeft ?? m0.left) - m0.left, (f.markerTop ?? m0.top) - m0.top))),
			markerNulls: focalFrames.filter((f: any) => f.markerLeft === null).length,
			pinchPreviewFrames: previewOnly.filter((f: any) => f.pinchPreview).length,
			penStrokes, penHit, penPoint,
			previewHitsScroller: preview.hitsScroller,
			previewSizerTransform: preview.sizerTransform,
			previewLayerTransform: preview.layerTransform,
			previewBandTransform: preview.bandTransform,
			previewHostTransform: preview.transform,
			previewScrollerLeft: preview.scrollerLeft,
			hostTransforms: [...new Set(gesture.map((f: any) => f.transform))],
			sizerTransforms: [...new Set(gesture.map((f: any) => f.sizerTransform))],
			bandTransforms: [...new Set(gesture.map((f: any) => f.bandTransform))],
			scrollerLefts: [...new Set(gesture.map((f: any) => f.scrollerLeft))],
			hitFrames: focalFrames.filter((f: any) => f.hitsScroller).length,
			probeSeesX: probe.offX === null ? 0 : probe.offX - (settled.offX ?? 0),
			probeSeesY: probe.offYAdj === null ? 0 : probe.offYAdj - (settled.offYAdj ?? 0),
			probeZoom, hostZoom: (overlay as any).hostZoomSupported() as boolean, engineZoom: CSS.supports("zoom", "0.5"),
			pinchNow, startScrollTop, zoomTo,
			rampEnd: ramp[ramp.length - 1],
			scrollLefts: [...new Set(focalFrames.map((f: any) => f.scrollLeft))],
			scrollTops: [...new Set(focalFrames.map((f: any) => f.scrollTop))],
			maxScrollLefts: [...new Set(focalFrames.map((f: any) => f.maxScrollLeft))],
			trace: focalFrames.map((f: any) => [f.phase, f.scrollTop, f.markerInContent,
				f.offY === null ? null : Math.round(f.offY * 100) / 100,
				f.offYAdj === null ? null : Math.round(f.offYAdj * 100) / 100]),
			viewportOwned,
			scrolled: true, sizerCentred: true, detectorProves: 0, probeScale: 0,
			hScrollable: false, scrollWidths: [], clientWidthsSeen: [],
			icGranted: false, scanNulls: 0, scaleSpread: 0, grantXs: [], grantYs: [],
			scrollHeights: [], overflowXs: [], columnMoves: [], sizerLefts: [], bandLefts: [],
			plantedAt: [], healedOffBy: settled.offX, offDetail: offG.slice(0, 8),
			columnXs: [...new Set(focalFrames.map((f: any) => f.columnX))],
			deferArmedFrames: 0, geoBefore, geoAfter: null,
		} as any;
	}

	if (plant === "preview" || plant === "previewPause" || plant === "previewCommit") {
		const pr0 = pane.getBoundingClientRect();
		const focal = { x: Math.round(pr0.left + pr0.width / 2), y: Math.round(pr0.top + pr0.height / 2) };
		const t1 = performance.now();
		const previewSamples: Sample[] = [];
		overlay.pinch("start", 1, focal);
		for (const k of [0.9, 0.75, 0.6, 0.45, 0.3, 0.2, 0.15, 0.1]) {
			overlay.pinch("move", k, focal);
			await frame();
			previewSamples.push(sample(overlay, view, sizer, t1));
			if (plant === "previewCommit" && k === 0.45) {
				const pr2 = pane.getBoundingClientRect();
				drawAt(view, Math.round(pr2.left + 120), Math.round(pr2.top + 260), 93);
				await new Promise(r2 => setTimeout(r2, 260));
				await settle(4);
			}
			if (plant === "previewPause" && k === 0.45) {
				await new Promise(r2 => setTimeout(r2, 200));
				overlay.syncCamera?.();
				view.scrollDOM.dispatchEvent(new Event("scroll", { bubbles: true }));
				await settle(3);
			}
		}
		const offP = previewSamples.filter(s => s.offBy !== null && Math.abs(s.offBy) > VISIBLE_PX);
		overlay.pinch("end", 0.1, focal);
		await settle(12);
		const healed = sample(overlay, view, sizer, t1);
		view.destroy();
		pane.remove();
		return {
			readable, plant, pinch, strokes, columnLeftAtStart: colLeft,
			samples: previewSamples.length,
			offFrames: offP.length,
			maxOffBy: offP.length ? Math.max(...offP.map(s => Math.abs(s.offBy!))) : 0,
			endsOff: healed.offBy !== null && Math.abs(healed.offBy) > VISIBLE_PX,
			healedOffBy: healed.offBy,
			offDetail: offP.slice(0, 8),
			columnXs: [...new Set(previewSamples.map(s => (s.columnX === null ? "null" : s.columnX.toFixed(2))))],
			scales: [...new Set(previewSamples.map(s => s.scale))],
			pinchPreviewFrames: previewSamples.filter(s => s.pinchPreview).length,
			deferArmedFrames: previewSamples.filter(s => s.deferArmed).length,
			scrolled: true, sizerCentred: true, detectorProves: 0, probeScale: 0,
			hScrollable: false, scrollLefts: [], scrollWidths: [], clientWidthsSeen: [],
			icGranted: false, scanNulls: 0, scaleSpread: 0, grantXs: [], grantYs: [],
			scrollHeights: [], overflowXs: [], columnMoves: [], sizerLefts: [], bandLefts: [],
			plantedAt: [], yDriftFrames: 0, maxYDrift: 0, xDriftFrames: 0, maxXDrift: 0,
			yDriftDetail: [], xDriftDetail: [], lastOffAt: null, cssScales: [], fontZooms: [],
			viewportOwned: !!overlay.viewportLayout, pinchNow: overlay.pinchScaleNow,
			geoBefore: null, geoAfter: null, cascade: null, recorderWorks: true,
			viaTally: {}, originMoveCalls: 0, sidewaysMoves: 0, verticalMoves: 0,
			maxSidewaysDx: 0, maxVerticalDy: 0, originMoveDetail: [],
		} as any;
	}

	if (plant === "overscroll" || plant === "minimal" || plant === "overscrollNoIc") {
		const scr = view.scrollDOM;
		const panNow = (): number => {
			const pan = (overlay as any).viewportPan;
			return pan && Number.isFinite(pan.x) ? pan.x : 0;
		};
		const columnContentX = (): number => {
			const col = contentOriginLeft(view.contentDOM);
			if (col === null) return NaN;
			const r = scr.getBoundingClientRect();
			return (col - panNow() - r.left) / (overlay.cssScale || 1) + scr.scrollLeft;
		};
		const before = { scrollWidth: scr.scrollWidth, clientWidth: scr.clientWidth };
		scr.scrollLeft = -100000;
		scr.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(10);
		const minScrollLeft = scr.scrollLeft;
		const panAtMin = panNow();
		const columnAtMin = columnContentX();
		let panProbe: { pan: number; corrected: number } | null = null;
		if (plant === "overscroll" && pinch < 1) {
			const f = { x: paneRect.left + 600, y: paneRect.top + 400 };
			overlay.pinch("start", 1, f); overlay.pinch("move", 1, { x: f.x - 150, y: f.y }); await frame();
			panProbe = { pan: panNow(), corrected: columnContentX() };
			overlay.pinch("end", 1, { x: f.x - 150, y: f.y }); await settle(8);
		}
		scr.scrollLeft = 1e7;
		scr.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(6);
		const maxScrollLeft = scr.scrollLeft;
		view.destroy();
		pane.remove();
		return {
			readable, plant, pinch, strokes,
			scrollWidthBefore: before.scrollWidth,
			clientWidthBefore: before.clientWidth,
			hScrollable: before.scrollWidth > before.clientWidth,
			minScrollLeft,
			maxScrollLeft,
			panAtMin, panProbe,
			columnContentX: columnAtMin,
			overscrollLeft: Number.isFinite(columnAtMin) ? columnAtMin - minScrollLeft : NaN,
			offFrames: 0, maxOffBy: 0, endsOff: false, offDetail: [], columnXs: [],
			samples: 1, scrolled: true, sizerCentred: true, detectorProves: 0, probeScale: 0,
			scrollLefts: [], scrollWidths: [], clientWidthsSeen: [], icGranted: false,
			scanNulls: 0, scaleSpread: 0, grantXs: [], grantYs: [], scrollHeights: [],
			pinchPreviewFrames: 0, deferArmedFrames: 0, healedOffBy: 0, lastOffAt: null,
			viewportOwned: !!overlay.viewportLayout, pinchNow: overlay.pinchScaleNow,
		} as any;
	}

	if (plant === "bandCost") {
		const grant = lagOptions?.fitCommit ? Math.ceil(1 / pinch) : 1;
		surfaceExtents.grow(rig.path, { x: 60000 * grant, y: 20000 * grant });
		(overlay as any).updateExtent(true);
		await settle(10);
		const scroller3 = view.scrollDOM;
		const cssScale = overlay.cssScale;
		const canvases = [...pane.querySelectorAll("canvas")].map(c => ({
			w: (c as HTMLCanvasElement).width,
			h: (c as HTMLCanvasElement).height,
			px: (c as HTMLCanvasElement).width * (c as HTMLCanvasElement).height,
		}));
		const band = overlay.band as { left: number; top: number; width: number; height: number } | null;
		const out = {
			readable, plant, pinch, strokes: inlineInk.strokes(rig.path).length,
			cssScale, fitPinchSteps,
			containerRectWidth: overlay.container ? (overlay.container as HTMLElement).getBoundingClientRect().width : null,
			containerOffsetWidth: overlay.container ? (overlay.container as HTMLElement).offsetWidth : null,
			clientWidth: scroller3.clientWidth,
			clientHeight: scroller3.clientHeight,
			scrollWidth: scroller3.scrollWidth,
			scrollHeight: scroller3.scrollHeight,
			margin: bandMargin(scroller3.clientHeight, cssScale),
			marginVisual: Math.round(bandMargin(scroller3.clientHeight, cssScale) * cssScale * 100) / 100,
			marginAtOne: bandMargin(scroller3.clientHeight),
			band,
			bandVisual: band ? { width: Math.round(band.width * cssScale * 100) / 100, height: Math.round(band.height * cssScale * 100) / 100 } : null,
			canvases,
			canvasCount: canvases.length,
			maxCanvasPx: canvases.length ? Math.max(...canvases.map(c => c.px)) : 0,
			backingPx: canvases.reduce((n, c) => n + c.px, 0),
			bandBackingPx: [...pane.querySelectorAll("canvas")].filter(c => c !== (overlay as any).tailCanvas)
				.reduce((n, c) => n + (c as HTMLCanvasElement).width * (c as HTMLCanvasElement).height, 0),
			tailBacking: tailBackingInfo(overlay),
			bandLayersBackingPx: [...pane.querySelectorAll("canvas")]
				.filter(c => c !== (overlay as any).tailCanvas && c !== (overlay as any).wetTileCanvas)
				.reduce((n, c) => n + (c as HTMLCanvasElement).width * (c as HTMLCanvasElement).height, 0),
			backingBytes: canvases.reduce((n, c) => n + c.px * 4, 0),
			capPerCanvas: MAX_BACKING_AREA,
			hScrollable: scroller3.scrollWidth > scroller3.clientWidth,
			viewportOwned: !!overlay.viewportLayout,
			offFrames: 0, maxOffBy: 0, endsOff: false, offDetail: [], columnXs: [], samples: 1,
			scrolled: true, sizerCentred: true, detectorProves: 0, probeScale: 0,
			scrollLefts: [], scrollWidths: [], clientWidthsSeen: [], icGranted: true,
			scanNulls: 0, scaleSpread: 0, grantXs: [], grantYs: [], scrollHeights: [],
			pinchPreviewFrames: 0, deferArmedFrames: 0, healedOffBy: 0, lastOffAt: null,
		};
		view.destroy();
		pane.remove();
		return out as any;
	}

	if (isLag(plant)) {
		const dense = plant === "lagDense" || plant === "lagFlingDense";
		const fling = plant === "lagFling" || plant === "lagFlingDense" || plant === "lagCreep";
		const flingFrames = lagOptions?.frames ?? FLING_EVENTS;
		const pointsPer = dense ? LAG_POINTS_DENSE : LAG_POINTS_SPARSE;
		const creep = plant === "lagCreep";
		const r3 = (n: number) => Math.round(n * 1000) / 1000;
		const proto = Object.getPrototypeOf(overlay);
		const realRepaint = proto.repaint;
		const realResize = proto.handleResize;
		const realExtent = proto.updateExtent;
		const realSchedule = proto.scheduleRepaint;
		const realSyncBand = proto.syncBand;
		let workDepth = 0, workMs = 0;
		const timed = <T,>(run: () => T): T => {
			const t = workDepth++ === 0 ? performance.now() : 0;
			try { return run(); } finally { if (--workDepth === 0) workMs += performance.now() - t; }
		};
		const bandOutcomes: string[] = [];
		proto.syncBand = function patchedBand(this: unknown, ...a: unknown[]) {
			const out = realSyncBand.apply(this, a);
			bandOutcomes.push(String(out));
			return out;
		};
		const realSyncCamera = proto.syncCamera;
		const realCanonicalY = proto.canonicalCameraY as ((raw: number, adopt: boolean) => number) | undefined;
		const realOwnedLeft = proto.ownedColumnLayoutLeft;
		let ownedNull = 0, ownedValue = 0;
		proto.ownedColumnLayoutLeft = function patchedOwnedLeft(this: unknown, ...a: unknown[]) {
			const out = realOwnedLeft.apply(this, a);
			if (out === null) ownedNull++; else ownedValue++;
			return out;
		};
		let canon: { raw: number; prior: number | null; returned: number; backing: number } | null = null;
		if (realCanonicalY) proto.canonicalCameraY = function patchedCanonical(this: any, raw: number, adopt: boolean) {
			const prior = this.cameraOriginY ? this.cameraOriginY.y as number : null;
			const out = realCanonicalY.call(this, raw, adopt);
			if (adopt) {
				const canvases = [this.committedCanvas, this.highlightCanvas, this.wetCanvas, this.highlightWetCanvas, this.tailCanvas];
				const backing = Math.max(...canvases.map((c: HTMLCanvasElement | null) => c ? Math.max(c.width / this.cssWidth, c.height / this.cssHeight) : NaN));
				canon = { raw, prior, returned: out, backing };
			}
			return out;
		};
		type CamSample = { camX: number; camY: number; raw: number; prior: number | null; backing: number | null; cssScale: number; fontZoom: number;
			panX: number; panY: number; rasterPanY: number; overlayTop: number; overlayLeft: number; docTop: number; contentLeft: number; scrollTop: number; scrollLeft: number;
			bandTop: number; bandLeft: number; ownedNull: boolean; gen: number; diff: string };
		const camSamples: CamSample[] = [];
		let lastCam: CamSample | null = null;
		let inSync = false, setArgs: number[] | null = null, syncMs = 0;
		proto.syncCamera = function patchedSyncCamera(this: any, ...a: unknown[]) {
			if (this.camera && !Object.prototype.hasOwnProperty.call(this.camera, "setState")) {
				const cam = this.camera, realSet = cam.setState;
				cam.setState = function probeSetState(this: unknown, ...s: number[]) {
					if (inSync) setArgs = s;
					return realSet.apply(this, s);
				};
			}
			canon = null; setArgs = null;
			const nullBefore = ownedNull;
			inSync = true;
			let out: unknown;
			const tSync = performance.now();
			try { out = timed(() => realSyncCamera.apply(this, a)); } finally { inSync = false; syncMs += performance.now() - tSync; }
			if (setArgs) {
				const [camX, camY] = setArgs as number[];
				const c = canon as { raw: number; prior: number | null; returned: number; backing: number } | null;
				const sample: CamSample = { camX: camX!, camY: camY!, raw: c ? c.raw : camY!, prior: c ? c.prior : null, backing: c ? c.backing : null,
					cssScale: this.cssScale, fontZoom: this.fontZoom, panX: this.panX(), panY: this.panY(), rasterPanY: this.rasterPan?.y ?? 0,
					overlayTop: this.lastSyncRectTop, overlayLeft: this.lastSyncRectLeft, docTop: this.lastSyncDocumentTop + this.panY(),
					contentLeft: this.lastSyncContentLeft, scrollTop: this.lastSyncScrollTop, scrollLeft: this.lastSyncScrollLeft,
					bandTop: this.band?.top ?? NaN, bandLeft: this.band?.left ?? NaN, ownedNull: ownedNull > nullBefore, gen: this.viewportGeneration, diff: "" };
				const q = lastCam;
				sample.diff = q ? ((["bandTop", "bandLeft", "cssScale", "fontZoom", "panX", "panY", "rasterPanY", "gen"] as const).filter(n => q[n] !== sample[n]).map(n => `${n}:${q[n]}->${sample[n]}`).join(",") || "unlisted") : "first";
				lastCam = sample;
				camSamples.push(sample);
			}
			return out;
		};
		const CAP = 1 / 1024;
		const camStats = (list: CamSample[]) => {
			let pairs = 0, overCapPrior = 0, withPrior = 0, maxPrior = 0, maxFrame = 0, yChanges = 0, xChanges = 0, maxX = 0;
			let maxOverlayErr = 0, maxDocErr = 0, maxOverlayLeftErr = 0, maxContentLeftErr = 0, overCapFrame = 0;
			const worst: unknown[] = [];
			let basisResets = 0;
			const resetTerms: string[] = [];
			for (let i = 0; i < list.length; i++) {
				const s = list[i]!, k = s.cssScale * s.fontZoom;
				if (s.prior !== null && s.raw !== s.prior && s.camY === s.raw && s.backing !== null &&
					Math.abs(s.raw - s.prior) * k <= CAP && Math.abs(s.raw - s.prior) * s.fontZoom * s.backing <= 1 / 64) {
					basisResets++;
					if (resetTerms.length < 4) resetTerms.push(s.diff);
				}
				const p = list[i - 1];
				if (!p || p.bandTop !== s.bandTop || p.bandLeft !== s.bandLeft || p.cssScale !== s.cssScale || p.fontZoom !== s.fontZoom ||
					p.panX !== s.panX || p.panY !== s.panY || p.rasterPanY !== s.rasterPanY) continue;
				pairs++;
				if (s.prior !== null) {
					withPrior++;
					const d = Math.abs(s.raw - s.prior) * k;
					maxPrior = Math.max(maxPrior, d);
					if (d > CAP) overCapPrior++;
				}
				const frameD = Math.abs(s.raw - p.raw) * k;
				maxFrame = Math.max(maxFrame, frameD);
				if (frameD > CAP) { overCapFrame++; if (worst.length < 4) worst.push({ frameD, dOverlayTop: s.overlayTop - p.overlayTop, dDocTop: s.docTop - p.docTop, dScrollTop: s.scrollTop - p.scrollTop, overlayTop: s.overlayTop, docTop: s.docTop, scrollTop: s.scrollTop }); }
				if (s.camY !== p.camY) yChanges++;
				if (s.camX !== p.camX) { xChanges++; maxX = Math.max(maxX, Math.abs(s.camX - p.camX) * k); }
				const ideal = (s.scrollTop - p.scrollTop) * s.cssScale, idealX = (s.scrollLeft - p.scrollLeft) * s.cssScale;
				maxOverlayErr = Math.max(maxOverlayErr, Math.abs(s.overlayTop - p.overlayTop + ideal));
				maxDocErr = Math.max(maxDocErr, Math.abs(s.docTop - p.docTop + ideal));
				maxOverlayLeftErr = Math.max(maxOverlayLeftErr, Math.abs(s.overlayLeft - p.overlayLeft + idealX));
				maxContentLeftErr = Math.max(maxContentLeftErr, Math.abs(s.contentLeft - p.contentLeft + idealX));
			}
			const last = list.at(-1);
			return { syncs: list.length, pairs, cap: CAP, withPrior, maxPriorDeltaVisual: maxPrior, overCapPrior, maxFrameDeltaVisual: maxFrame, overCapFrame,
				cameraYChangesSameBasis: yChanges, cameraXChangesSameBasis: xChanges, maxXDeltaVisual: maxX, basisResets, resetTerms,
				maxOverlayTopErr: maxOverlayErr, maxDocTopErr: maxDocErr, maxOverlayLeftErr, maxContentLeftErr,
				ownedNullSyncs: list.filter(x => x.ownedNull).length, worst,
				at: last ? { docTop: last.docTop, overlayTop: last.overlayTop, scrollTop: last.scrollTop, scrollLeft: last.scrollLeft, backing: last.backing, cssScale: last.cssScale } : null };
		};
		let scheduled = 0;
		proto.scheduleRepaint = function patchedSchedule(this: unknown, ...a: unknown[]) {
			scheduled++;
			return realSchedule.apply(this, a);
		};
		let resizes = 0, resizeMs = 0;
		proto.handleResize = function patchedResize(this: unknown, ...a: unknown[]) {
			resizes++;
			const t = performance.now();
			try { return timed(() => realResize.apply(this, a)); } finally { resizeMs += performance.now() - t; }
		};
		const realCommitScale = proto.commitCameraScale;
		let commitScaleCalls = 0, commitScaleMs = 0;
		proto.commitCameraScale = function patchedCommitScale(this: unknown, ...a: unknown[]) {
			commitScaleCalls++;
			const t = performance.now();
			try { return timed(() => realCommitScale.apply(this, a)); } finally { commitScaleMs += performance.now() - t; }
		};
		const ledger = (overlay as any).damage;
		const realTake = ledger.take.bind(ledger);
		let takes = 0;
		let ledgerWork: string = "none";
		ledger.take = () => {
			takes++;
			const out = realTake();
			ledgerWork = out === "all" ? "all" : `partial:${(out as unknown[]).length}`;
			return out;
		};
		const paints: { work: string; ledger: string; ms: number; at: number; geometry?: unknown }[] = [];
		proto.repaint = function patched(this: any, ...a: unknown[]) {
			const takesBefore = takes;
			const bandBefore = bandOutcomes.length;
			const camBefore = this.lastPaintCam;
			const t = performance.now();
			const out = timed(() => realRepaint.apply(this, a));
			const done = performance.now();
			if (takes === takesBefore) {
				paints.push({ work: "early", ledger: "none", ms: r3(done - t), at: done });
			} else {
				const camAfter = this.lastPaintCam;
				const moved = camBefore === null || !camAfter
					|| camBefore.x !== camAfter.x || camBefore.y !== camAfter.y || camBefore.zoom !== camAfter.zoom;
				paints.push({ work: moved ? "all" : ledgerWork, ledger: ledgerWork, ms: r3(done - t), at: done,
					geometry: moved && bandOutcomes.slice(bandBefore).every(x=>x==='none') ? { before:camBefore,after:camAfter,scale:this.scale,pan:{...this.viewportPan},band:{...this.band},scroll:[this.view.scrollDOM.scrollLeft,this.view.scrollDOM.scrollTop],rect:[this.lastSyncRectLeft,this.lastSyncRectTop],column:this.lastSyncContentLeft,top:this.lastSyncDocumentTop,rawColumn:contentOriginLeft(this.view.contentDOM) } : undefined });
			}
			return out;
		};
		const grants: { ms: number; dx: number; dy: number; spacer: boolean }[] = [];
		let extentCalls = 0;
		let extentMs = 0;
		let spacerOnly = 0;
		proto.updateExtent = function patchedExtent(this: any, ...a: unknown[]) {
			extentCalls++;
			const before = surfaceExtents.get(rig.path);
			const sl = this.spacerLeft;
			const st = this.spacerTop;
			const t = performance.now();
			const out = timed(() => realExtent.apply(this, a));
			const ms = performance.now() - t;
			extentMs += ms;
			const after = surfaceExtents.get(rig.path);
			const moved = this.spacerLeft !== sl || this.spacerTop !== st;
			if (after.x !== before.x || after.y !== before.y) {
				grants.push({ ms: r3(ms), dx: after.x - before.x, dy: after.y - before.y, spacer: moved });
			} else if (moved) {
				spacerOnly++;
			}
			return out;
		};
		const probeBefore = paints.length;
		const resizeBefore = resizes;
		const extentBefore = extentCalls;
		const scheduleBefore = scheduled;
		const bandBefore = bandOutcomes.length;
		(overlay as any).repaint();
		(overlay as any).handleResize();
		(overlay as any).updateExtent(true);
		(overlay as any).scheduleRepaint("self-test");
		const selfTest = {
			repaintSeen: paints.length > probeBefore,
			resizeSeen: resizes > resizeBefore,
			extentSeen: extentCalls > extentBefore,
			scheduleSeen: scheduled > scheduleBefore,
			bandSeen: bandOutcomes.length > bandBefore,
		};

		const bytes = () => [...pane.querySelectorAll("canvas")]
			.reduce((n, c) => n + (c as HTMLCanvasElement).width * (c as HTMLCanvasElement).height * 4, 0);
		let peakBytes = bytes();
		const reset = () => {
			paints.length = 0;
			grants.length = 0;
			resizes = 0;
			extentCalls = 0;
			extentMs = 0;
			spacerOnly = 0;
			scheduled = 0;
			bandOutcomes.length = 0;
			camSamples.length = 0;
			ownedNull = 0;
			ownedValue = 0;
			resizeMs = 0;
			commitScaleCalls = 0;
			commitScaleMs = 0;
			syncMs = 0;
			workMs = 0;
		};
		const phase = (reallocBefore: number) => {
			peakBytes = Math.max(peakBytes, bytes());
			return {
				bandMoved: bandOutcomes.filter(x => x === "moved").length,
				bandResized: bandOutcomes.filter(x => x === "resized").length,
				bandStill: bandOutcomes.filter(x => x === "none").length,
				scheduled,
				folded: scheduled - paints.filter(x => x.work !== "early").length,
				repaints: paints.filter(x => x.work !== "early").length,
				full: paints.filter(x => x.work === "all").length,
				partial: paints.filter(x => x.work.startsWith("partial")).length,
				early: paints.filter(x => x.work === "early").length,
				paintMs: r3(paints.reduce((n, x) => n + x.ms, 0)),
				paintMsMax: paints.length ? Math.max(...paints.map(x => x.ms)) : 0,
				paintEach: paints.map(x => `${x.work}/${x.ledger}:${x.ms}`),
				cameraChangesWithoutBand:paints.filter(x=>x.geometry).map(x=>x.geometry),
				handleResizes: resizes,
				reallocs: inkCanvasReallocs() - reallocBefore,
				backingBytes: bytes(),
				extentPasses: extentCalls,
				extentMs: r3(extentMs),
				extentGrants: grants.length,
				grantMs: grants.map(g => g.ms),
				grantDx: grants.map(g => g.dx),
				grantDy: grants.map(g => g.dy),
				spacerMoves: grants.filter(g => g.spacer).length + spacerOnly,
				camera: camStats(camSamples),
				ownedColumn: { nullCalls: ownedNull, valueCalls: ownedValue },
				work: { outerMs: r3(workMs), resizeMs: r3(resizeMs), commitScaleCalls, commitScaleMs: r3(commitScaleMs), syncMs: r3(syncMs) },
			};
		};

		const alongPath = (u: number): readonly [number, number] => {
			const segs = LAG_PATH.length - 1;
			const i = Math.min(segs - 1, Math.floor(u * segs));
			const f = u * segs - i;
			const a = LAG_PATH[i]!;
			const b = LAG_PATH[i + 1]!;
			return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
		};
		const farVisual = lagOptions?.far ? (lagOptions.farVisual ?? 1200) : 0;
		const farShift = lagOptions?.farVisual ? (lagOptions.farVisual - 1200) / pinch : 0;
		const ink: unknown[] = [];
		for (let k = 0; k < LAG_STROKES; k++) {
			const ox = (k * 977) % 55000 + farShift;
			const oy = (k * 613) % (lagOptions ? 55000 : 18000) + farShift;
			const pts = Array.from({ length: pointsPer }, (_, j) => {
				const [dx, dy] = alongPath(j / (pointsPer - 1));
				return { x: ox + dx, y: oy + dy, pressure: 0.5, t: j * 8 };
			});
			ink.push({
				id: `lag-${k}`, tool: "pen", color: "#222", width: 2, points: pts,
				bbox: { x: ox - 2, y: oy - 2, width: 31, height: 11 }, createdAt: 1,
			});
		}
		inlineInk.applyAdd(rig.path, ink as never);
		const scroller2 = view.scrollDOM;
		surfaceExtents.grow(rig.path, { x: 60000 + farShift, y: (lagOptions ? 60000 : 20000) + farShift });
		(overlay as any).updateExtent(true);
		await settle(10);
		if (lagOptions?.far) {
			scroller2.scrollLeft = farVisual / pinch;
			scroller2.scrollTop = farVisual / pinch;
			await settle(10);
		}
		const hostProof = { shell: !!pane.closest(".workspace-leaf"), appCssVar: getComputedStyle(document.body).getPropertyValue("--cursor").trim() };
		const farReached = { scrollLeft: scroller2.scrollLeft, scrollTop: scroller2.scrollTop, visualLeft: scroller2.scrollLeft * pinch, visualTop: scroller2.scrollTop * pinch,
			scrollWidth: scroller2.scrollWidth, scrollHeight: scroller2.scrollHeight, contentTop: view.contentDOM.getBoundingClientRect().top };
		const step = Math.round(900 / pinch);
		const rounds: unknown[] = [];
		const initialInk = lagOptions ? JSON.stringify(inlineInk.strokes(rig.path)) : "";
		const initialCount = inlineInk.strokes(rig.path).length;
		const distance = lagOptions?.distance ?? (lagOptions?.routed ? 360 : 900);
		const pr = pane.getBoundingClientRect();
		const endpointPixels = (canvas: HTMLCanvasElement, x: number, y: number, red: number) => {
			const r = canvas.getBoundingClientRect(), sx = canvas.width/r.width, sy = canvas.height/r.height;
			const left = Math.max(x-5, r.left), top = Math.max(y-5, r.top), right = Math.min(x+5, r.right), bottom = Math.min(y+5, r.bottom);
			if (right <= left || bottom <= top) return 0;
			const bx = Math.floor((left-r.left)*sx), by = Math.floor((top-r.top)*sy);
			const bw = Math.min(canvas.width-bx, Math.ceil((right-left)*sx)), bh = Math.min(canvas.height-by, Math.ceil((bottom-top)*sy));
			if (bw <= 0 || bh <= 0) return 0;
			const data = canvas.getContext("2d")!.getImageData(bx, by, bw, bh).data;
			let count = 0;
			for(let j=0;j<data.length;j+=4) if(data[j+3]!>20 && Math.abs(data[j]!-red)<5 && data[j+1]!<5 && data[j+2]!>250) count++;
			return count;
		};
		const touch = (type: string, x: number, y: number) => {
			const target = document.elementFromPoint(x, y);
			if (!target || !scroller2.contains(target)) throw new Error(`touch misses scroller: ${x},${y}`);
			target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: 811,
				isPrimary: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, width: 8, height: 8 }));
		};
		for (let i = 0; i < 3; i++) {
			reset();
			const reallocScroll = inkCanvasReallocs();
			const tScroll = performance.now();
			const gaps: number[] = [];
			const input: unknown[] = [];
			if (fling) {
				const per = creep ? CREEP_PX_PER_EVENT : (lagOptions ? distance / pinch : step) / flingFrames;
				let carried = 0;
				let tGap = performance.now();
				const sx = pr.left + 700, sy = pr.top + 600;
				if (lagOptions?.routed) touch("pointerdown", sx, sy);
				for (let f = 0; f < flingFrames; f++) {
					carried += per;
					const whole = Math.floor(carried);
					carried -= whole;
					const before = [scroller2.scrollLeft, scroller2.scrollTop];
					const tInput = performance.now();
					if (lagOptions?.routed) {
						if (overlay.router.paroleId !== null) overlay.router.paroleDownAt = performance.now() - (f + 1) * 1000 / 60;
						const travel = (f + 1) * distance / flingFrames;
						touch("pointermove", sx - (lagOptions.axis === "y" ? 0 : travel), sy - (lagOptions.axis === "x" ? 0 : travel));
					} else {
						if (lagOptions?.axis !== "y") scroller2.scrollLeft += whole;
						if (lagOptions && lagOptions.axis !== "x") scroller2.scrollTop += whole;
						scroller2.dispatchEvent(new Event("scroll", { bubbles: true }));
					}
					if (lagOptions) input.push({ before, after: [scroller2.scrollLeft, scroller2.scrollTop], ms: performance.now() - tInput,
						assist: overlay.router.assistEngaged, parole: overlay.router.paroleId });
					await frame();
					const now = performance.now();
					gaps.push(r3(now - tGap));
					tGap = now;
				}
				if (lagOptions?.routed) touch("pointerup", sx - (lagOptions.axis === "y" ? 0 : distance), sy - (lagOptions.axis === "x" ? 0 : distance));
			} else {
				scroller2.scrollLeft += step;
				scroller2.dispatchEvent(new Event("scroll", { bubbles: true }));
				await settle(1);
			}
			const scrollPhase = {
				...phase(reallocScroll),
				at: tScroll,
				wallMs: r3(performance.now() - tScroll),
				gapMax: gaps.length ? Math.max(...gaps) : 0,
				gapsOver32: gaps.filter(g => g > 32).length,
				gaps,
				input,
			};
			reset();
			const reallocDraw = inkCanvasReallocs();
			const beforeDrawCount = inlineInk.strokes(rig.path).length;
			if (lagOptions?.pixels) pickStripColor("Probe", `#${(i*60).toString(16).padStart(2,"0")}00ff`);
			const x = Math.round(pr.left + 200 + i * 20), y = Math.round(pr.top + 300);
			let wetPixels: number | null = null;
			let tailPixels: number | null = null;
			const penSamples: { type: string; time: number }[] = [];
			const tDraw = performance.now();
			const commitMs = drawAtTimed(view, x, y, 120 + i, lagOptions?.pixels ? () => {
				wetPixels = endpointPixels(overlay.wetCanvas, x+120, y-10, i*60);
				tailPixels = endpointPixels(overlay.tailCanvas, x+120, y-10, i*60);
			} : undefined, lagOptions ? penSamples : undefined);
			await settle(lagOptions?.rapid ? 1 : 12);
			const committedPixels = lagOptions?.pixels ? endpointPixels(overlay.committedCanvas, x+120, y-10, i*60) : null;
			const reference = overlay.cameraOriginY;
			const fresh = lagOptions ? overlay.freshFrame() : null;
			const lastPaintAt = paints.length ? paints[paints.length - 1]!.at : 0;
			const drawPhase = {
				...phase(reallocDraw),
				at: tDraw,
				commitMs,
				presentedMs: lastPaintAt ? r3(lastPaintAt - tDraw) : 0,
				wallMs: r3(performance.now() - tDraw),
			};
			const d = (overlay as any).scrollExpansion;
			rounds.push({
				round: i,
				added: inlineInk.strokes(rig.path).length - beforeDrawCount,
				wetPixels, tailPixels, committedPixels, penSamples,
				acceptedPoints: inlineInk.strokes(rig.path).slice(beforeDrawCount).map(s => s.points.length),
				freshPure: overlay.cameraOriginY === reference,
				freshError: fresh ? Math.abs(fresh.y-overlay.camera.y)*overlay.scale : null,
				demand: d ? { rev: d.revision, pendingX: d.pendingX, pendingY: d.pendingY, left: d.left, top: d.top, rebased: d.rebased, roomEdgeX: d.room?.edgeX, roomW: d.room?.width, roomNW: d.room?.nativeWidth, enabled: d.enabled } : null,
				scrollLeft: Math.round(scroller2.scrollLeft),
				scrollTop: Math.round(scroller2.scrollTop),
				scrollWidth: Math.round(scroller2.scrollWidth),
				clientWidth: scroller2.clientWidth,
				granted: { ...surfaceExtents.get(rig.path) },
				peakBackingBytes: peakBytes,
				scroll: scrollPhase,
				draw: drawPhase,
			});
		}
		const zoomLoop: unknown[] = [];
		const longFrames: { start: number; duration: number; beforeRender: number; rafCallbacks: number; styleLayoutPaint: number; scripts: unknown[] }[] = [];
		let loaf: PerformanceObserver | null = null;
		if (lagOptions?.zoomCycles) {
			try {
				loaf = new PerformanceObserver(list => {
					for (const e of list.getEntries() as any[]) {
						if (e.duration < 100) continue;
						const renderStart = e.renderStart || e.startTime + e.duration, layoutStart = e.styleAndLayoutStart || renderStart;
						longFrames.push({ start: r3(e.startTime), duration: r3(e.duration), beforeRender: r3(renderStart - e.startTime), rafCallbacks: r3(layoutStart - renderStart),
							styleLayoutPaint: r3(e.startTime + e.duration - layoutStart),
							scripts: (e.scripts ?? []).map((x: any) => ({ invoker: x.invoker, fn: x.sourceFunctionName, ms: r3(x.duration), forcedLayoutMs: r3(x.forcedStyleAndLayoutDuration ?? 0) })) });
					}
				});
				loaf.observe({ type: "long-animation-frame", buffered: false });
			} catch { loaf = null; }
		}
		if (lagOptions?.zoomCycles) {
			const router = overlay.router;
			const cx = Math.round(pr.left + 700), cy = Math.round(pr.top + 420);
			const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
			const pinchEvent = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
			const low = pinch, high = pinch === 0.1 ? 0.15 : pinch * 1.5;
			const roundtripNow = () => {
				const live = inlineInk.strokes(rig.path);
				const saved = parsePage(sidecars.get(ids.get(rig.path)!)!, ids.get(rig.path)!).data.strokes;
				return saved.length === live.length && live.every((s, i) => {
					const q = saved[i]!;
					return s.id === q.id && s.points.length === q.points.length && s.points.every((p, j) => Math.abs(p.x - q.points[j]!.x) <= .005001 && Math.abs(p.y - q.points[j]!.y) <= .005001);
				});
			};
			for (let c = 0; c < lagOptions.zoomCycles * 2; c++) {
				reset();
				const reallocDraw = inkCanvasReallocs();
				const countBefore = inlineInk.strokes(rig.path).length;
				const x = Math.round(pr.left + 200 + (c % 8) * 30), y = Math.round(pr.top + 300 + (c % 3) * 40);
				const tDraw = performance.now();
				const drawGaps: number[] = [];
				const commitMs = drawAtTimed(view, x, y, 400 + c);
				let tGap = performance.now();
				const drawWork: number[] = [];
				let drawWorkAt = workMs;
				for (let f = 0; f < 4; f++) { await frame(); const now = performance.now(); drawGaps.push(r3(now - tGap)); drawWork.push(r3(workMs - drawWorkAt)); drawWorkAt = workMs; tGap = now; }
				const draw = { ...phase(reallocDraw), commitMs, wallMs: r3(performance.now() - tDraw), gaps: drawGaps, drawWork, gapMax: Math.max(...drawGaps) };
				const added = inlineInk.strokes(rig.path).length - countBefore;
				reset();
				const reallocZoom = inkCanvasReallocs();
				const from = overlay.pinchScaleNow as number, to = c % 2 === 0 ? high : low;
				const startSpread = 300, endSpread = startSpread * to / from;
				const tZoom = performance.now();
				const gestureGaps: number[] = [];
				setTouch(startSpread); router.beginPinch(pinchEvent("pointerdown"));
				tGap = performance.now();
				for (let k = 1; k <= 8; k++) {
					setTouch(startSpread + (endSpread - startSpread) * k / 8);
					router.updatePinch(pinchEvent("pointermove"));
					await frame();
					const now = performance.now(); gestureGaps.push(r3(now - tGap)); tGap = now;
				}
				router.endPinch(pinchEvent("pointerup"), { x: cx, y: cy });
				router.touchPos.clear();
				const tEnd = performance.now();
				const settleGaps: number[] = [];
				tGap = performance.now();
				const settleWork: number[] = [];
				let workAt = workMs;
				while (performance.now() - tEnd < 700) { await frame(); const now = performance.now(); settleGaps.push(r3(now - tGap)); settleWork.push(r3(workMs - workAt)); workAt = workMs; tGap = now; }
				const lateFrom = tEnd + 350;
				const late = paints.filter(p => p.at >= lateFrom && p.work !== "early");
				await new Promise(res => setTimeout(res, 0));
				const zoom = { ...phase(reallocZoom), from, to, settled: overlay.pinchScaleNow, cssScale: overlay.cssScale, wallMs: r3(performance.now() - tZoom),
					gestureGaps, settleGaps, settleWork, gapMax: Math.max(...gestureGaps, ...settleGaps), gapsOver32: [...gestureGaps, ...settleGaps].filter(g => g > 32).length,
					lateRepaints: late.length, lateFull: late.filter(p => p.work === "all").length, lateMs: r3(late.reduce((n, p) => n + p.ms, 0)),
					scrollLeft: scroller2.scrollLeft, scrollTop: scroller2.scrollTop, visualTop: scroller2.scrollTop * overlay.cssScale, visualLeft: scroller2.scrollLeft * overlay.cssScale };
				const tRoundtrip = performance.now();
				const roundtrip = roundtripNow();
				const roundtripMs = r3(performance.now() - tRoundtrip);
				await settle(2);
				const cycleFrames = (t0: number, t1: number) => longFrames.filter(f => f.start >= t0 && f.start < t1);
				zoomLoop.push({ drawLongFrames: cycleFrames(tDraw, tZoom), zoomLongFrames: cycleFrames(tZoom, tRoundtrip), cycle: c, scaleAtDraw: from, added, stored: inlineInk.strokes(rig.path).length, roundtrip, roundtripMs, backingBytes: bytes(), draw, zoom });
			}
		}
		loaf?.disconnect();
		const reflow: { error: number; origin: number }[] = [];
		if (lagOptions) {
			const observeOrigin = () => {
				const content = view.contentDOM.getBoundingClientRect();
				const top = content.top + parseFloat(getComputedStyle(view.contentDOM).paddingTop) * view.scaleY;
				const inkTop = overlay.inkLayer.getBoundingClientRect().top - overlay.lastPaintCam.y * overlay.scale;
				reflow.push({ error: Math.abs(top - inkTop), origin: top / overlay.cssScale + scroller2.scrollTop });
			};
			observeOrigin();
			sizer.style.marginTop = "1.25px";
			view.requestMeasure();
			await settle(8);
			overlay.scheduleRepaint("scroll"); await settle(2);
			observeOrigin();
			sizer.style.marginTop = "0px";
			view.requestMeasure();
			await settle(8);
			overlay.scheduleRepaint("scroll"); await settle(2);
			observeOrigin();
		}
		proto.repaint = realRepaint;
		proto.handleResize = realResize;
		proto.updateExtent = realExtent;
		proto.scheduleRepaint = realSchedule;
		proto.syncBand = realSyncBand;
		proto.syncCamera = realSyncCamera;
		proto.commitCameraScale = realCommitScale;
		proto.ownedColumnLayoutLeft = realOwnedLeft;
		if (realCanonicalY) proto.canonicalCameraY = realCanonicalY;
		if (Object.prototype.hasOwnProperty.call(overlay.camera, "setState")) delete overlay.camera.setState;
		z10?.stop();
		ledger.take = realTake;
		const strokes2 = inlineInk.strokes(rig.path).length;
		const live = inlineInk.strokes(rig.path);
		const saved = lagOptions ? parsePage(sidecars.get(ids.get(rig.path)!)!, ids.get(rig.path)!).data.strokes : [];
		const quality = lagOptions ? {
			originalUnchanged: JSON.stringify(live.slice(0, initialCount)) === initialInk,
			savedCount: saved.length,
			roundtrip: saved.length === live.length && live.every((s, i) => {
				const q = saved[i]!;
				return s.id === q.id && s.tool === q.tool && s.color === q.color && Math.abs(s.width - q.width) <= .000501 && s.points.length === q.points.length && s.points.every((p, j) => {
					const v = q.points[j]!;
					return Math.abs(p.x-v.x)<=.005001 && Math.abs(p.y-v.y)<=.005001 && Math.abs(p.pressure-v.pressure)<=.000501 && Math.abs(p.t-v.t)<=.500001;
				});
			}),
		} : null;
		view.destroy();
		pane.remove();
		return { z10: z10 ? { installedAt: z10.installedAt, rows: z10.rows, twin: z10.twin, refusalLog: z10.refusalLog, measureCalls: z10.measureCalls } : undefined, readable, plant, pinch, lagOptions, strokes: strokes2, rounds, selfTest, step, injected: LAG_STROKES, quality, reflow, farReached, zoomLoop, hostProof, longFrames, loafSupported: typeof PerformanceObserver !== "undefined" && (PerformanceObserver.supportedEntryTypes ?? []).includes("long-animation-frame"), stabilizerPresent: !!realCanonicalY,
			pointsPer, points: LAG_STROKES * pointsPer, fling, flingEvents: fling ? flingFrames : 1,
			hScrollable: true, offFrames: 0, maxOffBy: 0, endsOff: false, offDetail: [],
			columnXs: [], samples: 0, scrolled: true, sizerCentred: true, detectorProves: 0,
			probeScale: 0, scrollLefts: [], scrollWidths: [], clientWidthsSeen: [],
			icGranted: true, scanNulls: 0, scaleSpread: 0, grantXs: [], grantYs: [],
			scrollHeights: [], overflowXs: [], axisClasses: [], hscrollClasses: [],
			pinchPreviewFrames: 0, deferArmedFrames: 0 } as any;
	}

	const t0 = performance.now();
	const samples: Sample[] = [sample(overlay, view, sizer, t0)];
	const plantedAt: number[] = [];

	for (let step = 0; step < 6; step++) {
		if (plant === "twofinger") {
			const pr = pane.getBoundingClientRect();
			const f = { x: Math.round(pr.left + pr.width / 2), y: Math.round(pr.top + pr.height / 2) };
			overlay.pinch("move", overlay.pinchScaleNow, f);
		}
		if (plant === "hscroll" || plant === "twofinger") {
			scroller.scrollLeft += step % 2 === 0 ? 400 : -260;
		}
		if (step === 3) {
			if (plant === "scrollbar") {
				scroller.style.paddingRight = "15px";
			} else if (plant === "recentre") {
				pane.style.width = "500px";
				view.dom.style.width = "500px";
			}
			plantedAt.push(step);
		}
		scroller.scrollTop += 240;
		scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
		for (let f = 0; f < FRAMES_PER_STEP; f++) {
			if (plant === "twofinger" && f < 6) {
				const pr = pane.getBoundingClientRect();
				overlay.pinch("move", overlay.pinchScaleNow, { x: Math.round(pr.left + pr.width / 2), y: Math.round(pr.top + pr.height / 2) });
			}
			await frame();
			samples.push(sample(overlay, view, sizer, t0));
		}
	}
	await settle(12);
	samples.push(sample(overlay, view, sizer, t0));

	const probeScale = overlay.scale || 1;
	const painted = overlay.lastPaintCam;
	let detectorProves = 0;
	if (painted) {
		overlay.lastPaintCam = { ...painted, x: painted.x + 10 };
		const poked = sample(overlay, view, sizer, t0);
		detectorProves = poked.offBy === null ? 0 : Math.abs(poked.offBy);
		overlay.lastPaintCam = painted;
	}

	const off = samples.filter(s => s.offBy !== null && Math.abs(s.offBy) > VISIBLE_PX);
	const columnXs = [...new Set(samples.map(s => (s.columnX === null ? "null" : s.columnX.toFixed(2))))];
	const sizerLefts = [...new Set(samples.map(s => Math.round(s.sizerLeft * 100) / 100))];
	const clientWidths = [...new Set(samples.map(s => s.scrollerClientWidth))];

	const result = {
		readable,
		plant,
		pinch,
		pinchNow: overlay.pinchScaleNow,
		viewportOwned: !!overlay.viewportLayout,
		scrollLefts: [...new Set(samples.map(s => Math.round(s.scrollLeft * 100) / 100))],
		scrollWidths: [...new Set(samples.map(s => s.scrollWidth))],
		clientWidthsSeen: [...new Set(samples.map(s => s.scrollerClientWidth))],
		overflowXs: [...new Set(samples.map(s => s.overflowX))],
		axisClasses: [...new Set(samples.map(s => s.axisClass))],
		hscrollClasses: [...new Set(samples.map(s => s.hscrollClass))],
		hScrollable: samples.some(s => s.scrollWidth > s.scrollerClientWidth),
		axisPatched: !!overlay.axisGuard?.patched,
		scanNulls: samples.filter(s => s.columnX === null).length,
		scales: [...new Set(samples.map(s => s.scale))],
		cssScales: [...new Set(samples.map(s => s.cssScale))],
		fontZooms: [...new Set(samples.map(s => s.fontZoom))],
		scrollHeights: [...new Set(samples.map(s => s.scrollHeight))],
		grantXs: [...new Set(samples.map(s => s.grantX))],
		grantYs: [...new Set(samples.map(s => s.grantY))],
		deferArmedFrames: samples.filter(s => s.deferArmed).length,
		pinchPreviewFrames: samples.filter(s => s.pinchPreview).length,
		icGranted: samples.some(s => s.grantX > 0 || s.grantY > 0),
		scaleSpread: Math.max(...samples.map(s => s.scale)) - Math.min(...samples.map(s => s.scale)),
		strokes,
		columnLeftAtStart: colLeft,
		geoBefore,
		geoAfter: geo(),
		samples: samples.length,
		offFrames: off.length,
		maxOffBy: off.length ? Math.max(...off.map(s => Math.abs(s.offBy!))) : 0,
		lastOffAt: off.length ? off[off.length - 1]!.at : null,
		endsOff: samples[samples.length - 1]!.offBy !== null && Math.abs(samples[samples.length - 1]!.offBy!) > VISIBLE_PX,
		offDetail: off.slice(0, 6),
		columnXs,
		sizerLefts,
		clientWidths,
		plantedAt,
		detectorProves,
		probeScale,
		scrolled: samples[samples.length - 1]!.scrollTop > samples[0]!.scrollTop,
		sizerCentred: readable ? sizerLefts.some(l => l > 100) : true,
	};
	view.destroy();
	pane.remove();
	return result;
}

async function runFocal(readable: boolean, infiniteCanvas: boolean, moving: boolean, scenario: "ordinary" | "negative" | "maximum" | "second" | "second to 100" | "lazy" | "delayed" | "takeover" = "ordinary", input?: "reconfigureAll" | "reconfigureAllControl" | "mappedRemove" | "mappedRemoveControl" | "foreignReplace" | "foreignReplaceControl" | "setState" | "setStateControl" | "nonconverging" | "remove" | "recreate" | "removeControl" | "recreateControl" | "scrollReadWrite" | "missing" | "nonfirst" | "postMeasure" | "scrollImmediate" | "wheel" | "pen" | "keyboard" | "zoom" | "switch" | "destroy" | "pinch") {
	const rig = await mount(`focal-${readable}-${infiniteCanvas}-${moving}-${scenario}`, readable, infiniteCanvas, input === "missing" || input === "nonfirst" ? input : undefined);
	let destroyed = false;
	const { pane, view, overlay, path } = rig;
	const scroller = view.scrollDOM;
	if (input?.endsWith('Control')) {
		const dispatch = view.dispatch.bind(view);
		view.dispatch = ((spec: any) => spec?.effects === overlay.panAnchorHold?.issuance ? dispatch({}) : dispatch(spec)) as typeof view.dispatch;
	}
	const pr = pane.getBoundingClientRect();
	const penAt = { x: (contentOriginLeft(view.contentDOM) ?? pr.left) + 80, y: pr.top + 200 };
	drawAt(view, penAt.x, penAt.y, 191);
	await settle(8);
	const stroke = inlineInk.strokes(path)[0]!;
	const second = scenario.startsWith("second"), dx = second ? 40000 : 10000, dy = dx;
	inlineInk.commit(path, { ...stroke, id: stroke.id + '-far', points: stroke.points.map(p => ({ ...p, x: p.x + dx, y: p.y + dy })), bbox: { ...stroke.bbox, x: stroke.bbox.x + dx, y: stroke.bbox.y + dy } });
	overlay.scheduleRepaint('focal-ink');
	await settle(10);
	if (scenario === "maximum" || scenario === "lazy") { scroller.scrollLeft = scroller.scrollWidth; scroller.scrollTop = scroller.scrollHeight; }
	else if (scenario !== "negative") { scroller.scrollLeft = second ? 12000 : 4000; scroller.scrollTop = second ? 6000 : 2400; }
	await settle(10);
	let focal = { x: pr.left + pr.width * .75, y: pr.top + pr.height * .5 };
	const markerHost = view.contentDOM.parentElement!;
	markerHost.style.position = 'relative';
	const marker = markerHost.appendChild(document.createElement('span'));
	marker.style.cssText = 'position:absolute;width:2px;height:2px;background:red;pointer-events:none';
	const cr = markerHost.getBoundingClientRect();
	marker.style.left = `${focal.x - cr.left}px`;
	marker.style.top = `${focal.y - cr.top}px`;
	const initial = marker.getBoundingClientRect();
	const looseId = `${stroke.id}-loose`, looseBy = { x: scroller.scrollLeft + focal.x - 160 - penAt.x, y: scroller.scrollTop + focal.y - penAt.y };
	if (scenario === "second to 100") {
		const { lineAnchor: _, ...bare } = stroke;
		inlineInk.commit(path, { ...bare, id: looseId, points: stroke.points.map(p => ({ ...p, x: p.x + looseBy.x, y: p.y + looseBy.y })), bbox: { ...stroke.bbox, x: stroke.bbox.x + looseBy.x, y: stroke.bbox.y + looseBy.y } });
		overlay.scheduleRepaint('focal-ink');
		await settle(10);
	}
	const readLoose = () => {
		const s = inlineInk.strokes(path).find(s => s.id === looseId), o = overlay as any;
		if (!s) return null;
		return { under: o.inkLayer.getBoundingClientRect().top + (s.points[0]!.y + o.lineAnchorDy(s) - o.lastPaintCam.y) * o.scale - marker.getBoundingClientRect().top, line: s.lineAnchor?.line ?? null, textOut: view.contentDOM.getBoundingClientRect().right <= scroller.getBoundingClientRect().left };
	};
	let loose: ReturnType<typeof readLoose> & { underBefore?: number } | null = null;
	const rectOf = Element.prototype.getBoundingClientRect;
	const ink = overlay.inkLayer!.appendChild(marker.cloneNode() as HTMLElement), word = markerHost.appendChild(marker.cloneNode() as HTMLElement);
	let wordStart = { x: 0, k: 1 };
	const hang = () => {
		const k = overlay.cssScale, at = rectOf.call(marker), layer = rectOf.call(overlay.inkLayer!), column = rectOf.call(view.contentDOM), host = rectOf.call(markerHost);
		ink.style.left = `${(at.left - layer.left) / k}px`; ink.style.top = `${(at.top - layer.top) / k}px`;
		word.style.left = `${(column.left + column.width / 2 - host.left) / k + 340}px`;
		wordStart = { x: rectOf.call(word).left, k: overlay.pinchScaleNow };
	};
	hang();
	let origin = { x: initial.left, y: initial.top };
	let markerAtLeft = (initial.left - view.dom.getBoundingClientRect().left + scroller.scrollLeft * overlay.cssScale) / overlay.pinchScaleNow;
	let markerAtTop = (initial.top - view.dom.getBoundingClientRect().top + scroller.scrollTop * overlay.cssScale) / overlay.pinchScaleNow;
	const columnAtStart = ((contentOriginLeft(view.contentDOM) ?? NaN) - view.dom.getBoundingClientRect().left) / overlay.cssScale + scroller.scrollLeft;
	const boundaries: unknown[] = [];
	const consumer = overlay.consumeViewportScroll;
	if (consumer) overlay.consumeViewportScroll = function (range: any) {
		const hold = this.panAnchorHold;
		const row = { owned: this.scrollRangeOwners.has(range), held: !!hold, ready: hold?.ready, beforeTop: scroller.scrollTop, beforePan: { ...this.viewportPan }, afterTop: 0, afterPan: {}, consumed: false };
		row.consumed = consumer.call(this, range); row.afterTop = scroller.scrollTop; row.afterPan = { ...this.viewportPan }; boundaries.push(row); return row.consumed;
	};
	const warnings: string[] = [], warn = console.warn;
	console.warn = (...args: any[]) => { warnings.push(args.join(' ')); warn.apply(console, args); };
	const scrollWrites: unknown[] = [];
	const measures: unknown[] = [];
	const requestMeasure = view.requestMeasure.bind(view);
	const delayed = scenario === "delayed" || scenario === "takeover";
	let gateSettle = false;
	const heldMeasures: any[] = [];
	let settleReadSeen = false;
	let postMeasureGap: any = null, readWriteGap: any = null;
	if (input === 'nonconverging') {
		const updateExtent = overlay.updateExtent;
		overlay.updateExtent = function (...args: any[]) {
			const result = updateExtent.apply(this, args);
			if (this.panAnchorHold) rig.sizer.style.paddingTop = `${parseFloat(rig.sizer.style.paddingTop || '0') + 1}px`;
			return result;
		};
	}
	if (input === "postMeasure") view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of(() => {
		if (!settleReadSeen || postMeasureGap) return;
		const snapshot = () => ({ pan: { ...overlay.viewportPan }, left: scroller.scrollLeft, top: scroller.scrollTop });
		const top = scroller.scrollTop; scroller.scrollTop += 120;
		postMeasureGap = { delta: scroller.scrollTop - top, baseline: snapshot() };
		queueMicrotask(() => { postMeasureGap.after = snapshot(); });
	})) });
	const requestFrame = window.requestAnimationFrame.bind(window);
	let schedulingMeasure = false;
	window.requestAnimationFrame = callback => {
		if (!schedulingMeasure) return requestFrame(callback);
		return requestFrame(time => {
			if (gateSettle && input !== 'postMeasure' && input !== 'missing' && input !== 'nonfirst') heldMeasures.push(() => callback(time));
			else callback(time);
		});
	};
	view.requestMeasure = (request: any) => {
		const previous = schedulingMeasure; schedulingMeasure = true;
		try {
			if (!request) return requestMeasure();
			const state = () => ({ generation: overlay.viewportGeneration, left: scroller.scrollLeft, top: scroller.scrollTop, k: overlay.pinchScaleNow });
			measures.push({ phase: 'request', ...state() });
			return requestMeasure({ ...request, read: (...args: any[]) => { const result = request.read(...args); if (gateSettle && request.key === overlay && input === 'postMeasure' && !settleReadSeen && result) { settleReadSeen = true; queueMicrotask(() => { if (!postMeasureGap) view.dispatch({}); }); } measures.push({ phase: 'read', result, ...state() }); return result; },
				write: (value: any, ...args: any[]) => {
					if (input === 'scrollReadWrite' && request.key === overlay && value && !readWriteGap) {
						const snapshot = () => ({ pan: { ...overlay.viewportPan }, left: scroller.scrollLeft, top: scroller.scrollTop });
						const top = scroller.scrollTop; scroller.scrollTop += 120;
						readWriteGap = { delta: scroller.scrollTop - top, baseline: snapshot() };
						request.write?.(value, ...args); readWriteGap.after = snapshot();
						const w = view.dom.ownerDocument.defaultView ?? window;
						w.requestAnimationFrame(() => w.requestAnimationFrame(() => { readWriteGap.afterFrame = snapshot(); }));
						return;
					}
					measures.push({ phase: 'write-before', value, ...state() }); request.write?.(value, ...args); measures.push({ phase: 'write-after', ...state() });
				} });
		} finally { schedulingMeasure = previous; }
	};
	for (const key of ['scrollLeft', 'scrollTop'] as const) {
		let proto: object | null = scroller, descriptor: PropertyDescriptor | undefined;
		while (proto && !descriptor) { descriptor = Object.getOwnPropertyDescriptor(proto, key); proto = Object.getPrototypeOf(proto); }
		if (!descriptor?.get || !descriptor.set) throw new Error('missing native scroll accessor');
		const native = descriptor;
		Object.defineProperty(scroller, key, { configurable: true,
			get() { return native.get!.call(this); },
			set(value: number) { native.set!.call(this, value); scrollWrites.push({ key, value, actual: native.get!.call(this), stack: new Error().stack }); },
		});
	}
	const router = overlay.router;
	const touch = (spread: number, f: { x: number; y: number }) => {
		router.touchPos.set(801, { x: f.x - spread / 2, y: f.y });
		router.touchPos.set(802, { x: f.x + spread / 2, y: f.y });
	};
	touch(400, focal);
	router.beginPinch(new PointerEvent('pointerdown', { pointerId: 802, pointerType: 'touch' }));
	const takeover = { ownedAtBegin: !!overlay.viewportLayout, owned: false, frozen: null as number | null };
	const samples: ReturnType<typeof sampleFocal>[] = [];
	const pinchCosts: { settle: boolean; rectReads: number }[] = [];
	const requests: { generation: number; left: number; top: number; wantedLeft: number; wantedTop: number; maxLeft: number; maxTop: number }[] = [];
	let activeFocal = focal;
	const originalRect = Element.prototype.getBoundingClientRect;
	let reads = 0;
	Element.prototype.getBoundingClientRect = function () { reads++; return originalRect.call(this); };
	const sampleFocal = (phase: string, f: { x: number; y: number }, cost: number) => {
		const live = phase.includes('preview'), r = originalRect.call(live ? ink : marker), w = originalRect.call(word);
		const columnContentX = ((contentOriginLeft(view.contentDOM) ?? NaN) - originalRect.call(view.dom).left) / overlay.cssScale + scroller.scrollLeft;
		const targetX = Math.min(origin.x + f.x - focal.x, originalRect.call(view.dom).left + markerAtLeft * overlay.pinchScaleNow);
		const targetY = Math.min(origin.y + f.y - focal.y, originalRect.call(view.dom).top + markerAtTop * overlay.pinchScaleNow);
		return { phase, columnContentX, connected: marker.isConnected, k: overlay.pinchScaleNow, x: r.left, y: r.top, fx: origin.x + f.x - focal.x, fy: origin.y + f.y - focal.y,
			targetX, targetY, rawFocalDriftX: r.left - origin.x - f.x + focal.x, rawFocalDriftY: r.top - origin.y - f.y + focal.y,
			driftX: r.left - targetX, driftY: r.top - targetY,
			wordDrift: live ? [w.left - origin.x - f.x + focal.x - (wordStart.x - origin.x) * overlay.pinchScaleNow / wordStart.k, w.top - origin.y - f.y + focal.y] : null,
			scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop,
			maxLeft: scroller.scrollWidth - scroller.clientWidth, maxTop: scroller.scrollHeight - scroller.clientHeight, rectReads: cost };
	};
	const apply = overlay.applyPinchScale;
	const writeScroll = overlay.setViewportScroll;
	overlay.setViewportScroll = function (left: number, top: number) {
		const r = originalRect.call(marker), scale = overlay.cssScale;
		requests.push({ generation: overlay.viewportGeneration, left, top, wantedLeft: scroller.scrollLeft + (r.left - origin.x - activeFocal.x + focal.x) / scale,
			wantedTop: scroller.scrollTop + (r.top - origin.y - activeFocal.y + focal.y) / scale,
			maxLeft: scroller.scrollWidth - scroller.clientWidth, maxTop: scroller.scrollHeight - scroller.clientHeight });
		return writeScroll.call(this, left, top);
	};
	overlay.applyPinchScale = function (next: number, commit: boolean, centroid: unknown) {
		const before = reads;
		const result = apply.call(this, next, commit, centroid);
		if (!takeover.owned && overlay.viewportLayout) { takeover.owned = true; takeover.frozen = overlay.viewportLayout.columnLocal; }
		pinchCosts.push({ settle: commit, rectReads: reads - before });
		samples.push(sampleFocal(commit ? 'commit-call' : 'preview-sync', activeFocal, reads - before));
		return result;
	};
	try {
		let f = focal;
		const ratios = delayed ? [1.25, 1.5, 2] : scenario === "maximum" || scenario === "lazy" ? [1.05, 1.05, 1.05] : [.5, .25, .25];
		for (const [i, k] of ratios.entries()) {
			f = { x: focal.x + (moving ? i * 23.25 : 0), y: focal.y + (moving ? i * 13.5 : 0) };
			if (scenario === "maximum" || scenario === "lazy") f = { x: focal.x - i * 200, y: focal.y - i * 140 };
			activeFocal = f;
			if (scenario === "lazy" && i === 1) {
				inlineInk.commit(path, { ...stroke, id: stroke.id + '-lazy', points: stroke.points.map(p => ({ ...p, x: p.x + 20000, y: p.y + 20000 })), bbox: { ...stroke.bbox, x: stroke.bbox.x + 20000, y: stroke.bbox.y + 20000 } });
			}
			touch(400 * k, f);
			reads = 0;
			router.updatePinch(new PointerEvent('pointermove', { pointerId: 802, pointerType: 'touch' }));
			await frame();
			const cost = reads;
			samples.push(sampleFocal('preview', f, cost));
		}
		reads = 0;
		gateSettle = delayed;
		router.endPinch(new PointerEvent('pointerup', { pointerId: 802, pointerType: 'touch' }), f);
		const settleGeneration = overlay.viewportGeneration, settleReceipt = overlay.panAnchorHold;
		 samples.push(sampleFocal('settle-sync', f, reads));
		for (let i = 0; i < 40; i++) { reads = 0; await frame(); const cost = reads; samples.push(sampleFocal(`settle-${i}`, f, cost)); }
		let takeoverDelta = 0;
		let cancellation: any = null;
		if (delayed) {
			if (scenario === "takeover") {
				const before = scroller.scrollTop;
				scroller.scrollTop += 120;
				takeoverDelta = scroller.scrollTop - before;
				origin.y -= takeoverDelta * overlay.cssScale;
				await frame(); samples.push(sampleFocal('navigation', f, 0));
			}
			const deadline = performance.now() + (input ? 0 : 450);
			while (performance.now() < deadline) { await frame(); samples.push(sampleFocal('delayed-wait', f, 0)); }
			if (input) {
				const heldBefore = !!overlay.panAnchorHold;
				const panBefore = { ...overlay.viewportPan };
				const recreating = input.replace('Control', '') === 'recreate', steps: any[] = [];
				const step = (name: string): void => {
					if (!recreating) return;
					const o = overlayForPath(path) as any, strokes = inlineInk.strokes(path);
					const dys = o ? strokes.map((s: any) => o.lineAnchorDy(s) as number) : [];
					const granted = surfaceExtents.get(path);
					steps.push({
						step: name, top: scroller.scrollTop, scrollHeight: scroller.scrollHeight, overlay: o === overlay ? 'old' : o ? 'new' : 'none',
						anchored: strokes.filter((s: any) => s.lineAnchor).length, of: strokes.length,
						dy: dys.length ? [Math.min(...dys), Math.max(...dys)] : null,
						frontier: o ? inkFrontier(o.noteStrokes(path)) : inkFrontier(strokes),
						granted: { x: granted.x, y: granted.y }, spacerTop: o ? o.spacerTop : null,
					});
				};
				step('before');
				if (input === "postMeasure") { }
				else if (input === "scrollImmediate" || input === "missing" || input === "nonfirst") scroller.scrollTop += 120;
				else if (input === "wheel") scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
				else if (input === "keyboard") view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
				else if (input === "pen") drawAt(view, pr.left + 400, pr.top + 200, 905);
				else if (input === "zoom") overlay.commitCameraScale(1, { left: 0, top: 0 });
				else if (input === "switch") { (view.state.field(editorInfoField) as any).file = { path: `${path}-next.md` }; view.dispatch({}); }
				else if (input === "destroy") { view.destroy(); destroyed = true; }
				else if (input && ['remove','recreate','reconfigureAll','mappedRemove','foreignReplace','setState'].includes(input.replace('Control',''))) {
					const mode = input.replace('Control','');
					if (mode === 'mappedRemove') view.dispatch({ changes: { from: 0, insert: 'mapped before removal\n' }, filter: false });
					if (mode === 'foreignReplace') view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.cursor(view.state.doc.length), { y: 'end' }), filter: false });
					if (mode === 'setState') view.setState(view.state);
					else if (mode === 'remove' || mode === 'recreate') {
						view.dispatch({ effects: rig.overlayCompartment.reconfigure([]), filter: false });
						step('removed');
						if (mode === 'recreate') view.dispatch({ effects: rig.overlayCompartment.reconfigure(rig.overlayExtensions), filter: false });
						step('recreated');
					} else view.dispatch({ effects: StateEffect.reconfigure.of(rig.baseExtensions), filter: false });
				}
				else { touch(400, f); router.beginPinch(new PointerEvent('pointerdown', { pointerId: 802, pointerType: 'touch' })); touch(450, f); router.updatePinch(new PointerEvent('pointermove', { pointerId: 802, pointerType: 'touch' })); }
				const snapshot = () => ({ pan: { ...overlay.viewportPan }, left: scroller.scrollLeft, top: scroller.scrollTop, scale: overlay.pinchScaleNow, writes: requests.filter(r => r.generation === settleGeneration).length, container: !!overlay.container });
				const baseline = snapshot(), revoked = !overlay.panAnchorHold;
				step('baseline');
				gateSettle = false;
				for (const resume of heldMeasures) resume();
				await Promise.resolve();
				step('resumed');
				cancellation = { input, heldBefore, panBefore, revoked, revokedAfter: !overlay.panAnchorHold, baseline, after: snapshot(), steps };
				if (input && ['remove','recreate','reconfigureAll','mappedRemove','foreignReplace','setState'].includes(input.replace('Control',''))) {
					for (let i = 0; i < 8; i++) { await frame(); step(`frame-${i}`); }
					cancellation.drained = snapshot();
					cancellation.consumerBeforeCleanup = view.state.facet(EditorView.scrollHandler).map(f => f.name);
					view.dispatch({ effects: StateEffect.reconfigure.of(rig.baseExtensions), filter: false });
					cancellation.consumerAfterCleanup = view.state.facet(EditorView.scrollHandler).map(f => f.name);
					cancellation.extendersAfterCleanup = view.state.facet(EditorState.transactionExtender).length;
				}
			} else {
				gateSettle = false;
				for (const resume of heldMeasures) resume();
				for (let i = 0; i < 20; i++) { await frame(); samples.push(sampleFocal(`released-${i}`, f, 0)); }
			}
		}
		if (second) {
			const underBefore = readLoose()?.under;
			const r = originalRect.call(marker);
			origin = { x: r.left, y: r.top }; focal = { ...origin }; activeFocal = focal;
			markerAtLeft = (r.left - originalRect.call(view.dom).left + scroller.scrollLeft * overlay.cssScale) / overlay.pinchScaleNow;
			markerAtTop = (r.top - originalRect.call(view.dom).top + scroller.scrollTop * overlay.cssScale) / overlay.pinchScaleNow;
			hang();
			touch(400, focal); router.beginPinch(new PointerEvent('pointerdown', { pointerId: 802, pointerType: 'touch' }));
			for (const ratio of scenario === "second" ? [2.92, 1.64, .4] : [1.5, 2.5, 4]) {
				touch(400 * ratio, focal); reads = 0;
				router.updatePinch(new PointerEvent('pointermove', { pointerId: 802, pointerType: 'touch' }));
				await frame(); const cost = reads; samples.push(sampleFocal('second-preview', focal, cost));
			}
			router.endPinch(new PointerEvent('pointerup', { pointerId: 802, pointerType: 'touch' }), focal);
			samples.push(sampleFocal('second-settle-sync', focal, 0));
			for (let i = 0; i < (scenario === "second" ? 8 : 40); i++) { await frame(); samples.push(sampleFocal(`second-settle-${i}`, focal, 0)); }
			loose = readLoose();
			if (loose) loose.underBefore = underBefore;
		}
		return { readable, infiniteCanvas, moving, scenario, consumerFirst: overlay.firstSettleConsumer?.(), consumerNames: view.state.facet(EditorView.scrollHandler).map(f => f.name), warnings, boundaries, cancellation, postMeasureGap, readWriteGap, settleOutcome: settleReceipt?.outcome, settleAttempts: settleReceipt?.attempts, heldMeasures: heldMeasures.length, takeoverDelta, holdRemaining: !!overlay.panAnchorHold, columnAtStart, takeover, pinchCosts, requests, scrollWrites, measures, strokes: inlineInk.strokes(path).length, initial: origin, samples, loose };
	} finally { console.warn = warn; window.requestAnimationFrame = requestFrame; Element.prototype.getBoundingClientRect = originalRect; if (!destroyed) view.destroy(); pane.remove(); }
}


async function runCentroidPan(readable: boolean, infiniteCanvas: boolean) {
	const { pane, view, overlay, path } = await mount(`centroid-${readable}-${infiniteCanvas}`, readable, infiniteCanvas);
	const router = overlay.router, pr = pane.getBoundingClientRect(), scroller = view.scrollDOM;
	const samples: any[] = [], releases: any[] = [], warnings: string[] = [];
	const warn = console.warn;
	console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); warn.apply(console, args); };
	const point = (y: number) => ({ x: pr.left + pr.width / 2, y: pr.top + y });
	const touch = (spread: number, y: number) => {
		const f = point(y);
		router.touchPos.set(811, { x: f.x - spread / 2, y: f.y });
		router.touchPos.set(812, { x: f.x + spread / 2, y: f.y });
	};
	const event = (type: string) => new PointerEvent(type, { pointerId: 812, pointerType: 'touch' });
	let lastY = 0;
	const move = (spread: number, y: number) => { lastY = y; touch(spread, y); return router.updatePinch(event('pointermove')); };
	const sample = (phase: string) => {
		const content = view.contentDOM.getBoundingClientRect(), line = view.contentDOM.querySelector('.cm-line');
		const range = document.createRange(); if (line) range.selectNodeContents(line);
		const text = line ? range.getBoundingClientRect() : null;
		const overlap = (top: number, bottom: number) => Math.max(0, Math.min(pr.bottom, bottom) - Math.max(pr.top, top));
		const hit = document.elementFromPoint(point(400).x, point(400).y);
		const row = { phase, scale: overlay.pinchScaleNow, panY: overlay.viewportPan.y, scrollTop: scroller.scrollTop,
			contentTop: content.top, contentBottom: content.bottom, overlapY: overlap(content.top, content.bottom),
			firstText: line?.textContent, textTop: text?.top, textOverlapY: text ? overlap(text.top, text.bottom) : 0,
			hitSurface: !!hit && scroller.contains(hit), scrollerTop: scroller.getBoundingClientRect().top };
		(row as any).centroidY = lastY;
		samples.push(row); return row;
	};
	const end = async (phase: string, y: number) => {
		const before = sample(`${phase}-before-lift`);
		router.endPinch(event('pointerup'), point(y));
		const hold = overlay.panAnchorHold;
		const immediate = sample(`${phase}-lift`);
		router.touchPos.clear(); await settle(8);
		const bouncing = (): boolean => typeof (overlay as any).overscrollBounceReadout === "function"
			&& (overlay as any).overscrollBounceReadout().active;
		const waitStart = performance.now();
		for (let w = 0; w < 40 && !bouncing(); w++) await frame();
		let seen = bouncing(), steady = 0, prev: number | null = null;
		while (performance.now() - waitStart < 1500 && !(seen && steady >= 2)) {
			await frame();
			if (bouncing()) seen = true;
			if (!seen && performance.now() - waitStart > 250) seen = true;
			const now = view.contentDOM.getBoundingClientRect().top;
			steady = !bouncing() && prev !== null && Math.abs(now - prev) <= 0.1 ? steady + 1 : 0;
			prev = now;
		}
		const after = sample(`${phase}-settled`);
		releases.push({ phase, outcome: hold?.outcome, held: !!overlay.panAnchorHold,
			syncJump: immediate.contentTop - before.contentTop, jump: after.contentTop - before.contentTop });
	};
	const begin = async (phase: string, y: number) => {
		for (let i = 0; i < 90 && typeof (overlay as any).overscrollBounceReadout === "function"
			&& (overlay as any).overscrollBounceReadout().active; i++) await frame();
		lastY = y;
		touch(400, y); router.beginPinch(event('pointerdown'));
		move(416, y); move(400, y); await frame(); sample(`${phase}-start`);
	};
	try {
		drawAt(view, (contentOriginLeft(view.contentDOM) ?? pr.left) + 80, pr.top + 200, 191);
		await settle(8);
		const original = JSON.stringify(inlineInk.strokes(path));
		touch(400, 400); router.beginPinch(event('pointerdown')); move(100, 400); await frame();
		await end('seed', 400);
		for (let i = 0; i < 90 && typeof (overlay as any).overscrollBounceReadout === "function"
			&& (overlay as any).overscrollBounceReadout().active; i++) await frame();
		const unengagedBefore = sample('unengaged-before');
		touch(400, 200); router.beginPinch(event('pointerdown'));
		const unengagedClaimed = move(400, 650); await frame();
		router.endPinch(event('pointerup'), point(650)); router.touchPos.clear();
		const unengagedAfter = sample('unengaged-after');
		for (let gesture = 0; gesture < 4; gesture++) {
			await begin(`down-${gesture}`, 200);
			for (const y of [350, 500, 650]) { move(400, y); await frame(); sample(`down-${gesture}-${y}`); }
			if (gesture === 3) {
				move(400, 575); await frame(); sample('saturated-reverse-75');
				move(400, 200); await frame(); sample('saturated-return-start');
				move(400, 125); await frame(); sample('saturated-recovered');
			}
			await end(`down-${gesture}`, gesture === 3 ? 125 : 650);
		}
		await begin('reverse', 650);
		for (const y of [575, 500]) { move(400, y); await frame(); sample(`reverse-${y}`); }
		await end('reverse', 500);
		const beforeScroll = sample('scroll-before'), originalTop = scroller.scrollTop;
		scroller.scrollTop += 120; await settle(4); const afterScroll = sample('scroll-forward');
		scroller.scrollTop = originalTop; await settle(4); const afterReturn = sample('scroll-return');
		const beforeInk = inlineInk.strokes(path).length;
		const content = view.contentDOM.getBoundingClientRect(), penX = (contentOriginLeft(view.contentDOM) ?? content.left) + 20, penY = Math.max(pr.top + 100, content.top + 100);
		const penTarget = document.elementFromPoint(penX, penY), penHit = !!penTarget && scroller.contains(penTarget);
		drawAt(view, penX, penY, 919); await settle(8);
		return { readable, infiniteCanvas, samples, releases, warnings, unengagedClaimed,
			unengagedDelta: unengagedAfter.contentTop - unengagedBefore.contentTop,
			scrollDelta: afterScroll.scrollTop - beforeScroll.scrollTop, scrollPaintDelta: afterScroll.contentTop - beforeScroll.contentTop,
			scrollReturnDelta: afterReturn.contentTop - beforeScroll.contentTop, penHit,
			penStrokes: inlineInk.strokes(path).length - beforeInk,
			originalUnchanged: JSON.stringify(inlineInk.strokes(path).slice(0, beforeInk)) === original };
	} finally { console.warn = warn; view.destroy(); pane.remove(); }
}

async function runTopBoundary(readable: boolean, infiniteCanvas: boolean, tiny = false, external = 1, axis: 'top' | 'left' | 'corner' = 'top', debug = false, paneSize?: { w: number; h: number }) {
	const { pane, view, overlay, sizer, path } = await mount(`${axis}-${readable}-${infiniteCanvas}-${tiny}`, readable, infiniteCanvas, undefined, false, 400, paneSize);
	const title = document.createElement('div'); title.textContent = 'A note title'; title.style.cssText = 'height:52px;flex:none';
	sizer.style.paddingTop = '16px'; sizer.insertBefore(title, sizer.firstChild);
	pane.style.transform = `scale(${external})`; pane.style.transformOrigin = '0 0'; overlay.handleResize();
	if (tiny) {
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'small' } });
		if (axis !== 'top') {
			sizer.style.width = '16px'; sizer.style.maxWidth = '16px'; sizer.style.marginLeft = '12px';
			view.contentDOM.style.width = '16px'; view.contentDOM.style.maxWidth = '16px';
		}
	}
	await settle(8);
	const pr = pane.getBoundingClientRect(), naturalInset = view.contentDOM.getBoundingClientRect().top - view.dom.getBoundingClientRect().top;
	const naturalLeft = contentOriginLeft(view.contentDOM)! - view.dom.getBoundingClientRect().left;
	if (!tiny && axis !== 'top') {
		drawAt(view, contentOriginLeft(view.contentDOM)! + 80 * external, 200 * external, 193);
		await settle(8);
		const stroke = inlineInk.strokes(path)[0]!;
		inlineInk.commit(path, { ...stroke, id: stroke.id + '-far', points: stroke.points.map(p => ({ ...p, x: p.x + 10000, y: p.y + 10000 })), bbox: { ...stroke.bbox, x: stroke.bbox.x + 10000, y: stroke.bbox.y + 10000 } });
		overlay.scheduleRepaint('boundary-ink'); await settle(10);
	}
	const inkBefore = JSON.stringify(inlineInk.strokes(path));
	if (debug) { (globalThis as any).__HW_PAN_DEBUG = true; (globalThis as any).__HW_SETTLE_PAN = []; }
	const router = overlay.router, rows: any[] = [], releases: any[] = [], easeCovers: any[] = [];
	let lastSpread = 0, lastPos = 0;
	const centroid = (position: number) => ({ x: pr.left + (axis === 'top' ? 500 : position), y: axis === 'left' ? 400 : position });
	const touch = (spread: number, position: number) => { lastSpread = spread; lastPos = position; const p = centroid(position); router.touchPos.set(831, { x: p.x - spread / 2, y: p.y }); router.touchPos.set(832, { x: p.x + spread / 2, y: p.y }); };
	const event = (type: string) => new PointerEvent(type, { pointerId: 832, pointerType: 'touch' });
	const move = (spread: number, y: number) => { touch(spread, y); router.updatePinch(event('pointermove')); };
	const sample = (phase: string) => {
		const top = view.contentDOM.getBoundingClientRect().top, expectedTop = view.dom.getBoundingClientRect().top + naturalInset * overlay.pinchScaleNow;
		const left = contentOriginLeft(view.contentDOM)!, expectedLeft = view.dom.getBoundingClientRect().left + naturalLeft * overlay.pinchScaleNow;
		const row = { phase, spread: lastSpread, centroidX: axis === 'top' ? 500 : lastPos, centroidY: axis === 'left' ? 400 : lastPos, left, expectedLeft, exposureX: left - expectedLeft, top, expectedTop, exposure: top - expectedTop, scale: overlay.pinchScaleNow, g: (() => { const L: any = (overlay as any).viewportLayout; const pp = (overlay as any).filePath?.(); return L ? { columnBox: L.columnBox, paneWidth: L.paneWidth, externalScale: L.externalScale, gutterX: L.gutterX, gutterScreen: L.gutterScreen, layoutWidth: L.width, columnInset: L.columnInset, inkOnlyX: pp ? inkFrontier(inlineInk.strokes(pp)).x : 0, conflatedX: pp ? (surfaceExtents.get(pp)?.x ?? 0) : 0, columnLocal: L.columnLocal, marginVar: parseFloat(view.dom.style.getPropertyValue('--handwriting-column-margin-left')) || 0, fontZoom: (overlay as any).fontZoom } : null; })(), scrollLeft: view.scrollDOM.scrollLeft, scrollTop: view.scrollDOM.scrollTop, panX: overlay.viewportPan.x, panY: overlay.viewportPan.y };
		if (debug) {
			const o = overlay as any, layout = o.viewportLayout;
			Object.assign(row, {
				pageInkX: o.pageInkX, columnBox: layout?.columnBox ?? null, fontZoom: o.fontZoom,
				pageContentWidth: Math.max(layout?.columnBox ?? 0, (o.pageInkX ?? 0) * o.fontZoom),
				storeFrontierX: surfaceExtents.get(path)?.x ?? null,
				strokeFrontierX: inkFrontier(inlineInk.strokes(path))?.x ?? null,
				fitReadout: o.panFitReadout ? o.panFitReadout() : null,
				dragGate: (o as any).dragGateReadout ? (o as any).dragGateReadout() : null,
			});
		}
		rows.push(row); return row;
	};
	const begin = async (y = 200) => { touch(400, y); router.beginPinch(event('pointerdown')); move(384, y); move(400, y); await frame(); };
	const end = async (phase: string, y: number) => {
		const before = sample(`${phase}-before-lift`); router.endPinch(event('pointerup'), centroid(y));
		const immediate = sample(`${phase}-lift`), hold = overlay.panAnchorHold;
		const cover: any = { phase, frames: 0, from: null }; easeCovers.push(cover);
		const readCover = (): boolean => { const o = overlay as any, b = o.overscrollBounceReadout?.(); if (!b || !b.active) return false;
			const ink = o.committedCanvas?.getBoundingClientRect?.(), pane = view.scrollDOM.getBoundingClientRect(), sd = view.scrollDOM, cs = o.cssScale;
			Object.assign(cover, { from: [b.fromX, b.fromY], offset: [b.x, b.y], ink: ink ? [ink.left, ink.top, ink.right, ink.bottom] : null, pane: [pane.left, pane.top, pane.right, pane.bottom],
				cssScale: cs, margin: bandMargin(sd.clientHeight, cs), room: [sd.scrollWidth - sd.scrollLeft - sd.clientWidth, sd.scrollHeight - sd.scrollTop - sd.clientHeight] }); return true; };
		if (!readCover()) { const poll = () => { if (!readCover() && ++cover.frames < 30) requestAnimationFrame(poll); }; requestAnimationFrame(poll); }
		router.touchPos.clear(); await settle(8); const after = sample(`${phase}-settled`);
		const bouncing = (): boolean => typeof (overlay as any).overscrollBounceReadout === "function"
			&& (overlay as any).overscrollBounceReadout().active;
		let seen = false;
		for (let w = 0; w < 40 && !bouncing(); w++) await frame();
		if (bouncing()) seen = true;
		const easeStart = performance.now();
		let easePrevX: number | null = null, easePrevY: number | null = null, easeSteady = 0, easeFrames = 0;
		for (; performance.now() - easeStart < 1500 && !(seen && easeSteady >= 2); easeFrames++) {
			await frame();
			const nowX = contentOriginLeft(view.contentDOM);
			const nowY = view.contentDOM.getBoundingClientRect().top;
			if (bouncing()) seen = true;
			const still = !bouncing() && nowX !== null && easePrevX !== null && easePrevY !== null
				&& Math.abs(nowX - easePrevX) <= 0.1 && Math.abs(nowY - easePrevY) <= 0.1;
			easeSteady = still ? easeSteady + 1 : 0;
			if (!seen && performance.now() - easeStart > 250) seen = true;
			easePrevX = nowX; easePrevY = nowY;
		}
		const arrived: any = sample(`${phase}-arrived`);
		arrived.eased = easeSteady >= 2; arrived.easeFrames = easeFrames;
		releases.push({ phase, syncJump: immediate.top - before.top, jump: arrived.top - before.top, syncJumpX: immediate.left - before.left, jumpX: arrived.left - before.left, settledJump: after.top - before.top, settledJumpX: after.left - before.left, outcome: hold?.outcome, held: !!overlay.panAnchorHold });
	};
	try {
		if (tiny) { if (!overlay.commitCameraScale(.1, { left: 0, top: 0 })) throw new Error('tiny-note zoom refused'); await settle(8); }
		sample('natural');
		touch(400, 400); router.beginPinch(event('pointerdown'));
		move(200, 400); await frame(); sample('zoom-out'); await end('zoom-out', 400);
		for (let i = 0; i < 3; i++) {
			await begin(); sample(`repeat-${i}-start`);
			for (const y of [350, 500, 650]) { move(400, y); await frame(); sample(`repeat-${i}-${y}`); }
			if (i === 2) { move(400, 575); await frame(); sample('reverse-75'); }
			await end(`repeat-${i}`, i === 2 ? 575 : 650);
		}
		if (!tiny) {
			overlay.commitCameraScale(.5, { left: axis === 'top' ? 0 : 500, top: axis === 'left' ? 0 : 500 }); await settle(8); sample('reachable-start');
			await begin(); const before = sample('reachable-before'); move(400, 240); await frame(); const after = sample('reachable-move');
			move(400, 650); await frame(); sample('reachable-top'); await end('reachable', 650);
			await begin(400);
			sample('scale-only-begin');
			const frozen = JSON.stringify([overlay.pinchAnchor.focalX, overlay.pinchAnchor.focalY, overlay.pinchAnchor.hostTop, overlay.pinchAnchor.fromScale]);
			move(200, 400); await frame(); sample('scale-only-out'); move(400, 400); await frame(); sample('scale-only-back');
			const anchorUnchanged = frozen === JSON.stringify([overlay.pinchAnchor.focalX, overlay.pinchAnchor.focalY, overlay.pinchAnchor.hostTop, overlay.pinchAnchor.fromScale]);
			await end('scale-only', 400);
			overlay.commitCameraScale(.5, { left: 0, top: 0 }); await settle(8);
			await begin(400); sample('mixed-begin'); move(200, 450); move(400, 375); await frame(); sample('mixed-coalesced'); await end('mixed', 375);
			overlay.commitCameraScale(.5, { left: 0, top: 0 }); await settle(8);
			await begin(); sample('pending-begin'); move(400, 650); move(400, 575);
			router.endPinch(event('pointerup'), centroid(575)); router.touchPos.clear(); sample('pending-lift'); await settle(8); sample('pending-settled');
			{
				let prev: number | null = null, steady = 0, frames = 0;
				for (; frames < 60 && steady < 2; frames++) {
					await frame();
					const now = contentOriginLeft(view.contentDOM);
					steady = now !== null && prev !== null && Math.abs(now - prev) <= 0.1 ? steady + 1 : 0;
					prev = now;
				}
				const arrived: any = sample('pending-arrived');
				arrived.eased = steady >= 2; arrived.easeFrames = frames;
			}
			return { axis, readable, infiniteCanvas, tiny, external, naturalInset, naturalLeft, rows, releases, contentBoxHost: parseFloat(getComputedStyle(view.scrollDOM).width), columnBox: sizer.offsetWidth, reachableDelta: after.top - before.top, reachableX: after.left - before.left, anchorUnchanged, inkUnchanged: JSON.stringify(inlineInk.strokes(path)) === inkBefore, settlePan: debug ? (globalThis as any).__HW_SETTLE_PAN : undefined, easeCovers };
		}
		return { axis, readable, infiniteCanvas, tiny, external, naturalInset, naturalLeft, rows, releases, contentBoxHost: parseFloat(getComputedStyle(view.scrollDOM).width), columnBox: sizer.offsetWidth, inkUnchanged: JSON.stringify(inlineInk.strokes(path)) === inkBefore, settlePan: debug ? (globalThis as any).__HW_SETTLE_PAN : undefined, easeCovers };
	} finally { view.destroy(); pane.remove(); }
}

async function runFarEndEase(o: { readable: boolean; infiniteCanvas: boolean; external: number; corner: boolean; toScale: number; paneSize?: { w: number; h: number } }) {
	const { pane, view, overlay } = await mount(`farend-${o.readable}-${o.infiniteCanvas}-${o.external}-${o.corner}-${o.toScale}`, o.readable, o.infiniteCanvas, undefined, false, 400, o.paneSize);
	pane.style.transform = `scale(${o.external})`; pane.style.transformOrigin = '0 0'; overlay.handleResize();
	await settle(8);
	try {
		const sd = view.scrollDOM, router = overlay.router;
		sd.scrollTop = sd.scrollHeight; if (o.infiniteCanvas && o.corner) sd.scrollLeft = sd.scrollWidth; view.requestMeasure();
		await settle(12);
		const before = { scrollLeft: sd.scrollLeft, scrollTop: sd.scrollTop, rangeX: sd.scrollWidth - sd.clientWidth, rangeY: sd.scrollHeight - sd.clientHeight, clientW: sd.clientWidth, clientH: sd.clientHeight };
		const pr = sd.getBoundingClientRect();
		const focal = { x: pr.left + (o.corner ? 40 : pr.width / 2), y: pr.top + 40 };
		const event = (type: string) => new PointerEvent(type, { pointerId: 832, pointerType: 'touch' });
		const touch = (spread: number) => { router.touchPos.set(831, { x: focal.x - spread / 2, y: focal.y }); router.touchPos.set(832, { x: focal.x + spread / 2, y: focal.y }); };
		touch(400); router.beginPinch(event('pointerdown'));
		const steps = 12;
		for (let i = 1; i <= steps; i++) { touch(400 * (1 + (o.toScale - 1) * i / steps)); router.updatePinch(event('pointermove')); await frame(); }
		const content = view.contentDOM.getBoundingClientRect(), paneBox = sd.getBoundingClientRect();
		const atLift = { k: overlay.pinchScaleNow, blankRight: paneBox.right - content.right, blankBottom: paneBox.bottom - content.bottom, drag: !!overlay.boundReadout?.dragFrame };
		router.endPinch(event('pointerup'), focal);
		const cover: any = { frames: 0, from: null };
		const readCover = (): boolean => { const b = overlay.overscrollBounceReadout?.(); if (!b || !b.active) return false;
			const ink = overlay.committedCanvas?.getBoundingClientRect?.(), p = sd.getBoundingClientRect(), cs = overlay.cssScale;
			Object.assign(cover, { from: [b.fromX, b.fromY], offset: [b.x, b.y], rest: [b.restX, b.restY], ink: ink ? [ink.left, ink.top, ink.right, ink.bottom] : null, pane: [p.left, p.top, p.right, p.bottom],
				cssScale: cs, margin: bandMargin(sd.clientHeight, cs), room: [sd.scrollWidth - sd.scrollLeft - sd.clientWidth, sd.scrollHeight - sd.scrollTop - sd.clientHeight] }); return true; };
		if (!readCover()) for (; cover.frames < 30; cover.frames++) { await frame(); if (readCover()) break; }
		router.touchPos.clear();
		for (let w = 0; w < 120 && overlay.overscrollBounceReadout?.().active; w++) await frame();
		await settle(4);
		const after = { k: overlay.pinchScaleNow, scrollLeft: sd.scrollLeft, scrollTop: sd.scrollTop };
		return { ...o, before, atLift, cover, after };
	} finally { view.destroy(); pane.remove(); }
}

async function runMarginPayment(readable: boolean, infiniteCanvas: boolean, external = 1) {
	const { pane, view, overlay, sizer, path } = await mount(`margin-payment-${readable}-${infiniteCanvas}`, readable, infiniteCanvas);
	const title = document.createElement('div'); title.textContent = 'A note title'; title.style.cssText = 'height:52px;flex:none';
	sizer.style.paddingTop = '16px'; sizer.insertBefore(title, sizer.firstChild);
	pane.style.transform = `scale(${external})`; pane.style.transformOrigin = '0 0'; overlay.handleResize();
	view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'small' } });
	sizer.style.width = '16px'; sizer.style.maxWidth = '16px'; sizer.style.marginLeft = '12px';
	view.contentDOM.style.width = '16px'; view.contentDOM.style.maxWidth = '16px';
	await settle(8);
	const naturalLeft = contentOriginLeft(view.contentDOM)! - view.dom.getBoundingClientRect().left;
	const router = overlay.router, rows: any[] = [];
	const law = () => {
		const layout = overlay.viewportLayout;
		if (!layout) return { span: NaN, width: NaN, centred: NaN, columnBox: NaN, gutterX: NaN, grantX: NaN };
		const effective = layout.externalScale * overlay.pinchScaleNow;
		const grantX = surfaceExtents.get(path)?.x ?? 0;
		const width = Math.max(layout.columnBox, grantX * overlay.fontZoom) * effective;
		const span = layout.width * layout.externalScale - layout.gutterScreen;
		return { span, width, centred: Math.max(0, (span - width) / 2) / effective, effective,
			columnBox: layout.columnBox, gutterX: layout.gutterX, grantX, paneWidth: layout.paneWidth, externalScale: layout.externalScale };
	};
	const sample = (phase: string) => {
		const left = contentOriginLeft(view.contentDOM)!, host = view.dom.getBoundingClientRect().left;
		const resolvedMargin = parseFloat(getComputedStyle(sizer).marginLeft);
		const row = { phase, offset: left - host, left, resolvedMargin, scale: overlay.pinchScaleNow,
			panX: overlay.viewportPan.x, scrollLeft: view.scrollDOM.scrollLeft,
			debt: (overlay as any).columnMarginDebt, restingMargin: (overlay as any).restingColumnMargin,
			pinchPreview: (overlay as any).pinchPreview, hold: !!(overlay as any).panAnchorHold, ...law() };
		rows.push(row); return row;
	};
	const centroid = (position: number) => ({ x: pane.getBoundingClientRect().left + position, y: 400 });
	const touch = (spread: number, position: number) => { const p = centroid(position); router.touchPos.set(931, { x: p.x - spread / 2, y: p.y }); router.touchPos.set(932, { x: p.x + spread / 2, y: p.y }); };
	const event = (type: string) => new PointerEvent(type, { pointerId: 932, pointerType: 'touch' });
	try {
		if (!overlay.commitCameraScale(.1, { left: 0, top: 0 })) throw new Error('tiny-note zoom refused');
		await settle(8);
		const fitting = sample('fitting');
		overlay.commitCameraScale(.1, { left: 0, top: 0 }); await settle(8);
		const afterBareCommit = sample('after-bare-commit');
		touch(400, 400); router.beginPinch(event('pointerdown'));
		touch(200, 400); router.updatePinch(event('pointermove')); await frame();
		sample('preview');
		const before = sample('before-lift');
		router.endPinch(event('pointerup'), centroid(400));
		const lift = sample('lift');
		router.touchPos.clear(); await settle(8);
		const settled = sample('settled');
		overlay.commitCameraScale(.1, { left: 0, top: 0 }); await settle(8);
		const afterCommit = sample('after-commit-with-scroll');
		return { readable, infiniteCanvas, external, naturalLeft, rows,
			bareCommitMove: afterBareCommit.offset - fitting.offset,
			liftMove: lift.offset - before.offset, settleMove: settled.offset - before.offset,
			commitMove: afterCommit.offset - before.offset,
			marginChanged: Math.abs(lift.resolvedMargin - before.resolvedMargin) };
	} finally { view.destroy(); pane.remove(); }
}

async function runPinchReticle(target: number, moving: boolean, external = 1) {
	const { pane, view, overlay, path } = await mount(`reticle-${target}-${moving}`, true, true);
	pane.style.transform = `scale(${external})`; pane.style.transformOrigin = "0 0"; overlay.handleResize(); await settle(8);
	const pr = pane.getBoundingClientRect(), router = overlay.router;
	let x = pr.left + 700, y = 400;
	const hover = () => view.scrollDOM.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'pen', pointerId: 851, clientX: x, clientY: y, buttons: 0, pressure: 0 }));
	const rows: any[] = [];
	const sample = (phase: string) => {
		const cursor = overlay.penCursorEl as HTMLElement, r = cursor.getBoundingClientRect();
		rows.push({ phase, visible: reticleVisible(getComputedStyle(cursor)), errorX: (r.left + r.right) / 2 - x, errorY: (r.top + r.bottom) / 2 - y, width: r.width });
	};
	const touch = (ratio: number) => { router.touchPos.set(852, { x: pr.left + 400 - 150 * ratio, y: 300 }); router.touchPos.set(853, { x: pr.left + 400 + 150 * ratio, y: 300 }); };
	const event = (type: string) => new PointerEvent(type, { pointerId: 853, pointerType: 'touch' });
	try {
		hover(); sample('hover');
		touch(1); router.beginPinch(event('pointerdown'));
		for (let i = 1; i <= 8; i++) {
			touch(1 + (target - 1) * i / 8); router.updatePinch(event('pointermove')); await frame(); sample(`preview-${i}`);
			if (moving) { x += 3; y += 2; hover(); sample(`hover-${i}`); }
		}
		router.endPinch(event('pointerup'), { x: pr.left + 400, y: 300 }); router.touchPos.clear(); sample('lift');
		await settle(8); sample('settled'); x += 20; y += 10; hover(); sample('moved');
		view.scrollDOM.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'pen', pointerId: 851 })); sample('leave');
		const result = { target, moving, external, rows, strokes: inlineInk.strokes(path).length, cursorRemoved: false };
		const cursor = overlay.penCursorEl as HTMLElement; view.destroy(); result.cursorRemoved = !cursor.isConnected; pane.remove(); return result;
	} catch (error) { view.destroy(); pane.remove(); throw error; }
}

async function runInfiniteTraversal(readable: boolean, infiniteCanvas: boolean, zoom: number, mode: 'native' | 'pinch', seeded = false, cadence: 'frame' | 'pending' | 'zero' = 'frame') {
	const { pane, view, overlay, path } = await mount(`traversal-${readable}-${infiniteCanvas}-${zoom}-${mode}`, readable, infiniteCanvas);
	const scroller = view.scrollDOM, pr = pane.getBoundingClientRect(), router = overlay.router;
	if (seeded) { drawAt(view, contentOriginLeft(view.contentDOM)! + 80, 200, 861); await settle(8); }
	const inkBefore = JSON.stringify(inlineInk.strokes(path));
	let resizeCalls = 0;
	const resize = overlay.handleResize;
	overlay.handleResize = function (...args: any[]) { resizeCalls++; return resize.apply(this, args); };
	const rows: any[] = [], FINGER_Y = 600;
	const sample = (phase: string) => {
		const r = view.contentDOM.getBoundingClientRect();
		const sc = scroller.getBoundingClientRect();
		const el = view.contentDOM.lastElementChild, end = el?.classList.contains('cm-line') && view.state.doc.lineAt(view.posAtDOM(el)).number === view.state.doc.lines ? el.getBoundingClientRect() : null;
		const row: { jumpX?: number; jumpY?: number; jumpEnd?: number | null; travel?: number } & Record<string, any> = { phase, x: contentOriginLeft(view.contentDOM)!, y: r.top, left: scroller.scrollLeft, top: scroller.scrollTop,
			endTop: end?.top ?? null, endBottom: end?.bottom ?? null,
			restMissX: (r.left + r.right) / 2 - (sc.left + sc.right - (sc.width - scroller.clientWidth * sc.width / scroller.offsetWidth)) / 2,
			width: scroller.scrollWidth, height: scroller.scrollHeight, clientWidth: scroller.clientWidth, clientHeight: scroller.clientHeight,
			grant: { ...surfaceExtents.get(path) }, pan: { ...overlay.viewportPan }, resizeCalls, overflowX: getComputedStyle(scroller).overflowX };
		rows.push(row); return row;
	};
	const touch = (spread: number, dx: number, dy: number) => {
		router.touchPos.set(841, { x: pr.left + 800 + dx - spread / 2, y: FINGER_Y + dy });
		router.touchPos.set(842, { x: pr.left + 800 + dx + spread / 2, y: FINGER_Y + dy });
	};
	const event = (type: string) => new PointerEvent(type, { pointerId: 842, pointerType: 'touch' });
	try {
		sample('startup');
		overlay.commitCameraScale(zoom, { left: 0, top: 0 }); await settle(10);
		await new Promise(resolve => setTimeout(resolve, 200));
		const initial = sample('zoomed');
		for (const axis of ['x', 'y'] as const) for (let i = 0; i < 4; i++) {
			const before = sample(`${axis}-${i}-before`);
			if (mode === 'native') {
				if (axis === 'x') scroller.scrollLeft = scroller.scrollWidth;
				else scroller.scrollTop = scroller.scrollHeight;
				if (seeded) {
					scroller.dispatchEvent(new Event('scroll'));
					pane.style.height = `${PANE_H + (i % 2 ? 0 : 10)}px`;
				}
				await settle(8);
			} else {
				touch(400, 0, 0); router.beginPinch(event('pointerdown'));
				touch(416, 0, 0); router.updatePinch(event('pointermove'));
				touch(400, 0, 0); router.updatePinch(event('pointermove')); if (cadence !== 'zero') await frame();
				sample(`${axis}-${i}-activated`);
				for (const distance of [200, 400, 600, 800]) {
					touch(400, axis === 'x' ? -distance : 0, axis === 'y' ? -distance : 0);
					router.updatePinch(event('pointermove')); if (cadence === 'frame' || cadence === 'pending' && distance < 800) await frame();
					sample(`${axis}-${i}-${distance}`);
				}
				const last = sample(`${axis}-${i}-before-lift`);
				router.endPinch(event('pointerup'), { x: pr.left + 800 - (axis === 'x' ? 800 : 0), y: FINGER_Y - (axis === 'y' ? 800 : 0) });
				router.touchPos.clear();
				const after = sample(`${axis}-${i}-after`);
				await settle(10);
				after.jumpX = after.x - last.x; after.jumpY = after.y - last.y;
				after.jumpEnd = after.endTop === null || last.endTop === null ? null : after.endTop - last.endTop;
				after.endBefore = before.endBottom; after.underEnd = before.endBottom !== null && FINGER_Y >= before.endBottom;
				const pendingJump = infiniteCanvas ? 0 : -200;
				after.expectedJumpX = axis === 'x' ? cadence === 'zero' ? -800 : cadence === 'pending' ? pendingJump : 0 : 0;
				after.expectedJumpY = axis === 'y' ? cadence === 'zero' ? -800 : cadence === 'pending' ? pendingJump : 0 : 0;
				await new Promise(resolve => setTimeout(resolve, 150));
				for (let f = 0; f < 90 && overlay.overscrollBounceReadout && overlay.overscrollBounceReadout().active; f++) await frame();
			}
			const after = sample(`${axis}-${i}-done`); after.travel = (before[axis] - after[axis]);
		}
		return { readable, infiniteCanvas, zoom, mode, seeded, cadence, initial, rows, strokes: inlineInk.strokes(path).length, inkUnchanged: JSON.stringify(inlineInk.strokes(path)) === inkBefore };
	} finally { view.destroy(); pane.remove(); }
}

async function runZoomedWriteRoom(readable: boolean, infiniteCanvas: boolean, zoom: number, lines: number) {
	setRegularNoteZoomEnabled(true);
	const { pane, view, overlay, path } = await mount(`write-room-${readable}-${infiniteCanvas}-${zoom}-${lines}`, readable, infiniteCanvas, undefined, false, lines);
	const scroller = view.scrollDOM;
	const sample = (phase: string) => ({
		phase, top: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
		range: scroller.scrollHeight - scroller.clientHeight, grant: { ...surfaceExtents.get(path) },
		page: ((overlay as any).regularPage?.height ?? null) as number | null,
		last: view.coordsAtPos(view.state.doc.length)?.bottom ?? null, line: view.contentDOM.querySelector(".cm-line")!.getBoundingClientRect().height / (overlay as any).cssScale, pane: [scroller.getBoundingClientRect().top, scroller.getBoundingClientRect().bottom],
	});
	try {
		const startup = sample('startup');
		overlay.commitCameraScale(zoom, { left: 0, top: 0 });
		await settle(10);
		await new Promise(resolve => setTimeout(resolve, 200));
		const zoomed = sample('zoomed');
		scroller.scrollTop = scroller.scrollHeight;
		scroller.dispatchEvent(new Event('scroll'));
		await settle(8);
		const scrolled = sample('scrolled');
		let back: ReturnType<typeof sample> | null = null, end: ReturnType<typeof sample> | null = null;
		if (zoom !== 1) {
			overlay.commitCameraScale(1, { left: 0, top: 0 });
			await settle(10); await new Promise(resolve => setTimeout(resolve, 200));
			back = sample('back');
			scroller.scrollTop = scroller.scrollHeight;
			scroller.dispatchEvent(new Event('scroll'));
			await settle(8);
			end = sample('end');
			overlay.commitCameraScale(zoom, { left: 0, top: 0 });
			await settle(8);
		}
		return { kind: 'zoomed-write-room', readable, infiniteCanvas, zoom, lines, startup, zoomed, scrolled, back, end,
			scale: overlay.pinchScaleNow, strokes: inlineInk.strokes(path).length,
			hostZoom: (overlay as any).hostZoomSupported() as boolean, engineZoom: CSS.supports("zoom", "0.5") };
	} finally { view.destroy(); pane.remove(); }
}

async function runExpandedDrawCoverage(mode: 'zoom' | 'traverse' | 'resize' | 'scroll-zoom' | 'scroll-fast' | 'scroll-zero' | 'retained-pan' | 'retained-pan-immediate' | 'retained-pan-bottom' | 'far-mark' | 'far-mark-fling' | 'far-mark-immediate' | 'far-mark-immediate-font', readable = true, capture = false, hostShell = false) {
 const {pane,view,overlay,path}=await mount(`expanded-draw-${mode}-${readable}`,readable,true,undefined,hostShell);
 if(mode.startsWith('retained-pan')){
  const shell=(pane.closest('.workspace-leaf')??pane) as HTMLElement;
  shell.style.width='905px';shell.style.height='746.890625px';shell.style.marginLeft='244px';shell.style.top='78.109375px';
  view.dom.style.width='905px';view.dom.style.height='746.7109375px';await settle(8);
 }
 const scroller=view.scrollDOM, rows:any[]=[];
 const geometry=()=>({pane:pane.getBoundingClientRect().toJSON(),scroller:scroller.getBoundingClientRect().toJSON(),band:overlay.container.getBoundingClientRect().toJSON(),ink:overlay.inkLayer.getBoundingClientRect().toJSON(),canvas:overlay.committedCanvas.getBoundingClientRect().toJSON(),backing:{width:overlay.committedCanvas.width,height:overlay.committedCanvas.height},scale:overlay.cssScale,pan:{...overlay.viewportPan},scroll:{left:scroller.scrollLeft,top:scroller.scrollTop},grant:{...surfaceExtents.get(path)}});
 const pixelsAt=(x:number,y:number)=>[overlay.wetCanvas,overlay.tailCanvas,overlay.committedCanvas].map((canvas:HTMLCanvasElement)=>{
  const r=canvas.getBoundingClientRect(),inside=x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom;
  if(!inside||!(canvas.width>0&&canvas.height>0))return {inside,pixels:0};
  const bx=canvas.width/r.width,by=canvas.height/r.height,left=Math.max(0,Math.floor((x-r.left-9)*bx)),top=Math.max(0,Math.floor((y-r.top-9)*by)),w=Math.min(canvas.width-left,Math.ceil(18*bx)),h=Math.min(canvas.height-top,Math.ceil(18*by));
  const data=canvas.getContext('2d')!.getImageData(left,top,w,h).data;let pixels=0;
  for(let i=0;i<data.length;i+=4)if(data[i+3]!>20&&data[i+2]!>180&&data[i]!<60&&data[i+1]!<60)pixels++;
  return {inside,pixels};
 });
 try{
  drawAt(view,contentOriginLeft(view.contentDOM)!+80,200,881);await settle(8);
  if(mode.startsWith('scroll-')||mode.startsWith('retained-pan')){
   if(mode==='scroll-zero'){overlay.commitCameraScale(.4,{left:0,top:0});await settle(8);}
   await new Promise(r=>setTimeout(r,160));scroller.scrollLeft=scroller.scrollWidth;
   if(mode==='scroll-zoom'){scroller.dispatchEvent(new Event('scroll'));await settle(8);}
   const pr=pane.getBoundingClientRect(),router=overlay.router;
   const touch=(spread:number)=>{router.touchPos.set(871,{x:pr.left+800-spread/2,y:400});router.touchPos.set(872,{x:pr.left+800+spread/2,y:400});};
   const e=(type:string)=>new PointerEvent(type,{pointerId:872,pointerType:'touch'});
   touch(400);router.beginPinch(e('pointerdown'));
   if(mode!=='scroll-zero'){touch(240);router.updatePinch(e('pointermove'));await frame();}
   touch(mode==='scroll-zero'?100:40);router.updatePinch(e('pointermove'));
   router.endPinch(e('pointerup'),{x:pr.left+800,y:400});router.touchPos.clear();
   if(mode==='scroll-zoom')await settle(10);
  }else{overlay.commitCameraScale(.1,{left:0,top:0});await settle(10);}
  if(mode.startsWith('far-mark')){
   const shell=(pane.closest('.workspace-leaf')??pane) as HTMLElement;
   shell.style.width='973px';shell.style.height='704px';view.dom.style.width='973px';view.dom.style.height='704px';await settle(8);
   if(mode==='far-mark-immediate-font'){view.contentDOM.style.fontSize='20px';view.requestMeasure();await settle(8);}
   surfaceExtents.grow(path,{x:60000,y:60000});(overlay as any).updateExtent(true);await settle(10);
   scroller.scrollLeft=30000;scroller.scrollTop=30000;scroller.dispatchEvent(new Event('scroll',{bubbles:true}));await settle(10);
  }
  if(mode==='resize'){((pane.closest('.workspace-leaf')??pane) as HTMLElement).style.width='1900px';await settle(10);}
  if(mode==='traverse')for(let i=0;i<3;i++){await new Promise(r=>setTimeout(r,160));scroller.scrollLeft=scroller.scrollWidth;scroller.dispatchEvent(new Event('scroll'));await settle(8);}
  let stoodStillAfterMs:number|null=null;
  if(mode.startsWith('retained-pan')){
   await settle(10);overlay.retirePanSettle();scroller.scrollLeft=0;scroller.scrollTop=0;
   overlay.viewportPan={x:-349.9767,y:mode==='retained-pan-bottom'?-350:-25.75};overlay.writeViewportPan();
   if(mode!=='retained-pan-immediate'){
    overlay.handleResize();overlay.repaint();await settle(8);
    const boxes=()=>JSON.stringify([view.contentDOM,...Array.from(view.contentDOM.children)].map(el=>{const r=el.getBoundingClientRect();return [r.left,r.top,r.width,r.height];}));
    const from=performance.now();let last=boxes(),since=from;
    while(stoodStillAfterMs===null&&performance.now()-from<3000){
     await frame();const now=performance.now(),seen=boxes();
     if(seen!==last){last=seen;since=now;}else if(now-since>=300)stoodStillAfterMs=now-from;
    }
    if(stoodStillAfterMs===null)throw new Error('premise: the page did not stand still for 300 ms on end within 3 s before the pen');
   }
  }
  pickStripColor('Probe','#0000ff');
  setShapeSnap(false);
  const initial=geometry(),pr=pane.getBoundingClientRect();
  const contacts=[{from:.35,to:.95},{from:.75,to:.8},{from:.9,to:.95}];
  for(let i=0;i<contacts.length;i++){
   const c=contacts[i]!,y=pr.top+(mode.startsWith('retained-pan')?pr.height*(.35+i*.275):250+i*90),x0=pr.left+pr.width*c.from,x1=pr.left+pr.width*c.to,id=882+i,t=performance.now(),hits:any[]=[],expected:{x:number;y:number}[]=[];
   const pen=(type:string,x:number,step:number)=>{const target=document.elementFromPoint(x,y);hits.push({type,x,now:performance.now(),target:target?.className,inScroller:!!target&&scroller.contains(target)});if(type!=='pointerup'){const scale=view.dom.getBoundingClientRect().width/parseFloat(getComputedStyle(view.dom).width),top=view.contentDOM.getBoundingClientRect().top+parseFloat(getComputedStyle(view.contentDOM).paddingTop)*scale;expected.push({x:(x-contentOriginLeft(view.contentDOM)!)/scale/(overlay.fontZoom||1),y:(y-top)/scale/(overlay.fontZoom||1)});}const e=new PointerEvent(type,{bubbles:true,cancelable:true,pointerType:'pen',pointerId:id,isPrimary:true,clientX:x,clientY:y,pressure:.8,buttons:type==='pointerup'?0:1});Object.defineProperty(e,'timeStamp',{value:t+step*16});target?.dispatchEvent(e);};
   if(mode.startsWith('far-mark')){scroller.scrollLeft+=240/overlay.cssScale;scroller.scrollTop+=240/overlay.cssScale;scroller.dispatchEvent(new Event('scroll',{bubbles:true}));if(!mode.startsWith('far-mark-immediate'))await frame();}
   const carries:number[]=[],perMove:{move:number;right:boolean;bottom:boolean}[]=[];
   const carryOriginal=overlay.carryBandUnderLock;
   if(typeof carryOriginal==='function')overlay.carryBandUnderLock=function(this:any,...args:any[]){const t0=performance.now();const r=carryOriginal.apply(this,args);carries.push(performance.now()-t0);return r;};
   const before=inlineInk.strokes(path).length;
   pen('pointerdown',x0,0);
   for(let j=1;j<=12;j++){
    pen('pointermove',x0+(x1-x0)*j/12,j);
    if(mode.startsWith('far-mark')){const cr=overlay.committedCanvas.getBoundingClientRect();perMove.push({move:j,right:cr.right>=pr.right-1,bottom:cr.bottom>=pr.bottom-1});}
    if(mode==='far-mark-fling'){scroller.scrollLeft+=20/overlay.cssScale;scroller.scrollTop+=20/overlay.cssScale;scroller.dispatchEvent(new Event('scroll',{bubbles:true}));}
    await frame();
   }
   const wet=pixelsAt(x1,y),during=geometry();
   const pageRect=()=>{const r=view.contentDOM.getBoundingClientRect();return {x:r.left,y:r.top};};
   const pageAtLift=pageRect();
   pen('pointerup',x1,13);
   const committedAtLift=pixelsAt(x1,y);
   await settle(8);
   const pageAtSettle=pageRect();
   const pageTravel={x:pageAtSettle.x-pageAtLift.x,y:pageAtSettle.y-pageAtLift.y};
   const committedAfterTravel=pixelsAt(x1+pageTravel.x,y+pageTravel.y);
   if(typeof carryOriginal==='function')overlay.carryBandUnderLock=carryOriginal;
   const heldNow=documentAnchorLadder(view as never);
   const cnt=view.contentDOM.getBoundingClientRect(),cc=view.contentDOM.parentElement?.getBoundingClientRect(),
    szr=view.contentDOM.parentElement?.parentElement?.getBoundingClientRect();
   const strokeProbe={
    anchor:{present:!!heldNow,rungs:heldNow?.rungs.length??0,reach:(heldNow?.rungs.length??0)>0?((heldNow!.rungs.length-1)*heldNow!.spacing):0},
    cam:{...overlay.camera.snapshot},
    cssScale:overlay.cssScale,fontZoom:overlay.fontZoom,scale:overlay.scale,
    rasterPan:overlay.rasterPan?{...overlay.rasterPan}:null,viewportPan:{...overlay.viewportPan},
    band:overlay.band?{...overlay.band}:null,
    spacer:{left:overlay.spacerLeft,top:overlay.spacerTop},
    lastSync:{rectTop:overlay.lastSyncRectTop,rectLeft:overlay.lastSyncRectLeft,docTop:overlay.lastSyncDocumentTop,contentLeft:overlay.lastSyncContentLeft,scrollTop:overlay.lastSyncScrollTop,scrollLeft:overlay.lastSyncScrollLeft},
    geom:{scrollHeight:scroller.scrollHeight,scrollWidth:scroller.scrollWidth,
     contentTop:cnt.top,contentLeft:cnt.left,contentHeight:cnt.height,
     containerTop:cc?.top??null,containerHeight:cc?.height??null,
     sizerTop:szr?.top??null,sizerHeight:szr?.height??null,
     bandRectTop:overlay.container.getBoundingClientRect().top,bandRectLeft:overlay.container.getBoundingClientRect().left,
     columnLeft:contentOriginLeft(view.contentDOM)},
    frameLocked:overlay.frame?.locked??null,panAnchorHeld:!!overlay.panAnchorHold,pinchPreview:!!overlay.pinchPreview,
   };
   const added=inlineInk.strokes(path).slice(before),saved=sidecars.get(ids.get(path)!);
   const mapped=added[0]?.points??[],mappingError=mapped.length===expected.length?Math.max(...mapped.map((p,j)=>Math.hypot(p.x-expected[j]!.x,p.y-expected[j]!.y)*overlay.cssScale)):null;
   const lastMove=[...hits].reverse().find((h:any)=>h.type==='pointermove'),up=hits.find((h:any)=>h.type==='pointerup');
   const dwellGapMs=lastMove&&up?(up as any).now-(lastMove as any).now:null;
   rows.push({committedAtLift,committedAfterTravel,pageTravel,from:c.from,to:c.to,x0,x1,y,hits,dwellGapMs,strokeProbe,carries,perMove,fontZoom:overlay.fontZoom,firstPoints:(added[0]?.points??[]).slice(0,3),lastPoints:(added[0]?.points??[]).slice(-3),strokesAdded:added.length,expectedLen:expected.length,mappedLen:mapped.length,downInScroller:hits[0]?.inScroller,movesInScroller:hits.filter((h:any)=>h.type==='pointermove'&&h.inScroller).length,targets:Array.from(new Set(hits.map((h:any)=>h.target))),wet,committed:pixelsAt(x1,y),mappingError,during,after:geometry(),added:added.map(s=>({id:s.id,points:s.points,bbox:s.bbox})),savedPoints:saved?parsePage(saved,ids.get(path)!).data.strokes.slice(before).map(s=>s.points):[]});
  }
  const held=documentAnchorLadder(view as never);
  const container=view.contentDOM.parentElement as HTMLElement|null;
  const sizerEl=container?.parentElement as HTMLElement|null;
  const anchorGeometry={
   wrapperPresent:!!held, rungs:held?.rungs.length??0, spacing:held?.spacing??0,
   reachLayoutPx:(held?.rungs.length??0)>0?((held!.rungs.length-1)*held!.spacing):0,
   wrapperPosition:held?getComputedStyle(held.wrapper).position:null,
   wrapperNextIsContent:held?held.wrapper.nextSibling===view.contentDOM:null,
   scrollHeight:scroller.scrollHeight, scrollWidth:scroller.scrollWidth,
   sizerHeight:sizerEl?sizerEl.getBoundingClientRect().height:null,
   containerClass:container?.className??null,
   containerDisplay:container?getComputedStyle(container).display:null,
   containerFlexDirection:container?getComputedStyle(container).flexDirection:null,
   containerAlignItems:container?getComputedStyle(container).alignItems:null,
   spacerTop:overlay.spacerTop, grant:{...surfaceExtents.get(path)},
  };
  setShapeSnap(true);
  return {mode,readable,initial,rows,anchorGeometry,stoodStillAfterMs};
 }finally{if(!capture){view.destroy();pane.closest('.workspace-leaf')?.remove();pane.remove();}}
}

async function runConstraintOrder(mode: 'coalesced' | 'pending' | 'scale' | 'mixed' | 'corner', infiniteCanvas = false) {
	const { pane, view, overlay } = await mount(`constraint-${mode}`, true, infiniteCanvas);
	const naturalLeft = contentOriginLeft(view.contentDOM)! - view.dom.getBoundingClientRect().left;
	const router = overlay.router, pr = pane.getBoundingClientRect(), start = { x: pr.left + 400, y: pr.top + 200 };
	const rows: any[] = [];
	const touch = (spread: number, x: number, y: number) => {
		router.touchPos.set(821, { x: x - spread / 2, y }); router.touchPos.set(822, { x: x + spread / 2, y });
	};
	const event = (type: string) => new PointerEvent(type, { pointerId: 822, pointerType: 'touch' });
	const move = (spread: number, dx = 0, dy = 0) => { touch(spread, start.x + dx, start.y + dy); router.updatePinch(event('pointermove')); };
	const sample = (phase: string) => {
		const r = view.contentDOM.getBoundingClientRect();
		const row = { phase, x: contentOriginLeft(view.contentDOM), y: r.top, scale: overlay.pinchScaleNow,
			constraint: overlay.pinchAnchor?.constraint ? { ...overlay.pinchAnchor.constraint } : null,
			panY: overlay.panY ? overlay.panY() : null, panX: overlay.panX ? overlay.panX() : null,
			gate: (overlay as any).dragGateReadout ? (overlay as any).dragGateReadout() : null };
		rows.push(row); return row;
	};
	const begin = async () => {
		touch(400, start.x, start.y); router.beginPinch(event('pointerdown'));
		move(416); move(400); await frame();
	};
	const end = async (dx = 0, dy = 0) => {
		router.endPinch(event('pointerup'), { x: start.x + dx, y: start.y + dy });
		const hold = overlay.panAnchorHold; router.touchPos.clear(); sample('immediate'); await settle(8); sample('settled');
		for (let f = 0; f < 90 && overlay.overscrollBounceReadout && overlay.overscrollBounceReadout().active; f++) await frame();
		sample('arrived');
		return { outcome: hold?.outcome, held: !!overlay.panAnchorHold };
	};
	try {
		overlay.commitCameraScale(.25, { left: 0, top: 0 }); await settle(8);
		for (let i = 0; i < 3; i++) { await begin(); move(400, mode === 'corner' ? 700 : 0, 450); await frame(); await end(mode === 'corner' ? 700 : 0, 450); }
		await begin();
		const startSample = sample('start');
		if (mode === 'corner') { move(400, 650, 400); await frame(); }
		const before = sample('before');
		const anchor = overlay.pinchAnchor;
		const frozen = () => JSON.stringify([anchor.focalX, anchor.focalY, anchor.hostLeft, anchor.hostTop, anchor.columnLocal, anchor.contentTopLocal, anchor.fromScale, overlay.pinchRefScale]);
		const initialAnchor = frozen();
		if (mode === 'scale' || mode === 'mixed') {
			move(200, 0, mode === 'mixed' ? 100 : 0); sample('queued-out');
			move(400, 0, mode === 'mixed' ? 25 : 0); sample('queued-back');
		} else {
			move(400, mode === 'corner' ? 700 : 0, 450); sample('queued-out');
			move(400, mode === 'corner' ? 625 : 0, 375); sample('queued-back');
		}
		const anchorUnchanged = frozen() === initialAnchor;
		if (mode !== 'pending') await frame();
		const last = sample('last');
		const release = await end(mode === 'corner' ? 625 : 0, mode === 'mixed' ? 25 : mode === 'scale' ? 0 : 375);
		return { mode, infiniteCanvas, before, last, rows, release, anchorUnchanged, start: startSample, naturalLeftBoundary: view.dom.getBoundingClientRect().left + naturalLeft * overlay.pinchScaleNow };
	} finally { view.destroy(); pane.remove(); }
}

function watchColumnLocal(rig: { overlay: any; view: EditorView }) {
	const writes: { value: number | null; styleZoom: string; base: string; classOn: boolean }[] = [];
	const layout = rig.overlay.viewportLayout;
	if (!layout) return { installed: false, writes };
	const base = layout.styles?.get?.("zoom")?.value ?? "";
	let value = layout.columnLocal;
	Object.defineProperty(layout, "columnLocal", {
		configurable: true, enumerable: true, get: () => value,
		set: (next: number | null) => { writes.push({ value: next, styleZoom: rig.view.dom.style.zoom, base, classOn: rig.view.dom.classList.contains("handwriting-note-viewport") }); value = next; },
	});
	return { installed: true, writes };
}

async function runViewportStyleObserver() {
	setRegularNoteZoomEnabled(true);
	const rig = await mount('style-observer', true, false);
	const o = rig.overlay as any;
	const counts = { schedule: 0, refresh: 0, commitsInRefresh: 0 };
	let inRefresh = false;
	const schedule = o.scheduleViewportStyleRefresh, refresh = o.refreshViewportColumn, commit = o.commitCameraScale;
	o.scheduleViewportStyleRefresh = function (...a: unknown[]) { counts.schedule++; return schedule.apply(this, a); };
	o.refreshViewportColumn = function (...a: unknown[]) { counts.refresh++; inRefresh = true; try { return refresh.apply(this, a); } finally { inRefresh = false; } };
	o.commitCameraScale = function (...a: unknown[]) { if (inRefresh) counts.commitsInRefresh++; return commit.apply(this, a); };
	const snap = () => ({ ...counts });
	try {
		await settle(10);
		o.syncCamera();
		o.commitCameraScale(.5, { left: 0, top: 0 });
		await settle(10);
		o.commitCameraScale(.25, { left: 0, top: 0 });
		await settle(10);
		const plain = { ...snap(), owned: !!o.viewportLayout, scale: o.pinchScaleNow, paneClassHasOwn: rig.pane.classList.contains('handwriting-note-viewport-pane') };
		const before = snap();
		const ran = o.refreshViewportColumn();
		await settle(4);
		const forced = { ran, refresh: counts.refresh - before.refresh, commitsInRefresh: counts.commitsInRefresh - before.commitsInRefresh };
		const beforeTheme = snap();
		document.body.style.setProperty('--file-line-width', '500px');
		await settle(14);
		const theme = { schedule: counts.schedule - beforeTheme.schedule, refresh: counts.refresh - beforeTheme.refresh, commitsInRefresh: counts.commitsInRefresh - beforeTheme.commitsInRefresh };
		return { plain, forced, theme };
	} finally { document.body.style.removeProperty('--file-line-width'); rig.view.destroy(); rig.pane.remove(); }
}

async function runColumnLocalGuardPlant() {
	setRegularNoteZoomEnabled(true);
	const rig = await mount('column-guard-plant', true, false);
	try {
		await settle(10);
		rig.overlay.syncCamera();
		rig.overlay.commitCameraScale(.5, { left: 0, top: 0 });
		const guard = watchColumnLocal(rig);
		const zoomAtPlant = rig.view.dom.style.zoom;
		rig.overlay.viewportLayout.columnLocal = 123.5;
		return { installed: guard.installed, zoomAtPlant, writes: guard.writes.slice(0, 1) };
	} finally { rig.view.destroy(); rig.pane.remove(); }
}

async function runColumnChanges(readable: boolean, infiniteCanvas: boolean, external: number, selfAligned = false) {
	setRegularNoteZoomEnabled(true);
	const reference = await mount('column-reference', readable, infiniteCanvas);
	const rig = await mount('column-owned', readable, infiniteCanvas);
	for (const r of [reference, rig]) {
		r.pane.style.position = 'absolute'; r.pane.style.top = '0';
		r.pane.style.transform = `scale(${external})`; r.pane.style.transformOrigin = '0 0';
		if (selfAligned) {
			Object.assign(r.view.contentDOM.parentElement!.style, { display: 'flex', flexDirection: 'column', alignItems: 'stretch', paddingLeft: '17.25px' });
			Object.assign(r.view.contentDOM.style, { alignSelf: 'center', width: '300px' });
		}
	}
	await settle(10);
	rig.overlay.syncCamera();
	rig.overlay.commitCameraScale(.5, { left: 0, top: 0 });
	const guard = watchColumnLocal(rig);
	await settle(10);
	const origin = (r: typeof rig, scale: number) => ((contentOriginLeft(r.view.contentDOM) ?? NaN) - r.view.dom.getBoundingClientRect().left - (r.overlay?.panX?.() ?? 0)) / scale + r.view.scrollDOM.scrollLeft;
	const samples: unknown[] = [];
	const record = (phase: string) => {
		rig.overlay.syncCamera();
		const col = contentOriginLeft(rig.view.contentDOM)!;
		const expectedCamera = (rig.overlay.container.getBoundingClientRect().left - col + rig.overlay.panX()) / rig.overlay.scale;
		samples.push({ phase, expected: origin(reference, external), actual: origin(rig, external * .5), frozen: rig.overlay.viewportLayout.columnLocal,
			centre: rig.overlay.zoomCentre ?? 0,
			layoutColumn: rig.overlay.ownedColumnLayoutLeft(rig.view.contentDOM.querySelector('.cm-line')), cameraError: rig.overlay.camera.x - expectedCamera });
	};
	try {
		record('initial');
		for (const r of [reference, rig]) r.pane.style.width = `${PANE_W + 200}px`;
		reference.view.dom.style.width = `${PANE_W + 200}px`;
		await settle(14); record('wider');
		document.body.style.setProperty('--file-line-width', '500px');
		await settle(14); record('theme-cap');
		return { readable, infiniteCanvas, external, samples, guardInstalled: guard.installed, columnLocalWrites: guard.writes };
	} finally { reference.view.destroy(); rig.view.destroy(); reference.pane.remove(); rig.pane.remove(); }
}

async function runColumnAutoControl(external: number) {
	const reference = await mount('auto-reference', true, false);
	const rig = await mount('auto-owned', true, false);
	for (const r of [reference, rig]) {
		r.pane.style.position = 'absolute'; r.pane.style.top = '0';
		r.pane.style.transform = `scale(${external})`; r.pane.style.transformOrigin = '0 0';
	}
	await settle(10);
	try {
		rig.overlay.syncCamera();
		rig.overlay.commitCameraScale(.5, { left: 0, top: 0 });
		await settle(10);
		rig.overlay.commitCameraScale(1, { left: 0, top: 0 });
		await settle(10);
		const sizerOf = (r: typeof rig) => r.view.dom.querySelector('.cm-sizer') as HTMLElement;
		const autoText = rig.view.dom.style.getPropertyValue('--handwriting-column-auto-left');
		const at100 = {
			owned: !!rig.overlay.ownsNoteViewport(), scale: rig.overlay.pinchScaleNow, autoText,
			autoLeft: autoText ? Number.parseFloat(autoText) : null,
			engineLeft: Number.parseFloat(getComputedStyle(sizerOf(reference)).marginLeft),
			ownedLeft: Number.parseFloat(getComputedStyle(sizerOf(rig)).marginLeft),
			columnX: contentOriginLeft(rig.view.contentDOM),
		};
		return { external, at100, hostZoom: rig.overlay.hostZoomSupported() as boolean, engineZoom: CSS.supports("zoom", "0.5") };
	} finally { reference.view.destroy(); rig.view.destroy(); reference.pane.remove(); rig.pane.remove(); }
}

async function runScrollDraw(zoom: number, scroll: boolean, infiniteCanvas: boolean, cadence: "immediate" | "frame" | "settled", cycles = 24, ending?: "abandon" | "switch" | "destroy") {
	const rig = await mount(`scroll-draw-${zoom}-${scroll}-${infiniteCanvas}-${cadence}`, true, infiniteCanvas);
	const { view, pane, overlay, path } = rig;
	const scroller = view.scrollDOM, pr = pane.getBoundingClientRect();
	drawAt(view, (contentOriginLeft(view.contentDOM) ?? pr.left) + 80, pr.top + 180, 991);
	await settle(8);
	const seed = inlineInk.strokes(path)[0]!;
	inlineInk.commit(path, { ...seed, id: 'far-right-seed',
		points: seed.points.map(p => ({ ...p, x: p.x + 90000 })),
		bbox: { ...seed.bbox, x: seed.bbox.x + 90000 } });
	const seedCount = inlineInk.strokes(path).length;
	const original = JSON.stringify(inlineInk.strokes(path));
	pickStripColor('Blue', '#0000ff');
	if (!overlay.commitCameraScale(zoom, { left: 0, top: 0 })) throw new Error('zoom refused');
	await new Promise(r => setTimeout(r, 150)); await settle(8);
	const blank = () => ({ resize: 0, repaint: 0, extent: 0, band: 0, reallocations: 0, wetReallocations: 0, allocatedPixels: 0, clearCalls: 0, clearArea: 0, fills: 0, pathCommands: 0, rectReads: 0, rafRequests: 0, maxPendingRaf: 0, eventMs: 0, methods: {} as Record<string, number> });
	let counts = blank(), active = true;
	const pendingRaf = new Set<number>();
	let destroyed = false;
	const rows: any[] = [], originals = new Map<string, (...args: any[]) => any>();
	for (const [name, key] of [['handleResize','resize'],['repaint','repaint'],['updateExtent','extent'],['syncBand','band']] as const) {
		const fn = overlay[name]; originals.set(name, fn);
		overlay[name] = function (...args: any[]) { const t = performance.now(); if (active) counts[key]++; try { return fn.apply(this, args); } finally { if(active)counts.methods[name] = (counts.methods[name] ?? 0) + performance.now() - t; } };
	}
	const rect = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function () { if(active)counts.rectReads++; return rect.call(this); };
	const raf = window.requestAnimationFrame.bind(window), cancelRaf = window.cancelAnimationFrame.bind(window);
	window.requestAnimationFrame = callback => {
		const id = raf(t => { pendingRaf.delete(id); callback(t); });
		if (active) { counts.rafRequests++; pendingRaf.add(id); counts.maxPendingRaf = Math.max(counts.maxPendingRaf, pendingRaf.size); }
		return id;
	};
	window.cancelAnimationFrame = id => { pendingRaf.delete(id); cancelRaf(id); };
	const proto = HTMLCanvasElement.prototype;
	const dimensions = ['width','height'].map(key => [key, Object.getOwnPropertyDescriptor(proto,key)!] as const);
	for (const [key,d] of dimensions) Object.defineProperty(proto,key,{...d,set(value:number){ if(active && view.dom.contains(this)){counts.reallocations++;if(this===overlay.wetCanvas)counts.wetReallocations++;counts.allocatedPixels+=key==='width'?value*this.height:value*this.width;}d.set!.call(this,value);}});
	const ctxProto=CanvasRenderingContext2D.prototype;
	const clear=ctxProto.clearRect, fill=ctxProto.fill, line=ctxProto.lineTo, curve=ctxProto.bezierCurveTo;
	ctxProto.clearRect=function(...args:Parameters<typeof clear>){if(active && view.dom.contains(this.canvas)){counts.clearCalls++;counts.clearArea+=Math.abs(args[2]*args[3]);}return clear.apply(this,args);};
	ctxProto.fill=function(...args:any[]){if(active && view.dom.contains(this.canvas))counts.fills++;return (fill as any).apply(this,args);};
	ctxProto.lineTo=function(...args:Parameters<typeof line>){if(active && view.dom.contains(this.canvas))counts.pathCommands++;return line.apply(this,args);};
	ctxProto.bezierCurveTo=function(...args:Parameters<typeof curve>){if(active && view.dom.contains(this.canvas))counts.pathCommands++;return curve.apply(this,args);};
	const pen=(type:string,x:number,y:number,pressure:number,t:number)=>{
		const target=document.elementFromPoint(x,y);
		if(!target || !scroller.contains(target))throw new Error('pen outside scroller');
		const event=new PointerEvent(type,{bubbles:true,cancelable:true,pointerType:'pen',pointerId:992,isPrimary:true,clientX:x,clientY:y,pressure,buttons:type==='pointerup'?0:1});
		Object.defineProperty(event,'timeStamp',{value:t});
		const start=performance.now();target.dispatchEvent(event);counts.eventMs+=performance.now()-start;
	};
	const blueAt=(x:number,y:number,red:number)=>{
		const canvas=overlay.committedCanvas as HTMLCanvasElement, r=rect.call(canvas), bx=canvas.width/r.width,by=canvas.height/r.height;
		const inside = x-10>=r.left && x+90<=r.right && y-20>=r.top && y+45<=r.bottom;
		const thirds = [0,0,0];
		if (!inside) return { pixels: 0, thirds, inside };
		const left=Math.floor((x-r.left-10)*bx),top=Math.floor((y-r.top-20)*by);
		const width=Math.min(canvas.width-left,Math.ceil(100*bx)),height=Math.min(canvas.height-top,Math.ceil(65*by));
		const data=canvas.getContext('2d')!.getImageData(left,top,width,height).data;
		for(let i=0;i<data.length;i+=4) {
			if(data[i+3]!<40 || Math.abs(data[i]!-red)>3 || data[i+1]!>3 || data[i+2]!<252) continue;
			const screenX = r.left + (left + (i/4)%width)/bx;
			thirds[screenX<x+24?0:screenX<x+48?1:2]!++;
		}
		return {pixels:thirds.reduce((a,b)=>a+b,0),thirds,inside};
	};
	try {
		for(let i=0;i<cycles;i++) {
			const red = i*8;
			pickStripColor('Probe', `#${red.toString(16).padStart(2,'0')}00ff`);
			counts=blank();saveCost={calls:0,ms:0,bytes:0};
			const wetReleasedAtStart=overlay.wetDeferred===true;
			const before=scroller.scrollLeft;
			if(scroll)scroller.scrollLeft+=240/zoom;
			if(cadence==='frame')await frame();
			if(cadence==='settled')await settle(8);
			const wetReleasedBeforeDraw=overlay.wetDeferred===true;
			const x=pr.left+pr.width*.65,y=pr.top+100+i*25,t=performance.now();
			pen('pointerdown',x,y,.2,t);
			for(let j=1;j<=4;j++){await frame();pen('pointermove',x+j*16,y+Math.sin(j)*12,.2+j*.15,t+j*16);}
			pen('pointerup',x+72,y,.8,t+80);
			const inputWork=structuredClone(counts);
			const immediateBlue=blueAt(x,y,red);
			await frame();
			const canvas=overlay.committedCanvas as HTMLCanvasElement;
			rows.push({cycle:i,wetReleasedAtStart,wetReleasedBeforeDraw,scrollBefore:before,scrollAfter:scroller.scrollLeft,grant:surfaceExtents.get(path),viewport:{width:scroller.clientWidth,height:scroller.clientHeight},backing:{width:canvas.width,height:canvas.height},inputWork,work:structuredClone(counts),save:{...saveCost},bandRect:rect.call(canvas).toJSON(),immediateBlue,frameBlue:blueAt(x,y,red),strokes:inlineInk.strokes(path).length,queued:overlay.repaintQueued});
		}
		await settle(8);
		let lifecycle: any = null;
		if (ending) {
			const beforeInk = JSON.stringify(inlineInk.strokes(path)), beforeSaved = sidecars.get(ids.get(path)!);
			scroller.scrollLeft += 40/zoom;
			const x=pr.left+pr.width*.65,y=pr.top+300,t=performance.now();
			pen('pointerdown',x,y,.2,t);
			await settle(2);
			const beforeDeferred=!!overlay.bandSyncDeferred;
			if (ending==='abandon') {
				overlay.router.abandonActiveStroke();
				overlay.cancelFingerInkForPinch();
			} else if (ending==='switch') {
				(view.state.field(editorInfoField) as any).file = { path: `${path}-next.md` };
				view.dispatch({});
			} else { view.destroy(); destroyed=true; }
			const afterResetDeferred=!!overlay.bandSyncDeferred;
			await settle(8);
			const r=overlay.container ? rect.call(overlay.container) : null;
			lifecycle={ending,beforeDeferred,afterResetDeferred,afterDeferred:!!overlay.bandSyncDeferred,locked:overlay.frame.locked,queued:overlay.repaintQueued,
				covered:r!==null && r.left<=pr.left && r.right>=pr.right,
				mounted:!!overlay.container,unchangedMemory:JSON.stringify(inlineInk.strokes(path))===beforeInk,unchangedSidecar:sidecars.get(ids.get(path)!)===beforeSaved,
				addedMemory:inlineInk.strokes(path).length-JSON.parse(beforeInk).length,
				addedSidecar:((t:string|undefined)=>t?parsePage(t,ids.get(path)!).data.strokes.length:0)(sidecars.get(ids.get(path)!))-((t:string|undefined)=>t?parsePage(t,ids.get(path)!).data.strokes.length:0)(beforeSaved)};
		}
		const strokes=inlineInk.strokes(path), stored=sidecars.get(ids.get(path)!)!;
		const parsed=parsePage(stored,ids.get(path)!).data;
		const roundtrip = parsed.strokes.length===strokes.length && strokes.every((s,i)=>{
			const saved=parsed.strokes[i]!;
			return saved.id===s.id && saved.tool===s.tool && saved.color===s.color && Math.abs(saved.width-s.width)<=.000501 && saved.points.length===s.points.length && s.points.every((p,j)=>{
				const q=saved.points[j]!;
				return Math.abs(p.x-q.x)<=.005001 && Math.abs(p.y-q.y)<=.005001 && Math.abs(p.pressure-q.pressure)<=.000501 && Math.abs(p.t-q.t)<=.500001;
			});
		});
		return {zoom,scroll,infiniteCanvas,cadence,cycles,seedCount,roundtrip,lifecycle,rows,strokes:strokes.length,savedStrokes:parsed.strokes.length,originalUnchanged:JSON.stringify(strokes.slice(0,seedCount))===original,idsUnique:new Set(strokes.map(s=>s.id)).size===strokes.length,points:strokes.slice(seedCount).map(s=>({count:s.points.length,pressures:s.points.map(p=>p.pressure),finite:s.points.every(p=>[p.x,p.y,p.pressure,p.t].every(Number.isFinite))})),pendingRaf:pendingRaf.size,bandSyncDeferred:!!overlay.bandSyncDeferred,queued:overlay.repaintQueued};
	}finally{
		active=false;saveCost=null;
		for(const [name,fn] of originals)overlay[name]=fn;
		Element.prototype.getBoundingClientRect=rect;window.requestAnimationFrame=raf;window.cancelAnimationFrame=cancelRaf;
		for(const [key,d] of dimensions)Object.defineProperty(proto,key,d);
		ctxProto.clearRect=clear;ctxProto.fill=fill;ctxProto.lineTo=line;ctxProto.bezierCurveTo=curve;
		if(!destroyed)view.destroy();pane.remove();
	}
}

async function runOwnedRequestCancellation(mode: "unchanged" | "mapped" | "foreign" | "editOnly" | "deleteWhole" | "replaceWhole" | "multiple" | "newBinding" | "cancelAfterMap" | "newInput" | "foreignAfterMap" | "clipForeign" | "staleBounds") {
	const rig = await mount(`owned-request-${mode}`, true, false, "missing");
	const { view, pane, overlay } = rig, scroller = view.scrollDOM;
	scroller.scrollTop = 2000;
	await settle(10);
	const rect = scroller.getBoundingClientRect();
	const position = view.posAtCoords({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, false) ?? view.viewport.from;
	const requestOptions = { x: 'nearest' as const, y: 'start' as const, xMargin: 0, yMargin: 0 };
	let mappedRange = EditorSelection.cursor(position);
	const owner = { cancelled: mode !== "cancelAfterMap" && mode !== "newInput" };
	if (mode === "staleBounds") {
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'short' }, filter: false });
		const refused = overlay.ownScrollRange(mappedRange, owner) === null;
		view.destroy(); pane.remove(); return { mode, position, refused };
	}
	const publicValue = (r: any) => ({ from: r.from, to: r.to, anchor: r.anchor, head: r.head, empty: r.empty, assoc: r.assoc, bidiLevel: r.bidiLevel, goalColumn: r.goalColumn, json: r.toJSON() });
	const semantics: unknown[] = [];
	for (const original of [EditorSelection.cursor(position, 1, 2, 9), EditorSelection.range(position + 4, position - 3, 7, 1)]) {
		const wrapped = overlay.ownScrollRange(original, owner)!;
		const empty = view.state.changes([]), change = view.state.changes({ from: position, insert: 'x' });
		semantics.push({ original: publicValue(original), wrapped: publicValue(wrapped), equal: wrapped.eq(original, true), unchangedIdentity: wrapped.map(empty) === wrapped, originalUntagged: !overlay.scrollRangeOwners.has(original), samePrototype: Object.getPrototypeOf(wrapped) === Object.getPrototypeOf(original), extendEqual: wrapped.extend(position - 10, position + 12).eq(original.extend(position - 10, position + 12), true) });
		for (const args of [[change], [change, -1], [change, 1]] as const) {
			const expected = Reflect.apply(original.map, original, args), actual = Reflect.apply(wrapped.map, wrapped, args);
			semantics.push({ original: publicValue(expected), wrapped: publicValue(actual), mappedOwned: overlay.scrollRangeOwners.get(actual) === owner });
		}
	}
	const ownedRange = overlay.ownScrollRange(mappedRange, owner);
	if (!ownedRange) throw new Error("relevant visible range was refused");
	const issued = EditorView.scrollIntoView(ownedRange, requestOptions);
	let mapped = issued;
	const observations: unknown[] = [];
	let foreignValue: unknown = null;
	const sameRange = (a: any, b: any) => a.anchor === b.anchor && a.head === b.head && a.assoc === b.assoc;
	view.dispatch({ effects: StateEffect.appendConfig.of([Prec.highest(EditorView.scrollHandler.of((_view, range, options) => {
		const originalIdentity = options === issued.value, mappedIdentity = options === mapped.value;
		const mappedShape = sameRange(range, mappedRange) && options.x === requestOptions.x && options.y === requestOptions.y && options.xMargin === requestOptions.xMargin && options.yMargin === requestOptions.yMargin;
		const rangeOwned = overlay.scrollRangeOwners.get(range) === owner;
		observations.push({ originalIdentity, mappedIdentity, mappedShape, rangeOwned, cancelled: owner.cancelled, foreignIdentity: options === foreignValue, head: range.head, beforeTop: scroller.scrollTop });
		return false;
	})),
	EditorView.scrollHandler.of((_view, range) => overlay.consumeViewportScroll(range))]) });
	await settle(4);
	const selectionBefore = view.state.selection.toJSON();
	const topBefore = scroller.scrollTop;
	if (mode !== "editOnly") view.dispatch({ effects: issued });
	const applyEdit = (changes: { from: number; to?: number; insert?: string }) => {
		const edit = view.state.update({ changes, filter: false });
		mapped = mapped.map(edit.changes)!; mappedRange = mappedRange.map(edit.changes);
		view.dispatch(edit);
	};
	if (mode !== 'unchanged' && mode !== 'newInput') {
		if (mode === 'deleteWhole') applyEdit({ from: 0, to: view.state.doc.length });
		else if (mode === 'replaceWhole' || mode === 'newBinding') {
			if (mode === 'newBinding') (view.state.field(editorInfoField) as any).file.path += '-next.md';
			applyEdit({ from: 0, to: view.state.doc.length, insert: 'replacement text\n'.repeat(400) });
		} else applyEdit({ from: 0, insert: 'inserted line\n' });
		if (mode === 'multiple') { applyEdit({ from: 0, insert: 'second insertion\n' }); applyEdit({ from: 0, to: 7 }); }
		if (mode === 'cancelAfterMap') owner.cancelled = true;
		if (mode === 'foreign' || mode === 'foreignAfterMap' || mode === 'clipForeign') {
			const foreignRange = mode === 'clipForeign' ? EditorSelection.cursor(view.state.doc.length + 100) : EditorSelection.cursor(mappedRange.head, mappedRange.assoc);
			const foreign = EditorView.scrollIntoView(foreignRange, requestOptions);
			foreignValue = foreign.value;
			view.dispatch({ effects: foreign, filter: false });
			if (mode === 'foreignAfterMap') applyEdit({ from: 0, insert: 'later edit\n' });
		}
	}
	let inputRevoked: boolean | null = null;
	if (mode === 'newInput') {
		overlay.panAnchorHold = owner;
		scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
		inputRevoked = overlay.panAnchorHold !== owner; owner.cancelled = inputRevoked;
	}
	await settle(10);
	const result = { mode, position, semantics, inputRevoked, docLength: view.state.doc.length, binding: (view.state.field(editorInfoField) as any).file.path, viewport: view.viewport, observations, topBefore, topAfter: scroller.scrollTop, selectionBefore, selectionAfter: view.state.selection.toJSON(), docChanged: view.state.doc.toString().startsWith('inserted line') };
	view.destroy(); pane.remove(); return result;
}

let layerBoundsRig: { view: EditorView; pane: HTMLElement } | null = null;
async function runPinchTeardown(mode: 'destroy' | 'remove') {
	const rig = await mount(`pinch-teardown-${mode}`, true, true);
	const { pane, view, overlay } = rig;
	const router = overlay.router, pr = pane.getBoundingClientRect();
	const focal = { x: pr.left + 400, y: pr.top + 300 };
	const touch = (spread: number) => { router.touchPos.set(801, { x: focal.x - spread / 2, y: focal.y }); router.touchPos.set(802, { x: focal.x + spread / 2, y: focal.y }); };
	const own = () => ({ requestMeasure: Object.prototype.hasOwnProperty.call(view, 'requestMeasure'), measure: Object.prototype.hasOwnProperty.call(view, 'measure') });
	const before = own();
	touch(400); router.beginPinch(new PointerEvent('pointerdown', { pointerId: 802, pointerType: 'touch' }));
	touch(480); router.updatePinch(new PointerEvent('pointermove', { pointerId: 802, pointerType: 'touch' }));
	await frame(); await frame();
	const preview = { pinchPreview: !!overlay.pinchPreview, own: own(), scale: overlay.pinchScaleNow };
	if (mode === 'destroy') view.destroy();
	else view.dispatch({ effects: rig.overlayCompartment.reconfigure([]), filter: false });
	const after = { own: own(), pinchPreview: !!overlay.pinchPreview };
	let measured = 0, measuresAgain = false;
	if (mode === 'remove') {
		await frame(); await frame();
		const realMeasure = (view as any).measure;
		Object.defineProperty(view, 'measure', { configurable: true, writable: true, value: function (this: any, flush?: boolean) { measured++; return realMeasure.call(this, flush); } });
		view.requestMeasure();
		await frame(); await frame(); await frame();
		measuresAgain = measured > 0;
		delete (view as any).measure;
		view.destroy();
	}
	pane.remove();
	return { mode, before, preview, after, measured, measuresAgain };
}
async function runLayerBoundsMount(far: boolean) {
 const {pane,view,overlay,path}=await mount(`layer-bounds-${far?'far':'near'}`,true,true,undefined,true);
 const scroller=view.scrollDOM;
 drawAt(view,contentOriginLeft(view.contentDOM)!+80,200,881);await settle(8);
 overlay.commitCameraScale(.1,{left:0,top:0});await settle(10);
 const shell=(pane.closest('.workspace-leaf')??pane) as HTMLElement;
 shell.style.width='973px';shell.style.height='704px';view.dom.style.width='973px';view.dom.style.height='704px';await settle(8);
 surfaceExtents.grow(path,{x:60000,y:60000});(overlay as any).updateExtent(true);await settle(10);
 if(far){scroller.scrollLeft=30000;scroller.scrollTop=30000;scroller.dispatchEvent(new Event('scroll',{bubbles:true}));await settle(10);}
 const names=['committedCanvas','highlightCanvas','wetCanvas','highlightWetCanvas','tailCanvas'] as const;
 const canvases=names.map(n=>{const c=overlay[n] as HTMLCanvasElement;c.setAttribute('data-hw-layer-probe',n);const r=c.getBoundingClientRect();const cs=getComputedStyle(c);return {name:n,backing:{w:c.width,h:c.height},css:{w:parseFloat(cs.width),h:parseFloat(cs.height)},transform:cs.transform,rect:{w:r.width,h:r.height}};});
 layerBoundsRig={view,pane};
 return {far,cssScale:overlay.cssScale,dpr:window.devicePixelRatio,scroll:{left:scroller.scrollLeft,top:scroller.scrollTop},client:{w:scroller.clientWidth,h:scroller.clientHeight},band:overlay.band?{...overlay.band}:null,container:{rect:overlay.container.getBoundingClientRect().toJSON(),css:{w:parseFloat(getComputedStyle(overlay.container).width),h:parseFloat(getComputedStyle(overlay.container).height)}},canvases};
}
async function runLayerBoundsTeardown() {
 if(!layerBoundsRig)return false;
 layerBoundsRig.view.destroy();layerBoundsRig.pane.remove();layerBoundsRig=null;await settle(4);return true;
}
async function runPixelColumn(readable: boolean, infiniteCanvas: boolean, backing = false, options: { external?: number; riseAt?: number; risePx?: number; pauseAt?: number[]; pauseAction?: "stroke" | "resize" | "font" | "watchdog" | "host"; shiftPlant?: number; markInset?: number } = {}) {
	const shot = (window as any).__scpShot as ((clip: { x: number; y: number; width: number; height: number }) => Promise<{ ms: number; index: number }>) | undefined;
	if (!shot) throw new Error("runPixelColumn needs the test-side __scpShot binding");
	const rig = await mount(`pixels-${readable ? "rll" : "full"}-${infiniteCanvas ? "ic" : "noic"}`, readable, infiniteCanvas);
	const { view, overlay, pane, sizer, path } = rig;
	const anchorPasses = { runs: 0, took: 0 };
	{
		const anchors = (overlay as any).lineAnchors, realPass = anchors.anchorMeasured;
		anchors.anchorMeasured = function (this: unknown, ...a: unknown[]) { anchorPasses.runs++; const n = realPass.apply(this, a); anchorPasses.took += n; return n; };
	}
	const scroller = view.scrollDOM;
	if (options.external && options.external !== 1) { pane.style.transform = `scale(${options.external})`; pane.style.transformOrigin = "0 0"; overlay.handleResize(); await settle(8); }
	if (options.risePx) { surfaceExtents.grow(path, { x: 4000, y: 0 }); (overlay as any).updateExtent(true); await settle(10); }
	const proto = InkOverlayPluginProto() as any;
	const calls = { applyPreviewInkOffset: 0, writeInkLayerTransform: 0, pinch: 0 };
	let resizes = 0, lastResizeAt = 0, repaints = 0, lastRepaintAt = 0, deferArms = 0;
	const realResize = (overlay as any).handleResize, realRepaint = (overlay as any).repaint, realArm = (overlay as any).armDeferredRepaint;
	let resizesPastGuard = 0;
	(overlay as any).handleResize = function (this: unknown, ...a: unknown[]) { resizes++; if (!(overlay as any).deferPinchRaster()) resizesPastGuard++; lastResizeAt = Math.round(performance.now()); return realResize.apply(this, a); };
	(overlay as any).repaint = function (this: unknown, ...a: unknown[]) { repaints++; lastRepaintAt = Math.round(performance.now()); return realRepaint.apply(this, a); };
	(overlay as any).armDeferredRepaint = function (this: unknown, ...a: unknown[]) { deferArms++; return realArm.apply(this, a); };
	let applyStack = "", pinchStack = "", writeStack = "";
	const wrap = (name: keyof typeof calls, onCall?: () => void) => {
		const orig = proto[name];
		proto[name] = function (this: unknown, ...a: unknown[]) { calls[name]++; onCall?.(); return orig.apply(this, a); };
		return () => { proto[name] = orig; };
	};
	const unwrap = [
		wrap("applyPreviewInkOffset", () => { if (!applyStack) applyStack = new Error().stack ?? ""; }),
		wrap("writeInkLayerTransform", () => { if (!writeStack) { const s = new Error().stack ?? ""; if (s.includes("applyPreviewInkOffset")) writeStack = s; } }),
		wrap("pinch", () => { if (!pinchStack) pinchStack = new Error().stack ?? ""; }),
	];
	const MAGENTA = "#ff00ff";
	setInlineTool("pen"); setInkColorHex("pen", MAGENTA); setInkSizeMult("pen", 4);
	const paneRect = pane.getBoundingClientRect();
	const colLeft0 = contentOriginLeft(view.contentDOM) ?? paneRect.left;
	const hostLeft0 = view.dom.getBoundingClientRect().left;
	const settings = {
		paneReadableClass: pane.classList.contains("is-readable-line-width"),
		fileLineWidth: getComputedStyle(document.body).getPropertyValue("--file-line-width").trim(),
		sizerMaxWidth: getComputedStyle(sizer).maxWidth,
		columnFromHostLeft: colLeft0 - hostLeft0,
		paneWidth: paneRect.width,
		columnLayoutWidth: view.contentDOM.offsetWidth,
		scrollExpansionRequested: infiniteCanvas,
		externalScale: overlay.viewportLayout?.externalScale ?? null, requestedExternal: options.external ?? 1,
		fontZoom: overlay.fontZoom,
		dpr: window.devicePixelRatio,
	};
	let stamp = 0;
	const pen = (type: string, x: number, y: number, id: number, buttons: number) => {
		const target = document.elementFromPoint(x, y);
		if (!target || !scroller.contains(target)) throw new Error(`mark pen misses scroller: ${x},${y}`);
		const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 });
		stamp = Math.max(e.timeStamp, stamp + 1);
		Object.defineProperty(e, "timeStamp", { value: stamp });
		target.dispatchEvent(e);
	};
	scroller.scrollTop = 1800;
	scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
	await settle(10); await new Promise(r3 => setTimeout(r3, 300)); await settle(6);
	const colLeftDraw = contentOriginLeft(view.contentDOM) ?? paneRect.left;
	const markX0 = Math.round(colLeftDraw + (options.markInset ?? 422)), markY0 = Math.round(paneRect.top + 300);
	for (let i = 0; i < 20; i++) {
		const x = markX0 + i * 3;
		pen("pointerdown", x, markY0, 700 + i, 1);
		for (let y = markY0 + 20; y <= markY0 + 240; y += 20) pen("pointermove", x, y, 700 + i, 1);
		pen("pointerup", x, markY0 + 240, 700 + i, 0);
	}
	await settle(10);
	setInkSizeMult("pen", 1);
	const strokes = inlineInk.strokes(path);
	const xs = strokes.flatMap((s: any) => s.points.map((p: any) => p.x)), ys = strokes.flatMap((s: any) => s.points.map((p: any) => p.y));
	const note = { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, halfW: (Math.max(...xs) - Math.min(...xs)) / 2, halfH: (Math.max(...ys) - Math.min(...ys)) / 2 };

	const layout = () => {
		const c = view.contentDOM, cr = c.getBoundingClientRect();
		const scale = c.offsetWidth > 0 ? cr.width / c.offsetWidth : NaN;
		const colX = contentOriginLeft(c);
		const padTop = parseFloat(getComputedStyle(c).paddingTop) || 0;
		const docTop = cr.top + padTop * scale;
		const expectedY = docTop + note.cy * scale;
		const line = anchorLine ? lineRectByText(anchorLine.text) : null;
		const expectedYLine = anchorLine && line ? line.top + anchorLine.deltaNote * scale : null;
		return { scale, colX, expectedX: colX === null ? null : colX + note.cx * scale, expectedY, expectedYLine };
	};
	const lineRectByText = (text: string): DOMRect | null => {
		for (const el of Array.from(view.contentDOM.querySelectorAll(".cm-line"))) if (el.textContent === text) return el.getBoundingClientRect();
		return null;
	};
	const rowsRead = (): number[][] => {
		const out: number[][] = [];
		for (const el of Array.from(view.contentDOM.querySelectorAll(".cm-line")) as HTMLElement[]) {
			const r = el.getBoundingClientRect(), lh = parseFloat(getComputedStyle(el).lineHeight);
			if (!(r.height > 0) || !(el.offsetHeight > 0)) continue;
			out.push([view.state.doc.lineAt(view.posAtDOM(el)).number, r.top, r.bottom, (Number.isFinite(lh) ? lh : el.offsetHeight) * (r.height / el.offsetHeight)]);
		}
		return out;
	};
	let anchorLine: { text: string; deltaNote: number } | null = null;
	{
		const at = layout();
		let best: { el: Element; d: number } | null = null;
		for (const el of Array.from(view.contentDOM.querySelectorAll(".cm-line"))) {
			const r = el.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - at.expectedY);
			if (!best || d < best.d) best = { el, d };
		}
		if (best && best.el.textContent) anchorLine = { text: best.el.textContent, deltaNote: (at.expectedY - best.el.getBoundingClientRect().top) / at.scale };
	}
	const state = () => {
		const cam = overlay.lastPaintCam, cc = overlay.committedCanvas as HTMLCanvasElement, r = cc.getBoundingClientRect();
		return {
			layerT: (overlay.inkLayer as HTMLElement | null)?.style.transform ?? "", sizerT: sizer.style.transform,
			cam: cam ? `${cam.x.toFixed(3)},${cam.y.toFixed(3)},${cam.zoom}` : "null", backing: `${cc.width}x${cc.height}`,
			canvasLeft: Math.round(r.left * 100) / 100, canvasWidth: Math.round(r.width * 100) / 100,
			canvasTop: Math.round(r.top * 100) / 100, canvasHeight: Math.round(r.height * 100) / 100,
			clip: (() => { const el = overlay.container as HTMLElement | null; if (!el) return null; const cr = el.getBoundingClientRect(); return { overflow: el.style.overflow, left: Math.round(cr.left * 100) / 100, top: Math.round(cr.top * 100) / 100, width: Math.round(cr.width * 100) / 100, height: Math.round(cr.height * 100) / 100 }; })(),
			scrollW: scroller.scrollWidth, scrollH: scroller.scrollHeight, resizes, resizesPastGuard, lastResizeAt, repaints, lastRepaintAt, deferArms, deferred: !!overlay.repaintDeferredByPinch,
			pinchNow: overlay.pinchScaleNow, preview: !!overlay.pinchPreview, sl: scroller.scrollLeft, st: scroller.scrollTop, raf: overlay.pinchRaf,
		};
	};
	const backingRead = () => {
		const cc = overlay.committedCanvas as HTMLCanvasElement, w = cc.width, h = cc.height;
		if (!(w > 0 && h > 0)) return null;
		const d = cc.getContext("2d")!.getImageData(0, 0, w, h).data;
		let minX = Infinity, maxX = -1, n = 0;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			if (d[i + 3]! > 200 && d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! > 200) { n++; if (x < minX) minX = x; if (x > maxX) maxX = x; }
		}
		if (!n) return { n, cx: null, rectMappedX: null };
		const r = cc.getBoundingClientRect(), cx = (minX + maxX + 1) / 2;
		return { n, cx, rectMappedX: r.left + cx * r.width / w };
	};
	const frames: any[] = [];
	const r2 = (n: number) => Math.round(n * 100) / 100;
	const lineLeftNear = (y: number) => {
		let best: { left: number; d: number } | null = null;
		for (const el of Array.from(view.contentDOM.querySelectorAll(".cm-line"))) {
			const r = el.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - y);
			if (!best || d < best.d) best = { left: r.left, d };
		}
		return best ? r2(best.left) : null;
	};
	const diag = (at: ReturnType<typeof layout>) => {
		const cursor = overlay.penCursorEl as HTMLElement | null, cr = cursor?.getBoundingClientRect();
		const layerRect = (overlay.inkLayer as HTMLElement | null)?.getBoundingClientRect();
		return {
			pan: overlay.viewportPan ? { x: overlay.viewportPan.x, y: overlay.viewportPan.y } : null,
			rasterPan: overlay.rasterPan ? { x: overlay.rasterPan.x, y: overlay.rasterPan.y } : null,
			layerLeft: layerRect ? r2(layerRect.left) : null, hostLeft: r2(view.dom.getBoundingClientRect().left),
			lineLeft: lineLeftNear(at.expectedY),
			cursor: cursor && cr ? { display: getComputedStyle(cursor).display, x: r2(cr.left), y: r2(cr.top), w: r2(cr.width) } : null,
		};
	};
	const shoot = async (phase: string, label: string) => {
		let prev = JSON.stringify(state()), still = 0, waited = 0;
		while (waited < 20 && (overlay.pinchRaf !== 0 || still < 2)) {
			await frame(); waited++;
			const s = JSON.stringify(state());
			still = s === prev && overlay.pinchRaf === 0 ? still + 1 : 0;
			prev = s;
		}
		const pr = pane.getBoundingClientRect();
		const clip = { x: pr.left, y: pr.top, width: Math.min(pr.width, window.innerWidth - pr.left), height: Math.min(pr.height, window.innerHeight - pr.top) };
		let attempts = 0, at = layout(), before = state(), d0 = diag(at), taken = { ms: 0, index: -1 }, after = before;
		for (;;) {
			attempts++;
			at = layout(); before = state(); d0 = diag(at);
			taken = await shot(clip);
			after = state();
			if (JSON.stringify(before) === JSON.stringify(after) || attempts >= 3) break;
			await frame(); await frame();
		}
		const cc = overlay.committedCanvas as HTMLCanvasElement;
		const stable = JSON.stringify(before) === JSON.stringify(after);
		frames.push({
			phase, label, clip, ms: taken.ms, shotIndex: taken.index, attempts, waitedFrames: waited, ...at, before, diag: d0,
			stable, after: stable ? undefined : after,
			markHalfW: note.halfW * at.scale, markHalfH: note.halfH * at.scale,
			texelDevice: cc.width > 0 ? (cc.getBoundingClientRect().width / cc.width) * window.devicePixelRatio : NaN,
			previewInkOffset: overlay.previewInkOffset, backing: backing ? backingRead() : undefined, rows: rowsRead(),
			lineAnchor: (() => {
				const marks = inlineInk.strokes(path), dys = marks.map((s: any) => overlay.lineAnchorDy(s) as number);
				return { anchored: marks.filter((s: any) => s.lineAnchor).length, of: marks.length, dyMin: Math.min(...dys), dyMax: Math.max(...dys), passes: { ...anchorPasses } };
			})(),
		});
	};
	const router = overlay.router;
	const touches = (c: { x: number; y: number }, ratio: number) => {
		router.touchPos.set(952, { x: c.x - 150 * ratio, y: c.y });
		router.touchPos.set(953, { x: c.x + 150 * ratio, y: c.y });
	};
	const touchEvent = (type: string) => new PointerEvent(type, { pointerId: 953, pointerType: "touch" });
	const quiet = async () => { await settle(8); await new Promise(r3 => setTimeout(r3, 300)); await settle(6); };
	const centreMark = async () => {
		const at = layout(), pr = pane.getBoundingClientRect();
		if (at.expectedX === null || !(at.scale > 0)) return;
		const dx = at.expectedX - (pr.left + pr.width / 2), dy = at.expectedY - (pr.top + pr.height / 2);
		if (Math.abs(dy) > 40) scroller.scrollTop += dy / at.scale;
		if (Math.abs(dx) > 40 && scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft += dx / at.scale;
		await quiet();
	};
	const gesture = async (phase: string, ratios: number[]) => {
		await centreMark();
		const at = layout(), pr = pane.getBoundingClientRect();
		const g = ratios[ratios.length - 1]!;
		const mx = at.expectedX ?? pr.left + pr.width / 2, my = at.expectedY;
		const hw = (note.halfW + 8) * at.scale * g, hh = (note.halfH + 8) * at.scale * g;
		const inside = (v: number, lo: number, hi: number) => Math.min(hi - 2, Math.max(lo + 2, v));
		const fxs = [mx, (at.colX ?? mx) + 4, pr.left + 10, pr.left + pr.width / 2].map(v => inside(v, pr.left, pr.right));
		const fys = [my, pr.top + 10, pr.top + pr.height / 2].map(v => inside(v, pr.top, pr.bottom));
		const fitsX = (fx: number) => { const cx = fx + (mx - fx) * g; return cx - hw >= pr.left + 10 && cx + hw <= pr.right - 10; };
		const fitsY = (fy: number) => { const cy = fy + (my - fy) * g; return cy - hh >= pr.top + 10 && cy + hh <= pr.bottom - 10; };
		const c = { x: fxs.find(fitsX) ?? fxs[0]!, y: fys.find(fitsY) ?? fys[0]! };
		const predictedFits = fitsX(c.x) && fitsY(c.y);
		const applyBefore = calls.applyPreviewInkOffset;
		touches(c, 1); router.beginPinch(touchEvent("pointerdown"));
		for (const r of ratios) {
			touches(c, r); router.updatePinch(touchEvent("pointermove"));
			await frame();
			let armed: any = null;
			if (options.pauseAt?.includes(r) && options.pauseAction === "stroke") {
				armed = state();
				const src = inlineInk.strokes(path)[0] as any;
				const clone = { ...src, id: `pause-${phase}-${r}`, color: "#00ff00", points: src.points.map((p: any) => ({ ...p, x: p.x + 200 })), bbox: { ...src.bbox, minX: src.bbox.minX + 200, maxX: src.bbox.maxX + 200 } };
				view.dispatch({ effects: inkEffect.of({ type: "add", path, strokes: [clone] }) });
			}
			await shoot(phase, `${phase} r=${r} k=${overlay.pinchScaleNow.toFixed(3)}`);
			if (options.pauseAt?.includes(r)) {
				const t0 = performance.now(), s0 = armed ?? state(); let measuresInDispatch: number | null = null;
				if (options.pauseAction === "resize") {
					pane.style.height = `${pane.getBoundingClientRect().height + 1}px`;
				} else if (options.pauseAction === "font") {
					pane.style.height = `${pane.getBoundingClientRect().height + 1}px`; view.dom.style.height = pane.style.height;
					view.requestMeasure();
					const entry = (overlay as any).measureHold?.entries?.find((e: any) => e.name === "measure"); const captured = entry?.callable; let inDispatch = 0;
					if (entry) entry.callable = function (this: any, flush?: boolean) { inDispatch++; return captured.call(this, flush); };
					try { view.dispatch({ changes: { from: view.state.doc.length, insert: "\n" }, effects: StateEffect.appendConfig.of(EditorView.theme({ ".cm-content": { fontSize: `${17 + Math.round(r)}px` } })) }); }
					finally { if (entry) entry.callable = captured; }
					measuresInDispatch = entry ? inDispatch : null;
				} else if (options.pauseAction === "host") {
					view.dom.style.height = `${parseFloat(view.dom.style.height || `${view.dom.getBoundingClientRect().height}`) + 1}px`;
				} else if (options.pauseAction === "watchdog") {
					(overlay as any).rebasePinch();
				}
				await new Promise(r2 => setTimeout(r2, 300)); await frame();
				const pausedMs = Math.round(performance.now() - t0);
				if (options.shiftPlant) { const layer = overlay.inkLayer as HTMLElement; layer.style.transform = `${layer.style.transform} translate(0px, ${options.shiftPlant}px)`.trim(); }
				await shoot(phase, `${phase} pause${pausedMs} r=${r} k=${overlay.pinchScaleNow.toFixed(3)}`);
				const last = frames[frames.length - 1];
				last.pause = { pausedMs, action: options.pauseAction ?? null, before: s0, fired: { resizesPastGuard: resizesPastGuard - s0.resizesPastGuard, resizeEntries: resizes - s0.resizes, repaints: repaints - s0.repaints, deferArms: deferArms - s0.deferArms, camChanged: last.before.cam !== s0.cam, backingChanged: last.before.backing !== s0.backing, measuresInDispatch, heldAfter: Object.prototype.hasOwnProperty.call(view, "measure") } };
			}
			if (phase === "out" && (r === 0.3 || r === 0.2)) {
				const vp = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
				const extra = await shot(vp);
				const last = frames[frames.length - 1];
				last.viewportShotIndex = extra.index; last.viewportClip = vp;
			}
			if (phase === "out" && options.riseAt === r && options.risePx) {
				scroller.scrollLeft += options.risePx; scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
				await frame();
				await shoot(phase, `${phase} rise+${options.risePx} k=${overlay.pinchScaleNow.toFixed(3)}`);
			}
		}
		router.endPinch(touchEvent("pointerup"), c); router.touchPos.clear();
		await settle(12);
		await new Promise(r2 => setTimeout(r2, 400));
		await settle(6);
		await shoot(`${phase}-settle`, `${phase} settle k=${overlay.pinchScaleNow.toFixed(3)}`);
		return { focal: c, predictedFits, applyCalls: calls.applyPreviewInkOffset - applyBefore, pinchNow: overlay.pinchScaleNow };
	};
	try {
		await quiet();
		await shoot("rest", "rest k=1");
		const out = await gesture("out", [0.9, 0.75, 0.6, 0.45, 0.3, 0.2, 0.15, 0.1]);
		await centreMark();
		const hScrollable = scroller.scrollWidth > scroller.clientWidth;
		const scrollStart = { left: scroller.scrollLeft, top: scroller.scrollTop };
		const at0 = layout(), pr0 = pane.getBoundingClientRect();
		const plan = (pos: number, lo: number, hi: number, half: number, cur: number, max: number) => {
			const minus = Math.min(pos - half - lo - 20, (max - cur) * at0.scale);
			const plus = Math.min(hi - pos - half - 20, cur * at0.scale);
			return minus >= plus ? { sign: 1, step: Math.max(0, Math.min(80, minus / 3)) } : { sign: -1, step: Math.max(0, Math.min(80, plus / 3)) };
		};
		const vy = plan(at0.expectedY, pr0.top, pr0.bottom, (note.halfH + 8) * at0.scale, scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight);
		const vx = plan(at0.expectedX ?? pr0.left, pr0.left, pr0.right, (note.halfW + 8) * at0.scale, scroller.scrollLeft, scroller.scrollWidth - scroller.clientWidth);
		const scrollTops: number[] = [], scrollLefts: number[] = [];
		for (let i = 1; i <= 6; i++) {
			const dir = i <= 3 ? 1 : -1;
			scroller.scrollTop += dir * vy.sign * vy.step / at0.scale;
			if (hScrollable) scroller.scrollLeft += dir * vx.sign * vx.step / at0.scale;
			await frame();
			scrollTops.push(scroller.scrollTop); scrollLefts.push(scroller.scrollLeft);
			await shoot("scroll", `scroll ${i} top=${Math.round(scroller.scrollTop)} left=${Math.round(scroller.scrollLeft)}`);
		}
		const scrollEnd = { left: scroller.scrollLeft, top: scroller.scrollTop };
		const scrollTravel = {
			topPainted: (Math.max(...scrollTops, scrollStart.top) - Math.min(...scrollTops, scrollStart.top)) * at0.scale,
			leftPainted: (Math.max(...scrollLefts, scrollStart.left) - Math.min(...scrollLefts, scrollStart.left)) * at0.scale,
		};
		await quiet();
		await shoot("scroll-settle", "scroll settle");
		const zin = await gesture("in", [1.5, 2, 3, 4.5, 6, 7.5, 9, 10]);
		const layer = overlay.inkLayer as HTMLElement, t = layer.style.transform;
		layer.style.transform = `${t} translate(20px,0px)`.trim();
		await frame();
		await shoot("control", "control +20 layer px");
		layer.style.transform = t;
		await settle(4);
		const zin2 = await gesture("in2", [1.1, 1.25, 1.4, 1.6, 1.8, 2]);
		return {
			readable, infiniteCanvas, settings, note, strokes: strokes.length, frames, calls, applyStack, pinchStack, writeStack,
			gestures: { out, in: zin, in2: zin2 }, scroll: { hScrollable, scrollStart, scrollEnd, scrollTravel },
		};
	} finally {
		for (const u of unwrap) u();
		delete (overlay as any).handleResize; delete (overlay as any).repaint; delete (overlay as any).armDeferredRepaint;
		view.destroy();
		pane.remove();
	}
}

async function countMagentaOutside(b64: string, rect: { x: number; y: number; width: number; height: number }) {
	const img = new Image();
	img.src = `data:image/png;base64,${b64}`;
	await img.decode();
	const w = img.naturalWidth, h = img.naturalHeight;
	const c = document.createElement("canvas");
	c.width = w; c.height = h;
	const g = c.getContext("2d", { willReadFrequently: true })!;
	g.drawImage(img, 0, 0);
	const d = g.getImageData(0, 0, w, h).data;
	const s = w / window.innerWidth;
	const x0 = rect.x * s, x1 = (rect.x + rect.width) * s, y0 = rect.y * s, y1 = (rect.y + rect.height) * s;
	let outside = 0, inside = 0;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const i = (y * w + x) * 4;
		if (!(d[i]! > 191 && d[i + 1]! < 64 && d[i + 2]! > 191)) continue;
		if (x >= x0 && x < x1 && y >= y0 && y < y1) inside++; else outside++;
	}
	return { outside, inside, w, h };
}
async function detectMark(b64: string, shift = 0, textPad?: number) {
	const img = new Image();
	img.src = `data:image/png;base64,${b64}`;
	await img.decode();
	const w = img.naturalWidth, h = img.naturalHeight;
	const c = document.createElement("canvas");
	c.width = w; c.height = h;
	const g = c.getContext("2d", { willReadFrequently: true })!;
	g.fillStyle = "#ffffff"; g.fillRect(0, 0, w, h);
	g.drawImage(img, shift, 0);
	const d = g.getImageData(0, 0, w, h).data;
	const W = w + 1, sat = new Int32Array(W * (h + 1));
	for (let y = 0; y < h; y++) {
		let row = 0;
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			row += Math.max(255 - d[i]!, d[i + 1]!, 255 - d[i + 2]!) <= 64 ? 1 : 0;
			sat[(y + 1) * W + x + 1] = sat[y * W + x + 1]! + row;
		}
	}
	const keep = new Uint8Array(w * h);
	for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
		const s = sat[(y + 3) * W + x + 3]! - sat[(y - 2) * W + x + 3]! - sat[(y + 3) * W + x - 2]! + sat[(y - 2) * W + x - 2]!;
		if (s >= 13) keep[y * w + x] = 1;
	}
	const comps: { n: number; minX: number; maxX: number; minY: number; maxY: number }[] = [];
	const stack = new Int32Array(w * h);
	for (let start = 0; start < w * h; start++) {
		if (!keep[start]) continue;
		keep[start] = 0;
		let sp = 0; stack[sp++] = start;
		const cp = { n: 0, minX: Infinity, maxX: -1, minY: Infinity, maxY: -1 };
		while (sp) {
			const p = stack[--sp]!, x = p % w, y = (p - x) / w;
			cp.n++; if (x < cp.minX) cp.minX = x; if (x > cp.maxX) cp.maxX = x; if (y < cp.minY) cp.minY = y; if (y > cp.maxY) cp.maxY = y;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
				const q = ny * w + nx;
				if (keep[q]) { keep[q] = 0; stack[sp++] = q; }
			}
		}
		comps.push(cp);
	}
	comps.sort((a, b) => b.n - a.n);
	const m = comps[0];
	let textLeft: number | null = null;
	if (textPad !== undefined && m) {
		const y0 = Math.max(0, m.minY - textPad), y1 = Math.min(h, m.maxY + 1 + textPad);
		const xEnd = m ? Math.max(0, m.minX - 4) : w;
		for (let x = 0; x < xEnd && textLeft === null; x++) {
			let dark = 0;
			for (let y = y0; y < y1; y++) {
				const i = (y * w + x) * 4, mx = Math.max(d[i]!, d[i + 1]!, d[i + 2]!), mn = Math.min(d[i]!, d[i + 1]!, d[i + 2]!);
				if (mx < 160 && mx - mn < 40 && ++dark >= 2) { textLeft = x; break; }
			}
		}
	}
	return {
		w, h, n: m ? m.n : 0, minX: m ? m.minX : null, maxX: m ? m.maxX : null, minY: m ? m.minY : null, maxY: m ? m.maxY : null,
		components: comps.length, others: comps.slice(1, 4), textLeft,
	};
}

async function runContinuousOffsetTrace(readable: boolean, infiniteCanvas: boolean) {
	const rig = await mount(`trace-${readable ? "rll" : "full"}-${infiniteCanvas ? "ic" : "noic"}`, readable, infiniteCanvas);
	const { view, overlay, pane, sizer, path } = rig;
	const scroller = view.scrollDOM;
	const proto = InkOverlayPluginProto() as any;
	const rows: any[] = [];
	let sweep = "";
	const parseX = (t: string): number => { const m = /translate\(([-0-9.e+]+)px/.exec(t); return m ? Number(m[1]) : 0; };
	const origFlush = proto.flushPinch;
	proto.flushPinch = function (this: any, ...a: unknown[]) {
		const out = origFlush.apply(this, a);
		if (this === overlay && sweep) {
			const cam = overlay.lastPaintCam;
			const layerT = (overlay.inkLayer as HTMLElement | null)?.style.transform ?? "", sizerT = sizer.style.transform;
			rows.push({
				sweep, settle: a[0] === true, k: overlay.pinchScaleNow, css: overlay.cssScale, preview: !!overlay.pinchPreview, offset: overlay.previewInkOffset,
				layerT, sizerT, layerMinusSizerX: parseX(layerT) - parseX(sizerT),
				panX: overlay.viewportPan && Number.isFinite(overlay.viewportPan.x) ? overlay.viewportPan.x : 0,
				cam: cam ? `${cam.x.toFixed(2)},${cam.y.toFixed(2)}` : "null", sl: scroller.scrollLeft, st: scroller.scrollTop,
				at: Math.round(performance.now()),
			});
		}
		return out;
	};
	const quiet = async () => { await settle(8); await new Promise(r3 => setTimeout(r3, 300)); await settle(6); };
	setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
	const paneRect = pane.getBoundingClientRect();
	scroller.scrollTop = 1800;
	scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
	await quiet();
	const col = contentOriginLeft(view.contentDOM) ?? paneRect.left;
	let stamp = 0;
	const pen = (type: string, x: number, y: number, id: number, buttons: number) => {
		const target = document.elementFromPoint(x, y);
		if (!target || !scroller.contains(target)) throw new Error(`trace pen misses scroller: ${x},${y}`);
		const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 });
		stamp = Math.max(e.timeStamp, stamp + 1);
		Object.defineProperty(e, "timeStamp", { value: stamp });
		target.dispatchEvent(e);
	};
	const markX0 = Math.round(col + 422), markY0 = Math.round(paneRect.top + 300);
	for (let i = 0; i < 20; i++) {
		const x = markX0 + i * 3;
		pen("pointerdown", x, markY0, 800 + i, 1);
		for (let y = markY0 + 20; y <= markY0 + 240; y += 20) pen("pointermove", x, y, 800 + i, 1);
		pen("pointerup", x, markY0 + 240, 800 + i, 0);
	}
	await settle(10);
	setInkSizeMult("pen", 1);
	const strokes = inlineInk.strokes(path);
	const xs = strokes.flatMap((s: any) => s.points.map((p: any) => p.x)), ys = strokes.flatMap((s: any) => s.points.map((p: any) => p.y));
	const note = { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2 };
	const markAt = () => {
		const c = view.contentDOM, cr = c.getBoundingClientRect();
		const scale = c.offsetWidth > 0 ? cr.width / c.offsetWidth : NaN;
		const colX = contentOriginLeft(c);
		const padTop = parseFloat(getComputedStyle(c).paddingTop) || 0;
		return { scale, x: colX === null ? null : colX + note.cx * scale, y: cr.top + padTop * scale + note.cy * scale };
	};
	const centre = async () => {
		const m = markAt(), pr = pane.getBoundingClientRect();
		if (m.x === null || !(m.scale > 0)) return;
		const dx = m.x - (pr.left + pr.width / 2), dy = m.y - (pr.top + pr.height / 2);
		if (Math.abs(dy) > 40) scroller.scrollTop += dy / m.scale;
		if (Math.abs(dx) > 40 && scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft += dx / m.scale;
		await quiet();
	};
	const router = overlay.router;
	const touchEvent = (type: string) => new PointerEvent(type, { pointerId: 953, pointerType: "touch" });
	const STEPS = 30;
	const drive = async (name: string, from: number, to: number, drift: number) => {
		const m = markAt(), pr = pane.getBoundingClientRect();
		const c = { x: Math.min(pr.right - 150, Math.max(pr.left + 150, m.x ?? pr.left + pr.width / 2)), y: Math.min(pr.bottom - 60, Math.max(pr.top + 60, m.y)) };
		const set = (x: number, ratio: number) => { router.touchPos.set(952, { x: x - 150 * ratio, y: c.y }); router.touchPos.set(953, { x: x + 150 * ratio, y: c.y }); };
		const kStart = overlay.pinchScaleNow, slStart = scroller.scrollLeft;
		sweep = name;
		set(c.x, 1); router.beginPinch(touchEvent("pointerdown"));
		let x = c.x;
		for (let i = 1; i <= STEPS; i++) {
			x += drift;
			set(x, Math.pow(to / from, i / STEPS)); router.updatePinch(touchEvent("pointermove"));
			await frame();
		}
		router.endPinch(touchEvent("pointerup"), { x, y: c.y }); router.touchPos.clear();
		await settle(12);
		sweep = "";
		await quiet();
		return { sweep: name, focal: c, endFocalX: x, kStart, kEnd: overlay.pinchScaleNow, slStart };
	};
	try {
		const gestures: any[] = [];
		await centre();
		gestures.push(await drive("out-still", 1, 0.1, 0));
		gestures.push(await drive("in-after-still", 0.1, 1, 0));
		await centre();
		gestures.push(await drive("out-focal-right", 1, 0.1, 3));
		gestures.push(await drive("in-after-right", 0.1, 1, 0));
		await centre();
		gestures.push(await drive("out-focal-left", 1, 0.1, -3));
		gestures.push(await drive("in-after-left", 0.1, 1, 0));
		const dpr = window.devicePixelRatio;
		const summary = [...new Set(rows.map(r => r.sweep))].map(name => {
			const rs = rows.filter(r => r.sweep === name), pv = rs.filter(r => r.preview && !r.settle);
			const off = pv.filter(r => Math.abs(r.offset) > 0.5);
			const pan = pv.map(r => r.panX);
			let up = 0, down = 0;
			for (let i = 1; i < pan.length; i++) { if (pan[i]! > pan[i - 1]! + 0.01) up++; else if (pan[i]! < pan[i - 1]! - 0.01) down++; }
			let camJumpsWithPan = 0;
			for (let i = 1; i < pv.length; i++) if (pv[i].cam !== pv[i - 1].cam && pv[i].layerT !== "") camJumpsWithPan++;
			return {
				sweep: name, flushes: rs.length, previewFlushes: pv.length, offsetFrames: off.length,
				maxAbsOffsetLayer: off.length ? Math.max(...off.map(r => Math.abs(r.offset))) : 0,
				maxAbsOffsetDevice: off.length ? Math.max(...off.map(r => Math.abs(r.offset) * r.css * dpr)) : 0,
				signedOffsets: off.map(r => Math.round(r.offset * 100) / 100), offsetKs: off.map(r => Math.round(r.k * 1000) / 1000),
				maxAbsLayerMinusSizerX: pv.length ? Math.max(...pv.map(r => Math.abs(r.layerMinusSizerX))) : 0,
				panFirst: pan[0] ?? null, panLast: pan[pan.length - 1] ?? null, panUpSteps: up, panDownSteps: down,
				camJumpsWithPan, kFirst: pv[0]?.k ?? null, kLast: pv[pv.length - 1]?.k ?? null,
				msSpan: pv.length ? pv[pv.length - 1].at - pv[0].at : 0,
			};
		});
		return { readable, infiniteCanvas, dpr, gestures, summary, rows };
	} finally {
		proto.flushPinch = origFlush;
		view.destroy();
		pane.remove();
	}
}


let paneScrollRig: Awaited<ReturnType<typeof mount>> | null = null;
function paneScrollRect(el: Element | null | undefined) {
	if (!el) return null;
	const q = el.getBoundingClientRect();
	const r3 = (n: number) => Math.round(n * 1000) / 1000;
	return { l: r3(q.left), t: r3(q.top), r: r3(q.right), b: r3(q.bottom), w: r3(q.width), h: r3(q.height) };
}
function paneScrollDescribe(el: Element | null): string[] {
	const chain: string[] = [];
	let e: Element | null = el;
	for (let i = 0; i < 4 && e; i++) {
		const cls = typeof e.className === "string" ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
		chain.push(e.tagName.toLowerCase() + (cls ? "." + cls : ""));
		e = e.parentElement;
	}
	return chain;
}
function paneScrollInkNear(canvas: HTMLCanvasElement, x: number, y: number, radius = 6): { inside: boolean; pixels: number } {
	const r = canvas.getBoundingClientRect();
	if (x < r.left || x > r.right || y < r.top || y > r.bottom || r.width === 0) return { inside: false, pixels: 0 };
	const sx = canvas.width / r.width, sy = canvas.height / r.height;
	const x0 = Math.max(0, Math.floor((x - r.left - radius) * sx)), y0 = Math.max(0, Math.floor((y - r.top - radius) * sy));
	const w = Math.min(canvas.width - x0, Math.ceil(2 * radius * sx)), h = Math.min(canvas.height - y0, Math.ceil(2 * radius * sy));
	if (w <= 0 || h <= 0) return { inside: true, pixels: 0 };
	const d = canvas.getContext("2d")!.getImageData(x0, y0, w, h).data;
	let n = 0;
	for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
	return { inside: true, pixels: n };
}
async function runPaneScrollMount(pinch: number, farVisual: number, hostShell: boolean) {
	const rig = await mount("pane-scroll", true, true, undefined, hostShell);
	paneScrollRig = rig;
	const { view, overlay, pane } = rig;
	const scroller = view.scrollDOM;
	pane.style.removeProperty("overflow");
	setDiagnosticsEnabled(true);
	await settle(6);
	const r = pane.getBoundingClientRect();
	const focal = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
	overlay.pinch("start", 1, focal);
	overlay.pinch("move", Math.sqrt(pinch), focal);
	await settle(2);
	overlay.pinch("move", pinch, focal);
	await settle(2);
	overlay.pinch("end", pinch, focal);
	await settle(10);
	await new Promise(res => setTimeout(res, 250));
	await settle(4);
	surfaceExtents.grow(rig.path, { x: farVisual / pinch + 60000, y: farVisual / pinch + 60000 });
	(overlay as any).updateExtent(true);
	await settle(10);
	const far = farVisual / pinch;
	const roomX = () => scroller.scrollWidth - scroller.clientWidth, roomY = () => scroller.scrollHeight - scroller.clientHeight;
	for (let i = 0; i < 240 && (roomX() < far || roomY() < far); i++) await settle(1);
	if (roomX() < far || roomY() < far) throw new Error(`pane-scroll mount: the grown extent never reached the scroller: room ${roomX()} x ${roomY()}, want ${far}`);
	view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: "end" }) });
	await settle(2);
	(view as any).measure();
	await settle(1);
	{
		const v = view as any, vs = v.viewState, h = vs.docHeight + 8;
		const byHeight = vs.lineBlockAtHeight(h).top as number, byPos = vs.lineBlockAt(view.state.doc.length).top as number;
		if (Math.abs(byHeight - byPos) > 1) {
			let leaf = vs.heightMap;
			while (leaf && leaf.right) leaf = leaf.right;
			throw new Error(`pane-scroll mount: the document end is not measured: top by height ${byHeight}, by position ${byPos}; last leaf ${leaf?.constructor?.name}, oracle line height ${vs.heightOracle?.lineHeight}, viewport ${vs.viewport?.from}-${vs.viewport?.to}, scaleY ${v.scaleY}, height map ${vs.heightMap?.height} against content height ${view.contentHeight}, scrollTop ${scroller.scrollTop} host px = ${scroller.scrollTop * v.scaleY} editor px`);
		}
	}
	scroller.scrollLeft = far;
	scroller.scrollTop = far;
	scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
	await settle(10);
	await new Promise(res => setTimeout(res, 300));
	await settle(6);
	if (Math.abs(scroller.scrollLeft - far) > 1 || Math.abs(scroller.scrollTop - far) > 1) throw new Error(`pane-scroll mount: the far scroll did not hold: ${scroller.scrollLeft} x ${scroller.scrollTop}, want ${far}`);
	(view as any).measure();
	await settle(2);
	if (Math.abs(scroller.scrollLeft - far) > 1 || Math.abs(scroller.scrollTop - far) > 1) throw new Error(`pane-scroll mount: the far scroll did not hold after one forced CodeMirror measure: ${scroller.scrollLeft} x ${scroller.scrollTop}, want ${far}`);
	return runPaneScrollRead([]);
}
function runPaneScrollWrite(left: number, top: number) {
	const pane = paneScrollRig!.pane;
	pane.scrollLeft = left; pane.scrollTop = top;
	return { left: pane.scrollLeft, top: pane.scrollTop };
}
async function runPaneScrollNudge() {
	const pane = paneScrollRig!.pane;
	const w = pane.getBoundingClientRect().width;
	pane.style.width = `${w + 1}px`;
	await settle(6);
	pane.style.width = `${w}px`;
	await settle(6);
	await new Promise(res => setTimeout(res, 150));
	await settle(4);
	return runPaneScrollRead([]);
}
function runPaneScrollRead(points: { label: string; x: number; y: number }[]) {
	const rig = paneScrollRig!;
	const { view, overlay, pane } = rig;
	const scroller = view.scrollDOM, host = view.dom, o = overlay as any;
	const committed = o.committedCanvas as HTMLCanvasElement;
	const hits = points.map(p => {
		const el = document.elementFromPoint(p.x, p.y);
		return { label: p.label, x: p.x, y: p.y, target: paneScrollDescribe(el), inScroller: !!el && scroller.contains(el), ink: paneScrollInkNear(committed, p.x, p.y) };
	});
	const acq = summarizeAcquisitions(captureInlinePenTrace({} as never).events as never);
	return {
		supportsClip: typeof CSS !== "undefined" && CSS.supports("overflow", "clip"),
		hostZoom: typeof o.hostZoomSupported === "function" ? (o.hostZoomSupported() as boolean) : false,
		engineZoom: CSS.supports("zoom", "0.5"),
		paneOverflow: getComputedStyle(pane).overflowX,
		pinchScaleNow: o.pinchScaleNow, cssScale: o.cssScale,
		pane: { left: pane.scrollLeft, top: pane.scrollTop, sw: pane.scrollWidth, sh: pane.scrollHeight, cw: pane.clientWidth, ch: pane.clientHeight },
		scroller: { left: scroller.scrollLeft, top: scroller.scrollTop, cw: scroller.clientWidth, ch: scroller.clientHeight },
		rects: { pane: paneScrollRect(pane), host: paneScrollRect(host), scroller: paneScrollRect(scroller), container: paneScrollRect(o.container), committed: paneScrollRect(committed) },
		strokes: inlineInk.strokes(rig.path).length,
		acq, hits,
	};
}


async function runTileMount(pinch: number, farVisual: number, pane: { w: number; h: number } | null, hostShell: boolean) {
	const rig = await mount("ink-tiles", true, true, undefined, hostShell, 400, pane ?? undefined);
	paneScrollRig = rig;
	const { view, overlay, pane: paneEl } = rig;
	const scroller = view.scrollDOM;
	paneEl.style.removeProperty("overflow");
	setDiagnosticsEnabled(true);
	await settle(6);
	if (pinch !== 1) {
		const r = paneEl.getBoundingClientRect();
		const focal = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
		overlay.pinch("start", 1, focal);
		overlay.pinch("move", Math.sqrt(pinch), focal);
		await settle(2);
		overlay.pinch("move", pinch, focal);
		await settle(2);
		overlay.pinch("end", pinch, focal);
		await settle(10);
		await new Promise(res => setTimeout(res, 250));
		await settle(4);
	}
	if (farVisual > 0) {
		surfaceExtents.grow(rig.path, { x: farVisual / pinch + 60000, y: farVisual / pinch + 60000 });
		(overlay as any).updateExtent(true);
		await settle(10);
		scroller.scrollLeft = farVisual / pinch;
		scroller.scrollTop = farVisual / pinch;
		scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(10);
		await new Promise(res => setTimeout(res, 300));
		await settle(6);
	}
	return runTileRead([]);
}
async function runTileDraw(x: number | null, y: number, id: number) {
	const rig = paneScrollRig!;
	drawAt(rig.view, x ?? contentOriginLeft(rig.view.contentDOM)! + 80, y, id);
	await settle(8);
	return runTileRead([]);
}
async function runTileScroll(dx: number, dy: number) {
	const rig = paneScrollRig!; const scroller = rig.view.scrollDOM;
	const bandBefore = (rig.overlay as any).band ? { ...(rig.overlay as any).band } : null;
	const before = { left: scroller.scrollLeft, top: scroller.scrollTop, band: bandBefore };
	scroller.scrollLeft += dx; scroller.scrollTop += dy;
	scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
	await settle(10); await new Promise(res => setTimeout(res, 250)); await settle(6);
	const o = rig.overlay as any;
	return { before, after: { left: scroller.scrollLeft, top: scroller.scrollTop }, reallocs: inkCanvasReallocs(), band: o.band ? { ...o.band } : null, layerRect: paneScrollRect(o.inkLayer) };
}
async function runTileTeardown() {
	const rig = paneScrollRig; if (!rig) return false;
	rig.view.destroy(); (rig.pane.closest(".workspace-leaf") ?? rig.pane).remove(); paneScrollRig = null; await settle(4); return true;
}
function tileOwnScale(transform: string): number {
	const m = /scale\(([-\d.e]+)/.exec(transform);
	return m ? parseFloat(m[1]!) : 1;
}
function tileCanvases() {
	const o = paneScrollRig!.overlay as any;
	const layer = o.inkLayer as HTMLElement;
	const fields = ["highlightCanvas", "highlightWetCanvas", "committedCanvas", "wetCanvas", "tailCanvas", "wetTileCanvas"];
	const attached: Record<string, HTMLCanvasElement | undefined> = { attachedPen: o.attachedLayer?.pen, attachedHl: o.attachedLayer?.hl };
	const all = Array.from(layer.querySelectorAll("canvas")) as HTMLCanvasElement[];
	return all.map((c, index) => {
		c.setAttribute("data-hw-tile-probe", String(index));
		const cs = getComputedStyle(c), r = c.getBoundingClientRect();
		const cssW = parseFloat(c.style.width) || parseFloat(cs.width), cssH = parseFloat(c.style.height) || parseFloat(cs.height);
		const own = tileOwnScale(c.style.transform || "");
		return {
			index, field: fields.find(f => o[f] === c) ?? Object.keys(attached).find(f => attached[f] === c) ?? null,
			left: c.style.left, top: c.style.top, offset: { l: c.offsetLeft, t: c.offsetTop },
			css: { w: cssW, h: cssH }, transform: c.style.transform, origin: c.style.transformOrigin, computedTransform: cs.transform, opacity: cs.opacity,
			backing: { w: c.width, h: c.height }, ownScale: own,
			scaledExtent: { w: cssW * own, h: cssH * own },
			rect: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height },
			rectKey: [r.left, r.top, r.width, r.height].map(v => v.toFixed(2)).join("/"),
		};
	});
}
function tileBackingAt(canvases: HTMLCanvasElement[], x: number, y: number) {
	let pixels = 0; const tiles: number[] = [];
	canvases.forEach((c, i) => { const h = paneScrollInkNear(c, x, y); if (h.inside) { pixels += h.pixels; if (h.pixels > 0) tiles.push(i); } });
	return { pixels, tiles };
}
function tailBackingInfo(o: any) {
	const c = o?.tailCanvas as HTMLCanvasElement | undefined, t = o?.tail as any, cfg = t?.inlineBacking;
	if (!c || !cfg) return null;
	return { w: c.width, h: c.height, grid: cfg.grid as number | null, tileW: cfg.tileW as number, tileH: cfg.tileH as number,
		backing: cfg.backing as number, fullW: Math.round(cfg.width * cfg.backing), fullH: Math.round(cfg.height * cfg.backing),
		originX: t.originX as number, originY: t.originY as number, mode: t.backingMode as string };
}
function runTileRead(points: { label: string; x: number; y: number }[], withBacking = true) {
	const rig = paneScrollRig!;
	const { view, overlay, pane } = rig;
	const scroller = view.scrollDOM, host = view.dom, o = overlay as any;
	const layer = o.inkLayer as HTMLElement;
	const canvases = tileCanvases();
	const els = Array.from(layer.querySelectorAll("canvas")) as HTMLCanvasElement[];
	const tiles = [...new Map(canvases.map(c => [c.rectKey, c.rect])).values()].sort((a, b) => a.t - b.t || a.l - b.l);
	const seamsX = [...new Set(tiles.map(t => Math.round(t.l * 100) / 100))].sort((a, b) => a - b).slice(1);
	const seamsY = [...new Set(tiles.map(t => Math.round(t.t * 100) / 100))].sort((a, b) => a - b).slice(1);
	const hits = points.map(p => {
		const el = document.elementFromPoint(p.x, p.y);
		return { label: p.label, x: p.x, y: p.y, target: paneScrollDescribe(el), inScroller: !!el && scroller.contains(el), backing: withBacking ? tileBackingAt(els, p.x, p.y) : { pixels: -1, tiles: [] as number[] } };
	});
	const acq = summarizeAcquisitions(captureInlinePenTrace({} as never).events as never);
	const gl = (() => { try { const c = document.createElement("canvas"); const g = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null; if (!g) return null; const d = g.getExtension("WEBGL_debug_renderer_info"); return { maxTexture: g.getParameter(g.MAX_TEXTURE_SIZE) as number, renderer: String(d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)) }; } catch { return null; } })();
	return {
		pinchScaleNow: o.pinchScaleNow, cssScale: o.cssScale, dpr: window.devicePixelRatio, gl,
		rects: { pane: paneScrollRect(pane), host: paneScrollRect(host), scroller: paneScrollRect(scroller), container: paneScrollRect(o.container), layer: paneScrollRect(layer) },
		layerStyle: { w: layer.style.width, h: layer.style.height, transform: layer.style.transform, origin: layer.style.transformOrigin },
		containerCss: { w: parseFloat(getComputedStyle(o.container).width), h: parseFloat(getComputedStyle(o.container).height) },
		containerOffsetWidth: (o.container as HTMLElement | null)?.offsetWidth ?? null,
		engineZoom: CSS.supports("zoom", "0.5"), hostZoom: o.hostZoomSupported() as boolean,
		band: o.band ? { ...o.band } : null,
		canvases, tiles, layersPerTile: tiles.length ? canvases.length / tiles.length : 0, seams: { x: seamsX, y: seamsY },
		tailBacking: tailBackingInfo(o),
		reallocs: inkCanvasReallocs(),
		strokes: inlineInk.strokes(rig.path).length,
		acq, hits,
	};
}
function runTileHash() {
	const o = paneScrollRig!.overlay as any;
	const els = Array.from((o.inkLayer as HTMLElement).querySelectorAll("canvas")) as HTMLCanvasElement[];
	return els.map(c => { if (c.width === 0 || c.height === 0) return "0x0"; const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; let h = 2166136261; for (let i = 0; i < d.length; i++) { h ^= d[i]!; h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); });
}

class TearAnchorWidget extends WidgetType {
	constructor(readonly leftLayout: number, readonly topLayout: number) { super(); }
	toDOM() {
		const el = document.createElement("div");
		el.className = "hw-tear-text";
		el.style.cssText = `position:relative;left:${this.leftLayout}px;top:${this.topLayout}px;width:400px;height:120px;background:#ff00aa;margin:0;padding:0;border:0;pointer-events:none`;
		return el;
	}
	eq(o: TearAnchorWidget) { return o.leftLayout === this.leftLayout && o.topLayout === this.topLayout; }
	ignoreEvent() { return true; }
}
const tearAnchorEffect = StateEffect.define<{ line: number; leftLayout: number; topLayout: number } | null>();
const tearAnchorField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(deco, tr) {
		deco = deco.map(tr.changes);
		for (const e of tr.effects) if (e.is(tearAnchorEffect)) {
			if (!e.value) return Decoration.none;
			const pos = tr.state.doc.line(e.value.line).from;
			return Decoration.set([Decoration.widget({ widget: new TearAnchorWidget(e.value.leftLayout, e.value.topLayout), block: true, side: -1 }).range(pos)]);
		}
		return deco;
	},
	provide: f => EditorView.decorations.from(f),
});
let tearRig: Awaited<ReturnType<typeof mount>> | null = null;
async function runTearMount(pinch: number, scrollLayout: number, pane: { w: number; h: number } | null, hostShell: boolean, at: { fx: number; fy: number }, readable = true) {
	const rig = await mount("tear", readable, true, undefined, hostShell, 400, pane ?? undefined);
	tearRig = rig; paneScrollRig = rig;
	const { view, overlay, pane: paneEl } = rig;
	const scroller = view.scrollDOM;
	paneEl.style.removeProperty("overflow");
	setDiagnosticsEnabled(true);
	pickStripColor("Blue", "#0000ff");
	setInkSizeMult(getInlineTool(), 8);
	view.dispatch({ effects: StateEffect.appendConfig.of(tearAnchorField) });
	await settle(6);
	if (pinch !== 1) {
		const r = paneEl.getBoundingClientRect();
		const focal = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
		overlay.pinch("start", 1, focal); overlay.pinch("move", Math.sqrt(pinch), focal); await settle(2);
		overlay.pinch("move", pinch, focal); await settle(2); overlay.pinch("end", pinch, focal);
		await settle(10); await new Promise(res => setTimeout(res, 250)); await settle(4);
	}
	surfaceExtents.grow(rig.path, { x: scrollLayout + 80000, y: scrollLayout + 80000 });
	(overlay as any).updateExtent(true);
	await settle(10);
	scroller.scrollLeft = scrollLayout; scroller.scrollTop = scrollLayout;
	scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
	await settle(10); await new Promise(res => setTimeout(res, 300)); await settle(6);
	const k = (overlay as any).cssScale as number;
	const pr = paneEl.getBoundingClientRect();
	const wantX = pr.left + pr.width * at.fx, wantY = pr.top + pr.height * at.fy;
	const line = Math.max(1, Math.min(view.state.doc.lines, view.state.doc.lineAt(view.viewport.from).number + 2));
	view.dispatch({ effects: tearAnchorEffect.of({ line, leftLayout: 0, topLayout: 0 }) });
	await settle(4);
	let el = view.contentDOM.querySelector(".hw-tear-text") as HTMLElement | null;
	if (!el) throw new Error("tear anchor widget not in the DOM");
	const r0 = el.getBoundingClientRect();
	const leftLayout = Math.round((wantX - r0.left) / k), topLayout = Math.round((wantY - r0.top) / k);
	view.dispatch({ effects: tearAnchorEffect.of({ line, leftLayout, topLayout }) });
	await settle(6);
	el = view.contentDOM.querySelector(".hw-tear-text") as HTMLElement | null;
	if (!el) throw new Error("tear anchor widget lost after the move");
	return runTearRead();
}
function runTearRead() {
	const rig = tearRig!;
	const { view, overlay, pane } = rig;
	const o = overlay as any, scroller = view.scrollDOM;
	const el = view.contentDOM.querySelector(".hw-tear-text") as HTMLElement | null;
	return {
		cssScale: o.cssScale, dpr: window.devicePixelRatio, inkSizeMult: getInkSizeMult(getInlineTool()),
		rects: { pane: paneScrollRect(pane), host: paneScrollRect(view.dom), text: el ? paneScrollRect(el) : null, layer: paneScrollRect(o.inkLayer), container: paneScrollRect(o.container) },
		scroll: { left: scroller.scrollLeft, top: scroller.scrollTop }, band: o.band ? { ...o.band } : null,
		strokes: inlineInk.strokes(rig.path).length, reallocs: inkCanvasReallocs(),
		acq: summarizeAcquisitions(captureInlinePenTrace({} as never).events as never),
	};
}
function runTearLastStrokePoint() {
	const rig = tearRig!;
	const strokes = inlineInk.strokes(rig.path);
	const last = strokes[strokes.length - 1] as { points?: { x: number; y: number }[] } | undefined;
	const p = last?.points?.[0];
	return p ? { x: p.x, y: p.y } : null;
}
async function runTearForcedRefreshPlant(pinch: number, scrollLayout: number, pane: { w: number; h: number } | null, hostShell: boolean, at: { fx: number; fy: number }, cx: number, cy: number) {
	await runTearMount(pinch, scrollLayout, pane, hostShell, at);
	const rig = tearRig!;
	const router = (rig.overlay as any).router;
	const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
	const pinchEvent = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	const target = pinch * 1.5, startSpread = 300, endSpread = startSpread * target / pinch;
	setTouch(startSpread); router.beginPinch(pinchEvent("pointerdown"));
	for (let i = 1; i <= 6; i++) { setTouch(startSpread + (endSpread - startSpread) * i / 6); router.updatePinch(pinchEvent("pointermove")); await frame(); }
	router.endPinch(pinchEvent("pointerup"), { x: cx, y: cy });
	router.touchPos.clear();
	const overlay = rig.overlay as any;
	const holdRef = overlay.panAnchorHold as { outcome: string; generation: number } | null;
	const outcomeBefore = holdRef?.outcome ?? null;
	const generationBefore = overlay.viewportGeneration;
	const layout = overlay.viewportLayout as { columnLocal: number | null };
	layout.columnLocal = (layout.columnLocal ?? 0) + 1;
	const ran: boolean = overlay.refreshViewportColumn();
	const outcomeAfter = holdRef?.outcome ?? null;
	const stillHeld = overlay.panAnchorHold === holdRef;
	const generationAfter = overlay.viewportGeneration;
	const after = runTearRead();
	forcedHold = holdRef;
	return { ran, hadHold: holdRef !== null, outcomeBefore, outcomeAfter, stillHeld, generationChanged: generationBefore !== generationAfter, after };
}
let forcedHold: { outcome: string } | null = null;
async function runTearForcedRefreshSettled() {
	await settle(30);
	const overlay = tearRig!.overlay as any;
	return { outcome: forcedHold?.outcome ?? null, holdRemaining: !!overlay.panAnchorHold };
}

function runTearBacking() {
	const rig = tearRig!;
	const o = rig.overlay as any;
	const names = ["committedCanvas", "highlightCanvas", "wetCanvas", "highlightWetCanvas", "tailCanvas"] as const;
	const dpr = window.devicePixelRatio;
	return names.map(n => {
		const c = o[n] as HTMLCanvasElement;
		const r = c.getBoundingClientRect();
		return { name: n, backing: { w: c.width, h: c.height }, rect: { w: r.width, h: r.height }, expectedBacking: { w: Math.round(r.width * dpr), h: Math.round(r.height * dpr) }, transform: getComputedStyle(c).transform,
			released: n === "wetCanvas" && o.wetDeferred === true };
	});
}
async function runTearSeedExtentInk(count: number, samples: number, span: number, anchor: "origin" | "camera" = "origin") {
	const rig = tearRig!;
	const { view, path } = rig;
	const scroller = view.scrollDOM;
	const keep = { left: scroller.scrollLeft, top: scroller.scrollTop };
	if (keep.left !== 0 || keep.top !== 0) {
		scroller.scrollLeft = 0; scroller.scrollTop = 0;
		scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(8);
	}
	const pr = rig.pane.getBoundingClientRect();
	drawAt(view, (contentOriginLeft(view.contentDOM) ?? pr.left) + 80, pr.top + 200, 193);
	await settle(4);
	const template = inlineInk.strokes(path)[0];
	if (!template) throw new Error("seed needs one real stroke as a template; none was drawn");
	if (keep.left !== 0 || keep.top !== 0) {
		scroller.scrollLeft = keep.left; scroller.scrollTop = keep.top;
		scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
		await settle(8);
	}
	const origin = template.points[0]!;
	const cam = (rig.overlay as any).camera;
	const base = anchor === "camera" ? { x: cam.x + 40, y: cam.y + 40 } : { x: origin.x, y: origin.y };
	let totalPoints = 0;
	for (let s = 0; s < count; s++) {
		const x0 = base.x + s * 40;
		const y0 = base.y + s * 40;
		const points = [];
		for (let i = 0; i < samples; i++) {
			const u = i / (samples - 1);
			points.push({
				...origin,
				x: x0 + span * u,
				y: y0 + span * u + Math.sin(u * Math.PI * 40) * 120,
			});
		}
		totalPoints += points.length;
		const xs = points.map(q => q.x), ys = points.map(q => q.y);
		const bx = Math.min(...xs), by = Math.min(...ys);
		inlineInk.commit(path, {
			...template,
			id: `${template.id}-ext${s}`,
			points: points as typeof template.points,
			bbox: { x: bx, y: by, width: Math.max(...xs) - bx, height: Math.max(...ys) - by },
		});
	}
	surfaceExtents.grow(path, { x: base.x + span + 2000, y: base.y + span + 2000 });
	(rig.overlay as any).updateExtent(true);
	const stored = inlineInk.strokes(path);
	return {
		stored: stored.length,
		totalPoints,
		span,
		anchor,
		base,
		camera: { x: cam.x, y: cam.y, zoom: cam.zoom },
		bbox: stored.reduce((acc, st) => ({
			x: Math.min(acc.x, st.bbox.x), y: Math.min(acc.y, st.bbox.y),
			right: Math.max(acc.right, st.bbox.x + st.bbox.width), bottom: Math.max(acc.bottom, st.bbox.y + st.bbox.height),
		}), { x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity }),
	};
}

const canvasCounts: Record<string, number> = {};
let canvasCountersArmed = false;
function armCanvasCounters(): void {
	if (canvasCountersArmed) { for (const k of Object.keys(canvasCounts)) canvasCounts[k] = 0; return; }
	canvasCountersArmed = true;
	const proto = (window as any).CanvasRenderingContext2D.prototype;
	for (const name of ["beginPath", "moveTo", "lineTo", "closePath", "arc", "fill", "stroke", "clearRect", "drawImage", "getImageData", "putImageData", "setTransform"]) {
		canvasCounts[name] = 0;
		const original = proto[name];
		if (typeof original !== "function") continue;
		proto[name] = function (this: unknown, ...args: unknown[]) { canvasCounts[name]!++; return original.apply(this, args); };
	}
}
const readCanvasCounters = () => ({ ...canvasCounts });

function readCommittedBacking() {
	const overlay = tearRig ? (tearRig.overlay as any) : null;
	if (!overlay) return null;
	const canvas = overlay.committedCtx?.canvas as HTMLCanvasElement | undefined;
	return {
		cssWidth: overlay.cssWidth, cssHeight: overlay.cssHeight, dpr: overlay.dpr,
		backing: canvas ? { width: canvas.width, height: canvas.height } : null,
		reallocs: inkCanvasReallocs(),
	};
}

async function runTearScrollTo(left: number, top: number) {
	const rig = tearRig!;
	const scroller = rig.view.scrollDOM;
	scroller.scrollLeft = left; scroller.scrollTop = top;
	scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
	await settle(10);
	return { left: scroller.scrollLeft, top: scroller.scrollTop, ...runTearRead() };
}

async function runTearPinchCounted(from: number, to: number, steps: number, cx: number, cy: number) {
	const rig = tearRig!;
	const overlay = rig.overlay as any;
	const router = overlay.router;
	const path = rig.path;
	armCanvasCounters();
	type Row = { depth: number; ms: number; intersecting: number; delta: Record<string, number>; backing: ReturnType<typeof readCommittedBacking> };
	const rows: Row[] = [];
	let depth = 0;
	const commit = overlay.commitCameraScale;
	const cull = () => {
		const cam = overlay.camera ?? { x: 0, y: 0, zoom: overlay.cssScale ?? 1 };
		const w = overlay.cssWidth ?? 0, h = overlay.cssHeight ?? 0;
		const right = cam.x + w / (cam.zoom || 1), bottom = cam.y + h / (cam.zoom || 1);
		return inlineInk.strokes(path).filter(s => !(s.bbox.x > right || s.bbox.y > bottom || s.bbox.x + s.bbox.width < cam.x || s.bbox.y + s.bbox.height < cam.y)).length;
	};
	overlay.commitCameraScale = function (this: unknown, ...args: unknown[]) {
		const before = readCanvasCounters();
		const t = performance.now();
		const atDepth = depth;
		depth++;
		try { return commit.apply(this, args); }
		finally {
			depth--;
			const after = readCanvasCounters();
			const delta: Record<string, number> = {};
			for (const k of Object.keys(after)) delta[k] = after[k]! - before[k]!;
			rows.push({ depth: atDepth, ms: Math.round((performance.now() - t) * 10) / 10, intersecting: cull(), delta, backing: readCommittedBacking() });
		}
	};
	try {
		const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
		const pinchEvent = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const startSpread = 300, endSpread = startSpread * to / from;
		const backingBefore = readCommittedBacking();
		const began = performance.now();
		setTouch(startSpread); router.beginPinch(pinchEvent("pointerdown"));
		const moves: { i: number; ms: number; delta: Record<string, number> }[] = [];
		for (let i = 1; i <= steps; i++) {
			const before = readCanvasCounters();
			const t = performance.now();
			setTouch(startSpread + (endSpread - startSpread) * i / steps);
			router.updatePinch(pinchEvent("pointermove"));
			await frame();
			const after = readCanvasCounters();
			const delta: Record<string, number> = {};
			for (const k of Object.keys(after)) delta[k] = after[k]! - before[k]!;
			moves.push({ i, ms: Math.round((performance.now() - t) * 10) / 10, delta });
		}
		const endBegan = performance.now();
		const beforeEnd = readCanvasCounters();
		router.endPinch(pinchEvent("pointerup"), { x: cx, y: cy });
		const endMs = Math.round((performance.now() - endBegan) * 10) / 10;
		const afterEnd = readCanvasCounters();
		router.touchPos.clear();
		const settleBegan = performance.now();
		await settle(4);
		const afterSettle = readCanvasCounters();
		const phase = (a: Record<string, number>, b: Record<string, number>) => {
			const d: Record<string, number> = {};
			for (const k of Object.keys(b)) if (b[k]! - a[k]! !== 0) d[k] = b[k]! - a[k]!;
			return d;
		};
		const endPinchDelta = phase(beforeEnd, afterEnd);
		const settleDelta = phase(afterEnd, afterSettle);
		const settleMs = Math.round((performance.now() - settleBegan) * 10) / 10;
		return { gestureMs: Math.round((performance.now() - began) * 10) / 10, endPinchMs: endMs, endPinchDelta, settleMs, settleDelta, commits: rows, moves, totals: readCanvasCounters(), backingBefore, backingAfter: readCommittedBacking(), after: runTearRead() };
	} finally {
		overlay.commitCameraScale = commit;
	}
}

async function runTearPinchBurst(from: number, to: number, frames: number, burst: number, cx: number, cy: number) {
	const rig = tearRig!; const router = (rig.overlay as any).router;
	const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
	const pinchEvent = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	const startSpread = 300, endSpread = startSpread * to / from;
	const total = frames * burst;
	setTouch(startSpread); router.beginPinch(pinchEvent("pointerdown"));
	let sent = 0;
	for (let f = 1; f <= frames; f++) {
		for (let b = 0; b < burst; b++) {
			sent++;
			setTouch(startSpread + (endSpread - startSpread) * sent / total);
			router.updatePinch(pinchEvent("pointermove"));
		}
		await frame();
	}
	router.endPinch(pinchEvent("pointerup"), { x: cx, y: cy });
	router.touchPos.clear();
	await settle(2);
	return { sent, after: runTearRead() };
}

async function runTearPinch(from: number, to: number, steps: number, cx: number, cy: number) {
	const rig = tearRig!; const router = (rig.overlay as any).router;
	const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
	const pinchEvent = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	const startSpread = 300, endSpread = startSpread * to / from;
	const scales: number[] = [];
	setTouch(startSpread); router.beginPinch(pinchEvent("pointerdown"));
	for (let i = 1; i <= steps; i++) {
		setTouch(startSpread + (endSpread - startSpread) * i / steps);
		router.updatePinch(pinchEvent("pointermove"));
		await frame();
		scales.push((rig.overlay as any).pinchScaleNow);
	}
	router.endPinch(pinchEvent("pointerup"), { x: cx, y: cy });
	router.touchPos.clear();
	await settle(2);
	return { scales, after: runTearRead() };
}
async function runTearTeardown() {
	const rig = tearRig; if (!rig) return false;
	rig.view.destroy(); (rig.pane.closest(".workspace-leaf") ?? rig.pane).remove(); tearRig = null; paneScrollRig = null; await settle(4); return true;
}

async function runTearSettleResize(mode: "before-release" | "during-hold", panEngaged: boolean, cx: number, cy: number) {
	await runTearMount(0.1, 60090, null, true, { fx: 0.5, fy: 0.5 });
	const rig = tearRig!; const overlay = rig.overlay as any; const scroller = rig.view.scrollDOM; const router = overlay.router;
	type Call = { depth: number; settleHold: string; scrollAfter?: { left: number; top: number } };
	const calls: Call[] = []; let depth = 0;
	const commit = overlay.commitCameraScale;
	overlay.commitCameraScale = function (next: number, scroll?: unknown, settleHold?: unknown, ...rest: unknown[]) {
		const row: Call = { depth, settleHold: settleHold === undefined ? "undefined" : settleHold === null ? "null" : "hold" };
		calls.push(row); depth++;
		try { return commit.call(this, next, scroll, settleHold, ...rest); }
		finally { depth--; row.scrollAfter = { left: scroller.scrollLeft, top: scroller.scrollTop }; }
	};
	const setTouch = (spread: number, x: number) => { router.touchPos.set(861, { x: x - spread / 2, y: cy }); router.touchPos.set(862, { x: x + spread / 2, y: cy }); };
	const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	const startSpread = 300, endSpread = startSpread * 1.5;
	setTouch(startSpread, cx); router.beginPinch(ev("pointerdown"));
	let x = cx;
	for (let i = 1; i <= 6; i++) { if (panEngaged) x = cx + 12 * i; setTouch(startSpread + (endSpread - startSpread) * i / 6, x); router.updatePinch(ev("pointermove")); await frame(); }
	const pane = rig.pane; const paneW = pane.clientWidth;
	if (mode === "before-release") pane.style.width = `${paneW - 4}px`;
	router.endPinch(ev("pointerup"), { x, y: cy });
	router.touchPos.clear();
	const hold = overlay.panAnchorHold as { outcome: string } | null;
	const outcomeAtRelease = hold?.outcome ?? null;
	if (mode === "during-hold") { pane.style.width = `${paneW - 4}px`; overlay.handleResize(); }
	const settleCall = calls.find(c => c.settleHold === "hold");
	const landing = settleCall?.scrollAfter ?? null;
	await settle(30);
	return { mode, panEngaged, nested: calls.some(c => c.depth === 1 && c.settleHold === "undefined"), settleCommits: calls.filter(c => c.settleHold === "hold").length,
		outcomeAtRelease, outcome: hold?.outcome ?? null, holdRemaining: !!overlay.panAnchorHold, landing,
		final: { left: scroller.scrollLeft, top: scroller.scrollTop }, paneNarrowed: pane.clientWidth === paneW - 4 };
}

async function runTearUpdateCarry(cx: number, cy: number) {
	await runTearMount(0.1, 60090, null, true, { fx: 0.5, fy: 0.5 });
	const rig = tearRig!; const overlay = rig.overlay as any; const view = rig.view; const router = overlay.router;
	const errors: string[] = [];
	const origError = console.error;
	console.error = (...a: unknown[]) => { errors.push(a.map(x => x instanceof Error ? x.message : String(x)).join(" ").slice(0, 400)); origError.apply(console, a as []); };
	const calls: { inUpdate: boolean; threw: string | null }[] = [];
	const commit = overlay.commitCameraScale;
	overlay.commitCameraScale = function (next: number, scroll?: unknown, settleHold?: unknown, ...rest: unknown[]) {
		const row = { inUpdate: !!this.inUpdate, threw: null as string | null };
		calls.push(row);
		try { return commit.call(this, next, scroll, settleHold, ...rest); } catch (e) { row.threw = String((e as Error)?.message ?? e); throw e; }
	};
	const setTouch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
	const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
	setTouch(300); router.beginPinch(ev("pointerdown"));
	for (let i = 1; i <= 6; i++) { setTouch(300 + 150 * i / 6); router.updatePinch(ev("pointermove")); await frame(); }
	router.endPinch(ev("pointerup"), { x: cx, y: cy });
	router.touchPos.clear();
	const hold = overlay.panAnchorHold as { outcome: string } | null;
	const outcomeAtRelease = hold?.outcome ?? null;
	const from = calls.length;
	const pane = rig.pane; const paneW = pane.clientWidth;
	const fontBefore = overlay.contentStyle?.fontSize ?? "";
	pane.style.width = `${paneW - 4}px`;
	const style = document.head.appendChild(document.createElement("style"));
	style.textContent = ".cm-content { font-size: 23px !important; }";
	(view as unknown as { measure(): void }).measure();
	const inUpdateCommits = calls.slice(from).filter(c => c.inUpdate).length;
	const fontChanged = (overlay.contentStyle?.fontSize ?? "") !== fontBefore;
	await settle(12);
	console.error = origError;
	style.remove();
	return { outcomeAtRelease, fontChanged, paneNarrowed: pane.clientWidth === paneW - 4, inUpdateCommits,
		threw: calls.slice(from).map(c => c.threw).filter(Boolean), crashed: errors.some(e => e.includes("CodeMirror plugin crashed")), holdRemaining: !!overlay.panAnchorHold,
		outcome: hold?.outcome ?? null };
}

(window as any).scrollColumnAnchor = { setScrollExpansionEnabled, runTearPinchBurst, runTearSeedExtentInk, runTearPinchCounted, runTearScrollTo, runPinchTeardown, countMagentaOutside, setShapeSnap, run, runFocal, runCentroidPan, runTopBoundary, runMarginPayment, runPinchReticle, runInfiniteTraversal, runExpandedDrawCoverage, runConstraintOrder, runColumnChanges, runColumnAutoControl, runColumnLocalGuardPlant, runViewportStyleObserver, runScrollDraw, runOwnedRequestCancellation, runZoomedWriteRoom, runLayerBoundsMount, runLayerBoundsTeardown, runPixelColumn, detectMark, runContinuousOffsetTrace , runPaneScrollMount, runPaneScrollWrite, runPaneScrollNudge, runPaneScrollRead , runTileMount, runTileRead, runTileDraw, runTileTeardown, runTileHash, runTileScroll , runTearMount, runTearRead, runTearPinch, runTearTeardown, runTearBacking, runTearLastStrokePoint, runTearForcedRefreshPlant, runTearForcedRefreshSettled, runTearSettleResize, runTearUpdateCarry };
function runTearScaleRead() {
	const rig = tearRig!;
	const o = rig.overlay as any;
	const c = o.container as HTMLElement | null;
	const rect = c ? c.getBoundingClientRect() : null;
	const state = o.getNoteViewportState() as { zoom: number; busy: boolean; fitAvailable: boolean };
	return {
		pinchScaleNow: o.pinchScaleNow as number,
		cssScale: o.cssScale as number,
		externalScale: (o.viewportLayout ? o.viewportLayout.externalScale : null) as number | null,
		owned: !!o.viewportLayout,
		measured: rect && c && c.offsetWidth > 0 ? rect.width / c.offsetWidth : null,
		rectWidth: rect ? rect.width : null,
		offsetWidth: c ? c.offsetWidth : null,
		zoomFloor: o.zoomFloor as number,
		busy: state.busy,
		fitAvailable: state.fitAvailable,
		hostZoom: getComputedStyle(rig.view.dom).zoom,
		scroll: { left: rig.view.scrollDOM.scrollLeft, top: rig.view.scrollDOM.scrollTop },
	};
}
async function runTearZoomOp(op: "by" | "fit" | "reset", factor: number) {
	const rig = tearRig!;
	const o = rig.overlay as any;
	const result: unknown = op === "by" ? o.zoomNoteBy(factor) : op === "fit" ? o.fitHandwriting() : o.resetNoteZoom();
	await settle(3);
	return { result, ...runTearScaleRead() };
}
Object.assign((window as any).scrollColumnAnchor, { runTearScaleRead, runTearZoomOp });
function runTearSetTool(tool: "pen" | "highlighter") {
	setInlineTool(tool); setInkSizeMult(tool, 8);
	return getInlineTool();
}
function runTearHighlightProbe() {
	const o = tearRig!.overlay as any;
	const els = Array.from((o.inkLayer as HTMLElement).querySelectorAll("canvas")) as HTMLCanvasElement[];
	const blank = (c: HTMLCanvasElement) => { if (c.width === 0 || c.height === 0) return "0x0"; let h = 2166136261; for (let i = 0; i < c.width * c.height * 4; i++) { h ^= 0; h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };
	return (["highlightCanvas", "highlightWetCanvas"] as const).map(n => { const c = o[n] as HTMLCanvasElement; return { name: n, index: els.indexOf(c), blankHash: blank(c) }; });
}
Object.assign((window as any).scrollColumnAnchor, { runTearSetTool, runTearHighlightProbe });
Object.assign((window as any).scrollColumnAnchor, { runFarEndEase });
function runTearPictureState() {
	const o = tearRig!.overlay as any;
	const strokes = o.committedStrokes(o.freeStrokes(tearRig!.path)) as readonly unknown[];
	const b = o.overviewBuild ?? null, ov = o.overview ?? null, queued = !!o.repaintQueued;
	const holds = !!ov && ov.pen.width > 0 && o.overviewHolds(ov, strokes) === true;
	return { strokes: strokes.length, queued, building: b ? { next: b.next, count: b.count } : null, picture: ov ? { count: ov.count, w: ov.pen.width, h: ov.pen.height } : null,
		holds, ready: !queued && !b && (strokes.length === 0 || holds) };
}
async function runTearPictureAtRest(capMs: number) {
	const began = performance.now();
	(tearRig!.overlay as any).scheduleRepaint("other");
	let state = runTearPictureState();
	while (!state.ready && performance.now() - began < capMs) { await frame(); state = runTearPictureState(); }
	return { ...state, waitedMs: Math.round(performance.now() - began) };
}
async function runTearOpenPaint(capMs: number, ask: boolean) {
	const o = tearRig!.overlay as any, path = tearRig!.path, began = performance.now();
	if (ask) o.scheduleRepaint("other");
	while (o.repaintQueued && performance.now() - began < capMs) await frame();
	return { asked: ask, waitedMs: Math.round(performance.now() - began), painted: o.paintedStrokeCount, paintedPath: o.paintedPath === path,
		store: inlineInk.strokes(path).length, ...runTearPictureState() };
}
let tearFirstHold: Record<string, unknown> | null = null;
let tearPutUp: ((...args: unknown[]) => unknown) | null = null;
function runTearWatchFirstHold() {
	const o = tearRig!.overlay as any, path = tearRig!.path, put = o.putUpHeldRaster as (...args: unknown[]) => unknown;
	tearFirstHold = null; tearPutUp = put;
	o.putUpHeldRaster = function (this: any, ...args: unknown[]) {
		const v = put.apply(this, args);
		if (tearFirstHold === null) {
			const strokes = this.committedStrokes(this.freeStrokes(path)) as readonly unknown[], h = this.heldRaster ?? null;
			const committed = this.committedCanvas as HTMLCanvasElement | undefined, cs = committed?.isConnected ? getComputedStyle(committed) : null;
			tearFirstHold = {
				committedShown: !!cs && cs.visibility === "visible" && cs.display !== "none" && committed!.width > 0,
				painted: this.paintedStrokeCount, paintedPath: this.paintedPath === path, store: inlineInk.strokes(path).length,
				zoomOut: !!this.pinchAnchor && this.pinchScaleNow < this.pinchAnchor.fromScale,
				up: !!h && h.src.pen.width > 0 && !!this.heldRasterClip?.isConnected,
				source: !h ? null : h.src.pen === this.overview?.pen ? "overview" : h.src.pen === this.extentRaster?.pen ? "extent" : h.src.pen === this.standIn?.pen ? "stand-in" : "other",
				count: h ? h.count : 0, strokes: strokes.length, generation: h ? h.generation : null, storeGeneration: inlineInk.generation(path),
			};
		}
		return v;
	};
	return runTearPictureState();
}
function runTearFirstHold() {
	if (tearPutUp) (tearRig!.overlay as any).putUpHeldRaster = tearPutUp;
	tearPutUp = null;
	return tearFirstHold;
}
Object.assign((window as any).scrollColumnAnchor, { runTearPictureState, runTearPictureAtRest, runTearOpenPaint, runTearWatchFirstHold, runTearFirstHold });
