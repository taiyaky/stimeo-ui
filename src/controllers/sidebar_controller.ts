import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { ExitTail } from "../utils/exit_tail";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { isConcealed, vacate } from "../utils/retreat_focus";
import { readLocalStorage, writeLocalStorage } from "../utils/safe_storage";
import { ShownItem } from "../utils/shown_item";
import { type StateReason, stateReasonFor } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";

/** Current responsive mode, driven by a `min-width` media query. */
type Mode = "inline" | "overlay";

/**
 * Headless, accessible **responsive collapsible sidebar** behavior.
 *
 * Markup contract (identifier: `stimeo--sidebar`):
 *   <div data-controller="stimeo--sidebar"
 *        data-stimeo--sidebar-breakpoint-value="768"
 *        data-stimeo--sidebar-key-value="main-nav">
 *     <header>
 *       <button data-stimeo--sidebar-target="trigger"
 *               data-action="click->stimeo--sidebar#toggle"
 *               aria-expanded="true" aria-controls="app-sidebar">Menu</button>
 *     </header>
 *     <div data-stimeo--sidebar-target="backdrop"
 *          data-action="click->stimeo--sidebar#close" hidden></div>
 *     <aside id="app-sidebar" data-stimeo--sidebar-target="panel"
 *            aria-label="Main" data-mode="inline" data-state="expanded">
 *       <nav aria-label="…">…</nav>
 *     </aside>
 *   </div>
 *   <main>…</main>   <!-- a body-level sibling so it can be made inert in overlay -->
 *
 * No dedicated APG pattern: the base is **Disclosure** (the trigger's
 * `aria-expanded` controls the panel's expanded state) and, *below* the
 * `breakpoint`, it borrows the **Dialog (Modal)** focus behavior via the shared
 * `FocusTrap`.
 *
 * Above the breakpoint it is an **inline**, non-modal element that toggles
 * `expanded`↔`collapsed` (a rail), persisting that preference in `localStorage`.
 * Below it, it becomes an **overlay** off-canvas panel: opening activates the
 * trap (focus move, `Tab` cycle, `Escape`, body scroll lock, background `inert`,
 * focus restore); closing releases the trap and returns focus at once, and defers only
 * `hidden` until the exit transition ends (synchronously when there is none). Until then
 * the panel and backdrop stay rendered and `inert`: they take no focus and no pointer
 * input, `Escape` reaches the layer beneath, and opening again is an opening like any
 * other.
 *
 * @remarks
 * Behavior only — rail width, slide, and backdrop are the consumer's CSS, keyed
 * off `data-mode` (`inline`/`overlay`) and `data-state`. `aria-expanded` is an
 * abstract "is the panel expanded" flag, independent of the visual difference
 * between an inline collapsed rail (still in the DOM) and an overlay closed panel
 * (`hidden`/off-canvas). The `role="dialog"` semantics are intentionally **not**
 * applied — the sidebar stays an `<aside>`/`<nav>` landmark and only borrows the
 * modal *behavior*, because `role="dialog"` would replace that landmark.
 * The collapsed preference persists across Turbo navigations and full reloads;
 * the transient overlay-open state never persists: a page Turbo restores from its
 * cache connects with the overlay closed, so "back/forward" never restores a
 * stuck-open menu, whenever the copy was taken. A page that stays keeps an open overlay
 * open, through `turbo:before-cache` (which Turbo also dispatches on pages that stay) and
 * through a reconnect of the same instance (an in-page move, a `data-turbo-permanent`
 * element carried to the next page), which takes the trap again, and through a Turbo
 * morph, also one that moves the element of the controller on the page. The `collapsed` Value
 * only seeds a connect that neither a saved preference nor the panel's `data-state` decides.
 *
 * A Turbo morph leaves the overlay open and the rail as the user left them while the panel stands
 * for the same item: it has the same `id` (or `data-value`), or neither before nor after and the
 * same words, links and values of the server's. A panel put in its place without a morph is told
 * the same way. Where Turbo brings another panel, the overlay closes and the rail starts over as on
 * a page load. Where the server renders the panel `hidden` and did not before, the overlay closes,
 * and where it renders another rail state than before, in `data-state` or else in the `collapsed`
 * Value, the rail follows. A preference saved under `key` wins over what the server renders for the
 * rail. None of these moves is reported, and focus goes back as on any close.
 *
 * Each move of the panel's expanded state is reported: `stimeo--sidebar:open`
 * and `stimeo--sidebar:close` dispatch
 * `{ reason: StateReason, mode: "inline" | "overlay" }` — `mode` tells an
 * inline expand/collapse from an overlay open/close — as soon as `data-state`
 * and `aria-expanded` are written, without waiting for the exit transition. A
 * responsive mode change re-derives the state instead of the user moving it, so
 * it reports `stimeo--sidebar:reconcile` with
 * `{ mode: "inline" | "overlay", open: boolean }` and no reason; so does a `key`
 * rewritten after connect whose saved preference moves the inline rail, both also where a
 * morph moved the element with that change. All three are
 * informational, so none is cancelable. A call that leaves the state where it
 * already was, the normalization in {@link connect}, the reconciliation that
 * follows panel, trigger or backdrop churn, and {@link disconnect} are all silent,
 * and after {@link disconnect} the actions do nothing until the controller connects
 * again. A close the backdrop asked for reports
 * `"outside"`: the backdrop carries no action of its own, so
 * {@link SidebarController.close | close} is what the consumer wires onto it and it
 * recognises that target.
 */
export class SidebarController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["trigger", "panel", "backdrop"];
  static override values = {
    breakpoint: { type: Number, default: 768 },
    key: { type: String, default: "" },
    collapsed: { type: Boolean, default: false },
  };

  static valueConstraints = {
    breakpoint: NUMBER_BOUNDS.nonNegative,
  } satisfies NumberValueConstraints<typeof SidebarController.values>;
  static actions = ["close", "open", "toggle"] as const;
  static events = ["close", "open", "reconcile"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly panelTarget: HTMLElement;
  declare readonly panelTargets: HTMLElement[];
  declare readonly backdropTargets: HTMLElement[];

  declare breakpointValue: number;
  declare keyValue: string;
  declare collapsedValue: boolean;

  /** The panel that carries the mode and the state, and the earlier ones not given back yet. */
  readonly #panels = new HeldTarget(
    this,
    "panel",
    () => this.panelTargets,
    (panel) => {
      this.#hiddenLease.return(panel);
      this.#modeLease.return(panel);
      this.#stateLease.return(panel);
    },
  );
  /** The backdrop shown with the overlay, and the earlier ones not given back yet. */
  readonly #backdrops = new HeldTarget(
    this,
    "backdrop",
    () => this.backdropTargets,
    (backdrop) => {
      this.#hiddenLease.return(backdrop);
      this.#stateLease.return(backdrop);
      this.#exit.release(backdrop);
    },
  );
  /** The trigger focus falls back to, and the earlier ones not given back yet. */
  readonly #triggers = new HeldTarget(
    this,
    "trigger",
    () => this.triggerTargets,
    (trigger) => this.#expandedLease.return(trigger),
  );

  /** Owns the overlay modal side effects; Escape closes, focus falls to trigger. */
  readonly #trap = new FocusTrap(() => this.#panels.current ?? this.panelTarget, {
    onDismiss: () => this.#closeOverlay("container"),
    onEscape: () => this.#closeOverlay("escape"),
    backdrop: () => this.#backdrops.current,
    fallbackFocus: () => this.#triggers.current,
  });

  /** Current responsive mode. */
  #mode: Mode = "inline";
  /** The mode connecting took or reported last, which a pass that a move resumes compares with. */
  #reportedMode: Mode = "inline";
  /** Persisted inline preference: whether the rail is collapsed. */
  #collapsed = false;
  /** The matched media query (`min-width: breakpoint`), watched for mode changes. */
  #mql: MediaQueryList | null = null;
  /** The change listener on the matched query; a new breakpoint releases it first. */
  readonly #mediaListeners = new ListenerSet();
  /** Exact normalized query currently represented by the active media-query listener. */
  #mqlQuery: string | null = null;
  /**
   * Runs the exit transition of an overlay that has closed: the panel and backdrop stay
   * rendered and `inert` until it ends, then get `hidden`.
   */
  readonly #exit = new ExitTail(this.identifier);
  /** Distinguishes dynamic target churn from callbacks around controller teardown. */
  #connected = false;

  /** The storage key last read, so a `key` callback naming it again reads nothing. */
  #storageKeyRead: string | null = null;

  /** The `aria-expanded` last written, for a trigger that arrives or stays. */
  #overlayOpen = false;
  /** The backdrop's `data-state` and `hidden` as last written, for one that arrives or stays. */
  readonly #backdrop: { state: "open" | "closed"; hidden: boolean } = {
    state: "closed",
    hidden: true,
  };
  /** Borrows `aria-expanded` on each trigger, to give back when one stops being the target. */
  readonly #expandedLease = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Borrows `data-state` on each panel and backdrop, for the same return. */
  readonly #stateLease = new AttributeLease<HTMLElement>("data-state", this);
  /** Borrows `hidden` on each panel and backdrop, for the same return. */
  readonly #hiddenLease = new SurfaceLease(this, (part) =>
    vacate(this.#trap, this.#triggers.current, part),
  );
  /** Borrows `data-mode` on each panel, for the same return. */
  readonly #modeLease = new AttributeLease<HTMLElement>("data-mode", this);
  /**
   * Settles once on what a Turbo morph brought. Where the morph also moved the element, the
   * callbacks of its Values were not heard, so a mode or a saved rail they moved is reported here.
   */
  readonly #morphs = new MorphRenderWatcher(
    () => {
      this.#settle();
      this.keyValueChanged();
      if (this.#mode !== this.#reportedMode) this.#reportReconcile();
    },
    { acrossMoves: true },
  );
  /** Starts the sidebar over once Turbo made another item of its panel. */
  readonly #item = new ShownItem(this.#panels, () => this.#startOver());
  /** Tells a move of the element within the page from its detach. */
  readonly #gate = new DetachGate();
  /** The rail state the server declared last: whether it renders it collapsed. */
  #declared = false;
  /** Whether the server rendered the panel hidden last. */
  #rendersHidden = true;

  /**
   * Whether this instance has connected before. A reconnect is an in-page move or a
   * `data-turbo-permanent` element carried to the next page; a page Turbo restores from its
   * cache connects new instances.
   */
  #lived = false;

  /**
   * Restores the inline preference and starts the overlay closed, silently. A reconnect of
   * this instance that finds its overlay still open in overlay mode keeps it open, with the
   * trap it holds after a move within the page and one it takes again otherwise. A copy of the
   * page taken during an exit transition carries that transition's `inert`, which is given back.
   */
  override connect(): void {
    const isMoved = this.#gate.pending;
    this.#gate.cancel();
    this.#trap.connect();
    this.#connected = true;
    for (const held of [this.#item, this.#backdrops, this.#triggers]) held.connect();
    for (const element of [...this.panelTargets, ...this.backdropTargets]) {
      this.#exit.release(element);
    }
    const isResuming = this.#morphs.isResuming(this.element);
    // A `key` that a morph rewrote as it moved the element is left to the pass that resumes.
    if (!isResuming || this.#storageKey === this.#storageKeyRead) {
      this.#storageKeyRead = this.#storageKey;
      this.#collapsed = isMoved ? this.#savedOr(this.#collapsed) : this.#restoreCollapsed();
    }
    this.#mqlQuery = this.#breakpointQuery;
    this.#mql = this.#matchBreakpoint(this.#mqlQuery);
    if (this.#mql) this.#mediaListeners.add(this.#mql, "change", this.#onMediaChange);
    const mode = this.#computeMode();
    if (isMoved && mode === "inline") this.#shutOverlay();
    const panel = this.#panels.current;
    const startsOpen =
      panel && !isMoved ? panel.getAttribute("data-state") === "open" : this.#overlayOpen;
    const resume =
      this.#lived && this.#isOverlay && mode === "overlay" && startsOpen && !this.#isConcealed;
    this.#lived = true;
    if (resume) {
      this.#overlayOpen = true;
      if (!this.#trap.active) this.#trap.activate();
    } else {
      this.#applyMode(mode, false);
    }
    // A listener of a modal closed there, or of a focus move, can turn the controller off.
    if (!this.#connected) return;
    if (!isResuming) this.#reportedMode = this.#mode;
    this.#morphs.observe(this.element);
    if (isMoved) {
      this.#settle();
      // An overlay in content of the page that is away started closed above.
      this.#item.whenSame(() => this.#trap.refreshContainer());
    } else {
      this.#item.observe(this.element);
      this.#readRendered();
    }
  }

  /**
   * Releases the listeners and reverts the modal side effects, which go on where the element
   * only moves within the page.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#mediaListeners.dispose();
    this.#mql = null;
    this.#mqlQuery = null;
    this.#exit.stop();
    // An element Turbo carries to the next page leaves the document on the way.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#end());
    else this.#end();
  }

  /** Reverts the modal side effects with the connection, without moving focus. */
  #end(): void {
    this.#item.disconnect();
    this.#trap.disconnect(this);
  }

  /**
   * Whether the server renders the rail collapsed: on the panel, or by the `collapsed` Value.
   *
   * @stimeoRuntimeOnly `collapsed` is what the server declares, which seeds a first render and
   *   counts again where a morph changes it; the state shown in between is the user's.
   */
  #readDeclared(): boolean {
    const panel = this.#panels.current;
    const state = panel && this.#stateLease.served(panel);
    return state === "collapsed" || (state !== "expanded" && this.collapsedValue);
  }

  /** Takes note of what the server renders: the rail state, and whether the panel is hidden. */
  #readRendered(): void {
    this.#declared = this.#readDeclared();
    const panel = this.#panels.current;
    if (panel) this.#rendersHidden = this.#hiddenLease.served(panel) !== null;
  }

  /** The preference saved under `key`, or `collapsed` without one. */
  #savedOr(collapsed: boolean): boolean {
    return this.#readStoredCollapsed(this.#storageKey) ?? collapsed;
  }

  /**
   * Settles on what a Turbo morph brought: what the server renders where that is another than
   * before, and the state this instance holds otherwise, silently.
   */
  #settle(): void {
    const before = this.#declared;
    const wasHidden = this.#rendersHidden;
    this.#readRendered();
    if (this.#declared !== before) this.#collapsed = this.#savedOr(this.#declared);
    if (this.#rendersHidden && !wasHidden) this.#shutOverlay();
    this.#repair();
  }

  /** Starts over for another panel, silently: the overlay closed, the rail as on a page load. */
  #startOver(): void {
    this.#collapsed = this.#savedOr(this.#declared);
    this.#shutOverlay();
    this.#repair();
  }

  /** Closes an open overlay for the page: silently, with no exit transition. */
  #shutOverlay(): void {
    if (!this.#isOverlayOpen) return;
    this.#trap.dismissWithin(this.#panels.current, this.#backdrops.current);
    if (!this.#connected || !this.#isOverlayOpen) return;
    this.#setOverlayClosedImmediate();
    this.#trap.deactivate();
  }

  /** Judges what the page changed in this task before an action moves the state. */
  #settleNow(): void {
    if (this.#morphs.pending) this.#settle();
    this.#adoptPanel();
    this.#item.settle();
    // Whatever moved it last, the state is now the current panel's, or the next one's to come.
    this.#panels.renew();
  }

  /**
   * Applies the retained state to the panel that is now first.
   */
  panelTargetConnected(_panel: HTMLElement): void {
    this.#adoptPanel();
  }

  /**
   * Gives a panel that no longer resolves as a target its own `data-mode`, `data-state` and
   * `hidden` back — after `disconnect()` too, since dropping the identifier leaves the element
   * on the page. The overlay state is transferred when the first panel changes, which ends an
   * exit transition running on the earlier one and gives its `inert` back.
   */
  panelTargetDisconnected(panel: HTMLElement): void {
    this.#panels.depart(panel);
    this.#adoptPanel();
  }

  /** Reflects the expanded state onto a trigger that arrives in front of the others. */
  triggerTargetConnected(): void {
    if (this.#connected) this.#reflectExpanded();
  }

  /**
   * Gives a trigger that no longer resolves as the target its own `aria-expanded` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and,
   * while connected, reflects the expanded state onto the trigger left.
   */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#triggers.depart(trigger);
    if (this.#connected) this.#reflectExpanded();
  }

  /** Reflects the overlay state onto a backdrop that arrives in front of the others. */
  backdropTargetConnected(): void {
    if (this.#connected) {
      this.#reflectBackdrop();
      this.#item.whenSame(() => this.#trap.refreshContainer());
    }
  }

  /**
   * Gives a backdrop that no longer resolves as the target its own `data-state`, `hidden` and
   * `inert` back — after `disconnect()` too — and, while connected, reflects the overlay state
   * onto the backdrop left.
   */
  backdropTargetDisconnected(backdrop: HTMLElement): void {
    this.#backdrops.depart(backdrop);
    if (this.#connected) {
      this.#reflectBackdrop();
      this.#item.whenSame(() => this.#trap.refreshContainer());
    }
  }

  /**
   * Rebinds responsive observation when `breakpoint` changes at runtime.
   *
   * Stimulus calls value callbacks before `connect()`, so the connected guard
   * prevents an eager subscription. Equivalent normalized queries retain the
   * existing listener instead of allocating duplicate `MediaQueryList` objects.
   */
  breakpointValueChanged(): void {
    if (!this.#connected) return;
    const query = this.#breakpointQuery;
    if (this.#mqlQuery === query) return;

    this.#mediaListeners.dispose();
    this.#mqlQuery = query;
    this.#mql = this.#matchBreakpoint(query);
    if (this.#mql) this.#mediaListeners.add(this.#mql, "change", this.#onMediaChange);
    const next = this.#computeMode();
    if (next !== this.#mode) this.#applyMode(next, true);
  }

  /**
   * Follows a `key` rewritten after connect. A preference saved under the new key is
   * applied — rendered and reported as `reconcile` inline, kept for the next inline
   * render in overlay — and without one the state stays. Nothing is copied or written.
   */
  keyValueChanged(): void {
    // `connect()` reads the initial key itself.
    if (!this.#connected) return;
    const key = this.#storageKey;
    if (key === this.#storageKeyRead) return;
    this.#storageKeyRead = key;
    const stored = this.#readStoredCollapsed(key);
    if (stored === null || stored === this.#collapsed) return;
    this.#collapsed = stored;
    if (this.#isOverlay) return;
    this.#applyInlineState(stored);
    this.#reportReconcile();
  }

  /** Toggles the panel: inline flips collapsed/expanded, overlay flips open/closed. */
  toggle(event?: Event): void {
    if (!this.#connected) return;
    this.#settleNow();
    const reason = stateReasonFor(event);
    if (this.#isOverlay) {
      this.#isOverlayOpen ? this.#closeOverlay(reason) : this.#openOverlay(reason);
    } else {
      this.#setCollapsed(!this.#collapsed, reason);
    }
  }

  /** Shows the panel (inline: expand; overlay: open). */
  open(event?: Event): void {
    if (!this.#connected) return;
    this.#settleNow();
    const reason = stateReasonFor(event);
    if (this.#isOverlay) this.#openOverlay(reason);
    else this.#setCollapsed(false, reason);
  }

  /** Hides the panel (inline: collapse; overlay: close). */
  close(event?: Event): void {
    if (!this.#connected) return;
    this.#settleNow();
    const reason = this.#closeReason(event);
    if (this.#isOverlay) this.#closeOverlay(reason);
    else this.#setCollapsed(true, reason);
  }

  /**
   * Reads why a close happened. The backdrop has no action of its own — the
   * consumer wires this one onto it — so the shared `"outside"` vocabulary is
   * only reachable by recognising that target here.
   */
  #closeReason(event?: Event): StateReason {
    if (event && event.currentTarget === this.#backdrops.current) return "outside";
    return stateReasonFor(event);
  }

  // --- Mode handling ---------------------------------------------------------

  /**
   * Re-renders the closed/default state for `mode` and records it.
   *
   * @param report - Whether the mode change is one the consumer can observe: a
   *   viewport change re-derives the state under them, the connect-time baseline
   *   does not.
   */
  #applyMode(mode: Mode, report: boolean): void {
    if (mode === "overlay") {
      const from = this.#mode;
      this.#clearPanel();
      // A listener of a modal closed there, or of the focus move, can have changed it already.
      if (this.#mode !== from) return;
    }
    this.#mode = mode;
    this.#reflectMode();
    if (mode === "inline") {
      this.#overlayOpen = false;
      // Drop any overlay residue, then render the persisted rail state. The connect-time
      // baseline releases nothing: the trap is inactive then, and a tabindex it kept on a
      // panel that held focus is the trap's to keep across an in-page move.
      this.#exit.stop();
      if (report) this.#trap.deactivate({ restoreFocus: false });
      this.#writePanelHidden(false);
      this.#hideBackdrop();
      this.#applyInlineState(this.#collapsed);
    } else {
      // Overlay always starts closed; never auto-open on a mode switch.
      this.#setOverlayClosedImmediate();
    }
    if (report) this.#reportReconcile();
  }

  /**
   * Closes the modals open inside the panel, about to be hidden, and moves focus out of it: to
   * the trigger, or the nearest control when that one takes none.
   */
  #clearPanel(): void {
    vacate(this.#trap, this.#triggers.current, this.#panels.current);
  }

  /** Writes `data-mode` on the panel and on an earlier one still held. */
  #reflectMode(): void {
    this.#panels.each((panel) => this.#modeLease.write(panel, this.#mode));
  }

  /**
   * Writes the state this instance holds, silently: the mode, and the overlay as open, leaving
   * or closed — rendered while open, rendered and `inert` while the exit transition runs — or
   * the inline rail.
   */
  #repair(): void {
    const panel = this.#panels.current;
    if (!panel) return;
    if (this.#mode === "inline") {
      this.#applyMode("inline", false);
      return;
    }
    this.#reflectMode();
    this.#setOverlayState(this.#overlayOpen ? "open" : "closed");
    const hidden = !this.#overlayOpen && !this.#exit.pending;
    this.#writePanelHidden(hidden);
    this.#writeBackdropHidden(hidden);
    this.#exit.cover(panel);
    this.#coverBackdrop();
    this.#reflectExpanded();
  }

  /** Reports a state the controller re-derived rather than one the user moved. */
  #reportReconcile(): void {
    this.#reportedMode = this.#mode;
    this.dispatch("reconcile", {
      detail: { mode: this.#mode, open: this.#isExpanded },
      cancelable: false,
    });
  }

  /**
   * Transfers the retained state to the first panel and says whether the panel changed. The
   * earlier panel is left closed. An open overlay keeps its place in the trap and Escape
   * stacks and its opener while the panel is absent. Its backdrop is hidden until there is a
   * panel to display.
   */
  #adoptPanel(): boolean {
    if (!this.#connected || !this.#item.take()) return false;
    this.#showPanel();
    // What a morph rendered is judged against what the server rendered before it.
    if (!this.#item.pending) this.#readRendered();
    return true;
  }

  /** Shows the state on a panel that is now first, and closes the earlier ones. */
  #showPanel(): void {
    this.#exit.stop();
    if (this.#mode === "inline") {
      this.#applyMode("inline", false);
      return;
    }
    this.#trap.dismissWithin(...this.#panels.earlier);
    if (!this.#overlayOpen) this.#clearPanel();
    this.#reflectMode();
    if (this.#isOverlayOpen) {
      this.#writePanelHidden(false);
      if (this.#panels.current) {
        this.#setOverlayState("open");
        this.#writeBackdropHidden(false);
      } else {
        this.#hideBackdrop();
      }
      this.#item.whenSame(() => this.#trap.refreshContainer());
      return;
    }
    this.#setOverlayClosedImmediate();
    // Takes back a `tabindex` kept on the earlier panel. A trap still held is the close's to release.
    if (!this.#trap.active) this.#trap.deactivate();
  }

  readonly #onMediaChange = (event: MediaQueryListEvent): void => {
    const next: Mode = event.matches ? "inline" : "overlay";
    if (next !== this.#mode) this.#applyMode(next, true);
  };

  #computeMode(): Mode {
    return (this.#mql?.matches ?? true) ? "inline" : "overlay";
  }

  #matchBreakpoint(query = this.#breakpointQuery): MediaQueryList | null {
    if (typeof window.matchMedia !== "function") return null;
    return window.matchMedia(query);
  }

  // --- Inline (rail) ---------------------------------------------------------

  /** Sets, reflects, and persists the inline collapsed preference. */
  #setCollapsed(collapsed: boolean, reason: StateReason): void {
    if (collapsed === this.#collapsed) return;
    this.#collapsed = collapsed;
    if (!this.#adoptPanel()) this.#applyInlineState(collapsed);
    this.#report(!collapsed, reason);
    this.#persistCollapsed(collapsed);
  }

  /** Reflects the inline rail state onto the panel and trigger. */
  #applyInlineState(collapsed: boolean): void {
    this.#panels.each((panel, isCurrent) =>
      this.#writeState(panel, isCurrent && !collapsed ? "expanded" : "collapsed"),
    );
    this.#reflectExpanded();
  }

  // --- Overlay (off-canvas modal) -------------------------------------------

  /** Whether the content of the page that holds the panel is hidden or on its way out. */
  get #isConcealed(): boolean {
    const panel = this.#panels.current;
    return isConcealed(this.element, panel, [panel, this.#backdrops.current]);
  }

  /**
   * Opens the overlay: reveal it, commit a starting frame, then trap focus. In content of the
   * page that is hidden or on its way out it stays closed.
   */
  #openOverlay(reason: StateReason): void {
    this.#adoptPanel();
    if (this.#isOverlayOpen || this.#isConcealed) return;
    this.#exit.stop();
    const panel = this.#panels.current;
    if (panel) {
      this.#writePanelHidden(false);
      this.#writeBackdropHidden(false);
      // Commit the off-canvas frame so the enter transition has a starting frame.
      void panel.offsetWidth;
      this.#setOverlayState("open");
    }
    this.#overlayOpen = true;
    this.#reflectExpanded();
    this.#report(true, reason);
    // A subscriber may close it again from the handler above. Everything below
    // applies to a panel that is open; run it against a closed one and the modal
    // side effects have no path back — the later `close()` returns early.
    if (!this.#connected || !this.#isOverlayOpen) return;
    this.#adoptPanel();
    // Reopened from its own `close` event, the trap is still held, on the panel that closed.
    if (this.#trap.active) this.#trap.refreshContainer();
    else this.#trap.activate();
  }

  /**
   * Closes the overlay: close the modals open inside it, start the exit transition, release the
   * trap, defer the hide.
   */
  #closeOverlay(reason: StateReason): void {
    if (!this.#isOverlayOpen) return;
    this.#adoptPanel();
    this.#trap.dismissWithin(this.#panels.current, this.#backdrops.current);
    if (!this.#connected || !this.#isOverlayOpen) return;
    this.#overlayOpen = false;
    this.#setOverlayState("closed");
    this.#exit.announce(this.#leaving);
    this.#reflectExpanded();
    this.#report(false, reason);
    // A subscriber may reopen it from the handler above; hiding after the exit
    // transition would then apply `hidden` to a panel that is on screen.
    if (!this.#connected || this.#isOverlayOpen) return;
    this.#trap.deactivate();
    // So may a listener on the focus the release moved.
    if (!this.#connected || this.#isOverlayOpen) return;
    // A panel that took this one's place is closed as it is adopted.
    if (this.#adoptPanel()) return;
    const panel = this.#panels.current;
    if (panel) {
      this.#hideAfterTransition(panel);
      return;
    }
    this.#exit.stop();
    this.#hideBackdrop();
  }

  /** Renders the overlay closed state up front (used when entering overlay mode). */
  #setOverlayClosedImmediate(): void {
    this.#overlayOpen = false;
    this.#setOverlayState("closed");
    this.#reflectExpanded();
    this.#writePanelHidden(true);
    this.#hideBackdrop();
  }

  /** Syncs `data-state` on the panel and backdrop together (overlay). */
  #setOverlayState(state: "open" | "closed"): void {
    this.#panels.each((panel, isCurrent) => this.#writeState(panel, isCurrent ? state : "closed"));
    this.#writeBackdropState(state);
  }

  /**
   * Applies `hidden` once the close transition ends so the exit slide can play; until then
   * the panel and backdrop are `inert`. The shared tail completes synchronously for 0ms
   * transitions and supplies a bounded fallback when the browser emits no terminal event.
   */
  #hideAfterTransition(panel: HTMLElement): void {
    this.#exit.begin(panel, this.#leaving, () => this.#applyOverlayHidden());
  }

  /** What stays rendered while the overlay leaves: the panel and the backdrop it has. */
  get #leaving(): HTMLElement[] {
    return [this.#panels.current, this.#backdrops.current].filter((part) => part !== null);
  }

  /**
   * Hides the panel and backdrop after the exit transition. The trap was released when
   * closing started; a `tabindex` it kept on a panel that still held focus then is taken
   * back here, now that the panel can no longer hold it.
   */
  #applyOverlayHidden(): void {
    this.#writePanelHidden(true);
    this.#hideBackdrop();
    this.#trap.deactivate();
  }

  /** Keeps the first backdrop `inert` for the rest of a running exit transition. */
  #coverBackdrop(): void {
    const backdrop = this.#backdrops.current;
    if (backdrop) this.#exit.cover(backdrop);
  }

  #hideBackdrop(): void {
    this.#writeBackdropState("closed");
    this.#writeBackdropHidden(true);
  }

  /** Writes `data-state` on a panel or backdrop, through the lease that gives it back. */
  #writeState(element: HTMLElement, state: string): void {
    this.#stateLease.write(element, state);
  }

  /** Writes `hidden` on a panel or backdrop, through the lease that gives it back. */
  #writeHidden(element: HTMLElement, hidden: boolean): void {
    this.#hiddenLease.write(element, hidden ? "" : null);
  }

  /**
   * Writes the panel's `hidden`. An earlier panel is hidden in overlay mode, where one panel
   * shows at a time, and stays in the page, collapsed, in inline mode.
   */
  #writePanelHidden(hidden: boolean): void {
    this.#panels.each((panel, isCurrent) =>
      this.#writeHidden(panel, isCurrent ? hidden : this.#isOverlay),
    );
  }

  /** Writes the backdrop's `data-state`, keeping it for a backdrop that arrives or stays. */
  #writeBackdropState(state: "open" | "closed"): void {
    this.#backdrop.state = state;
    this.#backdrops.show((backdrop, isCurrent) =>
      this.#writeState(backdrop, isCurrent ? state : "closed"),
    );
  }

  /** Writes the backdrop's `hidden`, keeping it for a backdrop that arrives or stays. */
  #writeBackdropHidden(hidden: boolean): void {
    this.#backdrop.hidden = hidden;
    this.#backdrops.show((backdrop, isCurrent) =>
      this.#writeHidden(backdrop, isCurrent ? hidden : true),
    );
  }

  /**
   * Writes the kept `data-state` and `hidden` onto the current backdrop, and the `inert` of a
   * running exit transition.
   */
  #reflectBackdrop(): void {
    this.#writeBackdropState(this.#backdrop.state);
    this.#writeBackdropHidden(this.#backdrop.hidden);
    this.#coverBackdrop();
  }

  // --- Shared helpers --------------------------------------------------------

  /**
   * Writes the current mode's `aria-expanded` onto the trigger, through its lease, and onto an
   * earlier one still held: each of them moves the same panel.
   */
  #reflectExpanded(): void {
    this.#triggers.show((trigger) =>
      this.#expandedLease.write(trigger, this.#isExpanded ? "true" : "false"),
    );
  }

  /** Reports a move of the expanded state, naming the mode it happened in. */
  #report(open: boolean, reason: StateReason): void {
    const detail = { reason, mode: this.#mode };
    if (open) this.dispatch("open", { detail, cancelable: false });
    else this.dispatch("close", { detail, cancelable: false });
  }

  /** Whether the panel currently counts as expanded in the mode it is in. */
  get #isExpanded(): boolean {
    return this.#isOverlay ? this.#isOverlayOpen : !this.#collapsed;
  }

  /**
   * Resolves the inline collapsed preference, in priority order:
   *   1. the persisted value (when a `key` is set and storage is readable),
   *   2. the current DOM `data-state` — so a Turbo cache restore / morph that
   *      reconnects over already-rendered markup keeps the live state (the DOM is
   *      the source of truth) even when no `key` / localStorage is available,
   *   3. the declared `collapsed` value.
   */
  #restoreCollapsed(): boolean {
    const stored = this.#readStoredCollapsed(this.#storageKey);
    if (stored !== null) return stored;
    const domState = this.#panels.current?.getAttribute("data-state");
    if (domState === "collapsed") return true;
    if (domState === "expanded") return false;
    return this.collapsedValue;
  }

  /** The preference saved under `key`, or `null` when there is none to read. */
  #readStoredCollapsed(key: string): boolean | null {
    if (!key) return null;
    const result = readLocalStorage(key);
    if (!result.ok || result.value === null) return null;
    return result.value === "1";
  }

  /** Persists the collapsed preference when a key is configured. */
  #persistCollapsed(collapsed: boolean): void {
    const key = this.#storageKey;
    if (!key) return;
    writeLocalStorage(key, collapsed ? "1" : "0");
  }

  /**
   * @stimeoRuntimeOnly `key` names the storage slot the collapsed state is saved under; the state
   *   itself comes from the user.
   */
  get #storageKey(): string {
    return this.keyValue ? `stimeo--sidebar:${this.keyValue}` : "";
  }

  /** Valid breakpoint CSS query, defaulting malformed or negative values to 768px. */
  get #breakpointQuery(): string {
    const value = this.#safeBreakpoint;
    const breakpoint = value;
    return `(min-width: ${breakpoint}px)`;
  }

  get #isOverlay(): boolean {
    return this.#mode === "overlay";
  }

  get #isOverlayOpen(): boolean {
    return this.#isOverlay && this.#overlayOpen;
  }
  /** Current `breakpoint` declaration resolved against its numeric contract. */
  get #safeBreakpoint(): number {
    return this.#numbers.read(
      this,
      "breakpoint",
      this.breakpointValue,
      SidebarController.values.breakpoint.default,
      SidebarController.valueConstraints.breakpoint,
    );
  }
}
