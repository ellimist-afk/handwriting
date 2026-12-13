// The node:crypto call PalmScrollArm.arm.test.ts makes to check its copies of his files.
declare module "node:crypto" {
	function createHash(algorithm: "sha256"): { update(data: Uint8Array): { digest(encoding: "hex"): string } };
}
