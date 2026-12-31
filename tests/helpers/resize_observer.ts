/*
 * A ResizeObserver tests can drive.
 *
 * happy-dom never reports a resize, so a suite installs this double as the page's
 * `ResizeObserver` and says when a box changed. It keeps what a consumer
 * can depend on in a real engine: a delivery always carries at least one entry, each
 * entry names its target and the size being reported, and an element let go before the
 * delivery can still be in it.
 */

/** A box size in CSS pixels, as an entry's `contentRect` reports it. */
export interface BoxSize {
  readonly width: number;
  readonly height: number;
}

/** Records what it observes and delivers entries on demand. */
export class FakeResizeObserver implements ResizeObserver {
  /** Every observer constructed since the suite last emptied the list. */
  static instances: FakeResizeObserver[] = [];
  /** Counts the sizes handed out by {@link trigger}, so none repeats. */
  static #sizes = 0;

  readonly observed = new Set<Element>();
  /** Every element passed to `observe`, in call order. */
  readonly observeCalls: Element[] = [];
  /** Every element passed to `unobserve`, in call order. */
  readonly unobserveCalls: Element[] = [];
  disconnected = false;
  readonly #callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.#callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.add(element);
    this.observeCalls.push(element);
  }

  unobserve(element: Element): void {
    this.observed.delete(element);
    this.unobserveCalls.push(element);
  }

  disconnect(): void {
    this.observed.clear();
    this.disconnected = true;
  }

  /** Delivers one entry per pair, whether or not the element is still observed. */
  deliver(...sizes: ReadonlyArray<readonly [Element, BoxSize]>): void {
    if (sizes.length === 0) return;
    const entries = sizes.map(([target, { width, height }]) => ({
      target,
      contentRect: new DOMRect(0, 0, width, height),
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    }));
    this.#callback(entries, this);
  }

  /**
   * Reports a size never reported before: of `element` while it is observed, or, without
   * one, of every element this observer was ever given.
   */
  trigger(element?: Element): void {
    if (element && !this.observed.has(element)) return;
    const targets = element ? [element] : new Set(this.observeCalls);
    this.deliver(
      ...Array.from(targets, (target) => {
        FakeResizeObserver.#sizes += 1;
        return [target, { width: FakeResizeObserver.#sizes, height: 10 }] as const;
      }),
    );
  }
}
