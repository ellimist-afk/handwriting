export interface ElOpts {
	cls?: string;
	text?: string;
	attr?: Record<string, string>;
}

export function installObsidianDom(): void {
	const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
	const make = (parent: HTMLElement, tag: string, o: ElOpts = {}): HTMLElement => {
		const el = document.createElement(tag);
		if (o.cls) for (const c of o.cls.split(/\s+/).filter(Boolean)) el.classList.add(c);
		if (o.text !== undefined) el.textContent = o.text;
		if (o.attr) for (const [k, v] of Object.entries(o.attr)) el.setAttribute(k, v);
		parent.appendChild(el);
		return el;
	};
	proto.createEl = function (this: HTMLElement, tag: string, o?: ElOpts): HTMLElement {
		return make(this, tag, o);
	};
	proto.createDiv = function (this: HTMLElement, o?: ElOpts | string): HTMLElement {
		return make(this, "div", typeof o === "string" ? { cls: o } : o);
	};
	proto.createSpan = function (this: HTMLElement, o?: ElOpts | string): HTMLElement {
		return make(this, "span", typeof o === "string" ? { cls: o } : o);
	};
	proto.setText = function (this: HTMLElement, t: string): void {
		this.textContent = t;
	};
	proto.empty = function (this: HTMLElement): void {
		while (this.firstChild) this.removeChild(this.firstChild);
	};
	proto.detach = function (this: HTMLElement): void {
		this.remove();
	};
	proto.addClass = function (this: HTMLElement, ...c: string[]): void {
		this.classList.add(...c);
	};
	proto.removeClass = function (this: HTMLElement, ...c: string[]): void {
		this.classList.remove(...c);
	};
	proto.toggleClass = function (this: HTMLElement, c: string | string[], on: boolean): void {
		for (const one of Array.isArray(c) ? c : [c]) this.classList.toggle(one, on);
	};
	proto.setCssStyles = function (this: HTMLElement, styles: Record<string, string>): void {
		Object.assign(this.style, styles);
	};
	proto.setCssProps = function (this: HTMLElement, props: Record<string, string>): void {
		for (const [name, value] of Object.entries(props)) this.style.setProperty(name, value);
	};
	Object.defineProperty(Document.prototype, "win", {
		configurable: true, get(this: Document) { return this.defaultView; },
	});
	const g = globalThis as unknown as Record<string, unknown>;
	g.createDiv = (o?: ElOpts | string, callback?: (el: HTMLElement) => void): HTMLElement => {
		const el = document.createElement("div");
		const opts = typeof o === "string" ? { cls: o } : o ?? {};
		const unknown = Object.keys(opts).filter(k => !["cls", "text", "attr"].includes(k));
		if (unknown.length) throw new Error(`createDiv shim does not model: ${unknown.join(", ")}`);
		if (opts.cls) for (const c of opts.cls.split(/\s+/).filter(Boolean)) el.classList.add(c);
		if (opts.text !== undefined) el.textContent = opts.text;
		if (opts.attr) for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
		callback?.(el);
		return el;
	};
	g.createEl = (tag: string, o?: ElOpts | string, callback?: (el: HTMLElement) => void): HTMLElement => {
		const el = document.createElement(tag);
		const opts = typeof o === "string" ? { cls: o } : o ?? {};
		const unknown = Object.keys(opts).filter(k => !["cls", "text", "attr"].includes(k));
		if (unknown.length) throw new Error(`createEl shim does not model: ${unknown.join(", ")}`);
		if (opts.cls) for (const c of opts.cls.split(/\s+/).filter(Boolean)) el.classList.add(c);
		if (opts.text !== undefined) el.textContent = opts.text;
		if (opts.attr) for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
		callback?.(el);
		return el;
	};
	g.createFragment = (callback?: (el: DocumentFragment) => void): DocumentFragment => {
		const fragment = document.createDocumentFragment();
		callback?.(fragment);
		return fragment;
	};
}
