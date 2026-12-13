// One stroke turned 180 degrees by the lasso knob, as the lift writes it, gets its copy: the ink key sees the turn.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutoSvgCopy, inkKey, type AutoSvgCopyHost } from "./AutoSvgCopy";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inkToSvg } from "../ink/SvgExport";
import { beginTransform, stepTransform, transformedShape } from "../inline/LassoTransform";

const ID = "page-turn";
const NOTE = "Turn.md";

function arrow(): InkStroke {
	const points = [
		{ x: 100, y: 200, pressure: 0.3, t: 0 },
		{ x: 140, y: 205, pressure: 0.5, t: 8 },
		{ x: 180, y: 230, pressure: 0.7, t: 16 },
		{ x: 170, y: 260, pressure: 0.6, t: 24 },
	];
	const width = 3;
	return { id: "arrow", tool: "pen", color: "#1e1e1e", width, points, bbox: computeBBox(points, width * 2), createdAt: 1 };
}

/** The knob dragged from above the box to below it, Shift on a mouse: the lift's stroke and the step's angle. */
function turned(s: InkStroke): { stroke: InkStroke; angle: number } {
	const b = s.bbox;
	const cx = b.x + b.width / 2;
	const g = beginTransform(b, "rotate", { x: cx, y: b.y - 20 }, 1);
	const t = stepTransform(g, { x: cx + 0.5, y: b.y + b.height + 20 }, { shift: true, input: "mouse" });
	return { stroke: { ...s, ...transformedShape(s, t, 0) }, angle: t.angle };
}

function shifted(s: InkStroke): InkStroke {
	const points = s.points.map((p) => ({ ...p, x: p.x + 30 }));
	return { ...s, points, bbox: computeBBox(points, s.width * 2) };
}

function rig(ink: { now: InkStroke[] }) {
	const files = new Map<string, string>();
	const writes: string[] = [];
	const host: AutoSvgCopyHost = {
		enabled: () => true,
		pathForPageId: (id) => (id === ID ? NOTE : null),
		pageIdForPath: (p) => (p === NOTE ? ID : null),
		noteExists: (p) => p === NOTE,
		strokes: () => ink.now,
		noteInk: () => ink.now,
		landedStamp: () => "stamp-1",
		hasQueuedWrite: () => false,
		watchPens: () => {},
		pensDown: () => false,
		untilPensUp: async () => {},
		exists: async (p) => files.has(p),
		read: async (p) => files.get(p)!,
		stat: async (p) => (files.has(p) ? { mtime: 1, size: files.get(p)!.length } : null),
		create: async (p, t) => {
			files.set(p, t);
			writes.push(p);
		},
		modify: async (p, t) => {
			files.set(p, t);
			writes.push(p);
		},
		loadOwed: () => null,
		saveOwed: () => {},
	};
	return { copier: new AutoSvgCopy(host), writes };
}

async function run(): Promise<void> {
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

/** The note read holding the arrow, then its ink set to `change` and saved, then the note left: copies written. */
async function copiesAfter(change: InkStroke): Promise<number> {
	const ink = { now: [arrow()] };
	const r = rig(ink);
	r.copier.activeChanged(NOTE);
	r.copier.inkRead(ID, [arrow()]);
	ink.now = [change];
	r.copier.markOwed(ID);
	r.copier.activeChanged("Other.md");
	await run();
	r.copier.dispose();
	return r.writes.length;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("a stroke turned 180 degrees by the lasso knob, Shift on a mouse, gets its copy", async () => {
	const a = arrow();
	const { stroke: r, angle } = turned(a);
	const moved = Math.hypot(r.points[0]!.x - a.points[0]!.x, r.points[0]!.y - a.points[0]!.y);
	const movedCopies = await copiesAfter(shifted(a));
	const turnCopies = await copiesAfter(r);
	expect(angle, "control: the snapped step is a half turn").toBeCloseTo(Math.PI, 12);
	expect(moved, "control: the turn moves the first point").toBeGreaterThan(50);
	expect(inkToSvg([r]), "control: the export of the turned stroke differs").not.toBe(inkToSvg([a]));
	expect(movedCopies, "control: a moved stroke gets its copy").toBe(1);
	expect.soft(inkKey([r]), "the ink key sees the turn").not.toBe(inkKey([a]));
	expect.soft(turnCopies, "the turned stroke gets its copy").toBe(1);
});
