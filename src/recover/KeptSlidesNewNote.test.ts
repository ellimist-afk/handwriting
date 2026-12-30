import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { resetForks } from "../persistence/ForkResolution";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import { beginSlidesCopy, endSlidesCopy } from "../slides/SlidesPersistence";
import { activeSlidesActions, setSlidesInk, settleSlidesInk, type SlidesDeck, type SlidesInkHost } from "../slides/SlidesInkSurface";
import { pageOfSlide, renderedNoteText, sectionHash, slidesSidecarId, splitSlideSections } from "../slides/SlidesSections";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { ListingAdapter, pageText, runFind } from "../../test/recover/findHarness";
import { FIND_INK_RULE_WORDS, FIND_INK_WORDS, plainLook, type FindInkResult, type FoundRow } from "./FindInk";
import { findInkLookups, FindInkModal } from "./FindInkModal";
import { RECOVER_WORDS, recoverHostFor, recoverRow, type RecoverResult } from "./RecoverInk";
import { replaceRow, type ReplaceResult } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const T = `${F}/trash`;
const ONE = "# Opening\n\nWhat this talk is about.";
const TWO = "## Method\n\n- weigh the sample\n- heat it";
const THREE = "## Result\n\nIt melts at 40 degrees.";
const SLIDES = [ONE, TWO, THREE];
const SIZE = { width: 960, height: 700 };
const noteText = (id: string | null, slides: readonly string[], extra = ""): string =>
	`${id === null ? "" : `---\nhandwriting-page-id: ${id}\n${extra}---\n`}${slides.join("\n\n---\n\n")}\n`;
const idLineIn = (text: string): string | null => /^handwriting-page-id:\s*"?([^"\r\n]+)"?\s*$/m.exec(text)?.[1] ?? null;
const bodyIn = (text: string): string => text.replace(/^---\n[\s\S]*?\n---\n/, "");

function stroke(id: string, slot: number, x: number): InkStroke {
	const points = [{ x, y: 140, pressure: 0.35, t: 0 }, { x: x + 41, y: 152, pressure: 0.8, t: 9 }, { x: x + 90, y: 133, pressure: 0.5, t: 21 }];
	return { id, page: pageOfSlide(slot), tool: "pen", color: "#ba3d18", width: 2.2, points, bbox: computeBBox(points, 4.4),
		createdAt: 1797724800249, widthMode: "uniform", pressureProfile: "exp7", pressureSensitivity: "on" };
}

const tableOf = (slides: readonly string[]): { index: number; hash: string }[] => slides.map((text, index) => ({ index, hash: sectionHash(text) }));

function heldPage(id: string, slides: PageData["slides"], strokes: InkStroke[]): string {
	return serializePage({ ...emptyPage(id), surface: "slides", coordSpace: "slide-logical", deck: SIZE, ...(slides ? { slides } : {}), strokes });
}

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0); };

class Vault {
	readonly disk = new ListingAdapter();
	readonly store: PageStore;
	readonly plugin: HandwritingPlugin;
	readonly opened: string[] = [];
	readonly read: string[] = [];
	private readonly tfiles = new Map<string, TFile>();
	beforeNoteWrite: (path: string) => void = () => {};
	afterNoteWrite: (path: string) => void = () => {};

	constructor(files: Record<string, string>) {
		this.disk.dirs.add(F);
		this.disk.dirs.add(T);
		for (const [path, text] of Object.entries(files)) this.disk.externalWrite(path, text);
		this.store = this.freshStore();
		const none = { waitingDeletions: () => new Map(), restoreRevision: () => false, hasInk: () => false, generation: () => null };
		this.plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
			app: this.app(), store: this.store, pageIds: new PageIdIndex(), pageIdWatchReady: true,
			settings: { pageOwners: {}, boardOwners: {}, partDoneFollows: {} }, pendingRecycle: new Map(), declaimTimers: new Map(),
			declaimedPaths: new Set(), resolvingDuplicates: new Set(), ambiguousIds: new Map(), badPageIds: new Set(),
			pdfPathById: new Map(), pdfStore: none, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
			checkOwnClaimLater: () => {}, persistOwners: () => {}, activeInkSurface: () => null,
		} as unknown as Partial<HandwritingPlugin>);
	}

	freshStore(): PageStore {
		return new PageStore({ vault: { adapter: this.disk } } as never, F, () => 5_000_000 + this.disk.log.length);
	}

	file(path: string): TFile | null {
		if (!path.endsWith(".md") || !this.disk.files.has(path)) return null;
		const known = this.tfiles.get(path);
		if (known) return known;
		const made = Object.assign(new TFile(), { path, name: path, basename: path.slice(0, -3), extension: "md" });
		this.tfiles.set(path, made);
		return made;
	}

	private cache(path: string): unknown {
		const text = this.disk.files.get(path);
		if (text === undefined) return null;
		const id = idLineIn(text);
		const rules = bodyIn(text).split("\n").filter((line) => line === "---").map(() => ({ type: "thematicBreak" }));
		return { ...(id === null ? {} : { frontmatter: { "handwriting-page-id": id } }), sections: [{ type: "paragraph" }, ...rules] };
	}

	private app(): unknown {
		const { disk } = this;
		return {
			loadLocalStorage: () => null,
			vault: {
				adapter: disk,
				getFileByPath: (p: string) => this.file(p),
				getAbstractFileByPath: (p: string) => this.file(p),
				getMarkdownFiles: () => [...disk.files.keys()].map((p) => this.file(p)).filter((f) => f !== null),
				cachedRead: async (f: TFile) => {
					this.read.push(f.path);
					return disk.read(f.path);
				},
				create: async (p: string, data: string) => {
					if (disk.files.has(p)) throw new Error(`File already exists: ${p}`);
					await disk.write(p, data);
					return this.file(p);
				},
				process: async (f: TFile, fn: (data: string) => string) => {
					this.beforeNoteWrite(f.path);
					const out = fn(await disk.read(f.path));
					await disk.write(f.path, out);
					this.afterNoteWrite(f.path);
					return out;
				},
			},
			metadataCache: { getFileCache: (f: TFile) => this.cache(f.path), getCache: (p: string) => this.cache(p), on: () => ({}), offref: () => {} },
			workspace: { getActiveFile: () => null, getLeavesOfType: () => [], getLeaf: () => ({ openFile: async (f: TFile) => void this.opened.push(f.path) }) },
			fileManager: { getNewFileParent: () => ({ path: "/" }) },
		};
	}

	files(): Map<string, string> {
		return new Map([...this.disk.files].map(([p, text]) => [p, `${this.disk.mtimes.get(p)} ${text}`]));
	}

	async rows(): Promise<FoundRow[]> {
		return (await runFind(this.disk, this.store.inkFolders(), findInkLookups(this.plugin))).rows;
	}

	async row(path: string): Promise<FoundRow> {
		const rows = (await this.rows()).filter((row) => row.path === path);
		expect(rows, `${path} is one row of the list`).toHaveLength(1);
		return rows[0]!;
	}

	draw(row: FoundRow) {
		let made: Promise<RecoverResult> | null = null;
		let restored: Promise<ReplaceResult> | null = null;
		const host = replaceHostFor(this.plugin, findInkLookups(this.plugin));
		host.confirm = async () => true;
		const list: FindInkResult = { ready: true, rows: [row], unchecked: false };
		const show = { isDesktopApp: true, isMacOS: false, getFullPath: (p: string) => p, reveal() {}, show() {}, async copy() {} };
		const modal = new FindInkModal({} as never, list, show, async () => true,
			(x) => (restored = replaceRow(x, host)).then((r) => r.replaced),
			(x) => (made = recoverRow(x, recoverHostFor(this.plugin, host))).then((r) => r.recovered),
			new Map([[row, plainLook(row)]]));
		const contentEl = new FakeEl("div", new FakeDoc());
		let closed = 0;
		Object.assign(modal, { contentEl, setTitle: () => modal, close: () => void closed++ });
		modal.onOpen();
		const all = (el: FakeEl): FakeEl[] => [...el.children].flatMap((child) => [child, ...all(child)]);
		const nodes = all(contentEl);
		const buttons = nodes.filter((e) => e.tagName === "button");
		return {
			labels: buttons.map((b) => b.textContent),
			does: nodes.filter((e) => e.classes.has("handwriting-recover-ink-does")).map((e) => e.textContent),
			closed: () => closed,
			press: async (words: string): Promise<RecoverResult | ReplaceResult | null> => {
				buttons.find((b) => b.textContent === words)?.fire("click");
				const result = await (made ?? restored);
				await settle();
				return result;
			},
		};
	}
}

interface Presentation {
	deck: SlidesDeck;
	notices: string[];
	shown(): Record<number, InkStroke[]>;
	draw(at?: number): string;
	close(): Promise<void>;
}

async function present(v: Vault, path: string, store: PageStore, slide = 0): Promise<Presentation> {
	const doc = new FakeDoc();
	const scans: Array<() => void> = [];
	vi.stubGlobal("MutationObserver", class {
		constructor(cb: () => void) { scans.push(cb); }
		observe(): void {}
		disconnect(): void {}
	});
	vi.stubGlobal("activeDocument", doc);
	const notices: string[] = [];
	const writer = newPageWriter("slides");
	let fresh = 0;
	const host: SlidesInkHost = {
		documents: () => [doc as unknown as Document],
		activeFilePath: () => path,
		candidatePaths: () => [path],
		readSource: (p) => v.disk.read(p),
		sourceFile: (p) => v.file(p),
		readPageId: (p) => idLineIn(v.disk.files.get(p) ?? ""),
		claimId: async () => { throw new Error("the note has its id"); },
		newPageId: () => `kept-${++fresh}`,
		loadSidecar: (id, options) => store.load(id, options),
		scheduleSidecar: (id, page) => store.schedule(id, page, writer),
		hasQueuedSidecar: (id) => store.hasQueuedWrite(id),
		sidecarThere: async (id) => (await store.resolveFor(id)).found,
		saveSidecarNow: (id, page) => store.saveNow(id, page, writer),
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: (m) => void notices.push(m),
		buildId: "kept-slides-new-note",
	};
	const container = new FakeEl("div", doc);
	const reveal = new FakeEl("div", doc);
	const slides = new FakeEl("div", doc);
	reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
	reveal.clientWidth = 1000; reveal.clientHeight = 800;
	slides.rect = { left: 20, top: 25, width: 480, height: 350 };
	slides.clientWidth = SIZE.width; slides.clientHeight = SIZE.height;
	splitSlideSections(v.disk.files.get(path) ?? "").forEach((text, i) => {
		const section = new FakeEl("section", doc);
		section.textContent = renderedNoteText(text);
		if (i === slide) section.classes.add("present");
		slides.children.push(section);
	});
	(container as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => s === ".reveal" ? reveal : null;
	(reveal as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => s === ".slides" ? slides : null;
	doc.container = container;
	setSlidesInk(true, host);
	for (const scan of scans) scan();
	const deck = activeSlidesActions(doc as unknown as Document) as unknown as SlidesDeck;
	expect(deck, "fixture: the presentation is open").not.toBeNull();
	await settle();
	doc.flushFrames();
	let time = 0;
	const pointer = (type: string, x: number, y: number, buttons: number): void => {
		reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons, button: 0,
			clientX: x, clientY: y, pressure: 0.5, timeStamp: (time += 20), preventDefault: () => undefined, stopPropagation: () => undefined });
	};
	const ids = (): string[] => [...deck.strokes.values()].flat().map((s) => s.id);
	return {
		deck, notices,
		shown: () => Object.fromEntries([...deck.strokes].filter(([, list]) => list.length > 0)),
		draw: (at = 200) => {
			const before = new Set(ids());
			pointer("pointerdown", at, at, 1);
			pointer("pointermove", at + 50, at + 40, 1);
			pointer("pointermove", at + 100, at + 60, 1);
			doc.flushFrames();
			pointer("pointerup", at + 100, at + 60, 0);
			doc.flushFrames();
			const added = ids().filter((id) => !before.has(id));
			expect(added, "fixture: the stroke is on the presentation").toHaveLength(1);
			return added[0]!;
		},
		close: async () => {
			(container as unknown as { isConnected: boolean }).isConnected = false;
			doc.container = null as never;
			for (const scan of scans) scan();
			await settle();
			await settleSlidesInk(2000);
			await vi.advanceTimersByTimeAsync(3000);
			await store.flush();
			await settle();
			setSlidesInk(false);
		},
	};
}

const drawn = (strokes: readonly InkStroke[]): unknown[] => strokes.map(({ page: _page, ...rest }) => rest);

async function newNoteShows(v: Vault, kept: string, want: { name: string; body: string; ink: Record<number, InkStroke[]> }): Promise<{ path: string; id: string }> {
	const row = await v.row(kept);
	expect(row, "precondition: presentation ink with no note").toMatchObject({ presentation: true, notes: [], readable: true });
	const before = v.files();
	const screen = v.draw(row);
	expect(screen.labels, "the row has New note").toContain(RECOVER_WORDS.newNote);
	expect(screen.does, "with the list's own words").toContain(FIND_INK_RULE_WORDS.newNoteDoesUnnamed);
	const path = `${want.name}.md`;
	const made = await screen.press(RECOVER_WORDS.newNote);
	expect(made, "New note finishes").toMatchObject({ recovered: true, path, line: null });
	expect(screen.closed(), "the list closes").toBe(1);
	expect(v.opened, "the new note is opened").toEqual([path]);
	const id = (made as { pageId: string }).pageId;
	const text = v.disk.files.get(path) ?? "";
	expect(text, "the new note is its own id line and the slides").toBe(`---\nhandwriting-page-id: ${id}\n---\n${want.body}`);
	for (const [p, was] of before) expect(v.files().get(p), `${p} is as it was`).toBe(was);
	expect([...v.files().keys()].filter((p) => !before.has(p)).sort(), "only the new note and its presentation ink are new")
		.toEqual([path, `${F}/${slidesSidecarId(id)}.json`].sort());
	expect((await v.rows()).map((r) => r.path), "the new ink file is on its note, so it is no row; the kept page still is one").toEqual([kept]);
	const asMade = v.files();
	for (const time of ["the first open", "a cold open after it"]) {
		const p = await present(v, path, v.freshStore());
		expect(p.notices, `${time}: nothing to tell`).toEqual([]);
		const shown = p.shown();
		expect(Object.keys(shown), `${time}: the slides with ink`).toEqual(Object.keys(want.ink));
		for (const [slide, strokes] of Object.entries(want.ink)) {
			expect(drawn(shown[Number(slide)]!), `${time}: slide ${Number(slide) + 1}'s strokes, at their place`).toEqual(drawn(strokes));
		}
		await p.close();
		expect(v.files(), `${time} writes nothing`).toEqual(asMade);
	}
	return { path, id };
}

const KEPT = slidesSidecarId("0b6f1d2e-0000-4000-8000-0000000000c1");
const KEPT_FILE = `${F}/${KEPT}.json`;
const own = `${F}/${slidesSidecarId("X")}.json`;

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "debug").mockImplementation(() => undefined);
});
afterEach(() => {
	setSlidesInk(false);
	inlineInk.byPath.clear();
	resetForks();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("presentation ink kept under an id no note holds comes back in a new note", () => {
	it("the page a presentation closed on an unverified copy keeps: the strokes are on the slide they were drawn on", async () => {
		const file = pageText(slidesSidecarId("X"), [], { surface: "slides", coordSpace: "slide-logical", deck: SIZE, slides: tableOf(SLIDES), strokes: [stroke("saved", 0, 60)] });
		const v = new Vault({ "Talk.md": noteText("X", SLIDES), "Talk 1.md": noteText("X", SLIDES), [own]: file });
		const p = await present(v, "Talk 1.md", v.store, 1);
		const copy = beginSlidesCopy(v.file("Talk 1.md")!, "X");
		expect(copy.size, "fixture: the repair holds the open presentation").toBe(1);
		const first = p.draw(200);
		const second = p.draw(300);
		const ink = p.shown()[1]!;
		expect(ink.map((s) => s.id)).toEqual([first, second]);
		endSlidesCopy(copy);
		await p.close();
		const kept = `${F}/${slidesSidecarId("kept-1")}.json`;
		expect([...v.disk.files.keys()].filter((path) => v.disk.files.get(path)!.includes(first)), "fixture: the close kept the ink in a page of its own").toEqual([kept]);
		v.disk.externalWrite("Talk 1.md", noteText("Y", SLIDES));
		await newNoteShows(v, kept, { name: "Talk.recover", body: bodyIn(noteText("X", SLIDES)), ink: { 1: ink } });
		expect(v.disk.files.get(own), "the note's own presentation ink").toBe(file);
	});

	it("the page a presentation held on an ink file it does not write keeps: the same, and the note's file keeps its bytes", async () => {
		const live = serializePage({ ...emptyPage(slidesSidecarId("X")), surface: "slides", coordSpace: "slide-logical", deck: SIZE, slides: tableOf(SLIDES), strokes: [stroke("saved", 0, 60)] }, 3);
		const ink = [stroke("a", 0, 100), stroke("b", 2, 220), stroke("c", 2, 330)];
		const v = new Vault({ "Talk.md": noteText("X", SLIDES), [own]: live, [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
		const { path } = await newNoteShows(v, KEPT_FILE, { name: "Talk.recover", body: bodyIn(noteText("X", SLIDES)), ink: { 0: [ink[0]!], 2: [ink[1]!, ink[2]!] } });
		const p = await present(v, path, v.freshStore(), 1);
		const next = p.draw();
		await p.close();
		const cold = await present(v, path, v.freshStore());
		expect(Object.fromEntries(Object.entries(cold.shown()).map(([slide, list]) => [slide, list.map((s) => s.id)]))).toEqual({ 0: ["a"], 1: [next], 2: ["b", "c"] });
		await cold.close();
	});

	it("slides moved in the note since: each stroke is on the slide with the words it was drawn on", async () => {
		const ink = [stroke("a", 0, 100), stroke("c", 2, 220)];
		const v = new Vault({ "Talk.md": noteText("X", [THREE, TWO, ONE]), [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
		await newNoteShows(v, KEPT_FILE, { name: "Talk.recover", body: bodyIn(noteText("X", [THREE, TWO, ONE])), ink: { 0: [ink[1]!], 2: [ink[0]!] } });
	});

	it("a slide in a slot past the end, as an edited presentation stores it: its stroke is on that number, with its words", async () => {
		const table = [{ index: 0, hash: sectionHash(ONE) }, { index: 1, hash: sectionHash("## Method, first draft") }, { index: 2, hash: sectionHash(THREE) }, { index: 3, hash: sectionHash(TWO) }];
		const ink = [stroke("b", 3, 100)];
		const v = new Vault({ "Talk.md": noteText("X", SLIDES), [KEPT_FILE]: heldPage(KEPT, table, ink) });
		const row = await v.row(KEPT_FILE);
		await newNoteShows(v, KEPT_FILE, { name: untitled(row), body: `${ONE}\n\n---\n\n<!-- 2 -->\n\n---\n\n${THREE}\n\n---\n\n${TWO}\n`, ink: { 3: ink } });
	});

	it("the note edited, and a short note that has the slide with ink: the short note does not stand in for the presentation", async () => {
		const ink = [stroke("a", 0, 100)];
		const v = new Vault({ "Short.md": noteText("S", [ONE]), "Talk.md": noteText("X", [ONE, "## Method\n\nRewritten.", THREE]), [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
		const row = await v.row(KEPT_FILE);
		await newNoteShows(v, KEPT_FILE, { name: untitled(row), body: `${ONE}\n\n---\n\n<!-- 2 -->\n\n---\n\n${THREE}\n`, ink: { 0: ink } });
	});

	it("a slide edited in the note since: that slide is blank with its strokes on it, the others have their words", async () => {
		const ink = [stroke("a", 0, 100), stroke("b", 1, 220), stroke("c", 2, 330)];
		const v = new Vault({ "Talk.md": noteText("X", [ONE, "## Method\n\nRewritten.", THREE]), [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
		const row = await v.row(KEPT_FILE);
		await newNoteShows(v, KEPT_FILE, { name: untitled(row), body: `${ONE}\n\n---\n\n<!-- 2 -->\n\n---\n\n${THREE}\n`, ink: { 0: [ink[0]!], 1: [ink[1]!], 2: [ink[2]!] } });
	});

	it("the note gone, and every other note another presentation: blank slides, each stroke on the number it was drawn on", async () => {
		const ink = [stroke("b", 1, 220)];
		const other = noteText("Z", ["# Another talk", "## Its method", "## Its result"]);
		const v = new Vault({ "Other.md": other, "Empty.md": noteText("E", [""]), "Plain.md": "Words.\n", [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
		const row = await v.row(KEPT_FILE);
		await newNoteShows(v, KEPT_FILE, { name: untitled(row), body: "<!-- 1 -->\n\n---\n\n<!-- 2 -->\n\n---\n\n<!-- 3 -->\n", ink: { 1: ink } });
	});

	it("a page with no table of its slides: blank slides up to the last with ink, so ink from slide 4 is on slide 4", async () => {
		const ink = [stroke("a", 0, 100), stroke("d", 3, 220)];
		const v = new Vault({ "Talk.md": noteText("X", SLIDES), [KEPT_FILE]: heldPage(KEPT, undefined, ink) });
		const row = await v.row(KEPT_FILE);
		await newNoteShows(v, KEPT_FILE, { name: untitled(row), body: "<!-- 1 -->\n\n---\n\n<!-- 2 -->\n\n---\n\n<!-- 3 -->\n\n---\n\n<!-- 4 -->\n", ink: { 0: [ink[0]!], 3: [ink[1]!] } });
	});

	it("two slides with the same words, and a note that shares a slide: the presentation's own note is copied, each stroke on its own slide", async () => {
		const ask = "## Questions?";
		const slides = [ONE, ask, TWO, ask];
		const ink = [stroke("q1", 1, 100), stroke("q2", 3, 220)];
		const v = new Vault({ "Ask.md": noteText("Q", [ask]), "Talk.md": noteText("X", slides), "Other.md": noteText("Z", ["# Another talk", ask]), [KEPT_FILE]: heldPage(KEPT, tableOf(slides), ink) });
		await newNoteShows(v, KEPT_FILE, { name: "Talk.recover", body: bodyIn(noteText("X", slides)), ink: { 1: [ink[0]!], 3: [ink[1]!] } });
	});

	it("a note with Windows line ends, a comment and properties: its slides whole, and its properties left behind", async () => {
		const slides = [ONE, `${TWO}\n\n%%remember the scale%%`, THREE];
		const text = noteText("X", slides, "aliases: [Melting]\n");
		const ink = [stroke("b", 1, 220)];
		const v = new Vault({ "Talk.md": text.replace(/\n/g, "\r\n"), [KEPT_FILE]: heldPage(KEPT, splitSlideSections(text).map((s, index) => ({ index, hash: sectionHash(s) })), ink) });
		await newNoteShows(v, KEPT_FILE, { name: "Talk.recover", body: bodyIn(text), ink: { 1: ink } });
	});

	it("a note whose text opens with a rule: its empty first slide stays, and the rule is not read as properties", async () => {
		const text = `---\nhandwriting-page-id: X\n---\n---\n${ONE}\n\n---\n\n${TWO}\n`;
		const slides = splitSlideSections(text);
		expect(slides, "fixture: the first slide is empty").toHaveLength(3);
		const ink = [stroke("t", 0, 100), stroke("b", 2, 220)];
		const v = new Vault({ "Talk.md": text, [KEPT_FILE]: heldPage(KEPT, tableOf(slides), ink) });
		await newNoteShows(v, KEPT_FILE, { name: "Talk.recover", body: `---\n${ONE}\n\n---\n\n${TWO}\n`, ink: { 0: [ink[0]!], 2: [ink[1]!] } });
	});

	it("a deleted note's presentation file, live and in the ink trash, has the same way back", async () => {
		for (const path of [own, `${T}/${slidesSidecarId("X")}-5000.json`]) {
			const ink = [stroke("a", 0, 100)];
			const v = new Vault({ [path]: heldPage(slidesSidecarId("X"), tableOf([ONE]), ink) });
			const row = await v.row(path);
			await newNoteShows(v, path, { name: untitled(row), body: "<!-- 1 -->\n", ink: { 0: ink } });
		}
	});
});

function untitled(row: FoundRow): string {
	const d = new Date(row.date);
	return `${RECOVER_WORDS.untitled} ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}${RECOVER_WORDS.ending}`;
}

describe("the notes New note reads for the slides", () => {
	it("a note with an id first and no other once it is the presentation's; with none, not the notes with no rule in them", async () => {
		const ink = [stroke("b", 1, 220)];
		const kept = heldPage(KEPT, tableOf(SLIDES), ink);
		const plain = { "Plain.md": "Words.\n", "Ruled.md": "Words.\n\n---\n\nMore.\n" };
		const found = new Vault({ ...plain, "Talk.md": noteText("X", SLIDES), [KEPT_FILE]: kept });
		await found.draw(await found.row(KEPT_FILE)).press(RECOVER_WORDS.newNote);
		expect(found.read).toEqual(["Talk.md"]);
		const gone = new Vault({ ...plain, "Other.md": noteText("Z", ["One slide"]), [KEPT_FILE]: kept });
		await gone.draw(await gone.row(KEPT_FILE)).press(RECOVER_WORDS.newNote);
		expect(gone.read).toEqual(["Other.md", "Ruled.md"]);
	});

	it("the presentation's note whose id line was taken out is found", async () => {
		const ink = [stroke("b", 1, 220)];
		const v = new Vault({ "Talk.md": noteText(null, SLIDES), [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
		await newNoteShows(v, KEPT_FILE, { name: "Talk.recover", body: noteText(null, SLIDES), ink: { 1: ink } });
	});
});

describe("New note that cannot finish leaves the kept page, and writes over nothing", () => {
	const ink = [stroke("b", 1, 220)];
	const vault = (): Vault => new Vault({ "Talk.md": noteText("X", SLIDES), [KEPT_FILE]: heldPage(KEPT, tableOf(SLIDES), ink) });
	const inkFiles = (v: Vault): string[] => [...v.disk.files.keys()].filter((p) => p.startsWith(`${F}/`));

	async function refused(v: Vault): Promise<void> {
		const row = await v.row(KEPT_FILE);
		const before = v.files();
		const screen = v.draw(row);
		expect(await screen.press(RECOVER_WORDS.newNote)).toEqual({ recovered: false, reason: RECOVER_WORDS.notFinished });
		expect(screen.closed(), "the list stays open").toBe(0);
		expect(v.opened, "no note is opened").toEqual([]);
		for (const [p, was] of before) expect(v.files().get(p), `${p} is as it was`).toBe(was);
	}

	it("the ink file's write fails, then the press again makes the note", async () => {
		const v = vault();
		const save = vi.spyOn(v.store, "saveNow").mockRejectedValueOnce(new Error("the disk refused the write"));
		await refused(v);
		expect(inkFiles(v), "no ink file made").toEqual([KEPT_FILE]);
		expect(save).toHaveBeenCalledTimes(1);
		const made = await v.draw(await v.row(KEPT_FILE)).press(RECOVER_WORDS.newNote);
		expect(made).toMatchObject({ recovered: true });
	});

	it("the kept page changed since the list was opened: nothing is made", async () => {
		const v = vault();
		const screen = v.draw(await v.row(KEPT_FILE));
		v.disk.externalWrite(KEPT_FILE, heldPage(KEPT, tableOf(SLIDES), [...ink, stroke("later", 0, 60)]));
		const before = v.files();
		expect(await screen.press(RECOVER_WORDS.newNote)).toEqual({ recovered: false, reason: FIND_INK_WORDS.changed });
		expect(v.files()).toEqual(before);
	});

	it("the ink file does not read back as written", async () => {
		const v = vault();
		const save = v.store.saveNow.bind(v.store);
		vi.spyOn(v.store, "saveNow").mockImplementation(async (id, page) => {
			await save(id, { ...page, slides: page.slides?.slice(1) });
		});
		await refused(v);
	});

	it("words typed in the new note before its slides are written stay, and no ink is put on it", async () => {
		const v = vault();
		v.afterNoteWrite = (path) => {
			v.afterNoteWrite = () => {};
			v.disk.externalWrite(path, `${v.disk.files.get(path)}typed\n`);
		};
		await refused(v);
		expect([...v.disk.files].filter(([, text]) => text.endsWith("typed\n")), "the typed words").toHaveLength(1);
		expect(inkFiles(v), "no ink file made").toEqual([KEPT_FILE]);
	});

	it("words typed in the new note just as its slides are written stay, and no ink is put on it", async () => {
		const v = vault();
		v.beforeNoteWrite = (path) => {
			const text = v.disk.files.get(path) ?? "";
			if (idLineIn(text) === null) return;
			v.beforeNoteWrite = () => {};
			v.disk.externalWrite(path, `${text}typed\n`);
		};
		await refused(v);
		expect([...v.disk.files].filter(([, text]) => text.endsWith("typed\n")), "the typed words").toHaveLength(1);
		expect(inkFiles(v), "no ink file made").toEqual([KEPT_FILE]);
	});
});

describe("controls", () => {
	it("a presentation row whose note is found has Restore and no New note, and Restore puts its ink back on that note", async () => {
		const ink = [stroke("a", 0, 100), stroke("b", 1, 220)];
		const id = slidesSidecarId("X");
		const copy = `${F}/${id}.conflict-1700000000000.json`;
		const v = new Vault({ "Talk.md": noteText("X", SLIDES), [own]: heldPage(id, tableOf(SLIDES), []), [copy]: heldPage(id, tableOf(SLIDES), ink) });
		const note = v.disk.files.get("Talk.md");
		const screen = v.draw(await v.row(copy));
		expect(screen.labels).toEqual([FIND_INK_WORDS.restore, FIND_INK_WORDS.showFile]);
		expect(await screen.press(FIND_INK_WORDS.restore)).toMatchObject({ replaced: true, pageId: id });
		expect(v.disk.files.get("Talk.md")).toBe(note);
		expect([...v.disk.files.keys()].filter((p) => p.endsWith(".md")), "no note made").toEqual(["Talk.md"]);
		const p = await present(v, "Talk.md", v.freshStore());
		expect(Object.values(p.shown()).flat().map((s) => s.id)).toEqual(["a", "b"]);
		await p.close();
	});

	it("a note's row is as before: New note gives it an empty note with its ink, and reads no other note", async () => {
		const path = `${T}/N-5000.json`;
		const v = new Vault({ "Talk.md": noteText("X", SLIDES), "Page.md": "---\nhandwriting-page-id: N\n---\nWords\n", [path]: pageText("N", ["n1", "n2"]) });
		const screen = v.draw(await v.row(path));
		expect(screen.labels).toEqual([FIND_INK_WORDS.restore, RECOVER_WORDS.newNote, FIND_INK_WORDS.showFile]);
		const made = await screen.press(RECOVER_WORDS.newNote);
		expect(made).toMatchObject({ recovered: true, path: "Page.recover.md" });
		const id = (made as { pageId: string }).pageId;
		expect(v.disk.files.get("Page.recover.md")).toBe(`---\nhandwriting-page-id: ${id}\n---\n`);
		expect((await v.freshStore().load(id))?.data.strokes.map((s) => s.id)).toEqual(["n1", "n2"]);
		expect(v.read).toEqual([]);
	});
});
