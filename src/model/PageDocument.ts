import { InkStroke } from "../ink/Stroke";
import {
	MarkdownBlock,
	MarkdownImage,
	MD_VERSION,
	ParsedMarkdownPage,
	composeMarkdownPage,
	parseMarkdownPage,
	updateFrontmatter,
} from "./MarkdownPage";
import { ImageData, PageData, TextBoxData, emptyPage, newPageId } from "./PageData";
import { joinImages, joinPage } from "./PageJoin";
import { tl } from "../i18n/tl";

export interface DocBox {
	data: TextBoxData;
	text: string;
}

export const BODY_BOX_ID = "handwriting-body";

export interface DocImage {
	data: ImageData;
	target: string;
}

export interface ReconcileResult {
	added: DocBox[];
	removed: string[];
	changed: DocBox[];
	addedImages: DocImage[];
	removedImages: string[];
	skipped: string[];
	frontmatterChanged: boolean;
	extraChanged: boolean;
	get dirty(): boolean;
}

export class PageDocument {
	pageId = "";
	frontmatter: string[] = [];
	extra = "";
	page: PageData = emptyPage("");
	private texts = new Map<string, string>();
	private imageTargets = new Map<string, string>();

	spatialFutureVersion: number | undefined;
	spatialDamaged = false;
	markdownFutureVersion: number | undefined;

	bodyMode = false;
	private bodyOrigin = false;
	private rawMd = "";
	private rawBody = "";
	private eol: "\r\n" | "\n" = "\n";
	private bodyEdited = false;
	private geometryEdited = false;
	private inReconcile = false;
	markdownDirty = false;
	identityClaimed = false;

	loadMarkdown(md: string): ParsedMarkdownPage & { generatedId: boolean } {
		const parsed = parseMarkdownPage(md);
		let generatedId = false;
		let pageId = parsed.pageId;
		if (!pageId) {
			pageId = newPageId();
			generatedId = true;
		}
		this.pageId = pageId;
		this.frontmatter = parsed.frontmatter;
		this.extra = parsed.extra;
		this.rawMd = md;
		this.rawBody = parsed.rawBody;
		this.eol = parsed.eol;
		this.bodyEdited = false;
		this.geometryEdited = false;
		this.markdownDirty = false;
		this.identityClaimed = !generatedId;
		this.bodyMode = parsed.blocks.length === 0 && parsed.images.length === 0;
		this.bodyOrigin = this.bodyMode;
		this.markdownFutureVersion =
			parsed.version !== undefined && parsed.version > MD_VERSION ? parsed.version : undefined;
		return { ...parsed, pageId, generatedId };
	}

	loadMarkdownPreview(md: string): ParsedMarkdownPage {
		return parseMarkdownPage(md);
	}

	applySidecar(
		sidecar: PageData | undefined,
		blocks: readonly MarkdownBlock[],
		embeds: readonly MarkdownImage[],
		defaultWidth: number
	): {
		boxes: DocBox[];
		images: DocImage[];
		orphanedText: number;
		droppedGeometry: number;
	} {
		this.page = sidecar ?? emptyPage(this.pageId);
		this.page.pageId = this.pageId;

		const effectiveBlocks = this.bodyMode
			? [{ id: BODY_BOX_ID, text: this.rawBody.trim() }]
			: blocks;
		const joined = joinPage(effectiveBlocks, this.page.textBoxes, { defaultWidth });
		this.page.textBoxes = joined.boxes.map((b) => b.data);
		this.texts.clear();
		for (const b of joined.boxes) this.texts.set(b.data.id, b.text);
		if (this.bodyMode) this.extra = "";

		const joinedImages = joinImages(embeds, this.page.images, { defaultWidth });
		this.page.images = joinedImages.images.map((im) => im.data);
		this.imageTargets.clear();
		for (const im of joinedImages.images) this.imageTargets.set(im.data.id, im.target);

		return {
			boxes: joined.boxes,
			images: joinedImages.images,
			orphanedText: joined.orphanedText,
			droppedGeometry: joined.droppedGeometry + joinedImages.droppedGeometry,
		};
	}

	get strokes(): InkStroke[] {
		return this.page.strokes;
	}

	get boxes(): DocBox[] {
		return this.page.textBoxes.map((data) => ({
			data,
			text: this.texts.get(data.id) ?? "",
		}));
	}

	textOf(id: string): string {
		return this.texts.get(id) ?? "";
	}

	get images(): DocImage[] {
		return this.page.images.map((data) => ({
			data,
			target: this.imageTargets.get(data.id) ?? "",
		}));
	}

	targetOf(id: string): string {
		return this.imageTargets.get(id) ?? "";
	}

	hasImage(id: string): boolean {
		return this.page.images.some((im) => im.id === id);
	}

	indexOfImage(id: string): number {
		return this.page.images.findIndex((im) => im.id === id);
	}

	imageData(id: string): ImageData | undefined {
		return this.page.images.find((im) => im.id === id);
	}

	addImage(data: ImageData, target: string, index?: number): void {
		this.markdownDirty = true;
		if (index === undefined || index >= this.page.images.length) {
			this.page.images.push(data);
		} else {
			this.page.images.splice(Math.max(0, index), 0, data);
		}
		this.imageTargets.set(data.id, target);
		this.syncMode();
	}

	removeImage(id: string): { data: ImageData; target: string; index: number } | undefined {
		const index = this.page.images.findIndex((im) => im.id === id);
		if (index < 0) return undefined;
		this.markdownDirty = true;
		const data = this.page.images[index]!;
		const target = this.imageTargets.get(id) ?? "";
		this.page.images.splice(index, 1);
		this.imageTargets.delete(id);
		this.syncMode();
		return { data, target, index };
	}

	hasBox(id: string): boolean {
		return this.page.textBoxes.some((b) => b.id === id);
	}

	indexOfBox(id: string): number {
		return this.page.textBoxes.findIndex((b) => b.id === id);
	}

	boxData(id: string): TextBoxData | undefined {
		return this.page.textBoxes.find((b) => b.id === id);
	}

	get spatialWritable(): boolean {
		return this.spatialFutureVersion === undefined && !this.spatialDamaged;
	}

	get markdownWritable(): boolean {
		return this.markdownFutureVersion === undefined;
	}

	setText(id: string, text: string): void {
		if (!this.hasBox(id)) return;
		if (this.texts.get(id) === text) return;
		this.texts.set(id, text);
		if (this.bodyMode && id === BODY_BOX_ID) this.bodyEdited = true;
		this.markdownDirty = true;
		this.syncMode();
	}

	noteGeometryEdited(): void {
		this.geometryEdited = true;
	}

	get hasSpatialState(): boolean {
		if (!this.bodyMode) return true;
		return (
			this.page.strokes.length > 0 ||
			this.page.images.length > 0 ||
			this.geometryEdited
		);
	}

	isSameDocument(pageId: string | undefined): boolean {
		return pageId === undefined || pageId === this.pageId;
	}

	private syncMode(): void {
		if (this.inReconcile) return;
		if (this.bodyMode) {
			const needsMarkers =
				this.page.images.length > 0 ||
				this.page.textBoxes.some(
					(b) =>
						b.id !== BODY_BOX_ID &&
						(this.texts.get(b.id) ?? "").trim().length > 0
				);
			if (needsMarkers) this.materialize();
		} else {
			this.dematerialize();
		}
	}

	private materialize(): void {
		if (!this.bodyMode) return;
		this.bodyMode = false;
		this.bodyEdited = false;
		this.markdownDirty = true;
	}

	private dematerialize(): void {
		if (this.bodyMode || !this.bodyOrigin) return;
		if (this.page.images.length > 0) return;
		const boxes = this.page.textBoxes;
		if (boxes.length > 1) return;
		if (boxes.length === 1 && boxes[0]!.id !== BODY_BOX_ID) return;
		const currentBody = boxes.length === 1 ? this.texts.get(BODY_BOX_ID) ?? "" : "";
		this.bodyMode = true;
		this.bodyEdited = currentBody !== this.rawBody.trim();
		this.markdownDirty = true;
	}

	addBox(data: TextBoxData, text: string, index?: number): void {
		if (index === undefined || index >= this.page.textBoxes.length) {
			this.page.textBoxes.push(data);
		} else {
			this.page.textBoxes.splice(Math.max(0, index), 0, data);
		}
		this.texts.set(data.id, text);
		if (this.bodyMode && data.id === BODY_BOX_ID) {
			this.bodyEdited = text !== this.rawBody.trim();
			this.markdownDirty = true;
			return;
		}
		if (!this.bodyMode) this.markdownDirty = true;
		this.syncMode();
	}

	removeBox(id: string): { data: TextBoxData; text: string; index: number } | undefined {
		const index = this.page.textBoxes.findIndex((b) => b.id === id);
		if (index < 0) return undefined;
		const data = this.page.textBoxes[index]!;
		const text = this.texts.get(id) ?? "";
		this.page.textBoxes.splice(index, 1);
		this.texts.delete(id);
		if (this.bodyMode && id === BODY_BOX_ID) {
			const hadText = text.length > 0 || this.rawBody.trim().length > 0;
			if (hadText) {
				this.bodyEdited = true;
				this.markdownDirty = true;
			}
			return { data, text, index };
		}
		if (!this.bodyMode) this.markdownDirty = true;
		this.syncMode();
		return { data, text, index };
	}

	claimIdentity(): void {
		if (this.identityClaimed) return;
		this.identityClaimed = true;
		this.markdownDirty = true;
	}

	compose(): string {
		if (this.bodyMode) {
			if (!this.bodyEdited && !this.identityClaimed) return this.rawMd;
			const body = this.bodyEdited ? this.texts.get(BODY_BOX_ID) ?? "" : this.rawBody;
			const fm = this.identityClaimed
				? updateFrontmatter(this.frontmatter, this.pageId, { version: false })
				: this.frontmatter;
			if (fm.length === 0) return body.replace(/^\r?\n/, "");
			const eol = this.eol;
			return `---${eol}${fm.join(eol)}${eol}---${eol}${body}`;
		}
		return composeMarkdownPage({
			pageId: this.pageId,
			frontmatter: this.frontmatter,
			blocks: this.page.textBoxes.map((b) => ({
				id: b.id,
				text: this.texts.get(b.id) ?? "",
			})),
			images: this.page.images.map((im) => ({
				id: im.id,
				target: this.imageTargets.get(im.id) ?? "",
			})),
			extra: this.extra,
		});
	}

	reconcile(
		md: string,
		opts: { editingId?: string | null; defaultWidth: number }
	): ReconcileResult {
		const parsed = parseMarkdownPage(md);
		const added: DocBox[] = [];
		const removed: string[] = [];
		const changed: DocBox[] = [];
		const skipped: string[] = [];
		const addedImages: DocImage[] = [];
		const removedImages: string[] = [];
		let editingId = opts.editingId ?? null;

		if (this.bodyMode) {
			if (parsed.blocks.length === 0 && parsed.images.length === 0) {
				return this.reconcileBody(md, parsed, editingId);
			}
			if (editingId === BODY_BOX_ID) editingId = null;
			this.bodyMode = false;
			this.bodyEdited = false;
		}
		this.inReconcile = true;
		try {

		const incoming = new Map<string, string>();
		for (const b of parsed.blocks) incoming.set(b.id, b.text);

		for (const existing of [...this.page.textBoxes]) {
			if (!incoming.has(existing.id)) {
				if (existing.id === editingId) {
					skipped.push(existing.id);
					continue;
				}
				this.removeBox(existing.id);
				removed.push(existing.id);
			}
		}

		const unknownBlocks = parsed.blocks.filter((b) => !this.hasBox(b.id));
		if (unknownBlocks.length > 0) {
			const placed = joinPage(unknownBlocks, [], {
				defaultWidth: opts.defaultWidth,
				fallbackY: this.nextFreeY(),
			});
			for (const box of placed.boxes) {
				this.addBox(box.data, box.text);
				added.push(box);
			}
		}

		for (const data of this.page.textBoxes) {
			const next = incoming.get(data.id);
			if (next === undefined) continue;
			if (added.some((a) => a.data.id === data.id)) continue;
			if (this.texts.get(data.id) === next) continue;
			if (data.id === editingId) {
				skipped.push(data.id);
				continue;
			}
			this.texts.set(data.id, next);
			changed.push({ data, text: next });
		}

		const incomingImages = new Map<string, string>();
		for (const im of parsed.images) incomingImages.set(im.id, im.target);

		for (const existing of [...this.page.images]) {
			if (!incomingImages.has(existing.id)) {
				this.removeImage(existing.id);
				removedImages.push(existing.id);
			}
		}
		const newEmbeds = parsed.images.filter((im) => !this.hasImage(im.id));
		if (newEmbeds.length > 0) {
			const placed = joinImages(newEmbeds, [], {
				defaultWidth: opts.defaultWidth,
				fallbackY: this.nextFreeY(),
			});
			for (const im of placed.images) {
				this.addImage(im.data, im.target);
				addedImages.push(im);
			}
		}
		for (const im of parsed.images) {
			const target = incomingImages.get(im.id);
			if (target && this.imageTargets.get(im.id) !== target) {
				this.imageTargets.set(im.id, target);
			}
		}

		const frontmatterChanged =
			parsed.frontmatter.join("\n") !== this.frontmatter.join("\n");
		const extraChanged = parsed.extra !== this.extra;
		this.frontmatter = parsed.frontmatter;
		this.extra = parsed.extra;
		if (parsed.pageId) {
			this.pageId = parsed.pageId;
			this.identityClaimed = true;
		}

		return {
			added,
			removed,
			changed,
			skipped,
			addedImages,
			removedImages,
			frontmatterChanged,
			extraChanged,
			get dirty() {
				return (
					added.length > 0 ||
					removed.length > 0 ||
					changed.length > 0 ||
					addedImages.length > 0 ||
					removedImages.length > 0 ||
					frontmatterChanged ||
					extraChanged
				);
			},
		};
		} finally {
			this.inReconcile = false;
		}
	}

	private reconcileBody(
		md: string,
		parsed: ParsedMarkdownPage,
		editingId: string | null
	): ReconcileResult {
		const changed: DocBox[] = [];
		const skipped: string[] = [];
		const nextBody = parsed.rawBody;
		this.eol = parsed.eol;
		const editing = editingId === BODY_BOX_ID;
		const textChanged = nextBody.trim() !== (this.texts.get(BODY_BOX_ID) ?? "");

		if (textChanged && editing) {
			skipped.push(BODY_BOX_ID);
		} else if (textChanged) {
			this.texts.set(BODY_BOX_ID, nextBody.trim());
			this.rawBody = nextBody;
			this.rawMd = md;
			this.bodyEdited = false;
			const data = this.page.textBoxes.find((b) => b.id === BODY_BOX_ID);
			if (data) changed.push({ data, text: nextBody.trim() });
		} else {
			this.rawMd = md;
			this.rawBody = nextBody;
		}

		const frontmatterChanged = parsed.frontmatter.join("\n") !== this.frontmatter.join("\n");
		this.frontmatter = parsed.frontmatter;
		if (parsed.pageId) {
			this.pageId = parsed.pageId;
			this.identityClaimed = true;
		}

		return {
			added: [],
			removed: [],
			changed,
			skipped,
			addedImages: [],
			removedImages: [],
			frontmatterChanged,
			extraChanged: false,
			get dirty() {
				return changed.length > 0 || frontmatterChanged;
			},
		};
	}

	private nextFreeY(): number {
		let maxY = 0;
		let any = false;
		for (const b of this.page.textBoxes) {
			maxY = Math.max(maxY, b.y);
			any = true;
		}
		for (const im of this.page.images) {
			maxY = Math.max(maxY, im.y + im.height);
			any = true;
		}
		return any ? maxY + 140 : 40;
	}
}

export function inkRefusal(state: {
	loaded: boolean;
	spatialFutureVersion: number | undefined;
	spatialDamaged: boolean;
}): string | null {
	if (!state.loaded) {
		return tl("Handwriting: this page's saved ink is still loading. Try again in a moment.");
	}
	if (state.spatialFutureVersion !== undefined) {
		return tl("Handwriting: this page is read-only because a newer version of Handwriting wrote it. New ink could not be saved.");
	}
	if (state.spatialDamaged) {
		return tl("Handwriting: this page's saved ink cannot be read, so new ink cannot be saved either. The existing file has not been touched.");
	}
	return null;
}
