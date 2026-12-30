import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as string[]);

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			notices.push(message);
		}
	},
}));

import HandwritingPlugin from "../main";
import { TFile, Notice } from "obsidian";
import pluginSettingsSource from "../settings/PluginSettings.ts?raw";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { familyOf } from "./PdfIdentity";
import { parsePage, serializePage } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";

const source = pluginSettingsSource.replace(/\r\n/g, "\n");
const hostStart = "\t\tthis.pdfStore.attachHost({";
expect(source.split(hostStart)).toHaveLength(2);
const hostAt = source.indexOf(hostStart);
const hostEnd = source.indexOf("\n\t\t});", hostAt);
expect(hostEnd).toBeGreaterThan(hostAt);
const installPdfHost = new Function("Notice", "blockNotice", source.slice(hostAt, hostEnd + "\n\t\t});".length));

function stroke(x: number, id: string): InkStroke {
	return {
		id,
		page: 1,
		tool: "pen",
		color: "#111111",
		width: 2,
		createdAt: 0,
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 10, width: 10, height: 10 },
	};
}

const sessions: { pdfStore: PdfInkStore }[] = [];

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	notices.length = 0;
});
afterEach(() => {
	for (const s of sessions.splice(0)) s.pdfStore.cancelPendingDeletes();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const otherBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog /Other true >> endobj\n" + "y".repeat(6000) + "\n%%EOF\n");

function vault() {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
	};
	adapter.list = async (folder: string) => {
		const files = [...adapter.files.keys()].filter(
			(p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")
		);
		return { files, folders: [] };
	};
	const pdfBytes = new TextEncoder().encode(
		"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n" + "x".repeat(5000) + "\n%%EOF\n"
	);
	const bytesAt = new Map<string, Uint8Array>();
	const files = new Set<string>();
	const local = new Map<string, unknown>();
	function sidecar(id: string) {
		const bytes = adapter.files.get(`.handwriting/${id}.json`);
		return bytes === undefined ? undefined : parsePage(bytes, id).data;
	}
	function trashInk(): string[][] {
		return [...adapter.files.entries()]
			.filter(([p]) => p.includes("/trash/"))
			.map(([p, bytes]) => parsePage(bytes, p).data.strokes.map((s) => s.id));
	}
	return { adapter, pdfBytes, bytesAt, files, local, sidecar, trashInk };
}

type Vault = ReturnType<typeof vault>;

function fileFields(path: string) {
	return {
		path,
		extension: path.split(".").pop(),
		name: path.split("/").pop(),
		basename: path.replace(/\.[^.]+$/, ""),
	};
}

function pdfFile(path: string): TFile {
	return Object.assign(new TFile(), fileFields(path));
}

function hold() {
	const gate = { held: false, release: (): void => {}, reach: (): void => {} };
	const reached = new Promise<void>((done) => (gate.reach = done));
	const released = new Promise<void>((done) => (gate.release = done));
	return { gate, reached, released };
}

function session(v: Vault) {
	const store = new PageStore({ vault: { adapter: v.adapter } } as never);
	const pdfStore = new PdfInkStore();
	sessions.push({ pdfStore });
	const vaultOn = new Map<string, ((...a: unknown[]) => unknown)[]>();
	const leaves: { view: { file: TFile; containerEl: HTMLElement } }[] = [];
	const heads = new Map<TFile, ReturnType<typeof hold>>();
	const app = {
		vault: {
			adapter: v.adapter,
			getFiles: () => [...v.files].map((path) => ({ path, extension: "pdf" })),
			readBinary: async (file: TFile) => {
				const h = heads.get(file);
				if (h && !h.gate.held) {
					h.gate.held = true;
					h.gate.reach();
					await h.released;
				}
				return (v.bytesAt.get(file.path) ?? v.pdfBytes).slice().buffer;
			},
			getFileByPath: (p: string) => (v.files.has(p) ? { path: p, extension: "pdf" } : null),
			on: (name: string, handler: (...a: unknown[]) => unknown) => {
				vaultOn.set(name, [...(vaultOn.get(name) ?? []), handler]);
				return {};
			},
		},
		workspace: { layoutReady: true, getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) },
		loadLocalStorage: (key: string) => v.local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => {
			if (value === null) v.local.delete(key);
			else v.local.set(key, value);
		},
	};
	const plugin = Object.create(HandwritingPlugin.prototype) as any;
	Object.assign(plugin, {
		app,
		store,
		pdfStore,
		pdfInk: new Map(),
		pdfIds: new Map(),
		pdfFiles: new Map(),
		registerEvent: () => {},
		register: () => {},
	});
	const moves: Promise<void>[] = [];
	const moveClaim = HandwritingPlugin.prototype.movePdfClaimOnRename;
	plugin.movePdfClaimOnRename = (file: TFile, oldPath: string) => {
		const move = moveClaim.call(plugin, file, oldPath);
		moves.push(move);
		return move;
	};
	const moveBeside = HandwritingPlugin.prototype.movePdfClaimsBesidePane as ((...a: unknown[]) => Promise<void>) | undefined;
	if (moveBeside) {
		plugin.movePdfClaimsBesidePane = (...a: unknown[]) => {
			const move = moveBeside.apply(plugin, a);
			moves.push(move);
			return move;
		};
	}
	installPdfHost.call(plugin, Notice, (m: string) => new Notice(m));
	plugin.onloadVaultEvents();
	function start(path: string, opts: { holdHead?: boolean } = {}) {
		expect(v.files.has(path), `precondition: ${path} exists in the vault`).toBe(true);
		const file = pdfFile(path);
		const head = opts.holdHead ? hold() : undefined;
		if (head) heads.set(file, head);
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, forgetHistory() {}, unmount() {}, idle: true };
		const leaf = { view: { file, containerEl: root } };
		leaves.push(leaf);
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		const done = plugin.resolvePdfId(leaf, root, controller) as Promise<void>;
		return { root, file, head, done };
	}
	async function open(path: string) {
		const pane = start(path);
		await pane.done;
		return { root: pane.root, id: plugin.pdfIds.get(pane.root) as string };
	}
	function holdPaneLoad(root: HTMLElement) {
		const h = hold();
		const load = store.load.bind(store);
		store.load = (async (id: string, ...rest: unknown[]) => {
			if (!h.gate.held && id === plugin.pdfIds.get(root)) {
				h.gate.held = true;
				h.gate.reach();
				await h.released;
			}
			return (load as (...a: unknown[]) => Promise<unknown>)(id, ...rest);
		}) as typeof store.load;
		return h;
	}
	function close(root: HTMLElement) {
		const at = leaves.findIndex((l) => l.view.containerEl === root);
		if (at >= 0) leaves.splice(at, 1);
		(root as unknown as { isConnected: boolean }).isConnected = false;
		plugin.pdfInk.delete(root);
		plugin.pdfIds.delete(root);
		plugin.pdfFiles.delete(root);
	}
	function draw(id: string, s: InkStroke) {
		pdfStore.replaceAll(id, [...pdfStore.strokes(id), s]);
	}
	async function deleteFile(path: string) {
		v.files.delete(path);
		await plugin.onFileDeleted(pdfFile(path));
	}
	async function createFile(path: string) {
		v.files.add(path);
		for (const handler of vaultOn.get("create") ?? []) await handler(pdfFile(path));
	}
	async function hearRename(from: string, to: string): Promise<{ moves: Promise<unknown> }> {
		expect(v.files.has(from), `precondition: ${from} exists before the rename`).toBe(true);
		expect(vaultOn.get("rename")?.length, "precondition: the plugin listens for renames").toBeGreaterThan(0);
		v.files.delete(from);
		v.files.add(to);
		const bytes = v.bytesAt.get(from);
		v.bytesAt.delete(from);
		if (bytes) v.bytesAt.set(to, bytes);
		else v.bytesAt.delete(to);
		const file = leaves.find((l) => l.view.file.path === from)?.view.file ?? pdfFile(from);
		Object.assign(file, fileFields(to));
		for (const handler of vaultOn.get("rename") ?? []) await handler(file, from);
		return { moves: Promise.all(moves.splice(0)) };
	}
	async function renameFile(from: string, to: string) {
		await (await hearRename(from, to)).moves;
	}
	function claimMovesOf(id: string): [string, string][] {
		const seen: [string, string][] = [];
		const renamePath = pdfStore.renamePath.bind(pdfStore);
		pdfStore.renamePath = ((i: string, from: string, to: string, ...rest: unknown[]) => {
			if (i === id) seen.push([from, to]);
			return (renamePath as (...a: unknown[]) => void)(i, from, to, ...rest);
		}) as typeof pdfStore.renamePath;
		return seen;
	}
	function markedClaimMovesOf(id: string): [string, string, string][] {
		const seen: [string, string, string][] = [];
		const renamePath = pdfStore.renamePath.bind(pdfStore);
		pdfStore.renamePath = ((i: string, from: string, to: string, missed?: boolean) => {
			if (i === id) seen.push([from, to, missed ? "passed over" : "moved"]);
			return renamePath(i, from, to, missed);
		}) as typeof pdfStore.renamePath;
		return seen;
	}
	async function settled() {
		await Promise.all(moves.splice(0));
		await pdfStore.settle();
		await store.flush();
	}
	return { store, pdfStore, plugin, start, open, holdPaneLoad, close, draw, deleteFile, createFile, hearRename, renameFile, claimMovesOf, markedClaimMovesOf, settled };
}

type Session = ReturnType<typeof session>;

const OLD = "Notes/Lecture.pdf";
const NEW = "Notes/Lecture annotated.pdf";
const COPY = "Notes/Lecture copy.pdf";
const ONTO = "Archive/Handout.pdf";
const ELSEWHERE = "Archive/Other.pdf";
const OWED_KEY = "handwriting-pdf-owed-leaves";
const CARRIED = "Handwriting: this PDF changed on disk. Your ink was carried over to its new version.";

function liveInkFiles(v: Vault): string[] {
	return [...v.adapter.files.keys()]
		.map((p) => /^\.handwriting\/([^/]+)\.json$/.exec(p)?.[1])
		.filter((id): id is string => id !== undefined)
		.sort();
}

function claimersOnDisk(v: Vault, path: string): string[] {
	return liveInkFiles(v).filter((id) => v.sidecar(id)?.pdfPaths?.includes(path) === true);
}

function inkOf(v: Vault, id: string): string[] {
	return (v.sidecar(id)?.strokes ?? []).map((x) => x.id).sort();
}

function listFirst(s: Session, first: string) {
	const list = s.store.listIds.bind(s.store);
	s.store.listIds = (async (prefix: string) => {
		const ids = [...(await list(prefix))].sort();
		return [...ids.filter((i) => i === first), ...ids.filter((i) => i !== first)];
	}) as typeof s.store.listIds;
}

function writeInkFile(v: Vault, like: string, id: string, strokeId: string, claims: string[]) {
	const page = v.sidecar(like)!;
	page.pageId = id;
	page.strokes = [stroke(40, strokeId)];
	page.pdfPaths = claims;
	v.adapter.externalWrite(`.handwriting/${id}.json`, serializePage(page));
}

async function twoInksAtOld() {
	const v = vault();
	v.files.add(OLD);
	const first = session(v);
	const o = await first.open(OLD);
	first.draw(o.id, stroke(10, "own"));
	await first.store.flush();
	first.close(o.root);
	first.plugin.releasePdfId(o.id);
	await first.store.flush();
	const x = o.id;
	const x2 = `${x}-2`;
	writeInkFile(v, x, x2, "second", [OLD]);
	expect(claimersOnDisk(v, OLD), "precondition: both inks claim the PDF's name").toEqual([x, x2]);
	expect(v.local.has(OWED_KEY), "precondition: no leave is owed").toBe(false);
	return { v, x, x2 };
}

async function paneOnX(v: Vault, x: string) {
	const s = session(v);
	listFirst(s, x);
	const pane = await s.open(OLD);
	expect(pane.id, "precondition: the pane shows the first ink").toBe(x);
	expect(s.plugin.pdfPaneHoldsClaim(OLD), "precondition: a pane holds the old name's claim").toBe(true);
	return { s, pane };
}

async function reach(h: { reached: Promise<void> }, done: Promise<void>, what: string) {
	let ended = false;
	await Promise.race([h.reached, done.then(() => (ended = true))]);
	expect(ended, `precondition: the open ended before ${what}`).toBe(false);
}

function holdFirstRead(s: Session, id: string) {
	const h = hold();
	let armed = true;
	const wrap = <K extends "load" | "readPdfPaths" | "readPdfClaim">(name: K) => {
		const real = (s.store[name] as (...a: unknown[]) => Promise<unknown>).bind(s.store);
		(s.store as unknown as Record<K, unknown>)[name] = async (i: string, ...rest: unknown[]) => {
			if (armed && i === id && !h.gate.held) {
				h.gate.held = true;
				h.gate.reach();
				await h.released;
			}
			return real(i, ...rest);
		};
	};
	wrap("load");
	wrap("readPdfPaths");
	wrap("readPdfClaim");
	return { ...h, disarm: () => (armed = false) };
}

async function drain() {
	for (let i = 0; i < 1000; i++) await Promise.resolve();
}

async function madeInkedDeleted(v: Vault, s: Session, path: string, beforeDelete?: () => void) {
	v.bytesAt.set(path, otherBytes);
	await s.createFile(path);
	const made = await s.open(path);
	s.draw(made.id, stroke(70, "made"));
	await s.store.flush();
	s.close(made.root);
	s.plugin.releasePdfId(made.id);
	await s.store.flush();
	expect(v.sidecar(made.id)?.pdfPaths, "precondition: the made PDF's ink claims its name").toEqual([path]);
	beforeDelete?.();
	await s.deleteFile(path);
	const token = s.pdfStore.deletionAt(path);
	expect(token, `precondition: the deletion of ${path} waits in its grace`).toBeDefined();
	return { made, token };
}

async function settleGrace(s: Session) {
	await vi.advanceTimersByTimeAsync(10_001);
	await vi.waitFor(() => expect(s.pdfStore.pendingClaims().size).toBe(0));
	await s.store.flush();
}

async function twoInksOntoDeleted() {
	const { v, x, x2 } = await twoInksAtOld();
	const s = session(v);
	const { made: gone, token } = await madeInkedDeleted(v, s, ONTO, () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
	expect([x, x2], "precondition: the deleted PDF has its own ink").not.toContain(gone.id);
	await s.renameFile(OLD, ONTO);
	expect(s.pdfStore.deletionAt(ONTO), "precondition: the deletion waits on after the PDF is renamed onto its name, the same one").toBe(token);
	expect([...(s.pdfStore.arrivedAt(ONTO) ?? [])].sort(), "precondition: both inks of the renamed PDF came with it onto the deleted name").toEqual([x, x2]);
	await s.store.flush();
	expect(claimersOnDisk(v, ONTO), "precondition: the deleted PDF's ink and both inks of the renamed PDF claim the name").toEqual([gone.id, x, x2].sort());
	return { v, s, x, x2, gone, token };
}

const changedBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog /Version 2 >> endobj\n" + "z".repeat(5200) + "\n%%EOF\n");

async function changedWhileClosed() {
	const v = vault();
	v.files.add(OLD);
	const first = session(v);
	const o = await first.open(OLD);
	first.draw(o.id, stroke(10, "v1"));
	await first.store.flush();
	first.close(o.root);
	first.plugin.releasePdfId(o.id);
	await first.store.flush();
	const x = o.id;
	v.bytesAt.set(OLD, changedBytes);
	const s = session(v);
	notices.length = 0;
	const pane = await s.open(OLD);
	await s.settled();
	const opened = {
		freshFamily: familyOf(pane.id) !== familyOf(x),
		ink: s.pdfStore.strokes(pane.id).map((k) => k.id),
		notices: [...notices],
		olderClaims: v.sidecar(x)?.pdfPaths,
	};
	expect(opened, "precondition: the changed PDF opened on its new bytes' ink, carried v1's ink over with the notice, and v1's file still claims the old name").toEqual({
		freshFamily: true,
		ink: ["v1"],
		notices: [CARRIED],
		olderClaims: [OLD],
	});
	return { v, s, x, pane };
}

describe("a PDF renamed while a pane shows one of the two inks that claim it", () => {
	it("R: the rename moves both claims to the new name and leaves none on the old; a PDF of other bytes made at the old name opens blank, with no notice", async () => {
		const { v, x, x2 } = await twoInksAtOld();
		const { s } = await paneOnX(v, x);
		const secondInMemoryAtRename = s.pdfStore.claimedInstances((i) => i === x2).length > 0;
		await s.renameFile(OLD, NEW);
		await s.settled();
		const claims = { secondInMemoryAtRename, newClaimers: claimersOnDisk(v, NEW), oldClaimers: claimersOnDisk(v, OLD) };
		v.bytesAt.set(OLD, otherBytes);
		await s.createFile(OLD);
		notices.length = 0;
		const made = await s.open(OLD);
		await s.settled();
		expect([x, x2], "precondition: the PDF made at the old name has ink of its own").not.toContain(made.id);
		const end = {
			...claims,
			madeInk: s.pdfStore.strokes(made.id).map((k) => k.id).sort(),
			notices: [...notices],
			renamedInk: inkOf(v, x),
			secondInk: inkOf(v, x2),
		};
		console.log(`R: ${JSON.stringify(end)}`);
		expect(end, "the rename left the second ink's claim on the old name, and a PDF made there opened wearing that ink").toEqual({
			secondInMemoryAtRename: false,
			newClaimers: [x, x2],
			oldClaimers: [],
			madeInk: [],
			notices: [],
			renamedInk: ["own"],
			secondInk: ["second"],
		});
	});

	it("R2: the rename moves both claims to the new name and leaves none on the old; after a restart, a PDF of other bytes made at the old name opens blank, with no notice", async () => {
		const { v, x, x2 } = await twoInksAtOld();
		const { s, pane } = await paneOnX(v, x);
		const secondInMemoryAtRename = s.pdfStore.claimedInstances((i) => i === x2).length > 0;
		await s.renameFile(OLD, NEW);
		await s.settled();
		const claims = { secondInMemoryAtRename, newClaimers: claimersOnDisk(v, NEW), oldClaimers: claimersOnDisk(v, OLD) };
		s.close(pane.root);
		s.plugin.releasePdfId(pane.id);
		await s.store.flush();
		const later = session(v);
		v.bytesAt.set(OLD, otherBytes);
		await later.createFile(OLD);
		notices.length = 0;
		const made = await later.open(OLD);
		await later.settled();
		expect([x, x2], "precondition: the PDF made at the old name has ink of its own").not.toContain(made.id);
		const end = {
			...claims,
			madeInk: later.pdfStore.strokes(made.id).map((k) => k.id).sort(),
			notices: [...notices],
			renamedInk: inkOf(v, x),
			secondInk: inkOf(v, x2),
		};
		console.log(`R2: ${JSON.stringify(end)}`);
		expect(end, "the rename left the second ink's claim on the old name, and after a restart a PDF made there opened wearing that ink").toEqual({
			secondInMemoryAtRename: false,
			newClaimers: [x, x2],
			oldClaimers: [],
			madeInk: [],
			notices: [],
			renamedInk: ["own"],
			secondInk: ["second"],
		});
	});
});

describe("guards: what a rename with a pane must not move or end", () => {
	it("G1: a copy renamed onto the name of a deleted PDF in its grace, then renamed on with its pane open: the deleted PDF's claim on that name stays for its retirement, and its deletion waits, the same one", async () => {
		const v = vault();
		v.files.add(OLD);
		v.files.add(COPY);
		const first = session(v);
		const o = await first.open(OLD);
		first.draw(o.id, stroke(10, "deleted-ink"));
		await first.store.flush();
		first.close(o.root);
		first.plugin.releasePdfId(o.id);
		await first.store.flush();
		const deleted = o.id;
		const s = session(v);
		const copy = await s.open(COPY);
		expect(copy.id, "precondition: the copy has ink of its own").not.toBe(deleted);
		s.draw(copy.id, stroke(30, "copy-ink"));
		await s.store.flush();
		await s.deleteFile(OLD);
		expect(s.pdfStore.deletionAt(OLD), "precondition: the deletion of the old name waits in its grace").toBeDefined();
		await s.renameFile(COPY, OLD);
		await s.settled();
		const token = s.pdfStore.deletionAt(OLD);
		expect(token, "precondition: the deletion still waits after the copy is renamed onto its name").toBeDefined();
		expect(s.plugin.pdfPaneHoldsClaim(OLD), "precondition: the copy's pane holds the name's claim").toBe(true);
		expect(claimersOnDisk(v, OLD), "precondition: the deleted PDF's ink and the copy's both claim the name").toEqual([deleted, copy.id].sort());
		await s.renameFile(OLD, NEW);
		await s.settled();
		const end = {
			deletedClaims: v.sidecar(deleted)?.pdfPaths,
			deletedInk: inkOf(v, deleted),
			sameDeletion: s.pdfStore.deletionAt(OLD) === token,
			copyClaims: v.sidecar(copy.id)?.pdfPaths,
		};
		console.log(`G1: ${JSON.stringify(end)}`);
		expect(end, "the rename took the deleted PDF's claim off the name its deletion holds, or ended that deletion").toEqual({
			deletedClaims: [OLD],
			deletedInk: ["deleted-ink"],
			sameDeletion: true,
			copyClaims: [NEW],
		});
	});

	it("G2: another document renamed off the old name, its claim move held; the PDF renamed onto that name, opened, renamed on with its pane: the other document's ink is not moved with it, and goes to its own PDF's new name when its move lands", async () => {
		const v = vault();
		v.files.add(OLD);
		v.bytesAt.set(OLD, otherBytes);
		v.files.add(COPY);
		const first = session(v);
		const o = await first.open(OLD);
		first.draw(o.id, stroke(50, "other-doc"));
		await first.store.flush();
		first.close(o.root);
		first.plugin.releasePdfId(o.id);
		await first.store.flush();
		const other = o.id;
		const c = await first.open(COPY);
		first.draw(c.id, stroke(10, "own"));
		await first.store.flush();
		first.close(c.root);
		first.plugin.releasePdfId(c.id);
		await first.store.flush();
		const x = c.id;
		const x2 = `${x}-2`;
		writeInkFile(v, x, x2, "second", [COPY]);
		expect(familyOf(other), "precondition: the other document's ink is of another content family").not.toBe(familyOf(x));
		const s = session(v);
		const read = holdFirstRead(s, other);
		const { moves: otherMove } = await s.hearRename(OLD, ELSEWHERE);
		const held = await Promise.race([read.reached.then(() => true), otherMove.then(() => false)]);
		expect(held, "precondition: the other document's claim move waits at its ink file's read").toBe(true);
		await s.renameFile(COPY, OLD);
		await s.store.flush();
		expect(claimersOnDisk(v, OLD), "precondition: both inks of the PDF and the other document's ink claim the old name").toEqual([x, x2, other].sort());
		listFirst(s, x);
		const pane = await s.open(OLD);
		expect(pane.id, "precondition: the pane shows the PDF's first ink").toBe(x);
		expect(s.plugin.pdfPaneHoldsClaim(OLD), "precondition: a pane holds the old name's claim").toBe(true);
		await s.renameFile(OLD, NEW);
		await s.store.flush();
		const atRename = { otherClaims: v.sidecar(other)?.pdfPaths, renamedClaims: v.sidecar(x)?.pdfPaths };
		read.gate.release();
		await otherMove;
		await s.settled();
		const end = { atRename, otherClaims: v.sidecar(other)?.pdfPaths, otherInk: inkOf(v, other) };
		console.log(`G2: ${JSON.stringify(end)}`);
		expect(end, "the rename moved another document's ink claim with the PDF, or that document's own move did not land").toEqual({
			atRename: { otherClaims: [OLD], renamedClaims: [NEW] },
			otherClaims: [ELSEWHERE],
			otherInk: ["other-doc"],
		});
	});

	it("G3: a PDF of other bytes made at the old name after the rename, inked and deleted while a claim move of the rename waits: its deletion goes on, the same one", async () => {
		const { v, x, x2 } = await twoInksAtOld();
		const { s } = await paneOnX(v, x);
		const read = holdFirstRead(s, x2);
		const { moves } = await s.hearRename(OLD, NEW);
		expect(s.pdfStore.deletionAt(OLD), "precondition: no deletion waits at the old name at the rename").toBeUndefined();
		const heldByMove = await Promise.race([read.reached.then(() => true), moves.then(() => false)]);
		if (!heldByMove) read.disarm();
		v.bytesAt.set(OLD, otherBytes);
		await s.createFile(OLD);
		const made = await s.open(OLD);
		s.draw(made.id, stroke(70, "made"));
		await s.store.flush();
		s.close(made.root);
		s.plugin.releasePdfId(made.id);
		await s.store.flush();
		await s.deleteFile(OLD);
		const token = s.pdfStore.deletionAt(OLD);
		expect(token, "precondition: the made PDF's deletion waits in its grace").toBeDefined();
		read.gate.release();
		await moves;
		await s.settled();
		const end = { sameDeletion: s.pdfStore.deletionAt(OLD) === token, madeClaims: v.sidecar(made.id)?.pdfPaths };
		console.log(`G3: ${JSON.stringify({ heldByMove, ...end })}`);
		expect(end, "a claim move of the rename ended the deletion of a PDF made at the old name after it").toEqual({
			sameDeletion: true,
			madeClaims: [OLD],
		});
	});

	it("G4: renamed while its pane is being identified (in the head read): the pane's ink claim moves once, to the new name; once the identification ends, both inks claim the new name on disk, none the old", async () => {
		const { v, x, x2 } = await twoInksAtOld();
		const s = session(v);
		listFirst(s, x);
		const moved = s.claimMovesOf(x);
		const pane = s.start(OLD, { holdHead: true });
		await reach(pane.head!, pane.done, "its head read");
		await s.renameFile(OLD, NEW);
		expect(s.plugin.pdfIds.has(pane.root), "precondition: the pane has no id at the rename").toBe(false);
		pane.head!.gate.release();
		await pane.done;
		await s.settled();
		const end = { pane: s.plugin.pdfIds.get(pane.root), moves: moved, claims: v.sidecar(x)?.pdfPaths };
		const both = { claims: v.sidecar(x)?.pdfPaths, secondClaims: v.sidecar(x2)?.pdfPaths };
		console.log(`G4: ${JSON.stringify({ ...end, secondClaims: both.secondClaims })}`);
		expect(end, "the pane's ink claim did not move exactly once to the new name").toEqual({
			pane: x,
			moves: [[OLD, NEW]],
			claims: [NEW],
		});
		expect(both, "the rename left the second ink's claim on the old name while the pane was being identified").toEqual({
			claims: [NEW],
			secondClaims: [NEW],
		});
	});
});

describe("the renamed-onto-a-deleted-name road with a second ink, renamed again while the pane is identified", () => {
	it.fails("B1 (head read): renamed onto a deleted PDF's name in its grace, opened there, renamed again in the pane's head read: the deleted PDF's deletion waits on, the same one, and its ink goes to the trash at its grace", async () => {
		const { v, s, x, x2, gone, token } = await twoInksOntoDeleted();
		listFirst(s, x);
		const moved = s.claimMovesOf(x);
		const pane = s.start(ONTO, { holdHead: true });
		await reach(pane.head!, pane.done, "its head read");
		const { moves } = await s.hearRename(ONTO, NEW);
		expect(s.plugin.pdfIds.has(pane.root), "precondition: the pane has no id at the rename").toBe(false);
		expect(s.pdfStore.deletionAt(ONTO), "precondition: the deletion waits on at the rename, the same one").toBe(token);
		await Promise.race([moves, drain()]);
		const beforeClaimStep = { moved: [...moved], arrived: [...(s.pdfStore.arrivedAt(ONTO) ?? [])].sort() };
		pane.head!.gate.release();
		await pane.done;
		await moves;
		await s.settled();
		const atClaimStep = { sameDeletion: s.pdfStore.deletionAt(ONTO) === token };
		await settleGrace(s);
		const end = {
			...atClaimStep,
			pane: s.plugin.pdfIds.get(pane.root),
			claims: v.sidecar(x)?.pdfPaths,
			goneLive: v.adapter.files.has(`.handwriting/${gone.id}.json`),
			goneInTrash: v.trashInk().some((t) => t.includes("made")),
		};
		console.log(`B1 head: ${JSON.stringify({ beforeClaimStep, moved, secondClaims: v.sidecar(x2)?.pdfPaths, ...end })}`);
		expect(end, "a claim move of the rename, or the open's late claim move after it, ended the deleted PDF's deletion, or its ink did not reach the trash at its grace").toEqual({
			sameDeletion: true,
			pane: x,
			claims: [NEW],
			goneLive: false,
			goneInTrash: true,
		});
	});

	it("B1 (head read), later session: B1's road, the session ended, the PDF opened again: it opens on its first ink, which takes the new name beside the deleted one; the second ink and the deleted PDF's ink keep the deleted name", async () => {
		const { v, s, x, x2, gone, token } = await twoInksOntoDeleted();
		listFirst(s, x);
		const pane = s.start(ONTO, { holdHead: true });
		await reach(pane.head!, pane.done, "its head read");
		const { moves } = await s.hearRename(ONTO, NEW);
		expect(s.plugin.pdfIds.has(pane.root), "precondition: the pane has no id at the rename").toBe(false);
		expect(s.pdfStore.deletionAt(ONTO), "precondition: the deletion waits on at the rename, the same one").toBe(token);
		await Promise.race([moves, drain()]);
		pane.head!.gate.release();
		await pane.done;
		await moves;
		await s.settled();
		const sameDeletion = s.pdfStore.deletionAt(ONTO) === token;
		await settleGrace(s);
		const firstPane = s.plugin.pdfIds.get(pane.root) as string;
		const first = { pane: firstPane, paneOnDisk: v.adapter.files.has(`.handwriting/${firstPane}.json`), sameDeletion };
		s.close(pane.root);
		s.plugin.releasePdfId(firstPane);
		await s.store.flush();
		vi.useRealTimers();
		const later = session(v);
		listFirst(later, x);
		notices.length = 0;
		const again = await later.open(NEW);
		await later.settled();
		const end = {
			pane: again.id,
			paneInk: later.pdfStore.strokes(again.id).map((k) => k.id).sort(),
			claims: v.sidecar(x)?.pdfPaths,
			secondClaims: v.sidecar(x2)?.pdfPaths,
			goneLive: v.adapter.files.has(`.handwriting/${gone.id}.json`),
			goneClaims: v.sidecar(gone.id)?.pdfPaths,
			notices: [...notices],
		};
		console.log(`B1 later: ${JSON.stringify({ first, ...end })}`);
		expect(end, "the pin changed: B1 (head read)'s road opened again in a later session").toEqual({
			pane: x,
			paneInk: ["own"],
			claims: [ONTO, NEW],
			secondClaims: [ONTO],
			goneLive: true,
			goneClaims: [ONTO],
			notices: [],
		});
	});

	it("B1 (load): renamed onto a deleted PDF's name in its grace, opened there, renamed again while the pane's ink file loads: the deleted PDF's deletion waits on, the same one, and its ink goes to the trash at its grace", async () => {
		const { v, s, x, x2, gone, token } = await twoInksOntoDeleted();
		listFirst(s, x);
		const moved = s.markedClaimMovesOf(x);
		const pane = s.start(ONTO);
		const load = s.holdPaneLoad(pane.root);
		await reach(load, pane.done, "its ink file's load");
		expect(s.plugin.pdfIds.get(pane.root), "precondition: the pane chose the renamed PDF's first ink").toBe(x);
		const { moves } = await s.hearRename(ONTO, NEW);
		expect(s.pdfStore.deletionAt(ONTO), "precondition: the deletion waits on at the rename, the same one").toBe(token);
		await Promise.race([moves, drain()]);
		const beforeClaimStep = { moved: [...moved], arrived: [...(s.pdfStore.arrivedAt(ONTO) ?? [])].sort() };
		load.gate.release();
		await pane.done;
		await moves;
		await s.settled();
		const atClaimStep = { sameDeletion: s.pdfStore.deletionAt(ONTO) === token };
		await settleGrace(s);
		const end = {
			...atClaimStep,
			pane: s.plugin.pdfIds.get(pane.root),
			claims: v.sidecar(x)?.pdfPaths,
			moved,
			goneLive: v.adapter.files.has(`.handwriting/${gone.id}.json`),
			goneInTrash: v.trashInk().some((t) => t.includes("made")),
		};
		console.log(`B1 load: ${JSON.stringify({ beforeClaimStep, secondClaims: v.sidecar(x2)?.pdfPaths, ...end })}`);
		expect(end, "a claim move of the rename, or the open's claim step after it, ended the deleted PDF's deletion, or its ink did not reach the trash at its grace, or the pane's claim moves are not the base's two (the second passed over)").toEqual({
			sameDeletion: true,
			pane: x,
			claims: [NEW],
			moved: [
				[ONTO, NEW, "moved"],
				[ONTO, NEW, "passed over"],
			],
			goneLive: false,
			goneInTrash: true,
		});
	});
});

describe("the second ink's first read already running at the rename", () => {
	it("B3: a pane shows the first ink; the second ink's first read is started and held; the PDF renamed, then the read lands: both claim the new name on disk, none the old", async () => {
		const { v, x, x2 } = await twoInksAtOld();
		const { s } = await paneOnX(v, x);
		const read = holdFirstRead(s, x2);
		const running = s.pdfStore.ensureLoaded(x2);
		const reached = await Promise.race([read.reached.then(() => true), running.then(() => false)]);
		expect(reached, "precondition: the second ink's first read runs, held").toBe(true);
		expect(s.pdfStore.inkReady(x2), "precondition: the second ink's read has not landed").toBe(false);
		let atRead = false;
		const movedToRead = new Promise<void>((done) => {
			const settle = s.pdfStore.settle.bind(s.pdfStore);
			s.pdfStore.settle = ((...a: Parameters<typeof settle>) => {
				if (s.pdfStore.readOut(x2)) {
					atRead = true;
					done();
				}
				return settle(...a);
			}) as typeof settle;
		});
		const { moves } = await s.hearRename(OLD, NEW);
		await Promise.race([moves, movedToRead]);
		expect(atRead, "precondition: the rename's move came to the second ink while its read was held").toBe(true);
		read.gate.release();
		await running;
		await moves;
		await s.settled();
		const end = { newClaimers: claimersOnDisk(v, NEW), oldClaimers: claimersOnDisk(v, OLD), secondInk: inkOf(v, x2) };
		console.log(`B3: ${JSON.stringify(end)}`);
		expect(end, "the rename passed over the second ink whose read was running, and left its claim on the old name").toEqual({
			newClaimers: [x, x2],
			oldClaimers: [],
			secondInk: ["second"],
		});
	});
});

describe("named limit: an older version's ink file stays on the old name at the rename", () => {
	it("L1 (with a pane): inked, changed while closed, reopened (v1's ink carried over), renamed with its pane: v1's file still claims the old name, and a PDF of other bytes made there opens wearing v1's ink, with the notice", async () => {
		const { v, s, x, pane } = await changedWhileClosed();
		expect(s.plugin.pdfPaneHoldsClaim(OLD), "precondition: a pane holds the old name's claim").toBe(true);
		await s.renameFile(OLD, NEW);
		await s.settled();
		const claims = { olderClaims: v.sidecar(x)?.pdfPaths, renamedClaims: v.sidecar(pane.id)?.pdfPaths };
		v.bytesAt.set(OLD, otherBytes);
		await s.createFile(OLD);
		notices.length = 0;
		const made = await s.open(OLD);
		await s.settled();
		expect([x, pane.id], "precondition: the PDF made at the old name has ink of its own").not.toContain(made.id);
		const end = { ...claims, madeInk: s.pdfStore.strokes(made.id).map((k) => k.id).sort(), notices: [...notices] };
		console.log(`L1: ${JSON.stringify(end)}`);
		expect(end, "the named limit changed: an older version's ink file at the rename with a pane").toEqual({
			olderClaims: [OLD],
			renamedClaims: [NEW],
			madeInk: ["v1"],
			notices: [CARRIED],
		});
	});

	it("L2 (no pane): inked, changed while closed, reopened (v1's ink carried over), closed, renamed: v1's file still claims the old name, and a PDF of other bytes made there opens wearing v1's ink, with the notice", async () => {
		const { v, s, x, pane } = await changedWhileClosed();
		s.close(pane.root);
		s.plugin.releasePdfId(pane.id);
		await s.store.flush();
		expect(s.plugin.pdfPaneHoldsClaim(OLD), "precondition: no pane holds the old name's claim").toBe(false);
		await s.renameFile(OLD, NEW);
		await s.settled();
		const claims = { olderClaims: v.sidecar(x)?.pdfPaths, renamedClaims: v.sidecar(pane.id)?.pdfPaths };
		v.bytesAt.set(OLD, otherBytes);
		await s.createFile(OLD);
		notices.length = 0;
		const made = await s.open(OLD);
		await s.settled();
		expect([x, pane.id], "precondition: the PDF made at the old name has ink of its own").not.toContain(made.id);
		const end = { ...claims, madeInk: s.pdfStore.strokes(made.id).map((k) => k.id).sort(), notices: [...notices] };
		console.log(`L2: ${JSON.stringify(end)}`);
		expect(end, "the named limit changed: an older version's ink file at the rename with no pane").toEqual({
			olderClaims: [OLD],
			renamedClaims: [NEW],
			madeInk: ["v1"],
			notices: [CARRIED],
		});
	});
});
