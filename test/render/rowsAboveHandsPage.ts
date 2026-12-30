import { EditorState, StateEffect, StateField, type EditorStateConfig, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { notifyInkChanged } from "../../src/inline/InkEvents";
import { inkExternallyReloaded, inlineInk, instances } from "../../src/inline/InkOverlay";
import { parsePage } from "../../src/model/PageData";
import "./rowsAbovePage";

type Section = [from: number, to: number] | null;
export interface Block { from: number; to: number; high: number; first?: number; after?: number; room?: number; guess?: number; as?: string; signs?: boolean }
interface Rows { from: number; to: number; after: number; look: string; stays: boolean; half?: [number, number] }
let sections: Section[] = [], blocks: Block[] = [], plain = 0, visit = 0, coded: Rows[] = [], caret = 0, source = false;
const opens = StateEffect.define<null>(), comes = StateEffect.define<boolean>(), grown = StateEffect.define<{ line: number; high: number }>(), looks = StateEffect.define<{ of: Rows; down: number }>();
const closed = ([from, to]: [number, number]) => StateField.define<DecorationSet>({
	create: (s) => Decoration.set(Decoration.replace({}).range(s.doc.line(from).to, s.doc.line(to).to)),
	update: (on, tr) => (tr.effects.some((e) => e.is(opens)) ? Decoration.none : on.map(tr.changes)),
	provide: (f) => EditorView.decorations.from(f),
});

class Shown extends WidgetType {
	block: Block;
	constructor(block: Block) { super(); this.block = block; }
	override eq(o: Shown): boolean { return o.block === this.block; }
	override get estimatedHeight(): number { return this.block.guess ?? -1; }
	toDOM(view: EditorView): HTMLElement {
		const el = document.createElement("div"), { high, first, after, room } = this.block;
		el.className = this.block.as ?? "cm-embed-block"; el.style.height = `${after ? first : high}px`;
		if (room) el.style.setProperty("margin", `${room}px 0`, "important");
		if (after) setTimeout(() => { el.style.height = `${high}px`; view.requestMeasure(); }, after);
		return el;
	}
}
function shown(list: Block[], late: number, each: number): Extension {
	const has = (s: EditorState, { from, to, signs }: Block) => !!signs && s.selection.main.head >= s.doc.line(from).from && s.selection.main.head <= s.doc.line(to).to, moves = !late && !each && list.some(({ signs }) => signs);
	const of = (s: EditorState) => Decoration.set(list.filter((b) => !has(s, b)).map((b) => Decoration.replace({ widget: new Shown(b), block: true }).range(s.doc.line(b.from).from, s.doc.line(b.to).to)));
	return [
		StateField.define<DecorationSet>({ create: (s) => (late || each ? Decoration.none : of(s)), update: (on, tr) => (tr.effects.some((e) => e.is(comes)) ? (tr.effects.some((e) => e.is(comes) && e.value) ? of(tr.state) : Decoration.none) : moves && tr.selection ? of(tr.state) : on.map(tr.changes)), provide: (f) => EditorView.decorations.from(f) }),
		ViewPlugin.define((v) => { if (late) setTimeout(() => v.dispatch({ effects: comes.of(true) }), late); return {}; }),
		ViewPlugin.define((v) => {
			let drawn = false, timer = 0;
			const look = () => {
				const at = v.state.doc.line(list[0]!.from).from, now = v.viewport.from <= at && v.viewport.to >= at;
				if (!each || now === drawn) return;
				drawn = now; clearTimeout(timer);
				timer = window.setTimeout(() => v.dispatch({ effects: comes.of(now) }), now ? each : 0);
			};
			look();
			return { update: look };
		}),
	];
}
function dressed(rows: Rows): Extension {
	const { from, to, after, stays, half, look } = rows, row = Decoration.line({ class: look });
	return [
		StateField.define<DecorationSet>({ create: () => Decoration.none, update: (on, tr) => { const down = tr.effects.map((x) => (x.is(looks) && x.value.of === rows ? x.value.down : -1)).find((n) => n >= 0); return down === undefined ? on.map(tr.changes) : down ? Decoration.set(Array.from({ length: down - from + 1 }, (_, i) => row.range(tr.state.doc.line(from + i).from))) : Decoration.none; }, provide: (f) => EditorView.decorations.from(f) }),
		ViewPlugin.fromClass(class {
			drawn = false; timer = 0;
			constructor(v: EditorView) { this.look(v); }
			update(u: ViewUpdate) { this.look(u.view); }
			look(v: EditorView) {
				const at = v.state.doc.line(from).from, now = v.viewport.from <= at && v.viewport.to >= at;
				if (now === this.drawn || (stays && this.drawn)) return;
				this.drawn = now; clearTimeout(this.timer);
				this.timer = window.setTimeout(() => v.dispatch({ effects: looks.of({ of: rows, down: !now ? 0 : half ? half[0] - 1 : to }) }), now ? after : 0);
				if (now && half) setTimeout(() => v.dispatch({ effects: looks.of({ of: rows, down: to }) }), after + half[1]);
			}
		}),
	];
}
let linked: { after: number; stays: boolean; arrow: number } | null = null;
const tells = StateEffect.define<null>(), LINK = /\[\[(?:[^[\]|]*\|)?([^[\]]*)\]\]|\[([^[\]]*)\]\([^()]*\)|\*\*([^\s*][^*]*)\*\*/g;
class Arrow extends WidgetType {
	wide: number;
	constructor(wide: number) { super(); this.wide = wide; }
	override eq(o: Arrow): boolean { return o.wide === this.wide; }
	toDOM(): HTMLElement { const el = document.createElement("span"); el.style.cssText = `display:inline-block;width:${this.wide}px;height:6px;background:#999`; return el; }
}
const links = ({ after, stays, arrow }: { after: number; stays: boolean; arrow: number }): Extension => ViewPlugin.fromClass(class {
	look = new Set<number>(); drawn = new Set<number>(); decorations: DecorationSet;
	constructor(v: EditorView) { this.decorations = this.dress(v); }
	update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged || u.selectionSet || u.transactions.some((t) => t.effects.some((e) => e.is(tells)))) this.decorations = this.dress(u.view); }
	dress(v: EditorView): DecorationSet {
		const { doc, selection } = v.state, now = new Set<number>(), hidden = [], caret = doc.lineAt(selection.main.head).number;
		for (const { from, to } of v.visibleRanges) for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
			const line = doc.line(n), found = [...line.text.matchAll(LINK)];
			if (!found.length || now.has(n)) continue;
			now.add(n);
			if (!after) this.look.add(n);
			else if (after > 0 && !this.drawn.has(n) && !this.look.has(n)) setTimeout(() => { if (!stays && !this.drawn.has(n)) return; this.look.add(n); v.dispatch({ effects: tells.of(null) }); }, after);
			if (this.look.has(n) && n !== caret) for (const m of found) {
				const at = line.from + m.index, ends = at + m[0].length, words = m[3] !== undefined ? at + 2 : m[2] === undefined ? ends - 2 - m[1]!.length : at + 1;
				hidden.push(Decoration.replace({}).range(at, words), Decoration.replace(arrow && m[2] !== undefined ? { widget: new Arrow(arrow) } : {}).range(words + (m[3] ?? m[2] ?? m[1]!).length, ends));
			}
		}
		if (!stays) for (const n of this.look) if (!now.has(n)) this.look.delete(n);
		this.drawn = now;
		return Decoration.set(hidden, true);
	}
}, { decorations: (p) => p.decorations });
const grows = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update: (on, tr) => { const e = tr.effects.find((x) => x.is(grown)); return e?.is(grown) ? Decoration.set(Decoration.line({ attributes: { style: `height:${e.value.high}px` } }).range(tr.state.doc.line(e.value.line).from)) : on.map(tr.changes); },
	provide: (f) => EditorView.decorations.from(f),
});
const live = ViewPlugin.define((v) => { requestAnimationFrame(() => v.dom.closest(".markdown-source-view")?.classList.toggle("is-live-preview", !source)); return {}; });
const create = EditorState.create.bind(EditorState);
(EditorState as { create: typeof create }).create = (c: EditorStateConfig = {}) => {
	const section = sections.shift(), more: Extension[] = [live, grows, ...(section ? [closed(section)] : []), ...(blocks.length ? [shown(blocks, plain, visit)] : []), ...coded.map(dressed), ...(linked ? [links(linked)] : [])];
	const at = caret && typeof c.doc === "string" ? { selection: { anchor: c.doc.split("\n", caret - 1).join("\n").length + 1 } } : {};
	return create(c.doc === undefined || c.doc === "" ? c : { ...c, ...at, extensions: [c.extensions ?? [], more] });
};

const views = (): EditorView[] => (Array.from(document.querySelectorAll(".cm-editor")) as HTMLElement[]).map((el) => EditorView.findFromDOM(el)!), last = (): EditorView => views().at(-1)!;
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const rowOf = (v: EditorView, n: number) => (Array.from(v.contentDOM.children) as HTMLElement[]).find((el) => el.classList.contains("cm-line") && v.state.doc.lineAt(v.posAtDOM(el)).number === n);

Object.assign((window as any).ra, {
	closes(list: Section[]) { sections = list; },
	puts(list: Block[], late = 0, each = 0) { blocks = list; plain = late; visit = each; },
	codes(from: number, to: number, after: number, as = "HyperMD-codeblock", half?: [number, number]) { coded.push({ from, to, after, look: as, stays: !!half || as !== "HyperMD-codeblock", half }); },
	links(after: number, stays = true, arrow = 0) { linked = { after, stays, arrow }; },
	across(): number { const v = last(); return Math.floor(rowOf(v, v.state.doc.lineAt(v.viewport.from).number)!.getBoundingClientRect().width / v.defaultCharacterWidth); },
	carets(n: number) { caret = n; },
	sources() { source = true; },
	clicks(n: number) { const v = last(); v.dispatch({ selection: { anchor: v.state.doc.line(n).from }, userEvent: "select.pointer" }); },
	record(n: number): number[] { const v = last(), o = [...instances].find((p) => p.view === v)! as any, { heights, readHeights, atFull } = o.lineAnchors; return [heights[n], readHeights[n], atFull[n]].map((h) => Math.round(h * o.lineLayout().pxPerWorld * 100) / 100); },
	sums(n: number): [number, number] {
		const v = last(), o = [...instances].find((p) => p.view === v)! as any, top = (k: number) => v.lineBlockAt(v.state.doc.line(k).from).top;
		return [(o.lineAnchors.trueTop(n) - o.lineAnchors.trueTop(1)) * o.lineLayout().pxPerWorld, top(n) - top(1)].map((h) => Math.round(h * 100) / 100) as [number, number];
	},
	swaps(ms: number) {
		let asked = false;
		const stands = (on: boolean) => last().dispatch({ effects: comes.of(on) });
		Object.defineProperty(navigator, "scheduling", { configurable: true, value: { isInputPending: () => { if (asked) return false; asked = true; setTimeout(() => { stands(false); setTimeout(() => stands(true), ms); }, 0); return true; } } });
	},
	narrows(wide: number) {
		let asked = false;
		Object.defineProperty(navigator, "scheduling", { configurable: true, value: { isInputPending: () => { if (asked) return false; asked = true; setTimeout(() => { last().dom.parentElement!.style.width = `${wide}px`; }, 0); return true; } } });
	},
	widens(wide: number) { last().dom.parentElement!.style.width = `${wide}px`; },
	parts(n: number) {
		Object.defineProperty(navigator, "scheduling", { configurable: true, value: { isInputPending: () => n-- > 0 } });
	},
	gains(by: number) {
		let asked = 0, line = 0;
		Object.defineProperty(navigator, "scheduling", { configurable: true, value: { isInputPending: () => {
			const v = last(), at = v.state.doc.lineAt(v.viewport.to).number - 10;
			if (++asked > 2) return false;
			if (asked === 1) line = v.state.doc.line(at).text.startsWith("Row") ? at : at - 1;
			const high = asked === 1 ? 15 + by : 15;
			setTimeout(() => v.dispatch({ effects: grown.of({ line, high }) }), 0);
			return asked === 1;
		} } });
	},
	adds(back: boolean) {
		let asked = false;
		Object.defineProperty(navigator, "scheduling", { configurable: true, value: { isInputPending: () => {
			if (asked) return false;
			asked = true;
			const v = last(), own = v.elementAtHeight.bind(v), writes = () => v.dispatch({ changes: { from: v.state.doc.line(20).to, insert: " And some more words." } });
			if (back) v.elementAtHeight = (h) => { v.elementAtHeight = own; writes(); return own(h); };
			else writes();
			return true;
		} } });
	},
	bares(on: boolean) { last().dispatch({ effects: comes.of(!on) }); },
	turns() { const v = last(); v.dom.closest(".markdown-source-view")!.classList.remove("is-live-preview"); v.dispatch({ effects: comes.of(false) }); },
	text(): number { return last().contentDOM.offsetWidth; },
	async synced(more: object[], says: object = {}) {
		const o = [...instances].find((p) => p.view === last())! as any, path = o.filePath(), pageId = inlineInk.pageIdOf(path)!, strokes = inlineInk.strokes(path).map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) }));
		const { data } = parsePage(JSON.stringify({ schemaVersion: 1, pageId, surface: "inline", strokes: [...strokes, ...more], textBoxes: [], images: [], attachments: [], ...says }), pageId);
		Object.assign((inlineInk as any).host, { prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId, data, reused: false, mtime: 1, stamp: "1" } }), acceptExternalAdoption: () => {} });
		const took = await inlineInk.adoptExternal(path, () => true);
		if (took.outcome !== "adopted") throw new Error(`the file was not taken: ${JSON.stringify(took)}`);
	},
	told() { const path = ([...instances].find((p) => p.view === last())! as any).filePath() as string; inkExternallyReloaded(path, true); notifyInkChanged(path); },
	lineOf(id: string): object | null { const o = [...instances].find((p) => p.view === last())! as any; return inlineInk.strokes(o.filePath()).find((s) => s.id === id)?.lineAnchor ?? null; },
	cuts(n: number) { const v = last(), { doc } = v.state; v.dispatch({ changes: { from: doc.line(n - 1).to, to: doc.length } }); },
	unfolds(pane: number) { views()[pane]!.dispatch({ effects: opens.of(null) }); },
	types(n: number) { const v = last(), at = v.state.doc.line(n).to; v.dispatch({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" }); },
	rowIn(n: number) { const v = last(), at = v.state.doc.line(n).to, insert = "\nOne more row."; v.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: "input.type" }); },
	rowOut(n: number) { const v = last(), { from, to } = v.state.doc.line(n); v.dispatch({ changes: { from: from - 1, to }, selection: { anchor: from - 1 }, userEvent: "input" }); },
	bar() { const s = last().scrollDOM, r = s.getBoundingClientRect(), wide = s.offsetWidth - s.clientWidth; return { x: r.right - wide / 2, top: r.top, bottom: r.bottom, wide, scrolled: s.scrollTop }; },
	alone(): [number, number][] | null { const o = [...instances].find((p) => p.view === last())! as any; return o.lineAnchors.booked?.map((r: { from: number; to: number }) => [r.from, r.to]) ?? null; },
	drawnTo(): number { const v = last(); return v.state.doc.lineAt(v.viewport.to).number; },
	shows(...ids: string[]): number[] {
		const v = last(), o = [...instances].find((p) => p.view === v)! as any, top = v.contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(v.contentDOM).paddingTop);
		return ids.map((id) => { const s = inlineInk.strokes(o.filePath()).find((q) => q.id === id)!; return Math.round((top + (s.bbox.y + s.bbox.height / 2 + o.lineAnchorDy(s)) * o.fontZoom) * 100) / 100; });
	},
	tied(id: string): number | null { const o = [...instances].find((p) => p.view === last())! as any; return inlineInk.strokes(o.filePath()).find((s) => s.id === id)?.lineAnchor?.line ?? null; },
	async brings(id: string): Promise<number | null> {
		const v = last(), pane = v.scrollDOM.getBoundingClientRect(), mid = (pane.top + pane.bottom) / 2, y = (): number => (window as any).ra.shows(id)[0];
		for (let i = 0; i < 8 && Math.abs(y() - mid) > pane.height / 2 - 80; i++) { v.scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 1 })); v.scrollDOM.scrollTop += y() - mid; for (let k = 0; k < 6; k++) await frame(); }
		if (!(y() > pane.top && y() < pane.bottom)) throw new Error("the stroke did not come into the pane");
		const el = (Array.from(v.contentDOM.children) as HTMLElement[]).find((e) => { const r = e.getBoundingClientRect(); return e.classList.contains("cm-line") && r.top <= y() && y() < r.bottom; });
		return el ? v.state.doc.lineAt(v.posAtDOM(el)).number : null;
	},
	async goes(n: number) { const v = last(); v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.line(n).from, { y: "start" }) }); for (let i = 0; i < 10; i++) await frame(); },
	async hand(to: number, step: number) {
		const v = last(), s = v.scrollDOM;
		for (let i = 0; i < 3000; i++) {
			const by = v.documentTop + v.lineBlockAt(v.state.doc.line(to).from).top - s.getBoundingClientRect().top, had = s.scrollTop;
			s.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: Math.sign(by) }));
			s.scrollTop += Math.max(-step, Math.min(step, by));
			if (Math.abs(s.scrollTop - had) < 0.5) return;
			await frame(); await frame();
		}
	},
	foot(): number { const v = last(), { bottom } = v.scrollDOM.getBoundingClientRect(), el = (Array.from(v.contentDOM.children) as HTMLElement[]).filter((e) => !e.classList.contains("cm-gap") && e.getBoundingClientRect().bottom <= bottom).at(-1)!; return v.state.doc.lineAt(v.posAtDOM(el)).number; },
	stands(n?: number) {
		const v = last(), pane = v.scrollDOM.getBoundingClientRect(), el = n === undefined ? (Array.from(v.contentDOM.children) as HTMLElement[]).find((e) => e.classList.contains("cm-line") && e.getBoundingClientRect().bottom > pane.top)! : rowOf(v, n);
		return el ? { row: v.state.doc.lineAt(v.posAtDOM(el)).number, top: Math.round(el.getBoundingClientRect().top * 100) / 100 } : null;
	},
	async zoom(k: number, ms: number) { const o = [...instances].at(-1) as any; if (!o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error("zoom refused"); await new Promise((r) => setTimeout(r, ms)); for (let i = 0; i < 10; i++) await frame(); },
	async meets(n: number) {
		const { goes, stands, nearest, shows, mark } = (window as any).ra, v = last(), own = v.elementAtHeight.bind(v), channel = new MessageChannel();
		let steps = 0, down = 0, on = true, moved = 0, ink = 0, pictures = 0;
		await goes(n);
		v.elementAtHeight = (h) => { steps++; return own(h); };
		const { row, top } = stands(), id = nearest(), [at] = shows(id);
		channel.port1.onmessage = () => { if (!on) return; const is = stands(row); pictures++; moved = Math.max(moved, is ? Math.abs(is.top - top) : 1e6); ink = Math.max(ink, Math.abs(shows(id)[0] - at)); };
		const next = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(next); };
		requestAnimationFrame(next);
		for (let i = 0; i < 600 && steps < 3; i++) await frame();
		document.addEventListener("pointerdown", () => { down = steps; }, { once: true, capture: true });
		const made = await mark("alone", "");
		on = false;
		return { ...made, steps: down, under: steps - down, pictures, moved, ink };
	},
	async counts(n: number, ms: number) {
		const v = last(), s = v.scrollDOM, did = { scrolls: 0, measures: 0 }, own = v.elementAtHeight.bind(v), { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
		await (window as any).ra.goes(n);
		v.elementAtHeight = (h) => { did.measures++; return own(h); };
		Object.defineProperty(s, "scrollTop", { configurable: true, get() { return get!.call(s); }, set(to: number) { did.scrolls++; set!.call(s, to); } });
		await new Promise((r) => setTimeout(r, ms));
		return did;
	},
});
