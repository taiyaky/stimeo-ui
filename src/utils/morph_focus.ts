import type { TabStopElement } from "./focus_candidate";
import { sharedRegistry } from "./shared_registry";
import { afterPasses } from "./shown_item";

/** A list of the page that sends the focus on from an item that a morph takes. */
export interface MorphedList {
  /**
   * How far the list is from the element that had the focus in one of its items, for as long as
   * it is to send the focus on; `null` otherwise.
   */
  distance(): number | null;
  /** A morph begins, with the focus on `held`. */
  begin(held: TabStopElement | null): void;
  /**
   * The morph is over. `isLast` asks for a decision now, and `isWaiting` says that a list inside
   * this one has yet to make its own. Says whether this one has.
   */
  end(isLast: boolean, isWaiting: boolean): boolean;
  /** The focus is up to somebody else. */
  forget(): void;
}

/** What the copies of the library share about the focus of the page. */
interface MorphFocus {
  isFollowed: boolean;
  /**
   * The element with the focus as far as the page has been told, from when a morph begins until
   * the focus is there again or given up.
   */
  held: TabStopElement | null;
  /** The lists on the page. */
  readonly lists: Set<MorphedList>;
}

/** What Turbo passes over as it looks for the field with `autofocus`. */
const UNFOCUSABLE = "[inert], :disabled, [hidden], details:not([open]), dialog:not([open])";

/** Read and set through its fields alone. */
const page = sharedRegistry(
  "stimeo-ui.morph-focus.registry.v1",
  (): MorphFocus => ({ isFollowed: false, held: null, lists: new Set() }),
);

/** The lists on the page that send the focus on; each adds and removes itself. */
export const morphedLists = page.lists;

/**
 * The element that `document.activeElement` names, looking through open shadow roots, and `null`
 * where that is nothing but the page itself.
 */
export function activeElementIn(ownerDocument: Document): Element | null {
  let active = ownerDocument.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active === ownerDocument.body || active === ownerDocument.documentElement ? null : active;
}

/**
 * The element a morph took the focus off without a word, while the focus is nowhere and the
 * element is still on the page. An engine that moves an element with its focus goes on naming it
 * as the active one until the next frame, also while it is hidden or lost its `tabindex`; this
 * stands for that answer in one that does not.
 */
export function focusTakenByMorph(ownerDocument: Document): TabStopElement | null {
  const { held } = page;
  if (!held?.isConnected || held.ownerDocument !== ownerDocument) return null;
  return activeElementIn(ownerDocument) ? null : held;
}

/**
 * Focuses `element` without scrolling to it. WebKit scrolls to a checkbox all the same while the
 * page has a layout to do, as it has after a morph, so that is done first.
 */
export function focusInPlace(element: TabStopElement): void {
  element.getBoundingClientRect();
  element.focus({ preventScroll: true });
}

/** Gives the focus back to the element it was taken off, and says whether it is anywhere now. */
function giveBack(): boolean {
  const taken = focusTakenByMorph(document);
  if (taken) focusInPlace(taken);
  return activeElementIn(document) !== null;
}

/** Tells the lists that the focus was in that the morph is over, the innermost first. */
function endLists(isLast: boolean): void {
  const lists = [...page.lists].flatMap((list) => {
    const distance = list.distance();
    return distance === null ? [] : [{ list, distance }];
  });
  let isWaiting = false;
  for (const { list } of lists.sort((one, other) => one.distance - other.distance)) {
    isWaiting = list.end(isLast, isWaiting) || isWaiting;
  }
}

/**
 * Whether Turbo is about to focus a field of the stream message on the page, which it does a frame
 * later, and only where the focus is nowhere by then.
 */
function bringsAutofocus(): boolean {
  const streams = document.querySelectorAll<HTMLElement>(":root > turbo-stream");
  return [...streams].some((each) =>
    [...(each.querySelector("template")?.content.querySelectorAll("[autofocus]") ?? [])].some(
      (field) => !field.closest(UNFOCUSABLE),
    ),
  );
}

/**
 * Has the focus that a morph took decided now: it is back on its element after this, on a
 * neighbour of the item that is gone, or given up. For a component that is about to send a lost
 * focus elsewhere.
 */
export function settleMorphFocus(): void {
  if (!giveBack()) forgetMorphFocus();
  endLists(true);
}

/** Leaves the focus where it is, for a component that takes it off its element on purpose. */
export function forgetMorphFocus(): void {
  page.held = null;
}

/**
 * Has the page keep its focus through every Turbo morph from now on; call from `connect()`.
 *
 * A morph puts an element into another container with `moveBefore()`, which keeps the focus. An
 * engine without it takes the element out and in again. The focus is then on the `body`, and no
 * event says so. Turbo gives it back to an `input` or a `textarea` with an `id` alone, and after a
 * stream to any element with an `id`, by a `focus()` that scrolls the page and that the page hears.
 *
 * What had the focus is read as the morph begins, ahead of everything it moves, and gets it back
 * as soon as the morph is over, ahead of the components that connect again. Nothing is remembered
 * between morphs, so a focus that a script dropped earlier stays dropped.
 *
 * - The page moves the focus while the morph renders: it is followed there.
 * - The page takes the focus off an element, which an engine reports and a move does not: it is
 *   not given back.
 * - The element takes no focus yet, such as one in a dialog that is hidden until it connects
 *   again: it is asked once more behind the passes of the components, or by
 *   {@link settleMorphFocus}. Until then {@link focusTakenByMorph} names it.
 * - The morph takes an element off the page that its component puts back, or writes an attribute
 *   of it that its component writes again, such as `hidden` or `tabindex`: an engine can report
 *   that as if the page had taken the focus off. The element is asked behind the passes of the
 *   components as well.
 *
 * The page never hears that the focus was gone, so it does not hear of its return either: a
 * tooltip would open and a carousel would stop for it. It hears of the return where the engine
 * reported the loss.
 *
 * An item that is gone for good, or hidden, is up to the list it was in ({@link MorphedList}), the
 * innermost first, but not where a stream brings a field with `autofocus`: Turbo focuses that one
 * while the focus is nowhere.
 */
export function followMorphFocus(): void {
  if (page.isFollowed) return;
  page.isFollowed = true;
  let isMorphing = false;
  /** Which wait for the components is on; a morph that follows meanwhile has one of its own. */
  let wait = 0;
  /** The attribute that the last notice of the morph is of, if it is of one. */
  let name: string | null | undefined;
  /** What that one was on the element held, whichever element the notice is of. */
  let was: string | null | undefined;
  /** Whether the page has heard that the focus left the element held. */
  let isTold = false;
  /** What the engine reported to have lost the focus during the morph, on purpose or not. */
  let left: TabStopElement | null = null;

  const hold = (element: TabStopElement | null): void => {
    page.held = element;
    isTold = false;
    left = name = null;
  };
  const end = (isAwaited = false): void => {
    isMorphing = false;
    if (left && !left.isConnected && !page.held) page.held = left;
    left = null;
    const isAnywhere = giveBack();
    if (isAwaited && !isAnywhere) for (const list of page.lists) list.forget();
    endLists(false);
    if (isAnywhere || !page.held) {
      forgetMorphFocus();
      return;
    }
    const current = ++wait;
    afterPasses(() => {
      if (current !== wait) return;
      giveBack();
      forgetMorphFocus();
    });
  };
  const begin = ({ detail }: Event & { detail?: { attributeName?: string } }): void => {
    name = detail?.attributeName;
    was = page.held?.getAttribute(name as string);
    if (isMorphing) return;
    isMorphing = true;
    const active = activeElementIn(document) as TabStopElement | null;
    // One that waits since the morph before is where the page still knows the focus to be.
    if (active || !focusTakenByMorph(document)) hold(active);
    for (const list of page.lists) list.begin(page.held);
    wait += 1;
    // Turbo reports the end of a page's morph alone. An end that comes twice does no harm.
    queueMicrotask(() => end());
  };
  /**
   * A stream can move an element ahead of its first notice, so it is followed from the call that
   * renders it. The notice of the stream itself comes a frame earlier, and the user acts meanwhile.
   */
  const followStream = (event: Event): void => {
    if ((event.target as Element).getAttribute("method") !== "morph") return;
    const { detail } = event as CustomEvent<{ render: (stream: Element) => unknown }>;
    const { render } = detail;
    // The streams of a message are on the page together until the first of them renders.
    const isAwaited = bringsAutofocus();
    detail.render = (stream) => {
      begin(event);
      try {
        return render(stream);
      } finally {
        end(isAwaited);
      }
    };
  };
  const onFocus = (event: Event): void => {
    if (!isMorphing && !page.held) return;
    const element = event.composedPath()[0] as TabStopElement;
    if (element === page.held && !isTold) event.stopImmediatePropagation();
    // The `focus` of another element is followed by its `focusin`, which is let through as well.
    else if (event.type === "focusin") hold(element);
  };
  const onFocusout = (): void => {
    const { held } = page;
    isTold = true;
    // An engine drops the focus right as the morph writes an attribute: `hidden`, or `tabindex` or
    // `contenteditable` where the element takes none at the time. What the page does, it does in a
    // notice: in that of the attribute, ahead of the write, or in a later one.
    if (name && held?.getAttribute(name) !== was) return;
    left = held;
    forgetMorphFocus();
  };

  const listen = (type: string, listener: (event: Event) => void): void =>
    // @stimeoListenerLifetime document The components of the page share them, and they hold only
    // the registry. The capture phase of the window comes before every other listener of an event.
    window.addEventListener(type, listener, { capture: true });
  listen("turbo:before-frame-morph", begin);
  listen("turbo:before-morph-element", begin);
  listen("turbo:before-morph-attribute", begin);
  listen("turbo:morph-element", begin);
  listen("turbo:before-stream-render", followStream);
  listen("turbo:morph", () => end());
  listen("focus", onFocus);
  listen("focusin", onFocus);
  listen("focusout", onFocusout);
}
