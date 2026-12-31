import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { TreeViewController } from "../../src/controllers/tree_view_controller";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** What a server renders of the tree, whole with its field or for the shared cases: `src`, which holds `lib`, and `docs`. */
interface Rendered {
  /** The state of `src`, said by its `aria-expanded` and its group, or by the group alone. */
  readonly open?: boolean;
  readonly said?: "both" | "group";
  readonly stop?: string;
  readonly selected?: string;
  /** Which attribute tells the items, and whether the group has an `id`. */
  readonly identity?: "data-value" | "id" | "none";
  readonly group?: "id" | "none";
  /** Rows the server renders before the others. */
  readonly before?: string;
}

const row = (name: string, rendered: Rendered, state = "", content = "") => {
  const { identity = "data-value", stop = "src", selected } = rendered;
  return `<div role="treeitem" class="${name}" ${identity === "none" ? "" : `${identity}="${name}"`}
      ${state} aria-selected="${name === selected}" tabindex="${name === stop ? 0 : -1}"
      data-stimeo--tree-view-target="item" data-action="keydown->stimeo--tree-view#onKeydown
        click->stimeo--tree-view#select"><span>${name}</span>${content}</div>`;
};
const FIELD = '<input id="field" type="hidden" name="path" data-stimeo--tree-view-target="field">';
const render = (rendered: Rendered = {}, isWhole = false) => {
  const { open = false, said = "both", group = "id", before = "" } = rendered;
  const children = `<div role="group" ${group === "id" ? 'id="group"' : ""} ${open ? "" : "hidden"}
      data-stimeo--tree-view-target="group">${row("lib", rendered)}</div>`;
  const host = isWhole ? 'data-controller="stimeo--tree-view"' : "HOST";
  return `<div id="host" ${host} role="tree" aria-label="Files">${isWhole ? FIELD : ""}
      ${before ? row(before, rendered) : ""}
      ${row("src", rendered, said === "both" ? `aria-expanded="${open}"` : "", children)}
      ${row("docs", rendered)}</div>`;
};

const item = (name: string) => query(`.${name}`, byId("host"));
const rows = () => [...byId("host").querySelectorAll<HTMLElement>('[role="treeitem"]')];
/** What `src` says and its group shows, then the names of the tab stops. */
const shows = () => [
  item("src").getAttribute("aria-expanded"),
  query('[role="group"]', byId("host")).hidden,
  rows()
    .filter((each) => each.tabIndex === 0)
    .map((each) => each.className)
    .join(),
];
const chosen = () => [
  rows()
    .filter((each) => each.getAttribute("aria-selected") === "true")
    .map((each) => each.className)
    .join(),
  (byId("field") as HTMLInputElement).value,
];

/** Opens `src` and goes to `lib` inside it. */
const open = () => {
  item("src").focus();
  press(item("src"), "ArrowRight");
  press(item("src"), "ArrowRight");
  expect(document.activeElement).toBe(item("lib"));
};

defineStateAcrossMorphs([
  {
    name: "tree-view the user opens",
    identifier: "stimeo--tree-view",
    controller: TreeViewController,
    page: render(),
    changed: render({ said: "group" }),
    act: open,
    shows,
    acted: ["true", false, "lib"],
    followed: ["false", true, "src"],
    goesOn: () => {
      press(item("lib"), "ArrowLeft");
      press(item("src"), "ArrowLeft");
      expect(shows()).toEqual(["false", true, "src"]);
    },
  },
  {
    name: "tree-view the user closes",
    identifier: "stimeo--tree-view",
    controller: TreeViewController,
    page: render({ open: true }),
    changed: render({ open: true, said: "group" }),
    act: () => {
      item("src").focus();
      press(item("src"), "ArrowLeft");
      press(item("src"), "ArrowDown");
    },
    shows,
    acted: ["false", true, "docs"],
    followed: ["true", false, "docs"],
  },
]);

describe("a tree view whose server or page changes it", () => {
  let application: Application;
  const events: string[] = [];
  const report = (event: Event) => events.push(event.type.replace("stimeo--tree-view:", ""));
  const names = TreeViewController.events.map((name) => `stimeo--tree-view:${name}`);
  const page = (rendered?: Rendered) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = render(rendered, true);
    return root;
  };
  const start = async (rendered?: Rendered) => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();
    for (const name of names) document.addEventListener(name, report);
  };
  const morph = async (rendered?: Rendered) => {
    morphElement(byId("page"), page(rendered));
    await tick();
  };

  afterEach(() => {
    for (const name of names) document.removeEventListener(name, report);
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it.each<[string, Rendered, boolean]>([
    ["a data-value", {}, true],
    ["an id", { identity: "id" }, true],
    ["no id on the group", { group: "none" }, true],
    ["nothing", { identity: "none", group: "none" }, false],
  ])("keeps what the user opened where the items have %s", async (_, rendered, isKept) => {
    await start(rendered);
    open();
    events.length = 0;

    for (const __ of [1, 2]) await morph(rendered);

    expect(shows()).toEqual(isKept ? ["true", false, "lib"] : ["false", true, "src"]);
    expect(document.activeElement).toBe(item(isKept ? "lib" : "src"));
    expect(events).toEqual([]);
  });

  it("follows the server's selection, and submits it, with the rows left open", async () => {
    await start();
    open();
    press(item("lib"), "Enter");
    expect(chosen()).toEqual(["lib", "lib"]);
    events.length = 0;

    await morph();
    expect(chosen()).toEqual(["", ""]);
    await morph({ selected: "docs" });

    expect(chosen()).toEqual(["docs", "docs"]);
    expect(shows()).toEqual(["true", false, "lib"]);
    expect(events).toEqual(["reconcile", "reconcile"]);
  });

  it("follows a group whose hidden alone says the state", async () => {
    await start({ said: "group", open: true });
    press(item("src"), "ArrowLeft");
    events.length = 0;

    await morph({ said: "group", open: true });
    expect(shows()).toEqual(["false", true, "src"]);
    await morph({ said: "group" });
    expect(shows()).toEqual(["false", true, "src"]);
    await morph({ said: "group", open: true });

    expect(shows()).toEqual(["true", false, "src"]);
    expect(events).toEqual([]);
  });

  it("goes by the item where the server changes only the hidden of its group", async () => {
    await start();
    open();
    const rendered = page();
    query('[role="group"]', rendered).hidden = false;

    morphElement(byId("page"), rendered);
    await tick();
    press(item("src"), "ArrowLeft");
    morphElement(byId("page"), rendered.cloneNode(true) as HTMLElement);
    await tick();

    expect(shows()).toEqual(["false", true, "src"]);
  });

  it("moves focus to the row a morph closes around it", async () => {
    await start({ open: true });
    item("lib").focus();

    await morph();

    expect(shows()).toEqual(["false", true, "src"]);
    expect(document.activeElement).toBe(item("src"));
  });

  it("moves focus out of a group it closes as it starts", async () => {
    document.body.replaceChildren(page());
    query('[role="group"]').hidden = false;
    item("lib").focus();
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();

    expect(shows()).toEqual(["false", true, "src"]);
    expect(document.activeElement).toBe(item("src"));
  });

  it.each<[string, Rendered, string, string]>([
    ["stays while the server renders the same one", {}, "docs", "docs"],
    ["goes where the server moves it unless focus is there", { stop: "zip" }, "docs", "zip"],
    ["stays where the server puts its own on a row it adds", { before: "bin" }, "docs", "docs"],
  ])("has a tab stop that %s", async (_, after, focused, expected) => {
    const base = { before: "zip" };
    for (const isFocused of [true, false]) {
      await start(base);
      item("src").focus();
      press(item("src"), "ArrowDown");
      if (!isFocused) item("docs").blur();

      for (const __ of [1, 2]) {
        const rendered = page({ ...base, ...after });
        if (after.before) {
          query(".src", rendered).tabIndex = -1;
          query(`.${after.before}`, rendered).tabIndex = 0;
        }
        morphElement(byId("page"), rendered);
        await tick();
      }

      expect(shows()[2], String(isFocused)).toBe(isFocused ? focused : expected);
      disconnectAndStopApplication(application);
    }
  });

  it("reads a row that has lost its own word off the group in view", async () => {
    await start();
    press(item("src"), "ArrowRight");

    item("src").removeAttribute("aria-expanded");
    item("docs").after(item("docs").cloneNode(true));
    await tick();

    expect(shows().slice(0, 2)).toEqual(["true", false]);
  });

  it("gives parts that left while it was away their own attributes back", async () => {
    await start();
    open();
    press(item("lib"), "ArrowDown");
    const [host, docs, group] = [byId("host"), item("docs"), byId("group")];
    expect([docs.tabIndex, group.hidden]).toEqual([0, false]);
    host.remove();
    await tick();
    document.body.append(docs, group);

    byId("page").append(host);
    await tick();

    expect([docs.tabIndex, group.hidden]).toEqual([-1, true]);
  });

  it("opens a group whose target name is away for a moment", async () => {
    await start();
    const group = byId("group");
    group.removeAttribute("data-stimeo--tree-view-target");
    press(item("src"), "ArrowRight");
    group.setAttribute("data-stimeo--tree-view-target", "group");
    await tick();

    expect(shows()).toEqual(["true", false, "src"]);
  });

  it("keeps one tab stop and one selection while the target name of a row is away", async () => {
    await start({ selected: "src" });
    item("src").focus();
    const name = "data-stimeo--tree-view-target";
    item("src").removeAttribute(name);
    item("docs").click();
    item("src").setAttribute(name, "item");
    await tick();

    expect(shows()[2]).toBe("docs");
    expect(chosen()).toEqual(["docs", "docs"]);
  });

  it("leaves focus on a row that is no target through a morph", async () => {
    const withStray = () => {
      const rendered = page({ open: true });
      const lib = query(".lib", rendered);
      for (const name of ["data-stimeo--tree-view-target", "tabindex"]) lib.removeAttribute(name);
      return rendered;
    };
    document.body.replaceChildren(withStray());
    application = Application.start();
    application.register("stimeo--tree-view", TreeViewController);
    await tick();
    item("src").focus();
    press(item("src"), "ArrowRight");
    expect(document.activeElement).toBe(item("lib"));

    morphElement(byId("page"), withStray());
    await tick();

    expect(item("lib").getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(item("lib"));
  });
});
