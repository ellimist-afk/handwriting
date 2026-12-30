import { expect, vi } from "vitest";
import HandwritingPlugin from "../main";
import { COPY_PAGE_ATTR, COPY_STAMP_ATTR } from "../ink/SvgExport";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { hasFrontmatterBlock } from "../inline/InlineClaim";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { PageIdIndex } from "../model/PageIdIndex";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { copySaveHold } from "../persistence/PageIdentity";
import { PageStore } from "../persistence/PageStore";

export const A = "Original.md";
export const B = "Original 1.md";
export const SHARED = "shared-id";
export const MOVED = "moved-id";
export const BLOCK_1 = `${SHARED}.block1`;
export const BLOCK_2 = `${SHARED}.block2`;
export const BODY = "Body\n\n![[Original.block1.svg]]\n\n![[Original.block2.svg]]\n";

function stroke(id: string, x = 10): InkStroke {
	const width = 2;
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 1 } as InkStroke;
}

function cache(text: string) {
	if (!hasFrontmatterBlock(text.replace(/^\uFEFF/, ""))) return { sections: [{ type: "paragraph" }] };
	const page = parseMarkdownPage(text).pageId;
	return { frontmatter: page ? { "handwriting-page-id": page } : {}, sections: [{ type: "yaml" }, { type: "paragraph" }] };
}

export function rig(paths: string[]) {
	const fake = new FakeAdapter();
	fake.dirs.add(".handwriting");
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const note = emptyPage(SHARED);
	note.surface = "inline";
	note.strokes = [stroke("orig", 5)];
	fake.externalWrite(`.handwriting/${SHARED}.json`, serializePage(note));
	const blocks = new Map<string, string>();
	for (const [id, s] of [[BLOCK_1, "block-one"], [BLOCK_2, "block-two"]] as const) {
		const page = emptyPage(id);
		page.surface = "block";
		page.blockBox = { width: 600, height: 120 };
		page.strokes = [stroke(s, 40)];
		const path = `.handwriting/${id}.json`;
		fake.externalWrite(path, serializePage(page));
		blocks.set(path, fake.files.get(path)!);
	}
	for (const [n, id] of [[1, BLOCK_1], [2, BLOCK_2]] as const) {
		const path = `Original.block${n}.svg`;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 120" width="600" height="120" ${COPY_PAGE_ATTR}="${id}" ${COPY_STAMP_ATTR}="stamp-${n}"></svg>`;
		fake.externalWrite(path, svg);
		blocks.set(path, fake.files.get(path)!);
	}
	const texts = new Map<string, string>(paths.map((p) => [p, `---\nhandwriting-page-id: ${SHARED}\n---\n${BODY}`]));
	const file = (p: string) => (texts.has(p) ? { path: p, extension: "md", basename: p.slice(0, -3) } : null);
	const plugin: any = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		store,
		pdfStore: { settle: async () => true, parkedInk: () => false },
		settings: { paperStyle: "lined", cameras: {}, pageOwners: {} },
		settingsDirty: false, settingsTimer: null, settingsWriting: null, settingsWriteAgain: false,
		saveData: async () => {}, flushSettings: async () => {}, persistOwners: () => {},
		manifest: { version: "block-duplicate-move-pins-test" },
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<string>(),
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => file(p),
				getAbstractFileByPath: (p: string) => file(p),
				getMarkdownFiles: () => [...texts.keys()].map((p) => file(p)!),
				cachedRead: async (f: { path: string }) => texts.get(f.path) ?? "",
				process: async (f: { path: string }, fn: (data: string) => string) => {
					await Promise.resolve();
					const before = texts.get(f.path)!;
					const after = fn(before);
					texts.set(f.path, after);
					if (after !== before) window.setTimeout(() => plugin.checkPageIdentity(f.path), 20);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => (texts.has(p) ? cache(texts.get(p)!) : null),
				getFileCache: (f: { path: string }) => (texts.has(f.path) ? cache(texts.get(f.path)!) : null),
			},
			workspace: { getActiveFile: () => null, iterateAllLeaves: () => {} },
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId, paste) => paste ? plugin.claimNotePageId(path, proposedId, undefined, paste) : plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		copySaveHold: (path, pageId, waiting) => copySaveHold(plugin, path, pageId, waiting),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		inkTaken: (pageId) => plugin.endCopyWaits(pageId),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	const onDisk = (id: string): string[] | null => {
		const t = fake.files.get(`.handwriting/${id}.json`);
		return t === undefined ? null : parsePage(t, id).data.strokes.map((s) => s.id);
	};
	const blockFiles = () => [...fake.files.keys()].filter((p) => p.includes(".block")).sort();
	const blockTouches = () => fake.log.filter((l) => l.includes(".block"));
	return { plugin, texts, fake, onDisk, blocks, blockFiles, blockTouches };
}

export type Rig = ReturnType<typeof rig>;

export async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

export function blocksUntouched(r: Rig, where: string): void {
	expect(r.blockTouches(), `${where}: a block page was written, renamed or removed`).toEqual([]);
	expect(r.blockFiles(), `${where}: the block pages on disk changed`).toEqual([...r.blocks.keys()].sort());
	for (const [path, bytes] of r.blocks) expect(r.fake.files.get(path), `${where}: ${path} is not byte-same`).toBe(bytes);
}

export async function repairDuplicate(r: Rig): Promise<string> {
	r.plugin.pageIds.register(A, SHARED);
	await inlineInk.ensureLoaded(A);
	await inlineInk.ensureLoaded(B);
	const repair = vi.spyOn(r.plugin, "resolveDuplicate");
	r.plugin.checkPageIdentity(B);
	expect(repair, "precondition: the metadata check reaches the real duplicate repair").toHaveBeenCalledTimes(1);
	await repair.mock.results[0]!.value;
	await pastEveryTimer();
	const id = parseMarkdownPage(r.texts.get(B)!).pageId;
	expect(id, "precondition: the copy has a new id").toBeTruthy();
	expect(id).not.toBe(SHARED);
	return id!;
}

export async function moveId(r: Rig): Promise<void> {
	r.plugin.buildPageIdIndex();
	expect(r.plugin.pageIds.owner(SHARED), "precondition: the note owns its id").toBe(A);
	r.texts.set(A, `---\nhandwriting-page-id: ${MOVED}\n---\n${BODY}`);
	r.plugin.checkPageIdentity(A);
	await pastEveryTimer();
}

export function setUpRig(): void {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
}

export function tearDownRig(): void {
	vi.useRealTimers();
	inlineInk.handleDelete(A);
	inlineInk.handleDelete(B);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
}
