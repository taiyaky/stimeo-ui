import { FrameCoalescer } from "./frame_coalescer";
import { sharedRegistry } from "./shared_registry";

/*
 * Unified layout observation for Stimeo controllers.
 *
 * Widgets whose output is measured — an overflow boundary, a masonry column count,
 * an autosized textarea — have three sources that move the layout under them: their
 * *own* box changing — via `ResizeObserver` — the *viewport* changing — via the
 * `window` `resize` event — and a descendant *resource settling*. A loading image
 * or frame can change the measured layout. `LayoutObserver` reports all
 * three through one callback and releases them with `LayoutObserver.disconnect`.
 *
 * Behavior only: the helper reports *that* layout changed; it never reads or
 * writes styles. Consumers decide what to recompute.
 */

/** Invoked whenever an observed element or the viewport changes size. */
export type LayoutCallback = () => void;

/** A box size in CSS pixels, as a resize entry's `contentRect` reports it. */
interface BoxSize {
  readonly width: number;
  readonly height: number;
}

/** What one {@link LayoutObserver} watches. */
interface ElementWatch {
  /** Its elements with the size last reported for each; `null` before the first report. */
  readonly sizes: Map<Element, BoxSize | null>;
  readonly report: LayoutCallback;
}

/** The one element observation of the page. */
interface LayoutRegistry {
  /** The watches holding at least one element. */
  readonly watches: Set<ElementWatch>;
  /** Observes the elements of every watch; `null` while there is none. */
  observer: ResizeObserver | null;
  /** Whether the pending frame of `restore` still has to put the observation back. */
  dropped: boolean;
  readonly restore: Pick<FrameCoalescer, "schedule" | "cancel">;
}

const registry = sharedRegistry(
  "stimeo-ui.layout-observer.registry.v1",
  (): LayoutRegistry => ({
    watches: new Set(),
    observer: null,
    dropped: false,
    restore: new FrameCoalescer(),
  }),
);

/** The elements any watch holds, each once. */
function watchedElements(): Set<Element> {
  return new Set(Array.from(registry.watches).flatMap((watch) => [...watch.sizes.keys()]));
}

/** Starts the observation of `element` afresh, which always delivers its size once more. */
function observeAfresh(element: Element): void {
  registry.observer?.unobserve(element);
  registry.observer?.observe(element);
}

/**
 * Settles the registry after `watch` let `elements` go: an element another watch still holds
 * stays observed, and the last watch to leave takes the observer and the pending frame along.
 */
function releaseUnwatched(watch: ElementWatch, elements: readonly Element[]): void {
  if (watch.sizes.size === 0) registry.watches.delete(watch);
  const watched = watchedElements();
  for (const element of elements) {
    if (!watched.has(element)) registry.observer?.unobserve(element);
  }
  if (registry.watches.size > 0) return;
  registry.observer?.disconnect();
  registry.observer = null;
  registry.restore.cancel();
  registry.dropped = false;
}

/** Records the delivered sizes of the watch's elements, and says whether any is new to it. */
function recordSizes(watch: ElementWatch, entries: readonly ResizeObserverEntry[]): boolean {
  let resized = false;
  for (const { target, contentRect } of entries) {
    const last = watch.sizes.get(target);
    if (last === undefined) continue;
    const { width, height } = contentRect;
    if (last?.width === width && last.height === height) continue;
    watch.sizes.set(target, { width, height });
    resized = true;
  }
  return resized;
}

/** How deep `element` is in the flattened tree, where an engine measures the depth of a target. */
function depthOf(element: Element): number {
  let depth = 0;
  for (let node: Element | null = element; node !== null; depth += 1) {
    const root = node.parentNode as Partial<ShadowRoot> | null;
    node = node.assignedSlot ?? node.parentElement ?? root?.host ?? null;
  }
  return depth;
}

/** Reports to `watch`; what its callback throws becomes a page error and stops no other one. */
function report(watch: ElementWatch): void {
  try {
    watch.report();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}

/** Answers a delivery that brings a watch a new size; any other changes nothing. */
function deliver(entries: readonly ResizeObserverEntry[]): void {
  const resized = Array.from(registry.watches).filter((watch) => recordSizes(watch, entries));
  if (resized.length === 0) return;
  registry.dropped = true;
  const shallowest = Math.min(...entries.map(({ target }) => depthOf(target)));
  for (const element of watchedElements()) {
    if (depthOf(element) <= shallowest) registry.observer?.unobserve(element);
  }
  registry.restore.schedule(() => {
    registry.dropped = false;
    watchedElements().forEach(observeAfresh);
  });
  for (const watch of resized) {
    // A callback before it may have released the watch.
    if (registry.watches.has(watch)) report(watch);
  }
}

/**
 * Observes element resizes and/or viewport resizes through a single callback,
 * with guaranteed teardown.
 *
 * **A resize a callback causes is not reported in the delivery that caused it.** A
 * consumer answers a resize by writing to the page, and the write can resize an observed
 * element again: a textarea takes a new height for its new width, and the article around it
 * grows. While such an element stays observed, the engine cannot deliver that second resize
 * in the same frame and reports "ResizeObserver loop completed with undelivered
 * notifications" as a page error. So the observation is dropped before any callback runs,
 * which also covers what a callback leaves to a microtask, and restored on the next frame.
 *
 * **Every instance on the page shares one observation**, whichever file of the package it
 * came from, because the element a callback resizes may be another instance's. An element
 * deeper in the page than the shallowest one delivered stays observed, inside it or not: the
 * engine still delivers its resize in the same frame.
 *
 * **Nothing is lost while the observation is dropped.** A restored observation always
 * delivers the size of its element, and each instance compares it with the last size it
 * reported: the same size stays silent, and any other is reported. A change from outside, a
 * box that collapsed, and what a callback's own write led to (a scrollbar it made appear
 * narrows the element) all reach the consumer one frame later. The callback has to settle —
 * writing nothing new for a layout it has already answered — for the reports to end.
 *
 * Viewport resizes and descendant loads are reported whether or not the observation is
 * dropped, and drop nothing themselves.
 *
 * @example
 * ```ts
 * #layout = new LayoutObserver(() => this.#reposition());
 *
 * connect() {
 *   this.#layout.observe(this.panelTarget);
 *   this.#layout.observeViewport();
 *   this.#layout.observeDescendantLoads(this.panelTarget);
 * }
 *
 * disconnect() {
 *   this.#layout.disconnect();
 * }
 * ```
 */
export class LayoutObserver {
  readonly #watch: ElementWatch;
  #observingViewport = false;
  #loadContainer: Element | null = null;

  /** Stable bound handler so add/removeEventListener target the same reference. */
  readonly #handleViewportResize = (): void => {
    this.#watch.report();
  };

  /** Stable bound handler for the capture-phase `load`; see {@link observeDescendantLoads}. */
  readonly #handleDescendantLoad = (): void => {
    this.#watch.report();
  };

  constructor(callback: LayoutCallback) {
    this.#watch = { sizes: new Map(), report: callback };
  }

  /**
   * Starts observing an element's size, which reports once for the size it has now. Repeated
   * calls observe additional elements; naming an observed element again changes nothing. An
   * element added while the observation is dropped joins when it is restored. No-ops in an
   * environment without `ResizeObserver`.
   */
  observe(element: Element): void {
    if (this.#watch.sizes.has(element) || typeof ResizeObserver === "undefined") return;
    this.#watch.sizes.set(element, null);
    registry.watches.add(this.#watch);
    registry.observer ??= new ResizeObserver(deliver);
    if (!registry.dropped) observeAfresh(element);
  }

  /** Stops observing a single element while leaving any others in place. */
  unobserve(element: Element): void {
    if (this.#watch.sizes.delete(element)) releaseUnwatched(this.#watch, [element]);
  }

  /** Starts observing viewport resizes. Idempotent: the listener is added once. */
  observeViewport(): void {
    if (this.#observingViewport) return;
    this.#observingViewport = true;
    window.addEventListener("resize", this.#handleViewportResize);
  }

  /** Stops observing viewport resizes without affecting element observation. */
  unobserveViewport(): void {
    if (!this.#observingViewport) return;
    this.#observingViewport = false;
    window.removeEventListener("resize", this.#handleViewportResize);
  }

  /**
   * Reports descendant loads that can change the layout of `container`.
   * The listener uses capture because `load` does not bubble.
   *
   * **One container at a time.** A further call moves the observation, so a widget
   * whose content element is swapped at runtime releases the element it let go by
   * naming the new one — there is no second place for the release to drift from.
   */
  observeDescendantLoads(container: Element): void {
    this.unobserveDescendantLoads();
    this.#loadContainer = container;
    container.addEventListener("load", this.#handleDescendantLoad, true);
  }

  /** Releases the load listener and container without affecting element or viewport observation. */
  unobserveDescendantLoads(): void {
    this.#loadContainer?.removeEventListener("load", this.#handleDescendantLoad, true);
    this.#loadContainer = null;
  }

  /**
   * Releases every observation of this instance: its elements, the viewport listener and the
   * descendant-load listener. The `ResizeObserver` and a pending restore go with the last
   * element any instance observes. Safe to call multiple times, also from the callback. Call
   * this from a controller's `disconnect()`.
   */
  disconnect(): void {
    const elements = [...this.#watch.sizes.keys()];
    this.#watch.sizes.clear();
    releaseUnwatched(this.#watch, elements);
    this.unobserveViewport();
    this.unobserveDescendantLoads();
  }
}
