export type StrokeEndReason =
	| "up"
	| "cancel"
	| "lost-capture"
	| "leave"
	| "silent-lift"
	| "slide-change";

export const STROKE_HOLD_MS = 300;

export function silentLift(pressure: number, buttons: number): boolean {
	return pressure === 0 && (buttons & 1) === 0 && (buttons & 32) === 0;
}

export const SILENT_LIFT_QUIET_MS = STROKE_HOLD_MS;

export interface StrokeSession {
	readonly phase: "idle" | "drawing";
	readonly pointerId: number | null;
	readonly captured: boolean;
	readonly samples: number;
	readonly holdSince: number | null;
	readonly holdReason: StrokeEndReason | null;
}

export const IDLE_SESSION: StrokeSession = {
	phase: "idle",
	pointerId: null,
	captured: false,
	samples: 0,
	holdSince: null,
	holdReason: null,
};

export type StrokeSessionEvent =
	| { kind: "down"; pointerId: number; t: number; captured: boolean }
	| { kind: "move"; pointerId: number; t: number }
	| { kind: "up"; pointerId: number; t: number }
	| { kind: "cancel"; pointerId: number; t: number }
	| { kind: "lost-capture"; pointerId: number; t: number }
	| { kind: "got-capture"; pointerId: number; t: number }
	| { kind: "leave"; pointerId: number; t: number }
	| { kind: "silent-lift"; pointerId: number; t: number }
	| { kind: "slide-change"; t: number }
	| { kind: "tick"; t: number };

export interface StrokeSessionStep {
	state: StrokeSession;
	begin: boolean;
	sample: boolean;
	recapture: boolean;
	end: StrokeEndReason | null;
}

export function strokeSessionReducer(
	state: StrokeSession,
	ev: StrokeSessionEvent
): StrokeSessionStep {
	const idle: StrokeSessionStep = {
		state,
		begin: false,
		sample: false,
		recapture: false,
		end: null,
	};
	if (ev.kind === "down") {
		if (state.phase === "drawing") return idle;
		return {
			state: {
				phase: "drawing",
				pointerId: ev.pointerId,
				captured: ev.captured,
				samples: 1,
				holdSince: null,
				holdReason: null,
			},
			begin: true,
			sample: true,
			recapture: false,
			end: null,
		};
	}
	if (ev.kind === "slide-change") {
		if (state.phase !== "drawing") return idle;
		return {
			state: IDLE_SESSION,
			begin: false,
			sample: false,
			recapture: false,
			end: "slide-change",
		};
	}
	if (ev.kind === "tick") {
		if (state.phase !== "drawing" || state.holdSince === null) return idle;
		if (ev.t - state.holdSince < STROKE_HOLD_MS) return idle;
		return {
			state: IDLE_SESSION,
			begin: false,
			sample: false,
			recapture: false,
			end: state.holdReason ?? "cancel",
		};
	}
	if (state.phase !== "drawing" || state.pointerId !== ev.pointerId) return idle;
	switch (ev.kind) {
		case "move": {
			const recapture = !state.captured && state.holdSince !== null;
			return {
				state: {
					...state,
					captured: state.captured || recapture,
					samples: state.samples + 1,
					holdSince: null,
					holdReason: null,
				},
				begin: false,
				sample: true,
				recapture,
				end: null,
			};
		}
		case "got-capture":
			return { ...idle, state: { ...state, captured: true } };
		case "up":
			return {
				state: IDLE_SESSION,
				begin: false,
				sample: false,
				recapture: false,
				end: "up",
			};
		case "silent-lift":
			return {
				state: IDLE_SESSION,
				begin: false,
				sample: false,
				recapture: false,
				end: "silent-lift",
			};
		case "cancel":
			return {
				...idle,
				state: {
					...state,
					captured: false,
					holdSince: state.holdSince ?? ev.t,
					holdReason: "cancel",
				},
			};
		case "lost-capture":
			return {
				...idle,
				state: {
					...state,
					captured: false,
					holdSince: state.holdSince ?? ev.t,
					holdReason: state.holdReason ?? "lost-capture",
				},
			};
		case "leave":
			return {
				state: IDLE_SESSION,
				begin: false,
				sample: false,
				recapture: false,
				end: "leave",
			};
	}
}
