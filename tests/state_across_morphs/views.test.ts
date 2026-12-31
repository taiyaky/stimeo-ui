import type { ControllerConstructor } from "@hotwired/stimulus";
import { describe, expect, it } from "vitest";
import { CalendarController } from "../../src/controllers/calendar_controller";
import { PaginationController } from "../../src/controllers/pagination_controller";
import { StepIndicatorController } from "../../src/controllers/step_indicator_controller";
import { StepperController } from "../../src/controllers/stepper_controller";
import {
  cleanUpMorphPage,
  events,
  listen,
  morphs,
  refresh,
  start,
  unmarkWhileAway,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { tick } from "../helpers/timing";

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const states = () => all("[data-state]").map(({ dataset }) => dataset.state);

const stepper = (index: string, { id = 'id="host"', count = 3 } = {}) => `
  <ol ${id} HOST aria-label="Checkout" ${index && `data-stimeo--stepper-index-value="${index}"`}>
    ${Array.from(
      { length: count },
      (_, step) => `<li data-stimeo--stepper-target="step"><button type="button"
        data-action="stimeo--stepper#goto" data-stimeo--stepper-index-param="${step}">${step}</button></li>`,
    ).join("")}
  </ol>`;
const step = (index: number) => all("button")[index]?.click();

const indicator = (index: string) => `
  <ol id="host" HOST aria-label="Progress" data-stimeo--step-indicator-index-value="${index}"
      data-action="move->stimeo--step-indicator#setIndex">
    <li data-stimeo--step-indicator-target="step">Cart</li>
    <li data-stimeo--step-indicator-target="step">Shipping</li>
    <li data-stimeo--step-indicator-target="step">Payment</li>
  </ol>`;
const move = (index: number) =>
  byId("host").dispatchEvent(new CustomEvent("move", { detail: { index } }));

const pagination = (page: string, total = "3") => `
  <nav id="host" HOST aria-label="Pages" data-stimeo--pagination-page-value="${page}"
       data-stimeo--pagination-total-value="${total}">
    <button type="button" id="prev" data-stimeo--pagination-target="prev"
      data-action="stimeo--pagination#prev">Previous</button>
    ${[1, 2, 3]
      .map(
        (each) => `<button type="button" data-page="${each}" data-stimeo--pagination-target="page"
          data-action="stimeo--pagination#select">${each}</button>`,
      )
      .join("")}
    <button type="button" id="next" data-stimeo--pagination-target="next"
      data-action="stimeo--pagination#next">Next</button>
  </nav>`;

const calendar = ({ month = "2026-05", selected = "", id = 'id="host"', value = "" } = {}) => `
  <div ${id} HOST ${month && `data-stimeo--calendar-month-value="${month}"`}
       data-stimeo--calendar-selected-value="${selected}" data-stimeo--calendar-locale-value="en">
    <button type="button" id="previous" data-action="stimeo--calendar#prev">Previous</button>
    <span data-stimeo--calendar-target="label"></span>
    <button type="button" id="next" data-action="stimeo--calendar#next">Next</button>
    <input type="hidden" name="day" value="${value}" data-stimeo--calendar-target="field">
    <table role="grid"><tbody data-stimeo--calendar-target="grid"
      data-action="keydown->stimeo--calendar#onKeydown click->stimeo--calendar#select">
      ${`<tr role="row">${'<td role="gridcell" tabindex="-1" data-stimeo--calendar-target="day"></td>'.repeat(7)}</tr>`.repeat(6)}
    </tbody></table>
  </div>`;
const day = (date: string) => query(`[data-date="${date}"][data-outside="false"]`);
const month = () => ({
  label: query("[data-stimeo--calendar-target='label']").textContent,
  days: all("[data-outside='false']").length,
  selected: all("[aria-selected='true']").map(({ dataset }) => dataset.date),
  field: query<HTMLInputElement>('[name="day"]').value,
});
const showing = (label: string, days: number, selected?: string) => ({
  label,
  days,
  selected: selected ? [selected] : [],
  field: selected ?? "",
});

interface View {
  readonly name: string;
  readonly controller: ControllerConstructor;
  readonly value: string;
  /** What the server renders, over and over, and what it renders once its own value changed. */
  readonly page: string;
  readonly changed: string;
  /** Moves the component off what the server rendered, as the user does. */
  readonly act: () => void;
  readonly shows: () => unknown;
  /** What `shows` reads after `act`, and after the morph into `changed`. */
  readonly acted: unknown;
  readonly followed: unknown;
  /** The events that report the change of the server's. */
  readonly reports: readonly string[];
}

/** Components whose view the user moves — a step, a page, a month — across Turbo morphs. */
const views: readonly View[] = [
  {
    name: "stepper",
    controller: StepperController,
    value: "index",
    page: stepper("0"),
    changed: stepper("1"),
    act: () => step(2),
    shows: () => [states(), all("[aria-current]").map(({ textContent }) => textContent)],
    acted: [["complete", "complete", "current"], ["2"]],
    followed: [["complete", "current", "upcoming"], ["1"]],
    reports: ["reconcile"],
  },
  {
    name: "step-indicator",
    controller: StepIndicatorController,
    value: "index",
    page: indicator("0"),
    changed: indicator("1"),
    act: () => void move(2),
    shows: () => [
      states(),
      all("[aria-current]").map(({ textContent }) => textContent),
      byId("host").style.getPropertyValue("--stimeo--step-indicator-ratio"),
    ],
    acted: [["complete", "complete", "current"], ["Payment"], "1"],
    followed: [["complete", "current", "upcoming"], ["Shipping"], "0.5"],
    reports: [],
  },
  {
    name: "pagination",
    controller: PaginationController,
    value: "page",
    page: pagination("1"),
    changed: pagination("2"),
    act: () => {
      for (const _ of [1, 2]) byId("next").click();
    },
    shows: () => [
      all("[aria-current]").map(({ dataset }) => dataset.page),
      ["prev", "next"].map((id) => (byId(id) as HTMLButtonElement).disabled),
    ],
    acted: [["3"], [false, true]],
    followed: [["2"], [false, false]],
    reports: ["reconcile"],
  },
  {
    name: "calendar",
    controller: CalendarController,
    value: "month",
    page: calendar(),
    changed: calendar({ month: "2026-09" }),
    act: () => byId("next").click(),
    shows: month,
    acted: showing("June 2026", 30),
    followed: showing("September 2026", 30),
    reports: ["monthchange"],
  },
];

cleanUpMorphPage();

const hosted = (html: string, name: string) =>
  html.replace("HOST", `data-controller="stimeo--${name}"`);
const names = () => events.map((each) => each.split(" ")[0]);

describe.each(views)("$name across Turbo morphs", (view) => {
  const { name, controller, act, shows, acted, followed } = view;
  const [page, changed] = [hosted(view.page, name), hosted(view.changed, name)];
  const begin = async (html = page) => {
    await start(html, { [name]: controller });
    listen(...["change", "monthchange", "reconcile"].map((type) => `stimeo--${name}:${type}`));
  };
  const beginAway = async () => {
    await begin();
    act();
    await tick();
    expect(shows()).toEqual(acted);
    events.length = 0;
  };

  it.each(morphs)("stays where the user moved it through a morph of %s", async (_, morph) => {
    await beginAway();
    for (const _ of [1, 2]) await morph(page);
    expect([shows(), events]).toEqual([acted, []]);
  });

  it("goes where the server moves it, and stays where the user moves it next", async () => {
    await beginAway();
    for (const _ of [1, 2]) await refresh(changed);
    expect([shows(), names()]).toEqual([followed, view.reports]);
    await refresh(page);
    act();
    await tick();
    for (const _ of [1, 2]) await refresh(page);
    expect(shows()).toEqual(acted);
  });

  it("stays where the user moved it as the morph moves the element", async () => {
    await beginAway();
    await refresh(`<section>${page}</section>`);
    expect(byId("host").parentElement?.localName).toBe("section");
    expect([shows(), events]).toEqual([acted, []]);
  });

  it("stays where the user moved it on a page from the cache", async () => {
    await beginAway();
    await begin(byId("page").innerHTML);
    expect(shows()).toEqual(acted);
    for (const _ of [1, 2]) await refresh(page);
    expect([shows(), events]).toEqual([acted, []]);
  });

  it("leaves its place to the server once the identifier is gone", async () => {
    const attribute = `data-stimeo--${name}-${view.value}-value`;
    const place = () => byId("host").getAttribute(attribute);
    await beginAway();
    byId("host").removeAttribute("data-controller");
    await tick();
    const server = document.createElement("div");
    server.innerHTML = page;
    const rendered = query("#host", server).getAttribute(attribute);
    expect(place()).toBe(rendered);

    await beginAway();
    await refresh(view.page);
    expect(place()).toBe(rendered);
  });
});

describe("stepper and pagination across Turbo morphs", () => {
  it.each([
    ["without an id", { id: "" }],
    ["of another stepper", { id: 'data-value="b"' }],
  ])("shows the server's step in an element %s", async (_, other) => {
    const own = other.id && { id: 'data-value="a"' };
    await start(hosted(stepper("0", { ...other, ...own }), "stepper"), {
      stepper: StepperController,
    });
    step(1);
    await refresh(hosted(stepper("0", other), "stepper"));
    expect(states()).toEqual(["current", "upcoming", "upcoming"]);
  });

  it("clamps a kept step to the steps the server renders", async () => {
    await start(hosted(stepper("0"), "stepper"), { stepper: StepperController });
    step(2);
    await refresh(hosted(stepper("0", { count: 2 }), "stepper"));
    expect(states()).toEqual(["complete", "current"]);
  });

  it("clamps a kept page to the total the server renders, with the boundary it makes", async () => {
    await start(hosted(pagination("1"), "pagination"), { pagination: PaginationController });
    for (const _ of [1, 2]) byId("next").click();
    await refresh(hosted(pagination("1", "2"), "pagination"));
    expect(query("[aria-current]").dataset.page).toBe("2");
    expect((byId("next") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("calendar across Turbo morphs", () => {
  const page = (options: Parameters<typeof calendar>[0] = {}) =>
    hosted(calendar(options), "calendar");
  const begin = async (options: Parameters<typeof calendar>[0] = {}) => {
    await start(page(options), { calendar: CalendarController });
    listen("stimeo--calendar:monthchange", "stimeo--calendar:reconcile");
  };

  it.each(morphs)("follows the server's day and keeps the month, in %s", async (what, morph) => {
    const options = { selected: "2026-05-12", value: "2026-05-12" };
    await begin(options);
    day("2026-05-20").click();
    byId("next").click();
    byId("previous").click();
    await tick();
    expect(month()).toEqual(showing("May 2026", 31, "2026-05-20"));
    events.length = 0;
    for (const _ of [1, 2]) await morph(page(options));
    // The day is the Value of the element, which only a morph of the whole page renders.
    const isPage = what === "the page";
    expect(month()).toEqual(showing("May 2026", 31, isPage ? "2026-05-12" : "2026-05-20"));
    expect(names()).toEqual(isPage ? ["reconcile"] : []);
  });

  it.each(["", 'id="host"'])("opens a grid the server gives no month, with '%s'", async (id) => {
    const options = { month: "", selected: "2026-05-12", id };
    await begin(options);
    byId("next").click();
    await tick();
    events.length = 0;
    for (const _ of [1, 2]) await refresh(page(options));
    expect(month()).toMatchObject({ label: id ? "June 2026" : "May 2026" });
    expect(names()).toEqual(id ? [] : ["monthchange"]);
  });

  it("opens on the month the server selects a day in, in another calendar", async () => {
    await begin({ month: "", selected: "2026-05-12", id: 'data-value="a"' });
    await refresh(page({ month: "", selected: "2026-09-01", id: 'data-value="b"' }));
    expect(month().label).toBe("September 2026");
  });

  it("keeps the focus on the day the keys moved it to", async () => {
    await begin();
    day("2026-05-01").focus();
    press(day("2026-05-01"), "ArrowRight");
    for (const _ of [1, 2]) await refresh(page());
    expect(document.activeElement).toBe(day("2026-05-02"));
    expect(all('[tabindex="0"]')).toEqual([day("2026-05-02")]);
  });

  it("steps the month in every day while the target attribute of one is away", async () => {
    await begin();
    const attribute = "data-stimeo--calendar-target";
    const cell = all("td")[10] as HTMLElement;
    cell.removeAttribute(attribute);
    byId("next").click();
    cell.setAttribute(attribute, "day");
    await tick();
    expect(new Set(all("td").map(({ dataset }) => dataset.date)).size).toBe(42);
    expect(month()).toEqual(showing("June 2026", 30));
  });

  it("shows the date of a day that arrives and of those behind it, and frees one that left", async () => {
    await begin();
    const cells = all("td");
    const [first, last] = [cells[0], cells[41]] as [HTMLElement, HTMLElement];
    first.removeAttribute("data-stimeo--calendar-target");
    await tick();
    expect(first.matches("[data-date], [aria-selected], [data-outside]")).toBe(false);
    expect(cells[1]?.dataset.date).toBe("2026-04-26");
    first.setAttribute("data-stimeo--calendar-target", "day");
    await tick();
    expect([first.dataset.date, last.dataset.date]).toEqual(["2026-04-26", "2026-06-06"]);
  });

  it("frees a day that left while the calendar was away", async () => {
    await begin();
    const first = all("td")[0] as HTMLElement;
    await unmarkWhileAway(first, "calendar");
    expect(first.matches("[data-date], [aria-selected]")).toBe(false);
    expect(all("td")[1]?.dataset.date).toBe("2026-04-26");
  });
});
