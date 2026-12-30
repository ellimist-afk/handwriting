import { setIcon } from "obsidian";
import { markMousePutDown, markToolPicked } from "./MouseInk";
import { penInkEnabled, setPenInk } from "./PenInk";
import { penHardwareEverSeen } from "./PenToolsMode";
import { BUTTONS, carriesPenOnly, derivedToolbarBlocks, FIXED_TOOL_IDS, mouseDrawsHere, PEN_INK_TOGGLE, type ButtonSpec } from "./MobileToolsButtons";
import { installMethods } from "./InstallMethods";
import { eraserEdge, type MobileToolsHost, type MobileToolsOptions, type MobileTools } from "./MobileTools";
import { tl } from "../i18n/tl";

declare module "./MobileTools" {
	interface MobileTools {
		buildButtons(host: MobileToolsHost, opts: MobileToolsOptions, noFocus: (el: HTMLElement) => void): void;
	}
}


	function buildButtons(this: MobileTools, host: MobileToolsHost, opts: MobileToolsOptions, noFocus: (el: HTMLElement) => void): void {
		this.supported = opts.supportedCommands;
		this.carriesPenOnly = carriesPenOnly(opts.supportedCommands);
		const off = this.offNow();
		this.offId = off;
		const saved = this.blocksNow();
		this.builtBlocks = saved;
		const builds = (spec: ButtonSpec): boolean =>
			!(opts.supportedCommands && !opts.supportedCommands.has(spec.commandId)) && (spec.shownOn?.(host) ?? true);
		const buildsId = (id: string): boolean => {
			const spec = BUTTONS.find((b) => b.commandId === id);
			return spec !== undefined && builds(spec);
		};
		const arranged = saved ?? derivedToolbarBlocks(off, this.foldNow(), buildsId);
		const pick = (ids: readonly string[]): ButtonSpec[] => {
			const out: ButtonSpec[] = [];
			for (const id of ids) {
				const spec = BUTTONS.find((b) => b.commandId === id);
				if (spec && builds(spec)) out.push(spec);
			}
			return out;
		};
		const fixed = pick(FIXED_TOOL_IDS);
		const middle = pick(arranged.middle);
		const end = pick(arranged.end);
		const placed: Array<{ spec: ButtonSpec; line: boolean }> = [
			...fixed.map((spec) => ({ spec, line: false })),
			...middle.map((spec, i) => ({ spec, line: i === 0 && fixed.length > 0 })),
			...end.map((spec, i) => ({ spec, line: i === 0 && (middle.length > 0 || fixed.length > 0) })),
			...(opts.additionalButtons ?? []).filter(builds).map((spec) => ({ spec, line: spec.startsGroup === true })),
		];
		for (const { spec, line } of placed) {
			if (line) {
				this.rowOrder.push(this.face.createDiv({ cls: "handwriting-mobile-tools-divider" }));
			}
			const b = this.face.createEl("button", {
				cls: "handwriting-mobile-tool",
				attr: { "aria-label": spec.label, type: "button" },
			});
			this.rowOrder.push(b);
			setIcon(b, spec.icon);
			if (!b.querySelector("svg")) b.setText(spec.glyph);
			noFocus(b);
			let contactType: string | null = null;
			b.addEventListener("pointerdown", (ev) => { contactType = ev.pointerType; });
			b.addEventListener("pointercancel", () => { contactType = null; });
			b.addEventListener("pointerenter", (ev) => {
				if (ev.pointerType === "touch") return;
				const hoverNib =
					spec.commandId === "handwriting:inline-tool-pen"
						? "pen"
						: spec.commandId === "handwriting:inline-tool-highlighter"
							? "highlighter"
							: null;
				if (hoverNib && (spec.isLit ?? spec.isActive)?.(this.host)) {
					this.cancelSliderClose();
					if (this.openInkSlider !== hoverNib) {
						this.openInkSlider = hoverNib;
						this.sliderFromHover = true;
						this.refresh();
					}
					return;
				}
				if (
					ev.pointerType === "mouse" &&
					spec.commandId === "handwriting:inline-tool-eraser" &&
					spec.isActive?.(this.host)
				) {
					this.cancelSliderClose();
					if (this.eraserPopClosed) {
						this.eraserPopClosed = false;
						this.eraserPopFromHover = true;
						this.refresh();
					}
				}
			});
			b.addEventListener("pointerleave", (ev) => {
				if (ev.pointerType === "touch") return;
				this.scheduleSliderClose();
			});
			b.addEventListener("click", (ev) => {
				ev.preventDefault();
				if (!(spec.isEnabled?.(this.host) ?? true)) {
					this.refresh();
					return;
				}
				if (spec.commandId === "handwriting:inline-tool-eraser") eraserEdge.owner = this;
				const nib =
					spec.commandId === "handwriting:inline-tool-pen"
						? "pen"
						: spec.commandId === "handwriting:inline-tool-highlighter"
							? "highlighter"
							: null;
				const ptr = ev.pointerType || contactType || (this.host.hasTouch() ? "touch" : "mouse");
				contactType = null;
				const claimsTip =
					nib !== null ||
					spec.commandId === "handwriting:inline-tool-eraser" ||
					spec.commandId === "handwriting:inline-tool-lasso" ||
					spec.commandId === "handwriting:inline-tool-space" ||
					spec.commandId === "handwriting:inline-tool-pan";
				const popShowing =
					!this.host.eraserOn() &&
					this.openInkSlider === nib &&
					(this.host.activeTool() === nib || this.lassoPop === nib);
				const lassoRoute =
					nib !== null &&
					!popShowing &&
					this.host.lassoOn() &&
					(this.host.strokeSelected?.() ?? false);
				if (nib) this.lassoPop = null;
				if (claimsTip && !this.host.penInksHere()) {
					if (nib === "pen" || !spec.isActive?.(this.host)) this.host.exec(spec.commandId);
					markToolPicked();
					if (!this.host.penInksHere()) this.host.exec(PEN_INK_TOGGLE);
					if (ptr === "mouse" && !this.host.mouseInkOn()) this.host.armMouseInkQuietly();
					if (nib) this.host.prepareFingerInk?.();
					this.host.setEditorFocus(false);
					const iphoneFirstTap =
						nib !== null && ptr === "touch" && (this.host.fingerInkAvailable?.() ?? false);
					this.openInkSlider = iphoneFirstTap ? null : nib;
					this.sliderFromHover = false;
					if (spec.commandId === "handwriting:inline-tool-eraser") {
						this.eraserPopClosed = false;
						this.eraserPopFromHover = false;
					}
				} else if (lassoRoute) {
					this.openInkSlider = nib;
					this.lassoPop = nib;
					this.sliderFromHover = false;
				} else if (
					nib &&
					ptr === "touch" &&
					(this.host.fingerInkAvailable?.() ?? false) &&
					!(spec.isLit ?? spec.isActive)?.(this.host)
				) {
					this.host.exec(spec.commandId);
					setPenInk(true);
					this.host.prepareFingerInk?.();
					this.host.setEditorFocus(false);
					this.openInkSlider = null;
					this.sliderFromHover = false;
				} else if (nib && spec.isActive?.(this.host) && ptr === "mouse" && mouseDrawsHere(this.host)) {
					this.host.disarmMouseInkQuietly();
					this.host.toast(tl("Handwriting: cursor"));
					this.openInkSlider = null;
				} else if (nib && spec.isActive?.(this.host) && ptr === "mouse") {
					this.host.armMouseInkQuietly();
					markToolPicked();
					this.host.toast(tl("Handwriting: {nib}", { nib }));
					this.openInkSlider = nib;
					this.sliderFromHover = false;
				} else if (
					nib &&
					spec.isActive?.(this.host) &&
					ptr === "touch" &&
					(spec.isLit ?? spec.isActive)?.(this.host) &&
					!popShowing &&
					!(this.host.fingerInkAvailable?.() ?? false) &&
					penHardwareEverSeen()
				) {
					this.host.disarmMouseInkQuietly();
					this.host.toast(tl("Handwriting: cursor"));
					this.openInkSlider = null;
				} else if (nib && spec.isActive?.(this.host) && ptr === "touch") {
					this.host.prepareFingerInk?.();
					if (penHardwareEverSeen()) markToolPicked();
					this.openInkSlider = this.openInkSlider === nib ? null : nib;
					this.sliderFromHover = false;
				} else if (nib && spec.isActive?.(this.host)) {
					this.sliderFromHover = false;
					this.openInkSlider = nib;
				} else if (
					spec.commandId === "handwriting:inline-tool-eraser" &&
					spec.isActive?.(this.host) &&
					ptr !== "mouse" &&
					!this.eraserPopOpen()
				) {
					this.eraserPopClosed = false;
					this.eraserPopFromHover = false;
				} else {
					this.openInkSlider = nib;
					this.sliderFromHover = false;
					const wasActive = spec.isActive?.(this.host) ?? false;
					const puttingDown = claimsTip && wasActive && ptr === "mouse" && mouseDrawsHere(this.host);
					if (puttingDown) {
						markMousePutDown();
					}
					this.host.exec(spec.commandId);
					if (spec.commandId === PEN_INK_TOGGLE) {
						this.host.setEditorFocus(!penInkEnabled());
					}
					if (claimsTip && !wasActive && ptr === "mouse" && !this.host.mouseInkOn()) {
						this.host.armMouseInkQuietly();
					} else if (puttingDown) {
						this.host.disarmMouseInkQuietly();
					}
				}
				this.setMoreOpen(false);
				this.refresh();
			});
			this.attachTip(b);
			this.buttons.push({ el: b, spec });
			this.built.add(spec.commandId);
		}
	}

export function installMobileToolsBuild(proto: MobileTools): void {
	installMethods(proto, {
		buildButtons,
	});
}
