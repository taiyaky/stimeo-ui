import { openLayerRegions } from "./escape_layer";
import {
  canTakeFocus,
  deepActiveElement,
  flatTreeContains,
  flatTreeParent,
  isRenderedForFocus,
  isTabStop,
  isUncheckedRadioInCheckedGroup,
  type TabStopElement,
  tabStopsWithin,
} from "./focus_candidate";
import type { FocusTrap } from "./focus_trap";
import { sharedRegistry } from "./shared_registry";
import type { StateRegionsOptions } from "./state_regions";
import type { TemporaryFocus } from "./temporary_focus";
import { type TrapEntry, trapRegistries } from "./trap_registry";

type Leaving = (candidate: Element) => boolean;
type Destination = TabStopElement | null | undefined;
interface RetreatOptions {
  readonly temporary?: TemporaryFocus;
  readonly preventScroll?: boolean;
}

/** A copy retains the request to hide, but has no controller to supply a destination. */
export function retreatFromCopy(region: HTMLElement): void {
  retreatFocus(region, [], { preventScroll: true });
}

/** A covered region can outlive both its target declaration and its controller connection. */
export function focusRegions(
  whenTrue: () => readonly HTMLElement[],
  connected: () => boolean,
  beforeHide: (region: HTMLElement) => void,
): StateRegionsOptions {
  return {
    whenTrue,
    beforeHide,
    restoredHide: retreatFromCopy,
    beforeRestore(region, fallback) {
      if (connected() && whenTrue().includes(region)) beforeHide(region);
      else if (fallback) fallback(region);
      else retreatFromCopy(region);
    },
  };
}

/** Each connected stack supplies its live exit state across separately bundled entries. */
const exits = sharedRegistry(
  "stimeo-ui.retreat-focus.registry.v1",
  () => new WeakMap<Element, Set<Leaving>>(),
);

/**
 * The exit checks registered on `root`, scoped to its lifetime. Each owner adds and removes its
 * own; a check answers for every element inside `root`.
 */
export function exitChecks(root: Element): Set<Leaving> {
  const checks = exits.get(root) ?? new Set<Leaving>();
  exits.set(root, checks);
  return checks;
}

/**
 * Whether `candidate` is, or sits inside, something on its way out: a part whose exit transition
 * still runs, a notification being dismissed, or a subtree focus is being moved out of. It
 * answers for every controller of the page and through shadow boundaries.
 */
export function isLeaving(candidate: Element): boolean {
  for (let node: Element | null = candidate; node; node = flatTreeParent(node)) {
    for (const check of exits.get(node) ?? []) {
      if (check(candidate)) return true;
    }
  }
  return false;
}

/**
 * Whether a modal asked for now would open in content that is away: `host` has left the page, or
 * `surface` sits inside something `hidden` or on its way out. It would lock the page and make
 * the rest of it `inert` around a dialog nobody can see, so the caller stays closed. It reads
 * through shadow boundaries.
 *
 * @param host - The caller's element.
 * @param surface - What the caller is about to show; while there is none, `host` stands for it.
 * @param own - What the caller hides and shows itself, whose state says nothing about the place.
 */
export function isConcealed(
  host: Element,
  surface: Element | null | undefined,
  own: readonly (Element | null | undefined)[] = [surface],
): boolean {
  if (!host.isConnected) return true;
  const shown = surface ?? host;
  for (let node: Element | null = shown; node; node = flatTreeParent(node)) {
    if (own.includes(node)) continue;
    if (node.hasAttribute("hidden")) return true;
    for (const check of exits.get(node) ?? []) {
      if (check(shown)) return true;
    }
  }
  return false;
}

/**
 * Runs `run` while `roots` are known as leaving: nothing hands focus to a control inside them,
 * and no modal opens there. For the part of an exit that calls out to the page before the
 * element is hidden.
 */
export function whileLeaving(roots: readonly Element[], run: () => void): void {
  const inProgress = () => true;
  for (const root of roots) exitChecks(root).add(inProgress);
  try {
    run();
  } finally {
    for (const root of roots) exitChecks(root).delete(inProgress);
  }
}

/** The modals open inside `places`, the most recently opened last, without the caller's `own`. */
export function modalsWithin(
  places: readonly (Element | null | undefined)[],
  own?: TrapEntry,
): TrapEntry[] {
  return (trapRegistries.get(document)?.stack ?? []).filter((trap) => {
    const container = trap === own ? null : trap.container();
    return container && places.some((place) => place && flatTreeContains(place, container));
  });
}

/**
 * Closes the modals open inside `places`, elements the caller is about to hide or remove: a
 * modal left open in content that is away keeps the page locked and `inert` with nothing on
 * screen to close it. Each closes the way its own controller closes it, the most recently
 * opened first, and returns focus on its way, so the caller moves focus out afterwards. Only
 * the modals open at the call are closed; while they close, none opens inside `places`.
 *
 * Their listeners run before this returns and can move the caller too, so the caller reads its
 * own state again after the call.
 *
 * @param places - What is about to go; an absent one is left out.
 * @param own - The caller's own trap, when it is a modal itself.
 * @returns Whether one was open, so listeners have run.
 */
export function dismissWithin(
  places: readonly (Element | null | undefined)[],
  own?: TrapEntry,
): boolean {
  const going = places.filter((place) => !!place);
  const inside = modalsWithin(going, own);
  whileLeaving(going, () => {
    for (const trap of inside.reverse()) {
      if (trapRegistries.get(document)?.stack.includes(trap)) trap.dismiss();
    }
  });
  return inside.length > 0;
}

/** A handler can close the destination or move focus to another safe control. */
function focus(
  element: TabStopElement,
  preventScroll: boolean,
  temporary?: TemporaryFocus,
): boolean {
  if (temporary) temporary.focus(element, preventScroll);
  else element.focus({ preventScroll });
  const doc = element.ownerDocument;
  const active = deepActiveElement(doc);
  return !!active && active !== doc.body && active !== doc.documentElement && !isLeaving(active);
}

/**
 * Closes the modals open inside a subtree before dismissal ({@link dismissWithin}), then moves
 * focus out of it, leaving focus elsewhere alone.
 * Tries the explicit destination, then following Tab stops in document order,
 * then preceding stops in reverse order, and finally the document body. Inside an open layer
 * the stops of that layer come before the rest of the page ({@link destinationsFrom}).
 * A listener of a modal closed there can turn the owner of the loan off: nothing would return
 * the loan then, so only destinations that take focus on their own are left.
 *
 * @param root - The subtree about to be dismissed.
 * @param fallback - A destination or ordered alternatives, including negative-tabindex elements.
 * @param options - A focus loan for preferred destinations and scroll behavior for every move.
 */
export function retreatFocus(
  root: Element,
  fallback: Destination | readonly Destination[],
  options: RetreatOptions = {},
): void {
  const { temporary, preventScroll } = options;
  const generation = temporary?.generation;
  dismissWithin([root]);
  const doc = root.ownerDocument;
  if (!flatTreeContains(root, deepActiveElement(doc))) return;
  const lender = temporary?.generation === generation ? temporary : undefined;
  // A focus handler can dismiss the destination before this exit has started.
  whileLeaving([root], () =>
    moveFocus(root, Array.isArray(fallback) ? fallback : [fallback], {
      temporary: lender,
      preventScroll,
    }),
  );
}

/**
 * Readies `places`, which the caller is about to hide together: closes the modals open inside
 * them, then moves focus out of them all, to `fallback` or the nearest control. As with
 * {@link dismissWithin}, the caller reads its own state again after the call.
 */
export function leavePlaces(
  places: readonly (HTMLElement | null | undefined)[],
  fallback: Destination | readonly Destination[] = null,
): void {
  const going = places.filter((place) => !!place);
  dismissWithin(going);
  whileLeaving(going, () => {
    for (const place of going) retreatFocus(place, fallback);
  });
}

/**
 * Readies `places`, which the owner of `trap` is about to hide: closes the modals open inside
 * them, then moves focus out, to `fallback` or the nearest control. While the trap is active it
 * leaves focus where it is: the trap takes focus along when it moves onto another container,
 * and back to the opener when it is released.
 */
export function vacate(
  trap: FocusTrap,
  fallback: HTMLElement | null,
  ...places: (HTMLElement | null)[]
): void {
  const going = places.filter((place) => place !== null);
  trap.dismissWithin(...going);
  if (!trap.active) leavePlaces(going, fallback);
}

/** Whether no state of `element`, and nothing it sits in, keeps focus from it. */
const isAvailable = (element: TabStopElement): boolean =>
  canTakeFocus(element) && isRenderedForFocus(element);

/**
 * Where focus can go from `root`, the best first: the following Tab stops of the page in
 * document order, then the preceding ones in reverse. The open layers around `root` come ahead
 * of the page, the innermost first, because a layer can close when focus leaves it and a
 * dismissal inside takes nothing else away: each gives its own stops in the same order, then
 * the nearest element around `root` that a script can focus. A modal that keeps the rest of
 * the page `inert` ends that walk, since the order of the page is inside it already.
 */
export function destinationsFrom(root: Element): Set<HTMLElement> {
  const doc = root.ownerDocument;
  const stops = tabStopsWithin(doc).filter((stop) => !isUncheckedRadioInCheckedGroup(stop));
  const towards = (direction: number) =>
    stops.filter((stop) => root.compareDocumentPosition(stop) & direction);
  const page = [
    ...towards(Node.DOCUMENT_POSITION_FOLLOWING),
    ...towards(Node.DOCUMENT_POSITION_PRECEDING).reverse(),
  ];
  const traps = trapRegistries.get(doc)?.stack ?? [];
  const modals: (Element | null)[] = traps
    .filter((trap) => trap.isolated)
    .map((trap) => trap.container());
  const regions = openLayerRegions(doc);
  const around: HTMLElement[] = [];
  const nearest: HTMLElement[] = [];
  let node = flatTreeParent(root);
  for (; node && !modals.includes(node); node = flatTreeParent(node)) {
    const place = node;
    if (place instanceof HTMLElement && place.hasAttribute("tabindex") && isAvailable(place)) {
      around.push(place);
    }
    if (!regions.has(place)) continue;
    nearest.push(...page.filter((stop) => flatTreeContains(place, stop)), ...around);
  }
  return new Set([...nearest, ...page]);
}

/** Keeps the same exclusion rule for an explicit destination and every other one. */
function moveFocus(
  root: Element,
  preferred: readonly Destination[],
  { temporary, preventScroll = false }: RetreatOptions,
): void {
  const doc = root.ownerDocument;
  for (const target of new Set(preferred)) {
    if (!target || isLeaving(target)) continue;
    if (
      !temporary &&
      target instanceof HTMLElement &&
      !target.hasAttribute("tabindex") &&
      !isTabStop(target)
    )
      continue;
    if (!isAvailable(target)) continue;
    if (focus(target, preventScroll, temporary)) return;
  }

  for (const candidate of destinationsFrom(root)) {
    if (preferred.includes(candidate) || isLeaving(candidate)) continue;
    if (focus(candidate, preventScroll)) return;
  }

  doc.body.focus({ preventScroll });
  const remaining = deepActiveElement(doc);
  if (
    (remaining instanceof HTMLElement || remaining instanceof SVGElement) &&
    isLeaving(remaining)
  ) {
    remaining.blur();
  }
}
