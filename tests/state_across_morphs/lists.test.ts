import { describe, expect, it } from "vitest";
import { ComboboxController } from "../../src/controllers/combobox_controller";
import { ListboxController } from "../../src/controllers/listbox_controller";
import { MultiSelectController } from "../../src/controllers/multi_select_controller";
import {
  cleanUpMorphPage,
  events,
  listen,
  morphs,
  refresh,
  start,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { describePicker, pickerOf } from "../helpers/multi_picker";
import {
  byPlace,
  closed,
  fruits,
  input,
  type ListPage,
  list,
  named,
  optionAttributes,
  options,
  popup,
  released,
  type,
} from "../helpers/option_lists";
import { tick } from "../helpers/timing";

/**
 * Lists of choices across Turbo morphs. The input or button that owns the popup says whether it
 * is open, so the popup stays open while that element stands for the same item, whatever the
 * server renders into the list. A choice that was made is a form value and follows the server.
 */

cleanUpMorphPage();

describe("combobox across Turbo morphs", () => {
  const combobox = (page: ListPage = {}) => {
    const { value = "", id = "fruit", expanded = false } = page;
    const items = (page.options ?? fruits).map(
      (name, index) => `<li ${optionAttributes(page, name, index)}
        data-stimeo--combobox-target="option">${name}</li>`,
    );
    return `<div data-controller="stimeo--combobox">
      <input ${id ? `id="${id}"` : ""} name="fruit" role="combobox" aria-label="Fruit"
        aria-expanded="${expanded}" aria-controls="fruits" value="${value}"
        data-stimeo--combobox-target="input"
        data-action="input->stimeo--combobox#filter keydown->stimeo--combobox#onKeydown
          click->stimeo--combobox#open">
      <ul id="fruits" role="listbox" hidden data-stimeo--combobox-target="list">${items.join("")}</ul>
      <p id="none" hidden data-stimeo--combobox-target="empty">None <button type="button">Add</button></p>
    </div>`;
  };
  const begin = async (page: ListPage = {}) => {
    await start(combobox(page), { combobox: ComboboxController });
    listen("change", "stimeo--combobox:selected");
  };

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it("keeps the popup, the query and the active option", async () => {
      await begin();
      type("ap");
      press(input(), "ArrowDown");
      press(input(), "ArrowDown");
      const open = {
        expanded: "true",
        shown: ["apple", "apricot"],
        active: ["apricot", "apricot"],
      };
      expect(popup()).toEqual(open);
      await morph(combobox());
      expect([popup(), input().value, events]).toEqual([open, "ap", []]);
      press(input(), "Enter");
      expect(input().value).toBe("apricot");
      expect(popup()).toEqual(closed);
      expect(events).toEqual(["change null", 'selected {"value":"apricot","reason":"user"}']);
    });

    it("chooses nothing out of sight where the input stands for another item", async () => {
      await begin();
      type("ap");
      press(input(), "ArrowDown");
      await morph(combobox({ value: "Pine", id: "wood", options: ["pine", "oak"] }));
      expect([popup(), input().value]).toEqual([closed, "Pine"]);
      input().focus();
      press(input(), "Enter");
      expect([input().value, events]).toEqual(["Pine", []]);
    });

    it("closes an input without an id", async () => {
      await begin({ id: null });
      type("ap");
      press(input(), "ArrowDown");
      await morph(combobox({ id: null }));
      expect([popup(), input().value]).toEqual([closed, ""]);
      press(input(), "Enter");
      expect([input().value, events]).toEqual(["", []]);
    });

    it("filters the options the server renders now, and drops an active one that went", async () => {
      await begin();
      type("ap");
      press(input(), "ArrowDown");
      await morph(combobox({ options: ["grape", "banana", "apricot"] }));
      expect(popup()).toEqual({ expanded: "true", shown: ["grape", "apricot"], active: [null] });
    });

    it("follows the server's text once a choice is made", async () => {
      await begin({ value: "banana" });
      type("ap");
      press(input(), "ArrowDown");
      press(input(), "Enter");
      expect(input().value).toBe("apple");
      events.length = 0;
      await morph(combobox({ value: "banana" }));
      expect([popup(), input().value, events]).toEqual([closed, "banana", []]);
    });

    it("keeps the empty state and the focus in it", async () => {
      await begin();
      type("zz");
      query("#none button").focus();
      input().dispatchEvent(new Event("focusin", { bubbles: true }));
      expect(byId("none").hidden).toBe(false);
      const { activeElement } = document;
      await morph(combobox());
      expect(input().getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(activeElement);
    });
  });

  it.each(released)("leaves the text to the server that renders %s", async (_, change) => {
    await begin();
    type("ap");
    await tick();
    await refresh(change(combobox({ value: "pine" })));
    expect(input().value).toBe("pine");
  });

  it("shows a region again that is no empty region any more", async () => {
    await start(combobox().replace('id="none" hidden', 'id="none"'), {
      combobox: ComboboxController,
    });
    const region = byId("none");
    expect(region.hidden).toBe(true);
    region.removeAttribute("data-stimeo--combobox-target");
    await tick();
    expect(region.hidden).toBe(false);
  });

  it("follows an open state the server changes", async () => {
    await begin();
    type("ap");
    await refresh(combobox({ expanded: true }));
    expect(popup()).toMatchObject({ expanded: "true", shown: ["apple", "apricot"] });
    await refresh(combobox());
    expect(popup()).toEqual(closed);
  });

  it("keeps the popup of an input that took another's place before the morph", async () => {
    await begin();
    type("ap");
    const next = input().cloneNode() as HTMLInputElement;
    next.id = "wood";
    input().replaceWith(next);
    await tick();
    expect(popup().expanded).toBe("true");
    await refresh(combobox({ id: "wood" }));
    expect(popup().expanded).toBe("true");
  });

  it("drops the active option once its element stands for another one", async () => {
    await begin({ optionId: byPlace });
    type("ap");
    press(input(), "ArrowDown");
    await refresh(combobox({ optionId: byPlace, options: ["grape", "apple"] }));
    expect(popup()).toEqual({ ...closed, expanded: "true", shown: ["grape", "apple"] });
  });

  it("stays closed where the page hid the list before the morph", async () => {
    await begin();
    type("ap");
    list().hidden = true;
    await tick();
    await refresh(combobox());
    expect(popup()).toEqual(closed);
  });

  it("chooses nothing with Enter in a popup the page hid", async () => {
    await begin();
    type("ap");
    press(input(), "ArrowDown");
    list().hidden = true;
    press(input(), "Enter");
    expect([input().value, events]).toEqual(["ap", []]);
  });

  it("lets any form of the page submit while it has no input", async () => {
    await begin();
    input().remove();
    await tick();
    const submit = new CustomEvent("turbo:submit-start");
    expect(() => document.dispatchEvent(submit)).not.toThrow();
  });
});

/** The name a remote combobox shows and the ID it submits belong together at any time. */
describe.each([
  ["hidden", 'type="hidden"'],
  ["of text", 'type="text" hidden'],
])("the name and the ID of a remote combobox, with a field %s", (_, type_) => {
  interface Choice {
    readonly name?: string;
    readonly id?: string;
    /** The `id` of the field's element, `null` for none. */
    readonly field?: string | null;
    readonly wrapped?: boolean;
  }
  const remote = ({ name = "Apple", id = "1", field = "fruit-id", wrapped }: Choice = {}) => {
    const target = "data-stimeo--combobox-target";
    const submitted = `<input ${field === null ? "" : `id="${field}"`} ${type_} name="fruit_id"
      value="${id}" ${target}="field">`;
    return `<form><div id="picker" data-controller="stimeo--combobox"
        data-stimeo--combobox-source-url-value="/fruits">
      <input id="fruit" role="combobox" aria-label="Fruit" aria-expanded="false" value="${name}"
        ${target}="input" data-action="input->stimeo--combobox#filter">
      ${wrapped ? `<span>${submitted}</span>` : submitted}
      <ul id="fruits" role="listbox" hidden ${target}="list"></ul></div></form>
      <button type="button" id="outside">Next</button>`;
  };
  const begin = async (page: Choice = {}) => {
    await start(remote(page), { combobox: ComboboxController });
    listen("change", "stimeo--combobox:selected");
  };
  const form = () => query<HTMLFormElement>("form");
  const field = () => query<HTMLInputElement>('[name="fruit_id"]');
  const pair = () => [input().value, new FormData(form()).get("fruit_id")];
  const reset = async () => {
    form().reset();
    await tick();
  };
  const banana = { name: "Banana", id: "2" };

  it.each([
    ["a query, which has none", "Ap", ""],
    ["the name it belongs to", "Apple", "1"],
  ])("keeps the ID beside %s as the server moves the component", async (_, text, id) => {
    await begin();
    const picker = byId("picker");
    type(text);
    for (const page of [banana, {}, banana]) {
      await refresh(`<section>${remote(page)}</section>`);
      expect(byId("picker")).toBe(picker);
      expect(pair()).toEqual([text, id]);
    }
    expect(events).toEqual([]);
  });

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it("keeps an ID away that the typing cleared, also under the name it had", async () => {
      await begin();
      type("Applex");
      type("Apple");
      expect(pair()).toEqual(["Apple", ""]);
      for (const page of [{}, banana, banana]) {
        await morph(remote(page));
        expect(pair()).toEqual(["Apple", ""]);
      }
      type("Apple");
      expect(pair()).toEqual(["Apple", ""]);
      expect(events).toEqual([]);
    });

    it("keeps the ID of a name pasted over itself", async () => {
      await begin();
      type("Apple");
      for (const page of [{}, banana, banana]) {
        await morph(remote(page));
        expect(pair()).toEqual(["Apple", "1"]);
      }
      type("Apples");
      expect(pair()).toEqual(["Apples", ""]);
    });

    it("brings the server's pair once the typing is over", async () => {
      await begin();
      type("Ap");
      byId("outside").focus();
      await tick();
      await morph(remote(banana));
      expect(pair()).toEqual(["Banana", "2"]);
      type("Banana");
      expect(pair()).toEqual(["Banana", "2"]);
    });
  });

  it.each([
    ["with another id", { field: "fruit-id-2" }],
    ["without an id", { field: null }],
    ["in a wrapper", { wrapped: true }],
  ])("keeps the ID of the text being typed in a field the server renders %s", async (_, page) => {
    await begin();
    type("Ap");
    await refresh(remote({ ...banana, ...page }));
    expect(pair()).toEqual(["Ap", ""]);
    type("Ap");
    expect(pair()).toEqual(["Ap", ""]);

    await begin();
    type("Apple");
    await refresh(remote({ ...banana, ...page }));
    expect(pair()).toEqual(["Apple", "1"]);
  });

  it("keeps the ID of the text being typed in a field the page swaps", async () => {
    await begin();
    type("Ap");
    const swap = async (id: string) => {
      const next = field().cloneNode() as HTMLInputElement;
      next.id = `fruit-id-${id}`;
      next.value = id;
      field().replaceWith(next);
      await tick();
    };
    await swap("2");
    expect(pair()).toEqual(["Ap", ""]);
    byId("outside").focus();
    await swap("3");
    expect(pair()).toEqual(["Ap", "3"]);

    await begin();
    type("Apple");
    await swap("2");
    expect(pair()).toEqual(["Apple", "1"]);
  });

  it("takes no text for the name of the ID that comes while the user types", async () => {
    await begin();
    type("Apple");
    input().value = "Cherry";
    await refresh(remote());
    expect(pair()).toEqual(["Cherry", "1"]);
    type("Cherry");
    expect(pair()).toEqual(["Cherry", ""]);
  });

  it("keeps the ID of the text being typed in a field that comes later, or comes first", async () => {
    await begin();
    type("Ap");
    const next = field().cloneNode() as HTMLInputElement;
    next.value = "2";
    field().remove();
    await tick();
    input().after(next);
    await tick();
    expect(pair()).toEqual(["Ap", ""]);
    const first = next.cloneNode() as HTMLInputElement;
    first.value = "3";
    next.before(first);
    await tick();
    expect([first.value, next.value]).toEqual(["", ""]);
  });

  it("forgets the ID a morph found once the page cancels it and the typing goes on", async () => {
    await begin();
    type("Apple");
    const cancel = (event: Event) => event.preventDefault();
    document.addEventListener("turbo:before-morph-element", cancel);
    await refresh(remote(banana));
    document.removeEventListener("turbo:before-morph-element", cancel);
    expect(pair()).toEqual(["Apple", "1"]);
    type("Apples");
    await refresh(remote(banana));
    expect(pair()).toEqual(["Apples", ""]);
  });

  it("submits the pair of the server for an input of another item", async () => {
    await begin();
    type("Ap");
    await refresh(remote(banana).replace('id="fruit"', 'id="fruit-2"'));
    expect(pair()).toEqual(["Banana", "2"]);
    type("Banana");
    expect(pair()).toEqual(["Banana", "2"]);
  });

  describe("a reset of the form", () => {
    it("brings the name back with its ID while another is being typed", async () => {
      await begin();
      type("Ap");
      expect(pair()).toEqual(["Ap", ""]);
      await reset();
      expect(pair()).toEqual(["Apple", "1"]);
      expect(events).toEqual([]);
      type("Apple");
      expect(pair()).toEqual(["Apple", "1"]);
      type("Ap");
      await reset();
      expect(pair()).toEqual(["Apple", "1"]);
    });

    it("ends the text being typed, which the next morph replaces", async () => {
      await begin();
      type("Ap");
      await reset();
      await refresh(remote(banana));
      expect(pair()).toEqual(["Banana", "2"]);
    });

    it("brings back the pair the server rendered last", async () => {
      await begin();
      await refresh(remote(banana));
      type("Ban");
      await reset();
      expect(pair()).toEqual(["Banana", "2"]);
      type("Ban");
      await refresh(remote({ name: "Cherry", id: "3" }));
      expect(pair()).toEqual(["Ban", ""]);
      await reset();
      expect(pair()).toEqual(["Cherry", "3"]);
    });

    it("brings the pair back on a page restored from the cache", async () => {
      await begin();
      type("Ap");
      byId("outside").focus();
      await start(byId("page").innerHTML, { combobox: ComboboxController });
      await reset();
      expect(pair()).toEqual(["Apple", "1"]);
    });
  });
});

describePicker("multi-select", MultiSelectController, true);

describe("the empty region of multi-select across Turbo morphs", () => {
  it("keeps the empty state and the focus in it, and gives the region back", async () => {
    const picker = pickerOf("multi-select")().replace(
      "</div></form>",
      `<p id="none" data-stimeo--multi-select-target="empty">None <button type="button">Add</button></p></div></form>`,
    );
    await start(picker, { "multi-select": MultiSelectController });
    type("zz");
    const add = query("#none button");
    add.focus();
    await refresh(picker);
    expect([byId("none").hidden, input().value]).toEqual([false, "zz"]);
    expect(document.activeElement).toBe(add);
    type("ap");
    expect(byId("none").hidden).toBe(true);
    byId("none").removeAttribute("data-stimeo--multi-select-target");
    await tick();
    expect(byId("none").hidden).toBe(false);
  });
});

describe("listbox across Turbo morphs", () => {
  const listbox = (page: ListPage & { readonly chosen?: string } = {}) => {
    const { id = "fruit", expanded = false, chosen } = page;
    const items = (page.options ?? fruits).map(
      (each, index) => `<li ${optionAttributes(page, each, index)}
        aria-selected="${each === chosen}" data-stimeo--listbox-target="option"
        data-action="click->stimeo--listbox#select">${each}</li>`,
    );
    return `<div data-controller="stimeo--listbox">
      <button type="button" ${id ? `id="${id}"` : ""} role="combobox" aria-label="Fruit"
        aria-haspopup="listbox" aria-expanded="${expanded}" aria-controls="fruits"
        data-stimeo--listbox-target="trigger"
        data-action="click->stimeo--listbox#toggle keydown->stimeo--listbox#onTriggerKeydown"
        ><span data-stimeo--listbox-target="value">${chosen ?? "Choose"}</span></button>
      <ul id="fruits" role="listbox" hidden data-stimeo--listbox-target="list">${items.join("")}</ul>
      <input type="hidden" name="fruit" value="${chosen ?? ""}" data-stimeo--listbox-target="field">
    </div>`;
  };
  const trigger = () => query<HTMLElement>('[role="combobox"]');
  const begin = async (page: Parameters<typeof listbox>[0] = {}) => {
    await start(listbox(page), { listbox: ListboxController });
    listen("change", "stimeo--listbox:change", "stimeo--listbox:reconcile");
    trigger().focus();
    press(trigger(), "Enter");
    press(trigger(), "ArrowDown");
  };
  const shown = () => popup("[data-active]");
  const open = { expanded: "true", shown: fruits, active: ["apricot", "apricot"] };
  const chosen = () => [
    trigger().textContent,
    query<HTMLInputElement>("input").value,
    named(options().filter((each) => each.getAttribute("aria-selected") === "true")),
  ];

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it("keeps the popup and the active option", async () => {
      await begin();
      expect(shown()).toEqual(open);
      await morph(listbox());
      expect([shown(), events]).toEqual([open, []]);
      expect(document.activeElement).toBe(trigger());
      press(trigger(), "Enter");
      expect(chosen()).toEqual(["apricot", "apricot", ["apricot"]]);
    });

    it("closes where the trigger stands for another item, or has no id", async () => {
      await begin();
      await morph(listbox({ id: "wood", options: ["pine", "oak"] }));
      expect(shown()).toEqual(closed);
      press(trigger(), "Enter");
      press(trigger(), "ArrowDown");
      expect(shown()).toMatchObject({ shown: ["pine", "oak"], active: ["oak", "oak"] });
      await morph(listbox({ id: null }));
      expect(shown()).toEqual(closed);
    });

    it("follows the server's choice while the popup stays open", async () => {
      await begin({ chosen: "apple" });
      press(trigger(), "Enter");
      press(trigger(), "Enter");
      expect(chosen()).toEqual(["apricot", "apricot", ["apricot"]]);
      events.length = 0;
      await morph(listbox({ chosen: "apple" }));
      expect(chosen()).toEqual(["apple", "apple", ["apple"]]);
      expect(events).toEqual([expect.stringMatching(/^reconcile .*"value":"apple"/)]);
      expect(shown()).toEqual(open);
    });

    it("moves to the option beside an active one the server left out", async () => {
      await begin();
      await morph(listbox({ options: ["apple", "banana"] }));
      expect(shown()).toMatchObject({ expanded: "true", active: ["banana", "banana"] });
    });
  });

  it("follows an open state the server changes", async () => {
    await begin();
    press(trigger(), "Escape");
    await refresh(listbox({ expanded: true, chosen: "banana" }));
    expect(shown()).toEqual({ expanded: "true", shown: fruits, active: ["banana", "banana"] });
    await refresh(listbox());
    expect(shown()).toEqual(closed);
  });

  it("keeps the popup of a trigger that took another's place before the morph", async () => {
    await begin();
    const next = trigger().cloneNode(true) as HTMLElement;
    next.id = "wood";
    trigger().replaceWith(next);
    await tick();
    expect(shown().expanded).toBe("true");
    await refresh(listbox({ id: "wood" }));
    expect(shown()).toEqual(open);
  });

  it("stays closed where the page hid the list before the morph", async () => {
    await begin();
    list().hidden = true;
    await tick();
    await refresh(listbox());
    expect(shown()).toEqual(closed);
  });

  it("keeps an active option without an id, by its value", async () => {
    const optionId = () => "";
    await begin({ optionId });
    const active = [null, "apricot"];
    expect(shown()).toEqual({ ...open, active });
    await refresh(listbox({ optionId, options: ["apricot", "apple"] }));
    expect(shown()).toEqual({ expanded: "true", shown: ["apricot", "apple"], active });
  });

  it("starts over at the choice once the active option's element stands for another", async () => {
    const page = { optionId: byPlace, options: ["pear", "grape", "fig"] };
    await begin({ optionId: byPlace });
    await refresh(listbox({ ...page, chosen: "fig" }));
    expect(shown()).toEqual({ expanded: "true", shown: page.options, active: ["fig", "fig"] });
  });
});
