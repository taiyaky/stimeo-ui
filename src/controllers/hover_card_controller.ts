import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { isHandedOver } from "../utils/element_morphs";
import { EscapeLayer } from "../utils/escape_layer";
import { isFocusWithin } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { dismissWithin, retreatFocus } from "../utils/retreat_focus";
import { SafeTimeout } from "../utils/safe_timeout";
import { observeScrollDismiss } from "../utils/scroll_dismiss";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless, accessible **hover card** behavior.
 *
 * Markup contract (identifier: `stimeo--hover-card`):
 *   <span data-controller="stimeo--hover-card">
 *     <a href="/users/jane" data-stimeo--hover-card-target="trigger"
 *        aria-expanded="false" aria-controls="hc"
 *        data-action="mouseenter->stimeo--hover-card#open
 *                     mouseleave->stimeo--hover-card#close
 *                     focusin->stimeo--hover-card#open
 *                     focusout->stimeo--hover-card#close">@jane</a>
 *     <div id="hc" data-stimeo--hover-card-target="card"
 *          data-action="mouseenter->stimeo--hover-card#open
 *                       mouseleave->stimeo--hover-card#close
 *                       focusin->stimeo--hover-card#open
 *                       focusout->stimeo--hover-card#close" hidden>…</div>
 *   </span>
 *
 * There is no dedicated APG pattern; this follows the **Disclosure** convention
 * (`aria-expanded`) for a hover/focus-opened, non-modal popover that *may* hold
 * interactive content (unlike a tooltip). The card is **not** a `role="dialog"`:
 * it is supplementary, so its content must also be reachable from the trigger
 * itself. For a short text hint use `stimeo--tooltip`; for a click-opened
 * action panel use `stimeo--popover`.
 *
 * @remarks
 * Behavior only — placement is the consumer's CSS (static) or the opt-in
 * `stimeo-ui/positioning` module (dynamic); this controller never imports it.
 *
 * Behavior provided:
 * - Open on `mouseenter`/`focusin`, close on `mouseleave`/`focusout`, each gated by
 *   `openDelay`/`closeDelay` to prevent accidental flicker.
 * - **Hoverable bridge**: binding open/close on the card cancels a pending close
 *   when the pointer crosses into it. Matching focus actions on the card cancel
 *   the trigger's pending close while focus is inside, then schedule close once
 *   focus leaves the whole controller.
 * - **Dismissible**: while open, the card joins the shared `EscapeLayer`
 *   stack, so `Escape` closes it regardless of where focus sits (card, trigger,
 *   or elsewhere). The resolver ignores an Escape already consumed by an inner
 *   handler and lets the most recently shown layer own the press, so one
 *   keypress closes exactly one layer.
 * - Open/closed flips the trigger's `aria-expanded`, the card's `hidden`, and a
 *   `data-state` (`open`/`closed`). Focus is never stolen on open.
 * - Opt-in **dismiss on scroll** (`closeOnScroll`): while open, scrolling a tracked
 *   scroll-parent ancestor (or the window) closes the card, the usual convention for
 *   anchored popups. Covers keyboard/programmatic scroll and scrollbar-drag, which the
 *   pointer-leave close cannot. Off by default. Flipping it while the card is open wires
 *   or releases the dismissal in place.
 * - `openDelay` and `closeDelay` are read when an open or close is requested: a pending
 *   one keeps the deadline it was scheduled with, and the next request reads the value
 *   then.
 * - The open state survives a card replacement or absence. Actions resolve the current
 *   target before reading visibility; a replacement receives the retained state silently.
 *   Pending open/close requests keep their deadlines, and the trigger stays in sync.
 * - The logical open state holds its Escape layer even without a card, so Escape can close
 *   the pending surface once. Scroll dismissal is held only while a card exists. When the
 *   page hides the current card itself, the next close request, Escape or dismissing scroll
 *   releases both; the card already reads closed, so nothing is reported.
 * - A Turbo morph keeps a card open, with its focus, when its authored `id` or `data-value`
 *   identifies it, all present keys match, and the server repeats its `hidden`. A morph that brings
 *   another `hidden` decides the state, silently. Focus inside a card it closes moves to the
 *   trigger. A card with neither identity key starts closed after each morph. The state stays with
 *   an element that moves within the page or is carried to the next one (`data-turbo-permanent`),
 *   unless the pointer or focus opened it and the move took both away. Any other connection starts
 *   closed.
 * - Card visibility and `data-state` are borrowed attributes: a card leaving the target
 *   scope receives its authored values, preserving later page writes. Same-scope moves
 *   and whole-root detaches keep them for the next connection.
 * - A trigger that takes over — in one task, or after an earlier one leaves in a later
 *   task — reads the open state, and one that stops resolving as the trigger gets back
 *   the `aria-expanded` it carried before this controller wrote on it.
 * - Each move of the open state is reported: `stimeo--hover-card:open` and
 *   `stimeo--hover-card:close` dispatch `{ reason: StateReason }`, after the
 *   state attributes are written. The reason is taken from the event that
 *   started the move and survives the delay, so a `mouseleave` that closes
 *   `closeDelay` later still reports `"pointer"`. Both are informational, so
 *   neither is cancelable. A call that leaves the state where it already was,
 *   the normalization in {@link connect}, the open card leaving the DOM, a trigger
 *   that takes over, a state a morph brought, and {@link disconnect} are all silent.
 */
export class HoverCardController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["trigger", "card"];
  static override values = {
    openDelay: { type: Number, default: 300 },
    closeDelay: { type: Number, default: 200 },
    closeOnScroll: { type: Boolean, default: false },
  };

  static valueConstraints = {
    openDelay: NUMBER_BOUNDS.timer,
    closeDelay: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof HoverCardController.values>;
  static actions = ["close", "open"] as const;
  static events = ["close", "open"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly cardTargets: HTMLElement[];
  declare readonly openDelayValue: number;
  declare readonly closeDelayValue: number;
  declare readonly closeOnScrollValue: boolean;

  /** Pending open/close timers, with their IDs reset on every lifecycle boundary. */
  readonly #timers = new SafeTimeout();
  /** Escape-stack membership while open; the shared resolver dismisses via it. */
  readonly #escapeLayer = new EscapeLayer();
  /** Borrows `aria-expanded` on the trigger, to give back when an element stops being it. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  #pendingOpen: number | null = null;
  #pendingClose: { readonly timer: number; keepHovered: boolean } | null = null;
  /** Cleanup for the dismiss-on-scroll listeners while open, or `null`. */
  #stopScrollDismiss: (() => void) | null = null;
  /** The logical open state, retained while its card target is absent. */
  #open = false;
  /** Whether the pointer or focus asked for it, which a move can take away from it. */
  #isAttended = false;
  /** The reveal whose continuation may acquire Escape and scroll resources. */
  #revealToken: object | null = null;
  /** The card that shows the open state, and the earlier ones not given back yet. */
  readonly #cards = new HeldTarget(
    this,
    "card",
    () => this.cardTargets,
    (card) => {
      // Its own visibility can hide a departing card, so the state is read first.
      if (card === this.#cards.current) this.#open = this.#isOpen;
      this.#hidden.return(card);
      this.#state.return(card);
    },
  );
  /** The trigger that shows the open state, and the earlier ones not given back yet. */
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => this.#expanded.return(trigger),
  );
  /** Borrows authored visibility and state until the card leaves the target scope. */
  readonly #hidden = new SurfaceLease(this, (card) => retreatFocus(card, this.#triggers.current));
  readonly #state = new AttributeLease<HTMLElement>("data-state", this);

  /** Whether `connect()` has run for this connection; target callbacks arrive outside it too. */
  #connected = false;

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /** Tells an element that moves, whose state goes on, from one that leaves. */
  readonly #gate = new DetachGate();
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());

  /**
   * Starts closed, with focus moved out of a card the page shows, or as it was where the element
   * only moved.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    const card = this.#cards.current;
    this.#gate.cancel();
    this.#reporting = false;
    this.#cards.connect();
    this.#triggers.connect();
    this.#connected = true;
    if (moved) {
      if (this.#cards.current !== card) this.#carry(this.#open);
      this.#settle();
      if (this.#isAttended && !this.#holdsFocus && !this.#isHovered) this.#dismiss("api");
    } else {
      this.#vacate();
      this.#dismiss("api");
    }
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#morphs.observe(this.element);
    this.#reporting = true;
  }

  /**
   * Drops the scroll listeners, and the timers and the Escape-stack membership once the element
   * turns out not to be moving, so nothing outlives it.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#reporting = false;
    this.#morphs.disconnect();
    this.#dropScrollDismiss();
    this.#gate.disconnected(this, () => {
      this.#cancelTimers();
      this.#release();
      this.#open = false;
    });
  }

  /**
   * Follows a runtime flip of `closeOnScroll` while the card is shown, wiring or releasing
   * the scroll dismissal in place. A closed card holds nothing, so its next reveal reads the
   * declaration as it is then; the delivery Stimulus makes ahead of `connect()` finds nothing
   * held either.
   */
  closeOnScrollValueChanged(): void {
    if (this.#open) this.#syncScrollDismiss();
  }

  /** Applies the retained open state to a newly available first card target. */
  cardTargetConnected(): void {
    if (this.#connected) this.#adoptCard();
  }

  /**
   * Returns attributes only when the element leaves the target scope, including after
   * controller teardown. A same-scope move and a whole-root detach keep their leases.
   * While connected, any replacement receives the retained state without a new report.
   */
  cardTargetDisconnected(card: HTMLElement): void {
    this.#cards.depart(card);
    if (this.#connected) this.#adoptCard();
  }

  /** Brings a trigger that arrives after connect to the open state. */
  triggerTargetConnected(): void {
    if (this.#connected) this.#reflectTrigger();
  }

  /**
   * Gives a trigger that no longer resolves as one its own `aria-expanded` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and
   * brings the trigger that stays to the open state.
   */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
    if (this.#connected) this.#reflectTrigger();
  }

  /** Opens the card, after `openDelay` ms (or immediately at 0). Cancels a pending close. */
  open(event?: Event): void {
    this.#adoptCard();
    const reason = stateReasonFor(event);
    this.#cancelClose();
    if (this.#isOpen || this.#pendingOpen !== null) return;
    this.#isAttended = reason === "focus" || reason === "pointer";
    if (this.#safeOpenDelay <= 0) {
      this.#reveal(reason);
      return;
    }
    this.#pendingOpen = this.#timers.set(() => {
      this.#pendingOpen = null;
      this.#reveal(reason);
    }, this.#safeOpenDelay);
  }

  /**
   * Schedules the card to close after `closeDelay`. Cancels a pending open. The
   * delayed callback keeps the card open while focus is inside the controller.
   * On pointer or focus exit it also keeps a visible card open while the pointer
   * is over the current trigger or card. An explicit request can close a hovered
   * card and shares the first request's deadline and reason. If the page hid the
   * card, closing releases any remaining Escape layer and scroll dismissal.
   */
  close(event?: Event): void {
    this.#adoptCard();
    const reason = stateReasonFor(event);
    this.#cancelOpen();
    if (!this.#closable) return;
    const keepHovered = reason === "focus" || reason === "pointer";
    if (this.#pendingClose) {
      this.#pendingClose.keepHovered &&= keepHovered;
      return;
    }
    const pending = {
      keepHovered,
      timer: this.#timers.set(() => {
        this.#pendingClose = null;
        if (this.#holdsFocus) return;
        const card = this.#cards.current;
        if (pending.keepHovered && card && !card.hidden && this.#isHovered) return;
        this.#conceal(reason);
      }, this.#safeCloseDelay),
    };
    this.#pendingClose = pending;
  }

  /** Reveals the card, reflects state, reports a move, and joins the Escape stack. */
  #reveal(reason: StateReason): void {
    const was = this.#isOpen;
    // Whatever left it open, the state is now the current card's, or the next one's to come.
    this.#cards.renew();
    this.#open = true;
    const token = {};
    this.#revealToken = token;
    this.#reflect();
    if (!was && this.#reporting) this.dispatch("open", { detail: { reason }, cancelable: false });
    // A subscriber may close the card or tear the controller down from the handler
    // above, and both release it; a layer or a scroll dismissal taken after that
    // would belong to nothing shown.
    if (!this.#reporting) return;
    this.#adoptCard();
    if (this.#revealToken !== token) return;
    this.#hold();
  }

  /** Takes what an open card holds: its place on the Escape stack and the scroll dismissal. */
  #hold(): void {
    // No claims predicate: hover-revealed content is dismissible regardless of
    // where focus sits (WCAG 2.2 SC 1.4.13), so it always claims while open.
    this.#escapeLayer.activate(document, {
      onDismiss: () => this.#dismiss("escape"),
      regions: () => [this.element],
    });
    this.#syncScrollDismiss();
  }

  /** Closes the modals open inside the current card and moves focus out, before it is hidden. */
  #vacate(): void {
    const card = this.#cards.current;
    if (card) retreatFocus(card, this.#triggers.current);
  }

  /**
   * Shows the state again after a morph or a move. Another `hidden` of the server's on the card
   * is the state from then on, taken over silently. A card that has become another item's in
   * place starts closed, whatever the server renders.
   */
  #settle(): void {
    const card = this.#cards.current;
    const isOther = card !== null && this.#hidden.isOther(card);
    if (!card || !(isOther || this.#hidden.displaced(card))) {
      this.#syncScrollDismiss();
      this.#reflectTrigger();
      return;
    }
    const open = !card.hidden && !isOther;
    if (!open) this.#vacate();
    this.#open = open;
    this.#isAttended = false;
    if (open) this.#hold();
    else this.#release();
    this.#reflect();
  }

  /**
   * Closes the modals open inside the card, hides it, reflects state, reports a move, and leaves
   * the Escape stack.
   */
  #conceal(reason: StateReason): void {
    // The layer and the scroll dismissal are released whatever the DOM holds now,
    // so a card missing from it never keeps them.
    this.#adoptCard();
    dismissWithin([this.#cards.current]);
    const was = this.#isOpen;
    this.#open = false;
    this.#release();
    this.#reflect();
    if (was && this.#reporting) this.dispatch("close", { detail: { reason }, cancelable: false });
  }

  /** Moves the state onto the card that is first, before an action reads it. */
  #adoptCard(): void {
    const open = this.#isOpen;
    if (this.#cards.take() || this.#cards.isOther) this.#carry(open);
  }

  /** Shows `open` on the card that has just become current, or starts another item's closed. */
  #carry(open: boolean): void {
    this.#open = open && !this.#cards.isOther;
    // A closed state is no item's: the card has started over, and does so once.
    if (!this.#open) this.#cards.renew();
    dismissWithin([...this.#cards.earlier, this.#open ? null : this.#cards.current]);
    this.#reflect();
    if (!this.#open) this.#release();
    else this.#syncScrollDismiss();
  }

  /** Writes the state onto the current card and the trigger, and hides an earlier card. */
  #reflect(): void {
    this.#cards.each((card, isCurrent) => {
      const open = isCurrent && this.#open;
      this.#hidden.write(card, open ? null : "");
      this.#state.write(card, open ? "open" : "closed");
    });
    this.#reflectTrigger();
  }

  /** Writes whether the card is shown onto the trigger that is first, and onto earlier ones. */
  #reflectTrigger(): void {
    this.#triggers.show((trigger) => this.#expanded.write(trigger, String(this.#isOpen)));
  }

  /** Leaves the Escape stack and drops the scroll dismissal; nothing is held afterwards. */
  #release(): void {
    this.#revealToken = null;
    this.#escapeLayer.deactivate();
    this.#dropScrollDismiss();
  }

  /** Stops watching for a dismissing scroll. */
  #dropScrollDismiss(): void {
    this.#stopScrollDismiss?.();
    this.#stopScrollDismiss = null;
  }

  /**
   * Holds the scroll dismissal exactly while `closeOnScroll` is on, subscribing at most once.
   *
   * @stimeoRuntimeOnly `closeOnScroll` decides whether the shown card is dismissed on scroll;
   *   what is shown does not depend on it.
   */
  #syncScrollDismiss(): void {
    if (this.closeOnScrollValue && this.#cards.current && this.#open) {
      this.#stopScrollDismiss ??= observeScrollDismiss(this.element, () => {
        this.#adoptCard();
        if (this.#cards.current?.isConnected) this.#dismiss("scroll");
      });
      return;
    }
    this.#dropScrollDismiss();
  }

  /** Cancels pending timers and conceals immediately (shared Escape path). */
  #dismiss(reason: StateReason): void {
    this.#cancelTimers();
    this.#conceal(reason);
  }

  /** Cancels the pending open and close timers. */
  #cancelTimers(): void {
    this.#cancelOpen();
    this.#cancelClose();
  }

  /** Cancels any pending open timer. */
  #cancelOpen(): void {
    if (this.#pendingOpen !== null) {
      this.#timers.clear(this.#pendingOpen);
      this.#pendingOpen = null;
    }
  }

  /** Cancels any pending close timer. */
  #cancelClose(): void {
    if (this.#pendingClose !== null) {
      this.#timers.clear(this.#pendingClose.timer);
      this.#pendingClose = null;
    }
  }

  /**
   * Current card visibility, or the retained open state while its target is absent, while another
   * component of the kind has it, and while a morph has put a `hidden` of the server's there that
   * {@link #settle} has yet to answer.
   */
  get #isOpen(): boolean {
    const card = this.#cards.current;
    return card && !this.#hidden.displaced(card) && !isHandedOver(this, card)
      ? !card.hidden
      : this.#open;
  }

  /** Whether focus is inside the controller. */
  get #holdsFocus(): boolean {
    return isFocusWithin(this.element);
  }

  /** Whether the pointer is over the current trigger or card. */
  get #isHovered(): boolean {
    return [this.#cards.current, this.#triggers.current].some((held) => held?.matches(":hover"));
  }

  /**
   * Whether a close has something to act on: the card is shown, or an open state
   * still owns Escape while the page hides or removes its card.
   */
  get #closable(): boolean {
    return this.#isOpen || this.#open;
  }
  /** Current `openDelay` declaration resolved against its numeric contract. */
  get #safeOpenDelay(): number {
    return this.#numbers.read(
      this,
      "openDelay",
      this.openDelayValue,
      HoverCardController.values.openDelay.default,
      HoverCardController.valueConstraints.openDelay,
    );
  }

  /** Current `closeDelay` declaration resolved against its numeric contract. */
  get #safeCloseDelay(): number {
    return this.#numbers.read(
      this,
      "closeDelay",
      this.closeDelayValue,
      HoverCardController.values.closeDelay.default,
      HoverCardController.valueConstraints.closeDelay,
    );
  }
}
