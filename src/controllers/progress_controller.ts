import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { eventNumber, type NumericValueEvent } from "../utils/coerce";
import { DetachGate } from "../utils/detach_gate";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { clampRange, rangeFraction } from "../utils/range";
import { StylePropertyLease } from "../utils/style_property_lease";
import { TemplateAttributeLease } from "../utils/template_attribute_lease";

export type { NumericValueEvent } from "../utils/coerce";

/** The custom property that carries the value as a share of its range. */
const RATIO = "--stimeo--progress-ratio";

/**
 * Headless progress-bar behavior backed by the WAI-ARIA `progressbar` role.
 *
 * Markup contract (identifier: `stimeo--progress`):
 *   <div id="upload" data-controller="stimeo--progress" role="progressbar"
 *        aria-label="Upload" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"
 *        data-stimeo--progress-value-value="0"
 *        data-action="progress:set->stimeo--progress#setValue">
 *     <div data-stimeo--progress-target="bar"></div>
 *   </div>
 *
 * This is the *progress over time* role (a task advancing toward completion),
 * deliberately distinct from `stimeo--meter`'s point-in-time `meter`. The
 * controller owns value normalization and ARIA value-attribute synchronization;
 * the bar's width/animation is the consumer's, driven off the
 * `--stimeo--progress-ratio` (0–1) custom property and `data-state`.
 *
 * `change` dispatches `{ value: number, ratio: number }`; `complete` dispatches
 * `{ value: number }`.
 *
 * @remarks
 * Behavior only — no styling is emitted. An indeterminate bar drops
 * `aria-valuenow` (per ARIA) so assistive tech treats the bar as indeterminate
 * rather than reading a stale value; the consumer animates the indeterminate look off
 * `data-state="indeterminate"`.
 *
 * **A Turbo morph leaves the value `setValue` brought** while the element keeps an authored `id` or
 * `data-value`, all present keys match, and the server repeats its declaration. Once the server
 * changes `value` or `indeterminate`, both are shown as it has them, silently, and so is what it
 * renders on an element with neither identity key.
 */
export class ProgressController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  readonly #valueText = new TemplateAttributeLease<HTMLElement>("aria-valuetext", this);

  /** Owns the `value` Value that `setValue()` writes. */
  readonly #value = new AttributeLease<HTMLElement>(`data-${this.identifier}-value-value`, this);
  /** Owns the `indeterminate` Value that `setValue()` takes off. */
  readonly #indeterminate = new AttributeLease<HTMLElement>(
    `data-${this.identifier}-indeterminate-value`,
    this,
  );
  /** Own what the element shows of the value. */
  readonly #min = new AttributeLease<HTMLElement>("aria-valuemin", this);
  readonly #max = new AttributeLease<HTMLElement>("aria-valuemax", this);
  readonly #now = new AttributeLease<HTMLElement>("aria-valuenow", this);
  readonly #state = new AttributeLease<HTMLElement>("data-state", this);
  readonly #fraction = new StylePropertyLease(RATIO, this);

  static override targets = ["bar"];
  static override values = {
    value: { type: Number, default: 0 },
    min: { type: Number, default: 0 },
    max: { type: Number, default: 100 },
    indeterminate: { type: Boolean, default: false },
    valueText: { type: String, default: "" },
    announceText: { type: String, default: "" },
  };

  static valueConstraints = {
    value: NUMBER_BOUNDS.finite,
    min: NUMBER_BOUNDS.finite,
    max: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof ProgressController.values>;
  static actions = ["setValue"] as const;
  static events = ["change", "complete"] as const;

  declare readonly barTarget: HTMLElement;
  declare readonly hasBarTarget: boolean;

  declare valueValue: number;
  declare minValue: number;
  declare maxValue: number;
  declare indeterminateValue: boolean;
  declare valueTextValue: string;
  declare announceTextValue: string;

  /**
   * Collapses a morph that swaps several render inputs at once into one repaint.
   * A single update usually rewrites the whole set, and each Value would otherwise
   * repaint on its own.
   */
  readonly #repaint = new MorphRenderWatcher(() => {
    this.#followServer();
    this.#render();
  });

  /** What the server had rendered for the two Values when `setValue()` wrote them. */
  #declared: string | null = null;

  override connect(): void {
    this.#repaint.observe(this.element);
    this.#followServer();
    this.#render();
  }

  /**
   * Closes the window in which a queued repaint may still run, and returns
   * `aria-valuetext` to the authored value unless the page wrote its own meanwhile. An element
   * that stays without the identifier gets back all the rest as well.
   */
  override disconnect(): void {
    this.#repaint.disconnect();
    this.#valueText.release(this.element);
    if (!this.element.isConnected || !DetachGate.isDetached(this)) return;
    this.#fraction.return(this.element);
    for (const lease of [
      this.#value,
      this.#indeterminate,
      this.#min,
      this.#max,
      this.#now,
      this.#state,
    ]) {
      lease.return(this.element);
    }
  }

  /**
   * Updates progress from a valid `amount` action param or `detail.value` in a
   * CustomEvent, normalizes it into range, syncs ARIA, and dispatches `change`.
   * Each call whose normalized value is at `max` also dispatches `complete`
   * and sends the configured announcement.
   */
  setValue(event: NumericValueEvent): void {
    const next = eventNumber(event);
    if (next === null) return;
    const value = this.#clamp(next);
    this.#value.write(this.element, String(value));
    this.#indeterminate.write(this.element, "false");
    this.#declared = this.#serverPair;
    this.#render();
    this.dispatch("change", { detail: { value, ratio: this.#ratio } });
    if (value >= this.#safeMax) {
      this.dispatch("complete", { detail: { value } });
      announce(
        fillTemplate(this.announceTextValue, { value, percent: Math.round(this.#ratio * 100) }),
      );
    }
  }

  /** What the server rendered last for the two Values `setValue()` writes. */
  get #serverPair(): string {
    const pair = [this.#value, this.#indeterminate].map((lease) => lease.served(this.element));
    return JSON.stringify(pair);
  }

  /**
   * Gives both Values back once the server has rendered either anew: how far a task is and whether
   * that is known are one answer, and half of the page's with half of the server's is nobody's.
   */
  #followServer(): void {
    if (this.#declared === null || this.#declared === this.#serverPair) return;
    this.#declared = null;
    this.#value.return(this.element);
    this.#indeterminate.return(this.element);
  }

  /** Repaints when application code (or a Turbo morph) changes `indeterminate` at runtime. */
  indeterminateValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `value` at runtime. */
  valueValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `min` at runtime. */
  minValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `max` at runtime. */
  maxValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `valueText` at runtime. */
  valueTextValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Clamps `raw` into the configured `[min, max]` range. */
  #clamp(raw: number): number {
    return clampRange(raw, this.#safeMin, this.#safeMax);
  }

  /** Current fraction of the range in `[0, 1]`; `0` when the range is empty. */
  get #ratio(): number {
    return rangeFraction(this.#safeValue, this.#safeMin, this.#safeMax);
  }

  /**
   * Reflects value/range/indeterminate onto ARIA, `data-state`, and the ratio.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    this.#min.write(this.element, String(this.#safeMin));
    this.#max.write(this.element, String(this.#safeMax));

    if (this.indeterminateValue) {
      this.#now.write(this.element, null);
      // `aria-valuetext` outranks `aria-valuenow` for assistive tech, so a text
      // this controller derived from a value would announce the very number the
      // indeterminate state drops.
      this.#valueText.render(this.element, this.valueTextValue, null);
      this.#fraction.write(this.element, null);
      this.#state.write(this.element, "indeterminate");
      return;
    }

    const value = this.#clamp(this.#safeValue);
    this.#now.write(this.element, String(value));
    this.#fraction.write(this.element, String(this.#ratio));
    this.#state.write(this.element, "determinate");
    this.#applyValueText(value);
  }

  /** Renders the template-derived text while preserving the author's attribute ownership. */
  #applyValueText(value: number): void {
    this.#valueText.render(
      this.element,
      this.valueTextValue,
      fillTemplate(this.valueTextValue, { value, percent: Math.round(this.#ratio * 100) }),
    );
  }

  /** Current `value` declaration resolved against its numeric contract. */
  get #safeValue(): number {
    return this.#numbers.read(
      this,
      "value",
      this.valueValue,
      ProgressController.values.value.default,
      ProgressController.valueConstraints.value,
    );
  }

  /** Current `min` declaration resolved against its numeric contract. */
  get #safeMin(): number {
    return this.#numbers.read(
      this,
      "min",
      this.minValue,
      ProgressController.values.min.default,
      ProgressController.valueConstraints.min,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      ProgressController.values.max.default,
      ProgressController.valueConstraints.max,
    );
  }
}
