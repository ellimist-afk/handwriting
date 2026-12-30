let enabled = false;
export function mouseInkEnabled(): boolean {
	return enabled;
}

export function setMouseInk(on: boolean): void {
	enabled = on;
}

let toolPicked = false;

export function markToolPicked(): void {
	toolPicked = true;
}

export function clearToolPicked(): void {
	toolPicked = false;
}

export function toolPickedHere(): boolean {
	return toolPicked;
}

export function toolIsLit(penInksHere: boolean): boolean {
	return penInksHere && toolPicked;
}

export function mouseDrawsFromLitTool(deviceHasNeverSeenAPen: boolean, toolLit: boolean): boolean {
	return deviceHasNeverSeenAPen && toolLit;
}

export function mouseActsAsPen(
	pointerType?: string,
	toolLit = false,
	deviceHasNeverSeenAPen = false
): boolean {
	return pointerType === "mouse" && (enabled || mouseDrawsFromLitTool(deviceHasNeverSeenAPen, toolLit));
}

export function armMouseInkQuietly(): void {
	if (enabled) return;
	enabled = true;
}

export function disarmMouseInkQuietly(): void {
	if (!enabled) return;
	enabled = false;
}

let mousePutDown = false;
export function markMousePutDown(): void {
	mousePutDown = true;
}
export function consumeMousePutDown(): boolean {
	const was = mousePutDown;
	mousePutDown = false;
	return was;
}
