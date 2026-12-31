import { describe, expect, it } from "vitest";
import { CharacterCounterController } from "../../src/controllers/character_counter_controller";
import { FormFieldController } from "../../src/controllers/form_field_controller";
import { FormValidationController } from "../../src/controllers/form_validation_controller";
import {
  cleanUpMorphPage,
  connected,
  events,
  listen,
  morphs,
  refresh,
  start,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/**
 * What a form says about its fields, across Turbo morphs. The values are the server's, and so is
 * what is said about them; how the fields hang together is the component's, and stays.
 */

cleanUpMorphPage();

describe("character-counter across Turbo morphs", () => {
  interface Page {
    readonly text: string;
    /** What the server renders for the validity of the field, `null` for nothing. */
    readonly invalid: string | null;
    /** Whether a form field describes the same control. */
    readonly inField?: boolean;
  }
  const counter = ({ text, invalid, inField = false }: Page) => {
    const count = "data-stimeo--character-counter";
    return `<div ${inField ? 'data-controller="stimeo--form-field"' : ""}>
      <div data-controller="stimeo--character-counter" ${count}-max-value="5">
        <textarea id="text" aria-label="Message" ${count}-target="input"
          data-stimeo--form-field-target="control"
          ${invalid === null ? "" : `aria-invalid="${invalid}"`}>${text}</textarea>
        <span ${count}-target="output"></span>
      </div></div>`;
  };
  const text = () => byId("text") as HTMLTextAreaElement;
  const type = (value: string) => {
    text().value = value;
    text().dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const begin = (page: Page) =>
    start(counter(page), {
      "character-counter": CharacterCounterController,
      "form-field": FormFieldController,
    });
  const shown = () => [
    query('[data-controller="stimeo--character-counter"]').hasAttribute("data-over-limit"),
    text().getAttribute("aria-invalid"),
  ];

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it.each<[string, Omit<Page, "text">]>([
      ["nothing about the field", { invalid: null }],
      ["the field as valid", { invalid: "false" }],
      ["the field as valid, in a form field", { invalid: "false", inField: true }],
    ])("matches the count where the server renders %s", async (_, page) => {
      const valid = page.inField ? "false" : page.invalid;
      await begin({ ...page, text: "too long" });
      for (const _ of [1, 2]) {
        await morph(counter({ ...page, text: "too long" }));
        expect(shown()).toEqual([true, "true"]);
      }
      await morph(counter({ ...page, text: "ok" }));
      expect(shown()).toEqual([false, valid]);
      type("too long");
      expect(shown()).toEqual([true, "true"]);
      type("ok");
      expect(shown()).toEqual([false, valid]);
    });
  });

  it("leaves a value the page writes itself, until a morph", async () => {
    const page = counter({ text: "too long", invalid: null });
    await start(page, { "character-counter": CharacterCounterController });
    text().setAttribute("aria-invalid", "spelling");
    type("too long again");
    expect(shown()).toEqual([true, "spelling"]);
    await refresh(page);
    expect(shown()).toEqual([true, "true"]);
  });
});

describe("form-field across Turbo morphs", () => {
  const part = (name: string) => `data-stimeo--form-field-target="${name}"`;
  interface Field {
    /** Whether the texts have ids of the author's. */
    readonly ids?: boolean;
    readonly error?: string | null;
    readonly control?: boolean;
  }
  const field = ({ ids = true, error = "", control = true }: Field = {}) => {
    const id = (name: string) => (ids ? `id="${name}"` : "");
    const region = `<p class="error" ${id("wrong")} ${error ? "" : "hidden"} ${part("error")}>${error}</p>`;
    return `<div id="field" data-controller="stimeo--form-field">
      <label for="email">Email</label>
      ${control ? `<input id="email" aria-describedby="more" ${part("control")}>` : ""}
      <p class="hint" ${id("hint")} ${part("description")}>Hint</p>
      ${error === null ? "" : region}
    </div><p id="more">More</p>`;
  };
  const begin = async (page: Field = {}) => {
    await start(field(page), { "form-field": FormFieldController });
    listen("stimeo--form-field:validate");
  };
  const controller = () => connected<FormFieldController>(byId("field"), "form-field");
  const said = (attribute: string) =>
    (byId("email").getAttribute(attribute) ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? "nothing");
  const isInvalid = () => byId("field").hasAttribute("data-stimeo--form-field-invalid");
  const shown = () => ({
    invalid: [isInvalid(), byId("email").getAttribute("aria-invalid")],
    described: said("aria-describedby"),
    error: said("aria-errormessage"),
  });
  const valid = { invalid: [false, "false"], described: ["More", "Hint"], error: [] };
  const wrong = (message: string) => ({
    invalid: [true, "true"],
    described: ["More", "Hint", message],
    error: [message],
  });

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it.each([true, false])(
      "keeps the texts with the control, ids of the author's: %s",
      async (ids) => {
        await begin({ ids });
        expect(shown()).toEqual(valid);
        for (const _ of [1, 2]) await morph(field({ ids }));
        expect(shown()).toEqual(valid);
        await morph(field({ ids, error: "Taken" }));
        expect(shown()).toEqual(wrong("Taken"));
        await morph(field({ ids }));
        expect([shown(), events]).toEqual([valid, []]);
      },
    );

    it.each([
      ["a region for it", "" as string | null],
      ["no region for it", null],
    ])("drops an error about the text the user typed, with %s", async (_, error) => {
      await begin({ error });
      controller().setError("Too short");
      expect(shown()).toEqual(
        error === null ? { ...valid, invalid: [true, "true"] } : wrong("Too short"),
      );
      events.length = 0;
      await morph(field({ error }));
      expect([shown(), events]).toEqual([valid, []]);
    });
  });

  it("keeps an error while only the description is rendered again", async () => {
    await begin({ error: null });
    controller().setError("Too short");
    morphElement(query(".hint"), byId("hint").cloneNode(true) as HTMLElement);
    await tick();
    expect(shown().invalid).toEqual([true, "true"]);
  });

  describe("where only the control is rendered again", () => {
    /** Morphs the parts `selectors` name into what `page` has of them, each on its own. */
    const refreshParts = async (page: string, ...selectors: string[]) => {
      const rendered = document.createElement("main");
      rendered.innerHTML = page;
      for (const each of selectors) morphElement(query(each), query(each, rendered));
      await tick();
    };

    it("drops an error with its message", async () => {
      await begin();
      controller().setError("Too short");
      events.length = 0;
      await refreshParts(field(), "#email");
      expect([shown(), byId("wrong").hidden, byId("wrong").textContent, events]).toEqual([
        valid,
        true,
        "",
        [],
      ]);
      controller().setError("Too short");
      expect(shown()).toEqual(wrong("Too short"));
    });

    it("hides a message of the author's again that the error showed", async () => {
      const page = field().replace("></p>", ">Needed</p>");
      await start(page, { "form-field": FormFieldController });
      controller().setError();
      expect(shown()).toEqual(wrong("Needed"));
      await refreshParts(page, "#email");
      expect([shown(), byId("wrong").hidden, byId("wrong").textContent]).toEqual([
        valid,
        true,
        "Needed",
      ]);
    });

    it("keeps the message once the server renders the same one with it", async () => {
      await begin();
      controller().setError("Too short");
      await refreshParts(field({ error: "Too short" }), "#email", "#wrong");
      expect([shown(), byId("wrong").hidden]).toEqual([wrong("Too short"), false]);
      await refreshParts(field({ error: "Too short" }), "#email");
      expect(shown()).toEqual(wrong("Too short"));
    });

    it("goes by what that morph renders, not one before it", async () => {
      await begin();
      controller().setError("Too short");
      await refresh(field());
      controller().setError("Too long");
      await refreshParts(field(), "#email");
      expect([shown(), byId("wrong").textContent]).toEqual([valid, ""]);

      controller().setError("Too short");
      byId("wrong").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      query("main").append(query("[data-controller]"));
      await tick();
      expect(shown()).toEqual(wrong("Too short"));
      await refreshParts(field(), "#email");
      expect([shown(), byId("wrong").textContent]).toEqual([valid, ""]);
    });

    it("leaves an error the server showed before", async () => {
      await begin({ error: "Taken" });
      await refreshParts(field({ error: "Taken" }), "#email");
      expect(shown()).toEqual(wrong("Taken"));
    });

    it("leaves what the page wrote over the message", async () => {
      await begin();
      controller().setError("Too short");
      byId("wrong").textContent = "Ours";
      await refreshParts(field(), "#email");
      expect(byId("wrong").textContent).toBe("Ours");
    });
  });

  it("drops an error of a field without a control", async () => {
    await begin({ control: false });
    controller().setError("Too short");
    byId("wrong").textContent = "";
    await tick();
    expect(isInvalid()).toBe(true);
    await refresh(field({ control: false }));
    expect(isInvalid()).toBe(false);
  });

  it("drops an error where the morph moves the field", async () => {
    const page = (first: string, second: string) =>
      `<div id="first">${first}</div><div id="second">${second}</div>`;
    await start(page(field({ error: null }), ""), { "form-field": FormFieldController });
    controller().setError("Too short");
    const host = byId("field");
    await refresh(page("", field({ error: null })));
    expect([byId("second").firstElementChild, shown()]).toEqual([host, valid]);
  });
});

describe("form-validation across Turbo morphs", () => {
  const form = ({ authored = false, value = "" } = {}) => `
    <form id="form" ${authored ? "novalidate" : ""} data-controller="stimeo--form-validation">
      <input id="name" value="${value}" data-stimeo--form-validation-disallow="whitespace">
      <button>Save</button>
    </form>`;
  const begin = (page = {}) => start(form(page), { "form-validation": FormValidationController });
  const name = () => byId("name") as HTMLInputElement;
  const leave = () => {
    byId("form").setAttribute("data-controller", "");
    return tick();
  };

  it("keeps the browser's own bubbles off, and gives them back in the end", async () => {
    await begin();
    for (const _ of [1, 2]) await refresh(form());
    expect((byId("form") as HTMLFormElement).noValidate).toBe(true);
    await leave();
    expect((byId("form") as HTMLFormElement).noValidate).toBe(false);
  });

  it("leaves a novalidate the server renders to it", async () => {
    await begin();
    await refresh(form({ authored: true }));
    await leave();
    expect((byId("form") as HTMLFormElement).noValidate).toBe(true);
  });

  it.each(morphs)("drops its own error about a value that %s replaced", async (_, morph) => {
    await begin();
    name().value = "  ";
    connected<FormValidationController>(byId("form"), "form-validation").validate();
    expect(name().validity.customError).toBe(true);
    await morph(form());
    expect([name().value, name().validity.customError]).toEqual(["", false]);
    name().setCustomValidity("The page's own");
    await morph(form());
    expect(name().validationMessage).toBe("The page's own");
  });
});
