import { Direction, type EditorView } from "@codemirror/view";
import type { InkOverlayPlugin } from "./InkOverlay";

interface IndentPlugin {
	indentCache: Map<number, { dirty: boolean }>;
	buildDeco: (view: EditorView) => void;
	updateDomInternal: () => void;
	requestUpdateDom: () => void;
}
interface Hold { plugin: IndentPlugin; k: number; redo: boolean; undo: (() => void)[] }
const holds = new WeakMap<InkOverlayPlugin, Hold>();
const ALLOWANCE = 1 / 1024;

function indentPlugin(view: EditorView): IndentPlugin | null {
	const all = (view as unknown as { plugins?: { value?: Partial<IndentPlugin> | null }[] }).plugins;
	const found = Array.isArray(all) ? all.find(({ value: p }) => p?.indentCache instanceof Map && typeof p.buildDeco === "function" &&
		typeof p.updateDomInternal === "function" && typeof p.requestUpdateDom === "function") : undefined;
	return (found?.value as IndentPlugin | undefined) ?? null;
}

function answering(view: EditorView, name: "coordsAtPos" | "defaultCharacterWidth", value: unknown, run: () => void): void {
	const own = Object.getOwnPropertyDescriptor(view, name);
	Object.defineProperty(view, name, { configurable: true, value });
	try { run(); } finally { if (own) Object.defineProperty(view, name, own); else Reflect.deleteProperty(view, name); }
}

function hold(view: EditorView, plugin: IndentPlugin, k: number): Hold {
	const held: Hold = { plugin, k, redo: false, undo: [] }, coords = (view as { coordsAtPos: EditorView["coordsAtPos"] }).coordsAtPos;
	const wrap = (name: "buildDeco" | "updateDomInternal", around: (run: () => void) => void): void => {
		const inner = plugin[name] as (...args: unknown[]) => void, own = Object.hasOwn(plugin, name);
		const mine = (...args: unknown[]): void => { const run = () => inner.apply(plugin, args); if (held.k === 1) run(); else around(run); };
		plugin[name] = mine;
		held.undo.push(() => { if (plugin[name] !== mine) return; if (own) plugin[name] = inner; else Reflect.deleteProperty(plugin, name); });
	};
	const coordsAtPos: EditorView["coordsAtPos"] = (pos, side) => {
		const at = coords.call(view, pos, side), { node } = view.domAtPos(pos);
		const line = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(".cm-line");
		if (!at || !line) return at;
		if (held.k < 1) held.redo = true;
		const box = line.getBoundingClientRect(), ltr = view.textDirectionAt(pos) === Direction.LTR, edge = ltr ? box.left : box.right;
		const x = (screen: number): number => edge + (screen - edge) / held.k + (ltr ? ALLOWANCE : -ALLOWANCE);
		return { ...at, left: x(at.left), right: x(at.right) };
	};
	wrap("updateDomInternal", run => answering(view, "coordsAtPos", coordsAtPos, run));
	wrap("buildDeco", run => answering(view, "defaultCharacterWidth", view.defaultCharacterWidth / held.k, run));
	return held;
}

export function listIndentsAtZoom(pane: InkOverlayPlugin, k: number): void {
	const plugin = indentPlugin(pane.view), home = Math.abs(k - 1) < 1e-9;
	if (holds.get(pane)?.plugin !== plugin) releaseListIndents(pane);
	const held = holds.get(pane);
	if (!held) { if (plugin && !home && !/scale[XY]/.test(String(plugin.updateDomInternal))) holds.set(pane, hold(pane.view, plugin, k)); return; }
	held.k = home ? 1 : k;
	if (pane.pinchPreview || held.k < 1) return;
	if (held.redo) {
		held.redo = false;
		for (const line of held.plugin.indentCache.values()) line.dirty = true;
		held.plugin.requestUpdateDom();
	}
	if (home) releaseListIndents(pane);
}

export function releaseListIndents(pane: InkOverlayPlugin): void {
	const held = holds.get(pane);
	if (!held) return;
	holds.delete(pane);
	held.k = 1;
	for (const undo of held.undo) undo();
}
