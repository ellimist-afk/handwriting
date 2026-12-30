import { afterEach, it, expect, vi } from "vitest";
import { InlineInkStore } from "../inline/InlineInkStore";
import { SelectionModel } from "../objects/SelectionModel";
import { PageStore } from "../persistence/PageStore";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import { paintImages, mountImages, closeImages } from "./NoteImageLayer";
import { pickImage } from "./NoteImageSelection";
import { previewImages } from "./NoteImageTransform";

const path = "sample.md", image = { id: "a", x: 4, y: 2, width: 100, height: 80, z: 1 };
const cam = { x:0, y:0, zoom:1 };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("a link under the front image gets no following click and the next press is free", () => {
	const ink = new InlineInkStore();
	ink.record(path).images = [image];
	const doc = new EventTarget(), target = { ownerDocument:doc };
	const view = { filePath: () => path, selection: new SelectionModel(), cssScale:1,
		camera: { screenToWorld:(x:number,y:number) => ({x,y}) }, inkInputPanX:()=>0, inkInputPanY:()=>0,
		container: { ownerDocument:doc, getBoundingClientRect:()=>({left:0,top:0}) },
		redrawSelectionUI:vi.fn(), refreshStrip:vi.fn() } as unknown as InkOverlayPlugin;
	const down = () => pickImage(view, ink, { button:0, clientX:12, clientY:20,
		target, preventDefault:vi.fn() } as unknown as MouseEvent);
	const click = () => doc.dispatchEvent(Object.assign(new Event("click", {cancelable:true}), {
		button:0, clientX:12, clientY:20, detail:1, composedPath: () => [target, doc],
	}));
	expect(down()).toBe(true);
	expect(click()).toBe(false);
	expect(click()).toBe(true);
	expect(down()).toBe(true);
	doc.dispatchEvent(new Event("pointerdown"));
	expect(click()).toBe(true);
});

it("a soft resize reuses the displayed bitmap until the crisp paint at lift", async () => {
	vi.useFakeTimers();
	const drawImage = vi.fn(), decode = vi.fn(async () => ({close:vi.fn()}));
	vi.stubGlobal("createImageBitmap",decode);
	const canvas = { width:0, height:0, getContext: () => ({ drawImage }) };
	vi.stubGlobal("createEl", (tag: string) => tag === "canvas" ? canvas : null);
	const frame = { createEl: () => canvas, ownerDocument: { createElement: () => canvas }, style:{zIndex:"0"},
		setCssStyles:vi.fn(), classList:{ add:vi.fn(), remove:vi.fn() }, remove:vi.fn(), replaceChildren:vi.fn() };
	const layer = { createDiv: () => ({createDiv:()=>frame,setAttribute:vi.fn(),remove:vi.fn()}),
		querySelectorAll: () => [frame] } as unknown as HTMLElement;
	const view = { inkLayer:layer, cssWidth:400, cssHeight:300, cssScale:1, dpr:1 } as InkOverlayPlugin;
	const ink = new InlineInkStore(), rec = ink.record(path);
	rec.pageId = "page";
	rec.images = [image];
	const adapter = { exists:vi.fn(async () => true), readBinary:vi.fn(async () => new Uint8Array([5]).buffer) };
	const store = new PageStore({vault:{adapter:adapter as unknown as ConstructorParameters<typeof PageStore>[0]["vault"]["adapter"]}});
	vi.spyOn(store, "resolvePath").mockResolvedValue(".handwriting/page.json");
	mountImages(view,layer,store.app);
	try {
		paintImages(view,ink,path,cam);
		await vi.advanceTimersByTimeAsync(0);
		expect(drawImage).toHaveBeenCalledOnce();
		for (const scale of [1.25,1.5,2]) {
			previewImages(view,ink,path,cam,{before:[image],after:[{...image,width:100*scale,height:80*scale}]});
			await vi.advanceTimersByTimeAsync(0);
			expect(frame.setCssStyles).toHaveBeenLastCalledWith(expect.objectContaining({
				width:100*scale+"px", height:80*scale+"px",
			}));
		}
		expect(adapter.readBinary).toHaveBeenCalledOnce();
		expect(decode).toHaveBeenCalledOnce();
		rec.images = [{...image,width:200,height:160}];
		paintImages(view,ink,path,cam);
		await vi.advanceTimersByTimeAsync(0);
		expect(drawImage).toHaveBeenCalledTimes(2);
		expect(canvas.width).toBe(200);
	} finally { closeImages(view); }
});

it("a corner pull never rounds a thin image to zero at lift", async () => {
	const { projectImages } = await import("./NoteImageTransform");
	const source = { ...image, height: 0.01 };
	const changed = projectImages({before:[source], identity: Symbol()}, 0, 0, {angle:0,scale:0.1,pivot:{x:0,y:0}});
	expect(changed.after[0]!.height).toBeGreaterThan(0);
});
