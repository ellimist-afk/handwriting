import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction, type Extension, type StateField, type TransactionSpec } from "@codemirror/state";
import { beforeEach, describe, expect, it, vi } from "vitest";

const note = vi.hoisted(() => ({ path: "note.md" }));

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	return {
		...(await importOriginal<object>()),
		normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
		editorInfoField: StateField.define<{ file: { path: string } }>({ create: () => ({ file: { path: note.path } }), update: (v) => v }),
		editorLivePreviewField: StateField.define<boolean>({ create: () => true, update: (v) => v }),
	};
});

import { editorInfoField, editorLivePreviewField } from "obsidian";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import { inkToSvgSliced, readSvgCopyMarker } from "../ink/SvgExport";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { svgEmbedsIn } from "./BlockEmbed";
import { blockEmbedField, type BlockEmbedHost, type HeldBlocks } from "./BlockEmbedExtension";
import { noteIdOfBlock } from "./BlockIdentity";
import { BlockKeeper, blockLinkNumber, linkPathFrom, type BlockKeepHost } from "./BlockKeep";
import { BlockKeepRunner, keepHistory, keepWaitField, type KeepReads, type KeepWait } from "./BlockKeepEditor";
import { heldText, noteLanguage } from "./blockEmbedDrawRig.test.util";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const OTHER_ID = "22222222-3333-4444-5555-666666666666";
const NEW_ID = "33333333-4444-5555-6666-777777777777";
const NEW_ID_2 = "44444444-5555-6666-7777-888888888888";
const B1 = `${NOTE_ID}.block1`;
const B2 = `${NOTE_ID}.block2`;
const B3 = `${NOTE_ID}.block3`;
const PIC1 = "note.block1.svg";
const PIC2 = "note.block2.svg";
const PIC3 = "note.block3.svg";
const BOX = { width: 600, height: 72 };
const EMBED1 = `![[${PIC1}]]`;
const NOTE_TEXT = `text\n${EMBED1}\nafter\n`;

function inkPage(id: string, labels: string[], block: boolean): PageData {
	const p = emptyPage(id);
	if (block) {
		p.surface = "block";
		p.blockBox = { ...BOX };
	}
	p.strokes = labels.map((label, i) => strokeFrom(label, [{ x: 10, y: 10 + i }, { x: 40, y: 12 + i }]));
	return p;
}

async function picture(pageId: string): Promise<string> {
	return (await inkToSvgSliced([], { pageId }, async () => true, 4, () => 0, { x: 0, y: 0, ...BOX }))!;
}

function disk() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	const inFolder = (folder: string) =>
		[...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/"));
	adapter.list = async (folder: string) => {
		const files = inFolder(folder);
		if (files.length === 0 && !adapter.dirs.has(folder)) {
			throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: "ENOENT" });
		}
		return { files, folders: [] };
	};
	const exists = adapter.exists.bind(adapter);
	adapter.exists = async (p: string) => (await exists(p)) || inFolder(p).length > 0;
	return adapter;
}

class Vault {
	readonly adapter = disk();
	readonly store = new PageStore({ vault: { adapter: this.adapter } } as never, ".handwriting", () => 6_000_000);
	readonly svgs = new Map<string, string>();
	readonly trashed: string[] = [];
	readonly noteIds = new Map<string, string>([
		["note.md", NOTE_ID],
		["other.md", OTHER_ID],
	]);
	readonly saved = new Map<string, string>();
	readonly panes: Pane[] = [];
	makeDelay = 0;
	claimWrites = false;
	claimDelay = 0;
	linesDelay = 0;
	readonly catchUps: string[] = [];
	readonly claimedIds: string[] = [];
	readonly keeper: BlockKeeper;
	readonly reads: KeepReads;
	readonly waits: StateField<readonly KeepWait[]>;
	readonly field: StateField<HeldBlocks>;

	constructor() {
		this.keeper = new BlockKeeper(this.host());
		this.reads = { keeper: this.keeper, peek: (path) => (this.svgs.has(path) ? readSvgCopyMarker(this.svgs.get(path)!) : undefined) };
		this.waits = keepWaitField(this.reads);
		const embedHost = { noteFor: (id: string) => [...this.noteIds].find(([, v]) => v === id)?.[0] ?? null, resolveSvg: (link: string) => (this.svgs.has(link) ? link : null) } as unknown as BlockEmbedHost;
		this.field = blockEmbedField(embedHost, { peek: this.reads.peek, pageOf: (id) => inkPage(id, [], true) }, this.waits);
	}

	notes(): [string, string][] {
		const all = new Map(this.panes.map((p) => [p.path, p.text()] as [string, string]));
		for (const [path, text] of this.saved) if (!all.has(path)) all.set(path, text);
		return [...all];
	}

	livePage(id: string): string | undefined {
		return this.adapter.files.get(`.handwriting/${id}.json`);
	}

	trashCopies(id: string): string[] {
		return [...this.adapter.files].filter(([p]) => p.startsWith(`.handwriting/trash/${id}-`)).map(([, text]) => text);
	}

	async strokesOf(id: string): Promise<string> {
		return JSON.stringify((await new PageStore({ vault: { adapter: this.adapter } } as never).load(id))?.data.strokes);
	}

	shownPages(): string[] {
		return this.notes().flatMap(([, text]) => svgEmbedsIn(text).map((e) => this.reads.peek(e.link)?.pageId ?? `none:${e.link}`));
	}

	private host(): BlockKeepHost {
		const links = (text: string) => svgEmbedsIn(text).map((e) => e.link);
		return {
			noteId: (p) => this.noteIds.get(p) ?? null,
			noteFor: (id) => [...this.noteIds].find(([, v]) => v === id)?.[0] ?? null,
			resolveSvg: (link) => (this.svgs.has(link) ? link : null),
			linkText: (path) => path,
			markAt: async (path) => {
				const text = this.svgs.get(path);
				if (text === undefined) throw new Error(`ENOENT ${path}`);
				return readSvgCopyMarker(text);
			},
			embedLinksOf: (p) => links(this.notes().find(([path]) => path === p)?.[1] ?? ""),
			shownElsewhere: (path, except) => this.notes().some(([p, text]) => p !== except && links(text).includes(path)),
			embedsElsewhere: (test, except) => this.notes().some(([p, text]) => p !== except && links(text).some((l) => test(linkPathFrom(l, p)))),
			loadPage: async (pageId) => {
				const r = await this.store.load(pageId);
				return r && !r.damaged && !r.transient && r.futureVersion === undefined && r.data.surface === "block" ? r.data : null;
			},
			removePage: (pageId) => this.store.remove(pageId),
			trashSvg: async (path) => {
				this.svgs.delete(path);
				this.trashed.push(path);
			},
			stampOf: (pageId) => this.store.knownHash.get(pageId),
			createSvg: async (path, text) => {
				if (this.svgs.has(path)) return false;
				this.svgs.set(path, text);
				return true;
			},
			makeBlock: async (notePath, box, editor, claiming) => {
				let id = this.noteIds.get(notePath);
				if (id === undefined) {
					if (this.claimDelay > 0) await new Promise((r) => setTimeout(r, this.claimDelay));
					const proposed = [NEW_ID, NEW_ID_2].find((n) => !this.claimedIds.includes(n))!;
					if (claiming && !claiming(proposed)) throw new Error("the embed the copy was for is gone");
					id = proposed;
					this.claimedIds.push(id);
					this.noteIds.set(notePath, id);
					const pane = editor as Pane;
					if (this.claimWrites && this.linesDelay > 0) setTimeout(() => pane.claimLines(proposed), this.linesDelay);
					else if (this.claimWrites) pane.claimLines(proposed);
				}
				if (this.makeDelay > 0) await new Promise((r) => setTimeout(r, this.makeDelay));
				const stem = notePath.replace(/\.md$/, "");
				let n = 1;
				while (this.adapter.files.has(`.handwriting/${id}.block${n}.json`) || this.svgs.has(`${stem}.block${n}.svg`)) n++;
				const pageId = `${id}.block${n}`;
				const empty = emptyPage(pageId);
				empty.surface = "block";
				empty.blockBox = { ...box };
				await this.store.saveNow(pageId, empty);
				const svgPath = `${stem}.block${n}.svg`;
				this.svgs.set(svgPath, await picture(pageId));
				return { pageId, svgPath };
			},
			savePage: async (pageId, page) => {
				await this.store.saveNow(pageId, page);
				const svgPath = [...this.svgs].find(([, text]) => readSvgCopyMarker(text)?.pageId === pageId)?.[0];
				if (svgPath === undefined) return null;
				this.svgs.set(svgPath, await picture(pageId));
				return svgPath;
			},
			setTimeout: (run, ms) => setTimeout(run, ms) as unknown as number,
			clearTimeout: (timer) => clearTimeout(timer as unknown as ReturnType<typeof setTimeout>),
			catchUp: async (notePath, id) => {
				this.catchUps.push(notePath);
				if (id === null) this.noteIds.delete(notePath);
				else this.noteIds.set(notePath, id);
			},
		};
	}
}

class Pane {
	state: EditorState;
	private readonly runner: BlockKeepRunner;

	constructor(
		private readonly vault: Vault,
		readonly path: string,
		doc: string,
		joinAll = false
	) {
		note.path = path;
		const fields = [editorInfoField, editorLivePreviewField] as unknown as Extension[];
		const steps = joinAll ? history({ joinToEvent: () => true }) : history();
		this.state = EditorState.create({ doc, extensions: [...fields, noteLanguage(), steps, vault.waits, keepHistory, vault.field] });
		this.runner = new BlockKeepRunner(vault.reads, vault.waits);
		vault.panes.push(this);
	}

	text(): string {
		return this.state.doc.toString();
	}

	dispatch(spec: TransactionSpec | Transaction): void {
		this.apply(spec instanceof Transaction ? spec : this.state.update(spec));
	}

	apply(tr: Transaction): void {
		this.state = tr.state;
		this.runner.update(this, [tr]);
	}

	takeLine(text: string, userEvent: string | null): void {
		const line = this.state.doc.lineAt(this.text().indexOf(text));
		this.dispatch({ changes: { from: line.from, to: Math.min(line.to + 1, this.state.doc.length) }, ...(userEvent ? { userEvent } : {}) });
	}

	put(text: string, userEvent: string | null): void {
		this.dispatch({ changes: { from: this.state.doc.length, insert: text }, ...(userEvent ? { userEvent } : {}) });
	}

	claimLines(id: string): void {
		const line = `handwriting-page-id: ${id}\n`;
		const was = this.text();
		const bom = was.startsWith("\uFEFF") ? 1 : 0;
		const closeAt = was.startsWith("---\n", bom) ? was.indexOf("\n---", bom + 3) : -1;
		const now = closeAt !== -1 ? was.slice(bom, closeAt + 1) + line + was.slice(closeAt + 1) : `---\n${line}---\n` + was.slice(bom);
		let from = 0;
		while (from < was.length && was[from] === now[from]) from++;
		let tail = 0;
		while (tail < was.length - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
		this.dispatch({ changes: { from, to: was.length - tail, insert: now.slice(from, now.length - tail) } });
	}

	undo(): void {
		undo({ state: this.state, dispatch: (tr) => this.apply(tr) });
	}

	redo(): void {
		redo({ state: this.state, dispatch: (tr) => this.apply(tr) });
	}

	drawn(): string[] {
		return heldText(this.state, this.vault.field);
	}

	waiting(): number {
		return this.state.field(this.vault.waits).length;
	}
}

async function vaultWith(second = false): Promise<Vault> {
	const v = new Vault();
	await v.adapter.write(`.handwriting/${NOTE_ID}.json`, serializePage(inkPage(NOTE_ID, ["note-ink"], false)));
	await v.adapter.write(`.handwriting/${B1}.json`, serializePage(inkPage(B1, ["one", "two"], true)));
	v.svgs.set(PIC1, await picture(B1));
	if (second) {
		await v.adapter.write(`.handwriting/${B2}.json`, serializePage(inkPage(B2, ["three"], true)));
		v.svgs.set(PIC2, await picture(B2));
	}
	return v;
}

const settle = async (): Promise<void> => {
	await vi.advanceTimersByTimeAsync(1000);
};

function expectKept(v: Vault, bytes: string | undefined, picture1: string | undefined): void {
	expect(bytes, "premise: block 1 has a live page").toBeDefined();
	expect(v.livePage(B1), "the block page is not live byte-same").toBe(bytes);
	expect(v.svgs.get(PIC1), "the block picture changed or went").toBe(picture1);
	expect(v.trashCopies(B1), "the block page went to the ink trash").toEqual([]);
	expect(v.trashed, "a picture went to the trash").toEqual([]);
}

function expectCopyKept(v: Vault, pageId: string, path: string, was: { page: string | undefined; picture: string | undefined }): void {
	expect(was.page, `premise: the copy ${pageId} has a live page`).toBeDefined();
	expect(v.livePage(pageId), `the copy ${pageId} is not live byte-same`).toBe(was.page);
	expect(v.svgs.get(path), `the picture of the copy ${pageId} changed or went`).toBe(was.picture);
	expect(v.trashCopies(pageId), `the copy ${pageId} went to the ink trash`).toEqual([]);
}

async function trashedByRig(v: Vault, pageId: string, path: string): Promise<void> {
	await v.keeper.trashIfGone(pageId, path);
}

function restarted(v: Vault): Vault {
	v.keeper.dispose();
	const w = new Vault();
	for (const [p, t] of v.adapter.files) w.adapter.files.set(p, t);
	for (const [p, t] of v.adapter.mtimes) w.adapter.mtimes.set(p, t);
	for (const d of v.adapter.dirs) w.adapter.dirs.add(d);
	w.adapter.clock = v.adapter.clock;
	for (const [p, t] of v.svgs) w.svgs.set(p, t);
	w.noteIds.clear();
	for (const [p, id] of v.noteIds) w.noteIds.set(p, id);
	for (const [p, t] of v.saved) w.saved.set(p, t);
	for (const pane of v.panes) w.saved.set(pane.path, pane.text());
	return w;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	note.path = "note.md";
});

describe("A1: an embed taken out by any edit sends nothing to any trash", () => {
	it.each([
		["a delete of its line", "delete.backward"],
		["a cut of its line", "delete.cut"],
	])("%s: no wait starts, and long after the grace the page and the picture are live byte-same, nothing in any trash", async (_name, userEvent) => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		pane.takeLine(EMBED1, userEvent);
		expect(v.keeper.isLeaving(B1), "the edit started a wait").toBe(false);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 6);
		await settle();
		expectKept(v, bytes, picture1);
	});

	it("the link changed to the other link syntax, the same file named: long after the grace the page and the picture are live byte-same, nothing in any trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const at = NOTE_TEXT.indexOf(EMBED1);
		pane.dispatch({ changes: { from: at, to: at + EMBED1.length, insert: `![](${PIC1})` }, userEvent: "input.type" });
		expect(pane.text(), "premise: the link names the same file").toBe(`text\n![](${PIC1})\nafter\n`);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 6);
		await settle();
		expectKept(v, bytes, picture1);
	});

	it("an undo of the insert of the block: long after the grace the page and the picture are live byte-same, nothing in any trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", "text\n");
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		pane.dispatch({ changes: { from: 5, insert: `${EMBED1}\n` }, annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input")] });
		await settle();
		expect(pane.text(), "premise: the embed went in as it is").toBe(`text\n${EMBED1}\n`);
		pane.undo();
		expect(pane.text(), "premise: the undo took the embed out").toBe("text\n");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 6);
		await settle();
		expectKept(v, bytes, picture1);
	});

	it("a change from the file (a sync, another plugin, the file on disk) that takes the embed out sends nothing to the trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.takeLine(EMBED1, null);
		expect(v.keeper.isLeaving(B1), "a change from the file started the grace").toBe(false);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(v.livePage(B1), "a change from the file sent the page to the trash").toBe(bytes);
		expect(v.trashCopies(B1)).toEqual([]);
		expect(v.trashed, "a change from the file sent the picture to the trash").toEqual([]);
	});
});

describe("A2: the embed back inside the grace keeps its block", () => {
	it("back by an undo: nothing goes to the trash and the page is byte-same", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS / 2);
		pane.undo();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(pane.text()).toBe(NOTE_TEXT);
		expect(v.livePage(B1), "the page changed or left").toBe(bytes);
		expect(v.trashCopies(B1), "the page went to the ink trash").toEqual([]);
		expect(v.trashed, "the picture went to the trash").toEqual([]);
	});

	it("deleted by the user, back by a change from the file (a sync puts it back): no wait, and nothing goes", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS / 2);
		pane.put(`${EMBED1}\n`, null);
		expect(v.keeper.isLeaving(B1), "the delete started a wait").toBe(false);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(v.livePage(B1), "the page changed or left").toBe(bytes);
		expect(v.trashCopies(B1)).toEqual([]);
		expect(v.trashed).toEqual([]);
	});

	it("still shown in another note: nothing goes", async () => {
		const v = await vaultWith();
		v.saved.set("other.md", `see\n${EMBED1}\n`);
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(v.livePage(B1)).toBe(bytes);
		expect(v.trashed).toEqual([]);
	});
});

describe("A3: an undo after the grace brings the block back", () => {
	it("the page comes back from the ink trash byte-same, the picture is written again at the link path naming the page, and the block draws", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		expect(pane.drawn(), "premise: the block draws").toEqual([EMBED1]);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		await trashedByRig(v, B1, PIC1);
		expect(v.trashCopies(B1), "premise: the page is in the ink trash").toEqual([bytes]);
		expect(v.svgs.has(PIC1), "premise: the picture is gone").toBe(false);
		pane.undo();
		expect(pane.drawn(), "the embed drew as a block before its picture was back").toEqual([]);
		await settle();
		expect(pane.text()).toBe(NOTE_TEXT);
		expect(v.livePage(B1), "the page is not back as it was").toBe(bytes);
		expect(v.trashCopies(B1), "the page is still in the ink trash").toEqual([]);
		expect(readSvgCopyMarker(v.svgs.get(PIC1) ?? "")?.pageId, "the picture at the link path does not name the page").toBe(B1);
		expect(pane.drawn(), "the block does not draw again").toEqual([EMBED1]);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("a paste of a block line over another block line made a copy: its undo after the grace brings the block it took out back, and the copy the undo took out stays live byte-same", async () => {
		const v = await vaultWith(true);
		const text = `${NOTE_TEXT}![[${PIC2}]]\n`;
		const pane = new Pane(v, "note.md", text);
		const bytes = v.livePage(B1);
		const line = pane.state.doc.lineAt(text.indexOf(EMBED1));
		pane.dispatch({ changes: { from: line.from, to: line.to, insert: `![[${PIC2}]]` }, userEvent: "input.paste" });
		await settle();
		expect(pane.text(), "premise: the paste is a copy").toBe(`text\n![[note.block3.svg]]\nafter\n![[${PIC2}]]\n`);
		const copyBytes = v.livePage(B3);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS);
		await settle();
		await trashedByRig(v, B1, PIC1);
		expect(v.trashCopies(B1), "premise: the block taken out is in the ink trash").toEqual([bytes]);
		pane.undo();
		await settle();
		expect(pane.text(), "one undo did not take the paste out").toBe(text);
		expect(v.livePage(B1), "the block taken out is not back as it was").toBe(bytes);
		expect(readSvgCopyMarker(v.svgs.get(PIC1) ?? "")?.pageId, "the picture at the link path does not name the page").toBe(B1);
		expect(pane.drawn(), "the blocks do not draw").toEqual([EMBED1, `![[${PIC2}]]`]);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expect(copyBytes, "premise: the copy page is live").toBeDefined();
		expect(v.livePage(B3), "the copy whose line the undo took out is not live byte-same").toBe(copyBytes);
		expect(v.trashCopies(B3), "the copy page went to the ink trash").toEqual([]);
		expect(v.trashed, "a picture other than the one the rig put there went to the trash").toEqual([PIC1]);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("a link with a folder or a relative path names its own path; a bare name is beside the note", () => {
		expect(linkPathFrom("note.block1.svg", "a/b/note.md")).toBe("a/b/note.block1.svg");
		expect(linkPathFrom("./note.block1.svg", "a/b/note.md")).toBe("a/b/note.block1.svg");
		expect(linkPathFrom("../note.block1.svg", "a/b/note.md")).toBe("a/note.block1.svg");
		expect(linkPathFrom("pics/note.block1-2.svg|300", "a/b/note.md")).toBe("pics/note.block1-2.svg");
		expect(blockLinkNumber("pics/note.block12-2.svg")).toBe(12);
		expect(blockLinkNumber("note.svg")).toBeNull();
	});
});

describe("A4: the note page and its other blocks stay byte-same", () => {
	it("through a delete, the grace, and an undo after it; the block taken out stays live byte-same, nothing in any trash", async () => {
		const v = await vaultWith(true);
		const pane = new Pane(v, "note.md", `${NOTE_TEXT}![[${PIC2}]]\n`);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const notePage = v.livePage(NOTE_ID);
		const second = v.livePage(B2);
		const secondPicture = v.svgs.get(PIC2);
		const same = (when: string): void => {
			expect(v.livePage(NOTE_ID), `the note page changed ${when}`).toBe(notePage);
			expect(v.livePage(B2), `the other block page changed ${when}`).toBe(second);
			expect(v.svgs.get(PIC2), `the other block picture changed ${when}`).toBe(secondPicture);
		};
		pane.takeLine(EMBED1, "delete.backward");
		same("at the delete");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		same("after the grace");
		pane.undo();
		await settle();
		same("after the undo");
		expect(v.trashCopies(B2)).toEqual([]);
		expectKept(v, bytes, picture1);
	});
});

describe("A4: a link with its picture gone that is no picture name of a block of this note, or that another embed names, stays as it came", () => {
	async function pasteDead(v: Vault, pane: Pane, link: string): Promise<void> {
		pane.put(`![[${link}]]\n`, "input.paste");
		await settle();
		expect(pane.text(), "the pasted link changed").toContain(`![[${link}]]`);
		expect(v.svgs.has(link), "a picture was written at the pasted link").toBe(false);
	}

	it("a link named for another note, block n of this note live and shown nowhere: no picture written, block n untouched", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", "text\n");
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		await pasteDead(v, pane, "other.block1.svg");
		expect(v.livePage(B1)).toBe(bytes);
		expect(v.svgs.get(PIC1)).toBe(picture1);
	});

	it("block n shown by a live picture of another name, its own name pasted with no picture there: no picture written", async () => {
		const v = await vaultWith();
		const other = "note.block1-1.svg";
		v.svgs.set(other, v.svgs.get(PIC1)!);
		v.svgs.delete(PIC1);
		const pane = new Pane(v, "note.md", `text\n![[${other}]]\nafter\n`);
		const bytes = v.livePage(B1);
		await pasteDead(v, pane, PIC1);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("the picture of a block gone outside an edit, its line pasted beside the line there: no picture written", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		v.svgs.delete(PIC1);
		await pasteDead(v, pane, PIC1);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("another note names block n with its picture gone: the same link pasted in this note writes no picture", async () => {
		const v = await vaultWith();
		v.saved.set("b.md", `![[${PIC1}]]\n`);
		const pane = new Pane(v, "note.md", "text\n");
		v.svgs.delete(PIC1);
		await pasteDead(v, pane, PIC1);
	});
});

describe("A3: an undo after the grace brings back the picture the keeper sent to the trash, whatever its name", () => {
	const RENAMED = "renamed.md";

	async function renamedVault(to = RENAMED): Promise<Vault> {
		const v = await vaultWith();
		v.noteIds.delete("note.md");
		v.noteIds.set(to, NOTE_ID);
		return v;
	}

	async function deletedPastGrace(v: Vault, pane: Pane): Promise<string | undefined> {
		const bytes = v.livePage(B1);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		await trashedByRig(v, B1, PIC1);
		expect(v.trashed, "premise: the picture went to the trash").toEqual([PIC1]);
		expect(v.trashCopies(B1), "premise: the page is in the ink trash").toEqual([bytes]);
		return bytes;
	}

	it.each(["before load", "after load"])("a transfer %s prevents picture restore", async (when) => {
		const v = await renamedVault();
		const pane = new Pane(v, RENAMED, NOTE_TEXT);
		const bytes = await deletedPastGrace(v, pane);
		const transfer = () => v.noteIds.set("other.md", NOTE_ID);
		if (when === "before load") transfer();
		else {
			const load = v.store.load.bind(v.store);
			vi.spyOn(v.store, "load").mockImplementationOnce(async (...args) => {
				const page = await load(...args);
				transfer();
				return page;
			});
		}
		pane.undo();
		await settle();
		expect(v.svgs.has(PIC1)).toBe(false);
		if (when === "before load") expect(v.trashCopies(B1)).toEqual([bytes]);
		else expect(v.livePage(B1)).toBe(bytes);
	});

	it("a note renamed since: the undo writes the picture again at its old name, the page byte-same, and the block draws", async () => {
		const v = await renamedVault();
		const pane = new Pane(v, RENAMED, NOTE_TEXT);
		expect(pane.drawn(), "premise: the block draws").toEqual([EMBED1]);
		const bytes = await deletedPastGrace(v, pane);
		pane.undo();
		await settle();
		expect(pane.text()).toBe(NOTE_TEXT);
		expect(v.livePage(B1), "the page is not back as it was").toBe(bytes);
		expect(v.trashCopies(B1), "the page is still in the ink trash").toEqual([]);
		expect(readSvgCopyMarker(v.svgs.get(PIC1) ?? "")?.pageId, "the picture at the old name does not name the page").toBe(B1);
		expect(pane.drawn(), "the block does not draw again").toEqual([EMBED1]);
	});

	it("a note renamed since: a paste of the link writes nothing; its undo then its redo brings the block back at the old name, the page byte-same", async () => {
		const v = await renamedVault();
		const pane = new Pane(v, RENAMED, NOTE_TEXT);
		const bytes = await deletedPastGrace(v, pane);
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(v.svgs.has(PIC1), "premise: a paste writes nothing").toBe(false);
		pane.undo();
		await settle();
		expect(pane.text(), "premise: the undo took the paste out").not.toContain(EMBED1);
		pane.redo();
		await settle();
		expect(pane.text(), "premise: the redo brought the paste back").toContain(EMBED1);
		expect(readSvgCopyMarker(v.svgs.get(PIC1) ?? "")?.pageId, "the redo did not bring the picture back at the old name").toBe(B1);
		expect(v.livePage(B1), "the page is not back as it was").toBe(bytes);
		expect(v.trashCopies(B1), "the page is still in the ink trash").toEqual([]);
	});

	it("a note moved to another folder, not renamed: the undo writes the picture beside it in the new folder, none in the old, the page byte-same", async () => {
		const moved = "f/note.md";
		const v = await renamedVault(moved);
		const pane = new Pane(v, moved, NOTE_TEXT);
		const bytes = await deletedPastGrace(v, pane);
		pane.undo();
		await settle();
		expect(pane.text()).toBe(NOTE_TEXT);
		expect(readSvgCopyMarker(v.svgs.get("f/note.block1.svg") ?? "")?.pageId, "no picture of the block in the new folder").toBe(B1);
		expect(v.svgs.has(PIC1), "a picture was written in the old folder").toBe(false);
		expect(v.livePage(B1), "the page is not back as it was").toBe(bytes);
		expect(v.trashCopies(B1), "the page is still in the ink trash").toEqual([]);
	});

	it("a note renamed since: its line deleted, the same link pasted after the grace, not undone: the block draws, its page and picture byte-same, nothing in any trash", async () => {
		const v = await renamedVault();
		const pane = new Pane(v, RENAMED, NOTE_TEXT);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(pane.text(), "the pasted link changed").toBe(`text\nafter\n${EMBED1}\n`);
		expect(pane.drawn(), "the block does not draw").toEqual([EMBED1]);
		expect(v.livePage(B2), "a copy was made").toBeUndefined();
		expectKept(v, bytes, picture1);
	});

	it("a note renamed since, another note names the old picture name in another case after the grace: the undo writes no picture", async () => {
		const v = await renamedVault();
		const pane = new Pane(v, RENAMED, NOTE_TEXT);
		const bytes = await deletedPastGrace(v, pane);
		v.saved.set("b.md", `![[${PIC1.toUpperCase()}]]\n`);
		pane.undo();
		await settle();
		expect(pane.text()).toBe(NOTE_TEXT);
		expect(v.svgs.has(PIC1), "a picture was written at a name another note names in another case").toBe(false);
		expect(v.trashCopies(B1), "the page came out of the ink trash").toEqual([bytes]);
	});

	it("block 1 live after its line left and the grace ended, a link of another note pasted, taken out, then undone: no picture written, block 1 byte-same", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		const foreign = "other.block1.svg";
		pane.put(`![[${foreign}]]\n`, "input.paste");
		await settle();
		pane.takeLine(`![[${foreign}]]`, "delete.backward");
		await settle();
		pane.undo();
		await settle();
		expect(pane.text(), "premise: the undo brought the pasted link back").toContain(`![[${foreign}]]`);
		expect(v.svgs.has(foreign), "a picture was written at the link of another note").toBe(false);
		expectKept(v, bytes, picture1);
	});

	it("a note renamed since, another note names the old picture name after the grace: the undo writes no picture", async () => {
		const v = await renamedVault();
		const pane = new Pane(v, RENAMED, NOTE_TEXT);
		const bytes = await deletedPastGrace(v, pane);
		v.saved.set("b.md", `${EMBED1}\n`);
		pane.undo();
		await settle();
		expect(pane.text()).toBe(NOTE_TEXT);
		expect(v.svgs.has(PIC1), "a picture was written that the other note shows too").toBe(false);
		expect(v.trashCopies(B1), "the page came out of the ink trash").toEqual([bytes]);
	});
});

describe("B1: a copy and paste of a block line in the same note makes a copy", () => {
	it("a new number, page and picture; the strokes byte-same; the first block unchanged; the pasted embed waits undrawn meanwhile", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		const firstPicture = v.svgs.get(PIC1);
		pane.put(`${EMBED1}\n`, "input.paste");
		expect(pane.waiting(), "the pasted embed does not wait").toBe(1);
		expect(pane.drawn(), "the pasted embed drew as a second block of the same page").toEqual([EMBED1]);
		await settle();
		expect(pane.text(), "the pasted embed does not show the copy").toBe(`${NOTE_TEXT}![[${PIC2}]]\n`);
		expect(readSvgCopyMarker(v.svgs.get(PIC2) ?? "")?.pageId, "the copy picture does not name the copy").toBe(B2);
		expect(await v.strokesOf(B2), "the copy strokes are not byte-same").toBe(await v.strokesOf(B1));
		expect(v.livePage(B1), "the first block page changed").toBe(bytes);
		expect(v.svgs.get(PIC1), "the first block picture changed").toBe(firstPicture);
		expect(pane.drawn(), "both blocks draw once the copy is in").toEqual([EMBED1, `![[${PIC2}]]`]);
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it.each([
		["at once", 0],
		["in longer than the history joins edits in", 600],
	])("the copy made %s: one undo takes the pasted embed out, and the copy whose link was in the note stays live byte-same after the grace", async (_name, delay) => {
		const v = await vaultWith();
		v.makeDelay = delay;
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(pane.text(), "premise: the copy is in").toBe(`${NOTE_TEXT}![[${PIC2}]]\n`);
		const copy = { page: v.livePage(B2), picture: v.svgs.get(PIC2) };
		pane.undo();
		expect(pane.text(), "one undo did not take the pasted embed out").toBe(NOTE_TEXT);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expectCopyKept(v, B2, PIC2, copy);
		expect(v.trashed).toEqual([]);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("the pasted embed taken out while its copy is made: no link changes, and the copy goes after the grace", async () => {
		const v = await vaultWith();
		v.makeDelay = 600;
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.put(`${EMBED1}\n`, "input.paste");
		await vi.advanceTimersByTimeAsync(100);
		const pasted = pane.state.doc.line(pane.state.doc.lines - 1);
		pane.dispatch({ changes: { from: pasted.from, to: pasted.to + 1 }, userEvent: "delete.backward" });
		await settle();
		expect(pane.text(), "a link changed for an embed no longer there").toBe(NOTE_TEXT);
		expect(v.livePage(B2), "premise: the copy was made").toBeDefined();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expect(v.livePage(B2), "the copy no note shows stayed").toBeUndefined();
		expect(v.trashed).toEqual([PIC2]);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("something typed before the copy is in, then an undo: the typing goes, the two embeds show two pages with the strokes byte-same, and the next undo takes the pasted embed out; both copies stay live byte-same", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.put(`${EMBED1}\n`, "input.paste");
		pane.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
		await settle();
		expect(pane.text(), "premise: the copy is in").toBe(`x${NOTE_TEXT}![[${PIC2}]]\n`);
		const first = { page: v.livePage(B2), picture: v.svgs.get(PIC2) };
		pane.undo();
		await settle();
		expect(pane.text(), "the undo did not take the typing out, or the pasted embed shows no copy of its own").toBe(`${NOTE_TEXT}![[${PIC3}]]\n`);
		expect(new Set(v.shownPages()).size, "two live embeds show one page after the undo").toBe(v.shownPages().length);
		expect(await v.strokesOf(B3), "the copy strokes are not byte-same").toBe(await v.strokesOf(B1));
		const second = { page: v.livePage(B3), picture: v.svgs.get(PIC3) };
		pane.undo();
		await settle();
		expect(pane.text(), "the next undo did not take the pasted embed out").toBe(NOTE_TEXT);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expectCopyKept(v, B2, PIC2, first);
		expectCopyKept(v, B3, PIC3, second);
		expect(v.trashed).toEqual([]);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("a click moved the cursor before the copy is in, then an undo: the undo goes on past the link change and takes the pasted embed out; the copy stays live byte-same", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.put(`${EMBED1}\n`, "input.paste");
		pane.dispatch({ selection: { anchor: 0 }, userEvent: "select.pointer" });
		await settle();
		expect(pane.text(), "premise: the copy is in").toBe(`${NOTE_TEXT}![[${PIC2}]]\n`);
		const copy = { page: v.livePage(B2), picture: v.svgs.get(PIC2) };
		pane.undo();
		await settle();
		expect(pane.text(), "the undo stopped at the link change").toBe(NOTE_TEXT);
		expect(v.livePage(B3), "the undo made a new copy").toBeUndefined();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expectCopyKept(v, B2, PIC2, copy);
		expect(v.trashed).toEqual([]);
		expect(v.livePage(B1)).toBe(bytes);
	});

	it("an undo of a paste whose link change is in its step takes the paste out alone: the step below stays", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		pane.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(pane.text(), "premise: the copy is in").toBe(`x${NOTE_TEXT}![[${PIC2}]]\n`);
		pane.undo();
		await settle();
		expect(pane.text(), "the undo took more than the paste out").toBe(`x${NOTE_TEXT}`);
	});

	it("a change from the file that brings a second embed in makes no copy and changes no text", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		pane.put(`${EMBED1}\n`, null);
		await settle();
		expect(pane.text()).toBe(`${NOTE_TEXT}${EMBED1}\n`);
		expect(v.livePage(B2), "a copy was made for a change the user did not make").toBeUndefined();
	});
});

describe("B2: the same paste into another note makes a copy with that note id", () => {
	it("a note with an id", async () => {
		const v = await vaultWith();
		new Pane(v, "note.md", NOTE_TEXT);
		const other = new Pane(v, "other.md", "other\n");
		const bytes = v.livePage(B1);
		other.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(other.text()).toBe("other\n![[other.block1.svg]]\n");
		expect(readSvgCopyMarker(v.svgs.get("other.block1.svg") ?? "")?.pageId).toBe(`${OTHER_ID}.block1`);
		expect(await v.strokesOf(`${OTHER_ID}.block1`)).toBe(await v.strokesOf(B1));
		expect(v.livePage(B1)).toBe(bytes);
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it("a note with no id gets one, as a first stroke gives it", async () => {
		const v = await vaultWith();
		const bare = new Pane(v, "bare.md", "bare\n");
		bare.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(v.noteIds.get("bare.md")).toBe(NEW_ID);
		expect(bare.text()).toBe("bare\n![[bare.block1.svg]]\n");
		expect(await v.strokesOf(`${NEW_ID}.block1`)).toBe(await v.strokesOf(B1));
	});
});

describe("B3: a cut and paste in one note keeps the same block; into another note it makes a copy", () => {
	it("no copy is made and nothing goes to the trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		pane.takeLine(EMBED1, "delete.cut");
		pane.put(`${EMBED1}\n`, "input.paste");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(pane.text()).toBe(`text\nafter\n${EMBED1}\n`);
		expect(v.livePage(B2), "a copy was made").toBeUndefined();
		expect(v.livePage(B1)).toBe(bytes);
		expect(v.trashed).toEqual([]);
		expect(pane.drawn()).toEqual([EMBED1]);
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it("a cut in one note and a paste in another: a copy there, strokes byte-same; the cut block stays live byte-same after the grace, nothing in any trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const other = new Pane(v, "other.md", "other\n");
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const strokes = await v.strokesOf(B1);
		pane.takeLine(EMBED1, "delete.cut");
		other.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(other.text(), "the paste in the other note is not a copy").toBe("other\n![[other.block1.svg]]\n");
		expect(readSvgCopyMarker(v.svgs.get("other.block1.svg") ?? "")?.pageId).toBe(`${OTHER_ID}.block1`);
		expect(await v.strokesOf(`${OTHER_ID}.block1`), "the copy strokes are not byte-same").toBe(strokes);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		await settle();
		expectKept(v, bytes, picture1);
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it("a cut starts no wait, and the paste after it finds none", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		pane.takeLine(EMBED1, "delete.cut");
		expect(v.keeper.isLeaving(B1), "the cut started a wait").toBe(false);
		pane.put(`${EMBED1}\n`, "input.paste");
		expect(v.keeper.isLeaving(B1), "the block waits out a grace").toBe(false);
	});
});

describe("B4: a paste into another note makes a copy; one undo puts that note back as it was", () => {
	const BARE = "bare.md";
	const BARE_TEXT = "bare\n";
	const shownId = (text: string): string | null => /^handwriting-page-id: (\S+)$/m.exec(text)?.[1] ?? null;
	const pagesIn = (v: Vault, text: string): string[] => svgEmbedsIn(text).map((e) => v.reads.peek(e.link)?.pageId ?? `none:${e.link}`);

	async function pastedBare(joinAll: boolean, claimDelay: number, text = BARE_TEXT): Promise<{ v: Vault; bare: Pane }> {
		const v = await vaultWith();
		v.claimWrites = true;
		v.claimDelay = claimDelay;
		new Pane(v, "note.md", NOTE_TEXT);
		const bare = new Pane(v, BARE, text, joinAll);
		bare.put(`${EMBED1}\n`, "input.paste");
		await settle();
		return { v, bare };
	}

	it.each([
		["a note with no id, the id lines a step of their own", false, 0, BARE_TEXT],
		["a note with no id, the id lines and the link change one step above the paste", true, 600, BARE_TEXT],
		["a note with frontmatter and no id, the id line a step of its own", false, 0, "---\ntags: a\n---\nbare\n"],
		["a note with no id that starts with a list item, the id lines cut inside the dash", false, 0, "- item\n"],
		["a note with no id that starts with a byte order mark", false, 0, "\uFEFFbare\n"],
		["a note with frontmatter and no id after a byte order mark", false, 0, "\uFEFF---\ntags: a\n---\nbare\n"],
	])("%s: one undo puts the note back byte-same, no second copy is made, and the copy whose link was in the note stays live byte-same after the grace", async (_name, joinAll, claimDelay, text) => {
		const { v, bare } = await pastedBare(joinAll, claimDelay, text);
		const bytes = v.livePage(B1);
		const copy = `${NEW_ID}.block1`;
		expect(shownId(bare.text()), "premise: the note shows the id claimed for the copy").toBe(NEW_ID);
		expect(pagesIn(v, bare.text()), "premise: the copy is in").toEqual([copy]);
		const was = { page: v.livePage(copy), picture: v.svgs.get("bare.block1.svg") };
		if (joinAll) {
			const top: { text: string | null } = { text: null };
			undo({
				state: bare.state,
				dispatch: (t) => {
					top.text = t.state.doc.toString();
				},
			});
			expect(top.text, "premise: the top step is the id lines and the link change, the paste a step below").toBe(`${text}${EMBED1}\n`);
		}
		bare.undo();
		await settle();
		expect(bare.text(), "one undo did not put the note back as it was before the paste").toBe(text);
		expect(v.livePage(`${NEW_ID}.block2`), "the undo made a second copy").toBeUndefined();
		expect(v.claimedIds, "the undo claimed another id").toEqual([NEW_ID]);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expectCopyKept(v, copy, "bare.block1.svg", was);
		expect(v.trashed, "a picture went to the trash").toEqual([]);
		expect(v.livePage(B1), "the pasted block page changed").toBe(bytes);
	});

	it("one redo after that undo: one live block again, its strokes byte-same, its page under the id the note shows", async () => {
		const { v, bare } = await pastedBare(false, 0);
		bare.undo();
		await settle();
		expect(bare.text(), "premise: the undo put the note back").toBe(BARE_TEXT);
		bare.redo();
		await settle();
		const pages = pagesIn(v, bare.text());
		const shown = shownId(bare.text());
		expect(pages.length, "the redo did not give one block").toBe(1);
		expect(shown, "the note shows no id after the redo").not.toBeNull();
		expect(noteIdOfBlock(pages[0]!), "the block page is not under the id the note shows").toBe(shown);
		expect(v.noteIds.get(BARE), "the note id read is not the one the note shows").toBe(shown);
		expect(await v.strokesOf(pages[0]!), "the strokes are not byte-same").toBe(await v.strokesOf(B1));
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it("a step that also holds an edit of the user stops the undo: that step goes, the paste below stays and shows a copy under the id the note shows", async () => {
		const v = await vaultWith();
		v.claimWrites = true;
		new Pane(v, "note.md", NOTE_TEXT);
		const bare = new Pane(v, BARE, BARE_TEXT);
		bare.put(`${EMBED1}\n`, "input.paste");
		bare.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
		await settle();
		expect(bare.text(), "premise: the copy and the id are in").toBe(`---\nhandwriting-page-id: ${NEW_ID}\n---\nxbare\n![[bare.block1.svg]]\n`);
		bare.undo();
		await settle();
		expect(bare.text(), "the undo did not take the typing out").not.toContain("xbare");
		const pages = pagesIn(v, bare.text());
		expect(pages.length, "the undo went on past the step with the typing and took the paste out").toBe(1);
		expect(noteIdOfBlock(pages[0]!), "the block page is not under the id the note shows").toBe(shownId(bare.text()));
		expect(await v.strokesOf(pages[0]!), "the strokes are not byte-same").toBe(await v.strokesOf(B1));
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it("a note with an id: one undo puts it back byte-same, no second copy is made, and the copy whose link was in the note stays live byte-same after the grace", async () => {
		const v = await vaultWith();
		v.claimWrites = true;
		new Pane(v, "note.md", NOTE_TEXT);
		const other = new Pane(v, "other.md", "other\n");
		other.put(`${EMBED1}\n`, "input.paste");
		await settle();
		expect(other.text(), "premise: the copy is in").toBe("other\n![[other.block1.svg]]\n");
		const was = { page: v.livePage(`${OTHER_ID}.block1`), picture: v.svgs.get("other.block1.svg") };
		other.undo();
		await settle();
		expect(other.text(), "one undo did not put the note back as it was before the paste").toBe("other\n");
		expect(v.livePage(`${OTHER_ID}.block2`), "the undo made a second copy").toBeUndefined();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expectCopyKept(v, `${OTHER_ID}.block1`, "other.block1.svg", was);
		expect(v.trashed, "a picture went to the trash").toEqual([]);
		expect(v.catchUps, "the note id read waited for a note whose id did not change").toEqual([]);
	});
});

describe("B5: an undo while the copy is still being made puts the note back byte-same", () => {
	const BARE = "bare.md";
	const BARE_TEXT = "bare\n";
	const shownId = (text: string): string | null => /^handwriting-page-id: (\S+)$/m.exec(text)?.[1] ?? null;
	const pagesIn = (v: Vault, text: string): string[] => svgEmbedsIn(text).map((e) => v.reads.peek(e.link)?.pageId ?? `none:${e.link}`);

	async function pasting(set: Partial<Pick<Vault, "claimDelay" | "linesDelay" | "makeDelay">>): Promise<{ v: Vault; bare: Pane }> {
		const v = await vaultWith();
		v.claimWrites = true;
		Object.assign(v, set);
		new Pane(v, "note.md", NOTE_TEXT);
		const bare = new Pane(v, BARE, BARE_TEXT);
		bare.put(`${EMBED1}\n`, "input.paste");
		await vi.advanceTimersByTimeAsync(100);
		return { v, bare };
	}

	async function putBack(v: Vault, bare: Pane): Promise<void> {
		await vi.advanceTimersByTimeAsync(5000);
		expect(bare.text(), "the undo did not put the note back byte-same").toBe(BARE_TEXT);
		bare.undo();
		await vi.advanceTimersByTimeAsync(1000);
		expect(bare.text(), "a later undo changed the note: a step of the claim was left").toBe(BARE_TEXT);
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 1000);
		expect(v.livePage(`${NEW_ID}.block1`), "a copy no note shows stayed").toBeUndefined();
		expect(v.shownPages(), "the note shows a page it never showed").toEqual([B1]);
	}

	it("an undo after the id lines are in, before the make ends: the claim is the keeper own, the paste goes too; a redo then gives one block under the id shown", async () => {
		const { v, bare } = await pasting({ makeDelay: 500 });
		expect(shownId(bare.text()), "premise: the id lines are in").toBe(NEW_ID);
		expect(pagesIn(v, bare.text()), "premise: the copy is not in yet").toEqual([B1]);
		bare.undo();
		await vi.advanceTimersByTimeAsync(5000);
		expect(bare.text(), "the undo did not put the note back byte-same").toBe(BARE_TEXT);
		expect(v.shownPages(), "a copy went live").toEqual([B1]);
		bare.redo();
		await settle();
		const pages = pagesIn(v, bare.text());
		expect(pages.length, "the redo did not give one block").toBe(1);
		expect(noteIdOfBlock(pages[0]!), "the block page is not under the id the note shows").toBe(shownId(bare.text()));
		expect(await v.strokesOf(pages[0]!), "the strokes are not byte-same").toBe(await v.strokesOf(B1));
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it("an undo before the claim: no claim is made, and a redo then gives one block under the id shown", async () => {
		const { v, bare } = await pasting({ claimDelay: 300 });
		expect(v.claimedIds, "premise: no claim yet").toEqual([]);
		bare.undo();
		await vi.advanceTimersByTimeAsync(5000);
		expect(v.claimedIds, "a claim was made for an embed that was gone").toEqual([]);
		expect(bare.text(), "the undo did not put the note back byte-same").toBe(BARE_TEXT);
		bare.redo();
		await settle();
		const pages = pagesIn(v, bare.text());
		expect(pages.length, "the redo did not give one block").toBe(1);
		expect(noteIdOfBlock(pages[0]!), "the block page is not under the id the note shows").toBe(shownId(bare.text()));
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
	});

	it.each([
		["they come in before the make ends", 200, 500],
		["they come in after the copy went", 800, 300],
	])("an undo after the claim, before its id lines come in (%s): the id lines go again, no step of them is left", async (_name, linesDelay, makeDelay) => {
		const { v, bare } = await pasting({ linesDelay, makeDelay });
		expect(v.claimedIds, "premise: the claim is made").toEqual([NEW_ID]);
		expect(shownId(bare.text()), "premise: the id lines are not in yet").toBeNull();
		bare.undo();
		await putBack(v, bare);
	});
});

describe("C1: a block line pasted long after it left a note keeps its ink", () => {
	async function renamedVault(): Promise<Vault> {
		const v = await vaultWith();
		v.noteIds.delete("note.md");
		v.noteIds.set("renamed.md", NOTE_ID);
		return v;
	}

	it("a note renamed since its block was made: the line cut, pasted in the same note 12 s later: the block draws, its page and picture byte-same, nothing in any trash", async () => {
		const v = await renamedVault();
		const pane = new Pane(v, "renamed.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		expect(pane.drawn(), "premise: the block draws before the cut").toEqual([EMBED1]);
		pane.takeLine(EMBED1, "delete.cut");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 2000);
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(pane.text(), "the pasted link changed").toBe(`text\nafter\n${EMBED1}\n`);
		expect(pane.drawn(), "the block does not draw").toEqual([EMBED1]);
		expect(v.livePage(B2), "a copy was made").toBeUndefined();
		expectKept(v, bytes, picture1);
	});

	it("the line cut in one note, pasted in another note 12 s later: a copy there with the strokes byte-same; the cut block page and picture byte-same, nothing in any trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const other = new Pane(v, "other.md", "other\n");
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const strokes = await v.strokesOf(B1);
		pane.takeLine(EMBED1, "delete.cut");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 2000);
		other.put(`${EMBED1}\n`, "input.paste");
		await settle();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(other.text(), "the paste in the other note is not a copy").toBe("other\n![[other.block1.svg]]\n");
		expect(other.drawn(), "the copy does not draw").toEqual(["![[other.block1.svg]]"]);
		expect(await v.strokesOf(`${OTHER_ID}.block1`), "the copy strokes are not byte-same").toBe(strokes);
		expectKept(v, bytes, picture1);
	});

	it.each([
		["into its own note, renamed since: the block draws", "own"],
		["into another note: a copy there with the strokes byte-same", "other"],
	])("the line cut, the plugin restarted 12 s later, then the line pasted %s; the cut block page and picture byte-same, nothing in any trash", async (_name, where) => {
		const v = await renamedVault();
		const pane = new Pane(v, "renamed.md", NOTE_TEXT);
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const strokes = await v.strokesOf(B1);
		pane.takeLine(EMBED1, "delete.cut");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 2000);
		const w = restarted(v);
		if (where === "own") {
			const again = new Pane(w, "renamed.md", pane.text());
			again.put(`${EMBED1}\n`, "input.paste");
			await settle();
			await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
			expect(again.text(), "the pasted link changed").toBe(`text\nafter\n${EMBED1}\n`);
			expect(again.drawn(), "the block does not draw").toEqual([EMBED1]);
			expect(w.livePage(B2), "a copy was made").toBeUndefined();
		} else {
			const other = new Pane(w, "other.md", "other\n");
			other.put(`${EMBED1}\n`, "input.paste");
			await settle();
			await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
			expect(other.text(), "the paste in the other note is not a copy").toBe("other\n![[other.block1.svg]]\n");
			expect(other.drawn(), "the copy does not draw").toEqual(["![[other.block1.svg]]"]);
			expect(await w.strokesOf(`${OTHER_ID}.block1`), "the copy strokes are not byte-same").toBe(strokes);
		}
		expectKept(w, bytes, picture1);
	});

	it("the line copied, then taken out by Backspace, then pasted in another note 12 s later: a copy there with the strokes byte-same; the block page and picture byte-same, nothing in any trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const other = new Pane(v, "other.md", "other\n");
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const strokes = await v.strokesOf(B1);
		const copied = pane.state.doc.lineAt(pane.text().indexOf(EMBED1)).text;
		pane.takeLine(EMBED1, "delete.backward");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 2000);
		other.put(`${copied}\n`, "input.paste");
		await settle();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(other.text(), "the paste in the other note is not a copy").toBe("other\n![[other.block1.svg]]\n");
		expect(other.drawn(), "the copy does not draw").toEqual(["![[other.block1.svg]]"]);
		expect(await v.strokesOf(`${OTHER_ID}.block1`), "the copy strokes are not byte-same").toBe(strokes);
		expectKept(v, bytes, picture1);
	});

	it("the line cut, then pasted 12 s later in another note, in its own note, and in its own note again: a copy in the other note, the block once in its own note, then a copy; the block page and picture byte-same, nothing in any trash", async () => {
		const v = await vaultWith();
		const pane = new Pane(v, "note.md", NOTE_TEXT);
		const other = new Pane(v, "other.md", "other\n");
		const bytes = v.livePage(B1);
		const picture1 = v.svgs.get(PIC1);
		const strokes = await v.strokesOf(B1);
		pane.takeLine(EMBED1, "delete.cut");
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS + 2000);
		other.put(`${EMBED1}\n`, "input.paste");
		await settle();
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		pane.put(`${EMBED1}\n`, "input.paste");
		await settle();
		await vi.advanceTimersByTimeAsync(RECYCLE_GRACE_MS * 2);
		expect(other.text(), "the other note does not show a copy").toBe("other\n![[other.block1.svg]]\n");
		expect(pane.text(), "its own note does not show the block, then a copy").toBe(`text\nafter\n${EMBED1}\n![[${PIC2}]]\n`);
		expect(other.drawn(), "the copy in the other note does not draw").toEqual(["![[other.block1.svg]]"]);
		expect(pane.drawn(), "the block and its copy do not draw").toEqual([EMBED1, `![[${PIC2}]]`]);
		expect(await v.strokesOf(`${OTHER_ID}.block1`), "the copy in the other note is not byte-same").toBe(strokes);
		expect(await v.strokesOf(B2), "the copy in its own note is not byte-same").toBe(strokes);
		expect(new Set(v.shownPages()).size, "two live embeds show one page").toBe(v.shownPages().length);
		expectKept(v, bytes, picture1);
	});
});

describe("What another open note shows", () => {
	it.each([["preview", true], ["source", false]] as const)("a note open as %s, an embed of the block written into it that the pane's editor does not have: shown there %s", async (mode, shown) => {
		const { MarkdownView } = await import("obsidian"), { blockKeepHost } = await import("./BlockKeepWiring");
		const cm = { dispatch: () => undefined, state: { doc: { toString: () => "text\n" } } };
		const view = Object.assign(new (MarkdownView as unknown as new () => object)(), { file: { path: "other.md" }, editor: { cm }, getMode: () => mode, getViewData: () => (mode === "preview" ? `text\n${EMBED1}\n` : cm.state.doc.toString()) });
		const app = { workspace: { getLeavesOfType: () => [{ view }] }, metadataCache: { getFirstLinkpathDest: () => ({ extension: "svg", path: PIC1 }), resolvedLinks: {} } };
		expect(blockKeepHost({ app } as unknown as Parameters<typeof blockKeepHost>[0]).shownElsewhere(PIC1, "note.md")).toBe(shown);
	});
});
