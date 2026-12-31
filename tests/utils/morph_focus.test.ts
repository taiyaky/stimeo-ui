import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deepActiveElement } from "../../src/utils/focus_candidate";
import {
  focusTakenByMorph,
  followMorphFocus,
  forgetMorphFocus,
  morphedLists,
  settleMorphFocus,
} from "../../src/utils/morph_focus";
import { MorphRenderWatcher } from "../../src/utils/morph_render_watcher";
import { byId, query } from "../helpers/dom";
import { separateCopy } from "../helpers/separate_copy";
import { flushMicrotasks, tick } from "../helpers/timing";
import { morphContent, morphElement } from "../helpers/turbo_morph";

// Turbo moves an element by `insertBefore()` here, which takes the focus off it and reports nothing.
describe("the focus of a page that a morph renders", () => {
  const CONTENT = `<button id="b">B</button><input id="i">
    <div id="group"><input class="plain"><p tabindex="0"><i>p</i></p></div>`;
  const PAGE = `${CONTENT}<button id="other">Other</button>`;
  const MOVED = `<section>${CONTENT}</section><button id="other">Other</button>`;

  let heard: string[];
  const hear = ({ type, target }: Event) => heard.push(`${type} ${(target as Element).id}`);
  const EVENTS = ["focus", "focusin", "blur", "focusout"];

  const rendered = (html: string) => {
    const main = document.createElement("main");
    main.innerHTML = html;
    return main;
  };
  /** Morphs the page as a refresh does, which ends by a notice of its own. */
  const refresh = (html = MOVED) => {
    morphElement(query("main"), rendered(html));
    document.documentElement.dispatchEvent(new CustomEvent("turbo:morph", { bubbles: true }));
  };
  /** Runs `listener` once, as Turbo tells of the first element it renders. */
  const during = (listener: () => void) =>
    document.addEventListener("turbo:before-morph-element", listener, { once: true });
  /** Announces a stream whose rendering is `render`, and returns what Turbo then calls. */
  const announce = (
    render: () => unknown,
    method: string | null = "morph",
    stream: Element = document.body.appendChild(document.createElement("div")),
  ) => {
    if (method) stream.setAttribute("method", method);
    const detail = { newStream: stream, render };
    stream.dispatchEvent(new CustomEvent("turbo:before-stream-render", { bubbles: true, detail }));
    stream.remove();
    return detail.render as (stream: Element) => unknown;
  };
  /** The passes of the components after a morph, and what they queue. */
  const settle = async () => {
    for (let pass = 0; pass < 4; pass += 1) await flushMicrotasks();
  };

  const show = () => document.body.replaceChildren(rendered(PAGE));

  beforeEach(() => {
    show();
    const component = new MorphRenderWatcher(() => {});
    component.observe(document.body);
    component.disconnect();
    heard = [];
    for (const type of EVENTS) document.addEventListener(type, hear, { capture: true });
  });

  afterEach(async () => {
    for (const type of EVENTS) document.removeEventListener(type, hear, { capture: true });
    vi.restoreAllMocks();
    forgetMorphFocus();
    document.body.replaceChildren();
    await tick();
  });

  it.each(["#b", "#i", ".plain", "p"])("is on %s again once the morph is over, unheard", (at) => {
    const element = query<HTMLElement>(at);
    element.focus();
    heard = [];
    const focus = vi.spyOn(element, "focus");
    refresh();
    expect(element.closest("section")).not.toBeNull();
    expect(document.activeElement).toBe(element);
    expect(heard).toEqual([]);
    expect(focus.mock.calls.at(-1)).toEqual(at === "#i" ? [] : [{ preventScroll: true }]);
  });

  // WebKit scrolls to a checkbox that takes the focus while the page has a layout to do.
  it("is given back once the page is laid out", () => {
    byId("b").focus();
    const layout = vi.spyOn(byId("b"), "getBoundingClientRect");
    const focus = vi.spyOn(byId("b"), "focus");
    refresh();
    expect(layout).toHaveBeenCalledBefore(focus);
  });

  it("is lost where a script moves the element, and stays so through a later morph", () => {
    byId("b").focus();
    query("main").append(byId("b"));
    expect(document.activeElement).toBe(document.body);
    refresh();
    expect(document.activeElement).toBe(document.body);
  });

  it("is back ahead of the components that a morph without a notice of its end connects", async () => {
    byId("b").focus();
    let atConnect: Element | null = null;
    const observer = new MutationObserver(() => {
      atConnect ??= document.activeElement;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    morphElement(query("main"), rendered(MOVED));
    expect(document.activeElement).toBe(document.body);
    await tick();
    observer.disconnect();
    expect(atConnect).toBe(byId("b"));
  });

  it("is in the shadow root it was in", () => {
    const root = byId("other").parentElement?.appendChild(document.createElement("div"));
    if (!root) throw new Error("no host");
    root.id = "host";
    const inside = document.createElement("button");
    root.attachShadow({ mode: "open" }).append(inside);
    inside.focus();
    expect(deepActiveElement(document)).toBe(inside);
    refresh(`${PAGE}<section><div id="host"></div></section>`);
    expect(root.closest("section")).not.toBeNull();
    expect(deepActiveElement(document)).toBe(inside);
  });

  it("is lost where a script moves the element right after the morph", async () => {
    byId("b").focus();
    refresh();
    query("main").append(byId("b"));
    expect(deepActiveElement(document)).toBe(document.body);
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it("is looked for once in a morph, whatever number of elements that announces", async () => {
    const queue = vi.spyOn(globalThis, "queueMicrotask");
    const counts: number[] = [];
    for (const extra of ["", "<i></i>".repeat(20)]) {
      queue.mockClear();
      refresh(MOVED + extra);
      counts.push(queue.mock.calls.length);
      await settle();
    }
    expect(counts).toEqual([1, 1]);
  });

  it("stays where the user has taken it before the morph", () => {
    byId("b").focus();
    byId("other").focus();
    refresh();
    expect(document.activeElement).toBe(byId("other"));
  });

  describe("where the page moves it during the morph", () => {
    it("stays there, and the page hears of it", () => {
      byId("b").focus();
      heard = [];
      document.addEventListener("turbo:morph", () => byId("other").focus(), {
        once: true,
        capture: true,
      });
      during(() => byId("other").focus());
      refresh();
      expect(document.activeElement).toBe(byId("other"));
      expect(heard).toEqual(["blur b", "focusout b", "focus other", "focusin other"]);
    });

    it("follows an element that is moved then", () => {
      byId("b").focus();
      heard = [];
      during(() => query<HTMLElement>("p").focus());
      refresh();
      expect(document.activeElement).toBe(query("section p"));
      expect(heard).toEqual(["blur b", "focusout b", "focus ", "focusin "]);
    });

    it("follows it back to the element it left", () => {
      byId("b").focus();
      during(() => {
        byId("b").blur();
        byId("b").focus();
      });
      refresh();
      expect(document.activeElement).toBe(byId("b"));
    });

    it("stays off an element the page has taken it off", async () => {
      byId("b").focus();
      during(() => byId("b").blur());
      refresh();
      await settle();
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe("where the engine reports the loss", () => {
    const report = (element: Element) =>
      element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

    it("is back, and heard of, on an element that its component puts back", async () => {
      const button = byId("b");
      button.focus();
      heard = [];
      during(() => report(button));
      refresh(PAGE.replace('<button id="b">B</button>', ""));
      expect(button.isConnected).toBe(false);
      expect(focusTakenByMorph(document)).toBeNull();
      queueMicrotask(() => query("main").append(button));
      await settle();
      expect(document.activeElement).toBe(button);
      expect(heard).toEqual(["focusout b", "focus b", "focusin b"]);
    });

    /**
     * What the page heard as a morph rendered `html`, from when the element at `at` has the focus
     * by a `tabindex` of its component's, until that one has shown it again.
     */
    const heardOf = async (at: string, html: string, prepare = (_: HTMLElement) => {}) => {
      const element = query<HTMLElement>(at);
      element.tabIndex = 0;
      element.focus();
      heard = [];
      prepare(element);
      refresh(html);
      queueMicrotask(() => {
        vi.restoreAllMocks();
        element.tabIndex = 0;
        element.hidden = false;
      });
      await settle();
      return heard;
    };
    /** Drops the focus of `element` as a morph writes `attribute`, as an engine does. */
    const dropWith = (attribute: string) => (element: HTMLElement) => {
      for (const method of ["setAttribute", "removeAttribute"] as const) {
        const write = element[method].bind(element) as (...args: string[]) => void;
        vi.spyOn(element, method).mockImplementation((...args: string[]) => {
          write(...args);
          if (args[0] === attribute) element.blur();
        });
      }
    };
    const BARE = PAGE.replace(' tabindex="0"', "");
    const button = (attribute: string) => PAGE.replace('id="b"', `$& ${attribute}`);

    it.each([
      ["p that lost its tabindex", "p", BARE, "tabindex"],
      // One that is hidden loses the focus too, though it is a button.
      ["a button that lost its tabindex", "#b", BARE, "tabindex"],
      ["a button that has another tabindex", "#b", button('tabindex="-1"'), "tabindex"],
      ["a button that was hidden", "#b", button("hidden"), "hidden"],
    ])("is back, and heard of, on %s", async (_, at, html, attribute) => {
      const events = ["blur", "focusout", "focus", "focusin"];
      const { id } = query(at);
      expect(await heardOf(at, html, dropWith(attribute))).toEqual(
        events.map((type) => `${type} ${id}`),
      );
      expect(document.activeElement).toBe(query(at));
    });

    const ATTRIBUTE = "turbo:before-morph-attribute";
    it.each([
      ["is to lose its tabindex", "#b", ATTRIBUTE, "#b", "tabindex"],
      ["is to lose its title after that", "#b", ATTRIBUTE, "#b", "title"],
      ["has its content morphed", "p", "turbo:before-morph-element", "p > i", undefined],
      ["is morphed", "#b", "turbo:morph-element", "#b", undefined],
      ["has another one lose a tabindex", "#b", ATTRIBUTE, "p", "tabindex"],
    ])(
      "is off an element that the page takes it off as it %s",
      async (_, at, notice, target, attribute) => {
        if (attribute === "title") query<HTMLElement>(at).title = "Title";
        const blur = (event: Event) => {
          const { attributeName } = (event as CustomEvent<{ attributeName?: string }>).detail;
          if (attributeName !== attribute) return;
          if ((event.target as Element).matches(target)) query<HTMLElement>(at).blur();
        };
        document.addEventListener(notice, blur);
        expect(await heardOf(at, BARE)).toHaveLength(2);
        expect(document.activeElement).toBe(document.body);
        document.removeEventListener(notice, blur);
      },
    );

    it("is off one that the page moves it to and takes it off as an attribute goes", async () => {
      const move = (event: Event) => {
        const { attributeName } = (event as CustomEvent<{ attributeName: string }>).detail;
        if (attributeName !== "tabindex") return;
        document.removeEventListener(ATTRIBUTE, move);
        byId("other").focus();
        byId("other").blur();
      };
      document.addEventListener(ATTRIBUTE, move);
      await heardOf("#b", BARE);
      expect(document.activeElement).toBe(document.body);
    });

    it("is off an element that never had a tabindex, or that is still on the page", async () => {
      for (const at of ["#b", "p"]) {
        show();
        const element = query<HTMLElement>(at);
        element.focus();
        during(() => {
          element.blur();
        });
        refresh();
        await settle();
        expect(document.activeElement).toBe(document.body);
      }
    });

    it("is off an element that goes in a later morph than the one the page took it off in", async () => {
      byId("b").focus();
      during(() => byId("b").blur());
      refresh();
      await settle();
      const button = byId("b");
      refresh(PAGE.replace('<button id="b">B</button>', ""));
      query("main").append(button);
      await settle();
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe("where the element takes none as the morph ends", () => {
    const COVERED = `<section inert>${CONTENT}</section><button id="other">Other</button>`;
    const uncover = () => query("section").removeAttribute("inert");

    beforeEach(() => {
      byId("b").focus();
      heard = [];
    });

    it("names the element until the components are done, and is back on it then", async () => {
      refresh(COVERED);
      expect(document.activeElement).toBe(document.body);
      expect(focusTakenByMorph(document)).toBe(byId("b"));
      expect(deepActiveElement(document)).toBe(byId("b"));
      queueMicrotask(uncover);
      await settle();
      expect(document.activeElement).toBe(byId("b"));
      expect(heard).toEqual([]);
    });

    it("is given up after that", async () => {
      refresh(COVERED);
      await settle();
      expect(focusTakenByMorph(document)).toBeNull();
      expect(deepActiveElement(document)).toBe(document.body);
      uncover();
      refresh(PAGE);
      await settle();
      expect(document.activeElement).toBe(document.body);
    });

    it("is decided by a component that asks", async () => {
      refresh(COVERED);
      settleMorphFocus();
      uncover();
      await settle();
      expect(document.activeElement).toBe(document.body);
      byId("b").focus();
      heard = [];
      refresh(COVERED.replace("section", "article").replace("/section", "/article"));
      query("article").removeAttribute("inert");
      settleMorphFocus();
      expect(document.activeElement).toBe(byId("b"));
      expect(heard).toEqual([]);
    });

    it("goes with the user to another element", async () => {
      refresh(COVERED);
      byId("other").focus();
      expect(deepActiveElement(document)).toBe(byId("other"));
      byId("other").blur();
      uncover();
      await settle();
      expect(document.activeElement).toBe(document.body);
    });

    it("waits through a morph that follows at once", async () => {
      refresh(COVERED);
      refresh(MOVED);
      expect(document.activeElement).toBe(byId("b"));
      await settle();
      expect(document.activeElement).toBe(byId("b"));
      expect(heard).toEqual([]);
    });

    it.each([1, 2, 3])(
      "waits for the components of a morph that follows %d turns later",
      async (turns) => {
        refresh(COVERED);
        for (let turn = 0; turn < turns; turn += 1) await flushMicrotasks();
        // This one ends without a notice, as that of a frame does.
        morphElement(query("main"), rendered(COVERED));
        await flushMicrotasks();
        await flushMicrotasks();
        expect(focusTakenByMorph(document)).toBe(byId("b"));
        uncover();
        await settle();
        expect(document.activeElement).toBe(byId("b"));
      },
    );

    it("does not name an element that left the page", () => {
      refresh(COVERED);
      byId("b").remove();
      expect(focusTakenByMorph(document)).toBeNull();
      expect(focusTakenByMorph(document.implementation.createHTMLDocument())).toBeNull();
    });
  });

  describe("in a stream", () => {
    const update = (html = MOVED) => morphContent(query("main"), rendered(html));

    it("is back as soon as the stream has rendered, whatever it moved ahead of its notices", () => {
      query("main").replaceChildren(...rendered(MOVED).childNodes);
      byId("b").focus();
      heard = [];
      let atFirstNotice: Element | null = document.activeElement;
      during(() => {
        atFirstNotice = document.activeElement;
      });
      const result = announce(() => {
        update(PAGE);
        return "rendered";
      })(query("main"));
      expect(atFirstNotice).toBe(document.body);
      expect(result).toBe("rendered");
      expect(document.activeElement).toBe(byId("b"));
      expect(heard).toEqual([]);
    });

    it("is read as the stream renders, not as it is announced", () => {
      byId("i").focus();
      const render = announce(() => update());
      byId("b").focus();
      render(query("main"));
      expect(document.activeElement).toBe(byId("b"));
    });

    it("is given back after a rendering that fails", () => {
      byId("b").focus();
      const render = announce(() => {
        update();
        throw new Error("failed");
      });
      expect(() => render(query("main"))).toThrow("failed");
      expect(document.activeElement).toBe(byId("b"));
    });

    describe("that takes an item of a list with the focus", () => {
      const lists = { begin: vi.fn(), end: vi.fn(() => false), forget: vi.fn(), distance: () => 1 };
      /** Renders the last of the streams of a message, and says what the list is told. */
      const send = (contents: readonly string[], parent: Element = document.documentElement) => {
        const streams = contents.map((content) => {
          const stream = document.createElement("turbo-stream");
          stream.innerHTML = `<template>${content}</template>`;
          return stream;
        });
        parent.append(...streams);
        byId("b").focus();
        const render = announce(() => byId("b").remove(), "morph", streams.at(-1));
        for (const stream of streams) stream.remove();
        render(query("main"));
        return lists.forget.mock.calls.length > 0;
      };

      beforeEach(() => {
        vi.clearAllMocks();
        morphedLists.add(lists);
      });
      afterEach(() => {
        morphedLists.delete(lists);
      });

      it.each([
        ["a field with autofocus", ['<input autofocus id="new">'], true],
        ["one in another stream of the message", ["<p><input autofocus></p>", "<p></p>"], true],
        [
          "one behind another that takes no focus",
          ["<input autofocus disabled><input autofocus>"],
          true,
        ],
        ["none", ["<input>", "<p></p>"], false],
        ["one that is hidden", ["<p hidden><input autofocus></p>"], false],
        ["one that is inert", ["<p inert><input autofocus></p>"], false],
        ["one that is disabled", ["<fieldset disabled><input autofocus></fieldset>"], false],
        ["one in a closed dialog", ["<dialog><input autofocus></dialog>"], false],
        ["one in closed details", ["<details><input autofocus></details>"], false],
      ])("leaves it to Turbo where it brings %s", (_, contents, isLeft) => {
        expect(send(contents)).toBe(isLeft);
        expect(lists.end).toHaveBeenCalled();
      });

      it("is up to the list where the page renders the stream itself", () => {
        expect(send(["<input autofocus>"], document.body)).toBe(false);
      });

      it("is up to the list where the focus is somewhere still", () => {
        const stream = document.createElement("turbo-stream");
        stream.innerHTML = "<template><input autofocus></template>";
        document.documentElement.append(stream);
        byId("b").focus();
        announce(() => {}, "morph", stream)(query("main"));
        stream.remove();
        expect(lists.forget).not.toHaveBeenCalled();
      });
    });

    it.each([null, "replace"])("goes with what a stream of method %s does", async (method) => {
      byId("b").focus();
      const render = () => query("main").append(byId("b"));
      expect(announce(render, method)).toBe(render);
    });
  });

  it("is read ahead of what a frame moves before the first notice of an element", async () => {
    query("main").replaceChildren(...rendered(MOVED).childNodes);
    byId("b").focus();
    let atFirstNotice: Element | null = document.activeElement;
    during(() => {
      atFirstNotice = document.activeElement;
    });
    query("main").dispatchEvent(new CustomEvent("turbo:before-frame-morph", { bubbles: true }));
    morphContent(query("main"), rendered(PAGE));
    await flushMicrotasks();
    expect(atFirstNotice).toBe(document.body);
    expect(document.activeElement).toBe(byId("b"));
  });

  it("is followed once, and named alike, by every copy of the library", async () => {
    const add = vi.spyOn(window, "addEventListener");
    const copy = await separateCopy(() => import("../../src/utils/morph_focus"));
    copy.followMorphFocus();
    expect(copy.followMorphFocus).not.toBe(followMorphFocus);
    expect(add).not.toHaveBeenCalled();
    byId("b").focus();
    refresh(`<section inert>${CONTENT}</section>`);
    expect(copy.focusTakenByMorph(document)).toBe(byId("b"));
    copy.forgetMorphFocus();
    expect(focusTakenByMorph(document)).toBeNull();
  });
});
