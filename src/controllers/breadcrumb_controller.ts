import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { tabStopsWithin } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { LayoutObserver } from "../utils/layout_observer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Sub-pixel tolerance (px) applied to the overflow comparison.
 *
 * Fractional layout metrics (zoom, `border-box` rounding, fractional font
 * metrics) routinely make `scrollWidth` exceed `clientWidth` by a fraction of a
 * pixel on a trail that visually fits, which would collapse it for no reason.
 */
const OVERFLOW_EPSILON = 1;

/** The elements a measurement reads and writes. */
interface Disclosure {
  readonly list: HTMLElement;
  readonly ellipsis: HTMLElement;
}

/**
 * Headless, accessible responsive breadcrumb behavior.
 *
 * Markup contract (identifier: `stimeo--breadcrumb`):
 *   <nav data-controller="stimeo--breadcrumb" aria-label="Breadcrumb">
 *     <ol data-stimeo--breadcrumb-target="list">
 *       <li><a href="/">Home</a></li>
 *       <li data-stimeo--breadcrumb-target="ellipsis" hidden>
 *         <button id="bc-more" type="button" aria-expanded="false"
 *                 aria-controls="bc-a bc-b" aria-label="Show full path"
 *                 data-stimeo--breadcrumb-target="trigger"
 *                 data-action="click->stimeo--breadcrumb#toggle">…</button>
 *       </li>
 *       <li id="bc-a" data-stimeo--breadcrumb-target="collapsible"><a href="/a">Section A</a></li>
 *       <li id="bc-b" data-stimeo--breadcrumb-target="collapsible"><a href="/a/b">Sub B</a></li>
 *       <li><a href="/a/b/c" aria-current="page">Item C</a></li>
 *     </ol>
 *   </nav>
 *
 * Implements the WAI-ARIA APG **Breadcrumb** pattern. The base structure (`nav`
 * + `ol` + `aria-current="page"`) lives in the markup; this controller adds the
 * responsive behavior: when the trail overflows its container it collapses the
 * author-marked middle items behind a disclosure (`…`) button, which expands
 * them back on demand.
 *
 * `toggle` dispatches `{ expanded: boolean }`.
 *
 * @remarks
 * Behavior only — the consumer owns separators (CSS) and the look. The items to
 * collapse are the author-marked `collapsible` targets (the source of truth),
 * placed between the leading and trailing items that must always stay visible.
 *
 * Behavior provided:
 * - Detects overflow via a shared layout observer (element + viewport resize) and a
 *   `MutationObserver` on the list (content edits, Turbo Stream / morph item
 *   swaps); the public `update` action re-measures on demand.
 * - While overflowing and not expanded, hides the `collapsible` items and shows
 *   the `ellipsis` item; when it fits, shows everything, hides the ellipsis and
 *   resets the expanded state (so a later collapse starts collapsed).
 * - The disclosure `trigger` toggles `aria-expanded` and the collapsed items,
 *   dispatching `stimeo--breadcrumb:toggle`. `toggle` acts if the last measured
 *   trail overflowed, including when the disclosure is temporarily absent.
 *
 * Layout requirements the behavior depends on:
 * - **The list must not wrap** (`white-space: nowrap` / `flex-wrap: nowrap`). A
 *   wrapping list grows in height instead of scroll width, so
 *   `scrollWidth === clientWidth` always holds and overflow is never detected.
 * - **The list width must follow its container** (no shrink-to-fit / intrinsic
 *   width). Overflow is re-measured synchronously inside the resize
 *   notification, so a list that widens to its content would never report
 *   overflow. There is deliberately no debounce: the pass is one write → one
 *   forced read → one write on a single element.
 * - Consumers must not neutralize `[hidden]` (e.g. `display: inline-flex` on the
 *   items wins over the UA's `[hidden] { display: none }`); collapsing is
 *   expressed exclusively through the `hidden` attribute.
 *
 * The disclosure borrows `hidden` on the items and ellipsis, and `aria-expanded`
 * on the trigger. An element that leaves those targets gets its authored value
 * back, including when the identifier is removed from a trail that stays in the
 * document. Moves within the same target scope and removal of the whole trail
 * preserve its state, so Turbo can restore the disclosure as the user left it.
 *
 * A Turbo morph leaves the trail as the user left it while the server renders the `aria-expanded`
 * it rendered before, and takes another one over silently. The trigger must retain all its authored
 * identity keys (`id` and `data-value`), with at least one present. A trigger with neither key
 * starts from the server state because it may represent another trail.
 *
 * A consumer that also wants to own `hidden` on the same element (for a reason of
 * its own) is not supported: the overflow measurement clears it on every pass to
 * read the expanded width.
 *
 * Focus safety: hiding the element the user is standing on would drop focus to
 * `<body>`. Before a collapse, the controller records whether an item holds focus,
 * applies visibility, then moves that focus to the disclosure `trigger`. Before the
 * ellipsis is hidden, focus in it goes to the first of the items shown in its place.
 *
 * **Fail-safe when the disclosure is incomplete.** Collapsing needs all of
 * `list`, one `collapsible`, `ellipsis`, and `trigger`; miss any and the trail
 * degrades to a plain APG breadcrumb (every item visible, ellipsis hidden,
 * `aria-expanded="false"`). Hiding the middle items
 * with no control that can reveal them puts the path out of reach for good — a
 * too-wide trail is the cheaper failure. The logical expanded state remains
 * available to the next complete disclosure.
 */
export class BreadcrumbController extends Controller<HTMLElement> {
  static override targets = ["list", "collapsible", "ellipsis", "trigger"];
  static actions = ["toggle", "update"] as const;
  static events = ["toggle"] as const;

  declare readonly listTargets: HTMLElement[];
  declare readonly collapsibleTargets: HTMLElement[];
  declare readonly ellipsisTargets: HTMLElement[];
  declare readonly triggerTargets: HTMLElement[];

  /** Guards target callbacks that can fire outside the connected window. */
  #connected = false;
  /** Whether the last complete trail measurement overflowed its container. */
  #overflowing = false;
  /** Whether the user has expanded the collapsed items via the disclosure. */
  #expanded = false;
  /** What the server rendered last as the trigger's state; `null` before the first connection. */
  #declared: boolean | null = null;
  /** The list element currently observed (resize + mutations), if any. */
  #observedList: HTMLElement | null = null;
  #listMutations: MutationObserver | null = null;
  readonly #hidden = new SurfaceLease(this, (part) => retreatFocus(part, null));
  readonly #triggerExpanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Shows the state again once after a morph, or takes over the server's. */
  readonly #morphs = new MorphRenderWatcher(() => {
    this.#resolveExpanded(true);
    this.#render();
  });
  /** The list that is measured, and the earlier ones still held. */
  readonly #lists = new HeldTarget(this, "list", () => this.listTargets);
  /** The ellipsis and the trigger that show the state, and the earlier ones still held. */
  readonly #ellipses = new HeldTarget(
    this,
    "ellipsis",
    () => this.ellipsisTargets,
    (ellipsis) => this.#hidden.return(ellipsis),
  );
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => this.#triggerExpanded.return(trigger),
  );
  readonly #layout = new LayoutObserver(() => this.update());

  readonly #onListMutation = (): void => {
    this.update();
  };

  /** Starts observing for overflow and renders the initial state. */
  override connect(): void {
    this.#connected = true;
    this.#lists.connect();
    this.#ellipses.connect();
    this.#triggers.connect();
    this.#overflowing = false;
    this.#resolveExpanded();
    this.#layout.observeViewport();
    this.#syncListObservation();
    this.#morphs.observe(this.element);
    this.update();
  }

  /** Releases the resize/mutation observation (Turbo navigation included). */
  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#stopObservingList();
    this.#layout.disconnect();
  }

  listTargetConnected(): void {
    this.#resync();
  }

  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
    this.#resync();
  }

  collapsibleTargetConnected(): void {
    this.#resync();
  }

  /**
   * Re-measures when an `ellipsis` target arrives. The `ellipsis` and `trigger`
   * targets form the disclosure set, a precondition for collapsing at all, so they
   * need the same watching the list and items get: without their callbacks a swap
   * that breaks or completes the set would only take effect at the next resize or
   * list mutation, which may never come.
   */
  ellipsisTargetConnected(): void {
    this.#resync();
  }

  /** Re-measures when an `ellipsis` target leaves the disclosure set. */
  ellipsisTargetDisconnected(element: HTMLElement): void {
    this.#ellipses.depart(element);
    this.#resync();
  }

  /** Re-measures when a `trigger` target joins the disclosure set. */
  triggerTargetConnected(): void {
    this.#resync();
  }

  /** Re-measures when a `trigger` target leaves the disclosure set. */
  triggerTargetDisconnected(element: HTMLElement): void {
    this.#triggers.depart(element);
    this.#resync();
  }

  /** Hands `hidden` back before re-measuring the remaining targets. */
  collapsibleTargetDisconnected(element: HTMLElement): void {
    if (!this.scope.containsElement(element) || !this.collapsibleTargets.includes(element)) {
      this.#hidden.return(element);
    }
    this.#resync();
  }

  /**
   * Expands or re-collapses the trail and dispatches `toggle`.
   *
   * A trail that fits has nothing to expand. A temporarily incomplete
   * disclosure can still change the state established by its last measurement.
   */
  toggle(): void {
    if (!this.#connected || !this.#overflowing) return;
    this.#resolveExpanded();
    const expanded = !this.#expanded;
    if (!expanded) dismissWithin(this.collapsibleTargets);
    // A listener of a modal closed there can collapse the trail itself.
    if (this.#expanded === expanded) return;
    this.#expanded = expanded;
    this.#render();
    this.dispatch("toggle", { detail: { expanded: this.#expanded } });
  }

  /**
   * Re-measures overflow and re-renders. Wired to resizes and list mutations;
   * exposed as an action so consumers can re-measure after a change the
   * observers cannot see (e.g. a web font swap that only alters text width).
   */
  update(): void {
    if (!this.#connected) return;
    const disclosure = this.#disclosure();
    if (disclosure) {
      this.#overflowing = this.#measureOverflow(disclosure);
      if (!this.#overflowing) this.#expanded = false;
    }
    this.#render();
  }

  /** The list and the ellipsis, or `null` while a target the disclosure needs is missing. */
  #disclosure(): Disclosure | null {
    const list = this.#lists.resolve();
    const ellipsis = this.#ellipses.resolve();
    if (!list || !ellipsis || !this.#triggers.resolve()) return null;
    return this.collapsibleTargets.length > 0 ? { list, ellipsis } : null;
  }

  /** Re-attaches the list observation (targets may have been swapped) and re-measures. */
  #resync(): void {
    if (!this.#connected) return;
    this.#resolveExpanded();
    this.#syncListObservation();
    this.update();
  }

  /**
   * Takes over the state the server renders on the trigger where a morph brings another than
   * before, or where the trigger is another trail's.
   *
   * On the first connection the DOM is the source of truth: the trigger's `aria-expanded` is
   * where the expanded state lives, so a trail the user opened survives a back-navigation
   * instead of silently re-collapsing.
   */
  #resolveExpanded(isMorph = this.#morphs.pending): void {
    const trigger = this.#triggers.resolve();
    if (!trigger) return;
    const shown = trigger.getAttribute("aria-expanded");
    const served = this.#triggerExpanded.served(trigger);
    const declared = (served === undefined ? shown : served) === "true";
    const isOther = this.#triggers.isOther || this.#triggerExpanded.isOther(trigger);
    // A morph that moves the widget shows only in the attribute it displaced.
    const hasMorphed = isMorph || this.#triggerExpanded.displaced(trigger);
    if (this.#declared === null) this.#expanded = shown === "true";
    else if (isOther || (hasMorphed && declared !== this.#declared)) this.#expanded = declared;
    if (isOther) this.#triggers.renew();
    this.#declared = declared;
  }

  /**
   * Points the resize + mutation observation at the current `list` target.
   *
   * The list is re-resolved rather than captured at connect so a target swapped
   * at runtime (Turbo Stream replacement of the `<ol>`) is observed too. Only
   * `childList` / `subtree` / `characterData` are watched — deliberately **not**
   * `attributes`, which the controller's own `hidden` writes would re-trigger.
   */
  #syncListObservation(): void {
    const next = this.#lists.resolve();
    if (next === this.#observedList) return;

    this.#stopObservingList();
    if (!next) return;

    this.#observedList = next;
    this.#layout.observe(next);
    if (typeof MutationObserver !== "undefined") {
      this.#listMutations = new MutationObserver(this.#onListMutation);
      this.#listMutations.observe(next, { childList: true, subtree: true, characterData: true });
    }
  }

  #stopObservingList(): void {
    if (this.#observedList) this.#layout.unobserve(this.#observedList);
    this.#observedList = null;
    this.#listMutations?.disconnect();
    this.#listMutations = null;
  }

  /**
   * Measures overflow against the **fully expanded** layout so hiding items does
   * not make the condition oscillate. Reveals every item, then compares the list's
   * own scroll width to its own client width; `#render` immediately re-applies
   * the correct hidden state afterward.
   *
   * Both widths are read from the list element itself (not the host `nav`) so the
   * check is independent of any padding/border on the host — comparing against the
   * host's `clientWidth` would over-report the available space by its padding and
   * miss real overflow in a padded container.
   *
   * The full disclosure set is a precondition for measuring. An incomplete
   * set temporarily renders as a plain breadcrumb.
   */
  #measureOverflow({ list, ellipsis }: Disclosure): boolean {
    for (const item of this.collapsibleTargets) this.#hidden.write(item, null);
    this.#hidden.write(ellipsis, "");
    return list.scrollWidth > list.clientWidth + OVERFLOW_EPSILON;
  }

  /**
   * Applies the collapsed/expanded state to the items, ellipsis, and trigger.
   */
  #render(): void {
    if (this.#overflowing && !this.#expanded && this.#disclosure()) {
      dismissWithin(this.collapsibleTargets);
    }
    const showEllipsis = this.#overflowing && this.#disclosure() !== null;
    const collapsed = showEllipsis && !this.#expanded;

    // Decided *before* the writes below: once a focused item is hidden the browser
    // drops focus to <body> and the information is gone.
    const rescueFocus = collapsed && this.collapsibleTargets.some((i) => this.#holdsFocus(i));

    for (const item of this.collapsibleTargets) this.#hidden.write(item, collapsed ? "" : null);
    this.#showEllipsis(showEllipsis);
    // Never report expanded while the trail fits: nothing is collapsed to reveal.
    const expanded = showEllipsis && this.#expanded;
    this.#triggers.show((trigger) =>
      this.#triggerExpanded.write(trigger, expanded ? "true" : "false"),
    );
    if (rescueFocus) this.#triggers.current?.focus();
  }

  /**
   * Shows or hides the ellipsis item. Focus in it goes to the first of the items that take its
   * place. An earlier ellipsis that is still held is hidden the same way.
   */
  #showEllipsis(show: boolean): void {
    this.#ellipses.show((ellipsis, isCurrent) => {
      if (isCurrent && show) this.#hidden.write(ellipsis, null);
      else this.#hideEllipsis(ellipsis);
    });
  }

  #hideEllipsis(ellipsis: HTMLElement): void {
    const revealed = this.collapsibleTargets.flatMap((item) => tabStopsWithin(item));
    // The measurement can have hidden it already, which leaves focus in it for the moment.
    retreatFocus(ellipsis, revealed);
    this.#hidden.write(ellipsis, "");
  }

  /** Whether `element` contains (or is) the currently focused element. */
  #holdsFocus(element: HTMLElement): boolean {
    const active = document.activeElement;
    return active instanceof HTMLElement && element.contains(active);
  }
}
