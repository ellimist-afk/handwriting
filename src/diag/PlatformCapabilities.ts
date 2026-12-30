export interface PointerApis {
	coalescedEventsOnPrototype: boolean;
	predictedEventsOnPrototype: boolean;
	pointerCapture: boolean;
}

export interface PointerObservations {
	rawUpdateEvents: number;
	moveEvents: number;
	maxCoalesced: number;
	coalescedSeen: boolean;
}

export interface HostCapabilities {
	isMobileApp: boolean;
	isIosApp: boolean;
	isAndroidApp: boolean;
	isTablet: boolean;
	isPhone: boolean;
	isDesktopApp: boolean;
}

export interface PlatformCapabilities {
	pluginVersion: string;
	apiVersion: string;
	devicePixelRatio: number;
	maxTouchPoints: number;
	viewportWidth: number;
	viewportHeight: number;
	apis: PointerApis;
	observed: PointerObservations;
	host: HostCapabilities;
}

export function inkPathVerdict(o: PointerObservations): string {
	if (o.rawUpdateEvents > 0) {
		return (
			`ink path: pointerrawupdate fires here (${o.rawUpdateEvents} events). ` +
			"the desktop pipeline applies unchanged"
		);
	}
	if (o.moveEvents === 0) {
		return "ink path: nothing drawn yet. draw in the capture box before reading this";
	}
	if (o.maxCoalesced > 1) {
		return (
			`ink path: NO pointerrawupdate in ${o.moveEvents} move events. the move-fed ` +
			`path carries the ink here, up to ${o.maxCoalesced} coalesced samples per move`
		);
	}
	if (o.coalescedSeen) {
		return (
			`ink path: NO pointerrawupdate in ${o.moveEvents} move events. the move-fed ` +
			"path carries the ink here at one sample per move (getCoalescedEvents returned " +
			"at most one), so strokes will be coarse"
		);
	}
	return (
		`ink path: NO pointerrawupdate in ${o.moveEvents} move events, and no ` +
		"getCoalescedEvents on any of them. the move-fed path carries the ink here at " +
		"one sample per move, so strokes will be coarse"
	);
}

export function predictionVerdict(a: PointerApis): string {
	return a.predictedEventsOnPrototype
		? 'prediction: getPredictedEvents present, so the "chromium" backend is available'
		: 'prediction: no getPredictedEvents, so it falls back to the "extrap" backend';
}

function yesNo(v: boolean): string {
	return v ? "yes" : "NO";
}

export function formatHost(h: HostCapabilities): string {
	const flags: string[] = [];
	if (h.isDesktopApp) flags.push("desktop");
	if (h.isMobileApp) flags.push("mobile");
	if (h.isIosApp) flags.push("ios");
	if (h.isAndroidApp) flags.push("android");
	if (h.isTablet) flags.push("tablet");
	if (h.isPhone) flags.push("phone");
	return flags.length > 0 ? flags.join(", ") : "(no host flags set)";
}

export function formatCapabilities(c: PlatformCapabilities): string {
	return [
		"==== Handwriting platform capabilities ====",
		`plugin: ${c.pluginVersion}   obsidian api: ${c.apiVersion}`,
		`host: ${formatHost(c.host)}`,
		"",
		inkPathVerdict(c.observed),
		predictionVerdict(c.apis),
		"",
		`pointerrawupdate events:  ${c.observed.rawUpdateEvents}`,
		`pointermove events:       ${c.observed.moveEvents}`,
		`max coalesced per event:  ${c.observed.maxCoalesced}`,
		`getCoalescedEvents seen:  ${yesNo(c.observed.coalescedSeen)}`,
		"",
		`getCoalescedEvents on prototype:  ${yesNo(c.apis.coalescedEventsOnPrototype)}`,
		`getPredictedEvents on prototype:  ${yesNo(c.apis.predictedEventsOnPrototype)}`,
		`setPointerCapture:                ${yesNo(c.apis.pointerCapture)}`,
		"",
		`devicePixelRatio: ${c.devicePixelRatio}   maxTouchPoints: ${c.maxTouchPoints}`,
		`viewport: ${c.viewportWidth} x ${c.viewportHeight}`,
		"==========================================",
	].join("\n");
}

export function readCapabilities(
	pluginVersion: string,
	host: HostCapabilities,
	obsidianApiVersion: string,
	observed: PointerObservations
): PlatformCapabilities {
	const proto: Partial<PointerEvent> =
		typeof PointerEvent === "function" ? PointerEvent.prototype : {};
	return {
		pluginVersion,
		apiVersion: obsidianApiVersion || "(unknown)",
		devicePixelRatio: window.devicePixelRatio || 1,
		maxTouchPoints: typeof navigator === "undefined" ? 0 : (navigator.maxTouchPoints ?? 0),
		viewportWidth: window.innerWidth,
		viewportHeight: window.innerHeight,
		apis: {
			coalescedEventsOnPrototype: typeof proto.getCoalescedEvents === "function",
			predictedEventsOnPrototype: typeof proto.getPredictedEvents === "function",
			pointerCapture:
				typeof Element !== "undefined" &&
				typeof Element.prototype.setPointerCapture === "function",
		},
		observed,
		host,
	};
}
