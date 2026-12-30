import { MAX_PINCH_SCALE, MAX_VIEWPORT_LAYOUT } from "./PinchScale";
import { alreadyMoved, forgetMove } from "./NoteRename";

export interface NoteCamera {
	zoom: number;
	left: number;
	top: number;
}

interface Kept extends NoteCamera {
	at: number;
}

export interface NoteCameraStore {
	load(key: string): unknown;
	save(key: string, value: unknown): void;
}

const KEY = "handwriting:note-cameras";
const VERSION = 1;
const WRITE_DELAY_MS = 500;
const MAX_ENTRIES = 300;

const cameras = new Map<string, Kept>();
let store: NoteCameraStore | null = null;
let read = false;
let writeTimer: number | null = null;

function valid(c: NoteCamera): boolean {
	const limit = c.zoom > 1 ? 64 / (.05 * c.zoom) : 0;
	return Number.isFinite(c.zoom) && c.zoom > 0 && Number.isFinite(c.left) && Number.isFinite(c.top) &&
		c.left >= (limit && -MAX_VIEWPORT_LAYOUT) && c.top >= -limit;
}

export function setNoteCameraStore(next: NoteCameraStore): void {
	cancelWrite();
	cameras.clear();
	store = next;
	read = false;
}

function ensureRead(): void {
	if (read || !store) return;
	read = true;
	let value: unknown;
	try {
		value = store.load(KEY);
		if (typeof value === "string") value = JSON.parse(value);
	} catch {
		return;
	}
	if (!value || typeof value !== "object") return;
	const { v, cameras: stored } = value as { v?: unknown; cameras?: unknown };
	if (v !== VERSION || !stored || typeof stored !== "object") return;
	for (const [path, c] of Object.entries(stored as Record<string, Partial<Kept>>)) {
		if (!c || typeof c !== "object") continue;
		const kept = { zoom: Number(c.zoom), left: Number(c.left), top: Number(c.top), at: Number.isFinite(c.at) ? Number(c.at) : 0 };
		if (valid(kept)) cameras.set(path, { ...kept, zoom: Math.min(MAX_PINCH_SCALE, kept.zoom) });
	}
}

function cancelWrite(): void {
	if (writeTimer !== null) window.clearTimeout(writeTimer);
	writeTimer = null;
}

function scheduleWrite(): void {
	if (!store) return;
	cancelWrite();
	writeTimer = window.setTimeout(write, WRITE_DELAY_MS);
}

function write(): void {
	writeTimer = null;
	if (!store) return;
	const out: Record<string, Kept> = {};
	for (const [path, c] of cameras) out[path] = { zoom: c.zoom, left: c.left, top: c.top, at: c.at };
	store.save(KEY, { v: VERSION, cameras: out });
}

function prune(): void {
	if (cameras.size <= MAX_ENTRIES) return;
	const byAge = [...cameras].sort((a, b) => a[1].at - b[1].at);
	for (const [path] of byAge.slice(0, cameras.size - MAX_ENTRIES)) cameras.delete(path);
}

export const noteCameras = {
	save(path: string, camera: NoteCamera): void {
		if (!valid(camera)) return;
		if (camera.zoom > MAX_PINCH_SCALE) camera = { ...camera, zoom: MAX_PINCH_SCALE };
		ensureRead();
		if (camera.zoom === 1 && camera.left === 0 && camera.top === 0) {
			if (!cameras.delete(path)) return;
		} else {
			const kept = cameras.get(path);
			if (kept && kept.zoom === camera.zoom && kept.left === camera.left && kept.top === camera.top) return;
			cameras.delete(path);
			cameras.set(path, { zoom: camera.zoom, left: camera.left, top: camera.top, at: Date.now() });
			prune();
		}
		scheduleWrite();
	},
	get(path: string): NoteCamera | null {
		ensureRead();
		const c = cameras.get(path);
		return c ? { zoom: c.zoom, left: c.left, top: c.top } : null;
	},
	handleRename(oldPath: string, newPath: string): void {
		if (alreadyMoved(this, oldPath, newPath)) return;
		ensureRead();
		const camera = cameras.get(oldPath);
		if (!camera) return;
		cameras.delete(oldPath);
		cameras.set(newPath, camera);
		scheduleWrite();
	},
	handleDelete(path: string): void {
		forgetMove(this, path);
		ensureRead();
		if (cameras.delete(path)) scheduleWrite();
	},
	dropVanished(exists: (path: string) => boolean): void {
		ensureRead();
		let dropped = false;
		for (const path of [...cameras.keys()]) {
			if (!exists(path)) {
				cameras.delete(path);
				dropped = true;
			}
		}
		if (dropped) scheduleWrite();
	},
	flush(): void {
		if (writeTimer === null) return;
		cancelWrite();
		write();
	},
	clear(): void {
		forgetMove(this);
		cancelWrite();
		cameras.clear();
		store = null;
		read = false;
	},
};
