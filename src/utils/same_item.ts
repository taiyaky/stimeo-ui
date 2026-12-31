import { hasGeneratedId } from "./aria_ids";

/**
 * Whether `next`, which a morph renders into `element` or which takes its place, stands for the
 * item `element` stood for: they carry the same `id` and the same `data-value`, and at least one
 * of the two. Where a component generated the `id` of either, the `data-value` alone tells it: the
 * server does not render that `id`.
 *
 * Nothing else tells it. Turbo renders the next item into the element of one that has no `id`: a
 * row of a list whose first row went, and just as well the only element of its kind on a page that
 * moves on from one item to the next. A state carried over there answers for another item, down to
 * the button that has focus in a panel left open, so two elements without either are two items.
 */
export function isSameItem(element: Element, next: Element): boolean {
  const keys = itemKeys(element, next);
  return (
    keys.length > 0 && keys.every((name) => element.getAttribute(name) === next.getAttribute(name))
  );
}

/**
 * Whether something tells `next` to stand for another item than `element`: both carry an `id` or a
 * `data-value`, and not the same one. What only one of them carries tells nothing, as the `id` of
 * a row the server has saved. For what stays unless it is known to be another one's.
 */
export function isOtherItem(element: Element, next: Element): boolean {
  return itemKeys(element, next).some((name) => {
    const [before, after] = [element.getAttribute(name), next.getAttribute(name)];
    return before && after && before !== after;
  });
}

/** The attributes that identify the item of either. */
function itemKeys(element: Element, next: Element): string[] {
  const isGenerated = hasGeneratedId(element) || hasGeneratedId(next);
  return (isGenerated ? ["data-value"] : ["id", "data-value"]).filter(
    (name) => element.getAttribute(name) || next.getAttribute(name),
  );
}
