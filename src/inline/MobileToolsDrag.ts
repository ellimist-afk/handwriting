import { dragPassedThreshold, nearestAnchor, TOOLBAR_ANCHOR_INSET_PX } from "./ToolbarDrag";
import { installMethods } from "./InstallMethods";
import { ANCHOR_FLIGHT_MS, type ToolbarDragState, type MobileTools } from "./MobileTools";

declare module "./MobileTools" {
	interface MobileTools {
		armDrag(handle: HTMLElement): void;
		visibleBox(): HTMLElement;
		dropDrag(drag: ToolbarDragState): void;
		flyInto(box: HTMLElement, before: { left: number; top: number }): void;
		endAnchorFlight(): void;
		cancelDrag(liftFollows: boolean): void;
		consumeDragClick(): boolean;
	}
}


	function armDrag(this: MobileTools, handle: HTMLElement): void {
		handle.addEventListener("pointerdown", (ev: PointerEvent) => {
			if (this.drag !== null) return;
			if ((ev.button ?? 0) !== 0 || (ev.isPrimary === false && ev.pointerType === "touch")) return;
			this.dragClickArmed = false;
			this.endAnchorFlight();
			ev.preventDefault();
			this.drag = {
				pointerId: ev.pointerId,
				handle,
				startX: ev.clientX,
				startY: ev.clientY,
				moved: false,
				box: { left: 0, top: 0, right: 0, bottom: 0 },
				dodge: { x: 0, y: 0 },
			};
			try {
				handle.setPointerCapture(ev.pointerId);
			} catch {
				/* empty */
			}
		});
		handle.addEventListener("pointermove", (ev: PointerEvent) => {
			const drag = this.drag;
			if (!drag || ev.pointerId !== drag.pointerId) return;
			const dx = ev.clientX - drag.startX;
			const dy = ev.clientY - drag.startY;
			if (!drag.moved) {
				if (!dragPassedThreshold(dx, dy)) return;
				drag.moved = true;
				this.closeInkSliders();
				this.setMoreOpen(false);
				const box = this.visibleBox().getBoundingClientRect();
				drag.box = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
				drag.dodge = { x: this.dodge.x, y: this.dodge.y };
				for (const el of [this.el, this.pill]) el.addClass("is-dragging");
			}
			this.dragOffset = { x: dx, y: dy };
			this.paintTransform();
		});
	}

	function visibleBox(this: MobileTools): HTMLElement {
		return this.el.classList.contains("is-collapsed") ? this.pill : this.el;
	}

	function dropDrag(this: MobileTools, drag: ToolbarDragState): void {
		const pane = this.pane.getBoundingClientRect();
		let size = {
			width: drag.box.right - drag.box.left,
			height: drag.box.bottom - drag.box.top,
		};
		const centre = {
			x: (drag.box.left + drag.box.right) / 2 + this.dragOffset.x - drag.dodge.x,
			y: (drag.box.top + drag.box.bottom) / 2 + this.dragOffset.y - drag.dodge.y,
		};
		const box = this.visibleBox();
		this.drag = null;
		for (const el of [this.el, this.pill]) el.removeClass("is-dragging");
		this.paintTransform();
		const before = box.getBoundingClientRect();
		this.dragClickArmed = drag.handle === this.pill;
		this.dragOffset = { x: 0, y: 0 };
		this.paintTransform();
		const beside = this.panel || this.panelTold;
		this.keepRightOf(this.panelTold);
		let inset = TOOLBAR_ANCHOR_INSET_PX;
		if (beside) {
			const at = box.getBoundingClientRect();
			size = { width: at.width, height: at.height };
			const moved = this.dodge.x + this.panelShift;
			const own = this.corner.includes("left") ? at.left - moved - pane.left : this.corner.includes("right") ? pane.right - at.right + moved : inset;
			if (own < 16) inset = own;
		}
		const corner = nearestAnchor({ centre, pane, size, inset, current: this.corner, panel: this.panelTold });
		this.host.setPlacement(corner);
		this.flyInto(box, before);
	}

	function flyInto(this: MobileTools, box: HTMLElement, before: { left: number; top: number }): void {
		const after = box.getBoundingClientRect();
		const dx = before.left - after.left;
		const dy = before.top - after.top;
		if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
		this.endAnchorFlight();
		this.dragOffset = { x: dx, y: dy };
		this.paintTransform();
		void box.getBoundingClientRect();
		for (const el of [this.el, this.pill]) el.addClass("is-anchoring");
		this.dragOffset = { x: 0, y: 0 };
		this.paintTransform();
		this.anchorTimer = window.setTimeout(() => {
			this.anchorTimer = null;
			for (const el of [this.el, this.pill]) el.removeClass("is-anchoring");
		}, ANCHOR_FLIGHT_MS + 40);
	}

	function endAnchorFlight(this: MobileTools): void {
		if (this.anchorTimer !== null) window.clearTimeout(this.anchorTimer);
		this.anchorTimer = null;
		for (const el of [this.el, this.pill]) el.removeClass("is-anchoring");
	}

	function cancelDrag(this: MobileTools, liftFollows: boolean): void {
		if (!this.drag) return;
		const drag = this.drag;
		this.drag = null;
		try {
			drag.handle.releasePointerCapture(drag.pointerId);
		} catch {
			/* empty */
		}
		this.dragOffset = { x: 0, y: 0 };
		for (const el of [this.el, this.pill]) el.removeClass("is-dragging");
		this.paintTransform();
		this.keepRightOf(this.panelTold);
		this.dragClickArmed = liftFollows && drag.moved && drag.handle === this.pill;
	}

	function consumeDragClick(this: MobileTools): boolean {
		const was = this.dragClickArmed;
		this.dragClickArmed = false;
		return was;
	}

export function installMobileToolsDrag(proto: MobileTools): void {
	installMethods(proto, {
		armDrag,
		visibleBox,
		dropDrag,
		flyInto,
		endAnchorFlight,
		cancelDrag,
		consumeDragClick,
	});
}
