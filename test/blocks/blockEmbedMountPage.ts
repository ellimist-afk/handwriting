import { StreamLanguage } from "@codemirror/language";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { emptyCopySvg, type SvgCopyMarker } from "../../src/ink/SvgExport";
import { emptyPage, type PageData } from "../../src/model/PageData";
import { blockEmbedExtension, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";

const BLOCK = "note.block1.svg";
const COPY = "note.block1-again.svg";
const MARKED: Record<string, SvgCopyMarker> = {
	[BLOCK]: { pageId: "6128f6fb-7e34-43f0-8a01-a8b1e74098b9.block1", stamp: "1:2:3" },
	[COPY]: { pageId: "6128f6fb-7e34-43f0-8a01-a8b1e74098b9.block1", stamp: "1:2:4" },
};

type Opts = { cls?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}): HTMLElement {
	const el = document.createElement(tag);
	if (o.cls) el.className = o.cls;
	this.appendChild(el);
	return el;
};
proto.setCssStyles = function (this: HTMLElement, styles: Record<string, string>): void {
	Object.assign(this.style, styles);
};
(globalThis as unknown as Record<string, unknown>).createDiv = (o: Opts = {}): HTMLElement => {
	const el = document.createElement("div");
	if (o.cls) el.className = o.cls;
	return el;
};

class ObsidianImageEmbed extends WidgetType {
	eq(): boolean {
		return true;
	}

	toDOM(): HTMLElement {
		const el = document.createElement("div");
		el.className = "internal-embed image-embed";
		el.style.height = "72px";
		return el;
	}
}

const EMBED = `![[${BLOCK}]]`;
const ALONE = `Text before the block.\n\n${EMBED}\n\nText after the block.`;
const BESIDE = `Text before the block.\n\nSee ${EMBED} here.\n\nText after the block.`;

const showEmbed = StateEffect.define<null>();

const lines = StreamLanguage.define({
	token: (stream) => {
		stream.skipToEnd();
		return null;
	},
});

function blockPage(pageId: string): PageData {
	const page = emptyPage(pageId);
	page.surface = "block";
	page.blockBox = { width: 600, height: 72 };
	return page;
}

const host: BlockEmbedHost = {
	noteFor: () => "note.md",
	resolveSvg: (link) => link,
	stat: () => Promise.resolve({ mtime: 1, size: 1 }),
	read: (path) => Promise.resolve(MARKED[path] ? emptyCopySvg(MARKED[path]!) : "<svg></svg>"),
	loadBlock: (pageId) => Promise.resolve(blockPage(pageId)),
	rowPx: () => 24,
	guideColor: () => "#888888",
};

async function settle(): Promise<void> {
	await new Promise((r) => setTimeout(r, 30));
	await new Promise((r) => requestAnimationFrame(() => r(null)));
	await new Promise((r) => requestAnimationFrame(() => r(null)));
}

export type How = "from the start" | "after the first draw" | "beside text";
export interface Step {
	step: string;
	blocks: number;
	obsidians: number;
}
export interface Mount {
	sides: [number, number];
	steps: Step[];
}

async function blockMount(how: How): Promise<Mount> {
	document.body.innerHTML = "";
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view is-live-preview";
	pane.style.width = "640px";
	const doc = how === "beside text" ? BESIDE : ALONE;
	const at = doc.indexOf(EMBED);
	const embed =
		how === "beside text"
			? Decoration.replace({ widget: new ObsidianImageEmbed() }).range(at, at + EMBED.length)
			: Decoration.replace({ widget: new ObsidianImageEmbed(), block: true }).range(at, at + EMBED.length);
	const obsidian = StateField.define<DecorationSet>({
		create: () => (how === "after the first draw" ? Decoration.none : Decoration.set([embed])),
		update: (set, tr) => {
			set = set.map(tr.changes);
			for (const e of tr.effects) if (e.is(showEmbed)) set = Decoration.set([embed]);
			return set;
		},
		provide: (field) => EditorView.decorations.from(field),
	});
	const view = new EditorView({
		parent: pane,
		state: EditorState.create({
			doc,
			extensions: [editorInfoField, editorLivePreviewField, lines, obsidian, blockEmbedExtension(host)],
		}),
	});
	const steps: Step[] = [];
	const read = (step: string): void => {
		steps.push({
			step,
			blocks: view.contentDOM.querySelectorAll(".handwriting-block").length,
			obsidians: view.contentDOM.querySelectorAll(".image-embed").length,
		});
	};
	await settle();
	read("first build");
	if (how === "after the first draw") {
		view.dispatch({ effects: showEmbed.of(null) });
		await settle();
		read("Obsidian's embed comes");
	}
	view.dispatch({ selection: { anchor: 5 } });
	await settle();
	read("selection elsewhere");
	view.dispatch({ changes: { from: view.state.doc.length, insert: " More." } });
	await settle();
	read("text typed elsewhere");
	view.destroy();
	return { sides: [embed.value.startSide, embed.value.endSide], steps };
}

function freshPane(): HTMLElement {
	document.body.innerHTML = "";
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view is-live-preview";
	pane.style.width = "640px";
	return pane;
}

export interface TwoStamps {
	blocks: number[];
	loads: number[];
}

async function blockTwoStamps(): Promise<TwoStamps> {
	const pane = freshPane();
	let loads = 0;
	const slow: BlockEmbedHost = {
		...host,
		loadBlock: (pageId) => {
			loads++;
			return new Promise<PageData>((r) => setTimeout(() => r(blockPage(pageId)), 5));
		},
	};
	const view = new EditorView({
		parent: pane,
		state: EditorState.create({
			doc: `Text before the blocks.\n\n${EMBED}\n\n![[${COPY}]]\n\nText after the blocks.`,
			extensions: [editorInfoField, editorLivePreviewField, lines, blockEmbedExtension(slow)],
		}),
	});
	const seen: TwoStamps = { blocks: [], loads: [] };
	const read = (): void => {
		seen.blocks.push(view.contentDOM.querySelectorAll(".handwriting-block").length);
		seen.loads.push(loads);
	};
	await settle();
	read();
	for (let i = 0; i < 2; i++) {
		await new Promise((r) => setTimeout(r, 300));
		read();
	}
	view.destroy();
	return seen;
}

export interface OutOfPage {
	steps: Step[];
	loads: number;
	endedOut: boolean;
}

async function blockOutOfPage(): Promise<OutOfPage> {
	const pane = freshPane();
	let loads = 0;
	let endedOut = false;
	let release: () => void = () => {};
	const held = new Promise<void>((r) => {
		release = () => r();
	});
	const slow: BlockEmbedHost = {
		...host,
		loadBlock: async (pageId) => {
			loads++;
			await held;
			endedOut = !pane.isConnected;
			return blockPage(pageId);
		},
	};
	const at = ALONE.indexOf(EMBED);
	const embed = Decoration.replace({ widget: new ObsidianImageEmbed(), block: true }).range(at, at + EMBED.length);
	const obsidian = StateField.define<DecorationSet>({
		create: () => Decoration.set([embed]),
		update: (set, tr) => set.map(tr.changes),
		provide: (field) => EditorView.decorations.from(field),
	});
	const view = new EditorView({
		parent: pane,
		state: EditorState.create({ doc: ALONE, extensions: [editorInfoField, editorLivePreviewField, lines, obsidian, blockEmbedExtension(slow)] }),
	});
	const steps: Step[] = [];
	const read = (step: string): void => {
		steps.push({
			step,
			blocks: view.contentDOM.querySelectorAll(".handwriting-block").length,
			obsidians: view.contentDOM.querySelectorAll(".image-embed").length,
		});
	};
	await settle();
	read("first build, the page not read yet");
	pane.remove();
	release();
	await settle();
	document.body.appendChild(pane);
	await settle();
	read("back in the page");
	view.destroy();
	return { steps, loads, endedOut };
}

export interface HeldPage {
	steps: Step[];
	loads: number;
}

async function blockHeldPage(): Promise<HeldPage> {
	const pane = freshPane();
	let mark: SvgCopyMarker = MARKED[BLOCK]!;
	let mtime = 1;
	let loads = 0;
	let release: () => void = () => {};
	const later = new Promise<void>((r) => {
		release = () => r();
	});
	const slow: BlockEmbedHost = {
		...host,
		stat: () => Promise.resolve({ mtime, size: 1 }),
		read: () => Promise.resolve(emptyCopySvg(mark)),
		loadBlock: async (pageId) => {
			loads++;
			if (loads > 1) await later;
			return blockPage(pageId);
		},
	};
	const at = ALONE.indexOf(EMBED);
	const embed = Decoration.replace({ widget: new ObsidianImageEmbed(), block: true }).range(at, at + EMBED.length);
	const obsidian = StateField.define<DecorationSet>({
		create: () => Decoration.set([embed]),
		update: (set, tr) => set.map(tr.changes),
		provide: (field) => EditorView.decorations.from(field),
	});
	const view = new EditorView({
		parent: pane,
		state: EditorState.create({ doc: ALONE, extensions: [editorInfoField, editorLivePreviewField, lines, obsidian, blockEmbedExtension(slow)] }),
	});
	const steps: Step[] = [];
	const read = (step: string): void => {
		steps.push({
			step,
			blocks: view.contentDOM.querySelectorAll(".handwriting-block").length,
			obsidians: view.contentDOM.querySelectorAll(".image-embed").length,
		});
	};
	await settle();
	read("first build");
	mark = MARKED[COPY]!;
	mtime = 2;
	view.dispatch({ changes: { from: view.state.doc.length, insert: " More." } });
	await settle();
	read("a newer picture, its page not read yet");
	release();
	await settle();
	read("its page read");
	view.destroy();
	return { steps, loads };
}

class KeptImageEmbed extends WidgetType {
	builds = 0;
	private kept: HTMLElement | null = null;

	constructor(private readonly address: () => string) {
		super();
	}

	eq(): boolean {
		return true;
	}

	toDOM(): HTMLElement {
		if (this.kept) return this.kept;
		this.builds++;
		const el = document.createElement("div");
		el.className = "internal-embed image-embed";
		el.setAttribute("src", BLOCK);
		const img = el.appendChild(document.createElement("img"));
		img.style.maxWidth = "100%";
		img.setAttribute("src", this.address());
		this.kept = el;
		return el;
	}
}

export interface PictureSeen {
	blocks: number;
	obsidians: number;
	picture: string | null;
}

export interface StillPicture {
	steps: { step: string; a: PictureSeen; b: PictureSeen }[];
	builds: number[];
	drawn?: { natural: [number, number]; box: { x: number; y: number; width: number; height: number } };
}

async function blockStillPicture(options: { origin?: string; keep?: boolean } = {}): Promise<StillPicture> {
	const pane = freshPane();
	const other = document.body.appendChild(document.createElement("div"));
	other.className = "markdown-source-view is-live-preview";
	other.style.width = "640px";
	let mtime = 1;
	let mark: SvgCopyMarker = MARKED[BLOCK]!;
	const heard = new Set<(path: string) => void>();
	const address = (): string => `${options.origin ?? "app://vault"}/${encodeURI(BLOCK)}?${mtime}`;
	const live: BlockEmbedHost = {
		...host,
		stat: () => Promise.resolve({ mtime, size: 1 }),
		read: () => Promise.resolve(emptyCopySvg(mark)),
		onSvgChange: (run) => {
			heard.add(run);
			return () => void heard.delete(run);
		},
		pictureSrc: (path) => (path === BLOCK ? address() : null),
	};
	const widgets: KeptImageEmbed[] = [];
	const at = ALONE.indexOf(EMBED);
	const obsidian = StateField.define<DecorationSet>({
		create: () => {
			const widget = new KeptImageEmbed(address);
			widgets.push(widget);
			return Decoration.set([Decoration.replace({ widget, block: true }).range(at, at + EMBED.length)]);
		},
		update: (set, tr) => set.map(tr.changes),
		provide: (field) => EditorView.decorations.from(field),
	});
	const extension = blockEmbedExtension(live);
	const open = (parent: HTMLElement, anchor: number): EditorView =>
		new EditorView({
			parent,
			state: EditorState.create({ doc: ALONE, selection: { anchor }, extensions: [editorInfoField, editorLivePreviewField, lines, obsidian, extension] }),
		});
	const onLine = at + 3;
	const a = open(pane, 5);
	await settle();
	const b = open(other, onLine);
	await settle();
	const seen = (view: EditorView): PictureSeen => ({
		blocks: view.contentDOM.querySelectorAll(".handwriting-block").length,
		obsidians: view.contentDOM.querySelectorAll(".image-embed").length,
		picture: view.contentDOM.querySelector(".image-embed img")?.getAttribute("src") ?? null,
	});
	const steps: StillPicture["steps"] = [];
	const read = (step: string): void => void steps.push({ step, a: seen(a), b: seen(b) });
	read("A shows the block, B has the caret on its line");
	mtime = 2;
	mark = { ...mark, stamp: "1:2:5" };
	for (const run of heard) run(BLOCK);
	await settle();
	read("the svg written");
	a.dispatch({ selection: { anchor: onLine } });
	await settle();
	read("A's caret on the block's line");
	const out: StillPicture = { steps, builds: widgets.map((w) => w.builds) };
	const img = a.contentDOM.querySelector<HTMLImageElement>(".image-embed img");
	if (options.origin && img) {
		for (let i = 0; i < 100 && !(img.complete && img.naturalWidth > 0); i++) await new Promise((r) => setTimeout(r, 20));
		await settle();
		const r = img.getBoundingClientRect();
		out.drawn = { natural: [img.naturalWidth, img.naturalHeight], box: { x: r.left, y: r.top, width: r.width, height: r.height } };
	}
	if (!options.keep) {
		a.destroy();
		b.destroy();
	}
	return out;
}

(window as unknown as Record<string, unknown>).blockMount = blockMount;
(window as unknown as Record<string, unknown>).blockStillPicture = blockStillPicture;
(window as unknown as Record<string, unknown>).blockHeldPage = blockHeldPage;
(window as unknown as Record<string, unknown>).blockTwoStamps = blockTwoStamps;
(window as unknown as Record<string, unknown>).blockOutOfPage = blockOutOfPage;
