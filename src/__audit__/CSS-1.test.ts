import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";
import postcss from "postcss";
import mainSource from "../main.ts?raw";
import applySource from "../PluginApply.ts?raw";
import onloadSource from "../PluginOnload.ts?raw";
import identitySource from "../persistence/PageIdentity.ts?raw";
import deleteAllSource from "../ink/DeleteAllInk.ts?raw";
import stylesSource from "../../styles.css?raw";
import { inlineInk } from "../inline/InkOverlay";
import { mountOverlay } from "../inline/mountRig.test.util";
import { InlineInkStore, type InlineInkHost } from "../inline/InlineInkStore";
import { installPageIdentity } from "../persistence/PageIdentity";
import type HandwritingPlugin from "../main";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { isSafePageId, type PageData, type ParseResult } from "../model/PageData";
import { isBoardInkId } from "../board/BoardId";
import type { InkStroke } from "../ink/Stroke";

const source = [mainSource, onloadSource].join("\n").replace(/\r\n/g, "\n");
const apply = applySource.replace(/\r\n/g, "\n");
const identity = identitySource.replace(/\r\n/g, "\n");

function between(startMarker: string, endMarker: string, text: string = source): string {
	expect(text.split(startMarker)).toHaveLength(2);
	const s = text.indexOf(startMarker) + startMarker.length;
	const e = text.indexOf(endMarker, s);
	expect(e).toBeGreaterThan(s);
	return text.slice(s, e);
}

const methodStart = "\tfunction applyStatusBarVisibility(this: HandwritingPlugin): void {\n";
expect(apply.split(methodStart)).toHaveLength(2);
const ms = apply.indexOf(methodStart) + methodStart.length;
const methodBody = apply.slice(ms, apply.indexOf("\n\t}\n", ms));
expect(methodBody).toContain('"handwriting-active-page"');
expect(methodBody).toContain("inlineInk.inkPresence(path)");
expect(source).toContain("const updateStatusBarClass = (): void => this.applyStatusBarVisibility();");
const methodCode = transformSync(
	`const self = this;\nself.settings = self.settings ?? { hideStatusBarOnInkedNotes: false };\nself.unloaded = self.unloaded ?? false;\nself.applyStatusBarVisibility = function () {\n${methodBody}\n};\nreturn () => self.applyStatusBarVisibility();`,
	{ loader: "ts", target: "es2022" }
).code;
const makeUpdateStatusBarClass = new Function("inlineInk", "document", methodCode);

const notePageIdNext = "\n\tfunction readableInlineId(plugin: HandwritingPlugin, file: TFile, path: string, record: NoteRecord | undefined, text: string): string | null {";
expect(identity.split(notePageIdNext)).toHaveLength(2);
const notePageIdWithTail = between(
	"\tfunction notePageId(this: HandwritingPlugin, path: string): string | null {\n",
	notePageIdNext,
	identity
);
const notePageIdBody = notePageIdWithTail.slice(0, notePageIdWithTail.lastIndexOf("\n\t}\n"));
expect(notePageIdBody.length, "notePageId does not close before readableInlineId").toBeGreaterThan(0);
expect(notePageIdWithTail.slice(notePageIdBody.length + "\n\t}\n".length).split("\n").filter((line) => line.trim() !== "" && !/^[/*]/.test(line.trim())), "code stands between notePageId and readableInlineId").toEqual([]);
expect(notePageIdBody).toContain('fm?.["handwriting-page-id"]');
const makeNotePageId = new Function(
	"isSafePageId",
	"isBoardInkId",
	transformSync(`return function notePageId(path: string): string | null {\n${notePageIdBody}\n};`, {
		loader: "ts",
		target: "es2022",
	}).code
);

expect(identity).toContain("\tasync function claimNotePageId(this: HandwritingPlugin,\n");
const claimBody = between(
	"): Promise<{ pageId: string; futureVersion?: number; content?: string }> {\n",
	"\n\t}\n\nexport function installPageIdentity",
	identity
);
expect(claimBody).toContain("const r = claimMarkdown(data, proposedId, ");
expect(claimBody).toContain("hasFrontmatterBlock(data)");
expect(claimBody).toContain("throw new UnreadableFrontmatterError();");
const methods = {} as HandwritingPlugin;
installPageIdentity(methods);

expect(source).toContain("readPageId: (path) => this.notePageId(path),");
expect(source).toContain("claimId: (path, proposedId, paste) => paste ? this.claimNotePageId(path, proposedId, undefined, paste) : this.claimNotePageId(path, proposedId),");

it("passes proof only with the explicit replacement request", async () => {
	const world = new World();
	const host = world.host();
	const call = vi.spyOn(world.plugin, "claimNotePageId");
	await host.claimId(NOTE, "first");
	expect(call.mock.calls[0]).toEqual([NOTE, "first"]);
	const proof = { take: vi.fn(() => undefined) };
	await host.claimId(NOTE, "second", proof);
	expect(call.mock.calls[1]).toEqual([NOTE, "second", undefined, proof]);
	expect(proof.take).toHaveBeenCalledWith(NOTE);
});

expect(deleteAllSource.replace(/\r\n/g, "\n")).toContain("const n = deleteAllInkOn(path);");

interface StatusRule {
	selector: string;
	display: string | null;
	topLevel: boolean;
}
const statusRules: StatusRule[] = [];
postcss.parse(stylesSource).walkRules((rule) => {
	for (const sel of rule.selectors) {
		if (!/\.status-bar\b/.test(sel)) continue;
		let display: string | null = null;
		rule.walkDecls("display", (d) => {
			display = d.value.replace(/\s*!important\s*$/, "").trim();
		});
		statusRules.push({ selector: sel.trim(), display, topLevel: rule.parent?.type === "root" });
	}
});

function statusBarHidden(bodyClasses: ReadonlySet<string>): boolean {
	let hidden = false;
	for (const r of statusRules) {
		const m = /^body((?:\.[\w-]+)*)\s+\.status-bar$/.exec(r.selector);
		if (!m) throw new Error(`unmodelled status-bar selector: ${r.selector}`);
		const need = m[1]!.split(".").filter(Boolean);
		if (need.every((c) => bodyClasses.has(c)) && r.display === "none") hidden = true;
	}
	return hidden;
}

const NOTE = "Notes/inked.md";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2.2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	} as InkStroke;
}

function frontmatterOf(content: string): Record<string, unknown> | undefined {
	const parsed = parseMarkdownPage(content);
	if (parsed.frontmatter.length === 0) return undefined;
	const fm: Record<string, unknown> = {};
	for (const line of parsed.frontmatter) {
		const m = /^([^:]+):\s*(.*)$/.exec(line);
		if (m) fm[m[1]!.trim()] = m[2]!.trim().replace(/^"(.*)"$/, "$1");
	}
	return fm;
}

class World {
	contents = new Map<string, string>([[NOTE, "Some prose.\n"]]);
	sidecars = new Map<string, PageData>();
	file = { path: NOTE, extension: "md" };
	active: { path: string; extension: string } | null = this.file;
	body = new Set<string>();
	plugin: any;
	constructor() {
		const world = this;
		this.plugin = {
			settings: { hideStatusBarOnInkedNotes: true },
			app: {
				vault: {
					getFileByPath: (p: string) => (p === NOTE ? world.file : null),
					process: async (file: { path: string }, fn: (data: string) => string) => {
						const next = fn(world.contents.get(file.path)!);
						world.contents.set(file.path, next);
						return next;
					},
				},
				metadataCache: {
					getFileCache: (file: { path: string }) => {
						const c = world.contents.get(file.path);
						return c === undefined ? null : { frontmatter: frontmatterOf(c) };
					},
				},
				workspace: { getActiveFile: () => world.active },
			},
			warnUnusablePageId: () => {},
			pageIds: { register: () => ({ kind: "registered" }) },
			persistOwners: () => {},
		};
	}
	host(): InlineInkHost {
		const notePageId = makeNotePageId(isSafePageId, isBoardInkId).bind(this.plugin);
		this.plugin.claimNotePageId = methods.claimNotePageId.bind(this.plugin);
		return {
			readPageId: (path) => notePageId(path),
			claimId: (path, proposedId, paste) => paste ? this.plugin.claimNotePageId(path, proposedId, undefined, paste) : this.plugin.claimNotePageId(path, proposedId),
			loadSidecar: async (id): Promise<ParseResult | null> => {
				const p = this.sidecars.get(id);
				return p ? ({ data: structuredClone(p), recovered: false, damaged: false } as ParseResult) : null;
			},
			scheduleSidecar: (id, page) => {
				this.sidecars.set(id, structuredClone(page));
			},
			notify: () => {},
		};
	}
	updateStatusBarClass(store: InlineInkStore): void {
		const doc = {
			body: {
				classList: {
					toggle: (cls: string, force: boolean) => {
						if (force) this.body.add(cls);
						else this.body.delete(cls);
						return force;
					},
					remove: (cls: string) => void this.body.delete(cls),
				},
			},
		};
		makeUpdateStatusBarClass.call(this.plugin, store, doc)();
	}
	statusBarHidden(): boolean {
		return statusBarHidden(this.body);
	}
}

async function drawOneStrokeThenDeleteAll(world: World): Promise<InlineInkStore> {
	const store = new InlineInkStore();
	store.attachHost(world.host());
	await store.ensureLoaded(NOTE);
	world.updateStatusBarClass(store);
	expect(world.body.has("handwriting-active-page")).toBe(false);
	expect(world.statusBarHidden()).toBe(false);

	store.commit(NOTE, stroke("s1"));
	expect(await store.settle()).toBe(true);
	const fm = frontmatterOf(world.contents.get(NOTE)!);
	expect(typeof fm?.["handwriting-page-id"]).toBe("string");
	world.updateStatusBarClass(store);
	expect(world.body.has("handwriting-active-page")).toBe(true);
	expect(world.statusBarHidden()).toBe(true);

	expect(store.deleteAllReadiness(NOTE).kind).toBe("ready");
	const capture = store.captureDeleteAll(NOTE);
	expect(capture?.targets.length).toBe(1);
	const ids = store.strokes(NOTE).map((s) => s.id);
	expect(store.applyRemove(NOTE, ids)).toHaveLength(1);
	expect(store.strokes(NOTE)).toHaveLength(0);
	expect(await store.settle()).toBe(true);
	const id = fm!["handwriting-page-id"] as string;
	expect(world.sidecars.get(id)?.strokes).toHaveLength(0);
	return store;
}

describe("CSS-1: status bar after Delete all ink", () => {
	beforeEach(() => {
		vi.stubGlobal("window", globalThis);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("stylesheet precondition: exactly one unconditional rule hides .status-bar, keyed to the body class", () => {
		expect(statusRules).toEqual([
			{ selector: "body.handwriting-active-page .status-bar", display: "none", topLevel: true },
		]);
	});

	it("same session: switching away and back to the note that now has no ink shows the status bar", async () => {
		const world = new World();
		const store = await drawOneStrokeThenDeleteAll(world);
		world.active = null;
		world.updateStatusBarClass(store);
		expect(world.statusBarHidden()).toBe(false);
		world.active = world.file;
		world.updateStatusBarClass(store);
		expect(store.strokes(NOTE)).toHaveLength(0);
		expect(world.statusBarHidden(), "status bar hidden on a note with zero strokes (same session)").toBe(false);
	});

	it("after a restart: the note with no ink shows the status bar", async () => {
		const world = new World();
		await drawOneStrokeThenDeleteAll(world);
		world.body.clear();
		const fresh = new InlineInkStore();
		fresh.attachHost(world.host());
		world.updateStatusBarClass(fresh);
		const hiddenAtLayoutReady = world.statusBarHidden();
		await fresh.ensureLoaded(NOTE);
		expect(fresh.strokes(NOTE)).toHaveLength(0);
		expect(typeof frontmatterOf(world.contents.get(NOTE)!)?.["handwriting-page-id"]).toBe("string");
		world.updateStatusBarClass(fresh);
		expect(hiddenAtLayoutReady, "status bar hidden at layout-ready on a note with zero strokes").toBe(false);
		expect(world.statusBarHidden(), "status bar hidden after restart on a note with zero strokes").toBe(false);
	});
});

describe("CSS-1 precondition: the wipe Delete all ink reaches", () => {
	it("clearAllInk removes every stroke on its note through one inlineInk.applyRemove", () => {
		const path = "css-1-precondition.md";
		inlineInk.commitGesture(path, [stroke("w1"), stroke("w2")]);
		const processFrontMatter = vi.fn();
		const app = { fileManager: { processFrontMatter } };
		const g = globalThis as { app?: unknown };
		const hadApp = "app" in g;
		const oldApp = g.app;
		g.app = app;
		const m = mountOverlay(path, { app });
		const remove = vi.spyOn(inlineInk, "applyRemove");
		try {
			const o = m.o as unknown as { clearAllInk(path: string): number | null };
			expect(o.clearAllInk(path), "clearAllInk did not report both strokes removed").toBe(2);
			expect(remove, "the wipe did not go through one applyRemove").toHaveBeenCalledTimes(1);
			expect(remove).toHaveBeenCalledWith(path, ["w1", "w2"]);
			expect(inlineInk.strokes(path), "ink survived the wipe").toHaveLength(0);
			expect(processFrontMatter, "clearAllInk wrote the note's frontmatter").not.toHaveBeenCalled();
		} finally {
			remove.mockRestore();
			m.destroy();
			if (hadApp) g.app = oldApp;
			else delete g.app;
		}
	});
});
