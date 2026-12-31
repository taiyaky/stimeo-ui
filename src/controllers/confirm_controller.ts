import { Controller } from "@hotwired/stimulus";
import { DetachGate } from "../utils/detach_gate";
import { FocusTrap } from "../utils/focus_trap";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { isConcealed, vacate } from "../utils/retreat_focus";
import { type Sending, sentBy } from "../utils/sent_content";
import { afterPasses, ShownItem } from "../utils/shown_item";
import { SurfaceLease } from "../utils/surface_lease";

/** The slice of Turbo's form config this controller swaps the confirm method on. */
interface TurboFormsConfig {
  confirm?: (
    message: string,
    form?: HTMLFormElement,
    submitter?: HTMLElement,
  ) => boolean | Promise<boolean>;
}
interface TurboLike {
  config?: { forms?: TurboFormsConfig };
}
/** The text one prompt shows: its message and the two button labels. */
interface Wording {
  readonly message: string;
  readonly confirm: string;
  readonly cancel: string;
}

/** What a yes to a prompt of `request` acts on, as the page has it at one moment. */
interface Subject extends Sending {
  /**
   * The fields of the form, which tell what was rendered again from what the page wrote. For the
   * ones in the dialog it is the dialog itself and its buttons of the yes: a field comes and goes
   * there as the user answers, and those buttons stay. `null` stands for a dialog that is away,
   * and what its fields send is missing then.
   */
  readonly fields: readonly (Element | null)[];
}

/** An open prompt of `request`, with what has happened to the page since it was judged last. */
interface Question {
  /** What the user was asked about, with the fields as they are now. */
  asked: Subject;
  readonly read: () => Subject;
  /**
   * The first morph, with what a yes sent just ahead of it; `null` there where the page had
   * rendered something else before it.
   */
  morph: { readonly before: string | null } | null;
  /** Whether anything came or went in the dialog. */
  isDialogChanged: boolean;
}

/**
 * Headless **confirm bridge** — replaces the native `window.confirm()` Turbo uses
 * for `data-turbo-confirm` with an accessible **Alert Dialog** (WAI-ARIA APG Alert
 * Dialog pattern). Reuses the shared `FocusTrap`; the consumer only writes the
 * dialog markup and "what to do on confirm".
 *
 * Markup contract (identifier: `stimeo--confirm`):
 *   <div data-controller="stimeo--confirm">
 *     <!-- A direct trigger belongs inside the controller's scope. -->
 *     <a href="/items/1" data-action="click->stimeo--confirm#request"
 *        data-stimeo--confirm-message-param="Delete this item?">Delete</a>
 *     <div data-stimeo--confirm-target="dialog" role="alertdialog" aria-modal="true"
 *          aria-labelledby="ct" aria-describedby="cm" hidden>
 *       <h2 id="ct" data-stimeo--confirm-target="title">Are you sure?</h2>
 *       <p id="cm" data-stimeo--confirm-target="message"></p>
 *       <button data-stimeo--confirm-target="cancel"
 *               data-action="click->stimeo--confirm#cancel"></button>
 *       <button data-stimeo--confirm-target="confirm"
 *               data-action="click->stimeo--confirm#confirm"></button>
 *     </div>
 *   </div>
 *
 *   <!-- Forms using Turbo's confirm hook can also sit outside the controller. -->
 *   <form data-turbo-confirm="Delete this item?" action="/items/1" method="post">…</form>
 *
 * `open` dispatches `{ message }`; `resolve` dispatches `{ confirmed }`. An `open`
 * subscriber may settle the prompt at once; the dialog then stays closed with no modal
 * side effects. A prompt asked while the controller is disconnected, including one a
 * `resolve` subscriber asks while `disconnect()` settles the pending prompt, settles
 * `false` at once without opening the dialog or dispatching either event.
 * A pending prompt keeps its text and decision while a dialog is absent, and applies
 * them to a successor of the same item. Disconnecting the controller still cancels the prompt.
 *
 * A prompt of `request` is cancelled once the page has changed so that a yes would act on
 * something else than the user was asked about: the link, the button or its form is gone, it leads
 * or submits elsewhere, or the server has rendered other values or other words there, by a Turbo
 * morph or without one. The page is looked at again after elements came or went, after a morph,
 * and before a yes counts. An element that only moves on the page is still there, and a value the
 * page's own script writes into a field is what the page wants sent. What the user enters in the
 * dialog, the fields a component adds there included, is the answer: the prompt goes on after a
 * morph that leaves it, and after one that renders again what the user was asked about. The CSRF
 * token does not count; the page names its field in `<meta name="csrf-param">`. A submission Turbo
 * asks about goes on: Turbo has read what it sends before it asks, so a yes still sends that.
 *
 * Any prompt is cancelled where Turbo makes another item of its dialog, by a morph or by another
 * element in its place: one with another `id` (or `data-value`), or, with neither, one that says
 * something else.
 *
 * @remarks
 * Behavior only — the dialog's a11y (focus trap, restore, roles) is delegated to
 * the shared `FocusTrap`; this controller adds the Turbo bridge and the
 * confirm/cancel resolution. On `connect()` it swaps `Turbo.config.forms.confirm`
 * for a Promise-returning method and restores the original on `disconnect()` (Turbo
 * navigation included), so registration never leaks or stacks; it does not ask again
 * for a submission a confirmed `request` continues. Escape cancels
 * (returns `false`); when no dialog target exists it degrades to native
 * `window.confirm`. The least-destructive button (cancel, by default) takes initial
 * focus. A Turbo morph that puts the server's markup back over an open prompt is answered
 * by writing the prompt back: the dialog is shown with its text, also where the morph moves the
 * element of the controller on the page.
 */
export class ConfirmController extends Controller<HTMLElement> {
  static override targets = ["dialog", "title", "message", "confirm", "cancel"];
  static override values = {
    confirmLabel: { type: String, default: "OK" },
    cancelLabel: { type: String, default: "Cancel" },
    initialFocus: { type: String, default: "cancel" },
  };
  static actions = ["confirm", "cancel", "request"] as const;
  static events = ["open", "resolve"] as const;

  declare readonly dialogTarget: HTMLElement;
  declare readonly dialogTargets: HTMLElement[];
  /**
   * Static heading slot naming the dialog (via `aria-labelledby`). Never written
   * by the controller — the accessible name is author-owned; only `message` and
   * the button labels are injected per prompt.
   */
  declare readonly titleTarget: HTMLElement;
  declare readonly messageTargets: HTMLElement[];
  declare readonly confirmTargets: HTMLElement[];
  declare readonly cancelTargets: HTMLElement[];
  declare readonly hasDialogTarget: boolean;

  declare confirmLabelValue: string;
  declare cancelLabelValue: string;
  declare initialFocusValue: string;

  /** Resolver for the in-flight confirmation Promise (one dialog at a time). */
  #pending: ((confirmed: boolean) => void) | null = null;
  /** Turbo's forms config and its original confirm method, for restore. */
  #turboForms: TurboFormsConfig | null = null;
  #previousConfirm: TurboFormsConfig["confirm"] = undefined;
  /** The form a confirmed request is submitting, while its `requestSubmit` runs. */
  #continuing: HTMLFormElement | null = null;
  /** Whether a prompt may open: set by `connect()`, cleared first thing in `disconnect()`. */
  #connected = false;
  /**
   * Counts prompts asked, so one a later prompt overtook while it cancelled the previous
   * stands down.
   */
  #asked = 0;
  /** The dialog the open state is written to, and the earlier ones not given back yet. */
  readonly #dialogs = new HeldTarget(
    this,
    "dialog",
    () => this.dialogTargets,
    (dialog) => this.#hidden.return(dialog),
  );
  /** The slots inside the dialog that show the prompt's text, which they keep once let go. */
  readonly #messages = this.#slotsOf("message", () => this.messageTargets);
  readonly #confirms = this.#slotsOf("confirm", () => this.confirmTargets);
  readonly #cancels = this.#slotsOf("cancel", () => this.cancelTargets);
  /** Borrows `hidden` on each dialog, to give back when one stops being the target. */
  readonly #hidden = new SurfaceLease(this, (dialog) => vacate(this.#trap, null, dialog));
  /** Cancels the open prompt once Turbo made another item of its dialog. */
  readonly #item = new ShownItem(this.#dialogs, () => this.#resolve(false));
  /** Tells a move of the element within the page from its detach. */
  readonly #gate = new DetachGate();
  /** The open prompt, where `request` asked it. */
  #question: Question | null = null;
  /** The open prompt's text, `null` while no prompt is pending (so whenever disconnected). */
  #wording: Wording | null = null;

  readonly #trap = new FocusTrap(() => this.#dialogs.current ?? this.dialogTarget, {
    onDismiss: () => this.#resolve(false),
    onEscape: () => this.#resolve(false),
    initialFocus: () => this.#initialFocusElement(),
  });

  /** Writes the open prompt back after a Turbo morph put the server's markup in its place. */
  readonly #morphRender = new MorphRenderWatcher(() => this.#reflect());
  /**
   * Has the open prompt judged once elements came or went anywhere on the page: a button can
   * submit a form outside the controller, and no event of Turbo's tells of every element it takes
   * away.
   */
  readonly #page = new MutationObserver((records) => this.#heedChanges(records));
  /** Hears the morphs of the page while a prompt is open, which render elements that stay. */
  readonly #pageMorphs = new ListenerSet();

  override connect(): void {
    const isMoved = this.#gate.pending;
    this.#gate.cancel();
    this.#trap.connect();
    this.#connected = true;
    this.#item.connect();
    for (const slots of [this.#messages, this.#confirms, this.#cancels]) slots.connect();
    if (!this.#pending) this.#clearDialog();
    // A listener of a modal closed there, or of the focus move, can turn the controller off.
    if (!this.#connected) return;
    this.#reflect();
    this.#installTurboHook();
    this.#morphRender.observe(this.element);
    // In content of the page that is away this cancels the prompt.
    if (isMoved) this.#item.whenSame(() => this.#trap.refreshContainer());
  }

  /**
   * Shows the dialog, with the prompt's text, while a prompt is pending and hides it
   * otherwise, silently, which is also what a Turbo morph that put the server's markup in
   * place of the open prompt needs. An earlier dialog that has not been given back is hidden.
   */
  #reflect(): void {
    this.#dialogs.each((dialog, isCurrent) =>
      this.#hidden.write(dialog, isCurrent && this.#pending ? null : ""),
    );
    this.#applyWording();
  }

  override disconnect(): void {
    this.#connected = false;
    if (this.#turboForms) {
      this.#turboForms.confirm = this.#previousConfirm;
      this.#turboForms = null;
    }
    this.#morphRender.disconnect();
    // An element Turbo carries to the next page leaves the document on the way, and cancels.
    if (this.element.isConnected) this.#gate.disconnected(this, () => this.#end());
    else this.#end();
  }

  /** Cancels a pending prompt with the connection, and lets go of the modal side effects. */
  #end(): void {
    // Settle any pending confirmation as cancelled WITHOUT restoring focus: a Turbo
    // teardown must not move focus. The trap is active only while a confirmation is
    // pending, and a prompt its `resolve` subscriber asks during this call opens
    // nothing, so this releases every modal side effect; the trap then keeps or takes
    // back a tabindex it kept on a dialog that held focus, as the detach decides.
    this.#resolve(false, false);
    this.#trap.disconnect(this);
  }

  /** Applies the open state to a dialog that arrives after connect in front of the others. */
  dialogTargetConnected(): void {
    this.#adoptDialog();
  }

  /**
   * Gives a dialog that no longer resolves as the target its own `hidden` back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and,
   * while connected, applies the open state to the dialog left.
   */
  dialogTargetDisconnected(dialog: HTMLElement): void {
    this.#dialogs.depart(dialog);
    this.#adoptDialog();
  }

  /** Writes the pending prompt's message into a message slot that arrives in front. */
  messageTargetConnected(): void {
    this.#messages.resolve();
    this.#applyWording();
  }

  /** Writes the pending prompt's message into the slot left when an earlier one leaves. */
  messageTargetDisconnected(slot: HTMLElement): void {
    this.#messages.depart(slot);
    this.#applyWording();
  }

  /** Writes the pending prompt's confirm label into a button that arrives in front. */
  confirmTargetConnected(): void {
    this.#confirms.resolve();
    this.#applyWording();
  }

  /** Writes the pending prompt's confirm label into the button left when an earlier one leaves. */
  confirmTargetDisconnected(slot: HTMLElement): void {
    this.#confirms.depart(slot);
    this.#applyWording();
  }

  /** Writes the pending prompt's cancel label into a button that arrives in front. */
  cancelTargetConnected(): void {
    this.#cancels.resolve();
    this.#applyWording();
  }

  /** Writes the pending prompt's cancel label into the button left when an earlier one leaves. */
  cancelTargetDisconnected(slot: HTMLElement): void {
    this.#cancels.depart(slot);
    this.#applyWording();
  }

  /** Confirms the pending request (resolves `true`). Bound via `data-action`. */
  confirm(): void {
    const pending = this.#pending;
    this.#cancelOutdated(true);
    // The words of the prompt are written back before its dialog is compared.
    if (this.#morphRender.pending) this.#reflect();
    this.#item.settle();
    // A listener of the cancellation can have asked the next prompt, which has no answer yet.
    if (this.#pending === pending) this.#resolve(true);
  }

  /** Cancels the pending request (resolves `false`). Bound via `data-action`. */
  cancel(): void {
    this.#resolve(false);
  }

  /**
   * Intercepts an element's action, shows the confirm dialog, and continues that
   * action only when confirmed: a link navigates to its `href`; a submit button
   * (`<button type="submit">`, `<input type="submit">`, `<input type="image">`)
   * submits its form with itself as the submitter, so its `name` / `value` and
   * `formaction` apply; a form, when this is bound to its `submit`, submits with the
   * submitter that started it. Any other element (`<button type="button">`, a reset
   * button, a `span`) submits nothing itself, so nothing is continued; `resolve` still
   * reports `{ confirmed }`. The submission goes through `requestSubmit`, so
   * validation, `submit` listeners and Turbo see it as the user's own, and this action
   * lets that `submit` through.
   *
   * The message is the `message` action param exactly as written, else the
   * `data-turbo-confirm` Turbo would ask with (for a submission, the submitter's, then
   * the form's); an empty param counts as absent.
   */
  request(event: Event): void {
    const element = (event.currentTarget ?? event.target) as HTMLElement | null;
    if (!element || element === this.#continuing) return;
    event.preventDefault();

    const submitter = (event as Partial<SubmitEvent>).submitter ?? null;
    const read = () => this.#subjectOf(element, submitter);
    void this.#prompt(this.#messageOf(element, submitter), read).then((confirmed) => {
      if (confirmed) this.#continue(element, submitter);
    });
  }

  /** What a yes acts on now: the form is the one the button has now, as for the submission. */
  #subjectOf(element: HTMLElement, submitter: HTMLElement | null): Subject {
    const { form, button } = ConfirmController.#submissionOf(element, submitter);
    const dialog = this.#dialogs.current;
    const { to, content } = sentBy(button ?? element, form, dialog);
    return {
      to: JSON.stringify([(submitter ?? element).isConnected, to]),
      content: JSON.stringify([this.#messageOf(element, submitter), content]),
      fields: [
        dialog?.isConnected ? dialog : null,
        ...this.#yesButtonsIn(dialog),
        ...[...(form?.elements ?? [])].filter((field) => !dialog?.contains(field)),
      ],
    };
  }

  /** What a yes comes from in `dialog`: the `confirm` targets and the elements with the action. */
  #yesButtonsIn(dialog: HTMLElement | null): readonly HTMLElement[] {
    const targets = this.confirmTargets;
    const confirms = (action: string) =>
      action.replace(/^.*->|:.*$/g, "") === `${this.identifier}#confirm`;
    return [...(dialog?.querySelectorAll<HTMLElement>("*") ?? [])].filter(
      (element) =>
        targets.includes(element) ||
        (element.getAttribute("data-action")?.split(/\s+/).some(confirms) &&
          this.scope.containsElement(element)),
    );
  }

  /** Judges the open prompt after the fields other components fill, in passes of their own. */
  #judgeSoon(): void {
    afterPasses(() => this.#cancelOutdated());
  }

  /** Has the prompt judged after elements that came or went, as `records` tell. */
  #heedChanges(records: readonly MutationRecord[]): void {
    const dialog = this.#dialogs.current;
    if (this.#question && records.some(({ target }) => dialog?.contains(target))) {
      this.#question.isDialogChanged = true;
    }
    this.#judgeSoon();
  }

  /**
   * Has the prompt judged after a morph, whose first event this is. `isAhead` says that it has
   * rendered nothing yet, so that what a yes sends now is what the user answered up to it. What
   * the page rendered before in the same task is no answer: the morph is compared with what the
   * user was asked about alone then.
   */
  #heedMorph(isAhead: boolean): void {
    const question = this.#question;
    if (!question || question.morph) return;
    this.#heedChanges(this.#page.takeRecords());
    const now = isAhead && !question.isDialogChanged ? question.read() : null;
    const isJudged = now !== null && !ConfirmController.#isOutdated(question.asked, now, null);
    question.morph = { before: isJudged ? now.content : null };
  }

  /**
   * Cancels the open prompt once a yes would act on something else. While its dialog is away only
   * the address counts, until the next dialog brings its fields or the yes comes (`isYes`).
   */
  #cancelOutdated(isYes = false): void {
    const question = this.#question;
    if (!question) return;
    const { asked, morph } = question;
    const now = question.read();
    question.asked = { ...asked, fields: now.fields };
    question.morph = null;
    question.isDialogChanged = false;
    const isAway = now.fields[0] === null && !isYes;
    const isOutdated = isAway
      ? now.to !== asked.to
      : ConfirmController.#isOutdated(asked, now, morph);
    if (isOutdated) this.#resolve(false);
  }

  /**
   * Whether a yes acts on something else `now` than the user was `asked` about. The values count
   * where they were rendered again: as fields that came, or by `morph`, which may leave them as
   * they were just before it as well. They count without a dialog too.
   */
  static #isOutdated(asked: Subject, now: Subject, morph: Question["morph"]): boolean {
    const isRendered =
      morph !== null ||
      now.fields.length !== asked.fields.length ||
      now.fields.some((field, index) => !field || field !== asked.fields[index]);
    const isKept = now.content === asked.content || now.content === morph?.before;
    return now.to !== asked.to || (isRendered && !isKept);
  }

  /** Watches the page for what the open prompt was asked about. */
  #follow(read: () => Subject): void {
    const page = this.element.ownerDocument;
    this.#question = { asked: read(), read, morph: null, isDialogChanged: false };
    this.#page.observe(page, { childList: true, subtree: true });
    // Ahead of a listener of the page's that keeps the event to itself.
    this.#pageMorphs.add(page, "turbo:before-morph-element", () => this.#heedMorph(true), {
      capture: true,
    });
    this.#pageMorphs.add(page, "turbo:morph-element", () => this.#heedMorph(false));
  }

  /**
   * Opens the dialog for `message` and resolves once the user confirms or cancels.
   * Degrades to native `window.confirm` when the page has no dialog to show: none resolves,
   * and none is held whose target attribute is only away for a moment, or the dialog sits in
   * content of the page that is hidden or on its way out. `read` tells what a yes acts on, which
   * the prompt then asks about as an `open` listener leaves it.
   *
   * @stimeoRuntimeOnly The labels word the one dialog this call opens; every opening writes both
   *   labels again, and the dialog stays hidden between prompts.
   */
  #prompt(message: string, read?: () => Subject): Promise<boolean> {
    // A controller that is not connected asks nothing: no dialog, no events, cancelled.
    if (!this.#connected) return Promise.resolve(false);
    const asked = ++this.#asked;
    // A second prompt while one is open cancels the first to keep a single dialog.
    this.#resolve(false);
    // A `resolve` subscriber of the cancelled prompt may have asked a newer one, which
    // now owns the dialog; this prompt settles cancelled without opening.
    if (!this.#connected || asked !== this.#asked) return Promise.resolve(false);
    this.#adoptDialog();
    this.#dialogs.renew();
    const dialog = this.#dialogs.current;
    if (!dialog?.isConnected || isConcealed(this.element, dialog)) {
      return Promise.resolve(window.confirm(message));
    }

    this.#wording = { message, confirm: this.confirmLabelValue, cancel: this.cancelLabelValue };
    this.#item.observe(this.element);

    return new Promise<boolean>((resolve) => {
      this.#pending = resolve;
      this.#reflect();
      this.dispatch("open", { detail: { message } });
      // An `open` subscriber may have settled it; a trap activated now is never released.
      if (this.#pending !== resolve) return;
      if (read) this.#follow(read);
      this.#trap.activate();
    });
  }

  /**
   * Settles the pending Promise, closes the dialog and the modals open inside it, and emits
   * `resolve`.
   * `restoreFocus` is forwarded to the trap so teardown (disconnect) can settle a
   * pending confirmation without moving focus.
   */
  #resolve(confirmed: boolean, restoreFocus = true): void {
    const pending = this.#pending;
    if (!pending) return;
    if (this.#connected) {
      this.#trap.dismissWithin(this.#dialogs.current);
      // A listener of a modal closed there can settle this prompt itself.
      if (this.#pending !== pending) return;
    }
    this.#pending = null;
    this.#wording = null;
    this.#question = null;
    this.#page.disconnect();
    this.#pageMorphs.dispose();
    this.#item.disconnect();

    this.#adoptDialog();
    // A dialog the identifier left keeps what the page has on it until its departure.
    if (this.#connected || this.hasDialogTarget) this.#reflect();
    this.#trap.deactivate({ restoreFocus });
    this.dispatch("resolve", { detail: { confirmed } });
    pending(confirmed);
  }

  /**
   * Writes the pending prompt's text into the first message slot and buttons inside the
   * dialog; while no prompt is pending, the page's text stands.
   */
  #applyWording(): void {
    const wording = this.#wording;
    if (!wording) return;
    this.#word(this.#messages, wording.message);
    this.#word(this.#confirms, wording.confirm);
    this.#word(this.#cancels, wording.cancel);
  }

  /** Writes `text` into the current one of `slots`, when the dialog has one. */
  #word(slots: HeldTarget, text: string): void {
    const slot = this.#currentSlot(slots);
    if (slot) slot.textContent = text;
  }

  /**
   * Holds the first of `targets` inside the dialog. A slot is given its text and nothing to
   * take back: what the last prompt said stays, as it does on a dialog between two prompts.
   */
  #slotsOf(name: string, targets: () => HTMLElement[]): HeldTarget {
    return new HeldTarget(this, name, () =>
      targets().filter((slot) => this.#dialogs.current?.contains(slot)),
    );
  }

  /**
   * The slot the dialog shows this text in, or `null`: a slot the page left outside it, or
   * inside a dialog that stopped being the current one, is not this prompt's.
   */
  #currentSlot(slots: HeldTarget): HTMLElement | null {
    const slot = slots.resolve();
    return this.#dialogs.current?.contains(slot) ? slot : null;
  }

  /**
   * Applies the open state to the dialog that is now first, when that dialog changed. With a
   * prompt pending, its text is written into that dialog's slots and the modal trap moves onto
   * it, keeping the trap's place among the page's modals and the opener focus returns to; focus
   * moves inside unless it is already there or a modal opened over this one takes `Tab`.
   * During an absence the stack position, scroll lock and Escape cancellation remain;
   * the trap has no container for `Tab` or background isolation until a successor arrives.
   */
  #adoptDialog(): void {
    if (!this.#connected || !this.#item.take()) return;
    this.#trap.dismissWithin(...this.#dialogs.earlier);
    if (!this.#pending) this.#clearDialog();
    this.#reflect();
    if (this.#pending) this.#item.whenSame(() => this.#trap.refreshContainer());
  }

  /**
   * Closes the modals open inside the current dialog, about to be hidden, and moves focus out
   * of it: to the nearest control of the page.
   */
  #clearDialog(): void {
    vacate(this.#trap, null, this.#dialogs.current);
  }

  /**
   * The `message` action param as written, else `data-turbo-confirm` on the submitter
   * (or `element`), then on the form it submits. Not `event.params`: Stimulus parses it
   * as JSON.
   */
  #messageOf(element: HTMLElement, submitter: HTMLElement | null): string {
    return (
      element.getAttribute(`data-${this.identifier}-message-param`) ||
      (submitter ?? element).getAttribute("data-turbo-confirm") ||
      ConfirmController.#formOf(element)?.getAttribute("data-turbo-confirm") ||
      ""
    );
  }

  /** Continues the intercepted action; {@link ConfirmController.request | request} lists which. */
  #continue(element: HTMLElement, submitter: HTMLElement | null): void {
    if (element instanceof HTMLAnchorElement && element.href) {
      window.location.href = element.href;
      return;
    }
    const { form, button } = ConfirmController.#submissionOf(element, submitter);
    if (form) this.#submit(form, button);
  }

  /**
   * What `element` submits: its form, and the button of that form that goes with it
   * (`requestSubmit` throws for any other element).
   */
  static #submissionOf(
    element: HTMLElement,
    submitter: HTMLElement | null,
  ): { readonly form: HTMLFormElement | null; readonly button: HTMLElement | undefined } {
    const form = ConfirmController.#formOf(element);
    const pressed = element === form ? submitter : element;
    const isButton = ConfirmController.#isSubmitButton(pressed) && pressed.form === form;
    return { form, button: isButton ? pressed : undefined };
  }

  /** The form `element` submits: itself, a submit button's form owner, or none. */
  static #formOf(element: HTMLElement): HTMLFormElement | null {
    if (element instanceof HTMLFormElement) return element;
    return ConfirmController.#isSubmitButton(element) ? element.form : null;
  }

  /**
   * Submits `form` with `button`. The `submit` fires synchronously, so the pass through
   * `request` lasts only for this call.
   */
  #submit(form: HTMLFormElement, button: HTMLElement | undefined): void {
    this.#continuing = form;
    try {
      form.requestSubmit(button);
    } finally {
      this.#continuing = null;
    }
  }

  /** Whether `element` is a submit button (`button[type=submit]`, `input[type=submit|image]`). */
  static #isSubmitButton(element: Element | null): element is HTMLButtonElement | HTMLInputElement {
    if (element instanceof HTMLButtonElement) return element.type === "submit";
    return (
      element instanceof HTMLInputElement && (element.type === "submit" || element.type === "image")
    );
  }

  /** Swaps Turbo's confirm method for a Promise-returning bridge to this dialog. */
  #installTurboHook(): void {
    const turbo = (window as Window & { Turbo?: TurboLike }).Turbo;
    const forms = turbo?.config?.forms;
    if (!forms) return;
    this.#turboForms = forms;
    this.#previousConfirm = forms.confirm;
    forms.confirm = (message: string, form?: HTMLFormElement) => this.#askForTurbo(message, form);
  }

  /**
   * Turbo's confirm method. Turbo asks it inside `requestSubmit`, so a submission a
   * confirmed request continues arrives already confirmed.
   */
  #askForTurbo(message: string, form?: HTMLFormElement): Promise<boolean> {
    if (this.#continuing && form === this.#continuing) return Promise.resolve(true);
    return this.#prompt(message);
  }

  /** The button inside the dialog to focus on open: the least-destructive (cancel) by default. */
  #initialFocusElement(): HTMLElement | null {
    const confirm = this.initialFocusValue === "confirm" ? this.#currentSlot(this.#confirms) : null;
    return confirm ?? this.#currentSlot(this.#cancels);
  }
}
