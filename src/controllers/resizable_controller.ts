import { Controller } from "@hotwired/stimulus";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { ownerIndex } from "../utils/event_owner";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { StylePropertyLease } from "../utils/style_property_lease";
import { TabindexLoan } from "../utils/tabindex_loan";

/** Value defaults, reused when a declaration cannot be read as a percentage. */
const DEFAULT_MIN = 0;
const DEFAULT_MAX = 100;
const DEFAULT_VALUE = 50;
const DEFAULT_STEP = 1;

/** The custom property that carries the position. */
const FRACTION = "--stimeo--resizable-fraction";

/**
 * Headless, highly accessible Window Splitter / Resizable panes logic.
 *
 * Markup contract (identifier: `stimeo--resizable`):
 *   <div id="editor-split" data-controller="stimeo--resizable"
 *        data-stimeo--resizable-min-value="20"
 *        data-stimeo--resizable-max-value="80"
 *        data-stimeo--resizable-step-value="1"
 *        data-stimeo--resizable-value-value="50">
 *     <div data-stimeo--resizable-target="primary" id="pane-1">Pane A</div>
 *     <div role="separator" tabindex="0" aria-orientation="vertical"
 *          aria-controls="pane-1" aria-valuemin="20" aria-valuemax="80"
 *          aria-valuenow="50" aria-label="Resize splitter"
 *          data-stimeo--resizable-target="separator"
 *          data-action="pointerdown->stimeo--resizable#onPointerDown
 *                       keydown->stimeo--resizable#onKeydown"></div>
 *     <div data-stimeo--resizable-target="secondary">Pane B</div>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Window Splitter** pattern:
 * - Robust dragging track using W3C `setPointerCapture` to ensure uninterrupted dragging
 *   even when pointers quickly stray outside the separator area.
 * - Arrow keys move the divider by `step` percent, along the axis
 *   `aria-orientation` names; `Home` / `End` jump to the ends of the range.
 * - `Enter` collapses the primary pane to the minimum and puts it back where it
 *   was, which is what the pattern means by restoring a previous position.
 * - Root-level CSS custom property `--stimeo--resizable-fraction` (`position / 100`) driving
 *   presentation styles.
 * - `F6` cycles focus through the panes, which the pattern lists as optional.
 *
 * `change` and `reconcile` dispatch `{ value: number, fraction: number }`.
 *
 * @remarks
 * Behavior only. The controller adjusts the CSS custom property on the root element,
 * updates ARIA values on the separator, and emits `stimeo--resizable:change` events.
 *
 * Both the range and the position are percentages. A bound that is not a finite
 * number falls back to its Value default, a maximum below the minimum collapses
 * onto that minimum, and a step that is not a positive finite number falls back
 * to `1` — so an unreadable declaration narrows what the widget can do without
 * ever publishing `NaN` to CSS or to assistive tech.
 *
 * The Values are inputs. A declared `value` outside the range stays in its
 * attribute as the page wrote it; the separator's ARIA, the fraction and both
 * events carry the clamped position instead, and only a move the user makes
 * writes `value`. `change` reports a key press, drag or toggle that moved the
 * position from the one last confirmed — a drag once, when it ends — and
 * nothing for one that leaves it there: a key at an edge, a press released
 * without moving, a drag released where it started. When a Value the page
 * changes at runtime — a Turbo morph or application code — moves the position,
 * `reconcile` reports it once per batch with the same detail, so a consumer can
 * tell its user's move from the page's. Connecting reports neither, except a
 * position that a morph changed as it moved the splitter. The position last
 * confirmed is the one connecting published, or the one before where a morph
 * moved the splitter, moved by each `change` and `reconcile`; the positions a
 * drag paints on the way do not move it.
 *
 * **A Turbo morph leaves the position where the user moved it**, and a drag going, where the
 * element keeps an authored `id` or `data-value`, every present key matches, and the server renders
 * the same `value`. The panes and separator need no keys. A `value` the server changed is the
 * page's move, and so is the server's on an element with neither identity key.
 *
 * `aria-orientation` is the author's, and its absence means `horizontal` — the
 * value ARIA gives a separator that does not say. Reading any other default here
 * would make the announced axis and the answering arrow keys disagree.
 */
export class ResizableController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["primary", "secondary", "separator"];
  static override values = {
    min: { type: Number, default: DEFAULT_MIN },
    max: { type: Number, default: DEFAULT_MAX },
    step: { type: Number, default: DEFAULT_STEP },
    value: { type: Number, default: DEFAULT_VALUE },
  };

  static valueConstraints = {
    min: NUMBER_BOUNDS.finite,
    max: NUMBER_BOUNDS.finite,
    step: NUMBER_BOUNDS.positive,
    value: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof ResizableController.values>;
  static actions = ["onKeydown", "onPointerDown", "toggle"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly primaryTargets: HTMLElement[];
  declare readonly secondaryTargets: HTMLElement[];
  declare readonly separatorTargets: HTMLElement[];

  declare minValue: number;
  declare maxValue: number;
  declare stepValue: number;
  declare valueValue: number;

  /** Where the divider sat before the current collapse; `null` when unknown. */
  #valueBeforeCollapse: number | null = null;

  /**
   * The position last painted: moved by each move the user makes — every step of
   * a drag included — and by each repaint that finds a page-driven move.
   */
  #painted = DEFAULT_VALUE;

  /**
   * The position last confirmed: the one connecting published, unless a morph
   * moved the splitter, then moved by each `change` and `reconcile`. A drag moves
   * the painted position step by step and this one only when it ends.
   */
  #confirmed = DEFAULT_VALUE;

  /**
   * The pointer drag in progress: the separator holding the pointer, the pointer's
   * id, and the abort that ends the listeners the drag added to that separator.
   */
  #drag: {
    readonly separator: HTMLElement;
    readonly pointerId: number;
    readonly abort: AbortController;
  } | null = null;

  /** The panes `F6` moves the focus between. */
  readonly #primaries = new HeldTarget(this, "primary", () => this.primaryTargets);
  readonly #secondaries = new HeldTarget(this, "secondary", () => this.secondaryTargets);

  /** The separator that shows the position, and the earlier ones still held. */
  readonly #separators = new HeldTarget(
    this,
    "separator",
    () => this.separatorTargets,
    (separator) => {
      for (const lease of [this.#now, this.#min, this.#max]) lease.return(separator);
    },
  );

  /** Owns the `value` Value the user's moves write. */
  readonly #moved = new AttributeLease<HTMLElement>(`data-${this.identifier}-value-value`, this);
  /** Owns the `data-dragging` of the drag in progress. */
  readonly #dragging = new AttributeLease<HTMLElement>("data-dragging", this);
  /** Owns the fraction consumer CSS multiplies a pane by. */
  readonly #fraction = new StylePropertyLease(FRACTION, this);
  /** Own what the separator says of the position and its range. */
  readonly #now = new AttributeLease<HTMLElement>("aria-valuenow", this);
  readonly #min = new AttributeLease<HTMLElement>("aria-valuemin", this);
  readonly #max = new AttributeLease<HTMLElement>("aria-valuemax", this);

  /** `tabindex` lent to a pane so `F6` can put focus on it; panes carry none. */
  readonly #paneTabindex = new TabindexLoan("-1", this.identifier);

  /** The pane cycle listener of one connection, released on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /** Folds the range and position inputs of one morph batch into a single paint. */
  readonly #repaint = new MorphRenderWatcher(() => this.#render(), { acrossMoves: true });

  override connect(): void {
    this.#paneTabindex.reclaimWithin(this.element);
    for (const held of [this.#primaries, this.#secondaries, this.#separators]) held.connect();
    const isResuming = this.#repaint.isResuming(this.element);
    this.#repaint.observe(this.element);
    // Stimulus fires the value callbacks before connect, where the coalescer
    // ignores them, so the first paint has to be asked for directly. The
    // position it publishes is taken as reported first, so connecting reports
    // nothing. As a morph moves the splitter, both are left to the pass it resumes.
    if (!isResuming) {
      this.#confirmed = this.#position;
      this.#render();
    }
    // Bound on the root rather than the panes so the cycle continues once focus
    // has left the separator — the panes hold consumer markup and the next F6
    // arrives from inside one of them.
    this.#listeners.add(this.element, "keydown", this.#onCycleKeydown);
  }

  /** Cancels any active pointer drag so listeners never leak past disconnect. */
  override disconnect(): void {
    this.#endDrag();
    this.#listeners.dispose();
    this.#repaint.disconnect();
    this.#paneTabindex.returnAll();
    // What leaves the document keeps the position, for when the user comes back to it.
    if (this.element.isConnected && DetachGate.isDetached(this)) {
      this.#moved.return(this.element);
      this.#fraction.return(this.element);
    }
  }

  /** Moves focus to the next pane on `F6`, wrapping; entering at the first one. */
  readonly #onCycleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "F6") return;
    // Japanese input methods bind F6 to a conversion, so a press that belongs to
    // a composition steers that conversion and must not move focus away from it.
    if (event.isComposing) return;
    // A descendant widget that already claimed the key must not ALSO cycle the
    // panes; this listener sees consumer markup, so composition depends on it.
    if (event.defaultPrevented) return;
    // The pattern binds a bare F6 only. A chorded one is the browser's or the
    // OS's (Ctrl+F6 cycles frames in several browsers).
    if (hasModifierChord(event)) return;

    const panes = [this.#primaries.resolve(), this.#secondaries.resolve()].filter(
      (pane) => pane !== null,
    );
    const current = ownerIndex(panes, event.target);
    // With no panes the modulo is NaN and the read is undefined, which is the
    // same "nowhere to go" this guard answers for a cycle that has ends.
    const next = panes[(current + 1) % panes.length];
    if (!next) return;

    event.preventDefault();
    this.#paneTabindex.lend(next);
    next.focus();
  };

  /** Re-renders when application code (or a Turbo morph) changes `value` at runtime. */
  valueValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Re-renders when application code (or a Turbo morph) changes `min` at runtime. */
  minValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Re-renders when application code (or a Turbo morph) changes `max` at runtime. */
  maxValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Takes hold of the first pane when it arrives. */
  primaryTargetConnected(): void {
    this.#primaries.resolve();
  }

  /** Lets go of a first pane that no longer resolves as the target. */
  primaryTargetDisconnected(pane: HTMLElement): void {
    this.#primaries.depart(pane);
  }

  /** Takes hold of the second pane when it arrives. */
  secondaryTargetConnected(): void {
    this.#secondaries.resolve();
  }

  /** Lets go of a second pane that no longer resolves as the target. */
  secondaryTargetDisconnected(pane: HTMLElement): void {
    this.#secondaries.depart(pane);
  }

  /** Re-publishes range and position onto a separator swapped in after connect. */
  separatorTargetConnected(): void {
    this.#repaint.schedule();
  }

  /**
   * Ends a drag whose separator stopped being a target, and brings the separator
   * that stays to the current position. A separator still among the targets has
   * only moved inside the element, and its drag goes on.
   */
  separatorTargetDisconnected(separator: HTMLElement): void {
    this.#separators.depart(separator);
    if (this.#drag?.separator === separator && !this.separatorTargets.includes(separator)) {
      this.#endDrag();
    }
    this.#repaint.schedule();
  }

  /**
   * Starts active pointer drag tracking and locks capture on the separator pressed, so
   * a separator that coexists behind an earlier one drags itself. A press that lands on
   * no separator drags the first one.
   *
   * @stimeoListenerLifetime operation the drag's own signal is aborted when the drag
   *   ends, before the next drag starts, and on disconnect.
   */
  onPointerDown(event: PointerEvent): void {
    const first = this.#separators.resolve();
    if (!first || event.button !== 0) return;

    event.preventDefault();

    const separator = this.#separators.ownerOf(event.target) ?? first;
    separator.setPointerCapture(event.pointerId);
    // preventDefault() above suppresses the implicit focus, so move focus
    // explicitly — otherwise keyboard (arrow) adjustments never reach the
    // separator after a pointer interaction (WCAG 2.1.1).
    separator.focus();

    this.#dragging.write(this.element, "true");

    this.#drag?.abort.abort();
    const abort = new AbortController();
    this.#drag = { separator, pointerId: event.pointerId, abort };
    separator.addEventListener("pointermove", this.#onPointerMove, { signal: abort.signal });
    separator.addEventListener("pointerup", this.#onPointerUp, { signal: abort.signal });
    separator.addEventListener("pointercancel", this.#onPointerUp, { signal: abort.signal });
  }

  /** Keydown adjustments for ArrowUp/Down/Left/Right and Home/End. */
  onKeydown(event: KeyboardEvent): void {
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    if (!this.#separators.resolve()) return;

    const { min, max } = this.#range;
    const isVertical = this.#isVertical;

    let handled = true;
    let nextValue = this.#position;

    switch (event.key) {
      case "ArrowLeft":
        if (isVertical) {
          nextValue -= this.#step;
        } else {
          handled = false;
        }
        break;
      case "ArrowRight":
        if (isVertical) {
          nextValue += this.#step;
        } else {
          handled = false;
        }
        break;
      case "ArrowUp":
        if (!isVertical) {
          nextValue -= this.#step;
        } else {
          handled = false;
        }
        break;
      case "ArrowDown":
        if (!isVertical) {
          nextValue += this.#step;
        } else {
          handled = false;
        }
        break;
      case "Home":
        nextValue = min;
        break;
      case "End":
        nextValue = max;
        break;
      case "Enter":
        event.preventDefault();
        this.toggle();
        return;
      default:
        handled = false;
        break;
    }

    if (handled) {
      event.preventDefault();
      this.#commit(nextValue);
    }
  }

  /** Collapses the primary pane to its minimum, or returns it to the last position. */
  toggle(): void {
    const { min, max } = this.#range;
    if (this.#position > min) {
      this.#valueBeforeCollapse = this.#position;
      this.#commit(min);
    } else {
      // With nothing remembered — a controller that connected to an already
      // collapsed pane — there is no previous position, so open the pane fully.
      const restored = this.#valueBeforeCollapse ?? max;
      this.#valueBeforeCollapse = null;
      this.#commit(restored);
    }
  }

  readonly #onPointerMove = (event: PointerEvent): void => {
    if (!this.element.contains(this.#separators.resolve())) return;

    const rect = this.element.getBoundingClientRect();
    const raw = this.#isVertical
      ? (event.clientX - rect.left) / rect.width
      : (event.clientY - rect.top) / rect.height;

    // A container with no extent divides by zero; treat that as the near end
    // rather than letting it reach the published fraction.
    const fraction = Number.isFinite(raw) ? Math.max(0, Math.min(raw, 1)) : 0;
    this.#move(Math.round(fraction * 100));
  };

  readonly #onPointerUp = (): void => {
    this.#endDrag();
    this.#confirm();
  };

  /**
   * Ends the drag in progress: the `data-dragging` hook, the listeners on the
   * separator that holds the pointer, and that separator's pointer capture. It
   * reads nothing from the current targets, so a separator removed or replaced
   * mid-drag cannot strand the hook or the listeners.
   */
  #endDrag(): void {
    this.#showNoDrag();
    const drag = this.#drag;
    this.#drag = null;
    if (!drag) return;
    drag.abort.abort();
    try {
      drag.separator.releasePointerCapture?.(drag.pointerId);
    } catch {
      // A pointer that has already ended holds no capture, and the engine throws for its id.
    }
  }

  /** Moves to a position the user chose and reports it if it moved. */
  #commit(raw: number): void {
    this.#move(raw);
    this.#confirm();
  }

  /**
   * Stores the clamped position the user moved to and paints it. The painted
   * position moves with it before anything is reported, so the repaint the Value
   * write schedules — and any move a subscriber makes while `change` is
   * dispatched — is measured from this position.
   */
  #move(raw: number): void {
    const { min, max } = this.#range;
    const position = Math.max(min, Math.min(raw, max));
    this.#moved.write(this.element, String(position));
    this.#painted = position;
    this.#paint();
  }

  /**
   * Publishes the position the Values declare without writing it back. A
   * position the user did not paint is the page's move, reported once as
   * `reconcile` unless it lands on the position last confirmed — a drag the page
   * puts back where it started has nothing new to report.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    // Where another position took the user's place, there is none to go back to.
    if (this.#moved.displaced(this.element) || this.#moved.isOther(this.element)) {
      this.#valueBeforeCollapse = null;
    }
    this.#paint();
    const position = this.#position;
    if (position === this.#painted) return;
    this.#painted = position;
    if (position === this.#confirmed) return;
    this.#confirmed = position;
    this.dispatch("reconcile", { detail: this.#detail(position) });
  }

  /**
   * Publishes the position: the fraction consumer CSS multiplies a pane by, and
   * the range assistive tech reads off the separator.
   */
  #paint(): void {
    if (this.#drag) this.#dragging.write(this.element, "true");
    else this.#showNoDrag();
    const { min, max } = this.#range;
    const position = this.#position;

    this.#fraction.write(this.element, String(position / 100));

    this.#separators.show((separator) => {
      this.#now.write(separator, String(position));
      this.#min.write(separator, String(min));
      this.#max.write(separator, String(max));
    });
  }

  /** Takes `data-dragging` off, also one nobody here wrote: it says that a drag is under way. */
  #showNoDrag(): void {
    this.#dragging.return(this.element);
    this.element.removeAttribute("data-dragging");
  }

  /**
   * Reports the published position as `change` when the user's operation moved
   * it from the position last confirmed. A key at an edge, a press released
   * without moving and a drag released where it started report nothing.
   */
  #confirm(): void {
    const position = this.#position;
    if (position === this.#confirmed) return;
    this.#confirmed = position;
    this.dispatch("change", { detail: this.#detail(position) });
  }

  /** The detail both events carry for `position`. */
  #detail(position: number): { value: number; fraction: number } {
    return { value: position, fraction: position / 100 };
  }

  /** The declared range after validation; an unreadable bound uses its default. */
  get #range(): { readonly min: number; readonly max: number } {
    const min = this.#safeMin;
    const max = this.#safeMax;
    // A maximum below the minimum describes no range at all; collapsing it onto
    // the minimum keeps the position inside something that can be announced.
    return { min, max: Math.max(min, max) };
  }

  /** The declared position, clamped into the validated range. */
  get #position(): number {
    const { min, max } = this.#range;
    const value = this.#safeValue;
    return Math.max(min, Math.min(value, max));
  }

  /** The keyboard increment; a non-positive or unreadable one uses the default. */
  get #step(): number {
    return this.#safeStep;
  }

  /** Whether the divider runs vertically; a separator that does not say is horizontal. */
  get #isVertical(): boolean {
    return this.#separators.resolve()?.getAttribute("aria-orientation") === "vertical";
  }
  /** Current `min` declaration resolved against its numeric contract. */
  get #safeMin(): number {
    return this.#numbers.read(
      this,
      "min",
      this.minValue,
      ResizableController.values.min.default,
      ResizableController.valueConstraints.min,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      ResizableController.values.max.default,
      ResizableController.valueConstraints.max,
    );
  }

  /** Current `step` declaration resolved against its numeric contract. */
  get #safeStep(): number {
    return this.#numbers.read(
      this,
      "step",
      this.stepValue,
      ResizableController.values.step.default,
      ResizableController.valueConstraints.step,
    );
  }

  /** Current `value` declaration resolved against its numeric contract. */
  get #safeValue(): number {
    return this.#numbers.read(
      this,
      "value",
      this.valueValue,
      ResizableController.values.value.default,
      ResizableController.valueConstraints.value,
    );
  }
}
