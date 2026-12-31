import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ItemFocus } from "../../src/utils/item_focus";
import { forgetMorphFocus, settleMorphFocus } from "../../src/utils/morph_focus";
import { MorphRenderWatcher } from "../../src/utils/morph_render_watcher";
import { byId, query } from "../helpers/dom";
import { flushMicrotasks, tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

describe("ItemFocus", () => {
  const NAMES = ["a", "b", "c", "d"];
  const button = (id: string, attributes = "") => `<button id="${id}" ${attributes}></button>`;
  const list = (names: readonly string[], attributes: Record<string, string> = {}) =>
    `<div id="list">${names.map((name) => button(name, `class="item" ${attributes[name] ?? ""}`)).join("")}</div>`;
  const page = (content: string) => `${button("before")}${content}${button("after")}`;

  let itemFocus: ItemFocus;
  /** Answers for the items of the page from here on. */
  const follow = (
    options?: ConstructorParameters<typeof ItemFocus>[1],
    items = () => [...document.querySelectorAll<HTMLElement>(".item")],
  ) => {
    itemFocus = new ItemFocus(items, options);
    itemFocus.observe(byId("list"));
  };
  const rendered = (html: string) => {
    const main = document.createElement("main");
    main.innerHTML = html;
    return main;
  };
  const show = (html: string) => document.body.replaceChildren(rendered(html));
  /** Morphs the page as a refresh does, which ends by a notice of its own. */
  const refresh = (html: string) => {
    morphElement(query("main"), rendered(html));
    document.documentElement.dispatchEvent(new CustomEvent("turbo:morph", { bubbles: true }));
  };
  /** The passes of the components after a morph, and what they queue. */
  const settle = async () => {
    for (let pass = 0; pass < 4; pass += 1) await flushMicrotasks();
  };
  const focused = () =>
    document.activeElement === document.body ? null : document.activeElement?.id;

  beforeEach(() => {
    // The page follows its morphs from the first component on.
    const component = new MorphRenderWatcher(() => {});
    component.observe(document.body);
    component.disconnect();
    show(page(list(NAMES)));
  });

  afterEach(async () => {
    itemFocus.disconnect();
    forgetMorphFocus();
    document.body.replaceChildren();
    await tick();
  });

  it.each([
    ["a", "b"],
    ["b", "c"],
    ["d", "c"],
  ])("sends the focus on from %s to %s", async (gone, next) => {
    follow();
    const left = NAMES.filter((name) => name !== gone);
    for (const html of [list(left), list(NAMES, { [gone]: "hidden" })]) {
      show(page(list(NAMES)));
      itemFocus.observe(byId("list"));
      byId(gone).focus();
      refresh(page(html));
      // One that is off the page is left at once, ahead of a modal around the list.
      if (html === list(left)) expect(focused()).toBe(next);
      await settle();
      expect(focused()).toBe(next);
    }
  });

  it("leaves off a focus that was beside the items of the list", async () => {
    follow();
    const search = '$&<button id="search"></button>';
    show(page(list(NAMES).replace('<div id="list">', search)));
    itemFocus.observe(byId("list"));
    byId("search").focus();
    expect(focused()).toBe("search");
    refresh(page(list(NAMES)));
    await settle();
    expect(focused()).toBe(null);
  });

  it("stays on an item that the component shows again", async () => {
    follow();
    byId("b").focus();
    refresh(page(list(NAMES, { b: "hidden" })));
    queueMicrotask(() => byId("b").removeAttribute("hidden"));
    await settle();
    expect(focused()).toBe("b");
  });

  it.each([
    ["disabled", list(NAMES, { b: "disabled" })],
    [
      "in a hidden part",
      `<div id="list">${button("a", 'class="item"')}<p hidden>${button("b", 'class="item"')}</p>${button("c", 'class="item"')}</div>`,
    ],
    [
      "in an inert part",
      `<div id="list">${button("a", 'class="item"')}<p inert>${button("b", 'class="item"')}</p>${button("c", 'class="item"')}</div>`,
    ],
  ])("sends it on from an item that is %s now", async (_, html) => {
    follow();
    byId("b").focus();
    refresh(page(html));
    await settle();
    expect(focused()).toBe("c");
  });

  it("passes over the neighbours that are gone or hidden as well", async () => {
    follow();
    byId("b").focus();
    refresh(page(list(["a", "c", "d"], { c: "hidden" })));
    expect(focused()).toBe("d");
    refresh(page(list(["a", "c"], { c: "hidden" })));
    expect(focused()).toBe("a");
  });

  it("asks an item that takes no focus yet once more behind the passes, and the ones after it", async () => {
    follow();
    byId("b").focus();
    // The item is shown as such, and takes no focus until its component is done.
    const refuse = (id: string) => vi.spyOn(byId(id), "focus").mockImplementation(() => {});
    const refusal = refuse("c");
    refresh(page(list(["a", "c", "d"])));
    expect(focused()).toBeNull();
    queueMicrotask(() => refusal.mockRestore());
    await settle();
    expect(focused()).toBe("c");
    refuse("d");
    refresh(page(list(["a", "d"])));
    await settle();
    expect(focused()).toBe("a");
  });

  it("goes to the item with the Tab stop after the passes, and to a neighbour without one", async () => {
    follow({ isAtStop: true });
    byId("b").focus();
    refresh(page(list(["a", "c", "d"], { d: 'tabindex="-1"' })));
    expect(focused()).toBeNull();
    queueMicrotask(() => byId("d").setAttribute("tabindex", "0"));
    await settle();
    expect(focused()).toBe("d");
    refresh(page(list(["a", "c"])));
    await settle();
    expect(focused()).toBe("c");
  });

  it("has the component move its Tab stop to an item ahead of the focus", () => {
    const stopAt = vi.fn(() => expect(focused()).toBeNull());
    follow({ stopAt });
    byId("b").focus();
    refresh(page(list(["a", "c"])));
    expect(stopAt.mock.calls).toEqual([[byId("c")]]);
    expect(focused()).toBe("c");
  });

  it("does not scroll the page to where the focus goes", async () => {
    follow();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    for (const html of [
      list(["a", "c"]),
      `<div id="list"><p class="item">${button("c")}</p></div>`,
      `<div id="list">${button("c")}</div>`,
    ]) {
      show(page(list(["a", "b", "c"])));
      itemFocus.observe(byId("list"));
      byId("b").focus();
      focus.mockClear();
      refresh(page(html));
      await settle();
      expect(focused()).toBe("c");
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    }
  });

  it("focuses the first control that Tab reaches in an item that takes no focus itself", () => {
    const row = (name: string) => `<p id="row-${name}" class="item">
      ${button(`skipped-${name}`, 'tabindex="-1"')}${button(`off-${name}`, "disabled")}${button(name)}</p>`;
    show(page(`<div id="list">${row("a")}${row("b")}</div>`));
    const stopAt = vi.fn();
    follow({ stopAt });
    byId("b").focus();
    refresh(page(`<div id="list">${row("a")}</div>`));
    expect(focused()).toBe("a");
    expect(stopAt).not.toHaveBeenCalled();
  });

  it("goes to the first control of the component with no item left, and stays off without any", async () => {
    follow();
    byId("b").focus();
    refresh(
      page(`<div id="list">${button("off", "hidden")}${button("add")}${button("more")}</div>`),
    );
    expect(focused()).toBeNull();
    await settle();
    expect(focused()).toBe("add");
    show(page(list(["a"])));
    itemFocus.observe(byId("list"));
    byId("a").focus();
    refresh(page('<div id="list"></div>'));
    await settle();
    expect(focused()).toBeNull();
  });

  it("takes the innermost of the items around the focus for the one that goes", () => {
    const tree = (rows: string) =>
      page(`<ul id="list"><li id="top" class="item" tabindex="0"><ul>${rows}</ul></li></ul>`);
    const row = (name: string) => `<li id="${name}" class="item" tabindex="0">${name}</li>`;
    show(tree(row("a") + row("b")));
    follow();
    byId("a").focus();
    refresh(tree(row("b")));
    expect(focused()).toBe("b");
    refresh(tree(""));
    expect(focused()).toBe("top");
  });

  it("asks for the items with the element that has the focus, and without it once it is over", async () => {
    const items = vi.fn((_: Element | undefined) => [
      ...document.querySelectorAll<HTMLElement>(".item"),
    ]);
    itemFocus = new ItemFocus(items);
    itemFocus.observe(byId("list"));
    const element = byId("b");
    element.focus();
    refresh(page(list(["a", "c"])));
    await settle();
    expect(items.mock.calls).toEqual([[element], [], []].slice(0, items.mock.calls.length));
    expect(items.mock.calls.length).toBeGreaterThan(1);
  });

  describe("leaves the focus", () => {
    beforeEach(() => follow());

    it("on an item that only moved", async () => {
      byId("b").focus();
      refresh(page(`<section>${list(NAMES)}</section>`));
      expect(focused()).toBe("b");
      await settle();
      expect(focused()).toBe("b");
    });

    it("on what the page moved it to during the morph", async () => {
      byId("b").focus();
      document.addEventListener("turbo:before-morph-element", () => byId("after").focus(), {
        once: true,
      });
      refresh(page(list(["a", "c"])));
      await settle();
      expect(focused()).toBe("after");
    });

    it("on what the page moves it to before the passes are over", async () => {
      const refusal = vi.spyOn(byId("c"), "focus").mockImplementation(() => {});
      byId("b").focus();
      refresh(page(list(["a", "c"])));
      refusal.mockRestore();
      byId("after").focus();
      await settle();
      expect(focused()).toBe("after");
    });

    it("off where the page takes it off an item that stays", async () => {
      byId("b").focus();
      document.addEventListener("turbo:before-morph-element", () => byId("b").blur(), {
        once: true,
      });
      refresh(page(list(["b", "c"])));
      await settle();
      expect(focused()).toBeNull();
      byId("b").remove();
      refresh(page(list(["c"])));
      await settle();
      expect(focused()).toBeNull();
    });

    it("off where a script removes the item, or an element of no item goes", async () => {
      byId("b").focus();
      byId("b").remove();
      expect(focused()).toBeNull();
      refresh(page(list(["a", "c"])));
      await settle();
      expect(focused()).toBeNull();
      byId("after").focus();
      refresh(list(["a", "c"]));
      await settle();
      expect(focused()).toBeNull();
    });

    it("off once it no longer answers for the list", async () => {
      byId("b").focus();
      itemFocus.disconnect();
      refresh(page(list(["a", "c"])));
      await settle();
      expect(focused()).toBeNull();
    });
  });

  it("goes on over a list that is connected again within the morph", async () => {
    follow();
    byId("b").focus();
    document.addEventListener("turbo:morph", () => itemFocus.disconnect(), {
      once: true,
      capture: true,
    });
    refresh(page(list(["a", "c"])));
    itemFocus.disconnect();
    expect(focused()).toBe("c");
    byId("c").focus();
    itemFocus.observe(byId("list"));
    const refusal = vi.spyOn(byId("a"), "focus").mockImplementation(() => {});
    refresh(page(list(["a"])));
    itemFocus.disconnect();
    itemFocus.observe(byId("list"));
    refusal.mockRestore();
    await settle();
    expect(focused()).toBe("a");
  });

  it("decides at once for a component that asks", () => {
    follow({ isAtStop: true });
    byId("b").focus();
    refresh(page(list(["a", "c"], { a: 'tabindex="0"' })));
    expect(focused()).toBeNull();
    settleMorphFocus();
    expect(focused()).toBe("a");
  });

  describe("does not remember the item that went", () => {
    const LEFT = ["a", "c", "d"];

    it("where the page moved the focus during the morph", async () => {
      follow();
      byId("b").focus();
      document.addEventListener("turbo:before-morph-element", () => byId("after").focus(), {
        once: true,
      });
      refresh(page(list(LEFT)));
      await settle();
      byId("after").blur();
      refresh(page(list(LEFT)));
      await settle();
      expect(focused()).toBeNull();

      byId("d").focus();
      refresh(page(list(["a", "c"])));
      await settle();
      expect(focused()).toBe("c");
    });

    it("where another list with the same items sent the focus on", async () => {
      follow();
      const other = new ItemFocus(() => [...document.querySelectorAll<HTMLElement>(".item")]);
      other.observe(byId("list"));
      byId("b").focus();
      refresh(page(list(LEFT)));
      expect(focused()).toBe("c");
      await settle();
      byId("c").blur();
      refresh(page(list(LEFT)));
      await settle();
      expect(focused()).toBeNull();
      other.disconnect();
    });
  });

  describe("with a list in an item of another one", () => {
    let outer: ItemFocus;
    const cell = (content: string) => page(`<div id="cell" tabindex="-1">${content}</div>`);
    const followBoth = (options?: ConstructorParameters<typeof ItemFocus>[1]) => {
      show(cell(list(["a", "b", "c"])));
      outer = new ItemFocus(() => [byId("cell")]);
      outer.observe(query("main"));
      follow(options);
      byId("b").focus();
    };
    afterEach(() => outer.disconnect());

    it("stays in the inner one, at once and behind the passes", async () => {
      for (const [html, options] of [
        [list(["a", "c"]), {}],
        [list(["a", "b", "c"], { b: "hidden" }), {}],
        [list(["a", "c"], { c: 'tabindex="0"' }), { isAtStop: true }],
      ] as const) {
        followBoth(options);
        refresh(cell(html));
        await settle();
        expect(focused()).toBe("c");
        itemFocus.disconnect();
        outer.disconnect();
      }
    });

    it("goes to the outer one where the inner one has nothing left, or is gone", async () => {
      followBoth();
      refresh(cell(list([])));
      expect(focused()).toBeNull();
      await settle();
      expect(focused()).toBe("cell");
      itemFocus.disconnect();
      outer.disconnect();

      followBoth();
      refresh(cell(""));
      expect(focused()).toBe("cell");
    });
  });

  it("answers for an item with the focus in its shadow root, also where its host is hidden", async () => {
    const host = (id: string) => {
      const root = byId(id).attachShadow({ mode: "open" });
      root.innerHTML = "<input>";
      return root.querySelector("input") as HTMLInputElement;
    };
    const hosts = (names: readonly string[], hidden = "") =>
      page(
        `<div id="list">${names.map((name) => `<p class="item" id="${name}" tabindex="-1" ${name === hidden ? "hidden" : ""}></p>`).join("")}</div>`,
      );
    for (const html of [hosts(["a", "c"]), hosts(["a", "b", "c"], "b")]) {
      show(hosts(["a", "b", "c"]));
      follow();
      host("b").focus();
      refresh(html);
      await settle();
      expect(focused()).toBe("c");
      itemFocus.disconnect();
    }
  });

  it("keeps the item it left through a morph that follows at once", async () => {
    follow({ isAtStop: true });
    byId("b").focus();
    refresh(page(list(["a", "c", "d"])));
    refresh(page(list(["a", "d"])));
    await settle();
    expect(focused()).toBe("d");
  });
});
