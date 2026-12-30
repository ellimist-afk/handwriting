import { InkOverlayPlugin } from "../../src/inline/InkOverlay";

export function holdAnchorPass(): (ms?: number) => void {
	const proto = InkOverlayPlugin.prototype, arm = proto.armLineAnchorPass;
	const asked = new Map<InkOverlayPlugin, { path: string; ms: number }>();
	proto.armLineAnchorPass = function (path, ms) {
		asked.set(this, { path, ms });
	};
	return (ms) => {
		proto.armLineAnchorPass = arm;
		for (const [overlay, last] of asked) arm.call(overlay, last.path, ms ?? last.ms);
		asked.clear();
	};
}
