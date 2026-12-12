"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import type { RefObject } from "react";

gsap.registerPlugin(useGSAP);

export const EASE = "power2.out";

/**
 * Runs `animate` inside useGSAP (reverted on unmount) and only when the visitor allows motion.
 * With reduced motion nothing runs, so everything is simply shown.
 */
export function useMotion(
  animate: () => void,
  config: { scope: RefObject<Element | null>; dependencies?: unknown[] },
) {
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", animate);
    return () => mm.revert();
  }, config);
}

/** Slide up 8px and fade in. Transform and opacity only. */
export function fadeUp(targets: gsap.TweenTarget, vars: gsap.TweenVars = {}) {
  return gsap.fromTo(
    targets,
    { autoAlpha: 0, y: 8 },
    { autoAlpha: 1, y: 0, duration: 0.3, ease: EASE, clearProps: "transform", ...vars },
  );
}
