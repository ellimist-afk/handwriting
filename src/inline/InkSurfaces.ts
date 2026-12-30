export type InkSurfaceId = "note" | "pdf" | "penlab" | "demo" | "slides" | "board";

export type InkRouterFamily = "InlinePenRouter" | "PointerRouter" | "none";

export interface InkSurface {
	readonly id: InkSurfaceId;
	readonly file: string;
	readonly parts?: readonly string[];
	readonly router: InkRouterFamily;
	readonly userReachable: boolean;
	readonly mountsStrip: boolean;
	readonly stripFile?: string;
	readonly honoursTipMode: boolean;
}

export const INK_SURFACES: readonly InkSurface[] = [
	{
		id: "note",
		file: "/src/inline/InkOverlay.ts",
		parts: ["/src/inline/InkOverlayCursors.ts", "/src/inline/InkOverlayLassoSpace.ts", "/src/inline/InkOverlayClipboard.ts", "/src/inline/InkOverlayPaperPinch.ts", "/src/inline/InkOverlayPanSettle.ts", "/src/inline/InkOverlayViewportBox.ts", "/src/inline/InkOverlayColumnMargin.ts", "/src/inline/InkOverlayDiagnostics.ts", "/src/inline/InkOverlayMeasureHold.ts", "/src/inline/InkOverlayLayout.ts", "/src/inline/InkOverlayLifecycle.ts", "/src/inline/InkOverlayKeys.ts", "/src/inline/InkOverlayZoomApi.ts", "/src/inline/InkOverlayPinch.ts", "/src/inline/InkOverlayLineAnchors.ts", "/src/inline/InkOverlayAttachedLayer.ts", "/src/inline/InkOverlayToolState.ts", "/src/inline/InkOverlayReload.ts", "/src/inline/InkOverlayGestureEnd.ts", "/src/inline/InkOverlayOps.ts", "/src/inline/InkOverlayErase.ts", "/src/inline/InkOverlayExtent.ts", "/src/inline/InkOverlayOverview.ts", "/src/inline/InkOverlayBand.ts", "/src/inline/InkOverlayPenSupport.ts", "/src/inline/InkOverlayPenPath.ts", "/src/inline/InkOverlayRegistry.ts", "/src/inline/InkOverlayCamera.ts", "/src/inline/InkOverlayRepaint.ts", "/src/inline/InkOverlayConstants.ts", "/src/blocks/BlockPenContact.ts", "/src/inline/InkOverlayBlockLasso.ts", "/src/blocks/BlockLassoContact.ts"],
		router: "InlinePenRouter",
		userReachable: true,
		mountsStrip: true,
		stripFile: "/src/inline/InkOverlayLifecycle.ts",
		honoursTipMode: true,
	},
	{
		id: "pdf",
		file: "/src/pdf/PdfInkController.ts",
		parts: ["/src/pdf/PdfInkCursors.ts", "/src/pdf/PdfInkSelection.ts", "/src/pdf/PdfInkTools.ts", "/src/pdf/PdfInkTrace.ts", "/src/pdf/PdfInkBand.ts", "/src/pdf/PdfInkBind.ts", "/src/pdf/PdfInkPenPath.ts", "/src/pdf/PdfInkCommit.ts", "/src/pdf/PdfTextHighlight.ts"],
		router: "InlinePenRouter",
		userReachable: true,
		mountsStrip: true,
		stripFile: "/src/pdf/PdfInkTools.ts",
		honoursTipMode: true,
	},
	{
		id: "penlab",
		file: "/src/view/PenLabView.ts",
		router: "PointerRouter",
		userReachable: false,
		mountsStrip: false,
		honoursTipMode: false,
	},
	{
		id: "demo",
		file: "/src/site/DemoInk.ts",
		router: "none",
		userReachable: true,
		mountsStrip: false,
		honoursTipMode: false,
	},
	{
		id: "slides",
		file: "/src/slides/SlidesInkSurface.ts",
		parts: ["/src/slides/SlidesSections.ts", "/src/slides/SlidesStrokeSession.ts", "/src/slides/SlidesPersistence.ts", "/src/slides/SlidesPenGuards.ts", "/src/slides/SlidesMount.ts", "/src/slides/SlidesPointerPath.ts", "/src/slides/SlidesContact.ts", "/src/slides/SlidesBind.ts", "/src/slides/SlidesController.ts", "/src/slides/SlidesTransition.ts"],
		router: "none",
		userReachable: true,
		mountsStrip: true,
		stripFile: "/src/slides/SlidesTools.ts",
		honoursTipMode: true,
	},
	{
		id: "board",
		file: "/src/board/BoardInkPath.ts",
		parts: ["/src/board/BoardPenRouter.ts", "/src/board/BoardPenRules.ts", "/src/board/BoardController.ts"],
		router: "none",
		userReachable: true,
		mountsStrip: true,
		stripFile: "/src/board/BoardTools.ts",
		honoursTipMode: true,
	},
];

export const INLINE_PEN_CALLBACKS = [
	"onPenDown",
	"onPenHover",
	"onPenLeave",
	"onPinch",
	"onPenRaw",
	"onPenMove",
	"onPenUp",
	"penOff",
	"onStrokeAbandoned",
] as const;

export function inkSurface(id: InkSurfaceId): InkSurface {
	const found = INK_SURFACES.find((s) => s.id === id);
	if (!found) throw new Error(`no such ink surface: ${id}`);
	return found;
}
