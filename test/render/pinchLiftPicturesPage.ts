import { EditorView } from "@codemirror/view";
import "./pinchRestsAt100Page";

const oi = (window as any).oi, V = (): EditorView => EditorView.findFromDOM(document.querySelector(".cm-editor")!)!;
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;

function picture(lines: number[], at: number) {
	const p = V().scrollDOM.getBoundingClientRect(), k = oi.zoomNow() as number;
	const rows = (Array.from(V().contentDOM.children) as HTMLElement[]).filter(e => e.classList.contains("cm-line")).map(e => ({ el: e, n: V().state.doc.lineAt(V().posAtDOM(e)).number, b: e.getBoundingClientRect() })).filter(r => r.b.bottom > p.top && r.b.top < p.bottom).sort((a, b) => a.b.top - b.b.top);
	let white = 0, down = p.top;
	for (const { b } of rows) { white += Math.max(0, b.top - down); down = Math.max(down, b.bottom); }
	white += Math.max(0, p.bottom - down);
	const range = document.createRange(); if (rows.length) range.selectNodeContents(rows[0]!.el);
	const words = rows.length ? range.getBoundingClientRect().left : NaN, left = words + at * k;
	const inked: { top: number; foot: number; left: number }[] = [], layers: string[] = [];
	for (const c of Array.from(document.querySelectorAll("canvas"))) {
		const b = c.getBoundingClientRect();
		if (!c.width || !c.height || !c.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
		const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, unit = b.height / c.height, across = b.width / c.width;
		const from = Math.max(0, Math.ceil((p.left - b.left) / across)), to = Math.min(c.width, Math.floor((p.right - b.left) / across));
		let painted = 0;
		for (let y = 0; y < c.height; y++) {
			let n = 0, first = 0;
			for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i + 3]! > 90 && d[i]! > 150 && d[i + 2]! < 90) { painted++; if (x >= from && x < to) { if (!n) first = x; n++; } } }
			if (n * across >= 20) inked.push({ top: b.top + y * unit, foot: b.top + (y + 1) * unit, left: b.left + first * across });
		}
		layers.push(`${Math.round(b.left - p.left)}:${Math.round(b.width)}:${painted}`);
	}
	inked.sort((a, b) => a.top - b.top);
	const strokes: typeof inked = [];
	for (const r of inked) { const last = strokes.at(-1); if (last && r.top - last.foot <= 1.5) { last.foot = Math.max(last.foot, r.foot); last.left = Math.min(last.left, r.left); } else strokes.push({ ...r }); }
	const seen = strokes.map(s => ({ y: (s.top + s.foot) / 2, left: s.left })).filter(s => s.y > p.top + 6 && s.y < p.bottom - 6);
	const want = left > p.left + 5 && left + 40 * k < p.right - 5 ? rows.filter(r => lines.includes(r.n)).map(r => r.b.top + 8 * k).filter(y => y > p.top + 6 && y < p.bottom - 6) : [];
	const off = seen.length && want.length ? Math.max(...seen.map(s => Math.min(...want.map(w => Math.abs(w - s.y))))) : 0, beside = seen.map(s => s.left - left).reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
	return { k: r2(k * 100), white: r2(white), strokes: seen.length, want: want.length, off: r2(off), beside: r2(beside), words: r2(words - p.left), layers: layers.join(" ") };
}

Object.assign(oi, {
	pictureNow(lines: number[], at: number) { return picture(lines, at); },
	async pictures(lines: number[], at: number, to: number, x: number, y: number) {
		const out: (ReturnType<typeof picture> & { live: boolean; ms: number })[] = [], channel = new MessageChannel();
		let on = true;
		channel.port1.onmessage = () => { if (on) { const ms = performance.now(); out.push({ ...picture(lines, at), live: oi.fingersDown(), ms }); } };
		const next = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(next); };
		requestAnimationFrame(next);
		await oi.lifts(to, x, y, 500);
		on = false;
		await new Promise(r => setTimeout(r, 2000));
		const last = out.reduce((l, p, i) => (p.live ? i : l), 0), start = out[last]?.ms ?? 0;
		return [...out.slice(Math.max(0, last - 2), last + 26), { ...picture(lines, at), live: false, ms: performance.now() }].map(p => ({ ...p, ms: Math.round(p.ms - start) }));
	},
});
