import { EditorState, StateField, type EditorStateConfig, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import * as Ink from "../../src/inline/InkOverlay";
import "./movedLinePage";

const { inlineInk, overlayForPath } = Ink;
(Ink as any).setRegularNoteZoomEnabled?.(true);

let high = 24;
class Picture extends WidgetType {
	constructor(readonly under: boolean) { super(); }
	eq(other: Picture): boolean { return other.under === this.under; }
	toDOM(): HTMLElement {
		const box = document.createElement(this.under ? "div" : "span");
		box.className = "internal-embed media-embed image-embed is-loaded late-picture";
		box.style.cssText = `display:${this.under ? "block" : "inline-block"};vertical-align:top;width:300px;height:${high}px;background:#cde`;
		return box;
	}
}
class Block extends WidgetType {
	constructor(readonly high: number, readonly holds: boolean) { super(); }
	eq(other: Block): boolean { return other.high === this.high && other.holds === this.holds; }
	toDOM(): HTMLElement {
		const box = document.createElement("div");
		box.className = `cm-embed-block drawn-block${this.holds ? " late-block" : ""}`;
		box.style.cssText = `height:${this.high + (this.holds ? high - 24 : 0)}px;background:#eef`;
		return box;
	}
}
function drawn({ doc, selection: { main } }: EditorState): DecorationSet {
	const out: Range<Decoration>[] = [];
	for (let n = 1; n <= doc.lines; n++) {
		const from = doc.line(n), caret = main.to >= from.from && main.from <= from.to, address = /^\[[^\]]+(?=\]\()/.exec(from.text)?.[0].length ?? 0;
		if (/^!\[\[[^\]]+\.png\]\]$/.test(from.text)) out.push(caret ? Decoration.widget({ widget: new Picture(true), block: true, side: 1 }).range(from.to) : Decoration.replace({ widget: new Picture(false) }).range(from.from, from.to));
		if (address > 0 && !caret) out.push(Decoration.replace({}).range(from.from, from.from + 1), Decoration.replace({}).range(from.from + address, from.to));
		const mark = from.text[0] ?? "";
		if (mark !== ">" && mark !== "|") continue;
		let holds = false;
		while (n < doc.lines && doc.line(n + 1).text.startsWith(mark)) holds = /\.png\]\]/.test(doc.line(++n).text) || holds;
		const { to } = doc.line(n);
		if (main.to < from.from || main.from > to) out.push(Decoration.replace({ widget: new Block(mark === "|" ? 130 : 90, holds), block: true }).range(from.from, to));
	}
	return Decoration.set(out);
}
const draws = StateField.define<DecorationSet>({ create: drawn, update: (on, tr) => (tr.docChanged || tr.selection ? drawn(tr.state) : on), provide: (f) => EditorView.decorations.from(f) });
const create = EditorState.create.bind(EditorState);
EditorState.create = (config: EditorStateConfig = {}) => create({ ...config, extensions: [config.extensions ?? [], draws] });

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const picture = () => document.querySelector<HTMLElement>(".late-picture");
Object.assign((window as any).ml, {
	pictures(px: number) { high = px; },
	async caret(n: number) {
		const v = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
		v.dispatch({ selection: { anchor: v.state.doc.line(n).to } });
		for (let i = 0; i < 3; i++) await frame();
	},
	async zoom(k: number) {
		const v = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!, o = [...Ink.instances].find((p) => p.view === v) as any;
		if (!o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error(`zoom refused ${k}`);
		await new Promise((r) => setTimeout(r, 1200));
		return o.pinchScaleNow as number;
	},
	async grow(px: number) {
		high = px;
		picture()!.style.height = `${px}px`;
		EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!.requestMeasure();
		for (let i = 0; i < 3; i++) await frame();
	},
	drawnHigh(n: number) {
		const v = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!, row = Array.from(v.contentDOM.querySelectorAll<HTMLElement>(".cm-line")).find((el) => v.state.doc.lineAt(v.posAtDOM(el)).number === n);
		return [picture(), document.querySelector(".drawn-block"), row].map((el) => Math.round(el?.getBoundingClientRect().height ?? 0));
	},
	place(path: string, id: string): number {
		const s = inlineInk.strokes(path).find((s) => s.id === id)!, full = [...Ink.instances].find((o) => o.filePath() === path && o.pinchScaleNow === 1);
		return Math.round((s.points[0]!.y + ((full ?? overlayForPath(path)) as any).lineAnchorDy(s)) * 10) / 10;
	},
});
