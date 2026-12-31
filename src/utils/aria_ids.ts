import { followElementMorphs, type MorphFollower } from "./element_morphs";
import { sharedRegistry } from "./shared_registry";

/*
 * Minimal id primitives for wiring ARIA relationships.
 *
 * Accessible relationships such as `aria-describedby`, `aria-errormessage`,
 * `aria-labelledby`, and `aria-activedescendant` reference their targets by DOM
 * `id`. When a controller must establish such a relationship but the consumer's
 * markup left the target without an `id`, it needs to mint one that is stable for
 * the page's lifetime and guaranteed not to collide with another generated id.
 *
 * These helpers own *only* id generation/assignment. The linking policy (which
 * attribute, what order, when to add or remove it) stays in each controller —
 * this deliberately avoids a premature generic "ARIA linker" abstraction.
 */

/** The generated ids of the page, shared by every entry copy. */
interface GeneratedIds {
  /** Numbers the ids, so they are distinct even before their elements enter the document. */
  counter: number;
  /** The last id each element was given. */
  readonly given: WeakMap<Element, string>;
  /** Whether a file of the package already keeps the elements through the page's morphs. */
  followed: boolean;
}

const ids = sharedRegistry(
  "stimeo-ui.aria-ids.registry.v2",
  (): GeneratedIds => ({ counter: 0, given: new WeakMap(), followed: false }),
);

/**
 * Returns a unique, DOM-id-safe string of the form `` `${prefix}-${n}` `` where
 * `n` increases on each call.
 *
 * The counter alone guarantees uniqueness against other *generated* ids, but a
 * consumer-authored element could already own `` `${prefix}-${n}` ``. When a
 * `document` is available the candidate is therefore advanced until no element
 * with that id exists, so a generated id never collides with author markup
 * either — the minimal "id registry" guarantee these helpers exist to provide.
 *
 * @param prefix - Leading segment of the id (e.g. a controller's identifier).
 *   Defaults to `"stimeo"`.
 */
export function uniqueId(prefix = "stimeo"): string {
  let candidate: string;
  do {
    ids.counter += 1;
    candidate = `${prefix}-${ids.counter}`;
  } while (typeof document !== "undefined" && document.getElementById(candidate) !== null);
  return candidate;
}

/** The `id` of `element` where {@link ensureId} generated it, else `undefined`. */
function generatedId(element: Element): string | undefined {
  const id = ids.given.get(element);
  return id !== undefined && element.getAttribute("id") === id ? id : undefined;
}

/** Whether {@link ensureId} generated the `id` of `element`, which says nothing about its item. */
export function hasGeneratedId(element: Element): boolean {
  return generatedId(element) !== undefined;
}

/** The `id` the page or its author gave `element`, else `null`. */
export function authoredId(element: Element): string | null {
  return hasGeneratedId(element) ? null : element.getAttribute("id");
}

/** The elements whose generated id is off while a morph looks for their counterparts. */
const withoutId = new Set<Element>();

/** Gives `element` the generated id back that {@link takeIdsOff} took. */
function putIdBack(element: Element): void {
  if (withoutId.delete(element)) ensureId(element);
}

/** Takes the generated ids off `elements`, except one that the rendered page has too. */
function takeIdsOff(elements: Iterable<Element>, rendered: Element): readonly Element[] {
  const taken = [...elements].filter((element) => {
    const id = generatedId(element);
    const page = rendered.getRootNode() as Document | DocumentFragment | Element;
    return id !== undefined && !page.querySelector(`[id="${CSS.escape(id)}"]`);
  });
  // A morph that fails reports no end, and neither does one that is cancelled where the listener
  // on the window does not see it: by one that stops the event, or by a later one on the window.
  if (taken.length > 0) queueMicrotask(() => taken.forEach(putIdBack));
  for (const element of taken) {
    withoutId.add(element);
    element.removeAttribute("id");
  }
  return taken;
}

/** Keeps `element` its generated id, and lets the morph pair its children as {@link followMorphs} says. */
const keepGeneratedIds: MorphFollower = (element, rendered) => {
  // Turbo reports an attribute of an element that has left the page without naming the element,
  // so nothing could keep the id there: it waits for the end of the morph.
  if (element.isConnected) putIdBack(element);
  const keepsId = generatedId(element) !== undefined && !rendered.getAttribute("id");
  const taken = takeIdsOff(element.children, rendered);
  return { keeps: keepsId ? ["id"] : [], settle: () => taken.forEach(putIdBack) };
};

/**
 * Has the page's Turbo morphs treat an element with a generated id as one without any.
 *
 * The server does not know the id. The morph pairs no element that has an id with one that has
 * another or none: it would throw the element away, with the focus and the state inside, and
 * insert the server's. So the id is off while the morph pairs the children of the element's
 * parent. It is back before the element itself is rendered, and the morph leaves it there unless
 * the server renders an id of its own. Only what the morph reports of the parent and of the
 * children ahead of the element comes in between: observers and target callbacks run later.
 */
function followMorphs(): void {
  followElementMorphs("aria-ids", keepGeneratedIds);
  // A frame that reloads by morph announces itself with an event of its own.
  // @stimeoListenerLifetime document The generated ids of the page share it, and it holds only
  // the registry and the module functions that read it.
  document.addEventListener(
    "turbo:before-frame-morph",
    (event) => {
      const { newElement } = (event as CustomEvent<{ newElement: Element }>).detail;
      takeIdsOff((event.target as Element).children, newElement);
    },
    { capture: true },
  );
  // One that the page cancels has no end either, and the pass that an element ahead of it asked
  // for runs ahead of any microtask. The page has decided once the event is at the window.
  // @stimeoListenerLifetime document The generated ids of the page share it, and it holds only
  // the registry and the module functions that read it.
  window.addEventListener("turbo:before-morph-element", ({ target, defaultPrevented }) => {
    if (defaultPrevented) for (const child of (target as Element).children) putIdBack(child);
  });
}

/**
 * Returns `element`'s existing `id`, or assigns it a freshly generated
 * {@link uniqueId} (with the given `prefix`) and returns that. Idempotent: an
 * element that already has an id keeps it, so consumer-authored ids are never
 * overwritten. An element that lost the id it was given gets the same one again, unless
 * another element of the page has it.
 *
 * A Turbo morph keeps the element and the id, although the server does not render the id. An id
 * the server starts to render is taken over. Two morphs replace the element, and the next one
 * gets another id:
 *
 * - One that starts at the element, or at the content of its parent
 *   (`<turbo-stream action="update" method="morph">` on the parent): nothing announces it.
 * - The first one of a page that Turbo restored from its cache: its elements are copies, and
 *   their ids look like the author's.
 *
 * @param element - The element to read or stamp an `id` onto.
 * @param prefix - Prefix forwarded to {@link uniqueId} when one must be generated.
 * @returns The element's id (existing or newly assigned).
 */
export function ensureId(element: Element, prefix = "stimeo"): string {
  if (element.id) return element.id;
  const former = ids.given.get(element);
  const isFree = former !== undefined && !document.getElementById(former);
  const id = isFree ? former : uniqueId(prefix);
  ids.given.set(element, id);
  element.id = id;
  if (!ids.followed) {
    ids.followed = true;
    followMorphs();
  }
  return id;
}
