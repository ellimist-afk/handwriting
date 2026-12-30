const LAG_THRESHOLD_MS = 40;

const REQUIRED_RUN = 3;

let run = 0;
let offered = false;

export function noteLag(batchMedianMs: number | undefined): boolean {
	if (offered) return false;
	if (batchMedianMs === undefined || batchMedianMs < LAG_THRESHOLD_MS) {
		run = 0;
		return false;
	}
	run++;
	if (run < REQUIRED_RUN) return false;
	offered = true;
	return true;
}

export function resetEinkHintProgress(): void {
	run = 0;
}

export function resetEinkHint(): void {
	run = 0;
	offered = false;
}
