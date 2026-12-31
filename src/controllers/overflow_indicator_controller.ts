import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { BlurDeferral } from "../utils/blur_deferral";
import { DetachGate } from "../utils/detach_gate";
import { isFocusWithin } from "../utils/focus_candidate";
import { FrameCoalescer } from "../utils/frame_coalescer";
import { HeldTarget } from "../utils/held_target";
import { LayoutObserver } from "../utils/layout_observer";
import { ListenerSet } from "../utils/listener_set";
import { logicalScrollMetrics, physicalScrollDelta } from "../utils/logical_scroll";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { prefersReducedMotion } from "../utils/reduced_motion";

const DIRECTION_PARAM = "direction-param";

/**
 * Headless **Overflow Indicator**: detects whether a scroll container can still
 * scroll toward its start and/or end and publishes it as `data-overflow-start` /
 * `data-overflow-end`. No APG widget — a state-detection utility. Consumers draw
 * edge shadows or arrows in CSS to signal "more content this way".
 *
 * Markup contract (identifier: `stimeo--overflow-indicator`):
 *   <div data-controller="stimeo--overflow-indicator"
 *        data-stimeo--overflow-indicator-orientation-value="horizontal">
 *     <button type="button" aria-label="Prev"
 *             data-stimeo--overflow-indicator-direction-param="start"
 *             data-action="click->stimeo--overflow-indicator#scrollByPage">‹</button>
 *     <div data-stimeo--overflow-indicator-target="viewport"
 *          tabindex="0" role="region" aria-label="Products"
 *          style="overflow-x: auto;"><!-- items --></div>
 *     <button type="button" aria-label="Next"
 *             data-stimeo--overflow-indicator-direction-param="end"
 *             data-action="click->stimeo--overflow-indicator#scrollByPage">›</button>
 *   </div>
 *
 * The viewport's scroll position and size are watched by the controller itself:
 * a passive `scroll` listener on the viewport, coalesced to one measurement per
 * animation frame, plus `LayoutObserver` for viewport/content resize, a
 * {@link MutationObserver}, and descendant load events. Nothing about the
 * measurement is the consumer's to wire. Optional page buttons scroll one logical
 * viewport page at a time (including RTL) and have their disabled state synced to
 * the matching direction's remaining room.
 *
 * `change` dispatches `{ start: boolean, end: boolean }`.
 *
 * **A Turbo morph changes none of this**, whatever the server renders: only the page
 * the user scrolls knows the room that is left. No element needs an `id` for that.
 *
 * @remarks
 * Behavior only — shadows, arrows, and gradients are the consumer's CSS;
 * `data-overflow-*` carry no ARIA semantics. All observers/listeners are released
 * on `disconnect()` (Turbo navigation included). `scrollByPage` scrolls smoothly
 * by default and forces an instant jump under `prefers-reduced-motion`, regardless
 * of the consumer's CSS `scroll-behavior`.
 */
export class OverflowIndicatorController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  /** The direction param above, in the namespace this controller is registered under. */
  get #directionParam(): string {
    return `data-${this.identifier}-${DIRECTION_PARAM}`;
  }

  /** Selects every button carrying that param. */
  get #directionButtonSelector(): string {
    return `[${this.#directionParam}]`;
  }

  static override targets = ["viewport"];
  static override values = {
    orientation: { type: String, default: "horizontal" },
    threshold: { type: Number, default: 1 },
  };

  static valueConstraints = {
    threshold: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof OverflowIndicatorController.values>;
  static actions = ["scrollByPage"] as const;
  static events = ["change"] as const;

  declare readonly viewportTargets: HTMLElement[];

  declare orientationValue: string;
  declare thresholdValue: number;

  readonly #layout = new LayoutObserver(() => {
    if (this.#connected) this.#refresh();
  });
  /** Folds a burst of scrolls into one measurement per frame. */
  readonly #frames = new FrameCoalescer();
  /** Holds the viewport's scroll listener for exactly as long as that viewport. */
  readonly #viewportListeners = new ListenerSet();
  readonly #onScroll = (): void => this.#frames.schedule(() => this.#refresh());
  #connected = false;
  #observedViewport: HTMLElement | null = null;
  /** Same-direction page presses extend the pending smooth scroll from its destination. */
  #pageRequest: { direction: "start" | "end"; position: number } | null = null;
  readonly #forgetPage = (event?: Event): void => {
    // A page button can be inside the viewport. Its activation extends the sequence.
    if (
      (event?.type === "pointerdown" ||
        (event instanceof KeyboardEvent && (event.key === "Enter" || event.key === " "))) &&
      event.target instanceof Element &&
      event.target
        .closest(this.#directionButtonSelector)
        ?.closest(`[data-controller~="${this.identifier}"]`) === this.element
    ) {
      return;
    }
    this.#pageRequest = null;
  };
  readonly #observedContent = new Set<Element>();
  #mutationObserver: MutationObserver | null = null;
  /** The two hooks on the viewport, which only this page can tell. */
  readonly #startHook = new AttributeLease("data-overflow-start", this);
  readonly #endHook = new AttributeLease("data-overflow-end", this);
  /** The viewport measured, given its own attributes back once it is none any more. */
  readonly #viewports = new HeldTarget(
    this,
    "viewport",
    () => this.viewportTargets,
    (viewport) => this.#returnViewport(viewport),
  );
  /** What a page button without room is lent: `disabled`, or `aria-disabled` while it has focus. */
  readonly #disabled = new AttributeLease("disabled", this);
  readonly #disabledHook = new AttributeLease("data-overflow-indicator-disabled", this);
  readonly #ariaDisabled = new AttributeLease("aria-disabled", this);
  readonly #pendingHook = new AttributeLease("data-overflow-indicator-pending-disabled", this);
  /** The page buttons of the last pass, each given its own state back once it is none any more. */
  #pageButtons: readonly HTMLButtonElement[] = [];
  /** Boundary buttons whose native `disabled` is held back while they hold focus. */
  readonly #pendingButtonDisables = new BlurDeferral<HTMLButtonElement>((button) =>
    this.#disableButton(button),
  );
  /** Tells a move of the element within the page from its departure. */
  readonly #gate = new DetachGate();
  /** Last reported room, so `change` fires only on transitions. */
  #state: { start: boolean; end: boolean } | null = null;

  readonly #morphRender = new MorphRenderWatcher(() => this.#refresh());

  override connect(): void {
    this.#gate.cancel();
    this.#morphRender.observe(this.element);
    this.#connected = true;
    this.#viewports.connect();
    this.#syncViewport();
  }

  override disconnect(): void {
    this.#morphRender.disconnect();
    this.#connected = false;
    this.#stopObservingViewport();
    this.#gate.disconnected(this, () => {
      this.#state = null;
      // What leaves the page keeps its disabled buttons, for the cached copy to show.
      const isLeft = this.element.isConnected && DetachGate.isDetached(this);
      const { elements: pending } = this.#pendingButtonDisables;
      for (const button of isLeft ? this.#pageButtons : pending) this.#returnButton(button);
    });
  }

  viewportTargetConnected(): void {
    this.#syncViewport();
  }

  viewportTargetDisconnected(viewport: HTMLElement): void {
    this.#viewports.depart(viewport);
    // One that only moved is measured anew where it is now.
    if (this.#observedViewport === viewport) this.#stopObservingViewport();
    this.#syncViewport();
  }

  orientationValueChanged(): void {
    this.#forgetPage();
    if (this.#connected) this.#refresh();
  }

  thresholdValueChanged(): void {
    if (this.#connected) this.#refresh();
  }

  /**
   * Re-measures remaining scroll room and reflects the state hooks.
   *
   * @stimeoRenderRoot
   */
  #refresh(): void {
    const vp = this.#observedViewport;
    if (!vp) return;
    const horizontal = this.orientationValue !== "vertical";
    const t = this.#threshold;
    const { position: scrollPos, max: maxScroll } = logicalScrollMetrics(vp, horizontal);

    // A smooth scroll can land without scrollend. Allow for subpixel rounding and
    // a destination clamped by a content resize.
    const request = this.#pageRequest;
    if (request && Math.abs(scrollPos - Math.min(request.position, maxScroll)) < 1) {
      this.#forgetPage();
    }

    const start = scrollPos > t;
    const end = scrollPos < maxScroll - t;

    this.#startHook.write(vp, String(start));
    this.#endHook.write(vp, String(end));
    this.#syncButtons(start, end);

    if (!this.#state || this.#state.start !== start || this.#state.end !== end) {
      this.#state = { start, end };
      this.dispatch("change", { detail: { start, end } });
    }
  }

  /** Scrolls one viewport page toward the `direction` param (`start`/`end`). */
  scrollByPage(event: Event): void {
    const vp = this.#viewports.resolve();
    if (!vp) return;
    const direction = this.#directionFromEvent(event);
    if (!direction) return;
    if (this.#state && !this.#state[direction]) return;

    const horizontal = this.orientationValue !== "vertical";
    const page = horizontal ? vp.clientWidth : vp.clientHeight;
    const logicalDelta = direction === "start" ? -page : page;
    const { position, max } = logicalScrollMetrics(vp, horizontal);
    const behavior: ScrollBehavior = prefersReducedMotion() ? "instant" : "smooth";
    const from =
      behavior === "smooth" && this.#pageRequest?.direction === direction
        ? this.#pageRequest.position
        : position;
    const delta = physicalScrollDelta(vp, horizontal, from + logicalDelta - position);
    this.#pageRequest =
      behavior === "smooth"
        ? { direction, position: Math.min(max, Math.max(0, from + logicalDelta)) }
        : null;

    if (horizontal) {
      vp.scrollBy({ left: delta, behavior });
    } else {
      vp.scrollBy({ top: delta, behavior });
    }
  }

  /** Mirrors remaining room onto any direction buttons by toggling `disabled`. */
  #syncButtons(start: boolean, end: boolean): void {
    const buttons = this.#buttons();
    for (const button of this.#pageButtons) {
      if (!buttons.includes(button)) this.#returnButton(button);
    }
    this.#pageButtons = buttons;
    for (const button of buttons) {
      const direction = button.getAttribute(this.#directionParam);
      if (direction === "start") this.#toggleButton(button, start);
      else if (direction === "end") this.#toggleButton(button, end);
    }
  }

  /** The page buttons that belong to this controller, not to one nested in it. */
  #buttons(): HTMLButtonElement[] {
    return Array.from(
      this.element.querySelectorAll<HTMLButtonElement>(this.#directionButtonSelector),
    ).filter(
      (button) => button.closest(`[data-controller~='${this.identifier}']`) === this.element,
    );
  }

  /**
   * Reflects the remaining room onto a page button's `disabled`. One the author disabled
   * (e.g. the whole control disabled) is left as it is, and never re-enabled.
   */
  #toggleButton(button: HTMLButtonElement, hasRoom: boolean): void {
    const isLent = this.#disabled.written(button) !== undefined;
    if (hasRoom || (button.disabled && !isLent)) this.#returnButton(button);
    else if (!isLent && isFocusWithin(button)) this.#deferButtonDisable(button);
    else this.#disableButton(button);
  }

  /**
   * Keeps a boundary button focusable until native blur, exposing its temporary
   * inoperability with `aria-disabled` and making its action a no-op meanwhile.
   */
  #deferButtonDisable(button: HTMLButtonElement): void {
    this.#ariaDisabled.write(button, "true");
    this.#pendingHook.write(button, "");
    this.#pendingButtonDisables.defer(button);
  }

  #disableButton(button: HTMLButtonElement): void {
    this.#ariaDisabled.return(button);
    this.#pendingHook.return(button);
    this.#disabled.write(button, "");
    this.#disabledHook.write(button, "");
  }

  /** Gives a page button back what it was lent, a `disabled` still to come included. */
  #returnButton(button: HTMLButtonElement): void {
    this.#pendingButtonDisables.release(button);
    for (const lease of [
      this.#disabled,
      this.#disabledHook,
      this.#ariaDisabled,
      this.#pendingHook,
    ]) {
      lease.return(button);
    }
  }

  /** Gives a viewport back its own hooks, if it had any. */
  #returnViewport(viewport: HTMLElement): void {
    this.#startHook.return(viewport);
    this.#endHook.return(viewport);
  }

  /** Moves resize/mutation/load observation to the current viewport target. */
  #syncViewport(): void {
    if (!this.#connected) return;
    if (this.#viewports.take()) this.#state = null;
    const next = this.#viewports.current;
    if (next === this.#observedViewport) return;
    for (const former of this.#viewports.earlier) this.#returnViewport(former);
    this.#stopObservingViewport();
    if (!next) return;

    this.#observedViewport = next;
    this.#viewportListeners.add(next, "scroll", this.#onScroll, { passive: true });
    for (const event of ["scrollend", "wheel", "pointerdown", "keydown"]) {
      this.#viewportListeners.add(next, event, this.#forgetPage, { passive: true });
    }
    this.#layout.observe(next);
    this.#layout.observeViewport();
    this.#layout.observeDescendantLoads(next);
    this.#syncContentObservation();

    if (typeof MutationObserver !== "undefined") {
      this.#mutationObserver = new MutationObserver(() => {
        if (!this.#connected || this.#observedViewport !== next) return;
        this.#syncContentObservation();
        this.#refresh();
      });
      this.#mutationObserver.observe(this.element, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden"],
      });
    }
    this.#refresh();
  }

  /** Observes direct content boxes whose resize can change the viewport's scroll extent. */
  #syncContentObservation(): void {
    const next = new Set<Element>(this.#observedViewport?.children ?? []);
    for (const content of this.#observedContent) {
      if (!next.has(content)) {
        this.#layout.unobserve(content);
        this.#observedContent.delete(content);
      }
    }
    for (const content of next) {
      if (!this.#observedContent.has(content)) {
        this.#observedContent.add(content);
        this.#layout.observe(content);
      }
    }
  }

  #stopObservingViewport(): void {
    this.#forgetPage();
    this.#frames.cancel();
    this.#viewportListeners.dispose();
    this.#mutationObserver?.disconnect();
    this.#mutationObserver = null;
    this.#layout.disconnect();
    this.#observedContent.clear();
    this.#observedViewport = null;
  }

  get #threshold(): number {
    const value = this.#safeThreshold;
    return Math.max(0, value);
  }

  #directionFromEvent(event: Event): "start" | "end" | null {
    const params = (event as Event & { params?: { direction?: unknown } }).params;
    const direction = params?.direction;
    return direction === "start" || direction === "end" ? direction : null;
  }
  /** Current `threshold` declaration resolved against its numeric contract. */
  get #safeThreshold(): number {
    return this.#numbers.read(
      this,
      "threshold",
      this.thresholdValue,
      OverflowIndicatorController.values.threshold.default,
      OverflowIndicatorController.valueConstraints.threshold,
    );
  }
}
