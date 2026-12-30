import { type SlidesActions } from "./SlidesActions";
import { timerHost } from "../util/RuntimeScheduler";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { SlidesDeck, type SlidesInkHost } from "./SlidesInkSurface";
import { closingSlidesAttempts, copyInkHeld, heldInkUnkept, keepCopyInk, recordingFailed, slideRecordings, quitGoneLook, setSlidesLiveDeck, slidesHeldInkOwed } from "./SlidesPersistence";

let enabled = false;
const observers = new Map<Document, MutationObserver>();
let stopDocumentChanges: (() => void) | null = null;
let deck: SlidesDeck | null = null;
let host: SlidesInkHost | null = null;
export const drains = new Set<Promise<void>>();

export function log(message: string): void {
	console.debug(`[slides] ${message}`);
}

export function now(): number {
	return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function describe(el: Element): string {
	const cls =
		typeof el.className === "string" && el.className
			? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".")
			: "";
	return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls}`;
}

export function isTextEntryElement(el: Element): el is HTMLElement {
	if ((el as HTMLElement).isContentEditable) return true;
	const tag = el.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function presentationDoc(): Document {
	const active = typeof activeDocument === "undefined" ? undefined : activeDocument;
	return active ?? document;
}

function findDeck(
	doc: Document
): { container: HTMLElement; reveal: HTMLElement; slides: HTMLElement } | null {
	const container = doc.body?.querySelector<HTMLElement>(":scope > .slides-container");
	if (!container) return null;
	const reveal = container.querySelector<HTMLElement>(".reveal");
	if (!reveal) return null;
	const slides = reveal.querySelector<HTMLElement>(".slides");
	if (!slides) return null;
	return { container, reveal, slides };
}

export function scanForSlides(): void {
	if (!enabled || !host) return;
	if (deck) {
		if (deck.container.isConnected && observers.has(deck.ownerDocument)) return;
		deck.dispose();
		deck = null;
	}
	const active = presentationDoc();
	const ordered = [active, ...observers.keys()].filter((doc, i, docs) =>
		observers.has(doc) && docs.indexOf(doc) === i);
	const found = ordered.map(findDeck).find(Boolean) ?? null;
	if (found) {
		setSlidesLiveDeck(() => deck);
		deck = new SlidesDeck(found.container, found.reveal, found.slides, host);
	}
}

function syncSlidesDocuments(): void {
	if (!enabled || !host) return;
	const wanted = new Set(host.documents?.() ?? [presentationDoc()]);
	for (const [doc, observer] of observers) {
		if (wanted.has(doc)) continue;
		observer.disconnect();
		observers.delete(doc);
	}
	for (const doc of wanted) {
		if (observers.has(doc) || !doc.body) continue;
		const observer = new MutationObserver(() => scanForSlides());
		observer.observe(doc.body, { childList: true });
		observers.set(doc, observer);
	}
	scanForSlides();
}

export function onSlidesCssChange(): void {
	deck?.onCssChange();
}

export function slidesInkEnabled(): boolean {
	return enabled;
}

export function slidesReloadCandidate(): string | null {
	return deck?.reloadCandidateSidecarId() ?? null;
}

export async function reloadSlidesExternal(sidecarId: string): Promise<boolean> {
	const live = deck;
	if (!live) return false;
	return live.reloadExternal(sidecarId);
}

export async function settleSlidesInk(maxWaitMs = 2000, atQuit = false): Promise<boolean> {
	const settled = await settleSlidesWork(maxWaitMs, atQuit);
	const live = deck;
	if (!atQuit || !live || !copyInkHeld(live)) return settled;
	return (await keepCopyInk(live)) && settled;
}

async function settleSlidesWork(maxWaitMs: number, atQuit: boolean): Promise<boolean> {
	let expire: (v: boolean) => void = () => {};
	const deadline = new Promise<boolean>((r) => {
		expire = r;
	});
	const scheduler = timerHost();
	const stopClosing = closingSlidesAttempts(atQuit);
	let recorded = true;
	const timer = scheduler.setTimeout(() => {
		stopClosing();
		expire(true);
	}, maxWaitMs);
	try {
		const look = atQuit && deck ? quitGoneLook(deck) : null;
		if (look && (await Promise.race([look.then(() => false, () => false), deadline]))) return false;
		for (let pass = 0; pass < 4; pass++) {
			const pending = [...slideRecordings].map(task => task.then(ok => { if (!ok) recorded = false; }));
			const inFlight: Promise<unknown>[] = [...pending, ...drains, ...(deck?.inFlightWork() ?? [])];
			if (inFlight.length === 0) return recorded && !recordingFailed(host);
			const timedOut = await Promise.race([
				Promise.all(inFlight).then(() => false),
				deadline,
			]);
			if (timedOut) return false;
		}
		stopClosing();
		return false;
	} finally {
		scheduler.clearTimeout(timer);
	}
}

export function slidesParkedInk(atQuit = false): boolean {
	return (atQuit && recordingFailed(host)) || slideRecordings.size > 0 || drains.size > 0 || deck?.claimInFlight != null || (deck?.loadInFlight != null && (deck.saveAfterLoad || deck.dirty)) || (atQuit && deck != null && (slidesHeldInkOwed(deck) || copyInkHeld(deck) || heldInkUnkept(deck)));
}

export function finishSlidesGesture(doc?: Document): void {
	if (doc === undefined || deck?.ownerDocument === doc) deck?.finishGesture();
}

export function setSlidesInk(on: boolean, next?: SlidesInkHost): void {
	if (next) host = next;
	if (on === enabled) return;
	enabled = on;
	if (!on) {
		stopDocumentChanges?.();
		stopDocumentChanges = null;
		for (const observer of observers.values()) observer.disconnect();
		observers.clear();
		deck?.dispose();
		deck = null;
		if (diagnosticsEnabled()) log("slides ink off");
		return;
	}
	if (!host) {
		enabled = false;
		log("slides ink asked to start with no host; ignored");
		return;
	}
	stopDocumentChanges = host.onDocumentChange?.(syncSlidesDocuments) ?? null;
	syncSlidesDocuments();
	if (diagnosticsEnabled()) log(`slides ink on; watching ${observers.size} body(s), build ${host.buildId}`);
}

export function activeSlidesActions(doc: Document): SlidesActions | null {
	return deck?.ownerDocument === doc && deck.status().live ? deck : null;
}
