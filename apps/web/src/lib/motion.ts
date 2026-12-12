"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Flip } from "gsap/Flip";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import type { RefObject } from "react";

gsap.registerPlugin(useGSAP, Flip, ScrollTrigger, SplitText);

export { Flip, gsap, ScrollTrigger, SplitText };

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Runs `animate` inside useGSAP, which reverts it on unmount. `reduce` is true when the
 * visitor prefers reduced motion; gsap.matchMedia re-runs `animate` if that changes.
 */
export function useMotion(
  animate: (reduce: boolean) => void,
  config: { scope: RefObject<Element | null>; dependencies?: unknown[] },
) {
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add(
      {
        motion: "(prefers-reduced-motion: no-preference)",
        reduce: "(prefers-reduced-motion: reduce)",
      },
      (context) => animate(Boolean(context.conditions?.reduce)),
    );
    return () => mm.revert();
  }, config);
}

/**
 * Fade in, rising `rise` px (16 by default) with a 60ms stagger. With reduced motion: opacity only, 150ms, together.
 * Opacity (not visibility) so the content stays in the accessibility tree while it fades.
 */
export function enter(
  targets: gsap.TweenTarget,
  reduce: boolean,
  vars: gsap.TweenVars = {},
  rise = 16,
) {
  return gsap.fromTo(
    targets,
    { opacity: 0, y: reduce ? 0 : rise },
    {
      opacity: 1,
      y: 0,
      duration: reduce ? 0.15 : 0.4,
      ease: reduce ? "none" : "power3.out",
      stagger: reduce ? 0 : 0.06,
      clearProps: "transform",
      ...(reduce ? {} : vars),
    },
  );
}
