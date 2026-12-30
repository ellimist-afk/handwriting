import { App, Modal, Notice } from "obsidian";
import {
	FORK_COPY_PLACEHOLDER as COPY,
	ForkAccount,
	ForkDecision,
	ForkHost,
	ForkRecord,
	applyForkDecision,
	describeFork,
	forkLabels,
	listForks,
	refusalFor,
} from "./ForkResolution";
import { REPLACE_WORDS } from "../recover/ReplaceInk";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { tl } from "../i18n/tl";

export class ForkResolutionModal extends Modal {
	private closed = false;

	constructor(
		app: App,
		private readonly host: ForkHost,
	) {
		super(app);
	}

	async onOpen(decided = false): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();

		const records = listForks();
		const open: Array<{ rec: ForkRecord; account: ForkAccount }> = [];
		const shown = new Set<string>();
		for (const r of records) {
			if (shown.has(r.pageId) && !r.kept) continue;
			let account: ForkAccount;
			try {
				account = await describeFork(this.host, r);
			} catch (err) {
				console.error("[handwriting] could not describe a preserved fork", r.pageId, err);
				continue;
			}
			if (!account.needsDecision) continue;
			if (account.undecidable) {
				open.push({ rec: r, account });
				continue;
			}
			if (shown.has(r.pageId)) continue;
			shown.add(r.pageId);
			open.push({ rec: r, account });
		}

		if (this.closed) return;

		if (open.length === 0) {
			if (decided) this.close();
			else contentEl.createEl("p", { text: COPY.empty });
			return;
		}

		for (const { rec, account } of open) this.renderOne(contentEl, account, rec);
	}

	private renderOne(parent: HTMLElement, a: ForkAccount, rec: ForkRecord): void {
		const box = parent.createDiv({ cls: "handwriting-fork" });
		box.createEl("h3", { text: a.path });
		box.createEl("p", { text: COPY.headline });

		const side = (label: string, s: ForkAccount["mine"], only: number): void => {
			const line = s.readable
				? tl("{label}: {strokes} strokes, {only} not in the other, modified {toLocaleString}", { label, strokes: s.strokes, only, toLocaleString: new Date(s.mtime).toLocaleString() })
				: `${label}: ${COPY.unreadable}`;
			box.createEl("p", { text: line });
		};
		const words = forkLabels(rec);
		side(words.mine, a.mine, a.mineOnly);
		side(words.theirs, a.theirs, a.theirsOnly);

		const row = box.createDiv({ cls: "handwriting-fork-actions" });
		const choices: Array<[string, ForkDecision]> = [
			[words.keepMine, "keep-mine"],
			[words.takeTheirs, "take-theirs"],
			[words.keepBoth, "keep-both"],
		];
		const buttons = choices.map(([text]) => row.createEl("button", { text }));
		choices.forEach(([, decision], i) => this.wire(buttons, buttons[i]!, rec, decision, a));
	}

	private wire(all: HTMLElement[], btn: HTMLElement, rec: ForkRecord, decision: ForkDecision, account: ForkAccount): void {
		const enable = (on: boolean): void => {
			for (const b of all) {
				if (on) b.removeAttribute("disabled");
				else b.setAttribute("disabled", "true");
			}
		};
		btn.addEventListener("click", () => {
			enable(false);
			void applyForkDecision(this.host, rec, decision, account)
				.then((out) => {
					if (out.kind === "refused") {
						new Notice(out.why === "busy" ? REPLACE_WORDS.pdfBusy : refusalFor(rec, decision));
					}
					if (out.kind !== "applied") {
						const gone = decision !== "keep-both" && !rec.kept && isPdfInkId(rec.pageId) &&
							this.host.pdfRestoreGuard && !listForks().includes(rec);
						if (!gone) {
							enable(true);
							return;
						}
					}
					if (this.closed) return;
					this.onOpen(out.kind === "applied").catch((err) => {
						console.error("[handwriting] could not draw the fork list again", rec.pageId, err);
					});
				})
				.catch((err) => {
					console.error("[handwriting] fork decision failed", rec.pageId, err);
					enable(true);
				});
		});
	}

	onClose(): void {
		this.closed = true;
		this.contentEl.empty();
	}
}
