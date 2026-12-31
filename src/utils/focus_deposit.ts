import {
  canTakeFocus,
  closestInFlatTree,
  deepActiveElement,
  flatTreeContains,
  flatTreeParent,
  isRenderedForFocus,
  type TabStopElement,
} from "./focus_candidate";
import { ListenerSet } from "./listener_set";
import { focusTakenByMorph, forgetMorphFocus } from "./morph_focus";
import { sharedRegistry } from "./shared_registry";

/*
 * Where focus goes back to when the way there is closed for a while. A Turbo frame that is
 * loading holds focus back from its content, which is stale and about to be replaced: focus
 * inside it is taken out when the load starts, and a modal opened from inside it cannot return
 * focus when it closes during the load. Both leave their way back here, as one deposit of the
 * page, and the end of the load follows it — unless the user has moved on by then, a modal
 * took it over, or Turbo has replaced the page and the frame did not go on to the next one.
 */

/** One place on a way back: an element, and where to look for the one that replaces it. */
export interface FocusOrigin {
  readonly element: HTMLElement;
  readonly id: string;
  /** The frames around the element when it was recorded, innermost first. */
  readonly frames: readonly Element[];
}

/** The way back that waits, with the end of its wait. */
interface FocusDeposit {
  origins: readonly FocusOrigin[];
  /** Drops the deposit and the listeners that watch over it. */
  readonly forget: () => void;
}

/** Shared by every separately imported copy, and read and set through its fields alone. */
const page = sharedRegistry("stimeo-ui.focus-deposit.registry.v1", () => ({
  /** The frames that hold focus back from their content now. */
  holding: new WeakSet<Element>(),
  deposit: null as FocusDeposit | null,
}));

/**
 * Records `element` as a place to go back to, with the frames around it: each Turbo frame, and
 * whatever else holds focus back from its content now.
 */
export function focusOrigin(element: HTMLElement): FocusOrigin {
  const frames: Element[] = [];
  for (let node = flatTreeParent(element); node; node = flatTreeParent(node)) {
    if (node.localName === "turbo-frame" || page.holding.has(node)) frames.push(node);
  }
  return { element, id: element.id, frames };
}

/**
 * The element that holds focus, then the open shadow hosts around it, innermost first. Empty
 * when nothing holds focus: `<body>`, the default active element, is treated as nothing.
 */
export function focusedOrigins(): FocusOrigin[] {
  const path: FocusOrigin[] = [];
  let active = deepActiveElement(document);
  while (active) {
    if (active instanceof HTMLElement && active !== document.body) path.push(focusOrigin(active));
    const root = active.getRootNode();
    active = root instanceof ShadowRoot ? root.host : null;
  }
  return path;
}

/** The recorded element while it is on the page, else the one with its id in a frame around it. */
function resolve({ element, id, frames }: FocusOrigin): TabStopElement | null {
  if (element.isConnected) return element;
  if (!id) return null;
  for (const frame of frames) {
    const replacement = frame.isConnected && frame.querySelector(`#${CSS.escape(id)}`);
    if (replacement) return replacement as TabStopElement;
  }
  return null;
}

/** Whether a frame that is loading holds focus back from this place. */
const isHeld = ({ frames }: FocusOrigin): boolean =>
  frames.some((frame) => page.holding.has(frame));

/**
 * Focuses the first of `origins` that is on the page, or replaced by an element with its id in
 * a frame around it, that no loading frame holds back, that can take focus and is rendered,
 * and that `focus()` moves focus to (or that a focus listener sends elsewhere).
 *
 * @param superseded - Asked before each attempt; `true` when a focus listener settled where
 *   focus goes, which ends the search.
 * @returns Whether focus is settled.
 */
export function focusFirst(
  origins: Iterable<FocusOrigin>,
  options: FocusOptions = {},
  superseded: () => boolean = () => false,
): boolean {
  for (const origin of origins) {
    if (superseded()) return true;
    const element = isHeld(origin) ? null : resolve(origin);
    if (!element || !canTakeFocus(element) || !isRenderedForFocus(element)) continue;
    const before = deepActiveElement(document);
    element.focus(options);
    const after = deepActiveElement(document);
    if (after === element || after !== before) return true;
  }
  return false;
}

/**
 * Whether focus is nowhere a user could be: on nothing, or on an element that is hidden,
 * `inert` or not rendered, where some engines leave it. An element that a morph has the focus off
 * until it is over counts as nothing too where it is disabled now, as it cannot have it back.
 *
 * @param leaving - A container about to go, inside which focus does not count either.
 */
export function isFocusLost(leaving: Element | null = null): boolean {
  const active = deepActiveElement(document) as TabStopElement | null;
  if (!active || active === document.body || active === document.documentElement) return true;
  if (leaving && flatTreeContains(leaving, active)) return true;
  return (
    !!closestInFlatTree(active, "[hidden], [inert]") ||
    !isRenderedForFocus(active) ||
    (!!focusTakenByMorph(document) && !canTakeFocus(active))
  );
}

/** What Turbo says of the page it is about to show. */
interface PageRender {
  readonly renderMethod?: string;
  readonly newBody?: HTMLElement;
}

/** Whether Turbo carries `element` into `body`, in a permanent element both pages have. */
function isCarried(element: Element, body: HTMLElement): boolean {
  for (let node: Element | null = element; node; node = flatTreeParent(node)) {
    if (!node.id || !node.hasAttribute("data-turbo-permanent")) continue;
    if (body.querySelector(`#${CSS.escape(node.id)}[data-turbo-permanent]`)) return true;
  }
  return false;
}

/**
 * Leaves a way back for the end of a load, ahead of one that already waits; no-op when no
 * loading frame holds back any part of it. It waits until the user moves on — focus reaches an
 * element or the page is pressed — or Turbo replaces the page: what is left then is the part
 * that a loading frame Turbo carries to the next page holds back, so nothing keeps the
 * elements of the page that leaves from being released.
 */
export function depositFocus(origins: readonly FocusOrigin[]): void {
  // What holds a place back now can be another element than a Turbo frame it was recorded in.
  const current = origins.map((origin) =>
    origin.element.isConnected ? focusOrigin(origin.element) : origin,
  );
  if (!current.some(isHeld)) return;
  const waiting = [...current, ...takeDeposit()];
  const watch = new ListenerSet();
  const forget = (): void => {
    watch.dispose();
    page.deposit = null;
  };
  const deposit: FocusDeposit = { origins: waiting, forget };
  page.deposit = deposit;
  watch.add(document, "focusin", forget, { capture: true });
  watch.add(document, "pointerdown", forget, { capture: true, passive: true });
  watch.add(document, "turbo:before-render", (event) => {
    const { renderMethod, newBody } = (event as CustomEvent<PageRender | null>).detail ?? {};
    if (renderMethod === "morph") return;
    deposit.origins = deposit.origins
      .map((origin) => ({
        ...origin,
        frames: origin.frames.filter((frame) => newBody && isCarried(frame, newBody)),
      }))
      .filter(isHeld);
    if (deposit.origins.length === 0) forget();
  });
}

/** Takes over the way back that waits, which is then the caller's to follow; empty with none. */
export function takeDeposit(): readonly FocusOrigin[] {
  const origins = page.deposit?.origins ?? [];
  page.deposit?.forget();
  return origins;
}

/**
 * Holds focus back from the content of `frame` for the length of a load, and takes focus out
 * of it, to be followed by {@link releaseFocus}. Focus on the frame itself stays.
 */
export function holdFocus(frame: HTMLElement): void {
  page.holding.add(frame);
  const inside = focusedOrigins().filter(
    ({ element }) => element !== frame && flatTreeContains(frame, element),
  );
  depositFocus(inside);
  if (inside.length === 0) return;
  inside[0]?.element.blur();
  // One that a morph took focus off has none to put down, and would have it back after the morph.
  forgetMorphFocus();
}

/**
 * Ends the hold of `frame`, and the wait of a way back into it. With `restore`, focus follows
 * that way back when nothing else has it, without scrolling the page. While another loading
 * frame still holds it back, the wait goes on.
 */
export function releaseFocus(frame: HTMLElement, restore: boolean): void {
  page.holding.delete(frame);
  const origins = takeDeposit();
  if (restore && (!isFocusLost() || focusFirst(origins, { preventScroll: true }))) return;
  depositFocus(origins);
}
