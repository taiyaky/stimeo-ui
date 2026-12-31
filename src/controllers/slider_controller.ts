import { Controller } from "@hotwired/stimulus";
import { hasModifierChord, isReservedArrowChord, logicalArrowKey } from "../utils/arrow_step";
import { setAttributeIfChanged } from "../utils/attribute_write";
import { commitField, mirrorValue } from "../utils/field_mirror";
import { HeldTarget } from "../utils/held_target";
import { isRtl } from "../utils/logical_scroll";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { OwnedPointerSession } from "../utils/owned_pointer_session";
import { rangeFraction } from "../utils/range";
import { snapSteppedValue, stepSteppedValue } from "../utils/stepped_value";

/** Name of the CSS custom property exposing the thumb position (0..1). */
const FRACTION_PROPERTY = "--stimeo--slider-fraction";

/**
 * Headless, accessible slider (single-thumb range) behavior.
 *
 * Markup contract (identifier: `stimeo--slider`):
 *   <div data-controller="stimeo--slider"
 *        data-stimeo--slider-min-value="0"
 *        data-stimeo--slider-max-value="100"
 *        data-stimeo--slider-step-value="1"
 *        data-stimeo--slider-value-value="40">
 *     <input type="hidden" name="volume" data-stimeo--slider-target="field" />
 *     <div data-stimeo--slider-target="track"
 *          data-action="pointerdown->stimeo--slider#onPointerDown">
 *       <div data-stimeo--slider-target="thumb" role="slider" tabindex="0" aria-label="Volume"
 *            aria-valuemin="0" aria-valuemax="100" aria-valuenow="40"
 *            data-action="keydown->stimeo--slider#onKeydown"></div>
 *     </div>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Slider** pattern. The current value is exposed
 * to assistive tech via `aria-valuenow`/`aria-valuemin`/`aria-valuemax` on the
 * thumb, and to the consumer's CSS via the `--stimeo--slider-fraction` custom
 * property (a number in `[0, 1]`) set on the controller element — the library
 * positions nothing itself.
 *
 * `change` dispatches `{ value: number }`; `reconcile` dispatches `{ value: number }`.
 *
 * The Values are inputs. A declared `value` outside `[min, max]` or off the step
 * grid stays in its attribute as the page wrote it; the thumb's ARIA, the
 * fraction and the field publish the normalized value instead, and only a move
 * the user makes writes `value`. `change` reports a move the user made that left
 * the value somewhere other than the value last published. When a Value the page
 * changes at runtime — a Turbo morph or application code — moves the published
 * value, `reconcile` reports it once per batch with the same detail, so a
 * consumer can tell its user's move from the page's. Connecting reports
 * neither, except a value that a morph changed as it moved the slider. A move
 * handled before a page write is repainted reads the written value, so its
 * `change` covers the write as well, and a move that ends on the value last
 * published reports nothing. An event dispatched from script runs
 * every listener with no microtask between them, so a write made just before
 * it, or by a listener that runs ahead of the slider, is handled that way. An
 * event the browser dispatches runs microtasks between the listeners it calls
 * separately, so a write made by one called ahead of the slider's — a capture
 * listener on an ancestor or on `document`, a `:capture` action, or a listener
 * added to the thumb or the track before the slider's action was bound — is
 * repainted, and reported as `reconcile`, before the move is measured from it.
 * Stimulus calls the actions an element declares for one event and one set of
 * listener options from a single listener, in declaration order, so a write
 * made by an action declared before the slider's own on the thumb or the track
 * is handled like a write within an event dispatched from script.
 *
 * The optional `field` target mirrors the normalized value so the slider can be
 * submitted and read server-side. A value the user moved emits a native
 * bubbling `change` from that field, the way a form control does, so
 * `stimeo--auto-submit` and form-level validation hear it. The mirror is
 * refreshed silently on connect, on a replacement field, and whenever a morph
 * or application code writes a Value.
 *
 * All published state is settled before its reports. A synchronous listener
 * that confirms another value leaves that newer confirmation to report itself;
 * reports still pending for the replaced value are not sent. A read-only listener
 * or a confirmation that moves no published value leaves pending reports intact.
 * An event already being dispatched still reaches its remaining listeners.
 *
 * @remarks
 * Behavior only. The consumer owns all layout (e.g. positioning the thumb from
 * the fraction). Only the horizontal orientation is handled.
 *
 * Behavior provided:
 * - `ArrowRight`/`ArrowUp` increase and `ArrowLeft`/`ArrowDown` decrease by one
 *   step; `Home`/`End` jump to the min/max; `PageUp`/`PageDown` move by ten steps.
 * - Pointer press/drag on the track sets the value from the pointer position.
 * - `step` must be finite and positive; invalid runtime input falls back to `1`.
 *   Finite endpoints remain allowed even when they do not align to the step grid.
 *
 * The fraction is a value ratio, not a position, so only the consumer knows
 * whether their track mirrors under RTL. Set `logicalTrack` to declare that it
 * does: the pointer mapping and the horizontal arrow pair then follow the
 * `track`'s writing direction (the root's while no `track` target is present).
 * Left unset, nothing here reads `direction`.
 */
export class SliderController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  readonly #moves = new MoveCounter();
  #move = 0;

  static override targets = ["track", "thumb", "field"];
  static override values = {
    min: { type: Number, default: 0 },
    max: { type: Number, default: 100 },
    step: { type: Number, default: 1 },
    value: { type: Number, default: 0 },
    logicalTrack: { type: Boolean, default: false },
  };

  static valueConstraints = {
    min: NUMBER_BOUNDS.finite,
    max: NUMBER_BOUNDS.finite,
    step: NUMBER_BOUNDS.positive,
    value: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof SliderController.values>;
  static actions = ["onKeydown", "onPointerDown"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly trackTargets: HTMLElement[];
  declare readonly thumbTargets: HTMLElement[];
  declare readonly fieldTargets: HTMLInputElement[];
  declare minValue: number;
  declare maxValue: number;
  declare stepValue: number;
  declare valueValue: number;
  declare logicalTrackValue: boolean;

  /** One initiating pointer owns each live drag and its stable target snapshot. */
  #drag: SliderDrag | null = null;

  /**
   * The value last published: taken on connect, unless a morph moved the slider,
   * then moved by each user commit and by each repaint that reports a page-driven
   * move.
   */
  #settled = 0;

  /** The track a press is measured on. */
  readonly #tracks = new HeldTarget(this, "track", () => this.trackTargets);
  /** The thumb that shows the value, and the earlier ones still held. */
  readonly #thumbs = new HeldTarget(this, "thumb", () => this.thumbTargets);
  /** The form field that submits the value, and the earlier ones still held. */
  readonly #fields = new HeldTarget(this, "field", () => this.fieldTargets);

  /** Collapses a morph that swaps several render Values into one repaint. */
  readonly #repaint = new MorphRenderWatcher(() => this.#render(), { acrossMoves: true });

  /** The current track owns direction; incomplete markup falls back to the root. */
  get #directionElement(): HTMLElement {
    return this.#tracks.resolve() ?? this.element;
  }

  /**
   * Renders the normalized value as the starting position without writing it
   * back, and takes it as the baseline, so connecting reports nothing. As a morph
   * moves the slider, both are left to the pass it resumes.
   */
  override connect(): void {
    this.#tracks.connect();
    this.#thumbs.connect();
    this.#fields.connect();
    const isResuming = this.#repaint.isResuming(this.element);
    this.#repaint.observe(this.element);
    if (isResuming) return;
    this.#settled = this.#currentValue();
    this.#render();
  }

  /** Cancels any active pointer drag so document listeners never leak. */
  override disconnect(): void {
    this.#repaint.disconnect();
    this.#endDrag();
  }

  /** Repaints a minimum changed by application code or a Turbo morph. */
  minValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints a maximum changed by application code or a Turbo morph. */
  maxValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints a step changed by application code or a Turbo morph. */
  stepValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints a value changed by application code or a Turbo morph. */
  valueValueChanged(): void {
    this.#repaint.schedule();
  }

  /**
   * Hydrates a thumb inserted or replaced at runtime with the current ARIA state, and gives it
   * a live drag that has no thumb left, also when it is the dragged one that comes back. One
   * that waits behind another is left alone until it is the first.
   */
  thumbTargetConnected(thumb: HTMLElement): void {
    if (thumb !== this.#thumbs.resolve()) return;
    this.#renderThumb(thumb, this.#currentValue());
    if (this.#drag?.left) this.#handOver(this.#drag, thumb);
    this.#repaint.schedule();
  }

  /** Fills a form field inserted or replaced at runtime on the next repaint. */
  fieldTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Brings the field that stays to the current value when an earlier one leaves. */
  fieldTargetDisconnected(field: HTMLInputElement): void {
    this.#fields.depart(field);
    this.#repaint.schedule();
  }

  /**
   * Brings the thumb that stays to the current value, and gives it a live drag of the one that
   * left. It hears of no arrival when it already waited behind that one.
   */
  thumbTargetDisconnected(thumb: HTMLElement): void {
    this.#thumbs.depart(thumb);
    if (this.#drag?.thumb === thumb) {
      const next = this.#thumbs.resolve();
      if (next) {
        this.#renderThumb(next, this.#currentValue());
        this.#handOver(this.#drag, next);
      } else {
        this.#drag.left = true;
      }
    }
    this.#repaint.schedule();
  }

  /** Takes hold of the track a pointer is measured on when it arrives. */
  trackTargetConnected(): void {
    this.#tracks.resolve();
  }

  /** Ends a gesture whose geometry target disappeared or ceased being a target. */
  trackTargetDisconnected(track: HTMLElement): void {
    this.#tracks.depart(track);
    if (this.#drag?.track === track) this.#endDrag();
  }

  /** Handles keyboard stepping per the APG slider model. */
  onKeydown(event: KeyboardEvent): void {
    if (isReservedArrowChord(event)) return;
    if (
      (event.key === "Home" ||
        event.key === "End" ||
        event.key === "PageUp" ||
        event.key === "PageDown") &&
      hasModifierChord(event)
    )
      return;
    let next: number | null = null;
    // Stepping snaps the declaration onto the value it publishes before moving.
    const declared = this.#safeValue;
    const range = this.#steppedRange;
    // On a mirrored track the greater value sits at the visual left, so the
    // horizontal pair trades places; the vertical pair passes through.
    switch (
      this.logicalTrackValue ? logicalArrowKey(event.key, this.#directionElement) : event.key
    ) {
      case "ArrowRight":
      case "ArrowUp":
        next = stepSteppedValue(declared, 1, range);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        next = stepSteppedValue(declared, -1, range);
        break;
      case "PageUp":
        next = stepSteppedValue(declared, 10, range);
        break;
      case "PageDown":
        next = stepSteppedValue(declared, -10, range);
        break;
      case "Home":
        next = this.#safeMin;
        break;
      case "End":
        next = this.#safeMax;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.#commit(next);
  }

  /** Begins a pointer drag: sets the value and tracks subsequent movement. */
  onPointerDown(event: PointerEvent): void {
    const track = this.#tracks.resolve();
    const thumb = this.#thumbs.resolve();
    if (event.button !== 0 || this.#drag || !track || !thumb) return;
    // Resolve the direction once for the whole gesture: reading it per move
    // would query computed style on every frame, and a drag that flipped
    // mid-gesture would be incoherent anyway.
    const mirrored = this.logicalTrackValue && isRtl(track);
    const value = this.#valueFromClientX(event.clientX, mirrored, track);
    if (value === null) return;
    event.preventDefault();
    this.#commit(value);
    thumb.focus();

    const drag: SliderDrag = { pointer: null, track, thumb, left: false };
    drag.pointer = new OwnedPointerSession(event, track, {
      move: (move) => {
        if (!track.isConnected) {
          this.#endDrag();
          return;
        }
        const moved = this.#valueFromClientX(move.clientX, mirrored, track);
        if (moved !== null) this.#commit(moved);
      },
      end: () => {
        if (this.#drag === drag) this.#drag = null;
      },
    });
    this.#drag = drag;
  }

  /** Maps a pointer X coordinate to a raw value using a stable track snapshot. */
  #valueFromClientX(clientX: number, mirrored: boolean, track: HTMLElement): number | null {
    const rect = track.getBoundingClientRect();
    if (rect.width === 0) return null;
    const offset = (clientX - rect.left) / rect.width;
    const fraction = mirrored ? 1 - offset : offset;
    return this.#safeMin + fraction * (this.#safeMax - this.#safeMin);
  }

  /**
   * Stores the normalized value the user moved to, renders it synchronously for
   * responsive input, and reports it as `change` when it differs from the value
   * last published. The comparison is with the value last published, not with
   * the value the move started from, so a page write no repaint has published
   * yet is reported once, as this change, and a move that ends where the value
   * was last published reports nothing. The baseline moves before either report
   * goes out, so the repaint the Value write schedules — and any move a
   * subscriber makes while the report is dispatched — is measured from this
   * value.
   */
  #commit(raw: number): void {
    const value = snapSteppedValue(raw, this.#steppedRange);
    const reported = this.#settled;
    this.#settled = value;
    if (value !== reported) this.#move = this.#moves.record();
    const move = this.#move;
    if (!Object.is(this.valueValue, value)) this.valueValue = value;
    this.#renderValue(value);
    this.#mirrorField(value, true);
    if (!this.#moves.isLatest(move)) return;
    if (value !== reported) this.dispatch("change", { detail: { value } });
  }

  /** Mirrors `value` into the optional form field, reporting only a user's move. */
  #mirrorField(value: number, notify: boolean): void {
    const field = mirrorValue(this.#fields, String(value));
    if (field && notify) commitField(field);
  }

  /**
   * Reflects the normalized current Value without writing it back. A published
   * value that moved from the last one is reported once as `reconcile`; the
   * field follows without a native `change`.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    const value = this.#currentValue();
    this.#renderValue(value);
    this.#mirrorField(value, false);
    if (value === this.#settled) return;
    this.#settled = value;
    this.#move = this.#moves.record();
    this.dispatch("reconcile", { detail: { value } });
  }

  /** Reflects one normalized value on the current target and CSS output. */
  #renderValue(value: number): void {
    this.#thumbs.show((thumb) => this.#renderThumb(thumb, value));
    this.#renderFraction(value);
  }

  /** Writes only ARIA values that differ, including on a replacement target. */
  #renderThumb(thumb: HTMLElement, value: number): void {
    const attributes = {
      "aria-valuemin": String(this.#safeMin),
      "aria-valuemax": String(this.#safeMax),
      "aria-valuenow": String(value),
    };
    for (const [name, next] of Object.entries(attributes)) {
      setAttributeIfChanged(thumb, name, next);
    }
  }

  /** Writes the behavior-only positioning hook only when its value changed. */
  #renderFraction(value: number): void {
    const fraction = rangeFraction(value, this.#safeMin, this.#safeMax);
    const next = String(fraction);
    if (this.element.style.getPropertyValue(FRACTION_PROPERTY) !== next) {
      this.element.style.setProperty(FRACTION_PROPERTY, next);
    }
  }

  /** Current normalized value derived from the live declarative inputs. */
  #currentValue(): number {
    return snapSteppedValue(this.#safeValue, this.#steppedRange);
  }

  /** Shared range configuration; finite endpoints remain allowed off the grid. */
  get #steppedRange() {
    return { min: this.#safeMin, max: this.#safeMax, step: this.#safeStep };
  }

  /**
   * Moves a live drag onto `thumb`, and the focus with it, unless the user has taken that to
   * another element than the thumb the drag was on.
   */
  #handOver(drag: SliderDrag, thumb: HTMLElement): void {
    const { activeElement, body } = thumb.ownerDocument;
    const focused = activeElement === body || activeElement === drag.thumb;
    drag.thumb = thumb;
    drag.left = false;
    if (focused) thumb.focus({ preventScroll: true });
  }

  /** Ends the current pointer session without dispatching another change. */
  #endDrag(): void {
    const drag = this.#drag;
    this.#drag = null;
    drag?.pointer?.end();
  }
  /** Current `min` declaration resolved against its numeric contract. */
  get #safeMin(): number {
    return this.#numbers.read(
      this,
      "min",
      this.minValue,
      SliderController.values.min.default,
      SliderController.valueConstraints.min,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      SliderController.values.max.default,
      SliderController.valueConstraints.max,
    );
  }

  /** Current `step` declaration resolved against its numeric contract. */
  get #safeStep(): number {
    return this.#numbers.read(
      this,
      "step",
      this.stepValue,
      SliderController.values.step.default,
      SliderController.valueConstraints.step,
    );
  }

  /** Current `value` declaration resolved against its numeric contract. */
  get #safeValue(): number {
    return this.#numbers.read(
      this,
      "value",
      this.valueValue,
      this.#safeMin,
      SliderController.valueConstraints.value,
    );
  }
}

/** Stable DOM and gesture state owned for the duration of one pointer drag. */
interface SliderDrag {
  pointer: OwnedPointerSession | null;
  readonly track: HTMLElement;
  /** The thumb the drag is on. It can have left with none to follow it. */
  thumb: HTMLElement;
  /** Whether its thumb left with none to take its place, so the next first one takes it. */
  left: boolean;
}
