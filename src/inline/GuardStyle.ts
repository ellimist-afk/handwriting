export const GUARD_SUBTREE_CLASS = "handwriting-touch-guard";

export interface GuardStyleTarget {
	setCssStyles(styles: { touchAction: string }): void;
	classList: { add(name: string): void; remove(name: string): void };
}

export function armGuardStyle(el: GuardStyleTarget, touchAction = "none"): void {
	el.setCssStyles({ touchAction });
	el.classList.add(GUARD_SUBTREE_CLASS);
}

export function disarmGuardStyle(el: GuardStyleTarget, restoreTo: string): void {
	el.setCssStyles({ touchAction: restoreTo });
	el.classList.remove(GUARD_SUBTREE_CLASS);
}
