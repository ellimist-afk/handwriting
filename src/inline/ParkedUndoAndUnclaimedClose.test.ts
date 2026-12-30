import { EditorSelection, EditorState, StateEffect, Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { history, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { listForks, resetForks } from "../persistence/ForkResolution";
import { PageStore } from "../persistence/PageStore";
import { type InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkEffect, inkHistorySupport } from "./InkHistory";
import { renameOpenNote } from "./InkOverlayReload";
import type { InlineInkHost } from "./InlineInkStore";
import { noteCameras } from "./NoteCamera";
import { surfaceExtents } from "./SurfaceExtent";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { type MountedOverlay, mountOverlay } from "./mountRig.test.util";

const FOLDER = ".handwriting";
const live = (id: string) => FOLDER + "/" + id + ".json";
const ids = (strokes: readonly InkStroke[]) => strokes.map((s) => s.id);
let serial = 0;
let cleanup: (() => void) | null = null;

afterEach(() => {
	cleanup?.();
	cleanup = null;
	resetForks();
	resetTipModeForTest();
	noteCameras.clear();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function saved(id: string): PageData {
	const page = emptyPage(id);
	page.surface = "inline";
	page.strokes = [{
		id: id + "-saved", tool: "pen", color: "#111", width: 1, createdAt: 1,
		points: [{ x: 10, y: 2, pressure: 0.5, t: 0 }, { x: 14, y: 5, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y: 2, width: 4, height: 3 },
	}];
	return page;
}

function prepare(o: InkOverlayPlugin): void {
	Object.assign(o.view.state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
	Object.assign(o.view, { posAtCoords: () => 0, coordsAtPos: () => null, lineBlockAt: () => ({ top: 0, bottom: 24 }), scaleY: 1, defaultLineHeight: 24 });
}

function refresh(o: InkOverlayPlugin): void {
	const state = o.view.state;
	o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
}

const pen = (x: number) => ({
	point: { x, y: 60, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 },
	ev: { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: x, clientY: 60 } as PointerEvent,
});

function penDown(o: InkOverlayPlugin, x = 60): void {
	const { point, ev } = pen(x);
	setTipMode("nib");
	o.penDown(point, ev);
	o.penRaw([{ ...point, x: x + 30, timestamp: 8 }], { ...ev, type: "pointermove", clientX: x + 30 } as PointerEvent);
	expect(o.builder, "the pen began a stroke").toBeTruthy();
}

function penUp(o: InkOverlayPlugin, x = 60): void {
	o.penUp({ ...pen(x).ev, type: "pointerup", buttons: 0, clientX: x + 30 } as PointerEvent);
}

function journal(m: MountedOverlay, o: InkOverlayPlugin) {
	const snapshot = StateEffect.define<null>();
	let seen = 0;
	const view = {
		state: EditorState.create({ doc: "", extensions: [history(), inkHistorySupport()] }),
		scrollDOM: { scrollLeft: 0, scrollTop: 0 },
		scrollSnapshot: () => snapshot.of(null),
		requestMeasure: () => {},
		dispatch: (spec: TransactionSpec | Transaction): void => {
			const tr = spec instanceof Transaction ? spec : view.state.update(spec);
			const startState = view.state;
			view.state = tr.state;
			const update = { view, startState, state: view.state, transactions: [tr], docChanged: tr.docChanged, changes: tr.changes } as unknown as ViewUpdate;
			const inkStep = (tr.isUserEvent("undo") || tr.isUserEvent("redo")) && !tr.docChanged && tr.effects.some((e) => e.is(inkEffect));
			if (inkStep) o.update(update as unknown as Parameters<typeof o.update>[0]);
			for (const listener of view.state.facet(EditorView.updateListener)) listener(update);
		},
	};
	const sync = () => {
		while (seen < m.dispatched.length) view.state = view.state.update(m.dispatched[seen++] as TransactionSpec).state;
	};
	return {
		type(text: string) {
			sync();
			view.state = view.state.update({ changes: { from: view.state.doc.length, insert: text }, annotations: isolateHistory.of("full") }).state;
		},
		async run(kind: "undo" | "redo") {
			sync();
			const answer = (kind === "undo" ? undo : redo)({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
			await inlineInk.settle();
			return answer;
		},
		text: () => (sync(), view.state.doc.toString()),
		depths: () => (sync(), [undoDepth(view.state), redoDepth(view.state)]),
	};
}

function diskHost(pageIds: string[]) {
	const disk = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: disk } } as never, FOLDER, () => 5000000);
	const init = new Map<string, string>();
	for (const id of pageIds) {
		const text = serializePage(saved(id));
		init.set(id, text);
		disk.externalWrite(live(id), text);
	}
	const noteIds = new Map<string, string>();
	const claims: string[] = [], writes: string[] = [], notices: string[] = [];
	const host: InlineInkHost = {
		readPageId: (name) => noteIds.get(name) ?? null,
		claimId: async (name, id) => {
			claims.push(name);
			const pageId = noteIds.get(name) ?? id;
			noteIds.set(name, pageId);
			return { pageId };
		},
		loadSidecar: (id) => store.load(id),
		scheduleSidecar: (id, page) => {
			writes.push(id);
			store.schedule(id, page);
		},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
		sidecarChanged: (id) => store.externallyChanged(id),
		hasQueuedWrite: (id) => store.hasQueuedWrite(id),
		sidecarLanded: (page) => store.hasLanded(page),
		notify: (message) => void notices.push(message),
	};
	const onDisk = async (id: string) => ids(parsePage(await disk.read(live(id)), id).data.strokes);
	const reopened = async (id: string) => {
		const again = new PageStore({ vault: { adapter: disk } } as never, FOLDER, () => 5000000);
		return ids((await again.load(id))!.data.strokes);
	};
	const flush = async (id: string) => {
		expect(await store.flushPage(id), "the save of " + id + " landed").toBe(true);
		expect(store.hasQueuedWrite(id)).toBe(false);
	};
	return { disk, store, init, noteIds, claims, writes, notices, host, onDisk, reopened, flush };
}

async function departure(order: "editor" | "vault") {
	const n = ++serial;
	const path = `Notes/parked-${n}.md`, left = `Notes/parked-${n}.txt`, back = `Notes/back-${n}.md`;
	const a = "original-" + n, b = "replacement-" + n;
	const d = diskHost([a, b]);
	d.noteIds.set(path, a);
	const prev = inlineInk.host;
	inlineInk.attachHost(d.host);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
	const mounted = mountOverlay(path);
	const pane = mounted.o as unknown as InkOverlayPlugin;
	const info = (pane.view.state as unknown as { field(): { file: { path: string } } }).field();
	const first = info.file, replacement = { path };
	const others: MountedOverlay[] = [];
	cleanup = () => {
		mounted.destroy();
		for (const other of others) other.destroy();
		for (const key of [path, back]) {
			inlineInk.handleDelete(key);
			surfaceExtents.handleDelete(key);
		}
		for (const id of [a, b]) d.store.clearTimers(id);
		inlineInk.host = prev;
	};
	prepare(pane);
	await inlineInk.ensureLoaded(path);
	await inlineInk.settle();
	const source = inlineInk.record(path);
	const identity = source.historyIdentity;
	const loaded = ids(source.strokes);
	expect(loaded).toEqual([a + "-saved"]);
	const draw = async (o = pane, x = 60) => {
		penDown(o, x);
		penUp(o, x);
		await inlineInk.settle();
	};
	const park = async () => {
		first.path = left;
		d.noteIds.set(path, b);
		const editorSays = () => {
			info.file = replacement;
			refresh(pane);
		};
		const vaultSays = () => renameOpenNote(path, left, first as never);
		if (order === "editor") {
			editorSays();
			vaultSays();
		} else {
			vaultSays();
			editorSays();
		}
		expect(inlineInk.byPath.get(path), "an edited note that left is not dropped").toBe(source);
		expect(inlineInk.byPath.delete(path)).toBe(true);
		expect(inlineInk.pathForHistoryIdentity(identity)).toBeNull();
		refresh(pane);
		await inlineInk.settle();
		const next = inlineInk.byPath.get(path)!;
		expect(next).toBeDefined();
		expect(next).not.toBe(source);
		expect(next.pageId).toBe(b);
		expect(ids(next.strokes)).toEqual([b + "-saved"]);
		return next;
	};
	const comeBack = async () => {
		first.path = back;
		d.noteIds.set(back, a);
		inlineInk.byPath.set(back, source);
		inlineInk.handleRename(left, back);
		surfaceExtents.handleRename(left, back);
		noteCameras.handleRename(left, back);
		renameOpenNote(left, back);
		info.file = first;
		refresh(pane);
		await inlineInk.settle();
		expect(inlineInk.byPath.get(back)).toBe(source);
		expect(inlineInk.pathForHistoryIdentity(identity)).toBe(back);
		expect(pane.inkOpening?.identity).toBe(identity);
	};
	const peer = async () => {
		const m = mountOverlay(path);
		others.push(m);
		const o = m.o as unknown as InkOverlayPlugin;
		prepare(o);
		await inlineInk.settle();
		return { m, o };
	};
	return { ...d, a, b, path, back, mounted, pane, source, identity, loaded, draw, park, comeBack, peer };
}

describe("Undo and Redo of an ink step whose note is away", () => {
	for (const order of ["editor", "vault"] as const) {
		it.each(["undo", "redo"] as const)(`${order} first, the other note in its own history: %s does nothing while the note is away and works once it is back`, async (kind) => {
			const r = await departure(order);
			const { a, b, source } = r;
			const mine = journal(r.mounted, r.pane);
			mine.type("typed before the ink");
			await r.draw();
			await r.flush(a);
			const drawn = ids(source.strokes);
			expect(drawn).toHaveLength(2);
			if (kind === "redo") {
				expect(await mine.run("undo")).toBe(true);
				await r.flush(a);
				expect(ids(source.strokes)).toEqual(r.loaded);
			}
			const away = ids(source.strokes), back = kind === "undo" ? r.loaded : drawn;
			const next = await r.park();
			const other = await r.peer();
			const theirs = journal(other.m, other.o);
			await r.draw(other.o, 120);
			await r.flush(b);
			const withTheirs = ids(next.strokes);
			expect(withTheirs).toHaveLength(2);
			expect(await theirs.run("undo")).toBe(true);
			await r.flush(b);
			expect(await r.onDisk(b)).toEqual([b + "-saved"]);
			expect(await theirs.run("redo")).toBe(true);
			await r.flush(b);
			expect(await r.onDisk(b)).toEqual(withTheirs);
			const aText = await r.disk.read(live(a)), bText = await r.disk.read(live(b));
			const before = { writes: r.writes.length, depths: mine.depths(), text: mine.text() };
			for (let press = 0; press < 3; press++) {
				await mine.run(kind);
				expect(ids(source.strokes), "the note that is away keeps its ink").toEqual(away);
				expect(ids(next.strokes), "the note at its old name keeps its ink").toEqual(withTheirs);
				expect(mine.text(), "the text typed before the ink stays").toBe(before.text);
				expect(mine.depths(), "the step is still there").toEqual(before.depths);
				expect(r.writes.length, "nothing is saved").toBe(before.writes);
				expect(await r.disk.read(live(a))).toBe(aText);
				expect(await r.disk.read(live(b))).toBe(bText);
			}
			await r.comeBack();
			expect(await mine.run(kind)).toBe(true);
			expect(ids(source.strokes), "back in Markdown, the step applies").toEqual(back);
			expect(r.writes.slice(before.writes)).toEqual([a]);
			await r.flush(a);
			expect(await r.onDisk(a)).toEqual(back);
			expect(await r.reopened(a)).toEqual(back);
			expect(await r.disk.read(live(b))).toBe(bText);
			expect(mine.text()).toBe(before.text);
			expect(await mine.run(kind === "undo" ? "redo" : "undo")).toBe(true);
			await r.flush(a);
			expect(await r.reopened(a)).toEqual(away);
			expect(await r.reopened(b)).toEqual(withTheirs);
			expect(r.claims).toEqual([]);
		});

		it(`${order} first, both notes in one history: Undo stops at the step of the note that is away and never reaches earlier text`, async () => {
			const r = await departure(order);
			const { a, b, source } = r;
			const both = journal(r.mounted, r.pane);
			both.type("typed before the ink");
			await r.draw();
			await r.flush(a);
			const drawn = ids(source.strokes);
			const next = await r.park();
			await r.draw(r.pane, 120);
			await r.flush(b);
			const withTheirs = ids(next.strokes);
			expect(withTheirs).toHaveLength(2);
			expect(both.depths()).toEqual([3, 0]);
			expect(await both.run("undo")).toBe(true);
			await r.flush(b);
			expect(await r.onDisk(b)).toEqual([b + "-saved"]);
			const aText = await r.disk.read(live(a)), bText = await r.disk.read(live(b));
			const before = { writes: r.writes.length, depths: both.depths(), text: both.text() };
			expect(before.depths).toEqual([2, 1]);
			for (let press = 0; press < 3; press++) {
				await both.run("undo");
				expect(ids(source.strokes), "the note that is away keeps its ink").toEqual(drawn);
				expect(ids(next.strokes)).toEqual([b + "-saved"]);
				expect(both.text(), "the text typed before the ink stays").toBe("typed before the ink");
				expect(both.depths(), "both sides of the history are as they were").toEqual(before.depths);
				expect(r.writes.length, "nothing is saved").toBe(before.writes);
				expect(await r.disk.read(live(a))).toBe(aText);
				expect(await r.disk.read(live(b))).toBe(bText);
			}
			expect(await both.run("redo")).toBe(true);
			await r.flush(b);
			expect(await r.reopened(b)).toEqual(withTheirs);
			expect(await both.run("undo")).toBe(true);
			await r.flush(b);
			await r.comeBack();
			expect(await both.run("undo")).toBe(true);
			expect(ids(source.strokes), "back in Markdown, Undo takes the stroke").toEqual(r.loaded);
			await r.flush(a);
			expect(await r.reopened(a)).toEqual(r.loaded);
			expect(await r.reopened(b)).toEqual([b + "-saved"]);
			expect(both.text()).toBe("typed before the ink");
			expect(await both.run("redo")).toBe(true);
			await r.flush(a);
			expect(await r.reopened(a)).toEqual(drawn);
			expect(r.claims).toEqual([]);
		});
	}

	it("a step of a note that was deleted is still passed over, and the step under it runs", async () => {
		const r = await departure("editor");
		const mine = journal(r.mounted, r.pane);
		mine.type("typed before the ink");
		await r.draw();
		await r.flush(r.a);
		inlineInk.handleDelete(r.path);
		expect(inlineInk.pathForHistoryIdentity(r.identity)).toBeNull();
		expect(await mine.run("undo")).toBe(true);
		expect(mine.text()).toBe("");
		expect(mine.depths()).toEqual([0, 2]);
	});
});

describe("a first stroke lifted after a new file took the note's name and its new name is another note's", () => {
	it.each(["lift before the vault's word", "lift after the vault's word"] as const)("%s: the stroke is kept as a spare copy, and neither note's ink changes", async (route) => {
		const n = ++serial;
		const path = `Notes/first-${n}.md`, moved = `Notes/taken-${n}.md`;
		const there = "there-" + n, incoming = "incoming-" + n;
		const d = diskHost([there, incoming]);
		d.noteIds.set(moved, there);
		const prev = inlineInk.host;
		inlineInk.attachHost(d.host);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
		await inlineInk.ensureLoaded(path);
		await inlineInk.ensureLoaded(moved);
		const mounted = mountOverlay(path);
		const pane = mounted.o as unknown as InkOverlayPlugin;
		let closed = false;
		cleanup = () => {
			if (!closed) mounted.destroy();
			for (const key of [path, moved]) {
				inlineInk.handleDelete(key);
				surfaceExtents.handleDelete(key);
			}
			for (const id of [there, incoming]) d.store.clearTimers(id);
			inlineInk.host = prev;
		};
		const info = (pane.view.state as unknown as { field(): { file: { path: string } } }).field();
		const first = info.file;
		prepare(pane);
		await inlineInk.settle();
		const source = inlineInk.record(path), target = inlineInk.byPath.get(moved)!;
		expect([source.pageId, source.strokes.length]).toEqual([null, 0]);
		expect(target.pageId).toBe(there);
		const vaultSays = () => {
			inlineInk.handleRename(path, moved);
			surfaceExtents.handleRename(path, moved);
			noteCameras.handleRename(path, moved);
			renameOpenNote(path, moved);
		};
		penDown(pane);
		first.path = moved;
		d.noteIds.set(path, incoming);
		info.file = { path };
		refresh(pane);
		if (route === "lift after the vault's word") vaultSays();
		penUp(pane);
		if (route === "lift before the vault's word") vaultSays();
		refresh(pane);
		await inlineInk.settle();
		mounted.destroy();
		closed = true;
		await inlineInk.settle();
		expect(d.claims, "no page id is written into either note").toEqual([]);
		expect(d.writes, "no note's ink is saved").toEqual([]);
		expect(await d.disk.read(live(there))).toBe(d.init.get(there));
		expect(await d.disk.read(live(incoming))).toBe(d.init.get(incoming));
		expect(inlineInk.byPath.get(moved)).toBe(target);
		expect(ids(target.strokes)).toEqual([there + "-saved"]);
		expect(await d.reopened(there)).toEqual([there + "-saved"]);
		expect(await d.reopened(incoming)).toEqual([incoming + "-saved"]);
		expect(mounted.dispatched, "no Undo step for ink no note holds").toHaveLength(0);
		const spare = [...d.disk.files.keys()].filter((name) => /\.conflict-external-.*-outgoing\.json$/.test(name));
		expect(spare, "one spare copy").toHaveLength(1);
		expect(spare[0]!.startsWith(FOLDER + "/" + there + ".")).toBe(true);
		const kept = parsePage(await d.disk.read(spare[0]!), there);
		expect(kept.damaged).toBeFalsy();
		expect(kept.data.strokes).toHaveLength(1);
		expect(kept.data.strokes[0]!.points.length).toBeGreaterThanOrEqual(2);
		expect(kept.data.strokes[0]!.tool).toBe("pen");
		const forks = listForks();
		expect(forks.map((f) => [f.pageId, f.path, f.outgoingPath])).toEqual([[there, moved, spare[0]]]);
		expect(await d.disk.read(forks[0]!.incomingPath)).toBe(d.init.get(there));
	});
});

describe("the same first stroke, when no spare copy can be written: it is saved into the ink of the file the pane shows", () => {
	const whys = [
		"the copy's write throws",
		"no name with a page id can hold the copy",
		"the other device replaces the file on both tries",
	] as const;
	const routes = ["lift before the vault's word", "lift after the vault's word"] as const;
	const cells = whys.flatMap((why) => routes.map((route) => [why, route] as const));
	it.each(cells)("%s, %s: the stroke is kept, and the other note's ink does not change", async (why, route) => {
		const n = ++serial;
		const path = `Notes/unkept-${n}.md`, moved = `Notes/held-${n}.md`;
		const there = "there-" + n, incoming = "incoming-" + n;
		const d = diskHost([there, incoming]);
		d.noteIds.set(moved, there);
		const prev = inlineInk.host;
		inlineInk.attachHost(d.host);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
		await inlineInk.ensureLoaded(path);
		await inlineInk.ensureLoaded(moved);
		const mounted = mountOverlay(path);
		const pane = mounted.o as unknown as InkOverlayPlugin;
		let closed = false;
		const real = d.host.prepareExternalAdoption!;
		cleanup = () => {
			d.host.prepareExternalAdoption = real;
			if (!closed) mounted.destroy();
			for (const key of [path, moved]) {
				inlineInk.handleDelete(key);
				surfaceExtents.handleDelete(key);
			}
			for (const id of new Set([there, incoming, ...d.noteIds.values()])) d.store.clearTimers(id);
			inlineInk.host = prev;
		};
		const info = (pane.view.state as unknown as { field(): { file: { path: string } } }).field();
		const first = info.file;
		prepare(pane);
		await inlineInk.settle();
		const source = inlineInk.record(path), target = inlineInk.byPath.get(moved)!;
		expect([source.pageId, source.strokes.length]).toEqual([null, 0]);
		expect(target.pageId).toBe(there);
		const tried: string[] = [];
		if (why === "the copy's write throws") {
			d.host.prepareExternalAdoption = async (id) => {
				tried.push(id);
				throw new Error("the disk refused the copy");
			};
		} else if (why === "the other device replaces the file on both tries") {
			d.host.prepareExternalAdoption = async (id) => {
				tried.push(id);
				return { kind: "stale", why: "replaced again while the copy was written" };
			};
		} else {
			d.disk.externalWrite(live(there), "{ not a page");
			d.host.prepareExternalAdoption = (id, outgoing) => {
				tried.push(id);
				return real(id, outgoing);
			};
		}
		const thereBytes = await d.disk.read(live(there));
		const vaultSays = () => {
			inlineInk.handleRename(path, moved);
			surfaceExtents.handleRename(path, moved);
			noteCameras.handleRename(path, moved);
			renameOpenNote(path, moved);
		};
		penDown(pane);
		first.path = moved;
		if (why !== "no name with a page id can hold the copy") d.noteIds.set(path, incoming);
		info.file = { path };
		refresh(pane);
		if (route === "lift after the vault's word") vaultSays();
		penUp(pane);
		if (route === "lift before the vault's word") vaultSays();
		refresh(pane);
		await inlineInk.settle();
		mounted.destroy();
		closed = true;
		await inlineInk.settle();
		d.host.prepareExternalAdoption = real;
		if (why === "the copy's write throws") expect(tried).toEqual([there, incoming]);
		else if (why === "the other device replaces the file on both tries") expect(tried).toEqual([there, there, incoming, incoming]);
		else expect(tried).toEqual([there]);
		expect([...d.disk.files.keys()].filter((name) => /\.conflict-external-/.test(name))).toEqual([]);
		expect(listForks()).toEqual([]);
		expect(inlineInk.byPath.get(moved)).toBe(target);
		expect(ids(target.strokes)).toEqual([there + "-saved"]);
		expect(await d.disk.read(live(there))).toBe(thereBytes);
		const id = d.noteIds.get(path);
		expect(id, "the file the pane shows holds a page id").toBeTruthy();
		await d.flush(id!);
		const again = new PageStore({ vault: { adapter: d.disk } } as never, FOLDER, () => 5000000);
		const page = (await again.load(id!))!.data;
		const drawn = page.strokes.filter((s) => !s.id.endsWith("-saved"));
		expect(drawn, "the stroke is in the saved ink file").toHaveLength(1);
		expect(drawn[0]!.tool).toBe("pen");
		expect(drawn[0]!.points.length).toBeGreaterThanOrEqual(2);
		if (why === "no name with a page id can hold the copy") expect(id).not.toBe(incoming);
		else {
			expect(id).toBe(incoming);
			expect(ids(page.strokes)).toContain(incoming + "-saved");
		}
	});
});
