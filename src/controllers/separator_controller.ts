import { Controller } from "@hotwired/stimulus";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { type SteppedRange, snapSteppedValue, stepSteppedValue } from "../utils/stepped_value";

const DEFAULT_MIN = 0;
const DEFAULT_MAX = 100;

/** Reads authored range ARIA as strictly as a Value needs it: blank or non-finite is none. */
const finite = (authored: string): number | null => {
  const value = Number(authored);
  return authored.trim() !== "" && Number.isFinite(value) ? value : null;
};

/**
 * Headless **Separator** behavior. The normative source depends on the case:
 * a decorative divider follows the WAI-ARIA `separator` role
 * (https://www.w3.org/TR/wai-aria-1.2/#separator), while the focusable,
 * value-bearing divider follows the APG Window Splitter pattern
 * (https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/).
 *
 * Markup contract (identifier: `stimeo--separator`):
 *   <!-- decorative -->
 *   <div data-controller="stimeo--separator"
 *        data-stimeo--separator-orientation-value="horizontal"></div>
 *
 *   <!-- focusable, value-bearing -->
 *   <div data-controller="stimeo--separator"
 *        aria-labelledby="sidebar-heading" aria-controls="sidebar"
 *        data-stimeo--separator-orientation-value="vertical"
 *        data-stimeo--separator-focusable-value="true"
 *        data-stimeo--separator-min-value="0"
 *        data-stimeo--separator-max-value="100"
 *        data-stimeo--separator-step-value="1"
 *        data-stimeo--separator-value-value="50"
 *        data-action="keydown->stimeo--separator#onKeydown"></div>
 *
 * The Stimulus Values are the live inputs. The controller reflects them as
 * `role`, `tabindex`, `aria-orientation`, and the range ARIA while connected,
 * then restores the attributes it displaced once the element leaves the page or
 * the identifier leaves the element. Existing finite
 * range ARIA is hydrated into otherwise absent Values, which preserves
 * progressively enhanced server markup without leaving two live sources of
 * truth: once as it connects, and again where a morph brings other range ARIA
 * of the server's and still no Value. A declared Value is never overwritten, and
 * the normalized value is published through `aria-valuenow` without being written
 * back.
 *
 * A Turbo morph keeps the user's value while an authored `id` or `data-value` identifies the
 * element, all present keys match, and the server repeats its declaration. The published
 * attributes stay too, including `tabindex` on a focused separator. A changed declaration,
 * mismatched identity, or absence of both keys makes the separator follow the server.
 *
 * `change` and `reconcile` dispatch `{ value: number }`.
 *
 * @remarks
 * Behavior only — line drawing is the consumer's CSS. The axis follows Window
 * Splitter: a vertical divider takes ArrowLeft/ArrowRight, a horizontal one
 * takes ArrowUp/ArrowDown. Which end counts as an increase is not defined
 * there, so it follows the slider convention (ArrowRight/ArrowUp increase).
 * Home/End are optional in the pattern and are implemented here; F6 is not.
 *
 * A maximum below the effective minimum collapses to that minimum; non-finite
 * bounds use `0`/`100`, and an invalid or non-positive step uses `1`. Finite
 * endpoints remain reachable even when they do not align to the step grid.
 * `change` reports a key the user pressed that left the value somewhere other
 * than the value last published. Runtime Value changes — a Turbo morph or
 * application code — repaint once per batch, and when they move the value a
 * focusable separator publishes, `reconcile` reports it with the same detail,
 * so a consumer can tell its user's move from the page's. A key handled before
 * a page write is repainted reads the written value, so its `change` covers the
 * write as well, and a key that ends on the value last published reports
 * nothing. A key dispatched from script runs every listener with no microtask
 * between them, so a write made just before it, or by a listener that runs
 * ahead of the separator, is handled that way. A key the browser dispatches
 * runs microtasks between the listeners it calls separately, so a write made
 * by one called ahead of the separator's — a capture listener on an ancestor or
 * on `document`, a `:capture` action, or a listener added to the separator
 * before its action was bound — is repainted, and reported as `reconcile`,
 * before the key is measured from it. Stimulus calls the actions an element
 * declares for one event and one set of listener options from a single
 * listener, in declaration order, so a write made by an action declared before
 * the separator's own is handled like a write within a key dispatched from
 * script. A decorative
 * separator publishes no value and reports nothing; one that becomes focusable
 * again reports a value that moved meanwhile. Connecting reports neither,
 * except a value that a morph changed as it moved the separator.
 *
 * Because no position is ever applied here, two Window Splitter requirements
 * fall to the consumer: `aria-controls` naming the **primary** pane — the one
 * whose size the value reports — and `Enter` to toggle collapse/restore, since
 * collapsing applies a position — `stimeo--resizable` implements that
 * key for the same divider. Because the increment direction is fixed, the
 * primary pane can only be the left one for a vertical splitter and the bottom
 * one for a horizontal splitter: those are the panes that grow as
 * ArrowRight/ArrowUp raise the value.
 */
export class SeparatorController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override values = {
    orientation: { type: String, default: "horizontal" },
    focusable: { type: Boolean, default: false },
    min: { type: Number, default: DEFAULT_MIN },
    max: { type: Number, default: DEFAULT_MAX },
    step: { type: Number, default: 1 },
    value: { type: Number, default: DEFAULT_MIN },
  };

  static valueConstraints = {
    min: NUMBER_BOUNDS.finite,
    max: NUMBER_BOUNDS.finite,
    step: NUMBER_BOUNDS.positive,
    value: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof SeparatorController.values>;
  static actions = ["onKeydown"] as const;
  static events = ["change", "reconcile"] as const;

  declare orientationValue: string;
  declare focusableValue: boolean;
  declare minValue: number;
  declare maxValue: number;
  declare stepValue: number;
  declare valueValue: number;

  readonly #role = new AttributeLease<HTMLElement>("role", this);
  readonly #tabindex = new AttributeLease<HTMLElement>("tabindex", this);
  readonly #orientation = new AttributeLease<HTMLElement>("aria-orientation", this);
  readonly #minimum = new AttributeLease<HTMLElement>("aria-valuemin", this);
  readonly #maximum = new AttributeLease<HTMLElement>("aria-valuemax", this);
  readonly #current = new AttributeLease<HTMLElement>("aria-valuenow", this);

  /** The Value the user moves, which the page declares. */
  readonly #value = new AttributeLease<HTMLElement>(`data-${this.identifier}-value-value`, this);
  /** Every Value the controller writes, with the ARIA it can be hydrated from. */
  readonly #inputs = [
    {
      name: "orientation",
      value: new AttributeLease<HTMLElement>(`data-${this.identifier}-orientation-value`, this),
      aria: this.#orientation,
      attribute: "aria-orientation",
      parse: (authored: string) =>
        authored === "horizontal" || authored === "vertical" ? authored : null,
    },
    {
      name: "min",
      value: new AttributeLease<HTMLElement>(`data-${this.identifier}-min-value`, this),
      aria: this.#minimum,
      attribute: "aria-valuemin",
      parse: finite,
    },
    {
      name: "max",
      value: new AttributeLease<HTMLElement>(`data-${this.identifier}-max-value`, this),
      aria: this.#maximum,
      attribute: "aria-valuemax",
      parse: finite,
    },
    {
      name: "value",
      value: this.#value,
      aria: this.#current,
      attribute: "aria-valuenow",
      parse: finite,
    },
  ];

  /** Collapses a morph that changes several render Values into one repaint. */
  readonly #repaint = new MorphRenderWatcher(
    () => {
      this.#hydrateValues(false);
      this.#render();
    },
    { acrossMoves: true },
  );
  /** Tells an element that moves, and keeps what it shows, from one that leaves. */
  readonly #gate = new DetachGate();

  /**
   * The baseline a published value is compared with: the value last published
   * through `aria-valuenow`, or `null` while this connection has published none;
   * a connection that resumes a pass keeps the one before.
   * It moves to each value a key the user presses or a repaint publishes. While
   * nothing is published — the separator is decorative — it keeps the last
   * value published, so a value that moved meanwhile is reported once when the
   * separator publishes again; one that connected decorative keeps `null`, so
   * its first published value is only taken as the baseline.
   */
  #settled: number | null = null;

  /**
   * Hydrates authored range ARIA into absent Values and renders them
   * without writing the normalized value back. What the first render publishes
   * is the baseline, so connecting reports nothing. As a morph moves the
   * separator, all of it is left to the pass it resumes.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    this.#gate.cancel();
    const isResuming = this.#repaint.isResuming(this.element);
    this.#repaint.observe(this.element);
    if (isResuming) return;
    this.#hydrateValues(!moved);
    this.#settled = null;
    this.#render();
  }

  /**
   * Cancels repaint work and returns every semantic attribute this instance controlled, unless
   * the element only moves.
   */
  override disconnect(): void {
    this.#repaint.disconnect();
    this.#gate.disconnected(this, () => this.#returnAttributes());
  }

  /** Repaints an orientation changed by application code or a Turbo morph. */
  orientationValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Adds or removes the focusable range semantics at runtime. */
  focusableValueChanged(): void {
    this.#repaint.schedule();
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

  /** Repaints a current value changed by application code or a Turbo morph. */
  valueValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Adjusts the value on arrow / Home / End keys (focusable variant only). */
  onKeydown(event: KeyboardEvent): void {
    if (isReservedArrowChord(event) || !this.focusableValue) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;

    const horizontal = this.#effectiveOrientation === "horizontal";
    const range = this.#effectiveRange;
    // Stepping snaps the declaration onto the value it publishes before moving.
    const declared = this.#safeValue;
    let next: number | null = null;
    switch (event.key) {
      case "ArrowUp":
        if (horizontal) next = stepSteppedValue(declared, 1, range);
        break;
      case "ArrowDown":
        if (horizontal) next = stepSteppedValue(declared, -1, range);
        break;
      case "ArrowRight":
        if (!horizontal) next = stepSteppedValue(declared, 1, range);
        break;
      case "ArrowLeft":
        if (!horizontal) next = stepSteppedValue(declared, -1, range);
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
    if (next === null) return;

    event.preventDefault();
    this.#commit(next);
  }

  /**
   * Stores a normalized user value, renders immediately, and reports it as
   * `change` when it differs from the value last published. The comparison is
   * with the value last published, not with the value the key started from, so
   * a page write no repaint has published yet is reported once, as this change,
   * and a key that ends where the value was last published reports nothing. The
   * baseline moves before the render and the report, so neither the repaint the
   * Value write schedules nor a move a subscriber makes while `change` is
   * dispatched is measured from the value this key replaced.
   */
  #commit(raw: number): void {
    const value = snapSteppedValue(raw, this.#effectiveRange);
    const reported = this.#settled;
    this.#settled = value;
    this.#value.write(this.element, String(value));
    this.#render();
    if (value !== reported) this.dispatch("change", { detail: { value } });
  }

  /**
   * Reflects live Values into the connected element without writing them back,
   * then compares what it published with the baseline. A decorative separator
   * publishes no value (`null` here): the baseline stays the last value
   * published. A value is reported once as `reconcile` only when it moved from a
   * published baseline, so the first value a connection publishes is only taken
   * as the baseline.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    const range = this.#effectiveRange;
    const focusable = this.focusableValue;
    const published = focusable ? snapSteppedValue(this.#safeValue, range) : null;
    this.#role.write(this.element, "separator");
    this.#orientation.write(this.element, this.#effectiveOrientation);
    this.#tabindex.write(this.element, focusable ? "0" : null);
    this.#minimum.write(this.element, focusable ? String(range.min) : null);
    this.#maximum.write(this.element, focusable ? String(range.max) : null);
    this.#current.write(this.element, published === null ? null : String(published));

    const previous = this.#settled;
    if (published !== null) this.#settled = published;
    if (previous !== null && published !== null && published !== previous) {
      this.dispatch("reconcile", { detail: { value: published } });
    }
  }

  /** Effective orientation; unknown strings fall back to the horizontal contract. */
  get #effectiveOrientation(): "horizontal" | "vertical" {
    return this.orientationValue === "vertical" ? "vertical" : "horizontal";
  }

  /** Finite, ordered range shared by rendering and keyboard stepping. */
  get #effectiveRange(): SteppedRange {
    const min = this.#safeMin;
    const candidateMax = this.#safeMax;
    return {
      min,
      max: Math.max(min, candidateMax),
      step: this.#safeStep,
      base: min,
    };
  }

  /**
   * Copies valid authored ARIA into Values only when the page declares no Value.
   * This fill and the user's keys are all that writes a Value here: it never
   * overwrites a declaration, and a declaration the page changes later is only
   * ever read. `initial` takes in every absent Value. After that a Value this
   * controller wrote is read again only where a morph took it off, or replaced
   * its ARIA with another of the server's.
   */
  #hydrateValues(initial: boolean): void {
    const { element } = this;
    for (const { name, value, aria, attribute, parse } of this.#inputs) {
      const isAbsent = !element.hasAttribute(`data-${this.identifier}-${name}-value`);
      // Once this controller wrote the Value, only its lease knows what the page declares.
      const served = value.served(element);
      const isUndeclared = served === undefined ? isAbsent : served === null;
      const isUnread = served === undefined || aria.displaced(element) || value.displaced(element);
      if (!(initial && isAbsent) && !(isUndeclared && isUnread)) continue;
      // The element can show what this controller published over what the server rendered.
      const rendered = aria.served(element);
      const source = rendered === undefined ? element.getAttribute(attribute) : rendered;
      const authored = source === null ? null : parse(source);
      if (authored === null) value.return(element);
      else value.write(element, String(authored));
    }
  }

  /** Returns attributes without overwriting values a consumer changed after render. */
  #returnAttributes(): void {
    this.#role.return(this.element);
    this.#tabindex.return(this.element);
    for (const { aria, value } of this.#inputs) {
      aria.return(this.element);
      // An element off the page keeps what the user set, for when it comes back.
      if (this.element.isConnected) value.return(this.element);
    }
  }

  /** Current `min` declaration resolved against its numeric contract. */
  get #safeMin(): number {
    return this.#numbers.read(
      this,
      "min",
      this.minValue,
      SeparatorController.values.min.default,
      SeparatorController.valueConstraints.min,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      SeparatorController.values.max.default,
      SeparatorController.valueConstraints.max,
    );
  }

  /** Current `step` declaration resolved against its numeric contract. */
  get #safeStep(): number {
    return this.#numbers.read(
      this,
      "step",
      this.stepValue,
      SeparatorController.values.step.default,
      SeparatorController.valueConstraints.step,
    );
  }

  /** Current `value` declaration resolved against its numeric contract. */
  get #safeValue(): number {
    return this.#numbers.read(
      this,
      "value",
      this.valueValue,
      this.#effectiveRange.min,
      SeparatorController.valueConstraints.value,
    );
  }
}
