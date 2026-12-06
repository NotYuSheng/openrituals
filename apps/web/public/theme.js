/*
 * The theme, before the first paint (#353): the person's choice on this device (System, Light
 * or Dark), else the system's. Plain JavaScript loaded from the page's head, so nothing shows
 * in the wrong theme first. src/theme.ts changes the choice; this follows it in every tab.
 */
(() => {
  const KEY = "openrituals:theme";
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  // As set on this page (src/theme.ts), so a choice holds where storage is blocked.
  const choice = () => {
    const here = document.documentElement.dataset.theme;
    if (here) return here;
    try {
      return localStorage.getItem(KEY) || "system";
    } catch {
      return "system";
    }
  };
  const apply = () => {
    const c = choice();
    const dark = c === "dark" || (c !== "light" && system.matches);
    document.documentElement.classList.toggle("dark", dark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#0f1216" : "#2557d6");
  };
  apply();
  system.addEventListener("change", apply);
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    // Another tab chose: that choice wins over this page's.
    delete document.documentElement.dataset.theme;
    apply();
  });
})();
