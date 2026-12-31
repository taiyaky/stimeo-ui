import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConditionalFieldsController } from "../src/controllers/conditional_fields_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { flushMicrotasks, tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link ConditionalFieldsController}: initial sync, show/hide
 * on declarative input changes, owned-disabled syncing, dynamic DOM reconciliation,
 * reset handling, and safe focus retreat out of a hidden region.
 */
describe("ConditionalFieldsController", () => {
  let application: Application;

  const mount = async (inner: string, attrs = "") => {
    document.body.innerHTML = `
      <form data-controller="stimeo--conditional-fields" ${attrs}>${inner}</form>`;
    application = Application.start();
    application.register("stimeo--conditional-fields", ConditionalFieldsController);
    await tick();
  };

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const region = () => query<HTMLElement>("[data-stimeo--conditional-fields-target='region']");
  const regions = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--conditional-fields-target='region']"),
    );
  const trigger = () =>
    query<HTMLInputElement>("[data-stimeo--conditional-fields-target='trigger']");
  const root = () => query<HTMLFormElement>("form[data-controller]");
  const controller = () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--conditional-fields",
    );
    if (!(instance instanceof ConditionalFieldsController)) {
      throw new Error("expected ConditionalFieldsController");
    }
    return instance;
  };
  const setChecked = (checked: boolean) => {
    trigger().checked = checked;
    trigger().dispatchEvent(new Event("change", { bubbles: true }));
  };

  const CHECKBOX = `<input type="checkbox" data-stimeo--conditional-fields-target="trigger">`;

  it("synchronizes on connect without reporting a user change or reconciliation", async () => {
    document.body.innerHTML = `
      <form data-controller="stimeo--conditional-fields">
        ${CHECKBOX}
        <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>
      </form>`;
    const events: string[] = [];
    const form = root();
    form.addEventListener("stimeo--conditional-fields:change", () => events.push("change"));
    form.addEventListener("stimeo--conditional-fields:reconcile", () => events.push("reconcile"));
    application = Application.start();
    application.register("stimeo--conditional-fields", ConditionalFieldsController);

    await tick();

    expect(region().hidden).toBe(true);
    expect(events).toEqual([]);
  });

  it("hides an authored-visible region whose condition is false on connect", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    expect(region().hidden).toBe(true);
    expect(region().getAttribute("aria-hidden")).toBe("true");
    expect(query<HTMLInputElement>("[name='street']").disabled).toBe(true);
    expect(region().hasAttribute("data-visible")).toBe(false);
  });

  it.each(["true", "false"])(
    "reconciles an authored aria-hidden=%s signal after initial unobserved rendering",
    async (authored) => {
      await mount(`${CHECKBOX}
        <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
          <input name="street">
        </fieldset>`);
      expect(region().getAttribute("aria-hidden")).toBe("true");
      expect(region().hidden).toBe(true);

      // A property edit is silent; the authored region attribute starts reconciliation.
      trigger().checked = true;
      region().setAttribute("aria-hidden", authored);
      await tick();

      expect(region().hidden).toBe(false);
      expect(region().getAttribute("aria-hidden")).toBeNull();
      expect(query<HTMLInputElement>("[name='street']").disabled).toBe(false);
    },
  );

  it("repairs an owned disabled marker while preserving authored disabled controls", async () => {
    await mount(`${CHECKBOX}
      <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
        <input id="owned"><input id="authored" disabled>
      </fieldset>`);
    const owned = query<HTMLInputElement>("#owned");
    const authored = query<HTMLInputElement>("#authored");
    expect(owned.disabled).toBe(true);
    expect(owned.getAttribute("data-conditional-disabled")).toBe("true");
    expect(authored.hasAttribute("data-conditional-disabled")).toBe(false);
    owned.setAttribute("data-conditional-disabled", "false");
    region().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await tick();
    expect(owned.disabled).toBe(true);
    expect(owned.getAttribute("data-conditional-disabled")).toBe("true");
    expect(authored.disabled).toBe(true);
    expect(authored.hasAttribute("data-conditional-disabled")).toBe(false);
    setChecked(true);
    expect(owned.disabled).toBe(false);
    expect(owned.hasAttribute("data-conditional-disabled")).toBe(false);
    expect(authored.disabled).toBe(true);
  });

  it("shows the region and enables inputs when the condition becomes true", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <input name="street">
       </fieldset>`,
    );
    const changes: Array<{ region: HTMLElement; visible: boolean }> = [];
    region()
      .closest("form")
      ?.addEventListener("stimeo--conditional-fields:change", (e) => {
        changes.push((e as CustomEvent).detail);
      });

    setChecked(true);

    expect(region().hidden).toBe(false);
    expect(region().getAttribute("data-visible")).toBe("true");
    expect(region().hasAttribute("aria-hidden")).toBe(false);
    expect(query<HTMLInputElement>("[name='street']").disabled).toBe(false);
    expect(changes).toEqual([{ region: region(), visible: true }]);

    setChecked(false);
    expect(region().hidden).toBe(true);
    expect(changes).toEqual([
      { region: region(), visible: true },
      { region: region(), visible: false },
    ]);
  });

  it("preserves an authored-disabled input when re-enabling", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <input name="a">
         <input name="b" disabled>
       </fieldset>`,
    );
    setChecked(true);
    expect(query<HTMLInputElement>("[name='a']").disabled).toBe(false);
    // Authored disabled stays disabled (we only re-enable what we disabled).
    expect(query<HTMLInputElement>("[name='b']").disabled).toBe(true);
  });

  it("does not disable inputs when disableHidden is false", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
      'data-stimeo--conditional-fields-disable-hidden-value="false"',
    );
    expect(region().hidden).toBe(true);
    expect(query<HTMLInputElement>("[name='street']").disabled).toBe(false);
  });

  it("matches a select value with data-when-value", async () => {
    await mount(
      `<select data-stimeo--conditional-fields-target="trigger">
         <option value="self">Self</option>
         <option value="other">Other</option>
       </select>
       <fieldset data-stimeo--conditional-fields-target="region" data-when-value="other" hidden>
         <input name="recipient">
       </fieldset>`,
    );
    const select = query<HTMLSelectElement>("select");
    select.value = "other";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(region().hidden).toBe(false);

    select.value = "self";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(region().hidden).toBe(true);
  });

  it("requires all triggers with match=all", async () => {
    await mount(
      `<input type="checkbox" data-stimeo--conditional-fields-target="trigger">
       <input type="checkbox" data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <input name="x">
       </fieldset>`,
      'data-stimeo--conditional-fields-match-value="all"',
    );
    const boxes = document.querySelectorAll<HTMLInputElement>(
      "[data-stimeo--conditional-fields-target='trigger']",
    );
    const [first, second] = boxes;
    if (!first || !second) throw new Error("expected two triggers");
    first.checked = true;
    first.dispatchEvent(new Event("change", { bubbles: true }));
    expect(region().hidden).toBe(true); // only one checked

    second.checked = true;
    second.dispatchEvent(new Event("change", { bubbles: true }));
    expect(region().hidden).toBe(false); // both checked
  });

  it("uses any-match semantics by default across several triggers", async () => {
    await mount(
      `<input type="checkbox" data-stimeo--conditional-fields-target="trigger" checked>
       <input type="checkbox" data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <input name="x">
       </fieldset>`,
    );

    expect(region().hidden).toBe(false);
  });

  it("keeps a declared region hidden when there are no triggers", async () => {
    await mount(
      `<fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="x">
       </fieldset>`,
    );

    expect(region().hidden).toBe(true);
    expect(query<HTMLInputElement>("[name='x']").disabled).toBe(true);
  });

  it("does not treat an empty trigger set as all-matched", async () => {
    await mount(
      `<fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="x">
       </fieldset>`,
      'data-stimeo--conditional-fields-match-value="all"',
    );

    expect(region().hidden).toBe(true);
  });

  it("preserves each conditionless region's authored visibility", async () => {
    await mount(
      `<section id="visible" data-stimeo--conditional-fields-target="region">
         <input name="visible-field">
       </section>
       <section id="hidden" data-stimeo--conditional-fields-target="region" hidden>
         <input name="hidden-field">
       </section>`,
    );

    const [visible, hidden] = regions();
    expect(visible?.hidden).toBe(false);
    expect(visible?.getAttribute("data-visible")).toBe("true");
    expect(hidden?.hidden).toBe(true);
    expect(hidden?.getAttribute("aria-hidden")).toBe("true");
    expect(query<HTMLInputElement>("[name='hidden-field']").disabled).toBe(true);
  });

  it("matches only a checked radio's value", async () => {
    await mount(
      `<input type="radio" name="kind" value="business"
              data-stimeo--conditional-fields-target="trigger">
       <input type="radio" name="kind" value="personal" checked
              data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region"
                 data-when-value="business">
         <input name="company">
       </fieldset>`,
    );
    expect(region().hidden).toBe(true);

    const business = query<HTMLInputElement>("[value='business']");
    business.checked = true;
    business.dispatchEvent(new Event("change", { bubbles: true }));
    expect(region().hidden).toBe(false);
  });

  it("retreats focus out of a region being hidden", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <input name="street">
       </fieldset>`,
    );
    setChecked(true);
    query<HTMLInputElement>("[name='street']").focus();
    expect(document.activeElement).toBe(query("[name='street']"));

    setChecked(false);
    expect(document.activeElement).toBe(trigger());
  });

  // Speech-order check: a hidden region drops out of the reading order, a shown region
  // reads its group, legend and field, and hiding it with focus inside leaves the reader
  // on the trigger rather than on content that is no longer there.
  it("removes a hidden region from the speech order and leaves the reader on the trigger", async () => {
    await mount(
      `<label>${CHECKBOX} Ship to another address</label>
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <legend>Delivery address</legend>
         <label>Street <input name="street"></label>
       </fieldset>
       <button type="submit">Continue</button>`,
      `aria-label="Shipping"`,
    );
    const formWithoutRegion = [
      "form, Shipping",
      "checkbox, Ship to another address, not checked",
      "Ship to another address",
      "button, Continue",
      "end of form, Shipping",
    ];
    expect(await captureSpeech({ container: root(), steps: 4 })).toEqual(formWithoutRegion);
    expect(await captureSpeech({ container: region(), steps: 1 })).toEqual([]);

    setChecked(true);
    expect(await captureSpeech({ container: region(), steps: 4 })).toEqual([
      "group, Delivery address",
      "Delivery address",
      "Street",
      "textbox, Street",
      "end of group, Delivery address",
    ]);

    query<HTMLInputElement>("[name='street']").focus();
    setChecked(false);
    const active = document.activeElement;
    expect(active).toBe(trigger());
    if (!active) return;
    expect(await captureSpeech({ container: active, steps: 0 })).toEqual([
      "checkbox, Ship to another address, not checked",
    ]);
    expect(await captureSpeech({ container: root(), steps: 4 })).toEqual(formWithoutRegion);
  });

  it("does not move focus that is already outside the region", async () => {
    document.body.innerHTML = '<button id="outside">Outside</button>';
    document.body.insertAdjacentHTML(
      "beforeend",
      `<form data-controller="stimeo--conditional-fields">
         ${CHECKBOX}
         <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
           <input name="street">
         </fieldset>
       </form>`,
    );
    application = Application.start();
    application.register("stimeo--conditional-fields", ConditionalFieldsController);
    await tick();
    setChecked(true);
    const focusTrigger = vi.spyOn(trigger(), "focus");
    query<HTMLButtonElement>("#outside").focus();

    setChecked(false);

    expect(document.activeElement).toBe(query("#outside"));
    expect(focusTrigger).not.toHaveBeenCalled();
  });

  it("skips hidden, disabled, and fieldset-disabled focus destinations", async () => {
    await mount(
      `<input type="checkbox" hidden data-stimeo--conditional-fields-target="trigger">
       <input type="checkbox" disabled data-stimeo--conditional-fields-target="trigger">
       <fieldset disabled>
         <input type="checkbox" data-stimeo--conditional-fields-target="trigger">
       </fieldset>
       <input id="safe-trigger" type="checkbox"
              data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-unchecked>
         <input name="street">
       </fieldset>`,
    );
    query<HTMLInputElement>("[name='street']").focus();
    const triggers = document.querySelectorAll<HTMLInputElement>(
      "[data-stimeo--conditional-fields-target='trigger']",
    );
    for (const item of triggers) item.checked = true;
    triggers[3]?.dispatchEvent(new Event("change", { bubbles: true }));

    expect(document.activeElement).toBe(query("#safe-trigger"));
  });

  it("falls back to the controller landmark when no trigger can take focus", async () => {
    await mount(
      `<input type="checkbox" disabled checked
              data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    query<HTMLInputElement>("[name='street']").focus();
    trigger().checked = false;
    trigger().dispatchEvent(new Event("change", { bubbles: true }));

    expect(document.activeElement).toBe(root());
    expect(root().getAttribute("tabindex")).toBe("-1");

    application.unload("stimeo--conditional-fields");
    expect(root().hasAttribute("tabindex")).toBe(false);
  });

  it("gives back the landmark tab stop a page restored from the cache carries", async () => {
    await mount(
      `<input type="checkbox" disabled checked
              data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    query<HTMLInputElement>("[name='street']").focus();
    trigger().checked = false;
    trigger().dispatchEvent(new Event("change", { bubbles: true }));
    expect(root().getAttribute("tabindex")).toBe("-1");

    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--conditional-fields", ConditionalFieldsController),
    );

    expect(root().hasAttribute("tabindex")).toBe(false);
    expect(
      root()
        .getAttributeNames()
        .filter((name) => name.endsWith("-loan")),
    ).toEqual([]);
  });

  it("does not retreat into a trigger whose region is also being hidden", async () => {
    await mount(
      `<fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input type="checkbox" checked
                data-stimeo--conditional-fields-target="trigger">
       </fieldset>`,
    );
    query<HTMLInputElement>("[name='street']").focus();
    trigger().checked = false;
    trigger().dispatchEvent(new Event("change", { bubbles: true }));

    expect(regions().every((item) => item.hidden)).toBe(true);
    expect(document.activeElement).toBe(root());
  });

  it("ignores input and change events from descendants that are not live triggers", async () => {
    await mount(
      `${CHECKBOX}
       <input name="unrelated">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const changes: unknown[] = [];
    root().addEventListener("stimeo--conditional-fields:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    trigger().checked = true;

    query<HTMLInputElement>("[name='unrelated']").dispatchEvent(
      new Event("change", { bubbles: true }),
    );

    expect(region().hidden).toBe(true);
    expect(changes).toEqual([]);
  });

  it("shows a region when its trigger is unchecked (data-when-unchecked)", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-unchecked>
         <input name="note">
       </fieldset>`,
    );
    expect(region().hidden).toBe(false); // unchecked → shown
    setChecked(true);
    expect(region().hidden).toBe(true); // checked → hidden
  });

  it("repairs externally overwritten visible state without emitting a logical change", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const changes: unknown[] = [];
    root().addEventListener("stimeo--conditional-fields:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    const field = query<HTMLInputElement>("[name='street']");
    region().hidden = true;
    region().setAttribute("aria-hidden", "true");
    region().removeAttribute("data-visible");
    field.disabled = true;
    field.setAttribute("data-conditional-disabled", "true");

    region().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    await tick();

    expect(region().hidden).toBe(false);
    expect(region().hasAttribute("aria-hidden")).toBe(false);
    expect(region().getAttribute("data-visible")).toBe("true");
    expect(field.disabled).toBe(false);
    expect(field.hasAttribute("data-conditional-disabled")).toBe(false);
    expect(changes).toEqual([]);
  });

  it("repairs externally overwritten hidden state without emitting a logical change", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const changes: unknown[] = [];
    root().addEventListener("stimeo--conditional-fields:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    const field = query<HTMLInputElement>("[name='street']");
    region().hidden = false;
    region().removeAttribute("aria-hidden");
    region().setAttribute("data-visible", "true");
    field.disabled = false;
    field.removeAttribute("data-conditional-disabled");

    region().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    await tick();

    expect(region().hidden).toBe(true);
    expect(region().getAttribute("aria-hidden")).toBe("true");
    expect(region().hasAttribute("data-visible")).toBe(false);
    expect(field.disabled).toBe(true);
    expect(field.getAttribute("data-conditional-disabled")).toBe("true");
    expect(changes).toEqual([]);
  });

  it("coalesces own, descendant, and Value requests without reporting an unchanged region", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const events = vi.fn();
    root().addEventListener("stimeo--conditional-fields:change", events);
    root().addEventListener("stimeo--conditional-fields:reconcile", events);
    region().removeAttribute("data-visible");
    const writes = vi.spyOn(region(), "setAttribute");
    root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    region().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    controller().matchValueChanged();
    await flushMicrotasks();
    expect(region().hidden).toBe(false);
    expect(region().getAttribute("data-visible")).toBe("true");
    expect(writes.mock.calls.filter(([name]) => name === "data-visible")).toHaveLength(1);
    expect(events).not.toHaveBeenCalled();
  });

  it("does not produce redundant attribute mutations during an idempotent evaluation", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(root(), { attributes: true, subtree: true });

    controller().evaluate();
    await flushMicrotasks();
    observer.disconnect();

    expect(records).toEqual([]);
  });

  it("rebuilds its DOM baseline when the same controller reconnects", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    controller().disconnect();
    region().hidden = true;
    region().setAttribute("aria-hidden", "true");

    controller().connect();

    expect(region().hidden).toBe(false);
    expect(region().hasAttribute("aria-hidden")).toBe(false);
  });

  it("initializes a region target inserted after connect", async () => {
    await mount(CHECKBOX);
    root().insertAdjacentHTML(
      "beforeend",
      `<fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="dynamic">
       </fieldset>`,
    );

    await tick();

    expect(region().hidden).toBe(true);
    expect(query<HTMLInputElement>("[name='dynamic']").disabled).toBe(true);
  });

  it("disables a control inserted into an already-hidden region", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    region().insertAdjacentHTML("beforeend", '<input name="dynamic">');

    await tick();

    const field = query<HTMLInputElement>("[name='dynamic']");
    expect(field.disabled).toBe(true);
    expect(field.getAttribute("data-conditional-disabled")).toBe("true");
  });

  it("re-evaluates immediately when trigger targets are added and removed", async () => {
    await mount(
      `<fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    root().insertAdjacentHTML(
      "afterbegin",
      '<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">',
    );
    await tick();
    expect(region().hidden).toBe(false);

    trigger().remove();
    await tick();
    expect(region().hidden).toBe(true);
  });

  it("re-evaluates when a retained region's condition changes", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    expect(region().hidden).toBe(true);
    const reconciliations: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      reconciliations.push(
        (event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail,
      );
    });

    region().removeAttribute("data-when-checked");
    region().setAttribute("data-when-unchecked", "");
    await tick();

    expect(region().hidden).toBe(false);
    expect(reconciliations).toEqual([{ region: region(), visible: true }]);
  });

  it("re-evaluates when a retained trigger's checked attribute changes", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const reconciliations: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      reconciliations.push(
        (event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail,
      );
    });

    trigger().setAttribute("checked", "");
    await tick();

    expect(trigger().checked).toBe(true);
    expect(region().hidden).toBe(false);
    expect(reconciliations).toEqual([{ region: region(), visible: true }]);
  });

  it("reports an explicit evaluate action as a user change", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const changes: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:change", (event) => {
      changes.push((event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail);
    });
    trigger().checked = true;

    controller().evaluate();

    expect(changes).toEqual([{ region: region(), visible: true }]);
  });

  it("re-evaluates a runtime match Value change within one microtask", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <input type="checkbox" data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    expect(region().hidden).toBe(false);
    root().setAttribute("data-stimeo--conditional-fields-match-value", "all");
    (
      controller() as ConditionalFieldsController & { matchValueChanged(): void }
    ).matchValueChanged();
    await flushMicrotasks();

    expect(region().hidden).toBe(true);
  });

  it("releases and reacquires owned disabled state when disableHidden changes", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const field = query<HTMLInputElement>("[name='street']");
    expect(field.disabled).toBe(true);
    root().setAttribute("data-stimeo--conditional-fields-disable-hidden-value", "false");
    (
      controller() as ConditionalFieldsController & { disableHiddenValueChanged(): void }
    ).disableHiddenValueChanged();
    await flushMicrotasks();
    expect(field.disabled).toBe(false);
    expect(field.hasAttribute("data-conditional-disabled")).toBe(false);

    root().setAttribute("data-stimeo--conditional-fields-disable-hidden-value", "true");
    (
      controller() as ConditionalFieldsController & { disableHiddenValueChanged(): void }
    ).disableHiddenValueChanged();
    await flushMicrotasks();
    expect(field.disabled).toBe(true);
    expect(field.getAttribute("data-conditional-disabled")).toBe("true");
  });

  it("dispatches several logical transitions in region DOM order", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset id="first" data-stimeo--conditional-fields-target="region"
                 data-when-unchecked></fieldset>
       <fieldset id="second" data-stimeo--conditional-fields-target="region"
                 data-when-checked></fieldset>`,
    );
    const changes: Array<{ id: string; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:change", (event) => {
      const detail = (event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail;
      changes.push({ id: detail.region.id, visible: detail.visible });
    });

    setChecked(true);

    expect(changes).toEqual([
      { id: "first", visible: false },
      { id: "second", visible: true },
    ]);
  });

  it("preserves a control authored disabled after connect", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const field = query<HTMLInputElement>("[name='street']");
    field.disabled = true;
    await tick();
    setChecked(false);
    setChecked(true);

    expect(field.disabled).toBe(true);
    expect(field.hasAttribute("data-conditional-disabled")).toBe(false);
  });

  it("reconciles a native form reset and ignores a cancelled reset", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const reconciliations: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      reconciliations.push(
        (event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail,
      );
    });
    setChecked(true);
    expect(region().hidden).toBe(false);
    root().reset();
    await tick();
    expect(region().hidden).toBe(true);
    expect(reconciliations).toEqual([{ region: region(), visible: false }]);

    setChecked(true);
    root().addEventListener("reset", (event) => event.preventDefault(), { once: true });
    root().reset();
    await tick();
    expect(region().hidden).toBe(false);
    expect(reconciliations).toEqual([{ region: region(), visible: false }]);
  });

  it("reconciles reset for a trigger associated to an external form", async () => {
    document.body.innerHTML = `
      <form id="external-form"></form>
      <div data-controller="stimeo--conditional-fields">
        <input type="checkbox" form="external-form"
               data-stimeo--conditional-fields-target="trigger">
        <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>
      </div>`;
    application = Application.start();
    application.register("stimeo--conditional-fields", ConditionalFieldsController);
    await tick();
    const externalTrigger = query<HTMLInputElement>(
      "[data-stimeo--conditional-fields-target='trigger']",
    );
    externalTrigger.checked = true;
    externalTrigger.dispatchEvent(new Event("change", { bubbles: true }));
    expect(region().hidden).toBe(false);

    query<HTMLFormElement>("#external-form").reset();
    await tick();

    expect(region().hidden).toBe(true);
  });

  it("ignores reset events from forms that own no trigger", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    document.body.insertAdjacentHTML("beforeend", '<form id="unrelated-form"></form>');
    trigger().checked = true;

    query<HTMLFormElement>("#unrelated-form").reset();
    await tick();

    expect(region().hidden).toBe(true);
  });

  it("removes delegated, morph, reset, observer, and queued work on disconnect", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <input name="street">
       </fieldset>`,
    );
    const instance = controller() as ConditionalFieldsController & {
      regionTargetConnected(region: HTMLElement): void;
    };
    instance.regionTargetConnected(region());
    application.unload("stimeo--conditional-fields");
    region().setAttribute("data-sentinel", "preserved");
    region().hidden = false;
    trigger().checked = true;
    trigger().dispatchEvent(new Event("change", { bubbles: true }));
    region().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    root().reset();
    await tick();

    expect(region().hidden).toBe(false);
    expect(region().getAttribute("data-sentinel")).toBe("preserved");
  });

  it("re-evaluates on a trigger's input event alone", async () => {
    await mount(
      `<input type="text" data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-value="other"></fieldset>`,
    );
    const changes: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:change", (event) => {
      changes.push((event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail);
    });
    const text = query<HTMLInputElement>("input[type='text']");

    text.value = "other";
    text.dispatchEvent(new Event("input", { bubbles: true }));

    expect(region().hidden).toBe(false);
    expect(changes).toEqual([{ region: region(), visible: true }]);
  });

  it("stops handling trigger events once disconnected", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const changes = vi.fn();
    root().addEventListener("stimeo--conditional-fields:change", changes);

    controller().disconnect();
    setChecked(false);

    expect(region().hidden).toBe(false);
    expect(changes).not.toHaveBeenCalled();
  });

  it("stops observing its subtree on disconnect", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const index = observe.mock.calls.findIndex(
      ([target, options]) =>
        target === root() && options?.attributeFilter?.includes("data-when-checked") === true,
    );
    const observer = observe.mock.contexts[index];
    observe.mockRestore();
    if (!(observer instanceof MutationObserver)) throw new Error("expected the condition observer");

    controller().disconnect();
    region().setAttribute("data-when-unchecked", "");

    expect(observer.takeRecords()).toEqual([]);
  });

  it("unsubscribes from document reset on disconnect", async () => {
    const added = vi.spyOn(document, "addEventListener");
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const subscription = added.mock.calls.find(([type]) => type === "reset");
    added.mockRestore();
    const removed = vi.spyOn(document, "removeEventListener");

    controller().disconnect();
    const released = removed.mock.calls.some(
      ([type, listener, options]) =>
        type === "reset" && listener === subscription?.[1] && options === true,
    );
    removed.mockRestore();

    expect(subscription).toBeDefined();
    expect(released).toBe(true);
  });

  it("gives back what it wrote on a nested region that stops being a target", async () => {
    await mount(
      `<input type="checkbox" checked data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <fieldset id="inner" data-stimeo--conditional-fields-target="region" data-when-unchecked>
           <input name="nested">
           <input name="authored" disabled>
         </fieldset>
       </fieldset>`,
    );
    const inner = query<HTMLElement>("#inner");
    const nested = query<HTMLInputElement>("[name='nested']");
    expect(inner.hidden).toBe(true);
    expect(nested.disabled).toBe(true);

    inner.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(inner);
    await flushMicrotasks();

    // The visible outer region re-enables the owned control, so the hidden this
    // controller put on the former region has to go with it: a hidden control
    // that is enabled would be submitted.
    expect(inner.hidden).toBe(false);
    expect(inner.hasAttribute("aria-hidden")).toBe(false);
    expect(nested.disabled).toBe(false);
    expect(nested.hasAttribute("data-conditional-disabled")).toBe(false);
    expect(query<HTMLInputElement>("[name='authored']").disabled).toBe(true);
  });

  it("gives back hidden, aria-hidden and owned disabled state when a region stops being a target", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const former = region();
    const street = query<HTMLInputElement>("[name='street']");
    expect(former.hidden).toBe(true);
    expect(street.disabled).toBe(true);

    former.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(former);
    await flushMicrotasks();

    expect(former.hidden).toBe(false);
    expect(former.hasAttribute("aria-hidden")).toBe(false);
    expect(street.disabled).toBe(false);
    expect(street.hasAttribute("data-conditional-disabled")).toBe(false);

    former.setAttribute("aria-hidden", "true");
    controller().evaluate();
    expect(former.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the authored hidden of a conditionless region that stops being a target", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" hidden>
         <input name="street">
       </fieldset>`,
    );
    const former = region();
    const street = query<HTMLInputElement>("[name='street']");
    expect(former.getAttribute("aria-hidden")).toBe("true");
    expect(street.disabled).toBe(true);

    former.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(former);
    await flushMicrotasks();

    expect(former.hidden).toBe(true);
    expect(former.hasAttribute("aria-hidden")).toBe(false);
    expect(street.disabled).toBe(false);
    expect(street.hasAttribute("data-conditional-disabled")).toBe(false);
  });

  it("leaves a released control disabled while a hidden region still covers it", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <fieldset id="inner" data-stimeo--conditional-fields-target="region" data-when-unchecked>
           <input name="nested">
         </fieldset>
       </fieldset>`,
    );
    const inner = query<HTMLElement>("#inner");
    const nested = query<HTMLInputElement>("[name='nested']");
    expect(inner.getAttribute("data-visible")).toBe("true");
    expect(nested.disabled).toBe(true);
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(nested, { attributes: true });

    inner.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(inner);
    await flushMicrotasks();
    observer.disconnect();

    expect(inner.hasAttribute("data-visible")).toBe(false);
    expect(nested.disabled).toBe(true);
    expect(nested.getAttribute("data-conditional-disabled")).toBe("true");
    expect(records).toEqual([]);
  });

  it("keeps a hidden the author sets on a shown region as it stops being a target", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const former = region();
    setChecked(true);
    expect(former.hidden).toBe(false);

    former.hidden = true;
    former.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(former);
    await flushMicrotasks();

    expect(former.hidden).toBe(true);
  });

  it("keeps the state of a reported departure that is still a region", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const reconciliations = vi.fn();
    root().addEventListener("stimeo--conditional-fields:reconcile", reconciliations);

    controller().regionTargetDisconnected(region());
    await flushMicrotasks();

    expect(region().hidden).toBe(true);
    expect(region().getAttribute("aria-hidden")).toBe("true");
    expect(query<HTMLInputElement>("[name='street']").disabled).toBe(true);
    expect(reconciliations).not.toHaveBeenCalled();
  });

  it("gives back a departure queued before a disconnect once it reconnects", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const former = region();
    former.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(former);
    controller().disconnect();
    expect(former.hidden).toBe(true);

    controller().connect();
    await flushMicrotasks();

    expect(former.hidden).toBe(false);
  });

  it("reports a former region that becomes a region again", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked></fieldset>`,
    );
    const former = region();
    former.removeAttribute("data-stimeo--conditional-fields-target");
    controller().regionTargetDisconnected(former);
    await flushMicrotasks();
    expect(former.hidden).toBe(false);
    const reconciliations: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      reconciliations.push(
        (event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail,
      );
    });

    former.setAttribute("data-stimeo--conditional-fields-target", "region");
    controller().regionTargetConnected();
    await flushMicrotasks();

    expect(former.hidden).toBe(true);
    expect(reconciliations).toEqual([{ region: former, visible: false }]);
  });

  it("returns the landmark tabindex when a later retreat reaches a trigger", async () => {
    await mount(
      `<input type="checkbox" disabled checked
              data-stimeo--conditional-fields-target="trigger">
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    const street = query<HTMLInputElement>("[name='street']");
    street.focus();
    setChecked(false);
    expect(document.activeElement).toBe(root());
    expect(root().getAttribute("tabindex")).toBe("-1");

    trigger().disabled = false;
    setChecked(true);
    street.focus();
    setChecked(false);

    expect(document.activeElement).toBe(trigger());
    expect(root().hasAttribute("tabindex")).toBe(false);
  });

  it("reconciles each authored hidden toggle of a region that lost its condition", async () => {
    await mount(
      `${CHECKBOX}
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked>
         <input name="street">
       </fieldset>`,
    );
    setChecked(true);
    setChecked(false);
    await tick();
    region().removeAttribute("data-when-checked");
    await tick();
    const reconciliations: Array<{ region: HTMLElement; visible: boolean }> = [];
    root().addEventListener("stimeo--conditional-fields:reconcile", (event) => {
      reconciliations.push(
        (event as CustomEvent<{ region: HTMLElement; visible: boolean }>).detail,
      );
    });

    region().hidden = false;
    await tick();
    expect(region().getAttribute("data-visible")).toBe("true");

    region().hidden = true;
    await tick();

    expect(region().getAttribute("aria-hidden")).toBe("true");
    expect(region().hasAttribute("data-visible")).toBe(false);
    expect(query<HTMLInputElement>("[name='street']").disabled).toBe(true);
    expect(reconciliations).toEqual([
      { region: region(), visible: true },
      { region: region(), visible: false },
    ]);
  });

  it("has no a11y violations", async () => {
    await mount(
      `<label><input type="checkbox" data-stimeo--conditional-fields-target="trigger"> Ship elsewhere</label>
       <fieldset data-stimeo--conditional-fields-target="region" data-when-checked hidden>
         <label for="s">Street</label>
         <input id="s" name="street">
       </fieldset>`,
    );
    await expectNoA11yViolations(query("form"));
  });
});
