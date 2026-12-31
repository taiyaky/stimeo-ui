import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { ExitTail } from "../utils/exit_tail";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { LivedMark } from "../utils/lived_mark";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { isConcealed, vacate } from "../utils/retreat_focus";
import { ShownItem } from "../utils/shown_item";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/** Edge a drawer slides from; reflected as `data-placement` for the consumer CSS. */
type Placement = "left" | "right" | "top" | "bottom";

/**
 * Headless, accessible **drawer / slide-over** behavior.
 *
 * Markup contract (identifier: `stimeo--drawer`):
 *   <div data-controller="stimeo--drawer" data-stimeo--drawer-placement-value="right">
 *     <button data-stimeo--drawer-target="trigger"
 *             data-action="click->stimeo--drawer#open">Open panel</button>
 *     <div data-stimeo--drawer-target="overlay"
 *          data-action="click->stimeo--drawer#closeOnBackdrop" hidden>
 *       <div id="cart" data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
 *            aria-labelledby="t" data-state="closed" hidden>
 *         <h2 id="t">…</h2>
 *         <button data-action="click->stimeo--drawer#close">Close</button>
 *       </div>
 *     </div>
 *   </div>
 *
 * Implements the WAI-ARIA APG **Dialog (Modal)** pattern. It is the same modal as
 * `stimeo--dialog`; what it adds is the state plumbing an enter/exit *slide*
 * needs: `data-state` (`open`/`closed`) is synced on the panel and overlay so CSS
 * can animate, and `hidden` is applied only *after* the close transition finishes
 * (so the exit animation can play). The modal itself ends when closing starts; the
 * exit transition is presentation only. `placement` is reflected as `data-placement`
 * for the CSS to read — the controller never computes coordinates.
 *
 * @remarks
 * Behavior only. The modal lifecycle (focus trap, scroll lock, background
 * `inert`, focus restore, teardown reversal) is delegated to the shared
 * `FocusTrap`. Placement, slide direction, distance, and easing are all the
 * consumer's CSS — `data-placement` is merely a flag.
 *
 * Behavior provided:
 * - {@link DrawerController.open | open}/{@link DrawerController.close | close}
 *   toggle `data-state` and (deferred) `hidden`.
 * - A panel that replaces one of the same item inherits the controller's held state. While no panel resolves, the
 *   overlay remains the modal boundary until a panel returns or the drawer is closed.
 * - On open, focus moves to the first focusable element in the panel.
 * - `Tab`/`Shift+Tab` cycle focus within the panel; `Escape` closes.
 * - Closing ends the modal at once: the trap, its `Escape` layer, the background
 *   `inert` and the scroll lock are released and focus returns to where the drawer was
 *   opened from. Until the exit transition ends the panel and overlay stay rendered and
 *   `inert`: they take no focus and no pointer input, `Escape` reaches the layer beneath,
 *   and opening again is an opening like any other.
 * - {@link closeOnBackdrop} closes only when the overlay *itself* is clicked.
 * - Each move of the open state is reported: `stimeo--drawer:open` and
 *   `stimeo--drawer:close` dispatch `{ reason: StateReason }`, as soon as
 *   `data-state` is written — the deferred `hidden` and the exit transition are
 *   not waited for. Both are informational, so neither is cancelable. A call
 *   that leaves the state where it already was, the normalization in
 *   {@link connect}, the reconciliation that follows panel or overlay churn,
 *   and {@link disconnect} are all silent.
 * - A Turbo morph leaves the drawer open or closed as the user left it, also where it moves the
 *   element of the controller on the page, while the panel stands for the same item: it has the
 *   same `id` (or `data-value`), or neither before nor after and the same words, links and values
 *   of the server's. The drawer follows the server where that renders it open (`data-state="open"`
 *   or an `open` Value of `true`) after closed or the reverse, and starts over as on a page load
 *   where the morph brings another item. A panel put in its place without a morph is told the same
 *   way, and one of another item starts closed. The drawer closes at once then, without an exit
 *   transition. Neither event reports any of it.
 * - After {@link disconnect} the actions do nothing until the controller
 *   connects again: no state is written, nothing is reported and the focus
 *   trap is not taken.
 */
export class DrawerController extends Controller<HTMLElement> {
  static override targets = ["trigger", "overlay", "panel"];
  static override values = {
    placement: { type: String, default: "right" },
    open: { type: Boolean, default: false },
  };
  static actions = ["close", "closeOnBackdrop", "open"] as const;
  static events = ["close", "open"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly overlayTargets: HTMLElement[];
  declare readonly panelTargets: HTMLElement[];

  declare placementValue: string;
  declare openValue: boolean;

  /** The panel that carries the state, and the earlier ones not given back yet. */
  readonly #panels = new HeldTarget(
    this,
    "panel",
    () => this.panelTargets,
    (panel) => {
      this.#hiddenLease.return(panel);
      this.#stateLease.return(panel);
      this.#placementLease.return(panel);
    },
  );
  /** The overlay shown with the panel, and the earlier ones not given back yet. */
  readonly #overlays = new HeldTarget(
    this,
    "overlay",
    () => this.overlayTargets,
    (overlay) => {
      this.#hiddenLease.return(overlay);
      this.#stateLease.return(overlay);
      this.#exit.release(overlay);
    },
  );
  /** The trigger focus falls back to. */
  readonly #triggers = new HeldTarget(this, "trigger", () => this.triggerTargets);
  #openState = false;

  /** Owns modal effects; the overlay holds the trap boundary while there is no panel. */
  readonly #trap = new FocusTrap(
    () =>
      this.#panels.current ??
      this.panelTargets[0] ??
      this.#overlays.current ??
      this.overlayTargets[0] ??
      this.element,
    {
      onDismiss: () => this.#close("container"),
      onEscape: () => this.#close("escape"),
      fallbackFocus: () => this.#triggers.resolve(),
    },
  );

  /**
   * Runs the exit transition of a drawer that has closed: the panel and overlay stay rendered
   * and `inert` until it ends, then get `hidden`.
   */
  readonly #exit = new ExitTail(this.identifier);
  /** Distinguishes dynamic target churn from callbacks around controller teardown. */
  #connected = false;

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /**
   * Marks the element at each connection and tells a new instance on a copy of the page Turbo
   * restores from its cache from a fresh render and from a reconnect of this instance.
   */
  readonly #lived = new LivedMark(this.identifier);

  /** Settles once on what a Turbo morph or a new overlay brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());
  /** Starts the drawer over once Turbo made another item of its panel. */
  readonly #item = new ShownItem(this.#panels, (isReplaced) =>
    this.#follow(!isReplaced && this.#panels.current !== null && this.#readDeclared()),
  );
  /** Tells a move of the element within the page from its detach. */
  readonly #gate = new DetachGate();
  /** The state the server declared last: whether it renders the drawer open. */
  #declared = false;

  /** Borrows `data-state` on each panel and overlay, to give back when one stops being a target. */
  readonly #stateLease = new AttributeLease<HTMLElement>("data-state", this);
  /** Borrows `hidden` on each panel and overlay, for the same return. */
  readonly #hiddenLease = new SurfaceLease(this, (part) =>
    vacate(this.#trap, this.#triggers.resolve(), part),
  );
  /** Borrows `data-placement` on each panel, for the same return. */
  readonly #placementLease = new AttributeLease<HTMLElement>("data-placement", this);
  /** Borrows the `open` Value, which follows the state, on the element. */
  readonly #openLease = new AttributeLease<HTMLElement>(this.#openAttribute, this);

  /**
   * Reflects placement and establishes the initial open/closed state.
   *
   * A panel the server renders `data-state="open"` opens, and so does an `open` Value
   * of `true`, which only seeds that first render. A reconnect of this instance (an
   * in-page move, a permanent element carried to the next page) keeps an open drawer
   * open: the panel's `data-state` decides, not the Value. A copy of the page Turbo
   * restores from its cache comes back closed, whatever opened the drawer — the server's
   * markup, the `open` Value or the user — and the `open` Value is written `false`: every
   * connection leaves `data-<identifier>-lived` on the element, a copy carries it, and a
   * new instance that finds it is on such a copy. The baseline is normalized closed first,
   * silently, so {@link DrawerController.open | open} runs its full reveal and takes the
   * `FocusTrap` again. A copy taken during an exit transition carries that transition's
   * `inert`, which is given back.
   */
  override connect(): void {
    const isMoved = this.#gate.pending;
    this.#gate.cancel();
    const restored = this.#lived.connect(this.element) === "restored";
    this.#trap.connect();
    this.#morphs.observe(this.element);
    if (!isMoved) this.#item.observe(this.element);
    this.#connected = true;
    this.#item.connect();
    this.#overlays.connect();
    this.#triggers.connect();
    for (const element of [...this.panelTargets, ...this.overlayTargets]) {
      this.#exit.release(element);
    }
    this.#reflectPlacement();
    if (isMoved) {
      this.#settle();
      // In content of the page that is away this closes the drawer, which is not reported yet.
      if (this.#openState) this.#item.whenSame(() => this.#holdTrap());
      this.#reporting = this.#connected;
      return;
    }
    const panel = this.#panels.current;
    const startsOpen = panel ? panel.getAttribute("data-state") === "open" : this.#openState;
    const shouldOpen = !restored && (startsOpen || this.openValue);
    this.#clearParts();
    // A listener of a modal closed there, or of the focus move, can turn the controller off.
    if (!this.#connected) return;
    this.#applyClosedState();
    if (shouldOpen) this.#open(null);
    // A copy starts closed, and so does a drawer in content of the page that is away.
    if (this.openValue && !this.#openState) this.#writeOpenValue();
    this.#declared = this.#readDeclared();
    this.#reporting = true;
  }

  /**
   * Reverts the modal side effects if torn down while open, and ends a running exit. The modal
   * goes on where the element only moves within the page.
   */
  override disconnect(): void {
    this.#lived.disconnect();
    this.#morphs.disconnect();
    this.#connected = false;
    this.#reporting = false;
    this.#exit.stop();
    // An element Turbo carries to the next page leaves the document on the way.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#end());
    else this.#end();
  }

  /** Reverts the modal side effects with the connection, without moving focus. */
  #end(): void {
    this.#item.disconnect();
    this.#trap.disconnect(this);
    // The identifier has left an element that stays on the page.
    if (this.element.isConnected && !this.scope.containsElement(this.element)) {
      this.#openLease.return(this.element);
    }
  }

  /**
   * Whether the server renders the drawer open: on the panel, or by the `open` Value.
   *
   * @stimeoRuntimeOnly `open` is what the server declares, which seeds a first render and counts
   *   again where a morph changes it; the drawer writes the state in between itself.
   */
  #readDeclared(): boolean {
    const panel = this.#panels.current;
    if (!panel) return this.#declared;
    const value = this.#openLease.served(this.element);
    return (
      this.#stateLease.served(panel) === "open" ||
      (value === undefined ? this.openValue : value === "true")
    );
  }

  /**
   * Settles on what a Turbo morph brought: the state the server declares where that is another
   * than before, and the one the drawer has otherwise.
   */
  #settle(): void {
    const before = this.#declared;
    this.#declared = this.#readDeclared();
    if (this.#declared === before) this.#repair();
    else this.#follow(this.#declared);
  }

  /** Moves the drawer to `open` at once, for the server: silently, with no exit transition. */
  #follow(open: boolean): void {
    this.#declared = this.#readDeclared();
    if (open && this.#openState) {
      // Shown again first: the trap closes a drawer whose panel is hidden.
      this.#repair();
      this.#holdTrap();
      return;
    }
    if (open) this.#open(null);
    else if (this.#openState) {
      this.#trap.dismissWithin(this.#panels.current, this.#overlays.current);
      if (!this.#connected || !this.#openState) return;
      this.#applyClosedState();
      this.#writeOpenValue();
      this.#trap.deactivate();
    }
    this.#repair();
  }

  /** The attribute of the `open` Value. */
  get #openAttribute(): string {
    return `data-${this.identifier}-open-value`;
  }

  /** Writes the `open` Value from the state, through the lease that gives it back. */
  #writeOpenValue(): void {
    this.#openLease.write(this.element, String(this.#openState));
  }

  /** Takes hold of the trigger focus returns to when it arrives. */
  triggerTargetConnected(): void {
    this.#triggers.resolve();
  }

  /** Lets go of a trigger that no longer resolves. */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
  }

  /**
   * Applies the retained state to a panel that arrives in front of the others. The current
   * panel moving within the element arrives here too, and stays as it is.
   */
  panelTargetConnected(): void {
    this.#adoptPanel();
  }

  /**
   * Gives a panel that no longer resolves as a target its own `data-state`, `hidden` and
   * `data-placement` back — after `disconnect()` too, since dropping the identifier leaves the
   * element on the page. An exit transition running on the current panel ends with it, which
   * gives its `inert` back. When the current panel leaves, or a move puts another panel in front
   * of it, the controller's open state is retained and applied silently to the panel now first.
   * If no panel remains, an open drawer keeps its modal lifetime until a replacement arrives
   * or it is closed. A move that keeps the current panel first changes nothing. After
   * {@link disconnect} nothing is adopted because the modal lifetime has already ended.
   */
  panelTargetDisconnected(panel: HTMLElement): void {
    this.#panels.depart(panel);
    this.#adoptPanel();
  }

  /** Reflects the open state onto an overlay that arrives in front of the others. */
  overlayTargetConnected(): void {
    this.#morphs.schedule();
  }

  /**
   * Gives an overlay that no longer resolves as the target its own `data-state`, `hidden` and
   * `inert` back — after `disconnect()` too, since dropping the identifier leaves the element
   * on the page — and reflects the open state onto the overlay left.
   */
  overlayTargetDisconnected(overlay: HTMLElement): void {
    this.#overlays.depart(overlay);
    this.#morphs.schedule();
  }

  /**
   * Reflects runtime placement changes. On a connected drawer this also keeps the
   * panel and overlay in the current open, leaving or closed state without restarting the trap.
   */
  placementValueChanged(): void {
    if (this.#connected) this.#repair();
    else this.#reflectPlacement();
  }

  /** Opens the drawer: reveals it, syncs `data-state`, traps focus. */
  open(event?: Event): void {
    if (!this.#connected) return;
    if (this.#morphs.pending) this.#settle();
    this.#adoptPanel();
    this.#item.settle();
    // Whatever left it closed, the state is now the current panel's, or the next one's to come.
    this.#panels.renew();
    this.#open(stateReasonFor(event));
  }

  /** Whether the content of the page that holds the drawer is hidden, or on its way out. */
  get #isConcealed(): boolean {
    const parts = [this.#panels.resolve(), this.#overlays.resolve()];
    return isConcealed(
      this.element,
      parts.find((part) => part?.isConnected),
      parts,
    );
  }

  /**
   * Reveals the drawer, syncs `data-state`, reports a move, then traps focus. In content of the
   * page that is hidden or on its way out it stays closed. Without a `reason` the page moved it
   * and not the user, which is not reported.
   */
  #open(reason: StateReason | null): void {
    if (this.#openState) {
      this.#adoptPanel();
      return;
    }
    this.#adoptPanel();
    const panel = this.#panels.current;
    if (![panel, this.#overlays.resolve()].some((part) => part?.isConnected)) return;
    if (this.#isConcealed) return;
    this.#exit.stop();
    // Reveal the panel/overlay while they are still in their `data-state="closed"`
    // (off-screen) position, so the browser has a rendered "from" frame.
    this.#writePanelHidden(false);
    this.#writeOverlayHidden(false);
    // Force a reflow to commit that closed frame before flipping to "open"; without
    // it the enter transition is skipped (going straight from display:none to the
    // open position paints no intermediate state, so the panel jumps in instead of
    // sliding). The exit transition already works because the panel stays displayed.
    void panel?.offsetWidth;
    this.#setState("open");
    this.#writeOpenValue();
    if (this.#reporting && reason) {
      this.dispatch("open", { detail: { reason }, cancelable: false });
    }
    // A subscriber may close it again from the handler above. Everything below
    // applies to an element that is open; run it against a closed one and the
    // side effects have no path back — the later `close()` returns early.
    if (!this.#connected || !this.#isOpen) return;
    if (!this.#adoptPanel()) this.#holdTrap();
  }

  /**
   * Closes the drawer: syncs `data-state` to start the exit transition and ends the modal
   * (scroll lock, background `inert`, `Escape`, focus restore) at once, after the modals open
   * inside the drawer. The panel and overlay
   * stay rendered and `inert` until the transition finishes, then get `hidden`.
   */
  close(event?: Event): void {
    if (!this.#connected) return;
    this.#close(stateReasonFor(event));
  }

  /** Closes only when the overlay itself (not its contents) is clicked. */
  closeOnBackdrop(event: MouseEvent): void {
    if (!this.#connected) return;
    if (event.target === this.#overlays.resolve()) this.#close("outside");
  }

  /** Starts the exit transition, reports a move, ends the modal, then defers `hidden`. */
  #close(reason: StateReason): void {
    if (!this.#openState) return;
    // Moving onto another panel moves focus, whose listeners can close the drawer.
    this.#adoptPanel();
    this.#trap.dismissWithin(this.#panels.current, this.#overlays.current);
    if (!this.#connected || !this.#openState) return;
    this.#setState("closed");
    this.#writeOpenValue();
    this.#exit.announce(this.#leaving);
    if (this.#reporting) this.dispatch("close", { detail: { reason }, cancelable: false });
    // A subscriber can end this modal lifetime by disconnecting or reopen the drawer.
    if (!this.#connected || this.#isOpen) return;
    this.#trap.deactivate();
    // So can a listener on the focus the release moved.
    if (!this.#connected || this.#isOpen) return;
    const panel = this.#panels.current;
    if (panel?.isConnected) {
      this.#hideAfterTransition(panel);
      return;
    }
    this.#exit.stop();
    this.#writePanelHidden(true);
    this.#writeOverlayHidden(true);
  }

  /**
   * Writes `data-placement` from the current `placement` value.
   *
   * @stimeoRenderRoot
   */
  #reflectPlacement(): void {
    this.#panels.each((panel) => this.#placementLease.write(panel, this.#placement));
  }

  /**
   * Moves onto the panel that is now first and says whether it changed. The new panel and the
   * companion overlay take the controller's held state and the earlier panel is left closed.
   * The active modal trap moves onto the new panel in place when already active; without a
   * panel it falls back to the overlay.
   */
  #adoptPanel(): boolean {
    if (!this.#connected || !this.#item.take()) return false;
    this.#exit.stop();
    this.#trap.dismissWithin(...this.#panels.earlier);
    this.#repair();
    // What a morph rendered is judged against the state declared before it.
    if (!this.#item.pending) this.#declared = this.#readDeclared();
    if (this.#openState) this.#item.whenSame(() => this.#holdTrap());
    // Takes back a `tabindex` kept on the earlier panel. A trap still held is the close's to release.
    else if (!this.#trap.active) this.#trap.deactivate();
    return true;
  }

  /** Takes the trap, or moves the one a report of the close still holds onto the current panel. */
  #holdTrap(): void {
    if (this.#trap.active) this.#trap.refreshContainer();
    else this.#trap.activate();
  }

  /**
   * Repairs the current panel and overlay without restarting the modal lifetime: open,
   * closed, or — while the exit transition runs — closed, rendered and `inert`.
   */
  #repair(): void {
    this.#overlays.resolve();
    this.#trap.dismissWithin(...this.#overlays.earlier);
    if (!this.#openState) this.#clearParts();
    if (this.#openLease.displaced(this.element) || this.#openLease.isOther(this.element)) {
      this.#writeOpenValue();
    }
    this.#reflectPlacement();
    this.#setState(this.#openState ? "open" : "closed");
    const hidden = !this.#openState && !this.#exit.pending;
    this.#writePanelHidden(hidden);
    this.#writeOverlayHidden(hidden);
    for (const { current } of [this.#panels, this.#overlays]) {
      if (current) this.#exit.cover(current);
    }
  }

  /**
   * Closes the modals open inside the current panel and overlay, both about to be hidden, and
   * moves focus out of them: to the trigger, or the nearest control when that one takes none.
   */
  #clearParts(): void {
    vacate(this.#trap, this.#triggers.resolve(), ...this.#leaving);
  }

  /** Validated placement (`left`/`right`/`top`/`bottom`), defaulting to `right`. */
  get #placement(): Placement {
    const value = this.placementValue;
    return value === "left" || value === "top" || value === "bottom" ? value : "right";
  }

  /** Syncs `data-state` on the panel and overlay together. */
  #setState(state: "open" | "closed"): void {
    this.#openState = state === "open";
    this.#panels.each((panel, isCurrent) => this.#writeState(panel, isCurrent ? state : "closed"));
    this.#overlays.show((overlay, isCurrent) =>
      this.#writeState(overlay, isCurrent ? state : "closed"),
    );
  }

  /** Writes `data-state` on a panel or overlay, through the lease that gives it back. */
  #writeState(element: HTMLElement, state: "open" | "closed"): void {
    this.#stateLease.write(element, state);
  }

  /** Writes `hidden` on a panel or overlay, through the lease that gives it back. */
  #writeHidden(element: HTMLElement, hidden: boolean): void {
    this.#hiddenLease.write(element, hidden ? "" : null);
  }

  /** Writes `hidden` on the panel; an earlier one still held is hidden. */
  #writePanelHidden(hidden: boolean): void {
    this.#panels.each((panel, isCurrent) => this.#writeHidden(panel, isCurrent ? hidden : true));
  }

  /** Writes `hidden` on the overlay; an earlier one still held is hidden. */
  #writeOverlayHidden(hidden: boolean): void {
    this.#overlays.show((overlay, isCurrent) =>
      this.#writeHidden(overlay, isCurrent ? hidden : true),
    );
  }

  /** Fully reflects the closed state up front; `connect()` normalizes to it before any open. */
  #applyClosedState(): void {
    this.#setState("closed");
    this.#writePanelHidden(true);
    this.#writeOverlayHidden(true);
  }

  /**
   * Applies `hidden` once the panel's close transition ends, so the exit slide can play;
   * until then the panel and overlay are `inert`. The shared tail hides synchronously for
   * 0ms transitions and supplies a bounded fallback when the browser emits no terminal event.
   */
  #hideAfterTransition(panel: HTMLElement): void {
    this.#exit.begin(panel, this.#leaving, () => this.#applyHidden());
  }

  /** What stays rendered while the drawer leaves: the panel and the overlay it has. */
  get #leaving(): HTMLElement[] {
    return [this.#panels.current, this.#overlays.current].filter((part) => part !== null);
  }

  /**
   * Runs once the close transition has finished: applies `hidden` to the panel and overlay.
   * The trap was released when closing started; a `tabindex` it kept on a panel that still
   * held focus then is taken back here, now that the panel can no longer hold it.
   */
  #applyHidden(): void {
    this.#writePanelHidden(true);
    this.#writeOverlayHidden(true);
    this.#trap.deactivate();
  }

  /** Whether the drawer is open, retained even while no panel target resolves. */
  get #isOpen(): boolean {
    return this.#openState;
  }
}
