import type { ControllerConstructor } from "@hotwired/stimulus";
import { describe, expect, it } from "vitest";
import { events, listen, morphs, refresh, start } from "./component_morphs";
import { query } from "./dom";
import { press } from "./keyboard";
import {
  byPlace,
  closed,
  fruits,
  input,
  type ListPage,
  list,
  optionAttributes,
  options,
  popup,
  released,
  type,
} from "./option_lists";
import { tick } from "./timing";

/** What the server renders of a list from which several options are chosen. */
export interface PickerPage extends ListPage {
  readonly chosen?: readonly string[];
}

/** Renders the picker `name`, without `stimeo--`, in a form, which submits the choice. */
export const pickerOf = (name: string) => {
  const target = (part: string) => `data-stimeo--${name}-target="${part}"`;
  const chip = (value: string, label = value) => `<li data-value="${value}" ${target("tag")}>
    <span ${target("label")}>${label}</span>
    <button type="button" tabindex="-1" aria-label="Remove ${label}" ${target("remove")}>x</button></li>`;
  return (page: PickerPage = {}) => {
    const { value = "", id = "fruit", expanded = false, chosen = [] } = page;
    const items = (page.options ?? fruits).map(
      (each, index) => `<li ${optionAttributes(page, each, index)}
        aria-selected="${chosen.includes(each)}" ${target("option")}
        data-action="click->stimeo--${name}#toggleOption">${each}</li>`,
    );
    return `<form><div id="host" data-controller="stimeo--${name}"
        data-stimeo--${name}-name-value="fruits[]">
      <ul aria-label="Chosen" ${target("tags")}>${chosen.map((each) => chip(each)).join("")}</ul>
      <input ${id ? `id="${id}"` : ""} role="combobox" aria-label="Fruit"
        aria-expanded="${expanded}" aria-controls="fruits" value="${value}" ${target("input")}
        data-action="input->stimeo--${name}#filter keydown->stimeo--${name}#onKeydown
          click->stimeo--${name}#open">
      <ul id="fruits" role="listbox" aria-multiselectable="true" hidden ${target("list")}>${items.join("")}</ul>
      <div hidden ${target("fields")}></div>
      <template ${target("tagTemplate")}>${chip("", "").replace("Remove ", "Remove {label}")}</template>
    </div></form>`;
  };
};

/** The values of the chips, in order. */
export const chips = () =>
  [...document.querySelectorAll<HTMLElement>('ul[aria-label="Chosen"] li')].map(
    ({ dataset }) => dataset.value,
  );

/**
 * What a picker that shows each choice as a chip promises across Turbo morphs. `activatesFirst`
 * says whether opening its list makes the first option the active one.
 */
export const describePicker = (
  name: string,
  controller: ControllerConstructor,
  activatesFirst: boolean,
): void => {
  describe(`${name} across Turbo morphs`, () => {
    const picker = pickerOf(name);
    const begin = async (page: PickerPage = {}) => {
      await start(picker(page), { [name]: controller });
      listen(
        ...["change", "create", "filter", "reconcile"].map((type) => `stimeo--${name}:${type}`),
      );
    };
    const submitted = () => new FormData(query<HTMLFormElement>("form")).getAll("fruits[]");
    const shown = () => popup("[data-active]");

    describe.each(morphs)("a morph of %s", (_, morph) => {
      it("keeps the popup, the query and the active option", async () => {
        await begin();
        type("ap");
        press(input(), "ArrowDown");
        if (!activatesFirst) press(input(), "ArrowDown");
        const open = {
          expanded: "true",
          shown: ["apple", "apricot"],
          active: ["apricot", "apricot"],
        };
        expect(shown()).toEqual(open);
        events.length = 0;
        await morph(picker());
        expect([shown(), input().value, events]).toEqual([open, "ap", []]);
        press(input(), "Enter");
        expect([submitted(), chips()]).toEqual([["apricot"], ["apricot"]]);
      });

      it("chooses nothing out of sight where the input stands for another item", async () => {
        await begin();
        type("ap");
        press(input(), "ArrowDown");
        events.length = 0;
        await morph(picker({ id: "wood", options: ["pine", "oak"] }));
        expect([shown(), input().value]).toEqual([closed, ""]);
        input().focus();
        press(input(), "Enter");
        expect([submitted(), chips(), events]).toEqual([[], [], []]);
        expect(options().map((each) => each.hidden)).toEqual([false, false]);
      });

      it("closes an input without an id", async () => {
        await begin({ id: null });
        type("ap");
        press(input(), "ArrowDown");
        events.length = 0;
        await morph(picker({ id: null }));
        expect([shown(), input().value]).toEqual([closed, ""]);
        press(input(), "Enter");
        expect([submitted(), chips(), events]).toEqual([[], [], []]);
      });

      it("filters the options the server renders now", async () => {
        await begin();
        type("ap");
        press(input(), "ArrowDown");
        events.length = 0;
        await morph(picker({ options: ["grape", "banana", "apple"] }));
        expect(shown()).toMatchObject({ expanded: "true", shown: ["grape", "apple"] });
        expect(events).toEqual([]);
      });

      it("follows the server's choice while the popup stays open", async () => {
        await begin();
        type("ap");
        press(input(), "ArrowDown");
        press(input(), "Enter");
        expect(submitted()).toHaveLength(1);
        type("ap");
        events.length = 0;
        await morph(picker({ chosen: ["banana"] }));
        expect([submitted(), chips()]).toEqual([["banana"], ["banana"]]);
        expect(events).toEqual(['reconcile {"values":["banana"]}']);
        expect(shown()).toMatchObject({ expanded: "true", shown: ["apple", "apricot"] });
        const stops = [...document.querySelectorAll('ul[aria-label="Chosen"] button')];
        expect(stops.map((each) => each.getAttribute("tabindex"))).toEqual(["0"]);
      });
    });

    it("follows an open state the server changes", async () => {
      await begin();
      type("ap");
      await refresh(picker({ expanded: true }));
      expect(shown()).toMatchObject({ expanded: "true", shown: ["apple", "apricot"] });
      await refresh(picker());
      expect(shown()).toEqual(closed);
    });

    it("keeps the popup of an input that took another's place before the morph", async () => {
      await begin();
      type("ap");
      const next = input().cloneNode() as HTMLInputElement;
      next.id = "wood";
      input().replaceWith(next);
      await tick();
      expect(shown().expanded).toBe("true");
      await refresh(picker({ id: "wood" }));
      expect(shown().expanded).toBe("true");
    });

    it("stays closed where the page hid the list before the morph", async () => {
      await begin();
      type("ap");
      list().hidden = true;
      await tick();
      await refresh(picker());
      expect(shown()).toEqual(closed);
    });

    it("keeps the active option whose id it made, and the id", async () => {
      const optionId = () => "";
      await begin({ optionId });
      type("ap");
      press(input(), "ArrowDown");
      if (!activatesFirst) press(input(), "ArrowDown");
      const before = input().getAttribute("aria-activedescendant");
      await refresh(picker({ optionId }));
      expect(shown().active).toEqual(["apricot", "apricot"]);
      expect(input().getAttribute("aria-activedescendant")).toBe(before);
      await refresh(picker({ optionId, options: ["apricot", "apple"] }));
      expect(shown().active).toEqual(["apricot", "apricot"]);
    });

    describe.each([
      ["its id", {}, (html: string) => html],
      ["its data-value alone", { optionId: () => "" }, (html: string) => html],
      [
        "its text alone",
        { optionId: () => "" },
        (html: string) => html.replaceAll(/(role="option") data-value="[^"]*"/g, "$1"),
      ],
    ])("an active option told by %s", (_, page, told) => {
      it.each([
        ["the one ahead of it goes", ["apricot", "banana"], "apricot"],
        ["one comes ahead of it", ["acai", ...fruits], "apricot"],
        ["it goes itself", ["apple", "banana"], activatesFirst ? "apple" : null],
      ])("answers for no other option once %s", async (_, rendered, active) => {
        await start(told(picker(page)), { [name]: controller });
        input().click();
        press(input(), "ArrowDown");
        if (!activatesFirst) press(input(), "ArrowDown");
        expect(shown().active).toEqual(["apricot", "apricot"]);

        await refresh(told(picker({ ...page, options: rendered })));

        expect(shown().active).toEqual(active ? [active, active] : [null]);
        press(input(), "Enter");
        expect(submitted()).toEqual(active ? [active] : []);
      });
    });

    it("drops the active option once its element stands for another one", async () => {
      await begin({ optionId: byPlace });
      type("ap");
      press(input(), "ArrowDown");
      if (!activatesFirst) press(input(), "ArrowDown");
      await refresh(picker({ optionId: byPlace, options: ["grape", "apple"] }));
      const active = activatesFirst ? ["grape", "grape"] : [null];
      expect(shown()).toEqual({ expanded: "true", shown: ["grape", "apple"], active });
    });

    it("opens where the server renders the input as open", async () => {
      await begin();
      await refresh(picker({ expanded: true }));
      expect(shown()).toMatchObject({ expanded: "true", shown: fruits });
    });

    it.each([
      [
        "put ahead of the one before",
        (former: HTMLElement, next: HTMLElement) => former.before(next),
      ],
      [
        "left by the one before",
        async (former: HTMLElement, next: HTMLElement) => {
          former.after(next);
          await tick();
          former.remove();
        },
      ],
    ])("keeps the popup of an input %s", async (_, change) => {
      await begin();
      type("ap");
      press(input(), "ArrowDown");
      const next = input().cloneNode() as HTMLInputElement;
      next.id = "wood";
      next.removeAttribute("aria-activedescendant");
      next.setAttribute("aria-expanded", "false");
      const { active } = shown();
      await change(input(), next);
      await tick();
      expect(input()).toBe(next);
      expect(shown()).toMatchObject({ expanded: "true", active });
      for (const each of document.querySelectorAll("input:not(#wood)[role]")) each.remove();
      await refresh(picker({ id: "wood" }));
      expect(shown()).toMatchObject({ expanded: "true", active });
    });

    it("takes no option for the active one by a data-value both lack", async () => {
      const unvalued = (page: string) =>
        page
          .replaceAll(/ data-value="(apricot|banana)"/g, "")
          .replaceAll(/ id="(apple|apricot|banana)"/g, "");
      await start(unvalued(picker()), { [name]: controller });
      input().click();
      press(input(), "ArrowDown");
      if (!activatesFirst) press(input(), "ArrowDown");
      expect(shown().active).toEqual(["apricot", "apricot"]);
      options()[1]?.remove();
      await tick();
      expect(shown().active).toEqual(activatesFirst ? ["apple", "apple"] : [null]);
    });

    it("sends the focus of a chip the server left out to the input", async () => {
      await begin({ chosen: ["apple", "banana"] });
      const buttons = () => [...document.querySelectorAll<HTMLElement>("button")];
      buttons()[1]?.focus();
      await refresh(picker({ chosen: ["apple"] }));
      expect(document.activeElement).toBe(input());
      expect(shown()).toEqual(closed);
      buttons()[0]?.focus();
      await refresh(picker({ chosen: ["apple", "banana"] }));
      expect(document.activeElement).toBe(buttons()[0]);
      await refresh(picker());
      expect(document.activeElement).toBe(input());
    });

    it("sends the focus of a chip that stands for another item now to the input", async () => {
      await begin({ chosen: ["apple", "banana"] });
      const remove = query('ul[aria-label="Chosen"] button');
      remove.focus();
      await refresh(picker({ chosen: ["banana"] }));
      expect(remove.isConnected).toBe(true);
      expect(document.activeElement).toBe(input());
      expect(shown()).toEqual(closed);
    });

    it("keeps the focus in a chip the server gives an id", async () => {
      await begin({ chosen: ["apple"] });
      const remove = query('ul[aria-label="Chosen"] button');
      remove.focus();
      await refresh(
        picker({ chosen: ["apple"] }).replace("<li data-value", '<li id="tag" data-value'),
      );
      expect(remove.closest("li")?.id).toBe("tag");
      expect(document.activeElement).toBe(remove);
    });

    it.each([0, 1])("sends the focus of chip %i to the input as their row goes", async (at) => {
      const chosen = ["apple", "banana"];
      await begin({ chosen });
      document.querySelectorAll<HTMLElement>('ul[aria-label="Chosen"] button')[at]?.focus();
      const row = (tag: string) => (html: string) =>
        html.replace(/<ul (aria-label="Chosen".*?)<\/ul>/s, `<${tag} $1</${tag}>`);
      await refresh(row("ol")(picker({ chosen: ["apple"] })));
      expect(document.activeElement).toBe(input());
      expect([shown(), submitted()]).toEqual([closed, ["apple"]]);
    });

    it.each(released)("leaves the text to the server that renders %s", async (_, change) => {
      await begin();
      type("ap");
      await tick();
      await refresh(change(picker({ value: "pine" })));
      expect(input().value).toBe("pine");
    });

    it("keeps no text once it is submitted", async () => {
      await begin();
      type("ap");
      query("form").dispatchEvent(new CustomEvent("turbo:submit-start", { bubbles: true }));
      await refresh(picker());
      expect(input().value).toBe("");
      expect(shown().shown).toEqual(fruits);
    });

    it("lets any form of the page submit while it has no input", async () => {
      await begin();
      input().remove();
      await tick();
      const submit = new CustomEvent("turbo:submit-start");
      expect(() => document.dispatchEvent(submit)).not.toThrow();
    });
  });
};
