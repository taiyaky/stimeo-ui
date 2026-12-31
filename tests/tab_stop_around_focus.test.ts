import type { ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarController } from "../src/controllers/calendar_controller";
import { stimeoControllers } from "../src/index";
import { forgetMorphFocus } from "../src/utils/morph_focus";
import { cleanUpMorphPage, events, listen, refresh, start } from "./helpers/component_morphs";
import { byId, query } from "./helpers/dom";
import { containItem } from "./helpers/item_container";
import { ROVING_LISTS } from "./helpers/roving_lists";
import { tick } from "./helpers/timing";

/** The ids of the elements inside the component that are a Tab stop by their `tabindex`. */
const stops = () =>
  [...document.querySelectorAll('[data-controller] [tabindex="0"]')].map(({ id }) => id);

/** The ids of the elements inside the component that it shows as chosen. */
const chosen = () =>
  ["checked", "current", "selected"].flatMap((state) =>
    [...document.querySelectorAll(`[data-controller] [aria-${state}="true"]`)].map(({ id }) => id),
  );

describe("a component that connects around the user", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 1, 12) });
  });
  cleanUpMorphPage();
  afterEach(() => {
    vi.useRealTimers();
    forgetMorphFocus();
  });

  describe.each(Object.entries(ROVING_LISTS))("%s", (name, { html, focused }) => {
    const [component = ""] = name.split(" ");
    const controller = stimeoControllers[
      `stimeo--${component}` as keyof typeof stimeoControllers
    ] as ControllerConstructor & { readonly events?: readonly string[] };
    const show = (page: string, at?: string) => start(page, { [component]: controller }, at);
    const inItem = (key: string) => containItem([html, "[data-controller]", key]);

    beforeEach(() => {
      listen(...(controller.events ?? []).map((type) => `stimeo--${component}:${type}`));
    });

    it("has the Tab stop on the item the user is on, on a page that just loaded", async () => {
      await show(html);
      const before = chosen();
      expect(before).not.toContain(focused);

      await show(html, focused);
      expect(document.activeElement?.id).toBe(focused);
      expect(stops()).toEqual([focused]);
      expect(chosen()).toEqual(before);
      expect(events).toEqual([]);
    });

    it("has it there after a morph into another item's container, and the ones after", async () => {
      await show(inItem("item-1"));
      const former = query("[data-controller]");
      byId(focused).focus();
      events.length = 0;

      for (const _ of [1, 2]) {
        await refresh(inItem("item-2"));
        await tick();
        expect(document.activeElement?.id).toBe(focused);
        expect(stops()).toEqual([focused]);
      }
      expect(former.isConnected).toBe(false);
      expect(events).toEqual([]);
    });

    it("has it where the component chooses once a style alone hides the item the user was on", async () => {
      await show(inItem("item-1"));
      const before = stops();
      expect(before).not.toContain(focused);
      byId(focused).focus();
      // A morph that moves the item keeps the element.
      byId(focused).checkVisibility = () => false;

      await refresh(inItem("item-2"));
      await tick();
      expect(stops()).toEqual(before);
    });

    it("has it where the page says while the user is somewhere else", async () => {
      const outside = '<button id="outside" type="button">Outside</button>';
      await show(html + outside, "outside");
      const [stop] = stops();
      expect(stop).not.toBe(focused);
      expect(stops()).toEqual([stop]);
    });
  });
});

describe("a calendar that connects again as a morph moves it", () => {
  cleanUpMorphPage();
  afterEach(forgetMorphFocus);

  const day = (date: string) => query(`[data-date="${date}"]`);
  const value = (name: string, is: string) => `data-stimeo--calendar-${name}-value="${is}"`;
  const month = (container: string, selected: string) => `<${container}><div id="host"
    data-controller="stimeo--calendar" ${value("month", "2026-05")} ${value("min", "2026-05-05")}
    ${value("selected", selected)}><div role="grid" aria-label="Day"
    data-stimeo--calendar-target="grid">${`<span role="gridcell" tabindex="-1"
      data-stimeo--calendar-target="day" data-action="click->stimeo--calendar#select"></span>`.repeat(
      42,
    )}</div></div></${container}>`;
  /** The day with the focus, and those that are a Tab stop. */
  const at = () => [
    document.activeElement?.getAttribute("data-date"),
    [...document.querySelectorAll<HTMLElement>('[tabindex="0"]')].map(
      ({ dataset }) => dataset.date,
    ),
  ];

  describe.each([
    ["in place", "section"],
    ["into another container", "article"],
  ])("%s", (_, container) => {
    it("has the Tab stop on the day the server chose, and the user where they were", async () => {
      await start(month("section", "2026-05-09"), { calendar: CalendarController });
      const host = byId("host");
      day("2026-05-09").focus();

      await refresh(month(container, "2026-05-12"));
      expect(byId("host")).toBe(host);
      expect(at()).toEqual(["2026-05-09", ["2026-05-12"]]);
    });

    it("leaves the Tab stop alone where the user is on a day that cannot be chosen", async () => {
      await start(month("section", "2026-05-09"), { calendar: CalendarController });
      day("2026-05-02").focus();
      day("2026-05-02").click();
      expect(at()).toEqual(["2026-05-02", ["2026-05-09"]]);

      await refresh(month(container, "2026-05-09"));
      expect(at()).toEqual(["2026-05-02", ["2026-05-09"]]);
    });
  });
});
