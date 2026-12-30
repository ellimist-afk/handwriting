import { setIcon } from "obsidian";
import { popRightOffset, popTopOffset } from "./PopPlacement";
import { isColumnPlacement } from "./ToolbarCorner";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { presetChips, starReplaces } from "../ink/InkPresets";
import { nibInkColor, PEN_INK_TOGGLE } from "./MobileToolsButtons";
import { installMethods } from "./InstallMethods";
import { eraserEdge, multToPx, paintValue, type SliderParts, type MobileTools } from "./MobileTools";
import { tl } from "../i18n/tl";

declare module "./MobileTools" {
	interface MobileTools {
		refresh(): void;
		refreshNow(): void;
		rehangPops(): void;
		paintPresets(slider: SliderParts): void;
		paintSwatches(slider: SliderParts): void;
	}
}


	function refresh(this: MobileTools): void {
		if (this.refreshQueued) return;
		this.refreshQueued = true;
		(this.el.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
			this.refreshQueued = false;
			this.refreshNow();
		});
	}

	function placePop(this: MobileTools, slider: SliderParts, commandId: string): void {
		const btn = this.buttons.find((b) => b.spec.commandId === commandId)?.el;
		if (!btn) return;
		if (isColumnPlacement(this.corner)) {
			const top = popTopOffset({
				strip: this.el.getBoundingClientRect(),
				button: btn.getBoundingClientRect(),
				popHeight: slider.pop.offsetHeight,
				pane: this.pane.getBoundingClientRect(),
			});
			slider.pop.setCssStyles({ top: `${top}px`, right: "" });
			return;
		}
		const pane = this.pane.getBoundingClientRect();
		const right = popRightOffset({
			strip: this.el.getBoundingClientRect(),
			button: btn.getBoundingClientRect(),
			popWidth: slider.pop.offsetWidth,
			pane: { left: pane.left + this.panel, right: pane.right },
		});
		slider.pop.setCssStyles({ right: `${right}px`, top: "" });
	}

	function rehangPops(this: MobileTools): void {
		const pops: [SliderParts, string][] = [
			[this.slider, "handwriting:inline-tool-eraser"],
			[this.penSlider, "handwriting:inline-tool-pen"],
			[this.hlSlider, "handwriting:inline-tool-highlighter"],
		];
		for (const [slider, commandId] of pops) {
			if (slider.pop.classList.contains("is-showing")) placePop.call(this, slider, commandId);
		}
	}

	function refreshNow(this: MobileTools): void {
		this.viewportControls?.refresh();

		const recording = this.host.recordingOn();
		this.recordingDot.toggleClass("is-recording", recording);
		if (recording !== this.recordingShown) {
			this.recordingShown = recording;
			this.layoutOverflow();
		}
		for (const { el, spec } of this.buttons) {
			el.classList.toggle("is-active", (spec.isLit ?? spec.isActive)?.(this.host) ?? false);
			const enabled = spec.isEnabled?.(this.host) ?? true;
			el.classList.toggle("is-disabled", !enabled);
			el.setAttribute("aria-disabled", enabled ? "false" : "true");
			if (spec.inkTool !== undefined) {
				const hex = this.host.toolColor(spec.inkTool);
				el.setCssStyles({ color: nibInkColor(hex) });
				const slot = this.host
					.paletteFor(spec.inkTool)
					.find((c) => c.hex.toLowerCase() === hex.toLowerCase());
				const colour = slot ? (slot.title ?? slot.name) : undefined;
				const label = colour ? `${spec.label}: ${colour}` : spec.label;
				if (el.dataset.tipLabel !== label) {
					el.dataset.tipLabel = label;
					const sr = el.querySelector(".handwriting-sr-only");
					if (sr) sr.textContent = label;
				}
			}
		}
		{
			const penOffBtn = this.host.penInksHere()
				? undefined
				: this.buttons.find(({ spec }) => spec.commandId === PEN_INK_TOGGLE);
			const active =
				penOffBtn ?? this.buttons.find(({ spec }) => (spec.isLit ?? spec.isActive)?.(this.host));
			const icon = active?.spec.icon ?? "pen";
			const label = penOffBtn ? tl("Pen off") : active ? tl("{label} tools", { label: active.spec.label }) : tl("Pen tools");
			if (this.pill.dataset.icon !== icon) {
				this.pill.dataset.icon = icon;
				this.pill.empty();
				setIcon(this.pill, icon);
				if (!this.pill.querySelector("svg")) this.pill.setText(active?.spec.glyph ?? "P");
				this.pill.createSpan({ cls: "handwriting-sr-only", text: label });
			}
			if (this.pill.dataset.tipLabel !== label) {
				this.pill.dataset.tipLabel = label;
				const sr = this.pill.querySelector(".handwriting-sr-only");
				if (sr) sr.textContent = label;
			}
		}
		const hangUnder = (
			slider: SliderParts,
			commandId: string,
			show: boolean,
			value: number
		) => {
			slider.pop.toggleClass("is-showing", show);
			if (!show) return;
			if (this.heldSlider !== slider.input) slider.input.value = String(value);
			paintValue(slider);
			this.paintPresets(slider);
			this.paintSwatches(slider);
			placePop.call(this, slider, commandId);
		};
		const whole = this.host.eraserWholeStroke();
		this.strokeChip.toggleClass("is-current", whole);
		this.reticleChip.toggleClass("is-current", !whole);
		const eraserOn = this.host.eraserOn();
		if (eraserOn && !this.wasEraserOn) {
			this.eraserPopClosed = eraserEdge.owner !== null && eraserEdge.owner !== this;
			this.eraserPopFromHover = false;
		}
		this.wasEraserOn = eraserOn;
		if (!eraserOn) eraserEdge.owner = null;
		hangUnder(
			this.slider,
			"handwriting:inline-tool-eraser",
			this.eraserPopOpen(),
			this.host.eraserRadiusPx()
		);
		if (this.lassoPop !== this.openInkSlider) this.lassoPop = null;
		if (this.lassoPop !== null && !(this.host.lassoOn() && (this.host.strokeSelected?.() ?? false))) {
			this.openInkSlider = null;
			this.lassoPop = null;
		}
		const nib = this.host.eraserOn() ? null : this.openInkSlider;
		hangUnder(
			this.penSlider,
			"handwriting:inline-tool-pen",
			nib === "pen" && (this.host.activeTool() === "pen" || this.lassoPop === "pen"),
			multToPx(this.host.inkSizeMult("pen"), DEFAULT_PEN.baseWidth)
		);
		hangUnder(
			this.hlSlider,
			"handwriting:inline-tool-highlighter",
			nib === "highlighter" && (this.host.activeTool() === "highlighter" || this.lassoPop === "highlighter"),
			multToPx(this.host.inkSizeMult("highlighter"), HIGHLIGHTER_PEN.baseWidth)
		);
	}

	function paintPresets(this: MobileTools, slider: SliderParts): void {
		const row = slider.presets;
		const tool = slider.tool;
		if (!row || tool === null) return;
		this.cancelPresetHold();
		row.empty();
		const presets = this.host.presetsFor(tool);
		const chips = presetChips(presets, this.host.toolColor(tool), this.host.inkSizeMult(tool));
		for (const chip of chips) {
			const btn = row.createEl("button", {
				cls: "handwriting-preset-chip",
				attr: { "aria-label": chip.label, type: "button" },
			});
			btn.toggleClass("is-current", chip.current);
			const dot = btn.createDiv({ cls: "handwriting-preset-dot" });
			dot.setCssStyles({
				backgroundColor: chip.hex,
				width: `${chip.dotPx}px`,
				height: `${chip.dotPx}px`,
			});
			let held = false;
			const cancelHold = (): void => this.cancelPresetHold();
			btn.addEventListener("pointerdown", (ev) => {
				ev.preventDefault();
				held = false;
				this.suppressNextPresetContextMenu = false;
				this.suppressNextPresetClick = false;
				cancelHold();
				this.presetHoldTimer = window.setTimeout(() => {
					this.presetHoldTimer = null;
					held = true;
					this.host.forgetPreset(tool, chip.index);
					this.suppressNextPresetContextMenu = true;
					this.suppressNextPresetClick = true;
					this.refresh();
				}, 600);
			});
			btn.addEventListener("pointerup", cancelHold);
			btn.addEventListener("pointerleave", cancelHold);
			btn.addEventListener("pointercancel", cancelHold);
			btn.addEventListener("contextmenu", (ev) => {
				ev.preventDefault();
				cancelHold();
				if (this.suppressNextPresetContextMenu) {
					this.suppressNextPresetContextMenu = false;
					return;
				}
				if (held) return;
				held = true;
				this.host.forgetPreset(tool, chip.index);
				this.refresh();
			});
			btn.addEventListener("click", (ev) => {
				ev.preventDefault();
				const releaseOfHold = this.consumePresetHoldClick(ev);
				if (held || releaseOfHold) {
					held = false;
					return;
				}
				if (selectionColourTap.call(this, tool, chip.hex)) {
					this.refresh();
					return;
				}
				if (tool !== this.host.activeTool()) return;
				this.host.applyPreset(tool, chip.index);
				this.closeInkSliders();
			});
		}
		const star = row.createEl("button", {
			cls: "handwriting-preset-star",
			attr: {
				"aria-label": starReplaces(presets)
					? tl("Star this pen, replacing the last preset")
					: tl("Star this pen"),
				type: "button",
			},
		});
		setIcon(star, "star");
		if (!star.querySelector("svg")) star.setText("*");
		star.addEventListener("pointerdown", (ev) => {
			ev.preventDefault();
			this.suppressNextPresetClick = false;
		});
		star.addEventListener("click", (ev) => {
			ev.preventDefault();
			if (this.consumePresetHoldClick(ev)) return;
			this.host.starPreset(tool);
			this.refresh();
		});
	}

	function paintSwatches(this: MobileTools, slider: SliderParts): void {
		const row = slider.colors;
		const tool = slider.tool;
		if (!row || tool === null) return;
		row.empty();
		const current = this.host.toolColor(tool);
		const palette = this.host.paletteFor(tool);
		const currentAt = palette.findIndex((c) => c.hex.toLowerCase() === current.toLowerCase());
		for (const [i, c] of palette.entries()) {
			const sw = row.createEl("button", {
				cls: "handwriting-color-swatch",
				attr: { "aria-label": c.title ?? c.name, type: "button" },
			});
			sw.setCssStyles({ backgroundColor: c.hex });
			sw.toggleClass("is-current", i === currentAt);
			sw.addEventListener("pointerdown", (ev) => ev.preventDefault());
			sw.addEventListener("click", (ev) => {
				ev.preventDefault();
				if (!selectionColourTap.call(this, tool, c.hex) && tool === this.host.activeTool()) {
					this.host.pickColor(c.name, c.hex);
				}
				this.refresh();
			});
		}
	}

	function selectionColourTap(this: MobileTools, tool: string, hex: string): boolean {
		if (!(this.host.strokeSelected?.() ?? false)) return false;
		if (!(this.host.inkGestureLive?.() ?? false)) this.host.recolourSelected?.(tool, hex);
		return true;
	}

export function installMobileToolsPaint(proto: MobileTools): void {
	installMethods(proto, {
		refresh,
		refreshNow,
		rehangPops,
		paintPresets,
		paintSwatches,
	});
}
