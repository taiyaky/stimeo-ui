import {
  canTakeFocus,
  deepActiveElement,
  isRenderedForFocus,
  type TabStopElement,
} from "./focus_candidate";
import { ListenerSet } from "./listener_set";
import { TabindexLoan } from "./tabindex_loan";

/** Lends a destination a programmatic focus stop for as long as it holds focus. */
export class TemporaryFocus {
  readonly #loan: TabindexLoan<TabStopElement>;
  readonly #listeners = new ListenerSet();
  #current: TabStopElement | null = null;
  #moving = false;
  #generation = 0;

  constructor(owner: string) {
    this.#loan = new TabindexLoan("-1", owner);
  }

  /** A synchronous focus action can distinguish the return from a fresh user entry. */
  get moving(): boolean {
    return this.#moving;
  }

  /** Changes when the owner disposes of its loans, so a caller can tell after listeners ran. */
  get generation(): number {
    return this.#generation;
  }

  /** Reclaims the owner's records on a restored root and its descendants. */
  reclaimWithin(root: ParentNode): void {
    if (root instanceof HTMLElement || root instanceof SVGElement) this.#loan.reclaim(root);
    this.#loan.reclaimWithin(root);
  }

  /** Keeps native and author-supplied tab order and returns a refused loan immediately. */
  focus(element: TabStopElement, preventScroll: boolean): boolean {
    if (!element.isConnected || !canTakeFocus(element) || !isRenderedForFocus(element))
      return false;
    const doc = element.ownerDocument;
    if (deepActiveElement(doc) === element) return true;
    const generation = this.#generation;
    this.#loan.lend(element, { onlyIfUnfocusable: true });
    const moving = this.#moving;
    let focused = false;
    this.#moving = true;
    try {
      element.focus({ preventScroll });
      focused = deepActiveElement(doc) === element;
    } finally {
      this.#moving = moving;
      // A synchronous disconnect may already have returned this generation's loans.
      if (generation === this.#generation) {
        if (focused) this.#watch(element);
        else this.#loan.return(element);
      }
    }
    return focused;
  }

  /** Watches the new destination even when the previous one's blur was intercepted. */
  #watch(element: TabStopElement): void {
    if (this.#current !== element) this.#releaseCurrent();
    this.#current = element;
    this.#listeners.add(element, "blur", this.#releaseCurrent);
  }

  readonly #releaseCurrent = (): void => {
    this.#listeners.dispose();
    if (this.#current) this.#loan.return(this.#current);
    this.#current = null;
  };

  /** Releases the current destination and any loans still inside a focus call. */
  dispose(): void {
    this.#generation++;
    this.#releaseCurrent();
    this.#loan.returnAll();
  }
}
