import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Annotation, EditorState, StateEffect, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { history, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { resolveAttachments, targetAt, type AttachmentRecord } from "./InkAttachments";
import { LineAnchors } from "./LineAnchor";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const A = 160, B = 240, C = 320, PREFIX = 96, LH = 30;
const DOC = Array.from({ length: 10 }, (_, i) =>
	(i === 4 ? "alpha" : i === 6 ? "bravo" : i === 8 ? "cider" : "body" + i)
		.padEnd(39, " ") + "\n").join("");
const ID = "pin", members = ["one", "two"];
let serial = 0;
const paths: string[] = [];
beforeEach(() => { vi.stubGlobal("window", globalThis); });
afterEach(() => {
	for (const p of paths.splice(0)) inlineInk.handleDelete(p);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function premise(ok: unknown, label: string): asserts ok {
	if (!ok) throw new Error("INCONCLUSIVE fixture: " + label);
}

function stroke(id: string, x: number): InkStroke {
	const points = [0, 1, 2].map(i => ({ x: x + i * 4, y: 122 + i, t: i, pressure: 0.5 }));
	return { id, tool: "pen", color: "#111111", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) };
}

type Measure = { read: (v: EditorView) => unknown; write?: (value: unknown, v: EditorView) => void };
type Setup = "ordinary" | "collapsed" | "held";

async function drag(setup: Setup = "ordinary", prepareReplay = false) {
	const path = "pin-outside-" + ++serial + ".md";
	paths.push(path);
	const pageId = "pin-page-" + serial;
	const rec = inlineInk.record(path);
	rec.pageId = pageId;
	rec.basePage = { ...emptyPage(pageId), surface: "inline", attachments: [] };
	rec.strokes = [stroke("one", 12), stroke("two", 40)];
	const save = vi.spyOn(inlineInk as unknown as { persist: (...args: unknown[]) => void }, "persist")
		.mockImplementation(() => {});
	const anchors = new LineAnchors(() => null);
	anchors.sig = { width: 600, fontPx: 16, charWidth: 8 };
	anchors.tracks(path, rec.strokes);
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const scrollDOM = { scrollTop: 0, scrollLeft: 0, clientTop: 0, clientLeft: 0, clientWidth: 600,
		clientHeight: 500, offsetWidth: 600, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 500 }) };
	const camera = { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) };
	const source = { surface: { camera, cssScale: 1, lastSyncRectLeft: 0, lastSyncRectTop: 0 },
		strokes: (p: string) => inlineInk.strokes(p) };
	const snapshot = StateEffect.define<number>();
	let snapshots = 0;
	let state = EditorState.create({ doc: DOC, selection: { anchor: 126 }, extensions: [history(), inkHistorySupport(() => source)] });
	const transactions: Transaction[] = [];
	const measures: Measure[] = [];
	const block = (n: number) => {
		const { from, to } = state.doc.line(n);
		return { from, to, top: (n - 1) * LH, bottom: n * LH };
	};
	const view = {
		get state() { return state; }, dispatch, scrollDOM, scrollSnapshot: () => snapshot.of(++snapshots),
		get viewport() { return { from: 0, to: state.doc.length }; },
		hasFocus: true, dom: { isConnected: true, ownerDocument: { defaultView: globalThis } },
		scaleY: 1, defaultLineHeight: LH, documentTop: 0,
		lineBlockAt: (pos: number) => block(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (y: number) => block(Math.max(1, Math.min(state.doc.lines, Math.floor(y / LH) + 1))),
		coordsAtPos(pos: number) {
			const line = state.doc.lineAt(pos), left = 8 * (pos - line.from);
			return { left, right: left, top: (line.number - 1) * LH, bottom: line.number * LH };
		},
		requestMeasure(m?: Measure) { if (m) measures.push(m); },
	};
	Object.assign(overlay, {
		view, camera, lineAnchorState: anchors, filePath: () => path, selection: new SelectionModel(),
		fontZoom: 1, cssScale: 1, scale: 1, pinchScaleNow: 1, pinchPreview: false, pinchRefScale: null,
		container: { getBoundingClientRect: scrollDOM.getBoundingClientRect },
		inkInputPanX: () => 0, inkInputPanY: () => 0, ownsMarkdownEditorRoot: () => false,
		unmount() {}, endLiveGestureForHistory() {}, retakeLineAnchors() {}, lineAnchorsMoved() {},
		followMoved() {}, scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {}, refreshStrip() {},
	});
	Object.defineProperty(overlay, "winRef", { value: globalThis });
	function dispatch(input: Transaction | TransactionSpec): void {
		const tr = input instanceof Transaction ? input : state.update(input);
		const startState = state;
		transactions.push(tr);
		state = tr.state;
		const update = { view, startState, state, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged } as unknown as ViewUpdate;
		overlay.updateInner(update);
		if (tr.docChanged) {
			overlay.followDocChanged(path, update);
			overlay.requestFollowMeasure();
		}
		for (const listen of state.facet(EditorView.updateListener)) listen(update);
	}
	async function drain() {
		const v = view as unknown as EditorView;
		for (let i = 0; i < 12; i++) {
			const batch = measures.splice(0);
			const results = batch.map(m => m.read(v));
			batch.forEach((m, j) => m.write?.(results[j], v));
			await Promise.resolve();
			if (!measures.length) return;
		}
		throw new Error("INCONCLUSIVE fixture: measure queue did not drain");
	}
	const record = () => inlineInk.attachments(path).find(a => a.id === ID) as AttachmentRecord | undefined;
	const text = () => state.doc.toString();
	const depth = () => [undoDepth(state), redoDepth(state)];
	const held = () => (anchors.follow as unknown as { holds: Set<string> }).holds.has(ID);
	const ink = () => inlineInk.strokes(path);
	const bytes = () => serializePage({ ...emptyPage(pageId), surface: "inline",
		strokes: [...ink()], attachments: [...inlineInk.attachments(path)] });
	function inspect() {
		const a = record();
		return {
			doc: text(), depth: depth(), link: a ? JSON.parse(JSON.stringify(a)) as AttachmentRecord : null,
			follows: anchors.follow.followsText(ID), held: held(), saves: save.mock.calls.length,
			stored: JSON.stringify(ink()), shown: JSON.stringify(ink().map(s => anchors.shownOf(s).points)),
			correction: anchors.follow.groupOffset(ID), bytes: bytes(),
			navigation: { caret: state.selection.toJSON(), path: overlay.filePath(), page: rec.pageId,
				focused: view.hasFocus, scroll: [scrollDOM.scrollLeft, scrollDOM.scrollTop] },
		};
	}
	const effects = (tr: Transaction) => tr.effects.flatMap(e => e.is(inkEffect) ? [e.value] : []);
	async function edit(from: number, to: number, insert: string, local = false) {
		dispatch({ changes: { from, to, insert },
			annotations: local ? isolateHistory.of("full") : Transaction.addToHistory.of(false) });
		await drain();
	}
	async function press(direction: "undo" | "redo") {
		const before = inspect(), start = transactions.length, snapshotStart = snapshots;
		const accepted = (direction === "undo" ? undo : redo)({ state, dispatch });
		await drain();
		const after = inspect();
		const steps = transactions.slice(start).map(tr => ({
			event: tr.annotation(Transaction.userEvent), history: tr.annotation(Transaction.addToHistory),
			applied: tr.annotation(inkApplied), changed: tr.docChanged, effects: tr.effects.length,
			links: effects(tr).flatMap(op => op.type === "attach"
				? [[op.id, op.before?.target.from, op.after?.target.from]] : []),
			ink: effects(tr).map(op => op.type), scroll: tr.scrollIntoView,
		}));
		return { before, after, steps, accepted, snapshots: snapshots - snapshotStart, history: steps.filter(s => s.event === direction) };
	}

	if (setup === "held") await edit(A, A + 5, "delta");
	overlay.attachAt(path, ID, members.slice(), targetAt(DOC, A, A + 5, "range"), { x: 0, y: 4 * LH }, false);
	if (setup === "held") overlay.resolveAttachedText(path);
	await drain();
	premise(anchors.writesAttachments && rec.pageId === pageId && undoDepth(state) === 0, "page, writer and empty history");
	premise(record()?.target.text === "alpha" && held() === (setup === "held"), "A load status");
	if (setup === "collapsed") await edit(A, A + 5, "");
	await edit(state.doc.length, state.doc.length, "suffix", true);
	const prefixChange = state.changes({ from: PREFIX, insert: "plus" });
	if (prepareReplay) {
		dispatch({ changes: prefixChange, annotations: isolateHistory.of("full") });
		await drain();
		const undoPrefix = await press("undo");
		premise(undoPrefix.after.doc === DOC + "suffix" && redoDepth(state) === 1, "prefix waiting in the other tree");
	}
	const prior = inspect(), toB = text().indexOf("bravo");
	premise(prior.link?.target.from === A && prior.link.target.to === (setup === "collapsed" ? A : A + 5)
		&& prior.follows === (setup === "ordinary") && prior.held === (setup === "held"), "A range, point or hold");
	premise(undoDepth(state) === 1 && redoDepth(state) === (prepareReplay ? 1 : 0) && text().endsWith("suffix"), "isolated suffix");
	const start = transactions.length;
	premise(overlay.dropAttachPin(ID, { x: 16, y: view.lineBlockAt(toB).top + 3 }), "drop requested");
	await drain();
	const afterDrop = inspect(), dragTr = transactions[start];
	premise(dragTr && transactions.length === start + 1 && !dragTr.docChanged && dragTr.annotation(inkApplied)
		&& dragTr.annotation(isolateHistory) === "full" && effects(dragTr).length === 1, "one isolated live drop");
	const op = effects(dragTr)[0];
	premise(op?.type === "attach" && op.before?.target.from === A && op.after?.target.from === toB
		&& op.settle && overlay.opPath(op) === path, "A to B, settled members and live identity");
	premise(afterDrop.link?.target.from === toB && afterDrop.link.target.to === toB + 5
		&& afterDrop.link.target.text === "bravo" && afterDrop.link.target.kind === "range"
		&& afterDrop.follows && !afterDrop.held && afterDrop.saves > prior.saves
		&& afterDrop.shown === prior.shown && afterDrop.stored === prior.stored
		&& undoDepth(state) === 2 && !redoDepth(state), "settled B above suffix");

	async function prefix(local = false, replace = false) {
		const before = inspect();
		await edit(PREFIX, PREFIX + (replace ? 4 : 0), "plus", local);
		const after = inspect(), delta = replace ? 0 : 4;
		const target = after.link?.target;
		premise(target && before.link && target.from === before.link.target.from + delta
			&& target.to === before.link.target.to + delta && text().slice(target.from, target.to) === target.text
			&& after.link?.strokeIds.join() === members.join() && after.follows && !after.held
			&& after.stored === before.stored && after.shown === before.shown
			&& after.link.ref.y === before.link.ref.y && after.link.ref.x === before.link.ref.x
			&& after.depth.join() === (local ? "3,0" : before.depth.join())
			&& transactions.at(-1)?.annotation(Transaction.addToHistory) === (local ? undefined : false),
		"prefix mapped the live group once, preserved ink, layout and expected history");
		return after;
	}

	async function foreign(change: "retarget" | "remove" | "same words" | "changed group") {
		const initial = inspect();
		if (change === "same words") {
			const b = record()!, at = text().lastIndexOf("bravo");
			premise(at > b.target.from, "a second bravo");
			inlineInk.setAttachments(path, [{ ...b, target: { ...b.target, from: at, to: at + 5 } }], false);
		} else if (change === "changed group") {
			inlineInk.setAttachments(path, [{ ...record()!, strokeIds: ["one"] }], false);
		} else if (change === "retarget") {
			const other = { ...record()!, target: targetAt(text(), C, C + 5, "range"), ref: { x: 0, y: 8 * LH } };
			inlineInk.setAttachments(path, [other], false);
		} else {
			inlineInk.takeLive(path, members.slice());
			inlineInk.setAttachments(path, [], false);
		}
		anchors.follow.setList(inlineInk.attachments(path));
		const measured = anchors.follow.counts.groupsMeasured;
		if (change !== "remove") overlay.requestFollowMeasure();
		await drain();
		const adopted = inspect();
		premise(measures.length === 0 && adopted.depth.join() === "2,0" && adopted.doc === initial.doc
			&& adopted.saves === initial.saves, "adoption left the drag next with no pending measure or save");
		if (change === "same words") {
			premise(adopted.link?.target.from === text().lastIndexOf("bravo"), "other bravo adopted");
		} else if (change === "changed group") {
			premise(adopted.link?.strokeIds.join() === "one", "other membership adopted");
		} else if (change === "remove") {
			premise(!adopted.link && !ink().length && !inlineInk.attachments(path).length
				&& adopted.shown === "[]", "removed group and members");
		} else {
			const c = adopted.link;
			premise(c && c.id === ID && c.target.from === C && c.target.to === C + 5
				&& c.target.kind === "range" && c.target.text === "cider" && text().slice(C, C + 5) === "cider"
				&& c.strokeIds.join() === members.join() && ink().map(s => s.id).join() === members.join()
				&& c.ref.x === 0 && c.ref.y === 8 * LH && adopted.follows && !adopted.held,
			"same members at C [320,325)");
			premise(anchors.follow.counts.groupsMeasured > measured
				&& adopted.correction?.dx === 0 && adopted.correction.dy === 0
				&& adopted.shown === prior.shown && adopted.stored === prior.stored,
			"C measured at zero correction with original points");
		}
		return adopted;
	}
	async function outside(spec: TransactionSpec) {
		const start = transactions.length;
		dispatch(spec);
		await drain();
		premise(transactions.slice(start).some(tr => tr.docChanged && tr.annotation(Transaction.addToHistory) === false)
			&& depth().join() === "2,0", "only the drag above the typed word");
		return inspect();
	}
	return { prior, afterDrop, press, prefix, edit, inspect, foreign, outside, prefixChange, view };
}

type Rig = Awaited<ReturnType<typeof drag>>;
type Press = Awaited<ReturnType<Rig["press"]>>;

function linkStep(p: Press, from: number, word: string, depths: number[], setup: Setup = "ordinary") {
	const { before, after } = p;
	expect.soft(p.accepted).toBe(true);
	expect.soft(p.snapshots).toBe(1);
	expect.soft(p.history.map(s => s.ink)).toEqual([["attach"]]);
	expect.soft(p.steps.some(s => s.changed)).toBe(false);
	expect.soft(after.depth).toEqual(depths);
	expect.soft(after.doc).toBe(before.doc);
	expect.soft(after.navigation).toEqual(before.navigation);
	expect.soft(after.link).toMatchObject({ id: ID, strokeIds: members,
		target: { kind: "range", text: word, from, to: setup === "collapsed" ? from : from + 5 } });
	expect.soft(after.held).toBe(setup === "held");
	expect.soft(after.follows).toBe(setup === "ordinary");
	if (setup === "ordinary") expect.soft(after.doc.slice(from, from + 5)).toBe(word);
	else expect.soft(after.doc).not.toContain(word);
	expect.soft(after.shown).toEqual(before.shown);
	expect.soft(after.stored).toEqual(before.stored);
	expect.soft(after.link?.ref).toEqual({ x: 0, y: word === "alpha" ? 4 * LH : 6 * LH });
	expect.soft(after.saves).toBeGreaterThan(before.saves);
}

it("an outside prefix leaves the drag next and one press each returns mapped A then mapped B", async () => {
	const r = await drag();
	const shifted = await r.prefix();
	premise(shifted.doc === DOC.slice(0, PREFIX) + "plus" + DOC.slice(PREFIX) + "suffix"
		&& shifted.link?.target.from === 244 && shifted.depth.join() === "2,0", "shifted B and intact suffix");
	const back = await r.press("undo");
	const forward = await r.press("redo");
	linkStep(back, 164, "alpha", [1, 1]);
	linkStep(forward, 244, "bravo", [2, 0]);
	expect.soft(forward.after.doc).toBe(shifted.doc);
});

for (const change of ["none", "same length"] as const) {
	it("keeps one step per press with offset change " + change, async () => {
		const r = await drag();
		if (change === "same length") await r.prefix(false, true);
		linkStep(await r.press("undo"), A, "alpha", [1, 1]);
		linkStep(await r.press("redo"), B, "bravo", [2, 0]);
	});
}

it("a prefix in this history is its own step on either side of the drag", async () => {
	const r = await drag();
	const shifted = await r.prefix(true);
	const first = await r.press("undo");
	expect(first.after.doc).toBe(r.afterDrop.doc);
	expect(first.after.link).toEqual(r.afterDrop.link);
	expect(first.after.depth).toEqual([2, 1]);
	linkStep(await r.press("undo"), A, "alpha", [1, 2]);
	linkStep(await r.press("redo"), B, "bravo", [2, 1]);
	const last = await r.press("redo");
	expect(last.after.doc).toBe(shifted.doc);
	expect(last.after.link).toEqual(shifted.link);
	expect(last.after.depth).toEqual([3, 0]);
});

it("Redo after a clean Undo and an outside prefix cannot also redo later typing", async () => {
	const r = await drag();
	const end = r.afterDrop.doc.length;
	await r.edit(end, end, "later", true);
	const typed = await r.press("undo");
	premise(typed.after.doc === r.afterDrop.doc && typed.after.depth.join() === "2,1", "later edit waiting on Redo");
	const clean = await r.press("undo");
	premise(clean.after.link?.target.from === A && clean.after.depth.join() === "1,2", "A restored before shift");
	const shifted = await r.prefix();
	premise(shifted.link?.target.from === 164 && shifted.depth.join() === "1,2", "drag still next on Redo");
	const forward = await r.press("redo");
	linkStep(forward, 244, "bravo", [2, 1]);
	expect.soft(forward.after.doc).toBe(shifted.doc);
});

for (const shift of [false, true]) {
	it("restores deleted A as a point without bringing back text, outside prefix " + shift, async () => {
		const r = await drag("collapsed");
		if (shift) await r.prefix();
		const delta = shift ? 4 : 0;
		const back = await r.press("undo");
		const forward = await r.press("redo");
		linkStep(back, A + delta, "alpha", [1, 1], "collapsed");
		linkStep(forward, B - 5 + delta, "bravo", [2, 0]);
		expect.soft(forward.after.doc).not.toContain("alpha");
		const copy = decodeCopy(back.after);
		const missing = resolveAttachments(copy.data.attachments ?? [], back.after.doc);
		expect.soft(missing.status.get(ID)).toBe("needs-reattachment");
		expect.soft(missing.list).toMatchObject([{ id: ID, strokeIds: members,
			target: { text: "alpha", from: A + delta, to: A + delta } }]);
	});
}

it("a real hold from missing words carries both targets through the prefix", async () => {
	const r = await drag("held");
	await r.prefix();
	linkStep(await r.press("undo"), 164, "alpha", [1, 1], "held");
	linkStep(await r.press("redo"), 244, "bravo", [2, 0]);
});

function spentPress(p: Press, other: ReturnType<Rig["inspect"]>, direction: "undo" | "redo",
	sequence: ("attach" | "text")[], from: number[], to: number[], beforeText: string, afterText: string) {
	expect.soft(p.accepted).toBe(true);
	expect.soft(p.before.depth).toEqual(from);
	expect.soft(p.after.depth).toEqual(to);
	expect.soft(p.before.doc).toBe(beforeText);
	expect.soft(p.after.doc).toBe(afterText);
	const historyEvents = p.steps.filter(s => s.event === "undo" || s.event === "redo");
	expect.soft(historyEvents.map(s => [s.event, s.ink, s.changed, s.links])).toEqual(sequence.map(kind =>
		kind === "text" ? [direction, [], true, []] :
			[direction, ["attach"], false, [[ID, direction === "undo" ? B : A, direction === "undo" ? A : B]]]));
	const restores = p.steps.filter(s => s.event !== "undo" && s.event !== "redo");
	expect.soft(restores.map(s => [s.history, s.changed, s.ink])).toEqual(
		sequence.includes("attach") ? [[false, false, []]] : []);
	expect.soft(p.snapshots).toBe(sequence.includes("attach") ? 1 : 0);
	for (const state of [p.before, p.after]) {
		expect.soft(state.bytes).toBe(other.bytes);
		expect.soft(state.stored).toBe(other.stored);
		expect.soft(state.shown).toBe(other.shown);
		expect.soft(state.link).toEqual(other.link);
		expect.soft(state.saves).toBe(other.saves);
	}
}

for (const change of ["retarget", "remove"] as const) {
	it("never overwrites other-device ink on a spent drag: " + change, async () => {
		const r = await drag();
		const other = await r.foreign(change);
		const back = await r.press("undo");
		const forward = await r.press("redo");
		const spentRedo = await r.press("redo");
		spentPress(back, other, "undo", ["attach", "text"], [2, 0], [0, 2], other.doc, DOC);
		spentPress(forward, other, "redo", ["text"], [0, 2], [1, 1], DOC, other.doc);
		spentPress(spentRedo, other, "redo", ["attach"], [1, 1], [2, 0], other.doc, other.doc);
	});
}

function decodeCopy(point: ReturnType<Rig["inspect"]>) {
	const raw = JSON.parse(point.bytes) as { pageId?: unknown };
	premise(typeof raw.pageId === "string" && raw.pageId.length > 0
		&& raw.pageId === point.navigation.page, "raw page ID before fallback");
	const decoded = parsePage(point.bytes, "unexpected-fallback");
	premise(!decoded.recovered && !decoded.damaged && decoded.futureVersion === undefined
		&& decoded.data.pageId === raw.pageId, "intact current page with original ID");
	return decoded;
}

it("independent sidecar copies at B, Undo and Redo resolve and follow the right word", async () => {
	const r = await drag();
	const b = await r.prefix();
	const a = (await r.press("undo")).after;
	const again = (await r.press("redo")).after;
	for (const [point, word, from] of [[b, "bravo", 244], [a, "alpha", 164], [again, "bravo", 244]] as const) {
		const decoded = decodeCopy(point);
		expect.soft(decoded.data.strokes.map(s => [s.id, s.points])).toEqual(
			(JSON.parse(point.stored) as InkStroke[]).map(s => [s.id, s.points]));
		for (const extra of ["", "added row\n"]) {
			const doc = point.doc.slice(0, 204) + extra + point.doc.slice(204);
			const { list, status } = resolveAttachments(decoded.data.attachments ?? [], doc);
			const reopened = list[0] as AttachmentRecord | undefined;
			expect.soft(status.get(ID)).toBe("resolved");
			expect.soft(reopened?.strokeIds).toEqual(members);
			const pos = from + (word === "bravo" ? extra.length : 0);
			expect.soft(reopened?.target).toMatchObject({ text: word, from: pos, to: pos + 5 });
			expect.soft(doc.slice(pos, pos + 5)).toBe(word);
		}
	}
});

it("a remote text merge with local-only Undo leaves just the drag next", async () => {
	const r = await drag();
	const sync = Annotation.define<unknown>();
	const merged = await r.outside({
		changes: [{ from: PREFIX, to: PREFIX, insert: "plus" }],
		annotations: [sync.of(r.view), Transaction.addToHistory.of(false), Transaction.remote.of(true)],
	});
	premise(merged.link?.target.from === B + 4 && merged.doc.endsWith("suffix"), "remote insertion reached B");
	linkStep(await r.press("undo"), A + 4, "alpha", [1, 1]);
	linkStep(await r.press("redo"), B + 4, "bravo", [2, 0]);
});

it("a separate undo tree can replay a text change after the drag without recording it", async () => {
	const r = await drag("ordinary", true);
	const moved = await r.outside({ changes: r.prefixChange, annotations: [Transaction.addToHistory.of(false)] });
	premise(moved.link?.target.from === B + 4 && moved.doc.endsWith("suffix"), "prefix replayed");
	linkStep(await r.press("undo"), A + 4, "alpha", [1, 1]);
	linkStep(await r.press("redo"), B + 4, "bravo", [2, 0]);
});

it("a change near each end maps the two words independently and keeps their new context", async () => {
	const r = await drag();
	await r.edit(A + 7, A + 7, "near");
	await r.edit(B - 3, B - 3, "by");
	const moved = r.inspect();
	premise(moved.link?.target.from === B + 6 && moved.link.target.before.includes("by"), "context updated");
	const back = await r.press("undo"), forward = await r.press("redo");
	linkStep(back, A, "alpha", [1, 1]);
	linkStep(forward, B + 6, "bravo", [2, 0]);
	expect.soft(back.after.link?.target).toEqual(targetAt(moved.doc, A, A + 5, "range"));
	expect.soft(forward.after.link).toEqual(moved.link);
});

it("when A disappears after the drop Undo returns to its mapped point without restoring A", async () => {
	const r = await drag();
	await r.edit(A, A + 5, "");
	await r.prefix();
	linkStep(await r.press("undo"), A + 4, "alpha", [1, 1], "collapsed");
	linkStep(await r.press("redo"), B - 1, "bravo", [2, 0]);
});

for (const change of ["same words", "changed group", "remove"] as const) {
	it("a shifted step stays spent after another device changes ink: " + change, async () => {
		const r = await drag();
		await r.prefix();
		if (change === "same words") await r.edit(B + 14, B + 14, " ".repeat(70) + "bravo" + " ".repeat(36));
		const other = await r.foreign(change);
		const back = await r.press("undo");
		const typed = await r.press("redo");
		const spent = await r.press("redo");
		expect([back.after.depth, typed.after.depth, spent.after.depth]).toEqual([[0, 2], [1, 1], [2, 0]]);
		for (const p of [back, typed, spent]) {
			expect.soft(p.accepted).toBe(true);
			expect.soft(p.after.bytes).toBe(other.bytes);
			expect.soft(p.after.shown).toBe(other.shown);
			expect.soft(p.after.saves).toBe(other.saves);
		}
	});
}

for (const inside of [true, false]) {
	it("keeps the last target when B is deleted after a change " + (inside ? "inside" : "nearby"), async () => {
		const r = await drag();
		const at = B + (inside ? 1 : 6);
		await r.edit(at, at, inside ? "x" : "near");
		const updated = r.inspect().link!.target;
		premise(inside ? updated.text === "bxravo" : updated.after.includes("near"), "B updated");
		await r.edit(B, updated.to, "");
		const point = r.inspect();
		premise(point.link?.target.from === B && point.link.target.to === B && !point.held && !point.follows
			&& point.depth.join() === "2,0", "B collapsed with drag next");
		linkStep(await r.press("undo"), A, "alpha", [1, 1]);
		const forward = await r.press("redo");
		linkStep(forward, B, updated.text, [2, 0], "collapsed");
		expect.soft(forward.after.link).toEqual(point.link);
	});
}

it("keeps the original held word when only its context changed", async () => {
	const r = await drag("held");
	await r.edit(A + 6, A + 7, "x");
	linkStep(await r.press("undo"), A, "alpha", [1, 1], "held");
	linkStep(await r.press("redo"), B, "bravo", [2, 0]);
});

it("recognizes a live word found again after deletion and reinsertion", async () => {
	const r = await drag();
	await r.edit(B, B + 5, "");
	await r.edit(B, B, "bravo");
	premise(r.inspect().link?.target.from === B && r.inspect().follows, "live B found again");
	linkStep(await r.press("undo"), A, "alpha", [1, 1]);
	linkStep(await r.press("redo"), B, "bravo", [2, 0]);
});

it("maps the reinserted end through another outside edit while Redo waits", async () => {
	const r = await drag();
	await r.edit(B, B + 5, "");
	await r.edit(B, B, "bravo");
	linkStep(await r.press("undo"), A, "alpha", [1, 1]);
	await r.prefix();
	linkStep(await r.press("redo"), B + 4, "bravo", [2, 0]);
	linkStep(await r.press("undo"), A + 4, "alpha", [1, 1]);
});

it("keeps refreshed context through a round trip then deletion of the live end", async () => {
	const r = await drag();
	await r.edit(B + 6, B + 6, "near");
	linkStep(await r.press("undo"), A, "alpha", [1, 1]);
	linkStep(await r.press("redo"), B, "bravo", [2, 0]);
	await r.edit(B, B + 5, "");
	const point = r.inspect();
	premise(point.link?.target.after.includes("near") && !point.follows, "B kept its new context");
	linkStep(await r.press("undo"), A, "alpha", [1, 1]);
	const again = await r.press("redo");
	linkStep(again, B, "bravo", [2, 0], "collapsed");
	expect.soft(again.after.link).toEqual(point.link);
});
