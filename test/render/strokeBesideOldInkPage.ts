import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import "./oldInkZoomedPage";

const PATH = "notes/old-ink-zoomed.md", oi = (window as any).oi;
const O = (): any => overlayForPath(PATH), V = (): EditorView => EditorView.findFromDOM(document.querySelector(".cm-editor")!)!;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100 + 0, scale = () => (O().cssScale || 1) * (O().fontZoom || 1);
const zero = () => V().contentDOM.getBoundingClientRect().top + parseFloat(getComputedStyle(V().contentDOM).paddingTop) * (O().cssScale || 1);
const hand = () => V().scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 1 }));
const stroke = (id: string): any => inlineInk.strokes(PATH).find(q => q.id === id);
const shown = (id: string, dy: number = O().lineAnchorDy(stroke(id))) => { const s = stroke(id), k = scale(); return { y: zero() + (s.bbox.y + s.bbox.height / 2 + dy) * k, r: V().contentDOM.getBoundingClientRect().left + (s.bbox.x + s.bbox.width) * k }; };
const rows = () => (Array.from(V().contentDOM.children) as HTMLElement[]).filter(b => b.classList.contains("cm-line"));
const numberOf = (el: HTMLElement) => V().state.doc.lineAt(V().posAtDOM(el)).number;
const rowAt = (y: number) => { const el = rows().find(e => { const b = e.getBoundingClientRect(); return b.top <= y && y < b.bottom; }); return el ? [numberOf(el), r2((y - el.getBoundingClientRect().top) / scale())] : null; };
let drawnAt = 0, watched: (() => { out: [number, boolean][]; moves: number; went: number[] }) | null = null;
const PEN = { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 78, isPrimary: true };
const send = (type: string, x: number, y: number, buttons: number) => (document.elementFromPoint(x, y) ?? V().contentDOM).dispatchEvent(new PointerEvent(type, { ...PEN, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));

Object.assign(oi, {
	async fingers(to: number, ms: number) {
		const o = O(), router = o.router, pane = V().scrollDOM.getBoundingClientRect(), cx = pane.left + 400, cy = (pane.top + pane.bottom) / 2, from = o.pinchScaleNow as number;
		const touch = (spread: number) => { router.touchPos.set(861, { x: cx - spread / 2, y: cy }); router.touchPos.set(862, { x: cx + spread / 2, y: cy }); };
		const ev = (type: string) => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		touch(300); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= 24; i++) { touch(300 + (300 * to / from - 300) * i / 24); router.updatePinch(ev("pointermove")); await frame(); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let i = 0; i < 240 && (o.pinchPreview || o.bounceState); i++) await frame();
		await new Promise(r => setTimeout(r, ms));
		return r2(o.pinchScaleNow);
	},
	async readOn(n: number) {
		const s = V().scrollDOM;
		for (let i = 0; i < 400; i++) { const by = V().documentTop + V().lineBlockAt(V().state.doc.line(n).from).top - s.getBoundingClientRect().top; if (Math.abs(by) < 2) break; hand(); const had = s.scrollTop; s.scrollTop += Math.min(300, by); await frames(3); if (s.scrollTop === had) break; }
		await frames(20);
		return rowAt(s.getBoundingClientRect().top + 3);
	},
	drawn(n: number) { return rows().some(e => numberOf(e) === n); },
	async flick(n: number) {
		const s = V().scrollDOM, pane = s.getBoundingClientRect(), mid = (pane.top + pane.bottom) / 2, start = performance.now();
		let i = 0; drawnAt = 0;
		for (; i < 200; i++) {
			if (!drawnAt && oi.drawn(n)) drawnAt = performance.now();
			const by = V().documentTop + V().lineBlockAt(V().state.doc.line(n).from).top - mid;
			if (drawnAt && Math.abs(by) < 40) break;
			hand(); s.scrollTop += Math.max(-800, Math.min(800, by)) / O().pinchScaleNow; await frame();
		}
		return { frames: i, ms: r2(performance.now() - start), drawnBeforeTheEnd: r2(performance.now() - drawnAt) };
	},
	watch(id: string, n: number, from: number) {
		const o = O(), was = o.repaint, told = o.lineAnchorsMoved, out: [number, boolean][] = [], went: number[] = [], channel = new MessageChannel(), moves = o.shownMoves;
		const olds = inlineInk.strokes(PATH).map(q => q.id), lie = () => olds.map(q => o.lineAnchorDy(stroke(q)) * scale());
		let on = true, dy = o.lineAnchorDy(stroke(id)), stood = 0, last = NaN, lay = lie();
		o.repaint = function (...a: unknown[]) { const r = was.apply(this, a); dy = o.lineAnchorDy(stroke(id)); return r; };
		o.lineAnchorsMoved = function (...a: unknown[]) {
			const count = o.shownMoves, r = told.apply(this, a);
			if (o.shownMoves !== count) { const now = lie(); went.push(Math.round(Math.max(...now.map((y, i) => Math.abs(y - lay[i]!))) * 1000) / 1000); lay = now; }
			return r;
		};
		channel.port1.onmessage = () => { const el = on ? rows().find(e => numberOf(e) === n) : null; if (el) out.push([r2(shown(id, dy).y - el.getBoundingClientRect().top - from * scale()), stood > 2]); };
		const next = () => { if (!on) return; const at = V().scrollDOM.scrollTop; stood = at === last ? stood + 1 : 0; last = at; channel.port2.postMessage(0); requestAnimationFrame(next); };
		requestAnimationFrame(next);
		watched = () => { on = false; delete o.repaint; delete o.lineAnchorsMoved; return { out, moves: o.shownMoves - moves, went }; };
	},
	seen() {
		const { out, moves, went } = watched?.() ?? { out: [], moves: 0, went: [] }, runs = (all: number[]) => all.filter((v, i) => v !== all[i - 1]);
		watched = null;
		return { pictures: out.length, off: runs(out.map(p => p[0])), still: runs(out.filter(p => p[1]).map(p => p[0])), moves, went };
	},
	async runs(step: number, count: number, ms: number) {
		const o = O(), a = o.lineAnchors, s = V().scrollDOM, top = () => rowAt(s.getBoundingClientRect().top + 3)?.[0] ?? NaN, from = top(), was = a.anchorMeasured, told = o.lineAnchorsMoved, painted = o.repaint;
		const ids = inlineInk.strokes(PATH).map(q => q.id), dys = () => new Map(ids.map(id => [id, o.lineAnchorDy(stroke(id)) as number])), last = new Map<string, number>(), channel = new MessageChannel();
		let ties = 0, moves = 0, jump = 0, due = false, on = true, dy = dys();
		o.lineAnchorsMoved = function (...x: unknown[]) { due = true; return told.apply(this, x); };
		o.repaint = function (...x: unknown[]) { const r = painted.apply(this, x); if (due) moves++; due = false; dy = dys(); return r; };
		channel.port1.onmessage = () => {
			const drawn = new Map(rows().map(e => [numberOf(e), e])), pane = s.getBoundingClientRect(), k = scale(), z = zero();
			for (const id of ids) {
				const el = drawn.get(+id);
				if (!el) { last.delete(id); continue; }
				const box = el.getBoundingClientRect(), q = stroke(id).bbox, off = z + (q.y + q.height / 2 + dy.get(id)!) * k - box.top, had = last.get(id);
				if (on && had !== undefined && box.bottom > pane.top && box.top < pane.bottom) jump = Math.max(jump, Math.abs(off - had));
				last.set(id, off);
			}
		};
		const next = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(next); };
		requestAnimationFrame(next);
		a.anchorMeasured = function (...x: unknown[]) { const g = a.generation, r = was.apply(this, x); if (a.generation !== g) ties++; return r; };
		const since = () => { const is = { ties, moves }; ties = moves = 0; return is; };
		for (let i = 0; i < count; i++) { hand(); s.scrollTop += step / o.pinchScaleNow; await frame(); }
		on = false;
		const way = since(), lines = top() - from;
		await new Promise(r => setTimeout(r, ms));
		const after = since();
		delete a.anchorMeasured; delete o.lineAnchorsMoved; delete o.repaint;
		return { way, after, lines, jump: r2(jump) };
	},
	async landsWhile(id: string, n: number) {
		const s = V().scrollDOM, pane = s.getBoundingClientRect(), x = pane.left + 560, y = (pane.top + pane.bottom) / 2, had = new Set(inlineInk.strokes(PATH).map(q => q.id)), dy = () => O().lineAnchorDy(stroke(id)) as number;
		for (let i = 0; i < 200 && !oi.drawn(n); i++) { hand(); s.scrollTop += 800 / O().pinchScaleNow; await frame(); }
		send("pointermove", x, y, 0); send("pointerdown", x, y, 1);
		const at = dy();
		for (let i = 1; i <= 8; i++) { hand(); s.scrollTop += (40 - 4 * i) / O().pinchScaleNow; await frame(); send("pointermove", x + i * 5, y, 1); }
		await frames(5);
		const moved = r2(dy() - at), down = O().builder !== null || O().router.isStroking;
		send("pointerup", x + 40, y, 0); await frames(2);
		return { moved, down, made: inlineInk.strokes(PATH).filter(q => !had.has(q.id)).map(q => q.id) };
	},
	async beside(id: string, right: number, after: number) {
		if (after) await new Promise(r => setTimeout(r, Math.max(0, drawnAt + after - performance.now())));
		const had = new Set(inlineInk.strokes(PATH).map(q => q.id)), at = shown(id), x = at.r + right, y = at.y;
		send("pointermove", x, y, 0);
		const waited = r2(performance.now() - drawnAt), t = performance.now();
		send("pointerdown", x, y, 1);
		const downTook = r2(performance.now() - t);
		for (let i = 1; i <= 8; i++) { await frame(); send("pointermove", x + i * 5, y, 1); }
		send("pointerup", x + 40, y, 0);
		await frames(2);
		return { made: inlineInk.strokes(PATH).filter(q => !had.has(q.id)).map(q => q.id), waited, downTook };
	},
	async several(id: string, count: number, after: number) { const out: any[] = []; for (let i = 0; i < count; i++) out.push(await oi.beside(id, 12 + i * 60, i ? 0 : after)); return out; },
	apart(id: string, others: string[]) {
		const y = shown(id).y;
		return { k: r2(scale()), row: rowAt(y), others: others.map(o => (stroke(o) ? { lower: r2((shown(o).y - y) / scale()), row: rowAt(shown(o).y) } : null)) };
	},
	async heldWhile(n: number) {
		const pane = V().scrollDOM.getBoundingClientRect(), x = pane.left + 700, y = pane.top + 100;
		send("pointermove", x, y, 0); await frame(); send("pointerdown", x, y, 1); await frame(); send("pointermove", x + 5, y, 1);
		const how = await oi.flick(n), lines = oi.now();
		await frames(5);
		const still = oi.now(), down = O().builder !== null || O().router.isStroking;
		send("pointerup", x + 5, y, 0); await frames(2);
		return { how, down, lines, still };
	},
	async widths(to: number) {
		const el = document.querySelector(".markdown-source-view") as HTMLElement, from = el.offsetWidth, out = new Set<number>();
		for (let i = 1; i <= 10; i++) { el.style.width = `${from + (to - from) * i / 10}px`; hand(); V().scrollDOM.scrollTop += 60; await new Promise(r => setTimeout(r, 30)); await frame(); for (const s of inlineInk.strokes(PATH) as any[]) if (s.lineAnchor) out.add(s.lineAnchor.width); }
		return [...out];
	},
	finger(on: boolean) { O().router.assistPointerId = on ? 861 : null; },
	under(id: string, top = false) { const s = stroke(id); return s ? rowAt(shown(id).y - (top ? s.bbox.height / 2 - 1 : 0) * scale()) : null; },
	now(): Record<string, number | null> { return Object.fromEntries((inlineInk.strokes(PATH) as any[]).map(s => [s.id, s.lineAnchor?.line ?? null])); },
	async undo() { V().focus(); const did = undo(V()); await frames(10); return did; },
	async cost(step: number, count: number) {
		const o = O(), v = V() as any, a = o.lineAnchors, took = { measure: 0, tie: 0, paint: 0 }, all: (typeof took)[] = [], s = v.scrollDOM;
		const wrap = (on: any, name: string, into: keyof typeof took) => { const was = on[name]; on[name] = function (...x: unknown[]) { const t = performance.now(); try { return was.apply(this, x); } finally { took[into] += performance.now() - t; } }; return () => { delete on[name]; }; };
		const back = [wrap(v, "measure", "measure"), wrap(a, "anchorMeasured", "tie"), wrap(o, "repaint", "paint")];
		const had = Object.values(oi.now()).filter(l => l !== null).length;
		for (let i = 0; i < count + 30; i++) { if (i < count) { hand(); s.scrollTop += step / o.pinchScaleNow; } await frame(); await new Promise(r => setTimeout(r, 0)); all.push({ ...took }); took.measure = took.tie = took.paint = 0; }
		for (const b of back) b();
		const rest = all.slice(count).map(t => ({ measure: r2(t.measure), tie: r2(t.tie), paint: r2(t.paint) })).filter(t => t.measure + t.tie + t.paint > 1), way = all.splice(0, count);
		all.length = 0; all.push(...way);
		const of = (f: (t: typeof took) => number) => { const l = all.map(f).sort((x, y) => x - y); return { middle: r2(l[l.length >> 1]!), most: r2(l.at(-1)!), over8: l.filter(x => x > 8).length }; };
		return { frames: count, rest, all: of(t => t.measure + t.tie + t.paint), measure: of(t => t.measure), tie: of(t => t.tie), paint: of(t => t.paint), tied: Object.values(oi.now()).filter(l => l !== null).length - had };
	},
});
