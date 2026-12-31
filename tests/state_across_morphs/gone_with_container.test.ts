import type { ControllerConstructor } from "@hotwired/stimulus";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSubmitController } from "../../src/controllers/auto_submit_controller";
import { ColorPickerController } from "../../src/controllers/color_picker_controller";
import { CurrencyInputController } from "../../src/controllers/currency_input_controller";
import { EditableController } from "../../src/controllers/editable_controller";
import { FormFieldController } from "../../src/controllers/form_field_controller";
import { FormValidationController } from "../../src/controllers/form_validation_controller";
import { NumberInputController } from "../../src/controllers/number_input_controller";
import { cleanUpMorphPage, events, listen, refresh, start } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { reportLeaving, reportRemovals } from "../helpers/removal_reports";
import { delay, tick } from "../helpers/timing";

/**
 * A text the user has not confirmed, in a component that a morph takes out with what is around it.
 * Turbo reports that outermost element alone, and Chromium then reports a `change` and a focus that
 * leaves, from an input that is still on the page: neither is the user's.
 */

cleanUpMorphPage();

const part = (name: string, target: string) => `data-stimeo--${name}-target="${target}"`;
const editor = (id: number) => `<div data-controller="stimeo--editable">
  <button type="button" id="shown-${id}" ${part("editable", "display")}
    data-action="stimeo--editable#edit">Post ${id}</button>
  <input id="typed-${id}" aria-label="Title" hidden ${part("editable", "input")}></div>`;
const picker = (id: number) => `<div data-controller="stimeo--color-picker">
  <input id="typed-${id}" aria-label="Color" ${part("color-picker", "hex")}
    data-action="change->stimeo--color-picker#onHexInput">
  <input type="hidden" name="color" ${part("color-picker", "field")}></div>`;

const counter = (id: number) => `<div data-controller="stimeo--number-input">
  <input id="typed-${id}" type="number" value="1" aria-label="Count"
    ${part("number-input", "input")} data-action="change->stimeo--number-input#onInput"></div>`;

const amount = (id: number) => `<div data-controller="stimeo--currency-input">
  <input id="typed-${id}" value="1.00" aria-label="Price" ${part("currency-input", "display")}
    data-action="input->stimeo--currency-input#onInput blur->stimeo--currency-input#format">
  <input type="hidden" name="price" ${part("currency-input", "field")}></div>`;

const validated = (id: number) => `<form id="form" data-controller="stimeo--form-validation"
  data-stimeo--form-validation-stimeo--form-field-outlet="#email">
  <div id="email" data-controller="stimeo--form-field"><label for="typed-${id}">Email</label>
  <input id="typed-${id}" type="email" required ${part("form-field", "control")}>
  <p id="error" hidden ${part("form-field", "error")}></p></div></form>`;

beforeEach(reportRemovals);

type Row = [
  name: string,
  controller: ControllerConstructor,
  render: (id: number) => string,
  text: string,
];
const drafts: Row[] = [
  ["editable", EditableController, editor, "Draft"],
  ["color-picker", ColorPickerController, picker, "#00ff00"],
  ["number-input", NumberInputController, counter, "9"],
];
/** Its amount is taken in with every key, so a morph around it shows the server's again. */
const typed: Row = ["currency-input", CurrencyInputController, amount, "12.345"];

const input = () => query<HTMLInputElement>("#typed-1");
/** The pages with the component of one row of the tables, and the user who types into it. */
const pageOf = ([name, controller, render, text]: Row) => ({
  record: (id: number) => `<article><section id="post-${id}">${render(id)}</section></article>`,
  list: (...ids: number[]) =>
    `<ul>${ids.map((id) => `<li id="post-${id}">${render(id)}</li>`).join("")}</ul>`,
  begin: async (html: string) => {
    await start(html, { [name]: controller });
    if (name === "editable") byId("shown-1").click();
    input().focus();
    input().value = text;
    input().dispatchEvent(new InputEvent("input", { bubbles: true }));
    listen(`stimeo--${name}:change`, `stimeo--${name}:cancel`, `stimeo--${name}:reconcile`);
  },
});

describe.each([...drafts, typed])("a text being typed into %s", (...row) => {
  const { record, list, begin } = pageOf(row);

  it.each([
    ["the page moves on to the next record", record(1), record(2)],
    ["the server left its row out", list(1, 2), list(2)],
    ["nothing is left", record(1), ""],
  ])("is not saved where %s", async (_, before, after) => {
    await begin(before);
    const gone = input();
    await refresh(after);
    await tick();
    expect(gone.isConnected).toBe(false);
    expect(events).toEqual([]);
  });
});

describe.each(drafts)("a draft in %s", (...row) => {
  const { record, list, begin } = pageOf(row);
  const text = row[3];

  it("is not saved where it moved first and is gone then", async () => {
    await begin(record(1));
    await refresh(`<div>${record(1)}</div>`);
    expect(input().value).toBe(text);
    await refresh(record(2));
    await tick();
    expect(events).toEqual([]);
  });

  it("goes on where the morph is around the component and leaves it", async () => {
    await begin(list(1, 2));
    await refresh(list(1));
    expect(input().value).toBe(text);
    expect(document.activeElement).toBe(input());
    input().dispatchEvent(new Event("change", { bubbles: true }));
    input().blur();
    await tick();
    expect(events.map((each) => each.split(" ")[0])).toEqual(["change"]);
  });
});

/** How a field goes: with the next record that a morph renders, or as a script takes it out. */
const removals: [how: string, act: (next: string) => Promise<void>][] = [
  ["a morph", refresh],
  [
    "a script",
    async (next) => {
      const page = document.createElement("main");
      page.innerHTML = next;
      input().replaceWith(query("input", page));
      await tick();
    },
  ],
];

describe.each(removals)("a field that %s takes out of its form", (_, replace) => {
  it("does not submit the form", async () => {
    const form = (id: number) => `<form id="form" data-controller="stimeo--auto-submit"
      data-stimeo--auto-submit-debounce-value="0"
      data-action="change->stimeo--auto-submit#submit"><p id="row-${id}">
      <input id="typed-${id}" name="q" aria-label="Query"></p></form>`;
    await start(form(1), { "auto-submit": AutoSubmitController });
    const submitted = vi.fn((event: Event) => event.preventDefault());
    byId("form").addEventListener("submit", submitted);
    input().focus();
    await replace(form(2));
    await delay(5);
    expect(submitted).not.toHaveBeenCalled();
    expect(byId("form").hasAttribute("data-auto-submit-pending")).toBe(false);
    query<HTMLInputElement>("#typed-2").focus();
    reportLeaving(byId("typed-2"), null);
    // The timer of the submit starts after this task, which a busy host can hold up for longer
    // than a wait that starts within it.
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce());
  });

  it("does not show its error on the field that comes instead", async () => {
    await start(validated(1), {
      "form-validation": FormValidationController,
      "form-field": FormFieldController,
    });
    listen("stimeo--form-field:validate", "stimeo--announcer:announce");
    input().focus();
    await replace(validated(2));
    expect(events).toEqual([]);
    expect(byId("error").hidden).toBe(true);
    expect(byId("typed-2").getAttribute("aria-invalid")).not.toBe("true");
    byId("typed-2").focus();
    reportLeaving(byId("typed-2"), null);
    await tick();
    expect(byId("typed-2").getAttribute("aria-invalid")).toBe("true");
  });
});
