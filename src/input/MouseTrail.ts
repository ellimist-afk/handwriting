import { PenSample } from "./PointerRouter";

const WINDOW = 4;

export class MouseTrail {
	private xs: number[] = [];
	private ys: number[] = [];

	reset(): void {
		this.xs.length = 0;
		this.ys.length = 0;
	}

	push(s: PenSample): PenSample {
		this.xs.push(s.x);
		this.ys.push(s.y);
		if (this.xs.length > WINDOW) {
			this.xs.shift();
			this.ys.shift();
		}
		const n = this.xs.length;
		if (n === 1) return s;
		let x = 0;
		let y = 0;
		for (let i = 0; i < n; i++) {
			x += this.xs[i]!;
			y += this.ys[i]!;
		}
		return { ...s, x: x / n, y: y / n };
	}
}
