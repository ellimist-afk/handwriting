export type NoteInput = "writing" | "typing";

export const NOTE_INPUT_ATTR = "data-handwriting-input";

type Holder = Pick<Element, "getAttribute" | "setAttribute" | "removeAttribute"> | null | undefined;

function marked(holder: Holder): Exclude<Holder, null | undefined> | null {
	return holder && typeof holder.getAttribute === "function" ? holder : null;
}

export function noteInput(holder: Holder): NoteInput {
	return marked(holder)?.getAttribute(NOTE_INPUT_ATTR) === "writing" ? "writing" : "typing";
}

export function noteWriting(holder: Holder): void {
	const el = marked(holder);
	if (el && el.getAttribute(NOTE_INPUT_ATTR) !== "writing") el.setAttribute(NOTE_INPUT_ATTR, "writing");
}

export function noteTyping(holder: Holder): void {
	const el = marked(holder);
	if (el && el.getAttribute(NOTE_INPUT_ATTR) !== null) el.removeAttribute(NOTE_INPUT_ATTR);
}

export function typingEverywhere(holders: Iterable<{ readonly container: Holder }>): void {
	for (const h of holders) noteTyping(h.container);
}

const MODIFIER_KEYS = new Set([
	"Shift", "Control", "Alt", "AltGraph", "Meta", "OS", "Super", "Hyper", "Fn", "FnLock",
	"CapsLock", "NumLock", "ScrollLock", "Symbol", "SymbolLock",
]);

const CURSOR_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

export function keyTurnsTyping(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
	if (CURSOR_KEYS.has(event.key)) return true;
	if (event.ctrlKey || event.metaKey || event.altKey) return false;
	return !MODIFIER_KEYS.has(event.key);
}

const HANDOVER_KEYS = new Set(["Enter", "Tab", "ArrowDown", "Escape"]);

export function headKeyTurnsTyping(event: Pick<KeyboardEvent, "key" | "isComposing" | "target">): boolean {
	if (event.isComposing || !HANDOVER_KEYS.has(event.key)) return false;
	const at = event.target as Element | null;
	return !!at?.closest?.(".inline-title, .view-header-title, .metadata-container") && !at.closest(".markdown-embed");
}

export function carriesImage(data: Pick<DataTransfer, "items" | "files"> | null | undefined): boolean {
	if (!data) return false;
	const items = data.items;
	if (items) {
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (item && item.kind === "file" && item.type.startsWith("image/")) return true;
		}
	}
	const files = data.files;
	if (files) {
		for (let i = 0; i < files.length; i++) {
			if (files[i]?.type.startsWith("image/")) return true;
		}
	}
	return false;
}

export function carriesOtherFile(data: Pick<DataTransfer, "items" | "files">): boolean {
	const other = ({ type }: { type: string }) => !type.startsWith("image/");
	return Array.from(data.items ?? []).some((item) => item.kind === "file" && other(item) && item.getAsFile() !== null) ||
		Array.from(data.files ?? []).some(other);
}

export function carriesText(data: Pick<DataTransfer, "getData">): boolean {
	const html = data.getData("text/html");
	return html !== "" && hasWords(pageOf(html));
}

function pageOf(html: string): HTMLElement {
	const { body } = new DOMParser().parseFromString(html, "text/html");
	body.querySelectorAll("style,script").forEach((el) => el.remove());
	return body;
}

function hasWords(body: HTMLElement): boolean {
	return (body.textContent ?? "").replace(/\uFFFC/g, "").trim() !== "";
}

const PICTURE_LINK = /!\[\[[^[\]\n]*\]\]|!\[[^[\]\n]*\]\((?:<[^<>\n]*>|[^<>()\n])*\)/g;

export type NamedPictures = { links: string[] } | { addresses: string[] };

export function namedPictures(data: Pick<DataTransfer, "getData" | "items" | "files">): NamedPictures | null {
	if (carriesOtherFile(data)) return null;
	const text = data.getData("text/plain").trim();
	if (text.startsWith("![")) return text.replace(PICTURE_LINK, "").trim() === "" ? { links: text.match(PICTURE_LINK) ?? [] } : null;
	const html = data.getData("text/html");
	if (!/<img\s/i.test(html)) return null;
	const body = pageOf(html);
	if (hasWords(body) || body.querySelector("svg,video,audio,iframe,object,embed")) return null;
	const addresses = Array.from(body.querySelectorAll("img"), (img) => img.getAttribute("src") ?? "");
	return addresses.length > 0 && (text === "" || addresses.includes(text)) ? { addresses } : null;
}
