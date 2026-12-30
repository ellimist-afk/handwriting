import { expect, vi } from "vitest";
import { A, B, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "../blocks/blockDuplicateMoveRig.test.util";
import { computeBBox } from "../ink/Stroke";
import { onInkReread } from "../inline/InkEvents";
import { inlineInk } from "../inline/InkOverlay";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { parsePage } from "../model/PageData";

export { A, B, SHARED, pastEveryTimer };
export const KEY = "handwriting-page-id";
export const NOTE_FILE = `.handwriting/${SHARED}.json`;
export const THIRD = "Third.md";
export const WITH_ID = `---\ntitle: Plan\n${KEY}: ${SHARED}\n---\nBody\n`;
export const NO_ID = "---\ntitle: Plan\n---\nBody\n";
export const PLAIN = "Body\n";
export const BROKEN = `---\ntitle: [Plan\n${KEY}: ${SHARED}\n---\nBody\n`;
export const LIST_ID = `---\n"${KEY}": [${SHARED}]\n---\nBody\n`;
export const UNREADABLE = "cannot read this note's frontmatter";

function metadata(text: string) {
	const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1];
	if (header === undefined) return { sections: [{ type: "paragraph" }] };
	const sections = [{ type: "yaml" }, { type: "paragraph" }];
	if (header.includes("[Plan\n")) return { sections };
	const id = new RegExp(`^"?${KEY}"?: (.*)$`, "m").exec(header)?.[1];
	return { frontmatter: { title: "Plan", ...(id === undefined ? {} : { [KEY]: id.startsWith("[") ? [id.slice(1, -1)] : id }) }, sections };
}

export type Start = Rig & {
	reads: (path: string) => void;
	resolved: () => void;
	panes: string[];
	said: string[];
	steps: string[];
	claims: string[];
	looks: string[];
	told: string[];
};

let stopTelling: (() => void) | null = null;

export function start(notes: Record<string, string>, o: { owners?: Record<string, string>; files?: Map<string, string> } = {}): Start {
	const r = rig(Object.keys(notes));
	const files = o.files ?? new Map([[NOTE_FILE, r.fake.files.get(NOTE_FILE)!]]);
	r.fake.files.clear();
	for (const [path, text] of files) r.fake.externalWrite(path, text);
	for (const [path, text] of Object.entries(notes)) r.texts.set(path, text);
	const plugin = r.plugin;
	plugin.settings.pageOwners = { ...o.owners };
	delete plugin.persistOwners;
	const [panes, said, steps, claims, looks, told]: string[][] = [[], [], [], [], [], []];
	const disk = r.fake as unknown as Record<string, (...args: unknown[]) => unknown>;
	for (const name of ["exists", "read", "write", "rename", "remove", "stat"]) {
		const step = disk[name]!;
		disk[name] = (...args) => {
			steps!.push(`${name} ${String(args[0])}`);
			return step.apply(r.fake, args);
		};
	}
	const tfiles = new Map(Object.keys(notes).map((path) => [path, { path, extension: "md", basename: path.slice(0, -3) }]));
	const read = new Map<string, string>();
	const heard = new Map<string, (file?: unknown) => void>();
	const { vault, metadataCache, workspace } = plugin.app;
	const reads = (path: string): void => {
		read.set(path, r.texts.get(path)!);
		heard.get("changed")!(tfiles.get(path));
	};
	vault.getFileByPath = vault.getAbstractFileByPath = (path: string) => tfiles.get(path) ?? null;
	vault.getMarkdownFiles = () => [...tfiles.values()];
	vault.cachedRead = vault.read = async (file: { path: string }) => {
		steps!.push(`read ${file.path}`);
		return r.texts.get(file.path)!;
	};
	vault.process = async (file: { path: string }, fn: (data: string) => string) => {
		steps!.push(`process ${file.path}`);
		await Promise.resolve();
		const before = r.texts.get(file.path)!;
		const after = fn(before);
		r.texts.set(file.path, after);
		if (after !== before && read.has(file.path)) window.setTimeout(() => reads(file.path), 20);
		return after;
	};
	metadataCache.getCache = (path: string) => (read.has(path) ? metadata(read.get(path)!) : null);
	metadataCache.getFileCache = (file: { path: string }) => metadataCache.getCache(file.path);
	metadataCache.on = (name: string, run: (file?: unknown) => void) => void heard.set(name, run);
	workspace.getLeavesOfType = () => panes!.map((path) => ({ view: { file: tfiles.get(path), getViewData: () => r.texts.get(path) } }));
	plugin.registerEvent = vault.on = () => {};
	(inlineInk as unknown as { host: { notify: (message: string) => void } }).host.notify = (message) => void said!.push(message);
	const { claimNotePageId, checkPageIdentity } = plugin;
	plugin.claimNotePageId = (path: string, ...rest: unknown[]) => {
		claims!.push(path);
		return claimNotePageId.call(plugin, path, ...rest);
	};
	plugin.checkPageIdentity = (path: string) => {
		looks!.push(path);
		checkPageIdentity.call(plugin, path);
	};
	stopTelling?.();
	stopTelling = onInkReread((path) => void told!.push(path));
	plugin.pageIdWatchReady = false;
	plugin.onloadPageIdWatch();
	expect(plugin.pageIdWatchReady, "precondition: the count waits for Obsidian").toBe(false);
	return Object.assign(r, { reads, resolved: () => heard.get("resolved")!(), panes: panes!, said: said!, steps: steps!, claims: claims!, looks: looks!, told: told! });
}

export async function draw(r: Start, path: string, id: string, at: number, ms?: number): Promise<void> {
	if (!r.panes.includes(path)) r.panes.push(path);
	await inlineInk.ensureLoaded(path);
	const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
	const points = sample.points.map((p) => ({ ...p, x: p.x + at }));
	inlineInk.commitGesture(path, [{ ...sample, id, points, bbox: computeBBox(points, sample.width * 2) }]);
	expect(shown(path), "precondition: the stroke is on the note").toContain(id);
	if (ms === undefined) await pastEveryTimer();
	else await vi.advanceTimersByTimeAsync(ms);
}

export async function drawUnread(r: Start, path: string, ids: string[]): Promise<void> {
	for (const [i, id] of ids.entries()) await draw(r, path, id, 30 * (i + 1));
	expect(r.said, "premise: told once").toHaveLength(1);
	expect(r.said[0]).toContain(UNREADABLE);
	expect(r.claims, "premise: asked once").toEqual([path]);
	for (const id of ids) expect(holding(r, id), "premise: in no file").toEqual([]);
}

export async function readsBeforeCount(r: Start, ...paths: string[]): Promise<void> {
	for (const path of paths) r.reads(path);
	const steps = [...r.steps];
	await pastEveryTimer();
	expect(r.looks, "premise: a note read before the count is not looked at").toEqual([]);
	expect(r.steps).toEqual(steps);
}

export async function close(r: Start): Promise<void> {
	const tasks: (() => Promise<void>)[] = [];
	r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	const done = Promise.all(tasks.map((task) => task()));
	await pastEveryTimer();
	await done;
}

export async function nextStart(r: Start): Promise<Start> {
	for (const path of r.texts.keys()) inlineInk.handleDelete(path);
	const n = start(Object.fromEntries(r.texts), { owners: r.plugin.settings.pageOwners, files: new Map(r.fake.files) });
	for (const path of n.texts.keys()) n.reads(path);
	n.resolved();
	for (const path of n.texts.keys()) await inlineInk.ensureLoaded(path);
	await pastEveryTimer();
	return n;
}

export const shown = (path: string): string[] => inlineInk.strokes(path).map((s) => s.id);
export const idIn = (r: Start, path: string): string | null => parseMarkdownPage(r.texts.get(path)!).pageId ?? null;
export const holding = (r: Start, id: string): string[] =>
	[...r.fake.files].filter(([path, text]) => /^\.handwriting\/[^/]+\.json$/.test(path) && text.includes(`"${id}"`)).map(([path]) => path);
export const saves = (r: Start, file: string): number => r.fake.log.filter((l) => l === `write ${file}` || l.endsWith(` -> ${file}`)).length;

export function setUpStart(): void {
	setUpRig();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
}

export function tearDownStart(): void {
	stopTelling?.();
	stopTelling = null;
	inlineInk.handleDelete(THIRD);
	tearDownRig();
}
