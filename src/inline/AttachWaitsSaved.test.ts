import { describe, expect, it } from "vitest";
import { Transaction, type ChangeSpec } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { inlineInk } from "./InkOverlay";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { parsePage } from "../model/PageData";
import { LH, newNote, pageOf, pane, stroke, useNotes, written, type Pane } from "./attachBackPage.test.util";

useNotes();
const ID = "tied", TIED = ["s1", "s2"];
const DOC = [
	"An opening row that is long enough to keep the words below it apart.",
	"The first row of this note holds the word alpha and then it goes on for quite a while.",
	"A row that stands between the two and is long enough to part what is around them.",
	"The second row of the note holds the word bravo and then it goes on for quite a while.",
	"Another row in between, which is as long as the others so that nothing meets here.",
	"The third row down the page holds the word cider and then it goes on for quite a while.",
	"The last row of the note, after which there is nothing more to read in it at all.", "",
].join("\n");

const record = (path: string) => inlineInk.attachments(path).find((a) => a.id === ID) as AttachmentRecord | undefined;
const y = (shown: Record<string, number[][]>) => shown["s1"]?.[0]?.[1] ?? NaN;

async function rig() {
	const { path, pageId } = await newNote(), p = pane(path, DOC, () => true);
	const strokes = [stroke("s1", 12, 38), stroke("s2", 40, 40)];
	for (const s of strokes) inlineInk.commit(path, s);
	p.overlay.dispatchInk({ type: "add", path, strokes });
	await p.drain();
	return { path, pageId, p };
}
type Rig = Awaited<ReturnType<typeof rig>>;

async function attach(path: string, p: Pane, word: string) {
	const from = p.text().indexOf(word);
	p.overlay.attachAt(path, ID, TIED.slice(), targetAt(p.text(), from, from + word.length, "range"), p.overlay.followRefAt(from)!);
	await p.drain();
	expect([record(path)?.target.text, p.follows(ID)], `premise: attached to ${word}`).toEqual([word, true]);
}
async function change(p: Pane, by: "here" | "another pane" | "the file", changes: ChangeSpec) {
	p.dispatch({ changes, ...(by === "the file" && { userEvent: "set" }), annotations: by === "here" ? isolateHistory.of("full") : Transaction.addToHistory.of(false) });
	await p.drain();
}
const rows = (n: number): ChangeSpec => ({ from: 0, insert: "One row more.\n".repeat(n) });
const wordOut = (p: Pane, word: string): ChangeSpec => ({ from: p.text().indexOf(word), to: p.text().indexOf(word) + word.length + 1 });
const rowOut = (p: Pane, word: string): ChangeSpec => {
	const at = p.text().indexOf(word);
	return { from: p.text().lastIndexOf("\n", at) + 1, to: p.text().indexOf("\n", at) + 1 };
};

function file(r: Rig) {
	const page = parsePage(written.get(r.pageId)!, r.pageId).data, a = page.attachments?.find((x) => x.id === ID) as AttachmentRecord | undefined;
	return { page, point: page.strokes.find((s) => s.id === "s1")!.points[0]!.y, kept: a?.shown?.dy ?? 0, word: a?.target.text };
}
async function open(r: Rig) {
	const { page } = file(r), { path } = await newNote(page), p = pane(path, r.p.text(), () => true);
	p.overlay.lineAnchorInkLoaded(path);
	await p.drain();
	return { path, p, at: y(await p.shown()) };
}
async function places(name: string, r: Rig, was: number) {
	const shown = y(await r.p.shown()), waits = !r.p.follows(ID), f = file(r), o = await open(r);
	console.log(`PLACES ${name} | ${waits ? "waits" : "FOLLOWS"} with "${record(r.path)?.target.text}" | drawn at 38, shown before the word went ${was}, shown before the close ${shown} | file: point ${f.point}, kept ${f.kept}, word "${f.word}" | opened again ${o.at} | off ${Math.round((o.at - shown) * 100) / 100} px | ink ${inlineInk.strokes(r.path).map((s) => s.id).join()}`);
	return { shown, waits, opened: o };
}

describe("an Undo brings back the word that is gone", () => {
	for (const n of [0, 1, 2, 5]) {
		it(`U1: on alpha, then on bravo; ${n} rows put in on top by another pane; alpha taken out by the file; Undo`, async () => {
			const r = await rig();
			await attach(r.path, r.p, "alpha");
			await attach(r.path, r.p, "bravo");
			if (n) await change(r.p, "another pane", rows(n));
			const was = y(await r.p.shown());
			await change(r.p, "the file", wordOut(r.p, "alpha"));
			r.p.run("undo");
			await r.p.drain();
			const { shown, waits, opened } = await places(`U1 rows ${n}`, r, was);
			expect(was, "premise: shown moved with the rows").toBe(38 + n * LH);
			expect(waits, "premise: it waits").toBe(true);
			expect(opened.at, "opened again where it was shown").toBe(shown);
		});

		it(`U2: on cider, ${n} rows typed on top here, then on bravo; cider taken out by the file; Undo`, async () => {
			const r = await rig();
			await attach(r.path, r.p, "cider");
			if (n) await change(r.p, "here", rows(n));
			await attach(r.path, r.p, "bravo");
			const was = y(await r.p.shown());
			await change(r.p, "the file", wordOut(r.p, "cider"));
			r.p.run("undo");
			await r.p.drain();
			const { shown, waits, opened } = await places(`U2 rows ${n}`, r, was);
			expect(was, "premise: shown moved with the rows").toBe(38 + n * LH);
			expect(waits, "premise: it waits").toBe(true);
			expect(opened.at, "opened again where it was shown").toBe(shown);
		});

		it(`U3: on cider, ${n} rows typed on top here, then on bravo, ${n} more by another pane; cider taken out; Undo`, async () => {
			const r = await rig();
			await attach(r.path, r.p, "cider");
			if (n) await change(r.p, "here", rows(n));
			await attach(r.path, r.p, "bravo");
			if (n) await change(r.p, "another pane", rows(n));
			const was = y(await r.p.shown());
			await change(r.p, "the file", wordOut(r.p, "cider"));
			r.p.run("undo");
			await r.p.drain();
			const { shown, waits, opened } = await places(`U3 rows ${n}+${n}`, r, was);
			expect(was, "premise: shown moved with the rows").toBe(38 + 2 * n * LH);
			expect(waits, "premise: it waits").toBe(true);
			expect(opened.at, "opened again where it was shown").toBe(shown);
		});
	}

	it("U4: on alpha, then on bravo; the row of alpha taken out by the file, no other row; Undo", async () => {
		const r = await rig();
		await attach(r.path, r.p, "alpha");
		await attach(r.path, r.p, "bravo");
		await change(r.p, "the file", rowOut(r.p, "alpha"));
		const was = y(await r.p.shown());
		r.p.run("undo");
		await r.p.drain();
		const { shown, waits, opened } = await places("U4 row out", r, was);
		expect([was, waits], "premise: up one row with bravo, and it waits").toEqual([38 - LH, true]);
		expect(opened.at, "opened again where it was shown").toBe(shown);
	});
});

describe("ink that waits already, attached to another word, and that undone", () => {
	const outs = { "the word": wordOut, "its row": rowOut };
	for (const n of [0, 1, 2, 5]) for (const m of [0, 2]) for (const by of ["here", "the file"] as const) for (const [what, out] of Object.entries(outs)) {
		it(`W1: on alpha, ${n} rows typed on top here, ${what} taken out by ${by}; attached to bravo, ${m} rows by another pane; Undo`, async () => {
			const r = await rig();
			await attach(r.path, r.p, "alpha");
			if (n) await change(r.p, "here", rows(n));
			const was = y(await r.p.shown());
			await change(r.p, by, out(r.p, "alpha"));
			const held = !r.p.follows(ID);
			await attach(r.path, r.p, "bravo");
			if (m) await change(r.p, "another pane", rows(m));
			r.p.run("undo");
			await r.p.drain();
			const { shown, waits, opened } = await places(`W1 rows ${n}+${m}, ${what} out by ${by}`, r, was);
			expect([was, held, waits], "premise: shown moved with the rows, waited before the attach and waits after the Undo").toEqual([38 + n * LH, true, true]);
			expect(opened.at, "opened again where it was shown").toBe(shown);
		});
	}
	for (const n of [0, 1, 2, 5]) it(`W2: on alpha, ${n} rows typed on top here, alpha taken out here, closed and opened again; attached to bravo there; Undo`, async () => {
		const r = await rig();
		await attach(r.path, r.p, "alpha");
		if (n) await change(r.p, "here", rows(n));
		const was = y(await r.p.shown());
		await change(r.p, "here", wordOut(r.p, "alpha"));
		inlineInk.save(r.path);
		const o = await open(r), there: Rig = { path: o.path, pageId: pageOf.get(o.path)!, p: o.p };
		const held = !o.p.follows(ID);
		await attach(there.path, there.p, "bravo");
		there.p.run("undo");
		await there.p.drain();
		const { shown, waits, opened } = await places(`W2 rows ${n}, opened at ${o.at}`, there, was);
		expect([was, o.at, held, waits], "premise: opened where it was, waited before the attach and waits after the Undo").toEqual([38 + n * LH, 38 + n * LH, true, true]);
		expect(opened.at, "opened again where it was shown").toBe(shown);
	});
	for (const n of [0, 1, 2, 5]) for (const by of ["here", "the file"] as const) it(`W3: on alpha, ${n} rows on top by ${by}, detached, alpha taken out by the file; Undo of the Detach`, async () => {
		const r = await rig();
		await attach(r.path, r.p, "alpha");
		if (n) await change(r.p, by, rows(n));
		const was = y(await r.p.shown());
		expect(r.p.overlay.detachAttachment(r.path, ID), "premise: detached").toBe(true);
		await r.p.drain();
		await change(r.p, "the file", wordOut(r.p, "alpha"));
		r.p.run("undo");
		await r.p.drain();
		const { shown, waits, opened } = await places(`W3 rows ${n} by ${by}`, r, was);
		expect([was, waits], "premise: shown moved with the rows, and it waits").toEqual([38 + n * LH, true]);
		expect(opened.at, "opened again where it was shown").toBe(shown);
	});
});

describe("no Undo at all", () => {
	const outs = { "the word": wordOut, "its row": rowOut };
	for (const n of [0, 1, 2, 5]) for (const above of ["here", "another pane", "the file"] as const) for (const by of ["another pane", "the file"] as const) for (const [what, out] of Object.entries(outs)) for (const save of [false, true]) {
		if ((n === 0 && above !== "here") || (above === "the file" && !save)) continue;
		it(`P: on alpha; ${n} rows on top by ${above}; ${what} taken out by ${by}; ${save ? "then a save" : "no save of its own"}`, async () => {
			const r = await rig();
			await attach(r.path, r.p, "alpha");
			if (n) await change(r.p, above, rows(n));
			const was = y(await r.p.shown());
			await change(r.p, by, out(r.p, "alpha"));
			if (save) inlineInk.save(r.path);
			const { shown, waits, opened } = await places(`P rows ${n} by ${above}, ${what} out by ${by}, ${save ? "saved" : "no save"}`, r, was);
			expect([was, waits], "premise: shown moved with the rows, and it waits").toEqual([38 + n * LH, true]);
			expect(opened.at, "opened again where it was shown").toBe(shown);
		});
	}
});

describe("what comes after the Undo: does the place come right again", () => {
	async function undone() {
		const r = await rig();
		await attach(r.path, r.p, "alpha");
		await attach(r.path, r.p, "bravo");
		await change(r.p, "another pane", rows(2));
		const was = y(await r.p.shown()), at = r.p.text().indexOf("alpha ");
		await change(r.p, "the file", wordOut(r.p, "alpha"));
		r.p.run("undo");
		await r.p.drain();
		return { r, was, at };
	}
	it("A1: a letter typed here, then a save, then opened again", async () => {
		const { r, was } = await undone();
		await change(r.p, "here", { from: 0, insert: "x" });
		inlineInk.save(r.path);
		const { shown, opened } = await places("A1 letter and save", r, was);
		expect(opened.at).toBe(shown);
	});
	it("A2: a save alone, then opened again", async () => {
		const { r, was } = await undone();
		inlineInk.save(r.path);
		const { shown, opened } = await places("A2 save alone", r, was);
		expect(opened.at).toBe(shown);
	});
	it("A3: a stroke drawn, then opened again", async () => {
		const { r, was } = await undone();
		const s = stroke("over", 500, 200);
		inlineInk.commit(r.path, s);
		r.p.overlay.dispatchInk({ type: "add", path: r.path, strokes: [s] });
		await r.p.drain();
		const { shown, opened } = await places("A3 stroke drawn", r, was);
		expect(opened.at).toBe(shown);
	});
	it("A4: attached again to cider before the close, then opened again", async () => {
		const { r, was } = await undone();
		await attach(r.path, r.p, "cider");
		const { shown, opened } = await places("A4 attached again, then closed", r, was);
		expect(opened.at).toBe(shown);
	});
	it("A5: opened again, then attached again to cider there, closed, opened once more", async () => {
		const { r, was } = await undone();
		const shown = y(await r.p.shown()), o = await open(r);
		await attach(o.path, o.p, "cider");
		const now = y(await o.p.shown());
		console.log(`PLACES A5 shown before the close ${shown}, opened ${o.at}, attached again there ${now} (word was at ${was})`);
		expect(now, "where it was shown before the close").toBe(shown);
	});
	it("A6: opened again, then alpha put back by the file", async () => {
		const { r, was, at } = await undone();
		const shown = y(await r.p.shown()), o = await open(r);
		await change(o.p, "the file", { from: at, insert: "alpha " });
		const now = y(await o.p.shown());
		console.log(`PLACES A6 shown before the close ${shown}, opened ${o.at}, alpha put back: ${o.p.follows(ID) ? "follows" : "waits"} at ${now} (was at ${was})`);
		expect(now, "where it was before the word went").toBe(was);
	});
	it("A7: Redo, then opened again", async () => {
		const { r, was } = await undone();
		r.p.run("redo");
		await r.p.drain();
		const { shown, opened } = await places("A7 Redo", r, was);
		expect(opened.at).toBe(shown);
	});
});
