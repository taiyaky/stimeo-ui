import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { isAriaDisabled } from "../utils/aria_disabled";
import { hasModifierChord, isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { ClickVerdicts } from "../utils/click_verdicts";
import { DetachGate } from "../utils/detach_gate";
import { isHandedOver } from "../utils/element_morphs";
import { claimsWhileFocusWithin, EscapeLayer } from "../utils/escape_layer";
import { ownerOf, ownersOf } from "../utils/event_owner";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { SafeTimeout } from "../utils/safe_timeout";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { StylePropertyLease } from "../utils/style_property_lease";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless, accessible **context menu** behavior.
 *
 * Markup contract (identifier: `stimeo--context-menu`):
 *   <div data-controller="stimeo--context-menu">
 *     <div data-stimeo--context-menu-target="region" tabindex="0"
 *          role="group" aria-label="Files"
 *          aria-keyshortcuts="Shift+F10" aria-controls="ctx"
 *          data-action="contextmenu->stimeo--context-menu#open
 *                       keydown->stimeo--context-menu#onRegionKeydown">…</div>
 *     <ul id="ctx" role="menu" data-stimeo--context-menu-target="menu" hidden>
 *       <li role="none">
 *         <button role="menuitem" tabindex="-1"
 *                 data-stimeo--context-menu-target="item"
 *                 data-action="click->stimeo--context-menu#activate
 *                              keydown->stimeo--context-menu#onItemKeydown">…</button>
 *       </li>
 *     </ul>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Menu** pattern. The trigger is a `contextmenu`
 * event or the `Shift+F10` / `ContextMenu` key rather than a button click, the
 * menu is shown at the pointer coordinate, open state is exposed as `data-state`
 * rather than `aria-expanded`, and each item carries its own `data-action`
 * bindings.
 *
 * @remarks
 * Behavior only — the controller reflects the click coordinate as the CSS custom
 * properties `--stimeo--context-menu-x` / `--stimeo--context-menu-y` on the menu
 * so the consumer's CSS can place it (works standalone, no positioning module
 * required). Viewport-edge flip/shift is delegated to the opt-in
 * `stimeo-ui/positioning` module, which this controller never imports.
 *
 * The region's role and name are the author's: a `role="group"` with
 * `aria-label`, or an element that has a role of its own (a table row, a list
 * item, a button), chosen to match what the region holds. The controller writes
 * no role. The author also points `aria-controls` at the menu and advertises the
 * opening key with `aria-keyshortcuts="Shift+F10"`. The region carries no
 * `aria-haspopup`, whatever its role. On a role that supports it, such as a
 * button, the attribute conveys what ARIA 1.2's note says its visual
 * counterparts, such as a downward-pointing triangle, signal: that activating
 * the control (a click, `Enter`) displays a popup. This menu opens on a
 * `contextmenu` event or the `Shift+F10` / `ContextMenu` key instead, so the
 * attribute would point to the wrong gesture. On a role that does not, such as
 * `generic`, `group`, `row` or `listitem`, it would be a global use of the
 * attribute, which ARIA 1.2 deprecates.
 *
 * Open state is exposed on the region as `data-state` (`open`/`closed`) — a CSS
 * hook, not an ARIA one. `aria-expanded` is deliberately *not* set on the region:
 * the role is the author's, and ARIA 1.2 lists neither `generic` nor `group`
 * among the roles that support that state. Assistive tech perceives the open
 * state when focus moves into the `role="menu"`.
 *
 * Behavior provided:
 * - `contextmenu` on the region suppresses the browser menu and opens this one at
 *   the pointer; `Shift+F10` / `ContextMenu` opens it at the region's center.
 * - On open, focus moves to the first item; the region's `data-state` syncs.
 * - Roving focus inside the menu: `ArrowUp`/`ArrowDown` (wrapping), `Home`/`End`.
 * - Activating an enabled item (click / native `Enter`/`Space` on the button)
 *   closes the menu and restores focus to the region. An item that is `hidden`,
 *   natively `disabled`, or `aria-disabled="true"` itself or through an ancestor
 *   is not activated on any path, and a click on an `aria-disabled` one is also
 *   stopped, in a capture listener on the controller element, before the click
 *   handlers inside that element run. Items can nest, and an event is
 *   refused when any item holding its target refuses. A click is judged once, in
 *   that capture pass, so a consumer handler that disables the item while the
 *   click runs does not take back the activation. The verdict holds only for an
 *   item that held the click's target when it was taken: an item it was not taken
 *   for — a handler moved the target into another one — is judged when
 *   {@link activate} runs, as is any other event.
 * - `Escape` closes and restores focus to the region. While open the menu is a
 *   layer on the shared `EscapeLayer` stack; it claims a press only while
 *   focus is inside the controller or fell to the body, so one keypress closes
 *   exactly one layer. `Tab` lets the browser move focus first, then closes on
 *   the next task. An outside click or context-menu invocation closes without
 *   stealing focus from its destination.
 * - A region or a menu that takes over — in one task, or after an earlier one
 *   leaves in a later task — carries the open state, and the menu that takes over
 *   an open one is placed where it was opened; focus stays where the swap left it.
 *   Actions reconcile the first menu before acting. Between menus, the open state,
 *   position and Escape dismissal are still available.
 *   One that stops resolving as the target gets back the `data-state`, or the `hidden` and
 *   the coordinate, it carried before this controller wrote on it.
 * - A Turbo morph leaves an identified menu open where it is, and focus in it, while the server
 *   renders the `hidden` it rendered before. A morph that brings another `hidden` decides the
 *   state, silently. Focus inside a menu it closes moves to the region. A menu keeps its identity
 *   through matching authored `id` or `data-value` keys. All keys present must match. With neither
 *   key, each morph starts it closed. The state stays with an element that moves within the page or
 *   is carried to the next one (`data-turbo-permanent`). Any other connection starts closed.
 * - Each move of the open state is reported: `stimeo--context-menu:open` and
 *   `stimeo--context-menu:close` dispatch `{ reason: StateReason }`, after the
 *   state attributes are written. Both are informational, so neither is
 *   cancelable. A call that leaves the state where it already was, the
 *   normalization in {@link connect}, a region or a menu that takes over, a state
 *   a morph brought, and {@link disconnect} are all silent.
 *
 * Roving focus skips `hidden` and natively `disabled` items. An item that
 * `aria-disabled="true"` reaches, on the item or an ancestor, stays reachable by
 * arrow keys — APG marks that attribute precisely for controls that must remain
 * discoverable — while its activation is suppressed, so it announces itself and
 * does nothing.
 */
export class ContextMenuController extends Controller<HTMLElement> {
  static override targets = ["region", "menu", "item"];
  static actions = ["activate", "onItemKeydown", "onRegionKeydown", "open"] as const;
  static events = ["close", "open"] as const;

  declare readonly regionTargets: HTMLElement[];
  declare readonly menuTargets: HTMLElement[];
  declare readonly itemTargets: HTMLButtonElement[];

  readonly #timers = new SafeTimeout();

  /** Escape-stack membership while open; the shared resolver dismisses via it. */
  readonly #escapeLayer = new EscapeLayer();
  /** Borrows `hidden` on the menu, to give back when an element stops being the menu. */
  readonly #hidden = new SurfaceLease(this, (menu) => retreatFocus(menu, this.#regions.current));
  /** Borrow the custom properties that carry the coordinate the menu was opened at. */
  readonly #x = new StylePropertyLease("--stimeo--context-menu-x", this);
  readonly #y = new StylePropertyLease("--stimeo--context-menu-y", this);
  /** Borrows `data-state` on the region, for the same return. */
  readonly #regionState = new AttributeLease<HTMLElement>("data-state", this);
  /** The menu that shows the open state, and the earlier ones not given back yet. */
  readonly #menus = new HeldTarget(
    this,
    "menu",
    () => this.menuTargets,
    (menu) => {
      // Its own `hidden` can hide a departing menu, so the state is read first.
      if (menu === this.#menus.current) this.#readMenu(menu);
      this.#hidden.return(menu);
      this.#x.return(menu);
      this.#y.return(menu);
    },
  );
  /** The region that shows the open state, and the earlier ones not given back yet. */
  readonly #regions = new HeldTarget(
    this,
    "region",
    () => this.regionTargets,
    (region) => this.#regionState.return(region),
  );
  /** The open state and position kept while there is no menu. */
  #openState = false;
  #position: readonly [x: string, y: string] = ["", ""];

  /** Whether `connect()` has run for this connection; target callbacks arrive outside it too. */
  #connected = false;

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /** The activation verdict the capture pass took for a click, with the items it judged. */
  readonly #clickVerdicts = new ClickVerdicts();

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();
  /** Tells an element that moves, whose state goes on, from one that leaves. */
  readonly #gate = new DetachGate();
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());

  /**
   * Starts closed, with focus moved out of a menu the page shows, or as it was where the element
   * only moved, and registers delegated activation and outside-pointer listeners.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    const menu = this.#menus.current;
    this.#gate.cancel();
    this.#menus.connect();
    this.#regions.connect();
    this.#connected = true;
    if (moved) {
      if (this.#menus.current !== menu) this.#carry(this.#openState);
      this.#settle();
    } else {
      this.#vacate();
      this.#closeMenu("api");
    }
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#morphs.observe(this.element);
    this.#listeners.add(this.element, "click", this.#onItemClickCapture, { capture: true });
    this.#listeners.add(document, "click", this.#onOutsidePointer, { capture: true });
    this.#listeners.add(document, "contextmenu", this.#onOutsidePointer, { capture: true });
    this.#reporting = true;
  }

  /**
   * Releases the listeners, and the stack membership and a pending Tab-close task once the
   * element turns out not to be moving.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#reporting = false;
    this.#listeners.dispose();
    this.#morphs.disconnect();
    this.#gate.disconnected(this, () => {
      this.#timers.clearAll();
      this.#escapeLayer.deactivate();
    });
  }

  /** Brings a region that arrives after connect to the open state. */
  regionTargetConnected(): void {
    if (this.#connected) this.#reflectRegion();
  }

  /**
   * Gives a region that no longer resolves as one its own `data-state` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and
   * brings the region that stays to the open state.
   */
  regionTargetDisconnected(region: HTMLElement): void {
    this.#regions.depart(region);
    if (this.#connected) this.#reflectRegion();
  }

  /** Applies the open state to a menu that arrives after connect in front of the others. */
  menuTargetConnected(): void {
    this.#adoptMenu();
  }

  /**
   * Gives a menu that no longer resolves as the target its own `hidden` and coordinate back —
   * after `disconnect()` too, since dropping the identifier leaves the element on the page — and
   * applies the open state to the menu left.
   */
  menuTargetDisconnected(menu: HTMLElement): void {
    this.#menus.depart(menu);
    this.#adoptMenu();
  }

  /**
   * Opens at a mouse event's coordinate, an explicit element's center, or the
   * region's center with no argument. Opening focuses the new menu in all paths.
   * An explicit element may be an anchor outside the controller.
   */
  open(input?: Event | HTMLElement): void {
    const source = actionSource(input);
    source.event?.preventDefault();
    if (source.event instanceof MouseEvent) {
      this.#openAt(source.event.clientX, source.event.clientY, source.reason);
      return;
    }
    const anchor = source.host ?? this.#resolveRegion();
    const rect = anchor?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };
    this.#openAt(rect.left + rect.width / 2, rect.top + rect.height / 2, source.reason);
  }

  /** Keyboard entry on the region: `Shift+F10` / `ContextMenu` open at center. */
  onRegionKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key (a grabbed drag handle, a
    // nested menu) must not ALSO act on it — composition depends on this yield.
    if (event.defaultPrevented) return;
    const isContextKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (!isContextKey) return;
    event.preventDefault();
    const region = this.#resolveRegion();
    const rect = region?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };
    this.#openAt(rect.left + rect.width / 2, rect.top + rect.height / 2, stateReasonFor(event));
  }

  /** Roving focus and closing keys inside the menu. */
  onItemKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key (a grabbed drag handle, a
    // nested menu) must not ALSO act on it — composition depends on this yield.
    if (event.defaultPrevented) return;
    if (isReservedArrowChord(event)) return;
    if ((event.key === "Home" || event.key === "End") && hasModifierChord(event)) return;
    const items = this.#navigableItems;
    const currentIndex = items.indexOf(event.currentTarget as HTMLButtonElement);

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (items.length > 0) {
          const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
          items[nextIndex]?.focus();
        }
        break;
      case "ArrowUp":
        event.preventDefault();
        if (items.length > 0) {
          const previousIndex = currentIndex < 0 ? items.length - 1 : currentIndex - 1;
          items[(previousIndex + items.length) % items.length]?.focus();
        }
        break;
      case "Home":
        event.preventDefault();
        items[0]?.focus();
        break;
      case "End":
        event.preventDefault();
        items[items.length - 1]?.focus();
        break;
      case "Tab":
        // Closing synchronously removes the focused item before the browser's
        // default Tab action, which can restart traversal at the document head.
        this.#timers.clearAll();
        if (this.#connected) this.#timers.set(() => this.#closeMenu("focus"), 0);
        break;
      default:
        break;
    }
  }

  /**
   * Closes after an item is activated and restores focus to the region. An event
   * whose target lies in an item that is `hidden`, natively `disabled`, or
   * `aria-disabled="true"` itself or through an ancestor does nothing: the menu
   * stays open, nothing is dispatched and focus stays where it is. Every item
   * holding the target counts, so an item nested in another one refuses for both,
   * wherever the action is bound. A click is judged as its capture pass found the
   * items, before the handlers inside the controller element ran, when the
   * item this resolves was among them; an item that was not, and any other event, is
   * judged when this runs.
   * An event that resolves to no item, and a call with no event, always close.
   */
  activate(event?: Event): void {
    const item = ownerOf(this.itemTargets, event?.target);
    if (item !== null && this.#refuses(item, event)) return;
    this.#closeAndRestore("select");
  }

  /**
   * Whether the activation `event` asks of `item` is refused: the verdict the capture
   * pass took for the click when `item` was among the items holding its target,
   * otherwise whether any item holding the event's target refuses activation now.
   */
  #refuses(item: HTMLButtonElement, event: Event | undefined): boolean {
    const recorded = this.#clickVerdicts.for(event, item);
    if (recorded !== undefined) return recorded;
    return ownersOf(this.itemTargets, event?.target).some((owner) =>
      this.#isActivationDisabled(owner),
    );
  }

  /** Opens the menu at viewport coordinates `(x, y)` and focuses the first item. */
  #openAt(x: number, y: number, reason: StateReason): void {
    this.#timers.clearAll();
    this.#adoptMenu();
    const was = this.#isOpen;
    // Whatever left it open, the state is now the current menu's, or the next one's to come.
    this.#menus.renew();
    this.#openState = true;
    this.#position = [`${x}px`, `${y}px`];
    this.#syncEscapeLayer();
    this.#reflect();
    if (!was && this.#reporting) this.dispatch("open", { detail: { reason }, cancelable: false });
    // A subscriber may close it again from the handler above; focusing then puts
    // the caret on an item nobody can see. It may turn the controller off as well.
    this.#adoptMenu();
    if (!this.#connected || !this.#menus.current || !this.#isOpen) return;
    this.#navigableItems[0]?.focus();
  }

  /** Hides the menu, reflects the collapsed state on the region, and reports a move. */
  #closeMenu(reason: StateReason): void {
    this.#adoptMenu();
    dismissWithin([this.#menus.current]);
    const was = this.#isOpen;
    this.#timers.clearAll();
    this.#openState = false;
    this.#syncEscapeLayer();
    this.#reflect();
    if (was && this.#reporting) this.dispatch("close", { detail: { reason }, cancelable: false });
  }

  /** Holds a place on the Escape stack exactly while open. */
  #syncEscapeLayer(): void {
    // A menu shown after the controller was turned off holds nothing: no Escape would end it.
    if (!this.#openState || !this.#connected) {
      this.#escapeLayer.deactivate();
      return;
    }
    this.#escapeLayer.activate(document, {
      onDismiss: () => this.#closeAndRestore("escape"),
      claims: claimsWhileFocusWithin(this.element),
      regions: () => [this.element],
    });
  }

  /** Closes the modals open inside the current menu and moves focus out, before it is hidden. */
  #vacate(): void {
    const menu = this.#menus.current;
    if (menu) retreatFocus(menu, this.#regions.current);
  }

  /**
   * Shows the state again after a morph or a move. Another `hidden` of the server's on the menu
   * is the state from then on, taken over silently. A menu that has become another item's in
   * place starts closed, whatever the server renders.
   */
  #settle(): void {
    this.#adoptMenu();
    const menu = this.#menus.current;
    const isOther = menu !== null && this.#hidden.isOther(menu);
    if (!menu || !(isOther || this.#hidden.displaced(menu))) return;
    this.#openState = !menu.hidden && !isOther;
    // A listener of a modal closed there can open the menu again.
    if (!this.#openState) this.#vacate();
    this.#syncEscapeLayer();
    this.#reflect();
  }

  /**
   * Transfers the open state and coordinates before an action or observer callback, without
   * moving focus or emitting events. The state stays available when no menu is present.
   */
  #adoptMenu(): void {
    if (!this.#connected) return;
    const current = this.#menus.current;
    if (current) this.#readMenu(current);
    if (this.#menus.take() || this.#menus.isOther) this.#carry(this.#openState);
    else {
      if (!this.#openState) this.#escapeLayer.deactivate();
      this.#reflectRegion();
    }
  }

  /** Shows `open` on the menu that has just become current, or starts another item's closed. */
  #carry(open: boolean): void {
    this.#openState = open && !this.#menus.isOther;
    // A closed state is no item's: the menu has started over, and does so once.
    if (!this.#openState) this.#menus.renew();
    dismissWithin([...this.#menus.earlier, this.#openState ? null : this.#menus.current]);
    if (!this.#openState) this.#escapeLayer.deactivate();
    this.#reflect();
  }

  /** Takes the open state and the position off `menu`, which carries them. */
  #readMenu(menu: HTMLElement): void {
    this.#openState = this.#isOpen;
    this.#position = [
      menu.style.getPropertyValue("--stimeo--context-menu-x"),
      menu.style.getPropertyValue("--stimeo--context-menu-y"),
    ];
  }

  /**
   * Shows the current menu at the coordinate of the most recent opening while open, hides an
   * earlier one still held, and writes the state onto the region.
   */
  #reflect(): void {
    this.#menus.each((menu, isCurrent) => {
      const open = isCurrent && this.#openState;
      if (open) {
        this.#x.write(menu, this.#position[0]);
        this.#y.write(menu, this.#position[1]);
      }
      this.#hidden.write(menu, open ? null : "");
    });
    this.#reflectRegion();
  }

  /** Writes the open state onto the region that is first, and onto earlier ones. */
  #reflectRegion(): void {
    this.#regions.take();
    const state = this.#isOpen ? "open" : "closed";
    this.#regions.each((region) => this.#regionState.write(region, state));
  }

  /** The region the menu belongs to, resolved now. */
  #resolveRegion(): HTMLElement | null {
    return this.#regions.resolve();
  }

  /** Closes the menu and returns focus to the region (Escape / activation). */
  #closeAndRestore(reason: StateReason): void {
    this.#closeMenu(reason);
    this.#resolveRegion()?.focus();
  }

  /**
   * Closes when a click or context-menu invocation lands outside this instance.
   * Both subscriptions observe in the capture phase, so the target is judged
   * against the tree the user actually pressed even when a consumer handler
   * detaches it, and application code that stops bubbling cannot leave the menu
   * open.
   */
  readonly #onOutsidePointer = (event: MouseEvent): void => {
    if (this.#isOpen && !this.element.contains(event.target as Node)) this.#closeMenu("outside");
  };

  /**
   * Judges each click on an item before the handlers inside the controller
   * element run: records whether any item holding the target refuses activation, with
   * all of those items, so {@link activate} acts on this one verdict for any of them,
   * and stops a click that `aria-disabled` reaches — an item's own state or an
   * ancestor's — so the command cannot reach those handlers. Every item that holds the
   * target counts, so an `aria-disabled` item nested in an enabled one stops the click
   * too. Native Enter/Space activation also synthesizes a click and is blocked here.
   */
  readonly #onItemClickCapture = (event: MouseEvent): void => {
    const items = ownersOf(this.itemTargets, event.target);
    this.#clickVerdicts.record(
      event,
      items,
      items.some((item) => this.#isActivationDisabled(item)),
    );
    if (!items.some((item) => isAriaDisabled(item))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /** Menu items eligible for roving focus (excludes hidden / natively disabled). */
  get #navigableItems(): HTMLButtonElement[] {
    return this.itemTargets.filter((item) => this.#isNavigable(item));
  }

  /**
   * An item can take roving focus unless it is `hidden` or a natively `disabled`
   * form control. CSS-only visibility is not detectable here and is the
   * consumer's responsibility.
   *
   * **`aria-disabled="true"` stays reachable**, on the item or an ancestor. APG
   * separates the two attributes by intent: `disabled` is for controls whose
   * existence can be inferred from a neighbour (a greyed Next next to a Prev), while
   * `aria-disabled` marks a control that must stay *discoverable* — and it names
   * menu items as the example. Skipping it would hide the command's existence from a
   * keyboard user entirely. Activation is suppressed separately, so the item
   * announces itself and does nothing.
   */
  #isNavigable(item: HTMLButtonElement): boolean {
    if (item.hasAttribute("hidden")) return false;
    return !item.disabled;
  }

  /**
   * Whether an item refuses activation: one roving focus skips (`hidden`, natively
   * `disabled`), or one that `aria-disabled="true"` reaches.
   */
  #isActivationDisabled(item: HTMLButtonElement): boolean {
    return !this.#isNavigable(item) || isAriaDisabled(item);
  }

  /**
   * The current menu's visibility, or the open state while there is none, while another
   * component of the kind has it, and while a morph has put a `hidden` of the server's there
   * that {@link #settle} has yet to answer.
   */
  get #isOpen(): boolean {
    const menu = this.#menus.current;
    return menu && !this.#hidden.displaced(menu) && !isHandedOver(this, menu)
      ? !menu.hidden
      : this.#openState;
  }
}
