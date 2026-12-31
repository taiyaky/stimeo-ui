import { Controller } from "@hotwired/stimulus";
import { uniqueId } from "../utils/aria_ids";
import { AttributeLease } from "../utils/attribute_lease";
import { authoredInteger } from "../utils/authored_integer";
import { DetachGate } from "../utils/detach_gate";
import { ListenerSet } from "../utils/listener_set";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { prefersReducedMotion } from "../utils/reduced_motion";
import { isSameItem } from "../utils/same_item";

/** The animation length used when `duration` falls outside its domain. */
const DEFAULT_DURATION = 1200;

/**
 * Headless **count-up**: animates a number from `from` up to the value already
 * in the DOM — typically started the moment the element scrolls into view by
 * composing with the `stimeo--intersection` primitive (the classic "animate
 * when visible"). Use `stimeo--countdown` for a time-based countdown.
 *
 * Markup contract (identifier: `stimeo--count-up`):
 *   <span id="users" data-controller="stimeo--intersection stimeo--count-up"
 *         data-stimeo--intersection-once-value="true"
 *         data-action="stimeo--intersection:enter->stimeo--count-up#start">1200</span>
 *
 * The **final number stays authored in the markup** (SEO / no-JS / SR read the
 * real value); `start` animates the displayed text from `from` to it over
 * `duration` ms with an ease-out curve, then restores the exact authored text.
 * With `once` (default) later starts are ignored (`data-count-up-done` records
 * a finished run across Turbo cache restores). `from` and `duration` are read as
 * a run starts: a running animation keeps the values it began with, the next run
 * reads the new ones, and a change on its own starts nothing.
 *
 * Only the text node holding the number is animated, so sibling markup — a unit
 * in a `<small>`, a label in a `<b>` — is left where the author put it.
 *
 * `end` dispatches `{ value }`.
 *
 * @remarks
 * Behavior only — no formatting is imposed: the authored text is read for the
 * integer it displays and restored verbatim at the end; intermediate frames
 * render plain integers. Accessibility: when the user prefers reduced motion the
 * animation is skipped entirely (the value just stays final — WCAG 2.3.3).
 * During a run the ticking number is wrapped in a `role="img"` element named
 * with the authored text, which is where a name is allowed to live — the host
 * keeps whatever semantics it had, so a `<dd>` stays a definition. That wrapper
 * doubles as the interrupted-run record `connect()` restores from after a Turbo
 * cache snapshot taken mid-animation. The animation frame is canceled on
 * `disconnect()` (Turbo navigation included) and the authored text restored.
 *
 * **A Turbo morph preserves a running or finished count** when the server repeats the number and
 * the element retains its identity. It needs an authored `id` or `data-value`, with every present
 * key matching. A changed number appears immediately. A run it interrupts reports that number at
 * `end`.
 */
export class CountUpController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override values = {
    duration: { type: Number, default: DEFAULT_DURATION },
    from: { type: Number, default: 0 },
    once: { type: Boolean, default: true },
  };

  static valueConstraints = {
    duration: NUMBER_BOUNDS.positive,
    from: NUMBER_BOUNDS.finite,
  } satisfies NumberValueConstraints<typeof CountUpController.values>;
  static actions = ["start"] as const;
  static events = ["end"] as const;

  declare durationValue: number;
  declare fromValue: number;
  declare onceValue: boolean;

  #frame: number | null = null;

  /** Owns the mark of a finished run. */
  readonly #done = new AttributeLease<HTMLElement>("data-count-up-done", this);

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /** Tells a move within the page, which a run under way outlives, from every other disconnect. */
  readonly #gate = new DetachGate();

  /**
   * Puts the ticking number into what a morph renders for the same number, so the morph finds
   * nothing to change there and the count goes on.
   */
  readonly #onBeforeMorph = (event: Event): void => {
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    if (this.#frame === null || event.target !== this.element || !newElement) return;
    const ticker = this.#ownedTicker();
    const node = this.#numericNode(newElement);
    if (!ticker || node?.data !== ticker.getAttribute("aria-label")) return;
    if (isSameItem(this.element, newElement)) node.replaceWith(ticker.cloneNode(true));
  };

  /** The animation length, with a declaration outside its domain read as the default. */
  get #duration(): number {
    return this.#safeDuration;
  }

  /** The starting value, with a declaration that is not a finite number read as zero. */
  get #from(): number {
    return this.#safeFrom;
  }

  override connect(): void {
    this.#gate.cancel();
    this.#listeners.add(this.element, "turbo:before-morph-element", this.#onBeforeMorph);
    // The element only moved within the page: its run goes on.
    if (this.#frame !== null) return;
    // A cached page can contain a frame from an unfinished count.
    // The ticker's aria-label holds the authored text to restore.
    const ticker = this.#ownedTicker();
    if (ticker === null) return;
    const authored = ticker.getAttribute("aria-label");
    this.#unwrap(ticker, authored);
    if (authored !== null) this.#done.write(this.element, "true");
  }

  override disconnect(): void {
    this.#listeners.dispose();
    // An element that is out of the page by now can come back on another one, where the run
    // is over; one that is still here can be on the way to its new place.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#letGo());
    else this.#letGo();
  }

  /** Cancels a live run, restoring the element's authored text. */
  #letGo(): void {
    if (this.#frame !== null) this.#settle();
    if (this.element.isConnected && DetachGate.isDetached(this)) this.#done.return(this.element);
  }

  /**
   * Starts the animation (typically from `stimeo--intersection:enter` via
   * `data-action`). No-ops while running, and after a finished run when `once`.
   * The run keeps the `from` and `duration` read here to its last frame.
   */
  start(): void {
    if (this.#frame !== null) return;
    if (this.onceValue && this.element.hasAttribute("data-count-up-done")) return;

    const node = this.#numericNode();
    if (node === null) return;
    const authored = node.data;
    const target = authoredInteger(authored) as number;

    // Reduced motion: no ticking, just the final value (WCAG 2.3.3).
    if (prefersReducedMotion()) {
      this.#done.write(this.element, "true");
      this.dispatch("end", { detail: { value: target } });
      return;
    }

    // A name may not live on every host — a `<span>` prohibits one, and a role
    // that permits naming would cost a `<dd>` its own semantics — so the ticking
    // number gets a wrapper that permits naming, and the name carries the
    // authored text AT should hear instead of the ticks.
    const ticker = this.#wrap(node, authored);
    const from = this.#from;
    const duration = this.#duration;
    const started = performance.now();
    const step = (now: number): void => {
      const t = Math.min((now - started) / duration, 1);
      const eased = 1 - (1 - t) ** 3; // ease-out cubic
      ticker.textContent = String(Math.round(from + (target - from) * eased));
      if (t < 1) {
        this.#frame = requestAnimationFrame(step);
      } else {
        this.#settle();
        // A morph can have rendered another number meanwhile.
        const shown = authoredInteger(this.#numericNode()?.data ?? "");
        this.dispatch("end", { detail: { value: shown ?? target } });
      }
    };
    this.#frame = requestAnimationFrame(step);
  }

  /** The first text node in `root` that displays a number, or null when it has none. */
  #numericNode(root: Element = this.element): Text | null {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node !== null && authoredInteger(node.data) === null) {
      node = walker.nextNode() as Text | null;
    }
    return node;
  }

  /** The wrapper this controller published, if one outlived its run. */
  #ownedTicker(): HTMLElement | null {
    return this.element.querySelector<HTMLElement>("[data-count-up-label]");
  }

  /** Publishes the ticking number inside a named wrapper, replacing `node`. */
  #wrap(node: Text, authored: string): HTMLElement {
    const ticker = document.createElement("span");
    ticker.setAttribute("data-count-up-label", "true");
    ticker.setAttribute("role", "img");
    ticker.setAttribute("aria-label", authored);
    // A morph tells the wrapper from the author's own elements by it.
    ticker.id ||= uniqueId(this.identifier);
    node.replaceWith(ticker);
    ticker.append(node);
    return ticker;
  }

  /** Puts `text` back where the wrapper stood, leaving the rest of the host alone. */
  #unwrap(ticker: HTMLElement, text: string | null): void {
    ticker.replaceWith(document.createTextNode(text ?? ticker.textContent ?? ""));
  }

  /** Ends the run: cancels the frame and restores the authored presentation. */
  #settle(): void {
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#frame = null;
    const ticker = this.#ownedTicker();
    if (ticker !== null) this.#unwrap(ticker, ticker.getAttribute("aria-label"));
    this.#done.write(this.element, "true");
  }

  /** Current `duration` declaration resolved against its numeric contract. */
  get #safeDuration(): number {
    return this.#numbers.read(
      this,
      "duration",
      this.durationValue,
      CountUpController.values.duration.default,
      CountUpController.valueConstraints.duration,
    );
  }

  /** Current `from` declaration resolved against its numeric contract. */
  get #safeFrom(): number {
    return this.#numbers.read(
      this,
      "from",
      this.fromValue,
      CountUpController.values.from.default,
      CountUpController.valueConstraints.from,
    );
  }
}
