/** A note with no page id gets its first stroke; the claim answers with our id, but the note's file does not show the id line, or loses it. Fake timers only. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import { InlineInkStore, type InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import type { InkStroke } from "../ink/Stroke";

const NOTE = "first-ink.md";
const BODY = "a\ns\nd\nf\ng\n";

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

/** Obsidian's cache of the note: frontmatter only when a leading block parses, a "yaml" section whenever one exists. */
function obsidianCache(text: string) {
	const lines = text.split("\n");
	const close = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
	const sections = [...(close > 0 ? [{ type: "yaml" }] : []), { type: "paragraph" }];
	if (close < 0) return { sections };
	const out: Record<string, string> = {};
	for (const line of lines.slice(1, close)) {
		if (line.trim() === "" || line.trim().startsWith("#")) continue;
		const i = line.indexOf(":");
		if (i <= 0) return { sections };
		out[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	return Object.keys(out).length === 0 ? { sections } : { frontmatter: out, sections };
}

type Leg = "a" | "b" | "c" | "d";

function rig(leg: Leg) {
	const fake = new FakeAdapter();
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const file = Object.assign(new TFile(), { path: NOTE, extension: "md", basename: "first-ink" });
	const note = { text: BODY };
	/** Every id write the claim asked for, in order. Legs a-c: none reaches the file (it keeps what it had). Leg d: each does. */
	const asked: string[] = [];
	const notices: string[] = [];
	const plugin: any = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		pendingRecycle: new Map(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		settings: { pageOwners: {}, cameras: {} },
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => undefined,
		persistOwners: () => {},
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (p === NOTE ? file : null),
				getAbstractFileByPath: (p: string) => (p === NOTE ? file : null),
				getMarkdownFiles: () => [file],
				getFiles: () => [file],
				process: async (_f: unknown, fn: (data: string) => string) => {
					await Promise.resolve();
					const out = fn(note.text);
					asked.push(out);
					if (leg === "d") note.text = out;
					return note.text;
				},
			},
			metadataCache: {
				getCache: (p: string) => (p === NOTE ? obsidianCache(note.text) : null),
				getFileCache: (f: { path: string }) => (f.path === NOTE ? obsidianCache(note.text) : null),
			},
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: (m) => void notices.push(m),
	};
	inlineInk.attachHost(host);
	/** Each ink file in the ink folder and the stroke ids it holds. */
	const inkFiles = (): Record<string, string[]> => {
		const out: Record<string, string[]> = {};
		for (const [p, t] of fake.files) {
			const m = /^\.handwriting\/([^/]+)\.json$/.exec(p);
			if (!m) continue;
			try {
				out[p] = parsePage(t, m[1]!).data.strokes.map((s) => s.id);
			} catch (err) {
				out[p] = [`unreadable: ${String(err).slice(0, 60)}`];
			}
		}
		return out;
	};
	let t = 0;
	const advance = async (ms: number): Promise<void> => {
		await vi.advanceTimersByTimeAsync(ms);
		t += ms;
	};
	const snap = (label: string) => ({
		label,
		t,
		shown: inlineInk.strokes(NOTE).map((s) => s.id),
		recordId: inlineInk.pageIdOf(NOTE),
		idInFile: parseMarkdownPage(note.text).pageId ?? null,
		idWrites: asked.length,
		inkFiles: inkFiles(),
	});
	/** A fresh store, as at the next launch: the note's file as it is now, the ink files as they are. */
	const freshLoad = async (): Promise<string[]> => {
		await store.flush();
		const again = new InlineInkStore();
		const store2 = new PageStore({ vault: { adapter: fake } } as never);
		again.attachHost({ ...host, loadSidecar: (pageId) => store2.load(pageId) });
		await again.ensureLoaded(NOTE);
		return again.strokes(NOTE).map((s) => s.id);
	};
	return { store, note, asked, notices, plugin, advance, snap, freshLoad, now: () => t };
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(NOTE);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const TITLE: Record<Leg, string> = {
	a: "(a) one cache change with no id, then 5 s: the first stroke stays on the note while its id is not in the file, and the id write is tried again",
	b: "(b) no cache event at all: the first stroke stays on the note while its id is not in the file, and the id write is tried again",
	c: "(c) the id line shows up late, at 6 s: the first stroke stays on the note through the wait, and both strokes load from the file the note names",
	d: "(d) the id line reaches the file and a sync tool puts the old bytes back at 2 s: the first stroke stays on the note, the id is written again, and both strokes load from the file the note names",
};

describe("The claim answers but the note's file does not show the id", () => {
	for (const leg of ["a", "b", "c", "d"] as const) it(TITLE[leg], async () => {
		const r = rig(leg);
		await inlineInk.ensureLoaded(NOTE);
		inlineInk.commit(NOTE, stroke("s1"));
		await r.advance(0);
		const claimed = r.snap("after the claim");
		const proposedId = claimed.recordId;
		const samples: ReturnType<typeof r.snap>[] = [];
		if (leg === "d") {
			// The claim's write is in the file, and Obsidian indexes the id line.
			await r.advance(20);
			r.plugin.checkPageIdentity(NOTE);
			await r.advance(1880);
			samples.push(r.snap("1.9 s, id line in"));
			// At 2 s a sync tool puts the note's old bytes back, and Obsidian indexes them.
			r.note.text = BODY;
			r.plugin.checkPageIdentity(NOTE);
			await r.advance(100);
			samples.push(r.snap("2.1 s, old bytes back"));
			await r.advance(4800);
			samples.push(r.snap("6.9 s"));
			await r.advance(200);
			samples.push(r.snap("7.1 s"));
		} else {
			// The note's own edit is indexed with no id line: one cache "changed" event (legs a and c).
			await r.advance(20);
			if (leg !== "b") r.plugin.checkPageIdentity(NOTE);
			await r.advance(4880);
			samples.push(r.snap("4.9 s"));
			await r.advance(200);
			samples.push(r.snap("5.1 s"));
		}
		if (leg === "c") {
			await r.advance(800);
			samples.push(r.snap("5.9 s"));
			// The id line the claim wrote reaches the file at 6 s, and Obsidian indexes it.
			r.note.text = r.asked[0] ?? r.note.text;
			r.plugin.checkPageIdentity(NOTE);
			await r.advance(100);
			samples.push(r.snap("6.0 s, id line in"));
		}
		await r.advance(30_000 - r.now());
		const at30 = r.snap("30 s");
		inlineInk.commit(NOTE, stroke("s2", 40));
		for (let i = 0; i < 8; i++) await r.advance(2000);
		await r.store.flush();
		const second = r.snap("after s2 and 16 s");
		const fresh = await r.freshLoad();
		const where = (id: string) => Object.entries(second.inkFiles).filter(([, ids]) => ids.includes(id)).map(([p]) => p);

		expect(proposedId, "precondition: the claim gave the record an id").toBeTruthy();
		if (leg === "d") expect(claimed.idInFile, "precondition: the claim's id line is in the file").toBe(proposedId);
		else expect(claimed.idInFile, "precondition: the note's file does not show the id").toBeNull();
		for (const s of [...samples, at30]) {
			if (s.idInFile === proposedId) continue;
			expect.soft(s.shown, `bound: s1 on the note at ${s.label} while its id is not in the file`).toContain("s1");
		}
		if (leg !== "c") {
			expect.soft(at30.idWrites, "bound: the id write is tried again while the file does not hold it (30 s)").toBeGreaterThan(1);
		}
		expect.soft(where("s2"), "s2 lands in the same ink file as s1").toEqual(where("s1"));
		if (leg === "c" || leg === "d") {
			expect.soft(fresh, "a fresh load of the note gives both strokes").toEqual(["s1", "s2"]);
		}
		// The words come only once the tries ran out: legs a and b, where no write is ever kept.
		if (leg === "c" || leg === "d") expect.soft(r.notices, "a notice was shown though the id is in the file").toEqual([]);
	});
});
