import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore, contentStamp } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { resetForks } from "./ForkResolution";
import { computeBBox } from "../ink/Stroke";
import { emptyPage, serializePage, type PageData } from "../model/PageData";

const dir = ".handwriting";
const guid = "11111111-2222-3333-4444-555555555555";
const A = ["base"], B = [...A, "here"], N = [...B, "new"], D = [...B, "peer"];
const ink = (id: string) => {
	const x = { base: 10, here: 40, new: 70, peer: 130 }[id]!;
	const points = [{ x, y: 31, pressure: 0.5, t: 0 }, { x: x + 9, y: 40, pressure: 0.25, t: 18 }];
	return { id, points, bbox: computeBBox(points, 2), tool: "pen" as const, color: "#13579a", width: 2, createdAt: 111 };
};
const ids = (s: readonly { id: string }[] = []) => s.map((v) => v.id);
const wait = async (n = 24, ms = 1) => {
	for (let i = 0; i < n; i++) await vi.advanceTimersByTimeAsync(ms);
};
const io = () => Object.assign(new Error("busy"), { code: "EBUSY" });
type Ev = [string, string?];
class Disk extends FakeAdapter {
	hooks: Record<string, () => void> = {};
	events: Ev[] = [];
	carrierUnreadable = false;
	carrierHeld = false;
	carrierUnsized = false;
	unreadableText: string | null = null;
	mobile = false;
	constructor(readonly live: string, readonly carrier: string) {
		super();
		this.dirs.add(dir);
		this.dirs.add(dir + "/trash");
		this.refuseRenameOntoFile = true;
	}
	once(k: string) {
		if (!this.hooks[k]) return;
		this.events.push(["hook-" + k]);
		const f = this.hooks[k]!;
		delete this.hooks[k];
		f();
	}
	override async read(p: string) {
		if (p === this.carrier) this.once("before-read");
		if (p === this.carrier && this.carrierUnreadable) throw io();
		if (this.unreadableText !== null && this.files.get(p) === this.unreadableText) throw io();
		const raw = await super.read(p);
		if (p === this.live) this.once("live-read");
		if (p === this.carrier) {
			this.events.push(["read", raw]);
			this.once("after-read");
		}
		return raw;
	}
	override async stat(p: string) {
		if (p === this.carrier) this.once("stat");
		if (p === this.carrier && this.carrierUnsized) throw io();
		const found = await super.stat(p);
		if (found === null && this.mobile) throw new Error("File does not exist.");
		return found;
	}
	override async write(p: string, text: string) {
		if (p === this.carrier) {
			this.events.push(["send", text]);
			this.once("send");
		}
		return super.write(p, text);
	}
	override async exists(p: string) {
		if (p.includes(".flush-conflict-")) this.once("look-aside");
		return super.exists(p);
	}
	override async rename(a: string, b: string) {
		if (a === this.carrier) {
			this.once("move");
			if (this.carrierHeld) throw io();
			this.events.push(["move", this.files.get(a)]);
		}
		await super.rename(a, b);
		if (b === this.live && a.endsWith(".tmp")) {
			this.events.push(["land", this.files.get(b)]);
			this.once("land");
		}
	}
	override async remove(p: string) {
		if (p === this.carrier) {
			this.once("unlink");
			this.events.push(["unlink", this.files.get(p)]);
		}
		return super.remove(p);
	}
}
const open = (d: Disk) => new PageStore({ vault: { adapter: d } } as never, dir, () => Date.now());
const surfaces = ["inline", "pdf", "canvas-board"] as const;
type Surface = (typeof surfaces)[number];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.setSystemTime(1797818400000);
	resetForks();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	resetForks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function rig(surface: Surface) {
	const id = surface === "inline" ? guid : surface === "pdf" ? "pdf-9f2c41d07a5e6b38-2" : guid + ".board";
	const make = (names: string[]): PageData => ({
		...emptyPage(id),
		surface,
		...(surface === "pdf" ? { pdfPaths: ["A.pdf"] } : surface === "canvas-board" ? { boardPaths: ["B.canvas"] } : {}),
		strokes: names.map(ink),
	});
	const raw = (s: string[]) => serializePage(make(s));
	const live = dir + "/" + id + ".json";
	const carrier = live + ".flush";
	const d = new Disk(live, carrier);
	const st = open(d);
	const landings = () => d.events.filter((e) => e[0] === "land").map((e) => ids(JSON.parse(e[1]!).strokes));
	const sets = (disk: Disk) => [...disk.files.keys()].filter((p) => p.endsWith(".flush"));
	const draw = (s: string[]) => st.schedule(id, make(s));
	const hide = () => st.flushDispatch();
	const sync = (on: string[]) => {
		const incoming = JSON.stringify({ flushBase: contentStamp(raw(on)), flushInFlight: [], page: JSON.parse(raw(on === A ? [...A, "peer"] : D)) });
		d.externalWrite(carrier, incoming);
		d.events.push(["peer", incoming]);
	};
	const cold = async () => {
		const c = new Disk(live, carrier);
		c.files = new Map(d.files);
		c.mtimes = new Map(d.mtimes);
		c.dirs = new Set(d.dirs);
		c.clock = d.clock;
		vi.clearAllTimers();
		resetForks();
		const reopened = await open(c).load(id);
		await wait();
		return { c, reopened };
	};
	const failRead = () => {
		d.hooks["before-read"] = () => {
			throw io();
		};
	};
	const carried = () => {
		const text = d.files.get(carrier);
		if (text === undefined) return null;
		const c = JSON.parse(text);
		return { base: c.flushBase, inFlight: c.flushInFlight, strokes: ids(c.page.strokes) };
	};
	const undoLands = async (before: () => void) => {
		d.externalWrite(live, raw(A));
		await st.load(id);
		draw(B);
		let ack!: () => void;
		const gate = new Promise<void>((r) => (ack = r));
		const send = d.write.bind(d);
		d.write = async (p, t) => {
			await send(p, t);
			if (p === carrier) await gate;
		};
		hide();
		await wait(3, 50);
		draw(A);
		before();
		ack();
		await wait(30, 1);
		expect(landings(), "premise: only the undo's save landed").toEqual([A]);
		expect(carried()?.strokes, "premise: the undone stroke's carrier is on disk").toEqual(B);
	};
	return { id, raw, live, carrier, d, st, landings, sets, draw, hide, sync, cold, failRead, carried, undoLands };
}

const coldCases = [
	"control", "control-fast-undo", "write-fault", "read-fault", "stat-fault", "fast-undo-read",
	"two-own", "newer", "foreign-before", "foreign-during", "foreign-on-retry", "second-hide-undo",
	"failed-newer", "delayed-failed-newer", "undo-hide", "read-then-hide",
];
describe("carrier cleanup, then a cold open", () => {
	for (const surface of surfaces) for (const mode of coldCases) {
		it(`${surface} ${mode}`, async () => {
			const { id, raw, live, carrier, d, st, landings, sets, draw, hide, sync, cold, failRead } = rig(surface);
			d.externalWrite(live, raw(A));
			expect(ids((await st.load(id))?.data.strokes)).toEqual(A);
			draw(B);
			let ack!: () => void;
			if (mode === "control-fast-undo" || mode === "fast-undo-read") {
				const gate = new Promise<void>((r) => (ack = r));
				const send = d.write.bind(d);
				d.write = async (p, t) => {
					await send(p, t);
					if (p === carrier) await gate;
				};
			}
			hide();
			const first = d.files.get(carrier)!;
			expect(ids(JSON.parse(first).page.strokes)).toEqual(B);
			let expected = A;
			let liveBefore = A;
			let wantedCarrier: string[] | null = null;
			let release!: () => void;
			let second: string | undefined;
			const paused = mode === "control-fast-undo" || mode === "fast-undo-read";
			if (paused) {
				await wait(3, 50);
				draw(A);
				ack();
				if (mode === "fast-undo-read") failRead();
			} else if (mode === "write-fault") {
				d.hooks["live-read"] = () => {
					d.hooks.send = () => {
						throw io();
					};
					hide();
				};
			} else if (["read-fault", "stat-fault", "read-then-hide", "foreign-on-retry"].includes(mode)) {
				failRead();
				if (mode === "stat-fault")
					d.hooks.stat = () => {
						throw new Error("stat temporarily unavailable");
					};
			} else if (["two-own", "newer", "failed-newer", "delayed-failed-newer"].includes(mode)) {
				d.hooks["live-read"] = () => {
					draw(N);
					if (mode === "failed-newer")
						d.hooks.send = () => {
							throw io();
						};
					if (mode === "delayed-failed-newer") {
						const gate = new Promise<void>((r) => (release = r));
						const send = d.write.bind(d);
						d.write = async (p, t) => {
							if (p === carrier) {
								d.events.push(["send", t]);
								await gate;
								throw io();
							}
							return send(p, t);
						};
					}
					hide();
					second = d.files.get(carrier);
					d.failWriteTimes = 1000;
				};
				expected = mode === "two-own" || mode === "newer" ? N : B;
				liveBefore = B;
				if (expected === N) wantedCarrier = N;
			} else if (mode === "foreign-before" || mode === "foreign-during") {
				d.hooks[mode === "foreign-before" ? "land" : "after-read"] = () => sync(B);
				liveBefore = B;
				expected = D;
				wantedCarrier = D;
			}
			await wait();
			expect(landings()).toEqual([paused ? A : B]);
			expect(d.files.get(live)).toBe(raw(paused ? A : B));
			if (mode === "delayed-failed-newer") {
				release();
				await wait();
			}
			if (mode === "two-own") {
				expect(second).not.toBe(first);
				expect(d.files.get(carrier)).toBe(second);
				d.failWriteTimes = 0;
				await wait(50, 100);
				liveBefore = N;
				wantedCarrier = null;
			}
			if (!paused && expected === A) {
				if (["read-fault", "stat-fault", "read-then-hide", "foreign-on-retry"].includes(mode)) expect(d.files.get(carrier)).toBe(first);
				if (mode === "foreign-on-retry") {
					d.hooks["after-read"] = () => sync(A);
					expected = [...A, "peer"];
					wantedCarrier = expected;
				}
				draw(A);
				if (["undo-hide", "read-then-hide", "second-hide-undo"].includes(mode)) {
					hide();
					if (mode === "second-hide-undo")
						d.hooks["live-read"] = () => {
							d.hooks.send = () => {
								throw io();
							};
							hide();
						};
				}
				await wait(40, 100);
				if (mode === "foreign-on-retry" && d.hooks["after-read"]) d.once("after-read");
			}
			expect(d.files.get(live)).toBe(raw(liveBefore));
			if (mode === "stat-fault" && d.hooks.stat) delete d.hooks.stat;
			const { c, reopened } = await cold();
			const saved = d.files.get(carrier);
			const before = saved ? ids(JSON.parse(saved).page.strokes) : null;
			const shown = ids(reopened?.data.strokes);
			expect(Object.keys(d.hooks)).toEqual([]);
			if (mode === "two-own") expect(landings()).toEqual([B, N]);
			expect({ shown, before, after: sets(c) }).toEqual({ shown: expected, before: wantedCarrier, after: [] });
			expect(reopened?.data.surface).toBe(surface);
			expect(c.files.get(live)).toBe(raw(expected));
			if (wantedCarrier) {
				const ev = d.events.filter((e) => e[0] === (expected.includes("peer") ? "peer" : "send")).at(-1)!;
				expect(saved).toBe(ev[1]);
			}
		});
	}
});

const lateCases = ["foreign-before", "late-reject-undo", "late-success-undo"];
describe("carrier cleanup around a late carrier write, then a cold open", () => {
	for (const surface of surfaces) for (const mode of lateCases) {
		it(`${surface} ${mode}`, async () => {
			const { id, raw, live, carrier, d, st, landings, sets, draw, hide, sync, cold } = rig(surface);
			d.externalWrite(live, raw(A));
			expect(ids((await st.load(id))?.data.strokes)).toEqual(A);
			draw(B);
			let ack!: () => void;
			if (mode.startsWith("late-")) {
				const gate = new Promise<void>((r) => (ack = r));
				const send = d.write.bind(d);
				d.write = async (p, t) => {
					await send(p, t);
					if (p === carrier) await gate;
				};
			}
			hide();
			const first = d.files.get(carrier)!;
			expect(ids(JSON.parse(first).page.strokes)).toEqual(B);
			let expected = A;
			let liveBefore = A;
			let wantedCarrier: string[] | null = null;
			let release!: () => void;
			const paused = mode.startsWith("late-");
			if (paused) {
				await wait(3, 50);
				draw(A);
				let unblock!: () => void;
				const gate = new Promise<void>((r) => (unblock = r));
				d.hooks["live-read"] = () => {
					const send = d.write.bind(d);
					d.write = async (p, t) => {
						if (p !== carrier) return send(p, t);
						d.events.push(["defer", t]);
						await gate;
						if (mode === "late-reject-undo") {
							d.events.push(["reject"]);
							throw io();
						}
						await send(p, t);
					};
					draw([...A, "new"]);
					hide();
				};
				release = unblock;
				ack();
			} else {
				d.hooks.land = () => sync(B);
				liveBefore = B;
				expected = D;
				wantedCarrier = D;
			}
			await wait();
			expect(landings()).toEqual([paused ? A : B]);
			expect(d.files.get(live)).toBe(raw(paused ? A : B));
			if (paused) {
				expect(d.files.get(carrier)).toBe(first);
				d.hooks["late-write"] = () => {
					throw io();
				};
				const write = d.write.bind(d);
				d.write = async (p, t) => {
					if (p !== carrier) d.once("late-write");
					await write(p, t);
				};
				release();
				await wait();
				expect(landings()).toEqual([A]);
				if (mode === "late-success-undo") {
					expected = [...A, "new"];
					wantedCarrier = expected;
				}
			}
			expect(d.files.get(live)).toBe(raw(liveBefore));
			const { c, reopened } = await cold();
			const saved = d.files.get(carrier);
			const before = saved ? ids(JSON.parse(saved).page.strokes) : null;
			const shown = ids(reopened?.data.strokes);
			expect(Object.keys(d.hooks)).toEqual([]);
			expect({ shown, before, after: sets(c) }).toEqual({ shown: expected, before: wantedCarrier, after: [] });
			expect(reopened?.data.surface).toBe(surface);
			expect(c.files.get(live)).toBe(raw(expected));
			if (wantedCarrier) {
				const ev = d.events.filter((e) => e[0] === (expected.includes("peer") ? "peer" : "send")).at(-1)!;
				expect(saved).toBe(ev[1]);
			}
		});
	}
});

describe("carrier cleanup when looks keep failing", () => {
	for (const surface of surfaces) {
		it(`${surface} an undone stroke's carrier that cannot be read or moved is written over with the landed page`, async () => {
			const { raw, live, carrier, d, undoLands, carried, cold } = rig(surface);
			await undoLands(() => (d.carrierUnreadable = d.carrierHeld = true));
			await wait(40, 100);
			expect(carried(), "the carrier holds the landed page only").toEqual({ base: contentStamp(raw(A)), inFlight: [], strokes: A });
			d.carrierUnreadable = d.carrierHeld = false;
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live), after: c.files.has(carrier) }).toEqual({ shown: A, live: raw(A), after: false });
		});

		it(`${surface} an undone stroke's carrier that cannot be read under its name is moved, read and removed`, async () => {
			const { raw, live, carrier, d, undoLands, cold } = rig(surface);
			await undoLands(() => (d.carrierUnreadable = true));
			await wait(40, 100);
			expect({ carrier: d.files.has(carrier), kept: [...d.files.keys()].filter((p) => p.includes("conflict")) }).toEqual({ carrier: false, kept: [] });
			d.carrierUnreadable = false;
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live) }).toEqual({ shown: A, live: raw(A) });
		});

		it(`${surface} a hide writes over an undone stroke's carrier at once, not waiting for the quick looks`, async () => {
			const { raw, live, d, undoLands, carried, hide, cold } = rig(surface);
			await undoLands(() => (d.carrierUnreadable = d.carrierHeld = true));
			hide();
			await wait(30, 1);
			expect(carried(), "the carrier holds the landed page only").toEqual({ base: contentStamp(raw(A)), inFlight: [], strokes: A });
			d.carrierUnreadable = d.carrierHeld = false;
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live) }).toEqual({ shown: A, live: raw(A) });
		});

		it(`${surface} a quit writes the landed page over again when the first write over failed`, async () => {
			const { raw, live, carrier, d, st, undoLands, carried, cold } = rig(surface);
			await undoLands(() => (d.carrierUnreadable = d.carrierHeld = true));
			const send = d.write.bind(d);
			let refused = 0;
			d.write = async (p, t) => {
				if (p === carrier && refused++ === 0) throw io();
				return send(p, t);
			};
			await wait(40, 100);
			expect({ refused, strokes: carried()?.strokes }, "premise: the write over failed").toEqual({ refused: 1, strokes: B });
			await st.flush();
			expect(carried(), "the carrier holds the landed page only").toEqual({ base: contentStamp(raw(A)), inFlight: [], strokes: A });
			d.carrierUnreadable = d.carrierHeld = false;
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live) }).toEqual({ shown: A, live: raw(A) });
		});

		it(`${surface} a hide looks again at a carrier the landed save could not read`, async () => {
			const { id, raw, live, carrier, d, st, draw, hide, failRead } = rig(surface);
			d.externalWrite(live, raw(A));
			await st.load(id);
			draw(B);
			hide();
			failRead();
			await wait();
			expect(d.files.get(live), "premise: the save landed").toBe(raw(B));
			expect(d.files.has(carrier), "premise: its carrier could not be read then").toBe(true);
			hide();
			await wait();
			expect(d.files.has(carrier), "the hide removed it").toBe(false);
		});

		it(`${surface} a quit looks again at a carrier the landed save could not read`, async () => {
			const { id, raw, live, carrier, d, st, draw, hide, failRead } = rig(surface);
			d.externalWrite(live, raw(A));
			await st.load(id);
			draw(B);
			hide();
			failRead();
			await wait();
			expect(d.files.get(live), "premise: the save landed").toBe(raw(B));
			expect(d.files.has(carrier), "premise: its carrier could not be read then").toBe(true);
			await st.flush();
			expect(d.files.has(carrier), "the quit removed it").toBe(false);
		});

		it(`${surface} a quit writes the landed page over a carrier it still cannot read or move`, async () => {
			const { id, raw, live, carrier, d, st, draw, hide, carried, cold } = rig(surface);
			d.externalWrite(live, raw(A));
			await st.load(id);
			draw(B);
			hide();
			d.carrierUnreadable = d.carrierHeld = true;
			await wait();
			expect(d.files.get(live), "premise: the save landed").toBe(raw(B));
			await st.flush();
			expect(carried(), "the carrier holds the landed page only").toEqual({ base: contentStamp(raw(B)), inFlight: [], strokes: B });
			d.carrierUnreadable = d.carrierHeld = false;
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live), after: c.files.has(carrier), kept: [...c.files.keys()].filter((p) => p.includes("conflict")) }).toEqual({ shown: B, live: raw(B), after: false, kept: [] });
		});

		for (const how of ["read", "read under any name", "read or moved", "read or sized", "read, moved or sized"]) {
			it(`${surface} another device's carrier that cannot be ${how} is left as it is`, async () => {
				const { raw, live, carrier, d, st, undoLands, hide, sync, cold } = rig(surface);
				await undoLands(() => (d.carrierUnreadable = true));
				const ours = d.files.get(carrier)!;
				sync(A);
				const peers = d.files.get(carrier)!;
				expect(peers.length, "premise: not the size of this session's own").not.toBe(ours.length);
				if (how === "read under any name") d.unreadableText = peers;
				d.carrierHeld = how.includes("moved");
				d.carrierUnsized = how.includes("sized");
				await wait(40, 100);
				hide();
				await wait();
				await st.flush();
				expect(d.files.get(carrier)).toBe(peers);
				expect([...d.files.keys()].filter((p) => p.includes("conflict"))).toEqual([]);
				d.carrierUnreadable = d.carrierHeld = d.carrierUnsized = false;
				d.unreadableText = null;
				const { c, reopened } = await cold();
				expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live) }).toEqual({ shown: [...A, "peer"], live: raw([...A, "peer"]) });
			});
		}

		it(`${surface} another device's carrier that arrives as the move fails is left as it is`, async () => {
			const { raw, live, carrier, d, undoLands, hide, sync, cold } = rig(surface);
			await undoLands(() => (d.carrierUnreadable = true));
			d.carrierUnreadable = false;
			d.carrierHeld = true;
			d.hooks.move = () => sync(A);
			hide();
			await wait();
			expect(d.events.at(-1)?.[0], "premise: it arrived, and nothing was read or sent after").toBe("peer");
			expect(d.files.get(carrier)).toBe(d.events.at(-1)![1]);
			d.carrierHeld = false;
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live) }).toEqual({ shown: [...A, "peer"], live: raw([...A, "peer"]) });
		});

		it(`${surface} another device's carrier moved in the look goes back where a stat throws for a free name`, async () => {
			const { id, raw, live, carrier, d, st, draw, hide, sync, cold } = rig(surface);
			d.externalWrite(live, raw(A));
			await st.load(id);
			d.mobile = true;
			draw(B);
			hide();
			d.hooks["after-read"] = () => sync(B);
			await wait();
			expect(d.files.get(live), "premise: the save landed").toBe(raw(B));
			expect(d.files.get(carrier)).toBe(d.events.find((e) => e[0] === "peer")?.[1]);
			expect([...d.files.keys()].filter((p) => p.includes("conflict"))).toEqual([]);
			const { reopened } = await cold();
			expect(ids(reopened?.data.strokes)).toEqual(D);
		});

		it(`${surface} no carrier is made where none was written and a stat throws for a free name`, async () => {
			const { id, raw, live, carrier, d, st, draw, hide } = rig(surface);
			d.mobile = true;
			await st.load(id);
			draw(A);
			d.hooks.send = () => {
				throw io();
			};
			hide();
			await wait();
			expect(d.files.get(live), "premise: the save landed").toBe(raw(A));
			expect(d.hooks.send, "premise: the hide's own write failed").toBeUndefined();
			hide();
			await wait();
			await st.flush();
			expect(d.files.has(carrier)).toBe(false);
		});

		it(`${surface} a carrier covered while an older one's removal is out is removed too`, async () => {
			const { id, raw, live, carrier, d, st, landings, draw, hide, failRead, cold } = rig(surface);
			d.externalWrite(live, raw(A));
			await st.load(id);
			draw(B);
			hide();
			failRead();
			await wait();
			expect(d.files.has(carrier), "premise: the first carrier could not be read then").toBe(true);
			let open!: () => void;
			const gate = new Promise<void>((r) => (open = r));
			const remove = d.remove.bind(d);
			d.remove = async (p) => {
				if (p.includes(".flush-conflict-")) await gate;
				return remove(p);
			};
			hide();
			await wait();
			draw(N);
			hide();
			await wait();
			expect(landings(), "premise: the newer save landed").toEqual([B, N]);
			open();
			await wait();
			draw(B);
			await wait(40, 100);
			expect(d.files.get(live), "premise: the undo landed").toBe(raw(B));
			expect(d.files.has(carrier)).toBe(false);
			const { c, reopened } = await cold();
			expect({ shown: ids(reopened?.data.strokes), live: c.files.get(live) }).toEqual({ shown: B, live: raw(B) });
		});

		it(`${surface} a newer carrier sent during the look is never moved off its name`, async () => {
			const { id, raw, live, d, st, landings, draw, hide, carried } = rig(surface);
			d.externalWrite(live, raw(A));
			await st.load(id);
			draw(B);
			hide();
			let sent = false;
			d.hooks["look-aside"] = () => {
				draw(N);
				hide();
				sent = true;
				d.failWriteTimes = 1000;
			};
			await wait();
			expect(sent, "premise: sent between the look's read and its move").toBe(true);
			expect(landings(), "premise: the newer save did not land").toEqual([B]);
			expect(d.events.filter((e) => e[0] === "move").map((e) => ids(JSON.parse(e[1]!).page.strokes)), "carriers moved off the name").not.toContainEqual(N);
			expect(carried()?.strokes).toEqual(N);
		});
	}
});
