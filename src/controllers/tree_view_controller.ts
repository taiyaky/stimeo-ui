import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { AuthoredMutationWatcher } from "../utils/authored_mutation_watcher";
import { commitField, mirrorValue } from "../utils/field_mirror";
import {
  canTakeFocus,
  closestInFlatTree,
  deepActiveElement,
  isFocusWithin,
} from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { HeldTargets } from "../utils/held_targets";
import { INTERACTIVE_HOST_SELECTOR, isInteractiveHost } from "../utils/interactive_host";
import { ItemFocus } from "../utils/item_focus";
import { ListenerSet } from "../utils/listener_set";
import { isRtl } from "../utils/logical_scroll";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { MoveCounter } from "../utils/move_counter";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { RovingTabindex } from "../utils/roving_tabindex";
import type { StateReason } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";
import { targetSelector } from "../utils/target_selector";
import { findTypeaheadMatch, isTypeaheadKey, Typeahead, typeaheadLabel } from "../utils/typeahead";

/** Item attributes a page can rewrite in place that move the published selection. */
const OBSERVED_ATTRIBUTES = ["aria-selected", "data-value"];

/** The published selection: the selected item and the value its field submits. */
interface Selection {
  readonly item: HTMLElement | null;
  readonly value: string;
}

/**
 * Interactive descendants a `treeitem` may legitimately contain (inline rename
 * field, link, chevron). Keys and clicks raised inside one belong to it, not to
 * the tree, so the tree handlers step aside.
 *
 * The selector is matched with `closest()`, which also matches the item host
 * itself — deliberately. An item host that *is* one of these elements is out of
 * contract (see the class TSDoc), and the tree then stands down completely
 * rather than responding to some keys and not others.
 */
const NESTED_INTERACTIVE = INTERACTIVE_HOST_SELECTOR;

/**
 * Headless, accessible single-select tree view.
 *
 * Markup contract (identifier: `stimeo--tree-view`):
 *   <div data-controller="stimeo--tree-view" role="tree" aria-label="Files">
 *     <input type="hidden" name="path" data-stimeo--tree-view-target="field" />
 *     <div role="treeitem" aria-expanded="false" aria-selected="false" tabindex="0"
 *          data-value="src"
 *          data-stimeo--tree-view-target="item"
 *          data-action="keydown->stimeo--tree-view#onKeydown
 *                       click->stimeo--tree-view#select">
 *       <span>src</span>
 *       <button type="button" tabindex="-1" aria-hidden="true"
 *               data-action="click->stimeo--tree-view#toggle"></button>
 *       <ul role="group" data-stimeo--tree-view-target="group" hidden>
 *         <li role="treeitem" aria-selected="false" tabindex="-1"
 *             data-stimeo--tree-view-target="item" data-action="…">…</li>
 *       </ul>
 *     </div>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Tree View** (single-select) pattern. Parent/child
 * structure is read from the DOM nesting (`treeitem` → child `group`). The whole
 * tree is one Tab stop (roving tabindex); arrows navigate visible items, expand /
 * collapse, and move between parent and child.
 *
 * Behavior provided:
 * - `ArrowDown`/`ArrowUp` move between visible items; `Home`/`End` jump to the
 *   first / last visible item; printable characters typeahead by label prefix
 *   (`aria-label` first, else the item's own text), with a repeated character
 *   cycling through the items that start with it.
 * - `ArrowRight` expands a collapsed parent or steps into its first child;
 *   `ArrowLeft` collapses an expanded parent or steps to the parent item.
 * - `Enter`/`Space`/click select the item (single selection via `aria-selected`);
 *   an `aria-disabled="true"` item stays focusable but cannot be selected.
 * - `aria-expanded` and each child `group`'s `hidden` stay in sync, dispatching
 *   `stimeo--tree-view:toggle`; selection dispatches `stimeo--tree-view:select`.
 * - The optional `toggle` action expands / collapses the nearest item, so a
 *   chevron gives pointer users the reach that `ArrowRight` gives the keyboard.
 * - The optional `field` target mirrors the selected item's `data-value` so the
 *   selection can be submitted and read server-side; an item without one, and
 *   an empty selection, both mirror `""`. A selection the user made emits a
 *   native bubbling `change` from that field, the way a form control does, so
 *   `stimeo--auto-submit` and form-level validation hear it. The mirror is
 *   refreshed silently on connect, on a replacement field, and whenever the
 *   authored selection is normalized.
 * - A selection the page moves — the selected item removed, a morph or a script
 *   writing an item's `aria-selected` or the selected item's `data-value`, a
 *   selected item that arrives ahead of the selection — dispatches
 *   `stimeo--tree-view:reconcile` instead of `select`: once per batch, and only
 *   when the selected item or its value differs from the selection last settled
 *   (on connect, by the user, or by the previous `reconcile`). Connecting
 *   reports nothing, except a selection that a morph changed as it moved the
 *   tree. While connected a `MutationObserver` watches the items'
 *   `aria-selected` and `data-value`; `disconnect()` releases it.
 *
 * User `select` reports compare the resulting item and submitted value with the
 * last published selection. A pending page write joins a confirmation handled
 * in the same script; browser-delivered listeners can settle it first as
 * `reconcile`. Reconfirming the last published selection reports nothing.
 * A synchronous subscriber that commits another selection replaces the outer
 * confirmation's reports that have not started dispatching. Reading state or
 * confirming it unchanged does not replace them.
 *
 * A Turbo morph leaves the rows the user opened open and the tab stop where the user went,
 * while the server renders what it rendered before; other values of its are taken over
 * silently. Only an item with a `data-value` or an `id` keeps them: without either its
 * element can come to stand for another row, so it starts as the server renders it. The
 * selection is the server's after a morph, as the value of the field that submits it is.
 *
 * Item `aria-selected`, `tabindex` and `aria-expanded`, and target groups' `hidden`,
 * are borrowed. Losing a target role or the controller identifier returns the
 * authored values while retaining subsequent page writes. Moves within the scope
 * and whole-root detach keep state; ownership records retain originals across copies.
 *
 * Contract notes:
 * - A child container is resolved by `role="group"`. Its `hidden` is controlled
 *   only while it is a `group` target; a structural group without that target
 *   keeps the visibility the page writes.
 * - Nested interactive controls (natively interactive elements such as `button`,
 *   `input`, `select`, `textarea`, `label`, `a[href]`, `summary`) and IME composition
 *   keys are left alone; a click on a child `group`'s own box (its indentation
 *   band) selects nothing rather than the parent row.
 * - A key a descendant already consumed (`event.defaultPrevented`) is yielded,
 *   so a composed widget inside a row never causes a double move.
 *
 * Consumer contract — the item host:
 * - **Host `role="treeitem"` on a non-interactive element** (`li`, `div`), never
 *   on a natively interactive element. APG's *Navigation Treeview* does host it on a
 *   link, but that variant activates on `Enter`, which this pattern has already
 *   spent on selection; a link host is therefore out of contract and would need
 *   `Enter` / click / `select` redefined first.
 * - An out-of-contract host makes `onKeydown` and `select` invoked by a DOM event
 *   stand down entirely: no movement, no selection, and no `select` report.
 *   `stimeo check` reports the unsupported host before runtime.
 *
 * Consumer contract — controls nested inside a row:
 * - Keep them out of the Tab sequence (`tabindex="-1"`); the tree is one Tab
 *   stop and writes `tabindex` on nothing but its own item targets.
 * - Moving focus *into* a control (to start an inline rename) is the consumer's
 *   call — the tree never focuses one.
 * - When the edit or action ends, focus the `treeitem` itself. The roving
 *   position never moved, so that alone restores the keyboard path.
 * - The tree consumes none of the control's events, by two mechanisms:
 *   the nested-interactive selector names controls by *element shape*, the
 *   `defaultPrevented` yield covers widgets no selector can name.
 * `select` dispatches `{ item: HTMLElement, reason: StateReason }`.
 * `toggle` dispatches `{ item: HTMLElement, expanded: boolean, reason: StateReason }`.
 * `reconcile` dispatches `{ item: HTMLElement | null }` — selection state without `reason`,
 * with `null` once nothing is selected.
 */
export class TreeViewController extends Controller<HTMLElement> {
  readonly #moves = new MoveCounter();
  #connectionGeneration = 0;
  static override targets = ["item", "group", "field"];
  static actions = ["onKeydown", "select", "toggle"] as const;
  static events = ["select", "toggle", "reconcile"] as const;

  declare readonly itemTargets: HTMLElement[];
  declare readonly groupTargets: HTMLElement[];
  declare readonly fieldTargets: HTMLInputElement[];

  /** The form field that submits the value, and the earlier ones still held. */
  readonly #fields = new HeldTarget(this, "field", () => this.fieldTargets);
  /** @stimeoFollowsServer The selection is a form value, read back from the rows. */
  readonly #selected = new AttributeLease<HTMLElement>("aria-selected", this, {
    afterMorph: "server",
  });
  readonly #tabindex = new AttributeLease<HTMLElement>("tabindex", this);
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  readonly #hidden = new SurfaceLease(this, (group) => retreatFocus(group, null));
  readonly #items = new HeldTargets(
    this,
    "item",
    () => this.itemTargets,
    (item) => {
      this.#selected.return(item);
      this.#tabindex.return(item);
      this.#expanded.return(item);
    },
  );
  readonly #groups = new HeldTargets(
    this,
    "group",
    () => this.groupTargets,
    (group) => this.#hidden.return(group),
  );
  /**
   * Whether the server rendered the group of an item hidden last: the state of an item it
   * renders without `aria-expanded`.
   */
  readonly #renderedHidden = new WeakMap<HTMLElement, boolean>();
  readonly #roving = new RovingTabindex(
    () => [...this.#items.all],
    (item, value) => this.#tabindex.write(item, String(value)),
  );
  readonly #typeahead = new Typeahead();
  /**
   * Collapses the item and field callbacks and observed item writes of one DOM
   * mutation into a single selection pass; refused before `connect()` and after
   * `disconnect()`.
   */
  readonly #reconcile = new MorphRenderWatcher(() => this.#reconcileSelection(), {
    acrossMoves: true,
  });
  /** Watches the item attributes a page can rewrite in place; set while connected. */
  readonly #observer = new AuthoredMutationWatcher((records) => {
    if (this.#concernsItems(records)) this.#reconcile.schedule();
  });
  /**
   * The selection last settled: on connect, unless a morph moved the tree, by the user, or by a
   * reported pass.
   */
  #settled: Selection = { item: null, value: "" };
  #connected = false;
  /**
   * Item targets in DOM order as of the last connect / target change. A removed
   * item is out of the tree by the time Stimulus reports it, so this is
   * the only record of where in the order the gap opened.
   */
  #order: HTMLElement[] = [];
  /** The `treeitem` that last took DOM focus inside this tree, if any. */
  #focused: HTMLElement | null = null;

  /**
   * Records which row owns DOM focus. `focusin` bubbles, so one listener covers
   * rows and anything nested in them; the tree needs this because a removal is
   * only reported *after* the fact, when the browser has already reset
   * `document.activeElement`.
   */
  readonly #onFocusIn = (event: FocusEvent): void => {
    const target = event.target as HTMLElement | null;
    this.#focused = target?.closest<HTMLElement>('[role="treeitem"]') ?? null;
  };

  /**
   * Forgets the tracked row when focus genuinely leaves the tree, so a later
   * removal of that row cannot be mistaken for "focus died with it" and pull
   * focus back in.
   *
   * A *removed* focused row must not clear the record — that is exactly the case
   * {@link TreeViewController.itemTargetDisconnected} needs it for. The two are
   * indistinguishable while the event is dispatching: Chromium fires `focusout`
   * for a removed row *before* the detach lands — `isConnected` still reads
   * `true` — with `document.activeElement` already on `<body>`, exactly like a
   * plain `blur()`. Deciding on a microtask separates them — a row that is gone
   * by then was removed. Focus moving between two rows needs no handling:
   * `focusin` overwrites the record right after.
   */
  readonly #onFocusOut = (event: FocusEvent): void => {
    const target = event.target as HTMLElement | null;
    const row = target?.closest<HTMLElement>('[role="treeitem"]') ?? null;
    if (!row || row !== this.#focused) return;
    const next = event.relatedTarget;
    if (next instanceof Node && this.element.contains(next)) return;
    queueMicrotask(() => {
      if (this.#focused === row && row.isConnected) this.#focused = null;
    });
  };

  /** Where the focus goes from a row that a morph takes. */
  readonly #itemFocus = new ItemFocus(() => this.itemTargets, {
    stopAt: (item) => this.#focusItem(item, false),
  });

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /**
   * Reconciles authored expansion state, establishes the single tab stop, and
   * settles the selection without reporting it; as a morph moves the tree, the pass
   * it resumes compares with the selection settled last. Idempotent, so a Turbo cache
   * restore / morph re-runs it safely (re-adding the same listener reference is a
   * no-op per the DOM spec).
   */
  override connect(): void {
    this.#fields.connect();
    this.#items.connect();
    this.#groups.connect();
    this.#listeners.add(this.element, "focusin", this.#onFocusIn);
    this.#listeners.add(this.element, "focusout", this.#onFocusOut);
    this.#seedFocused();
    this.#connected = true;
    this.#reconcileExpansion();
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#normalizeSelection();
    this.#normalizeTabStop();
    this.#mirrorField(false);
    this.#order = [...this.#items.all];
    if (!this.#reconcile.isResuming(this.element)) this.#settled = this.#selection();
    this.#reconcile.observe(this.element);
    this.#itemFocus.observe(this.element);
    this.#observeItems();
  }

  /** Fills a form field inserted or replaced at runtime with the current selection. */
  fieldTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Brings the field that stays to the current selection when an earlier one leaves. */
  fieldTargetDisconnected(field: HTMLInputElement): void {
    this.#fields.depart(field);
    this.#reconcile.schedule();
  }

  /**
   * Detaches the focus trackers and the item observer, drops a queued selection
   * pass, the typeahead buffer and its timer.
   */
  override disconnect(): void {
    this.#connectionGeneration += 1;
    this.#listeners.dispose();
    this.#connected = false;
    this.#reconcile.disconnect();
    this.#itemFocus.disconnect();
    this.#observer.disconnect();
    this.#typeahead.reset();
    this.#order = [];
    this.#focused = null;
  }

  /**
   * Seeds the focus record from the live document. A row can already hold focus
   * when the controller connects (a Turbo restore, or `data-controller` added to
   * a tree the user was already in), and the `focusin` listener alone would
   * never learn about it. A row that a morph hid has lost it, which no event
   * says either.
   */
  #seedFocused(): void {
    const active = deepActiveElement(this.element.ownerDocument);
    const item = active && closestInFlatTree(active, '[role="treeitem"]');
    this.#focused = item && isFocusWithin(item) ? (item as HTMLElement) : null;
  }

  /**
   * Re-normalizes the tab stop and settles the selection once the batch a `treeitem`
   * is added with is in, so an appended item carrying `tabindex="0"` cannot turn the
   * tree into two Tab stops. Skipped before
   * `connect()`: Stimulus registers the initial targets first, and `connect()`
   * owns the initial tab-stop policy.
   */
  itemTargetConnected(): void {
    if (!this.#connected) return;
    this.#trackOrder();
    this.#reconcile.schedule();
  }

  /**
   * Brings authored `aria-selected` to the shape the APG requires, without
   * changing which item the author chose.
   *
   * Every item gets an explicit value — an absent `aria-selected` means "not
   * selectable" in ARIA, so a forgotten attribute hides a selectable row — and a
   * single-select tree keeps at most one `true`, first in DOM order: an item the
   * page inserts ahead of the selection, already selected, takes it over.
   * `connect()` reconciles authored expansion the same way. The scan is the
   * `item` target set: a `role="treeitem"` without the target is outside the
   * contract and is neither counted nor written.
   */
  #normalizeSelection(): void {
    const items = this.#items.all;
    const selected = items.find((item) => item.getAttribute("aria-selected") === "true");
    for (const item of items) {
      this.#writeSelection(item, item === selected ? "true" : "false");
    }
  }

  /**
   * Mirrors the selected item's `data-value` into the optional form field.
   * Nothing selected, and an item that carries no value, both submit `""`.
   */
  #mirrorField(notify: boolean): void {
    const field = mirrorValue(this.#fields, this.#selection().value);
    if (field && notify) commitField(field);
  }

  /** The selected item target, if any, and the value its field submits. */
  #selection(): Selection {
    const item =
      this.#items.all.find((candidate) => candidate.getAttribute("aria-selected") === "true") ??
      null;
    return { item, value: item?.dataset.value ?? "" };
  }

  /**
   * The pass the page's changes run: the selection is normalized and mirrored,
   * then reported if it moved. The report comes last, so items a subscriber
   * rewrites are the next pass's to settle.
   */
  #reconcileSelection(): void {
    this.#reconcileExpansion();
    this.#normalizeSelection();
    this.#normalizeTabStop();
    this.#flushMutations();
    this.#mirrorField(false);
    this.#reportMove();
  }

  /**
   * Reports the selection as `reconcile` when its item or value differs from the
   * selection last settled. The settled selection is replaced before dispatching,
   * so a move a subscriber makes is measured against what it was told.
   */
  #reportMove(): void {
    const selection = this.#selection();
    if (selection.item === this.#settled.item && selection.value === this.#settled.value) return;
    this.#settled = selection;
    this.dispatch("reconcile", { detail: { item: selection.item } });
  }

  /** Watches authored state on this component's targets without discarding page records. */
  #observeItems(): void {
    this.#observer.observe(this.element, {
      subtree: true,
      attributes: OBSERVED_ATTRIBUTES,
    });
  }

  /**
   * Whether any record is about one of this tree's own items. A widget nested in a
   * row writes the same attributes on its own elements, and those are no reason to
   * reconcile the tree.
   */
  #concernsItems(records: readonly MutationRecord[]): boolean {
    const items = new Set<Node>(this.#items.all);
    return records.some((record) => items.has(record.target));
  }

  /** Expires own claims while keeping queued authored items changes observable. */
  #flushMutations(): void {
    if (this.#concernsItems(this.#observer.take())) this.#reconcile.schedule();
  }

  /**
   * Restores the roving invariants when a `treeitem` leaves at runtime — a Turbo
   * Stream `remove`, a morph, or plain DOM surgery. The mirror of
   * {@link TreeViewController.itemTargetConnected}: without it, removing the row
   * that held `tabindex="0"` leaves every survivor at `-1`, i.e. a tree with
   * **no** Tab stop, and drops DOM focus to `<body>` when the removed subtree
   * held it.
   *
   * The replacement is the nearest surviving *visible* item in the pre-removal
   * order — the one after the gap, else the one before it — which is the row
   * `ArrowDown` would have reached. Removing a non-active item changes nothing.
   * When no visible item survives, a tree with zero Tab stops is the correct end
   * state.
   *
   * Focus is only *restored*, never *stolen*: DOM focus moves solely when it was
   * inside the removed subtree and the document has nowhere left to put it. The
   * roving recovery runs here, while the pre-removal order is still on record;
   * the selection is settled once the batch is in, and a selected item that left
   * is reported as `reconcile` with no item.
   */
  itemTargetDisconnected(item: HTMLElement): void {
    const wasStop = item.tabIndex === 0;
    if (!this.#items.depart(item)) return;
    // Stimulus drains the target callbacks for a removed *tree* before calling
    // `disconnect()`; recovering a roving position for a widget that is already
    // gone would move focus for nothing.
    if (!this.#connected || !this.element.isConnected) return;
    const stranded = this.#focusDiedWith(item);
    if (stranded) this.#focused = null;
    if (stranded || (wasStop && this.#roving.activeIndex === -1)) {
      const next = this.#neighborOf(item);
      if (next) this.#roving.setActive(this.#items.all.indexOf(next), { focus: stranded });
    }
    this.#reconcile.schedule();
    // Drop only the item just reported. One DOM mutation batch arrives as
    // several callbacks, so rebuilding from the targets here would also erase
    // the recorded position of every sibling whose callback has yet to run.
    this.#order = this.#order.filter((tracked) => tracked !== item);
  }

  /** Applies expansion to a group that takes on its target role. */
  groupTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Returns a departed group's visibility, including after the controller identifier leaves. */
  groupTargetDisconnected(group: HTMLElement): void {
    this.#groups.depart(group);
    this.#reconcile.schedule();
  }

  /** Writes visibility only while the structural child group is an owned target. */
  #writeGroupHidden(group: HTMLElement, hidden: boolean): void {
    if (!this.#groups.includes(group)) return;
    if (hidden) dismissWithin([group]);
    this.#hidden.write(group, hidden ? "" : null);
  }

  /**
   * Folds newly connected targets into the DOM-order snapshot, keeping the slot
   * of any item whose disconnect callback has not arrived yet — a morph that
   * both adds and removes rows reports one batch as several callbacks, and
   * {@link TreeViewController.#neighborOf} needs those slots.
   */
  #trackOrder(): void {
    const live = [...this.#items.all];
    const own = new Set(live);
    const pending = this.#order.filter((tracked) => !own.has(tracked));
    if (pending.length === 0) {
      this.#order = live;
      return;
    }
    // `pending` is in ascending recorded order, so re-inserting each at the
    // index it held rebuilds the pre-mutation sequence.
    const merged = [...live];
    for (const tracked of pending) {
      merged.splice(Math.min(this.#order.indexOf(tracked), merged.length), 0, tracked);
    }
    this.#order = merged;
  }

  /**
   * Routes tree keyboard interaction. Because `treeitem`s nest, only the handler
   * on the nearest item to the event target acts; the same keydown bubbling to an
   * ancestor item's handler is ignored to avoid double moves / selections. Keys
   * from a nested interactive control (or an IME composition) are left untouched.
   */
  onKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key (a grabbed drag handle, a
    // nested custom control) must not ALSO move the roving focus — composition
    // depends on this yield. `#ownerItem` covers the controls a selector can
    // name; this covers the ones it cannot.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    if (event.isComposing) return;
    const item = this.#ownerItem(event);
    if (!item) return;

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        this.#moveBy(item, 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.#moveBy(item, -1);
        break;
      // The forward arrow opens a node or enters its first child. The backward
      // arrow closes it or moves to its parent. isRtl() reads the tree's writing
      // direction so every row uses the same keys, even when a label has its own dir.
      case "ArrowRight":
        event.preventDefault();
        if (isRtl(this.element)) this.#collapseOrLeave(item);
        else this.#expandOrEnter(item);
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (isRtl(this.element)) this.#expandOrEnter(item);
        else this.#collapseOrLeave(item);
        break;
      case "Home":
        event.preventDefault();
        this.#focusEdge(0);
        break;
      case "End":
        event.preventDefault();
        this.#focusEdge(-1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        this.#select(item);
        break;
      default:
        if (isTypeaheadKey(event)) {
          event.preventDefault();
          this.#typeaheadTo(item, event.key);
        }
        break;
    }
  }

  /** Selects an owned item from an action or explicit element, preserving external API focus. */
  select(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    const item = host?.closest<HTMLElement>(targetSelector(this.identifier, "item"));
    if (!item || !this.itemTargets.includes(item)) return;
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    if (event && this.#ownerItem(event) !== item) return;
    const group = this.#childGroup(item);
    if (event && origin && group?.contains(origin)) return;
    const moveFocus = event !== null || this.element.contains(document.activeElement);
    this.#focusItem(item, moveFocus);
    this.#select(item, reason);
  }

  /**
   * Expands or collapses the `treeitem` nearest to the event target. Optional:
   * wire it on a chevron control so pointer users can reach child nodes, which
   * otherwise only `ArrowRight` / `ArrowLeft` can do. A leaf item is a no-op.
   *
   * The toggled row then takes focus and the tab stop, matching what the keyboard
   * path guarantees. Without it, a browser that focuses buttons on mousedown leaves
   * focus on the clicked chevron: arrows would stop working until focus returns to a
   * row, and a decorative `aria-hidden` chevron would hold focus. The synchronous
   * `stimeo--tree-view:toggle` event is observed before this final focus hand-off.
   */
  toggle(source: Event | HTMLElement): void {
    const { event, origin, reason } = actionSource(source);
    const item = origin?.closest<HTMLElement>(targetSelector(this.identifier, "item"));
    if (!item || !this.itemTargets.includes(item)) return;
    if (origin?.closest(`[data-controller~="${this.identifier}"]`) !== this.element) return;
    const group = this.#childGroup(item);
    if (!group) return;
    const moveFocus = event !== null || this.element.contains(document.activeElement);
    this.#setExpanded(item, group, !this.#isExpanded(item), reason);
    this.#focusItem(
      item,
      moveFocus && (event !== null || this.element.contains(document.activeElement)),
    );
  }

  /**
   * The item a raw event belongs to, or `null` when the tree must not act: the
   * event came from a nested `treeitem` (it bubbled to an ancestor's handler) or
   * from an interactive control inside the item.
   */
  #ownerItem(event: Event): HTMLElement | null {
    const { host, origin: target } = actionSource(event);
    const item = host?.closest<HTMLElement>('[role="treeitem"]');
    if (!item || !target) return null;
    if (target.closest('[role="treeitem"]') !== item) return null;
    const control = target.closest<HTMLElement>(NESTED_INTERACTIVE);
    if (control && item.contains(control)) return null;
    if (target instanceof HTMLElement && isInteractiveHost(target)) return null;
    return item;
  }

  /**
   * The surviving visible item that inherits `removed`'s position: the next one
   * in the pre-removal order, else the previous one. Falls back to the first
   * visible item when `removed` is not in that order — a target that arrived and
   * left between two callbacks — and to `undefined` when nothing visible is left.
   */
  #neighborOf(removed: HTMLElement): HTMLElement | undefined {
    const visible = this.#visibleItems;
    const index = this.#order.indexOf(removed);
    for (let at = index + 1; at < this.#order.length; at += 1) {
      const candidate = this.#order[at];
      if (candidate && visible.includes(candidate)) return candidate;
    }
    for (let at = index - 1; at >= 0; at -= 1) {
      const candidate = this.#order[at];
      if (candidate && visible.includes(candidate)) return candidate;
    }
    return visible[0];
  }

  /**
   * Whether DOM focus went down with `removed`: it sat on that row (or inside
   * it) and the document now has nowhere to put focus. A browser falls back to
   * `<body>`; a still-referenced but detached `activeElement` is the same
   * condition seen from the other side. Focus that landed on a real element —
   * inside this tree or anywhere else on the page — is left alone, so a removal
   * can never steal it.
   */
  #focusDiedWith(removed: HTMLElement): boolean {
    const focused = this.#focused;
    if (!focused || (focused !== removed && !removed.contains(focused))) return false;
    const doc = this.element.ownerDocument;
    const active = doc.activeElement;
    if (active === null || active === doc.body || active === doc.documentElement) return true;
    return !active.isConnected;
  }

  /** Moves focus to the next (`delta=1`) or previous visible item, if any. */
  #moveBy(item: HTMLElement, delta: number): void {
    const visible = this.#visibleItems;
    const current = visible.indexOf(item);
    // An item outside the visible set has no neighbors; without this guard a
    // `-1 + 1` index would warp focus to the top of the tree.
    if (current === -1) return;
    const next = visible[current + delta];
    if (next) this.#focusItem(next);
  }

  /**
   * Expands a collapsed parent, else steps into the first child.
   *
   * Bound to `ArrowRight` under LTR and `ArrowLeft` under RTL — the caller picks;
   * this method only knows "toward the child level".
   */
  #expandOrEnter(item: HTMLElement): void {
    const group = this.#childGroup(item);
    if (!group) return;
    if (!this.#isExpanded(item)) {
      this.#setExpanded(item, group, true);
      return;
    }
    // Never move the only tab stop into a subtree a consumer hid directly.
    if (group.hidden) return;
    // The first child that is not itself hidden. Matched on the element rather
    // than through `#visibleItems`, so a `role="treeitem"` without the item
    // target still receives focus (the fallback in `#focusItem`).
    const firstChild = Array.from(
      group.querySelectorAll<HTMLElement>(':scope > [role="treeitem"]'),
    ).find((child) => !child.hidden);
    if (firstChild) this.#focusItem(firstChild);
  }

  /** Collapses an expanded parent, else steps out to the parent item. */
  #collapseOrLeave(item: HTMLElement): void {
    const group = this.#childGroup(item);
    if (group && this.#isExpanded(item)) {
      this.#setExpanded(item, group, false);
      return;
    }
    const parent = this.#parentItem(item);
    if (parent) this.#focusItem(parent);
  }

  /** Focuses the first (`0`) or last (`-1`) visible item. */
  #focusEdge(index: number): void {
    const visible = this.#visibleItems;
    const target = index < 0 ? visible[visible.length - 1] : visible[index];
    if (target) this.#focusItem(target);
  }

  /**
   * Whether the item is disabled — **its own attribute or an ancestor's**.
   *
   * ARIA is explicit that the state carries down: "The state of being disabled
   * applies to the current element *and all focusable descendant elements* of the
   * element on which the `aria-disabled` attribute is applied." Items nest in a
   * tree, so a disabled parent row disables every row beneath it.
   *
   * The walk stops at the controller element: an `aria-disabled` on the tree root
   * would otherwise disable every row, and a disabled *tree* is the consumer's
   * call to make with `inert`, not something this controller infers.
   */
  #isDisabled(item: HTMLElement): boolean {
    let current: HTMLElement | null = item;
    while (current && current !== this.element) {
      if (current.getAttribute("aria-disabled") === "true") return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * Applies single selection and dispatches `select`. An `aria-disabled="true"`
   * item stays focusable (APG keeps disabled nodes reachable) but is never
   * activated, so consumers see no `select` for it.
   */
  #select(item: HTMLElement, reason: StateReason = "user"): void {
    if (this.#isDisabled(item)) return;
    const generation = this.#connectionGeneration;
    for (const candidate of this.#items.all) {
      this.#writeSelection(candidate, candidate === item ? "true" : "false");
    }
    this.#flushMutations();
    // Settled before anything is reported, so a listener that moves the selection
    // again is measured against this one.
    const selection = this.#selection();
    const changed =
      selection.item !== this.#settled.item || selection.value !== this.#settled.value;
    this.#settled = selection;
    if (!changed) {
      this.#mirrorField(false);
      return;
    }
    const token = this.#moves.record();
    this.#mirrorField(true);
    if (generation !== this.#connectionGeneration || !this.#moves.isLatest(token)) return;
    this.dispatch("select", { detail: { item, reason } });
  }

  /** Updates expansion, reconciles a collapsed subtree, then synchronously dispatches `toggle`. */
  #setExpanded(
    item: HTMLElement,
    group: HTMLElement,
    expanded: boolean,
    reason: StateReason = "user",
  ): void {
    if (!expanded && this.#groups.includes(group)) {
      dismissWithin([group]);
      // A listener of a modal closed there can collapse the item itself.
      if (!this.#isExpanded(item)) return;
    }
    this.#expanded.write(item, String(expanded));
    this.#writeGroupHidden(group, !expanded);
    if (!expanded) this.#escapeCollapsedSubtree(item, group);
    this.dispatch("toggle", { detail: { item, expanded, reason } });
  }

  /**
   * Reconciles focus and the roving tab stop before a synchronous `toggle` event
   * observes a newly collapsed group. If DOM focus remains inside the group,
   * both move to the parent. Otherwise only a stranded tab stop moves, preserving
   * DOM focus. A native chevron click takes this path when mousedown has already
   * focused the button. {@link TreeViewController.toggle} completes its focus
   * hand-off after this reconciliation and event dispatch.
   */
  #escapeCollapsedSubtree(item: HTMLElement, group: HTMLElement): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && group.contains(active)) {
      this.#focusItem(item);
      return;
    }
    // Focus is elsewhere on the page: relocate the tab stop without stealing it.
    const items = this.#items.all;
    const tabbable = items[this.#roving.activeIndex];
    if (!tabbable || !group.contains(tabbable)) return;
    const index = items.indexOf(item);
    if (index !== -1) this.#roving.setActive(index);
  }

  /** Makes `item` the single tab stop and moves DOM focus to it. */
  #focusItem(item: HTMLElement, focus = true): void {
    const index = this.#items.all.indexOf(item);
    if (index !== -1) {
      this.#roving.setActive(index, { focus });
      return;
    }
    // A `role="treeitem"` without the item target is outside roving bookkeeping,
    // yet DOM structure still reaches it as a parent / first child. Focus it so
    // the tree never silently stops responding; `tabindex="-1"` keeps the single
    // Tab stop on a real target.
    //
    // Checked first: `hidden` and natively disabled elements swallow `focus()`,
    // and moving toward one would leave the caret where it was with no signal.
    // Refusing is the honest outcome here — there is no better destination to
    // fall back to, since roving already declined this node.
    if (!canTakeFocus(item)) return;
    this.#tabindex.write(item, "-1");
    item.focus();
  }

  /** Advances the typeahead query and focuses the next matching visible item. */
  #typeaheadTo(item: HTMLElement, char: string): void {
    const query = this.#typeahead.push(char);
    // Only visible rows are candidates: an item inside a collapsed group is not
    // reachable by arrow keys either, so typeahead must not tunnel into one.
    const visible = this.#visibleItems;
    const index = findTypeaheadMatch(visible, visible.indexOf(item), query, (candidate) =>
      this.#label(candidate),
    );
    // A miss reads back as `undefined` (`visible[-1]`), so the guard below is the
    // only branch — spelling the `-1` out again would add an unreachable one.
    const match = visible[index];
    if (match) this.#focusItem(match);
  }

  /**
   * Aligns each parent's `aria-expanded` with its child `group`'s `hidden`.
   * `aria-expanded` wins when authored (it is what assistive tech reads); a
   * parent without it derives one from `hidden` (establish-only-when-absent, so
   * a restored snapshot is never clobbered), and again where a morph changes the
   * `hidden` the server renders. Disagreeing markup would otherwise strand the only
   * tab stop on an invisible item. Focus inside a group that goes moves to its parent.
   */
  #reconcileExpansion(): void {
    for (const item of this.#items.all) {
      const group = this.#childGroup(item);
      if (!group) continue;
      const read = this.#readFromGroup(item, group);
      if (read !== null) this.#expanded.write(item, String(read));
      if (!this.#isExpanded(item) && this.#groups.includes(group)) {
        dismissWithin([group]);
        if (group.contains(document.activeElement)) this.#focusItem(item);
      }
      this.#writeGroupHidden(group, !this.#isExpanded(item));
    }
  }

  /**
   * The expansion of an item that is to be read off its group: one without `aria-expanded`, and
   * one the server renders without it whose group it renders another way than before. `null`
   * where the item says it itself.
   */
  #readFromGroup(item: HTMLElement, group: HTMLElement): boolean | null {
    const served = this.#hidden.served(group);
    const isHidden = (served === undefined ? group.getAttribute("hidden") : served) !== null;
    const before = this.#renderedHidden.get(item);
    this.#renderedHidden.set(item, isHidden);
    const isRendered = this.#expanded.displaced(item) || this.#expanded.isOther(item);
    if (!item.hasAttribute("aria-expanded")) return isRendered ? !isHidden : !group.hidden;
    const isMoved = before !== undefined && before !== isHidden;
    return isMoved && this.#expanded.served(item) === null ? !isHidden : null;
  }

  /**
   * Leaves exactly one item tabbable. An existing, still-visible tab stop wins
   * (the DOM is the source of truth after a Turbo restore, so the user's roving
   * position survives); otherwise the selected item takes it (APG: a single-select
   * tree puts initial focus on its selected node), else the first visible item.
   * A morph that moves the server's own stop to another of the items decides it, unless
   * focus is in the tree, which leaves by the stop it came to.
   */
  #normalizeTabStop(): void {
    const items = this.#items.all;
    const visible = this.#visibleItems;
    const isStop = (item: HTMLElement) => item.tabIndex === 0 && !this.#tabindex.isOther(item);
    const held = items.findIndex((item) => isStop(item) && this.#tabindex.written(item) === "0");
    const moved = items.findIndex((item) => isStop(item) && this.#tabindex.displaced(item));
    const isKept = held !== -1 && (moved === -1 || this.element.contains(document.activeElement));
    const known = isKept ? held : moved;
    const activeIndex = known === -1 ? this.#roving.activeIndex : known;
    const active = items[activeIndex];
    if (active && visible.includes(active)) {
      this.#roving.setActive(activeIndex);
      return;
    }
    const selected = visible.find((item) => item.getAttribute("aria-selected") === "true");
    const next = selected ?? visible[0];
    this.#roving.setActive((items as readonly (HTMLElement | undefined)[]).indexOf(next));
  }

  /**
   * The visible items: those with no `hidden` ancestor up to the tree, and not
   * `hidden` themselves. A hidden row is out of the move set — it can hold
   * neither DOM focus nor the only Tab stop — and neither can anything nested
   * under one, which is why the walk tests every ancestor rather than only the
   * collapsed `role="group"` containers.
   */
  get #visibleItems(): HTMLElement[] {
    return this.#items.all.filter((item) => {
      let node: HTMLElement | null = item;
      while (node && node !== this.element) {
        if (node.hidden) return false;
        node = node.parentElement;
      }
      return true;
    });
  }

  /** The child `group` owned directly by `item`, or `null` for a leaf. */
  #childGroup(item: HTMLElement): HTMLElement | null {
    return item.querySelector<HTMLElement>(':scope > [role="group"]');
  }

  /** The nearest ancestor `treeitem`, or `null` at the root level. */
  #parentItem(item: HTMLElement): HTMLElement | null {
    return item.parentElement?.closest<HTMLElement>('[role="treeitem"]') ?? null;
  }

  /** Whether a parent item is currently expanded. */
  #isExpanded(item: HTMLElement): boolean {
    return item.getAttribute("aria-expanded") === "true";
  }

  /**
   * `item`'s name for typeahead. The fallback is the item's *own* text: a parent
   * row's nested child group is rendered inside it, and folding a whole subtree
   * into one name would let "readme" match the folder containing it.
   */
  #label(item: HTMLElement): string {
    return typeaheadLabel(item, () => {
      let text = "";
      for (const node of Array.from(item.childNodes)) {
        if (node.nodeType === Node.ELEMENT_NODE && (node as Element).matches('[role="group"]')) {
          continue;
        }
        text += node.textContent ?? "";
      }
      return text;
    });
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
