import { Controller } from "@hotwired/stimulus";
import { announce } from "../utils/announce";
import { AttributeLease } from "../utils/attribute_lease";
import { CompositionTracker } from "../utils/composition_tracker";
import { DetachGate } from "../utils/detach_gate";
import { ListenerSet } from "../utils/listener_set";
import { followMorphs, unlessTakenOut } from "../utils/morph_in_progress";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { SafeTimeout } from "../utils/safe_timeout";
import { TransientHooks } from "../utils/transient_hooks";

/**
 * The debounce-window hook. It lives as long as the debounce timer of the instance
 * that wrote it, and unbinding a form drops both, so a connection that finds it on its
 * form found it on a copy of the page.
 */
const PENDING = new TransientHooks({ attributes: ["data-auto-submit-pending"] });

/** What this controller reads from the detail of Turbo's events of a submission. */
interface SubmissionDetail {
  fetchOptions?: object;
  formSubmission?: { fetchRequest?: { fetchOptions?: object } };
}

/** The options of the request a Turbo event is about, the one thing that names its submission. */
function requestOf(event: Event): object | undefined {
  const detail = (event as CustomEvent<SubmissionDetail | null>).detail;
  return detail?.fetchOptions ?? detail?.formSubmission?.fetchRequest?.fetchOptions;
}

/**
 * Headless **debounced auto-submit** for forms (no dedicated APG pattern). Submits
 * the form a configurable delay after `input`/`change`, so Rails search/filter
 * forms refresh via Turbo without a submit button.
 *
 * Markup contract (identifier: `stimeo--auto-submit`):
 *   <form data-controller="stimeo--auto-submit"
 *         data-stimeo--auto-submit-debounce-value="300"
 *         data-action="input->stimeo--auto-submit#submit
 *                      change->stimeo--auto-submit#submit">
 *     <input type="search" name="q">
 *   </form>
 *
 *   <!-- Or with the form as a target nested under the controller element: -->
 *   <div data-controller="stimeo--auto-submit">
 *     <form data-stimeo--auto-submit-target="form"
 *           data-action="input->stimeo--auto-submit#submit change->stimeo--auto-submit#submit">
 *       <input type="search" name="q">
 *     </form>
 *   </div>
 *
 * `submit` dispatches `{ trigger }`; `done` dispatches `{ message? }`.
 * `reconcile` dispatches `{}` when a connection drops the pending hook, or gives back
 * the in-flight `aria-busy`, it finds on its form — a page restored from the Turbo cache
 * inside the debounce window or while a submit was in flight, whose submit will never
 * fire or answer. `done` would claim a response arrived.
 *
 * @remarks
 * Behavior only — it owns *triggering* the submit (debounce + `requestSubmit`),
 * never the submit itself (Turbo / native form submission) or validation. It
 * **never moves focus** (WCAG 2.2 3.2.2 / 4.1.3): auto-submitting must not yank the
 * caret out of the field. While a result swap is silent for screen-reader users,
 * setting `announce` bridges the completion to the shared `stimeo--announcer`
 * as a safety net; apps can also listen for `stimeo--auto-submit:done`
 * and announce richer text themselves. `aria-busy` marks the in-flight window and
 * `data-auto-submit-pending` the debounce window, for consumer CSS. The in-flight window
 * opens with the request Turbo sends for the form, so a declined `data-turbo-confirm` and a
 * request a listener holds back leave no mark, and closes once the last submission under way
 * has ended; a submit the browser sends itself opens it at once. `aria-busy` is leased, so
 * the end of a submit gives the form back the value its author wrote, and that value is
 * recorded on the form for a copy of it to find. A Turbo morph leaves it on a form with an
 * `id`; what it took of the hooks whose window is open is written again after it. Neither hook,
 * and neither the pending submit, is undone on `turbo:before-cache`, which Turbo also dispatches on pages that
 * stay (a promoted frame navigation, a state-less `popstate`, a refresh of a cached URL):
 * the query the user typed there still submits.
 * The `turbo:submit-end`/composition subscriptions follow the `form` target as it
 * is added, replaced, or removed at runtime; unbinding a form drops its pending
 * debounced submit, since that submit described a form that is going away. With
 * no resolvable form (no target and a non-`<form>` root) the controller is inert.
 * During IME composition it holds the submit until `compositionend` (the confirmed
 * conversion) so it does not fire on each intermediate keystroke. The debounce
 * timer and the `turbo:submit-end`/composition listeners are torn down once the
 * element is really detached; an in-page move, and a `data-turbo-permanent` form Turbo
 * carries to the next page, reconnect the same instance with the pending submit still
 * due.
 */
export class AutoSubmitController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["form"];
  static override values = {
    debounce: { type: Number, default: 300 },
    on: { type: String, default: "input change" },
    announce: { type: Boolean, default: false },
    message: { type: String, default: "" },
  };

  static valueConstraints = {
    debounce: NUMBER_BOUNDS.timer,
  } satisfies NumberValueConstraints<typeof AutoSubmitController.values>;
  static actions = ["submit"] as const;
  static events = ["submit", "done", "reconcile"] as const;

  declare readonly formTarget: HTMLFormElement;
  declare readonly hasFormTarget: boolean;

  declare debounceValue: number;
  declare onValue: string;
  declare announceValue: boolean;
  declare messageValue: string;

  /** Debounce timer registry; releasing the bound form cancels its pending timer. */
  readonly #timers = new SafeTimeout();
  /** Id of the pending debounce timer, so a new keystroke can reset it. */
  #pendingId = 0;
  /** Listeners that live with the bound form rather than with the connection. */
  readonly #formListeners = new ListenerSet();
  /** Held only while a submit is requested. */
  readonly #requestListeners = new ListenerSet();
  /** The form the listeners are attached to; target callbacks rebind it. */
  #boundForm: HTMLFormElement | null = null;
  /** Owns the in-flight `aria-busy` on the form. */
  readonly #busy = new AttributeLease<HTMLFormElement>("aria-busy", this);
  /** The request of the newest submission of the bound form. */
  #request: object | undefined;
  /** Whether that request is under way: sent, neither held back nor ended. */
  #running = false;
  /** Tells an in-page move or a permanent carry from a real detach. */
  readonly #gate = new DetachGate();

  /**
   * Marks the form busy as Turbo sends it, before Turbo writes a mark of its own. A listener can
   * hold the request back, for good if it never lets it go on, so the mark goes again then.
   */
  readonly #onRequest = (event: Event): void => {
    const form = event.currentTarget as HTMLFormElement;
    if (event.target !== form) return;
    const request = requestOf(event);
    this.#request = request;
    this.#running = true;
    this.#busy.write(form, "true");
    queueMicrotask(() => {
      if (event.defaultPrevented) this.#close(form, request);
    });
  };

  /**
   * Marks the form for a request that was held back and goes out after all, also when the form
   * was bound anew meanwhile. An older request than the newest one changes nothing.
   */
  readonly #onSubmitStart = (event: Event): void => {
    const form = event.currentTarget as HTMLFormElement;
    const request = requestOf(event);
    if (this.#running || (this.#request && request !== this.#request)) return;
    this.#request = request;
    this.#running = true;
    // Turbo has marked the form by now. That is no value of the author's to go back to.
    form.removeAttribute("aria-busy");
    this.#busy.write(form, "true");
  };

  /**
   * Writes the hooks of an open window again on a form a morph rendered. Nobody reports the end
   * of a submit the browser sent itself, so its mark goes here. A form the morph moved out of
   * this element is another item's.
   */
  readonly #onMorph = (event: Event): void => {
    const form = event.currentTarget as HTMLFormElement;
    if (event.target !== form || !this.element.contains(form)) return;
    if (this.#pendingId !== 0) form.setAttribute("data-auto-submit-pending", "true");
    if (this.#running) this.#busy.write(form, "true");
    else this.#busy.return(form);
  };

  /**
   * Gives `aria-busy` back once `request` is no longer under way. Turbo stops a submission when
   * the next one starts, and may report that end after the start; the form then stays busy for
   * the next one, for which Turbo's own mark is gone.
   */
  #close(form: HTMLFormElement, request: object | undefined): void {
    if (request === this.#request) this.#running = false;
    if (this.#running) this.#busy.write(form, "true");
    else this.#busy.return(form);
  }

  /**
   * Clears `aria-busy` and emits completion once Turbo finishes the submit.
   *
   * @stimeoRuntimeOnly `message` and `announce` shape the event and the announcement of one
   *   finished submit; the busy flag it clears does not depend on them.
   */
  readonly #onSubmitEnd = (event: Event): void => {
    this.#close(event.currentTarget as HTMLFormElement, requestOf(event));
    // A frame the form loads clears the mark once more, right after this event.
    queueMicrotask(() => {
      if (this.#running && this.#boundForm) this.#busy.write(this.#boundForm, "true");
    });
    const message = this.messageValue;
    this.dispatch("done", { detail: { message: message || undefined } });
    // Bridge the silent result swap to the shared `stimeo--announcer` so SR users hear it.
    if (this.announceValue) announce(message);
  };

  /** Owns delegated IME lifecycle state and submits confirmed input text. */
  readonly #composition = new CompositionTracker({
    onEnd: (event) => {
      if (this.#triggers("input")) this.#schedule((event.target as HTMLElement | null) ?? null);
    },
  });

  /**
   * Binds the form. The reconnection that completes an in-page move or a permanent carry
   * keeps the form it had bound, with its pending submit, and follows its compositions
   * afresh.
   */
  override connect(): void {
    followMorphs();
    const moved = this.#gate.pending;
    this.#gate.cancel();
    const form = this.#resolveForm();
    if (moved && form && form === this.#boundForm) {
      this.#composition.observe(form);
      return;
    }
    const stale = form?.hasAttribute("data-auto-submit-pending") === true;
    if (form) PENDING.reset(form);
    const busy = form !== null && this.#busy.return(form);
    this.#bindForm(form);
    if (stale || busy) this.dispatch("reconcile", { detail: {} });
  }

  /**
   * Releases composition listeners. A real detach also unbinds the form and drops its pending
   * submit. A same-turn move that retains focus keeps the composition for reconnection.
   */
  override disconnect(): void {
    this.#composition.disconnect();
    this.#gate.disconnected(this, () => {
      this.#bindForm(null);
      this.#pendingId = 0;
    });
  }

  /** Follows a `form` target added (or swapped in) at runtime. */
  formTargetConnected(): void {
    this.#bindForm(this.#resolveForm());
  }

  /** Follows a `form` target removed (or swapped out) at runtime. */
  formTargetDisconnected(): void {
    this.#bindForm(this.#resolveForm());
  }

  /**
   * Schedules a debounced submit. Wired to `input`/`change`; the `on` value is an
   * allowlist so a configured subset (e.g. only `change`) is honored even when both
   * are bound in markup. Coalesces rapid events into a single `requestSubmit`. The
   * `change` an engine reports of a field that is taken off the page is nobody's, unless it is
   * in a `data-turbo-permanent` element that Turbo keeps on the page with its text.
   */
  submit(event: Event): void {
    if (!this.#triggers(event.type)) return;
    // Ignore `input` events fired mid-IME-composition (e.g. typing kana before the
    // Japanese conversion is confirmed); the confirmed text submits on
    // `compositionend` and the browser's final post-composition `input`.
    if (event.type === "input" && this.#composition.isComposing(event as InputEvent)) return;
    const field = event.target as HTMLElement | null;
    let isCounted = false;
    const act = () => {
      isCounted = true;
      this.#schedule(field);
    };
    const kept = field?.closest("[data-turbo-permanent]");
    unlessTakenOut(event, act);
    if (!kept) return;
    const form = this.#boundForm;
    // By the next task Turbo has put a permanent element back, or has a copy of it in its place.
    this.#timers.set(() => {
      const page = this.element.getRootNode() as ParentNode;
      const copy = `[data-turbo-permanent][id="${CSS.escape(kept.id)}"]`;
      const isKept = kept.contains(field) && (kept.isConnected || page.querySelector(copy));
      if (!isCounted && isKept && form === this.#boundForm) act();
    }, 0);
  }

  /**
   * Schedules (and coalesces) the debounced submit for the given trigger.
   *
   * @stimeoRuntimeOnly `debounce` is the delay of the one submit timer this call arms.
   */
  #schedule(trigger: HTMLElement | null): void {
    const form = this.#boundForm;
    if (!form) return;
    form.setAttribute("data-auto-submit-pending", "true");
    this.#cancelPending();

    this.#pendingId = this.#timers.set(() => {
      this.#pendingId = 0;
      form.removeAttribute("data-auto-submit-pending");
      this.dispatch("submit", { detail: { trigger } });
      // `requestSubmit()` runs native constraint validation, so it is called for an
      // invalid form too: the validation surfaces to the user, and no submit follows.
      // A submit Turbo takes over is marked once its request goes out.
      if (this.#leftToBrowser(form)) this.#busy.write(form, "true");
    }, this.#safeDebounce);
  }

  /**
   * Requests the submit, and says whether its event came and nobody cancelled it: not a veto,
   * after which nothing is sent, and not Turbo, which sends the form itself. No event comes for an
   * invalid form, nor from a listener that stops it on its way here.
   */
  #leftToBrowser(form: HTMLFormElement): boolean {
    const events: Event[] = [];
    this.#requestListeners.add(form, "submit", (event) => events.push(event), { capture: true });
    form.requestSubmit();
    this.#requestListeners.dispose();
    return events.some((event) => !event.defaultPrevented);
  }

  /** Cancels the pending debounced submit, if any (`clear` no-ops on unknown ids). */
  #cancelPending(): void {
    this.#timers.clear(this.#pendingId);
    this.#pendingId = 0;
  }

  /**
   * Replaces the subscribed form symmetrically. The outgoing form loses the
   * `turbo:submit-end`/composition listeners, its pending hook, and any pending
   * debounced submit (which described the outgoing form). While Turbo sends it, `aria-busy`
   * stays: Turbo takes the mark off at the end. That of a submit the browser sent itself goes.
   */
  #bindForm(form: HTMLFormElement | null): void {
    if (form === this.#boundForm) return;
    const previous = this.#boundForm;
    if (previous) {
      this.#cancelPending();
      previous.removeAttribute("data-auto-submit-pending");
      this.#formListeners.dispose();
      this.#composition.unobserve(previous);
      if (!this.#running) this.#busy.return(previous);
    }
    this.#boundForm = form;
    this.#request = undefined;
    this.#running = false;
    if (!form) return;
    this.#formListeners.add(form, "turbo:before-fetch-request", this.#onRequest);
    this.#formListeners.add(form, "turbo:submit-start", this.#onSubmitStart);
    this.#formListeners.add(form, "turbo:submit-end", this.#onSubmitEnd);
    this.#formListeners.add(form, "turbo:morph-element", this.#onMorph);
    this.#composition.observe(form);
  }

  /** Resolves the form: the explicit `form` target, else a `<form>` root, else null. */
  #resolveForm(): HTMLFormElement | null {
    if (this.hasFormTarget) return this.formTarget;
    return this.element instanceof HTMLFormElement ? this.element : null;
  }

  /** Whether `type` is one of the whitespace-separated event types in `on`. */
  #triggers(type: string): boolean {
    return this.onValue.split(/\s+/).filter(Boolean).includes(type);
  }
  /** Current `debounce` declaration resolved against its numeric contract. */
  get #safeDebounce(): number {
    return this.#numbers.read(
      this,
      "debounce",
      this.debounceValue,
      AutoSubmitController.values.debounce.default,
      AutoSubmitController.valueConstraints.debounce,
    );
  }
}
