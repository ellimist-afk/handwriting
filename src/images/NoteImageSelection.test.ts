import { afterEach, expect, it, vi } from "vitest";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { SelectionModel } from "../objects/SelectionModel";
import { attachButtonPoint, beginTransform, drawTransformHandles, handlePoints, stepTransform } from "../inline/LassoTransform";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { applyImageChange } from "./NoteImageStore";
import type { InkStroke } from "../ink/Stroke";

const box = { x: 20, y: 30, width: 100, height: 60 };
const image = { id: "a", ...box, z: -1 };
const full = [{x:0,y:0},{x:150,y:0},{x:150,y:130},{x:0,y:130}];
const armed = mouseInkEnabled();
let serial = 0;
afterEach(() => { vi.restoreAllMocks(); setMouseInk(armed); });

function fixture() {
	const path = "pick" + serial++ + ".md";
	const rec = inlineInk.record(path);
	rec.images = [{ ...image }];
	const history: InkOp[] = [];
	vi.spyOn(inlineInk, "save").mockImplementation(() => undefined);
	const o: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype, { lineAnchors: { writable: true } }), {
		selection: new SelectionModel(), view: { hasFocus: true, state: { selection: { main: { empty: true } } } },
		filePath: () => path, lassoActive: true, lassoPts: [...full], dragTotal: null, dragIds: [],
		redrawSelectionUI: vi.fn(), refreshStrip: vi.fn(), lineAnchors: { follow: { generation: 0 }, generation: 0,
			shownOne: (s: InkStroke) => s }, strokesHere: () => rec.strokes,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({x,y}) },
		cssScale: 1, container: { getBoundingClientRect: () => ({ left: 10, top: 10 }) },
		inkInputPanX: () => 5, inkInputPanY: () => 5, damage: { addRect: vi.fn() },
		dispatchInk: (op: InkOp) => history.push(op), dropExtentBuild: vi.fn(), paintedStrokeCount: 0,
		scheduleRepaint: vi.fn(), repaintPath: vi.fn(), frontierCache: { invalidate: vi.fn() },
	});
	return { o, rec, path, history };
}

it("only a loop around the whole image takes it, including a concave bite", () => {
	const { o } = fixture();
	o.lassoUp();
	expect(o.selection.imageIds).toEqual(["a"]);
	for (const loop of [
		full.map(p => ({ x: p.x * 0.6, y: p.y })),
		[full[0]!, {x:50,y:0},{x:50,y:65},{x:60,y:65},{x:60,y:0},...full.slice(1)],
	]) {
		o.lassoActive = true;
		o.lassoPts = loop;
		o.lassoUp();
		expect(o.selection.isEmpty).toBe(true);
	}
});

it("one image shows four hittable corners and Attach without a turn grip", () => {
	const { o } = fixture();
	o.lassoUp();
	expect(o.selectionBounds()).toEqual(box);
	const points = handlePoints(box, 1);
	for (const id of ["nw","ne","sw","se"] as const) expect(o.transformHandleAt(points[id], "pen")).toBe(id);
	expect(o.transformHandleAt(points.rotate, "mouse")).toBeNull();
	expect(o.attachButtonAt(attachButtonPoint(box, 1), "pen")).toBe(true);
	const ctx = { save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
		lineTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(), rect: vi.fn() };
	drawTransformHandles(ctx as unknown as Parameters<typeof drawTransformHandles>[0],
		o.selectionFrame()!.box, o.camera.snapshot, "red");
	expect(ctx.rect).toHaveBeenCalledTimes(4);
	expect(ctx.arc).not.toHaveBeenCalled();
});

it("a plain primary click picks the front image and stops the editor before its caret moves", () => {
	const { o, rec } = fixture();
	setMouseInk(false);
	rec.images!.unshift({ ...image, z: 1, id: "b" });
	o.editorPointerType = "mouse";
	const preventDefault = vi.fn();
	expect(o.handleEditorMouseDown({button:0, clientX:36, clientY:46, preventDefault} as unknown as MouseEvent)).toBe(true);
	expect(preventDefault).toHaveBeenCalledOnce();
	expect(o.selection.imageIds).toEqual(["b"]);
	o.editorPointerType = "mouse";
	expect(o.handleEditorMouseDown({button:0, clientX:0, clientY:0} as MouseEvent)).toBe(false);
	expect(o.selection.isEmpty).toBe(true);
});

for (const [device, button, extra] of [
	["pen",0,{}], ["touch",0,{}], ["mouse",1,{}], ["mouse",2,{}], ["mouse",0,{ctrlKey:true}],
	["mouse",0,{shiftKey:true}], ["mouse",0,{metaKey:true}], ["mouse",0,{altKey:true}], ["armed",0,{}],
] as const) it("passes through " + device + " " + button + " " + Object.keys(extra).join(""), () => {
	const { o } = fixture();
	setMouseInk(device === "armed");
	o.editorPointerType = device === "armed" ? "mouse" : device;
	expect(o.handleEditorMouseDown({ button, clientX:70, clientY:80, ...extra } as MouseEvent)).toBe(false);
	expect(o.selection.isEmpty).toBe(true);
});

for (const action of ["delete","move","nw","ne","se","sw"] as const) {
	it(action + " alone keeps loose ink and undoes and redoes once", () => {
		const { o, rec, path, history } = fixture();
		o.lassoUp();
		expect(o.selection.imageIds).toEqual(["a"]);
		const stroke = { id:"old", width:3, points:[{x:50,y:50,pressure:0.2,t:1}],
			bbox:{x:48,y:48,width:4,height:4} } as InkStroke;
		rec.strokes.push(stroke);
		const bytes = JSON.stringify(rec.strokes);
		if (action === "delete") {
			expect(o.deleteSelectedInk()).toEqual({ kind:"deleted", count:1 });
			expect(rec.images).toEqual([]);
		} else {
			o.dragBox = { box, size:1 };
			o.dragTotal = { dx:12, dy:15 };
			o.dragHistoryIdentity = inlineInk.captureHistoryIdentity(path);
			expect(o.beginLassoSnapshot(rec.strokes)).toBe(true);
			const points = handlePoints(box,1);
			if (action !== "move") {
				const at = points[action], gesture = beginTransform(box, action, at, 1);
				const p = gesture.pivot;
				gesture.accepted = stepTransform(gesture, {x:2*at.x-p.x,y:2*at.y-p.y}, {shift:false,input:"pen"});
				o.spaceSnapshot!.transform = { gesture, input:"pen", r:1 };
			}
			o.commitLiveDrag();
			const end = rec.images![0]!;
			if (action === "move") expect(end).toEqual({...image,x:32,y:45});
			else expect(end).toEqual({...image, x:action.endsWith("w")?0:20, y:action.startsWith("n")?0:30,
				width:200, height:120});
		}
		expect(history).toHaveLength(1);
		const end = structuredClone(rec.images);
		for (const step of [invertInkOp(history[0]!),history[0]!]) {
			if (step.type !== "replace" || !step.images) throw Error("Missing image history");
			expect(applyImageChange(rec, step.images)).toBe(true);
			expect(rec.images).toEqual(step === history[0] ? end : [image]);
			expect(JSON.stringify(rec.strokes)).toBe(bytes);
		}
	});
}

for (const action of ["move", "scale", "stale", "delete"] as const) {
	it(action + " with ink and an image applies to both or neither", () => {
		const { rec, path, o, history } = fixture();
		const stroke = { id: "old", createdAt:1, tool:"pen", color:"#123", width:2,
			points:[{x:50,y:50,pressure:0.2,t:1},{x:60,y:55,pressure:0.7,t:3}],
			bbox:{x:49,y:49,width:12,height:7} } as InkStroke;
		inlineInk.applyAddLive(path,[stroke]);
		Object.assign(o, {
			retakeLineAnchors: vi.fn(), endLiveGestureForHistory: vi.fn(),
			moveLive: (name:string, ids:string[], dx:number, dy:number) => inlineInk.moveStrokes(name,ids,dx,dy),
		});
		Object.assign(o.lineAnchors.follow, { offsetOf: () => undefined });
		Object.assign(o.lineAnchors, { dyOf: () => 0 });
		o.lassoUp();
		expect(o.selection.strokeIds).toEqual(["old"]);
		expect(o.selection.imageIds).toEqual(["a"]);
		expect(o.selectionBounds()).toEqual(box);
		const before = structuredClone(rec.strokes);
		if (action === "delete") {
			o.deleteSelectedInk();
			expect(rec.images).toEqual([]);
			expect(rec.strokes).toEqual([]);
		} else {
			o.dragBox = { box, size:2 };
			o.dragIds = ["old"];
			o.dragTotal = { dx:12, dy:15 };
			o.dragHistoryIdentity = inlineInk.captureHistoryIdentity(path);
			expect(o.beginLassoSnapshot(rec.strokes)).toBe(true);
			if (action === "scale") {
				const gesture = beginTransform(box, "se", handlePoints(box,1).se, 1);
				gesture.accepted = { scale:2, angle:0, pivot:{x:20,y:30} };
				o.spaceSnapshot!.transform = { gesture, input:"pen", r:1 };
			}
			if (action === "stale") rec.images = [{...image, x:45}];
			o.commitLiveDrag();
			if (action === "stale") {
				expect(rec.images).toEqual([{...image, x:45}]);
				expect(rec.strokes).toEqual(before);
				expect(history).toHaveLength(0);
				return;
			}
			const size = action === "scale";
			expect(rec.images).toEqual([size ? {...image,width:200,height:120} : {...image,x:32,y:45}]);
			expect(rec.strokes[0]!.points[0]).toMatchObject(size ? {x:80,y:70} : {x:62,y:65});
			expect(rec.strokes[0]!.width).toBe(size ? 4 : 2);
		}
		expect(history).toHaveLength(1);
		const step = o.stampInkIdentity(history[0]!);
		const end = structuredClone([rec.images,rec.strokes]);
		expect(o.applyInkOp(invertInkOp(step))).toBe(true);
		expect(rec.images).toEqual([image]);
		expect(rec.strokes).toEqual(before);
		expect(o.applyInkOp(step)).toBe(true);
		expect([rec.images,rec.strokes]).toEqual(end);
	});
}
