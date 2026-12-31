import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { announce } from "../utils/announce";
import { isReservedArrowChord, logicalArrowKey } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { AuthoredMutationWatcher } from "../utils/authored_mutation_watcher";
import { commitField, mirrorValues } from "../utils/field_mirror";
import { innermostAround } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { INTERACTIVE_HOST_SELECTOR, isInteractiveHost } from "../utils/interactive_host";
import { ItemFocus } from "../utils/item_focus";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { focusedItem } from "../utils/roving_tabindex";
import type { StateReason } from "../utils/state_reason";
import { targetSelector } from "../utils/target_selector";

/** Cycle order for a sortable column header's `aria-sort`. */
type SortDirection = "none" | "ascending" | "descending";

/** Row attributes a page can rewrite in place that move the published selection. */
const OBSERVED_ATTRIBUTES = ["aria-selected", "data-value"];

/** The published selection: each selected row with the value it submits. */
type Selection = ReadonlyMap<HTMLElement, string | undefined>;

/** Whether two selections hold the same rows submitting the same values, in any order. */
function sameSelection(a: Selection, b: Selection): boolean {
  if (a.size !== b.size) return false;
  for (const [row, value] of a) {
    if (!b.has(row) || b.get(row) !== value) return false;
  }
  return true;
}

/**
 * Returns the next `aria-sort` direction in the cycle after `current`. Unknown or
 * ARIA-only values (e.g. `"other"`, or an empty/missing attribute) are treated as
 * `"none"`, so the first activation always advances to `"ascending"` instead of
 * stalling.
 */
function nextSortDirection(current: string): SortDirection {
  if (current === "ascending") return "descending";
  return current === "descending" ? "none" : "ascending";
}

/**
 * Headless, accessible **Data Grid** behavior: column sorting, row selection, and
 * roving keyboard navigation over an interactive table.
 *
 * Markup contract (identifier: `stimeo--data-grid`):
 *   <div role="group" data-stimeo--data-grid-group>
 *   <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
 *          data-stimeo--data-grid-selection-value="single"
 *          data-stimeo--data-grid-name-value="user_id">
 *     <caption>
 *       <div data-stimeo--data-grid-target="fields"></div>
 *       <span hidden id="chosen" data-stimeo--data-grid-target="selectedLabel">Row selected</span>
 *       <span hidden data-stimeo--data-grid-target="deselectedLabel">Row deselected</span>
 *     </caption>
 *     <thead><tr role="row">
 *       <th role="columnheader" aria-sort="none" tabindex="-1"
 *           data-stimeo--data-grid-target="columnHeader"
 *           data-action="click->stimeo--data-grid#sort
 *                        keydown->stimeo--data-grid#onKeydown">Name</th>
 *     </tr></thead>
 *     <tbody><tr role="row" aria-selected="false" data-value="7"
 *                data-stimeo--data-grid-target="row">
 *       <td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell"
 *           data-action="keydown->stimeo--data-grid#onKeydown">Jane</td>
 *     </tr></tbody>
 *   </table>
 *   </div>
 *
 * An unnamed selection group directly around the grid borrows the selection
 * label while the newly selected cell keeps focus. The row owns selection.
 * On row entry the focused cell borrows a description. Without a suitable group
 * or for deselection, user feedback uses ariaNotify or the shared announcer.
 *
 * Implements the WAI-ARIA APG **Grid** pattern plus `aria-sort`. The whole grid is
 * a single Tab stop (roving `tabindex`: exactly one cell/header is `0`, the rest
 * `-1`); arrow keys move both DOM focus and that tabbable position. Sort state is
 * exposed via `aria-sort` on headers, selection via `aria-selected` on rows.
 *
 * `selectionchange` dispatches `{ rows: HTMLElement[], reason: StateReason }` whenever
 * the controller changes the selection itself, and `sort` dispatches
 * `{ column: HTMLElement, direction: "ascending" | "descending" | "none", reason: StateReason }`;
 * `reason` tells a user's choice from an `api` call.
 *
 * `reconcile` dispatches `{ rows: HTMLElement[] }` — the selected rows, as
 * `selectionchange` carries them — when the page moves the selection instead: a
 * selected row removed or dropped from the targets, a morph or a script writing
 * a row's `aria-selected` or a selected row's `data-value`, a selected row that
 * arrives ahead of the selection in `single` mode, or a runtime `selection` that
 * collapses it. One batch of such changes reports once, and only when the
 * selected rows or the values they submit differ from the selection last settled
 * — on connect, by a toggle (a user's choice or a `toggleSelect()` call), or by
 * the previous `reconcile` — so connecting reports nothing, except a selection
 * that a morph changed as it moved the grid.
 *
 * With a `fields` target the selected rows are mirrored into `name`d hidden
 * inputs so the selection can be submitted and read server-side — one per
 * selected row that carries a `data-value`, in DOM order; a row without one
 * submits nothing. `form` points them at a `<form>` by id when the container
 * sits outside it. When a selection the controller changes — a user's choice or a
 * `toggleSelect()` call — moves the values the fields submit, the container emits
 * a native bubbling `change`, the way a form control does, so `stimeo--auto-submit`
 * and form-level validation hear it. The mirror is refreshed silently on connect,
 * on a replacement container, on row churn, and whenever `selection`, `name` or
 * `form` changes; a selection the page moved is reported by `reconcile` alone.
 *
 * User `selectionchange` reports compare the resulting state with the last published
 * state. A pending page write handled in the same script joins that confirmation;
 * a browser-delivered listener may settle it first as `reconcile`. Confirming
 * the last published state reports nothing.
 *
 * A synchronous subscriber that confirms another state replaces reports still
 * pending for the outer confirmation. Reading state or confirming it unchanged
 * does not replace them. An event already being dispatched cannot be recalled.
 *
 * @remarks
 * Behavior only — the consumer performs the actual data sort/render in response to
 * the `sort` event and owns all styling. While connected a `MutationObserver`
 * watches the rows' `aria-selected` and `data-value`, which a morph can rewrite
 * without adding or removing a target; `disconnect()` releases it and drops a
 * pending pass. `connect()` rebuilds the single tab stop idempotently from the
 * DOM, and the target callbacks rebuild it again after rows or cells are added or
 * removed at runtime.
 *
 * Row selection, cell/header tabindex, header sort and root multiselectability are
 * borrowed attributes. Losing a target role or the controller identifier returns
 * authored values while keeping subsequent page writes. Same-scope moves and
 * whole-root detach keep state; records retain originals across cache copies.
 *
 * Behavior provided:
 * - `Arrow*` move between cells (clamped at edges); `Home`/`End` to the row's
 *   first/last cell; `Ctrl+Home`/`Ctrl+End` to the grid's first/last cell.
 * - `Enter`/`Space` cycles a header's sort (`none→ascending→descending`) or toggles
 *   the focused row's selection when selection is enabled.
 *
 * Consumer contract — controls nested inside a cell or header:
 * - APG's grid hosts working controls in its cells, so a keystroke or click that
 *   reached one — a nested button, link or form control, an editable host, or any
 *   widget that already called `preventDefault()` — is left to it entirely: no
 *   move, no sort, no selection. The one control that hands the event on is a
 *   sortable header's own `<button>`, whose activation is what the click carries.
 * - A control keeps its own Tab behavior, so give it `tabindex="-1"` to preserve
 *   the grid's single Tab stop. A sortable `columnheader` hosting a `<button>` is
 *   the common case: the roving position stays on the header, and the button's
 *   own activation reaches `sort` through the click that bubbles to it.
 * - Host `role="gridcell"` / `role="columnheader"` on a non-interactive element
 *   (`td`, `th`); an interactive host makes the grid stand down on that cell.
 */
export class DataGridController extends Controller<HTMLElement> {
  readonly #moves = new MoveCounter();
  #generation = 0;
  /** The cell this controller last gave the Tab stop. */
  #stop: HTMLElement | null = null;
  static override targets = [
    "columnHeader",
    "row",
    "cell",
    "fields",
    "selectedLabel",
    "deselectedLabel",
  ];
  static override values = {
    selection: { type: String, default: "none" },
    name: { type: String, default: "rows[]" },
    form: { type: String, default: "" },
  };
  static actions = ["onKeydown", "sort", "toggleSelect"] as const;
  static events = ["selectionchange", "sort", "reconcile"] as const;

  declare readonly columnHeaderTargets: HTMLElement[];
  declare readonly rowTargets: HTMLElement[];
  declare readonly cellTargets: HTMLElement[];
  declare readonly selectedLabelTargets: HTMLElement[];
  declare readonly deselectedLabelTargets: HTMLElement[];
  declare readonly fieldsTargets: HTMLElement[];
  declare selectionValue: string;
  declare nameValue: string;
  declare formValue: string;

  readonly #listeners = new ListenerSet();
  /** The container that submits the selected rows, and the earlier ones still held. */
  readonly #fieldSets = new HeldTarget(this, "fields", () => this.fieldsTargets);
  /** The words a row's selection is announced with. */
  readonly #selectedLabels = new HeldTarget(this, "selectedLabel", () => this.selectedLabelTargets);
  readonly #deselectedLabels = new HeldTarget(
    this,
    "deselectedLabel",
    () => this.deselectedLabelTargets,
  );
  readonly #group = new AttributeLease<HTMLElement>("aria-label", this);
  readonly #refs = new AttributeLease<HTMLElement>("aria-describedby", this);
  readonly #description = new AttributeLease<HTMLElement>("aria-description", this);
  #entry: HTMLElement | null = null;
  /** @stimeoFollowsServer The selection is a form value, read back from the rows. */
  readonly #selected = new AttributeLease<HTMLElement>("aria-selected", this, {
    afterMorph: "server",
  });
  /** A morph that took it off the cell in focus would drop the focus to the page. */
  readonly #tabindex = new AttributeLease<HTMLElement>("tabindex", this);
  /** @stimeoFollowsServer The rows are in the order the server rendered them in. */
  readonly #sort = new AttributeLease<HTMLElement>("aria-sort", this, { afterMorph: "server" });
  /** The headers in document order; one that leaves gets its own sort direction back. */
  readonly #headers = new HeldTargets(
    this,
    "columnHeader",
    () => this.columnHeaderTargets,
    (header) => this.#sort.return(header),
  );
  readonly #multi = new AttributeLease<HTMLElement>("aria-multiselectable", this);

  /**
   * Collapses the target callbacks, Value changes and observed row writes of one
   * DOM mutation into a single pass, and refuses to run before `connect()` or
   * after `disconnect()`.
   *
   * Stimulus reports every target one at a time, so an ungated pass would re-walk
   * the whole grid once per authored cell on mount and once per streamed cell
   * afterwards — quadratic in the cell count both times.
   */
  readonly #reconcile = new MorphRenderWatcher(() => this.#reconcileRows(), { acrossMoves: true });
  /** The column of the cell that had the focus as the last morph began. */
  #column = 0;
  /** Where the focus goes from a cell that a morph takes: the same column of the next row. */
  readonly #cellFocus = new ItemFocus((focused) => this.#columnOf(focused), {
    stopAt: (cell) => this.#setActiveCell(cell),
  });
  /** Watches the row attributes a page can rewrite in place; set while connected. */
  readonly #observer = new AuthoredMutationWatcher((records) => {
    if (this.#concernsRows(records)) this.#reconcile.schedule();
  });
  /**
   * The selection last settled: on connect, unless a morph moved the grid, by a toggle, or by a
   * reported pass.
   */
  #settled: Selection = new Map();

  /**
   * Establishes a single tab stop across all navigable cells/headers, brings the
   * rows to their baseline, and settles the selection without reporting it.
   *
   * The whole baseline runs here rather than in the Value callbacks: Stimulus
   * delivers those before `connect()`, where the pass is refused, and a
   * re-attached element reuses its cached context, whose value observer does not
   * fire again. As a morph moves the grid, the baseline is left to the pass it
   * resumes, which compares with the selection last settled.
   */
  override connect(): void {
    const group = this.element.parentElement;
    if (group) this.#group.return(group);
    this.#headers.connect();
    this.#fieldSets.connect();
    this.#selectedLabels.connect();
    this.#deselectedLabels.connect();
    if (!this.#reconcile.isResuming(this.element)) this.#settled = this.#restoreBaseline();
    this.#reconcile.observe(this.element);
    this.#cellFocus.observe(this.element);
    this.#observer.observe(this.element, { subtree: true, attributes: OBSERVED_ATTRIBUTES });
    this.#listeners.add(this.element, "focusin", this.#enter);
    this.#listeners.add(this.element, "focusout", this.#clearEntry);
  }

  /** Releases the row observer and drops a queued pass, so neither outlives the element. */
  override disconnect(): void {
    this.#generation += 1;
    this.#reconcile.disconnect();
    this.#cellFocus.disconnect();
    this.#observer.disconnect();
    this.#listeners.dispose();
    this.#clearEntry();
    if (!this.scope.containsElement(this.element)) this.#multi.return(this.element);
  }

  /**
   * @stimeoRenderRoot
   * Rebuilds the DOM-owned baselines from the live grid: exactly one navigable
   * cell is in the Tab sequence, `aria-multiselectable` follows `selection`, every
   * selectable row carries an explicit `aria-selected`, and the fields mirror the
   * selected rows.
   *
   * The tab stop keeps whichever cell already holds it, so a rebuild triggered by
   * an unrelated row arriving does not throw the user's position away — the cell
   * this controller gave it keeps it while it still carries it, even when an
   * arriving cell brings its own `tabindex="0"` ahead of it in the grid; only when
   * no cell holds it — the grid is fresh, or the holder was removed — does another
   * take over: the cell the user is on, else the first one that is tabbable, else
   * the first navigable cell. Without that fallback a grid whose active row
   * is removed keeps every cell at `-1` and drops out of the Tab sequence
   * entirely.
   */
  #restoreBaseline(): Selection {
    const cells = this.#matrix().flat();
    const holder = this.#stop;
    const kept = holder?.tabIndex === 0 && cells.includes(holder);
    const active = kept
      ? holder
      : (focusedItem(cells) ?? cells.find((cell) => cell.tabIndex === 0) ?? cells[0]);
    if (active) this.#setActiveCell(active, false, cells);
    this.#multi.write(this.element, this.selectionValue === "multiple" ? "true" : null);
    const pageWrote = this.#pageWrote();
    this.#normalizeSelection();
    this.#settleRows(pageWrote);
    const selection = this.#selection();
    this.#mirrorFields(selection, false);
    return selection;
  }

  /** Settle before dispatch so a synchronous subscriber starts from the published selection. */
  #reconcileRows(): void {
    // An element a morph makes a plain one holds what the server rendered. Its departure can be
    // reported after this pass, which would fill it first.
    this.#fieldSets.connect();
    const selection = this.#restoreBaseline();
    if (sameSelection(selection, this.#settled)) return;
    this.#settled = selection;
    this.dispatch("reconcile", { detail: { rows: [...selection.keys()] } });
  }

  /**
   * Re-renders `aria-multiselectable`, the rows and the fields when application
   * code (or a Turbo morph) changes `selection` at runtime; a selection the new
   * mode collapses is reported as `reconcile`.
   */
  selectionValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Rebuilds the submitted fields when the public name changes at runtime. */
  nameValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Repoints the submitted fields when the owning form changes at runtime. */
  formValueChanged(): void {
    this.#reconcile.schedule();
  }

  /** Seeds a fields container inserted after connect from the current selection. */
  fieldsTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Brings the fields container that stays to the current selection when an earlier one leaves. */
  fieldsTargetDisconnected(fields: HTMLElement): void {
    this.#fieldSets.depart(fields);
    this.#reconcile.schedule();
  }

  /** Takes hold of the words for a selected row when they arrive. */
  selectedLabelTargetConnected(): void {
    this.#selectedLabels.resolve();
  }

  /** Lets go of words for a selected row that no longer resolve as the target. */
  selectedLabelTargetDisconnected(label: HTMLElement): void {
    this.#selectedLabels.depart(label);
  }

  /** Takes hold of the words for a deselected row when they arrive. */
  deselectedLabelTargetConnected(): void {
    this.#deselectedLabels.resolve();
  }

  /** Lets go of words for a deselected row that no longer resolve as the target. */
  deselectedLabelTargetDisconnected(label: HTMLElement): void {
    this.#deselectedLabels.depart(label);
  }

  /** Re-establishes the baselines for a row added after connect. */
  rowTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Settles the selection again when a row leaves the grid or drops its target token. */
  rowTargetDisconnected(row: HTMLElement): void {
    if (!this.scope.containsElement(row) || !this.rowTargets.includes(row)) {
      this.#selected.return(row);
    }
    this.#reconcile.schedule();
  }

  /** Re-establishes the tab stop when a cell joins the grid after connect. */
  cellTargetConnected(cell: HTMLElement): void {
    if (cell !== this.#entry) this.#release(cell);
    this.#reconcile.schedule();
  }

  /** Re-establishes the tab stop when a cell leaves the grid. */
  cellTargetDisconnected(cell: HTMLElement): void {
    if (cell === this.#entry) this.#clearEntry();
    this.#releaseTab(cell);
    this.#reconcile.schedule();
  }

  /** Re-establishes the tab stop when a header joins the grid after connect. */
  columnHeaderTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Re-establishes the tab stop when a header leaves the grid. */
  columnHeaderTargetDisconnected(header: HTMLElement): void {
    this.#headers.depart(header);
    this.#releaseTab(header);
    this.#reconcile.schedule();
  }

  /** Returns tabindex only after the element loses every navigable target role. */
  #releaseTab(cell: HTMLElement): void {
    if (
      this.scope.containsElement(cell) &&
      (this.cellTargets.includes(cell) || this.columnHeaderTargets.includes(cell))
    )
      return;
    this.#tabindex.return(cell);
  }

  /**
   * Brings the authored rows to the shape the APG requires, without changing
   * which rows the author chose.
   *
   * Every selectable row gets an explicit value — an absent `aria-selected` means
   * "not selectable" in ARIA, so a forgotten attribute hides a selectable row —
   * and a single-select grid keeps at most one `true`, first in DOM order.
   * A grid that declares `selection="none"` has no selectable rows, so the
   * attribute is removed rather than written: in ARIA its absence is what "not
   * selectable" looks like.
   *
   * @stimeoRenderRoot
   */
  #normalizeSelection(): void {
    const mode = this.selectionValue;
    let taken = false;
    for (const row of this.rowTargets) {
      const chosen = !taken && row.getAttribute("aria-selected") === "true";
      this.#writeSelection(row, mode === "none" ? null : String(chosen));
      if (chosen && mode === "single") taken = true;
    }
  }

  /** Checks the cell itself so focus on a link or editor stays with that widget. */
  #selectedCell(cell: HTMLElement): boolean {
    const row = cell.parentElement;
    return (
      row?.getAttribute("aria-selected") === "true" &&
      this.rowTargets.includes(row) &&
      this.cellTargets.includes(cell) &&
      !isInteractiveHost(cell)
    );
  }

  /** A state cue belongs to the cell entered from another row, including a Tab return. */
  readonly #enter = ({ target, relatedTarget }: FocusEvent): void => {
    const label = this.#selectedLabels.resolve();
    if (
      !label?.textContent?.trim() ||
      !(target instanceof HTMLElement) ||
      (relatedTarget instanceof Element && relatedTarget.parentElement === target.parentElement) ||
      !this.#selectedCell(target)
    )
      return;
    // A copy may receive focus before Stimulus delivers its target connection.
    this.#release(target);
    this.#entry = target;
    const refs = target.getAttribute("aria-describedby");
    if (refs?.trim() && label.id) {
      this.#refs.write(target, `${refs} ${label.id}`);
    } else {
      const prior = target.getAttribute("aria-description");
      this.#description.write(target, [prior, label.textContent.trim()].filter(Boolean).join(". "));
    }
  };

  /** Discard transient descriptions on blur, teardown and selection loss. */
  readonly #clearEntry = (): void => {
    if (this.#entry) this.#release(this.#entry);
    this.#group.returnAll();
    this.#entry = null;
  };

  /** Return the original description, including a lease carried by a cache copy. */
  #release(cell: HTMLElement): void {
    this.#refs.return(cell);
    this.#description.return(cell);
  }

  /** Cycles an owned column header's sort from an event, the header, or its descendant. */
  sort(source: Event | HTMLElement): void {
    this.#action(source, "columnHeader");
  }

  /** Toggles an owned row from an action event, the row, or its descendant. */
  toggleSelect(source: Event | HTMLElement): void {
    if (this.selectionValue !== "none") this.#action(source, "row");
  }

  /** A nested widget owns its clicks, except for a sortable header's own button. */
  #action(source: Event | HTMLElement, name: "columnHeader" | "row"): void {
    const { event, host, origin, reason } = actionSource(source);
    if (
      event?.defaultPrevented ||
      (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
    )
      return;
    const target = host?.closest<HTMLElement>(targetSelector(this.identifier, name));
    const targets = name === "row" ? this.rowTargets : this.#headers.all;
    if (!target || !targets.includes(target)) return;
    if (name === "row") {
      if (event && host instanceof HTMLElement && this.#control(event, host)) return;
      this.#toggleRow(target, reason);
    } else {
      const control = event && this.#control(event, target);
      if (!control || control instanceof HTMLButtonElement) this.#cycleSort(target, reason);
    }
  }

  /** Grid navigation + sort/select activation. Bound to cells and headers. */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key (a grabbed drag handle, a
    // nested menu) must not ALSO act on it — composition depends on this yield.
    if (event.defaultPrevented || isReservedArrowChord(event) || event.isComposing) return;
    if (
      (event.key === "Home" || event.key === "End") &&
      (event.altKey || event.metaKey || event.shiftKey)
    ) {
      return;
    }
    const cell = event.currentTarget as HTMLElement;
    // A native control inside the cell never calls `preventDefault()` — its
    // activation IS the default action — so the yield above cannot see it. This
    // recognises those by element shape instead.
    if (this.#control(event, cell)) return;
    const matrix = this.#matrix();
    const row = matrix.findIndex((cells) => cells.includes(cell));
    const cells = matrix[row];
    if (!cells) return;
    const col = cells.indexOf(cell);
    const key = logicalArrowKey(event.key, this.element);
    let target: HTMLElement | undefined;
    switch (key) {
      case "ArrowRight":
        target = cells[col + 1] ?? cell;
        break;
      case "ArrowLeft":
        target = cells[col - 1] ?? cell;
        break;
      case "ArrowDown":
      case "ArrowUp": {
        // Clamp to the last available column when the next row is shorter.
        const next = matrix[row + (key === "ArrowDown" ? 1 : -1)];
        target = next?.[col] ?? next?.at(-1) ?? cell;
        break;
      }
      case "Home":
        target = (event.ctrlKey ? matrix[0] : cells)?.[0];
        break;
      case "End":
        target = (event.ctrlKey ? matrix.at(-1) : cells)?.at(-1);
        break;
      case "Enter":
      case " ":
        this.#activate(cell);
        event.preventDefault();
        return;
      default:
        return;
    }

    if (target) {
      event.preventDefault();
      this.#setActiveCell(target, true, matrix.flat());
    }
  }

  /**
   * The nested control this event belongs to, or `null` when the host owns it.
   *
   * Naming the control, rather than answering yes or no, is what lets the click
   * path treat a sortable header's `<button>` as the activation it is while every
   * other control still takes the event away.
   */
  #control(event: Event, host: HTMLElement): HTMLElement | null {
    const source = event.target as HTMLElement;
    const control = source.closest<HTMLElement>(INTERACTIVE_HOST_SELECTOR);
    if (control && host.contains(control)) return control;
    return isInteractiveHost(source) ? source : null;
  }

  /**
   * Performs a header's sort or a cell row's selection toggle on activation.
   *
   * @stimeoRuntimeOnly `selection` decides whether this one activation toggles the row; the sort it
   *   cycles does not depend on it.
   */
  #activate(cell: HTMLElement): void {
    if (this.#headers.includes(cell)) {
      this.#cycleSort(cell);
      return;
    }
    if (this.selectionValue === "none") return;
    const row = cell.closest<HTMLElement>("[role='row']");
    if (row && this.rowTargets.includes(row)) this.#toggleRow(row);
  }

  /** Cycles a header's sort on keyboard activation and emits `sort`. */
  #cycleSort(header: HTMLElement, reason?: StateReason): void {
    const direction = nextSortDirection(header.getAttribute("aria-sort") ?? "none");
    for (const other of this.#headers.all) {
      this.#sort.write(other, other === header ? direction : "none");
    }
    if (reason) this.#setActiveCell(header);
    this.dispatch("sort", { detail: { column: header, direction, reason: reason ?? "user" } });
  }

  /**
   * Toggles a row's `aria-selected`, honoring single vs. multiple selection.
   *
   * @stimeoRuntimeOnly `selection` decides how this one toggle treats the other rows.
   */
  #toggleRow(row: HTMLElement, reason: StateReason = "user"): void {
    const generation = this.#generation;
    const selected = row.getAttribute("aria-selected") === "true";
    const pageWrote = this.#pageWrote();
    // Enforce single-ness on every toggle, not only when turning a row on:
    // switching one *off* would otherwise leave a second `true` behind until
    // the next baseline pass.
    if (this.selectionValue === "single") {
      for (const other of this.rowTargets) {
        if (other !== row) this.#writeSelection(other, "false");
      }
    }
    this.#writeSelection(row, selected ? "false" : "true");
    this.#settleRows(pageWrote);

    // Settled before anything is reported, so a listener that moves the rows
    // again is measured against this selection.
    const selection = this.#selection();
    const changed = !sameSelection(selection, this.#settled);
    this.#settled = selection;
    if (!changed) {
      this.#mirrorFields(selection, false);
      return;
    }
    const token = this.#moves.record();
    const focus = row.ownerDocument.activeElement;
    this.#mirrorFields(selection, true);
    const current = () => generation === this.#generation && this.#moves.isLatest(token);
    if (!current()) return;
    this.dispatch("selectionchange", { detail: { rows: [...selection.keys()], reason } });
    if (
      reason !== "user" ||
      !current() ||
      !row.isConnected ||
      this.selectionValue === "none" ||
      focus !== row.ownerDocument.activeElement ||
      !this.rowTargets.includes(row) ||
      row.getAttribute("aria-selected") !== String(!selected)
    )
      return;
    const label = (selected ? this.#deselectedLabels : this.#selectedLabels)
      .resolve()
      ?.textContent?.trim();
    if (!label) return;
    const grid = this.element as HTMLElement & { ariaNotify?(text: string): void };
    const group = grid.parentElement;
    if (
      !selected &&
      focus instanceof HTMLElement &&
      focus.parentElement === row &&
      this.#selectedCell(focus) &&
      group?.matches(
        `[role=group][data-${this.identifier}-group]:not([aria-label],[aria-labelledby],[title])`,
      )
    ) {
      this.#entry = focus;
      this.#group.write(group, label);
    } else if (grid.ariaNotify) grid.ariaNotify(label);
    else announce(label);
  }

  /** The selected rows in DOM order, each with the `data-value` it submits, if any. */
  #selection(): Selection {
    return new Map(
      this.rowTargets
        .filter((row) => row.getAttribute("aria-selected") === "true")
        .map((row) => [row, row.dataset.value] as const),
    );
  }

  /**
   * Empties the observer's queue before the grid writes to the rows, and says
   * whether the page had queued anything about them. Those records still owe a
   * pass: a toggle in `multiple` mode rewrites only its own row, so it does not fold
   * in what the page wrote to the others.
   */
  #pageWrote(): boolean {
    return this.#concernsRows(this.#observer.take());
  }

  /**
   * Whether any record is about one of this grid's own rows. A widget nested in a
   * cell writes the same attributes on its own elements, and those are no reason
   * to reconcile the grid.
   */
  #concernsRows(records: readonly MutationRecord[]): boolean {
    const rows = new Set<Node>(this.rowTargets);
    return records.some((record) => rows.has(record.target));
  }

  /** Expires own claims and reserves a pass for queued authored row changes. */
  #settleRows(pageWrote: boolean): void {
    if (this.#entry && !this.#selectedCell(this.#entry)) this.#clearEntry();
    const authored = this.#pageWrote();
    if (pageWrote || authored) this.#reconcile.schedule();
  }

  /**
   * Mirrors the selected rows' `data-value` into the optional fields container.
   * A selected row without one submits nothing, so a grid whose rows carry no
   * value submits an empty set rather than a row of blanks.
   *
   * @stimeoRenderRoot
   */
  #mirrorFields(selection: Selection, notify: boolean): void {
    const values = [...selection.values()].filter((value): value is string => value !== undefined);
    const options = { name: this.nameValue, form: this.formValue };
    const fields = mirrorValues(this.#fieldSets, values, options);
    if (fields && notify) commitField(fields);
  }

  /**
   * Makes `cell` the single tabbable cell (roving) and optionally focuses it.
   *
   * `cells` lets a caller that already walked the grid hand its collection over,
   * so one keystroke rebuilds the matrix once instead of twice. The write is
   * skipped where the attribute already holds the wanted value — comparing the
   * attribute rather than the IDL property, because a cell with no `tabindex` at
   * all reports `-1` and would then never receive the attribute it needs to be
   * focusable.
   */
  #setActiveCell(cell: HTMLElement, focus = false, cells?: readonly HTMLElement[]): void {
    this.#stop = cell;
    for (const candidate of cells ?? this.#matrix().flat()) {
      const wanted = candidate === cell ? "0" : "-1";
      this.#tabindex.write(candidate, wanted);
    }
    if (focus) cell.focus();
  }

  /**
   * The cells of one column, a row that is shorter answering with its last: the column that
   * `focused` is in, or without it the one asked for last.
   */
  #columnOf(focused?: Element): HTMLElement[] {
    const matrix = this.#matrix();
    if (focused) {
      const cell = innermostAround(matrix.flat(), focused) as HTMLElement;
      this.#column = matrix.find((cells) => cells.includes(cell))?.indexOf(cell) ?? 0;
    }
    return matrix.map((cells) => cells[this.#column] ?? (cells.at(-1) as HTMLElement));
  }

  /** The grid as rows of navigable cells, derived from each `role="row"`. */
  #matrix(): HTMLElement[][] {
    const navigable = new Set<HTMLElement>([...this.#headers.all, ...this.cellTargets]);
    const rows = Array.from(this.element.querySelectorAll<HTMLElement>("[role='row']"));
    return rows
      .map((row) =>
        Array.from(row.children).filter((child): child is HTMLElement =>
          navigable.has(child as HTMLElement),
        ),
      )
      .filter((cells) => cells.length > 0);
  }

  /**
   * Records one changed selection attribute before this controller's mutation watcher
   * receives it.
   */
  #writeSelection(target: HTMLElement, value: string | null): void {
    this.#selected.write(target, value, () => {
      this.#observer.claim(target, "aria-selected", value);
    });
  }
}
