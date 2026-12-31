import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EscapeLayer } from "../../src/utils/escape_layer";
import { deepActiveElement } from "../../src/utils/focus_candidate";
import { holdFocus, releaseFocus } from "../../src/utils/focus_deposit";
import { FocusTrap } from "../../src/utils/focus_trap";
import { FocusedPart } from "../../src/utils/focused_part";
import { followMorphFocus } from "../../src/utils/morph_focus";
import { byId, query } from "../helpers/dom";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

describe("FocusedPart", () => {
  const row = (name: string, attributes = `id="${name}"`) =>
    `<div class="row" ${attributes}><button aria-label="${name}">x</button></div>`;
  const page = (names: readonly string[], list = "ul") =>
    `<button id="before">Before</button>
     <section id="root"><${list} class="list">${names.map((name) => row(name)).join("")}</${list}>
       <input id="field"></section><button id="after">After</button>`;
  const button = (name: string) => query<HTMLButtonElement>(`[aria-label="${name}"]`);
  const rows = () => [...document.querySelectorAll<HTMLElement>("#root .row")];
  const focused = () => {
    const { activeElement: element } = document;
    return element === document.body
      ? "nothing"
      : element?.id || element?.getAttribute("aria-label");
  };
  const render = (html: string) => {
    const main = document.createElement("main");
    main.innerHTML = html;
    return main;
  };
  /** Morphs the page into `html`, up to the passes of the components after it. */
  const refresh = async (html: string) => {
    morphElement(query("main"), render(html));
    await Promise.resolve();
  };
  /** Reports the focus of an element that goes, as Chromium does. */
  const reportLoss = (event: Event) => {
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    const { activeElement } = document;
    if (newElement || !(event.target as Element).contains(activeElement)) return;
    (activeElement as HTMLElement).blur();
  };

  let places: number[];
  let sendOn: (at: number) => void;
  let reads: number;
  let focusedPart: FocusedPart;

  beforeEach(() => {
    document.body.replaceChildren(render(page(["a", "b", "c", "d"])));
    places = [];
    reads = 0;
    sendOn = () => byId("field").focus();
    focusedPart = new FocusedPart(
      () => {
        reads += 1;
        return rows();
      },
      (at) => {
        places.push(at);
        sendOn(at);
      },
    );
    focusedPart.observe(byId("root"));
  });

  afterEach(() => {
    focusedPart.disconnect();
    document.removeEventListener("turbo:before-morph-element", reportLoss);
    document.body.replaceChildren();
  });

  describe.each([
    ["an engine that reports no focus lost", () => {}],
    ["Chromium", () => document.addEventListener("turbo:before-morph-element", reportLoss)],
  ])("a part that goes, in %s", (_, engine) => {
    beforeEach(engine);

    it.each([
      ["the first one", "a", ["b", "c", "d"], 0],
      ["one between others", "b", ["a", "c", "d"], 1],
      ["the last one", "d", ["a", "b", "c"], 3],
      ["one that goes with the next", "b", ["a", "d"], 1],
      ["one that goes with the one before", "c", ["a", "d"], 1],
      ["one that goes with all before it", "c", ["d"], 0],
      ["every one", "c", [], 0],
      ["one between others that change places", "c", ["d", "b", "a"], 2],
    ])("has the focus sent on from the place of %s", async (_, name, left, at) => {
      button(name).focus();
      await refresh(page(left));
      expect([places, focused()]).toEqual([[at], "field"]);
    });

    it("has the focus sent on once the list goes that it is in", async () => {
      button("c").focus();
      await refresh(page(["a", "b"], "ol"));
      expect([places, focused()]).toEqual([[2], "field"]);
      button("a").focus();
      await refresh(page(["a", "b"], "ol"));
      expect([places, focused()]).toEqual([[2], "a"]);
    });

    it("counts the parts on the page as the morph begins", async () => {
      button("b").focus();
      query(".list").insertAdjacentHTML("afterbegin", row("new"));
      await refresh(page(["new", "a", "c"]));
      expect(places).toEqual([2]);
    });

    it("notes the focus again after the morph", async () => {
      sendOn = () => button("b").focus();
      button("a").focus();
      await refresh(page(["b", "c"]));
      expect(focused()).toBe("b");
      sendOn = () => byId("field").focus();
      await refresh(page(["c"]));
      expect([places, focused()]).toEqual([[0, 0], "field"]);
    });
  });

  it("follows the focus into a shadow root of the part", async () => {
    const host = document.createElement("div");
    host.attachShadow({ mode: "open" }).innerHTML = "<button>x</button>";
    byId("b").append(host);
    const inner = host.shadowRoot?.querySelector("button") as HTMLButtonElement;
    inner.focus();
    expect(deepActiveElement(document)).toBe(inner);
    await refresh(page(["a"]));
    expect([places, focused()]).toEqual([[1], "field"]);
  });

  it("has the focus sent on from an element that goes without a notice", async () => {
    button("b").focus();
    const { parentElement: gone } = button("b");
    query(".list").dispatchEvent(
      new CustomEvent("turbo:before-morph-element", { bubbles: true, detail: {} }),
    );
    gone?.remove();
    await Promise.resolve();
    expect([places, focused()]).toEqual([[1], "field"]);
  });

  describe("an element that moves", () => {
    it("keeps the focus where the component moves with it, without a scroll", async () => {
      followMorphFocus();
      button("b").focus();
      const focus = vi.spyOn(button("b"), "focus");
      const root = byId("root");
      const names = ["a", "b", "c", "d"];
      morphElement(query("main"), render(`<div>${page(names)}</div>`));
      expect([byId("root"), root.parentElement?.localName]).toEqual([root, "div"]);
      focusedPart.disconnect();
      focusedPart.observe(root);
      await Promise.resolve();
      expect([places, focused()]).toEqual([[], "b"]);
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
      await refresh(`<div>${page(["a"])}</div>`);
      expect([places, focused()]).toEqual([[1], "field"]);
    });

    /** Takes the row of `name` out and in as a script does, ahead of the notice of a morph. */
    const move = (name: string) => {
      const moved = byId(name);
      moved.parentElement?.append(moved);
      moved.dispatchEvent(
        new CustomEvent("turbo:before-morph-element", { bubbles: true, detail: {} }),
      );
    };

    it("does not get a focus back that a script dropped", async () => {
      button("b").focus();
      move("b");
      await Promise.resolve();
      expect([places, focused()]).toEqual([[], "nothing"]);
      await refresh(page(["a"]));
      expect([places, focused()]).toEqual([[], "nothing"]);
    });

    it("does not get it where something else took the focus", async () => {
      button("b").focus();
      move("b");
      byId("after").focus();
      await Promise.resolve();
      expect([places, focused()]).toEqual([[], "after"]);
      byId("after").blur();
      await refresh(page(["a", "b", "c", "d"]));
      expect([places, focused()]).toEqual([[], "nothing"]);
    });
  });

  describe("a part that stands for another item", () => {
    const keyed = (...keys: string[]) =>
      page([]).replace("></ul>", `>${keys.map((key) => row("x", key)).join("")}</ul>`);
    const first = () => query<HTMLButtonElement>("#root button");
    const begin = async (...keys: string[]) => {
      focusedPart.disconnect();
      document.body.replaceChildren(render(keyed(...keys)));
      focusedPart.observe(byId("root"));
      first().focus();
    };

    it("has the focus sent on, though the element keeps it", async () => {
      await begin('data-value="1"', 'data-value="2"');
      const before = first();
      await refresh(keyed('data-value="2"'));
      expect(first()).toBe(before);
      expect([places, focused()]).toEqual([[0], "field"]);
    });

    it("keeps it where nothing tells the item", async () => {
      await begin('title="1"', 'title="2"');
      await refresh(keyed('title="2"'));
      expect([places, focused()]).toEqual([[], "x"]);
    });

    it("keeps it where the page cancels the morph of the part", async () => {
      await begin('data-value="1"');
      const cancel = (event: Event) => {
        if (event.target === rows()[0]) event.preventDefault();
      };
      document.addEventListener("turbo:before-morph-element", cancel);
      await refresh(keyed('data-value="2"'));
      document.removeEventListener("turbo:before-morph-element", cancel);
      expect([places, focused()]).toEqual([[], "x"]);
    });

    it("keeps it on another part", async () => {
      await begin('data-value="0"', 'data-value="1"');
      await refresh(keyed('data-value="0"', 'data-value="2"'));
      expect([places, focused()]).toEqual([[], "x"]);
    });

    it("leaves the focus the page moved out of it", async () => {
      await begin('data-value="1"');
      morphElement(query("main"), render(keyed('data-value="2"')));
      byId("after").focus();
      await Promise.resolve();
      expect([places, focused()]).toEqual([[], "after"]);
    });
  });

  describe("a part that stays, with the focus in something open inside it", () => {
    /** Renders the page with a panel in the row `b`, hidden as the server knows it. */
    const withPanel = (content = '<button id="inside">Inside</button>') =>
      page(["a", "b"]).replace(
        '<button aria-label="b">x</button>',
        `$&<div id="panel" hidden>${content}</div>`,
      );
    /** Shows the panel again in a pass of its own `turns` microtasks after the first notice. */
    const showAgain = (turns: number) => {
      const show = () => {
        byId("panel").hidden = false;
      };
      const pass = (left: number): void =>
        queueMicrotask(() => (left > 1 ? pass(left - 1) : show()));
      query("main").addEventListener("turbo:before-morph-element", () => pass(turns), {
        once: true,
      });
    };
    let closed: ReturnType<typeof vi.fn<() => void>>;
    let trap: FocusTrap;
    beforeEach(async () => {
      await refresh(withPanel());
      byId("panel").hidden = false;
      closed = vi.fn(() => trap.deactivate());
      trap = new FocusTrap(() => byId("panel"), { onDismiss: closed });
    });
    afterEach(() => trap.deactivate());

    it("keeps the focus once the panel shows itself again", async () => {
      byId("inside").focus();
      showAgain(1);
      await refresh(withPanel());
      await tick();
      expect([places, focused()]).toEqual([[], "inside"]);
    });

    it("has the focus sent on where the panel stays hidden, or its control goes", async () => {
      byId("inside").focus();
      await refresh(withPanel());
      await tick();
      expect([places, focused()]).toEqual([[1], "field"]);
      byId("panel").hidden = false;
      byId("inside").focus();
      showAgain(1);
      await refresh(withPanel("Nothing"));
      await tick();
      expect([places, focused()]).toEqual([[1, 1], "field"]);
    });

    it("has the focus sent on from a control that a style alone hides", async () => {
      byId("inside").focus();
      byId("inside").checkVisibility = () => false;
      showAgain(1);
      await refresh(withPanel());
      await tick();
      expect([places, focused()]).toEqual([[1], "field"]);
    });

    it("has the focus sent on from a control that goes, where the engine tells no visibility", async () => {
      byId("inside").focus();
      Object.defineProperty(byId("inside"), "checkVisibility", { value: undefined });
      showAgain(1);
      await refresh(withPanel("Nothing"));
      await tick();
      expect([places, focused()]).toEqual([[1], "field"]);
    });

    it.each([
      ["whose control stays", withPanel(), "inside"],
      ["whose control goes", withPanel("Nothing"), "nothing"],
    ])("leaves a modal open %s", async (_, html, expected) => {
      trap.activate();
      byId("inside").focus();
      showAgain(1);
      await refresh(html);
      await tick();
      expect(closed).not.toHaveBeenCalled();
      expect([places, focused()]).toEqual([[], expected]);
    });

    it("closes the modal of a part that stands for another item", async () => {
      const keyed = (id: string) => withPanel().replaceAll('id="b"', `data-value="${id}"`);
      await refresh(keyed("1"));
      byId("panel").hidden = false;
      trap.activate();
      byId("inside").focus();
      showAgain(1);
      await refresh(keyed("2"));
      await tick();
      expect(closed).toHaveBeenCalledTimes(1);
      expect([places, focused()]).toEqual([[1], "field"]);
    });
  });

  describe("other owners of the focus", () => {
    it("leaves the focus where a listener of the morph puts it", async () => {
      button("b").focus();
      const move = () => byId("before").focus();
      document.addEventListener("turbo:morph-element", move, { once: true });
      await refresh(page(["a"]));
      expect([places, focused()]).toEqual([[], "before"]);
    });

    it("leaves the focus on another control of the part that the page moves it to", async () => {
      const [gone, more] = ['<button id="gone">x</button>', '<button id="more">More</button>'];
      const withControls = (html: string) =>
        page(["a", "b"]).replace('<button aria-label="b">x</button>', html);
      await refresh(withControls(gone + more));
      byId("gone").focus();
      const move = () => byId("more").focus();
      document.addEventListener("turbo:morph-element", move, { once: true });
      await refresh(withControls(more));
      await tick();
      expect(rows()[1]?.innerHTML).toBe(more);
      expect([places, focused()]).toEqual([[], "more"]);
    });

    it("leaves the focus off an element that the page takes it off while its part stays", async () => {
      button("b").focus();
      const drop = () => button("b").blur();
      document.addEventListener("turbo:morph-element", drop, { once: true });
      await refresh(page(["a", "b"]));
      await tick();
      expect([places, focused()]).toEqual([[], "nothing"]);
    });

    it("forgets the focus once it leaves, or goes nowhere", async () => {
      for (const leave of [
        () => byId("after").focus(),
        () => button("b").blur(),
        () => byId("field").focus(),
      ]) {
        button("b").focus();
        leave();
        await tick();
        (document.activeElement as HTMLElement).blur();
        await tick();
        await refresh(page(["a"]));
        expect([places, focused()]).toEqual([[], "nothing"]);
        await refresh(page(["a", "b"]));
      }
    });

    it("forgets the focus of a part that goes other than by a morph", async () => {
      button("b").focus();
      byId("b").remove();
      await tick();
      await refresh(page(["a"]));
      expect([places, focused()]).toEqual([[], "nothing"]);
    });

    it("keeps the focus in mind while the window has lost its own", async () => {
      button("b").focus();
      button("b").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await tick();
      await refresh(page(["a"]));
      expect([places, focused()]).toEqual([[1], "field"]);
    });

    it("comes ahead of a modal around the component", async () => {
      const dialog = document.createElement("div");
      dialog.innerHTML = '<button id="first">First</button>';
      dialog.append(byId("root"));
      query("main").append(dialog);
      const trap = new FocusTrap(() => dialog);
      trap.activate();
      button("b").focus();
      const passes: string[] = [];
      document.addEventListener(
        "turbo:morph-element",
        () => queueMicrotask(() => passes.push(String(focused()))),
        { once: true },
      );
      const rendered = render(page([])).querySelector("section") as HTMLElement;
      const next = document.createElement("div");
      next.innerHTML = '<button id="first">First</button>';
      next.append(rendered);
      morphElement(dialog, next);
      await tick();
      trap.refreshContainer();
      expect([passes, focused()]).toEqual([["field"], "field"]);
      trap.deactivate();
    });

    it.each([
      ["shows itself again after the morph", [false, true], ["nothing", "field"]],
      ["stays hidden", [false, false], ["nothing", "field"]],
      ["never was hidden", [true, true], ["field", "field"]],
    ])("waits once for what is around the component, which %s", async (_, shown, expected) => {
      button("b").focus();
      const root = byId("root");
      const asked: boolean[] = [];
      Object.assign(root, {
        checkVisibility: () => {
          asked.push(true);
          return shown[asked.length - 1];
        },
      });
      morphElement(query("main"), render(page(["a"])));
      const turns: unknown[] = [];
      for (const _ of [1, 2]) {
        await Promise.resolve();
        turns.push(focused());
      }
      expect(turns).toEqual(expected);
      expect(places).toEqual([1]);
    });

    it("closes a modal open inside the part, then sends the focus on", async () => {
      const inner = document.createElement("div");
      inner.innerHTML = '<button id="inside">Inside</button>';
      byId("b").append(inner);
      const closed = vi.fn(() => trap.deactivate());
      const trap = new FocusTrap(() => inner, { onDismiss: closed });
      trap.activate();
      expect(focused()).toBe("inside");
      await refresh(page(["a"]));
      expect(closed).toHaveBeenCalledTimes(1);
      expect([places, focused()]).toEqual([[1], "field"]);
    });

    it("does nothing where the listener of such a modal turns the component off", async () => {
      const inner = document.createElement("div");
      inner.innerHTML = '<button id="inside">Inside</button>';
      byId("b").append(inner);
      const trap = new FocusTrap(() => inner, {
        onDismiss: () => {
          trap.deactivate();
          focusedPart.disconnect();
        },
      });
      trap.activate();
      await refresh(page(["a"]));
      expect(places).toEqual([]);
    });

    it("leaves a frame that loads its way back", async () => {
      const frame = document.createElement("div");
      query("main").append(frame);
      frame.append(byId("root"));
      button("b").focus();
      holdFocus(frame);
      await tick();
      const rendered = render(page(["b"])).querySelector("section") as HTMLElement;
      byId("a").remove();
      morphElement(byId("root"), rendered);
      await tick();
      expect([places, focused()]).toEqual([[], "nothing"]);
      releaseFocus(frame, true);
      expect(focused()).toBe("b");
    });
  });

  describe("where the component has no place for the focus", () => {
    beforeEach(() => {
      sendOn = () => {};
    });

    it("sends it to a control in the open layer around the component first", async () => {
      const layer = new EscapeLayer();
      const wrapped = (names: readonly string[]) =>
        page(names)
          .replace('<input id="field">', "")
          .replace(
            /<section.*<\/section>/s,
            '<div id="layer"><button id="close">x</button>$&</div>',
          );
      focusedPart.disconnect();
      document.body.replaceChildren(render(wrapped(["a"])));
      focusedPart.observe(byId("root"));
      layer.activate(document, { onDismiss: () => {}, regions: () => [byId("layer")] });
      button("a").focus();
      await refresh(wrapped([]));
      expect(focused()).toBe("close");
      layer.deactivate();
    });

    it.each([
      ["the first control left in it", page(["a", "c"]), "a"],
      [
        "the control after it",
        page([]).replace('<input id="field">', '<input id="field" disabled>'),
        "after",
      ],
      [
        "the control before it",
        page([]).replace('<input id="field">', "").replace('<button id="after">After</button>', ""),
        "before",
      ],
    ])("sends it to %s, without a scroll", async (_, html, expected) => {
      button("b").focus();
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      await refresh(html);
      expect(focused()).toBe(expected);
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
      focus.mockRestore();
    });
  });

  it("does nothing for a component that goes itself", async () => {
    button("b").focus();
    await refresh('<button id="after">After</button>');
    expect([places, focused()]).toEqual([[], "nothing"]);
  });

  it("does nothing once disconnected, also between the morph and its end", async () => {
    button("b").focus();
    focusedPart.disconnect();
    await refresh(page(["a"]));
    expect([places, focused()]).toEqual([[], "nothing"]);

    await refresh(page(["a", "b"]));
    focusedPart.observe(byId("root"));
    button("b").focus();
    morphElement(query("main"), render(page(["a"])));
    focusedPart.disconnect();
    await Promise.resolve();
    expect(places).toEqual([]);
    byId("root").append(render(row("b")).firstElementChild as Element);
    reads = 0;
    button("b").focus();
    await refresh(page(["a"]));
    expect([places, reads]).toEqual([[], 0]);
  });

  it("takes in a focus that was there as it began to observe", async () => {
    focusedPart.disconnect();
    button("b").focus();
    focusedPart.observe(byId("root"));
    await refresh(page(["a"]));
    expect([places, focused()]).toEqual([[1], "field"]);
  });

  it("reads the parts as often for many elements as for one, and never without a focus", async () => {
    const counts: number[] = [];
    for (const names of [["a"], ["a", "b", "c", "d", "e", "f"]]) {
      await refresh(page(names));
      button("a").focus();
      reads = 0;
      await refresh(page(names));
      counts.push(reads);
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
    byId("after").focus();
    await tick();
    reads = 0;
    await refresh(page(["a", "b"]));
    expect(reads).toBe(0);
  });
});
