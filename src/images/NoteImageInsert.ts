import { editorInfoField, Platform, type App, type TFile, type Vault } from "obsidian";
import { tl } from "../i18n/tl";
import { focusClaimedPenEditor } from "../inline/InlineFocus";
import type { overlayForActiveEditor } from "../inline/InkOverlayRegistry";
import type { HandwritingPlugin } from "../main";
import { runDetached } from "../util/Detached";
import { copyPicture, dropCopy, isCopied, lastCopied, pictureOnItsWay, type CopiedPicture } from "./NoteImageCopy";
import { carriesImage, carriesOtherFile, namedPictures, noteInput, noteWriting, type NamedPictures } from "./NoteImageInput";
import { pictureLinkFile } from "../inline/InkAttachments";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore, NoteRecord } from "../inline/InlineInkStore";
import { HANDLE_POINTER_PX, handlePoints, leftLimit } from "../inline/LassoTransform";
import { WRITE_ATTEMPTS, WRITE_RETRY_MS } from "../persistence/PageStore";
import { newPageId } from "../model/PageData";
import { depthAtRightClick, depthOfPicked, depthWords, setDepth, type DepthPick } from "./NoteImageDepth";
import { imageStore } from "./NoteImageFiles";
import { pageImages } from "./NoteImageSelection";
import { saveThenInsertNoteImages } from "./NoteImageStore";
import { onPageDrop, pastePlace, placeAt, pointOf, rightClickPlace, shownPage, type Point } from "./NotePointer";

function clipboardImages(data: DataTransfer): File[] {
	const files: File[] = [];
	for (const item of Array.from(data.items ?? [])) {
		if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
		const file = item.getAsFile();
		if (file) files.push(file);
	}
	return files.length ? files : Array.from(data.files ?? []).filter(file => file.type.startsWith("image/"));
}

const PAGE_PICTURES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]);

class VaultPicture {
	constructor(private readonly vault: Vault, readonly file: TFile) {}
	arrayBuffer(): Promise<ArrayBuffer> { return this.vault.readBinary(this.file); }
	async asFile(): Promise<File> {
		const { name, extension } = this.file, type = extension.toLowerCase();
		return new File([await this.arrayBuffer()], name, { type: "image/" + (type === "jpg" ? "jpeg" : type) });
	}
}

type Incoming = File | VaultPicture;

function unescaped(address: string): string | null {
	try {
		return decodeURIComponent(address.replace(/[?#][^]*$/, ""));
	} catch {
		return null;
	}
}

function vaultPictures({ vault, metadataCache }: App, path: string, named: NamedPictures): VaultPicture[] | null {
	const note = vault.getFileByPath(path);
	if (!note) return null;
	const linked = (link: string) => {
		const at = pictureLinkFile(link), to = at?.startsWith("m:") ? unescaped(at.slice(2)) : at?.slice(2);
		return to && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(to) ? metadataCache.getFirstLinkpathDest(to, path) : null;
	};
	const own = "links" in named ? null : unescaped(vault.getResourcePath(note)), root = own?.endsWith(path) ? own.slice(0, -path.length) : null;
	const shown = (address: string) => {
		const at = unescaped(address);
		return root && at?.startsWith(root) ? vault.getFileByPath(at.slice(root.length)) : null;
	};
	const files = "links" in named ? named.links.map(linked) : named.addresses.map(shown);
	return files.every(file => file !== null && PAGE_PICTURES.has(file.extension.toLowerCase())) ? files.map(file => new VaultPicture(vault, file!)) : null;
}

function writable(o: InkOverlayPlugin, ink: InlineInkStore, firstId?: string, waits = false) {
	if (o.destroyed || o.retiring || o.view.state.readOnly || !o.ownsMarkdownEditorRoot()) return null;
	const binding = o.reloadBinding();
	const info = o.view.state.field(editorInfoField, false);
	if (!binding || !info?.file || !info.app || info.file.extension.toLowerCase() !== "md") return null;
	const { path, file } = binding;
	if (o.lastPath !== path || o.lastFile !== file || info.app.vault.getFileByPath(path) !== file) return null;
	const rec = ink.byPath.get(path), host = ink.host, store = imageStore(info.app);
	if (!rec || !host || !store || store.migrating || !ink.isLoaded(path) || ink.isHeldReadOnly(path) ||
		rec.reloading || (!waits && (rec.loadInFlight || rec.claimInFlight)) || rec.claimRefused) return null;
	const told = host.readPageId(path) ?? firstId ?? null;
	if (told !== rec.pageId && !(waits && (told === null || rec.claimInFlight))) return null;
	return { ...binding, app: info.app, store, host, rec, pageId: rec.pageId, identity: rec.historyIdentity };
}

async function sizeImage(file: Incoming, like: CopiedPicture | null) {
	const ours = file instanceof VaultPicture;
	for (let attempt = 1; ; attempt++) {
		try {
			const source = ours ? await file.asFile() : file, bitmap = await createImageBitmap(source);
			const { width, height } = bitmap, shown = like && isCopied(bitmap, like) ? like.shown : null;
			bitmap.close();
			if (width > 0 && height > 0 && source.size > 0) return { width, height, file, shown };
		} catch (err) {
			if (ours) console.error("[handwriting] read a pasted picture", err);
		}
		if (!ours || attempt >= WRITE_ATTEMPTS) return null;
		await new Promise<void>(done => window.setTimeout(done, WRITE_RETRY_MS));
	}
}

type Target = NonNullable<ReturnType<typeof writable>>;
type Binding = ReturnType<InkOverlayPlugin["reloadBinding"]>;

function sameNote(a: Binding, b: Binding): boolean {
	return a?.file === b?.file && a?.path === b?.path && a?.editor === b?.editor && a?.attachment === b?.attachment && a?.epoch === b?.epoch;
}

function current(o: InkOverlayPlugin, ink: InlineInkStore, target: Target, firstId?: string, waits = false): boolean {
	const now = writable(o, ink, firstId, waits);
	return !!now && sameNote(now, target) && now.host === target.host &&
		now.store === target.store && now.rec === target.rec && now.pageId === (target.pageId ?? firstId ?? null) &&
		now.identity === target.identity && ink.pathForHistoryIdentity(target.identity) === target.path;
}

export function picturePicker(o: InkOverlayPlugin | null, ink: InlineInkStore, clicked: Point | null = null) {
	if (!o || o.penBlock || o.blockSelectionTag) return null;
	const target = writable(o, ink);
	if (!target) return null;
	return () => {
		if (!current(o, ink, target)) return;
		const spot = clicked ?? pastePlace(o), input = o.view.dom.ownerDocument.defaultView?.createEl("input");
		if (!input) return;
		input.type = "file";
		input.accept = "image/*";
		input.addEventListener("change", () => {
			const file = input.files?.[0];
			if (!file || !file.type.startsWith("image/") || !current(o, ink, target)) return;
			runDetached(insertFiles(o, ink, target, [file], spot), "insert-picture");
		}, { once: true });
		input.click();
	};
}

function depthMover(o: InkOverlayPlugin | null | undefined, ink: InlineInkStore, pick: DepthPick | null) {
	if (!o || !pick || o.penBlock || o.blockSelectionTag) return null;
	const target = writable(o, ink);
	if (!target) return null;
	return () => { if (current(o, ink, target)) setDepth(o, ink, pick); };
}

export function registerPictureEvents(
	plugin: HandwritingPlugin, ink: InlineInkStore, lookup: typeof overlayForActiveEditor,
): void {
	plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor, info) => {
		const o = info.file && lookup(editor, info.file);
		const pick = picturePicker(o, ink, o && rightClickPlace(o));
		if (pick) menu.addItem(item => item.setTitle(tl("Insert image")).setIcon("image").onClick(pick));
		const at = o ? depthAtRightClick(o, ink) : null, move = depthMover(o, ink, at);
		if (at && move) menu.addItem(item => item.setTitle(depthWords(at.behind)).setIcon(at.behind ? "send-to-back" : "bring-to-front").onClick(move));
		if (!o || !at) return;
		if (at.behind) noteWriting(o.container);
		const clicked = o.reloadBinding();
		menu.addItem(item => item.setTitle(tl("Copy image")).setIcon("copy").onClick(() => {
			if (o.destroyed || !sameNote(o.reloadBinding(), clicked)) return;
			focusClaimedPenEditor(o.view, Platform.isMobileApp);
			copyPicture(o, ink, at.ids[0]);
		}));
	}));
	for (const behind of [true, false]) {
		plugin.addCommand({
			id: behind ? "picture-behind-text" : "picture-in-front-of-text",
			name: depthWords(behind),
			editorCheckCallback: (checking, editor, info) => {
				const o = info.file && lookup(editor, info.file);
				const move = depthMover(o, ink, o ? depthOfPicked(o, ink, behind) : null);
				if (!checking) move?.();
				return !!move;
			},
		});
	}
	const put = (o: InkOverlayPlugin, data: DataTransfer, at: Point) =>
		runDetached(pasteNoteImages(o, ink, data, shownPage(o) && placeAt(o, at), null), "drop-picture");
	plugin.registerEvent(plugin.app.workspace.on("editor-drop", (event, editor, info) => {
		const data = event.dataTransfer;
		if (event.defaultPrevented || !info.file || !data || !carriesImage(data) || carriesOtherFile(data)) return;
		const o = lookup(editor, info.file);
		if (!o || !takesPictures(o)) return;
		event.preventDefault();
		put(o, data, { x: event.clientX, y: event.clientY });
	}));
	onPageDrop({
		takes: (o, data) => bringsPictures(data) && takesPictures(o),
		put: (o, data, at) => { if (takesPictures(o)) put(o, data, at); },
	});
	plugin.register(() => { onPageDrop(null); dropCopy(); });
}

function takesPictures(o: InkOverlayPlugin): boolean {
	return noteInput(o.container) === "writing" && o.ownsMarkdownEditorRoot() && !o.penBlock && !o.blockSelectionTag;
}

function bringsPictures(data: DataTransfer): boolean {
	return carriesImage(data) && !Array.from(data.items ?? []).some(item => item.kind === "file" && !item.type.startsWith("image/"));
}

export async function pasteNoteImages(o: InkOverlayPlugin, ink: InlineInkStore, data: DataTransfer, spot = pastePlace(o), like = lastCopied()): Promise<void> {
	const target = writable(o, ink, undefined, true);
	if (target) await insertFiles(o, ink, target, clipboardImages(data), spot, like);
}

export function pastePictureOnItsWay(o: InkOverlayPlugin, ink: InlineInkStore): boolean {
	const copy = takesPictures(o) ? pictureOnItsWay() : null;
	if (!copy) return false;
	const target = writable(o, ink, undefined, true);
	if (target) runDetached(insertFiles(o, ink, target, copy.then(made => made ? [made.file] : []), pastePlace(o), copy), "paste-picture");
	return true;
}

export function pasteVaultPictures(o: InkOverlayPlugin, ink: InlineInkStore, data: DataTransfer): boolean {
	const named = takesPictures(o) ? namedPictures(data) : null, target = named && writable(o, ink, undefined, true);
	const pictures = target && vaultPictures(target.app, target.path, named);
	if (!pictures) return false;
	runDetached(insertFiles(o, ink, target, pictures, pastePlace(o)), "paste-picture");
	return true;
}

function handleReach(zoom: number, cssScale: number): number {
	return HANDLE_POINTER_PX / 2 / (zoom * cssScale) - handlePoints({ x: 0, y: 0, width: 0, height: 0 }, zoom, cssScale).nw.x;
}

const STACK_GAP = 16;

type Size = { width: number; height: number };
type Box = Point & Size;

const LEAST_ROOM_PX = 96;

const LEAST_HALF_PX = 320;

function pictureArea(o: InkOverlayPlugin) {
	const shown = shownPage(o);
	if (!shown) return null;
	const { zoom } = o.camera.snapshot, wide = shown.right - shown.left, high = shown.bottom - shown.top;
	const edge = Math.min(handleReach(zoom, o.cssScale), wide / 4, high / 4);
	const inset = handleReach(zoom, o.cssScale / o.pinchScaleNow);
	const page = leftLimit(o);
	const area = { left: Math.max(shown.left + edge, page + inset), right: shown.right - edge, top: Math.max(0, shown.top + edge), bottom: shown.bottom - edge };
	let width = Infinity;
	const layout = o.viewportLayout, path = o.filePath();
	if (!o.canvasMode && o.pinchScaleNow !== 1 && layout && layout.externalScale > 0 && path) {
		const paper = o.regularPage, own = (layout.width - layout.gutterScreen / layout.externalScale) / o.fontZoom;
		width = own - 2 * inset;
		area.right = Math.min(area.right, page + Math.max(own, o.regularPageWidth(path) / o.fontZoom) - inset);
		const foot = paper?.path === path ? placeAt(o, { x: 0, y: paper.el.getBoundingClientRect().bottom }) : null;
		if (foot) area.bottom = Math.min(area.bottom, foot.y - inset);
	}
	if (!(area.right > area.left)) Object.assign(area, { left: shown.left + edge, right: shown.right - edge });
	const shownTo = shown.bottom - edge, under = shownTo - area.top, px = zoom * o.cssScale;
	const half = (shows: number) => Math.max(shows / 2, LEAST_HALF_PX / px);
	return {
		...area, shownTo, centre: { x: (shown.left + shown.right) / 2, y: (shown.top + shown.bottom) / 2 },
		width: Math.min(width, area.right - area.left, half(wide)),
		height: Math.min(under * px < LEAST_ROOM_PX ? high - 2 * edge : under, half(high)),
	};
}

function freePlace(there: readonly Box[], size: Size, own: Point, at: Point, right: number, copied: boolean): Point {
	const near = (a: number, b: number, by = 0.5) => Math.abs(a - b) < by;
	const apart = (pushed: boolean) => (pushed || copied ? STACK_GAP - 0.5 : 0.5), byX = apart(at.x !== own.x), byY = apart(at.y !== own.y);
	let { x, y } = at;
	const hides = () => there.some(i => near(i.x, x, byX) && near(i.y, y, byY) && near(i.width, size.width) && near(i.height, size.height));
	while (hides()) {
		if (x + STACK_GAP <= right) x += STACK_GAP;
		y += STACK_GAP;
	}
	return { x, y };
}

type Made = {
	o: InkOverlayPlugin; spot: Point | null; until: number; point: Point | null; area: ReturnType<typeof pictureArea>;
	like: CopiedPicture | null | Promise<CopiedPicture | null>;
};

type Line = { last?: Promise<void>; id?: string; until: number; made: Set<Made> };
const lines = new WeakMap<NoteRecord, Line>();

const REPORT_MS = 10_000, REPORT_POLL_MS = 100;
const pause = () => new Promise<void>(resolve => window.setTimeout(resolve, REPORT_POLL_MS));

async function endLine(ink: InlineInkStore, { rec, host, identity }: Target, line: Line, mine: Promise<void>): Promise<void> {
	try {
		while (line.last === mine && line.id !== undefined && performance.now() < line.until) {
			const path = ink.pathForHistoryIdentity(identity);
			if (path === null || ink.byPath.get(path) !== rec || ink.host !== host || host.readPageId(path) !== null) return;
			await pause();
		}
	} finally {
		if (line.last === mine) lines.delete(rec);
	}
}

async function insertFiles(
	o: InkOverlayPlugin, ink: InlineInkStore, target: Target, files: Incoming[] | Promise<Incoming[]>, spot: Point | null, like: Made["like"] = null,
): Promise<void> {
	const { rec } = target, line = lines.get(rec) ?? { until: 0, made: new Set() };
	const made: Made = { o, spot, until: performance.now() + REPORT_MS, point: spot && pointOf(o, spot), area: pictureArea(o), like };
	const turn = () => insertNow(ink, target, files, line, made);
	line.made.add(made);
	lines.set(rec, line);
	const mine = line.last = line.last ? line.last.then(turn, turn) : turn();
	try {
		await mine;
	} finally {
		line.made.delete(made);
		await endLine(ink, target, line, mine);
	}
}

async function measured(o: InkOverlayPlugin, stands: () => boolean): Promise<void> {
	let done = false;
	const measure = new Promise<void>(resolve => o.view.requestMeasure({ read: () => queueMicrotask(() => { done = true; resolve(); }) }));
	while (!done && stands()) await Promise.race([measure, pause()]);
}

function pin(line: Line): void {
	for (const m of line.made) m.point = m.spot && pointOf(m.o, m.spot);
}

async function follow(line: Line, o: InkOverlayPlugin, stands: () => boolean): Promise<void> {
	if (stands()) await measured(o, stands);
	for (const m of line.made) if (!m.o.destroyed) Object.assign(m, { area: pictureArea(m.o), spot: m.point && placeAt(m.o, m.point) });
}

async function admitted(ink: InlineInkStore, asked: Target, line: Line, { o, until }: Made): Promise<Target | null> {
	const { doc } = o.view.state, target = (): Target => ({ ...asked, pageId: asked.pageId ?? asked.rec.pageId });
	const stands = (waits = false) => current(o, ink, target(), line.id, waits);
	if (stands()) return target();
	pin(line);
	while (!stands()) {
		if (performance.now() >= until || !stands(true)) return null;
		await pause();
	}
	if (o.view.state.doc !== doc) await follow(line, o, () => stands());
	return stands() ? target() : null;
}

async function insertNow(ink: InlineInkStore, asked: Target, files: Incoming[] | Promise<Incoming[]>, line: Line, made: Made): Promise<void> {
	const { o } = made, early = await admitted(ink, asked, line, made), decoded = [];
	if (!early) return;
	const like = await made.like;
	for (const file of await files) {
		const item = await sizeImage(file, like);
		if (item) decoded.push(item);
		else if (file instanceof VaultPicture) return early.store.onWriteError?.(early.rec.pageId ?? "", file.file.path);
	}
	if (!decoded.length || !o.container) return;
	const target = await admitted(ink, early, line, made);
	if (!target) return;
	const stands = () => current(o, ink, target, line.id);
	made.area ??= pictureArea(o);
	if (!made.area) return;
	if (target.pageId === null && line.id === undefined) {
		pin(line);
		const id = await ink.claimNoteId(target.path);
		if (id === null) return;
		Object.assign(line, { id, until: performance.now() + REPORT_MS });
		await follow(line, o, stands);
		if (!stands() || !made.area) return;
	}
	const { left, right, top, bottom, shownTo, centre } = made.area, room = made.area;
	const dots = o.winRef.devicePixelRatio || 1;
	const sizes = decoded.map(item => {
		const { shown } = item, { width, height } = shown ?? item;
		const factor = shown ? 1 / o.fontZoom : Math.min(1 / dots, room.width / width, room.height / height);
		return { width: width * factor, height: height * factor };
	});
	const at = made.spot ?? centre, first = sizes[0]!, widest = Math.max(...sizes.map(s => s.width));
	const stack = sizes.reduce((sum, s) => sum + s.height + STACK_GAP, -STACK_GAP);
	const lowest = stack <= bottom - top ? bottom - stack : stack <= shownTo - top ? shownTo - stack : Infinity;
	const most = { x: Math.max(left, right - widest), y: Math.max(top, Math.min(bottom - first.height, lowest)) };
	const put = { x: Math.max(left, Math.min(most.x, at.x - first.width / 2)), y: Math.max(top, Math.min(most.y, at.y - first.height / 2)) };
	const own = { x: at.x - first.width / 2, y: at.y - first.height / 2 };
	const free = freePlace(pageImages(o, ink), first, own, put, most.x, !!decoded[0]!.shown), { x } = free;
	let { y } = free;
	const items = decoded.map((item, index) => {
		const image = { id: newPageId(), x, y, ...sizes[index]!, z: index };
		y += image.height + STACK_GAP;
		return { image, read: () => item.file.arrayBuffer() };
	});
	await saveThenInsertNoteImages(ink, target.identity, target.store, items, {
		stands,
		dispatch: step => {
			o.dispatchInk(step);
			o.updateExtent(true);
			o.scheduleRepaint();
			o.repaintPath(target.path);
		},
	});
}
