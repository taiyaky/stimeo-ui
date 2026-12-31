import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { isTabStop, sequentialTabStops, type TabStopElement } from "../utils/focus_candidate";
import { FocusedPart } from "../utils/focused_part";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { ListenerSet } from "../utils/listener_set";
import { focusInPlace } from "../utils/morph_focus";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { TabindexLoan } from "../utils/tabindex_loan";
import { targetSelector } from "../utils/target_selector";

/** Target name of the per-row remove buttons. */
const REMOVE_PART = "remove";

/** How a row the user added or removed hands on the focus: the page scrolls to where it goes. */
const focusInView = (stop: TabStopElement): void => stop.focus();

/**
 * `_destroy` values counted as destroyed: the `"1"` this controller writes and `"true"`.
 * The flag value is the destruction truth source.
 */
const DESTROYED_VALUES = new Set(["1", "true"]);

/**
 * Headless **nested / dynamic fields** for Rails `fields_for` +
 * `accepts_nested_attributes_for` (no dedicated APG pattern — form editing).
 * Clone a `<template>` row, renumber its index, and remove rows by flagging
 * `_destroy` (persisted) or dropping them from the DOM (unsaved).
 *
 * Markup contract (identifier: `stimeo--nested-form`):
 *   <div data-controller="stimeo--nested-form" data-stimeo--nested-form-min-value="1">
 *     <div data-stimeo--nested-form-target="list">
 *       <!-- existing rows; a persisted row carries a _destroy flag + remove button -->
 *     </div>
 *     <template data-stimeo--nested-form-target="template">
 *       <fieldset>
 *         <input name="order[items_attributes][__INDEX__][name]">
 *         <button type="button" data-stimeo--nested-form-target="remove">Remove</button>
 *       </fieldset>
 *     </template>
 *     <button type="button" data-stimeo--nested-form-target="add"
 *             data-action="click->stimeo--nested-form#add">Add</button>
 *   </div>
 *
 * Values: `min` / `max` bound the effective row count (`max` `0` = unlimited;
 * both are followed at runtime), `indexPlaceholder` is the template token
 * replaced per row (default `__INDEX__`), and `announce` + `countMessage` (a
 * `{count}` template) opt into the announcer bridge.
 *
 * `add` dispatches `{ index, element }`; `remove` dispatches `{ element, persisted }`;
 * `reconcile` dispatches `{ count, atMin, atMax }` when a change the controller did
 * not perform itself — rows appended or removed by Turbo Streams / a morph, or a
 * runtime `min` / `max` change — moves the published state.
 *
 * @remarks
 * Behavior only — server-side `accepts_nested_attributes_for`, per-field
 * validation, and reordering are out of scope. Row state lives **only** in the DOM
 * (inserted nodes + each `_destroy` hidden input); there is no module-scope index
 * counter, so the controller stays idempotent across Turbo swaps. A row counts as
 * destroyed when its own `_destroy` flag holds a truthy value — `hidden` is the
 * visual half the controller writes alongside the flag, so a consumer hiding rows
 * for other reasons does not affect the count. Rows and flags are form values: after
 * a Turbo morph they are the server's, so a row added since is gone and one removed
 * since is back, and focus in a row the morph takes out goes where a removal sends it.
 * Remove buttons and destroy flags
 * are resolved by **delegation scoped to their nearest nested-form root**, so
 * dynamically-added rows work without per-row `data-action` and one instance
 * nested inside another never acts on the inner instance's buttons or flags.
 * External row changes are observed on the list and reconciled once per mutation
 * batch. Adding a row moves focus to its first tab stop; removing returns focus to
 * the nearest surviving row's first tab stop, falling back to the add button and
 * finally to the root via a temporary `tabindex` (WCAG 2.2 2.4.3) — candidates
 * that cannot take focus (natively `disabled`, inside `fieldset[disabled]`, or not
 * rendered) are skipped. Count changes from the controller's own add / remove are
 * announced through the shared `stimeo--announcer` (WCAG 2.2 4.1.3) when
 * `announce` + `countMessage` are set; reconciliation stays silent to assistive
 * tech. The add button's `disabled` is managed only while `max` is set, and the
 * authored value is restored on teardown. Adding requires the `list` and
 * `template` targets and a template that produces exactly one root element.
 * The controller warns once per connection for missing targets or an invalid
 * template. Removal uses the existing list and works without a template. Clicking
 * remove on a row whose flag is already truthy only completes its hiding —
 * nothing effective changes, so no event and no announcement. The delegated
 * listener, the observer, and every lease are released on `disconnect()`.
 */
export class NestedFormController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  /** Selects any root of this controller; the nearest one owns an element. */
  get #rootSelector(): string {
    return `[data-controller~="${this.identifier}"]`;
  }

  /** Selects per-row remove buttons, in the namespace this controller is registered under. */
  get #removeSelector(): string {
    return targetSelector(this.identifier, REMOVE_PART);
  }

  static override targets = ["list", "template", "add", "remove", "destroyFlag"];
  static override values = {
    min: { type: Number, default: 0 },
    max: { type: Number, default: 0 },
    indexPlaceholder: { type: String, default: "__INDEX__" },
    announce: { type: Boolean, default: true },
    countMessage: { type: String, default: "" },
  };

  static valueConstraints = {
    min: NUMBER_BOUNDS.nonNegative,
    max: NUMBER_BOUNDS.nonNegative,
  } satisfies NumberValueConstraints<typeof NestedFormController.values>;
  static actions = ["add"] as const;
  static events = ["add", "remove", "reconcile"] as const;

  declare readonly listTargets: HTMLElement[];
  declare readonly templateTargets: HTMLTemplateElement[];
  declare readonly addTargets: HTMLButtonElement[];
  declare readonly destroyFlagTargets: HTMLInputElement[];

  declare minValue: number;
  declare maxValue: number;
  declare indexPlaceholderValue: string;
  declare announceValue: boolean;
  declare countMessageValue: string;

  /** Monotonic source for unique row indices; never a row-state counter. */
  #lastIndex = 0;

  #warnedMissing = false;
  #warnedTemplate = false;

  /** The state last written to the hooks; reconciliation reports only real moves. */
  #published: { count: number; atMin: boolean; atMax: boolean } | null = null;

  /** Watches the list for row changes the controller did not perform itself. */
  #observer: MutationObserver | null = null;

  readonly #reconcile = new MorphRenderWatcher(() => this.#reconcileNow(), { acrossMoves: true });
  /**
   * Restores the authored add-button `disabled` when a lease ends.
   *
   * @stimeoFollowsServer The rows are the server's after a morph. Where it took the row in focus,
   *   the focus can go to this button before the rows left are counted.
   */
  readonly #addDisabled = new AttributeLease<HTMLButtonElement>("disabled", this, {
    afterMorph: "server",
  });
  /** The list the rows are in, and the template they are made from. */
  readonly #lists = new HeldTarget(this, "list", () => this.listTargets);
  readonly #templates = new HeldTarget(this, "template", () => this.templateTargets);
  /** The add button, and the earlier ones still held. */
  readonly #adds = new HeldTarget(
    this,
    "add",
    () => this.addTargets,
    (add) => this.#addDisabled.return(add),
  );
  /** The hidden `_destroy` inputs, by which a row is told to be persisted. */
  readonly #destroyFlags = new HeldTargets(this, "destroyFlag", () => this.destroyFlagTargets);
  /** Makes the root a programmatic focus destination when no other candidate survives. */
  readonly #tabindex = new TabindexLoan("-1", this.identifier);

  /**
   * Delegated click handler for the per-row remove buttons (dynamic-safe). Only
   * buttons whose nearest nested-form root is this instance are acted on, so a
   * nested inner form's buttons never remove an outer row.
   */
  readonly #onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLElement>(this.#removeSelector);
    if (!button || this.#ownerOf(button) !== this.element) return;
    const row = this.#rowContaining(button);
    if (row) this.#removeRow(row);
  };

  /** Sends the focus of a row a morph took on to another one. */
  readonly #focusedRow = new FocusedPart(
    () => this.#effectiveRows,
    (at) => {
      if (!this.#focusRow(this.#effectiveRows, at, focusInPlace)) {
        this.#focusOutsideRows(focusInPlace);
      }
    },
  );

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  override connect(): void {
    this.#tabindex.reclaim(this.element);
    this.#warnedMissing = false;
    this.#warnedTemplate = false;
    this.#lists.connect();
    this.#templates.connect();
    this.#adds.connect();
    this.#destroyFlags.connect();
    this.#listeners.add(this.element, "click", this.#onClick);
    const isResuming = this.#reconcile.isResuming(this.element);
    this.#reconcile.observe(this.element);
    this.#focusedRow.observe(this.element);
    if (!this.#list || !this.#template) this.#warnMissing();
    // As a morph moves the form, the pass it resumes counts the rows and reports them.
    if (isResuming) return;
    this.#published = null;
    this.#refresh();
  }

  override disconnect(): void {
    this.#listeners.dispose();
    this.#focusedRow.disconnect();
    this.#observer?.disconnect();
    this.#observer = null;
    this.#reconcile.disconnect();
    this.#addDisabled.returnAll();
    this.#tabindex.returnAll();
  }

  /** Follows an arriving or swapped-in list: rebind to the primary, then reconcile. */
  listTargetConnected(): void {
    this.#rebindObserver();
    this.#reconcile.schedule();
  }

  /** Follows a departing list the same way — the primary may have changed. */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
    this.#rebindObserver();
    this.#reconcile.schedule();
  }

  /** Takes hold of the template a row is made from when it arrives. */
  templateTargetConnected(): void {
    this.#templates.resolve();
  }

  /** Lets go of a template that no longer resolves as the target. */
  templateTargetDisconnected(template: HTMLTemplateElement): void {
    this.#templates.depart(template);
  }

  /** Counts a row whose destroy flag arrived after it as what the flag says. */
  destroyFlagTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Lets go of a destroy flag that no longer resolves as the target. */
  destroyFlagTargetDisconnected(flag: HTMLInputElement): void {
    this.#destroyFlags.depart(flag);
    this.#reconcile.schedule();
  }

  /** The list that is first, or the current one while none resolves. */
  get #list(): HTMLElement | null {
    return this.#lists.resolve();
  }

  /** The template that is first, or the current one while none resolves. */
  get #template(): HTMLTemplateElement | null {
    return this.#templates.resolve();
  }

  /**
   * Points the observer at the current primary list. Re-deriving on every list
   * arrival and departure makes the binding independent of the order Stimulus
   * reports an overlapping swap in — a staggered swap (successor appended before
   * the old list leaves) ends observed and reconciled either way.
   */
  #rebindObserver(): void {
    this.#observer?.disconnect();
    this.#observer = null;
    const list = this.#list;
    if (!list) return;
    this.#observer = new MutationObserver(() => this.#reconcile.schedule());
    this.#observer.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["value"],
    });
  }

  /** Returns the lease with a departing add button; a new one re-arms on refresh. */
  addTargetDisconnected(target: HTMLButtonElement): void {
    this.#adds.depart(target);
    this.#reconcile.schedule();
  }

  addTargetConnected(): void {
    this.#adds.resolve();
    this.#reconcile.schedule();
  }

  /** Re-clamps when application code or a Turbo morph changes `min`. */
  minValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Re-clamps when application code or a Turbo morph changes `max`. */
  maxValueChanged(): void {
    this.#reconcile.schedule();
  }

  /**
   * Clones the template row, replaces the index placeholder with a unique value,
   * appends it, focuses its first tab stop, and announces the new count. No-ops at
   * `max`, when the required targets are missing (named on the console once per
   * connection), or when the template does not produce exactly one root element
   * (also named once; the insertion is rolled back so nothing accumulates).
   */
  add(): void {
    const list = this.#list;
    const template = this.#template;
    if (!list || !template) {
      this.#warnMissing();
      return;
    }
    if (this.#atMax) return;

    const index = this.#nextIndex();
    const markup = template.innerHTML.replaceAll(this.indexPlaceholderValue, String(index));
    const beforeNodes = list.childNodes.length;
    const beforeElements = list.childElementCount;
    list.insertAdjacentHTML("beforeend", markup);
    const added = (Array.from(list.children) as HTMLElement[]).slice(beforeElements);
    if (added.length !== 1) {
      // A row is exactly one element. Anything else — escaped text, nothing, or
      // several roots (which the max gate above cannot account for) — rolls back
      // so repeated clicks cannot accumulate garbage or overshoot the max.
      while (list.childNodes.length > beforeNodes) list.lastChild?.remove();
      this.#warnBadTemplate(added.length);
      return;
    }
    const row = added[0] as HTMLElement;
    // A template is authored across lines, so parsing its markup also yields the
    // whitespace around the row. Dropping it leaves the row as the whole unit the
    // removal takes back, and adds nothing to the list but the row.
    for (const node of Array.from(list.childNodes).slice(beforeNodes)) {
      if (node !== row) node.remove();
    }

    this.#refresh();
    sequentialTabStops(row)[0]?.focus();
    this.dispatch("add", { detail: { index, element: row } });
    this.#announce();
  }

  /**
   * Removes a row: a persisted row (one carrying its own `destroyFlag`) has the
   * flag set to `1` and is hidden so Rails destroys it on submit; an unsaved row
   * is dropped from the DOM. Returns focus to a surviving row. No-ops at `min`.
   */
  #removeRow(row: HTMLElement): void {
    const stays = () =>
      !row.isConnected || (!this.#destroyed(row) && this.#effectiveRows.length <= this.#safeMin);
    if (stays()) return;
    dismissWithin([row]);
    // Focus goes ahead of the row, whose removal would drop it to `body`. With no row to go to it
    // waits for the add button, which a full list has disabled until the row is gone.
    const isFocused = this.#focusRowBeside(row);
    // A listener of a modal closed there, or of that focus move, can remove rows, this one included.
    if (stays()) return;
    if (this.#destroyed(row)) {
      // An already-destroyed row left visible (a server re-render keeps the
      // flag but not the hiding): complete the visual half. The effective
      // state does not move, so no event, no announcement, and no min gate.
      row.hidden = true;
      if (!isFocused) this.#focusOutsideRows();
      return;
    }

    const flag = this.#destroyFlagOf(row);
    const persisted = flag !== undefined;
    if (flag) {
      flag.value = "1";
      row.hidden = true;
    } else {
      row.remove();
    }

    this.#refresh();
    if (!isFocused) this.#focusOutsideRows();
    this.dispatch("remove", { detail: { element: row, persisted } });
    this.#announce();
  }

  /** Focuses the row that stays nearest to `row`, following rows first; says whether one did. */
  #focusRowBeside(row: HTMLElement): boolean {
    const rows = this.#effectiveRows.filter((candidate) => candidate !== row);
    // With no row behind `row`, -1 stands for the last one: the slices read from the end then.
    const position = rows.findIndex(
      (candidate) =>
        (row.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    return this.#focusRow(rows, position);
  }

  /**
   * Focuses the first tab stop of the nearest of `rows` to `position` — following rows first,
   * then preceding ones — and says whether there was one.
   */
  #focusRow(
    rows: readonly HTMLElement[],
    position: number,
    focus: (stop: TabStopElement) => void = focusInView,
  ): boolean {
    const ordered = [...rows.slice(position), ...rows.slice(0, position).reverse()];
    for (const row of ordered) {
      const [stop] = sequentialTabStops(row);
      if (stop) {
        focus(stop);
        return true;
      }
    }
    return false;
  }

  /** Focuses the add button, or the root via a temporary `tabindex`. */
  #focusOutsideRows(focus: (stop: TabStopElement) => void = focusInView): void {
    const add = this.#adds.resolve();
    if (add && isTabStop(add)) {
      focus(add);
      return;
    }
    this.#tabindex.lend(this.element);
    focus(this.element);
  }

  /**
   * Recomputes the count and min/max hooks from the DOM and records them as published.
   *
   * @stimeoRenderRoot
   */
  #refresh(): void {
    if (!this.#list) return;
    const count = this.#effectiveRows.length;
    const atMin = count <= this.#safeMin;
    const atMax = this.#safeMax > 0 && count >= this.#safeMax;
    this.element.setAttribute("data-nested-count", String(count));
    this.#reflect("data-nested-at-max", atMax);
    this.#reflect("data-nested-at-min", atMin);
    this.#adds.show((add) => {
      // The button's disabled is controller state only while a max exists;
      // without one there is nothing to derive and the authored value stands.
      // Focus on it goes to the last row, as it does to the one the button has just added.
      if (this.#safeMax > 0) {
        const last = this.#effectiveRows.at(-1);
        const leave = () => retreatFocus(add, last ? sequentialTabStops(last) : []);
        this.#addDisabled.write(add, atMax ? "" : null, atMax ? leave : undefined);
      } else this.#addDisabled.return(add);
    });
    this.#published = { count, atMin, atMax };
  }

  /**
   * Applies row changes the controller did not perform itself (Turbo Streams,
   * morphs, runtime Value changes): refreshes the hooks and reports a moved
   * public state as `reconcile`. The controller's own operations refresh
   * synchronously first, so their observer echo arrives here as a no-move.
   */
  #reconcileNow(): void {
    const previous = this.#published;
    this.#refresh();
    const current = this.#published;
    if (!previous || !current) return;
    const moved =
      previous.count !== current.count ||
      previous.atMin !== current.atMin ||
      previous.atMax !== current.atMax;
    if (moved) this.dispatch("reconcile", { detail: { ...current } });
  }

  /**
   * Bridges the count change to the shared announcer when configured.
   *
   * @stimeoRuntimeOnly `announce` and `countMessage` word the one announcement of this change.
   */
  #announce(): void {
    if (!this.announceValue || this.countMessageValue === "") return;
    announce(fillTemplate(this.countMessageValue, { count: this.#effectiveRows.length }));
  }

  /** Sets `attribute` to `"true"` when `on`, else removes it. */
  #reflect(attribute: string, on: boolean): void {
    if (on) this.element.setAttribute(attribute, "true");
    else this.element.removeAttribute(attribute);
  }

  /** Names the missing required target(s) once per connection. */
  #warnMissing(): void {
    if (this.#warnedMissing) return;
    this.#warnedMissing = true;
    const missing = [
      this.#list ? null : 'a "list" target',
      this.#template ? null : 'a "template" target',
    ]
      .filter((part): part is string => part !== null)
      .join(" and ");
    console.warn(
      `Stimeo UI: "${this.identifier}" cannot manage rows because its markup lacks ${missing}.`,
    );
  }

  /** Names a template that does not produce exactly one element, once per connection. */
  #warnBadTemplate(produced: number): void {
    if (this.#warnedTemplate) return;
    this.#warnedTemplate = true;
    const reason = produced === 0 ? "produces no element" : "must produce exactly one root element";
    console.warn(`Stimeo UI: "${this.identifier}" added no row because its template ${reason}.`);
  }

  /** A strictly-increasing unique index (collision-free even on rapid adds). */
  #nextIndex(): number {
    const index = Math.max(Date.now(), this.#lastIndex + 1);
    this.#lastIndex = index;
    return index;
  }

  get #atMax(): boolean {
    return this.#safeMax > 0 && this.#effectiveRows.length >= this.#safeMax;
  }

  /**
   * Direct child rows of the list whose own destroy flag is not set; none without a list.
   */
  get #effectiveRows(): HTMLElement[] {
    const flags = this.#destroyFlags.all;
    return (Array.from(this.#list?.children ?? []) as HTMLElement[]).filter(
      (row) => !this.#destroyed(row, flags),
    );
  }

  /** Whether `row` is flagged for destruction; the flag value is the truth source. */
  #destroyed(row: HTMLElement, flags = this.#destroyFlags.all): boolean {
    const flag = this.#destroyFlagOf(row, flags);
    return flag !== undefined && DESTROYED_VALUES.has(flag.value);
  }

  /** The row's own destroy flag among `flags`, which leave out those of a nested inner form. */
  #destroyFlagOf(row: HTMLElement, flags = this.#destroyFlags.all): HTMLInputElement | undefined {
    return flags.find((flag) => row.contains(flag));
  }

  /** The nearest nested-form root that owns `el`. */
  #ownerOf(el: Element): Element | null {
    return el.closest(this.#rootSelector);
  }

  /** The nearest ancestor of `el` that is a direct child of the list, else null. */
  #rowContaining(el: Element): HTMLElement | null {
    const list = this.#list;
    if (!list) return null;
    let node: Element | null = el;
    while (node && node.parentElement !== list) {
      node = node.parentElement;
    }
    return node as HTMLElement | null;
  }
  /** Current `min` declaration resolved against its numeric contract. */
  get #safeMin(): number {
    return this.#numbers.read(
      this,
      "min",
      this.minValue,
      NestedFormController.values.min.default,
      NestedFormController.valueConstraints.min,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      NestedFormController.values.max.default,
      NestedFormController.valueConstraints.max,
    );
  }
}
