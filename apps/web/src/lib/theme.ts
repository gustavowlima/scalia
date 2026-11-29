export type ThemeChoice = "system" | "light" | "dark";

const KEY = "scalia.theme";

// FR-018: no choice = follow the OS (tokens.css media query); a choice pins data-theme on <html>.
// The theme is not sensitive, so a per-viewer localStorage entry is fine; storage failures fall back to "system".
export function applyTheme(choice: ThemeChoice, root: HTMLElement = document.documentElement) {
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {}
}

export function savedTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}
