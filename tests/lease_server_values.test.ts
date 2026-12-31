import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSubmitController } from "../src/controllers/auto_submit_controller";
import { BulkSelectController } from "../src/controllers/bulk_select_controller";
import { ComboboxController } from "../src/controllers/combobox_controller";
import { DialogController } from "../src/controllers/dialog_controller";
import { DismissibleController } from "../src/controllers/dismissible_controller";
import { FilterController } from "../src/controllers/filter_controller";
import { FrameLoadingController } from "../src/controllers/frame_loading_controller";
import { IdleController } from "../src/controllers/idle_controller";
import { ListboxController } from "../src/controllers/listbox_controller";
import { MultiSelectController } from "../src/controllers/multi_select_controller";
import { NestedFormController } from "../src/controllers/nested_form_controller";
import { NumberInputController } from "../src/controllers/number_input_controller";
import { PasswordRevealController } from "../src/controllers/password_reveal_controller";
import { PasswordStrengthController } from "../src/controllers/password_strength_controller";
import { PersistController } from "../src/controllers/persist_controller";
import { PreviewGuardController } from "../src/controllers/preview_guard_controller";
import { ProgressController } from "../src/controllers/progress_controller";
import { RadioGroupController } from "../src/controllers/radio_group_controller";
import { ReadingProgressController } from "../src/controllers/reading_progress_controller";
import { ScrollAreaController } from "../src/controllers/scroll_area_controller";
import { StickToBottomController } from "../src/controllers/stick_to_bottom_controller";
import { SubmitOnceController } from "../src/controllers/submit_once_controller";
import { ToggleGroupController } from "../src/controllers/toggle_group_controller";
import { AttributeLease } from "../src/utils/attribute_lease";
import { byId } from "./helpers/dom";
import { leaseHost } from "./helpers/lease_host";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { delay, tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

/**
 * What the controllers do with a value they hold for a while when a Turbo morph brings the
 * server's own: the decisions that read the author's value follow the server's, and letting go
 * leaves the server's.
 */
describe("a controller's borrowed value through a Turbo morph", () => {
  let application: Application;

  const start = async (html: string, controllers: Record<string, ControllerConstructor>) => {
    document.body.innerHTML = `<div id="page">${html}</div>`;
    application = Application.start();
    for (const [name, controller] of Object.entries(controllers)) {
      application.register(`stimeo--${name}`, controller);
    }
    await tick();
  };

  /** Morphs the page into `html`, as Turbo does with the server's next response. */
  const morph = async (html: string) => {
    const rendered = document.createElement("div");
    rendered.id = "page";
    rendered.innerHTML = html;
    morphElement(byId("page"), rendered);
    await tick();
  };

  /** Takes the target attribute off `element`, so that its controller lets go of it. */
  const leave = async (element: Element, name: string) => {
    element.removeAttribute(`data-stimeo--${name}-target`);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    localStorage.clear();
    sessionStorage.clear();
  });

  describe("a filter over a card its own dismissible closed before the morph", () => {
    const page = `
      <div data-controller="stimeo--filter" data-action="change->stimeo--filter#apply">
        <input id="spicy" type="checkbox" value="spicy" data-stimeo--filter-target="control">
        <p id="card" data-controller="stimeo--dismissible" data-stimeo--dismissible-mode-value="hide"
           data-stimeo--filter-target="item" data-stimeo--filter-tokens="veg">
          Soup <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </p>
      </div>`;
    const card = () => byId("card");
    const filter = (on: boolean) => {
      const control = byId("spicy") as HTMLInputElement;
      control.checked = on;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    };

    beforeEach(async () => {
      await start(page, { dismissible: DismissibleController, filter: FilterController });
      byId("close").click();
      expect(card().hidden).toBe(true);
      // Other words are another card, which shows; the same ones would leave it closed.
      await morph(page.replace("Soup", "Stew"));
      expect(card().hidden).toBe(false);
    });

    it("shows the card the server sent back each time the filter is cleared", () => {
      for (const _ of [1, 2]) {
        filter(true);
        expect(card().hidden).toBe(true);
        filter(false);
        expect(card().hidden).toBe(false);
      }
    });

    it("shows it on a copy of the page taken while the filter hid it", async () => {
      filter(true);
      const copy = byId("page").cloneNode(true) as HTMLElement;
      for (const control of copy.querySelectorAll("input")) control.checked = true;
      byId("page").replaceWith(copy);
      await tick();
      expect(card().hidden).toBe(true);
      filter(false);

      expect(card().hidden).toBe(false);
    });

    it("keeps a card closed that was closed again after the morph", () => {
      byId("close").click();
      filter(true);
      filter(false);

      expect(card().hidden).toBe(true);
    });

    it("keeps a card hidden that the page hid itself after the morph", () => {
      card().hidden = true;
      for (const _ of [1, 2]) {
        filter(true);
        filter(false);
        expect(card().hidden).toBe(true);
      }
    });
  });

  it("keeps a card its dismissible closed away from a filter that is cleared after a morph", async () => {
    const page = `
      <div data-controller="stimeo--filter" data-action="change->stimeo--filter#apply">
        <input id="spicy" type="checkbox" value="spicy" data-stimeo--filter-target="control">
        <p id="card" data-controller="stimeo--dismissible" data-stimeo--dismissible-mode-value="hide"
           data-stimeo--filter-target="item" data-stimeo--filter-tokens="veg">
          Soup <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </p>
      </div>`;
    await start(page, { dismissible: DismissibleController, filter: FilterController });
    byId("close").click();
    await morph(page);

    for (const on of [true, false]) {
      const control = byId("spicy") as HTMLInputElement;
      control.checked = on;
      control.dispatchEvent(new Event("change", { bubbles: true }));
      expect(byId("card").hidden).toBe(true);
    }
  });

  describe("a filter over the bar a bulk-select reflects beneath it after the morph", () => {
    const page = `
      <div data-controller="stimeo--filter" data-action="change->stimeo--filter#apply">
        <input id="spicy" type="checkbox" value="spicy" data-stimeo--filter-target="control">
        <div data-controller="stimeo--bulk-select">
          <input id="row" type="checkbox" data-stimeo--bulk-select-target="item">
          <div id="bar" data-stimeo--bulk-select-target="bar" data-stimeo--filter-target="item"
               data-stimeo--filter-tokens="veg" hidden>Delete</div>
        </div>
      </div>`;
    const check = (id: string, on: boolean) => {
      const box = byId(id) as HTMLInputElement;
      box.checked = on;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    };
    beforeEach(async () => {
      await start(page, { "bulk-select": BulkSelectController, filter: FilterController });
      check("row", true);
      await morph(page);
      expect(byId("bar").hidden).toBe(true);
      check("row", true);
      check("spicy", true);
      expect(byId("bar").hidden).toBe(true);
    });

    it("shows the bar once the filter is cleared", () => {
      check("spicy", false);

      expect(byId("bar").hidden).toBe(false);
    });

    it("keeps the bar hidden once the filter is cleared when the row was cleared under it", () => {
      check("row", false);
      check("spicy", false);

      expect(byId("bar").hidden).toBe(true);
    });

    it("keeps it hidden also when its target attribute was away as the row was cleared", async () => {
      const token = "data-stimeo--bulk-select-target";
      byId("bar").removeAttribute(token);
      check("row", false);
      byId("bar").setAttribute(token, "bar");
      await tick();
      check("spicy", false);

      expect(byId("bar").hidden).toBe(true);
    });
  });

  /** The components below hold `hidden` on a region and end with it still held. */
  describe("a filter over a region whose component the morph took away", () => {
    const region = (name: string, target: string) =>
      `<p id="region" data-stimeo--${name}-target="${target}">Nothing here</p>`;
    const listed = (name: string) => `
      <div data-controller="stimeo--${name}">
        <input data-stimeo--${name}-target="input">
        <ul data-stimeo--${name}-target="list" role="listbox">
          <li role="option" data-stimeo--${name}-target="option">Soup</li>
        </ul>
        ${region(name, "empty")}
      </div>`;
    const alone = (name: string, target: string) =>
      `<div data-controller="stimeo--${name}">${region(name, target)}</div>`;
    const filtered = `
      <div data-controller="stimeo--filter">
        <input id="spicy" type="checkbox" value="spicy" data-stimeo--filter-target="control">
        <p id="region" data-stimeo--filter-target="item" data-stimeo--filter-tokens="veg">
          Nothing here
        </p>
      </div>`;

    it.each([
      ["idle", "idle", IdleController, alone("idle", "idle")],
      ["idle", "prompt", IdleController, alone("idle", "prompt")],
      ["stick-to-bottom", "hasNew", StickToBottomController, alone("stick-to-bottom", "hasNew")],
      ["combobox", "empty", ComboboxController, listed("combobox")],
      ["multi-select", "empty", MultiSelectController, listed("multi-select")],
    ])("shows a former %s %s region once the filter is cleared", async (name, _, held, markup) => {
      await start(markup, { [name]: held, filter: FilterController });
      const kept = byId("region");
      expect(kept.hidden).toBe(true);
      await morph(filtered);
      expect(byId("region")).toBe(kept);
      expect(kept.hidden).toBe(false);

      const control = byId("spicy") as HTMLInputElement;
      for (const on of [true, false]) {
        control.checked = on;
        control.dispatchEvent(new Event("change", { bubbles: true }));
        expect(kept.hidden).toBe(on);
      }
    });
  });

  describe("frame-loading beside another owner of the content's inert", () => {
    const frame = (inert: boolean) => `
      <div id="frame" data-controller="stimeo--frame-loading">
        <div id="content" data-stimeo--frame-loading-target="content"${inert ? " inert" : ""}>c</div>
      </div>`;
    const fire = (type: string) =>
      byId("frame").dispatchEvent(
        new CustomEvent(type, { bubbles: true, detail: { fetchOptions: { headers: {} } } }),
      );
    const inert = () => byId("content").hasAttribute("inert");

    it("keeps the content inert for the load alone once the server stopped sending inert", async () => {
      await start(frame(true), { "frame-loading": FrameLoadingController });
      const other = new AttributeLease("inert", leaseHost("stimeo--other"));
      other.write(byId("content"), "");
      await morph(frame(false));
      other.write(byId("content"), "");

      fire("turbo:before-fetch-request");
      other.returnAll();
      expect(inert()).toBe(true);
      fire("turbo:frame-load");
      await tick();

      expect(inert()).toBe(false);
    });

    it("leaves the content inert past the load once the server sends inert", async () => {
      await start(frame(false), { "frame-loading": FrameLoadingController });
      const other = new AttributeLease("inert", leaseHost("stimeo--other"));
      other.write(byId("content"), "");
      await morph(frame(true));
      other.write(byId("content"), "");

      fire("turbo:before-fetch-request");
      expect(byId("content").hasAttribute("data-stimeo--frame-loading-inert-lease")).toBe(false);
      fire("turbo:frame-load");
      other.returnAll();

      expect(inert()).toBe(true);
    });

    describe.each(["the dialog", "the load"])("a dialog over it, with %s first", (first) => {
      const page = `
        <div id="frame" data-controller="stimeo--frame-loading stimeo--dialog">
          <div id="content" data-stimeo--frame-loading-target="content">
            <button id="open" type="button" data-stimeo--dialog-target="trigger"
                    data-action="stimeo--dialog#open">Filter</button>
          </div>
          <div id="dialog" role="dialog" aria-modal="true" aria-label="Filter"
               data-stimeo--dialog-target="dialog" hidden>
            <button id="close" type="button" data-action="stimeo--dialog#close">Close</button>
          </div>
        </div>`;

      /** Refreshes the page once the dialog is open and the frame loads. */
      const refreshed = async () => {
        await start(page, { "frame-loading": FrameLoadingController, dialog: DialogController });
        const load = () => fire("turbo:before-fetch-request");
        const open = () => byId("open").click();
        for (const step of first === "the load" ? [load, open] : [open, load]) step();
        await morph(page);
        expect(inert()).toBe(true);
        expect(byId("dialog").hidden).toBe(false);
      };

      it("keeps the content inert past the dialog, until the load ends", async () => {
        await refreshed();

        byId("close").click();
        expect(byId("dialog").hidden).toBe(true);
        expect(inert()).toBe(true);
        fire("turbo:frame-load");

        expect(inert()).toBe(false);
      });

      it("keeps the content inert past the load, until the dialog closes", async () => {
        await refreshed();

        fire("turbo:frame-load");
        expect(inert()).toBe(true);
        byId("close").click();

        expect(inert()).toBe(false);
      });
    });
  });

  /**
   * A form the page morphs while submit-once guards it. What another component on the form writes
   * and gives back after that leads to the guard, and the end of the submission to the server's.
   */
  describe("submit-once beside another owner of what it writes", () => {
    /** The request of the one submission Turbo sends in a test, which all its events name. */
    const fetchOptions = { headers: {} };
    const detail = { fetchOptions, formSubmission: { fetchRequest: { fetchOptions } } };
    const fire = (id: string, type: string) =>
      byId(id).dispatchEvent(new CustomEvent(type, { bubbles: true, detail }));
    const submitting = (on: boolean) => fire("form", `turbo:submit-${on ? "start" : "end"}`);
    const send = '<button id="send" type="submit">Send</button>';
    const busy = () => byId("form").getAttribute("aria-busy");
    const guard = (names: string, form: string) => `
      <div id="guard" data-controller="stimeo--submit-once ${names}">${form}</div>`;

    it("keeps the form busy for its own request and an auto-submit's until both end", async () => {
      const page = guard(
        "stimeo--auto-submit",
        `<form id="form" data-stimeo--auto-submit-target="form">${send}</form>`,
      );
      await start(page, {
        "submit-once": SubmitOnceController,
        "auto-submit": AutoSubmitController,
      });
      const guardian = application.getControllerForElementAndIdentifier(
        byId("guard"),
        "stimeo--submit-once",
      ) as SubmitOnceController;
      // The page saves the form without Turbo first, and then the auto-submit sends it.
      byId("form").addEventListener("save", (event) => guardian.start(event), { once: true });
      fire("form", "save");
      expect(busy()).toBe("true");
      await morph(page);
      fire("form", "turbo:before-fetch-request");
      guardian.finish();
      expect(busy()).toBe("true");
      submitting(true);
      await morph(page);
      expect(busy()).toBe("true");
      submitting(false);

      expect(busy()).toBeNull();
    });

    it("keeps the form busy past the load of a frame it stands for", async () => {
      const page = guard(
        "",
        `<form id="form" data-controller="stimeo--frame-loading">${send}</form>`,
      );
      await start(page, {
        "submit-once": SubmitOnceController,
        "frame-loading": FrameLoadingController,
      });
      submitting(true);
      await morph(page);
      byId("form").dispatchEvent(
        new CustomEvent("turbo:before-fetch-request", {
          bubbles: true,
          detail: { fetchOptions: { headers: { "Turbo-Frame": "form" } } },
        }),
      );
      fire("form", "turbo:frame-load");
      await tick();
      expect(busy()).toBe("true");
      submitting(false);

      expect(busy()).toBeNull();
    });

    it("keeps a button disabled past the limit of rows it adds itself", async () => {
      const page = guard(
        'stimeo--nested-form" data-stimeo--nested-form-max-value="1',
        `<form id="form"><div id="rows" data-stimeo--nested-form-target="list"></div>
          <template data-stimeo--nested-form-target="template"><div data-nested-form-item>
            <input name="rows[NEW_RECORD]"></div></template>
          <button id="send" type="submit" data-stimeo--nested-form-target="add">Add</button></form>`,
      );
      await start(page, {
        "submit-once": SubmitOnceController,
        "nested-form": NestedFormController,
      });
      const rows = application.getControllerForElementAndIdentifier(
        byId("guard"),
        "stimeo--nested-form",
      ) as NestedFormController;
      const disabled = () => byId("send").hasAttribute("disabled");
      submitting(true);
      await morph(page);
      rows.add();
      await tick();
      expect(byId("rows").childElementCount).toBe(1);
      byId("rows").replaceChildren();
      await tick();
      expect(disabled()).toBe(true);
      submitting(false);

      expect(disabled()).toBe(false);
    });
  });

  it("persist never stores a field the server made a password field while a reveal shows it", async () => {
    const page = (type: string) => `
      <form id="form" data-controller="stimeo--persist" data-stimeo--persist-key-value="draft">
        <div data-controller="stimeo--password-reveal">
          <input id="secret" type="${type}" name="secret" aria-label="Secret"
                 data-stimeo--password-reveal-target="input">
          <button id="toggle" type="button" data-stimeo--password-reveal-target="toggle"
                  data-action="click->stimeo--password-reveal#toggle">Show</button>
        </div>
        <input id="title" name="title" aria-label="Title">
      </form>`;
    await start(page("text"), {
      persist: PersistController,
      "password-reveal": PasswordRevealController,
    });
    const secret = byId("secret") as HTMLInputElement;
    byId("toggle").click();
    expect(secret.type).toBe("password");
    await morph(page("password"));
    byId("toggle").click();
    expect(secret.type).toBe("text");

    for (const [id, value] of [
      ["secret", "hunter2"],
      ["title", "hello"],
    ] as const) {
      const field = byId(id) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await delay(600);

    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).toContain("hello");
    expect(stored).not.toContain("hunter2");
  });

  it("number-input lets a new host describe a field the server moves without its old wording", async () => {
    const page = (moved: boolean, description = "") => {
      const field = `<input id="field" type="number" value="5" aria-label="Quantity"
        data-stimeo--number-input-target="input"${description}>`;
      return `<div id="former" data-controller="stimeo--number-input">${moved ? "" : field}</div>
        <div id="next" data-controller="stimeo--number-input">${moved ? field : ""}
          <button type="button" id="more" data-stimeo--number-input-target="increment"
                  data-action="click->stimeo--number-input#increment">More</button></div>`;
    };
    await start(page(false, ' aria-valuetext="Five boxes"'), {
      "number-input": NumberInputController,
    });
    const field = byId("field") as HTMLInputElement;
    expect(field.getAttribute("aria-valuetext")).toBe("Five boxes");

    await morph(page(true));
    expect(byId("field")).toBe(field);
    expect(field.parentElement).toBe(byId("next"));
    expect(field.getAttribute("aria-valuetext")).toBe("5");
    byId("more").click();
    expect(field.getAttribute("aria-valuetext")).toBe("6");

    await morph(page(false));
    expect(byId("field")).toBe(field);
    expect(field.parentElement).toBe(byId("former"));
    expect(field.getAttribute("aria-valuetext")).toBe(field.value);
  });

  it("number-input leaves the server's value text, also when it repeats the generated one", async () => {
    const page = (text = "") => `
      <div data-controller="stimeo--number-input">
        <input id="field" type="number" value="5" aria-label="Quantity"${text}
               data-stimeo--number-input-target="input">
      </div>`;
    await start(page(), { "number-input": NumberInputController });
    expect(byId("field").getAttribute("aria-valuetext")).toBe("5");

    await morph(page(' aria-valuetext="5"'));
    await leave(byId("field"), "number-input");

    expect(byId("field").getAttribute("aria-valuetext")).toBe("5");
  });

  it("password-strength leaves the server's value text, also when it repeats the generated one", async () => {
    const page = (text = "") => `
      <div data-controller="stimeo--password-strength"
           data-stimeo--password-strength-value-text-value="Score {score}">
        <input id="password" type="password" value="abc" aria-label="Password"
               data-stimeo--password-strength-target="input">
        <div id="meter" role="meter" aria-label="Strength"${text}
             data-stimeo--password-strength-target="meter"></div>
      </div>`;
    await start(page(), { "password-strength": PasswordStrengthController });
    const generated = byId("meter").getAttribute("aria-valuetext");
    expect(generated).toMatch(/^Score \d$/);

    await morph(page(` aria-valuetext="${generated}"`));
    application.unload("stimeo--password-strength");

    expect(byId("meter").getAttribute("aria-valuetext")).toBe(generated);
  });

  it.each([
    {
      name: "toggle-group",
      controller: ToggleGroupController,
      attribute: "aria-pressed",
      page: (state: string) => `
        <div role="group" aria-label="Style" data-controller="stimeo--toggle-group">
          <button id="item" type="button" aria-pressed="${state}" data-value="bold"
                  data-action="click->stimeo--toggle-group#toggle"
                  data-stimeo--toggle-group-target="item">Bold</button>
        </div>`,
    },
    {
      name: "radio-group",
      controller: RadioGroupController,
      attribute: "aria-checked",
      page: (state: string) => `
        <div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
          <div id="item" role="radio" aria-checked="${state}" data-value="pro"
               data-action="click->stimeo--radio-group#select"
               data-stimeo--radio-group-target="radio">Pro</div>
        </div>`,
    },
    {
      name: "listbox",
      controller: ListboxController,
      attribute: "aria-selected",
      page: (state: string) => `
        <div data-controller="stimeo--listbox">
          <button id="trigger" type="button" data-stimeo--listbox-target="trigger">Pick</button>
          <ul role="listbox" aria-label="Fruit" data-stimeo--listbox-target="list" hidden>
            <li id="item" role="option" aria-selected="${state}" data-value="kiwi"
                data-action="click->stimeo--listbox#select"
                data-stimeo--listbox-target="option">Kiwi</li>
          </ul>
        </div>`,
    },
  ])(
    "$name leaves the $attribute the server sends, also when it is what the user chose",
    async ({ name, controller, attribute, page }) => {
      await start(page("false"), { [name]: controller });
      byId("item").click();
      expect(byId("item").getAttribute(attribute)).toBe("true");

      await morph(page("true"));
      expect(byId("item").getAttribute(attribute)).toBe("true");
      await leave(byId("item"), name);
      expect(byId("item").getAttribute(attribute)).toBe("true");
    },
  );

  it.each([
    ["Server text", "Server text"],
    ["Author text", "70%"],
  ])("progress shows the server's value text %j only when it is a new one", async (sent, shown) => {
    const page = (text: string) => `
        <div id="bar" role="progressbar" aria-label="Upload" aria-valuetext="${text}"
             data-controller="stimeo--progress" data-stimeo--progress-value-value="40"
             data-stimeo--progress-value-text-value="{percent}%"></div>`;
    await start(page("Author text"), { progress: ProgressController });
    expect(byId("bar").getAttribute("aria-valuetext")).toBe("40%");

    await morph(page(sent));
    byId("bar").setAttribute("data-stimeo--progress-value-value", "70");
    await tick();
    expect(byId("bar").getAttribute("aria-valuetext")).toBe(shown);
    application.unload("stimeo--progress");

    expect(byId("bar").getAttribute("aria-valuetext")).toBe(sent);
  });

  describe("a copy of the page taken earlier, as the new page", () => {
    it("progress goes on describing its value", async () => {
      const value = "data-stimeo--progress-value-value";
      await start(
        `<div id="bar" role="progressbar" aria-label="Upload" aria-valuetext="Author text"
              data-controller="stimeo--progress" ${value}="40"
              data-stimeo--progress-value-text-value="{percent}%"></div>`,
        { progress: ProgressController },
      );
      const text = () => byId("bar").getAttribute("aria-valuetext");
      const copy = byId("page").innerHTML;
      byId("bar").setAttribute(value, "60");
      await tick();
      expect(text()).toBe("60%");

      await morph(copy);
      expect(text()).toBe("40%");
      byId("bar").setAttribute(value, "70");
      await tick();
      expect(text()).toBe("70%");
      application.unload("stimeo--progress");

      expect(text()).toBe("Author text");
    });

    it("number-input goes on describing its quantity", async () => {
      await start(
        `<div data-controller="stimeo--number-input">
          <input id="field" type="number" value="5" aria-label="Quantity"
                 data-stimeo--number-input-target="input">
          <button id="more" type="button" data-stimeo--number-input-target="increment"
                  data-action="click->stimeo--number-input#increment">More</button>
        </div>`,
        { "number-input": NumberInputController },
      );
      const text = () => byId("field").getAttribute("aria-valuetext");
      const copy = byId("page").innerHTML;
      byId("more").click();
      expect(text()).toBe("6");

      await morph(copy);
      byId("more").click();

      expect(text()).toBe((byId("field") as HTMLInputElement).value);
      expect(text()).not.toBe("5");
    });

    it("radio-group leaves the state its author gave a choice the copy shows", async () => {
      const radio = (id: string) =>
        `<div id="${id}" role="radio" aria-checked="false" data-value="${id}"
              data-action="click->stimeo--radio-group#select"
              data-stimeo--radio-group-target="radio">${id}</div>`;
      await start(
        `<div role="radiogroup" aria-label="Plan" data-controller="stimeo--radio-group">
          ${radio("free")}${radio("pro")}
        </div>`,
        { "radio-group": RadioGroupController },
      );
      byId("pro").click();
      const copy = byId("page").innerHTML;
      byId("free").click();

      await morph(copy);
      expect(byId("pro").getAttribute("aria-checked")).toBe("true");
      await leave(byId("pro"), "radio-group");

      expect(byId("pro").getAttribute("aria-checked")).toBe("false");
    });
  });

  describe("an inline declaration", () => {
    const declared = (property: string) => {
      const { style } = byId("held");
      return [style.getPropertyValue(property), style.getPropertyPriority(property)];
    };
    const release = async () => {
      byId("held").removeAttribute("data-controller");
      await tick();
    };

    afterEach(() => {
      document.documentElement.removeAttribute("data-turbo-preview");
      vi.restoreAllMocks();
    });

    it("reading-progress leaves the server's progress on the article", async () => {
      const property = "--stimeo--reading-progress";
      const page = (value: string) =>
        `<article id="held" data-controller="stimeo--reading-progress" style="${property}: ${value}"></article>`;
      let top = 0;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
        () => ({ top, height: window.innerHeight + 1000, width: 100 }) as DOMRect,
      );
      const scrollTo = async (next: number) => {
        top = -next;
        window.dispatchEvent(new Event("scroll"));
        await delay(40);
      };
      await start(page("0.1"), { "reading-progress": ReadingProgressController });
      await scrollTo(250);
      expect(declared(property)).toEqual(["0.25", ""]);

      await morph(page("0.7 !important"));
      await scrollTo(500);
      expect(declared(property)).toEqual(["0.5", ""]);
      await release();

      expect(declared(property)).toEqual(["0.7", "important"]);
    });

    it("scroll-area leaves the server's progress on its element", async () => {
      const property = "--stimeo--scroll-progress";
      const page = (value: string) => `
        <div id="held" data-controller="stimeo--scroll-area" style="${property}: ${value}">
          <div data-stimeo--scroll-area-target="viewport" aria-label="Log">lines</div>
        </div>`;
      for (const [name, size] of Object.entries({ scrollHeight: 300, clientHeight: 100 })) {
        vi.spyOn(HTMLElement.prototype, name as "scrollHeight", "get").mockReturnValue(size);
      }
      vi.spyOn(Element.prototype, "scrollTop", "get").mockReturnValue(50);
      await start(page("0.1"), { "scroll-area": ScrollAreaController });
      expect(declared(property)).toEqual(["0.25", ""]);

      await morph(page("0.7 !important"));
      expect(declared(property)).toEqual(["0.25", ""]);
      await release();

      expect(declared(property)).toEqual(["0.7", "important"]);
    });

    it("preview-guard leaves the server's visibility once the preview is over", async () => {
      const page = (value: string) =>
        `<p id="held" data-controller="stimeo--preview-guard" style="visibility: ${value}">1,234</p>`;
      await start(page("visible"), { "preview-guard": PreviewGuardController });
      document.documentElement.setAttribute("data-turbo-preview", "");
      await tick();
      expect(declared("visibility")).toEqual(["hidden", ""]);

      await morph(page("collapse !important"));
      expect(declared("visibility")).toEqual(["hidden", ""]);
      document.documentElement.removeAttribute("data-turbo-preview");
      await tick();

      expect(declared("visibility")).toEqual(["collapse", "important"]);
    });
  });
});
