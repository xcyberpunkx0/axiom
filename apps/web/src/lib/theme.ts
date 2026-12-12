export type Theme = "system" | "light" | "dark";

export const KEY = "theme";
export const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Inlined in <head> so the stored choice applies before the first paint (no flash of the other
 * theme), and so "system" keeps following the OS. Mirrors apply() in theme-menu.tsx; keep the two in step.
 */
export const THEME_SCRIPT = `(function(){var m=matchMedia("${DARK_QUERY}");function a(){var s=null;try{s=localStorage.getItem("${KEY}")}catch(e){}document.documentElement.classList.toggle("dark",s==="dark"||(s!=="light"&&m.matches))}a();m.addEventListener("change",a)})()`;
