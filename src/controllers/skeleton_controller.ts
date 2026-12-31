import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { MinDurationFloor } from "../utils/min_duration_floor";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { TaskTimeout } from "../utils/safe_timeout";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless skeleton/placeholder manager. No dedicated APG pattern; it follows
 * the `aria-busy` + show/hide practice.
 *
 * Markup contract (identifier: `stimeo--skeleton`):
 *   <div id="results" data-controller="stimeo--skeleton" aria-busy="true"
 *        data-stimeo--skeleton-min-duration-value="300"
 *        data-action="content:ready->stimeo--skeleton#ready">
 *     <div aria-hidden="true" data-stimeo--skeleton-target="placeholder"></div>
 *     <div hidden data-stimeo--skeleton-target="content"></div>
 *   </div>
 *
 * Starts in the loading state (placeholder shown, real content hidden, region
 * `aria-busy="true"`); `ready` swaps to the content and clears busy. The
 * placeholder is `aria-hidden` (decorative) so assistive tech never reads the
 * skeleton. `minDuration` keeps the placeholder up long enough to avoid a flash
 * when content arrives almost immediately.
 *
 * `ready` dispatches `{}`.
 *
 * @remarks
 * Behavior only — skeleton shapes/animation are the consumer's. The
 * min-duration wait is held by `MinDurationFloor` on a `TaskTimeout`,
 * kept across an in-page move and dropped on a real detach via `DetachGate`.
 *
 * A Turbo morph leaves the phase alone, a reveal that still waits included, while the server
 * repeats its `data-state` (or none, as above) and the element keeps an authored `id` or
 * `data-value`, with all present keys matching. Another `data-state` is taken over without a
 * `ready`, and so is the server's on an element with neither identity key. Content that leaves with
 * focus inside hands it to the nearest control first.
 */
export class SkeletonController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["placeholder", "content"];
  static override values = {
    announceReadyText: { type: String, default: "" },
    minDuration: { type: Number, default: 0 },
  };

  static valueConstraints = {
    minDuration: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof SkeletonController.values>;
  static actions = ["ready", "reset"] as const;
  static events = ["ready"] as const;

  declare readonly placeholderTargets: HTMLElement[];
  declare readonly contentTargets: HTMLElement[];

  declare minDurationValue: number;
  declare announceReadyTextValue: string;

  readonly #timers = new TaskTimeout();
  readonly #floor = new MinDurationFloor(this.#timers);
  readonly #gate = new DetachGate();
  /** Owns the `data-state` that carries the phase. */
  readonly #stateLease = new AttributeLease<HTMLElement>("data-state", this);
  /** Owns the `aria-busy` that follows from the phase. */
  readonly #busyLease = new AttributeLease<HTMLElement>("aria-busy", this);
  /** Owns the `hidden` written on each placeholder and content, so a departed one gets it back. */
  readonly #hidden = new SurfaceLease(this, (part) => retreatFocus(part, null));
  /** Shows the phase once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());
  /** The placeholder and the content that show the phase, and the earlier ones still held. */
  readonly #placeholders = new HeldTarget(
    this,
    "placeholder",
    () => this.placeholderTargets,
    (placeholder) => this.#hidden.return(placeholder),
  );
  readonly #contents = new HeldTarget(
    this,
    "content",
    () => this.contentTargets,
    (content) => this.#hidden.return(content),
  );
  /** Whether `connect()` has run and `disconnect()` has not since. */
  #connected = false;

  override connect(): void {
    this.#connected = true;
    // A probe still queued means this is the reconnect half of an in-page move.
    // The placeholder never left the screen, so the floor is still measuring
    // from the moment the skeleton actually appeared — restarting it here would
    // hold the reveal back for longer than `minDuration` asks.
    const moved = this.#gate.pending;
    this.#gate.cancel();
    this.#placeholders.connect();
    this.#contents.connect();
    this.#morphs.observe(this.element);
    if (!moved) this.#floor.begin();
    this.#settle();
  }

  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#gate.disconnected(this, () => this.#teardown());
  }

  /** Shows or hides a placeholder that arrives at runtime as the phase calls for. */
  placeholderTargetConnected(): void {
    if (this.#connected) this.#reflect(this.#state === "ready");
  }

  /**
   * Gives a placeholder that no longer resolves its own `hidden` back, even after
   * `disconnect()`, and while connected repaints the placeholder that stays.
   */
  placeholderTargetDisconnected(placeholder: HTMLElement): void {
    this.#placeholders.depart(placeholder);
    if (this.#connected) this.#reflect(this.#state === "ready");
  }

  /** Shows or hides content that arrives at runtime as the phase calls for. */
  contentTargetConnected(): void {
    if (this.#connected) this.#reflect(this.#state === "ready");
  }

  /**
   * Gives content that no longer resolves its own `hidden` back, even after
   * `disconnect()`, and while connected repaints the content that stays.
   */
  contentTargetDisconnected(content: HTMLElement): void {
    this.#contents.depart(content);
    if (this.#connected) this.#reflect(this.#state === "ready");
  }

  /** Swaps to the real content. Honors `minDuration` to prevent a flash. */
  ready(): void {
    // The first signal wins: a repeat while the floor still holds the reveal back
    // must not restart the wait, or a stream of ready events keeps postponing it.
    if (this.#state === "ready" || this.#floor.pending) return;
    this.#floor.schedule(this.#safeMinDuration, () => this.#reveal());
  }

  /** Returns to the loading state (e.g. a Turbo Stream re-fetch). */
  reset(): void {
    this.#startOver();
    this.#setPhase(false);
  }

  /** Drops a reveal still waiting, and measures the floor from now. */
  #startOver(): void {
    this.#floor.cancel();
    this.#floor.begin();
  }

  /**
   * Shows the phase the element says it is in, silently. A morph that brought the server's, or
   * one for another item, starts over from there.
   */
  #settle(): void {
    if (this.#stateLease.displaced(this.element) || this.#stateLease.isOther(this.element)) {
      this.#startOver();
    }
    this.#setPhase(this.#state === "ready");
  }

  /** Shows the placeholder or the content, and says so on the element. */
  #setPhase(ready: boolean): void {
    this.#reflect(ready);
    this.#busyLease.write(this.element, String(!ready));
    this.#stateLease.write(this.element, ready ? "ready" : "loading");
  }

  /**
   * Hides the placeholder, shows content, and clears the busy state.
   *
   * @stimeoRuntimeOnly `announceReadyText` is the wording of the one announcement this reveal
   *   makes.
   */
  #reveal(): void {
    this.#setPhase(true);
    this.dispatch("ready", { detail: {} });
    // loading → ready is the transition; the skeleton itself carries no words.
    announce(fillTemplate(this.announceReadyTextValue, {}));
  }

  /** Shows the placeholder or the content for the phase, on the first of each. */
  #reflect(ready: boolean): void {
    this.#show(this.#placeholders, !ready);
    this.#show(this.#contents, ready);
  }

  /**
   * Writes `hidden` on the current one of `held`, and hides an earlier one, once the modals open
   * inside what goes are closed and focus is out of it.
   */
  #show(held: HeldTarget, shown: boolean): void {
    const current = held.resolve();
    dismissWithin(shown ? held.earlier : [...held.earlier, current]);
    held.show((element, isCurrent) => {
      if (isCurrent && shown) this.#hidden.write(element, null);
      else this.#hidden.write(element, "", () => retreatFocus(element, null));
    });
  }

  /**
   * Drops the held reveal on a real detach. An element that stays on the page without the
   * identifier gets its own `aria-busy` and `data-state` back, as a placeholder or content that
   * stops resolving gets its `hidden` from its target callback. What leaves the document keeps
   * what was last written on it.
   */
  #teardown(): void {
    this.#floor.cancel();
    if (this.element.isConnected && DetachGate.isDetached(this)) {
      this.#busyLease.return(this.element);
      this.#stateLease.return(this.element);
    }
  }

  /** Current lifecycle phase as reflected on `data-state`. */
  get #state(): string {
    return this.element.getAttribute("data-state") ?? "loading";
  }
  /** Current `minDuration` declaration resolved against its numeric contract. */
  get #safeMinDuration(): number {
    return this.#numbers.read(
      this,
      "minDuration",
      this.minDurationValue,
      SkeletonController.values.minDuration.default,
      SkeletonController.valueConstraints.minDuration,
    );
  }
}
