import { expect, vi } from "vitest";
import { EditorState, RangeSet, StateEffect, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, redoDepth, undoDepth } from "@codemirror/commands";
import { TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import Plugin from "../main";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore, contentStamp } from "../persistence/PageStore";
import { listForks, resetForks, FORK_COPY_PLACEHOLDER } from "../persistence/ForkResolution";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inkToSvgSliced, readSvgCopyMarker } from "../ink/SvgExport";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { inkEffect, inkHistorySupport, type InkRevealSource } from "../inline/InkHistory";
import { LineAnchors } from "../inline/LineAnchor";
import { blockLassoUp } from "../inline/InkOverlayBlockLasso";
import { SelectionModel } from "../objects/SelectionModel";
import { BlockSvgWriter, blockPictureFrame } from "./BlockSvgWriter";
import { blockSvgHost, blockEmbedHost, writeBlockPicturesOnSaves } from "./BlockSvgWiring";
import { blockEmbedExtension, BlockInkWidget } from "./BlockEmbedExtension";
import { drawn, noteLanguage } from "./blockEmbedDrawRig.test.util";
import { setBlockSaves, liveBlockPage, blockContactDown } from "./BlockInkSession";
import { blockAt, blockHitFor } from "./BlockHits";
import { BlockPenContact } from "./BlockPenContact";
import { BlockLassoContact } from "./BlockLassoContact";
import { ui } from "./blockDirectWriteDialog.test.util";

export { ui };

export const owner = "11111111-2222-4333-8444-555555555555";
export const blockId = owner + ".block1";
export const note = "Deck.md";
export const picture = "Deck.block1.svg";
const stem = ".handwriting/" + blockId;
export const liveFile = stem + ".json";
export const otherFile = stem + ".conflict-123.json";
export const noteFile = ".handwriting/" + owner + ".json";
export const noteOtherFile = ".handwriting/" + owner + ".conflict-123.json";
export const doc = ["---", "handwriting-page-id: " + owner, "---", "Body", "", "![[" + picture + "]]", ""].join("\n");
export const start = 1_000_000_000_000;
export const dark = "#222222", red = "#ba3d18", blue = "#1565c0";

export function line(name: string, x: number, y: number, color: string): InkStroke {
	const s = strokeFrom(name, [{ x, y }, { x: x + 30, y: y + 11 }, { x: x + 63, y: y - 3 }]);
	const points = s.points.map((p, i) => ({ ...p, pressure: [0.35, 0.85, 0.55][i]! }));
	return { ...s, points, color, width: 2.2, bbox: computeBBox(points, 4.4) };
}

export function blockFile(strokes: InkStroke[], height = 120): string {
	const p = emptyPage(blockId);
	p.surface = "block";
	p.blockBox = { width: 800, height };
	p.strokes = strokes;
	return serializePage(p);
}

export const pageOf = (text: string): PageData => parsePage(text, blockId).data;

export function records(text: string): string[] {
	return (JSON.parse(text) as { strokes: unknown[] }).strokes.map((x) => {
		const bytes = JSON.stringify(x);
		expect(text.includes(bytes), "the stroke record is in the file word for word").toBe(true);
		return bytes;
	});
}

export const namesIn = (text: string): string[] => (JSON.parse(text) as { strokes: Array<{ id: string }> }).strokes.map((x) => x.id);
const idsOf = (p?: PageData): string[] | null => p?.strokes.map((s) => s.id) ?? null;

export async function pictureOf(text: string): Promise<string> {
	const p = pageOf(text);
	return (await inkToSvgSliced(p.strokes, { pageId: blockId, stamp: contentStamp(text) }, async () => true, 4, () => 0, blockPictureFrame(p)!))!;
}

export type Files = Map<string, string>;

export class Disk extends FakeAdapter {
	constructor(files: Files) {
		super();
		this.refuseRenameOntoFile = true;
		for (const [path, s] of files) {
			this.externalWrite(path, s);
			if (path.includes("/")) this.dirs.add(path.slice(0, path.lastIndexOf("/")));
		}
	}
	async list(folder: string): Promise<{ files: string[]; folders: string[] }> {
		const inside = (p: string) => p.includes("/") && p.slice(0, p.lastIndexOf("/")) === folder;
		return { files: [...this.files.keys()].filter(inside), folders: [...this.dirs].filter(inside) };
	}
}

function div(): unknown {
	const layers: unknown[] = [];
	const wrap = {
		style: {} as Record<string, string>,
		isConnected: true,
		layers,
		setCssStyles(style: Record<string, string>) {
			Object.assign(this.style, style);
		},
		get clientWidth() {
			return 800 + Number(/\+ ([\d.]+)px/.exec(this.style.width ?? "")?.[1] ?? 0);
		},
		getBoundingClientRect() {
			const left = parseFloat(this.style.left ?? "") || 0, width = this.clientWidth, height = parseFloat(this.style.height ?? "") || 0;
			return { left, right: left + width, top: 0, bottom: height, width, height };
		},
		createEl(tag: string) {
			const layer: any = {
				style: {}, isConnected: true, paint: [] as string[], setCssStyles: this.setCssStyles,
				classList: { toggle() {} }, setAttribute() {}, addEventListener() {},
				getBoundingClientRect() {
					const left = parseFloat(layer.style.left) || 0;
					return { left, top: 4, right: left + 32, bottom: 36 };
				},
			};
			const ctx: any = new Proxy({
				canvas: layer, getContextAttributes: () => ({ desynchronized: false }),
				clearRect() { layer.paint = []; }, fill() { layer.paint.push(ctx.fillStyle); }, stroke() { layer.paint.push(ctx.strokeStyle); },
			}, { get: (o: any, k) => (k in o ? o[k] : () => {}) });
			layer.getContext = () => ctx;
			if (tag === "canvas") layers.push(layer);
			return layer;
		},
		addEventListener() {},
	};
	return wrap;
}

function pane(ext: ReturnType<typeof blockEmbedExtension>) {
	let reader: any, widget: BlockInkWidget | undefined, wrap: any;
	const steps: Array<{ action: string; type: string; pageId?: string; path: string }> = [];
	const scrollDOM = {
		scrollLeft: 0, scrollTop: 0, offsetWidth: 800, clientLeft: 0, clientTop: 0, clientWidth: 800, clientHeight: 500,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
	};
	const source: InkRevealSource = {
		surface: { camera: { snapshot: { x: 0, y: 0, zoom: 1 } }, lastSyncRectLeft: 0, lastSyncRectTop: 0, cssScale: 1 },
		strokes: (p) => inlineInk.strokes(p),
	};
	const scroll = StateEffect.define<number>();
	const overlay = Object.create(InkOverlayPlugin.prototype);
	const v: any = {
		state: EditorState.create({ doc, extensions: [editorInfoField, editorLivePreviewField, noteLanguage(), ext, history(), inkHistorySupport(() => source)] }),
		scrollDOM, scrollSnapshot: () => scroll.of(1),
		viewport: { from: 0, to: doc.length }, hasFocus: true, defaultLineHeight: 24,
		contentDOM: { getBoundingClientRect: () => ({ left: 0, right: 800, width: 800 }), querySelectorAll: () => [] },
		dom: { ownerDocument: { defaultView: window } },
		requestMeasure(m: any) {
			if (m?.read) m.write?.(m.read(v), v);
		},
		dispatch(input: any) {
			const tr = input instanceof Transaction ? input : v.state.update(input);
			const startState = v.state;
			v.state = tr.state;
			const update = { view: v, startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged };
			for (const e of tr.effects) {
				if (!e.is(inkEffect)) continue;
				const action = tr.isUserEvent("undo") ? "undo" : tr.isUserEvent("redo") ? "redo" : "edit";
				steps.push({ action, type: e.value.type, pageId: e.value.pageId, path: e.value.path });
			}
			overlay.updateInner(update);
			reader.update(update);
			sync();
			for (const listener of v.state.facet(EditorView.updateListener)) listener(update);
		},
	};
	Object.assign(overlay, {
		view: v, filePath: () => note, selection: new SelectionModel(), cssScale: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		lineAnchorState: new LineAnchors(() => null), scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
		refreshStrip() {}, retakeLineAnchors() {}, ownsMarkdownEditorRoot: () => false,
	});
	Object.defineProperty(overlay, "winRef", { value: globalThis });
	function unmount(): void {
		if (!widget) return;
		widget.destroy(wrap);
		wrap.isConnected = false;
		widget = undefined;
		wrap = undefined;
	}
	function sync(): void {
		let next: BlockInkWidget | undefined;
		const sets = v.state.facet(EditorView.decorations).map((s: any) => (typeof s === "function" ? s(v) : s));
		RangeSet.spans(sets, 0, doc.length, {
			span() {},
			point(_a: number, _b: number, d: any) {
				if (d.widget instanceof BlockInkWidget) next = d.widget;
			},
		});
		if (!next) return unmount();
		const wanted = next as BlockInkWidget;
		if (widget && widget.eq(wanted)) return;
		if (!widget || !wanted.updateDOM(wrap, v)) {
			unmount();
			wrap = wanted.toDOM(v);
		}
		widget = wanted;
	}
	reader = (ext as any).create(v);
	sync();
	function screen() {
		const hit = blockHitFor(v, blockId);
		const p = hit?.pen?.page();
		return {
			drawn: drawn(v.state).length, hit: !!hit, ids: idsOf(p), records: p ? records(serializePage(p)) : null,
			painted: [...(wrap?.layers[2]?.paint ?? [])] as string[],
		};
	}
	const tip = Object.assign(Object.create(InkOverlayPlugin.prototype), {
		view: v, filePath: () => note, cssScale: 1, pinchScaleNow: 1, canvasMode: false, viewportGeneration: 0,
		dpr: 1, fontZoom: 1, mode: "ink", selection: new SelectionModel(), router: null,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		frame: { begin() {}, end() {} }, syncCamera() {}, concealPenCursor() {}, releaseHeldFontRef() {},
		retryCanvasOffReset() {}, resumeStrandedPan() {}, replayDeferredResize() {},
	});
	const sample = (x: number, y: number, p: number) => ({ x, y, pressure: p, timestamp: Date.now() - start, tiltX: 0, tiltY: 0 });
	const event = (x: number, y: number, up = false) => ({ type: up ? "pointerup" : "pointerdown", pointerType: "pen", clientX: x, clientY: y, buttons: up ? 0 : 1, button: 0 });
	const pen = {
		down(): boolean {
			const s = sample(362, 58, 0.5);
			expect(ui.open, "no dialog is open over the block").toBe(false);
			expect(blockAt(v, s.x, s.y)?.pageId, "the pen-down is on the block").toBe(blockId);
			tip.penDown(s, event(s.x, s.y));
			return tip.blockContact instanceof BlockPenContact && blockContactDown(blockId);
		},
		get inBlock(): boolean {
			return tip.blockContact instanceof BlockPenContact;
		},
		async moves(): Promise<void> {
			for (const [x, y, p] of [[380, 64, 0.65], [408, 78, 0.82], [429, 62, 0.4]] as const) {
				await vi.advanceTimersByTimeAsync(9);
				tip.penRaw([sample(x, y, p)], { ...event(x, y), type: "pointermove" });
			}
			await vi.advanceTimersByTimeAsync(5);
		},
		up(): string | null {
			const before = steps.length;
			tip.penUp(event(429, 62, true));
			expect(blockContactDown(blockId)).toBe(false);
			const added = steps.slice(before);
			if (added.length === 0) return null;
			expect(added).toEqual([{ action: "edit", type: "add", pageId: blockId, path: blockId }]);
			return lastAdded;
		},
		wet: () => [...(wrap?.layers[3]?.paint ?? [])] as string[],
	};
	let lastAdded: string | null = null;
	const dispatch = v.dispatch;
	v.dispatch = (input: any) => {
		const tr = input instanceof Transaction ? input : v.state.update(input);
		for (const e of tr.effects) {
			if (e.is(inkEffect) && e.value.type === "add" && e.value.pageId === blockId && !tr.isUserEvent("undo") && !tr.isUserEvent("redo")) {
				lastAdded = records(blockFile(e.value.strokes))[0]!;
			}
		}
		dispatch(tr);
	};
	function loop(): { counted: boolean; chosen: string[] } {
		const hit = blockHitFor(v, blockId)!;
		const r = hit.wrap.getBoundingClientRect(), z = hit.layout()!.cam.zoom;
		const at = (x: number, y: number) => ({ x: r.left + x * z, y: r.top + y * z, pressure: 0.5, timestamp: Date.now() - start, tiltX: 0, tiltY: 0 });
		const first = at(55, 10);
		const contact = BlockLassoContact.loop(hit, first, { clientX: first.x, clientY: first.y }, 1);
		expect(contact, "the pen-down is the block's").not.toBeNull();
		const counted = blockContactDown(blockId);
		contact!.move([at(160, 10), at(160, 55), at(55, 55), at(55, 10)]);
		blockLassoUp(overlay, contact!, { type: "pointerup" } as PointerEvent);
		expect(blockContactDown(blockId)).toBe(false);
		return { counted, chosen: [...overlay.selection.strokeIds] };
	}
	function blockPoint(x: number, y: number) {
		const hit = blockHitFor(v, blockId)!;
		const r = hit.wrap.getBoundingClientRect(), z = hit.layout()!.cam.zoom;
		const s = { x: r.left + x * z, y: r.top + y * z, pressure: 0.5, timestamp: Date.now() - start, tiltX: 0, tiltY: 0 };
		return { hit, s, ev: { clientX: s.x, clientY: s.y, pointerType: "pen" } };
	}
	function eraser(points: Array<[number, number]>) {
		const first = blockPoint(...points[0]!);
		const contact = BlockPenContact.start(first.hit, first.s, first.ev, 1, true);
		expect(contact, "the eraser's pen-down is the block's").not.toBeNull();
		expect(blockContactDown(blockId), "the eraser is down in the block").toBe(true);
		contact!.move(points.map(([x, y]) => blockPoint(x, y).s));
		return {
			lift(): boolean {
				const op = contact!.lift();
				if (op) overlay.dispatchInk(op);
				expect(blockContactDown(blockId)).toBe(false);
				return !!op;
			},
		};
	}
	function grab(x: number, y: number, dx: number, dy: number) {
		const ids = new Set<string>(overlay.selection.strokeIds);
		expect(ids.size, "strokes are chosen").toBeGreaterThan(0);
		const first = blockPoint(x, y);
		const contact = BlockLassoContact.grab(first.hit, first.s, blockPoint(0, 0).s, 1, ids, false);
		expect(contact, "the grab is the block's").not.toBeNull();
		expect(blockContactDown(blockId), "the grab is down in the block").toBe(true);
		contact!.move([blockPoint(x + dx / 2, y + dy / 2).s, blockPoint(x + dx, y + dy).s]);
		return {
			lift(): void {
				const before = steps.length;
				blockLassoUp(overlay, contact!, { type: "pointerup" } as PointerEvent);
				expect(blockContactDown(blockId)).toBe(false);
				expect(steps.slice(before).map((s) => s.type), "the move is one step").toEqual(["move"]);
			},
		};
	}
	function recolour(name: string): void {
		expect(loop().chosen).toEqual([name]);
		expect(overlay.recolourInk(overlay.selection.strokeIds, "pen", red)).toBe(true);
	}
	return {
		v, steps, screen, pen, loop, recolour, eraser, grab,
		tip: tip as InkOverlayPlugin,
		overlay: overlay as InkOverlayPlugin,
		depth: () => ({ undo: undoDepth(v.state), redo: redoDepth(v.state) }),
		close(): void {
			overlay.blockSelectionTag?.unwatch();
			unmount();
			reader.destroy();
		},
	};
}

export type Pane = ReturnType<typeof pane>;

async function openNote(store: PageStore): Promise<void> {
	inlineInk.attachHost({
		readPageId: (p: string) => (p === note ? owner : null),
		claimId: async () => ({ pageId: owner }),
		loadSidecar: (pageId: string) => store.load(pageId),
		scheduleSidecar: (pageId: string, page: PageData) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId: string, page: PageData) => store.saveNow(pageId, page),
		prepareExternalAdoption: async () => ({ kind: "failed" }) as never,
		acceptExternalAdoption() {},
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(note);
}

let pictureWaits: Set<unknown>;

const open = new Set<{ close(): void }>();

export interface Device {
	load(key: string): unknown;
	save(key: string, value: unknown): void;
	idsKnown?: boolean;
}

export async function mount(files: Files, panes = 1, device?: Device) {
	const disk = new Disk(files);
	const file = (ui.file = Object.assign(new TFile(), { path: note, name: note, basename: "Deck", extension: "md" }));
	const pic = Object.assign(new TFile(), { path: picture, name: picture, basename: "Deck.block1", extension: "svg" });
	const lookup = (p: string) => (p === note ? file : p === picture ? pic : null);
	const cache = { frontmatter: { "handwriting-page-id": owner }, embeds: [{ link: picture }] };
	const listeners = new Set<{ event: string; fn: (f: TFile) => void }>();
	const late = { metadata: false, misses: 0 };
	const slow = { armed: false, waiting: null as (() => void) | null, started: 0, finished: 0 };
	const metadata = (path: string) => {
		if (path !== note) return null;
		if (late.metadata) {
			late.misses++;
			return null;
		}
		return cache;
	};
	const app = {
		vault: {
			adapter: disk, getFileByPath: lookup, getAbstractFileByPath: lookup, getMarkdownFiles: () => [file],
			read: (f: TFile) => disk.read(f.path), cachedRead: (f: TFile) => disk.read(f.path),
			getResourcePath: (f: TFile) => f.path + "?" + disk.mtimes.get(f.path),
			async modify(f: TFile, data: string) {
				expect(disk.files.has(f.path)).toBe(true);
				if (f.path === picture) {
					slow.started++;
					if (slow.armed) {
						slow.armed = false;
						await new Promise<void>((go) => (slow.waiting = go));
					}
				}
				await disk.write(f.path, data);
				if (f.path === picture) slow.finished++;
				for (const sub of listeners) if (sub.event === "modify") sub.fn(f);
			},
			async create(p: string, data: string) {
				expect(disk.files.has(p)).toBe(false);
				await disk.write(p, data);
			},
			on(event: string, fn: (f: TFile) => void) {
				const ref = { event, fn };
				listeners.add(ref);
				return ref;
			},
			offref(ref: { event: string; fn: (f: TFile) => void }) {
				listeners.delete(ref);
			},
		},
		metadataCache: { getFileCache: (f: TFile) => metadata(f.path), getCache: metadata, getFirstLinkpathDest: (link: string) => (link === picture ? pic : null) },
		loadLocalStorage: (key: string) => device?.load(key) ?? null, saveLocalStorage: (key: string, value: unknown) => device?.save(key, value), workspace: { getActiveFile: () => file }, fileManager: { getNewFileParent: () => ({ path: "" }) },
	};
	let store = new PageStore(app as never);
	if (!device) await openNote(store);
	const pageIds = new PageIdIndex();
	if (device?.idsKnown !== false) pageIds.register(note, owner);
	const commands = new Map<string, { callback(): void }>(), disposers: Array<() => void> = [];
	const plugin = Object.assign(Object.create(Plugin.prototype), {
		app, store, pageIds, pageIdWatchReady: device?.idsKnown !== false, installId: () => "rig",
		settings: { pageOwners: { [owner]: note }, partDoneFollows: {}, colorSizeCommands: false, inkFolder: ".handwriting" },
		notePathFor: (key: string) => pageIds.owner(key) ?? null,
		pendingRecycle: new Map(), declaimTimers: new Map(), resolvingDuplicates: new Set(),
		pdfStore: { generation: () => null, restoreRevision: () => false, waitingDeletions: () => new Set(), parkedInk: () => false },
		pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(), gatedCommandDefs: new Map(),
		addCommand: (cmd: { id: string; callback(): void }) => commands.set(cmd.id, cmd), registerExportSelectionCommands() {}, registerDiagCommands() {},
		register: (fn: () => void) => disposers.push(fn),
	});
	let writer: BlockSvgWriter;
	if (device) {
		plugin.onloadStore();
		store = plugin.store;
		writer = plugin.blockPictures!;
		await openNote(store);
	} else {
		const asked = new Map();
		writer = new BlockSvgWriter(blockSvgHost(plugin, asked));
		writeBlockPicturesOnSaves(store, writer, asked);
		plugin.blockPictures = writer;
		setBlockSaves(writer.savesFor);
	}
	plugin.registerCommands({});
	const ext = blockEmbedExtension(blockEmbedHost(plugin));
	const eds = Array.from({ length: panes }, () => pane(ext));
	const busy = () => store.hasQueuedWrite(blockId) || store.latestUnlanded(blockId) !== null || writer.isOwed(blockId) || vi.getTimerCount() > 0;
	async function settle(): Promise<void> {
		let steady = 0;
		for (let i = 0; i < 160 && steady < 4; i++) {
			await vi.advanceTimersByTimeAsync(50);
			steady = busy() ? 0 : steady + 1;
		}
		expect(steady, "the saves, the picture and the timers settle").toBe(4);
		await writer.idle();
	}
	const run = {
		disk, store, plugin, commands, eds, ed: eds[0]!, late, slow, settle,
		pictureWaiting: () => pictureWaits.size > 0,
		close(): void {
			if (!open.delete(run)) return;
			disk.writeGate = null;
			slow.waiting?.();
			for (const ed of eds) ed.close();
			writer.dispose();
			setBlockSaves(null);
			for (const f of disposers.reverse()) f();
			inlineInk.handleDelete(note);
			resetForks();
		},
	};
	open.add(run);
	return run;
}

export type Mounted = Awaited<ReturnType<typeof mount>>;

export async function until(f: () => boolean, what: string, ms = 400): Promise<void> {
	for (let i = 0; i < ms && !f(); i++) await vi.advanceTimersByTimeAsync(1);
	expect(f(), what + " " + JSON.stringify({ text: ui.text, notices: ui.notices })).toBe(true);
}

export async function keepVersionB(run: Mounted, atClick?: () => void): Promise<void> {
	run.commands.get("resolve-ink-fork")!.callback();
	await until(() => ui.buttons.length > 0 || ui.notices.length > 0, "the dialog lists the pair");
	const choices = ui.buttons.filter((b) => b.text === "Keep Version B");
	expect(choices).toHaveLength(1);
	expect(choices[0]!.disabled).toBe(false);
	expect(listForks()).toHaveLength(1);
	const before = ui.renders;
	atClick?.();
	choices[0]!.click();
	await until(() => !ui.open && ui.renders > before && !ui.text.includes(FORK_COPY_PLACEHOLDER.empty) && listForks().length === 0, "the dialog closes on the version kept");
	expect(ui.notices).toEqual([]);
	ui.modal!.close();
	expect(ui.open).toBe(false);
}

export async function expectBlockHolds(run: Mounted, want: string[], when: string): Promise<void> {
	const text = run.disk.files.get(liveFile)!;
	expect.soft(records(text), when + ": the live file").toEqual(want);
	const session = liveBlockPage(blockId);
	expect.soft(session ? records(serializePage(session)) : null, when + ": the block's live page").toEqual(want);
	for (const [i, ed] of run.eds.entries()) {
		const screen = ed.screen();
		expect.soft({ drawn: screen.drawn, hit: screen.hit }, when + ": pane " + (i + 1) + " shows a block that can be written in").toEqual({ drawn: 1, hit: true });
		expect.soft(screen.records, when + ": pane " + (i + 1) + " shows").toEqual(want);
		expect.soft(screen.painted, when + ": pane " + (i + 1) + " paints").toEqual(pageOf(text).strokes.map((s) => s.color));
	}
	const svg = run.disk.files.get(picture)!;
	expect.soft(svg === (await pictureOf(text)), when + ": the picture is the live file's").toBe(true);
	expect.soft(readSvgCopyMarker(svg), when + ": the picture's mark").toEqual({ pageId: blockId, stamp: contentStamp(text) });
}

export async function coldOpen(run: Mounted): Promise<Mounted> {
	const landed = new Map(run.disk.files);
	const panes = run.eds.length;
	run.close();
	expect(run.disk.files).toEqual(landed);
	expect(liveBlockPage(blockId)).toBeUndefined();
	const cold = await mount(landed, panes);
	await cold.settle();
	expect(cold.disk.files, "a cold open writes nothing").toEqual(landed);
	return cold;
}

export function rigBefore(): void {
	vi.useFakeTimers();
	vi.setSystemTime(start);
	Object.assign(ui, { file: null, modal: null, open: false, buttons: [], notices: [], text: [], renders: 0 });
	pictureWaits = new Set();
	const win = {
		devicePixelRatio: 1,
		performance: globalThis.performance,
		setTimeout(fn: (...args: unknown[]) => void, ms: number, ...args: unknown[]) {
			const waits = pictureWaits;
			const retry = ms === 250 && !!new Error().stack?.includes("BlockSvgWriter");
			const timer = setTimeout(() => {
				waits.delete(timer);
				fn(...args);
			}, ms);
			if (retry) waits.add(timer);
			return timer;
		},
		clearTimeout(t: ReturnType<typeof setTimeout>) {
			pictureWaits.delete(t);
			clearTimeout(t);
		},
	};
	vi.stubGlobal("window", win);
	vi.stubGlobal("getComputedStyle", () => ({ lineHeight: "24px", getPropertyValue: () => "" }));
	vi.stubGlobal("createDiv", div);
	vi.stubGlobal("Path2D", class { moveTo() {} lineTo() {} closePath() {} arc() {} quadraticCurveTo() {} });
}

export function rigAfter(): void {
	for (const run of [...open]) run.close();
	inlineInk.handleDelete(note);
	resetForks();
	setBlockSaves(null);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
}
