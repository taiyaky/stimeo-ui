import { Controller } from "@hotwired/stimulus";
import { DetachGate } from "../utils/detach_gate";
import { FrameCoalescer } from "../utils/frame_coalescer";
import { LayoutObserver } from "../utils/layout_observer";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { StylePropertyLease } from "../utils/style_property_lease";

/** Name of the CSS custom property exposing the reading progress (0..1). */
const PROGRESS_PROPERTY = "--stimeo--reading-progress";

/**
 * Headless **reading progress**: how far the reader has scrolled *through* this
 * element (an article), published as a CSS custom property and a `change`
 * event stream — the classic top-of-page progress bar.
 * `IntersectionObserver` alone cannot express this (the ratio is constant
 * while a tall article scrolls through the viewport), so this controller owns
 * the scroll math; compose with `stimeo--intersection` when you also need
 * enter/exit triggers.
 *
 * Markup contract (identifier: `stimeo--reading-progress`):
 *   <article data-controller="stimeo--reading-progress">…</article>
 *   <div class="progress-bar" aria-hidden="true"></div>
 *   <!-- .progress-bar { width: calc(var(--stimeo--reading-progress, 0) * 100%); } -->
 *
 * Progress is `0` before the article's top reaches the viewport top and `1`
 * once its bottom fits the viewport: `-top / (height - viewportHeight)`,
 * clamped. An article no taller than the viewport has no such span, so reading
 * it is binary: `1` from the moment its top reaches the viewport top. An
 * article with no layout box at all — a `display: none` ancestor, a collapsed
 * `<details>`, an inactive tab panel — is not measured: an empty rect sits at
 * the document origin and carries no reading position, so publishing anything
 * for it would report a place the reader never reached.
 *
 * The property is written on the controller element **and** on
 * `document.documentElement`, so a fixed bar anywhere in the page can consume
 * it without being a descendant. Both are written through a lease, so an
 * authored declaration comes back on teardown and a later writer is left alone.
 * `complete` fires on *reaching* 1, and never during the baseline: the frame in
 * which the controller connects belongs to establishing where the reader
 * already is (a restored scroll position lands there), not to reading.
 *
 * `change` dispatches `{ progress }`.
 *
 * @remarks
 * Behavior only — the bar itself (and hiding it, e.g. before any scroll) is
 * the consumer's CSS; the progress value carries no ARIA (a decorative
 * indicator — mark the bar `aria-hidden`; a *semantic* progress belongs to
 * `stimeo--progress`). The article's own box is watched as well as the
 * viewport, so content that settles late (images, fonts) re-measures instead of
 * leaving a stale span. Scroll and layout work is rAF-throttled. A Turbo morph preserves progress
 * on an article with a matching authored `id` or `data-value`. All present keys must match. The
 * controller reapplies progress silently if the morph overwrites it.
 * An article that moves within the page reports only a progress that differs.
 * The listeners, the observers, any pending frame and both leased declarations
 * are released on `disconnect()`.
 */
export class ReadingProgressController extends Controller<HTMLElement> {
  static events = ["change", "complete"] as const;

  /** Owns both faces of the published property so teardown can hand them back. */
  readonly #lease = new StylePropertyLease(PROGRESS_PROPERTY, this);
  /** The article's own box and the viewport: either changes the span. */
  readonly #layout = new LayoutObserver(() => this.#onScroll());
  /** Coalesces scroll bursts, and the connect baseline, into one frame. */
  readonly #frames = new FrameCoalescer();
  /**
   * Writes the last progress on the article again after a morph replaced it. The root is left
   * alone: a morph renders the body, and the root may show what a later writer put there.
   */
  readonly #morphRender = new MorphRenderWatcher(() => {
    if (this.#progress !== -1) this.#lease.write(this.element, String(this.#progress));
  });
  /** Last published progress, so `change`/`complete` fire only on movement. */
  #progress = -1;
  /** False until the connect frame has run: `complete` needs real reading. */
  #baselined = false;
  /** Tells an article that moves, whose progress stands, from one that leaves. */
  readonly #gate = new DetachGate();

  readonly #onScroll = (): void => this.#frames.schedule(() => this.#measure());

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  override connect(): void {
    if (this.#gate.pending) this.#publish();
    this.#gate.cancel();
    this.#baselined = false;
    // Capture phase: element scrolls do not bubble, but they ARE observable at
    // the window in capture — so an article inside an overflow container still
    // drives the progress.
    this.#listeners.add(window, "scroll", this.#onScroll, { passive: true, capture: true });
    this.#layout.observe(this.element);
    this.#layout.observeViewport();
    // The page's scroll position is restored *after* the controller connects,
    // so that jump arrives as a move the reader never made. Everything up to
    // the end of this frame is still the baseline — a restored scroll coalesces
    // into the frame below, and no reader can cross an article inside one.
    this.#frames.schedule(() => {
      this.#measure();
      this.#baselined = true;
    });
    this.#morphRender.observe(this.element);
    // Last, since a listener of its report can turn the controller off.
    this.#measure();
  }

  override disconnect(): void {
    this.#listeners.dispose();
    this.#layout.disconnect();
    this.#frames.cancel();
    this.#morphRender.disconnect();
    this.#lease.return(this.element);
    this.#lease.return(document.documentElement);
    this.#gate.disconnected(this, () => {
      this.#progress = -1;
    });
  }

  /** Writes the progress on the article and on the root. */
  #publish(): void {
    if (this.#progress === -1) return;
    const value = String(this.#progress);
    this.#lease.write(this.element, value);
    this.#lease.write(document.documentElement, value);
  }

  /** Computes and publishes the progress; emits on movement only. */
  #measure(): void {
    const rect = this.element.getBoundingClientRect();
    // No layout box (a `display: none` ancestor, a collapsed `<details>`): the
    // empty rect sits at the document origin, where the binary branch below
    // would read its `top` of 0 as "the reader reached it". There is no reading
    // position to publish, so the last one stands until the article is laid out
    // again — which the box observer reports.
    if (rect.width === 0 && rect.height === 0) return;

    const span = rect.height - window.innerHeight;
    // Shorter than the viewport: reading it is binary (reached or not).
    const raw = span > 0 ? -rect.top / span : rect.top <= 0 ? 1 : 0;
    const progress = Math.min(1, Math.max(0, raw));
    if (progress === this.#progress) return;

    const previous = this.#progress;
    this.#progress = progress;
    this.#publish();
    this.dispatch("change", { detail: { progress } });
    if (progress === 1 && previous !== -1 && this.#baselined) this.dispatch("complete");
  }
}
