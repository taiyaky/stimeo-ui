import type { ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stimeoControllers } from "../src/index";
import { forgetMorphFocus } from "../src/utils/morph_focus";
import { cleanUpMorphPage, refresh, start } from "./helpers/component_morphs";
import { byId, query } from "./helpers/dom";
import { press } from "./helpers/keyboard";
import { tick } from "./helpers/timing";

const at = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;
const kept = (attributes = "") => `<button id="kept" type="button" ${attributes}>Kept</button>`;

/** The components that a focus on their `control` keeps in the state that `#shown` tells. */
const HOLDS: Readonly<Record<string, (control: (attributes?: string) => string) => string>> = {
  carousel: (control) => `<section aria-label="News" id="host" data-controller="stimeo--carousel"
    data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="5000">
    <div ${at("carousel", "viewport")}><p id="shown" ${at("carousel", "slide")}>1</p>
    <p id="two" ${at("carousel", "slide")}>2</p></div>${control()}</section>`,
  flash: (
    control,
  ) => `<div id="host" data-controller="stimeo--flash" data-stimeo--flash-duration-value="5000">
    <div ${at("flash", "region")}><div id="shown" data-flash-type="notice"
    ${at("flash", "message")}>Saved ${control()}</div></div></div>`,
  toast: (
    control,
  ) => `<div id="host" data-controller="stimeo--toast" data-stimeo--toast-duration-value="5000">
    <ol ${at("toast", "list")}><li id="shown" ${at("toast", "item")}>Saved ${control()}</li></ol></div>`,
  tooltip: (control) => `<div id="host" data-controller="stimeo--tooltip">
    ${control(`${at("tooltip", "trigger")}
      data-action="focusin->stimeo--tooltip#show focusout->stimeo--tooltip#hide"`)}
    <span id="shown" role="tooltip" hidden ${at("tooltip", "content")}>Tip</span></div>`,
  "hover-card": (control) => `<div id="host" data-controller="stimeo--hover-card">
    ${control(`aria-expanded="false" aria-controls="shown" ${at("hover-card", "trigger")}
      data-action="focusin->stimeo--hover-card#open focusout->stimeo--hover-card#close"`)}
    <div id="shown" hidden ${at("hover-card", "card")}>Card</div></div>`,
};

// A morph that a script asks for has moved the elements by the time Turbo first says so, and the
// components connect ahead of its end. Without `moveBefore()` the focus is off its element then.
describe("a component that a script's morph moves with the focus in it", () => {
  const show = (name: string, html: string) =>
    start(html, {
      [name]: stimeoControllers[
        `stimeo--${name}` as keyof typeof stimeoControllers
      ] as ControllerConstructor,
    });
  /** Moves the component into another container, where the server has it as `html`. */
  const move = (html: string) => refresh(`<section>${html}</section>`);

  /** The same by a page refresh, which ends ahead of what the components do. */
  const moveByRefresh = async (html: string) => {
    const moved = move(html);
    document.documentElement.dispatchEvent(new CustomEvent("turbo:morph", { bubbles: true }));
    await moved;
  };

  cleanUpMorphPage();
  afterEach(() => {
    vi.useRealTimers();
    forgetMorphFocus();
  });

  describe.each(Object.entries(HOLDS))("%s", (name, page) => {
    /** Shows the component with the focus in it for longer than it stays by itself. */
    const hold = async (html: string) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
        shouldAdvanceTime: true,
      });
      await show(name, html);
      byId("kept").focus();
      vi.advanceTimersByTime(6000);
      expect(isShown()).toBe(true);
    };
    const isShown = () =>
      !byId("shown").hidden && byId("shown").getAttribute("aria-hidden") !== "true";
    const isHeld = () => {
      vi.advanceTimersByTime(6000);
      return document.getElementById("shown") !== null && isShown();
    };

    it("goes on being held by it", async () => {
      await hold(page(kept));
      await move(page(kept));
      expect(document.activeElement).toBe(byId("kept"));
      expect(isHeld()).toBe(true);
    });

    it.each(["hidden", "disabled"])("is let go where that makes the control %s", async (state) => {
      await hold(page(kept));
      await move(page((attributes = "") => kept(`${attributes} ${state}`)));
      expect(isHeld()).toBe(false);
    });

    it.each([
      ["div", "hidden"],
      ["div", "inert"],
      ["fieldset", "disabled"],
    ])("is let go where that makes a %s around the control %s", async (tag, state) => {
      const inside = (attributes = "") =>
        page((own) => `<${tag} ${attributes}>${kept(own)}</${tag}>`);
      await hold(inside());
      await move(inside(state));
      expect(isHeld()).toBe(false);
    });

    it("is let go where the page's own styles hide the control then", async () => {
      await hold(page(kept));
      const checkVisibility = vi.fn(() => false);
      Object.defineProperty(byId("kept"), "checkVisibility", { value: checkVisibility });
      await move(page(kept));
      expect(isHeld()).toBe(false);
    });
  });

  describe("sends it on from a part that the server closes", () => {
    it.each(["", "hidden"])("bulk-select, rendered with its bar %s", async (state) => {
      const page = (isChecked: boolean) => `<div id="host" data-controller="stimeo--bulk-select">
        <input id="all" type="checkbox" aria-label="All" ${at("bulk-select", "all")}>
        <input id="${isChecked ? "a" : "b"}" type="checkbox" aria-label="Item"
          ${isChecked ? "checked" : ""} ${at("bulk-select", "item")}>
        <div id="bar" ${isChecked ? "" : state} ${at("bulk-select", "bar")}>${kept()}</div></div>`;
      await show("bulk-select", page(true));
      expect(byId("bar").hidden).toBe(false);
      byId("kept").focus();
      await move(page(false));
      expect(byId("bar").hidden).toBe(true);
      expect(document.activeElement?.id).toBe("all");
    });

    it("tree-view", async () => {
      const page = (isExpanded: boolean) => `<ul role="tree" aria-label="Tree"
        id="host" data-controller="stimeo--tree-view"><li id="parent" role="treeitem"
        aria-expanded="${isExpanded}" ${at("tree-view", "item")}>Parent<ul id="group" role="group"
        ${isExpanded ? "" : "hidden"} ${at("tree-view", "group")}><li id="child" role="treeitem"
        ${at("tree-view", "item")}>Child</li></ul></li></ul>`;
      await show("tree-view", page(true));
      byId("child").focus();
      await move(page(false));
      expect(byId("group").hidden).toBe(true);
      expect(document.activeElement?.id).toBe("parent");
    });

    it.each(["", "hidden"])("pagination, rendered with its button %s", async (state) => {
      const page = (
        current: number,
      ) => `<nav aria-label="Pages" id="host" data-controller="stimeo--pagination"
        data-stimeo--pagination-page-value="${current}" data-stimeo--pagination-total-value="3">
        <button id="prev" type="button" ${at("pagination", "prev")}>Previous</button>
        <button id="next" type="button" ${current === 1 ? "" : state}
        ${at("pagination", "next")}>Next</button></nav>`;
      await show("pagination", page(1));
      byId("next").focus();
      await move(page(3));
      expect(query<HTMLButtonElement>("#next").disabled).toBe(true);
      expect(document.activeElement?.id).toBe("prev");
    });
  });

  it("radio-group sends it on from a radio that a script removes later", async () => {
    const page = `<div role="radiogroup" aria-label="Size" id="host" data-controller="stimeo--radio-group">
      ${["a", "b"]
        .map(
          (id) => `<button id="${id}" type="button" role="radio" aria-checked="${id === "a"}"
            ${at("radio-group", "radio")}></button>`,
        )
        .join("")}</div>`;
    await show("radio-group", page);
    byId("a").focus();
    await move(page);
    expect(document.activeElement?.id).toBe("a");
    byId("a").remove();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("b"));
  });

  it("tree-view sends it on from an item that a script removes later", async () => {
    const page = `<ul role="tree" aria-label="Tree" id="host" data-controller="stimeo--tree-view">
      ${["a", "b"].map((id) => `<li id="${id}" role="treeitem" ${at("tree-view", "item")}></li>`).join("")}</ul>`;
    await show("tree-view", page);
    byId("a").focus();
    await move(page);
    expect(document.activeElement?.id).toBe("a");
    byId("a").remove();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("b"));
  });

  it("tree-view sends it on from an item of a group that it opens again, too", async () => {
    const page = `<ul role="tree" aria-label="Tree" id="host" data-controller="stimeo--tree-view">
      <li id="parent" role="treeitem" aria-expanded="false" ${at("tree-view", "item")}
      data-action="keydown->stimeo--tree-view#onKeydown">Parent
      <ul id="group" role="group" hidden ${at("tree-view", "group")}><li id="child" role="treeitem"
      ${at("tree-view", "item")}>Child</li></ul></li></ul>`;
    await show("tree-view", page);
    byId("parent").focus();
    press(byId("parent"), "ArrowRight");
    expect(byId("group").hidden).toBe(false);
    byId("child").focus();
    await move(page);
    expect(byId("group").hidden).toBe(false);
    expect(document.activeElement?.id).toBe("child");
    byId("child").remove();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("parent"));
  });

  it.each([
    [
      "radio-group",
      "disabled",
      (item: string) => `<div role="radiogroup" aria-label="Size" id="host"
        data-controller="stimeo--radio-group">${item}</div>`,
      (id: string, state = "") => `<button id="${id}" type="button" role="radio"
        aria-checked="false" ${state} ${at("radio-group", "radio")}></button>`,
    ],
    [
      "tree-view",
      "hidden",
      (item: string) => `<ul role="tree" aria-label="Tree" id="host"
        data-controller="stimeo--tree-view">${item}</ul>`,
      (id: string, state = "") => `<li id="${id}" role="treeitem" ${state}
        ${at("tree-view", "item")}></li>`,
    ],
  ])("%s leaves it lost where the only item is %s by then", async (name, state, list, item) => {
    await show(name, list(item("a")));
    byId("a").focus();
    await move(list(item("a", state)));
    byId("host").insertAdjacentHTML("beforeend", item("b"));
    await tick();
    byId("a").remove();
    await tick();
    expect(document.activeElement).toBe(document.body);
  });

  it("overflow-indicator leaves the button at the end usable by the keyboard", async () => {
    const page = `<div id="host" data-controller="stimeo--overflow-indicator">
      <div role="region" aria-label="Items" ${at("overflow-indicator", "viewport")}></div>
      <button id="end" type="button" data-stimeo--overflow-indicator-direction-param="end"
        data-action="stimeo--overflow-indicator#scrollByPage">Next</button></div>`;
    await show("overflow-indicator", page);
    const button = query<HTMLButtonElement>("#end");
    expect(button.disabled).toBe(true);
    const viewport = query('[role="region"]');
    Object.defineProperty(viewport, "scrollWidth", { configurable: true, value: 900 });
    viewport.dispatchEvent(new Event("scroll"));
    await tick();
    expect(button.disabled).toBe(false);
    button.focus();
    Object.defineProperty(viewport, "scrollWidth", { configurable: true, value: 0 });
    viewport.dispatchEvent(new Event("scroll"));
    await tick();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await move(page);
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("menubar has it on the top item as after a page refresh, as its menu goes", async () => {
    const page = (hasMenu: boolean) => `<ul id="host" role="menubar" aria-label="Menu"
      data-controller="stimeo--menubar">${["a", "b"]
        .map(
          (id) => `<li id="li-${id}" role="none"><button id="${id}" type="button" role="menuitem"
            aria-haspopup="true" aria-expanded="false" ${hasMenu ? `aria-controls="menu-${id}"` : ""}
            ${at("menubar", "top")} data-action="stimeo--menubar#toggle">${id}</button>
            <ul id="menu-${id}" role="menu" aria-label="${id}" hidden ${hasMenu ? at("menubar", "menu") : ""}>
            <li role="none"><button id="item-${id}" type="button" role="menuitem"
            tabindex="-1">Item</button></li></ul></li>`,
        )
        .join("")}</ul>`;
    const open = async (morph: (html: string) => Promise<void>, hasMenu: boolean) => {
      await show("menubar", page(true));
      byId("b").click();
      byId("item-b").focus();
      expect(byId("menu-b").hidden).toBe(false);
      await morph(page(hasMenu));
      return [document.activeElement?.id, byId("menu-b").hidden];
    };
    for (const hasMenu of [true, false]) {
      expect(await open(move, hasMenu)).toEqual(await open(moveByRefresh, hasMenu));
    }
  });

  it("calendar has it on the same day as after a page refresh", async () => {
    const page = (month: string) => `<div id="host" data-controller="stimeo--calendar"
      data-stimeo--calendar-month-value="${month}"><table role="grid" aria-label="Days">
      <tbody ${at("calendar", "grid")}>${Array.from(
        { length: 6 },
        (_, week) =>
          `<tr role="row">${Array.from({ length: 7 }, (_, day) => `<td id="d${week * 7 + day}" role="gridcell" ${at("calendar", "day")}></td>`).join("")}</tr>`,
      ).join("")}</tbody></table></div>`;
    const follow = async (morph: (html: string) => Promise<void>) => {
      await show("calendar", page("2026-05"));
      query<HTMLElement>('[data-date="2026-05-31"]').focus();
      await morph(page("2026-06"));
      return document.activeElement?.getAttribute("data-date");
    };
    expect(await follow(move)).toBe(await follow(moveByRefresh));
  });

  it.each([
    [
      "currency-input",
      "1234.5",
      `<div id="host" data-controller="stimeo--currency-input"
        data-stimeo--currency-input-currency-value="USD"
        data-stimeo--currency-input-locale-value="en-US"><input id="typed" aria-label="Price"
        ${at("currency-input", "display")}><input type="hidden" name="price"
        ${at("currency-input", "field")}></div>`,
    ],
    [
      "number-input",
      "27",
      `<div id="host" data-controller="stimeo--number-input"
        data-stimeo--number-input-max-value="10"><input id="typed" type="number" aria-label="Count"
        value="5" ${at("number-input", "input")}
        data-action="change->stimeo--number-input#onInput"></div>`,
    ],
  ])("%s treats the text that is being typed as after a page refresh", async (name, text, page) => {
    const type = async (morph: (html: string) => Promise<void>) => {
      await show(name, page);
      const field = query<HTMLInputElement>("#typed");
      field.focus();
      field.value = text;
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
      await morph(page);
      expect(document.activeElement).toBe(field);
      const kept = field.value;
      field.dispatchEvent(new Event("change", { bubbles: true }));
      return [kept, field.value];
    };
    expect(await type(move)).toEqual(await type(moveByRefresh));
  });
});
