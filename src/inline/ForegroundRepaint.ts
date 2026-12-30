export interface ForegroundDoc {
	readonly visibilityState: string;
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
}

export interface ForegroundWin {
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
	setTimeout(handler: () => void, ms: number): number;
	clearTimeout(id: number): void;
}

export interface ForegroundHost {
	doc: ForegroundDoc;
	win: ForegroundWin;
	isMobileApp: boolean;
}

export const FOREGROUND_EVENTS = ["visibilitychange", "pageshow", "focus"] as const;

export function armForegroundRepaint(
	host: ForegroundHost,
	repaint: () => void
): () => void {
	if (!host.isMobileApp) return () => {};

	let timer: number | null = null;
	let torndown = false;

	const run = () => {
		timer = null;
		if (torndown) return;
		repaint();
	};

	const wake = () => {
		if (torndown) return;
		if (timer !== null) return;
		timer = host.win.setTimeout(run, 0);
	};

	const onVisibility = () => {
		if (host.doc.visibilityState !== "visible") return;
		wake();
	};

	host.doc.addEventListener("visibilitychange", onVisibility);
	host.win.addEventListener("pageshow", wake);
	host.win.addEventListener("focus", wake);

	return () => {
		torndown = true;
		host.doc.removeEventListener("visibilitychange", onVisibility);
		host.win.removeEventListener("pageshow", wake);
		host.win.removeEventListener("focus", wake);
		if (timer !== null) {
			host.win.clearTimeout(timer);
			timer = null;
		}
	};
}
