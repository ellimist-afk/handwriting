/** While recording, each snap try writes one row: the shape or why it stayed, where, and the drawn stroke; none while off. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDiagnosticsEnabled } from "./DiagSwitch";
import { snapRows } from "./SnapTryRow.testutil";
import { clearInlinePenTrace } from "../inline/InlinePenRouterTrace";
import { SnapPreview } from "../inline/SnapPreview";
import { lastSnapMiss } from "../ink/ShapeSnap";
import type { InkStroke } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";

/** A near-straight line the recognizer fits, and a zigzag it turns down. */
const LINE = (i: number): [number, number] => [i * 8, i % 2];
const ZIGZAG = (i: number): [number, number] => [i * 8, i % 2 === 0 ? -10 : 10];

/** A pen hold on a note through the app's own preview, its fit left as the app builds it. */
function hold(shape: (i: number) => [number, number]) {
	const builder = new StrokeBuilder("pen", "#112233", 2);
	builder.start(0);
	for (let i = 0; i < 16; i++) {
		const [x, y] = shape(i);
		builder.add(x, y, 0.5, i * 8);
	}
	const bodies: InkStroke[][] = [];
	const snapshot = () => {
		const out = builder.snapshotReleaseFiltered();
		bodies.push(out);
		return out;
	};
	const show = vi.fn(() => true);
	const clock = {
		setTimeout: (fn: TimerHandler, ms?: number) => setTimeout(fn as () => void, ms) as unknown as number,
		clearTimeout: (id: number) => clearTimeout(id),
	};
	const p = new SnapPreview({ clock, valid: () => true, snapshot, show, hide() {} });
	p.start(120, 1);
	vi.advanceTimersByTime(350);
	p.clear();
	return { show, body: bodies[0]![0]! };
}

const NUM = "-?\\d+(?:\\.\\d+)?";
const BOX = `box x=${NUM} y=${NUM} w=${NUM} h=${NUM}`;

beforeEach(() => {
	vi.useFakeTimers();
	clearInlinePenTrace();
});
afterEach(() => {
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.useRealTimers();
});

it("a snap try that snaps writes one row: the shape, where, and the drawn stroke's points and box", () => {
	setDiagnosticsEnabled(true);
	const r = hold(LINE);
	expect(r.show, "premise: the line snapped and showed").toHaveBeenCalledTimes(1);
	const rows = snapRows();
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatch(new RegExp(`^snap: line; via note pen; drawn ${r.body.points.length} points, ${BOX}$`));
});

it("a snap try that stays writes one row with the recognizer's own reason", () => {
	setDiagnosticsEnabled(true);
	const r = hold(ZIGZAG);
	expect(r.show, "premise: the zigzag did not snap").not.toHaveBeenCalled();
	const why = lastSnapMiss();
	expect(why, "premise: the recognizer named a reason").toBeTruthy();
	const rows = snapRows();
	expect(rows).toHaveLength(1);
	const reason = why!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	expect(rows[0]).toMatch(new RegExp(`^no snap: ${reason}; via note pen; drawn ${r.body.points.length} points, ${BOX}$`));
});

it("with recording off a snap try writes nothing; the next try with it on writes one row", () => {
	hold(LINE);
	hold(ZIGZAG);
	setDiagnosticsEnabled(true);
	hold(LINE);
	expect(snapRows()).toHaveLength(1);
	expect(snapRows()[0]).toMatch(/^snap: line; via note pen; /);
});

/** App source files under src, tests and rigs left out. */
function appFiles(dir: string): string[] {
	const out: string[] = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, e.name);
		if (e.isDirectory()) out.push(...appFiles(path));
		else if (/\.ts$/.test(e.name) && !/\.test\.ts$|\.testutil\.ts$|\.test\.util\.ts$/.test(e.name)) out.push(path.replace(/\\/g, "/"));
	}
	return out;
}

it("every snap try in the app goes through the row: no app file but the recognizer and the row names snapStroke", () => {
	const named = appFiles("src").filter((f) => /\bsnapStroke\b/.test(readFileSync(f, "utf8")));
	expect(named.sort()).toEqual(["src/diag/SnapTryRow.ts", "src/ink/ShapeSnap.ts"]);
});
