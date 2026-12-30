import { setIcon } from "obsidian";
import { installMethods } from "./InstallMethods";
import { BUTTONS, type ButtonSpec } from "./MobileToolsButtons";
import type { MobileTools } from "./MobileTools";
import { isColumnPlacement } from "./ToolbarCorner";

function moreChevron(strip: MobileTools, open: boolean): { icon: string; glyph: string } {
	if (!isColumnPlacement(strip.corner)) return open ? { icon: "chevron-up", glyph: "^" } : { icon: "chevron-down", glyph: "v" };
	const intoPane = strip.corner === "left-edge" ? "right" : "left";
	const way = open ? (intoPane === "right" ? "left" : "right") : intoPane;
	return way === "right" ? { icon: "chevron-right", glyph: ">" } : { icon: "chevron-left", glyph: "<" };
}

export let collapsedSession = false;

export const CONDITIONAL_BUTTONS: readonly ButtonSpec[] = BUTTONS.filter(
	(spec) => spec.shownOn !== undefined
);

declare module "./MobileTools" {
	interface MobileTools {
		setMoreOpen(on: boolean): void;
		closeInkSliders(): boolean;
		setCollapsed(on: boolean): void;
		scheduleSliderClose(): void;
		ownName(el: HTMLElement): void;
		attachTip(el: HTMLElement, tipOf?: () => HTMLElement): void;
		placePillTip(pill: HTMLElement, tip: HTMLElement): void;
		cancelSliderClose(): void;
		cancelRecordingHold(): void;
		cancelPresetHold(): void;
		cancelTipTimer(): void;
		applyFoldOrder(): void;
		stale(): boolean;
	}
}


	function setMoreOpen(this: MobileTools, on: boolean): void {
		if (this.moreOpen === on) return;
		this.moreOpen = on;
		this.el.toggleClass("is-more-open", on);
		this.moreBtn.empty();
		const chevron = moreChevron(this, on);
		setIcon(this.moreBtn, chevron.icon);
		if (!this.moreBtn.querySelector("svg")) this.moreBtn.setText(chevron.glyph);
		const label = this.moreBtn.dataset.tipLabel;
		if (label) this.moreBtn.createSpan({ cls: "handwriting-sr-only", text: label });
	}

	function closeInkSliders(this: MobileTools): boolean {
		if (!this.hasOpenPop()) return false;
		this.openInkSlider = null;
		this.eraserPopClosed = true;
		this.wasEraserOn = this.host.eraserOn();
		this.cancelSliderClose();
		this.refresh();
		return true;
	}

	function setCollapsed(this: MobileTools, on: boolean): void {
		collapsedSession = on;
		if (on) this.setMoreOpen(false);
		if (on) this.closeInkSliders();
		this.el.toggleClass("is-collapsed", on);
		this.pill.toggleClass("is-showing", on);
		this.layoutOverflow();
		this.applyHeaderClearance();
	}

	function scheduleSliderClose(this: MobileTools): void {
		this.cancelSliderClose();
		this.sliderHoverTimer = window.setTimeout(() => {
			this.sliderHoverTimer = null;
			let changed = false;
			if (this.openInkSlider !== null && this.sliderFromHover) {
				this.openInkSlider = null;
				changed = true;
			}
			if (!this.eraserPopClosed && this.eraserPopFromHover) {
				this.eraserPopFromHover = false;
				this.eraserPopClosed = true;
				changed = true;
			}
			if (changed) this.refresh();
		}, 300);
	}

	function ownName(this: MobileTools, el: HTMLElement): void {
		const label = el.getAttribute("aria-label");
		if (!label) return;
		el.removeAttribute("aria-label");
		el.dataset.tipLabel = label;
		el.createSpan({ cls: "handwriting-sr-only", text: label });
	}

	function attachTip(this: MobileTools, el: HTMLElement, tipOf: () => HTMLElement = () => this.tip): void {
		this.ownName(el);
		const hide = () => {
			if (this.tipTimer !== null) window.clearTimeout(this.tipTimer);
			this.tipTimer = null;
			this.tip?.removeClass("is-showing");
			this.pillTip?.removeClass("is-showing");
		};
		el.addEventListener("pointerenter", (ev: PointerEvent) => {
			if (ev.pointerType === "touch") return;
			hide();
			this.tipTimer = window.setTimeout(() => {
				this.tipTimer = null;
				const text = el.dataset.tipLabel ?? el.getAttribute("aria-label");
				if (!text) return;
				const tip = tipOf();
				tip.setText(text);
				tip.addClass("is-showing");
				if (tip === this.pillTip) {
					this.placePillTip(el, tip);
					return;
				}
				if (isColumnPlacement(this.corner)) {
					const top = Math.max(0, Math.min(el.offsetTop, this.el.offsetHeight - tip.offsetHeight));
					tip.setCssStyles({ top: `${top}px`, left: "", right: "" });
					return;
				}
				const left = Math.max(
					0,
					Math.min(el.offsetLeft, this.el.offsetWidth - tip.offsetWidth)
				);
				tip.setCssStyles({ left: `${left}px`, right: "auto", top: "" });
			}, 350);
		});
		el.addEventListener("pointerleave", hide);
		el.addEventListener("pointercancel", hide);
		el.addEventListener("pointerdown", hide);
	}

	function placePillTip(this: MobileTools, pill: HTMLElement, tip: HTMLElement): void {
		if (isColumnPlacement(this.corner)) {
			const left = this.corner === "left-edge"
				? pill.offsetLeft + this.panelShift + pill.offsetWidth + 6
				: pill.offsetLeft - tip.offsetWidth - 6;
			tip.setCssStyles({ left: `${left}px`, top: `${pill.offsetTop}px`, right: "auto", bottom: "auto" });
			return;
		}
		const parent = pill.parentElement;
		const room = parent ? parent.clientWidth - tip.offsetWidth : 0;
		const left = Math.max(0, Math.min(pill.offsetLeft + this.panelShift, room));
		const above = ["left", "center", "right"].some((x) => pill.classList.contains(`handwriting-corner-bottom-${x}`));
		const top = above ? pill.offsetTop - tip.offsetHeight - 6 : pill.offsetTop + pill.offsetHeight + 6;
		tip.setCssStyles({ left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
	}

	function cancelSliderClose(this: MobileTools): void {
		if (this.sliderHoverTimer !== null) {
			window.clearTimeout(this.sliderHoverTimer);
			this.sliderHoverTimer = null;
		}
	}

	function cancelRecordingHold(this: MobileTools): void {
		if (this.recordingHoldTimer !== null) window.clearTimeout(this.recordingHoldTimer);
		this.recordingHoldTimer = null;
	}

	function cancelPresetHold(this: MobileTools): void {
		if (this.presetHoldTimer !== null) window.clearTimeout(this.presetHoldTimer);
		this.presetHoldTimer = null;
	}

	function cancelTipTimer(this: MobileTools): void {
		if (this.tipTimer !== null) window.clearTimeout(this.tipTimer);
		this.tipTimer = null;
	}

	function applyFoldOrder(this: MobileTools): void {
		this.setMoreOpen(false);
		this.layoutOverflow();
	}

	function stale(this: MobileTools): boolean {
		const off = this.offNow();
		if (this.blocksNow() !== this.builtBlocks) return true;
		for (const spec of CONDITIONAL_BUTTONS) {
			if (this.supported?.has(spec.commandId) === false) continue;
			const want = (spec.shownOn?.(this.host) ?? true) && spec.commandId !== off && this.placesNow(spec.commandId);
			if (want !== this.built.has(spec.commandId)) return true;
		}
		if (off !== null && this.built.has(off)) return true;
		if (this.offId !== null && this.offId !== off && !this.built.has(this.offId)) return true;
		return false;
	}

export function installMobileToolsPops(proto: MobileTools): void {
	installMethods(proto, {
		setMoreOpen,
		closeInkSliders,
		setCollapsed,
		scheduleSliderClose,
		ownName,
		attachTip,
		placePillTip,
		cancelSliderClose,
		cancelRecordingHold,
		cancelPresetHold,
		cancelTipTimer,
		applyFoldOrder,
		stale,
	});
}
