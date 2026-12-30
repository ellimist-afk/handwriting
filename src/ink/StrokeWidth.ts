import { EXP7_PEN, type PenStyle } from "./PenStyle";

export type PressureProfile = "exp7";

export type StrokeWidthMode = "uniform";

export interface StrokeWidthPolicy {
	style: PenStyle;
	shapeWidth: boolean;
}

export function strokeWidthPolicy(
	style: PenStyle,
	widthMode?: StrokeWidthMode,
	pressureProfile?: PressureProfile
): StrokeWidthPolicy {
	if (widthMode !== "uniform") {
		if (pressureProfile !== "exp7") return { style, shapeWidth: true };
		return {
			style: { ...style, minWidthFactor: EXP7_PEN.minWidthFactor, gamma: EXP7_PEN.gamma,
				maxWidthFactor: EXP7_PEN.maxWidthFactor,
				pressureOffWidthFactor: EXP7_PEN.pressureOffWidthFactor, pressureProfile },
			shapeWidth: true,
		};
	}
	return {
		style: {
			...style,
			minWidthFactor: 1,
			gamma: 1,
			maxWidthFactor: 1,
			pressureOffWidthFactor: 1,
			pressureProfile: undefined,
		},
		shapeWidth: false,
	};
}
