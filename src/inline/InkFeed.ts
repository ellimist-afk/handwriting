export interface InkFeedHooks {
	strokeStarted?(): void;
	strokeEnded?(): void;
}

export class InkFeedArbiter<H = unknown> {
	private rawThisStroke = false;
	private lastFedTs = Infinity;
	private held: H[] = [];
	private claimedAt = Infinity;
	private moved = false;
	private lift: H | null = null;
	private stopLiftWait: (() => void) | null = null;

	constructor(private readonly hooks: InkFeedHooks = {}) {}

	noteMove(): void {
		this.moved = true;
	}

	movedThisStroke(): boolean {
		return this.moved;
	}

	holdLift(lift: H, contact: H, stopWait: () => void): void {
		this.dropLift();
		this.held.push(contact);
		this.lift = lift;
		this.stopLiftWait = stopWait;
	}

	liftWaiting(): H | null {
		return this.lift;
	}

	takeLift(): H | null {
		const lift = this.lift;
		this.dropLift();
		return lift;
	}

	private dropLift(): void {
		const stop = this.stopLiftWait;
		this.lift = null;
		this.stopLiftWait = null;
		stop?.();
	}

	rawArrived(_timestamps: readonly number[], payload: H): boolean {
		if (this.rawThisStroke) return false;
		if (this.held.length === 0 && !(this.claimedAt > this.lastFedTs)) {
			this.rawThisStroke = true;
			return false;
		}
		this.held.push(payload);
		return true;
	}

	heldCount(): number {
		return this.held.length;
	}

	takeHeld(): H[] {
		if (this.held.length === 0) return [];
		const out = this.held;
		this.held = [];
		this.rawThisStroke = true;
		return out;
	}

	noteRawChannel(): void {
		this.rawThisStroke = true;
	}

	moveFeedsInk(): boolean {
		return !this.rawThisStroke;
	}

	strokeStart(downTs: number, claimedAt: number = downTs): void {
		this.lastFedTs = downTs;
		this.claimedAt = claimedAt;
		this.rawThisStroke = false;
		this.held = [];
		this.moved = false;
		this.dropLift();
		this.hooks.strokeStarted?.();
	}

	strokeEnd(): void {
		this.lastFedTs = Infinity;
		this.claimedAt = Infinity;
		this.held = [];
		this.moved = false;
		this.dropLift();
		this.hooks.strokeEnded?.();
	}

	feed(timestamps: readonly number[]): number[] {
		const floor = this.lastFedTs;
		let hi = floor;
		const out: number[] = [];
		for (let i = 0; i < timestamps.length; i++) {
			const ts = timestamps[i];
			if (ts !== undefined && ts > floor) {
				out.push(i);
				if (ts > hi) hi = ts;
			}
		}
		this.lastFedTs = hi;
		return out;
	}
}
