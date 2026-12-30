import { timerHost } from "../util/RuntimeScheduler";

export interface PdfSeenPathsStore {
	load(): unknown;
	save(saved: string | null): void;
}

export interface SeenPdf {
	path: string;
	size: number;
	mtime: number;
}

interface Span {
	first: number;
	last: number | null;
	size: number;
	mtime: number;
}

type Kept = [tick: number, path: string, came: 0 | 1, size: number, mtime: number];

export const MOST_GONE_KEPT = 1000;
export const SAVE_AFTER_MS = 1000;
export const MOST_SAVED_CHARS = 256 * 1024;
export const MOST_EVENT_CHARS = 32 * 1024;

const isTick = (n: unknown, most: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= most;
const isStat = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= -1;
const statNumber = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : -1);
const parsed = (raw: unknown): unknown => {
	if (typeof raw !== "string") return raw;
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
};

export function seenPdf(file: { path: string; stat?: { size?: unknown; mtime?: unknown } | null }): SeenPdf {
	return { path: file.path, size: statNumber(file.stat?.size), mtime: statNumber(file.stat?.mtime) };
}

const sameStat = (a: { size: number; mtime: number }, b: { size: number; mtime: number }) =>
	a.size >= 0 && a.mtime >= 0 && a.size === b.size && a.mtime === b.mtime;

export class PdfSeenPaths {
	private tick = 0;
	private readonly spans = new Map<string, Span>();
	private listedYet = false;
	private off = false;
	private timer: number | null = null;
	private kept: Kept[] = [];
	private eventsHeld = false;
	private readonly folded = new Set<string>();

	constructor(
		private readonly store: PdfSeenPathsStore,
		private readonly events?: PdfSeenPathsStore
	) {
		let raw: unknown;
		let rawEvents: unknown;
		try {
			raw = store.load();
			rawEvents = events?.load();
		} catch {
			this.turnOff();
			return;
		}
		this.eventsHeld = rawEvents !== null && rawEvents !== undefined;
		const saved = parsed(raw) as { tick?: unknown; spans?: unknown } | null;
		if (!saved || typeof saved !== "object" || !isTick(saved.tick, Number.MAX_SAFE_INTEGER) || !Array.isArray(saved.spans)) return;
		const tick = saved.tick;
		const spans = new Map<string, Span>();
		for (const entry of saved.spans as unknown[]) {
			if (!Array.isArray(entry) || entry.length !== 5) return;
			const [path, first, last, size, mtime] = entry as unknown[];
			if (typeof path !== "string" || !isTick(first, tick) || spans.has(path) || !isStat(size) || !isStat(mtime)) return;
			if (last !== null && !(isTick(last, tick) && last >= first)) return;
			spans.set(path, { first, last, size, mtime });
		}
		let at = tick;
		if (this.eventsHeld) {
			const list = parsed(rawEvents);
			if (!Array.isArray(list)) return;
			let order = 1;
			for (const entry of list as unknown[]) {
				if (!Array.isArray(entry) || entry.length !== 5) return;
				const [t, path, came, size, mtime] = entry as unknown[];
				if (!isTick(t, Number.MAX_SAFE_INTEGER) || t < order || typeof path !== "string") return;
				if ((came !== 0 && came !== 1) || !isStat(size) || !isStat(mtime)) return;
				order = t;
				if (t <= tick) continue;
				if (came === 1) spans.set(path, { first: t, last: null, size, mtime });
				else {
					const span = spans.get(path);
					if (span?.last === null) span.last = t - 1;
				}
				at = t;
			}
		}
		this.tick = at;
		for (const [path, span] of spans) {
			this.spans.set(path, span);
			this.folded.add(path.normalize("NFC"));
		}
	}

	listed(files: readonly SeenPdf[]): void {
		if (this.listedYet || this.off) return;
		this.listedYet = true;
		this.folded.clear();
		this.tick++;
		const here = new Map(files.map((f) => [f.path, f]));
		for (const [path, span] of this.spans) {
			if (span.last === null && !here.has(path)) span.last = this.tick - 1;
		}
		for (const [path, file] of here) {
			const span = this.spans.get(path);
			if (span?.last === null && sameStat(span, file)) continue;
			this.spans.set(path, { first: this.tick, last: null, size: file.size, mtime: file.mtime });
		}
		this.write();
	}

	arrived(file: SeenPdf): void {
		if (!this.listedYet || this.off) return;
		this.tick++;
		this.spans.set(file.path, { first: this.tick, last: null, size: file.size, mtime: file.mtime });
		this.changed([[this.tick, file.path, 1, file.size, file.mtime]]);
	}

	left(path: string): void {
		if (!this.listedYet || this.off) return;
		const span = this.spans.get(path);
		if (!span || span.last !== null) return;
		this.tick++;
		span.last = this.tick - 1;
		this.changed([[this.tick, path, 0, -1, -1]]);
	}

	renamed(from: string, to: SeenPdf): void {
		if (!this.listedYet || this.off) return;
		this.tick++;
		const old = this.spans.get(from);
		if (old && old.last === null) old.last = this.tick - 1;
		this.spans.set(to.path, { first: this.tick, last: null, size: to.size, mtime: to.mtime });
		this.changed([
			[this.tick, from, 0, -1, -1],
			[this.tick, to.path, 1, to.size, to.mtime],
		]);
	}

	unknownBeforeListing(path: string): boolean {
		if (this.off || this.listedYet || this.tick < 1) return false;
		return !this.folded.has(path.normalize("NFC"));
	}

	flush(): void {
		if (this.timer === null) return;
		this.write();
	}

	private changed(entries: Kept[]): void {
		if (this.events) {
			this.kept.push(...entries);
			const saved = JSON.stringify(this.kept);
			if (saved.length > MOST_EVENT_CHARS) {
				this.write();
				return;
			}
			try {
				this.events.save(saved);
			} catch {
				this.turnOff();
				return;
			}
			this.eventsHeld = true;
		}
		if (this.timer !== null) return;
		this.timer = timerHost().setTimeout(() => {
			this.timer = null;
			this.write();
		}, SAVE_AFTER_MS);
	}

	private write(): void {
		if (this.off) return;
		if (this.timer !== null) {
			timerHost().clearTimeout(this.timer);
			this.timer = null;
		}
		const gone = [...this.spans].filter(([, s]) => s.last !== null).sort(([, a], [, b]) => b.last! - a.last!);
		for (const [path] of gone.slice(MOST_GONE_KEPT)) this.spans.delete(path);
		const saved = JSON.stringify({
			tick: this.tick,
			spans: [...this.spans].map(([path, s]) => [path, s.first, s.last, s.size, s.mtime]),
		});
		if (saved.length > MOST_SAVED_CHARS) {
			this.turnOff();
			return;
		}
		try {
			this.store.save(saved);
		} catch {
			this.turnOff();
			return;
		}
		this.kept = [];
		if (!this.events || !this.eventsHeld) return;
		this.eventsHeld = false;
		try {
			this.events.save(null);
		} catch {
			/* empty */
		}
	}

	private turnOff(): void {
		this.off = true;
		this.spans.clear();
		this.folded.clear();
		this.kept = [];
		if (this.timer !== null) {
			timerHost().clearTimeout(this.timer);
			this.timer = null;
		}
		for (const store of [this.store, this.events]) {
			try {
				store?.save(null);
			} catch {
				/* empty */
			}
		}
	}
}
