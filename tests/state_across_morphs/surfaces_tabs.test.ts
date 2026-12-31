import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DialogController } from "../../src/controllers/dialog_controller";
import { TabsController } from "../../src/controllers/tabs_controller";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** The tabs a server renders, by name, in order. */
interface Rendered {
  readonly names?: string;
  /** The tab it selects; none where it leaves that to the component. */
  readonly selected?: string;
  readonly identified?: boolean;
  /** Which side of a pair names the other; their places alone tell the pairs where none does. */
  readonly named?: "tab" | "panel";
}

const ACTIONS = "click->stimeo--tabs#select keydown->stimeo--tabs#onKeydown";
const HOST = 'data-controller="stimeo--tabs"';

const tab = (name: string, { selected, identified = true, named }: Rendered) => {
  const state = selected
    ? `aria-selected="${name === selected}" tabindex="${name === selected ? 0 : -1}"`
    : "";
  return `<button ${identified ? `id="tab${name}"` : ""} type="button" role="tab" ${state}
                  ${named === "tab" ? `aria-controls="panel${name}"` : ""}
                  data-stimeo--tabs-target="tab" data-action="${ACTIONS}">${name}</button>`;
};
const panel = (name: string, { selected, identified = true, named }: Rendered) =>
  `<div ${identified ? `id="panel${name}"` : ""} role="tabpanel" data-stimeo--tabs-target="panel"
        ${named === "panel" ? `aria-labelledby="tab${name}"` : ""}
        ${selected && name !== selected ? "hidden" : ""}><input aria-label="${name}"></div>`;
const render = (rendered: Rendered = {}, host = HOST) => {
  const names = [...(rendered.names ?? "ABC")];
  return `<div id="host" ${host}>
      <div role="tablist" data-stimeo--tabs-target="list">
        ${names.map((name) => tab(name, rendered)).join("")}</div>
      ${names.map((name) => panel(name, rendered)).join("")}</div>`;
};

const tabs = () => [...byId("host").querySelectorAll<HTMLElement>('[role="tab"]')];
const tabNamed = (name: string) => tabs().find((each) => each.textContent === name) as HTMLElement;
/** The names of the selected tabs, of the tab stops, and of the panels in view. */
const shows = () => {
  const names = (elements: HTMLElement[]) => elements.map((each) => each.textContent).join("");
  const panels = [...byId("host").querySelectorAll<HTMLElement>('[role="tabpanel"]')];
  return [
    names(tabs().filter((each) => each.getAttribute("aria-selected") === "true")),
    names(tabs().filter((each) => each.tabIndex === 0)),
    panels
      .filter((each) => !each.hidden)
      .map((each) => query("input", each).getAttribute("aria-label"))
      .join(""),
  ];
};
const only = (name: string) => [name, name, name];

defineStateAcrossMorphs(
  [
    { name: "tabs", selected: "A", changed: "C" },
    { name: "tabs the server selects none of", selected: undefined, changed: "C" },
  ].map(({ name, selected, changed }) => ({
    name,
    identifier: "stimeo--tabs",
    controller: TabsController,
    page: render({ selected }, "HOST"),
    changed: render({ selected: changed }, "HOST"),
    act: () => {
      tabNamed("B").focus();
      tabNamed("B").click();
    },
    shows,
    acted: only("B"),
    followed: only("C"),
    goesOn: () => {
      press(tabNamed("B"), "ArrowRight");
      expect(shows()).toEqual(only("C"));
      expect(document.activeElement).toBe(tabNamed("C"));
    },
  })),
);

describe("tabs whose server or page changes them", () => {
  let application: Application;
  const events: unknown[] = [];
  const report = (event: Event) => events.push((event as CustomEvent).detail);
  const page = (rendered?: Rendered) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = render(rendered);
    return root;
  };
  /** Starts with tab B, or the one given, selected by the user. */
  const start = async (rendered?: Rendered, chosen = "B") => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register("stimeo--tabs", TabsController);
    await tick();
    tabNamed(chosen).click();
    expect(shows()).toEqual(only(chosen));
    events.length = 0;
    document.addEventListener("stimeo--tabs:change", report);
  };
  const morph = async (rendered?: Rendered) => {
    morphElement(byId("page"), page(rendered));
    await tick();
  };
  const element = (html: string) => {
    const template = document.createElement("template");
    template.innerHTML = html;
    return template.content.firstElementChild as HTMLElement;
  };

  afterEach(() => {
    document.removeEventListener("stimeo--tabs:change", report);
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it.each<[string, Rendered, Rendered, string]>([
    ["keeps the tab as one before it goes", { selected: "B" }, { names: "BC", selected: "B" }, "C"],
    ["keeps the tab as one comes first", { selected: "A" }, { names: "ZABC", selected: "A" }, "B"],
    [
      "keeps the tab as they change places",
      { selected: "A" },
      { names: "CBA", selected: "A" },
      "B",
    ],
    [
      "selects a new tab the server selects",
      { selected: "A" },
      { names: "ABCD", selected: "D" },
      "D",
    ],
    [
      "selects the server's as the tab goes",
      { selected: "A" },
      { names: "AC", selected: "A" },
      "A",
    ],
    ["selects the first as the tab goes", {}, { names: "CA" }, "C"],
    ["starts over where nothing tells the tabs", { identified: false }, { identified: false }, "A"],
    [
      "starts over at the server's where nothing tells the tabs",
      { selected: "C", identified: false },
      { selected: "C", identified: false },
      "C",
    ],
  ])("%s", async (_, before, after, expected) => {
    await start(before, before.selected === "B" ? "C" : "B");

    for (const __ of [1, 2]) await morph(after);

    expect(shows()).toEqual(only(expected));
    expect(events).toEqual([]);
  });

  it("counts from the server's tab in the task of the morph", async () => {
    await start({ selected: "A" });
    morphElement(byId("page"), page({ selected: "C" }));

    tabNamed("A").click();

    expect(events).toEqual([{ index: 0, total: 3, previous: 2, reason: "user" }]);
    await tick();
    expect(shows()).toEqual(only("A"));
  });

  it("steps from the server's tab in the task of the morph", async () => {
    await start({ selected: "A" });
    morphElement(byId("page"), page({ selected: "C" }));

    press(tabNamed("B"), "ArrowLeft");

    expect(events).toEqual([{ index: 0, total: 3, previous: 2, reason: "user" }]);
    expect(document.activeElement).toBe(tabNamed("A"));
  });

  it("follows the server where the same morph moves the component", async () => {
    await start({ selected: "A" });
    byId("page").insertAdjacentHTML("beforeend", '<div id="away"></div>');
    const rendered = page({ selected: "C" });
    rendered.insertAdjacentHTML("beforeend", '<div id="away"></div>');
    query("#away", rendered).append(query("#host", rendered));

    morphElement(byId("page"), rendered);
    await tick();

    expect(byId("away").contains(byId("host"))).toBe(true);
    expect(shows()).toEqual(only("C"));
  });

  it("starts from the tab the page marks while it is away", async () => {
    await start({ selected: "A" });
    const host = byId("host");
    host.remove();
    await tick();
    for (const each of host.querySelectorAll('[role="tab"]')) {
      each.setAttribute("aria-selected", String(each.textContent === "C"));
    }

    byId("page").append(host);
    await tick();

    expect(shows()).toEqual(only("C"));
  });

  it("moves focus out of a panel that a morph hides, to the tab in its place", async () => {
    await start({ selected: "A" });
    query("input", byId("panelB")).focus();

    await morph({ selected: "C" });

    expect(shows()).toEqual(only("C"));
    expect(document.activeElement).toBe(tabNamed("C"));
  });

  it("shows the selection on a pair the page adds, whatever that says", async () => {
    await start({ selected: "A" });

    query('[role="tablist"]').prepend(element(tab("Z", { selected: "Z" })));
    tabNamed("Z").after(element(tab("Y", {})));
    query('[role="tablist"]').after(element(panel("Z", { selected: "Z" })));
    byId("panelZ").after(element(panel("Y", {})));
    await tick();

    expect(shows()).toEqual(only("B"));
    expect(tabs().map((each) => each.getAttribute("aria-selected"))).toEqual([
      "false",
      "false",
      "false",
      "true",
      "false",
    ]);
    expect(events).toEqual([]);
  });

  it.each<[string, () => void, string[]]>([
    [
      "a tab comes",
      () => query('[role="tablist"]').append(element(tab("Z", { selected: "Z" }))),
      only("B"),
    ],
    ["a panel comes", () => byId("host").append(element(panel("Z", { selected: "Z" }))), only("B")],
    ["the tab chosen goes", () => tabNamed("B").remove(), only("A")],
    ["another tab goes", () => tabNamed("A").remove(), only("B")],
    ["another panel goes", () => byId("panelA").remove(), only("B")],
    // No other panel is the one of the tab chosen, which waits for its own.
    ["the panel chosen goes", () => byId("panelB").remove(), ["B", "B", ""]],
  ])("shows one selection where %s alone", async (_, change, expected) => {
    await start({ selected: "A" });

    change();
    await tick();

    expect(shows()).toEqual(expected);
    expect(events).toEqual([]);
  });

  describe("where tabs and panels come and go in tasks of their own", () => {
    const list = () => query('[role="tablist"]');
    type Named = Rendered["named"];
    const comes = (name: string, named?: Named) => ({
      tab: () => list().prepend(element(tab(name, { selected: name, named }))),
      panel: () => list().after(element(panel(name, { selected: name, named }))),
    });
    const goes = (name: string) => ({
      tab: () => tabNamed(name).remove(),
      panel: () => byId(`panel${name}`).remove(),
    });

    /** Opens a dialog in the panel of tab B, with focus on its field. */
    const openInside = async () => {
      application.register("stimeo--dialog", DialogController);
      byId("panelB").insertAdjacentHTML(
        "beforeend",
        `<div data-controller="stimeo--dialog">
           <button type="button" id="ask" data-action="stimeo--dialog#open">Open</button>
           <div id="modal" role="dialog" aria-label="Modal" hidden
                data-stimeo--dialog-target="dialog"><input id="field" aria-label="Name"></div>
         </div>`,
      );
      await tick();
      byId("ask").click();
      byId("field").focus();
    };

    type Steps = (named: Named) => (() => void)[];
    const ONE_BY_ONE: [string, Steps][] = [
      ["a tab goes, then its panel", () => [goes("A").tab, goes("A").panel]],
      ["a panel goes, then its tab", () => [goes("A").panel, goes("A").tab]],
      ["a tab comes, then its panel", (named) => [comes("Z", named).tab, comes("Z", named).panel]],
      ["a panel comes, then its tab", (named) => [comes("Z", named).panel, comes("Z", named).tab]],
      [
        "two pairs go, tabs first",
        () => [goes("A").tab, goes("C").tab, goes("A").panel, goes("C").panel],
      ],
      [
        "a morph takes the tab, then the panel",
        () => [
          () => {
            const row = element(list().outerHTML);
            query("#tabA", row).remove();
            morphElement(list(), row);
          },
          goes("A").panel,
        ],
      ],
    ];
    /** Changes that leave one panel for each tab, with another one in the place of the tab. */
    const EVEN: [string, Steps][] = [
      [
        "a tab goes and another comes before their panels do",
        (named) => [
          goes("A").tab,
          () => list().append(element(tab("D", { named }))),
          goes("A").panel,
          () => byId("host").append(element(panel("D", { named }))),
        ],
      ],
      ["the tabs change places", () => [() => list().append(tabNamed("A"))]],
      ["the panels change places", () => [() => byId("panelA").before(byId("panelC"))]],
    ];

    it.each<[string, Named, Steps]>([
      ...ONE_BY_ONE.map(([what, steps]): [string, Named, Steps] => [what, undefined, steps]),
      ...[...ONE_BY_ONE, ...EVEN].flatMap(([what, steps]) =>
        (["tab", "panel"] as const).map((named): [string, Named, Steps] => [
          `${what}, where each ${named} names its pair`,
          named,
          steps,
        ]),
      ),
    ])("leaves the panel chosen as the user has it while %s", async (_, named, steps) => {
      await start({ selected: "A", named });
      await openInside();
      const shown: string[] = [];
      const seen = new MutationObserver((records) => {
        for (const { target } of records) {
          if (target instanceof HTMLElement && target.id.startsWith("panel") && !target.hidden) {
            shown.push(target.id);
          }
        }
      });
      seen.observe(byId("host"), { attributes: true, attributeFilter: ["hidden"], subtree: true });

      for (const step of steps(named)) {
        step();
        await tick();
        expect(shows()).toEqual(only("B"));
        expect(byId("modal").hidden).toBe(false);
        expect(document.activeElement).toBe(byId("field"));
      }

      seen.disconnect();
      // What another panel holds is not loaded meanwhile.
      expect(shown).toEqual([]);
      expect(events).toEqual([]);
    });

    describe.each([
      ["their places tell", undefined],
      ["each tab names", "tab"],
      ["each panel names", "panel"],
    ] as const)("the panels of pairs that %s", (_, named) => {
      const arrives = async (name: string) => {
        byId("host").append(element(panel(name, { named })));
        await tick();
      };
      /** Starts on a page with the panels given only. */
      const startWith = async (names: string) => {
        document.body.replaceChildren(page({ named }));
        for (const name of "ABC") if (!names.includes(name)) goes(name).panel();
        application = Application.start();
        application.register("stimeo--tabs", TabsController);
        await tick();
      };

      it("shows the panel of the tab chosen as it comes, with another still to come", async () => {
        await startWith("A");
        tabNamed("B").click();
        expect(shows()).toEqual(["B", "B", ""]);

        await arrives("B");
        expect(shows()).toEqual(only("B"));
        await arrives("C");
        expect(shows()).toEqual(only("B"));
      });

      it("shows the panel of the tab the user comes back to", async () => {
        await startWith("A");
        tabNamed("B").click();
        await arrives("B");

        press(tabNamed("B"), "ArrowRight");
        expect(shows()).toEqual(["C", "C", ""]);
        press(tabNamed("C"), "ArrowLeft");
        expect(shows()).toEqual(only("B"));
        tabNamed("B").click();

        expect(shows()).toEqual(only("B"));
      });

      it("shows the first panel of a page whose panels come one by one", async () => {
        await startWith("");

        for (const name of "ABC") {
          await arrives(name);
          expect(shows()).toEqual(only("A"));
        }
      });

      it("shows no other panel once the panel chosen has gone, and that one as it is back", async () => {
        await startWith("ABC");
        tabNamed("B").click();

        goes("B").panel();
        await tick();
        expect(shows()).toEqual(["B", "B", ""]);
        list().append(element(tab("Z", { named })));
        await tick();
        expect(shows()).toEqual(["B", "B", ""]);
        goes("A").panel();
        goes("C").panel();
        await arrives("B");

        expect(shows()).toEqual(only("B"));
      });

      it("shows the one of another tab only where nothing tells it is", async () => {
        await startWith("AC");

        tabNamed("B").click();
        expect(shows()).toEqual(["B", "B", named ? "" : "C"]);
        byId("panelC").before(element(panel("B", { named })));
        await tick();

        expect(shows()).toEqual(only("B"));
      });
    });

    it("shows the panel in the place of the tab chosen once there is one for each", async () => {
      await start({ selected: "A" });

      byId("panelA").before(byId("panelC"));
      list().append(tabNamed("A"));
      goes("A").tab();
      await tick();
      expect(shows()).toEqual(only("B"));
      goes("B").panel();
      await tick();

      expect(shows()).toEqual(["B", "B", "C"]);
    });

    it("gives the tab chosen the panel that takes the place of its own", async () => {
      await start({ selected: "A" });

      goes("A").tab();
      byId("panelB").replaceWith(element(panel("B", { selected: "A" })));
      await tick();

      expect(shows()).toEqual(only("B"));
    });

    it("shows no other panel until the tab chosen has gone as well", async () => {
      await start({ selected: "C" });

      goes("B").panel();
      await tick();
      expect(shows()).toEqual(["B", "B", ""]);
      goes("B").tab();
      await tick();

      expect(shows()).toEqual(only("C"));
    });

    it("keeps the panel where the user selects the same tab again, and pairs another", async () => {
      await start({ selected: "A" });
      goes("C").tab();
      await tick();
      goes("A").panel();
      byId("host").append(element(panel("D", {})));
      await tick();
      expect(shows()).toEqual(only("B"));

      tabNamed("B").click();
      expect(shows()).toEqual(only("B"));
      tabNamed("A").click();

      expect(shows()).toEqual(["A", "A", "B"]);
      expect(events).toEqual([{ index: 0, total: 2, previous: 1, reason: "user" }]);
    });

    it("pairs by place on a page that comes with more tabs than panels", async () => {
      document.body.replaceChildren(page({ selected: "B" }));
      goes("C").panel();
      application = Application.start();
      application.register("stimeo--tabs", TabsController);
      await tick();

      expect(shows()).toEqual(only("B"));
    });

    it("pairs by place with the tab the page marks while it is away", async () => {
      await start({ selected: "A" });
      goes("C").panel();
      const host = byId("host");
      host.remove();
      await tick();
      for (const each of host.querySelectorAll('[role="tab"]')) {
        each.setAttribute("aria-selected", String(each.textContent === "A"));
      }

      byId("page").append(host);
      await tick();

      expect(shows()).toEqual(only("A"));
    });
  });

  it("shows the selection once for all the pairs that come or go together", async () => {
    await start({ selected: "A" });
    const names = Array.from({ length: 40 }, (_, index) => `n${index}`);
    const write = vi.spyOn(AttributeLease.prototype, "write");

    query('[role="tablist"]').append(...names.map((name) => element(tab(name, {}))));
    byId("host").append(...names.map((name) => element(panel(name, {}))));
    await tick();
    expect(shows()).toEqual(only("B"));
    // A state and a tab stop for each tab, and whether its panel is hidden.
    expect(write).toHaveBeenCalledTimes(3 * 43);
    write.mockClear();
    for (const name of names) {
      tabNamed(name).remove();
      byId(`panel${name}`).remove();
    }
    await tick();

    expect(write).toHaveBeenCalledTimes(3 * 3);
    write.mockRestore();
  });

  it("keeps the tab chosen while the server selects none, and counts from its last", async () => {
    await start({ selected: "A" });

    for (const rendered of [{}, { selected: "A" }, {}]) {
      await morph(rendered);
      expect(shows()).toEqual(only("B"));
    }
    await morph({ selected: "C" });

    expect(shows()).toEqual(only("C"));
    expect(events).toEqual([]);
  });

  describe("where the tab the server selects is away for a while", () => {
    const [ALL, WITHOUT] = [{ selected: "A" }, { names: "BC", selected: "A" }];
    /** Starts with the server's tab, which nobody has touched. */
    const startAt = async (rendered: Rendered) => {
      document.body.replaceChildren(page(rendered));
      application = Application.start();
      application.register("stimeo--tabs", TabsController);
      await tick();
      expect(shows()).toEqual(only("A"));
      document.addEventListener("stimeo--tabs:change", report);
    };

    it("selects it again, silently, in place of the one the component put there", async () => {
      await startAt(ALL);

      for (const _ of [1, 2]) {
        await morph(WITHOUT);
        expect(shows()).toEqual(only("B"));
      }
      // The same one, which the page has replaced meanwhile, still stands in.
      tabNamed("B").replaceWith(element(tab("B", {})));
      await tick();
      await morph(ALL);

      expect(shows()).toEqual(only("A"));
      expect(events).toEqual([]);
    });

    it.each([
      ["another one", "C"],
      ["the very one that stands in", "B"],
    ])("keeps %s that the user has chosen", async (_, chosen) => {
      await startAt(ALL);
      await morph(WITHOUT);
      tabNamed(chosen).click();

      await morph(ALL);

      expect(shows()).toEqual(only(chosen));
    });

    it("keeps the user's own from before", async () => {
      await start(ALL);

      await morph(WITHOUT);
      await morph(ALL);

      expect(shows()).toEqual(only("B"));
    });

    it("keeps the one the page marks while the component is away", async () => {
      await startAt(ALL);
      await morph(WITHOUT);
      const host = byId("host");
      host.remove();
      await tick();
      for (const each of host.querySelectorAll('[role="tab"]')) {
        each.setAttribute("aria-selected", String(each.textContent === "C"));
      }
      byId("page").append(host);
      await tick();

      await morph(ALL);

      expect(shows()).toEqual(only("C"));
    });
  });

  it("selects the first as the tab goes, where the server selects none any more", async () => {
    await start({ selected: "C" });
    await morph({});

    await morph({ names: "AC" });

    expect(shows()).toEqual(only("A"));
  });

  it("keeps the tab chosen where the page adds one and nothing tells them", async () => {
    await start({ identified: false });

    query('[role="tablist"]').append(element(tab("Z", { identified: false })));
    byId("host").append(element(panel("Z", { identified: false })));
    await tick();

    expect(shows()).toEqual(only("B"));
  });

  it("gives a pair that left while it was away its own attributes back", async () => {
    await start();
    const host = byId("host");
    const left = [tabNamed("A"), byId("panelA")] as const;
    host.remove();
    await tick();
    document.body.append(...left);

    byId("page").append(host);
    await tick();

    expect(shows()).toEqual(only("B"));
    expect(left[0].hasAttribute("aria-selected")).toBe(false);
    expect(left[0].hasAttribute("tabindex")).toBe(false);
    expect(left[1].hidden).toBe(false);
  });

  it("closes a modal in the panel before it selects another tab", async () => {
    await start({ selected: "A" });
    const holder = document.createElement("div");
    holder.setAttribute("data-controller", "stimeo--dialog");
    holder.innerHTML = `
      <button type="button" data-action="stimeo--dialog#open">Open</button>
      <div id="modal" role="dialog" aria-label="Modal" hidden data-stimeo--dialog-target="dialog">
        <button type="button">Inside</button></div>`;
    byId("panelB").append(holder);
    application.register("stimeo--dialog", DialogController);
    await tick();
    query("button", holder).click();
    expect(byId("modal").hidden).toBe(false);
    const seen: unknown[] = [];
    holder.addEventListener("stimeo--dialog:close", () => seen.push(shows()));

    tabNamed("C").click();

    expect(seen).toEqual([only("B")]);
    expect(shows()).toEqual(only("C"));
  });

  it("keeps the panel of the tab selected last where closing a modal selected another", async () => {
    await start({ selected: "A" });
    byId("panelB").insertAdjacentHTML(
      "beforeend",
      `<div data-controller="stimeo--dialog">
         <button type="button" id="ask" data-action="stimeo--dialog#open">Open</button>
         <div id="modal" role="dialog" aria-label="Modal" hidden
              data-stimeo--dialog-target="dialog"></div></div>`,
    );
    application.register("stimeo--dialog", DialogController);
    await tick();
    byId("ask").click();
    byId("host").addEventListener("stimeo--dialog:close", () => tabNamed("A").click());

    tabNamed("C").click();
    expect(shows()).toEqual(only("C"));
    byId("tabA").remove();
    await tick();

    expect(shows()).toEqual(only("C"));
  });

  it("goes on with the tab that takes the place of the same one", async () => {
    await start({ selected: "A" });

    tabNamed("B").replaceWith(element(tab("B", { selected: "A" })));
    byId("panelB").replaceWith(element(panel("B", { selected: "A" })));
    await tick();

    expect(shows()).toEqual(only("B"));
  });

  it("selects the server's tab, silently, as the selected pair goes", async () => {
    await start({ selected: "C" });

    tabNamed("B").remove();
    byId("panelB").remove();
    await tick();

    expect(shows()).toEqual(only("C"));
    expect(events).toEqual([]);
  });

  it.each(
    [undefined, "tab", "panel"].flatMap((named) =>
      Object.entries({
        "a tab": "tabA",
        "the tab chosen": "tabC",
        "a panel": "panelA",
        "the panel chosen": "panelC",
      }).map(([what, id]) => [what, named, id] as [string, Rendered["named"], string]),
    ),
  )(
    "keeps the pairs while the target name of %s is away for a moment, named by the %s",
    async (_, named, id) => {
      await start({ selected: "A", named });
      const name = "data-stimeo--tabs-target";
      const value = byId(id).getAttribute(name) ?? "";

      byId(id).removeAttribute(name);
      tabNamed("C").click();
      byId(id).setAttribute(name, value);
      await tick();

      expect(shows()).toEqual(only("C"));
      expect(events).toEqual([{ index: 2, total: 3, previous: 1, reason: "user" }]);
    },
  );
});
