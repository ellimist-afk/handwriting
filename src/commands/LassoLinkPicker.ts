import { tl } from "../i18n/tl";
import { type App, FuzzySuggestModal, type TFile } from "obsidian";

export function pickLinkTarget(app: App, sourcePath: string): Promise<TFile | null> {
	return new Promise((resolve) => {
		let settled = false;
		const done = (file: TFile | null) => {
			if (settled) return;
			settled = true;
			resolve(file);
		};
		class LinkTargetModal extends FuzzySuggestModal<TFile> {
			getItems(): TFile[] {
				return this.app.vault.getMarkdownFiles().filter((f) => f.path !== sourcePath);
			}

			getItemText(file: TFile): string {
				return file.path;
			}

			onChooseItem(file: TFile): void {
				done(file);
			}

			onClose(): void {
				super.onClose();
				window.setTimeout(() => done(null), 0);
			}
		}
		const modal = new LinkTargetModal(app);
		modal.setPlaceholder(tl("Link the selected ink to a note"));
		modal.open();
	});
}
