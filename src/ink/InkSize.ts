import type { InkTool } from "./Stroke";

export const INK_SIZE_STEPS: ReadonlyArray<{ name: string; mult: number }> = [
	{ name: "fine", mult: 0.6 },
	{ name: "medium", mult: 1 },
	{ name: "bold", mult: 1.8 },
];

export const PEN_MIN_MULT = 0.075;

export function clampInkSize(mult: number, tool?: InkTool): number {
	if (!Number.isFinite(mult) || mult <= 0) return 1;
	return Math.min(4, Math.max(tool === "pen" ? PEN_MIN_MULT : 0.25, mult));
}

export function nextInkSize(current: number): { name: string; mult: number } {
	const i = INK_SIZE_STEPS.findIndex((s) => Math.abs(s.mult - current) < 1e-6);
	return INK_SIZE_STEPS[(i + 1) % INK_SIZE_STEPS.length] ?? INK_SIZE_STEPS[1]!;
}
