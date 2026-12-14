import type { ForbiddenAriaRules } from "./types";

/**
 * Hand-written **forbidden-attribute rules** (Inspector stage 3).
 *
 * These rules warn when an authored attribute may be stale given the element's
 * contents. Only the application knows whether more content is still loading.
 */
export const forbiddenAriaRules: ForbiddenAriaRules = {
  // A menu can have items while more are loading. Its busy state belongs to
  // the application, which can clear it when the update finishes.
  "stimeo--menubar": [
    {
      target: "menu",
      attrs: ["aria-busy"],
      values: ["true"],
      whenContains: { target: "item", min: 1 },
      suggestion:
        "If the menu has finished loading, remove aria-busy. Keep it while more items are being added.",
    },
  ],
};
