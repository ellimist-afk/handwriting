export type GuardState = "armed" | "armed-assist" | "touch-open" | "touch-linger";

export interface GuardDecision {
	touchAction: "none" | "";
	assistThisGesture: boolean;
	scheduleRearm: boolean;
	cancelRearm: boolean;
}

const NO_CHANGE: Omit<GuardDecision, "touchAction"> = {
	assistThisGesture: false,
	scheduleRearm: false,
	cancelRearm: false,
};

export class ManipulationGuard {
	private state: GuardState = "armed";
	private activeTouches = 0;

	constructor(private readonly nativeWindow = true) {}

	get current(): GuardState {
		return this.state;
	}

	private touchActionFor(state: GuardState): "none" | "" {
		return state === "armed" || state === "armed-assist" ? "none" : "";
	}

	penSignal(): GuardDecision {
		const was = this.state;
		this.state = "armed";
		this.activeTouches = 0;
		return {
			...NO_CHANGE,
			touchAction: "none",
			cancelRearm: was === "touch-linger",
		};
	}

	touchStart(): GuardDecision {
		if (this.state === "armed" || this.state === "armed-assist") {
			const first = this.state === "armed";
			this.state = "armed-assist";
			this.activeTouches++;
			return {
				touchAction: "none",
				assistThisGesture: first,
				scheduleRearm: false,
				cancelRearm: false,
			};
		}
		const wasLinger = this.state === "touch-linger";
		this.state = "touch-open";
		this.activeTouches++;
		return {
			touchAction: "",
			assistThisGesture: false,
			scheduleRearm: false,
			cancelRearm: wasLinger,
		};
	}

	pinchStart(): GuardDecision {
		const was = this.state;
		this.state = "armed-assist";
		return {
			...NO_CHANGE,
			touchAction: "none",
			cancelRearm: was === "touch-linger",
		};
	}

	touchEnd(panned: boolean): GuardDecision {
		if (this.state !== "touch-open" && this.state !== "armed-assist") {
			return { ...NO_CHANGE, touchAction: this.touchActionFor(this.state) };
		}
		this.activeTouches = Math.max(0, this.activeTouches - 1);
		if (this.activeTouches > 0) {
			return { ...NO_CHANGE, touchAction: this.touchActionFor(this.state) };
		}
		if (this.state === "armed-assist" && (!panned || !this.nativeWindow)) {
			this.state = "armed";
			return { ...NO_CHANGE, touchAction: "none" };
		}
		this.state = "touch-linger";
		return { ...NO_CHANGE, touchAction: "", scheduleRearm: true };
	}

	rearm(): GuardDecision {
		if (this.state !== "touch-linger") {
			return { ...NO_CHANGE, touchAction: this.touchActionFor(this.state) };
		}
		this.state = "armed";
		return { ...NO_CHANGE, touchAction: "none" };
	}
}
