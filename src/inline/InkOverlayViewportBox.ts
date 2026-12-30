import { installMethods } from "./InstallMethods";
import { Platform } from "obsidian";
import { contentOrigin, THEME_PLACED_BLOCKS } from "./ContentOrigin";
import { heightsFollowScale, leaveHeights } from "./HeightsFollowScale";
import { underSignature } from "./LineAnchor";
import { listIndentsAtZoom, releaseListIndents } from "./ListIndentInZoom";
import { pinsOf } from "../images/NoteImageFollow";
import { rasterScale, canvasLayerBox } from "./ZoomScale";
import { restInNewPane, standsFromLeft, writeGutterCounter } from "./InkOverlayPanSettle";
import { weScroll } from "./WhoScrolls";
import { inlineInk, PAN_FIT_SLACK_PX, SCALE_EPSILON, PAPER_PROPERTIES, type InkOverlayPlugin } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		restoreViewportLayout(): void;
		prepareViewportLayout(): boolean;
		scheduleViewportStyleRefresh(): void;
		refreshViewportColumn(): boolean;
		measureNaturalColumn(box: { width: number; height: number } | null): { column: number; columnBox: number; lineContent: number; sizerWidth: number; sizerMargin: number; gutterX: number; sizerColumn: boolean; columnInset: boolean; ownLines: boolean; left: string; right: string; columnLocal: number | null; columnReserve: number; columnPad: number; columnInner: number; columnAuto: { lineWidth: number; fixed: number; scrollbar: number } | null };
		measureColumnAuto(hostWidth: number, ownLineBox?: number | null): { lineWidth: number; fixed: number; scrollbar: number } | null;
		setViewportScroll(left: number, top: number): void;
		setScrollResidual(x: number, y: number, left: number, top: number): void;
		hostTransform(k: number): string;
		scrollbarUnscaleAt(k: number): number | null;
		scrollbarLocalAt(bar: number, k: number): number;
		placeCanvasLayers(): void;
		applyViewportBox(next: number, deferPaper?: boolean): void;
		columnAutoLeftAt(next: number): number;
		blockShiftAt(next: number): number;
		blockReachAt(k: number): number;
		pageShiftAt(k: number): number;
		measureBlockLeftEdge(): void;
		zoomCentre?: number;
		zoomCentreWritten?: string;
		zoomCentreSaved?: { value: string; priority: string };
		zoomCentreGutters?: { el: HTMLElement; moves: boolean };
		paperOriginCentre?: number;
		writeZoomCentre(lift?: boolean): void;
		writeGutterTravel(next: number, release?: boolean): void;
		columnGutterReserve?: number;
		applyColumnHold(): void;
		releaseColumnHold(): void;
		columnCssChanged(): void;
		columnChromeOwed?: boolean;
		columnChromeReread?: boolean;
		columnChromeReadScale?: number;
		zoomedText?: { width: number; fontPx: number };
		signatureUnread?: boolean;
		inkAwaitsWidth?: Set<string>;
		columnHeld?: number | null;
		columnCapped?: boolean;
		columnCapSizer?: number | null;
		columnHeldSizer?: boolean;
		columnCentredChrome?: number | null;
		columnChromeUnread?: boolean;
		columnFit?: {
			ro: ResizeObserver;
			room: number | null;
			sizer: number | null;
			content: number | null;
			chrome: number;
			short: number;
			trial: { from: number; by: number; short: number } | null;
			roomTold: boolean;
			moving: boolean;
			still: number;
			owed: boolean;
			frame: number;
		} | null;
	}
}

 function restoreViewportLayout(this: InkOverlayPlugin):void {
  this.pinchPreview=false;
  this.clearOwnPaperVars();
  this.releaseMeasures(true);
  this.clearViewportPan();
  this.clearPreviewInkOffset();
  this.hostTransformScale=null;this.scrollResidual={x:0,y:0,left:0,top:0};
  this.rasterColumnLocal=null; this.previewAnchorStale=false; this.clearDeferredRepaint();
  this.viewportGeneration++;
  this.viewportPaneObserver?.disconnect();this.viewportPaneObserver=null;
  this.aboveContentObserver?.disconnect();this.aboveContentObserver=null;
  this.viewportStyleObserver?.disconnect();this.viewportStyleObserver=null;
  this.viewportStyleDirty=null;
  if(this.viewportStyleFrame){this.winRef.cancelAnimationFrame(this.viewportStyleFrame);this.viewportStyleFrame=0;}
  const layout=this.viewportLayout;
  if(!layout) return;
  if(Math.abs(this.view.scaleY-layout.externalScale)>0.005)heightsFollowScale(this.view,()=>hasLoosePicture(this));else leaveHeights(this.view);
  this.paperRestZoom=layout.externalScale;
  const host=this.view.dom;
  host.classList.remove("handwriting-note-viewport","handwriting-note-viewport-own-lines","handwriting-note-viewport-held-box","handwriting-scrollbar-unscaled");this.scrollbarUnscale=null;this.viewportHeldBox=false;this.blockShiftStart=null;
  layout.parent.classList.remove("handwriting-note-viewport-pane");
  for(const [name,saved] of layout.styles) {
   if(saved.value) host.style.setProperty(name,saved.value,saved.priority); else host.style.removeProperty(name);
  }
  this.zoomCentre=0;this.writeZoomCentre();
  this.viewportLayout=null;
  releaseListIndents(this);
  this.removePageGuideBox();
 }

 function prepareViewportLayout(this: InkOverlayPlugin):boolean {
  const host=this.view.dom,parent=host.parentElement;
  if(!parent||!host.clientWidth||!host.clientHeight) return false;
  if(!this.viewportLayout) {
   const names=["width","height","transform","transform-origin","zoom","--handwriting-note-column-width","--handwriting-note-line-width","--handwriting-note-sizer-width","--handwriting-note-block-shift","--handwriting-note-column-margin-left","--handwriting-note-column-margin-right","--handwriting-column-margin-left","--handwriting-column-auto-left","--handwriting-paper-pitch","--handwriting-paper-rule","--handwriting-paper-dot","--handwriting-paper-phase","--handwriting-paper-phase-x","--handwriting-scrollbar-unscale"];
   const layout:NonNullable<InkOverlayPlugin["viewportLayout"]>={parent,paneWidth:parent.clientWidth,paneHeight:parent.clientHeight,externalScale:this.cssScale/this.pinchScaleNow,baseTransform:this.winRef.getComputedStyle(host).transform,baseZoom:(()=>{const z=Number.parseFloat(this.winRef.getComputedStyle(host).zoom);return Number.isFinite(z)&&z>0?z:1;})(),width:Number.parseFloat(this.winRef.getComputedStyle(host).width)||host.clientWidth,height:Number.parseFloat(this.winRef.getComputedStyle(host).height)||host.clientHeight,column:0,columnBox:0,lineContent:0,sizerWidth:0,sizerMargin:Number.NaN,gutterX:0,gutterScreen:0,sizerColumn:false,columnInset:false,ownLines:false,left:"",right:"",columnLocal:null,columnReserve:0,columnAuto:null,styles:new Map(names.map(n=>[n,{value:host.style.getPropertyValue(n),priority:host.style.getPropertyPriority(n)}]))};
   this.viewportLayout=layout;
   {
    const sc0=this.view.scrollDOM,r0=sc0.getBoundingClientRect();
    const st0=this.winRef.getComputedStyle(sc0);
    const bx0=(Number.parseFloat(st0.borderLeftWidth)||0)+(Number.parseFloat(st0.borderRightWidth)||0);
    const gl0=Math.max(0,sc0.offsetWidth-sc0.clientWidth-bx0);
    const gs0=sc0.offsetWidth>0&&r0.width>0?gl0*r0.width/sc0.offsetWidth:0;
    if(Number.isFinite(gs0)&&gs0>=0)layout.gutterScreen=gs0;
   }
   for(const name of PAPER_PROPERTIES){const saved=layout.styles.get(name);if(saved?.value&&!saved.priority&&saved.value===this.paperWritten?.get(name))layout.styles.delete(name);}
   const natural=this.measureNaturalColumn(null);
   layout.column=natural.column;layout.columnBox=natural.columnBox;layout.lineContent=natural.lineContent;layout.sizerWidth=natural.sizerWidth;layout.sizerMargin=natural.sizerMargin;layout.gutterX=natural.gutterX;layout.sizerColumn=natural.sizerColumn;layout.columnInset=natural.columnInset;layout.ownLines=natural.ownLines;layout.left=natural.left;layout.right=natural.right;layout.columnLocal=natural.columnLocal;layout.columnReserve=natural.columnReserve;layout.columnPad=natural.columnPad;layout.columnInner=natural.columnInner;layout.columnAuto=natural.columnAuto;
  }
  this.observeAboveContent();
  if(!this.viewportPaneObserver) {
   this.viewportPaneObserver=new ResizeObserver(()=>this.handleResize());
   this.viewportPaneObserver.observe(parent);
   const doc=host.ownerDocument;
   const stamp=()=>[doc.documentElement.className,doc.documentElement.getAttribute("style"),doc.body.className,doc.body.getAttribute("style"),Array.from(parent.classList).filter(token=>token!=="handwriting-note-viewport-pane").join(" "),parent.getAttribute("style")].join("|");
   this.viewportStyleStamp=stamp();
   this.viewportStyleObserver=new MutationObserver(records=>{
    const next=stamp();
    if(next===this.viewportStyleStamp&&!records.some(r=>doc.head.contains(r.target)))return;
    this.viewportStyleStamp=next;
    this.viewportStyleDirty={path:this.filePath(),container:this.container};
    this.scheduleViewportStyleRefresh();
   });
   this.viewportStyleObserver.observe(doc.head,{childList:true,subtree:true,characterData:true});
   for(const el of new Set([doc.documentElement,doc.body,parent]))this.viewportStyleObserver.observe(el,{attributes:true,attributeFilter:["class","style"]});
  }
  return true;
 }

 function scheduleViewportStyleRefresh(this: InkOverlayPlugin):void {
  if(!this.viewportStyleDirty||this.viewportStyleFrame)return;
  this.viewportStyleFrame=this.winRef.requestAnimationFrame(()=>{
   this.viewportStyleFrame=0;
   const dirty=this.viewportStyleDirty;
   if(!dirty)return;
   if(dirty.path!==this.filePath()||dirty.container!==this.container){this.viewportStyleDirty=null;return;}
   if(this.frame.locked||this.deferPinchRaster()||!this.viewportLayout?.parent.clientWidth||!this.viewportLayout.parent.clientHeight)return;
   if(this.refreshViewportColumn())this.viewportStyleDirty=null;
  });
 }

 function refreshViewportColumn(this: InkOverlayPlugin):boolean {
  const layout=this.viewportLayout;
  if(!layout||this.frame.locked||!this.container)return false;
  const scroller=this.view.scrollDOM;
  const savedLeft=scroller.scrollLeft,savedTop=scroller.scrollTop;
  if(this.columnChromeReread){
   this.columnChromeReread=false;
   this.columnCentredChrome=undefined;
   this.measureNaturalColumn({width:layout.width,height:layout.height});
   this.columnChromeReadScale=this.zoomFormAt(this.pinchScaleNow)?this.cssScale/this.pinchScaleNow:this.cssScale;
   try{this.applyColumnHold();}finally{this.columnChromeReadScale=undefined;}
  }
  const {column,columnBox,lineContent,sizerWidth,sizerMargin,gutterX,sizerColumn,columnInset,ownLines,left,right,columnLocal,columnReserve,columnPad,columnInner,columnAuto}=this.measureNaturalColumn({width:layout.width,height:layout.height});
  const changed=column!==layout.column||columnBox!==layout.columnBox||(ownLines&&(lineContent!==layout.lineContent||sizerWidth!==(layout.sizerWidth??0)||(Math.abs(sizerMargin)<=PAN_FIT_SLACK_PX)!==(Math.abs(layout.sizerMargin??Number.NaN)<=PAN_FIT_SLACK_PX)))||sizerColumn!==layout.sizerColumn||columnInset!==layout.columnInset||ownLines!==layout.ownLines||left!==layout.left||right!==layout.right||(columnLocal===null?null:columnLocal-columnReserve-columnPad-columnInner)!==this.columnMarginLocal(layout);
  if(column>0&&changed){layout.column=column;layout.columnBox=columnBox;layout.lineContent=lineContent;layout.sizerWidth=sizerWidth;layout.sizerMargin=sizerMargin;layout.gutterX=gutterX;layout.sizerColumn=sizerColumn;layout.columnInset=columnInset;layout.ownLines=ownLines;layout.left=left;layout.right=right;layout.columnLocal=columnLocal;layout.columnReserve=columnReserve;layout.columnPad=columnPad;layout.columnInner=columnInner;}
  if(column>0)layout.columnAuto=columnAuto;
  this.applyViewportBox(this.pinchScaleNow);
  scroller.scrollLeft=savedLeft;scroller.scrollTop=savedTop;
  if(column>0&&changed&&this.commitCameraScale(this.pinchScaleNow, undefined, undefined, true))restInNewPane(this);
  return column>0;
 }

 function measureNaturalColumn(this: InkOverlayPlugin, box:{width:number;height:number}|null):{column:number;columnBox:number;lineContent:number;sizerWidth:number;sizerMargin:number;gutterX:number;sizerColumn:boolean;columnInset:boolean;ownLines:boolean;left:string;right:string;columnLocal:number|null;columnReserve:number;columnPad:number;columnInner:number;columnAuto:{lineWidth:number;fixed:number;scrollbar:number}|null} {
  const layout=this.viewportLayout!,host=this.view.dom,scroller=this.view.scrollDOM;
  if(box) {
   host.classList.remove("handwriting-note-viewport");
   host.setCssStyles({width:`${box.width}px`,height:`${box.height}px`});
   const saved=layout.styles.get("zoom");
   if(saved?.value)host.style.setProperty("zoom",saved.value,saved.priority);else host.style.removeProperty("zoom");
   this.writeZoomCentre(true);
  }
  const rectScale=!box||this.zoomFormAt(this.pinchScaleNow)?this.cssScale/this.pinchScaleNow:this.cssScale;
  if(!this.canvasMode&&(box||(this.columnCapped&&this.columnFit&&this.columnHeld!-this.view.contentDOM.offsetWidth-this.columnFit.short>=1))) {
   this.columnChromeReadScale=rectScale;
   try{this.releaseColumnHold();this.applyColumnHold();}finally{this.columnChromeReadScale=undefined;}
  }
  this.blockLeftEdge=Infinity;this.blockLeftDirty=true;
  const style=this.winRef.getComputedStyle(this.view.contentDOM);
  const sizer=this.panSizer();
  const column=this.view.contentDOM.offsetWidth;
  const text={width:column,fontPx:Number.parseFloat(style.fontSize)};
  if(!box||this.pinchScaleNow!==1){
   this.zoomedText=column>0&&text.fontPx>0&&this.lineAnchors&&!underSignature(text,this.lineAnchors.sig)?text:undefined;
   if(this.zoomedText)this.requestLineSignature();
  }
  const natural=contentOrigin(this.view.contentDOM);
  const hostRect=host.getBoundingClientRect();
  if(!box&&this.previewHostOrigin){this.previewHostOrigin.left=hostRect.left;this.previewHostOrigin.top=hostRect.top;this.previewHostOrigin.valid=true;}
  const panPainted=box&&this.cssScale>0?this.panX()*rectScale/this.cssScale:this.panX();
  const columnLocal=(box?this.ownedColumnLayoutLeft(natural.line):null) ?? (natural.left===null?null:(natural.left-panPainted-hostRect.left)/rectScale+scroller.scrollLeft);
  const lineBox=natural.line instanceof HTMLElement?natural.line.offsetWidth:0;
  const lineContent=(()=>{if(!(natural.line instanceof HTMLElement)||!(lineBox>0))return 0;const ls=this.winRef.getComputedStyle(natural.line);if(ls.boxSizing==="border-box")return lineBox;const edge=(Number.parseFloat(ls.paddingLeft)||0)+(Number.parseFloat(ls.paddingRight)||0)+(Number.parseFloat(ls.borderLeftWidth)||0)+(Number.parseFloat(ls.borderRightWidth)||0);return Math.max(0,lineBox-edge);})();
  const sizerStyle=sizer instanceof HTMLElement?this.winRef.getComputedStyle(sizer):null;
  const sizerWidth=(()=>{if(!sizerStyle)return 0;const w=Number.parseFloat(sizerStyle.width);return Number.isFinite(w)&&w>0?w:0;})();
  const sizerMargin=sizerStyle?Number.parseFloat(sizerStyle.marginLeft):Number.NaN;
  const sr=scroller.getBoundingClientRect(),ss=this.winRef.getComputedStyle(scroller);
  const border=(Number.parseFloat(ss.borderLeftWidth)||0)+(Number.parseFloat(ss.borderRightWidth)||0);
  const gutterLocal=Math.max(0,scroller.offsetWidth-scroller.clientWidth-border);
  const gutterX=scroller.offsetWidth>0&&sr.width>0?gutterLocal*sr.width/scroller.offsetWidth:0;
  const sizerLeft=sizer?sizer.offsetLeft:null;
  const columnPad=Math.max(0,Number.parseFloat(ss.paddingLeft)||0);
  const columnReserve=this.leftReserveHeld>0?this.leftReserveHeld:0;
  const plainSizerColumn=columnLocal!==null&&sizerLeft!==null&&Math.abs(sizerLeft-(columnLocal-columnReserve))<=PAN_FIT_SLACK_PX;
  const columnBoxLocal=lineBox>0?lineBox:column;
  const columnInset=columnBoxLocal>0&&scroller.clientWidth>0&&columnBoxLocal<=scroller.clientWidth-PAN_FIT_SLACK_PX;
  const heldSizer=this.view.dom.parentElement?.classList?.contains?.(COLUMN_HELD_SIZER_CLASS)===true;
  const ownLines=columnInset&&sizerLeft!==null&&(Math.abs(sizerLeft)<=PAN_FIT_SLACK_PX||heldSizer)&&columnLocal!==null&&columnLocal>PAN_FIT_SLACK_PX;
  const nested=!plainSizerColumn&&!ownLines&&sizer&&columnLocal!==null&&sizerLeft!==null&&natural.left!==null&&rectScale>0?sizer.querySelector?.<HTMLElement>(":scope > .cm-contentContainer > .cm-gutters")??null:null;
  const inset=!!nested&&nested.offsetWidth>0&&this.winRef.getComputedStyle(nested).position!=="absolute"||!!this.columnCapped&&!ownLines&&!plainSizerColumn&&!!sizer&&natural.left!==null&&rectScale>0;
  const inner=inset?(natural.left!-sizer!.getBoundingClientRect().left)/rectScale:0;
  const columnInner=Number.isFinite(inner)&&inner>PAN_FIT_SLACK_PX&&Math.abs(sizerLeft!-(columnLocal!-columnReserve-inner))<=PAN_FIT_SLACK_PX?inner:0;
  const sizerColumn=plainSizerColumn||columnInner>0;
  {const g=this.view.dom.querySelector?.<HTMLElement>(".cm-gutters"),gr=g?.getBoundingClientRect?.(),cr=this.view.contentDOM.getBoundingClientRect?.();const reach=gr&&cr&&gr.width>0&&rectScale>0?(gr.right-cr.left)/rectScale:0;this.columnGutterReserve=Number.isFinite(reach)&&reach>0?reach:0;}
  if(heldSizer){const g=this.view.dom.querySelector?.<HTMLElement>(".cm-gutters"),gr=g?.getBoundingClientRect?.(),out=!!g&&this.winRef.getComputedStyle(g).position==="absolute";const own=out&&gr&&gr.width>0&&rectScale>0?gr.width/rectScale:0;this.columnGutterReserve=Number.isFinite(own)&&own>0?own:0;}
  return {column,columnBox:columnBoxLocal,lineContent,sizerWidth,sizerMargin,gutterX:Number.isFinite(gutterX)?gutterX:0,sizerColumn,columnInset,ownLines,left:style.marginLeft,right:style.marginRight,columnLocal,columnReserve,columnPad,columnInner,columnAuto:this.measureColumnAuto(box?box.width:layout.width,ownLines?columnBoxLocal:null)};
 }

 function measureColumnAuto(this: InkOverlayPlugin, hostWidth:number,ownLineBox:number|null=null):{lineWidth:number;fixed:number;scrollbar:number}|null {
  const host=this.view.dom,scroller=this.view.scrollDOM,sizer=this.panSizer();
  if(!sizer||!(hostWidth>0)||typeof host.getBoundingClientRect!=="function"||typeof scroller?.getBoundingClientRect!=="function")return null;
  const px=(value:string|undefined):number|null=>{const m=/^\s*(\d*\.?\d+)px\s*$/.exec(value??"");return m?Number(m[1]):null;};
  const sizerStyle=this.winRef.getComputedStyle(sizer);
  const lineWidth=(ownLineBox!==null&&ownLineBox>0?ownLineBox:null)??(this.columnCapped?px(sizerStyle.maxWidth):null)??px(sizerStyle.getPropertyValue?.("--file-line-width"))??px(sizerStyle.maxWidth);
  const hostRect=host.getBoundingClientRect().width;
  if(lineWidth===null||!(hostRect>0))return null;
  const s=this.winRef.getComputedStyle(scroller);
  const edge=(Number.parseFloat(s.borderLeftWidth)||0)+(Number.parseFloat(s.borderRightWidth)||0)+(Number.parseFloat(s.paddingLeft)||0)+(Number.parseFloat(s.paddingRight)||0);
  const scrollerLocal=scroller.getBoundingClientRect().width*hostWidth/hostRect;
  const bar=Math.max(0,scroller.offsetWidth-scroller.clientWidth-(Number.parseFloat(s.borderLeftWidth)||0)-(Number.parseFloat(s.borderRightWidth)||0));
  return {lineWidth,fixed:Math.max(0,hostWidth-scrollerLocal)+edge,scrollbar:bar};
 }

 function zoomCentreAt(o: InkOverlayPlugin, next:number):number {
  const layout=o.viewportLayout;
  const path=layout&&!o.canvasMode&&next<1-SCALE_EPSILON&&o.noteZoomOn()?o.filePath():null;
  if(!path||!layout)return 0;
  const scale=layout.externalScale*next;
  const client=(layout.width*layout.externalScale-layout.gutterScreen)/scale;
  const by=Math.round((client-o.regularPageWidth(path))/2*64)/64;
  return Number.isFinite(by)&&by>0?by:0;
 }

 function writeZoomCentre(this: InkOverlayPlugin, lift=false):void {
  const scroller=this.view?.scrollDOM;
  if(!scroller?.style)return;
  const by=!lift&&this.viewportLayout&&this.zoomCentre!==undefined&&this.zoomCentre>0?this.zoomCentre:0;
  const pad=by>0?`${(this.viewportLayout!.columnPad??0)+by}px`:"";
  if(pad!==(this.zoomCentreWritten??"")){
   if(this.zoomCentreSaved===undefined)this.zoomCentreSaved={value:scroller.style.getPropertyValue("padding-left"),priority:scroller.style.getPropertyPriority("padding-left")};
   if(pad)scroller.style.setProperty("padding-left",pad,"important");
   else{const saved=this.zoomCentreSaved;if(saved?.value)scroller.style.setProperty("padding-left",saved.value,saved.priority);else scroller.style.removeProperty("padding-left");this.zoomCentreSaved=undefined;}
   this.zoomCentreWritten=pad;this.zoomCentreNow=by;writeGutterCounter(this);
  }
  if(!lift){
   const page=this.regularPage,at=by>0?by:this.pageShiftAt(this.pinchScaleNow),left=at?`${at}px`:"";
   if(page&&page.el.style.left!==left)page.el.style.left=left;
  }
  let gutters=this.zoomCentreGutters;
  if(by>0&&!gutters?.el.isConnected){
   if(gutters)gutters.el.style.removeProperty("translate");
   const el=scroller.querySelector?.<HTMLElement>(":scope > .cm-gutters, :scope > .cm-sizer > .cm-contentContainer > .cm-gutters")??null;
   const position=el?.style?this.winRef.getComputedStyle(el).position:"";
   gutters=el?.style?{el,moves:(position==="absolute"||position==="fixed")&&standsFromLeft(el)}:undefined;
   this.zoomCentreGutters=gutters;
  }
  if(gutters){
   const shift=by>0&&gutters.moves?`${by}px 0px`:"";
   if(gutters.el.style.translate!==shift)gutters.el.style.translate=shift;
   if(by<=0)this.zoomCentreGutters=undefined;
  }
 }

 function setViewportScroll(this: InkOverlayPlugin, left:number,top:number):void {
  const scroller=this.view.scrollDOM;
  weScroll(scroller);
  scroller.scrollLeft=left;scroller.scrollTop=top;
  const keptLeft=scroller.scrollLeft,keptTop=scroller.scrollTop;
  const part=(want:number,kept:number,max:number):number=>{
   const d=want-kept;
   return Math.abs(d)<1&&!(kept<=0&&want<0)&&!(kept>=max&&want>max)?d:0;
  };
  const x=this.hostTransformScale==null?0:part(left,keptLeft,scroller.scrollWidth-scroller.clientWidth);
  const y=this.hostTransformScale==null?0:part(top,keptTop,scroller.scrollHeight-scroller.clientHeight);
  this.setScrollResidual(x,y,keptLeft,keptTop);
  this.scrollExpansion?.rebase(keptLeft,keptTop);
 }

 function setScrollResidual(this: InkOverlayPlugin, x:number,y:number,left:number,top:number):void {
  const r=this.scrollResidual,changed=(r?.x??0)!==x||(r?.y??0)!==y;
  this.scrollResidual={x,y,left,top};
  if(changed&&this.hostTransformScale!=null&&this.viewportLayout)this.view.dom.style.transform=this.hostTransform(this.hostTransformScale);
 }

 function hostTransform(this: InkOverlayPlugin, k:number):string {
  const layout=this.viewportLayout!,base=layout.baseTransform!=="none"?layout.baseTransform+" ":"";
  const x=this.scrollResidual?.x??0,y=this.scrollResidual?.y??0;
  const step=x!==0||y!==0?`translate(${-x*k}px, ${-y*k}px) `:this.liveForm&&k<1?"translate(0.001px, 0px) ":"";
  return `${base}${step}scale(${k})`;
 }

 function scrollbarUnscaleAt(this: InkOverlayPlugin, k:number):number|null {
  if(Math.abs(k-1)<=SCALE_EPSILON||Platform.isMobile)return null;
  return this.view.dom.ownerDocument?.body?.classList.contains("styled-scrollbars")?1/k:null;
 }

 function scrollbarLocalAt(this: InkOverlayPlugin, bar:number,k:number):number {
  return this.zoomFormAt(k)||this.scrollbarUnscaleAt(k)!==null?bar/k:bar;
 }

 function placeCanvasLayers(this: InkOverlayPlugin):void {
  if(!(this.cssWidth>0)||!(this.cssHeight>0))return;
  const at=this.liveForm?this.pinchRefScale??this.pinchScaleNow:this.pinchScaleNow;
  const raster=rasterScale(this.cssScale/this.pinchScaleNow*at,at,SCALE_EPSILON);
  const box=canvasLayerBox(this.cssWidth,this.cssHeight,raster,this.zoomFormAt(this.pinchScaleNow));
  for(const c of [this.committedCanvas,this.wetCanvas,this.highlightCanvas,this.highlightWetCanvas,this.attachedLayer?.pen,this.attachedLayer?.hl]) {
   c?.setCssStyles({width:`${box.width}px`,height:`${box.height}px`,transform:box.transform,transformOrigin:box.transform?"0 0":""});
  }
		this.tail?.placeInline(raster, this.zoomFormAt(this.pinchScaleNow));
		this.wet?.placeWetTile?.(raster, this.zoomFormAt(this.pinchScaleNow));
 }

 function columnAutoLeftAt(this: InkOverlayPlugin, next:number):number {
  const layout=this.viewportLayout!,auto=layout.columnAuto;
  return !(layout.sizerColumn||layout.ownLines)?0
   :auto?Math.max(layout.ownLines?this.columnGutterReserve??0:0,(layout.width/next-auto.fixed-this.scrollbarLocalAt(auto.scrollbar,next)-auto.lineWidth)/2)
   :Math.max(0,this.columnMarginLocal(layout)??0);
 }

 function blockShiftAt(this: InkOverlayPlugin, next:number):number {
  const start=this.blockShiftStart;
  if(typeof start!=="number"||!this.viewportLayout)return 0;
  const shift=Math.min(0,this.columnAutoLeftAt(next)-start);
  return Number.isFinite(shift)?shift:0;
 }

 function blockReachAt(this: InkOverlayPlugin, k:number):number {
  const edge=this.blockLeftEdge;
  if(typeof this.blockShiftStart!=="number"||!Number.isFinite(edge))return 0;
  const reach=-(edge+this.blockShiftAt(k));
  return Number.isFinite(reach)&&reach>0?reach:0;
 }

 function pageShiftAt(this: InkOverlayPlugin, k:number):number {
  const layout=this.viewportLayout;
  if(!(k>1)||!layout||layout.columnLocal===null||!(layout.sizerColumn||layout.ownLines))return 0;
  const shift=Math.min(0,this.columnAutoLeftAt(k)-Math.max(0,this.columnMarginLocal(layout)!));
  return Number.isFinite(shift)?shift:0;
 }

 function measureBlockLeftEdge(this: InkOverlayPlugin):void {
  if(this.blockLeftDirty!==true||typeof this.blockShiftStart!=="number")return;
  this.blockLeftDirty=false;
  const content=this.view.contentDOM,sizer=this.panSizer(),scroller=this.view.scrollDOM;
  if(!sizer||sizer.offsetParent!==scroller)return;
  let blocks:Element[];
  try{blocks=Array.from(content.querySelectorAll(`:scope > :is(${THEME_PLACED_BLOCKS})`));}catch{return;}
  if(blocks.length===0)return;
  const sr=sizer.getBoundingClientRect(),scale=sizer.offsetWidth>0?sr.width/sizer.offsetWidth:0;
  if(!(scale>0))return;
  const shift=Number.parseFloat(this.view.dom.style.getPropertyValue("--handwriting-note-block-shift"))||0;
  let edge=this.blockLeftEdge;
  for(const block of blocks){
   const st=this.winRef.getComputedStyle(block);
   const left=sizer.offsetLeft+(block.getBoundingClientRect().left-sr.left)/scale-shift+(Number.parseFloat(st.borderLeftWidth)||0)+(Number.parseFloat(st.paddingLeft)||0);
   if(Number.isFinite(left)&&left<edge)edge=left;
  }
  this.blockLeftEdge=edge;
 }

 function applyViewportBox(this: InkOverlayPlugin, next:number,deferPaper=false):void {
  const layout=this.viewportLayout!,host=this.view.dom;
  heightsFollowScale(this.view,()=>hasLoosePicture(this));
  if(!host.classList.contains("handwriting-note-viewport"))host.classList.add("handwriting-note-viewport");
  if(!layout.parent.classList.contains("handwriting-note-viewport-pane"))layout.parent.classList.add("handwriting-note-viewport-pane");
  const pane=layout.parent;
  if(pane.scrollLeft!==0||pane.scrollTop!==0){pane.scrollLeft=0;pane.scrollTop=0;}
  if(host.classList.contains("handwriting-note-viewport-own-lines")!==layout.ownLines)host.classList.toggle("handwriting-note-viewport-own-lines",layout.ownLines);
  host.style.setProperty("--handwriting-note-column-width",`${layout.column}px`);
  host.style.setProperty("--handwriting-note-line-width",`${layout.lineContent}px`);
  const sizerValue=layout.ownLines&&(layout.sizerWidth??0)>0?`${layout.sizerWidth}px`:"";
  if(host.style.getPropertyValue("--handwriting-note-sizer-width")!==sizerValue){if(sizerValue)host.style.setProperty("--handwriting-note-sizer-width",sizerValue);else host.style.removeProperty("--handwriting-note-sizer-width");}
  const heldBox=!!sizerValue&&Math.abs(layout.sizerMargin??Number.NaN)<=PAN_FIT_SLACK_PX;
  this.viewportHeldBox=heldBox;
  if(host.classList.contains("handwriting-note-viewport-held-box")!==heldBox)host.classList.toggle("handwriting-note-viewport-held-box",heldBox);
  host.style.setProperty("--handwriting-note-column-margin-left",layout.left);
  if(!this.pinchPreview){
   const sc=this.view.scrollDOM,r=sc.getBoundingClientRect();
   const st=this.winRef.getComputedStyle(sc);
   const bx=(Number.parseFloat(st.borderLeftWidth)||0)+(Number.parseFloat(st.borderRightWidth)||0);
   const gl=Math.max(0,sc.offsetWidth-sc.clientWidth-bx);
   const gs=sc.offsetWidth>0&&r.width>0?gl*r.width/sc.offsetWidth:0;
   if(Number.isFinite(gs)&&gs>=0)layout.gutterScreen=gs;
  }
  if(!this.pinchPreview)this.zoomCentre=zoomCentreAt(this,next);
  else if((this.zoomCentre??0)>0)this.zoomCentre=Math.min(this.zoomCentre!,zoomCentreAt(this,next));
  this.writeZoomCentre();
  this.columnRestMargin=this.pinchPreview||!layout.sizerColumn?null:this.columnRestCentred(next,layout.externalScale*next);
  let marginPx:number|null=null;
  if(layout.columnLocal!==null){
   marginPx=Math.max(0,this.columnRestMargin??(layout.sizerColumn||layout.ownLines?this.columnMarginLocal(layout)!:0));
   const margin=`${marginPx}px`;
   if(host.style.getPropertyValue("--handwriting-column-margin-left")!==margin)this.panGuttersMode=null;
   host.style.setProperty("--handwriting-column-margin-left",margin);
  }

  const unscale=this.scrollbarUnscaleAt(next);
  this.scrollbarUnscale=unscale;
  const unscaleValue=unscale===null?"":String(unscale);
  if(host.style.getPropertyValue("--handwriting-scrollbar-unscale")!==unscaleValue){if(unscale===null)host.style.removeProperty("--handwriting-scrollbar-unscale");else host.style.setProperty("--handwriting-scrollbar-unscale",unscaleValue);}
  if(host.classList.contains("handwriting-scrollbar-unscaled")!==(unscale!==null))host.classList.toggle("handwriting-scrollbar-unscaled",unscale!==null);
  const autoLeft=this.columnAutoLeftAt(next);
  this.sizerMarginNow=layout.sizerColumn&&marginPx!==null?Math.min(Math.max(0,autoLeft),marginPx):0;
  const autoValue=`${autoLeft}px`;
  if(host.style.getPropertyValue("--handwriting-column-auto-left")!==autoValue)host.style.setProperty("--handwriting-column-auto-left",autoValue);
  this.blockShiftStart=heldBox&&marginPx!==null&&Number.isFinite(marginPx)?marginPx:null;
  const blockShift=this.blockShiftAt(next);
  const shiftValue=blockShift< -1e-6?`${blockShift}px`:"";
  if(host.style.getPropertyValue("--handwriting-note-block-shift")!==shiftValue){if(shiftValue)host.style.setProperty("--handwriting-note-block-shift",shiftValue);else host.style.removeProperty("--handwriting-note-block-shift");}
  this.writeGutterTravel(next);
  host.style.setProperty("--handwriting-note-column-margin-right",layout.right);
  const base=layout.baseTransform!=="none"?layout.baseTransform:"";
  const fallback=():void=>{
   this.hostTransformScale=next;
   host.setCssStyles({width:`${layout.width/next}px`,height:`${layout.height/next}px`,zoom:"",transform:this.hostTransform(next),transformOrigin:"0 0"});
   const saved=layout.styles.get("zoom");
   if(saved?.value)host.style.setProperty("zoom",saved.value,saved.priority);
  };
  if(this.zoomFormAt(next)) {
   const want=layout.baseZoom*next;
   this.hostTransformScale=null;this.scrollResidual={x:0,y:0,left:0,top:0};
   host.setCssStyles({width:`${layout.width/next}px`,height:`${layout.height/next}px`,zoom:String(want),transform:base,transformOrigin:base?"0 0":""});
   const saved=layout.styles.get("zoom");
   if(saved?.priority)host.style.setProperty("zoom",String(want),saved.priority);
   if(layout.zoomVerified!==true&&Math.abs(next-1)>SCALE_EPSILON) {
    layout.zoomVerified=true;
    const got=Number.parseFloat(this.winRef.getComputedStyle(host).zoom);
    if(Number.isFinite(got)&&Math.abs(got-want)>1e-5*Math.abs(want)){
     this.hostZoomSupport=false;fallback();
     this.placeCanvasLayers();
    }
   }
  }
  else fallback();
  const zoomNow=this.zoomFormAt(next);
  if(this.hostZoomWritten!==null&&this.hostZoomWritten!==undefined&&this.hostZoomWritten!==zoomNow)this.placeCanvasLayers();
  this.hostZoomWritten=zoomNow;
  if(this.panX()!==0||this.panY()!==0)this.writeViewportPan(deferPaper);
  else if(this.pinchPreview&&(this.paperSnapResidual.x!==0||this.paperSnapResidual.y!==0)){if(deferPaper)this.previewPaperBoxDirty=true;else this.writePaperPan();}
  listIndentsAtZoom(this,next);
 }

 const GUTTER_TRAVEL_CLASS="handwriting-gutter-travel";
 function writeGutterTravel(this: InkOverlayPlugin, next:number, release=false):void {
  const host=this.view?.dom;
  if(!host?.classList)return;
  this.gutterTravel=!release;
  if(release){host.classList.remove(GUTTER_TRAVEL_CLASS);return;}
  if(!host.classList.contains(GUTTER_TRAVEL_CLASS))host.classList.add(GUTTER_TRAVEL_CLASS);
 }

const COLUMN_HELD_CLASS = "handwriting-note-column-held";
const COLUMN_CAPPED_CLASS = "handwriting-note-column-capped";
const COLUMN_HELD_SIZER_CLASS = "handwriting-note-column-held-sizer";
const COLUMN_HOLD_VAR = "--handwriting-note-column-hold";
const COLUMN_CAP_SIZER_VAR = "--handwriting-note-column-cap-sizer";

const MEASURE_FLAG = "viewState.mustMeasureContent";
let measureFlagSet = false;
let measureFlagWarning: string | null = null;

export function markContentForMeasure(view: unknown): void {
 const viewState = (view as { viewState?: { mustMeasureContent?: unknown } } | null | undefined)?.viewState;
 if (viewState && typeof viewState.mustMeasureContent === "boolean") {
  viewState.mustMeasureContent = true;
  measureFlagSet = true;
  return;
 }
 if (!view || measureFlagWarning !== null) return;
 measureFlagWarning = viewState
  ? `${MEASURE_FLAG} is ${typeof viewState.mustMeasureContent}, not a boolean`
  : `viewState is missing, so ${MEASURE_FLAG} was not set`;
 console.warn(`Handwriting: the editor's ${MEASURE_FLAG} was not found (${measureFlagWarning}); a held text column may show its ink off its words until the editor measures again`);
}

export function contentMeasureFlagState(): string {
 return measureFlagWarning ?? (measureFlagSet ? "set" : "not asked yet");
}

function hasLoosePicture(o: InkOverlayPlugin): boolean {
 const path = o.filePath();
 if (!path) return false;
 const images = inlineInk.images(path), list = inlineInk.attachments(path);
 if (!images.length) return false;
 const pins = pinsOf(list);
 return images.some((i) => !pins.has(i.id));
}

 function applyColumnHold(this: InkOverlayPlugin): void {
  const pane = this.view?.dom?.parentElement;
  if (!pane) return;
  if (this.container === null) return;
  if (this.columnChromeOwed && !this.pinchPreview) {
   this.columnChromeOwed = false;
   this.columnCentredChrome = undefined;
   if (this.viewportLayout) this.columnChromeReread = true;
  }
  const path = this.filePath();
  const ref = path ? inlineInk.columnRefPx(path) : null;
  const z = this.fontZoom;
  const width = ref !== null && typeof z === "number" && Number.isFinite(z) && z > 0 && z !== 1 ? ref * z : ref;
  const off = width !== null && !this.canvasMode;
  if (off && !this.columnFit && this.viewportLayout && Math.abs(this.pinchScaleNow - 1) > 1e-9 && this.columnChromeReadScale === undefined) {
   this.viewportStyleDirty = { path, container: this.container };
   this.scheduleViewportStyleRefresh();
   return;
  }
  if (off && !this.columnFit) pane.classList.remove(COLUMN_HELD_CLASS, COLUMN_CAPPED_CLASS, COLUMN_HELD_SIZER_CLASS);
  watchColumnFit(this, off);
  const fit = off ? this.columnFit : null;
  const chrome = fit ? fit.chrome : 0;
  const capped = !!fit && fit.room !== null && fit.room - chrome >= width!;
  const centred = width !== null && !off ? centredLinesChrome(this, pane) : null;
  if (width === null || (off && !this.viewportLayout)) this.columnCentredChrome = undefined;
  const want = off && !capped ? null : width;
  const heldSizer = want !== null && !capped && centred !== null;
  const sizer = capped ? width! + chrome : heldSizer ? width! + centred : null;
  if (want === (this.columnHeld ?? null) && capped === (this.columnCapped ?? false) && sizer === (this.columnCapSizer ?? null) && heldSizer === (this.columnHeldSizer ?? false)) return;
  this.columnHeld = want;
  this.columnCapped = capped;
  this.columnCapSizer = sizer;
  this.columnHeldSizer = heldSizer;
  if (want === null) {
   pane.classList.remove(COLUMN_HELD_CLASS, COLUMN_CAPPED_CLASS, COLUMN_HELD_SIZER_CLASS);
   pane.style.removeProperty(COLUMN_HOLD_VAR);
  } else {
   pane.style.setProperty(COLUMN_HOLD_VAR, `${want}px`);
   pane.classList.toggle(COLUMN_HELD_CLASS, !capped);
   pane.classList.toggle(COLUMN_CAPPED_CLASS, capped);
   pane.classList.toggle(COLUMN_HELD_SIZER_CLASS, heldSizer);
  }
  if (sizer === null) pane.style.removeProperty(COLUMN_CAP_SIZER_VAR);
  else pane.style.setProperty(COLUMN_CAP_SIZER_VAR, `${sizer}px`);
  if (want !== null && this.viewportLayout && Math.abs(this.pinchScaleNow - 1) > 1e-9) {
   const text = { width: Math.round(want), fontPx: this.readLineSignature(this.view).fontPx };
   this.zoomedText = underSignature(text, this.lineAnchors.sig) ? undefined : text;
  }
  markContentForMeasure(this.view);
  this.view.requestMeasure?.();
  this.requestLineSignature();
  if (this.viewportLayout) this.scheduleViewportStyleRefresh();
 }

 function releaseColumnHold(this: InkOverlayPlugin): void {
  watchColumnFit(this, false);
  if ((this.columnHeld ?? null) === null) return;
  this.columnHeld = null;
  this.columnCapped = false;
  this.columnCapSizer = null;
  this.columnHeldSizer = false;
  this.columnCentredChrome = undefined;
  const pane = this.view?.dom?.parentElement;
  pane?.classList.remove(COLUMN_HELD_CLASS, COLUMN_CAPPED_CLASS, COLUMN_HELD_SIZER_CLASS);
  pane?.style.removeProperty(COLUMN_HOLD_VAR);
  pane?.style.removeProperty(COLUMN_CAP_SIZER_VAR);
 }

 function columnCssChanged(this: InkOverlayPlugin): void {
  if (this.viewportLayout && !this.pinchPreview) {
   this.columnChromeReread = true;
   return;
  }
  this.columnChromeOwed = true;
  if (!this.pinchPreview) this.applyColumnHold();
 }

 function boxWidth(el: { offsetWidth: number; getBoundingClientRect?: () => { width: number } }): number {
  const w = el.getBoundingClientRect?.().width;
  return typeof w === "number" && Number.isFinite(w) ? w : el.offsetWidth;
 }

 function centredLinesChrome(o: InkOverlayPlugin, pane: HTMLElement): number | null {
  if (!pane.classList.contains?.("is-readable-line-width")) return null;
  if (o.columnCentredChrome !== undefined) return o.columnCentredChrome;
  const s = o.viewportLayout ? o.columnChromeReadScale : 1;
  if (!(typeof s === "number" && Number.isFinite(s) && s > 0)) return null;
  const scroller = o.view?.scrollDOM, content = o.view?.contentDOM;
  if (!scroller || !content || typeof content.getBoundingClientRect !== "function") return null;
  const sizer = content.closest?.(".cm-sizer");
  const line = content.querySelector?.(":scope > .cm-line");
  const ss = o.view.dom?.ownerDocument?.defaultView?.getComputedStyle(scroller);
  if (!(sizer instanceof HTMLElement) || !line || !ss) return null;
  o.columnChromeUnread = !(scroller.clientWidth > 0);
  if (o.columnChromeUnread) return null;
  pane.classList.remove(COLUMN_CAPPED_CLASS, COLUMN_HELD_SIZER_CLASS);
  o.columnHeldSizer = false;
  const room = scroller.clientWidth - (Number.parseFloat(ss.paddingLeft) || 0) - (Number.parseFloat(ss.paddingRight) || 0);
  const sr = sizer.getBoundingClientRect(), cr = content.getBoundingClientRect(), lr = line.getBoundingClientRect();
  const centred = Math.abs(sr.width / s - room) <= PAN_FIT_SLACK_PX && (lr.left - cr.left) / s > PAN_FIT_SLACK_PX;
  o.columnCentredChrome = centred ? Math.max(0, (cr.left - sr.left) / s) : o.viewportLayout ? undefined : null;
  return centred ? o.columnCentredChrome! : null;
 }

 function watchColumnFit(o: InkOverlayPlugin, on: boolean): void {
  if (!on) {
   const f = o.columnFit;
   if (f?.frame) o.view?.dom?.ownerDocument?.defaultView?.cancelAnimationFrame?.(f.frame);
   f?.ro.disconnect();
   o.columnFit = null;
   return;
  }
  if (o.columnFit) return;
  const RO = o.view?.dom?.ownerDocument?.defaultView?.ResizeObserver;
  const scroller = o.view?.scrollDOM, content = o.view?.contentDOM;
  if (!RO || !scroller || !content) return;
  const sizer = content.closest(".cm-sizer");
  const win = o.view?.dom?.ownerDocument?.defaultView;
  const slack = 1 / 16;
  const widen = (short: number): void => {
   const by = short - fit.short;
   fit.trial = { from: fit.chrome, by, short };
   fit.chrome += by;
  };
  const hold = 8;
  const settle = (): void => {
   fit.frame = 0;
   if (o.viewportLayout) fit.owed = false;
   if (o.columnFit !== fit || !fit.owed) return;
   if (fit.moving) fit.moving = false;
   else fit.still++;
   if (fit.still < hold) {
    askFrame();
    return;
   }
   fit.owed = false;
   const held = o.columnHeld ?? null, cap = o.columnCapSizer ?? null;
   if (!o.columnCapped || held === null || cap === null || fit.trial || fit.sizer === null || fit.content === null) return;
   const short = held - fit.content;
   if (Math.abs(fit.sizer - cap) >= 1 || short - fit.short <= slack) return;
   widen(short);
   o.applyColumnHold();
  };
  const askFrame = (): void => {
   if (fit.frame) return;
   if (win?.requestAnimationFrame) fit.frame = win.requestAnimationFrame(settle);
   else {
    fit.moving = false;
    fit.owed = false;
   }
  };
  const fit: NonNullable<InkOverlayPlugin["columnFit"]> = { ro: new RO((entries) => {
   if (o.viewportLayout) return;
   let roomSeen = false, roomMoved = false;
   for (const e of entries) {
    const box = e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width;
    if (e.target === scroller) {
     const w = e.contentRect.width, was = fit.room;
     if (fit.roomTold || was === null ? w !== was : Math.abs(w - was) >= 1) roomMoved = true;
     fit.room = w;
     fit.roomTold = true;
     roomSeen = true;
    }
    else if (e.target === sizer) fit.sizer = box;
    else if (e.target === content) fit.content = box;
   }
   if (roomMoved) {
    fit.moving = true;
    fit.still = 0;
    fit.owed = true;
    askFrame();
   }
   const quiet = !fit.owed;
   const held = o.columnHeld ?? null, cap = o.columnCapSizer ?? null;
   if (!o.columnCapped) {
    const t = fit.trial;
    fit.trial = null;
    const gap = fit.sizer !== null && fit.content !== null ? fit.sizer - fit.content : null;
    const kept = t && gap !== null ? fit.short + Math.min(t.by, Math.max(0, t.from + t.by - gap)) : 0;
    fit.short = kept;
    if (gap !== null) fit.chrome = Math.max(0, gap);
   } else if (held !== null && cap !== null && fit.sizer !== null && fit.content !== null) {
    if (roomMoved) fit.short = 0;
    const short = held - fit.content;
    const t = fit.trial;
    if (t) {
     if (Math.abs(fit.sizer - cap) < Math.min(1, t.by / 2)) {
      const gain = Math.min(t.by, Math.max(0, t.short - short));
      fit.chrome = t.from + gain;
      fit.trial = null;
      if (t.by - gain < slack) {
       fit.short = 0;
       if (short > slack && quiet) widen(short);
      } else fit.short = Math.max(0, Math.min(short, fit.short + t.by - gain));
     }
    } else if (Math.abs(fit.sizer - cap) < 1) {
     if (short - fit.short > slack) {
      if (quiet) widen(short);
     } else if (short < fit.short) fit.short = Math.max(0, short);
    }
   }
   if (o.columnFit !== fit) return;
   const before = [o.columnHeld ?? null, o.columnCapped ?? false, o.columnCapSizer ?? null];
   o.applyColumnHold();
   if (!roomSeen && o.columnFit === fit && (before[0] !== (o.columnHeld ?? null) || before[1] !== (o.columnCapped ?? false) || before[2] !== (o.columnCapSizer ?? null))) {
    if (sizer) fit.ro.unobserve(sizer);
    fit.ro.unobserve(content);
    const own = o.contentResizeObserver;
    own?.unobserve(content);
    const again = (): void => {
     if (own && o.contentResizeObserver === own) own.observe(content);
     if (o.columnFit !== fit) return;
     if (sizer) fit.ro.observe(sizer);
     fit.ro.observe(content);
    };
    if (win?.requestAnimationFrame) win.requestAnimationFrame(again);
    else again();
   }
  }), room: null, sizer: null, content: null, chrome: 0, short: 0, trial: null, roomTold: false, moving: false, still: 0, owed: false, frame: 0 };
  const ss = o.view.dom.ownerDocument.defaultView?.getComputedStyle(scroller);
  if (ss) fit.room = scroller.clientWidth - (Number.parseFloat(ss.paddingLeft) || 0) - (Number.parseFloat(ss.paddingRight) || 0);
  const s = o.columnChromeReadScale ?? 1, px = (w: number): number => (s === 1 ? w : Math.round((w / s) * 64) / 64);
  if (sizer instanceof HTMLElement) fit.sizer = px(boxWidth(sizer));
  fit.content = px(boxWidth(content));
  if (fit.sizer !== null) fit.chrome = Math.max(0, fit.sizer - fit.content);
  o.columnFit = fit;
  fit.ro.observe(scroller);
  if (sizer) fit.ro.observe(sizer);
  fit.ro.observe(content);
 }

export function installInkOverlayViewportBox(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		applyColumnHold,
		releaseColumnHold,
		columnCssChanged,
		restoreViewportLayout,
		prepareViewportLayout,
		scheduleViewportStyleRefresh,
		refreshViewportColumn,
		measureNaturalColumn,
		measureColumnAuto,
		setViewportScroll,
		setScrollResidual,
		hostTransform,
		scrollbarUnscaleAt,
		scrollbarLocalAt,
		placeCanvasLayers,
		applyViewportBox,
		columnAutoLeftAt,
		blockShiftAt,
		blockReachAt,
		pageShiftAt,
		measureBlockLeftEdge,
		writeZoomCentre,
		writeGutterTravel,
	});
}
