export const LATE_DOWN_JOIN_MS = 400;

export interface HeldPenSample {
	readonly timeStamp: number;
	readonly buttons: number;
}

export class PressedRunHold<S extends HeldPenSample> {
	private pointerId: number | null = null;
	private firstAt: number | null = null;
	private expired = false;
	private rows: S[][] = [];
	private newestPressedTs = Number.NEGATIVE_INFINITY;
	private newestUnpressedTs = Number.NEGATIVE_INFINITY;

	note(pointerId: number, rowSamples: readonly S[], now: number): void {
		this.forPointer(pointerId);
		let row: S[] = [];
		for (const s of rowSamples) {
			if ((s.buttons & 1) === 0) {
				if (this.unpressedAt(s.timeStamp)) row = [];
				continue;
			}
			if (this.firstAt === null) this.firstAt = now;
			if (s.timeStamp > this.newestPressedTs) this.newestPressedTs = s.timeStamp;
			if (!this.expired && now - this.firstAt > LATE_DOWN_JOIN_MS) {
				this.expired = true;
				this.rows = [];
				row = [];
			}
			if (!this.expired) row.push(s);
		}
		if (row.length > 0) this.rows.push(row);
	}

	noteUnpressed(pointerId: number, timeStamp: number): void {
		this.forPointer(pointerId);
		this.unpressedAt(timeStamp);
	}

	holding(): boolean {
		return this.rows.length > 0;
	}

	take(pointerId: number, downTs: number, downButtons: number, now: number): S[][] {
		const heldFor = this.pointerId;
		const rows = this.rows;
		const firstAt = this.firstAt;
		const expired = this.expired;
		const newestUnpressedTs = this.newestUnpressedTs;
		this.clear();
		if (rows.length === 0 || heldFor !== pointerId || firstAt === null || expired) return [];
		if (now - firstAt > LATE_DOWN_JOIN_MS) return [];
		if (newestUnpressedTs > downTs) return [];
		const after = rows.map((row) => row.filter((s) => s.timeStamp > downTs)).filter((row) => row.length > 0);
		if (after.some((row) => row.some((s) => s.buttons !== downButtons))) return [];
		return after;
	}

	clear(): void {
		this.pointerId = null;
		this.newestUnpressedTs = Number.NEGATIVE_INFINITY;
		this.endRun();
	}

	private forPointer(pointerId: number): void {
		if (pointerId === this.pointerId) return;
		this.clear();
		this.pointerId = pointerId;
	}

	private unpressedAt(timeStamp: number): boolean {
		if (timeStamp > this.newestUnpressedTs) this.newestUnpressedTs = timeStamp;
		if (this.firstAt === null || timeStamp <= this.newestPressedTs) return false;
		this.endRun();
		return true;
	}

	private endRun(): void {
		this.firstAt = null;
		this.expired = false;
		this.rows = [];
		this.newestPressedTs = Number.NEGATIVE_INFINITY;
	}
}
