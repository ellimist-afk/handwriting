import { InkStroke, computeBBox } from "../ink/Stroke";

export const CALIBRATION_MARKS: ReadonlyArray<readonly [number, number]> = [
	[100, 100],
	[306, 396],
	[512, 692],
	[100, 692],
	[512, 100],
];

const ARM = 20;
const WIDTH = 1.5;

function line(id: string, x1: number, y1: number, x2: number, y2: number): InkStroke {
	const points = Array.from({ length: 9 }, (_, i) => {
		const t = i / 8;
		return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, pressure: 0.6, t: i * 8 };
	});
	return {
		id,
		tool: "pen",
		color: "#2ecc71",
		width: WIDTH,
		points,
		bbox: computeBBox(points, WIDTH),
		createdAt: 0,
	};
}

export function calibratedPage(pageNumber: number): boolean {
	return pageNumber === 1 || pageNumber % 10 === 0;
}

export function calibrationStrokes(pageNumber: number): InkStroke[] {
	if (!calibratedPage(pageNumber)) return [];
	const out: InkStroke[] = [];
	for (const [x, y] of CALIBRATION_MARKS) {
		out.push(line(`cal-${pageNumber}-${x}-${y}-h`, x - ARM, y, x + ARM, y));
		out.push(line(`cal-${pageNumber}-${x}-${y}-v`, x, y - ARM, x, y + ARM));
	}
	return out;
}
