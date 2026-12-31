import { Controller } from "@hotwired/stimulus";
import { type ActionSource, actionSource } from "../utils/action_source";
import { uniqueId } from "../utils/aria_ids";
import { DetachGate } from "../utils/detach_gate";
import { removeDismissed } from "../utils/dismissed_items";
import { holdsEscapeLayer } from "../utils/escape_layer";
import { ownerOf } from "../utils/event_owner";
import { ExitCover } from "../utils/exit_cover";
import {
  deepActiveElement,
  firstTabStop,
  flatTreeContains,
  isFocusWithin,
} from "../utils/focus_candidate";
import { HeldTarget } from "../utils/held_target";
import { HoverRecheck } from "../utils/hover_recheck";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { PausableTimers } from "../utils/pausable_timers";
import { dismissWithin, exitChecks, retreatFocus } from "../utils/retreat_focus";
import type { StateReason } from "../utils/state_reason";
import { TabindexLoan } from "../utils/tabindex_loan";
import { targetSelector } from "../utils/target_selector";
import { cloneTemplateRoot } from "../utils/template_row";
import { maxTransitionTotalMs } from "../utils/transition_completion";

const MESSAGE_SLOT = "[data-toast-slot='message']";
const PENDING_TEXT = "data-stimeo-toast-pending-text";

/** Returns the generated text's temporary accessibility state, preserving an author's edit. */
function publishText(text: Element): void {
  if (!text.hasAttribute(PENDING_TEXT)) return;
  if (text.getAttribute("aria-hidden") === "true") text.removeAttribute("aria-hidden");
  text.removeAttribute(PENDING_TEXT);
}

const DELEGATED_EVENTS = ["click", "focusin", "focusout", "keydown", "mouseover", "mouseout"];

/**
 * Headless, highly accessible toast notification behavior.
 *
 * Capacity evicts by arrival order, independent of DOM order. The same controller
 * instance preserves that order across reconnects; a new instance uses DOM order.
 *
 * Markup contract (identifier: `stimeo--toast`):
 *   <div data-controller="stimeo--toast" data-action="show->stimeo--toast#show"
 *        data-stimeo--toast-duration-value="5000"
 *        data-stimeo--toast-max-value="3">
 *     <!-- Attribute-only trigger: no hand-written JS required. -->
 *     <button data-action="click->stimeo--toast#show"
 *             data-stimeo--toast-message-param="Saved"
 *             data-stimeo--toast-type-param="status">Show</button>
 *     <!-- The live region is a descendant; the controller element only needs
 *          to enclose both the trigger(s) and the list/template targets. -->
 *     <div role="region" aria-label="Notifications">
 *       <ol data-stimeo--toast-target="list"></ol>
 *       <template data-stimeo--toast-target="template">
 *         <li data-stimeo--toast-target="item" tabindex="0">
 *           <span role="status" data-toast-slot="message"></span>
 *           <button type="button" data-toast-dismiss>Dismiss</button>
 *         </li>
 *       </template>
 *     </div>
 *   </div>
 *
 * Uses live regions for status and alert messages and limits the number of visible toasts.
 * A toast that goes, whatever the reason, first hands focus inside it to the optional
 * `fallback` target or a neighboring Tab stop. From then until it is removed — its exit
 * transition — it is `inert`: `Tab`, a press and assistive technology pass over it. A toast
 * still leaving as the controller disconnects is removed then, and its `dismiss` is reported
 * once the same instance connects again; one a restored page was copied with while it was
 * leaving is removed as that page connects, silently.
 * A Turbo morph preserves toasts created by {@link show}. A dismissed server toast stays out of
 * the same list if its words and all its authored keys match. It needs at least one key, `id` or
 * `data-value`. A non-GET form submission clears the dismissal.
 * The dismissal timer pauses while the pointer is over the toast or the toast contains focus.
 * Pausing never dismisses: a deadline that lapsed while the timer sat queued settles
 * once the last of hover and focus is released, so the pointer's target and the
 * focused control stay where they are.
 *
 * `duration` is read as each toast is taken on. While the controller stays connected
 * a toast already shown keeps the deadline it was given — a change neither shortens,
 * stretches nor restarts it, and the time a hover or focus hold banked stays banked —
 * and the next toast takes the new value. A change on its own arms, dismisses and
 * reports nothing. A connection that finds toasts already in the list arms each of
 * them from the current `duration`.
 *
 * The `max` limit (`0` or less, or not a finite number, means none) keeps them there too.
 * Past it the oldest toasts go with reason `limit`, passing over every toast the pointer
 * is over or focus is inside — whether or not a timer runs — the toast just taken on, and
 * the one the pointer or focus is moving into. While nothing else can go the list stays
 * over the limit, and the limit is applied again once hover and focus have both left a
 * toast, or a toast they held leaves the list.
 *
 * Only the first list owns intake and interaction. Every following list is inert,
 * even while empty, and keeps its authored contents. A demoted list banks its
 * toasts' remaining deadlines until it is first again. Focus leaves it before it
 * becomes inert, and promotion or departure returns the authored inert value.
 *
 * `dismiss` dispatches `{ item: HTMLElement, reason: StateReason }`.
 *
 * `show` dispatches `{ item: HTMLElement }`.
 *
 * @remarks
 * Behavior only. The controller handles state updates via `data-state` and lifecycle events
 * while leaving visual styling completely to the client's CSS transitions.
 */
export class ToastController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["list", "template", "item", "fallback"];
  static override values = {
    duration: { type: Number, default: 0 },
    max: { type: Number, default: 3 },
  };

  static valueConstraints = {
    duration: NUMBER_BOUNDS.timer,
    max: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof ToastController.values>;
  static actions = ["dismiss", "onKeydown", "pause", "resume", "show"] as const;
  static events = ["dismiss", "show"] as const;

  declare readonly listTargets: HTMLElement[];
  declare readonly templateTargets: HTMLTemplateElement[];
  declare readonly itemTargets: HTMLElement[];
  declare readonly fallbackTargets: HTMLElement[];

  declare durationValue: number;
  declare maxValue: number;

  /** What a toast is made from, and where focus goes from one that leaves. */
  readonly #templates = new HeldTarget(this, "template", () => this.templateTargets);
  readonly #fallbacks = new HeldTarget(this, "fallback", () => this.fallbackTargets);

  /** A polite message's reveal, then a leaving item's removal; both pause behind another list. */
  readonly #timers = new PausableTimers<HTMLElement>();

  /** Each pending reveal belongs to the slot and text generated by that show. */
  readonly #pendingText = new Map<HTMLElement, HTMLElement>();

  /** Per-toast auto-dismiss, held open while the toast is hovered or focused. */
  readonly #dismiss = new PausableTimers<HTMLElement>();

  /** Toasts taken on and not let go; a move within the list keeps a toast here. */
  readonly #taken = new Set<HTMLElement>();

  /** Toasts reported while they sat outside the first list, left for the list that stays. */
  readonly #outside = new WeakSet<HTMLElement>();
  /** Already taken toasts whose list temporarily follows the current one. */
  readonly #suspended = new Set<HTMLElement>();
  /** Keeps each following list out of use, even while empty, with authored inert retained. */
  readonly #listCover = new ExitCover(this.identifier);
  readonly #focusLoan = new TabindexLoan("-1", this.identifier);

  /** The phase of each retained toast, independent of its rendered state hook. */
  readonly #phases = new WeakMap<HTMLElement, "entering" | "visible" | "leaving">();
  /** The toasts on their way out: each `inert`, and no destination for focus, until removed. */
  readonly #exit = new ExitCover(this.identifier);
  /** The list each of them leaves and why, until its `dismiss` is reported. */
  readonly #departures = new Map<HTMLElement, { list: Element | null; reason: StateReason }>();
  /** An item the page marked `leaving` itself is no destination for focus either. */
  readonly #leaving = (candidate: Element): boolean =>
    this.itemTargets.some((item) => this.#isLeaving(item) && item.contains(candidate));

  /** The toasts {@link show} made, which no page the server renders has. */
  readonly #made = new WeakSet<EventTarget>();
  /**
   * Keeps a morph from taking those off the list. One that takes the controller off its element,
   * or the list off the controller, has done so by now, and takes the toasts as well: nothing
   * would time them or close them.
   */
  readonly #morphListeners = new ListenerSet();
  readonly #onBeforeMorph = (event: Event): void => {
    const item = event.target as Element;
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    if (newElement || !this.#made.has(item) || DetachGate.isDetached(this)) return;
    if (item.parentElement?.matches(targetSelector(this.identifier, "list"))) {
      event.preventDefault();
    }
  };

  /** Applies the `max` limit again once the event that released a hold has run its course. */
  readonly #reapply = new MorphRenderWatcher(() => this.#reapplyLimit());

  /** Toasts the pointer or focus moved into since the limit was last applied again. */
  #spared: HTMLElement[] = [];

  /** The next pointer movement, listened for while a hover hold waits on it. */
  readonly #pointer = new HoverRecheck<HTMLElement>(this.element.ownerDocument, (item) =>
    this.#release(item, "hover", null),
  );

  /**
   * Pending one-shot `requestAnimationFrame` handles (the entering→visible flip).
   * Tracked so {@link disconnect} can cancel any that have not fired, preventing a
   * detached element from being mutated after it leaves the DOM (Turbo).
   */
  #rafHandles = new Map<HTMLElement, number>();

  /** The stable list that owns delegated listeners for dynamically added items. */
  #delegatedList: HTMLElement | null = null;
  /** The delegated listeners on that list; another list releases them first. */
  readonly #listListeners = new ListenerSet();

  /** Whether the controller is between `connect()` and `disconnect()`. */
  #connected = false;
  /** Tells a move within the page, which every toast outlives as it is, from a detach. */
  readonly #gate = new DetachGate();
  /** Intake order retained while the same instance reconnects. */
  readonly #arrivals = new Set<HTMLElement>();

  /**
   * The `max` the list was last held to, or `null` before the first time. `connect()`
   * applies the limit only when `max` is not that one, so a reconnect of the same instance
   * leaves the list as it was unless `max` changed while it was away.
   */
  #appliedMax: number | null = null;

  /**
   * Stimulus reports every toast the list already holds before this runs, and each is
   * taken on then with its holds, meeting no limit. The limit is applied here once, over
   * all of them, unless the list was already held to the current `max`.
   *
   * After a move within the page the toasts are still taken on, with their timers, holds and
   * exits: only what the way there took off them is written again.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    this.#gate.cancel();
    this.#connected = true;
    this.#templates.connect();
    this.#fallbacks.connect();
    exitChecks(this.element).add(this.#leaving);
    const current = this.itemTargets;
    for (const item of this.#arrivals) {
      if (!current.includes(item)) this.#arrivals.delete(item);
    }
    this.#morphListeners.add(this.element, "turbo:before-morph-element", this.#onBeforeMorph);
    this.#reapply.observe(this.element);
    this.#focusLoan.reclaim(this.element);
    if (!moved) this.#settleDepartures();
    this.#settleLists();
    if (!this.#connected) return;
    if (moved) this.#restoreStates();
    else {
      for (const item of this.itemTargets) {
        if (!this.#dismiss.tracks(item)) this.#startTimer(item);
      }
    }
    if (!Object.is(this.#appliedMax, this.#safeMax)) {
      this.#appliedMax = this.#safeMax;
      this.#enforceMax();
    }
  }

  override disconnect(): void {
    this.#connected = false;
    exitChecks(this.element).delete(this.#leaving);
    this.#disconnectDelegatedEvents();
    this.#morphListeners.dispose();
    this.#reapply.disconnect();
    // An element that is out of the page by now can come back on another one, where its toasts
    // are taken on anew; one that is still here can be on the way to its new place.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#letAllGo());
    else this.#letAllGo();
  }

  /** Lets go of every toast, and takes the leaving ones off, as nothing drives them any more. */
  #letAllGo(): void {
    // Both registries own every timer the controller schedules, so a call each
    // leaves none to fire against the detached controller.
    for (const item of this.#pendingText.keys()) this.#reveal(item);
    this.#timers.clearAll();
    this.#dismiss.clearAll();
    this.#taken.clear();
    this.#suspended.clear();
    // Nothing runs their transitions to the end from here on. They go now, so neither this
    // page nor a copy of it keeps one that no control can dismiss.
    // Their exit is over, so one the page puts back is judged by what it carries then.
    for (const item of this.#exit.elements) {
      this.#takeOff(item);
      this.#phases.delete(item);
    }
    this.#listCover.releaseAll();
    this.#focusLoan.returnAll();
    this.#spared = [];
    this.#pointer.dispose();
    for (const handle of this.#rafHandles.values()) {
      window.cancelAnimationFrame(handle);
    }
    this.#rafHandles.clear();
  }

  /**
   * The list that shows, removes and delegates for its toasts, or `null` with none: the first
   * one. The list followed so far counts among them while it is in this controller's scope,
   * because its target attribute can be away for part of a task that no callback reports. A
   * toast put into the list behind it meanwhile would stay in one nobody sees.
   */
  get #list(): HTMLElement | null {
    const first = this.listTargets[0] ?? null;
    const followed = this.#delegatedList;
    if (!followed || !this.scope.containsElement(followed)) return first;
    const { DOCUMENT_POSITION_PRECEDING } = Node;
    const ahead = first && followed.compareDocumentPosition(first) & DOCUMENT_POSITION_PRECEDING;
    return ahead ? first : followed;
  }

  /** Takes hold of the template a toast is made from when it arrives. */
  templateTargetConnected(): void {
    this.#templates.resolve();
  }

  /** Lets go of a template that no longer resolves as the target, for the one that stays. */
  templateTargetDisconnected(template: HTMLTemplateElement): void {
    this.#templates.depart(template);
  }

  /** Takes hold of the element focus goes to from a dismissed toast when it arrives. */
  fallbackTargetConnected(): void {
    this.#fallbacks.resolve();
  }

  /** Lets go of a fallback that no longer resolves as the target, for the one that stays. */
  fallbackTargetDisconnected(fallback: HTMLElement): void {
    this.#fallbacks.depart(fallback);
  }

  /**
   * Settles the exits a disconnection cut short. A toast that was leaving when this copy of
   * the page was taken — Turbo restores one from its cache — goes silently: it was dismissed
   * on the page it was copied from. One this instance took off as it disconnected is reported.
   */
  #settleDepartures(): void {
    for (const item of this.itemTargets) if (this.#exit.release(item)) removeDismissed(item);
    for (const [item, { reason }] of [...this.#departures]) this.#reportDeparture(item, reason);
  }

  /** Keeps delegated interaction on the first list when a list arrives after `connect()`. */
  listTargetConnected(): void {
    if (this.#connected) this.#settleLists();
  }

  /**
   * Moves delegation to the list that stays and takes in the toasts it held while an earlier
   * list was first. A toast that arrives with the list in the same task is left to
   * `itemTargetConnected`, which applies the limit.
   */
  listTargetDisconnected(element: HTMLElement): void {
    if (!this.listTargets.includes(element)) this.#listCover.release(element);
    if (this.#delegatedList === element) this.#disconnectDelegatedEvents();
    if (!this.#connected || this.#list === element) return;
    this.#settleLists();
  }

  /**
   * Holds the list to a changed `max`. Stimulus can also call this ahead of `connect()` —
   * for an attribute that changed while the controller was away, and on every connect
   * for an undeclared `max`, with its default; `connect()` decides then.
   */
  maxValueChanged(): void {
    if (!this.#connected) return;
    this.#appliedMax = this.#safeMax;
    this.enforceMaxLimit();
  }

  /**
   * Stimulus lifecycle callback triggered automatically when a new item target
   * enters the DOM, from a client-side injection or a Turbo Stream append alike, and for
   * every toast the list already holds ahead of `connect()`. An item already leaving,
   * parented outside `list`, or already taken on (a move within the list) is skipped; any
   * other is taken on with the holds it already has. On a connected controller the `max`
   * limit is then applied, never to the arrival itself; the toasts reported ahead of
   * `connect()` are left to it.
   */
  itemTargetConnected(element: HTMLElement): void {
    if (this.#takeIn(element) && this.#connected) this.#enforceMax([element]);
  }

  /**
   * Takes on a toast of the list with the holds it already has, arms its timer and starts its
   * entering phase, and reports whether it did. A toast already taken on, already leaving or
   * parented outside `list` is skipped; one outside `list` is remembered for the list that stays.
   */
  #takeIn(element: HTMLElement): boolean {
    if (this.#taken.has(element) || element.dataset.state === "leaving") return false;
    if (!this.#onList(element)) {
      this.#outside.add(element);
      return false;
    }

    // A cached copy can contain the temporary mark without its original timer.
    if (!this.#pendingText.has(element)) {
      const text = element.querySelector(`${MESSAGE_SLOT} > [${PENDING_TEXT}]`);
      if (text?.closest(targetSelector(this.identifier, "item")) === element) publishText(text);
    }
    this.#taken.add(element);
    this.#arrivals.add(element);
    this.#readHolds(element);
    this.#startTimer(element);
    this.#setPhase(element, "entering");
    const handle = window.requestAnimationFrame(() => {
      this.#rafHandles.delete(element);
      if (!this.#activeItem(element)) return;
      this.#setPhase(element, "visible");
    });
    this.#rafHandles.set(element, handle);
    return true;
  }

  /**
   * Lets go of a toast that left the list or stopped being an item: its timer, holds,
   * `data-paused`, pending frame and running exit. After a move within the list the node is
   * already back, still an item, when Stimulus reports it, so it keeps all of those, and only
   * the holds the move may have ended are read again.
   */
  itemTargetDisconnected(element: HTMLElement): void {
    if (!this.#taken.has(element)) return;
    if (
      this.#suspended.has(element) &&
      this.itemTargets.includes(element) &&
      element.parentElement &&
      this.listTargets.includes(element.parentElement)
    )
      return;
    const moved =
      (this.#isShown(element) || (this.#exit.has(element) && this.#onList(element))) &&
      element.matches(targetSelector(this.identifier, "item"));
    if (moved) {
      this.#afterMove(element);
      return;
    }
    this.#phases.delete(element);
    if (this.#connected) this.#arrivals.delete(element);
    this.#forget(element);
  }

  /**
   * Shows a new toast. Accepts its content from either a Stimulus action param
   * (attribute-only trigger) or a programmatic `show` CustomEvent `detail`
   * (remote / Turbo trigger); the action param wins when both are present.
   *
   *   <button data-action="click->stimeo--toast#show"
   *           data-stimeo--toast-message-param="Saved"
   *           data-stimeo--toast-type-param="status">Show</button>
   *
   * Dispatch the event on the element bound to `show->stimeo--toast#show`.
   *
   *   element.dispatchEvent(new CustomEvent("show", { detail: { message, type } }))
   *
   * Clones the template slot, interpolates the message, and appends to the list.
   * `message` is the wording key the rest of the library dispatches under, so a
   * part that already carries its own wording — `stimeo--clipboard:copy`,
   * `stimeo--auto-submit:done` — wires straight into this action.
   */
  show(event: Event): void {
    const list = this.#list;
    const template = this.#templates.resolve();
    if (!template || !list) return;

    const message = this.#readField(event, "message");
    if (!message) return;

    // The toast is the template's only element, cloned on its own, so the node
    // appended here is exactly the one a later dismissal takes back and the list
    // holds nothing but toasts. Anything standing beside it would never be shown.
    const item = cloneTemplateRoot(template);
    if (template.content.children.length !== 1) return;
    if (!item?.matches(targetSelector(this.identifier, "item"))) return;

    const messageSlot = item.querySelector<HTMLElement>(MESSAGE_SLOT);
    if (!messageSlot) return;

    // Validate the live-region role at runtime; untrusted params/detail could
    // otherwise write an invalid ARIA role. Anything but "alert" stays polite.
    const role = this.#readField(event, "type") === "alert" ? "alert" : "status";
    messageSlot.setAttribute("role", role);
    if (role === "alert" || !this.#connected) {
      messageSlot.textContent = message;
    } else {
      const text = this.element.ownerDocument.createElement("span");
      text.setAttribute(PENDING_TEXT, "");
      text.setAttribute("aria-hidden", "true");
      text.textContent = message;
      messageSlot.replaceChildren(text);
      this.#pendingText.set(item, text);
    }

    // Without an `id` of its own, a morph renders the server's next toast into this one.
    item.id ||= uniqueId(this.identifier);
    this.#made.add(item);
    list.appendChild(item);
    if (this.#pendingText.has(item)) this.#timers.set(item, () => this.#reveal(item), 150);
    this.dispatch("show", { detail: { item } });
  }

  /** Returns the pending text only while the item's message slot still owns it. */
  #reveal(item: HTMLElement): void {
    const text = this.#pendingText.get(item);
    this.#pendingText.delete(item);
    if (
      text?.parentElement &&
      text.parentElement === item.querySelector(MESSAGE_SLOT) &&
      !this.#isLeaving(item)
    )
      publishText(text);
  }

  /**
   * Reads a string field from a Stimulus action param or a CustomEvent `detail`,
   * preferring the action param. Returns null unless a non-empty string is found,
   * so untrusted runtime payloads cannot inject non-string values.
   */
  #readField(event: Event, key: "message" | "type"): string | null {
    const params = (event as { params?: Record<string, unknown> }).params;
    const fromParams = params?.[key];
    if (typeof fromParams === "string" && fromParams.length > 0) return fromParams;

    const detail = (event as CustomEvent<unknown>).detail;
    if (detail && typeof detail === "object" && key in detail) {
      const value = (detail as Record<string, unknown>)[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
    return null;
  }

  /** Dismisses an owned item or descendant, or the item a DOM action operated. */
  dismiss(input: Event | HTMLElement): void {
    const source = actionSource(input);
    const item = this.#itemFromSource(source);
    if (!item) return;

    this.#dismissItem(item, source.reason);
  }

  /**
   * Dismisses the focused toast when Escape is pressed. Focus moves on to the next toast
   * by then, so the repeats of a held key reach that one: it consumes them and stays.
   */
  onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      // Leave a press an inner handler already owned.
      // A press during IME composition (a text field inside the toast) cancels
      // the conversion, never the toast.
      if (event.defaultPrevented || event.isComposing) return;
      const item = this.#itemFromSource(actionSource(event));
      // A layer open inside the toast is what this press closes.
      if (!item || holdsEscapeLayer(item)) return;

      event.preventDefault();
      if (!event.repeat) this.#dismissItem(item, "user");
    }
  }

  /**
   * Pauses the auto-dismiss timer on mouse entry or keyboard focus.
   *
   * Hover and focus are tracked as independent reasons: the timer is only
   * snapshotted on the first active reason, and only resumed once *every*
   * reason has been released (see {@link resume}). This keeps a toast paused
   * while it is still hovered *or* focused, per WCAG 2.2.1. The hold is recorded
   * whether or not a timer runs, so the `max` limit passes over the toast either
   * way; `data-paused` marks a timer that stopped, and only that. An explicit
   * item or descendant holds the hover reason, shared with pointer entry.
   */
  pause(input: Event | HTMLElement): void {
    const source = actionSource(input);
    const item = this.#itemFromSource(source);
    if (item && this.#dismiss.pause(item, this.#pauseReason(source.event))) {
      item.setAttribute("data-paused", "true");
    }
  }

  /**
   * Resumes the auto-dismiss timer once both hover and focus have been released,
   * and then applies the `max` limit again, sparing the toast the pointer or focus is
   * moving into: its own hold only arrives after this event. An explicit item
   * or descendant releases the hover reason without releasing a focus hold.
   */
  resume(input: Event | HTMLElement): void {
    const source = actionSource(input);
    const item = this.#itemFromSource(source);
    if (item) {
      this.#release(
        item,
        this.#pauseReason(source.event),
        ownerOf(this.itemTargets, (source.event as Partial<FocusEvent> | null)?.relatedTarget),
      );
    }
  }

  /** Releases one reason on `item`; releasing the last one applies the limit again. */
  #release(item: HTMLElement, reason: "focus" | "hover", spare: HTMLElement | null): void {
    const held = this.#dismiss.isHeld(item);
    if (this.#dismiss.resume(item, reason)) item.removeAttribute("data-paused");
    if (held && !this.#dismiss.isHeld(item)) this.#limitLater(spare);
  }

  /**
   * Applies the limit again once the current event is over, sparing `spare`. A hold can
   * end in a `focusout` the engine fires while it is itself taking the node out for a
   * script's move or removal, and taking the toast away inside that event would pull
   * the node from under the caller's own call.
   */
  #limitLater(spare: HTMLElement | null): void {
    if (spare) this.#spared.push(spare);
    this.#reapply.schedule();
  }

  /** Records a phase and publishes its state hook without changing any deadline. */
  #setPhase(item: HTMLElement, phase: "entering" | "visible" | "leaving"): void {
    this.#phases.set(item, phase);
    item.setAttribute("data-state", phase);
  }

  /** Applies the limit again, sparing every toast gathered since the last pass. */
  #reapplyLimit(): void {
    this.#settleLists();
    this.#restoreStates();
    const spared = this.#spared;
    this.#spared = [];
    this.#enforceMax(spared);
  }

  /** Writes the state of every toast again where a morph took it. */
  #restoreStates(): void {
    this.#exit.repair();
    for (const item of this.itemTargets) {
      if (!this.#taken.has(item) || !this.#onList(item)) continue;
      const phase = this.#phases.get(item);
      if (item.dataset.state === "leaving") this.#phases.set(item, "leaving");
      else if (phase) item.setAttribute("data-state", phase);
      this.#renderPause(item);
    }
  }

  /**
   * Reads the holds of a toast that moved within the list. Focus is read at once: an
   * ordinary move ends it with a `focusout` and `moveBefore` keeps it. Where the pointer
   * is, nothing says until it moves again: no `mouseout` reaches a moved node, and
   * `:hover` can answer from before the move. A toast still held waits for that movement.
   */
  #afterMove(item: HTMLElement): void {
    if (!isFocusWithin(item)) this.#release(item, "focus", null);
    if (this.#dismiss.isHeld(item)) this.#pointer.wait(item);
  }

  /**
   * Takes the holds a toast already has as it is taken on: focus inside it, and the pointer
   * over it by `:hover`. That answer can date from before the toast came here, so a hover
   * hold taken on it waits for the next pointer movement to be confirmed.
   */
  #readHolds(item: HTMLElement): void {
    if (isFocusWithin(item)) this.#dismiss.pause(item, "focus");
    if (!item.matches(":hover")) return;
    this.#dismiss.pause(item, "hover");
    this.#pointer.wait(item);
  }

  /**
   * Drops a toast's timer and holds as it leaves, and stops waiting on the pointer for it.
   * A toast something still held counts as released: the limit is applied again.
   */
  #letGo(item: HTMLElement): void {
    if (this.#dismiss.isHeld(item)) this.#limitLater(null);
    this.#dismiss.clear(item);
    this.#pointer.cancel(item);
  }

  /** Releases an item that left its list or lost its target, including any pending reveal. */
  #forget(item: HTMLElement): void {
    this.#taken.delete(item);
    this.#suspended.delete(item);
    this.#reveal(item);
    this.#letGo(item);
    this.#timers.clear(item);
    this.#departures.delete(item);
    this.#exit.release(item);
    this.#cancelAnimation(item);
    item.removeAttribute("data-paused");
  }

  /** Resolves a current owned item from an action's origin or binding host. */
  #itemFromSource(source: ActionSource): HTMLElement | null {
    const target = source.origin ?? source.host;
    if (!target) return null;
    if (target.closest(`[data-controller~="${this.identifier}"]`) !== this.element) return null;
    const item = target.closest<HTMLElement>(targetSelector(this.identifier, "item"));
    return item && this.itemTargets.includes(item) && this.#list?.contains(item) ? item : null;
  }

  /** Classifies a pause/resume event as a hover or focus reason. */
  #pauseReason(event?: Event | null): "focus" | "hover" {
    return event?.type === "focusin" || event?.type === "focusout" ? "focus" : "hover";
  }

  /**
   * Arms a toast's auto-dismiss as it is taken on; a non-positive `duration` means it
   * never expires. The toast keeps this deadline when `duration` changes later.
   * On a toast hover or focus already holds, the timer waits for the release.
   * `data-paused` is written from that state, so a mark the toast carried in with it,
   * from a restored page, does not outlive it.
   *
   * @stimeoRuntimeOnly `duration` is the delay of the one dismissal timer this call arms.
   */
  #startTimer(element: HTMLElement): void {
    if (!this.#activeItem(element)) return;

    const armed = this.#safeDuration > 0;
    if (armed) {
      this.#dismiss.set(element, () => this.#dismissItem(element, "timeout"), this.#safeDuration);
    }
    this.#renderPause(element, armed);
  }

  /** Reflects a held dismissal timer on its item. */
  #renderPause(item: HTMLElement, armed = this.#dismiss.tracks(item)): void {
    if (armed && this.#dismiss.isHeld(item)) item.setAttribute("data-paused", "true");
    else item.removeAttribute("data-paused");
  }

  /**
   * Starts a toast's exit: moves focus out of it, marks it leaving, makes it `inert`, and
   * removes it once its transition has run. Whatever takes the toast away comes through here,
   * so none turns `inert` around the focus. A focus handler can remove, release or dismiss the
   * item itself, which leaves nothing to start.
   */
  #dismissItem(item: HTMLElement, reason: StateReason): void {
    if (!this.#activeItem(item)) return;
    retreatFocus(item, this.#fallbacks.resolve());
    if (!this.#connected || !this.itemTargets.includes(item) || !this.#activeItem(item)) return;

    this.#pendingText.delete(item);
    this.#letGo(item);
    this.#timers.clear(item);
    this.#cancelAnimation(item);
    this.#departures.set(item, { list: item.parentElement, reason });
    this.#setPhase(item, "leaving");
    this.#exit.cover(item);

    const depart = (): void => {
      this.#takeOff(item);
      this.#reportDeparture(item, reason);
    };
    const transitionDelay = maxTransitionTotalMs(window.getComputedStyle(item));
    if (transitionDelay > 0) this.#timers.set(item, depart, transitionDelay);
    else depart();
  }

  /**
   * Removes a leaving toast, then gives its `inert` back: one that is no longer on the list it
   * was leaving belongs to the page and stays there, and nothing is left to report.
   */
  #takeOff(item: HTMLElement): void {
    if (item.parentElement !== this.#departures.get(item)?.list) this.#departures.delete(item);
    else if (this.#made.has(item)) item.remove();
    else removeDismissed(item);
    this.#exit.release(item);
  }

  /** Reports the `dismiss` of a toast that has been removed, once however often it is asked. */
  #reportDeparture(item: HTMLElement, reason: StateReason): void {
    if (this.#departures.delete(item)) this.dispatch("dismiss", { detail: { item, reason } });
  }

  /**
   * Removes the oldest toasts while the list shows more than `maxValue`, passing
   * over every toast hover or focus holds.
   *
   * Public (not `#private`) as a deterministic seam: the limit is applied as each toast
   * is taken on in `itemTargetConnected`, a callback Stimulus delivers through a
   * MutationObserver, and this method applies it synchronously, without waiting for that
   * delivery. It counts only the toasts taken on. It is not a user-wired action.
   */
  enforceMaxLimit(): void {
    this.#enforceMax();
  }

  /**
   * Removes the oldest toasts with reason `limit` while the list shows more than `max`
   * (`0` or less, or not a finite number, means no limit), passing over every toast hover
   * or focus holds and those in `spared` — the toast just taken on, or the ones the
   * pointer or focus moved into. Only toasts taken on count or go, so one Stimulus has
   * yet to report is neither; a toast already leaving does not count. With nothing else
   * left to go the list stays over the limit. The count is read again on every step,
   * because a `dismiss` listener may already have changed it.
   *
   * @stimeoRenderRoot
   */
  #enforceMax(spared: readonly HTMLElement[] = []): void {
    if (this.#safeMax <= 0) return;
    for (const item of [...this.#arrivals]) {
      if (this.#shownCount() <= this.#safeMax) return;
      if (this.#isShown(item) && !spared.includes(item) && !this.#dismiss.isHeld(item)) {
        this.#dismissItem(item, "limit");
      }
    }
  }

  /** How many toasts the list shows: the ones taken on that are still shown. */
  #shownCount(): number {
    return this.itemTargets.filter((item) => this.#isShown(item)).length;
  }

  /** Whether the list shows `item`: a toast taken on, a child of `list`, not leaving. */
  #isShown(item: HTMLElement): boolean {
    return this.#taken.has(item) && this.#activeItem(item);
  }

  /** Whether an item still belongs to the first list and has not started leaving. */
  #activeItem(item: HTMLElement): boolean {
    return this.#onList(item) && !this.#isLeaving(item);
  }

  /**
   * Whether an item is on its way out: this controller started its exit, or found the page's
   * mark on it. The recorded phase answers first, because a morph can take `data-state` away
   * and a dismissal can arrive before it is written again; without a record the mark does.
   */
  #isLeaving(item: HTMLElement): boolean {
    return this.#phases.get(item) === "leaving" || item.dataset.state === "leaving";
  }

  /** Whether the first list currently owns this direct child. */
  #onList(item: HTMLElement): boolean {
    const list = this.#list;
    return list !== null && item.parentElement === list;
  }

  /** Wires stable-container delegation so newly appended items work immediately. */
  #connectDelegatedEvents(list: HTMLElement | null): void {
    this.#disconnectDelegatedEvents();
    if (!list) return;

    this.#delegatedList = list;
    for (const type of DELEGATED_EVENTS) {
      this.#listListeners.add(list, type, this.#onListEvent);
    }
  }

  /**
   * Keeps delegation and timers on the first list. A previously current list banks
   * its deadlines while following another, and a newly promoted list takes in the
   * toasts it held untouched. Following lists retain their authored contents. The modals
   * open inside one close first, while the lists still stand as they were.
   */
  #settleLists(): void {
    dismissWithin(this.listTargets.slice(1));
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    const [current, ...behind] = this.listTargets;
    if (current) this.#listCover.release(current);
    if (this.#delegatedList !== (current ?? null)) this.#connectDelegatedEvents(current ?? null);
    for (const item of this.#taken) {
      if (item.parentElement === current) continue;
      const parent = item.parentElement;
      if (!parent || !behind.includes(parent)) {
        this.#outside.add(item);
        this.#phases.delete(item);
        this.#arrivals.delete(item);
        this.#forget(item);
        continue;
      }
      if (this.#suspended.has(item)) continue;
      this.#dismiss.pause(item, "list");
      this.#timers.pause(item, "list");
      this.#pointer.cancel(item);
      this.#cancelAnimation(item);
      this.#suspended.add(item);
    }
    for (const list of behind) {
      if (flatTreeContains(list, deepActiveElement(this.element.ownerDocument))) {
        const destination = current ? firstTabStop(current) : null;
        if (destination) destination.focus();
        else {
          this.#focusLoan.lend(this.element);
          this.element.focus();
        }
        // A listener of that focus move can turn the controller off, or put another list first.
        if (!this.#connected) return;
        if (this.listTargets[0] !== current) {
          this.#settleLists();
          return;
        }
      }
      this.#listCover.cover(list);
    }
    for (const item of this.itemTargets) {
      if (item.parentElement !== current) continue;
      if (this.#suspended.delete(item)) {
        if (!flatTreeContains(item, deepActiveElement(this.element.ownerDocument)))
          this.#dismiss.resume(item, "focus");
        this.#dismiss.resume(item, "hover");
        this.#readHolds(item);
        this.#dismiss.resume(item, "list");
        this.#timers.resume(item, "list");
        const phase = this.#phases.get(item);
        if (phase === "entering") this.#setPhase(item, "visible");
        this.#renderPause(item);
      } else if (this.#outside.has(item)) this.#takeIn(item);
    }
  }

  /** Releases every delegated listener from the exact list that owns it. */
  #disconnectDelegatedEvents(): void {
    this.#listListeners.dispose();
    this.#delegatedList = null;
  }

  /** Routes every delegated item interaction from the stable list. */
  readonly #onListEvent = (event: Event): void => {
    if (event.type === "click") {
      const target = event.target instanceof Element ? event.target : null;
      const trigger = target?.closest<HTMLElement>("[data-toast-dismiss]");
      if (trigger && this.#delegatedList?.contains(trigger)) this.dismiss(event);
    } else if (event.type === "keydown") {
      this.onKeydown(event as KeyboardEvent);
    } else if (this.#crossesItemBoundary(event)) {
      if (event.type === "focusin" || event.type === "mouseover") this.pause(event);
      else this.resume(event);
    }
  };

  /** Whether a bubbling focus/pointer event enters or leaves a toast boundary. */
  #crossesItemBoundary(event: Event): boolean {
    const item = this.#itemFromSource(actionSource(event));
    if (!item) return false;
    const related = "relatedTarget" in event ? event.relatedTarget : null;
    return !(related instanceof Node && item.contains(related));
  }

  /** Cancels the pending entering-to-visible frame owned by one item. */
  #cancelAnimation(element: HTMLElement): void {
    const handle = this.#rafHandles.get(element);
    if (handle === undefined) return;
    window.cancelAnimationFrame(handle);
    this.#rafHandles.delete(element);
  }
  /** Current `duration` declaration resolved against its numeric contract. */
  get #safeDuration(): number {
    return this.#numbers.read(
      this,
      "duration",
      this.durationValue,
      ToastController.values.duration.default,
      ToastController.valueConstraints.duration,
    );
  }

  /** Current `max` declaration resolved against its numeric contract. */
  get #safeMax(): number {
    return this.#numbers.read(this, "max", this.maxValue, 0, ToastController.valueConstraints.max);
  }
}
