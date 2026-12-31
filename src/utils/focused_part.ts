import {
  canTakeFocus,
  deepActiveElement,
  flatTreeContains,
  isRenderedForFocus,
} from "./focus_candidate";
import { isFocusLost } from "./focus_deposit";
import { ListenerSet } from "./listener_set";
import { focusInPlace } from "./morph_focus";
import { destinationsFrom, dismissWithin, isLeaving, modalsWithin } from "./retreat_focus";
import { isOtherItem, isSameItem } from "./same_item";

/** The part that has the focus, and what it was in. */
interface HeldFocus {
  readonly element: HTMLElement;
  readonly part: HTMLElement;
  /** Every part, in order. */
  readonly parts: readonly HTMLElement[];
}

/** A morph under way. */
interface PartMorph {
  readonly held: HeldFocus;
  /** What it renders into the part, where that is another item. */
  other?: Element;
}

/**
 * Where the focus goes when a Turbo morph takes the part of a component that has it: a chip, or a
 * row of a list.
 *
 * **The part is noted as it gets the focus, and looked for again once the morph is over.** No
 * notice says reliably that an element goes. Turbo reports the outermost element it takes out, so
 * a row that goes with its list gets no notice of its own, and it takes one out without a word
 * where something inside it is wanted elsewhere on the page. An element that only moves has its
 * focus back by then in every engine (`followMorphFocus`).
 *
 * Once the morph is over,
 *
 * - an element that takes no focus until what is around it shows itself again is judged after
 *   that;
 * - where it cannot take it, being gone or hidden, or where its part stands for another item now
 *   (`isOtherItem`), the component sends the focus on.
 *
 * What is open inside a part that stays is not closed. A menu or a dialog in it shows itself again
 * in its own pass, so the focus is only sent on after that, and never out of an open modal.
 *
 * Both only while the focus is nowhere, or still in the part that stands for another item: what
 * the page, the server or a modal chose meanwhile stays, and nothing takes a focus that the page
 * took off an element that can have it still. This comes ahead of what any component does after
 * the morph, so a modal around the component finds the focus inside and leaves it.
 *
 * The focus is forgotten as it leaves the component, or goes nowhere other than by a morph.
 *
 * The user did not move it, so the page does not scroll to where it goes.
 *
 * @example
 * ```ts
 * readonly #focusedPart = new FocusedPart(
 *   () => this.#rows,
 *   (at) => focusInPlace(this.#rowAt(at)),
 * );
 *
 * connect() {
 *   this.#focusedPart.observe(this.element);
 * }
 * disconnect() {
 *   this.#focusedPart.disconnect();
 * }
 * ```
 */
export class FocusedPart {
  readonly #parts: () => readonly HTMLElement[];
  readonly #sendOn: (at: number) => void;
  readonly #listeners = new ListenerSet();
  /** Follows the morphs of the page while a part has the focus. */
  readonly #notices = new ListenerSet();
  #root: HTMLElement | null = null;
  #held: HeldFocus | null = null;
  #morph: PartMorph | null = null;

  /**
   * @param parts - Reads the parts on the page now, in order.
   * @param sendOn - Moves the focus on from a part that is gone, without scrolling. `at` is the
   *   place it had among the parts that are left: the one there now followed it.
   */
  constructor(parts: () => readonly HTMLElement[], sendOn: (at: number) => void) {
    this.#parts = parts;
    this.#sendOn = sendOn;
  }

  /** Starts to follow the focus inside `root`; call from `connect()`. */
  observe(root: HTMLElement): void {
    this.#root = root;
    this.#listeners.add(root, "focusin", this.#note);
    this.#listeners.add(root, "focusout", this.#onFocusOut);
    // A morph that moves the component connects it again, ahead of the end of what it is judged by.
    if (!this.#morph) this.#note();
  }

  /** Releases the listeners; call from `disconnect()`. */
  disconnect(): void {
    this.#root = null;
    this.#listeners.dispose();
    if (!this.#morph) this.#hold(null);
  }

  /** The part that has the focus now, if any. */
  #find(): HeldFocus | null {
    const element = deepActiveElement(document) as HTMLElement | null;
    const parts = this.#parts();
    const part = parts.find((each) => flatTreeContains(each, element));
    return element && part ? { element, part, parts } : null;
  }

  readonly #note = (): void => this.#hold(this.#find());

  #hold(held: HeldFocus | null): void {
    this.#held = held;
    this.#notices.dispose();
    if (!held) return;
    // The document hears of a morph ahead of every component, also where it begins outside.
    this.#notices.add(document, "turbo:before-morph-element", this.#onBeforeMorph, {
      capture: true,
    });
  }

  /** Forgets a focus that goes nowhere, unless a morph took it or the window lost its own. */
  readonly #onFocusOut = (): void => {
    queueMicrotask(() => {
      if (!this.#morph && deepActiveElement(document) !== this.#held?.element) this.#note();
    });
  };

  readonly #onBeforeMorph = (event: Event): void => {
    this.#morph ??= this.#beginMorph();
    if (!this.#morph) return;
    const { part } = this.#morph.held;
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    if (event.target === part && newElement && isOtherItem(part, newElement)) {
      this.#morph.other = newElement;
    }
  };

  /** Brings the parts up to date ahead of the morph, and has it judged as soon as it is over. */
  #beginMorph(): PartMorph | null {
    this.#note();
    if (!this.#held) return null;
    const morph = { held: this.#held };
    queueMicrotask(() => this.#judge(morph));
    return morph;
  }

  #judge(morph: PartMorph, isLast = false): void {
    const { held, other } = morph;
    const { element, part, parts } = held;
    // The page can have cancelled what the notice announced.
    const isOther = other !== undefined && isSameItem(part, other);
    const stays = !isOther && this.#parts().includes(part);
    // What is around the component, such as an open dialog, or inside a part that stays, such as
    // an open menu, can show itself again in its own pass.
    const root = this.#root;
    if (!isLast && root && (!isRenderedForFocus(root) || (stays && !this.#keepsFocus(element)))) {
      queueMicrotask(() => this.#judge(morph, true));
      return;
    }
    this.#morph = null;
    if (
      root?.isConnected &&
      (isOther || !this.#keepsFocus(element)) &&
      !(stays && modalsWithin([part]).length)
    ) {
      this.#leave(part, parts);
    }
    if (this.#root) this.#note();
    else this.#hold(null);
  }

  /**
   * Whether the focus is anywhere, or off `element` though that one can have it. What a morph took
   * is back on it by now, so the page took it off.
   */
  #keepsFocus(element: HTMLElement): boolean {
    return (
      !isFocusLost() ||
      (element.isConnected && canTakeFocus(element) && isRenderedForFocus(element))
    );
  }

  /** Sends the focus on from `part`, once the modals open inside it are closed. */
  #leave(part: HTMLElement, parts: readonly HTMLElement[]): void {
    dismissWithin([part]);
    const root = this.#root;
    // A listener of a modal closed there can turn the component off, or move the focus.
    if (!root || !isFocusLost(part)) return;
    const left = this.#parts();
    const before = parts.slice(0, parts.indexOf(part)).filter((each) => left.includes(each));
    this.#sendOn(left.indexOf(before.at(-1) as HTMLElement) + 1);
    if (!isFocusLost()) return;
    for (const stop of destinationsFrom(root)) {
      if (!isLeaving(stop)) focusInPlace(stop);
      if (!isFocusLost()) return;
    }
  }
}
