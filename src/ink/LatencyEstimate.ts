const WINDOW = 64;

const WARMUP = 24;

const IMPLAUSIBLE_MS = 500;

const ring: number[] = [];
let next = 0;
let cached: number | undefined;
let accepted = 0;

const HINT_CAPACITY = 64;
const HINT_MIN_BATCH = 24;
const pendingHint: number[] = [];
let pendingHintNext = 0;


function recompute(): void {
	if (ring.length < WARMUP) {
		cached = undefined;
		return;
	}
	const sorted = [...ring].sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	cached =
		sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export function recordPresentAge(ms: number): void {
	if (!Number.isFinite(ms) || ms < 0 || ms > IMPLAUSIBLE_MS) return;
	accepted++;
	if (pendingHint.length < HINT_CAPACITY) pendingHint.push(ms);
	else {
		pendingHint[pendingHintNext] = ms;
		pendingHintNext = (pendingHintNext + 1) % HINT_CAPACITY;
	}
	if (ring.length < WINDOW) ring.push(ms);
	else {
		ring[next] = ms;
		next = (next + 1) % WINDOW;
	}
	recompute();
}

export function presentLagMs(): number | undefined {
	return cached;
}

export function acceptedSampleCount(): number {
	return accepted;
}

export function consumeHintLagMs(): number | undefined {
	const batch = pendingHint.slice();
	pendingHint.length = 0;
	pendingHintNext = 0;
	if (batch.length < HINT_MIN_BATCH) return undefined;
	batch.sort((a, b) => a - b);
	const mid = batch.length >> 1;
	return batch.length % 2 === 0 ? (batch[mid - 1]! + batch[mid]!) / 2 : batch[mid]!;
}

export function discardHintSamples(): void {
	pendingHint.length = 0;
	pendingHintNext = 0;
}

export function resetLatencyEstimate(): void {
	ring.length = 0;
	next = 0;
	cached = undefined;
	accepted = 0;
	pendingHint.length = 0;
	pendingHintNext = 0;
}
