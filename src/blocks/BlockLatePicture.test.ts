import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { emptyCopySvg } from "../ink/SvgExport";
import type { PageData } from "../model/PageData";
import { blockEmbedExtension, BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockPage, NOTE_ID, noteLanguage } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await original<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");

const N = 5, MOST = 300;
let first = 1;

beforeEach(() => {
	first += 10;
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const after = <T>(ms: number, value: () => T) => new Promise<T>((r) => setTimeout(() => r(value()), ms));
const idOf = (i: number): string => `${NOTE_ID}.block${first + i}`;
const version = (page: PageData): number => page.blockBox!.height - 72;

function files(old: (path: string) => number = () => 1) {
	const disk = { page: 5, reads: 0 };
	const nth = (name: string): number => Number(/block(\d+)/.exec(name)![1]) - first;
	const host = {
		noteFor: () => "note.md",
		resolveSvg: (link: string) => link,
		stat: async () => ({ mtime: 1, size: 1 }),
		read: (path: string) => after(10 + nth(path), () => emptyCopySvg({ pageId: idOf(nth(path)), stamp: `${old(path)}:2:3` })),
		loadBlock: (pageId: string) => {
			disk.reads++;
			return after(100 + 10 * nth(pageId), () => ({ ...blockPage(pageId), blockBox: { width: 600, height: 72 + disk.page } }));
		},
		blockReadStamp: (_id: string, page: PageData) => (version(page) === disk.page ? `${disk.page}:2:3` : null),
		blockRemoval: () => 0,
		blockReadRefused: () => false,
	};
	return Object.assign(disk, { host });
}

function open(extension: ReturnType<typeof blockEmbedExtension>, doc: string) {
	let reader: { update(u: ViewUpdate): void; destroy(): void };
	const e = { looks: 0 };
	const change = (spec: TransactionSpec): void => {
		const tr = view.state.update(spec);
		view.state = tr.state;
		reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
	};
	const view = {
		state: EditorState.create({ doc, extensions: [editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		viewport: { from: 0, to: doc.length },
		scaleY: 1,
		contentHeight: 0,
		requestMeasure() {},
		lineBlockAtHeight() {},
		dispatch(spec: TransactionSpec) {
			if (++e.looks <= MOST) change(spec);
		},
	};
	reader = (extension as unknown as { create(view: EditorView): typeof reader }).create(view as unknown as EditorView);
	return Object.assign(e, {
		change,
		close: () => reader.destroy(),
		shows(): string[] {
			const out: string[] = [];
			for (const set of view.state.facet(EditorView.decorations)) {
				if (typeof set !== "function") set.between(0, view.state.doc.length, (_from, _to, d) => {
					const { widget } = d.spec as { widget?: unknown };
					if (widget instanceof BlockInkWidget) out.push(`${widget.pageId} ${version((widget as unknown as { page: PageData }).page)}`);
				});
			}
			return out;
		},
	});
}
const all = (at: number): string[] => Array.from({ length: N }, (_, i) => `${idOf(i)} ${at}`);
const embeds = (): string => ["Body", ...Array.from({ length: N }, (_, i) => `![[note.block${first + i}.svg]]`), ""].join("\n\n");

it("the blocks stand once their pages are read, with no other change, in both editors of the note", async () => {
	const extension = blockEmbedExtension(files().host as unknown as BlockEmbedHost), panes = [open(extension, embeds()), open(extension, embeds())];
	await vi.advanceTimersByTimeAsync(1000);
	expect(panes.map((e) => e.shows()), "every block with its newest page").toEqual([all(5), all(5)]);
	for (const e of panes) e.close();
});

it("a second editor whose copies of the blocks have another old picture shows them too: its own read brought nothing the first had not", async () => {
	const extension = blockEmbedExtension(files((path) => (path.startsWith("copy") ? 2 : 1)).host as unknown as BlockEmbedHost);
	const panes = [open(extension, embeds()), open(extension, embeds().replaceAll("note.block", "copy.block"))];
	await vi.advanceTimersByTimeAsync(1000);
	expect(panes.map((e) => e.shows()), "every block with its newest page").toEqual([all(5), all(5)]);
	for (const e of panes) e.close();
});

describe.each([["on lines of the text", false], ["at places with no line", true]] as const)("the pictures never come, blocks %s", (_where, placed) => {
	it("two editors of the note look a few times and are at rest, also after a letter and after a newer page", async () => {
		const disk = files(), words = Array.from({ length: N }, (_, i) => `Paragraph ${i}.`), doc = placed ? ["Body", ...words, ""].join("\n\n") : embeds();
		const places = {
			read: () => ({ places: words.map((text, i) => ({ pageId: idOf(i), from: doc.indexOf(text) })), twice: [], unplaced: [] }),
			picture: (_note: string, pageId: string) => `note.${pageId.slice(pageId.indexOf("block"))}.svg`,
			watch: () => () => {}, move() {},
		};
		const extension = blockEmbedExtension({ ...disk.host, ...(placed ? { places } : {}) } as unknown as BlockEmbedHost), panes = [open(extension, doc), open(extension, doc)];
		const rest = async (when: string, looks: number, reads: number): Promise<void> => {
			await vi.advanceTimersByTimeAsync(2000);
			const was = [panes[0]!.looks, panes[1]!.looks, disk.reads];
			expect(Math.max(was[0]!, was[1]!), `looks in one editor, ${when}`).toBeLessThanOrEqual(looks);
			expect(was[2], `pages read, ${when}`).toBeLessThanOrEqual(reads);
			await vi.advanceTimersByTimeAsync(60_000);
			expect([panes[0]!.looks, panes[1]!.looks, disk.reads], `a minute later, ${when}`).toEqual(was);
			for (const e of panes) e.looks = 0;
			disk.reads = 0;
		};
		await rest("opened", 4 * N, 8 * N);
		expect(panes.map((e) => e.shows())).toEqual([all(5), all(5)]);
		panes[0]!.change({ changes: { from: 2, insert: "x" }, userEvent: "input.type" });
		await rest("after a letter", 0, N);
		disk.page = 6;
		panes[1]!.change({ changes: { from: 2, insert: "x" }, userEvent: "input.type" });
		await rest("after a newer page", N, 4 * N);
		expect(panes[1]!.shows(), "the newer page").toEqual(all(6));
		for (const e of panes) e.close();
	});
});
