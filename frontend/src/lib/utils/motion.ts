/** Whether the reader asked for less motion: animations then jump straight to their end. */
export const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;
