import { initEmbedInkAttachments, placeStrokes } from "../inline/EmbedInk";
import { provideImages, forgetImages } from "./NoteImageExport";
import { shownStrokes } from "../inline/EmbedInkLines";
import { projectImages as printedImages, storedRides } from "./NoteImagePrint";
import { automaticRides, lineInstead, imageChips, changeTies, eraseRides } from "./NoteImageAttach";
import { groupChangedHere } from "../inline/InlineInkStorePersist";
import { afterEach, expect, it, vi } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { AttachFollow, shownList } from "../inline/AttachFollow";
import { selectionChips, toggleAttach } from "../inline/AttachDecoration";
import { autoAttachLifted, autoAttachOn, setAutoAttach } from "../inline/AutoAttach";
import { inkEffect, invertInkOp, type InkOp } from "../inline/InkHistory";
import { mapAttachments, targetAt, type AttachmentData, type AttachmentRecord } from "../inline/InkAttachments";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { attachButtonPoint, beginTransform, handlePoints } from "../inline/LassoTransform";
import type { InkStroke } from "../ink/Stroke";
import { pageImages, pickImage } from "./NoteImageSelection";
import { isRide, ties } from "./NoteImageFollow";

import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history as cmHistory, undo, redo } from "@codemirror/commands";
import { LineAnchors, takeAnchor } from "../inline/LineAnchor";
import { InlineInkStore,type InlineInkHost } from "../inline/InlineInkStore";
import { pasteInk, clearInkClipboard } from "../inline/InkClipboard";
import { InlinePenRouter } from "../inline/InlinePenRouter";
import { AttachedLayer } from "../inline/InkOverlayAttachedLayer";
import { committedFloorFor } from "../inline/InkOverlayRegistry";
import { StrokeIndex } from "../ink/StrokeIndex";
import { grabImages, previewImages, projectImages, putImages } from "./NoteImageTransform";
import { mountImages, closeImages } from "./NoteImageLayer";
import { carryRides } from "./NoteImageAttach";
import { applyImageChange, imageOp, insertNoteImages } from "./NoteImageStore";

const a = {id:"imageA",x:10,y:12,width:40,height:60,z:-1};
const b = {...a,id:"imageB",x:40,y:32,z:1};
const text = "first\nsecond";
const line: AttachmentRecord = { v:1,id:"letter",strokeIds:["linked","fellow"],target:targetAt(text,0,5,"range"),
	ref:{x:0,y:0},layout:{width:500,font:16},probe:{id:"linked",x:20,y:40} };
const make = (id:string,x=20,y=40,end=x+5) => ({
	id,createdAt:1,tool:"pen",color:"#112233",width:2,
	points:[{x,y,pressure:0.5,t:0},{x:end,y,pressure:0.4,t:1}],
	bbox:{x:Math.min(x,end)-1,y:y-1,width:Math.abs(x-end)+2,height:2},
} as InkStroke);
const opaque = (raw:Record<string,unknown>):AttachmentData => ({id:String(raw.id),opaque:true,raw});
function ride(dx=0,image=a.id) {
	return opaque({v:3,id:"ride",strokeIds:["s"],target:{kind:"image",image},ref:{x:10,y:12},shown:{dx,dy:0}});
}
function pin() {
	return opaque({v:3,id:"pin",image:a.id,target:line.target,ref:line.ref,layout:line.layout,probe:{id:a.id,x:10,y:12}});
}
let sequence = 0;
const initial = autoAttachOn();
afterEach(() => { setAutoAttach(false); setAutoAttach(initial); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fixture(list:AttachmentData[]=[], images=[a], strokes=[make("s")]) {
	const path = "ties"+sequence+++".md", rec = inlineInk.record(path), history:InkOp[] = [];
	const follow = new AttachFollow();
	rec.images = images.map(i=>({...i}));
	inlineInk.applyAddLive(path,strokes);
	rec.attachments = list;
	follow.setList(list);
	const block = (h:number) => h<24 ? {from:0,to:5,top:0,bottom:24} : {from:6,to:12,top:24,bottom:48};
	vi.spyOn(inlineInk,"save").mockImplementation(()=>undefined);
	const view = {scaleY:1,defaultLineHeight:24,state:{doc:Text.of(text.split("\n")),selection:{main:{empty:true}}},
		dom:{ownerDocument:new EventTarget()},lineBlockAtHeight:block,lineBlockAt:(pos:number)=>block(pos<6?0:24),coordsAtPos:()=>null,
		requestMeasure:({read,write}:{read:()=>unknown;write:(m:unknown)=>void})=>write(read())};
	const o:InkOverlayPlugin = Object.assign(Object.create(InkOverlayPlugin.prototype,{lineAnchors:{writable:true}}),{
		view,selection:new SelectionModel(),filePath:()=>path,fontZoom:1,cssScale:1,
		lineAnchors:{sig:{width:500,fontPx:16},follow,shownOne:(s:InkStroke)=>follow.shown(s)??s,
			shownOf:(s:InkStroke)=>follow.shown(s)??s,dyOf:()=>0},
		camera:{snapshot:{x:0,y:0,zoom:1},screenToWorld:(x:number,y:number)=>({x,y})},
		attachAt:vi.fn(),pinchHeld:()=>false,followRefAt:(from:number)=>({x:0,y:from<6?0:24}),
		redrawSelectionUI:vi.fn(),refreshStrip:vi.fn(),damage:{addRect:vi.fn()},dropExtentBuild:vi.fn(),
		scheduleRepaint:vi.fn(),requestFollowMeasure:vi.fn(),repaintPath:vi.fn(),frontierCache:{invalidate:vi.fn()},
		retakeLineAnchors:vi.fn(),endLiveGestureForHistory:vi.fn(),lineAnchorsMoved:vi.fn(),
		moveLive:(p:string,ids:string[],x:number,y:number)=>inlineInk.moveStrokes(p,ids,x,y),
		dispatchInk:(op:InkOp)=>history.push(o.stampInkIdentity(op)),
	});
	o.selection.selectExactly(["s"],[a.id]);
	const records = () => inlineInk.attachments(path);
	const raw = () => records().flatMap(r=>"opaque" in r ? [r.raw] : []);
	const press = async () => { const result = toggleAttach(o,records()); await Promise.resolve(); return result; };
	const shown = () => { follow.setList(records()); return follow.shown(rec.strokes[0]!)??rec.strokes[0]!; };
	const move = (withInk:boolean,scale=false) => {
		o.selection.selectExactly(withInk?["s"]:[],[a.id]);
		const box = o.selectionBounds()!;
		o.dragBox={box,size:o.selection.size};
		o.dragIds=[...o.selection.strokeIds];
		o.dragTotal={dx:20,dy:0};
		o.dragHistoryIdentity=inlineInk.captureHistoryIdentity(path);
		expect(o.beginLassoSnapshot(rec.strokes.map(s=>follow.shown(s)??s))).toBe(true);
		if(scale){
			const gesture=beginTransform(box,"nw",handlePoints(box,1).nw,1);
			gesture.accepted={scale:0.5,angle:0,pivot:{x:box.x+box.width,y:box.y+box.height}};
			o.spaceSnapshot!.transform={gesture,input:"pen",r:1};
		}
		o.commitLiveDrag();
	};
	const reopen = () => {
		const page={...emptyPage("page"),images:[...inlineInk.images(path)],attachments:[...records()],strokes:rec.strokes};
		const data=parsePage(serializePage(page),"page").data;
		const f=new AttachFollow();
		f.setList(data.attachments??[]);
		return {data,f};
	};
	return {o,path,rec,history,follow,records,raw,press,shown,move,reopen};
}

it("P4-19 one press pins the image beside only line ink and leaves the group intact",async()=>{
	const f=fixture([structuredClone(line)],[a],[make("linked"),make("fellow")]);
	f.o.selection.selectExactly(["linked"],[a.id]);
	const bytes=JSON.stringify(line);
	expect(await f.press()).toBe("attached");
	expect(f.raw()).toEqual([expect.objectContaining({v:3,image:a.id,target:expect.objectContaining({from:0})})]);
	expect(JSON.stringify(f.records()[0])).toBe(bytes);
	expect(await f.press()).toBe("detached");
	expect(JSON.stringify(f.records())).toBe("["+bytes+"]");
});

it("P4-19 a mixed press takes loose ink only and preserves the line group through release",async()=>{
	const f=fixture([structuredClone(line)],[a],[make("s"),make("linked"),make("fellow")]);
	f.o.selection.selectExactly(["s","linked"],[a.id]);
	const bytes=JSON.stringify(line), ink=JSON.stringify(f.rec.strokes);
	expect(await f.press()).toBe("attached");
	expect(f.raw().flatMap(r=>r.strokeIds??[])).toEqual(["s"]);
	expect(JSON.stringify(f.records()[0])).toBe(bytes);
	expect(await f.press()).toBe("detached");
	expect(JSON.stringify(f.records())).toBe("["+bytes+"]");
	expect(JSON.stringify(f.rec.strokes)).toBe(ink);
});

it("a single image takes distant ink and survives an actual page round trip",async()=>{
	const f=fixture([],[a],[make("s",280)]);
	expect(await f.press()).toBe("attached");
	const {data}=f.reopen();
	expect(f.records()).toHaveLength(2);
	expect(data.attachments).toEqual(f.records());
	expect(data.images).toEqual([a]);
	expect(f.raw()).toContainEqual(expect.objectContaining({v:3,strokeIds:["s"],target:{kind:"image",image:a.id}}));
	expect(f.history).toHaveLength(1);
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
	expect(f.records()).toEqual([]);
	expect(f.o.applyInkOp(f.history[0]!)).toBe(true);
	expect(f.records()).toEqual(data.attachments);
});

it("several images pin at their own top and take first point then front touch",async()=>{
	const f=fixture([],[a,b],[make("s",20,40,90),make("cross",0,40,90),make("far",180)]);
	f.o.selection.selectExactly(["s","cross","far"],[a.id,b.id]);
	expect(await f.press()).toBe("attached");
	const by=(id:string)=>f.raw().find(t=>t.image===id);
	expect(by(a.id)?.target).toMatchObject({from:0});
	expect(by(b.id)?.target).toMatchObject({from:6});
	expect(f.raw().filter(t=>t.strokeIds).map(t=>[t.strokeIds,t.target])).toEqual([
		[["s"],{kind:"image",image:a.id}],[["cross"],{kind:"image",image:b.id}]]);
	expect(f.history).toHaveLength(1);
});

function places(f: ReturnType<typeof fixture>) {
	f.o.lineAnchors.follow.setList(f.records());
	return f.rec.strokes.map(s => [s.id, f.o.lineAnchors.shownOne(s)!.points.map(p => [p.x, p.y])]);
}
const riders = (f: ReturnType<typeof fixture>) =>
	ties(f.records()).flatMap(t => isRide(t) ? t.strokeIds.map(id => [id, t.target.image]) : []).sort();
const pickOnly = (f: ReturnType<typeof fixture>, ...ids: string[]) => f.o.selection.selectExactly([], ids);

for (const z of [0, -1]) {
	it("Attach on a picture " + (z < 0 ? "behind the text" : "in front") + " takes the loose ink that touches it, in one step", async () => {
		const f = fixture([], [{ ...a, z }], [make("on", 20, 40, 90), make("crosses", 0, 40, 90), make("away", 200), make("short", 0, 40, 7)]);
		pickOnly(f, a.id);
		const was = places(f), bytes = JSON.stringify(f.rec.strokes);
		expect(await f.press()).toBe("attached");
		expect(riders(f)).toEqual([["crosses", a.id], ["on", a.id]]);
		expect(places(f)).toEqual(was);
		expect(f.history).toHaveLength(1);
		const { data } = f.reopen();
		expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
		expect(f.records()).toEqual([]);
		expect(places(f)).toEqual(was);
		expect(f.o.applyInkOp(f.history[0]!)).toBe(true);
		expect(riders(f)).toEqual([["crosses", a.id], ["on", a.id]]);
		expect(places(f)).toEqual(was);
		expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
		const again = fixture(data.attachments, data.images, data.strokes);
		expect(places(again)).toEqual(was);
		again.move(false);
		expect(places(again)).toEqual([["on", [[40, 40], [110, 40]]], ["crosses", [[20, 40], [110, 40]]], ...was.slice(2)]);
	});
}

it("Attach on a picture leaves ink tied to a line with its line", async () => {
	const f = fixture([structuredClone(line)], [a], [make("s"), make("linked"), make("fellow")]);
	pickOnly(f, a.id);
	expect(await f.press()).toBe("attached");
	expect(riders(f)).toEqual([["s", a.id]]);
	expect(JSON.stringify(f.records()[0])).toBe(JSON.stringify(line));
});

it("Attach on a picture leaves another picture's ink on that picture", async () => {
	const theirs = ride(0, b.id), f = fixture([theirs], [a, b], [make("s"), make("free", 22)]);
	pickOnly(f, a.id);
	const was = places(f);
	expect(await f.press()).toBe("attached");
	expect(riders(f)).toEqual([["free", a.id], ["s", b.id]]);
	expect(f.records()).toContain(theirs);
	expect(places(f)).toEqual(was);
});

it("loose ink that belongs to a second picture goes to nobody while only the first one is picked", async () => {
	const first = [["s", a.id]], second = [["both", b.id], ["from", b.id], ["under", b.id]];
	for (const [picked, taken] of [[[a.id], first], [[b.id], second], [[a.id, b.id], [...first, ...second].sort()]] as const) {
		const f = fixture([], [a, b], [make("s"), make("under", 45, 50), make("from", 60, 40, 20), make("both", 0, 40, 110)]);
		pickOnly(f, ...picked);
		expect(await f.press()).toBe("attached");
		expect(riders(f), picked.join()).toEqual(taken);
	}
});

const lineSig = { width: 500, fontPx: 16, charWidth: 8 };
const twoLines = (top: number, closed = false) => ({ lines: 2, lineTop: (n: number) => n === 1 ? 0 : top, pxPerWorld: 1,
	lineText: (n: number) => n === 1 ? "first" : "second", hidden: (n: number) => closed && n === 2 });
function onLines(f: ReturnType<typeof fixture>, layout: () => ReturnType<typeof twoLines>) {
	const live = new LineAnchors(layout);
	live.sig = lineSig;
	Object.assign(f.o, { lineAnchors: live, lineLayout: layout });
	return live;
}
const onSecond = (s: InkStroke, top: number) => {
	s.lineAnchor = takeAnchor(s, twoLines(top), lineSig)!;
	return s;
};

it("Attach on a picture goes by where line ink is shown, and leaves it there", async () => {
	const f = fixture([], [a], [onSecond(make("came", 20, 80), 24), onSecond(make("left", 20, 30), 24)]);
	onLines(f, () => twoLines(4));
	pickOnly(f, a.id);
	const was = places(f), bytes = JSON.stringify(f.rec.strokes);
	expect(was, "premise: twenty higher than stored").toEqual([["came", [[20, 60], [25, 60]]], ["left", [[20, 10], [25, 10]]]]);
	expect(await f.press()).toBe("attached");
	expect(riders(f)).toEqual([["came", a.id]]);
	expect(places(f)).toEqual(was);
	for (const op of [invertInkOp(f.history[0]!), f.history[0]!]) {
		expect(f.o.applyInkOp(op)).toBe(true);
		expect(places(f)).toEqual(was);
	}
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
	const { data } = f.reopen(), again = fixture(data.attachments, data.images, data.strokes);
	onLines(again, () => twoLines(44));
	expect(places(again)[0]).toEqual(was[0]);
});

for (const [name, down, seen] of [["shown up at the heading", 0, 16], ["too far down to be shown there", 200000, 200040]] as const) {
	it("Attach on a picture leaves ink in a closed section alone, " + name, async () => {
		const y = 40 + down, top = 24 + down;
		const f = fixture([ride(1, "")], [{ ...a, y: a.y + down }], [onSecond(make("s", 20, y), top), onSecond(make("inside", 20, y), top), make("free", 22, y)]);
		let closed = true;
		const live = onLines(f, () => closed ? twoLines(0, true) : twoLines(top));
		pickOnly(f, a.id);
		const was = places(f);
		expect(was[1], "premise: on the picture").toEqual(["inside", [[20, seen], [25, seen]]]);
		expect(await f.press()).toBe("attached");
		expect(riders(f), "released ink has a place of its own").toEqual([["free", a.id], ["s", a.id]]);
		expect(places(f)).toEqual(was);
		closed = false;
		live.layoutChanged(f.path, f.rec.strokes);
		expect(places(f)[1], "the section opened again").toEqual(["inside", [[20, y], [25, y]]]);
	});
}

it("Attach on a picture leaves ink on the first line of a closed section alone right after a line is typed higher up", async () => {
	const before = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
	const changes = ChangeSet.of({ from: before.line(1).to, insert: "\n" }, before.length), after = changes.apply(before);
	const closedAt = (doc: Text, from: number) => ({ lines: doc.lines, pxPerWorld: 1, lineText: (n: number) => doc.line(n).text,
		lineTop: (n: number) => 40 * (n < from ? n - 1 : n < from + 3 ? from - 2 : n - 4), hidden: (n: number) => n >= from && n < from + 3 });
	let layout = closedAt(before, 99);
	const inside = make("inside", 20, 365), f = fixture([], [{ ...a, y: 320 }], [inside, make("free", 22, 350)]);
	const live = new LineAnchors(() => layout), strokes = inlineInk.strokes(f.path);
	live.setSignature(lineSig);
	live.drawn(1, 20);
	live.drawn(1, 20, true, true);
	live.anchorNew(f.path, inside);
	live.tracks(f.path, strokes);
	layout = closedAt(before, 10);
	live.layoutChanged(f.path, strokes);
	live.drawn(1, 20);
	live.drawn(1, 20, true, true);
	live.strokesFor(f.path, strokes);
	layout = closedAt(after, 11);
	live.docChanged(f.path, strokes, before, changes, after);
	Object.assign(f.o, { lineAnchors: live, lineLayout: () => layout });
	expect([live.pendingShifts > 0, inside.lineAnchor?.line, live.shownOne(inside)?.points[0]?.y], "premise: the typed line is still to come to the ink, shown on the picture").toEqual([true, 10, 325]);
	pickOnly(f, a.id);
	expect(await f.press()).toBe("attached");
	expect(riders(f)).toEqual([["free", a.id]]);
});

it("Attach on a picture takes ink a picture let go, at the place it is shown", async () => {
	const f = fixture([ride(20, "")], [{ ...a, x: 30 }]);
	pickOnly(f, a.id);
	const was = places(f);
	expect(was, "premise: stored beside the picture, shown on it").toEqual([["s", [[40, 40], [45, 40]]]]);
	expect(await f.press()).toBe("attached");
	expect(riders(f)).toEqual([["s", a.id]]);
	expect(places(f)).toEqual(was);
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
	expect(riders(f)).toEqual([["s", ""]]);
	expect(places(f)).toEqual(was);

	const off = fixture([ride(200, "")]);
	pickOnly(off, a.id);
	expect(await off.press()).toBe("attached");
	expect(riders(off), "stored on the picture, shown beside it").toEqual([["s", ""]]);
});

it("Detach with only the picture picked keeps its ink on it, and the next Attach takes the new ink too", async () => {
	const f = fixture([], [a], [make("s")]);
	pickOnly(f, a.id);
	expect(await f.press()).toBe("attached");
	expect(await f.press()).toBe("detached");
	expect(riders(f)).toEqual([["s", a.id]]);
	inlineInk.applyAddLive(f.path, [make("new", 24)]);
	const was = places(f);
	expect(await f.press()).toBe("attached");
	expect(riders(f)).toEqual([["new", a.id], ["s", a.id]]);
	expect(places(f)).toEqual(was);
});

it("a late line read never takes a different selection",async()=>{
	const f=fixture();
	let apply=()=>{};
	f.o.view.requestMeasure=(({read,write}:{read:()=>unknown;write:(arg:unknown)=>void})=>{apply=()=>write(read());}) as typeof f.o.view.requestMeasure;
	expect(f.o.attachSelected()).toBe(true);
	f.o.selection.clear();
	apply();
	await Promise.resolve();
	expect(f.records()).toEqual([]);
});

it("a line read carries the image and rider by one correction and maps its range",()=>{
	const f=fixture([pin(),ride()]);
	f.follow.measure({inView:()=>true,refAt:()=>({x:3,y:20}),blockTop:()=>20});
	expect(pageImages(f.o,inlineInk)[0]).toMatchObject({x:13,y:32});
	expect(f.shown().points[0]).toMatchObject({x:23,y:60});
	const mapped=mapAttachments([...shownList(f.follow,f.records())],ChangeSet.of({from:0,insert:"new\n"},text.length));
	expect(mapped).toContainEqual(expect.objectContaining({raw:expect.objectContaining({
		target:expect.objectContaining({from:4}),shown:{dx:3,dy:20}})}));
});

it("a released ride keeps the twenty pixel shift after reopen and undo",async()=>{
	const f=fixture([ride(20)],[{...a,x:30}]);
	const bytes=JSON.stringify(f.rec.strokes);
	expect(await f.press()).toBe("detached");
	expect(f.raw()[0]).toMatchObject({id:"ride",target:{kind:"image",image:""},shown:{dx:20,dy:0}});
	expect(f.shown().points[0]!.x).toBe(40);
	const {f:again,data}=f.reopen();
	expect(again.shown(data.strokes[0]!)?.points[0]!.x).toBe(40);
	expect(f.history).toHaveLength(1);
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
	expect(f.raw()[0]?.target).toEqual({kind:"image",image:a.id});
	expect(f.o.applyInkOp(f.history[0]!)).toBe(true);
	f.move(false);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
});

it("a zero offset releases without a spare record",async()=>{
	const f=fixture([ride()]);
	expect(await f.press()).toBe("detached");
	expect(f.records()).toEqual([]);
});

it("the empty image id cannot own detached ink or a board card",()=>{
	const card=opaque({v:2,id:"card",strokeIds:["other"],target:{kind:"card",card:a.id},ref:{x:0,y:0}});
	const f=fixture([card,ride(20,"")],[{...a,id:"",x:400}]);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(f.follow.offsetOf("other")).toBeUndefined();
	expect(f.records()[0]).toBe(card);
});

for(const scale of [false,true]) for(const joint of [false,true]){
	it((scale?"resize":"drag")+(joint?" with selected rider":" of image alone")+" has one offset and one inverse",()=>{
		const f=fixture([ride()]);
		const bytes=JSON.stringify(f.rec.strokes);
		f.move(joint,scale);
		expect(f.rec.images![0]!.x).toBe(30);
		expect(f.shown().points[0]!.x).toBe(scale&&joint?35:40);
		expect(f.shown().width).toBe(scale&&joint?1:2);
		if(!joint) expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
		expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
		expect(f.shown().points[0]!.x).toBe(20);
		expect(f.rec.images).toEqual([a]);
	});
}

it("a moved image leaves the rider at its last position after delete and reload",()=>{
	const f=fixture([ride()]);
	const bytes=JSON.stringify(f.rec.strokes);
	f.move(false);
	f.o.deleteSelectedInk();
	const {data,f:again}=f.reopen();
	expect(data.images).toEqual([]);
	expect(again.shown(data.strokes[0]!)?.points[0]!.x).toBe(40);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
	expect(f.o.applyInkOp(invertInkOp(f.history[1]!))).toBe(true);
	expect(f.shown().points[0]!.x).toBe(40);
});

for(const [x,y,end,owner] of [[20,40,100,a.id],[0,40,110,b.id],[44,45,50,b.id],[0,32,40,b.id],[0,33,7,null]] as const){
	it("on lift from "+x+" across "+end+" chooses "+owner,()=>{
		const s=make("s",x,y,end),f=fixture([],[a,b],[s]);
		vi.stubGlobal("window",globalThis);
		setAutoAttach(true);
		autoAttachLifted(f.o,f.path,[s]);
		expect(f.raw().map(t=>t.target)).toEqual(owner?[{kind:"image",image:owner}]:[]);
		expect(f.history).toEqual([]);
	});
}
it("a plain mouse presses Attach under the image and makes a real pin",async()=>{
	const f=fixture([], [{...a,z:0}], []);
	const o=f.o, doc=Object.assign(new EventTarget(),{defaultView:new EventTarget()});
	Object.assign(o.view,{hasFocus:true});
	Object.assign(o,{container:{ownerDocument:doc,getBoundingClientRect:()=>({left:0,top:0})},
		inkInputPanX:()=>0,inkInputPanY:()=>0,hideLassoCursor:vi.fn(),showLassoCursor:vi.fn(),updateExtent:vi.fn()});
	o.selection.clear();
	const mouse=mouseInkEnabled();
	setMouseInk(false);
	try {
		for (const p of [{x:25,y:42},attachButtonPoint(a,1)]) {
			o.editorPointerType="mouse";
			const event={button:0,clientX:p.x,clientY:p.y,preventDefault:vi.fn()};
			expect(o.handleEditorMouseDown(event as unknown as MouseEvent)).toBe(true);
			doc.dispatchEvent(Object.assign(new Event("mouseup"),event));
		}
		await Promise.resolve();
		expect(f.raw()).toEqual([expect.objectContaining({v:3,image:a.id})]);
	} finally { setMouseInk(mouse); }
});

it("a plain mouse click picks a picture in front and leaves a picture behind the text to the text",()=>{
	for (const [z,picked] of [[0,true],[-1,false]] as const) {
		const f=fixture([], [{...a,z}], []);
		const o=f.o, doc=Object.assign(new EventTarget(),{defaultView:new EventTarget()});
		Object.assign(o,{container:{ownerDocument:doc,getBoundingClientRect:()=>({left:0,top:0})},
			inkInputPanX:()=>0,inkInputPanY:()=>0,hideLassoCursor:vi.fn(),showLassoCursor:vi.fn(),updateExtent:vi.fn()});
		o.selection.clear();
		const event={button:0,clientX:25,clientY:42,preventDefault:vi.fn()};
		expect(pickImage(o,inlineInk,event as unknown as MouseEvent),"depth "+z).toBe(picked);
		expect(event.preventDefault.mock.calls.length,"depth "+z).toBe(picked?1:0);
		expect(o.selection.imageIds,"depth "+z).toEqual(picked?[a.id]:[]);
	}
});

it("a later line Attach replaces a detached offset without moving the path",async()=>{
	const f=fixture([ride(20,"")],[a]);
	f.o.selection.selectExactly(["s"]);
	Object.assign(f.o,{attachAt:InkOverlayPlugin.prototype.attachAt});
	Object.assign(f.o.view,{lineBlockAt:()=>({top:0})});
	expect(await f.press()).toBe("attached");
	expect(f.raw()).toEqual([]);
	expect(f.records()).toHaveLength(1);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(f.history).toHaveLength(1);
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(f.raw()).toHaveLength(1);
});

it("an image Attach replaces a detached offset once and keeps the stroke points",async()=>{
	const f=fixture([ride(20,"")],[a]);
	const bytes=JSON.stringify(f.rec.strokes);
	expect(await f.press()).toBe("attached");
	expect(f.raw().filter(t=>t.strokeIds)).toHaveLength(1);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
});

it("a rider follows every preview sample at its own width without a store edit",async()=>{
	const {previewImages,projectImages,grabImages}=await import("./NoteImageTransform");
	const f=fixture([ride()]);
	f.o.selection.selectExactly([],[a.id]);
	const grab=grabImages(f.o,inlineInk)!;
	Object.assign(f.o,{spaceSnapshot:{kind:"lasso",images:grab,ids:new Set<string>()}});
	const drawn:number[]=[];
	f.o.paintAttached=()=>{
		const g=f.o.attachedGroups(f.path)[0]!;
		drawn.push(g.shown()[0]!.points[0]!.x);
		expect(g.shown()[0]!.width).toBe(2);
	};
	Object.assign(f.o.lineAnchors,{freeFor:()=>({members:new Map([["ride",f.rec.strokes]])})});
	for(const dx of [1,7,17,20]){
		previewImages(f.o,inlineInk,f.path,f.o.camera.snapshot,projectImages(grab,dx,0),grab);
	}
	expect(drawn).toEqual([21,27,37,40]);
	expect(f.rec.images).toEqual([a]);
	expect(f.rec.strokes[0]!.points[0]!.x).toBe(20);
});

it("off by default and off again let new ink stay loose",()=>{
	const f=fixture();
	expect(autoAttachOn()).toBe(false);
	setAutoAttach(true);
	setAutoAttach(false);
	autoAttachLifted(f.o,f.path,f.rec.strokes);
	expect(f.records()).toEqual([]);
});

function measuredPair(stamped: boolean) {
	const offset = {dx:3,dy:20};
	const list = [pin(), ride()].map(r => {
		if (!("opaque" in r)) throw Error();
		const raw = {...r.raw};
		if (stamped) raw.shown = offset;
		else delete raw.shown;
		return opaque(raw);
	});
	const f = fixture(list);
	const ref = () => ({x:3,y:20});
	f.o.followRefAt = ref;
	const read = (follow: AttachFollow) => {
		follow.setList(f.records());
		follow.measure({inView:()=>true,refAt:ref,blockTop:()=>20});
	};
	read(f.follow);
	f.o.selection.selectExactly([], [a.id]);
	return {f,read};
}

for (const stamped of [false,true]) {
	const state = stamped ? "kept" : "fresh";
	for (const action of ["detach","attach","drag"]) {
		it(state+" line reading preserves an unselected rider on "+action,async()=>{
			const {f}=measuredPair(stamped);
			const before=JSON.stringify(f.rec.strokes);
			const origin=pageImages(f.o,inlineInk)[0]!;
			expect(f.shown().points[0]).toMatchObject({x:23,y:60});
			if (action==="detach") expect(f.o.detachSelected()).toBe(true);
			if (action==="attach") {
				expect(f.o.attachSelected()).toBe(true);
				await Promise.resolve();
				await Promise.resolve();
			}
			if (action==="drag") f.move(false);
			const dx=action==="drag"?20:0;
			expect(pageImages(f.o,inlineInk)[0]).toMatchObject({x:origin.x+dx,y:origin.y});
			expect(f.shown().points[0]).toMatchObject({x:23+dx,y:60});
			const copy=f.reopen();
			expect((copy.f.shown(copy.data.strokes[0]!)??copy.data.strokes[0]!).points[0]).toMatchObject({x:23+dx,y:60});
			expect(f.history).toHaveLength(1);
			expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
			expect(pageImages(f.o,inlineInk)[0]).toMatchObject({x:origin.x,y:origin.y});
			expect(f.shown().points[0]).toMatchObject({x:23,y:60});
			expect(JSON.stringify(f.rec.strokes)).toBe(before);
		});
	}
}

it("a second pane keeps the first pane's rider after a line release",()=>{
	const {f,read}=measuredPair(false);
	const other=new AttachFollow();
	const pane: InkOverlayPlugin = Object.create(f.o,{lineAnchors:{value:{follow:other}}});
	read(other);
	const before=pageImages(pane,inlineInk)[0];
	expect(other.shown(f.rec.strokes[0]!)?.points[0]).toMatchObject({x:23,y:60});
	expect(f.o.detachSelected()).toBe(true);
	expect(pageImages(pane,inlineInk)[0]).toEqual(before);
	expect(other.shown(f.rec.strokes[0]!)?.points[0]).toMatchObject({x:23,y:60});
});

for (const stamped of [false,true]) {
	it("auto attach keeps new ink at lift with a "+(stamped?"kept":"fresh")+" line reading",()=>{
		const record=pin();
		if ("opaque" in record && stamped) record.raw.shown={dx:3,dy:20};
		const s=make("s",20,40), f=fixture([record],[a],[s]);
		const read=()=>f.follow.measure({inView:()=>true,refAt:()=>({x:3,y:20}),blockTop:()=>20});
		read();
		expect(pageImages(f.o,inlineInk)[0]).toMatchObject({x:13,y:32});
		const drawn=f.shown().points.map(p=>({...p}));
		vi.stubGlobal("window",globalThis);
		setAutoAttach(true);
		autoAttachLifted(f.o,f.path,[s]);
		f.follow.setList(f.records());
		read();
		expect(f.raw().filter(t=>t.strokeIds)).toHaveLength(1);
		expect(f.shown().points).toEqual(drawn);
		expect(s.points).toEqual(drawn);
		expect(pageImages(f.o,inlineInk)[0]).toMatchObject({x:13,y:32});
		const reopened=f.reopen();
		expect((reopened.f.shown(reopened.data.strokes[0]!)??reopened.data.strokes[0]!).points[0]).toMatchObject({x:20,y:40});
	});
}

it("P4-01 restores the displayed pin and ink immediately on undo, redo and the next drag",()=>{
	const {f}=measuredPair(false);
	const bytes=JSON.stringify(f.rec.strokes);
	expect(f.o.detachSelected()).toBe(true);
	const step=f.history[0]!;
	for(const op of [invertInkOp(step),step,invertInkOp(step)]){
		expect(f.o.applyInkOp(op)).toBe(true);
		expect(f.shown().points[0]).toMatchObject({x:23,y:60});
		expect(pageImages(f.o,inlineInk)[0]).toMatchObject({x:13,y:32});
	}
	f.move(false);
	expect(f.shown().points[0]).toMatchObject({x:43,y:60});
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
});

it("P4-03 carries an unread pin and ride through the same offscreen edit",()=>{
	const f=fixture([ride(),pin()]);
	const peer=new AttachFollow();
	peer.setList(f.records());
	peer.measure({inView:()=>false,refAt:()=>null,blockTop:()=>0});
	const mapped=peer.docChanged(ChangeSet.of({from:0,insert:"extra\n"},text.length),()=>20,1);
	f.rec.attachments=[...mapped];
	expect(peer.groupOffset("pin")).toBeNull();
	expect(pageImages(f.o,inlineInk)[0]?.y).toBe(32);
	expect(peer.exported(f.rec.strokes[0]!).points[0]!.y).toBe(60);
	peer.measure({inView:()=>true,refAt:()=>({x:0,y:20}),blockTop:()=>20});
	expect(peer.shown(f.rec.strokes[0]!)?.points[0]!.y).toBe(60);
	const copy=f.reopen();
	expect(copy.f.exported(copy.data.strokes[0]!).points[0]!.y).toBe(60);
});

it("P4-04 carries selected ink by the image alone in both history directions",()=>{
	const f=fixture([ride()]), bytes=JSON.stringify(f.rec.strokes);
	f.move(true);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
	expect(f.shown().points[0]!.x).toBe(40);
	const step=f.history[0]!;
	expect(f.o.applyInkOp(invertInkOp(step))).toBe(true);
	expect(f.shown().points[0]!.x).toBe(20);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
	expect(f.o.applyInkOp(step)).toBe(true);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
});

it("P4-08 a fractional release stays exact in the next preview, drop and delete",()=>{
	const f=fixture([pin(),ride()]);
	f.follow.measure({inView:()=>true,refAt:()=>({x:0,y:20.125}),blockTop:()=>20.125});
	f.o.selection.selectExactly([],[a.id]);
	expect(f.o.detachSelected()).toBe(true);
	expect(pageImages(f.o,inlineInk)[0]?.y).toBe(32.125);
	const g=grabImages(f.o,inlineInk)!;
	f.o.paintAttached=vi.fn();
	for(const dx of [0,4,20]){
		previewImages(f.o,inlineInk,f.path,f.o.camera.snapshot,projectImages(g,dx,0),g);
		expect(g.rides?.get("ride")).toEqual({dx,dy:20.125});
	}
	f.move(false);
	expect(f.shown().points[0]).toMatchObject({x:40,y:60.125});
	f.o.deleteSelectedInk();
	expect(f.shown().points[0]).toMatchObject({x:40,y:60.125});
	const copy=f.reopen();
	expect(copy.f.exported(copy.data.strokes[0]!).points[0]!.y).toBe(60.125);
});

it("P4-08 preserves fractional image origins and the path of the rider on disk",()=>{
	const image={...a,x:10.375,y:32.125,width:40.125,height:60.125};
	const t=opaque({v:3,id:"r",strokeIds:["s"],target:{kind:"image",image:a.id},ref:{x:10,y:12},shown:{dx:0.375,dy:20.125}});
	const f=fixture([t],[image]), copy=f.reopen();
	expect(copy.data.images[0]).toEqual({...image,width:40.13,height:60.13});
	expect(copy.f.exported(copy.data.strokes[0]!).points).toEqual(f.shown().points);
});

it("preserves the bytes of a note without an image and reads older two-decimal origins",()=>{
	const plain='{"schemaVersion":1,"pageId":"page","surface":"inline","textBoxes":[],"images":[],"strokes":[{"id":"s","tool":"pen","color":"#112233","width":2,"createdAt":1,"pts":[20,40,0.5,0,25,40,0.4,1]}]}';
	expect(serializePage({...emptyPage("page"),surface:"inline",strokes:[make("s")]})).toBe(plain);
	const older=plain.replace('"images":[]','"images":[{"id":"imageA","x":10.37,"y":32.13,"width":40,"height":60,"z":-1}]');
	const loaded=parsePage(older,"page").data;
	expect(loaded.images).toEqual([{...a,x:10.37,y:32.13}]);
	expect(serializePage(loaded)).toBe(older);
});

it("P4-09 a release at zero does not revive the stroke's old line shift",async()=>{
	const s=make("s");
	const layout=(top:number)=>({lines:2,lineTop:(n:number)=>n===1?0:top,lineText:(n:number)=>n===1?"first":"second",pxPerWorld:1});
	const sig={width:500,fontPx:16,charWidth:8};
	s.lineAnchor=takeAnchor(s,layout(24),sig)!;
	const anchors=()=>{ const la=new LineAnchors(()=>layout(44)); la.sig=sig; return la; };
	const live=anchors(), f=fixture([],[a],[s]), bytes=JSON.stringify(s);
	Object.assign(f.o,{lineAnchors:live});
	expect(live.dyOf(s)).toBe(20);
	expect(await f.press()).toBe("attached");
	f.o.selection.selectExactly([],[a.id]);
	const grab=grabImages(f.o,inlineInk)!;
	expect(putImages(inlineInk,f.path,grab,[],projectImages(grab,0,-20),f.o)).toBe(true);
	live.follow.setList(f.records());
	expect(live.dyOf(s)).toBe(0);
	f.o.selection.selectExactly(["s"],[]);
	expect(f.o.detachSelected()).toBe(true);
	live.follow.setList(f.records());
	expect(live.dyOf(s)).toBe(0);
	expect(JSON.stringify(s)).toBe(bytes);
	const next=f.reopen(), fresh=anchors();
	fresh.follow.setList(next.data.attachments??[]);
	expect(fresh.dyOf(next.data.strokes[0]!)).toBe(0);
	const release=f.history.at(-1)!;
	expect(f.raw().find(t=>t.strokeIds)).not.toHaveProperty("shown");
	expect(f.o.applyInkOp(invertInkOp(release))).toBe(true);
	expect(f.raw().find(t=>t.strokeIds)?.target).toEqual({kind:"image",image:a.id});
	expect(f.o.applyInkOp(release)).toBe(true);
	live.follow.setList(f.records());
	expect(live.dyOf(s)).toBe(0);
	expect(JSON.stringify(s)).toBe(bytes);
});

function pinEditor(load:boolean){
	const p=pin();
	if("opaque" in p) Object.assign(p.raw,{target:targetAt(text,6,12,"range"),ref:{x:0,y:24}});
	const f=fixture([p,ride()]), {o,path,rec}=f;
	if(load) rec.attachments=f.reopen().data.attachments??[];
	let state=EditorState.create({doc:text,extensions:[cmHistory()]});
	const top=(pos:number)=>(state.doc.lineAt(pos).number-1)*24;
	const anchors=new LineAnchors(()=>({lines:state.doc.lines,pxPerWorld:1,lineText:n=>state.doc.line(n).text,lineTop:n=>(n-1)*24}),()=>true);
	anchors.setSignature({width:500,fontPx:16,charWidth:8});
	Object.assign(o,{lineAnchors:anchors,scale:1});
	Object.assign(o.view.dom.ownerDocument,{defaultView:{requestAnimationFrame:()=>1}});
	const dispatch=(spec:Transaction|TransactionSpec)=>{
		const tr=spec instanceof Transaction?spec:state.update(spec);
		const startState=state;
		state=tr.state;
		Object.assign(o.view,{state});
		o.updateLineAnchors({startState,state,view:o.view,transactions:[tr],changes:tr.changes,docChanged:tr.docChanged} as unknown as Parameters<typeof o.updateLineAnchors>[0]);
	};
	Object.assign(o.view,{state,dispatch,lineBlockAt:(pos:number)=>({top:top(pos),bottom:top(pos)+24})});
	anchors.tracks(path,rec.strokes);
	if(load) o.lineAnchorInkLoaded(path); else anchors.follow.setList(f.records());
	const read=()=>anchors.follow.measure({inView:()=>true,blockTop:top,refAt:pos=>({x:0,y:top(pos)})});
	read();
	const check=(dy:number)=>{
		expect(pageImages(o,inlineInk)[0]!.y).toBe(12+dy);
		expect(anchors.shownOf(rec.strokes[0]!).points[0]!.y).toBe(40+dy);
	};
	return {...f,anchors,dispatch,read,check};
}

it("P4-02 a reopened picture follows new text above its line",()=>{
	const f=pinEditor(true);
	f.check(0);
	f.dispatch({changes:{from:6,insert:"extra\n"}});
	f.read();
	f.check(24);
	expect(f.raw().find(r=>r.id==="pin")?.target).toEqual(targetAt("first\nextra\nsecond",12,18,"range"));
	f.o.resolveAttachedText(f.path);
	expect(f.anchors.follow.followsText("pin")).toBe(true);
});

it("P4-06 Insert Space carries the rider once with its picture line",()=>{
	const {o,rec,check}=pinEditor(false), bytes=JSON.stringify(rec.strokes);
	const plan={from:6,y:24,lineHeight:24,text:true,doc:o.view.state.doc};
	const preview=o.previewSpace(plan);
	expect(preview.moving).toEqual(["s"]);
	expect.soft(o.previewSpace({...plan,y:32}).moving).toEqual([]);
	Object.assign(o,{spacePlan:plan,spacePreview:preview,spaceTotalDy:24,spaceIds:[...preview.moving],spaceRows:preview.rows,spaceBounds:rec.strokes[0]!.bbox});
	expect(o.beginSpaceSnapshot(o.strokesHere())).toBe(true);
	expect.soft(o.spaceSnapshot?.images?.before.map(i=>i.id)).toEqual([a.id]);
	expect(o.spaceSnapshot?.moving.map(s=>s.id)).toEqual(["s"]);
	expect(JSON.stringify(rec.strokes)).toBe(bytes);
	o.spaceUp();
	expect(o.view.state.doc.toString()).toBe("first\n\nsecond");
	expect(JSON.stringify(rec.strokes)).toBe(bytes);
	check(24);
	expect(undo(o.view)).toBe(true);
	check(0);
	expect(redo(o.view)).toBe(true);
	check(24);
	expect(JSON.stringify(rec.strokes)).toBe(bytes);
});

for(const target of [a.id,""]) it("P4-05 keeps the horizontal shift after erasing "+(target?"attached":"detached")+" ink",()=>{
	const f=fixture([ride(20,target)],[{...a,x:30}],[make("s",20,40,220)]),{o,rec}=f;
	const idx=new StrokeIndex();
	idx.rebuild([f.shown()]);
	Object.assign(o.lineAnchors,{inherit:vi.fn()});
	Object.assign(o,{mode:"erase",scale:1,eraseWhole:false,erasePieces:new Set<string>(),erased:[],eraseFrom:[...rec.strokes],
		strokeIndex:idx,indexDirty:false,currentIndexes:()=>[idx],frame:{end:vi.fn()},retryCanvasOffReset:vi.fn(),
		releaseHeldFontRef:()=>1,replayDeferredResize:vi.fn(),stopFrameTicker:vi.fn(),hideEraserCursor:vi.fn()});
	o.eraseAt({x:140,y:40,pressure:1,timestamp:1,tiltX:0,tiltY:0});
	o.endPenGesture();
	const check=(r:AttachFollow,ss:readonly InkStroke[],count:number)=>{
		expect(ss).toHaveLength(count);
		for(const s of ss) expect((r.shown(s)??s).points[0]!.x).toBe(s.points[0]!.x+20);
	};
	const live=(count:number)=>{
		f.follow.setList(f.records());
		check(f.follow,rec.strokes,count);
		expect(f.raw().flatMap(t=>t.strokeIds??[])).toEqual(rec.strokes.map(s=>s.id));
	};
	live(2);
	expect(f.history).toHaveLength(1);
	const op=f.history[0]!;
	expect(o.applyInkOp(invertInkOp(op))).toBe(true);
	live(1);
	expect(rec.strokes[0]?.id).toBe("s");
	expect(o.applyInkOp(op)).toBe(true);
	live(2);
	const copy=f.reopen();
	check(copy.f,copy.data.strokes,2);
});

it("P4-12 a whole erasure releases the ride and undo brings it back",()=>{
	const f=fixture([ride(20)],[{...a,x:30}]), {o,rec}=f;
	const idx=new StrokeIndex();
	idx.rebuild([f.shown()]);
	Object.assign(o,{mode:"erase",scale:1,eraseWhole:true,erasePieces:new Set<string>(),erased:[],eraseFrom:[...rec.strokes],
		strokeIndex:idx,indexDirty:false,currentIndexes:()=>[idx],frame:{end:vi.fn()},retryCanvasOffReset:vi.fn(),
		releaseHeldFontRef:()=>1,replayDeferredResize:vi.fn(),stopFrameTicker:vi.fn(),hideEraserCursor:vi.fn()});
	o.eraseAt({x:40,y:40,pressure:1,timestamp:1,tiltX:0,tiltY:0});
	o.endPenGesture();
	expect(rec.strokes).toHaveLength(0);
	expect(f.records()).toEqual([]);
	const op=f.history[0]!;
	expect(o.applyInkOp(invertInkOp(op))).toBe(true);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(o.applyInkOp(op)).toBe(true);
	expect(f.records()).toEqual([]);
});

it("P4-07 keeps image and ride together when a duplicate clears",async()=>{
	vi.stubGlobal("window",globalThis);
	const path="locked.md",id="page";
	let writes=0;
	let bytes=serializePage({...emptyPage(id),surface:"inline",images:[a],strokes:[make("s")],attachments:[ride()]});
	const host:InlineInkHost={readPageId:()=>id,claimId:async()=>({pageId:id}),loadSidecar:async()=>parsePage(bytes,id),
		scheduleSidecar:(_,page)=>{writes++;bytes=serializePage(page);},notify:vi.fn()};
	const open=async()=>{const ink=new InlineInkStore();ink.attachHost(host);await ink.ensureLoaded(path);return ink;};
	const ink=await open();
	const previous=ink.images(path)[0]!;
	expect(previous).toMatchObject({id:a.id,x:10});
	ink.markDuplicateLocked(path,"copy.md");
	expect(ink.images(path)[0]).toEqual(previous);
	const change={before:[previous],after:[{...previous,x:30}]};
	carryRides(ink.attachments(path),change,[],{groupOffset:()=>null});
	expect(applyImageChange(ink.record(path),change)).toBe(true);
	ink.save(path);
	expect(writes).toBe(0);
	ink.clearDuplicateLock(path);
	expect(await ink.settle()).toBe(true);
	expect(writes).toBe(1);
	const again=await open(),f=new AttachFollow();
	f.setList(again.attachments(path));
	expect(again.images(path)[0]?.x).toBe(30);
	expect(f.offsetOf("s")).toEqual({dx:20,dy:0});
	const inverse=invertInkOp(imageOp(path,change));
	if(inverse.type!=="replace" || !inverse.images) throw Error("Missing image inverse");
	again.markDuplicateLocked(path,"copy.md");
	expect(applyImageChange(again.record(path),inverse.images)).toBe(true);
	again.save(path);
	expect(writes).toBe(1);
	again.clearDuplicateLock(path);
	expect(await again.settle()).toBe(true);
	expect(writes).toBe(2);
	const original=await open();
	f.setList(original.attachments(path));
	expect(original.images(path)[0]?.x).toBe(10);
	expect(f.offsetOf("s")).toEqual({dx:0,dy:0});
});

it("P4-10 undo after a width change accepts a new reading but rejects a changed target",async()=>{
	const f=fixture();
	expect(await f.press()).toBe("attached");
	f.follow.measure({inView:()=>true,refAt:()=>({x:3,y:20}),blockTop:()=>20});
	f.rec.attachments=[...shownList(f.follow,f.records())];
	const step=f.history[0]!;
	expect(f.o.applyInkOp(invertInkOp(step))).toBe(true);
	expect(f.records()).toEqual([]);
	expect(f.o.applyInkOp(step)).toBe(true);
	expect(f.shown().points[0]).toMatchObject({x:23,y:60});
	f.rec.attachments=f.records().map(r=>"opaque" in r&&r.raw.image?opaque({...r.raw,target:targetAt(text,6,12,"range")}):r);
	expect(f.o.applyInkOp(invertInkOp(step))).toBe(false);
});

it("P4-11 redo cannot replace another pane's pin or restore missing ink",async()=>{
	for(const pinOnly of [true,false]){
		const f=fixture([],[a],[make("s",pinOnly?200:20)]);
		if(pinOnly) f.o.selection.selectExactly([],[a.id]);
		expect(await f.press()).toBe("attached");
		const step=f.history[0]!;
		expect(f.o.applyInkOp(invertInkOp(step))).toBe(true);
		if(pinOnly){
			const peer=drawingPane(f,false);
			peer.o.selection.selectExactly([],[a.id]);
			expect(peer.o.attachSelected()).toBe(true);
			await Promise.resolve();
			expect(f.records()).toHaveLength(1);
		}else inlineInk.takeLive(f.path,["s"]);
		const before=JSON.stringify(f.records());
		expect.soft(f.o.applyInkOp(step)).toBe(false);
		expect.soft(JSON.stringify(f.records())).toBe(before);
	}
});

it("P4-12 deleting selected ink trims a ride and undo restores it",()=>{
	const f=fixture([ride(20)],[{...a,x:30}]);
	f.o.selection.selectExactly(["s"],[]);
	expect(f.o.deleteSelectedInk().kind).toBe("deleted");
	expect(f.records()).toEqual([]);
	expect(f.reopen().data.attachments??[]).toEqual([]);
	const step=f.history[0]!;
	expect(f.o.applyInkOp(invertInkOp(step))).toBe(true);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(f.o.applyInkOp(step)).toBe(true);
	expect(f.records()).toEqual([]);
});

it("P4-13 the pending line pick stops when another pane attaches the ink to a picture",async()=>{
	vi.stubGlobal("window",globalThis);
	setAutoAttach(true);
	const f=fixture([],[a],[make("s",180)]);
	const pick=vi.spyOn(f.o,"attachInBox").mockReturnValue(true);
	autoAttachLifted(f.o,f.path,f.rec.strokes);
	const peer=drawingPane(f,true);
	peer.o.selection.selectExactly(["s"],[a.id]);
	expect(peer.o.attachSelected()).toBe(true);
	await Promise.resolve();
	expect(f.raw().some(r=>r.strokeIds)).toBe(true);
	f.o.view.dom.ownerDocument.dispatchEvent(Object.assign(new Event("keydown"),{key:"a"}));
	expect(pick).not.toHaveBeenCalled();
	InkOverlayPlugin.prototype.attachAt.call(f.o,f.path,"delayed",["s"],line.target,line.ref,false);
	expect(f.records()).toHaveLength(2);
});

it("P4-14 distant ink does not prevent the second press from releasing two pictures",async()=>{
	const far=make("far",180), f=fixture([],[a,b],[make("s",20,40,90),make("cross",0,40,90),far]);
	f.o.selection.selectExactly(["s","cross","far"],[a.id,b.id]);
	expect(await f.press()).toBe("attached");
	expect(selectionChips(f.o,f.records()).detach).toBe(true);
	Object.assign(far,make("far",20));
	expect(selectionChips(f.o,f.records()).detach).toBe(false);
	Object.assign(far,make("far",180));
	expect(await f.press()).toBe("detached");
	expect(f.records()).toEqual([]);
});

it("P4-15 an empty target never moves during preview or lift",()=>{
	const f=fixture([ride(20,"")],[{...a,id:"",x:400}]);
	f.o.selection.selectExactly([],[""]);
	const g=grabImages(f.o,inlineInk)!;
	f.o.paintAttached=vi.fn();
	for(const dx of [1,7,17,20]){
		previewImages(f.o,inlineInk,f.path,f.o.camera.snapshot,projectImages(g,dx,0),g);
		expect(g.rides?.get("ride")??f.follow.groupOffset("ride")).toEqual({dx:20,dy:0});
	}
	expect(putImages(inlineInk,f.path,g,[],projectImages(g,20,0),f.o)).toBe(true);
	expect(f.shown().points[0]!.x).toBe(40);
});

function drawingPane(f:ReturnType<typeof fixture>, focused:boolean) {
	const anchors=new LineAnchors(()=>null,()=>focused);
	anchors.sig={width:focused?500:360,fontPx:16,charWidth:8};
	const copies:{x:number;y:number}[]=[];
	const canvas=()=>{
		const ctx=new Proxy({} as Record<string,unknown>,{get(t,k){
			if(k in t)return t[k as string];
			if(k==="drawImage")return (_:unknown,x:number,y:number)=>void copies.push({x,y});
			if(k==="measureText")return ()=>({width:0});
			return ()=>undefined;
		}});
		return {width:0,height:0,getContext:()=>ctx} as unknown as HTMLCanvasElement;
	};
	const layer=new AttachedLayer(canvas(),canvas(),canvas);
	const cam={x:0,y:0,zoom:1};
	const schedule=vi.fn();
	const o:InkOverlayPlugin=Object.assign(Object.create(f.o,{lineAnchors:{value:anchors}}),{
		selection:new SelectionModel(),camera:{snapshot:cam,screenToWorld:(x:number,y:number)=>({x,y})},
		committedCanvas:{width:800,height:600},committedBacking:2,dpr:2,cssWidth:400,cssHeight:300,
		attachedLayer:layer,scheduleRepaint:schedule,strokeIndex:new StrokeIndex(),indexDirty:false,scheduleRowsIdle:vi.fn(),
	});
	o.noteStrokes(f.path);
	const follow=anchors.follow;
	const read=(x:number,y:number)=>{
		follow.setList(f.records()); follow.layoutChanged();
		follow.measure({inView:()=>true,refAt:()=>({x,y}),blockTop:()=>y});
	};
	return {o,anchors,follow,read,layer,cam,copies,schedule,canvas};
}

it("P4-16 finishes all 17 visible rides without more frames at rest",()=>{
	const ss=Array.from({length:17},(_,i)=>make("s"+i,20,20+10*i));
	const f=fixture(ss.map(s=>opaque({v:3,id:"r"+s.id,strokeIds:[s.id],target:{kind:"image",image:a.id},ref:{x:a.x,y:a.y}})),[a],ss);
	const {o,layer,cam,schedule}=drawingPane(f,true);
	const drop=vi.fn(); layer.onDrop=drop;
	o.paintAttached(cam,true);
	expect([layer.counts.tilesLastPaint,layer.buildWaits]).toEqual([16,true]);
	expect(schedule).toHaveBeenCalledWith("partial");
	schedule.mockClear(); o.paintAttached(cam,false);
	expect([layer.counts.tilesLastPaint,layer.counts.built,layer.buildWaits]).toEqual([1,17,false]);
	expect(schedule).not.toHaveBeenCalled();
	expect(drop).not.toHaveBeenCalled();
});

it("P4-17 only the new location takes hits in the other pane",()=>{
	const f=fixture([pin(),ride()]);
	const writer=drawingPane(f,true), peer=drawingPane(f,false);
	writer.read(3,20);
	peer.read(0,0);
	const {o,follow}=peer;
	expect(peer.anchors.writesAttachments).toBe(false);
	o.rebuildIndex([],"lazy");
	const hits=(x:number)=>o.strokeIndex.query({x,y:38,width:10,height:5}).map(s=>s.id);
	expect(hits(20)).toEqual(["s"]);
	const before=follow.snapshot();
	peer.read(300,0);
	o.followMoved(f.path,before);
	expect(o.indexDirty).toBe(false);
	expect(hits(320)).toEqual(["s"]);
	expect(hits(20)).toEqual([]);
});

it("P4-18 paints resize and scroll samples and holds the painted tiles during pinch",()=>{
	const f=fixture([ride()]);
	const {o,cam,copies,layer}=drawingPane(f,true);
	const bytes=JSON.stringify(f.rec.strokes);
	o.selection.selectExactly([],[a.id]);
	const grab=grabImages(o,inlineInk)!;
	Object.assign(o,{spaceSnapshot:{kind:"lasso",images:grab,ids:new Set<string>()}});
	const drop=vi.fn(); layer.onDrop=drop;
	const style:Record<string,string>={};
	vi.stubGlobal("createEl", (tag: string) => tag === "canvas" ? {} : null);
	const frame={style,setCssStyles:(s:Record<string,string>)=>Object.assign(style,s),ownerDocument:{createElement:()=>({})},
		classList:{add:vi.fn(),remove:vi.fn()},remove:vi.fn(),replaceChildren:vi.fn()};
	const root={createDiv:()=>frame,setAttribute:vi.fn(),remove:vi.fn()};
	const inkLayer={createDiv:()=>root,querySelectorAll:()=>[frame]} as unknown as HTMLElement;
	Object.assign(o,{inkLayer});
	mountImages(o,inkLayer,{});
	try {
		for(const [scale,x,y,zoom] of [[1,0,0,1],[0.75,2,4,1],[0.5,4,8,2],[0.8,7,10,1.5]] as const){
			Object.assign(cam,{x,y,zoom}); copies.length=0;
			const change=projectImages(grab,0,0,{scale,angle:0,pivot:{x:50,y:72}});
			previewImages(o,inlineInk,f.path,cam,change,grab);
			const box=change.after[0]!;
			expect(style).toMatchObject({transform:"translate("+(box.x-x)*zoom+"px,"+(box.y-y)*zoom+"px)",width:box.width*zoom+"px",height:box.height*zoom+"px"});
			if(layer.buildWaits) o.paintAttached(cam,false);
			const dx=40*(1-scale),dy=60*(1-scale);
			const expected={x:Math.round(((19+dx-x)*zoom-3)*2),y:Math.round(((39+dy-y)*zoom-3)*2)};
			expect(copies.at(-1)).toEqual(expected);
			const hold=layer.heldTiles(cam,o.attachedGroups(f.path),{x,y,width:400/zoom,height:300/zoom},committedFloorFor(2,2),2);
			expect(hold?.pen).toMatchObject([{id:"ride",...expected}]);
			expect(f.rec.images).toEqual([a]);
			expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
		}
		expect(drop).not.toHaveBeenCalled();
	} finally {closeImages(o);}
});

for(const end of ["hotkey","blur"] as const) it("P4-18 P4-12 ends a crossing stroke by "+end+" beside an older ride in two layouts",()=>{
	const s=make("s"), fresh=make("fresh",20,40,75), f=fixture([pin(),ride()],[a,b],[s]);
	const left=drawingPane(f,true),right=drawingPane(f,false);
	expect([left.anchors.writesAttachments,right.anchors.writesAttachments]).toEqual([true,false]);
	left.read(3,20); right.read(7,35);
	const points=(p:typeof left)=>p.o.noteStrokes(f.path).map(r=>[r.id,r.points[0]!.x,r.points[0]!.y]);
	expect(points(left)).toEqual([["s",23,60]]);
	expect(points(right)).toEqual([["s",27,75]]);
	const {o}=left;
	vi.stubGlobal("window",globalThis);
	setAutoAttach(true);
	vi.spyOn(inlineInk,"persist").mockImplementation(()=>undefined);
	const pass=()=>undefined;
	const router:InlinePenRouter=Object.assign(Object.create(InlinePenRouter.prototype),{
		activePenId:1,activeIsPen:true,activeIsFinger:false,penUps:0,scrollEl:{releasePointerCapture:pass},
		disarmEndBackstop:pass,inkFeed:{strokeEnd:pass,heldCount:()=>0},gate:{penStrokeEnded:pass},touchesAtStrokeStart:new Set(),
		touchPos:new Map(),guardTouches:new Set(),swallowedTouches:new Set(),cancelFling:pass,scheduleOwnershipDisarm:pass,
		cb:{onPenUp:()=>o.penUp()},finishFingerInkPreparation:pass,
	});
	Object.assign(o,{router,mode:"ink",frame:{end:pass},retryCanvasOffReset:pass,resumeStrandedPan:pass,replayDeferredResize:pass,
		stopFrameTicker:pass,builder:{flushRaw:pass,finishReleaseFiltered:()=>[fresh]},strokePenGesture:true,clearSnapPreview:pass,
		oweNoteMoveAtLift:pass,releaseHeldFontRef:()=>1,extentHoldsStore:()=>false,anchorNewInk:pass,
		updateHandwritingPageClass:pass,activeWet:{clearStroke:pass},tail:{clear:pass,prepareLive:pass},
		markCommittedPaint:pass,committedCtxFor:()=>left.canvas().getContext("2d"),updateExtent:pass});
	const before=JSON.stringify(f.records());
	if(end==="hotkey")o.endLiveStroke(true);else expect(router.finishActiveStroke()).toBe(true);
	expect(f.history).toHaveLength(1);
	expect(router.activePenId).toBeNull();
	expect(f.raw().find(r=>Array.isArray(r.strokeIds)&&r.strokeIds.includes("fresh"))?.target).toEqual({kind:"image",image:a.id});
	expect(points(left)).toEqual([["s",23,60],["fresh",20,40]]);
	expect(points(right)).toEqual([["s",27,75],["fresh",24,55]]);
	const late=drawingPane(f,false);
	expect(late.follow.groupOffset("pin")).toBeNull();
	expect(points(late)).toEqual(points(left));
	late.read(1,4);
	expect(points(late)).toEqual([["s",21,44],["fresh",18,24]]);
	const saved=f.reopen();
	expect(saved.data.strokes.map(k=>saved.f.shown(k)?.points[0]?.y)).toEqual([60,40]);
	const op=f.history[0]!, after=JSON.stringify(f.records());
	expect(o.applyInkOp(invertInkOp(op))).toBe(true);
	expect(JSON.stringify(f.records())).toBe(before);
	expect(o.applyInkOp(op)).toBe(true);
	expect(JSON.stringify(f.records())).toBe(after);
});

it("P4-18 reties to the other image before a text edit",async()=>{
	const f=fixture([ride()],[a,b]);
	f.o.selection.selectExactly(["s"],[b.id]);
	expect(await f.press()).toBe("attached");
	expect(f.raw().find(t=>t.strokeIds)?.target).toEqual({kind:"image",image:b.id});
	f.rec.attachments=[...f.follow.docChanged(ChangeSet.of({from:0,insert:"extra\n"},text.length),()=>44,1)];
	expect(f.shown().points[0]).toMatchObject({x:20,y:60});
	expect(pageImages(f.o,inlineInk).map(i=>i.y)).toEqual([12,52]);
});

it("P4-12 cut leaves only the uncut rider, paste has a new id and undo restores the pair",()=>{
	const shared=opaque({v:3,id:"both",strokeIds:["s","other"],target:{kind:"image",image:a.id},ref:{x:a.x,y:a.y},shown:{dx:20,dy:0}});
	const f=fixture([shared],[{...a,x:30}],[make("s"),make("other",25)]);
	const {o}=drawingPane(f,true);
	Object.defineProperty(o,"winRef",{value:{navigator:{}}});
	o.selection.selectExactly(["s"],[]);
	try {
		expect(o.cutSelectedInk()).toEqual({kind:"cut",count:1});
		expect(f.raw().map(t=>t.strokeIds)).toEqual([["other"]]);
		const clone=pasteInk("elsewhere.md");
		expect(clone).toHaveLength(1);
		expect(clone[0]!.id).not.toBe("s");
		expect(clone[0]!.points[0]!.x).toBe(40);
		const step=f.history[0]!;
		expect(o.applyInkOp(invertInkOp(step))).toBe(true);
		expect(f.raw().map(t=>t.strokeIds)).toEqual([["s","other"]]);
		expect(o.applyInkOp(step)).toBe(true);
		const copy=f.reopen();
		expect(copy.f.offsetOf("s")).toBeUndefined();
		expect(copy.f.offsetOf("other")).toEqual({dx:20,dy:0});
	} finally { clearInkClipboard(); }
});

it("P4-12 a missing picture keeps a live stroke, never a missing member",()=>{
	const t=opaque({v:3,id:"gone",strokeIds:["missing","s"],target:{kind:"image",image:"deleted"},ref:{x:0,y:0},shown:{dx:20,dy:0}});
	const f=fixture([t],[]), {f:next,data}=f.reopen();
	expect(next.offsetOf("missing")).toBeUndefined();
	expect(next.exported(data.strokes[0]!).points[0]!.x).toBe(40);
});

it("P4-18 immediate undo restores the acting pane's reading before any new measurement",()=>{
	const f=fixture([pin(),ride()]);
	const first=drawingPane(f,true), other=drawingPane(f,false);
	first.read(3,20);other.read(7,35);
	const at=(pane:typeof first)=>pane.o.noteStrokes(f.path)[0]!.points[0];
	expect(at(first)).toMatchObject({x:23,y:60});
	expect(at(other)).toMatchObject({x:27,y:75});
	first.o.selection.selectExactly([],[a.id]);
	expect(first.o.detachSelected()).toBe(true);
	expect(at(first)).toMatchObject({x:23,y:60});
	expect(at(other)).toMatchObject({x:23,y:60});
	const op=f.history[0]!;
	expect(first.o.applyInkOp(invertInkOp(op))).toBe(true);
	expect(at(first)).toMatchObject({x:23,y:60});
	expect(at(drawingPane(f,false))).toMatchObject({x:23,y:60});
	other.read(7,35);
	expect(at(other)).toMatchObject({x:27,y:75});
	expect(first.o.applyInkOp(op)).toBe(true);
	expect(at(first)).toMatchObject({x:23,y:60});
});

function sharedRide(ids: string[], id = "both", dx = 0) {
	return opaque({v:3,id,strokeIds:ids,target:{kind:"image",image:a.id},ref:{x:a.x,y:a.y},shown:{dx,dy:0}});
}

function cutRider(f: ReturnType<typeof fixture>) {
	const {o}=drawingPane(f,true);
	Object.defineProperty(o,"winRef",{value:{navigator:{}}});
	o.selection.selectExactly(["s"],[]);
	try {
		expect(o.cutSelectedInk()).toEqual({kind:"cut",count:1});
		return invertInkOp(f.history[0]!);
	} finally { clearInkClipboard(); }
}

it("H1 refuses a stale cut inverse when another pane moved the remaining rider",()=>{
	const f=fixture([sharedRide(["s","other"])],[a],[make("s"),make("other")]);
	const undoCut=cutRider(f);
	f.move(false);
	expect(f.shown().points[0]!.x).toBe(40);
	expect(f.o.applyInkOp(undoCut)).toBe(false);
	expect(f.rec.strokes.map(s=>s.id)).toEqual(["other"]);
	expect(f.reopen().f.offsetOf("other")).toEqual({dx:20,dy:0});
});

it("H1 refuses undo of a bare move once another pane added a rider",()=>{
	const f=fixture();
	f.move(false);
	f.rec.attachments=[ride()];
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(false);
	expect(f.reopen().data.images[0]?.x).toBe(30);
});

for(const strokeIds of [[],["other"],"future"]) it("H5 extended range pin survives reload with "+JSON.stringify(strokeIds),()=>{
	const p=pin();
	if("opaque" in p) Object.assign(p.raw,{strokeIds,future:42});
	const f=fixture([p]);
	expect(f.reopen().data.attachments).toEqual([p]);
	expect(f.raw()).toHaveLength(1);
});

it("H5 preserve nested ride extensions across move, release and reopen",async()=>{
	const r=opaque({v:3,id:"r",strokeIds:["s"],target:{kind:"image",image:a.id,extra:7},
		ref:{x:10,y:12},shown:{dx:10,dy:0,unit:"world"}});
	const f=fixture([r]);
	f.move(false);
	f.o.selection.selectExactly(["s"],[]);
	expect(f.o.detachSelected()).toBe(true);
	expect(f.reopen().data.attachments).toMatchObject([{raw:{target:{image:"",extra:7},shown:{dx:30,dy:0,unit:"world"}}}]);
});

it("H7 Insert Space holds an automatic ride with an unpinned image",()=>{
	const {o,rec,anchors}=pinEditor(false);
	rec.attachments=[ride()];
	anchors.follow.setList(rec.attachments);
	const plan={from:6,y:24,lineHeight:24,text:true,doc:o.view.state.doc};
	expect(o.previewSpace(plan).moving).toEqual([]);
	expect(o.spaceStoreIds(["s"])).toEqual([]);
	rec.attachments=[ride(0,"")];
	anchors.follow.setList(rec.attachments);
	expect(o.previewSpace(plan).moving).toEqual(["s"]);
});

it("M1 preview includes a pinned picture with no riders",()=>{
	const {o,rec,anchors}=pinEditor(false);
	rec.attachments=rec.attachments!.slice(0,1);
	anchors.follow.setList(rec.attachments);
	const plan={from:6,y:24,lineHeight:24,text:true,doc:o.view.state.doc};
	Object.assign(o,{spacePlan:plan,spacePreview:o.previewSpace(plan),spaceTotalDy:14,spaceIds:[],spaceBounds:null});
	expect(o.beginSpaceSnapshot([])).toBe(true);
	expect(o.spaceSnapshot?.images?.before.map(i=>i.id)).toEqual([a.id]);
});

for(const [drag,land] of [[10,0],[14,24],[-20,0]] as const) it("M1 preview at "+drag+" matches the rows available at lift",()=>{
	const {o,rec}=pinEditor(false);
	const plan={from:6,y:24,lineHeight:24,text:true,doc:o.view.state.doc};
	const preview=o.previewSpace(plan);
	Object.assign(o,{spacePlan:plan,spacePreview:preview,spaceTotalDy:drag,spaceIds:[...preview.moving],spaceRows:preview.rows,
		spaceBounds:rec.strokes[0]!.bbox,committedBacking:1,tailCanvas:{width:300,height:300}});
	expect(o.beginSpaceSnapshot(o.strokesHere())).toBe(true);
	const raster=vi.spyOn(o,"rasterSpacePicture").mockImplementation(()=>undefined);
	o.drawSpacePicture(o.spaceSnapshot!,{x:0,y:0,zoom:1});
	expect(raster.mock.calls[0]?.[2]).toBe(land);
	o.spaceUp();
	expect(pageImages(o,inlineInk)[0]!.y).toBe(12+land);
});

it("M2 a one-pixel joint drag at scale three stays exact through undo and reload",()=>{
	const f=fixture([ride()]);
	const grab=grabImages(f.o,inlineInk)!;
	const step=projectImages(grab,1/3,0);
	const expected=10+1/3;
	f.o.paintAttached=vi.fn();
	previewImages(f.o,inlineInk,f.path,f.o.camera.snapshot,step,grab);
	expect.soft(grab.rides?.get("ride")?.dx).toBe(1/3);
	expect.soft(step.after[0]?.x).toBe(expected);
	expect(putImages(inlineInk,f.path,grab,["s"],step,f.o)).toBe(true);
	const op=imageOp(f.path,step);
	expect(f.shown().points[0]!.x).toBe(20+1/3);
	expect(f.o.applyInkOp(invertInkOp(op))).toBe(true);
	expect(f.shown().points[0]!.x).toBe(20);
	expect(f.o.applyInkOp(op)).toBe(true);
	expect(f.reopen().data.images[0]?.x).toBe(expected);
});

it("M4 a saved inverse has plain data and uses the current load's writer",()=>{
	const f=fixture([ride()]);
	f.move(false);
	const step=f.history[0]!;
	if (step.type!=="move" && step.type!=="replace") throw Error("Expected image change");
	const inverse=invertInkOp(step);
	if(!("images" in inverse) || !inverse.images?.ties) throw Error("Expected ties");
	const saved=structuredClone(inverse.images);
	const peer=fixture([...f.records()],[...f.rec.images!]);
	expect(groupChangedHere(peer.rec)("ride")).toBe(false);
	expect(applyImageChange(peer.rec,saved)).toBe(true);
	expect(groupChangedHere(peer.rec)("ride")).toBe(true);
	expect(peer.shown().points[0]!.x).toBe(20);
});

it("M5 doubling the riders keeps the number of move and selection reads linear",()=>{
	const reads=(n:number)=>{
		let count=0;
		const ids=Array.from({length:n},(_,i)=>"ink"+i);
		const list=ids.map((id,i)=>{
			const r=sharedRide([id],"r"+i);
			return new Proxy(r,{get(target,key,receiver){if(key==="id") count++;return Reflect.get(target,key,receiver) as unknown;}});
		});
		const f=fixture(list,[a],ids.map(id=>make(id)));
		const step={before:[a],after:[{...a,x:30}]};
		const picked=new Proxy(ids,{get(target,key,receiver){if(typeof key==="string" && /^\d+$/.test(key)) count++; return Reflect.get(target,key,receiver) as unknown;}});
		count=0;
		carryRides(list,step,[],{groupOffset:()=>null});
		expect(applyImageChange(f.rec,step)).toBe(true);
		expect(imageChips(list,[a.id],picked)?.detach).toBe(true);
		return count;
	};
	const small=reads(60);
	expect(small).toBeGreaterThan(0);
	expect(reads(120)).toBeLessThanOrEqual(small*2+12);
});

it("L1 undo keeps the saved order of interleaved owners and unread records",()=>{
	const future=opaque({v:10,id:"next",future:true});
	const f=fixture([ride(),line,future,pin()],[a],[make("s"),make("linked"),make("fellow")]);
	const order=()=>f.reopen().data.attachments?.map(t=>t.id);
	const expected=order();
	f.move(false);
	expect.soft(order()).toEqual(expected);
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
	expect(order()).toEqual(expected);
	f.o.selection.selectExactly(["s"],[]);
	expect(f.o.detachSelected()).toBe(true);
	expect(f.o.applyInkOp(invertInkOp(f.history.at(-1)!))).toBe(true);
	expect(order()).toEqual(expected);
});

it("M4 a fresh editor load replays a prior effect before any new gesture",async()=>{
	const f=fixture([ride()]);
	f.move(false);
	const undoStep=invertInkOp(f.history[0]!);
	if(!("images" in undoStep) || !undoStep.images?.ties) throw Error("Expected ties");
	const peer=fixture([...f.records()],[...f.rec.images!]);
	vi.resetModules();
	await import("../inline/InlineInkStoreLoad");
	await import("./NoteImageAttach");
	const store=await import("./NoteImageStore");
	const current=await import("../inline/InlineInkStorePersist");
	const effect=structuredClone(undoStep.images);
	Object.assign(effect.ties!,{record:()=>{throw Error("Used previous load");}});
	expect(store.applyImageChange(peer.rec,effect)).toBe(true);
	expect(current.groupChangedHere(peer.rec)("ride")).toBe(true);
	expect(groupChangedHere(peer.rec)("ride")).toBe(false);
	expect(peer.shown().points[0]!.x).toBe(20);
});

it("H2 interrupting a repeated split rolls back membership before the next move",()=>{
	const f=fixture([ride(20)],[{...a,x:30}],[make("s",20,40,220)]),{o,rec}=f;
	const idx=new StrokeIndex();
	idx.rebuild([f.shown()]);
	Object.assign(o.lineAnchors,{inherit:vi.fn()});
	Object.assign(o,{mode:"erase",scale:1,eraseWhole:false,erasePieces:new Set<string>(),erased:[],eraseFrom:[...rec.strokes],
		strokeIndex:idx,indexDirty:false,currentIndexes:()=>[idx],frame:{end:vi.fn()},retryCanvasOffReset:vi.fn(),
		releaseHeldFontRef:()=>1,replayDeferredResize:vi.fn(),stopFrameTicker:vi.fn(),hideEraserCursor:vi.fn()});
	o.eraseHistoryIdentity=inlineInk.captureHistoryIdentity(f.path);
	const erase=(x:number)=>o.eraseAt({x,y:40,pressure:1,timestamp:1,tiltX:0,tiltY:0});
	erase(140);
	f.follow.setList(f.records());
	idx.rebuild(rec.strokes.map(s=>f.follow.shown(s)??s));
	erase(80);
	expect(rec.strokes.length).toBeGreaterThan(2);
	o.rollbackLiveGesture();
	expect(rec.strokes.map(s=>s.id)).toEqual(["s"]);
	expect(f.raw()[0]?.strokeIds).toEqual(["s"]);
	f.move(false);
	const step=f.history[0]!;
	expect(o.applyInkOp(invertInkOp(step))).toBe(true);
	expect(o.applyInkOp(step)).toBe(true);
	expect(f.reopen().f.offsetOf("s")).toEqual({dx:40,dy:0});
});

it("H2 undoing an interrupted erase leaves surviving pieces tied when a peer took one", () => {
	const f = fixture([ride(20)], [a], [make("s", 20, 40, 220)]), { o, rec, path } = f;
	const [parent] = inlineInk.takeLive(path, ["s"]);
	const pieces = [make("left"), make("right")];
	inlineInk.reinsertLive(path, [{ index: 0, parent: "s", pieces }]);
	Object.assign(o, { erasePieces: new Set(["left", "right"]), erased: [parent], eraseFrom: [parent!.stroke],
		eraseHistoryIdentity: inlineInk.captureHistoryIdentity(path) });
	inlineInk.takeLive(path, ["left"]);
	o.rollbackLiveGesture();
	expect(rec.strokes.map(s => s.id)).toEqual(["right"]);
	expect(f.raw()[0]?.strokeIds).toEqual(["right"]);
	expect(f.reopen().f.offsetOf("right")).toEqual({ dx: 20, dy: 0 });
});

it("H3 duplicate clear never writes a local ride beside a new file line owner",async()=>{
	vi.stubGlobal("window",globalThis);
	const path="fork.md", id="page", strokes=[make("s")];
	const page={...emptyPage(id),surface:"inline" as const,images:[a],strokes};
	let bytes=serializePage(page);
	const ink=new InlineInkStore();
	const written:string[]=[];
	ink.attachHost({readPageId:()=>id,claimId:async()=>({pageId:id}),loadSidecar:async()=>parsePage(bytes,id),
		scheduleSidecar:(_,p)=>{written.push(serializePage(p));},notify:vi.fn()});
	await ink.ensureLoaded(path);
	ink.markDuplicateLocked(path,"copy.md");
	ink.setAttachments(path,[ride(20)],false,true);
	ink.save(path);
	const remote={...line,strokeIds:["s"],probe:{...line.probe,id:"s"}};
	const unknown=opaque({id:"unknown",v:9,data:"keep"});
	bytes=serializePage({...page,attachments:[remote,unknown]});
	ink.clearDuplicateLock(path);
	await ink.settle();
	expect(written).toEqual([]);
	expect(ink.attachments(path)).toEqual([remote,unknown]);
});

it("H3 retry after an unreadable duplicate keeps only uncontested local members", async () => {
	vi.stubGlobal("window", globalThis);
	const path = "retry.md", id = "page", ink = new InlineInkStore();
	const page = { ...emptyPage(id), surface: "inline" as const, images: [a], strokes: [make("s")] };
	const remote = { ...line, strokeIds: ["s"], probe: { ...line.probe, id: "s" } };
	const unknown = opaque({ v: 9, id: "future", strokeIds: ["own"], extra: [1, 2] });
	let bytes = serializePage(page), unreadable = false;
	const writes: string[] = [];
	let held = false;
	ink.attachHost({
		readPageId: () => id, claimId: async () => ({ pageId: id }),
		loadSidecar: async () => {
			if (unreadable) throw new Error("unavailable");
			return parsePage(bytes, id);
		},
		scheduleSidecar: (_, next) => { writes.push(serializePage(next)); }, notify: vi.fn(),
		copySaveHold: () => (held ? { used: false } : null),
	});
	await ink.ensureLoaded(path);
	held = true;
	ink.applyAddLive(path, [make("own")]);
	ink.setAttachments(path, [sharedRide(["s", "own"], "mixed", 20)], false, true);
	ink.save(path);
	bytes = serializePage({ ...page, attachments: [remote, unknown] });
	unreadable = true;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	held = false;
	ink.markDuplicateLocked(path, "original.md");
	ink.clearDuplicateLock(path);
	await ink.settle();
	expect(ink.record(path).damagedLocked).toBe(true);
	expect(writes).toEqual([]);
	unreadable = false;
	await ink.retryDamaged(ink.record(path));
	await ink.settle();
	expect(writes).toHaveLength(1);
	const recovered = parsePage(writes[0]!, id).data;
	expect(recovered.strokes.map(s => s.id)).toEqual(["s", "own"]);
	expect(recovered.attachments).toEqual([remote, unknown, sharedRide(["own"], "mixed", 20)]);
});

it("H3 a file ride wins over a competing local line when the failed read heals", async () => {
	vi.stubGlobal("window", globalThis);
	const path = "conflict.md", id = "page", ink = new InlineInkStore();
	const page = { ...emptyPage(id), surface: "inline" as const, images: [a], strokes: [make("s")] };
	let attempts = 0;
	const scheduleSidecar = vi.fn();
	ink.attachHost({
		readPageId: () => id, claimId: async () => ({ pageId: id }),
		loadSidecar: async () => {
			if (++attempts === 2) throw new Error("unavailable");
			return parsePage(serializePage({ ...page, attachments: attempts === 1 ? [] : [ride(20)] }), id);
		},
		scheduleSidecar, notify: vi.fn(),
	});
	await ink.ensureLoaded(path);
	ink.markDuplicateLocked(path, "original.md");
	ink.setAttachments(path, [{ ...line, strokeIds: ["s"], probe: { ...line.probe, id: "s" } }], true);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	ink.clearDuplicateLock(path);
	await ink.settle();
	expect(ink.record(path).damagedLocked).toBe(true);
	await ink.retryDamaged(ink.record(path));
	await ink.settle();
	expect(ink.attachments(path)).toEqual([ride(20)]);
	expect(scheduleSidecar).not.toHaveBeenCalled();
});

it("H3 a reused ride id cannot move ink away from the file's picture", async () => {
	vi.stubGlobal("window", globalThis);
	const path = "owners.md", id = "page", ink = new InlineInkStore();
	const page = { ...emptyPage(id), surface: "inline" as const, images: [a, b], strokes: [make("s")] };
	const scheduleSidecar = vi.fn();
	let bytes = serializePage(page);
	ink.attachHost({
		readPageId: () => id, claimId: async () => ({ pageId: id }),
		loadSidecar: async () => parsePage(bytes, id), scheduleSidecar, notify: vi.fn(),
	});
	await ink.ensureLoaded(path);
	ink.markDuplicateLocked(path, "original.md");
	ink.setAttachments(path, [ride(20)], false, true);
	ink.save(path);
	const other = ride(5, b.id);
	bytes = serializePage({ ...page, attachments: [other] });
	ink.clearDuplicateLock(path);
	await ink.settle();
	expect(ink.attachments(path)).toEqual([other]);
	expect(scheduleSidecar).not.toHaveBeenCalled();
});

it("H4 a fresh page carries only local ink with its released offset",async()=>{
	vi.stubGlobal("window",globalThis);
	const path="declaimed.md";
	let id="shared";
	const ink=new InlineInkStore();
	const old=serializePage({...emptyPage(id),surface:"inline",images:[a],strokes:[make("other")]});
	const writes:string[]=[];
	let held=false;
	ink.attachHost({readPageId:()=>id,claimId:async()=>({pageId:id}),
		loadSidecar:async()=>parsePage(id==="shared"?old:serializePage({...emptyPage(id),surface:"inline"}),id),
		scheduleSidecar:(_,page)=>{writes.push(serializePage(page));},notify:vi.fn(),
		copySaveHold:()=>(held?{used:false}:null)});
	await ink.ensureLoaded(path);
	held=true;
	ink.applyAddLive(path,[make("s")]);
	ink.setAttachments(path,[ride(20,"")],false,true);
	ink.save(path);
	expect(ink.record(path).localStrokeIds.has("s")).toBe(true);
	held=false;
	ink.markDuplicateLocked(path,"copy.md");
	id="fresh";
	ink.handleDeclaimed(path);
	expect(ink.strokes(path).map(s=>s.id)).toEqual(["s"]);
	expect.soft(ink.attachments(path)).toEqual([ride(20,"")]);
	await ink.settle();
	expect(writes.length).toBeGreaterThan(0);
	const copy=parsePage(writes.at(-1)!,id).data;
	expect(copy.strokes.map(s=>s.id)).toEqual(["s"]);
	const reader=new AttachFollow();
	reader.setList(copy.attachments??[]);
	expect(reader.exported(copy.strokes[0]!).points[0]!.x).toBe(40);
});

it("H4 a picture left on the shared page releases just the new page's ink", async () => {
	vi.stubGlobal("window", globalThis);
	const path = "new.md", ink = new InlineInkStore();
	let id = "shared";
	const writes: string[] = [];
	let held = false;
	ink.attachHost({
		readPageId: () => id, claimId: async () => ({ pageId: id }),
		loadSidecar: async () => ({ data: { ...emptyPage(id), surface: "inline" as const,
			...(id === "shared" && { images: [a], strokes: [make("other")] }) }, recovered: false }),
		scheduleSidecar: (_, next) => { writes.push(serializePage(next)); }, notify: vi.fn(),
		copySaveHold: () => (held ? { used: false } : null),
	});
	await ink.ensureLoaded(path);
	held = true;
	ink.applyAddLive(path, [make("s")]);
	ink.setAttachments(path, [pin(), sharedRide(["other", "s"], "both", 20.125), opaque({ id: "unknown", v: 8 })], false, true);
	held = false;
	ink.markDuplicateLocked(path, "original.md");
	id = "fresh";
	ink.handleDeclaimed(path);
	await ink.settle();
	const copy = parsePage(writes.at(-1)!, id).data;
	expect(copy.images).toEqual([]);
	expect(copy.strokes.map(s => s.id)).toEqual(["s"]);
	expect(copy.attachments).toEqual([opaque({ v: 3, id: "both", target: { kind: "image", image: "" },
		ref: { x: a.x, y: a.y }, strokeIds: ["s"], shown: { dx: 20.125, dy: 0 } })]);
});

it("H4 a copied picture keeps its pin and only its local rider after the fresh read", async () => {
	vi.stubGlobal("window", globalThis);
	const path = "pinned.md", ink = new InlineInkStore();
	let id = "shared";
	let held = false;
	ink.attachHost({
		readPageId: () => id, claimId: async () => ({ pageId: id }),
		loadSidecar: async () => parsePage(serializePage({ ...emptyPage(id), surface: "inline",
			strokes: id === "shared" ? [make("other")] : [] }), id),
		scheduleSidecar: vi.fn(), notify: vi.fn(),
		copySaveHold: () => (held ? { used: false } : null),
	});
	await ink.ensureLoaded(path);
	held = true;
	const { PageStore } = await import("../persistence/PageStore");
	const identity = ink.captureHistoryIdentity(path);
	const images = new PageStore({ vault: { adapter: {} } } as ConstructorParameters<typeof PageStore>[0]);
	expect(insertNoteImages(ink, identity, images, [{ image: a, bytes: new ArrayBuffer(4) }], false)).not.toBeNull();
	ink.applyAddLive(path, [make("s")]);
	ink.setAttachments(path, [pin(), sharedRide(["other", "s"], "both", 20)], false, true);
	vi.spyOn(ink, "persist").mockImplementation(() => undefined);
	held = false;
	ink.markDuplicateLocked(path, "original.md");
	id = "fresh";
	ink.handleDeclaimed(path);
	await ink.settle();
	expect(ink.images(path).map(i => i.id)).toEqual([a.id]);
	expect(ink.attachments(path)).toEqual([pin(), sharedRide(["s"], "both", 20)]);
});

it("H6 undo of a rider cut restores its depth after a peer removes the lower neighbor",()=>{
	const f=fixture([ride()],[a],[make("A"),make("s"),make("B")]);
	const restore=cutRider(f);
	inlineInk.takeLive(f.path,["A"]);
	expect(f.o.applyInkOp(restore)).toBe(true);
	expect(f.reopen().data.strokes.map(s=>s.id)).toEqual(["s","B"]);
	expect(f.raw()[0]?.strokeIds).toEqual(["s"]);
});

it("H6 the cut stays above the surviving lower stroke when both immediate neighbors disappear", () => {
	const f = fixture([ride()], [a], ["A", "B", "s", "C", "D"].map(id => make(id)));
	const restore = cutRider(f);
	inlineInk.takeLive(f.path, ["B", "C"]);
	expect(f.o.applyInkOp(restore)).toBe(true);
	expect(f.reopen().data.strokes.map(s => s.id)).toEqual(["A", "s", "D"]);
	expect(f.o.applyInkOp(invertInkOp(restore))).toBe(true);
	inlineInk.takeLive(f.path, ["A"]);
	expect(f.o.applyInkOp(restore)).toBe(true);
	expect(f.reopen().data.strokes.map(s => s.id)).toEqual(["s", "D"]);
});

it("The same cut index stays after the lower stroke when the upper stroke is removed", () => {
	const f = fixture([ride()], [a], ["A", "s", "B"].map(id => make(id)));
	const restore = cutRider(f);
	inlineInk.takeLive(f.path, ["B"]);
	expect(f.o.applyInkOp(restore)).toBe(true);
	expect(f.reopen().data.strokes.map(s => s.id)).toEqual(["A", "s"]);
});

it("M3 fractional release survives a line Attach, reload and fresh measurement",async()=>{
	const t=opaque({v:3,id:"released",strokeIds:["s"],ref:{x:0,y:0},target:{kind:"image",image:""},shown:{dx:0,dy:20.125}});
	const f=fixture([t]);
	f.o.selection.selectExactly(["s"]);
	Object.assign(f.o,{attachAt:InkOverlayPlugin.prototype.attachAt});
	Object.assign(f.o.view,{lineBlockAt:()=>({top:24})});
	expect(await f.press()).toBe("attached");
	const copy=f.reopen();
	expect.soft(copy.data.attachments?.[0]).toMatchObject({shown:{dy:20.125},ref:{y:3.875}});
	copy.f.measure({inView:()=>true,refAt:()=>({x:0,y:24}),blockTop:()=>24});
	expect(copy.f.offsetOf("s")?.dy).toBe(20.125);
});

it("F4 undo of a pinned picture deletion restores the unstamped reading before any layout pass", () => {
	const { f } = measuredPair(false);
	const bytes = JSON.stringify(f.rec.strokes);
	expect(f.o.deleteSelectedInk().kind).toBe("deleted");
	expect(f.shown().points[0]).toMatchObject({ x: 23, y: 60 });
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(true);
	expect(pageImages(f.o, inlineInk)[0]).toMatchObject({ x: 13, y: 32 });
	expect(f.shown().points[0]).toMatchObject({ x: 23, y: 60 });
	const copy = f.reopen();
	expect(copy.f.exported(copy.data.strokes[0]!).points[0]).toMatchObject({ x: 23, y: 60 });
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
});

for (const route of ["clear", "snap", "undo draw"]) {
	it("F1 picture edits still work after " + route + " and the original ride returns on undo", async () => {
		const f = fixture();
		const free = f.rec.strokes[0]!;
		const draw = f.o.stampInkIdentity({ type: "add", path: f.path, strokes: [free] });
		expect(await f.press()).toBe("attached");
		if (route === "clear") expect(f.o.clearAllInk(f.path)).toBe(1);
		else if (route === "snap") {
			Object.assign(f.o, { updateExtent: vi.fn() });
			f.o.takeSnapOffer(f.path, free, make("shape"));
		} else expect(f.o.applyInkOp(invertInkOp(draw))).toBe(true);
		const back = route === "undo draw" ? draw : invertInkOp(f.history.at(-1)!);
		expect(f.rec.strokes.map(s => s.id)).toEqual(route === "snap" ? ["shape"] : []);
		expect.soft(f.raw().flatMap(t => t.strokeIds ?? [])).toEqual(route === "snap" ? ["shape"] : []);
		for (const action of ["drag", "resize", "delete"]) {
			const start = f.history.length;
			f.o.selection.selectExactly([], [a.id]);
			if (action === "delete") expect(f.o.deleteSelectedInk().kind).toBe("deleted");
			else f.move(false, action === "resize");
			expect(f.history).toHaveLength(start + 1);
			expect(f.rec.images).not.toEqual([a]);
			expect(f.o.applyInkOp(invertInkOp(f.history.at(-1)!))).toBe(true);
			expect(f.rec.images).toEqual([a]);
		}
		expect(f.o.applyInkOp(back)).toBe(true);
		expect(f.reopen().data.strokes).toHaveLength(1);
		expect(f.raw().flatMap(t => t.strokeIds ?? [])).toEqual(["s"]);
	});
}

it("F2 text typed immediately after pinning moves the picture and its ink together", async () => {
	const f = fixture();
	expect(await f.press()).toBe("attached");
	const edit = ChangeSet.of({ from: 0, insert: "extra\n" }, text.length);
	f.rec.attachments = [...f.follow.docChanged(edit, () => 24, 1)];
	expect(pageImages(f.o, inlineInk)[0]?.y).toBe(36);
	expect(f.shown().points[0]?.y).toBe(64);
	const copy = f.reopen();
	expect(copy.f.exported(copy.data.strokes[0]!).points[0]?.y).toBe(64);
});

for (const action of ["attach", "drag", "resize", "detach", "line instead"]) {
	it("F3 undo and redo after another pane types above the target of " + action, async () => {
		const lineOnly = action === "line instead";
		const f = fixture(action === "attach" ? [] : lineOnly ? [ride(20, "")] : [pin(), ride()]);
		const bytes = JSON.stringify(f.rec.strokes);
		if (lineOnly) {
			f.o.selection.selectExactly(["s"]);
			Object.assign(f.o, { attachAt: InkOverlayPlugin.prototype.attachAt });
		}
		if (lineOnly || action === "attach") expect(await f.press()).toBe("attached");
		else if (action === "detach") {
			f.o.selection.selectExactly([], [a.id]);
			expect(f.o.detachSelected()).toBe(true);
		} else f.move(false, action === "resize");
		const peer = new AttachFollow();
		peer.setList(f.records());
		peer.measure({ inView: () => true, refAt: from => ({ x: 0, y: from < 6 ? 0 : 24 }), blockTop: from => from < 6 ? 0 : 24 });
		const edit = ChangeSet.of({ from: 0, insert: "extra\n" }, text.length);
		f.rec.attachments = [...peer.docChanged(edit, from => from < 12 ? 24 : 48, 1)];
		Object.assign(f.o.view.state, { doc: Text.of(["extra", "first", "second"]) });
		Object.assign(f.o.view, { lineBlockAt: (from: number) => ({ top: from < 12 ? 24 : 48 }) });
		const step = f.history[0]!;
		for (const undoing of [true, false]) {
			expect(f.o.applyInkOp(undoing ? invertInkOp(step) : step)).toBe(true);
			const pinned = !lineOnly && (undoing ? action !== "attach" : action !== "detach");
			const target = f.records().find(r => !("opaque" in r) || r.raw.image);
			if (pinned || (lineOnly && !undoing)) {
				expect(target).toBeDefined();
				const t = target && ("opaque" in target ? target.raw.target : target.target);
				expect(t).toMatchObject({ from: lineOnly ? 12 : 6, text: lineOnly ? "second" : "first" });
			}
			f.follow.setList(f.records());
			f.follow.measure({ inView: () => true, refAt: from => ({ x: 0, y: from < 12 ? 24 : 48 }), blockTop: from => from < 12 ? 24 : 48 });
			if (target) expect(f.follow.followsText(target.id)).toBe(true);
			if (undoing) {
				expect(pageImages(f.o, inlineInk)[0]?.y).toBe(pinned ? 36 : 12);
				expect(f.shown().points[0]).toMatchObject({ x: lineOnly ? 40 : 20, y: pinned ? 64 : 40 });
			}
			expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
		}
	});
}

it("F5 a released offset handed to a line reads back at the editor position in Reading view and print", async () => {
	const offset = opaque({ v: 3, id: "released", strokeIds: ["s"], ref: { x: 0, y: 0 },
		target: { kind: "image", image: "" }, shown: { dx: 3, dy: 20.125 } });
	const f = fixture([offset]);
	f.o.selection.selectExactly(["s"]);
	Object.assign(f.o, { attachAt: InkOverlayPlugin.prototype.attachAt });
	expect(await f.press()).toBe("attached");
	const pos = { x: 23, y: 60.125 };
	expect(f.shown().points[0]).toMatchObject(pos);
	const { data } = f.reopen();
	const spans = { lines: text.split("\n"), skip: [], blocks: [0, 1].map(i => ({
		lineStart: i, lineEnd: i, lineHeight: () => 24, box: () => ({ top: 24 * i, height: 24 }),
	})) };
	const records = data.attachments ?? [];
	const placed = shownStrokes(data.strokes, spans, 1, null, records);
	const print = printedImages([a], data.strokes, placed, records, spans, 1, null);
	expect.soft(placed[0]?.points[0]).toMatchObject(pos);
	expect(print.strokes[0]?.points[0]).toMatchObject(pos);
	expect(data.strokes[0]?.points[0]).toMatchObject({ x: 20, y: 40 });
});

for (const action of ["detach", "reassign"]) it("F7 refuse to return a rider to a moved picture after " + action, async () => {
	const f = fixture([ride()], [a, b]);
	f.o.selection.selectExactly(["s"], action === "detach" ? [] : [b.id]);
	if (action === "detach") expect(f.o.detachSelected()).toBe(true);
	else expect(await f.press()).toBe("attached");
	const prior = JSON.stringify(f.records());
	f.rec.images = [{ ...a, x: 150 }, b];
	expect(f.o.applyInkOp(invertInkOp(f.history[0]!))).toBe(false);
	expect(JSON.stringify(f.records())).toBe(prior);
});

it("F6 print and stored positions ignore strokeIds on a range pin", () => {
	const p = pin();
	if ("opaque" in p) Object.assign(p.raw, { strokeIds: ["s"], shown: { dx: 21, dy: 16 } });
	const s = make("s", 200);
	expect.soft(storedRides([s], [p])[0]).toBe(s);
	expect(printedImages([a], [s], [s], [p], null, 1, null).strokes[0]).toBe(s);
	if ("opaque" in p) p.raw.strokeIds = 42;
	expect(storedRides([s], [p])[0]).toBe(s);
});

for (const resize of [false, true]) it("F8 refresh peer ink beyond a picture on " + (resize ? "resize" : "drag"), () => {
	const f = fixture([ride()], [a], [make("s", 270)]);
	f.move(false, resize);
	expect(f.shown().points[0]?.x).toBe(290);
	expect(vi.mocked(f.o.repaintPath).mock.calls.some(([path, damage]) => path === f.path && !damage)).toBe(true);
});

it("F13 refusing an attach without a layout keeps the existing pin and ride", () => {
	const f = fixture([pin(), ride()]);
	const prior = JSON.stringify(f.records());
	f.o.lineAnchors.sig = null;
	expect(changeTies(f.o, inlineInk, f.path, new Map([[a.id, { target: line.target, ref: line.ref }]]))).toBe(false);
	expect(JSON.stringify(f.records())).toBe(prior);
	expect(f.history).toHaveLength(0);
});

for (const action of ["undo", "paste"]) it("F10 a cut line recovers its pin on " + action, () => {
	const f = pinEditor(false);
	const bytes = JSON.stringify(f.rec.strokes);
	f.dispatch({ changes: { from: 5, to: 12 } });
	if (action === "undo") expect(undo(f.o.view)).toBe(true);
	else f.dispatch({ changes: { from: 5, insert: "\nsecond" } });
	f.read();
	expect(f.raw().find(r => r.id === "pin")?.target).toMatchObject({ from: 6, to: 12, text: "second" });
	expect(f.anchors.follow.followsText("pin")).toBe(true);
	f.check(0);
	expect(JSON.stringify(f.rec.strokes)).toBe(bytes);
});

for (const peer of ["removed", "trimmed", "split", "none left"]) {
	it("B1 B3 Undo, Redo and Undo keep picture ink in order after a change below it: " + peer, () => {
		const f = fixture([ride(20)], [a], [make("A"), make("s"), make("B")]);
		const [cut] = inlineInk.takeLive(f.path, ["s"]);
		const inserted = [make("left"), make("right")], removed = [cut!.stroke];
		inlineInk.reinsertLive(f.path, [{ index: cut!.index, parent: "s", pieces: inserted }]);
		const split = f.o.stampInkIdentity({
			type: "replace", path: f.path, removed, removedAt: [cut!.index], inserted, insertedAt: [1, 2],
			...eraseRides(inlineInk, f.path, removed, inserted),
		});
		const lower = peer === "trimmed" ? ["end"] : peer === "split" ? ["a1", "a2"] : [];
		inlineInk.takeLive(f.path, peer === "none left" ? ["A", "B"] : ["A"]);
		inlineInk.reinsertLive(f.path, [{ index: 0, parent: "A", pieces: lower.map(id => make(id)) }]);
		if (peer === "none left") inlineInk.applyAddLive(f.path, [make("new")]);
		const above = peer === "none left" ? "new" : "B";
		for (const undoing of [true, false, true]) {
			expect(f.o.applyInkOp(undoing ? invertInkOp(split) : split)).toBe(true);
			const back = f.reopen(), middle = undoing ? ["s"] : ["left", "right"];
			expect.soft(back.data.strokes.map(s => s.id)).toEqual([...lower, ...middle, above]);
			for (const id of middle) expect(back.f.offsetOf(id)).toEqual({ dx: 20, dy: 0 });
		}
	});
}

for (const action of ["reattach", "split", "both", "two splits", "new file member"]) {
	it("B2 B4 a duplicate clear keeps the picture and offset after " + action + " and reopening", async () => {
		vi.stubGlobal("window", globalThis);
		const { o, path } = fixture([], [a, b]), id = "page";
		const page = { ...emptyPage(id), surface: "inline" as const, images: [a, b] };
		const original = action === "two splits" ? ["s", "t"] : ["s"];
		let bytes = serializePage({ ...page, strokes: original.map(key => strand(key, key === "t" ? 48 : 40, 1)), attachments: [sharedRide(original, "ride")] });
		const writes: string[] = [];
		const open = async () => {
			const ink = new InlineInkStore();
			ink.attachHost({ readPageId: () => id, claimId: async () => ({ pageId: id }),
				loadSidecar: async () => parsePage(bytes, id),
				scheduleSidecar: (_, data) => { bytes = serializePage(data); writes.push(bytes); }, notify: vi.fn() });
			await ink.ensureLoaded(path);
			return ink;
		};
		const ink = await open();
		ink.markDuplicateLocked(path, "copy.md");
		const move = { before: [a], after: [{ ...a, x: 30 }] };
		carryRides(ink.attachments(path), move, [], { groupOffset: () => null });
		expect(applyImageChange(ink.record(path), move)).toBe(true);
		ink.save(path);
		const ids = action === "two splits" ? ["s1", "s2", "t1", "t2"] :
			action === "new file member" || action === "reattach" ? ["s"] : ["left", "right"];
		const saved = action === "new file member" ? [...ids, "extra"] : ids;
		if (action !== "reattach") {
			bytes = serializePage({ ...page, strokes: saved.map(key => {
				const y = key.startsWith("t") ? 48 : 40;
				if (key === "s" || key === "extra") return strand(key, y, 1);
				return strand(key, y, 1, key === "left" || key.endsWith("1") ? [22, 26, 30, 31] : [33, 34, 38, 42]);
			}), attachments: [sharedRide(saved, "ride")] });
		}
		if (action !== "split") {
			o.selection.selectExactly(original, [b.id]);
			expect(changeTies(o, ink, path, new Map([[b.id, { target: line.target, ref: line.ref }]]))).toBe(true);
		}
		expect(writes).toHaveLength(0);
		ink.clearDuplicateLock(path);
		expect(await ink.settle()).toBe(true);
		expect(writes).toHaveLength(1);
		const again = await open(), follow = new AttachFollow();
		expect(again.strokes(path).map(s => s.id)).toEqual(saved);
		const owner = action === "split" ? a.id : b.id;
		const rides = again.attachments(path).flatMap(r => "opaque" in r && r.raw.strokeIds ? [r.raw] : []);
		if (action === "new file member") {
			expect(rides).toContainEqual(expect.objectContaining({ strokeIds: ["extra"], target: { kind: "image", image: a.id } }));
		}
		const attached = rides.filter(r => (r.target as { image: string }).image === owner);
		expect.soft(attached.flatMap(r => r.strokeIds)).toEqual(ids);
		for (const r of attached) expect(r.shown).toEqual({ dx: 20, dy: 0 });
		follow.setList(again.attachments(path));
		for (const key of ids) expect.soft(follow.offsetOf(key)).toEqual({ dx: 20, dy: 0 });
		const image = again.images(path).find(i => i.id === owner)!;
		const next = { before: [image], after: [{ ...image, x: image.x + 20 }] };
		carryRides(again.attachments(path), next, [], follow);
		expect(applyImageChange(again.record(path), next)).toBe(true);
		follow.setList(again.attachments(path));
		for (const key of ids) expect(follow.offsetOf(key)).toEqual({ dx: 40, dy: 0 });
	});
}

it("F10 a drag moves the pin with exactly the text that was cut", () => {
	const f = pinEditor(false);
	f.dispatch({ changes: [{ from: 0, insert: "second" }, { from: 6, to: 12 }] });
	f.read();
	expect(f.raw().find(r => r.id === "pin")?.target).toEqual(targetAt("secondfirst\n", 0, 6, "range"));
	f.check(-24);
});

for (const line of ["second here", "second elsewhere"]) {
	it("F10 a moved word needs its original line on paste of " + line, () => {
		const f = pinEditor(false);
		f.dispatch({ changes: { from: 12, insert: " here\nlast" } });
		f.dispatch({ changes: { from: 5, to: 17 } });
		f.dispatch({ changes: { from: 0, insert: line + "\n" } });
		f.read();
		const target = f.raw().find(r => r.id === "pin")?.target;
		if (line === "second here") {
			expect(target).toMatchObject({ from: 0, to: 6, text: "second" });
			f.check(-24);
		} else {
			expect(target).toMatchObject({ from: 5 + line.length + 1, to: 5 + line.length + 1 });
			expect(f.anchors.follow.followsText("pin")).toBe(false);
		}
	});
}

it("F3 a mapped history step restores the pinned copy when more than one line says the same thing", () => {
	const f = fixture([pin(), ride()]);
	f.o.selection.selectExactly([], [a.id]);
	expect(f.o.detachSelected()).toBe(true);
	const edit = ChangeSet.of({ from: 0, insert: text + "\n" }, text.length);
	const mapped = inkEffect.of(invertInkOp(f.history[0]!)).map(edit)!;
	Object.assign(f.o.view.state, { doc: Text.of(["first", "second", "first", "second"]) });
	expect(f.o.inkOpStands(mapped.value)).toBe(true);
	expect(f.o.applyInkOp(mapped.value)).toBe(true);
	expect(f.raw().find(r => r.id === "pin")?.target).toEqual(targetAt(text + "\n" + text, 13, 18, "range"));
});

it("F3 Undo refuses a pin that another pane reassigned to a different line", async () => {
	const f = fixture();
	expect(await f.press()).toBe("attached");
	f.rec.attachments = f.records().map(r => "opaque" in r && r.raw.image
		? opaque({ ...r.raw, target: targetAt(text, 6, 12, "range") }) : r);
	const before = JSON.stringify(f.records()), back = invertInkOp(f.history[0]!);
	expect(f.o.inkOpStands(back)).toBe(false);
	expect(f.o.applyInkOp(back)).toBe(false);
	expect(JSON.stringify(f.records())).toBe(before);
});

it("F5 an older line group keeps its previous Reading view and print placement", () => {
	const prior = { ...line, strokeIds: ["s"], id: "att-12345678", target: targetAt(text, 6, 12, "range"),
		probe: { id: "s", x: 20, y: 40 }, ref: { x: -3, y: 3.875 }, shown: { dx: 3, dy: 20.125 } };
	const { data } = fixture([prior]).reopen();
	const spans = { lines: text.split("\n"), skip: [], blocks: [0, 1].map(i => ({
		lineStart: i, lineEnd: i, lineHeight: () => 24, box: () => ({ top: 24 * i, height: 24 }),
	})) };
	const stored = JSON.stringify(data);
	const placed = shownStrokes(data.strokes, spans, 1, null, data.attachments);
	const printed = printedImages([a], data.strokes, placed, data.attachments ?? [], spans, 1, null);
	expect(placed[0]?.points[0]).toMatchObject({ x: 20, y: 40 });
	expect(printed.strokes[0]?.points[0]).toMatchObject({ x: 20, y: 40 });
	expect(JSON.stringify(data)).toBe(stored);
});

const cPic = { ...b, id: "imageC", y: 52, z: 2 };
const dPic = { ...b, id: "imageD", y: 72, z: 3 };
const pictures = [a, b, cPic, dPic];
type Placement = [string, number, number];
const placedOn = (image: string, dx = 0, dy = 0): Placement => [image, dx, dy];
function groupOn(image: string, ids: string[], id = "G", dx = 0, dy = 0) {
	return opaque({ v: 3, id, strokeIds: ids, target: { kind: "image", image },
		ref: { x: 10, y: 12 }, shown: { dx, dy } });
}

async function heldPage(strokes: InkStroke[], attachments: AttachmentData[], images = pictures, saveFirst: boolean | "pending" = false,
	holdBy: "lock" | "save" = "lock") {
	vi.stubGlobal("window", globalThis);
	let savesHeld = false;
	const { o, path, history } = fixture([], images, strokes);
	const id = "page", page = { ...emptyPage(id), surface: "inline" as const, images, strokes, attachments };
	let bytes = serializePage(page), unreadable = false;
	const landed = new WeakSet<object>();
	let pending = saveFirst === "pending";
	const writes: string[] = [], notify = vi.fn();
	const open = async () => {
		const store = new InlineInkStore();
		const session = new WeakMap<object, AbortSignal>();
		const verified = new WeakMap<AbortSignal, string>();
		const observe = (data: object, lifetime: AbortSignal) => {
			session.set(data, lifetime);
			return () => lifetime.aborted ? undefined : verified.get(lifetime);
		};
		store.attachHost({ readPageId: () => id, claimId: async () => ({ pageId: id }),
			loadSidecar: async () => {
				if (unreadable) throw new Error("read interrupted");
				return parsePage(bytes, id);
			},
			scheduleSidecar: (_, data) => {
				if (pending) { pending = false; return; }
				bytes = serializePage(data); writes.push(bytes); landed.add(data);
				const key = session.get(data);
				if (key && !key.aborted) verified.set(key, bytes);
			}, notify, copySaveHold: () => (savesHeld ? { used: false } : null),
			...(saveFirst ? { watchInlineSave: observe, sidecarLanded: (data: object) => landed.has(data) } : {}) });
		await store.ensureLoaded(path);
		return store;
	};
	const ink = await open();
	const hold = () => {
		if (holdBy === "save") savesHeld = true;
		else ink.markDuplicateLocked(path, "copy.md");
		writes.length = 0;
		return parsePage(bytes, id).data;
	};
	if (!saveFirst) hold();
	const shift = (image: string, dx: number, dy: number, store = ink) => {
		const from = store.images(path).find(i => i.id === image)!;
		const move = { before: [from], after: [{ ...from, x: from.x + dx, y: from.y + dy }] };
		const follow = new AttachFollow();
		follow.setList(store.attachments(path));
		carryRides(store.attachments(path), move, [], follow);
		expect(applyImageChange(store.record(path), move)).toBe(true);
		if (store === ink) store.save(path);
		return imageOp(path, move);
	};
	const tie = (ids: string[], image?: string) => {
		o.selection.selectExactly(ids, image ? [image] : []);
		const anchors = image ? new Map([[image, { target: line.target, ref: line.ref }]]) : undefined;
		expect(changeTies(o, ink, path, anchors)).toBe(true);
		return history.at(-1)!;
	};
	const replay = (op: InkOp) => {
		if (!("images" in op) || !op.images) throw new Error("Missing picture step");
		expect(applyImageChange(ink.record(path), op.images)).toBe(true);
		ink.save(path);
	};
	const peer = (changes: Partial<typeof page>) => { bytes = serializePage({ ...page, ...changes }); };
	const clear = async (expected: Record<string, Placement>, failures = 0, between?: () => void,
		added: InkStroke[] = []) => {
		const before = bytes;
		const original = parsePage(before, id).data;
		const packet = added.length ? serializePage({ ...original, strokes: [...original.strokes, ...added] }) : before;
		const saved = parsePage(packet, id).data, rawBefore = JSON.parse(packet);
		unreadable = failures > 0;
		if (unreadable) vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(writes).toHaveLength(0);
		if (savesHeld) {
			savesHeld = false;
			ink.markDuplicateLocked(path, "copy.md");
		}
		ink.clearDuplicateLock(path);
		await ink.settle();
		for (let n = failures; n > 0; --n) {
			expect(ink.record(path).damagedLocked).toBe(true);
			expect(writes).toHaveLength(0);
			expect(bytes).toBe(before);
			if (n === failures) between?.();
			unreadable = n > 1;
			const retry = ink.retryDamaged(ink.record(path));
			if (unreadable) await expect(retry).rejects.toThrow("read interrupted");
			else await retry;
			await ink.settle();
		}
		const raw = JSON.parse(bytes), again = await open();
		expect.soft(raw.strokes, "saved points and order").toEqual(rawBefore.strokes);
		expect.soft(again.strokes(path), "reopened points and order").toEqual(saved.strokes);
		type Group = { id: string, v: number, image?: string, strokeIds?: string[],
			target: { image?: string }, shown?: { dx: number, dy: number } };
		const check = (groups: Group[], where: string) => {
			expect.soft(new Set(groups.map(g => g.id)).size, where).toBe(groups.length);
			const membership: Record<string, Placement> = {};
			for (const g of groups) {
				const image = g.image || g.target.image;
				if (image) expect.soft(again.images(path).some(i => i.id === image), where + " missing picture").toBe(true);
				for (const key of g.strokeIds ?? []) {
					expect.soft(membership[key], where + " duplicate " + key).toBeUndefined();
					membership[key] = placedOn(g.v === 1 ? "line" : g.target.image!, g.shown?.dx, g.shown?.dy);
				}
			}
			expect.soft(membership, where).toEqual(expected);
		};
		check(raw.attachments ?? [], "file");
		check(again.attachments(path).map(r => "opaque" in r ? r.raw : r) as Group[], "reopen");
		const follow = new AttachFollow();
		const inspect = (moved: Set<string>) => {
			follow.setList(again.attachments(path));
			for (const s of saved.strokes) {
				const [owner, dx, dy] = expected[s.id] ?? ["", 0, 0];
				expect.soft(follow.offsetOf(s.id) ?? { dx: 0, dy: 0 }, s.id).toEqual({ dx: dx + Number(moved.has(owner)), dy });
			}
		};
		const moved = new Set<string>(), positions = [...again.images(path)];
		inspect(moved);
		for (const image of positions) {
			shift(image.id, 1, 0, again);
			moved.add(image.id);
			inspect(moved);
		}
		return { positions, raw, writes };
	};
	return { ink, o, path, shift, tie, replay, peer, clear, notify, hold };
}

function strand(id: string, y: number, createdAt: number, xs = [22, 26, 30, 34, 38, 42]) {
	return { ...make(id, xs[0], y, xs.at(-1)), createdAt,
		points: xs.map(x => ({ x, y, t: x - 22, pressure: 0.5 })) };
}
const pInk = strand("p", 40, 1), qInk = strand("q", 60, 2);
function pieces(s: InkStroke, left: string, right: string) {
	const part = (id: string, xs: number[]) => strand(id, s.points[0]!.y, s.createdAt, xs);
	return [part(left, [22, 26, 30, 31]), part(right, [33, 34, 38, 42])];
}

for (const [key, title] of [
	["P1a", "one destination keeps all four pieces"], ["P1b", "two pictures keep their own pieces"],
	["P1c", "only the selected pen stroke changes picture"], ["P1d", "all pieces follow the original picture"],
	["P1e", "a second cut preserves each proven piece"], ["P1f", "identical pen samples stay on their file picture"],
	["P1g", "new ink stays on the original picture"], ["P1h", "the other copy changed the picture"],
	["P1i", "a deleted stroke stays gone"], ["P1j", "adjacent strokes keep separate pictures"],
	["P1k first", "the other copy cut before attaching"], ["P1k last", "the other copy cut after attaching"],
	["P1l", "a shifted piece stays on the file picture"], ["P1m", "cut points alone prove nothing"],
	["P1n", "a whole stroke and cut pieces keep their pictures"], ["P1o", "a later move leaves an unproven sibling behind"],
	["P2a", "retry keeps one destination"], ["P2b", "retry keeps separate destinations"],
	["P2c", "retry keeps the original picture"], ["P2e", "two failed reads keep separate destinations"],
	["P2f", "no write before the successful read"], ["G3", "one stroke stays and one changes picture"],
	["G4 cut", "six pieces on three pictures"], ["G4 whole", "four pieces and one intact stroke"],
	["G4 retry cut", "six pieces after retry"], ["G4 retry whole", "four pieces and one intact stroke after retry"],
	["G12 cut", "a released stroke keeps its offset"], ["G12 gone", "a deleted release leaves the other picture intact"],
	["G14", "pieces of an earlier cut keep separate pictures"], ["G18", "equal shapes at different times"],
	["G18 adjacent", "adjacent equal shapes at different times"], ["G19", "indistinguishable strokes around loose ink"],
	["G20 trimmed", "opposite trims of identical ink"], ["G20 deleted", "one identical stroke gone"],
	["G20 both", "two cuts on identical ink"], ["G22", "a deleted sibling stays gone"],
] as const) it(key + " " + title + " after clearing a duplicate", async () => {
	const starts = (part: string) => key.startsWith(part);
	const identical = ["P1f", "G19", "G20"].some(starts), triple = starts("G4");
	const q = identical ? { ...pInk, id: "q" } : starts("G18") ? { ...pInk, id: "q", createdAt: 2 } :
		key === "G14" ? { ...qInk, createdAt: 1 } : qInk;
	const middle = key === "P1j" || key === "G18 adjacent" || starts("G20") ? [] : [make("u", 145, 35)];
	const extra = triple ? [strand("r", 80, 3)] : [];
	const f = await heldPage([pInk, ...middle, q, ...extra], [groupOn(a.id, triple ? ["p", "q", "r"] : ["q", "p"])]);
	const moved = starts("P") || starts("G12") || key === "G3" || triple;
	if (moved) f.shift(a.id, 20, 0);
	const dx = moved ? 20 : 0;
	const old = placedOn(a.id, dx), toB = placedOn(b.id, dx), toC = placedOn(cPic.id, dx, starts("P") ? 7 : 0);
	const single = ["P1a", "P2a", "P1h"].includes(key), none = key === "P1d" || key === "P2c" || key === "P2f";
	const partial = key === "G3" || key === "P1c";
	let left = pieces(pInk, "k7", "m2"), right = pieces(q, "x9", "b4");
	if (key === "P1e") left = [strand("j", 40, 1, [22, 23]), strand("z", 40, 1, [25, 26, 30, 31]), left[1]!];
	if (key === "P1l") left[1] = strand("m2", 50, 1, [33, 34, 38, 42]);
	if (key === "P1m" || key === "P1o") right[1] = strand("b4", 60, 2, [35, 37]);
	if (key === "P1n") right = [q];
	if (key === "P1i" || key === "G22" || key === "G20 deleted") right = [];
	if (key === "G20 trimmed") { left = left.slice(0, 1); right = right.slice(1); }
	if (key === "G12 gone") left = [];
	const third = triple && !key.endsWith("whole") ? pieces(extra[0]!, "r7", "r2") : extra;
	const added = key === "P1g" ? [strand("n", 72, 8)] : [];
	const file = () => f.peer({ strokes: [...left, ...middle, ...right, ...third, ...added],
		attachments: [groupOn(key === "P1h" ? dPic.id : a.id, [...left, ...right, ...third, ...added].map(s => s.id))] });
	if (key === "P1k first") file();
	if (single) f.tie(["p", "q"], b.id);
	else if (starts("G12")) f.tie(["p"]);
	else if (!none) {
		f.tie(["p"], b.id);
		if (!partial) {
			f.tie(["q"], cPic.id);
			if (starts("P")) f.shift(cPic.id, 0, 7);
		}
		if (triple) f.tie(["r"], dPic.id);
	}
	if (key !== "P1k first") file();
	const expected: Record<string, Placement> = {};
	for (const s of left) expected[s.id] = starts("G12") ? placedOn("", dx) : none || identical ? old : toB;
	for (const s of right) expected[s.id] = single ? toB : none || identical || partial || starts("G12") ? old : toC;
	for (const s of third) expected[s.id] = placedOn(dPic.id, dx);
	if (key === "P1l") expected.m2 = old;
	if (key === "P1m" || key === "P1o") expected.b4 = old;
	if (key === "P1g") expected.n = old;
	if (key === "P1h") for (const id of Object.keys(expected)) expected[id] = placedOn(dPic.id);
	await f.clear(expected, key === "P2e" ? 2 : starts("P2") || key.includes("retry") ? 1 : 0);
});

for (const [key, title] of [
	["G1", "a new picture owns the cut after retry"], ["P2d", "a whole stroke keeps its picture and move after retry"],
	["G5", "free pieces follow their new picture"], ["G6", "a whole stroke changes picture after retry"],
	["G11", "released pieces stay free"], ["G15", "a second cut keeps its picture after retry"],
	["G30b", "undo then redo before retry keeps the new picture"], ["G31", "two read failures keep the new picture"],
] as const) it(key + " " + title, async () => {
	const free = key === "G5", whole = key === "G6" || key === "P2d";
	const f = await heldPage([pInk], free ? [] : [groupOn(a.id, ["p"])]);
	const move = key === "P2d" || key === "G31";
	if (move) f.shift(a.id, 20, 0);
	const op = f.tie(["p"], key === "G11" ? undefined : b.id);
	if (free) f.shift(b.id, 20, 0);
	const strokes = whole ? [pInk] : pieces(pInk, "k7", "m2");
	if (key === "G15") strokes.splice(0, 1, strand("j", 40, 1, [22, 23]), strand("z", 40, 1, [25, 26, 30, 31]));
	if (!whole) f.peer({ strokes, attachments: free ? [] : [groupOn(a.id, strokes.map(s => s.id))] });
	const expected = Object.fromEntries(strokes.map(s => [s.id, placedOn(b.id, move || free ? 20 : 0)]));
	const { positions } = await f.clear(key === "G11" ? {} : expected, free || key === "G11" ? 0 : key === "G31" ? 2 : 1, () => {
		if (key === "G30b") { f.replay(invertInkOp(op)); f.replay(op); }
	});
	if (move) expect(positions.find(i => i.id === a.id)?.x).toBe(30);
});

it("G2 attaching twice to the same picture keeps both offsets", async () => {
	const f = await heldPage([pInk, qInk], [groupOn(a.id, ["p", "q"])]);
	f.tie(["p"], b.id);
	f.shift(b.id, 20, 0);
	f.tie(["q"], b.id);
	f.peer({ strokes: [...pieces(pInk, "k7", "m2"), ...pieces(qInk, "x9", "b4")],
		attachments: [groupOn(a.id, ["k7", "m2", "x9", "b4"])] });
	await f.clear({ k7: placedOn(b.id, 20), m2: placedOn(b.id, 20), x9: placedOn(b.id), b4: placedOn(b.id) });
});

it("G9 an unsaved picture move gives notice and returns after the read works", async () => {
	const f = await heldPage([], [], [a]);
	f.shift(a.id, 20, 0);
	f.notify.mockClear();
	const { positions } = await f.clear({}, 1, () => expect.soft(f.notify).toHaveBeenCalled());
	expect(positions).toEqual([{ ...a, x: 30 }]);
});

it("G10 the other copy released one stroke and kept the other on the moved picture", async () => {
	const f = await heldPage([pInk, qInk], [groupOn(a.id, ["p", "q"])]);
	f.shift(a.id, 20, 0);
	f.peer({ attachments: [groupOn(a.id, ["q"], "new-group")] });
	await f.clear({ q: placedOn(a.id, 20) });
});

it("G13a a picture stroke attached to a line stays with the line", async () => {
	const f = await heldPage([pInk], [groupOn(a.id, ["p"])]);
	expect(lineInstead(f.o, f.ink, f.path, [pInk], { ...line, strokeIds: ["p"] })).toBe(true);
	await f.clear({ p: placedOn("line") });
});

it("G7 attaching at a shifted line keeps the picture and rider at a single shift", async () => {
	const pinned = opaque({ v: 3, id: "old", image: b.id, target: line.target, ref: line.ref,
		layout: line.layout, probe: { id: b.id, x: b.x, y: b.y }, shown: { dx: 0, dy: 24 } });
	const f = await heldPage([pInk, qInk], [pinned, groupOn(b.id, ["q"], "other", 0, 24)]);
	f.tie(["p"], b.id);
	const { positions, raw } = await f.clear({ p: placedOn(b.id), q: placedOn(b.id, 0, 24) });
	expect(positions.find(i => i.id === b.id)?.y).toBe(b.y + 24);
	const pins = raw.attachments.filter((r: { image?: string }) => r.image === b.id);
	expect(pins).toHaveLength(1);
	expect(pins[0].shown?.dy ?? 0).toBe(0);
});

it("G8 the other copy moved the picture with its riders during an attach", async () => {
	const from = { ...b, x: 0, y: 0 }, to = { ...b, x: 200, y: 300 };
	const f = await heldPage([pInk, qInk], [groupOn(b.id, ["q"], "other")], [from]);
	f.tie(["p"], b.id);
	f.peer({ images: [to], attachments: [groupOn(b.id, ["q"], "other", 200, 300)] });
	const { positions } = await f.clear({ p: placedOn(b.id, 200, 300), q: placedOn(b.id, 200, 300) });
	expect(positions).toEqual([to]);
});

it("G23 attaching ink alone cannot bring a deleted picture back", async () => {
	const f = await heldPage([pInk], [], [b]);
	f.tie(["p"], b.id);
	f.peer({ images: [] });
	const { positions } = await f.clear({});
	expect(positions).toEqual([]);
});

it("G24 new ink on a deleted picture stays free where it was drawn", async () => {
	const f = await heldPage([], [], [b], false, "save"), s = make("drawn", 55, 44);
	f.ink.applyAddLive(f.path, [s]);
	expect(automaticRides(f.o, f.ink, f.path, [s])).toEqual([]);
	f.ink.save(f.path);
	f.peer({ images: [] });
	const { positions } = await f.clear({}, 0, undefined, [s]);
	expect(positions).toEqual([]);
});

for (const key of ["G26a", "G26b", "G30a"]) it(key + " undo leaves the other copy's picture move intact", async () => {
	const images = [a, b].map(i => ({ ...i, x: 0, y: 0 })), moved = key === "G26b" ? b.id : a.id;
	const groups = (dy: number) => [groupOn(a.id, ["p"], "G", 0, moved === a.id ? dy : 0),
		groupOn(b.id, ["q"], "other", 0, moved === b.id ? dy : 0)];
	const f = await heldPage([pInk, qInk], groups(0), images);
	const op = key === "G26a" ? f.shift(a.id, 100, 0) : f.tie(["p"], b.id);
	const undoHere = () => f.replay(invertInkOp(op));
	if (key !== "G30a") undoHere();
	const after = images.map(i => i.id === moved ? { ...i, y: 200 } : i);
	f.peer({ images: after, attachments: groups(200) });
	const { positions } = await f.clear({ p: placedOn(a.id, 0, moved === a.id ? 200 : 0),
		q: placedOn(b.id, 0, moved === b.id ? 200 : 0) }, key === "G30a" ? 1 : 0, undoHere);
	expect(positions).toEqual(after);
});

for (const [key, dx, dy] of [
	["P3a", 0, 20.125], ["P3b", 3, 0], ["P3c", 3, 20.125], ["P3d", 0, 20.125],
	["P3f", 0, 20.125], ["P3g", 0, 20.125], ["P3h down", 0, 0.0005],
	["P3h sideways", 0.0005, 0], ["P4c", 0, 1 / 3],
] as const) it(key + " ink handed to a line keeps its saved place in the editor, Reading view and print", async () => {
	const released = opaque({ v: 3, id: "released", strokeIds: ["s"], ref: { x: 0, y: 0 },
		target: { kind: "image", image: "" }, shown: { dx, dy } });
	const f = fixture([key === "P3f" ? ride() : released]);
	const { o } = f;
	if (key === "P3f") {
		o.selection.selectExactly([], [a.id]);
		o.dragBox = { box: o.selectionBounds()!, size: o.selection.size };
		o.dragIds = [];
		o.dragTotal = { dx, dy };
		o.dragHistoryIdentity = inlineInk.captureHistoryIdentity(f.path);
		expect(o.beginLassoSnapshot(f.rec.strokes.map(s => f.follow.shown(s) ?? s))).toBe(true);
		o.commitLiveDrag();
		o.selection.selectExactly(["s"]);
		expect(o.detachSelected()).toBe(true);
	}
	o.selection.selectExactly(["s"]);
	Object.assign(o, { attachAt: InkOverlayPlugin.prototype.attachAt });
	if (key === "P3d") Object.assign(o.view, { lineBlockAt: () => ({ top: 24 }) });
	expect(await f.press()).toBe("attached");
	const before = f.shown().points[0]!;
	if (key.startsWith("P3h")) {
		expect(before).toMatchObject({ x: 20, y: 40 });
	} else {
		expect(before.x).toBeCloseTo(20 + dx, 6);
		expect(before.y).toBeCloseTo(40 + dy, 6);
	}
	if (key !== "P3g") {
		o.selection.selectExactly([], [a.id]);
		expect(o.deleteSelectedInk().kind).toBe("deleted");
	}
	const { data, f: editor } = f.reopen();
	expect(data.images.length).toBe(Number(key === "P3g"));
	const top = (from: number) => key === "P3d" || from >= 6 ? 24 : 0;
	editor.measure({ inView: () => true, refAt: from => ({ x: 0, y: top(from) }), blockTop: top });
	const point = (editor.shown(data.strokes[0]!) ?? data.strokes[0]!).points[0]!;
	expect(point.x).toBeCloseTo(before.x, 2);
	expect(point.y).toBeCloseTo(before.y, 2);
	if (key === "P4c") expect(point.y).toBe(40.333);
	const bytes = serializePage(data), cold = parsePage(bytes, "page").data;
	const store = new InlineInkStore();
	store.record(f.path).images = cold.images;
	provideImages(store, {}, () => undefined);
	initEmbedInkAttachments(path => path === f.path ? cold.attachments ?? [] : []);
	try {
		for (const print of [false, true]) {
			const root = { ownerDocument: { defaultView: { matchMedia: () => ({ matches: print }) } } } as unknown as HTMLElement;
			const projected = placeStrokes(root, cold.strokes, undefined, 1, f.path);
			expect.soft(projected.strokes[0]?.points[0], print ? "print" : "Reading view").toEqual(point);
		}
		expect(cold.strokes[0]?.points[0]).toMatchObject({ x: 20, y: 40 });
		expect(serializePage(cold)).toBe(bytes);
	} finally {
		initEmbedInkAttachments(null);
		forgetImages();
	}
});

it("P3i plain ink returns the same strokes with an empty key", () => {
	const strokes = [make("loose")];
	const shown = placeStrokes({} as HTMLElement, strokes);
	expect(shown.strokes).toBe(strokes);
	expect(shown.key).toBe("");
});

it("G34 free ink inside a picture keeps its own place when the line moves in print", () => {
	const { data } = fixture([pin()]).reopen();
	const spans = { lines: text.split("\n"), skip: [], blocks: [0, 1].map(i => ({
		lineStart: i, lineEnd: i, lineHeight: () => 24, box: () => ({ top: 24 + 24 * i, height: 24 }),
	})) };
	const bytes = serializePage(data);
	const printed = printedImages(data.images, data.strokes, data.strokes, data.attachments ?? [], spans, 1, null);
	expect(printed.images[0]?.y).toBe(a.y + 24);
	expect(printed.strokes[0]).toBe(data.strokes[0]);
	expect(serializePage(data)).toBe(bytes);
	expect(parsePage(bytes, "page").data.strokes).toEqual(data.strokes);
});

it("P4a ordinary text keeps its two decimal page bytes", () => {
	const group = { ...line, ref: { x: 0, y: 3.875 }, shown: { dx: 0, dy: 20.125 } };
	const page = { ...emptyPage("page"), strokes: [make("linked"), make("fellow")] };
	const bytes = serializePage({ ...page, attachments: [group] });
	const expected = serializePage({ ...page, attachments: [{ ...group, ref: { x: 0, y: 3.88 }, shown: { dx: 0, dy: 20.13 } }] });
	expect(bytes).toBe(expected);
});

it("P4b picture coordinates keep the third decimal and opaque records stay untouched", () => {
	const image = { ...a, x: 3.875, y: 20.125 };
	const record = { v: 3, id: "ride", target: { kind: "image", image: a.id }, strokeIds: ["s"],
		ref: { x: 3.875, y: 20.125 }, shown: { dx: 1.125, dy: 0.333 }, extra: [0.12345] };
	const { data } = fixture([opaque(record)], [image]).reopen();
	expect(data.images).toEqual([image]);
	expect(data.attachments).toEqual([opaque(record)]);
});

for (const tied of [true, false]) for (const change of ["split", "unchanged", "unproven"]) {
	it("Undo restores " + (tied ? "picture ink" : "loose ink") + " above its " + change + " lower neighbour", async () => {
		const lower = strand("A", 40, 9), middle = { ...make("s"), color: "#ae1122" };
		const upper = { ...strand("B", 41, 11), color: "#55aabb" };
		const f = fixture([], [a], []), { rec, o } = f, prior = inlineInk.host;
		const id = "page", page = { ...emptyPage(id), surface: "inline" as const, images: [a] };
		let bytes = serializePage({ ...page, strokes: [lower, middle, upper], attachments: tied ? [ride(20)] : [] });
		try {
			inlineInk.attachHost({ readPageId: () => id, claimId: async () => ({ pageId: id }),
				loadSidecar: async () => parsePage(bytes, id), scheduleSidecar: vi.fn(), notify: vi.fn() });
			rec.pageId = id;
			await inlineInk.adoptSidecar(rec, id);
			f.follow.setList(f.records());
			expect(rec.strokes.map(s => s.id)).toEqual(["A", "s", "B"]);
			const undoCut = cutRider(f);
			expect(undoCut.type).toBe(tied ? "replace" : "add");
			const parts = change === "split" ? pieces(lower, "a1", "a2") :
				change === "unproven" ? [strand("unknown", 20, 9)] : [lower];
			if (change !== "unchanged") {
				bytes = serializePage({ ...page, strokes: [...parts, upper] });
				await inlineInk.adoptSidecar(rec, id);
			}
			const ids = parts.map(s => s.id);
			expect(rec.strokes.map(s => s.id)).toEqual([...ids, "B"]);
			for (const restore of [true, false, true]) {
				expect(o.applyInkOp(restore ? undoCut : invertInkOp(undoCut))).toBe(true);
				const expected = !restore ? [...ids, "B"] : change === "unproven" ? ["s", ...ids, "B"] : [...ids, "s", "B"];
				const back = f.reopen();
				expect.soft(rec.strokes.map(s => s.id)).toEqual(expected);
				expect.soft(back.data.strokes.map(s => s.id)).toEqual(expected);
				if (restore && tied) expect(back.f.offsetOf("s")).toEqual({ dx: 20, dy: 0 });
				if (restore && tied && change === "split") {
					const overlapping = back.data.strokes.filter(s => s.id === "s" || s.id === "a2");
					expect.soft(overlapping.at(-1)?.color).toBe(middle.color);
				}
			}
		} finally { inlineInk.host = prior; }
	});
}

for (const peer of ["split", "removed", "unchanged"]) {
	it("Undo a partial erase of loose ink after the lower stroke was " + peer, async () => {
		const lower = strand("A", 40, 9), upper = strand("B", 41, 11);
		const f = fixture([], [a], [lower, strand("s", 40, 1), upper]);
		const [cut] = inlineInk.takeLive(f.path, ["s"]);
		const inserted = pieces(cut!.stroke, "left", "right"), removed = [cut!.stroke];
		inlineInk.reinsertLive(f.path, [{ index: cut!.index, parent: "s", pieces: inserted }]);
		const split = f.o.stampInkIdentity({ type: "replace", path: f.path, removed, removedAt: [cut!.index],
			inserted, insertedAt: [1, 2], ...eraseRides(inlineInk, f.path, removed, inserted) });
		const below = peer === "removed" ? [] : peer === "split" ? ["a1", "a2"] : ["A"];
		if (peer !== "unchanged") inlineInk.takeLive(f.path, ["A"]);
		if (peer === "split") inlineInk.reinsertLive(f.path, [{ index: 0, parent: "A", pieces: pieces(lower, "a1", "a2") }]);
		for (const undoing of [true, false, true]) {
			expect(f.o.applyInkOp(undoing ? invertInkOp(split) : split)).toBe(true);
			const middle = undoing ? ["s"] : ["left", "right"];
			expect.soft(f.reopen().data.strokes.map(s => s.id)).toEqual([...below, ...middle, "B"]);
		}
	});
}

for (const tied of [false, true]) for (const change of ["identical", "distinct", "fraction", "integer", "shifted"]) {
	it((change === "identical" || change === "distinct" ? "R1" : "R2") + " Undo keeps " +
		(tied ? "picture ink" : "loose ink") + " in order after a file split with " + change + " samples", async () => {
		const lower = strand("A", change === "fraction" ? 40.004 : 40, 9);
		const middle = { ...make("s"), color: "#ae1122" }, upper = strand("B", 41, 11);
		const top = change === "identical" || change === "distinct" ?
			[strand("D", change === "identical" ? 40 : 60, 9)] : [];
		const drawn = change === "fraction" || change === "integer";
		const ink = [lower, middle, upper, ...top], attachments = tied ? [ride(20)] : [];
		const f = fixture(drawn ? attachments : [], [a], drawn ? ink : []), prior = inlineInk.host;
		const { rec, o } = f, id = "page";
		const page = { ...emptyPage(id), surface: "inline" as const, images: [a] };
		let bytes = serializePage({ ...page, strokes: ink, attachments });
		const landed = new WeakSet<object>();
		try {
			inlineInk.attachHost({ readPageId: () => id, claimId: async () => ({ pageId: id }),
				loadSidecar: async () => parsePage(bytes, id),
				scheduleSidecar: (_, data) => { bytes = serializePage(data); landed.add(data); },
				sidecarLanded: data => landed.has(data), notify: vi.fn() });
			rec.pageId = id;
			rec.load = "yes";
			if (drawn) {
				rec.basePage = page;
				inlineInk.schedule(rec);
			} else {
				await inlineInk.adoptSidecar(rec, id);
				f.follow.setList(f.records());
			}
			const file = parsePage(bytes, id).data;
			expect(file.strokes[0]?.points[0]?.y).toBe(40);
			if (change === "fraction") expect(rec.strokes[0]?.points[0]?.y).toBe(40.004);
			const undo = cutRider(f);
			inlineInk.schedule(rec);
			const saved = parsePage(bytes, id).data;
			const source = top.length ? saved.strokes.at(-1)! : saved.strokes[0]!;
			const children = pieces(source, "d1", "d2");
			if (change === "shifted") for (const s of children) for (const p of s.points) p.y += 0.01;
			const next = top.length ? [upper, ...children] : [...children, upper];
			bytes = serializePage({ ...page, strokes: next });
			await inlineInk.adoptSidecar(rec, id);
			const ids = next.map(s => s.id);
			expect(rec.strokes.map(s => s.id)).toEqual(ids);
			const restored = [...ids];
			restored.splice(top.length || change === "shifted" ? 0 : 2, 0, "s");
			for (const back of [true, false, true]) {
				expect(o.applyInkOp(back ? undo : invertInkOp(undo))).toBe(true);
				const result = f.reopen();
				expect.soft(result.data.strokes.map(s => s.id)).toEqual(back ? restored : ids);
				if (back && tied) expect(result.f.offsetOf("s")).toEqual({ dx: 20, dy: 0 });
			}
		} finally { inlineInk.host = prior; }
	});
}

for (const failures of [0, 1]) {
	const when = failures ? " after retry" : " on the first read";
	for (const riding of [false, true]) for (const dx of [-20, 10]) {
		it("R3 a saved picture " + (riding ? "with ink" : "alone") +
			(dx === -20 ? " moves back" : " moves farther") + when, async () => {
			const f = await heldPage(riding ? [pInk] : [], riding ? [groupOn(a.id, ["p"])] : [], [a], true);
			f.shift(a.id, 20, 0);
			await f.ink.settle();
			expect(f.hold().images[0]?.x).toBe(30);
			f.shift(a.id, dx, 0);
			const { positions } = await f.clear(riding ? { p: placedOn(a.id, 20 + dx) } : {}, failures);
			expect(positions[0]?.x).toBe(30 + dx);
		});
	}
	it("R3 a picture move still waiting for disk survives" + when, async () => {
		const f = await heldPage([pInk], [groupOn(a.id, ["p"])], [a], "pending");
		f.shift(a.id, 20, 0);
		await f.ink.settle();
		expect(f.hold().images[0]?.x).toBe(10);
		const { positions } = await f.clear({ p: placedOn(a.id, 20) }, failures);
		expect(positions[0]?.x).toBe(30);
	});
	for (const action of ["delete", "move", "unchanged place"]) {
		it("R4 attaching to a shifted picture keeps the other copy’s " + action + when, async () => {
			const pinned = opaque({ v: 3, id: "shift", image: b.id, target: line.target, ref: line.ref,
				layout: line.layout, probe: { id: b.id, x: b.x, y: b.y }, shown: { dx: 0, dy: 24 } });
			const f = await heldPage([pInk, qInk], [pinned, groupOn(b.id, ["q"], "other", 0, 24)], [b]);
			f.tie(["p"], b.id);
			expect(f.ink.images(f.path)[0]?.y).toBe(b.y + 24);
			const to = { ...b, x: b.x + 100, y: b.y + 200 };
			if (action === "delete") f.peer({ images: [], attachments: [groupOn("", ["q"], "other", 0, 24)] });
			if (action === "move") f.peer({ images: [to], attachments: [groupOn(b.id, ["q"], "other", 100, 200)] });
			const { positions, raw } = await f.clear(action === "delete" ? { q: placedOn("", 0, 24) } :
				action === "move" ? { p: placedOn(b.id, 100, 176), q: placedOn(b.id, 100, 200) } :
					{ p: placedOn(b.id), q: placedOn(b.id, 0, 24) }, failures);
			expect(positions).toEqual(action === "delete" ? [] : [action === "move" ? to : { ...b, y: b.y + 24 }]);
			if (action !== "unchanged place") expect(raw.attachments?.some((r: { image?: string }) => r.image === b.id)).toBeFalsy();
		});
	}
	for (const attach of [true, false]) {
		it("R5 moving a picture " + (attach ? "carries new attached ink" : "leaves new loose ink in place") + when, async () => {
			const f = await heldPage([], [], [a]);
			f.shift(a.id, 20, 0);
			expect(f.ink.record(f.path).attachments).toBeUndefined();
			f.peer({ strokes: [qInk], attachments: attach ? [groupOn(a.id, ["q"])] : [] });
			const { positions } = await f.clear(attach ? { q: placedOn(a.id, 20) } : {}, failures);
			expect(positions[0]?.x).toBe(30);
		});
	}
}

it("P4c a third of a unit is stored to three decimal places with the pen point intact", async () => {
	const f = fixture([groupOn("", ["s"], "released", 0, 1 / 3)]);
	f.o.selection.selectExactly(["s"]);
	Object.assign(f.o, { attachAt: InkOverlayPlugin.prototype.attachAt });
	expect(await f.press()).toBe("attached");
	const before = f.shown().points[0]!.y;
	const { data, f: follow } = f.reopen();
	follow.measure({ inView: () => true, refAt: () => ({ x: 0, y: 24 }), blockTop: () => 24 });
	const after = follow.shown(data.strokes[0]!)!.points[0]!.y;
	expect(before).toBe(40 + 1 / 3);
	expect(after).toBe(40.333);
	expect(before - after).toBeCloseTo(1 / 3000, 10);
	expect(data.strokes[0]!.points[0]!.y).toBe(40);
});
