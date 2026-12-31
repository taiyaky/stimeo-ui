import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { deepActiveElement, flatTreeContains, type TabStopElement } from "../utils/focus_candidate";
import { isFocusLost } from "../utils/focus_deposit";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { isConcealed } from "../utils/retreat_focus";
import { SafeTimeout } from "../utils/safe_timeout";

/**
 * Headless **focus scope**: exposes the shared `FocusTrap` primitive as a standalone,
 * declarative focus boundary — `Tab` cycling, initial focus, and restore-on-release —
 * for any region, without building a full modal. No dedicated APG pattern; it is the
 * primitive the overlay patterns use, surfaced for direct use.
 *
 * Markup contract (identifier: `stimeo--focus`):
 *   <div id="scope" data-controller="stimeo--focus" data-stimeo--focus-trap-value="true">
 *     <input data-stimeo--focus-target="initial" />
 *     …
 *   </div>
 *
 * While `trap` is on, `Tab` / `Shift+Tab` cycle within the element, focus moves to the
 * `initial` target (or the first focusable) when `auto`, `Escape` releases it, and on
 * release focus returns to the opener when `restore`. With `inert` the rest of the page
 * is made `inert` (a hard, modal-style isolation); left off it is a soft boundary —
 * `Tab` still cycles but the background stays reachable. The element carries
 * `data-focus-trapped` while active and emits `activate` / `deactivate`.
 *
 * `trap` and `inert` are watched for changes. `inert` rewritten mid-trap isolates or
 * releases the background in place, without restarting the trap: the opener it recorded
 * and its place on the Escape stack stay. Focus moves only when isolating would strand it
 * in the background — it then goes where activation sends it. `auto` is read when the
 * trap turns on and `restore` when it turns off, so rewriting one mid-trap describes the
 * next activation or the coming release.
 *
 * `activate` and `deactivate` dispatch `{}`.
 *
 * @remarks
 * Behavior only — it does not open/close or render an overlay (pair with `stimeo--dialog`)
 * and does not move DOM (pair with `stimeo--portal`). It reuses the shared `FocusTrap`, so
 * it never scroll-locks the page (unlike the modal overlays) and tracks live focusable children
 * (dynamic additions are picked up on the next `Tab`). The opener is recorded on
 * activate and refocused on release if still present. Everything is torn down on
 * `disconnect()` (Turbo navigation included) without yanking focus. A scope that only moved
 * within the page stays on through it, with the opener it recorded: focus is where it was,
 * also where the move takes it off the element, and nothing is announced.
 *
 * **A Turbo morph leaves the scope as the user left it**, entered or released, where the element
 * keeps an authored `id` or `data-value`, every present key matches, and the server renders the
 * same `trap` as before. A changed `trap`, or any `trap` on an element with neither key, applies as
 * any other change of the Value does.
 */
export class FocusController extends Controller<HTMLElement> {
  static override targets = ["initial"];
  static override values = {
    trap: { type: Boolean, default: false },
    auto: { type: Boolean, default: true },
    restore: { type: Boolean, default: true },
    inert: { type: Boolean, default: false },
  };
  static actions = ["activate", "deactivate"] as const;
  static events = ["activate", "deactivate"] as const;

  declare readonly initialTargets: HTMLElement[];

  declare trapValue: boolean;
  declare autoValue: boolean;
  declare restoreValue: boolean;
  declare inertValue: boolean;

  /** The element focus moves to on activation. */
  readonly #initials = new HeldTarget(this, "initial", () => this.initialTargets);

  /** Owns the `trap` Value that `activate()` and `deactivate()` write. */
  readonly #declared = new AttributeLease<HTMLElement>(`data-${this.identifier}-trap-value`, this);
  /** Owns the `data-focus-trapped` that says the trap is on. */
  readonly #hook = new AttributeLease<HTMLElement>("data-focus-trapped", this);
  /**
   * Brings the trap and what says so in line with what a morph rendered. A Value written and
   * taken off again within one task is no change to Stimulus.
   */
  readonly #morphs = new MorphRenderWatcher(() => {
    this.#followTrap();
    this.#reflect();
  });

  /** Whether the controller is on the page's element; `trap` turns the scope on ahead of it. */
  #connected = false;

  /** Tells a move of the element within the page from its detach. */
  readonly #gate = new DetachGate();

  /** Whether the scope goes on after a move, which is no activation: it sends focus nowhere. */
  #isSettling = false;

  /** The element inside the scope that has focus, or had it when a move took the scope. */
  #focused: TabStopElement | null = null;
  /** Forgets that element once focus has gone down by anything but a move. */
  readonly #focusLapse = new SafeTimeout();

  /** The focus listeners of one connection. */
  readonly #listeners = new ListenerSet();

  readonly #trap = new FocusTrap(() => this.element, {
    // A focus scope is not a modal: never lock scroll, and only isolate the background
    // when `inert` is requested. `auto` gates the initial focus move; Escape releases.
    lockScroll: false,
    isolate: () => this.inertValue,
    autoFocus: () => this.autoValue && !this.#isSettling,
    initialFocus: () => {
      const element = this.#initials.resolve();
      return this.element.contains(element) ? element : null;
    },
    onDismiss: () => this.deactivate(),
    onEscape: () => this.deactivate(),
  });

  /**
   * Applies a changed `inert` to a running trap in place. Outside an activation (before
   * `connect()` or after `disconnect()`) the trap is inactive and the next activation reads
   * the value.
   */
  inertValueChanged(): void {
    this.#trap.refreshIsolation();
  }

  /** Stimulus drives activation from the `trap` value (also fires on connect). */
  trapValueChanged(): void {
    this.#followTrap();
  }

  /**
   * Turns the scope on or off as `trap` declares.
   *
   * @stimeoRenderRoot
   */
  #followTrap(): void {
    if (this.trapValue) this.#activate();
    else this.#deactivate();
  }

  override connect(): void {
    const isMoved = this.#gate.pending;
    this.#gate.cancel();
    this.#connected = true;
    this.#trap.connect();
    this.#initials.connect();
    // Stimulus delivers no `trap` it delivered before, as on a scope that comes back.
    if (!this.trapValue) this.#deactivate();
    else if (isMoved && this.#trap.active) this.#goOn();
    else this.#trap.activate();
    this.#reflect();
    this.#noteFocus();
    this.#listeners.add(this.element, "focusin", this.#noteFocus);
    this.#listeners.add(this.element, "focusout", this.#onFocusout);
    this.#morphs.observe(this.element);
  }

  /**
   * Goes on with the trap at the place the scope moved to, with focus where the user had it.
   * An engine without `moveBefore`, and any script that inserts the scope anew, takes focus off
   * what moves.
   */
  #goOn(): void {
    this.#isSettling = true;
    this.#trap.refreshContainer();
    this.#isSettling = false;
    if (this.#trap.active && isFocusLost()) this.#focused?.focus({ preventScroll: true });
  }

  /** Keeps track of the element inside the scope that has focus. */
  readonly #noteFocus = (): void => {
    const active = deepActiveElement(document) as TabStopElement | null;
    this.#focused = flatTreeContains(this.element, active) ? active : null;
  };

  /**
   * Chromium reports the control that a script's move takes out, as it does one whose focus the
   * user puts down; only the move is answered within the task.
   */
  readonly #onFocusout = (): void => {
    this.#focusLapse.set(this.#noteFocus, 0);
  };

  /** Takes hold of the element focus moves to on activation when it arrives. */
  initialTargetConnected(): void {
    this.#initials.resolve();
  }

  /** Lets go of an element that no longer resolves as the one focus moves to. */
  initialTargetDisconnected(element: HTMLElement): void {
    this.#initials.depart(element);
  }

  override disconnect(): void {
    this.#connected = false;
    this.#morphs.disconnect();
    this.#listeners.dispose();
    // Only a scope that traps has anything to take along; one that Turbo carries to the next
    // page leaves the document on the way, and ends here.
    if (this.#trap.active && this.element.isConnected) {
      this.#gate.disconnected(this, () => this.#end());
    } else this.#end();
  }

  /**
   * Releases without restoring focus. This is a teardown, not a user-driven close, so it
   * intentionally does NOT emit `deactivate` or reset `trapValue` (which would resurrect on a
   * Turbo cache restore); the event travels with a release asked for through the public
   * `deactivate()` action or the `trap` value.
   */
  #end(): void {
    this.#focused = null;
    this.#focusLapse.clearAll();
    this.#trap.disconnect(this);
    this.#reflect();
    if (this.element.isConnected && DetachGate.isDetached(this)) {
      this.#declared.return(this.element);
    }
  }

  /**
   * Turns the trap on. Acts synchronously and keeps the `trap` value in sync. A scope that is
   * hidden, or on its way out, stays off, and so does one whose controller was turned off.
   */
  activate(): void {
    if (!this.#connected || isConcealed(this.element, null)) return;
    this.#declared.write(this.element, "true");
    this.#activate();
  }

  /** Turns the trap off (also wired to Escape). */
  deactivate(): void {
    this.#declared.write(this.element, "false");
    this.#deactivate();
  }

  #activate(): void {
    if (this.#trap.active) return;
    this.#trap.activate();
    if (!this.#trap.active) return;
    this.#reflect();
    this.dispatch("activate", { detail: {} });
  }

  /** @stimeoRuntimeOnly `restore` decides whether releasing this one trap returns focus. */
  #deactivate(): void {
    if (!this.#trap.active) return;
    this.#trap.deactivate({ restoreFocus: this.restoreValue });
    this.#reflect();
    this.dispatch("deactivate", { detail: {} });
  }

  /** Says on the element whether the trap is on. */
  #reflect(): void {
    if (this.#trap.active) this.#hook.write(this.element, "true");
    else this.#hook.return(this.element);
  }
}
