import { TFile, type App, type CachedMetadata, type Plugin } from "obsidian";
import { noteChoiceSource, pageIdForPath, readHint, writeHint } from "./NoteChoiceHint";

export const NOTE_CANVAS_KEY = "handwriting-canvas";

export type NoteCanvasChoice = true | false | "default";

export function noteCanvasChoice(raw: unknown): NoteCanvasChoice {
	if (raw === true || raw === false) return raw;
	if (typeof raw === "string") {
		const lower = raw.trim().toLowerCase();
		if (lower === "true") return true;
		if (lower === "false") return false;
	}
	return "default";
}

export function resolveCanvas(choice: NoteCanvasChoice, globalDefault: boolean): boolean {
	return choice === "default" ? globalDefault : choice;
}

export class CanvasNoteOverride {
	private stopped = false;
	private readonly saved = new Map<TFile, NoteCanvasChoice>();
	private readonly writes = new Map<TFile, Promise<void>>();
	private readonly revisions = new Map<TFile, number>();
	private revision = 0;
	private readonly listeners = new Set<(path: string) => void>();

	private readonly stopChoices: (() => void) | null;

	constructor(private app: App) {
		const store = noteChoiceSource();
		this.stopChoices = store
			? store.onNoteChoicesChanged((path) => {
					if (this.stopped) return;
					writeHint(this.app, path, store.noteChoices(path));
					this.emit(path);
			  })
			: null;
	}

	start(owner: Plugin): void {
		owner.registerEvent(this.app.metadataCache.on("changed", (file, data, cache) => {
			void this.metadataChanged(file, data, cache);
		}));
		owner.register(() => this.destroy());
		setStarted(this);
	}

	choice(path: string): NoteCanvasChoice {
		const file = this.fileAt(path);
		if (!file) return "default";
		const optimistic = this.saved.get(file);
		if (optimistic !== undefined) return optimistic;
		const known = noteChoiceSource()?.noteChoices(path);
		if (known?.known) {
			if (known.canvas !== undefined) return known.canvas;
		} else {
			const id = pageIdForPath(this.app, path);
			const hint = id ? readHint(this.app, id) : null;
			if (typeof hint?.c === "boolean") return hint.c;
		}
		return noteCanvasChoice(this.app.metadataCache.getFileCache(file)?.frontmatter?.[NOTE_CANVAS_KEY]);
	}

	canvasForNote(path: string | null, globalDefault: boolean): boolean {
		if (this.stopped || !path) return globalDefault;
		return resolveCanvas(this.choice(path), globalDefault);
	}

	onChanged(listener: (path: string) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async save(file: TFile, choice: NoteCanvasChoice): Promise<void> {
		const previous = this.writes.get(file) ?? Promise.resolve();
		const write = previous.catch(() => {}).then(async () => {
			if (this.stopped) return;
			if (this.app.vault.getAbstractFileByPath(file.path) !== file) throw new Error("Infinite canvas override target no longer exists");
			const store = noteChoiceSource();
			if (store) {
				if (!(await store.setNoteChoice(file.path, "canvas", choice))) throw new Error("Infinite canvas choice could not be saved");
				if (this.stopped) return;
				const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
				if (fm && Object.prototype.hasOwnProperty.call(fm, NOTE_CANVAS_KEY)) {
					await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
						delete frontmatter[NOTE_CANVAS_KEY];
					});
				}
				if (this.stopped) return;
				this.revisions.delete(file);
				this.saved.delete(file);
				writeHint(this.app, file.path, store.noteChoices(file.path));
				this.emit(file.path);
				return;
			}
			await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				if (choice === "default") delete frontmatter[NOTE_CANVAS_KEY];
				else frontmatter[NOTE_CANVAS_KEY] = choice;
			});
			if (this.stopped) return;
			this.revisions.delete(file);
			this.saved.set(file, choice);
			if (noteCanvasChoice(this.app.metadataCache.getFileCache(file)?.frontmatter?.[NOTE_CANVAS_KEY]) === choice) {
				this.saved.delete(file);
			}
			this.emit(file.path);
		});
		this.writes.set(file, write);
		try { await write; }
		finally { if (this.writes.get(file) === write) this.writes.delete(file); }
	}

	async saveForPath(path: string, choice: NoteCanvasChoice): Promise<boolean> {
		const file = this.fileAt(path);
		if (!file) return false;
		await this.save(file, choice);
		return true;
	}

	private fileAt(path: string): TFile | null {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile && file.extension === "md" ? file : null;
	}

	private async metadataChanged(file: TFile, data: string, cache: CachedMetadata): Promise<void> {
		if (this.stopped || file.extension !== "md") return;
		const revision = ++this.revision;
		this.revisions.set(file, revision);
		const choice = noteCanvasChoice(cache.frontmatter?.[NOTE_CANVAS_KEY]);
		if (this.saved.has(file) && this.saved.get(file) !== choice) {
			try {
				if (await this.app.vault.read(file) !== data) {
					if (this.revisions.get(file) === revision) this.revisions.delete(file);
					return;
				}
			} catch {
				if (this.revisions.get(file) === revision) this.revisions.delete(file);
				return;
			}
		}
		if (this.stopped || this.revisions.get(file) !== revision) return;
		this.revisions.delete(file);
		this.saved.delete(file);
		this.emit(file.path);
	}

	private emit(path: string): void {
		for (const listener of [...this.listeners]) listener(path);
	}

	destroy(): void {
		this.stopped = true;
		this.stopChoices?.();
		this.saved.clear();
		this.revisions.clear();
		this.listeners.clear();
		if (started === this) started = null;
	}
}

let started: CanvasNoteOverride | null = null;

export function setCanvasNoteOverrideForTest(instance: CanvasNoteOverride | null): void {
	setStarted(instance);
}

function setStarted(instance: CanvasNoteOverride | null): void {
	started = instance;
}

export function canvasForNote(path: string | null, globalDefault: boolean): boolean {
	return started ? started.canvasForNote(path, globalDefault) : globalDefault;
}

export function onCanvasOverrideChanged(listener: (path: string) => void): () => void {
	return started ? started.onChanged(listener) : () => {};
}
