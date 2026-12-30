import { StateEffect } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { Modal, Platform, editorInfoField, type TFile } from "obsidian";
import { frontierWithBlocks, blockPlaces, type BlockHit } from "../../src/blocks/BlockHits";
import { liveBlockPage } from "../../src/blocks/BlockInkSession";
import { setInkColorHex } from "../../src/ink/InkColor";
import { inlineInk, instances, setInlineLassoMode } from "../../src/inline/InkOverlay";
import { setEraserWholeStrokes } from "../../src/inline/InkOverlayToolState";
import { markToolPicked, setMouseInk } from "../../src/inline/MouseInk";
import { inner, type BlockUnderInkApi, type Mount } from "./blockUnderInkPage";

const base = (window as unknown as { underInk: BlockUnderInkApi }).underInk;
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const settle = async (n: number): Promise<void> => {
	for (let i = 0; i < n; i++) await frame();
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const round = (v: number): number => Math.round(v * 100) / 100;
const overlay = () => [...instances][0]!;
const view = (): EditorView => overlay().view;
const pathNow = (): string => overlay().filePath()!;

export type Tool = "pen" | "mouse" | "finger" | "eraser" | "lasso";
export interface Stand {
	note: number;
	blocks: number[];
	locked: boolean;
	selected: "nothing" | "note" | "block";
	asks: boolean;
}
export interface Contact {
	bare: boolean | null;
	without: number;
	laidOut: number;
	took: number;
	stood: number[][];
	wet: boolean;
	off: number | null;
	now: Stand;
}

const pageOf = (hit: BlockHit) => liveBlockPage(hit.pageId) ?? hit.pen!.page();
function offFrom(into: number, [x, y]: number[]): number | null {
	const hit = placed()[into]?.hit, first = hit && pageOf(hit).strokes.at(-1)?.points[0], layout = hit?.layout();
	if (!first || !layout) return null;
	const r = hit.wrap.getBoundingClientRect(), k = layout.cam.zoom * (r.width / hit.wrap.offsetWidth);
	return round(Math.hypot(r.left + first.x * k - x!, r.top + first.y * k - y!));
}
const placed = (): { hit: BlockHit; top: number }[] => blockPlaces(view()).sort((a, b) => a.top - b.top);
function stand(): Stand {
	const o = overlay() as unknown as { selection: { isEmpty: boolean }; blockSelectionTag?: unknown }, places = placed();
	return {
		note: inlineInk.strokes(pathNow()).length,
		blocks: places.map((p) => pageOf(p.hit).strokes.length),
		locked: places.length > 0 && pageOf(places[0]!.hit).blockBox?.locked === true,
		selected: o.selection.isEmpty ? "nothing" : o.blockSelectionTag ? "block" : "note",
		asks: !!(Modal as unknown as { open: unknown }).open,
	};
}
function boxes(): number[] {
	const under = [...view().contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent!.startsWith("The words under"));
	return [...view().contentDOM.querySelectorAll(".handwriting-block")].flatMap((el) => { const r = el.getBoundingClientRect(); return [round(r.top), round(r.height)]; }).concat(under ? round(under.getBoundingClientRect().top) : []);
}

let made = 0, waiting: (() => void)[] = [];
new MutationObserver((list) => {
	const news = list.flatMap((m) => [...m.addedNodes]).filter((n) => n instanceof HTMLElement && (n.matches(".handwriting-block") || n.querySelector(".handwriting-block")));
	if (news.length === 0) return;
	made += news.length;
	for (const run of waiting.splice(0)) run();
}).observe(document.body, { childList: true, subtree: true });
const swapped = (): Promise<boolean> => new Promise((r) => {
	waiting.push(() => r(true));
	setTimeout(() => r(false), 5000);
});

let pointer = 900;
async function contact(points: number[][], tool: Tool, seen: () => void = () => {}): Promise<number> {
	const id = ++pointer, held = tool === "eraser" ? 32 : 1;
	const send = (type: string, p: number[], buttons: number): void => {
		(document.elementFromPoint(p[0]!, p[1]!) ?? view().contentDOM).dispatchEvent(
			new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: tool === "mouse" ? "mouse" : tool === "finger" ? "touch" : "pen", pointerId: id, isPrimary: true, clientX: p[0], clientY: p[1], button: type === "pointermove" ? -1 : held === 32 ? 5 : 0, buttons, pressure: buttons ? 0.5 : 0, width: 20, height: 20 })
		);
	};
	if (tool !== "finger") send("pointermove", points[0]!, 0);
	const from = performance.now();
	send("pointerdown", points[0]!, held);
	const took = performance.now() - from;
	seen();
	for (const p of points.slice(1)) {
		send("pointermove", p, held);
		await frame();
		seen();
	}
	send("pointerup", points[points.length - 1]!, 0);
	return round(took);
}
const onBlock = (el: HTMLElement, points: number[][]): number[][] => {
	const left = view().contentDOM.getBoundingClientRect().left, top = el.getBoundingClientRect().top;
	return points.map(([x, y]) => [left + x!, top + y!]);
};
const without = (): number => placed().filter((p) => p.hit.layout() === null).length;
const blockEl = (i: number): HTMLElement => view().contentDOM.querySelectorAll<HTMLElement>(".handwriting-block")[i]!;

export type Cause = "picture" | "renamed" | "from another device" | "shown again in its editor";
export interface Act {
	first?: number[][];
	cause?: Cause;
	at: "swap" | "frame after" | number;
	tool?: Tool;
	points?: number[][];
	into?: number;
	button?: "lock" | "bin";
	hidden?: boolean;
	askInUpdates?: boolean;
}

const asked: { x: number; bare: boolean }[] = [];
const asksInUpdates = ViewPlugin.define((v) => {
	const ask = (): void => {
		const x = frontierWithBlocks({ x: 0, y: 0 }, v, 1, true).x, all = blockPlaces(v);
		if (all.length > 0) asked.push({ x, bare: all.every((p) => p.hit.layout() === null) });
	};
	return { update: ask, docViewUpdate: ask };
});

function rename(to: string): void {
	const file = (view().state.field(editorInfoField) as unknown as { file: TFile }).file, was = file.path;
	inner.disk.files.set(to, view().state.doc.toString());
	inner.disk.files.delete(was);
	inner.known.set(to, file);
	inner.known.delete(was);
	Object.assign(file, { path: to, name: to, basename: to.slice(0, -3) });
	inlineInk.handleRename(was, to);
	inner.plugin.pageIds.handleRename(was, to);
}

const api = {
	async open(o: Partial<Mount> & { files: Record<string, string> }, tablet = false): Promise<Stand> {
		if (tablet) Object.assign(Platform, { isMobileApp: true, isMobile: true, isDesktopApp: false, isTablet: true, isIosApp: true });
		await base.mount({ auto: true, height: 1400, ...o });
		setEraserWholeStrokes(true);
		return stand();
	},
	async openAndWrite(files: Record<string, string>, into: number, points: number[][]): Promise<Contact & { drawn: number }> {
		const there = swapped(), ready = base.mount({ files, auto: true, height: 1400 });
		await there;
		const counted = count(), drawn = placed().length, none = without(), bare = placed()[into]?.hit.layout() === null, took = await contact(onBlock(blockEl(into), points), "pen");
		const laidOut = counted();
		await ready;
		return { drawn, bare, without: none, laidOut, took, stood: [], wet: false, off: null, now: stand() };
	},
	insert: async (line: number): Promise<Stand> => (await base.insert(line), stand()),
	async act(o: Act): Promise<Contact> {
		const tool = o.tool ?? "pen", stood: number[][] = [], see = (): void => void stood.push(boxes());
		if (tool === "mouse") setMouseInk(true);
		if (tool === "finger") Object.assign(Platform, { isIosApp: true, isPhone: true });
		markToolPicked();
		if (o.askInUpdates) view().dispatch({ effects: StateEffect.appendConfig.of(asksInUpdates) });
		setInkColorHex("pen", "#0050c8");
		let up = performance.now(), going = true;
		if (o.first) {
			await contact(onBlock(blockEl(0), o.first), "pen");
			up = performance.now();
			await settle(2);
		}
		if (blockEl(o.into ?? 0).getBoundingClientRect().bottom > innerHeight - 150) {
			blockEl(o.into ?? 0).scrollIntoView({ block: "center" });
			await settle(4);
		}
		const button = o.button && blockEl(o.into ?? 0).querySelector(`.handwriting-block-${o.button}`)!.getBoundingClientRect();
		const watched = (async () => {
			while (going) {
				see();
				await frame();
			}
		})();
		if (typeof o.at === "number") await sleep(up + o.at - performance.now());
		else {
			const there = swapped();
			if (o.cause === "renamed") rename("New name.md");
			if (o.cause === "from another device") {
				const text = view().state.doc.toString(), at = text.indexOf("\n", text.indexOf("A paragraph over")) + 1;
				view().dispatch({ changes: { from: 0, to: text.length, insert: `${text.slice(0, at)}Come from elsewhere.\n${text.slice(at)}` } });
			}
			if (o.cause === "shown again in its editor") view().setState(view().state);
			if (!(await there)) throw new Error("premise: no element was made");
			if (o.at === "frame after") await frame();
		}
		const pane = view().dom.parentElement!, into = o.into ?? 0, at = button ? [[(button.left + button.right) / 2, (button.top + button.bottom) / 2]] : onBlock(blockEl(into), o.points!);
		if (o.hidden) pane.style.display = "none";
		if (tool === "lasso") setInlineLassoMode(true);
		const top = blockEl(into)?.getBoundingClientRect().top ?? 0, counted = count(), hit = placed()[into]?.hit, bare = hit ? hit.layout() === null : null, none = without();
		let wet = false;
		const took = await contact(at, tool, () => {
			if (!o.hidden) see();
			const canvases = blockEl(into)?.querySelectorAll("canvas");
			const line = canvases && canvases.length > 3 ? canvases[3]! : null;
			wet = line !== null && line.width > 0 && line.getContext("2d")!.getImageData(0, 0, line.width, line.height).data.some((v) => v !== 0);
		});
		going = false;
		const laidOut = counted();
		await watched;
		if (o.hidden) pane.style.display = "";
		await settle(30);
		const now = stand(), off = offFrom(into, [at[0]![0]!, at[0]![1]! + (blockEl(into)?.getBoundingClientRect().top ?? 0) - top]);
		if (tool === "lasso") setInlineLassoMode(false);
		return { bare, without: none, laidOut, took, stood, wet, off, now };
	},
	asked: () => asked,
	made: (): number => made,
	async sweep(late: boolean, samples: number): Promise<void> {
		const { hit } = placed()[5]!, own = { layout: hit.layout, layOut: hit.layOut };
		if (late) Object.assign(hit, { layout: () => null, layOut: () => () => {} });
		await contact(onBlock(blockEl(0), Array.from({ length: samples }, (_, i) => [700 + (i % 2) * 6, 40 + (i * 1200) / samples])), "eraser");
		Object.assign(hit, own);
		await settle(30);
	},
	stand,
	zoom: base.zoom,
	undo: async (): Promise<Stand> => (await base.undo(), stand()),
	redo: async (): Promise<Stand> => (await base.redo(), stand()),
	wait: async (ms: number): Promise<Stand> => (await sleep(ms), stand()),
	files: base.files,
	errors: async (): Promise<string[]> => (await base.look()).errors,
};
function count(): () => number {
	let n = 0;
	for (const { hit } of placed()) {
		const h = hit as { layOut?: () => () => void }, was = h.layOut;
		if (was) h.layOut = () => (n++, was());
	}
	return () => n;
}
export type NewBlockTakesPenApi = typeof api;
(window as unknown as { takesPen: NewBlockTakesPenApi }).takesPen = api;
