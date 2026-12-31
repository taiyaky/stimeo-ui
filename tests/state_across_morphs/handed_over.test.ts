import { describe } from "vitest";
import { BulkSelectController } from "../../src/controllers/bulk_select_controller";
import { CalendarController } from "../../src/controllers/calendar_controller";
import { CharacterCounterController } from "../../src/controllers/character_counter_controller";
import { CheckboxController } from "../../src/controllers/checkbox_controller";
import { ColorPickerController } from "../../src/controllers/color_picker_controller";
import { ComboboxController } from "../../src/controllers/combobox_controller";
import { ConditionalFieldsController } from "../../src/controllers/conditional_fields_controller";
import { DataGridController } from "../../src/controllers/data_grid_controller";
import { DateRangePickerController } from "../../src/controllers/date_range_picker_controller";
import { DirectUploadController } from "../../src/controllers/direct_upload_controller";
import { EditableController } from "../../src/controllers/editable_controller";
import { FileDropzoneController } from "../../src/controllers/file_dropzone_controller";
import { FilterController } from "../../src/controllers/filter_controller";
import { FormFieldController } from "../../src/controllers/form_field_controller";
import { FormValidationController } from "../../src/controllers/form_validation_controller";
import { ListboxController } from "../../src/controllers/listbox_controller";
import { MultiSelectController } from "../../src/controllers/multi_select_controller";
import { NestedFormController } from "../../src/controllers/nested_form_controller";
import { NumberInputController } from "../../src/controllers/number_input_controller";
import { OtpController } from "../../src/controllers/otp_controller";
import { PaginationController } from "../../src/controllers/pagination_controller";
import { RadioGroupController } from "../../src/controllers/radio_group_controller";
import { RatingController } from "../../src/controllers/rating_controller";
import { StepIndicatorController } from "../../src/controllers/step_indicator_controller";
import { StepperController } from "../../src/controllers/stepper_controller";
import { TagsInputController } from "../../src/controllers/tags_input_controller";
import { ToggleGroupController } from "../../src/controllers/toggle_group_controller";
import { cleanUpMorphPage, connected } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { type HandedOver, itStartsOver } from "../helpers/handed_over";
import { press } from "../helpers/keyboard";
import { pickerOf } from "../helpers/multi_picker";
import { input as opener, type as typeInList } from "../helpers/option_lists";

cleanUpMorphPage();

const part = (name: string, target: string) => `data-stimeo--${name}-target="${target}"`;
const on = (name: string, action: string) =>
  `data-action="${action.replaceAll("#", `stimeo--${name}#`)}"`;
const field = (id: string) => byId(id) as HTMLInputElement;
const type = (id: string, text: string) => {
  field(id).focus();
  field(id).value = text;
  field(id).dispatchEvent(new InputEvent("input", { bubbles: true }));
};
const check = (id: string) => {
  field(id).checked = true;
  field(id).dispatchEvent(new Event("change", { bubbles: true }));
};
const click = (selector: string) => () => query(selector).click();

const choices = (name: string, role: string, state: string, target: string, rest: string) => `
  <form><div data-controller="stimeo--${name}" role="group" aria-label="Size"
      data-stimeo--${name}-name-value="v">${["a", "b"]
        .map(
          (value) => `<button type="button" id="${value}" role="${role}" data-value="${value}"
            ${state}="${value === "a"}" ${part(name, target)}>${value}</button>`,
        )
        .join("")}${rest}</div></form>`;
const options = (name: string, action: string) =>
  ["apple", "apricot", "banana"]
    .map(
      (value) => `<li id="${value}" role="option" data-value="${value}" aria-selected="false"
        ${part(name, "option")} ${on(name, action)}>${value}</li>`,
    )
    .join("");
const combobox = (attributes: string, rest: string) => `
  <form><div data-controller="stimeo--combobox" ${attributes}>
    <input id="fruit" name="fruit" role="combobox" aria-label="Fruit" aria-expanded="false"
      value="Apple" ${part("combobox", "input")}
      ${on("combobox", "input->#filter keydown->#onKeydown")}>
    <ul id="list" role="listbox" hidden ${part("combobox", "list")}>${rest}</div></form>`;
const openList = () => {
  typeInList("ap");
  press(opener(), "ArrowDown");
  press(opener(), "ArrowDown");
};
const days = (name: string, target: string, count = 42) =>
  `<span role="gridcell" tabindex="-1" ${part(name, target)} ${on(name, name === "calendar" ? "click->#select" : "click->#selectDate")}></span>`.repeat(
    count,
  );
const upload = (step: string, detail: object = {}) =>
  field("file").dispatchEvent(
    new CustomEvent(`direct-upload:${step}`, {
      bubbles: true,
      cancelable: true,
      detail: { id: 1, file: { name: "a.txt" }, ...detail },
    }),
  );

const TEXTS: readonly HandedOver[] = [
  /** With no form and the same character count, only the live value changes. */
  {
    name: "character-counter",
    controllers: { "character-counter": CharacterCounterController },
    html: `<div data-controller="stimeo--character-counter">
      <textarea id="text" aria-label="Message" ${part("character-counter", "input")}>Saved</textarea>
      <span ${part("character-counter", "output")}></span></div>`,
    act: () => type("text", "Draft"),
  },
  {
    name: "combobox",
    controllers: { combobox: ComboboxController },
    html: combobox("", `${options("combobox", "click->#select")}</ul>`),
    act: openList,
  },
  {
    name: "combobox",
    controllers: { combobox: ComboboxController },
    html: combobox(
      'data-stimeo--combobox-source-url-value="/fruits"',
      `</ul><input type="hidden" id="chosen" name="fruit_id" value="1" ${part("combobox", "field")}>`,
    ),
    act: () => typeInList("Appl"),
  },
  {
    name: "multi-select",
    controllers: { "multi-select": MultiSelectController },
    html: pickerOf("multi-select")({ chosen: ["banana"] }),
    act: openList,
  },
  {
    name: "tags-input",
    controllers: { "tags-input": TagsInputController },
    html: `<form><div data-controller="stimeo--tags-input">
      <ul aria-label="Tags" ${part("tags-input", "tags")}></ul>
      <input id="new" type="text" aria-label="New" ${part("tags-input", "input")}
        ${on("tags-input", "keydown->#onKeydown")}>
      <div ${part("tags-input", "fields")}></div>
      <template ${part("tags-input", "tagTemplate")}><li ${part("tags-input", "tag")}>
        <span ${part("tags-input", "label")}></span><button type="button" aria-label="Remove {label}"
          ${part("tags-input", "remove")}>x</button></li></template></div></form>`,
    act: () => {
      type("new", "one");
      press(field("new"), "Enter");
      type("new", "tw");
    },
  },
  {
    name: "otp",
    controllers: { otp: OtpController },
    html: `<form><div data-controller="stimeo--otp">${[0, 1, 2]
      .map(
        (index) => `<input id="digit-${index}" maxlength="1" aria-label="Digit ${index + 1}"
          ${part("otp", "field")} ${on("otp", "#onInput keydown->#onKeydown")}>`,
      )
      .join("")}<input type="hidden" name="code" ${part("otp", "value")}></div></form>`,
    act: () => {
      type("digit-0", "1");
      type("digit-1", "2");
    },
  },
  {
    name: "editable",
    controllers: { editable: EditableController },
    html: `<form><div data-controller="stimeo--editable">
      <button type="button" id="shown" ${part("editable", "display")}
        ${on("editable", "#edit")}>Alpha</button>
      <input id="title" name="title" aria-label="Title" value="Alpha" hidden
        ${part("editable", "input")} ${on("editable", "keydown->#onKeydown")}></div></form>`,
    act: () => {
      byId("shown").click();
      type("title", "Draft");
    },
  },
  {
    name: "color-picker",
    controllers: { "color-picker": ColorPickerController },
    html: `<form><div data-controller="stimeo--color-picker" data-stimeo--color-picker-value-value="#ff0000">
      <div id="hue" role="slider" aria-label="Hue" data-channel="hue" tabindex="0"
        ${part("color-picker", "slider")} ${on("color-picker", "keydown->#onKeydown")}></div>
      <input id="hex" type="text" aria-label="Hex color" ${part("color-picker", "hex")}
        ${on("color-picker", "change->#onHexInput")}>
      <div class="preview" ${part("color-picker", "preview")}></div>
      <input type="hidden" name="color" ${part("color-picker", "field")}></div></form>`,
    act: () => {
      press(byId("hue"), "ArrowRight");
      type("hex", "#12");
    },
  },
];

const CHOICES: readonly HandedOver[] = [
  {
    name: "listbox",
    controllers: { listbox: ListboxController },
    html: `<form><div data-controller="stimeo--listbox">
      <button type="button" id="open" role="combobox" aria-label="Fruit" aria-haspopup="listbox"
        aria-expanded="false" ${part("listbox", "trigger")}
        ${on("listbox", "#toggle keydown->#onTriggerKeydown")}
        ><span ${part("listbox", "value")}>Choose</span></button>
      <ul id="list" role="listbox" hidden
        ${part("listbox", "list")}>${options("listbox", "click->#select").replaceAll('aria-selected="false"', "")}</ul>
      <input type="hidden" name="fruit" ${part("listbox", "field")}></div></form>`,
    act: () => {
      byId("open").click();
      byId("apricot").click();
      byId("open").click();
    },
  },
  {
    name: "radio-group",
    controllers: { "radio-group": RadioGroupController },
    html: choices(
      "radio-group",
      "radio",
      "aria-checked",
      "radio",
      `<input type="hidden" name="v" ${part("radio-group", "field")}>`,
    ),
    act: click("#b"),
  },
  {
    name: "toggle-group",
    controllers: { "toggle-group": ToggleGroupController },
    html: choices(
      "toggle-group",
      "button",
      "aria-pressed",
      "item",
      `<div ${part("toggle-group", "fields")}></div>`,
    ),
    act: click("#b"),
  },
  {
    name: "rating",
    controllers: { rating: RatingController },
    html: `<form><div data-controller="stimeo--rating" role="radiogroup" aria-label="Score"
      data-stimeo--rating-value-value="1">${[1, 2, 3]
        .map(
          (index) => `<span id="star-${index}" role="radio" aria-label="${index}"
            ${part("rating", "symbol")} ${on("rating", "click->#select")}></span>`,
        )
        .join("")}<input type="hidden" name="score" ${part("rating", "field")}></div></form>`,
    act: click("#star-3"),
  },
  {
    name: "checkbox",
    controllers: { checkbox: CheckboxController },
    html: `<form><fieldset data-controller="stimeo--checkbox">
      <input type="checkbox" id="all" aria-label="All" ${part("checkbox", "parent")}
        ${on("checkbox", "change->#onParentChange")}>${["a", "b"]
          .map(
            (id) => `<input type="checkbox" id="${id}" name="${id}" aria-label="${id}"
              ${part("checkbox", "child")} ${on("checkbox", "change->#onChildChange")}>`,
          )
          .join("")}</fieldset></form>`,
    act: () => check("a"),
  },
  {
    name: "bulk-select",
    controllers: { "bulk-select": BulkSelectController },
    html: `<form><div data-controller="stimeo--bulk-select" data-stimeo--bulk-select-total-count-value="9">
      <input id="all" type="checkbox" aria-label="All" ${part("bulk-select", "all")}>${["a", "b"]
        .map(
          (id) => `<input type="checkbox" id="${id}" name="rows" value="${id}" aria-label="${id}"
            ${part("bulk-select", "item")}>`,
        )
        .join("")}
      <div id="bar" role="toolbar" aria-label="Actions" hidden ${part("bulk-select", "bar")}>
        <output ${part("bulk-select", "count")}></output>
        <button type="button" id="every" ${on("bulk-select", "#selectAllPages")}>All</button></div>
      </div></form>`,
    act: () => {
      check("all");
      byId("every").click();
    },
  },
  {
    name: "conditional-fields",
    controllers: { "conditional-fields": ConditionalFieldsController },
    html: `<form><div data-controller="stimeo--conditional-fields">
      <input id="gift" type="checkbox" aria-label="Gift" ${part("conditional-fields", "trigger")}>
      <div id="note" data-when-checked hidden ${part("conditional-fields", "region")}>
        <input id="text" name="note" aria-label="Note" value="hi"></div></div></form>`,
    act: () => check("gift"),
  },
  {
    name: "number-input",
    controllers: { "number-input": NumberInputController },
    html: `<form><div data-controller="stimeo--number-input" data-stimeo--number-input-max-value="2">
      <button type="button" id="less" ${part("number-input", "decrement")}
        ${on("number-input", "#decrement")}>-</button>
      <input type="number" name="count" aria-label="Count" max="2" value="2"
        ${part("number-input", "input")}>
      <button type="button" id="more" ${part("number-input", "increment")}
        ${on("number-input", "#increment")}>+</button></div></form>`,
    act: click("#less"),
  },
  {
    name: "date-range-picker",
    controllers: { "date-range-picker": DateRangePickerController },
    html: `<form><div data-controller="stimeo--date-range-picker">
      <button type="button" id="later" ${on("date-range-picker", "#next")}>Next</button>
      <span ${part("date-range-picker", "monthLabel")}></span>
      <div role="grid" aria-label="Stay" ${part("date-range-picker", "grid")}>${days("date-range-picker", "cell")}</div>
      <input type="hidden" name="from" value="2126-06-10" ${part("date-range-picker", "startField")}>
      <input type="hidden" name="to" value="2126-06-20" ${part("date-range-picker", "endField")}>
      </div></form>`,
    act: () => {
      query('[data-date="2126-06-03"]').click();
      query('[data-date="2126-06-05"]').click();
      byId("later").click();
    },
  },
  {
    name: "calendar",
    controllers: { calendar: CalendarController },
    html: `<form><div data-controller="stimeo--calendar" data-stimeo--calendar-month-value="2026-05"
      data-stimeo--calendar-selected-value="2026-05-09" data-stimeo--calendar-locale-value="en">
      <span ${part("calendar", "label")}></span>
      <button type="button" id="later" ${on("calendar", "#next")}>Next</button>
      <input type="hidden" name="day" ${part("calendar", "field")}>
      <div role="grid" aria-label="Day" ${part("calendar", "grid")}>${days("calendar", "day")}</div>
      </div></form>`,
    act: () => {
      query('[data-date="2026-05-20"]').click();
      byId("later").click();
    },
  },
  {
    name: "data-grid",
    controllers: { "data-grid": DataGridController },
    html: `<form><table role="grid" aria-label="People" data-controller="stimeo--data-grid"
      data-stimeo--data-grid-selection-value="multiple" data-stimeo--data-grid-name-value="v">
      <thead><tr role="row"><th id="name" role="columnheader" aria-sort="none"
        ${part("data-grid", "columnHeader")} ${on("data-grid", "keydown->#onKeydown")}>name</th></tr></thead>
      <tbody>${["a", "b"]
        .map(
          (
            id,
          ) => `<tr role="row" data-value="${id}" aria-selected="false" ${part("data-grid", "row")}>
            <td id="${id}1" role="gridcell" ${part("data-grid", "cell")}
              ${on("data-grid", "keydown->#onKeydown")}>${id}</td></tr>`,
        )
        .join("")}</tbody>
      <tfoot><tr><td ${part("data-grid", "fields")}></td></tr></tfoot></table></form>`,
    act: () => {
      byId("name").focus();
      press(byId("name"), "Enter");
      byId("b1").focus();
      press(byId("b1"), " ");
    },
  },
];

const OTHERS: readonly HandedOver[] = [
  {
    name: "stepper",
    controllers: { stepper: StepperController },
    html: `<ol data-controller="stimeo--stepper" aria-label="Checkout">${[0, 1, 2]
      .map(
        (step) => `<li ${part("stepper", "step")}><button type="button" id="step-${step}"
          data-stimeo--stepper-index-param="${step}" ${on("stepper", "#goto")}>${step}</button></li>`,
      )
      .join("")}</ol>`,
    act: click("#step-2"),
  },
  {
    name: "step-indicator",
    controllers: { "step-indicator": StepIndicatorController },
    html: `<ol data-controller="stimeo--step-indicator" aria-label="Progress"
      ${on("step-indicator", "move->#setIndex")}>${["Cart", "Payment"]
        .map((step) => `<li ${part("step-indicator", "step")}>${step}</li>`)
        .join("")}</ol>`,
    act: () => {
      query("ol").dispatchEvent(new CustomEvent("move", { detail: { index: 1 } }));
    },
  },
  {
    name: "pagination",
    controllers: { pagination: PaginationController },
    html: `<nav data-controller="stimeo--pagination" aria-label="Pages"
      data-stimeo--pagination-page-value="1" data-stimeo--pagination-total-value="3">
      <button type="button" id="prev" ${part("pagination", "prev")}
        ${on("pagination", "#prev")}>Previous</button>${[1, 2, 3]
          .map(
            (page) => `<button type="button" id="page-${page}" data-page="${page}"
              ${part("pagination", "page")} ${on("pagination", "#select")}>${page}</button>`,
          )
          .join("")}
      <button type="button" id="next-page" ${part("pagination", "next")}
        ${on("pagination", "#next")}>Next</button></nav>`,
    act: click("#page-3"),
  },
  {
    name: "filter",
    controllers: { filter: FilterController, "toggle-group": ToggleGroupController },
    html: `<div data-controller="stimeo--filter"
      ${on("filter", "stimeo--toggle-group:change->#apply stimeo--toggle-group:reconcile->#apply")}>
      <div data-controller="stimeo--toggle-group" role="group" aria-label="Kinds">
        <button type="button" id="red" data-value="red" aria-pressed="false"
          ${part("toggle-group", "item")} ${part("filter", "control")}>Red</button></div>
      <ul id="colors" ${part("filter", "group")}>${["red", "blue"]
        .map(
          (token) => `<li id="${token}-one" data-stimeo--filter-tokens="${token}"
            ${part("filter", "item")}>${token}</li>`,
        )
        .join("")}</ul>
      <p id="empty" ${part("filter", "empty")} hidden>None</p></div>`,
    act: click("#red"),
  },
  {
    name: "form-field",
    controllers: { "form-field": FormFieldController },
    html: `<form><div data-controller="stimeo--form-field"><label for="email">Email</label>
      <input id="email" name="email" ${part("form-field", "control")}>
      <p id="hint" ${part("form-field", "description")}>Hint</p>
      <p id="wrong" hidden ${part("form-field", "error")}></p></div></form>`,
    act: () =>
      connected<FormFieldController>(query("[data-controller]"), "form-field").setError(
        "Too short",
      ),
  },
  {
    name: "form-validation",
    controllers: { "form-validation": FormValidationController },
    html: `<form data-controller="stimeo--form-validation"><input id="name" name="name" value=""
      aria-label="Name" data-stimeo--form-validation-disallow="whitespace"><button>Save</button></form>`,
    act: () => {
      type("name", "  ");
      connected<FormValidationController>(query("form"), "form-validation").validate();
    },
  },
  {
    name: "character-counter",
    controllers: { "character-counter": CharacterCounterController },
    html: `<form><div data-controller="stimeo--character-counter" data-stimeo--character-counter-max-value="5">
      <textarea id="text" name="text" aria-label="Message" ${part("character-counter", "input")}></textarea>
      <span ${part("character-counter", "output")}></span></div></form>`,
    act: () => type("text", "Too long"),
  },
  {
    name: "nested-form",
    controllers: { "nested-form": NestedFormController },
    html: `<form data-controller="stimeo--nested-form"><div id="rows" ${part("nested-form", "list")}>
        <fieldset id="a"><input type="hidden" name="a[_destroy]" value="0"
            ${part("nested-form", "destroyFlag")}><input name="a[name]" aria-label="a">
          <button type="button" id="gone" ${part("nested-form", "remove")}>x</button></fieldset></div>
      <template ${part("nested-form", "template")}><fieldset><input name="new" aria-label="new"
        ></fieldset></template>
      <button type="button" id="add" ${part("nested-form", "add")}
        ${on("nested-form", "#add")}>Add</button></form>`,
    act: () => {
      byId("gone").click();
      byId("add").click();
    },
  },
  {
    name: "direct-upload",
    controllers: { "direct-upload": DirectUploadController },
    html: `<form><input id="file" type="file" aria-label="File"><div data-controller="stimeo--direct-upload">
      <div id="uploads" ${part("direct-upload", "list")}></div>
      <template ${part("direct-upload", "row")}><div role="progressbar" aria-valuemin="0"
        aria-valuemax="100"></div></template></div></form>`,
    act: () => {
      upload("initialize");
      upload("progress", { progress: 40 });
    },
  },
  {
    name: "file-dropzone",
    controllers: { "file-dropzone": FileDropzoneController },
    html: `<form><div data-controller="stimeo--file-dropzone"><div id="zone"
        ${part("file-dropzone", "zone")} ${on("file-dropzone", "dragover->#onDragOver")}>
        <input type="file" aria-label="Files" ${part("file-dropzone", "input")}></div>
      <ul aria-label="Selected" ${part("file-dropzone", "list")}></ul></div></form>`,
    act: () => {
      byId("zone").dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    },
  },
];

/** A draft belongs to its item even when the next item reuses the same field IDs. */
describe("a text nobody confirmed", () => itStartsOver(TEXTS));
describe("a choice", () => itStartsOver(CHOICES));
describe("a view, a row or a report", () => itStartsOver(OTHERS));
