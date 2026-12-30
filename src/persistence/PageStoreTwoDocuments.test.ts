import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import { PageStore, PageWriter, newPageWriter } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { PageData, emptyPage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import mainOnly from "../main.ts?raw";
import applySrc from "../PluginApply.ts?raw";
import lifecycleSrc from "../PluginLifecycle.ts?raw";
import { codeOnly } from "../CodeOnly";

const mainSource = [mainOnly, applySrc, lifecycleSrc].join("\n");

const mainCode = codeOnly(mainSource);

const SLIDES_WRITER = 'newPageWriter("slides")';

function scheduleCalls(src: string): string[] {
	return codeOnly(src).match(/store\.(?:schedule|saveNow)\([^)]*\)/g) ?? [];
}

const PAGE_ID = "p1";
const FINAL = ".handwriting/p1.json";
const TMP_WRITE = "write .handwriting/p1+save-local.json.tmp";

const SEED_INK = "seed-stroke";
const A_INK = "pane-A-stroke";
const B_INK = "pane-B-stroke";

function strokeNamed(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	};
}

let fake: FakeAdapter;
let store: PageStore;

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new FakeAdapter();
	store = new PageStore({ vault: { adapter: fake } });
});

afterEach(() => {
	vi.useRealTimers();
});

async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

function completedTmpWrites(): number {
	return fake.log.filter((l) => l.startsWith(TMP_WRITE)).length;
}

async function seed(): Promise<void> {
	const first = emptyPage(PAGE_ID);
	first.strokes.push(strokeNamed(SEED_INK));
	store.schedule(PAGE_ID, first);
	await settle();
}

interface Pane {
	page: PageData;
	writer: PageWriter;
}

async function openPane(): Promise<Pane> {
	const result = await store.load(PAGE_ID);
	return { page: result?.data ?? emptyPage(PAGE_ID), writer: newPageWriter("pane") };
}

type Regime = "separated" | "overlapping";

interface Collision {
	afterA: string | undefined;
	afterB: string | undefined;
	conflictFiles: string[];
	conflictCalls: string[];
	writeAttempts: number;
	tmpWrites: number;
}

async function collide(regime: Regime): Promise<Collision> {
	await seed();
	const attemptsBefore = fake.writeAttempts;
	const tmpBefore = completedTmpWrites();
	const conflictCalls: string[] = [];
	store.onConflict = (_id, keptAs) => conflictCalls.push(keptAs);

	const paneA = await openPane();
	const paneB = await openPane();

	paneA.page.strokes.push(strokeNamed(A_INK));
	store.schedule(PAGE_ID, paneA.page, paneA.writer);

	if (regime === "separated") await settle();
	else await vi.advanceTimersByTimeAsync(100);
	const afterA = fake.files.get(FINAL);

	paneB.page.strokes.push(strokeNamed(B_INK));
	store.schedule(PAGE_ID, paneB.page, paneB.writer);
	await settle();

	return {
		afterA,
		afterB: fake.files.get(FINAL),
		conflictFiles: [...fake.files.keys()].filter((p) => p.includes(".conflict-")),
		conflictCalls,
		writeAttempts: fake.writeAttempts - attemptsBefore,
		tmpWrites: completedTmpWrites() - tmpBefore,
	};
}

describe("one store, two holders, one pageId — two in-process writers", () => {
	it("the harness holds: both panes load the seeded ink, and A's write lands on disk", async () => {
		await seed();
		expect(fake.files.get(FINAL)).toContain(SEED_INK);

		const paneA = await openPane();
		const paneB = await openPane();
		expect(paneA.page).not.toBe(paneB.page);
		expect(paneA.writer).not.toBe(paneB.writer);
		expect(paneA.page.strokes.map((s) => s.id)).toEqual([SEED_INK]);
		expect(paneB.page.strokes.map((s) => s.id)).toEqual([SEED_INK]);

		paneA.page.strokes.push(strokeNamed(A_INK));
		store.schedule(PAGE_ID, paneA.page, paneA.writer);
		await settle();
		expect(fake.files.get(FINAL)).toContain(A_INK);
	});

	it("regime (b): A's write is durable on disk right up until B writes", async () => {
		const c = await collide("separated");
		expect(c.afterA).toContain(A_INK);
		expect(c.tmpWrites).toBe(2);
		expect(c.afterB).toContain(B_INK);
	});

	it("B1 FIXED: A's stroke survives B's write", async () => {
		const c = await collide("separated");
		expect(c.afterB).toContain(A_INK);
	});

	it("the sidecar ends holding BOTH panes' state, in the one live file", async () => {
		const c = await collide("separated");
		expect(c.afterB).toContain(SEED_INK);
		expect(c.afterB).toContain(B_INK);
		expect(c.afterB).toContain(A_INK);
		const survivors = [...fake.files.entries()]
			.filter(([, text]) => text.includes(A_INK))
			.map(([path]) => path);
		expect(survivors).toEqual([FINAL]);
	});

	it("no .conflict- copy is taken, and the fix does not start taking one", async () => {
		const c = await collide("separated");
		expect(c.afterB).toContain(B_INK);
		expect(c.afterB).toContain(A_INK);
		expect(c.conflictFiles).toEqual([]);
		expect(c.conflictCalls).toEqual([]);
	});

	it("regime (a): inside the debounce, A's queued batch is dispatched, not dropped", async () => {
		const c = await collide("overlapping");
		expect(c.writeAttempts).toBe(2);
		expect(c.tmpWrites).toBe(2);
		expect(c.afterA).toContain(SEED_INK);
		expect(c.afterA).not.toContain(A_INK);
		expect(c.afterB).toContain(B_INK);
		expect(c.afterB).toContain(A_INK);
		expect(c.conflictFiles).toEqual([]);
	});
});

describe("the reconcile is per WRITER, and only ever adds", () => {
	function pageWith(...ids: string[]): PageData {
		const page = emptyPage(PAGE_ID);
		for (const id of ids) page.strokes.push(strokeNamed(id));
		return page;
	}

	it("one writer's rapid saves still collapse to a single write of the newest state", async () => {
		const w = newPageWriter("solo");
		store.schedule(PAGE_ID, pageWith("s1"), w);
		store.schedule(PAGE_ID, pageWith("s1", "s2"), w);
		store.schedule(PAGE_ID, pageWith("s1", "s2", "s3"), w);
		await settle();
		expect(completedTmpWrites()).toBe(1);
		expect(fake.files.get(FINAL)).toContain("s3");
	});

	it("one writer's DELETE is honoured: the reconcile never runs against itself", async () => {
		const w = newPageWriter("solo");
		store.schedule(PAGE_ID, pageWith("s1", "s2"), w);
		await settle();
		expect(fake.files.get(FINAL)).toContain("s2");
		store.schedule(PAGE_ID, pageWith("s1"), w);
		await settle();
		expect(fake.files.get(FINAL)).toContain("s1");
		expect(fake.files.get(FINAL)).not.toContain("s2");
	});

	it("an UNIDENTIFIED writer is never reconciled: notes and pdfs are untouched", async () => {
		store.schedule(PAGE_ID, pageWith("s1", "s2"));
		await settle();
		store.schedule(PAGE_ID, pageWith("s1"));
		await settle();
		expect(fake.files.get(FINAL)).toContain("s1");
		expect(fake.files.get(FINAL)).not.toContain("s2");
	});

	it("THE KNOWN COST: a delete by one pane is undone by the other pane's stale save", async () => {
		const a = newPageWriter("pane-a");
		const b = newPageWriter("pane-b");
		store.schedule(PAGE_ID, pageWith("s1", "s2"), a);
		await settle();
		store.schedule(PAGE_ID, pageWith("s1"), a);
		await settle();
		expect(fake.files.get(FINAL)).not.toContain("s2");
		store.schedule(PAGE_ID, pageWith("s1", "s2"), b);
		await settle();
		expect(fake.files.get(FINAL)).toContain("s2");
	});

	it("audit 125: a retired writer no longer claims the file, so the next writer's erase is not merged back", async () => {
		const a = newPageWriter("slides");
		store.schedule(PAGE_ID, pageWith("s1", "s2"), a);
		await settle();
		store.retireWriter(a);
		const b = newPageWriter("slides");
		store.schedule(PAGE_ID, pageWith("s1"), b);
		await settle();
		expect(fake.files.get(FINAL)).toContain("s1");
		expect(fake.files.get(FINAL)).not.toContain("s2");
	});

	it("audit 125: a save of the retired writer that lands AFTER the retire does not claim the file either", async () => {
		const a = newPageWriter("slides");
		store.schedule(PAGE_ID, pageWith("s1", "s2"), a);
		store.retireWriter(a);
		await settle();
		expect(fake.files.get(FINAL)).toContain("s2");
		const b = newPageWriter("slides");
		store.schedule(PAGE_ID, pageWith("s1"), b);
		await settle();
		expect(fake.files.get(FINAL)).not.toContain("s2");
	});

	it("audit 125: switching slides ink off retires the writer it made (main.ts wiring)", () => {
		expect(mainCode).toMatch(/setSlidesInk\(false\);[\s\S]{0,200}this\.store\.retireWriter\(this\.slidesWriter\)/);
		expect(mainCode).toContain("this.slidesWriter = writer;");
	});

	it("audit 125: a writer that is NOT retired is still reconciled (the known cost above stands)", async () => {
		const a = newPageWriter("pane-a");
		const b = newPageWriter("pane-b");
		store.schedule(PAGE_ID, pageWith("s1", "s2"), a);
		await settle();
		store.schedule(PAGE_ID, pageWith("s1"), b);
		await settle();
		expect(fake.files.get(FINAL)).toContain("s2");
	});

	it("the shipped surface carries a writer identity at every schedule site", async () => {
		expect(mainCode).toContain(SLIDES_WRITER);
		const calls = scheduleCalls(mainSource).filter((c) => c.includes("sidecarId"));
		expect(calls.length).toBeGreaterThanOrEqual(2);
		expect(calls.filter((c) => !c.includes("writer"))).toEqual([]);
	});
});

describe("the source scan reads schedule calls, not sentences about them", () => {
	const REAL = "\t\tthis.host.store.schedule(this.pageId, this.page, this.writer);\r\n";

	it("finds a real schedule call and keeps its arguments", () => {
		expect(scheduleCalls(REAL)).toEqual(["store.schedule(this.pageId, this.page, this.writer)"]);
	});

	it("still catches a real call that dropped the writer identity", () => {
		const dropped = "\t\tthis.host.store.schedule(this.pageId, this.page);\r\n";
		expect(scheduleCalls(dropped).filter((c) => !c.includes("this.writer"))).toHaveLength(1);
	});

	it("does NOT count a call that survives only as a comment", () => {
		const moved = `\t\t// moved to the shared persist helper; was:\r\n\t\t//   this.host.store.schedule(this.pageId, this.page, this.writer)\r\n\t\tthis.host.persistPage(this.pageId, this.page);\r\n`;
		expect(scheduleCalls(moved)).toEqual([]);
	});

	it("does NOT let a doc comment supply the writer field either", () => {
		const explained = `\t/**\r\n\t * Every save goes through ${SLIDES_WRITER}.\r\n\t */\r\n`;
		expect(codeOnly(explained)).not.toContain("newPageWriter(");
	});
});
