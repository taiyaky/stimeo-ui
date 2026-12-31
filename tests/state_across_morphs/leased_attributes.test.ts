import type { ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSubmitController } from "../../src/controllers/auto_submit_controller";
import { CalendarController } from "../../src/controllers/calendar_controller";
import { CharacterCounterController } from "../../src/controllers/character_counter_controller";
import { ComboboxController } from "../../src/controllers/combobox_controller";
import { DataGridController } from "../../src/controllers/data_grid_controller";
import { DateRangePickerController } from "../../src/controllers/date_range_picker_controller";
import { EmptyStateController } from "../../src/controllers/empty_state_controller";
import { FileDropzoneController } from "../../src/controllers/file_dropzone_controller";
import { FilterController } from "../../src/controllers/filter_controller";
import { FlashController } from "../../src/controllers/flash_controller";
import { FormFieldController } from "../../src/controllers/form_field_controller";
import { FrameLoadingController } from "../../src/controllers/frame_loading_controller";
import { ListboxController } from "../../src/controllers/listbox_controller";
import { MeterController } from "../../src/controllers/meter_controller";
import { MultiSelectController } from "../../src/controllers/multi_select_controller";
import { NestedFormController } from "../../src/controllers/nested_form_controller";
import { NumberInputController } from "../../src/controllers/number_input_controller";
import { OtpController } from "../../src/controllers/otp_controller";
import { OverflowMenuController } from "../../src/controllers/overflow_menu_controller";
import { PaginationController } from "../../src/controllers/pagination_controller";
import { PasswordStrengthController } from "../../src/controllers/password_strength_controller";
import { PreviewGuardController } from "../../src/controllers/preview_guard_controller";
import { ProgressController } from "../../src/controllers/progress_controller";
import { RadioGroupController } from "../../src/controllers/radio_group_controller";
import { RatingController } from "../../src/controllers/rating_controller";
import { RelativeTimeController } from "../../src/controllers/relative_time_controller";
import { ScrollAreaController } from "../../src/controllers/scroll_area_controller";
import { StepIndicatorController } from "../../src/controllers/step_indicator_controller";
import { StepperController } from "../../src/controllers/stepper_controller";
import { SubmitOnceController } from "../../src/controllers/submit_once_controller";
import { ToggleGroupController } from "../../src/controllers/toggle_group_controller";
import { TreeViewController } from "../../src/controllers/tree_view_controller";
import { cleanUpMorphPage, connected, refresh, start } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import {
  type FollowedAttributes,
  itGivesBack,
  itLeavesInPlace,
  itShowsTheServers,
  type LeasedAttributes,
  type ReturnedAttributes,
} from "../helpers/leased_attributes";
import { click, press } from "../helpers/moved_component";
import { tick } from "../helpers/timing";

/**
 * Attributes a component writes that the server knows nothing of, on a page that a morph renders
 * again as it was. A mark of what is going on, and what follows from a state the component holds
 * or measures, stays in place. A form value is the server's again, and so is what the component
 * reads one from.
 */

cleanUpMorphPage();
beforeEach(() => {
  // Two elements of any kind fit into a row, and a third of a scroll area is in sight.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(250);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(300);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockReturnValue(50);
});
afterEach(() => {
  document.documentElement.removeAttribute("data-turbo-preview");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const host = (name: string, attributes: string, content = "", tag = "div") =>
  `<${tag} id="host" data-controller="stimeo--${name}" ${attributes}>${content}</${tag}>`;
const target = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;
const value = (name: string, key: string, is: unknown) =>
  `data-stimeo--${name}-${key}-value='${is}'`;
const on = (name: string, action: string) =>
  `data-action="${action.replaceAll("#", `stimeo--${name}#`)}"`;
const all = <T>(items: readonly T[], render: (item: T) => string) => items.map(render).join("");
const controller = <T>(name: string) => connected<T>(byId("host"), name);
const fire = (id: string, type: string, detail: object) => {
  byId(id).dispatchEvent(new CustomEvent(type, { bubbles: true, cancelable: true, detail }));
};
/** A request of Turbo's, as its events name it. */
const request = { fetchOptions: { headers: {} } };

const counted = (text: string) => `<textarea id="text" aria-label="Message"
  ${target("character-counter", "input")}>${text}</textarea>`;
const days = (name: string, part: string, action: string, attributes = "") =>
  all(
    [...Array(42).keys()],
    (day) => `<span id="day-${day}" role="gridcell" tabindex="-1" ${attributes}
      ${target(name, part)} ${on(name, action)}></span>`,
  );
const month = (shown: string, attributes = "", inDays = "") =>
  host(
    "calendar",
    `${value("calendar", "month", shown)} ${value("calendar", "locale", "en")}
      ${value("calendar", "selected-label", "Chosen {day}")} ${attributes}`,
    `<button type="button" id="next" ${on("calendar", "#next")}>Next</button>
      <div role="grid" aria-label="Day" ${target("calendar", "grid")}>${days("calendar", "day", "click->#select", inDays)}</div>`,
  );
const range = (from: string) =>
  host(
    "date-range-picker",
    `${value("date-range-picker", "locale", "en")}
      ${value("date-range-picker", "selected-label", "From {day}")}`,
    `<div id="grid" role="grid" aria-label="Day" ${target("date-range-picker", "grid")}>${days("date-range-picker", "cell", "click->#selectDate")}</div>
      <input name="from" value="${from}" ${target("date-range-picker", "startField")}>
      <input name="to" value="" ${target("date-range-picker", "endField")}>`,
  );
const grid = () => `<div id="group" role="group" data-stimeo--data-grid-group>
  <table id="host" role="grid" aria-label="People" data-controller="stimeo--data-grid"
    ${value("data-grid", "selection", "multiple")}>
    <caption><span id="chosen" hidden ${target("data-grid", "selectedLabel")}>Row selected</span></caption>
    <thead><tr role="row"><th id="name" role="columnheader" aria-sort="none"
      ${target("data-grid", "columnHeader")} ${on("data-grid", "keydown->#onKeydown")}>Name</th></tr></thead>
    <tbody>${all(
      ["ann", "bob", "cy"],
      (id) => `<tr id="row-${id}" role="row" data-value="${id}" aria-selected="${id !== "cy"}"
        ${target("data-grid", "row")}><td id="${id}" role="gridcell"
        ${id === "bob" ? 'aria-describedby="more"' : ""} ${target("data-grid", "cell")}
        ${on("data-grid", "keydown->#onKeydown")}>${id}</td></tr>`,
    )}</tbody>
  </table></div>`;
const field = (attributes = "", error = "", isHidden = true) =>
  host(
    "form-field",
    "",
    `<input id="control" aria-label="Name" ${attributes} ${target("form-field", "control")}>
      <p id="hint" ${target("form-field", "description")}>As in your passport</p>
      <p id="error" ${isHidden ? "hidden" : ""} ${target("form-field", "error")}>${error}</p>`,
  );
const frame = host(
  "frame-loading",
  "",
  `<div id="skeleton" hidden ${target("frame-loading", "skeleton")}></div>
    <div id="content" ${target("frame-loading", "content")}>Text</div>`,
);
const rating = (attributes = "") =>
  host(
    "rating",
    `role="radiogroup" aria-label="Score" ${value("rating", "value", 2)} ${attributes}`,
    all(
      [1, 2, 3],
      (star) => `<span id="star-${star}" role="radio" aria-label="${star}"
        ${target("rating", "symbol")}></span>`,
    ),
  );
const nested = (rows: number) =>
  host(
    "nested-form",
    value("nested-form", "max", 2),
    `<div id="rows" ${target("nested-form", "list")}>${all(
      [...Array(rows).keys()],
      (row) => `<fieldset id="row-${row}"><input aria-label="${row}"></fieldset>`,
    )}</div><template ${target("nested-form", "template")}><fieldset><input id="new" aria-label="New"></fieldset></template>
      <button type="button" id="add" ${target("nested-form", "add")} ${on("nested-form", "#add")}>Add</button>`,
  );
const flash = (kind: string) =>
  host(
    "flash",
    value("flash", "duration", 0),
    `<div id="region" ${target("flash", "region")}><p id="message" data-flash-type="${kind}"
      ${target("flash", "message")}>Saved</p></div>`,
  );
/** A group of two choices, the first chosen by the server and the second by the user. */
const choice = (
  name: string,
  controller: ControllerConstructor,
  role: string,
  state: string,
  item: string,
  action: string,
): FollowedAttributes => ({
  name,
  controllers: { [name]: controller },
  page: host(
    name,
    `aria-label="Size" ${value(name, "mode", "single")}`,
    all(
      ["a", "b"],
      (id) => `<div id="${id}" role="${role}" data-value="${id}" ${state}="${id === "a"}"
        ${target(name, item)} ${on(name, `click->#${action}`)}>${id}</div>`,
    ),
  ),
  act: () => click("b"),
  wrote: { [`a ${state}`]: "false", [`b ${state}`]: "true" },
  shows: { [`a ${state}`]: "true", [`b ${state}`]: "false" },
});
/** A list of options that opens beside its input or button, with none of them chosen. */
const list = (name: string, opener: string, action: string, rest = "") =>
  host(
    name,
    "",
    `${opener}<ul id="list" role="listbox" aria-label="Fruit" hidden ${target(name, "list")}>${all(
      ["fig", "kiwi"],
      (id) => `<li id="${id}" role="option" data-value="${id}" aria-selected="false"
        ${target(name, "option")} ${on(name, `click->#${action}`)}>${id}</li>`,
    )}</ul>${rest}`,
  );

const count = (
  id: string,
  is: number | "" = 2,
) => `<input id="${id}" type="text" role="spinbutton" aria-label="Count"
  value="${is}" ${target("number-input", "input")} ${on("number-input", "keydown->#onKeydown")}>`;
/** A search whose form is the one auto-submit sends, or an `item` of its own. */
const search = (part = "form") =>
  host(
    "auto-submit",
    value("auto-submit", "debounce", 0),
    `<form id="form" ${target("auto-submit", part)}><input id="query" name="q"
      ${on("auto-submit", "input->#submit")}></form>`,
  );
/** Has auto-submit send its form while Turbo does not, so the browser would. */
const submitNatively = async () => {
  const form = query<HTMLFormElement>("#form");
  form.requestSubmit = () => {
    form.dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
  };
  byId("query").dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitUntil(() => form.hasAttribute("aria-busy"));
};

/** A zone that refused a file and has another over it. */
const dropzone: LeasedAttributes = {
  name: "file-dropzone",
  controllers: { "file-dropzone": FileDropzoneController },
  page: host(
    "file-dropzone",
    "",
    `<div id="zone" ${target("file-dropzone", "zone")}
        ${on("file-dropzone", "dragover->#onDragOver drop->#onDrop")}>
        <input type="file" accept="image/*" aria-label="Files" ${target("file-dropzone", "input")}>
      </div><ul ${target("file-dropzone", "list")}></ul>`,
  ),
  act: () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["text"], "notes.txt", { type: "text/plain" }));
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    byId("zone").dispatchEvent(Object.assign(drop, { dataTransfer }));
    byId("zone").dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
  },
  wrote: {
    "zone data-stimeo--file-dropzone-invalid": "",
    "zone data-dragover": "",
  },
};

describe("attributes that say what the server cannot know", () => {
  itLeavesInPlace([
    {
      name: "auto-submit",
      controllers: { "auto-submit": AutoSubmitController },
      page: host(
        "auto-submit",
        "",
        `<form id="form" ${target("auto-submit", "form")}><input name="q"></form>`,
      ),
      act: () => fire("form", "turbo:before-fetch-request", request),
      wrote: { "form aria-busy": "true" },
    },
    {
      name: "calendar",
      controllers: { calendar: CalendarController },
      page: month("9999-12", value("calendar", "selected", "9999-12-31")),
      wrote: {
        "day-32 aria-selected": "false",
        "day-33 aria-selected": "true",
        "day-33 aria-label": "Chosen 31",
        "day-33 tabindex": "0",
        "day-33 data-outside": "false",
        "day-33 data-today": "false",
        "day-34 data-outside": "true",
        "day-34 inert": "",
      },
    },
    {
      name: "character-counter",
      controllers: { "character-counter": CharacterCounterController },
      page: host("character-counter", value("character-counter", "max", 3), counted("Hello")),
      wrote: { "text aria-invalid": "true" },
    },
    {
      name: "data-grid beside its selection",
      controllers: { "data-grid": DataGridController },
      page: grid(),
      act: () => byId("ann").focus(),
      wrote: { "host aria-multiselectable": "true", "ann aria-description": "Row selected" },
    },
    {
      name: "data-grid on a cell with a description",
      controllers: { "data-grid": DataGridController },
      page: grid(),
      act: () => byId("bob").focus(),
      wrote: { "bob aria-describedby": "more chosen" },
    },
    {
      name: "data-grid around the row just selected",
      controllers: { "data-grid": DataGridController },
      page: grid(),
      act: () => {
        byId("ann").focus();
        for (const _ of [1, 2]) press("ann", " ");
      },
      wrote: { "group aria-label": "Row selected" },
    },
    {
      name: "date-range-picker",
      controllers: { "date-range-picker": DateRangePickerController },
      page: range("9999-12-31"),
      wrote: {
        "grid aria-multiselectable": "true",
        "day-33 aria-label": "From 31",
        "day-34 inert": "",
      },
    },
    {
      name: "empty-state",
      controllers: { "empty-state": EmptyStateController },
      page: host(
        "empty-state",
        "",
        `<ul id="list" ${target("empty-state", "list")}></ul>
          <p id="none" hidden ${target("empty-state", "empty")}>None</p>`,
      ),
      wrote: { "list hidden": "", "none hidden": null },
    },
    dropzone,
    { ...dropzone, name: "file-dropzone, once moved,", moves: true },
    {
      name: "filter",
      controllers: { filter: FilterController },
      page: host(
        "filter",
        "",
        `<input id="red" type="checkbox" value="red" checked aria-label="Red" ${target("filter", "control")}>
          <div id="group" ${target("filter", "group")}><p id="sky"
            data-stimeo--filter-tokens="blue" ${target("filter", "item")}>Sky</p></div>
          <p id="none" hidden ${target("filter", "empty")}>None</p>`,
      ),
      wrote: { "sky hidden": "", "group hidden": "", "none hidden": null },
    },
    {
      name: "flash",
      controllers: { flash: FlashController },
      page: flash("alert"),
      wrote: { "message role": "alert" },
    },
    {
      name: "form-field beside its error",
      controllers: { "form-field": FormFieldController },
      page: field('aria-invalid="true"', "Too short", false),
      wrote: { "control aria-describedby": "hint error", "control aria-errormessage": "error" },
    },
    {
      name: "frame-loading",
      controllers: { "frame-loading": FrameLoadingController },
      page: frame,
      act: () => fire("host", "turbo:before-fetch-request", request),
      wrote: {
        "host aria-busy": "true",
        "host data-frame-loading": "true",
        "skeleton hidden": null,
        "content inert": "",
      },
    },
    {
      name: "meter",
      controllers: { meter: MeterController },
      page: host(
        "meter",
        `role="meter" aria-label="Disk" ${value("meter", "value", 40)}
          ${value("meter", "value-text", "{value} GB")}`,
      ),
      wrote: { "host aria-valuetext": "40 GB" },
    },
    {
      name: "number-input",
      controllers: { "number-input": NumberInputController },
      page: host(
        "number-input",
        `${value("number-input", "min", 1)} ${value("number-input", "max", 9)}`,
        count("count"),
      ),
      wrote: {
        "count aria-valuenow": "2",
        "count aria-valuemin": "1",
        "count aria-valuemax": "9",
        "count aria-valuetext": "2",
      },
    },
    {
      name: "otp",
      controllers: { otp: OtpController },
      page: host(
        "otp",
        "",
        `<input id="digit" aria-label="Digit" maxlength="1" value="4" ${target("otp", "field")}>
          <p id="error" ${target("otp", "error")}>Digits only</p>`,
      ),
      wrote: { "host data-state": "complete", "error hidden": "" },
    },
    {
      name: "overflow-menu",
      controllers: { "overflow-menu": OverflowMenuController },
      page: host(
        "overflow-menu",
        'role="toolbar" aria-label="Actions"',
        `<div ${target("overflow-menu", "items")}>${all(
          ["cut", "copy", "paste"],
          (id) => `<a id="${id}" href="#">${id}</a>`,
        )}</div><div id="more" hidden ${target("overflow-menu", "more")}><button type="button"
          ${target("menu", "trigger")}>More</button><div role="menu" ${target("menu", "menu")}></div></div>`,
      ),
      wrote: { "more hidden": null },
    },
    {
      name: "pagination",
      controllers: { pagination: PaginationController },
      page: host(
        "pagination",
        `aria-label="Pages" ${value("pagination", "page", 1)} ${value("pagination", "total", 2)}`,
        all(
          [1, 2],
          (page) => `<button type="button" id="page-${page}" data-page="${page}"
            ${target("pagination", "page")} ${on("pagination", "#select")}>${page}</button>`,
        ),
        "nav",
      ),
      act: () => click("page-2"),
      wrote: { "page-1 aria-current": null, "page-2 aria-current": "page" },
    },
    {
      name: "password-strength",
      controllers: { "password-strength": PasswordStrengthController },
      page: host(
        "password-strength",
        value("password-strength", "value-text", "{score} of 4"),
        `<input type="password" value="correct-Horse-7" aria-label="Password" ${target("password-strength", "input")}>
          <div id="meter" role="meter" aria-label="Strength" ${target("password-strength", "meter")}></div>`,
      ),
      wrote: { "meter aria-valuetext": "3 of 4" },
    },
    {
      name: "preview-guard",
      controllers: { "preview-guard": PreviewGuardController },
      page: host("preview-guard", "", "1,234", "p"),
      act: () => document.documentElement.setAttribute("data-turbo-preview", ""),
      wrote: { "host visibility": "hidden" },
    },
    {
      name: "progress",
      controllers: { progress: ProgressController },
      page: host(
        "progress",
        `role="progressbar" aria-label="Upload" ${value("progress", "value", 40)}
          ${value("progress", "value-text", "{percent}%")}`,
      ),
      wrote: { "host aria-valuetext": "40%" },
    },
    {
      name: "rating",
      controllers: { rating: RatingController },
      page: rating(),
      wrote: { "star-1 aria-checked": "false", "star-2 aria-checked": "true" },
    },
    {
      name: "rating, an image while it is read only,",
      controllers: { rating: RatingController },
      page: rating(value("rating", "readonly", true)),
      wrote: { "host role": "img", "star-1 role": null, "star-1 aria-hidden": "true" },
    },
    {
      name: "relative-time",
      controllers: { "relative-time": RelativeTimeController },
      page: `<time id="host" data-controller="stimeo--relative-time" datetime="2026-01-02T00:00:00Z"
        ${value("relative-time", "locale", "en")}
        ${value("relative-time", "title-format", "long")}>Jan 2</time>`,
      wrote: {
        "host title": new Intl.DateTimeFormat("en", {
          dateStyle: "long",
          timeStyle: "long",
        }).format(new Date("2026-01-02T00:00:00Z")),
      },
    },
    {
      name: "scroll-area",
      controllers: { "scroll-area": ScrollAreaController },
      page: host(
        "scroll-area",
        "",
        `<div id="viewport" aria-label="Log" ${target("scroll-area", "viewport")}>Lines</div>`,
      ),
      wrote: {
        "viewport role": "region",
        "host data-overflow": "true",
        "host data-scroll": "middle",
        "host --stimeo--scroll-progress": "0.25",
      },
    },
    {
      name: "step-indicator",
      controllers: { "step-indicator": StepIndicatorController },
      page: host(
        "step-indicator",
        value("step-indicator", "index", 0),
        all([0, 1], (step) => `<li id="step-${step}" ${target("step-indicator", "step")}></li>`),
        "ol",
      ),
      act: () =>
        controller<StepIndicatorController>("step-indicator").setIndex(
          new CustomEvent("move", { detail: { index: 1 } }),
        ),
      wrote: { "step-0 aria-current": null, "step-1 aria-current": "step" },
    },
    {
      name: "stepper",
      controllers: { stepper: StepperController },
      page: host(
        "stepper",
        `aria-label="Checkout" ${value("stepper", "index", 0)}`,
        all(
          [0, 1],
          (step) => `<li ${target("stepper", "step")}><button type="button" id="step-${step}"
            data-stimeo--stepper-index-param="${step}" ${on("stepper", "#goto")}>${step}</button></li>`,
        ),
        "ol",
      ),
      act: () => click("step-1"),
      wrote: { "step-0 aria-current": null, "step-1 aria-current": "step" },
    },
    {
      name: "submit-once",
      controllers: { "submit-once": SubmitOnceController },
      page: host(
        "submit-once",
        value("submit-once", "busy-label", "Saving"),
        `<form id="form"><button id="send" type="submit" aria-label="Save"><i id="idle"
          ${target("submit-once", "idle")}></i><i id="busy" hidden
          ${target("submit-once", "busy")}></i></button></form>`,
      ),
      act: () => {
        const formSubmission = { formElement: byId("form"), submitter: byId("send") };
        fire("form", "turbo:submit-start", { formSubmission });
      },
      wrote: {
        "form aria-busy": "true",
        "form data-submitting": "true",
        "send disabled": "",
        "send aria-busy": "true",
        "send aria-label": "Saving",
        "idle hidden": "",
        "busy hidden": null,
      },
    },
  ]);

  it("flash gives a message the role of the type the server renders now", async () => {
    await start(flash("notice"), { flash: FlashController });
    const role = () => byId("message").getAttribute("role");
    expect(role()).toBe("status");
    await refresh(flash("alert"));
    expect(role()).toBe("alert");
  });

  it("flash leaves the role that the server renders to a message", async () => {
    await start(flash("notice"), { flash: FlashController });
    await refresh(flash("alert").replace('<p id="message"', '$& role="note"'));
    expect(byId("message").getAttribute("role")).toBe("note");
  });

  it("flash leaves a role of the server's that is the one it wrote itself", async () => {
    const authored = flash("notice").replace('<p id="message"', '$& role="alert"');
    await start(flash("alert"), { flash: FlashController });
    expect(byId("message").getAttribute("role")).toBe("alert");
    for (const _ of ["a morph", "the next"]) {
      await refresh(authored);
      expect(byId("message").getAttribute("role")).toBe("alert");
    }
  });
});

describe("attributes that say what the server's next page takes away", () => {
  const listed = (part: string) =>
    host("empty-state", "", `${part}<p id="none" ${target("empty-state", "empty")}>None</p>`);
  const tenDays = (name: string, part: string) =>
    all(
      [...Array(10).keys()],
      (day) => `<span id="new-${day}" role="gridcell" tabindex="-1" ${target(name, part)}></span>`,
    );
  const lastDay = {
    "day-33 aria-selected": "true",
    "day-33 aria-label": "Chosen 31",
    "day-33 data-outside": "false",
    "day-33 data-today": "false",
  };
  const counts = (fields: string) =>
    host(
      "number-input",
      `${value("number-input", "min", 0)} ${value("number-input", "max", 9)}`,
      fields,
    );
  const since = (datetime: string) => `<time id="host" data-controller="stimeo--relative-time"
    datetime="${datetime}" ${value("relative-time", "locale", "en")}
    ${value("relative-time", "title-format", "long")}>Then</time>`;
  const unlisted: ReturnedAttributes = {
    name: "empty-state wrote on the text for an empty list where no list is",
    controllers: { "empty-state": EmptyStateController },
    page: listed(`<ul id="list" ${target("empty-state", "list")}><li>Fig</li></ul>`),
    next: listed(""),
    wrote: { "none hidden": "" },
    shows: { "none hidden": null },
  };
  itGivesBack([
    {
      name: "auto-submit wrote for a submit of the browser's own, whose end nobody reports",
      controllers: { "auto-submit": AutoSubmitController },
      page: search(),
      next: search(),
      act: submitNatively,
      wrote: { "form aria-busy": "true" },
      shows: { "form aria-busy": null },
    },
    {
      name: "auto-submit wrote for such a submit on a form it lets go of",
      controllers: { "auto-submit": AutoSubmitController },
      page: search(),
      next: search("item"),
      act: submitNatively,
      wrote: { "form aria-busy": "true" },
      shows: { "form aria-busy": null },
    },
    {
      name: "calendar wrote on the days that ten new ones push off its grid",
      controllers: { calendar: CalendarController },
      page: month("9999-12", value("calendar", "selected", "9999-12-31")),
      next: month("9999-12", value("calendar", "selected", "9999-12-31")).replace(
        '<span id="day-0"',
        `${tenDays("calendar", "day")}$&`,
      ),
      wrote: { ...lastDay, "day-33 tabindex": "0", "day-34 inert": "" },
      shows: {
        "day-33 aria-selected": null,
        "day-33 aria-label": null,
        "day-33 tabindex": "-1",
        "day-33 data-outside": null,
        "day-33 data-today": null,
        "day-34 inert": null,
        "day-23 aria-label": "Chosen 31",
        "day-23 tabindex": "0",
      },
    },
    {
      name: "date-range-picker wrote on the days that ten new ones push off its grid",
      controllers: { "date-range-picker": DateRangePickerController },
      page: range("9999-12-31"),
      next: range("9999-12-31").replace(
        '<span id="day-0"',
        `${tenDays("date-range-picker", "cell")}$&`,
      ),
      wrote: { "day-33 aria-label": "From 31", "day-34 inert": "" },
      shows: {
        "day-33 aria-label": null,
        "day-34 inert": null,
        "day-23 aria-label": "From 31",
        "day-24 inert": "",
      },
    },
    {
      name: "date-range-picker wrote on a grid that another one comes before",
      controllers: { "date-range-picker": DateRangePickerController },
      page: range("2026-05-10"),
      next: range("2026-05-10").replace(
        '<div id="grid"',
        `<div id="new" role="grid" aria-label="Week" ${target("date-range-picker", "grid")}></div>$&`,
      ),
      wrote: { "grid aria-multiselectable": "true" },
      shows: { "grid aria-multiselectable": null, "new aria-multiselectable": "true" },
    },
    unlisted,
    { ...unlisted, name: `${unlisted.name}, once moved,`, moves: true },
    {
      name: "flash wrote on a message of a region it lets go of",
      controllers: { flash: FlashController },
      page: flash("notice"),
      next: flash("notice").replace(target("flash", "region"), ""),
      wrote: { "message role": "status" },
      shows: { "message role": null },
    },
    {
      name: "number-input wrote for a number that its former field shows no longer",
      controllers: { "number-input": NumberInputController },
      page: host("number-input", "", count("former")),
      next: host("number-input", "", count("count") + count("former")),
      act: () => {
        press("former", "ArrowUp");
      },
      wrote: { "former aria-valuenow": "3" },
      shows: { "former aria-valuenow": null, "count aria-valuenow": "2" },
    },
    ...[
      { what: "shows another number", later: count("former", 7) },
      { what: "is no spinbutton", later: count("former").replace('role="spinbutton"', "") },
    ].map(({ what, later }) => ({
      name: `number-input wrote on a former field that ${what} later`,
      controllers: { "number-input": NumberInputController },
      page: counts(count("former")),
      between: counts(count("count") + count("former")),
      next: counts(count("count") + later),
      wrote: {
        "former aria-valuenow": "2",
        "former aria-valuemin": "0",
        "former aria-valuemax": "9",
      },
      shows: {
        "former aria-valuenow": null,
        "former aria-valuemin": null,
        "former aria-valuemax": null,
        "count aria-valuenow": "2",
      },
    })),
    {
      name: "relative-time wrote for a date that is none any more",
      controllers: { "relative-time": RelativeTimeController },
      page: since("2026-01-02T00:00:00Z"),
      next: since(""),
      wrote: {
        "host title": new Intl.DateTimeFormat("en", {
          dateStyle: "long",
          timeStyle: "long",
        }).format(new Date("2026-01-02T00:00:00Z")),
      },
      shows: { "host title": null },
    },
  ]);

  it("number-input keeps the range on a former field that is still blank", async () => {
    await start(counts(count("former", "")), { "number-input": NumberInputController });
    const range = () =>
      ["now", "min", "max"].map((name) => byId("former").getAttribute(`aria-value${name}`));
    expect(range()).toEqual([null, "0", "9"]);
    await refresh(counts(count("count") + count("former", "")));
    expect(byId("count").getAttribute("aria-valuenow")).toBe("2");
    expect(range()).toEqual([null, "0", "9"]);
  });

  it("auto-submit gives aria-busy back where a script takes away a form the browser sends", async () => {
    await start(search(), { "auto-submit": AutoSubmitController });
    await submitNatively();
    byId("form").removeAttribute("data-stimeo--auto-submit-target");
    await tick();
    expect(byId("form").hasAttribute("aria-busy")).toBe(false);
  });

  it("auto-submit keeps aria-busy where a script takes away a form Turbo sends", async () => {
    await start(search(), { "auto-submit": AutoSubmitController });
    fire("form", "turbo:before-fetch-request", request);
    // happy-dom names a form in its records by another object than a query returns, so Stimulus
    // can report this target's departure only after a record that shows it as a target.
    await tick();
    byId("form").removeAttribute("data-stimeo--auto-submit-target");
    await tick();
    expect(byId("form").getAttribute("aria-busy")).toBe("true");
  });

  it("empty-state keeps the text hidden where a script takes the list away", async () => {
    await start(listed(`<ul id="list" ${target("empty-state", "list")}><li>Fig</li></ul>`), {
      "empty-state": EmptyStateController,
    });
    byId("list").remove();
    await tick();
    expect(byId("none").hidden).toBe(true);
  });
});

describe("attributes that hold a form value", () => {
  itShowsTheServers([
    {
      name: "combobox, which submits the ID of an option",
      controllers: { combobox: ComboboxController },
      page: list(
        "combobox",
        `<input id="open" role="combobox" aria-label="Fruit" aria-expanded="false"
          ${target("combobox", "input")}>`,
        "select",
        `<input id="field" type="hidden" name="fruit" value="fig" ${target("combobox", "field")}>`,
      ).replace("data-controller", `${value("combobox", "source-url", "/fruit")} $&`),
      act: async () => {
        const options = query("#list").innerHTML;
        vi.stubGlobal("fetch", async () => new Response(options));
        controller<ComboboxController>("combobox").open();
        await vi.waitFor(() => click("kiwi"));
      },
      wrote: { "field value": "kiwi" },
      shows: { "field value": "fig" },
    },
    {
      name: "data-grid, in its rows",
      controllers: { "data-grid": DataGridController },
      page: grid(),
      act: () => {
        byId("cy").focus();
        press("cy", " ");
      },
      wrote: { "row-cy aria-selected": "true" },
      shows: { "row-cy aria-selected": "false" },
    },
    {
      name: "listbox",
      controllers: { listbox: ListboxController },
      page: list(
        "listbox",
        `<button id="open" type="button" ${target("listbox", "trigger")}>Pick</button>`,
        "select",
      ),
      act: () => click("kiwi"),
      wrote: { "kiwi aria-selected": "true" },
      shows: { "kiwi aria-selected": "false" },
    },
    {
      name: "multi-select",
      controllers: { "multi-select": MultiSelectController },
      page: list(
        "multi-select",
        `<ul aria-label="Chosen" ${target("multi-select", "tags")}></ul><input id="open"
          role="combobox" aria-label="Fruit" aria-expanded="false" ${target("multi-select", "input")}>`,
        "toggleOption",
        `<template ${target("multi-select", "tagTemplate")}><li ${target("multi-select", "tag")}><i
          ${target("multi-select", "label")}></i><button type="button" aria-label="Remove {label}"
          ${target("multi-select", "remove")}></button></li></template>`,
      ),
      act: () => click("kiwi"),
      wrote: { "kiwi aria-selected": "true" },
      shows: { "kiwi aria-selected": "false" },
    },
    choice("radio-group", RadioGroupController, "radio", "aria-checked", "radio", "select"),
    choice("toggle-group", ToggleGroupController, "button", "aria-pressed", "item", "toggle"),
    choice("tree-view", TreeViewController, "treeitem", "aria-selected", "item", "select"),
  ]);
});

describe("attributes that a component reads what the server rendered from", () => {
  itShowsTheServers([
    {
      name: "data-grid, whose rows are in the server's order",
      controllers: { "data-grid": DataGridController },
      page: grid(),
      act: () => {
        byId("name").focus();
        press("name", "Enter");
      },
      wrote: { "name aria-sort": "ascending" },
      shows: { "name aria-sort": "none" },
    },
    {
      name: "form-field, whose error was about the value before",
      controllers: { "form-field": FormFieldController },
      page: field(),
      act: () => controller<FormFieldController>("form-field").setError("Too short"),
      wrote: { "control aria-invalid": "true", "error hidden": null },
      shows: { "control aria-invalid": "false", "error hidden": "" },
    },
  ]);

  it("form-field shows an error the server renders where an action had hidden it", async () => {
    const page = field('aria-invalid="true"', "Too short", false);
    await start(page, { "form-field": FormFieldController });
    controller<FormFieldController>("form-field").clearError();
    expect(byId("error").hidden).toBe(true);
    await refresh(page);
    expect([byId("error").hidden, byId("error").textContent]).toEqual([false, "Too short"]);
  });

  it("calendar puts a day off that the page disabled on the date it was rendered for", async () => {
    const disabled = (page: string) =>
      page.replace('id="day-12"', '$& data-date="2026-05-08" aria-disabled="true"');
    const page = disabled(month("2026-05"));
    await start(page, { calendar: CalendarController });
    const off = () => [...document.querySelectorAll<HTMLElement>("[aria-disabled]")];
    expect(off().map(({ dataset }) => dataset.date)).toEqual(["2026-05-08"]);
    click("next");
    await tick();
    const dates = off().map(({ dataset }) => dataset.date);

    await refresh(page);

    expect(byId("day-12").dataset.date).not.toBe("2026-05-08");
    expect(off().map(({ dataset }) => dataset.date)).toEqual(dates);
  });

  it("nested-form sends the focus of a row that a morph took to the button it frees", async () => {
    await start(nested(1), { "nested-form": NestedFormController });
    click("add");
    expect(document.activeElement).toBe(byId("new"));
    expect(byId("add").hasAttribute("disabled")).toBe(true);

    await refresh(nested(0));

    expect(document.activeElement).toBe(byId("add"));
    expect(byId("add").hasAttribute("disabled")).toBe(false);
  });
});
