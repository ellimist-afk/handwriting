export * from "../obsidian-stub";

import { StateEffect, StateField } from "@codemirror/state";

export const Platform = {
	isMobile: true,
	isDesktop: false,
	isIosApp: true,
	isAndroidApp: false,
	isDesktopApp: false,
	isMobileApp: true,
	isPhone: true,
	isTablet: false,
	isMacOS: false,
	isLinux: false,
	isWin: false,
};

export interface BrowserEditorInfo {
	app: { commands: { executeCommandById(id: string): unknown } };
	file: { path: string };
	editor: object;
}

export const setBrowserEditorInfo = StateEffect.define<BrowserEditorInfo>();

export const editorInfoField = StateField.define<BrowserEditorInfo | undefined>({
	create: () => undefined,
	update(value, transaction) {
		for (const effect of transaction.effects) {
			if (effect.is(setBrowserEditorInfo)) return effect.value;
		}
		return value;
	},
});
