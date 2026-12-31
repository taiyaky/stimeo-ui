import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { deepActiveElement, flatTreeContains } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { ItemFocus } from "../utils/item_focus";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { SurfaceLease } from "../utils/surface_lease";

/** Mirrors all-pages mode on the controller element. */
const ALL_PAGES_ATTRIBUTE = "data-all-pages";

/** The selection figures every report carries. */
type SelectionDetail = { count: number; allPages: boolean };

/**
 * Headless **bulk select / batch action bar** (no dedicated APG pattern — a
 * composition of a checkbox group and a toolbar). Mirrors the Gmail/admin UX where
 * checking one or more rows reveals a sticky action bar with the selected count,
 * select-all, and clear. `stimeo--data-grid` owns per-row `aria-selected`; this is the
 * contextual action-bar layer on top.
 *
 * Markup contract (identifier: `stimeo--bulk-select`):
 *   <div data-controller="stimeo--bulk-select"
 *        data-stimeo--bulk-select-total-count-value="128"
 *        data-stimeo--bulk-select-announce-text-value="{count} selected">
 *     <input type="checkbox" data-stimeo--bulk-select-target="all">
 *     <!-- rows (may be added dynamically; handled via event delegation) -->
 *     <input type="checkbox" data-stimeo--bulk-select-target="item">
 *     <input type="checkbox" data-stimeo--bulk-select-target="item">
 *     <div data-stimeo--bulk-select-target="bar" hidden role="toolbar"
 *          data-controller="stimeo--toolbar" aria-label="Bulk actions">
 *       <span data-stimeo--bulk-select-target="count"></span> selected
 *       <button data-stimeo--bulk-select-target="selectAllPages"
 *               data-stimeo--toolbar-target="control"
 *               data-action="click->stimeo--bulk-select#selectAllPages">Select all</button>
 *       <button data-stimeo--toolbar-target="control"
 *               data-action="click->stimeo--bulk-select#clear">Clear</button>
 *     </div>
 *   </div>
 *
 * The bar carries `role="toolbar"`, so it is composed with `stimeo--toolbar` to get
 * the arrow-key movement and single tab stop that role calls for.
 *
 * `change` and `reconcile` both dispatch `{ count, allPages }`.
 *
 * Selection is two-stage. The select-all box covers the rows on this page; the
 * optional `selectAllPages` control extends the selection to `totalCount` rows
 * across every page, checking each row here as it does so. Touching any single row
 * leaves that mode, because the selection is no longer the whole set.
 *
 * @remarks
 * The consumer runs the batch action and fetches the rows. Row selection lives in
 * each row checkbox's `checked` state. `data-all-pages` preserves all-pages mode
 * across reconnects, so `connect()` recomputes from the DOM after a Turbo swap.
 * Row `change` is handled by **delegation** on the container, so dynamically
 * added rows work without per-row `data-action`. Target callbacks pick up rows
 * arriving or leaving on their own and coalesce the changes into one repair per batch.
 *
 * A Turbo morph takes row checks from the server. All-pages mode persists while the list keeps an
 * authored `id` or `data-value`, every present key matches, and the server repeats its
 * `data-all-pages` declaration. A different list starts without the previous selection.
 *
 * `change` is dispatched when the user moves the selection; `reconcile` when the
 * controller repairs the figures itself — a row added or removed by the page, or a
 * render input changing at runtime. Both carry the same detail.
 *
 * The count reaches assistive tech through the page's shared `stimeo--announcer`,
 * worded by the consumer via `announceText` (`{count}` expands to the figure being
 * shown; an empty template stays silent, keeping announcements opt-in and
 * i18n-neutral).
 *
 * Showing the bar never steals focus (WCAG 2.2 2.4.3). Hiding it hands focus to
 * the select-all box first when the bar holds it, so the keyboard user keeps a Tab
 * position instead of falling back to the document.
 *
 * A non-finite or negative `totalCount` counts as the Value's default `0`, so the
 * count never renders as `NaN` or below zero. The attribute keeps what the page wrote.
 *
 * The delegated listener and the pending repair are both released on `disconnect()`.
 */
export class BulkSelectController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["all", "item", "bar", "count", "selectAllPages"];
  static override values = {
    totalCount: { type: Number, default: 0 },
    announceText: { type: String, default: "" },
  };

  static valueConstraints = {
    totalCount: NUMBER_BOUNDS.nonNegative,
  } satisfies NumberValueConstraints<typeof BulkSelectController.values>;
  static actions = ["clear", "selectAllPages"] as const;
  static events = ["change", "reconcile"] as const;

  declare readonly allTargets: HTMLInputElement[];
  declare readonly barTargets: HTMLElement[];
  declare readonly countTargets: HTMLElement[];
  declare readonly itemTargets: HTMLInputElement[];

  declare totalCountValue: number;
  declare announceTextValue: string;

  /** All-pages mode is a transient UI state, mirrored to `data-all-pages` so a
   *  `connect()` over markup that already carries the attribute rehydrates the
   *  mode — a morph, a Turbo Stream, a server that renders it back, or a restore
   *  visit, whose cached snapshot carries the attribute too. */
  #allPagesMode = false;
  /** Holds `data-all-pages`, never given back: a cached page restores the mode from it. */
  readonly #allPages = new AttributeLease(ALL_PAGES_ATTRIBUTE, this);
  /** Last emitted figures, so a recompute reports only on a real change. */
  #lastCount = -1;
  #lastAllPages = false;

  /** Collapses every signal from one DOM or Value update into one repair. */
  readonly #reconcile = new MorphRenderWatcher(() => this.#reconcileNow(), { acrossMoves: true });
  /** Where the focus goes from the checkbox of a row that a morph takes. */
  readonly #itemFocus = new ItemFocus(() => this.itemTargets);
  /** Owns the `hidden` written on each bar, so one that departs gets its own back. */
  readonly #barHidden = new SurfaceLease(this, (bar) => retreatFocus(bar, this.#alls.current));
  /** The bar, the select-all box and the count that show the selection, and the earlier ones. */
  readonly #bars = new HeldTarget(
    this,
    "bar",
    () => this.barTargets,
    (bar) => this.#barHidden.return(bar),
  );
  readonly #alls = new HeldTarget(this, "all", () => this.allTargets);
  readonly #counts = new HeldTarget(this, "count", () => this.countTargets);
  readonly #items = new HeldTargets(this, "item", () => this.itemTargets);

  /** Delegated `change` handler covering the select-all box and every row. */
  readonly #onChange = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const all = this.#alls.resolve();
    if (target === all) {
      this.#applyAll(all.checked);
    } else if (this.#items.includes(target)) {
      this.#exitAllPages();
      this.#reportChange(this.#recompute());
    }
  };

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  override connect(): void {
    // An instance that connects again kept its mode, unless a morph rendered another list.
    if (!this.#allPagesMode) this.#readMode();
    this.#followMode();
    this.#bars.connect();
    this.#alls.connect();
    this.#counts.connect();
    this.#items.connect();
    const isResuming = this.#reconcile.isResuming(this.element);
    this.#reconcile.observe(this.element);
    this.#itemFocus.observe(this.element);
    this.#listeners.add(this.element, "change", this.#onChange);
    // As a morph moves the list, the pass it resumes reads the rows and reports.
    if (isResuming) return;
    // A page can render the mode alone, without checking its rows.
    if (this.#allPagesMode) this.#checkEveryRow();
    this.#recompute();
  }

  override disconnect(): void {
    this.#listeners.dispose();
    this.#reconcile.disconnect();
    this.#itemFocus.disconnect();
  }

  /** Repairs the figures for a row that arrived at runtime. */
  itemTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Repairs the figures after a row leaves, so a removed selection stops counting. */
  itemTargetDisconnected(item: HTMLInputElement): void {
    this.#items.depart(item);
    this.#reconcile.schedule();
  }

  /** Reflects the current selection onto a select-all box added at runtime. */
  allTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Repairs the figures after the select-all box leaves. */
  allTargetDisconnected(all: HTMLInputElement): void {
    this.#alls.depart(all);
    this.#reconcile.schedule();
  }

  /** Shows or hides a bar that arrives at runtime as the selection calls for. */
  barTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /**
   * Gives a bar that no longer resolves its own `hidden` back, even after `disconnect()`,
   * and repaints the bar that stays.
   */
  barTargetDisconnected(bar: HTMLElement): void {
    this.#bars.depart(bar);
    this.#reconcile.schedule();
  }

  /** Writes the shown figure into a count that arrives at runtime. */
  countTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Writes the shown figure into the count that stays after another leaves. */
  countTargetDisconnected(count: HTMLElement): void {
    this.#counts.depart(count);
    this.#reconcile.schedule();
  }

  /** Repaints the count for a total that changed at runtime. */
  totalCountValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Schedules a repair pass; the next announcement reads the current `announceText` itself. */
  announceTextValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Clears every selection (rows + select-all) and exits all-pages mode. */
  clear(): void {
    for (const item of this.#items.all) item.checked = false;
    this.#exitAllPages();
    this.#reportChange(this.#recompute());
  }

  /**
   * Enters "select all across pages" mode: the count shows `totalCount`, and every
   * row on this page is checked.
   *
   * The mode's claim is that the whole set is selected, so leaving a visible row
   * unchecked would put the page and the count in open disagreement.
   */
  selectAllPages(): void {
    this.#allPagesMode = true;
    this.#checkEveryRow();
    this.#reportChange(this.#recompute());
  }

  /** Marks every row on this page selected. */
  #checkEveryRow(): void {
    for (const item of this.#items.all) item.checked = true;
  }

  /** Mirrors the select-all box to every row, then recomputes. */
  #applyAll(checked: boolean): void {
    for (const item of this.#items.all) item.checked = checked;
    this.#exitAllPages();
    this.#reportChange(this.#recompute());
  }

  #exitAllPages(): void {
    this.#allPagesMode = false;
  }

  /** Takes the mode the element carries. */
  #readMode(): void {
    this.#allPagesMode = this.element.getAttribute(ALL_PAGES_ATTRIBUTE) === "true";
  }

  /** Takes the mode a morph rendered over the one mirrored here, for another list or this one. */
  #followMode(): void {
    if (this.#allPages.displaced(this.element)) this.#readMode();
  }

  /** Repairs the derived state after the page moved rows or a render input. */
  #reconcileNow(): void {
    this.#followMode();
    // A row that arrives while the whole set is selected is one of the rows the
    // mode already claims, so it lands checked instead of contradicting the count.
    if (this.#allPagesMode) this.#checkEveryRow();
    const detail = this.#recompute();
    if (!detail) return;
    this.dispatch("reconcile", { detail });
    this.#announce(detail);
  }

  /** Reports a selection the user moved. */
  #reportChange(detail: SelectionDetail | null): void {
    if (!detail) return;
    this.dispatch("change", { detail });
    this.#announce(detail);
  }

  /**
   * Hands the count to the shared announcer, worded by the consumer.
   *
   * @stimeoRuntimeOnly `announceText` words the one announcement of this change.
   */
  #announce(detail: SelectionDetail): void {
    announce(fillTemplate(this.announceTextValue, { count: detail.count }));
  }

  /** The declared `totalCount`, or the default `0` in place of a non-finite or negative one. */
  get #totalCount(): number {
    const declared = this.#safeTotalCount;
    return declared;
  }

  /** Whether the bar belongs on screen: something is selected. */
  get #showsBar(): boolean {
    return this.#allPagesMode || this.#items.all.some((item) => item.checked);
  }

  /**
   * Recomputes the count, the select-all checked/indeterminate state, and the bar
   * visibility from the current DOM. Returns the figures when the emitted count or
   * all-pages flag actually moved, and `null` when they did not.
   *
   * @stimeoRenderRoot
   */
  #recompute(): SelectionDetail | null {
    const bar = this.#bars.resolve();
    dismissWithin(this.#showsBar ? this.#bars.earlier : [...this.#bars.earlier, bar]);
    const items = this.#items.all;
    const total = items.length;
    const checked = items.filter((item) => item.checked).length;
    const allPages = this.#allPagesMode;

    this.#alls.show((all) => {
      all.checked = total > 0 && checked === total;
      all.indeterminate = checked > 0 && checked < total;
    });

    const count = allPages ? this.#totalCount : checked;
    const show = this.#showsBar;

    this.#bars.show((bar, isCurrent) => {
      const shown = isCurrent && show;
      // Hand the Tab position over before the bar leaves, or focus falls to the
      // document and the keyboard user loses their place.
      if (!shown && flatTreeContains(bar, deepActiveElement(document))) {
        this.#alls.current?.focus();
      }
      this.#barHidden.write(bar, shown ? null : "");
    });
    this.#counts.show((slot) => {
      slot.textContent = String(count);
    });

    this.element.setAttribute("data-selected-count", String(checked));
    this.#allPages.write(this.element, allPages ? "true" : null);

    const changed = count !== this.#lastCount || allPages !== this.#lastAllPages;
    this.#lastCount = count;
    this.#lastAllPages = allPages;
    return changed ? { count, allPages } : null;
  }
  /** Current `totalCount` declaration resolved against its numeric contract. */
  get #safeTotalCount(): number {
    return this.#numbers.read(
      this,
      "totalCount",
      this.totalCountValue,
      BulkSelectController.values.totalCount.default,
      BulkSelectController.valueConstraints.totalCount,
    );
  }
}
