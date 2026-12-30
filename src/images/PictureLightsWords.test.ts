import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { EditorState, type ChangeSpec, type TransactionSpec } from "@codemirror/state";
import { attachChromeOf, attachTargetField, setAttachTarget, syncWithoutChrome, type ChromeOverlay } from "../inline/AttachDecoration";
import { AttachFollow } from "../inline/AttachFollow";
import { mapAttachments, resolveAttachments, targetAt, type AttachmentData, type AttachmentRecord } from "../inline/InkAttachments";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage, type ImageData } from "../model/PageData";
import { SelectionModel } from "../objects/SelectionModel";

const TEXT = "Alpha words here\nBravo words here\nCharlie words here\nDelta words here";
const ALPHA = "Alpha words here", BRAVO = "Bravo words here", CHARLIE = "Charlie words here";
type Span = [number, number];
const span = (words: string): Span => [TEXT.indexOf(words), TEXT.indexOf(words) + words.length];
const target = (words: string) => targetAt(TEXT, ...span(words), "range");

const first: ImageData = { id: "imageA", x: 10, y: 10, width: 40, height: 20, z: 0 };
const second: ImageData = { ...first, id: "imageB", y: 60 };
const base = { ref: { x: 0, y: 0 }, layout: { width: 500, font: 16 } };
const pin = (id: string, image: ImageData, words: string): AttachmentData =>
	({ id, opaque: true, raw: { v: 3, id, image: image.id, target: target(words), ...base, probe: { id: image.id, x: image.x, y: image.y } } });
const ride = (image: ImageData, strokeId: string): AttachmentData =>
	({ id: "ride", opaque: true, raw: { v: 3, id: "ride", strokeIds: [strokeId], target: { kind: "image", image: image.id }, ref: { x: image.x, y: image.y } } });
const inkOn = (words: string, strokeId: string): AttachmentRecord =>
	({ v: 1, id: "letter", strokeIds: [strokeId], target: target(words), ...base, probe: { id: strokeId, x: 200, y: 40 } });
function stroke(id: string): InkStroke {
	const points = [{ x: 200, y: 40, pressure: 0.5, t: 0 }, { x: 220, y: 40, pressure: 0.5, t: 1 }];
	return { id, tool: "pen", color: "#112233", width: 1, points, bbox: computeBBox(points, 1), createdAt: 1 };
}

let sequence = 0;
let save: { mock: { calls: unknown[][] } };
beforeEach(() => { save = vi.spyOn(inlineInk, "save").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

function note(list: AttachmentData[], images: readonly ImageData[] = [first], strokes: InkStroke[] = []) {
	const path = `picture-light-${sequence++}.md`, rec = inlineInk.record(path);
	rec.images = images.map((i) => ({ ...i }));
	inlineInk.applyAddLive(path, strokes);
	rec.attachments = list;
	const page = () => serializePage({ ...emptyPage("page"), images: [...inlineInk.images(path)], attachments: [...inlineInk.attachments(path)], strokes: [...inlineInk.strokes(path)] });
	return { path, rec, page };
}

function pane({ path, rec }: ReturnType<typeof note>, zoom = 1, cssScale = 1) {
	const follow = new AttachFollow(), selection = new SelectionModel(), sent: TransactionSpec[] = [];
	let state = EditorState.create({ doc: TEXT, extensions: [attachTargetField] });
	const o = {
		filePath: () => path, selection, cssScale,
		lineAnchors: { follow, shownOne: (s: InkStroke) => follow.shown(s) ?? s, freeFor: () => ({ members: new Map() }) },
		view: { dom: { isConnected: true }, dispatch: (spec: TransactionSpec) => { sent.push(spec); state = state.update(spec).state; } },
		camera: { snapshot: { x: 0, y: 0, zoom } }, damage: { addRect: () => {} },
		refreshStrip: () => {}, scheduleRepaint: () => {},
	} as unknown as ChromeOverlay;
	const redraw = async () => {
		const list = inlineInk.attachments(path), strokes = inlineInk.strokes(path), gen = inlineInk.generation(path);
		if (selection.isEmpty) syncWithoutChrome(o, list, strokes, gen);
		else attachChromeOf(o, list, strokes, gen);
		await Promise.resolve();
	};
	const pick = async (images: readonly ImageData[], strokes: readonly string[] = []) => {
		selection.selectExactly(strokes, images.map((i) => i.id));
		await redraw();
		return lit();
	};
	const lit = () => {
		const out: Span[] = [];
		for (const c = state.field(attachTargetField).iter(); c.value; c.next()) out.push([c.from, c.to]);
		return out;
	};
	const edit = (changes: ChangeSpec, search: boolean) => {
		const tr = state.update({ changes });
		state = tr.state;
		const mapped = mapAttachments([...inlineInk.attachments(path)], tr.changes);
		const found = search ? resolveAttachments(mapped, state.doc.toString()) : null;
		rec.attachments = found?.list ?? mapped;
		follow.setList(rec.attachments, found?.status);
	};
	return { follow, sent, redraw, pick, lit, edit, text: () => state.doc.toString() };
}

function untouched(n: ReturnType<typeof note>, page: string, ...panes: ReturnType<typeof pane>[]) {
	expect(n.page(), "the saved page").toBe(page);
	expect(save.mock.calls, "saves asked").toEqual([]);
	for (const p of panes) {
		expect(p.text(), "the note's text").toBe(TEXT);
		for (const spec of p.sent) {
			expect(Object.keys(spec), "only an effect").toEqual(["effects"]);
			expect([spec.effects].flat().every((e) => e!.is(setAttachTarget)), "only the mark").toBe(true);
		}
	}
}

it("a picked picture lights the words it is attached to, and they go dark when the pick ends", async () => {
	const n = note([pin("pinA", first, BRAVO)]), p = pane(n), page = n.page();
	expect(await p.pick([first])).toEqual([span(BRAVO)]);
	await p.redraw();
	expect(p.sent, "the same words are sent once").toHaveLength(1);
	expect(await p.pick([])).toEqual([]);
	untouched(n, page, p);
});

it("two pictures on two lines: only the picked one's words light, and both with both picked", async () => {
	const n = note([pin("pinA", first, ALPHA), pin("pinB", second, CHARLIE)], [first, second]), p = pane(n), page = n.page();
	expect(await p.pick([first])).toEqual([span(ALPHA)]);
	expect(await p.pick([second])).toEqual([span(CHARLIE)]);
	expect(await p.pick([second, first])).toEqual([span(ALPHA), span(CHARLIE)]);
	expect(await p.pick([])).toEqual([]);
	untouched(n, page, p);
});

for (const [where, x] of [["left of the text", -340], ["right of the text", 900]] as const) for (const zoom of [0.5, 1, 2]) {
	it(`a picture ${where} lights its words at ${zoom * 100} %`, async () => {
		const image = { ...first, x }, n = note([pin("pinA", image, BRAVO), inkOn(ALPHA, "s")], [image], [stroke("s")]), page = n.page();
		for (const p of [pane(n, zoom), pane(n, 1, zoom)]) {
			expect(await p.pick([image])).toEqual([span(BRAVO)]);
			expect(await p.pick([image], ["s"]), "with ink").toEqual([span(ALPHA), span(BRAVO)]);
			expect(await p.pick([])).toEqual([]);
			untouched(n, page, p);
		}
	});
}

for (const [how, insert, search] of [["cut out of the note", "", false], ["cut and looked for again", "", true], ["written over with others", "Something else", true]] as const) {
	it("a picture whose words are gone lights nothing: " + how, async () => {
		const n = note([pin("pinA", first, BRAVO)]), p = pane(n), [from, to] = span(BRAVO);
		expect(await p.pick([first]), "premise: lit while the words stand").toEqual([span(BRAVO)]);
		p.edit({ from, to, insert }, search);
		expect(p.follow.followsText("pinA"), "premise: the words are gone").toBe(false);
		const page = n.page();
		await p.redraw();
		expect(p.lit()).toEqual([]);
		await p.pick([]);
		expect(await p.pick([first]), "picked again").toEqual([]);
		expect(n.page(), "the saved page").toBe(page);
		expect(save.mock.calls).toEqual([]);
	});
}

it("text typed above moves the light with the words", async () => {
	const n = note([pin("pinA", first, BRAVO)]), p = pane(n), [from, to] = span(BRAVO);
	await p.pick([first]);
	p.edit({ from: 0, insert: "New\n" }, false);
	await p.redraw();
	expect(p.lit()).toEqual([[from + 4, to + 4]]);
});

it("a picture and ink on other words picked together light both", async () => {
	for (const turned of [false, true]) {
		const list = [pin("pinA", first, BRAVO), inkOn(ALPHA, "s")];
		const n = note(turned ? list.reverse() : list, [first], [stroke("s")]), p = pane(n), page = n.page();
		expect(await p.pick([first], ["s"])).toEqual([span(ALPHA), span(BRAVO)]);
		expect(await p.pick([first]), "the ink let go").toEqual([span(BRAVO)]);
		expect(await p.pick([], ["s"]), "the picture let go").toEqual([span(ALPHA)]);
		untouched(n, page, p);
	}
});

it("a picture picked with the ink that sits on it lights its words, whichever of the two was saved first", async () => {
	for (const turned of [false, true]) {
		const list = [pin("pinA", first, BRAVO), ride(first, "s")];
		const n = note(turned ? list.reverse() : list, [first], [stroke("s")]), p = pane(n), page = n.page();
		expect(await p.pick([first], ["s"]), turned ? "ink first" : "picture first").toEqual([span(BRAVO)]);
		untouched(n, page, p);
	}
});

it("two panes of one note: each lights its own pick and lets it go alone", async () => {
	const n = note([pin("pinA", first, ALPHA), pin("pinB", second, CHARLIE)], [first, second]), left = pane(n), right = pane(n), page = n.page();
	await right.redraw();
	expect(await left.pick([first])).toEqual([span(ALPHA)]);
	expect(right.lit(), "nothing is picked in the other pane").toEqual([]);
	expect(await right.pick([second])).toEqual([span(CHARLIE)]);
	expect(await left.pick([])).toEqual([]);
	expect(right.lit()).toEqual([span(CHARLIE)]);
	untouched(n, page, left, right);
});

it("a picture attached to nothing lights nothing, alone, beside an attached one, and after a Detach", async () => {
	const n = note([pin("pinA", first, ALPHA)], [first, second]), p = pane(n), page = n.page();
	expect(await p.pick([second])).toEqual([]);
	expect(await p.pick([first, second])).toEqual([span(ALPHA)]);
	untouched(n, page, p);
	n.rec.attachments = [];
	await p.redraw();
	expect(p.lit(), "detached, still picked").toEqual([]);
});

it("ink alone lights what it did before: its own words, and nothing for ink on a picture", async () => {
	const n = note([ride(first, "on"), pin("pinA", first, BRAVO), inkOn(ALPHA, "s")], [first], [stroke("s"), stroke("on")]), p = pane(n), page = n.page();
	expect(await p.pick([], ["s"])).toEqual([span(ALPHA)]);
	expect(await p.pick([], ["on"])).toEqual([]);
	untouched(n, page, p);
});
