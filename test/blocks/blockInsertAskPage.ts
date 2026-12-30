import { askBlockInsert } from "../../src/blocks/BlockInsertAsk";
import { setFocusMove, type FocusMove } from "./blockInsertAskObsidian";

type Opts = { cls?: string; text?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const make = (parent: HTMLElement, tag: string, o: Opts = {}): HTMLElement => {
	const el = document.createElement(tag);
	if (o.cls) el.className = o.cls;
	if (o.text !== undefined) el.textContent = o.text;
	parent.appendChild(el);
	return el;
};
proto.createEl = function (this: HTMLElement, tag: string, o?: Opts): HTMLElement {
	return make(this, tag, o);
};
proto.createDiv = function (this: HTMLElement, o?: Opts): HTMLElement {
	return make(this, "div", o);
};
proto.setText = function (this: HTMLElement, t: string): void {
	this.textContent = t;
};
proto.empty = function (this: HTMLElement): void {
	while (this.firstChild) this.removeChild(this.firstChild);
};
Object.defineProperty(Node.prototype, "win", {
	get(this: Node) {
		return this.ownerDocument?.defaultView ?? window;
	},
});

export interface Focus {
	afterOpen: string;
	atTaskEnd: string;
	atFrame: string;
	at300ms: string;
	at1s: string;
	answer: boolean;
	frameMs: number;
}

const focused = (): string => {
	const a = document.activeElement;
	return a instanceof HTMLButtonElement ? a.textContent ?? "" : a?.tagName ?? "none";
};
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function insertAskFocus(move: FocusMove): Promise<Focus> {
	document.body.innerHTML = "";
	setFocusMove(move);
	const app = { loadLocalStorage: () => null, saveLocalStorage: () => undefined };
	const opened = performance.now();
	const answer = askBlockInsert(app as never);
	let atFrame = "";
	const frame = new Promise<number>((r) =>
		requestAnimationFrame(() => {
			atFrame = focused();
			r(performance.now() - opened);
		})
	);
	await Promise.resolve();
	const afterOpen = focused();
	await wait(0);
	const atTaskEnd = focused();
	await wait(300);
	const at300ms = focused();
	await wait(700);
	const at1s = focused();
	[...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")?.click();
	const frameMs = await frame;
	return { afterOpen, atTaskEnd, atFrame, at300ms, at1s, answer: await answer, frameMs };
}

(window as unknown as Record<string, unknown>).insertAskFocus = insertAskFocus;
