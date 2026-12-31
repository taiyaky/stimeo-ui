import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataGridController, RadioGroupController, stimeoControllers } from "../src/index";
import { forgetMorphFocus, morphedLists } from "../src/utils/morph_focus";
import { cleanUpMorphPage, refresh, start } from "./helpers/component_morphs";
import { byId, query } from "./helpers/dom";
import {
  focusableOf,
  goneFrom,
  MORPHED_LISTS,
  type MorphedList,
  NAMES,
  nextTo,
} from "./helpers/morphed_lists";
import { tick } from "./helpers/timing";

describe("a list whose item goes in a morph with the focus", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 1, 12) });
  });
  cleanUpMorphPage();
  afterEach(() => {
    vi.useRealTimers();
    forgetMorphFocus();
  });

  describe.each(Object.entries(MORPHED_LISTS))("%s", (name, list) => {
    const identifier = `stimeo--${name.split(" ")[0]}`;
    const show = (html: string) => {
      const controller = stimeoControllers[identifier as keyof typeof stimeoControllers];
      return start(html, { [identifier.replace("stimeo--", "")]: controller });
    };
    const id = (item: string) => focusableOf(list, item);

    it.each(["removed", "hidden"])("has the focus in it as the item is %s", async (fate) => {
      expect(goneFrom(list)).not.toEqual([]);
      for (const gone of goneFrom(list)) {
        await show(list.page(NAMES));
        byId(id(gone)).focus();
        const left = NAMES.filter((each) => each !== gone);
        await refresh(fate === "removed" ? list.page(left) : list.page(NAMES, gone));
        await tick();
        expect(document.activeElement?.id, gone).toBe(id(nextTo(list, gone)));
      }
    });

    it("reports nothing of its own as it sends the focus on", async () => {
      const dispatch = vi.spyOn(HTMLElement.prototype, "dispatchEvent");
      const types = () => dispatch.mock.calls.map(([{ type }]) => type);
      /** What the component says as `gone` goes while the focus is on the element `at`. */
      const reported = async (gone: string, html: string, at: string) => {
        await show(`<button id="outside"></button>${list.page(NAMES)}`);
        byId(at).focus();
        dispatch.mockClear();
        await refresh(`<button id="outside"></button>${html}`);
        await tick();
        expect(document.activeElement?.id).toBe(at === "outside" ? at : id(nextTo(list, gone)));
        expect(types().includes("focusin")).toBe(at !== "outside");
        return types().filter((type) => type.startsWith("stimeo--"));
      };
      expect(goneFrom(list)).not.toEqual([]);
      for (const gone of goneFrom(list)) {
        const left = NAMES.filter((each) => each !== gone);
        for (const html of [list.page(left), list.page(NAMES, gone)]) {
          const sent = await reported(gone, html, id(gone));
          expect(sent, gone).toEqual(await reported(gone, html, "outside"));
          expect(sent.filter((type) => !type.endsWith(":reconcile"))).toEqual([]);
        }
      }
      dispatch.mockRestore();
    });

    it("answers for its items while it is connected", async () => {
      const before = morphedLists.size;
      await show(list.page(NAMES));
      expect(morphedLists.size).toBe(before + 1);
      query("[data-controller]").removeAttribute("data-controller");
      await tick();
      expect(morphedLists.size).toBe(before);
    });
  });

  it("has the Tab stop on the radio with the focus, which stays unchecked", async () => {
    const { page } = MORPHED_LISTS["radio-group"] as MorphedList;
    await start(page(NAMES), { "radio-group": RadioGroupController });
    byId("b").focus();
    for (const html of [page(NAMES, "b"), page(["a", "c"])]) {
      await refresh(html);
      expect(document.activeElement?.id).toBe("c");
      expect(query('[tabindex="0"]').id).toBe("c");
      expect(byId("a").getAttribute("aria-checked")).toBe("true");
    }
  });

  it("stays in the column of a grid, or in the last cell of a shorter row", async () => {
    const at = (part: string) => `data-stimeo--data-grid-target="${part}"`;
    const page = (rows: Readonly<Record<string, number>>) => `<div role="grid" aria-label="Grid"
      data-controller="stimeo--data-grid">${Object.entries(rows)
        .map(
          ([name, length]) =>
            `<div id="${name}" role="row" ${at("row")}>${Array.from(
              { length },
              (_, column) => `<span id="${name}${column}" role="gridcell" ${at("cell")}></span>`,
            ).join("")}</div>`,
        )
        .join("")}</div>`;
    await start(page({ a: 3, b: 3, c: 2, d: 3 }), { "data-grid": DataGridController });
    byId("a2").focus();
    await refresh(page({ b: 3, c: 2, d: 3 }));
    expect(document.activeElement?.id).toBe("b2");
    await refresh(page({ c: 2, d: 3 }));
    expect(document.activeElement?.id).toBe("c1");
    expect(query('[tabindex="0"]').id).toBe("c1");
  });
});
