import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormFieldController } from "../src/controllers/form_field_controller";
import { FormValidationController } from "../src/controllers/form_validation_controller";
import { ListboxController } from "../src/controllers/listbox_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { reportLeaving } from "./helpers/removal_reports";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { withoutAttribute } from "./helpers/target_gap";
import { tick } from "./helpers/timing";

/*
 * Behavioral tests for `FormValidationController`: the timing layer that
 * drives native constraint validation and routes each control's
 * `validationMessage` into its `stimeo--form-field` outlet. The per-field ARIA
 * wiring is owned by `stimeo--form-field`, so these tests assert that the
 * orchestration (when to check, blocking submit, focus, events, `novalidate`)
 * works and that the message ends up rendered *through* the field — never that
 * the wiring is re-implemented here.
 *
 * happy-dom note: its constraint engine evaluates validity correctly
 * (`checkValidity()` is honest), but its native `validationMessage` is a fixed
 * generic text ("Constraints not satisfied"), not a browser's message. So
 * native-required cases assert *state* (`aria-invalid`, `defaultPrevented`,
 * focus, events), and the *message rendering* path is exercised with
 * `setCustomValidity()`, whose text is engine-independent.
 */

const OUTLET = "[data-controller~='stimeo--form-field']";

describe("FormValidationController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div data-controller="stimeo--form-field">
          <label for="email">Email</label>
          <input id="email" name="email" type="email" required
                 data-stimeo--form-field-target="control" />
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <div data-controller="stimeo--form-field">
          <label for="name">Name</label>
          <input id="name" name="name" type="text" required
                 data-stimeo--form-field-target="control" />
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <button type="submit">Save</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    // Two ticks: the first lets the controllers connect, the second lets the
    // outlet observer wire the form-field outlets onto the form controller.
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const form = () => document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
  const emailInput = () => document.querySelector<HTMLInputElement>("#email") as HTMLInputElement;
  const nameInput = () => document.querySelector<HTMLInputElement>("#name") as HTMLInputElement;
  const errorFor = (id: string) =>
    document
      .querySelector<HTMLElement>(`#${id}`)
      ?.closest(OUTLET)
      ?.querySelector<HTMLElement>("[data-stimeo--form-field-target='error']") as HTMLElement;

  const submit = () => {
    const event = new Event("submit", { bubbles: true, cancelable: true });
    form().dispatchEvent(event);
    return event;
  };

  const blur = (control: HTMLElement) =>
    control.dispatchEvent(new Event("focusout", { bubbles: true }));
  const input = (control: HTMLElement) =>
    control.dispatchEvent(new Event("input", { bubbles: true }));

  it("suppresses native bubbles by adding novalidate on connect", () => {
    expect(form().hasAttribute("novalidate")).toBe(true);
  });

  it("restores the form to its authored state (no novalidate) on disconnect", async () => {
    // Removing the element triggers Stimulus disconnect (application.stop() does
    // not run it synchronously); the form stays referenced so we can inspect it.
    const node = form();
    node.remove();
    await tick();
    expect(node.hasAttribute("novalidate")).toBe(false);
    expect(node.hasAttribute("data-stimeo--form-validation-novalidate")).toBe(false);
  });

  it("removes the document-level capture submit listener on disconnect", async () => {
    const node = form();
    node.remove();
    await tick();
    // Re-attach without the controller (so no fresh instance reconnects) and
    // submit the still-invalid form: a leaked capture listener would block it.
    node.removeAttribute("data-controller");
    document.body.appendChild(node);
    const event = new Event("submit", { bubbles: true, cancelable: true });
    node.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("removes the document-level field event listeners on disconnect", async () => {
    const node = form();
    const email = emailInput();
    node.remove();
    await tick();
    node.removeAttribute("data-controller");
    document.body.appendChild(node);
    await tick();

    email.dispatchEvent(new Event("change", { bubbles: true }));

    expect(email.getAttribute("aria-invalid")).toBe("false");
  });

  it("shows no error on a field that a morph moves, which the user has not left", async () => {
    const leave = async () => {
      emailInput().focus();
      reportLeaving(emailInput(), null);
      await tick();
      return emailInput().getAttribute("aria-invalid");
    };
    form().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    expect(await leave()).not.toBe("true");
    expect(await leave()).toBe("true");
  });

  it("removes the document-level focusout listener on disconnect", () => {
    application.unload("stimeo--form-validation");

    blur(emailInput());

    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("removes the document-level input listener on disconnect", () => {
    blur(emailInput());
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
    application.unload("stimeo--form-validation");

    emailInput().value = "person@example.com";
    input(emailInput());

    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
  });

  it("leaves an author-set novalidate untouched on disconnect", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = `
      <form novalidate data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div data-controller="stimeo--form-field">
          <input id="x" required data-stimeo--form-field-target="control" />
        </div>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    const node = form();
    node.remove();
    await tick();
    // We never added it, so we must not remove the author's novalidate.
    expect(node.hasAttribute("novalidate")).toBe(true);
  });

  it("blocks submit, marks the field invalid, focuses the first invalid, and reports them", () => {
    const events: CustomEvent[] = [];
    form().addEventListener("stimeo--form-validation:invalid", (e) =>
      events.push(e as CustomEvent),
    );

    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    // The invalid state is wired by stimeo--form-field (reuse, not re-implemented).
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
    expect(nameInput().getAttribute("aria-invalid")).toBe("true");
    // First invalid control receives focus.
    expect(document.activeElement).toBe(emailInput());
    // The invalid event carries the offending controls, in document order.
    expect(events).toHaveLength(1);
    const invalid = events[0]?.detail.invalid as HTMLElement[];
    expect(invalid).toHaveLength(2);
    expect(invalid[0]).toBe(emailInput());
    expect(invalid[1]).toBe(nameInput());
  });

  it("renders the validationMessage through the field on an invalid submit", () => {
    emailInput().value = "person@example.com";
    nameInput().value = "Ada";
    // Engine-independent message: setCustomValidity drives validationMessage.
    emailInput().setCustomValidity("Already taken");

    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(errorFor("email").hidden).toBe(false);
    expect(errorFor("email").textContent).toBe("Already taken");
    expect(emailInput().getAttribute("aria-errormessage")).toBe(errorFor("email").id);
  });

  // Speech-order check. form-validation does not own the accessible
  // description (form-field carries the ARIA), so this freezes the integration:
  // the invalid control reads its error and the visual paragraph follows in order.
  // The separately seated `stimeo--announcer` path is covered by form_field.test.ts.
  it("exposes the invalid control and its routed error message in order", async () => {
    emailInput().value = "person@example.com";
    nameInput().value = "Ada";
    emailInput().setCustomValidity("Already taken");
    submit();

    const fieldEl = emailInput().closest(OUTLET) as HTMLElement;
    expect(await captureSpeech({ container: fieldEl, steps: 4 })).toEqual([
      "Email",
      "textbox, Email, person@example.com, Already taken, 1 error message, invalid, required",
      "paragraph",
      "Already taken",
      "end of paragraph",
    ]);
  });

  it("allows submit and dispatches valid when every control is valid", () => {
    emailInput().value = "person@example.com";
    nameInput().value = "Ada";
    const valid: CustomEvent[] = [];
    form().addEventListener("stimeo--form-validation:valid", (e) => valid.push(e as CustomEvent));

    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(valid).toHaveLength(1);
    expect(valid[0]?.detail).toEqual({});
    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("does not move focus on an invalid submit when focusInvalid is false", () => {
    form().setAttribute("data-stimeo--form-validation-focus-invalid-value", "false");
    submit();
    expect(document.activeElement).not.toBe(emailInput());
  });

  it("validates a field on blur once it has been interacted with", () => {
    blur(emailInput());

    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
    // A field the user has not visited yet is left pristine.
    expect(nameInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("does not validate on blur when validateOnBlur is false", () => {
    form().setAttribute("data-stimeo--form-validation-validate-on-blur-value", "false");
    blur(emailInput());
    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("clears a shown error on input as soon as the value becomes valid", () => {
    emailInput().value = "person@example.com";
    emailInput().setCustomValidity("Already taken");
    blur(emailInput());
    expect(errorFor("email").hidden).toBe(false);
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");

    // The consumer resolves the custom error; the field is already touched, so the
    // next input re-validates and clears it.
    emailInput().setCustomValidity("");
    input(emailInput());

    expect(errorFor("email").hidden).toBe(true);
    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("does not eagerly flag a pristine field on input before it is touched", () => {
    // No prior blur → the field is untouched, so input must not validate it.
    input(emailInput());
    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("validates immediately on change (a committed interaction), even untouched", () => {
    // Unlike input, change marks completion — e.g. a <select> choice or a widget
    // writing its mirror — so it validates without a prior blur.
    emailInput().dispatchEvent(new Event("change", { bubbles: true }));
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
  });

  it("re-validates on input a field a change already touched", () => {
    emailInput().dispatchEvent(new Event("change", { bubbles: true }));
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");

    emailInput().value = "person@example.com";
    input(emailInput());

    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("re-validates on input a field an invalid submit touched", () => {
    submit();
    expect(nameInput().getAttribute("aria-invalid")).toBe("true");

    nameInput().value = "Ada";
    input(nameInput());

    expect(nameInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("keeps later submit listeners from running on an invalid submit", () => {
    const later = vi.fn();
    form().addEventListener("submit", later);

    submit();
    expect(later).not.toHaveBeenCalled();

    emailInput().value = "person@example.com";
    nameInput().value = "Ada";
    submit();
    expect(later).toHaveBeenCalledTimes(1);
  });

  it("reports a cleared field once and stays silent on later valid input", () => {
    const field = emailInput().closest(OUTLET) as HTMLElement;
    const reports: boolean[] = [];
    field.addEventListener("stimeo--form-field:validate", (event) => {
      reports.push((event as CustomEvent<{ valid: boolean }>).detail.valid);
    });
    blur(emailInput());

    emailInput().value = "person@example.com";
    input(emailInput());
    input(emailInput());

    expect(reports).toEqual([false, true]);
  });

  it("does not validate on change when validateOnChange is false", () => {
    form().setAttribute("data-stimeo--form-validation-validate-on-change-value", "false");
    emailInput().dispatchEvent(new Event("change", { bubbles: true }));
    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("ignores events from every form element barred from constraint validation", () => {
    const button = form().querySelector("button[type='submit']") as HTMLButtonElement;
    const hidden = document.createElement("input");
    hidden.type = "hidden";
    const disabled = document.createElement("input");
    disabled.disabled = true;
    const readonly = document.createElement("input");
    readonly.readOnly = true;
    form().append(hidden, disabled, readonly);

    for (const element of [button, hidden, disabled, readonly]) {
      element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
    expect(nameInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("keeps focus still during field validation even when form-field focusOnError is true", () => {
    const field = emailInput().closest(OUTLET) as HTMLElement;
    const button = form().querySelector("button[type='submit']") as HTMLButtonElement;
    field.setAttribute("data-stimeo--form-field-focus-on-error-value", "true");
    button.focus();

    emailInput().dispatchEvent(new Event("change", { bubbles: true }));

    expect(document.activeElement).toBe(button);
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
  });

  it("does not report an unchanged invalid message again on every input", () => {
    const field = emailInput().closest(OUTLET) as HTMLElement;
    const reports: CustomEvent[] = [];
    field.addEventListener("stimeo--form-field:validate", (event) =>
      reports.push(event as CustomEvent),
    );

    blur(emailInput());
    input(emailInput());

    expect(reports).toHaveLength(1);
  });

  it("does not re-validate on input when revalidateOnInput is false", () => {
    form().setAttribute("data-stimeo--form-validation-revalidate-on-input-value", "false");
    blur(emailInput()); // touched + invalid (empty, required)
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");

    emailInput().value = "person@example.com";
    input(emailInput());
    // revalidateOnInput is off, so the now-valid value is not re-checked.
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");
  });

  it("validates every control when validate() is called directly", () => {
    const controller = application.getControllerForElementAndIdentifier(
      form(),
      "stimeo--form-validation",
    ) as FormValidationController;

    expect(controller.validate()).toBe(false);
    expect(emailInput().getAttribute("aria-invalid")).toBe("true");

    emailInput().value = "person@example.com";
    nameInput().value = "Ada";
    expect(controller.validate()).toBe(true);
    expect(emailInput().getAttribute("aria-invalid")).toBe("false");
  });

  it("has no machine-detectable a11y violations in pristine and invalid states", async () => {
    await expectNoA11yViolations(form());
    submit();
    await expectNoA11yViolations(form());
  });
});

/**
 * Every validatable control inside one form-field is one atomic validation unit.
 * A valid sibling must not clear an invalid sibling's result, and interaction
 * state belongs to the field rather than whichever child emitted the event.
 */
describe("FormValidationController with multiple controls in one field", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div id="compound-field" data-controller="stimeo--form-field">
          <div role="group" aria-label="Compound value"
               data-stimeo--form-field-target="control">
            <input id="compound-first" required
                   data-stimeo--form-validation-message-value-missing="First is required" />
            <input id="compound-second" value="ready" />
          </div>
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <button type="submit">Save</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const form = () => document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
  const field = () => document.querySelector<HTMLElement>("#compound-field") as HTMLElement;
  const first = () =>
    document.querySelector<HTMLInputElement>("#compound-first") as HTMLInputElement;
  const second = () =>
    document.querySelector<HTMLInputElement>("#compound-second") as HTMLInputElement;
  const error = () =>
    field().querySelector<HTMLElement>("[data-stimeo--form-field-target='error']") as HTMLElement;

  it("keeps the field invalid when an earlier sibling is invalid and a later one is valid", () => {
    const invalidEvents: CustomEvent[] = [];
    form().addEventListener("stimeo--form-validation:invalid", (event) =>
      invalidEvents.push(event as CustomEvent),
    );
    const event = new Event("submit", { bubbles: true, cancelable: true });

    form().dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(field().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
    expect(error().textContent).toBe("First is required");
    expect(invalidEvents[0]?.detail.invalid as HTMLElement[]).toEqual([first()]);
  });

  it("revalidates the whole touched field when a sibling emits input", () => {
    first().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(field().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);

    first().value = "now valid";
    second().dispatchEvent(new Event("input", { bubbles: true }));

    expect(field().hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
    expect(error().hidden).toBe(true);
  });
});

/**
 * Field lookup is intentionally linear in controls plus DOM depth. Counting
 * `contains()` calls pins that property: a field-by-control nested scan would
 * perform one call per field/control pair and blow this bound decisively.
 */
describe("FormValidationController field lookup complexity", () => {
  let application: Application;
  const fieldCount = 40;

  beforeEach(async () => {
    const fields = Array.from(
      { length: fieldCount },
      (_, index) => `
        <div data-controller="stimeo--form-field">
          <input id="perf-${index}" required data-stimeo--form-field-target="control" />
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>`,
    ).join("");
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        ${fields}
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("does not scan every field for every control", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const controller = application.getControllerForElementAndIdentifier(
      form,
      "stimeo--form-validation",
    ) as FormValidationController;
    const originalContains = Element.prototype.contains;
    let containsCalls = 0;
    Element.prototype.contains = function contains(node: Node | null): boolean {
      containsCalls += 1;
      return originalContains.call(this, node);
    };

    try {
      expect(controller.validate()).toBe(false);
    } finally {
      Element.prototype.contains = originalContains;
    }

    expect(containsCalls).toBeLessThan(fieldCount * 4);
  });
});

/**
 * Native form ownership is not the same as DOM containment: `form="id"`
 * controls can live elsewhere, multiple orchestrators can share one document,
 * and Turbo can insert controls after connection. Delegation filters on the
 * live `control.form` relation and rebuilds grouping for every operation.
 */
describe("FormValidationController form ownership and live controls", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form id="account-form" data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div id="account-field" data-controller="stimeo--form-field">
          <input id="account-name" required data-stimeo--form-field-target="control" />
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <button type="submit">Save account</button>
      </form>
      <form id="profile-form" data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div id="profile-field" data-controller="stimeo--form-field">
          <input id="profile-name" required data-stimeo--form-field-target="control" />
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <button type="submit">Save profile</button>
      </form>
      <div id="external-field" data-controller="stimeo--form-field">
        <label for="external-code">External account code</label>
        <input id="external-code" form="account-form" required
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const accountForm = () =>
    document.querySelector<HTMLFormElement>("#account-form") as HTMLFormElement;
  const profileForm = () =>
    document.querySelector<HTMLFormElement>("#profile-form") as HTMLFormElement;
  const field = (id: string) => document.querySelector<HTMLElement>(id) as HTMLElement;

  it("validates an external associated control and ignores it in the other form", () => {
    const external = document.querySelector<HTMLInputElement>("#external-code") as HTMLInputElement;

    external.dispatchEvent(new Event("change", { bubbles: true }));

    expect(field("#external-field").hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
    expect(field("#account-field").hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
    expect(field("#profile-field").hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
  });

  it("keeps submit validation isolated between two forms", () => {
    const event = new Event("submit", { bubbles: true, cancelable: true });

    profileForm().dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(field("#profile-field").hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
    expect(field("#account-field").hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
    expect(field("#external-field").hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
  });

  it("discovers a control and field added after the controller connected", async () => {
    const dynamicField = document.createElement("div");
    dynamicField.id = "dynamic-field";
    dynamicField.setAttribute("data-controller", "stimeo--form-field");
    dynamicField.innerHTML = `
      <input id="dynamic-code" required data-stimeo--form-field-target="control" />
      <p hidden data-stimeo--form-field-target="error"></p>`;
    accountForm().appendChild(dynamicField);
    await tick();
    await tick();

    const dynamic = document.querySelector<HTMLInputElement>("#dynamic-code") as HTMLInputElement;
    dynamic.dispatchEvent(new Event("change", { bubbles: true }));

    expect(dynamicField.hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
  });
});

/**
 * A radio group validates through native group semantics: a required group is
 * invalid until a choice is made. The group's accessible container
 * (`role="radiogroup"`) is the form-field `control`, so the invalid state lands
 * on the group, and the group collapses to a single entry in the invalid list.
 */
describe("FormValidationController with a radio group", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div data-controller="stimeo--form-field">
          <div role="radiogroup" aria-labelledby="plan-label"
               data-stimeo--form-field-target="control">
            <span id="plan-label">Plan</span>
            <label><input id="plan-free" type="radio" name="plan" required /> Free</label>
            <label><input id="plan-pro" type="radio" name="plan" /> Pro</label>
          </div>
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <button type="submit">Save</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const form = () => document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
  const group = () => document.querySelector<HTMLElement>("[role='radiogroup']") as HTMLElement;
  const free = () => document.querySelector<HTMLInputElement>("#plan-free") as HTMLInputElement;
  const pro = () => document.querySelector<HTMLInputElement>("#plan-pro") as HTMLInputElement;
  const submit = () => {
    const event = new Event("submit", { bubbles: true, cancelable: true });
    form().dispatchEvent(event);
    return event;
  };

  it("blocks submit, marks the group invalid, and focuses the first radio", () => {
    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    // aria-invalid lands on the radiogroup container (the form-field control).
    expect(group().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(free());
  });

  it("submits once the required choice is made", () => {
    free().checked = true;
    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(group().getAttribute("aria-invalid")).toBe("false");
  });

  it("skips blur validation while focus stays within the same field", () => {
    // Moving between radios of the same group is not leaving the field, so the
    // relatedTarget guard must defer validation (no premature invalid state).
    free().dispatchEvent(new FocusEvent("focusout", { relatedTarget: pro(), bubbles: true }));
    expect(group().getAttribute("aria-invalid")).toBe("false");
  });

  it("skips blur validation when focus moves to a non-control inside the field", () => {
    const help = document.createElement("button");
    help.type = "button";
    group().appendChild(help);

    free().dispatchEvent(new FocusEvent("focusout", { relatedTarget: help, bubbles: true }));

    expect(group().getAttribute("aria-invalid")).toBe("false");
  });

  it("validates on blur once focus leaves the field", () => {
    const outside = form().querySelector("button[type='submit']") as HTMLElement;
    free().dispatchEvent(new FocusEvent("focusout", { relatedTarget: outside, bubbles: true }));
    expect(group().getAttribute("aria-invalid")).toBe("true");
  });

  it("collapses the group to a single entry in the invalid list", () => {
    // Force every radio invalid (engine-independent) to prove the de-duplication:
    // without it the list would carry one entry per radio.
    free().setCustomValidity("Pick a plan");
    pro().setCustomValidity("Pick a plan");
    const events: CustomEvent[] = [];
    form().addEventListener("stimeo--form-validation:invalid", (e) =>
      events.push(e as CustomEvent),
    );

    submit();

    const invalid = events[0]?.detail.invalid as HTMLElement[];
    expect(invalid).toHaveLength(1);
    expect(invalid[0]).toBe(free());
  });
});

/**
 * End-to-end: a rich widget (listbox) joins validation through a **validatable
 * mirror** — `<input type="text" hidden required>` instead of `type="hidden"`.
 * Native `required` governs the committed value with no extra JavaScript, focus
 * for the invalid mirror is delegated to the field's visible control target
 * (the listbox trigger), and the widget's native `change` dispatch re-validates
 * the moment a choice is made.
 */
describe("FormValidationController with a listbox via a validatable mirror", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div data-controller="stimeo--form-field stimeo--listbox">
          <span id="lb-label">Plan</span>
          <button type="button" id="lb-trigger" role="combobox" aria-haspopup="listbox"
                  aria-expanded="false" aria-controls="lb-list"
                  aria-labelledby="lb-label lb-value"
                  data-stimeo--listbox-target="trigger"
                  data-stimeo--form-field-target="control"
                  data-action="click->stimeo--listbox#toggle
                               keydown->stimeo--listbox#onTriggerKeydown">
            <span id="lb-value" data-stimeo--listbox-target="value">Choose…</span>
          </button>
          <ul id="lb-list" role="listbox" aria-label="Plans" hidden
              data-stimeo--listbox-target="list">
            <li id="opt-free" role="option" aria-selected="false" data-value="free"
                data-stimeo--listbox-target="option"
                data-action="click->stimeo--listbox#select">Free</li>
          </ul>
          <input type="text" hidden required name="plan"
                 data-stimeo--listbox-target="field" />
          <p hidden data-stimeo--form-field-target="error"></p>
        </div>
        <button type="submit">Save</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    application.register("stimeo--listbox", ListboxController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const form = () => document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
  const trigger = () =>
    document.querySelector<HTMLButtonElement>("#lb-trigger") as HTMLButtonElement;
  const mirror = () =>
    document.querySelector<HTMLInputElement>("input[name='plan']") as HTMLInputElement;
  const submit = () => {
    const event = new Event("submit", { bubbles: true, cancelable: true });
    form().dispatchEvent(event);
    return event;
  };

  it("the mirror participates in constraint validation (hidden attribute, not type)", () => {
    expect(mirror().willValidate).toBe(true);
    expect(mirror().checkValidity()).toBe(false);
  });

  it("blocks submit on an empty mirror and delegates focus to the visible trigger", () => {
    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    // The invalid state lands on the visible control (form_field wiring, reused).
    expect(trigger().getAttribute("aria-invalid")).toBe("true");
    // The mirror cannot take focus — the field's control target does instead.
    expect(document.activeElement).toBe(trigger());
  });

  it("delegates focus to the trigger whose target attribute is away for the submit", () => {
    withoutAttribute(trigger(), "data-stimeo--form-field-target", () => void submit());

    expect(trigger().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(trigger());
  });

  it("re-validates the moment an option is picked and then submits", () => {
    submit();
    expect(trigger().getAttribute("aria-invalid")).toBe("true");

    // Picking an option writes the mirror and fires its native change.
    (document.querySelector("#opt-free") as HTMLElement).click();

    expect(mirror().value).toBe("free");
    expect(trigger().getAttribute("aria-invalid")).toBe("false");
    expect(submit().defaultPrevented).toBe(false);
  });
});

/**
 * When the field's control target is itself not focusable (e.g. a group
 * container of roving-tabindex members), invalid-mirror focus falls back to the
 * first focusable descendant.
 */
describe("FormValidationController mirror focus fallback", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div data-controller="stimeo--form-field">
          <div role="radiogroup" aria-label="Size" data-stimeo--form-field-target="control">
            <input id="size-mirror" type="text" hidden required name="size-value" />
            <fieldset disabled><button id="blocked" type="button">Blocked</button></fieldset>
            <div id="first-member" role="radio" aria-checked="false" tabindex="0">S</div>
            <div role="radio" aria-checked="false" tabindex="-1">M</div>
          </div>
        </div>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("focuses the first focusable member inside a non-focusable control target", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const event = new Event("submit", { bubbles: true, cancelable: true });

    form.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(document.querySelector("#size-mirror"));
    expect(document.activeElement).toBe(document.querySelector("#first-member"));
  });
});

/**
 * Native radios sharing a name but not wrapped in a `stimeo--form-field` are
 * grouped by the `radio:<name>` key (the field-less branch of the grouping), so
 * the group still collapses to a single invalid entry.
 */
describe("FormValidationController with an unwired native radio group", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <fieldset>
          <legend>Size</legend>
          <label><input id="size-s" type="radio" name="size" required /> S</label>
          <label><input id="size-m" type="radio" name="size" required /> M</label>
        </fieldset>
        <button type="submit">Go</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("collapses the unwired group to one invalid entry and focuses the first", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const first = document.querySelector<HTMLInputElement>("#size-s") as HTMLInputElement;
    const events: CustomEvent[] = [];
    form.addEventListener("stimeo--form-validation:invalid", (e) => events.push(e as CustomEvent));

    const event = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    const invalid = events[0]?.detail.invalid as HTMLElement[];
    expect(invalid).toHaveLength(1);
    expect(invalid[0]).toBe(first);
    expect(document.activeElement).toBe(first);
  });

  it("does not validate while focus moves within the field-less radio group", () => {
    const first = document.querySelector<HTMLInputElement>("#size-s") as HTMLInputElement;
    const second = document.querySelector<HTMLInputElement>("#size-m") as HTMLInputElement;
    let invalidEvents = 0;
    first.addEventListener("invalid", () => {
      invalidEvents += 1;
    });
    second.addEventListener("invalid", () => {
      invalidEvents += 1;
    });

    first.dispatchEvent(new FocusEvent("focusout", { relatedTarget: second, bubbles: true }));

    expect(invalidEvents).toBe(0);
  });

  it("revalidates a touched field-less radio group on input", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const first = document.querySelector<HTMLInputElement>("#size-s") as HTMLInputElement;
    const outside = form.querySelector<HTMLButtonElement>("button") as HTMLButtonElement;
    let invalidEvents = 0;
    first.addEventListener("invalid", () => {
      invalidEvents += 1;
    });
    first.dispatchEvent(new FocusEvent("focusout", { relatedTarget: outside, bubbles: true }));
    invalidEvents = 0;

    first.dispatchEvent(new Event("input", { bubbles: true }));

    expect(invalidEvents).toBeGreaterThan(0);
  });

  it("keeps a field-less radio group touched across a reconnect of the same instance", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const first = document.querySelector<HTMLInputElement>("#size-s") as HTMLInputElement;
    const outside = form.querySelector<HTMLButtonElement>("button") as HTMLButtonElement;
    const controller = application.getControllerForElementAndIdentifier(
      form,
      "stimeo--form-validation",
    ) as FormValidationController;
    let invalidEvents = 0;
    first.addEventListener("invalid", () => {
      invalidEvents += 1;
    });
    first.dispatchEvent(new FocusEvent("focusout", { relatedTarget: outside, bubbles: true }));
    controller.disconnect();
    controller.connect();
    invalidEvents = 0;

    first.dispatchEvent(new Event("input", { bubbles: true }));

    expect(invalidEvents).toBeGreaterThan(0);
  });
});

/**
 * A field whose only validatable control is a hidden mirror with no `control`
 * target still blocks submit, and the missing control target resolves focus to
 * `null` (no crash, focus is not moved to the invisible mirror).
 */
describe("FormValidationController with a mirror field lacking a control target", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <div data-controller="stimeo--form-field">
          <input type="text" hidden required name="token" />
        </div>
        <button type="submit">Go</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("blocks submit without crashing or focusing the hidden mirror", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const mirror = document.querySelector<HTMLInputElement>(
      "input[name='token']",
    ) as HTMLInputElement;
    const event = new Event("submit", { bubbles: true, cancelable: true });

    form.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(mirror);
  });
});

/**
 * A control with no owning `stimeo--form-field` outlet must still gate the form:
 * it blocks submit and can receive focus, but renders no message.
 */
describe("FormValidationController with an unwired control", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        <label for="token">Token</label>
        <input id="token" name="token" required />
        <button type="submit">Go</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("blocks submit and focuses the unwired invalid control", () => {
    const form = document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
    const token = document.querySelector<HTMLInputElement>("#token") as HTMLInputElement;
    const event = new Event("submit", { bubbles: true, cancelable: true });

    form.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(token);
  });
});

/**
 * Declarative, zero-JS message control and custom rules: per-constraint
 * message overrides authored on the control, a generic fallback override, and the
 * built-in `disallow="whitespace"` rule. These let a field exceed native
 * validation — controlled wording + a rule past the native set — with no consumer
 * JavaScript, and give a message where the engine's native one is empty or generic.
 */
describe("FormValidationController declarative messages and custom rules", () => {
  let application: Application;

  const mountForm = async (inner: string) => {
    document.body.innerHTML = `
      <form data-controller="stimeo--form-validation"
            data-stimeo--form-validation-stimeo--form-field-outlet="${OUTLET}">
        ${inner}
        <button type="submit">Save</button>
      </form>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    application.register("stimeo--form-validation", FormValidationController);
    await tick();
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const form = () => document.querySelector<HTMLFormElement>("form") as HTMLFormElement;
  const errorText = () =>
    document.querySelector<HTMLElement>("[data-stimeo--form-field-target='error']")?.textContent;
  const submit = () => {
    const event = new Event("submit", { bubbles: true, cancelable: true });
    form().dispatchEvent(event);
    return event;
  };

  it("shows a per-constraint override message instead of the native one", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body" required
               data-stimeo--form-validation-message-value-missing="本文を入力してください"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);

    const event = submit(); // empty required field -> valueMissing

    expect(event.defaultPrevented).toBe(true);
    // The override renders in place of happy-dom's generic native validationMessage.
    expect(errorText()).toBe("本文を入力してください");
  });

  it("falls back to a generic message override for any failing constraint", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body" required
               data-stimeo--form-validation-message="必須項目です"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);

    submit();

    expect(errorText()).toBe("必須項目です");
  });

  it("prefers a per-constraint override over the generic one", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body" required
               data-stimeo--form-validation-message="generic"
               data-stimeo--form-validation-message-value-missing="specific"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);

    submit();

    expect(errorText()).toBe("specific");
  });

  it("still falls back to the native validationMessage when no override is given", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body" required data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    // setCustomValidity makes the native message engine-independent in happy-dom.
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "x";
    body.setCustomValidity("native text");

    submit();

    expect(errorText()).toBe("native text");
  });

  it("prefers a consumer custom error over a simultaneous native-constraint override", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body" required
               data-stimeo--form-validation-message-value-missing="Native constraint text"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.setCustomValidity("Consumer custom text");

    submit();

    expect(errorText()).toBe("Consumer custom text");
  });

  it("blocks a whitespace-only value via disallow='whitespace'", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-validation-message-whitespace="空白だけは不可です"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "　　"; // full-width spaces: passes required/minlength, blank after trim

    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(body.getAttribute("aria-invalid")).toBe("true");
    expect(errorText()).toBe("空白だけは不可です");
  });

  it("clears a previously-set whitespace custom error once the value is real", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;

    body.value = "   ";
    expect(submit().defaultPrevented).toBe(true);

    body.value = "real content";
    const event = submit();
    expect(event.defaultPrevented).toBe(false); // custom error cleared -> valid
    expect(body.checkValidity()).toBe(true);
  });

  it("prefers the per-constraint override over the generic one for a whitespace error", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-validation-message="generic"
               data-stimeo--form-validation-message-whitespace="空白だけは不可です"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "　　";

    submit();

    expect(errorText()).toBe("空白だけは不可です"); // per-constraint wins over generic
  });

  it("does not clobber a consumer's setCustomValidity when its own rule passes", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    // A real (non-whitespace) value: our rule passes, but the consumer marks it
    // invalid out-of-band. We must not clear their custom error.
    body.value = "taken";
    body.setCustomValidity("Already taken");

    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(errorText()).toBe("Already taken");
  });

  it("does not reclaim the custom-validity slot after a consumer replaces its owned error", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   ";
    submit(); // The controller writes and records its whitespace error.

    body.setCustomValidity("Consumer still rejects this value");
    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(body.validationMessage).toBe("Consumer still rejects this value");
    expect(errorText()).toBe("Consumer still rejects this value");
  });

  it("does not clear a consumer replacement when the declarative rule later passes", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   ";
    submit();

    body.value = "real content";
    body.setCustomValidity("Consumer rejects the real value");
    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(body.validationMessage).toBe("Consumer rejects the real value");
    expect(errorText()).toBe("Consumer rejects the real value");
  });

  it("releases a surviving controller-owned custom error on disconnect", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   ";
    submit();
    expect(body.validity.customError).toBe(true);

    form().remove();
    await tick();

    expect(body.validity.customError).toBe(false);
  });

  it("preserves a consumer replacement when disconnecting", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   ";
    submit();
    body.setCustomValidity("Consumer owns this now");

    form().remove();
    await tick();

    expect(body.validationMessage).toBe("Consumer owns this now");
    expect(body.validity.customError).toBe(true);
  });

  it("does not treat a consumer error as its own once its rule has passed", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-validation-message-whitespace="Enter a real value"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   ";
    submit();
    body.value = "real content";
    expect(submit().defaultPrevented).toBe(false);

    body.setCustomValidity("Enter a real value");
    const event = submit();

    expect(event.defaultPrevented).toBe(true);
    expect(body.validationMessage).toBe("Enter a real value");
  });

  it("does not treat a consumer error as its own after reconnecting", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-validation-message-whitespace="Enter a real value"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    const controller = application.getControllerForElementAndIdentifier(
      form(),
      "stimeo--form-validation",
    ) as FormValidationController;
    body.value = "   ";
    expect(controller.validate()).toBe(false);
    controller.disconnect();
    controller.connect();

    body.value = "real content";
    body.setCustomValidity("Enter a real value");

    expect(controller.validate()).toBe(false);
    expect(body.validationMessage).toBe("Enter a real value");
  });

  it("treats blank authored messages as absent and falls through", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="whitespace"
               data-stimeo--form-validation-message-whitespace="   "
               data-stimeo--form-validation-message="Generic fallback"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   ";

    submit();

    expect(errorText()).toBe("Generic fallback");
  });

  it("ignores an unknown disallow value (no custom validity written)", async () => {
    await mountForm(`
      <div data-controller="stimeo--form-field">
        <input id="body" name="body"
               data-stimeo--form-validation-disallow="bogus"
               data-stimeo--form-field-target="control" />
        <p hidden data-stimeo--form-field-target="error"></p>
      </div>`);
    const body = document.querySelector<HTMLInputElement>("#body") as HTMLInputElement;
    body.value = "   "; // whitespace-only, but the rule is unknown -> not enforced

    const event = submit();

    expect(event.defaultPrevented).toBe(false);
    expect(body.checkValidity()).toBe(true);
  });
});
