export * from "../obsidian-stub";

type Chain = Record<string, (...args: unknown[]) => Chain>;

function inert(): Chain {
	const c: Chain = new Proxy({}, { get: () => () => c });
	return c;
}

export class Setting {
	settingEl: HTMLElement;
	infoEl: HTMLElement;
	nameEl: HTMLElement;
	descEl: HTMLElement;
	controlEl: HTMLElement;
	constructor(containerEl: HTMLElement) {
		this.settingEl = containerEl.createDiv("setting-item");
		this.infoEl = this.settingEl.createDiv("setting-item-info");
		this.nameEl = this.infoEl.createDiv("setting-item-name");
		this.descEl = this.infoEl.createDiv("setting-item-description");
		this.controlEl = this.settingEl.createDiv("setting-item-control");
	}
	setName(name: string | DocumentFragment): this {
		this.nameEl.empty();
		this.nameEl.append(name);
		return this;
	}
	setDesc(desc: string | DocumentFragment): this {
		this.descEl.empty();
		this.descEl.append(desc);
		return this;
	}
	setHeading(): this {
		this.settingEl.addClass("setting-item-heading");
		return this;
	}
	addToggle(cb: (c: Chain) => void): this {
		cb(inert());
		return this;
	}
	addDropdown(cb: (c: Chain) => void): this {
		cb(inert());
		return this;
	}
	addButton(cb: (c: Chain) => void): this {
		cb(inert());
		return this;
	}
}
