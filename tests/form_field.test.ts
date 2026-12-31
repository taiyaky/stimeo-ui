import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormFieldController } from "../src/controllers/form_field_controller";
import { AttributeLease } from "../src/utils/attribute_lease";
import { expectNoA11yViolations } from "./helpers/a11y";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link FormFieldController}: the accessible association
 * substrate — `aria-describedby` composition, `aria-invalid`/`aria-errormessage`
 * toggling, the server-rendered-error reflection, and the `validate` event.
 */
describe("FormFieldController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--form-field">
        <label for="email">Email</label>
        <input id="email" type="email" aria-invalid="false"
               data-stimeo--form-field-target="control" />
        <p data-stimeo--form-field-target="description">We'll send a confirmation.</p>
        <p hidden data-stimeo--form-field-target="error"></p>
        <button type="button"
                data-stimeo--form-field-message-param="Email is required"
                data-action="stimeo--form-field#setError">Fail</button>
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--form-field']") as HTMLElement;
  const control = () => document.querySelector<HTMLInputElement>("#email") as HTMLInputElement;
  const description = () =>
    document.querySelector<HTMLElement>(
      "[data-stimeo--form-field-target='description']",
    ) as HTMLElement;
  const error = () =>
    document.querySelector<HTMLElement>("[data-stimeo--form-field-target='error']") as HTMLElement;
  const failButton = () => document.querySelector<HTMLButtonElement>("button") as HTMLButtonElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--form-field",
    ) as FormFieldController;

  it("announces the control name, description, and invalid state in order", async () => {
    // The description is wired via aria-describedby and the error via
    // aria-errormessage + aria-invalid; the simulated announcement captures both
    // the composed description text and the invalid state in the virtual reader.
    const before = await captureSpeech({ container: control(), steps: 0 });
    expect(before).toEqual(["textbox, Email, We'll send a confirmation., not invalid"]);

    failButton().click();
    const after = await captureSpeech({ container: control(), steps: 0 });
    expect(after).toEqual([
      "textbox, Email, We'll send a confirmation. Email is required, invalid",
    ]);
  });

  it("links the description into aria-describedby and starts valid", () => {
    expect(description().id).toBeTruthy();
    expect(control().getAttribute("aria-describedby")).toBe(description().id);
    expect(control().getAttribute("aria-invalid")).toBe("false");
    expect(control().hasAttribute("aria-errormessage")).toBe(false);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
  });

  it("shows an error and wires invalid state via an action param", () => {
    failButton().click();

    expect(error().hidden).toBe(false);
    expect(error().textContent).toBe("Email is required");
    expect(control().getAttribute("aria-invalid")).toBe("true");
    expect(control().getAttribute("aria-errormessage")).toBe(error().id);
    // The error id is also in describedby for AT that ignore aria-errormessage.
    expect(control().getAttribute("aria-describedby")?.split(" ")).toContain(error().id);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
  });

  it("dispatches validate with the message on setError and clearError", () => {
    const events: Array<{ valid: boolean; message: string }> = [];
    root().addEventListener("stimeo--form-field:validate", (event) => {
      events.push((event as CustomEvent).detail);
    });

    controller().setError("Bad value");
    controller().clearError();

    expect(events).toEqual([
      { valid: false, message: "Bad value" },
      { valid: true, message: "" },
    ]);
  });

  it("re-shows an existing message when setError receives no resolvable message", () => {
    error().textContent = "Already invalid";
    error().hidden = true;

    controller().setError();

    expect(error().hidden).toBe(false);
    expect(error().textContent).toBe("Already invalid");
    expect(error().textContent).not.toContain("undefined");
    expect(control().getAttribute("aria-invalid")).toBe("true");
  });

  it("composes multiple descriptions in DOM order", async () => {
    const second = document.createElement("p");
    second.id = "second-description";
    second.textContent = "A second hint.";
    second.setAttribute("data-stimeo--form-field-target", "description");
    description().after(second);

    await tick();

    expect(control().getAttribute("aria-describedby")?.split(" ")).toEqual([
      description().id,
      "second-description",
    ]);
  });

  it("assigns an id to a description inserted without one and links it", async () => {
    const late = document.createElement("p");
    late.textContent = "A late hint.";
    late.setAttribute("data-stimeo--form-field-target", "description");
    description().after(late);

    controller().descriptionTargetConnected();
    await tick();

    expect(late.id).not.toBe("");
    expect(control().getAttribute("aria-describedby")?.split(" ")).toEqual([
      description().id,
      late.id,
    ]);
  });

  it("unlinks a description removed at runtime", async () => {
    description().remove();

    controller().descriptionTargetDisconnected();
    await tick();

    expect(control().hasAttribute("aria-describedby")).toBe(false);
  });

  it("reflects a shown error inserted at runtime", async () => {
    const late = document.createElement("p");
    late.textContent = "Server error";
    late.setAttribute("data-stimeo--form-field-target", "error");
    root().append(late);

    controller().errorTargetConnected(late);
    await tick();

    expect(control().getAttribute("aria-invalid")).toBe("true");
    expect(control().getAttribute("aria-errormessage")).toBe(late.id);
  });

  it("announces each explicit non-empty error exactly once and keeps other passes silent", async () => {
    const announcements: Array<{ message: string; assertive: boolean }> = [];
    const onAnnounce = (event: Event) => {
      announcements.push((event as CustomEvent).detail);
    };
    window.addEventListener("stimeo--announcer:announce", onAnnounce);

    try {
      // A server/Turbo reconciliation changes state, but it is not an explicit
      // validation action and must not synthesize speech.
      error().textContent = "Server error";
      error().hidden = false;
      await tick();
      expect(announcements).toEqual([]);

      controller().setError("Action error");
      expect(announcements).toEqual([{ message: "Action error", assertive: true }]);

      // The observer sees the DOM writes from setError in a later microtask. It
      // may reconcile, but must not announce the same error again.
      await tick();
      expect(announcements).toHaveLength(1);

      controller().clearError();
      expect(announcements).toHaveLength(1);
      controller().setError("");
      expect(announcements).toHaveLength(1);
    } finally {
      window.removeEventListener("stimeo--announcer:announce", onAnnounce);
    }
  });

  it("clears error wiring when a visible error's text is emptied", async () => {
    // First reveal an error and establish invalid state, then clear only its text.
    error().textContent = "Server error";
    error().hidden = false;
    await tick();
    expect(control().getAttribute("aria-invalid")).toBe("true");
    expect(control().getAttribute("aria-errormessage")).toBe(error().id);

    error().textContent = "";
    await tick();
    expect(control().getAttribute("aria-invalid")).toBe("false");
    expect(control().hasAttribute("aria-errormessage")).toBe(false);
  });

  it("clears the error and restores valid state", () => {
    controller().setError("Oops");
    controller().clearError();

    expect(error().hidden).toBe(true);
    expect(error().textContent).toBe("");
    expect(control().getAttribute("aria-invalid")).toBe("false");
    expect(control().hasAttribute("aria-errormessage")).toBe(false);
    expect(control().getAttribute("aria-describedby")).toBe(description().id);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
  });

  it("focuses the control on error only when focusOnError is set", () => {
    controller().setError("nope");
    expect(document.activeElement).not.toBe(control());

    root().setAttribute("data-stimeo--form-field-focus-on-error-value", "true");
    controller().setError("again");
    expect(document.activeElement).toBe(control());
  });

  it("allows a programmatic call to override focusOnError in either direction", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);

    controller().setError("focus now", { focus: true });
    expect(document.activeElement).toBe(control());

    root().setAttribute("data-stimeo--form-field-focus-on-error-value", "true");
    outside.focus();
    controller().setError("stay still", { focus: false });
    expect(document.activeElement).toBe(outside);
  });

  it("has no machine-detectable a11y violations in valid and error states", async () => {
    await expectNoA11yViolations(root());
    controller().setError("Email is required");
    await expectNoA11yViolations(root());
  });
});

/** Dynamic targets and retained morphs must converge on one owned ARIA graph. */
describe("FormFieldController dynamic reconciliation", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div id="destination"></div>
      <div id="dynamic-field" data-controller="stimeo--form-field">
        <label for="dynamic-email">Email</label>
        <input id="dynamic-email" type="email"
               aria-describedby="external-hint external-hint"
               aria-invalid="spelling"
               aria-errormessage="legacy-error"
               data-stimeo--form-field-target="control" />
        <span id="external-hint">External.</span>
        <p id="description-a" data-stimeo--form-field-target="description">First hint.</p>
        <p id="error-a" hidden data-stimeo--form-field-target="error"><span></span></p>
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () => document.querySelector<HTMLElement>("#dynamic-field") as HTMLElement;
  const control = (): HTMLInputElement | null =>
    root().querySelector<HTMLInputElement>("[data-stimeo--form-field-target~='control']");
  const description = () => document.querySelector<HTMLElement>("#description-a") as HTMLElement;
  const error = () =>
    root().querySelector<HTMLElement>("[data-stimeo--form-field-target~='error']") as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--form-field",
    ) as FormFieldController;

  it("deduplicates authored tokens and reconciles retained ids, visibility, and error text", async () => {
    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "description-a",
    ]);

    description().id = "description-b";
    const nested = error().querySelector("span") as HTMLSpanElement;
    nested.textContent = "Server says no.";
    error().hidden = false;
    await tick();

    expect(control()?.getAttribute("aria-invalid")).toBe("true");
    expect(control()?.getAttribute("aria-errormessage")).toBe("error-a");
    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "description-b",
      "error-a",
    ]);

    error().id = "error-b";
    await tick();
    expect(control()?.getAttribute("aria-errormessage")).toBe("error-b");
    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "description-b",
      "error-b",
    ]);

    error().hidden = true;
    await tick();
    expect(control()?.getAttribute("aria-invalid")).toBe("false");
    expect(control()?.hasAttribute("aria-errormessage")).toBe(false);
    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "description-b",
    ]);
  });

  it("does not recapture consumer ARIA edits while retaining the same control", async () => {
    control()?.setAttribute("aria-describedby", "late-token");
    error().textContent = "Trigger reconciliation.";
    error().hidden = false;
    await tick();

    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "description-a",
      "error-a",
    ]);
  });

  it("reconciles added and removed associations in their shared DOM order", async () => {
    const earlyError = document.createElement("p");
    earlyError.id = "early-error";
    earlyError.textContent = "First in DOM.";
    earlyError.setAttribute("data-stimeo--form-field-target", "error");

    const middleDescription = document.createElement("p");
    middleDescription.id = "middle-description";
    middleDescription.textContent = "Middle hint.";
    middleDescription.setAttribute("data-stimeo--form-field-target", "description");

    const currentDescription = description();
    currentDescription.before(earlyError, middleDescription);
    await tick();

    expect(control()?.getAttribute("aria-errormessage")).toBe("early-error");
    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "early-error",
      "middle-description",
      "description-a",
    ]);

    earlyError.remove();
    middleDescription.remove();
    await tick();

    expect(control()?.getAttribute("aria-invalid")).toBe("false");
    expect(control()?.hasAttribute("aria-errormessage")).toBe(false);
    expect(control()?.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "external-hint",
      "description-a",
    ]);
  });

  it("restores the old control and captures authored ARIA from its replacement", async () => {
    const previous = control() as HTMLInputElement;
    const replacement = document.createElement("input");
    replacement.id = "replacement-control";
    replacement.setAttribute("aria-describedby", "replacement-hint replacement-hint");
    replacement.setAttribute("aria-invalid", "grammar");
    replacement.setAttribute("aria-errormessage", "replacement-error");
    replacement.setAttribute("data-stimeo--form-field-target", "control");

    previous.replaceWith(replacement);
    await tick();

    expect(previous.getAttribute("aria-describedby")).toBe("external-hint external-hint");
    expect(previous.getAttribute("aria-invalid")).toBe("spelling");
    expect(previous.getAttribute("aria-errormessage")).toBe("legacy-error");
    expect(replacement.getAttribute("aria-describedby")?.split(" ")).toEqual([
      "replacement-hint",
      "description-a",
    ]);
    expect(replacement.getAttribute("aria-invalid")).toBe("false");
    expect(replacement.hasAttribute("aria-errormessage")).toBe(false);

    replacement.removeAttribute("data-stimeo--form-field-target");
    await tick();
    expect(replacement.getAttribute("aria-describedby")).toBe("replacement-hint replacement-hint");
    expect(replacement.getAttribute("aria-invalid")).toBe("grammar");
    expect(replacement.getAttribute("aria-errormessage")).toBe("replacement-error");
  });

  it("keeps an explicit invalid request through error/control replacement and reconnect", async () => {
    controller().setError("Required.");
    error().remove();

    const replacement = document.createElement("input");
    replacement.id = "replacement-control";
    replacement.setAttribute("data-stimeo--form-field-target", "control");
    control()?.replaceWith(replacement);
    await tick();

    expect(replacement.getAttribute("aria-invalid")).toBe("true");
    expect(replacement.hasAttribute("aria-errormessage")).toBe(false);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);

    document.querySelector("#destination")?.append(root());
    await tick();
    expect(replacement.getAttribute("aria-invalid")).toBe("true");
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);

    controller().clearError();
    expect(replacement.getAttribute("aria-invalid")).toBe("false");
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
  });

  it("reconciles an isolated change of the description id", async () => {
    description().id = "description-b";
    await tick();
    expect(control()?.getAttribute("aria-describedby")).toBe("external-hint description-b");
  });

  it("adopts authored descriptions changed while the same control is detached", async () => {
    const field = root();
    const input = control() as HTMLInputElement;
    expect(input.getAttribute("aria-describedby")).toBe("external-hint description-a");
    field.remove();
    await tick();
    expect(input.getAttribute("aria-describedby")).toBe("external-hint description-a");

    input.setAttribute("aria-describedby", "updated-hint");
    input.setAttribute("aria-invalid", "grammar");
    input.setAttribute("aria-errormessage", "updated-error");
    document.body.append(field);
    await tick();
    expect(input.getAttribute("aria-describedby")).toBe("updated-hint description-a");

    field.removeAttribute("data-controller");
    await tick();
    expect(input.getAttribute("aria-describedby")).toBe("updated-hint");
    expect(input.getAttribute("aria-invalid")).toBe("grammar");
    expect(input.getAttribute("aria-errormessage")).toBe("updated-error");
  });

  it("reads the same control's authored description when the field is re-enabled in place", () => {
    const field = controller();
    const input = control();
    if (!input) throw new Error("Expected a control target");
    field.context.disconnect();
    input.setAttribute("aria-describedby", "changed-hint");

    field.context.connect();

    expect(input.getAttribute("aria-describedby")).toBe("changed-hint description-a");
  });

  it("keeps the invalid request but not the message when the error target is exchanged", async () => {
    // Error targets are displays the page owns: an exchanged one shows its own content,
    // and the explicit request survives only as the invalid state.
    const events: string[] = [];
    root().addEventListener("stimeo--form-field:validate", () => events.push("validate"));
    const onAnnounce = () => events.push("announce");
    window.addEventListener("stimeo--announcer:announce", onAnnounce);
    try {
      controller().setError("Required.");
      events.length = 0;
      const exchanged = document.createElement("p");
      exchanged.hidden = true;
      exchanged.setAttribute("data-stimeo--form-field-target", "error");

      error().replaceWith(exchanged);
      await tick();

      expect(exchanged.hidden).toBe(true);
      expect(exchanged.textContent).toBe("");
      expect(control()?.getAttribute("aria-invalid")).toBe("true");
      expect(control()?.hasAttribute("aria-errormessage")).toBe(false);
      expect(control()?.getAttribute("aria-describedby")?.split(" ")).not.toContain(exchanged.id);
      expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
      expect(events).toEqual([]);
    } finally {
      window.removeEventListener("stimeo--announcer:announce", onAnnounce);
    }
  });

  it("returns borrowed control ARIA when the controller disconnects", async () => {
    const input = control() as HTMLInputElement;
    root().removeAttribute("data-controller");
    await tick();

    expect(input.getAttribute("aria-describedby")).toBe("external-hint external-hint");
    expect(input.getAttribute("aria-invalid")).toBe("spelling");
    expect(input.getAttribute("aria-errormessage")).toBe("legacy-error");
  });

  it.each([
    ["target", false],
    ["identifier", false],
    ["target", true],
    ["identifier", true],
  ] as const)(
    "returns the error visibility on %s departure after cache=%s",
    async (kind, cache) => {
      error().setAttribute("hidden", "until-found");
      controller().setError("Required.");
      if (cache) {
        application = await restoreFromCache(application, (restored) =>
          restored.register("stimeo--form-field", FormFieldController),
        );
      }
      const field = root();
      const shown = error();
      expect(shown.hasAttribute("hidden")).toBe(false);
      if (kind === "target") shown.removeAttribute("data-stimeo--form-field-target");
      else field.removeAttribute("data-controller");
      await tick();

      expect(shown.getAttribute("hidden")).toBe("until-found");
      expect(shown.textContent).toBe("Required.");
      expect(field.hasAttribute("data-stimeo--form-field-invalid")).toBe(
        kind === "target" && !cache,
      );
    },
  );

  it("keeps the latest page visibility and returns a newly written hidden attribute", async () => {
    const shown = error();
    shown.removeAttribute("hidden");
    controller().clearError();
    expect(shown.hasAttribute("hidden")).toBe(true);
    shown.setAttribute("hidden", "until-found");
    controller().setError("Required.");
    expect(shown.hasAttribute("hidden")).toBe(false);
    shown.removeAttribute("data-stimeo--form-field-target");
    await tick();
    expect(shown.getAttribute("hidden")).toBe("until-found");
  });

  it.each([false, true])("returns an error unmarked while detached, cached=%s", async (cached) => {
    controller().setError("Required.");
    if (cached) {
      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--form-field", FormFieldController),
      );
    }
    const field = root();
    const input = control();
    if (!input) throw new Error("Missing control");
    const shown = error();
    const associated = input.getAttribute("aria-describedby");
    field.append(shown);
    await tick();
    expect(shown.hasAttribute("hidden")).toBe(false);
    expect(input.getAttribute("aria-errormessage")).toBe(shown.id);

    field.remove();
    await tick();
    expect(shown.hasAttribute("hidden")).toBe(false);
    expect(input.getAttribute("aria-describedby")).toBe(associated);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-errormessage")).toBe(shown.id);
    shown.removeAttribute("data-stimeo--form-field-target");
    document.body.append(field);
    await tick();

    expect(shown.hasAttribute("hidden")).toBe(true);
    expect(input.getAttribute("aria-errormessage")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe(String(!cached));
  });

  it("returns the visibility of an error acquired and unmarked before target callbacks", async () => {
    const shown = document.createElement("p");
    shown.hidden = true;
    shown.textContent = "Temporary error.";
    shown.setAttribute("data-stimeo--form-field-target", "error");
    root().append(shown);
    controller().setError();
    expect(shown.hidden).toBe(false);

    shown.removeAttribute("data-stimeo--form-field-target");
    await tick();
    expect(shown.hidden).toBe(true);
    expect(shown.textContent).toBe("Temporary error.");
  });

  it("forgets an error once its attributes have been returned", async () => {
    const shown = error();
    controller().setError("Required.");
    shown.removeAttribute("data-stimeo--form-field-target");
    await tick();

    const returnAttribute = vi.spyOn(AttributeLease.prototype, "return");
    try {
      description().id = "renamed-description";
      await tick();
      expect(returnAttribute).not.toHaveBeenCalledWith(shown);
    } finally {
      returnAttribute.mockRestore();
    }
  });

  it("keeps the control's error ARIA through turbo:before-cache, which also fires on a page that stays", () => {
    controller().setError("Required.");
    const input = control() as HTMLInputElement;
    const written = ["aria-describedby", "aria-invalid", "aria-errormessage"].map((name) =>
      input.getAttribute(name),
    );

    document.dispatchEvent(new Event("turbo:before-cache"));

    expect(written[1]).toBe("true");
    expect(
      ["aria-describedby", "aria-invalid", "aria-errormessage"].map((name) =>
        input.getAttribute(name),
      ),
    ).toEqual(written);
  });

  it("gives the author's control ARIA back on a page restored from the cache", async () => {
    controller().setError("Required.");
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--form-field", FormFieldController),
    );
    const input = control() as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");

    controller().disconnect();

    expect(input.getAttribute("aria-describedby")).toBe("external-hint external-hint");
    expect(input.getAttribute("aria-invalid")).toBe("spelling");
    expect(input.getAttribute("aria-errormessage")).toBe("legacy-error");
    expect(input.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("restores an explicit invalid request without a visual error target", async () => {
    controller().setError("Required.");
    error().remove();
    await tick();

    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--form-field", FormFieldController),
    );

    expect(control()?.getAttribute("aria-invalid")).toBe("true");
    expect(control()?.hasAttribute("aria-errormessage")).toBe(false);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);

    controller().clearError();
    expect(control()?.getAttribute("aria-invalid")).toBe("false");
  });

  it("drops a queued reconciliation when it disconnects", async () => {
    const input = control() as HTMLInputElement;

    controller().errorTargetConnected(error());
    controller().disconnect();
    await tick();

    expect(input.getAttribute("aria-describedby")).toBe("external-hint external-hint");
    expect(input.getAttribute("aria-invalid")).toBe("spelling");
    expect(input.getAttribute("aria-errormessage")).toBe("legacy-error");
  });

  it("stops observing its subtree when it disconnects", () => {
    const instance = controller();
    instance.disconnect();
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    instance.connect();
    const index = observe.mock.calls.findIndex(
      ([target, options]) => target === root() && options?.attributeFilter?.includes("id") === true,
    );
    const observer = observe.mock.contexts[index];
    observe.mockRestore();
    if (!(observer instanceof MutationObserver)) throw new Error("expected the field observer");

    instance.disconnect();
    error().hidden = false;

    expect(observer.takeRecords()).toEqual([]);
  });
});

/**
 * A server-rendered error (already visible and non-empty at connect) should put
 * the field straight into the invalid state — progressive enhancement.
 */
describe("FormFieldController with a server-rendered error", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--form-field">
        <label for="amount">Amount</label>
        <input id="amount" type="text" aria-describedby="hint"
               data-stimeo--form-field-target="control" />
        <span id="hint">External hint.</span>
        <p data-stimeo--form-field-target="error">Must be positive.</p>
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const control = () => document.querySelector<HTMLInputElement>("#amount") as HTMLInputElement;
  const error = () =>
    document.querySelector<HTMLElement>("[data-stimeo--form-field-target='error']") as HTMLElement;

  it("reflects the invalid state and preserves the consumer's describedby token", () => {
    expect(control().getAttribute("aria-invalid")).toBe("true");
    expect(control().getAttribute("aria-errormessage")).toBe(error().id);
    const describedBy = control().getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(describedBy).toContain("hint"); // consumer token preserved
    expect(describedBy).toContain(error().id);
  });

  it("clears the invalid state when its shown error is removed", async () => {
    const field = document.querySelector<HTMLElement>(
      "[data-controller='stimeo--form-field']",
    ) as HTMLElement;
    const controller = application.getControllerForElementAndIdentifier(
      field,
      "stimeo--form-field",
    ) as FormFieldController;

    const previous = error();
    previous.remove();
    controller.errorTargetDisconnected(previous);
    await tick();

    expect(control().getAttribute("aria-invalid")).toBe("false");
    expect(control().hasAttribute("aria-errormessage")).toBe(false);
    expect(control().getAttribute("aria-describedby")).toBe("hint");
  });
});

/**
 * With more than one shown error, aria-errormessage must reference a single error
 * element (the widely-supported IDREF form); every error still appears in
 * aria-describedby for AT that ignore aria-errormessage.
 */
describe("FormFieldController with multiple error targets", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--form-field">
        <label for="pw">Password</label>
        <input id="pw" type="password" data-stimeo--form-field-target="control" />
        <p data-stimeo--form-field-target="error">Too short.</p>
        <p data-stimeo--form-field-target="error">Needs a number.</p>
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("references only the first error in aria-errormessage but describes by all", () => {
    const control = document.querySelector<HTMLInputElement>("#pw") as HTMLInputElement;
    const errors = Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--form-field-target='error']"),
    );
    expect(control.getAttribute("aria-invalid")).toBe("true");
    // Single IDREF → first error only.
    expect(control.getAttribute("aria-errormessage")).toBe(errors[0]?.id);
    // describedby still covers every shown error.
    const describedBy = control.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(describedBy).toContain(errors[0]?.id);
    expect(describedBy).toContain(errors[1]?.id);
  });
});

/**
 * The structure rules require only `control`, so `setError()` can be called on a
 * field with no error region. The invalid state must still hold so the DOM never
 * disagrees with the dispatched `validate` (`valid: false`).
 */
describe("FormFieldController without an error region", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--form-field">
        <label for="city">City</label>
        <input id="city" type="text" data-stimeo--form-field-target="control" />
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--form-field']") as HTMLElement;
  const control = () => document.querySelector<HTMLInputElement>("#city") as HTMLInputElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--form-field",
    ) as FormFieldController;

  it("forces the invalid state even with no error target", () => {
    const events: Array<{ valid: boolean }> = [];
    root().addEventListener("stimeo--form-field:validate", (event) => {
      events.push((event as CustomEvent).detail);
    });

    expect(control().hasAttribute("aria-describedby")).toBe(false);

    controller().setError("Required");
    expect(control().getAttribute("aria-invalid")).toBe("true");
    expect(control().hasAttribute("aria-describedby")).toBe(false);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(true);
    expect(events.at(-1)?.valid).toBe(false);

    controller().clearError();
    expect(control().getAttribute("aria-invalid")).toBe("false");
    expect(control().hasAttribute("aria-describedby")).toBe(false);
    expect(root().hasAttribute("data-stimeo--form-field-invalid")).toBe(false);
    expect(events.at(-1)?.valid).toBe(true);
  });
});

/** A field whose control arrives after connect adopts it on the control's own arrival. */
describe("FormFieldController with a control inserted after connect", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--form-field">
        <label for="late-control">Late</label>
        <p id="late-hint" data-stimeo--form-field-target="description">Hint.</p>
      </div>`;
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("wires a control target inserted after connect", async () => {
    const root = document.querySelector<HTMLElement>(
      "[data-controller='stimeo--form-field']",
    ) as HTMLElement;
    const controller = application.getControllerForElementAndIdentifier(
      root,
      "stimeo--form-field",
    ) as FormFieldController;
    const control = document.createElement("input");
    control.id = "late-control";
    control.setAttribute("data-stimeo--form-field-target", "control");
    root.append(control);

    controller.controlTargetConnected();
    await tick();

    expect(control.getAttribute("aria-describedby")).toBe("late-hint");
    expect(control.getAttribute("aria-invalid")).toBe("false");
  });
});

/** The message an action supplies is shown in one error region, whichever is first by then. */
describe("FormFieldController with more than one error region", () => {
  let application: Application;
  const error = (id: string) => document.getElementById(id) as HTMLElement;
  const control = () => document.getElementById("name") as HTMLElement;
  const shown = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("p"),
      ({ id, hidden, textContent }) => `${id}: ${hidden ? "" : textContent}`,
    );
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      document.querySelector("[data-controller='stimeo--form-field']") as HTMLElement,
      "stimeo--form-field",
    ) as FormFieldController;
  const region = (id: string) => {
    const created = document.createElement("p");
    created.id = id;
    created.hidden = true;
    created.setAttribute("data-stimeo--form-field-target", "error");
    return created;
  };

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--form-field">
        <input id="name" aria-label="Name" data-stimeo--form-field-target="control">
      </div>`;
    control().after(region("first"));
    application = Application.start();
    application.register("stimeo--form-field", FormFieldController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("moves the message to a region that arrives ahead with the next one", async () => {
    controller().setError("Required");
    error("first").before(region("ahead"));
    await tick();
    expect(shown()).toEqual(["ahead: ", "first: Required"]);

    controller().setError("Too short");
    await tick();

    expect(shown()).toEqual(["ahead: Too short", "first: "]);
    expect(error("first").textContent).toBe("");
    expect(control().getAttribute("aria-errormessage")).toBe("ahead");
    expect(control().getAttribute("aria-describedby")).toBe("ahead");
  });

  it("keeps a message the page wrote over its own", async () => {
    controller().setError("Required");
    error("first").textContent = "Taken";
    error("first").before(region("ahead"));
    await tick();

    controller().setError("Too short");

    expect(shown()).toEqual(["ahead: Too short", "first: Taken"]);
  });

  it("rewrites the message in the region that shows it", async () => {
    controller().setError("Required");
    controller().setError("Too short");

    expect(shown()).toEqual(["first: Too short"]);
  });

  it("shows one message when the first region's token is away and another one stands", async () => {
    error("first").after(region("second"));
    await tick();
    controller().setError("Required");
    await tick();

    gap.withoutAttribute(error("first"), "data-stimeo--form-field-target", () =>
      controller().setError("Too short"),
    );
    await tick();

    expect(shown()).toEqual(["first: ", "second: Too short"]);
    expect(control().getAttribute("aria-errormessage")).toBe("second");

    controller().clearError();
    expect(shown()).toEqual(["first: ", "second: "]);
  });

  it("names no message once its only region has left the field", async () => {
    controller().setError("Required");
    const former = error("first");
    former.remove();
    controller().setError("Too short");
    await tick();

    expect(control().getAttribute("aria-invalid")).toBe("true");
    expect(control().hasAttribute("aria-errormessage")).toBe(false);

    control().after(region("next"));
    await tick();
    controller().setError("Required");
    expect(shown()).toEqual(["next: Required"]);
  });
});

/** What FormFieldController writes, or reads, while the token of one of its targets is briefly away. */
describe("FormFieldController with a target that is briefly not one", () => {
  const sets = (controller: gap.Actions) => void controller.setError?.("Required");
  const clears = (controller: gap.Actions) => void controller.clearError?.();

  gap.describeTargetGap([
    ...gap.gapCases(
      "form-field",
      FormFieldController,
      (part) => `<input ${part("control")} aria-label="Email"><p ${part("error")} hidden></p>`,
      "",
      {
        control: {
          open: sets,
          close: clears,
          attributes: ["aria-invalid", "aria-errormessage", "aria-describedby"],
          former: "authored",
        },
        error: gap.read(sets, clears),
      },
    ),
  ]);
});
