import { AttributeLease } from "./attribute_lease";
import type { LeaseHost } from "./element_morphs";

/** What a consumer declares once about the regions one boolean state reveals. */
export interface StateRegionsOptions {
  /** Returns the declared regions shown while the state holds. */
  readonly whenTrue: () => readonly HTMLElement[];
  /**
   * Returns the declared regions shown while the state does not hold. Omitted by a
   * state whose other side has nothing of its own to show.
   */
  readonly whenFalse?: () => readonly HTMLElement[];
  /** Moves focus just before this owner actually hides a visible region. */
  readonly beforeHide?: (region: HTMLElement) => void;
  /** Rechecks ownership when a release hides a region, with the releasing owner's alternative. */
  readonly beforeRestore?: (region: HTMLElement, fallback?: (region: HTMLElement) => void) => void;
  /** Stateless fallback when no live owner can supply the destination for a copied region. */
  readonly restoredHide?: (region: HTMLElement) => void;
}

/**
 * Owns `hidden` on the regions a boolean state reveals.
 *
 * A region is a **declared** target, so the consumer decides whether one exists at
 * all; where it does, which side is shown is a pure function of the state and the
 * controller writes it unconditionally. An authored `hidden` is therefore not read
 * back — the first reflection after a connection settles it, and a restored DOM
 * cannot leave a region contradicting the state it belongs to.
 *
 * The regions arrive as the caller's own target arrays, which Stimulus has already
 * scoped to this instance: a nested controller registered under the same identifier
 * keeps its own regions. `host` narrows that set further, to the regions inside one
 * trigger or item, so a widget with several of them reflects each independently.
 *
 * **Two sides are a pair.** Where the state has a `whenFalse` side and only one half
 * sits inside `host`, the half that is there is left in view: hiding it would take
 * the only label with it, and the static check names the missing one instead. What
 * the author wrote on a lone half is theirs and stays — only a half this instance
 * took out of view is given back, which is what a pair losing one side at runtime
 * leaves behind.
 *
 * `hidden` moves only where it changes, and the record below only where what it says changes:
 * a transition costs a consumer watching its own subtree for attribute mutations two of them on
 * each region it moves — `hidden` and the record — and a reflection that moves nothing costs
 * none. A write that moves no `hidden` — the page moved the region first, or another
 * instance's hold lies above this one — changes only the record.
 *
 * **Every instance and every AttributeLease of `hidden` share one stack per region**,
 * whichever file of the package constructed it. The holds sit in the order
 * their instances first wrote the region, each with the visibility it wrote last. The region's
 * visibility is the highest hold's that carries it, and the page's when none does. A write
 * moves `hidden` unless a hold above the writer carries the region's visibility, so the top
 * hold always shows its writes and the page's visibility gives way to the next write of any
 * hold. A release gives a visibility back only from the hold the region's visibility is: the
 * one the hold beneath it wrote last, or the author's `hidden` once nothing is beneath it; any
 * other release only leaves the stack. Holds that wrote the same visibility are told apart by
 * the stack: the higher one keeps it. A first write over a top hold whose visibility the page
 * has replaced takes the region's `hidden` as the author's. Two instances of one owner on one
 * region stack the same way.
 *
 * **The stack travels with the region.** While the region carries anything but what the author
 * wrote under its top hold, or a hold lies on another hold or is covered by one, the region
 * carries that hold's owner's record `data-<owner>-hidden-region`: JSON of what the author wrote
 * (a string, or `null` for an absent attribute), whether the visibility written last hides the
 * region, a single-item array with the exact hidden value when nonempty, `false` where the hold
 * hands back the author's `hidden` rather than the latest visibility of the hold beneath it,
 * `true` where a morph displaced the hold, and the records of every hold beneath it, nearest
 * first; the last release of an owner removes it. A copy of the region — a page Turbo restores
 * from its cache — therefore carries the stack, read back under the record names of the instances
 * constructed so far and ordered by the records each hold lists beneath it, and an instance that
 * reflects, gives back or releases the copy takes the hold its owner's record describes over in
 * place. Complete records for distinct owners preserve their order across a copy, including
 * release without a new reflection. Records describe owners, not instances: one owner holding the
 * region more than once leaves only its topmost hold's record, which the first of its instances to
 * write or release on the copy takes. Its lower holds and positions are absent; mutually listed
 * owners cannot express their full live order. A hold with no other beside it that showed the
 * author's `hidden` or was displaced carries no record and is taken by its first write on the
 * copy. Missing or unreadable records also leave their holds unknown, so copying the DOM does not
 * promise identical decisions for every live stack. A new stack with no readable record takes the
 * current value as the author's. A Turbo morph replaces what the author wrote with the server's
 * `hidden` on every hold and takes the records off the region, and the next write of a hold puts
 * its own back. A region keeps its visibility when the server repeats its `hidden` declaration
 * and the region retains an authored `id` or `data-value`. All present keys must match. The
 * consumer reflects again after any other morph.
 * Until its instance reflects again, a hold whose visibility the morph replaced is one no other
 * release leads to, so an instance that ends without a release leaves the region to the server.
 *
 * @example
 * ```ts
 * readonly #labels = new StateRegions(
 *   {
 *     whenTrue: () => this.expandedLabelTargets,
 *     whenFalse: () => this.collapsedLabelTargets,
 *   },
 *   this,
 * );
 *
 * #reflect(): void {
 *   this.#labels.reflect(this.triggerTarget, this.#expanded);
 * }
 * ```
 */
export class StateRegions {
  readonly #whenTrue: () => readonly HTMLElement[];
  readonly #whenFalse: (() => readonly HTMLElement[]) | null;
  readonly #beforeHide: StateRegionsOptions["beforeHide"];
  readonly #beforeRestore: StateRegionsOptions["beforeRestore"];
  readonly #lease: AttributeLease<HTMLElement>;

  /**
   * @param options - The declared regions of each side.
   * @param host - The controller whose state they reveal; its identifier names the record.
   */
  constructor(options: StateRegionsOptions, host: LeaseHost) {
    this.#whenTrue = options.whenTrue;
    this.#whenFalse = options.whenFalse ?? null;
    this.#beforeHide = options.beforeHide;
    this.#beforeRestore = options.beforeRestore ?? options.beforeHide;
    this.#lease = new AttributeLease("hidden", host, {
      region: true,
      restoredHide: options.restoredHide,
    });
  }

  /** Shows the regions inside `host` that belong to `isTrue` and hides the others. */
  reflect(host: Element, isTrue: boolean): void {
    const shown = this.#inside(host, this.#whenTrue());
    const hiddenSide = this.#whenFalse && this.#inside(host, this.#whenFalse());
    if (hiddenSide && (shown.length === 0 || hiddenSide.length === 0)) {
      for (const region of shown) this.#give(region);
      for (const region of hiddenSide) this.#give(region);
      return;
    }
    // A synchronous reflection from a focus handler replaces the rest of this pass.
    for (const region of shown) if (!this.#write(region, !isTrue)) return;
    for (const region of hiddenSide ?? []) if (!this.#write(region, isTrue)) return;
  }

  /**
   * Restores the regions this instance wrote inside `host` to what the hold beneath it wrote last
   * or the authored `hidden`, unless changed since; found by scan, as the declared lists stop
   * resolving with targets.
   */
  release(host: Element): void {
    for (const region of [host, ...host.querySelectorAll("*")]) {
      if (region instanceof HTMLElement && !this.depart(region)) return;
    }
  }

  /**
   * Restores one region as {@link release} does, for one that is not declared any more. False says
   * that a focus handler has superseded the release.
   */
  depart(region: HTMLElement): boolean {
    const restore = this.#beforeRestore;
    const retreat = !region.hidden && restore ? () => restore(region) : undefined;
    return this.#lease.release(region, retreat) !== "superseded";
  }

  /** Writes an uncovered request. False stops a pass superseded by a focus handler. */
  #write(region: HTMLElement, hidden: boolean): boolean {
    const hide = this.#beforeHide;
    const restore = this.#beforeRestore;
    return this.#lease.write(
      region,
      hidden ? (region.getAttribute("hidden") ?? "") : null,
      hidden && hide ? () => hide(region) : undefined,
      restore ? (fallback) => restore(region, fallback) : undefined,
    );
  }

  /** Returns a region this instance hid; one it never hid keeps what it carries. */
  #give(region: HTMLElement): void {
    if (this.#lease.written(region) != null) this.#write(region, false);
  }

  /** The declared regions that sit within `host`, which may be the host itself. */
  #inside(host: Element, regions: readonly HTMLElement[]): HTMLElement[] {
    return regions.filter((region) => host.contains(region));
  }
}
