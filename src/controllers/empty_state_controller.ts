import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { tabStopsWithin } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless empty-state behavior: shows an "empty" placeholder when a list has no
 * items and hides it once one arrives (and vice-versa), watching the list with a
 * `MutationObserver` (no dedicated APG pattern; follows the WCAG "status messages"
 * practice when announcing).
 *
 * Markup contract (identifier: `stimeo--empty-state`):
 *   <div data-controller="stimeo--empty-state">
 *     <ul data-stimeo--empty-state-target="list"><!-- Turbo Stream rows --></ul>
 *     <p data-stimeo--empty-state-target="empty" hidden>No items</p>
 *   </div>
 *
 * Counts `list`'s child items (all element children, or those matching
 * `itemSelector`) on connect and on every mutation that can change that count,
 * toggles `hidden` on `list` / `empty` at the 0 ↔ 1+ boundary, and reflects
 * `data-empty` / `data-count` on the controller element. Crossing the boundary
 * dispatches `change` after the display is updated, so a listener reads the
 * state the crossing produced.
 *
 * `change` dispatches `{ count, empty }`.
 *
 * @remarks
 * Behavior only — the placeholder's look/copy is the consumer's. State is derived
 * from the DOM (no module-scope state), so `connect()` re-syncs after a Turbo
 * Stream insertion. Both targets are re-resolved at runtime: a `list` element
 * swapped in re-points the observation, and a swapped-in `empty` element is
 * re-synced — including when the replacement is inserted while the original is
 * still in the document. The `MutationObserver` is severed on `disconnect()`
 * (Turbo navigation included). `announceText` / `announceFilledText` are read at
 * the crossing and handed to the page's announcer.
 *
 * Visibility of the current `list` and `empty` targets follows the item count.
 * Their authored `hidden` is returned when the target declaration or controller
 * identifier leaves. The whole component can be removed with its state intact
 * for a cache restore.
 */
export class EmptyStateController extends Controller<HTMLElement> {
  static override targets = ["list", "empty"];
  static override values = {
    itemSelector: { type: String, default: "" },
    announceText: { type: String, default: "" },
    announceFilledText: { type: String, default: "" },
  };
  static events = ["change"] as const;

  declare readonly listTargets: HTMLElement[];
  declare readonly emptyTargets: HTMLElement[];

  declare itemSelectorValue: string;
  declare announceTextValue: string;
  declare announceFilledTextValue: string;

  #observer: MutationObserver | null = null;
  /** Whether the controller is between `connect()` and `disconnect()`. */
  #connected = false;
  /** Last applied empty state; `null` until the first sync so connect emits nothing. */
  #empty: boolean | null = null;

  readonly #hidden = new SurfaceLease(this, (part) => retreatFocus(part, null));
  /** The list that is counted and the element shown for an empty one, and the earlier ones. */
  readonly #lists = new HeldTarget(
    this,
    "list",
    () => this.listTargets,
    (list) => this.#hidden.return(list),
  );
  readonly #empties = new HeldTarget(
    this,
    "empty",
    () => this.emptyTargets,
    (empty) => this.#hidden.return(empty),
  );
  readonly #morphRender = new MorphRenderWatcher(
    () => {
      // With no list to count, whether the text for an empty one shows is up to the server.
      if (!this.#lists.resolve()) this.#empties.each((empty) => this.#hidden.return(empty));
      this.#resync();
    },
    { acrossMoves: true },
  );

  override connect(): void {
    this.#morphRender.observe(this.element);
    this.#connected = true;
    this.#lists.connect();
    this.#empties.connect();
    this.#syncObservation();
    this.#update();
  }

  override disconnect(): void {
    this.#morphRender.disconnect();
    this.#connected = false;
    this.#stopObserving();
    if (!this.scope.containsElement(this.element)) {
      this.element.removeAttribute("data-count");
      this.element.removeAttribute("data-empty");
    }
  }

  /** Follows a `list` element swapped in at runtime (Turbo Stream `replace` / morph). */
  listTargetConnected(): void {
    this.#resync();
  }

  /** Releases the observation when the `list` element leaves the target set. */
  listTargetDisconnected(element: HTMLElement): void {
    this.#lists.depart(element);
    this.#resync();
  }

  /** Syncs an `empty` element that arrives — or is replaced — at runtime. */
  emptyTargetConnected(): void {
    this.#empties.resolve();
    this.#resync();
  }

  /**
   * Syncs the `empty` element that remains when one leaves the target set. A
   * single-target getter resolves to the first `empty` element in document order,
   * so a swap that inserts the replacement *before* removing the original (Turbo
   * Stream `after` / `before` / `append` followed by `remove`) leaves the
   * replacement untouched until the original goes — this callback is that moment.
   */
  emptyTargetDisconnected(element: HTMLElement): void {
    this.#empties.depart(element);
    this.#resync();
  }

  /** Re-renders when application code (or a Turbo morph) changes `itemSelector` at runtime. */
  itemSelectorValueChanged(): void {
    this.#resync();
  }

  /**
   * Re-points the observation and re-renders after a target or selector change.
   * The `#connected` guard is load-bearing: Stimulus runs value and target
   * callbacks for the initial markup *before* `connect()` and runs target
   * callbacks during teardown *after* `disconnect()`, and re-observing there
   * would outlive the controller.
   */
  #resync(): void {
    if (!this.#connected) return;
    this.#syncObservation();
    this.#update();
  }

  /**
   * Points the mutation observation at the current `list` target — re-resolved on
   * every sync rather than captured at connect, so an element swapped in at
   * runtime is observed instead of the detached original.
   *
   * The observation covers exactly what the count predicate reads. With no
   * `itemSelector` the count is the child element count, which only `childList`
   * can change. With one, the predicate reads the children themselves, so
   * attribute and descendant mutations are watched too — and the controller's own
   * writes are filtered back out, or toggling `hidden` would re-enter the render.
   */
  #syncObservation(): void {
    this.#stopObserving();
    const list = this.#lists.resolve();
    if (!list || typeof MutationObserver === "undefined") return;
    const watchesItems = this.itemSelectorValue.length > 0;
    this.#observer = new MutationObserver((records) => {
      if (records.some((record) => this.#affectsCount(record))) this.#update();
    });
    this.#observer.observe(list, {
      childList: true,
      subtree: watchesItems,
      attributes: watchesItems,
    });
  }

  #stopObserving(): void {
    this.#observer?.disconnect();
    this.#observer = null;
  }

  /**
   * Whether a mutation can change the item count. An attribute written on a
   * target this controller owns is its own echo — `hidden` on `list` / `empty`,
   * and the hooks on the controller element when the list *is* that element.
   */
  #affectsCount(record: MutationRecord): boolean {
    if (record.type !== "attributes") return true;
    return ![this.#lists.current, this.#empties.current].some((own) => own === record.target);
  }

  /**
   * Renders the count, then reports a crossed boundary. The announcement copy is
   * read here rather than while rendering: it is the wording of the report, not
   * an input to what is displayed.
   */
  #update(): void {
    const count = this.#render();
    if (count === null) return;
    const empty = count === 0;
    // Report only when the 0 ↔ 1+ boundary is crossed (not on the initial sync,
    // and not for count changes that stay non-empty, e.g. 2 → 3).
    const crossed = this.#empty !== null && empty !== this.#empty;
    this.#empty = empty;
    if (!crossed) return;

    this.dispatch("change", { detail: { count, empty } });
    // The crossing is the news, and the page's announcer reads it: a region that
    // only becomes live when the empty state appears is not reliably announced.
    announce(
      fillTemplate(empty ? this.announceTextValue : this.announceFilledTextValue, { count }),
    );
  }

  /**
   * Syncs visibility and the state hooks to the current item count, and returns
   * it. `null` when there is no `list` target to count. An earlier `list` or `empty` that
   * another one has replaced is hidden.
   *
   * @stimeoRenderRoot
   */
  #render(): number | null {
    const list = this.#lists.resolve();
    if (!list) return null;
    const shown = this.#empties.resolve();
    dismissWithin([
      ...this.#lists.earlier,
      ...this.#empties.earlier,
      this.#count(list) === 0 ? list : shown,
    ]);
    // A listener of a modal closed there can change the items, or put another list in front.
    const count = this.#count(this.#lists.resolve() ?? list);
    const empty = count === 0;

    this.element.setAttribute("data-count", String(count));
    if (empty) {
      this.element.setAttribute("data-empty", "true");
    } else {
      this.element.removeAttribute("data-empty");
    }
    // What is shown comes first, for focus to go to from what is hidden.
    const [revealed, covered] = empty ? [this.#empties, this.#lists] : [this.#lists, this.#empties];
    const hide = (part: HTMLElement) => {
      const controls = revealed.current ? tabStopsWithin(revealed.current) : [];
      this.#hidden.write(part, "", () => retreatFocus(part, controls));
    };
    revealed.show((part, isCurrent) => {
      if (isCurrent) this.#hidden.write(part, null);
      else hide(part);
    });
    covered.show(hide);
    return count;
  }

  /** Item count of `list`: element children matching `itemSelector`, or all element children. */
  #count(list: HTMLElement): number {
    const selector = this.itemSelectorValue;
    if (selector.length === 0) return list.childElementCount;
    try {
      return Array.from(list.children).filter((child) => child.matches(selector)).length;
    } catch {
      // An invalid selector (author typo) must not crash the controller — count all.
      return list.childElementCount;
    }
  }
}
