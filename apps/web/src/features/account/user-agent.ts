// A short "Browser on OS" name for a session, from its user agent (S03). The order matters: Edge and Opera also say
// Chrome, Chrome also says Safari, and iOS also says "like Mac OS X". An agent with neither part is shown as it is.
const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Windows NT/, "Windows"],
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

const first = (ua: string, table: ReadonlyArray<readonly [RegExp, string]>) =>
  table.find(([pattern]) => pattern.test(ua))?.[1];

export const sessionName = (userAgent: string | undefined): string => {
  if (userAgent === undefined || userAgent.trim() === "") return "Unknown browser or app";
  const browser = first(userAgent, BROWSERS);
  const os = first(userAgent, SYSTEMS);
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? userAgent;
};
