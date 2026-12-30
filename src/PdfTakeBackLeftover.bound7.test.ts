import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INK, P, Q, DiskAdapter, type Plugin, type Session, start, type Verdict, finish, cellState, inkRetired, roadDisk, claimingP2, NOW } from "../test/pdfTakeBackLeftoverRig";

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

for (const road of ["nothing", "taken"] as const) {
	for (const when of ["take-back", "hop"] as const) {
		it(`PDF-TAKEBACK-LEFTOVER (hold ends, ${road}, ${when}): P's pane moves on ${when === "hop" ? "as its take-back ends" : "during its take-back"}; no hold left, P opens again with an id`, async () => {
			const { problems, v } = cellState(`hold-ends-${road}-${when}`);
			const { disk, local } = await roadDisk(road, problems, v);
			v.disk = disk;
			const s = await start(disk, local, problems, [[P], [Q]]);
			await vi.advanceTimersByTimeAsync(5_000);
			let held = false;
			let letP = (): void => {};
			disk.listGate = (at) => {
				if (held || at !== `${INK}/trash`) return undefined;
				held = true;
				return new Promise<void>((r) => (letP = r));
			};
			const own = s.plugin.pdfTakeBackOnOpen!;
			let ended = false;
			if (when === "hop") {
				s.plugin.pdfTakeBackOnOpen = async function (this: Plugin, root: HTMLElement, ...rest: [string, string, string, ...unknown[]]) {
					const out = await own.call(this, root, ...rest);
					ended = true;
					s.close(root);
					return out;
				};
			}
			const pOpen = s.open(P);
			await vi.waitFor(() => expect(held, "precondition: P's take-back reached its trash listing").toBe(true));
			const pRoot = [...s.plugin.pdfFiles].find(([, at]) => at === P)?.[0];
			if (when === "take-back" && pRoot) s.close(pRoot);
			letP();
			const p = await pOpen;
			const left = [...(s.plugin.pdfResolving ?? [])].map(([, h]) => `${h.id} for ${h.path}`);
			v.steps.push(`P's pane moved on ${when}${when === "hop" ? `, after the take-back ended: ${ended}` : ""}; P's open gave "${p.id}"; holds left: ${left.join(", ") || "none"}`);
			if (when === "hop" && !ended) v.red.push("precondition: P's take-back never ended");
			if (left.length) v.red.push(`a hold outlived its open: ${left.join(", ")}`);
			disk.listGate = undefined;
			s.plugin.pdfTakeBackOnOpen = own;
			const again = await s.open(P);
			v.steps.push(`P opened again: ${again.id || "(no id)"}`);
			if (!again.id) v.red.push("P opened again with no id");
			await s.quit();
			await finish(v);
		}, 60_000);
	}
}


it("PDF-TAKEBACK-LEFTOVER (taken, every tick): from P's rename out of trash/ to P's id on its pane, the taken id is in a hold, a pane's id or a claim at every microtask", async () => {
	const { problems, v } = cellState("taken-every-tick");
	const { disk, local, set } = await roadDisk("taken", problems, v);
	v.disk = disk;
	const s = await start(disk, local, problems, [[P], [Q]]);
	await vi.advanceTimersByTimeAsync(5_000);
	const plugin = s.plugin;
	let ticks = 0;
	let unheld = 0;
	let reachedSet = false;
	let renamedTo = "";
	const firstUnheld: number[] = [];
	disk.onRename = (from, to) => {
		if (!from.includes("/trash/") || renamedTo) return;
		renamedTo = to;
		const id = (to.split("/").pop() ?? "").replace(/\.json$/, "");
		void (async () => {
			for (let i = 0; i < 400; i++) {
				const pRoot = [...plugin.pdfFiles].find(([, at]) => at === P)?.[0];
				if (pRoot && plugin.pdfIds.has(pRoot)) {
					reachedSet = true;
					break;
				}
				ticks++;
				const held = new Set<string>();
				for (const h of (plugin.pdfResolving ?? new Map<HTMLElement, { id: string; path: string }>()).values()) held.add(h.id);
				for (const x of plugin.pdfIds.values()) held.add(x);
				for (const c of plugin.pdfStore.claimedInstances(() => true)) held.add(c.id);
				if (!held.has(id)) {
					unheld++;
					if (firstUnheld.length < 5) firstUnheld.push(i);
				}
				await Promise.resolve();
			}
		})();
	};
	const p = await s.open(P);
	disk.onRename = undefined;
	v.steps.push(`P ${p.id || "(none)"} (ink ${set?.id ?? "-"}), renamed to ${renamedTo || "(no rename)"}; ticks read ${ticks}, reached P's id on its pane ${reachedSet}; ticks with the taken id in no map ${unheld}${firstUnheld.length ? ` (first at tick ${firstUnheld.join(",")})` : ""}`);
	if (!renamedTo) v.red.push("precondition: P's take-back renamed");
	else if (p.id !== set?.id) v.red.push("precondition: P took back its ink's id");
	else if (!reachedSet) v.red.push("precondition: the reads ran until P's id was on its pane");
	if (unheld) v.red.push(`the taken id was in no map at ${unheld} ticks`);
	await s.quit();
	await finish(v);
}, 60_000);

type HopBack = { id: string; taken: boolean } | undefined;

function spyHop(s: Session, onHop: (who: "P" | "Q", root: HTMLElement, back: HopBack, pick: string) => Promise<void> | void): () => void {
	const plugin = s.plugin;
	const own = plugin.pdfTakeBackOnOpen!;
	plugin.pdfTakeBackOnOpen = function (this: Plugin, root: HTMLElement, path: string, family: string, pick: string, ...rest: unknown[]) {
		const out = own.call(this, root, path, family, pick, ...rest);
		const who = path === P ? "P" : path === Q ? "Q" : undefined;
		if (!who) return out;
		return out.then(async (r) => {
			await onHop(who, root, r ? { id: r.id, taken: r.taken } : undefined, pick);
			return r;
		});
	};
	return () => {
		plugin.pdfTakeBackOnOpen = own;
	};
}

function heldOrClaimed(s: Session): Set<string> {
	const ids = new Set<string>();
	for (const h of (s.plugin.pdfResolving ?? new Map<HTMLElement, { id: string; path: string }>()).values()) ids.add(h.id);
	for (const c of s.plugin.pdfStore.claimedInstances(() => true)) ids.add(c.id);
	return ids;
}

function holdsLeft(s: Session): string[] {
	return [...(s.plugin.pdfResolving ?? [])].map(([, h]) => `${h.id} for ${h.path}`);
}

async function nextRoadSession(disk: DiskAdapter, local: Map<string, unknown>, problems: string[], v: Verdict) {
	const s = await start(disk, local, problems, [[P], [Q]]);
	const set = await inkRetired(s, disk, v);
	await s.host.createPdf(P);
	let arrived = false;
	disk.onRead = (path) => {
		if (arrived || !path.includes("/trash/")) return;
		arrived = true;
		disk.files.set(set.live, claimingP2(set.bytes));
	};
	return s;
}

it("PDF-TAKEBACK-LEFTOVER (next, hop state): after P's take-back gives the next id and before the open goes on, that id is in a hold or claim another open reads; no hold left after", async () => {
	const { disk, local, problems, v } = cellState("next-hop-state");
	const s = await nextRoadSession(disk, local, problems, v);
	let hop: string | undefined;
	let onNext = false;
	const undo = spyHop(s, (who, root, back, pick) => {
		if (who !== "P") return;
		const id = back?.id ?? pick;
		const held = heldOrClaimed(s);
		onNext = !!back && !back.taken && back.id !== pick;
		hop = `the take-back gave ${back ? `${back.id}${back.taken ? " taken" : ""}` : "nothing"} (pick ${pick}); pane id set ${s.plugin.pdfIds.has(root)}; held ${[...held].join(", ") || "none"}`;
		if (s.plugin.pdfIds.has(root)) v.red.push("the pane had its id already in the hop");
		if (!held.has(id)) v.red.push(`in the hop P's id ${id} is in no hold or claim another open reads`);
	});
	const p = await s.open(P);
	undo();
	disk.onRead = undefined;
	v.steps.push(hop ?? "P's take-back was not called", `P opened on ${p.id || "(none)"}`);
	if (hop === undefined) v.red.push("precondition: P's take-back ran");
	else if (!onNext) v.red.push("precondition: P's take-back went the next road");
	const left = holdsLeft(s);
	v.steps.push(`holds left: ${left.join(", ") || "none"}`);
	if (left.length) v.red.push(`a hold outlived the open: ${left.join(", ")}`);
	await s.quit();
	await finish(v);
}, 60_000);

it("PDF-TAKEBACK-LEFTOVER (next, Q in the hop): Q, the same bytes, opens whole after P's take-back gives the next id and before P's open goes on; P and Q get two ids, no hold left", async () => {
	const { disk, local, problems, v } = cellState("next-q-in-hop");
	const s = await nextRoadSession(disk, local, problems, v);
	let qId: string | undefined;
	let qNote = "Q not opened";
	let qOpen: Promise<unknown> = Promise.resolve();
	const undo = spyHop(s, async (who, _root, back, pick) => {
		if (who !== "P" || qId !== undefined) return;
		qId = "";
		qNote = `P's take-back gave ${back ? back.id : "nothing"} (pick ${pick}); `;
		let settled = false;
		qOpen = s.open(Q).then(
			(o) => {
				settled = true;
				qId = o.id;
			},
			(e: unknown) => {
				settled = true;
				qNote += `Q's open threw ${String(e)}; `;
			}
		);
		try {
			await vi.waitFor(() => {
				if (!settled) throw new Error("Q still opening");
			}, { timeout: 20_000, interval: 5 });
			qNote += `Q opened inside P's hop on ${qId || "(none)"}`;
		} catch {
			qNote += "Q did not end inside P's hop (20 s)";
		}
	});
	const p = await s.open(P);
	undo();
	await qOpen;
	disk.onRead = undefined;
	v.steps.push(qNote, `P opened on ${p.id || "(none)"}, Q on ${qId || "(none)"}`);
	if (!qNote.includes("inside P's hop on")) v.red.push(`precondition: ${qNote}`);
	if (!p.id || !qId || p.id === qId) v.red.push(`P ${p.id || "(none)"}, Q ${qId || "(none)"}: not two ids`);
	const left = holdsLeft(s);
	v.steps.push(`holds left: ${left.join(", ") || "none"}`);
	if (left.length) v.red.push(`a hold outlived its open: ${left.join(", ")}`);
	await s.quit();
	await finish(v);
}, 90_000);

for (const fresh of [true, false] as const) {
	it(`PDF-TAKEBACK-LEFTOVER (taken another id, ${fresh ? "next session" : "same session"}): P's take-back takes an id that is not its pick; after it ends and before the open goes on, that id is in a hold or claim another open reads; no hold left after`, async () => {
		const { disk, local, problems, v } = cellState(`taken-other-id-${fresh ? "next" : "same"}`);
		const s0 = await start(disk, local, problems, [[P], [Q]]);
		await vi.advanceTimersByTimeAsync(5_000);
		const q0 = await s0.open(Q);
		const set = await inkRetired(s0, disk, v);
		expect(set.id, "precondition: P's ink is under another id than Q's").not.toBe(q0.id);
		s0.close(q0.root);
		let s = s0;
		if (fresh) {
			await s0.quit();
			s = await start(disk, local, problems, [[P], [Q]]);
			await vi.advanceTimersByTimeAsync(5_000);
		} else {
			await s0.host.createPdf(P);
		}
		let hop: string | undefined;
		let other = false;
		const undo = spyHop(s, (who, root, back, pick) => {
			if (who !== "P") return;
			const id = back?.id ?? pick;
			const held = heldOrClaimed(s);
			other = !!back?.taken && back.id !== pick;
			hop = `the take-back gave ${back ? `${back.id}${back.taken ? " taken" : ""}` : "nothing"} (pick ${pick}); pane id set ${s.plugin.pdfIds.has(root)}; held ${[...held].join(", ") || "none"}`;
			if (!held.has(id)) v.red.push(`in the hop P's id ${id} is in no hold or claim another open reads`);
		});
		const p = await s.open(P);
		undo();
		v.steps.push(hop ?? "P's take-back was not called", `P opened on ${p.id || "(none)"}`);
		if (hop === undefined) v.red.push("precondition: P's take-back ran");
		else if (!other) v.red.push("precondition: P's take-back took an id that is not its pick");
		const left = holdsLeft(s);
		v.steps.push(`holds left: ${left.join(", ") || "none"}`);
		if (left.length) v.red.push(`a hold outlived the open: ${left.join(", ")}`);
		await s.quit();
		await finish(v);
	}, 60_000);
}
