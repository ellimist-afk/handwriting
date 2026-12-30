import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mainSource from "../main.ts?raw";
import onloadSource from "../PluginOnload.ts?raw";
import identitySource from "../persistence/PageIdentity.ts?raw";
import type { HandwritingPlugin } from "../main";
import { installPageIdentity } from "../persistence/PageIdentity";
import { InlineInkHost, InlineInkStore } from "../inline/InlineInkStore";
import { isSafePageId, parsePage } from "../model/PageData";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { PageIdIndex } from "../model/PageIdIndex";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";

const noticeSink = vi.hoisted(() => ({ current: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(msg: string) {
			noticeSink.current.push(msg);
		}
	},
}));

const source = [mainSource, onloadSource].join("\n").replace(/\r\n/g, "\n");
const identity = identitySource.replace(/\r\n/g, "\n");

function sliceMethod(signature: string): string {
	const start = `\t${signature}`;
	expect(identity.split(start)).toHaveLength(2);
	const s = identity.indexOf(start);
	const e = identity.indexOf("\n\t}\n", s);
	expect(e).toBeGreaterThan(s);
	return identity.slice(s, e + 3);
}

sliceMethod("function warnUnusablePageId(this: HandwritingPlugin, path: string): void {\n");
const readSrc = sliceMethod("function notePageId(this: HandwritingPlugin, path: string): string | null {\n");
const claimSrc = sliceMethod("async function claimNotePageId(this: HandwritingPlugin,\n");
expect(readSrc).toContain("this.warnUnusablePageId(path);");
expect(claimSrc).toContain("const r = claimMarkdown(data, proposedId, ");
expect(claimSrc).toContain("this.pageIds.register(path, out.pageId, claimChanged && out.pageId === proposedId)");
expect(source).toContain("readPageId: (path) => this.notePageId(path),");
expect(source.split("\n").map(line => line.trim())).toContain("claimId: (path, proposedId, paste) => paste ? this.claimNotePageId(path, proposedId, undefined, paste) : this.claimNotePageId(path, proposedId),");
expect(source).toContain("loadSidecar: (pageId) => this.store.load(pageId),");

const stand = {} as HandwritingPlugin;
installPageIdentity(stand);

const NOTE = "n.md";
const BAD_ID = "my page";

function stroke(id: string, x = 10): InkStroke {
	return {
		id,
		color: "#000",
		width: 2,
		tool: "pen",
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: 8, width: 16, height: 16 },
		createdAt: 1,
	} as InkStroke;
}

interface Rig {
	ink: InlineInkStore;
	fake: FakeAdapter;
	notices: string[];
	claimCalls: string[];
	claimReturns: string[];
	loadIds: string[];
	note: { content: string };
	pageIds: PageIdIndex;
}

function rig(initial: string, cachedId: string): Rig {
	const notices: string[] = [];
	noticeSink.current = notices;
	const note = { content: initial };
	const file = { path: NOTE };
	const pageIds = new PageIdIndex();
	const plugin: Record<string, unknown> = {
		app: {
			vault: {
				getFileByPath: (p: string) => (p === NOTE ? file : null),
				process: async (f: unknown, fn: (data: string) => string) => {
					if (f !== file) throw new Error("wrong file");
					note.content = fn(note.content);
					return note.content;
				},
			},
			metadataCache: {
				getFileCache: (f: unknown) =>
					f === file ? { frontmatter: { "handwriting-page-id": cachedId } } : null,
			},
		},
		badPageIds: new Set<string>(),
		pageIds,
		persistOwners: () => {},
	};
	const warn = stand.warnUnusablePageId;
	const read = stand.notePageId;
	const claimNote = stand.claimNotePageId;
	plugin.warnUnusablePageId = (p: string) => warn.call(plugin, p);

	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const r: Rig = {
		ink: new InlineInkStore(),
		fake,
		notices,
		claimCalls: [],
		claimReturns: [],
		loadIds: [],
		note,
		pageIds,
	};
	const host: InlineInkHost = {
		readPageId: (p) => read.call(plugin, p),
		claimId: async (p, proposed) => {
			r.claimCalls.push(proposed);
			const out = await claimNote.call(plugin, p, proposed);
			r.claimReturns.push(out.pageId);
			return out;
		},
		loadSidecar: (id) => {
			r.loadIds.push(id);
			return store.load(id);
		},
		scheduleSidecar: (id, page) => store.schedule(id, page),
		scheduleSidecarNow: (id, page) => store.saveNow(id, page),
		notify: (m) => notices.push(m),
	};
	r.ink.attachHost(host);
	return r;
}

function sidecarsWith(fake: FakeAdapter, strokeId: string): string[] {
	const hits: string[] = [];
	for (const [path, text] of fake.files) {
		if (!path.startsWith(".handwriting/") || !path.endsWith(".json")) continue;
		try {
			const id = path.slice(".handwriting/".length, -".json".length);
			if (parsePage(text, id).data.strokes.some((s) => s.id === strokeId)) hits.push(path);
		} catch {
		}
	}
	return hits;
}

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
});

afterEach(() => {
	vi.useRealTimers();
});

async function pastEveryTimer(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

describe("EmbedFold-3: first stroke on a note with an unusable frontmatter page id", () => {
	it("assigns a new usable id, as promised, and saves the ink", async () => {
		const initial = `---\nhandwriting-page-id: ${BAD_ID}\n---\nHello\n`;
		expect(isSafePageId(BAD_ID)).toBe(false);
		expect(parseMarkdownPage(initial).pageId).toBe(BAD_ID);

		const t = rig(initial, BAD_ID);
		await t.ink.ensureLoaded(NOTE);
		expect(t.notices.some((n) => n.includes("Drawing on it will assign a new one"))).toBe(true);
		expect(t.loadIds).toEqual([]);

		t.ink.commit(NOTE, stroke("s1"));
		await vi.advanceTimersByTimeAsync(0);
		await t.ink.settle();
		await pastEveryTimer();

		expect(t.claimCalls).toHaveLength(1);
		const proposed = t.claimCalls[0];
		expect(isSafePageId(proposed)).toBe(true);

		expect.soft(t.claimReturns[0], "claim returned id").toBe(proposed);
		const nowId = parseMarkdownPage(t.note.content).pageId;
		expect.soft(isSafePageId(nowId), `frontmatter id after claim: ${JSON.stringify(nowId)}`).toBe(true);
		expect.soft(t.pageIds.owner(BAD_ID) ?? null, "ledger owner of unsafe id").toBeNull();
		const damageNotice = t.notices.find((n) => n.includes("will not be saved"));
		expect.soft(damageNotice, "damage notice").toBeUndefined();
		expect(sidecarsWith(t.fake, "s1"), `files on disk: ${[...t.fake.files.keys()].join(", ")}`).not.toHaveLength(0);
	});
});
