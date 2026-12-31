import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { validSelector } from "../utils/declared_value";
import { DetachGate } from "../utils/detach_gate";
import type { TabStopElement } from "../utils/focus_candidate";
import { FrameCoalescer } from "../utils/frame_coalescer";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { prefersReducedMotion } from "../utils/reduced_motion";
import { retreatFocus, retreatFromCopy } from "../utils/retreat_focus";
import { resolveScrollSource, type ScrollSource, scrollOffset } from "../utils/scroll_source";
import { TemporaryFocus } from "../utils/temporary_focus";

/** Default scroll threshold in px, and what a non-finite declaration falls back to. */
const DEFAULT_OFFSET = 400;

/**
 * Headless **Scroll Visibility** behavior: shows or hides an element based on
 * scroll amount or direction (back-to-top buttons, hide-on-scroll headers). No
 * dedicated APG pattern; when the element is a button it follows the Button
 * practice.
 *
 * Markup contract (identifier: `stimeo--scroll-visibility`):
 *   <div id="scrolling" data-controller="stimeo--scroll-visibility"
 *        data-stimeo--scroll-visibility-offset-value="400"
 *        data-stimeo--scroll-visibility-mode-value="offset">
 *     <button id="to-top" type="button" hidden
 *             data-stimeo--scroll-visibility-target="element"
 *             data-action="click->stimeo--scroll-visibility#toTop">Back to top</button>
 *   </div>
 *
 * In `offset` mode the element is shown once the scroll source is scrolled past
 * `offset` px; in `direction` mode it is hidden while scrolling down and shown
 * while scrolling up. A `scroll` that carries no vertical movement — a
 * horizontal scroll, an overscroll bounce — has no direction, so `direction`
 * mode leaves the current visibility alone. Visibility is reflected through the
 * `hidden` attribute (so a hidden control also leaves the focus order) and
 * `data-state`.
 *
 * By default the **window** is the scroll source. When the page itself does not
 * scroll — e.g. a fixed-height app shell whose main column scrolls in a container
 * (`overflow: auto`) — point `root` at that container (a CSS selector) so the
 * controller observes the element's scroll instead of the (never-scrolling)
 * window. `toTop` then scrolls that same container.
 *
 * `change` dispatches `{ visible: boolean }` on transitions only: connecting
 * reflects the current scroll state onto the hooks without announcing it, so a
 * Turbo restore does not replay the state the snapshot already carries.
 *
 * @remarks
 * Behavior only — the look and any transition are the consumer's CSS. The scroll
 * listener is `passive`, coalesced through `requestAnimationFrame`, and removed on
 * `disconnect()` (Turbo navigation included). `offset`, `mode` and `root` follow a
 * runtime change — a Turbo morph, a Stream, an author script — without waiting for
 * the next scroll: the Values a batch changes are applied in one pass after it. A
 * `root` that names another container, or a morph that reaches this element after
 * replacing the container its selector names, moves the listener to the container
 * resolved now; the position found there is a baseline rather than a movement, and
 * the visibility is decided again from it. A selector (`root`, `focusSelector`) or
 * a threshold that cannot be parsed reads as its default, keeping the rest of the
 * element alive. Before hiding a focused control or its contents, focus moves
 * to the first available destination: the current `focusSelector`, scroll
 * container, controller element, following Tab stop, or preceding Tab stop.
 * The document body is the last resort. The focus move preserves the scroll
 * position. An explicit destination that needs a temporary `tabindex="-1"`
 * returns it on blur or disconnect, preserving authored values. `toTop` scrolls
 * instantly under `prefers-reduced-motion` even when the page sets a smooth CSS
 * scroll behavior, and optionally focuses the current `focusSelector` target
 * without interrupting the scroll.
 *
 * **A Turbo morph leaves the element as it is**, so a shown button keeps the focus it has, where
 * its authored `id` or `data-value` identifies it and every present key matches. With neither key,
 * the morph writes the server's `hidden` before the controller restores visibility.
 */
export class ScrollVisibilityController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["element"];
  static override values = {
    offset: { type: Number, default: DEFAULT_OFFSET },
    mode: { type: String, default: "offset" },
    focusSelector: { type: String, default: "" },
    root: { type: String, default: "" },
  };

  static valueConstraints = {
    offset: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof ScrollVisibilityController.values>;
  static actions = ["toTop"] as const;
  static events = ["change"] as const;

  declare readonly elementTargets: HTMLElement[];

  declare offsetValue: number;
  declare modeValue: string;
  declare focusSelectorValue: string;
  declare rootValue: string;

  /** Coalesces scroll bursts into one measurement per frame. */
  readonly #frames = new FrameCoalescer();
  /** Previous scroll position, for `direction` mode delta detection. */
  #lastScrollY = 0;
  /** Current visibility, tracked to dispatch `change` only on real transitions. */
  #visible: boolean | null = null;
  /**
   * The scroll source the listener is on: a container element when `root`
   * resolves, else the window.
   */
  #scrollSource: ScrollSource = window;
  /** The scroll listener on the current source; a move to another source releases it first. */
  readonly #scrollListeners = new ListenerSet();
  /** Validated threshold; a non-finite declaration reads as the default. */
  #offset = DEFAULT_OFFSET;
  /** Validated `root` selector; an unparsable declaration reads as absent. */
  #rootSelector = "";
  /** Validated `focusSelector`; an unparsable declaration reads as absent. */
  #focusSelector = "";
  /** Loans focus destinations a tabindex while they need it. */
  readonly #temporary = new TemporaryFocus(this.identifier);
  /** Owns the `hidden` written on each control, so one that departs gets its own back. */
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this, {
    restoredHide: retreatFromCopy,
  });
  /** Owns the visibility hook on the controller element. */
  readonly #state = new AttributeLease<HTMLElement>("data-state", this);
  /** Tells an in-page move, which keeps the visibility, from a real detach. */
  readonly #gate = new DetachGate();
  /** The visibility a move carries over to the next connection. */
  #carried: boolean | null = null;
  /** The control that is shown and hidden, and the earlier ones still held. */
  readonly #elements = new HeldTarget(
    this,
    "element",
    () => this.elementTargets,
    (element) =>
      this.#hidden.return(element, () => {
        if (!element.hidden) this.#retreat(element);
      }),
  );
  readonly #onScroll = (): void => this.#frames.schedule(() => this.#evaluate());

  /**
   * One pass for a retained-element morph and for the Values a batch changes:
   * follow the scroll source the declaration names now, then decide again.
   */
  readonly #morphRender = new MorphRenderWatcher(() => {
    this.#followSource();
    this.#evaluate();
  });

  override connect(): void {
    this.#visible = this.#carried;
    this.#elements.connect();
    this.#temporary.reclaimWithin(document);
    this.#morphRender.observe(this.element);
    this.#listenTo(resolveScrollSource(this.#rootSelector));
    this.#evaluate(false);
  }

  override disconnect(): void {
    this.#morphRender.disconnect();
    this.#scrollListeners.dispose();
    this.#frames.cancel();
    this.#temporary.dispose();
    this.#carried = this.#visible;
    this.#visible = null;
    this.#gate.disconnected(this, () => {
      this.#carried = null;
      if (this.element.isConnected && DetachGate.isDetached(this)) this.#state.return(this.element);
    });
  }

  /**
   * Writes the current visibility onto a control that arrives after connect. One that waits
   * behind another keeps the visibility its author gave it until it is the first.
   */
  elementTargetConnected(element: HTMLElement): void {
    if (element === this.#elements.resolve() && this.#visible !== null)
      this.#show(element, this.#visible);
  }

  /** Returns a departing control's hidden state and synchronizes the remaining target. */
  elementTargetDisconnected(element: HTMLElement): void {
    this.#elements.depart(element);
    if (this.#visible !== null) this.#showAll(this.#visible);
  }

  /**
   * Validates `offset` once, then asks for a pass.
   *
   * A declaration that is not a finite number reads as the default, so the
   * comparison path never sees `NaN` — which would answer `false` to every
   * comparison and strand the element (in `direction` mode, even the guarantee
   * that the very top always reveals).
   */
  offsetValueChanged(): void {
    this.#offset = this.#safeOffset;
    this.#morphRender.schedule();
  }

  /** Asks for a pass when application code (or a Turbo morph) changes `mode`. */
  modeValueChanged(): void {
    this.#morphRender.schedule();
  }

  /**
   * Validates `root` once, so no resolve parses a selector that throws, then asks
   * for a pass that follows the source it names.
   */
  rootValueChanged(): void {
    this.#rootSelector = validSelector(this.element, this.rootValue, "");
    this.#morphRender.schedule();
  }

  /** Validates the selector once for both focus paths. */
  focusSelectorValueChanged(): void {
    this.#focusSelector = validSelector(this.element, this.focusSelectorValue, "");
  }

  /** Scrolls the source to the top and, optionally, moves focus to a safe target. */
  toTop(): void {
    const behavior: ScrollBehavior = prefersReducedMotion() ? "instant" : "smooth";
    this.#scrollSource.scrollTo({ top: 0, behavior });
    const target = this.#focusTarget;
    if (target) this.#temporary.focus(target, true);
  }

  /** The destination currently matching the selector, including after a DOM replacement. */
  get #focusTarget(): TabStopElement | null {
    const match = this.#focusSelector && document.querySelector(this.#focusSelector);
    return match instanceof HTMLElement || match instanceof SVGElement ? match : null;
  }

  /**
   * Moves the listener to the scroll source the declaration resolves to now, when
   * that is another node: released from the old one first, then added once to the
   * new one. A pass that resolves to the source already held keeps it, and with it
   * the position a pending scroll is measured from.
   */
  #followSource(): void {
    const source = resolveScrollSource(this.#rootSelector);
    if (source === this.#scrollSource) return;
    this.#scrollListeners.dispose();
    this.#listenTo(source);
  }

  /**
   * Listens to `source`, taking its current position as the baseline: a position
   * on a source not listened to before is where it is, not a movement.
   */
  #listenTo(source: ScrollSource): void {
    this.#scrollSource = source;
    this.#lastScrollY = scrollOffset(source);
    this.#scrollListeners.add(source, "scroll", this.#onScroll, { passive: true });
  }

  /**
   * Decides the next visibility from the current scroll state and applies it.
   *
   * @param notify - whether a transition announces itself. The reflection
   *   `connect()` performs is the current state, not a change.
   *
   * @stimeoRenderRoot
   */
  #evaluate(notify = true): void {
    const y = scrollOffset(this.#scrollSource);
    let nextVisible: boolean;
    if (this.modeValue === "direction") {
      // Near the very top, always reveal so a hide-on-scroll header is never
      // stranded off-screen when the page cannot scroll up any further.
      if (y <= this.#offset) {
        nextVisible = true;
      } else if (y === this.#lastScrollY) {
        // No vertical movement carries no direction, so it decides nothing.
        this.#setVisible(this.#visible ?? true, notify);
        return;
      } else {
        nextVisible = y < this.#lastScrollY; // scrolling up reveals, down hides
      }
    } else {
      nextVisible = y > this.#offset;
    }
    this.#lastScrollY = y;
    this.#setVisible(nextVisible, notify);
  }

  /** Applies visibility to the target, syncing `hidden`, `data-state`, `change`. */
  #setVisible(next: boolean, notify: boolean): void {
    const changed = next !== this.#visible;
    this.#visible = next;
    this.#showAll(next);
    this.#state.write(this.element, next ? "visible" : "hidden");
    if (notify && changed) this.dispatch("change", { detail: { visible: next } });
  }

  /** Shows or hides the control in use, and an earlier one still held with it. */
  #showAll(visible: boolean): void {
    this.#elements.show((control) => this.#show(control, visible));
  }

  /** Shows or hides one control through the lease. */
  #show(control: HTMLElement, visible: boolean): void {
    this.#hidden.write(control, visible ? null : "", (fallback) => {
      if (visible) return;
      if (this.#visible !== null) this.#retreat(control);
      else if (fallback) fallback();
      else retreatFromCopy(control);
    });
  }

  /** Moves focus before the control's hidden attribute takes effect. */
  #retreat(control: HTMLElement): void {
    const source = this.#scrollSource instanceof HTMLElement ? this.#scrollSource : null;
    retreatFocus(control, [this.#focusTarget, source, this.element], {
      temporary: this.#temporary,
      preventScroll: true,
    });
  }

  /** Current `offset` declaration resolved against its numeric contract. */
  get #safeOffset(): number {
    return this.#numbers.read(
      this,
      "offset",
      this.offsetValue,
      ScrollVisibilityController.values.offset.default,
      ScrollVisibilityController.valueConstraints.offset,
    );
  }
}
