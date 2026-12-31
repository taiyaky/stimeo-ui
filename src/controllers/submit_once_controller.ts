import { Controller } from "@hotwired/stimulus";
import { announce } from "../utils/announce";
import { AttributeLease, leasedAuthorValue } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { OwnedText } from "../utils/owned_text";
import { SafeTimeout } from "../utils/safe_timeout";
import { dropCopiedBusy } from "../utils/turbo_busy";

/** Native controls that can submit a form. */
type SubmitControl = HTMLButtonElement | HTMLInputElement;

/** Why an active submission returned to idle. */
type CompletionReason = "canceled" | "manual" | "timeout" | "turbo";

/** A text/value write that cannot be represented by an `AttributeLease`. */
type LabelWrite = {
  readonly control: SubmitControl;
  readonly owner: OwnedText<SubmitControl>;
};

/** One form's independent in-flight submission. */
interface SubmissionSession {
  readonly form: HTMLFormElement;
  readonly submitter: SubmitControl | null;
  readonly submitterHadFocus: boolean;
  readonly controls: Set<SubmitControl>;
  timeoutId: number | null;
  labelWrite: LabelWrite | null;
  /** The idle and busy parts of the submitter whose `hidden` it swapped. */
  parts: ReadonlySet<HTMLElement>;
  /** Whether its request is over and only the guard stays, until `finish` or the timeout. */
  held: boolean;
}

/** What this controller reads from the detail of `turbo:submit-end`. */
interface SubmitEndDetail {
  fetchResponse?: { contentType?: string };
  formSubmission?: { formElement?: HTMLFormElement };
}

/** Per-button override for the controller's default busy label. */
const BUTTON_BUSY_LABEL = "data-submit-once-busy-label";

/** Suffix of the record of a label swapped through text or value; see the class remarks. */
const LABEL_RECORD = "label";

/** Suffix of the mark on the control a running submission was sent from. */
const SUBMITTER_MARK = "submitter";

/**
 * Headless form-scoped double-submit guard (identifier:
 * `stimeo--submit-once`). It disables every native submit control associated
 * with the submitting form, publishes busy state, and restores only the state
 * it still owns when the operation finishes.
 *
 * Turbo forms need no `data-action`: the controller observes
 * `turbo:submit-start` and `turbo:submit-end` itself.
 * With `holdOnStreamSuccess`, a successful Turbo Stream response keeps the form guarded until
 * `finish`, its original timeout, or teardown. This can cover a response whose
 * DOM updates finish after `turbo:submit-end`; no completion event or announcement
 * is emitted while the guard is held. Failed or unknown outcomes return to idle.
 * `data-submitting` and disabled submit controls expose the held state; Turbo may
 * clear the form's own `aria-busy` after its request finishes.
 * `preventWhileSubmitting` stops an explicitly bound event while its form is busy,
 * including any later actions on the same element and its bubbling listeners.
 *
 * A non-Turbo async form owns its own lifecycle and declares each transition:
 * `submit->stimeo--submit-once#start` applies the busy state synchronously,
 * before the request is issued, and `#finish` / `#cancel` end it. Cancelling the
 * event's default is how such a form suppresses the native navigation, so it
 * never means the submission died — only `#cancel` does. A submit already
 * cancelled by an earlier listener never starts a session at all.
 *
 * ```html
 * <form data-controller="stimeo--submit-once"
 *       data-action="submit->stimeo--submit-once#start
 *                    save:complete->stimeo--submit-once#finish
 *                    save:error->stimeo--submit-once#cancel">
 *   <button type="submit">Save</button>
 * </form>
 * ```
 *
 * A form whose submit a later listener vetoes needs `#cancel` wired to that
 * veto, or a non-zero `timeout`, to leave the busy state.
 *
 * Plain text buttons can use `busyLabel` (overridden by
 * `data-submit-once-busy-label`). A button with authored structure instead uses
 * an `idle` / `busy` target pair inside that button, so icons and descendants
 * are never replaced with `textContent`:
 *
 * ```html
 * <form data-controller="stimeo--submit-once"
 *       data-stimeo--submit-once-announce-text-value="Saving…"
 *       data-stimeo--submit-once-announce-ready-text-value="Saved.">
 *   <button type="submit" data-stimeo--submit-once-target="submit">
 *     <span data-stimeo--submit-once-target="idle">Save</span>
 *     <span data-stimeo--submit-once-target="busy" hidden>Saving…</span>
 *   </button>
 * </form>
 * ```
 *
 * Events:
 * - `stimeo--submit-once:start` — `{ form, submitter }`.
 * - `stimeo--submit-once:reconcile` — `{ forms: HTMLFormElement[] }`, the forms a
 *   connection found still marked `data-submitting` with no submission of its own
 *   behind them: a page restored from the Turbo cache mid-submission, whose request
 *   can no longer answer. `end` would claim the submission resolved.
 * - `stimeo--submit-once:end` — `{ form, submitter, reason, success? }`, where
 *   `reason` is `"turbo"`, `"timeout"`, `"manual"`, or `"canceled"`. Only
 *   `"canceled"` skips the completion announcement, because no operation ran.
 *
 * @remarks
 * Behavior only: the consumer owns every visual, label, and announcement
 * string. `announceText` / `announceReadyText` are empty by default and speak
 * through the page's shared `stimeo--announcer` only on real state transitions.
 * Attribute writes use `AttributeLease`, so a consumer mutation made
 * while busy wins over restoration, and the author's values travel with the elements.
 * A label swapped through the button's text or an input's value records the authored
 * and written labels as `[channel, original, written]` in `data-<identifier>-label`,
 * with channel `text` for buttons and `value` for inputs. A connection with no
 * submission of its own restores the authored label only while the written label remains,
 * so a restored copy loses busy wording without overwriting a consumer's change.
 * A Turbo morph preserves the leased attributes of a running submission on elements with a
 * matching authored `id` or `data-value`. Every present key must match. Turbo's own writes to the
 * form's `aria-busy` and the submitter's `disabled` can be replaced. After the morph the
 * controller reapplies the form hooks, control state and submitter label to the current markup.
 * It restores the server's values when the submission ends or a control leaves the form. A
 * replacement submitter keeps its own label. Nothing is written while no submission runs.
 * The end of a submission whose form has left the element or the page is read from the root
 * element, where Turbo reports the latter, so a control elsewhere on the page is not left disabled.
 * `DetachGate` preserves an in-flight session across an in-page move. A
 * submission is never abandoned on `turbo:before-cache`, which Turbo also dispatches on
 * pages that stay (a promoted frame navigation, a state-less `popstate`, a refresh of a
 * cached URL, a `data-turbo-permanent` element carried to the next page): the request
 * is still running there and the guard against a second submit has to hold until its
 * `turbo:submit-end`. Detach teardowns dispatch no `end`, announce nothing and never
 * move focus.
 */
export class SubmitOnceController extends Controller<HTMLElement> {
  /** Restored labels are read through their text or value channel. */
  readonly #textLabel = new OwnedText<SubmitControl>(this.#labelRecord);
  readonly #valueLabel = new OwnedText<SubmitControl>(this.#labelRecord, "value");
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["submit", "idle", "busy"];
  static override values = {
    announceText: { type: String, default: "" },
    announceReadyText: { type: String, default: "" },
    busyLabel: { type: String, default: "" },
    holdOnStreamSuccess: { type: Boolean, default: false },
    timeout: { type: Number, default: 0 },
    restoreFocus: { type: Boolean, default: false },
  };

  static valueConstraints = {
    timeout: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof SubmitOnceController.values>;
  static actions = ["cancel", "finish", "preventWhileSubmitting", "start"] as const;
  static events = ["start", "end", "reconcile"] as const;

  declare readonly submitTargets: SubmitControl[];
  declare readonly idleTargets: HTMLElement[];
  declare readonly busyTargets: HTMLElement[];

  declare announceTextValue: string;
  declare announceReadyTextValue: string;
  declare busyLabelValue: string;
  declare holdOnStreamSuccessValue: boolean;
  declare timeoutValue: number;
  declare restoreFocusValue: boolean;

  readonly #timers = new SafeTimeout();
  readonly #gate = new DetachGate();
  readonly #listeners = new ListenerSet();
  /** Held on the root element while a submission runs, across a disconnect that keeps it. */
  readonly #pageListeners = new ListenerSet();
  readonly #sessions = new Map<HTMLFormElement, SubmissionSession>();

  readonly #disabled = new AttributeLease<SubmitControl>("disabled", this);
  readonly #controlBusy = new AttributeLease<SubmitControl>("aria-busy", this);
  readonly #formBusy = new AttributeLease<HTMLFormElement>("aria-busy", this);
  readonly #submitting = new AttributeLease<HTMLFormElement>("data-submitting", this);
  readonly #ariaLabel = new AttributeLease<SubmitControl>("aria-label", this);
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this);

  /** The elements a morph rendered since the last pass over the running submissions. */
  readonly #rendered = new Set<Element>();
  readonly #morphPass = new MicrotaskCoalescer(() => {
    for (const session of this.#sessions.values()) this.#renderAgain(session);
    this.#rendered.clear();
  });

  readonly #onMorph = (event: Event): void => {
    this.#rendered.add(event.target as Element);
    this.#morphPass.schedule();
  };

  readonly #onSubmitStart = (event: Event): void => {
    this.start(event);
  };

  /**
   * @stimeoRuntimeOnly `holdOnStreamSuccess` decides whether this Turbo completion releases its guard.
   */
  readonly #onSubmitEnd = (event: Event): void => {
    const { fetchResponse, formSubmission } =
      (event as CustomEvent<SubmitEndDetail | null>).detail ?? {};
    const form = this.#eventForm(event) ?? formSubmission?.formElement ?? null;
    const success = this.#eventSuccess(event);
    const session = this.#sessionFor(form);
    const mediaType = fetchResponse?.contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (
      this.holdOnStreamSuccessValue &&
      success === true &&
      mediaType === "text/vnd.turbo-stream.html" &&
      session?.form.isConnected
    ) {
      session.held = true;
      // Turbo has enabled the submitter, also where this session had disabled it.
      if (session.submitter) this.#leaveControl(session, session.submitter);
      this.#syncControls(session);
      return;
    }
    this.#complete(form, "turbo", success);
  };

  /** Blocks a later native submit while one for the same form is still active. */
  readonly #onNativeSubmit = (event: Event): void => {
    // The submit event's target is its form. This listener runs in capture so it
    // always observes that first event before a public `start` action creates the
    // session, while a later event sees the session and is canceled here.
    const session = this.#sessionFor(event.target);
    if (!session) return;
    this.#syncControls(session);
    event.preventDefault();
  };

  override connect(): void {
    this.#gate.cancel();
    this.#listeners.add(this.element, "submit", this.#onNativeSubmit, { capture: true });
    this.#listeners.add(this.element, "turbo:submit-start", this.#onSubmitStart);
    this.#listeners.add(this.element, "turbo:submit-end", this.#onSubmitEnd);
    this.#morphPass.activate();
    if (this.#sessions.size === 0) this.#releaseInherited();
  }

  /**
   * Follows the page until the last submission is over. The root element reports the end of one
   * whose form has left this element or the page, and the morphs of controls outside this element.
   * It reports every other morph too, which a controller with nothing to guard has no use for.
   */
  #followPage(): void {
    const root = this.element.ownerDocument.documentElement;
    this.#pageListeners.add(root, "turbo:submit-end", this.#onSubmitEnd);
    this.#pageListeners.add(root, "turbo:morph-element", this.#onMorph);
  }

  override disconnect(): void {
    this.#listeners.dispose();
    this.#gate.disconnected(this, () => this.#teardown());
  }

  /** The record of a label swapped through text or value, in this controller's namespace. */
  get #labelRecord(): string {
    return `data-${this.identifier}-${LABEL_RECORD}`;
  }

  /** The mark on the control a running submission was sent from. */
  get #submitterMark(): string {
    return `data-${this.identifier}-${SUBMITTER_MARK}`;
  }

  /**
   * Releases what a submission this instance is not running left behind: on a page
   * restored from Turbo's cache mid-submission, the labels it swapped come back from
   * their records, every leased attribute goes back to the author's value from its record,
   * and the forms that were still marked `data-submitting` are reported once as
   * `reconcile`.
   */
  #releaseInherited(): void {
    const forms = this.#ownedForms();
    const controls = new Set(
      this.element.querySelectorAll<SubmitControl>(`[${this.#labelRecord}]`),
    );
    for (const form of forms) {
      for (const control of this.#submitControls(form)) {
        if (control.hasAttribute(this.#labelRecord)) controls.add(control);
      }
    }
    for (const control of controls) {
      if (control.form && !this.#ownsForm(control.form)) continue;
      this.#restoreLabel(control);
    }
    const copied = forms.filter((form) => this.#returnCopied(form));
    if (copied.length > 0) this.dispatch("reconcile", { detail: { forms: copied } });
  }

  /**
   * Gives back what a copy of `form` carries from a submission of an earlier instance, and
   * says whether it carried one. Turbo disables the submitter and marks the form
   * `aria-busy` before `turbo:submit-start`, and undoes both only when its request
   * finishes, which never happens on a copy: the control the submission marked as its
   * submitter is enabled again, in either of Turbo's submitter modes (`disabled`, or
   * `aria-disabled="true"`), and the form's `aria-busy="true"` goes.
   */
  #returnCopied(form: HTMLFormElement): boolean {
    let copied = this.#submitting.return(form);
    this.#formBusy.return(form);
    const parts = [...this.idleTargets, ...this.busyTargets];
    for (const control of this.#submitControls(form)) {
      this.#disabled.return(control);
      this.#controlBusy.return(control);
      if (control instanceof HTMLButtonElement) this.#ariaLabel.return(control);
      for (const part of parts) if (control.contains(part)) this.#hidden.return(part);
      if (!control.hasAttribute(this.#submitterMark)) continue;
      control.removeAttribute(this.#submitterMark);
      control.disabled = false;
      if (control.getAttribute("aria-disabled") === "true")
        control.removeAttribute("aria-disabled");
      copied = true;
    }
    if (copied) dropCopiedBusy(form);
    return copied;
  }

  /** Returns a recorded label while its written value remains, and drops the record. */
  #restoreLabel(control: SubmitControl): void {
    const owner = control instanceof HTMLInputElement ? this.#valueLabel : this.#textLabel;
    owner.restore(control);
    owner.forget(control);
  }

  /** The forms this controller owns: its own element, and the forms inside it. */
  #ownedForms(): HTMLFormElement[] {
    const forms = Array.from(this.element.querySelectorAll("form"));
    if (this.element instanceof HTMLFormElement) forms.unshift(this.element);
    return forms.filter((form) => this.#ownsForm(form));
  }

  /**
   * Begins the submission represented by `event`.
   *
   * Native `submit` events are intended for non-Turbo async forms. Turbo calls
   * this path through its auto-subscribed `turbo:submit-start` event. An event
   * whose default an earlier listener already cancelled carries no submission,
   * so it starts nothing.
   */
  start(event: Event): void {
    if (event.defaultPrevented) return;
    const form = this.#eventForm(event);
    if (!form || this.#sessions.has(form)) return;

    const controls = this.#submitControls(form);
    const submitter = this.#resolveSubmitter(event, controls);
    const session: SubmissionSession = {
      form,
      submitter,
      submitterHadFocus: submitter !== null && document.activeElement === submitter,
      controls: new Set(),
      timeoutId: null,
      labelWrite: null,
      parts: new Set(),
      held: false,
    };
    this.#sessions.set(form, session);
    this.#followPage();

    submitter?.setAttribute(this.#submitterMark, "");
    this.#formBusy.write(form, "true");
    this.#submitting.write(form, "true");
    this.#syncControls(session, controls);
    this.#enterParts(session);
    this.#enterLabel(session);
    this.dispatch("start", { detail: { form, submitter } });

    if (this.#safeTimeout > 0) {
      session.timeoutId = this.#timers.set(
        () => this.#complete(form, "timeout", false),
        this.#safeTimeout,
      );
    }

    announce(this.announceTextValue);
  }

  /**
   * Completes a non-Turbo async or held successful Turbo Stream submission for the form
   * associated with `event`. With no event, it completes the controller's
   * sole active form (or the controller element itself when it is a form).
   */
  finish(event?: Event): void {
    const form = event ? this.#eventForm(event) : this.#defaultForm();
    this.#complete(form, "manual", event ? this.#eventSuccess(event) : undefined);
  }

  /**
   * Abandons the submission for the form associated with `event` because it
   * never reached the network — a veto from validation, or a request the
   * consumer gave up before sending. With no event it targets the controller's
   * sole active form, exactly like {@link finish}.
   *
   * The distinction from `finish` is observable: a request that ran and failed
   * is `finish` with `success: false` and still announces completion, while a
   * submission that never happened announces nothing.
   */
  cancel(event?: Event): void {
    const form = event ? this.#eventForm(event) : this.#defaultForm();
    this.#complete(form, "canceled", false);
  }

  /**
   * Stops an explicitly bound event while its owned form has an active submission.
   * A document key binding on the form also covers focus on the body or the
   * enclosing modal itself. IME, inert forms and nested dialogs keep their keys.
   */
  preventWhileSubmitting(event: Event): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const key = event instanceof KeyboardEvent;
    if (key && (event.isComposing || this.element.closest("[inert]"))) return;
    const control = target.closest("button, input, select, textarea, fieldset, output, object");
    const associated =
      control && "form" in control && control.form instanceof HTMLFormElement ? control.form : null;
    let form: Element | null = associated ?? target.closest("form");
    if (key) {
      const dialogs = 'dialog, [role="dialog"], [role="alertdialog"]';
      const dialog = target.closest(dialogs);
      if (dialog && form && dialog !== form.closest(dialogs)) return;
      if (
        target === this.element.ownerDocument.body ||
        (target === dialog &&
          dialog === this.element.closest(dialogs) &&
          dialog.matches('[aria-modal="true"], dialog:modal'))
      ) {
        form = this.element;
      }
    }
    if (!this.#sessionFor(form)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  /** Disables a newly connected explicit submit target during its form's session. */
  submitTargetConnected(target: SubmitControl): void {
    const session = this.#sessionFor(target.form);
    if (!session || !this.#isNativeSubmitControl(target)) return;
    this.#enterControl(session, target);
  }

  /**
   * Ends one session, restores owned state, and reports the observable completion.
   *
   * @stimeoRuntimeOnly `announceReadyText` words the one announcement of this finished submission
   *   and `restoreFocus` decides where its focus returns.
   */
  #complete(form: HTMLFormElement | null, reason: CompletionReason, success?: boolean): void {
    const session = this.#sessionFor(form);
    if (!session) return;
    this.#sessions.delete(session.form);
    if (this.#sessions.size === 0) this.#pageListeners.dispose();
    this.#returnSessionState(session);

    const detail =
      success === undefined
        ? { form: session.form, submitter: session.submitter, reason }
        : { form: session.form, submitter: session.submitter, reason, success };
    this.dispatch("end", { detail });
    this.#restoreFocus(session);
    if (reason !== "canceled") announce(this.announceReadyTextValue);
  }

  /**
   * Writes a running submission again on the elements a morph rendered. Any other keeps what
   * the page changed on it itself. A control that submits another form by now, or none, is
   * let go of, and so is a form that belongs to an instance the server put around it.
   */
  #renderAgain(session: SubmissionSession): void {
    const { form, submitter } = session;
    const controls = this.#submitControls(form);
    for (const control of session.controls) {
      if (!controls.includes(control)) this.#leaveControl(session, control);
    }
    if (!this.#ownsForm(form)) {
      this.#returnMarks(session);
      return;
    }

    if (this.#rendered.has(form)) {
      this.#submitting.write(form, "true");
      if (!session.held) this.#formBusy.write(form, "true");
    }
    this.#syncControls(session, controls);
    if (!submitter) return;
    const isRendered = this.#rendered.has(submitter);
    // The text a morph brought is the author's, also where it repeats the busy label.
    if (isRendered) session.labelWrite = null;
    if (!controls.includes(submitter)) {
      this.#leaveLabel(session);
      return;
    }
    this.#enterParts(session);
    if (isRendered) this.#enterLabel(session);
  }

  /** Applies the busy state to every current native/explicit control exactly once. */
  #syncControls(session: SubmissionSession, controls = this.#submitControls(session.form)): void {
    for (const control of controls) this.#enterControl(session, control);
  }

  /**
   * Temporarily disables one submit control its author left enabled while retaining authored
   * state, and one it had disabled before a morph rendered it.
   */
  #enterControl(session: SubmissionSession, control: SubmitControl): void {
    const entered = session.controls.has(control);
    if (entered ? !this.#rendered.has(control) : this.#isUnavailable(control)) return;
    session.controls.add(control);
    this.#disabled.write(control, "");
    this.#controlBusy.write(control, "true");
  }

  /**
   * Whether `control` stays disabled without this submission: its author or Turbo wrote
   * `disabled`, or a `<fieldset>` disables it. A `disabled` another controller put over the
   * author's value, such as an add button's at its limit, can go while the submission runs.
   */
  #isUnavailable(control: SubmitControl): boolean {
    return control.matches(":disabled") && leasedAuthorValue(control, "disabled") !== null;
  }

  /** Gives one control back what its author wrote. */
  #leaveControl(session: SubmissionSession, control: SubmitControl): void {
    session.controls.delete(control);
    this.#controlBusy.return(control);
    this.#disabled.return(control);
  }

  /** Shows the busy part of the submitter in place of its idle part, where it has both. */
  #enterParts(session: SubmissionSession): void {
    const control = session.submitter;
    if (!control) return;
    const idle = this.#partInside(control, this.idleTargets);
    const busy = this.#partInside(control, this.busyTargets);
    const parts = new Map<HTMLElement, string | null>();
    if (idle && busy) parts.set(idle, "").set(busy, null);
    for (const part of session.parts) if (!parts.has(part)) this.#hidden.return(part);
    for (const [part, hidden] of parts) {
      if (!session.parts.has(part) || this.#rendered.has(part)) this.#hidden.write(part, hidden);
    }
    session.parts = new Set(parts.keys());
  }

  /**
   * Swaps only the triggering control's safe label channel, or gives `aria-label` back where no
   * busy label is declared any more.
   *
   * @stimeoRuntimeOnly `busyLabel` is the label this one submission shows until it ends or a morph
   *   renders its button; the idle label comes back with the state it returns.
   */
  #enterLabel(session: SubmissionSession): void {
    const control = session.submitter;
    if (!control) return;

    const label = control.getAttribute(BUTTON_BUSY_LABEL) ?? this.busyLabelValue;
    if (label.length === 0) {
      this.#ariaLabel.return(control);
      return;
    }
    if (control instanceof HTMLInputElement) {
      // `input[type=image]#value` is submitted data, not a visible label.
      if (control.type !== "submit") return;
      const owner = new OwnedText<SubmitControl>(this.#labelRecord, "value");
      session.labelWrite = { control, owner };
      owner.write(control, label, control.value);
      return;
    }
    if (control.hasAttribute("aria-label")) {
      this.#ariaLabel.write(control, label);
      return;
    }
    // A structured button needs the explicit idle/busy pair above. Replacing its
    // textContent would destroy icons, counters, and application-owned listeners.
    if (control.childElementCount > 0) return;
    const owner = new OwnedText<SubmitControl>(this.#labelRecord);
    session.labelWrite = { control, owner };
    owner.write(control, label, control.textContent ?? "");
  }

  /**
   * Returns labels, controls, and form hooks, respecting intervening consumer writes. The
   * submitter keeps its mark when `unfinished`: the submission is still running for Turbo,
   * which re-enables the submitter only when its request ends.
   */
  #returnSessionState(session: SubmissionSession, unfinished = false): void {
    if (session.timeoutId !== null) {
      this.#timers.clear(session.timeoutId);
      session.timeoutId = null;
    }

    if (!unfinished) session.submitter?.removeAttribute(this.#submitterMark);
    this.#returnMarks(session);
  }

  /** Gives the form, its controls and the submitter's label back what their author wrote. */
  #returnMarks(session: SubmissionSession): void {
    this.#leaveLabel(session);
    for (const control of session.controls) this.#leaveControl(session, control);
    this.#submitting.return(session.form);
    this.#formBusy.return(session.form);
  }

  /** Gives the submitter's label back what its author wrote, in the text, the name or the parts. */
  #leaveLabel(session: SubmissionSession): void {
    if (session.labelWrite) {
      const { control, owner } = session.labelWrite;
      owner.restore(control, { source: "live" });
      owner.forget(control);
    }
    session.labelWrite = null;
    if (session.submitter) this.#ariaLabel.return(session.submitter);
    for (const part of session.parts) this.#hidden.return(part);
    session.parts = new Set();
  }

  /** Restores focus only when disabling the focused submitter actually stranded it. */
  #restoreFocus(session: SubmissionSession): void {
    const submitter = session.submitter;
    if (!this.restoreFocusValue || !session.submitterHadFocus || !submitter?.isConnected) return;
    const active = document.activeElement;
    if (active === null || active === document.body || active === document.documentElement) {
      submitter.focus();
    }
  }

  /**
   * Silently abandons every session on a real detach. An element that left the document
   * leaves the submitter's mark in place, for the copy of the page Turbo may take after
   * this: its submission was never finished, and the connection that adopts the copy
   * enables what Turbo disabled for it.
   */
  #abandonSessions(): void {
    this.#timers.clearAll();
    const departed = !this.element.isConnected;
    for (const session of this.#sessions.values()) {
      session.timeoutId = null;
      this.#returnSessionState(session, departed);
    }
    this.#sessions.clear();
    this.#pageListeners.dispose();
  }

  /** Tears down a true detach; an in-page move is canceled by the next `connect()`. */
  #teardown(): void {
    this.#abandonSessions();
  }

  /** All native controls associated with `form`, plus valid explicit targets. */
  #submitControls(form: HTMLFormElement): SubmitControl[] {
    const controls = new Set<SubmitControl>();
    for (const element of Array.from(form.elements)) {
      if (this.#isNativeSubmitControl(element)) controls.add(element);
    }
    // Browsers omit input[type=image] from form.elements. Search
    // the form's tree root as well so descendant and external `form=` image
    // submitters receive the same guard without broadening into sibling forms.
    const root = form.getRootNode() as ParentNode;
    for (const image of root.querySelectorAll<HTMLInputElement>('input[type="image"]')) {
      if (image.form === form) controls.add(image);
    }
    return Array.from(controls);
  }

  /** Resolves the real submitter, falling back to the first enabled submit control. */
  #resolveSubmitter(event: Event, controls: SubmitControl[]): SubmitControl | null {
    const submitter = this.#eventSubmitter(event);
    if (submitter && controls.includes(submitter)) return submitter;
    return controls.find((control) => !control.matches(":disabled")) ?? controls[0] ?? null;
  }

  /** Reads a native or Turbo submitter without assuming `SubmitEvent` exists. */
  #eventSubmitter(event: Event): SubmitControl | null {
    if (typeof SubmitEvent !== "undefined" && event instanceof SubmitEvent) {
      return this.#isNativeSubmitControl(event.submitter) ? event.submitter : null;
    }
    const detail = (event as CustomEvent<{ formSubmission?: { submitter?: HTMLElement | null } }>)
      .detail;
    const submitter = detail?.formSubmission?.submitter;
    return this.#isNativeSubmitControl(submitter) ? submitter : null;
  }

  /** Finds the form represented by an action/Turbo event and verifies this scope owns it. */
  #eventForm(event: Event): HTMLFormElement | null {
    const detail = (
      event as CustomEvent<{
        form?: HTMLFormElement;
        formSubmission?: { formElement?: HTMLFormElement; submitter?: HTMLElement | null };
      }>
    ).detail;
    const target = event.target;
    const candidate =
      (target instanceof HTMLFormElement ? target : null) ??
      (target instanceof Element ? target.closest("form") : null) ??
      detail?.formSubmission?.formElement ??
      detail?.form ??
      this.#eventSubmitter(event)?.form ??
      (this.element instanceof HTMLFormElement ? this.element : null);
    return candidate && this.#ownsForm(candidate) ? candidate : null;
  }

  /** The only unambiguous form for a direct `finish()` call. */
  #defaultForm(): HTMLFormElement | null {
    if (this.element instanceof HTMLFormElement && this.#ownsForm(this.element))
      return this.element;
    if (this.#sessions.size === 1) return this.#sessions.keys().next().value ?? null;
    return null;
  }

  /** Prevents an ancestor controller from also taking over a nested instance's form. */
  #ownsForm(form: HTMLFormElement): boolean {
    let candidate: Element | null = form;
    while (candidate) {
      const identifiers = (candidate.getAttribute("data-controller") ?? "").split(/\s+/);
      if (identifiers.includes(this.identifier)) return candidate === this.element;
      candidate = candidate.parentElement;
    }
    return false;
  }

  /** Returns the active session for a form-shaped external event value. */
  #sessionFor(candidate: unknown): SubmissionSession | undefined {
    if (!(candidate instanceof HTMLFormElement)) return undefined;
    return this.#sessions.get(candidate);
  }

  /** Effective native submit controls, including implicit buttons and image inputs. */
  #isNativeSubmitControl(element: unknown): element is SubmitControl {
    if (element instanceof HTMLButtonElement) return element.type === "submit";
    return (
      element instanceof HTMLInputElement && (element.type === "submit" || element.type === "image")
    );
  }

  /** Finds a structured label part belonging to this button, not a nested control. */
  #partInside(control: SubmitControl, parts: HTMLElement[]): HTMLElement | null {
    return (
      parts.find(
        (part) =>
          control.contains(part) &&
          part.closest("button, input[type=submit], input[type=image]") === control,
      ) ?? null
    );
  }

  /** Reads an optional boolean `success` from Turbo or a manual completion event. */
  #eventSuccess(event: Event): boolean | undefined {
    const success = (event as CustomEvent<{ success?: unknown }>).detail?.success;
    return typeof success === "boolean" ? success : undefined;
  }
  /** Current `timeout` declaration resolved against its numeric contract. */
  get #safeTimeout(): number {
    return this.#numbers.read(
      this,
      "timeout",
      this.timeoutValue,
      SubmitOnceController.values.timeout.default,
      SubmitOnceController.valueConstraints.timeout,
    );
  }
}
