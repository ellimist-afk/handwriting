const listeners = new Set<(path: string) => void>();

export function onInkChanged(fn: (path: string) => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

export function notifyInkChanged(path: string): void {
	for (const fn of [...listeners]) fn(path);
}

const rereadListeners = new Set<(path: string) => void>();

export function onInkReread(fn: (path: string) => void): () => void {
	rereadListeners.add(fn);
	return () => rereadListeners.delete(fn);
}

export function notifyInkReread(path: string): void {
	for (const fn of [...rereadListeners]) fn(path);
}
