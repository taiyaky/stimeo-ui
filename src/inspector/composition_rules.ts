import type { CompositionRules, EventConflictRules } from "./types";

/**
 * Hand-written **composition rules** (Inspector stage 3).
 *
 * Multi-controller compositions carry value-alignment contracts that no
 * single-controller rule can express: the correct value of one controller
 * depends on a value of its host. Each rule below encodes one such contract as
 * a machine check, so dropping or misaligning the value fails `stimeo check`
 * instead of silently breaking keyboard interaction at runtime.
 *
 * Rules fire only when the companion controller is actually co-located —
 * composing at all stays the author's choice. Effective values are compared
 * (authored attribute, or the declared default when absent); the `default`
 * fields duplicate the controllers' `static values` defaults, and a manifest
 * test guards them against drift.
 */
export const compositionRules: CompositionRules = {
  // Sortable's keyboard contract hangs on two axis alignments. Both
  // companions default to a value that does NOT match sortable's default
  // `vertical` axis (roving) or can be authored off axis (pointer-drag), and a
  // mismatch is a *silent* failure: Tab still lands on the handles, but the
  // arrow keys do nothing.
  "stimeo--sortable": [
    // roving orientation ⇔ sort axis. roving defaults to `horizontal`, so a
    // vertical list (sortable's default) must author `vertical` (or `both`) —
    // omitted, ↑/↓ stop moving focus between handles.
    {
      target: "list",
      fallbackToScope: true,
      coController: "stimeo--roving",
      when: { value: "orientation", type: "string", equals: ["vertical"], default: "vertical" },
      require: { value: "orientation", oneOf: ["vertical", "both"], default: "horizontal" },
      suggestion:
        'Set data-stimeo--roving-orientation-value="vertical" on the list so Up/Down move focus between handles (roving defaults to "horizontal").',
    },
    {
      target: "list",
      fallbackToScope: true,
      coController: "stimeo--roving",
      when: {
        value: "orientation",
        type: "string",
        equals: ["horizontal"],
        default: "vertical",
      },
      require: { value: "orientation", oneOf: ["horizontal", "both"], default: "horizontal" },
      suggestion:
        'Set data-stimeo--roving-orientation-value="horizontal" on the list so Left/Right move focus between handles.',
    },
    // pointer-drag axis ⇔ sort axis. The `both` default is always safe; the
    // failure is an authored off-axis lock (`axis="x"` on a vertical list):
    // grabbed arrows on the sort axis are consumed but emit no move.
    {
      target: "item",
      coController: "stimeo--pointer-drag",
      when: { value: "orientation", type: "string", equals: ["vertical"], default: "vertical" },
      require: { value: "axis", oneOf: ["y", "both"], default: "both" },
      suggestion:
        'Set data-stimeo--pointer-drag-axis-value="y" on the item so grabbed Up/Down (and vertical drags) move it along the list.',
    },
    {
      target: "item",
      coController: "stimeo--pointer-drag",
      when: {
        value: "orientation",
        type: "string",
        equals: ["horizontal"],
        default: "vertical",
      },
      require: { value: "axis", oneOf: ["x", "both"], default: "both" },
      suggestion:
        'Set data-stimeo--pointer-drag-axis-value="x" on the item so grabbed Left/Right (and horizontal drags) move it along the list.',
    },
  ],
};

/**
 * Hand-written **event-conflict rules** (Inspector stage 3).
 *
 * Two parts can be wired correctly on their own and still undo each other: the event
 * of one arrives while the user is pressing a control the action it runs takes away.
 * The rule sits with the part that dispatches the event, whose Values decide when it
 * comes.
 */
export const eventConflictRules: EventConflictRules = {
  // Idle reports `active` on the first event of a press, before the `click` the press
  // ends with. A dialog closed there hands focus back, and the rest of the press lands on
  // whatever holds focus or lies under the finger. With `resumeOnActivity` off, `active`
  // comes from `resume` alone, which a finished press runs.
  "stimeo--idle": [
    {
      event: "active",
      runs: {
        "stimeo--alert-dialog": ["cancel", "confirm"],
        "stimeo--command-palette": ["close"],
        "stimeo--confirm": ["cancel", "confirm"],
        "stimeo--dialog": ["close"],
        "stimeo--drawer": ["close"],
        "stimeo--sidebar": ["close"],
      },
      when: { value: "resumeOnActivity", type: "boolean", equals: ["true"], default: "true" },
      whenListed: { value: "events", anyOf: ["keydown", "mousedown", "touchstart", "pointerdown"] },
      // A press that comes from inside a notice is not activity.
      exceptInside: ["prompt", "idle"],
      suggestion:
        'A press inside the dialog is activity from its first event on, so the dialog closes before the press completes. Set data-stimeo--idle-resume-on-activity-value="false" and wire what the dialog dispatches when it is answered to resume (for example, stimeo--alert-dialog:cancel->stimeo--idle#resume:self).',
    },
  ],
};
