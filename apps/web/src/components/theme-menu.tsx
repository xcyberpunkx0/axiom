"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { type MouseEvent, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { reducedMotion } from "@/lib/motion";
import { DARK_QUERY, KEY, type Theme } from "@/lib/theme";

function read(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    // Storage can be blocked; the OS setting still applies.
    return "system";
  }
}

function apply() {
  const theme = read();
  const dark = theme === "dark" || (theme === "system" && matchMedia(DARK_QUERY).matches);
  document.documentElement.classList.toggle("dark", dark);
}

// ponytail: same-tab only; another open tab picks the change up on its next load.
const listeners = new Set<() => void>();

export function setTheme(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // Blocked storage: the choice lasts for this page only.
  }
  apply();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The stored choice. The server renders "system"; the client corrects it after hydration. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, read, () => "system");
}

const OPTIONS = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
] as const;

/** System, Light and Dark as radio items, for use inside any dropdown menu. */
export function ThemeItems() {
  const theme = useTheme();
  return (
    <>
      <DropdownMenuLabel>Theme</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={theme}
        onValueChange={(value) => {
          const option = OPTIONS.find((o) => o.value === value);
          if (option) setTheme(option.value);
        }}
      >
        {OPTIONS.map(({ value, label, Icon }) => (
          <DropdownMenuRadioItem key={value} value={value}>
            <Icon aria-hidden />
            {label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

function isDark() {
  return document.documentElement.classList.contains("dark");
}

function subscribeDark(listener: () => void) {
  const media = matchMedia(DARK_QUERY);
  media.addEventListener("change", listener);
  const off = subscribe(listener);
  return () => {
    media.removeEventListener("change", listener);
    off();
  };
}

/** One click flips Light and Dark from whatever is showing now, revealing the new theme in a circle. */
export function ThemeToggle() {
  // The server renders "light"; both icons are in the DOM and switch by the `dark` class, so nothing flashes.
  const dark = useSyncExternalStore(subscribeDark, isDark, () => false);

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    const next = isDark() ? "light" : "dark";
    if (!document.startViewTransition || reducedMotion()) {
      setTheme(next);
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const transition = document.startViewTransition(() => setTheme(next));
    transition.ready
      .then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
          {
            duration: 450,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            pseudoElement: "::view-transition-new(root)",
          },
        );
      })
      // A skipped transition still applied the theme; there is just nothing to animate.
      .catch(() => {});
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="relative"
    >
      <Sun
        aria-hidden
        className="rotate-0 scale-100 transition-transform duration-250 dark:-rotate-90 dark:scale-0"
      />
      <Moon
        aria-hidden
        className="absolute rotate-90 scale-0 transition-transform duration-250 dark:rotate-0 dark:scale-100"
      />
    </Button>
  );
}
