export function timerHost(owner?: Window | null): Pick<Window, "setTimeout" | "clearTimeout"> {
	if (owner) return owner;
	if (typeof window !== "undefined") return window;
	return { setTimeout, clearTimeout };
}

export function animationHost(owner?: Window | null): Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame"> {
	if (owner) return owner;
	if (typeof window !== "undefined") return window;
	return { requestAnimationFrame, cancelAnimationFrame };
}
