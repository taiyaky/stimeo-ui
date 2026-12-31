import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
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
import { DetachGate } from "../utils/detach_gate";
import { commitField, mirrorValue, writeField } from "../utils/field_mirror";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { intlFormatter } from "../utils/intl_format";
import { ItemFocus } from "../utils/item_focus";
import { ListenerSet } from "../utils/listener_set";
import { resolveLocale } from "../utils/locale";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { focusedItem } from "../utils/roving_tabindex";
import { SafeTimeout } from "../utils/safe_timeout";
import type { StateReason } from "../utils/state_reason";
import { parseStringList } from "../utils/string_list";
import { fillTemplate } from "../utils/template";

/** Number of cells in a six-week month grid (7 × 6). */
const GRID_SIZE = 42;

/**
 * Headless, accessible **date range picker** behavior. A derivative of
 * `stimeo--calendar`: it reuses the month-grid navigation model and adds
 * two-point range selection, in-progress range preview, and presets.
 *
 * Markup contract (identifier: `stimeo--date-range-picker`):
 *   <div data-controller="stimeo--date-range-picker"
 *        data-stimeo--date-range-picker-min-value="2026-01-01"
 *        data-stimeo--date-range-picker-max-value="2026-12-31"
 *        data-stimeo--date-range-picker-disabled-dates-value='["2026-06-15"]'
 *        data-stimeo--date-range-picker-selected-label-value="{day}, selected">
 *     <button data-action="click->stimeo--date-range-picker#prev">Prev</button>
 *     <span id="range-month" aria-live="polite"
 *           data-stimeo--date-range-picker-target="monthLabel"></span>
 *     <button data-action="click->stimeo--date-range-picker#next">Next</button>
 *     <div role="grid" aria-labelledby="range-month" data-stimeo--date-range-picker-target="grid">
 *       <!-- Render six rows, with seven cell buttons in each row. -->
 *       <div role="row">
 *         <button type="button" role="gridcell" tabindex="-1"
 *                 data-stimeo--date-range-picker-target="cell"
 *                 data-action="click->stimeo--date-range-picker#selectDate
 *                              mouseenter->stimeo--date-range-picker#previewTo
 *                              focus->stimeo--date-range-picker#previewTo
 *                              keydown->stimeo--date-range-picker#onKeydown"></button>
 *       </div>
 *     </div>
 *     <button data-range="last7" data-action="click->stimeo--date-range-picker#applyPreset">…</button>
 *     <span role="status" aria-live="polite" data-stimeo--date-range-picker-target="status"></span>
 *     <input type="hidden" data-stimeo--date-range-picker-target="startField" />
 *     <input type="hidden" data-stimeo--date-range-picker-target="endField" />
 *   </div>
 *
 * Confirming the range already published reports no `change`. Pending page
 * availability is applied by the confirmation and compared with the range last
 * published, so the resulting state is reported once.
 *
 * @remarks
 * Behavior only — the consumer styles the grid and renders the range using the
 * `data-range-start` / `data-in-range` / `data-range-end` hooks. Assistive tech
 * is told the two confirmed endpoints via `aria-selected`; inner cells use
 * `data-in-range` (visual only) so the announcement stays to the two ends. A
 * confirmed range is also announced in the live `status` region.
 *
 * An optional `selectedLabel` template is the accessible name of each confirmed
 * endpoint, written to that cell's `aria-label` for a screen reader that does not
 * speak `aria-selected` on a grid cell. `{date}` is the long date in the picker's
 * locale and `{day}` the number the cell shows. The filled template is the cell's
 * whole name, in place of its text, so it carries one of the two. The names are
 * part of the paint, so a confirmed range shows them before anything reports it.
 * The attribute is borrowed: an `aria-label` the author wrote on that cell comes
 * back when the cell stops being an endpoint, when the template is emptied, and
 * when the cell or the controller identifier leaves. No other cell's `aria-label`
 * is touched.
 *
 * Selection model: the first click/Enter sets a *pending* start and enters
 * "selecting" mode (preview follows the pointer/focus); the second confirms the
 * end (auto-swapped if earlier than the start), and a preset confirms its range
 * in one step. Escape abandons an in-progress selection, restoring the last
 * confirmed range.
 *
 * A confirmed range is painted — the cells, both hidden fields and the status —
 * before anything reports it. Each hidden field that moved then emits a native
 * bubbling `change`, the way a form control does, so `stimeo--auto-submit` and
 * form-level validation hear it; `monthchange` follows when the paint moved the
 * month, and last `change` dispatches
 * `{ start: string, end: string, reason: StateReason }` — the ISO range the
 * picker holds, with `reason` telling a user's choice from an `api` call. A bound
 * a listener moves meanwhile is applied by the repaint its Value callback runs,
 * so the `reconcile` it causes follows the `change`. A listener that replaces
 * the range before these reports are all out
 * — by confirming another range, or with a repaint that narrows this one — has
 * the replacing range report itself: what is still pending for the replaced
 * range is not sent, and focus stays where the replacing move put it. The seed
 * `connect()` reads out of the hidden fields is written back silently.
 *
 * Within supported years, selection, preview, and grid painting share one
 * predicate for `min`, `max`, and `disabledDates`. Cells outside those years
 * are inert and always have `aria-disabled` set to true. A painted-month
 * navigation dispatches `monthchange` with `{ month }` as a notification (for
 * fetching a month's availability, say); the fetched result comes back in
 * through `disabledDates`, which repaints on its own.
 *
 * The same predicate holds the confirmed range. When a change to `min`, `max`
 * or `disabledDates` leaves an end unselectable, the paint narrows the range:
 * each end moves inward to the nearest day that can still be chosen, and a
 * range with no such day left is cleared. The hidden fields follow without a
 * native `change`, the status keeps announcing the range last confirmed, and
 * `reconcile` dispatches `{ start: string, end: string }` — the narrowed range,
 * empty strings once cleared — rather than `change`, which reports
 * confirmations only.
 * `connect()` narrows the range it reads from the fields the same way,
 * silently. A picker that moved within the page reads none: it keeps its range,
 * and reports one that the page narrowed as it moved. An in-progress selection
 * whose start becomes unselectable is dropped, as Escape would drop it, and the
 * next pick starts a new one.
 *
 * The fields are form values, so a Turbo morph returns them to the server's, as it
 * does with any control. The picker reads them again after every morph: another
 * range than the confirmed one takes its place and is reported by `reconcile` once.
 * The month on screen and a selection in progress stay. A field put in place of
 * another outside a morph receives the confirmed range instead.
 */
export class DateRangePickerController extends Controller<HTMLElement> {
  readonly #fieldWrites = new WeakMap<HTMLInputElement, number>();

  static override targets = ["grid", "monthLabel", "cell", "status", "startField", "endField"];
  static override values = {
    min: { type: String, default: "" },
    max: { type: String, default: "" },
    // A JSON list read through `parseStringList` rather than Stimulus's `Array`
    // type: that reader throws out of the value observer before any callback
    // runs, so one malformed attribute would stop the picker from connecting.
    disabledDates: { type: String, default: "" },
    locale: { type: String, default: "" },
    selectedLabel: { type: String, default: "" },
  };
  static actions = ["applyPreset", "next", "onKeydown", "prev", "previewTo", "selectDate"] as const;
  static events = ["change", "monthchange", "reconcile"] as const;

  declare readonly gridTargets: HTMLElement[];
  declare readonly monthLabelTargets: HTMLElement[];
  declare readonly cellTargets: HTMLElement[];
  declare readonly statusTargets: HTMLElement[];
  declare readonly startFieldTargets: HTMLInputElement[];
  declare readonly endFieldTargets: HTMLInputElement[];
  declare minValue: string;
  declare maxValue: string;
  declare disabledDatesValue: string;
  declare localeValue: string;
  declare selectedLabelValue: string;

  /** The month currently rendered, as `YYYY-MM`. */
  #viewMonth = "";
  /** The confirmed range endpoints (ISO), or "" when unset. */
  #startDate = "";
  #endDate = "";
  /** The first endpoint of an in-progress selection (ISO), or "" when idle. */
  #pendingStart = "";
  /** The hovered/focused date previewed while selecting (ISO), or "". */
  #previewDate = "";
  /** The roving-focus date in the grid (local time). */
  #focusedDate = new Date();

  /** Deferred focus after an async month transition (cancelled on teardown). */
  readonly #focusTimer = new SafeTimeout();

  /**
   * How many times the confirmed range has moved — a commit or a narrowing — so
   * a report still pending for a range a listener has since replaced can tell.
   */
  #rangeMoves = 0;

  /**
   * How many month transitions have started, so one a listener starts mid-paint keeps its
   * focus.
   */
  #transitions = 0;

  /** The declared unavailable dates, indexed for the per-cell paint lookup. */
  #disabledDates = new Set<string>();

  /** Last painted month, or `null` until the initial paint has settled. */
  #announcedMonth: string | null = null;

  /** Borrows `aria-multiselectable` on the grid, to give back once an element stops being it. */
  readonly #multiselectable = new AttributeLease<HTMLElement>("aria-multiselectable", this);

  /** The grid the days are in; an earlier one still held gets its attribute back. */
  readonly #grids = new HeldTarget(
    this,
    "grid",
    () => this.gridTargets,
    (grid) => this.#multiselectable.return(grid),
  );
  /** The places the month and the confirmed range are written to. */
  readonly #monthLabels = new HeldTarget(this, "monthLabel", () => this.monthLabelTargets);
  readonly #statuses = new HeldTarget(this, "status", () => this.statusTargets);
  readonly #startFields = new HeldTarget(this, "startField", () => this.startFieldTargets);
  readonly #endFields = new HeldTarget(this, "endField", () => this.endFieldTargets);
  /** The days in document order; one that leaves gets its name and its reachability back. */
  readonly #cells = new HeldTargets(
    this,
    "cell",
    () => this.cellTargets,
    (cell) => {
      this.#cellLabel.return(cell);
      this.#cellInert.return(cell);
    },
  );

  /** Borrows `aria-label` on a confirmed endpoint, to give back once the cell stops being one. */
  readonly #cellLabel = new AttributeLease<HTMLElement>("aria-label", this);
  readonly #cellInert = new AttributeLease<HTMLElement>("inert", this);

  /** Hears that a morph rendered the picker, or something in it, again. */
  readonly #listeners = new ListenerSet();
  /** Whether the fields may hold a range of the server's that no paint has read yet. */
  #isRendered = false;

  /**
   * Collapses a morph that swaps render inputs into one repaint, and refuses the
   * pass Stimulus delivers before `connect()`.
   */
  readonly #repaint = new MorphRenderWatcher(() => {
    this.#render();
  });
  /** Where the focus goes from a day that a morph takes: it is on the day of the Tab stop. */
  readonly #cellFocus = new ItemFocus(() => this.cellTargets, { isAtStop: true });
  /** Tells a move within the page, which a selection in progress goes on through, from a detach. */
  readonly #gate = new DetachGate();

  /**
   * Seeds the range from optional hidden fields — ordered, and narrowed to the
   * days that can be chosen — then paints the grid, which writes the range back
   * to the fields silently. A picker that only moved within the page keeps its month
   * and the selection in progress, and paints what a morph brought as after any other
   * morph.
   */
  override connect(): void {
    const isMove = this.#gate.pending;
    this.#gate.cancel();
    this.#repaint.observe(this.element);
    this.#cellFocus.observe(this.element);
    this.#listeners.add(this.element, "turbo:morph-element", () => {
      this.#isRendered = true;
    });
    for (const held of [this.#grids, this.#monthLabels, this.#statuses]) held.connect();
    this.#startFields.connect();
    this.#endFields.connect();
    this.#cells.connect();
    if (isMove) {
      this.#repaint.schedule();
      return;
    }
    [this.#startDate, this.#endDate] = this.#fieldRange("", "");
    this.#pendingStart = "";
    this.#previewDate = "";
    this.#announcedMonth = null;

    const anchor =
      parseISODateString(this.#startDate) ?? this.#clampToBounds(new Date()) ?? new Date();
    // The first paint has yet to fill the cells, and the user can be on one already.
    const days = monthGridDays(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const at = this.#cells.all.indexOf(focusedItem(this.#cells.all) as HTMLElement);
    this.#focusedDate = days[at] ?? anchor;
    this.#viewMonth = toISOMonthString(anchor);
    this.#render();
  }

  /**
   * Cancels any pending deferred focus, so it never fires on a detached element, unless the
   * picker is only on the way to another place on the page.
   */
  override disconnect(): void {
    this.#repaint.disconnect();
    this.#cellFocus.disconnect();
    this.#listeners.dispose();
    const letGo = () => this.#focusTimer.clearAll();
    if (this.element.isConnected) this.#gate.disconnected(this, letGo);
    else letGo();
  }

  /** Repaints the label when application code changes `locale` at runtime. */
  localeValueChanged(): void {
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

  /** Re-indexes the unavailable dates and repaints when the declared set changes. */
  disabledDatesValueChanged(): void {
    this.#disabledDates = new Set(parseStringList(this.disabledDatesValue));
    this.#repaint.schedule();
  }

  /** Repaints when `selectedLabel` changes at runtime, so the endpoints' names follow. */
  selectedLabelValueChanged(): void {
    this.#repaint.schedule();
  }

  /** Repaints so a cell that arrives, and every one behind it, shows its day. */
  cellTargetConnected(): void {
    this.#repaint.schedule();
  }

  /**
   * Gives a cell that no longer resolves as one its own `aria-label` back — after `disconnect()`
   * too, since dropping the identifier leaves the cell on the page — and repaints so the ones
   * behind it move up.
   */
  cellTargetDisconnected(cell: HTMLElement): void {
    this.#cells.depart(cell);
    this.#repaint.schedule();
  }

  /** Repaints so a grid inserted or replaced at runtime is painted and marked multiselectable. */
  gridTargetConnected(): void {
    this.#repaint.schedule();
  }

  /**
   * Gives a grid that no longer resolves as one its own `aria-multiselectable` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and
   * repaints so the grid that stays is painted.
   */
  gridTargetDisconnected(grid: HTMLElement): void {
    this.#grids.depart(grid);
    this.#repaint.schedule();
  }

  /** Repaints so a month label inserted or replaced at runtime names the month on screen. */
  monthLabelTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Repaints so the month label that stays when an earlier one leaves names the month. */
  monthLabelTargetDisconnected(label: HTMLElement): void {
    this.#monthLabels.depart(label);
    this.#repaint.schedule();
  }

  /** Takes hold of the status the announcements go to when it arrives. */
  statusTargetConnected(): void {
    this.#statuses.resolve();
  }

  /** Lets go of a status element that no longer resolves as the target. */
  statusTargetDisconnected(status: HTMLElement): void {
    this.#statuses.depart(status);
  }

  /** Repaints so a start field inserted or replaced at runtime holds the confirmed start. */
  startFieldTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Repaints so the start field that stays when an earlier one leaves holds the start. */
  startFieldTargetDisconnected(field: HTMLInputElement): void {
    this.#startFields.depart(field);
    this.#repaint.schedule();
  }

  /** Repaints so an end field inserted or replaced at runtime holds the confirmed end. */
  endFieldTargetConnected(): void {
    this.#repaint.schedule();
  }

  /** Repaints so the end field that stays when an earlier one leaves holds the end. */
  endFieldTargetDisconnected(field: HTMLInputElement): void {
    this.#endFields.depart(field);
    this.#repaint.schedule();
  }

  /** Navigates to the previous month. */
  prev(event?: Event): void {
    event?.preventDefault();
    this.#shiftMonth(-1);
  }

  /** Navigates to the next month. */
  next(event?: Event): void {
    event?.preventDefault();
    this.#shiftMonth(1);
  }

  /** Confirms a range endpoint from an action event, an owned cell, or its descendant. */
  selectDate(source: Event | HTMLElement): void {
    const { origin, reason } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const cell = this.#cellFrom(origin);
    if (!cell) return;
    const date = cell.getAttribute("data-date");
    if (!date || !parseISODateString(date) || !this.#isSelectable(date)) return;
    this.#choose(date, reason);
  }

  /** Previews an owned cell while selecting; element calls preserve the focused date. */
  previewTo(source: Event | HTMLElement): void {
    const { event, origin } = actionSource(source);
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    const cell = this.#cellFrom(origin);
    if (!cell) return;
    const date = cell.getAttribute("data-date") ?? "";
    const parsed = parseISODateString(date);
    if (!parsed) return;
    let shouldRender = false;
    // Focus moves the roving tabindex; hover does not.
    if (event?.type.startsWith("focus")) {
      this.#focusedDate = parsed;
      shouldRender = cell.getAttribute("tabindex") !== "0";
    }
    // An unavailable day can hold focus (APG keeps disabled cells reachable) but
    // never becomes the previewed endpoint, so the preview stays where it was.
    if (this.#pendingStart && this.#isSelectable(date) && this.#previewDate !== date) {
      this.#previewDate = date;
      shouldRender = true;
    }
    if (shouldRender) this.#render();
  }

  /** Applies a named preset (`today` / `last7` / `last30` / `thisMonth`). */
  applyPreset(source: Event | HTMLElement): void {
    const { event, origin, reason } = actionSource(source);
    const button = origin?.closest("[data-range]");
    if (!button || !this.element.contains(button)) return;
    const focus = event !== null || this.element.contains(document.activeElement);
    const range = computePreset(button?.getAttribute("data-range") ?? "");
    if (!range) return;

    const intersection = this.#intersectRange(range);
    if (!intersection) return;
    const { start, end } = intersection;
    // A preset is the consumer's own button, but what it produces is still a
    // range, and an unavailable day cannot be one of its endpoints — the same
    // rule a click or Enter obeys. Refusing keeps one answer per date instead of
    // one per entry point, and stops a cell from being the confirmed edge while
    // still painted `aria-disabled="true"`.
    if (!this.#isSelectable(start) || !this.#isSelectable(end)) return;

    const move = this.#setConfirmed(start, end);
    const endDate = parseISODateString(end);
    if (endDate) this.#focusedDate = endDate;
    this.#transitionTo(
      toISOMonthString(parseISODateString(end) ?? new Date()),
      end,
      true,
      () => focus && (event !== null || this.element.contains(document.activeElement)),
    );
    this.#reportConfirmed(move, reason);
  }

  /** Grid keyboard navigation, selection (Enter/Space), and Escape-to-cancel. */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key must not ALSO move the
    // grid focus or choose a date — composition depends on this yield.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    if (
      (event.key === "PageUp" || event.key === "PageDown") &&
      (event.ctrlKey || event.altKey || event.metaKey)
    )
      return;
    const cell = this.#cellFrom(event.target);
    if (!cell) return;
    const dateStr = cell.getAttribute("data-date") ?? "";
    const date = parseISODateString(dateStr);
    if (!date) return;

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (this.#isSelectable(dateStr)) this.#choose(dateStr);
      return;
    }
    if (event.key === "Escape") {
      // A press an inner handler already owned is yielded at the top of this
      // handler. What is checked here is the IME half: a press during a
      // composition steers the conversion, not the range. The repeats of a held key
      // are consumed and leave the range pending.
      if (this.#pendingStart && !event.isComposing) {
        event.preventDefault();
        if (event.repeat) return;
        this.#pendingStart = "";
        this.#previewDate = "";
        this.#render();
      }
      return;
    }

    let next: Date | null = null;
    const grid = this.#grids.resolve();
    const directionElement = grid ? gridDirectionElement(grid, this.element) : this.element;
    // Logical, not physical: under a right-to-left grid `logicalArrowKey` trades
    // ArrowLeft and ArrowRight, so `ArrowLeft` below is always the previous day.
    switch (logicalArrowKey(event.key, directionElement)) {
      case "ArrowLeft":
        next = addDays(date, -1);
        break;
      case "ArrowRight":
        next = addDays(date, 1);
        break;
      case "ArrowUp":
        next = addDays(date, -7);
        break;
      case "ArrowDown":
        next = addDays(date, 7);
        break;
      case "Home":
        next = addDays(date, -date.getDay());
        break;
      case "End":
        next = addDays(date, 6 - date.getDay());
        break;
      case "PageUp":
        next = event.shiftKey ? shiftYearClamped(date, -1) : shiftMonthClamped(date, -1);
        break;
      case "PageDown":
        next = event.shiftKey ? shiftYearClamped(date, 1) : shiftMonthClamped(date, 1);
        break;
      default:
        return;
    }
    event.preventDefault();
    this.#moveFocusTo(next);
  }

  /** Records a chosen date as either the pending start or the confirmed end. */
  #choose(date: string, reason: StateReason = "user"): void {
    // A pending start the availability has taken away cannot become an
    // endpoint — the next paint drops it — so this pick starts a new selection.
    if (!this.#pendingStart || !this.#isSelectable(this.#pendingStart)) {
      this.#pendingStart = date;
      this.#previewDate = date;
      const parsed = parseISODateString(date);
      if (parsed) this.#focusedDate = parsed;
      this.#render();
      return;
    }
    // Second click confirms; order the two so start ≤ end.
    const [start, end] =
      date < this.#pendingStart ? [date, this.#pendingStart] : [this.#pendingStart, date];
    const move = this.#setConfirmed(start, end);
    this.#render(true);
    this.#reportConfirmed(move, reason);
  }

  /**
   * Makes `start`–`end` the confirmed range, ending any selection in progress,
   * ahead of the paint that shows it.
   *
   * @returns The move token, or null when the confirmed range did not move.
   */
  #setConfirmed(start: string, end: string): number | null {
    const changed = start !== this.#startDate || end !== this.#endDate;
    this.#startDate = start;
    this.#endDate = end;
    this.#pendingStart = "";
    this.#previewDate = "";
    if (!changed) return null;
    this.#rangeMoves += 1;
    return this.#rangeMoves;
  }

  /**
   * Dispatches `change` for the range confirmed at `move`, once its paint has
   * reported it through the fields. A listener of those reports that moved the
   * range on has had the range it moved to reported instead.
   */
  #reportConfirmed(move: number | null, reason: StateReason): void {
    if (move === null || move !== this.#rangeMoves) return;
    this.dispatch("change", { detail: { start: this.#startDate, end: this.#endDate, reason } });
  }

  /** Moves roving focus to `date`, transitioning the month when needed. */
  #moveFocusTo(date: Date): void {
    if (!isSupportedCalendarYear(date.getFullYear())) return;
    this.#focusedDate = date;
    const iso = toISODateString(date);
    // Availability is known from the Values, not from the cells, so a target in
    // a month that has not been painted yet resolves in this same pass.
    if (this.#pendingStart && this.#isSelectable(iso)) this.#previewDate = iso;
    this.#transitionTo(toISOMonthString(date), iso);
  }

  /**
   * Renders `month`, then focuses the cell for `dateStr` (deferred if async).
   * A listener of the paint's reports that started another move has placed
   * focus itself, so this one leaves it there.
   *
   * @param confirmed - Whether the paint shows a range just confirmed, by a user's choice
   *   or an `api` call.
   */
  #transitionTo(month: string, dateStr: string, confirmed = false, canFocus = () => true): void {
    const isTransition = month !== this.#viewMonth;
    this.#focusTimer.clearAll();
    this.#viewMonth = month;
    this.#transitions += 1;
    const transition = this.#transitions;
    this.#render(confirmed);
    if (transition !== this.#transitions || !canFocus()) return;
    const focusCell = (): void => {
      if (!canFocus()) return;
      this.#cells.all.find((c) => c.getAttribute("data-date") === dateStr)?.focus();
    };
    if (isTransition) {
      // Let the synchronous render settle before focusing the freshly bound cell.
      this.#focusTimer.set(focusCell, 0);
    } else {
      focusCell();
    }
  }

  /** Shifts the displayed month by `delta`, keeping focus within it. */
  #shiftMonth(delta: number): void {
    const info = parseISOMonthString(this.#viewMonth);
    if (!info) return;
    const target = dateInMonthClamped(this.#focusedDate, info.year, info.month + delta);
    if (!isSupportedCalendarYear(target.getFullYear())) return;
    this.#viewMonth = toISOMonthString(target);
    this.#focusedDate = target;
    this.#render();
  }

  /**
   * Builds the six-week grid and binds range/roving/disabled state per cell,
   * mirrors the confirmed range to the hidden fields, then reports what the
   * paint moved.
   *
   * @param confirmed - Whether the paint shows a range just confirmed, by a user's
   *   choice or an `api` call, which the status then announces and each moved field
   *   reports.
   *
   * @stimeoRenderRoot
   */
  #render(confirmed = false): void {
    // A confirmed range can carry `aria-selected="true"` on two cells, so the
    // grid has to say that more than one is selectable — otherwise a single-select
    // grid is claiming two selections.
    this.#grids.show((grid, isCurrent) => {
      if (isCurrent) this.#multiselectable.write(grid, "true");
      else this.#multiselectable.return(grid);
    });
    const info = parseISOMonthString(this.#viewMonth);
    if (!info) return;
    const { year, month } = info;

    // Tightening `min` / `max` / `disabledDates` mid-selection can strand the
    // in-progress range on a day that is no longer choosable. A stranded start
    // cannot become an endpoint, so the selection in progress is dropped, as
    // Escape drops it; a stranded preview falls back to the pending start
    // rather than advertising a range the user cannot confirm.
    if (this.#pendingStart && !this.#isSelectable(this.#pendingStart)) {
      this.#pendingStart = "";
      this.#previewDate = "";
    }
    if (this.#previewDate && !this.#isSelectable(this.#previewDate)) this.#previewDate = "";
    const served = this.#takeServedRange(confirmed);
    const narrowed = this.#narrowConfirmedRange();

    this.#monthLabels.show((label) => {
      const formatter = monthLabelFormatter(resolveLocale(this.element, this.localeValue));
      setText(label, formatter.format(new Date(year, month - 1, 1)));
    });

    const [rangeStart, rangeEnd] = this.#visualRange();
    const days = monthGridDays(year, month, 0);
    const focusedStr = toISODateString(this.#focusedDate);
    const todayStr = toISODateString(new Date());

    const cells = this.#cells.all;
    for (let i = 0; i < GRID_SIZE; i++) {
      const el = cells[i];
      const date = days[i];
      if (!el || !date) continue;
      const iso = toISODateString(date);

      const supported = isSupportedCalendarYear(date.getFullYear());
      el.setAttribute("data-date", iso);
      setText(el, String(date.getDate()));
      el.setAttribute("data-outside", String(date.getMonth() !== month - 1));
      el.setAttribute("data-today", String(iso === todayStr));
      el.setAttribute("tabindex", iso === focusedStr ? "0" : "-1");

      if (supported) this.#cellInert.return(el);
      else this.#cellInert.write(el, "");
      if (supported && this.#isSelectable(iso)) el.removeAttribute("aria-disabled");
      else el.setAttribute("aria-disabled", "true");

      const isStart = !!rangeStart && iso === rangeStart;
      const isEnd = !!rangeEnd && iso === rangeEnd && rangeEnd !== rangeStart;
      const inside = supported && !!rangeStart && !!rangeEnd && iso > rangeStart && iso < rangeEnd;
      el.toggleAttribute("data-range-start", isStart);
      el.toggleAttribute("data-range-end", isEnd);
      el.toggleAttribute("data-in-range", inside);
      // Selection is the confirmed range, never what the pointer is hovering:
      // `aria-selected` marks the two confirmed endpoints only. The preview lives
      // in the `data-*` trio above, which styling reads and AT does not.
      const selected =
        (!!this.#startDate && iso === this.#startDate) ||
        (!!this.#endDate && iso === this.#endDate);
      el.setAttribute("aria-selected", String(selected));
      // Only a confirmed endpoint borrows `aria-label`; every other cell gets its own back.
      const name = selected ? this.#selectedDayName(date) : "";
      if (name) this.#cellLabel.write(el, name);
      else this.#cellLabel.return(el);
    }

    // Every declared cell is part of the roving composite, even when authored
    // beyond the documented 42-cell grid. Extras must never become a second stop.
    for (const extra of cells.slice(GRID_SIZE)) {
      extra.setAttribute("tabindex", "-1");
      this.#cellInert.return(extra);
      this.#cellLabel.return(extra);
    }

    // Malformed short markup still gets a usable entry point. Prefer a date in
    // the displayed month so arrow navigation begins from the visible context.
    if (!cells.some((cell) => cell.getAttribute("tabindex") === "0")) {
      const fallback =
        cells.find((cell) => cell.getAttribute("data-outside") === "false") ?? cells[0];
      fallback?.setAttribute("tabindex", "0");
    }

    // Every report goes out once the grid, both fields and the status show the
    // range, so a listener of any of them reads what it is told about. A
    // listener of one may replace the range before the next goes out; the
    // replacing range then reports itself, so a field only reports while it
    // holds the value this paint wrote to it and no later paint rewrote it.
    const move = this.#rangeMoves;
    const moved = this.#mirrorFields();
    if (confirmed) {
      this.#announce();
      for (const [field, value, write] of moved) {
        if (field.value === value && this.#fieldWrites.get(field) === write) commitField(field);
      }
    }

    // A month event belongs to the completed paint so a listener that reads the
    // grid sees the new dates. It reports the paint; it is not a hook the paint
    // waits on, so nothing here depends on what a listener does with it. The
    // month is recorded as it is reported, so a paint a listener makes meanwhile
    // reports a move this one has not reported yet, and this one does not
    // report it again.
    const previous = this.#announcedMonth;
    this.#announcedMonth = this.#viewMonth;
    if (previous !== null && previous !== this.#viewMonth) {
      this.dispatch("monthchange", { detail: { month: this.#viewMonth } });
    }
    // A listener of an earlier report that moved the range on — a `monthchange`
    // listener that confirmed a range, say — has had that range reported, so a
    // report of this paint's narrowing would be stale.
    if ((served || narrowed) && move === this.#rangeMoves) {
      this.dispatch("reconcile", { detail: { start: this.#startDate, end: this.#endDate } });
    }
  }

  /**
   * Makes the range a morph rendered into the fields the confirmed one: a form value is the
   * server's again after a morph, and what the grid shows is what the form submits. A range
   * confirmed since the morph stands.
   *
   * @returns Whether the range moved.
   */
  #takeServedRange(confirmed: boolean): boolean {
    const isRendered = this.#isRendered && !confirmed;
    this.#isRendered = false;
    if (!isRendered) return false;
    const [start, end] = this.#fieldRange(this.#startDate, this.#endDate);
    if (start === this.#startDate && end === this.#endDate) return false;
    this.#startDate = start;
    this.#endDate = end;
    this.#rangeMoves += 1;
    return true;
  }

  /**
   * The range the fields hold, ordered and narrowed to the days that can be chosen; `start` and
   * `end` stand in for a field the picker does not have.
   */
  #fieldRange(start: string, end: string): [string, string] {
    const from = this.#startFields.resolve();
    const to = this.#endFields.resolve();
    return this.#selectableRange(
      ...orderRange(from ? normalizeISO(from.value) : start, to ? normalizeISO(to.value) : end),
    );
  }

  /**
   * Narrows the confirmed range to days that can still be chosen. The paint
   * mirrors it to the fields without reporting a commit.
   *
   * @returns Whether the range moved.
   */
  #narrowConfirmedRange(): boolean {
    const [start, end] = this.#selectableRange(this.#startDate, this.#endDate);
    if (start === this.#startDate && end === this.#endDate) return false;
    this.#startDate = start;
    this.#endDate = end;
    this.#rangeMoves += 1;
    return true;
  }

  /**
   * The range `start`–`end` with each end moved inward to the nearest day that
   * can be chosen, or two empty strings when none of its days can be. A lone
   * endpoint is the one-day range it names, and stays lone.
   */
  #selectableRange(start: string, end: string): [string, string] {
    let from = parseISODateString(start || end);
    let to = parseISODateString(end || start);
    if (!from || !to) return [start, end];
    // Each walk stops at the other end, so a range with nothing selectable
    // ends with the two crossed rather than running past it.
    while (from.getTime() <= to.getTime() && !this.#isSelectable(toISODateString(from))) {
      from = addDays(from, 1);
    }
    while (to.getTime() >= from.getTime() && !this.#isSelectable(toISODateString(to))) {
      to = addDays(to, -1);
    }
    if (from.getTime() > to.getTime()) return ["", ""];
    return [start ? toISODateString(from) : "", end ? toISODateString(to) : ""];
  }

  /** The ordered [start, end] pair to paint: the preview while selecting, else confirmed. */
  #visualRange(): [string, string] {
    if (this.#pendingStart) {
      const other = this.#previewDate || this.#pendingStart;
      return this.#pendingStart <= other
        ? [this.#pendingStart, other]
        : [other, this.#pendingStart];
    }
    return [this.#startDate, this.#endDate];
  }

  /** Records each field write so a later write back to the same value supersedes it. */
  #writeField(field: HTMLInputElement, value: string): boolean {
    if (!writeField(field, value)) return false;
    this.#fieldWrites.set(field, (this.#fieldWrites.get(field) ?? 0) + 1);
    return true;
  }

  /**
   * Writes the confirmed range to the hidden fields.
   *
   * @returns Each field in use whose value moved, with the value written to it.
   */
  #mirrorFields(): [HTMLInputElement, string, number][] {
    const moved: [HTMLInputElement, string, number][] = [];
    const mirror = (held: HeldTarget<HTMLInputElement>, value: string) => {
      const field = mirrorValue(held, value, (each) => this.#writeField(each, value));
      if (field) moved.push([field, value, this.#fieldWrites.get(field) ?? 0]);
    };
    mirror(this.#startFields, this.#startDate);
    mirror(this.#endFields, this.#endDate);
    return moved;
  }

  /**
   * The name `selectedLabel` gives a confirmed endpoint, or `""` when it declares
   * none: `{date}` filled with the long date in the picker's locale and `{day}` with
   * the number the cell shows.
   */
  #selectedDayName(date: Date): string {
    const template = this.selectedLabelValue;
    // A picker that declares no template builds no date formatter for its paint.
    if (!template) return "";
    const formatter = intlFormatter(
      Intl.DateTimeFormat,
      resolveLocale(this.element, this.localeValue),
      { dateStyle: "long" },
      "en",
    );
    return fillTemplate(template, { date: formatter.format(date), day: date.getDate() }).trim();
  }

  /** Announces the confirmed range in the live status region. */
  #announce(): void {
    const status = this.#statuses.resolve();
    if (status && this.#startDate && this.#endDate) {
      status.textContent = `${this.#startDate} – ${this.#endDate}`;
    }
  }

  /** Checks the declared bounds and disabled dates for a supported ISO date. */
  #isSelectable(iso: string): boolean {
    return !this.#outOfBounds(iso) && !this.#disabledDates.has(iso);
  }

  /** True when `iso` falls outside the `[min, max]` bounds. */
  #outOfBounds(iso: string): boolean {
    if (this.minValue && iso < this.minValue) return true;
    if (this.maxValue && iso > this.maxValue) return true;
    return false;
  }

  /** Clamps a generated ISO date string into `[min, max]`. */
  #clampISO(iso: string): string {
    if (this.minValue && iso < this.minValue) return this.minValue;
    if (this.maxValue && iso > this.maxValue) return this.maxValue;
    return iso;
  }

  /** Clamps a Date into `[min, max]`, returning null only when unparseable. */
  #clampToBounds(date: Date): Date | null {
    const clamped = this.#clampISO(toISODateString(date));
    return parseISODateString(clamped);
  }

  /**
   * Intersects a preset with `[min, max]`, rejecting a disjoint interval.
   *
   * Only the bounds narrow a preset here: `disabledDates` excludes single days,
   * not sub-intervals, so it cannot shrink one to a still-contiguous range. A
   * day it excludes is still refused as an endpoint — the caller checks that —
   * but a preset that merely spans one keeps its span.
   */
  #intersectRange(range: { start: string; end: string }): { start: string; end: string } | null {
    const start = this.minValue && range.start < this.minValue ? this.minValue : range.start;
    const end = this.maxValue && range.end > this.maxValue ? this.maxValue : range.end;
    return start <= end ? { start, end } : null;
  }

  /** Resolves a currently owned cell from an event target or supplied element. */
  #cellFrom(target: EventTarget | null): HTMLElement | null {
    return this.#cells.ownerOf(target);
  }
}

/** Preserves unchanged text nodes in the live month heading and focused grid cells. */
function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/** Returns a new Date `n` days from `date`. */
function addDays(date: Date, n: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + n);
  return next;
}

/** Validates and re-serializes an ISO date string, returning "" when invalid. */
function normalizeISO(value: string): string {
  const date = parseISODateString(value.trim());
  return date ? toISODateString(date) : "";
}

/** Orders a complete range while preserving either valid lone endpoint. */
function orderRange(start: string, end: string): [string, string] {
  return start && end && end < start ? [end, start] : [start, end];
}

/** Computes a preset range relative to today, or null for an unknown name. */
function computePreset(name: string): { start: string; end: string } | null {
  const today = new Date();
  const todayStr = toISODateString(today);
  switch (name) {
    case "today":
      return { start: todayStr, end: todayStr };
    case "last7":
      return { start: toISODateString(addDays(today, -6)), end: todayStr };
    case "last30":
      return { start: toISODateString(addDays(today, -29)), end: todayStr };
    case "thisMonth": {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      return { start: toISODateString(start), end: toISODateString(end) };
    }
    default:
      return null;
  }
}
