import type { ExpectedActionRule, HostSelector, StructureRules } from "./types";

/**
 * Candidate submit controls. Use a button when the idle and busy labels
 * are nested elements.
 */
const SUBMIT_CONTROL_HOSTS: readonly HostSelector[] = [
  { tag: "button" },
  { tag: "input", attr: "type", values: ["submit", "image"] },
];

/**
 * The rule for a dialog that only its `open` action opens. The `trigger` target is
 * where focus returns when the element focused before opening cannot take it; it runs
 * nothing, so the wiring is what the markup has to show.
 */
const expectsOpen = (identifier: string): ExpectedActionRule => ({
  action: "open",
  reveals: "dialog",
  suggestion: `Wire it to a button (data-action="click->${identifier}#open") or to an event on the scope element (data-action="cart:added@window->${identifier}#open"). When only a script opens the dialog, add data-stimeo-ignore="unwired-action" to the scope element.`,
});

/**
 * Hand-written **structure rules** (Inspector stage 2).
 *
 * Stimulus reflection (`static targets`) tells us which target *names* a
 * controller understands, but not which ones are structurally *required*. These
 * rules encode that knowledge: a target listed here must appear at least once
 * inside the controller's scope for the markup to be considered well-formed.
 *
 * Rules are intentionally conservative — only targets a controller genuinely
 * cannot function without are listed, so the check stays useful without being
 * noisy. Dynamically-generated targets (e.g. `toast` items rendered from a
 * `<template>`) are deliberately omitted.
 *
 * Controller and method names are validated against reflected `static actions`.
 * This table owns target structure, required action bindings, and completion wiring.
 */
export const structureRules: StructureRules = {
  // Each header may carry a pair of labels that swap with its own `aria-expanded`,
  // so the halves are paired per header rather than across the whole accordion.
  "stimeo--accordion": {
    requiredTargets: ["trigger", "panel"],
    conditionalTargets: [
      {
        whenPresent: "expandedLabel",
        require: ["collapsedLabel"],
        requireSameTargetHost: "trigger",
        suggestion:
          'Add the "collapsedLabel" half inside the same header as the "expandedLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
      {
        whenPresent: "collapsedLabel",
        require: ["expandedLabel"],
        requireSameTargetHost: "trigger",
        suggestion:
          'Add the "expandedLabel" half inside the same header as the "collapsedLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
    ],
  },
  // `trigger` is intentionally not required: an event can open the dialog with no
  // trigger, so only `dialog` is structurally required.
  "stimeo--alert-dialog": {
    requiredTargets: ["dialog"],
    expectedActions: [expectsOpen("stimeo--alert-dialog")],
  },
  // Opt-in positioning controller: both the reference and the positioned element
  // are structurally required (it positions `floating` against `anchor`).
  "stimeo--anchored": { requiredTargets: ["anchor", "floating"] },
  // No required targets: absent polite/assertive regions are generated at runtime.
  "stimeo--announcer": {},
  "stimeo--aspect-ratio": {},
  // No required targets: the controller element is the form unless `form` is given.
  "stimeo--auto-submit": {},
  // No required targets: fallback-only and empty avatars are valid, while image
  // and fallback can each be supplied independently.
  "stimeo--avatar": {},
  "stimeo--breadcrumb": {
    requiredTargets: ["list"],
    // The trail stays expanded if the ellipsis or its trigger is missing.
    // Report the missing target when the author has marked items as collapsible.
    conditionalTargets: [
      {
        whenPresent: "collapsible",
        require: ["ellipsis", "trigger"],
        suggestion:
          'Add the disclosure an author-marked "collapsible" needs: an "ellipsis" item and a "trigger" button inside it. Without both, the trail never collapses.',
      },
    ],
  },
  "stimeo--bulk-select": { requiredTargets: ["item", "bar"] },
  "stimeo--calendar": { requiredTargets: ["grid"] },
  // Only the slides are structural: the APG pattern covers both the tabbed
  // spelling and a plain previous/next one, and the controller restores the
  // visible slide from the slides themselves, so pickers are a choice rather
  // than a prerequisite. A one-way stepper is not a choice, though — an author
  // who wires one direction meant both.
  "stimeo--carousel": {
    requiredTargets: ["slide"],
    conditionalTargets: [
      {
        whenPresent: "onLabel",
        require: ["offLabel"],
        requireSameTargetHost: "playToggle",
        suggestion:
          'Add the "offLabel" half inside the same play toggle as the "onLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
      {
        whenPresent: "offLabel",
        require: ["onLabel"],
        requireSameTargetHost: "playToggle",
        suggestion:
          'Add the "onLabel" half inside the same play toggle as the "offLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
      {
        whenPresent: "prev",
        require: ["next"],
        suggestion:
          'Add the "next" button that pairs with "prev" — a carousel the reader can only step backwards through cannot reach the slides ahead of it.',
      },
      {
        whenPresent: "next",
        require: ["prev"],
        suggestion:
          'Add the "prev" button that pairs with "next" — a carousel the reader can only step forwards through cannot return to a slide they passed.',
      },
    ],
  },
  // No required targets: works on a bare <textarea>/<input> (no `input` target), and
  // the count display (`output`) is optional.
  "stimeo--character-counter": {},
  // No required targets: parent-only and child-only groups are both supported,
  // and an empty root degrades to the explicit `none` aggregate.
  "stimeo--checkbox": {},
  "stimeo--clipboard": { requiredTargets: ["button"] },
  // The trigger may carry a pair of labels that swap with `aria-expanded`.
  "stimeo--collapsible": {
    requiredTargets: ["trigger", "content"],
    conditionalTargets: [
      {
        whenPresent: "expandedLabel",
        require: ["collapsedLabel"],
        requireSameTargetHost: "trigger",
        suggestion:
          'Add the "collapsedLabel" half inside the same trigger as the "expandedLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
      {
        whenPresent: "collapsedLabel",
        require: ["expandedLabel"],
        requireSameTargetHost: "trigger",
        suggestion:
          'Add the "expandedLabel" half inside the same trigger as the "collapsedLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
    ],
  },
  "stimeo--color-picker": { requiredTargets: ["slider"] },
  "stimeo--combobox": { requiredTargets: ["input", "list"] },
  "stimeo--command-palette": { requiredTargets: ["dialog", "input", "list"] },
  "stimeo--conditional-fields": { requiredTargets: ["trigger", "region"] },
  "stimeo--confirm": { requiredTargets: ["dialog"] },
  "stimeo--context-menu": { requiredTargets: ["region", "menu", "item"] },
  // No targets: the controller animates the authored text on its own element.
  "stimeo--count-up": {},
  // No required targets: every time slot and the completion status are optional.
  "stimeo--countdown": {},
  "stimeo--currency-input": { requiredTargets: ["display", "field"] },
  "stimeo--data-grid": { requiredTargets: ["columnHeader", "row", "cell"] },
  "stimeo--date-range-picker": { requiredTargets: ["grid", "cell"] },
  // `trigger` is intentionally not required, as for `stimeo--alert-dialog`.
  "stimeo--dialog": {
    requiredTargets: ["dialog"],
    expectedActions: [expectsOpen("stimeo--dialog")],
  },
  "stimeo--direct-upload": { requiredTargets: ["list", "row"] },
  // No required targets: the controller element is the form; it declares no targets.
  "stimeo--dirty-form": {},
  "stimeo--dismissible": {},
  // `trigger` is intentionally not required: the `open` value can open the drawer
  // on connect with no trigger, so only `panel` is structurally required.
  "stimeo--drawer": { requiredTargets: ["panel"] },
  "stimeo--dropdown": { requiredTargets: ["trigger", "menu"] },
  "stimeo--editable": { requiredTargets: ["display", "input"] },
  // Only `list` is required (the collection being observed); `empty` is an
  // optional placeholder the controller guards individually (`hasEmptyTarget`).
  // Placeholder-style targets stay optional repo-wide (cf. `stimeo--filter` below),
  // so requiring `empty` here would reject valid CSS-driven (`data-empty`) markup.
  "stimeo--empty-state": { requiredTargets: ["list"] },
  "stimeo--file-dropzone": {
    requiredTargets: ["input", "trigger"],
    templateRoots: [
      {
        template: "itemTemplate",
        rootTarget: "item",
        suggestion:
          'Make the preview item itself the one element the template holds, carrying the "item" ' +
          "target: the row is cloned on its own, so a wrapper around it — or a second element " +
          "beside it — is never rendered and no file is added.",
      },
    ],
    // The selected-file list is opt-in, and both halves are load-bearing: the
    // template supplies the item markup and the list is where it is appended.
    // Files are added to the selection only when both targets are available.
    conditionalTargets: [
      {
        whenPresent: "itemTemplate",
        require: ["list"],
        suggestion:
          'Add a "list" target for the rendered items — an "itemTemplate" with nowhere to append to renders nothing.',
      },
      {
        whenPresent: "list",
        require: ["itemTemplate"],
        suggestion:
          'Add an "itemTemplate" target — a "list" has no item markup to clone without it.',
      },
      {
        whenPresent: "itemTemplate",
        require: ["item", "name", "remove"],
        requireInside: true,
        suggestion:
          'Complete the item template: inside it, it needs an "item" root, a "name" element for the file name, and a "remove" button. Parts declared outside the template never reach the clone, so no file can render.',
      },
    ],
  },
  // Only `item` is required (the collection being filtered); `control`, `group`, and
  // `empty` are optional conveniences the controller guards individually.
  "stimeo--filter": { requiredTargets: ["item"] },
  // Only `region` is required; `message` targets may be absent (no flash to show).
  "stimeo--flash": { requiredTargets: ["region"] },
  // No required targets: `initial` is optional (defaults to the first focusable).
  "stimeo--focus": {},
  "stimeo--form-field": { requiredTargets: ["control"] },
  // No required targets: it validates the form's native controls and routes
  // messages through `stimeo--form-field` outlets, declaring no targets of its own.
  "stimeo--form-validation": {},
  // No required targets: content / skeleton / overlay are all optional; the frame
  // element drives the loading state from its own Turbo fetch events.
  "stimeo--frame-loading": {},
  // No targets: highlights the element itself, or (observe) its added children.
  "stimeo--highlight": {},
  "stimeo--hover-card": { requiredTargets: ["trigger", "card"] },
  // No required targets: the `prompt` / `idle` notice regions and `fallback` are optional;
  // the controller element is the root and watches document-level activity.
  "stimeo--idle": {
    expectedActions: [
      {
        action: "resume",
        whenButtonIn: ["prompt", "idle"],
        suggestion:
          'A press inside the notice is not activity, so it leaves the notice standing. Wire the button that answers it (data-action="click->stimeo--idle#resume"). When the button does something else, add data-stimeo-ignore="unwired-action" to it.',
      },
    ],
  },
  // No required targets: the hidden `unmask` field is optional.
  "stimeo--input-mask": {},
  // No required targets: the controller observes its own element.
  "stimeo--intersection": {},
  // No targets: the controller element is the <turbo-frame> it lazy-loads.
  "stimeo--lazy-frame": {},
  "stimeo--listbox": { requiredTargets: ["trigger", "list", "option"] },
  // Opt-in cable controller. No required targets: without `value` the element
  // itself displays the count.
  "stimeo--live-counter": {},
  // No targets: formats the controller element (the <time>) itself from `datetime`.
  "stimeo--local-time": {},
  "stimeo--masonry": { requiredTargets: ["item"] },
  "stimeo--menu": { requiredTargets: ["trigger", "menu"] },
  // `item` is deliberately not required: a menu the consumer fills
  // asynchronously is supported markup, and requiring the target scope-wide
  // would reject the very markup the empty-menu `aria-busy` requirement accepts.
  // Emptiness is judged per menu by that rule instead, which is also the
  // sharper check — a scope-level presence test stays silent as soon as any one
  // menu has items.
  "stimeo--menubar": { requiredTargets: ["top", "menu"] },
  // No required targets: value/ARIA/state live on the controller element.
  "stimeo--meter": {},
  // Chips display the selection here rather than holding it, so a field without
  // `tagTemplate` renders none and still selects. Declaring the template is what
  // makes its parts mandatory: the label and the localized remove name are
  // author-owned, and a selection whose chip cannot be built commits nothing.
  "stimeo--multi-select": {
    requiredTargets: ["input", "list", "tags"],
    templateRoots: [
      {
        template: "tagTemplate",
        rootTarget: "tag",
        suggestion:
          'Make the chip itself the one element the template holds, carrying the "tag" target: the row is cloned on its own, so a wrapper around it — or a second element beside it — is never rendered and no selection can commit.',
      },
    ],
    conditionalTargets: [
      {
        whenPresent: "tagTemplate",
        require: ["tag", "label", "remove"],
        requireInside: true,
        suggestion:
          'Complete the chip template: inside it, it needs a "tag" root, a "label" element for the option text, and a "remove" button. Parts declared outside the template never reach the clone, so no selection can commit.',
      },
    ],
  },
  "stimeo--navigation-menu": { requiredTargets: ["trigger", "panel"] },
  // The row is the one element the template holds: the renumbered markup is
  // inserted as it stands, and a removal takes back exactly that element.
  "stimeo--nested-form": {
    requiredTargets: ["list", "template"],
    templateRoots: [
      {
        template: "template",
        suggestion:
          "Write exactly one element inside the template — the row. Anything beside it is " +
          "rolled back, so the row is never added.",
      },
    ],
  },
  // No required targets: offline and online announcement channels are optional.
  "stimeo--network-status": {},
  "stimeo--number-input": { requiredTargets: ["input"] },
  // No required targets: show/hide are both optional (the data-optimistic hook
  // and commit/rollback events work alone).
  "stimeo--optimistic": {},
  "stimeo--otp": { requiredTargets: ["field"] },
  "stimeo--overflow-indicator": { requiredTargets: ["viewport"] },
  "stimeo--overflow-menu": { requiredTargets: ["items", "more"] },
  // No required targets: a prev/next-only pager (no numbered page buttons) is a
  // supported configuration, so requiring `page` would reject valid markup.
  // Boundary buttons stay optional too (either one alone works).
  "stimeo--pagination": {},
  // The toggle may carry a pair of decorations that swap with `aria-pressed`. The
  // accessible name stays the same in both states, so the pair is what changes.
  "stimeo--password-reveal": {
    requiredTargets: ["input", "toggle"],
    conditionalTargets: [
      {
        whenPresent: "onLabel",
        require: ["offLabel"],
        requireSameTargetHost: "toggle",
        suggestion:
          'Add the "offLabel" half inside the same toggle button as the "onLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
      {
        whenPresent: "offLabel",
        require: ["onLabel"],
        requireSameTargetHost: "toggle",
        suggestion:
          'Add the "onLabel" half inside the same toggle button as the "offLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
    ],
  },
  // `label` is optional (a plain visible readout); the input + meter are core.
  "stimeo--password-strength": { requiredTargets: ["input", "meter"] },
  // No required targets: `field` is optional (defaults to the form's named controls).
  "stimeo--persist": {},
  // No required targets: without a `handle`, the element itself is the drag handle.
  "stimeo--pointer-drag": {},
  "stimeo--popover": { requiredTargets: ["trigger", "panel"] },
  // No required targets: `content` is optional (defaults to the controller element).
  "stimeo--portal": {},
  // Opt-in cable controller. No required targets: the data-present hooks and the
  // join/leave/change events work without any roster rendering (count/list/template
  // are all optional presentation channels).
  "stimeo--presence": {},
  // No targets: guards the controller element itself based on the global preview state.
  "stimeo--preview-guard": {},
  // No required targets: value/ARIA/state live on the controller element.
  "stimeo--progress": {},
  "stimeo--radio-group": { requiredTargets: ["radio"] },
  "stimeo--range-slider": { requiredTargets: ["track", "startThumb", "endThumb"] },
  "stimeo--rating": { requiredTargets: ["symbol"] },
  // No targets: progress is measured and published from the controller element.
  "stimeo--reading-progress": {},
  // The toggle may carry a pair of labels that swap with `aria-expanded`; the
  // controller owns `hidden` on them, so both halves belong inside the trigger.
  "stimeo--read-more": {
    requiredTargets: ["content", "trigger"],
    conditionalTargets: [
      {
        whenPresent: "expandedLabel",
        require: ["collapsedLabel"],
        requireSameTargetHost: "trigger",
        suggestion:
          'Add the "collapsedLabel" half inside the same trigger as the "expandedLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
      {
        whenPresent: "collapsedLabel",
        require: ["expandedLabel"],
        requireSameTargetHost: "trigger",
        suggestion:
          'Add the "expandedLabel" half inside the same trigger as the "collapsedLabel" one, or drop both: the controller swaps a pair, so a half on its own never swaps and shows the same thing in both states.',
      },
    ],
  },
  // No targets: the controller formats its own <time> element.
  "stimeo--relative-time": {},
  // No required targets: it scans for `data-reset-*` directives within scope.
  "stimeo--reset-on-restore": {},
  "stimeo--resizable": { requiredTargets: ["primary", "secondary", "separator"] },
  "stimeo--roving": { requiredTargets: ["item"] },
  "stimeo--scroll-area": { requiredTargets: ["viewport"] },
  // No targets: the controller persists its own scroll offsets.
  "stimeo--scroll-restore": {},
  "stimeo--scroll-visibility": { requiredTargets: ["element"] },
  "stimeo--scrollspy": { requiredTargets: ["link"] },
  "stimeo--separator": {
    requiredActions: [
      {
        target: "",
        action: "onKeydown",
        eventTypes: ["keydown"],
        when: { value: "focusable", type: "boolean", equals: ["true"], default: "false" },
        suggestion:
          'Add data-action="keydown->stimeo--separator#onKeydown" to the separator element.',
      },
    ],
  },
  // Only `panel` is required; trigger and backdrop are optional guarded channels.
  "stimeo--sidebar": { requiredTargets: ["panel"] },
  // No required targets: placeholder and content are independently optional.
  "stimeo--skeleton": {},
  "stimeo--slider": { requiredTargets: ["track", "thumb"] },
  // No required targets: the controller element is the header itself.
  "stimeo--smart-sticky-header": {},
  // `list` is optional (the controller element is the fallback container); the
  // items are what a reorderable list genuinely cannot exist without.
  "stimeo--sortable": { requiredTargets: ["item"] },
  // No required targets: indicator, region, and message are independently optional.
  "stimeo--spinner": {},
  "stimeo--step-indicator": { requiredTargets: ["step"] },
  "stimeo--stepper": { requiredTargets: ["step"] },
  // No required targets: `content` is optional (defaults to the scroll container).
  "stimeo--stick-to-bottom": {},
  "stimeo--sticky-observer": { requiredTargets: ["sentinel", "element"] },
  // Native submit controls are discovered through the form. Structured labels
  // are optional, but declaring either state requires its counterpart *in the
  // same submit control*: the swap is resolved per button, so halves split
  // across two buttons leave both with an incomplete pair and neither swaps.
  "stimeo--submit-once": {
    conditionalTargets: [
      {
        whenPresent: "idle",
        require: ["busy"],
        requireSameHost: SUBMIT_CONTROL_HOSTS,
        hostLabel: "submit control",
        suggestion:
          'Add a "busy" target inside the same submit button, or remove the "idle" target and use busyLabel for a plain-text button.',
      },
      {
        whenPresent: "busy",
        require: ["idle"],
        requireSameHost: SUBMIT_CONTROL_HOSTS,
        hostLabel: "submit control",
        suggestion:
          'Add an "idle" target inside the same submit button, or remove the "busy" target and use busyLabel for a plain-text button.',
      },
    ],
    // Turbo completes its own submissions, so this only fires for the wiring
    // that declares a non-Turbo async flow. Nothing else in the page can end
    // that session, and a control that never re-enables reads as a dead form.
    actionCompletion: [
      {
        opens: "start",
        whenTriggeredBy: ["submit"],
        closedBy: ["finish", "cancel"],
        escapeValue: "timeout",
        suggestion:
          'Wire "finish" when the request settles and "cancel" when it never ran, or set a non-zero timeout Value. On a Turbo form drop the "start" action entirely — Turbo\'s own events already drive it.',
      },
    ],
  },
  "stimeo--switch": {},
  "stimeo--tabs": { requiredTargets: ["tab", "panel", "list"] },
  // Free-input commit has the same all-or-nothing template contract as multi-select.
  "stimeo--tags-input": {
    requiredTargets: ["input", "tags", "tagTemplate"],
    templateRoots: [
      {
        template: "tagTemplate",
        rootTarget: "tag",
        suggestion:
          'Make the chip itself the one element the template holds, carrying the "tag" target: the row is cloned on its own, so a wrapper around it — or a second element beside it — is never rendered and no tag can commit.',
      },
    ],
    conditionalTargets: [
      {
        whenPresent: "tagTemplate",
        require: ["tag", "label", "remove"],
        requireInside: true,
        suggestion:
          'Complete the chip template: inside it, it needs a "tag" root, a "label" element for the entered text, and a "remove" button. Parts declared outside the template never reach the clone, so no tag can commit.',
      },
    ],
  },
  // No required targets: the controller element is the <textarea>; it declares no targets.
  "stimeo--textarea-autosize": {},
  // No required targets: the 2-value single-button contract has no `option` targets.
  "stimeo--theme": {},
  // The form field is optional; segment spinbuttons are the widget itself.
  "stimeo--time-picker": { requiredTargets: ["segment"] },
  // A toast is cloned on its own from the template's one element, so an "item"
  // sitting beside that element — or wrapped by it — is never shown.
  "stimeo--toast": {
    requiredTargets: ["list"],
    templateRoots: [
      {
        template: "template",
        rootTarget: "item",
        suggestion:
          'Make the toast itself the one element the template holds, carrying the "item" ' +
          "target. Anything beside it is never cloned, so no toast appears.",
      },
    ],
  },
  "stimeo--toggle-group": { requiredTargets: ["item"] },
  "stimeo--toolbar": { requiredTargets: ["control"] },
  "stimeo--tooltip": { requiredTargets: ["trigger", "content"] },
  // No targets: stages enter/leave classes on the controller element itself.
  "stimeo--transition": {},
  "stimeo--tree-view": { requiredTargets: ["item"] },
  // Opt-in cable controller. No required targets: the input listener is delegated
  // on the element (any descendant input works) and the visible status slot is optional.
  "stimeo--typing-indicator": {},
};
