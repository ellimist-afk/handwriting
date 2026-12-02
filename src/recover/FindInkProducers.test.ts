// Each producer of a moved-aside ink file runs for real, then the read-only find must list what it left.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore, contentStamp } from "../persistence/PageStore";
import { migrateInkFolder } from "../persistence/InkFolder";
import { applyForkDecision, forkHostFor, scanForForks } from "../persistence/ForkResolution";
import { PDF_COORD_SPACE } from "../pdf/PdfInkStore";
import { READ_SCHEMA_VERSION } from "../model/PageData";
import { installFakeWindow } from "../../test/routerHarness";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { ListingAdapter, listed, lookups, pageOf, pageText, paths, pdfBytes, pdfIdOf, requireFind, rowFor, runFind } from "../../test/recover/findHarness";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const CLOCK = 5000;
const PDF_ID = "pdf-0123456789abcdef0123456789abcdef";
const PDF_PATH = "Papers/Report.pdf";

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	undoWindow();
});

function disk(files: Record<string, string> = {}): ListingAdapter {
	const d = new ListingAdapter();
	d.dirs.add(F);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}
const storeOn = (d: ListingAdapter, folder = F) => new PageStore({ vault: { adapter: d } }, folder, () => CLOCK);
async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}
/** The one path on disk that matches; the producer's own precondition. */
function madeBy(d: ListingAdapter, pattern: RegExp, what: string): string {
	const hits = paths(d).filter((p) => pattern.test(p));
	expect(hits, `precondition: ${what} left one file matching ${pattern}; disk: ${paths(d).join(", ")}`).toHaveLength(1);
	return hits[0] ?? "";
}
const idNote = (id: string): string => `---\nhandwriting-page-id: ${id}\n---\nThe page\n`;
/** One app session over `d`, every note in `texts` indexed: the road a closed note's id change takes. */
function identityRoad(d: ListingAdapter, texts: Map<string, string>): { plugin: HandwritingPlugin; store: PageStore } {
	const tfile = (path: string): TFile => Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) });
	const files = new Map([...texts.keys()].map((p) => [p, tfile(p)]));
	const store = storeOn(d);
	const read = async (f: { path: string }): Promise<string> => texts.get(f.path) ?? "";
	const cache = (p: string) => {
		const id = /^handwriting-page-id: (\S+)$/m.exec(texts.get(p) ?? "")?.[1];
		return id === undefined ? null : { frontmatter: { "handwriting-page-id": id }, sections: [{ type: "yaml" }, { type: "paragraph" }] };
	};
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<TFile>(),
		pendingRecycle: new Map(),
		settings: { pageOwners: {}, cameras: {} },
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => undefined,
		persistOwners: () => {},
		store,
		app: {
			vault: {
				adapter: d,
				getFileByPath: (p: string) => files.get(p) ?? null,
				getAbstractFileByPath: (p: string) => files.get(p) ?? null,
				getMarkdownFiles: () => [...files.values()],
				getFiles: () => [...files.values()],
				read,
				cachedRead: read,
				process: async (f: { path: string }, fn: (data: string) => string) => {
					const after = fn(texts.get(f.path) ?? "");
					texts.set(f.path, after);
					return after;
				},
			},
			metadataCache: { getCache: cache, getFileCache: (f: { path: string }) => cache(f.path) },
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	plugin.buildPageIdIndex();
	return { plugin, store };
}
const pdfPage = (id: string, names: string[], claims: string[]) => pageText(id, names, { surface: "pdf", coordSpace: PDF_COORD_SPACE, pdfPaths: claims });

describe("the find lists what each producer moved aside", () => {
	it("a deleted note's page, its wait over, in the trash", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["a", "b", "c"]) });
		const store = storeOn(d);
		await store.load("X");
		await store.remove("X");
		const made = madeBy(d, /^\.handwriting\/trash\/X-5000\.json$/, "the note's removal");
		const row = rowFor(await runFind(d, FOLDERS, lookups()), made);
		expect(row).toMatchObject({ where: "trash", kind: "trash", pageId: "X", pdf: false, notes: [], strokes: 3, date: CLOCK, readable: true, canPutBack: true });
	});

	const tagged: [string, RegExp, string, (d: ListingAdapter) => Promise<void>][] = [
		["Delete all ink's copy", /^\.handwriting\/trash\/X-5000-wipe\.json$/, "trash-wipe", async (d) => {
			const store = storeOn(d);
			await store.load("X");
			await store.preserve("X");
		}],
		["a save left half-done when the note went", /^\.handwriting\/trash\/X-5000-tmp\.json$/, "trash-tmp", async (d) => {
			d.externalWrite(`${F}/X.json.tmp`, pageText("X", ["a", "b", "stranded"]));
			await storeOn(d).remove("X");
		}],
		["another device's revision a queued save never saw", /^\.handwriting\/trash\/X-5000(-\d+)?-external\.json$/, "trash-external", async (d) => {
			const store = storeOn(d);
			await store.load("X");
			d.failWriteTimes = 1;
			await store.saveNow("X", pageOf("X", ["a", "b", "mine"]));
			expect(store.hasQueuedWrite("X"), "precondition: this device's save is queued").toBe(true);
			d.externalWrite(`${F}/X.json`, pageText("X", ["a", "b", "other-device"]));
			await store.remove("X");
		}],
		["a carrier that lacks a stroke of the page", /^\.handwriting\/trash\/X-5000(-\d+)?-flush\.json$/, "trash-flush", async (d) => {
			d.externalWrite(`${F}/X.json.flush`, `{"flushBase":null,"page":${pageText("X", ["flushed"])}}`);
			await storeOn(d).remove("X");
		}],
		["a newer drawing queued behind a failing save", /^\.handwriting\/trash\/X-5000(-\d+)?-superseded\.json$/, "trash-superseded", async (d) => {
			const store = storeOn(d);
			store.schedule("X", pageOf("X", ["older"]));
			await settle();
			let release: () => void = () => {};
			d.writeGate = new Promise<void>((r) => (release = r));
			store.schedule("X", pageOf("X", ["newer"]));
			await vi.advanceTimersByTimeAsync(800);
			store.schedule("X", pageOf("X", ["newest"]));
			d.failWriteTimes = 1;
			const removal = store.remove("X");
			d.writeGate = null;
			release();
			await removal;
			await settle();
		}],
	];
	it.each(tagged)("a tagged trash copy: %s", async (_name, pattern, kind, produce) => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["a", "b"]) });
		await produce(d);
		const made = madeBy(d, pattern, kind);
		const row = rowFor(await runFind(d, FOLDERS, lookups()), made);
		expect(row).toMatchObject({ where: "trash", kind, pageId: "X", canPutBack: true });
	});

	it("a deleted PDF's ink in the trash, with the path it claimed", async () => {
		const d = disk({ [`${F}/${PDF_ID}.json`]: pdfPage(PDF_ID, ["a", "b"], [PDF_PATH]) });
		const store = storeOn(d);
		await store.load(PDF_ID);
		await store.remove(PDF_ID);
		const made = madeBy(d, new RegExp(`^\\.handwriting/trash/${PDF_ID}-5000\\.json$`), "the PDF ink's removal");
		const row = rowFor(await runFind(d, FOLDERS, lookups()), made);
		expect(row).toMatchObject({ where: "trash", kind: "trash", pageId: PDF_ID, pdf: true, pdfPaths: [PDF_PATH], notes: [], strokes: 2 });
	});

	it("the save guard's copy, under the note that carries the id; the live page is not a row", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["theirs"]) });
		const store = storeOn(d);
		store.schedule("X", pageOf("X", ["mine"]));
		await settle();
		const made = madeBy(d, /^\.handwriting\/X\.conflict-\d+(-\d+)?\.json$/, "the save guard");
		const result = await runFind(d, FOLDERS, lookups({ X: ["Notes/A.md"] }));
		expect(rowFor(result, made)).toMatchObject({ where: "kept", kind: "conflict", pageId: "X", notes: ["Notes/A.md"] });
		expect(result.rows.filter((r) => r.path === `${F}/X.json`), "the note's live page is on its page").toEqual([]);
	});

	it("an id move onto an id with ink: the copy is listed under the note that carries the id inside", async () => {
		const d = disk({ [`${F}/old-id.json`]: pageText("old-id", ["mine"]), [`${F}/new-id.json`]: pageText("new-id", ["theirs"]) });
		d.refuseRenameOntoFile = true;
		const kept = await storeOn(d).keepAsideUnder("old-id", "new-id");
		expect(kept.kind, "precondition: the old file was moved aside").toBe("moved");
		const made = madeBy(d, /^\.handwriting\/new-id\.conflict-\d+(-\d+)?\.json$/, "the id move");
		expect(d.files.get(made), "precondition: the old id is inside").toContain('"pageId":"old-id"');
		const row = rowFor(await runFind(d, FOLDERS, lookups({ "old-id": ["Q.md"], "new-id": ["P.md"] })), made);
		expect(row).toMatchObject({ where: "kept", kind: "conflict", pageId: "old-id", notes: ["Q.md"] });
	});

	it("a folder move's collision copy", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["moved"]), "handwriting/X.json": pageText("X", ["already-there"]) });
		d.dirs.add("handwriting");
		await migrateInkFolder(d, F, "handwriting", { preserveCollisions: true });
		const made = madeBy(d, /^handwriting\/X\.conflict-migration-\d+(-\d+)?\.json$/, "the folder move");
		const row = rowFor(await runFind(d, FOLDERS, lookups({ X: ["A.md"] })), made);
		expect(row).toMatchObject({ where: "kept", kind: "migration", pageId: "X", notes: ["A.md"] });
	});

	it("a cut-off save's carrier the load could not use", async () => {
		const future = { ...(JSON.parse(pageText("X", ["a0", "a1"])) as Record<string, unknown>), schemaVersion: READ_SCHEMA_VERSION + 1 };
		const d = disk({ [`${F}/X.json`]: JSON.stringify(future) });
		d.externalWrite(`${F}/X.json.flush`, `{"flushBase":${JSON.stringify(contentStamp(pageText("X", ["a0"])))},"page":${pageText("X", ["a0", "a1", "b1"])}}`);
		await storeOn(d).load("X");
		const made = madeBy(d, /^\.handwriting\/X\.flush-conflict-\d+(-\d+)?\.json$/, "the load's carrier check");
		const row = rowFor(await runFind(d, FOLDERS, lookups({ X: ["A.md"] })), made);
		expect(row).toMatchObject({ where: "kept", kind: "flush-conflict", pageId: "X" });
	});

	it("an adoption pair, both legs", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["a"], { surface: "inline" }) });
		const prep = await storeOn(d).prepareExternalAdoption("X", pageOf("X", ["a", "b"], { surface: "inline" }));
		expect(prep.kind, "precondition: the pair was written").toBe("prepared");
		const legs = paths(d).filter((p) => /^\.handwriting\/X\.conflict-external-[0-9a-f]{16}-(outgoing|incoming)\.json$/.test(p));
		expect(legs, "precondition: two legs").toHaveLength(2);
		const result = await runFind(d, FOLDERS, lookups({ X: ["A.md"] }));
		for (const leg of legs) expect(rowFor(result, leg)).toMatchObject({ where: "kept", kind: "adoption", pageId: "X" });
	});

	it("a fork the user decided: listed as decided", async () => {
		const d = disk({ [`${F}/X.json`]: pageText("X", ["live"]) });
		d.externalWrite(`${F}/X.conflict-1700.json`, pageText("X", ["live", "copy"]));
		const store = storeOn(d);
		const host = forkHostFor({ adapter: d, store });
		const [rec] = await scanForForks(host, F);
		expect(rec, "precondition: the fork window lists the copy").toBeTruthy();
		if (!rec) return;
		await applyForkDecision(host, rec, "keep-mine");
		const made = madeBy(d, /^\.handwriting\/X\.conflict-resolved-1700\.json$/, "the decision");
		const row = rowFor(await runFind(d, FOLDERS, lookups({ X: ["A.md"] })), made);
		expect(row).toMatchObject({ where: "decided", kind: "decided", pageId: "X" });
	});

	it("a load that put a carrier over the live page: the old live page", async () => {
		const live = pageText("X", ["a0"]);
		const d = disk({ [`${F}/X.json`]: live });
		d.externalWrite(`${F}/X.json.flush`, `{"flushBase":${JSON.stringify(contentStamp(live))},"page":${pageText("X", ["a0", "b1"])}}`);
		await storeOn(d).load("X");
		const made = madeBy(d, /^\.handwriting\/X\.superseded-\d+(-\d+)?\.json$/, "the carrier promotion");
		const row = rowFor(await runFind(d, FOLDERS, lookups({ X: ["A.md"] })), made);
		expect(row).toMatchObject({ where: "kept", kind: "superseded", pageId: "X", strokes: 1 });
	});

	it("live-named ink with no note or PDF found is a row; live pages a note or a PDF of their own contents carries are not", async () => {
		const here = pdfBytes("here");
		const hereId = await pdfIdOf(here);
		const goneId = await pdfIdOf(pdfBytes("gone"));
		const d = disk({
			[`${F}/Z.json`]: pageText("Z", ["z1", "z2"]),
			[`${F}/A.json`]: pageText("A", ["a1"]),
			[`${F}/${goneId}.json`]: pdfPage(goneId, ["p1"], ["Gone.pdf"]),
			[`${F}/${hereId}-2.json`]: pdfPage(`${hereId}-2`, ["p1"], ["Here.pdf"]),
		});
		const result = await runFind(d, FOLDERS, lookups({ A: ["A.md"] }, { "Here.pdf": here }));
		expect(rowFor(result, `${F}/Z.json`)).toMatchObject({ where: "none-found", kind: "live", pageId: "Z", notes: [], strokes: 2 });
		expect(rowFor(result, `${F}/${goneId}.json`)).toMatchObject({ where: "none-found", kind: "live", pdfPaths: ["Gone.pdf"], olderPdfVersion: false, pdfGone: true });
		expect(listed(result), "only the two with nothing found").toEqual([`${F}/Z.json`, `${F}/${goneId}.json`].sort());
		const mod = await requireFind();
		expect(mod.rowHint(rowFor(result, `${F}/${goneId}.json`)), "the line where a reason shows").toBe("PDF moved or deleted");
		expect(rowFor(result, `${F}/Z.json`).pdfGone, "the control: a note's ink is never marked").toBe(false);
		expect(mod.rowHint(rowFor(result, `${F}/Z.json`))).toBeNull();
	});

	it("PDF moved or deleted is only on live-named PDF ink whose every claimed path holds no PDF", async () => {
		const goneId = await pdfIdOf(pdfBytes("gone, two paths"));
		const mixedId = await pdfIdOf(pdfBytes("one path gone, one other"));
		const unknownId = await pdfIdOf(pdfBytes("claims no path"));
		const trashedId = await pdfIdOf(pdfBytes("trashed, path gone"));
		const trashed = `${F}/trash/${trashedId}-5000.json`;
		const d = disk({
			[`${F}/${goneId}.json`]: pdfPage(goneId, ["g1"], ["A.pdf", "B.pdf"]),
			[`${F}/${mixedId}.json`]: pdfPage(mixedId, ["m1"], ["C.pdf", "Other.pdf"]),
			[`${F}/${unknownId}.json`]: pdfPage(unknownId, ["u1"], []),
			[trashed]: pdfPage(trashedId, ["t1"], ["D.pdf"]),
		});
		d.dirs.add(`${F}/trash`);
		const look = lookups({}, { "Other.pdf": pdfBytes("someone else's contents") });
		const result = await runFind(d, FOLDERS, look);
		const mod = await requireFind();
		expect(look.headReads.sort(), "precondition: every claimed path was read").toEqual(["A.pdf", "B.pdf", "C.pdf", "D.pdf", "Other.pdf"]);
		expect(rowFor(result, `${F}/${goneId}.json`).pdfGone, "both claimed paths hold no PDF").toBe(true);
		expect(mod.rowHint(rowFor(result, `${F}/${goneId}.json`))).toBe("PDF moved or deleted");
		const mixed = rowFor(result, `${F}/${mixedId}.json`);
		expect(mixed, "one path holds another PDF: an older version, not gone").toMatchObject({ olderPdfVersion: true, pdfGone: false });
		expect(mod.rowHint(mixed)).toBe("older version of this PDF");
		const unknown = rowFor(result, `${F}/${unknownId}.json`);
		expect(mod.rowName(unknown), "precondition: the Missing PDF row").toBe("Missing PDF");
		expect(unknown.pdfGone).toBe(false);
		expect(mod.rowHint(unknown)).toBeNull();
		expect(rowFor(result, trashed), "a trash copy is never marked").toMatchObject({ where: "trash", pdf: true, pdfPaths: ["D.pdf"], pdfGone: false });
		expect(mod.rowHint(rowFor(result, trashed))).toBeNull();
	});
});

describe("producers the case table missed", () => {
	it("a damaged page's kept bytes: listed, unreadable", async () => {
		const d = disk({ [`${F}/X.json`]: "{ not json" });
		d.externalWrite(`${F}/X.json.tmp`, pageText("X", ["from-tmp"]));
		await new PageStore({ vault: { adapter: d } }).load("X");
		const made = madeBy(d, /^\.handwriting\/X\.damaged-\d+(-\d+)?\.json$/, "the damaged load");
		const row = rowFor(await runFind(d, FOLDERS, lookups({ X: ["A.md"] })), made);
		expect(row).toMatchObject({ where: "kept", kind: "damaged", pageId: "X", readable: false, strokes: null, canPutBack: false });
	});

	it("a save's scratch file left by a failed rename is listed; a carrier whose save is still queued is left out", async () => {
		const d = disk();
		const store = storeOn(d);
		await store.saveNow("p", pageOf("p", ["A"]));
		const remove = d.remove.bind(d);
		const rename = d.rename.bind(d);
		d.remove = async (p: string) => { if (p === `${F}/p.json`) throw new Error("EBUSY"); return remove(p); };
		d.rename = async (a: string, b: string) => { if (a === `${F}/p.json`) throw new Error("EBUSY"); return rename(a, b); };
		store.schedule("p", pageOf("p", ["A", "B"]));
		await vi.runAllTimersAsync();
		const tmp = madeBy(d, /^\.handwriting\/p\.json\.tmp$/, "the failed rename");
		vi.clearAllTimers();
		d.remove = remove;
		d.rename = rename;
		d.externalWrite(`${F}/X.json`, pageText("X", ["base"]));
		const other = storeOn(d);
		await other.load("X");
		other.schedule("X", pageOf("X", ["base", "queued"]));
		other.flushDispatch();
		d.writeGate = new Promise<void>(() => {});
		await vi.advanceTimersByTimeAsync(0);
		const flush = madeBy(d, /^\.handwriting\/X\.json\.flush$/, "the flush dispatch");
		expect(other.hasQueuedWrite("X"), "precondition: X's save is still queued").toBe(true);
		const busy = (id: string) => (other.hasQueuedWrite(id) ? "busy" as const : null);
		const result = await runFind(d, FOLDERS, { ...lookups({ p: ["P.md"], X: ["X.md"] }), pending: busy });
		expect(rowFor(result, tmp)).toMatchObject({ where: "kept", kind: "tmp", pageId: "p", canPutBack: false });
		expect(result.rows.filter((r) => r.path === flush), "the queued save's carrier").toEqual([]);
		const idle = await runFind(d, FOLDERS, lookups({ p: ["P.md"], X: ["X.md"] }));
		expect(rowFor(idle, flush), "the same carrier with no save queued").toMatchObject({ where: "kept", kind: "flush", pageId: "X", canPutBack: false });
	});

	it("sync-tool copies beside a page and inside the trash", async () => {
		const beside = `${F}/X.sync-conflict-20261105-120000-ABCDEFG.json`;
		const inTrash = `${F}/trash/X-5000.sync-conflict-20261105-120000-ABCDEFG.json`;
		const d = disk({ [`${F}/X.json`]: pageText("X", ["a"]), [beside]: pageText("X", ["a", "other"]), [inTrash]: pageText("X", ["old"]) });
		const result = await runFind(d, FOLDERS, lookups({ X: ["A.md"] }));
		expect(rowFor(result, beside)).toMatchObject({ where: "kept", kind: "sync-copy", pageId: "X" });
		expect(rowFor(result, inTrash)).toMatchObject({ where: "trash", kind: "sync-copy", pageId: "X" });
	});

	it("PDF ink whose claimed path now holds other contents is listed and marked, with no button, from one head read", async () => {
		const v1 = pdfBytes("report v1");
		const v2 = pdfBytes("report v2");
		const other = pdfBytes("other");
		const oldId = await pdfIdOf(v1);
		const otherId = await pdfIdOf(other);
		expect(oldId, "precondition: two versions, two ids").not.toBe(await pdfIdOf(v2));
		const d = disk({
			[`${F}/${oldId}.json`]: pdfPage(oldId, ["v1-a", "v1-b"], [PDF_PATH]),
			[`${F}/${otherId}.json`]: pdfPage(otherId, ["o1"], ["Papers/Other.pdf"]),
		});
		const look = lookups({}, { [PDF_PATH]: v2, "Papers/Other.pdf": other });
		const result = await runFind(d, FOLDERS, look);
		expect(rowFor(result, `${F}/${oldId}.json`)).toMatchObject({ where: "none-found", pageId: oldId, pdfPaths: [PDF_PATH], olderPdfVersion: true, canPutBack: false, strokes: 2 });
		expect(listed(result), "the PDF of its own contents keeps its ink off the list").toEqual([`${F}/${oldId}.json`]);
		for (const p of [PDF_PATH, "Papers/Other.pdf"]) expect(look.headReads.filter((r) => r === p), `head reads of ${p}`).toHaveLength(1);
	});

	it("PDF head reads run one at a time", async () => {
		const ids = await Promise.all(["one", "two", "three"].map((label) => pdfIdOf(pdfBytes(label))));
		const d = disk(Object.fromEntries(ids.map((id, i) => [`${F}/${id}.json`, pdfPage(id, ["p"], [`Papers/${i}.pdf`])])));
		const look = lookups();
		let inFlight = 0;
		let most = 0;
		const counted = {
			...look,
			pdfHeadAt: async (path: string) => {
				inFlight++;
				most = Math.max(most, inFlight);
				await Promise.resolve();
				await Promise.resolve();
				inFlight--;
				return look.pdfHeadAt(path);
			},
		};
		await runFind(d, FOLDERS, counted);
		expect(look.headReads.sort(), "precondition: each PDF path was read").toEqual(["Papers/0.pdf", "Papers/1.pdf", "Papers/2.pdf"]);
		expect(most, "head reads open at once").toBe(1);
	});

	it("a PDF head read that throws is not a missing PDF: live ink claiming it is left out, its trash copy stays listed and unmarked, the list still opens", async () => {
		const liveId = await pdfIdOf(pdfBytes("locked live"));
		const goneId = await pdfIdOf(pdfBytes("locked gone"));
		const trashed = `${F}/trash/${goneId}-5000.json`;
		const d = disk({
			[`${F}/${liveId}.json`]: pdfPage(liveId, ["l1"], [PDF_PATH]),
			[trashed]: pdfPage(goneId, ["g1", "g2"], [PDF_PATH]),
			[`${F}/Z.json`]: pageText("Z", ["z1"]),
		});
		d.dirs.add(`${F}/trash`);
		const look = lookups();
		const throwing = {
			...look,
			pdfHeadAt: (path: string) => {
				look.headReads.push(path);
				return Promise.reject(new Error("EBUSY"));
			},
		};
		const result = await runFind(d, FOLDERS, throwing);
		expect(look.headReads, "precondition: the head read was tried").toContain(PDF_PATH);
		expect(result.ready).toBe(true);
		expect(rowFor(result, trashed)).toMatchObject({ where: "trash", pageId: goneId, pdf: true, pdfPaths: [PDF_PATH], olderPdfVersion: false });
		expect(listed(result), "the live ink is left out, as a wait is; the note row is the control").toEqual([`${F}/Z.json`, trashed].sort());
		const none = await runFind(d, FOLDERS, lookups());
		expect(listed(none), "the control: with no PDF there, the same live ink is a row").toContain(`${F}/${liveId}.json`);
	});

	it("pin, a known gap: ink in a folder that is not an ink folder now is not looked at", async () => {
		const d = disk({ "OldInk/X.json": pageText("X", ["a"]), "OldInk/trash/X-5000.json": pageText("X", ["b"]) });
		d.dirs.add("OldInk");
		const result = await runFind(d, FOLDERS, lookups());
		expect(result.rows.filter((r) => r.path.startsWith("OldInk/"))).toEqual([]);
	});

	it("a closed note's id move onto an id with no ink: the old id's file stays under its name; not a row while a note carries the old id, a row with no note found once none does", async () => {
		const N = "Journal/Closed.md";
		const M = "Journal/Other.md";
		const d = disk({ [`${F}/old-id.json`]: pageText("old-id", ["mine"]) });
		const texts = new Map([[N, idNote("old-id")]]);
		const { plugin, store } = identityRoad(d, texts);
		try {
			texts.set(N, idNote("new-id"));
			plugin.checkPageIdentity(N);
			await settle();
			await store.flush();
			expect(paths(d), "the old id's file stays under its name, the new id's page beside it").toEqual([`${F}/new-id.json`, `${F}/old-id.json`]);
			expect(d.files.get(`${F}/old-id.json`), "the old file still declares the old id").toContain('"pageId":"old-id"');
			const carried = await runFind(d, FOLDERS, lookups({ "old-id": [M], "new-id": [N] }));
			expect(listed(carried), "a note carries the old id: the file is that note's page").toEqual([]);
			const none = await runFind(d, FOLDERS, lookups({ "new-id": [N] }));
			expect(listed(none), "no note carries the old id: its file is the one row").toEqual([`${F}/old-id.json`]);
			expect(rowFor(none, `${F}/old-id.json`)).toMatchObject({ where: "none-found", kind: "live", pageId: "old-id", notes: [] });
		} finally {
			inlineInk.handleDelete(N);
			(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
		}
	});

	it("pin, a known gap: the loaded follow's id move onto an id with no ink leaves nothing to list for a note that carries the old id", async () => {
		const d = disk({ [`${F}/old-id.json`]: pageText("old-id", ["mine"]) });
		d.refuseRenameOntoFile = true;
		const kept = await storeOn(d).keepAsideUnder("old-id", "new-id");
		expect(kept.kind, "precondition: the move ran").toBe("moved");
		expect(paths(d), "precondition: the old file became the new id's page, no copy left").toEqual([`${F}/new-id.json`]);
		expect(d.files.get(`${F}/new-id.json`), "precondition: it declares the new id").toContain('"pageId":"new-id"');
		const result = await runFind(d, FOLDERS, lookups({ "old-id": ["Q.md"], "new-id": ["P.md"] }));
		expect(result.rows).toEqual([]);
	});
});

/** A disk whose folder checks, listings or reads fail where a cell says. */
class FailingDisk extends ListingAdapter {
	failExists = new Set<string>();
	failList = new Set<string>();
	failRead = new Set<string>();
	async exists(path: string): Promise<boolean> {
		if (this.failExists.has(path)) throw new Error(`EIO exists ${path}`);
		return super.exists(path);
	}
	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		if (this.failList.has(path)) throw new Error(`EIO list ${path}`);
		return super.list(path);
	}
	async read(path: string): Promise<string> {
		if (this.failRead.has(path)) throw new Error(`EIO read ${path}`);
		return super.read(path);
	}
}

function failingDisk(files: Record<string, string> = {}): FailingDisk {
	const d = new FailingDisk();
	d.dirs.add(F);
	for (const [p, text] of Object.entries(files)) d.externalWrite(p, text);
	return d;
}

const UNCHECKED = "Some ink could not be read. Close and re-open the list to try again.";

describe("a PDF deleted while it was closed", () => {
	const CLOSED = "Papers/Closed.pdf";

	it("its live ink is left out while the deletion waits, with no head read; once the wait is over its trash copy is the row", async () => {
		const id = await pdfIdOf(pdfBytes("closed, then deleted"));
		const live = `${F}/${id}.json`;
		const text = pdfPage(id, ["c1", "c2"], [CLOSED]);
		const d = disk({ [live]: text, [`${F}/Z.json`]: pageText("Z", ["z1"]) });
		const look = lookups();
		const waiting = new Set([CLOSED]);
		const withWait = { ...look, pdfWaiting: (path: string) => waiting.has(path) };
		const inWait = await runFind(d, FOLDERS, withWait);
		expect(listed(inWait), "inside the wait the ink is left out, as any wait is; the note row is the control").toEqual([`${F}/Z.json`]);
		expect(look.headReads, "no head read for ink a deletion holds").toEqual([]);
		// The wait ends and the ink goes to the trash.
		waiting.clear();
		d.files.delete(live);
		d.mtimes.delete(live);
		const trashed = `${F}/trash/${id}-5000.json`;
		d.externalWrite(trashed, text);
		const after = await runFind(d, FOLDERS, withWait);
		expect(rowFor(after, trashed)).toMatchObject({ where: "trash", pageId: id, pdf: true, pdfPaths: [CLOSED], pdfGone: false });
		expect(listed(after)).toEqual([`${F}/Z.json`, trashed].sort());
	});

	it("the control: the same ink with no deletion waiting is a row, marked PDF moved or deleted", async () => {
		const id = await pdfIdOf(pdfBytes("closed, then deleted"));
		const live = `${F}/${id}.json`;
		const d = disk({ [live]: pdfPage(id, ["c1", "c2"], [CLOSED]) });
		const result = await runFind(d, FOLDERS, { ...lookups(), pdfWaiting: (path: string) => path === "Papers/Another.pdf" });
		expect(rowFor(result, live)).toMatchObject({ where: "none-found", kind: "live", pdfGone: true });
	});
});

describe("a folder the list could not look in", () => {
	it("an ink folder that is there but fails to list, and no other row: the list says some ink could not be read, never that there is no ink to recover", async () => {
		const d = failingDisk({ [`${F}/X.json`]: pageText("X", ["x1"]) });
		d.failList.add(F);
		const result = await runFind(d, FOLDERS, lookups());
		const mod = await requireFind();
		expect(result.rows).toEqual([]);
		expect(result.unchecked).toBe(true);
		expect(mod.listNotice(result)).toBe(UNCHECKED);
		expect(mod.listNotice(result)).not.toBe("There is no ink to recover.");
	});

	it("rows found in another folder stay, with the line above them", async () => {
		const d = failingDisk({ [`${F}/X.json`]: pageText("X", ["x1"]), "handwriting/Z.json": pageText("Z", ["z1"]) });
		d.failList.add(F);
		const result = await runFind(d, FOLDERS, lookups());
		const mod = await requireFind();
		expect(listed(result)).toEqual(["handwriting/Z.json"]);
		expect(result.unchecked).toBe(true);
		expect(mod.listNotice(result)).toBe(UNCHECKED);
	});

	it("a folder that cannot even be asked about is not checked either", async () => {
		const d = failingDisk({ [`${F}/Z.json`]: pageText("Z", ["z1"]) });
		d.failExists.add(`${F}/trash`);
		const result = await runFind(d, FOLDERS, lookups());
		expect(listed(result)).toEqual([`${F}/Z.json`]);
		expect(result.unchecked).toBe(true);
	});

	it("the controls: an absent trash folder is empty, even where listing it would throw; a clean vault says there is no ink to recover", async () => {
		const d = failingDisk({ [`${F}/Z.json`]: pageText("Z", ["z1"]) });
		d.failList.add(`${F}/trash`);
		d.failList.add("handwriting");
		const result = await runFind(d, FOLDERS, lookups());
		const mod = await requireFind();
		expect(listed(result)).toEqual([`${F}/Z.json`]);
		expect(result.unchecked).toBe(false);
		expect(mod.listNotice(result)).toBeNull();
		const clean = await runFind(failingDisk(), FOLDERS, lookups());
		expect(clean).toMatchObject({ rows: [], unchecked: false });
		expect(mod.listNotice(clean)).toBe("There is no ink to recover.");
	});
});

describe("the stamp of what the list read", () => {
	it("equal counts and one changed byte give another stamp; the same bytes give the same stamp; a file that cannot be read has none", async () => {
		const text = pageText("X", ["a", "b"]);
		const changed = text.replace('"id":"a"', '"id":"e"');
		expect(changed.length, "precondition: one byte changed").toBe(text.length);
		expect(changed).not.toBe(text);
		const first = `${F}/trash/X-5000.json`;
		const twin = `${F}/trash/X-6000.json`;
		const other = `${F}/trash/X-7000.json`;
		const lost = `${F}/trash/X-8000.json`;
		const d = failingDisk({ [first]: text, [twin]: text, [other]: changed, [lost]: text });
		d.dirs.add(`${F}/trash`);
		d.failRead.add(lost);
		const result = await runFind(d, FOLDERS, lookups({ X: ["A.md"] }));
		const mod = await requireFind();
		const a = rowFor(result, first);
		const b = rowFor(result, twin);
		const c = rowFor(result, other);
		const z = rowFor(result, lost);
		expect([a.strokes, c.strokes], "precondition: equal counts").toEqual([2, 2]);
		expect(a.readStamp, "a stamp of the bytes read").toBe(await mod.inkReadStamp(text));
		expect(c.readStamp).toBe(await mod.inkReadStamp(changed));
		expect(c.readStamp, "one changed byte, another stamp").not.toBe(a.readStamp);
		expect(b.readStamp, "the same bytes in another file, the same stamp").toBe(a.readStamp);
		expect(z.readable, "precondition: the read failed").toBe(false);
		expect(z.readStamp).toBeNull();
	});

	it("a window with the platform digest and one without give the same stamp", async () => {
		const mod = await requireFind();
		const text = pageText("X", ["a", "b"]);
		const host = window as { crypto?: Crypto };
		expect(host.crypto, "precondition: the cells' window has no digest, so the shipped one runs").toBeUndefined();
		const shipped = await mod.inkReadStamp(text);
		host.crypto = crypto;
		const digest = vi.spyOn(crypto.subtle, "digest");
		const platform = await mod.inkReadStamp(text);
		expect(digest, "precondition: the platform digest ran").toHaveBeenCalledTimes(1);
		expect(platform).toBe(shipped);
		expect(shipped).toMatch(/^[0-9a-f]{64}$/);
	});
});
