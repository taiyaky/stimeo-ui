import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { deepActiveElement, flatTreeContains, type TabStopElement } from "../utils/focus_candidate";
import { HeldTarget, isOwnTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { dismissWithin, exitChecks, focusRegions, retreatFocus } from "../utils/retreat_focus";
import { MAX_TIMER_DELAY_MS, SafeTimeout } from "../utils/safe_timeout";
import { StateRegions, type StateRegionsOptions } from "../utils/state_regions";
import { parseStringList } from "../utils/string_list";

/** Activity signals watched unless the consumer declares its own list. */
const DEFAULT_ACTIVITY_EVENTS = [
  "mousemove",
  "mousedown",
  "keydown",
  "wheel",
  "touchstart",
  "scroll",
];

/**
 * Headless inactivity / session-timeout detector: fires `idle` after `timeout` ms
 * with no user activity, an optional `prompt` `promptBefore` ms earlier, and
 * `active` when the user returns (no dedicated APG pattern; supports WCAG 2.2.1 by
 * giving the app a warning hook before a timeout).
 *
 * Markup contract (identifier: `stimeo--idle`):
 *   <body data-controller="stimeo--idle"
 *         data-stimeo--idle-timeout-value="900000"
 *         data-stimeo--idle-prompt-before-value="60000"
 *         data-action="stimeo--idle:prompt->session#warn
 *                      stimeo--idle:idle->session#logout">
 *     <div data-stimeo--idle-target="prompt" hidden>
 *       <p>Your session expires in a minute.</p>
 *       <button type="button" data-action="click->stimeo--idle#resume">Stay signed in</button>
 *     </div>
 *     <p data-stimeo--idle-target="idle" hidden>You have been signed out.</p>
 *   </body>
 *
 * Activity events (`events`, passive) are watched on `document` with capture so
 * non-bubbling ones like `scroll` are seen anywhere; returning to a hidden tab
 * (`visibilitychange` → visible) counts as activity too. The controller element carries
 * `data-prompt` while the warning stands and `data-idle` once the timeout is reached,
 * and the optional `prompt` / `idle` targets are the regions those phases reveal:
 * declared where the page has something to show, shown while their phase holds and
 * hidden otherwise, whatever visibility the markup was authored with.
 * Before hiding a region that contains focus, the detector tries the optional
 * `fallback` target, the last control left outside the notices, then the next
 * and previous Tab stops in document order.
 *
 * A notice is taken away by what happens outside it. While one stands, an activity event
 * that comes from inside a region it reveals is not activity, so a key press or a tap on a
 * control in the notice is delivered whole to that control, and the notice answers through
 * the `resume` action. Activity starts a press — `keydown`, `touchstart` — and the rest of
 * the press goes to whatever holds focus or lies under the finger by then. With
 * `resumeOnActivity` off no activity ends a notice at all: it stands until `resume`, and
 * the warning also ends at the timeout. That is the setting for warning UI the page shows
 * itself, such as an alert dialog opened on `prompt` whose cancellation is wired to `resume`.
 *
 * `prompt` dispatches `{ remaining }`, the milliseconds left before `idle`: `promptBefore`
 * when the warning comes on schedule, and less when a declaration changed mid-cycle has
 * already put the cycle inside the warning window. `idle` and `active` dispatch `{}`.
 *
 * Every Value follows a change made while connected (a Turbo morph, a script).
 * `resumeOnActivity` is read at each activity signal. `events` swaps the watched set: the
 * old listeners go and the declared ones are added once. `timeout` and `promptBefore`
 * move the pending checks to the deadlines the new
 * declaration sets from the same last activity, so the time already spent inactive
 * counts. An expired deadline schedules its check with a zero-delay timer. A
 * cycle past both deadlines goes idle without a warning for a window that is over. A
 * phase already reached stays: a raised warning goes only on activity or at the
 * timeout, and an idle detector schedules nothing until activity arms the next cycle
 * with the declaration in force.
 *
 * The clock alone decides the phase, so a Turbo morph changes neither it nor what shows it,
 * whatever the server renders there. A region that stops being a target gets the author's
 * `hidden` back, and so does everything the detector wrote once its identifier leaves an
 * element that stays on the page.
 *
 * @remarks
 * Behavior only — it renders no warning UI (pair with `stimeo--alert-dialog` or
 * `stimeo--dialog`) and never touches the server session. Timers are owned by
 * `SafeTimeout` and the listeners are removed on `disconnect()` (Turbo navigation
 * included). Place one on the root element. Every visit reconnects the controller and
 * re-arms the timeout from that moment — `data-turbo-permanent` keeps the element, not
 * the elapsed count. An element that only moves within the page, by a morph or a script,
 * goes on with its cycle: the deadlines stay, and a notice that stands stays up. The control in
 * it that has focus keeps it through a morph, as every element of the page does.
 */
export class IdleController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override values = {
    timeout: { type: Number, default: 900_000 },
    promptBefore: { type: Number, default: 0 },
    // A JSON list read through `parseStringList` rather than Stimulus's `Array`
    // type: that reader throws out of the value observer before any callback
    // runs, so one malformed attribute would stop the detector connecting.
    events: { type: String, default: "" },
    resumeOnActivity: { type: Boolean, default: true },
  };

  static valueConstraints = {
    timeout: NUMBER_BOUNDS.positiveTimer,
    promptBefore: NUMBER_BOUNDS.nonNegative,
  } satisfies NumberValueConstraints<typeof IdleController.values>;
  static override targets = ["prompt", "idle", "fallback"];
  static actions = ["resume"] as const;
  static events = ["prompt", "idle", "active"] as const;

  declare timeoutValue: number;
  declare promptBeforeValue: number;
  declare eventsValue: string;
  declare resumeOnActivityValue: boolean;
  declare readonly promptTargets: HTMLElement[];
  declare readonly idleTargets: HTMLElement[];
  declare readonly fallbackTargets: HTMLElement[];

  /** The element focus goes to from a region that hides. */
  readonly #fallbacks = new HeldTarget(this, "fallback", () => this.fallbackTargets);
  /** The last control left outside the detector's notification regions. */
  #previousFocus: TabStopElement | null = null;
  /** A focus move made by the detector must not wake the detector itself. */
  #retreating = false;

  /** Closes the modals open inside a region and moves focus before its owner hides it. */
  readonly #beforeHide = (region: HTMLElement): void => {
    dismissWithin([region]);
    if (!flatTreeContains(region, deepActiveElement(region.ownerDocument))) return;
    const closing = [
      ...(this.#prompted ? [] : this.promptTargets),
      ...(this.#idle ? [] : this.idleTargets),
    ];
    const leaving = (candidate: Element) =>
      closing.some((item) => flatTreeContains(item, candidate));
    const checks = exitChecks(this.element);
    checks.add(leaving);
    this.#retreating = true;
    try {
      retreatFocus(region, [this.#fallbacks.resolve(), this.#previousFocus], {
        preventScroll: true,
      });
    } finally {
      this.#retreating = false;
      checks.delete(leaving);
    }
  };

  /** The regions of the warning window, revealed alongside `data-prompt`. */
  readonly #promptRegions = new StateRegions(
    this.#regionOptions(() => this.promptTargets),
    this,
  );
  /** The regions of the elapsed timeout, revealed alongside `data-idle`. */
  readonly #idleRegions = new StateRegions(
    this.#regionOptions(() => this.idleTargets),
    this,
  );
  /** Owns the attribute that says the warning window is open. */
  readonly #promptLease = new AttributeLease<HTMLElement>("data-prompt", this);
  /** Owns the attribute that says the timeout has elapsed. */
  readonly #idleLease = new AttributeLease<HTMLElement>("data-idle", this);
  /** Shows the phase again where a morph brought the server's. */
  readonly #morphs = new MorphRenderWatcher(() => this.#reflect());

  readonly #timeouts = new SafeTimeout();
  #idle = false;
  #prompted = false;
  /** Timestamp of the last activity; the timers self-reschedule against it. */
  #lastActivity = 0;
  /** Whether the controller is between `connect()` and `disconnect()`. */
  #connected = false;
  /** Tells a move within the page, through which the cycle goes on, from a detach. */
  readonly #gate = new DetachGate();
  /**
   * The activity listeners on `document`. Releasing them goes through the signal they
   * were registered with, so the removal always matches the registration — capture flag
   * included — whatever `events` says by then.
   */
  readonly #activityListeners = new ListenerSet();
  /** Visibility and focus tracking last for the whole connection. */
  readonly #connectionListeners = new ListenerSet();
  /**
   * Activity types the listeners were last registered for, which a new `events` is
   * compared with.
   */
  #boundEvents: string[] = [];

  /**
   * An activity signal. While a notice stands it counts only when `resumeOnActivity` is on and
   * the signal did not come from inside a notice region: the notice's own controls answer
   * through {@link resume}, and a press on one of them must find it still there when it
   * completes.
   *
   * @param event - the watched event; absent for a return to the tab, which has no origin.
   * @stimeoRuntimeOnly `resumeOnActivity` decides whether this one signal counts; a notice
   *   already standing stays until the next signal reads the declaration again.
   */
  readonly #onActivity = (event?: Event): void => {
    if (this.#retreating) return;
    if (this.#idle || this.#prompted) {
      if (!this.resumeOnActivityValue || (event && this.#fromNotice(event))) return;
    }
    this.#wake();
  };

  readonly #onVisibility = (): void => {
    // Returning to the tab is activity; leaving it keeps the clock running (being
    // away counts toward the timeout).
    if (document.visibilityState === "visible") this.#onActivity();
  };

  /** Whether `control` sits in a region either phase reveals. */
  #inNotice(control: Element): boolean {
    return [...this.promptTargets, ...this.idleTargets].some((region) =>
      flatTreeContains(region, control),
    );
  }

  /** Records departures so an already focused control can become a target without a focusin. */
  readonly #onFocusOut = (event: FocusEvent): void => {
    const from = event.composedPath()[0];
    if (!(from instanceof HTMLElement || from instanceof SVGElement)) return;
    if (!this.#inNotice(from)) this.#previousFocus = from;
  };

  /**
   * Starts a cycle, or goes on with the one under way where the element only moved within the
   * page: the last activity, the deadlines and the phase stay, and nothing is dispatched.
   */
  override connect(): void {
    // Any other connection starts afresh, so the phase that arrived with the DOM — a restored
    // Turbo snapshot, an element carried to another page — describes a period this instance is
    // not in. Reflecting the fresh cycle drops it; leaving it would claim the user is idle for
    // the whole next active window with no `active` to correct it. Normalizing is not a
    // transition, so nothing is dispatched here.
    if (!this.#gate.pending) {
      this.#idle = false;
      this.#prompted = false;
      this.#lastActivity = Date.now();
    }
    this.#gate.cancel();
    this.#connected = true;
    this.#fallbacks.connect();
    this.#reflect();
    // A listener of a modal closed there can turn the controller off.
    if (!this.#connected) return;
    this.#morphs.observe(this.element);
    this.#connectionListeners.add(document, "focusout", this.#onFocusOut, { capture: true });
    this.#connectionListeners.add(document, "visibilitychange", this.#onVisibility);
    this.#bindActivity(parseStringList(this.eventsValue, DEFAULT_ACTIVITY_EVENTS));
    this.#schedule();
  }

  override disconnect(): void {
    this.#connected = false;
    this.#activityListeners.dispose();
    this.#connectionListeners.dispose();
    this.#timeouts.clearAll();
    this.#morphs.disconnect();
    // An element that is out of the page by now can come back on another one, with a cycle of
    // its own; one that is still here can be on the way to its new place.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#letGo());
    else this.#letGo();
  }

  /** Forgets the way back, and gives an element the identifier left its attributes back. */
  #letGo(): void {
    this.#previousFocus = null;
    // The identifier has left an element that stays; its regions follow through their callbacks.
    if (this.element.isConnected && DetachGate.isDetached(this)) {
      this.#promptLease.return(this.element);
      this.#idleLease.return(this.element);
    }
  }

  /**
   * Swaps the watched activity set for the one a runtime change declares. A declaration
   * that parses to the list already registered changes nothing. Stimulus also calls this
   * ahead of `connect()`, which registers the list itself.
   */
  eventsValueChanged(): void {
    if (!this.#connected) return;
    const types = parseStringList(this.eventsValue, DEFAULT_ACTIVITY_EVENTS);
    if (
      types.length === this.#boundEvents.length &&
      types.every((type, index) => type === this.#boundEvents[index])
    )
      return;
    this.#bindActivity(types);
  }

  /**
   * Moves the pending checks to the deadlines a runtime change of `timeout` sets, from the
   * same last activity. Stimulus also calls this ahead of `connect()`, which arms the cycle
   * itself.
   */
  timeoutValueChanged(): void {
    if (this.#connected) this.#schedule();
  }

  /**
   * Moves the pending warning to the deadline a runtime change of `promptBefore` sets, from
   * the same last activity. Stimulus also calls this ahead of `connect()`, which arms the
   * cycle itself.
   */
  promptBeforeValueChanged(): void {
    if (this.#connected) this.#schedule();
  }

  /**
   * Answers the notice: counts as activity now, whatever `resumeOnActivity` declares and
   * wherever the call comes from. A standing warning or idle state ends with `active`; with
   * none standing only the clock restarts.
   */
  resume(): void {
    if (this.#connected) this.#wake();
  }

  /**
   * Records activity and leaves the phase a notice stands in. The hot path (every
   * mousemove, scroll and wheel) is the timestamp alone: the pending checks compare
   * against it when they fire and reschedule themselves, so no timer is torn down per
   * event.
   */
  #wake(): void {
    this.#lastActivity = Date.now();
    if (!this.#idle && !this.#prompted) return;
    this.#idle = false;
    this.#prompted = false;
    this.#reflect();
    this.dispatch("active", { detail: {} });
    this.#arm();
  }

  /** Whether the event passed through a notice region on its way to the document. */
  #fromNotice(event: Event): boolean {
    const path = event.composedPath();
    return [...this.promptTargets, ...this.idleTargets].some((region) => path.includes(region));
  }

  /** Replaces the registered activity listeners with one passive capture listener per type. */
  #bindActivity(types: string[]): void {
    this.#activityListeners.dispose();
    for (const type of types) {
      this.#activityListeners.add(document, type, this.#onActivity, {
        passive: true,
        capture: true,
      });
    }
    this.#boundEvents = types;
  }

  /** Starts a cycle: the activity baseline is now, and the checks are scheduled from it. */
  #arm(): void {
    this.#lastActivity = Date.now();
    this.#schedule();
  }

  /**
   * Schedules the pending checks from the last activity and the current declarations,
   * replacing whatever was pending. Expired deadlines use zero-delay timers. The
   * idle check is scheduled first, so when both deadlines have passed it runs first
   * and the warning check finds the cycle over. A warning already due reports the
   * time left until idle. A raised warning is not scheduled again, and an idle
   * detector schedules nothing.
   *
   * @stimeoRuntimeOnly `timeout` and `promptBefore` time the checks this call schedules.
   */
  #schedule(): void {
    this.#timeouts.clearAll();
    if (this.#idle) return;
    const elapsed = Date.now() - this.#lastActivity;
    const timeout = this.#safeTimeout;
    const prompt = this.#safePromptBefore;
    this.#timeouts.set(() => this.#checkIdle(), this.#delayFor(timeout - elapsed));
    if (this.#prompted || prompt <= 0 || prompt >= timeout) return;
    const left = Math.min(prompt, timeout - elapsed);
    this.#timeouts.set(() => this.#checkPrompt(left), this.#delayFor(timeout - prompt - elapsed));
  }

  /** Clamps the remaining time between zero and the maximum platform timer delay. */
  #delayFor(remaining: number): number {
    return Math.min(Math.max(remaining, 0), MAX_TIMER_DELAY_MS);
  }

  /**
   * Idle-timer callback: go idle only if there has genuinely been no activity for
   * `timeout`; otherwise reschedule for the remaining time. This lets activity events
   * stay O(1) (a timestamp write) while the deadline still tracks the last activity.
   * A clock rewind can put that deadline beyond one platform timer; capped waits
   * recheck the same baseline without advancing the idle transition.
   *
   * @stimeoRuntimeOnly `timeout` sets the deadline this one check compares against; the phase it
   *   shows follows the elapsed time.
   */
  #checkIdle(): void {
    const remaining = this.#safeTimeout - (Date.now() - this.#lastActivity);
    if (remaining > 0) {
      this.#timeouts.set(() => this.#checkIdle(), Math.min(remaining, MAX_TIMER_DELAY_MS));
      return;
    }
    this.#idle = true;
    this.#prompted = false;
    this.#reflect();
    this.dispatch("idle", { detail: {} });
  }

  /**
   * Prompt-timer callback: warn at `promptBefore` before the idle deadline. A window
   * narrowed while the cycle runs can push the warning onto the deadline or past it,
   * and the phase it belongs to is the one before idle, so a lapsed cycle keeps the
   * phase it reached. The next window opens with the cycle that activity arms.
   * Clock rewinds use capped waits while retaining the same warning deadline.
   *
   * @param left - the time before idle that the warning reports; a check that has to wait
   *   again reports the whole window when it comes due.
   * @stimeoRuntimeOnly `timeout` and `promptBefore` set the deadlines this one check compares
   *   against; the phase it shows follows the elapsed time.
   */
  #checkPrompt(left = this.#safePromptBefore): void {
    if (this.#idle) return;
    const remaining =
      this.#safeTimeout - this.#safePromptBefore - (Date.now() - this.#lastActivity);
    if (remaining > 0) {
      this.#timeouts.set(() => this.#checkPrompt(), Math.min(remaining, MAX_TIMER_DELAY_MS));
      return;
    }
    this.#prompted = true;
    this.#reflect();
    this.dispatch("prompt", { detail: { remaining: left } });
  }

  /** Takes hold of the element focus goes to from a hidden region when it arrives. */
  fallbackTargetConnected(): void {
    this.#fallbacks.resolve();
  }

  /** Lets go of a fallback that no longer resolves as the target. */
  fallbackTargetDisconnected(fallback: HTMLElement): void {
    this.#fallbacks.depart(fallback);
  }

  /** Applies the current phase to a warning region inserted or replaced at runtime. */
  promptTargetConnected(): void {
    if (this.#connected) this.#promptRegions.reflect(this.element, this.#prompted);
  }

  /** Gives a region that is no warning region any more the author's `hidden` back. */
  promptTargetDisconnected(region: HTMLElement): void {
    if (!isOwnTarget(this, this.promptTargets, region)) this.#promptRegions.depart(region);
  }

  /** Applies the current phase to an idle region inserted or replaced at runtime. */
  idleTargetConnected(): void {
    if (this.#connected) this.#idleRegions.reflect(this.element, this.#idle);
  }

  /** Gives a region that is no idle region any more the author's `hidden` back. */
  idleTargetDisconnected(region: HTMLElement): void {
    if (!isOwnTarget(this, this.idleTargets, region)) this.#idleRegions.depart(region);
  }

  /** The regions one phase reveals, and how focus leaves one that hides. */
  #regionOptions(whenTrue: () => readonly HTMLElement[]): StateRegionsOptions {
    return focusRegions(whenTrue, () => this.#connected, this.#beforeHide);
  }

  /**
   * Writes the phase to the element and to the declared regions. Both hooks and both
   * regions are a pure function of the two flags, so every place that moves a flag ends
   * here and the markup can never disagree with the phase the detector is in.
   */
  #reflect(): void {
    const { element } = this;
    this.#promptLease.write(element, this.#prompted ? "true" : null);
    this.#idleLease.write(element, this.#idle ? "true" : null);
    this.#promptRegions.reflect(element, this.#prompted);
    this.#idleRegions.reflect(element, this.#idle);
  }
  /** Current `timeout` declaration resolved against its numeric contract. */
  get #safeTimeout(): number {
    return this.#numbers.read(
      this,
      "timeout",
      this.timeoutValue,
      IdleController.values.timeout.default,
      IdleController.valueConstraints.timeout,
    );
  }

  /** Current `promptBefore` declaration resolved against its numeric contract. */
  get #safePromptBefore(): number {
    return this.#numbers.read(
      this,
      "promptBefore",
      this.promptBeforeValue,
      IdleController.values.promptBefore.default,
      IdleController.valueConstraints.promptBefore,
    );
  }
}
