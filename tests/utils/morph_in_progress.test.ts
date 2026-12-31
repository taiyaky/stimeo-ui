import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byId, query } from "../helpers/dom";
import { asTrusted, reportLeaving, reportRemovals } from "../helpers/removal_reports";
import { separateCopy } from "../helpers/separate_copy";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

const load = () => separateCopy(() => import("../../src/utils/morph_in_progress"));

/**
 * When a morph is under way, as reported by isMorphing and followMorphs across utility copies.
 */
describe("a morph under way", () => {
  const cancel = (event: Event) => event.preventDefault();
  beforeEach(() => {
    document.body.innerHTML = '<main><p id="note">Page</p></main>';
  });
  afterEach(() => {
    document.removeEventListener("turbo:before-morph-element", cancel);
    vi.restoreAllMocks();
  });
  const page = () => document.querySelector("main") as HTMLElement;
  const rendered = () => {
    const next = page().cloneNode(true) as HTMLElement;
    (next.firstElementChild as HTMLElement).title = "Server";
    return next;
  };
  /** Morphs the page and tells what `read` says as the paragraph's `title` is rendered. */
  const during = (read: () => boolean): boolean[] => {
    const said: boolean[] = [];
    const note = (event: Event) => {
      const { attributeName } = (event as CustomEvent<{ attributeName: string }>).detail;
      if (attributeName === "title") said.push(read());
    };
    document.addEventListener("turbo:before-morph-attribute", note);
    morphElement(page(), rendered());
    document.removeEventListener("turbo:before-morph-attribute", note);
    return said;
  };

  it("lasts from the first element of the morph to the end of its task", async () => {
    const { followMorphs, isMorphing } = await load();
    followMorphs();
    expect(isMorphing()).toBe(false);
    expect(during(isMorphing)).toEqual([true]);
    await Promise.resolve();
    expect(isMorphing()).toBe(false);
  });

  it("is told to a listener that comes first on what is morphed", async () => {
    const { followMorphs, isMorphing } = await load();
    followMorphs();
    const said: boolean[] = [];
    page().addEventListener("turbo:before-morph-element", () => said.push(isMorphing()), {
      once: true,
    });
    morphElement(page(), rendered());
    expect(said).toEqual([true]);
  });

  it("ends as well where the page cancels the morph", async () => {
    const { followMorphs, isMorphing } = await load();
    followMorphs();
    document.addEventListener("turbo:before-morph-element", cancel);
    morphElement(page(), rendered());
    await Promise.resolve();
    expect(isMorphing()).toBe(false);
  });

  it("is told of each of the morphs that follow one another", async () => {
    const { followMorphs, isMorphing } = await load();
    followMorphs();
    const first = during(isMorphing);
    page().querySelector("p")?.removeAttribute("title");
    const second = during(isMorphing);
    await Promise.resolve();
    page().querySelector("p")?.removeAttribute("title");
    const third = during(isMorphing);
    await Promise.resolve();
    expect([first, second, third]).toEqual([[true], [true], [true]]);
    expect(isMorphing()).toBe(false);
  });

  it("lasts for a morph that starts in the task of the one before", async () => {
    const { followMorphs, isMorphing } = await load();
    followMorphs();
    const said: boolean[] = [];
    const goOn = () =>
      queueMicrotask(() => {
        queueMicrotask(() => said.push(isMorphing()));
        morphElement(page(), rendered());
      });
    document.addEventListener("turbo:morph-element", goOn, { once: true });
    morphElement(page(), rendered());
    await tick();
    expect(said).toEqual([true]);
  });

  it("is told by every copy, which share one listener", async () => {
    const first = await load();
    const second = await load();
    first.followMorphs();
    const add = vi.spyOn(document, "addEventListener").mockImplementation(() => {});
    second.followMorphs();
    expect(add).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(during(second.isMorphing)).toEqual([true]);
  });
});

/** The field events unlessByMorph and unlessTakenOut recognize as the user's. */
describe("an event of a field the user is in", () => {
  type Judge = "unlessByMorph" | "unlessTakenOut";
  let said: string[];

  const page = (inside: string) => {
    const main = document.createElement("main");
    main.innerHTML = `<form id="form">${inside}<p id="note" tabindex="-1"></p></form>`;
    return main;
  };
  const main = () => query("main");
  const row = (field: string) => `<p id="row">${field}</p>`;
  const input = (type: string) => row(`<input id="field" type="${type}">`);
  /** Shows `inside` with the user in its field, whose events that count by `judge` are said. */
  const show = async (judge: Judge, inside = input("text")) => {
    const utility = await load();
    utility.followMorphs();
    document.body.replaceChildren(page(inside));
    said = [];
    for (const type of ["change", "blur", "focusout", "input"]) {
      const hear = (event: Event) => {
        if ((event.target as Element).id === "field") utility[judge](event, () => said.push(type));
      };
      byId("form").addEventListener(type, hear, { capture: type === "blur" });
    }
    byId("field").focus();
  };
  /** Runs `act` as Turbo renders the note, with none of its events under way. */
  const amid = (act: () => void) => {
    const { setAttribute } = Element.prototype;
    vi.spyOn(Element.prototype, "setAttribute").mockImplementation(function (
      this: Element,
      name,
      value,
    ) {
      if (this === document.getElementById("note")) act();
      setAttribute.call(this, name, value);
    });
    const next = main().cloneNode(true) as HTMLElement;
    query("#note", next).title = "Saved";
    morphElement(main(), next);
  };
  const leaveFor = (to: string | null) => reportLeaving(byId("field"), to === null ? to : byId(to));
  const every = ["blur", "change", "focusout"];
  const destinations = [
    ["another element", "note"],
    ["nowhere", null],
  ] as const;

  afterEach(() => vi.restoreAllMocks());

  describe.each(["unlessByMorph", "unlessTakenOut"] as const)("by %s", (judge) => {
    it.each(destinations)("counts once as the focus goes to %s", async (_, to) => {
      await show(judge);
      leaveFor(to);
      await tick();
      expect(said.sort()).toEqual(every);
    });

    it.each([
      ["an input", input("text")],
      ["a textarea", row('<textarea id="field"></textarea>')],
    ])("does not count as a morph takes %s out", async (_, inside) => {
      await show(judge, inside);
      reportRemovals();
      morphElement(main(), page(""));
      await tick();
      expect(document.getElementById("field")).toBeNull();
      expect(said).toEqual([]);
    });

    it.each(destinations)("counts as Turbo's listener sends the focus to %s", async (_, to) => {
      await show(judge);
      let atOnce: string[] = [];
      byId("note").addEventListener("turbo:morph-element", () => {
        leaveFor(to);
        atOnce = [...said];
      });
      morphElement(main(), page(input("text")));
      await tick();
      // Whether the field stays is known only once the listener is over.
      const isPutOff = judge === "unlessTakenOut" && to === null;
      expect(atOnce.sort()).toEqual(isPutOff ? [] : every);
      expect(said.sort()).toEqual(every);
    });

    it("counts once as the focus goes to another element amid the morph", async () => {
      await show(judge);
      amid(() => leaveFor("note"));
      expect(said.sort()).toEqual(every);
      await tick();
      expect(said).toHaveLength(3);
    });

    it("does not count as the focus goes nowhere amid the morph", async () => {
      await show(judge);
      amid(() => leaveFor(null));
      await tick();
      expect(said).toEqual([]);
      byId("field").focus();
      leaveFor("note");
      expect(said.sort()).toEqual(every);
    });

    it("counts what a script dispatches amid the morph", async () => {
      await show(judge);
      amid(() => byId("field").dispatchEvent(new Event("change", { bubbles: true })));
      expect(said).toEqual(["change"]);
    });

    it.each(["checkbox", "radio", "file"])(
      "counts the change of an input of type %s amid the morph",
      async (type) => {
        await show(judge, input(type));
        amid(() => leaveFor(null));
        expect(said).toEqual(["change"]);
      },
    );

    it("counts an input at once, also amid the morph", async () => {
      await show(judge);
      amid(() =>
        asTrusted(["input"], () =>
          byId("field").dispatchEvent(new Event("input", { bubbles: true })),
        ),
      );
      expect(said).toEqual(["input"]);
    });
  });

  it.each([
    ["counts", "unlessByMorph", every],
    ["does not count", "unlessTakenOut", []],
  ] as const)("%s by %s as a script takes the field out", async (_, judge, expected) => {
    await show(judge);
    reportRemovals();
    byId("row").remove();
    await tick();
    expect(said.sort()).toEqual(expected);
  });

  it.each([
    ["counts", "unlessByMorph", every],
    ["does not count", "unlessTakenOut", []],
  ] as const)("%s by %s as Turbo's listener takes the field out", async (_, judge, expected) => {
    await show(judge);
    reportRemovals();
    byId("note").addEventListener("turbo:morph-element", () => byId("row").remove());
    morphElement(main(), page(input("text")));
    await tick();
    expect(document.getElementById("field")).toBeNull();
    expect(said.sort()).toEqual(expected);
  });

  it("counts for a field that a listener of the page took out as the user left it", async () => {
    await show("unlessTakenOut");
    byId("field").addEventListener("change", () => byId("row").remove());
    leaveFor(null);
    await tick();
    expect(said).toContain("change");
  });

  it("counts a call of the page's own, which comes with no event", async () => {
    const { followMorphs, unlessByMorph } = await load();
    followMorphs();
    document.body.replaceChildren(page(input("text")));
    const act = vi.fn();
    amid(() => unlessByMorph(undefined, act));
    expect(act).toHaveBeenCalledOnce();
  });
});
