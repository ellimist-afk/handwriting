/** A deck is not filed under a note on the slide count alone: the real controller over a real PageStore on FakeAdapter. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore, newPageWriter } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import {
	activeSlidesActions,
	setSlidesInk,
	settleSlidesInk,
	slidesSidecarId,
	type SlidesDeck,
	type SlidesInkHost,
} from "./SlidesInkSurface";
import { normaliseSectionText, noteMatchKind, noteMatchesDeck, pageOfSlide, renderedNoteText, sectionHashes, splitSlideSections } from "./SlidesSections";

const NOW = 5_000_000;
const fileOf = (id: string): string => `.handwriting/${id}.json`;

const NOTES: Record<string, { source: string; id: string | null }> = {
	"A.md": { source: "Alpha words here\n\n---\n\nBeta words here", id: "a-id" },
	"B.md": { source: "![[one.png]]\n\n---\n\n![[two.png]]", id: null },
	"B2.md": { source: "![[one.png]]\n\n---\n\n![[two.png]]", id: "b-id" },
	"C.md": { source: "![[cat.png]]\n\n---\n\n![[dog.png]]", id: "c-id" },
	"D.md": { source: "Delta one\n\n---\n\nDelta two", id: "d-id" },
	"E.md": { source: "![](Screenshot%20(3).png)\n\n---\n\n![[two.png]]", id: "e-id" },
	"F.md": { source: "![[fig.png]]\n\n---\n\n![[fig2.png]]", id: "f-id" },
	"M.md": { source: "![[one.png]]\n&emsp;&emsp;\n\n---\n\n![[two.png]]\n<br>", id: "m-id" },
	"N.md": { source: "![[one.png]]\n&nbsp;\n\n---\n\n![[two.png]]", id: "n-id" },
	"P.md": { source: "![[one.png]]\n\n---\n\n![[two.png]]\n&checkmark;", id: "p-id" },
	"Q.md": { source: "![[one.png]]\n\n---\n\n![[two.png]]\n&checkmark; done", id: "q-id" },
	"T.md": { source: "Title words only\n\n---\n\n![[two.png]]", id: "t-id" },
};
const PICTURES = ["", ""];
/** Slide 2 shows the check mark its symbol code stands for, and no letters. */
const CHECKED = ["", "✓"];
const OTHER_NOTE = "Handwriting: ink on this presentation is not shown or saved. Another open note has the same number of picture-only slides. Close that note, then close and reopen the presentation.";
const symbolCode = (slide: number, code: string): string =>
	`Handwriting: ink on this presentation is not shown or saved. Slide ${slide} in the note has the symbol code ${code}. Close the presentation, replace the code with the symbol itself, then reopen the presentation.`;
const sidecarOf = (path: string): string => slidesSidecarId(NOTES[path]!.id!);

function storedStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 40, pressure: 0.5, t: 0 }, { x: 80, y: 70, pressure: 0.5, t: 10 },
		{ x: 120, y: 100, pressure: 0.5, t: 20 }];
	return { id, page: pageOfSlide(0), tool: "pen", color: "#123456", width: 2, points, bbox: computeBBox(points, 2),
		createdAt: 1000, widthMode: "uniform", pressureProfile: "exp7", pressureSensitivity: "on" };
}

/** A note's saved Slides ink: one stroke on slide 0, under that note's own section hashes. */
function storedPage(path: string, strokeId: string): PageData {
	const id = sidecarOf(path);
	return { ...emptyPage(id), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 },
		slides: sectionHashes(NOTES[path]!.source).map((hash, index) => ({ index, hash })),
		strokes: [storedStroke(strokeId)] };
}

type Opened = { deck: SlidesDeck; reveal: FakeEl };

function makeRig(candidates: string[], files: Record<string, PageData>) {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	for (const [id, page] of Object.entries(files)) fake.externalWrite(fileOf(id), serializePage(page));
	const store = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => NOW);
	const writer = newPageWriter("slides");
	const doc = new FakeDoc();
	const scans: Array<() => void> = [];
	vi.stubGlobal("MutationObserver", class {
		constructor(cb: () => void) { scans.push(cb); }
		observe(): void {}
		disconnect(): void {}
	});
	vi.stubGlobal("activeDocument", doc);
	const state = { reads: [] as string[], loads: [] as string[], claims: [] as string[], notices: [] as string[],
		scheduled: [] as string[], pageIdThrows: 0, readThrows: new Set<string>() };
	const host: SlidesInkHost = {
		documents: () => [doc as unknown as Document],
		candidatePaths: () => candidates,
		activeFilePath: () => candidates[0] ?? null,
		readSource: async (path) => {
			state.reads.push(path);
			if (state.readThrows.has(path)) throw Object.assign(new Error(`EIO: ${path}`), { code: "EIO" });
			return NOTES[path]?.source ?? null;
		},
		readPageId: (path) => {
			if (state.pageIdThrows > 0) { state.pageIdThrows--; throw new Error("page id read failed"); }
			return NOTES[path]?.id ?? null;
		},
		claimId: async (path, proposed) => { state.claims.push(path); return { pageId: NOTES[path]?.id ?? proposed }; },
		newPageId: () => "new-id",
		loadSidecar: (id) => { state.loads.push(id); return store.load(id); },
		scheduleSidecar: (id, page) => { state.scheduled.push(id); store.schedule(id, page, writer); },
		hasQueuedSidecar: (id) => store.hasQueuedWrite(id),
		saveSidecarNow: async (id, page) => { state.scheduled.push(id); await store.saveNow(id, page, writer); },
		nib: () => ({ tool: "pen", color: "#123456", width: 2 }),
		eraserRadiusPx: () => 12,
		eraseWholeStrokes: () => true,
		notify: (message) => void state.notices.push(message),
		buildId: "slides-count-alone",
	};
	setSlidesInk(true, host);
	let time = 0;
	const pointer = (reveal: FakeEl, type: string, x: number, y: number, buttons: number): void => {
		reveal.dispatch({ type, pointerId: 1, pointerType: "pen", isPrimary: true, buttons, button: 0,
			clientX: x, clientY: y, pressure: 0.5, timeStamp: (time += 20),
			preventDefault: () => undefined, stopPropagation: () => undefined });
	};
	const rig = {
		fake, state, candidates,
		/** Open the presentation showing `sections` (slide text as rendered), slide 0 on screen. */
		async open(sections: string[]): Promise<Opened> {
			const container = new FakeEl("div", doc);
			const reveal = new FakeEl("div", doc);
			const slides = new FakeEl("div", doc);
			reveal.rect = { left: 0, top: 0, width: 1000, height: 800 };
			reveal.clientWidth = 1000; reveal.clientHeight = 800;
			slides.rect = { left: 20, top: 25, width: 480, height: 350 };
			slides.clientWidth = 960; slides.clientHeight = 700;
			sections.forEach((text, i) => {
				const section = new FakeEl("section", doc);
				section.textContent = text;
				if (i === 0) section.classes.add("present");
				slides.children.push(section);
			});
			(container as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => s === ".reveal" ? reveal : null;
			(reveal as unknown as { querySelector: (s: string) => FakeEl | null }).querySelector = (s) => s === ".slides" ? slides : null;
			doc.container = container;
			for (const scan of scans) scan();
			const deck = activeSlidesActions(doc as unknown as Document) as unknown as SlidesDeck | null;
			expect(deck, "the scan built a live deck").not.toBeNull();
			await rig.settle();
			doc.flushFrames();
			return { deck: deck!, reveal };
		},
		/** One whole pen stroke away from the stored stroke. */
		draw(o: Opened): void {
			pointer(o.reveal, "pointerdown", 200, 200, 1);
			pointer(o.reveal, "pointermove", 250, 250, 1);
			pointer(o.reveal, "pointermove", 300, 300, 1);
			pointer(o.reveal, "pointerup", 300, 300, 0);
			doc.flushFrames();
		},
		/** The eraser end dragged across the stored stroke's screen box, then lifted. */
		erase(o: Opened): void {
			pointer(o.reveal, "pointerdown", 40, 45, 32);
			pointer(o.reveal, "pointermove", 60, 60, 32);
			pointer(o.reveal, "pointermove", 80, 75, 32);
			pointer(o.reveal, "pointerup", 80, 75, 0);
			doc.flushFrames();
		},
		ids(o: Opened): string[] {
			return [...o.deck.strokes.values()].flat().map((s) => s.id);
		},
		async settle(): Promise<void> {
			for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0);
		},
		/** Every queued save written, then the deck's files as bytes. */
		async flush(o: Opened): Promise<void> {
			await rig.settle();
			await vi.advanceTimersByTimeAsync(5_000);
			o.deck.dispose();
			await rig.settle();
			await store.flush();
		},
		bytes: (id: string): string | undefined => fake.files.get(fileOf(id)),
		fileIds(id: string): string[] | null {
			const bytes = fake.files.get(fileOf(id));
			return bytes === undefined ? null : parsePage(bytes, id).data.strokes.map((s) => s.id);
		},
	};
	return rig;
}

const pathOf = (o: Opened): string | null => (o.deck as unknown as { path: string | null }).path;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	vi.stubGlobal("window", globalThis);
	vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

afterEach(async () => {
	setSlidesInk(false);
	for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0);
	expect(await settleSlidesInk(), "no drain survives the cell").toBe(true);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("the note check when no section is counted", () => {
	it("R1 match cell: a note with words does not pass a deck whose slides show none", () => {
		expect(noteMatchesDeck(["Alpha words", "Beta words"], PICTURES)).toBe(false);
	});

	it("one section with words and nothing counted does not pass", () => {
		expect(noteMatchesDeck(["![[a.png]]", "Beta words"], PICTURES)).toBe(false);
	});

	it("a picture note still passes a picture deck on the count", () => {
		expect(noteMatchesDeck([NOTES["B.md"]!.source.split("\n\n---\n\n")[0]!, "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("a counted section still decides as before", () => {
		expect(noteMatchesDeck(["Alpha words", "Beta words"], ["Alpha words", ""])).toBe(true);
	});
});

describe("picture forms that show no text on the slide", () => {
	it("a picture whose file name has brackets passes a picture deck on the count", () => {
		expect(noteMatchesDeck(["![](Screenshot%20(3).png)", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("a reference picture with its definition passes a picture deck on the count", () => {
		expect(noteMatchesDeck(["![cat][pic]\n\n[pic]: cat.png", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("a link definition under a picture adds no words", () => {
		expect(noteMatchesDeck(["![[one.png]]\n\n[site]: https://example.com", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("control, an HTML picture tag still passes", () => {
		expect(noteMatchesDeck(['<img src="a.png">', "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("control, an embed with a caption still passes", () => {
		expect(noteMatchesDeck(["![[one.png|A caption here]]", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("control, a Markdown picture with alt text still passes", () => {
		expect(noteMatchesDeck(["![A photo of the cat](cat.png)", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("control, an empty section still passes", () => {
		expect(noteMatchesDeck(["", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("text the slide would show still refuses: a sentence after a label, a reference with no definition", () => {
		for (const form of ["[Note]: this is a sentence", "![cat][pic]", "![cat][pic]\n\n[other]: cat.png"]) {
			expect(noteMatchesDeck([form, "![[two.png]]"], PICTURES), form).toBe(false);
		}
	});

	it("a bracketed picture file name: the picture deck's own note is taken and the stroke saved", async () => {
		const r = makeRig(["E.md"], {});
		const o = await r.open(PICTURES);
		r.draw(o);
		await r.flush(o);
		expect(r.state.notices).toEqual([]);
		expect(r.fileIds(sidecarOf("E.md")), "the stroke is saved under E").toHaveLength(1);
	});
});

describe("a picture deck with another note first in the list", () => {
	it("R1 erase cell: an erase on the picture deck leaves A's Slides ink file byte-same", async () => {
		const r = makeRig(["A.md", "B.md"], { [sidecarOf("A.md")]: storedPage("A.md", "a-ink") });
		const before = r.bytes(sidecarOf("A.md"));
		const o = await r.open(PICTURES);
		r.erase(o);
		await r.flush(o);
		expect(r.state.loads, "A's ink is not loaded on the deck").not.toContain(sidecarOf("A.md"));
		expect(r.fileIds(sidecarOf("A.md")), "A's file still holds its stroke").toEqual(["a-ink"]);
		expect(r.bytes(sidecarOf("A.md")), "A's file is byte-same").toBe(before);
		expect(r.state.claims, "A's note is not claimed").not.toContain("A.md");
	});

	it("Clear on this slide on the picture deck leaves A's Slides ink file byte-same", async () => {
		const r = makeRig(["A.md", "B.md"], { [sidecarOf("A.md")]: storedPage("A.md", "a-ink") });
		const before = r.bytes(sidecarOf("A.md"));
		const o = await r.open(PICTURES);
		o.deck.run("clear-current");
		await r.flush(o);
		expect(r.bytes(sidecarOf("A.md")), "A's file is byte-same").toBe(before);
	});

	it("premise: the same erase on A's own deck takes A's stroke out of A's file", async () => {
		const r = makeRig(["A.md"], { [sidecarOf("A.md")]: storedPage("A.md", "a-ink") });
		const o = await r.open(["Alpha words here", "Beta words here"]);
		expect(r.ids(o), "A's stroke is shown on A's deck").toEqual(["a-ink"]);
		r.erase(o);
		expect(r.ids(o), "the erase took it off the deck").toEqual([]);
		await r.flush(o);
		expect(r.fileIds(sidecarOf("A.md")), "the erase was saved to A's file").toEqual([]);
	});

	it("A alone in the list: memory only with the shipped words, A's files byte-same", async () => {
		const r = makeRig(["A.md"], { [sidecarOf("A.md")]: storedPage("A.md", "a-ink") });
		const before = r.bytes(sidecarOf("A.md"));
		const o = await r.open(PICTURES);
		r.draw(o);
		await r.flush(o);
		expect(r.state.loads).toEqual([]);
		expect(r.state.claims).toEqual([]);
		expect(r.state.scheduled).toEqual([]);
		expect(r.bytes(sidecarOf("A.md"))).toBe(before);
		expect(r.state.notices.join("\n")).toContain("(the note does not match the deck)");
	});
});

describe("which candidate a deck takes", () => {
	it("a picture deck alone with its own note saves to that note", async () => {
		const r = makeRig(["B2.md"], {});
		const o = await r.open(PICTURES);
		r.draw(o);
		await r.flush(o);
		expect(r.state.notices).toEqual([]);
		expect(r.fileIds(sidecarOf("B2.md")), "the stroke is saved under B2").toHaveLength(1);
	});

	it("two notes that pass on the count alone: neither is taken, the other-note notice, C byte-same", async () => {
		const r = makeRig(["C.md", "B.md"], { [sidecarOf("C.md")]: storedPage("C.md", "c-ink") });
		const before = r.bytes(sidecarOf("C.md"));
		const o = await r.open(PICTURES);
		expect(r.ids(o), "C's ink is not shown").toEqual([]);
		r.draw(o);
		await r.flush(o);
		expect(r.state.loads).toEqual([]);
		expect(r.state.claims).toEqual([]);
		expect(r.state.scheduled).toEqual([]);
		expect(r.bytes(sidecarOf("C.md"))).toBe(before);
		expect(r.state.notices.join("\n")).toContain(OTHER_NOTE);
	});

	it("a note that passes on counted letters is taken before a count-only note ahead of it", async () => {
		const r = makeRig(["C.md", "D.md"], { [sidecarOf("C.md")]: storedPage("C.md", "c-ink") });
		const before = r.bytes(sidecarOf("C.md"));
		const o = await r.open(["Delta one", "Delta two"]);
		expect(r.state.loads).toEqual([sidecarOf("D.md")]);
		r.draw(o);
		await r.flush(o);
		expect(r.fileIds(sidecarOf("D.md")), "the stroke is saved under D").toHaveLength(1);
		expect(r.bytes(sidecarOf("C.md"))).toBe(before);
		expect(r.state.notices).toEqual([]);
	});
});

describe("words on the first slide only, and a retried load", () => {
	it("words in the first section only do not pass a picture deck", () => {
		expect(noteMatchesDeck([NOTES["T.md"]!.source.split("\n\n---\n\n")[0]!, "![[two.png]]"], PICTURES)).toBe(false);
	});

	it("first-section words: an erase on the picture deck leaves T's file byte-same", async () => {
		const r = makeRig(["T.md"], { [sidecarOf("T.md")]: storedPage("T.md", "t-ink") });
		const before = r.bytes(sidecarOf("T.md"));
		const o = await r.open(PICTURES);
		expect(r.ids(o), "T's ink is not shown").toEqual([]);
		r.erase(o);
		await r.flush(o);
		expect(r.state.loads, "T's ink is not loaded").not.toContain(sidecarOf("T.md"));
		expect(r.bytes(sidecarOf("T.md")), "T's file is byte-same").toBe(before);
	});

	it("retry premise: a first load that throws after B2 resolved is retried by a stroke and saves to B2", async () => {
		const r = makeRig(["B2.md"], { [sidecarOf("B2.md")]: storedPage("B2.md", "b-ink") });
		r.state.pageIdThrows = 1;
		const o = await r.open(PICTURES);
		expect(pathOf(o), "the failed first load kept B2 as its path").toBe("B2.md");
		expect(r.state.loads, "nothing loaded on the failed first load").toEqual([]);
		r.draw(o);
		await r.flush(o);
		expect(r.state.loads, "the retry loaded B2").toEqual([sidecarOf("B2.md")]);
		expect(r.fileIds(sidecarOf("B2.md")), "B2 holds its stroke and the new one").toHaveLength(2);
	});

	it("a retried load where two notes pass on the count alone takes neither, B2 and C byte-same", async () => {
		const r = makeRig(["B2.md"], {
			[sidecarOf("B2.md")]: storedPage("B2.md", "b-ink"),
			[sidecarOf("C.md")]: storedPage("C.md", "c-ink"),
		});
		r.state.pageIdThrows = 1;
		const o = await r.open(PICTURES);
		expect(pathOf(o), "the failed first load kept B2 as its path").toBe("B2.md");
		const b2 = r.bytes(sidecarOf("B2.md"));
		const c = r.bytes(sidecarOf("C.md"));
		r.candidates.push("C.md");
		r.draw(o);
		await r.flush(o);
		expect(r.state.loads, "no sidecar loaded on the retry").toEqual([]);
		expect(r.state.claims, "no claim").toEqual([]);
		expect(r.state.scheduled, "no save scheduled").toEqual([]);
		expect(r.bytes(sidecarOf("B2.md")), "B2's file is byte-same").toBe(b2);
		expect(r.bytes(sidecarOf("C.md")), "C's file is byte-same").toBe(c);
		expect(r.state.notices.join("\n")).toContain(OTHER_NOTE);
	});
});

describe("a candidate whose read throws", () => {
	it("R1 read cell: the deck's own note cannot be read, so C is not taken on the count alone; C byte-same, the shipped words", async () => {
		const r = makeRig(["B2.md", "C.md"], { [sidecarOf("C.md")]: storedPage("C.md", "c-ink") });
		r.state.readThrows.add("B2.md");
		const before = r.bytes(sidecarOf("C.md"));
		const o = await r.open(PICTURES);
		expect(r.ids(o), "C's ink is not shown").toEqual([]);
		r.erase(o);
		await r.flush(o);
		expect(r.state.loads).toEqual([]);
		expect(r.state.claims).toEqual([]);
		expect(r.state.scheduled).toEqual([]);
		expect(r.bytes(sidecarOf("C.md")), "C's file is byte-same").toBe(before);
		expect(r.state.notices.join("\n")).toContain("(the note it belongs to could not be identified)");
	});

	it("a thrown read beside a note that passes on counted letters still saves to that note", async () => {
		const r = makeRig(["B2.md", "D.md"], {});
		r.state.readThrows.add("B2.md");
		const o = await r.open(["Delta one", "Delta two"]);
		expect(r.state.loads).toEqual([sidecarOf("D.md")]);
		r.draw(o);
		await r.flush(o);
		expect(r.fileIds(sidecarOf("D.md")), "the stroke is saved under D").toHaveLength(1);
		expect(r.state.notices).toEqual([]);
	});

	it("a candidate that reads as no note is still no candidate: the picture note alone is taken and saves", async () => {
		const r = makeRig(["X.md", "B2.md"], {});
		const o = await r.open(PICTURES);
		r.draw(o);
		await r.flush(o);
		expect(r.state.reads, "X was read and came back as no note").toContain("X.md");
		expect(r.state.notices).toEqual([]);
		expect(r.fileIds(sidecarOf("B2.md")), "the stroke is saved under B2").toHaveLength(1);
	});

	for (const order of [["C.md", "U.md", "D.md"], ["U.md", "C.md", "D.md"]]) {
		it(`a count-only note, an unread note and a letters note (${order.join(", ")}): the letters note is taken, C byte-same`, async () => {
			const r = makeRig(order, { [sidecarOf("C.md")]: storedPage("C.md", "c-ink") });
			r.state.readThrows.add("U.md");
			const before = r.bytes(sidecarOf("C.md"));
			const o = await r.open(["Delta one", "Delta two"]);
			expect(r.state.loads).toEqual([sidecarOf("D.md")]);
			r.draw(o);
			await r.flush(o);
			expect(r.fileIds(sidecarOf("D.md")), "the stroke is saved under D").toHaveLength(1);
			expect(r.bytes(sidecarOf("C.md")), "C's file is byte-same").toBe(before);
			expect(r.state.notices).toEqual([]);
		});
	}
});

describe("more than one count-only note beside a letters note", () => {
	it("two count-only notes ahead of the letters note: the letters note is taken, both others byte-same", async () => {
		const r = makeRig(["C.md", "F.md", "D.md"], {
			[sidecarOf("C.md")]: storedPage("C.md", "c-ink"),
			[sidecarOf("F.md")]: storedPage("F.md", "f-ink"),
		});
		const c = r.bytes(sidecarOf("C.md"));
		const f = r.bytes(sidecarOf("F.md"));
		const o = await r.open(["Delta one", "Delta two"]);
		expect(r.state.loads).toEqual([sidecarOf("D.md")]);
		r.draw(o);
		await r.flush(o);
		expect(r.fileIds(sidecarOf("D.md")), "the stroke is saved under D").toHaveLength(1);
		expect(r.bytes(sidecarOf("C.md")), "C's file is byte-same").toBe(c);
		expect(r.bytes(sidecarOf("F.md")), "F's file is byte-same").toBe(f);
		expect(r.state.notices).toEqual([]);
	});
});

describe("a reference picture's label", () => {
	it("matches its definition with case and inner spaces folded", () => {
		expect(noteMatchesDeck(["![Cat][My  Pic]\n\n[my pic]: cat.png", "![[two.png]]"], PICTURES)).toBe(true);
	});

	it("a collapsed reference and a shortcut reference with their definition pass", () => {
		expect(noteMatchesDeck(["![cat][]\n\n[cat]: cat.png", "![[two.png]]"], PICTURES), "collapsed").toBe(true);
		expect(noteMatchesDeck(["![Cat]\n\n[cat]: cat.png", "![[two.png]]"], PICTURES), "shortcut").toBe(true);
	});
});

describe("a character reference on a picture slide", () => {
	const alone = (text: string): boolean => noteMatchesDeck([`![[one.png]]\n${text}`, "![[two.png]]"], PICTURES);

	it("a space reference beside a picture adds no words: the picture note passes on the count", () => {
		expect(noteMatchesDeck(["![[one.png]]\n&nbsp;", "![[two.png]]"], ["\u00a0", ""])).toBe(true);
		for (const form of ["&nbsp;", "&emsp;&emsp;", "&ensp;", "&thinsp;", "&zwnj;", "&NewLine;", "&#160;", "&#xA0;", "&#Xa0;"]) {
			expect(alone(form), form).toBe(true);
		}
	});

	it("a reference for a mark that is no letter or number adds no words", () => {
		for (const form of ["&amp;", "&lt;&gt;", "&mdash;", "&hellip;", "&rarr;", "&copy;", "&apos;", "&#8212;"]) {
			expect(alone(form), form).toBe(true);
		}
	});

	it("a number that is no character adds no words and does not throw", () => {
		for (const form of ["&#0;", "&#1;", "&#9999999;", "&#x110000;", "&#xD800;"]) expect(alone(form), form).toBe(true);
	});

	it("a reference for a letter or a number is words the slide shows: a picture deck refuses the note", () => {
		for (const form of ["&eacute;", "&Alpha;", "&szlig;", "&frac12;", "&#233;", "&#x41;"]) expect(alone(form), form).toBe(false);
	});

	it("a name that is not in the list, and a number too long, stay as typed", () => {
		for (const form of ["&hello;", "&constructor;", "&#12345678;", "&#x1234567;"]) expect(alone(form), form).toBe(false);
	});

	it("a reference is read once: &amp;nbsp; shows the letters nbsp", () => {
		expect(alone("&amp;nbsp;")).toBe(false);
	});

	it("a reference inside code stays as typed", () => {
		expect(alone("`&nbsp;`")).toBe(false);
	});

	it("a reference never makes a tag: &lt;b&gt; shows its letter", () => {
		expect(alone("&lt;b&gt;")).toBe(false);
	});

	it("a control number never reads as a marker: &#1;0&#1; keeps its 0", () => {
		expect(alone("&#1;0&#1;")).toBe(false);
	});

	it("a reference inside words reads as its character", () => {
		expect(normaliseSectionText(renderedNoteText("Caf&eacute; &amp; cr&#232;me &#x62;r&ucirc;l&eacute;e")))
			.toBe("caf\u00e9cr\u00e8mebr\u00fbl\u00e9e");
		expect(noteMatchKind(["Caf&eacute; au lait", "Second slide"], ["Caf\u00e9 au lait", "Second slide"])).toBe("letters");
	});

	it("a picture deck alone with its own note that spaces a slide with &nbsp; saves to that note", async () => {
		const r = makeRig(["N.md"], {});
		const o = await r.open(["\u00a0", ""]);
		r.draw(o);
		await r.flush(o);
		expect(r.state.notices).toEqual([]);
		expect(r.fileIds(sidecarOf("N.md")), "the stroke is saved under N").toHaveLength(1);
	});

	it("a picture deck alone with its own note that has &emsp; and a line break tag saves to that note", async () => {
		const r = makeRig(["M.md"], {});
		const o = await r.open(["\u2003\u2003", ""]);
		r.draw(o);
		await r.flush(o);
		expect(r.state.notices).toEqual([]);
		expect(r.fileIds(sidecarOf("M.md")), "the stroke is saved under M").toHaveLength(1);
	});
});

describe("the notice says what to do", () => {
	it("two open notes with the deck's picture-only slide count: the notice says to close the other note", async () => {
		const r = makeRig(["C.md", "B.md"], {});
		const o = await r.open(PICTURES);
		r.draw(o);
		await r.flush(o);
		expect(r.state.scheduled, "nothing saved").toEqual([]);
		expect(r.state.notices).toEqual([OTHER_NOTE]);
	});

	it("the one note with the deck's slide count misses only on a symbol code: the notice names the slide and the code, and the note with the symbol itself matches", async () => {
		const r = makeRig(["P.md"], {});
		const o = await r.open(CHECKED);
		r.draw(o);
		await r.flush(o);
		expect(r.state.loads, "nothing loaded").toEqual([]);
		expect(r.state.claims, "nothing claimed").toEqual([]);
		expect(r.state.scheduled, "nothing saved").toEqual([]);
		expect(r.state.notices).toEqual([symbolCode(2, "&checkmark;")]);
		const sections = splitSlideSections(NOTES["P.md"]!.source);
		expect(noteMatchKind(sections, CHECKED), "premise: the code alone keeps the note from the deck").toBeNull();
		expect(noteMatchKind(sections.map((s) => s.replace("&checkmark;", "✓")), CHECKED), "the code swapped for its symbol: the deck matches").toBe("count");
	});

	it("control, a symbol code beside other words the slide does not show: the shipped words", async () => {
		const r = makeRig(["Q.md"], {});
		const o = await r.open(CHECKED);
		r.draw(o);
		await r.flush(o);
		expect(r.state.scheduled, "nothing saved").toEqual([]);
		expect(r.state.notices).toEqual(["Handwriting: ink on this presentation is not being saved (the note does not match the deck). Close and reopen the presentation."]);
	});
});
