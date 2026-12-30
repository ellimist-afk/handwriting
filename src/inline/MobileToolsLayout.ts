import { setIcon } from "obsidian";
import {
	allToolbarPlacementClasses,
	collapseChevronGlyph,
	collapseChevronIcon,
	columnSide,
	isColumnPlacement,
	ToolbarCorner,
	toolbarCornerClass,
} from "./ToolbarCorner";
import { type ColumnPlan, columnPlan, gridColumns, type OverflowPlan, overflowPlan } from "./StripOverflow";
import { canvasClearance, columnBudgetTop, stripClearance, topBars } from "./StripClearance";
import { installMethods } from "./InstallMethods";
import { foldOrder, type MobileTools } from "./MobileTools";

declare module "./MobileTools" {
	interface MobileTools {
		layoutOverflow(): void;
		setCorner(corner: ToolbarCorner): void;
		applyHeaderClearance(): void;
		paintTransform(): void;
		watchZoomBar(): void;
		keepRightOf(px: number): void;
	}
}

const COLUMN_CLASSES = ["is-column", "is-column-left", "is-column-right"];

const ZOOM_BAR_CLASS = "handwriting-note-viewport-controls";

function zoomBarOf(strip: MobileTools): HTMLElement | null {
	if (strip.corner !== "right-edge") return null;
	const kids = strip.pane.children;
	for (let i = 0; i < kids.length; i++) {
		const kid = kids[i] as HTMLElement;
		if (kid.classList.contains(ZOOM_BAR_CLASS)) return kid;
	}
	return null;
}

function shownZoomBar(strip: MobileTools): HTMLElement | null {
	const bar = zoomBarOf(strip);
	return bar && !bar.classList.contains("is-hidden") ? bar : null;
}

function actionsRow(strip: MobileTools): Element | null {
	return (
		strip.pane.querySelector?.(".view-actions") ??
		strip.pane.closest?.(".workspace-leaf-content")?.querySelector(".view-actions") ??
		null
	);
}

function controlsColumn(strip: MobileTools): Element[] | null {
	if (!strip.clearOf) return null;
	const found = (strip.pane.closest?.(".workspace-leaf-content") ?? strip.pane.parentElement)?.querySelectorAll?.(strip.clearOf);
	return found && found.length > 0 ? Array.from(found) : null;
}

function topBands(strip: MobileTools, column = controlsColumn(strip)): DOMRect[] {
	const bands = column && isColumnPlacement(strip.corner)
		? topBars(column.map((bar) => bar.getBoundingClientRect()), strip.pane.getBoundingClientRect())
		: [];
	if (strip.pane.classList?.contains("workspace-leaf-content") !== true) return bands;
	const found = strip.pane.querySelectorAll?.(".view-header-title-parent, .view-header-title, .pdf-toolbar");
	if (found) for (const el of Array.from(found)) bands.push(el.getBoundingClientRect());
	return bands;
}

const watchedBar = new WeakMap<MobileTools, HTMLElement | null>();

function layoutColumn(strip: MobileTools, parent: HTMLElement): OverflowPlan | null {
	const gap = 2;
	const pad = 4;
	const wasNeeded = strip.el.classList.contains("is-more-needed");
	const wasOpen = strip.el.classList.contains("is-more-open");
	const wasWrapped = strip.el.classList.contains("is-wrapped");
	strip.el.toggleClass("is-more-needed", true);
	strip.el.toggleClass("is-more-open", true);
	strip.el.toggleClass("is-wrapped", false);
	let cell = 0;
	let plan: ColumnPlan;
	try {
		strip.el.setCssStyles({ transform: "" });
		const stripBox = strip.el.getBoundingClientRect();
		strip.paintTransform();
		const top = columnBudgetTop(
			stripBox,
			parent.getBoundingClientRect(),
			[actionsRow(strip)?.getBoundingClientRect() ?? null, shownZoomBar(strip)?.getBoundingClientRect() ?? null, ...topBands(strip)],
			8,
			strip.el.ownerDocument?.body?.classList.contains("handwriting-android") ? 48 : 8
		);
		const chrome = strip.face.offsetHeight - strip.face.clientHeight + 2 * pad;
		const available = parent.clientHeight - 8 - top - chrome;
		if (available <= 0 && parent.clientHeight <= 0) return null;
		cell = strip.collapseBtn.offsetHeight;
		let fixed = cell + gap + strip.grip.offsetHeight + gap;
		let fixedCells = 2;
		if (strip.recordingDot.offsetHeight > 0) {
			fixed += strip.recordingDot.offsetHeight + gap;
			fixedCells += 1;
		}
		for (const node of strip.rowOrder) {
			if (!strip.buttons.some((b) => b.el === node)) fixed += node.offsetHeight + gap;
		}
		const width = parent.clientWidth - 16 - chrome;
		plan = columnPlan({
			available: Math.max(0, available),
			fixed,
			fixedCells,
			items: strip.buttons.map(({ el, spec }) => ({ id: spec.commandId, height: el.offsetHeight + gap })),
			cell,
			gap,
			demote: foldOrder,
			maxColumns: Math.max(1, Math.floor((width + gap) / (cell + gap))),
		});
	} finally {
		strip.el.toggleClass("is-more-needed", wasNeeded);
		strip.el.toggleClass("is-more-open", wasOpen);
		strip.el.toggleClass("is-wrapped", wasWrapped);
	}
	const wrapped = plan.columns >= 2;
	const moreRows = Math.max(1, Math.min(plan.rows, plan.moved.length));
	const grid = wrapped ? `column:${plan.columns}:${plan.rows}:${cell}:${moreRows}` : "";
	if (grid !== strip.appliedGrid) {
		strip.appliedGrid = grid;
		if (wrapped) {
			strip.el.style.setProperty("--hw-column-cols", String(plan.columns));
			strip.el.style.setProperty("--hw-strip-rows", String(plan.rows));
			strip.el.style.setProperty("--hw-strip-cell", `${cell}px`);
			strip.el.style.setProperty("--hw-more-rows", String(moreRows));
		}
	}
	strip.el.toggleClass("is-wrapped", wrapped);
	return { moved: plan.moved, chevron: plan.chevron, fits: plan.fits };
}


	function layoutOverflow(this: MobileTools): void {
		this.syncUpdateDot?.();
		const parent = this.el.parentElement;
		if (!parent) return;
		if (this.el.classList.contains("is-collapsed")) return;
		if (isColumnPlacement(this.corner)) {
			const columnFold = layoutColumn(this, parent);
			if (columnFold) applyPlan(this, columnFold);
			return;
		}
		const gap = 2;
		const pad = 4;
		const chrome = this.face.offsetWidth - this.face.clientWidth + 2 * pad;
		const whole = parent.clientWidth - 16 - chrome;
		if (whole <= 0) return;
		const available = Math.max(1, whole - this.panel);
		const wasNeeded = this.el.classList.contains("is-more-needed");
		const wasOpen = this.el.classList.contains("is-more-open");
		const wasWrapped = this.el.classList.contains("is-wrapped");
		this.el.toggleClass("is-more-needed", true);
		this.el.toggleClass("is-more-open", true);
		this.el.toggleClass("is-wrapped", false);
		let plan: OverflowPlan;
		let cell = 0;
		let dot = false;
		try {
			cell = this.collapseBtn.offsetWidth;
			let fixed = cell + gap;
			fixed += this.grip.offsetWidth + gap;
			dot = this.recordingDot.offsetWidth > 0;
			fixed += dot ? this.recordingDot.offsetWidth + gap : 0;
			for (const node of this.rowOrder) {
				if (!this.buttons.some((b) => b.el === node)) fixed += node.offsetWidth + gap;
			}
			const items = this.buttons.map(({ el, spec }) => ({
				id: spec.commandId,
				width: el.offsetWidth + gap,
			}));
			plan = overflowPlan({
				available,
				fixed,
				items,
				chevron: this.moreBtn.offsetWidth + gap,
				demote: foldOrder,
			});
		} finally {
			this.el.toggleClass("is-more-needed", wasNeeded);
			this.el.toggleClass("is-more-open", wasOpen);
			this.el.toggleClass("is-wrapped", wasWrapped);
		}
		const perLine = Math.max(1, Math.floor((available + gap) / (cell + gap)));
		const cells =
			2 + (dot ? 1 : 0) + (this.buttons.length - plan.moved.length) + (plan.chevron ? 1 : 0);
		const wrapped = !plan.fits;
		const grid = wrapped ? `${gridColumns(cells, perLine)}:${cell}` : "";
		if (grid !== this.appliedGrid) {
			this.appliedGrid = grid;
			if (wrapped) {
				const [cols, px] = grid.split(":");
				this.el.style.setProperty("--hw-strip-cols", cols ?? "2");
				this.el.style.setProperty("--hw-strip-cell", `${px ?? 32}px`);
			}
		}
		this.el.toggleClass("is-wrapped", wrapped);
		applyPlan(this, plan);
	}

	function applyPlan(strip: MobileTools, plan: OverflowPlan): void {
		const key = plan.chevron ? plan.moved.join(",") : "";
		const saved = strip.builtBlocks !== null;
		const priority = saved ? [] : [...foldOrder].reverse();
		const orderKey = saved ? "saved" : priority.join(",");
		if (key === strip.appliedPlan && orderKey === strip.appliedOrder) {
			strip.rehangPops();
			return;
		}
		strip.appliedPlan = key;
		strip.appliedOrder = orderKey;
		strip.el.toggleClass("is-more-needed", plan.chevron);
		if (!plan.chevron) strip.setMoreOpen(false);
		const moved = new Set(plan.moved);
		const ordered = priority.flatMap(id => {
			const button = strip.buttons.find(b => b.spec.commandId === id);
			return button ? [button.el] : [];
		});
		const draggable = new Set(ordered);
		let slot = 0;
		for (const original of strip.rowOrder) {
			const node = draggable.has(original) ? ordered[slot++]! : original;
			const spec = strip.buttons.find((b) => b.el === node)?.spec;
			if (spec && moved.has(spec.commandId)) continue;
			strip.face.insertBefore(node, strip.moreBtn);
		}
		for (const id of plan.moved) {
			const btn = strip.buttons.find((b) => b.spec.commandId === id)?.el;
			if (btn) strip.moreRow.appendChild(btn);
		}
		strip.rehangPops();
	}

	function setCorner(this: MobileTools, corner: ToolbarCorner): void {
		this.corner = corner;
		const stale = allToolbarPlacementClasses();
		const want = toolbarCornerClass(corner);
		const wasSide = this.el.classList.contains("is-column-left") ? "left" : this.el.classList.contains("is-column-right") ? "right" : "row";
		const column = isColumnPlacement(corner);
		const side = column ? columnSide(corner) : "row";
		for (const el of [this.el, this.pill]) {
			for (const c of stale) el.classList.remove(c);
			for (const c of COLUMN_CLASSES) el.classList.remove(c);
			el.classList.add(want);
			if (column) {
				el.classList.add("is-column");
				el.classList.add(`is-column-${side}`);
			}
		}
		this.collapseBtn.empty();
		setIcon(this.collapseBtn, collapseChevronIcon(corner));
		if (!this.collapseBtn.querySelector("svg")) {
			this.collapseBtn.setText(collapseChevronGlyph(corner));
		}
		const label = this.collapseBtn.dataset.tipLabel;
		if (label) this.collapseBtn.createSpan({ cls: "handwriting-sr-only", text: label });
		if (side !== wasSide) this.layoutOverflow();
		this.watchZoomBar();
		this.applyHeaderClearance();
	}

	function watchZoomBar(this: MobileTools): void {
		const bar = zoomBarOf(this);
		if (watchedBar.has(this) && watchedBar.get(this) === bar) return;
		this.zoomBarWatch?.disconnect();
		this.zoomBarWatch = null;
		watchedBar.set(this, bar);
		if (!bar) return;
		const Observer = this.el.ownerDocument?.defaultView?.ResizeObserver;
		if (typeof Observer !== "function") return;
		let shown = !bar.classList.contains("is-hidden");
		try {
			const watch = new Observer(() => {
				const now = zoomBarOf(this) === bar && !bar.classList.contains("is-hidden");
				if (now === shown) return;
				shown = now;
				this.layoutOverflow();
				this.applyHeaderClearance();
			});
			watch.observe(bar);
			this.zoomBarWatch = watch;
		} catch (err) {
			console.error("[handwriting] zoom bar observer failed", err);
		}
	}

	function applyHeaderClearance(this: MobileTools): void {
		if (this.panel) this.endAnchorFlight();
		for (const el of [this.el, this.pill]) el.setCssStyles({ transform: "" });
		const actions = actionsRow(this);
		const column = controlsColumn(this);
		this.watchZoomBar();
		const zoomBar = shownZoomBar(this);
		const bands = topBands(this, column);
		if (!actions && !column && !zoomBar && bands.length === 0) {
			this.dodge = { x: 0, y: 0 };
			this.paintTransform();
			return;
		}
		const box = this.el.classList.contains("is-collapsed") ? this.pill : this.el;
		const at = box.getBoundingClientRect();
		const pane = this.pane.getBoundingClientRect();
		const inset = at.left - pane.left;
		this.panelShift = this.panel && Math.round(Math.min(Math.max(0, this.panel - (inset < 16 ? 0 : inset - 8)), pane.right - at.right));
		const strip = { left: at.left + this.panelShift, right: at.right + this.panelShift, top: at.top, bottom: at.bottom };
		const dodge = stripClearance({
			corner: this.corner,
			strip,
			actions: actions ? actions.getBoundingClientRect() : null,
			zoomBar: zoomBar?.getBoundingClientRect() ?? null,
			bands,
			pane,
			gap: 8,
		});
		const moved = { left: strip.left + dodge.x, right: strip.right + dodge.x, top: strip.top + dodge.y, bottom: strip.bottom + dodge.y };
		const off = column ? canvasClearance({ corner: this.corner, strip: moved, bars: column.map((bar) => bar.getBoundingClientRect()), pane, gap: 8 }) : { x: 0, y: 0 };
		this.dodge = { x: Math.round(dodge.x + off.x), y: Math.round(dodge.y + off.y) };
		this.paintTransform();
	}

	function keepRightOf(this: MobileTools, px: number): void {
		this.panelTold = px;
		if (this.inking || this.drag?.moved || px === this.panel) return;
		this.panel = px;
		this.layoutOverflow();
		this.applyHeaderClearance();
		this.rehangPops();
	}

	function paintTransform(this: MobileTools): void {
		const x = this.dodge.x + this.panelShift + this.dragOffset.x;
		const y = this.dodge.y + this.dragOffset.y;
		const lift = this.drag?.moved === true ? " scale(1.04)" : "";
		const value = x === 0 && y === 0 && lift === "" ? "" : `translate(${x}px, ${y}px)${lift}`;
		for (const el of [this.el, this.pill]) el.setCssStyles({ transform: value });
	}

export function installMobileToolsLayout(proto: MobileTools): void {
	installMethods(proto, {
		layoutOverflow,
		setCorner,
		applyHeaderClearance,
		paintTransform,
		watchZoomBar,
		keepRightOf,
	});
}
