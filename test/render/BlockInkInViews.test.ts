import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

const PAGE = `
import { Text as EditorText } from "@codemirror/state";
import { Platform } from "obsidian";
import { attachEmbedInkOnceReady, embedInkChanged, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkLineSignature, initEmbedInkRefresh, placeStrokes, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { embedInkResolveRoot, embedInkAnchor } from "../../src/inline/EmbedInkRoot";
import { lineKey } from "../../src/inline/LineAnchor";
import { targetAt } from "../../src/inline/InkAttachments";
import { inlineInk } from "../../src/inline/InkOverlayRegistry";
import { blockLayout } from "../../src/blocks/BlockEmbed";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { blockPictureFrame } from "../../src/blocks/BlockSvgWriter";
import { installObsidianDom } from "./obsidianDom";
installObsidianDom();
const make = function (tag, o) { const e = document.createElement(tag); if (o?.cls) e.className = o.cls; for (const [k, v] of Object.entries(o?.attr ?? {})) e.setAttribute(k, v); if (o?.text) e.textContent = o.text; this.appendChild(e); return e; };
window.made = window.looks = 0;
for (const name of ["querySelector", "querySelectorAll"]) {
	const ask = Element.prototype[name];
	Element.prototype[name] = function (selector) { if (selector.includes("handwriting-block")) window.looks++; return ask.call(this, selector); };
}
HTMLElement.prototype.createEl = function (tag, o) { if (tag === "img") window.made++; return make.call(this, tag, o); };
HTMLElement.prototype.createDiv = function (o) { return make.call(this, "div", o); };
HTMLElement.prototype.setCssStyles = SVGElement.prototype.setCssStyles = function (s) { for (const k of Object.keys(s)) this.style[k] = s[k]; };
window.createDiv ??= () => document.createElement("div");
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const frames = async n => { for (let i = 0; i < n; i++) await frame(); };
const ROW = 24, COLUMN = 670, FONT = 16, NOTE = "Rain.md", REST = 12;
const picture = (w, h, version = 1) => "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' data-version='" + version + "' width='" + w + "' height='" + h + "' viewBox='0 0 " + w + " " + h + "'><rect width='" + w + "' height='" + h + "' fill='#cde'/></svg>");
const TAGS = { thematicBreak: "hr", heading: "h2", table: "table", callout: "div", math: "div" };
const sectionsIn = src => {
	const out = [];
	for (let i = 0; i < src.length; i++) {
		if (!src[i]) continue;
		const type = { "-": "thematicBreak", "#": "heading", "|": "table", ">": "callout", "$": "math" }[src[i][0]] ?? "paragraph", lineStart = i;
		if (/table|callout|math/.test(type)) while (src[i + 1]) i++;
		out.push({ type, lineStart, lineEnd: i });
	}
	return out;
};
const shades = Array.from({ length: 40 }, (_, k) => "#ff00" + (k + 16).toString(16));

const inkIn = (view, words) => {
	const rows = [];
	for (const c of view.querySelectorAll("canvas")) {
		const r = c.getBoundingClientRect(), x = Math.round((words.getBoundingClientRect().left + 28 - r.left) * c.width / r.width);
		if (!(r.width > 0) || !(c.width > 0) || !(c.height > 0) || x < 0 || x >= c.width) continue;
		const d = c.getContext("2d").getImageData(x, 0, 1, c.height).data;
		for (let y = 0; y < c.height; y++) if (d[4 * y] > 245 && d[4 * y + 1] < 10 && d[4 * y + 3] > 100) rows.push(r.top + (y + 0.5) * r.height / c.height);
	}
	return rows.length ? rows.reduce((t, y) => t + y, 0) / rows.length : null;
};

class Renderer {
	constructor(view, long, post, own) {
		Object.assign(this, { view, long, post, own, sizer: view.firstElementChild, pusher: view.firstElementChild.firstElementChild, sections: [], text: "", lastText: null, rendered: null, waits: 0, queued: false, parsing: false, asked: 0 });
		this.header = { el: document.createElement("div"), rendered: true, line: -1, start: { line: 0 }, end: { line: 0 }, resetCompute() {} };
		this.header.el.className = "mod-header mod-ui";
	}
	set(text) { this.text = text; this.queueRender(); }
	rerender(full) {
		this.lastText = null;
		if (full) for (const s of this.sections) if (s !== this.header) { s.rendered = false; s.el.replaceChildren(); }
		this.queueRender();
	}
	queueRender() {
		this.rendered ??= [];
		if (this.queued) return;
		this.queued = true;
		requestAnimationFrame(() => { this.queued = false; this.onRender(); });
	}
	onRendered(run) { this.asked++; if (this.rendered) this.rendered.push(run); else run(); }
	info(s) { return { text: this.lastText || "", lineStart: s.line, lineEnd: s.line }; }
	parse(text) {
		const old = this.sections.filter(s => s !== this.header);
		this.sections = [this.header, ...text.split("\\n").flatMap((html, line) => {
			if (!html) return [];
			const at = old.findIndex(s => s.html === html), s = at < 0 ? { html, el: document.createElement("div"), rendered: false, resetCompute() {} } : old.splice(at, 1)[0];
			return [Object.assign(s, { line, start: { line }, end: { line } })];
		})];
		for (const s of old) s.el.remove();
		this.lastText = text;
	}
	async parseLater() {
		if (this.parsing) return;
		this.parsing = true;
		const text = this.text;
		await frames(5);
		this.parse(text);
		this.onRender();
		this.parsing = false;
	}
	onRender() {
		if (this.view.offsetParent === null) return;
		const { view, sizer, own } = this, top = view.scrollTop;
		if (this.lastText !== this.text) { if (this.long) this.parseLater(); else this.parse(this.text); }
		for (const s of this.sections) {
			if (s.rendered) continue;
			s.rendered = true;
			s.p = s.el.appendChild(document.createElement("p"));
			s.p.textContent = s.html;
			this.waits++;
			this.post(s, () => this.info(s)).then(() => { this.waits--; this.queueRender(); });
		}
		for (const line of Object.keys(own)) delete own[line];
		for (const s of this.sections) own[s.line] = s.p;
		this.place();
		if (view.scrollTop !== top) view.scrollTop = top;
		if (this.lastText !== this.text || this.waits > 0) return;
		const runs = this.rendered ?? [];
		this.rendered = null;
		for (const run of runs) run();
		sizer.style.minHeight = "";
		sizer.style.minHeight = sizer.offsetHeight - 1 + "px";
	}
	place() {
		let at = this.pusher;
		for (const s of this.sections) {
			if (s.away) { s.el.remove(); continue; }
			if (at.nextElementSibling !== s.el) at.after(s.el);
			at = s.el;
		}
	}
	get busy() { return this.view.offsetParent !== null && (this.rendered !== null || this.parsing); }
}

window.run = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	Platform.isMobileApp = false; Platform.isMobile = false;
	initEmbedInkColumnWidth(() => COLUMN);
	initEmbedInkLineSignature(null);
	initEmbedInkPrintPaper(() => ({ includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 }));
	initEmbedInkPrintCanvas(null);
	let src = Array.from({ length: Math.max(41, o.lines?.length ?? 0) }, (_, l) => o.lines?.[l] ?? (l % 2 ? "" : "Paragraph " + (l / 2 + 1) + " words.")), text = src.join("\\n");
	const pages = new Map(o.blocks.map((b, k) => {
		const page = newBlockPage("n.block" + (k + 1), { width: COLUMN, rowPx: ROW });
		page.blockBox.height = b.rows * ROW;
		return [page.pageId, page];
	}));
	const heights = [...pages.values()].map(p => blockLayout(p.blockBox, COLUMN, ROW, 1).cssHeight);
	const over = l => o.blocks.reduce((h, b, k) => h + (l >= b.line ? heights[k] : 0), 0);
	const lineStart = n => src.slice(0, n).reduce((t, l) => t + l.length + 1, 0);
	const offsets = () => o.blocks.map(b => Math.min(lineStart(b.saved ?? b.line), text.length));
	let late = null, rest = 0;
	let behind = false;
	const ink = (l, k, written) => {
		const y = l * ROW + REST + (written === "after" ? over(l) : 0), pad = 5.5;
		const points = Array.from({ length: 9 }, (_, j) => ({ x: 10 + 36 * j / 8, y, pressure: 0.5, t: j * 9 })), bbox = { x: 10 - pad, y: y - pad, width: 36 + 2 * pad, height: 2 * pad };
		return { id: written + l, tool: "pen", color: shades[k], width: 3, createdAt: 0, points, bbox, lineAnchor: { line: l + 1, top: l * ROW, key: lineKey(src[l]), width: COLUMN, fontPx: FONT, y: bbox.y } };
	};
	let strokes = [], placed = o.open ? [] : o.blocks, told = null, mode = "preview";
	const events = {}, on = (name, run) => void (events[name] ??= []).push(run);
	for (const l of o.after ?? []) strokes.push(ink(l, strokes.length, "after"));
	for (const l of o.before ?? []) strokes.push(ink(l, strokes.length, "before"));
	const attached = (o.attached ?? []).map(l => { const s = { ...ink(l, strokes.length, "before"), id: "attached" + l }; strokes.push(s); return { s, l }; });
	initEmbedInkAttachments(() => attached.map(({ s, l }) => ({ v: 1, id: "g" + l, strokeIds: [s.id], target: targetAt(text, lineStart(l), lineStart(l) + 9, "range"), ref: { x: 0, y: l * ROW }, layout: { width: COLUMN, font: FONT }, probe: { id: s.id, x: s.points[0].x, y: s.points[0].y }, shown: { dx: 0, dy: over(l) } })));
	let all = strokes;
	if (o.open) strokes = all.filter(s => s.id.startsWith("before"));
	initEmbedInkRefresh(() => strokes);
	inlineInk.blockPlaces = () => [];
	const flat = sectionsIn(src);
	const sections = flat.map(s => ({ type: s.type, position: { start: { line: s.lineStart }, end: { line: s.lineEnd } } }));
	const sizes = new Map([...pages].map(([id, p]) => [id, blockPictureFrame(p)]));
	const versions = new Map();
	const files = new Map([...pages.keys()].map(id => [id, id])), gone = new Set();
	let reads = 0;
	let post, view, renderer = null, redraws = 0, middle = 0;
	const preview = {
		get containerEl() { return view.parentElement; },
		get renderer() { return o.bare ? { onRendered: run => renderer.onRendered(run) } : renderer; },
		rerender: full => { redraws++; renderer.rerender(full); if (middle) requestAnimationFrame(() => { view.scrollTop += middle; }); },
	};
	const leaf = { view: { file: { path: NOTE }, previewMode: preview, getMode: () => mode, getViewData: () => (mode === "preview" ? renderer.text : text) } };
	const editor = { view: { file: { path: NOTE }, getMode: () => "source", getViewData: () => (editor.view.file.path === NOTE ? text : "Another note.") } };
	registerPlacedBlockPictures({ registerMarkdownPostProcessor: f => (post = f), store: { latestUnlanded: id => pages.get(id) ?? null }, register: () => {}, registerEvent: () => {},
		blockPlaced: { read: () => (reads++, { places: (o.lowerFirst ? [...placed].reverse() : placed).map(b => ({ pageId: "n.block" + (o.blocks.indexOf(b) + 1), from: (late ?? offsets())[o.blocks.indexOf(b)] })), twice: [], unplaced: [] }), watch: run => { told = run; return () => {}; }, ownPicture: async (_, id) => { if (o.open && o.late) await frames(2); return o.noPicture ? null : files.get(id); } },
		app: { workspace: { on, getLeavesOfType: () => (o.open ? (o.beside ? [leaf, editor] : [leaf]) : []) }, vault: { on, getFileByPath: p => (p && !gone.has(p) ? { path: p } : null), getResourcePath: f => (o.late ? "http://late.test/" + sizes.get(f.path).width + "x" + sizes.get(f.path).height + ".svg?" + (versions.get(f.path) ?? 1) : picture(sizes.get(f.path).width, sizes.get(f.path).height, versions.get(f.path))), cachedRead: async () => text }, metadataCache: { getFileCache: () => ({ sections }), getFirstLinkpathDest: () => null } } });
	const own = {}, para = s => {
		const p = document.createElement(TAGS[s.type] ?? "p"), rows = s.lineEnd - s.lineStart + 1;
		if (s.type !== "thematicBreak") (s.type === "table" ? p.insertRow().insertCell() : p).textContent = src[s.lineStart];
		if (p.tagName === "DIV") p.className = s.type;
		if (rows > 1) p.style.cssText = "margin: 16px 0; height: " + rows * ROW + "px;";
		for (let k = 1; k < rows; k++) own[s.lineStart + k] = { getBoundingClientRect: () => ({ top: p.getBoundingClientRect().top + k * ROW }) };
		return (own[s.lineStart] = p);
	};
	if (o.shape === "embed") {
		const host = document.body.createDiv({ cls: "markdown-preview-view markdown-rendered" });
		view = host.createDiv({ cls: "internal-embed markdown-embed inline-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" }).createDiv({ cls: "markdown-preview-view markdown-rendered" });
		for (const s of flat) view.appendChild(para(s));
	} else if (o.shape === "print") {
		view = document.body.createDiv({ cls: "print" }).createDiv({ cls: "markdown-preview-view markdown-rendered" });
		view.createEl("h1", { text: "Rain" });
		for (const s of flat) (s.type === "thematicBreak" ? view : view.createDiv()).appendChild(para(s));
	} else {
		const pane = document.body.createDiv({ cls: "markdown-reading-view" });
		pane.isShown = () => pane.offsetParent !== null;
		view = pane.createDiv({ cls: "markdown-preview-view markdown-rendered" });
		if (o.open) view.style.cssText = "height: 400px; overflow: auto;";
		const sizer = view.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		sizer.createDiv({ cls: "markdown-preview-pusher" }).style.cssText = "width: 1px; height: 0.1px;";
		if (!o.open) for (const s of flat) sizer.createDiv().appendChild(para(s));
	}
	if (o.shape !== "print") view.style.width = (o.width ?? COLUMN) + "px";
	if (o.pad) view.style.padding = "0 " + o.pad + "px";
	const info = s => ({ text, lineStart: s.lineStart, lineEnd: s.lineEnd });
	const attach = () => {
		if (o.shape !== "reading") attachEmbedInkOnceReady(view, view, NOTE, () => strokes, undefined, false, { section: () => null, cached: () => ({ sections: flat, text }) });
		else for (const s of flat) attachEmbedInkOnceReady(own[s.lineStart].parentElement, view, NOTE, () => strokes, undefined, false, { section: () => info(s), cached: () => null });
	};
	window.posted = null;
	window.seen = [];
	if (o.late && !o.open) (async () => { while (window.seen) { await frame(); const y = inkIn(view, own[0]); if (y !== null) window.seen?.push(y); } })();
	if (o.open) {
		renderer = new Renderer(view, !!o.long, (s, info) => {
			attachEmbedInkOnceReady(s.el, view, NOTE, () => strokes, undefined, false, { section: info, cached: () => null });
			return post(s.el, { sourcePath: NOTE, containerEl: renderer.sizer, getSectionInfo: info });
		}, own);
		renderer.set(text);
		while (renderer.busy) await frame();
	} else if (o.shape !== "print") attach();
	if (o.open) await frame();
	else if (o.shape === "reading") for (const s of flat) await post(own[s.lineStart].parentElement, { sourcePath: NOTE, containerEl: view.firstElementChild, getSectionInfo: () => info(s) });
	else await post(view, { sourcePath: NOTE, containerEl: view, getSectionInfo: () => null });
	window.posted = [...view.querySelectorAll(".handwriting-block-picture")].map(p => p.getBoundingClientRect().height);
	await Promise.all([...view.querySelectorAll("img")].map(i => i.decode().catch(() => {})));
	if (o.shape === "print") attach();
	await frames(4);
	const emit = (name, ...args) => { for (const run of events[name] ?? []) run(...args); };
	const write = ({ at, out, put, lines, after }) => {
		src.splice(at, out, ...put);
		text = src.join("\\n");
		lines?.forEach((l, k) => { o.blocks[k].line = l; });
		if (after) strokes = all = window.cur.strokes = after.map((l, k) => ink(l, k, "after"));
	};
	const inEditor = lines => ({ cm: { state: { doc: EditorText.of([...lines]) } } });
	const typed = () => {
		emit("editor-change", inEditor(["A cell"]), { file: { path: NOTE }, editor: inEditor(src) });
		clearTimeout(rest);
		rest = setTimeout(() => { const was = late; late = null; if (offsets().some((from, k) => from !== was[k])) told?.(NOTE); }, 1000);
	};
	const steps = {
		put: () => { placed = o.blocks; strokes = window.cur.strokes = all; told?.(NOTE); embedInkChanged(NOTE); },
		take: () => { placed = []; told?.(NOTE); },
		grow: async rows => { const page = pages.get("n.block1"); for (const r of [rows - 2, rows - 1, rows]) { page.blockBox.height = r * ROW; sizes.set("n.block1", blockPictureFrame(page)); emit("modify", { path: "Rain.block1.svg" }); await frame(); } },
		first: async () => { o.noPicture = false; const t = performance.now(); emit("create", { path: "Rain.block1.svg" }); while (!view.querySelector(".handwriting-block-picture") && performance.now() - t < 3000) await frame(); window.took = performance.now() - t; },
		edit: () => { mode = "source"; view.parentElement.style.display = "none"; if (behind) typed(); behind = false; emit("layout-change"); },
		read: () => { mode = "preview"; view.parentElement.style.display = ""; renderer.set(text); emit("layout-change"); },
		type: () => { src = ["New words.", "", ...src]; text = src.join("\\n"); for (const b of o.blocks) b.line += 2; told?.(NOTE); },
		change: edit => {
			late ??= offsets();
			write(edit);
			typed();
			if (o.beside) setTimeout(() => { renderer.set(text); embedInkChanged(NOTE); }, 10);
			else embedInkChanged(NOTE);
		},
		burst: async edits => { for (const edit of edits) { await frame(); steps.change(edit); } },
		outside: edit => { late ??= offsets(); write(edit); behind = !o.beside; emit("modify", { path: NOTE }); setTimeout(() => { renderer.set(text); embedInkChanged(NOTE); if (o.beside) typed(); }, 20); },
		other: async ms => { for (const t = performance.now(); performance.now() - t < ms; ) await frame(); editor.view.file = { path: "Other.md" }; emit("editor-change", {}, { file: { path: "Other.md" }, editor: inEditor(["Another note."]) }); emit("layout-change"); },
		move: line => { o.blocks[0].line = line; strokes = all = window.cur.strokes = o.after.map((l, k) => ink(l, k, "after")); told?.(NOTE); embedInkChanged(NOTE); },
		write: version => { versions.set("n.block1", version); emit("modify", { path: "Rain.block1.svg" }); },
		app: () => renderer.rerender(true),
		away: line => { renderer.sections.find(s => s.line === line).away = true; renderer.place(); },
		back: () => { for (const s of renderer.sections) s.away = false; renderer.place(); },
		rename: () => { files.set("n.block1", "m.block1"); sizes.set("m.block1", sizes.get("n.block1")); gone.add("n.block1"); emit("rename", { path: "m.block1" }, "n.block1"); },
		copy: line => { renderer.sections.find(s => s.line === line).el.prepend(view.querySelector(".handwriting-block-picture").cloneNode(true)); },
		layout: () => { emit("layout-change"); },
		anew: line => { const s = renderer.sections.find(s => s.line === line); s.rendered = false; s.el.replaceChildren(); renderer.queueRender(); },
		touch: () => { window.touched = 0; new MutationObserver(all => { for (const m of all) for (const n of [...m.addedNodes, ...m.removedNodes]) if (n.matches?.(".handwriting-block-picture, img")) window.touched++; }).observe(view, { childList: true, subtree: true }); },
		quiet: async () => { for (const t = performance.now(); performance.now() - t < 1100; ) await frame(); },
		scroll: line => { view.scrollTop = own[line].offsetTop; },
		watch: line => { window.tops = []; (async () => { while (window.tops) { await frame(); if (own[line]?.isConnected) window.tops?.push(Math.round(window.topOf(line))); const p = view.querySelector(".handwriting-block-picture"); if (p) window.tall?.push(Math.round(p.getBoundingClientRect().height)); } })(); window.tall = []; },
		frames: line => {
			const s = renderer.sections.find(s => s.line === line), probe = document.body.appendChild(document.createElement("div"));
			probe.style.cssText = "position: fixed; top: 0; height: 1px; width: 1px";
			window.held = [];
			const painted = new ResizeObserver(() => window.held?.push([window.stands().join(), s.p.isConnected ? Math.round(s.p.getBoundingClientRect().top - view.getBoundingClientRect().top) : null]));
			painted.observe(probe);
			(async () => { while (window.held) { await frame(); probe.style.width = probe.style.width === "1px" ? "2px" : "1px"; } painted.disconnect(); })();
		},
		middle: px => { middle = px; },
		shows: async version => { for (let i = 0; i < 300 && versionsShown()[0] !== version; i++) await frame(); },
		redrawn: async times => { for (let i = 0; i < 300 && redraws < times; i++) await frame(); },
	};
	const step = async (name, arg) => {
		await steps[name](arg);
		await frames(4);
		while (renderer.busy) await frame();
		await frames(4);
		return redraws;
	};
	const versionsShown = () => renderer.sections.flatMap(s => [...s.el.querySelectorAll("img")]).map(i => Number(/(?:data-version%3D'|[.]svg[?])(\\d+)/.exec(i.src)[1]));
	window.cur = { o, view, own, strokes, heights, step, versionsShown, sections: () => renderer.sections, asked: () => renderer.asked, reads: () => reads };
};
window.versions = () => window.cur.versionsShown();
window.stands = () => window.cur.sections().flatMap(s => [...s.el.querySelectorAll(".handwriting-block-picture")].map(p => p.getAttribute("data-handwriting-block").slice(7) + (p.compareDocumentPosition(s.p) & 4 ? " over " : " under ") + s.line));
window.asked = () => window.cur.asked();
window.reads = () => window.cur.reads();
window.step = ([name, arg]) => window.cur.step(name, arg);
window.topOf = line => window.cur.own[line].getBoundingClientRect().top - window.cur.view.getBoundingClientRect().top;
window.beforePrint = async () => { window.dispatchEvent(new Event("beforeprint")); await frames(2); };
window.settle = (n = 2) => frames(n);
window.watched = () => ({ seen: window.seen, posted: window.posted });
window.read = () => {
	const { o, view, own, strokes, heights } = window.cur;
	const pics = [...view.querySelectorAll(".handwriting-block-picture")].map(p => p.getBoundingClientRect());
	const at = new Map();
	if (o.shape === "print") for (const s of strokes) {
		const tops = [];
		for (const svg of view.querySelectorAll("svg")) {
			if (svg.getClientRects().length === 0 || getComputedStyle(svg).visibility === "hidden") continue;
			const b = svg.getBoundingClientRect();
			for (const n of svg.querySelectorAll("*")) {
				if (![n.getAttribute("fill"), n.getAttribute("stroke")].some(c => c?.toLowerCase() === s.color)) continue;
				const r = n.getBoundingClientRect();
				if (Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 0.2) tops.push((r.top + r.bottom) / 2);
			}
		}
		at.set(s.id, tops);
	} else {
		const root = embedInkResolveRoot(o.shape === "embed" ? view : own[0].parentElement, view).root;
		const top = root.getBoundingClientRect().top - root.scrollTop + (embedInkAnchor(root)?.top ?? 0);
		placeStrokes(root, strokes, undefined, 1, NOTE).strokes.forEach((s, k) => at.set(strokes[k].id, [top + s.points[0].y]));
	}
	const out = { pictures: pics.length, tall: pics.map(p => p.height), picture: pics[0]?.height ?? 0, heights, words: {}, block: {} };
	const start = pics[0]?.top ?? own[o.blocks[0]?.line ?? 0].getBoundingClientRect().top;
	for (const [id, ys] of at) {
		const words = own[Number(id.replace(/\\D/g, ""))];
		if (words) out.words[id] = ys.map(y => y - words.getBoundingClientRect().top);
		out.block[id] = ys.map(y => y - start);
	}
	return out;
};
window.end = async () => { window.seen = window.tops = window.tall = window.held = null; window.dispatchEvent(new Event("afterprint")); await frame(); teardownEmbedInk(); document.body.replaceChildren(); };
`;

interface Case {
	shape: "reading" | "embed" | "print";
	blocks: { line: number; rows: number; saved?: number }[];
	lines?: readonly string[];
	after?: number[];
	before?: number[];
	attached?: number[];
	noPicture?: boolean;
	width?: number;
	pad?: number;
	open?: boolean;
	late?: boolean;
	lowerFirst?: boolean;
	long?: boolean;
	bare?: boolean;
	beside?: boolean;
}
interface Change {
	at: number;
	out: number;
	put: string[];
	lines?: number[];
	after?: number[];
}
interface Read {
	pictures: number;
	tall: number[];
	picture: number;
	heights: number[];
	words: Record<string, number[]>;
	block: Record<string, number[]>;
}
interface PageWindow {
	run(c: Case): Promise<void>;
	beforePrint(): Promise<void>;
	settle(frames?: number): Promise<void>;
	watched(): { seen: number[]; posted: number[] | null };
	read(): Read;
	step(step: [string, number | Change | Change[]]): Promise<number>;
	topOf(line: number): number;
	versions(): number[];
	stands(): string[];
	made: number;
	looks: number;
	asked(): number;
	reads(): number;
	touched: number;
	held: [string, number | null][] | null;
	tops: number[] | null;
	tall: number[] | null;
	took: number;
	end(): Promise<void>;
}

const ROW = 24, REST = 12;
let browser: Browser;
let page: Page;
const errors: string[] = [];
beforeAll(async () => {
	const bundle = await build({
		stdin: { contents: PAGE, resolveDir: here("."), loader: "js", sourcefile: "blockInkInViewsPage.js" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent",
		alias: { obsidian: here("../obsidian-stub.ts") },
	});
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 785, height: 1025 } });
	page.on("pageerror", (e) => errors.push(e.message));
	await page.setContent("<!doctype html><html><head></head><body></body></html>");
	await page.addStyleTag({ content: readFileSync(here("../../styles.css"), "utf8") });
	await page.addStyleTag({ content: "body{margin:0;background:white}.markdown-preview-view{font:16px/24px sans-serif;position:relative}.markdown-preview-view p{margin:16px 0}.markdown-preview-view h1{font:24px/32px sans-serif;margin:16px 0}.markdown-preview-view h2{font:16px/24px sans-serif;margin:16px 0}.markdown-preview-view hr{border:0;border-top:2px solid #999;margin:32px 0}" });
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
});
afterAll(async () => {
	await browser?.close();
});

async function read(c: Case): Promise<Read> {
	await page.evaluate((o) => (window as unknown as PageWindow).run(o), c);
	if (c.shape === "print") {
		await page.evaluate(() => (window as unknown as PageWindow).beforePrint());
		await page.emulateMedia({ media: "print" });
		await page.evaluate(() => (window as unknown as PageWindow).settle());
	}
	const got = await page.evaluate(() => (window as unknown as PageWindow).read());
	if (c.shape === "print") await page.emulateMedia({ media: "screen" });
	await page.evaluate(() => (window as unknown as PageWindow).end());
	expect(errors).toEqual([]);
	return got;
}

function near(got: Record<string, number[]>, want: Record<string, number>): void {
	const off = Object.entries(want).flatMap(([id, y]) => {
		const ys = got[id] ?? [];
		return ys.length === 1 && Math.abs(ys[0]! - y) <= 0.5 ? [] : [`${id}: ${ys.map((v) => v.toFixed(2)).join(", ")}, not ${y}`];
	});
	expect(off).toEqual([]);
}

const SHAPES = ["reading", "embed", "print"] as const;
const LINE = 4;

describe.each(SHAPES)("%s: note ink beside a placed handwriting block", (shape) => {
	it("control: a note with no block, the ink on its words", async () => {
		near((await read({ shape, blocks: [], after: [0, 4, 12], attached: [6] })).words, { after0: REST, after4: REST, after12: REST, attached6: REST });
	});

	it.each([[3, false], [10, false], [30, false], [10, true]])("a block of %i rows (no picture drawn: %s): ink written after it, and ink attached to a word, on the words", async (rows, noPicture) => {
		const got = await read({ shape, blocks: [{ line: LINE, rows }], after: [0, 4, 6, 40], attached: [4, 12], noPicture });
		expect([got.heights, got.pictures], "premise").toEqual([[rows * ROW], noPicture ? 0 : 1]);
		if (!noPicture && shape === "reading") expect(got.picture % ROW, "whole rows").toBeCloseTo(0, 1);
		if (!noPicture && shape !== "reading") expect(got.picture, "premise: the picture is not the block's height").toBeLessThan(rows * ROW - 3);
		near(got.words, { after0: REST, after4: REST, after6: REST, after40: REST, attached4: REST, attached12: REST });
	});

	it.each([[3, false], [10, false], [30, false], [10, true]])("a block of %i rows (no picture drawn: %s): ink written before it, as far from its words as in the editor, and from the block it lies over", async (rows, noPicture) => {
		const got = await read({ shape, blocks: [{ line: LINE, rows }], before: [0, 2, 4, 40], noPicture });
		near(got.words, { before0: REST, before2: REST, before40: REST - rows * ROW });
		near(got.block, { before4: REST });
	});

	it("two blocks: the ink over, between and under them on its words", async () => {
		const got = await read({ shape, blocks: [{ line: 4, rows: 3 }, { line: 8, rows: 10 }], after: [2, 4, 6, 8, 12], attached: [10] });
		expect(got.pictures).toBe(2);
		near(got.words, { after2: REST, after4: REST, after6: REST, after8: REST, after12: REST, attached10: REST });
	});
});

const INSIDE: [string, string[]][] = [
	["a table", ["| a | b |", "| - | - |", "| 1 | 2 |", "| 3 | 4 |", "| 5 | 6 |"]],
	["a callout", ["> [!note] Title", "> one", "> two", "> three", "> four"]],
	["a math block", ["$$", "a", "b", "c", "$$"]],
];
const under = (lines: readonly string[]): string[] => ["Paragraph 1 words.", "", ...lines, ""];
const RULE = ["---", "", "## Heading"];
const places = (got: Read, ...ids: string[]): Record<string, number[]> => ({ ...got.words, ...Object.fromEntries(ids.map((id) => [id, got.block[id] ?? []])) });

describe.each(SHAPES)("%s: a block beside something else than a paragraph", (shape) => {
	it.each(INSIDE)("its place is inside %s: it stands after it, as in the editor, and the ink on every line of it and under it is right", async (_name, lines) => {
		const got = await read({ shape, lines: under(lines), blocks: [{ line: 7, rows: 10, saved: 4 }], after: [0, 2, 4, 5, 6, 8, 40], before: [4, 5, 6, 8, 40] });
		expect(got.pictures).toBe(1);
		near(places(got, "before8"), {
			after0: REST, after2: REST, after4: REST, after5: REST, after6: REST, after8: REST, after40: REST,
			before4: REST, before5: REST, before6: REST, before8: ROW + REST, before40: REST - 10 * ROW,
		});
	});

	it("it stands over a rule: ink written before it on the heading, the blank line and the text under the rule is as far under its top as in the editor", async () => {
		const got = await read({ shape, lines: under(RULE), blocks: [{ line: 2, rows: 10 }], after: [0, 4, 6, 40], before: [2, 4, 5, 6, 40] });
		expect(got.pictures).toBe(1);
		near(places(got, "before2", "before4", "before5", "before6"), {
			after0: REST, after4: REST, after6: REST, after40: REST,
			before2: REST, before4: 2 * ROW + REST, before5: 3 * ROW + REST, before6: 4 * ROW + REST, before40: REST - 10 * ROW,
		});
	});

	it.each([...INSIDE, ["a rule and a heading", RULE] as [string, string[]]])("control: a note with %s and no block, the ink on its words", async (_name, lines) => {
		near((await read({ shape, lines: under(lines), blocks: [], after: [0, 4, 6, 8, 40] })).words, { after0: REST, after4: REST, after6: REST, after8: REST, after40: REST });
	});
});

describe.each(["reading", "embed"] as const)("%s narrower than the editor", (shape) => {
	it.each([3, 10, 30])("a block of %i rows: its picture is far shorter here, and the ink is on its words", async (rows) => {
		const got = await read({ shape, width: 400, blocks: [{ line: LINE, rows }], after: [4, 6, 40], attached: [12] });
		expect(got.picture, "premise").toBeLessThan(shape === "reading" ? Math.max(rows * ROW * 0.65, 3 * ROW + 1) : rows * ROW * 0.6);
		near(got.words, { after4: REST, after6: REST, after40: REST, attached12: REST });
	});
});

describe("a picture that loads late", () => {
	async function drawnLate(c: Omit<Case, "late">, fails: boolean): Promise<{ held: { seen: number[]; posted: number[] | null }; done: { seen: number[]; posted: number[] | null } }> {
		let asked!: () => void, go!: () => void;
		const wanted = new Promise<void>((r) => (asked = r)), allowed = new Promise<void>((r) => (go = r));
		await page.route("http://late.test/**", async (route) => {
			asked();
			await allowed;
			const [, w, h] = /([\d.]+)x([\d.]+)\.svg/.exec(route.request().url())!;
			if (fails) await route.abort();
			else await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#cde"/></svg>` });
		});
		const watched = () => page.evaluate(() => (window as unknown as PageWindow).watched());
		const settle = (n: number) => page.evaluate((k) => (window as unknown as PageWindow).settle(k), n);
		const late: Case = { ...c, late: true }, running = page.evaluate((o) => (window as unknown as PageWindow).run(o), late);
		await wanted;
		await settle(12);
		const held = await watched();
		go();
		await running;
		await settle(12);
		const done = await watched();
		await page.unroute("http://late.test/**");
		return { held, done };
	}
	const end = () => page.evaluate(() => (window as unknown as PageWindow).end());

	it.each([[0, LINE, "right over a paragraph"], [60, LINE, "right over a paragraph"], [60, LINE + 1, "over the one blank line between two"]])("Reading view, a margin of %i beside the text, the block on line %i, %s: ink written under it stands within 3 px on the screen from its first paint to its last", async (pad, line) => {
		const { held, done } = await drawnLate({ shape: "reading", pad, blocks: [{ line, rows: 10 }], after: [6] }, false);
		const got = await page.evaluate(() => (window as unknown as PageWindow).read());
		await end();
		expect(got.pictures).toBe(1);
		near(got.words, { after6: REST });
		expect(held.seen.length, "premise: the ink is painted while the picture is held back").toBeGreaterThan(5);
		const last = done.seen[done.seen.length - 1]!;
		expect(done.seen.filter((y) => Math.abs(y - last) > 3).map((y) => Math.round(y - last)), "px off its last place, frame by frame").toEqual([]);
	});

	it.each(["print", "embed"] as const)("%s: what the post-processor returns waits for the picture and its height", async (shape) => {
		const { held, done } = await drawnLate({ shape, blocks: [{ line: LINE, rows: 10 }], after: [6] }, false);
		await end();
		expect(held.posted, "while the picture is held back").toBeNull();
		expect(done.posted, "one picture").toHaveLength(1);
		expect(done.posted![0], "as high as it is drawn").toBeGreaterThan(200);
	});

	it("a picture that fails to load goes in all the same, and the ink is on its words", async () => {
		const { done } = await drawnLate({ shape: "reading", blocks: [{ line: LINE, rows: 10 }], after: [0, 6] }, true);
		const got = await page.evaluate(() => (window as unknown as PageWindow).read());
		await end();
		expect([got.pictures, done.posted?.length]).toEqual([1, 1]);
		near(got.words, { after0: REST, after6: REST });
	});
});

describe("a Reading view of the note that is open when a block changes", () => {
	const step = (name: string, arg: number | Change | Change[] = 0): Promise<number> => page.evaluate(([n, a]) => (window as unknown as PageWindow).step([n, a]), [name, arg] as const);
	const now = (): Promise<Read> => page.evaluate(() => (window as unknown as PageWindow).read());
	const topOf = (line: number): Promise<number> => page.evaluate((l) => (window as unknown as PageWindow).topOf(l), line);
	const versions = (): Promise<number[]> => page.evaluate(() => (window as unknown as PageWindow).versions());
	async function opened(c: Omit<Case, "shape" | "open">, then: () => Promise<void>): Promise<void> {
		const open: Case = { ...c, shape: "reading", open: true };
		await page.evaluate((o) => (window as unknown as PageWindow).run(o), open);
		await then();
		await page.evaluate(() => (window as unknown as PageWindow).end());
		expect(errors).toEqual([]);
	}
	const blocks = [{ line: LINE, rows: 10 }];

	it.each<[string, Pick<Case, "long" | "bare">]>([["a short note", {}], ["a long note", { long: true }], ["a renderer that does not show its text", { bare: true }]])("%s, it shows: a block goes in, its picture is drawn, and ink over and under it is on its words", async (_name, how) => {
		await opened({ ...how, blocks, after: [0, 4, 6, 40], before: [2] }, async () => {
			await step("put");
			await step("redrawn", 1);
			const got = await now();
			expect(got.pictures).toBe(1);
			near(got.words, { after0: REST, after4: REST, after6: REST, after40: REST, before2: REST });
		});
	});

	it("the tab was turned to editing: nothing is drawn while it is, and the picture and the ink are right when it is turned back", async () => {
		await opened({ blocks, after: [0, 4, 6, 40] }, async () => {
			await step("edit");
			expect(await step("put"), "drawn again while editing").toBe(0);
			await step("read");
			expect(await step("redrawn", 1), "drawn again when it shows").toBe(1);
			const got = await now();
			expect(got.pictures).toBe(1);
			near(got.words, { after0: REST, after4: REST, after6: REST, after40: REST });
			await step("edit");
			expect(await step("read"), "with no change since, left alone").toBe(1);
		});
	});

	it("the block grows: the view stands still, then its picture and the ink under it follow, once", async () => {
		await opened({ blocks: [{ line: LINE, rows: 3 }], after: [40] }, async () => {
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			const before = (await now()).picture;
			expect(await step("grow", 10), "three saves, one after the other").toBe(1);
			expect(await step("redrawn", 2), "after them").toBe(2);
			const got = await now();
			expect(got.picture).toBeGreaterThan(before * 3);
			near(got.words, { after40: REST - 7 * ROW });
		});
	});

	it("a block with no picture yet gets its first: it is in without the second's rest, the lines in view under it stand still in every frame, and the next one rests", async () => {
		await opened({ blocks: [{ line: LINE, rows: 3 }], after: [40], noPicture: true }, async () => {
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			expect((await now()).pictures, "premise").toBe(0);
			await step("scroll", 20);
			await step("watch", 20);
			expect(await step("first")).toBe(2);
			const got = await now(), { took, tops } = await page.evaluate(() => ({ took: (window as unknown as PageWindow).took, tops: (window as unknown as PageWindow).tops! }));
			expect(got.pictures).toBe(1);
			expect(took, "ms until it is in").toBeLessThan(700);
			near(got.words, { after40: REST });
			expect(tops.length, "premise: it is watched").toBeGreaterThan(5);
			expect(tops.filter((y) => Math.abs(y - tops[0]!) > 3).map((y) => y - tops[0]!), "px off, frame by frame").toEqual([]);
			expect(await step("grow", 10), "right after the next ones").toBe(2);
			expect(await step("redrawn", 3), "after their rest").toBe(3);
		});
	});

	it("with a margin beside the text the block is as tall as in the editor, as it goes in and as it grows, and the ink over, on and under it is right", async () => {
		await opened({ pad: 60, blocks: [{ line: LINE, rows: 3 }], after: [0, 4, 6], attached: [12] }, async () => {
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			const got = await now();
			expect(got.picture, "the block's height").toBeCloseTo(3 * ROW, 1);
			near(got.words, { after0: REST, after4: REST, after6: REST, attached12: REST });
			await step("grow", 10);
			expect(await step("redrawn", 2)).toBe(2);
			expect((await now()).picture, "the block's height, grown").toBeCloseTo(10 * ROW, 1);
		});
		const got = await read({ shape: "reading", pad: 60, blocks: [{ line: LINE, rows: 10 }], after: [0, 4, 6, 40], before: [2, 4], attached: [12] });
		expect(got.picture).toBeCloseTo(10 * ROW, 1);
		near({ ...got.words, before4: got.block.before4! }, { after0: REST, after4: REST, after6: REST, after40: REST, before2: REST, before4: REST, attached12: REST });
	});

	it("over the one blank line between two texts, drawn while the texts over it are scrolled out of the page: the gap is under the block when they are back", async () => {
		await opened({ pad: 60, blocks: [{ line: LINE + 1, rows: 3 }], after: [6] }, async () => {
			for (const line of [0, 2, 4]) await step("away", line);
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			await step("back");
			const got = await now();
			near(got.words, { after6: REST });
			near(got.block, { after6: 3 * ROW + 16 + REST });
		});
	});

	it("the block goes out: its picture goes, and the ink written before it is on its words again", async () => {
		await opened({ blocks, before: [0, 4, 6, 40] }, async () => {
			await step("put");
			await step("redrawn", 1);
			expect((await now()).pictures).toBe(1);
			await step("take");
			await step("redrawn", 2);
			const got = await now();
			expect(got.pictures).toBe(0);
			near(got.words, { before0: REST, before4: REST, before6: REST, before40: REST });
		});
	});

	it("a block over the lines in view grows, its new picture is slow to read and to load: the lines stand still in every frame", async () => {
		let asked = 0;
		await page.route("http://late.test/**", async (route) => {
			const [, w, h] = /([\d.]+)x([\d.]+)\.svg/.exec(route.request().url())!;
			asked++;
			await page.evaluate(() => (window as unknown as PageWindow).settle(4));
			await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#cde"/></svg>` });
		});
		await opened({ blocks: [{ line: LINE, rows: 3 }], after: [40], late: true }, async () => {
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			const before = (await now()).picture;
			await step("scroll", 20);
			await step("watch", 20);
			await step("grow", 10);
			expect(await step("redrawn", 2)).toBe(2);
			const got = await now(), tops = await page.evaluate(() => (window as unknown as PageWindow).tops!);
			expect([got.pictures, asked], "premise: a picture for each size").toEqual([1, 2]);
			expect(got.picture).toBeGreaterThan(before * 3);
			expect(tops.length, "premise: it is watched").toBeGreaterThan(20);
			expect(tops.filter((y) => Math.abs(y - tops[0]!) > 3).map((y) => y - tops[0]!), "px off, frame by frame").toEqual([]);
		});
		await page.unroute("http://late.test/**");
	});

	it("the user scrolls in the middle of a redraw: the scroll stays", async () => {
		await opened({ blocks, after: [40] }, async () => {
			await step("scroll", 8);
			const was = await topOf(8);
			await step("middle", 200);
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			expect((await now()).pictures).toBe(1);
			expect(Math.abs((await topOf(8)) - (was - 200))).toBeLessThanOrEqual(1);
		});
	});

	it("written in at its size, the new picture is slow to load, and then one that fails to: the old one stands meanwhile, and stays", async () => {
		await page.route("http://late.test/**", async (route) => {
			const [, w, h, version] = /([\d.]+)x([\d.]+)\.svg\?(\d+)/.exec(route.request().url())!;
			await page.evaluate(() => (window as unknown as PageWindow).settle(4));
			if (version === "3") await route.abort();
			else await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#cde"/></svg>` });
		});
		await opened({ blocks, after: [6], late: true }, async () => {
			await step("put");
			await step("redrawn", 1);
			const { picture } = await now();
			await step("watch", 6);
			await step("write", 2);
			await step("shows", 2);
			expect(await versions()).toEqual([2]);
			await step("write", 3);
			await step("quiet");
			expect(await versions(), "one that fails to load").toEqual([2]);
			const { tops, tall } = await page.evaluate(() => ({ tops: (window as unknown as PageWindow).tops!, tall: (window as unknown as PageWindow).tall! }));
			expect(tall.length, "premise: it is watched").toBeGreaterThan(20);
			expect(tall.filter((h) => Math.abs(h - picture) > 1), "the picture's height, frame by frame").toEqual([]);
			expect(tops.filter((y) => Math.abs(y - tops[0]!) > 1), "the line under it, frame by frame").toEqual([]);
		});
		await page.unroute("http://late.test/**");
	});

	it.each([[false, 3, 10], [false, 10, 3], [true, 3, 10], [true, 10, 3]])("two blocks between the same two paragraphs (the lower one put in first: %s), of %i and %i rows, the taller one's picture slow to load: in their order when drawn, and when drawn again", async (lowerFirst, upper, lower) => {
		await page.route("http://late.test/**", async (route) => {
			const [, w, h] = /([\d.]+)x([\d.]+)\.svg/.exec(route.request().url())!;
			await page.evaluate((n) => (window as unknown as PageWindow).settle(n), Number(h) > 5 * ROW ? 12 : 1);
			await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#cde"/></svg>` });
		});
		await opened({ blocks: [{ line: 3, rows: upper }, { line: 4, rows: lower }], after: [0, 4, 6, 40], late: true, lowerFirst }, async () => {
			const order = async (when: string): Promise<void> => {
				const got = await now();
				expect(got.tall.map((h) => (h > 5 * ROW ? 10 : 3)), when).toEqual([upper, lower]);
				near(got.words, { after0: REST, after4: REST, after6: REST, after40: REST });
			};
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			await order("drawn as they went in");
			await step("app");
			await order("drawn again by Obsidian");
		});
		await page.unroute("http://late.test/**");
	});

	it("a block that goes in over the lines in view does not move them", async () => {
		await opened({ blocks, after: [40] }, async () => {
			await step("scroll", 20);
			const was = await topOf(20);
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			expect((await now()).pictures).toBe(1);
			expect(Math.abs((await topOf(20)) - was)).toBeLessThanOrEqual(1);
		});
	});

	it.each([["a short note", false], ["a long note", true]])("%s: text typed and the block moved while editing, then the tab is turned back", async (_name, long) => {
		await opened({ long, blocks: [{ line: LINE, rows: 10 }], after: [0, 4, 8, 12, 40] }, async () => {
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			await step("edit");
			await step("type");
			await step("move", 10);
			await step("quiet");
			await step("read");
			expect(await step("redrawn", 2)).toBe(2);
			const got = await now();
			expect(got.pictures).toBe(1);
			near(got.words, { after0: REST, after4: REST, after8: REST, after12: REST, after40: REST });
		});
	});

	it.each([["a short note", false], ["a long note", true]])("%s: Obsidian draws every section again by itself, and the block has one picture, at its place", async (_name, long) => {
		await opened({ long, blocks, after: [0, 4, 6, 40] }, async () => {
			await step("put");
			expect(await step("redrawn", 1)).toBe(1);
			expect(await step("app"), "not by the plugin").toBe(1);
			const got = await now();
			expect(got.pictures).toBe(1);
			near(got.words, { after0: REST, after4: REST, after6: REST, after40: REST });
			near(got.block, { after4: got.picture + REST });
		});
	});

	it.each<[string, [string, number][], [string, number][]]>([
		["it shows", [], []],
		["the block's section is scrolled out of the page", [["away", LINE]], [["back", 0]]],
		["the tab was turned to editing", [["edit", 0]], [["read", 0]]],
	])("%s: the block is written in at its size, and its picture is the new one, with nothing drawn again", async (_name, before, after) => {
		await opened({ blocks, after: [6] }, async () => {
			await step("put");
			await step("redrawn", 1);
			expect(await versions(), "premise").toEqual([1]);
			for (const [name, arg] of before) await step(name, arg);
			await step("write", 2);
			for (const [name, arg] of after) await step(name, arg);
			expect(await versions()).toEqual([2]);
			expect(await step("quiet")).toBe(1);
			const got = await now();
			expect(got.pictures).toBe(1);
			near(got.words, { after6: REST });
		});
	});

	describe("the text beside a block is edited", () => {
		const stands = (): Promise<string[]> => page.evaluate(() => (window as unknown as PageWindow).stands());
		const held = (): Promise<[string, number | null][]> => page.evaluate(() => (window as unknown as PageWindow).held!);
		const made = (): Promise<number> => page.evaluate(() => (window as unknown as PageWindow).made);
		const words = (n: number): string => `Paragraph ${n} words.`;
		const onWords = (got: Read, lines: readonly number[]): void => near(got.words, Object.fromEntries(lines.map((l) => [`after${l}`, REST])));
		const openEnd = Array.from({ length: 41 }, (_, l) => (l % 2 || l === 40 ? "" : words(l / 2 + 1)));
		const EDITS: [string, Pick<Case, "blocks" | "lines">, Change, string[], number][] = [
			["a paragraph typed under it", { blocks }, { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] }, ["1 over 4"], 0],
			["a paragraph typed under it at the note's end", { blocks: [{ line: 40, rows: 10 }], lines: openEnd }, { at: 40, out: 1, put: ["New words."], after: [0, 38, 40] }, ["1 over 40"], 0],
			["a paragraph typed over it, where it stands right under the note's last text", { blocks: [{ line: 41, rows: 10 }] }, { at: 41, out: 0, put: ["", "New words."], lines: [43], after: [0, 40, 42] }, ["1 under 42"], 0],
			["the paragraph under it deleted", { blocks }, { at: 4, out: 2, put: [], after: [0, 4, 6, 38] }, ["1 over 4"], 1],
			["the paragraph under it cut and pasted further down", { blocks }, { at: 4, out: 6, put: [words(4), "", words(5), "", words(3), ""], after: [0, 4, 6, 8, 40] }, ["1 over 4"], 0],
			["two blank lines typed under it", { blocks }, { at: 4, out: 0, put: ["", ""], after: [0, 6, 8, 40] }, ["1 over 6"], 0],
			["two blocks at one place, a paragraph typed under them", { blocks: [{ line: 4, rows: 3 }, { line: 4, rows: 10 }] }, { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] }, ["1 over 4", "2 over 4"], 0],
			["two blocks, a paragraph typed under the upper one", { blocks: [{ line: 4, rows: 3 }, { line: 8, rows: 10 }] }, { at: 4, out: 0, put: ["New words.", ""], lines: [4, 10], after: [0, 4, 6, 10, 40] }, ["1 over 4", "2 over 10"], 0],
			["two blocks, the paragraph between them deleted", { blocks: [{ line: 4, rows: 3 }, { line: 6, rows: 10 }] }, { at: 4, out: 2, put: [], lines: [4, 4], after: [0, 4, 6, 38] }, ["1 over 4", "2 over 4"], 1],
			["two blocks, the paragraph between them cut and pasted further down", { blocks: [{ line: 4, rows: 3 }, { line: 6, rows: 10 }] }, { at: 4, out: 6, put: [words(4), "", words(5), "", words(3), ""], lines: [4, 4], after: [0, 4, 6, 8, 40] }, ["1 over 4", "2 over 4"], 0],
			["the note's last paragraph, over the block, cut and pasted under it", { blocks: [{ line: 41, rows: 10 }] }, { at: 40, out: 1, put: ["", words(21)], lines: [40], after: [0, 38, 41] }, ["1 over 41"], 0],
			["the same with two blocks at one place", { blocks: [{ line: 41, rows: 3 }, { line: 41, rows: 10 }] }, { at: 40, out: 1, put: ["", words(21)], lines: [40, 40], after: [0, 38, 41] }, ["1 over 41", "2 over 41"], 0],
			["the note's last paragraph, under the block, cut and pasted over it", { blocks: [{ line: 40, rows: 10 }] }, { at: 40, out: 1, put: [words(21), ""], lines: [41], after: [0, 38, 40] }, ["1 under 40"], 0],
			["two blocks, the paragraphs under both deleted", { blocks: [{ line: 4, rows: 3 }, { line: 8, rows: 10 }] }, { at: 4, out: 6, put: [], lines: [4, 4], after: [0, 4, 6, 34] }, ["1 over 4", "2 over 4"], 2],
		];
		const seen = async (c: Omit<Case, "shape" | "open" | "after">, then: () => Promise<void>): Promise<void> =>
			opened({ ...c, blocks: c.blocks.map((b) => ({ ...b })), after: [0] }, async () => {
				await step("put");
				expect(await step("redrawn", 1), "premise: drawn as it went in").toBe(1);
				expect((await stands()).length, "premise").toBe(c.blocks.length);
				await then();
			});

		it.each(EDITS.flatMap(([name, ...rest]) => [false, true].map((long) => [name, long, ...rest] as const)))("%s in the editor (a long note: %s), then Reading view again", async (_name, long, c, edit, want, drawn) => {
			await seen({ ...c, long }, async () => {
				const before = await made();
				await step("edit");
				await step("change", edit);
				await step("quiet");
				expect(await step("read"), "the view is not drawn again whole").toBe(1);
				expect(await stands(), "at once: the text has rested").toEqual(want);
				onWords(await now(), edit.after!);
				expect(await step("quiet"), "nor later").toBe(1);
				expect(await stands(), "and a second later").toEqual(want);
				expect((await made()) - before, "pictures made").toBe(drawn);
			});
		});

		it.each(EDITS)("%s, the editor beside the view: no frame has a block twice, and it stands right once the text has rested", async (_name, c, edit, want, drawn) => {
			await seen({ ...c, beside: true }, async () => {
				const before = await made();
				await step("frames", 0);
				await step("change", edit);
				expect(await step("quiet"), "the view is not drawn again whole").toBe(1);
				expect(await stands()).toEqual(want);
				onWords(await now(), edit.after!);
				expect((await made()) - before, "pictures made").toBe(drawn);
				const counts = (await held()).map(([s]) => s.split(",").filter(Boolean).length);
				expect(counts.length, "premise: it is watched").toBeGreaterThan(20);
				expect(counts.filter((n) => n > c.blocks.length), "pictures, frame by frame").toEqual([]);
			});
		});

		it("two letters typed in the paragraph over the block and Reading view within the second: the block stands right in every frame, and once its place is saved", async () => {
			await seen({ blocks }, async () => {
				await step("edit");
				await step("change", { at: 2, out: 1, put: [`${words(2)}xx`], after: [0, 2, 4, 40] });
				await step("frames", 0);
				await step("read");
				expect(await stands(), "its place is not saved yet").toEqual(["1 over 4"]);
				onWords(await now(), [0, 2, 4, 40]);
				await step("quiet");
				expect(await stands(), "its place is saved").toEqual(["1 over 4"]);
				onWords(await now(), [0, 2, 4, 40]);
				expect((await held()).map(([s]) => s).filter((s) => s !== "1 over 4"), "frame by frame").toEqual([]);
			});
		});

		it("a paragraph typed under the block and Reading view within the second: no frame has it twice, and it stands right once the text has rested", async () => {
			await seen({ blocks }, async () => {
				await step("edit");
				await step("change", { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] });
				await step("frames", 0);
				await step("read");
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), [0, 4, 6, 40]);
				expect((await held()).map(([s]) => s).filter((s) => !/^1 over \d+$/.test(s)), "frame by frame").toEqual([]);
			});
		});

		it("letters typed over the block, one after the other, the editor beside the view: the block does not move once, nor the paragraph under it", async () => {
			await seen({ blocks, beside: true }, async () => {
				await step("frames", 4);
				for (const typed of ["x", "xy", "xyz", "xyz w"]) await step("change", { at: 2, out: 1, put: [`${words(2)}${typed}`], after: [0, 2, 4, 40] });
				await step("quiet");
				onWords(await now(), [0, 2, 4, 40]);
				const frames = await held();
				expect(frames.length, "premise: it is watched").toBeGreaterThan(20);
				expect(frames.filter(([s, top]) => s !== "1 over 4" || Math.abs(top! - frames[0]![1]!) > 3), "frame by frame").toEqual([]);
			});
		});

		it("letters typed in the paragraph under the block, the editor beside the view: its section is drawn anew, and the block is over it again at once", async () => {
			await seen({ blocks, beside: true }, async () => {
				for (const typed of ["x", "xy"]) {
					await step("change", { at: 4, out: 1, put: [`${words(3)}${typed}`], after: [0, 2, 4, 40] });
					expect(await stands(), "not only after the rest").toEqual(["1 over 4"]);
					onWords(await now(), [0, 2, 4, 40]);
				}
			});
		});

		it.each<[string, Change]>([
			["a paragraph typed under the block", { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] }],
			["the paragraph under the block deleted", { at: 4, out: 2, put: [], after: [0, 4, 6, 38] }],
		])("%s while the sections there are scrolled out of the page: right when they are back", async (_name, edit) => {
			await seen({ blocks, beside: true }, async () => {
				for (const line of [2, 4, 6]) await step("away", line);
				await step("change", edit);
				await step("quiet");
				expect(await stands(), "out of the page").toEqual(["1 over 4"]);
				await step("back");
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), edit.after!);
			});
		});

		it.each<[string, Change, number, number]>([
			["a paragraph typed under the block, over the lines in view", { at: 4, out: 0, put: ["New words.", ""] }, 20, 40],
			["the paragraph under the block deleted, over the lines in view", { at: 4, out: 2, put: [] }, 20, -40],
			["a paragraph typed under the block, the one it stood over first in view", { at: 4, out: 0, put: ["New words.", ""] }, 4, 40],
		])("%s: they do not move by the block", async (_name, edit, line, own) => {
			await seen({ blocks, beside: true }, async () => {
				await step("scroll", line);
				await step("frames", line);
				await step("change", edit);
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4"]);
				const tops = (await held()).map(([, top]) => top!);
				expect(tops.length, "premise: it is watched").toBeGreaterThan(20);
				expect(tops.map((y) => y - tops[0]!).filter((y) => y < Math.min(own, 0) - 3 || y > Math.max(own, 0) + 3), "px off, frame by frame").toEqual([]);
			});
		});

		const OUTSIDE: [string, Change, string[]][] = [
			["letters put into the paragraph over the block", { at: 2, out: 1, put: [`${words(2)} And some more words.`], after: [0, 2, 4, 40] }, ["1 over 4"]],
			["a paragraph put in at the note's start", { at: 0, out: 0, put: ["New words.", ""], lines: [6], after: [0, 2, 6, 42] }, ["1 over 6"]],
		];
		it.each(OUTSIDE.flatMap(([name, ...rest]) => [false, true].map((edited) => [name, edited, ...rest] as const)))("%s from outside, no editor beside the view (the note was edited before: %s): no picture is touched, nor when the tab is turned to editing and back", async (_name, edited, edit, want) => {
			await seen({ blocks }, async () => {
				if (edited) {
					await step("edit");
					await step("change", { at: 18, out: 1, put: [`${words(10)}x`], after: [0, 2, 4, 40] });
					await step("quiet");
					await step("read");
				}
				await step("touch");
				await step("outside", edit);
				await step("quiet");
				await step("layout");
				expect(await stands()).toEqual(want);
				onWords(await now(), edit.after!);
				await step("edit");
				await step("quiet");
				await step("read");
				await step("quiet");
				expect(await stands(), "the tab was turned to editing and back").toEqual(want);
				onWords(await now(), edit.after!);
				expect(await page.evaluate(() => (window as unknown as PageWindow).touched)).toBe(0);
			});
		});

		it.each<[string, Change, string[]]>([
			...OUTSIDE,
			["a paragraph put in under the block", { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] }, ["1 over 4"]],
			["the paragraph under the block taken out", { at: 4, out: 2, put: [], after: [0, 4, 6, 38] }, ["1 over 4"]],
		])("%s from outside, the editor beside the view: the block stands where it stands there", async (_name, edit, want) => {
			await seen({ blocks, beside: true }, async () => {
				await step("outside", edit);
				await step("quiet");
				expect(await stands()).toEqual(want);
				onWords(await now(), edit.after!);
			});
		});

		it("the paragraph under the block taken out from outside, no editor beside the view: the block is away until the tab is turned to editing and back", async () => {
			await seen({ blocks }, async () => {
				await step("outside", { at: 4, out: 2, put: [], after: [0, 4, 6, 38] });
				await step("quiet");
				await step("layout");
				expect(await stands()).toEqual([]);
				await step("edit");
				await step("quiet");
				await step("read");
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), [0, 4, 6, 38]);
			});
		});

		it("a paragraph typed under the block, and the pane it was typed in goes to another note 300 ms later: the block stands over it once the text has rested", async () => {
			await seen({ blocks, beside: true }, async () => {
				await step("change", { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] });
				await step("other", 300);
				expect(await stands(), "premise: the text has not rested").toEqual(["1 over 6"]);
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), [0, 4, 6, 40]);
			});
		});

		it("letters typed in another paragraph, the editor beside the view, two blocks over one text and one under the note's end: no picture is touched", async () => {
			const c = { blocks: [{ line: 4, rows: 3 }, { line: 4, rows: 10 }, { line: 41, rows: 3 }], beside: true };
			await seen(c, async () => {
				await step("touch");
				await step("change", { at: 18, out: 1, put: [`${words(10)}x`], after: [0, 4, 6, 40] });
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4", "2 over 4", "3 under 40"]);
				expect(await page.evaluate(() => (window as unknown as PageWindow).touched)).toBe(0);
			});
		});

		it("a second picture of the block stands in another section: it goes with the next edit", async () => {
			await seen({ blocks, beside: true }, async () => {
				await step("copy", 10);
				expect(await stands(), "premise").toEqual(["1 over 4", "1 over 10"]);
				await step("change", { at: 18, out: 1, put: [`${words(10)}x`], after: [0, 4, 6, 40] });
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), [0, 4, 6, 40]);
			});
		});

		it("the picture's file was renamed, then a paragraph is typed under the block: the picture moves and is not loaded again", async () => {
			await seen({ blocks, beside: true }, async () => {
				await step("rename");
				const before = await made();
				await step("change", { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] });
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4"]);
				expect((await made()) - before, "pictures made").toBe(0);
			});
		});

		it("written in while its picture moves, the new picture slow to load: the block shows the new one", async () => {
			let go!: () => void;
			const allowed = new Promise<void>((r) => (go = r));
			await page.route("http://late.test/**", async (route) => {
				const [, w, h, version] = /([\d.]+)x([\d.]+)\.svg\?(\d+)/.exec(route.request().url())!;
				if (version === "2") await allowed;
				await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#cde"/></svg>` });
			});
			await seen({ blocks, beside: true, late: true }, async () => {
				await step("change", { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] });
				await step("write", 2);
				expect(await stands(), "premise: it has not moved yet").toEqual(["1 over 6"]);
				await step("quiet");
				expect(await stands(), "premise: it moved").toEqual(["1 over 4"]);
				expect(await versions(), "premise: the new picture has not loaded").toEqual([1]);
				go();
				await step("shows", 2);
				expect(await versions()).toEqual([2]);
			});
			await page.unroute("http://late.test/**");
		});

		it("the section under the block is drawn anew with no new parse, after an edit elsewhere had its rest: the block is over it again, once", async () => {
			await seen({ blocks, beside: true }, async () => {
				await step("change", { at: 18, out: 1, put: [`${words(10)}x`], after: [0, 4, 6, 40] });
				await step("quiet");
				await step("anew", 4);
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), [0, 4, 6, 40]);
			});
		});

		it("a letter typed under the block and a paragraph over that in the next frame, while its picture is still looked up: no frame has it twice, and it stands right once the text has rested", async () => {
			await page.route("http://late.test/**", async (route) => {
				const [, w, h] = /([\d.]+)x([\d.]+)\.svg/.exec(route.request().url())!;
				await route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#cde"/></svg>` });
			});
			await seen({ blocks, beside: true, late: true }, async () => {
				await step("frames", 0);
				await step("burst", [{ at: 4, out: 1, put: [`${words(3)}x`] }, { at: 4, out: 0, put: ["New words.", ""], after: [0, 4, 6, 40] }]);
				expect(await stands(), "premise: the text has not rested").toEqual(["1 over 6"]);
				await step("quiet");
				expect(await stands()).toEqual(["1 over 4"]);
				onWords(await now(), [0, 4, 6, 40]);
				expect((await held()).map(([s]) => s).filter((s) => s.includes(",")), "frame by frame").toEqual([]);
			});
			await page.unroute("http://late.test/**");
		});

		it.each([1, 50])("a long note with %i blocks: its sections are looked through for their pictures once for each time it is drawn, not for each block", async (n) => {
			const at = Array.from({ length: n }, (_, k) => 4 + 12 * k), lines = Array.from({ length: 601 }, (_, l) => (l % 2 ? "" : words(l / 2 + 1)));
			await opened({ lines, blocks: at.map((line) => ({ line, rows: 3 })), after: [0], beside: true }, async () => {
				const looks = async (when: string, run: () => Promise<unknown>): Promise<void> => {
					const before = await page.evaluate(() => (window as unknown as PageWindow).looks);
					await run();
					expect((await page.evaluate(() => (window as unknown as PageWindow).looks)) - before, when).toBeLessThan(301 + 12 * n + 20);
				};
				await looks("the blocks go in", async () => {
					await step("put");
					expect(await step("redrawn", 1), "premise: drawn as they went in").toBe(1);
				});
				expect((await stands()).length, "premise").toBe(n);
				await looks("a letter typed under a block", () => step("change", { at: 4, out: 1, put: [`${words(3)}x`] }));
				await looks("the rest after it", () => step("quiet"));
				await looks("a letter typed elsewhere, and the rest after it", async () => {
					await step("change", { at: 2, out: 1, put: [`${words(2)}x`] });
					await step("quiet");
				});
				await looks("a paragraph typed under a block, and the rest after it", async () => {
					await step("change", { at: 4, out: 0, put: ["New words.", ""], lines: at.map((line, k) => (k ? line + 2 : line)) });
					await step("quiet");
				});
				expect(await stands()).toEqual(at.map((line, k) => `${k + 1} over ${k ? line + 2 : line}`));
			});
		});

		it("panes change and no text does: no section is looked at again", async () => {
			const reads = (): Promise<number> => page.evaluate(() => (window as unknown as PageWindow).reads());
			await seen({ blocks, beside: true }, async () => {
				await step("change", { at: 18, out: 1, put: [`${words(10)}x`], after: [0, 4, 6, 40] });
				await step("quiet");
				const before = await reads();
				for (let i = 0; i < 3; i++) await step("layout");
				expect((await reads()) - before).toBe(0);
			});
		});

		it("a note with no block asks its view nothing", async () => {
			await opened({ blocks: [], after: [0, 4], beside: true }, async () => {
				const before = await page.evaluate(() => (window as unknown as PageWindow).asked());
				await step("change", { at: 4, out: 2, put: [] });
				await step("quiet");
				expect(await page.evaluate(() => (window as unknown as PageWindow).asked()) - before).toBe(0);
			});
		});
	});
});
