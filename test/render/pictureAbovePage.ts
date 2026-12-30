import { EditorState, StateEffect, StateField, type EditorStateConfig } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { editorInfoField } from "./iphoneObsidianStub";
import "./rowsAboveHandsPage";

export interface Row { how: "with the row" | "a task later" | "late" | "told"; late?: number; high?: number[]; web?: boolean; anew?: boolean; more?: number; each?: boolean }
let rows: Record<string, Row> = {}, told = false;
const drawn: Record<string, number> = {}, kept: Record<string, HTMLImageElement> = {}, ours: string[] = [], ROOT = `${location.origin}/_capacitor_file_/vault/`;

class Loaded extends WidgetType {
	name: string;
	constructor(name: string) { super(); this.name = name; }
	override eq(o: Loaded): boolean { return o.name === this.name; }
	override get estimatedHeight(): number { return 100; }
	toDOM(view: EditorView): HTMLElement {
		const el = document.createElement("div"), { how, late = 0, high, web, anew, more, each } = rows[this.name] ?? { how: "with the row" }, turn = drawn[this.name] = (drawn[this.name] ?? 0) + 1;
		el.className = "internal-embed media-embed image-embed"; el.style.minHeight = "15px";
		const adds = () => {
			const had = anew ? undefined : kept[this.name], img = kept[this.name] = had ?? document.createElement("img");
			if (!had || high || each) img.style.cssText = how === "told" && !told ? "display:none" : `display:block;${high ? `height:${high[Math.min(turn, high.length) - 1]}px` : ""}`;
			img.onload = () => view.requestMeasure();
			if (!had) img.src = `${web ? `${location.origin}/web/` : ROOT}${this.name}?1`;
			el.appendChild(img);
			if (more && (!had || each)) queueMicrotask(() => { img.style.borderBottom = `${more}px solid transparent`; });
		};
		if (how === "with the row" || how === "told") adds(); else setTimeout(adds, late);
		return el;
	}
}
const picturesOf = (s: EditorState): DecorationSet => Decoration.set([...s.doc.toString().matchAll(/^(- )?!\[\[(made-up-\d+\.png)\]\]$/gm)].map((m) => Decoration.replace({ widget: new Loaded(m[2]!), block: !m[1] }).range(m.index + (m[1]?.length ?? 0), m.index + m[0].length)));
const parsed = StateEffect.define<null>();
const loaded = StateField.define<DecorationSet>({ create: () => Decoration.none, update: (v, tr) => (tr.effects.some((e) => e.is(parsed)) || (tr.docChanged && v.size) ? picturesOf(tr.state) : v), provide: (f) => EditorView.decorations.from(f) });
let listed: number[] = [], stands = (): number => NaN, pane: EditorView;
const parses = ViewPlugin.define((v) => {
	requestAnimationFrame(() => {
		const at = v.state.doc.toString().search(/^(?:- )?!\[\[made-up/m), high = () => { if (at >= 0) listed.push(stands()); };
		[pane, stands] = [v, () => Math.round(v.lineBlockAt(at).height)];
		high(); v.dispatch({ effects: parsed.of(null) }); high();
	});
	return {};
});
const create = EditorState.create.bind(EditorState);
(EditorState as { create: typeof create }).create = (c: EditorStateConfig = {}) => {
	const state = create(c.doc === undefined || c.doc === "" ? c : { ...c, extensions: [c.extensions ?? [], loaded, parses] }), app = state.field(editorInfoField as StateField<any>, false)?.app;
	if (app) app.vault.getResourcePath = (file: { path: string }) => `${ROOT}${file.path}?1`;
	return state;
};
const RealImage = window.Image;
(window as any).Image = function () {
	const img = new RealImage();
	new MutationObserver(() => ours.push(img.src.replace(`${location.origin}/`, ""))).observe(img, { attributes: true, attributeFilter: ["src"] });
	return img;
};

function frames(): () => { painted: number; gone: number } {
	const channel = new MessageChannel(), had = new Map<string, number>();
	let on = true, painted = 0, gone = 0;
	channel.port1.onmessage = () => {
		const now = new Map((Array.from(document.querySelectorAll(".cm-content .image-embed img")) as HTMLImageElement[]).filter((img) => img.complete && img.naturalHeight > 0).map((img) => [img.src, img.getBoundingClientRect().height]));
		painted++;
		if ([...had].some(([src, high]) => (now.get(src) ?? 0) < high - 0.5)) gone++;
		for (const [src, high] of now) had.set(src, high);
	};
	const next = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(next); };
	requestAnimationFrame(next);
	return () => { on = false; return { painted, gone }; };
}

const come = () => (Array.from(pane?.dom.querySelectorAll(".cm-content .image-embed img") ?? []) as HTMLImageElement[]).find((img) => img.complete && img.naturalHeight > 0);
async function shown(): Promise<void> {
	const frame = () => new Promise((ok) => requestAnimationFrame(ok));
	while (!come()) await frame();
	for (let i = 0; i < 2; i++) await frame();
}
async function scrolls(far: number): Promise<number> {
	const frame = () => new Promise((ok) => requestAnimationFrame(ok));
	while (!come()) await frame();
	for (;;) {
		const img = come(), at = pane.scrollDOM, by = img ? far - (at.getBoundingClientRect().top - img.getBoundingClientRect().bottom) : 0;
		if (!img || by < 1) return img ? Math.round(far - by) : -1;
		at.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 1 }));
		at.scrollTop += Math.min(40, by);
		await frame();
	}
}

function comes(): void {
	const [name, img] = Object.entries(kept)[0]!, editor = pane as any;
	told = true; img.style.cssText = `display:block;height:${rows[name]!.high![0]}px`;
	if (editor.measureScheduled > 0) { cancelAnimationFrame(editor.measureScheduled); editor.measureScheduled = -1; }
	pane.requestMeasure();
}
async function comesInAFrame(): Promise<void> {
	for (let i = 0; i < 30; i++) await new Promise((ok) => requestAnimationFrame(ok));
	comes();
}

const ra = (window as any).ra;
Object.assign(ra, {
	pictures(list: Record<string, Row>) { rows = list; },
	async opensTimed(text: string, disk: Record<string, string>, o: { far?: number; comes?: "before the look" | "in a frame"; shown?: boolean }, pane: number) {
		const start = performance.now(), seen = frames(), over = (): unknown[] => Object.entries(ra.lines()).filter(([id]) => +id.slice(4) < pane).map(([, line]) => line);
		let within = -1;
		listed = [];
		const timer = setInterval(() => { if (within < 0 && over().length > 0 && !over().includes(null)) within = Math.round(performance.now() - start); }, 25), hand = o.far ? scrolls(o.far) : 0, is = await ra.open(text, disk, { ...o, before: o.shown ? shown : undefined, last: o.comes && (() => { if (o.comes === "before the look") comes(); else void comesInAFrame(); }) });
		clearInterval(timer);
		return { ...is, listed, stands: stands(), over: await hand, last: !!come(), within, ...seen() };
	},
	met() { return { drawn: { ...drawn }, ours: [...ours] }; },
});
