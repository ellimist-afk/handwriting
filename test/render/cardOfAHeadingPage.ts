import { Platform } from "obsidian";
import { embedInkChanged, embedInkLayerCount, initEmbedInkFontRef, initEmbedInkRefresh } from "../../src/inline/EmbedInk";
import * as embedInkRoot from "../../src/inline/EmbedInkRoot";
import type { InkStroke } from "../../src/ink/Stroke";
import { inlineInk } from "../../src/inline/InkOverlay";
import HandwritingPlugin from "../../src/main";
import { installObsidianDom } from "./obsidianDom";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();

export type Kind = "card" | "hover" | "embed" | "reading";
export interface Show {
	kind: Kind;
	sub?: string;
	text?: string;
	link?: "none" | "no getData" | "an error" | "not listed";
	at?: [number, number, number, number];
}
export interface Seen {
	layers: { on: string; left: number; top: number }[];
	inner: { layers: number; words: { left: number; top: number } } | null;
	words: { left: number; top: number };
	bare: string;
	range: number;
	box: { x: number; y: number; width: number; height: number };
}

const PATH = "Note.md", OTHER = "Sketch.md";
let file = "", readMs = 0, ink: InkStroke[] = [], otherText = "", otherInk: InkStroke[] = [];
const parsed: ((file: unknown) => void)[] = [];
const note = { path: PATH, extension: "md" }, other = { path: OTHER, extension: "md" };
const fileAt = (path: string) => (path === PATH ? note : path === OTHER ? other : null);
const textOf = (at: unknown): string => (at === other ? otherText : file);
const inkOf = (path: string): InkStroke[] => (path === OTHER ? otherInk : ink);

interface Group { type: string; from: number; to: number }
function groupsOf(lines: string[]): Group[] {
	const out: Group[] = [], front = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
	if (front > 0) out.push({ type: "yaml", from: 0, to: front });
	lines.forEach((line, i) => {
		if (i <= front || line.trim() === "") return;
		const last = out[out.length - 1], type = /^#{1,6} /.test(line) ? "heading" : "paragraph";
		if (type === "paragraph" && last?.type === type && last.to === i - 1) last.to = i;
		else out.push({ type, from: i, to: i });
	});
	return out;
}
const EMBED = /!\[\[(Sketch)(#[^\]]+)?\]\]/;
const named = (line: string): string => line.replace(/^#+ /, "").replace(EMBED, (_all, name: string, part?: string) => name + (part ?? "").replace("#", " "));
const levelOf = (line: string): number => /^(#{1,6}) /.exec(line)?.[1]!.length ?? 0;
const loc = (line: number) => ({ line, col: 0, offset: 0 });
function cacheOf(text: string): object {
	const lines = text.split("\n"), parts = groupsOf(lines);
	const at = (g: Group) => ({ start: loc(g.from), end: loc(g.to) });
	return {
		sections: parts.map((g) => ({ type: g.type, position: at(g) })),
		headings: parts.filter((g) => g.type === "heading").map((g) => ({ heading: lines[g.from]!.replace(/^#+ /, ""), level: levelOf(lines[g.from]!), position: at(g) })),
		blocks: Object.fromEntries(parts.flatMap((g) => {
			const id = / \^([\w-]+)$/.exec(lines[g.to]!)?.[1];
			return id ? [[id, { id, position: at(g) }]] : [];
		})),
	};
}
function partOf(text: string, sub: string | undefined): { title: string | null; text: string } {
	if (!sub) return { title: null, text };
	const lines = text.split("\n");
	if (sub.startsWith("#^")) {
		const g = groupsOf(lines).find((p) => lines[p.to]!.endsWith(` ${sub.slice(1)}`))!;
		return { title: null, text: lines.slice(g.from, g.to + 1).join("\n") };
	}
	const from = lines.findIndex((line) => levelOf(line) > 0 && named(line) === sub.slice(1)), level = levelOf(lines[from]!);
	const end = lines.findIndex((line, i) => i > from && levelOf(line) > 0 && levelOf(line) <= level);
	return { title: lines[from]!, text: lines.slice(from + 1, end < 0 ? undefined : end).join("\n") };
}

type Child = { onload?(): void; onunload?(): void };
type Post = (el: HTMLElement, ctx: object) => unknown;
let post: Post | null = null;
const cards = new Map<string, { nodeEl: HTMLElement; getData?(): object }>();
const app = {
	vault: {
		getFileByPath: fileAt,
		getAbstractFileByPath: fileAt,
		cachedRead: async (at: unknown): Promise<string> => {
			if (readMs > 0) await new Promise((r) => setTimeout(r, readMs));
			return textOf(at);
		},
		on: () => ({}),
	},
	metadataCache: { getFileCache: (at: unknown) => cacheOf(textOf(at)), on: (_name: string, run: (file: unknown) => void) => (parsed.push(run), {}) },
	workspace: { getLeavesOfType: (type: string) => (type === "canvas" ? [{ view: {} }, { view: { canvas: { nodes: cards } } }] : []), on: () => ({}) },
};
Object.assign(inlineInk, { isLoaded: () => true, strokes: inkOf, images: () => [], attachments: () => [], ensureLoaded: async () => false });
const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
	app, settings: { devDiagnostics: false }, registerEvent: () => {}, register: () => {}, registerMarkdownPostProcessor: (run: Post) => (post = run),
} as object) as HandwritingPlugin & { onloadEmbeds(): void };
plugin.onloadEmbeds();
initEmbedInkRefresh(inkOf);
initEmbedInkFontRef(() => 10);

const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const settle = async (n = 8): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};
const board = document.body.createDiv({ cls: "canvas-wrapper" }).createDiv({ cls: "canvas" });

class View {
	readonly host: HTMLElement;
	content!: HTMLElement;
	view!: HTMLElement;
	sizer!: HTMLElement;
	private parts: { el: HTMLElement; html: string; from: number; to: number }[] = [];
	private readonly children: Child[] = [];
	private text = "";

	constructor(readonly name: string, readonly o: Show) {
		const [x, y, w, h] = o.at ?? [20, 20, 500, 400];
		this.host = o.kind === "card" ? board.createDiv({ cls: "canvas-node" }) : document.body.createDiv({ cls: o.kind === "hover" ? "popover hover-popover" : "pane" });
		this.host.style.cssText = `left:${x}px;top:${y}px;width:${w}px;${o.kind === "hover" ? `max-height:${h}px${o.sub ? ";min-height:240px" : ""}` : `height:${h}px`}`;
		this.build(o);
	}

	build(o: Show, emptied = false): void {
		const kept = this.content as HTMLElement | undefined;
		this.unload();
		this.parts = [];
		const shape = "markdown-embed show-inline-title is-loaded";
		const outer = kept ? kept.parentElement! : o.kind === "card" ? this.host.createDiv({ cls: "canvas-node-container" }).createDiv({ cls: `canvas-node-content ${shape}` })
			: o.kind === "hover" ? this.host.createDiv({ cls: shape })
			: o.kind === "reading" ? this.host.createDiv({ cls: "markdown-reading-view" })
			: this.host.createDiv({ cls: "markdown-preview-view markdown-rendered" }).createDiv({ cls: "markdown-preview-sizer" }).createEl("p").createSpan({ cls: `internal-embed ${shape} inline-embed` });
		if (o.kind === "embed") outer.setAttribute("src", `Note${o.sub ?? ""}`);
		if (emptied) kept?.empty();
		else if (kept) this.view.remove();
		this.content = kept ?? (o.kind === "reading" ? outer : outer.createDiv({ cls: "markdown-embed-content node-insert-event" }));
		this.view = this.content.createDiv({ cls: "markdown-preview-view markdown-rendered node-insert-event" });
		this.sizer = this.view.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		this.sizer.createDiv({ cls: "markdown-preview-pusher" });
		cards.delete(this.name);
		if (o.kind === "card" && o.link !== "not listed") cards.set(this.name, { nodeEl: this.host, ...(o.link === "no getData" ? {} : { getData: () => {
			if (o.link === "an error") throw new Error("no link");
			return { type: "file", file: PATH, ...(o.link === "none" ? {} : { subpath: o.sub ?? "" }) };
		} }) });
		const { title, text } = partOf(file, o.sub);
		if (o.kind === "embed" || o.kind === "reading") this.render(title === null ? text : `${title}\n${text}`);
		else {
			const head = createDiv({ cls: "mod-header mod-ui" }), box = createDiv({ cls: `inline-title${title === null ? "" : " markdown-rendered"}` });
			if (title === null) box.textContent = "Note";
			else {
				const el = box.createEl("h4");
				this.write(el, title.replace(/^#+ /, ""));
				if (o.kind === "card") head.appendChild(box);
				this.ask(el, box, () => null);
			}
			head.appendChild(box);
			this.render(o.text ?? text);
			this.sizer.insertBefore(head, this.sizer.firstChild!.nextSibling);
		}
	}

	private write(line: HTMLElement, words: string): void {
		const got = EMBED.exec(words);
		if (!got) return void (line.textContent = words);
		const span = line.createSpan({ cls: "internal-embed markdown-embed show-inline-title is-loaded inline-embed" });
		span.setAttribute("src", got[1]! + (got[2] ?? ""));
		requestAnimationFrame(() => {
			const sizer = span.createDiv({ cls: "markdown-embed-content node-insert-event" }).createDiv({ cls: "markdown-preview-view markdown-rendered node-insert-event" })
				.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
			const { title, text } = partOf(otherText, got[2]), all = title === null ? text : `${title}\n${text}`, lines = all.split("\n");
			for (const g of groupsOf(lines)) {
				const el = createDiv({ cls: g.type === "heading" ? "el-h4" : "el-p" });
				el.createEl(g.type === "heading" ? "h4" : "p", { text: lines.slice(g.from, g.to + 1).join("\n").replace(/^#+ /, "") });
				this.ask(el, sizer, () => ({ text: all, lineStart: g.from, lineEnd: g.to }), OTHER);
				sizer.appendChild(el);
			}
		});
	}

	private ask(el: HTMLElement, containerEl: HTMLElement, getSectionInfo: () => object | null, sourcePath = PATH): void {
		post!(el, { docId: this.name, sourcePath, containerEl, getSectionInfo, addChild: (child: Child) => (this.children.push(child), child.onload?.()) });
	}

	render(text: string): void {
		this.text = text;
		const lines = text.split("\n"), old = this.parts;
		this.parts = groupsOf(lines).map((g) => {
			const html = lines.slice(g.from, g.to + 1).join("\n"), kept = old.findIndex((p) => p.html === html);
			if (kept >= 0) return { ...old.splice(kept, 1)[0]!, from: g.from, to: g.to };
			const el = createDiv({ cls: g.type === "yaml" ? "el-pre mod-frontmatter mod-ui" : g.type === "heading" ? "el-h4" : "el-p" });
			if (g.type !== "yaml") this.write(el.createEl(g.type === "heading" ? "h4" : "p"), html.replace(/^#+ /, "").replace(/ \^[\w-]+$/, ""));
			return { el, html, from: g.from, to: g.to };
		});
		const drawn = this.parts.filter((p) => !p.el.isConnected);
		for (const p of drawn) this.ask(p.el, this.sizer, () => {
			const now = this.parts.find((q) => q.el === p.el);
			return now ? { text: this.text, lineStart: now.from, lineEnd: now.to } : null;
		});
		for (const p of old) p.el.remove();
		for (const p of this.parts) this.sizer.appendChild(p.el);
	}

	private unload(): void {
		for (const child of this.children.splice(0)) child.onunload?.();
	}

	close(): void {
		this.host.remove();
		cards.delete(this.name);
		this.unload();
	}

	look(): Seen {
		const at = this.host.getBoundingClientRect(), k = at.width / this.host.offsetWidth;
		const place = (el: Element) => {
			const r = el.getBoundingClientRect();
			return { left: Math.round(((r.left - at.left) / k) * 100) / 100, top: Math.round(((r.top - at.top) / k) * 100) / 100 };
		};
		const inner = this.host.querySelector("[src^=Sketch]"), all = [...this.host.querySelectorAll<HTMLCanvasElement>(".handwriting-embed-ink")];
		const canvases = all.filter((c) => !inner?.contains(c)), first = [...this.view.querySelectorAll(".el-p")].find((p) => !inner?.contains(p));
		return {
			layers: canvases.map((c) => ({ on: c.parentElement!.classList[0]!, ...place(c) })),
			inner: inner && { layers: all.length - canvases.length, words: place(inner.querySelector(".el-p")!) },
			words: place(first ?? this.view),
			bare: (this.content.cloneNode(false) as HTMLElement).outerHTML,
			range: Math.max(this.content.scrollHeight - this.content.clientHeight, this.view.scrollHeight - this.view.clientHeight, this.host.scrollHeight - this.host.clientHeight),
			box: { x: at.left, y: at.top, width: at.width, height: at.height },
		};
	}
}
const views = new Map<string, View>();
const out = (): Record<string, Seen> => Object.fromEntries([...views].filter(([, v]) => v.host.isConnected).map(([name, v]) => [name, v.look()]));

const api = {
	computer: (): boolean => Platform.isDesktop && Platform.isDesktopApp && !Platform.isMobile && !Platform.isMobileApp,
	note(text: string, strokes: InkStroke[], ms = 0): void {
		for (const v of views.values()) v.close();
		views.clear();
		file = text;
		ink = strokes;
		readMs = ms;
		board.style.transform = "";
		embedInkChanged(PATH);
	},
	other(text: string, strokes: InkStroke[]): void {
		otherText = text;
		otherInk = strokes;
		embedInkChanged(OTHER);
	},
	async open(all: Record<string, Show>): Promise<Record<string, Seen>> {
		for (const [name, o] of Object.entries(all)) {
			views.get(name)?.close();
			views.set(name, new View(name, o));
		}
		await settle();
		return out();
	},
	async watch(name: string, o: Show, frames: number): Promise<{ ms: number; layers: number; top: number; range: number; height: number }[]> {
		const seen: { ms: number; layers: number; top: number; range: number; height: number }[] = [], begun = performance.now(), v = new View(name, o);
		views.set(name, v);
		for (let i = 0; i < frames; i++) {
			await frame();
			const l = v.look();
			seen.push({ ms: Math.round((performance.now() - begun) * 10) / 10, layers: l.layers.length, top: l.words.top, range: l.range, height: l.box.height });
		}
		return seen;
	},
	async zoom(k: number): Promise<Record<string, Seen>> {
		board.style.transform = `scale(${k})`;
		await settle();
		return out();
	},
	async size(name: string, width: number, height: number): Promise<Record<string, Seen>> {
		Object.assign(views.get(name)!.host.style, { width: `${width}px`, height: `${height}px` });
		await settle();
		return out();
	},
	async away(name: string): Promise<Record<string, Seen>> {
		const { host } = views.get(name)!, on = host.parentElement!;
		host.remove();
		await settle();
		embedInkChanged(PATH);
		await settle();
		on.appendChild(host);
		await settle();
		return out();
	},
	links(set: boolean): void {
		if (set) plugin.onloadEmbeds();
		else embedInkRoot.initEmbedInkCards(null);
	},
	async relink(name: string, sub?: string, emptied = false): Promise<{ frames: Record<string, string>; now: Record<string, Seen> }> {
		const seen: Record<string, string> = {}, v = views.get(name)!;
		v.build({ ...v.o, sub }, emptied);
		for (let i = 0; i < 12; i++) {
			await frame();
			for (const [n, now] of Object.entries(out())) seen[n] = (seen[n] ?? "") + now.layers.length;
		}
		return { frames: seen, now: out() };
	},
	async type(name: string, text: string, frames = 20): Promise<number[]> {
		const seen: number[] = [], v = views.get(name)!;
		v.render(text);
		for (let i = 0; i < frames; i++) {
			await frame();
			seen.push(v.look().layers.length);
		}
		return seen;
	},
	async save(text: string): Promise<Record<string, Seen>> {
		file = text;
		for (const run of parsed) run(note);
		await settle();
		return out();
	},
	async ink(strokes: InkStroke[]): Promise<Record<string, Seen>> {
		ink = strokes;
		embedInkChanged(PATH);
		await settle();
		return out();
	},
	look: out,
	roots: embedInkLayerCount,
};
export type CardApi = typeof api;
(window as unknown as { cards: CardApi }).cards = api;
