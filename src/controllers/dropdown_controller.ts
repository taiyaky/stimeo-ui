import { Controller } from "@hotwired/stimulus";
import { ensureId } from "../utils/aria_ids";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { isHandedOver } from "../utils/element_morphs";
import { claimsWhileFocusWithin, EscapeLayer } from "../utils/escape_layer";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless, accessible dropdown menu behavior.
 *
 * Markup contract (identifier: `stimeo--dropdown`):
 *   <div data-controller="stimeo--dropdown">
 *     <button data-stimeo--dropdown-target="trigger"
 *             data-action="click->stimeo--dropdown#toggle">Menu</button>
 *     <div data-stimeo--dropdown-target="menu">...</div>
 *   </div>
 *
 * This is a **disclosure** pattern (WAI-ARIA APG): a button toggles the
 * visibility of an adjacent region. It is intentionally *not* a full APG
 * "menu" widget — there is no roving-tabindex arrow-key navigation.
 *
 * @remarks
 * The library owns behavior only (ARIA state, keyboard, focus, outside-click).
 * Visual styling is left entirely to the consumer's CSS.
 *
 * Behavior provided:
 * - The trigger is associated with the menu through `aria-controls`.
 * - Click the trigger to toggle the menu (`aria-expanded` + `hidden` reflect state).
 * - `Escape` closes the menu and returns focus to the trigger. While open the
 *   menu is a layer on the shared `EscapeLayer` stack; it claims a press
 *   only while focus is inside the controller or fell to the body (a click on
 *   non-focusable menu content), so a press aimed at another layer never closes
 *   the menu or steals focus, and one keypress closes exactly one layer.
 * - A click outside the controller element closes the menu.
 * - A trigger or a menu that takes over — in one task, or after an earlier one leaves
 *   in a later task — carries the open state, and an `aria-controls` this controller
 *   supplied names the menu that is first. An action applies the retained state to
 *   the new first menu before acting. With no menu, the state and Escape dismissal
 *   remain available. Departing targets get their authored attributes back.
 * - A Turbo morph leaves an identified menu open, and focus in it, while the server renders the
 *   `hidden` it rendered before. A morph that brings another `hidden` decides the state, silently.
 *   Focus inside a menu it closes moves to the trigger. A menu retains state only while an authored
 *   `id` or `data-value` identifies it and every present key stays unchanged. With no such key it
 *   starts closed after each morph. The state stays with an element that moves within the page or
 *   is carried to the next one (`data-turbo-permanent`). Any other connection starts closed.
 * - Each move of the open state is reported: `stimeo--dropdown:open` and
 *   `stimeo--dropdown:close` dispatch `{ reason: StateReason }`, after the
 *   attributes above are written. Both are informational, so neither is
 *   cancelable. A call that leaves the state where it already was, the
 *   normalization in {@link connect}, a trigger or a menu that takes over, a
 *   state a morph brought, and {@link disconnect} are all silent.
 */
export class DropdownController extends Controller<HTMLElement> {
  static override targets = ["trigger", "menu"];
  static actions = ["close", "open", "toggle"] as const;
  static events = ["close", "open"] as const;

  declare readonly triggerTargets: HTMLButtonElement[];
  declare readonly menuTargets: HTMLElement[];

  /** Escape-stack membership while open; the shared resolver dismisses via it. */
  readonly #escapeLayer = new EscapeLayer();
  /** Borrows `hidden` on the menu, to give back when an element stops being the menu. */
  readonly #hidden = new SurfaceLease(this, (menu) => retreatFocus(menu, this.#triggers.current));
  /** Borrows `aria-expanded` on the trigger, for the same return. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Supplies `aria-controls` on a trigger whose author wrote none. */
  readonly #controls = new AttributeLease<HTMLElement>("aria-controls", this);
  /** The menu that shows the open state, and the earlier ones not given back yet. */
  readonly #menus = new HeldTarget(
    this,
    "menu",
    () => this.menuTargets,
    (menu) => {
      // Its own `hidden` can hide a departing menu, so the state is read first.
      if (menu === this.#menus.current) this.#openState = this.#isOpen;
      this.#hidden.return(menu);
    },
  );
  /** The trigger that shows the open state, and the earlier ones not given back yet. */
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => {
      this.#expanded.return(trigger);
      this.#controls.return(trigger);
    },
  );

  /** Whether `connect()` has run for this connection; target callbacks arrive outside it too. */
  #connected = false;

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /** The open state, kept while there is no menu. */
  #openState = false;

  /** Tells an element that moves, whose state goes on, from one that leaves. */
  readonly #gate = new DetachGate();
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());

  /** Closes the menu when a click lands outside the controller's element. */
  readonly #onOutsideClick = (event: MouseEvent): void => {
    if (!this.element.contains(event.target as Node)) {
      this.#close("outside");
    }
  };

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /**
   * Starts closed, with focus moved out of a menu the page shows, or as it was where the element
   * only moved, and registers outside-click handling.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    const menu = this.#menus.current;
    this.#gate.cancel();
    this.#menus.connect();
    this.#triggers.connect();
    this.#connected = true;
    if (moved) {
      if (this.#menus.current !== menu) this.#carry(this.#openState);
      this.#settle();
    } else {
      this.#vacate();
      this.#close("api");
    }
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#listeners.add(document, "click", this.#onOutsideClick, { capture: true });
    this.#morphs.observe(this.element);
    this.#reporting = true;
  }

  /**
   * Removes the listeners registered in {@link connect}. The menu's place on the Escape stack
   * ends once the element turns out not to be moving.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#reporting = false;
    this.#listeners.dispose();
    this.#morphs.disconnect();
    this.#gate.disconnected(this, () => this.#escapeLayer.deactivate());
  }

  /** Brings a trigger that arrives after connect to the open state and names the menu from it. */
  triggerTargetConnected(): void {
    this.#adoptMenu();
  }

  /**
   * Gives a trigger that no longer resolves as one its own `aria-expanded` and `aria-controls`
   * back — after `disconnect()` too, since dropping the identifier leaves the element on the
   * page — and brings the trigger that stays to the open state.
   */
  triggerTargetDisconnected(trigger: HTMLButtonElement): void {
    this.#triggers.depart(trigger);
    this.#adoptMenu();
  }

  /** Applies the open state to a menu that arrives after connect in front of the others. */
  menuTargetConnected(): void {
    this.#adoptMenu();
  }

  /**
   * Gives a menu that no longer resolves as the target its own `hidden` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and
   * applies the open state to the menu left. The open state is read off the departing menu
   * first, while it still carries it.
   */
  menuTargetDisconnected(menu: HTMLElement): void {
    this.#menus.depart(menu);
    this.#adoptMenu();
  }

  /** Toggles the menu between open and closed. Bound via `data-action`. */
  toggle(event?: Event): void {
    this.#adoptMenu();
    this.#setOpen(!this.#openState, stateReasonFor(event));
  }

  /** Reveals the menu and reflects the open state on the trigger. */
  open(event?: Event): void {
    this.#adoptMenu();
    this.#setOpen(true, stateReasonFor(event));
  }

  /** Hides the menu and reflects the closed state on the trigger. */
  close(event?: Event): void {
    this.#close(stateReasonFor(event));
  }

  /** Hides the menu, reflects the closed state, and reports a move. */
  #close(reason: StateReason): void {
    this.#adoptMenu();
    this.#setOpen(false, reason);
  }

  /** Reflects the open state and reports a move even while the menu is absent. */
  #setOpen(open: boolean, reason: StateReason): void {
    // Whatever left it open, the state is now the current menu's, or the next one's to come.
    if (open) this.#menus.renew();
    else dismissWithin([this.#menus.current]);
    const changed = open !== this.#openState;
    this.#openState = open;
    this.#syncEscapeLayer();
    this.#reflect();
    if (!changed || !this.#reporting) return;
    if (open) this.dispatch("open", { detail: { reason }, cancelable: false });
    else this.dispatch("close", { detail: { reason }, cancelable: false });
  }

  /** Holds a place on the Escape stack exactly while open. */
  #syncEscapeLayer(): void {
    // A menu shown after the controller was turned off holds nothing: no Escape would end it.
    if (!this.#openState || !this.#connected) {
      this.#escapeLayer.deactivate();
      return;
    }
    this.#escapeLayer.activate(document, {
      onDismiss: () => this.#closeAndRestore(),
      claims: claimsWhileFocusWithin(this.element),
      regions: () => [this.element],
    });
  }

  /** Closes the modals open inside the current menu and moves focus out, before it is hidden. */
  #vacate(): void {
    const menu = this.#menus.current;
    if (menu) retreatFocus(menu, this.#triggers.current);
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
   * Moves the last menu's visibility onto its successor before an action or observer callback.
   * A missing menu leaves the logical state and Escape layer intact.
   */
  #adoptMenu(): void {
    if (!this.#connected) return;
    this.#openState = this.#isOpen;
    if (this.#menus.take() || this.#menus.isOther) this.#carry(this.#openState);
    else {
      if (!this.#openState) this.#escapeLayer.deactivate();
      this.#reflectTrigger();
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

  /** Writes the open state onto the current menu and the trigger, and hides an earlier menu. */
  #reflect(): void {
    this.#menus.each((menu, isCurrent) =>
      this.#hidden.write(menu, isCurrent && this.#openState ? null : ""),
    );
    this.#reflectTrigger();
  }

  /**
   * Writes the open state onto the trigger that is first, and onto earlier ones, and names the
   * menu from them.
   */
  #reflectTrigger(): void {
    const menu = this.#menus.current;
    this.#triggers.show((trigger) => {
      this.#expanded.write(trigger, String(this.#isOpen));
      if (menu) this.#associate(trigger, menu);
      else this.#controls.return(trigger);
    });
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

  /** Closes and restores focus to the trigger (the keyboard-dismissal path). */
  #closeAndRestore(): void {
    this.#close("escape");
    this.#triggers.current?.focus();
  }

  /**
   * Associates a disclosure trigger and the controlled region without clobbering
   * authored markup: a trigger with no `aria-controls` is given the menu's id, and
   * one this controller gave it keeps naming the menu that is first.
   */
  #associate(trigger: HTMLElement, menu: HTMLElement): void {
    const controls = trigger.getAttribute("aria-controls");
    if (controls !== null && controls !== this.#controls.written(trigger)) return;
    this.#controls.write(trigger, ensureId(menu, "stimeo--dropdown-menu"));
  }
}
