import type { Controller } from "@hotwired/stimulus";
import { sharedRegistry } from "./shared_registry";

/** The controller a lease writes for, as far as a morph asks about it. */
export type LeaseHost = Pick<Controller, "application" | "element" | "identifier">;

/** What a follower does with one element Turbo is about to render again. */
export interface ElementMorph {
  /** The attributes the morph leaves as they are. */
  readonly keeps: readonly string[];
  /** Runs once the element and its content are rendered, with the element it was rendered from. */
  readonly settle: (rendered: Element) => void;
}

/** Answers for an element about to be rendered from another; `undefined` for one it ignores. */
export type MorphFollower = (element: Element, rendered: Element) => ElementMorph | undefined;

/** The followers of the document's morphs by name, and what the current ones leave alone. */
interface ElementMorphRegistry {
  readonly followers: Map<string, MorphFollower>;
  readonly morphs: WeakMap<Element, { readonly keeps: Set<string>; readonly all: ElementMorph[] }>;
}

const registry = sharedRegistry(
  "stimeo-ui.element-morphs.registry.v1",
  (): ElementMorphRegistry => ({ followers: new Map(), morphs: new WeakMap() }),
);

/** The element an event of a morph reports and the one it is rendered from. */
function elementsOf(event: Event): readonly [Element, Element] | undefined {
  const { currentElement = event.target, newElement } =
    (event as CustomEvent<{ currentElement?: unknown; newElement?: unknown } | null>).detail ?? {};
  return newElement instanceof Element ? [currentElement as Element, newElement] : undefined;
}

/** The followers' answers for `element`; `undefined` where every one ignores it, as most are. */
function ask(element: Element, rendered: Element): ElementMorph[] | undefined {
  let answers: ElementMorph[] | undefined;
  for (const follower of registry.followers.values()) {
    const answer = follower(element, rendered);
    if (answer) answers = [...(answers ?? []), answer];
  }
  return answers;
}

/**
 * Asks `follower` about every element a Turbo morph renders again, for the document's life. The
 * files of the package share the page's listeners, and a `name` is answered for once, by
 * whichever file's copy of the utility comes first.
 *
 * Turbo announces an element with `turbo:before-morph-element`, asks for each of its attributes
 * with `turbo:before-morph-attribute`, and reports it with `turbo:morph-element` once its content
 * is rendered too. A follower that keeps an attribute does so by cancelling its event: writing the
 * value back afterwards would be too late for a `tabindex` that holds focus. The capture phase
 * comes before a listener on the element, or on anything between it and the document. An event
 * that names no `currentElement` was dispatched on the element it reports, and an element that
 * was not announced is asked about when it is reported.
 */
export function followElementMorphs(name: string, follower: MorphFollower): void {
  const { followers, morphs } = registry;
  if (followers.has(name)) return;
  followers.set(name, follower);
  if (followers.size > 1) return;
  const listen = (type: string, listener: (event: Event) => void) =>
    // @stimeoListenerLifetime document Every lease of the page shares the three, and they hold
    // only the registry and the module functions that read it.
    document.addEventListener(type, listener, { capture: true });
  listen("turbo:before-morph-element", (event) => {
    const elements = elementsOf(event);
    if (!elements) return;
    const all = ask(...elements);
    // Without an answer, the one to a morph the page cancelled is still dropped.
    if (all) morphs.set(elements[0], { keeps: new Set(all.flatMap(({ keeps }) => keeps)), all });
    else morphs.delete(elements[0]);
  });
  listen("turbo:before-morph-attribute", (event) => {
    const { detail } = event as CustomEvent<{ readonly attributeName: string }>;
    const kept = morphs.get(event.target as Element)?.keeps;
    if (kept?.has(detail.attributeName)) event.preventDefault();
  });
  listen("turbo:morph-element", (event) => {
    const elements = elementsOf(event);
    if (!elements) return;
    const [element, rendered] = elements;
    const all = morphs.get(element)?.all ?? ask(element, rendered);
    morphs.delete(element);
    for (const { settle } of all ?? []) settle(rendered);
  });
}

/**
 * Whether `host` is connected to its element. Stimulus answers for the controller itself, so an
 * application that unloaded it, or whose root the element has left, no longer names it, while the
 * element and all that was written on it can stay in the document. A controller whose element a
 * morph moves is still connected all through that morph.
 */
export function isConnected(host: LeaseHost): boolean {
  const { application, element, identifier } = host;
  return application.getControllerForElementAndIdentifier(element, identifier) === host;
}

/**
 * Whether `element` has gone over from `host` to another controller of its kind: it is outside
 * `host`'s element, and in the element of another one with the same identifier. Turbo moves an
 * element with an `id` into the container it renders for the next item before it announces it,
 * and Stimulus reports that only once the morph is over, so `host` is still connected then. What
 * it wrote says nothing about the item of the other one. An element outside `host` that is in no
 * other one's, such as the page's root or content rendered into the body, is one it writes for
 * from there.
 */
export function isHandedOver(
  { element: former, identifier }: LeaseHost,
  element: Element,
): boolean {
  return !former.contains(element) && !!element.closest(`[data-controller~="${identifier}"]`);
}
