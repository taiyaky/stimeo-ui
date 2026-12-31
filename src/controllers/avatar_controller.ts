import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";

/** Public rendering phases exposed through the root's `data-state`. */
type AvatarState = "empty" | "loading" | "loaded" | "error";

/**
 * Headless **Avatar** behavior with image-load fallback. No dedicated APG
 * pattern; it follows the non-text-content practice (WCAG 1.1.1).
 *
 * Markup contract (identifier: `stimeo--avatar`):
 *   <span id="jane" data-controller="stimeo--avatar" role="img" aria-label="Jane Doe"
 *         data-stimeo--avatar-src-value="/u/123.jpg">
 *     <img id="jane-photo" alt="" aria-hidden="true"
 *          data-stimeo--avatar-target="image"
 *          data-action="load->stimeo--avatar#onLoad error->stimeo--avatar#onError" />
 *     <span id="jane-initials" aria-hidden="true" hidden
 *           data-stimeo--avatar-target="fallback">JD</span>
 *   </span>
 *
 * The `image` and `fallback` targets are optional. A present `src` Value owns the
 * current image's `src`, including an empty Value that explicitly clears it. When
 * the Value is absent, a directly authored `<img src>` is used instead. Runtime
 * Value changes, direct `src` changes, and target replacements all repaint.
 *
 * The accessible name lives on the container (`role="img"` + `aria-label`); the
 * inner image and fallback are `aria-hidden` so assistive technology reads the
 * name once in every visual state.
 *
 * @remarks
 * Behavior only — shape, size, and colour are the consumer's CSS. Initials or
 * colour generation are out of scope: fallback content comes from markup. The
 * `empty`, `loading`, `loaded`, and `error` phases are exposed on `data-state`.
 * A native error from the current image dispatches `stimeo--avatar:error` with
 * `{ src: string }`; reconnecting or reconciling an already-broken image is
 * silent because no new failure event occurred.
 *
 * **A Turbo morph that renders the same source loads nothing again** when each of the three
 * elements retains an authored `id` or `data-value` and every present key matches. The image keeps
 * its `src`, so its `load` or `error` is not repeated. Without either key on the image, the source
 * is taken off and set again.
 */
export class AvatarController extends Controller<HTMLElement> {
  static override targets = ["image", "fallback"];
  static override values = { src: String };
  static actions = ["onError", "onLoad"] as const;
  static events = ["error"] as const;

  declare readonly imageTargets: HTMLImageElement[];
  declare readonly fallbackTargets: HTMLElement[];
  declare srcValue: string;

  /** Collapses one morph's Value, target, and direct-attribute signals into one pass. */
  readonly #reconcile = new MorphRenderWatcher(() => this.#render());
  /** Preserves directly-authored source and visibility while targets are controlled. */
  readonly #src = new AttributeLease<HTMLImageElement>("src", this);
  readonly #imageHidden = new AttributeLease<HTMLImageElement>("hidden", this);
  readonly #fallbackHidden = new AttributeLease<HTMLElement>("hidden", this);
  /** Owns the phase on the controller element. */
  readonly #phase = new AttributeLease<HTMLElement>("data-state", this);
  /** The image and the fallback that show the phase, and the earlier ones still held. */
  readonly #images = new HeldTarget(
    this,
    "image",
    () => this.imageTargets,
    (image) => {
      this.#src.return(image);
      this.#imageHidden.return(image);
    },
  );
  readonly #fallbacks = new HeldTarget(
    this,
    "fallback",
    () => this.fallbackTargets,
    (fallback) => this.#fallbackHidden.return(fallback),
  );
  /** Watches the non-Value render input used by the direct `<img src>` form. */
  readonly #srcObserver = new MutationObserver((records) => {
    if (records.some((record) => record.target === this.#images.current)) {
      this.#reconcile.schedule();
    }
  });

  /** Starts retained-DOM observation and silently derives the current phase. */
  override connect(): void {
    this.#images.connect();
    this.#fallbacks.connect();
    this.#reconcile.observe(this.element);
    this.#srcObserver.observe(this.element, {
      attributes: true,
      attributeFilter: ["src"],
      subtree: true,
    });
    this.#render();
  }

  /** Stops observation and cancels queued reconciliation. */
  override disconnect(): void {
    this.#reconcile.disconnect();
    this.#srcObserver.disconnect();
    if (this.element.isConnected && DetachGate.isDetached(this)) this.#phase.return(this.element);
  }

  /** Repaints when application code or a Turbo morph changes the source Value. */
  srcValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Applies the current source and phase to an image inserted or replaced at runtime. */
  imageTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Returns borrowed attributes once the element stops resolving as an image target. */
  imageTargetDisconnected(image: HTMLImageElement): void {
    this.#images.depart(image);
    this.#reconcile.schedule();
  }

  /** Applies the current phase to a fallback inserted or replaced at runtime. */
  fallbackTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Returns borrowed visibility once the element stops resolving as a fallback target. */
  fallbackTargetDisconnected(fallback: HTMLElement): void {
    this.#fallbacks.depart(fallback);
    this.#reconcile.schedule();
  }

  /** Reveals the current image after its native `load` event. */
  onLoad(event: Event): void {
    const image = this.#eventImage(event);
    if (!image) return;
    if (!image.getAttribute("src")) {
      this.#render();
      return;
    }
    this.#reflect("loaded");
  }

  /**
   * Reveals the fallback after the current image's native `error` event.
   *
   * Dispatches `stimeo--avatar:error` with `{ src: string }`, where `src` is
   * the attempted attribute value. Empty/stale/detached image events are ignored.
   */
  onError(event: Event): void {
    const image = this.#eventImage(event);
    if (!image) return;
    const src = image.getAttribute("src");
    if (!src) {
      this.#render();
      return;
    }
    this.#reflect("error");
    this.dispatch("error", { detail: { src } });
  }

  /**
   * Materializes the phase from the final source/target DOM after one mutation batch.
   *
   * Cached success and failure are state reconstruction, not new load events, so
   * this pass never dispatches the public `error` event.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    const image = this.#images.resolve();
    if (!image) {
      this.#reflect("empty");
      return;
    }

    const src = this.#applySource(image);
    if (!src) {
      this.#reflect("empty");
      return;
    }
    if (!image.complete) {
      this.#reflect("loading");
      return;
    }
    this.#reflect(image.naturalWidth > 0 ? "loaded" : "error");
  }

  /** Applies Value precedence and returns the effective raw `src` attribute. */
  #applySource(image: HTMLImageElement): string | null {
    if (!this.element.hasAttribute(`data-${this.identifier}-src-value`)) {
      this.#src.return(image);
      return image.getAttribute("src");
    }

    const desired = this.srcValue.length > 0 ? this.srcValue : null;
    this.#src.write(image, desired);
    return desired;
  }

  /** Accepts an action only from the singular image target currently controlled. */
  #eventImage(event: Event): HTMLImageElement | null {
    const candidate = event.currentTarget;
    if (!(candidate instanceof HTMLImageElement) || candidate !== this.#images.resolve())
      return null;
    return candidate;
  }

  /** Writes the visibility pair and public root state as one controller-owned output. */
  #reflect(state: AvatarState): void {
    const showImage = state === "loading" || state === "loaded";
    this.#images.show((image, isCurrent) =>
      this.#imageHidden.write(image, isCurrent && showImage ? null : ""),
    );
    this.#fallbacks.show((fallback, isCurrent) =>
      this.#fallbackHidden.write(fallback, isCurrent && !showImage ? null : ""),
    );
    this.#phase.write(this.element, state);
  }
}
