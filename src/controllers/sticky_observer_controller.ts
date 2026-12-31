import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { IntersectionWatcher, isBeforeRootStart } from "../utils/intersection_watcher";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";

/**
 * How far the observed area reaches on every side but the top: further than any page. An
 * observer reports what enters and leaves its area, so the sentinel is inside it wherever it is
 * below the top edge, and one scroll that takes it past that edge from far below is a change.
 */
const EVERYWHERE = "1000000px";

/**
 * Headless **Sticky State Observer**: detects whether a `position: sticky`
 * element is currently stuck and publishes it as `data-stuck`. No APG widget — a
 * pure state-detection utility. Detection uses an {@link IntersectionObserver}
 * and a sentinel placed just before the sticky element, avoiding per-frame scroll
 * math.
 *
 * Markup contract (identifier: `stimeo--sticky-observer`):
 *   <div data-controller="stimeo--sticky-observer">
 *     <div data-stimeo--sticky-observer-target="sentinel"
 *          aria-hidden="true" style="height: 1px;"></div>
 *     <header data-stimeo--sticky-observer-target="element"
 *             style="position: sticky; top: 0;">Site heading</header>
 *     <main>…</main>
 *   </div>
 *
 * When the sentinel scrolls out past the top of the viewport (or `rootSelector`
 * container), the sticky element is considered stuck and `data-stuck="true"` is
 * set; otherwise `false`. The observer's initial snapshot dispatches `change`
 * once with the current state, including after a Turbo reconnect; subsequent
 * notifications dispatch only when that state changes.
 *
 * `change` dispatches `{ stuck: boolean }`.
 *
 * @remarks
 * Behavior only — `position: sticky`, shadows, and shrink effects are the
 * consumer's CSS (`[data-stuck="true"] { … }`). `data-stuck` is a visual hook
 * only: it carries no ARIA role/state. `offset` is negated numerically for the
 * top `rootMargin` (so negative offsets remain valid) and must match the sticky
 * element's CSS `top`. The observer follows dynamic sentinel targets and value
 * changes, and is disconnected on `disconnect()` (Turbo navigation included).
 * Only the browser knows whether the element is stuck, so a Turbo morph changes nothing: the
 * state is written over what the server rendered, silently and without an `id` too, and an
 * element that moves within the page keeps it until the observer reports another.
 */
export class StickyObserverController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["sentinel", "element"];
  static override values = {
    rootSelector: { type: String, default: "" },
    offset: { type: Number, default: 0 },
  };

  static valueConstraints = {
    offset: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof StickyObserverController.values>;
  static events = ["change"] as const;

  declare readonly sentinelTarget: HTMLElement;
  declare readonly elementTargets: HTMLElement[];
  declare readonly hasSentinelTarget: boolean;

  declare rootSelectorValue: string;
  declare offsetValue: number;

  /** Shared IO plumbing (support guard, root resolution, active guard). */
  readonly #watcher = new IntersectionWatcher((entries) => this.#onIntersect(entries));
  /** Owns each sticky element's `data-stuck`, so one that departs gets its own back. */
  readonly #stuckLease = new AttributeLease<HTMLElement>("data-stuck", this);
  /** Reflects the state again on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#reflect());
  readonly #gate = new DetachGate();
  /** The sticky element that carries the state, and the earlier ones still held. */
  readonly #elements = new HeldTarget(
    this,
    "element",
    () => this.elementTargets,
    (element) => this.#stuckLease.return(element),
  );
  /** Last reported stuck state, so `change` fires only on transitions. */
  #stuck: boolean | null = null;
  /** Target currently owned by the watcher; comparing it avoids duplicate restarts. */
  #observedSentinel: HTMLElement | null = null;
  #connected = false;

  #onIntersect(entries: IntersectionObserverEntry[]): void {
    // Delivery can batch multiple transitions after a fast scroll. Process
    // every snapshot in order so an above→visible pair is not collapsed.
    for (const entry of entries) {
      if (!this.#connected || !this.#watcher.active) return;
      // A sentinel with no layout box (hidden tab panel, collapsed section, an
      // undisplayed Turbo Frame) reports an empty rect that the shared edge test
      // deliberately refuses, so an unrendered sticky element is never published
      // as stuck; the state is not-stuck until the sentinel is actually laid out.
      this.#setStuck(!entry.isIntersecting && isBeforeRootStart(entry));
    }
  }

  override connect(): void {
    this.#connected = true;
    this.#gate.cancel();
    this.#elements.connect();
    this.#morphs.observe(this.element);
    this.#reflect();
    this.#syncObserver();
  }

  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#watcher.stop();
    this.#observedSentinel = null;
    this.#gate.disconnected(this, () => {
      this.#stuck = null;
    });
  }

  /** Starts observation when a sentinel is inserted after connection. */
  sentinelTargetConnected(): void {
    if (this.#connected) this.#syncObserver();
  }

  /** Stops or transfers observation when the current sentinel is removed. */
  sentinelTargetDisconnected(): void {
    if (this.#connected) this.#syncObserver();
  }

  /** Reflects the last snapshot once an element was inserted after it. */
  elementTargetConnected(): void {
    if (this.#connected) this.#reflect();
  }

  /**
   * Gives a sticky element that no longer resolves its own `data-stuck` back, even after
   * `disconnect()`, and while connected reflects the last snapshot onto the one that stays.
   */
  elementTargetDisconnected(element: HTMLElement): void {
    this.#elements.depart(element);
    if (this.#connected) this.#reflect();
  }

  /** Rebuilds the observer when Turbo morphs the configured root. */
  rootSelectorValueChanged(): void {
    if (this.#connected) this.#syncObserver(true);
  }

  /** Rebuilds the observer when Turbo morphs the configured top offset. */
  offsetValueChanged(): void {
    if (this.#connected) this.#syncObserver(true);
  }

  #syncObserver(force = false): void {
    const sentinel = this.hasSentinelTarget ? this.sentinelTarget : null;
    if (!force && sentinel === this.#observedSentinel && this.#watcher.active) return;

    this.#watcher.stop();
    this.#observedSentinel = null;
    if (!sentinel) return;

    const configuredOffset = this.#safeOffset;
    const offset = configuredOffset;
    const started = this.#watcher.start(sentinel, {
      rootSelector: this.rootSelectorValue,
      rootMargin: `${-offset}px ${EVERYWHERE} ${EVERYWHERE} ${EVERYWHERE}`,
      threshold: [0],
    });
    if (started) this.#observedSentinel = sentinel;
  }

  /** Reflects the stuck state onto the sticky element and emits `change`. */
  #setStuck(next: boolean): void {
    if (next === this.#stuck) return;
    this.#stuck = next;
    this.#reflect();
    this.dispatch("change", { detail: { stuck: next } });
  }

  /**
   * Moves onto the sticky element in use, and writes the state, once there is one, there and
   * onto an earlier one still held.
   */
  #reflect(): void {
    const stuck = this.#stuck;
    this.#elements.show((element) => {
      if (stuck !== null) this.#stuckLease.write(element, String(stuck));
    });
  }

  /** Current `offset` declaration resolved against its numeric contract. */
  get #safeOffset(): number {
    return this.#numbers.read(
      this,
      "offset",
      this.offsetValue,
      StickyObserverController.values.offset.default,
      StickyObserverController.valueConstraints.offset,
    );
  }
}
