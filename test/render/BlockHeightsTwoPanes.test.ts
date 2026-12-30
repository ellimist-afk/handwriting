import { afterAll, beforeAll, describe, it } from "vitest";
import type { Page } from "playwright";
import { BLOCKS, closeBrowser, LAST, makeNote, open, startBrowser, widened, type Files } from "./blockHeightsFarRig";

let wide: Files;

beforeAll(async () => {
	await startBrowser();
	wide = widened((await makeNote(BLOCKS)).files);
}, 300_000);
afterAll(closeBrowser);

interface Frame {
	told: number[];
	looks: number;
	other: number;
	top: number;
}
type Widths = readonly [number, number] | null;

const follow = (page: Page, plan: readonly Widths[], lines: readonly number[]): Promise<Frame[][]> =>
	page.evaluate(async ([plan, lines]) => {
		interface View {
			dispatch: (...specs: { effects?: { value?: unknown } }[]) => void;
		}
		const frame = (): Promise<unknown> => new Promise((r) => requestAnimationFrame(r));
		const panes = [...document.querySelectorAll<HTMLElement>(".markdown-source-view")].map((el, at) => {
			const content = el.querySelector(".cm-content") as unknown as Element & { cmView: { rootView: { view: View } } };
			const { view } = content.cmView.rootView, real = view.dispatch, p = { el, view, real, told: {} as Record<string, number>, looks: 0, other: 0, frames: [] as Frame[], top: Number.NaN };
			view.dispatch = (...specs) => {
				for (const { effects } of specs) {
					const value = effects?.value as { pageId?: string; height?: number } | null | undefined;
					if (value?.pageId !== undefined && value.height !== undefined) p.told[value.pageId] = (p.told[value.pageId] ?? 0) + 1;
					else if (value === null) p.looks++;
					else p.other++;
				}
				real(...specs);
			};
			return Object.assign(p, {
				see: () => {
					const line = [...content.querySelectorAll(".cm-line")].find((l) => l.textContent!.startsWith(`L${lines[at]} `));
					p.frames.push({ told: Object.values(p.told), looks: p.looks, other: p.other, top: line ? Math.round((line.getBoundingClientRect().top - el.getBoundingClientRect().top) * 10) / 10 : Number.NaN });
					Object.assign(p, { told: {}, looks: 0, other: 0 });
				},
			});
		});
		await frame();
		for (const p of panes) Object.assign(p, { told: {}, looks: 0, other: 0 });
		for (const widths of plan) {
			if (widths) for (const [at, p] of panes.entries()) p.el.style.width = `${widths[at]}px`;
			await frame();
			for (const p of panes) p.see();
		}
		for (const p of panes) p.view.dispatch = p.real;
		return panes.map((p) => p.frames);
	}, [plan, lines] as const);

const TIMES = 41, ANSWER = 30, QUIET = 60, HEIGHTS = 1, LOOKS = 1;
const still: null[] = Array.from({ length: ANSWER + QUIET }, () => null);
const PLAN: Widths[] = [
	...Array.from({ length: TIMES }, (_, i): Widths => (i % 2 ? [620, 620] : [608, 900])), ...still,
	...[620, 900, 620, 900].flatMap((width): Widths[] => [[1520 - width, width], ...still]),
];

function runs(values: readonly (string | number)[]): string {
	const out: { v: string | number; n: number }[] = [];
	for (const v of values) {
		const was = out[out.length - 1];
		if (was && Object.is(was.v, v)) was.n++;
		else out.push({ v, n: 1 });
	}
	return out.map(({ v, n }) => (n > 1 ? `${v}*${n}` : v)).join(" ");
}

describe.concurrent("two panes on one note with five blocks, both made wider and narrower again and again", () => {
	it.for([
		{ name: "both far under the blocks", lines: [LAST, LAST], words: [LAST - 4, LAST - 4] },
		{ name: "both with the blocks on the screen", lines: [68, 68], words: [74, 74] },
		{ name: "one far under them, one with them on the screen", lines: [LAST, 68], words: [LAST - 4, 74] },
	])("$name: both come to rest, each frame with no more than one height for each block and one look", { timeout: 120_000 }, async ({ name, lines, words }, { expect }) => {
		await open({ files: wide, jump: LAST, width: 620, late: 40 }, async (call, _first, page) => {
			await call("split", { jump: LAST, width: 620 });
			for (const at of [0, 1]) await call("goTo", lines[at]!, at);
			await call("wait", 500);
			const panes = await follow(page, PLAN, words);
			for (const [at, frames] of panes.entries()) {
				const asked = frames.map((f) => `${f.told.length ? f.told.reduce((a, b) => a + b) : ""}${"L".repeat(f.looks)}${"x".repeat(f.other)}` || ".");
				let last = 0;
				const since = PLAN.map((widths, i) => i - (widths ? (last = i) : last)), late = since.flatMap((n, i) => (n > ANSWER && asked[i] !== "." ? [`${n} frames after a change: ${asked[i]}`] : []));
				const latest = Math.max(...since.map((n, i) => (asked[i] === "." ? 0 : n))), shaken = runs(frames.flatMap((f, i) => (since[i]! > ANSWER ? [f.top] : [])));
				const said = `pane ${at}, ${name}\nasked, frame by frame: ${runs(asked)}\nthe last one ${latest} frames after its change\nthe word's top, px: ${runs(frames.map((f) => f.top))}`;
				expect.soft(late, `at rest ${ANSWER} frames after a change, ${said}\nthe word's top from then on: ${shaken}`).toEqual([]);
				expect.soft(Math.max(0, ...frames.flatMap((f) => f.told)), `heights one block tells in one frame, ${said}`).toBeLessThanOrEqual(HEIGHTS);
				expect.soft(Math.max(...frames.map((f) => f.looks)), `looks in one frame, ${said}`).toBeLessThanOrEqual(LOOKS);
				expect.soft(asked.some((a) => a !== "."), `premise: the widths ask something of pane ${at}`).toBe(true);
			}
		});
	});
});
