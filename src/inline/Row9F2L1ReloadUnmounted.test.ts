/**
 * An overlay the plugin never mounted (a section pop-up's
 * editor) resolves no attached groups when the note's ink file is read again from outside: no write to the session's list,
 * no follow list set, no follow measure asked. A mounted pane on the whole text, with the pop-up made after it, keeps the
 * file's groups in the session's list, in its own follow list and in the next save. Rig as
 * Row9F2L1PopupReread.test.ts: the real constructor (the real mount refuses the pop-up), the real reread fan-out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { editorInfoField } from "obsidian";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { instances } from "./InkOverlayRegistry";
import { notifyInkReread } from "./InkEvents";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const NOTE = "row9-f2-l1-reload-unmounted.md";
const PAGE_ID = "row9-f2-l1-reload-unmounted-id";
const FONT_REF = 16;
const LINE_PX = 24;
const noop = (): void => undefined;

const NOTE_TEXT = [
	"# Top",
	"The outside word sits on this line, well above the section heading.",
	"A filler line before the section begins.",
	"## Heading",
	"Section text runs on here so the inside word has its whole context in the section, before it and after it.",
	"Section line two.",
	"Section line three.",
	"## Later",
	"Closing line of the note.",
].join("\n");
const SECTION_STRING = NOTE_TEXT.slice(NOTE_TEXT.indexOf("Section text runs"), NOTE_TEXT.indexOf("\n## Later"));

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 10, y, pressure: 0.5, t: 0 }, { x: 40, y: y + 6, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y, width: 30, height: 6 },
	};
}

function group(id: string, strokeIds: string[], word: string, y: number): AttachmentRecord {
	const from = NOTE_TEXT.indexOf(word);
	return {
		v: 1, id, strokeIds, target: targetAt(NOTE_TEXT, from, from + word.length, "range"), ref: { x: 0, y },
		layout: { width: 700, font: FONT_REF }, probe: { id: strokeIds[0]!, x: 10, y },
	};
}

const fileGroups = (): AttachmentRecord[] => [group("g-in", ["in-a"], "inside", 96), group("g-out", ["out-a"], "outside", 24)];

class Node {
	readonly classes: Set<string>;
	readonly children: Node[] = [];
	readonly classList = {
		add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
		remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
		toggle: (c: string, on?: boolean): boolean => {
			if (on ?? !this.classes.has(c)) this.classes.add(c);
			else this.classes.delete(c);
			return this.classes.has(c);
		},
		contains: (c: string) => this.classes.has(c),
	};
	readonly style = { setProperty: noop, removeProperty: noop };
	constructor(readonly ownerDocument: Record<string, unknown>, cls: string, readonly parentElement: Node | null = null) {
		this.classes = new Set(cls.split(/\s+/).filter(Boolean));
		parentElement?.children.push(this);
	}
	private matches(sel: string): boolean {
		if (!sel.startsWith(".")) throw new Error(`Node: unsupported selector ${sel}`);
		return sel.slice(1).split(".").every((c) => this.classes.has(c));
	}
	closest(selector: string): Node | null {
		const alts = selector.split(",").map((s) => s.trim());
		for (let n: Node | null = this; n; n = n.parentElement) {
			const cur = n;
			if (alts.some((a) => cur.matches(a))) return cur;
		}
		return null;
	}
	querySelector(selector: string): Node | null {
		for (const c of this.children) {
			if (c.closest(selector) === c) return c;
			const deep = c.querySelector(selector);
			if (deep) return deep;
		}
		return null;
	}
	addEventListener = noop;
	removeEventListener = noop;
	setCssStyles = noop;
}

const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
type Overlay = InkOverlayPlugin & { requestFollowMeasure(): void; resolveAttachedText(path: string, doc?: Text): void };

/** The note's ink and its file groups in the store; every save is kept. */
async function store(): Promise<PageData[]> {
	const written: PageData[] = [];
	inlineInk.attachHost({
		readPageId: (p: string) => (p === NOTE ? PAGE_ID : null),
		claimId: async () => ({ pageId: PAGE_ID }),
		loadSidecar: async (): Promise<ParseResult> => {
			const page = emptyPage(PAGE_ID);
			page.surface = "inline";
			page.fontRefPx = FONT_REF;
			page.strokes.push(stroke("out-a", 24), stroke("in-a", 96), stroke("free", 200));
			page.attachments = fileGroups();
			return { data: page, recovered: false };
		},
		scheduleSidecar: (_id: string, page: PageData) => void written.push(plain(page) as PageData),
		scheduleSidecarNow: async (_id: string, page: PageData) => void written.push(plain(page) as PageData),
		notify() {},
	} as never);
	await inlineInk.ensureLoaded(NOTE);
	return written;
}

/** An overlay on an editor in a hover pop-up holding `text`; `mounted`: a container set after the real mount refused it. */
function overlay(text: Text, mounted: boolean) {
	const win = {
		setTimeout: () => 0,
		clearTimeout: noop,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: noop,
		getComputedStyle: () => ({ position: "relative", fontSize: "16px", paddingLeft: "0", paddingRight: "0", getPropertyValue: () => "" }),
		devicePixelRatio: 1,
		matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
		addEventListener: noop,
		removeEventListener: noop,
		navigator: {},
	};
	const doc: Record<string, unknown> = { defaultView: win, visibilityState: "visible" };
	const body = new Node(doc, "app-container-body");
	doc.body = body;
	const popover = new Node(doc, "popover hover-popover", body);
	const embed = new Node(doc, "markdown-embed is-loaded", popover);
	const pane = new Node(doc, "markdown-source-view cm-s-obsidian mod-cm6", new Node(doc, "markdown-embed-content", embed));
	const dom = new Node(doc, "cm-editor", pane);
	const owner = { file: { path: NOTE }, editor: {} };
	let measuresAsked = 0;
	const view = {
		dom,
		contentDOM: { clientWidth: 450, getBoundingClientRect: () => ({ left: 0, top: 0, width: 450, height: text.lines * LINE_PX }) },
		scrollDOM: { clientWidth: 450, clientHeight: 300, scrollLeft: 0, scrollTop: 0, addEventListener: noop, removeEventListener: noop },
		state: { doc: text, field: (f: unknown) => (f === editorInfoField ? owner : undefined) },
		viewport: { from: 0, to: text.length },
		viewState: { mustMeasureContent: false },
		lineBlockAt: (pos: number) => {
			const n = text.lineAt(pos).number;
			return { top: (n - 1) * LINE_PX, bottom: n * LINE_PX, from: text.line(n).from, to: text.line(n).to, height: LINE_PX };
		},
		defaultCharacterWidth: 8,
		defaultLineHeight: LINE_PX,
		documentTop: 0,
		scaleX: 1,
		scaleY: 1,
		inView: true,
		hasFocus: false,
		requestMeasure: () => void measuresAsked++,
	};
	const ov = new InkOverlayPlugin(view as never) as unknown as Overlay;
	const refusedAtMount = ov.container === null;
	if (mounted) Object.assign(ov, { container: { remove: noop }, refFontPx: FONT_REF });
	return { ov, refusedAtMount, measuresAsked: () => measuresAsked };
}

/** Calls into the list, the follow and the measure on `ov` while `act` runs. */
function watch(ov: Overlay, act: () => void) {
	const setAttachments = vi.spyOn(inlineInk, "setAttachments");
	const setList = vi.spyOn(ov.lineAnchors.follow, "setList");
	const followMeasure = vi.spyOn(ov, "requestFollowMeasure");
	act();
	const out = { setAttachments: setAttachments.mock.calls.length, setList: setList.mock.calls.length, followMeasure: followMeasure.mock.calls.length };
	vi.restoreAllMocks();
	return out;
}

const section = (): Text => Text.of(SECTION_STRING.split("\n"));
const whole = (): Text => Text.of(NOTE_TEXT.split("\n"));
const filePathOf = (ov: Overlay): string | null => (ov as unknown as { filePath(): string | null }).filePath();

describe("row 9 F2 L1: an overlay never mounted resolves no attached groups", () => {
	afterEach(() => {
		for (const p of [...instances]) if ((p as unknown as { filePath(): string | null }).filePath?.() === NOTE) instances.delete(p);
		inlineInk.handleDelete(NOTE);
		vi.restoreAllMocks();
	});

	it("b: an outside reread reaching it writes no list, sets no follow list and asks no follow measure", async () => {
		await store();
		const pop = overlay(section(), false);
		expect([pop.refusedAtMount, pop.ov.container, instances.has(pop.ov), filePathOf(pop.ov)], "premise: never mounted, in the overlay set, names the note").toEqual([true, null, true, NOTE]);
		const file = plain(fileGroups());
		const byReread = watch(pop.ov, () => notifyInkReread(NOTE));
		const byCall = watch(pop.ov, () => pop.ov.resolveAttachedText(NOTE, section()));
		expect({ byReread, byCall, measuresAsked: pop.measuresAsked() }).toEqual({
			byReread: { setAttachments: 0, setList: 0, followMeasure: 0 },
			byCall: { setAttachments: 0, setList: 0, followMeasure: 0 },
			measuresAsked: 0,
		});
		expect(plain(inlineInk.attachments(NOTE)), "the session's list is the file's").toEqual(file);
	});

	it("c: a mounted pane on the whole text, the pop-up made after it: the list, the pane's follow list and the save stay the file's", async () => {
		const written = await store();
		const pane = overlay(whole(), true);
		const pop = overlay(section(), false);
		expect([pane.ov.container !== null, pop.ov.container, instances.has(pane.ov), instances.has(pop.ov)], "premise: the pane mounted, the pop-up not, both in the overlay set").toEqual([true, null, true, true]);
		const file = plain(fileGroups());
		const popCalls = watch(pop.ov, () => notifyInkReread(NOTE));
		const list = plain(inlineInk.attachments(NOTE));
		const follow = plain(pane.ov.lineAnchors.follow.attachments);
		inlineInk.save(NOTE);
		await Promise.resolve();
		const saved = written.at(-1);
		expect({ popCalls, list, follow, saved: saved ? plain(saved.attachments ?? []) : null }).toEqual({
			popCalls: { setAttachments: 1, setList: 0, followMeasure: 0 },
			list: file,
			follow: file,
			saved: file,
		});
	});
});
