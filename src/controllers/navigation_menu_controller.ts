import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { isAriaDisabled } from "../utils/aria_disabled";
import { isReservedArrowChord } from "../utils/arrow_step";
import { AttributeLease } from "../utils/attribute_lease";
import { ClickVerdicts } from "../utils/click_verdicts";
import { DetachGate } from "../utils/detach_gate";
import { claimsWhileFocusWithin, EscapeLayer } from "../utils/escape_layer";
import { ownerIndex, ownersOf } from "../utils/event_owner";
import { HeldTarget, isOwnTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { isRtl } from "../utils/logical_scroll";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { retreatFocus } from "../utils/retreat_focus";
import { SafeTimeout } from "../utils/safe_timeout";
import type { StateReason } from "../utils/state_reason";
import { SurfaceLease } from "../utils/surface_lease";
import { targetSelector } from "../utils/target_selector";

/**
 * Headless, accessible **navigation menu** behavior (disclosure navigation).
 *
 * Markup contract (identifier: `stimeo--navigation-menu`):
 *   <nav data-controller="stimeo--navigation-menu" aria-label="Main">
 *     <ul data-stimeo--navigation-menu-target="list">
 *       <li>
 *         <button data-stimeo--navigation-menu-target="trigger"
 *                 aria-expanded="false" aria-controls="nav-products"
 *                 data-action="click->stimeo--navigation-menu#toggle
 *                              keydown->stimeo--navigation-menu#onTriggerKeydown">
 *           Products
 *         </button>
 *         <div id="nav-products" data-stimeo--navigation-menu-target="panel" hidden>
 *           <a href="/a">Product A</a><a href="/b">Product B</a>
 *         </div>
 *       </li>
 *     </ul>
 *   </nav>
 *
 * Implements the WAI-ARIA APG **Disclosure** navigation pattern: each top-level
 * button toggles its sub-panel (`aria-expanded` + `hidden` synced), only one panel
 * is open at a time, and the panel content is a plain set of links (not a
 * `role="menu"`). Focus is **not** trapped — `Tab` moves through the links
 * naturally. `Escape` closes the open panel and returns focus to its trigger.
 * While a panel is open the nav is a layer on the shared `EscapeLayer`
 * stack; it claims a press only while focus is inside the nav or fell to the
 * body (a click on non-focusable panel content), so one keypress closes exactly
 * one layer. An outside click, or focus leaving the nav for a known external
 * destination, closes it. `ArrowLeft`/`ArrowRight` move focus between the
 * *navigable* triggers without rewriting `tabindex` (they keep their natural Tab
 * order); a modified press (`Alt`/`Ctrl`/`Meta`/`Shift`, e.g. the browser's
 * `Alt+←` history back) is left to the browser. `ArrowLeft`/`ArrowRight` follow
 * the writing direction of the optional `list` target, or of the root while there
 * is none. Hover open/close is opt-in via `openOnHover`.
 *
 * Every `panel` must be a **descendant of the nav element**: Stimulus resolves
 * targets within the controller's own scope, so a panel moved outside it (a
 * portal) never becomes a `panel` target and its trigger then opens nothing.
 *
 * By default the hover region is each trigger and its panel. An optional
 * `hoverArea` target widens it: mark a wrapper that contains **exactly one**
 * trigger (e.g. the `<li>` holding a top-level *link*, its disclosure button, and
 * its panel — the arrangement of the APG example
 * "Disclosure (Show/Hide) Navigation Menu with Top-Level Links") and hovering
 * anywhere over that wrapper opens the contained trigger's panel.
 * Wrapping several triggers at once (marking the whole `<ul>`, say) is not
 * supported: every hover over the area then resolves to the *first* contained
 * trigger. A trigger or panel inside a `hoverArea` defers to the wrapper (its own
 * edges stop scheduling open/close), so pointer movement within the area never
 * flickers the panel. Keep a trigger's panel inside its `hoverArea`: a panel left
 * outside simply falls back to the default two-region behavior — moving straight
 * across a shared edge never schedules a close (the leave handler checks
 * `relatedTarget`), and `hoverDelay` bridges the pointer's travel across an
 * actual gap. Targets added or removed **while connected** (e.g. a Turbo Stream
 * append) re-wire the hover listeners via Stimulus target callbacks; the same
 * callbacks also run during Stimulus teardown, so they no-op once disconnected.
 * Flipping `openOnHover` at runtime wires or unwires the listeners in place.
 * `hoverArea` has no effect unless `openOnHover` is enabled.
 *
 * Pointer-driven closing never hides focused content — hiding the panel would
 * take the focused link with it and drop focus to the body. So a hover *leave*
 * keeps the panel open while focus is inside it, and a hover *switch* to another
 * trigger returns focus to the outgoing trigger before hiding its panel. For the
 * same reason, while `openOnHover` is on, a click on a trigger whose hover region
 * the pointer currently occupies is a no-op: closing it would leave it unopenable
 * until the pointer left and re-entered (`mouseenter` does not re-fire in place).
 * `Escape` and outside clicks dismiss regardless.
 *
 * A Turbo morph leaves the open panel open, and focus in it, while the server renders the
 * `hidden` it rendered before; the panel's `id`, which `aria-controls` names anyway, tells that
 * it is the same one. A morph that brings another `hidden` decides the state, silently, and
 * brings `aria-expanded` in line; focus inside a panel it closes moves to the trigger. The state
 * stays with a nav element that moves within the page or is carried to the next one
 * (`data-turbo-permanent`); any other connection starts closed. A trigger or a panel that stops
 * being a target gets the `aria-expanded` or `hidden` its author wrote back.
 *
 * @remarks
 * Behavior only. Panel layout, mega-menu styling, and animation are the
 * consumer's CSS. Static placement is CSS; viewport-edge collision avoidance is
 * delegated to the opt-in `stimeo-ui/positioning` module. For an app command menu
 * with arrow roving and `role="menu"`, use `stimeo--menubar`.
 *
 * Each move of a panel's open state is reported: `stimeo--navigation-menu:open`
 * and `stimeo--navigation-menu:close` dispatch
 * `{ reason: StateReason, index: number, panel: HTMLElement }` — `index` is the
 * trigger's position in `triggerTargets` — after the state attributes are
 * written. Both are informational, so neither is cancelable. Switching panels
 * reports the outgoing `close` before the incoming `open`, both with the reason
 * that drove the switch. A call that leaves a panel where it already was, the
 * normalization in {@link connect}, target churn, a state a morph brought, and
 * {@link disconnect} are all silent.
 */
export class NavigationMenuController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["trigger", "panel", "hoverArea", "list"];
  static override values = {
    openOnHover: { type: Boolean, default: false },
    hoverDelay: { type: Number, default: 150 },
  };

  static valueConstraints = {
    hoverDelay: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof NavigationMenuController.values>;
  static actions = ["onTriggerKeydown", "toggle"] as const;
  static events = ["close", "open"] as const;

  declare readonly triggerTargets: HTMLElement[];
  declare readonly panelTargets: HTMLElement[];
  declare readonly hoverAreaTargets: HTMLElement[];
  declare readonly listTargets: HTMLElement[];

  declare openOnHoverValue: boolean;
  declare hoverDelayValue: number;

  /** Borrows `aria-expanded` on the triggers. */
  readonly #expanded = new AttributeLease<HTMLElement>("aria-expanded", this);
  /** Borrows `hidden` on the panels, which say what is open. */
  readonly #hidden = new SurfaceLease(this, (panel) =>
    retreatFocus(
      panel,
      this.triggerTargets.find((trigger) => this.#panelFor(trigger) === panel),
    ),
  );

  /** The row of triggers, whose writing direction the arrow keys follow. */
  readonly #lists = new HeldTarget(this, "list", () => this.listTargets);

  /** Open/close delay timers for hover mode; cleared together on disconnect. */
  readonly #hoverTimers = new SafeTimeout();

  /**
   * The hover listeners on the elements that were wired. Releasing the set reaches
   * exactly those elements (not a recomputed target snapshot), so a rebuild driven by
   * target churn can never strand a listener on an element that stopped being a target.
   */
  readonly #hoverListeners = new ListenerSet();

  /**
   * The trigger whose hover region the pointer currently occupies, if any. Only
   * the click semantics under `openOnHover` read it (see {@link toggle}).
   */
  #hoveredTrigger: HTMLElement | null = null;

  /**
   * Whether the controller is between `connect()` and `disconnect()`. Stimulus
   * disconnects the controller **before** disconnecting its targets, so the
   * target callbacks below also fire during teardown; without this flag their
   * rebuild would re-wire hover listeners onto an already-disconnected nav.
   */
  #connected = false;

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /** Escape-stack membership while any panel is open; the shared resolver dismisses via it. */
  readonly #escapeLayer = new EscapeLayer();

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /** The activation verdict the capture pass took for a click, with the triggers it judged. */
  readonly #clickVerdicts = new ClickVerdicts();
  /** Tells an element that moves, whose state goes on, from one that leaves. */
  readonly #gate = new DetachGate();
  /** Settles once on what a morph brought, and on triggers and panels that come and go. */
  readonly #settling = new MorphRenderWatcher(() => this.#settle());

  /**
   * Starts closed, with focus moved out of a panel the page shows, or as it was where the element
   * only moved, and registers the dismissal listeners.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    this.#gate.cancel();
    this.#connected = true;
    this.#lists.connect();
    if (moved) this.#settle();
    else this.#show(null);
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#settling.observe(this.element);
    this.#listeners.add(this.element, "click", this.#onClickCapture, { capture: true });
    this.#listeners.add(document, "click", this.#onOutsideClick, { capture: true });
    this.#listeners.add(this.element, "focusout", this.#onFocusOut);
    if (this.openOnHoverValue) this.#addHoverListeners();
    this.#reporting = true;
  }

  /**
   * Removes every listener taken while connected, and the pending hover timer and the stack
   * membership once the element turns out not to be moving.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#reporting = false;
    this.#listeners.dispose();
    this.#removeHoverListeners();
    this.#settling.disconnect();
    this.#gate.disconnected(this, () => {
      this.#escapeLayer.deactivate();
      this.#hoverTimers.clearAll();
    });
  }

  /**
   * Follows a runtime flip of `openOnHover` (a morph or a scripted attribute
   * change) by wiring or unwiring the hover listeners in place. Stimulus also
   * fires this once before `connect()`, which the `#connected` guard skips —
   * `connect()` owns the initial wiring.
   */
  openOnHoverValueChanged(): void {
    if (!this.#connected) return;
    if (this.openOnHoverValue) this.#addHoverListeners();
    else this.#removeHoverListeners();
  }

  /**
   * Re-wires hover listeners when a target is added after connect (Turbo Streams etc.), and
   * brings its pair in line.
   */
  triggerTargetConnected(): void {
    this.#rewireHoverListeners();
    this.#settling.schedule();
  }

  /** Re-wires hover listeners when a target is removed, which gets its `aria-expanded` back. */
  triggerTargetDisconnected(trigger: HTMLElement): void {
    this.#rewireHoverListeners();
    if (!isOwnTarget(this, this.triggerTargets, trigger)) this.#expanded.return(trigger);
    this.#settling.schedule();
  }

  /** Takes hold of the list when it arrives. */
  listTargetConnected(): void {
    this.#lists.resolve();
  }

  /** Lets go of a list that no longer resolves as the target. */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
  }

  /** See {@link NavigationMenuController.triggerTargetConnected}. */
  panelTargetConnected(): void {
    this.#rewireHoverListeners();
    this.#settling.schedule();
  }

  /** Re-wires hover listeners when a target is removed, which gets its `hidden` back. */
  panelTargetDisconnected(panel: HTMLElement): void {
    this.#rewireHoverListeners();
    if (!isOwnTarget(this, this.panelTargets, panel)) this.#hidden.return(panel);
    this.#settling.schedule();
  }

  /** See {@link NavigationMenuController.triggerTargetConnected}. */
  hoverAreaTargetConnected(): void {
    this.#rewireHoverListeners();
  }

  /** See {@link NavigationMenuController.triggerTargetDisconnected}. */
  hoverAreaTargetDisconnected(): void {
    this.#rewireHoverListeners();
  }

  /**
   * Toggles a trigger's panel (single-open). Bound via `data-action` (click).
   *
   * An explicit activation always wins over a scheduled hover open/close, so any
   * pending hover timer is dropped first — otherwise a close scheduled just
   * before the click would fire into the freshly opened panel.
   *
   * Under `openOnHover`, closing a panel the pointer itself is holding open is
   * refused: the pointer stays put, `mouseenter` does not re-fire, and the panel
   * would be unopenable until the pointer left and came back. Keyboard
   * activation (pointer elsewhere) still toggles it closed, and `Escape` and
   * outside clicks dismiss either way.
   *
   * A trigger that is `hidden`, natively `disabled` or `aria-disabled` (itself or
   * through an ancestor) never opens, whether this receives a DOM event of any
   * type or an explicit element: the refusal leaves an open panel open and reports
   * nothing, and only the pending hover timer is dropped, as for every explicit
   * activation. Nor does a trigger whose target lies inside a nested trigger that
   * refuses. A click keeps the verdict taken as it started, before the handlers
   * inside the nav element ran, when the trigger held its target then; a trigger that
   * verdict was not taken for, and anything else, is judged now. A panel already open
   * behind such a trigger still closes.
   */
  toggle(source: Event | HTMLElement): void {
    const { event, host, origin, reason } = actionSource(source);
    const trigger = host?.closest<HTMLElement>(targetSelector(this.identifier, "trigger"));
    if (!trigger || !this.triggerTargets.includes(trigger)) return;
    if (origin && origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element)
      return;
    this.#hoverTimers.clearAll();
    if (!this.#isExpanded(trigger)) {
      if (!this.#refuses(trigger, event, origin)) this.#openPanel(trigger, reason);
      return;
    }
    if (this.openOnHoverValue && this.#hoveredTrigger === trigger) return;
    this.#closePanel(trigger, reason);
  }

  /**
   * `ArrowLeft`/`ArrowRight` move focus between triggers (keeping Tab order).
   *
   * Only navigable triggers are destinations, so a `hidden` or disabled item
   * never swallows the press. A modified arrow belongs to the browser or OS
   * (`Alt+←`/`Alt+→` is history back/forward), and with no destination at all
   * (a single-trigger nav) the press is left to the page — `preventDefault()` is
   * called only when focus actually moves, keeping the scroll-suppression
   * contract honest.
   */
  onTriggerKeydown(event: KeyboardEvent): void {
    // A descendant widget that already claimed the key must not ALSO move the
    // trigger focus — composition depends on this yield. It runs ahead of the
    // modifier check, so a claimed press is yielded whether or not it carries a
    // modifier.
    if (event.defaultPrevented) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    if (isReservedArrowChord(event)) return;

    const current = event.currentTarget as HTMLElement;
    // The focused trigger stays in the ring even when it is not navigable
    // itself, so arrows still lead *out* of a trigger disabled while focused.
    const triggers = this.triggerTargets.filter(
      (trigger) => trigger === current || this.#isNavigable(trigger),
    );
    const index = triggers.indexOf(current);
    if (index === -1 || triggers.length < 2) return;

    event.preventDefault();
    // The trigger row owns direction; each trigger may carry its own independent dir.
    const forward = isRtl(this.#lists.resolve() ?? this.element) ? "ArrowLeft" : "ArrowRight";
    const step = event.key === forward ? 1 : -1;
    triggers[(index + step + triggers.length) % triggers.length]?.focus();
  }

  /**
   * Opens `trigger`'s panel, closing any other open panel first. Re-opening an
   * already-open panel only re-asserts the Escape layer: the close/open
   * round-trip would rewrite `aria-expanded` and `hidden` for no state change.
   *
   * Both callers have already judged the trigger: `toggle` — by a click's verdict from
   * before the handlers inside the nav element ran when that verdict was taken
   * for the trigger, and now otherwise — and the hover open, as its timer fires.
   */
  #openPanel(trigger: HTMLElement, reason: StateReason): void {
    if (this.#isExpanded(trigger)) {
      this.#syncEscapeLayer();
      return;
    }
    this.#closeAll(reason);
    const panel = this.#panelFor(trigger);
    if (!panel) return;
    this.#hidden.write(panel, null);
    this.#expanded.write(trigger, "true");
    this.#report("open", trigger, panel, reason);
    this.#syncEscapeLayer();
  }

  /**
   * Closes `trigger`'s panel, reflects the collapsed state, and reports a move. Focus inside the
   * panel goes to the trigger.
   */
  #closePanel(trigger: HTMLElement, reason: StateReason): void {
    const panel = this.#panelFor(trigger);
    if (panel) retreatFocus(panel, trigger);
    const was = this.#isExpanded(trigger);
    if (panel) this.#hidden.write(panel, "");
    this.#expanded.write(trigger, "false");
    if (was && panel) this.#report("close", trigger, panel, reason);
    this.#syncEscapeLayer();
  }

  /**
   * Closes every open panel and normalizes `aria-expanded="false"` on **all**
   * triggers, so a trigger whose panel was hidden by other means cannot keep
   * advertising an open panel.
   */
  #closeAll(reason: StateReason): void {
    for (const trigger of this.triggerTargets) this.#closePanel(trigger, reason);
  }

  /**
   * Brings every pair in line with the panel that is open: one the server has just opened, or the
   * one open so far. A panel that was not here before starts closed.
   */
  #settle(): void {
    const shown = this.panelTargets.filter(
      (panel) => !panel.hidden && this.#hidden.written(panel) !== undefined,
    );
    this.#show(shown.find((panel) => this.#hidden.displaced(panel)) ?? shown[0] ?? null);
  }

  /** Shows `open` alone, silently, with focus and open modals moved out of the panels it hides. */
  #show(open: HTMLElement | null): void {
    const pairs = this.triggerTargets.map((trigger) => [trigger, this.#panelFor(trigger)] as const);
    for (const [trigger, panel] of pairs) {
      if (panel && panel !== open) retreatFocus(panel, trigger);
    }
    for (const [trigger, panel] of pairs) {
      const isOpen = panel !== null && panel === open;
      if (panel) this.#hidden.write(panel, isOpen ? null : "");
      this.#expanded.write(trigger, String(isOpen));
    }
    // One that is open already keeps its place under the layers the user has opened over it.
    if (this.#isAnyOpen !== this.#escapeLayer.isActive) this.#syncEscapeLayer();
  }

  /** Names the panel that moved, so a subscriber does not have to re-derive it. */
  #report(
    name: "close" | "open",
    trigger: HTMLElement,
    panel: HTMLElement,
    reason: StateReason,
  ): void {
    if (!this.#reporting) return;
    const index = this.triggerTargets.indexOf(trigger);
    const detail = { reason, index, panel };
    if (name === "open") this.dispatch("open", { detail, cancelable: false });
    else this.dispatch("close", { detail, cancelable: false });
  }

  /**
   * Whether a trigger can receive arrow-key focus: not `hidden`, not a natively
   * `disabled` control (mirrors `toolbar`). CSS-only visibility cannot be
   * detected headlessly and stays the consumer's responsibility.
   *
   * **`aria-disabled="true"` stays reachable.** APG separates the attributes by
   * intent: `disabled` is for controls a neighbour makes inferable, while
   * `aria-disabled` marks one that must remain *discoverable* — and a nav
   * section the user cannot even arrow to is a section they cannot learn exists.
   * Opening is suppressed separately, so the trigger announces itself and does
   * nothing.
   */
  #isNavigable(trigger: HTMLElement): boolean {
    if (trigger.hasAttribute("hidden")) return false;
    return !(trigger as HTMLButtonElement | HTMLInputElement).disabled;
  }

  /**
   * Whether `trigger` refuses activation: it is out of reach (its own `hidden` or
   * native `disabled`) or `aria-disabled`, itself or through an ancestor, which
   * keeps it reachable but never opened.
   */
  #isActivationDisabled(trigger: HTMLElement): boolean {
    return !this.#isNavigable(trigger) || isAriaDisabled(trigger);
  }

  /**
   * Whether opening `trigger`'s panel is refused for `event`, or for `origin` — the
   * explicit element, or the trigger a hover landed on — when there is no event. A
   * click keeps the verdict its capture pass took, before the handlers inside
   * the nav element could change it, when `trigger` was among the triggers holding
   * its target. Otherwise — any other event, an explicit element, a hover, or a click
   * recorded without `trigger` — `trigger` itself and the triggers holding the event's
   * target, or `origin`, are judged now, and any one that refuses activation refuses
   * `trigger`. `trigger` is judged on its own because a handler can move the target
   * out of it before `toggle` runs.
   */
  #refuses(trigger: HTMLElement, event: Event | null, origin: Element | null): boolean {
    const recorded = this.#clickVerdicts.for(event, trigger);
    if (recorded !== undefined) return recorded;
    if (this.#isActivationDisabled(trigger)) return true;
    const target = event ? event.target : origin;
    return ownersOf(this.triggerTargets, target).some((owner) => this.#isActivationDisabled(owner));
  }

  /**
   * Aligns Escape-stack membership with the open state: joins (or re-asserts to
   * the top) while a panel is open, leaves once none is. Re-asserting when the
   * user switches panels is deliberate — the nav is again the newest layer. A render
   * of the page's is no such move, and {@link #show} leaves a layer that is there alone.
   */
  #syncEscapeLayer(): void {
    // A panel shown after the controller was turned off holds nothing: no Escape would end it.
    if (this.#connected && this.#isAnyOpen) {
      this.#escapeLayer.activate(document, {
        onDismiss: () => this.#closeAndRestore(),
        claims: claimsWhileFocusWithin(this.element),
        regions: () => [this.element],
      });
    } else {
      this.#escapeLayer.deactivate();
    }
  }

  /**
   * Closes any open panel and returns focus to its trigger (Escape path). A
   * pending hover open would otherwise re-open the panel the user just
   * dismissed, so the reservation is dropped with it.
   */
  #closeAndRestore(): void {
    const open = this.#openTrigger;
    if (!open) return;
    this.#hoverTimers.clearAll();
    this.#closePanel(open, "escape");
    open.focus();
  }

  /**
   * Judges a click on a trigger before the handlers inside the nav element
   * run, and records the verdict for the `toggle` the click goes on to reach: refused
   * when any trigger holding the target refuses activation, recorded with all of
   * those triggers. The click itself is left to run its course: a refused one opens
   * nothing, and nothing else is stopped.
   */
  readonly #onClickCapture = (event: MouseEvent): void => {
    const triggers = ownersOf(this.triggerTargets, event.target);
    this.#clickVerdicts.record(
      event,
      triggers,
      triggers.some((trigger) => this.#isActivationDisabled(trigger)),
    );
  };

  /** Closes panels when a click lands outside the nav element. */
  readonly #onOutsideClick = (event: MouseEvent): void => {
    if (this.#isAnyOpen && !this.element.contains(event.target as Node)) this.#closeAll("outside");
  };

  /**
   * Closes (without restoring focus) when focus leaves the nav for a known
   * external destination. A null/non-Node destination is indeterminate:
   * browsers use it for clicks on non-focusable content and for window
   * deactivation, so those never close the nav here (matching the popover
   * convention) — the outside-click handler decides pointer dismissal, and the
   * Escape stack's body-focus claim keeps keyboard dismissal working.
   */
  readonly #onFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || this.element.contains(next)) return;
    this.#closeAll("focus");
  };

  /**
   * Opens a trigger's panel after the hover delay (hover mode).
   *
   * @stimeoRuntimeOnly `hoverDelay` is the delay of the one hover timer this entry arms.
   */
  readonly #onPointerEnter = (event: Event): void => {
    const trigger = this.#triggerForHover(event.currentTarget as HTMLElement);
    if (!trigger) return;
    this.#hoveredTrigger = trigger;
    this.#hoverTimers.clearAll();
    this.#hoverTimers.set(() => this.#openFromHover(trigger), this.#safeHoverDelay);
  };

  /**
   * Closes the open panel after the hover delay (hover mode) — unless the
   * pointer moved directly into another part of the hover region (an adjacent
   * trigger, panel, or hoverArea): crossing a shared edge must not schedule a
   * spurious close, e.g. a hoverArea whose panel sits outside it as a sibling.
   *
   * @stimeoRuntimeOnly `hoverDelay` is the delay of the one hover timer this exit arms.
   */
  readonly #onPointerLeave = (event: Event): void => {
    const next = event instanceof MouseEvent ? event.relatedTarget : null;
    if (ownerIndex(this.#hoverElements, next) !== -1) return;
    this.#hoveredTrigger = null;
    this.#hoverTimers.clearAll();
    this.#hoverTimers.set(() => this.#closeFromHover(), this.#safeHoverDelay);
  };

  /**
   * Hover-driven open. Switching panels would hide the outgoing one, so focus
   * standing inside it is handed back to its trigger first: pointer movement
   * must never send focus to the body (the keyboard user would lose their
   * place). Focus outside the closing panel is left alone.
   */
  #openFromHover(trigger: HTMLElement): void {
    // Checked here, before the rescue below; `#openPanel` does not check again.
    // The rescue exists to get focus out of a panel that is about to be hidden;
    // when the destination refuses to open, nothing is hidden and moving focus
    // buys nothing — it just walks the caret out of a panel that stays open.
    // Reaching an `aria-disabled` trigger is what the attribute asks for, while
    // opening its panel is the activation it forbids. A hover lands on `trigger`,
    // so every trigger holding it is judged, an outer one included.
    if (this.#refuses(trigger, null, trigger)) return;
    const open = this.#openTrigger;
    if (open && open !== trigger && this.#holdsFocus(this.#panelFor(open))) open.focus();
    this.#openPanel(trigger, "pointer");
  }

  /**
   * Hover-driven close: skipped while focus sits inside the panel it would hide,
   * for the same no-focus-loss reason (cf. `hover_card`'s delayed close). The
   * panel then stays open until `Escape`, an outside click, or focus leaving the
   * nav dismisses it — all of which restore or keep focus deliberately.
   */
  #closeFromHover(): void {
    const open = this.#openTrigger;
    if (open && this.#holdsFocus(this.#panelFor(open))) return;
    this.#closeAll("pointer");
  }

  /** Whether `panel` exists and currently contains the focused element. */
  #holdsFocus(panel: HTMLElement | null): boolean {
    return panel?.contains(document.activeElement) ?? false;
  }

  /** Wires hover open/close on each hover element (opt-in). */
  #addHoverListeners(): void {
    for (const element of this.#hoverElements) {
      this.#hoverListeners.add(element, "mouseenter", this.#onPointerEnter);
      this.#hoverListeners.add(element, "mouseleave", this.#onPointerLeave);
    }
  }

  /** Releases the hover listeners from exactly the elements that were wired. */
  #removeHoverListeners(): void {
    this.#hoverListeners.dispose();
    this.#hoveredTrigger = null;
  }

  /**
   * Rebuilds the hover wiring from the current targets. Target callbacks call
   * this so items added or removed after connect (e.g. a Turbo Stream append)
   * participate in hover; releasing the wired set keeps the rebuild symmetric.
   * Stimulus fires those callbacks during teardown too, hence the `#connected`
   * guard — a rebuild after `disconnect()` would resurrect the listeners.
   */
  #rewireHoverListeners(): void {
    if (!this.#connected || !this.openOnHoverValue) return;
    this.#removeHoverListeners();
    this.#addHoverListeners();
  }

  /**
   * Elements that participate in hover: each `hoverArea`, plus every trigger and
   * panel **not** wrapped by one. A wrapped trigger/panel must defer to its
   * wrapper — its own mouseleave would otherwise schedule a close while the
   * pointer is still inside the area (mouseenter does not re-fire on the wrapper
   * when moving among its descendants), flickering the panel shut.
   */
  get #hoverElements(): HTMLElement[] {
    const areas = this.hoverAreaTargets;
    const covered = (element: HTMLElement): boolean => ownerIndex(areas, element) !== -1;
    return [
      ...areas,
      ...this.triggerTargets.filter((trigger) => !covered(trigger)),
      ...this.panelTargets.filter((panel) => !covered(panel)),
    ];
  }

  /**
   * Resolves the trigger for a hovered element: the trigger itself, the trigger
   * controlling a hovered panel, or the first trigger contained in a hovered
   * `hoverArea` wrapper.
   */
  #triggerForHover(element: HTMLElement): HTMLElement | null {
    if (this.triggerTargets.includes(element)) return element;
    if (this.panelTargets.includes(element)) {
      return this.triggerTargets.find((trigger) => this.#panelFor(trigger) === element) ?? null;
    }
    if (this.hoverAreaTargets.includes(element)) {
      return this.triggerTargets.find((trigger) => element.contains(trigger)) ?? null;
    }
    return null;
  }

  /** The panel controlled by `trigger` (matched by `aria-controls`/`id`). */
  #panelFor(trigger: HTMLElement): HTMLElement | null {
    const id = trigger.getAttribute("aria-controls");
    // Resolve against this controller's own panel targets (not a global id
    // lookup) so it stays scoped to this nav instance.
    return id ? (this.panelTargets.find((panel) => panel.id === id) ?? null) : null;
  }

  /** Whether `trigger`'s panel is currently expanded. */
  #isExpanded(trigger: HTMLElement): boolean {
    return trigger.getAttribute("aria-expanded") === "true";
  }

  /** The trigger whose panel is currently open, if any. */
  get #openTrigger(): HTMLElement | null {
    return this.triggerTargets.find((trigger) => this.#isExpanded(trigger)) ?? null;
  }

  /** Whether any panel is currently open. */
  get #isAnyOpen(): boolean {
    return this.#openTrigger !== null;
  }
  /** Current `hoverDelay` declaration resolved against its numeric contract. */
  get #safeHoverDelay(): number {
    return this.#numbers.read(
      this,
      "hoverDelay",
      this.hoverDelayValue,
      NavigationMenuController.values.hoverDelay.default,
      NavigationMenuController.valueConstraints.hoverDelay,
    );
  }
}
