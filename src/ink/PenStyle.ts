export interface PenStyle {
	color: string;
	baseWidth: number;
	minWidthFactor: number;
	gamma: number;
	maxWidthFactor: number;
	pressureOffWidthFactor: number;
	pressureProfile?: "exp7";
}

export const DEFAULT_PEN: PenStyle = {
	color: "#2f6de0",
	baseWidth: 2.2,
	minWidthFactor: 0.35,
	gamma: 0.75,
	maxWidthFactor: 1,
	pressureOffWidthFactor: 0.7364923123758843,
};

export const HIGHLIGHTER_PEN: PenStyle = {
	color: "#ffd60a",
	baseWidth: 16,
	minWidthFactor: 0.9,
	gamma: 1,
	maxWidthFactor: 1,
	pressureOffWidthFactor: 0.95,
};

export const EXP7_PEN: PenStyle = {
	...DEFAULT_PEN,
	minWidthFactor: 0.18,
	gamma: 1.15,
	maxWidthFactor: 3.2,
	pressureOffWidthFactor: 0.9945718882219903,
	pressureProfile: "exp7",
};

export function shapeFor(
	flat: boolean,
	pressureProfile?: "exp7"
): Pick<
	PenStyle,
	"minWidthFactor" | "gamma" | "maxWidthFactor" | "pressureOffWidthFactor"
> {
	const pen = flat ? HIGHLIGHTER_PEN : pressureProfile === "exp7" ? EXP7_PEN : DEFAULT_PEN;
	return {
		minWidthFactor: pen.minWidthFactor,
		gamma: pen.gamma,
		maxWidthFactor: pen.maxWidthFactor,
		pressureOffWidthFactor: pen.pressureOffWidthFactor,
	};
}

export const HIGHLIGHTER_ALPHA = 0.35;

export const NO_PRESSURE = 0.5;

let pressureSensitive = true;

export function setPressureSensitivity(on: boolean): void {
	pressureSensitive = on;
}

let legacyPressure: boolean | undefined;

export function setLegacyInkPressure(on: boolean | null): void {
	legacyPressure = on ?? undefined;
}

export function unmarkedInkPressure(): boolean {
	return legacyPressure ?? pressureSensitive;
}

let strokePressure: boolean | undefined;

export function enterStrokePressure(mark: "on" | "off" | undefined): boolean | undefined {
	const previous = strokePressure;
	if (mark === "on") strokePressure = true;
	else if (mark === "off") strokePressure = false;
	else strokePressure ??= legacyPressure;
	return previous;
}

export function leaveStrokePressure(previous: boolean | undefined): void {
	strokePressure = previous;
}

export function pressureSensitivityEnabled(): boolean {
	return strokePressure ?? pressureSensitive;
}

export function widthForPressure(style: PenStyle, pressure: number): number {
	if (!pressureSensitivityEnabled()) return style.baseWidth * style.pressureOffWidthFactor;
	const p = Math.min(1, Math.max(0, pressure));
	const effective = Math.pow(p, style.gamma);
	const factor =
		style.minWidthFactor + (style.maxWidthFactor - style.minWidthFactor) * effective;
	return style.baseWidth * factor;
}
