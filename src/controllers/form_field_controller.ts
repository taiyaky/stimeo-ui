import { Controller } from "@hotwired/stimulus";
import { announce } from "../utils/announce";
import { ensureId } from "../utils/aria_ids";
import { AttributeLease } from "../utils/attribute_lease";
import { ownerIndex } from "../utils/event_owner";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";

/** Stimulus action params understood by {@link FormFieldController.setError}. */
interface SetErrorParams {
  /** The error message to display. */
  message?: string;
}

/** An action event carrying Stimulus `data-*-param` values. */
type ActionEvent = Event & { params?: SetErrorParams };

/** Programmatic behavior switches for {@link FormFieldController.setError}. */
export interface FormFieldSetErrorOptions {
  /** Override the `focusOnError` Value for this call. */
  focus?: boolean;
}

/** Detail dispatched with `stimeo--form-field:validate`. */
export interface FormFieldValidateDetail {
  /** Whether the explicit validation action left the field valid. */
  valid: boolean;
  /** The first visible error message, or an empty string when valid/unavailable. */
  message: string;
}

/** Attributes on retained association targets that can change the ARIA graph. */
const OBSERVED_ATTRIBUTES = ["hidden", "id"];

/**
 * Headless, accessible form-field association behavior.
 *
 * Markup contract (identifier: `stimeo--form-field`):
 *   <div data-controller="stimeo--form-field">
 *     <label for="email">Email</label>
 *     <input id="email" type="email" aria-invalid="false"
 *            data-stimeo--form-field-target="control" />
 *     <p data-stimeo--form-field-target="description">We'll send a confirmation.</p>
 *     <p hidden data-stimeo--form-field-target="error"></p>
 *   </div>
 *
 * Not an APG widget pattern — this is the wiring substrate behind form controls:
 * it supports **Name, Role, Value** (WCAG 4.1.2) and **error identification**
 * (3.3.1 / 4.1.3) by composing the control's `aria-describedby`, toggling
 * `aria-invalid`, and pointing `aria-errormessage` at the visual error.
 *
 * `validate` dispatches `{ valid: boolean, message: string }`.
 *
 * @remarks
 * Behavior only — it sets semantic attributes and the `hidden` state of the
 * visual error; it never validates input (the consumer / server decides) and
 * never styles. Runtime errors are handed to a separately seated
 * `stimeo--announcer`, because showing a live region together with its first
 * message is not a reliable announcement primitive.
 *
 * Behavior provided:
 * - Assigns ids to description/error targets and composes the control's
 *   `aria-describedby` from them in DOM order (preserving the control's authored
 *   tokens and removing duplicates).
 * - Reflects server-rendered errors: an error target that is already visible and
 *   non-empty at connect puts the field into the invalid state (progressive
 *   enhancement).
 * - Reconciles added, removed, replaced, and retained/morphed targets without
 *   emitting validation events or announcements.
 * - {@link setError} / {@link clearError} drive the invalid state at runtime and
 *   dispatch `stimeo--form-field:validate`.
 * - Follows a Turbo morph: the associations stay, and an error from {@link setError} goes with the
 *   value it was about, as the server's value comes back.
 */
export class FormFieldController extends Controller<HTMLElement> {
  static override targets = ["control", "description", "error"];
  static override values = {
    focusOnError: { type: Boolean, default: false },
  };
  static actions = ["clearError", "setError"] as const;
  static events = ["validate"] as const;

  declare readonly controlTargets: HTMLElement[];
  declare readonly descriptionTargets: HTMLElement[];
  declare readonly errorTargets: HTMLElement[];
  /** Whether an explicit {@link setError} call moves focus to the current control. */
  declare focusOnErrorValue: boolean;

  /** Root attribute (CSS hook) reflecting the invalid state, in this controller's namespace. */
  get #invalidAttribute(): string {
    return `data-${this.identifier}-invalid`;
  }

  /** Collapses one target/morph batch into one silent ARIA reconciliation. */
  readonly #reconcile = new MorphRenderWatcher(() => this.#settle());
  /**
   * The control's ARIA is the field's own state, so each lease is a base lease: a value another
   * owner leases on the control (a character counter's `aria-invalid`) stays on top of it.
   */
  readonly #ariaDescribedBy = new AttributeLease<HTMLElement>("aria-describedby", this, {
    base: true,
  });
  readonly #ariaErrorMessage = new AttributeLease<HTMLElement>("aria-errormessage", this, {
    base: true,
  });
  /**
   * @stimeoFollowsServer An error is about the value it was set for. A morph of the control brings
   *   the server's value, and the state it leaves tells that the error goes with the former one.
   */
  readonly #ariaInvalid = new AttributeLease<HTMLElement>("aria-invalid", this, {
    base: true,
    afterMorph: "server",
  });
  /**
   * @stimeoFollowsServer A region the morph rendered holds the server's text, which shows or not
   *   as the server says.
   */
  readonly #errorVisibility = new AttributeLease<HTMLElement>("hidden", this, {
    afterMorph: "server",
  });
  /** Every error region seen as a target whose departure has not been noticed. */
  readonly #knownErrors = new Set<HTMLElement>();
  /** The region that shows the message an action supplied, and that message. */
  #shownBy: { readonly error: HTMLElement; readonly message: string } | null = null;
  /** The control the field describes. */
  readonly #controls = new HeldTarget(
    this,
    "control",
    () => this.controlTargets,
    (control) => this.#releaseControl(control),
  );
  /** Watches retained target ids, error visibility, and error content. */
  readonly #observer = new MutationObserver((records) => {
    this.#returnDepartedErrors();
    if (records.some((record) => this.#isRelevantMutation(record))) {
      this.#reconcile.schedule();
    }
  });

  /** What a morph has rendered since the last pass; an error region of it shows the server's word. */
  readonly #rendered = new Set<EventTarget | null>();
  readonly #listeners = new ListenerSet();

  #activeControl: HTMLElement | null = null;
  #baseDescribedBy: string[] = [];
  #explicitInvalid = false;
  #initialized = false;

  /** Wires the initial graph and starts retained-target reconciliation. */
  override connect(): void {
    this.#reconcile.observe(this.element);
    this.#listeners.add(this.element, "turbo:morph-element", ({ target }) => {
      this.#rendered.add(target);
    });
    this.#returnDepartedErrors();
    this.#controls.connect();

    const retained = this.#activeControl;
    if (retained) {
      if (this.#ariaDescribedBy.adopt(retained, { ifChanged: true })) {
        this.#baseDescribedBy = this.#externalDescribedByTokens(retained);
      }
      this.#ariaErrorMessage.adopt(retained, { ifChanged: true });
      this.#ariaInvalid.adopt(retained, { ifChanged: true });
    }

    // A restored DOM can contain the invalid hook with no surviving visual
    // message. Treat that one shape as the persisted explicit setError state;
    // visible server errors remain derived and can clear when their DOM clears.
    if (!this.#initialized) {
      this.#explicitInvalid =
        this.element.hasAttribute(this.#invalidAttribute) && this.#shownErrors().length === 0;
      this.#initialized = true;
    }

    this.#reconcileDom();
    this.#observer.observe(this.element, {
      attributes: true,
      attributeFilter: OBSERVED_ATTRIBUTES,
      characterData: true,
      childList: true,
      subtree: true,
    });
  }

  /** Releases observation and keeps the detached field's state available for reconnection. */
  override disconnect(): void {
    this.#reconcile.disconnect();
    this.#listeners.dispose();
    this.#rendered.clear();
    this.#observer.disconnect();
    // A morph that moves the field has rendered it by now, as `#settle` says of one in place.
    if (!this.element.hasAttribute(this.#invalidAttribute)) this.#explicitInvalid = false;
    const retained = this.scope.containsElement(this.element);
    if (!retained) this.element.removeAttribute(this.#invalidAttribute);
    if (this.#activeControl && (this.element.isConnected || !retained)) {
      this.#releaseControl(this.#activeControl);
    }
  }

  /** The control the field describes: the first target, or the last one while none resolves. */
  get control(): HTMLElement | null {
    return this.#controls.resolve();
  }

  /** Reconciles a control inserted or replaced at runtime. */
  controlTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Schedules restoration of authored ARIA when a control leaves this field. */
  controlTargetDisconnected(control: HTMLElement): void {
    this.#controls.depart(control);
    this.#reconcile.schedule();
  }

  /** Reconciles a description inserted or replaced at runtime. */
  descriptionTargetConnected(): void {
    this.#reconcile.schedule();
  }

  /** Removes a departed description from the control's association graph. */
  descriptionTargetDisconnected(): void {
    this.#reconcile.schedule();
  }

  /** Reconciles an error region inserted or replaced at runtime. */
  errorTargetConnected(error: HTMLElement): void {
    this.#knownErrors.add(error);
    this.#reconcile.schedule();
  }

  /** Returns visibility when an error leaves the field and updates the surviving graph. */
  errorTargetDisconnected(error: HTMLElement): void {
    if (!this.scope.containsElement(error) || !this.errorTargets.includes(error)) {
      this.#returnError(error);
    }
    this.#reconcile.schedule();
  }

  /**
   * Marks the field invalid and shows the error message. Bound via `data-action`
   * (`#setError`) or callable directly.
   *
   * A non-empty shown message is announced exactly once through the shared
   * assertive announcer. Initial/server reconciliation is deliberately silent.
   *
   * @param arg - Either the message string, or the action event whose
   *   `data-stimeo--form-field-message-param` supplies it. When no message is
   *   resolvable, any already-populated error targets are simply (re)shown.
   * @param options - Programmatic overrides. Stimulus actions use the Values.
   */
  setError(arg?: string | ActionEvent, options: FormFieldSetErrorOptions = {}): void {
    const message = this.#resolveMessage(arg);
    if (message !== null) this.#placeMessage(message);
    for (const error of this.#errors) {
      this.#writeErrorVisibility(error, (error.textContent ?? "").trim() === "");
    }

    // setError is an explicit invalid request: it remains invalid even if an
    // error target is absent or replaced before clearError is called.
    this.#explicitInvalid = true;
    this.#reconcileDom();
    const shownMessage = this.#shownMessage();
    const detail: FormFieldValidateDetail = { valid: false, message: shownMessage };
    this.dispatch("validate", { detail });
    announce(shownMessage, { assertive: true });

    if (options.focus ?? this.focusOnErrorValue) this.#activeControl?.focus();
  }

  /**
   * Clears the error: empties and hides every error target and marks the field
   * valid. Bound via `data-action` (`#clearError`) or callable directly.
   *
   * Clearing is silent: the visual/ARIA state and validation event are sufficient,
   * while success wording remains an explicit consumer announcement.
   */
  clearError(): void {
    for (const error of this.#errors) {
      error.replaceChildren();
      this.#writeErrorVisibility(error, true);
    }
    this.#explicitInvalid = false;
    this.#reconcileDom();
    const detail: FormFieldValidateDetail = { valid: true, message: "" };
    this.dispatch("validate", { detail });
  }

  /**
   * Brings the field in line with one batch of changes. An error that an action set is about the
   * value it was set for: a morph that rendered the field or its control brought the server's
   * value with it, and the error goes too, unless the server shows one.
   */
  #settle(): void {
    const control = this.#activeControl;
    const isRendered = control
      ? this.#ariaInvalid.displaced(control)
      : !this.element.hasAttribute(this.#invalidAttribute);
    if (isRendered && this.#explicitInvalid) this.#withdrawError();
    this.#rendered.clear();
    this.#reconcileDom();
  }

  /**
   * Takes back what {@link setError} showed: its message, and the visibility of a region that the
   * same morph has not rendered.
   */
  #withdrawError(): void {
    this.#explicitInvalid = false;
    for (const error of this.#errors) {
      if (this.#rendered.has(error)) continue;
      const { error: region, message } = this.#shownBy ?? {};
      if (region === error && error.textContent === message) error.replaceChildren();
      this.#errorVisibility.return(error);
    }
  }

  /**
   * Rebuilds ids and derived ARIA from the settled target graph without reporting
   * a user validation action.
   */
  #reconcileDom(): void {
    this.#ensureAssociationIds();
    this.#adoptCurrentControl();

    const shown = this.#shownErrors();
    const invalid = this.#explicitInvalid || shown.length > 0;
    this.element.toggleAttribute(this.#invalidAttribute, invalid);

    const control = this.#activeControl;
    if (!control) return;

    this.#ariaInvalid.write(control, invalid ? "true" : "false");

    const primaryErrorId = shown[0]?.id ?? null;
    this.#ariaErrorMessage.write(control, primaryErrorId);

    const associationIds = this.#orderedElements([...this.descriptionTargets, ...shown]).map(
      (element) => element.id,
    );
    const describedBy = this.#uniqueTokens([...this.#baseDescribedBy, ...associationIds]);
    this.#ariaDescribedBy.write(control, describedBy.length > 0 ? describedBy.join(" ") : null);
  }

  /**
   * The error regions in document order: the targets that resolve, and each one seen before
   * whose departure has not been noticed, since a token can leave and come back unreported.
   */
  get #errors(): HTMLElement[] {
    return this.#orderedElements([...this.errorTargets, ...this.#knownErrors]);
  }

  /**
   * Shows `message` in the first error region, and empties the one an earlier message was in,
   * so the field never shows two messages of its own.
   */
  #placeMessage(message: string): void {
    const error = this.errorTargets[0] ?? this.#errors[0];
    const previous = this.#shownBy;
    if (previous && previous.error !== error && previous.error.textContent === previous.message) {
      previous.error.replaceChildren();
    }
    this.#shownBy = error ? { error, message } : null;
    error?.replaceChildren(document.createTextNode(message));
  }

  /** Applies the explicit action's visibility over the page's latest error declaration. */
  #writeErrorVisibility(error: HTMLElement, hidden: boolean): void {
    this.#knownErrors.add(error);
    this.#errorVisibility.adopt(error, { ifChanged: true });
    this.#errorVisibility.write(error, hidden ? "" : null);
  }

  /** Returns visibility without touching the error's content. */
  #returnError(error: HTMLElement): void {
    this.#knownErrors.delete(error);
    this.#errorVisibility.return(error);
  }

  /** Releases errors that left between observation windows or within a single mutation batch. */
  #returnDepartedErrors(): void {
    const errors = new Set(this.errorTargets);
    for (const error of this.#knownErrors) {
      if (!errors.has(error)) this.#returnError(error);
    }
  }

  /** Assigns stable ids before either capture or reflection uses them. */
  #ensureAssociationIds(): void {
    for (const description of this.descriptionTargets) {
      ensureId(description, "stimeo--form-field-desc");
    }
    for (const error of this.#errors) {
      ensureId(error, "stimeo--form-field-error");
    }
  }

  /** Switches ARIA ownership when the singular current control target changes. */
  #adoptCurrentControl(): void {
    const next = this.#controls.resolve();
    if (next === this.#activeControl) return;
    this.#activeControl && this.#releaseControl(this.#activeControl);
    this.#activeControl = next;
    this.#baseDescribedBy = next ? this.#externalDescribedByTokens(next) : [];
  }

  /** Restores one departed control without overwriting later consumer edits. */
  #releaseControl(control: HTMLElement): void {
    this.#ariaDescribedBy.return(control);
    this.#ariaErrorMessage.return(control);
    this.#ariaInvalid.return(control);
    if (control === this.#activeControl) {
      this.#activeControl = null;
      this.#baseDescribedBy = [];
    }
  }

  /** Error targets currently visible and non-empty, in document order. */
  #shownErrors(): HTMLElement[] {
    return this.#errors.filter((error) => !error.hidden && (error.textContent ?? "").trim() !== "");
  }

  /** Text of the first shown error, for validation detail and announcement. */
  #shownMessage(): string {
    return (this.#shownErrors()[0]?.textContent ?? "").trim();
  }

  /** Resolves a message from a string argument or an action event's params. */
  #resolveMessage(arg?: string | ActionEvent): string | null {
    if (typeof arg === "string") return arg;
    const message = arg?.params?.message;
    return typeof message === "string" ? message : null;
  }

  /**
   * Tokens authored on a newly adopted control, excluding ids this controller
   * owns through its current description/error targets.
   */
  #externalDescribedByTokens(control: HTMLElement): string[] {
    const owned = new Set([
      ...this.descriptionTargets.map((description) => description.id),
      ...this.#errors.map((error) => error.id),
    ]);
    const existing = control.getAttribute("aria-describedby") ?? "";
    return this.#uniqueTokens(
      existing.split(/\s+/).filter((token) => token.length > 0 && !owned.has(token)),
    );
  }

  /** Deduplicates ARIA tokens without disturbing their first occurrence. */
  #uniqueTokens(tokens: string[]): string[] {
    const seen = new Set<string>();
    return tokens.filter((token) => {
      if (token.length === 0 || seen.has(token)) return false;
      seen.add(token);
      return true;
    });
  }

  /** Returns unique current targets in DOM order before serializing IDREF lists. */
  #orderedElements(elements: HTMLElement[]): HTMLElement[] {
    const candidates = new Set(elements);
    return [this.element, ...this.element.querySelectorAll<HTMLElement>("*")].filter((element) =>
      candidates.has(element),
    );
  }

  /** Whether one retained-node mutation can alter this controller's derived state. */
  #isRelevantMutation(record: MutationRecord): boolean {
    const target = record.target;
    if (record.type === "attributes") {
      if (record.attributeName === "hidden")
        return this.errorTargets.includes(target as HTMLElement);
      return (
        record.attributeName === "id" &&
        [...this.descriptionTargets, ...this.errorTargets].includes(target as HTMLElement)
      );
    }

    return ownerIndex(this.errorTargets, target) !== -1;
  }
}
