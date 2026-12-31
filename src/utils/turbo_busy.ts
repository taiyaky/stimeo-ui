/**
 * Takes off `element` the `aria-busy` of a Turbo request that a copy of the page kept.
 *
 * Turbo marks a form or a `<turbo-frame>` `aria-busy="true"` while its request runs, over
 * whatever its author wrote, and takes the attribute off when the request ends. That end never
 * comes on a copy taken in between, so the mark there is neither the author's value nor
 * anything a later request accounts for. Call it once the connection knows that the work it
 * found on the element is not its own.
 */
export function dropCopiedBusy(element: Element): void {
  const marked = element instanceof HTMLFormElement || element.localName === "turbo-frame";
  if (marked && element.getAttribute("aria-busy") === "true") element.removeAttribute("aria-busy");
}
