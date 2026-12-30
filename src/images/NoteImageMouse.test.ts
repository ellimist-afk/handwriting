import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { setPenInk } from "../inline/PenInk";
import { SelectionModel } from "../objects/SelectionModel";
import { attachButtonPoint, handlePoints } from "../inline/LassoTransform";
import { AttachFollow } from "../inline/AttachFollow";
import * as buttons from "../inline/AttachDecoration";
import { hearChromeMouse } from "../inline/ChromeMouse";

const armed = mouseInkEnabled();
const image = { id:"pic", x:60,y:40,width:120,height:80,z:0 };
const body = {x:140,y:80};
let serial = 0;
beforeEach(() => { vi.stubGlobal("MouseEvent",class{constructor(readonly type:string){}}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setMouseInk(armed); setPenInk(true); Platform.isMobileApp=false; });

function mouse() {
	const path="mouse"+serial+++".md", rec=inlineInk.record(path);
	rec.images=[{...image}];
	const win=new EventTarget(), doc=Object.assign(new EventTarget(),{defaultView:win});
	const target={ownerDocument:doc}, inLayer={ownerDocument:doc};
	const o:InkOverlayPlugin=Object.assign(Object.create(InkOverlayPlugin.prototype,{
		lineAnchors:{writable:true},winRef:{value:win},
	}),{
		selection:new SelectionModel(),view:{hasFocus:true,state:{selection:{main:{empty:true}}}},
		filePath:()=>path,lassoActive:false,dragTotal:null,dragIds:[],repaintQueued:true,
		redrawSelectionUI:vi.fn(),refreshStrip:vi.fn(),lineAnchors:{follow:new AttachFollow(),generation:0},
		camera:{snapshot:{x:0,y:0,zoom:1},screenToWorld:(x:number,y:number)=>({x,y})},
		cssScale:1,container:{ownerDocument:doc,getBoundingClientRect:()=>({left:10,top:15}),contains:(n:unknown)=>n===inLayer},
		inkInputPanX:()=>5,inkInputPanY:()=>5,damage:{addRect:vi.fn()},strokesHere:()=>[],
		showLassoCursor:vi.fn(),hideLassoCursor:vi.fn(),updateExtent:vi.fn(),
		dispatchInk:vi.fn(),dropExtentBuild:vi.fn(),paintedStrokeCount:0,
		scheduleRepaint:vi.fn(),repaintPath:vi.fn(),frontierCache:{invalidate:vi.fn()},
	});
	vi.spyOn(inlineInk,"save").mockImplementation(()=>undefined);
	const event=(p:{x:number;y:number})=>({button:0,clientX:p.x+15,clientY:p.y+20,target,preventDefault:vi.fn()});
	const press=(p:{x:number;y:number})=>{
		o.editorPointerType="mouse";
		return o.handleEditorMouseDown(event(p) as unknown as MouseEvent);
	};
	const send=(type:string,p:{x:number;y:number})=>{
		const {target:_,...data}=event(p);
		doc.dispatchEvent(Object.assign(new Event(type),data));
	};
	setMouseInk(false);
	expect(press(body)).toBe(true);
	expect(o.selection.imageIds).toEqual([image.id]);
	send("mouseup",body);
	return {o,rec,press,send,inLayer};
}

function onScroller(o:InkOverlayPlugin){
	const hear=new Map<string,(e:unknown)=>void>(), sent:string[]=[];
	const scrollDOM={clientWidth:800,clientHeight:600,clientLeft:0,addEventListener:(t:string,h:(e:unknown)=>void)=>void hear.set(t,h),removeEventListener:()=>undefined};
	Object.assign(o.view,{scrollDOM,dom:{dispatchEvent:(e:Event)=>void sent.push(e.type)}});
	hearChromeMouse(o);
	const fire=(type:string,at:{x:number;y:number},more:object={})=>{
		const preventDefault=vi.fn(), stopPropagation=vi.fn();
		hear.get(type)!({type,pointerType:"mouse",button:0,clientX:at.x+15,clientY:at.y+20,target:{ownerDocument:o.container!.ownerDocument},preventDefault,stopPropagation,...more});
		return [preventDefault.mock.calls.length>0,stopPropagation.mock.calls.length>0];
	};
	return {fire,sent,scrollDOM};
}

for(const [type,ink,taken] of [["mouse",false,true],["mouse",true,false],["touch",false,false],["pen",false,false]] as const){
	it((taken?"takes":"leaves")+" a "+type+" press on a picture's corner on the scroller, mouse ink "+(ink?"on":"off"),()=>{
		const {o,rec,send}=mouse(), {fire,sent}=onScroller(o);
		setMouseInk(ink);
		const at=handlePoints(image,1).se, to={x:2*at.x-image.x,y:2*at.y-image.y};
		expect(fire("pointerdown",at,{pointerType:type}),"pointerdown [prevented, kept from what lies under]").toEqual([false,taken]);
		expect(rec.images,"the pointerdown alone takes nothing").toEqual([image]);
		expect(fire("mousedown",at,{pointerType:undefined}),"mousedown [prevented, kept from what lies under]").toEqual([taken,taken]);
		expect(sent,"the window hears the press all the same").toEqual(taken?["mousedown"]:[]);
		send("mousemove",to);
		send("mouseup",to);
		expect(rec.images).toEqual([taken?{...image,width:240,height:160}:image]);
	});
}

for(const road of ["text","scroller"] as const) for(const kind of ["pick","body","corner","button","words"] as const){
	it("Keyboard mode with mouse ink on: a press on "+kind+", heard on the "+road+", is the "+(kind==="words"?"text's":"picture's"),()=>{
		const {o,rec,press,send}=mouse(), {fire,sent}=onScroller(o), yes=kind!=="words";
		const toggle=vi.spyOn(buttons,"toggleAttach").mockReturnValue("attached");
		if(kind==="pick") o.selection.clear();
		setMouseInk(true);
		setPenInk(false);
		const at=kind==="corner"?handlePoints(image,1).se:kind==="button"?attachButtonPoint(image,1):yes?body:{x:5,y:5};
		if(road==="text") expect(press(at)).toBe(yes);
		else {
			expect([fire("pointerdown",at)[1],fire("mousedown",at)[1]],"what lies under hears neither press").toEqual([yes,yes]);
			expect(sent).toEqual(yes?["mousedown"]:[]);
		}
		expect(o.selection.imageIds).toEqual(yes||road==="scroller"?[image.id]:[]);
		const to=kind==="corner"?{x:2*at.x-image.x,y:2*at.y-image.y}:kind==="body"?{x:at.x+20,y:at.y+30}:at;
		send("mousemove",to);
		send("mouseup",to);
		expect(rec.images).toEqual([kind==="corner"?{...image,width:240,height:160}:kind==="body"?{...image,x:80,y:70}:image]);
		expect(toggle).toHaveBeenCalledTimes(kind==="button"?1:0);
	});
}

for(const kind of ["button","right bar","left bar"] as const){
	it("a press on the "+kind+" over a picture is not the picture's",()=>{
		const {o,inLayer}=mouse(), {fire,sent,scrollDOM}=onScroller(o);
		o.selection.clear();
		if(kind==="left bar") scrollDOM.clientLeft=15;
		const at=kind==="button"?{target:inLayer}:{target:scrollDOM,offsetX:kind==="left bar"?7:805,offsetY:40};
		expect([fire("pointerdown",body,at),fire("mousedown",body,at),sent],"nothing kept, nothing sent").toEqual([[false,false],[false,false],[]]);
		expect(o.selection.imageIds).toEqual([]);
	});
}

for(const road of ["text","scroller"] as const) for(const kind of ["pick","drag","corner","button","words","phone"] as const){
	it("a press on "+kind+", heard on the "+road+", "+(kind==="words"||kind==="phone"?"leaves":"takes")+" the keys",()=>{
		const {o,press,send}=mouse(), focus=vi.fn(), {fire}=onScroller(o);
		Object.assign(o.view,{hasFocus:false,focus});
		vi.spyOn(buttons,"toggleAttach").mockReturnValue("attached");
		if(kind==="pick") o.selection.clear();
		Platform.isMobileApp=kind==="phone";
		const at=kind==="corner"?handlePoints(image,1).se:kind==="button"?attachButtonPoint(image,1):kind==="words"?{x:5,y:5}:body;
		if(road==="text") press(at);
		else expect([fire("pointerdown",at)[1],fire("mousedown",at)[1]],"what lies under hears neither press").toEqual(kind==="words"?[false,false]:[true,true]);
		expect(focus,"while the button is down").not.toHaveBeenCalled();
		send("mouseup",at);
		expect(o.selection.imageIds,"the picture is picked").toEqual(kind==="words"&&road==="text"?[]:[image.id]);
		expect(focus).toHaveBeenCalledTimes(kind==="words"||kind==="phone"?0:1);
	});
}

it("a press whose lift was never heard gives no keys at the next one's lift",()=>{
	const {o,press,send}=mouse(), focus=vi.fn();
	Object.assign(o.view,{hasFocus:false,focus});
	press(body);
	o.container!.ownerDocument.defaultView!.dispatchEvent(new Event("blur"));
	send("pointerdown",{x:5,y:5});
	send("mouseup",{x:5,y:5});
	expect(focus).not.toHaveBeenCalled();
});

it("a drag ends when the pane shows another note under it",()=>{
	const {o,rec,press,send}=mouse();
	press(body);
	send("mousemove",{x:body.x+5,y:body.y+5});
	const move=vi.spyOn(o,"lassoMove");
	o.filePath=()=>"mouse-other.md";
	send("mousemove",{x:body.x+15,y:body.y+20});
	send("mouseup",{x:body.x+20,y:body.y+30});
	expect(rec.images).toEqual([image]);
	expect(move).not.toHaveBeenCalled();
});

for(const kind of ["corner","body","button","text"] as const) for(const pen of [false,true]){
	it((pen?"armed":"plain")+" mouse on "+kind+" after selecting an image",()=>{
		const {o,rec,press,send}=mouse();
		setMouseInk(pen);
		const at=kind==="corner"?handlePoints(image,1).se:kind==="body"?body:kind==="button"?attachButtonPoint(image,1):{x:5,y:5};
		const toggle=vi.spyOn(buttons,"toggleAttach").mockReturnValue("attached");
		expect(press(at)).toBe(!pen&&kind!=="text");
		const to=kind==="corner"?{x:2*at.x-image.x,y:2*at.y-image.y}:kind==="body"?{x:at.x+20,y:at.y+30}:at;
		send("mousemove",to);
		send("mouseup",to);
		if(pen){
			expect(o.selection.imageIds).toEqual([image.id]);
			expect(rec.images).toEqual([image]);
			expect(toggle).not.toHaveBeenCalled();
		}else if(kind==="corner") expect(rec.images).toEqual([{...image,width:240,height:160}]);
		else if(kind==="body") expect(rec.images).toEqual([{...image,x:80,y:70}]);
		else if(kind==="button") expect(toggle).toHaveBeenCalledOnce();
		else expect(o.selection.isEmpty).toBe(true);
	});
}