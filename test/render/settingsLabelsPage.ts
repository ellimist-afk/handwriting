import { Setting } from "obsidian";
import { installObsidianDom } from "./obsidianDom";
import HandwritingPlugin, { HandwritingSettingTab } from "../../src/main";

type Def = { type?: string; heading?: string; cls?: string; name?: string; desc?: string | DocumentFragment; items?: Def[]; searchable?: boolean; render?: unknown };
type Painted = { kind: "heading" | "row"; text: string; top: number; bottom: number; size: number };

function tab(version = "1.5.5"): { getSettingDefinitions(): Def[]; paint(el: HTMLElement, items: readonly Def[]): void } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as ReturnType<typeof tab> & { plugin: unknown };
	t.plugin = plugin;
	return t;
}

const bare = (defs: Def[]): Def[] =>
	defs.map((d) => (d.items ? { ...d, items: bare(d.items) } : d.render ? { ...d, render: () => {} } : d));

function group(container: HTMLElement, def: Def, live?: Def): void {
	const groupEl = container.createDiv("setting-group");
	const headerEl = createDiv("setting-item setting-item-heading");
	const headerInnerEl = headerEl.createDiv("setting-item-name");
	headerEl.createDiv("setting-item-control");
	groupEl.createDiv("setting-group-search");
	const listEl = groupEl.createDiv("setting-items");
	if (def.heading) {
		headerInnerEl.setText(def.heading);
		groupEl.prepend(headerEl);
	}
	if (def.cls) groupEl.addClass(...def.cls.split(" ").filter(Boolean));
	for (const item of def.items ?? []) row(listEl, item, live);
}

function row(container: HTMLElement, def: Def, live?: Def): void {
	const s = new Setting(container).setName(def.name ?? "");
	if (def.desc !== undefined) s.setDesc(def.desc);
	if (def === live && typeof def.render === "function") def.render(s);
}

function build(): void {
	installObsidianDom();
	document.body.innerHTML = "";
	const t = tab();
	const defs = bare(t.getSettingDefinitions());
	const legacy = document.body.createDiv({ cls: "painter", attr: { id: "p112" } });
	t.paint(legacy, defs);
	const modern = document.body.createDiv({ cls: "painter", attr: { id: "p113" } });
	for (const d of defs) group(modern, d.type === "group" || d.type === "list" ? d : { type: "group", items: [d] });
}

function painted(id: string): Painted[] {
	const root = document.getElementById(id);
	if (!root) throw new Error(`no painter ${id}`);
	return Array.from(root.querySelectorAll<HTMLElement>(".setting-item")).map((el) => {
		const name = el.querySelector<HTMLElement>(".setting-item-name");
		const r = el.getBoundingClientRect();
		return {
			kind: el.classList.contains("setting-item-heading") ? "heading" : "row",
			text: name?.textContent ?? "",
			top: r.top,
			bottom: r.bottom,
			size: name ? parseFloat(getComputedStyle(name).fontSize) : 0,
		};
	});
}

function support(id: string): { grouped: boolean; others: string[]; after: number; above: string; gap: number } {
	const root = document.getElementById(id);
	if (!root) throw new Error(`no painter ${id}`);
	const rows = Array.from(root.querySelectorAll<HTMLElement>(".setting-item"));
	const at = rows.findIndex((el) => el.querySelector(".setting-item-name")?.textContent?.startsWith("Handwriting is free") === true);
	if (at < 1) throw new Error(`no support line on ${id}`);
	const el = rows[at]!;
	const group = el.closest<HTMLElement>(".setting-group");
	const inGroup = group !== null && root.contains(group);
	const prev = rows[at - 1]!;
	return {
		grouped: inGroup,
		others: Array.from((inGroup ? group : root).querySelectorAll<HTMLElement>(".setting-item"))
			.filter((other) => other !== el && other.getBoundingClientRect().height > 0)
			.map((other) => other.querySelector(".setting-item-name")?.textContent ?? ""),
		after: rows.length - 1 - at,
		above: prev.querySelector(".setting-item-name")?.textContent ?? "",
		gap: Math.round(el.getBoundingClientRect().top - prev.getBoundingClientRect().bottom),
	};
}

const intro = "Handwriting is free. i still work on it almost every night. if you want,";
const coffee = "buy me a coffee :)";

function installFragments(): void {
	Object.assign(globalThis, {
		createFragment(draw: (fragment: DocumentFragment) => void) {
			const fragment = document.createDocumentFragment();
			Object.assign(fragment, {
				appendText(text: string) { fragment.append(text); },
				createEl(tag: string, options: { href: string; text: string }) {
					if (tag !== "a" || Object.keys(options).sort().join() !== "href,text") throw Error("Unexpected fragment");
					const link = document.createElement("a");
					link.textContent = options.text;
					link.setAttribute("href", options.href);
					fragment.append(link);
					return link;
				},
			});
			draw(fragment);
			return fragment;
		},
	});
}

function box(el: Element) {
	const { left, top, width, height, bottom, right } = el.getBoundingClientRect();
	return { left, top, width, height, bottom, right };
}

function layer(el: HTMLElement) {
	const s = getComputedStyle(el);
	return {
		cls: el.className, rect: box(el), background: s.backgroundColor, image: s.backgroundImage,
		display: s.display, position: s.position, overflow: s.overflow, border: s.borderWidth,
		margin: s.margin, padding: s.padding, opacity: s.opacity, visibility: s.visibility,
		before: getComputedStyle(el, "::before").content, after: getComputedStyle(el, "::after").content,
	};
}

function card(row: HTMLElement, invalid: string[]) {
	const group = row.closest(".setting-group");
	const layers = [];
	for (let el: HTMLElement | null = row; el; el = el.parentElement) {
		const style = layer(el);
		layers.push(style);
		if (style.image !== "none" || style.opacity !== "1" || style.visibility !== "visible" ||
			[style.before, style.after].some((c) => c !== "none" && c !== "normal")) invalid.push("ambiguous paint " + style.cls);
		if (!group || el === group) break;
	}
	const painted = layers.filter((l) => l.background !== "rgba(0, 0, 0, 0)");
	const face = painted[0];
	if (!face || painted.length !== 1 || !face.background.startsWith("rgb(") ||
		face.background === getComputedStyle(document.body).backgroundColor) throw Error("Invalid paint " + JSON.stringify(layers));
	return { layers, face };
}

function measure(row: HTMLElement, invalid: string[]) {
	const { layers, face } = card(row, invalid);
	const name = row.querySelector<HTMLElement>(".setting-item-name")!;
	const link = name.querySelector("a")!;
	const range = document.createRange();
	range.selectNodeContents(name);
	const lines = Array.from(range.getClientRects()).filter((r) => r.width && r.height).sort((a, b) => a.top - b.top);
	const bounds = box(name);
	const style = getComputedStyle(name);
	const anchor = getComputedStyle(link);
	const target = row.classList.contains("handwriting-support") ? "support " : "control ";
	if (name.textContent !== intro + " " + coffee) invalid.push(target + "name text");
	if (link.textContent !== coffee) invalid.push(target + "link text");
	if (row.querySelectorAll("a").length !== 1) invalid.push(target + "link count");
	if (link.getAttribute("href") !== "https://ko-fi.com/ellimistafk") invalid.push(target + "href");
	if (!link.getBoundingClientRect().width) invalid.push(target + "link width");
	if (!link.getBoundingClientRect().height) invalid.push(target + "link height");
	if (!link.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) invalid.push(target + "link visibility");
	if (anchor.color === face.background) invalid.push(target + "link contrast");
	if (style.fontSize !== "12px") invalid.push(target + "font size");
	if (style.color !== "rgb(179, 179, 179)") invalid.push(target + "text color");
	const tolerance = Number.parseFloat(style.lineHeight) / 2;
	let lineTop = -Infinity;
	let count = 0;
	let end = -Infinity;
	for (const r of lines) {
		if (r.top - lineTop > tolerance) {
			lineTop = r.top;
			count++;
		}
		end = Math.max(end, r.bottom);
		if (name.scrollWidth > name.clientWidth || name.scrollHeight > name.clientHeight ||
			r.top < face.rect.top || r.bottom > face.rect.bottom) invalid.push("clipped text");
	}
	const start = lines[0]!.top;
	const top = start - face.rect.top;
	const bottom = face.rect.bottom - end;
	const relative = (r: DOMRect) => [r.left - bounds.left, r.top - start, r.width, r.height];
	const shape = {
		width: bounds.width, count, text: lines.map(relative), link: Array.from(link.getClientRects(), relative),
		font: [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight], color: style.color, linkFont: [anchor.fontFamily, anchor.fontSize, anchor.fontWeight, anchor.lineHeight], linkColor: anchor.color,
		boxes: layers.map((l) => [l.padding, l.border, l.rect.width]),
	};
	return { face, layers, bounds, shape, href: link.href, start, end, top, bottom, balance: top - bottom };
}

async function supportInsets({ id, width }: { id: "p112" | "p113"; width: number }) {
	installObsidianDom();
	installFragments();
	const invalid: string[] = [];
	const t = tab("1.5.6");
	const defs = t.getSettingDefinitions();
	const last = defs.pop();
	if (!last || last.name !== intro || last.searchable !== false || typeof last.render !== "function") throw Error("Missing support definition");
	const draw = last.render;
	const calls: HTMLElement[] = [];
	last.render = (setting: Setting) => {
		calls.push(setting.settingEl);
		draw(setting);
	};
	const items = [...bare(defs), last];
	const viewport = document.body.createDiv();
	viewport.style.cssText = "height:100vh;overflow:auto;padding-bottom:180px";
	const root = viewport.createDiv({ cls: "painter", attr: { id } });
	root.style.width = width + "px";
	if (id === "p112") t.paint(root, items);
	else for (const d of items) group(root, d.type === "group" || d.type === "list" ? d : { items: [d] }, last);
	const row = root.querySelector<HTMLElement>(".handwriting-support");
	if (!row || calls.length !== 1 || calls[0] !== row || root.querySelectorAll(".handwriting-support").length !== 1) {
		throw Error("Invalid support callback count or identity " + calls.length);
	}
	const s = support(id);
	const wrapper = row.closest<HTMLElement>(".setting-group")!;
	if (!s.grouped || s.after || s.others.length || s.above !== "Update dot" ||
		wrapper.querySelectorAll(".setting-item").length !== 1 || wrapper !== root.lastElementChild) invalid.push("footer order");
	const rows = Array.from(root.querySelectorAll<HTMLElement>(".setting-item"));
	const previous = rows[rows.length - 2]!;


	const sibling = viewport.createDiv("painter");
	sibling.style.width = root.style.width;
	sibling.style.marginTop = "48px";
	const shell = wrapper.cloneNode(true) as HTMLElement;
	sibling.append(shell);
	const list = shell.querySelector<HTMLElement>(".setting-items")!;
	list.replaceChildren();
	const control = new Setting(list);
	const source = row.querySelector<HTMLElement>(".setting-item-name")!;
	control.nameEl.append(...Array.from(source.childNodes, (node) => node.cloneNode(true)));
	for (const [from, to] of [[row, control.settingEl], [source, control.nameEl], [source.querySelector("a")!, control.nameEl.querySelector("a")!]] as const) {
		const style = getComputedStyle(from);
		to.style.fontFamily = style.fontFamily;
		to.style.fontSize = style.fontSize;
		to.style.fontWeight = style.fontWeight;
		to.style.fontStyle = style.fontStyle;
		to.style.lineHeight = style.lineHeight;
		to.style.color = style.color;
	}
	await document.fonts.ready;
	row.scrollIntoView({ block: "center", behavior: "instant" });
	const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	await frame();
	const geometry = () => [row, previous, wrapper, control.settingEl, source, shell].map(box);
	const before = geometry();
	await frame();
	if (JSON.stringify(before) !== JSON.stringify(geometry()) || document.fonts.status !== "loaded") invalid.push("unstable layout");
	const checkFonts = async (phase: string) => {
		await document.fonts.ready;
		const status = document.fonts.status;
		let loading = false;
		document.fonts.forEach((face) => { if (face.status === "loading") loading = true; });
		if (status !== "loaded" || loading) invalid.push(phase + " fonts unsettled");
	};
	await checkFonts("before");
	const developer = card(previous, invalid);
	const actual = measure(row, invalid);
	const normal = measure(control.settingEl, invalid);
	if (JSON.stringify(actual.shape) !== JSON.stringify(normal.shape)) invalid.push("control mismatch");
	if (width === 856 ? actual.shape.count !== 1 : actual.shape.count < 2) invalid.push("unexpected wrap");
	const outer = actual.face.rect.top - developer.face.rect.bottom;
	const delta = actual.balance - normal.balance;
	const origin = box(root).top;
	const other = rows.slice(0, -1).map((el) => {
		const r = box(el);
		return [el.querySelector(".setting-item-name")?.textContent, r.left, r.top - origin, r.width, r.height];
	});
	await checkFonts("after");
	return { id, width, invalid, actual, normal, developer, outer, delta, other, scale: devicePixelRatio,
		pageColor: getComputedStyle(document.body).backgroundColor };
}

declare global {
	interface Window {
		__labels: { build: typeof build; painted: typeof painted; support: typeof support; supportInsets: typeof supportInsets };
	}
}

window.__labels = { build, painted, support, supportInsets };
