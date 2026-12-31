import { Controller } from "@hotwired/stimulus";
import { actionSource } from "../utils/action_source";
import { announce } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { removeDismissed } from "../utils/dismissed_items";
import { ownerOf } from "../utils/event_owner";
import { ExitCover } from "../utils/exit_cover";
import { isFocusWithin } from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { HoverRecheck } from "../utils/hover_recheck";
import { KeyedTimers } from "../utils/keyed_timers";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { PausableTimers } from "../utils/pausable_timers";
import { retreatFocus } from "../utils/retreat_focus";
import { SafeTimeout } from "../utils/safe_timeout";
import type { StateReason } from "../utils/state_reason";
import { targetSelector } from "../utils/target_selector";
import { maxTransitionTotalMs } from "../utils/transition_completion";

/** Flash types that map to an assertive `alert` (everything else is a polite `status`). */
const ASSERTIVE_TYPES = new Set(["alert", "error"]);

/**
 * The message target's name, from which the selector is built that spots dynamic
 * inserts, resolves a close control's message, and confirms a departed target was one.
 */
const MESSAGE_PART = "message";

/** Parts of a message that assistive tech does not read, whatever text they hold. */
const UNREAD_SELECTOR = 'script, style, [hidden], [aria-hidden="true"]';

/** Parts of a message read by their `aria-label`, where they have one, in place of their text. */
const NAMED_CONTROL_SELECTOR = 'a[href], button, [role="link"], [role="button"]';

/** Suffix of the mark on every message this controller has taken on; see the class remarks. */
const SHOWN_ATTRIBUTE = "shown";

/**
 * Headless **Rails flash bridge**: turns server-rendered (and Turbo Stream-inserted)
 * `flash` elements into live-region announcements with auto-dismiss and a stacking
 * cap (no dedicated APG pattern; follows the WAI-ARIA status/alert guidance and WCAG
 * 2.2 **4.1.3 Status Messages**). The general-purpose sibling is `stimeo--toast`; this one is
 * specialized to the Rails `flash` convention.
 *
 * Capacity evicts by arrival order, independent of DOM order. The same controller
 * instance preserves that order across reconnects; a new instance uses DOM order.
 *
 * Markup contract (identifier: `stimeo--flash`):
 *   <div data-controller="stimeo--flash" data-stimeo--flash-target="region">
 *     <!-- server-rendered or Turbo Stream-inserted -->
 *     <div id="flash-notice" data-stimeo--flash-target="message"
 *          data-flash-type="notice">Saved</div>
 *   </div>
 *
 * Each message is mapped by `data-flash-type` to `role="status"` (notice) or
 * `role="alert"` (alert/error), flagged `data-flash-state="visible"`, auto-dismissed
 * after `duration` (paused while hovered *or* focused when `pauseOnHover`, and
 * resumed only once both are released), and capped at `max` simultaneous messages.
 * `duration` and `pauseOnHover` are read as each message is taken on, so a change
 * reaches the messages that arrive after it. The cap is applied on every arrival, on
 * every change to `max`, whenever hover and focus have both left a message, and when a
 * message they held leaves: it dismisses the oldest messages with reason `limit`,
 * passing over every message the pointer is over or focus is inside (whatever
 * `pauseOnHover` says), the message just taken on, and the message the pointer or focus
 * is moving into. While nothing else can go, the stack stays over the cap until one of
 * those holds is released.
 * A close button wired to the `dismiss` action removes one manually.
 *
 * `dismiss` dispatches `{ element, reason: StateReason }`.
 *
 * `show` dispatches `{ type, message }`, once per message. `message` is the notification's
 * own words on one line, the ones the announcer is handed: the text without the controls
 * wired to the `dismiss` action and without `hidden`, `aria-hidden="true"`, `script` and
 * `style` parts. A link or any other button stays among them, by its `aria-label` where it
 * has one. A reconnection of the same instance — an in-page move, a `data-turbo-permanent`
 * region carried to the next page — takes its messages on again without showing or
 * announcing them a second time.
 * `reconcile` dispatches `{ removed: number }` — the messages a page restored from the
 * Turbo cache still carried, which no `dismiss` will report because nobody dismissed them.
 *
 * @remarks
 * Reading is **delegated to `stimeo--announcer`** — but only for the *initial*,
 * page-loaded messages: an in-place live region present at load is not announced by
 * assistive tech, so the controller bridges those via an `stimeo--announcer:announce`
 * event. Messages inserted *later* (Turbo Stream) are announced by their own freshly
 * inserted `role`, exactly like `stimeo--toast`, so they are not bridged again (no double
 * announcement). Behavior only — no styling; `data-flash-state="leaving"` lets CSS
 * animate removal. A message that goes, whatever the reason, first hands focus inside it
 * to the optional `fallback` or a neighboring Tab stop, and is `inert` from then until it
 * is removed: `Tab`, a press and assistive technology pass over it. Neither a pause nor the `max`
 * cap removes a message the pointer is over or focus is inside, so neither takes away
 * the control under the pointer or holding focus; with `pauseOnHover` off the
 * auto-dismiss still runs out under them. The observation follows a
 * `region` element replaced at runtime; the managed set is the current region's
 * subtree, and a message that leaves it gives up its stacking slot, its pending
 * auto-dismiss, and any removal already scheduled. The observer, timers,
 * and per-message listeners are torn down on `disconnect()` (Turbo navigation
 * included).
 *
 * **A dismissed message stays out of a Turbo morph** when it returns to the same region with the
 * same words and an unchanged authored `id` or `data-value`. All present keys must match. A
 * non-GET form submission clears the dismissal.
 *
 * **A restored page does not replay a notification.** Every message taken on carries
 * `data-<identifier>-shown`. A page Turbo restores from its cache is a copy taken while
 * its messages were on screen, so a connection that finds marked messages it never took
 * on itself removes them, silently, before it takes anything else on, and reports how
 * many as `reconcile`. Server-rendered messages carry no mark and are announced as
 * usual. Nothing is removed on `turbo:before-cache`, which Turbo also dispatches on
 * pages that stay — a promoted frame navigation, a state-less `popstate`, a refresh of
 * a cached URL, a permanent region — where the message is still being read.
 */
export class FlashController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  /** Selects the message parts, in the namespace this controller is registered under. */
  get #messageSelector(): string {
    return targetSelector(this.identifier, MESSAGE_PART);
  }

  static override targets = ["region", "message", "fallback"];
  static override values = {
    duration: { type: Number, default: 5000 },
    pauseOnHover: { type: Boolean, default: true },
    max: { type: Number, default: 0 },
  };

  static valueConstraints = {
    duration: NUMBER_BOUNDS.timer,
    max: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof FlashController.values>;
  static actions = ["dismiss"] as const;
  static events = ["show", "dismiss", "reconcile"] as const;

  declare readonly regionTargets: HTMLElement[];
  declare readonly messageTargets: HTMLElement[];
  declare readonly fallbackTargets: HTMLElement[];

  declare durationValue: number;
  declare pauseOnHoverValue: boolean;
  declare maxValue: number;

  /** The region that holds the messages, and where focus goes from one that leaves. */
  readonly #regions = new HeldTarget(this, "region", () => this.regionTargets);
  readonly #fallbacks = new HeldTarget(this, "fallback", () => this.fallbackTargets);
  /** Removal timers for the leaving transition; the auto-dismiss ones live below. */
  readonly #timers = new SafeTimeout();
  /**
   * Per-message auto-dismiss held open while the message is hovered or focused, and
   * the one record of which messages hover or focus holds, which the cap reads.
   */
  readonly #dismiss = new PausableTimers<HTMLElement>();
  /**
   * Auto-dismiss of the messages taken on while `pauseOnHover` is off. It runs on
   * whatever holds the message; the hold itself still keeps the cap away.
   */
  readonly #fixedDismiss = new KeyedTimers<HTMLElement>();
  /** Applies the cap again once the event that released a hold has run its course. */
  readonly #reapply = new MorphRenderWatcher(() => this.#reapplyCap());
  readonly #role = new AttributeLease<HTMLElement>("role", this);
  readonly #writtenStates = new WeakMap<HTMLElement, "visible" | "leaving">();
  /** Messages the pointer or focus moved into since the cap was last applied again. */
  #spared: HTMLElement[] = [];
  /** The next pointer movement, listened for while a hover hold waits on it. */
  readonly #pointer = new HoverRecheck<HTMLElement>(this.element.ownerDocument, (message) =>
    this.#resume(message, "hover", null),
  );
  #observer: MutationObserver | null = null;
  /** Whether the controller is between `connect()` and `disconnect()`. */
  #connected = false;
  /** Tells a move within the page, which every message outlives as it is, from a detach. */
  readonly #gate = new DetachGate();
  /** Intake order retained while the same instance reconnects. */
  readonly #arrivals = new Set<HTMLElement>();
  /**
   * The `max` the stack was last held to, or `null` before the first time. `connect()`
   * applies the cap only when `max` is not that one, so a reconnect of the same instance
   * leaves the stack as it was unless `max` changed while it was away.
   */
  #appliedMax: number | null = null;
  /** Messages already processed, in insertion order, to enforce `max` and avoid double work. */
  readonly #order: HTMLElement[] = [];
  /**
   * Messages between `leaving` and their removal: each `inert`, and no destination for focus.
   * {@link FlashController.#beginDismiss} releases the bookkeeping above *before* the
   * transition wait, so for that window the element is in the DOM but in neither collection —
   * this is what keeps a re-scan from reading it as a brand-new flash and showing it a second
   * time.
   */
  readonly #exit = new ExitCover(this.identifier);

  /** The mark above, in the namespace this controller is registered under. */
  get #shownAttribute(): string {
    return `data-${this.identifier}-${SHOWN_ATTRIBUTE}`;
  }

  readonly #onEnter = (event: Event): void =>
    this.#pause(event.currentTarget as HTMLElement, event.type === "focusin" ? "focus" : "hover");
  /**
   * Releases hover or focus on a message. Focus moving between two of the message's
   * own controls is no release, since `focusout` names a control still inside it; and
   * the message the pointer or focus is moving into is spared when the release
   * applies the cap again, because its own hold only arrives after this event.
   */
  readonly #onLeave = (event: MouseEvent | FocusEvent): void => {
    const message = event.currentTarget as HTMLElement;
    const next = ownerOf(this.#order, event.relatedTarget);
    if (next === message) return;
    this.#resume(message, event.type === "focusout" ? "focus" : "hover", next);
  };

  /**
   * Takes on the messages the region holds. After a move within the page they are still taken
   * on, with their timers, holds and exits: only what the way there took off them is written
   * again, and the holds it may have ended are read.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    this.#gate.cancel();
    this.#connected = true;
    this.#regions.connect();
    this.#fallbacks.connect();
    const current = this.messageTargets;
    for (const item of this.#arrivals) {
      if (!current.includes(item)) this.#release(item);
    }
    this.#discardInherited();
    // A listener of what is reported here can turn the controller off.
    if (!this.#connected) return;
    this.#reapply.observe(this.element);
    if (moved) {
      this.#restoreStates();
      for (const message of this.#order) this.#afterMove(message);
    }
    // Initial, server-rendered flashes: bridge them to `stimeo--announcer` because an
    // in-place live region present at page load is not announced on its own.
    for (const message of this.messageTargets) {
      if (this.#owns(message)) this.#process(message, true);
    }
    if (!Object.is(this.#appliedMax, this.#safeMax)) {
      this.#appliedMax = this.#safeMax;
      this.#enforceMax();
    }
    if (this.#connected) this.#syncObservation();
  }

  override disconnect(): void {
    this.#connected = false;
    this.#stopObserving();
    this.#reapply.disconnect();
    // An element that is out of the page by now can come back on another one, where its messages
    // are taken on anew; one that is still here can be on the way to its new place.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#letAllGo());
    else this.#letAllGo();
  }

  /** Lets go of every message, as nothing times or dismisses them any more. */
  #letAllGo(): void {
    this.#timers.clearAll();
    this.#dismiss.clearAll();
    this.#fixedDismiss.clearAll();
    this.#spared = [];
    this.#pointer.dispose();
    for (const message of this.#order) this.#unbindPause(message);
    this.#order.length = 0;
    // The pending finalizes died with the timers above, so a message still marked
    // `leaving` is free to be shown again when the same instance connects again.
    this.#exit.releaseAll();
  }

  /** The region whose subtree this controller manages, or `null` with none. */
  get #region(): HTMLElement | null {
    return this.#regions.resolve();
  }

  /**
   * Removes the marked messages in the region that this instance never took on: on a
   * page restored from Turbo's cache they are copies of notifications the visitor
   * already received, and taking them on would announce them a second time. A message
   * that never auto-dismisses (`duration: 0`) is one of these too — that value governs
   * the timer, not what a restored page should show — and so is one copied while it was
   * leaving. Removal only: `dismiss` reports a dismissal, and nobody dismissed these.
   */
  #discardInherited(): void {
    let removed = 0;
    for (const message of this.messageTargets) {
      if (!message.hasAttribute(this.#shownAttribute) || this.#arrivals.has(message)) continue;
      if (!this.#owns(message)) continue;
      message.remove();
      removed += 1;
    }
    if (removed > 0) this.dispatch("reconcile", { detail: { removed } });
  }

  /** Follows a `region` element swapped in — or arriving — at runtime (Turbo Stream). */
  regionTargetConnected(): void {
    this.#resync();
  }

  /** Releases the observation when the `region` element leaves the target set. */
  regionTargetDisconnected(region: HTMLElement): void {
    this.#regions.depart(region);
    this.#resync();
  }

  /** Takes hold of the element focus goes to from a dismissed message when it arrives. */
  fallbackTargetConnected(): void {
    this.#fallbacks.resolve();
  }

  /** Lets go of a fallback that no longer resolves as the target, for the one that stays. */
  fallbackTargetDisconnected(fallback: HTMLElement): void {
    this.#fallbacks.depart(fallback);
  }

  /**
   * Holds the stack to a changed `max`: lowering it below the count dismisses the
   * oldest messages hover and focus do not hold, with reason `limit`, as an arrival
   * past the cap does, while raising it or setting `0` dismisses nothing. Stimulus can
   * also call this ahead of `connect()` — for an attribute that changed while the
   * controller was away, and on every connect for an undeclared `max`, with its default;
   * `connect()` decides then.
   */
  maxValueChanged(): void {
    if (!this.#connected) return;
    this.#appliedMax = this.#safeMax;
    this.#enforceMax();
  }

  /**
   * Whether this controller owns `message`. Ownership is the current `region`'s
   * subtree: a message target anywhere else in the controller's scope is the
   * consumer's, and so is one in a region that has gone away. The initial scan, a
   * re-scan after a `region` swap, and a departure from the target set all resolve
   * ownership through this one test; the observation gets it structurally, by watching
   * that subtree and nothing else.
   */
  #owns(message: HTMLElement): boolean {
    return this.#region?.contains(message) ?? false;
  }

  /**
   * Releases a message that left the target set (a Turbo Stream `remove`, the consumer
   * detaching the node, or a morph that rewrote the target attribute in place): it
   * stops occupying a `max` slot, and both its pending auto-dismiss and an already
   * scheduled removal are cancelled. A move *within* the region keeps all of them —
   * which is why the element must still be a message to be treated as one: ownership
   * alone reads an in-place attribute rewrite as a move, and a node outside the target
   * set belongs to the consumer, so nothing here may dismiss it. A move may still have
   * ended a hold, so those are read again while connected.
   */
  messageTargetDisconnected(message: HTMLElement): void {
    if (this.#isCurrentMessage(message)) {
      if (this.#connected) this.#afterMove(message);
      return;
    }
    if (!this.#connected && !message.isConnected) return;
    this.#release(message);
  }

  /** Lets go of a message that is no longer one, with its timers, holds, marks and exit. */
  #release(message: HTMLElement): void {
    this.#returnMessage(message);
    this.#forget(message);
    // Ownership is re-checked at both ends of the leaving transition: dropping the
    // claim here is what the pending finalize reads to leave the node alone.
    this.#exit.release(message);
  }

  /** Returns the role and clears the state marks of a message left on the page. */
  #returnMessage(message: HTMLElement): void {
    this.#role.return(message);
    if (!this.#arrivals.delete(message) || !message.isConnected) return;
    if (message.getAttribute("data-flash-state") === this.#writtenStates.get(message)) {
      message.removeAttribute("data-flash-state");
    }
    message.removeAttribute(this.#shownAttribute);
  }

  /**
   * Re-points the observation after a `region` swap and picks up the messages the
   * new element brought with it (dynamic inserts, so their own `role` announces
   * them). The `#connected` guard is load-bearing: Stimulus runs target callbacks
   * for the initial markup *before* `connect()` and again during teardown *after*
   * `disconnect()`, and re-observing there would outlive the controller.
   */
  #resync(): void {
    if (!this.#connected) return;
    this.#syncObservation();
    for (const message of this.messageTargets) {
      if (this.#owns(message)) this.#process(message, false);
    }
  }

  /**
   * Points the mutation observation at the current `region` target, re-resolved on
   * every sync rather than captured at connect, so an element swapped in at runtime
   * is observed instead of the detached original.
   */
  #syncObservation(): void {
    this.#stopObserving();
    const region = this.#region;
    if (!region || typeof MutationObserver === "undefined") return;
    this.#observer = new MutationObserver((mutations) => this.#onMutations(mutations));
    this.#observer.observe(region, { childList: true, subtree: true });
  }

  #stopObserving(): void {
    this.#observer?.disconnect();
    this.#observer = null;
  }

  /**
   * Hover and focus listeners, bound and unbound as a pair so the two sides stay in
   * sync. Every message gets them, whatever `pauseOnHover` says, because the cap reads
   * the holds they record; unbinding is idempotent (a no-op when nothing was bound).
   *
   * @stimeoListenerLifetime element each message is bound when it is shown and unbound
   *   by `#unbindPause` when it is forgotten or the controller disconnects.
   */
  #bindPause(message: HTMLElement): void {
    message.addEventListener("mouseenter", this.#onEnter);
    message.addEventListener("mouseleave", this.#onLeave);
    message.addEventListener("focusin", this.#onEnter);
    message.addEventListener("focusout", this.#onLeave);
  }

  #unbindPause(message: HTMLElement): void {
    message.removeEventListener("mouseenter", this.#onEnter);
    message.removeEventListener("mouseleave", this.#onLeave);
    message.removeEventListener("focusin", this.#onEnter);
    message.removeEventListener("focusout", this.#onLeave);
  }

  /** Dismisses an owned message or descendant, or the message a DOM action operated. */
  dismiss(input: Event | HTMLElement): void {
    const source = actionSource(input);
    if (
      source.origin &&
      source.origin.closest(`[data-controller~="${this.identifier}"]`) !== this.element
    )
      return;
    const message = (source.origin ?? source.host)?.closest<HTMLElement>(this.#messageSelector);
    if (message && this.#isCurrentMessage(message)) this.#beginDismiss(message, source.reason);
  }

  /** Whether `message` is one of the targets and inside the region. */
  #isCurrentMessage(message: HTMLElement): boolean {
    return this.#owns(message) && this.messageTargets.includes(message);
  }

  /** Processes messages added after connect (Turbo Stream); their own role announces them. */
  #onMutations(mutations: MutationRecord[]): void {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(this.#messageSelector)) this.#process(node, false);
        for (const message of node.querySelectorAll<HTMLElement>(this.#messageSelector)) {
          this.#process(message, false);
        }
      }
    }
  }

  /**
   * Applies role/state, wires pause listeners, takes the holds the message already has,
   * and schedules auto-dismiss. A message `connect()` takes on (`atConnect`) is bridged
   * to `stimeo--announcer` and meets no cap here, `connect()` holding the stack to it; a later
   * insert announces through its own role and meets the cap as it arrives. Idempotent
   * per message, and a node that has left the region by the time its insertion is
   * reported is not taken on. A listener of `show` can turn the controller off, which ends
   * the message in hand and the ones after it.
   */
  #process(message: HTMLElement, atConnect: boolean): void {
    if (!this.#connected || this.#order.includes(message) || this.#exit.has(message)) return;
    if (!this.#owns(message)) return;

    const type = message.getAttribute("data-flash-type") ?? "";
    const assertive = ASSERTIVE_TYPES.has(type);
    // Don't clobber an authored role; otherwise map the flash type to a live role.
    if (!message.hasAttribute("role")) {
      this.#role.write(message, assertive ? "alert" : "status");
    }
    this.#writeState(message, "visible");
    message.setAttribute(this.#shownAttribute, "");
    // A message this instance took on before it reconnected was already shown.
    const known = this.#arrivals.has(message);
    this.#order.push(message);
    this.#arrivals.add(message);

    this.#bindPause(message);
    this.#readHolds(message);

    if (!known) {
      const text = this.#words(message);
      this.dispatch("show", { target: message, detail: { type, message: text } });
      if (!this.#connected) return;
      if (atConnect) announce(text, { assertive });
    }

    this.#startTimer(message);
    if (!atConnect) this.#enforceMax([message]);
  }

  /**
   * The words of `message` on one line. One whose only words are on a dismiss control gives
   * those: being silent about it would be worse.
   */
  #words(message: HTMLElement): string {
    const words = (skipped: (part: Element) => boolean): string =>
      this.#textWithin(message, skipped).replace(/\s+/g, " ").trim();
    return words((part) => this.#dismissesOn(part)) || words(() => false);
  }

  /** The text of the nodes inside `parent`, which itself is never left out. */
  #textWithin(parent: Element, skipped: (part: Element) => boolean): string {
    let text = "";
    for (const node of parent.childNodes) {
      if (node instanceof Text) text += node.data;
      if (!(node instanceof Element) || node.matches(UNREAD_SELECTOR) || skipped(node)) continue;
      const name = node.matches(NAMED_CONTROL_SELECTOR) ? node.getAttribute("aria-label") : null;
      text += name?.trim() || this.#textWithin(node, skipped);
    }
    return text;
  }

  /** Whether an action of `element` calls this controller's `dismiss`. */
  #dismissesOn(element: Element): boolean {
    const method = `${this.identifier}#dismiss`;
    const descriptors = element.getAttribute("data-action")?.split(/\s+/) ?? [];
    return descriptors.some((descriptor) => {
      // `event->identifier#method:options`, where the event and the options are optional.
      const action = descriptor.replace(/^.*->/, "");
      return action === method || action.startsWith(`${method}:`);
    });
  }

  /**
   * Dismisses the oldest messages with reason `limit` while more than `max` are shown
   * (0 or less, or not a finite number, means no cap), passing over every message hover
   * or focus holds and those in `spared` — the message just taken on, or the ones the
   * pointer or focus moved into. Only messages still in the region count or go: one a
   * script has just taken out stays on the stack until its removal is reported. With
   * nothing else left to go the stack stays over the cap. The loop walks a copy and
   * re-reads the count on every step, because a `dismiss` listener may already have
   * changed both.
   *
   * @stimeoRenderRoot
   */
  #enforceMax(spared: readonly HTMLElement[] = []): void {
    if (this.#safeMax <= 0) return;
    for (const message of [...this.#arrivals]) {
      if (this.#shownCount() <= this.#safeMax) return;
      if (this.#owns(message) && !spared.includes(message) && !this.#dismiss.isHeld(message)) {
        this.#beginDismiss(message, "limit");
      }
    }
  }

  /** How many messages the stack shows: the ones taken on that are still in the region. */
  #shownCount(): number {
    return this.#order.filter((message) => this.#owns(message)).length;
  }

  /**
   * Arms a message's auto-dismiss timer. A `duration` of 0 disables the timer.
   * Negative values fall back to 5000 ms.
   * The timer waits out hover and focus when `pauseOnHover` is on, and runs on
   * regardless when it is off.
   *
   * @stimeoRuntimeOnly `duration` is the delay of the one dismissal timer this call arms,
   *   and `pauseOnHover` whether hover and focus hold that timer.
   */
  #startTimer(message: HTMLElement): void {
    if (this.#safeDuration <= 0) return;
    const dismiss = (): void => this.#beginDismiss(message, "timeout");
    if (this.pauseOnHoverValue) this.#dismiss.set(message, dismiss, this.#safeDuration);
    else this.#fixedDismiss.set(message, dismiss, this.#safeDuration);
  }

  /**
   * Records hover or focus on a message. Hover and focus are independent reasons:
   * the registry banks the time left on the first of them and waits for the last
   * (WCAG 2.2 2.2.1), and the cap passes over the message while either is held.
   */
  #pause(message: HTMLElement, reason: "focus" | "hover"): void {
    this.#dismiss.pause(message, reason);
  }

  /**
   * Releases one reason, resuming the banked time once no reason is left. Releasing
   * the last one applies the cap again, sparing `spare`.
   */
  #resume(message: HTMLElement, reason: "focus" | "hover", spare: HTMLElement | null): void {
    const held = this.#dismiss.isHeld(message);
    this.#dismiss.resume(message, reason);
    if (held && !this.#dismiss.isHeld(message)) this.#capLater(spare);
  }

  /**
   * Applies the cap again once the current event is over, sparing `spare`. A hold can
   * end in a `focusout` the engine fires while it is itself taking the node out for a
   * script's move or removal, and dismissing the message inside that event would pull
   * the node from under the caller's own call.
   */
  #capLater(spare: HTMLElement | null): void {
    if (spare) this.#spared.push(spare);
    this.#reapply.schedule();
  }

  /** Records which state the stack wrote so a later consumer value can survive departure. */
  #writeState(message: HTMLElement, state: "visible" | "leaving"): void {
    this.#writtenStates.set(message, state);
    message.setAttribute("data-flash-state", state);
  }

  /** Applies the cap again, sparing every message gathered since the last pass. */
  #reapplyCap(): void {
    this.#restoreStates();
    const spared = this.#spared;
    this.#spared = [];
    this.#enforceMax(spared);
  }

  /** Writes the marks and the role of every message again where a morph took them. */
  #restoreStates(): void {
    this.#exit.repair();
    for (const message of [...this.#order, ...this.#exit.elements]) {
      if (!this.#owns(message)) {
        this.#role.return(message);
        continue;
      }
      this.#writeState(message, this.#exit.has(message) ? "leaving" : "visible");
      message.setAttribute(this.#shownAttribute, "");
      const role = message.getAttribute("role");
      // The role a morph left is that of the type the message had, not one of its author's.
      const isOurs = this.#role.written(message) === role && this.#role.served(message) === null;
      if (role !== null && !isOurs) continue;
      const assertive = ASSERTIVE_TYPES.has(message.getAttribute("data-flash-type") ?? "");
      this.#role.write(message, assertive ? "alert" : "status");
    }
  }

  /**
   * Reads the holds of a message that moved within the region. Focus is read at once:
   * an ordinary move ends it with a `focusout` and `moveBefore` keeps it. Where the
   * pointer is, nothing says until it moves again: no `mouseleave` reaches a moved node,
   * and `:hover` can answer from before the move. A message still held waits for that
   * movement.
   */
  #afterMove(message: HTMLElement): void {
    if (!isFocusWithin(message)) this.#resume(message, "focus", null);
    if (this.#dismiss.isHeld(message)) this.#pointer.wait(message);
  }

  /**
   * Takes the holds a message already has as it is taken on: focus inside it, and the
   * pointer over it by `:hover`. That answer can date from before the message came here,
   * so a hover hold taken on it waits for the next pointer movement to be confirmed.
   */
  #readHolds(message: HTMLElement): void {
    if (isFocusWithin(message)) this.#pause(message, "focus");
    if (!message.matches(":hover")) return;
    this.#pause(message, "hover");
    this.#pointer.wait(message);
  }

  /**
   * Releases every per-message resource: timers, hold, stacking slot, pause listeners,
   * and the wait on the pointer. A message something still held counts as released: the
   * cap is applied again.
   */
  #forget(message: HTMLElement): void {
    if (this.#dismiss.isHeld(message)) this.#capLater(null);
    this.#dismiss.clear(message);
    this.#fixedDismiss.clear(message);
    const index = this.#order.indexOf(message);
    if (index !== -1) this.#order.splice(index, 1);
    this.#unbindPause(message);
    this.#pointer.cancel(message);
  }

  /**
   * Starts a message's exit: moves focus out of it, marks it leaving, makes it `inert`, then
   * removes it after its CSS transition and emits dismiss. Whatever takes the message away
   * comes through here, so none turns `inert` around the focus.
   */
  #beginDismiss(message: HTMLElement, reason: StateReason): void {
    // One removal, one `dismiss`: a close control fired during the leaving
    // transition, or a repeated request, finds the message already released and
    // must not start a second finalize. Reading the bookkeeping rather than
    // `data-flash-state` also keeps `#enforceMax`'s count honest, since the release
    // below is what shrinks `#order`.
    if (!this.#order.includes(message)) return;
    retreatFocus(message, this.#fallbacks.resolve());
    // A focus handler can dismiss the message, take it out of its region, release its target or
    // turn the controller off, as a listener of the dismissal before this one can.
    if (!this.#connected || !this.#order.includes(message)) return;
    if (!this.#isCurrentMessage(message)) return;
    this.#forget(message);

    this.#writeState(message, "leaving");
    this.#exit.cover(message);

    const finalize = (): void => {
      // The claim taken above is the license to remove: a message that lost the target
      // attribute during the transition belongs to the consumer by the time this runs.
      if (!this.#exit.has(message)) return;
      removeDismissed(message);
      this.#exit.release(message);
      // Dismissed: put back later, the node is a new arrival to show again.
      this.#arrivals.delete(message);
      this.dispatch("dismiss", { detail: { element: message, reason } });
    };

    const transition = this.#transitionMs(message);
    if (transition > 0) {
      this.#timers.set(finalize, transition);
    } else {
      finalize();
    }
  }

  /** Maximum transition total (duration + delay) of `el` in ms (0 when none / unsupported). */
  #transitionMs(el: HTMLElement): number {
    if (typeof window.getComputedStyle !== "function") return 0;
    return maxTransitionTotalMs(window.getComputedStyle(el));
  }
  /** Current `duration` declaration resolved against its numeric contract. */
  get #safeDuration(): number {
    return this.#numbers.read(
      this,
      "duration",
      this.durationValue,
      FlashController.values.duration.default,
      FlashController.valueConstraints.duration,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(
      this,
      "max",
      this.maxValue,
      FlashController.values.max.default,
      FlashController.valueConstraints.max,
    );
  }
}
