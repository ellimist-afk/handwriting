import { expect } from "vitest";
import { transformSync } from "esbuild";
import mainSource from "../main.ts?raw";
import onloadSource from "../PluginOnload.ts?raw";
import reloadSource from "../PluginOnloadReload.ts?raw";

const source = [mainSource, onloadSource, reloadSource].join("\n").replace(/\r\n/g, "\n");
const startMarker = "\t\tlet reloadTickBusy = false;";
const endMarker = "\n\t}\n\nexport function installPluginOnloadReload(";
expect(source.split(startMarker)).toHaveLength(2);
expect(source.split(endMarker)).toHaveLength(2);
const start = source.indexOf(startMarker);
const end = source.indexOf(endMarker, start);
expect(start).toBeGreaterThan(0);
expect(end).toBeGreaterThan(start);
const registration = source.slice(start, end);
expect(registration.match(/this\.registerInterval\(/g)).toHaveLength(1);
expect(registration.match(/window\.setInterval\(/g)).toHaveLength(1);
expect(registration.trimEnd().endsWith("}, 1000)\n\t\t);")).toBe(true);
const strideDeclaration = "function reloadStride(quietTicks: number): number {";
expect(source.split(strideDeclaration)).toHaveLength(2);
const strideStart = source.indexOf(strideDeclaration);
const strideEnd = source.indexOf("\n}", strideStart);
expect(strideEnd).toBeGreaterThan(strideStart);
const stride = source.slice(strideStart, strideEnd + 2);
const install = new Function(
	"window", "document", "runDetached", "inlineReloadCandidates", "inlineInk",
	"inkExternallyReloaded", "notifyInkChanged", "slidesReloadCandidate",
	"reloadSlidesExternal", "console", "captureInlineReloadAdmission",
	transformSync(`${stride}\n${registration}`, { loader: "ts", target: "es2022" }).code,
);
export const installLiveReloadPoll = function (this: object, ...args: unknown[]): unknown {
	const self = this as { reloadPanesHidden?: (doc: { hidden: boolean }) => boolean };
	self.reloadPanesHidden ??= (doc) => doc.hidden;
	return install.apply(this, args);
};
export const installLiveReloadPollScript = `function (...args) {
	this.reloadPanesHidden ??= (doc) => doc.hidden;
	return (${install.toString()}).apply(this, args);
}`;
