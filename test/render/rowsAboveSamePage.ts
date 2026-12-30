import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { instances } from "../../src/inline/InkOverlay";
import { LineAnchors } from "../../src/inline/LineAnchor";
import "./rowsAboveHandsPage";

export type Told = "as it is" | "not first" | "not at all";
export type Moment = "middle" | "after";

const higher = StateEffect.define<{ line: number; high: number }>();
const rows = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update: (on, tr) => { const e = tr.effects.find((x) => x.is(higher)); return e?.is(higher) ? Decoration.set(Decoration.line({ attributes: { style: `height:${e.value.high}px` } }).range(tr.state.doc.line(e.value.line).from)) : on.map(tr.changes); },
	provide: (f) => EditorView.decorations.from(f),
});
const ra = (window as any).ra, last = (): EditorView => EditorView.findFromDOM(Array.from(document.querySelectorAll(".cm-editor")).at(-1) as HTMLElement)!;
let told: Told = "as it is", moment: Moment | null = null, first = 0, none = 0, grew = 0;
const said: string[] = [];

const clock = performance.now.bind(performance);
let time = NaN;
performance.now = () => {
	if (Number.isNaN(time)) {
		time = clock();
		queueMicrotask(() => { time = NaN; });
	}
	return time;
};

function grows(): void {
	const v = last(), { doc } = v.state, top = ra.stands().row as number;
	grew = doc.line(top - 12).text.startsWith("Row") ? top - 12 : top - 13;
	if (v.state.field(rows, false) === undefined) v.dispatch({ effects: StateEffect.appendConfig.of(rows) });
	v.dispatch({ effects: higher.of({ line: grew, high: 60 }) });
	v.requestMeasure();
	v.elementAtHeight(0);
}
const growsAt = (now: Moment): void => { if (moment === now) { moment = null; grows(); } };

(Error as { stackTraceLimit?: number }).stackTraceLimit = 40;
const drawn = LineAnchors.prototype.drawn;
LineAnchors.prototype.drawn = function (this: LineAnchors, from: number, to: number, whole = true, measure = false): boolean {
	const callers = (new Error().stack ?? "").split("\n").slice(2), step = callers.findIndex((c) => /\browsRead\d*\b/.test(c)), read = callers.slice(0, step).some((c) => /\browsWereRead\d*\b/.test(c));
	const panes = step === 1 && !read && !measure;
	if (panes) first++;
	if ((panes && told !== "as it is") || (step > 0 && read && told === "not at all")) return false;
	const is = drawn.call(this, from, to, whole, measure);
	if (step === 0 && measure) growsAt("middle");
	return is;
};
const book = LineAnchors.prototype.book;
LineAnchors.prototype.book = function (this: LineAnchors, from: number, to: number): void {
	if (to < from) none++;
	book.call(this, from, to);
};
const debug = console.debug;
console.debug = (...a: unknown[]) => {
	debug(...a);
	if (!String(a[0]).includes("above the pane were read")) return;
	said.push(String(a[0]));
	growsAt("after");
};

const LISTS = ["heights", "valid", "marked", "readHeights", "atFull"], VALUES = ["hiLine", "validCount", "measuredThrough", "pending", "fresh", "kinds", "booked", "doubt", "asked", "halt", "rested", "turns", "zooms", "measuredPx", "mixed", "bare", "rowAtFull", "topsGood", "calm", "stuck", "passed", "waitsForRest"];
Object.assign(ra, {
	step(how: Told, when: Moment | null) { [told, moment] = [how, when]; },
	said: () => said.length,
	grows,
	onRecord() {
		const is = [...instances].at(-1)!.lineAnchors as unknown as Record<string, any>, text = (v: unknown): string => (Object.is(v, -0) ? "-0" : String(v));
		const lists = Object.fromEntries(LISTS.map((name) => [name, Array.from(is[name].slice(0, is.hiLine + 2) as ArrayLike<number>, text).join(" ")]));
		const values = Object.fromEntries(VALUES.map((name) => [name, JSON.stringify(is[name], (_, v: unknown) => (typeof v === "number" && !Number.isFinite(v) ? text(v) : v))]));
		return { record: { ...lists, ...values }, turns: is.turns as number, read: is.measuredThrough as number, first, none, grew, said };
	},
});
