let forced: boolean | null = null;

export function deviceHasTouch(): boolean {
	if (forced !== null) return forced;
	const nav = typeof navigator === "undefined" ? undefined : navigator;
	const points = nav?.maxTouchPoints;
	if (typeof points === "number") return points > 0;
	return typeof window !== "undefined" && "ontouchstart" in window;
}

export function setHasTouchForTest(value: boolean | null): void {
	forced = value;
}
