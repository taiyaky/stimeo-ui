import type { ControllerConstructor } from "@hotwired/stimulus";
import { describe, expect, it } from "vitest";
import { refresh, start } from "./component_morphs";
import { byId, query } from "./dom";
import { tick } from "./timing";

/** What the user types. */
const text = "1";

/** Where the server renders the component: on its own, or in one of two containers. */
const places: Record<string, (html: string) => string> = {
  alone: (html) => html,
  "in a section": (html) => `<section>${html}</section>`,
  "in another section": (html) => `<div><section id="other">${html}</section></div>`,
};
const moves = [
  ["alone", "in a section"],
  ["in a section", "alone"],
  ["in a section", "in another section"],
] as const;

/**
 * What the component `name`, without `stimeo--`, promises of a text the user is still typing into
 * its input as the component moves on the page, which has Stimulus connect it again.
 *
 * @param inside - Renders what is in the component, with `value` in the input `typed`.
 * @param served - What the server renders into it at first, and after that.
 */
export const describeTypedText = (
  name: string,
  controller: ControllerConstructor,
  inside: (value: string) => string,
  [first, ...served]: readonly [string, string, string] = ["", "7", "8"],
): void => {
  describe(`a text being typed into ${name}`, () => {
    const page = (value = first, place = "alone", identifier = `stimeo--${name}`) => {
      const html = `<div id="host" data-controller="${identifier}">${inside(value)}</div>`;
      return `<form>${places[place]?.(html)}<button type="button" id="after">After</button></form>`;
    };
    const input = () => query<HTMLInputElement>("#typed");
    const begin = async (place?: string) => {
      await start(page(first, place), { [name]: controller });
      input().focus();
      input().value = text;
      input().dispatchEvent(new InputEvent("input", { bubbles: true }));
    };
    /** Has the server render the page twice, and says what the input shows each time. */
    const seen = async (place?: string) => {
      const shown: string[] = [];
      for (const value of served) {
        await refresh(page(value, place));
        shown.push(input().value);
      }
      return shown;
    };

    it.each(moves)("stays as the server moves the component from %s to %s", async (from, to) => {
      await begin(from);
      const typed = input();
      expect(await seen(to)).toEqual(served.map(() => text));
      expect(input()).toBe(typed);
      byId("after").focus();
      await tick();
      expect(await seen(to)).toEqual(served);
    });

    describe.each([
      ["without a word", () => {}],
      ["with a report, as Chromium does", () => input().blur()],
    ])("as the page moves the component and the focus goes %s", (_, report) => {
      const move = () => {
        report();
        query("form").append(byId("host"));
      };

      it("stays", async () => {
        await begin();
        move();
        await tick();
        expect(input().value).toBe(text);
        expect(await seen()).toEqual(served.map(() => text));
      });

      it("ends once the focus comes back and leaves", async () => {
        await begin();
        move();
        input().focus();
        await tick();
        expect(await seen()).toEqual(served.map(() => text));
        byId("after").focus();
        await tick();
        expect(await seen()).toEqual(served);
      });
    });

    it("ends as the component goes, and as its identifier does", async () => {
      await begin();
      await refresh(page(served[0], "alone", ""));
      expect(input().value).toBe(served[0]);
      await begin();
      const host = byId("host");
      host.remove();
      await tick();
      query("form").prepend(host);
      await tick();
      expect(await seen()).toEqual(served);
    });
  });
};
