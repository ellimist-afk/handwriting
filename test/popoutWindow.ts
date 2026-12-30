export type Listener = (ev: { type: string; [k: string]: unknown }) => void;
type ListenerOptions = boolean | { capture?: boolean; once?: boolean };
interface Entry {
	fn: Listener;
	capture: boolean;
	once: boolean;
}

export interface PopoutCall {
	op: "add" | "remove";
	target: string;
	type: string;
	afterClose: boolean;
}

export interface PopoutWindowOptions {
	clockStart?: number;
	hidden?: boolean;
	position?: string;
	devicePixelRatio?: number;
}

export interface PopoutWindow {
	readonly window: Window;
	readonly document: Document & { defaultView: Window };
	readonly calls: PopoutCall[];
	listeners(type: string): number;
	documentListeners(type: string): number;
	mediaListeners(query: string): number;
	dispatch(type: string, extra?: Record<string, unknown>): void;
	dispatchDocument(type: string, extra?: Record<string, unknown>): void;
	setHidden(hidden: boolean): void;
	advance(ms: number): void;
	frame(): void;
	pendingFrames(): number;
	pendingTimers(): number;
	close(): void;
	readonly closed: boolean;
}

export function makePopoutWindow(opts: PopoutWindowOptions = {}): PopoutWindow {
	let clock = opts.clockStart ?? 0;
	let hidden = opts.hidden ?? false;
	let closed = false;
	const calls: PopoutCall[] = [];
	const winListeners = new Map<string, Entry[]>();
	const docListeners = new Map<string, Entry[]>();
	const mediaLists: Array<{ query: string; listeners: Map<string, Entry[]> }> = [];
	let nextId = 1;
	const frames = new Map<number, (t: number) => void>();
	const timers: Array<{ id: number; at: number; fn: () => void }> = [];

	const captureOf = (o?: ListenerOptions): boolean => (typeof o === "boolean" ? o : !!o?.capture);
	const add = (map: Map<string, Entry[]>, key: string, fn: Listener, o?: ListenerOptions): void => {
		const list = map.get(key) ?? [];
		const capture = captureOf(o);
		if (list.some((e) => e.fn === fn && e.capture === capture)) return;
		list.push({ fn, capture, once: typeof o === "object" && !!o?.once });
		map.set(key, list);
	};
	const remove = (map: Map<string, Entry[]>, key: string, fn: Listener, o?: ListenerOptions): void => {
		const list = map.get(key);
		const capture = captureOf(o);
		const i = list ? list.findIndex((e) => e.fn === fn && e.capture === capture) : -1;
		if (list && i >= 0) list.splice(i, 1);
	};
	const fire = (map: Map<string, Entry[]>, type: string, ev: { type: string; [k: string]: unknown }): void => {
		const list = map.get(type);
		if (!list) return;
		for (const e of [...list]) {
			if (!list.includes(e)) continue;
			if (e.once) list.splice(list.indexOf(e), 1);
			e.fn(ev);
		}
	};
	const count = (map: Map<string, Entry[]>, type: string): number => map.get(type)?.length ?? 0;

	const mediaList = (query: string) => {
		const listeners = new Map<string, Entry[]>();
		mediaLists.push({ query, listeners });
		return {
			media: query,
			matches: false,
			addEventListener(type: string, fn: Listener, o?: ListenerOptions): void {
				calls.push({ op: "add", target: `media:${query}`, type, afterClose: closed });
				add(listeners, type, fn, o);
			},
			removeEventListener(type: string, fn: Listener, o?: ListenerOptions): void {
				calls.push({ op: "remove", target: `media:${query}`, type, afterClose: closed });
				remove(listeners, type, fn, o);
			},
		};
	};

	const doc = {
		get hidden(): boolean {
			return hidden;
		},
		get visibilityState(): string {
			return hidden ? "hidden" : "visible";
		},
		defaultView: null as unknown as Window,
		addEventListener(type: string, fn: Listener, o?: ListenerOptions): void {
			calls.push({ op: "add", target: "document", type, afterClose: closed });
			add(docListeners, type, fn, o);
		},
		removeEventListener(type: string, fn: Listener, o?: ListenerOptions): void {
			calls.push({ op: "remove", target: "document", type, afterClose: closed });
			remove(docListeners, type, fn, o);
		},
		body: {},
		documentElement: {},
	};

	const win = {
		document: doc,
		get closed(): boolean {
			return closed;
		},
		devicePixelRatio: opts.devicePixelRatio ?? 1,
		performance: { now: () => clock },
		addEventListener(type: string, fn: Listener, o?: ListenerOptions): void {
			calls.push({ op: "add", target: "window", type, afterClose: closed });
			add(winListeners, type, fn, o);
		},
		removeEventListener(type: string, fn: Listener, o?: ListenerOptions): void {
			calls.push({ op: "remove", target: "window", type, afterClose: closed });
			remove(winListeners, type, fn, o);
		},
		matchMedia: (query: string) => mediaList(query),
		getComputedStyle: () => ({ position: opts.position ?? "static" }),
		requestAnimationFrame(fn: (t: number) => void): number {
			const id = nextId++;
			frames.set(id, fn);
			return id;
		},
		cancelAnimationFrame(id: number): void {
			frames.delete(id);
		},
		setTimeout(fn: () => void, ms = 0): number {
			const id = nextId++;
			timers.push({ id, at: clock + ms, fn });
			return id;
		},
		clearTimeout(id: number): void {
			const i = timers.findIndex((t) => t.id === id);
			if (i >= 0) timers.splice(i, 1);
		},
	};
	doc.defaultView = win as unknown as Window;

	function dispatch(type: string, extra: Record<string, unknown> = {}): void {
		fire(winListeners, type, { type, ...extra });
	}

	function dispatchDocument(type: string, extra: Record<string, unknown> = {}): void {
		fire(docListeners, type, { type, ...extra });
	}

	function frame(): void {
		if (closed) return;
		const due = [...frames.entries()];
		frames.clear();
		for (const [, fn] of due) fn(clock);
	}

	function advance(ms: number): void {
		const until = clock + ms;
		for (;;) {
			if (closed) break;
			const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
			if (!due) break;
			clock = due.at;
			win.clearTimeout(due.id);
			due.fn();
		}
		clock = until;
	}

	return {
		window: win as unknown as Window,
		document: doc as unknown as Document & { defaultView: Window },
		calls,
		listeners: (type) => count(winListeners, type),
		documentListeners: (type) => count(docListeners, type),
		mediaListeners: (query) =>
			mediaLists.filter((l) => l.query === query).reduce((n, l) => n + count(l.listeners, "change"), 0),
		dispatch,
		dispatchDocument,
		setHidden(h: boolean): void {
			hidden = h;
			fire(docListeners, "visibilitychange", { type: "visibilitychange" });
			fire(winListeners, "visibilitychange", { type: "visibilitychange" });
		},
		advance,
		frame,
		pendingFrames: () => frames.size,
		pendingTimers: () => timers.length,
		close(): void {
			if (closed) return;
			dispatch("beforeunload");
			dispatch("pagehide");
			dispatch("unload");
			closed = true;
		},
		get closed(): boolean {
			return closed;
		},
	};
}
