import { Controller } from "@hotwired/stimulus";
import { FormResetWatcher } from "../utils/form_reset_watcher";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";

/** Aggregate selection state of a parent/child checkbox group. */
type CheckboxState = "all" | "partial" | "none";

/**
 * Headless, accessible checkbox behavior (including the tri-state / parent-child
 * "select all" pattern).
 *
 * Markup contract (identifier: `stimeo--checkbox`):
 *   <fieldset data-controller="stimeo--checkbox" role="group" aria-labelledby="all-label">
 *     <label id="all-label">
 *       <input type="checkbox" data-stimeo--checkbox-target="parent"
 *              data-action="change->stimeo--checkbox#onParentChange" /> Select all
 *     </label>
 *     <label><input type="checkbox" data-stimeo--checkbox-target="child"
 *              data-action="change->stimeo--checkbox#onChildChange" /> Item A</label>
 *     <!-- more children -->
 *   </fieldset>
 *
 * Implements the WAI-ARIA APG **Checkbox** pattern. Native `<input type="checkbox">`
 * is used throughout (so Space toggle, focus order, and `mixed` exposure are the
 * browser's); the controller adds what HTML cannot express: the parent's
 * `indeterminate` property (announced as `mixed`) derived from its children, and
 * the cascade from a parent toggle to its children.
 *
 * `change` and `reconcile` dispatch
 * `{ checked: boolean, indeterminate: boolean, state: "all" | "partial" | "none" }`.
 *
 * @remarks
 * Behavior only — the check mark and any "mixed" affordance are the consumer's
 * CSS (keyed off `:checked` / `:indeterminate` / `data-state`). The `parent`
 * target is optional: a child-only group still exposes its aggregate on the root,
 * while a lone tri-state checkbox can use just `parent` and drive
 * `indeterminate` externally — with no `child` target the parent's own `checked`
 * and `indeterminate` stay the consumer's, because only children are
 * authoritative over them. At most one `parent` may be present.
 *
 * Behavior provided:
 * - Parent toggle checks/unchecks every child and clears its own `indeterminate`.
 *   All child targets, including disabled ones, participate; omit the target to
 *   exclude an input. The cascade does not synthesize native child `change`
 *   events — one aggregate custom event reports a changed aggregate.
 * - A child change recomputes the parent: all → checked, none → unchecked,
 *   some → `indeterminate`.
 * - The aggregate (`all` / `partial` / `none`) is mirrored to `data-state` on the
 *   root. Dynamic targets, checked-attribute changes, Turbo morphs, and native
 *   form resets are reconciled from the children. Callers that assign the live
 *   `checked` property directly must dispatch `change`, because property writes
 *   are not observable by a `MutationObserver`. The checks are form values, so a
 *   morph shows the ones the server rendered.
 * - `stimeo--checkbox:change` is dispatched by the two public change actions only
 *   when the aggregate differs from the last published one. Pending page writes
 *   are included in that confirmation; returning to the published aggregate is
 *   silent. Browser-dispatched listeners can reconcile a page write before the
 *   action runs, while script dispatch and consecutive Stimulus actions in one
 *   listener include it in the action's `change`.
 *   `stimeo--checkbox:reconcile` is dispatched instead when a reconciliation —
 *   not the user — moves the aggregate. Both carry `{ checked: boolean,
 *   indeterminate: boolean, state: "all" | "partial" | "none" }` and describe
 *   the aggregate even without a parent. Neither fires on connect, except
 *   `reconcile` for an aggregate that a morph changed as it moved the group.
 */
export class CheckboxController extends Controller<HTMLElement> {
  static override targets = ["parent", "child"];
  static actions = ["onChildChange", "onParentChange"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly parentTargets: HTMLInputElement[];
  declare readonly childTargets: HTMLInputElement[];

  /** The parent box that shows the aggregate, and the earlier ones still held. */
  readonly #parents = new HeldTarget(this, "parent", () => this.parentTargets);
  readonly #children = new HeldTargets(this, "child", () => this.childTargets);
  /** Collapses every lifecycle signal from one DOM update into one derived pass. */
  readonly #reconcile = new MorphRenderWatcher(() => this.#reconcileFromChildren(), {
    acrossMoves: true,
  });
  readonly #formReset = new FormResetWatcher(
    (form) => this.#hasCheckboxOwnedBy(form),
    () => this.#reconcile.schedule(),
  );
  /** Aggregate this root last settled on, so a derived repair is reported once. */
  #committedState: CheckboxState | null = null;
  /** Watches authored checked-attribute changes on retained target elements. */
  readonly #checkedObserver = new MutationObserver((records) => {
    if (records.some((record) => this.#isManagedCheckbox(record.target))) {
      this.#reconcile.schedule();
    }
  });

  /**
   * Reflects the initial aggregate and starts retained-DOM reconciliation. As a morph moves the
   * group, the aggregate is left to the pass it resumes.
   */
  override connect(): void {
    this.#parents.connect();
    this.#children.connect();
    if (!this.#reconcile.isResuming(this.element)) this.#syncFromChildren();
    this.#reconcile.observe(this.element);
    this.#checkedObserver.observe(this.element, {
      attributes: true,
      attributeFilter: ["checked"],
      subtree: true,
    });
    this.#formReset.observe();
  }

  /** Releases the observer, global reset listener, and every pending reconciliation. */
  override disconnect(): void {
    this.#reconcile.disconnect();
    this.#checkedObserver.disconnect();
    this.#formReset.disconnect();
  }

  /** Reconciles the aggregate for a parent added or replaced at runtime. */
  parentTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Reconciles the aggregate after a parent target leaves the group. */
  parentTargetDisconnected(parent: HTMLInputElement): void {
    this.#parents.depart(parent);
    this.#reconcile.schedule();
  }

  /** Reconciles the aggregate for a child added at runtime. */
  childTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Reconciles the aggregate after a child leaves the group. */
  childTargetDisconnected(child: HTMLInputElement): void {
    this.#children.depart(child);
    this.#reconcile.schedule();
  }

  /** Cascades the parent's state to every child. Bound via `data-action` (change). */
  onParentChange(): void {
    const parent = this.#parents.resolve();
    if (!parent) return;
    const previous = this.#committedState;
    const { checked } = parent;
    for (const child of this.#children.all) {
      child.checked = checked;
    }
    this.#reflect(checked ? "all" : "none", true);
    if (this.#committedState === previous) return;
    const detail = this.#settledDetail();
    if (detail) this.dispatch("change", { detail });
  }

  /** Recomputes the parent from its children. Bound via `data-action` (change). */
  onChildChange(): void {
    const previous = this.#committedState;
    this.#syncFromChildren();
    if (this.#committedState === previous) return;
    const detail = this.#settledDetail();
    if (detail) this.dispatch("change", { detail });
  }

  /**
   * Announces an aggregate this pass derived rather than the user. `change` stays
   * reserved for the two public actions, so automation never reads a repair as an edit.
   */
  #reconcileFromChildren(): void {
    const previous = this.#committedState;
    this.#syncFromChildren();
    if (this.#committedState === previous) return;
    const detail = this.#settledDetail();
    if (detail) this.dispatch("reconcile", { detail });
  }

  /**
   * Derives the parent's `checked`/`indeterminate` and the root `data-state` from
   * the children. Writing state and reporting it are separate so the caller — not
   * a flag threaded through the write — decides which event describes the cause.
   */
  #syncFromChildren(): void {
    // A childless root reads its aggregate off the parent itself, so writing the
    // derived value back would clear a `checked` the consumer drives alongside
    // `indeterminate`. Only the children are authoritative over the parent.
    this.#reflect(this.#aggregate(), this.#children.all.length > 0);
  }

  /**
   * Reflects one aggregate state.
   *
   * @param writeParent - whether the state is authoritative over the `parent`
   * target's own `checked` / `indeterminate`.
   */
  #reflect(state: CheckboxState, writeParent: boolean): void {
    if (writeParent) {
      this.#parents.show((parent) => {
        parent.checked = state === "all";
        parent.indeterminate = state === "partial";
      });
    }
    this.element.setAttribute("data-state", state);
    this.#committedState = state;
  }

  /** The settled aggregate as event detail, or `null` before anything has settled. */
  #settledDetail(): { checked: boolean; indeterminate: boolean; state: CheckboxState } | null {
    const state = this.#committedState;
    if (state === null) return null;
    return { checked: state === "all", indeterminate: state === "partial", state };
  }

  /** Whether a form owns at least one current parent or child target. */
  #hasCheckboxOwnedBy(form: HTMLFormElement): boolean {
    return [this.#parents.resolve(), ...this.#children.all].some(
      (checkbox) => checkbox?.form === form,
    );
  }

  /** Whether an observed attribute mutation belongs to this controller's target set. */
  #isManagedCheckbox(node: Node): boolean {
    return (
      this.parentTargets.some((checkbox) => checkbox === node) || this.#children.includes(node)
    );
  }

  /**
   * Computes the aggregate state. With children it counts them; with none it
   * reads the parent so a lone tri-state checkbox still reports a state without
   * its externally-set `indeterminate` being clobbered.
   */
  #aggregate(): CheckboxState {
    const children = this.#children.all;
    if (children.length === 0) {
      const parent = this.#parents.resolve();
      if (parent?.indeterminate) return "partial";
      return parent?.checked ? "all" : "none";
    }
    const checked = children.filter((child) => child.checked).length;
    if (checked === 0) return "none";
    if (checked === children.length) return "all";
    return "partial";
  }
}
