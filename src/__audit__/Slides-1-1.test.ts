import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	ScreenRect,
	SlidesDeck,
	SlidesInkHost,
	noteMatchesDeck,
	splitSlideSections,
} from "../slides/SlidesInkSurface";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { PageData, ParseResult } from "../model/PageData";
import { setInkThemeOverride } from "../ink/InkTheme";

const TEST_BUILD_ID = "test-build";

type AnyEvent = Record<string, unknown> & { type: string };

const deckLogs: string[] = [];

beforeEach(() => {
	setDiagnosticsEnabled(false);
	deckLogs.length = 0;
	vi.spyOn(console, "debug").mockImplementation((...args: unknown[]) => {
		deckLogs.push(args.map(String).join(" "));
	});
});

afterEach(() => {
	setDiagnosticsEnabled(false);
	vi.restoreAllMocks();
	setInkThemeOverride(null);
});

class FakeEl {
	createEl(tag: string): FakeEl {
		const child = this.ownerDocument.createElement(tag);
		this.appendChild(child);
		return child;
	}
	createDiv(): FakeEl {
		return this.createEl("div");
	}
	readonly style: Record<string, string> = { position: "", touchAction: "" };
	readonly children: FakeEl[] = [];
	className = "";
	id = "";
	textContent = "";
	rect: ScreenRect = { left: 0, top: 0, width: 0, height: 0 };
	clientWidth = 0;
	clientHeight = 0;
	rectCalls = 0;
	backingWrites = 0;
	readonly classes = new Set<string>();
	readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
	readonly captured: number[] = [];
	readonly captureCalls: number[] = [];
	readonly classList = {
		add: (c: string) => void this.classes.add(c),
		remove: (c: string) => void this.classes.delete(c),
		contains: (c: string) => this.classes.has(c),
	};
	isContentEditable = false;
	readonly attributes = new Map<string, string>();
	private _tabIndex = -1;

	get tabIndex(): number {
		return this._tabIndex;
	}

	set tabIndex(v: number) {
		this._tabIndex = v;
		this.attributes.set("tabindex", String(v));
	}

	constructor(
		readonly tagName: string,
		readonly ownerDocument: FakeDoc
	) {}

	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(name, value);
	}

	setCssStyles(styles: Record<string, string>): void {
		Object.assign(this.style, styles);
	}

	addEventListener(type: string, fn: (ev: unknown) => void): void {
		this.listeners.push({ type, fn });
	}

	removeEventListener(type: string, fn: (ev: unknown) => void): void {
		const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
		if (i >= 0) this.listeners.splice(i, 1);
	}

	getBoundingClientRect(): ScreenRect {
		this.rectCalls++;
		return this.rect;
	}

	appendChild(child: FakeEl): void {
		if (child.parentElement) child.remove();
		this.children.push(child);
		child.parentElement = this;
	}

	parentElement: FakeEl | null = null;

	remove(): void {
		const p = this.parentElement;
		if (p) {
			const i = p.children.indexOf(this);
			if (i >= 0) p.children.splice(i, 1);
		}
		this.parentElement = null;
	}

	contains(other: unknown): boolean {
		return other === this;
	}

	readonly focusCalls: unknown[] = [];

	focus(options?: unknown): void {
		this.focusCalls.push(options);
		if (this.attributes.has("tabindex")) this.ownerDocument.activeElement = this;
	}

	blur(): void {
		if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
	}

	setPointerCapture(id: number): void {
		this.captured.push(id);
		this.captureCalls.push(id);
	}

	releasePointerCapture(id: number): void {
		const i = this.captured.indexOf(id);
		if (i >= 0) this.captured.splice(i, 1);
	}

	dispatch(ev: AnyEvent): void {
		for (const l of this.listeners.slice()) if (l.type === ev.type) l.fn(ev);
	}
}

function fakeCtx(counts: ClearCounts, granted: () => boolean, el: FakeEl): CanvasRenderingContext2D {
	return new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "clearRect")
					return (x: number, y: number, w: number, h: number) => {
						counts.clears++;
						counts.rects.push({ el, x, y, w, h });
					};
				if (prop === "getContextAttributes") return () => ({ desynchronized: granted() });
				return () => undefined;
			},
			set: () => true,
		}
	) as unknown as CanvasRenderingContext2D;
}

interface ClearCounts {
	clears: number;
	rects: Array<{ el: FakeEl; x: number; y: number; w: number; h: number }>;
}

class FakeDoc {
	refusedContextClass: string | undefined;
	activeElement: unknown = null;
	readonly clearCounts: ClearCounts = { clears: 0, rects: [] };
	grantedDesynchronized = false;
	defaultView!: FakeWin;
	head: { querySelector: (selectors: string) => unknown } | undefined;

	createElement(tag: string): FakeEl {
		const el = new FakeEl(tag, this);
		const counts = this.clearCounts;
		const doc = this;
		const canvas = el as unknown as {
			getContext: () => CanvasRenderingContext2D | null;
			width: number;
			height: number;
		};
		canvas.getContext = () => el.className === doc.refusedContextClass ? null : fakeCtx(counts, () => doc.grantedDesynchronized, el);
		let w = 0;
		let h = 0;
		Object.defineProperty(el, "width", {
			configurable: true,
			get: () => w,
			set: (v: number) => {
				w = v;
				el.backingWrites++;
			},
		});
		Object.defineProperty(el, "height", {
			configurable: true,
			get: () => h,
			set: (v: number) => {
				h = v;
				el.backingWrites++;
			},
		});
		canvas.width = 0;
		canvas.height = 0;
		el.backingWrites = 0;
		return el;
	}
}

class FakeWin {
	devicePixelRatio = 1;
	computedPosition = "static";
	navigator: { userAgent?: string; platform?: string; maxTouchPoints?: number } | undefined =
		undefined;
	computedBackground: unknown = undefined;
	readonly timers = new Map<number, { fn: () => void; delay: number }>();
	readonly frames = new Map<number, () => void>();
	private nextTimer = 1;
	private nextFrame = 1;

	setTimeout(fn: () => void, delay = 0): number {
		const id = this.nextTimer++;
		this.timers.set(id, { fn, delay });
		return id;
	}

	clearTimeout(id: number): void {
		this.timers.delete(id);
	}

	requestAnimationFrame(fn: () => void): number {
		const id = this.nextFrame++;
		this.frames.set(id, fn);
		return id;
	}

	cancelAnimationFrame(id: number): void {
		this.frames.delete(id);
	}

	getComputedStyle(): { position: string; backgroundColor: unknown } {
		return { position: this.computedPosition, backgroundColor: this.computedBackground };
	}

	readonly mediaQueries: Array<{ query: string; listeners: Array<() => void> }> = [];

	matchMedia(query: string): MediaQueryList {
		const entry = { query, listeners: [] as Array<() => void> };
		this.mediaQueries.push(entry);
		return {
			media: query,
			matches: true,
			addEventListener: (_type: string, fn: () => void) => void entry.listeners.push(fn),
			removeEventListener: (_type: string, fn: () => void) => {
				const i = entry.listeners.indexOf(fn);
				if (i >= 0) entry.listeners.splice(i, 1);
			},
		} as unknown as MediaQueryList;
	}

	resolutionListenerCount(): number {
		return this.mediaQueries.reduce((n, q) => n + q.listeners.length, 0);
	}

	changeResolution(dpr: number): void {
		this.devicePixelRatio = dpr;
		for (const q of [...this.mediaQueries]) for (const fn of [...q.listeners]) fn();
	}

	addEventListener(): void {
	}

	removeEventListener(): void {
	}

	readonly MutationObserver = class {
		observe(): void {
		}
		disconnect(): void {
		}
	};

	runTimers(maxDelay = Number.POSITIVE_INFINITY): void {
		for (const [id, t] of [...this.timers].sort((a, b) => a[0] - b[0])) {
			if (t.delay > maxDelay) continue;
			this.timers.delete(id);
			t.fn();
		}
	}

	runFrames(): void {
		for (const [id, fn] of [...this.frames].sort((a, b) => a[0] - b[0])) {
			this.frames.delete(id);
			fn();
		}
	}
}

interface Rig {
	deck: SlidesDeck;
	reveal: FakeEl;
	slides: FakeEl;
	win: FakeWin;
	doc: FakeDoc;
	scheduled: Array<{ id: string; page: PageData }>;
	savedNow: Array<{ id: string; page: PageData }>;
	claims: string[];
	loads: string[];
	notices: string[];
	logs: string[];
	wholeReads(): number;
	down(over?: Partial<AnyEvent>): void;
	move(x: number, y: number, over?: Partial<AnyEvent>): void;
	moveCoalesced(points: Array<{ x: number; y: number }>, over?: Partial<AnyEvent>): void;
	end(type: string, over?: Partial<AnyEvent>): void;
	click(): { stopped: boolean };
}

interface RigOptions {
	sections?: number;
	source?: string | null;
	pageId?: string | null;
	load?: (sidecarId: string) => Promise<ParseResult | null>;
	devicePixelRatio?: number;
	grantedDesynchronized?: boolean;
	refusedContextClass?: string;
	claim?: (path: string, proposed: string) => Promise<{ pageId: string; futureVersion?: number }>;
	saveNow?: (sidecarId: string, page: PageData) => Promise<void>;
	sectionText?: (i: number) => string;
	revealPosition?: string;
	revealTabIndex?: number;
	eraseWhole?: boolean;
	deckBackground?: unknown;
	deckStylesheet?: "black" | "white";
	bodyDark?: boolean;
	navigator?: { userAgent?: string; platform?: string; maxTouchPoints?: number };
}

function makeRig(opts: RigOptions = {}): Rig {
	const doc = new FakeDoc();
	const win = new FakeWin();
	doc.defaultView = win;
	win.computedBackground = opts.deckBackground;
	win.navigator = opts.navigator;
	if (opts.devicePixelRatio !== undefined) win.devicePixelRatio = opts.devicePixelRatio;
	if (opts.grantedDesynchronized !== undefined) doc.grantedDesynchronized = opts.grantedDesynchronized;
	doc.refusedContextClass = opts.refusedContextClass;
	if (opts.deckStylesheet !== undefined) {
		const href = `app://obsidian.md/lib/reveal/${opts.deckStylesheet}.css`;
		doc.head = {
			querySelector: (sel: string) => {
				const m = /^link\[href\*="([^"]+)"\]$/.exec(sel);
				return m && href.includes(m[1]!) ? { href } : null;
			},
		};
	}
	if (opts.bodyDark !== undefined) {
		const dark = opts.bodyDark;
		(doc as unknown as { body: unknown }).body = {
			classList: { contains: (c: string) => dark && c === "theme-dark" },
		};
	}
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	if (opts.revealPosition !== undefined) reveal.style.position = opts.revealPosition;
	if (opts.revealTabIndex !== undefined) reveal.tabIndex = opts.revealTabIndex;
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000;
	reveal.clientHeight = 800;
	slides.rect = { left: 20, top: 25, width: 480, height: 350 };
	slides.clientWidth = 960;
	slides.clientHeight = 700;
	const n = opts.sections ?? 2;
	for (let i = 0; i < n; i++) {
		const s = new FakeEl("section", doc);
		s.textContent = opts.sectionText ? opts.sectionText(i) : `slide ${i}`;
		if (i === 0) s.classes.add("present");
		slides.children.push(s);
	}
	const scheduled: Array<{ id: string; page: PageData }> = [];
	const savedNow: Array<{ id: string; page: PageData }> = [];
	const claims: string[] = [];
	const loads: string[] = [];
	const notices: string[] = [];
	let wholeReads = 0;
	const source =
		opts.source === undefined
			? Array.from({ length: n }, (_, i) => `slide ${i}`).join("\n\n---\n\n")
			: opts.source;
	const host: SlidesInkHost = {
		activeFilePath: () => "Deck.md",
		readSource: async () => source,
		readPageId: () => (opts.pageId === undefined ? "note-1" : opts.pageId),
		claimId: async (path, proposed) => {
			claims.push(path);
			if (opts.claim) return opts.claim(path, proposed);
			return { pageId: proposed };
		},
		newPageId: () => "note-1",
		loadSidecar: async (sidecarId) => {
			loads.push(sidecarId);
			return opts.load ? opts.load(sidecarId) : null;
		},
		scheduleSidecar: (id, page) => void scheduled.push({ id, page }),
		saveSidecarNow: async (id, page) => {
			savedNow.push({ id, page });
			await opts.saveNow?.(id, page);
		},
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => {
			wholeReads++;
			return opts.eraseWhole ?? true;
		},
		notify: (message) => void notices.push(message),
		buildId: TEST_BUILD_ID,
	};
	const deck = new SlidesDeck(
		container as unknown as HTMLElement,
		reveal as unknown as HTMLElement,
		slides as unknown as HTMLElement,
		host
	);
	let t = 0;
	const ev = (type: string, over: Partial<AnyEvent> = {}): AnyEvent => ({
		type,
		pointerId: 1,
		pointerType: "pen",
		isPrimary: true,
		buttons: 1,
		button: 0,
		clientX: 200,
		clientY: 200,
		pressure: 0.5,
		timeStamp: (t += 20),
		preventDefault: () => undefined,
		stopPropagation: () => undefined,
		...over,
	});
	return {
		deck,
		reveal,
		slides,
		win,
		doc,
		scheduled,
		savedNow,
		claims,
		loads,
		notices,
		logs: deckLogs,
		wholeReads: () => wholeReads,
		down: (over) => reveal.dispatch(ev("pointerdown", over)),
		move: (x, y, over) => reveal.dispatch(ev("pointermove", { clientX: x, clientY: y, ...over })),
		moveCoalesced: (points, over) => {
			const last = points[points.length - 1]!;
			const base = ev("pointermove", { clientX: last.x, clientY: last.y, ...over });
			const list = points.map((p, i) => ({
				...base,
				clientX: p.x,
				clientY: p.y,
				timeStamp: (base.timeStamp as number) - (points.length - 1 - i) * 4,
			}));
			base.getCoalescedEvents = () => list;
			reveal.dispatch(base);
		},
		end: (type, over) => reveal.dispatch(ev(type, over)),
		click: () => {
			const seen = { stopped: false };
			reveal.dispatch(ev("click", { stopPropagation: () => void (seen.stopped = true) }));
			return seen;
		},
	};
}

function drawStrokeOn(rig: Rig): void {
	rig.down();
	rig.move(260, 260);
	rig.move(300, 300);
	rig.end("pointerup");
}

const SECOND = "\n\n---\n\n# Two";

interface Case {
	name: string;
	first: string;
	rendered: string;
}

const control: Case = {
	name: "control: plain heading and paragraph",
	first: "# Quarterly review\n\nPlain words here",
	rendered: "Quarterly reviewPlain words here",
};

const cases: Case[] = [
	{
		name: "inline code in the title",
		first: "# Using `git rebase`\n\nSome text",
		rendered: "Using git rebaseSome text",
	},
	{
		name: "inline code, short title",
		first: "# Intro to `git`\n\nBy Alan",
		rendered: "Intro to gitBy Alan",
	},
	{
		name: "markdown image with alt text",
		first: "# Quarterly review\n\n![logo](logo.png)",
		rendered: "Quarterly review",
	},
	{
		name: "aliased wikilink",
		first: "# Intro\n\nSee [[Plan|the plan]] now",
		rendered: "IntroSee the plan now",
	},
	{
		name: "checked task",
		first: "# Agenda\n\n- [x] done",
		rendered: "Agenda\ndone\n",
	},
	{
		name: "sized image embed (loaded)",
		first: "# Quarterly review\n\n![[logo.png|300]]",
		rendered: "Quarterly review",
	},
];

async function runCase(c: Case): Promise<void> {
	const source = c.first + SECOND;
	const deckTexts = [c.rendered, "Two"];
	expect(splitSlideSections(source)).toHaveLength(2);
	const rig = makeRig({ source, sections: 2, sectionText: (i) => deckTexts[i]!, pageId: "note-1" });
	await Promise.all(rig.deck.inFlightWork());
	await new Promise((r) => setTimeout(r, 0));
	expect.soft(noteMatchesDeck(splitSlideSections(source), deckTexts), "noteMatchesDeck").toBe(true);
	expect.soft(rig.logs.join("\n"), "log").not.toContain("note check failed");
	expect.soft(rig.loads, "sidecar loads").toEqual(["note-1.slides"]);
	drawStrokeOn(rig);
	await new Promise((r) => setTimeout(r, 0));
	expect.soft(rig.scheduled.length, "strokes scheduled for save").toBe(1);
	expect.soft(rig.notices, "notices").toEqual([]);
	rig.deck.dispose();
}

describe("Slides-1-1: note check vs common first-slide Markdown", () => {
	it(control.name, async () => {
		await runCase(control);
	});
	it.each(cases)("$name", async (c) => {
		await runCase(c);
	});
});
