import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { isRtl } from "../utils/logical_scroll";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { targetSelector } from "../utils/target_selector";

/** The four steps a consumer can give wording to. */
type AnnounceKey = "grabbed" | "moved" | "dropped" | "canceled";

/** A reorder in flight: one item picked up by pointer or keyboard. */
interface SortSession {
  item: HTMLElement;
  /**
   * The item that followed it at pickup, and the one that preceded it.
   *
   * The pickup slot is remembered as nodes rather than as an index because the
   * list can change underneath a live drag — a broadcast board inserts and
   * deletes rows while someone is holding one — and an index taken at pickup
   * stops pointing at that place the moment a row appears above it.
   */
  anchor: HTMLElement | null;
  predecessor: HTMLElement | null;
  /** Last primary-axis cumulative delta consumed by keyboard stepping. */
  lastPrimary: number;
}

/** The items of a list by name, in their order; `null` where one of them has no name of its own. */
type Order = readonly string[] | null;

/** The order the user gave the items, and the order of the page it replaced. */
interface OwnOrder {
  readonly before: Order;
  readonly now: Order;
}

/** What an item is known by in the page the server renders next: its `id` and `data-value`. */
const nameOf = (item: Element): string => `${item.id} ${item.getAttribute("data-value") ?? ""}`;

const orderOf = (items: readonly Element[]): Order => {
  const names = items.map(nameOf);
  return names.includes(" ") || new Set(names).size < names.length ? null : names;
};

const isSameOrder = (one: Order | undefined, other: Order | undefined): boolean =>
  !!one && one.join("\n") === other?.join("\n");

/** The most of `places` that stand in ascending order already. */
const inOrder = (places: readonly number[]): Set<number> => {
  /** The place that ends the shortest run of each length, and the one before each place. */
  const ends: number[] = [];
  const previous = new Map<number, number | undefined>();
  for (const place of places) {
    let at = ends.length;
    while ((ends[at - 1] ?? -1) > place) at -= 1;
    previous.set(place, ends[at - 1]);
    ends[at] = place;
  }
  const run = new Set<number>();
  for (let place = ends.at(-1); place !== undefined; place = previous.get(place)) run.add(place);
  return run;
};

/**
 * Headless, accessible **sortable** (single-list reorder) — the a11y-first
 * drag-and-drop that is the flagship consumer of the
 * `stimeo--pointer-drag` primitive. The composition is markup-level and each
 * layer keeps its job: `pointer-drag` (on every item) emits the normalized drag
 * signal with its built-in keyboard alternative, `roving` (on the list) keeps
 * the handles a single Tab stop, and this controller interprets the signal —
 * live-reordering the DOM, handing each step to the page's shared announcer,
 * and reporting the final `reorder`. No dedicated APG pattern exists for
 * drag-and-drop; the keyboard model (grab → arrows → drop / Escape) comes from
 * `pointer-drag` and the announcements make it non-visually trackable
 * (WCAG 2.1.1 / 2.5.7 / 4.1.3).
 *
 * Markup contract (identifier: `stimeo--sortable`):
 *   <div id="cards" data-controller="stimeo--sortable">
 *     <ul data-stimeo--sortable-target="list" data-controller="stimeo--roving"
 *         data-stimeo--roving-orientation-value="vertical">
 *       <li id="card_7" data-stimeo--sortable-target="item"
 *           data-stimeo--sortable-name="Card A"
 *           data-controller="stimeo--pointer-drag"
 *           data-stimeo--pointer-drag-axis-value="y">
 *         <span>Card A</span>
 *         <button type="button" aria-label="Reorder Card A"
 *                 data-stimeo--pointer-drag-target="handle"
 *                 data-stimeo--roving-target="item">⠿</button>
 *       </li>
 *       …
 *     </ul>
 *   </div>
 *
 * The composed values must follow the sort axis: roving's `orientation`
 * (which defaults to `horizontal`, so a vertical list has to author
 * `vertical`) and pointer-drag's `axis`. `stimeo check` enforces both
 * alignments as composition rules (`composition-mismatch`).
 *
 * Pointer flow: dragging an item live-moves it whenever the pointer crosses a
 * sibling's midpoint (per `orientation`). Keyboard flow: each synthetic
 * `pointer-drag` move steps the item one position. A horizontal list under
 * `dir="rtl"` reverses both, since DOM order then runs right-to-left while
 * `pointer-drag` reports physical coordinates. Dropping dispatches
 * `reorder` (`{ item, from, to }`, zero-based) when the position changed;
 * Escape / `pointercancel` restores the pickup position. Every step is handed to
 * the page's shared `stimeo--announcer` as the consumer's own wording —
 * `announceGrabbedText` / `announceMovedText` / `announceDroppedText` /
 * `announceCanceledText`, with `{name}` / `{position}` / `{total}` placeholders —
 * and an unset one announces nothing.
 *
 * @remarks
 * Behavior only — the ghost/placeholder/drop-hint visuals are the consumer's
 * CSS, keyed off `pointer-drag`'s `data-dragging`/`data-grabbed` on the item
 * and this controller's `data-sortable-dragging` on the root. Persistence is
 * the consumer's `reorder` listener (post the new position; a Turbo Stream
 * broadcast makes the board collaborative). The DOM order is the single source
 * of truth: items are read live on every event, so rows appended by Turbo need
 * no rewiring, and a Turbo cache restore reconnects idempotently (`connect()`
 * clears the transient root hook; a drag cannot survive a navigation).
 *
 * **A Turbo morph leaves the user's order standing** as long as the server renders
 * the items in the order they had before the user moved one: that page knows
 * nothing of the move. Any other order is the server's own word and is followed,
 * and so is a page with an item more or less. Each item needs an `id` (or a
 * `data-value`) of its own for that. A server that refuses the move renders the
 * same order as before, so the page has to put it back itself: replace the list
 * without a morph. An item being moved stays held, in its place, through a morph
 * and through a move of the list within the page.
 *
 * Multi-list / kanban, nested DnD, auto-scroll at the edges, and
 * virtualized lists are deliberately out of this single-list scope.
 */
export class SortableController extends Controller<HTMLElement> {
  static override targets = ["list", "item"];
  static override values = {
    orientation: { type: String, default: "vertical" },
    announceGrabbedText: { type: String, default: "" },
    announceMovedText: { type: String, default: "" },
    announceDroppedText: { type: String, default: "" },
    announceCanceledText: { type: String, default: "" },
  };
  static events = ["reorder"] as const;

  declare readonly listTargets: HTMLElement[];
  declare readonly itemTargets: HTMLElement[];
  declare orientationValue: string;
  declare announceGrabbedTextValue: string;
  declare announceMovedTextValue: string;
  declare announceDroppedTextValue: string;
  declare announceCanceledTextValue: string;

  /** The element that lays the items out, whose writing direction a horizontal move follows. */
  readonly #lists = new HeldTarget(this, "list", () => this.listTargets);
  readonly #dragging = new AttributeLease("data-sortable-dragging", this);
  #session: SortSession | null = null;
  /** The order on the page while it is the user's, and nothing else has changed it since. */
  #own: OwnOrder | null = null;
  /** Whether the morph under way renders the order the user's replaced. */
  #rendersBefore = false;
  /** The server's lists whose order has been read; every row of one asks. */
  readonly #read = new WeakSet<Element>();
  /** Tells a move of the element within the page from its departure. */
  readonly #gate = new DetachGate();
  /** Settles the order once a morph has put every item in its place. */
  readonly #morphRender = new MorphRenderWatcher(() => this.#follow(), { acrossMoves: true });
  /** Defers what the arrival and the loss of items ask for to after the mutation batch. */
  readonly #settle = new MicrotaskCoalescer(() => {
    this.#checkOrder();
    this.#dropLostSession();
  });

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  override connect(): void {
    this.#gate.cancel();
    // A drag cannot survive a navigation: drop the hook a Turbo cache snapshot
    // may have preserved mid-drag (idempotent reconnect).
    this.#reflect();
    this.#lists.connect();
    this.#settle.activate();
    this.#settle.schedule();
    this.#morphRender.observe(this.element);
    this.#listeners.add(this.element, "turbo:before-morph-element", this.#onBeforeMorph);
    this.#listeners.add(this.element, "stimeo--pointer-drag:start", this.#onDragStart);
    this.#listeners.add(this.element, "stimeo--pointer-drag:move", this.#onDragMove);
    this.#listeners.add(this.element, "stimeo--pointer-drag:end", this.#onDragEnd);
    this.#listeners.add(this.element, "stimeo--pointer-drag:cancel", this.#onDragCancel);
  }

  override disconnect(): void {
    this.#listeners.dispose();
    this.#morphRender.disconnect();
    this.#settle.cancel();
    this.#gate.disconnected(this, () => {
      this.#session = null;
      this.#own = null;
      this.#rendersBefore = false;
      this.#dragging.return(this.element);
    });
  }

  /** Shows on the element whether an item is being moved. */
  #reflect(): void {
    this.#dragging.write(this.element, this.#session ? "true" : null);
  }

  /** Takes hold of the list when it arrives. */
  listTargetConnected(): void {
    this.#lists.resolve();
  }

  /** Lets go of a list that no longer resolves as the target. */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
  }

  itemTargetConnected(): void {
    this.#settle.schedule();
  }

  /**
   * Ends a session whose item left the item set.
   *
   * The controller's own reorder detaches and reattaches the item inside one
   * mutation batch, so the loss is only real once the batch has settled — the
   * check therefore runs a microtask later and asks whether the item is a target
   * again. Without it a deleted row (a broadcast that drops it from the board)
   * or a morph that strips the item's target attribute would hold the
   * one-at-a-time session for the rest of the page's life, with the root hook
   * stuck on and every later grab refused with no way out.
   */
  itemTargetDisconnected(): void {
    this.#settle.schedule();
  }

  /** Forgets the user's order once something other than the user or a morph has changed it. */
  #checkOrder(): void {
    if (!this.#own || this.#rendersBefore) return;
    if (!isSameOrder(orderOf(this.#items()), this.#own.now)) this.#own = null;
  }

  /**
   * Reads the order a morph is about to render, once, before it has moved an item. Where that
   * is the one the user's replaced, the new rows are put in the user's order first, so that the
   * morph finds every item in its place: the focus in it, its grab and its scroll position stay.
   */
  readonly #onBeforeMorph = (event: Event): void => {
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    if (!this.#own || this.#rendersBefore || !newElement || DetachGate.isDetached(this)) return;
    const target = event.target as HTMLElement;
    const item = targetSelector(this.identifier, "item");
    const isRow = target.matches(item);
    // The morph of a list's content alone, a Stream's `update`, starts with its first row.
    const next = isRow ? newElement.parentElement : newElement;
    if (!next || this.#read.has(next)) return;
    const rows = Array.from(next.children).filter((child) => child.matches(item));
    if (rows.length === 0) return;

    const items = this.#items();
    const isList = target === items[0]?.parentElement;
    // An element the morph has just made for a list, whose rows tell which list it is.
    if (!isList && !isRow) return;
    this.#read.add(next);
    // Another list's, or some of the rows, each on its own: whether any went shows afterwards.
    if (!isList && (rows.length < items.length || !items.includes(target))) return;
    if (!isSameOrder(orderOf(rows), this.#own.before)) {
      this.#own = null;
      return;
    }
    this.#rendersBefore = true;
    this.#morphRender.schedule();
    if (isList) this.#prepare(next, rows, items);
  };

  /** Puts the new `rows` where the page has the `items` they stand for. */
  #prepare(next: Element, rows: Element[], items: HTMLElement[]): void {
    const present: Node[] = Array.from(items[0]?.parentElement?.childNodes ?? []);
    const newRows = new Set<Node>(rows);
    const others = Array.from(next.childNodes).filter((node) => !newRows.has(node));
    // With something else added or gone beside the items, only the morph can tell their places.
    if (present.length !== rows.length + others.length) return;
    const byName = new Map(rows.map((row) => [nameOf(row), row]));
    const placed = new Set<Node>(items);
    const inPlace = present.map((node) =>
      placed.has(node) ? byName.get(nameOf(node as Element)) : others.shift(),
    );
    next.append(...inPlace.filter((node) => node !== undefined));
  }

  /** Puts the user's order back where a morph has left the one it replaced. */
  #follow(): void {
    this.#reflect();
    if (!this.#rendersBefore) return;
    this.#rendersBefore = false;
    const items = this.#items();
    const now = this.#own?.now ?? [];
    const places = new Map(items.map((item, place) => [nameOf(item), place]));
    const wanted = now.map((name) => places.get(name)).filter((place) => place !== undefined);
    // The morph has changed the rows after all, which is for the check of the order to answer.
    if (wanted.length < items.length) return;

    const { activeElement } = document;
    const settled = inOrder(wanted);
    wanted.reduceRight<HTMLElement | undefined>((ahead, place) => {
      const item = items[place] as HTMLElement;
      if (settled.has(place)) return item;
      if (ahead) ahead.before(item);
      else items.at(-1)?.after(item);
      return item;
    }, undefined);
    // A redraw is no move of the user's, who can have scrolled away from the row since.
    if (this.element.contains(activeElement)) {
      (activeElement as HTMLElement).focus({ preventScroll: true });
    }
  }

  #dropLostSession(): void {
    const session = this.#session;
    if (!session) return;
    const items = this.#items();
    if (items.includes(session.item)) return;
    this.#session = null;
    this.#reflect();
    // An element that is still in the document (a morph took only its target
    // attribute) goes back where it was picked up. Nothing is announced either
    // way: the row is no longer one of the items, so there is no position to
    // read out — what matters is that the next grab is not refused.
    if (session.item.isConnected) this.#restore(session, items, { preventScroll: true });
  }

  /** Picks the item up: remembers its neighbours and announces the grab. */
  readonly #onDragStart = (event: Event): void => {
    // One reorder at a time: a start from another item (each item has its own
    // pointer-drag instance) must not clobber the live session — its pickup
    // slot and cancel restore would be lost.
    if (this.#session) return;
    const items = this.#items();
    const item = this.#itemFor(event.target, items);
    if (!item) return;
    const index = items.indexOf(item);
    this.#session = {
      item,
      anchor: items[index + 1] ?? null,
      predecessor: items[index - 1] ?? null,
      lastPrimary: 0,
    };
    this.#reflect();
    this.#announce("grabbed", item);
  };

  readonly #onDragMove = (event: Event): void => {
    const session = this.#session;
    if (!session) return;
    const items = this.#items();
    if (this.#itemFor(event.target, items) !== session.item) return;

    const detail = (event as CustomEvent<Record<string, number | string>>).detail;
    if (detail.pointerType === "keyboard") {
      this.#stepFromKeyboard(session, detail, items);
    } else {
      this.#followPointer(session, detail, items);
    }
  };

  /** Drops the item: announces, then reports `reorder` if the position changed. */
  readonly #onDragEnd = (event: Event): void => {
    const session = this.#session;
    if (!session) return;
    const items = this.#items();
    if (this.#itemFor(event.target, items) !== session.item) return;
    this.#session = null;
    this.#reflect();
    this.#announce("dropped", session.item);
    const to = items.indexOf(session.item);
    const from = this.#pickupSlot(session, items) ?? to;
    if (to !== from) {
      this.dispatch("reorder", { detail: { item: session.item, from, to } });
    }
  };

  /** Restores the pickup position (Escape / OS `pointercancel`). */
  readonly #onDragCancel = (event: Event): void => {
    const session = this.#session;
    if (!session) return;
    const items = this.#items();
    if (this.#itemFor(event.target, items) !== session.item) return;
    this.#session = null;
    this.#reflect();
    this.#restore(session, items);
    this.#announce("canceled", session.item);
  };

  /**
   * The slot the item was picked up from, read back through the neighbours it
   * had then — `null` when neither survives and the item itself is gone.
   *
   * The anchor is the item that followed it, so restoring means "before that one
   * again". When the anchor was deleted mid-drag the predecessor answers the
   * same question from the other side. With both gone the item's current slot is
   * the honest answer: nothing is known to have moved, so no reorder is reported
   * and a cancel leaves the item where it is.
   */
  #pickupSlot(session: SortSession, items: HTMLElement[]): number | null {
    const others = items.filter((candidate) => candidate !== session.item);
    if (session.anchor) {
      const at = others.indexOf(session.anchor);
      if (at !== -1) return at;
    }
    if (session.predecessor) {
      const at = others.indexOf(session.predecessor);
      if (at !== -1) return at + 1;
    }
    const here = items.indexOf(session.item);
    return here === -1 ? null : here;
  }

  /** Puts the item back where it was picked up from. */
  #restore(session: SortSession, items: HTMLElement[], focus?: FocusOptions): void {
    const slot = this.#pickupSlot(session, items);
    if (slot === null) return;
    this.#insertAt(
      session.item,
      items.filter((candidate) => candidate !== session.item),
      slot,
      focus,
    );
  }

  /**
   * Keyboard stepping: `pointer-drag` reports *cumulative* synthetic deltas, so
   * the difference from the last consumed value is one arrow press — its sign is
   * the direction. Cross-axis arrows never change the primary delta (no move).
   *
   * The sign is physical (`ArrowRight` is always `+dx`), so a right-to-left row
   * has to invert it: there, moving the item rightward means moving it *earlier*
   * in the DOM. Skipping this would also split the two halves of one keypress —
   * `roving` already moves focus logically, so the same arrow would send the
   * focus and the grabbed item opposite ways.
   */
  #stepFromKeyboard(
    session: SortSession,
    detail: Record<string, number | string>,
    items: HTMLElement[],
  ): void {
    const primary = Number(this.#isVertical ? detail.dy : detail.dx) || 0;
    const delta = primary - session.lastPrimary;
    session.lastPrimary = primary;
    if (delta === 0) return;

    const index = items.indexOf(session.item);
    const step = (delta > 0 ? 1 : -1) * (this.#isReversed ? -1 : 1);
    const next = Math.max(0, Math.min(index + step, items.length - 1));
    if (next === index) return;
    this.#insertAt(
      session.item,
      items.filter((candidate) => candidate !== session.item),
      next,
    );
    this.#announce("moved", session.item);
  }

  /**
   * Pointer following: the item moves to the slot whose siblings' midpoints the
   * pointer has passed (per `orientation`).
   *
   * Only siblings that occupy space take part. A row with no layout box — a
   * filtered-out item, a `display: none` ancestor, a collapsed `<details>` — is
   * reported with an empty rect at the document origin, and its midpoint of `0`
   * sits below every pointer position: counted, it would read as passed on the
   * very first move and send the item across a slot the pointer never crossed.
   * With no laid-out sibling at all there is nothing to compare against and the
   * move is skipped entirely.
   */
  #followPointer(
    session: SortSession,
    detail: Record<string, number | string>,
    items: HTMLElement[],
  ): void {
    const pointer = Number(this.#isVertical ? detail.y : detail.x) || 0;
    const vertical = this.#isVertical;
    // `target` counts the siblings that precede the pointer *in DOM order*, and
    // the two agree only while DOM order runs the same way as the coordinate. In
    // a right-to-left row it runs the other way, so the comparison flips;
    // leaving it physical would mix two orderings into one number and drop the
    // item at a slot the pointer never crossed. Resolved once: it cannot change
    // mid-loop, and reading it per sibling would re-run `getComputedStyle` on
    // every pointermove.
    const reversed = this.#isReversed;
    const here = items.indexOf(session.item);
    const laidOut: HTMLElement[] = [];
    let target = 0;
    // `current` is the item's own slot in that same laid-out space: the number
    // of laid-out siblings that come before it in DOM order.
    let current = 0;
    items.forEach((item, index) => {
      if (item === session.item) return;
      const rect = item.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      if (index < here) current += 1;
      laidOut.push(item);
      const midpoint = vertical ? rect.top + rect.height / 2 : rect.left + rect.width / 2;
      if (reversed ? pointer < midpoint : pointer > midpoint) target += 1;
    });
    if (laidOut.length === 0 || target === current) return;

    this.#insertAt(session.item, laidOut, target);
    this.#announce("moved", session.item);
  }

  /**
   * Reinserts `item` at `index` among `scope`, relative to the sibling already
   * standing there.
   *
   * The reorder is defined against the items, not against a container: the
   * neighbour's own parent is where the item belongs. A `list` target that is
   * not the items' parent — or none at all, which the markup contract allows —
   * therefore still lands the move in the right place instead of throwing, and
   * the last slot is *after the last item* rather than after whatever else the
   * container holds (a live region, a footer), which would put the row outside
   * the reading order the list publishes.
   *
   * @param focus - How focus goes back to the item. A move of the user's brings it into view.
   */
  #insertAt(
    item: HTMLElement,
    scope: HTMLElement[],
    index: number,
    focus: FocusOptions = {},
  ): void {
    const clamped = Math.max(0, Math.min(index, scope.length));
    const ahead = scope[clamped] ?? null;
    const behind = ahead ? null : (scope[scope.length - 1] ?? null);
    const neighbour = ahead ?? behind;
    if (!neighbour) return;
    const parent = neighbour.parentNode;
    if (!parent) return;
    // Real browsers drop focus when the focused node is re-inserted (the move
    // is a remove+insert), which would strand the keyboard grab after one
    // arrow press — restore it so focus rides the moved item.
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && item.contains(active);
    const order = orderOf(this.#items());
    const before = isSameOrder(order, this.#own?.now) ? this.#own?.before : order;
    parent.insertBefore(item, ahead ?? neighbour.nextSibling);
    this.#own = { before: before ?? null, now: orderOf(this.#items()) };
    if (!hadFocus) return;
    // WebKit keeps in place what is on screen as the next layout finds that the item has left
    // it, and that undoes a scroll `focus()` made before it. So the layout comes first.
    item.getBoundingClientRect();
    active.focus(focus);
  }

  /**
   * Hands one step to the page's shared announcer.
   *
   * The library carries no live region and no English copy: the wording is the
   * consumer's, written into `announceGrabbedText` / `announceMovedText` /
   * `announceDroppedText` / `announceCanceledText` with `{name}` / `{position}` /
   * `{total}` placeholders, and an unset one announces nothing.
   *
   * Only transitions reach here — the pickup, a step that actually changed the
   * landing slot, and the single end of the session — so a pointer crossing the
   * same slot twice or an arrow clamped at an end stays silent.
   *
   * @stimeoRuntimeOnly The texts word the steps of one reorder, spoken as they happen.
   */
  #announce(key: AnnounceKey, item: HTMLElement): void {
    const template = this.#announceTemplate(key);
    if (template.length === 0) return;
    const items = this.#items();
    announce(
      fillTemplate(template, {
        name: this.#nameOf(item),
        position: items.indexOf(item) + 1,
        total: items.length,
      }),
    );
  }

  /** The consumer's wording for one step, or `""` when they authored none. */
  #announceTemplate(key: AnnounceKey): string {
    switch (key) {
      case "grabbed":
        return this.announceGrabbedTextValue;
      case "moved":
        return this.announceMovedTextValue;
      case "dropped":
        return this.announceDroppedTextValue;
      case "canceled":
        return this.announceCanceledTextValue;
    }
  }

  /** The announced item name: the authored override, else its collapsed text. */
  #nameOf(item: HTMLElement): string {
    const authored = item.getAttribute(`data-${this.identifier}-name`);
    if (authored) return authored;
    return (item.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  /**
   * Resolves the sortable item owning a bubbled `pointer-drag` event.
   *
   * `pointer-drag` dispatches on its own element, and the markup contract puts
   * one on each item, so the owner is the item that **is** the target. Matching
   * an ancestor instead would make a card's own inner draggable — a knob, a
   * split pane, anything the primitive is composed into — drive the card.
   */
  #itemFor(target: EventTarget | null, items: HTMLElement[]): HTMLElement | null {
    if (!target) return null;
    return items.find((item) => item === target) ?? null;
  }

  /** The items in live DOM order (targets re-query the DOM on every access). */
  #items(): HTMLElement[] {
    return this.itemTargets;
  }

  get #isVertical(): boolean {
    return this.orientationValue !== "horizontal";
  }

  /**
   * Whether DOM order runs opposite to the primary coordinate — true only for a
   * horizontal row under `dir="rtl"`, where the first item sits at the largest
   * `x`. Both drag paths reach this controller in physical terms (`pointer-drag`
   * documents its deltas as physical and hands RTL to its consumer, which is
   * this controller), so both have to be mapped back onto DOM order here.
   *
   * Read from the list, the element that lays the items out — never from the
   * dragged item, which may carry its own `dir`. The list inherits the computed
   * direction, so authoring `dir` on the root works too. A vertical list is
   * unaffected: writing direction does not mirror the block axis.
   */
  get #isReversed(): boolean {
    return !this.#isVertical && isRtl(this.#lists.resolve() ?? this.element);
  }
}
