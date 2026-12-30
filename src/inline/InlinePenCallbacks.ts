import type { PenSample } from "../input/PointerRouter";

export interface InlinePenCallbacks {
	onPenDown(sample: PenSample, ev: PointerEvent): void;
	onViewportInput?(): void;
	onAllContactsLifted?(): void;
	onTapLift?(sample: PenSample, ev: PointerEvent): boolean | void;
	easePlaying?(): boolean;
	onBeforePenDown?(): void;
	onPenHover(sample: PenSample, pointerType?: string): void;
	onPenLeave(): void;
	onPinch(
		phase: "start" | "move" | "end",
		ratio: number,
		centroid: { x: number; y: number }
	): void;
	overscrollAllowancePx?(): number;
	onOverscrollPull?(x: number, y: number): void;
	onOverscrollRelease?(): void;
	onPenRaw(samples: PenSample[], ev: PointerEvent): void;
	onPenMove(ev: PointerEvent, coalescedCount: number): void;
	onPenUp(ev?: PointerEvent): void;
	onPenClaim?(live: boolean): void;
	penOff?: () => boolean;
	claimBandContact?(ev: PointerEvent): boolean;
	describeChrome?(target: Element | null): string;
	onStrokeAbandoned?(): void;
	fingerInk?(): boolean;
	pinchZoom?(): boolean;
	touchJoinsNoPinch?(penWithinTail: boolean): boolean;
	penLeaveEndsHoverHold?(): boolean;
	claimTouch?(sample: PenSample): boolean | "pin";
	onFingerInkCancelled?(): void;
	onHandOnGlass?(): void;
	onForeignPointer?(): void;
}
