import { contentOrigin, contentOriginLeft } from "../../src/inline/ContentOrigin";

export interface Fires {
	editorRO: number;
	contentRO: number;
	metadataMO: number;
	originLineRO: number;
	lineRO: number;
	textLineRO: number;
	viewClassMO: number;
	bodyClassMO: number;
	headStyleMO: number;
}

export interface Box {
	left: number;
	width: number;
	height: number;
}

export interface Snapshot {
	originLeft: number;
	textLeft: number;
	textWidth: number;
	firstLineWidth: number;
	content: Box;
	container: Box;
	editor: Box;
	scroller: Box;
	scrollerClientWidth: number;
}

export interface Trial {
	before: Snapshot;
	after: Snapshot;
	fired: Fires;
	columnShift: number;
	originShift: number;
	contentShift: number;
	contentResize: number;
	editorResize: number;
}

export type Kind =
	| "readable-off"
	| "readable-on"
	| "pane-width"
	| "line-width-inline"
	| "line-width-style-tag"
	| "view-wide"
	| "view-max"
	| "body-wide"
	| "body-max"
	| "font-size"
	| "focus-mode";

interface ResyncApi {
	build(opts: BuildOptions): void;
	trial(kind: Kind, arg?: string | number): Promise<Trial>;
}

export interface BuildOptions {
	paneWidth: number;
	paneHeight: number;
	wrap: boolean;
}

declare global {
	interface Window {
		__hwsync: ResyncApi;
	}
}

const el = (tag: string, cls: string): HTMLElement => {
	const node = document.createElement(tag);
	node.className = cls;
	return node;
};

const SHORT_LINE = "ink";
const LONG_LINE = Array.from({ length: 120 }, (_, i) => `word${i % 10}`).join(" ");

let fires: Fires = blankFires();
const observers: { disconnect(): void }[] = [];

function blankFires(): Fires {
	return {
		editorRO: 0,
		contentRO: 0,
		metadataMO: 0,
		originLineRO: 0,
		lineRO: 0,
		textLineRO: 0,
		viewClassMO: 0,
		bodyClassMO: 0,
		headStyleMO: 0,
	};
}

function q<T extends Element = HTMLElement>(sel: string): T {
	const found = document.querySelector<T>(sel);
	if (!found) throw new Error(`fixture not built: no ${sel}`);
	return found;
}

function firstRealLine(content: HTMLElement): HTMLElement | null {
	for (const child of Array.from(content.children)) {
		if (!(child instanceof HTMLElement)) continue;
		if (!child.classList.contains("cm-line")) continue;
		const rect = child.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) continue;
		return child;
	}
	return null;
}

function build(opts: BuildOptions): void {
	for (const o of observers.splice(0)) o.disconnect();
	document.body.className = "";
	document.body.removeAttribute("style");
	for (const tag of Array.from(document.querySelectorAll("style[data-fixture-injected]"))) {
		tag.remove();
	}
	document.body.innerHTML = "";

	const pane = el("div", "workspace-leaf-content hw-pane");
	pane.style.width = `${opts.paneWidth}px`;
	pane.style.height = `${opts.paneHeight}px`;
	const view = el("div", "markdown-source-view cm-s-obsidian mod-cm6 is-readable-line-width");
	const editor = el("div", "cm-editor");
	const scroller = el("div", "cm-scroller");
	const sizer = el("div", "cm-sizer");
	const container = el("div", "cm-contentContainer");
	const content = el("div", "cm-content cm-lineWrapping");
	content.id = "content";

	const marker = el("div", "hw-block-marker");
	marker.style.width = "0px";
	marker.style.height = "0px";
	content.appendChild(marker);

	const buffer = document.createElement("img");
	buffer.className = "cm-widgetBuffer";
	buffer.setAttribute("aria-hidden", "true");
	content.appendChild(buffer);

	const wide = el("div", "cm-line hw-wide");
	const table = document.createElement("table");
	const row = document.createElement("tr");
	const cell = document.createElement("td");
	cell.textContent = "cell";
	row.appendChild(cell);
	table.appendChild(row);
	wide.appendChild(table);
	content.appendChild(wide);

	for (let i = 0; i < 40; i++) {
		const line = el("div", "cm-line");
		line.id = `line${i}`;
		line.textContent = opts.wrap ? LONG_LINE : SHORT_LINE;
		content.appendChild(line);
	}

	container.appendChild(content);
	sizer.appendChild(container);
	scroller.appendChild(sizer);
	const overlay = el("div", "handwriting-ink-overlay");
	overlay.style.cssText =
		"position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none;z-index:250";
	scroller.appendChild(overlay);
	editor.appendChild(scroller);
	view.appendChild(editor);
	pane.appendChild(view);
	document.body.appendChild(pane);

	installObservers(view, editor, content);
}

function installObservers(view: HTMLElement, editor: HTMLElement, content: HTMLElement): void {
	fires = blankFires();

	const editorRO = new ResizeObserver(() => {
		fires.editorRO++;
	});
	editorRO.observe(editor);
	observers.push(editorRO);

	const contentRO = new ResizeObserver(() => {
		fires.contentRO++;
	});
	contentRO.observe(content);
	observers.push(contentRO);

	const metadataMO = new MutationObserver(() => {
		fires.metadataMO++;
	});
	metadataMO.observe(view, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["data-property-key"],
	});
	observers.push(metadataMO);

	const picked = contentOrigin(content).line;
	if (picked) {
		const originLineRO = new ResizeObserver(() => {
			fires.originLineRO++;
		});
		originLineRO.observe(picked);
		observers.push(originLineRO);
	}

	const line = firstRealLine(content);
	if (line) {
		const lineRO = new ResizeObserver(() => {
			fires.lineRO++;
		});
		lineRO.observe(line);
		observers.push(lineRO);
	}

	const textLineRO = new ResizeObserver(() => {
		fires.textLineRO++;
	});
	textLineRO.observe(q("#line0"));
	observers.push(textLineRO);

	const viewClassMO = new MutationObserver(() => {
		fires.viewClassMO++;
	});
	viewClassMO.observe(view, { attributes: true, attributeFilter: ["class"] });
	observers.push(viewClassMO);

	const bodyClassMO = new MutationObserver(() => {
		fires.bodyClassMO++;
	});
	bodyClassMO.observe(document.body, { attributes: true, attributeFilter: ["class"] });
	observers.push(bodyClassMO);

	const headStyleMO = new MutationObserver(() => {
		fires.headStyleMO++;
	});
	headStyleMO.observe(document.head, {
		childList: true,
		subtree: true,
		characterData: true,
	});
	observers.push(headStyleMO);
}

const SETTLE_FRAMES = 4;

function settle(): Promise<void> {
	return new Promise<void>((resolve) => {
		let n = 0;
		const tick = (): void => {
			if (++n >= SETTLE_FRAMES) {
				resolve();
				return;
			}
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		window.setTimeout(resolve, 5000);
	});
}

function box(node: Element): Box {
	const rect = node.getBoundingClientRect();
	return { left: rect.left, width: rect.width, height: rect.height };
}

function snapshot(): Snapshot {
	const content = q("#content");
	const editor = q(".cm-editor");
	const scroller = q(".cm-scroller");
	const first = firstRealLine(content);
	if (!first) throw new Error("fixture has no measurable line");
	const textRect = q("#line0").getBoundingClientRect();
	return {
		originLeft: contentOriginLeft(content) ?? content.getBoundingClientRect().left,
		textLeft: textRect.left,
		textWidth: textRect.width,
		firstLineWidth: first.getBoundingClientRect().width,
		content: box(content),
		container: box(q(".cm-contentContainer")),
		editor: box(editor),
		scroller: box(scroller),
		scrollerClientWidth: scroller.clientWidth,
	};
}

function injectStyle(css: string): void {
	const tag = document.createElement("style");
	tag.setAttribute("data-fixture-injected", "");
	tag.textContent = css;
	document.head.appendChild(tag);
}

function perturb(kind: Kind, arg?: string | number): void {
	const view = q(".markdown-source-view");
	switch (kind) {
		case "readable-off":
			view.classList.remove("is-readable-line-width");
			return;
		case "readable-on":
			view.classList.add("is-readable-line-width");
			return;
		case "pane-width":
			q(".hw-pane").style.width = `${Number(arg)}px`;
			return;
		case "line-width-inline":
			document.body.style.setProperty("--line-width", String(arg));
			return;
		case "line-width-style-tag":
			injectStyle(`body { --line-width: ${String(arg)}; }`);
			return;
		case "view-wide":
			view.classList.add("wide");
			return;
		case "view-max":
			view.classList.add("max");
			return;
		case "body-wide":
			document.body.classList.add("wide");
			return;
		case "body-max":
			document.body.classList.add("max");
			return;
		case "font-size":
			view.style.fontSize = String(arg);
			return;
		case "focus-mode":
			document.body.classList.add("minimal-focus-mode");
			return;
	}
}

async function trial(kind: Kind, arg?: string | number): Promise<Trial> {
	await settle();
	await settle();
	const before = snapshot();
	fires = blankFires();

	perturb(kind, arg);
	await settle();
	const after = snapshot();

	return {
		before,
		after,
		fired: { ...fires },
		columnShift: after.textLeft - before.textLeft,
		originShift: after.originLeft - before.originLeft,
		contentShift: Math.abs(after.content.left - before.content.left),
		contentResize:
			Math.abs(after.content.width - before.content.width) +
			Math.abs(after.content.height - before.content.height),
		editorResize:
			Math.abs(after.editor.width - before.editor.width) +
			Math.abs(after.editor.height - before.editor.height),
	};
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.__hwsync = { build, trial };
}
