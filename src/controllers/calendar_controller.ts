import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { announce, fillTemplate } from "../utils/announce";
import {
  gridDirectionElement,
  hasModifierChord,
  isReservedArrowChord,
  logicalArrowKey,
} from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import {
  dateInMonthClamped,
  isSupportedCalendarYear,
  monthGridDays,
  monthLabelFormatter,
  parseISODateString,
  parseISOMonthString,
  shiftMonthClamped,
  shiftYearClamped,
  toISODateString,
  toISOMonthString,
} from "../utils/dates";
import { commitField, mirrorValue, writeField } from "../utils/field_mirror";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { intlFormatter } from "../utils/intl_format";
import { ItemFocus } from "../utils/item_focus";
import { resolveLocale } from "../utils/locale";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import type { NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { focusedItem } from "../utils/roving_tabindex";
import { type StateReason, stateReasonFor } from "../utils/state_reason";

/**
 * Suffix of the marker on an `aria-disabled` this controller wrote, so a re-paint
 * takes back only its own. A consumer marks holidays and booked days with the same
 * attribute; without the marker a paint would clear their intent.
 *
 * The marker is scoped to the date the cell currently shows, not to the cell: the
 * 42 cells are recycled, so a value that outlived its date would disable a
 * different day. A consumer's value belongs to its date as well: a repaint that
 * moves the date to another cell carries the value along, and a date that leaves
 * the grid loses it. A consumer that marks specific dates applies them once for
 * the month the grid opens on, then again after `stimeo--calendar:monthchange`,
 * which reports a move to a different month.
 */
const OWNED_DISABLED = "owns-disabled";

/**
 * Headless, highly accessible calendar grid behavior.
 *
 * Markup contract (identifier: `stimeo--calendar`):
 *   <div data-controller="stimeo--calendar"
 *        data-stimeo--calendar-month-value="2026-05"
 *        data-stimeo--calendar-selected-value="2026-05-31"
 *        data-stimeo--calendar-announce-text-value="Selected date: {date}"
 *        data-stimeo--calendar-selected-label-value="{day}, selected">
 *     <input type="hidden" name="on" data-stimeo--calendar-target="field" />
 *     <input type="hidden" name="month" data-stimeo--calendar-target="monthField" />
 *     <button data-action="click->stimeo--calendar#prev">Previous</button>
 *     <span data-stimeo--calendar-target="label">May 2026</span>
 *     <button data-action="click->stimeo--calendar#next">Next</button>
 *     <table role="grid">
 *       <tbody data-stimeo--calendar-target="grid"
 *              data-action="keydown->stimeo--calendar#onKeydown
 *                           click->stimeo--calendar#select">
 *         <!-- Markup must contain exactly 42 day targets (7 days x 6 rows) -->
 *         <tr role="row">
 *           <td role="gridcell" data-stimeo--calendar-target="day" tabindex="-1"></td>
 *         </tr>
 *       </tbody>
 *     </table>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Date Picker Dialog** grid navigation pattern:
 * - Locale-aware month/year labels using native `Intl.DateTimeFormat`, taken from
 *   the `locale` Value, else the nearest `lang` up the ancestor chain, else the
 *   runtime default; a malformed language tag falls back to English so the grid
 *   still paints.
 * - Without a `month`, the grid opens on the month of the selected day, else on
 *   the current month, when an instance first connects, and stays on the month
 *   it shows until a month step or the page writes `month` — a later connection
 *   of the same instance, after an in-page move or with the identifier added
 *   back, keeps it too. Opening on a month writes nothing to `month`.
 * - The month on screen stays through a Turbo morph where the server renders the
 *   same `id` for the element, until it renders another `month`. An element that
 *   a morph renders another calendar into opens as a new one does.
 * - Roving tabindex focus tracking (exactly one focusable day at any time). The
 *   tab stop opens on the selected day, else on today when the shown month
 *   holds it, else on the 1st of the shown month; a selected day the grid does
 *   not show leaves it on the 1st.
 * - Full grid keyboard controls (arrows, PageUp/Down, Home/End, Shift+PageUp/Down).
 * - Automatic month wrapping and date clamping for missing dates (e.g. leap years, 31st to 30th).
 * - `min`, `max` and `weekStart` changed at runtime repaint the month on screen
 *   once connected, and DOM focus in the grid stays on the day it was on while
 *   that day is still shown.
 * - A `month` that moves the painted month — written by application code, a
 *   morph, or the grid's own month steps — takes DOM focus in the grid to the
 *   tab stop of the new month. A key that crosses into another month makes the
 *   day it moved to that tab stop, so focus lands there.
 * - An `aria-disabled` the consumer wrote on a day stays with that date while
 *   the grid shows it, in whichever cell a repaint moves the date to.
 *
 * `selected` is a request: the grid publishes it as the selection only while
 * `min` / `max` allow that day. A day outside them is neither `aria-selected`
 * nor mirrored into `field`, and it comes back once the bounds allow it again;
 * the Value itself is never rewritten.
 *
 * `monthchange` dispatches `{ month: string }`. `select` dispatches
 * `{ date: string, reason: StateReason }` whenever the controller moves the
 * selection itself — `reason` tells a user's choice from an `api` call.
 * `reconcile` dispatches `{ date: string }` — the selection now published, empty
 * when there is none — once per paint in which a change the page made after
 * connect moved the published selection: `selected` written by application
 * code or a morph, or `min` / `max` withholding the requested day or giving it
 * back. A pick — a user's choice or a `select()` call — is reported as
 * `select` alone. Connecting, or connecting again, reports neither
 * `monthchange` nor `reconcile`, whichever month the grid opens on, except a
 * month or a selection that a morph changed as it moved the calendar.
 *
 * A pick is measured from the selection last published. Selecting it again
 * reports nothing; a page request still awaiting its paint is included in the
 * pick. Listen to cell clicks separately to observe repeated activation.
 *
 * Two optional fields carry the grid's state into a form, so a server can serve
 * the days it is showing: `field` mirrors the published selection (`YYYY-MM-DD`,
 * empty when nothing is selected) and `monthField` the month being painted
 * (`YYYY-MM`). A move the controller makes itself — the previous/next controls
 * or `prev()` / `next()`, a month crossing by keyboard, picking a day — emits a
 * native bubbling `change` from the field that moved, the way a form control
 * does, so `stimeo--auto-submit` and form-level validation hear it. A repaint
 * driven by the Values, by a replacement field, or by the initial paint
 * refreshes both mirrors silently, and so does a move of the selection a change
 * the page made, which `reconcile` reports even in a paint the controller's own
 * move asked for.
 *
 * A day `min` / `max` exclude cannot be picked, even before a paint has marked
 * its cell. A pick is painted — `aria-selected` and both fields — before
 * anything reports it: each field that moved, then `monthchange` when the paint
 * moved the month, then `select`. A listener that replaces the selection before
 * these reports are all out — by picking another day, or with a paint in which
 * `min` / `max` withhold this one — has the newer selection report itself, and
 * what is still pending for the replaced pick is not sent.
 *
 * @remarks
 * An optional `announceText` template sends a committed date to a shared
 * announcer after focus settles. The `{date}` placeholder uses the calendar locale.
 *
 * An optional `selectedLabel` template is the accessible name of the day the grid
 * publishes as selected, written to that cell's `aria-label` for a screen reader
 * that does not speak `aria-selected` on a grid cell. `{date}` is the long date in
 * the calendar locale and `{day}` the number the cell shows. The filled template
 * is the cell's whole name, in place of its text, so it carries one of the two.
 * The name is part of the paint, so a pick shows it before anything reports the
 * pick. The attribute is borrowed: an `aria-label` the author wrote on that cell
 * comes back when the selection leaves it, when the template is emptied, and when
 * the cell or the controller identifier leaves. No other cell's `aria-label` is
 * touched.
 *
 * Behavior only. The controller updates attributes (`aria-selected`, `data-outside`,
 * `tabindex`, …) and text content on the 42 pre-allocated `day` targets.
 */
export class CalendarController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  readonly #fieldWrites = new WeakMap<HTMLInputElement, number>();
  /** The label and the form fields the calendar writes, and the earlier ones still held. */
  readonly #labels = new HeldTarget(this, "label", () => this.labelTargets);
  /** The element that holds the days, whose writing direction the arrow keys follow. */
  readonly #grids = new HeldTarget(this, "grid", () => this.gridTargets);
  readonly #fields = new HeldTarget(this, "field", () => this.fieldTargets);
  readonly #monthFields = new HeldTarget(this, "monthField", () => this.monthFieldTargets);

  /** The marker above, in the namespace this controller is registered under. */
  get #ownedDisabled(): string {
    return `data-${this.identifier}-${OWNED_DISABLED}`;
  }

  static override targets = ["label", "grid", "day", "field", "monthField"];
  static override values = {
    month: { type: String, default: "" },
    selected: { type: String, default: "" },
    min: { type: String, default: "" },
    max: { type: String, default: "" },
    weekStart: { type: Number, default: 0 }, // 0 = Sunday, 1 = Monday, etc.
    locale: { type: String, default: "" },
    announceText: { type: String, default: "" },
    selectedLabel: { type: String, default: "" },
  };

  static valueConstraints = {
    weekStart: { finite: true, integer: true, min: 0, max: 6 },
  } satisfies NumberValueConstraints<typeof CalendarController.values>;
  static actions = ["next", "onKeydown", "prev", "select"] as const;
  static events = ["monthchange", "reconcile", "select"] as const;

  declare readonly labelTargets: HTMLElement[];
  declare readonly gridTargets: HTMLElement[];
  declare readonly dayTargets: HTMLElement[];
  declare readonly fieldTargets: HTMLInputElement[];
  declare readonly monthFieldTargets: HTMLInputElement[];

  declare monthValue: string;
  declare selectedValue: string;
  declare minValue: string;
  declare maxValue: string;
  declare weekStartValue: number;
  declare localeValue: string;
  declare announceTextValue: string;
  declare selectedLabelValue: string;

  readonly #daySelection = new AttributeLease<HTMLElement>("aria-selected", this);
  readonly #dayTabindex = new AttributeLease<HTMLElement>("tabindex", this);
  /**
   * @stimeoFollowsServer It ties the page's own `aria-disabled` on a cell to a date. A morph brings
   *   that mark for the date the server rendered the cell for, not for the one painted since.
   */
  readonly #dayDate = new AttributeLease<HTMLElement>("data-date", this, { afterMorph: "server" });
  readonly #dayOutside = new AttributeLease<HTMLElement>("data-outside", this);
  readonly #dayToday = new AttributeLease<HTMLElement>("data-today", this);
  readonly #dayLabel = new AttributeLease<HTMLElement>("aria-label", this);
  readonly #dayInert = new AttributeLease<HTMLElement>("inert", this);
  /** The days in document order. */
  readonly #days = new HeldTargets(
    this,
    "day",
    () => this.dayTargets,
    (day) => {
      for (const lease of this.#dayLeases) lease.return(day);
    },
  );
  readonly #monthAttribute = `data-${this.identifier}-month-value`;
  /** The Value a month step moves, given back only with the identifier: a cached page restores it. */
  readonly #month = new AttributeLease(this.#monthAttribute, this);
  readonly #dayLeases = [
    this.#daySelection,
    this.#dayTabindex,
    this.#dayDate,
    this.#dayOutside,
    this.#dayToday,
    this.#dayLabel,
    this.#dayInert,
  ];

  /** The date currently receiving focus in the grid (local time). */
  focusedDate: Date = new Date();

  /**
   * Whether `connect()` has run and `disconnect()` has not since. The paints
   * before and during `connect()` describe the grid, so they report nothing.
   */
  #connected = false;

  /**
   * The selection the last paint published — a `YYYY-MM-DD` day, or `""` — which
   * the next move of the selection is measured from. A pick records its own day
   * here before painting it.
   */
  #published = "";

  /**
   * How many times a pick or a change the page made has moved the selection, so
   * a report still pending for a selection a listener has since replaced can tell.
   */
  #selectionMoves = 0;

  /**
   * The month the last paint showed (`YYYY-MM`), or `""` before the first paint.
   * Only a connected grid reports a paint that moves it: settling on the initial
   * month — before `connect()` or in it, from the attribute or derived here — is
   * the grid describing itself, not a navigation, so it must not reach a
   * listener that refetches inventory or pushes history.
   *
   * While `month` is empty this is also the month the next paint shows, so the
   * grid stays where it is; the first `connect()` of this instance sets it to the
   * month the grid opens on.
   */
  #paintedMonth = "";
  #monthMoves = 0;

  /** Last rendered date per cell, used only to recover focus when its date output is absent. */
  readonly #paintedDates = new WeakMap<HTMLElement, string>();

  /**
   * Whether this instance has connected before. Only its first connection picks
   * the month a grid with no `month` opens on. A later one keeps the month on
   * screen, and so do the paints Stimulus runs before it.
   */
  #opened = false;

  /**
   * Whether the paint about to run was asked for by a move the controller made
   * itself — a control, a key, or a `prev()` / `next()` / `select()` call. The
   * `month` and `selected` Values are shared with the page — application code
   * and a Turbo morph write them too — so the field mirrors take their "did the
   * controller commit this" answer from the route, not from the Value.
   */
  #ownMove = false;

  /**
   * Repaints the month on screen after `min`, `max` or `weekStart` changed.
   *
   * A morph that swaps several of them repaints once, and the delivery Stimulus
   * makes before `connect()` is refused, because the grid is painted on
   * connect. None of these Values decides the month on screen; `min` and `max`
   * decide whether the requested day is published.
   */
  readonly #repaint = new MorphRenderWatcher(
    () => {
      this.#repaintKeepingFocus();
    },
    { acrossMoves: true },
  );
  /** Where the focus goes from a day that a morph takes: it is on the day of the Tab stop. */
  readonly #dayFocus = new ItemFocus(() => this.dayTargets, { isAtStop: true });

  /**
   * The cell DOM focus was on, its day and the month on screen, recorded by the
   * first repaint of a batch for the pass that settles focus after it.
   */
  #focusOrigin: { cell: HTMLElement; date: string | null; month: string } | null = null;

  /**
   * Settles DOM focus once, after the last repaint of a batch. The callbacks of
   * one mutation repaint one by one and each reads every Value as it stands, so
   * a `selected` or `locale` callback can paint a month before that month's own
   * callback has moved the tab stop into it. Outside a connection no pass is
   * scheduled, so a grid that is not connected moves no focus.
   */
  readonly #settleFocus = new MicrotaskCoalescer(() => {
    this.#restoreFocus();
  });

  override connect(): void {
    this.#labels.connect();
    this.#grids.connect();
    this.#fields.connect();
    this.#monthFields.connect();
    this.#days.connect();
    const isResuming = this.#repaint.isResuming(this.element);
    this.#repaint.observe(this.element);
    this.#dayFocus.observe(this.element);
    this.#settleFocus.activate();
    // A record a paint left outside the connection has no pass coming.
    this.#focusOrigin = null;
    // No month declared: the first connection opens the grid on the month of the
    // published selection, else on the current one, and a later one keeps the
    // month on screen. The Value stays as the page wrote it.
    if (!this.monthValue && !this.#opened) this.#paintedMonth = this.#initialMonth;
    this.#opened = true;
    // As a morph moves the calendar, the pass it resumes paints what came with the move and
    // reports it.
    if (!isResuming) {
      this.#initializeFocusedDate();
      this.#render();
    }
    this.#connected = true;
  }

  /**
   * Drops a pending repaint and a pending focus move, and stops reporting, so
   * nothing reaches for a grid that is not connected.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#repaint.disconnect();
    this.#dayFocus.disconnect();
    this.#settleFocus.cancel();
    if (!this.scope.containsElement(this.element)) this.#month.returnAll();
  }

  /**
   * Paints the month `month` names, whether application code, a morph or the
   * grid's own navigation wrote it; focus in the grid follows to the tab stop.
   */
  monthValueChanged(): void {
    if (!this.monthValue) return;
    this.#syncFocusedDateWithMonth();
    this.#repaintKeepingFocus();
  }

  /**
   * Repaints the label when application code changes `locale` at runtime.
   *
   * Stimulus runs this for the initial Value too, before `connect()`. The paint
   * it triggers is idempotent: it uses `month`, or the retained painted month while
   * `month` is empty, falling back to `focusedDate` when that request cannot be parsed.
   * A grid that has not connected reports nothing, so that paint never reports a month.
   */
  localeValueChanged(): void {
    this.#repaintKeepingFocus();
  }

  /**
   * Repaints `aria-selected` and the field when the requested day changes, and
   * moves the tab stop to the day the grid now publishes. A request `min` /
   * `max` withhold is not published, so the tab stop stays where it was.
   */
  selectedValueChanged(): void {
    const selection = parseISODateString(this.#selection);
    if (selection) this.focusedDate = selection;
    this.#repaintKeepingFocus();
  }

  /** Repaints when `min` changes after connect, so the disabled days and the selection follow. */
  minValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when `max` changes after connect, so the disabled days and the selection follow. */
  maxValueChanged(): void {
    this.#repaint.schedule();
  }

  /**
   * Lays the grid out again when `weekStart` changes after connect, so every
   * date moves to the column of its weekday.
   *
   * Only the day cells are painted: column headers are author markup, so the
   * author updates them together with the Value.
   */
  weekStartValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints when `selectedLabel` changes after connect, so the selected day's name follows. */
  selectedLabelValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Navigates to the previous month. */
  prev(event?: Event): void {
    if (event) event.preventDefault();
    this.#shiftMonth(-1);
  }

  /** Navigates to the next month. */
  next(event?: Event): void {
    if (event) event.preventDefault();
    this.#shiftMonth(1);
  }

  /** Selects an owned day or a descendant, preserving focus outside the grid. */
  select(source: Event | HTMLElement): void {
    const { origin, reason } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const day = this.#days.ownerOf(origin);
    if (day) this.#selectDay(day, reason);
  }

  /** Handles grid cell keyboard navigation and triggers selection. */
  onKeydown(event: KeyboardEvent): void {
    // A widget that already claimed the key (a nested control, an enclosing
    // composite) must not ALSO move the roving focus or select a day.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    if (
      (event.key === "PageUp" || event.key === "PageDown") &&
      (event.ctrlKey || event.altKey || event.metaKey)
    )
      return;
    const dayElement = this.#days.ownerOf(event.target);
    if (!dayElement) return;

    // A cell the paint never reached carries no `data-date`, and an empty string
    // parses to null — one exit covers both.
    const date = parseISODateString(dayElement.getAttribute("data-date") ?? "");
    if (!date) return;

    let handled = true;
    let nextDate = new Date(date);
    const grid = this.#grids.resolve();
    const directionElement = grid ? gridDirectionElement(grid, this.element) : this.element;

    // Logical, not physical: under a right-to-left grid `logicalArrowKey` trades ArrowLeft and
    // ArrowRight, so `ArrowLeft` below is always the previous day.
    switch (logicalArrowKey(event.key, directionElement)) {
      case "ArrowLeft":
        nextDate.setDate(nextDate.getDate() - 1);
        break;
      case "ArrowRight":
        nextDate.setDate(nextDate.getDate() + 1);
        break;
      case "ArrowUp":
        nextDate.setDate(nextDate.getDate() - 7);
        break;
      case "ArrowDown":
        nextDate.setDate(nextDate.getDate() + 7);
        break;
      case "PageUp":
        if (event.shiftKey) {
          nextDate = shiftYearClamped(date, -1);
        } else {
          nextDate = shiftMonthClamped(date, -1);
        }
        break;
      case "PageDown":
        if (event.shiftKey) {
          nextDate = shiftYearClamped(date, 1);
        } else {
          nextDate = shiftMonthClamped(date, 1);
        }
        break;
      case "Home":
        nextDate = this.#getStartOfWeekDate(date);
        break;
      case "End":
        nextDate = this.#getEndOfWeekDate(date);
        break;
      case "t":
      case "T": {
        // A single printable key must not be claimed out of a modifier chord:
        // Ctrl/Cmd/Alt+T belongs to the browser, not to the grid.
        if (event.ctrlKey || event.metaKey || event.altKey) {
          handled = false;
          break;
        }
        const now = new Date();
        nextDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        break;
      }
      case "Enter":
      case " ":
        event.preventDefault();
        this.#selectDay(dayElement, stateReasonFor(event));
        return;
      default:
        handled = false;
        break;
    }

    if (handled) {
      event.preventDefault();
      this.#focusAndNavigateToDate(nextDate);
    }
  }

  /**
   * First day of the month the grid paints: the `month` Value when it parses —
   * while it is empty, the month on screen — otherwise the focused date's month.
   *
   * A malformed `month` falls back instead of stopping the paint: every cell
   * keeps its `aria-selected` and the grid keeps its tab stop, so a Value typo
   * still leaves the grid reachable by Tab and the author can see what they
   * typed. Every consumer of "which month is on screen" reads it from here, so
   * the paint and the `monthchange` report cannot name different months.
   */
  #paintedMonthStart(): Date {
    const monthInfo = parseISOMonthString(this.#monthRequest);
    return monthInfo
      ? new Date(monthInfo.year, monthInfo.month - 1, 1)
      : new Date(this.focusedDate.getFullYear(), this.focusedDate.getMonth(), 1);
  }

  /**
   * The month the grid is asked to paint: `month`, or while that is empty the
   * month on screen, which `connect()` opens on the month of the published
   * selection, else on the current one. A morph that rendered another calendar
   * here opens that one the same way.
   */
  get #monthRequest(): string {
    if (this.monthValue) return this.monthValue;
    return this.#month.isOther(this.element) ? this.#initialMonth : this.#paintedMonth;
  }

  /** Holds the month from the first paint on, so a morph tells whether it rendered this calendar. */
  #holdMonth(): void {
    const isHeld = this.#month.written(this.element) !== undefined;
    if (isHeld && !this.#month.isOther(this.element)) return;
    this.#month.write(this.element, this.element.getAttribute(this.#monthAttribute));
  }

  /** The month a grid with no `month` opens on: the published selection's, else the current one. */
  get #initialMonth(): string {
    return toISOMonthString(parseISODateString(this.#selection) ?? new Date());
  }

  /**
   * Renders the grid days and updates the month/year label, mirrors both
   * fields, then reports each field that a move the controller made itself
   * moved and — once connected — a painted month that differs from the last one
   * painted, and a published selection that a change the page made moved.
   *
   * The report belongs to the paint, not to the `month` Value: the Value is only
   * one of the things that decide the month on screen. While a malformed `month`
   * falls back, changing `selected` and selecting a neighbouring month's cell
   * move the painted month too, and both repaint from here. Reading the report
   * off the paint keeps the event naming the month the grid shows, in the
   * `YYYY-MM` the detail contract promises, whichever route repainted.
   *
   * @stimeoRenderRoot
   */
  #render(): void {
    const monthStart = this.#paintedMonthStart();
    this.#holdMonth();
    const year = monthStart.getFullYear();
    const month = monthStart.getMonth() + 1;
    const selection = this.#selection;

    // Update label with localized month/year
    this.#labels.show((label) => {
      const locale = resolveLocale(this.element, this.localeValue);
      label.textContent = monthLabelFormatter(locale).format(monthStart);
    });

    const days = monthGridDays(year, month, this.#safeWeekStart);
    const dayElements = this.#days.all;

    // A consumer's `aria-disabled` belongs to the date its cell shows, so every
    // one is read off before this paint moves any date to another cell. Values
    // this controller wrote carry its marker and are left out.
    const consumerDisabled = new Map<string, string>();
    for (const el of dayElements) {
      const shown = el.getAttribute("data-date");
      const value = el.getAttribute("aria-disabled");
      if (!shown || value === null || el.hasAttribute(this.#ownedDisabled)) continue;
      consumerDisabled.set(shown, value);
    }

    // Driven by the dates, so every iteration has one. A short `day` target set
    // is the consumer's markup contradicting the documented 42 cells: paint the
    // ones that exist rather than dropping the grid out of the tab order.
    for (const [index, date] of days.entries()) {
      const el = dayElements[index];
      if (!el) continue;

      const dateStr = toISODateString(date);
      // The 42 cells are recycled, so the `aria-disabled` a cell carries describes
      // the date it showed before this paint; left in place, it would disable an
      // unrelated day. A cell that now shows another date drops it, then takes the
      // consumer's value for its new date before the bounds below decide. A date
      // that left the grid has no cell to take its value, so the value is gone.
      if (el.getAttribute("data-date") !== dateStr) {
        el.removeAttribute("aria-disabled");
        el.removeAttribute(this.#ownedDisabled);
        const kept = consumerDisabled.get(dateStr);
        if (kept !== undefined) el.setAttribute("aria-disabled", kept);
      }
      this.#paintedDates.set(el, dateStr);
      this.#dayDate.write(el, dateStr);
      el.textContent = String(date.getDate());

      // outside current month
      const isOutside = date.getFullYear() !== year || date.getMonth() !== month - 1;
      this.#dayOutside.write(el, String(isOutside));

      // today
      const todayStr = toISODateString(new Date());
      this.#dayToday.write(el, String(dateStr === todayStr));

      // selection state: the day the grid publishes, which a bound can withhold
      const selected = dateStr === selection;
      this.#daySelection.write(el, String(selected));
      // Only the selected day borrows `aria-label`; every other cell gets its own back.
      const name = selected ? this.#selectedDayName(date) : "";
      if (name) this.#dayLabel.write(el, name);
      else this.#dayLabel.return(el);

      // roving tabindex
      const isFocused = toISODateString(this.focusedDate) === dateStr;
      this.#dayTabindex.write(el, isFocused ? "0" : "-1");

      // min/max limits. Only the value this controller wrote comes back off: a
      // consumer marks holidays and booked days with the same attribute, and
      // clearing it on every paint would silently throw their intent away.
      const supported = isSupportedCalendarYear(date.getFullYear());
      if (supported) this.#dayInert.return(el);
      else this.#dayInert.write(el, "");
      const isDisabled = !supported || this.#isDateOutOfBounds(dateStr);
      if (isDisabled) {
        if (!el.hasAttribute("aria-disabled")) el.setAttribute(this.#ownedDisabled, "");
        el.setAttribute("aria-disabled", "true");
      } else if (el.hasAttribute(this.#ownedDisabled)) {
        el.removeAttribute("aria-disabled");
        el.removeAttribute(this.#ownedDisabled);
      }
    }

    // A day beyond the last one painted shows no date of this month.
    for (const extra of dayElements.slice(days.length)) {
      for (const lease of this.#dayLeases) lease.return(extra);
    }

    // Roving contract: exactly one focusable cell, always. `focusedDate` can sit
    // outside the rendered range — `selected` names a day in another month, and
    // nothing forces the two Values to agree — in which case no cell matched
    // above and the grid would be unreachable by Tab. Fall back to the first day
    // of the shown month so there is always a way in; arrow navigation reads the
    // date off the focused cell, so it continues from wherever the tab stop is.
    if (!dayElements.some((el) => el.getAttribute("tabindex") === "0")) {
      const fallback =
        dayElements.find((el) => el.getAttribute("data-outside") === "false") ?? dayElements[0];
      if (fallback) this.#dayTabindex.write(fallback, "0");
    }

    // Post-paint, so a listener that re-marks holidays and booked days sees the
    // cells of the month it is being told about. State is settled — the month,
    // the published selection and both fields — before any report goes out. A
    // listener of one may replace the selection before the next goes out; the
    // newer selection then reports itself, so a field only reports while it
    // holds the value this paint wrote to it and no later paint rewrote it.
    const painted = toISOMonthString(monthStart);
    const previous = this.#paintedMonth;
    this.#paintedMonth = painted;
    if (previous !== painted) this.#monthMoves += 1;
    const monthMove = this.#monthMoves;
    const reconciled = this.#settleSelection(selection);
    const move = this.#selectionMoves;
    for (const [field, value, write] of this.#mirrorFields(painted, selection, reconciled)) {
      if (field.value === value && this.#fieldWrites.get(field) === write) commitField(field);
    }
    // A listener that picked a day in another month has painted and reported
    // that month already.
    if (this.#connected && previous !== painted && monthMove === this.#monthMoves) {
      this.dispatch("monthchange", { detail: { month: painted } });
    }
    // A listener of an earlier report that moved the selection on — a
    // `monthchange` listener that picked a day, say — has had that selection
    // reported, so a report of the move this paint found would be stale.
    if (reconciled && move === this.#selectionMoves) {
      this.dispatch("reconcile", { detail: { date: selection } });
    }
  }

  /**
   * Records the selection a paint publishes and says whether it moved from the
   * one published before, which a connected grid reports as `reconcile`. A pick
   * records its own day before its paint, so that paint finds no move, and
   * nothing counts before the grid connects. A move counts as a move of the
   * selection.
   */
  #settleSelection(selection: string): boolean {
    const published = this.#published;
    this.#published = selection;
    if (!this.#connected || selection === published) return false;
    this.#selectionMoves += 1;
    return true;
  }

  /**
   * Repaints the grid for a Value callback or a pick. The first repaint of a
   * batch records where DOM focus stood on a day, for the settle pass; focus
   * outside the grid is left alone.
   */
  #repaintKeepingFocus(): void {
    // A Value that changed with a morph's move is painted by the pass that the connection resumes.
    if (this.#repaint.isResuming(this.element)) return;
    if (!this.#focusOrigin) {
      const cell = this.#days.all.find((day) => day === document.activeElement);
      if (cell) {
        this.#focusOrigin = {
          cell,
          date: cell.getAttribute("data-date") ?? this.#paintedDates.get(cell) ?? null,
          month: this.#paintedMonth,
        };
        this.#settleFocus.schedule();
      }
    }
    this.#render();
  }

  /**
   * Puts DOM focus back on a day it can stay on once a batch of repaints has
   * landed.
   *
   * While the painted month stays, a bound only toggles `aria-disabled` and a
   * disabled day stays focusable, so nothing is called (`focus()` would scroll
   * the day into view); `weekStart` moves every date to another cell, so focus
   * follows its date, or goes to the tab stop once the date has left the grid.
   * When the painted month moves, every cell shows another day, and focus goes
   * to the tab stop of the new month. Focus a listener of the paint's events
   * moved off the recorded cell stays where it went.
   */
  #restoreFocus(): void {
    const origin = this.#focusOrigin;
    this.#focusOrigin = null;
    if (!origin || document.activeElement !== origin.cell) return;
    const moved = this.#paintedMonth !== origin.month;
    if (!moved && origin.cell.getAttribute("data-date") === origin.date) return;
    const destination =
      (moved
        ? undefined
        : this.#days.all.find((cell) => cell.getAttribute("data-date") === origin.date)) ??
      this.#days.all.find((cell) => cell.getAttribute("tabindex") === "0");
    destination?.focus();
  }

  /** Repaints so a month label inserted or replaced at runtime names the month on screen. */
  labelTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Repaints so the label that stays when an earlier one leaves names the month on screen. */
  labelTargetDisconnected(label: HTMLElement): void {
    this.#labels.depart(label);
    this.#repaint.schedule();
  }

  /** Takes hold of the grid when it arrives. */
  gridTargetConnected(): void {
    this.#grids.resolve();
  }

  /** Lets go of a grid that no longer resolves as the target. */
  gridTargetDisconnected(grid: HTMLElement): void {
    this.#grids.depart(grid);
  }

  /** Repaints so a day that arrives, and every one behind it, shows its date. */
  dayTargetConnected(): void {
    this.#repaint.schedule();
  }

  /**
   * Gives a day that no longer resolves as one its attributes back — after `disconnect()` too,
   * since dropping the identifier leaves it on the page — and repaints so the ones behind it
   * move up.
   */
  dayTargetDisconnected(day: HTMLElement): void {
    this.#days.depart(day);
    this.#repaint.schedule();
  }

  /**
   * Fills a selected-day field inserted or replaced at runtime with the published selection.
   * One that waits behind another keeps its own value until it is the first.
   */
  fieldTargetConnected(field: HTMLInputElement): void {
    if (field === this.#fields.resolve()) this.#writeField(field, this.#selection);
  }

  /** Repaints so the day field that stays when an earlier one leaves holds the selection. */
  fieldTargetDisconnected(field: HTMLInputElement): void {
    this.#fields.depart(field);
    this.#repaint.schedule();
  }

  /** Fills a painted-month field inserted or replaced at runtime, unless it waits behind another. */
  monthFieldTargetConnected(field: HTMLInputElement): void {
    if (field === this.#monthFields.resolve())
      this.#writeField(field, toISOMonthString(this.#paintedMonthStart()));
  }

  /** Repaints so the painted-month field that stays when an earlier one leaves holds the month. */
  monthFieldTargetDisconnected(field: HTMLInputElement): void {
    this.#monthFields.depart(field);
    this.#repaint.schedule();
  }

  /** Records each field write so a later write back to the same value supersedes it. */
  #writeField(field: HTMLInputElement, value: string): boolean {
    if (!writeField(field, value)) return false;
    this.#fieldWrites.set(field, (this.#fieldWrites.get(field) ?? 0) + 1);
    return true;
  }

  /**
   * Mirrors the painted month and the published selection into their optional
   * fields.
   *
   * @param reconciled - Whether a change the page made moved the selection in
   *   this paint, which `reconcile` reports rather than the field.
   * @returns Each field a move the controller made itself moved, with the value
   *   written to it, for the paint to report.
   */
  #mirrorFields(
    painted: string,
    selection: string,
    reconciled: boolean,
  ): [HTMLInputElement, string, number][] {
    const ownMove = this.#ownMove;
    this.#ownMove = false;
    const moved: [HTMLInputElement, string, number][] = [];
    const mirror = (held: HeldTarget<HTMLInputElement>, value: string, reported: boolean) => {
      const field = mirrorValue(held, value, (each) => this.#writeField(each, value));
      if (field && reported) moved.push([field, value, this.#fieldWrites.get(field) ?? 0]);
    };
    mirror(this.#fields, selection, !reconciled);
    mirror(this.#monthFields, painted, true);
    return ownMove ? moved : [];
  }

  /** Commits one selectable day after recording its publication baseline. */
  #selectDay(dayElement: HTMLElement, reason: StateReason): void {
    if (dayElement.getAttribute("aria-disabled") === "true") return;

    // A day the bounds exclude is refused even before a paint marks its cell,
    // so the pick and the paint that follows give the same answer.
    const dateStr = dayElement.getAttribute("data-date") ?? "";
    const selected = parseISODateString(dateStr);
    if (!selected || this.#isDateOutOfBounds(dateStr)) return;

    this.selectedValue = dateStr;
    // Reflect the selection synchronously (move roving focus to the selected day and
    // repaint aria-selected) instead of waiting on the async value observer, so a
    // click or Enter updates the grid in the same tick — consistent with how the
    // navigation handler re-renders directly. `selectedValueChanged` covers
    // external (consumer-driven) value changes.
    this.focusedDate = selected;
    this.#ownMove = true;
    const changed = dateStr !== this.#published;
    if (changed) this.#selectionMoves += 1;
    const move = this.#selectionMoves;
    // The pick is the controller's own move: recorded as published before the
    // paint, so the paint reports it through the field and `select`, never as
    // `reconcile`.
    this.#published = dateStr;
    this.#repaintKeepingFocus();
    // A listener of the paint's reports that picked another day, or made a
    // paint that withheld this one, has had the newer selection reported.
    if (!changed || move !== this.#selectionMoves) return;
    this.dispatch("select", { detail: { date: dateStr, reason } });
    if (move === this.#selectionMoves && this.#selection === dateStr) {
      this.#announceSelection(selected);
    }
  }

  /**
   * Announces the committed day once its focus and selection reports have settled.
   *
   * @stimeoRuntimeOnly The template words the outgoing announcement.
   */
  #announceSelection(date: Date): void {
    announce(fillTemplate(this.announceTextValue, { date: this.#longDate(date) }), {
      afterFocus: true,
    });
  }

  /**
   * The name `selectedLabel` gives the selected day, or `""` when it declares none:
   * `{date}` filled with the long date and `{day}` with the number the cell shows.
   */
  #selectedDayName(date: Date): string {
    const template = this.selectedLabelValue;
    // A grid that declares no template builds no date formatter for its paint.
    if (!template) return "";
    return fillTemplate(template, { date: this.#longDate(date), day: date.getDate() }).trim();
  }

  /** The long date a `{date}` placeholder stands for, in the calendar locale. */
  #longDate(date: Date): string {
    return intlFormatter(
      Intl.DateTimeFormat,
      resolveLocale(this.element, this.localeValue),
      { dateStyle: "long" },
      "en",
    ).format(date);
  }

  #focusAndNavigateToDate(date: Date): void {
    if (!isSupportedCalendarYear(date.getFullYear())) return;
    this.focusedDate = date;
    const targetMonthStr = toISOMonthString(date);

    this.#ownMove = true;
    if (targetMonthStr !== this.#monthRequest) {
      // A new month paints from the Value callback. A return to the painted
      // month can cancel a pending declaration before that callback observes it,
      // so the current paint and focus move complete synchronously below.
      this.#month.write(this.element, targetMonthStr);
      if (targetMonthStr !== this.#paintedMonth) return;
    }

    this.#render();
    const dateStr = toISODateString(date);
    this.#days.all.find((el) => el.getAttribute("data-date") === dateStr)?.focus();
  }

  #isDateOutOfBounds(dateStr: string): boolean {
    if (this.minValue && dateStr < this.minValue) return true;
    if (this.maxValue && dateStr > this.maxValue) return true;
    return false;
  }

  /** The day `selected` requests: the Value when it names a real day, else `""`. */
  get #requestedDay(): string {
    return parseISODateString(this.selectedValue) ? this.selectedValue : "";
  }

  /** The selection published for `requested`: the day while `min` / `max` allow it, else `""`. */
  #publishable(requested: string): string {
    return requested && !this.#isDateOutOfBounds(requested) ? requested : "";
  }

  /** The selection the grid publishes now. */
  get #selection(): string {
    return this.#publishable(this.#requestedDay);
  }

  /**
   * Moves the shown month by `delta` months.
   *
   * @stimeoRuntimeOnly `month` tells whether the write left the Value as it was painted, so that
   *   no callback of it paints the move.
   */
  #shiftMonth(delta: number): void {
    const monthInfo = parseISOMonthString(this.#monthRequest);
    if (!monthInfo) return;

    const nextMonthDate = new Date(monthInfo.year, monthInfo.month - 1 + delta, 1);
    if (!isSupportedCalendarYear(nextMonthDate.getFullYear())) return;
    this.#ownMove = true;
    this.#month.write(this.element, toISOMonthString(nextMonthDate));
    if (this.monthValue === this.#paintedMonth) {
      this.#syncFocusedDateWithMonth();
      this.#repaintKeepingFocus();
    }
  }

  #getStartOfWeekDate(date: Date): Date {
    const currentDay = date.getDay();
    const shift = (currentDay - this.#safeWeekStart + 7) % 7;
    const target = new Date(date);
    target.setDate(date.getDate() - shift);
    return target;
  }

  #getEndOfWeekDate(date: Date): Date {
    const start = this.#getStartOfWeekDate(date);
    const target = new Date(start);
    target.setDate(start.getDate() + 6);
    return target;
  }

  /**
   * Opens the tab stop on the day the user is on, whose cell the first paint has yet to fill,
   * else on the published selection, else on today when the shown month holds it, else on the 1st
   * of the shown month. A selection the grid does not show falls back to the 1st in the paint.
   */
  #initializeFocusedDate(): void {
    const month = this.#paintedMonthStart();
    const days = monthGridDays(month.getFullYear(), month.getMonth() + 1, this.#safeWeekStart);
    const focused = days[this.#days.all.indexOf(focusedItem(this.#days.all) as HTMLElement)];
    if (focused) {
      this.focusedDate = focused;
      return;
    }

    const selection = parseISODateString(this.#selection);
    if (selection) {
      this.focusedDate = selection;
      return;
    }

    const monthInfo = parseISOMonthString(this.#monthRequest);
    if (monthInfo) {
      const today = new Date();
      if (today.getFullYear() === monthInfo.year && today.getMonth() === monthInfo.month - 1) {
        this.focusedDate = today;
      } else {
        this.focusedDate = new Date(monthInfo.year, monthInfo.month - 1, 1);
      }
    }
  }

  #syncFocusedDateWithMonth(): void {
    const monthInfo = parseISOMonthString(this.monthValue);
    if (!monthInfo) return;

    // Only align if focusedDate is outside current monthValue
    if (
      this.focusedDate.getFullYear() !== monthInfo.year ||
      this.focusedDate.getMonth() !== monthInfo.month - 1
    ) {
      const today = new Date();
      if (today.getFullYear() === monthInfo.year && today.getMonth() === monthInfo.month - 1) {
        this.focusedDate = today;
      } else {
        this.focusedDate = dateInMonthClamped(this.focusedDate, monthInfo.year, monthInfo.month);
      }
    }
  }

  /** Current `weekStart` declaration resolved against its numeric contract. */
  get #safeWeekStart(): number {
    return this.#numbers.read(
      this,
      "weekStart",
      this.weekStartValue,
      CalendarController.values.weekStart.default,
      CalendarController.valueConstraints.weekStart,
    );
  }
}
