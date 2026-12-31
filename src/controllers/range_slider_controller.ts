import { Controller } from "@hotwired/stimulus";
import { hasModifierChord, isReservedArrowChord, logicalArrowKey } from "../utils/arrow_step";
import { setAttributeIfChanged } from "../utils/attribute_write";
import { commitField, mirrorValue, writeField } from "../utils/field_mirror";
import { HeldTarget } from "../utils/held_target";
import { isRtl } from "../utils/logical_scroll";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { OwnedPointerSession } from "../utils/owned_pointer_session";
import { rangeFraction } from "../utils/range";
import { type SteppedRange, snapSteppedValue, stepSteppedValue } from "../utils/stepped_value";

/** CSS custom properties exposing each thumb's position (0..1) to the consumer. */
const START_PROPERTY = "--stimeo--range-slider-start";
const END_PROPERTY = "--stimeo--range-slider-end";
const DEFAULT_MIN = 0;
const DEFAULT_MAX = 100;

/**
 * Headless, accessible **two-thumb range slider** behavior (APG Slider —
 * Multi-Thumb). A derivative of `stimeo--slider`: it manages two thumbs
 * (`start` ≤ `end`) that constrain each other.
 *
 * Markup contract (identifier: `stimeo--range-slider`):
 *   <div data-controller="stimeo--range-slider"
 *        data-stimeo--range-slider-min-value="0"
 *        data-stimeo--range-slider-max-value="100"
 *        data-stimeo--range-slider-step-value="1"
 *        data-stimeo--range-slider-start-value="20"
 *        data-stimeo--range-slider-end-value="80">
 *     <input type="hidden" name="price_min" data-stimeo--range-slider-target="startField" />
 *     <input type="hidden" name="price_max" data-stimeo--range-slider-target="endField" />
 *     <div data-stimeo--range-slider-target="track"
 *          data-action="pointerdown->stimeo--range-slider#onPointerDown">
 *       <div role="slider" tabindex="0" aria-label="Minimum"
 *            data-stimeo--range-slider-target="startThumb"
 *            data-action="keydown->stimeo--range-slider#onKeydown"></div>
 *       <div role="slider" tabindex="0" aria-label="Maximum"
 *            data-stimeo--range-slider-target="endThumb"
 *            data-action="keydown->stimeo--range-slider#onKeydown"></div>
 *     </div>
 *   </div>
 *
 * All published state is settled before its reports. A synchronous listener
 * that confirms another value leaves that newer confirmation to report itself;
 * reports still pending for the replaced value are not sent. A read-only listener
 * or a confirmation that moves no published value leaves pending reports intact.
 * An event already being dispatched still reaches its remaining listeners.
 *
 * @remarks
 * Behavior only — the consumer owns all layout (positioning the thumbs and the
 * selected range from the fractions). Only the horizontal orientation is handled.
 * Each thumb's movable range is bounded by the *other* thumb's current value,
 * reflected on its `aria-valuemin`/`aria-valuemax` so assistive tech announces the
 * live constraint.
 *
 * Behavior provided (per focused thumb):
 * - `ArrowRight`/`ArrowUp` increase and `ArrowLeft`/`ArrowDown` decrease by one
 *   step; `Home`/`End` jump to that thumb's movable min/max; `PageUp`/`PageDown`
 *   move by ten steps. A thumb never crosses the other.
 * - Pointer press/drag on the track moves the nearest thumb.
 *   When the thumbs overlap, a press above their shared value selects `end`
 *   and a press below selects `start`, so the pair remains expandable.
 * - `min`, `max`, `start`, and `end` must be finite. Invalid runtime endpoints
 *   fall back to `0`/`100`; invalid thumb Values fall back to the corresponding
 *   effective endpoint. A `max` below `min` collapses the range to `min`.
 * - `step` must be finite and positive; invalid runtime input falls back to `1`.
 *   Finite movable endpoints remain allowed off the shared step grid.
 *
 * `change` and `reconcile` dispatch `{ start: number, end: number }`.
 *
 * The Values are inputs. A declared pair that is reversed, off the step grid or
 * outside the range stays in its attributes as the page wrote it; the thumbs'
 * ARIA, the fractions and the fields publish the normalized, ordered pair
 * instead, and only a move the user makes writes `start` / `end`. `change`
 * reports a move the user made that left the pair somewhere other than the pair
 * last published. When a Value the page changes at runtime — a Turbo morph or
 * application code — moves the published pair, `reconcile` reports it once per
 * batch with the same detail, so a consumer can tell its user's move from the
 * page's. Connecting reports neither, except a pair that a morph changed as it
 * moved the slider. A move handled before a page write to either end is
 * repainted reads the written pair, so its `change` covers the write as well,
 * and a move that ends on the pair last published reports nothing. An event dispatched from script runs every listener with no
 * microtask between them, so a write made just before it, or by a listener
 * that runs ahead of the range slider, is handled that way. An event the
 * browser dispatches runs microtasks between the listeners it calls
 * separately, so a write made by one called ahead of the range slider's — a
 * capture listener on an ancestor or on `document`, a `:capture` action, or a
 * listener added to a thumb or the track before the range slider's action was
 * bound — is repainted, and reported as `reconcile`, before the move is
 * measured from it. Stimulus calls the actions an element declares for one
 * event and one set of listener options from a single listener, in declaration
 * order, so a write made by an action declared before the range slider's own
 * on a thumb or the track is handled like a write within an event dispatched
 * from script.
 *
 * The optional `startField` / `endField` targets mirror the normalized pair so
 * the range can be submitted and read server-side. An end the user moved emits
 * a native bubbling `change` from its own field, the way a form control does,
 * so `stimeo--auto-submit` and form-level validation hear it; the end that did
 * not move stays quiet. Both mirrors are refreshed silently on connect, on a
 * replacement field, and whenever a morph or application code writes a Value.
 *
 * The fractions are value ratios, not positions, so only the consumer knows
 * whether their track mirrors under RTL. Set `logicalTrack` to declare that it
 * does: the pointer mapping and the horizontal arrow pair then follow the `track`
 * target's writing direction (the root's while no `track` target is present). Left
 * unset, nothing here reads `direction`.
 */
export class RangeSliderController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  readonly #fieldWrites = new WeakMap<HTMLInputElement, number>();
  /** The form fields that submit the pair, and the earlier ones still held. */
  readonly #startFields = new HeldTarget(this, "startField", () => this.startFieldTargets);
  readonly #endFields = new HeldTarget(this, "endField", () => this.endFieldTargets);

  readonly #moves = new MoveCounter();
  #move = 0;

  static override targets = ["track", "startThumb", "endThumb", "startField", "endField"];
  static override values = {
    min: { type: Number, default: DEFAULT_MIN },
    max: { type: Number, default: DEFAULT_MAX },
    step: { type: Number, default: 1 },
    start: { type: Number, default: 0 },
    end: { type: Number, default: 100 },
    logicalTrack: { type: Boolean, default: false },
  };

  static valueConstraints = {
    min: NUMBER_BOUNDS.finite,
    max: NUMBER_BOUNDS.finite,
    step: NUMBER_BOUNDS.positive,
    start: NUMBER_BOUNDS.finite,
    end: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof RangeSliderController.values>;
  static actions = ["onKeydown", "onPointerDown"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly trackTargets: HTMLElement[];
  declare readonly startThumbTargets: HTMLElement[];
  declare readonly endThumbTargets: HTMLElement[];
  declare readonly startFieldTargets: HTMLInputElement[];
  declare readonly endFieldTargets: HTMLInputElement[];
  declare minValue: number;
  declare maxValue: number;
  declare stepValue: number;
  declare startValue: number;
  declare endValue: number;
  declare logicalTrackValue: boolean;

  /** One initiating pointer owns each live drag and its stable target snapshot. */
  #drag: RangeSliderDrag | null = null;

  /**
   * The pair last published: taken on connect, unless a morph moved the slider,
   * then moved by each user commit and by each repaint that reports a page-driven
   * move.
   */
  #settled: RangePair = { start: DEFAULT_MIN, end: DEFAULT_MAX };

  /** The track a press is measured on. */
  readonly #tracks = new HeldTarget(this, "track", () => this.trackTargets);
  /** The thumbs that show the pair, and the earlier ones still held. */
  readonly #startThumbs = new HeldTarget(this, "startThumb", () => this.startThumbTargets);
  readonly #endThumbs = new HeldTarget(this, "endThumb", () => this.endThumbTargets);

  /** The current track owns direction; incomplete markup falls back to the root. */
  get #directionElement(): HTMLElement {
    return this.#tracks.resolve() ?? this.element;
  }

  /**
   * Collapses a morph that swaps render inputs into one repaint, and refuses the
   * pass Stimulus delivers before `connect()`.
   */
  readonly #repaint = new MorphRenderWatcher(() => this.#render(), { acrossMoves: true });

  /**
   * Renders the normalized, ordered pair without writing it back, and takes it
   * as the baseline, so connecting reports nothing. As a morph moves the slider,
   * both are left to the pass it resumes.
   */
  override connect(): void {
    this.#tracks.connect();
    this.#startThumbs.connect();
    this.#endThumbs.connect();
    this.#startFields.connect();
    this.#endFields.connect();
    const isResuming = this.#repaint.isResuming(this.element);
    this.#repaint.observe(this.element);
    if (isResuming) return;
    this.#settled = this.#currentPair(this.#effectiveRange);
    this.#render();
  }

  /** Cancels any active pointer drag so document listeners never leak. */
  override disconnect(): void {
    this.#repaint.disconnect();
    this.#endDrag();
  }

  /** Repaints when application code (or a Turbo morph) changes `min` at runtime. */
  minValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `max` at runtime. */
  maxValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `step` at runtime. */
  stepValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `start` at runtime. */
  startValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `end` at runtime. */
  endValueChanged(): void {
    this.#repaint.schedule();
  }

  /**
   * Hydrates a replacement start thumb, and gives it a live drag of that end that has no thumb
   * left, also when it is the dragged one that comes back. One that waits behind another is
   * left alone until it is the first.
   */
  startThumbTargetConnected(thumb: HTMLElement): void {
    if (thumb !== this.#startThumbs.resolve()) return;
    const range = this.#effectiveRange;
    const pair = this.#currentPair(range);
    this.#renderStartThumb(thumb, pair, range);
    this.#renderFractions(pair, range);
    if (this.#drag?.kind === "start" && this.#drag.left) this.#handOver(this.#drag, thumb);
    this.#repaint.schedule();
  }

  /**
   * Brings the start thumb that stays to the current pair, and gives it a live drag of the one
   * that left. It hears of no arrival when it already waited behind that one.
   */
  startThumbTargetDisconnected(thumb: HTMLElement): void {
    this.#startThumbs.depart(thumb);
    if (this.#drag?.thumb === thumb) {
      const next = this.#startThumbs.resolve();
      if (next) {
        const range = this.#effectiveRange;
        this.#renderStartThumb(next, this.#currentPair(range), range);
        this.#handOver(this.#drag, next);
      } else {
        this.#drag.left = true;
      }
    }
    this.#repaint.schedule();
  }

  /** Hydrates a replacement end thumb as {@link startThumbTargetConnected} does a start one. */
  endThumbTargetConnected(thumb: HTMLElement): void {
    if (thumb !== this.#endThumbs.resolve()) return;
    const range = this.#effectiveRange;
    const pair = this.#currentPair(range);
    this.#renderEndThumb(thumb, pair, range);
    this.#renderFractions(pair, range);
    if (this.#drag?.kind === "end" && this.#drag.left) this.#handOver(this.#drag, thumb);
    this.#repaint.schedule();
  }

  /** Fills a start field inserted or replaced at runtime on the next repaint. */
  startFieldTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Brings the start field that stays to the current pair when an earlier one leaves. */
  startFieldTargetDisconnected(field: HTMLInputElement): void {
    this.#startFields.depart(field);
    this.#repaint.schedule();
  }

  /** Fills an end field inserted or replaced at runtime on the next repaint. */
  endFieldTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Brings the end field that stays to the current pair when an earlier one leaves. */
  endFieldTargetDisconnected(field: HTMLInputElement): void {
    this.#endFields.depart(field);
    this.#repaint.schedule();
  }

  /** Treats an end thumb that left as {@link startThumbTargetDisconnected} does a start one. */
  endThumbTargetDisconnected(thumb: HTMLElement): void {
    this.#endThumbs.depart(thumb);
    if (this.#drag?.thumb === thumb) {
      const next = this.#endThumbs.resolve();
      if (next) {
        const range = this.#effectiveRange;
        this.#renderEndThumb(next, this.#currentPair(range), range);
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

  /**
   * Keyboard stepping for whichever thumb is focused (the action's element). The
   * end it moves is read from that element among every start and end thumb, so a
   * thumb that coexists behind an earlier one answers its keys too, and so does one
   * whose target attribute is away just then.
   */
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
    const thumb = event.currentTarget as HTMLElement;
    const isStart = this.#startThumbs.ownerOf(thumb) !== null;
    const isEnd = this.#endThumbs.ownerOf(thumb) !== null;
    const effectiveRange = this.#effectiveRange;
    const pair = this.#currentPair(effectiveRange);
    let kind: RangeThumb;
    let current: number;
    let range: { min: number; max: number; step: number; base: number };
    if (isStart) {
      kind = "start";
      current = pair.start;
      range = {
        min: effectiveRange.min,
        max: pair.end,
        step: effectiveRange.step,
        base: effectiveRange.min,
      };
    } else {
      if (!isEnd) return;
      kind = "end";
      current = pair.end;
      range = {
        min: pair.start,
        max: effectiveRange.max,
        step: effectiveRange.step,
        base: effectiveRange.min,
      };
    }

    let next: number | null = null;
    // On a mirrored track the greater value sits at the visual left, so the
    // horizontal pair trades places; `Home`/`End` name bounds, not a direction.
    switch (
      this.logicalTrackValue ? logicalArrowKey(event.key, this.#directionElement) : event.key
    ) {
      case "ArrowRight":
      case "ArrowUp":
        next = stepSteppedValue(current, 1, range);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        next = stepSteppedValue(current, -1, range);
        break;
      case "PageUp":
        next = stepSteppedValue(current, 10, range);
        break;
      case "PageDown":
        next = stepSteppedValue(current, -10, range);
        break;
      case "Home":
        next = range.min;
        break;
      case "End":
        next = range.max;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.#moveThumb(kind, next);
  }

  /** Begins a pointer drag on the track, moving the thumb nearest the press. */
  onPointerDown(event: PointerEvent): void {
    const track = this.#tracks.resolve();
    const startThumb = this.#startThumbs.resolve();
    const endThumb = this.#endThumbs.resolve();
    if (event.button !== 0 || this.#drag || !track || !startThumb || !endThumb) return;
    // Resolve the direction once for the whole gesture: reading it per move
    // would query computed style on every frame, and a drag that flipped
    // mid-gesture would be incoherent anyway.
    const mirrored = this.logicalTrackValue && isRtl(track);
    const value = this.#valueFromClientX(event.clientX, mirrored, track);
    if (value === null) return;
    event.preventDefault();

    // Pick the nearer thumb. An ordinary midpoint tie stays deterministic on
    // start; an overlapped pair uses the press direction so it can expand.
    const pair = this.#currentPair(this.#effectiveRange);
    const kind = this.#nearestThumb(value, pair);
    const thumb = kind === "start" ? startThumb : endThumb;
    this.#moveThumb(kind, value);
    thumb.focus();

    const drag: RangeSliderDrag = { pointer: null, track, thumb, left: false, kind };
    drag.pointer = new OwnedPointerSession(event, track, {
      move: (move) => {
        if (!track.isConnected) {
          this.#endDrag();
          return;
        }
        const moved = this.#valueFromClientX(move.clientX, mirrored, track);
        if (moved !== null) this.#moveThumb(kind, moved);
      },
      end: () => {
        if (this.#drag === drag) this.#drag = null;
      },
    });
    this.#drag = drag;
  }

  /** Maps a pointer X coordinate to a raw value using the track geometry. */
  #valueFromClientX(clientX: number, mirrored: boolean, track: HTMLElement): number | null {
    const rect = track.getBoundingClientRect();
    if (rect.width === 0) return null;
    const offset = (clientX - rect.left) / rect.width;
    const fraction = mirrored ? 1 - offset : offset;
    const range = this.#effectiveRange;
    return range.min + fraction * (range.max - range.min);
  }

  /**
   * Chooses the closest thumb while keeping an overlapped pair expandable.
   * Ordinary midpoint ties stay deterministic on `start`; at an overlap, a
   * press above the shared value selects `end` and a press below selects
   * `start`.
   */
  #nearestThumb(value: number, pair: RangePair): RangeThumb {
    const startDistance = Math.abs(value - pair.start);
    const endDistance = Math.abs(value - pair.end);
    if (endDistance < startDistance) return "end";
    if (pair.start === pair.end && value > pair.start) return "end";
    return "start";
  }

  /** Moves one thumb to a new raw value, keeping the pair ordered. */
  #moveThumb(kind: RangeThumb, raw: number): void {
    const pair = this.#currentPair(this.#effectiveRange);
    if (kind === "start") {
      this.#commit(raw, pair.end, "start");
    } else {
      this.#commit(pair.start, raw, "end");
    }
  }

  /**
   * Clamps and snaps the pair a user's move of the `moving` thumb produced,
   * stops that thumb at its partner, stores the pair, and reflects it onto the
   * thumbs' ARIA attributes and the range custom properties. The pair is
   * reported as `change` when it differs from the pair last published — not from
   * the pair the move started from — so a page write no repaint has published
   * yet is reported once, as this change, and a move that ends on the pair last
   * published reports nothing. The baseline moves before any report goes out,
   * so the repaint the Value writes schedule — and any move a subscriber makes
   * while the report is dispatched — is measured from this pair.
   */
  #commit(start: number, end: number, moving: RangeThumb): void {
    const range = this.#effectiveRange;
    let nextStart = snapSteppedValue(start, range);
    let nextEnd = snapSteppedValue(end, range);
    // Keep them ordered: a thumb pushed past its partner stops at the partner.
    if (nextStart > nextEnd) {
      if (moving === "start") nextStart = nextEnd;
      else nextEnd = nextStart;
    }

    const pair = { start: nextStart, end: nextEnd };
    const reported = this.#settled;
    this.#settled = pair;
    const changed = nextStart !== reported.start || nextEnd !== reported.end;
    if (changed) this.#move = this.#moves.record();
    const move = this.#move;
    if (!Object.is(this.startValue, nextStart)) this.startValue = nextStart;
    if (!Object.is(this.endValue, nextEnd)) this.endValue = nextEnd;
    this.#renderPair(pair, range);
    const fields = this.#mirrorFields(pair);
    for (const [field, value, write] of fields) {
      if (field.value === value && this.#fieldWrites.get(field) === write) commitField(field);
    }
    if (!this.#moves.isLatest(move)) return;
    if (changed) {
      this.dispatch("change", { detail: { start: nextStart, end: nextEnd } });
    }
  }

  /**
   * Reflects the Values the page supplied without writing them back. A published
   * pair that moved from the last one is reported once as `reconcile`; the
   * fields follow without a native `change`.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    const range = this.#effectiveRange;
    const pair = this.#currentPair(range);
    this.#renderPair(pair, range);
    this.#mirrorFields(pair);
    const settled = this.#settled;
    if (pair.start === settled.start && pair.end === settled.end) return;
    this.#settled = pair;
    this.#move = this.#moves.record();
    this.dispatch("reconcile", { detail: { start: pair.start, end: pair.end } });
  }

  /** Records each field write so a later write back to the same value supersedes it. */
  #writeField(field: HTMLInputElement, value: string): boolean {
    if (!writeField(field, value)) return false;
    this.#fieldWrites.set(field, (this.#fieldWrites.get(field) ?? 0) + 1);
    return true;
  }

  /**
   * Writes both optional fields before any listener observes the pair. Each
   * moved field is returned with its value so a user commit can report it while
   * that value remains current, even when a listener replaces only the other end.
   */
  #mirrorFields(pair: RangePair): [HTMLInputElement, string, number][] {
    const fields: [HTMLInputElement, string, number][] = [];
    const mirror = (held: HeldTarget<HTMLInputElement>, value: string) => {
      const field = mirrorValue(held, value, (each) => this.#writeField(each, value));
      if (field) fields.push([field, value, this.#fieldWrites.get(field) ?? 0]);
    };
    mirror(this.#startFields, String(pair.start));
    mirror(this.#endFields, String(pair.end));
    return fields;
  }

  /** Reflects one normalized pair onto both thumbs and CSS properties. */
  #renderPair(pair: RangePair, range: SteppedRange): void {
    this.#startThumbs.show((thumb) => this.#renderStartThumb(thumb, pair, range));
    this.#endThumbs.show((thumb) => this.#renderEndThumb(thumb, pair, range));
    this.#renderFractions(pair, range);
  }

  /** Writes only changed ARIA for the lower thumb. */
  #renderStartThumb(thumb: HTMLElement, pair: RangePair, range: SteppedRange): void {
    this.#setAria(thumb, "aria-valuemin", range.min);
    this.#setAria(thumb, "aria-valuemax", pair.end);
    this.#setAria(thumb, "aria-valuenow", pair.start);
  }

  /** Writes only changed ARIA for the upper thumb. */
  #renderEndThumb(thumb: HTMLElement, pair: RangePair, range: SteppedRange): void {
    this.#setAria(thumb, "aria-valuemin", pair.start);
    this.#setAria(thumb, "aria-valuemax", range.max);
    this.#setAria(thumb, "aria-valuenow", pair.end);
  }

  /** Writes one numeric ARIA attribute only when its serialized value changed. */
  #setAria(thumb: HTMLElement, name: string, value: number): void {
    setAttributeIfChanged(thumb, name, String(value));
  }

  /** Writes the two behavior-only fraction hooks only when they changed. */
  #renderFractions(pair: RangePair, range: SteppedRange): void {
    const start = String(rangeFraction(pair.start, range.min, range.max));
    const end = String(rangeFraction(pair.end, range.min, range.max));
    if (this.element.style.getPropertyValue(START_PROPERTY) !== start) {
      this.element.style.setProperty(START_PROPERTY, start);
    }
    if (this.element.style.getPropertyValue(END_PROPERTY) !== end) {
      this.element.style.setProperty(END_PROPERTY, end);
    }
  }

  /** Current normalized and ordered pair derived from live declarative Values. */
  #currentPair(range: SteppedRange): RangePair {
    const rawStart = this.#safeStart;
    const rawEnd = this.#safeEnd;
    const start = snapSteppedValue(rawStart, range);
    const end = snapSteppedValue(rawEnd, range);
    if (start <= end) return { start, end };
    return { start: end, end: start };
  }

  /**
   * Finite ordered range used by ARIA, keyboard, pointer, and CSS reflection.
   * Invalid endpoints fall back to the public defaults; an authored `max`
   * below `min` collapses to the finite minimum.
   */
  get #effectiveRange(): SteppedRange {
    const min = this.#safeMin;
    const authoredMax = this.#safeMax;
    return { min, max: Math.max(min, authoredMax), step: this.#safeStep, base: min };
  }

  /**
   * Moves a live drag onto `thumb`, and the focus with it, unless the user has taken that to
   * another element than the thumb the drag was on.
   */
  #handOver(drag: RangeSliderDrag, thumb: HTMLElement): void {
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
      RangeSliderController.values.min.default,
      RangeSliderController.valueConstraints.min,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      RangeSliderController.values.max.default,
      RangeSliderController.valueConstraints.max,
    );
  }

  /** Current `step` declaration resolved against its numeric contract. */
  get #safeStep(): number {
    return this.#numbers.read(
      this,
      "step",
      this.stepValue,
      RangeSliderController.values.step.default,
      RangeSliderController.valueConstraints.step,
    );
  }

  /** Current `start` declaration resolved against its numeric contract. */
  get #safeStart(): number {
    return this.#numbers.read(
      this,
      "start",
      this.startValue,
      this.#effectiveRange.min,
      RangeSliderController.valueConstraints.start,
    );
  }

  /** Current `end` declaration resolved against its numeric contract. */
  get #safeEnd(): number {
    return this.#numbers.read(
      this,
      "end",
      this.endValue,
      this.#effectiveRange.max,
      RangeSliderController.valueConstraints.end,
    );
  }
}

/** Which thumb owns a keyboard or pointer move. */
type RangeThumb = "start" | "end";

/** One normalized pair reflected on the two public slider roles. */
interface RangePair {
  readonly start: number;
  readonly end: number;
}

/** Stable DOM and gesture state owned for the duration of one pointer drag. */
interface RangeSliderDrag {
  pointer: OwnedPointerSession | null;
  readonly track: HTMLElement;
  /** The thumb the drag is on. It can have left with none to follow it. */
  thumb: HTMLElement;
  /** Whether its thumb left with none to take its place, so the next first one takes it. */
  left: boolean;
  readonly kind: RangeThumb;
}
