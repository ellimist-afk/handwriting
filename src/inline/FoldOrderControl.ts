import { Platform, setIcon } from "obsidian";
import { deviceHasTouch } from "./DeviceInput";
import {
	DEFAULT_FOLD_ORDER,
	MobileTools,
	nibInkColor,
	normalizeFoldOrder,
	stripBuildsButton,
	stripButtonFace,
	type MobileToolsHost,
	type StripButtonFace,
} from "./MobileTools";
import {
	derivedToolbarBlocks,
	FIXED_TOOL_IDS,
	moveBlock,
	offToolbarId,
	sameToolbarBlocks,
	trayIds,
	type BlockSpot,
	type ToolbarBlocks,
} from "./MobileToolsButtons";
import { onPenToolsChanged } from "./PenToolsMode";
import { type InkPreset } from "../ink/InkPresets";
import { type ToolbarCorner } from "./ToolbarCorner";
import { tl } from "../i18n/tl";

export function detectStripWidth(doc: Document, win: Window | null): number {
	for (const strip of Array.from(doc.querySelectorAll(".handwriting-mobile-tools"))) {
		if (strip.closest(".handwriting-fold-order")) continue;
		const pane = strip.parentElement;
		if (pane && pane.clientWidth > 0) return pane.clientWidth;
	}
	const editor =
		doc.querySelector(".workspace-leaf.mod-active .cm-editor") ?? doc.querySelector(".cm-editor");
	const editorPane = editor?.parentElement ?? null;
	if (editorPane && editorPane.clientWidth > 0) return editorPane.clientWidth;
	const root = doc.querySelector(".workspace-split.mod-root");
	if (root && root.clientWidth > 0) return root.clientWidth;
	return win?.innerWidth ?? 0;
}

function workspaceDocument(own: Document): Document {
	return typeof document === "undefined" ? own : document;
}

export interface PreviewStripReads {
	toolColor(tool: string): string;
	paletteFor(tool: string): ReadonlyArray<{ name: string; hex: string }>;
	recordingOn(): boolean;
}

export function previewStripHost(reads: PreviewStripReads): MobileToolsHost {
	return {
		exec: () => {},
		setPlacement: () => {},
		activeTool: () => "pen",
		eraserOn: () => false,
		eraserWholeStroke: () => false,
		setEraserWholeStroke: () => {},
		lassoOn: () => false,
		spaceOn: () => false,
		panOn: () => false,
		toolColor: (tool) => reads.toolColor(tool),
		eraserRadiusPx: () => 10,
		setEraserRadiusPx: () => {},
		inkSizeMult: () => 1,
		setInkSizeMult: () => {},
		canUndo: () => true,
		canRedo: () => true,
		canPasteInk: () => true,
		mouseInkOn: () => false,
		armMouseInkQuietly: () => {},
		disarmMouseInkQuietly: () => {},
		toast: () => {},
		recordingOn: () => reads.recordingOn(),
		hasInkSelection: () => true,
		paletteFor: (tool) => reads.paletteFor(tool),
		pickColor: () => {},
		presetsFor: (): readonly InkPreset[] => [],
		applyPreset: () => {},
		starPreset: () => {},
		forgetPreset: () => {},
		setEditorFocus: () => {},
		penInksHere: () => true,
		hasTouch: () => deviceHasTouch(),
		fingerInkAvailable: () => Platform.isIosApp && Platform.isPhone,
		canInsertBlock: () => true,
	};
}

export interface FoldOrderControlOptions {
	order(): readonly string[];
	blocks(): ToolbarBlocks | null;
	apply(blocks: ToolbarBlocks | null, order?: readonly string[]): void;
	corner(): ToolbarCorner;
	previewHost: MobileToolsHost;
	resetHost?: HTMLElement;
}

export interface DropRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface DropZone {
	zone: "row" | "tray";
	rect: DropRect;
	items: ReadonlyArray<{ id: string; rect: DropRect }>;
}

export interface DropAt {
	zone: "row" | "tray";
	before: string | null;
}

const inside = (r: DropRect, x: number, y: number): boolean => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

export function dropAt(x: number, y: number, zones: readonly DropZone[], rtl = false): DropAt | null {
	for (const z of zones) {
		if (!inside(z.rect, x, y)) continue;
		if (z.zone === "tray") return { zone: "tray", before: null };
		const past = (r: DropRect): boolean => (rtl ? x > (r.left + r.right) / 2 : x < (r.left + r.right) / 2);
		const before = z.items.find((it) => y < it.rect.top || (y <= it.rect.bottom && past(it.rect)))?.id ?? null;
		return { zone: z.zone, before };
	}
	return null;
}

interface DragState {
	id: string;
	pointerId: number;
	x0: number;
	y0: number;
	el: HTMLElement;
	moved: boolean;
	w: number;
	h: number;
	fx: number;
	fy: number;
	x: number;
	y: number;
	at: DropAt | null;
	fromRow: boolean;
	home: HTMLElement | null;
	places: Map<string, DropRect>;
}

const SMALLEST_BLOCK = 32;

const ICON_BLOCK = 22;

const SLOT_EXTRA = 14;

const DRAG_SLOP = 4;

const GAP_CLOSE_MS = 200;

let saidCount = 0;

export class FoldOrderControl {
	private readonly root: HTMLElement;
	private readonly fixedZone: HTMLElement;
	private readonly rowZone: HTMLElement;
	private readonly firstLine: HTMLElement;
	private readonly secondLine: HTMLElement;
	private readonly behindZone: HTMLElement;
	private readonly moreMark: HTMLElement;
	private readonly trayZone: HTMLElement;
	private readonly resetBtn: HTMLButtonElement;
	private readonly live: HTMLElement;
	private readonly measurePane: HTMLElement;
	private readonly blocksById = new Map<string, HTMLElement>();
	private full: ToolbarBlocks = { middle: [], end: [] };
	private order: readonly string[] = [];
	private readonly spots = new Map<string, BlockSpot>();
	private strip: MobileTools | null = null;
	private folded: string[] = [];
	private cramped = false;
	private drag: DragState | null = null;
	private gap: HTMLElement | null = null;
	private traySlot: HTMLElement | null = null;
	private width = 0;
	private measuring = false;
	private resizeWatch: { disconnect(): void } | null = null;
	private readonly win: Window | null;
	private readonly follow = (): void => {
		if (!this.drag && (this.strip?.stale() || normalizeFoldOrder(this.opts.order()).join() !== this.order.join())) this.syncFromSetting();
	};
	private readonly unfollow = onPenToolsChanged(this.follow);

	constructor(
		parent: HTMLElement,
		private readonly opts: FoldOrderControlOptions
	) {
		this.root = parent.createDiv({
			cls: "handwriting-fold-order",
			attr: { role: "group", "aria-label": tl("Toolbar buttons") },
		});
		this.win = this.root.ownerDocument.defaultView;
		const card = this.root.createDiv({ cls: "handwriting-blocks-card" });

		const bar = card.createDiv({ cls: "handwriting-blocks-bar" });
		for (const icon of ["grip-vertical", "chevron-right"]) {
			setIcon(bar.createSpan({ cls: "handwriting-blocks-decor", attr: { "aria-hidden": "true" } }), icon);
		}
		this.fixedZone = bar.createDiv({ cls: "handwriting-blocks-zone is-fixed" });
		this.firstLine = bar.createDiv({ cls: "handwriting-blocks-line", attr: { "aria-hidden": "true" } });
		this.rowZone = bar.createDiv({ cls: "handwriting-blocks-zone is-row", attr: { role: "list" } });
		this.secondLine = this.rowZone.createDiv({ cls: "handwriting-blocks-line is-second", attr: { "aria-hidden": "true" } });
		this.moreMark = bar.createSpan({ cls: "handwriting-blocks-more-mark", attr: { "aria-hidden": "true" } });
		setIcon(this.moreMark, "chevron-down");
		for (const id of FIXED_TOOL_IDS) {
			const face = stripButtonFace(id);
			if (!face) continue;
			const el = this.fixedZone.createDiv({ cls: "handwriting-blocks-block is-fixed", attr: { "aria-label": face.label } });
			this.paintIcon(el, face);
		}
		this.behindZone = card.createDiv({ cls: "handwriting-blocks-zone is-behind", attr: { role: "list" } });

		card.createDiv({ cls: "handwriting-blocks-tray-head", text: tl("More") });
		this.trayZone = card.createDiv({ cls: "handwriting-blocks-zone is-tray", attr: { role: "list", "aria-label": tl("More") } });
		card.createDiv({
			cls: "handwriting-blocks-caption",
			text: tl("Customize the toolbar by dragging buttons on or off."),
		});
		this.resetBtn = card.createDiv({ cls: "handwriting-blocks-foot" }).createEl("button", {
			cls: "handwriting-blocks-reset",
			text: tl("Reset to default"),
			attr: { type: "button" },
		});
		this.resetBtn.addEventListener("click", () => this.reset());
		this.live = this.root.createSpan({
			cls: "handwriting-sr-only handwriting-fold-live",
			attr: { role: "status", "aria-live": "polite" },
		});
		this.measurePane = this.root.createDiv({ cls: "handwriting-blocks-measure", attr: { "aria-hidden": "true" } });

		this.buildPreview();
		this.syncFromSetting();
		this.watchWidth();
	}

	private paintIcon(el: HTMLElement, face: StripButtonFace): void {
		const icon = el.createSpan({ cls: "handwriting-blocks-icon", attr: { "aria-hidden": "true" } });
		setIcon(icon, face.icon);
		if (!icon.querySelector("svg")) icon.setText(face.glyph);
		if (face.inkTool !== undefined) icon.setCssStyles({ color: nibInkColor(this.opts.previewHost.toolColor(face.inkTool)) });
	}

	private shows(id: string): boolean {
		return stripButtonFace(id) !== null && stripBuildsButton(id, this.opts.previewHost);
	}

	private blockFor(id: string): HTMLElement | null {
		const have = this.blocksById.get(id);
		if (have) return have;
		const face = stripButtonFace(id);
		if (!face) return null;
		const saidId = `handwriting-blocks-said-${++saidCount}`;
		const el = this.rowZone.createEl("button", {
			cls: "handwriting-blocks-block",
			attr: { type: "button", role: "listitem", "aria-labelledby": saidId },
		});
		el.dataset.commandId = id;
		this.paintIcon(el, face);
		el.createSpan({ cls: "tooltip handwriting-blocks-name", text: face.label }).createSpan({ cls: "tooltip-arrow" });
		el.createSpan({ cls: "handwriting-sr-only handwriting-blocks-said", attr: { id: saidId } });
		el.addEventListener("pointerdown", (ev: PointerEvent) => this.startDrag(ev, id, el));
		el.addEventListener("keydown", (ev: KeyboardEvent) => this.blockKey(ev, id));
		this.blocksById.set(id, el);
		return el;
	}

	private readSetting(): ToolbarBlocks {
		const saved = this.opts.blocks();
		if (saved !== null) return { middle: [...saved.middle], end: [...saved.end] };
		return this.unarranged(normalizeFoldOrder(this.opts.order()));
	}

	private unarranged(order: readonly string[]): ToolbarBlocks {
		return derivedToolbarBlocks(offToolbarId(order, this.opts.previewHost), order, (id) => this.shows(id));
	}

	private atDefault(): boolean {
		if (this.order.join() !== DEFAULT_FOLD_ORDER.join()) return false;
		return sameToolbarBlocks(this.shown(this.full), this.shown(this.unarranged(DEFAULT_FOLD_ORDER)));
	}

	private shown({ middle, end }: ToolbarBlocks): ToolbarBlocks {
		return { middle: middle.filter((id) => this.shows(id)), end: end.filter((id) => this.shows(id)) };
	}

	private syncFromSetting(): void {
		this.full = this.readSetting();
		this.order = normalizeFoldOrder(this.opts.order());
		this.placeBlocks();
		this.rebuildPreviewIfStale();
		this.refold();
		this.resetBtn.disabled = this.atDefault();
	}

	private placeBlocks(): void {
		this.clearSlots();
		this.secondLine.remove();
		const row = this.rowIds();
		const behind = this.folded.filter((id) => row.includes(id));
		const lists: Array<[HTMLElement, string[]]> = [
			[this.rowZone, row.filter((id) => !behind.includes(id))],
			[this.behindZone, behind],
			[this.trayZone, trayIds(this.full)],
		];
		const placed = new Set<string>();
		for (const [zone, ids] of lists) {
			let count = 0;
			for (const id of ids) {
				if (!this.shows(id)) continue;
				const el = this.blockFor(id);
				if (!el) continue;
				const here = zone.children[count] ?? null;
				if (here !== el) zone.insertBefore(el, here);
				el.toggleClass("is-folding", zone === this.behindZone);
				placed.add(id);
				count++;
			}
			if (zone === this.behindZone) this.moreMark.toggleClass("is-shown", count > 0);
		}
		for (const [id, el] of this.blocksById) {
			if (!placed.has(id)) el.remove();
		}
		this.placeLines(this.full);
		this.fitRow();
		this.label();
	}

	private rowIds(): string[] {
		return [...this.full.middle, ...this.full.end];
	}

	private placeLines(blocks: ToolbarBlocks): void {
		const [middle, end] = [blocks.middle, blocks.end].map((ids) => ids.filter((id) => this.shows(id))) as [string[], string[]];
		this.firstLine.toggleClass("is-off", middle.length + end.length === 0);
		this.secondLine.toggleClass("is-off", middle.length === 0 || end.length === 0);
		const lifted = this.drag?.moved ? this.drag.id : null;
		const next = end.map((id) => (id === lifted ? this.gap : this.blocksById.get(id))).find((el) => el?.parentElement === this.rowZone) ?? null;
		if (this.secondLine.parentElement !== this.rowZone || this.secondLine.nextElementSibling !== next) this.rowZone.insertBefore(this.secondLine, next);
	}

	private fitRow(): void {
		const bar = this.rowZone.parentElement;
		if (this.cramped) bar?.setCssProps({ "--handwriting-block-size": "" });
		this.cramped = this.rowOverflows();
		if (!this.cramped) return;
		let size = Math.floor(this.fixedZone.children[0]?.getBoundingClientRect().width ?? 0);
		const smaller = (): void => bar?.setCssProps({ "--handwriting-block-size": `${--size}px` });
		while (size > SMALLEST_BLOCK && this.rowOverflows()) smaller();
		const order = normalizeFoldOrder(this.opts.order());
		while (this.rowOverflows()) {
			const next = order
				.map((id) => this.blocksById.get(id))
				.find((el) => el !== undefined && el.parentElement === this.rowZone);
			if (next) {
				this.behindZone.appendChild(next);
				this.moreMark.addClass("is-shown");
			} else if (size > ICON_BLOCK) smaller();
			else return;
		}
	}

	private refit(): void {
		if (this.drag) return;
		if (this.cramped || this.rowOverflows()) this.placeBlocks();
	}

	private rowOverflows(): boolean {
		const bar = this.rowZone.parentElement;
		if (!bar || bar.clientWidth <= 0) return false;
		const spills = (el: HTMLElement, pad: number): boolean => {
			const box = el.getBoundingClientRect();
			return Array.from(el.children).some((kid) => {
				const r = kid.getBoundingClientRect();
				return r.right > r.left && (r.left < box.left + pad - 0.5 || r.right > box.right - pad + 0.5);
			});
		};
		const pad = bar.clientLeft + (parseFloat(getComputedStyle(bar).paddingLeft) || 0);
		return spills(bar, pad) || [this.fixedZone, this.rowZone].some((zone) => spills(zone, 0));
	}

	private commit(next: ToolbarBlocks): void {
		const [now, then] = [this.readSetting(), next].map((b) => Object.values(this.shown(b)).flat().join("\n"));
		if (now === then) return;
		this.opts.apply(next);
		this.syncFromSetting();
	}

	private reset(): void {
		this.spots.clear();
		this.opts.apply(null, DEFAULT_FOLD_ORDER);
		this.say(tl("Toolbar reset to default."));
		this.syncFromSetting();
	}

	private spotOf(id: string): BlockSpot {
		const index = this.rowIds().indexOf(id);
		return index >= 0 ? { zone: "row", index } : { zone: "tray" };
	}

	private spotFor(id: string, at: DropAt): BlockSpot {
		if (at.zone === "tray") return { zone: "tray" };
		const row = this.rowIds().filter((x) => x !== id);
		const before = at.before === null ? -1 : row.indexOf(at.before);
		return { zone: "row", index: before >= 0 ? before : row.length };
	}

	private moveTo(id: string, spot: BlockSpot): void {
		this.commit(moveBlock(this.full, id, spot));
		this.announce(id);
	}

	private blockKey(ev: KeyboardEvent, id: string): void {
		const where = this.spotOf(id);
		if (ev.key === "ArrowDown" && where.zone !== "tray") {
			ev.preventDefault();
			this.spots.set(id, where);
			this.moveTo(id, { zone: "tray" });
		} else if (ev.key === "ArrowUp" && where.zone === "tray") {
			ev.preventDefault();
			this.moveTo(id, this.spots.get(id) ?? { zone: "row", index: this.full.middle.length });
			this.spots.delete(id);
		} else if ((ev.key === "ArrowLeft" || ev.key === "ArrowRight") && where.zone !== "tray") {
			ev.preventDefault();
			const shown = this.rowIds().filter((x) => this.shows(x));
			const sooner = (ev.key === "ArrowLeft") !== this.rtl();
			const at = shown.indexOf(id) + (sooner ? -1 : 1);
			if (at < 0 || at >= shown.length) return;
			const before = sooner ? (shown[at] ?? null) : (shown[at + 1] ?? null);
			this.moveTo(id, this.spotFor(id, { zone: "row", before }));
		} else {
			return;
		}
		this.blocksById.get(id)?.focus();
	}

	private startDrag(ev: PointerEvent, id: string, el: HTMLElement): void {
		if (this.drag || (ev.button !== undefined && ev.button !== 0)) return;
		ev.preventDefault();
		el.focus();
		try {
			el.setPointerCapture(ev.pointerId);
		} catch {
			/* empty */
		}
		const [x, y] = [ev.clientX, ev.clientY];
		this.drag = { id, pointerId: ev.pointerId, x0: x, y0: y, el, moved: false, w: 0, h: 0, fx: 0, fy: 0, x, y, at: null, fromRow: false, home: null, places: new Map() };
		const doc = this.root.ownerDocument;
		doc.addEventListener("pointermove", this.onDragMove);
		doc.addEventListener("pointerup", this.onDragEnd);
		doc.addEventListener("pointercancel", this.onDragEnd);
		doc.addEventListener("keydown", this.onDragKey, true);
	}

	private readonly onDragMove = (ev: PointerEvent): void => {
		const d = this.drag;
		if (!d || ev.pointerId !== d.pointerId) return;
		if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) < DRAG_SLOP) return;
		if (!d.moved) this.lift(d, ev.clientX, ev.clientY);
		d.el.setCssStyles({ left: `${ev.clientX - d.w / 2 + d.fx}px`, top: `${ev.clientY - d.h / 2 + d.fy}px` });
		const at = dropAt(ev.clientX, ev.clientY, this.zones(), this.rtl());
		[d.x, d.y, d.at] = [ev.clientX, ev.clientY, at];
		this.rowZone.toggleClass("is-drop-target", at?.zone === "row");
		this.trayZone.toggleClass("is-drop-target", at?.zone === "tray");
		this.placeGap(at);
	};

	private lift(d: DragState, x: number, y: number): void {
		d.moved = true;
		const zone = d.el.parentElement;
		const was = d.el.getBoundingClientRect();
		const row = this.rowZone.getBoundingClientRect();
		for (const el of Array.from(this.rowZone.querySelectorAll<HTMLElement>(".handwriting-blocks-block"))) {
			const { left, top, right, bottom } = el.getBoundingClientRect();
			d.places.set(el.dataset.commandId ?? "", { left, top, right, bottom });
		}
		if (zone === this.rowZone) {
			this.gap = this.newGap(zone, d.el);
			this.gap.addClass("is-open");
			d.fromRow = true;
			d.home = this.blockAfter(this.gap);
		} else if (zone) {
			const hold = zone.createSpan({ cls: "handwriting-blocks-hold", attr: { "aria-hidden": "true" } });
			hold.setCssStyles({ width: `${was.right - was.left}px`, height: `${was.bottom - was.top}px` });
			zone.insertBefore(hold, d.el);
			if (zone === this.trayZone) this.traySlot = hold;
		}
		d.el.addClass("is-dragging");
		this.root.addClass("is-dragging");
		const now = d.el.getBoundingClientRect();
		d.w = now.right - now.left;
		d.h = now.bottom - now.top;
		d.el.setCssStyles({ left: `${x - d.w / 2}px`, top: `${y - d.h / 2}px` });
		const landed = d.el.getBoundingClientRect();
		d.fx = landed.right > landed.left ? x - d.w / 2 - landed.left : 0;
		d.fy = landed.bottom > landed.top ? y - d.h / 2 - landed.top : 0;
		const kids = Array.from(this.rowZone.children, (el) => el.getBoundingClientRect()).filter((r) => r.right > r.left);
		const used = kids.length > 0 ? Math.max(...kids.map((r) => r.right)) - Math.min(...kids.map((r) => r.left)) : 0;
		const slot = this.fixedZone.children[0]?.getBoundingClientRect().width ?? 0;
		this.rowZone.toggleClass("is-tight", !d.fromRow && row.right - row.left - used < slot + SLOT_EXTRA);
		this.rowZone.setCssStyles({ flex: "none", width: `${row.right - row.left}px` });
	}

	private rtl(): boolean {
		const bar = this.rowZone.parentElement;
		return bar !== null && bar.clientWidth > 0 && getComputedStyle(bar).direction === "rtl";
	}

	private clearSlots(): void {
		this.gap = this.traySlot = null;
		for (const el of Array.from(this.root.querySelectorAll(".handwriting-blocks-gap, .handwriting-blocks-hold"))) el.remove();
	}

	private newGap(zone: HTMLElement, before: HTMLElement | null): HTMLElement {
		const gap = zone.createSpan({ cls: "handwriting-blocks-gap", attr: { "aria-hidden": "true" } });
		zone.insertBefore(gap, before);
		return gap;
	}

	private openGap(zone: HTMLElement, before: HTMLElement | null): HTMLElement {
		const gap = this.newGap(zone, before);
		void gap.offsetWidth;
		gap.addClass("is-open");
		return gap;
	}

	private slotAt(slot: HTMLElement | null, zone: HTMLElement, before: HTMLElement | null): HTMLElement {
		if (slot && this.blockAfter(slot) === before) return slot;
		if (slot) this.closeGap(slot);
		return this.openGap(zone, before);
	}

	private blockAfter(gap: HTMLElement): HTMLElement | null {
		const kids = Array.from(gap.parentElement?.children ?? []) as HTMLElement[];
		for (const el of kids.slice(kids.indexOf(gap) + 1)) {
			if (el.classList.contains("handwriting-blocks-block") && !el.classList.contains("is-dragging")) return el;
		}
		return null;
	}

	private placeGap(at: DropAt | null): void {
		const d = this.drag;
		if (!d) return;
		let landing: HTMLElement | null = null;
		if (at?.zone === "row") landing = this.gap = this.slotAt(this.gap, this.rowZone, at.before === null ? null : this.blocksById.get(at.before) ?? null);
		else if (at === null && d.fromRow) this.gap = this.slotAt(this.gap, this.rowZone, d.home);
		else if (this.gap) {
			this.closeGap(this.gap);
			this.gap = null;
		}
		if (at?.zone === "tray") landing = this.traySlot ??= this.openGap(this.trayZone, this.trayNext(d.id));
		else if (this.traySlot?.classList.contains("handwriting-blocks-gap")) {
			this.closeGap(this.traySlot);
			this.traySlot = null;
		}
		if (!this.rowZone.classList.contains("is-tight")) this.placeLines(at === null ? this.full : moveBlock(this.full, d.id, this.spotFor(d.id, at)));
		for (const slot of [this.gap, this.traySlot]) slot?.toggleClass("is-landing", slot === landing);
	}

	private trayNext(id: string): HTMLElement | null {
		const tray = trayIds(moveBlock(this.full, id, { zone: "tray" }));
		const after = tray.slice(tray.indexOf(id) + 1).map((x) => this.blocksById.get(x));
		return after.find((el) => el?.parentElement === this.trayZone) ?? null;
	}

	private closeGap(gap: HTMLElement): void {
		gap.removeClass("is-open");
		gap.removeClass("is-landing");
		if (typeof this.win?.setTimeout === "function") this.win?.setTimeout(() => gap.remove(), GAP_CLOSE_MS);
		else gap.remove();
	}

	private readonly onDragEnd = (ev: PointerEvent): void => {
		const d = this.drag;
		if (!d || ev.pointerId !== d.pointerId) return;
		const still = Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < DRAG_SLOP;
		const drop = still ? d.at : dropAt(ev.clientX, ev.clientY, this.zones(), this.rtl());
		this.endDrag(ev.type === "pointercancel" || !d.moved ? null : drop);
	};

	private readonly onDragKey = (ev: KeyboardEvent): void => {
		if (ev.key !== "Escape" || !this.drag) return;
		ev.preventDefault();
		ev.stopPropagation();
		this.endDrag(null);
	};

	private zones(): DropZone[] {
		const box = (el: HTMLElement): DropRect => {
			const r = el.getBoundingClientRect();
			return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
		};
		const d = this.drag;
		const items = Array.from(this.rowZone.querySelectorAll<HTMLElement>(".handwriting-blocks-block"))
			.filter((el) => el.dataset.commandId !== undefined && el !== d?.el)
			.map((el) => {
				const id = el.dataset.commandId as string;
				const then = d?.places.get(id);
				return { id, rect: then ? { ...box(el), left: then.left, right: then.right } : box(el) };
			});
		return [{ zone: "row", rect: box(this.rowZone), items }, { zone: "tray", rect: box(this.trayZone), items: [] }];
	}

	private endDrag(at: DropAt | null): void {
		const d = this.drag;
		if (!d) return;
		this.drag = null;
		this.stopDragListeners();
		try {
			d.el.releasePointerCapture(d.pointerId);
		} catch {
			/* empty */
		}
		this.clearSlots();
		this.rowZone.setCssStyles({ flex: "", width: "" });
		d.el.setCssStyles({ left: "", top: "" });
		d.el.removeClass("is-dragging");
		this.root.removeClass("is-dragging");
		this.rowZone.removeClass("is-tight");
		for (const zone of [this.rowZone, this.trayZone]) zone.removeClass("is-drop-target");
		this.follow();
		const spot = at === null ? null : this.spotFor(d.id, at);
		const was = this.spotOf(d.id);
		if (spot === null || (spot.zone === "tray" && was.zone === "tray")) {
			this.placeBlocks();
			return;
		}
		this.spots.delete(d.id);
		this.moveTo(d.id, spot);
		this.placeLines(this.full);
	}

	private stopDragListeners(): void {
		const doc = this.root.ownerDocument;
		doc.removeEventListener("pointermove", this.onDragMove);
		doc.removeEventListener("pointerup", this.onDragEnd);
		doc.removeEventListener("pointercancel", this.onDragEnd);
		doc.removeEventListener("keydown", this.onDragKey, true);
	}

	private buildPreview(): void {
		this.strip = new MobileTools(this.measurePane, this.opts.previewHost, { preview: true });
		this.strip.setCorner(this.opts.corner());
		for (const el of Array.from(this.measurePane.querySelectorAll("button, input"))) el.setAttribute("tabindex", "-1");
	}

	private rebuildPreviewIfStale(): void {
		if (!this.strip?.stale()) return;
		this.strip.destroy();
		this.buildPreview();
		this.strip?.applyFoldOrder();
	}

	private refold(): boolean {
		const strip = this.strip;
		const folded = strip?.foldedIds ?? [];
		let order = folded;
		if (strip && folded.length > 0) {
			const byEl = new Map<Element, string>(strip.buttons.map((b) => [b.el, b.spec.commandId]));
			const row = this.measurePane.querySelector(".handwriting-mobile-tools-more");
			const shown = Array.from(row?.children ?? [])
				.map((el) => byEl.get(el))
				.filter((id): id is string => id !== undefined && folded.includes(id));
			order = [...shown, ...folded.filter((id) => !shown.includes(id))];
		}
		if (order.join(",") === this.folded.join(",")) return false;
		this.folded = order;
		if (this.drag) return false;
		this.placeBlocks();
		return true;
	}

	private label(): void {
		for (const [id, el] of this.blocksById) {
			const name = stripButtonFace(id)?.label ?? id;
			const off = el.parentElement === this.trayZone;
			el.setAttribute("aria-label", name);
			el.querySelector(".handwriting-blocks-said")?.setText(
				off
					? tl("{name}, not on the toolbar. Press up to put it back.", { name })
					: el.classList.contains("is-folding")
						? tl("{name}, behind More on this screen. Press left or right to move it, down to take it off.", { name })
						: tl("{name}. Press left or right to move it, down to take it off.", { name })
			);
		}
	}

	private announce(id: string): void {
		const name = stripButtonFace(id)?.label ?? id;
		this.say(this.spotOf(id).zone === "tray" ? tl("{name} taken off the toolbar.", { name }) : tl("{name} moved.", { name }));
	}

	private say(message: string): void {
		this.live.setText(message);
	}

	private measure(): void {
		if (this.measuring) return;
		this.measuring = true;
		try {
			const doc = workspaceDocument(this.root.ownerDocument);
			const width = detectStripWidth(doc, doc === this.root.ownerDocument ? this.win : doc.defaultView);
			if (width > 0 && width !== this.width) {
				this.width = width;
				this.measurePane.setCssStyles({ width: `${width}px` });
				this.strip?.applyFoldOrder();
			}
			if (!this.refold()) this.refit();
		} finally {
			this.measuring = false;
		}
	}

	private readonly onWindowResize = (): void => this.measure();

	private watchWidth(): void {
		this.measure();
		const Observer = (
			this.win as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } } | null
		)?.ResizeObserver;
		if (Observer) {
			try {
				const watch = new Observer(() => this.measure());
				watch.observe(this.root);
				this.resizeWatch = watch;
			} catch (err) {
				console.error("[handwriting] toolbar buttons observer failed", err);
			}
		}
		this.win?.addEventListener("resize", this.onWindowResize);
	}

	destroy(): void {
		this.unfollow();
		this.endDrag(null);
		this.stopDragListeners();
		this.resizeWatch?.disconnect();
		this.resizeWatch = null;
		this.win?.removeEventListener("resize", this.onWindowResize);
		this.strip?.destroy();
		this.strip = null;
		this.blocksById.clear();
		this.resetBtn.remove();
		this.root.remove();
	}
}
