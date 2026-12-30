import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { InkOverlayPlugin, inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const NOTE = "audit-6-1.md";
const PID = "audit-6-1-pid";
const FINAL = `.handwriting/${PID}.json`;
const LINE = 24;

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2,
		points: [{ x: 10, y, pressure: 0.5, t: 0 }, { x: 20, y: y + 10, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y, width: 10, height: 10 }, createdAt: 1,
	} as InkStroke;
}

function diskYs(fake: FakeAdapter): Record<string, number> | null {
	const text = fake.files.get(FINAL);
	if (text === undefined) return null;
	const out: Record<string, number> = {};
	for (const s of parsePage(text, PID).data.strokes) out[s.id] = s.points[0]!.y;
	return out;
}
function memYs(): Record<string, number> {
	const out: Record<string, number> = {};
	for (const s of inlineInk.strokes(NOTE)) out[s.id] = s.points[0]!.y;
	return out;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
});
afterEach(() => {
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function scenario(afterRelease: () => void): Promise<FakeAdapter> {
		const fake = new FakeAdapter();
		const store = new PageStore({ vault: { adapter: fake } } as never);
		const host: InlineInkHost = {
			readPageId: (p) => (p === NOTE ? PID : null),
			claimId: async () => ({ pageId: PID }),
			loadSidecar: (id) => store.load(id),
			scheduleSidecar: (id, page) => store.schedule(id, page),
			scheduleSidecarNow: (id, page) => store.saveNow(id, page),
			notify() {},
		};
		const page = emptyPage(PID);
		page.surface = "inline";
		page.strokes = [stroke("above", 40), stroke("below", 200)];
		fake.externalWrite(FINAL, serializePage(page));
		inlineInk.attachHost(host);
		await inlineInk.ensureLoaded(NOTE);
		expect(memYs()).toEqual({ above: 40, below: 200 });

		const state = EditorState.create({ doc: "line one\nline two\nline three\nline four\n" });
		const overlay = Object.create(InkOverlayPlugin.prototype) as any;
		Object.assign(overlay, {
			filePath: () => NOTE,
			camera: { screenToWorld: (x: number, y: number) => ({ x, y }) },
			damage: { addRect() {}, addAll() {} },
			scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
			spaceFeedbackRaf: null, spacePreview: null, spaceHoverY: null,
			view: { get state() { return state; }, dispatch: () => { throw new Error("no dispatch expected on a zero snap"); } },
		});

		inlineInk.save(NOTE);
		await vi.advanceTimersByTimeAsync(100);

		const plan = { y: 100, from: state.doc.line(3).from, lineHeight: LINE, text: true };
		overlay.spacePlan = { ...plan, doc: state.doc };
		overlay.spaceHistoryIdentity = inlineInk.captureHistoryIdentity(NOTE);
		overlay.spaceLineY = plan.y;
		overlay.spaceFromY = 100;
		overlay.spaceTotalDy = 0;
		overlay.spaceIds = ["below"];
		overlay.spaceBounds = { x: 10, y: 200, width: 10, height: 10 };

		overlay.spaceMove([{ x: 50, y: 110, pressure: 0.5, t: 0 }]);
		expect([memYs(), overlay.spaceTotalDy]).toEqual([{ above: 40, below: 200 }, 10]);

		await vi.advanceTimersByTimeAsync(700);
		expect(diskYs(fake)).toEqual({ above: 40, below: 200 });

		overlay.spaceUp();
		expect(memYs()).toEqual({ above: 40, below: 200 });

		afterRelease();
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
		return fake;
}

describe("InkOverlay-6-1: zero-snap insert-space release vs a mid-drag debounced write", () => {
	it("disk matches memory after a zero-snap release whose drag overlapped a queued write", async () => {
		const fake = await scenario(() => {});
		expect(diskYs(fake), "sidecar on disk after the zero-snap release").toEqual(memYs());
	});
	it("control: the same sequence plus the save rollbackSpaceMove makes (:10430) ends with disk == memory", async () => {
		const fake = await scenario(() => inlineInk.save(NOTE));
		expect(diskYs(fake)).toEqual(memYs());
	});
});
