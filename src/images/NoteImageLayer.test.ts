import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineInkStore } from "../inline/InlineInkStore";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import { invertInkOp } from "../inline/InkHistory";
import { surfaceExtents } from "../inline/SurfaceExtent";
import { imageOp } from "./NoteImageStore";
import { PageStore } from "../persistence/PageStore";
import { closeImages, mountImages, paintImages } from "./NoteImageLayer";

const photo = { id: "a", x: 11, y: 31, width: 100, height: 80, z: -2 };
function fixture() {
	const drawImage = vi.fn();
	const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }) };
	vi.stubGlobal("createEl", (tag: string) => tag === "canvas" ? canvas : null);
	const frame = {
		setCssStyles: vi.fn(), classList: { add: vi.fn(), remove: vi.fn() },
		remove: vi.fn(), replaceChildren: vi.fn(), textContent: "",
	};
	const root = { createDiv: () => frame, setAttribute: vi.fn(), remove: vi.fn() };
	const layer = { createDiv: () => root } as unknown as HTMLElement;
	const view = { cssWidth: 400, cssHeight: 320, cssScale: 1, dpr: 2 } as InkOverlayPlugin;
	const ink = new InlineInkStore(), rec = ink.record("note.md");
	rec.pageId = "page";
	rec.images = [photo];
	const adapter = {
		exists: vi.fn(async (_path: string) => true),
		readBinary: vi.fn(async (_path: string) => new Uint8Array([3]).buffer),
	};
	const store = new PageStore({ vault: { adapter: adapter as unknown as ConstructorParameters<typeof PageStore>[0]["vault"]["adapter"] } });
	vi.spyOn(store, "resolvePath").mockResolvedValue(".handwriting/page.json");
	mountImages(view, layer, store.app);
	const paint = (zoom = 1, path = "note.md") => paintImages(view, ink, path, { x: 1, y: 2, zoom });
	return { view, paint, close: () => closeImages(view), frame, canvas, adapter, drawImage, root, ink, rec, layer, app: store.app };
}

describe("image display and release", () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

	it("retrieves a copy arriving after the missing frame at unchanged size", async () => {
		const v = fixture(), bitmap = { close: vi.fn() };
		vi.stubGlobal("createImageBitmap", async () => bitmap);
		v.adapter.exists.mockResolvedValue(false);
		v.paint();
		await vi.advanceTimersByTimeAsync(0);
		expect(v.frame.textContent).toBe("Missing image");
		v.adapter.exists.mockResolvedValue(true);
		await vi.advanceTimersByTimeAsync(2000);
		v.paint();
		await vi.advanceTimersByTimeAsync(0);
		expect(v.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 200, 160);
		expect(bitmap.close).toHaveBeenCalledOnce();
		v.close();
		expect(v.canvas.width + v.canvas.height).toBe(0);
		expect(v.root.remove).toHaveBeenCalledOnce();
	});

	it("rejects a stale decode even if a zoom reversal returns to its size", async () => {
		const v = fixture(), bitmap = { close: vi.fn() }, old = { close: vi.fn() };
		let finish!: (b: typeof old) => void;
		vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap).mockImplementationOnce(() => new Promise(done => { finish = done; })));
		for (const z of [1, 2, 1]) {
			v.paint(z);
			await vi.advanceTimersByTimeAsync(0);
			expect(v.frame.setCssStyles).toHaveBeenLastCalledWith({
				transform: "translate(" + 10 * z + "px," + 29 * z + "px)",
				width: 100 * z + "px", height: 80 * z + "px", zIndex: "0",
			});
		}
		finish(old);
		await vi.advanceTimersByTimeAsync(0);
		expect(old.close).toHaveBeenCalledOnce();
		expect(v.drawImage.mock.calls.some(call => call[0] === old)).toBe(false);
		expect(v.drawImage).toHaveBeenCalledTimes(2);
		v.close();
	});

	it("releases a decode after switching notes or closing the pane", async () => {
		for (const leave of ["switch", "close"]) {
			const v = fixture(), late = { close: vi.fn() };
			let finish!: (b: typeof late) => void;
			vi.stubGlobal("createImageBitmap", () => new Promise(done => { finish = done; }));
			v.paint();
			await vi.advanceTimersByTimeAsync(0);
			if (leave === "switch") v.paint(1, "other.md");
			else v.close();
			finish(late);
			await vi.advanceTimersByTimeAsync(0);
			expect(late.close).toHaveBeenCalledOnce();
			expect(v.drawImage).not.toHaveBeenCalled();
			expect(v.frame.remove).toHaveBeenCalledOnce();
			v.close();
		}
	});

	it("mounts the picture plane below the highlighter and pen canvases", () => {
		const children: unknown[] = [];
		const root = { setAttribute: vi.fn(), remove: vi.fn() };
		const layer = {
			setCssStyles: vi.fn(),
			createDiv: ({ cls }: { cls: string }) => {
				expect(cls).toBe("handwriting-note-images");
				children.push(root);
				return root;
			},
			createEl: () => {
				const canvas = { setCssStyles: vi.fn(), getContext: () => null };
				children.push(canvas);
				return canvas;
			},
		};
		const view = {
			view: {
				state: { field: () => ({ file: {}, app: {} }) },
				scrollDOM: { createDiv: () => ({ setCssStyles: vi.fn(), createDiv: () => layer }) },
			},
			ownsMarkdownEditorRoot: () => true, invalidateReloadBindings: vi.fn(), filePath: () => "photo.md",
			winRef: { getComputedStyle: () => ({ position: "relative" }) }, writeGutterTravel: vi.fn(), unmount: vi.fn(),
		} as unknown as InkOverlayPlugin;
		try {
			InkOverlayPlugin.prototype.mount.call(view);
			expect(children[0]).toBe(root);
			expect(children[1]).toBe(view.highlightCanvas);
			expect(children.indexOf(view.committedCanvas)).toBeGreaterThan(1);
		} finally { closeImages(view); }
	});

	it("repaints a changed picture on the retained camera during a pinch", () => {
		const path = "held-photo.md";
		const v = fixture();
		const rec = inlineInk.record(path);
		rec.images = [photo];
		const camera = { snapshot: { x: 1, y: 2, zoom: 1 } };
		const view = Object.assign(v.view, {
			camera, container: {}, winRef: { devicePixelRatio: 2 }, syncBand: vi.fn(() => "none"),
			deferPinchRaster: () => false, restorePinchLayers: vi.fn(), rasterPanNeedsBake: () => false,
			syncCamera: vi.fn(), filePath: () => path, freeStrokes: () => [], committedStrokes: () => [],
			damage: { take: () => "all" }, extentBuildAllowed: () => false, paintCommittedWork: vi.fn(),
			frame: { locked: false }, selection: { isEmpty: true }, updateExtent: vi.fn(),
			lastPaintCam: null, spaceLineY: null, pinchPreview: false,
		});
		try {
			InkOverlayPlugin.prototype.repaint.call(view);
			expect(v.frame.setCssStyles).toHaveBeenLastCalledWith(expect.objectContaining({ transform: "translate(10px,29px)" }));
			camera.snapshot = { x: 91, y: 51, zoom: 2 };
			v.view.pinchPreview = true;
			rec.images = [{ ...photo, x: 51 }];
			InkOverlayPlugin.prototype.repaint.call(view);
			expect(v.frame.setCssStyles).toHaveBeenLastCalledWith(expect.objectContaining({ transform: "translate(50px,29px)", width: "100px" }));
			expect(v.view.syncBand).toHaveBeenCalledOnce();
		} finally {
			v.close();
			inlineInk.byPath.delete(path);
		}
	});

	it("keeps a picture-only note in reach across canvas switches and a locked frame", () => {
		const path = "edges.md";
		const rec = inlineInk.record(path);
		rec.images = [{ ...photo, x: 1900, y: 2200 }];
		const view = {
			view: {
				scrollDOM: {
					scrollLeft: 0, scrollTop: 0, clientWidth: 400, clientHeight: 320, scrollWidth: 400, scrollHeight: 320,
					getBoundingClientRect: () => ({ left: 0, top: 0 }),
				},
				contentDOM: { parentElement: null, getBoundingClientRect: () => ({ bottom: 320 }) },
				state: { field: () => undefined },
			},
			container: {}, frame: { locked: false }, deferPinchRaster: () => false, filePath: () => path,
			inkReach: () => ({ frontier: { x: 0, y: 0 }, left: 0 }), camera: { snapshot: { x: 0, y: 0, zoom: 1 } },
			fontZoom: 1, cssScale: 1, pinchScaleNow: 1, cssWidth: 400, cssHeight: 320, columnLeft: () => 0,
			documentTopUnpanned: () => 0, panY: () => 0, holdLeftReserve: () => 0, capturePaperOrigin: vi.fn(),
			shrinkSideways: () => ({ x: 0, y: 0 }), followPageGuideInk: vi.fn(), canvasMode: false,
		};
		const overlay = view as unknown as InkOverlayPlugin;
		const update = () => InkOverlayPlugin.prototype.updateExtent.call(overlay, true);
		try {
			for (const mode of [false, true, false]) {
				view.canvasMode = mode;
				update();
				expect(overlay.lastExtentInputs).toMatchObject({ writtenOn: true, frontier: { x: 2000, y: 2280 } });
				expect(surfaceExtents.get(path).x).toBeGreaterThanOrEqual(2000);
				expect(surfaceExtents.get(path).y).toBeGreaterThanOrEqual(2280);
			}
			view.frame.locked = true;
			rec.images = [{ ...photo, x: 2900, y: 3200 }];
			update();
			expect(overlay.lastExtentInputs?.frontier.x).toBe(2000);
			view.frame.locked = false;
			update();
			expect(overlay.lastExtentInputs?.frontier).toEqual({ x: 3000, y: 3280 });
		} finally {
			inlineInk.byPath.delete(path);
			surfaceExtents.handleDelete(path);
		}
	});

	it("replays a picture insertion through overlay undo and redo", () => {
		const path = "history.md";
		inlineInk.record(path).images = [photo];
		const op = imageOp(path, { before: [], after: [photo] });
		const view = {
			opPath: InkOverlayPlugin.prototype.opPath, endLiveGestureForHistory: vi.fn(),
			filePath: () => null, scheduleRepaint: vi.fn(), repaintPath: vi.fn(),
		} as unknown as InkOverlayPlugin;
		try {
			expect(InkOverlayPlugin.prototype.applyInkOp.call(view, invertInkOp(op))).toBe(true);
			expect(inlineInk.images(path)).toEqual([]);
			expect(InkOverlayPlugin.prototype.applyInkOp.call(view, op)).toBe(true);
			expect(inlineInk.images(path)).toEqual([photo]);
			expect(view.repaintPath).toHaveBeenCalledWith(path);
		} finally { inlineInk.byPath.delete(path); }
	});
});

function delayedPictures(count: number) {
	const v = fixture();
	v.rec.images = Array.from({ length: count }, (_, i) => ({
		id: "p" + i, x: (i % 20) * 20, y: Math.floor(i / 20) * 20, width: 18, height: 18, z: i,
	}));
	const reads: number[] = [], decoding: number[] = [];
	let active = 0, peak = 0, holdReads = true, holdDecodes = true;
	const waiting: ((fail?: boolean) => void)[] = [];
	const ready: (() => void)[] = [];
	v.adapter.readBinary.mockImplementation(async path => {
		const id = Number(path.split("+p")[1]!.split(".")[0]);
		reads.push(id);
		peak = Math.max(peak, ++active);
		if (holdReads) await new Promise<void>((resolve, reject) => waiting.push(fail => {
			if (fail) { active--; reject(new Error("Read failed")); }
			else resolve();
		}));
		active--;
		return new Uint16Array([id]).buffer;
	});
	const closed = vi.fn();
	vi.stubGlobal("createImageBitmap", async (blob: Blob, size: ImageBitmapOptions) => {
		peak = Math.max(peak, ++active);
		const id = new Uint16Array(await blob.arrayBuffer())[0]!;
		decoding.push(id);
		if (holdDecodes) await new Promise<void>(done => ready.push(done));
		return { id, size, close() { active--; closed(id); } };
	});
	const tick = () => vi.advanceTimersByTimeAsync(0);
	const finishReads = async () => {
		holdReads = false;
		for (const resume of waiting.splice(0)) resume();
		await tick();
	};
	const finish = async () => {
		await finishReads();
		holdDecodes = false;
		for (const resume of ready.splice(0)) resume();
		await tick();
	};
	return { ...v, reads, decoding, waiting, finishReads, finish, tick, closed, peak: () => peak };
}

describe("loading visible pictures", () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

	it("keeps at most four of 300 pictures reading or decoding across two panes", async () => {
		const v = delayedPictures(300);
		const second = { ...v.view } as InkOverlayPlugin;
		mountImages(second, v.layer, v.app);
		v.paint();
		paintImages(second, v.ink, "note.md", { x: 380, y: 280, zoom: 1 });
		await v.tick();
		expect(v.reads).toHaveLength(4);
		v.waiting.shift()!();
		await v.tick();
		expect(v.decoding).toHaveLength(1);
		expect(v.reads).toHaveLength(4);
		await v.finish();
		expect(v.peak()).toBe(4);
		expect(new Set(v.reads).size).toBe(300);
		expect(v.drawImage).toHaveBeenCalledTimes(301);
		expect(v.closed).toHaveBeenCalledTimes(301);
		closeImages(second);
		v.close();
	});

	it("drops pictures left behind and puts the new center first on a fast pan", async () => {
		const v = delayedPictures(20);
		v.paint();
		await v.tick();
		paintImages(v.view, v.ink, "note.md", { x: 260, y: 0, zoom: 1 });
		await v.finishReads();
		expect(v.reads).toEqual([10, 9, 11, 8, 19, 18, 17, 16]);
		await v.finish();
		expect(v.reads.slice(8)).toEqual([15, 14, 13]);
		expect(v.decoding).toEqual([19, 18, 17, 16, 15, 14, 13]);
		v.close();
	});

	it("replaces waiting sizes on zoom and never paints a late smaller bitmap", async () => {
		const v = delayedPictures(20);
		v.paint();
		await v.finishReads();
		v.paint(2);
		await v.tick();
		expect(v.reads).toHaveLength(4);
		await v.finish();
		expect(v.reads).toHaveLength(4 + 11);
		expect(v.drawImage).toHaveBeenCalledTimes(11);
		for (const [bitmap, x, y, w, h] of v.drawImage.mock.calls) {
			expect([bitmap.size.resizeWidth, bitmap.size.resizeHeight, x, y, w, h]).toEqual([72, 72, 0, 0, 72, 72]);
		}
		v.close();
	});

	it.each(["switch", "close and reopen"])("drops waiting pictures and stale paints on %s", async leave => {
		const v = delayedPictures(12);
		v.paint();
		await v.finishReads();
		if (leave === "close and reopen") {
			v.close();
			mountImages(v.view, v.layer, v.app);
		}
		const next = v.ink.record("other.md");
		next.pageId = "other";
		next.images = [{ ...photo, id: "p41" }];
		v.paint(1, "other.md");
		await v.tick();
		expect(v.reads).toHaveLength(4);
		await v.finish();
		expect(v.reads.slice(4)).toEqual([41]);
		expect(v.closed).toHaveBeenCalledTimes(5);
		expect(v.drawImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 41 }), 0, 0, 200, 160);
		v.close();
	});

	it("starts the next waiting picture when a read fails", async () => {
		const v = delayedPictures(6);
		v.paint();
		await v.tick();
		v.waiting.shift()!(true);
		await v.tick();
		expect(v.frame.textContent).toBe("Missing image");
		expect(v.reads).toHaveLength(5);
		await v.finish();
		expect(v.drawImage).toHaveBeenCalledTimes(5);
		expect(v.reads).toHaveLength(6);
		v.close();
	});

	it("loads the middle first without changing picture placement or saved pen strokes", async () => {
		const v = delayedPictures(6);
		v.rec.strokes.push({ id: "pen", tool: "pen", color: "#000000", width: 2, createdAt: 1,
			points: [{ x: 9, y: 12, t: 0, pressure: 0.3 }, { x: 22, y: 15, t: 4, pressure: 0.7 }],
			bbox: { x: 8, y: 11, width: 15, height: 5 } });
		const state = () => JSON.stringify([v.ink.images("note.md"), v.ink.strokes("note.md")]);
		const before = state();
		v.paint();
		await v.tick();
		expect(v.drawImage).not.toHaveBeenCalled();
		expect(v.frame.replaceChildren).not.toHaveBeenCalled();
		await v.finish();
		expect(v.drawImage.mock.calls.map(([b]) => b.id).sort()).toEqual([0, 1, 2, 3, 4, 5]);
		for (let i = 0; i < 6; i++) {
			expect(v.frame.setCssStyles).toHaveBeenNthCalledWith(i + 1, {
				transform: "translate(" + (i * 20 - 1) + "px,-2px)", width: "18px", height: "18px", zIndex: String(i),
			});
			expect(v.drawImage).toHaveBeenCalledWith(expect.objectContaining({ id: i }), 0, 0, 36, 36);
		}
		expect(state()).toBe(before);
		expect(v.reads).toEqual([5, 4, 3, 2, 1, 0]);
		v.close();
	});
});
