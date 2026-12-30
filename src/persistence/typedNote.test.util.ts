import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";

export interface NoteFile { path: string; extension: string; basename: string; stat: { size: number }; saving: number; deleted?: boolean }

const DISK_MS = 3;
const later = (ms: number): Promise<void> => new Promise((done) => { window.setTimeout(done, ms); });
const settled = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, () => undefined);

export class NoteDisk {
	readonly files = new Map<string, NoteFile>();
	readonly views: NoteView[] = [];
	readonly asked: string[] = [];
	refuses: (road: "save" | "process" | "look") => boolean = () => false;
	hang = false;
	promise: Promise<unknown> = Promise.resolve();
	private readonly cached = new WeakMap<NoteFile, string>();

	constructor(readonly texts: Map<string, string>, private readonly changed: (path: string) => void) {
		for (const [path, text] of texts) this.files.set(path, { path, extension: "md", basename: path.slice(0, -3), stat: { size: text.length }, saving: 0 });
	}

	private queue<T>(work: () => Promise<T>): Promise<T> {
		const run = this.promise.then(work, work);
		this.promise = run;
		return run;
	}

	hold(until: number | Promise<unknown>): void {
		void this.queue<unknown>(() => (typeof until === "number" ? later(until) : until));
	}

	stat(path: string): Promise<NoteFile["stat"] | null> {
		return this.queue(async () => {
			await later(DISK_MS);
			if (this.refuses("look")) throw new Error("EBUSY: the file is locked");
			return this.files.get(path)?.stat ?? null;
		});
	}

	private async write(file: NoteFile, text: string, landed: () => void): Promise<void> {
		await later(DISK_MS);
		this.texts.set(file.path, text);
		landed();
		file.stat = { size: text.length };
		for (const view of this.views) view.onModify(file);
		window.setTimeout(() => this.changed(file.path), 20);
	}

	async modify(file: NoteFile, text: string): Promise<void> {
		this.asked.push(`save ${file.path}`);
		if (this.hang) await new Promise(() => undefined);
		file.saving++;
		try {
			await this.queue(async () => {
				if (this.refuses("save")) throw new Error("EBUSY: the file is locked");
				await this.write(file, text, () => this.cached.set(file, text));
			});
		} finally {
			file.saving--;
		}
	}

	async process(file: NoteFile, change: (text: string) => string): Promise<string> {
		this.asked.push(`process ${file.path}`);
		file.saving++;
		try {
			return await this.queue(async () => {
				await later(DISK_MS);
				if (this.refuses("process")) throw new Error("EBUSY: the file is locked");
				const before = this.texts.get(file.path)!, after = change(before);
				if (after !== before) await this.write(file, after, () => this.cached.delete(file));
				this.cached.set(file, after);
				return after;
			});
		} finally {
			file.saving--;
		}
	}

	async read(file: NoteFile): Promise<string> {
		const known = file.saving > 0 ? this.cached.get(file) : undefined;
		if (known !== undefined) return known;
		await later(DISK_MS);
		return this.texts.get(file.path)!;
	}

	rename(from: string, to: string): void {
		const file = this.files.get(from)!;
		this.files.delete(from);
		this.files.set(to, Object.assign(file, { path: to, basename: to.slice(0, -3) }));
		this.texts.set(to, this.texts.get(from)!);
		this.texts.delete(from);
	}

	async open(path: string): Promise<NoteView> {
		const view = new NoteView(this, this.files.get(path)!);
		this.views.push(view);
		await view.load(true);
		return view;
	}
}

export class NoteView {
	data: string | null = null;
	lastSavedData: string | null = null;
	dirty = false;
	private savePromise: Promise<void> | null = null;
	private saveTimer: number | null = null;
	private state = EditorState.create({ extensions: history() });

	constructor(private readonly disk: NoteDisk, public file: NoteFile | null) {}

	get saving(): boolean {
		return this.savePromise !== null;
	}

	getViewData(): string {
		return this.state.doc.toString();
	}

	private setData(text: string): void {
		if (this.data === text) return;
		this.data = text;
		if (text !== this.getViewData()) this.state = this.state.update({ changes: { from: 0, to: this.state.doc.length, insert: text }, userEvent: "set" }).state;
	}

	type(letters: string): void {
		this.state = this.state.update({ changes: { from: this.state.doc.length, insert: letters }, userEvent: "input.type" }).state;
		this.dirty = true;
		this.saveTimer ??= window.setTimeout(() => {
			this.saveTimer = null;
			this.save().catch(() => undefined);
		}, 2000);
		window.setTimeout(() => {
			this.data = this.getViewData();
			for (const other of this.disk.views) if (other !== this && other.file === this.file) other.setData(this.data);
		}, 10);
	}

	undo(): void {
		undo({ state: this.state, dispatch: (tr) => { this.state = tr.state; } });
	}

	async save(clear = false): Promise<void> {
		this.dirty = false;
		while (this.savePromise !== null) await settled(this.savePromise);
		const { file } = this;
		if (!file || file.deleted) return;
		const text = this.getViewData(), last = this.lastSavedData;
		if (last === text || last === null) return;
		this.data = this.lastSavedData = text;
		this.savePromise = this.write(file, text, last);
		try {
			await this.savePromise;
		} finally {
			this.savePromise = null;
		}
		if (clear) this.data = this.lastSavedData = null;
	}

	private async write(file: NoteFile, text: string, last: string): Promise<void> {
		try {
			await settled(this.disk.promise);
			await this.disk.modify(file, text);
		} catch (err) {
			this.lastSavedData = last;
			throw err;
		}
	}

	onModify(file: NoteFile): void {
		if (!this.saving && file === this.file) void this.load(false);
	}

	async load(first: boolean): Promise<void> {
		let text = await this.disk.read(this.file!);
		const last = this.lastSavedData;
		this.lastSavedData = text;
		if (!first && last) {
			if (last === text) return;
			const mine = this.getViewData();
			if (this.dirty && mine === text) return;
			if (this.dirty && mine !== last && text.endsWith(last)) text = text.slice(0, text.length - last.length) + mine;
		}
		this.setData(text);
	}

	async close(): Promise<void> {
		await this.save(true);
		this.file = null;
		this.disk.views.splice(this.disk.views.indexOf(this), 1);
	}
}
