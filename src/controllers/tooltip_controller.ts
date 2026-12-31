import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { EscapeLayer } from "../utils/escape_layer";
import { isFocusWithin } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { SafeTimeout } from "../utils/safe_timeout";
import { observeScrollDismiss } from "../utils/scroll_dismiss";
import { type StateReason, stateReasonFor } from "../utils/state_reason";

/**
 * Headless, accessible **tooltip** behavior.
 *
 * Markup contract (identifier: `stimeo--tooltip`):
 *   <span data-controller="stimeo--tooltip">
 *     <button data-stimeo--tooltip-target="trigger" aria-describedby="tip"
 *             data-action="mouseenter->stimeo--tooltip#show
 *                          mouseleave->stimeo--tooltip#hide
 *                          focusin->stimeo--tooltip#show
 *                          focusout->stimeo--tooltip#hide">Save</button>
 *     <span id="tip" role="tooltip" data-stimeo--tooltip-target="content"
 *           data-action="mouseenter->stimeo--tooltip#show
 *                        mouseleave->stimeo--tooltip#hide" hidden>…</span>
 *   </span>
 *
 * Implements the WAI-ARIA APG **Tooltip** pattern and WCAG 2.2 SC 1.4.13
 * (hoverable / dismissible / persistent). The tooltip never receives focus and
 * holds no interactive content — for that use `stimeo--hover-card` or
 * `stimeo--popover`. The `aria-describedby` association is declared in the
 * consumer's markup; this controller only toggles visibility.
 *
 * @remarks
 * Behavior only — placement is the consumer's CSS (static) or the opt-in
 * `stimeo-ui/positioning` module (dynamic); this controller never imports it.
 *
 * Behavior provided:
 * - Show on `mouseenter`/`focusin`, hide on `mouseleave`/`focusout`, each gated by
 *   `showDelay`/`hideDelay` to prevent flicker.
 * - **Hoverable bridge**: binding show/hide on the content too means moving the
 *   pointer from trigger into the tooltip cancels the pending hide, so it stays up.
 * - **Persistent across input modalities**: focus and pointer presence are tracked
 *   separately, so leaving one does not hide while the other still requires the hint.
 * - **Dismissible**: while shown, the tooltip joins the shared `EscapeLayer`
 *   stack, so `Escape` dismisses it even when a hover (not focus) triggered it and
 *   focus is elsewhere. The resolver ignores an Escape already consumed by an
 *   inner handler and lets the most recently shown layer own the press, so one
 *   keypress closes exactly one layer.
 * - Visibility flips `hidden` and `data-state` (`open`/`closed`); the
 *   `aria-describedby` reference is always preserved.
 * - Opt-in **dismiss on scroll** (`closeOnScroll`): while shown, scrolling a tracked
 *   scroll-parent ancestor (or the window) hides the tooltip, the usual convention for
 *   anchored popups and useful for focus-triggered tooltips that a pointer-leave cannot
 *   dismiss. Off by default. Flipping it while the tooltip is shown wires or releases the
 *   dismissal in place.
 * - `showDelay` and `hideDelay` are read when a show or hide is requested: a pending one
 *   keeps the deadline it was scheduled with, and the next request reads the value then.
 * - The shown state survives a content replacement or absence. Actions resolve the
 *   current target before reading visibility; a replacement receives the retained state
 *   silently. Pending show/hide requests keep their deadlines across that absence.
 * - The logical shown state holds its Escape layer even without content, so Escape can
 *   close the pending surface once. Scroll dismissal is held only while content exists.
 *   When the page hides the current content itself, the next hide request, Escape or
 *   dismissing scroll releases both; content already reads hidden, so nothing is reported.
 * - A Turbo morph keeps a tooltip shown while an authored `id` or `data-value` identifies it, every
 *   present key matches, and the server repeats its `hidden`. A morph that brings another `hidden`
 *   decides the state, silently. Content with neither identity key starts hidden after each morph.
 *   The state stays with an element that moves within the page or is carried to the next one
 *   (`data-turbo-permanent`), unless the pointer or focus required it and the move took both away.
 *   Any other connection starts hidden.
 * - Visibility and `data-state` are borrowed attributes: a content element leaving the
 *   target scope receives its authored values, preserving later page writes. Same-scope
 *   moves and whole-root detaches keep them for the next connection.
 * - Each move of the shown state is reported: `stimeo--tooltip:open` and
 *   `stimeo--tooltip:close` dispatch `{ reason: StateReason }`, after the state
 *   attributes are written. The reason is taken from the event that started the
 *   move and survives the delay, so a `mouseleave` that hides `hideDelay` later
 *   still reports `"pointer"`. Both are informational, so neither is
 *   cancelable. A call that leaves the state where it already was, the
 *   normalization in {@link connect}, the shown content leaving the DOM, a state a
 *   morph brought, and {@link disconnect} are all silent.
 */
export class TooltipController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["trigger", "content"];
  static override values = {
    showDelay: { type: Number, default: 0 },
    hideDelay: { type: Number, default: 0 },
    closeOnScroll: { type: Boolean, default: false },
  };

  static valueConstraints = {
    showDelay: NUMBER_BOUNDS.timer,
    hideDelay: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof TooltipController.values>;
  static actions = ["hide", "show"] as const;
  static events = ["close", "open"] as const;

  declare readonly contentTargets: HTMLElement[];
  declare readonly showDelayValue: number;
  declare readonly hideDelayValue: number;
  declare readonly closeOnScrollValue: boolean;

  /** Registry whose pending timers are cancelled individually with their guard ids. */
  readonly #timers = new SafeTimeout();
  /** Escape-stack membership while shown; the shared resolver dismisses via it. */
  readonly #escapeLayer = new EscapeLayer();
  /** The id of the currently pending show timer, if any. */
  #pendingShow: number | null = null;
  /** The id of the currently pending hide timer, if any. */
  #pendingHide: number | null = null;
  /** Whether focus or the pointer currently requires the tooltip to persist. */
  #focusActive = false;
  #pointerActive = false;
  /** Cleanup for the dismiss-on-scroll listeners while shown, or `null`. */
  #stopScrollDismiss: (() => void) | null = null;
  /** The logical shown state, retained while its content target is absent. */
  #open = false;
  /** The reveal whose continuation may acquire Escape and scroll resources. */
  #revealToken: object | null = null;
  /** The content that shows the state, and the earlier ones not given back yet. */
  readonly #contents = new HeldTarget(
    this,
    "content",
    () => this.contentTargets,
    (content) => {
      // Its own visibility can hide a departing surface, so the state is read first.
      if (content === this.#contents.current) this.#open = this.#isVisible;
      this.#hidden.return(content);
      this.#state.return(content);
    },
  );
  /** Borrows authored visibility and state until the content leaves the target scope. */
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this);
  readonly #state = new AttributeLease<HTMLElement>("data-state", this);

  /** Whether state moves are reported: set once `connect()` settled the baseline. */
  #reporting = false;

  /** Tells an element that moves, whose state goes on, from one that leaves. */
  readonly #gate = new DetachGate();
  /** Settles once on what a morph brought. */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle());

  /**
   * Starts hidden with no stale timer or interaction state from a prior connection, or as it was
   * where the element only moved.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    const content = this.#contents.current;
    this.#gate.cancel();
    this.#reporting = false;
    this.#contents.connect();
    if (moved) {
      if (this.#contents.current !== content) this.#carry(this.#open);
      this.#settle();
      this.#recheckInteraction();
    } else {
      this.#resetInteractionState();
      this.#dismiss("api");
    }
    this.#morphs.observe(this.element);
    this.#reporting = true;
  }

  /**
   * Drops the scroll listeners, and the timers and the Escape-stack membership once the element
   * turns out not to be moving, so nothing outlives it.
   */
  override disconnect(): void {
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
   * Follows a runtime flip of `closeOnScroll` while the tooltip is shown, wiring or
   * releasing the scroll dismissal in place. A hidden tooltip holds nothing, so its next
   * reveal reads the declaration as it is then; the delivery Stimulus makes ahead of
   * `connect()` finds nothing held either.
   */
  closeOnScrollValueChanged(): void {
    if (this.#open) this.#syncScrollDismiss();
  }

  /** Applies the retained shown state to a newly available first content target. */
  contentTargetConnected(): void {
    if (this.#reporting) this.#adoptContent();
  }

  /**
   * Returns attributes only when the element leaves the target scope, including after
   * controller teardown. A same-scope move and a whole-root detach keep their leases.
   * While connected, any replacement receives the retained state without a new report.
   */
  contentTargetDisconnected(content: HTMLElement): void {
    this.#contents.depart(content);
    if (this.#reporting) this.#adoptContent();
  }

  /** Shows after `showDelay`, recording the focus/pointer reason supplied by an action event. */
  show(event?: Event): void {
    this.#adoptContent();
    const reason = stateReasonFor(event);
    this.#activateInteraction(event);
    this.#cancelHide();
    if (this.#isVisible || this.#pendingShow !== null) return;
    if (this.#safeShowDelay <= 0) {
      this.#reveal(reason);
      return;
    }
    this.#pendingShow = this.#timers.set(() => {
      this.#pendingShow = null;
      this.#reveal(reason);
    }, this.#safeShowDelay);
  }

  /**
   * Hides after `hideDelay` once no focus/pointer reason remains; eventless calls are
   * explicit. Content the page hid itself while this controller still holds its Escape
   * layer and scroll dismissal is hidden the same way, which releases them. Focus that goes
   * nowhere waits for the end of the task at least, since Chromium takes it off an element just
   * before the element leaves the page, and leaving reports nothing.
   */
  hide(event?: Event): void {
    this.#adoptContent();
    const reason = stateReasonFor(event);
    const interactionEnded = this.#deactivateInteraction(event);
    if (interactionEnded && this.#hasActiveInteraction) return;
    this.#cancelShow();
    if (!this.#hidable || this.#pendingHide !== null) return;
    const canBeLeaving = event?.type === "focusout" && !(event as FocusEvent).relatedTarget;
    if (this.#safeHideDelay <= 0 && !canBeLeaving) {
      this.#conceal(reason);
      return;
    }
    this.#pendingHide = this.#timers.set(() => {
      this.#pendingHide = null;
      this.#conceal(reason);
    }, this.#safeHideDelay);
  }

  /** Reveals the content, reports a move, and joins the Escape stack / scroll watcher. */
  #reveal(reason: StateReason): void {
    this.#adoptContent();
    const was = this.#isVisible;
    // Whatever left it shown, the state is now the current content's, or the next one's to come.
    this.#contents.renew();
    this.#open = true;
    const token = {};
    this.#revealToken = token;
    this.#reflect();
    if (!was && this.#reporting) this.dispatch("open", { detail: { reason }, cancelable: false });
    // A subscriber may hide the tooltip or tear the controller down from the handler
    // above, and both release it; a layer or a scroll dismissal taken after that
    // would belong to nothing shown.
    if (!this.#reporting) return;
    this.#adoptContent();
    if (this.#revealToken !== token) return;
    this.#hold();
  }

  /** Takes what shown content holds: its place on the Escape stack and the scroll dismissal. */
  #hold(): void {
    // No claims predicate: a shown hover hint is dismissible regardless of
    // where focus sits (WCAG 2.2 SC 1.4.13), so it always claims while shown.
    this.#escapeLayer.activate(document, {
      onDismiss: () => this.#dismiss("escape"),
      regions: () => [this.element],
    });
    this.#syncScrollDismiss();
  }

  /** Hides the content, reports a move, and leaves the Escape stack / scroll watcher. */
  #conceal(reason: StateReason): void {
    // The layer and the scroll dismissal are released whatever the DOM holds now,
    // so content missing from it never keeps them.
    this.#adoptContent();
    const was = this.#isVisible;
    this.#open = false;
    this.#release();
    this.#reflect();
    if (was && this.#reporting) this.dispatch("close", { detail: { reason }, cancelable: false });
  }

  /**
   * Shows the state again after a morph or a move. Another `hidden` of the server's on the
   * content is the state from then on, taken over silently. Content that has become another
   * item's in place starts hidden, whatever the server renders.
   */
  #settle(): void {
    const content = this.#contents.current;
    const isOther = content !== null && this.#hidden.isOther(content);
    if (!content || !(isOther || this.#hidden.displaced(content))) {
      this.#syncScrollDismiss();
      return;
    }
    this.#open = !content.hidden && !isOther;
    if (this.#open) this.#hold();
    else this.#release();
    this.#reflect();
  }

  /** Moves the state onto the content that is first, before an action reads it. */
  #adoptContent(): void {
    const open = this.#isVisible;
    if (this.#contents.take() || this.#contents.isOther) this.#carry(open);
  }

  /** Shows `open` on content that has just become current, or starts another item's hidden. */
  #carry(open: boolean): void {
    this.#open = open && !this.#contents.isOther;
    // A hidden state is no item's: the content has started over, and does so once.
    if (!this.#open) this.#contents.renew();
    this.#reflect();
    if (!this.#open) this.#release();
    else this.#syncScrollDismiss();
  }

  /** Writes the state onto the current content, and hides an earlier one. */
  #reflect(): void {
    this.#contents.each((content, isCurrent) => {
      const open = isCurrent && this.#open;
      this.#hidden.write(content, open ? null : "");
      this.#state.write(content, open ? "open" : "closed");
    });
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
   * @stimeoRuntimeOnly `closeOnScroll` decides whether the shown tooltip is dismissed on scroll;
   *   what is shown does not depend on it.
   */
  #syncScrollDismiss(): void {
    if (this.closeOnScrollValue && this.#contents.current && this.#open) {
      this.#stopScrollDismiss ??= observeScrollDismiss(this.element, () => this.#dismiss("scroll"));
      return;
    }
    this.#dropScrollDismiss();
  }

  /** Cancels pending timers and conceals immediately (shared Escape / scroll path). */
  #dismiss(reason: StateReason): void {
    this.#cancelTimers();
    this.#conceal(reason);
  }

  /** Records the modality whose enter/focus event requires the tooltip to stay visible. */
  #activateInteraction(event?: Event): void {
    if (event?.type === "mouseenter") this.#pointerActive = true;
    if (event?.type === "focusin") this.#focusActive = true;
  }

  /** Clears a modality on leave/blur and reports whether the event represented such a change. */
  #deactivateInteraction(event?: Event): boolean {
    if (event?.type === "mouseleave") {
      this.#pointerActive = false;
      return true;
    }
    if (event?.type === "focusout") {
      this.#focusActive = false;
      return true;
    }
    return false;
  }

  /** Discards interaction reasons at a lifecycle boundary. */
  #resetInteractionState(): void {
    this.#focusActive = false;
    this.#pointerActive = false;
  }

  /**
   * Hides silently where focus or the pointer required the tooltip and a move took both away. No
   * event reports that, and nothing else would ever hide it.
   */
  #recheckInteraction(): void {
    const wasRequired = this.#hasActiveInteraction;
    this.#focusActive &&= isFocusWithin(this.element);
    this.#pointerActive &&= this.element.matches(":hover");
    if (wasRequired && !this.#hasActiveInteraction) this.#dismiss("api");
  }

  /** Whether focus or pointer presence still requires a persistent tooltip. */
  get #hasActiveInteraction(): boolean {
    return this.#focusActive || this.#pointerActive;
  }

  /** Cancels the pending show and hide timers. */
  #cancelTimers(): void {
    this.#cancelShow();
    this.#cancelHide();
  }

  /** Cancels any pending show timer. */
  #cancelShow(): void {
    if (this.#pendingShow !== null) {
      this.#timers.clear(this.#pendingShow);
      this.#pendingShow = null;
    }
  }

  /** Cancels any pending hide timer. */
  #cancelHide(): void {
    if (this.#pendingHide !== null) {
      this.#timers.clear(this.#pendingHide);
      this.#pendingHide = null;
    }
  }

  /**
   * Current surface visibility, or the retained shown state while its target is absent, and while
   * a morph has put a `hidden` of the server's there that {@link #settle} has yet to answer.
   */
  get #isVisible(): boolean {
    const content = this.#contents.current;
    return content && !this.#hidden.displaced(content) ? !content.hidden : this.#open;
  }

  /**
   * Whether a hide has something to act on: the surface is shown, or a shown state
   * still owns Escape while the page hides or removes its content.
   */
  get #hidable(): boolean {
    return this.#isVisible || this.#open;
  }
  /** Current `showDelay` declaration resolved against its numeric contract. */
  get #safeShowDelay(): number {
    return this.#numbers.read(
      this,
      "showDelay",
      this.showDelayValue,
      TooltipController.values.showDelay.default,
      TooltipController.valueConstraints.showDelay,
    );
  }

  /** Current `hideDelay` declaration resolved against its numeric contract. */
  get #safeHideDelay(): number {
    return this.#numbers.read(
      this,
      "hideDelay",
      this.hideDelayValue,
      TooltipController.values.hideDelay.default,
      TooltipController.valueConstraints.hideDelay,
    );
  }
}
