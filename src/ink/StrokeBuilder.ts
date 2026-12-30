import { pressureSensitivityEnabled } from "./PenStyle";
import { InkPoint, InkStroke, InkTool, STROKE_GEN, computeBBox, newStrokeId } from "./Stroke";
import type { StrokeWidthMode, PressureProfile } from "./StrokeWidth";

const RELEASE_PRESSURE_MAX = 0.025;
const CONFIDENT_CONTACT_PRESSURE = 0.08;
const RELEASE_MIN_MS = 8;
const RELEASE_MIN_TRAVEL = 3;
export const RELEASE_MAX_MS = 50;
const LIGHT_START_MAX_MS = 50;
const LIGHT_START_REST_MEDIAN = 0.25;

export const COARSE_GRID_MIN_CSS = 0.75;
export const COARSE_GRID_TOLERANCE = 0.02;
export const COARSE_GRID_RUN = 6;

export class CoarseGrid {
	engaged = true;
	run = 0;
	devicePxPerWorld = 1;

	observe(dx: number, dy: number): void {
		if (dx === 0 && dy === 0) return;
		const onGrid =
			Math.abs(dx - Math.round(dx)) <= COARSE_GRID_TOLERANCE &&
			Math.abs(dy - Math.round(dy)) <= COARSE_GRID_TOLERANCE;
		if (onGrid === this.engaged) {
			this.run = 0;
		} else if (++this.run >= COARSE_GRID_RUN) {
			this.engaged = onGrid;
			this.run = 0;
		}
	}
}

const coarseGrids = new Map<string, CoarseGrid>();

export function coarseGridFor(
	surface: string,
	pointerType: string,
	devicePixelRatio: number,
	devicePxPerWorld: number
): CoarseGrid | undefined {
	if (!(devicePixelRatio > 0) || !(devicePxPerWorld > 0)) return undefined;
	if (1 / devicePixelRatio < COARSE_GRID_MIN_CSS) return undefined;
	const key = `${surface}:${pointerType}`;
	let grid = coarseGrids.get(key);
	if (!grid) {
		grid = new CoarseGrid();
		coarseGrids.set(key, grid);
	}
	grid.devicePxPerWorld = devicePxPerWorld;
	return grid;
}

export class StrokeBuilder {
	private points: InkPoint[] = [];
	private arrivalPressure: number[] = [];
	private latestPressure: number[] = [];
	private startedAt = 0;
	private tool: InkTool;
	private color: string;
	private width: number;
	private minDist: number;
	private readonly pressureProfile: PressureProfile | undefined;
	private grid: CoarseGrid | undefined;
	private rawX = 0;
	private rawY = 0;
	private rawPressure = 0;
	private rawT = 0;
	private rawTiltX: number | undefined;
	private rawTiltY: number | undefined;
	private rawHeld = false;
	private rawAveraged = false;

	constructor(
		tool: InkTool,
		color: string,
		width: number,
		minDistWorld = 0.15,
		private device?: "mouse",
		private widthMode?: StrokeWidthMode
	) {
		this.tool = tool;
		this.color = color;
		this.width = width;
		this.minDist = minDistWorld;
		this.pressureProfile = tool === "pen" && widthMode !== "uniform" ? "exp7" : undefined;
	}

	get pointCount(): number {
		return this.points.length;
	}

	get lastPoint(): InkPoint | undefined {
		return this.points[this.points.length - 1];
	}

	get resolvedPressureProfile(): PressureProfile | undefined {
		return this.pressureProfile;
	}

	start(now: number, grid?: CoarseGrid): void {
		this.startedAt = now;
		this.points = [];
		this.arrivalPressure = [];
		this.latestPressure = [];
		this.grid = grid;
		this.rawHeld = false;
		this.rawAveraged = false;
	}

	add(x: number, y: number, pressure: number, timestamp: number, tiltX?: number, tiltY?: number): InkPoint | undefined {
		const grid = this.grid;
		if (grid) {
			const px = this.rawX;
			const py = this.rawY;
			const held = this.rawHeld;
			this.rawX = x;
			this.rawY = y;
			this.rawHeld = true;
			this.rawAveraged = false;
			if (held) {
				grid.observe((x - px) * grid.devicePxPerWorld, (y - py) * grid.devicePxPerWorld);
				if (grid.engaged) {
					x = (x + px) / 2;
					y = (y + py) / 2;
					this.rawAveraged = true;
					this.rawPressure = pressure;
					this.rawT = timestamp;
					this.rawTiltX = tiltX;
					this.rawTiltY = tiltY;
				}
			}
		}
		const prev = this.lastPoint;
		if (prev) {
			const dx = x - prev.x;
			const dy = y - prev.y;
			if (dx * dx + dy * dy < this.minDist * this.minDist) {
				this.latestPressure[this.points.length - 1] = pressure;
				return undefined;
			}
		}
		const point: InkPoint = {
			x,
			y,
			pressure,
			t: Math.max(0, Math.round(timestamp - this.startedAt)),
		};
		if (tiltX !== undefined) point.tiltX = tiltX;
		if (tiltY !== undefined) point.tiltY = tiltY;
		this.points.push(point);
		this.arrivalPressure.push(pressure);
		this.latestPressure.push(pressure);
		return point;
	}

	flushRaw(): InkPoint | undefined {
		const grid = this.grid;
		if (!grid || !this.rawHeld || !this.rawAveraged) return undefined;
		this.rawAveraged = false;
		this.grid = undefined;
		const point = this.add(this.rawX, this.rawY, this.rawPressure, this.rawT, this.rawTiltX, this.rawTiltY);
		this.grid = grid;
		return point;
	}

	finish(): InkStroke | undefined {
		const result = this.buildStroke(this.points);
		return result;
	}

	finishReleaseFiltered(): InkStroke[] {
		const groups = this.releaseFilteredPointGroups();
		if (groups.length === 0) {
			return [];
		}
		const createdAt = Date.now();
		const result = groups
			.map((points) => this.buildStroke(points, createdAt))
			.filter((stroke): stroke is InkStroke => stroke !== undefined);
		return result;
	}

	snapshot(): InkStroke[] {
		const stroke = this.buildStroke(this.points.map(point => ({ ...point })), this.startedAt, "snap-preview");
		return stroke ? [stroke] : [];
	}

	snapshotReleaseFiltered(): InkStroke[] {
		return this.releaseFilteredPointGroups()
			.map(points => this.buildStroke(points.map(point => ({ ...point })), this.startedAt, "snap-preview"))
			.filter((stroke): stroke is InkStroke => stroke !== undefined);
	}

	private buildStroke(points: InkPoint[], createdAt = Date.now(), id?: string): InkStroke | undefined {
		if (points.length === 0) return undefined;
		const finishedPoints = points.length === 1
			? [points[0]!, { ...points[0]!, x: points[0]!.x + 0.01, t: points[0]!.t + 1 }]
			: points;
		const tap = this.pressureProfile !== undefined && this.points.length === 1;
		return {
			id: id ?? newStrokeId(),
			tool: this.tool,
			color: this.color,
			width: this.width,
			points: finishedPoints,
			bbox: computeBBox(finishedPoints, this.width * 2),
			createdAt,
			...(this.device === "mouse" ? { device: this.device } : {}),
			...(this.widthMode === "uniform" || tap ? { widthMode: "uniform" as const } : {}),
			...(this.pressureProfile && !tap ? { pressureProfile: this.pressureProfile } : {}),
			pressureSensitivity: pressureSensitivityEnabled() ? "on" : "off",
			gen: STROKE_GEN,
		};
	}

	private releaseFilteredPointGroups(): InkPoint[][] {
		if (this.points.length === 0) return [];
		const groups: InkPoint[][] = [];
		let groupStart = this.lightStartCut();
		let confidentContactSeen = false;
		let i = groupStart;

		while (i < this.points.length) {
			const arrival = this.releasePressure(i);
			if (arrival >= CONFIDENT_CONTACT_PRESSURE) confidentContactSeen = true;
			if (!confidentContactSeen || arrival > RELEASE_PRESSURE_MAX) {
				i++;
				continue;
			}

			const gapStart = i;
			let recoveryConfirmed = -1;
			for (let j = i + 1; j < this.points.length; j++) {
				if (this.releasePressure(j) >= CONFIDENT_CONTACT_PRESSURE) {
					recoveryConfirmed = j;
					break;
				}
			}

			if (recoveryConfirmed >= 0) {
				i = recoveryConfirmed + 1;
				continue;
			}

			const gapEnd = this.points.length - 1;
			const releaseEdge = Math.max(groupStart, gapStart - 1);
			const duration = this.points[gapEnd]!.t - this.points[releaseEdge]!.t;
			const travel = this.pathLength(releaseEdge, gapEnd);
			const lightSpan = this.points[gapEnd]!.t - this.points[gapStart]!.t;
			const provenRelease =
				duration >= RELEASE_MIN_MS &&
				travel >= RELEASE_MIN_TRAVEL &&
				lightSpan <= RELEASE_MAX_MS;
			if (!provenRelease) break;

			groups.push(this.points.slice(groupStart, gapStart));
			groupStart = this.points.length;
			break;
		}

		if (groupStart < this.points.length) groups.push(this.points.slice(groupStart));
		return groups.filter((points) => points.length > 0);
	}

	private lightStartCut(): number {
		const cut = this.points.findIndex((_, i) => this.releasePressure(i) >= CONFIDENT_CONTACT_PRESSURE);
		if (cut <= 0) return 0;
		if (this.points[cut - 1]!.t - this.points[0]!.t > LIGHT_START_MAX_MS) return 0;
		const rest = this.points.slice(cut).map((_, k) => this.releasePressure(cut + k)).sort((a, b) => a - b);
		const mid = rest.length >> 1;
		const median = rest.length % 2 === 1 ? rest[mid]! : (rest[mid - 1]! + rest[mid]!) / 2;
		return median >= LIGHT_START_REST_MEDIAN ? cut : 0;
	}

	private releasePressure(i: number): number {
		return Math.max(this.arrivalPressure[i] ?? 0, this.latestPressure[i] ?? 0);
	}

	private pathLength(from: number, to: number): number {
		let length = 0;
		for (let i = from + 1; i <= to; i++) {
			const a = this.points[i - 1]!;
			const b = this.points[i]!;
			length += Math.hypot(b.x - a.x, b.y - a.y);
		}
		return length;
	}
}
