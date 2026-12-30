import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { emptyCopySvg } from "../ink/SvgExport";
import { blockEmbedExtension, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockPage, drawn, NOTE_ID, noteLanguage } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await original<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const BLOCKS = Array.from({ length: 8 }, (_, i) => `note.block${i + 1}.svg`), MOST = 2000;

it("eight blocks, each picture and each page in at a time of its own: one look for each, and one more for a picture written again", async () => {
	const stamps = new Map(BLOCKS.map((path) => [path, 1])), after = <T>(ms: number, value: () => T) => new Promise<T>((r) => setTimeout(() => r(value()), ms));
	const nth = (name: string): number => Number(/block(\d+)/.exec(name)![1]);
	let written = (_path: string): void => {};
	const host = {
		noteFor: () => "note.md",
		resolveSvg: (link: string) => link,
		stat: async (path: string) => ({ mtime: stamps.get(path)!, size: 1 }),
		read: (path: string) => after(10 * nth(path), () => emptyCopySvg({ pageId: `${NOTE_ID}.block${nth(path)}`, stamp: `${stamps.get(path)}:2:3` })),
		loadBlock: (pageId: string) => after(100 + 10 * nth(pageId), () => blockPage(pageId)),
		onSvgChange: (run: (path: string) => void) => ((written = run), () => {}),
	} as unknown as BlockEmbedHost;
	const extension = blockEmbedExtension(host), doc = ["Body", ...BLOCKS.map((path) => `![[${path}]]`), ""].join("\n\n");
	let looks = 0, reader: { update(u: ViewUpdate): void; destroy(): void };
	const view = {
		state: EditorState.create({ doc, extensions: [editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
		viewport: { from: 0, to: doc.length },
		dispatch(spec: TransactionSpec) {
			if (++looks > MOST) return;
			const tr = view.state.update(spec);
			view.state = tr.state;
			reader.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
		},
	};
	reader = (extension as unknown as { create(view: EditorView): typeof reader }).create(view as unknown as EditorView);
	await vi.advanceTimersByTimeAsync(1000);
	expect(looks, "looks for eight pictures and eight pages").toBeLessThanOrEqual(16);
	expect(drawn(view.state), "every block is drawn").toEqual(BLOCKS.map((path) => `the block ![[${path}]]`));
	const was = looks;
	stamps.set(BLOCKS[2]!, 5);
	written(BLOCKS[2]!);
	await vi.advanceTimersByTimeAsync(1000);
	expect(looks - was, "looks for the picture and its page read again").toBe(2);
	reader.destroy();
});
