import { OVERSCROLL_BOUNCE_MS, OVERSCROLL_GIVE_PX } from "../inline/InkOverlayConstants";

const FIT_INSET_PX = 0;
const MIN_GAP_PX = 0.5;
const PAGE = "div.page[data-page-number]";
const STILL_MS = 300;

interface PagePoint {
	x: number;
	y: number;
	fx: number;
	fy: number;
}

interface Anchor extends PagePoint {
	page: HTMLElement;
	edge?: PagePoint;
}

interface PanePosition {
	page: HTMLElement;
	left: number;
	top: number;
}

export function bindPdfEdgeGap(
	host: HTMLElement,
	win: Window,
	writing: () => boolean,
	changed: () => void,
	position?: PanePosition
) {
	if (!host.matches?.(".pdf-viewer-container")) return;
	let viewer: HTMLElement | null = null;
	let first: HTMLElement | null = null;
	let deferred = false, resume = 0;
	let keeper: HTMLElement | null = null;
	let room: HTMLElement | null = null;
	let restore: (() => void) | null = null;
	let lastX = 0, lastY = 0;
	let insetTop = 0, insetBottom = 0;
	let rightLimit = 0;
	let wasAtRight = false;
	let scrollLeft = host.scrollLeft, scrollTop = host.scrollTop;
	let measuredWidth = 0;
	let anchor: Anchor | null = null;
	let pending = false;
	let expiry = 0;
	let acted = 0, lapse = 0, still = 0;
	let motion: Animation | null = null;
	let zoomReturn = false;
	let external = 1;
	const opts = { capture: true, passive: true } as const;
	const view = host.closest?.(".pdf-container")?.parentElement ?? host;

	function clearMotion() {
		motion?.cancel();
		motion = null;
		zoomReturn = false;
		keeper?.remove();
		keeper = null;
	}

	function pull(dx: number, dy: number) {
		if (!viewer || (!restore && !zoomReturn) || motion?.playState === "running") return;
		if (!dx && !dy) return clearMotion();
		if ((dx < 0 || dy < 0) && !keeper) {
			keeper = (host.ownerDocument.win as Window & { createDiv(): HTMLDivElement }).createDiv();
			keeper.setCssStyles({
				position: "absolute", visibility: "hidden", pointerEvents: "none",
				width: "1px", height: "1px", left: `${host.scrollWidth - 1}px`, top: `${host.scrollHeight - 1}px`,
			});
			host.appendChild(keeper);
		}
		motion?.cancel();
		motion = viewer.animate([
			{ translate: `${dx / external}px ${dy / external}px` }, { translate: "0px 0px" },
		], { duration: OVERSCROLL_BOUNCE_MS, easing: "ease-out", fill: "backwards" });
		motion.pause();
		motion.currentTime = 0;
	}

	function release() {
		if (motion?.playState !== "paused") return;
		motion.onfinish = event => { if (event.target === motion) clearMotion(); };
		motion.play();
	}

	function contact() {
		anchor = null;
		clearMotion();
	}

	function act(e: Event) {
		if (e.type === "touchmove" && (e as TouchEvent).touches.length < 2) return;
		if (!first || !viewer?.querySelector(PAGE + " .canvasWrapper canvas:not([hidden])")) return;
		acted ||= first.offsetWidth;
		win.cancelAnimationFrame(lapse);
		lapse = win.requestAnimationFrame(() => { lapse = win.requestAnimationFrame(() => { acted = 0; }); });
	}

	function restingBox(page: HTMLElement) {
		const rect = page.getBoundingClientRect();
		if (viewer && motion) {
			const [x, y] = win.getComputedStyle(viewer).translate.split(" ");
			rect.x -= (parseFloat(x ?? "") || 0) * external;
			rect.y -= (parseFloat(y ?? "") || 0) * external;
		}
		return rect;
	}

	function wheelBox(page: HTMLElement) {
		return zoomReturn ? page.getBoundingClientRect() : restingBox(page);
	}

	function gapAnchor(el: HTMLElement, x: number, y: number) {
		let best: Anchor | null = null;
		let distance = Infinity;
		for (const page of el.querySelectorAll<HTMLElement>(PAGE)) {
			const r = wheelBox(page);
			if (!r.width || !r.height) continue;
			const px = Math.max(r.left, Math.min(r.right, x));
			const py = Math.max(r.top, Math.min(r.bottom, y));
			const d = Math.hypot(px - x, py - y);
			if (d >= distance) continue;
			distance = d;
			best = {
				page, x, y, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height,
				edge: { x: px, y: py, fx: (px - r.left) / r.width, fy: (py - r.top) / r.height },
			};
		}
		return best;
	}

	function wheel(e: WheelEvent) {
		release();
		if (!e.ctrlKey || !viewer) { anchor = null; return; }
		if (pending && anchor?.x === e.clientX && anchor.y === e.clientY) return;
		pending = true;
		win.cancelAnimationFrame(expiry);
		expiry = win.requestAnimationFrame(() => {
			expiry = win.requestAnimationFrame(() => { pending = false; });
		});
		const x = e.clientX, y = e.clientY;
		const page = host.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>(PAGE);
		if (!page || !viewer.contains(page)) { anchor = gapAnchor(viewer, x, y); return; }
		const r = wheelBox(page);
		if (!r.width || !r.height) return;
		if (anchor?.page === page && anchor.x === x && anchor.y === y &&
			Math.abs(r.left + anchor.fx * r.width - x) <= 0.51 &&
			Math.abs(r.top + anchor.fy * r.height - y) <= 0.51) return;
		anchor = { page, x, y, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
	}

	function setGap(el: HTMLElement, x: number, y: number) {
		if (!x && !y) {
			restore?.();
			restore = null;
		} else {
			const s = el.style;
			if (!restore) {
				const style = win.getComputedStyle(el);
				insetTop = parseFloat(style.paddingTop) || 0;
				insetBottom = parseFloat(style.paddingBottom) || 0;
				const old = ["box-sizing", "width", "padding-top", "padding-right", "padding-bottom", "padding-left"]
					.map(key => ({ key, value: s.getPropertyValue(key), priority: s.getPropertyPriority(key) }));
				room = (host.ownerDocument.win as Window & { createDiv(): HTMLDivElement }).createDiv();
				room.setCssStyles({
					position: "absolute", visibility: "hidden", pointerEvents: "none", width: "1px", height: "1px", top: "0px",
				});
				host.appendChild(room);
				restore = () => {
					for (const { key, value, priority } of old) s.setProperty(key, value, priority);
					room?.remove();
					room = null;
					wasAtRight = false;
				};
				s.boxSizing = "content-box";
				s.width = "100%";
			}
			s.padding = `${Math.max(insetTop, y)}px ${x}px ${Math.max(insetBottom, y)}px`;
		}
		lastX = x;
		lastY = y;
	}

	function reach() {
		if (!room || !viewer) return;
		let widest = 0;
		for (const page of viewer.querySelectorAll<HTMLElement>(PAGE)) widest = Math.max(widest, page.offsetWidth);
		const left = `${viewer.offsetLeft + 2 * lastX + widest - 1}px`;
		if (room.style.left !== left) room.style.left = left;
		rightLimit = host.scrollWidth - host.clientWidth;
		measuredWidth = first?.offsetWidth ?? 0;
	}

	function atLimit(left: number, limit: number) {
		return left > 0 && Math.abs(left - limit) < 1;
	}

	function rememberStop() {
		if (host.ownerDocument.defaultView !== win) return;
		scrollLeft = host.scrollLeft;
		scrollTop = host.scrollTop;
		if (room && first?.offsetWidth === measuredWidth) wasAtRight = atLimit(scrollLeft, rightLimit);
	}

	function waitForPen() {
		resume = 0;
		if (deferred) resize();
	}

	function resize(forPinch = false, stood = false) {
		if (!viewer || !first || !first.isConnected) return;
		const w = host.clientWidth, h = host.clientHeight;
		if (!w || !h || !first.offsetWidth) return;
		deferred = writing();
		if (deferred) {
			resume ||= win.requestAnimationFrame(waitForPen);
			return;
		}
		const ratio = first.offsetWidth / Math.max(1, w - FIT_INSET_PX);
		const vertical = !viewer.matches(".scrollHorizontal, .scrollWrapped, .scrollPage") &&
			!viewer.querySelector(":scope > .spread");
		const ramp = vertical ? Math.max(0, Math.min(1, (ratio - 1) * 4)) : 0;
		external = host.getBoundingClientRect().width / host.offsetWidth || 1;
		const least = (px: number) => px < MIN_GAP_PX ? 0 : px;
		const x = least(Math.min(64 / external, w / 12) * ramp);
		const y = least(Math.min(64 / external, h / 12) * ramp);
		const write = x !== lastX || y !== lastY;
		if (position) {
			const saved = position;
			position = undefined;
			if (first === saved.page) {
				if (write) setGap(viewer, x, y);
				reach();
				host.scrollTo(saved.left + x, saved.top + Math.max(0, y - insetTop));
				rememberStop();
				changed();
				return;
			}
		}
		const held = !forPinch && pending && anchor && viewer.contains(anchor.page) ? anchor : null;
		const continuing = !!held && zoomReturn && vertical;
		pending = false;
		if (!ramp || zoomReturn) clearMotion();
		else release();
		const zoomed = held || (acted && acted !== first.offsetWidth);
		win.clearTimeout(still);
		if (write && !room && !forPinch && !zoomed && (!stood || viewer.style.willChange)) {
			still = win.setTimeout(() => resize(false, true), STILL_MS);
			return;
		}
		const opening = !room;
		const closing = !!room && vertical && !x && !y;
		const follow = !held && room && x > 0;
		const atLeft = follow && host.scrollLeft === 0;
		const atRight = follow && wasAtRight && (atLimit(host.scrollLeft, rightLimit) ||
			atLimit(host.scrollLeft, host.scrollWidth - w));
		if (!forPinch && !write && !continuing && (!held || !restore)) {
			reach();
			if (atRight) host.scrollLeft = rightLimit;
			return;
		}
		let target: PagePoint | null = held;
		if (held?.edge) {
			const r = restingBox(held.page);
			if (Math.abs(r.left + held.fx * r.width - held.x) > 0.51 ||
				Math.abs(r.top + held.fy * r.height - held.y) > 0.51) target = held.edge;
		}
		const before = held || forPinch ? null : restingBox(first);
		if (write) setGap(viewer, x, y);
		reach();
		if (forPinch) {
			if (write) changed();
			return;
		}
		const rect = restingBox(held?.page ?? first);
		const dx = target ? rect.left + target.fx * rect.width - target.x : rect.left - before!.left;
		const dy = target ? rect.top + target.fy * rect.height - target.y : rect.top - before!.top;
		const left = atRight ? rightLimit : atLeft ? 0 : host.scrollLeft + dx / external;
		const top = host.scrollTop + dy / external;
		host.scrollTo(left, top);
		if (zoomed && (((held || opening) && restore) || closing || continuing)) {
			const rx = host.scrollLeft - left, ry = host.scrollTop - top;
			if (Math.abs(rx) > 0.5 || Math.abs(ry) > 0.5) {
				clearMotion();
				zoomReturn = true;
				pull(rx * external, ry * external);
				release();
			}
		}
		if (write) changed();
	}

	const sizes = new ResizeObserver(() => resize());
	const children = new MutationObserver(watch);
	function watch(records: MutationRecord[] = []) {
		const next = host.querySelector<HTMLElement>(".pdfViewer");
		const page = next?.querySelector<HTMLElement>(PAGE) ?? null;
		if (viewer === next && first === page) {
			if (records.some(record => record.target === viewer)) resize();
			return;
		}
		reset();
		viewer = next;
		first = page;
		children.observe(host, { childList: true });
		if (viewer) children.observe(viewer, { childList: true, attributeFilter: ["class"] });
		if (!first) return;
		sizes.observe(host);
		sizes.observe(first);
		resize();
	}

	function reset() {
		win.cancelAnimationFrame(expiry);
		pending = false;
		win.cancelAnimationFrame(lapse);
		win.clearTimeout(still);
		acted = 0;
		sizes.disconnect();
		children.disconnect();
		clearMotion();
		anchor = null;
		win.cancelAnimationFrame(resume);
		resume = 0;
		deferred = false;
		if (viewer && restore) {
			const old = first?.isConnected ? first.getBoundingClientRect() : null;
			setGap(viewer, 0, 0);
			if (old && first) {
				const now = first.getBoundingClientRect();
				host.scrollBy((now.left - old.left) / external, (now.top - old.top) / external);
			}
		}
	}

	watch();
	if (!viewer) children.observe(host, { childList: true });
	host.addEventListener("pointerdown", contact, opts);
	host.addEventListener("wheel", wheel, opts);
	host.addEventListener("scroll", rememberStop, { passive: true });
	for (const type of ["click", "keydown", "touchmove"]) view.addEventListener(type, act, opts);
	function dispose(next?: HTMLElement) {
		const saved = next === host && first && host.ownerDocument.defaultView !== win
			? { page: first, left: scrollLeft - lastX, top: scrollTop - Math.max(0, lastY - insetTop) }
			: undefined;
		reset();
		host.removeEventListener("pointerdown", contact, opts);
		host.removeEventListener("wheel", wheel, opts);
		host.removeEventListener("scroll", rememberStop);
		for (const type of ["click", "keydown", "touchmove"]) view.removeEventListener(type, act, opts);
		return saved;
	}

	return {
		allowance: () => restore ? OVERSCROLL_GIVE_PX : 0,
		preparePinch: () => resize(true),
		pull, release, dispose,
	};
}
