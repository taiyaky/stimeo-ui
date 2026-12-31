import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { setAttributeIfChanged } from "../utils/attribute_write";
import { readDatetime } from "../utils/datetime";
import { formatDatetime } from "../utils/format_datetime";
import { intlFormatter } from "../utils/intl_format";
import { resolveLocale } from "../utils/locale";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { OwnedText } from "../utils/owned_text";
import { SafeTimeout } from "../utils/safe_timeout";

/** A time scale: the upper bound (seconds) it covers and its `Intl` unit/divisor. */
interface TimeScale {
  limit: number;
  unit: Intl.RelativeTimeFormatUnit;
  ms: number;
}

/** Coarsest scale, used as the fallback for anything a year or older. */
const YEAR_SCALE: TimeScale = { limit: Number.POSITIVE_INFINITY, unit: "year", ms: 31_557_600_000 };

/** Boundaries (in seconds) and the `Intl` unit/divisor used at each scale. */
const UNITS: readonly TimeScale[] = [
  { limit: 60, unit: "second", ms: 1000 },
  { limit: 3600, unit: "minute", ms: 60_000 },
  { limit: 86_400, unit: "hour", ms: 3_600_000 },
  { limit: 604_800, unit: "day", ms: 86_400_000 },
  { limit: 2_629_800, unit: "week", ms: 604_800_000 },
  { limit: 31_557_600, unit: "month", ms: 2_629_800_000 },
  YEAR_SCALE,
];

/** The relative phrasing every pass asks for ("yesterday", not "1 day ago"). */
const RELATIVE_OPTIONS: Intl.RelativeTimeFormatOptions = { numeric: "auto" };

/** Suffix of the record of the authored text; see the class remarks. */
const TEXT_RECORD = "text";

/**
 * Headless relative-time behavior: renders an absolute timestamp as "3 minutes
 * ago" / "in 2 days" and keeps it fresh. No dedicated APG pattern; it follows
 * the HTML `<time>` semantics.
 *
 * Markup contract (identifier: `stimeo--relative-time`):
 *   <time data-controller="stimeo--relative-time"
 *         datetime="2026-05-30T12:00:00+09:00" title="2026-05-30 12:00"
 *         data-stimeo--relative-time-locale-value="ja">2026-05-30 12:00</time>
 *
 * Computes the difference from `datetime` to now and formats it with
 * `Intl.RelativeTimeFormat` (a browser standard — no added dependency). The
 * polling interval widens as the timestamp ages (seconds → minutes → hours →
 * days). At or beyond `threshold`, `absoluteFormat` can localize the visible
 * date and time. Independently, `titleFormat` can localize the title in either
 * state. Empty formats keep the corresponding authored absolute values.
 *
 * @remarks
 * Behavior only. The machine-readable `datetime` attribute is left untouched
 * while the visible text and optional title update. The element is intentionally **not**
 * a live region (silent updates, no announcement interruptions). The polling
 * timer is owned by `SafeTimeout` and torn down on `disconnect()` (Turbo
 * navigation included).
 *
 * Render inputs are followed at runtime: changing `datetime` or a morph that swaps
 * a format, `locale`, `threshold`, or `tickInterval` on the live element repaints through one
 * coalesced pass (`MorphRenderWatcher`) rather than leaving the reading frozen. While
 * the element shows the relative form it records the authored absolute text on itself as
 * `data-<identifier>-text` (a JSON string), so a copy of it — a page Turbo restores from
 * its cache — keeps the threshold fallback: the connection that adopts the copy takes
 * the authored text from the record, never the relative form on display. Nothing is
 * written back on `turbo:before-cache`, which Turbo also dispatches on pages that stay,
 * where the reading must stay current.
 */
export class RelativeTimeController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();
  readonly #title = new AttributeLease("title", this, {
    base: true,
    preserveAuthor: true,
  });
  readonly #localized = new OwnedText(`data-${this.identifier}-absolute-text`);

  static override values = {
    locale: { type: String, default: "" },
    absoluteFormat: { type: String, default: "" },
    titleFormat: { type: String, default: "" },
    threshold: { type: Number, default: 0 },
    tickInterval: { type: Number, default: 60_000 },
  };

  static valueConstraints = {
    threshold: NUMBER_BOUNDS.nonNegative,
    tickInterval: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof RelativeTimeController.values>;
  declare localeValue: string;
  declare absoluteFormatValue: string;
  declare titleFormatValue: string;
  declare thresholdValue: number;
  declare tickIntervalValue: number;

  readonly #timers = new SafeTimeout();
  /** Monotonic deadline of the single pending poll, independent of wall-clock adjustments. */
  #pollAt = 0;

  /** Collapses a morph that swaps several render inputs at once into one repaint. */
  readonly #resync = new MorphRenderWatcher(() => {
    const target = readDatetime(this.element) ?? Number.NaN;
    // A morph took the reading of the former date. Its title goes too where no date follows.
    if (Number.isNaN(target) && !this.element.hasAttribute("data-state")) {
      this.#title.return(this.element);
    }
    if (!Object.is(target, this.#targetMs)) {
      this.#targetMs = target;
      this.#adoptAuthoredText();
      this.#valuesDirty = true;
    }
    if (this.#valuesDirty) {
      this.#valuesDirty = false;
      this.#resyncToValues();
    } else if (!Number.isNaN(this.#targetMs)) {
      this.#schedule();
    }
  });
  #valuesDirty = false;
  /** Observes only the machine-readable input, never this controller's output. */
  readonly #datetimeWatch = new MutationObserver(() => this.#resync.schedule());

  /** Epoch ms parsed from `datetime`; `NaN` when absent or invalid. */
  #targetMs = Number.NaN;
  /** The authored absolute text, restored when the threshold fallback kicks in. */
  #absoluteText = "";
  /** The last relative reading can outlive its state attributes in a retained morph. */
  #relativeText: string | null = null;

  override connect(): void {
    this.#timers.clearAll();
    this.#valuesDirty = false;
    this.#resync.observe(this.element);
    this.#datetimeWatch.observe(this.element, { attributeFilter: ["datetime"] });
    this.#adoptAuthoredText();
    this.#targetMs = readDatetime(this.element) ?? Number.NaN;
    if (Number.isNaN(this.#targetMs)) return;
    this.#schedule();
  }

  override disconnect(): void {
    this.#resync.disconnect();
    this.#datetimeWatch.disconnect();
    this.#timers.clearAll();
    this.#title.return(this.element);
  }

  /**
   * Reads the text supplied at connect or with a new instant. A relative reading
   * carries its authored fallback in a separate record.
   */
  #adoptAuthoredText(): void {
    if (this.element.getAttribute("data-state") !== "relative") {
      this.#absoluteText = (this.element.textContent ?? "").trim();
    } else {
      const recorded = this.#recordedText();
      if (recorded !== null) this.#absoluteText = recorded;
    }
  }

  /** The record of the authored text, in this controller's namespace. */
  get #textRecord(): string {
    return `data-${this.identifier}-${TEXT_RECORD}`;
  }

  /** The authored text the element records, or `null` when it records none it could. */
  #recordedText(): string | null {
    try {
      const parsed: unknown = JSON.parse(this.element.getAttribute(this.#textRecord) ?? "null");
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Repaints when application code (or a Turbo morph) changes `locale` at runtime. */
  localeValueChanged(): void {
    this.#valuesDirty = true;
    this.#resync.schedule();
  }

  /** Repaints the threshold fallback when its date and time style changes. */
  absoluteFormatValueChanged(): void {
    this.#valuesDirty = true;
    this.#resync.schedule();
  }

  /** Repaints the absolute title when its date and time style changes. */
  titleFormatValueChanged(): void {
    this.#valuesDirty = true;
    this.#resync.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `threshold` at runtime. */
  thresholdValueChanged(): void {
    this.#valuesDirty = true;
    this.#resync.schedule();
  }

  /** Repaints when application code (or a Turbo morph) changes `tickInterval` at runtime. */
  tickIntervalValueChanged(): void {
    this.#valuesDirty = true;
    this.#resync.schedule();
  }

  /**
   * Renders against the current instant and Values and re-arms the poll from now.
   *
   * Render only: it emits no event, and clearing first keeps the single self-arming
   * timer single — scheduling on top of a pending one would double the poll rate for
   * the rest of the session. A stamp whose `datetime` never parsed has nothing to
   * render, and one that already reached its terminal fallback simply renders it
   * again and stops.
   */
  #resyncToValues(): void {
    this.#timers.clearAll();
    if (Number.isNaN(this.#targetMs)) return;
    this.#schedule();
  }

  /** Renders the current representation and reschedules unless polling can stop. */
  #schedule(): void {
    const now = performance.now();
    const wasRelative = this.#relativeText !== null;
    const nextDelay = this.#applyAndComputeDelay();
    if (this.#timers.size > 0) {
      // A retained morph can supply a missing fallback. Only a new, earlier
      // boundary can bring the pending poll forward. A terminal reading stops it.
      const enteredFallback = wasRelative && this.#relativeText === null;
      if (nextDelay !== null && (!enteredFallback || this.#pollAt <= now + nextDelay)) return;
      this.#timers.clearAll();
    }
    if (nextDelay !== null) {
      this.#pollAt = now + nextDelay;
      this.#timers.set(() => this.#schedule(), nextDelay);
    }
  }

  /**
   * Updates the visible text and returns the next poll delay (ms), or `null` when
   * polling can stop: a *past* timestamp that fell back to the absolute text can
   * never leave it again, and a locale the runtime rejects has nothing to render
   * until that value is corrected. A fallback-boundary hop waits at least 1ms:
   * subtracting a fractional threshold can round the computed delay down to zero.
   *
   * @stimeoRenderRoot
   */
  #applyAndComputeDelay(): number | null {
    const deltaMs = this.#targetMs - Date.now();
    const absSeconds = Math.abs(deltaMs) / 1000;

    const scale = UNITS.find((u) => absSeconds < u.limit) ?? YEAR_SCALE;
    // Poll no finer than the configured minimum; widen for coarser units so an
    // hours-old stamp is not re-rendered every minute.
    const unitFloor = scale.unit === "second" || scale.unit === "minute" ? 60_000 : scale.ms;
    const nextDelay = Math.max(this.#safeTickInterval, Math.min(unitFloor, 86_400_000));

    const locale = resolveLocale(this.element, this.localeValue);
    this.#renderTitle(locale);
    this.#readAbsoluteFallback();
    const threshold = this.#safeThreshold;
    if (threshold > 0 && absSeconds >= threshold && this.#showAbsolute(locale)) {
      // A past stamp only ages further, so its fallback is final and polling stops. A
      // future one moves back under the threshold, so keep polling and land 1ms past
      // the crossing: the poll cadence is far coarser than the instant the fallback
      // stops being the correct representation, and the floor does not apply to a hop
      // that exists to leave the fallback rather than to refresh a reading.
      if (deltaMs <= 0) return null;
      const crossing = Math.max(1, deltaMs - threshold * 1000 + 1);
      // A pending poll already carries its cadence, even if the time scale has narrowed.
      return this.#timers.size > 0 ? crossing : Math.min(nextDelay, crossing);
    }

    const formatter = intlFormatter(Intl.RelativeTimeFormat, locale, RELATIVE_OPTIONS);
    // Nothing to render in a locale the runtime rejects: leaving the element as
    // authored beats blanking it or guessing at another language.
    if (formatter === null) return null;
    const value = Math.round(deltaMs / scale.ms);
    this.#relativeText = formatter.format(value, scale.unit);
    this.element.textContent = this.#relativeText;
    this.#localized.forget(this.element);
    this.element.setAttribute("data-state", "relative");
    const record = JSON.stringify(this.#absoluteText);
    setAttributeIfChanged(this.element, this.#textRecord, record);
    return nextDelay;
  }

  /** Uses the title's latest authored value when the style is cleared or unusable. */
  #renderTitle(locale: string | undefined): void {
    const style = this.titleFormatValue;
    const title = formatDatetime(this.#targetMs, locale, style, style);
    if (title === null) {
      this.#title.return(this.element);
    } else {
      this.#title.adopt(this.element, { ifChanged: true });
      this.#title.write(this.element, title);
    }
  }

  /** Keeps the original behind a localized reading, including a later page edit. */
  #readAbsoluteFallback(): void {
    const localized =
      this.#localized.read(this.element, { source: "live" }) ?? this.#localized.read(this.element);
    const current = this.element.textContent ?? "";
    if (localized) {
      this.#absoluteText = current === localized.written ? localized.original : current.trim();
    } else if (
      this.element.getAttribute("data-state") !== "relative" &&
      current !== this.#relativeText &&
      current.trim()
    ) {
      this.#absoluteText = current.trim();
    }
  }

  /**
   * Displays the configured absolute format or the authored fallback. Without either
   * the caller continues to show relative time.
   */
  #showAbsolute(locale: string | undefined): boolean {
    const style = this.absoluteFormatValue;
    const formatted = formatDatetime(this.#targetMs, locale, style, style);
    if (formatted === null) {
      if (!this.#absoluteText) return false;
      this.element.textContent = this.#absoluteText;
      this.#localized.forget(this.element);
    } else {
      this.#localized.write(this.element, formatted, this.#absoluteText);
    }
    this.#relativeText = null;
    this.element.setAttribute("data-state", "absolute");
    this.element.removeAttribute(this.#textRecord);
    return true;
  }

  /** Current `threshold` declaration resolved against its numeric contract. */
  get #safeThreshold(): number {
    return this.#numbers.read(
      this,
      "threshold",
      this.thresholdValue,
      RelativeTimeController.values.threshold.default,
      RelativeTimeController.valueConstraints.threshold,
    );
  }

  /** Current `tickInterval` declaration resolved against its numeric contract. */
  get #safeTickInterval(): number {
    return this.#numbers.read(
      this,
      "tickInterval",
      this.tickIntervalValue,
      RelativeTimeController.values.tickInterval.default,
      RelativeTimeController.valueConstraints.tickInterval,
    );
  }
}
