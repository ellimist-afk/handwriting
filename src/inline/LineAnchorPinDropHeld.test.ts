/**
 * A pin dropped, or Attach tapped, while a zoom still holds the page: the read made then is refused, so it is kept and
 * read again once the zoom lets go. A bare overlay with the real drop, Attach and pinch-end follow; a fake view whose
 * measures wait for the cell to run them, and a word read that refuses while the zoom holds, as the app's does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Text, type TransactionSpec } from "@codemirror/state";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { toggleAttach } from "./AttachDecoration";
import type { InkOp } from "./InkHistory";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { clearInlinePenTrace, formatInlinePenTrace } from "./InlinePenRouterTrace";
import { mountOverlay } from "./mountRig.test.util";

const notices: string[] = [];
vi.mock("obsidian", async (importOriginal) => {
	const actual = await importOriginal<typeof import("obsidian")>();
	return { ...actual, Notice: class { constructor(message: string) { notices.push(message); } } };
});

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});

const SIG = { width: 892, fontPx: 26, charWidth: 14 };
const LINES = 60;
const LH = 40;
const DOC_TEXT = Text.of(Array.from({ length: LINES }, (_, i) => `line ${i + 1} words`));
const FREE_LINE = 50;

const topOf = (line: number) => (line - 1) * LH;

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

/** Group n (from 1): two strokes on line 4n - 1, attached to that line's words. */
function group(n: number): { record: AttachmentRecord; strokes: InkStroke[] } {
	const line = 4 * n - 1, top = topOf(line), l = DOC_TEXT.line(line), id = `g${n}`;
	const strokes = [strokeAt(`${id}a`, 10, top + 5), strokeAt(`${id}b`, 40, top + 10)];
	const record: AttachmentRecord = {
		v: 1, id, strokeIds: strokes.map((s) => s.id), target: targetAt(DOC_TEXT.toString(), l.from, l.to, "range"), ref: { x: 6, y: top + 12 },
		layout: { width: 892, font: 26 }, probe: { id: strokes[0]!.id, x: 10, y: top + 9 },
	};
	return { record, strokes };
}

type Measure = { read: () => unknown; write: (m: unknown) => void };

/**
 * Two groups and a loose stroke on line 50, on `path`, under a bare overlay whose measures wait in `measures`.
 * `mounted`: a really mounted overlay to seed instead; its editor's elements and its container stay.
 */
function rig(path: string, mounted?: InkOverlayPlugin) {
	const groups = [group(1), group(2)];
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: groups.map((g) => g.record) };
	rec.strokes = [...groups.flatMap((g) => g.strokes), strokeAt("free", 10, topOf(FREE_LINE) + 5)];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const layout = (): LineLayout => ({ lines: DOC_TEXT.lines, lineText: (n) => DOC_TEXT.line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, LINES);
	anchors.drawn(1, LINES, true, true);
	for (const s of inlineInk.strokes(path)) anchors.anchorNew(path, s);
	anchors.strokesFor(path, inlineInk.strokes(path));
	const sent: TransactionSpec[] = [];
	const measures: Measure[] = [];
	const selection = new SelectionModel();
	const lineOf = (pos: number) => view.state.doc.lineAt(pos).number;
	const base = (mounted as unknown as { view: { state: object; dom: unknown } } | undefined)?.view;
	const view = {
		...base,
		scaleY: 1,
		defaultLineHeight: LH,
		state: { ...base?.state, doc: DOC_TEXT as Text },
		viewport: { from: 0, to: DOC_TEXT.length },
		dom: base ? base.dom : { isConnected: true },
		lineBlockAt: (pos: number) => { const n = lineOf(pos), l = view.state.doc.line(n); return { from: l.from, to: l.to, top: topOf(n), bottom: topOf(n) + LH }; },
		lineBlockAtHeight: (h: number) => {
			const n = Math.min(LINES, Math.max(1, Math.floor(h / LH) + 1)), l = view.state.doc.line(n);
			return { from: l.from, to: l.to, top: topOf(n), bottom: topOf(n) + LH };
		},
		requestMeasure: (m: Measure) => { measures.push(m); },
		dispatch: (spec: TransactionSpec) => sent.push(spec),
	};
	const overlay = mounted ?? (Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin);
	let file: string | null = path;
	Object.assign(overlay, {
		lineAnchorState: anchors,
		view,
		fontZoom: 1,
		pinchRefScale: null,
		pinchPreview: false,
		retiring: false,
		...(mounted ? {} : { container: null }),
		// The app's word read refuses while the zoom holds the page (followRefAt).
		followRefAt: (pos: number) => (overlay.pinchHeld() ? null : { x: 6, y: topOf(lineOf(pos)) + 12 }),
		selectionBounds: () => {
			const ids = new Set(selection.strokeIds), boxes = inlineInk.strokes(path).filter((s) => ids.has(s.id)).map((s) => s.bbox);
			if (boxes.length === 0) return null;
			const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
			return { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
		},
		filePath: () => file,
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: () => {},
		scheduleRepaint: () => {},
		repaintPath: () => {},
		redrawSelectionUI: () => {},
		refreshStrip: () => {},
		lineAnchorsMoved: () => {},
		currentIndexes: () => [],
		frontierCache: { invalidate: () => {} },
		spaceSnapshot: null,
		selection,
	});
	anchors.follow.setList(inlineInk.attachments(path));
	anchors.follow.measure({ inView: () => true, refAt: (pos: number) => ({ x: 6, y: topOf(lineOf(pos)) + 12 }), blockTop: (pos: number) => topOf(lineOf(pos)) });
	/** CodeMirror's measure: every waiting read, then every write; a request a write makes runs in the same measure. */
	const measure = () => {
		for (let i = 0; i < 6 && measures.length > 0; i++) {
			const now = measures.splice(0);
			const got = now.map((m) => m.read());
			now.forEach((m, k) => m.write(got[k]));
		}
	};
	/** The zoom takes the page (a preview frame is up). */
	const hold = () => { (overlay as unknown as { pinchPreview: boolean }).pinchPreview = true; };
	/** The settle replays the held reads with the zoom still holding the page, then lets go and reads attached ink. */
	const end = async () => {
		measure();
		(overlay as unknown as { pinchPreview: boolean }).pinchPreview = false;
		overlay.followPinchEnded();
		measure();
		await flush();
	};
	const drop = (id: string, line: number) => overlay.dropAttachPin(id, { x: 300, y: topOf(line) + LH / 2 });
	const steps = () => sent.filter((s) => ops(s).length > 0).length;
	const targetOf = (id: string) => (inlineInk.attachments(path).find((a) => a.id === id) as AttachmentRecord | undefined)?.target ?? null;
	const lineText = (line: number) => DOC_TEXT.line(line).text;
	return { overlay, view, anchors, selection, measures, measure, hold, end, drop, steps, targetOf, lineText, path, setFile: (f: string | null) => { file = f; } };
}

const ops = (spec: TransactionSpec): InkOp[] => [spec.effects ?? []].flat().map((e) => (e as { value: InkOp }).value).filter((v) => v && typeof v === "object" && "type" in v);
const flush = () => new Promise<void>((res) => queueMicrotask(res));

/**
 * The rig on a really mounted overlay: the real unmount and the real mount run on it. Its editor places no word, so a drop
 * reads the paragraph as the bare rig's does; the layout reads a remount asks for are not run, as there is no layout here.
 */
function mountedRig(path: string) {
	const m = mountOverlay(path);
	const r = rig(path, m.o as unknown as InkOverlayPlugin);
	Object.assign(r.view, { coordsAtPos: () => null });
	const life = InkOverlayPlugin.prototype as unknown as { unmount: () => void; mount: () => void };
	const remount = () => {
		const asked = r.measures.length;
		life.mount.call(r.overlay);
		r.measures.splice(asked);
	};
	return { ...r, unmount: () => life.unmount.call(r.overlay), remount, destroy: m.destroy };
}

describe("a pin dropped while the zoom holds the page", () => {
	it("is read again once the zoom lets go: the group hooks the line it was dropped on, in one history step", async () => {
		const r = rig("pin-held-hooks.md");
		r.hold();
		expect(r.drop("g2", 11), "the drop is taken").toBe(true);
		await r.end();
		expect(r.targetOf("g2"), "g2 hooks line 11").toMatchObject({ kind: "paragraph", text: r.lineText(11) });
		expect(r.steps(), "one history step").toBe(1);
	});

	it("the newest drop for a group wins, written once", async () => {
		const r = rig("pin-held-newest.md");
		r.hold();
		r.drop("g2", 5);
		r.drop("g2", 11);
		await r.end();
		expect(r.targetOf("g2"), "g2 hooks line 11, the second drop").toMatchObject({ kind: "paragraph", text: r.lineText(11) });
		expect(r.steps(), "one history step").toBe(1);
	});

	it("none is written twice: a second end writes nothing, and a drop at rest after it is written as today", async () => {
		const r = rig("pin-held-once.md");
		r.hold();
		r.drop("g2", 11);
		await r.end();
		expect(r.steps(), "the held drop is written once").toBe(1);
		await r.end();
		expect(r.steps(), "a second end writes nothing").toBe(1);
		r.drop("g2", 13);
		r.measure();
		await flush();
		expect(r.targetOf("g2"), "the drop at rest hooks line 13").toMatchObject({ kind: "paragraph", text: r.lineText(13) });
		expect(r.steps(), "the drop at rest is its own step").toBe(2);
	});

	it("the same document: an edit before the zoom lets go drops it; with no edit it hooks", async () => {
		const kept = rig("pin-held-doc-same.md");
		kept.hold();
		kept.drop("g2", 11);
		await kept.end();
		expect(kept.targetOf("g2"), "control: no edit, g2 hooks line 11").toMatchObject({ kind: "paragraph", text: kept.lineText(11) });
		const r = rig("pin-held-doc-edit.md");
		const before = r.targetOf("g2");
		r.hold();
		r.drop("g2", 11);
		r.view.state.doc = DOC_TEXT.replace(0, 0, Text.of(["x"]));
		await r.end();
		expect(r.targetOf("g2"), "an edit came first: g2 keeps its words").toEqual(before);
		expect(r.steps(), "nothing written").toBe(0);
	});

	it("the same file: a note switch before the zoom lets go drops it; on the same note it hooks", async () => {
		const kept = rig("pin-held-file-same.md");
		kept.hold();
		kept.drop("g2", 11);
		await kept.end();
		expect(kept.targetOf("g2"), "control: same note, g2 hooks line 11").toMatchObject({ kind: "paragraph", text: kept.lineText(11) });
		const r = rig("pin-held-file-switch.md");
		const before = r.targetOf("g2");
		r.hold();
		r.drop("g2", 11);
		r.setFile("another.md");
		await r.end();
		expect(r.targetOf("g2"), "another note came first: g2 keeps its words").toEqual(before);
		expect(r.steps(), "nothing written").toBe(0);
	});

	it("the same group: a group gone before the zoom lets go is not written; another kept drop still hooks", async () => {
		const r = rig("pin-held-group-gone.md");
		r.hold();
		r.drop("g1", 9);
		r.drop("g2", 11);
		inlineInk.setAttachments(r.path, inlineInk.attachments(r.path).filter((a) => a.id !== "g2"), false);
		r.anchors.follow.setList(inlineInk.attachments(r.path));
		await r.end();
		expect(r.targetOf("g1"), "control: g1 hooks line 9").toMatchObject({ kind: "paragraph", text: r.lineText(9) });
		expect(r.targetOf("g2"), "g2 is gone and stays gone").toBeNull();
		expect(r.steps(), "one history step, g1's").toBe(1);
	});

	it("an unmount drops it: the overlay retired before the zoom lets go writes nothing", async () => {
		const r = rig("pin-held-unmount.md");
		const before = r.targetOf("g2");
		r.hold();
		r.drop("g2", 11);
		r.measure();
		(r.overlay as unknown as { retiring: boolean }).retiring = true;
		await r.end();
		expect(r.targetOf("g2"), "g2 keeps its words").toEqual(before);
		expect(r.steps(), "nothing written").toBe(0);
	});

	it("a drop at rest is written when it is today: at its own measure, nothing kept for the end", async () => {
		const r = rig("pin-rest.md");
		r.drop("g2", 11);
		r.measure();
		await flush();
		expect(r.targetOf("g2"), "g2 hooks line 11 at its measure").toMatchObject({ kind: "paragraph", text: r.lineText(11) });
		expect(r.steps(), "one history step").toBe(1);
		await r.end();
		expect(r.steps(), "an end after it writes nothing").toBe(1);
	});

	it("a hold not ended 2 s after the drop was kept forgets it: held 3 s, then ended, nothing is written", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const r = rig("pin-held-life-out.md");
			const before = r.targetOf("g2");
			r.hold();
			r.drop("g2", 11);
			r.measure();
			vi.advanceTimersByTime(3000);
			await r.end();
			expect(r.targetOf("g2"), "g2 keeps its words").toEqual(before);
			expect(r.steps(), "nothing written").toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a hold ended inside 2 s still hooks: held 1.9 s, then ended", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const r = rig("pin-held-life-in.md");
			r.hold();
			r.drop("g2", 11);
			r.measure();
			vi.advanceTimersByTime(1900);
			await r.end();
			expect(r.targetOf("g2"), "g2 hooks line 11").toMatchObject({ kind: "paragraph", text: r.lineText(11) });
			expect(r.steps(), "one history step").toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("nothing is said: no notice at the drop or the end", async () => {
		const r = rig("pin-held-quiet.md");
		notices.length = 0;
		r.hold();
		r.drop("g2", 11);
		await r.end();
		expect(notices, "no notice").toEqual([]);
	});
});

describe("the bug report's record", () => {
	const pinRows = () => formatInlinePenTrace().split("\n").filter((l) => / {2}pin-drop /.test(l)).map((l) => l.slice(l.lastIndexOf("  ") + 2).trim());
	const para = (line: number) => `paragraph ${DOC_TEXT.line(line).from}-${DOC_TEXT.line(line).to}`;
	const recording = async (body: () => Promise<void>) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		setDiagnosticsEnabled(true);
		clearInlinePenTrace();
		try {
			await body();
		} finally {
			setDiagnosticsEnabled(false);
			clearInlinePenTrace();
			vi.useRealTimers();
		}
	};

	it("writes one row per pin drop, once its end is known: held or at rest, kept or not, the end, and the target read", async () => {
		await recording(async () => {
			const r = rig("pin-rows.md");
			r.drop("g2", 11);
			r.measure();
			await flush();
			r.drop("g2", 11);
			r.measure();
			await flush();
			r.hold();
			r.drop("g1", 13);
			await r.end();
			r.hold();
			r.drop("g1", 9);
			r.measure();
			vi.advanceTimersByTime(3000);
			await r.end();
			expect(pinRows(), "four drops, four rows").toEqual([
				`at rest, hooked, ${para(11)}`,
				`at rest, same words, ${para(11)}`,
				`held, kept, then hooked, ${para(13)}`,
				"held, kept, then forgotten",
			]);
		});
	});

	it("writes a row for every other way out: not asked, no text, no place read, note changed, not written, a newer drop, a hold never ended", async () => {
		await recording(async () => {
			const r = rig("pin-rows-ends.md");
			const o = r.overlay as unknown as { followRefAt: unknown; attachAt: unknown };
			// A drop off every line reads half a row below: the row pitch needs the camera.
			Object.assign(r.overlay, { camera: { screenToWorld: (x: number, y: number) => ({ x, y }) }, cssScale: 1 });
			expect(r.drop("g9", 11), "no group g9: not asked").toBe(false);
			expect(r.drop("g2", LINES + 1), "below the last line: no text").toBe(false);
			const followRefAt = o.followRefAt;
			o.followRefAt = () => null;
			r.drop("g2", 11);
			r.measure();
			await flush();
			o.followRefAt = followRefAt;
			r.drop("g2", 11);
			r.measure();
			r.setFile("elsewhere.md");
			await flush();
			r.setFile(r.path);
			r.hold();
			r.drop("g2", 11);
			r.measure();
			r.view.state.doc = Text.of(DOC_TEXT.toJSON());
			await r.end();
			r.view.state.doc = DOC_TEXT;
			const attachAt = o.attachAt;
			o.attachAt = () => {};
			r.drop("g2", 11);
			r.measure();
			await flush();
			o.attachAt = attachAt;
			r.hold();
			r.drop("g1", 13);
			r.measure();
			r.drop("g1", 9);
			r.measure();
			await r.end();
			r.hold();
			r.drop("g2", 13);
			r.measure();
			vi.advanceTimersByTime(3000);
			expect(pinRows(), "each way out, one row").toEqual([
				"at rest, not asked",
				"at rest, no text",
				`at rest, no place read, ${para(11)}`,
				`at rest, note changed, ${para(11)}`,
				"held, kept, then note changed",
				`at rest, not written, ${para(11)}`,
				"held, kept, then forgotten",
				`held, kept, then hooked, ${para(9)}`,
				"held, kept, then forgotten",
			]);
		});
	});

	it("control: on a mounted overlay a kept drop hooks at the hold's end, and one left alone is forgotten at 2 s", async () => {
		await recording(async () => {
			const r = mountedRig("pin-mounted-control.md");
			try {
				r.hold();
				r.drop("g2", 11);
				r.measure();
				expect(r.steps(), "kept: nothing written while the zoom holds").toBe(0);
				await r.end();
				expect(r.targetOf("g2"), "g2 hooks line 11").toMatchObject({ kind: "paragraph", text: r.lineText(11) });
				r.hold();
				r.drop("g1", 13);
				r.measure();
				vi.advanceTimersByTime(2100);
				expect(pinRows(), "the kept drop hooked, the one left alone forgotten").toEqual([`held, kept, then hooked, ${para(11)}`, "held, kept, then forgotten"]);
			} finally {
				r.destroy();
			}
		});
	});

	it("an unmount drops a kept drop with no row: 2.1 s later nothing is written", async () => {
		await recording(async () => {
			const r = mountedRig("pin-unmount-rows.md");
			try {
				const before = r.targetOf("g2");
				r.hold();
				r.drop("g2", 11);
				r.measure();
				r.unmount();
				vi.advanceTimersByTime(2100);
				await flush();
				expect(r.targetOf("g2"), "g2 keeps its words").toEqual(before);
				expect(r.steps(), "nothing written").toBe(0);
				expect(pinRows(), "no row").toEqual([]);
			} finally {
				r.destroy();
			}
		});
	});

	it("an unmount then a remount inside 2 s drops a kept drop with no row: the hold's end and 2.1 s write nothing", async () => {
		await recording(async () => {
			const r = mountedRig("pin-remount-rows.md");
			try {
				const before = r.targetOf("g2");
				r.hold();
				r.drop("g2", 11);
				r.measure();
				r.unmount();
				vi.advanceTimersByTime(500);
				r.remount();
				const live = r.overlay as unknown as { retiring: boolean; container: unknown };
				expect({ retiring: live.retiring, mounted: live.container !== null }, "control: the remount is live").toEqual({ retiring: false, mounted: true });
				vi.advanceTimersByTime(500);
				await r.end();
				vi.advanceTimersByTime(1100);
				await flush();
				expect(r.targetOf("g2"), "g2 keeps its words").toEqual(before);
				expect(r.steps(), "nothing written").toBe(0);
				expect(pinRows(), "no row").toEqual([]);
			} finally {
				r.destroy();
			}
		});
	});

	it("writes nothing while record is off", async () => {
		setDiagnosticsEnabled(false);
		clearInlinePenTrace();
		const r = rig("pin-rows-off.md");
		r.hold();
		r.drop("g2", 11);
		await r.end();
		expect(r.targetOf("g2"), "control: the drop hooks").toMatchObject({ kind: "paragraph", text: r.lineText(11) });
		expect(pinRows(), "no row").toEqual([]);
	});
});

describe("Attach tapped while the zoom holds the page", () => {
	it("is read again once the zoom lets go: the loose stroke attaches to its line, in one history step", async () => {
		const r = rig("attach-held.md");
		r.selection.selectExactly(["free"]);
		r.hold();
		expect(toggleAttach(r.overlay, inlineInk.attachments(r.path)), "the tap is taken").toBe("attached");
		await r.end();
		const made = inlineInk.attachments(r.path).filter((a) => (a as AttachmentRecord).strokeIds.includes("free"));
		expect(made.map((a) => (a as AttachmentRecord).target), "the loose stroke attaches to line 50").toMatchObject([{ kind: "paragraph", text: r.lineText(FREE_LINE) }]);
		expect(r.steps(), "one history step").toBe(1);
	});

	/** The loose stroke selected and Attach tapped while the zoom holds the page; the held read is made and kept. */
	const heldTap = (path: string) => {
		const r = rig(path);
		r.selection.selectExactly(["free"]);
		r.hold();
		expect(toggleAttach(r.overlay, inlineInk.attachments(r.path)), "the tap is taken").toBe("attached");
		r.measure();
		return r;
	};
	const loose = (r: ReturnType<typeof rig>) => inlineInk.attachments(r.path).filter((a) => (a as AttachmentRecord).strokeIds.includes("free"));

	it("the same selection: another stroke selected before the zoom lets go drops it; with the same selection it attaches", async () => {
		const kept = heldTap("attach-held-sel-same.md");
		await kept.end();
		expect(loose(kept).map((a) => (a as AttachmentRecord).target), "control: same selection, the loose stroke attaches to line 50").toMatchObject([{ kind: "paragraph", text: kept.lineText(FREE_LINE) }]);
		const r = heldTap("attach-held-sel-changed.md");
		const before = structuredClone(inlineInk.attachments(r.path));
		r.selection.selectExactly(["g1a"]);
		await r.end();
		expect(loose(r), "the selection changed: the loose stroke stays loose").toEqual([]);
		expect(inlineInk.attachments(r.path), "no attachment changed").toEqual(before);
		expect(r.steps(), "nothing written").toBe(0);
	});

	it("the same document: an edit before the zoom lets go drops it; with no edit it attaches", async () => {
		const kept = heldTap("attach-held-doc-same.md");
		await kept.end();
		expect(loose(kept).map((a) => (a as AttachmentRecord).target), "control: no edit, the loose stroke attaches to line 50").toMatchObject([{ kind: "paragraph", text: kept.lineText(FREE_LINE) }]);
		const r = heldTap("attach-held-doc-edit.md");
		const before = structuredClone(inlineInk.attachments(r.path));
		r.view.state.doc = DOC_TEXT.replace(0, 0, Text.of(["x"]));
		await r.end();
		expect(loose(r), "an edit came first: the loose stroke stays loose").toEqual([]);
		expect(inlineInk.attachments(r.path), "no attachment changed").toEqual(before);
		expect(r.steps(), "nothing written").toBe(0);
	});
});
