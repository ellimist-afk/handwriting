import { history } from "@codemirror/commands";
import { EditorState, RangeSetBuilder, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, setInlineTool, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { captureInlineReloadAdmission, inkExternallyReloaded } from "../../src/inline/InkOverlayRegistry";
import { notifyInkChanged } from "../../src/inline/InkEvents";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPenInk } from "../../src/inline/PenInk";
import { setInkColorHex } from "../../src/ink/InkColor";
import { targetAt } from "../../src/inline/InkAttachments";
import { aboveOf, lineKey, newAboveRun } from "../../src/inline/LineAnchor";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { PageStore } from "../../src/persistence/PageStore";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();

const ID = "0a1b2c3d-0000-4000-8000-0000000000cc", PATH = "notes/tied.md", KEY = `.handwriting/${ID}.json`;
const HEAD = "---\ntags: made\n---\n", GAP = "\n".repeat(8);
const NOTE = `${HEAD}wsmall note with a few words on top, long enough to take two rows in a wide pane and no more than two of them in a narrower letter, so that the rows under it stand where they stood when the ink was put on them, and then some more words to fill it.\n${GAP}row 1${GAP}row 2${GAP}row 3\n`;
const OTHER = "---\ntags: made\n---\nAnother note with other words in it, and with a row more than one.\n\nIts second row.\n\nIts last row.\n";
const GROUPS = [
	{ name: "row 1", words: "row 1", rgb: [0, 0, 255], x: 60, y: 150.5, strokes: 4, wrong: [0, 105.5] },
	{ name: "row 1, other ink", words: "row 1", rgb: [0, 160, 200], x: 160, y: 150.5, strokes: 6, wrong: [0, 105.5] },
	{ name: "row 2", words: "row 2", rgb: [255, 0, 255], x: 110, y: 270.5, strokes: 15, wrong: [0, 189.5] },
	{ name: "paragraph", words: "small", rgb: [255, 0, 0], x: 260, y: 0.5, strokes: 5, wrong: [12.29, 0.5] },
];
const PANE = { wide: 1175, high: 1000, letter: 17 }, TITLE = 40, BLOCK = 100;

const adapter = new FakeAdapter(), store = new PageStore({ vault: { adapter } } as never);
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r())), rest = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), r2 = (v: number) => Math.round(v * 100) / 100 + 0;
const painted = async () => { await frame(); await new Promise<void>((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }); };

const hideOf = (s: EditorState): DecorationSet => { const b = new RangeSetBuilder<Decoration>(); if (s.doc.sliceString(0, 3) === "---") b.add(0, HEAD.length - 1, Decoration.replace({ block: true })); return b.finish(); };
const hideField = StateField.define<DecorationSet>({ create: hideOf, update: (d, tr) => (tr.docChanged ? hideOf(tr.state) : d), provide: (f) => EditorView.decorations.from(f) });
const info: any = { app: { commands: { executeCommandById: () => false }, vault: { getConfig: (k: string) => (k === "readableLineLength" ? false : undefined) } }, file: { path: PATH }, editor: {} };
const stateOf = (doc: string) => EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, hideField, editorInfoField.init(() => info), inkOverlayExtension() as any,
	EditorView.theme({ "&": { width: "100%", height: `${PANE.high}px` }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: `${PANE.letter}px`, lineHeight: "1.5" } })] });

let view: EditorView, host: HTMLElement;
function pane(doc: string): void {
	host = document.body.appendChild(document.createElement("div"));
	host.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview show-properties";
	host.style.cssText = `position:absolute;left:20px;top:20px;width:${PANE.wide}px;height:${PANE.high}px;overflow:hidden`;
	view = new EditorView({ parent: host, state: stateOf(doc) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM);
	for (const high of [TITLE, BLOCK]) sizer.appendChild(document.createElement("div")).style.cssText = `height:${high}px;flex:none`;
	sizer.appendChild(container); container.appendChild(view.contentDOM);
}
function wordsAt(words: string): { left: number; top: number } | null {
	const texts = document.createTreeWalker(view.contentDOM, NodeFilter.SHOW_TEXT);
	for (let text = texts.nextNode(); text; text = texts.nextNode()) {
		const at = text.textContent!.indexOf(words);
		if (at < 0) continue;
		const r = document.createRange(); r.setStart(text, at); r.setEnd(text, at + words.length);
		return r.getClientRects()[0] ?? null;
	}
	return null;
}

function ownPlaces(): { x: number; y: number }[] {
	const k = PANE.letter / 10, rows = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
	return GROUPS.map((g) => {
		const w = wordsAt(g.words)!, row = rows.find((el) => el.textContent!.includes(g.words))!.getBoundingClientRect();
		return { x: (w.left - row.left) / k, y: Math.floor(g.y) + (w.top - row.top) / k };
	});
}
function inkFile(letter: number, wide: number, wrong: boolean): string {
	const s = letter / 10, strokes: object[] = [], attachments: object[] = [], texts = NOTE.split("\n"), keyOf = (line: number) => lineKey(texts[line - 1]!);
	const topOf = (line: number, row: number) => (line <= 4 ? 0 : (line - 3) * row), lineAt = (y: number, row: number) => texts.reduce((is, _, i) => (i >= 3 && topOf(i + 1, row) <= y ? i + 1 : is), 4);
	GROUPS.forEach((g, i) => {
		const id = `att-${i}`, refY = r2(letter === 10 ? g.y : (g.y + 0.09) * s), y = refY + 8 * s, moved = wrong && g.name !== "row 2", from = NOTE.indexOf(g.words), by = g.wrong[1]!, k = PANE.letter / 10, ids: string[] = [];
		for (let n = 1; n <= g.strokes; n++) {
			const r = (1.5 + (4.5 * n) / g.strokes) * s, top = y - r - 1, line = moved ? lineAt((top + by) * k, 15 * k) : lineAt(top / s, 15), pts: number[] = [];
			for (let j = 0; j <= 24; j++) pts.push(r2(g.x * s + r * Math.cos((j * Math.PI) / 12)), r2(y + r * Math.sin((j * Math.PI) / 12)), 0.5, j * 8);
			ids.push(`s-${i}-${n}`);
			strokes.push({ id: `s-${i}-${n}`, tool: "pen", color: `#${g.rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`, width: 2, createdAt: 1, pts, lineAnchor: { line, top: r2(moved ? topOf(line, 15) - by : topOf(line, 15) * s), y: r2(top), key: keyOf(line),
				width: moved ? PANE.wide : wide, fontPx: moved ? PANE.letter : letter, above: aboveOf(newAboveRun(), line, keyOf) } });
		}
		attachments.push({ v: 1, id, strokeIds: ids, target: targetAt(NOTE, from, from + g.words.length, "range"), ref: { x: 0, y: refY }, layout: { width: wide, font: letter }, probe: { id: ids[0], x: r2((g.x + 1.5 + 4.5 / g.strokes) * s), y: r2(y) }, ...(wrong ? { shown: { dx: g.wrong[0], dy: by } } : {}) });
	});
	return JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", fontRefPx: letter, columnRefPx: wide, strokes, textBoxes: [], images: [], attachments });
}

function patches(rgb: number[], left: number, right: number): { x: number; y: number }[] {
	const rows = new Map<number, { n: number; x: number }>(), p = host.getBoundingClientRect(), out: { x: number; y: number }[] = [];
	for (const c of host.querySelectorAll("canvas")) {
		const r = c.getBoundingClientRect(), st = getComputedStyle(c);
		if (!c.width || !c.height || !r.width || !r.height || st.display === "none" || st.visibility === "hidden" || st.opacity === "0") continue;
		const kx = c.width / r.width, ky = c.height / r.height, x0 = Math.max(0, Math.floor((left - r.left) * kx)), x1 = Math.min(c.width, Math.ceil((right - r.left) * kx)), y0 = Math.max(0, Math.floor((p.top - r.top) * ky)), y1 = Math.min(c.height, Math.ceil((p.bottom - r.top) * ky)), w = x1 - x0;
		if (w <= 0 || y1 <= y0) continue;
		const d = c.getContext("2d")!.getImageData(x0, y0, w, y1 - y0).data;
		for (let i = 3; i < d.length; i += 4) {
			if (d[i]! < 128 || Math.abs(d[i - 3]! - rgb[0]!) + Math.abs(d[i - 2]! - rgb[1]!) + Math.abs(d[i - 1]! - rgb[2]!) > 90) continue;
			const n = (i - 3) / 4, y = Math.round(r.top + (y0 + Math.floor(n / w)) / ky), row = rows.get(y) ?? { n: 0, x: 0 };
			row.n++; row.x += r.left + (x0 + (n % w)) / kx; rows.set(y, row);
		}
	}
	let is: { from: number; to: number; n: number; x: number } | null = null;
	const ends = () => { if (is) out.push({ x: is.x / is.n, y: (is.from + is.to) / 2 }); };
	for (const y of [...rows.keys()].sort((a, b) => a - b)) {
		const row = rows.get(y)!;
		if (!is || y - is.to > 5) { ends(); is = { from: y, to: y, n: 0, x: 0 }; }
		is.to = y; is.n += row.n; is.x += row.x;
	}
	ends();
	return out;
}
const picture = (letter: number): string[] => GROUPS.map((g) => {
	const w = wordsAt(g.words), k = PANE.letter / 10;
	if (!w) return "";
	const x = w.left + g.x * k, y = w.top + 8 * k;
	return patches(g.rgb, x - 16 * k, x + 16 * k).map((p) => (Math.abs(p.x - x) <= 3 && Math.abs(p.y - y) <= 3 ? "right" : `${Math.round(p.x - x)} right of it, ${Math.round(p.y - y)} under it`)).join(" and ");
});

export interface Opens {
	canvas: boolean;
	ink: "before the text" | "behind the first picture" | "under the pen" | number;
	letter?: number;
	wide?: number;
	wrong?: boolean;
	files?: number[];
	pens?: [at: number, long: number, where: "far" | "tap" | "stroke"][];
	stood?: [what: "nothing" | "another note", ms: number];
	looks: number;
}
export interface Told { pictures: number; wrong: string[]; right: number | null; last: string[]; there: number; taken: number[]; strokes: number; lift: number; was: string; file: string; own: { x: number; y: number }[] }

(window as any).tied = {
	async open(o: Opens): Promise<Told> {
		const letter = o.letter ?? 10, taken: number[] = [];
		let was = inkFile(letter, o.wide ?? 1084, !!o.wrong);
		adapter.externalWrite(KEY, was);
		setPenInk(true); setScrollExpansionEnabled(o.canvas); setRegularNoteZoomEnabled(true); setInlineTool("pen"); setInkColorHex("pen", "#008000"); setAutoAttach(true);
		let zero = performance.now(), there = NaN, read = (): void => {}, come = (): void => {};
		const ready = new Promise<void>((r) => { read = r; }), came = new Promise<void>((r) => { come = r; });
		if (o.ink === "before the text") read();
		inlineInk.attachHost({ readPageId: (path: string) => (path === PATH ? ID : null), claimId: async () => ({ pageId: ID }), loadSidecar: async (id: string) => { await ready; const page = await store.load(id); if (Number.isNaN(there)) there = performance.now(); come(); return page; },
			scheduleSidecar: (id: string, page: any) => store.schedule(id, page), scheduleSidecarNow: (id: string, page: any) => store.saveNow(id, page), hasQueuedWrite: (id: string) => store.hasQueuedWrite(id), sidecarStamp: (id: string) => (store as any).knownHash.get(id), noteText: async () => (view.state.doc.length ? view.state.doc.toString() : NOTE), notify: () => {},
			prepareExternalAdoption: (id: string, page: any) => (store as any).prepareExternalAdoption(id, page), acceptExternalAdoption: (prepared: any) => (store as any).acceptExternalAdoption(prepared) } as any);
		const [what, ms] = o.stood ?? ["nothing", o.ink === "before the text" ? 200 : 30];
		if (what === "another note") info.file = { path: "notes/other.md" };
		pane(what === "another note" ? OTHER : "");
		await rest(ms);
		info.file = { path: PATH };
		zero = performance.now();
		view.setState(stateOf(NOTE));
		const since = () => Math.round(performance.now() - zero), seen: { ms: number; is: string[] }[] = [];
		let looking = true;
		void (async () => { while (looking) { await painted(); if (looking) seen.push({ ms: since(), is: picture(letter) }); } })();
		if (o.ink === "behind the first picture") void painted().then(read); else if (typeof o.ink === "number") setTimeout(read, o.ink);
		if (o.ink !== "under the pen") await came;
		await painted();
		for (const px of o.files ?? []) {
			await rest(500);
			was = inkFile(px, Math.round((PANE.wide * px) / PANE.letter), false);
			adapter.externalWrite(KEY, was);
			for (let n = 0; n < 40; n++) {
				const may = captureInlineReloadAdmission(PATH), took = await inlineInk.adoptExternal(PATH, () => !!may && may() && !store.hasQueuedWrite(ID));
				if (took.outcome !== "adopted") { await rest(250); continue; }
				inkExternallyReloaded(PATH, took.changed);
				if (took.changed) notifyInkChanged(PATH);
				taken.push(since());
				break;
			}
		}
		const clock = performance.now();
		let strokes = 0, lift = NaN;
		for (const [at, long, where] of o.pens ?? []) {
			await rest(Math.max(0, at - (performance.now() - clock)));
			const c = view.contentDOM.getBoundingClientRect(), x = c.left + { far: 100, tap: 30, stroke: 10 }[where], y = where === "far" ? host.getBoundingClientRect().top + 900 : c.top + (where === "tap" ? 318 : 293), wide = where === "tap" ? 4 : 120, from = performance.now();
			const send = (type: string, dx: number, dy: number, buttons: number) => (document.elementFromPoint(x + dx, y) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: x + dx, clientY: y + dy, buttons, button: type === "pointermove" ? -1 : 0, pressure: buttons ? 0.5 : 0 }));
			send("pointermove", 0, 0, 0); send("pointerdown", 0, 0, 1);
			if (strokes++ === 0 && o.ink === "under the pen") setTimeout(read, 50);
			let sent = 0;
			while (performance.now() - from < long) { await frame(); for (const due = Math.min(1, (performance.now() - from) / long) * (long / 7); sent < due; sent++) send("pointermove", (wide * sent * 7) / long, where === "tap" ? 0 : 5 * Math.sin(sent / 6), 1); }
			send("pointerup", wide, 0, 0);
			if (Number.isNaN(lift)) lift = since();
		}
		await rest(o.looks);
		looking = false;
		const own = ownPlaces();
		const button = document.body.appendChild(document.createElement("button"));
		button.style.cssText = `position:absolute;left:${PANE.wide + 25}px;top:0;width:20px;height:16px`;
		for (const type of ["pointerdown", "pointerup"]) button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "mouse", pointerId: 1, isPrimary: true, clientX: PANE.wide + 30, clientY: 8, buttons: type === "pointerdown" ? 1 : 0 }));
		await rest(50);
		view.destroy();
		await (store as any).flush(); await rest(200);
		const wrong = new Map<string, [number, number]>();
		for (const p of seen) p.is.forEach((is, i) => { if (is && is !== "right") { const key = `${GROUPS[i]!.name}: ${is}`; wrong.set(key, [wrong.get(key)?.[0] ?? p.ms, p.ms]); } });
		return { pictures: seen.length, wrong: [...wrong].map(([key, [a, b]]) => `${key}, ${a} to ${b} ms`), right: seen.find((p) => p.is.every((is) => is === "right"))?.ms ?? null, last: seen.at(-1)!.is, there: Math.round(there - zero), taken, strokes, lift, was, file: adapter.files.get(KEY)!, own };
	},
};
