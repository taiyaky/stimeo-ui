import type { ControllerConstructor } from "@hotwired/stimulus";
import { describe, expect, it } from "vitest";
import { events, listen, refresh, start } from "./component_morphs";
import { query } from "./dom";
import { containItem, readItem } from "./item_container";
import { tick } from "./timing";

/** A component the user has used, on a page that moves on to the next item. */
export interface HandedOver {
  readonly name: string;
  /** The controllers of the page, named without `stimeo--`; the first is the component's. */
  readonly controllers: Readonly<Record<string, ControllerConstructor>>;
  readonly html: string;
  /** Uses the component as the user does. */
  readonly act: () => void | Promise<void>;
}

/**
 * Rewrites attributes down to the first nested controller on each branch, including its root.
 * An observer can receive these records after a morph moves the elements into the next item.
 */
const rewriteInside = (component: Element): void => {
  for (const element of component.querySelectorAll("*")) {
    if (element.parentElement?.closest("[data-controller]") !== component) continue;
    for (const { name, value } of [...element.attributes]) element.setAttribute(name, value);
  }
};

/**
 * Checks that the action changes the first item's state, then compares the next item's state
 * and events after a morph with a fresh load of that item. The fresh page uses the focused
 * element's ID, when available, to restore focus.
 */
export const itStartsOver = (cases: readonly HandedOver[]): void => {
  describe.each([
    ["", () => {}],
    [", whose observers hear of what is in the next one", rewriteInside],
  ] as const)("another item's container%s", (_, prepare) => {
    it.each(cases)("starts $name over", async ({ name, controllers, html, act }) => {
      const [controller] = Object.values(controllers) as [ControllerConstructor];
      const selector = `[data-controller~="stimeo--${name}"]`;
      const page = (key: string) => containItem([html, selector, key]);
      const { events: types = [] } = controller as unknown as { events?: readonly string[] };
      listen("change", ...types.map((type) => `stimeo--${name}:${type}`));
      await start(page("item-1"), controllers);
      const former = query(selector);
      const unused = readItem();
      await act();
      await tick();
      expect(readItem()).not.toEqual(unused);
      events.length = 0;

      prepare(former);
      await refresh(page("item-2"));
      expect(query(selector)).not.toBe(former);
      const started = [readItem(), [...events]];

      events.length = 0;
      await start(page("item-2"), controllers, document.activeElement?.id);
      expect(started).toEqual([readItem(), events]);
    });
  });
};
