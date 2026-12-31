import { afterEach, describe, expect, it, vi } from "vitest";
import { MultiSelectController, NestedFormController, TagsInputController } from "../src/index";
import { cleanUpMorphPage, refresh, start } from "./helpers/component_morphs";
import { byId, query } from "./helpers/dom";
import { pickerOf } from "./helpers/multi_picker";
import { tick } from "./helpers/timing";

const at = (part: string) => `data-stimeo--tags-input-target="${part}"`;
const tags = (names: readonly string[]) => `<div data-controller="stimeo--tags-input">
  <ul aria-label="Chosen" ${at("tags")}>${names
    .map(
      (name) => `<li data-value="${name}" ${at("tag")}><span ${at("label")}>${name}</span>
        <button type="button" aria-label="Remove ${name}" ${at("remove")}>x</button></li>`,
    )
    .join("")}</ul>
  <input id="fruit" aria-label="Fruit" ${at("input")}></div>`;

const of = (part: string) => `data-stimeo--nested-form-target="${part}"`;
const rows = (names: readonly string[], add = "") => `<form id="rows" aria-label="Rows"
  data-controller="stimeo--nested-form"><div ${of("list")}>${names
    .map(
      (
        name,
      ) => `<fieldset id="row-${name}"><input id="${name}" type="checkbox" aria-label="${name}">
        <button type="button" aria-label="Remove ${name}" ${of("remove")}>x</button></fieldset>`,
    )
    .join("")}</div><template ${of("template")}><fieldset></fieldset></template>${add}</form>`;
const ADD = `<button id="add" type="button" ${of("add")}>Add</button>`;

const picker = pickerOf("multi-select");
const pick = (chosen: readonly string[]) => picker({ chosen, options: ["a", "b"] });
const controllers = {
  "multi-select": MultiSelectController,
  "nested-form": NestedFormController,
  "tags-input": TagsInputController,
};

describe("the focus of a part that goes", () => {
  cleanUpMorphPage();
  afterEach(() => vi.restoreAllMocks());

  const ROWS = {
    "a row, to the one beside it": [rows(["a", "b"], ADD), rows(["a"], ADD), "a"],
    "the last row, to the add button": [rows(["b"], ADD), rows([], ADD), "add"],
    "the last row, to the form": [rows(["b"]), rows([]), "rows"],
  } as const;
  const PARTS = {
    "a chip of a tags input": [tags(["a", "b"]), tags(["a"]), "fruit"],
    "a chip of a multi-select": [pick(["a", "b"]), pick(["a"]), "fruit"],
    ...ROWS,
  } as const;

  /** Runs `take`, which takes the part `b` of `html` away, and returns how its focus was sent on. */
  const sentOn = async (html: string, next: string, take: (button: HTMLElement) => unknown) => {
    await start(html, controllers);
    const button = query('[aria-label="Remove b"]');
    button.focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await take(button);
    await tick();
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(byId(next));
    return focus.mock.lastCall?.[0]?.preventScroll ?? false;
  };

  it.each(Object.entries(PARTS))(
    "goes on without a scroll as a morph takes it: %s",
    async (_, [before, after, next]) => {
      expect(await sentOn(before, next, () => refresh(after))).toBe(true);
    },
  );

  it.each(Object.entries(ROWS))(
    "goes on with a scroll as the user removes it: %s",
    async (_, [before, , next]) => {
      expect(await sentOn(before, next, (button) => button.click())).toBe(false);
    },
  );
});
