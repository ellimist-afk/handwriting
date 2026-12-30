import { EditorState, type EditorStateConfig } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { inlineInk, instances, setInlineTool } from "../../src/inline/InkOverlay";
import { setRegularNoteZoomEnabled } from "../../src/inline/InkOverlayRegistry";
import "./rowsAboveHandsPage";

const overlay = (): any => [...instances].at(-1), pane = (): EditorView => overlay().view, ra = (window as any).ra;
const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())); };
const rest = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const LINES: [string, number][] = [[".cm-table-widget", 3], [".cm-callout", 2]];
const borders = ViewPlugin.fromClass(class {
	watch: MutationObserver;
	constructor(v: EditorView) {
		const fill = () => { for (const [of, n] of LINES) for (const el of Array.from(v.contentDOM.querySelectorAll<HTMLElement>(of))) if (!el.firstChild) {
			const high = parseFloat(el.style.height);
			el.style.height = "auto";
			el.appendChild(document.createElement("div")).style.height = `${high - n}px`;
			for (let i = 0; i < n; i++) el.appendChild(document.createElement("div")).style.cssText = "height:0;border-top:1px solid #999";
		} };
		(this.watch = new MutationObserver(fill)).observe(v.contentDOM, { childList: true, subtree: true });
		fill();
	}
	destroy() { this.watch.disconnect(); }
});
const create = EditorState.create.bind(EditorState);
(EditorState as { create: typeof create }).create = (c: EditorStateConfig = {}) => create(c.doc ? { ...c, extensions: [c.extensions ?? [], borders] } : c);

const lines = (): [row: number, line: number | null][] => inlineInk.strokes(overlay().filePath()).filter((s) => s.id.startsWith("old-")).map((s) => [+s.id.slice(4), s.lineAnchor?.line ?? null]);
const shown = (): number[] => { const v = pane(), p = v.scrollDOM.getBoundingClientRect(); return (Array.from(v.contentDOM.children) as HTMLElement[]).filter((el) => { const r = el.getBoundingClientRect(); return el.classList.contains("cm-line") && r.bottom > p.top && r.top < p.bottom; }).map((el) => v.state.doc.lineAt(v.posAtDOM(el)).number); };
let wrong = new Set<string>();

Object.assign(ra, {
	begins() {
		setRegularNoteZoomEnabled(true);
		const mine = (wrong = new Set<string>()), look = () => { if (wrong !== mine) return; for (const [n, l] of overlay() ? lines() : []) if (l !== null && l !== n) mine.add(`${n}: ${l}`); setTimeout(look, 40); };
		look();
	},
	async out(k: number, ms: number, fingers = false): Promise<number> {
		const o = overlay();
		if (!fingers) o.zoomNoteBy(k / o.pinchScaleNow);
		else {
			const router = o.router, p = pane().scrollDOM.getBoundingClientRect(), x = (p.left + p.right) / 2, y = (p.top + p.bottom) / 2, touch = (type: string) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
			const apart = (half: number) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
			apart(40); router.beginPinch(touch("pointerdown"));
			for (let i = 1; i <= 24; i++) { apart(40 * k ** (i / 24)); router.updatePinch(touch("pointermove")); await frames(1); }
			for (let i = 0; i < 30 && Math.abs(o.pinchScaleNow / k - 1) > 1e-9; i++) { apart((router.touchPos.get(782).x - x) * k / o.pinchScaleNow); router.updatePinch(touch("pointermove")); await frames(2); }
			await frames(3);
			router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted();
		}
		await rest(ms);
		return Math.round(o.pinchScaleNow * 1000) / 1000;
	},
	async home(): Promise<number> { overlay().resetNoteZoom(); await frames(10); return overlay().pinchScaleNow; },
	async leaves() { const leaf = pane().dom.closest(".workspace-leaf-content")!; pane().destroy(); leaf.remove(); await rest(300); },
	tall(from: number, to: number): number { const v = pane(), top = (n: number) => v.lineBlockAt(v.state.doc.line(n).from).top; return (top(to + 1) - top(from)) / overlay().pinchScaleNow; },
	shown(): { first: number; last: number; many: number } { const all = shown(); return { first: all[0] ?? 0, last: all.at(-1) ?? 0, many: all.length }; },
	async turned(px: number) { const s = pane().scrollDOM; s.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: px })); s.scrollTop += px; await frames(4); },
	async jumps(n: number) { const v = pane(), at = v.state.doc.line(n).from; v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }), userEvent: "select" }); await frames(4); },
	async waiting(most: number, whole = false): Promise<number[]> {
		const from = performance.now(), without = () => { const rows = shown(); return lines().filter(([n, l]) => l === null && (whole || rows.includes(n))).map(([n]) => n); };
		while (performance.now() - from < most && without().length) await rest(50);
		return without();
	},
	found(): { own: number[]; wrong: string[] } { return { own: lines().filter(([n, l]) => l === n).map(([n]) => n), wrong: [...wrong] }; },
	async landings(times: number): Promise<{ zooms: number[]; lower: number }> {
		const o = overlay(), v = pane(), s = v.scrollDOM, { doc } = v.state, zooms: number[] = [], heads = Array.from({ length: doc.lines }, (_, i) => i + 1).filter((n) => doc.line(n).text.startsWith("#"));
		const low = () => heads.filter((n) => doc.line(n).from < v.viewport.from && v.lineBlockAt(doc.line(n).from).height / o.pinchScaleNow < 17).length;
		let on = false, last = 0, lower = 0;
		const step = (now: number) => { if (!on) return; const by = 0.55 * Math.max(0, now - last); last = now; s.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: by })); s.scrollTop += by; requestAnimationFrame(step); };
		for (let i = 0; i < times; i++) {
			on = true; last = performance.now(); requestAnimationFrame(step); await rest(700);
			o.zoomNoteBy(0.5); await rest(1500 + i * 137); zooms.push(o.pinchScaleNow);
			const before = low(); o.resetNoteZoom(); await rest(450);
			on = false; zooms.push(o.pinchScaleNow); if (low() > before) lower++;
			await rest(4500);
		}
		return { zooms, lower };
	},
	async writes(): Promise<boolean> {
		const v = pane(), path = overlay().filePath(), had = inlineInk.strokes(path).length;
		for (let tries = 0; tries < 5 && inlineInk.strokes(path).length === had; tries++) {
			const p = v.scrollDOM.getBoundingClientRect(), x = p.left + p.width / 2, ink: number[] = ra.shows(...inlineInk.strokes(path).map((s) => s.id));
			const y = (Array.from(v.contentDOM.children) as HTMLElement[]).filter((el) => el.classList.contains("cm-line")).map((el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; }).find((at) => at > p.top + 60 && at < p.bottom - 60 && ink.every((i) => Math.abs(i - at) >= 20));
			if (y !== undefined) {
				const send = (type: string, i: number, buttons: number) => (document.elementFromPoint(x + i * 5, y) ?? v.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 78, isPrimary: true, clientX: x + i * 5, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
				setInlineTool("pen"); send("pointermove", 0, 0); await frames(1); send("pointerdown", 0, 1);
				for (let i = 1; i <= 8; i++) { await frames(1); send("pointermove", i, 1); }
				send("pointerup", 8, 0); await frames(3);
			}
			if (inlineInk.strokes(path).length === had) { await ra.turned(-200); await rest(200); }
		}
		return inlineInk.strokes(path).length > had;
	},
});
