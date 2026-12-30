import { getZoomBarCanvasEnabled, noteZoomBarStepsAside, noteZoomBarVisible, onNoteZoomControlsChanged } from "./NoteZoomControlsMode";
import { canvasForNote, onCanvasOverrideChanged } from "./CanvasNoteOverride";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE } from "./PinchScale";
import { nextZoomStep } from "./ZoomStep";
import { type MobileToolsHost } from "./MobileToolsHost";
import { tl } from "../i18n/tl";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { traceToolbarPress, withZoomSource } from "../diag/InkActionRows";

const liveNoteZoomControls = new Set<NoteZoomControls>();

export function refreshNoteZoomControlsAll(): void {
	for (const controls of liveNoteZoomControls) controls.refresh();
}

const STEP_BACK_MS = 160;

export class StepAside {
	private hidden = false;
	private timer: number | null = null;
	private win: Window | null = null;
	constructor(private readonly els: () => readonly HTMLElement[]) {}
	set(hide: boolean): void {
		if (hide === this.hidden) return;
		this.hidden = hide;
		this.cancel();
		const els = this.els();
		const view = els[0]?.ownerDocument?.defaultView;
		const win = typeof view?.setTimeout === "function" ? view : null;
		const lifted = !hide && win !== null;
		for (const el of els) {
			el.toggleClass("is-inking", hide);
			el.toggleClass("is-stepping-back", lifted);
		}
		if (!lifted) return;
		this.win = win;
		this.timer = win.setTimeout(() => {
			this.timer = null;
			for (const el of this.els()) el.toggleClass("is-stepping-back", false);
		}, STEP_BACK_MS);
	}
	cancel(): void {
		if (this.timer === null) return;
		this.win?.clearTimeout(this.timer);
		this.timer = null;
	}
}

export class NoteZoomControls {
	readonly element: HTMLElement;
	private readonly buttons: HTMLButtonElement[] = [];
	private inking = false;
	private readonly stepAside = new StepAside(() => [this.element]);
	private stopModeWatch: (() => void) | null = null;
	private stopCanvasOverrideWatch: (() => void) | null = null;

	constructor(parent: HTMLElement, private readonly host: Pick<MobileToolsHost, "noteViewport" | "notePath">) {
		const viewport = host.noteViewport;
		if (!viewport) throw new Error("note zoom controls need a note viewport");
		this.element = parent.createDiv({cls:"handwriting-note-viewport-controls",attr:{role:"group","aria-label":tl("Note zoom")}});
		const step = (direction: 1 | -1): void => {
			const zoom = viewport.getNoteViewportState().zoom;
			const next = nextZoomStep(zoom, direction, MIN_PINCH_SCALE, MAX_PINCH_SCALE);
			if (next !== zoom) viewport.zoomNoteBy(next / zoom);
		};
		for (const [label, value, action, name] of [
			[tl("Zoom out"), "−", () => step(-1), "zoom out"],
			[tl("Reset note zoom to 100%"), "100%", () => viewport.resetNoteZoom(), "100%"],
			[tl("Zoom in"), "+", () => step(1), "zoom in"],
			[tl("Fit handwriting"), tl("Fit"), () => viewport.fitHandwriting(), "fit"],
		] as const) {
			const button = this.element.createEl("button", {text:value,attr:{type:"button","aria-label":label,title:label}});
			button.addEventListener("pointerdown", e => e.preventDefault());
			button.addEventListener("click", () => {
				if (diagnosticsEnabled()) { traceToolbarPress(`zoom bar: ${name}`); withZoomSource("bar", action); }
				else action();
				this.refresh();
			});
			this.buttons.push(button);
		}
		this.refresh();
		liveNoteZoomControls.add(this);
		this.stopModeWatch = onNoteZoomControlsChanged(() => this.refresh());
		this.stopCanvasOverrideWatch = onCanvasOverrideChanged(path => {
			if (this.host.notePath?.() === path) this.refresh();
		});
	}

	refresh(): void {
		const state = this.host.noteViewport?.getNoteViewportState();
		if (state) this.buttons.forEach((button, i) => {
			const stuck = (direction: 1 | -1) => !state.fitAvailable || nextZoomStep(state.zoom, direction, MIN_PINCH_SCALE, MAX_PINCH_SCALE) === state.zoom;
			button.disabled = state.busy || (i === 2 && state.zoom >= MAX_PINCH_SCALE) || (i === 0 && stuck(-1)) || (i === 2 && stuck(1)) || (i === 3 && !state.fitAvailable);
			if (i === 1) button.textContent = `${Number((state.zoom * 100).toPrecision(3))}%`;
		});
		this.element.toggleClass("is-hidden", !noteZoomBarVisible(this.canvasHere()));
		this.setInking(this.inking);
	}

	private canvasHere(): boolean {
		return canvasForNote(this.host.notePath?.() ?? null, getZoomBarCanvasEnabled());
	}

	setInking(on: boolean): void {
		this.inking = on;
		this.stepAside.set(on && noteZoomBarStepsAside(this.canvasHere()));
	}

	penUp(): void {
		this.setInking(false);
		queueMicrotask(() => { if (liveNoteZoomControls.has(this)) this.refresh(); });
	}

	destroy(): void {
		this.stopModeWatch?.();
		this.stopCanvasOverrideWatch?.();
		this.stopModeWatch = null;
		this.stopCanvasOverrideWatch = null;
		this.stepAside.cancel();
		liveNoteZoomControls.delete(this);
		this.element.remove();
	}
}

export function ensureNoteZoomControls(
	current: NoteZoomControls | null,
	container: HTMLElement | null,
	parent: () => HTMLElement,
	host: Pick<MobileToolsHost, "noteViewport" | "notePath">
): NoteZoomControls | null {
	return current ?? (container ? new NoteZoomControls(parent(), host) : null);
}

export function destroyNoteZoomControls(current: NoteZoomControls | null): null {
	current?.destroy();
	return null;
}
