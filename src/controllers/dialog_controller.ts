import { Controller } from "@hotwired/stimulus";
import { DetachGate } from "../utils/detach_gate";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { isConcealed, vacate } from "../utils/retreat_focus";
import { ShownItem } from "../utils/shown_item";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Headless, accessible modal dialog behavior.
 *
 * Markup contract (identifier: `stimeo--dialog`):
 *   <div data-controller="stimeo--dialog">
 *     <button data-stimeo--dialog-target="trigger"
 *             data-action="click->stimeo--dialog#open">Open</button>
 *     <div id="edit-7" data-stimeo--dialog-target="dialog" role="dialog" aria-modal="true"
 *          aria-labelledby="title" hidden>
 *       <h2 id="title">…</h2>
 *       <button data-action="click->stimeo--dialog#close">Close</button>
 *     </div>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Dialog (Modal)** pattern: focus moves into the
 * dialog on open and is trapped within it, `Escape` closes it, background scroll
 * is locked, and focus returns to where it was on close.
 *
 * The `trigger` target is optional. It is where focus returns when the element focused
 * before opening cannot take it, so a dialog that an event opens is better with one.
 * It opens nothing by itself: wire `open` to a button, or to an event on the scope
 * element (`cart:added@window->stimeo--dialog#open`).
 *
 * @remarks
 * Behavior only. The sole visual side effect is locking `document.body`'s scroll
 * while open; all other styling is the consumer's. Clicking the dialog backdrop
 * (the dialog target itself, outside its content) also closes it.
 *
 * The modal lifecycle — focus trap, scroll lock, background `inert`, focus
 * restore, and teardown reversal — is delegated to the shared `FocusTrap`
 * primitive. This controller only owns *when* to open/close and the
 * dialog-specific backdrop click.
 *
 * Open/closed intent survives a temporary absence of the dialog target. A successor of the same
 * item receives that intent without releasing the trap, changing its modal stack position,
 * or forgetting the opener. Initial markup with no dialog target opens nothing.
 *
 * Each move of the open state is reported: `stimeo--dialog:open` and
 * `stimeo--dialog:close` dispatch `{ reason: StateReason }`, after the dialog's
 * `hidden` attribute is written and before focus moves. Both are informational,
 * so neither is cancelable. A call that leaves the state where it already was,
 * the normalization in {@link connect}, the reconciliation that follows dialog
 * churn, and {@link disconnect} are all silent.
 *
 * A Turbo morph leaves an open dialog open, also where it moves the element of the controller on
 * the page, while the dialog stands for the same item: it has the same `id` (or `data-value`), or
 * neither before nor after and the same words, links and values of the server's. A successor put
 * there without a morph is told the same way. The dialog closes silently where it becomes another
 * item, and where the server renders a `hidden` it did not render before. Focus goes back as on any
 * close. A dialog the server renders without `hidden` starts closed, as it does on a page load.
 */
export class DialogController extends Controller<HTMLElement> {
  static override targets = ["trigger", "dialog"];
  static actions = ["close", "closeOnBackdrop", "open"] as const;
  static events = ["close", "open"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly dialogTarget: HTMLElement;
  declare readonly dialogTargets: HTMLElement[];

  /** Owns the modal side effects; Escape closes, focus falls back to the trigger. */
  readonly #trap = new FocusTrap(() => this.#dialogs.current ?? this.dialogTarget, {
    onDismiss: () => this.#close("container"),
    onEscape: () => this.#close("escape"),
    fallbackFocus: () => this.#triggers.resolve(),
  });

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;
  /** Whether dialog churn is applied: set by `connect()`, cleared first thing in `disconnect()`. */
  #connected = false;
  /** The logical open state, including while the dialog target is temporarily absent. */
  #openState = false;
  /** Whether this connection has had a dialog target; initial missing markup opens nothing. */
  #seenDialog = false;
  /** The trigger focus falls back to. */
  readonly #triggers = new HeldTarget(this, "trigger", () => this.triggerTargets);
  /** The dialog the open state is written to, and the earlier ones not given back yet. */
  readonly #dialogs = new HeldTarget(
    this,
    "dialog",
    () => this.dialogTargets,
    (dialog) => this.#hidden.return(dialog),
  );
  /** Borrows `hidden` on each dialog, to give back when one stops being the target. */
  readonly #hidden = new SurfaceLease(this, (dialog) =>
    vacate(this.#trap, this.#triggers.resolve(), dialog),
  );
  /** Whether the server rendered the dialog hidden last. */
  #rendersHidden = true;
  /** Settles once on the `hidden` a Turbo morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());
  /** Closes an open dialog that Turbo made another item of. */
  readonly #item = new ShownItem(this.#dialogs, () => this.#close(null));
  /** Tells a move of the element within the page from its detach. */
  readonly #gate = new DetachGate();

  /**
   * Starts closed (idempotently reflects the closed state on the markup), or goes on as it was
   * where its element only moved.
   */
  override connect(): void {
    const isMoved = this.#gate.pending;
    this.#gate.cancel();
    this.#trap.connect();
    this.#connected = true;
    this.#item.connect();
    this.#triggers.connect();
    this.#seenDialog = this.#dialogs.current !== null;
    if (!this.#openState) this.#clearDialog();
    // A listener of a modal closed there, or of the focus move, can turn the controller off.
    if (!this.#connected) return;
    this.#morphs.observe(this.element);
    this.#settle();
    // In content of the page that is away this closes the dialog, which is not reported yet.
    if (isMoved) this.#item.whenSame(() => this.#trap.refreshContainer());
    this.#reporting = true;
  }

  /** Shows the open state again after a morph, or closes silently where the server now hides it. */
  #settle(): void {
    const wasHidden = this.#rendersHidden;
    this.#reflect();
    this.#readRendered();
    if (this.#rendersHidden && !wasHidden) this.#close(null);
  }

  /**
   * Reverts the modal side effects (scroll lock, background `inert`, keydown
   * listener) if the controller is torn down while open (e.g. a Turbo navigation
   * replaces the page while the dialog is showing), and keeps them where the element only
   * moves within the page. Focus is not restored on teardown.
   */
  override disconnect(): void {
    this.#morphs.disconnect();
    this.#connected = false;
    this.#reporting = false;
    // An element Turbo carries to the next page leaves the document on the way, and closes.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#end());
    else this.#end();
  }

  /** Ends the open state with the connection, without moving focus. */
  #end(): void {
    this.#openState = false;
    this.#item.disconnect();
    this.#trap.disconnect(this);
  }

  /** Takes note of whether the server renders the dialog hidden. */
  #readRendered(): void {
    const dialog = this.#dialogs.current;
    if (dialog) this.#rendersHidden = this.#hidden.served(dialog) !== null;
  }

  /**
   * Shows the dialog while the connection holds an open intent and hides it otherwise. An
   * earlier dialog that has not been given back is hidden.
   */
  #reflect(): void {
    this.#dialogs.each((dialog, isCurrent) =>
      this.#hidden.write(dialog, isCurrent && this.#openState ? null : ""),
    );
  }

  /** Takes hold of the trigger focus returns to when it arrives. */
  triggerTargetConnected(): void {
    this.#triggers.resolve();
  }

  /** Lets go of a trigger that no longer resolves. */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
  }

  /** Applies the open state to a dialog that arrives after connect in front of the others. */
  dialogTargetConnected(): void {
    this.#adoptDialog();
  }

  /**
   * Gives a dialog that no longer resolves as the target its own `hidden` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and,
   * while connected, applies the open state to the dialog left.
   */
  dialogTargetDisconnected(dialog: HTMLElement): void {
    this.#dialogs.depart(dialog);
    this.#adoptDialog();
  }

  /** Opens the dialog, traps focus, and locks background scroll. */
  open(event?: Event): void {
    this.#open(stateReasonFor(event));
  }

  /** Closes the dialog, restores scroll, and returns focus to the opener. */
  close(event?: Event): void {
    this.#close(stateReasonFor(event));
  }

  /** Closes when the backdrop (the dialog target itself) is clicked. */
  closeOnBackdrop(event: MouseEvent): void {
    this.#adoptDialog();
    if (event.target === this.#dialogs.current) this.#close("outside");
  }

  /** Reveals the dialog, reports a move, then traps focus and locks scroll. */
  #open(reason: StateReason): void {
    if (this.#morphs.pending) this.#settle();
    this.#adoptDialog();
    this.#item.settle();
    if (!this.#connected || !this.#seenDialog) return;
    // Open already or not, the state is now the current dialog's, or the next one's to come.
    this.#dialogs.renew();
    if (this.#isOpen || isConcealed(this.element, this.#dialogs.current)) return;
    this.#openState = true;
    this.#item.observe(this.element);
    this.#reflect();
    if (this.#reporting) this.dispatch("open", { detail: { reason }, cancelable: false });
    // A subscriber may close it again from the handler above. Everything below
    // applies to an element that is open; run it against a closed one and the
    // side effects have no path back — the later `close()` returns early.
    if (!this.#isOpen || !this.#connected) return;
    this.#adoptDialog();
    if (this.#dialogs.current?.hidden) {
      this.#openState = false;
      this.#item.disconnect();
      return;
    }
    // Reopened from its own `close` event, the trap is still held, on the dialog that closed.
    if (this.#trap.active) this.#trap.refreshContainer();
    else this.#trap.activate();
  }

  /**
   * Closes the modals open inside the dialog, hides it, reports a move, then restores scroll
   * and focus. Without a `reason` the page moved it and not the user, which is not reported.
   */
  #close(reason: StateReason | null): void {
    this.#adoptDialog();
    this.#trap.dismissWithin(this.#dialogs.current);
    // A listener of a modal closed there can turn the controller off, or close the dialog itself.
    if (!this.#connected || !this.#isOpen) return;
    this.#openState = false;
    this.#item.disconnect();
    this.#reflect();
    if (this.#reporting && reason) {
      this.dispatch("close", { detail: { reason }, cancelable: false });
    }
    // A subscriber may reopen it from the handler above, in which case the trap it
    // just activated is the live one — tearing it down here would strip the modal
    // side effects off a dialog that is on screen.
    if (this.#isOpen) return;
    this.#trap.deactivate();
  }

  /**
   * Applies the open state to the dialog that is now first, when that dialog changed. An
   * open dialog moves its modal trap onto it, keeping the trap's place among the page's modals
   * and the opener focus returns to; focus moves inside unless it is already there or a modal
   * opened over this one takes `Tab`. A temporary absence keeps the open intent, modal stack position, opener and scroll lock.
   * The current target is resolved before each action, and the one held stays current while
   * none resolves; handoff itself stays silent.
   */
  #adoptDialog(): void {
    if (!this.#connected || !this.#item.take()) return;
    if (this.#dialogs.current) this.#seenDialog = true;
    this.#trap.dismissWithin(...this.#dialogs.earlier);
    if (!this.#openState) this.#clearDialog();
    this.#reflect();
    // What a morph rendered is judged against what the server rendered before it.
    if (!this.#item.pending) this.#readRendered();
    if (this.#openState) this.#item.whenSame(() => this.#trap.refreshContainer());
  }

  /**
   * Closes the modals open inside the current dialog, about to be hidden, and moves focus out
   * of it: to the trigger, or the nearest control when that one takes none.
   */
  #clearDialog(): void {
    vacate(this.#trap, this.#triggers.resolve(), this.#dialogs.current);
  }

  /** Whether this connection holds an open intent, even without a dialog target. */
  get #isOpen(): boolean {
    return this.#openState;
  }
}
