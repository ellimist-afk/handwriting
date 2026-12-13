/**
 * What an outside reread does to an overlay the plugin never mounted (a section pop-up's editor; one unit cell, one
 * try): a note's ink file read again under its open session (onInkReread) reaches every overlay naming the note, one the
 * plugin never mounted too (InkOverlayRegistry.ts:410-418). noteExternallyReloaded (InkOverlayReload.ts:657-668) has no
 * mount check and calls resolveAttachedText (InkOverlayLineAnchors.ts:308-322), which resolves the note's group records
 * against that overlay's own text and puts the result in the session's list (setAttachments, :318).
 *
 * Premises: the overlay never mounted (container null), names the note, and its text is the section alone; the note has two
 * groups, one on a word inside the section (its whole context inside it too), one on a word outside.
 * Arm: onInkReread(path), then the session's list equals the file's; after the next ordinary save the groups written
 * equal the file's.
 * Control: the same reread with a mounted pane on the whole text: the list unchanged, the save writes the file's groups.
 *
 * Real: InkOverlayPlugin by its real constructor (the real mount refuses the pop-up), the reread fan-out
 * (notifyInkReread, the registry's listener), noteExternallyReloaded, resolveAttachedText, resolveAttachments, the store
 * and its save. Mirrored: the pop-up's element tree as PopupAnchorsUnowned.test.ts builds it (Obsidian 1.13.7),
 * and the control's mount: a container set on the same overlay, as overlayRig.testutil.ts does, with the note's font
 * reference already adopted as a mount's loadInk adopts it. The follow measure the reread asks is not run, in either case.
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

const NOTE = "row9-f2-l1-popup-reread.md";
const PAGE_ID = "row9-f2-l1-popup-reread-id";
const FONT_REF = 16;
const LINE_PX = 24;
const noop = (): void => undefined;

/** The whole note. The section [[Note#Heading]] is the three lines under "## Heading"; a section pop-up drops the heading. */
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
const SECTION_FROM = NOTE_TEXT.indexOf("Section text runs");
const SECTION_TO = NOTE_TEXT.indexOf("\n## Later");
const SECTION_STRING = NOTE_TEXT.slice(SECTION_FROM, SECTION_TO);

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

/** The groups as the file holds them: one on "inside" (in the section), one on "outside" (above it). */
const fileGroups = (): AttachmentRecord[] => [group("g-in", ["in-a"], "inside", 96), group("g-out", ["out-a"], "outside", 24)];

/** A small element tree with a real ancestor walk and class list, so the ownership gate decides for itself. */
class Node {
	readonly classes: Set<string>;
	readonly children: Node[] = [];
	readonly vars = new Map<string, string>();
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
	readonly style = {
		setProperty: (k: string, v: string) => void this.vars.set(k, v),
		removeProperty: (k: string) => void this.vars.delete(k),
	};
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

/**
 * The note's ink (two group members and a free stroke) and its groups in the store, and an overlay on an editor inside a
 * hover pop-up holding `text`. `mounted`: a container is set on it after the real mount refused it.
 */
async function rig(text: Text, mounted: boolean) {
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
	const embedContent = new Node(doc, "markdown-embed-content", embed);
	const pane = new Node(doc, "markdown-source-view cm-s-obsidian mod-cm6", embedContent);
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
	const ov = new InkOverlayPlugin(view as never) as unknown as InkOverlayPlugin & Record<string, unknown>;
	const refusedAtMount = ov.container === null;
	if (mounted) Object.assign(ov, { container: { remove: noop }, refFontPx: FONT_REF });
	return { ov, written, refusedAtMount, measuresAsked: () => measuresAsked };
}

/** The reread, then one ordinary save; the reads on the way. */
async function reread(text: Text, mounted: boolean, label: string) {
	const r = await rig(text, mounted);
	const file = plain(fileGroups());
	const listBefore = plain(inlineInk.attachments(NOTE));
	notifyInkReread(NOTE);
	const listAfter = plain(inlineInk.attachments(NOTE));
	inlineInk.save(NOTE);
	await Promise.resolve();
	const saved = r.written.at(-1);
	const savedGroups = saved ? plain(saved.attachments ?? []) : null;
	const targets = (l: unknown) => (l as AttachmentRecord[]).map((a) => `${a.id}:${a.target.from}-${a.target.to}`);
	console.log(`[R9-F2-L1 ${label}] ` + JSON.stringify({
		refusedAtMount: r.refusedAtMount, container: r.ov.container === null ? null : "set", text: { lines: text.lines, length: text.length },
		section: [SECTION_FROM, SECTION_TO], before: targets(listBefore), after: targets(listAfter),
		saves: r.written.length, saved: savedGroups ? targets(savedGroups) : null, measuresAsked: r.measuresAsked(),
	}));
	return { r, file, listBefore, listAfter, savedGroups };
}

describe("row 9 F2 L1: a note's ink read again while a section pop-up of it is open", () => {
	afterEach(() => {
		for (const p of [...instances]) if ((p as unknown as { filePath(): string | null }).filePath?.() === NOTE) instances.delete(p);
		inlineInk.handleDelete(NOTE);
		vi.restoreAllMocks();
	});

	it("an overlay never mounted on the section's text alone: the session's list and the saved groups stay the file's", async () => {
		const section = Text.of(SECTION_STRING.split("\n"));
		const { r, file, listBefore, listAfter, savedGroups } = await reread(section, false, "pop-up, section text, never mounted");
		const inFrom = NOTE_TEXT.indexOf("inside"), outFrom = NOTE_TEXT.indexOf("outside");
		expect([r.refusedAtMount, r.ov.container, instances.has(r.ov), (r.ov as unknown as { filePath(): string | null }).filePath()], "premise: never mounted, in the overlay set, names the note").toEqual([true, null, true, NOTE]);
		expect([section.toString() === SECTION_STRING, section.toString() !== NOTE_TEXT, NOTE_TEXT.includes(section.toString())], "premise: its text is the section alone").toEqual([true, true, true]);
		expect([inFrom - 32 >= SECTION_FROM && inFrom + 6 + 32 <= SECTION_TO, outFrom + 7 <= SECTION_FROM], "premise: one group's word and context inside the section, the other's word outside").toEqual([true, true]);
		expect(listBefore, "premise: the session's list before is the file's").toEqual(file);
		expect.soft(listAfter, "after the reread: the session's list is the file's").toEqual(file);
		expect.soft(savedGroups, "after the next ordinary save: the groups written are the file's").toEqual(file);
	});

	it("control, a mounted pane on the whole text: the session's list and the saved groups stay the file's", async () => {
		const whole = Text.of(NOTE_TEXT.split("\n"));
		const { r, file, listBefore, listAfter, savedGroups } = await reread(whole, true, "mounted pane, whole text");
		expect([r.ov.container !== null, whole.toString() === NOTE_TEXT], "premise: a container set, the whole text").toEqual([true, true]);
		expect(listBefore, "premise: the session's list before is the file's").toEqual(file);
		expect([listAfter, savedGroups]).toEqual([file, file]);
	});
});
