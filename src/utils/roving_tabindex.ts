import {
  canTakeFocus,
  deepActiveElement,
  innermostAround,
  isRenderedForFocus,
} from "./focus_candidate";

/**
 * Low-level roving-tabindex primitive shared by composite-widget controllers.
 *
 * The APG roving-tabindex pattern keeps a composite widget a single Tab stop:
 * exactly one item is in the Tab sequence (`tabindex="0"`) while the rest are
 * removed from it (`tabindex="-1"`), and the arrow keys move both DOM focus and
 * that single tabbable position together. {@link RovingTabindex} owns *only* that
 * mechanical bookkeeping — "which one item is tabbable, and move focus there".
 *
 * It is intentionally **policy-free**. Orientation, wrapping vs. clamping,
 * selection-follows-focus, typeahead, and `Home`/`End` semantics differ per APG
 * pattern (Radio Group, Toolbar, Tabs, …); folding them into one helper would
 * flatten those widgets to a lowest common denominator and lose each pattern's
 * correctness. Those decisions therefore stay in each controller, which calls
 * {@link RovingTabindex.setActive} with an index it computed itself (optionally
 * via the pure {@link rovingMove} helper).
 *
 * The one position it settles itself is the first: a component can connect around the user, whose
 * focus a morph carried into its new element without a word to it. The item with that focus is
 * the stop in place of the one the controller asks for, until a call that asks for another or
 * finds the focus somewhere else. `Tab` would otherwise go on to a second item of the same widget.
 *
 * @remarks
 * Items are read lazily through a getter so a controller can add or remove
 * targets (Stimulus re-scans the DOM) without re-wiring this helper. A caller
 * that already captured one event-scoped snapshot may pass it to
 * {@link RovingTabindex.setActive}, avoiding a second live-target scan while
 * preserving one coherent collection for the whole operation.
 */
export class RovingTabindex {
  /** Returns the current ordered items when the caller supplies no snapshot. */
  readonly #getItems: () => HTMLElement[];
  /** Writes the policy owner's tabindex, or the primitive's default property value. */
  readonly #write: (item: HTMLElement, tabindex: 0 | -1) => void;
  /**
   * The item first asked for and the one with the focus then, which stands in for it; `null`
   * once that is over, `undefined` until the first call.
   */
  #start: readonly [asked: HTMLElement, focused: HTMLElement | undefined] | null | undefined;

  /**
   * @param getItems - Reads the live item order for operations without a snapshot.
   * @param write - Optional attribute writer, such as a controller's ownership lease.
   */
  constructor(
    getItems: () => HTMLElement[],
    write: (item: HTMLElement, tabindex: 0 | -1) => void = (item, tabindex) => {
      item.tabIndex = tabindex;
    },
  ) {
    this.#getItems = getItems;
    this.#write = write;
  }

  /** Index of the currently tabbable item (`tabindex="0"`), or `-1` if none. */
  get activeIndex(): number {
    return this.#getItems().findIndex((item) => item.tabIndex === 0);
  }

  /**
   * Makes exactly the item at `index` tabbable (`tabindex="0"`) and removes every
   * other item from the Tab sequence (`tabindex="-1"`). An out-of-range `index`
   * (e.g. `-1`) leaves all items at `-1`, which a controller can use to express
   * "nothing is currently tabbable".
   *
   * Without `focus`, the item the user was on when the first one was asked for is made tabbable
   * instead, as the class describes.
   *
   * @param index - Position of the item to make tabbable.
   * @param options - Pass `{ focus: true }` to also move DOM focus to that item,
   *   and `items` to reuse an event-scoped collection snapshot.
   */
  setActive(
    index: number,
    options: { focus?: boolean; items?: readonly HTMLElement[] } = {},
  ): void {
    const { focus = false } = options;
    const items = options.items ?? this.#getItems();
    const asked = items[index];
    if (!asked || focus) this.#start = null;
    const active = (asked && this.#focusedStart(items, asked)) ?? asked;
    for (const item of items) this.#write(item, item === active ? 0 : -1);
    if (focus) asked?.focus();
  }

  /** The item that stands in for `asked`, as it has had the focus all along, if one does. */
  #focusedStart(items: readonly HTMLElement[], asked: HTMLElement): HTMLElement | undefined {
    if (this.#start === null) return undefined;
    const focused = focusedItem(items);
    const start = this.#start ?? [asked, focused];
    this.#start = focused && focused === start[1] && start.includes(asked) ? start : null;
    return this.#start?.[1];
  }
}

/**
 * The one of `items` that has focus, itself or on something in it, and can keep it. An engine can
 * go on naming an item that was just hidden or disabled as the active one; that is none.
 */
export function focusedItem(items: readonly HTMLElement[]): HTMLElement | undefined {
  const item = innermostAround(items, deepActiveElement(document));
  return item && canTakeFocus(item) && isRenderedForFocus(item) ? item : undefined;
}

/** Edge behavior for {@link rovingMove}: cycle past the ends, or stop at them. */
export type RovingWrap = "wrap" | "clamp";

/**
 * Pure helper that resolves the target index for a one-step directional move.
 *
 * Keyboard/orientation mapping stays in the caller: it decides that a key means
 * `delta` `+1` (next) or `-1` (previous) and whether the widget should `"wrap"`
 * (Radio Group, Toolbar) or `"clamp"` at the ends.
 *
 * @param current - The index focus is moving from.
 * @param length - Number of items in the set.
 * @param delta - `+1` to move to the next item, `-1` for the previous.
 * @param wrap - `"wrap"` cycles around the ends; `"clamp"` stops at them.
 * @returns The resolved index, or `-1` when there are no items.
 */
export function rovingMove(
  current: number,
  length: number,
  delta: number,
  wrap: RovingWrap,
): number {
  if (length === 0) return -1;
  const next = current + delta;
  if (wrap === "wrap") return (next + length) % length;
  return Math.min(length - 1, Math.max(0, next));
}
