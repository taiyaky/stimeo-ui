// @ts-expect-error Turbo publishes no type declarations; the shape it is used at is stated below.
import * as untypedTurbo from "@hotwired/turbo";

/** The part of Turbo's untyped ESM build the morph tests drive. */
const turbo = untypedTurbo as {
  /** Morphs `currentElement` into `newElement`, dispatching Turbo's morph events. */
  morphElements(currentElement: Element, newElement: Element): void;
  /** Morphs what is in `currentElement` into what is in `newElement`. */
  morphChildren(currentElement: Element, newElement: Element): void;
  readonly config: { readonly drive: { enabled: boolean } };
};

// Turbo follows the links of the page once it is imported, and no server answers a test here.
turbo.config.drive.enabled = false;

/** Morphs `element` in place into `rendered`, as Turbo does with an element the server rendered. */
export function morphElement(element: Element, rendered: Element): void {
  turbo.morphElements(element, rendered);
}

/** Morphs what `element` holds into what `rendered` does, as the stream action `update` does. */
export function morphContent(element: Element, rendered: Element): void {
  turbo.morphChildren(element, rendered);
}

/**
 * Morphs `element` in place into the server's current markup for it: the same content under
 * `attributes` alone, plus the id Turbo matches elements by. A `null` value leaves the
 * attribute out.
 */
export function morphAttributes(
  element: Element,
  attributes: Readonly<Record<string, string | null>> = {},
): void {
  const rendered = document.createElement(element.localName);
  if (element.id) rendered.id = element.id;
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== null) rendered.setAttribute(name, value);
  }
  rendered.innerHTML = element.innerHTML;
  turbo.morphElements(element, rendered);
}
