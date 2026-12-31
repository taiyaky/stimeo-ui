import {
  flatTreeContains,
  flatTreeParent,
  innermostAround,
  type TabStopElement,
} from "./focus_candidate";
import { activeElementIn, focusInPlace, type MorphedList, morphedLists } from "./morph_focus";
import { afterPasses } from "./shown_item";

/** What takes the focus: an item itself, or a control in an item that takes none. */
const CONTROLS = "a[href], button, input, select, summary, textarea, [tabindex]";

/** Whether `element` is off the page, or an attribute on it or around it keeps the focus off. */
const isAway = (element: Element): boolean => {
  if (!element.isConnected || element.matches(":disabled")) return true;
  if (element.closest("[hidden], [inert]")) return true;
  const root = element.getRootNode();
  return root instanceof ShadowRoot && isAway(root.host);
};

/** Whether `element` is in `root`, also through the shadow roots around it. */
const isWithin = (root: Element, element: Element): boolean =>
  root.contains(element) ||
  (element.getRootNode() instanceof ShadowRoot && flatTreeContains(root, element));

/** The item that had the focus as a morph began, and the items there were. */
interface FocusedItem {
  readonly element: TabStopElement;
  readonly item: HTMLElement;
  readonly items: readonly HTMLElement[];
  /** The number of elements from the one with the focus to the component. */
  readonly distance: number;
}

interface ItemFocusOptions {
  /**
   * Whether the focus goes to the item that holds the Tab stop after the component's pass, where
   * the component keeps the stop on what it shows as chosen. A neighbour follows otherwise.
   */
  readonly isAtStop?: boolean;
  /**
   * Has an item take the Tab stop ahead of the focus, for a component that does not move the stop
   * on `focusin`, or that reports the move there.
   */
  readonly stopAt?: (item: HTMLElement) => void;
}

/**
 * Sends the focus on to a neighbour where a Turbo morph takes the item that has it, or hides or
 * disables it.
 *
 * The focus goes to the item that is in its place now, then to the ones behind that, and then to
 * the ones ahead, the nearest first. With no item left it goes to the first control of the
 * component, and where there is none either it stays off, as for an element of no component.
 *
 * From an item that is off the page this is done as soon as the morph is over, ahead of a modal or
 * a layer around the list that would take a lost focus itself. An item that takes no focus before
 * its component has had its pass is asked again behind that. What waits for that pass altogether is
 * an item that is hidden or disabled, which the component can put back as the user left it, and the
 * Tab stop ({@link ItemFocusOptions.isAtStop}).
 *
 * An item that only moved keeps its focus (`followMorphFocus`), and a focus that the page moved
 * elsewhere meanwhile stays there. What a script removes is up to the page.
 *
 * The user has not moved the focus, so the page does not scroll to it. A list inside an item of
 * another one has its say first; the one around it is asked where that one has nowhere to go.
 *
 * It is a part of the size of `FocusedPart`, which also tells an item from another one rendered
 * into its element, closes what is open in it, and finds a place outside the component.
 *
 * @example
 * ```ts
 * readonly #itemFocus = new ItemFocus(() => this.itemTargets);
 *
 * connect() {
 *   this.#itemFocus.observe(this.element);
 * }
 * disconnect() {
 *   this.#itemFocus.disconnect();
 * }
 * ```
 */
export class ItemFocus {
  readonly #items: (focused?: Element) => readonly HTMLElement[];
  readonly #options: ItemFocusOptions;
  #root: HTMLElement | null = null;
  #from: FocusedItem | null = null;
  readonly #list: MorphedList = {
    distance: () => this.#from?.distance ?? null,
    begin: (held) => {
      // One still to be decided stays: the focus is nowhere else.
      if (!this.#from && held && this.#root && isWithin(this.#root, held)) this.#note(held);
    },
    end: (isLast, isWaiting) => this.#end(isLast, isWaiting),
    forget: () => {
      this.#from = null;
    },
  };

  /**
   * @param items - Reads the items on the page now, in order. As a morph begins it is given the
   *   element with the focus.
   * @param options - Where the focus goes, and how.
   */
  constructor(
    items: (focused?: Element) => readonly HTMLElement[],
    options: ItemFocusOptions = {},
  ) {
    this.#items = items;
    this.#options = options;
  }

  /** Answers for the items of `root`; call from `connect()`. */
  observe(root: HTMLElement): void {
    this.#root = root;
    morphedLists.add(this.#list);
  }

  /** Stops answering; call from `disconnect()`. What a morph that moves the list took stays noted. */
  disconnect(): void {
    this.#root = null;
    morphedLists.delete(this.#list);
  }

  #note(element: TabStopElement): void {
    const items = this.#items(element);
    // The innermost: an item of a tree has its children in it.
    const item = innermostAround(items, element);
    if (!item) return;
    let distance = 0;
    for (let node: Element | null = element; node && node !== this.#root; distance += 1) {
      node = flatTreeParent(node);
    }
    this.#from = { element, item, items, distance };
  }

  /** Says whether the focus is still up to this list, which decides behind the passes. */
  #end(isLast: boolean, isWaiting = false): boolean {
    const from = this.#from;
    if (!from) return false;
    const isLost = () => this.#isLost(from);
    const isDecided = !isAway(from.element) || !isLost();
    if (isLast || isDecided) this.#from = null;
    if (!this.#root || isDecided) return false;
    const next = this.#inOrder(from).filter((item) => !isAway(item));
    if (!isLast) {
      // An item that is still on the page can be one that its component is about to show again.
      const isGone = !from.element.isConnected && !this.#options.isAtStop;
      if (next[0] && isGone && !isWaiting) this.#focusItem(next[0], isLost);
      afterPasses(() => this.#end(true));
      return this.#root.isConnected;
    }
    const stop = next.find((item) => item.getAttribute("tabindex") === "0");
    if (stop && this.#options.isAtStop) next.unshift(stop);
    for (const item of next) {
      if (isLost()) this.#focusItem(item, isLost);
    }
    this.#focusWithin(this.#root, isLost);
    return false;
  }

  /** The items of now, from the one in the place of the item that had the focus. */
  #inOrder({ item, items }: FocusedItem): HTMLElement[] {
    const left = this.#items();
    const before = items.slice(0, items.indexOf(item)).filter((each) => left.includes(each));
    const at = left.indexOf(before.at(-1) as HTMLElement) + 1;
    return [...left.slice(at), ...left.slice(0, at).reverse()];
  }

  /** Whether the focus is nowhere, or still on what is away until the next frame. */
  #isLost({ element }: FocusedItem): boolean {
    const active = activeElementIn(document);
    return !active || (active === element && isAway(element));
  }

  /** Focuses an item, or the first control in an item that is none. */
  #focusItem(item: HTMLElement, isLost: () => boolean): void {
    if (item.matches(CONTROLS)) {
      this.#options.stopAt?.(item);
      focusInPlace(item);
    }
    this.#focusWithin(item, isLost);
  }

  /** Focuses the first control in `element` that takes the focus and that Tab reaches. */
  #focusWithin(element: HTMLElement, isLost: () => boolean): void {
    for (const control of element.querySelectorAll<HTMLElement>(CONTROLS)) {
      if (!isLost()) return;
      if (control.tabIndex >= 0 && !isAway(control)) focusInPlace(control);
    }
  }
}
