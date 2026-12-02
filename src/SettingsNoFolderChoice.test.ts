// A settings file that holds no ink folder name takes the folder lookup an empty settings file takes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ messages: [] as unknown[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: unknown) {
				notices.messages.push(message);
			}
		},
	};
});

import HandwritingPlugin from "./main";
import { PageIdIndex } from "./model/PageIdIndex";

type Rec = Record<string, unknown>;
type Proto = {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown, onHide?: boolean): Promise<void>;
};
const proto = HandwritingPlugin.prototype as unknown as Proto;

const SETTINGS_FILE = ".obsidian/plugins/handwriting/data.json";
const INK_IN_HANDWRITING = { handwriting: ["handwriting/page-1.json"] };
const INK_IN_DOT_HANDWRITING = { ".handwriting": [".handwriting/page-1.json"] };

// The plugin's own settings methods over a data.json holding `text` and a vault holding `folders`.
function plugin(text: string, folders: Record<string, string[]> = {}) {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } };
	g.window ??= { setTimeout, clearTimeout };
	const p = Object.create(HandwritingPlugin.prototype) as Rec;
	const file = { text, writes: [] as Rec[], storeFolder: ".handwriting" };
	p.gatedCommandDefs = new Map();
	p.loadData = () => {
		try {
			return Promise.resolve(JSON.parse(file.text) as unknown);
		} catch {
			return Promise.resolve(undefined);
		}
	};
	p.saveData = (d: unknown) => {
		const copy = JSON.parse(JSON.stringify(d)) as Rec;
		file.writes.push(copy);
		file.text = JSON.stringify(copy);
		return Promise.resolve();
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = {
		useInkFolder: (f: string) => {
			file.storeFolder = f;
		},
		inkFolder: () => file.storeFolder,
		holdWrites: () => {},
		releaseWrites: () => {},
		flushDispatch: () => {},
	};
	p.pdfStore = { attachHost: () => {} };
	p.pageIds = new PageIdIndex();
	p.app = {
		workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
		vault: {
			adapter: {
				exists: async (path: string) => path === SETTINGS_FILE || path in folders,
				list: async (path: string) => ({ files: folders[path] ?? [], folders: [] }),
				read: async (path: string) => {
					if (path !== SETTINGS_FILE) throw new Error(`no file ${path}`);
					return file.text;
				},
			},
		},
	};
	p.manifest = { version: "1.4.23", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = () => {};
	p.applyBooxMode = () => {};
	return { p, file };
}

// Loads, saves, and prints the three places the folder shows.
async function loadAndSave(text: string, folders: Record<string, string[]>) {
	const { p, file } = plugin(text, folders);
	await proto.loadSettings.call(p);
	const loaded = { settings: (p.settings as Rec).inkFolder, store: file.storeFolder };
	await proto.persistSettings.call(p);
	const state = { file: text, ...loaded, saved: file.writes.at(-1)?.inkFolder, writes: file.writes.length };
	console.log(`state ${JSON.stringify(state)}`);
	return { p, file, state };
}

beforeEach(() => {
	notices.messages.length = 0;
});

describe("a settings file with no folder name in a vault that keeps its ink in handwriting/", () => {
	it.each([
		["{}", "{}"],
		["other settings only", '{"toolbarCorner":"top-left"}'],
		["an empty folder name", '{"inkFolder":""}'],
		["a folder name that is not text", '{"inkFolder":null}'],
		["a folder name of spaces only", '{"inkFolder":"   "}'],
		["a file that is not an object", "[]"],
	])("%s: takes that folder, points the store at it, and saves the choice", async (_name, text) => {
		const { state } = await loadAndSave(text, INK_IN_HANDWRITING);
		expect.soft(state.settings, "the settings did not take the folder the ink is in").toBe("handwriting");
		expect.soft(state.store, "the store does not read the folder the ink is in").toBe("handwriting");
		expect(state.saved, "the saved settings do not name the folder the ink is in").toBe("handwriting");
	});

	it("keeps the other settings the file holds", async () => {
		const { file } = await loadAndSave('{"toolbarCorner":"top-left"}', INK_IN_HANDWRITING);
		expect(file.writes.at(-1)?.toolbarCorner).toBe("top-left");
	});

	it("shows no could-not-read notice", async () => {
		await loadAndSave("{}", INK_IN_HANDWRITING);
		expect(notices.messages.filter((m) => typeof m === "string" && m.includes("could not read"))).toHaveLength(0);
	});
});

// A vault held in memory: file paths to their text, plus the folders made along the way.
function memoryVault(start: Record<string, string>) {
	const files = new Map(Object.entries(start));
	const dirs = new Set<string>();
	const under = (path: string) => [...files.keys(), ...dirs].filter((f) => f.startsWith(`${path}/`));
	const adapter = {
		exists: async (path: string) => files.has(path) || dirs.has(path) || under(path).length > 0,
		list: async (path: string) => {
			const kids = [...new Set(under(path).map((f) => `${path}/${f.slice(path.length + 1).split("/")[0]}`))];
			return { files: kids.filter((k) => files.has(k)), folders: kids.filter((k) => !files.has(k)) };
		},
		read: async (path: string) => {
			const text = files.get(path);
			if (text === undefined) throw new Error(`no file ${path}`);
			return text;
		},
		mkdir: async (path: string) => {
			dirs.add(path);
		},
		rename: async (from: string, to: string) => {
			const text = files.get(from);
			if (text === undefined) throw new Error(`no file ${from}`);
			if (files.has(to)) throw new Error(`name taken ${to}`);
			files.delete(from);
			files.set(to, text);
		},
	};
	return { adapter, files };
}

describe("a {} settings file in a vault that keeps its ink in handwriting/, with recovery files left in .handwriting", () => {
	it("brings the conflict copy and the trash file into handwriting/, keeps every byte, and moves no live page", async () => {
		const page = '{"id":"page-1","strokes":[[1,2,3]]}';
		const conflict = '{"id":"page-1","strokes":[[4,5,6]]}';
		const trashed = '{"id":"page-2","strokes":[[7,8,9]]}';
		const { p, file } = plugin("{}");
		const vault = memoryVault({
			[SETTINGS_FILE]: "{}",
			"handwriting/page-1.json": page,
			".handwriting/page-1.conflict-1764500000000.json": conflict,
			".handwriting/trash/page-2.json": trashed,
		});
		(p.app as { vault: { adapter: unknown } }).vault.adapter = vault.adapter;
		await proto.loadSettings.call(p);
		const after = Object.fromEntries(vault.files);
		console.log(`vault ${JSON.stringify(Object.keys(after))} store ${file.storeFolder}`);
		expect.soft(file.storeFolder, "the store does not read the folder the ink is in").toBe("handwriting");
		expect.soft(notices.messages, "a notice showed").toEqual([]);
		expect(after, "a file is missing, in the wrong place, or changed").toEqual({
			[SETTINGS_FILE]: "{}",
			"handwriting/page-1.json": page,
			"handwriting/page-1.conflict-1764500000000.json": conflict,
			"handwriting/trash/page-2.json": trashed,
		});
	});
});

describe("a settings file that names a folder is read as it is", () => {
	it.each([
		[".handwriting, with the ink in handwriting/", '{"inkFolder":".handwriting"}', INK_IN_HANDWRITING, ".handwriting"],
		["handwriting, with the ink in .handwriting/", '{"inkFolder":"handwriting"}', INK_IN_DOT_HANDWRITING, "handwriting"],
	])("%s", async (_name, text, folders, folder) => {
		const { state } = await loadAndSave(text, folders);
		expect.soft(state.settings, "the settings did not keep the folder the file names").toBe(folder);
		expect(state.store, "the store does not read the folder the file names").toBe(folder);
	});
});
