import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { TFile } from "obsidian";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyCopySvg } from "../ink/SvgExport";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { emptyPage, parsePage, READ_SCHEMA_VERSION, serializePage, type PageData } from "../model/PageData";
import { PageIdIndex } from "../model/PageIdIndex";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore, contentStamp, recoverExactPage } from "../persistence/PageStore";
import { BlockMarks, BlockPages, blockEmbedExtension, blockEmbedsIn } from "./BlockEmbedExtension";
import {
	applyBlockInkOp, beginBlockContact, bindBlockPermission, blockChangeCount, blockMoveInto, changeBlockStrokes,
	drawBlockChanges, endBlockContact, liveBlockPage, setBlockLock, setBlockSaves,
} from "./BlockInkSession";
import { blockEmbedHost } from "./BlockSvgWiring";

const note = "11111111-2222-3333-4444-555555555555";
const id = note + ".block1";
const other = note + ".block2";
const path = ".handwriting/" + id + ".json";
const picture = "note.block1.svg";
const doc = Text.of(["# Note", "![[" + picture + "]]"]);
const current = () => liveBlockPage(id)!;
const names = (p: PageData) => p.strokes.map((s) => s.id);
const tick = () => vi.advanceTimersByTimeAsync(0);

function stroke(name: string, x: number, color: string): InkStroke {
	const s = strokeFrom(name, [{ x, y: 20 }, { x: x + 30, y: 30 }]);
	const points = s.points.map((p, i) => ({ ...p, pressure: i ? 0.85 : 0.35 }));
	return { ...s, color, points, width: 2.2, bbox: computeBBox(points, 4.4) };
}

function revision(n: number): PageData {
	const page = emptyPage(id);
	page.surface = "block";
	page.blockBox = { width: 800, height: 96 };
	page.strokes = [stroke("S", 100, n < 2 ? "#1100dd" : "#22aa22")];
	if (n >= 3) page.strokes.push(stroke("T", 260, "#8833cc"));
	if (n >= 5) page.strokes.push(stroke("last", 350, "#ff0000"));
	page.unknownTop.revision = n;
	page.unknownByObject.S = { nib: "fine" };
	return page;
}

const local = () => stroke("L", 50, "#222222");
const put = () => changeBlockStrokes(id, (list) => [...list, local()], undefined, 24, 1000);
const encoded = (p: PageData) => parsePage(serializePage(p), id).data;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});

afterEach(() => {
	setBlockSaves(null);
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function vault() {
	const adapter = new FakeAdapter();
	const pageIds = new PageIdIndex();
	pageIds.register("note.md", note);
	const noteFile = (p: string) => Object.assign(Object.create(TFile.prototype) as object, { path: p });
	const app = { vault: {
		adapter, on: () => ({}), offref: () => {}, getAbstractFileByPath: (p: string) => (p.endsWith(".md") ? noteFile(p) : null),
	} };
	const store = new PageStore(app, ".handwriting");
	const plugin = {
		app, store, pageIds, pageIdWatchReady: true, settings: { pageOwners: { [note]: "note.md" } },
		notePageId: (p: string) => (p === pageIds.owner(note) ? note : null), register() {},
	};
	const host = blockEmbedHost(plugin as unknown as Parameters<typeof blockEmbedHost>[0]);
	const actual = host.loadBlock.bind(host);
	const loads = vi.spyOn(host, "loadBlock");
	const pages = new BlockPages(host);
	const writes = vi.spyOn(store, "schedule");
	setBlockSaves(store);
	bindBlockPermission(() => true);
	const file = () => adapter.files.get(path)!;
	const supply = (p: PageData) => adapter.externalWrite(path, serializePage(p));
	const pending = () => store.latestUnlanded(id);
	async function open(p: PageData = revision(0)) {
		supply(p);
		expect(await pages.load(id, "start")).toBe(true);
		expect(current()).toEqual(encoded(p));
	}
	async function hold(stamp: string, incoming: PageData | null) {
		const entered = gate(), release = gate();
		if (incoming) supply(incoming);
		loads.mockImplementationOnce(async (key) => {
			const result = incoming ? await actual(key) : null;
			entered.release();
			await release.promise;
			return result;
		});
		const done = pages.load(id, stamp);
		await Promise.race([entered.promise, done.then(() => { throw Error("The request never reached the loader"); })]);
		return () => {
			release.release();
			return done;
		};
	}
	async function cold() {
		const before = file();
		const result = await new PageStore(app, ".handwriting").load(id);
		expect(file()).toBe(before);
		return result;
	}
	async function drain() {
		expect(pending()).not.toBeNull();
		expect(await store.flushPage(id)).toBe(true);
		expect(pending()).toBeNull();
		expect(store.hasQueuedWrite(id)).toBe(false);
		const saved = parsePage(file(), id);
		expect(saved.damaged).toBeFalsy();
		expect((await cold())?.data).toEqual(saved.data);
		return saved.data;
	}
	function scan(stamp: string) {
		return blockEmbedsIn(doc, [{ from: 0, to: doc.length }], "note.md", (s) => s,
			() => ({ pageId: id, stamp }), pages.peek.bind(pages), [], new Set(), new Map(), undefined, pages.held.bind(pages));
	}
	return { adapter, app, store, plugin, pageIds, host, actual, loads, pages, writes, file, supply, pending, open, hold, cold, drain, scan };
}

describe("A recovered block keeps the order of its actual disk read", () => {
	for (const kind of ["absent", "damaged", "trash"]) {
		for (const delayed of [false, true]) {
			it(kind + " recovery " + (delayed ? "returns after newer ink" : "arrives in order"), async () => {
				const v = vault();
				const one = serializePage(revision(1));
				if (kind === "damaged") v.adapter.externalWrite(path, "{");
				if (kind === "trash") {
					const dir = v.store.trashDirIn(".handwriting");
					const file = dir + "/" + id + "-1700000000000.json";
					v.adapter.dirs.add(dir);
					v.adapter.externalWrite(file, one);
					Object.assign(v.adapter, { list: async (folder: string) => ({
						files: folder === dir && v.adapter.files.has(file) ? [file] : [], folders: [],
					}) });
				} else v.adapter.externalWrite(path + ".tmp", one);
				const ready = gate(), release = gate();
				v.loads.mockImplementationOnce(async (key) => {
					const result = await v.actual(key);
					ready.release();
					await release.promise;
					return result;
				});
				const recovered = v.pages.load(id, "recovered");
				await Promise.race([ready.promise, recovered.then(() => { throw Error("No recovery"); })]);
				expect(v.file()).toBe(one);
				if (!delayed) {
					release.release();
					expect(await recovered).toBe(true);
					expect(current()).toEqual(encoded(revision(1)));
				}
				v.supply(revision(5));
				expect(await v.pages.load(id, "newer")).toBe(true);
				expect(current()).toEqual(encoded(revision(5)));
				if (delayed) {
					release.release();
					expect.soft(await recovered).toBe(false);
					expect.soft(v.pages.peek(id, "recovered")).toBeUndefined();
				}
				expect.soft(v.pages.held(id)?.stamp).toBe("newer");
				expect(put()).not.toBeNull();
				const cold = await v.drain();
				expect.soft(cold.strokes).toEqual(encoded({ ...revision(5), strokes: [...revision(5).strokes, local()] }).strokes);
				expect.soft(cold.unknownTop.revision).toBe(5);
				const kept = [...v.adapter.files].filter(([key]) => key !== path).map(([, text]) => text);
				expect(kept).toEqual(kind === "damaged" ? ["{"] : []);
			});
		}
	}
});

describe("A failed read leaves the last readable block intact", () => {
	for (const kind of ["damaged", "newer format"]) {
		for (const action of ["Undo", "pen", "lock"]) {
			it(action + " in another pane cannot replace a " + kind + " file", async () => {
				const v = vault();
				await v.open();
				const original = put()!;
				const added: InkOp = { type: "add", pageId: id, path: id, strokes: [original.strokes.at(-1)!] };
				await v.drain();
				const bad = kind === "damaged" ? v.file().slice(0, -10)
					: JSON.stringify({ ...JSON.parse(v.file()), schemaVersion: READ_SCHEMA_VERSION + 1, futureInk: [13, 21] });
				v.adapter.externalWrite(path, bad);
				await v.pages.load(id, "unreadable");
				expect(current()).toBe(original);
				expect(v.pending()).toBeNull();
				expect(v.file()).toBe(bad);
				const handled = action === "Undo" ? applyBlockInkOp(invertInkOp(added))
					: action === "lock" ? setBlockLock(id, "toggle", undefined, 24, 1000)
					: changeBlockStrokes(id, (list) => [...list, stroke("extra", 320, "#333333")], undefined, 24, 1000) !== null;
				expect.soft(handled, "only history must stop at this step").toBe(action === "Undo");
				expect.soft(v.pending(), "no unauthorized queue entry").toBeNull();
				expect.soft(current(), "no unauthorized change").toBe(original);
				await v.store.flushPage(id);
				expect.soft(v.file(), "the only saved file").toBe(bad);
				expect.soft([...v.adapter.files.values()].includes(bad), "original bytes remain recoverable").toBe(true);
				const reopened = await v.cold();
				if (kind === "damaged") expect.soft(reopened?.damaged).toBe(true);
				else expect.soft(reopened?.futureVersion).toBe(READ_SCHEMA_VERSION + 1);
			});
		}
	}

	for (const kind of ["missing", "rejected", "unreadable"]) {
		it("the previous page stays read-only when its replacement is " + kind, async () => {
			const v = vault();
			await v.open();
			if (kind === "missing") v.adapter.files.delete(path);
			else if (kind === "rejected") v.loads.mockRejectedValueOnce(Error("read unavailable"));
			else v.loads.mockResolvedValueOnce(null);
			await v.pages.load(id, "next");
			expect.soft(v.pages.peek(id, "next")).toBeNull();
			expect(v.pages.held(id)?.stamp).toBe("start");
			expect.soft(v.scan("next")).toEqual([]);
			expect(v.writes).not.toHaveBeenCalled();
			v.supply(revision(3));
			expect(v.pages.held(id)?.page).toEqual(encoded(revision(0)));
			await v.pages.load(id, "fresh");
			expect(current()).toEqual(encoded(revision(3)));
			put();
			expect(names(await v.drain())).toEqual(["S", "T", "L"]);
		});
	}

	for (const first of [true, false]) {
		it("a missing page " + (first ? "before" : "after") + " a good reply leaves the good reply usable", async () => {
			const v = vault();
			const one = await v.hold("one", revision(1));
			const two = await v.hold("two", null);
			if (first) await two();
			await one();
			if (!first) await two();
			expect(v.pages.held(id)?.stamp).toBe("one");
			if (!first) expect.soft(v.scan("two"), "no writable fallback").toEqual([]);
			v.supply(revision(2));
			await v.pages.load(id, "fresh");
			put();
			expect((await v.drain()).strokes[0]!.color).toBe("#22aa22");
		});
	}

	it("four missing revisions cannot evict the readable picture", async () => {
		const v = vault();
		await v.open();
		for (let n = 1; n <= 4; n++) await (await v.hold(String(n), null))();
		const last = await v.hold("five", revision(5));
		expect.soft(v.pages.held(id)?.stamp).toBe("start");
		expect.soft(v.pages.held(id)?.page).toEqual(encoded(revision(0)));
		expect(v.scan("4")).toEqual([]);
		await last();
		put();
		expect(names(await v.drain())).toEqual(["S", "T", "last", "L"]);
	});
});

describe("Older replies cannot replace a newer block", () => {
	for (const order of ["123", "132", "231", "312", "321", "321 with a missing second page", "51234", "12345"]) {
		it("keeps the newest accepted ink when replies arrive " + order, async () => {
			const v = vault();
			const sequence = [...order.split(" ")[0]!].map(Number);
			v.adapter.externalWrite(".handwriting/" + other + ".json", serializePage({ ...revision(0), pageId: other }));
			expect(await v.pages.load(other, "other")).toBe(true);
			const finish = new Map<number, () => Promise<boolean>>();
			for (let n = 1; n <= sequence.length; n++) {
				const file = n === 2 && order.includes("missing") ? null : revision(n);
				finish.set(n, await v.hold(String(n), file));
			}
			let accepted = 0;
			const draws = vi.fn();
			const stop = drawBlockChanges(id, draws);
			try {
				for (const n of sequence) {
					const count = draws.mock.calls.length;
					const change = blockChangeCount(id);
					const taken = n === sequence.length;
					if (taken) accepted = n;
					expect.soft(await finish.get(n)!(), "dispatch " + n).toBe(taken);
					expect.soft(draws.mock.calls.length - count, "redraw " + n).toBe(Number(taken));
					expect.soft(blockChangeCount(id)).toBe(change);
					if (!taken) expect.soft(v.pages.peek(id, String(n))).toBeUndefined();
					expect.soft(liveBlockPage(id)).toEqual(accepted ? encoded(revision(accepted)) : undefined);
					expect.soft(v.pages.held(id)?.stamp).toBe(accepted ? String(accepted) : undefined);
					expect(v.pending()).toBeNull();
				}
			} finally {
				stop();
			}
			if (sequence.length === 5) expect.soft(v.pages.peek(id, "1")).toBeUndefined();
			expect(v.pages.held(other)?.stamp).toBe("other");
			put();
			const desired = revision(sequence.length);
			desired.strokes.push(local());
			expect.soft(v.pending()?.strokes).toEqual(desired.strokes);
			const saved = await v.drain();
			expect.soft(saved.strokes).toEqual(encoded(desired).strokes);
			expect(saved.blockBox!.width).toBe(800);
		});
	}

	it("a mark made while the third page loads starts on green", async () => {
		const v = vault();
		const blue = revision(1);
		blue.strokes[0]!.id = "old";
		const first = await v.hold("one", blue);
		await (await v.hold("two", revision(2)))();
		const last = await v.hold("three", revision(3));
		await first();
		expect.soft(v.pages.peek(id, "one")).toBeUndefined();
		expect.soft(current()).toEqual(encoded(revision(2)));
		put();
		expect.soft(v.pending()).toBeNull();
		expect(names(current())).toEqual(["S", "L"]);
		await last();
		expect.soft(names(await v.drain())).toEqual(["S", "T", "L"]);
	});

	it("a superseded reply cannot replace a waiting stroke", async () => {
		const v = vault();
		const first = await v.hold("one", revision(1));
		await (await v.hold("two", revision(2)))();
		put();
		expect.soft(v.pending()).toBeNull();
		await first();
		expect.soft(v.writes).toHaveBeenCalledTimes(1);
		expect.soft(v.pending()).toBe(current());
		expect.soft((await v.drain()).strokes[0]!.color).toBe("#22aa22");
	});

	it("an edit held by a reply that joins nothing is saved once, to the note that made it", async () => {
		const v = vault();
		const saved: Array<[string | undefined, string]> = [];
		setBlockSaves((source) => ({
			notePath: () => source ?? null,
			schedule: (pageId, page) => {
				saved.push([source, pageId]);
				v.store.schedule(pageId, page);
			},
		}));
		const first = await v.hold("one", revision(1));
		await (await v.hold("two", revision(2)))();
		expect(changeBlockStrokes(id, (list) => [...list, local()], undefined, 24, 1000, "note.md")).not.toBeNull();
		expect.soft(v.pending()).toBeNull();
		await first();
		expect.soft(saved).toEqual([["note.md", id]]);
		expect.soft(v.writes).toHaveBeenCalledTimes(1);
		expect.soft(v.pending()).toBe(current());
		const page = await v.drain();
		expect.soft(names(page)).toEqual(["S", "L"]);
		expect.soft(page.strokes[0]!.color).toBe("#22aa22");
	});
});

describe("A page waits for the last pen or lasso to lift", () => {
	for (const action of ["draw", "lock", "cancel"]) {
		it("two pictures arriving during a contact followed by " + action, async () => {
			const v = vault();
			await v.open();
			const disk = vi.spyOn(v.adapter, "read");
			beginBlockContact(id);
			v.supply(revision(3));
			const one = v.pages.load(id, "one");
			if (action === "lock") expect(setBlockLock(id, "toggle", undefined, 24, 1000)).toBe(true);
			v.supply(revision(5));
			const latest = v.file();
			const two = v.pages.load(id, "two");
			await tick();
			expect(v.loads).toHaveBeenCalledTimes(1);
			expect(v.writes).not.toHaveBeenCalled();
			if (action === "draw") put();
			endBlockContact(id);
			await Promise.all([one, two]);
			expect(v.loads).toHaveBeenCalledTimes(3);
			if (action === "cancel") {
				expect(disk).toHaveBeenCalledTimes(2);
				expect(v.writes).not.toHaveBeenCalled();
				expect(current()).toEqual(encoded(revision(5)));
				return;
			}
			expect(disk).not.toHaveBeenCalled();
			expect.soft(v.pages.peek(id, "one"), "pending memory is not a file revision").toBeUndefined();
			expect.soft(v.pages.peek(id, "two")).toBeUndefined();
			expect.soft(v.pages.held(id)?.stamp).toBe("start");
			if (action === "lock") {
				expect(current().blockBox?.locked).toBe(true);
				put();
			}
			const saved = await v.drain();
			expect(names(saved)).toEqual(["S", "L"]);
			expect(saved.blockBox?.locked === true).toBe(action === "lock");
			expect([...v.adapter.files.values()]).toContain(latest);
			await v.pages.load(id, "landed");
			expect(current()).toEqual(saved);
		});
	}

	it("two reads released on cancel keep the second picture when the first returns last", async () => {
		const v = vault();
		await v.open();
		const captured = gate(), release = gate();
		const load = v.actual;
		v.loads.mockImplementationOnce(async (key) => {
			const page = await load(key);
			captured.release();
			await release.promise;
			return page;
		}).mockImplementationOnce(async (key) => {
			await captured.promise;
			v.supply(revision(2));
			return load(key);
		});
		v.supply(revision(1));
		const disk = vi.spyOn(v.adapter, "read");
		beginBlockContact(id);
		const one = v.pages.load(id, "one"), two = v.pages.load(id, "two");
		await tick();
		expect(disk).not.toHaveBeenCalled();
		endBlockContact(id);
		await two;
		expect(disk).toHaveBeenCalledTimes(2);
		expect(current()).toEqual(encoded(revision(2)));
		release.release();
		await one;
		expect.soft(v.pages.held(id)?.stamp).toBe("two");
		expect.soft(current()).toEqual(encoded(revision(2)));
		put();
		expect.soft((await v.drain()).strokes[0]!.color).toBe("#22aa22");
	});

	for (const action of ["cancel", "erase", "move", "lift narrow first", "lift wide first"]) {
		it("a reply during contact waits through " + action, async () => {
			const v = vault();
			await v.open();
			const base = current();
			const incoming = revision(3);
			incoming.strokes[0] = base.strokes[0]!;
			const resume = await v.hold("peer", incoming);
			beginBlockContact(id);
			beginBlockContact(id);
			const done = resume();
			await tick();
			expect.soft(current(), "still down").toBe(base);
			expect.soft(v.pages.peek(id, "peer")).toBeUndefined();
			const erase = () => changeBlockStrokes(id, (list) => list.filter((s) => s.id !== "S"), undefined, 24, 1400);
			const narrow = () => changeBlockStrokes(id, (list) => [...list, local()], undefined, 24, 800);
			if (action === "lift narrow first") narrow();
			if (action === "lift wide first") erase();
			endBlockContact(id);
			await tick();
			expect.soft(v.pages.held(id)?.stamp, "one contact remains").toBe("start");
			if (action === "erase" || action === "lift narrow first") erase();
			if (action === "lift wide first") narrow();
			if (action === "move") changeBlockStrokes(id, (list) => blockMoveInto(list, ["S"], 50, 0), undefined, 24, 1000);
			endBlockContact(id);
			await done;
			expect(v.pages.held(id)?.stamp).toBe("peer");
			if (action === "cancel") {
				expect(v.pending()).toBeNull();
				expect(current()).toEqual(encoded(incoming));
			}
			if (!action.startsWith("lift")) put();
			const saved = await v.drain();
			expect.soft(names(saved)).toEqual(action === "move" || action === "cancel" ? ["S", "T", "L"] : ["T", "L"]);
			if (action === "move") expect.soft(saved.strokes[0]!.points[0]!.x).toBe(150);
		});
	}

	for (const known of [true, false]) {
		it("an erase survives a first read " + (known ? "after a newer page" : "without a starting page"), async () => {
			const v = vault();
			const first = revision(1);
			first.blockBox!.locked = true;
			const finish = await v.hold("first", first);
			if (known) await (await v.hold("second", first))();
			expect(changeBlockStrokes(id, () => [], encoded(first), 24, 800)).not.toBeNull();
			await finish();
			expect.soft(names(current())).toEqual([]);
			expect.soft(names(await v.drain())).toEqual([]);
		});
	}
});

describe("A picture and its ink can arrive separately", () => {
	for (const pictureFirst of [false, true]) {
		it("keeps incoming ink when the " + (pictureFirst ? "picture" : "ink") + " arrives first", async () => {
			const v = vault();
			await v.open(revision(1));
			const marks = new BlockMarks(v.host);
			const next = revision(3);
			const bytes = serializePage(next);
			const stamp = contentStamp(bytes);
			if (!pictureFirst) v.supply(next);
			v.adapter.externalWrite(picture, emptyCopySvg({ pageId: id, stamp }));
			expect(await marks.refresh(picture)).toBe(true);
			expect(marks.peek(picture)).toEqual({ pageId: id, stamp });
			await v.pages.load(id, stamp);
			if (pictureFirst) {
				expect(v.store.knownHash.get(id)).not.toBe(stamp);
				expect.soft(v.pages.peek(id, stamp), "no old ink under a new stamp").toBeUndefined();
				v.supply(next);
			}
			expect(await marks.refresh(picture)).toBe(false);
			await v.pages.load(id, stamp);
			expect.soft(current()).toEqual(encoded(next));
			expect(v.writes).not.toHaveBeenCalled();
			put();
			const saved = await v.drain();
			expect.soft(names(saved)).toEqual(["S", "T", "L"]);
			expect(names(saved).includes("T") || [...v.adapter.files.values()].includes(bytes)).toBe(true);
		});
	}
});

describe("Ink accepted before a failed replacement", () => {
	it("a first miss coalesces and can retry on a later request with no prior page", async () => {
		const v = vault();
		v.loads.mockResolvedValueOnce(null);
		const first = v.pages.load(id, "first");
		expect(v.pages.load(id, "first")).toBe(first);
		await first;
		expect(v.pages.held(id)).toBeUndefined();
		expect(v.scan("first")).toEqual([]);
		expect(v.loads).toHaveBeenCalledTimes(1);
		v.supply(revision(1));
		await v.pages.load(id, "first");
		expect.soft(current()).toEqual(encoded(revision(1)));
		expect(v.writes).not.toHaveBeenCalled();
	});

	it("another failed replacement after a good read locks the previous page again", async () => {
		const v = vault();
		await v.open();
		for (const n of [1, 2]) {
			v.loads.mockResolvedValueOnce(null);
			const failed = "failed" + n;
			await v.pages.load(id, failed);
			expect(v.pages.peek(id, failed)).toBeNull();
			expect(v.scan(failed)).toEqual([]);
			expect(v.pages.held(id)?.page).toEqual(encoded(revision(n - 1)));
			v.supply(revision(n));
			await v.pages.load(id, "fresh" + n);
			expect(current()).toEqual(encoded(revision(n)));
		}
		expect(v.writes).not.toHaveBeenCalled();
	});
});

describe("A block read belongs to its open note", () => {
	async function editors(v: ReturnType<typeof vault>) {
		const { editorInfoField, editorLivePreviewField } = await import("obsidian");
		const { StreamLanguage } = await import("@codemirror/language");
		const text = StreamLanguage.define({ token(stream) { stream.skipToEnd(); return null; } });
		const registered = vi.spyOn(ViewPlugin, "fromClass");
		const resolveSvg = vi.fn((link: string, _source: string) => link);
		const extension = blockEmbedExtension({ ...v.host, keep: undefined, resolveSvg });
		const Reader = registered.mock.calls.at(-1)![0] as unknown as new (view: EditorView) => {
			read(refresh: boolean): void;
			destroy(): void;
		};
		registered.mockRestore();
		function pane(source: string, links: string[]) {
			const noteText = ["# Note", ...links.map((link) => "![[" + link + "]]")].join("\n");
			const state = EditorState.create({ doc: noteText, extensions: [text, extension] });
			const field = state.field.bind(state);
			const info = { file: { path: source } };
			const live = Object.create(state) as EditorState;
			Object.defineProperty(live, "field", { value: (key: unknown) =>
				key === editorInfoField ? info : key === editorLivePreviewField ? true : field(key as never, false) });
			const dispatch = vi.fn();
			const view = { state: live, viewport: { from: 0, to: noteText.length }, dispatch };
			const reader = new Reader(view as unknown as EditorView);
			return {
				dispatch,
				reuse: () => { info.file = { path: "another.md" }; },
				refresh: () => reader.read(true),
				async scan() {
					await tick();
					reader.read(false);
					await tick();
					expect(live.doc.toString()).toBe(noteText);
					expect(resolveSvg).toHaveBeenCalledWith(links[0], source);
				},
				close: () => reader.destroy(),
			};
		}
		const marker = (file: string, stamp: string) => v.adapter.externalWrite(file, emptyCopySvg({ pageId: id, stamp }));
		const captured = gate(), release = gate();
		v.loads.mockImplementationOnce(async (key) => {
			const old = await v.actual(key);
			captured.release();
			await release.promise;
			return old;
		});
		marker(picture, "older");
		return { pane, marker, captured, release };
	}

	async function sharedPanes(earlier?: "stroke" | "word") {
		const v = vault();
		const e = await editors(v);
		const requests = vi.spyOn(BlockPages.prototype, "load");
		v.supply(revision(1));
		e.marker(picture, contentStamp(v.file()));
		e.release.release();
		const a = e.pane("note.md", [picture]);
		await a.scan();
		expect(v.loads).toHaveBeenCalledTimes(1);
		const pages = requests.mock.contexts[0] as BlockPages;
		const h = await historyForBlocks();
		if (earlier) {
			const add = (s: InkStroke) => {
				expect(changeBlockStrokes(id, (list) => [...list, s], undefined, 24, 800)).not.toBeNull();
				h.record({ type: "add", path: id, pageId: id, strokes: [s] });
			};
			if (earlier === "word") h.type();
			else add(stroke("A", 60, "#555555"));
			add(stroke("B", 210, "#223355"));
			const saved = await v.drain();
			v.supply({ ...saved, strokes: saved.strokes.filter((s) => s.id !== "B") });
			e.marker(picture, contentStamp(v.file()));
			a.refresh();
			await a.scan();
			expect(names(current())).not.toContain("B");
			expect(h.depth()).toEqual([2, 0]);
			v.writes.mockClear();
		}
		const initial = current();
		const cached = contentStamp(v.file());
		expect(pages.peek(id, cached)).toBe(initial);
		const wide = encoded(initial);
		wide.strokes.push(stroke("G", 1500, "#119944"));
		wide.blockBox = { width: 1600, height: 120, madeWidth: 800 };
		v.supply(wide);
		const disk = v.file();
		const stamp = contentStamp(disk);
		const peer = "peer.block1.svg";
		e.marker(peer, stamp);
		function delay() {
			const release = gate();
			v.loads.mockImplementationOnce(async (key) => {
				const page = await v.actual(key);
				await release.promise;
				return page;
			});
			return release;
		}
		const retired = delay();
		const otherPane = e.pane("note.md", [peer]);
		await otherPane.scan();
		expect(requests.mock.contexts.at(-1)).toBe(pages);
		expect(requests.mock.calls.at(-1)!.slice(0, 2)).toEqual([id, stamp]);
		expect(v.store.lastDiskRead.get(id)?.stamp).toBe(stamp);
		const reply = requests.mock.results.at(-1)!.value;
		const loads = v.loads.mock.calls.length;
		const close = () => { otherPane.close(); otherPane.dispatch.mockClear(); };
		const deliver = async () => {
			retired.release();
			expect(await reply).toBe(false);
			await tick();
			expect(otherPane.dispatch).not.toHaveBeenCalled();
			expect(pages.peek(id, stamp)).toBeUndefined();
			expect(pages.peek(id, cached)).toBe(initial);
		};
		const draw = (line: InkStroke) => {
			beginBlockContact(id);
			try {
				expect(changeBlockStrokes(id, (list) => [...list, line], undefined, 24, 800)).not.toBeNull();
			} finally { endBlockContact(id); }
		};
		return { v, a, e, h, close, deliver, draw, delay, loads, wide, disk };
	}

	async function observePicture(v: ReturnType<typeof vault>) {
		const { blockSvgHost, writeBlockPicturesOnSaves } = await import("./BlockSvgWiring");
		const { BlockSvgWriter, blockPictureFrame } = await import("./BlockSvgWriter");
		const { inkToSvgSliced } = await import("../ink/SvgExport");
		const asked = new Map<string, PageData>();
		const host = blockSvgHost(v.plugin as unknown as Parameters<typeof blockSvgHost>[0], asked);
		const writer = new BlockSvgWriter({
			...host, noteForId: (key) => key === note ? "note.md" : null, svgEmbedsOf: () => [picture],
			create: v.adapter.write.bind(v.adapter), modify: v.adapter.write.bind(v.adapter),
		});
		writeBlockPicturesOnSaves(v.store, writer, asked);
		return async (expected: InkStroke[]) => {
			try {
				await vi.advanceTimersByTimeAsync(1500);
				await writer.idle();
				expect.soft(v.writes).toHaveBeenCalledTimes(1);
				expect(v.pending()).toBeNull();
				expect(v.store.hasQueuedWrite(id)).toBe(false);
				expect(writer.isOwed(id)).toBe(false);
				const page = (await v.cold())!.data;
				expect.soft(page.strokes).toEqual(expected);
				expect.soft(page).toEqual(encoded(current()));
				expect(v.file()).toBe(serializePage(page));
				const svg = await inkToSvgSliced(page.strokes, { pageId: id, stamp: contentStamp(v.file()) },
					async () => true, 4, undefined, blockPictureFrame(page) ?? undefined);
				expect.soft(v.adapter.files.get(picture)).toBe(svg);
				expect([...v.adapter.files.keys()].sort()).toEqual([path, picture, "peer.block1.svg"].sort());
			} finally { writer.dispose(); }
		};
	}

	for (const mixed of [false, true]) {
		it("a cached survivor saves without a refresh with strokes " + (mixed ? "on each side of close" : "after close"), async () => {
			const { blockLayout } = await import("./BlockEmbed");
			const { v, a, close, deliver, draw, delay, loads, wide, disk } = await sharedPanes();
			const saved = await observePicture(v);
			const zoom = () => blockLayout(current().blockBox!, 600, 24)!.cam.zoom;
			const first = local(), second = stroke("M", 280, "#990099");
			if (mixed) draw(first);
			close();
			draw(mixed ? second : first);
			const waiting = current();
			expect(zoom()).toBe(0.75);
			const next = delay();
			const paint = vi.fn();
			const stop = drawBlockChanges(id, paint);
			await deliver();
			expect.soft(paint).not.toHaveBeenCalled();
			expect.soft(zoom()).toBe(0.75);
			expect.soft(current()).toBe(waiting);
			expect.soft(v.writes).not.toHaveBeenCalled();
			expect.soft(v.loads).toHaveBeenCalledTimes(loads + 1);
			expect(v.file()).toBe(disk);
			stop();
			if (!mixed) draw(second);
			next.release();
			await tick();
			expect.soft(zoom()).toBe(0.375);
			await saved(encoded({ ...wide, strokes: [...wide.strokes, first, second] }).strokes);
			expect(v.loads).toHaveBeenCalledTimes(loads + 1);
			a.close();
		});
	}

	for (const earlier of ["word", "stroke"] as const) {
		for (const state of ["saved", "idle", "reading"]) {
			it("a cached survivor keeps the earlier " + earlier + " through one Undo after a size lock while " + state, async () => {
				const { v, a, h, close, deliver, delay, loads, disk, wide } = await sharedPanes(earlier);
				const text = h.text();
				const saved = state === "idle" ? null : await observePicture(v);
				close();
				expect(setBlockLock(id, "toggle", current(), 24, 800)).toBe(true);
				if (state === "idle") a.reuse();
				const live = state === "reading" ? delay() : null;
				await deliver();
				const page = current();
				const calls = v.writes.mock.calls.length;
				const paint = vi.fn();
				const stop = drawBlockChanges(id, paint);
				expect(h.undo()).toBe(true);
				expect.soft(h.depth()).toEqual([1, 1]);
				expect.soft(h.text()).toBe(text);
				expect.soft(current()).toBe(page);
				expect(h.redo()).toBe(true);
				expect.soft(h.depth()).toEqual([2, 0]);
				expect.soft(h.text()).toBe(text);
				expect.soft(current()).toBe(page);
				expect.soft(paint).not.toHaveBeenCalled();
				expect.soft(v.writes).toHaveBeenCalledTimes(calls);
				stop();
				if (saved) {
					live?.release();
					await tick();
					await saved(wide.strokes);
					expect((await v.cold())!.data.blockBox?.locked).toBe(true);
				} else {
					expect(v.loads).toHaveBeenCalledTimes(loads);
					expect(v.file()).toBe(disk);
					expect(v.writes).not.toHaveBeenCalled();
					setBlockSaves(null);
					await v.store.flush();
					const outgoing = [...v.adapter.files].find(([name]) => name.endsWith("-outgoing.json"))?.[1];
					expect(recoverExactPage(parsePage(outgoing!, id).data)).toEqual(JSON.parse(JSON.stringify(page)));
				}
				a.close();
			});
		}
	}

	for (const order of ["before close", "live first", "closed first", "contact"]) {
		it("the cached reader uses one current reply for " + order, async () => {
			const { v, a, e, close, deliver, draw, delay, loads, wide } = await sharedPanes();
			const saved = await observePicture(v);
			if (order === "before close") draw(local());
			close();
			if (order !== "before close") draw(local());
			const active = order.endsWith("first");
			const live = delay();
			if (active) {
				e.marker(picture, "already requested");
				a.refresh();
				await a.scan();
				expect(v.loads).toHaveBeenCalledTimes(loads + 1);
			}
			if (order === "live first") {
				live.release();
				await tick();
				expect(v.writes).not.toHaveBeenCalled();
			}
			const paint = vi.fn();
			const stop = drawBlockChanges(id, paint);
			await deliver();
			if (order !== "before close") expect(paint).not.toHaveBeenCalled();
			if (order === "contact") beginBlockContact(id);
			live.release();
			await tick();
			if (order === "contact") {
				expect(paint).not.toHaveBeenCalled();
				expect(v.writes).not.toHaveBeenCalled();
				endBlockContact(id);
				await tick();
			}
			stop();
			await saved(encoded({ ...wide, strokes: [...wide.strokes, local()] }).strokes);
			expect(v.loads).toHaveBeenCalledTimes(loads + (order === "before close" ? 0 : 1));
			a.close();
		});
	}

	for (const change of ["reused", "closed", "different mark", "newer file", "removed", "shutdown"]) {
		it("the cached reader checks ownership before adoption when " + change, async () => {
			const { v, a, close, deliver, draw, delay, loads, disk } = await sharedPanes();
			close();
			draw(local());
			const waiting = current();
			const next = delay();
			await deliver();
			expect(v.loads).toHaveBeenCalledTimes(loads + 1);
			expect(v.file()).toBe(disk);
			if (change === "reused") a.reuse();
			if (change === "closed") a.close();
			if (change === "different mark") v.adapter.externalWrite(picture, emptyCopySvg({ pageId: other, stamp: "changed" }));
			if (change === "newer file") {
				v.supply(revision(5));
				await v.actual(id);
			}
			if (change === "removed") expect(await v.store.remove(id)).toBe(true);
			if (change === "shutdown") setBlockSaves(null);
			const bytes = v.file();
			const svg = v.adapter.files.get(picture);
			next.release();
			await vi.advanceTimersByTimeAsync(1500);
			expect(v.writes).not.toHaveBeenCalled();
			expect(v.loads).toHaveBeenCalledTimes(loads + 1);
			expect(v.pending()).toBeNull();
			if (change !== "shutdown") expect(current()).toBe(waiting);
			if (change === "removed") expect(v.adapter.files.has(path)).toBe(false);
			else {
				expect(v.file()).toBe(bytes);
				expect(v.adapter.files.get(picture)).toBe(svg);
				expect((await v.cold())!.data).toEqual(parsePage(bytes, id).data);
			}
			if (change === "shutdown") {
				await v.store.flush();
				const outgoing = [...v.adapter.files].find(([name]) => name.endsWith("-outgoing.json"))?.[1];
				expect(recoverExactPage(parsePage(outgoing!, id).data)).toEqual(JSON.parse(JSON.stringify(waiting)));
			}
			if (change !== "closed") a.close();
		});
	}

	for (const count of [1, 2]) {
		it("a cached pane takes over after " + count + " fresh readers close in turn", async () => {
			const { v, a, e, close, deliver, draw, delay, loads, wide, disk } = await sharedPanes();
			const panes = [a];
			for (let i = 0; i < count; i++) {
				const pane = e.pane("note.md", [picture]);
				await pane.scan();
				panes.push(pane);
			}
			expect(v.loads).toHaveBeenCalledTimes(loads);
			const saved = await observePicture(v);
			close();
			draw(local());
			let pending = delay();
			await deliver();
			for (let i = 0; i < count; i++) {
				expect(v.loads).toHaveBeenCalledTimes(loads + i + 1);
				panes[i]!.close();
				const next = delay();
				pending.release();
				await tick();
				expect(names(current())).toEqual(["S", "L"]);
				expect(v.writes).not.toHaveBeenCalled();
				expect(v.file()).toBe(disk);
				pending = next;
			}
			const last = stroke("M", 280, "#990099");
			draw(last);
			pending.release();
			await tick();
			expect.soft(v.loads).toHaveBeenCalledTimes(loads + count + 1);
			await saved(encoded({ ...wide, strokes: [...wide.strokes, local(), last] }).strokes);
			expect(v.loads).toHaveBeenCalledTimes(loads + count + 1);
			panes[count]!.close();
		});
	}

	it("the same pane can read a repaired block under a new picture stamp", async () => {
		const v = vault();
		v.supply(revision(1));
		const e = await editors(v);
		const a = e.pane("note.md", [picture]);
		await a.scan();
		e.release.release();
		await tick();
		expect(current()).toEqual(encoded(revision(1)));
		v.adapter.externalWrite(path, "{");
		e.marker(picture, "bad");
		a.refresh();
		await a.scan();
		expect(put()).toBeNull();
		v.supply(revision(3));
		e.marker(picture, "good");
		a.refresh();
		await a.scan();
		expect(current()).toEqual(encoded(revision(3)));
		put();
		expect(names(await v.drain())).toEqual(["S", "T", "L"]);
		a.close();
	});

	for (const closed of [false, true]) {
		it("a waiting move survives when the pane " + (closed ? "closes" : "stays open"), async () => {
			const v = vault();
			await v.open();
			const e = await editors(v);
			const a = e.pane("note.md", [picture]);
			await a.scan();
			expect(v.loads).toHaveBeenCalledTimes(2);
			await e.captured.promise;
			const moved = changeBlockStrokes(id, (list) => blockMoveInto(list, ["S"], 50, 0), undefined, 24, 800)!;
			expect.soft(v.pending()).toBeNull();
			const before = a.dispatch.mock.calls.length;
			if (closed) a.close();
			e.release.release();
			await tick();
			if (closed) {
				expect(a.dispatch).toHaveBeenCalledTimes(before);
				expect.soft(v.writes, "no save from the retired reader").toHaveBeenCalledTimes(1);
			} else {
				expect(a.dispatch.mock.calls.length).toBeGreaterThan(before);
				a.close();
			}
			expect.soft(current().strokes).toEqual(moved.strokes);
			expect.soft((await v.drain()).strokes).toEqual(encoded(moved).strokes);
		});
	}

	for (const situation of ["two links", "one remaining pane", "reopen", "rename"]) {
		it("keeps the new version across " + situation, async () => {
			const v = vault();
			v.supply(revision(1));
			const e = await editors(v);
			const second = situation === "reopen" ? picture : "new.block1.svg";
			const together = situation === "two links";
			if (together) e.marker(second, "newer");
			const a = e.pane("note.md", together ? [picture, second] : [picture]);
			if (together) {
				v.loads.mockImplementationOnce(async (key) => {
					await e.captured.promise;
					v.supply(revision(2));
					return v.actual(key);
				});
			}
			await a.scan();
			expect(v.loads).toHaveBeenCalled();
			await e.captured.promise;
			if (!together && situation !== "one remaining pane") a.close();
			let b = a;
			if (!together) {
				e.marker(second, "newer");
				v.supply(revision(2));
				if (situation === "rename") v.pageIds.handleRename("note.md", "new.md");
				b = e.pane(situation === "rename" ? "new.md" : "note.md", [second]);
				await b.scan();
				if (situation === "one remaining pane") a.close();
			}
			expect(v.loads).toHaveBeenCalledTimes(2);
			expect(current()).toEqual(encoded(revision(2)));
			const before = a.dispatch.mock.calls.length;
			e.release.release();
			await tick();
			expect.soft(a.dispatch).toHaveBeenCalledTimes(before);
			expect.soft(current()).toEqual(encoded(revision(2)));
			put();
			expect.soft((await v.drain()).strokes[0]!.color).toBe("#22aa22");
			b.close();
		});
	}

	for (const situation of ["before loading", "while still open", "after an edit", "while a stroke waits", "after restoration"]) {
		it("a removed block stays retired " + situation, async () => {
			const v = vault();
			const listing = (folder: string) => [...v.adapter.files.keys()].filter((key) =>
				key.startsWith(folder + "/") && !key.slice(folder.length + 1).includes("/"));
			const exists = v.adapter.exists.bind(v.adapter);
			Object.assign(v.adapter, {
				list: async (folder: string) => ({ files: listing(folder), folders: [] }),
				exists: async (key: string) => (await exists(key)) || listing(key).length > 0,
			});
			await v.open(revision(1));
			if (situation === "after an edit") put();
			const e = await editors(v);
			const waiting = situation === "before loading" || situation === "while still open";
			if (waiting) beginBlockContact(id);
			const a = e.pane("note.md", [picture]);
			await a.scan();
			if (!waiting) {
				expect(v.loads).toHaveBeenCalledTimes(2);
				await e.captured.promise;
			}
			if (situation === "while a stroke waits") put();
			if (situation === "after restoration") v.supply(revision(2));
			if (situation !== "while still open") a.close();
			expect(await v.store.remove(id)).toBe(true);
			expect(v.adapter.files.has(path)).toBe(false);
			const trash = listing(".handwriting/trash");
			expect(trash.length).toBeGreaterThan(0);
			const preserved = trash.map((key) => v.adapter.files.get(key)!);
			if (situation === "after an edit") expect(preserved.some((s) => names(parsePage(s, id).data).includes("L"))).toBe(true);
			const count = v.writes.mock.calls.length;
			if (situation === "after restoration") {
				await v.pages.load(id, "restored");
				expect(current()).toEqual(encoded(revision(2)));
			}
			if (waiting) endBlockContact(id);
			e.release.release();
			await tick();
			expect.soft(v.writes).toHaveBeenCalledTimes(count);
			if (situation === "while still open") {
				expect.soft(v.loads).toHaveBeenCalledTimes(1);
				a.close();
			}
			if (situation === "after restoration") {
				expect.soft(current()).toEqual(encoded(revision(2)));
				put();
				expect.soft((await v.drain()).strokes[0]!.color).toBe("#22aa22");
			} else {
				expect.soft(v.pending()).toBeNull();
				expect.soft(v.adapter.files.has(path)).toBe(false);
				expect.soft(trash.map((key) => v.adapter.files.get(key))).toEqual(preserved);
				if (situation === "while a stroke waits") {
					await v.pages.load(id, "restored");
					expect(names(await v.drain())).toEqual(["S", "L"]);
					return;
				}
				await v.store.flushPage(id);
				expect.soft(v.adapter.files.has(path)).toBe(false);
			}
		});
	}
});

async function historyForBlocks() {
	const { EditorView } = await import("@codemirror/view");
	const { StateEffect, Transaction } = await import("@codemirror/state");
	const { history, undo, redo, undoDepth, redoDepth, isolateHistory } = await import("@codemirror/commands");
	const { inkHistorySupport, inkApplied, inkEffect, reportSpentStep } = await import("../inline/InkHistory");
	const snapshot = StateEffect.define<number>();
	let state = EditorState.create({ doc: "note", extensions: [history(), inkHistorySupport()] });
	const view = {
		get state() { return state; }, dispatch, requestMeasure() {}, scrollSnapshot: () => snapshot.of(0),
	};
	function dispatch(input: import("@codemirror/state").Transaction | import("@codemirror/state").TransactionSpec) {
		const startState = state;
		const tr = input instanceof Transaction ? input : state.update(input);
		state = tr.state;
		if (!tr.annotation(inkApplied)) {
			for (const effect of tr.effects) if (effect.is(inkEffect) && !applyBlockInkOp(effect.value)) reportSpentStep(tr);
		}
		const update = { view, state, startState, transactions: [tr] } as unknown as import("@codemirror/view").ViewUpdate;
		for (const listener of state.facet(EditorView.updateListener)) listener(update);
	}
	return {
		record(op: InkOp) {
			dispatch({ effects: inkEffect.of(op), annotations: [inkApplied.of(true), isolateHistory.of("full")] });
		},
		type() { dispatch({ changes: { from: 4, insert: " word" }, annotations: isolateHistory.of("full") }); },
		text: () => state.doc.toString(),
		undo: () => undo(view), redo: () => redo(view), depth: () => [undoDepth(state), redoDepth(state)],
	};
}

describe("Undo stays on the intended block", () => {
	for (const undo of [false, true]) {
		it("two blocks load independently " + (undo ? "through two Undos and Redos" : "without an edit"), async () => {
			const v = vault();
			const h = await historyForBlocks();
			const { blockPageWithStrokes } = await import("./BlockGrow");
			const { moveMark } = await import("./BlockInkSession");
			const keys = [id, other];
			const fileOf = (key: string) => ".handwriting/" + key + ".json";
			const widths = () => keys.map((key) => liveBlockPage(key)!.blockBox!.width);
			const saved = () => keys.map((key) => parsePage(v.adapter.files.get(fileOf(key))!, key).data.blockBox!.width);
			for (const key of keys) {
				const far = stroke("far", 700, "#222222");
				far.points[1]!.x = 1328;
				far.bbox = computeBBox(far.points, 4.4);
				const initial = blockPageWithStrokes({ ...revision(0), pageId: key, strokes: [] }, [far], 24, 1500);
				v.adapter.externalWrite(fileOf(key), serializePage(initial));
				expect(await v.pages.load(key, "wide")).toBe(true);
				expect(changeBlockStrokes(key, (list) => blockMoveInto(list, ["far"], -600, 0), undefined, 24)).not.toBeNull();
				h.record({ type: "move", path: key, pageId: key, strokeIds: ["far"], dx: -600, dy: 0, from: [moveMark(far)] });
				expect(await v.store.flushPage(key)).toBe(true);
			}
			expect(saved()).toEqual([804.4, 804.4]);
			async function pause(key: string) {
				const entered = gate(), release = gate();
				v.loads.mockImplementationOnce(async (requested) => {
					const loaded = await v.actual(requested);
					entered.release();
					await release.promise;
					return loaded;
				});
				const done = v.pages.load(key, "narrow");
				await entered.promise;
				return () => { release.release(); return done; };
			}
			const one = await pause(id), two = await pause(other);
			if (undo) {
				expect(h.undo()).toBe(true);
				expect(widths()).toEqual([804.4, 1404.4]);
				expect(h.undo()).toBe(true);
				expect(widths()).toEqual([1404.4, 1404.4]);
				expect(h.depth()).toEqual([0, 2]);
			}
			expect(await two()).toBe(true);
			expect(await one()).toBe(true);
			expect(keys.map((key) => v.pages.held(key)?.stamp)).toEqual(["narrow", "narrow"]);
			await v.store.flush();
			expect.soft(saved()).toEqual(undo ? [1404.4, 1404.4] : [804.4, 804.4]);
			if (!undo) return;
			h.redo();
			expect.soft(h.depth()).toEqual([1, 1]);
			expect.soft(widths()).toEqual([804.4, 1404.4]);
			await v.store.flush();
			expect.soft(saved()).toEqual([804.4, 1404.4]);
			h.redo();
			await v.store.flush();
			expect.soft(saved()).toEqual([804.4, 804.4]);
			expect.soft(h.depth()).toEqual([2, 0]);
		});
	}
});

describe("Two readers waiting for the same block and stamp at pen lift", () => {
	for (const survives of [false, true]) {
		it(survives ? "loads once for the second pane alone" : "leaves the block in trash when both panes close", async () => {
			const v = vault();
			const listing = (folder: string) => [...v.adapter.files.keys()].filter((key) =>
				key.startsWith(folder + "/") && !key.slice(folder.length + 1).includes("/"));
			const exists = v.adapter.exists.bind(v.adapter);
			Object.assign(v.adapter, {
				list: async (folder: string) => ({ files: listing(folder), folders: [] }),
				exists: async (key: string) => (await exists(key)) || listing(key).length > 0,
			});
			await v.open(revision(1));
			v.adapter.externalWrite(picture, emptyCopySvg({ pageId: id, stamp: "shared" }));
			const { editorInfoField, editorLivePreviewField } = await import("obsidian");
			const { StreamLanguage } = await import("@codemirror/language");
			const text = StreamLanguage.define({ token(stream) { stream.skipToEnd(); return null; } });
			const registered = vi.spyOn(ViewPlugin, "fromClass");
			const extension = blockEmbedExtension({ ...v.host, keep: undefined, resolveSvg: (link) => link });
			const Reader = registered.mock.calls.at(-1)![0] as unknown as new (view: EditorView) => {
				read(refresh: boolean): void;
				destroy(): void;
			};
			registered.mockRestore();
			function pane() {
				const state = EditorState.create({ doc, extensions: [text, extension] });
				const field = state.field.bind(state);
				const live = Object.create(state) as EditorState;
				const info = { file: { path: "note.md" } };
				Object.defineProperty(live, "field", { value: (key: unknown) =>
					key === editorInfoField ? info : key === editorLivePreviewField ? true : field(key as never, false) });
				const dispatch = vi.fn();
				const view = { state: live, viewport: { from: 0, to: doc.length }, dispatch };
				return { dispatch, reader: new Reader(view as unknown as EditorView) };
			}

			beginBlockContact(id);
			const requests = vi.spyOn(BlockPages.prototype, "load");
			const a = pane(), b = pane();
			await tick();
			a.dispatch.mockClear();
			b.dispatch.mockClear();
			a.reader.read(false);
			b.reader.read(false);
			await tick();
			expect(requests).toHaveBeenCalledTimes(2);
			expect(requests.mock.calls.map(([key, stamp]) => [key, stamp])).toEqual([[id, "shared"], [id, "shared"]]);
			const pages = requests.mock.contexts[0] as BlockPages;
			expect(requests.mock.contexts[1]).toBe(pages);
			const done = requests.mock.results[0]!.value;
			expect(requests.mock.results[1]!.value).toBe(done);
			expect(v.loads).toHaveBeenCalledTimes(1);
			a.reader.destroy();
			if (survives) {
				put();
				expect(v.pending()).toBe(current());
			} else {
				b.reader.destroy();
				expect(await v.store.remove(id)).toBe(true);
				expect(v.adapter.files.has(path)).toBe(false);
				expect(listing(".handwriting/trash").length).toBeGreaterThan(0);
				expect(v.pending()).toBeNull();
			}
			const files = new Map(v.adapter.files);
			const queued = v.pending(), visible = current();
			const bytes = queued && serializePage(queued);
			const writes = v.writes.mock.calls.length;
			endBlockContact(id);
			expect.soft(await done).toBe(false);
			await tick();
			expect.soft(v.loads).toHaveBeenCalledTimes(survives ? 2 : 1);
			expect.soft(a.dispatch).not.toHaveBeenCalled();
			expect.soft(b.dispatch).not.toHaveBeenCalled();
			expect.soft(v.writes).toHaveBeenCalledTimes(writes);
			expect.soft(v.pending()).toBe(queued);
			expect.soft(v.store.hasQueuedWrite(id)).toBe(survives);
			expect.soft(v.adapter.files).toEqual(files);
			if (survives) {
				expect.soft(pages.peek(id, "shared")).toBeUndefined();
				expect.soft(serializePage(current())).toBe(bytes);
				expect.soft(serializePage(v.pending()!)).toBe(bytes);
				b.reader.destroy();
			} else {
				expect.soft(pages.peek(id, "shared")).toBeUndefined();
				expect.soft(current()).toBe(visible);
			}
			await v.store.flushPage(id);
			expect.soft(v.pending()).toBeNull();
			expect.soft(v.writes).toHaveBeenCalledTimes(writes);
			if (survives) expect.soft(v.file()).toBe(bytes);
			else {
				expect.soft(v.adapter.files.has(path)).toBe(false);
				expect.soft(v.adapter.files).toEqual(files);
			}
		});
	}
});

describe("A local stroke waits for the file behind the picture", () => {
	for (const order of ["older first", "newer first", "one read"]) {
		it("keeps the incoming ink through the save delay with " + order, async () => {
			const v = vault();
			await v.open();
			const older = order === "one read" ? null : await v.hold("blue", revision(1));
			const finish = await v.hold("green", revision(3));
			const disk = v.file();
			if (order === "older first") await older!();
			if (order === "newer first") await finish();
			put();
			await vi.advanceTimersByTimeAsync(701);
			expect.soft(v.writes).not.toHaveBeenCalled();
			expect.soft(v.file()).toBe(disk);
			expect.soft(names((await v.cold())!.data)).toEqual(["S", "T"]);
			if (order === "newer first") await older!();
			else await finish();
			expect.soft(v.writes).toHaveBeenCalledTimes(1);
			expect.soft(v.pending()).toEqual(current());
			const saved = await v.drain();
			expect(names(saved)).toEqual(["S", "T", "L"]);
			expect(saved.strokes[0]!.color).toBe("#22aa22");
			expect(saved.unknownTop.revision).toBe(3);
		});
	}

	for (const future of [false, true]) {
		it("holds a stroke during a " + (future ? "future" : "damaged") + " read until a readable revision arrives", async () => {
			const v = vault();
			await v.open();
			const bad = future ? JSON.stringify({ ...JSON.parse(v.file()), schemaVersion: READ_SCHEMA_VERSION + 1 }) : "{";
			v.adapter.externalWrite(path, bad);
			const entered = gate(), release = gate();
			v.loads.mockImplementationOnce(async (key) => {
				const result = await v.actual(key);
				entered.release();
				await release.promise;
				return result;
			});
			const read = v.pages.load(id, "refused");
			await entered.promise;
			put();
			release.release();
			await read;
			await vi.advanceTimersByTimeAsync(701);
			expect.soft(v.writes).not.toHaveBeenCalled();
			expect.soft(v.file()).toBe(bad);
			expect.soft(put()).toBeNull();
			v.supply(revision(3));
			await v.pages.load(id, "repaired");
			expect(names(await v.drain())).toEqual(["S", "T", "L"]);
		});
	}

	it("accepts a disk read across this device's own save", async () => {
		const v = vault();
		await v.open();
		const finish = await v.hold("incoming", revision(3));
		const changed = put()!;
		v.store.schedule(id, changed);
		await v.drain();
		expect(v.store.knownHash.get(id)).not.toBe(contentStamp(serializePage(revision(3))));
		expect(await finish()).toBe(true);
		expect(names(await v.drain())).toEqual(["S", "T", "L"]);
	});
});

describe("A shared file can change while an earlier lookup waits", () => {
	for (const fail of [false, true]) {
		it(fail ? "keeps the replacement when a save cannot be verified" : "joins the pen and a second read before the first lookup returns", async () => {
			const v = vault();
			await v.open();
			const stat = v.adapter.stat.bind(v.adapter);
			const entered = gate(), release = gate();
			vi.spyOn(v.adapter, "stat").mockImplementationOnce(async (key) => {
				entered.release();
				await release.promise;
				return stat(key);
			});
			const first = v.pages.load(id, "lookup");
			await entered.promise;
			put();
			expect.soft(v.pending()).toBeNull();
			v.supply(revision(3));
			await v.pages.load(id, "second");
			expect.soft(v.pending()).toBeNull();
			release.release();
			await first;
			expect.soft(v.writes).toHaveBeenCalledTimes(1);
			if (fail) {
				const read = v.adapter.read.bind(v.adapter);
				let failed = false;
				v.adapter.read = async (key) => {
					if (!failed && key === path && v.adapter.log.some((s) => s.endsWith(" -> " + path))) {
						failed = true;
						throw Error("Could not verify the renamed page");
					}
					return read(key);
				};
				expect(await v.store.flushPage(id)).toBe(false);
				expect(failed).toBe(true);
				v.supply(revision(5));
				const updated = v.file();
				await v.pages.load(id, "retry");
				expect.soft(v.pages.peek(id, "retry")).toBeUndefined();
				await v.drain();
				expect([...v.adapter.files.values()]).toContain(updated);
			} else {
				expect(names(await v.drain())).toEqual(["S", "T", "L"]);
				expect([...v.adapter.files.keys()]).toEqual([path]);
			}
		});
	}

	it("cannot replace a future file when a closed pane receives the refusal", async () => {
		const v = vault();
		await v.open();
		const future = JSON.stringify({ ...JSON.parse(v.file()), schemaVersion: READ_SCHEMA_VERSION + 1 });
		v.adapter.externalWrite(path, future);
		const pane = { destroyed: false };
		const entered = gate(), release = gate();
		v.loads.mockImplementationOnce(async (key) => {
			const result = await v.actual(key);
			entered.release();
			await release.promise;
			return result;
		});
		const done = v.pages.load(id, "future", pane);
		await entered.promise;
		put();
		pane.destroyed = true;
		release.release();
		await done;
		await v.store.flushPage(id);
		expect.soft(v.file()).toBe(future);
		expect.soft(v.writes).not.toHaveBeenCalled();
	});
});

describe("An unreadable replacement has no writable fallback", () => {
	for (const kind of ["future", "damaged", "missing"]) {
		it("an old reply cannot lift a refusal for a " + kind + " file", async () => {
			const v = vault();
			await v.open();
			const earlier = await v.hold("earlier", revision(1));
			if (kind === "missing") v.adapter.files.delete(path);
			else v.adapter.externalWrite(path, kind === "damaged" ? "{" :
				JSON.stringify({ ...JSON.parse(v.file()), schemaVersion: READ_SCHEMA_VERSION + 1 }));
			const original = v.file();
			await v.pages.load(id, "unavailable");
			await earlier();
			expect.soft(put()).toBeNull();
			await v.store.flushPage(id);
			expect.soft(v.file()).toBe(original);
			expect.soft(v.writes).not.toHaveBeenCalled();
		});
	}

	it("a lookup stalled before a future file refuses changes even after a later request returned", async () => {
		const v = vault();
		await v.open();
		const entered = gate(), release = gate();
		const stat = v.adapter.stat.bind(v.adapter);
		vi.spyOn(v.adapter, "stat").mockImplementationOnce(async (key) => {
			entered.release();
			await release.promise;
			return stat(key);
		});
		const first = v.pages.load(id, "first");
		await entered.promise;
		v.supply(revision(2));
		await v.pages.load(id, "second");
		const future = JSON.stringify({ ...JSON.parse(v.file()), schemaVersion: READ_SCHEMA_VERSION + 1 });
		v.adapter.externalWrite(path, future);
		release.release();
		await first;
		expect.soft(put()).toBeNull();
		await v.store.flushPage(id);
		expect.soft(v.file()).toBe(future);
	});
});

describe("A refused reply cannot spend another block's history", () => {
	for (const action of ["undo", "redo"] as const) {
		it(action + " stops at the unreadable block and leaves the other line alone", async () => {
			const v = vault();
			const h = await historyForBlocks();
			const keys = action === "undo" ? [other, id] : [id, other];
			for (const key of keys) {
				v.adapter.externalWrite(".handwriting/" + key + ".json", serializePage({ ...revision(0), pageId: key }));
				expect(await v.pages.load(key, "start")).toBe(true);
				const added = local();
				expect(changeBlockStrokes(key, (list) => [...list, added], undefined, 24, 1000)).not.toBeNull();
				h.record({ type: "add", pageId: key, path: key, strokes: [added] });
				expect(await v.store.flushPage(key)).toBe(true);
			}
			if (action === "redo") {
				expect(h.undo()).toBe(true);
				expect(h.undo()).toBe(true);
				for (const key of keys) expect(await v.store.flushPage(key)).toBe(true);
			}
			const prior = liveBlockPage(other)!;
			const before = current();
			v.adapter.externalWrite(path, "{");
			await v.pages.load(id, "damaged");
			expect(h[action]()).toBe(true);
			expect.soft(liveBlockPage(other)).toBe(prior);
			expect.soft(current()).toBe(before);
			expect.soft(h.depth()).toEqual([1, 1]);
			expect.soft(v.store.latestUnlanded(other)).toBeNull();
			expect(v.pending()).toBeNull();
			expect(v.file()).toBe("{");
		});
	}
});

describe("A different reader cannot hide a newer file from the next stroke", () => {
	it("keeps the newer file when a copy cannot make its picture between two replies", async () => {
		const v = vault();
		await v.open();
		const release = await v.hold("first", revision(1));
		v.supply(revision(3));
		expect(await v.pages.load(id, "second")).toBe(true);
		v.supply(revision(5));
		const exact = v.file();
		const { blockKeepHost } = await import("./BlockKeepWiring");
		const keeper = blockKeepHost({ app: v.app, store: v.store } as unknown as Parameters<typeof blockKeepHost>[0]);
		expect(names((await keeper.loadPage(id))!)).toEqual(["S", "T", "last"]);
		expect(await release()).toBe(false);
		expect(names(current())).toEqual(["S", "T"]);
		put();
		expect(names(await v.drain())).toEqual(["S", "T", "L"]);
		expect([...v.adapter.files.values()]).toContain(exact);
	});

	it("an interrupted write returning late cannot replace a newer line", async () => {
		const v = vault();
		v.adapter.externalWrite(path + ".tmp", serializePage(revision(1)));
		const entered = gate(), resume = gate();
		const settle = v.store.settleLeftoverSaves.bind(v.store);
		vi.spyOn(v.store, "settleLeftoverSaves").mockImplementationOnce(async (...args) => {
			const result = await settle(...args);
			entered.release();
			await resume.promise;
			return result;
		});
		const first = v.pages.load(id, "recovery");
		await Promise.race([entered.promise, first.then(() => { throw Error("No interrupted save was restored"); })]);
		v.supply(revision(5));
		expect(await v.pages.load(id, "new")).toBe(true);
		expect(names(current())).toEqual(["S", "T", "last"]);
		resume.release();
		await first;
		expect.soft(names(current())).toEqual(["S", "T", "last"]);
		expect.soft(v.pages.held(id)?.stamp).toBe("new");
		put();
		expect(names(await v.drain())).toEqual(["S", "T", "last", "L"]);
	});
});

for (const refused of [false, true]) {
	it("recovery finishing its stat cannot release a later " + (refused ? "refusal" : "successful read"), async () => {
		const v = vault();
		const one = serializePage(revision(1));
		v.adapter.externalWrite(path, "{");
		v.adapter.externalWrite(path + ".tmp", one);
		const pause = gate(), resume = gate();
		const stat = v.adapter.stat.bind(v.adapter);
		vi.spyOn(v.adapter, "stat").mockImplementation(async (key) => {
			const result = await stat(key);
			if (key === path && v.file() === one) {
				pause.release();
				await resume.promise;
			}
			return result;
		});
		const recovery = v.pages.load(id, "old");
		await Promise.race([pause.promise, recovery.then(() => { throw Error("Missed the promoted file"); })]);
		const later = refused ? "{\"cut\":" : serializePage(revision(5));
		v.adapter.externalWrite(path, later);
		await v.pages.load(id, "later");
		const proof = v.store.lastDiskRead.get(id);
		expect(proof?.stamp).toBe(refused ? null : contentStamp(later));
		const hash = v.store.knownHash.get(id);
		resume.release();
		expect.soft(await recovery).toBe(false);
		expect.soft(v.store.lastDiskRead.get(id)).toBe(proof);
		expect.soft(v.store.knownHash.get(id)).toBe(hash);
		expect.soft(v.pages.peek(id, "old")).toBeUndefined();
		if (refused) {
			expect.soft(v.store.unreadable.get(id)).toBe(contentStamp(later));
			expect(liveBlockPage(id)).toBeUndefined();
		} else expect(current()).toEqual(encoded(revision(5)));
		expect(v.file()).toBe(later);
		expect(v.writes).not.toHaveBeenCalled();
	});
}

it("an unverified reply cannot release a different reader's marks", async () => {
	const v = vault();
	await v.open(revision(5));
	const release = vi.spyOn(v.host, "acceptBlockRead");
	v.loads.mockResolvedValueOnce(revision(1));
	expect(await v.pages.load(id, "unverified")).toBe(false);
	expect(v.pages.peek(id, "unverified")).toBeUndefined();
	expect(current()).toEqual(encoded(revision(5)));
	expect(release).not.toHaveBeenCalled();
});

describe("A cut and a change to the original line stay separate", () => {
	it("keeps the cut as a separate copy when the original changes colour", async () => {
		const { splitStrokeByCircle } = await import("../ink/Eraser");
		const v = vault();
		const first = revision(0);
		const line = first.strokes[0]!;
		line.points = Array.from({ length: 41 }, (_, i) => ({ x: 100 + 10 * i, y: 40, pressure: 0.5, t: i * 4 }));
		line.bbox = computeBBox(line.points, 4.4);
		await v.open(first);
		let serial = 0;
		const pieces = splitStrokeByCircle(line, 300, 40, 20, () => "cut" + ++serial);
		expect(pieces).toHaveLength(2);
		const release = await v.hold("cut", { ...first, strokes: pieces });
		const original = v.file();
		const before = current().strokes[0]!.color;
		const after = "#880000";
		expect(changeBlockStrokes(id, (list) => list.map((s) => ({ ...s, color: after })), undefined, 24, 1000)).not.toBeNull();
		await release();
		expect.soft(names(current())).toEqual(["S"]);
		expect.soft(names(await v.drain())).toEqual(["S"]);
		expect.soft([...v.adapter.files.values()]).toContain(original);
		expect(applyBlockInkOp({ type: "recolour", path: id, pageId: id, strokeIds: ["S"], before: [after], after: [before] })).toBe(true);
		expect((await v.drain()).strokes).toEqual(encoded(first).strokes);
	});
});

describe("Ink that is waiting for another reader", () => {
	for (const finish of ["waiting", "refused", "removed"] as const) {
		it("keeps a recoverable line at shutdown when its read is " + finish, async () => {
			const v = vault();
			await v.open();
			if (finish === "refused") v.adapter.externalWrite(path, "{");
			const entered = gate(), resume = gate();
			v.loads.mockImplementationOnce(async (key) => {
				const result = await v.actual(key);
				entered.release();
				await resume.promise;
				return result;
			});
			const pending = v.pages.load(id, "sync");
			await entered.promise;
			const exact = v.file();
			const localPage = put()!;
			await vi.advanceTimersByTimeAsync(900);
			if (finish === "removed") expect(await v.store.remove(id)).toBe(true);
			if (finish !== "waiting") {
				resume.release();
				await pending;
			}
			v.store.flushDispatch();
			await v.store.flush();
			expect(v.writes).not.toHaveBeenCalled();
			setBlockSaves(null);
			await v.store.flush();
			if (finish === "waiting") {
				resume.release();
				await pending;
			}
			expect(v.writes).not.toHaveBeenCalled();
			if (finish === "removed") expect(v.adapter.files.has(path)).toBe(false);
			else expect(v.file()).toBe(exact);
			const kept = [...v.adapter.files].filter(([key]) => key.includes(".conflict-"));
			const outgoing = kept.find(([key]) => key.endsWith("-outgoing.json"))?.[1];
			expect(outgoing).toBeDefined();
			expect(recoverExactPage(parsePage(outgoing!, id).data)).toEqual(JSON.parse(JSON.stringify(localPage)));
			expect(kept.find(([key]) => key.endsWith("-incoming.json"))?.[1]).toBe(serializePage(encoded(revision(0))));
		});
	}

	it("does not restore a block removed while its folder is being looked up", async () => {
		const v = vault();
		const listing = (folder: string) => [...v.adapter.files.keys()].filter((key) =>
			key.startsWith(folder + "/") && !key.slice(folder.length + 1).includes("/"));
		const exists = v.adapter.exists.bind(v.adapter);
		Object.assign(v.adapter, {
			list: async (folder: string) => ({ files: listing(folder), folders: [] }),
			exists: async (key: string) => (await exists(key)) || listing(key).length > 0,
		});
		await v.open();
		const entered = gate(), resume = gate();
		const resolve = v.store.resolvePath.bind(v.store);
		vi.spyOn(v.store, "resolvePath").mockImplementationOnce(async (key) => {
			const result = await resolve(key);
			entered.release();
			await resume.promise;
			return result;
		});
		const running = v.pages.load(id, "absent");
		await entered.promise;
		expect(await v.store.remove(id)).toBe(true);
		expect(v.adapter.files.has(path)).toBe(false);
		const trash = listing(".handwriting/trash");
		expect(trash.length).toBeGreaterThan(0);
		resume.release();
		expect(await running).toBe(false);
		expect.soft(v.adapter.files.has(path)).toBe(false);
		expect(listing(".handwriting/trash")).toEqual(trash);
	});

	for (const late of [false, true]) {
		it("keeps the exact width saved to hundredths with Undo " + (late ? "before" : "after") + " the reply", async () => {
			const { moveMark } = await import("./BlockInkSession");
			const v = vault();
			const first = revision(0);
			const line = first.strokes[0]!;
			line.points = [{ x: 700, y: 20, t: 0, pressure: 0.5 }, { x: 923.6, y: 20, t: 8, pressure: 0.5 }];
			line.width = 2.203;
			line.bbox = computeBBox(line.points, 2 * line.width);
			first.blockBox = { width: 1000.01, height: 96, madeWidth: 800 };
			await v.open(first);
			const from = moveMark(current().strokes[0]!);
			expect(changeBlockStrokes(id, (list) => blockMoveInto(list, ["S"], -400, 0), undefined, 24, 1000)).not.toBeNull();
			const narrow = await v.drain();
			const resume = await v.hold("narrow", narrow);
			if (!late) await resume();
			expect(applyBlockInkOp(invertInkOp({ type: "move", path: id, pageId: id, strokeIds: ["S"], dx: -400, dy: 0, from: [from] }))).toBe(true);
			if (late) await resume();
			expect.soft(current().blockBox!.width).toBe(1000.01);
			expect((await v.drain()).blockBox!.width).toBe(1000.01);
		});
	}

	it("keeps the original stroke fields when a move meets a deletion", async () => {
		const v = vault();
		await v.open();
		const later = revision(1);
		later.strokes = [];
		delete later.unknownByObject.S;
		const resume = await v.hold("empty", later);
		expect(changeBlockStrokes(id, (list) => blockMoveInto(list, ["S"], 20, 0), undefined, 24, 1000)).not.toBeNull();
		await resume();
		expect.soft(current().unknownByObject.S).toEqual({ nib: "fine" });
		expect((await v.drain()).unknownByObject.S).toEqual({ nib: "fine" });
	});
});

describe("A waiting line has its own recovery file", () => {
	it("keeps the earlier copy through a failed first write on unload", async () => {
		const v = vault();
		await v.open();
		const resume = await v.hold("later", revision(3));
		const incoming = v.file();
		const newer = put()!;
		const at = 1700000000000;
		vi.spyOn(Date, "now").mockReturnValue(at);
		const old = path.slice(0, -5) + ".conflict-" + at + ".json";
		v.adapter.externalWrite(old, serializePage(revision(1)));
		const exact = v.adapter.files.get(old);
		v.adapter.failWriteTimes = 1;
		setBlockSaves(null);
		await v.store.flush();
		await resume();
		expect(v.file()).toBe(incoming);
		expect(v.adapter.files.get(old)).toBe(exact);
		const kept = [...v.adapter.files].find(([key]) => key.endsWith("-outgoing.json"))?.[1];
		expect(kept).toBeDefined();
		expect(recoverExactPage(parsePage(kept!, id).data)).toEqual(JSON.parse(JSON.stringify(newer)));
	});
});

describe("A disk decision belongs to the bytes that arrived", () => {
	it("retains the latest copy when the pane that read it closes before delivery", async () => {
		const v = vault();
		await v.open();
		const earlier = await v.hold("before", revision(1));
		const entered = gate(), resume = gate();
		v.supply(revision(5));
		const latest = v.file();
		v.loads.mockImplementationOnce(async (key) => {
			const result = await v.actual(key);
			entered.release();
			await resume.promise;
			return result;
		});
		const pane = { destroyed: false };
		const later = v.pages.load(id, "after", pane);
		await entered.promise;
		expect(await earlier()).toBe(false);
		pane.destroyed = true;
		resume.release();
		expect(await later).toBe(false);
		expect(v.pages.held(id)?.stamp).toBe("start");
		put();
		await v.drain();
		expect([...v.adapter.files.values()]).toContain(latest);
	});

	it("a refused stamp stays read-only until its file is read whole", async () => {
		const v = vault();
		await v.open();
		v.adapter.files.delete(path);
		expect(await v.pages.load(id, "missing")).toBe(true);
		expect(await v.pages.load(id, "missing")).toBe(false);
		expect(v.scan("missing")).toEqual([]);
		expect(put()).toBeNull();
		v.supply(revision(3));
		expect(await v.pages.load(id, "missing")).toBe(true);
		expect(v.scan("missing")).toHaveLength(1);
		expect(names(current())).toEqual(["S", "T"]);
	});
});

describe("Recovered pages also have to match the latest disk read", () => {
	for (const kind of ["future", "damaged"]) {
		it("does not release waiting ink over a " + kind + " file after recovery", async () => {
			const v = vault();
			await v.open();
			v.adapter.files.delete(path);
			v.adapter.externalWrite(path + ".tmp", serializePage(revision(1)));
			const entered = gate(), resume = gate();
			const settle = v.store.settleLeftoverSaves.bind(v.store);
			vi.spyOn(v.store, "settleLeftoverSaves").mockImplementationOnce(async (...args) => {
				const result = await settle(...args);
				entered.release();
				await resume.promise;
				return result;
			});
			const pending = v.pages.load(id, "interrupted");
			await Promise.race([entered.promise, pending.then(() => { throw Error("No interrupted save was restored"); })]);
			const bad = kind === "damaged" ? "{" : JSON.stringify({ ...JSON.parse(v.file()), schemaVersion: READ_SCHEMA_VERSION + 1 });
			v.adapter.externalWrite(path, bad);
			put();
			await v.pages.load(id, "refusal");
			resume.release();
			await pending;
			expect.soft(v.writes).not.toHaveBeenCalled();
			expect.soft(put()).toBeNull();
			await v.store.flush();
			expect(v.file()).toBe(bad);
		});
	}
});

describe("Undo stays on the intended block", () => {
	for (const prior of ["line", "word", "move"]) {
		it("a peer removing the last line cannot cost the earlier " + prior, async () => {
			const v = vault();
			const history = await historyForBlocks();
			const first = revision(0);
			first.strokes = [];
			await v.open(first);
			const add = (s: InkStroke) => {
				expect(changeBlockStrokes(id, (list) => [...list, s], undefined, 24, 1000)).not.toBeNull();
				history.record({ type: "add", path: id, pageId: id, strokes: [s] });
			};
			add(stroke("S0", 50, "#222222"));
			if (prior === "word") history.type();
			const previous = history.text();
			const last = stroke("S1", 100, "#333333");
			add(last);
			if (prior === "move") {
				const strokeIds = ["S1"];
				expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 50, 0))).not.toBeNull();
				history.record({ type: "move", path: id, pageId: id, strokeIds, dx: 50, dy: 0, from: [last.points[0]!] });
			}
			const peer = await v.drain();
			peer.strokes = peer.strokes.slice(0, 1);
			v.supply(peer);
			await v.pages.load(id, "peer");
			expect(names(current())).toEqual(["S0"]);
			const depth = history.depth();
			expect(depth).toEqual([prior === "line" ? 2 : 3, 0]);
			history.undo();
			expect.soft(history.text()).toBe(previous);
			expect.soft(names(current())).toEqual(["S0"]);
			expect.soft(history.depth()[1]!).toBeLessThanOrEqual(1);
			if (v.pending()) expect.soft(names(await v.drain())).toEqual(["S0"]);
			history.redo();
			if (v.pending()) await v.drain();
			expect.soft(history.text()).toBe(previous);
			expect.soft(names(current())).toEqual(["S0"]);
		});
	}

});

describe("History stops on the exact line another device removed", () => {
	for (const prior of ["line", "word", "move"]) {
		it("one keypress at a time leaves the saved picture intact after a deleted " + prior, async () => {
			const { inkToSvg } = await import("../ink/SvgExport");
			const v = vault();
			const h = await historyForBlocks();
			const first = revision(0);
			first.strokes = [];
			await v.open(first);
			const add = (s: InkStroke) => {
				expect(changeBlockStrokes(id, (list) => [...list, s], undefined, 24, 1000)).not.toBeNull();
				h.record({ type: "add", path: id, pageId: id, strokes: [s] });
			};
			add(stroke("A", 50, "#111111"));
			if (prior === "word") h.type();
			const beforeText = h.text();
			const last = stroke("B", 110, "#0000ff");
			add(last);
			if (prior === "move") {
				const strokeIds = ["B"];
				expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 45, 4), undefined, 24)).not.toBeNull();
				h.record({ type: "move", pageId: id, path: id, strokeIds, dx: 45, dy: 4, from: [last.points[0]!] });
			}
			const peer = await v.drain();
			peer.strokes = peer.strokes.slice(0, 1);
			v.supply(peer);
			await v.pages.load(id, "peer");
			const depth = prior === "line" ? 2 : 3;
			const bytes = v.file();
			const picture = inkToSvg(peer.strokes);
			const shown = current();
			const drawn = vi.fn();
			const stop = drawBlockChanges(id, drawn);
			drawn.mockClear();
			v.writes.mockClear();
			const unchanged = async (back: number) => {
				expect(h.depth()).toEqual([depth - back, back]);
				expect(h.text()).toBe(beforeText);
				expect(current()).toBe(shown);
				expect(current().blockBox).toEqual(peer.blockBox);
				expect(v.pending()).toBeNull();
				expect(v.writes).not.toHaveBeenCalled();
				expect(drawn).not.toHaveBeenCalled();
				await v.store.flush();
				expect(v.file()).toBe(bytes);
				const fresh = (await v.cold())!.data;
				expect(names(fresh)).toEqual(["A"]);
				expect(inkToSvg(fresh.strokes)).toBe(picture);
				expect(inkToSvg(current().strokes)).toBe(picture);
			};
			for (let i = 0; i < 2; i++) {
				expect(h.undo()).toBe(true);
				await unchanged(1);
				expect(h.redo()).toBe(true);
				await unchanged(0);
			}
			expect(h.undo()).toBe(true);
			await unchanged(1);
			if (prior === "move") {
				expect(h.undo()).toBe(true);
				await unchanged(2);
			}
			stop();
			expect(h.undo()).toBe(true);
			if (prior === "word") {
				expect(h.text()).toBe("note");
				expect(names(current())).toEqual(["A"]);
			} else {
				expect(names(await v.drain())).toEqual([]);
			}
			for (let i = 0; i < (prior === "move" ? 3 : 2); i++) {
				expect(h.redo()).toBe(true);
				if (v.pending()) await v.drain();
				expect(names(current())).toEqual(["A"]);
			}
			expect(h.text()).toBe(beforeText);
			expect(h.depth()).toEqual([depth, 0]);
		});
	}

	it("still undoes a present line and retries it after the file is repaired", async () => {
		const v = vault();
		await v.open();
		const line = local();
		changeBlockStrokes(id, (list) => [...list, line], undefined, 24);
		const op: InkOp = { type: "add", path: id, pageId: id, strokes: [line] };
		const undo = invertInkOp(op);
		const good = await v.drain();
		v.adapter.externalWrite(path, "{");
		await v.pages.load(id, "failed");
		expect(applyBlockInkOp(undo)).toBe(true);
		expect(v.pending()).toBeNull();
		v.supply(good);
		await v.pages.load(id, "repaired");
		expect(applyBlockInkOp(undo)).toBe(true);
		expect(names(await v.drain())).toEqual(["S"]);
		expect(applyBlockInkOp(op)).toBe(true);
		expect(names(await v.drain())).toEqual(["S", "L"]);
	});

	it("a different step with the same name is still spent", async () => {
		const v = vault();
		await v.open();
		const original = local();
		changeBlockStrokes(id, (list) => [...list, original], undefined, 24);
		await v.drain();
		v.supply(revision(0));
		await v.pages.load(id, "removed");
		const step: InkOp = { type: "add", path: id, pageId: id, strokes: [original] };
		const remove = invertInkOp(step);
		expect(applyBlockInkOp(invertInkOp({ ...step, strokes: [local()] }))).toBe(true);
		expect(applyBlockInkOp({ ...remove, pageId: other })).toBe(false);
		expect(applyBlockInkOp({ ...remove, historyIdentity: Symbol() })).toBe(true);
		expect(applyBlockInkOp(remove)).toBe(true);
		expect(applyBlockInkOp(invertInkOp({ ...step, strokes: [original] }))).toBe(true);
		expect(applyBlockInkOp(invertInkOp(remove))).toBe(true);
		expect(names(current())).toEqual(["S"]);
		expect(v.pending()).toBeNull();
	});

	it("a replacement, an unsettled read and a new session give no proof of deletion", async () => {
		const v = vault();
		await v.open();
		const line = local();
		changeBlockStrokes(id, (list) => [...list, line], undefined, 24);
		await v.drain();
		const remove = invertInkOp({ type: "add", path: id, pageId: id, strokes: [line] });
		v.supply(revision(3));
		await v.pages.load(id, "replacement");
		expect(applyBlockInkOp(remove)).toBe(true);
		const done = await v.hold("pending", revision(5));
		expect(applyBlockInkOp(remove)).toBe(true);
		await done();
		setBlockSaves(null);
		setBlockSaves(v.store);
		bindBlockPermission(() => true);
		expect(applyBlockInkOp(remove)).toBe(true);
	});
});

it("only the deleted movement and its own inverse stop at the missing line", async () => {
	const v = vault();
	await v.open();
	const strokeIds = ["S"];
	const from = current().strokes[0]!.points[0]!;
	const forward: InkOp = { type: "move", path: id, pageId: id, strokeIds, dx: 40, dy: 0, from: [from] };
	expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 40, 0), undefined, 24)).not.toBeNull();
	const moved = await v.drain();
	const removed = revision(1);
	removed.strokes = [];
	v.supply(removed);
	await v.pages.load(id, "deleted");
	expect(applyBlockInkOp(invertInkOp({ ...forward, dx: 39, strokeIds: ["S"] }))).toBe(true);
	expect(applyBlockInkOp(invertInkOp({ ...forward, from: [{ x: from.x + 0.001, y: from.y }], strokeIds: ["S"] }))).toBe(true);
	const back = invertInkOp(forward);
	expect(applyBlockInkOp(back)).toBe(true);
	expect(applyBlockInkOp({ ...forward, strokeIds: ["S"] })).toBe(true);
	expect(applyBlockInkOp(forward)).toBe(true);
	expect(v.pending()).toBeNull();
	v.supply(moved);
	await v.pages.load(id, "again");
	expect(applyBlockInkOp(back)).toBe(true);
	expect((await v.drain()).strokes[0]!.points[0]!.x).toBe(from.x);
});

describe("A matched history step stays with the line that was removed", () => {
	for (const when of ["during", "after"] as const) {
		it("Redo cannot restore a deleted stroke " + when + " a later read of unrelated ink", async () => {
			const v = vault();
			const h = await historyForBlocks();
			await v.open();
			const line = local();
			changeBlockStrokes(id, (list) => [...list, line], undefined, 24, 1000);
			h.record({ type: "add", path: id, pageId: id, strokes: [line] });
			await v.drain();
			v.supply(revision(0));
			await v.pages.load(id, "without-local");
			expect(h.undo()).toBe(true);
			expect(h.depth()).toEqual([0, 1]);
			expect(v.pending()).toBeNull();
			const resume = await v.hold("next", revision(3));
			const exact = v.file();
			const { inkToSvg } = await import("../ink/SvgExport");
			const svg = inkToSvg(encoded(revision(3)).strokes);
			if (when === "after") await resume();
			v.writes.mockClear();
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			expect(h.redo()).toBe(true);
			expect.soft(draw).not.toHaveBeenCalled();
			stop();
			expect(h.depth()).toEqual([1, 0]);
			if (when === "during") await resume();
			await v.store.flush();
			expect.soft(names(current())).toEqual(["S", "T"]);
			expect.soft(v.writes).not.toHaveBeenCalled();
			expect.soft(v.file()).toBe(exact);
			expect.soft(names((await v.cold())!.data)).toEqual(["S", "T"]);
			expect.soft(inkToSvg((await v.cold())!.data.strokes)).toBe(svg);
			expect(h.undo()).toBe(true);
			expect(h.redo()).toBe(true);
			expect(v.pending()).toBeNull();
			expect(names(current())).toEqual(["S", "T"]);
		});
	}
});

describe("A read of the saved picture keeps the original history", () => {
	for (const kind of ["line", "move"]) {
		it("the saved " + kind + " still owns its history step after two file reads", async () => {
			const { inkToSvg } = await import("../ink/SvgExport");
			const v = vault();
			await v.open();
			const h = await historyForBlocks();
			h.type();
			const line = local();
			const text = h.text();
			changeBlockStrokes(id, (list) => [...list, line], undefined, 24, 1000);
			h.record({ type: "add", path: id, pageId: id, strokes: [line] });
			if (kind === "move") {
				const strokeIds = ["L"];
				expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 62, 5), undefined, 24)).not.toBeNull();
				h.record({ type: "move", path: id, pageId: id, strokeIds, dx: 62, dy: 5, from: [line.points[0]!] });
			}
			const saved = await v.drain();
			const depth = kind === "move" ? 3 : 2;
			const bytes = v.file();
			for (const stamp of ["first", "again"]) {
				expect(await v.pages.load(id, stamp)).toBe(true);
				expect(v.file()).toBe(bytes);
				expect(current()).toEqual(saved);
			}
			saved.strokes.pop();
			v.supply(saved);
			const after = v.file();
			await v.pages.load(id, "removed");
			const picture = inkToSvg(saved.strokes);
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			expect(h.undo()).toBe(true);
			expect.soft(h.depth()).toEqual([depth - 1, 1]);
			expect.soft(h.text()).toBe(text);
			expect.soft(h.redo()).toBe(true);
			expect.soft(h.depth()).toEqual([depth, 0]);
			expect.soft(h.text()).toBe(text);
			expect.soft(draw).not.toHaveBeenCalled();
			stop();
			expect.soft(v.writes).not.toHaveBeenCalled();
			await v.store.flush();
			expect(v.file()).toBe(after);
			expect(inkToSvg((await v.cold())!.data.strokes)).toBe(picture);
		});
	}

	it("only the last identical movement owns the deletion across two panes", async () => {
		const v = vault();
		await v.open();
		const older = await historyForBlocks();
		const newer = await historyForBlocks();
		const move = (h: typeof older, dx: number) => {
			const strokeIds = ["S"];
			const from = [current().strokes[0]!.points[0]!];
			expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, dx, 0), undefined, 24)).not.toBeNull();
			h.record({ type: "move", path: id, pageId: id, strokeIds, dx, dy: 0, from });
		};
		move(older, 40);
		move(newer, -40);
		newer.type();
		move(newer, 40);
		const page = await v.drain();
		page.strokes = [];
		v.supply(page);
		await v.pages.load(id, "deletion");
		const exact = v.file();
		const draw = vi.fn();
		const stop = drawBlockChanges(id, draw);
		v.writes.mockClear();
		expect(older.undo()).toBe(true);
		expect(older.depth()).toEqual([0, 1]);
		expect(newer.undo()).toBe(true);
		expect.soft(newer.depth()).toEqual([2, 1]);
		expect.soft(newer.text()).toBe("note word");
		expect.soft(newer.redo()).toBe(true);
		expect.soft(newer.depth()).toEqual([3, 0]);
		expect.soft(newer.text()).toBe("note word");
		expect(draw).not.toHaveBeenCalled();
		stop();
		expect(v.writes).not.toHaveBeenCalled();
		expect(v.file()).toBe(exact);
		expect(names((await v.cold())!.data)).toEqual([]);
	});

	it("a different movement array cannot claim the same line first", async () => {
		const v = vault();
		await v.open();
		const strokeIds = ["S"];
		const op: InkOp = { type: "move", path: id, pageId: id, strokeIds, dx: 40, dy: 0, from: [current().strokes[0]!.points[0]!] };
		expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 40, 0), undefined, 24)).not.toBeNull();
		const page = await v.drain();
		page.strokes = [];
		v.supply(page);
		await v.pages.load(id, "gone");
		expect.soft(applyBlockInkOp(invertInkOp({ ...op, strokeIds: ["S"] }))).toBe(true);
		expect.soft(applyBlockInkOp(invertInkOp(op))).toBe(true);
		expect.soft(applyBlockInkOp(op)).toBe(true);
		expect(v.pending()).toBeNull();
	});
});

it("a new store cannot spend a deletion proved in the old one", async () => {
	const v = vault();
	await v.open();
	const line = local();
	changeBlockStrokes(id, (list) => [...list, line], undefined, 24);
	const undo = invertInkOp({ type: "add", path: id, pageId: id, strokes: [line] });
	await v.drain();
	v.supply(revision(0));
	await v.pages.load(id, "gone");
	expect(applyBlockInkOp(undo)).toBe(true);
	const next = vault();
	await next.open();
	expect(applyBlockInkOp(undo)).toBe(true);
	expect(next.pending()).toBeNull();
});

it("an edited version with the same name and position cannot stand for the saved one", async () => {
	const v = vault();
	await v.open();
	const line = local();
	changeBlockStrokes(id, (list) => [...list, line], undefined, 24);
	const saved = await v.drain();
	saved.strokes[1]!.color = "#aa3333";
	v.supply(saved);
	await v.pages.load(id, "changed");
	v.supply(revision(0));
	await v.pages.load(id, "removed");
	expect(applyBlockInkOp(invertInkOp({ type: "add", path: id, pageId: id, strokes: [line] }))).toBe(true);
	expect(v.pending()).toBeNull();
});

describe("A replacement is not the missing line", () => {
	for (const kind of ["line", "move"]) {
		it("an old " + kind + " step leaves a different stroke with the same name untouched", async () => {
			const { inkToSvg } = await import("../ink/SvgExport");
			const v = vault();
			await v.open();
			const line = local();
			changeBlockStrokes(id, (list) => [...list, line], undefined, 24);
			let op: InkOp = { type: "add", path: id, pageId: id, strokes: [line] };
			if (kind === "move") {
				const strokeIds = ["L"];
				expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 40, 0), undefined, 24)).not.toBeNull();
				op = { type: "move", path: id, pageId: id, strokeIds, dx: 40, dy: 0, from: [line.points[0]!] };
			}
			const saved = await v.drain();
			v.supply(revision(0));
			await v.pages.load(id, "gone");
			const replacement = revision(0);
			replacement.strokes.push(stroke("L", kind === "line" ? 50 : 90, "#bb2255"));
			v.supply(replacement);
			await v.pages.load(id, "different");
			const bytes = v.file();
			const svg = inkToSvg(current().strokes);
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			const undo = invertInkOp(op);
			expect.soft(applyBlockInkOp(undo)).toBe(true);
			expect.soft(draw).not.toHaveBeenCalled();
			stop();
			expect.soft(v.writes).not.toHaveBeenCalled();
			await v.store.flush();
			expect.soft(v.file()).toBe(bytes);
			expect.soft(inkToSvg((await v.cold())!.data.strokes)).toBe(svg);
			v.supply(saved);
			await v.pages.load(id, "original");
			expect(applyBlockInkOp(undo)).toBe(true);
			const result = await v.drain();
			expect(names(result)).toEqual(kind === "move" ? ["S", "L"] : ["S"]);
			if (kind === "move") expect(result.strokes[1]!.points[0]!.x).toBe(50);
		});
	}
});

describe("Redo after another device removes a line that was moved back", () => {
	for (const original of [false, true]) {
		it(original ? "the original line can still move forward" : "a replacement keeps its own move and its own Undo", async () => {
			const { inkToSvg } = await import("../ink/SvgExport");
			const v = vault();
			await v.open();
			const h = await historyForBlocks();
			const move = (dx: number) => {
				const strokeIds = ["S"];
				const from = [current().strokes[0]!.points[0]!];
				expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, dx, 0), undefined, 24)).not.toBeNull();
				h.record({ type: "move", path: id, pageId: id, strokeIds, dx, dy: 0, from });
			};
			h.type();
			move(40);
			expect((await v.drain()).strokes[0]!.points[0]!.x).toBe(140);
			h.type();
			expect(h.undo()).toBe(true);
			expect(h.text()).toBe("note word");
			expect(h.undo()).toBe(true);
			const back = await v.drain();
			expect(back.strokes[0]!.points[0]!.x).toBe(100);
			expect(h.depth()).toEqual([1, 2]);
			const gone = revision(1);
			gone.strokes = [];
			v.supply(gone);
			expect(await v.pages.load(id, "gone")).toBe(true);
			expect(names(current())).toEqual([]);
			const target = original ? back : revision(2);
			expect(target.strokes[0]!.points).toEqual(back.strokes[0]!.points);
			v.supply(target);
			expect(await v.pages.load(id, "returned")).toBe(true);
			const bytes = v.file();
			const before = (await v.cold())!.data;
			const svg = inkToSvg(before.strokes);
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			expect(h.redo()).toBe(true);
			expect.soft(h.depth()).toEqual([2, 1]);
			expect.soft(h.text()).toBe("note word");
			stop();
			if (original) {
				expect(draw).toHaveBeenCalledOnce();
				const moved = await v.drain();
				expect(moved.strokes[0]!.points[0]!.x).toBe(140);
				expect(moved.strokes[0]!.color).toBe("#1100dd");
				expect(inkToSvg((await v.cold())!.data.strokes)).toBe(inkToSvg(moved.strokes));
				return;
			}
			expect.soft(draw).not.toHaveBeenCalled();
			expect.soft(v.writes).not.toHaveBeenCalled();
			expect.soft(v.pending()).toBeNull();
			await v.store.flush();
			expect.soft(v.file()).toBe(bytes);
			expect.soft(current()).toEqual(before);
			expect.soft(inkToSvg((await v.cold())!.data.strokes)).toBe(svg);
			expect(h.redo()).toBe(true);
			expect(h.text()).toBe("note word word");
			expect(h.depth()).toEqual([3, 0]);
			move(40);
			expect.soft((await v.drain()).strokes[0]!.points[0]!.x).toBe(140);
			expect(h.undo()).toBe(true);
			expect(h.depth()).toEqual([3, 1]);
			expect(h.text()).toBe("note word word");
			const restored = await v.drain();
			expect(restored.strokes).toEqual(before.strokes);
			expect(inkToSvg((await v.cold())!.data.strokes)).toBe(svg);
		});
	}
});

describe("Only the current file can settle ink for a closed reader", () => {
	async function waiting() {
		const v = vault();
		await v.open(revision(1));
		const older = await v.hold("F1", revision(1));
		expect(put()).not.toBeNull();
		expect(v.pending()).toBeNull();
		const page = revision(1);
		page.strokes.push(stroke("G", 260, "#119944"));
		const entered = gate(), release = gate();
		v.supply(page);
		const stamp = contentStamp(v.file());
		const pane = { destroyed: false };
		v.loads.mockImplementationOnce(async (key) => {
			const result = await v.actual(key);
			entered.release();
			await release.promise;
			return result;
		});
		const done = v.pages.load(id, stamp, pane);
		await Promise.race([entered.promise, done.then(() => { throw Error("Missing newer reader"); })]);
		const close = async () => {
			pane.destroyed = true;
			release.release();
			expect(await done).toBe(false);
			expect(v.pages.peek(id, stamp)).toBeUndefined();
		};
		return { v, older, close, page };
	}

	for (const first of ["F1", "F2"]) {
		it("keeps the waiting line and the new ink when the first reply is " + first, async () => {
			const { inkToSvg } = await import("../ink/SvgExport");
			const { v, older, close, page } = await waiting();
			if (first === "F1") await older();
			else await close();
			expect(v.writes).not.toHaveBeenCalled();
			if (first === "F1") await close();
			else await older();
			expect(v.pages.held(id)?.stamp).toBe("start");
			expect(v.loads).toHaveBeenCalledTimes(3);
			expect(v.writes).toHaveBeenCalledTimes(1);
			const saved = await v.drain();
			const expected = encoded({ ...page, strokes: [...page.strokes, local()] });
			expect.soft(saved.strokes).toEqual(expected.strokes);
			expect.soft(saved.unknownByObject).toEqual(expected.unknownByObject);
			expect.soft(saved.unknownTop).toEqual(expected.unknownTop);
			expect.soft(saved.blockBox).toEqual({ width: 800, height: 120 });
			expect.soft(inkToSvg((await v.cold())!.data.strokes)).toBe(inkToSvg(expected.strokes));
			expect([...v.adapter.files.keys()]).toEqual([path]);
		});
	}

	for (const early of [true, false]) {
		it("a third revision wins when the pane closes " + (early ? "first" : "last"), async () => {
			const { v, older, close } = await waiting();
			if (early) await close();
			v.supply(revision(5));
			expect(await v.pages.load(id, "F3")).toBe(true);
			if (!early) await close();
			expect(v.writes).not.toHaveBeenCalled();
			expect(await older()).toBe(false);
			expect(v.pages.held(id)?.stamp).toBe("F3");
			expect(v.writes).toHaveBeenCalledTimes(1);
			expect(names(await v.drain())).toEqual(["S", "T", "last", "L"]);
			expect([...v.adapter.files.keys()]).toEqual([path]);
		});
	}

	it("rechecks the closed reply when another disk reader found a later version", async () => {
		const { v, older, close } = await waiting();
		await close();
		v.supply(revision(5));
		const incoming = v.file();
		expect(names((await v.actual(id))!)).toEqual(["S", "T", "last"]);
		await older();
		expect.soft(v.writes).not.toHaveBeenCalled();
		expect.soft(v.pending()).toBeNull();
		expect(v.file()).toBe(incoming);
		expect(v.pages.held(id)?.stamp).toBe("start");
		expect(await v.pages.load(id, "F3")).toBe(true);
		expect(names(await v.drain())).toEqual(["S", "T", "last", "L"]);
	});

	it("a closed reader cannot decide a deletion while a stroke waits", async () => {
		const v = vault();
		await v.open();
		const gone = revision(1);
		gone.strokes = [];
		v.supply(gone);
		const entered = gate(), release = gate();
		const pane = { destroyed: false };
		v.loads.mockImplementationOnce(async (key) => {
			const result = await v.actual(key);
			entered.release();
			await release.promise;
			return result;
		});
		const done = v.pages.load(id, "deleted", pane);
		await entered.promise;
		put();
		const file = v.file();
		pane.destroyed = true;
		release.release();
		expect(await done).toBe(false);
		expect.soft(v.writes).not.toHaveBeenCalled();
		expect.soft(v.pending()).toBeNull();
		expect(names(current())).toEqual(["S", "L"]);
		expect(v.file()).toBe(file);
		expect(await v.pages.load(id, "active")).toBe(true);
		expect(names(await v.drain())).toEqual(["L"]);
	});

	it("the closed reply cannot release a later refusal", async () => {
		const { v, older, close } = await waiting();
		v.adapter.externalWrite(path, "{");
		await v.pages.load(id, "damaged");
		await close();
		await older();
		expect(v.writes).not.toHaveBeenCalled();
		expect(v.pending()).toBeNull();
		expect(v.file()).toBe("{");
		v.supply(revision(5));
		expect(await v.pages.load(id, "repaired")).toBe(true);
		expect(names(await v.drain())).toEqual(["S", "T", "last", "L"]);
	});
});

it("an earlier colour conflict cannot hide new ink from the last closed reader", async () => {
	const v = vault();
	await v.open();
	const releaseFirst = await v.hold("first", revision(1));
	expect(changeBlockStrokes(id, (list) => blockMoveInto(list, ["S"], 40, 0), undefined, 24)).not.toBeNull();
	v.supply(revision(2));
	expect(await v.pages.load(id, "colour")).toBe(true);
	expect(v.pending()).toBeNull();
	const page = revision(3);
	v.supply(page);
	const exact = v.file();
	const pane = { destroyed: false };
	const entered = gate(), release = gate();
	v.loads.mockImplementationOnce(async (key) => {
		const result = await v.actual(key);
		entered.release();
		await release.promise;
		return result;
	});
	const later = v.pages.load(id, "more", pane);
	await entered.promise;
	pane.destroyed = true;
	release.release();
	expect(await later).toBe(false);
	expect(v.pending()).toBeNull();
	expect(await releaseFirst()).toBe(false);
	expect(v.pages.peek(id, "more")).toBeUndefined();
	expect(v.writes).toHaveBeenCalledTimes(1);
	const saved = await v.drain();
	expect.soft(names(saved)).toEqual(["S", "T"]);
	expect(saved.strokes[0]!.points[0]!.x).toBe(140);
	expect(saved.strokes[0]!.color).toBe("#1100dd");
	expect([...v.adapter.files.values()]).toContain(exact);
});

describe("One keypress consumes only the confirmed peer deletion", () => {
	for (const prior of ["word", "stroke", "stroke and word"]) {
		const both = prior === "stroke and word";
		for (const order of both ? ["together", "successive"] : ["settled", "pending", "addition first"]) {
			it(prior + " before B with " + order + " peer changes", async () => {
				const v = vault(), h = await historyForBlocks();
				const initial = revision(0);
				if (both) initial.strokes = [];
				await v.open(initial);
				const add = (s: InkStroke) => {
					expect(changeBlockStrokes(id, (list) => [...list, s], undefined, 24)).not.toBeNull();
					h.record({ type: "add", path: id, pageId: id, strokes: [s] });
				};
				if (prior !== "word") add(stroke("A", 50, "#222222"));
				if (prior !== "stroke") h.type();
				add(stroke("B", 210, "#223355"));
				const saved = await v.drain();
				const depth = both ? 3 : 2;
				const text = h.text();
				const without = (page: PageData, name: string) => ({ ...page, strokes: page.strokes.filter((s) => s.id !== name) });
				const extra = { ...saved, strokes: [...saved.strokes, stroke("C", 320, "#228855")] };
				const first = both ? (order === "together" ? saved : without(saved, "A")) :
					(order === "addition first" ? extra : without(saved, "B"));
				const target = without(both ? without(saved, "A") : extra, "B");
				v.supply(first);
				expect(await v.pages.load(id, "first")).toBe(true);
				expect(current()).toEqual(encoded(first));
				const release = await v.hold("second", target);
				if (order !== "pending") expect(await release()).toBe(true);
				const bytes = v.file();
				const before = current();
				expect(h.depth()).toEqual([depth, 0]);
				v.writes.mockClear();
				expect(h.undo()).toBe(true);
				expect.soft(h.depth()).toEqual([depth - 1, 1]);
				expect.soft(h.text()).toBe(text);
				expect.soft(current()).toBe(before);
				if (order === "pending") expect(await release()).toBe(true);
				await v.store.flush();
				expect.soft(v.file()).toBe(bytes);
				expect.soft(current()).toEqual(encoded(target));
				expect(h.redo()).toBe(true);
				expect.soft(h.depth()).toEqual([depth, 0]);
				expect.soft(h.text()).toBe(text);
				expect.soft(v.writes).not.toHaveBeenCalled();
				await v.store.flush();
				expect.soft(v.file()).toBe(bytes);
				expect.soft((await v.cold())!.data).toEqual(encoded(target));
				expect(v.pending()).toBeNull();
			});
		}
	}

	for (const field of ["point", "unknown field"]) {
		it("an independent addition cannot certify another line with a changed " + field, async () => {
			const v = vault();
			await v.open();
			const line = local();
			if (field === "point") line.points[0]!.x += 0.001;
			expect(changeBlockStrokes(id, (list) => [...list, line], undefined, 24)).not.toBeNull();
			const peer = await v.drain();
			if (field === "unknown field") peer.unknownByObject.L = { nib: "changed" };
			peer.strokes.push(stroke("C", 320, "#228855"));
			v.supply(peer);
			expect(await v.pages.load(id, "extra")).toBe(true);
			v.supply({ ...peer, strokes: peer.strokes.filter((s) => s.id !== "L") });
			expect(await v.pages.load(id, "removed")).toBe(true);
			expect(applyBlockInkOp(invertInkOp({ type: "add", path: id, pageId: id, strokes: [line] }))).toBe(true);
			expect(v.pending()).toBeNull();
		});
	}
});

describe("One Undo stays on the line another device retired before the keypress", () => {
	for (const earlier of ["stroke", "word"]) {
		for (const operation of ["addition", "move"]) {
			for (const arrived of ["replacement", "unrelated line", "original"]) {
				it(earlier + " before the " + operation + " followed by the " + arrived, async () => {
					const { inkToSvg } = await import("../ink/SvgExport");
					const v = vault();
					const initial = revision(0);
					const line = stroke("B", 210, "#223355");
					if (operation === "move") initial.strokes.push(line);
					await v.open(initial);
					const h = await historyForBlocks();
					const add = (s: InkStroke) => {
						expect(changeBlockStrokes(id, (list) => [...list, s], undefined, 24)).not.toBeNull();
						h.record({ type: "add", path: id, pageId: id, strokes: [s] });
					};
					const move = () => {
						const strokeIds = ["B"];
						const from = [current().strokes.find((s) => s.id === "B")!.points[0]!];
						expect(changeBlockStrokes(id, (list) => blockMoveInto(list, strokeIds, 40, 0), undefined, 24)).not.toBeNull();
						h.record({ type: "move", path: id, pageId: id, strokeIds, dx: 40, dy: 0, from });
					};
					if (earlier === "stroke") add(stroke("A", 50, "#222222"));
					else h.type();
					if (operation === "move") move();
					else add(line);
					const saved = await v.drain();
					const text = h.text();
					expect(h.depth()).toEqual([2, 0]);
					const gone = { ...saved, strokes: saved.strokes.filter((s) => s.id !== "B") };
					v.supply(gone);
					expect(await v.pages.load(id, "gone")).toBe(true);
					expect(names(current())).toEqual(names(gone));
					const next = encoded(saved);
					if (arrived === "replacement") next.strokes.find((s) => s.id === "B")!.color = "#bb3355";
					if (arrived === "unrelated line") next.strokes = [...gone.strokes, stroke("C", 320, "#228855")];
					v.supply(next);
					expect(await v.pages.load(id, "incoming")).toBe(true);
					const bytes = v.file();
					const before = (await v.cold())!.data;
					const svg = inkToSvg(before.strokes);
					expect(current()).toEqual(before);
					const draw = vi.fn();
					const stop = drawBlockChanges(id, draw);
					v.writes.mockClear();
					expect(h.undo()).toBe(true);
					expect.soft(h.depth()).toEqual([1, 1]);
					expect.soft(h.text()).toBe(text);
					if (arrived === "original") {
						stop();
						expect(draw).toHaveBeenCalledOnce();
						const result = await v.drain();
						if (operation === "addition") expect(result.strokes).toEqual(gone.strokes);
						else expect(result.strokes.find((s) => s.id === "B")!.points).toEqual(encoded(initial).strokes[1]!.points);
						expect(h.redo()).toBe(true);
						expect((await v.drain()).strokes).toEqual(before.strokes);
						expect(inkToSvg((await v.cold())!.data.strokes)).toBe(svg);
						expect(h.depth()).toEqual([2, 0]);
						return;
					}
					const unchanged = async () => {
						expect.soft(draw).not.toHaveBeenCalled();
						expect.soft(v.writes).not.toHaveBeenCalled();
						expect.soft(v.pending()).toBeNull();
						await v.store.flush();
						expect.soft(v.file()).toBe(bytes);
						expect.soft(current()).toEqual(before);
						const cold = (await v.cold())!.data;
						expect.soft(cold).toEqual(before);
						expect.soft(inkToSvg(cold.strokes)).toBe(svg);
						expect.soft(h.text()).toBe(text);
					};
					await unchanged();
					expect(h.depth()).toEqual([1, 1]);
					expect(h.redo()).toBe(true);
					expect(h.depth()).toEqual([2, 0]);
					await unchanged();
					expect(h.undo()).toBe(true);
					expect(h.depth()).toEqual([1, 1]);
					await unchanged();
					stop();
					expect(h.undo()).toBe(true);
					expect(h.depth()).toEqual([0, 2]);
					if (earlier === "stroke") expect(names(await v.drain())).not.toContain("A");
					else expect(h.text()).toBe("note");
					expect(h.redo()).toBe(true);
					const prior = earlier === "stroke" ? await v.drain() : before;
					expect(prior.strokes).toHaveLength(before.strokes.length);
					expect(prior.strokes).toEqual(expect.arrayContaining(before.strokes));
					expect(h.redo()).toBe(true);
					expect(h.text()).toBe(text);
					expect(h.depth()).toEqual([2, 0]);
					expect(v.pending()).toBeNull();
					expect(encoded(current()).strokes).toEqual(prior.strokes);
					if (arrived === "replacement") {
						move();
						await v.drain();
						expect(h.undo()).toBe(true);
						expect(h.depth()).toEqual([2, 1]);
						expect((await v.drain()).strokes).toEqual(prior.strokes);
						expect(inkToSvg((await v.cold())!.data.strokes)).toBe(inkToSvg(prior.strokes));
					}
				});
			}
		}
	}
});

describe("A saved line stays with its Undo across size taps and overlapping reads", () => {
	async function saved(earlier: "A" | "word", tap: boolean, x = 210, line = stroke("B", x, "#223355")) {
		const v = vault();
		const h = await historyForBlocks();
		const initial = revision(0);
		if (!tap) {
			initial.strokes = [];
			initial.unknownByObject = {};
		}
		await v.open(initial);
		const add = (s: InkStroke) => {
			expect(changeBlockStrokes(id, (list) => [...list, s], undefined, 24)).not.toBeNull();
			const op: InkOp = { type: "add", path: id, pageId: id, strokes: [s] };
			h.record(op);
			return op;
		};
		if (earlier === "word") h.type();
		else add(stroke("A", 50, "#222222"));
		const addition = add(line);
		const page = await v.drain();
		expect(h.depth()).toEqual([2, 0]);
		return { v, h, page, add, addition };
	}

	type Saved = Awaited<ReturnType<typeof saved>>;

	async function tapWhileLoading({ v, page }: Saved, late: boolean, change?: string) {
		const incoming = encoded(page);
		incoming.strokes.push(stroke("C", 320, "#228855"));
		if (change === "order") incoming.strokes.reverse();
		if (change === "fields") incoming.unknownByObject.B = { nib: "new" };
		const stamp = contentStamp(serializePage(incoming));
		const finish = await v.hold(stamp, incoming);
		expect(v.store.lastDiskRead.get(id)?.stamp).toBe(stamp);
		if (!late) expect(await finish()).toBe(true);
		expect(setBlockLock(id, "toggle", undefined, 24, 800)).toBe(true);
		if (late) expect(await finish()).toBe(true);
		const result = await v.drain();
		expect(result.blockBox?.locked).toBe(true);
		expect(result.strokes).toEqual(encoded(incoming).strokes);
		return result;
	}

	async function firstRead({ v }: Saved) {
		const entered = gate(), resume = gate();
		const stamp = contentStamp(v.file());
		const carrier = v.store.recoverFlushCarrier.bind(v.store);
		vi.spyOn(v.store, "recoverFlushCarrier").mockImplementationOnce(async (...args) => {
			const result = await carrier(...args);
			entered.release();
			await resume.promise;
			return result;
		});
		expect(v.pages.peek(id, stamp)).toBeUndefined();
		const pending = v.pages.load(id, stamp);
		await Promise.race([entered.promise, pending.then(() => { throw Error("First read missed the file"); })]);
		const first = v.store.lastDiskRead.get(id)!;
		expect(first.stamp).toBe(stamp);
		return async (stale: boolean) => {
			const last = v.store.lastDiskRead.get(id)!;
			if (stale) {
				expect(last.order).toBeGreaterThan(first.order);
				expect(last.stamp).not.toBe(first.stamp);
			}
			resume.release();
			expect(await pending).toBe(!stale);
			expect(v.store.lastDiskRead.get(id)).toBe(last);
			expect(v.pages.held(id)?.stamp).toBe(last.stamp);
		};
	}

	async function install({ v }: Saved, page: PageData, pane?: { destroyed: boolean }) {
		v.supply(page);
		const stamp = contentStamp(v.file());
		expect(v.pages.peek(id, stamp)).toBeUndefined();
		expect(await v.pages.load(id, stamp, pane)).toBe(true);
		expect(v.store.lastDiskRead.get(id)?.stamp).toBe(stamp);
		expect(v.pages.held(id)?.stamp).toBe(stamp);
		expect(current()).toEqual(encoded(page));
	}

	const withoutB = (p: PageData) => ({ ...p, strokes: p.strokes.filter((s) => s.id !== "B") });

	async function checkKeys({ v, h }: Saved, expected: PageData) {
		const { inkToSvg } = await import("../ink/SvgExport");
		const text = h.text(), raw = v.file();
		const before = encoded(expected);
		expect(h.depth()).toEqual([2, 0]);
		expect((await v.cold())!.data).toEqual(before);
		const draw = vi.fn();
		const stop = drawBlockChanges(id, draw);
		v.writes.mockClear();
		const mutations = v.adapter.log.slice();
		try {
			for (const undo of [true, false]) {
				expect(undo ? h.undo() : h.redo()).toBe(true);
				expect(h.depth()).toEqual(undo ? [1, 1] : [2, 0]);
				expect(h.text()).toBe(text);
				expect(current()).toEqual(before);
				expect(v.pending()).toBeNull();
				expect(v.store.hasQueuedWrite(id)).toBe(false);
				await v.store.flush();
				expect(v.file()).toBe(raw);
				const cold = (await v.cold())!.data;
				expect(cold).toEqual(before);
				expect(inkToSvg(cold.strokes)).toBe(inkToSvg(before.strokes));
				expect(v.adapter.log).toEqual(mutations);
				expect(v.writes).not.toHaveBeenCalled();
				expect(draw).not.toHaveBeenCalled();
			}
		} finally { stop(); }
	}

	for (const tap of [true, false]) {
		const action = tap ? "one size tap" : "overlapping file reads";
		for (const earlier of ["A", "word"] as const) {
			for (const replacement of [false, true]) {
				for (const late of [false, true]) {
					const order = late ? "held" : "serial";
					it(action + ", " + earlier + ", " + (replacement ? "replacement" : "absent") + ", " + order, async () => {
						const data = await saved(earlier, tap);
						const page = tap ? await tapWhileLoading(data, late) : data.page;
						const release = tap ? undefined : await firstRead(data);
						if (!late) await release?.(false);
						const gone = withoutB(page);
						await install(data, gone);
						if (late) await release?.(true);
						const next = replacement ? encoded(page) : gone;
						if (replacement) {
							next.strokes.find((s) => s.id === "B")!.color = "#bb3355";
							await install(data, next);
						}
						expect(data.h.text()).toBe(earlier === "word" ? "note word" : "note");
						await checkKeys(data, next);
					});
				}
			}
		}
	}

	for (const change of ["order", "fields", "rounded point"]) {
		it("a size tap cannot grant ownership across changed " + change, async () => {
			const data = await saved("A", true, change === "rounded point" ? 210.004 : 210);
			const page = await tapWhileLoading(data, true, change);
			await install(data, withoutB(page));
			expect(applyBlockInkOp(invertInkOp(data.addition))).toBe(true);
			expect(data.v.pending()).toBeNull();
		});
	}

	for (const change of ["close", "edit", "newer adoption"]) {
		it("overlapping file reads lose the pending comparison on " + change + ", and Undo stops on the missing line", async () => {
			const data = await saved("A", false);
			const { v, h, page, add } = data;
			const release = await firstRead(data);
			const pane = { destroyed: false };
			const gone = withoutB(page);
			await install(data, gone, pane);
			if (change === "close") pane.destroyed = true;
			if (change === "edit") add(stroke("C", 320, "#228855"));
			if (change === "newer adoption") await install(data, { ...gone, unknownTop: { revision: 3 } });
			expect(v.pending()).toBeNull();
			await release(true);
			let withC: PageData | undefined;
			if (change === "edit") {
				withC = await v.drain();
				expect(names(withC)).toEqual(["A", "C"]);
				expect(h.undo()).toBe(true);
				expect(h.depth()).toEqual([2, 1]);
				expect((await v.drain()).strokes).toEqual(gone.strokes);
			}
			const [done, back] = h.depth();
			const shown = current(), raw = v.file();
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			try {
				for (const undo of [true, false]) {
					expect(undo ? h.undo() : h.redo()).toBe(true);
					expect(h.depth()).toEqual(undo ? [done! - 1, back! + 1] : [done, back]);
					expect(h.text()).toBe("note");
					expect(current()).toBe(shown);
					expect(names(current())).toEqual(["A"]);
					expect(v.pending()).toBeNull();
					expect(v.writes).not.toHaveBeenCalled();
					expect(draw).not.toHaveBeenCalled();
					await v.store.flush();
					expect(v.file()).toBe(raw);
				}
			} finally { stop(); }
			if (withC) {
				expect(h.redo()).toBe(true);
				expect(h.depth()).toEqual([3, 0]);
				expect(await v.drain()).toEqual(withC);
			}
			expect((await v.cold())!.data).toEqual(encoded(current()));
		});
	}

	it("a line taken by a read joined with a waiting line keeps its Undo off the other device's later line", async () => {
		const data = await saved("A", false);
		const { v, h, add, page } = data;
		const release = await firstRead(data);
		add(stroke("C", 320, "#228855"));
		v.supply(withoutB(page));
		expect(await v.pages.load(id, contentStamp(v.file()))).toBe(true);
		expect(names(current())).toEqual(["A", "C"]);
		await release(true);
		const joined = await v.drain();
		expect(names(joined)).toEqual(["A", "C"]);
		const next = encoded(joined);
		next.strokes.push({ ...encoded(page).strokes.find((s) => s.id === "B")!, color: "#bb3355" });
		await install(data, next);
		expect(h.undo()).toBe(true);
		expect(h.depth()).toEqual([2, 1]);
		const withoutC = await v.drain();
		expect(names(withoutC)).toEqual(["A", "B"]);
		const raw = v.file();
		for (const undo of [true, false]) {
			expect(undo ? h.undo() : h.redo()).toBe(true);
			expect(h.depth()).toEqual(undo ? [1, 2] : [2, 1]);
			expect(current().strokes).toEqual(withoutC.strokes);
			expect(v.pending()).toBeNull();
			await v.store.flush();
			expect(v.file()).toBe(raw);
		}
		expect((await v.cold())!.data.strokes.find((s) => s.id === "B")?.color).toBe("#bb3355");
	});

	for (const form of ["overlapping", "lone", "replacement"] as const) {
		for (const earlier of ["A", "word"] as const) {
			for (const key of form === "lone" ? ["after"] as const : ["after", "before"] as const) {
				it("a read that finds nothing before the read that takes B, " + form + ", " + earlier + ", Undo " + key + " the first read returns", async () => {
					const data = await saved(earlier, false);
					const { v, h } = data;
					const release = form === "lone" ? undefined : await firstRead(data);
					v.loads.mockResolvedValueOnce(null);
					expect(await v.pages.load(id, "unreadable")).toBe(true);
					expect(v.pages.peek(id, "unreadable")).toBeNull();
					const gone = withoutB(data.page);
					await install(data, gone);
					let next = gone;
					if (form === "replacement") {
						next = encoded(data.page);
						next.strokes.find((s) => s.id === "B")!.color = "#bb3355";
						await install(data, next);
					}
					if (key === "before") {
						const text = h.text(), raw = v.file();
						expect(h.undo()).toBe(true);
						expect(h.depth()).toEqual([1, 1]);
						expect(h.text()).toBe(text);
						expect(current()).toEqual(encoded(next));
						expect(v.pending()).toBeNull();
						await release!(true);
						expect(h.redo()).toBe(true);
						expect(h.depth()).toEqual([2, 0]);
						expect(current()).toEqual(encoded(next));
						expect(v.pending()).toBeNull();
						expect(v.file()).toBe(raw);
					} else await release?.(true);
					expect(h.text()).toBe(earlier === "word" ? "note word" : "note");
					await checkKeys(data, next);
				});
			}
		}
	}

	for (const earlier of ["A", "word"] as const) {
		it("Undo pressed before the first read returns stops on its own step, " + earlier, async () => {
			const data = await saved(earlier, false);
			const { v, h } = data;
			const release = await firstRead(data);
			const gone = withoutB(data.page);
			await install(data, gone);
			const text = h.text(), raw = v.file();
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			try {
				expect(h.undo()).toBe(true);
				expect(h.depth()).toEqual([1, 1]);
				expect(h.text()).toBe(text);
				expect(current()).toEqual(encoded(gone));
				expect(v.pending()).toBeNull();
				expect(v.writes).not.toHaveBeenCalled();
				expect(draw).not.toHaveBeenCalled();
				await release(true);
				expect(h.redo()).toBe(true);
				expect(h.depth()).toEqual([2, 0]);
				expect(h.text()).toBe(text);
				expect(current()).toEqual(encoded(gone));
				expect(v.pending()).toBeNull();
				expect(v.store.hasQueuedWrite(id)).toBe(false);
				expect(v.writes).not.toHaveBeenCalled();
				expect(draw).not.toHaveBeenCalled();
				expect(v.file()).toBe(raw);
			} finally { stop(); }
			await checkKeys(data, gone);
		});
	}

	for (const earlier of ["A", "word"] as const) {
		for (const key of ["after", "before"] as const) {
			it("a replacement that arrives before the first read returns is not the step's line, " + earlier + ", Undo " + key + " it returns", async () => {
				const data = await saved(earlier, false);
				const { v, h } = data;
				const release = await firstRead(data);
				await install(data, withoutB(data.page));
				const next = encoded(data.page);
				next.strokes.find((s) => s.id === "B")!.color = "#bb3355";
				await install(data, next);
				const text = h.text(), raw = v.file();
				if (key === "before") {
					expect(h.undo()).toBe(true);
					expect(h.depth()).toEqual([1, 1]);
					expect(h.text()).toBe(text);
					expect(current()).toEqual(encoded(next));
					expect(v.pending()).toBeNull();
					await release(true);
					expect(h.redo()).toBe(true);
					expect(h.depth()).toEqual([2, 0]);
					expect(current()).toEqual(encoded(next));
					expect(v.pending()).toBeNull();
					expect(v.file()).toBe(raw);
				} else await release(true);
				expect(h.text()).toBe(earlier === "word" ? "note word" : "note");
				await checkKeys(data, next);
			});
		}
	}

	it("a step on a line whose removal is not proved yet is not reported spent", async () => {
		const data = await saved("A", false);
		const { v, addition } = data;
		const release = await firstRead(data);
		const gone = withoutB(data.page);
		await install(data, gone);
		expect(applyBlockInkOp(invertInkOp(addition))).toBe(true);
		expect(current()).toEqual(encoded(gone));
		expect(v.pending()).toBeNull();
		await release(true);
		expect(applyBlockInkOp(addition)).toBe(true);
		expect(current()).toEqual(encoded(gone));
		expect(v.pending()).toBeNull();
		expect((await v.cold())!.data).toEqual(encoded(gone));
	});

	const red = (p: PageData) => {
		const next = encoded(p);
		next.strokes.find((s) => s.id === "B")!.color = "#bb3355";
		return next;
	};

	function penLine(): InkStroke {
		const s = stroke("B", 123.456, "#223355");
		const points = s.points.map((p, i) => ({ ...p, pressure: 0.4980392, t: 16234.56 + i * 8.25 }));
		return { ...s, points, bbox: computeBBox(points, 4.4) };
	}

	async function readBack({ v }: Saved) {
		const raw = v.file(), stamp = contentStamp(raw);
		expect(v.pages.peek(id, stamp)).toBeUndefined();
		expect(await v.pages.load(id, stamp)).toBe(true);
		expect(v.file()).toBe(raw);
		expect(current()).toEqual(parsePage(raw, id).data);
	}

	const lineB = () => current().strokes.find((s) => s.id === "B")!;

	for (const earlier of ["A", "word"] as const) {
		it("a read that finds nothing before an unchanged read leaves the other device's later line, " + earlier, async () => {
			const data = await saved(earlier, false);
			data.v.loads.mockResolvedValueOnce(null);
			expect(await data.v.pages.load(id, "unreadable")).toBe(true);
			expect(data.v.pages.peek(id, "unreadable")).toBeNull();
			await readBack(data);
			await install(data, withoutB(data.page));
			const next = red(data.page);
			await install(data, next);
			expect(data.h.text()).toBe(earlier === "word" ? "note word" : "note");
			await checkKeys(data, next);
		});

		it("a line read back while the next line waits leaves the other device's later line, " + earlier, async () => {
			const data = await saved(earlier, false);
			const { v, h, add } = data;
			const finish = await v.hold(contentStamp(serializePage(data.page)), data.page);
			add(stroke("C", 320, "#228855"));
			expect(await finish()).toBe(true);
			const joined = await v.drain();
			const first = earlier === "A" ? ["A"] : [];
			expect(names(joined)).toEqual([...first, "B", "C"]);
			await install(data, withoutB(joined));
			const next = encoded(withoutB(joined));
			next.strokes.push({ ...encoded(joined).strokes.find((s) => s.id === "B")!, color: "#bb3355" });
			await install(data, next);
			const text = h.text();
			expect(h.undo()).toBe(true);
			expect(h.depth()).toEqual([2, 1]);
			const withoutC = await v.drain();
			expect(names(withoutC)).toEqual([...first, "B"]);
			const raw = v.file();
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			try {
				for (const undo of [true, false]) {
					expect(undo ? h.undo() : h.redo()).toBe(true);
					expect(h.depth()).toEqual(undo ? [1, 2] : [2, 1]);
					expect(h.text()).toBe(text);
					expect(current().strokes).toEqual(withoutC.strokes);
					expect(v.pending()).toBeNull();
					expect(v.writes).not.toHaveBeenCalled();
					expect(draw).not.toHaveBeenCalled();
					await v.store.flush();
					expect(v.file()).toBe(raw);
				}
			} finally { stop(); }
			expect((await v.cold())!.data.strokes.find((s) => s.id === "B")?.color).toBe("#bb3355");
		});

		it("a pen line read back once after its own save leaves the other device's later line, " + earlier, async () => {
			const data = await saved(earlier, false, 210, penLine());
			await readBack(data);
			expect(lineB().points[0]).toMatchObject({ x: 123.46, pressure: 0.498, t: 16235 });
			await install(data, withoutB(data.page));
			const next = red(data.page);
			await install(data, next);
			await checkKeys(data, next);
		});

		it("a line the other device recoloured in place stays through Undo and Redo, " + earlier, async () => {
			const data = await saved(earlier, false);
			const next = red(data.page);
			await install(data, next);
			await checkKeys(data, next);
		});
	}

	it("this device's own pen line read back once is still undone and redone by its own keys", async () => {
		const data = await saved("A", false, 210, penLine());
		const { v, h } = data;
		await readBack(data);
		expect(lineB().points[0]).toMatchObject({ x: 123.46, pressure: 0.498, t: 16235 });
		expect(h.undo()).toBe(true);
		expect(h.depth()).toEqual([1, 1]);
		expect(names(await v.drain())).toEqual(["A"]);
		expect(h.redo()).toBe(true);
		expect(h.depth()).toEqual([2, 0]);
		expect((await v.drain()).strokes).toEqual(data.page.strokes);
	});

	async function lassoMove(dx: number, dy: number): Promise<InkOp> {
		const { BlockLassoContact } = await import("./BlockLassoContact");
		const layout = { rowPx: 24, cap: 1000, reach: 1000, cam: { x: 0, y: 0, zoom: 1 } } as unknown as import("./BlockEmbed").BlockLayout;
		const pen = {
			page: () => current(), fontZoom: () => 1, dpr: () => 1, wet: () => null,
			span: () => ({ cap: 1000, reach: 1000 }), cap: () => 1000,
		} as unknown as import("./BlockHits").BlockPenSurface;
		const wrap = { isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 300, width: 1000, height: 300 }) } as unknown as HTMLElement;
		const hit: import("./BlockHits").BlockHit = { wrap, pageId: id, layout: () => layout, pen };
		const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
		const c = BlockLassoContact.grab(hit, sample(0, 0), { x: 0, y: 0 }, 1, new Set(["B"]), false);
		if (!c) throw new Error("premise: the lasso grabbed B");
		c.move([sample(dx, dy)]);
		const op = c.lift();
		if (!op) throw new Error("premise: the move was saved");
		return op;
	}

	async function pressKey({ v, h }: Saved, undo: boolean, depth: number[], expected: PageData) {
		const { inkToSvg } = await import("../ink/SvgExport");
		const text = h.text();
		const want = encoded(expected).strokes;
		expect(undo ? h.undo() : h.redo()).toBe(true);
		expect(h.depth()).toEqual(depth);
		expect(h.text()).toBe(text);
		const file = await v.drain();
		expect(file.strokes).toEqual(want);
		expect(encoded(current()).strokes).toEqual(want);
		expect(inkToSvg(file.strokes)).toBe(inkToSvg(want));
	}

	for (const earlier of ["A", "word"] as const) {
		it("this device's own pen line, moved, read back and moved back by Undo, is still undone and redone by its own keys, " + earlier, async () => {
			const data = await saved(earlier, false, 210, penLine());
			const { v, h } = data;
			h.record(await lassoMove(7.3378, 0));
			const moved = await v.drain();
			await readBack(data);
			expect(lineB().points[0]!.x).toBe(130.79);
			await pressKey(data, true, [2, 1], data.page);
			await pressKey(data, true, [1, 2], withoutB(data.page));
			expect(names(current())).toEqual(earlier === "A" ? ["A"] : []);
			expect(h.text()).toBe(earlier === "word" ? "note word" : "note");
			await pressKey(data, false, [2, 1], data.page);
			await pressKey(data, false, [3, 0], moved);
		});
	}

	it("two moves of this device's own pen line, each read back, are undone and redone exactly, and so is its draw", async () => {
		const data = await saved("A", false, 210, penLine());
		const { v, h } = data;
		h.record(await lassoMove(7.3378, 0));
		const first = await v.drain();
		await readBack(data);
		h.record(await lassoMove(-4.0713, 5.6291));
		const second = await v.drain();
		await readBack(data);
		await pressKey(data, true, [3, 1], first);
		await pressKey(data, true, [2, 2], data.page);
		await pressKey(data, true, [1, 3], withoutB(data.page));
		expect(names(current())).toEqual(["A"]);
		await pressKey(data, false, [2, 2], data.page);
		await pressKey(data, false, [3, 1], first);
		await pressKey(data, false, [4, 0], second);
	});

	for (const change of ["moved", "replaced"] as const) {
		it("a move's Undo and Redo change nothing after the other device " + change + " the line", async () => {
			const data = await saved("A", false, 210, penLine());
			const { v, h } = data;
			h.record(await lassoMove(7.3378, 0));
			const next = await v.drain();
			const at = next.strokes.findIndex((s) => s.id === "B");
			const b = next.strokes[at]!;
			next.strokes[at] = change === "moved"
				? { ...b, points: b.points.map((p) => ({ ...p, x: p.x + 40, y: p.y + 12 })) }
				: stroke("B", 400, "#bb3355");
			await install(data, next);
			const text = h.text(), raw = v.file(), shown = current();
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			v.writes.mockClear();
			try {
				for (const undo of [true, false]) {
					expect(undo ? h.undo() : h.redo()).toBe(true);
					expect(h.depth()).toEqual(undo ? [2, 1] : [3, 0]);
					expect(h.text()).toBe(text);
					expect(current()).toBe(shown);
					expect(v.pending()).toBeNull();
					expect(v.writes).not.toHaveBeenCalled();
					expect(draw).not.toHaveBeenCalled();
					await v.store.flush();
					expect(v.file()).toBe(raw);
				}
			} finally { stop(); }
			expect((await v.cold())!.data).toEqual(encoded(next));
		});
	}
});

describe("A picture from another device stays when its file arrives after a save was read back", () => {
	async function pictures(v: ReturnType<typeof vault>) {
		const { blockSvgHost, writeBlockPicturesOnSaves } = await import("./BlockSvgWiring");
		const { BlockSvgWriter, blockPictureFrame } = await import("./BlockSvgWriter");
		const { inkToSvgSliced } = await import("../ink/SvgExport");
		const asked = new Map<string, PageData>();
		const host = blockSvgHost(v.plugin as unknown as Parameters<typeof blockSvgHost>[0], asked);
		const writer = new BlockSvgWriter({
			...host, noteForId: (key) => key === note ? "note.md" : null, svgEmbedsOf: () => [picture],
			create: v.adapter.write.bind(v.adapter), modify: v.adapter.write.bind(v.adapter),
		});
		writeBlockPicturesOnSaves(v.store, writer, asked);
		const pictureOf = async (page: PageData, bytes: string) => (await inkToSvgSliced(page.strokes,
			{ pageId: id, stamp: contentStamp(bytes) }, async () => true, 4, undefined, blockPictureFrame(page) ?? undefined))!;
		const settle = async () => {
			for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(500);
			await writer.idle();
		};
		return { writer, pictureOf, settle };
	}

	for (const peer of [false, true]) {
		const title = peer ? "the other device's file and picture both stay, and the new line is kept" : "with no other device, the save's picture replaces the older one";
		it(title, async () => {
			const v = vault();
			await v.open();
			const { writer, pictureOf, settle } = await pictures(v);
			try {
				put();
				await settle();
				const older = v.adapter.files.get(picture)!;
				expect(older).toBe(await pictureOf((await v.cold())!.data, v.file()));
				const incoming = revision(0);
				incoming.strokes.push(stroke("B", 210, "#22aa22"));
				const bytes = serializePage(incoming);
				const theirs = await pictureOf(encoded(incoming), bytes);
				let arrived = false;
				if (peer) {
					const record = v.store.writeSaveRecord.bind(v.store);
					vi.spyOn(v.store, "writeSaveRecord").mockImplementation((key, value) => {
						if (key === id && value === null && !arrived) {
							arrived = true;
							v.adapter.externalWrite(path, bytes);
							v.adapter.externalWrite(picture, theirs);
						}
						record(key, value);
					});
				}
				const outcome = writer.outcomeOf(id);
				expect(changeBlockStrokes(id, (list) => [...list, stroke("C", 320, "#2244cc")], undefined, 24, 1000)).not.toBeNull();
				await settle();
				expect(arrived).toBe(peer);
				expect(v.pending()).toBeNull();
				expect(v.store.hasQueuedWrite(id)).toBe(false);
				expect(writer.isOwed(id)).toBe(false);
				expect([...v.adapter.files.keys()].sort()).toEqual([path, picture].sort());
				if (!peer) {
					expect((await outcome).kind).toBe("written");
					const page = (await v.cold())!.data;
					expect(names(page)).toEqual(["S", "L", "C"]);
					expect(v.adapter.files.get(picture)).toBe(await pictureOf(page, v.file()));
					expect(v.adapter.files.get(picture)).not.toBe(older);
					return;
				}
				expect(v.file()).toBe(bytes);
				expect(v.adapter.files.get(picture)).toBe(theirs);
				expect((await outcome).kind).toBe("skipped");
				expect(names(current())).toEqual(["S", "L", "C"]);
			} finally { writer.dispose(); }
		});
	}
});

describe("The newest file read is the block's page, whichever read was asked for first", () => {
	it("an earlier request that reads the newest file is shown and held, and writes nothing over it", async () => {
		const v = vault();
		await v.open(revision(1));
		const two = revision(2), three = revision(3);
		const asked = contentStamp(v.file());
		const entered = gate(), resume = gate();
		const stat = v.adapter.stat.bind(v.adapter);
		let waited = false;
		vi.spyOn(v.adapter, "stat").mockImplementation(async (at) => {
			if (at === path && !waited) {
				waited = true;
				entered.release();
				await resume.promise;
			}
			return stat(at);
		});
		const first = v.pages.load(id, asked);
		await Promise.race([entered.promise, first.then(() => { throw Error("The first request never reached the file"); })]);
		v.supply(two);
		const second = contentStamp(v.file());
		expect(await v.pages.load(id, second)).toBe(true);
		expect(current()).toEqual(encoded(two));
		expect(v.pages.held(id)?.stamp).toBe(second);
		v.supply(three);
		const bytes = v.file(), newest = contentStamp(bytes);
		const draw = vi.fn();
		const stop = drawBlockChanges(id, draw);
		v.writes.mockClear();
		resume.release();
		await first;
		stop();
		expect(v.store.lastDiskRead.get(id)?.stamp).toBe(newest);
		expect(draw).toHaveBeenCalledOnce();
		expect(current()).toEqual(encoded(three));
		expect(v.pages.held(id)?.stamp).toBe(newest);
		expect(v.pages.held(id)?.page).toBe(current());
		expect(v.pages.peek(id, asked)).toBeUndefined();
		expect(v.writes).not.toHaveBeenCalled();
		expect(v.pending()).toBeNull();
		expect(v.store.hasQueuedWrite(id)).toBe(false);
		await v.store.flush();
		expect(v.file()).toBe(bytes);
		expect([...v.adapter.files.keys()]).toEqual([path]);
		put();
		const saved = await v.drain();
		expect(saved.strokes).toEqual(encoded({ ...three, strokes: [...three.strokes, local()] }).strokes);
		expect([...v.adapter.files.keys()]).toEqual([path]);
	});

	it("a miss asked for before the newest file was read leaves that file writable, and the next line and its Undo act on it", async () => {
		const v = vault();
		const h = await historyForBlocks();
		await v.open(revision(1));
		h.type();
		const asked = contentStamp(v.file());
		const miss = await v.hold("missing", null);
		v.supply(revision(3));
		const newest = contentStamp(v.file());
		expect(await v.pages.load(id, asked), "newer bytes than the block had").toBe(true);
		expect(current()).toEqual(encoded(revision(3)));
		expect(v.pages.held(id)?.stamp).toBe(newest);
		const late = await miss();
		expect(current()).toEqual(encoded(revision(3)));
		const line = local();
		expect(changeBlockStrokes(id, (list) => [...list, line], undefined, 24, 1000)).not.toBeNull();
		h.record({ type: "add", path: id, pageId: id, strokes: [line] });
		expect(names(await v.drain())).toEqual(["S", "T", "L"]);
		expect(late).toBe(false);
		expect(v.pages.peek(id, "missing")).toBeUndefined();
		expect(v.pages.held(id)?.stamp).toBe(newest);
		expect(h.undo()).toBe(true);
		expect(h.depth()).toEqual([1, 1]);
		expect(h.text()).toBe("note word");
		expect(names(await v.drain())).toEqual(["S", "T"]);
		expect(h.redo()).toBe(true);
		expect(names(await v.drain())).toEqual(["S", "T", "L"]);
	});
});

describe("A stroke belongs to readers that were open when it started waiting", () => {
	for (const order of ["before close", "after close", "open reply first", "retired reply first", "unload"]) {
		it("the far edge reaches the remaining pane through its reader for " + order, async () => {
			const { blockLayout } = await import("./BlockEmbed");
			const { inkToSvg } = await import("../ink/SvgExport");
			const v = vault();
			const first = revision(1);
			await v.open(first);
			const pages = new BlockPages(v.host);
			const pane = { destroyed: false };
			expect(await pages.load(id, "first", pane)).toBe(true);
			const next = revision(1);
			next.strokes.push(stroke("G", 1500, "#119944"));
			next.blockBox = { width: 1600, height: 120, madeWidth: 800 };
			v.supply(next);
			const original = v.file();
			const stamp = contentStamp(original);
			const entered = gate(), release = gate();
			v.loads.mockImplementationOnce(async (key) => {
				const page = await v.actual(key);
				entered.release();
				await release.promise;
				return page;
			});
			const done = pages.load(id, stamp, pane);
			await entered.promise;
			const zoom = () => blockLayout(current().blockBox!, 600, 24)!.cam.zoom;
			expect(zoom()).toBe(0.75);
			if (order !== "before close") pane.destroyed = true;
			const waiting = changeBlockStrokes(id, (list) => [...list, local()], undefined, 24, 800)!;
			pane.destroyed = true;
			const live = order.includes("reply") ? await v.hold(stamp, next) : null;
			const draw = vi.fn();
			const stop = drawBlockChanges(id, draw);
			if (order === "open reply first") expect(await live!()).toBe(true);
			expect(v.writes).not.toHaveBeenCalled();
			draw.mockClear();
			release.release();
			expect(await done).toBe(false);
			expect(pages.peek(id, stamp)).toBeUndefined();
			expect(pages.held(id)?.stamp).toBe("first");
			expect(v.loads).toHaveBeenCalledTimes(live ? 4 : 3);
			if (order !== "before close") expect.soft(draw).not.toHaveBeenCalled();
			if (order !== "before close" && order !== "open reply first") {
				expect.soft(zoom()).toBe(0.75);
				expect.soft(current()).toBe(waiting);
				expect.soft(v.writes).not.toHaveBeenCalled();
				expect.soft(v.pending()).toBeNull();
				expect(v.file()).toBe(original);
			}
			stop();
			if (order === "unload") {
				setBlockSaves(null);
				await v.store.flush();
				expect.soft(v.file()).toBe(original);
				const files = [...v.adapter.files];
				const outgoing = files.find(([name]) => name.endsWith("-outgoing.json"))?.[1];
				expect(outgoing).toBeDefined();
				expect(recoverExactPage(parsePage(outgoing!, id).data)).toEqual(JSON.parse(JSON.stringify(waiting)));
				expect(files.find(([name]) => name.endsWith("-incoming.json"))?.[1]).toBe(serializePage(encoded(first)));
				return;
			}
			if (order === "after close") expect(await v.pages.load(id, stamp, { destroyed: false })).toBe(true);
			if (order === "retired reply first") expect(await live!()).toBe(true);
			expect(v.loads).toHaveBeenCalledTimes(order === "before close" ? 3 : 4);
			expect(v.writes).toHaveBeenCalledTimes(1);
			expect(zoom()).toBe(0.375);
			const saved = await v.drain();
			const expected = encoded({ ...next, strokes: [...next.strokes, local()] });
			expect(saved.strokes).toEqual(expected.strokes);
			expect(saved.blockBox).toEqual(next.blockBox);
			expect([...v.adapter.files.keys()]).toEqual([path]);
			expect(inkToSvg((await v.cold())!.data.strokes)).toBe(inkToSvg(expected.strokes));
		});
	}
});
