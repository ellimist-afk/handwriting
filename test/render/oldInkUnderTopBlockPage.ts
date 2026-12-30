import { EditorState, StateField, type EditorStateConfig, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import "./strokeBesideOldInkPage";

export type Gone = { line: number | null; ms: number; off: number | null };
export type Look = { ms: number; lines: Record<string, number | null>; paper: Record<string, number> };

class Nothing extends WidgetType {
	toDOM(): HTMLElement { const el = document.createElement("div"); el.className = "top-block"; el.append(""); return el; }
	eq(): boolean { return true; }
}
const over = (doc: Text): DecorationSet => {
	let n = 2;
	while (n < doc.lines && doc.line(n).text !== "---") n++;
	return doc.line(1).text === "---" && n < doc.lines ? Decoration.set(Decoration.replace({ widget: new Nothing(), block: true }).range(0, doc.line(n).to)) : Decoration.none;
};
const TOP = StateField.define<DecorationSet>({ create: s => over(s.doc), update: (had, t) => (t.docChanged ? over(t.newDoc) : had), provide: f => EditorView.decorations.from(f) });
const create = EditorState.create;
EditorState.create = (config?: EditorStateConfig) => create.call(EditorState, { ...config, extensions: [config?.extensions ?? [], TOP] });

Object.assign((window as any).oi, {
	top() {
		const v = EditorView.findFromDOM(document.querySelector(".cm-editor")!)!, b = v.lineBlockAt(0), d = v.state.doc;
		return { lines: d.lineAt(b.to).number - d.lineAt(b.from).number + 1, kind: b.type, high: b.height, under: v.contentDOM.getBoundingClientRect().top - v.scrollDOM.getBoundingClientRect().top };
	},
	async still(ms: number): Promise<Look[]> {
		const oi = (window as any).oi, from = performance.now(), looks: Look[] = [];
		for (let last = ""; ;) {
			const at = Math.round(performance.now() - from), is = { lines: oi.now(), paper: oi.paper() }, said = JSON.stringify(is);
			if (said !== last) looks.push({ ms: at, ...is });
			if (at >= ms) return looks;
			last = said;
			await new Promise<void>(r => requestAnimationFrame(() => r()));
		}
	},
	async goneTo(id: string, n: number, from: number, most: number): Promise<Gone> {
		const oi = (window as any).oi, line = () => oi.now()[id] as number | null;
		await oi.readOn(Math.max(1, n - 20));
		const there = performance.now();
		while (line() === null && performance.now() - there < most) await new Promise<void>(r => requestAnimationFrame(() => r()));
		const ms = Math.round(performance.now() - there);
		return { line: line(), ms, off: (await oi.off({ [id]: { line: n, from } }, true))[id] };
	},
});
