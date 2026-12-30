declare const process: { env: Record<string, string | undefined> };

export const CI_TIMING_FACTOR = 10;

export function onCi(env: Record<string, string | undefined> = process.env): boolean {
	const v = env.CI;
	return v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false";
}

export function timingBound(ms: number, env: Record<string, string | undefined> = process.env): number {
	return onCi(env) ? ms * CI_TIMING_FACTOR : ms;
}

const CI_SCALED_MISSING_DARK = 9;

export function missingDarkBound(scaled: boolean, env: Record<string, string | undefined> = process.env): number {
	return scaled && onCi(env) ? CI_SCALED_MISSING_DARK : 0;
}

export const CI_TIMING_RENDER_FILES: readonly string[] = [
	"PanBakeRepaint.test.ts",
	"SaveStallPenDown.test.ts",
	"ScrollCostInk.test.ts",
	"ScaleSnapLift.test.ts",
	"GridFallbackPixels.test.ts",
	"WetAllocLatency.test.ts",
	"ZoomOutStandInWiggle.arm.test.ts",
	"PinDropHeld.test.ts",
];
