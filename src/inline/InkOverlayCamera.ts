import { contentOrigin } from "./ContentOrigin";
import { anchorTop } from "./DocumentTop";
import { RUNG_SPACING } from "./DocumentAnchor";
import { fontZoomFactor, ownedEffectiveScale, visualToNote } from "./ZoomScale";
import { paperRowPx } from "./PaperPlan";
import { installMethods } from "./InstallMethods";
import { CAMERA_STILL_BACKING_PX, cameraWithin, SCALE_EPSILON, type InkOverlayPlugin } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		syncCamera(): void;
	}
}


	function syncCamera(this: InkOverlayPlugin): void {
		if (this.deferPinchRaster()) return;
		if (!this.container) return;
		if (this.frame.locked) return;
		const overlay = this.container.getBoundingClientRect();
		const origin = contentOrigin(this.view.contentDOM);
		const contentLeft = this.resolveColumnLeft(this.unpanX(origin.left));
		this.watchOriginLine(origin.line, contentLeft);
		const measured = ownedEffectiveScale({
			visualWidth: overlay.width,
			layoutWidth: this.container.offsetWidth,
			cmScaleX: this.view.scaleX,
		}, this.pinchScaleNow);
		if (measured === null) {
			this.scaleGeometryValid = false;
			this.router?.cameraTransformChanged();
			return;
		}
		this.scaleGeometryValid = true;
		if (Math.abs(measured - this.cssScale) > this.cssScale * SCALE_EPSILON) {
			this.router?.cameraTransformChanged();
			this.cssScale = measured;
   if(this.viewportLayout && Math.abs(measured/this.pinchScaleNow-this.viewportLayout.externalScale)>SCALE_EPSILON) this.viewportLayout.externalScale=measured/this.pinchScaleNow;
		}
		const fontStr = this.contentStyle?.fontSize;
		if (fontStr !== undefined && fontStr !== this.lastSyncFontStr) {
			this.lastSyncFontStr = fontStr;
			this.fontZoom = fontZoomFactor(Number.parseFloat(fontStr), this.refFontPx);
			this.paperFontPx = Number.parseFloat(fontStr);
			this.paperRowPx = paperRowPx(this.contentStyle?.lineHeight, this.view.defaultLineHeight);
			this.updatePaperSpacing();
			this.requestLineSignature();
			this.applyColumnHold();
		}
		this.scale = this.cssScale * this.fontZoom;
		const anchor = this.anchorCameraY(overlay.top);
		const documentTopPanned = anchor ? anchor.impliedTop : anchorTop(this.view, this.contentStyle?.paddingTop, this.cssScale);
		const documentTop = documentTopPanned - this.panY();
		this.lastSyncRectLeft = overlay.left;
		this.lastSyncRectTop = overlay.top;
		this.lastSyncContentLeft = contentLeft;
		this.lastSyncDocumentTop = documentTop;
		this.lastSyncScrollLeft = this.view.scrollDOM.scrollLeft;
		this.lastSyncScrollTop = this.view.scrollDOM.scrollTop;
		const layoutColumn = this.ownedColumnLayoutLeft(origin.line);
		this.camera.setState(
			(layoutColumn === null ? visualToNote(origin.left === null ? overlay.left - contentLeft : (overlay.left - origin.left) + this.panX(), this.scale) : (this.band!.left - layoutColumn) / this.fontZoom) - (this.rasterPan?.x ?? 0) / this.fontZoom,
			this.canonicalCameraY(anchor
				? anchor.layout / this.fontZoom - (this.rasterPan?.y ?? 0) / this.fontZoom
				: visualToNote((overlay.top - documentTopPanned) + this.panY(), this.scale) - (this.rasterPan?.y ?? 0) / this.fontZoom, true),
			this.fontZoom
		);
		if (anchor) this.anchorCameraYLayout = anchor.layout;
		if (anchor && (this.anchorGateDue || this.anchorAdoptionEvent)) {
			const why = this.anchorGateDue ? "mount" : "adoption";
			this.anchorGateDue = false;
			this.gateAnchorParity(why, anchor.impliedTop, anchor.rung * RUNG_SPACING);
		}
		this.anchorAdoptionEvent = false;
		const painted = this.lastPaintCam;
		if (
			painted &&
			!this.bounceState &&
			!cameraWithin(painted.x, painted.y, painted.zoom, this.camera.x, this.camera.y, this.camera.zoom,
				this.committedBacking ?? 0, CAMERA_STILL_BACKING_PX)
		) {
			this.scheduleRepaint("scroll");
		}
	}

export function installInkOverlayCamera(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		syncCamera,
	});
}
