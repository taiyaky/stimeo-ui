import { describe, expect, it } from "vitest";
import { ComboboxController } from "../../src/controllers/combobox_controller";
import { DateRangePickerController } from "../../src/controllers/date_range_picker_controller";
import { DirectUploadController } from "../../src/controllers/direct_upload_controller";
import { FilterController } from "../../src/controllers/filter_controller";
import { ListboxController } from "../../src/controllers/listbox_controller";
import { MultiSelectController } from "../../src/controllers/multi_select_controller";
import { PasswordStrengthController } from "../../src/controllers/password_strength_controller";
import { RadioGroupController } from "../../src/controllers/radio_group_controller";
import {
  cleanUpMorphPage,
  connected,
  events,
  listen,
  refresh,
  start,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { press as pressKey } from "../helpers/keyboard";
import {
  chooses,
  click,
  fruits,
  itGoesOnAsItMoves,
  list,
  move,
  picker,
  press,
  radios,
  tabStops,
  texts,
} from "../helpers/moved_component";
import { tick } from "../helpers/timing";

/**
 * What the user left in a component while the component itself goes to another place on the page:
 * into the container that the server renders it in now, or out and in again by the page's script.
 * Stimulus disconnects and connects the same controller then.
 */

cleanUpMorphPage();

/** A listbox with `selected` as its value. */
const box = (selected = "") =>
  fruits(
    "listbox",
    `<button id="open" type="button" data-stimeo--listbox-target="trigger"
      data-action="keydown->stimeo--listbox#onTriggerKeydown">Fruit</button>`,
    selected,
  );

const submitted = (id: string) => (byId(id) as HTMLInputElement).value;
const day = (iso: string) => query(`[data-date="${iso}"]`);
/** A picker with the confirmed range `from` to the 20th. */
const range = (from: string) => `<div id="host" data-controller="stimeo--date-range-picker"
        data-stimeo--date-range-picker-locale-value="en">
      <button id="next" type="button" data-action="stimeo--date-range-picker#next">Next</button>
      <span id="month" data-stimeo--date-range-picker-target="monthLabel"></span>
      <div role="grid" aria-label="Stay" data-stimeo--date-range-picker-target="grid"
        data-action="keydown->stimeo--date-range-picker#onKeydown">${`<span role="gridcell"
          tabindex="-1" data-stimeo--date-range-picker-target="cell"
          data-action="click->stimeo--date-range-picker#selectDate"></span>`.repeat(42)}</div>
      <input id="from" type="hidden" value="${from}"
        data-stimeo--date-range-picker-target="startField">
      <input id="to" type="hidden" value="2126-06-20"
        data-stimeo--date-range-picker-target="endField"></div>`;

const sizes = (checked: string) => `<div id="host" role="radiogroup" aria-label="Size"
  data-controller="stimeo--radio-group">${radios("radio-group", "radio", checked)}</div>`;
/** Reports a step of an upload as Active Storage does. */
const upload = (step: string, progress: number) => {
  byId("file").dispatchEvent(
    new CustomEvent(`direct-upload:${step}`, {
      bubbles: true,
      cancelable: true,
      detail: { id: 1, file: { name: "a.txt" }, progress },
    }),
  );
};

itGoesOnAsItMoves([
  {
    name: "listbox",
    controller: ListboxController,
    page: box(),
    act: () => {
      press("open", "ArrowDown");
      press("open", "b");
    },
    shows: list,
    // What is typed so far still counts: "ba" finds the option that "b" did.
    goesOn: () => {
      press("open", "a");
      press("open", "Enter");
      return (byId("field") as HTMLInputElement).value === "Banana";
    },
    served: box("Banana"),
    events: ["change", "reconcile"],
  },
  {
    ...picker("combobox", "selected"),
    controller: ComboboxController,
    goesOn: chooses(() => (byId("open") as HTMLInputElement).value),
  },
  {
    ...picker("multi-select", "filter"),
    controller: MultiSelectController,
    goesOn: chooses(() => texts("#tags span")[0]),
  },
  {
    name: "date-range-picker",
    controller: DateRangePickerController,
    page: range("2126-06-10"),
    act: () => {
      click("next");
      day("2126-07-06").click();
      pressKey(day("2126-07-06"), "ArrowRight");
    },
    shows: () => [
      byId("month").textContent,
      query("[data-range-start]").dataset.date,
      query("[data-range-end]").dataset.date,
      query('[role="gridcell"][tabindex="0"]').dataset.date,
    ],
    goesOn: () => {
      day("2126-07-09").click();
      return `${submitted("from")} ${submitted("to")}` === "2126-07-06 2126-07-09";
    },
    served: range("2126-06-12"),
    events: ["change", "monthchange", "reconcile"],
  },
  {
    name: "radio-group",
    controller: RadioGroupController,
    page: sizes("s"),
    act: () => byId("m").focus(),
    shows: tabStops,
    goesOn: () => {
      press("m", "ArrowRight");
      return byId("l").getAttribute("aria-checked") === "true";
    },
    served: sizes("l"),
    events: ["change", "reconcile"],
  },
  {
    name: "direct-upload",
    controller: DirectUploadController,
    page: `<input id="file" type="file"><div id="host" data-controller="stimeo--direct-upload">
      <div id="uploads" data-stimeo--direct-upload-target="list"></div>
      <template data-stimeo--direct-upload-target="row"><div role="progressbar"></div></template>
      </div>`,
    act: () => {
      upload("initialize", 0);
      upload("progress", 40);
    },
    shows: () => [
      byId("host").getAttribute("data-upload-progress"),
      byId("host").style.getPropertyValue("--stimeo--upload-progress"),
      byId("uploads").firstElementChild?.getAttribute("aria-valuenow"),
    ],
    goesOn: () => {
      upload("progress", 60);
      return byId("host").getAttribute("data-upload-progress") === "60";
    },
    events: ["progress", "reconcile"],
    // The upload runs on, whatever page its rows are on.
    isCarried: true,
  },
  {
    name: "password-strength",
    controller: PasswordStrengthController,
    page: `<div id="host" data-controller="stimeo--password-strength">
      <input id="password" type="password" value="a"
        data-stimeo--password-strength-target="input">
      <div id="meter" role="meter" aria-label="Strength"
        data-stimeo--password-strength-target="meter"></div></div>`,
    act: () =>
      connected<PasswordStrengthController>(byId("host"), "password-strength").setScore({
        detail: { score: 4 },
      } as CustomEvent),
    shows: () => byId("meter").getAttribute("aria-valuenow"),
    events: ["change", "reconcile"],
  },
]);

describe("filter", () => {
  const page = (rest = "") => `<div id="host" data-controller="stimeo--filter">
    <input id="ripe" type="checkbox" value="ripe" checked data-stimeo--filter-target="control">
    <p data-stimeo--filter-target="item" data-stimeo--filter-tokens="ripe">Apple</p>
    <p data-stimeo--filter-target="item" data-stimeo--filter-tokens="raw">Banana</p>${rest}</div>`;
  const cherry = `<p data-stimeo--filter-target="item" data-stimeo--filter-tokens="ripe">Cherry</p>`;
  const shown = () => texts("p[data-stimeo--filter-target]:not([hidden])");
  const begin = async () => {
    await start(`<section>${page()}</section>`, { filter: FilterController });
    listen("stimeo--filter:change");
  };

  it("reports nothing of itself as it only moves", async () => {
    await begin();
    await refresh(`<article>${page()}</article>`);
    await refresh(page());
    const host = byId("host");
    move();
    await tick();
    expect(byId("host")).toBe(host);
    expect(shown()).toEqual(["Apple"]);
    expect(events).toEqual([]);
  });

  it("reports once what the server put into it as it moved", async () => {
    await begin();
    const host = byId("host");
    await refresh(`<article>${page(cherry)}</article>`);
    expect(byId("host")).toBe(host);
    expect(shown()).toEqual(["Apple", "Cherry"]);
    expect(events).toEqual(['change {"active":["ripe"],"visibleCount":2,"total":3}']);
  });

  it("reports itself again on the page that Turbo carries it to", async () => {
    await begin();
    const host = byId("host");
    const { parentElement: container } = host;
    host.setAttribute("data-turbo-permanent", "");
    host.remove();
    await Promise.resolve();
    container?.append(host);
    await tick();
    expect(events).toEqual(['change {"active":["ripe"],"visibleCount":1,"total":2}']);
  });
});
