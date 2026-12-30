import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { sha256 } from "./Sha256";
import type { InkStroke } from "../ink/Stroke";

const OP_MS = 5;
const DIGEST_MS = 1;
const HEAD_MS = 1;

const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const desktopApp = Platform.isDesktopApp;
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (_algorithm, data) => {
		const out = sha256(new Uint8Array(data as ArrayBuffer));
		await after(DIGEST_MS);
		return out.slice().buffer;
	});
});
afterEach(() => {
	Platform.isDesktopApp = desktopApp;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string): InkStroke {
	return {
		id, page: 1, tool: "pen", color: "#111111", width: 2, createdAt: 0,
		points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 20, y: 20, pressure: 0.5, t: 8 }],
		bbox: { x: 10, y: 10, width: 10, height: 10 },
	};
}

async function drive<T>(work: Promise<T>, ms = 10_000): Promise<T> {
	work.catch(() => {});
	await vi.advanceTimersByTimeAsync(ms);
	return work;
}

function oneQueue(opMs: number) {
	let tail: Promise<unknown> = Promise.resolve();
	function run<T>(op: () => Promise<T>): Promise<T> {
		const step = async () => {
			await after(opMs);
			return op();
		};
		const next = tail.then(step, step);
		tail = next.then(() => undefined, () => undefined);
		return next;
	}
	return { run };
}

function pdf(fill: string, length: number) {
	return new TextEncoder().encode("%PDF-1.4\n" + fill.repeat(length) + "\n%%EOF\n");
}

type Leaf = { view: { file: { path: string } | undefined; containerEl: HTMLElement } };
type Controller = { refresh(): void; refreshStrip(): void; forgetHistory(): void; idle: boolean; forgot: number };
type Pane = { root: HTMLElement; leaf: Leaf; id: string; controller: Controller };

function session() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
		getFullPath?: (path: string) => string;
	};
	adapter.list = async (folder) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const pdfs = new Map([["A.pdf", pdf("a", 70000)]]);
	const queue = oneQueue(OP_MS);
	for (const name of ["exists", "read", "write", "rename", "remove", "mkdir", "stat", "list"] as const) {
		const own = (adapter[name] as (...args: unknown[]) => Promise<unknown>).bind(adapter);
		(adapter as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => queue.run(() => own(...args));
	}
	const readBinary = (file: { path: string }) => queue.run(async () => pdfs.get(file.path)!.slice().buffer);
	Platform.isDesktopApp = true;
	adapter.getFullPath = (path) => `/vault/${path}`;
	vi.stubGlobal("require", (mod: string) => {
		if (mod !== "fs") throw new Error(`no ${mod} here`);
		return {
			promises: {
				open: async (full: string) => {
					const file = pdfs.get(full.slice("/vault/".length))!;
					return {
						read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
							await after(HEAD_MS);
							const bytes = file.subarray(position, position + length);
							buffer.set(bytes, offset);
							return { bytesRead: bytes.length };
						},
						stat: async () => ({ size: file.length }),
						close: async () => {},
					};
				},
			},
		};
	});
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const leaves: Leaf[] = [];
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app: {
			workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
			vault: { adapter, readBinary, getFileByPath: (p: string) => (pdfs.has(p) ? { path: p, extension: "pdf" } : null) },
		},
		store, pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
	});
	const resolutions: Promise<void>[] = [];
	const resolve = plugin.resolvePdfId as (...args: unknown[]) => Promise<void>;
	plugin.resolvePdfId = function (this: unknown, ...args: unknown[]) {
		const done = resolve.apply(this, args);
		resolutions.push(done);
		return done;
	};
	const passes: Promise<void>[] = [];
	const check = plugin.onPdfModified as (...args: unknown[]) => Promise<void>;
	plugin.onPdfModified = function (this: unknown, ...args: unknown[]) {
		const done = check.apply(this, args);
		passes.push(done);
		return done;
	};
	async function open(path: string): Promise<Pane> {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller: Controller = {
			refresh() {},
			refreshStrip() {},
			forgetHistory() {
				controller.forgot++;
			},
			idle: true,
			forgot: 0,
		};
		const leaf: Leaf = { view: { file: { path }, containerEl: root } };
		leaves.push(leaf);
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await drive(plugin.resolvePdfId(leaf, root, controller));
		const id = plugin.pdfIds.get(root) as string;
		expect(id, "production resolution must bind a PDF identity").toMatch(/^pdf-[0-9a-f]+(?:-\d+)?$/);
		return { root, leaf, id, controller };
	}
	function fileBack(pane: { leaf: Leaf }, path: string) {
		pane.leaf.view.file = { path };
		plugin.syncPdfControllers();
	}
	return { pdfs, store, pdfStore, plugin, open, fileBack, resolutions, passes };
}
type Session = ReturnType<typeof session>;

function version(s: Session, n: number) {
	const changed = s.pdfs.get("A.pdf")!.slice();
	changed[100] = 110 + n;
	s.pdfs.set("A.pdf", changed);
}

async function settleAll(s: Session) {
	for (let n = 0; n < 3; n++) await drive(Promise.all([...s.passes, ...s.resolutions]));
	await drive(s.store.flush());
}

it("a change check meets the view with no file, the file is back before the retry and the retry identifies the tab: the next sync on the same path asks no further check, and the tab keeps its undo", async () => {
	const s = session();
	const pane = await s.open("A.pdf");
	s.pdfStore.commit(pane.id, stroke("a-ink"));
	await drive(s.store.flush());
	version(s, 1);
	const file = pane.leaf.view.file;
	pane.leaf.view.file = undefined;
	s.plugin.onPdfModified("A.pdf");
	pane.leaf.view.file = file;
	await settleAll(s);
	const checks = s.passes.length;
	const idNow = s.plugin.pdfIds.get(pane.root);
	expect(checks, "premise: the first check and its retry ran").toBe(2);
	expect(idNow, "premise: the retry identified the tab on A's new version").not.toBe(pane.id);
	const forgot = pane.controller.forgot;

	s.fileBack(pane, "A.pdf");
	const waiting = s.plugin.pdfModifyTimers?.size ?? 0;
	await settleAll(s);
	expect.soft(waiting, "the sync left a check waiting").toBe(0);
	expect.soft(s.passes.length, "a further check ran after the sync").toBe(checks);
	expect.soft(pane.controller.forgot, "the tab's undo was forgotten after the sync").toBe(forgot);
	expect.soft(s.plugin.pdfIds.get(pane.root), "the tab stays on its id").toBe(idNow);
});
