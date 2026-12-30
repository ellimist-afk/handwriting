export interface ElOpts {
	text?: string;
	cls?: string;
	attr?: Record<string, string>;
}

interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

function matchesSimpleSelector(el: FakeEl, sel: string): boolean {
	if (sel.startsWith(".")) return el.classes.has(sel.slice(1));
	if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(sel)) return el.tagName === sel;
	throw new Error(`FakeEl: unsupported selector ${sel}`);
}


type Handler = (ev: unknown) => void;
type ListenerOpts = boolean | { capture?: boolean } | undefined;
interface Registered {
	fn: Handler;
	capture: boolean;
}

function captureOf(opts: ListenerOpts): boolean {
	return typeof opts === "boolean" ? opts : opts?.capture === true;
}

class ListenerTable {
	private readonly table = new Map<string, Registered[]>();
	add(type: string, fn: Handler, opts?: ListenerOpts): void {
		const capture = captureOf(opts);
		const list = this.table.get(type) ?? [];
		if (list.some((r) => r.fn === fn && r.capture === capture)) return;
		list.push({ fn, capture });
		this.table.set(type, list);
	}
	remove(type: string, fn: Handler, opts?: ListenerOpts): void {
		const capture = captureOf(opts);
		const list = this.table.get(type);
		if (!list) return;
		const at = list.findIndex((r) => r.fn === fn && r.capture === capture);
		if (at >= 0) list.splice(at, 1);
		if (list.length === 0) this.table.delete(type);
	}
	handlers(type: string): Handler[] {
		return (this.table.get(type) ?? []).map((r) => r.fn);
	}
	count(type?: string): number {
		if (type !== undefined) return this.table.get(type)?.length ?? 0;
		let n = 0;
		for (const list of this.table.values()) n += list.length;
		return n;
	}
}

export class FakeDoc {
	private readonly docListeners = new ListenerTable();
	private readonly winListeners = new ListenerTable();
	readonly frames: Array<() => void> = [];
	activeElement: FakeEl | null = null;
	head: FakeEl | undefined = undefined;
	container: FakeEl | null = null;
	readonly body = {
		classList: {
			add: (): void => undefined,
			remove: (): void => undefined,
			contains: (): boolean => false,
		},
		querySelector: (sel: string): FakeEl | null => {
			if (sel === ":scope > .slides-container") return this.container;
			throw new Error(`FakeDoc.body: unsupported selector ${sel}`);
		},
	};
	readonly defaultView = {
		devicePixelRatio: 1,
		navigator: undefined,
		requestAnimationFrame: (cb: () => void): number => {
			this.frames.push(cb);
			return this.frames.length;
		},
		cancelAnimationFrame: (): void => {},
		setTimeout: (): number => 0,
		clearTimeout: (): void => {},
		getComputedStyle: (): { position: string; backgroundColor: unknown } => ({
			position: "static",
			backgroundColor: undefined,
		}),
		matchMedia: (query: string): MediaQueryList =>
			({
				media: query,
				matches: true,
				addEventListener: (): undefined => undefined,
				removeEventListener: (): undefined => undefined,
			}) as unknown as MediaQueryList,
		addEventListener: (type: string, fn: Handler, opts?: ListenerOpts): void => this.winListeners.add(type, fn, opts),
		removeEventListener: (type: string, fn: Handler, opts?: ListenerOpts): void => this.winListeners.remove(type, fn, opts),
		MutationObserver: class {
			observe(): void {}
			disconnect(): void {}
		},
	};
	createElement(tag: string): FakeEl {
		return new FakeEl(tag, this);
	}
	addEventListener(type: string, fn: Handler, opts?: ListenerOpts): void {
		this.docListeners.add(type, fn, opts);
	}
	removeEventListener(type: string, fn: Handler, opts?: ListenerOpts): void {
		this.docListeners.remove(type, fn, opts);
	}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		const event = { type, preventDefault: (): void => {}, pointerType: "mouse", ...ev };
		for (const fn of this.docListeners.handlers(type)) fn(event);
	}
	documentListenerCount(type?: string): number {
		return this.docListeners.count(type);
	}
	windowListenerCount(type?: string): number {
		return this.winListeners.count(type);
	}
	flushFrames(): void {
		for (let i = 0; i < 20 && this.frames.length > 0; i++) {
			const due = this.frames.splice(0, this.frames.length);
			for (const cb of due) cb();
		}
	}
}

class FakeElImpl {
	readonly children: FakeEl[] = [];
	readonly classes = new Set<string>();
	readonly attrs = new Map<string, string>();
	readonly dataset: Record<string, string> = {};
	readonly style: Record<string, string> & {
		setProperty(prop: string, value: string): void;
		removeProperty(prop: string): void;
		getPropertyValue(prop: string): string;
	} = (() => {
		const record: Record<string, string> = { position: "", touchAction: "" };
		return Object.assign(record, {
			setProperty: (prop: string, value: string): void => {
				record[prop] = value;
			},
			removeProperty: (prop: string): void => {
				delete record[prop];
			},
			getPropertyValue: (prop: string): string => record[prop] ?? "",
		});
	})();
	private readonly elListeners = new ListenerTable();
	textContent = "";
	value = "";
	className = "";
	id = "";
	tabIndex = -1;
	width = 0;
	height = 0;
	clientWidth = 0;
	clientHeight = 0;
	isConnected = true;
	isContentEditable = false;
	parentElement: FakeEl | null = null;
	hidden = false;
	disabled = false;
	readonly offsetWidth = 0;
	readonly offsetLeft = 0;
	readonly classList = {
		add: (c: string): void => void this.classes.add(c),
		remove: (c: string): void => void this.classes.delete(c),
		contains: (c: string): boolean => this.classes.has(c),
		toggle: (c: string, on?: boolean): boolean => {
			const want = on ?? !this.classes.has(c);
			if (want) this.classes.add(c);
			else this.classes.delete(c);
			return want;
		},
	};
	rect: Rect = { left: 0, top: 0, width: 0, height: 0 };
	captured: number | null = null;
	readonly closest: ((sel: string) => FakeEl | null) | undefined = undefined;

	constructor(
		readonly tagName: string,
		readonly ownerDocument: FakeDoc,
		opts: ElOpts = {}
	) {
		for (const c of (opts.cls ?? "").split(" ").filter(Boolean)) this.classes.add(c);
		for (const [k, v] of Object.entries(opts.attr ?? {})) this.attrs.set(k, v);
		if (opts.text !== undefined) this.textContent = opts.text;
	}

	private appendNew(tag: string, opts: ElOpts): FakeEl {
		const el = new FakeEl(tag, this.ownerDocument, opts);
		this.appendChild(el);
		return el;
	}
	createEl(tag: string, opts: ElOpts = {}): FakeEl {
		return this.appendNew(tag, opts);
	}
	createDiv(opts: ElOpts = {}): FakeEl {
		return this.appendNew("div", opts);
	}
	createSpan(opts: ElOpts = {}): FakeEl {
		return this.appendNew("span", opts);
	}
	get firstChild(): FakeEl | null {
		return this.children[0] ?? null;
	}
	appendChild(child: FakeEl): void {
		if (child.parentElement) child.remove();
		this.children.push(child);
		child.parentElement = this;
	}
	insertBefore(node: FakeEl, ref: FakeEl | null): FakeEl {
		if (ref && this.children.indexOf(ref) < 0) throw new Error("FakeEl.insertBefore: reference node is not a child");
		if (node.parentElement) node.remove();
		const at = ref ? this.children.indexOf(ref) : -1;
		if (at < 0) this.children.push(node);
		else this.children.splice(at, 0, node);
		node.parentElement = this;
		return node;
	}
	empty(): void {
		this.children.length = 0;
		this.textContent = "";
	}
	remove(): void {
		const p = this.parentElement;
		if (p) {
			const i = p.children.indexOf(this);
			if (i >= 0) p.children.splice(i, 1);
		}
		this.parentElement = null;
	}
	setText(t: string): void {
		this.children.length = 0;
		this.textContent = t;
	}
	setCssStyles(styles: Record<string, string>): void {
		Object.assign(this.style, styles);
	}
	getBoundingClientRect(): Rect {
		return this.rect;
	}
	setPointerCapture(id: number): void {
		this.captured = id;
	}
	releasePointerCapture(id: number): void {
		if (this.captured === id) this.captured = null;
	}
	addClass(c: string): void {
		this.classes.add(c);
	}
	removeClass(c: string): void {
		this.classes.delete(c);
	}
	toggleClass(c: string, on: boolean): void {
		this.classList.toggle(c, on);
	}
	hasAttribute(k: string): boolean {
		return this.attrs.has(k);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
	querySelector(sel: string): FakeEl | null {
		for (const kid of this.children) {
			if (matchesSimpleSelector(kid, sel)) return kid;
			const deep = kid.querySelector(sel);
			if (deep) return deep;
		}
		return null;
	}
	querySelectorAll(sel: string): FakeEl[] {
		const tokens = sel.split(",").map((s) => s.trim());
		const out: FakeEl[] = [];
		const walk = (el: FakeElImpl): void => {
			for (const kid of el.children) {
				if (tokens.some((t) => matchesSimpleSelector(kid, t))) out.push(kid);
				walk(kid);
			}
		};
		walk(this);
		return out;
	}
	contains(node: unknown): boolean {
		if (node === this) return true;
		return this.children.some((kid) => kid.contains(node));
	}
	addEventListener(type: string, fn: Handler, opts?: ListenerOpts): void {
		this.elListeners.add(type, fn, opts);
	}
	removeEventListener(type: string, fn: Handler, opts?: ListenerOpts): void {
		this.elListeners.remove(type, fn, opts);
	}
	listenerCount(type?: string): number {
		return this.elListeners.count(type);
	}
	fire(type: string, ev: Record<string, unknown> = {}): void {
		const event = {
			type,
			preventDefault: (): void => {},
			stopPropagation: (): void => {},
			pointerType: "mouse",
			target: this,
			...ev,
		};
		for (const fn of this.elListeners.handlers(type)) fn(event);
	}
	dispatch(ev: Record<string, unknown>): void {
		for (const fn of this.elListeners.handlers(ev.type as string)) fn(ev);
	}
	findByTipLabel(label: string): FakeEl | null {
		for (const kid of this.children) {
			if (kid.dataset.tipLabel === label) return kid;
			const deep = kid.findByTipLabel(label);
			if (deep) return deep;
		}
		return null;
	}
	focus(): void {
		if (this.attrs.has("tabindex") || this.tabIndex !== -1)
			this.ownerDocument.activeElement = this;
	}
	blur(): void {
		if (this.ownerDocument.activeElement === (this as unknown as FakeEl)) this.ownerDocument.activeElement = null;
	}
	getContext(): CanvasRenderingContext2D {
		return new Proxy(
			{},
			{
				get: (_t, prop) =>
					prop === "getContextAttributes" ? () => ({ desynchronized: false }) : () => undefined,
				set: () => true,
			}
		) as unknown as CanvasRenderingContext2D;
	}
}

const FRAMEWORK_PROBES = new Set(["then", "toJSON", "asymmetricMatch", "$$typeof", "nodeType", "constructor"]);

export class FakeEl extends FakeElImpl {
	constructor(tag: string, ownerDocument: FakeDoc, opts: ElOpts = {}) {
		super(tag, ownerDocument, opts);
		return new Proxy(this, {
			get(target, prop, receiver) {
				if (typeof prop === "symbol" || FRAMEWORK_PROBES.has(prop)) return Reflect.get(target, prop, receiver);
				if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver);
				throw new Error(`FakeEl: unsupported member ${String(prop)}`);
			},
		});
	}
}
