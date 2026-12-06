import { useEffect, useState } from "react";

/**
 * Light or dark (#353): the person's choice, kept on this device (a convenience, not shared),
 * else the system's. public/theme.js applies it before the first paint; this changes it.
 */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];
export const THEME_NAMES: Record<ThemeChoice, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const KEY = "openrituals:theme";
const EVENT = "openrituals:theme";

const valid = (c: string | null | undefined): ThemeChoice =>
  c === "light" || c === "dark" ? c : "system";

/**
 * The choice: as set on this page (kept on the root element, which public/theme.js reads too,
 * so it holds even where storage is blocked), else as stored.
 */
export function themeChoice(): ThemeChoice {
  const here = document.documentElement.dataset.theme;
  if (here) return valid(here);
  try {
    return valid(localStorage.getItem(KEY));
  } catch {
    return "system";
  }
}

/** Whether a choice shows dark, given the system's preference. */
export const isDark = (choice: ThemeChoice, systemDark: boolean) =>
  choice === "dark" || (choice === "system" && systemDark);

function apply(choice: ThemeChoice) {
  const dark = isDark(choice, window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  document.documentElement.classList.toggle("dark", dark);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", dark ? "#0f1216" : "#2557d6");
}

export function setThemeChoice(choice: ThemeChoice) {
  document.documentElement.dataset.theme = choice;
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Not kept (private window): it still applies for now.
  }
  apply(choice);
  window.dispatchEvent(new Event(EVENT));
}

/** The current choice, following changes made elsewhere on the page. */
export function useThemeChoice(): [ThemeChoice, (c: ThemeChoice) => void] {
  const [choice, setChoice] = useState(themeChoice);
  useEffect(() => {
    const sync = () => setChoice(themeChoice());
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    // A change between the first read and subscribing is caught here (review).
    sync();
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [choice, setThemeChoice];
}
