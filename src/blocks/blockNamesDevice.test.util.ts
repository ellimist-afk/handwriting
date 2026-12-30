import { history } from "@codemirror/commands";
import { EditorState, StateEffect, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { MarkdownView, TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { readSvgCopyMarker } from "../ink/SvgExport";
import { inlineInk } from "../inline/InkOverlay";
import { parsePage, type PageData } from "../model/PageData";
import { blockEmbedExtension, placeDraft } from "./BlockEmbedExtension";
import { changeBlockStrokes, setBlockSaves } from "./BlockInkSession";
import { insertHandwritingBlock } from "./BlockInsert";
import { BLOCK_INSERT_SEEN_KEY } from "./BlockInsertAsk";
import { registerPlacedBlockPictures } from "./BlockPlaceRead";
import { BlockSvgWriter } from "./BlockSvgWriter";
import { blockEmbedHost, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./BlockSvgWiring";
import { draws } from "./blockCopyHost.test.util";
import { noteLanguage } from "./blockEmbedDrawRig.test.util";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

export interface DeviceVault {
	files: Map<string, string>;
	text: string;
	drawn: string[];
	placed: string[];
	made: { pageId: string; picture: string } | null;
	errors: unknown[][];
}

export const NOTE_INK = `.handwriting/${SHARED}.json`;

function penStroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

function section() {
	type Node = { attrs: Record<string, string>; kids: Node[]; tag: string; style: Record<string, string> };
	const make = (tag: string, attrs: Record<string, string> = {}): Node & Record<string, unknown> => {
		const n: Node & Record<string, unknown> = { tag, attrs, kids: [], style: {} };
		n.createEl = (t: string, o?: { attr?: Record<string, string> }) => {
			const c = make(t, o?.attr);
			n.kids.push(c);
			return c;
		};
		n.createDiv = (o?: { attr?: Record<string, string> }) => (n.createEl as (t: string, o?: unknown) => Node)("div", o);
		n.setCssStyles = (s: Record<string, string>) => Object.assign(n.style, s);
		return n;
	};
	const root = make("div");
	const all = (n: Node): Node[] => n.kids.flatMap((k) => [k, ...all(k)]);
	Object.assign(root, {
		isConnected: true,
		parentElement: null,
		classList: { contains: () => false },
		get firstChild() {
			return root.kids[0] ?? null;
		},
		insertBefore(child: Node, before: Node | null) {
			if (child === before) return;
			root.kids.splice(root.kids.indexOf(child), 1);
			root.kids.splice(before === null ? root.kids.length : root.kids.indexOf(before), 0, child);
		},
		querySelector(sel: string) {
			const m = /^\[([^=]+)="(.*)"\]$/.exec(sel);
			return m ? (all(root).find((n) => n.attrs[m[1]!] === m[2]) ?? null) : null;
		},
	});
	return { el: root as unknown as HTMLElement, srcs: () => all(root).filter((n) => n.tag === "img").map((n) => n.attrs.src ?? "") };
}

export async function rendered(r: Rig, path: string): Promise<string[]> {
	const p = r.plugin;
	let post: ((el: HTMLElement, ctx: unknown) => unknown) | undefined;
	const was = (p as { registerMarkdownPostProcessor?: unknown }).registerMarkdownPostProcessor;
	(p as { registerMarkdownPostProcessor: unknown }).registerMarkdownPostProcessor = (fn: typeof post) => (post = fn);
	try {
		registerPlacedBlockPictures(p);
	} finally {
		(p as { registerMarkdownPostProcessor?: unknown }).registerMarkdownPostProcessor = was;
	}
	const text = r.texts.get(path)!;
	const lines = text.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i]!.trim() === "") continue;
		const s = section();
		await post!(s.el, { sourcePath: path, getSectionInfo: () => ({ text, lineStart: i, lineEnd: i }) });
		out.push(...s.srcs().map((src) => src.replace(/^app:\/\/vault\//, "")));
	}
	return out;
}

export async function deviceSession(opts: { files?: Map<string, string>; text?: string; stroke?: string; open?: boolean } = {}): Promise<DeviceVault> {
	setUpRig();
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", lineHeight: "24px", fontSize: "16px", getPropertyValue: () => "" }));
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	const unload: (() => void)[] = [];
	const errors: unknown[][] = [];
	try {
		const r = rig([A]);
		if (opts.files) {
			r.fake.files.clear();
			for (const [path, bytes] of opts.files) r.fake.externalWrite(path, bytes);
		}
		if (opts.text !== undefined) r.texts.set(A, opts.text);
		const p = r.plugin;
		const noteAt = (path: string) => (r.texts.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(path.lastIndexOf("/") + 1, -3), extension: "md", parent: null }) : null);
		const svgAt = (path: string) => (path.endsWith(".svg") && r.fake.files.has(path) ? Object.assign(new TFile(), { path, name: path.slice(path.lastIndexOf("/") + 1), basename: path.slice(0, -4), extension: "svg" }) : null);
		const fileAt = (path: string) => noteAt(path) ?? svgAt(path);
		p.app.vault.getFileByPath = fileAt;
		p.app.vault.getAbstractFileByPath = fileAt;
		p.app.vault.getResourcePath = (f: { path: string }) => `app://vault/${f.path}`;
		p.register = (run: () => void) => void unload.push(run);
		p.app.vault.on = () => ({});
		p.app.vault.offref = () => {};
		p.app.workspace.getLeavesOfType = () => [];
		p.app.metadataCache.resolvedLinks = {};
		p.app.metadataCache.getFirstLinkpathDest = (path: string) => svgAt(path);
		p.app.metadataCache.fileToLinktext = (f: { path: string }) => f.path;
		p.app.vault.create = async (path: string, bytes: string) => r.fake.externalWrite(path, bytes);
		p.app.vault.modify = (f: { path: string }, bytes: string) => p.app.vault.adapter.write(f.path, bytes);
		p.app.vault.adapter.list = async (folder: string) => ({
			files: [...r.fake.files.keys()].filter((k) => k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/")),
			folders: [],
		});
		p.app.loadLocalStorage = (k: string) => (k === BLOCK_INSERT_SEEN_KEY ? true : null);
		p.app.saveLocalStorage = () => {};
		const host = blockEmbedHost(p);
		const asked: AskedBlockSaves = new Map();
		const writer = new BlockSvgWriter(blockSvgHost(p, asked));
		unload.push(() => writer.dispose());
		writeBlockPicturesOnSaves(p.store, writer, asked);
		p.blockPictures = writer;
		setBlockSaves(writer.savesFor);
		p.buildPageIdIndex();
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack?.split("\n")[1]?.trim() ?? ""}` : String(a)))));
		await inlineInk.ensureLoaded(A);
		await pastEveryTimer();

		let made: DeviceVault["made"] = null;
		if (opts.stroke !== undefined || opts.open) {
			const doc = r.texts.get(A)!;
			const drafts: { pageId: string; page: PageData }[] = [];
			const extension = blockEmbedExtension(host);
			let reader: { update(u: ViewUpdate): void; destroy(): void } | undefined;
			const view = {
				state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), extension] }),
				get viewport() {
					return { from: 0, to: view.state.doc.length };
				},
				contentDOM: { clientWidth: 640 },
				defaultLineHeight: 24,
				dom: { isConnected: true },
				requestMeasure: () => {},
				dispatch(spec: TransactionSpec) {
					const effects = spec.effects === undefined ? [] : Array.isArray(spec.effects) ? spec.effects : [spec.effects];
					for (const e of effects as StateEffect<unknown>[]) if (e.is(placeDraft)) drafts.push(e.value);
					const tr = view.state.update(spec);
					view.state = tr.state;
					reader?.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as unknown as ViewUpdate);
				},
			};
			reader = (extension as unknown as { create(view: EditorView): NonNullable<typeof reader> }).create(view as unknown as EditorView);
			unload.push(() => reader?.destroy());
			await pastEveryTimer();
			if (opts.stroke !== undefined) {
				const file = Object.assign(new TFile(), { path: A, name: A, basename: A.slice(0, -3), extension: "md" });
				class NoteView extends MarkdownView {
					constructor() {
						super(undefined as never);
						(this as unknown as { editor: unknown }).editor = { cm: view };
						(this as unknown as { file: unknown }).file = file;
					}
					getMode(): "source" {
						return "source";
					}
				}
				const run = insertHandwritingBlock(p, new NoteView());
				await pastEveryTimer();
				await run;
				await pastEveryTimer();
				const draft = drafts[0];
				if (draft === undefined) throw new Error("the insert put no block in");
				changeBlockStrokes(draft.pageId, (list) => [...list, penStroke(opts.stroke!)], draft.page, 24, undefined, A);
				await pastEveryTimer();
				await p.store.flushPage(draft.pageId);
				await p.store.flushPage(SHARED);
				await pastEveryTimer();
				made = { pageId: draft.pageId, picture: `${A.slice(0, -3)}${draft.pageId.slice(draft.pageId.lastIndexOf(".block"))}.svg` };
			}
		}
		return { files: new Map(r.fake.files), text: r.texts.get(A)!, drawn: draws(r, host, A), placed: await rendered(r, A), made, errors };
	} finally {
		for (const stop of unload.splice(0)) stop();
		setBlockSaves(null);
		tearDownRig();
	}
}

export function strokesIn(files: Map<string, string>, pageId: string): string[] | null {
	const bytes = files.get(`.handwriting/${pageId}.json`);
	return bytes === undefined ? null : parsePage(bytes, pageId).data.strokes.map((s) => s.id);
}

export function markOf(files: Map<string, string>, picture: string): string | null {
	return readSvgCopyMarker(files.get(picture) ?? "")?.pageId ?? null;
}

export function placesIn(files: Map<string, string>): { pageId: string; from: number; out?: boolean }[] {
	const bytes = files.get(NOTE_INK);
	return bytes === undefined ? [] : ((JSON.parse(bytes) as { blockPlaces?: { pageId: string; from: number; out?: boolean }[] }).blockPlaces ?? []);
}

export function withPlaces(files: Map<string, string>, extra: readonly { pageId: string; from: number }[]): string {
	const raw = JSON.parse(files.get(NOTE_INK)!) as { blockPlaces?: unknown[] };
	raw.blockPlaces = [...(raw.blockPlaces ?? []), ...extra];
	return JSON.stringify(raw);
}
