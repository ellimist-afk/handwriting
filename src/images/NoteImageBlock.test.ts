import { afterEach, expect, it, vi } from "vitest";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { SelectionModel } from "../objects/SelectionModel";
import * as block from "../inline/InkOverlayBlockLasso";
import * as hits from "../blocks/BlockHits";
import * as margin from "../inline/PenOnlyTouch";
import * as focus from "../inline/InlineFocus";
import * as tools from "../inline/TipMode";

afterEach(() => vi.restoreAllMocks());

for (const [name, x, owner] of [
	["over paper", 80, "page"], ["bare paper", 5, "block"],
	["over strip", 20, "page"], ["bare strip", 19, "block"],
	["over widened margin", 120, "page"], ["bare margin", 121, "block"],
] as const) for (const intent of ["ink","erase","lasso","pan"] as const) {
	it(intent + " " + name + " goes to the " + owner, () => {
		const path = "overlap.md";
		const images = [{ id:"a", x:20, y:30, width:100, height:60, z:0 }];
		inlineInk.record(path).images = images;
		const page = () => { throw Error("page"); }, take = () => { throw Error("block"); };
		vi.spyOn(focus, "focusClaimedPenEditor").mockImplementation(vi.fn());
		vi.spyOn(margin, "penOnlyMarginPan").mockReturnValue(intent === "pan");
		vi.spyOn(tools, "penContactIntent").mockReturnValue(intent === "pan" ? "ink" : intent);
		const hit = vi.spyOn(hits, "blockAt").mockImplementation(take);
		const lasso = vi.spyOn(block, "blockLassoDown").mockImplementation(() => intent === "lasso" ? take() : false);
		vi.spyOn(block, "penOnNote").mockImplementation(page);
		const o: InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype), {
			selection: new SelectionModel(), filePath: () => path, viewportGeneration:0, view:{}, canvasMode:false,
			camera:{ screenToWorld:(a:number,b:number) => ({x:a,y:b}) }, frame:{begin:vi.fn(),end:vi.fn()},
			clearSnapPreview:vi.fn(), syncCamera:vi.fn(), recordPenDownState:vi.fn(), concealPenCursor:vi.fn(),
			selectionContactAt:page, router:{ refreshRect:vi.fn() },
		});
		const press = () => o.penDown({x,y:40} as Parameters<typeof o.penDown>[0],
			{pointerType:"pen",clientX:x,clientY:40} as PointerEvent);
		expect(press).toThrow(owner);
		expect(hit).toHaveBeenCalledTimes(owner === "block" && intent !== "lasso" ? 1 : 0);
		if (owner === "page") expect(lasso).not.toHaveBeenCalled();
		expect(inlineInk.images(path)).toEqual(images);
	});
}
