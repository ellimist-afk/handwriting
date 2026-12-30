export class StrokeFrame {
	private lockedFlag = false;

	get locked(): boolean {
		return this.lockedFlag;
	}

	begin(): void {
		this.lockedFlag = true;
	}

	end(): void {
		this.lockedFlag = false;
	}

	cancel(): void {
		this.lockedFlag = false;
	}
}
