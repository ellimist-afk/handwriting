import { mouseDrawsFromLitTool, mouseInkEnabled, toolIsLit } from "../inline/MouseInk";
import { deviceHasNeverSeenAPen } from "../inline/PenToolsMode";
import { silentLift } from "../input/PointerRouter";
import { claimsContact } from "../slides/SlidesInkSurface";

export type BoardInputKind = "pointer" | "mouse" | "touch";

export interface BoardInput {
	type: string;
	pointerType?: string;
	pointerId?: number;
	isPrimary?: boolean;
	button?: number;
	buttons?: number;
	pressure?: number;
}

function missedLift(e: BoardInput): boolean {
	return e.pressure !== undefined && silentLift({ pressure: e.pressure, buttons: e.buttons ?? 0 });
}

export type BoardRoute =
	| { to: "board" }
	| { to: "eat" }
	| {
			to: "ink";
			phase: "down" | "move" | "up" | "cancel";
			barrel: boolean;
			cut?: readonly number[];
	  };

export interface BoardPalm {
	penStrokeStarted(): void;
	penStrokeEnded(now: number): void;
	penHoverSeen(now: number): void;
	blocksNewTouch(now: number): boolean;
}

const BOARD: BoardRoute = { to: "board" };
const EAT: BoardRoute = { to: "eat" };

export function mouseInks(): boolean {
	return mouseInkEnabled() || mouseDrawsFromLitTool(deviceHasNeverSeenAPen(), toolIsLit(true));
}

export class BoardPenRules {
	private penId: number | null = null;
	private mouseId: number | null = null;
	private barrel = false;
	private readonly heldTouches = new Set<number>();
	private readonly boardTouches = new Set<number>();
	private lastDownInk = false;
	private lastClickInk = false;
	private liftMouseupOwed = false;

	constructor(private readonly palm: BoardPalm) {}

	get penDown(): boolean {
		return this.penId !== null;
	}

	get inkDown(): boolean {
		return this.penId !== null || this.mouseId !== null;
	}

	pointer(e: BoardInput, now: number): BoardRoute {
		const id = e.pointerId ?? -1;
		if (e.type === "pointerdown") this.liftMouseupOwed = false;
		if (e.pointerType === "pen") return this.pen(e, id, now);
		if (e.pointerType === "mouse") {
			const ink = this.mouseInk(e, id);
			if (ink) return ink;
		}
		if (e.type === "pointerdown") this.lastDownInk = false;
		if (e.pointerType === "touch") {
			if (e.type === "pointerdown") {
				if (this.inkDown || this.palm.blocksNewTouch(now)) {
					this.heldTouches.add(id);
					return EAT;
				}
				this.boardTouches.add(id);
				return BOARD;
			}
			const lift = e.type === "pointerup" || e.type === "pointercancel";
			if (!this.heldTouches.has(id)) {
				if (lift) this.boardTouches.delete(id);
				return BOARD;
			}
			if (lift) this.heldTouches.delete(id);
			return EAT;
		}
		return BOARD;
	}

	private mouseInk(e: BoardInput, id: number): BoardRoute | null {
		switch (e.type) {
			case "pointerdown":
				if (this.inkDown || !claimsContact("mouse", e.isPrimary ?? true, e.buttons ?? 0, mouseInks())) return null;
				this.mouseId = id;
				this.lastDownInk = true;
				return { to: "ink", phase: "down", barrel: false, cut: this.holdBoardTouches() };
			case "pointermove":
				if (this.mouseId !== id) return null;
				if (missedLift(e)) {
					this.mouseId = null;
					return { to: "ink", phase: "cancel", barrel: false };
				}
				return { to: "ink", phase: "move", barrel: false };
			case "pointerup":
			case "pointercancel":
				if (this.mouseId !== id) return null;
				this.mouseId = null;
				if (e.type === "pointerup") this.liftMouseupOwed = true;
				return { to: "ink", phase: e.type === "pointerup" ? "up" : "cancel", barrel: false };
			default:
				return null;
		}
	}

	private pen(e: BoardInput, id: number, now: number): BoardRoute {
		switch (e.type) {
			case "pointerdown":
				this.lastDownInk = true;
				if ((this.penId !== null && this.penId !== id) || this.mouseId !== null) return EAT;
				this.penId = id;
				this.barrel = e.button === 2 || ((e.buttons ?? 0) & 2) !== 0;
				this.palm.penStrokeStarted();
				return { to: "ink", phase: "down", barrel: this.barrel, cut: this.holdBoardTouches() };
			case "pointermove":
				if (this.penId === id && missedLift(e)) {
					this.penId = null;
					this.barrel = false;
					this.palm.penStrokeEnded(now);
					return { to: "ink", phase: "cancel", barrel: false };
				}
				if (this.penId === id) return { to: "ink", phase: "move", barrel: this.barrel };
				if (this.penId !== null) return EAT;
				this.palm.penHoverSeen(now);
				return BOARD;
			case "pointerup":
			case "pointercancel": {
				if (this.penId !== id) return this.penId !== null ? EAT : BOARD;
				const barrel = this.barrel;
				this.penId = null;
				this.barrel = false;
				if (e.type === "pointerup") this.liftMouseupOwed = true;
				this.palm.penStrokeEnded(now);
				return { to: "ink", phase: e.type === "pointerup" ? "up" : "cancel", barrel };
			}
			default:
				return this.penId !== null ? EAT : BOARD;
		}
	}

	private holdBoardTouches(): readonly number[] | undefined {
		if (this.boardTouches.size === 0) return undefined;
		const cut = [...this.boardTouches];
		for (const id of cut) this.heldTouches.add(id);
		this.boardTouches.clear();
		return cut;
	}

	mouse(e: BoardInput, _now: number): BoardRoute {
		switch (e.type) {
			case "click":
			case "auxclick": {
				const ink = this.fromInk(e);
				this.lastClickInk = ink;
				return ink ? EAT : BOARD;
			}
			case "dblclick":
				return this.lastClickInk ? EAT : BOARD;
			case "contextmenu":
				return this.fromInk(e) ? EAT : BOARD;
			case "mouseup":
				if (this.liftMouseupOwed) {
					this.liftMouseupOwed = false;
					return EAT;
				}
				return this.inkDown ? EAT : BOARD;
			default:
				return this.inkDown ? EAT : BOARD;
		}
	}

	private fromInk(e: BoardInput): boolean {
		if (e.pointerType === "pen") return true;
		if (e.pointerType === "mouse") return this.lastDownInk;
		if (e.pointerType === "touch") return false;
		return this.lastDownInk || this.inkDown;
	}

	touch(e: BoardInput, now: number): BoardRoute {
		if (this.inkDown || this.heldTouches.size > 0) return EAT;
		return e.type === "touchstart" && this.palm.blocksNewTouch(now) ? EAT : BOARD;
	}

	reset(now?: number): void {
		if (this.penId !== null) this.palm.penStrokeEnded(now ?? 0);
		this.penId = null;
		this.mouseId = null;
		this.barrel = false;
		this.heldTouches.clear();
		this.boardTouches.clear();
		this.lastDownInk = false;
		this.lastClickInk = false;
		this.liftMouseupOwed = false;
	}
}
