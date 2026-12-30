import { EditorView } from "@codemirror/view";
import { EditorSelection, StateEffect } from "@codemirror/state";
import { Notice } from "obsidian";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { traceZoom } from "../diag/InkActionRows";
import { anchoredScroll, BESIDE_100, clampToReachable, fitInkBounds, type InkFitBounds, MAX_PINCH_SCALE, MAX_VIEWPORT_LAYOUT, tooNear } from "./PinchScale";
import { canvasForNote } from "./CanvasNoteOverride";
import { getRegularNoteZoomOn } from "./NoteZoomControlsMode";
import { validCameraScale, zoomScalesClientRects } from "./ZoomScale";
import { SHRINK_SCROLL_IDLE_MS, surfaceExtents, surfaceOriginInScroller } from "./SurfaceExtent";
import { scrollProbeExtent } from "./ScrollProbe";
import { armRasterProbe } from "./RasterProbe";
import { installMethods } from "./InstallMethods";
import { canvasNearX, pannedPages, placeRegularCamera, regularPanBounds, stepFromHere } from "./InkOverlayPanSettle";
import { holdEnd, keepEnd, settleAnchorAt, settleAnchorLines } from "./InkOverlayPinch";
import { heldLineTop } from "./HeldLineTop";
import { heightsKept } from "./HeightsFollowScale";
import { noteHeights } from "./InkOverlayMeasureHold";
import { picturesOver, stepComes } from "./SeenPicture";

export const settleLineApplied=new WeakMap<object,number>();
const canvasOffLandOwed=new WeakSet<object>();
const canvasOffLandFrame=new WeakMap<object,number>();
const CANVAS_OFF_LAND_FRAMES=60;
const CANVAS_OFF_PAN_LEFT=0.5;
const canvasOffKeepText=new WeakSet<object>();
const canvasOffKeepWriting=new WeakSet<object>();
const canvasOffStaleSample=new WeakSet<object>();
const CANVAS_OFF_TEXT_STILL=0.05;
type CanvasOffHold={top:number;writes:number;attempts:number;outcome:"pending"|"held"|"failed"|"ended";endedBy:string|null;stop:(()=>void)|null};
const canvasOffHolds=new WeakMap<object,CanvasOffHold>();
const CANVAS_OFF_HOLD_ATTEMPTS=4;
const CANVAS_OFF_HOLD_INPUT=["pointerdown","touchstart","wheel","keydown"] as const;
import { inlineInk, instances, SCALE_EPSILON, scrollExpansionEnabled, viewportScrollLifetime, type InkOverlayPlugin } from "./InkOverlay";
import { tl } from "../i18n/tl";
import { refreshPenOnlyGate } from "./PenOnlyTouch";
import { remeasureBlocks } from "../blocks/BlockHits";

const unsettledZoom = new WeakMap<InkOverlayPlugin, string>();
const waitingForBox = new WeakMap<InkOverlayPlugin, string>();

function renameZoomRoom(this: InkOverlayPlugin, before: string, after: string): void {
	if (unsettledZoom.get(this) === before) unsettledZoom.set(this, after);
	if (waitingForBox.get(this) === before) waitingForBox.set(this, after);
	if (this.noteCameraRestore === before) this.noteCameraRestore = after;
	if (this.panAnchorHold?.path === before) this.panAnchorHold.path = after;
	if (this.heldRaster?.path === before) this.heldRaster.path = after;
	if (!this.canvasMode && surfaceExtents.owesShrinkX(after)) scheduleRoomCheck(this, after);
}

const modePlacement = new WeakSet<InkOverlayPlugin>();

function placeAfterModeChange(pane: InkOverlayPlugin): void {
	if (!modePlacement.has(pane) || pane.frame?.locked || pane.builder || pane.inUpdate) return;
	modePlacement.delete(pane);
	if (pane.pinchGive) pane.finishPinchGive();
	if (pane.zoomCentre && !pane.regularPage) pane.syncRegularPage();
	if (!pane.viewportLayout && !pane.bounceState) return;
	pane.cancelOverscrollBounce();
	if (pane.canvasMode) {
		const near = canvasNearX(pane);
		if (pane.panX() > near || pane.panY() > 0) {
			pane.viewportPan.x = Math.min(near, pane.panX());
			pane.viewportPan.y = Math.min(0, pane.panY());
			pane.writeViewportPan();
		}
		return;
	}
	const page = pane.regularPage, layout = pane.viewportLayout;
	if (page && layout && pane.pinchScaleNow < 1 && pane.cssScale > 0) {
		const s = pane.view.scrollDOM;
		const width = (layout.width * layout.externalScale - layout.gutterScreen) / pane.cssScale;
		const height = layout.height * layout.externalScale / pane.cssScale;
		pane.clearViewportPan();
		pane.setViewportScroll(Math.max(0, Math.min(s.scrollLeft, page.width - width)),
			Math.max(0, Math.min(s.scrollTop, page.height - height)));
		if (!pane.commitDepth && pane.noteZoomOn()) pane.commitCameraScale(pane.pinchScaleNow, undefined, undefined, true);
		return;
	}
	const b = regularPanBounds(pane);
	if (!b) return;
	const x = Math.max(-b.nearX, Math.min(b.farX - b.gx, b.left - pane.panX()));
	const y = Math.max(0, Math.min(b.farY - b.gy, b.top - pane.panY()));
	placeRegularCamera(pane, x / b.scale, y / b.scale);
}

function clearLand(pane: InkOverlayPlugin): void {
	const raf = canvasOffLandFrame.get(pane);
	if (raf !== undefined) pane.winRef.cancelAnimationFrame(raf);
	canvasOffLandFrame.delete(pane);
	canvasOffLandOwed.delete(pane);
	canvasOffKeepText.delete(pane);
	canvasOffStaleSample.delete(pane);
	endCanvasOffHold(pane, "viewport-changed");
}

function leaveNoteZoom(this: InkOverlayPlugin): void {
	this.viewportGeneration++;
	this.retirePanSettle("note-left");
	clearLand(this);
	modePlacement.delete(this);
	this.canvasOffResetPending = false;
	unsettledZoom.delete(this);
	waitingForBox.delete(this);
	this.cancelZoomPreview(true);
	this.ignoreHeldPinch = !!this.router?.touchPos?.size;
	this.noteCameraRestore = null;
	if (this.noteCameraRestTimer != null) this.winRef.clearTimeout(this.noteCameraRestTimer);
	this.noteCameraRestTimer = null;
	if (this.shrinkIdleTimer != null) this.winRef.clearTimeout(this.shrinkIdleTimer);
	this.shrinkIdleTimer = null;
}

function usesZoomRoom(pane: InkOverlayPlugin, path: string | null): boolean {
	if (path && unsettledZoom.get(pane) === path) return true;
	const start = pane.pinchRefScale;
	if (start != null && (pane.pinchPreview || pane.pinchPaintedValid)) return true;
	return Math.abs((start ?? pane.pinchScaleNow) - 1) >= 1e-9;
}

function zoomedPeer(pane: InkOverlayPlugin, path: string): boolean {
	for (const other of instances) {
		if (other !== pane && other.filePath() === path && usesZoomRoom(other, path)) return true;
	}
	return false;
}

export function scheduleRoomCheck(pane: InkOverlayPlugin, path: string): void {
	if (pane.canvasMode || surfaceExtents.shrinkIsClear(path)) { pane.shrinkWhenScrollIsQuiet(); return; }
	if (pane.shrinkIdleTimer !== null) pane.winRef.clearTimeout(pane.shrinkIdleTimer);
	pane.shrinkIdleTimer = pane.winRef.setTimeout(() => {
		pane.shrinkIdleTimer = null;
		if (!pane.container || !pane.view.dom.isConnected || pane.filePath() !== path ||
			pane.canvasMode || !surfaceExtents.owesShrinkX(path)) return;
		if (usesZoomRoom(pane, path) || zoomedPeer(pane, path)) return;
		const s = pane.view.scrollDOM;
		if (!s.clientWidth || !s.clientHeight) {
			waitingForBox.set(pane, path);
			return;
		}
		waitingForBox.delete(pane);
		if (pane.frame.locked || pane.builder || pane.pinchDeferTimer || pane.panAnchorHold) {
			scheduleRoomCheck(pane, path);
			return;
		}
		pane.updateExtent(true);
	}, SHRINK_SCROLL_IDLE_MS);
}

export function releaseZoomRoom(pane: InkOverlayPlugin, path: string | null, leaving: boolean): void {
	const used = !leaving || usesZoomRoom(pane, path);
	unsettledZoom.delete(pane);
	waitingForBox.delete(pane);
	if (!path || pane.canvasMode || zoomedPeer(pane, path)) return;
	if (used) surfaceExtents.oweShrinkX(path);
	if (!surfaceExtents.owesShrinkX(path)) return;
	for (const other of instances) {
		if (other !== pane && other.container && other.filePath() === path) scheduleRoomCheck(other, path);
	}
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		renameZoomRoom(before: string, after: string): void;
		hostZoomSupported(): boolean;
		zoomFormAt(k:number): boolean;
		noteScrollbarUnscaled(): boolean;
		capturePaperOrigin(originTopInScroller:number, originLeftInScroller:number): void;
		ownsNoteViewport(): boolean;
		noteViewportOwnLines(): boolean;
		getNoteViewportState(): {zoom:number;busy:boolean;fitAvailable:boolean};
		ignoreHeldPinch?: boolean;
		leaveNoteZoom(): void;
		applyCanvasMode(): void;
		endZoomGestureInFlight(): void;
		retryCanvasOffReset(reason?: "input"): boolean;
		scheduleCanvasOffLand(): void;
		landCanvasOff(): "done"|"wait"|"busy"|"kept";
		canvasOffKeepOwed(): boolean;
		canvasOffScrollStale(): boolean;
		canvasOffScrollSampled(): void;
		canvasOffHoldReport(): {top:number;writes:number;attempts:number;outcome:string;endedBy:string|null}|null;
		canvasModeOn(): boolean;
		noteZoomOn(): boolean;
		zoomNoteBy(factor:number): boolean;
		resetNoteZoom(): boolean;
		zoomAroundCenter(next:number, rest?:boolean): boolean;
		centreSettleHold(next:number, rect:DOMRect): NonNullable<InkOverlayPlugin["panAnchorHold"]>|null;
		fitHandwriting(): "fit"|"empty"|"busy"|"unrepresentable";
		commitCameraScale(next:number, scroll?:{left:number;top:number;rest?:boolean;bottomGap?:number}, settleHold?:object|null, preserveScrollDemand?: boolean, bypassFloor?: boolean, restore?: boolean): boolean;
		payCommitRepaint(site?: string, inFrame?: boolean): void;
	}
}

 function hostZoomSupported(this: InkOverlayPlugin):boolean {
  if(typeof this.hostZoomSupport!=="boolean") {
   const css=(this.winRef as unknown as {CSS?:{supports?:(property:string,value:string)=>boolean}}).CSS;
   const supported=css?.supports?.("zoom","0.5")===true;
   const scaled=supported?zoomScalesClientRects(this.winRef):null;
   this.hostZoomSupport=scaled===null?supported:scaled;
  }
  return this.hostZoomSupport;
 }

 function zoomFormAt(this: InkOverlayPlugin, k:number):boolean {
  return !this.liveForm&&this.hostZoomSupported()&&!(k>1+SCALE_EPSILON);
 }

 function noteScrollbarUnscaled(this: InkOverlayPlugin):boolean {return this.viewportLayout!==null&&this.scrollbarUnscale!==null;}

 function capturePaperOrigin(this: InkOverlayPlugin, originTopInScroller:number,originLeftInScroller:number):void {
  if(this.pinchPreview)return;
  const top=originTopInScroller-this.view.scrollDOM.clientTop;
  const left=originLeftInScroller-this.view.scrollDOM.clientLeft;
  const scale=Number.isFinite(this.cssScale)&&this.cssScale>0?this.cssScale:1;
  const moved=(now:number,previous:number|null)=>Number.isFinite(now)&&(previous===null||Math.abs(now-previous)>=1/32/scale);
  const centre=this.zoomCentre||this.pageShiftAt(this.pinchScaleNow);
  const topMoved=moved(top,this.paperOriginLayout),leftMoved=moved(left,this.paperOriginLeft)||moved(centre,this.paperOriginCentre??null);
  if(topMoved)this.paperOriginLayout=top;
  if(leftMoved){this.paperOriginLeft=left;this.paperOriginCentre=centre;}
  if(topMoved||leftMoved)this.updatePaperSpacing();
  if(this.paperRewrapY!==0||this.paperColumnDrift!==0){this.paperRewrapY=0;this.paperColumnDrift=0;this.writePaperPan();}
 }

 function ownsNoteViewport(this: InkOverlayPlugin):boolean {return this.viewportLayout!==null;}
 function noteViewportOwnLines(this: InkOverlayPlugin):boolean {return this.viewportLayout?.ownLines===true;}

 function noteZoomOn(this: InkOverlayPlugin):boolean { return this.canvasMode||getRegularNoteZoomOn(); }

 function getNoteViewportState(this: InkOverlayPlugin):{zoom:number;busy:boolean;fitAvailable:boolean} {
  const path=this.filePath();
  const busy=!this.container || !path || !inlineInk.isLoaded(path) || inlineInk.deleteAllReadiness(path).kind==="unsettled" || this.frame.locked || this.builder!==null || this.mode!=="ink" || !this.noteZoomOn();
  return {zoom:this.pinchScaleNow,busy,fitAvailable:!busy&&this.scaleGeometryValid!==false};
 }

 function applyCanvasMode(this: InkOverlayPlugin):void {
  const path=this.filePath();
  const on=canvasForNote(path,scrollExpansionEnabled);
  const was=this.canvasMode;
  const disabling = !on && !getRegularNoteZoomOn();
  const used = usesZoomRoom(this,path);
  if ((disabling || was !== on) && this.router?.touchPos?.size) this.ignoreHeldPinch = true;
  if (disabling) {
   this.viewportGeneration++;
   this.retirePanSettle("zoom-off");
   this.cancelWheelZoomRun();
   if (this.frame?.locked || this.builder) this.pausePinchGive();
   else this.cancelZoomPreview();
   if (path && used) unsettledZoom.set(this,path);
  } else if (was !== on) this.endZoomGestureInFlight();
  this.canvasMode=on;
  if(was!==on && !disabling) {
   modePlacement.add(this);
   this.retirePanSettle("canvas-changed");
  }
  if(this.regularPage || (!on && !disabling && this.pinchScaleNow!==1))this.syncRegularPage();
  refreshPenOnlyGate(this);
  this.router?.setCanvasMomentumDisabled(on);
  placeAfterModeChange(this);
  this.canvasOffResetPending=false;
  this.applyColumnHold();
  if(!on){
   if(was&&path) surfaceExtents.oweShrinkX(path);
   if(disabling && (used || this.pinchPreview)) this.canvasOffResetPending=true;
   if(was){if(this.pinchScaleNow===1) canvasOffKeepText.add(this); else canvasOffKeepText.delete(this);}
   canvasOffLandOwed.add(this);
   this.retryCanvasOffReset();
   this.scheduleCanvasOffLand();
  } else {canvasOffLandOwed.delete(this);canvasOffKeepText.delete(this);}
  if(was!==on) remeasureBlocks(this.view);
  this.syncPageGuideBox();
  if(was!==on) this.scheduleRepaint("canvas-mode");
 }
 function endZoomGestureInFlight(this: InkOverlayPlugin):void {
  if(this.wheelZoomRun?.isLive) this.cancelWheelZoomRun();
  if(this.pinchRefScale==null && !this.pinchGive) return;
  if(this.frame.locked || this.builder){this.pausePinchGive();return;}
  if(this.pinchGive){this.finishPinchGive();return;}
  const anchor=this.pinchAnchor,constraint=anchor?.constraint;
  const at={x:constraint?.clientX??anchor?.targetX??anchor?.focalX??Number.NaN,y:constraint?.clientY??anchor?.targetY??anchor?.focalY??Number.NaN};
  this.pinchPending={next:Math.min(MAX_PINCH_SCALE,this.pinchPending?.next??this.pinchScaleNow)};
  this.pinchGiveEnding=true;
  try { this.pinch("end",1,at); } finally { this.pinchGiveEnding=false; }
 }
 function retryCanvasOffReset(this: InkOverlayPlugin, reason?: "input"):boolean {
  if(reason==="input" && (this.canvasMode || this.inUpdate || this.commitDepth || this.frame.locked ||
     this.builder || (!this.canvasOffResetPending && !modePlacement.has(this)))) return false;
  placeAfterModeChange(this);
  const waiting=waitingForBox.get(this);
  if(waiting && this.view.scrollDOM.clientWidth && this.view.scrollDOM.clientHeight){
   waitingForBox.delete(this);
   if(!this.canvasMode && this.filePath()===waiting && surfaceExtents.owesShrinkX(waiting)) scheduleRoomCheck(this,waiting);
  }
  if(this.pinchScaleNow>MAX_PINCH_SCALE && !this.pinchHeld() && !this.pinchGive && !this.inUpdate &&
     !this.commitDepth && !this.frame.locked && !this.builder && this.noteZoomOn())
   return this.zoomAroundCenter(MAX_PINCH_SCALE);
  if(!this.canvasOffResetPending){this.scheduleCanvasOffLand();return false;}
  if(this.canvasMode||(this.pinchScaleNow===1&&!unsettledZoom.has(this))){this.canvasOffResetPending=false;this.scheduleCanvasOffLand();return false;}
  if(this.inUpdate) {
   this.scheduleCanvasOffLand();
   return false;
  }
  if(!this.container||this.frame.locked||this.builder!==null) return false;
  if(this.pinchPreview || this.pinchGive || this.pinchRefScale != null) this.cancelZoomPreview();
  if(!this.zoomAroundCenter(1,true)) return false;
  this.canvasOffResetPending=false;
  this.scheduleCanvasOffLand();
  return true;
 }
 function scheduleCanvasOffLand(this: InkOverlayPlugin):void {
  if(!canvasOffLandOwed.has(this)||canvasOffLandFrame.has(this)) return;
  if(!this.view?.dom?.ownerDocument) return;
  const win=this.winRef;
  if(typeof win?.requestAnimationFrame!=="function") return;
  const ask=(left:number):void=>{
   canvasOffLandFrame.set(this,win.requestAnimationFrame(()=>{
    canvasOffLandFrame.delete(this);
    if(!this.canvasMode && this.container) placeAfterModeChange(this);
    if(this.canvasOffResetPending && !this.inUpdate && this.retryCanvasOffReset()) return;
    if(this.landCanvasOff()==="busy"&&left>1) ask(left-1);
   }));
  };
  ask(CANVAS_OFF_LAND_FRAMES);
 }
 function landCanvasOff(this: InkOverlayPlugin):"done"|"wait"|"busy"|"kept" {
  if(this.canvasMode||!this.container||!this.viewportLayout){canvasOffLandOwed.delete(this);canvasOffKeepText.delete(this);return "done";}
  if(this.pinchScaleNow!==1||this.canvasOffResetPending) return "wait";
  if(this.panAnchorHold||this.pinchPreview||this.bounceState||this.inUpdate||this.frame.locked||this.builder!==null) return "busy";
  const pan=this.viewportPan,scroller=this.view.scrollDOM,scale=this.cssScale>0?this.cssScale:1;
  if(pan&&(pan.x!==0||pan.y!==0)){
   const painted=():{x:number;y:number}=>({x:scroller.scrollLeft+(this.scrollResidual?.x??0),y:scroller.scrollTop+(this.scrollResidual?.y??0)});
   const before=painted();
   this.setViewportScroll(before.x-pan.x/scale,before.y-pan.y/scale);
   const after=painted();
   pan.x+=(after.x-before.x)*scale;pan.y+=(after.y-before.y)*scale;
   this.writeViewportPan();
   if(Math.abs(pan.x)>CANVAS_OFF_PAN_LEFT||Math.abs(pan.y)>CANVAS_OFF_PAN_LEFT) return "kept";
  }
  canvasOffLandOwed.delete(this);
  const mark=canvasOffKeepText.has(this)?canvasOffTextMark(this):null;
  canvasOffKeepText.delete(this);
  if(mark) canvasOffKeepWriting.add(this);
  const queued=this.inQueuedFrame;
  try{
   this.restoreViewportLayout();
   this.updatePaperSpacing();
   this.restingColumnMargin=null;this.columnMarginDebt=0;
   this.scrollExpansion?.rebase(scroller.scrollLeft,scroller.scrollTop);
   this.applyColumnHold();
   this.inQueuedFrame=true;
   this.handleResize();
   if(!this.standIn){this.landedDrawn=true;this.winRef.setTimeout(()=>{this.landedDrawn=false;},0);}
   if(mark) keepCanvasOffTextLeft(this,mark);
  }finally{
   this.inQueuedFrame=queued;
   if(mark){canvasOffKeepWriting.delete(this);canvasOffStaleSample.add(this);}
  }
  this.releaseBandMargin(scroller,(this.spacerLeft||0)+1);
  this.scheduleRepaint("canvas-mode");
  holdCanvasOffPlace(this);
  return "done";
 }
 function canvasOffKeepOwed(this: InkOverlayPlugin):boolean { return canvasOffKeepWriting.has(this)||(canvasOffKeepText.has(this)&&canvasOffLandOwed.has(this)&&!this.canvasMode&&!!this.container&&!!this.viewportLayout); }
 function canvasOffScrollStale(this: InkOverlayPlugin):boolean { return canvasOffStaleSample.has(this); }
 function canvasOffScrollSampled(this: InkOverlayPlugin):void { canvasOffStaleSample.delete(this); }
 function canvasOffTextMark(overlay:InkOverlayPlugin):{line:Element;left:number}|null {
  const scroller=overlay.view?.scrollDOM,content=overlay.view?.contentDOM;
  if(!scroller||!content||typeof scroller.getBoundingClientRect!=="function")return null;
  const pane=scroller.getBoundingClientRect();
  for(const line of Array.from(content.children)){
   if(!line.classList.contains("cm-line"))continue;
   const r=line.getBoundingClientRect();
   if(r.height>0&&r.bottom>pane.top&&r.top<pane.bottom)return {line,left:r.left};
  }
  return null;
 }
 function keepCanvasOffTextLeft(overlay:InkOverlayPlugin,mark:{line:Element;left:number}):void {
  if(!mark.line.isConnected)return;
  const scroller=overlay.view.scrollDOM;
  const shift=mark.line.getBoundingClientRect().left-mark.left;
  if(!Number.isFinite(shift)||Math.abs(shift)<CANVAS_OFF_TEXT_STILL)return;
  const ratio=scroller.offsetWidth>0?scroller.getBoundingClientRect().width/scroller.offsetWidth:1;
  const unit=Number.isFinite(ratio)&&ratio>0?ratio:1;
  overlay.setViewportScroll(scroller.scrollLeft+shift/unit,scroller.scrollTop);
 }
 function holdCanvasOffPlace(overlay:InkOverlayPlugin):void {
  endCanvasOffHold(overlay,"a new land");
  const view=overlay.view,scroller=view.scrollDOM,win=overlay.winRef;
  if(typeof win?.addEventListener!=="function"||!overlay.firstSettleConsumer())return;
  const last=view.lineBlockAt(view.state.doc.length);
  if(!(scroller.scrollTop*(view.scaleY||1)+8>last.bottom))return;
  const generation=overlay.viewportGeneration,file=overlay.lastFile,container=overlay.container;
  const hold:CanvasOffHold={top:scroller.scrollTop,writes:0,attempts:0,outcome:"pending",endedBy:null,stop:null};
  const owns=()=>canvasOffHolds.get(overlay)===hold&&hold.outcome==="pending"&&!overlay.canvasMode&&generation===overlay.viewportGeneration&&
   file===overlay.lastFile&&container===overlay.container&&!!container&&!overlay.retiring&&!overlay.frame.locked&&overlay.builder===null&&
   !overlay.panAnchorHold&&!overlay.viewportLayout&&overlay.pinchScaleNow===1;
  const range=overlay.ownScrollRange(EditorSelection.cursor(view.viewport.from),hold);
  if(!range)return;
  const request=EditorView.scrollIntoView(range,{x:"nearest",y:"nearest"});
  const lifetime=viewportScrollLifetime(view);
  const effects=lifetime.installed(view.state)?[request]:[request,StateEffect.appendConfig.of(lifetime.extension)];
  const input=(event:Event):void=>endCanvasOffHold(overlay,event.type);
  const listen={capture:true,passive:true} as const;
  for(const type of CANVAS_OFF_HOLD_INPUT)win.addEventListener(type,input,listen);
  hold.stop=()=>{for(const type of CANVAS_OFF_HOLD_INPUT)win.removeEventListener(type,input,listen);};
  canvasOffHolds.set(overlay,hold);
  const geometry=()=>[scroller.scrollLeft,scroller.scrollTop,scroller.scrollWidth,scroller.scrollHeight,view.contentHeight,view.viewport.from,view.viewport.to];
  const measure={key:hold,read:()=>owns()?geometry():null,write:(before:number[]|null)=>{
   if(!before||!owns()){endCanvasOffHold(overlay,"it lost the viewport");return;}
   if(scroller.scrollTop!==hold.top){overlay.setViewportScroll(scroller.scrollLeft,hold.top);hold.writes++;}
   const after=geometry();
   if(after.every((value,index)=>value===before[index])){
    if(scroller.scrollTop===hold.top){endCanvasOffHold(overlay,"a readback that needed nothing","held");return;}
    console.warn("Canvas off: the held place did not settle");endCanvasOffHold(overlay,"a write-back that changed nothing","failed");return;
   }
   if(++hold.attempts>=CANVAS_OFF_HOLD_ATTEMPTS){console.warn("Canvas off: the held place did not settle");endCanvasOffHold(overlay,"its last readback","failed");return;}
   view.requestMeasure(measure);
  }};
  lifetime.pending=hold;
  view.requestMeasure(measure);
  view.dispatch({effects,filter:false});
 }
 function endCanvasOffHold(overlay:InkOverlayPlugin,by:string,outcome:"held"|"failed"|"ended"="ended"):void {
  const hold=canvasOffHolds.get(overlay);
  if(!hold||hold.outcome!=="pending")return;
  hold.outcome=outcome;hold.endedBy=by;
  hold.stop?.();hold.stop=null;
  if(diagnosticsEnabled())scrollProbeExtent(`canvas-off hold ${outcome} by ${by}: held ${hold.top.toFixed(2)} actual ${overlay.view.scrollDOM.scrollTop.toFixed(2)}, ${hold.writes} write-backs, ${hold.attempts} readbacks that needed one`);
 }
 function canvasOffHoldReport(this: InkOverlayPlugin):{top:number;writes:number;attempts:number;outcome:string;endedBy:string|null}|null {
  const hold=canvasOffHolds.get(this);
  return hold?{top:hold.top,writes:hold.writes,attempts:hold.attempts,outcome:hold.outcome,endedBy:hold.endedBy}:null;
 }
 function canvasModeOn(this: InkOverlayPlugin):boolean { return this.canvasMode; }
 function zoomNoteBy(this: InkOverlayPlugin, factor:number):boolean {
  if(this.getNoteViewportState().busy||this.wheelZoomRun?.isLive||this.pinchHeld()||this.pinchGive||!Number.isFinite(factor)||factor<=0) return false;
  const next=Math.max(Math.min(this.zoomFloor,this.pinchScaleNow),Math.min(MAX_PINCH_SCALE,this.pinchScaleNow*factor));
  const snapped=Math.abs(next-1)<BESIDE_100;
  const at=snapped?1:next;
  if(at===this.pinchScaleNow || !snapped&&tooNear(this.pinchScaleNow,at)) return true;
  stepComes(this);
  return this.zoomAroundCenter(at,snapped);
 }
 function resetNoteZoom(this: InkOverlayPlugin):boolean {
  if(this.wheelZoomRun?.isLive||this.pinchHeld()||this.pinchGive) return false;
  picturesOver(this);
  if(!this.noteZoomOn()&&this.pinchScaleNow!==1&&!this.frame.locked&&this.builder===null) return this.zoomAroundCenter(1,true);
  return !this.getNoteViewportState().busy && this.zoomAroundCenter(1,true);
 }
 function zoomAroundCenter(this: InkOverlayPlugin, next:number, rest=false):boolean {
  const scroller=this.view.scrollDOM;
  if(next!==this.pinchScaleNow&&(this.panX()!==0||this.panY()!==0)&&!stepFromHere(this,next))this.clearViewportPan();
  const rect=scroller.getBoundingClientRect();
  const external=this.cssScale/this.pinchScaleNow;
  const left=scroller.scrollLeft+(rect.width/2)*(1/this.cssScale-1/(next*external));
  const hold=next!==this.pinchScaleNow?this.centreSettleHold(next,rect):null;
  const committed=this.commitCameraScale(next,{left:Number.isFinite(left)?left:0,top:anchoredScroll(scroller.scrollTop,rect.height/2,this.cssScale,next*external),rest},hold??undefined);
  if(!committed&&hold&&this.panAnchorHold===hold)this.retirePanSettle("the zoom commit was refused");
  return committed;
 }
 function centreSettleHold(this: InkOverlayPlugin, next:number, rect:DOMRect):NonNullable<InkOverlayPlugin["panAnchorHold"]>|null {
  if(!this.panSizer())return null;
  const x=rect.left+rect.width/2,y=rect.top+rect.height/2,scroller=this.view.scrollDOM;
  this.previewPanEngaged=false;
  const columnLocal=this.columnLocalAt(this.pinchScaleNow),origin=this.previewHostOrigin,contentTopLocal=this.contentTopLocalAt(this.pinchScaleNow);
  this.retirePanSettle("a zoom button");
  const hold:NonNullable<InkOverlayPlugin["panAnchorHold"]>={
   expansion:null,focalX:x,focalY:y,targetX:x,targetY:y,
   hostLeft:(origin?.valid?origin.left:rect.left)+this.panX(),hostTop:(origin?.valid?origin.top:rect.top)+this.panY(),
   columnLocal,contentTopLocal,fromScale:this.pinchScaleNow,scrollLeft:scroller.scrollLeft,scrollTop:scroller.scrollTop,toScale:next,
   generation:this.viewportGeneration+1,path:this.filePath(),container:this.container,
   left:scroller.scrollLeft,top:scroller.scrollTop,ready:false,outcome:"pending",attempts:0,request:null,issuance:[],
  };
  const held=settleAnchorAt(this,y);
  if(held)settleAnchorLines.set(hold,held);else keepEnd(this,hold);
  this.panAnchorHold=hold;
  return hold;
 }

 function fitHandwriting(this: InkOverlayPlugin):"fit"|"empty"|"busy"|"unrepresentable" {
  if(this.getNoteViewportState().busy||this.wheelZoomRun?.isLive||this.pinchHeld()||this.pinchGive) return "busy";
  const refuse=()=>{new Notice(tl("Handwriting: this ink cannot fit in the current view."));return "unrepresentable" as const;};
  const path=this.filePath()!;
  const scroller=this.view.scrollDOM,rect=scroller.getBoundingClientRect();
  const external=this.viewportLayout?.externalScale??this.cssScale/this.pinchScaleNow;
  const screenWidth=this.viewportLayout?this.viewportLayout.width*external:rect.width;
  const screenHeight=this.viewportLayout?this.viewportLayout.height*external:rect.height;
  const origin=surfaceOriginInScroller({contentLeftVisual:this.columnLeft(),documentTopVisual:this.documentTopUnpanned(),scrollRectLeft:rect.left,scrollRectTop:rect.top,scrollLeft:scroller.scrollLeft,scrollTop:scroller.scrollTop,scale:this.cssScale});
  const f=Number.isFinite(this.fontZoom)&&this.fontZoom>0?this.fontZoom:1;
  const reach={originLeftNote:-origin.left/f,originTopNote:-origin.top/f};
  let bounds:InkFitBounds|null=null,sawStroke=false;
  for(const stroke of this.noteStrokes(path)) {
   const b=stroke.bbox;
   if(![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<0||b.height<0) return refuse();
   sawStroke=true;
   const clipped=clampToReachable({x:b.x,y:b.y,width:b.width,height:b.height},reach);
   if(!clipped) continue;
   const right=clipped.x+clipped.width,bottom=clipped.y+clipped.height;
   if(!bounds) bounds={x:clipped.x,y:clipped.y,width:clipped.width,height:clipped.height};
   else {const endX=Math.max(bounds.x+bounds.width,right),endY=Math.max(bounds.y+bounds.height,bottom);bounds.x=Math.min(bounds.x,clipped.x);bounds.y=Math.min(bounds.y,clipped.y);bounds.width=endX-bounds.x;bounds.height=endY-bounds.y;}
  }
  if(sawStroke&&!bounds) return refuse();
  const plan=fitInkBounds({bounds,viewportWidthScreen:screenWidth,viewportHeightScreen:screenHeight,externalScale:external,fontZoom:this.fontZoom,marginScreen:24,zoomNow:this.pinchScaleNow});
  if(plan.kind==="unrepresentable") return refuse();
  picturesOver(this);
  if(!bounds) return this.commitCameraScale(1,{left:0,top:0})?"empty":refuse();
  const scale=external*plan.zoom;
  const left=Math.max(0,origin.left+(bounds.x+bounds.width/2)*f-screenWidth/scale/2);
  const top=Math.max(0,origin.top+(bounds.y+bounds.height/2)*f-screenHeight/scale/2);
  return this.commitCameraScale(plan.zoom,{left,top},undefined,false,true)?"fit":refuse();
 }

 function askForSettle(o:InkOverlayPlugin,hold:NonNullable<InkOverlayPlugin["panAnchorHold"]>,asked=0):void {
  o.winRef.requestAnimationFrame(()=>{
   if(asked>10||hold.outcome!=="pending"||!o.ownsPanSettle(hold)||o.pinchPreview)return;
   if(asked>0)o.view.requestMeasure();
   askForSettle(o,hold,asked+1);
  });
 }

 function endFreshLines(o:InkOverlayPlugin,painted:number):void {
  const measured=painted>0.995&&painted<1.005?1:painted;
  if(Math.abs(measured-o.view.scaleY)>0.005)o.lineAnchors?.transactionRead?.();
 }

 function commitCameraScale(this: InkOverlayPlugin, next:number,scroll?:{left:number;top:number;rest?:boolean;bottomGap?:number},settleHold?:object|null,preserveScrollDemand=false,bypassFloor=false,restore=false):boolean {
  this.commitDepth=(this.commitDepth||0)+1;
  try {
  if(next!==1 && !this.noteZoomOn()){
   this.canvasOffResetPending=true;
   canvasOffLandOwed.add(this);
   this.retryCanvasOffReset();
   return false;
  }
	this.restorePinchLayers();
  const pendingHold=this.panAnchorHold;
  const nested=this.commitDepth>1;
  const carry=!nested&&!this.inUpdate&&settleHold===undefined&&scroll===undefined&&!!pendingHold&&pendingHold.outcome==="pending"&&next===this.pinchScaleNow;
  if(carry)settleHold=pendingHold;
  else if(this.panAnchorHold!==settleHold)this.retirePanSettle(nested?"nested":this.inUpdate?"inside CodeMirror's update":settleHold===undefined?"a commit at a new scale or scroll":"another settle");
  if(!this.previewPaperSettling)this.endPreviewPaper("commit");
  const roomPath=this.lastPath;
  const usedZoomRoom=usesZoomRoom(this,roomPath);
  if(roomPath&&!this.canvasMode&&usedZoomRoom)unsettledZoom.set(this,roomPath);
  this.pinchPreview=false;
 if(!nested&&!this.previewPaperSettling&&next!==this.pinchScaleNow)noteHeights(this.view);
  endFreshLines(this,this.cssScale);
  this.releaseMeasures();
  if(this.frame.locked||this.scaleGeometryValid===false||(!bypassFloor&&next<this.zoomFloor&&!(next>=(this.pinchRefScale??this.pinchScaleNow)))||next>MAX_PINCH_SCALE||!validCameraScale(next,this.view.dom.clientWidth,this.view.dom.clientHeight))return false;
  const previous=this.pinchScaleNow,effective=this.cssScale/previous*next;
  if(!validCameraScale(effective)||!this.prepareViewportLayout())return false;
  const layout=this.viewportLayout!;
  const width=layout.width/next,height=layout.height/next;
  const target=scroll?{left:scroll.left,top:scroll.top}:{left:this.view.scrollDOM.scrollLeft,top:this.view.scrollDOM.scrollTop};
  const underflowLeft=Math.min(0,target.left);target.left=Math.max(0,target.left);
  const remembered = restore && !this.canvasMode && next > 1 ? scroll : undefined;
  if (remembered) target.top = Math.max(0, target.top);
  const writeTarget = () => {
   if (remembered && this.regularPage) { pannedPages.add(this.regularPage); placeRegularCamera(this, remembered.left, remembered.top, remembered.bottomGap); }
   else this.setViewportScroll(target.left, target.top);
  };
  if(scroll&&!this.panAnchorHold&&(this.panX()!==0||this.panY()!==0))this.clearViewportPan();
  if(![width,height,target.left,target.top].every(n=>Number.isFinite(n)&&n>=0&&n<=MAX_VIEWPORT_LAYOUT)||width===0||height===0)return false;
  if(next!==previous)this.router?.cameraTransformChanged();
  const generation=++this.viewportGeneration,path=this.filePath(),file=this.lastFile,canvas=this.canvasMode;
  if(next!==1)clearLand(this);
  this.reloadCameraSettlement=generation;
  const settled=()=>{if(this.reloadCameraSettlement===generation)this.reloadCameraSettlement=null;};
  if(carry&&pendingHold&&this.panAnchorHold===pendingHold)pendingHold.generation=generation;
  const hold=this.panAnchorHold, container=this.container;
  const owns=()=>generation===this.viewportGeneration&&file===this.lastFile&&canvas===this.canvasMode&&
   (path===this.filePath()||this.lastPath===this.filePath())&&(next===1||this.noteZoomOn())&&container===this.container&&!!container&&!this.retiring&&!this.frame.locked&&(!hold||this.ownsPanSettle(hold));
  const matchesScroll=()=>!hold||(this.view.scrollDOM.scrollLeft===hold.left&&this.view.scrollDOM.scrollTop===hold.top);
  const finish=()=>{settled();if(hold&&hold.generation===generation){if(hold.outcome==="pending")hold.outcome="cancelled";if(this.panAnchorHold===hold)this.retirePanSettle("its settle measure lost ownership or the scroll moved");}};
  const shownMargin=layout.columnLocal!==null&&!this.pinchPreview?this.paintedColumnMargin():null;
  if(this.restingColumnMargin===null&&layout.columnLocal!==null&&!this.pinchPreview)this.restingColumnMargin=shownMargin??this.appliedColumnMargin(previous);
  endFreshLines(this,effective);
  this.pinchScaleNow=next;this.cssScale=effective;this.scale=effective*this.fontZoom;
  this.updatePaperSpacing();
  this.refreshPenCursor();
  this.applyViewportBox(next);
  if(this.regularPage||(!this.canvasMode&&next!==1))this.syncRegularPage();
  this.scrollExpansion?.rebase(this.view.scrollDOM.scrollLeft,this.view.scrollDOM.scrollTop,preserveScrollDemand);
  this.bandMarginReleasePending=true;
  if(Math.abs(next-1)<1e-9&&usedZoomRoom)releaseZoomRoom(this,path,false);
  else unsettledZoom.delete(this);
  this.handleResize();if(this.syncBand()!=="none")this.handleResize();this.updateExtent(true,hold?.expansion??undefined);
  this.restColumnAgainstCurrentGrant(next,effective,shownMargin,!restore);
  target.left=this.ownLinesPageBoxScrollLeft(next,effective,target.left);
  if(!restore)target.left=Math.max(0,this.columnMarginDebtScrollLeft(effective,target.left+underflowLeft));
  if (this.columnFitsPane(next, effective)) { target.left = 0; if (scroll?.rest && hold) hold.columnLocal = null; }
  else if (scroll?.rest && this.columnFitsPane(next, effective, true)) { target.left = 0; if (hold) hold.columnLocal = null; }
  writeTarget();if(diagnosticsEnabled())scrollProbeExtent(`settle scroll target ${target.left.toFixed(2)},${target.top.toFixed(2)} actual ${this.view.scrollDOM.scrollLeft.toFixed(2)},${this.view.scrollDOM.scrollTop.toFixed(2)}`);this.reanchorPan();if(hold&&diagnosticsEnabled())this.traceSettlePaper("measure commit");
  const syncSettledBand=()=>{
   if(this.syncBand()!=="none")this.handleResize();
   for(let i=0;i<3&&hold&&!this.canvasMode&&owns()&&!matchesScroll();i++){this.reanchorPan();if(this.syncBand()!=="none")this.handleResize();}
  };
  syncSettledBand();
  if(!this.measureOutOfPane()){if(hold)settleAnchorLines.delete(hold);}else if(hold)holdEnd(this,hold);
  this.payCommitRepaint("first pass");
  if(diagnosticsEnabled())traceZoom(this,inlineInk,this.pinchRefScale??previous,next,this.pinchRefScale!==null);
  const settledLeft=this.view.scrollDOM.scrollLeft,settledTop=this.view.scrollDOM.scrollTop;
  if(hold && this.firstSettleConsumer()) {
   const range=this.ownScrollRange(EditorSelection.cursor(this.view.viewport.from),hold);
   if(!range){finish();return false;}
   const request=EditorView.scrollIntoView(range,{x:"nearest",y:"nearest"});
   hold.request=request;
   const lifetime=viewportScrollLifetime(this.view);
   lifetime.pending=hold;
   const effects=lifetime.installed(this.view.state)?[request]:[request,StateEffect.appendConfig.of(lifetime.extension)];
   hold.issuance=effects;
   const geometry=()=>[this.panX(),this.panY(),this.view.scrollDOM.scrollLeft,this.view.scrollDOM.scrollTop,this.view.scrollDOM.scrollWidth,this.view.scrollDOM.scrollHeight,this.view.contentHeight,this.view.viewport.from,this.view.viewport.to];
   const measure={key:this,read:()=>owns()&&matchesScroll()?geometry():null,write:(before:number[]|null)=>{
    if(!before||!owns()||!matchesScroll()){finish();return;}
    this.commitDepth=(this.commitDepth||0)+1;
    try{this.handleResize();this.updateExtent(true,hold?.expansion??undefined);
    const fingerLine=hold.toScale!==hold.fromScale?settleAnchorLines.get(hold):undefined;
    if(fingerLine){{const scaleY=this.view.scaleY||1,at=heldLineTop(this,fingerLine),moved=at.top-fingerLine.top-(settleLineApplied.get(hold)??0);
    const pixel=fingerLine.dpr>0&&fingerLine.paintScale>0?.5/(fingerLine.dpr*fingerLine.paintScale):0,band=(!at.painted&&Number.isFinite(this.cssScale)&&this.cssScale>0?Math.abs(fingerLine.top)*Math.abs(scaleY/this.cssScale-1):0)+pixel+1/16;
    if(Number.isFinite(moved)&&Math.abs(moved)>band){target.top=Math.max(0,Math.min(MAX_VIEWPORT_LAYOUT,target.top+moved));if(hold.contentTopLocal!==null)hold.contentTopLocal-=moved;settleLineApplied.set(hold,(settleLineApplied.get(hold)??0)+moved);}}}
    writeTarget();if(diagnosticsEnabled())scrollProbeExtent(`settle scroll target ${target.left.toFixed(2)},${target.top.toFixed(2)} actual ${this.view.scrollDOM.scrollLeft.toFixed(2)},${this.view.scrollDOM.scrollTop.toFixed(2)}`);this.reanchorPan();if(diagnosticsEnabled())this.traceSettlePaper(`measure attempt ${hold.attempts+1}`);
    syncSettledBand();}finally{this.commitDepth--;this.payCommitRepaint(`attempt ${hold.attempts+1}`,heightsKept(this.view));}
    this.scheduleRepaint("partial");
    const after=geometry();
    hold.ready=after.every((value,index)=>index<2?Math.abs(value-before[index]!)<1/64:value===before[index]);
    if(!hold.ready) {
     if(++hold.attempts>=4){hold.outcome="failed";console.warn("Pinch geometry did not converge");finish();}
     else this.view.requestMeasure(measure);
    } else {
     settled();
    }
   }};
   this.view.requestMeasure(measure);
   this.view.dispatch({effects,filter:false});
   if(!carry)askForSettle(this,hold);
  } else if(hold) {
   finish();
  } else {
  this.view.requestMeasure({key:this,read:()=>{
   const valid=owns()&&matchesScroll()&&(!!hold||(this.view.scrollDOM.scrollLeft===settledLeft&&this.view.scrollDOM.scrollTop===settledTop));

   return valid;
  },write:valid=>{
   if(!valid||!owns()||!matchesScroll()){finish();return;}
   this.handleResize();this.updateExtent(true);writeTarget();this.reanchorPan();
   if(this.syncBand()!=="none")this.handleResize();
   this.payCommitRepaint("write",heightsKept(this.view));
   this.scheduleRepaint("partial");
   const complete=()=>{
    if(!owns()){finish();return;}
    writeTarget();this.reanchorPan();
    this.updateExtent(true);this.reanchorPan();
    if(this.syncBand()!=="none")this.handleResize();
    this.payCommitRepaint("complete",heightsKept(this.view));
    this.scheduleRepaint("partial");
    finish();
   };
   queueMicrotask(()=>{
    if(!owns()||!matchesScroll()){finish();return;}
    complete();
   });
  }});
  }
  this.mobileTools?.refresh();
  this.noteZoomControls?.refresh();
  this.noteCameraMoved();
  if(!this.canvasMode&&next===1&&(restore||getRegularNoteZoomOn())){canvasOffLandOwed.add(this);this.scheduleCanvasOffLand();}
  if(next!==previous)armRasterProbe(this.winRef,this.view.dom);
  return true;
  } finally {
   this.commitDepth--;
   if(this.commitDepth===0)this.payCommitRepaint("finally");
  }
 }

 function payCommitRepaint(this: InkOverlayPlugin,site="unnamed",inFrame=false):void {
  if(!this.commitRepaintOwed)return;
  this.commitRepaintOwed=false;
  const queued=this.inQueuedFrame;
  if(this.builder===null&&this.mode==="ink"){this.wholePaintSite=site;if(inFrame)this.inQueuedFrame=true;try{this.repaint();}finally{this.wholePaintSite=null;this.inQueuedFrame=queued;}}
  else this.scheduleRepaint("resize");
 }

export function installZoomApi(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		renameZoomRoom,
		leaveNoteZoom,
		hostZoomSupported,
		zoomFormAt,
		noteScrollbarUnscaled,
		capturePaperOrigin,
		ownsNoteViewport,
		noteViewportOwnLines,
		getNoteViewportState,
		applyCanvasMode,
		endZoomGestureInFlight,
		retryCanvasOffReset,
		scheduleCanvasOffLand,
		landCanvasOff,
		canvasOffKeepOwed,
		canvasOffScrollStale,
		canvasOffScrollSampled,
		canvasOffHoldReport,
		canvasModeOn,
		noteZoomOn,
		zoomNoteBy,
		resetNoteZoom,
		zoomAroundCenter,
		centreSettleHold,
		fitHandwriting,
		commitCameraScale,
		payCommitRepaint,
	});
}
