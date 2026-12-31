import { Controller } from "@hotwired/stimulus";
import { announce } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { OwnedText } from "../utils/owned_text";
import { SafeTimeout } from "../utils/safe_timeout";

/**
 * The `data-state` values this controller writes itself. Any other value on the
 * attribute was authored by the consumer and is left alone.
 */
const TRANSIENT_STATES = new Set(["copied", "error"]);

/**
 * Headless copy-to-clipboard behavior with a completion slot and a screen-reader
 * announcement.
 *
 * Markup contract (identifier: `stimeo--clipboard`):
 *   <div id="share-link" data-controller="stimeo--clipboard"
 *        data-stimeo--clipboard-feedback-duration-value="2000"
 *        data-stimeo--clipboard-announce-copied-text-value="Copied to clipboard"
 *        data-stimeo--clipboard-announce-error-text-value="Copy failed">
 *     <input type="text" value="https://example.com" readonly
 *            data-stimeo--clipboard-target="source">
 *     <button type="button" data-stimeo--clipboard-target="button"
 *             data-action="click->stimeo--clipboard#copy">Copy</button>
 *     <span data-stimeo--clipboard-target="feedback"></span>
 *   </div>
 *
 * No dedicated APG pattern; this follows the Button practice plus a status message
 * ({@link https://www.w3.org/WAI/WCAG22/Understanding/status-changes.html | WCAG 2.2 SC 4.1.3}).
 * The copy uses the standard `navigator.clipboard` API (no extra dependency); every
 * failure mode — an API the browser withholds outside a secure context as much as a
 * rejected permission — settles the same way, as `data-state="error"` plus the
 * `copy` event's `success: false`.
 *
 * Targets: `source` (the text to copy, when `text` is not set), `button` (the
 * control that triggers `copy`), `feedback` (the **visible** completion slot).
 *
 * Values: `text` (copy this instead of reading `source`), `feedbackDuration` (ms the
 * completion state is held, with `0` keeping it until the next copy
 * and negative values using the 2000 ms default), `copiedLabel` /
 * `errorLabel` (what the visible slot shows), `announceCopiedText` /
 * `announceErrorText` (messages sent to the shared announcer when nonempty).
 *
 * @remarks
 * Behavior only — icon swaps and styling are the consumer's, keyed off `data-state`
 * (`idle` / `copied` / `error`).
 *
 * **The `feedback` slot must not carry live-region semantics.** Announcing is the
 * page's shared `stimeo--announcer` job. It handles repeated messages in a live
 * region that is present before the copy. Adding `role="status"` to the visible
 * slot can produce duplicate announcements.
 *
 * `copied` and `error` are transient. A Turbo morph preserves the result until its timeout when
 * the element retains an authored `id` or `data-value` and every present key matches. Moving
 * within the page preserves both the result and a copy in progress. A fresh `connect()` on a
 * cached page silently returns a restored result to `idle`. `turbo:before-cache` changes
 * nothing: Turbo also dispatches it on pages that stay (a promoted frame navigation, a
 * `popstate` without Turbo state, a refresh of a cached URL), where the result is still
 * on screen and its return to idle still due. Returning to `idle` empties only a slot that
 * still shows the wording a copy wrote there; a slot the page swapped in, rewrote, or put
 * an element into keeps what it holds.
 *
 * A `copiedLabel` / `errorLabel` changed on the live element while its result is
 * shown rewrites the slot — only while the slot still reads the label the copy wrote
 * — without announcing, dispatching or moving the return to idle. Stimulus reports no
 * change when a label attribute whose value was empty is removed, so the slot keeps
 * the empty label until the next copy. `feedbackDuration` and the announcement texts
 * belong to one copy, so a change to them applies from the next.
 */
export class ClipboardController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["source", "button", "feedback"];
  static override values = {
    text: { type: String, default: "" },
    feedbackDuration: { type: Number, default: 2000 },
    copiedLabel: { type: String, default: "Copied" },
    errorLabel: { type: String, default: "Copy failed" },
    announceCopiedText: { type: String, default: "" },
    announceErrorText: { type: String, default: "" },
  };

  static valueConstraints = {
    feedbackDuration: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof ClipboardController.values>;
  static actions = ["copy"] as const;
  static events = ["copy"] as const;

  declare readonly sourceTargets: HTMLElement[];
  declare readonly buttonTarget: HTMLElement;
  declare readonly feedbackTarget: HTMLElement;
  declare readonly feedbackTargets: HTMLElement[];
  declare readonly hasButtonTarget: boolean;
  declare readonly hasFeedbackTarget: boolean;

  declare textValue: string;
  declare feedbackDurationValue: number;
  declare copiedLabelValue: string;
  declare errorLabelValue: string;
  declare announceCopiedTextValue: string;
  declare announceErrorTextValue: string;

  /**
   * The pending return to idle — the only timer this controller schedules, so
   * `clearAll()` is exactly "drop the auto-clear" and needs no id of its own.
   */
  readonly #timers = new SafeTimeout();

  /**
   * Identifies the connection that owns each pending write. Stimulus can reconnect
   * the same instance before the Clipboard API settles; a move within the page is the
   * same connection. A null value also keeps label callbacks from changing restored
   * feedback before `connect()` adopts it.
   */
  #connection: symbol | null = null;
  #result: boolean | null = null;
  /** The first slot's authored baseline, retained until a copy acquires another slot. */
  #feedback: { element: HTMLElement; original: string } | null = null;
  /** The element whose text is copied. */
  readonly #sources = new HeldTarget(this, "source", () => this.sourceTargets);
  readonly #feedbackText = new OwnedText(`data-${this.identifier}-feedback-text`);
  /**
   * Every feedback this controller wrote a result's wording into. It
   * outlives a connection, so an in-page move still knows what it wrote.
   */
  readonly #written = new Set<HTMLElement>();
  readonly #state = new AttributeLease<HTMLElement>("data-state", this);
  readonly #morphRender = new MorphRenderWatcher(() => this.#follow());
  /** Tells an in-page move, which a result and a copy under way outlast, from a real detach. */
  readonly #gate = new DetachGate();

  override connect(): void {
    const moved = this.#gate.pending;
    this.#gate.cancel();
    this.#connection ??= Symbol();
    this.#sources.connect();
    if (moved && this.#result !== null) this.#follow();
    else this.#start();
    this.#morphRender.observe(this.element);
  }

  #start(): void {
    this.#adopt();
    this.#result = null;
    this.#feedback = this.hasFeedbackTarget
      ? { element: this.feedbackTarget, original: this.feedbackTarget.textContent ?? "" }
      : null;
  }

  override disconnect(): void {
    this.#morphRender.disconnect();
    this.#gate.disconnected(this, () => {
      this.#connection = null;
      this.#timers.clearAll();
      if (this.element.isConnected && DetachGate.isDetached(this)) this.#state.return(this.element);
    });
  }

  /** Takes hold of the element the text is copied from when it arrives. */
  sourceTargetConnected(): void {
    this.#sources.resolve();
  }

  /** Lets go of an element that no longer resolves as the source. */
  sourceTargetDisconnected(source: HTMLElement): void {
    this.#sources.depart(source);
  }

  /**
   * Follows a `copiedLabel` swapped in place while a successful copy is shown.
   *
   * Render only: nothing is announced or dispatched, and the return to idle keeps the
   * deadline the copy set. The slot changes only while `data-state` is `copied` and it
   * still reads the previous label — the one the copy wrote there — so text someone
   * else put in the slot stays. Stimulus also runs this ahead of `connect()`, which
   * settles a result restored with the markup itself, so nothing is written then.
   */
  copiedLabelValueChanged(label: string, previous: string | undefined): void {
    this.#followLabel("copied", label, previous);
  }

  /**
   * Follows an `errorLabel` swapped in place while a failed copy is shown, on the same
   * terms as {@link ClipboardController.copiedLabelValueChanged}: only while
   * `data-state` is `error` and the slot still reads the previous label.
   */
  errorLabelValueChanged(label: string, previous: string | undefined): void {
    this.#followLabel("error", label, previous);
  }

  /**
   * Copies the resolved text and reports the outcome. Bound via `data-action`
   * (click). Dispatches `stimeo--clipboard:copy` with `{ success, text, message }`
   * once per completed attempt — including on failure — so consumers can react
   * either way. `message` is the authored label for that outcome, so a part that
   * shows wording — `stimeo--clipboard:copy->stimeo--toast#show` — needs nothing
   * else. Announcing through both the toast and the shared announcer can
   * produce duplicate announcements.
   * An attempt whose connection ended while it was in flight reports nothing.
   */
  async copy(): Promise<void> {
    const connection = this.#connection;
    const text = this.#resolveText();
    let success = false;
    try {
      await navigator.clipboard.writeText(text);
      success = true;
    } catch {
      success = false;
    }
    if (!connection || connection !== this.#connection) return;

    this.#reportResult(success);
    const message = success ? this.copiedLabelValue : this.errorLabelValue;
    this.dispatch("copy", { detail: { success, text, message } });
  }

  /**
   * The text to copy: the explicit `text` value when set, otherwise the source
   * target's current value (inputs/textareas) or text content.
   */
  #resolveText(): string {
    if (this.textValue.length > 0) return this.textValue;
    const source = this.#sources.resolve();
    if (source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement) {
      return source.value;
    }
    return source?.textContent ?? "";
  }

  /**
   * Reads the current state back from the DOM.
   *
   * A `copied` or `error` found at connect time is this controller's own output
   * from a connection that is gone, and so is the timer that would have cleared it;
   * any other authored `data-state` value belongs to the consumer, and only a missing
   * attribute takes the default. Only a feedback still showing the text recorded as
   * written in `data-<identifier>-feedback-text` (`["text", original, written]`) is
   * emptied.
   */
  #adopt(): void {
    if (this.#inTransientState()) {
      this.#reset();
      for (const element of this.feedbackTargets) this.#feedbackText.clear(element);
      return;
    }
    this.#rest();
  }

  /** Shows the idle state where the page declares none of its own. */
  #rest(): void {
    if (!this.element.hasAttribute("data-state")) this.#state.write(this.element, "idle");
  }

  /** Whether `data-state` currently holds one of the values this controller writes. */
  #inTransientState(): boolean {
    const state = this.element.getAttribute("data-state");
    return state !== null && TRANSIENT_STATES.has(state);
  }

  /**
   * Reflects the result, announces it, and schedules the return to idle.
   */
  #reportResult(success: boolean): void {
    this.#result = success;
    this.#renderResult(true);
    this.#announceResult(success);
    this.#scheduleReset();
  }

  /** Shows a held result again, unless the element stands for another item now. */
  #follow(): void {
    if (this.#result !== null && this.#state.isOther(this.element)) this.#reset();
    this.#renderResult();
  }

  /**
   * Repairs a held result without repeating its announcement or extending its deadline.
   * @stimeoRenderRoot
   */
  #renderResult(force = false): void {
    if (this.#result === null) {
      this.#rest();
      return;
    }
    this.#state.write(this.element, this.#result ? "copied" : "error");
    if (!this.hasFeedbackTarget) return;
    const element = this.feedbackTarget;
    if (!force && (element !== this.#feedback?.element || !this.#ownsFeedback(element))) return;
    const text = this.#result ? this.copiedLabelValue : this.errorLabelValue;
    const original =
      element === this.#feedback?.element ? this.#feedback.original : (element.textContent ?? "");
    this.#feedback = { element, original };
    this.#feedbackText.write(element, text, original, force);
    this.#written.add(element);
  }

  /** A morph may omit the record while returning this same slot to its original text. */
  #ownsFeedback(element: HTMLElement): boolean {
    return (
      this.#feedbackText.owns(element) ||
      (!this.#feedbackText.hasRecord(element) &&
        this.#feedbackText.owns(element, { source: "live", allowOriginal: true }))
    );
  }

  /**
   * Reads the result out through the shared announcer.
   *
   * @stimeoRuntimeOnly `announceCopiedText` / `announceErrorText` word the one announcement a copy
   *   makes.
   */
  #announceResult(success: boolean): void {
    announce(success ? this.announceCopiedTextValue : this.announceErrorTextValue);
  }

  /**
   * Arms the return to idle for the result just shown.
   *
   * @stimeoRuntimeOnly `feedbackDuration` is the delay of the one timer this call arms, and the
   *   reset that timer runs reads no Value.
   */
  #scheduleReset(): void {
    // Drop any in-flight reset so consecutive copies restart the full window
    // rather than having the earlier timer clear the new result prematurely.
    this.#timers.clearAll();
    if (this.#safeFeedbackDuration > 0) {
      this.#timers.set(() => this.#reset(), this.#safeFeedbackDuration);
    }
  }

  /**
   * Rewrites the slot to `label` while `state` is shown and the slot still reads
   * `previous`, the label this controller wrote for that result.
   */
  #followLabel(state: "copied" | "error", label: string, previous: string | undefined): void {
    if (!this.#connection || this.#gate.pending) return;
    if (this.element.getAttribute("data-state") !== state || !this.hasFeedbackTarget) return;
    const element = this.feedbackTarget;
    if (
      element !== this.#feedback?.element ||
      element.textContent !== previous ||
      !this.#ownsFeedback(element)
    )
      return;
    this.#feedbackText.write(element, label);
    this.#written.add(element);
  }

  /**
   * Returns to the idle state and empties each feedback this controller wrote into that is
   * still a feedback target showing the wording written there and nothing else. A slot the
   * page swapped in, rewrote, or put an element into keeps what it holds.
   */
  #reset(): void {
    this.#result = null;
    this.#state.write(this.element, "idle");
    for (const element of this.#written) {
      if (this.feedbackTargets.includes(element))
        this.#feedbackText.clear(
          element,
          this.#feedbackText.hasRecord(element) ? {} : { source: "live" },
        );
      this.#feedbackText.forget(element);
    }
    this.#written.clear();
  }
  /** Current `feedbackDuration` declaration resolved against its numeric contract. */
  get #safeFeedbackDuration(): number {
    return this.#numbers.read(
      this,
      "feedbackDuration",
      this.feedbackDurationValue,
      ClipboardController.values.feedbackDuration.default,
      ClipboardController.valueConstraints.feedbackDuration,
    );
  }
}
