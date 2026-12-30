import { TFile, type App, type CachedMetadata, type Plugin } from "obsidian";
import {
	CanvasNoteOverride,
	NOTE_CANVAS_KEY,
	canvasForNote,
	onCanvasOverrideChanged,
	type NoteCanvasChoice,
} from "../../src/inline/CanvasNoteOverride";

export function canvasOverrideProbe() {
	const a = Object.assign(new TFile(), { path: "a.md", extension: "md" });
	const b = Object.assign(new TFile(), { path: "b.md", extension: "md" });
	const files = new Map<string, TFile>([[a.path, a], [b.path, b]]);
	const disk = new Map<TFile, Record<string, unknown>>([[a, { title: "A" }], [b, { title: "B", [NOTE_CANVAS_KEY]: false }]]);
	const cache = new Map<TFile, CachedMetadata>([...disk].map(([file, fm]) => [file, { frontmatter: { ...fm } }]));
	const events = new Map<string, (...args: any[]) => void>();
	const contents = new Map<TFile, string>([...disk].map(([file, fm]) => [file, JSON.stringify(fm)]));

	const app = {
		metadataCache: {
			getFileCache: (file: TFile) => cache.get(file),
			on: (event: string, cb: (...args: any[]) => void) => { events.set(event, cb); return {}; },
		},
		fileManager: {
			processFrontMatter: async (file: TFile, change: (fm: Record<string, unknown>) => void) => {
				await new Promise(resolve => setTimeout(resolve, 0));
				change(disk.get(file)!);
				contents.set(file, JSON.stringify(disk.get(file)));
			},
		},
		vault: {
			read: async (file: TFile) => contents.get(file)!,
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
		},
	} as unknown as App;

	const override = new CanvasNoteOverride(app);
	override.start({ registerEvent: () => {}, register: () => {} } as unknown as Plugin);
	const heard: string[] = [];
	onCanvasOverrideChanged(path => heard.push(path));

	const reparse = async (file: TFile): Promise<void> => {
		const next = { frontmatter: { ...disk.get(file)! } };
		cache.set(file, next);
		await events.get("changed")!(file, contents.get(file)!, next);
	};

	const roundTrip = async (path: string, choice: NoteCanvasChoice, globalDefault: boolean) => {
		const file = files.get(path)!;
		const before = canvasForNote(path, globalDefault);
		const saved = await override.saveForPath(path, choice);
		const afterWrite = canvasForNote(path, globalDefault);
		const onDisk = { ...disk.get(file)! };
		await reparse(file);
		return { before, saved, afterWrite, onDisk, afterReparse: canvasForNote(path, globalDefault), heard: [...heard] };
	};

	return {
		roundTrip,
		external: async (path: string, frontmatter: Record<string, unknown>, globalDefault: boolean) => {
			const file = files.get(path)!;
			disk.set(file, frontmatter);
			contents.set(file, JSON.stringify(frontmatter));
			await reparse(file);
			return { value: canvasForNote(path, globalDefault), heard: [...heard] };
		},
		both: (globalDefault: boolean) => ({
			a: canvasForNote("a.md", globalDefault),
			b: canvasForNote("b.md", globalDefault),
			unknown: canvasForNote("missing.md", globalDefault),
		}),
		destroy: () => override.destroy(),
	};
}

(window as any).canvasOverride = canvasOverrideProbe;
