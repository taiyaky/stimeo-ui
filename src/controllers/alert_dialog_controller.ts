import { Controller } from "@hotwired/stimulus";
import { DetachGate } from "../utils/detach_gate";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { isConcealed, vacate, whileLeaving } from "../utils/retreat_focus";
import { ShownItem } from "../utils/shown_item";
import { SurfaceLease } from "../utils/surface_lease";

/**
 * Reason carried by the `cancel` event: an explicit cancel, the Escape key, or the place that
 * holds the dialog about to be hidden.
 */
type CancelReason = "user" | "escape" | "container";

/**
 * Headless, accessible **alert dialog** behavior.
 *
 * Markup contract (identifier: `stimeo--alert-dialog`):
 *   <div data-controller="stimeo--alert-dialog">
 *     <button data-stimeo--alert-dialog-target="trigger"
 *             data-action="click->stimeo--alert-dialog#open">Delete…</button>
 *     <div id="delete-7" data-stimeo--alert-dialog-target="dialog" role="alertdialog"
 *          aria-modal="true" aria-labelledby="t" aria-describedby="d" hidden>
 *       <h2 id="t">…</h2><p id="d">…</p>
 *       <button data-stimeo--alert-dialog-target="initialFocus"
 *               data-action="click->stimeo--alert-dialog#cancel">Cancel</button>
 *       <button data-action="click->stimeo--alert-dialog#confirm">Delete</button>
 *     </div>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Alert Dialog** pattern. It is the same modal as
 * `stimeo--dialog` with two deliberate differences that suit an *interrupting
 * confirmation*: it never closes on a backdrop click (an accidental dismissal
 * would be dangerous), and it exposes explicit
 * {@link AlertDialogController.confirm | confirm}/{@link cancel} actions that emit
 * events so the consumer only writes the message and "what to do on confirm".
 *
 * The `trigger` target is optional. It is where focus returns when the element focused
 * before opening cannot take it, so a dialog that an event opens is better with one.
 * It opens nothing by itself: wire `open` to a button, or to an event on the scope
 * element (`draft:stale@window->stimeo--alert-dialog#open`).
 *
 * `cancel` dispatches `{ reason: "user" | "escape" | "container" }`; `confirm` carries no
 * detail.
 *
 * @remarks
 * Behavior only. The modal lifecycle (focus trap, scroll lock, background
 * `inert`, focus restore, teardown reversal) is delegated to the shared
 * `FocusTrap`. The only closing affordances are the confirm/cancel actions
 * and `Escape` (which cancels) — there is intentionally no backdrop close.
 *
 * Behavior provided:
 * - {@link AlertDialogController.open | open} shows the dialog and moves focus to
 *   the `initialFocus` target (the least destructive action, by convention), else
 *   the first focusable element.
 * - `Tab`/`Shift+Tab` cycle focus within the dialog (focus trap).
 * - {@link AlertDialogController.confirm | confirm} closes and dispatches
 *   `stimeo--alert-dialog:confirm`.
 * - {@link cancel} and `Escape` close and dispatch `stimeo--alert-dialog:cancel`
 *   with a `reason` of `"user"` / `"escape"`. Focus returns to the opener.
 * - Each opening reports one decision. The event arrives while the dialog is still shown; a
 *   listener that confirms, cancels or opens it again there changes nothing, and it closes after.
 * - Content of the page that is about to be hidden cancels a dialog open inside it, with a
 *   `reason` of `"container"`, and a dialog asked to open in content that is away stays closed.
 * - Open/closed intent survives a temporary absence of the dialog target, including
 *   confirm, cancel and Escape during the gap. A successor of the same item receives it
 *   without changing the trap's modal stack position or opener. Initial markup with no
 *   dialog target opens nothing.
 * - A Turbo morph leaves an open dialog open, also where it moves the element of the controller on
 *   the page, while the dialog stands for the same item: it has the same `id` (or `data-value`), or
 *   neither before nor after and the same words, links and values of the server's. A successor put
 *   there without a morph is told the same way. Where the dialog becomes another item, or the
 *   server renders a `hidden` it did not render before, it closes with no decision: neither event
 *   fires, and focus goes back as on any close. A dialog the server renders without `hidden` starts
 *   closed, as it does on a page load.
 */
export class AlertDialogController extends Controller<HTMLElement> {
  static override targets = ["trigger", "dialog", "initialFocus"];
  static actions = ["cancel", "confirm", "open"] as const;
  static events = ["cancel", "confirm"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly dialogTarget: HTMLElement;
  declare readonly dialogTargets: HTMLElement[];
  declare readonly initialFocusTargets: HTMLElement[];

  /**
   * Owns the modal side effects. Escape takes the same cancel path as
   * {@link cancel} and emits the same event, tagged `"escape"` instead of `"user"`, and so does
   * the place that holds the dialog when it goes, tagged `"container"`. Focus moves to
   * the first `initialFocus` target inside the dialog the trap is taken on, and on close returns
   * to the trigger when nothing was focused before opening.
   */
  readonly #trap = new FocusTrap(() => this.#container(), {
    onDismiss: () => this.#requestCancel("container"),
    onEscape: () => this.#requestCancel("escape"),
    initialFocus: () => {
      const element = this.#initialFocuses.resolve();
      return this.#container().contains(element) ? element : null;
    },
    fallbackFocus: () => this.#triggers.resolve(),
  });

  /** Whether target churn is applied: set by `connect()`, cleared first thing in `disconnect()`. */
  #connected = false;
  /** The logical open state, including while the dialog target is temporarily absent. */
  #openState = false;
  /** Whether the decision of the current opening is being reported. */
  #deciding = false;
  /** Whether this connection has had a dialog target; initial missing markup opens nothing. */
  #seenDialog = false;
  /** The trigger focus falls back to. */
  readonly #triggers = new HeldTarget(this, "trigger", () => this.triggerTargets);
  /** The first `initialFocus` target inside the dialog. */
  readonly #initialFocuses = new HeldTarget(this, "initialFocus", () => {
    const dialog = this.#dialogs.resolve();
    return this.initialFocusTargets.filter((element) => dialog?.contains(element));
  });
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
  readonly #item = new ShownItem(this.#dialogs, () => this.#closeUndecided());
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
    this.#initialFocuses.connect();
    this.#seenDialog = this.#dialogs.current !== null;
    if (!this.#openState) this.#clearDialog();
    // A listener of a modal closed there, or of the focus move, can turn the controller off.
    if (!this.#connected) return;
    this.#morphs.observe(this.element);
    this.#settle();
    if (isMoved && isConcealed(this.element, this.#dialogs.current)) this.#closeUndecided();
    if (isMoved) this.#item.whenSame(() => this.#trap.refreshContainer());
  }

  /**
   * Reverts the modal side effects if torn down while open (Turbo navigation), and keeps them
   * where the element only moves within the page.
   */
  override disconnect(): void {
    this.#morphs.disconnect();
    this.#connected = false;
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

  /** Shows the open state again after a morph, or closes where the server now hides the dialog. */
  #settle(): void {
    const wasHidden = this.#rendersHidden;
    this.#reflect();
    this.#readRendered();
    if (this.#rendersHidden && !wasHidden) this.#closeUndecided();
  }

  /** Closes without a decision, and so without an event. */
  #closeUndecided(): void {
    this.#trap.dismissWithin(this.#dialogs.current);
    if (this.#connected && this.#openState) this.#conceal();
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

  /** The dialog the trap is taken on; throws while there is none, which the trap reads as absence. */
  #container(): HTMLElement {
    return this.#dialogs.current ?? this.dialogTarget;
  }

  /** Takes hold of the trigger focus returns to when it arrives. */
  triggerTargetConnected(): void {
    this.#triggers.resolve();
  }

  /** Lets go of a trigger that no longer resolves. */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
  }

  /** Takes hold of the element focus moves to on opening when it arrives. */
  initialFocusTargetConnected(): void {
    this.#initialFocuses.resolve();
  }

  /** Lets go of an element that no longer resolves as the one focus moves to on opening. */
  initialFocusTargetDisconnected(element: HTMLElement): void {
    this.#initialFocuses.depart(element);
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
  open(): void {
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
    this.#trap.activate();
  }

  /** Confirms: closes and dispatches `confirm`. Bound via `data-action`. */
  confirm(): void {
    this.#adoptDialog();
    this.#trap.dismissWithin(this.#dialogs.current);
    this.#decide(() => this.dispatch("confirm"));
  }

  /** Cancels (user action): closes and dispatches `cancel` with `reason: "user"`. */
  cancel(): void {
    this.#requestCancel("user");
  }

  /** Shared cancel path used by the cancel action, the Escape key and a place that goes. */
  #requestCancel(reason: CancelReason): void {
    this.#adoptDialog();
    this.#trap.dismissWithin(this.#dialogs.current);
    this.#decide(() => this.dispatch("cancel", { detail: { reason } }));
  }

  /**
   * Reports the decision while the dialog is still shown, already on its way out, then hides it
   * and reverts the modal side effects (restoring focus). An opening is decided once: while the
   * decision is being reported the dialog still counts as open, and what a listener does then —
   * decide again, open it, or take away the place that holds it — reports nothing further.
   */
  #decide(report: () => void): void {
    if (!this.#connected || !this.#isOpen || this.#deciding) return;
    this.#deciding = true;
    const dialog = this.#dialogs.current;
    whileLeaving(dialog ? [dialog] : [], report);
    this.#deciding = false;
    this.#conceal();
  }

  /** Hides the dialog and reverts the modal side effects, which gives focus back. */
  #conceal(): void {
    this.#openState = false;
    this.#item.disconnect();
    this.#reflect();
    this.#trap.deactivate();
  }

  /**
   * Applies the open state to the dialog that is now first, when that dialog changed. An
   * open dialog moves its modal trap onto it, keeping the trap's place among the page's
   * modals and the opener focus returns to; focus moves inside unless it is already there
   * or a modal opened over this one takes `Tab`. A temporary absence keeps the open intent,
   * modal stack position, opener and scroll lock, without a decision event.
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
