import { EditorSelection, EditorState, Text } from "@codemirror/state";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import type { InkStroke } from "../ink/Stroke";
import { noteCameras } from "./NoteCamera";
import { renameOpenNote } from "./InkOverlayReload";
import { surfaceExtents } from "./SurfaceExtent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { type MountedOverlay, RigEl, RigWin, mountOverlay } from "./mountRig.test.util";

type Listener = { el: unknown; type: string; fn: () => void };

function recordListeners(): Listener[] {
	const seen: Listener[] = [];
	vi.spyOn(RigEl.prototype, "addEventListener").mockImplementation(function (this: RigEl, ...a: unknown[]) {
		seen.push({ el: this, type: String(a[0]), fn: a[1] as () => void });
	});
	return seen;
}

let m: MountedOverlay | null = null;

afterEach(() => {
	m?.destroy();
	m = null;
	vi.restoreAllMocks();
});

describe("the restore listeners, put on by the real mount", () => {
	it("mount puts one contextrestored listener on each canvas the overlay paints, and it asks the restore frame", () => {
		const seen = recordListeners();
		m = mountOverlay("Notes/restore.md");
		const o = m.o;
		const layer = o.attachedLayer as { pen?: unknown; hl?: unknown } | null | undefined;
		const canvases = [
			o.highlightCanvas,
			o.highlightWetCanvas,
			o.committedCanvas,
			o.wetCanvas,
			o.wetTileCanvas,
			o.tailCanvas,
			layer?.pen,
			layer?.hl,
		].filter((c) => !!c);
		expect(canvases.length, "precondition: mount built the six canvases it always paints").toBeGreaterThanOrEqual(6);
		const restored = seen.filter((l) => l.type === "contextrestored");
		expect(canvases.map((c) => restored.filter((l) => l.el === c).length), "one listener on each canvas").toEqual(canvases.map(() => 1));
		expect(restored.length, "on no other element").toBe(canvases.length);
		expect(seen.filter((l) => l.type === "contextlost")).toEqual([]);
		const win = o.winRef as RigWin;
		const frames = win.frames.length;
		restored[0]!.fn();
		expect(o.backingRestored, "the backings marked lost").toBe(true);
		expect(win.frames.length, "one restore frame asked").toBe(frames + 1);
	});
});

describe("a fresh tool contact while the note and its ink disagree", () => {
	it.each(["eraser", "lasso"] as const)("a new file at the old name accepts the %s after the editor switches files", tool => {
		checkReplacement(tool, "store only");
	});

	for (const order of ["editor first", "vault first", "no further update"] as const) {
		it.each(["eraser", "lasso"] as const)("a replacement at the same name accepts the %s with " + order, tool => {
			checkReplacement(tool, order);
		});
	}

	function checkReplacement(tool: "eraser" | "lasso", order: "editor first" | "vault first" | "no further update" | "store only") {
		const path = "Notes/reused-" + order + tool + ".md";
		const moved = "Archive/reused-" + order + tool + ".md";
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		const old = o.inkOpening!;
		const point = { x: 60, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
		const down = { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: 60, clientY: 60 } as PointerEvent;
		try {
			const state = o.view.state;
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			const update = () => o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
			if (order === "store only") {
				inlineInk.handleRename(path, moved);
				expect(inlineInk.pathForHistoryIdentity(old.identity)).toBe(moved);
				expect(o.filePath()).toBe(path);
				expect(o.lastFile).toBe(info.file);
				update();
				expect(o.inkOpening).toBe(old);
			} else {
				info.file.path = moved;
			}
			o.paintedPath = path;
			mounted.scrollDOM.scrollTop = 40;
			info.file = { path };
			if (order !== "store only") {
				if (order !== "vault first") update();
				inlineInk.handleRename(path, moved);
				surfaceExtents.handleRename(path, moved);
				noteCameras.handleRename(path, moved);
				renameOpenNote(path, moved);
			}
			if (order !== "no further update") update();
			expect(o.currentFile()).toBe(info.file);
			expect(o.lastFile).toBe(info.file);
			expect(o.filePath()).toBe(path);
			expect(inlineInk.pathForHistoryIdentity(old.identity)).toBe(moved);
			setTipMode(tool);
			o.penDown(point, down);
			expect([o.mode, o.outsidePage, inlineInk.pathForHistoryIdentity(o.inkOpening!.identity)]).toEqual(
				[tool === "eraser" ? "erase" : "lasso", false, path]);
			o.strokeAbandoned();
			expect(o.paintedPath).not.toBe(path);
			expect(noteCameras.get(path)).toBeNull();
			expect(noteCameras.get(moved)).toEqual({ zoom: 1, left: 0, top: 40 });
			expect(mounted.dispatched).toHaveLength(0);
		} finally {
			mounted.destroy();
			resetTipModeForTest();
			inlineInk.handleDelete(path);
			inlineInk.handleDelete(moved);
			noteCameras.clear();
		}
	}
	it.each(["lift before callback", "lift after callback", "lift after rebind", "pen after move", "same note"])("the note where the pen went down keeps its stroke with %s", order => {
		const path = "Test/owner-" + order + ".md";
		const moved = "Test/moved-" + order + ".md";
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		const old = o.inkOpening!;
		const point = { x: 60, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
		const ev = { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: 60, clientY: 60 } as PointerEvent;
		try {
			const state = o.view.state;
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			Object.assign(o.view, { posAtCoords: () => null, lineBlockAt: () => ({ top: 0, bottom: 24 }), scaleY: 1, defaultLineHeight: 24 });
			const update = () => o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
			const change = () => {
				info.file.path = moved;
				if (order !== "same note") info.file = { path };
				update();
			};
			const move = () => {
				inlineInk.handleRename(path, moved);
				surfaceExtents.handleRename(path, moved);
				noteCameras.handleRename(path, moved);
				renameOpenNote(path, moved);
				expect(inlineInk.pathForHistoryIdentity(old.identity)).toBe(moved);
			};
			const write = () => {
				setTipMode("nib");
				o.penDown(point, ev);
				o.penRaw([{ ...point, x: 90, timestamp: 8 }], { ...ev, type: "pointermove", clientX: 90 } as PointerEvent);
				expect(o.builder).toBeTruthy();
			};
			const lift = () => o.penUp({ ...ev, type: "pointerup", buttons: 0, clientX: 90 } as PointerEvent);
			const onReplacement = order !== "same note";
			if (order === "lift after rebind") {
				info.file = { path };
				update();
			}
			if (!onReplacement) write();
			change();
			if (order.startsWith("lift")) write();
			const liftEarly = order === "lift before callback" || order === "lift after rebind";
			if (liftEarly) lift();
			move();
			if (order === "pen after move") write();
			if (!liftEarly) lift();
			expect(inlineInk.strokes(path)).toHaveLength(onReplacement ? 1 : 0);
			expect(inlineInk.strokes(moved)).toHaveLength(onReplacement ? 0 : 1);
			expect(mounted.dispatched).toHaveLength(1);
		} finally {
			mounted.destroy();
			resetTipModeForTest();
			inlineInk.handleDelete(path);
			inlineInk.handleDelete(moved);
			noteCameras.clear();
		}
	});

	it.each(["original", "replacement", "after callback"])("an attachment follows only the original text when editing the %s", order => {
		const path = "Test/attached-" + order + ".md";
		const moved = "Test/attached-moved-" + order + ".md";
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		try {
			const words = "one two";
			const doc = Text.of([words]);
			const group: AttachmentRecord = { v: 1, id: "att-1", strokeIds: ["s1"], target: targetAt(words, 4, 7, "range"), ref: { x: 0, y: 0 }, layout: { width: 892, font: 26 }, probe: { id: "s1", x: 10, y: 2 } };
			const ink: InkStroke = {
				id: "s1", tool: "pen", color: "#111", width: 1, createdAt: 1,
				points: [{ x: 10, y: 2, pressure: 0.5, t: 0 }, { x: 14, y: 5, pressure: 0.5, t: 8 }],
				bbox: { x: 10, y: 2, width: 4, height: 3 },
			};
			inlineInk.commitGesture(path, [ink]);
			inlineInk.setAttachments(path, [group], false);
			const before = JSON.stringify(inlineInk.attachments(path));
			const editor = EditorState.create({ doc });
			const tr = editor.update({ changes: { from: 5, to: 6, insert: "A" }, userEvent: "input.type" });
			const changes = tr.changes;
			const state = o.view.state;
			const initial = { doc, selection: EditorSelection.single(0) };
			Object.assign(state, initial);
			Object.assign(o.view, { requestMeasure: vi.fn(), lineBlockAt: () => ({ top: 0, bottom: 24 }), scaleY: 1, defaultLineHeight: 24 });
			const persist = vi.spyOn(inlineInk, "persist");
			const move = () => {
				inlineInk.handleRename(path, moved);
				surfaceExtents.handleRename(path, moved);
				noteCameras.handleRename(path, moved);
				renameOpenNote(path, moved);
			};
			if (order !== "original") { info.file.path = moved; info.file = { path }; }
			if (order === "after callback") move();
			Object.assign(state, { doc: changes.apply(doc) });
			o.update({ transactions: [tr], changes, docChanged: true, state: tr.state, startState: editor } as unknown as Parameters<typeof o.update>[0]);
			if (order !== "after callback") move();
			const after = JSON.stringify(inlineInk.attachments(moved));

			expect(after !== before).toBe(order === "original");
			expect(persist).toHaveBeenCalledTimes(order === "original" ? 1 : 0);
		} finally {
			mounted.destroy();
			inlineInk.handleDelete(path);
			inlineInk.handleDelete(moved);
			noteCameras.clear();
		}
	});

	it.each(["older marks", "pending read", "vault first"])("an occupied destination with %s protects both owners before a new pen stroke", async order => {
		const path = "Test/origin-" + order + ".md", moved = "Test/occupied-" + order + ".md";
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		const old = o.inkOpening!;
		const point = { x: 60, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
		const ev = { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: 60, clientY: 60 } as PointerEvent;
		try {
			const state = o.view.state;
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			Object.assign(o.view, { posAtCoords: () => null, lineBlockAt: () => ({ top: 0, bottom: 24 }), scaleY: 1, defaultLineHeight: 24 });
			const update = () => o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
			const ink: InkStroke = {
				id: "s1", tool: "pen", color: "#111", width: 1, createdAt: 1,
				points: [{ x: 10, y: 2, pressure: 0.5, t: 0 }, { x: 14, y: 5, pressure: 0.5, t: 8 }],
				bbox: { x: 10, y: 2, width: 4, height: 3 },
			};
			inlineInk.commitGesture(path, [ink]);
			const original = inlineInk.record(path);
			const destination = inlineInk.record(moved);
			inlineInk.commitGesture(moved, [{ ...ink, id: "previous" }]);
			let resolve: ((changed: boolean) => void) | undefined;
			if (order === "pending read") destination.loadInFlight = new Promise(done => { resolve = done; });
			const before = JSON.stringify([original.strokes, destination.strokes]);
			noteCameras.save(path, {zoom: 1, left: 0, top: 18});
			noteCameras.save(moved, {zoom: 1, left: 0, top: 62});
			const sourceRoom = surfaceExtents.grow(path, {x: 3100,y:0});
			const destRoom = surfaceExtents.grow(moved, {x: 2200,y:0});
			const notify = () => {
				inlineInk.handleRename(path, moved);
				surfaceExtents.handleRename(path, moved);
				noteCameras.handleRename(path, moved);
				renameOpenNote(path, moved);
			};
			info.file.path = moved;
			info.file = {path};
			if (order === "vault first") notify();
			update();
			setTipMode("nib");
			o.penDown(point, ev);
			expect(o.builder).toBeNull();
			o.penUp({ ...ev, type: "pointerup", buttons: 0 });
			if (order !== "vault first") notify();
			expect(mounted.dispatched).toHaveLength(0);
			expect(inlineInk.byPath.get(path)).toBe(original);
			expect(inlineInk.byPath.get(moved)).toBe(destination);
			expect(inlineInk.pathForHistoryIdentity(old.identity)).toBe(path);
			expect(JSON.stringify([original.strokes, destination.strokes])).toBe(before);
			expect([noteCameras.get(path)?.top,noteCameras.get(moved)?.top]).toEqual([18,62]);
			expect([surfaceExtents.get(path),surfaceExtents.get(moved)]).toEqual([sourceRoom,destRoom]);
			resolve?.(false);
			await destination.loadInFlight;
		} finally {
			mounted.destroy();
			resetTipModeForTest();
			for (const name of [path,moved]) {
				inlineInk.handleDelete(name);
				surfaceExtents.handleDelete(name);
			}
			noteCameras.clear();
		}
	});

	it.each(["editor first", "vault first"])("leaving Markdown keeps the replacement in two panes with the %s", order => {
		const path = "Test/again-" + order + ".md", moved = "Test/left-" + order + ".txt";
		let peer: MountedOverlay | undefined;
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		const old = o.inkOpening!;
		const point = { x: 60, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
		const ev = { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: 60, clientY: 60 } as PointerEvent;
		try {
			const state = o.view.state;
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			Object.assign(o.view, { posAtCoords: () => null, lineBlockAt: () => ({ top: 0, bottom: 24 }), scaleY: 1, defaultLineHeight: 24 });
			const update = () => o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
			const write = () => {
				setTipMode("nib");
				o.penDown(point, ev);
				o.penRaw([{ ...point, x: 90, timestamp: 8 }], { ...ev, type: "pointermove", clientX: 90 } as PointerEvent);
				expect(o.builder).toBeTruthy();
			};
			const lift = () => o.penUp({ ...ev, type: "pointerup", buttons: 0, clientX: 90 } as PointerEvent);
			const initial = info.file;
			const notify = () => renameOpenNote(path, initial.path, initial as Parameters<typeof renameOpenNote>[2]);
			initial.path = moved;
			if (order === "vault first") notify();
			info.file = {path};
			update();
			write();
			lift();
			peer = mountOverlay(path);
			const other = peer.o as unknown as InkOverlayPlugin;
			const current = inlineInk.byPath.get(path);
			expect(current?.strokes).toHaveLength(1);
			expect(mounted.dispatched).toHaveLength(1);
			noteCameras.save(path,{zoom:2,left:0,top:48});
			const room = surfaceExtents.grow(path,{x:4100,y:0});
			if (order === "editor first") notify();
			expect(inlineInk.byPath.get(path)).toBe(current);
			expect(other.inkOpening!.identity).toBe(current!.historyIdentity);
			expect(o.inkOpening!.identity).toBe(current!.historyIdentity);
			expect(inlineInk.pathForHistoryIdentity(old.identity)).toBeNull();
			expect(inlineInk.byPath.has(moved)).toBe(false);
			expect(noteCameras.get(path)?.top).toBe(48);
			expect(surfaceExtents.get(path)).toEqual(room);
			inlineInk.handleDelete(path);
			surfaceExtents.handleDelete(path);
			noteCameras.handleDelete(path);
			expect(inlineInk.byPath.has(path)).toBe(false);
			expect(noteCameras.get(path)).toBeNull();
			expect(inlineInk.record(path)).not.toBe(current);
			expect(inlineInk.strokes(path)).toHaveLength(0);
		} finally {
			peer?.destroy();
			mounted.destroy();
			resetTipModeForTest();
			for (const name of [path,moved]) {
				inlineInk.handleDelete(name);
				surfaceExtents.handleDelete(name);
			}
			noteCameras.clear();
		}
	});

	it("a delayed rename keeps an occupied destination intact while waiting for the vault", () => {
		const path = "Test/old-name.md", moved = "Test/occupied.md";
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		const original = inlineInk.record(path);
		const occupied = inlineInk.record(moved);
		try {
			const state = o.view.state;
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			info.file.path = moved;
			info.file = { path };
			o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
			expect(inlineInk.byPath.get(moved)).toBe(occupied);
			expect(inlineInk.byPath.get(path)).toBe(original);
		} finally {
			mounted.destroy();
			inlineInk.handleDelete(path);
			inlineInk.handleDelete(moved);
			noteCameras.clear();
		}
	});

	it("a delayed rename keeps the two notes' separate views, room and ink identities", () => {
		const path = "Test/replacement.md", moved = "Test/original.md";
		const mounted = mountOverlay(path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
		const old = o.inkOpening!;
		try {
			const state = o.view.state;
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			mounted.scrollDOM.scrollTop = 40;
			const oldRoom = surfaceExtents.grow(path, { x: 4000, y: 0 });
			info.file.path = moved;
			info.file = { path };
			o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
			const next = o.inkOpening!;
			noteCameras.save(path, { zoom: 2, left: 15, top: 45 });
			const newRoom = surfaceExtents.grow(path, { x: 2200, y: 0 });
			inlineInk.handleRename(path, moved);
			surfaceExtents.handleRename(path, moved);
			noteCameras.handleRename(path, moved);
			renameOpenNote(path, moved);
			expect(inlineInk.pathForHistoryIdentity(old.identity)).toBe(moved);
			expect(inlineInk.pathForHistoryIdentity(next.identity)).toBe(path);
			expect(noteCameras.get(moved)).toEqual({ zoom: 1, left: 0, top: 40 });
			expect(noteCameras.get(path)).toEqual({ zoom: 2, left: 15, top: 45 });
			expect(surfaceExtents.get(moved)).toEqual(oldRoom);
			expect(surfaceExtents.get(path)).toEqual(newRoom);
			expect(newRoom.x).toBeLessThan(oldRoom.x);
		} finally {
			mounted.destroy();
			for (const name of [path, moved]) {
				inlineInk.handleDelete(name);
				surfaceExtents.handleDelete(name);
			}
			noteCameras.clear();
		}
	});

	for (const tool of ["eraser", "lasso"] as const) {
		for (const change of ["rename", "replacement"] as const) {
			it(`keeps the ${tool} off the old note during a ${change} and accepts the next tool`, () => {
				const path = `Notes/${change}-${tool}.md`;
				const moved = `Archive/${change}-${tool}.md`;
				const mounted = mountOverlay(path);
				const o = mounted.o as unknown as InkOverlayPlugin;
				const info = (o.view.state as unknown as { field(): { file: { path: string } } }).field();
				const file = info.file;
				const opening = o.inkOpening!;
				const empty = vi.spyOn(o, "sayIfPageEmpty");
				const capture = vi.spyOn(inlineInk, "captureHistoryIdentity");
				const point = { x: 60, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
				const ev = { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: 60, clientY: 60 } as PointerEvent;
				try {
					if (change === "rename") inlineInk.handleRename(path, moved);
					else info.file = { path };
					expect(o.filePath()).toBe(path);
					expect(inlineInk.pathForHistoryIdentity(opening.identity)).toBe(change === "rename" ? moved : path);
					expect(o.currentFile() === o.lastFile).toBe(change === "rename");

					setTipMode(tool);
					o.penDown(point, ev);
					expect(empty).not.toHaveBeenCalled();
					expect(capture).not.toHaveBeenCalled();
					expect(o.frame.locked).toBe(false);
					expect(o.mode).toBe("ink");
					o.penRaw([{ ...point, x: 90, timestamp: 8 }], { ...ev, type: "pointermove", clientX: 90 } as PointerEvent);
					if (change === "rename") o.penUp({ ...ev, type: "pointerup", buttons: 0 } as PointerEvent);
					else o.strokeAbandoned();
					expect(o.inkOpening).toBe(opening);
					expect(inlineInk.byPath.has(path)).toBe(change === "replacement");
					expect(mounted.dispatched).toHaveLength(0);

					if (change === "rename") inlineInk.handleRename(moved, path);
					else info.file = file;
					setTipMode(tool === "eraser" ? "lasso" : "eraser");
					o.penDown(point, ev);
					expect(o.mode).toBe(tool === "eraser" ? "lasso" : "erase");
					expect(empty).toHaveBeenCalledExactlyOnceWith(path, tool === "eraser" ? "select" : "erase");
					o.strokeAbandoned();
				} finally {
					mounted.destroy();
					resetTipModeForTest();
					inlineInk.handleDelete(path);
					inlineInk.handleDelete(moved);
				}
			});
		}
	}
});
