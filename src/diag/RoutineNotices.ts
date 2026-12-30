let routineVisible = false;

export function setRoutineNoticesVisible(on: boolean): void {
	routineVisible = on;
}

export function routineNoticesVisible(): boolean {
	return routineVisible;
}
