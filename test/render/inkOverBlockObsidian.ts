import { Platform as PHONE } from "./iphoneObsidianStub";

export * from "./blockUnderInkObsidian";

const COMPUTER = { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isMacOS: false, isLinux: false, isWin: true };
export const Platform = (window as { phone?: boolean }).phone ? PHONE : COMPUTER;
