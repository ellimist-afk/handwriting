import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { P, P2, start, finish, cellState, stays, inkRetired, claimsIn, blankAt, LEFTOVERS, putCopy, takenAt, NOW } from "../test/pdfTakeBackLeftoverRig";

const shown = vi.hoisted(() => ((globalThis as typeof globalThis & { pdfTakeBackShown?: string[] }).pdfTakeBackShown ??= []));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: unknown) {
			shown.push(typeof message === "string" ? message : "(a fragment)");
		}
		hide() {}
		setMessage() {
			return this;
		}
	},
}));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

for (const tag of LEFTOVERS) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 1, red first, ${tag}): P's ink in trash/ with a newer ${tag === "flush" ? "raw" : "damaged"} -${tag} copy of the id; P back, opened: it shows its strokes, the plain copy's bytes live, the -${tag} copy stays in trash/ byte-same`, async () => {
		const { disk, local, problems, v } = cellState(`leftover-damaged-${tag}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		const left = putCopy(disk, set, tag, false);
		await s.host.createPdf(P);
		await takenAt(s, v, P, set);
		stays(v, set.live, set.bytes, "taken copy");
		stays(v, left.name, left.text, "leftover");
		await finish(v);
	});
}

for (const tag of LEFTOVERS) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 2, whole ${tag}): P's ink in trash/ with a newer whole -${tag} copy of the id that also claims P, one stroke; P back, opened: the plain copy's three strokes, the -${tag} copy stays byte-same`, async () => {
		const { disk, local, problems, v } = cellState(`leftover-whole-${tag}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		const left = putCopy(disk, set, tag, true);
		await s.host.createPdf(P);
		await takenAt(s, v, P, set);
		stays(v, set.live, set.bytes, "taken copy");
		stays(v, left.name, left.text, "leftover");
		await finish(v);
	});
}

for (const tag of ["", "wipe"] as const) {
	it(`PDF-TAKEBACK-LEFTOVER (bound 3, damaged ${tag || "plain"}): P's ink in trash/ with a newer damaged ${tag ? `-${tag}` : "plain"} copy of the id; P back, opened: blank, both copies stay in trash/ byte-same`, async () => {
		const { disk, local, problems, v } = cellState(`ends-damaged-${tag || "plain"}`);
		const s = await start(disk, local, problems, [[P]]);
		const set = await inkRetired(s, disk, v);
		const newer = putCopy(disk, set, tag, false);
		await s.host.createPdf(P);
		await blankAt(s, v, P, [[set.trash, set.bytes], [newer.name, newer.text]], set.live);
		await finish(v);
	});
}

it("PDF-TAKEBACK-LEFTOVER (bound 4, wipe block): P's ink in trash/, a newer whole -wipe copy of the id, a damaged -tmp copy newest; P back, opened: blank, all three stay in trash/ byte-same", async () => {
	const { disk, local, problems, v } = cellState("leftover-wipe-block");
	const s = await start(disk, local, problems, [[P]]);
	const set = await inkRetired(s, disk, v);
	const wipe = putCopy(disk, set, "wipe", true, 500);
	const left = putCopy(disk, set, "tmp", false);
	await s.host.createPdf(P);
	await blankAt(s, v, P, [[set.trash, set.bytes], [wipe.name, wipe.text], [left.name, left.text]], set.live);
	await finish(v);
});

for (const tag of LEFTOVERS) {
	for (const whole of [true, false]) {
		it(`PDF-TAKEBACK-LEFTOVER (new name, ${whole ? "whole" : "damaged"} ${tag}): P deleted with the app open, the wait out, a newer ${whole ? "whole" : "damaged"} -${tag} copy of the id beside its ink; P2 opened: it shows its strokes, the -${tag} copy stays in trash/ byte-same`, async () => {
			const { disk, local, problems, v } = cellState(`new-name-${whole ? "whole" : "damaged"}-${tag}`);
			const s = await start(disk, local, problems, [[P]]);
			const set = await inkRetired(s, disk, v);
			const left = putCopy(disk, set, tag, whole);
			await s.host.createPdf(P2);
			await takenAt(s, v, P2, set);
			const claims = claimsIn(disk, set.live);
			v.steps.push(`${set.live}: claims ${claims?.join("|") ?? "(no file)"}`);
			if (claims?.length !== 1 || claims[0] !== P2) v.red.push(`${set.live} claims ${claims?.join("|") ?? "nothing"}, not ${P2} alone`);
			stays(v, left.name, left.text, "leftover");
			await finish(v);
		});
	}
}
