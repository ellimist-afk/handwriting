import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { Platform } from "obsidian";
import { Platform as android } from "../../test/render/androidObsidianStub";
import { Platform as iphone } from "../../test/render/iphoneObsidianStub";
import { InkOverlayPlugin } from "./InkOverlay";

type Fields = Record<string, unknown>;
const STOPS = [0.5, 0.25, 0.1, 1.4, 2, 0.5];

function makeRig() {
	let nextFrame = 1;
	const frames = new Map<number, FrameRequestCallback>();
	const win = {
		requestAnimationFrame: (callback: FrameRequestCallback): number => { const id = nextFrame++; frames.set(id, callback); return id; },
		cancelAnimationFrame: (id: number): void => { frames.delete(id); },
		setTimeout: (): number => 0, clearTimeout: () => {},
	};
	const host: Record<string, string> = {}, text: Record<string, string> = {}, forms: string[] = [], hosts: string[] = [], reads = { level: 0, leaning: 0 };
	const dom = {
		clientWidth: 640, clientHeight: 480, ownerDocument: { defaultView: win }, getBoundingClientRect: () => ({ left: 0, top: 0 }),
		style: { getPropertyValue: (n: string) => host[n] ?? "", setProperty: (n: string, v: string) => { host[n] = v; }, removeProperty: (n: string) => { delete host[n]; } },
		setCssStyles: (s: Record<string, string>) => { Object.assign(host, s); },
	};
	const scroller = { scrollLeft: 0, scrollTop: 0, scrollWidth: 64000, scrollHeight: 48000, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }) };
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const sizer = { style: {} as Record<string, string>, setCssStyles: (s: Record<string, string>) => { Object.assign(text, s); }, getBoundingClientRect: () => ({ left: 0, width: 640 }) };
	Object.assign(o, {
		view: { dom, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => { reads[(sizer.style.transform ?? "") === "" ? "level" : "leaning"]++; return { left: 200, top: 0, width: 300 }; }, children: [] }, posAtCoords: () => null, requestMeasure: vi.fn(), measure: vi.fn() },
		container: { setCssStyles: vi.fn() }, frame: { locked: false }, canvasMode: true, cssScale: 1, dpr: 1.5, fontZoom: 1, scale: 1, pinchScaleNow: 1, zoomFloor: 0.1, pinchRasterScale: 1, pinchRefScale: null,
		pinchStartPan: { x: 0, y: 0 }, pinchBand: { history: [], lastPan: { x: 0, y: 0 } }, pinchAnchor: null, pinchPending: null, pinchRaf: 0, pinchScrollAt: 0, pinchHiddenCanvases: new Map(),
		viewportGeneration: 0, retiring: false, panAnchorHold: null, scrollExpansion: null, hostZoomSupport: true, liveForm: false, viewportLayout: { width: 640, height: 480, baseTransform: "none" },
		getNoteViewportState: () => ({ zoom: o.pinchScaleNow, busy: false, fitAvailable: true }), prepareViewportLayout: () => true, filePath: () => "note.md", panX: () => 0, panY: () => 0,
		panSizer: () => sizer, syncBand: () => "none", firstSettleConsumer: () => false, setViewportScroll: () => {},
		applyViewportBox: (next: number) => {
			const zoom = (o.zoomFormAt as (k: number) => boolean).call(o, next);
			forms.push(zoom ? "zoom" : "transform"); hosts.push(zoom ? "" : (o.hostTransform as (k: number) => string).call(o, next));
		},
	});
	for (const name of ["restorePinchLayers", "retirePanSettle", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "updateExtent", "reanchorPan", "scheduleRepaint", "handleResize"]) o[name] = vi.fn();
	const pinch = (phase: "start" | "move" | "end", ratio: number): void => (o as unknown as InkOverlayPlugin).pinch(phase, ratio, { x: 320, y: 240 });
	const move = (k: number): void => { pinch("move", k); for (const [id, run] of [...frames]) { frames.delete(id); run(0); } };
	const lean = () => {
		const on = sizer.style.transform ?? "", m = /^matrix\(1,([\d.e-]+),0,1,0,(-?[\d.e-]+)\)$/.exec(on), k = o.cssScale as number, r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
		return m ? [r6(Number(m[1]) * k), r6(Number(m[1]) * (350 - 320) / k + Number(m[2]))] : on;
	};
	return { o, pinch, move, forms, reads, carries: () => [hosts.at(-1)!.replace(/scale\(.*/, ""), lean(), text.willChange ?? ""] };
}

describe("the form of a zoom that runs", () => {
	it("is the scale at every zoom, with the editor a hair to the side and the text a hair off level below 100 percent only, and the lift takes both off", () => {
		const rig = makeRig(), seen: unknown[] = [];
		rig.pinch("start", 1);
		for (const k of STOPS) { rig.move(k); seen.push([rig.forms.at(-1), ...rig.carries()]); }
		expect(rig.o.pinchScaleNow, "premise: the zoom ran").toBeCloseTo(0.5, 9);
		expect(seen, "off level by the same on the screen at every zoom, about the middle of the column, and no picture of its own").toEqual(STOPS.map(k => ["transform", k < 1 ? "translate(0.001px, 0px) " : "", k < 1 ? [0.00065, 0] : "", ""]));
		rig.pinch("end", 0.5);
		expect([rig.forms.at(-1), ...rig.carries()]).toEqual(["zoom", "", "", ""]);
	});

	it("never reads a place in the text while that stands off level", () => {
		const rig = makeRig();
		rig.pinch("start", 1);
		for (const k of STOPS) rig.move(k);
		expect(rig.carries()[1], "premise: it stands off level when the last frame is done").toEqual([0.00065, 0]);
		rig.pinch("end", 0.5);
		expect(rig.reads.level, "premise: every frame under 100 percent reads where the text's middle is").toBeGreaterThanOrEqual(STOPS.filter(k => k < 1).length);
		expect(rig.reads.leaning).toBe(0);
	});

	it("puts that hair over the pan on the text and on line numbers that ride beside it, and on nothing else", () => {
		const el = () => ({ style: { transform: "" }, isConnected: true }), text = el(), gutters = el(), page = el(), ink = el(), o = Object.create(InkOverlayPlugin.prototype) as Fields;
		let pan = [30, 12];
		Object.assign(o, { cssScale: 0.5, panX: () => pan[0], panY: () => pan[1], panSizer: () => text, panGuttersEl: gutters, panGuttersMode: { kind: "ride" }, panGuttersWritten: "", regularPage: { el: page }, inkLayer: ink,
			previewInkOffset: 0, liveForm: true, writePaperPan: () => {}, writePageGuidePan: () => {}, releaseWetIfIdle: () => {} });
		const { writeTextPan, writeViewportPan } = o as unknown as InkOverlayPlugin, hair = { by: 0.001, text: 0.02, gutters: -0.3 }, stands = () => [text, gutters, page, ink].map(e => e.style.transform);
		const at = "translate(60px,24px)";
		writeViewportPan.call(o as unknown as InkOverlayPlugin);
		expect(stands(), "the pan").toEqual([at, at, at, at]);
		expect(writeTextPan.call(o as unknown as InkOverlayPlugin, hair), "what the others are given").toBe(at);
		expect([stands(), o.textLeans]).toEqual([[`${at} matrix(1,0.001,0,1,0,0.02)`, `${at} matrix(1,0.001,0,1,0,-0.3)`, at, at], true]);
		writeViewportPan.call(o as unknown as InkOverlayPlugin);
		expect([stands(), o.textLeans], "the next write of the pan").toEqual([[at, at, at, at], false]);
		pan = [0, 0];
		writeTextPan.call(o as unknown as InkOverlayPlugin, hair);
		expect(stands().slice(0, 2), "at a pan of 0").toEqual(["matrix(1,0.001,0,1,0,0.02)", "matrix(1,0.001,0,1,0,-0.3)"]);
		writeTextPan.call(o as unknown as InkOverlayPlugin);
		expect([stands().slice(0, 2), o.panGuttersMode], "off again in a zoom that runs: how the numbers follow is not asked anew").toEqual([["", ""], { kind: "ride" }]);
		o.panGuttersMode = { kind: "counter", translate: "translate(-4px,0px)" };
		writeTextPan.call(o as unknown as InkOverlayPlugin, hair);
		expect(gutters.style.transform, "numbers placed by the theme keep their place").toBe("translate(-4px,0px)");
		o.liveForm = false;
		writeTextPan.call(o as unknown as InkOverlayPlugin);
		expect([stands().slice(0, 2), o.panGuttersMode], "after the zoom").toEqual([["", ""], null]);
	});

	it("takes the browser's hint off the paper while it is live below 100 percent, and the paper has it again above and at the landing", () => {
		const o = Object.create(InkOverlayPlugin.prototype) as Fields, style: Record<string, string> = {};
		Object.assign(o, { previewPaperEl: { style }, previewPaperBox: { top: 0, right: 0, bottom: 0, left: 0 }, previewPaperPitch: 28, previewPaperPhaseX: 0, previewPaperPhaseY: 0,
			previewPaperRide: null, previewPaperInset: "", previewPaperTransform: "", previewPaperSize: "", paperScrollLeft: 0, paperScrollTop: 0, dpr: 1 });
		const at = (k: number, live: boolean) => { Object.assign(o, { pinchScaleNow: k, cssScale: k, liveForm: live }); (o.movePreviewPaper as (x: number, y: number) => void).call(o, 0, 0); return style.willChange ?? ""; };
		expect([at(0.5, true), at(0.1, true), at(1.4, true), at(0.5, true), at(0.5, false)]).toEqual(["auto", "auto", "", "auto", ""]);
		expect(style.transform, "premise: the paper was placed").toContain("translate(");
	});

	function lined(rule: number, dpr: number, font = 16, own: string | null = `${rule}px`) {
		const o = Object.create(InkOverlayPlugin.prototype) as Fields, stops = (at: number) => `rgba(0, 0, 0, 0) ${at}px, rgba(0, 0, 0, 0) ${at + 24 - rule}px, rgb(1, 1, 1) ${at + 24 - rule}px, rgb(1, 1, 1) ${at + 24}px`;
		let image = `repeating-linear-gradient(${stops(4)}), repeating-linear-gradient(to right, ${stops(0)})`, writes = 0;
		const style = { get backgroundImage() { return image; }, set backgroundImage(v: string) { image = v; writes++; } };
		Object.assign(o, { previewPaperEl: { style }, previewPaperBox: { top: 0, right: 0, bottom: 0, left: 0 }, previewPaperPitch: 24, previewPaperPhaseX: 0, previewPaperPhaseY: 4, previewPaperRide: null, previewPaperInset: "",
			previewPaperTransform: "", previewPaperSize: "", paperScrollLeft: 0, paperScrollTop: 0, dpr, paperFontPx: font, paperWritten: new Map<string, string>(own === null ? [] : [["--handwriting-paper-rule", own]]), previewPaperRule: Number.parseFloat(own ?? "") });
		const wide = () => image.split("), ").map(l => { const v = [...l.matchAll(/(-?[\d.]+)px/g)].map(m => Number(m[1])); return [v[0], v[3], Math.round((v[3]! - v[2]!) * 1e4) / 1e4, v[1] === v[2]]; });
		return { o, wide, writes: () => writes, at: (k: number, live = true, x = 0, y = 0) => { Object.assign(o, { pinchScaleNow: k, cssScale: k, liveForm: live }); (o.movePreviewPaper as (x: number, y: number) => void).call(o, x, y); return wide().map(l => l[2]); } };
	}
	const two = (v: number) => [v, v], FLOOR = 1 + 1 / 64, px = (k: number, dpr = 1) => Math.round(FLOOR / (k * dpr) * 1e4) / 1e4;

	it("draws the paper's lines at every zoom as wide as at rest there: never under a device px as shown, from whatever zoom it began at", () => {
		const from100 = lined(1, 1);
		expect([0.9, 0.75, 0.5, 0.25, 0.1, 1, 1.4].map(k => from100.at(k)), "begun at 100, screen scale 1").toEqual([...[0.9, 0.75, 0.5, 0.25, 0.1].map(k => two(px(k))), two(1), two(1)]);
		expect(from100.wide(), "each line ends where it ended, and nothing stands between it and the clear part").toEqual([[4, 28, 1, true], [0, 24, 1, true]]);
		expect([0.75, 0.6].map(k => lined(1, 1.5).at(k)), "screen scale 1.5: from 67 percent down").toEqual([two(1), two(px(0.6, 1.5))]);
		const from75 = lined(FLOOR / 0.75, 1);
		expect([0.5, 0.75].map(k => from75.at(k)), "begun at 75").toEqual([two(px(0.5)), two(px(0.75))]);
		const from50 = lined(FLOOR / 0.5, 1);
		expect([0.5, 0.75, 1, 2].map(k => from50.at(k)), "begun at 50, over 100 too").toEqual([two(px(0.5)), two(px(0.75)), two(1), two(1)]);
		expect(lined(1.5, 1, 24).at(0.75), "text of 24 px has lines of 1.5 px, and they cover a device px there").toEqual(two(1.5));
	});

	it("tells the paper its lines' width once at a zoom, not on a push at it, and gives the width of rest back when the zoom is over", () => {
		const r = lined(1, 1);
		r.at(0.5);
		expect(r.writes(), "the first frame at 50").toBe(1);
		for (let i = 1; i <= 5; i++) r.at(0.5, true, i * 1.3, i * 1.7);
		expect(r.writes(), "five pushes at 50").toBe(1);
		expect([r.at(0.5, false), r.writes()], "the zoom is over").toEqual([two(1), 2]);
	});

	it("draws them so on an iPad and an iPhone too, whose zooms keep the form of rest, and leaves a bounce and a drag there alone", () => {
		const ipad = (rule: number, dpr: number) => { const r = lined(rule, dpr); r.o.liveFormOff = true; return (k: number, zooms: boolean) => { r.o.pinchPreview = zooms; return r.at(k, false); }; };
		const from100 = ipad(1, 2), from30 = ipad(FLOOR / 0.6, 2), phone = ipad(1, 3);
		expect([0.5, 0.33, 0.3, 0.1, 1, 1.4].map(k => from100(k, true)), "an iPad, begun at 100").toEqual([two(1), two(px(0.33, 2)), two(px(0.3, 2)), two(px(0.1, 2)), two(1), two(1)]);
		expect([0.3, 0.33, 0.5, 1.4].map(k => from30(k, true)), "begun at 30").toEqual([two(px(0.3, 2)), two(px(0.33, 2)), two(1), two(1)]);
		expect([0.33, 0.3].map(k => phone(k, true)), "an iPhone, begun at 100").toEqual([two(px(0.33, 3)), two(px(0.3, 3))]);
		expect([from100(0.3, false), ipad(1.5, 2)(0.3, false)], "no fingers zoom: as the paper at rest has them").toEqual([two(1), two(1.5)]);
	});

	it("leaves the lines alone in the first frame of a wheel's click, which is drawn in the form of rest, and where a theme says how wide they are", () => {
		for (const [name, r, live] of [["a wheel's click", lined(1, 1), false], ["a theme's own width", lined(1, 1, 16, null), true], ["a theme's width over the overlay's", lined(3, 1, 16, "1px"), true]] as const) {
			const was = r.wide();
			r.o.pinchPreview = true;
			for (const k of [0.75, FLOOR / 3, 0.2, 1.4]) r.at(k, live);
			expect([r.wide(), r.writes()], name).toEqual([was, 0]);
		}
	});

	it("is the form of rest at every zoom on an iPad and an iPhone, and the editor carries nothing", () => {
		const rig = makeRig(), seen: unknown[] = [];
		rig.o.liveFormOff = true;
		rig.pinch("start", 1);
		for (const k of STOPS) { rig.move(k); seen.push([rig.forms.at(-1), ...rig.carries()]); }
		expect(rig.o.pinchScaleNow, "premise: the zoom ran").toBeCloseTo(0.5, 9);
		expect(seen).toEqual(STOPS.map(k => [k > 1 ? "transform" : "zoom", "", "", ""]));
		rig.pinch("end", 0.5);
		expect([rig.forms.at(-1), ...rig.carries()]).toEqual(["zoom", "", "", ""]);
	});

	it("runs at every zoom on Android and Windows and at none on an iPhone and an iPad, by what the device answers", () => {
		const windows = { ...Platform };
		const live = (device: object) => {
			Object.assign(Platform, device);
			try {
				const rig = makeRig(), seen: unknown[] = [];
				rig.o.liveFormOff = new InkOverlayPlugin({ state: { field: () => undefined } } as never).liveFormOff;
				rig.pinch("start", 1);
				for (const k of STOPS) { rig.move(k); seen.push([Math.round((rig.o.pinchScaleNow as number) * 1e6) / 1e6, rig.o.liveForm]); }
				rig.pinch("end", 0.5);
				return [...seen, rig.o.liveForm];
			} finally { Object.assign(Platform, windows); }
		};
		const all = (on: boolean) => [...STOPS.map(k => [k, on]), false];
		expect(live(android), "the Android stand-in of the render tests").toEqual(all(true));
		expect(live(windows), "Windows").toEqual(all(true));
		expect(live(iphone), "the iPhone stand-in of the render tests").toEqual(all(false));
		expect(live({ ...iphone, isPhone: false, isTablet: true }), "an iPad").toEqual(all(false));
	});
});
