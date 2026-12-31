import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BreadcrumbController } from "../../src/controllers/breadcrumb_controller";
import { CollapsibleController } from "../../src/controllers/collapsible_controller";
import { ReadMoreController } from "../../src/controllers/read_more_controller";
import { byId, query } from "../helpers/dom";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** What a server renders of a disclosure: its state, and which of its elements have an `id`. */
interface Rendered {
  readonly open?: boolean;
  readonly name?: string;
  readonly ids?: "both" | "trigger" | "content" | "none";
}

/** A component that opens and closes part of the page's flow. */
interface Disclosure {
  readonly name: string;
  readonly identifier: string;
  readonly controller: ControllerConstructor & { readonly events?: readonly string[] };
  readonly render: (rendered?: Rendered) => string;
  /** What it shows inside `root`: what the trigger says, then what follows from it. */
  readonly shows: (root: ParentNode) => readonly unknown[];
  readonly opened: readonly unknown[];
  readonly closed: readonly unknown[];
  /** The elements either of whose `id` tells the item. */
  readonly holders: readonly ("trigger" | "content")[];
}

/** The `id` attribute of one of a disclosure's elements, where it has one. */
const idOf = (element: "trigger" | "content", { ids = "both", name = "" }: Rendered) =>
  ids === "both" || ids === element ? `id="${element}${name}"` : "";

/** The `id` attribute of a part that follows from the state, where every element has one. */
const partId = (part: string, { ids = "both", name = "" }: Rendered) =>
  ids === "both" ? `id="${part}${name}"` : "";

const DISCLOSURES: readonly Disclosure[] = [
  {
    name: "collapsible",
    identifier: "stimeo--collapsible",
    controller: CollapsibleController,
    render: (rendered = {}) => `
      <button ${idOf("trigger", rendered)} class="trigger" type="button"
              aria-expanded="${rendered.open === true}" data-stimeo--collapsible-target="trigger"
              data-action="stimeo--collapsible#toggle">
        <span ${partId("collapsedLabel", rendered)} data-stimeo--collapsible-target="collapsedLabel"
              ${rendered.open ? "hidden" : ""}>More</span>
        <span ${partId("expandedLabel", rendered)} data-stimeo--collapsible-target="expandedLabel"
              ${rendered.open ? "" : "hidden"}>Less</span>
      </button>
      <div ${idOf("content", rendered)} class="content"
           data-state="${rendered.open ? "open" : "closed"}" ${rendered.open ? "" : "hidden"}
           data-stimeo--collapsible-target="content"><button type="button">Inside</button></div>`,
    shows: (root) => [
      query(".trigger", root).getAttribute("aria-expanded"),
      query(".content", root).getAttribute("data-state"),
      query(".content", root).hidden,
      query("span", root).hidden,
    ],
    opened: ["true", "open", false, true],
    closed: ["false", "closed", true, false],
    holders: ["trigger", "content"],
  },
  {
    name: "read-more",
    identifier: "stimeo--read-more",
    controller: ReadMoreController,
    // The server cannot tell whether the text overflows, so it renders the trigger hidden.
    render: (rendered = {}) => `
      <p ${idOf("content", rendered)} class="content"
         data-state="${rendered.open ? "expanded" : "collapsed"}"
         data-stimeo--read-more-target="content">Long text</p>
      <button ${idOf("trigger", rendered)} class="trigger" type="button" hidden
              aria-expanded="${rendered.open === true}" data-stimeo--read-more-target="trigger"
              data-action="stimeo--read-more#toggle">
        <span ${partId("collapsedLabel", rendered)} data-stimeo--read-more-target="collapsedLabel"
              ${rendered.open ? "hidden" : ""}>More</span>
        <span ${partId("expandedLabel", rendered)} data-stimeo--read-more-target="expandedLabel"
              ${rendered.open ? "" : "hidden"}>Less</span>
      </button>`,
    shows: (root) => [
      query(".trigger", root).getAttribute("aria-expanded"),
      query(".content", root).getAttribute("data-state"),
      query(".trigger", root).hidden,
      query("span", root).hidden,
    ],
    opened: ["true", "expanded", false, true],
    closed: ["false", "collapsed", false, false],
    holders: ["trigger", "content"],
  },
  {
    name: "breadcrumb",
    identifier: "stimeo--breadcrumb",
    controller: BreadcrumbController,
    render: (rendered = {}) => `
      <ol data-stimeo--breadcrumb-target="list">
        <li ${partId("ellipsis", rendered)} class="ellipsis" hidden data-stimeo--breadcrumb-target="ellipsis">
          <button ${idOf("trigger", rendered)} class="trigger" type="button"
                  aria-expanded="${rendered.open === true}"
                  data-stimeo--breadcrumb-target="trigger"
                  data-action="stimeo--breadcrumb#toggle">…</button>
        </li>
        <li ${partId("section", rendered)} class="content" data-stimeo--breadcrumb-target="collapsible"><a href="/a">A</a></li>
        <li><a href="/a/b" aria-current="page">B</a></li>
      </ol>`,
    shows: (root) => [
      query(".trigger", root).getAttribute("aria-expanded"),
      query(".content", root).hidden,
      query(".ellipsis", root).hidden,
    ],
    opened: ["true", false, false],
    closed: ["false", true, false],
    holders: ["trigger"],
  },
];

/** Gives every element more content than its box shows, on both axes. */
const overflow = () => {
  for (const [property, size] of [
    ["scrollHeight", 200],
    ["clientHeight", 50],
    ["scrollWidth", 500],
    ["clientWidth", 100],
  ] as const) {
    vi.spyOn(HTMLElement.prototype, property, "get").mockReturnValue(size);
  }
};

beforeEach(overflow);
afterEach(() => vi.restoreAllMocks());

const host = (content: string, id = 'id="host"') => `<div ${id} HOST>${content}</div>`;
const toggle = (root: ParentNode = document) => query(".trigger", root).click();

defineStateAcrossMorphs(
  DISCLOSURES.flatMap(({ name, identifier, controller, render, shows, opened, closed }) =>
    [true, false].map((open) => ({
      name: `${name}, rendered ${open ? "open" : "closed"}`,
      identifier,
      controller,
      page: host(render({ open })),
      changed: host(render({ open: !open })),
      act: () => toggle(),
      shows: () => shows(byId("host")),
      acted: open ? closed : opened,
      followed: open ? closed : opened,
      goesOn: () => {
        toggle();
        expect(shows(byId("host"))).toEqual(open ? opened : closed);
      },
    })),
  ),
);

describe.each(DISCLOSURES)("$name whose server moves it", (fixture) => {
  const { identifier, controller, render, shows, opened, closed } = fixture;
  let application: Application;
  const events: string[] = [];
  const report = (event: Event) => events.push(event.type);
  const page = (rendered: Rendered) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = host(render(rendered)).replace("HOST", `data-controller="${identifier}"`);
    return root;
  };
  const start = async (rendered: Rendered) => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register(identifier, controller);
    await tick();
    for (const name of controller.events ?? []) {
      document.addEventListener(`${identifier}:${name}`, report);
    }
  };
  const morph = async (rendered: Rendered) => {
    morphElement(byId("page"), page(rendered));
    await tick();
  };

  afterEach(() => {
    for (const name of controller.events ?? []) {
      document.removeEventListener(`${identifier}:${name}`, report);
    }
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("follows it there and back, and says nothing", async () => {
    await start({ open: false });

    await morph({ open: true });
    expect(shows(byId("host"))).toEqual(opened);
    await morph({ open: false });

    expect(shows(byId("host"))).toEqual(closed);
    expect(events).toEqual([]);
  });

  it.each([
    ["changed", true, true],
    ["left alone", false, false],
  ])("follows a state the server %s as the same morph moves it", async (_, open, isSame) => {
    await start({ open: false });
    if (!isSame) toggle();
    byId("page").insertAdjacentHTML("beforeend", '<div id="away"></div>');
    const rendered = page({ open });
    rendered.insertAdjacentHTML("beforeend", '<div id="away"></div>');
    query("#away", rendered).append(query("#host", rendered));

    morphElement(byId("page"), rendered);
    await tick();

    expect(byId("away").contains(byId("host"))).toBe(true);
    expect(shows(byId("host"))).toEqual(opened);
  });

  it("toggles from the state the server has just rendered", async () => {
    await start({ open: false });
    morphElement(byId("page"), page({ open: true }));

    toggle();
    await tick();

    expect(shows(byId("host"))).toEqual(closed);
    expect(events).toHaveLength(1);
  });

  it("follows it closed where the user closed it and opened it again since", async () => {
    await start({ open: true });
    toggle();
    await morph({ open: true });
    toggle();
    expect(shows(byId("host"))).toEqual(opened);

    await morph({ open: false });

    expect(shows(byId("host"))).toEqual(closed);
  });

  it.each([true, false])(
    "starts from what the server renders where another item takes its place (open: %s)",
    async (open) => {
      await start({});
      if (!open) toggle();

      byId("host").innerHTML = render({ name: "Next", open });
      await tick();

      expect(shows(byId("host"))).toEqual(open ? opened : closed);
      expect(events.length).toBe(open ? 0 : 1);

      // From here on it is the state of the item that came.
      toggle();
      await morph({ name: "Next", open });
      expect(shows(byId("host"))).toEqual(open ? closed : opened);
    },
  );

  it.runIf(fixture.holders.includes("content"))(
    "keeps the user's state where one morph leaves its content out",
    async () => {
      await start({ open: true });
      toggle();
      const without = page({ open: true });
      query(".content", without).remove();

      morphElement(byId("page"), without);
      await tick();
      await morph({ open: true });

      expect(shows(byId("host"))).toEqual(closed);
    },
  );

  it.each(["both", ...fixture.holders] as const)(
    "goes on where its elements are replaced by the same item's, told by the id of %s",
    async (ids) => {
      await start({ ids });
      toggle();
      events.length = 0;

      byId("host").innerHTML = render({ ids });
      await tick();

      expect(shows(byId("host"))).toEqual(opened);
      expect(events).toEqual([]);
    },
  );

  it("starts over where a morph brings another item after a part that stays", async () => {
    const withLead = (rendered: Rendered) => {
      const root = page(rendered);
      query("#host", root).insertAdjacentHTML("afterbegin", '<span id="lead">Lead</span>');
      return root;
    };
    document.body.replaceChildren(withLead({}));
    application = Application.start();
    application.register(identifier, controller);
    await tick();
    toggle();
    await tick();

    morphElement(byId("page"), withLead({ name: "Next" }));
    await tick();

    expect(shows(byId("host"))).toEqual(closed);
  });

  it.skipIf(fixture.holders.includes("content"))(
    "stays collapsed from the time it fitted, whatever a morph renders the same",
    async () => {
      const width = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(100);
      await start({ open: true });
      await morph({ open: true });

      width.mockReturnValue(500);
      query('[data-stimeo--breadcrumb-target="list"]').append(document.createElement("li"));
      await tick();

      expect(shows(byId("host"))).toEqual(closed);
    },
  );

  it.runIf(fixture.holders.length === 2)(
    "keeps the user's state where its two elements are replaced one after the other",
    async () => {
      await start({});
      toggle();

      for (const part of [".trigger", ".content"]) {
        query(part).replaceWith(query(part, page({ name: "Next" })));
        await tick();
        expect(shows(byId("host")), part).toEqual(opened);
      }
    },
  );

  it.each(["both", "trigger", "content", "none"] as const)(
    "keeps the user's state only where an id tells the item (%s)",
    async (ids) => {
      await start({ ids });
      toggle();
      events.length = 0;

      for (const _ of [1, 2]) await morph({ ids });

      const isKept = fixture.holders.some((holder) => ids === "both" || ids === holder);
      expect(shows(byId("host"))).toEqual(isKept ? opened : closed);
      expect(events).toEqual([]);
    },
  );

  describe.each([
    ["the first one goes", "ABC", "BC"],
    ["two change places", "ABC", "BAC"],
    ["another comes first", "ABC", "ZABC"],
    ["the only one gives way to another", "A", "B"],
  ])("in the rows of a list where %s", (_, before, after) => {
    it.each([
      ["both", true],
      ["trigger", true],
      ["content", fixture.holders.includes("content")],
      ["none", false],
    ] as const)("answers for the row it is in, by the id of %s", async (ids, isKept) => {
      const list = (names: string) => {
        const rows = document.createElement("ul");
        rows.id = "list";
        rows.innerHTML = [...names]
          .map((name) => {
            const row = ids === "none" ? "" : `id="row${name}"`;
            const content = host(render({ name, ids }), "");
            return `<li ${row}><h3>${name}</h3>${content}</li>`;
          })
          .join("")
          .replaceAll("HOST", `data-controller="${identifier}"`);
        return rows;
      };
      document.body.replaceChildren(list(before));
      application = Application.start();
      application.register(identifier, controller);
      await tick();
      toggle(byId("list").children[0] as Element);

      morphElement(byId("list"), list(after));
      await tick();

      const shown = [...byId("list").children].map((row) => [
        query("h3", row).textContent,
        shows(row),
      ]);
      expect(shown).toEqual(
        [...after].map((name) => [name, isKept && name === "A" ? opened : closed]),
      );
    });
  });
});

describe.each([
  {
    identifier: "stimeo--collapsible",
    controller: CollapsibleController,
    value: (open: boolean) => `data-stimeo--collapsible-open-value="${open}"`,
    opened: "open",
    closed: "closed",
  },
  {
    identifier: "stimeo--read-more",
    controller: ReadMoreController,
    value: (open: boolean) => `data-stimeo--read-more-collapsed-value="${!open}"`,
    opened: "expanded",
    closed: "collapsed",
  },
])("$identifier whose server declares its state on the element alone", (fixture) => {
  const { identifier, controller, value, opened, closed } = fixture;
  let application: Application;
  const page = (open: boolean) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `
      <div id="host" data-controller="${identifier}" ${value(open)}>
        <button class="trigger" type="button" data-${identifier}-target="trigger"
                data-action="${identifier}#toggle">Toggle</button>
        <div id="content" data-${identifier}-target="content">Long text</div>
      </div>`;
    return root;
  };

  beforeEach(async () => {
    document.body.replaceChildren(page(false));
    application = Application.start();
    application.register(identifier, controller);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("keeps the user's state while the declaration stays", async () => {
    toggle();
    morphElement(byId("page"), page(false));
    await tick();

    expect(byId("content").getAttribute("data-state")).toBe(opened);
  });

  it("follows a declaration that a morph changes, and not one the page rewrites", async () => {
    byId("host").setAttribute(...(value(true).replaceAll('"', "").split("=") as [string, string]));
    await tick();
    expect(byId("content").getAttribute("data-state")).toBe(closed);

    morphElement(byId("page"), page(true));
    await tick();

    expect(byId("content").getAttribute("data-state")).toBe(opened);
  });
});

describe("a collapsible without a trigger", () => {
  let application: Application;
  const page = (open: boolean, isSaid = true) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `
      <div id="host" data-controller="stimeo--collapsible">
        <div id="content" ${isSaid ? `data-state="${open ? "open" : "closed"}"` : ""}
             ${open ? "" : "hidden"} data-stimeo--collapsible-target="content">Long text</div>
      </div>`;
    return root;
  };

  const start = async (open: boolean) => {
    document.body.replaceChildren(page(open));
    application = Application.start();
    application.register("stimeo--collapsible", CollapsibleController);
    await tick();
    return application.getControllerForElementAndIdentifier(
      byId("host"),
      "stimeo--collapsible",
    ) as CollapsibleController;
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("stays open where the server says closed another way", async () => {
    const component = await start(false);
    component.toggle();

    morphElement(byId("page"), page(false, false));
    await tick();

    expect(byId("content").hidden).toBe(false);
    expect(byId("content").getAttribute("data-state")).toBe("open");
  });

  it("follows the server closed where the page closed it and opened it again since", async () => {
    const component = await start(true);
    component.toggle();
    morphElement(byId("page"), page(true));
    await tick();
    expect(byId("content").hidden).toBe(true);
    component.toggle();
    expect(byId("content").hidden).toBe(false);

    morphElement(byId("page"), page(false));
    await tick();

    expect(byId("content").hidden).toBe(true);
  });
});
