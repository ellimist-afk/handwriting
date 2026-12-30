interface ContainerLike {
	contains(node: Node | null): boolean;
}

interface ClosestLike {
	closest(selector: string): Element | null;
}

export const GUARD_ROOT_SELECTORS = [".workspace-leaf-content", ".markdown-source-view"] as const;

export function penGuardRoot(scrollEl: HTMLElement): HTMLElement {
	const el = scrollEl as unknown as Partial<ClosestLike>;
	if (typeof el.closest !== "function") return scrollEl;
	try {
		for (const selector of GUARD_ROOT_SELECTORS) {
			const found = el.closest(selector);
			if (found) return found as HTMLElement;
		}
	} catch {
		/* empty */
	}
	return scrollEl;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export function penGuardReachesTarget(root: HTMLElement | null, target: unknown): boolean {
	if (!root) return true;
	const holder = root as unknown as Partial<ContainerLike>;
	if (typeof holder.contains !== "function") return true;
	if (target === null || target === undefined) return true;
	const type = (target as Partial<Node>).nodeType;
	if (type !== ELEMENT_NODE && type !== TEXT_NODE) return true;
	return holder.contains(target as Node);
}

export function penGuardEatsEvent(opts: {
	targetInsideSurface: boolean;
	penContactLive: boolean;
	penHoverLive: boolean;
}): boolean {
	if (!opts.targetInsideSurface) return false;
	return opts.penContactLive || opts.penHoverLive;
}
