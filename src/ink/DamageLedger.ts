import { BBox } from "./Stroke";

const MAX_RECTS = 12;
const PAD = 4;

export class DamageLedger {
	private rects: BBox[] = [];
	private everything = true;
	private merged = false;

	addRect(b: BBox): void {
		if (this.everything) return;
		const r = { x: b.x - PAD, y: b.y - PAD, width: b.width + 2 * PAD, height: b.height + 2 * PAD };
		if (this.merged) {
			this.rects = [union(this.rects[0]!, r)];
			return;
		}
		if (this.rects.length >= MAX_RECTS) {
			this.rects = [this.rects.reduce(union, r)];
			this.merged = true;
			return;
		}
		this.rects.push(r);
	}

	addAll(): void {
		this.everything = true;
		this.rects = [];
		this.merged = false;
	}

	get isAll(): boolean {
		return this.everything;
	}

	get isEmpty(): boolean {
		return !this.everything && this.rects.length === 0;
	}

	take(): "all" | BBox[] {
		if (this.everything) {
			this.everything = false;
			this.rects = [];
			return "all";
		}
		const out = this.rects;
		this.rects = [];
		this.merged = false;
		return out;
	}
}

function union(a: BBox, b: BBox): BBox {
	const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
	return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export function shiftPlan(
	dxWorld: number,
	dyWorld: number,
	zoom: number,
	camX: number,
	camY: number,
	cssW: number,
	cssH: number
): { shiftX: number; shiftY: number; exposed: BBox[] } | null {
	const shiftX = -dxWorld * zoom;
	const shiftY = -dyWorld * zoom;
	if (Math.abs(shiftX) >= cssW || Math.abs(shiftY) >= cssH) return null;
	if (shiftX === 0 && shiftY === 0) return { shiftX: 0, shiftY: 0, exposed: [] };
	const worldW = cssW / zoom;
	const worldH = cssH / zoom;
	const exposed: BBox[] = [];
	if (shiftX < 0) {
		exposed.push({ x: camX + worldW + shiftX / zoom, y: camY, width: -shiftX / zoom, height: worldH });
	} else if (shiftX > 0) {
		exposed.push({ x: camX, y: camY, width: shiftX / zoom, height: worldH });
	}
	const bandX = shiftX > 0 ? camX + shiftX / zoom : camX;
	const bandW = worldW - Math.abs(shiftX) / zoom;
	if (shiftY < 0) {
		exposed.push({ x: bandX, y: camY + worldH + shiftY / zoom, width: bandW, height: -shiftY / zoom });
	} else if (shiftY > 0) {
		exposed.push({ x: bandX, y: camY, width: bandW, height: shiftY / zoom });
	}
	return { shiftX, shiftY, exposed };
}
