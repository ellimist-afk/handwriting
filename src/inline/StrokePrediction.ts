let enabled = false;

export function predictionEnabled(): boolean {
	return enabled;
}

export function setPrediction(on: boolean): void {
	enabled = on;
}

let eink = false;

export function setPredictionEink(on: boolean): void {
	eink = on;
}

export function predictionEinkOn(): boolean {
	return eink;
}
