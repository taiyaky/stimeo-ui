import { Controller } from "@hotwired/stimulus";
import { announcesAfterFocus } from "../utils/announce";
import { uniqueId } from "../utils/aria_ids";
import { DetachGate } from "../utils/detach_gate";
import { KeyedTimers } from "../utils/keyed_timers";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { OwnedText } from "../utils/owned_text";
import { SafeTimeout } from "../utils/safe_timeout";
import { targetSelector } from "../utils/target_selector";

/** The two politeness levels this controller keeps a region for. */
const LEVELS = ["polite", "assertive"] as const;

/** One of the politeness levels in {@link LEVELS}. */
type Level = (typeof LEVELS)[number];

/** One accepted message and whether its write gives focus speech a head start. */
type Announcement = { text: string; afterFocus: boolean };

/** Time for focus speech to start before the next polite live-region write. */
const FOCUS_SETTLE_MS = 500;

/** Suffix of the marker on a live region this controller generated; see the class remarks. */
const STAND_IN = "stand-in";

/** Suffix of the marker on a region holding a message this controller wrote. */
const ANNOUNCED = "announced";

/**
 * Headless, shared **live-region announcer** — a polite/assertive screen-reader
 * announcement base (no dedicated APG pattern; follows the WAI-ARIA "Alert" /
 * "Status" live-region guidance and WCAG 2.2 **4.1.3 Status Messages**).
 *
 * Markup contract (identifier: `stimeo--announcer`):
 *   <!-- Place once per page; the consumer visually hides the regions in CSS. -->
 *   <div data-controller="stimeo--announcer">
 *     <div data-stimeo--announcer-target="polite" aria-live="polite" aria-atomic="true"></div>
 *     <div data-stimeo--announcer-target="assertive" aria-live="assertive" aria-atomic="true"></div>
 *   </div>
 *
 *   <!-- Attribute-only trigger: declare the activation event explicitly. -->
 *   <button data-action="click->stimeo--announcer#announce"
 *           data-stimeo--announcer-message-param="Saved"
 *           data-stimeo--announcer-assertive-param="false">Save</button>
 *
 *   <!-- Programmatic trigger (e.g. from another controller / Turbo Stream). -->
 *   window.dispatchEvent(new CustomEvent("stimeo--announcer:announce", {
 *     detail: { message: "12 results", assertive: false },
 *   }))
 *
 * The announcer is the shared live region other controllers hand their messages
 * to (`stimeo--auto-submit`, `stimeo--flash` and `stimeo--bulk-select` among
 * them) instead of each carrying their own.
 *
 * @remarks
 * Behavior only, with **one deliberate exception**: when a `polite`/`assertive`
 * target is absent the controller *generates* the missing region **on connect**
 * and applies the canonical visually-hidden inline style (see {@link visuallyHide}).
 * Consumers can supply their own targets to control their appearance. Creating a
 * region up front gives assistive technology time to register it before its first
 * update. The controller never moves focus — announcements must not steal it
 * (WCAG 2.2 4.1.3). Listeners, the queues and the clear timers are torn down, and any
 * generated regions removed, once the element is really detached. An in-page move,
 * and a `data-turbo-permanent` announcer Turbo carries to the next page, reconnect
 * the same instance with its queue and clearing timers still active.
 *
 * **Generated regions are marked, so a restore never doubles them.** Each
 * stand-in carries `data-<identifier>-stand-in`. The region set is kept whole until
 * the controller is detached, so a stand-in can reach a copy of the page — a page Turbo
 * restores from its cache is one. The teardown removes the stand-ins a connection
 * generated, so a marked child a host arrives with came from an earlier one:
 * `connect()` drops it before generating its own, and it never sits as a second
 * region beside the new stand-in or an authored target.
 *
 * **A restored page clears recorded message text on connect.** A region holding a
 * message this controller wrote carries `["text", original, written]` in
 * `data-<identifier>-announced` until the message
 * is cleared after `clearAfter`. The teardown drops the clearing timers, so a connection
 * that is not the other half of a move empties only a region still holding that
 * recorded text alone. Authored replacements, element children, and invalid records
 * stay. Nothing is dropped or emptied on `turbo:before-cache`, which Turbo
 * also dispatches on pages that stay (a promoted frame navigation, a state-less
 * `popstate`, a refresh of a cached URL). Queued messages can still reach their regions.
 *
 * **Each politeness level has its own queue.** Assistive technology may combine rapid
 * updates to a live region. The controller writes one queued message per task to a region
 * that already exists. Assertive messages can proceed while polite ones are queued.
 *
 * **One region per politeness receives messages.** The controller uses the
 * first authored target when present and a generated stand-in otherwise. It
 * retires the stand-in when an authored target is present and replaces a
 * stand-in taken off the page without waiting for the next message.
 *
 * **A Turbo morph leaves a message its time.** The server's HTML has neither the stand-ins nor
 * the text of an authored region, and a message taken away in the task it was written in is
 * never spoken. A morph leaves the stand-ins alone, and an authored region until its message
 * is cleared; what the server changed on that region arrives with the next morph.
 */
export class AnnouncerController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["polite", "assertive"];
  static override values = {
    clearAfter: { type: Number, default: 1000 },
    dedupeReannounce: { type: Boolean, default: true },
  };

  static valueConstraints = {
    clearAfter: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof AnnouncerController.values>;
  static actions = ["announce"] as const;

  declare readonly politeTarget: HTMLElement;
  declare readonly assertiveTarget: HTMLElement;
  declare readonly politeTargets: HTMLElement[];
  declare readonly assertiveTargets: HTMLElement[];
  declare readonly hasPoliteTarget: boolean;
  declare readonly hasAssertiveTarget: boolean;

  declare clearAfterValue: number;
  declare dedupeReannounceValue: boolean;

  /**
   * Keeps the regions from the morphs that would take a message away. One that takes the
   * controller off its element has done so by now, and nothing would clear the message then.
   */
  readonly #onBeforeMorph = (event: Event): void => {
    if (DetachGate.isDetached(this)) return;
    const region = event.target as HTMLElement;
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    const kept = newElement
      ? this.#regionTimers.has(region) && this.#isSameRegion(region, newElement)
      : [...this.#generated.values()].includes(region);
    if (kept) event.preventDefault();
  };

  /** Drain timers, which belong to a politeness level rather than to a region. */
  readonly #timers = new SafeTimeout();

  /** Tells an in-page move or a permanent carry from a real detach. */
  readonly #gate = new DetachGate();

  /** The announce listeners, released by the teardown a real detach runs. */
  readonly #listeners = new ListenerSet();

  /** The auto-clear each region may have outstanding; a newer message releases it. */
  readonly #regionTimers = new KeyedTimers<HTMLElement>();

  /** The stand-in last generated per absent target, which may have left the document since. */
  readonly #generated = new Map<Level, HTMLElement>();

  /** The stand-in marker, in the namespace this controller is registered under. */
  get #standIn(): string {
    return `data-${this.identifier}-${STAND_IN}`;
  }

  /** The written-message marker, in the namespace this controller is registered under. */
  readonly #messageText = new OwnedText(`data-${this.identifier}-${ANNOUNCED}`);

  /** Messages waiting to be written, oldest first, one queue per politeness. */
  readonly #queues = new Map<Level, Announcement[]>();

  /** Politeness levels whose next drain is already armed. */
  readonly #draining = new Set<Level>();

  /** Collapses a batch of target callbacks (and morph removals) into one pass. */
  readonly #reconcile = new MicrotaskCoalescer(() => this.#reconcileRegions());

  /**
   * Watches the host's own children for a generated region disappearing. A morph
   * drops it — the server's HTML never had it — and no target callback reports
   * that, because a generated region carries no target attribute. `subtree` stays
   * off so writing a message inside a region does not re-enter this pass.
   */
  readonly #hostWatch = new MutationObserver(() => {
    this.#reconcile.schedule();
  });

  /**
   * Guards against handling the same CustomEvent twice. An event dispatched on
   * the controller element with `bubbles: true` reaches both the element and the
   * `window` listener; this WeakSet ensures it announces only once.
   */
  readonly #handled = new WeakSet<Event>();

  /** Receives programmatic announcements at the element or bubbled to `window`. */
  readonly #onAnnounceEvent = (event: Event): void => {
    if (this.#handled.has(event)) return;
    this.#handled.add(event);
    const detail = (event as CustomEvent<unknown>).detail;
    const message = this.#messageFromDetail(detail);
    if (!message) return;
    this.#announce(message, this.#assertiveFromDetail(detail), announcesAfterFocus(event));
  };

  /**
   * Seats the regions and starts listening. The reconnection that completes an in-page
   * move or a permanent carry finds all of it in place, the queues and timers included.
   */
  override connect(): void {
    const moved = this.#gate.pending;
    this.#gate.cancel();
    if (moved) return;
    this.#reconcile.activate();
    this.#dropInheritedStandIns();
    this.#emptyInheritedMessages();
    // Materialise any missing region now, so it is in the accessibility tree
    // before the first message rather than appearing with it.
    this.#reconcileRegions();
    this.#hostWatch.observe(this.element, { childList: true });
    this.#listeners.add(this.element, "stimeo--announcer:announce", this.#onAnnounceEvent);
    this.#listeners.add(window, "stimeo--announcer:announce", this.#onAnnounceEvent);
    this.#listeners.add(this.element, "turbo:before-morph-element", this.#onBeforeMorph);
  }

  /** Tears everything down once the element is really detached. */
  override disconnect(): void {
    this.#gate.disconnected(this, () => this.#teardown());
  }

  /** Releases the listeners, the queues, the timers and the stand-ins. */
  #teardown(): void {
    this.#reconcile.cancel();
    this.#hostWatch.disconnect();
    this.#listeners.dispose();
    this.#timers.clearAll();
    this.#regionTimers.clearAll();
    this.#queues.clear();
    this.#draining.clear();
    this.#removeGenerated();
  }

  /** Retires the stand-in once the consumer supplies a polite region. */
  politeTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Materialises a stand-in once the consumer's polite region goes away. */
  politeTargetDisconnected(): void {
    this.#reconcile.schedule();
  }

  /** Retires the stand-in once the consumer supplies an assertive region. */
  assertiveTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Materialises a stand-in once the consumer's assertive region goes away. */
  assertiveTargetDisconnected(): void {
    this.#reconcile.schedule();
  }

  /**
   * Supplies a stand-in for each missing target and reports whether a region was
   * created. Retires a stand-in when an authored target is present.
   *
   * A region created here is not written to in the same task: assistive tech
   * reports changes to regions it already knows about, so {@link #drain} waits a
   * task whenever this says a region is new.
   */
  #reconcileRegions(): boolean {
    let created = false;
    for (const level of LEVELS) {
      if (this.#hasTargetFor(level)) {
        // The consumer owns this politeness now; a stand-in would be a second
        // region for it, and an empty one nothing ever writes to.
        this.#generated.get(level)?.remove();
        continue;
      }
      const existing = this.#generated.get(level);
      if (existing?.isConnected) continue;
      this.#generated.set(level, this.#createRegion(level));
      created = true;
    }
    return created;
  }

  /** Whether the server still renders `region` for the politeness it has. */
  #isSameRegion(region: HTMLElement, rendered: Element): boolean {
    return LEVELS.some((level) =>
      [region, rendered].every((element) =>
        element.matches(targetSelector(this.identifier, level)),
      ),
    );
  }

  /** Whether the consumer supplied a target for `level`. */
  #hasTargetFor(level: Level): boolean {
    return level === "assertive" ? this.hasAssertiveTarget : this.hasPoliteTarget;
  }

  /** Builds a visually hidden, marked live region for `level` and attaches it. */
  #createRegion(level: Level): HTMLElement {
    const region = document.createElement("div");
    region.setAttribute("aria-live", level);
    region.setAttribute("aria-atomic", "true");
    region.setAttribute(this.#standIn, "");
    // Without an `id` of its own, a morph renders an element of the server's into this one.
    region.id ||= uniqueId(this.identifier);
    visuallyHide(region);
    this.element.appendChild(region);
    return region;
  }

  /** Removes the stand-ins the host arrived with; see the class remarks. */
  #dropInheritedStandIns(): void {
    for (const child of Array.from(this.element.children)) {
      if (child.hasAttribute(this.#standIn)) child.remove();
    }
  }

  /**
   * Empties the authored regions that hold a message this controller wrote, which no
   * clearing timer of this connection is left to clear; see the class remarks.
   */
  #emptyInheritedMessages(): void {
    for (const region of [...this.politeTargets, ...this.assertiveTargets]) {
      this.#messageText.clear(region);
    }
  }

  /** Removes the stand-ins this connection generated; authored targets stay. */
  #removeGenerated(): void {
    for (const region of this.#generated.values()) region.remove();
  }

  /**
   * Announces a message. Reads the text from a Stimulus action param
   * (`message`, plus optional `assertive`) for attribute-only triggers, falling
   * back to a CustomEvent `detail` when the same handler is wired to an event.
   * An empty/non-string message is ignored so untrusted payloads cannot blank
   * the region.
   */
  announce(event: Event): void {
    const params = (event as { params?: Record<string, unknown> }).params;
    const fromParam = params?.message;
    const message =
      typeof fromParam === "string" && fromParam.length > 0
        ? fromParam
        : this.#messageFromDetail((event as CustomEvent<unknown>).detail);
    if (!message) return;

    const assertive =
      params?.assertive === true ||
      this.#assertiveFromDetail((event as CustomEvent<unknown>).detail);
    this.#announce(message, assertive, announcesAfterFocus(event));
  }

  /** Queues the message for its politeness level and schedules the next write. */
  #announce(text: string, assertive: boolean, afterFocus: boolean): void {
    const level: Level = assertive ? "assertive" : "polite";
    const announcement = { text, afterFocus: !assertive && afterFocus };
    const queue = this.#queues.get(level);
    if (queue) {
      queue.push(announcement);
    } else {
      this.#queues.set(level, [announcement]);
    }
    this.#scheduleDrain(level);
  }

  /** Arms one drain pass for `level`; further messages ride the pass already armed. */
  #scheduleDrain(level: Level, delay = 0): void {
    if (this.#draining.has(level)) return;
    this.#draining.add(level);
    this.#timers.set(() => {
      this.#draining.delete(level);
      this.#drain(level);
    }, delay);
  }

  /**
   * Writes one queued message, then arms the next pass while the queue holds more.
   *
   * A pass can wait for focus speech, give a new region time to enter the
   * accessibility tree, or clear duplicate text for `dedupeReannounce`. In each
   * case the message stays in the queue for the next pass.
   *
   * @stimeoRuntimeOnly `dedupeReannounce` decides whether one queued message is spoken again; the
   *   region's text is the message itself.
   */
  #drain(level: Level): void {
    const queue = this.#queues.get(level);
    const announcement = queue?.[0];
    if (queue === undefined || announcement === undefined) return;

    if (announcement.afterFocus) {
      announcement.afterFocus = false;
      this.#scheduleDrain(level, FOCUS_SETTLE_MS);
      return;
    }

    const message = announcement.text;
    const created = this.#reconcileRegions();
    const region = this.#regionFor(level);
    // With nothing created every politeness has a seated region; the second check
    // narrows the type.
    if (created || region === undefined) {
      this.#scheduleDrain(level);
      return;
    }

    if (this.dedupeReannounceValue && region.textContent === message) {
      region.textContent = "";
      this.#messageText.forget(region);
      this.#scheduleDrain(level);
      return;
    }

    queue.shift();
    // Release the previous message's timer even when this message has no deadline.
    this.#regionTimers.clear(region);
    this.#messageText.write(region, message, undefined, true);
    this.#scheduleClear(region);
    if (queue.length > 0) this.#scheduleDrain(level);
  }

  /**
   * Clears the region after `clearAfter` ms if it still shows only the message this
   * controller recorded there. A newer message re-arms the timer. A value of 0
   * disables timed clearing. Negative values fall back to 1000 ms.
   *
   * @stimeoRuntimeOnly `clearAfter` is the delay of the one clearing timer this call arms.
   */
  #scheduleClear(region: HTMLElement): void {
    if (this.#safeClearAfter <= 0) return;
    this.#regionTimers.set(
      region,
      () => {
        this.#messageText.clear(region);
      },
      this.#safeClearAfter,
    );
  }

  /**
   * Returns the first authored target for `level` or its generated stand-in.
   * Reconcile the regions before writing because a morph can remove a stand-in
   * from the DOM.
   */
  #regionFor(level: Level): HTMLElement | undefined {
    if (level === "assertive" && this.hasAssertiveTarget) return this.assertiveTarget;
    if (level === "polite" && this.hasPoliteTarget) return this.politeTarget;
    return this.#generated.get(level);
  }

  /** Extracts a non-empty string `message` from a CustomEvent detail, else null. */
  #messageFromDetail(detail: unknown): string | null {
    if (detail && typeof detail === "object" && "message" in detail) {
      const value = (detail as Record<string, unknown>).message;
      if (typeof value === "string" && value.length > 0) return value;
    }
    return null;
  }

  /** Reads an `assertive === true` flag from a CustomEvent detail (default polite). */
  #assertiveFromDetail(detail: unknown): boolean {
    return (
      !!detail &&
      typeof detail === "object" &&
      (detail as Record<string, unknown>).assertive === true
    );
  }
  /** Current `clearAfter` declaration resolved against its numeric contract. */
  get #safeClearAfter(): number {
    return this.#numbers.read(
      this,
      "clearAfter",
      this.clearAfterValue,
      AnnouncerController.values.clearAfter.default,
      AnnouncerController.valueConstraints.clearAfter,
    );
  }
}

/**
 * Applies the canonical visually-hidden ("sr-only") inline style to a generated
 * live region so its text is announced without being seen. Inline so the library
 * stays self-contained when the consumer provides no target/CSS of its own.
 */
export function visuallyHide(node: HTMLElement): void {
  const { style } = node;
  style.position = "absolute";
  style.width = "1px";
  style.height = "1px";
  style.margin = "-1px";
  style.padding = "0";
  style.border = "0";
  style.overflow = "hidden";
  style.clip = "rect(0 0 0 0)";
  style.clipPath = "inset(50%)";
  style.whiteSpace = "nowrap";
}
