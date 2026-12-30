import { apiVersion, Notice, requestUrl, type App } from "obsidian";
import { tl } from "../i18n/tl";
import type { HandwritingSettings } from "../settings/SettingsModel";

const WEEK = 7 * 86_400_000;
const PATIENCE = 20_000;
const ROOT = "https://raw.githubusercontent.com/ellimist-afk/handwriting/master/";
const KEY = "handwriting.update-notice.v1";

export const UPDATE_ROW_CLS = "handwriting-update-row";
const SWEEP_CLS = "is-swept";

type Stamp = { checked: number; version?: string };
type Host = { app: App; settings: HandwritingSettings; manifest: { id: string; version: string }; unloaded: boolean };

let offer: string | null = null;
const listeners = new Set<() => void>();
let refresh: (() => void) | undefined;
let openRow: (() => void) | undefined;
let said: Notice | undefined;
let endSweep: (() => void) | undefined;

export function currentUpdate(): string | null {
	return offer;
}

export function onUpdateChange(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function updateWords(): string {
	return tl("Update available for Handwriting. -alan");
}

export function sayUpdate(): void {
	said?.hide();
	said = new Notice(updateWords());
}

export function openUpdateRow(): void {
	openRow?.();
}

export function updatePreferencesChanged(): void {
	refresh?.();
}

function publish(next: string | null): void {
	if (next === offer) return;
	offer = next;
	for (const tell of [...listeners]) tell();
}

function isVersion(value: unknown): value is string {
	return typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value) && value.split(".").every((part) => Number.isSafeInteger(Number(part)));
}

function newer(a: string, b: string): boolean {
	const other = b.split(".");
	for (const [i, part] of a.split(".").entries()) {
		const by = Number(part) - Number(other[i]);
		if (by !== 0) return by > 0;
	}
	return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function read(file: "manifest.json" | "versions.json"): Promise<unknown> {
	let timer: number | undefined;
	const late = new Promise<never>((_, fail) => {
		timer = window.setTimeout(() => fail(new Error(file)), PATIENCE);
	});
	try {
		const response = await Promise.race([requestUrl(ROOT + file), late]);
		return response.status === 200 ? response.json : null;
	} finally {
		window.clearTimeout(timer);
	}
}

async function newestFor(active: () => boolean): Promise<string | undefined> {
	const latest = await read("manifest.json");
	if (!active() || !isRecord(latest) || latest.id !== "handwriting") return;
	if (!isVersion(latest.version) || !isVersion(latest.minAppVersion) || !isVersion(apiVersion)) return;
	if (!newer(latest.minAppVersion, apiVersion)) return latest.version;
	const versions = await read("versions.json");
	if (!isRecord(versions)) return;
	let best: string | undefined;
	for (const [version, minimum] of Object.entries(versions)) {
		if (!isVersion(version) || !isVersion(minimum) || newer(minimum, apiVersion) || !newer(latest.version, version)) continue;
		if (!best || newer(version, best)) best = version;
	}
	return best;
}

function readStamp(app: App): Stamp | undefined {
	const kept: unknown = app.loadLocalStorage(KEY);
	if (!isRecord(kept) || typeof kept.checked !== "number" || !Number.isSafeInteger(kept.checked)) return;
	return { checked: kept.checked, version: isVersion(kept.version) ? kept.version : undefined };
}

function sweep(row: HTMLElement): void {
	endSweep?.();
	const Observer = row.ownerDocument.defaultView?.IntersectionObserver;
	if (!Observer) return;
	const watch = new Observer(
		(entries) => {
			const whole = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.99;
			if (whole) row.addClass(SWEEP_CLS);
			else if (row.classList.contains(SWEEP_CLS) || !row.isConnected) end();
		},
		{ threshold: [0, 0.99] }
	);
	const end = (): void => {
		watch.disconnect();
		row.removeEventListener("animationend", end);
		row.removeClass(SWEEP_CLS);
		if (endSweep === end) endSweep = undefined;
	};
	endSweep = end;
	row.addEventListener("animationend", end);
	watch.observe(row);
}

export function startUpdateNotice(host: Host): () => void {
	let timer: number | undefined;
	let checking = false;
	let run = 0;
	let stopped = false;
	const enabled = (): boolean => !stopped && !host.unloaded && host.settings.checkForUpdates;

	function schedule(ms: number): void {
		window.clearTimeout(timer);
		timer = window.setTimeout(() => void check(run), ms);
	}

	async function check(mine: number): Promise<void> {
		const active = (): boolean => enabled() && run === mine;
		if (!active() || checking) return;
		checking = true;
		let next = WEEK;
		try {
			const now = Date.now();
			let stamp = readStamp(host.app);
			if (!stamp || stamp.checked > now || now - stamp.checked >= WEEK) {
				stamp = { checked: now };
				host.app.saveLocalStorage(KEY, stamp);
				stamp.version = await newestFor(active);
				if (!active()) return;
				host.app.saveLocalStorage(KEY, stamp);
			}
			next = Math.max(1, stamp.checked + WEEK - Date.now());
			const installed = host.manifest.version;
			publish(stamp.version && isVersion(installed) && newer(stamp.version, installed) ? stamp.version : null);
		} catch {
			if (active()) publish(null);
		} finally {
			checking = false;
			if (active()) schedule(next);
			else if (enabled()) schedule(0);
		}
	}

	function apply(): void {
		if (enabled()) {
			schedule(0);
			return;
		}
		run++;
		window.clearTimeout(timer);
		said?.hide();
		said = undefined;
		publish(null);
	}

	const open = (): void => {
		const settings = (host.app as App & { setting?: { open(): void; openTabById(id: string): { containerEl?: HTMLElement } | null } }).setting;
		if (typeof settings?.open !== "function" || typeof settings.openTabById !== "function") return;
		settings.open();
		const row = settings.openTabById(host.manifest.id)?.containerEl?.querySelector<HTMLElement>(`.${UPDATE_ROW_CLS}`);
		if (!row) return;
		row.scrollIntoView({ block: "center" });
		sweep(row);
	};

	refresh = apply;
	openRow = open;
	apply();
	return () => {
		stopped = true;
		apply();
		endSweep?.();
		if (refresh === apply) refresh = undefined;
		if (openRow === open) openRow = undefined;
	};
}
