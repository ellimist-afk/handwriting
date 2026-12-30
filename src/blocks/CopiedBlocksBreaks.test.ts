import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { emptyPage, serializePage } from "../model/PageData";
import {
	A, B, ID, blockPage, endSessions, idOf, inkFiles, listOf, page, start, stroke, strokesOf, vaultWith,
	type Session, type Shown, type Vault,
} from "./copiedBlocksRig.test.util";

const shown = vi.hoisted((): { file: unknown; notices: string[] } => ({ file: null, notices: [] }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	class Notice {
		constructor(message: string) {
			shown.notices.push(message);
		}
	}
	return {
		...(await original<object>()),
		Notice,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const pane = shown as Shown;

afterEach(() => {
	endSessions();
	shown.notices.length = 0;
	shown.file = null;
});

const LOCKED = /carry the same handwriting-page-id/;
const WHOLE = [
	{ block: "own.block1", line: "Second paragraph." },
	{ block: "own.block2", line: "Third paragraph." },
	{ block: "own.block3", line: "end" },
];
const SET = 4;
const cloneOf = (v: Vault): Vault => ({ files: new Map(v.files), mtimes: new Map(v.mtimes), texts: new Map(v.texts), storage: new Map(v.storage), owners: { ...v.owners } });
const originalOf = (v: Vault): [string, string][] => [...v.files].filter(([f]) => f.includes(ID) || (f.startsWith("Original.") && f.endsWith(".svg"))).sort().concat([[A, v.texts.get(A)!]]);

async function expectWhole(s: Session, path: string, before: [string, string][], at = "", more: string[] = []): Promise<void> {
	const id = idOf(s.v, path);
	expect.soft(id, `${at} the copy has a page id of its own`).not.toBe(ID);
	expect.soft(listOf(s.v, path), `${at} its list`).toEqual(WHOLE);
	expect.soft([1, 2, 3].map((n) => strokesOf(s.v, `${id}.block${n}`)), `${at} its blocks' ink`).toEqual([["ink1"], ["ink2"], ["ink3"]]);
	expect.soft(strokesOf(s.v, id), `${at} its loose ink`).toEqual(["loose", ...more]);
	expect.soft(await s.draws(path), `${at} an editor draws them`).toEqual(WHOLE);
	expect.soft((await s.reading(path)).sort(), `${at} Reading view draws their pictures`).toEqual(WHOLE.map((b) => b.block));
	expect.soft((await s.recover()).filter((f) => f.includes(ID) || f.includes(id)), `${at} Ink recovery lists nothing of the two notes`).toEqual([]);
	expect.soft(originalOf(s.v), `${at} the original`).toEqual(before);
}

const leftOver = (v: Vault): string[] => inkFiles(v).filter((f) => !f.includes(ID) && !f.includes(idOf(v, B)));

async function stepsOf(v: Vault, opened: boolean, end = /^process /): Promise<string[]> {
	const s = start(v, pane), out: string[] = [];
	s.step = (op, path) => void out.push(`${op} ${path}`);
	s.put(B, v.texts.get(A)!);
	if (opened) s.openPane(B);
	await s.settle();
	s.end();
	const last = out.map((l) => end.test(l)).lastIndexOf(true);
	expect(last, `premise: a step like ${String(end)}`).toBeGreaterThan(5);
	return out.slice(0, last + 1);
}

describe("broken off at each file step", () => {
	it("the step refused once: the copy is whole at once or locked with a message, and whole at the next opening", async () => {
		const base = await vaultWith(pane), steps = await stepsOf(cloneOf(base), true), before = originalOf(base);
		const first = steps.findIndex((l) => /^(write|rename|mkdir) /.test(l)) + 1;
		let locked = 0;
		for (let n = 1; n <= steps.length; n++) {
			const at = `step ${n}: ${steps[n - 1]}`, v = cloneOf(base), s = start(v, pane);
			shown.notices.length = 0;
			let count = 0;
			s.step = () => {
				if (++count === n) throw new Error("EBUSY");
			};
			s.put(B, v.texts.get(A)!);
			const copy = s.openPane(B);
			await s.settle(3000);
			const drawn = copy.blocks();
			if (inlineInk.isDuplicateLocked(B)) {
				locked++;
				expect.soft(drawn, `${at}: a locked copy draws no block`).toEqual([]);
				expect.soft(shown.notices.filter((m) => LOCKED.test(m)), `${at}: it says so`).not.toEqual([]);
				expect.soft(idOf(v, B), at).toBe(ID);
			}
			copy.close();
			s.openPane(B).close();
			s.index(B);
			await s.settle();
			await expectWhole(s, B, before, at);
			expect.soft(leftOver(v).length, `${at}: files left: ${leftOver(v).join(" ")}`).toBeLessThanOrEqual(n < first ? 0 : SET);
			s.end();
		}
		expect(locked, "premise: some steps lock the copy").toBeGreaterThan(5);
	});

	it.each([true, false])("Obsidian gone at the step, up to the last picture (the copy open: %s): whole after the next start", async (opened) => {
		const base = await vaultWith(pane), steps = await stepsOf(cloneOf(base), opened, /^create .*\.svg$/), before = originalOf(base);
		for (let n = 1; n <= steps.length; n++) {
			const at = `step ${n}: ${steps[n - 1]}`, v = cloneOf(base), s = start(v, pane);
			let count = 0;
			s.step = () => {
				if (++count === n) s.end();
			};
			s.put(B, v.texts.get(A)!);
			if (opened) s.openPane(B);
			await s.settle();
			const again = start(v, pane);
			await again.settle();
			await expectWhole(again, B, before, at);
			expect.soft(leftOver(v).length, `${at}: files left: ${leftOver(v).join(" ")}`).toBeLessThanOrEqual(SET);
			again.end();
		}
	});

	it("the step held while the copy is closed and another note opened: whole, once the step goes on", async () => {
		const base = await vaultWith(pane), steps = await stepsOf(cloneOf(base), true), before = originalOf(base);
		for (let n = 1; n <= steps.length; n += 3) {
			const at = `step ${n}: ${steps[n - 1]}`, v = cloneOf(base), s = start(v, pane);
			let count = 0, go = (): void => {};
			const held = new Promise<void>((run) => (go = run));
			s.step = () => (++count === n ? held : undefined);
			s.put(B, v.texts.get(A)!);
			const copy = s.openPane(B);
			await s.settle(2000);
			copy.close();
			const other = s.openPane(A);
			await s.settle(5000);
			go();
			await s.settle();
			other.close();
			await expectWhole(s, B, before, at);
			s.end();
		}
	});

	const LASTING: [string, (op: string, path: string) => boolean][] = [
		["a block's page cannot be read", (op, path) => op === "read" && path === page(`${ID}.block2`)],
		["the ink folder cannot be listed", (op) => op === "list"],
		["a block's stroke cannot be saved", (op, path) => op === "write" && path.includes(`${ID}.block1`)],
	];
	it.each(LASTING)("%s, tried six times: locked with a message, and nothing at all was written; whole once it can be", async (_what, refused) => {
		const v = await vaultWith(pane), s = start(v, pane), first = s.openPane(A);
		await s.settle();
		s.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("just-now")]);
		let refuse = true;
		s.step = (op, path) => {
			if (refuse && refused(op, path)) throw new Error("EBUSY");
		};
		const files = inkFiles(v);
		s.put(B, v.texts.get(A)!);
		for (let i = 0; i < 6; i++) {
			const copy = s.openPane(B);
			await s.settle(4000);
			expect.soft(inlineInk.isDuplicateLocked(B), `try ${i + 1}`).toBe(true);
			expect.soft(copy.blocks(), `try ${i + 1}: no block drawn`).toEqual([]);
			copy.close();
		}
		expect.soft(shown.notices.filter((m) => LOCKED.test(m))).not.toEqual([]);
		expect.soft(inkFiles(v), "the ink folder").toEqual(files);
		expect.soft([...v.files.keys()].filter((f) => f.includes("/trash/")), "the ink trash").toEqual([]);
		refuse = false;
		s.openPane(B).close();
		s.index(B);
		await s.settle();
		first.close();
		expect(strokesOf(v, `${idOf(v, B)}.block1`)).toEqual(["ink1", "just-now"]);
		expect(await s.draws(B)).toEqual(WHOLE);
	});

	it.each([`${ID}.block2`, `${ID}.block4`, `${ID}.slides`])("no look finds %s, which the folder lists: locked, nothing written; whole once it is found", async (id) => {
		const v = await vaultWith(pane);
		v.files.set(page(`${ID}.block4`), blockPage(`${ID}.block4`, ["ink4"]));
		v.files.set(page(`${ID}.slides`), serializePage({ ...emptyPage(`${ID}.slides`), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }], strokes: [stroke("on-the-deck")] }));
		const s = start(v, pane), files = inkFiles(v);
		let refuse = true;
		s.step = (op, path) => {
			if (refuse && op === "exists" && path.endsWith(`/${id}.json`)) throw new Error("EBUSY");
		};
		s.put(B, v.texts.get(A)!);
		s.openPane(B).close();
		await s.settle();
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		expect(inkFiles(v)).toEqual(files);
		refuse = false;
		s.openPane(B).close();
		await s.settle();
		const own = idOf(v, B);
		expect([1, 2, 3, 4].map((n) => strokesOf(v, `${own}.block${n}`))).toEqual([["ink1"], ["ink2"], ["ink3"], ["ink4"]]);
		expect(strokesOf(v, `${own}.slides`)).toEqual(["on-the-deck"]);
	});

	it("the copy's id line gone as the repair comes to write it: the pages made for it go to the ink trash together, none stays in the ink folder", async () => {
		const v = await vaultWith(pane), s = start(v, pane), files = inkFiles(v);
		s.step = (op, path) => {
			if (op === "process" && path === B) v.texts.set(B, "First paragraph.\n");
		};
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(inkFiles(v)).toEqual(files);
		expect([...v.files.keys()].filter((f) => f.includes("/trash/")), "the note's page and its three blocks'").toHaveLength(SET);
	});

	it("the locked copy with a stroke that waits is renamed, and the note copied to its old name: the stroke is in the renamed one alone", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		s.step = (op, path) => {
			if (op === "process" && path === B) return new Promise<void>((_, stop) => void setTimeout(() => stop(new Error("EBUSY")), 500));
		};
		s.put(B, v.texts.get(A)!);
		await s.settle(21);
		const copy = s.openPane(B);
		await s.settle(100);
		inlineInk.commitGesture(B, [stroke("waits", 200)]);
		await s.settle(3000);
		expect(inlineInk.isDuplicateLocked(B), "premise: locked").toBe(true);
		copy.close();
		s.rename(B, "X.md");
		s.step = null;
		s.put(B, v.texts.get(A)!);
		const second = s.openPane(B);
		await s.settle();
		second.close();
		s.openPane("X.md").close();
		s.index("X.md");
		await s.settle(30000);
		const notes = [A, B, "X.md"], ids = notes.map((path) => idOf(v, path));
		expect(new Set(ids).size, `each note has an id of its own: ${ids.join(" ")}`).toBe(3);
		for (const path of notes) {
			expect.soft(await s.draws(path), path).toEqual(WHOLE);
			expect.soft([1, 2, 3].map((n) => strokesOf(v, `${idOf(v, path)}.block${n}`)), path).toEqual([["ink1"], ["ink2"], ["ink3"]]);
		}
		expect(strokesOf(v, idOf(v, B)), "the new copy").toEqual(["loose"]);
		expect(strokesOf(v, idOf(v, "X.md")), "the renamed one").toEqual(["loose", "waits"]);
	});
});
