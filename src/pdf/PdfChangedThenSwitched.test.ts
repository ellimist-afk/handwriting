import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import HandwritingPlugin from "../main";
import { PageStore } from "../persistence/PageStore";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PdfInkStore } from "./PdfInkStore";
import { sha256 } from "./Sha256";
import type { InkStroke } from "../ink/Stroke";

const shown = vi.hoisted(() => [] as string[]);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			shown.push(message);
		}
	}
	return { ...actual, Notice };
});

const CARRIED_NOTICE = "Handwriting: this PDF changed on disk. Your ink was carried over to its new version.";

let OP_MS = 5;
let DIGEST_MS = 1;
let DIGEST_MS_PER_KIB: number | null = null;
const SETTLE_MS = 1_000;
const WHOLE_A_MS = 80;
const SLOW_HEAD_MS = 300;
const FAST_HEAD_MS = 1;
const SWITCH_AT_MS = 10;

const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const desktopApp = Platform.isDesktopApp;
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	shown.length = 0;
	OP_MS = 5;
	DIGEST_MS = 1;
	DIGEST_MS_PER_KIB = null;
	vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (_algorithm, data) => {
		const bytes = new Uint8Array(data as ArrayBuffer);
		const out = sha256(bytes);
		await after(DIGEST_MS_PER_KIB === null ? DIGEST_MS : Math.max(1, Math.ceil((bytes.byteLength / 1024) * DIGEST_MS_PER_KIB)));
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
const ids = (strokes: readonly InkStroke[]) => strokes.map((s) => s.id);

async function drive<T>(work: Promise<T>, ms = 10_000): Promise<T> {
	work.catch(() => {});
	await vi.advanceTimersByTimeAsync(ms);
	return work;
}

function oneQueue(opMs: (label: string) => number) {
	let tail: Promise<unknown> = Promise.resolve();
	function run<T>(label: string, op: () => Promise<T>): Promise<T> {
		const step = async () => {
			await after(opMs(label));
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

type Pane = { root: HTMLElement; leaf: { view: { file: { path: string }; containerEl: HTMLElement } }; id: string };

function session(platform: "desktop" | "mobile") {
	const adapter = new FakeAdapter() as FakeAdapter & {
		list(folder: string): Promise<{ files: string[]; folders: string[] }>;
		getFullPath?: (path: string) => string;
	};
	adapter.list = async (folder) => ({
		files: [...adapter.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	const pdfs = new Map([["A.pdf", pdf("a", 70000)], ["B.pdf", pdf("b", 3000)]]);
	const queue = oneQueue((label) => (label === "readBinary A.pdf" ? WHOLE_A_MS : OP_MS));
	for (const name of ["exists", "read", "write", "rename", "remove", "mkdir", "stat", "list"] as const) {
		const own = (adapter[name] as (...args: unknown[]) => Promise<unknown>).bind(adapter);
		(adapter as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => queue.run(`${name} ${String(args[0])}`, () => own(...args));
	}
	const readBinary = (file: { path: string }) => queue.run(`readBinary ${file.path}`, async () => pdfs.get(file.path)!.slice().buffer);
	const events: string[] = [];
	let slowHead: string | null = null;
	Platform.isDesktopApp = platform === "desktop";
	if (platform === "desktop") {
		adapter.getFullPath = (path) => `/vault/${path}`;
		vi.stubGlobal("require", (mod: string) => {
			if (mod !== "fs") throw new Error(`no ${mod} here`);
			return {
				promises: {
					open: async (full: string) => {
						const path = full.slice("/vault/".length);
						const file = pdfs.get(path)!;
						return {
							read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
								await after(path === slowHead ? SLOW_HEAD_MS : FAST_HEAD_MS);
								events.push(`head read ${path}`);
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
	}
	const store = new PageStore({ vault: { adapter } } as never);
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id, options) => store.load(id, options),
		schedule: (id, data) => store.schedule(id, data),
		notice: () => {},
		prepareExternalAdoption: (id, outgoing) => store.prepareExternalAdoption(id, outgoing, "pdf"),
		acceptExternalAdoption: (prepared) => store.acceptExternalAdoption(prepared),
	});
	const ensureLoaded = pdfStore.ensureLoaded.bind(pdfStore);
	pdfStore.ensureLoaded = async (id: string) => {
		const loaded = await ensureLoaded(id);
		events.push(`loaded ${id}`);
		return loaded;
	};
	const leaves: Pane["leaf"][] = [];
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
		const path = (args[0] as Pane["leaf"]).view.file.path;
		const done = resolve.apply(this, args);
		resolutions.push(done);
		done.then(() => events.push(`identified ${path}`), () => {});
		return done;
	};
	const passes: { panes: ReadonlySet<HTMLElement> | null | undefined; done: Promise<void> }[] = [];
	const check = plugin.onPdfModified as (...args: unknown[]) => Promise<void>;
	plugin.onPdfModified = function (this: unknown, ...args: unknown[]) {
		const done = check.apply(this, args);
		passes.push({ panes: args[1] as ReadonlySet<HTMLElement> | null | undefined, done });
		return done;
	};
	async function open(path: string): Promise<Pane> {
		const root = { isConnected: true } as unknown as HTMLElement;
		const controller = { refresh() {}, refreshStrip() {}, forgetHistory() {}, idle: true };
		const leaf = { view: { file: { path }, containerEl: root } };
		leaves.push(leaf);
		plugin.pdfFiles.set(root, path);
		plugin.pdfInk.set(root, controller);
		await drive(plugin.resolvePdfId(leaf, root, controller));
		const id = plugin.pdfIds.get(root) as string;
		expect(id, "production resolution must bind a PDF identity").toMatch(/^pdf-[0-9a-f]+(?:-\d+)?$/);
		return { root, leaf, id };
	}
	function switchTo(pane: Pane, path: string) {
		events.push(`switch to ${path}`);
		pane.leaf.view.file = { path };
		plugin.syncPdfControllers();
	}
	function rename(pane: Pane, to: string) {
		const from = pane.leaf.view.file.path;
		events.push(`rename to ${to}`);
		pdfs.set(to, pdfs.get(from)!);
		pdfs.delete(from);
		pane.leaf.view.file.path = to;
		pdfStore.notePdfRenamed(from, to);
		for (const [root, p] of plugin.pdfFiles as Map<HTMLElement, string>) {
			if (p !== from) continue;
			plugin.pdfFiles.set(root, to);
			const id = plugin.pdfIds.get(root);
			if (id) pdfStore.renamePath(id, from, to);
		}
		plugin.movePdfModifiedOnRename(from, to);
	}
	function change() {
		const changed = pdfs.get("A.pdf")!.slice();
		changed[100] = changed[100] === 121 ? 122 : 121;
		pdfs.set("A.pdf", changed);
	}
	return {
		adapter, pdfs, events, store, pdfStore, plugin, open, switchTo, rename, change, resolutions, passes,
		slowHeadFor: (path: string | null) => (slowHead = path),
		saved: (id: string) => adapter.files.get(store.path(id)) ?? null,
	};
}

async function changeCheckWithSwitch(s: ReturnType<typeof session>, pane: Pane | null) {
	shown.length = 0;
	const pass = s.plugin.onPdfModified("A.pdf");
	await vi.advanceTimersByTimeAsync(SWITCH_AT_MS);
	if (pane) s.switchTo(pane, "B.pdf");
	await drive(pass);
	await drive(Promise.all(s.resolutions));
	await drive(s.store.flush());
}

function expectNothingCarriedInto(s: ReturnType<typeof session>, b: string, was: string, carriedOnA: boolean) {
	expect(b, "precondition: the switched pane is on B's own id").not.toBe(was);
	expect.soft(ids(s.pdfStore.strokes(b)), "B shows the old PDF's ink: carry only into the id this resolution set").toEqual([]);
	expect.soft(s.saved(b), "the old PDF's ink was saved to B's ink file: carry only into the id this resolution set").toBeNull();
	if (carriedOnA) expect.soft(shown.filter((m) => m === CARRIED_NOTICE), "one carry on A, said once").toHaveLength(1);
	else expect.soft(shown, "the user was told the old ink was carried over, and no pane on A had it carried").not.toContain(CARRIED_NOTICE);
}

const firstAt = (events: readonly string[], label: string) => events.indexOf(label);
const lastAt = (events: readonly string[], label: string) => events.lastIndexOf(label);
const inOrder = (a: number, b: number) => a >= 0 && b >= 0 && a < b;

it("desktop, one pane: switched to an un-inked PDF while the changed PDF's head read is slow, that PDF gets none of the old ink", async () => {
	const s = session("desktop");
	const pane = await s.open("A.pdf");
	s.pdfStore.commit(pane.id, stroke("a-ink"));
	await drive(s.store.flush());
	const oldFile = s.saved(pane.id);
	s.change();
	s.slowHeadFor("A.pdf");
	const from = s.events.length;
	await changeCheckWithSwitch(s, pane);
	const order = s.events.slice(from);
	expect(inOrder(lastAt(order, "identified B.pdf"), lastAt(order, "head read A.pdf")),`precondition, the order this cell models: B's open ends before A's head read; got ${order.join(", ")}`).toBe(true);
	const b = s.plugin.pdfIds.get(pane.root) as string;
	expectNothingCarriedInto(s, b, pane.id, false);
	expect.soft(s.saved(pane.id), "the old ink file is never written").toBe(oldFile);
	const again = await s.open("A.pdf");
	expect(again.id, "A's new bytes, a new ink id").not.toBe(pane.id);
	expect.soft(ids(s.pdfStore.strokes(again.id)), "A's ink did not reach A's new version at its next open").toEqual(["a-ink"]);
});

const timings = [
	{ op: 5, digest: 1 },
	{ op: 1, digest: 100 },
	{ op: 20, digest: 1 },
];

const ownInkFileTimings = [
	{ op: 5, digestPerKiB: 1 },
	{ op: 1, digestPerKiB: 3 },
	{ op: 20, digestPerKiB: 3 },
];

for (const { op, digestPerKiB } of ownInkFileTimings) {
	it(`mobile, two panes, bytes back to a version with its own ink file (op ${op} ms, digest ${digestPerKiB} ms per KiB): pane 1 switched to an un-inked PDF gets none of the old ink`, async () => {
		OP_MS = op;
		DIGEST_MS_PER_KIB = digestPerKiB;
		const s = session("mobile");
		const p1 = await s.open("A.pdf");
		const p2 = await s.open("A.pdf");
		s.pdfStore.commit(p1.id, stroke("first-version-ink"));
		await drive(s.store.flush());
		const first = s.pdfs.get("A.pdf")!;
		s.change();
		await drive(s.plugin.onPdfModified("A.pdf"));
		const second = s.plugin.pdfIds.get(p1.root) as string;
		expect(second, "precondition: the change gave A a new ink id").not.toBe(p1.id);
		expect(s.plugin.pdfIds.get(p2.root), "precondition: both panes moved").toBe(second);
		s.pdfStore.commit(second, stroke("second-version-ink"));
		await drive(s.store.flush());
		await vi.advanceTimersByTimeAsync(5000);
		expect(s.pdfStore.generation(p1.id), "precondition: the first version's record was forgotten, so its ink file is read again").toBeNull();
		s.pdfs.set("A.pdf", first);
		const from = s.events.length;
		await changeCheckWithSwitch(s, p1);
		const order = s.events.slice(from);
		const b = s.plugin.pdfIds.get(p1.root) as string;
		expect(inOrder(firstAt(order, `loaded ${b}`), lastAt(order, "identified A.pdf")),`precondition, the order this cell models: B's ink file loads before pane 2's identification ends; got ${order.join(", ")}`).toBe(true);
		expectNothingCarriedInto(s, b, second, false);
		expect(s.plugin.pdfIds.get(p2.root), "pane 2 is on the first version's id").toBe(p1.id);
		expect.soft(ids(s.pdfStore.strokes(p1.id)), "pane 2 lost the first version's ink").toEqual(["first-version-ink"]);
	});
}

for (const { op, digest } of timings) {
	it(`boundary, mobile, two panes, new bytes with no ink file (op ${op} ms, digest ${digest} ms): pane 2 ends first, nothing goes to the switched pane's PDF`, async () => {
		OP_MS = op;
		DIGEST_MS = digest;
		const s = session("mobile");
		const p1 = await s.open("A.pdf");
		const p2 = await s.open("A.pdf");
		s.pdfStore.commit(p1.id, stroke("a-ink"));
		await drive(s.store.flush());
		s.change();
		const from = s.events.length;
		await changeCheckWithSwitch(s, p1);
		const order = s.events.slice(from);
		const b = s.plugin.pdfIds.get(p1.root) as string;
		expect(inOrder(lastAt(order, "identified A.pdf"), firstAt(order, `loaded ${b}`)),`precondition, the order this cell models: pane 2's identification ends before B's ink file loads; got ${order.join(", ")}`).toBe(true);
		expectNothingCarriedInto(s, b, p1.id, true);
		const a2 = s.plugin.pdfIds.get(p2.root) as string;
		expect(a2, "pane 2 moved to A's new version").not.toBe(p1.id);
		expect(ids(s.pdfStore.strokes(a2)), "pane 2's own identification carried A's ink into A's new version").toEqual(["a-ink"]);
	});
}

it("boundary, mobile, one pane: switched during the check, the pane's read ends first and nothing is carried", async () => {
	const s = session("mobile");
	const pane = await s.open("A.pdf");
	s.pdfStore.commit(pane.id, stroke("a-ink"));
	await drive(s.store.flush());
	s.change();
	await changeCheckWithSwitch(s, pane);
	expectNothingCarriedInto(s, s.plugin.pdfIds.get(pane.root) as string, pane.id, false);
});

it("control, desktop, one pane, no switch: the slow head read still ends with the ink carried into A's new version, said once", async () => {
	const s = session("desktop");
	const pane = await s.open("A.pdf");
	s.pdfStore.commit(pane.id, stroke("a-ink"));
	await drive(s.store.flush());
	s.change();
	s.slowHeadFor("A.pdf");
	await changeCheckWithSwitch(s, null);
	const now = s.plugin.pdfIds.get(pane.root) as string;
	expect(now).not.toBe(pane.id);
	expect(ids(s.pdfStore.strokes(now))).toEqual(["a-ink"]);
	expect(shown).toEqual([CARRIED_NOTICE]);
});

it("control, mobile, two panes, no switch: both panes end on A's new version with the ink, said once", async () => {
	const s = session("mobile");
	const p1 = await s.open("A.pdf");
	const p2 = await s.open("A.pdf");
	s.pdfStore.commit(p1.id, stroke("a-ink"));
	await drive(s.store.flush());
	s.change();
	await changeCheckWithSwitch(s, null);
	const now = s.plugin.pdfIds.get(p1.root) as string;
	expect(now).not.toBe(p1.id);
	expect(s.plugin.pdfIds.get(p2.root)).toBe(now);
	expect(ids(s.pdfStore.strokes(now))).toEqual(["a-ink"]);
	expect(shown).toEqual([CARRIED_NOTICE]);
});

for (const switched of [true, false]) {
	const label = switched
		? "desktop, one pane mid-gesture at the change, asked again after the settle, then switched to an un-inked PDF during that second identification: that PDF gets none of the old ink"
		: "control, desktop, one pane mid-gesture at the change, asked again after the settle, no switch: the ink reaches A's new version, said once";
	it(label, async () => {
		const s = session("desktop");
		const pane = await s.open("A.pdf");
		s.pdfStore.commit(pane.id, stroke("a-ink"));
		await drive(s.store.flush());
		const oldFile = s.saved(pane.id);
		s.change();
		s.slowHeadFor("A.pdf");
		const controller = s.plugin.pdfInk.get(pane.root) as { idle: boolean };
		controller.idle = false;
		shown.length = 0;
		const from = s.events.length;
		await s.plugin.onPdfModified("A.pdf");
		expect(s.plugin.pdfIds.get(pane.root), "precondition: the pane mid-gesture kept its id at the first check").toBe(pane.id);
		expect(s.events.length, "precondition: the first check identified nothing").toBe(from);
		controller.idle = true;
		const checks = s.passes.length;
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		const retry = s.passes[checks];
		expect(retry, "precondition: the held pane was asked again after the settle").toBeDefined();
		expect([...(retry!.panes ?? [])], "precondition: asked again for the held pane only").toEqual([pane.root]);
		expect(s.plugin.pdfIds.get(pane.root), "precondition: the second check is identifying the pane again").toBeUndefined();
		await vi.advanceTimersByTimeAsync(SWITCH_AT_MS);
		if (switched) s.switchTo(pane, "B.pdf");
		await drive(retry!.done);
		await drive(Promise.all(s.resolutions));
		await drive(s.store.flush());
		const order = s.events.slice(from);
		if (switched) {
			expect(inOrder(lastAt(order, "identified B.pdf"), lastAt(order, "head read A.pdf")), `precondition, the order this cell models: B's open ends before A's head read; got ${order.join(", ")}`).toBe(true);
			expectNothingCarriedInto(s, s.plugin.pdfIds.get(pane.root) as string, pane.id, false);
			expect.soft(s.saved(pane.id), "the old ink file is never written").toBe(oldFile);
			const again = await s.open("A.pdf");
			expect(again.id, "A's new bytes, a new ink id").not.toBe(pane.id);
			expect.soft(ids(s.pdfStore.strokes(again.id)), "A's ink did not reach A's new version at its next open").toEqual(["a-ink"]);
		} else {
			const now = s.plugin.pdfIds.get(pane.root) as string;
			expect(now, "the second check gave the pane A's new id").not.toBe(pane.id);
			expect(ids(s.pdfStore.strokes(now)), "the held pane's ink reached A's new version").toEqual(["a-ink"]);
			expect(shown, "said once").toEqual([CARRIED_NOTICE]);
			expect(s.saved(pane.id), "the old ink file is never written").toBe(oldFile);
		}
	});
}

it("control, desktop, one pane, the file renamed during the check's slow head read: the pane still shows the changed PDF, so the ink reaches its new version, said once", async () => {
	const s = session("desktop");
	const pane = await s.open("A.pdf");
	s.pdfStore.commit(pane.id, stroke("a-ink"));
	await drive(s.store.flush());
	const oldFile = s.saved(pane.id);
	s.change();
	s.slowHeadFor("A.pdf");
	shown.length = 0;
	const from = s.events.length;
	const pass = s.plugin.onPdfModified("A.pdf");
	await vi.advanceTimersByTimeAsync(SWITCH_AT_MS);
	s.rename(pane, "C.pdf");
	expect(s.plugin.pdfPaneHoldsClaim("C.pdf"), "precondition: the pane being identified holds the claim, so the handler moves none").toBe(true);
	await drive(pass);
	await drive(Promise.all(s.resolutions));
	await drive(s.store.flush());
	const order = s.events.slice(from);
	expect(inOrder(firstAt(order, "rename to C.pdf"), lastAt(order, "head read A.pdf")), `precondition: renamed inside A's head read; got ${order.join(", ")}`).toBe(true);
	const now = s.plugin.pdfIds.get(pane.root) as string;
	expect(s.plugin.pdfFiles.get(pane.root), "the pane is on the new name").toBe("C.pdf");
	expect(now, "the check gave the pane the new bytes' id").not.toBe(pane.id);
	expect(ids(s.pdfStore.strokes(now)), "the renamed pane's ink reached its new version").toEqual(["a-ink"]);
	expect(shown, "said once").toEqual([CARRIED_NOTICE]);
	expect(s.saved(pane.id), "the old ink file is never written").toBe(oldFile);
});

const digestRates = [
	{ rate: 3, name: "slow, 3 ms per KiB", bFirst: true },
	{ rate: 1 / 64, name: "fast, 1 ms each", bFirst: false },
];

for (const { rate, name, bFirst } of digestRates) {
	it(`pin, mobile, two panes, new bytes with no ink file, the digest growing with the head's size (${name}): nothing goes to the switched pane's PDF, pane 2 has the ink`, async () => {
		const s = session("mobile");
		const p1 = await s.open("A.pdf");
		const p2 = await s.open("A.pdf");
		s.pdfStore.commit(p1.id, stroke("a-ink"));
		await drive(s.store.flush());
		s.change();
		DIGEST_MS_PER_KIB = rate;
		const from = s.events.length;
		await changeCheckWithSwitch(s, p1);
		const order = s.events.slice(from);
		const b = s.plugin.pdfIds.get(p1.root) as string;
		const bLoaded = firstAt(order, `loaded ${b}`);
		const pane2Ended = lastAt(order, "identified A.pdf");
		expect(bFirst ? inOrder(bLoaded, pane2Ended) : inOrder(pane2Ended, bLoaded), `precondition, the order this cell models: ${bFirst ? "B's ink file loads before pane 2's identification ends" : "pane 2's identification ends before B's ink file loads"}; got ${order.join(", ")}`).toBe(true);
		expectNothingCarriedInto(s, b, p1.id, true);
		const a2 = s.plugin.pdfIds.get(p2.root) as string;
		expect(a2, "pane 2 moved to A's new version").not.toBe(p1.id);
		expect(ids(s.pdfStore.strokes(a2)), "pane 2's own identification carried A's ink into A's new version").toEqual(["a-ink"]);
	});
}
