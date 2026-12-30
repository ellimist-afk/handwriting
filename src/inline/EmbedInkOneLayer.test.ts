import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { attachEmbedInkOnceReady, disarmPrintSwaps, embedInkChanged, initEmbedInkRefresh, teardownEmbedInk } from "./EmbedInk";
import * as rootFile from "./EmbedInkRoot";

const camel = (p: string): string => p.replace(/-([a-z])/g, (_all, c: string) => c.toUpperCase());

class El {
	readonly nodeType = 1;
	readonly attrs = new Map<string, string>();
	children: El[] = [];
	parentElement: El | null = null;
	readonly css: Record<string, string> = {};
	readonly style = Object.assign(this.css, {
		removeProperty: (p: string): void => void delete this.css[camel(p)],
		getPropertyValue: (p: string): string => this.css[camel(p)] ?? "",
		getPropertyPriority: (): string => "",
		setProperty: (p: string, v: string): void => void (this.css[camel(p)] = v),
	} as unknown as Record<string, string>);
	offsetTop = 0;
	offsetLeft = 0;
	offsetHeight = 24;
	offsetWidth = 300;
	clientWidth = 300;
	clientHeight = 300;
	scrollLeft = 0;
	scrollTop = 0;
	lines = 0;
	constructor(readonly tag: string, readonly ownerDocument: Doc, cls = "") {
		if (cls) this.attrs.set("class", cls);
	}
	get tagName(): string { return this.tag.toUpperCase(); }
	get localName(): string { return this.tag; }
	get isConnected(): boolean { return this === this.ownerDocument.body || (this.parentElement?.isConnected ?? false); }
	get offsetParent(): El | null { return this.parentElement; }
	get firstChild(): El | null { return this.children[0] ?? null; }
	get firstElementChild(): El | null { return this.children[0] ?? null; }
	get nextElementSibling(): El | null { const all = this.parentElement?.children ?? []; return all[all.indexOf(this) + 1] ?? null; }
	get textContent(): string { return ""; }
	names(): string[] { return (this.attrs.get("class") ?? "").split(" ").filter(Boolean); }
	get classList() {
		return {
			contains: (c: string): boolean => this.names().includes(c),
			add: (...cs: string[]): void => void this.attrs.set("class", [...new Set([...this.names(), ...cs])].join(" ")),
			remove: (...cs: string[]): void => void this.attrs.set("class", this.names().filter((n) => !cs.includes(n)).join(" ")),
		};
	}
	setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
	getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
	hasAttribute(k: string): boolean { return this.attrs.has(k); }
	removeAttribute(k: string): void { this.attrs.delete(k); }
	appendChild(c: El): El { return this.insertBefore(c, null); }
	insertBefore(c: El, before: El | null): El {
		c.remove();
		this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, c);
		c.parentElement = this;
		this.ownerDocument.changed(this);
		return c;
	}
	removeChild(c: El): El {
		this.children = this.children.filter((k) => k !== c);
		c.parentElement = null;
		this.ownerDocument.changed(this);
		return c;
	}
	remove(): void { this.parentElement?.removeChild(this); }
	contains(c: El | null): boolean { for (let n = c; n; n = n.parentElement) if (n === this) return true; return false; }
	private is(sel: string, scope: El | null): boolean {
		const parts = sel.trim().split(/\s+/);
		const one = (el: El, p: string): boolean => {
			if (p === ":scope") return el === scope;
			const m = /^([a-zA-Z0-9]*)((?:\.[\w-]+)*)$/.exec(p);
			return m !== null && (!m[1] || m[1].toLowerCase() === el.tag) && m[2]!.split(".").filter(Boolean).every((c) => el.names().includes(c));
		};
		const go = (el: El | null, i: number): boolean => {
			if (i < 0) return true;
			if (parts[i] === ">") { const up = el?.parentElement ?? null; return up !== null && one(up, parts[i - 1]!) && go(up, i - 2); }
			for (let n = el?.parentElement ?? null; n; n = n.parentElement) if (one(n, parts[i]!) && go(n, i - 1)) return true;
			return false;
		};
		return one(this, parts[parts.length - 1]!) && go(this, parts.length - 2);
	}
	matches(sel: string, scope: El | null = null): boolean { return sel.split(",").some((s) => this.is(s, scope)); }
	closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
	all(): El[] { return this.children.flatMap((c) => [c, ...c.all()]); }
	querySelectorAll(sel: string): El[] { return this.all().filter((c) => c.matches(sel, this)); }
	querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
	createEl(tag: string, o: { cls?: string } = {}): El { return this.appendChild(new El(tag, this.ownerDocument, o.cls)); }
	createDiv(o: { cls?: string } = {}): El { return this.createEl("div", o); }
	setCssStyles(s: Record<string, string>): void { Object.assign(this.css, s); }
	setCssProps(s: Record<string, string>): void { for (const [k, v] of Object.entries(s)) this.css[camel(k)] = v; }
	getBoundingClientRect() { const n = this.isConnected ? 300 : 0; return { left: 0, top: 0, right: n, bottom: n, width: n, height: n }; }
	getClientRects() { return [this.getBoundingClientRect()]; }
	addEventListener(): void {}
	removeEventListener(): void {}
	getContext(): unknown {
		const calls: Record<string, () => void> = { clearRect: () => void (this.lines = 0), stroke: () => void this.lines++, fill: () => void this.lines++ };
		return new Proxy({} as Record<string, unknown>, { get: (own, k) => own[k as string] ?? calls[k as string] ?? ((): void => {}), set: (own, k, v) => ((own[k as string] = v), true) });
	}
}

class Doc {
	readonly body: El = new El("body", this);
	readonly documentElement = { clientHeight: 900, clientWidth: 1200 };
	private now = 0;
	private timers: { at: number; run: () => void; id: number }[] = [];
	private ids = 0;
	private readonly told = new Set<() => void>();
	private news = false;
	readonly defaultView = {
		devicePixelRatio: 1,
		getComputedStyle: (el: El) => ({ position: el.css.position || "static", paddingLeft: "0px", paddingRight: "0px", boxSizing: "border-box", getPropertyValue: () => "" }),
		addEventListener: (): void => {},
		removeEventListener: (): void => {},
		matchMedia: () => ({ matches: false, addEventListener: (): void => {}, removeEventListener: (): void => {} }),
		setTimeout: (run: () => void, ms: number): number => (this.timers.push({ at: this.now + ms, run, id: ++this.ids }), this.ids),
		clearTimeout: (id: number): void => void (this.timers = this.timers.filter((t) => t.id !== id)),
		MutationObserver: this.observer(),
	};
	private observer() {
		const told = this.told;
		return class {
			constructor(private readonly tell: () => void) {}
			observe(): void { told.add(this.tell); }
			disconnect(): void { told.delete(this.tell); }
		};
	}
	createElementNS(_ns: string, tag: string): El { return new El(tag, this); }
	changed(at: El): void { if (at.isConnected) this.news = true; }
	async turn(): Promise<void> {
		for (let i = 0; i < 6; i++) await Promise.resolve();
		if (!this.news) return;
		this.news = false;
		for (const tell of [...this.told]) tell();
		for (let i = 0; i < 6; i++) await Promise.resolve();
	}
	async pass(ms: number): Promise<void> {
		await this.turn();
		for (const end = this.now + ms; ; ) {
			const next = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
			if (!next) { this.now = end; return; }
			this.now = next.at;
			this.timers = this.timers.filter((t) => t !== next);
			next.run();
			await this.turn();
		}
	}
}

const line = (id: string, y: number): InkStroke => ({ id, tool: "pen", color: "#ff0000", width: 2, createdAt: 0, bbox: { x: 40, y, width: 60, height: 10 },
	points: [{ x: 40, y, pressure: 0.5, t: 0 }, { x: 70, y: y + 10, pressure: 0.5, t: 8 }, { x: 100, y, pressure: 0.5, t: 16 }] }) as InkStroke;
const NOTE = "Note.md", OTHER = "Other.md", HEADING = "#The bare shelf";
let doc: Doc, ink: Record<string, InkStroke[]>, cards: { nodeEl: El; getData(): { subpath?: string } }[];
let wrong: string[], untrue: string[] = [];

const LATE = ["in place", "the same moment", "a frame later", "200 ms later", "the sizer a frame later, the view 200 ms later", "only the sizer, 200 ms later"] as const;
type Late = (typeof LATE)[number];

class View {
	private content: El | null = null;
	sizer!: El;
	private cancels: (() => void)[] = [];
	private frames: (() => void)[] = [];
	constructor(readonly box: El, readonly path: string, public link: string | undefined) {}
	async draw(late: Late, under = false, kept = false): Promise<void> {
		for (const cancel of this.cancels.splice(0)) cancel();
		if (kept && this.content) for (const c of [...this.content.children]) { if (c.names().includes("markdown-preview-view")) c.remove(); }
		else {
			this.content?.remove();
			this.content = this.box.createDiv({ cls: "markdown-embed-content node-insert-event" });
		}
		const content = this.content!, view = new El("div", doc, "markdown-preview-view markdown-rendered node-insert-event"), sizer = (this.sizer = new El("div", doc, "markdown-preview-sizer markdown-preview-section"));
		const steps: [number, () => void][] = late === "in place" ? [] : late === "the sizer a frame later, the view 200 ms later" ? [[16, () => void view.appendChild(sizer)], [200, () => void content.appendChild(view)]]
			: late === "only the sizer, 200 ms later" ? [[200, () => void view.appendChild(sizer)]] : [[late === "the same moment" ? 0 : late === "a frame later" ? 16 : 200, () => void content.appendChild(view)]];
		if (late === "in place" || late === "only the sizer, 200 ms later") content.appendChild(view);
		if (!late.includes("sizer")) view.appendChild(sizer);
		if (this.link?.startsWith("#")) this.title(under);
		for (let i = 0; i < 3; i++) this.piece();
		for (const [ms, step] of steps) {
			if (ms) await doc.pass(ms);
			step();
			await this.seen();
		}
		await doc.pass(300);
	}
	titles: boolean[] = [];
	private title(under: boolean): void {
		const header = new El("div", doc, "mod-header mod-ui"), box = header.createDiv({ cls: "inline-title markdown-rendered" });
		if (under) this.sizer.appendChild(header);
		this.titles.push(box.isConnected);
		this.ask(box.createEl("h4"), box);
		if (!under) this.sizer.appendChild(header);
	}
	piece(): El {
		const el = new El("div", doc, "el-p");
		this.ask(el, this.sizer);
		return this.sizer.appendChild(el);
	}
	private ask(el: El, container: El): void {
		this.cancels.push(attachEmbedInkOnceReady(el as unknown as HTMLElement, container as unknown as HTMLElement, this.path, () => ink[this.path]!, () => Promise.resolve(!this.link)));
	}
	layers(): string[] {
		return this.box.all().filter((e) => e.names().includes("handwriting-embed-ink") && e.css.display !== "none" && e.lines > 0)
			.filter((e) => { const at = e.parentElement!.closest(".markdown-embed"); return at === this.box || at === null; }).map((e) => e.parentElement!.names()[0]!);
	}
	private log: string[][] = [];
	async seen(): Promise<void> {
		await doc.turn();
		this.log.push(this.layers());
	}
	take(): string[][] { return this.log.splice(0); }
}

const EMBED = "markdown-embed show-inline-title is-loaded";
function card(link?: string): View {
	const nodeEl = doc.body.createDiv({ cls: "canvas-node" }), view = new View(nodeEl.createDiv({ cls: "canvas-node-container" }).createDiv({ cls: `canvas-node-content ${EMBED}` }), NOTE, link);
	cards.push({ nodeEl, getData: () => ({ subpath: view.link }) });
	return view;
}
const hover = (link?: string): View => new View(doc.body.createDiv({ cls: "popover hover-popover" }).createDiv({ cls: EMBED }), NOTE, link);
function embedIn(outer: View, link?: string): View {
	const span = outer.piece().createEl("span", { cls: `internal-embed ${EMBED} inline-embed` });
	span.setAttribute("src", `${OTHER}${link ?? ""}`);
	return new View(span, OTHER, link);
}

beforeEach(() => {
	doc = new Doc();
	cards = [];
	wrong = [];
	ink = { [NOTE]: [line("loose", 100)], [OTHER]: [line("other", 60)] };
	initEmbedInkRefresh((path) => ink[path] ?? []);
	const wire = (rootFile as { initEmbedInkCards?(read: (el: HTMLElement) => string | null): void }).initEmbedInkCards;
	wire?.((el) => {
		const card = cards.find((c) => c.nodeEl.contains(el as unknown as El));
		return card ? card.getData().subpath ?? "" : null;
	});
});
afterEach(() => {
	disarmPrintSwaps();
	teardownEmbedInk();
});

async function after(v: View): Promise<void> {
	await v.seen();
	v.piece();
	await v.seen();
	ink[v.path] = [...ink[v.path]!, line("more", 140)];
	embedInkChanged(v.path);
	await v.seen();
}
function holds(what: string, v: View, whole: boolean, hung = false): void {
	const counts = v.take().map((l) => l.length), titles = v.titles.splice(0);
	if (titles.join() !== (whole ? "" : String(hung))) untrue.push(`${what}: titles asked for in the page: ${titles.join() || "none"}`);
	if (Math.max(...counts) > (whole ? 1 : 0) || (whole && counts.at(-1) !== 1)) wrong.push(`${what}, layers with ink after each step: ${counts.join(" ")}`);
}

describe.each(LATE)("the view's inner place comes: %s", (late) => {
	const cell = (name: string, walk: () => Promise<void>): void => {
		const run = async (): Promise<void> => {
			await walk().catch((e: unknown) => void untrue.push(`${name}: ${String(e)}`));
			expect(wrong).toEqual([]);
		};
		if (late === "in place") it(name, run);
		else it.fails(`known limit, the state the base has too, not seen in the app: ${name}`, run);
	};
	for (const link of [undefined, HEADING]) {
		const name = link ? "a heading" : "the whole note";
		cell(`a card of ${name}, first drawn`, async () => {
			const v = card(link);
			await v.draw(late);
			await after(v);
			holds(`${late}, card of ${name}, first`, v, !link);
		});
		cell(`a card of ${name}, the app loaded anew: its header hangs in the view before its title is asked for`, async () => {
			const v = card(link);
			await v.draw(late, true);
			await after(v);
			holds(`${late}, card of ${name}, loaded anew`, v, !link, late === "in place");
		});
		cell(`a hover on a link to ${name}, and a second one`, async () => {
			for (const time of ["first", "second"]) {
				const v = hover(link);
				await v.draw(late);
				await after(v);
				holds(`${late}, ${time} hover of ${name}`, v, !link);
				v.box.parentElement!.remove();
			}
		});
		for (const outer of [undefined, HEADING]) cell(`an embed of ${link ? "a heading of" : "all of"} another note in a card of ${outer ? "a heading" : "a whole note"}`, async () => {
			const v = card(outer);
			await v.draw("in place");
			const inner = embedIn(v, link);
			await inner.draw(late);
			await after(inner);
			await v.seen();
			holds(`${late}, embed of ${name} in a card of ${outer ? "a heading" : "the whole"}`, inner, !link);
			holds(`${late}, that card of ${outer ? "a heading" : "the whole"}`, v, !outer);
		});
	}
	for (const kept of [false, true]) cell(`a card of the whole note narrowed to a heading and whole again, its content box ${kept ? "kept" : "made anew, as in the app"}`, async () => {
		const v = card();
		await v.draw("in place");
		await v.seen();
		holds(`${late}, card before, box ${kept ? "kept" : "anew"}`, v, true);
		for (const time of ["", ", a second time"]) for (const link of [HEADING, undefined]) {
			v.link = link;
			await v.draw(late, false, kept);
			await after(v);
			holds(`${late}, card ${link ? "narrowed" : "whole again"}${time}, box ${kept ? "kept" : "anew"}`, v, !link);
		}
	});
	it("each state above was the one it says", () => expect(untrue.splice(0)).toEqual([]));
});
