import { followElementMorphs } from "./element_morphs";
import { isSameItem } from "./same_item";
import { sharedRegistry } from "./shared_registry";

/** What was dismissed on this page. */
interface DismissedItems {
  /** The items by the element each was a child of. */
  places: WeakMap<Element, Set<Element>>;
}

/** The words of `item`, whatever the white space of the template that rendered them. */
export const words = (item: Element) => item.textContent?.replace(/\s+/g, " ").trim();

/**
 * Takes the items dismissed from `place` out of `rendered`, which Turbo is about to render into it,
 * and returns the ones to forget: the server renders them no more, or the page shows them again.
 */
function takeOut(items: Iterable<Element>, place: Element, rendered: Element): Element[] {
  return [...items].filter((item) => {
    if ([...place.children].some((child) => isSameItem(item, child))) return true;
    const again = [...rendered.children].find(
      (child) => isSameItem(item, child) && words(item) === words(child),
    );
    again?.remove();
    return !again;
  });
}

/** Builds the page's registry, and the listeners that keep it, with the first dismissal. */
function follow(): DismissedItems {
  const dismissed: DismissedItems = { places: new WeakMap() };
  const forget = (place: Element, items: readonly Element[]) => {
    for (const item of items) dismissed.places.get(place)?.delete(item);
  };
  followElementMorphs("dismissed-items", (place, rendered) => {
    const items = dismissed.places.get(place);
    if (!items) return undefined;
    const over = takeOut(items, place, rendered);
    // A morph the page cancels never settles, and says nothing about what the server renders.
    return { keeps: [], settle: () => forget(place, over) };
  });

  // A frame that reloads by morph reports itself with an event of its own, and one that shows
  // another page keeps its element.
  const morphed = new WeakSet<Element>();
  const listen = <Detail>(type: string, listener: (event: CustomEvent<Detail>) => void) =>
    // @stimeoListenerLifetime document Every place of the page shares the three, and they hold
    // only the registry.
    document.addEventListener(type, (event) => listener(event as CustomEvent<Detail>), {
      capture: true,
    });
  listen<{ newElement: Element }>("turbo:before-frame-morph", ({ target, detail }) => {
    const frame = target as Element;
    morphed.add(frame);
    forget(frame, takeOut(dismissed.places.get(frame) ?? [], frame, detail.newElement));
  });
  listen("turbo:frame-render", ({ target }) => {
    const frame = target as Element;
    if (!morphed.delete(frame)) dismissed.places.delete(frame);
  });
  // Turbo reports it ahead of rendering the answer, a page, a frame or a stream.
  listen<{ formSubmission?: { isSafe: boolean } } | null>("turbo:submit-end", ({ detail }) => {
    if (!detail?.formSubmission?.isSafe) dismissed.places = new WeakMap();
  });
  return dismissed;
}

/**
 * Removes `item`, which the user or its component dismissed, and keeps it out while Turbo morphs
 * render what the server rendered before.
 *
 * The server does not know that a notice was dismissed: its next rendering carries it, and a morph
 * would put it back. So the item is taken out of that rendering just before Turbo reads it, and
 * nothing on the page changes. For a component whose item is a notice of the server's: one the
 * component made itself is in no rendering, so it removes that one and leaves no memory of it.
 * The memory is the page's: it outlasts the component, whose own element can be the item.
 *
 * - **The same item** is one with the same `id` and `data-value`, and at least one of them
 *   (`isSameItem`), and the same words. Other words under the same `id` are a new notice, and an
 *   item without either attribute is not remembered and comes back, since nothing tells it from
 *   the next one.
 * - **The same place** is the element the item was a child of. What was dismissed there says
 *   nothing about another element, so a page the user visits or that Turbo restores from its
 *   cache starts without any, and so does a frame that shows another page.
 * - **It is forgotten** once the server renders the place without it, and once the page shows it
 *   again, as a stream that appends it does. It is a new notice from then on.
 * - **Everything is forgotten** once a form was sent, except with `GET`, whether the server took
 *   it or not. What it renders then answers the form: a page that saves twice says "Saved" twice,
 *   in the same words and often under the same `id`. A notice the server renders on every page
 *   comes back with it; only the server can leave that one out for good.
 *
 * A morph of the place's content alone (`<turbo-stream action="update" method="morph">` on the
 * place itself) reports no event for the place, so an item in it comes back.
 *
 * @example
 * ```ts
 * dismiss(): void {
 *   removeDismissed(this.element);
 * }
 * ```
 */
export function removeDismissed(item: Element): void {
  const place = item.parentElement;
  // One that is not even the same as itself matches no rendering.
  if (place && isSameItem(item, item)) {
    const { places } = sharedRegistry("stimeo-ui.dismissed-items.registry.v1", follow);
    const items = places.get(place) ?? new Set();
    places.set(place, items.add(item));
  }
  item.remove();
}
