// The panel's version, defined at build time from package.json (vite.config.ts). Tests run without the define.
declare const __PANEL_VERSION__: string | undefined;
export const PANEL_VERSION: string =
  typeof __PANEL_VERSION__ === "undefined" ? "dev" : __PANEL_VERSION__;
