import { cn } from "cn";

/** Axiom's mark: an apex resting on a point, the claim and the passage that holds it up. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn("size-6 shrink-0 text-foreground", className)}
    >
      <rect width="24" height="24" rx="7" fill="currentColor" />
      <path
        d="M7.5 16.5 12 7l4.5 9.5"
        fill="none"
        stroke="var(--background)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="14.2" r="1.35" fill="var(--primary-foreground)" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <LogoMark />
      Axiom
    </span>
  );
}
