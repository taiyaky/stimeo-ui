import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextDraft } from "../../src/utils/text_draft";
import { byId, query } from "../helpers/dom";
import { reportRemovals } from "../helpers/removal_reports";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** Unit tests for the text a user is still typing, across Turbo morphs. */
describe("TextDraft", () => {
  let draft: TextDraft;
  let names: string[];

  const page = (values: Record<string, string> = {}, ids: Record<string, string> = {}) => {
    const field = (name: string) =>
      `<input ${ids[name] === "" ? "" : `id="${ids[name] ?? name}"`} name="${name}"
        ${values[name] === undefined ? "" : `value="${values[name]}"`}>`;
    return `<form id="form"><div id="root">${field("one")}${field("two")}${field("other")}</div>
        <button type="button" id="outside">Send</button></form><form id="next"></form>`;
  };
  const input = (name: string) => document.querySelector(`[name="${name}"]`) as HTMLInputElement;
  /** The inputs of the component on the page now, as the targets of a controller are read. */
  const inputs = () => names.flatMap((name) => input(name) ?? []);
  const texts = () => ["one", "two", "other"].map((name) => input(name).value);
  const type = (name: string, text: string) => {
    input(name).focus();
    input(name).value = text;
    input(name).dispatchEvent(new Event("input", { bubbles: true }));
  };
  /** Morphs the page into `html`, up to the passes of the components after it. */
  const render = async (html: string) => {
    const next = document.createElement("main");
    next.innerHTML = html;
    morphElement(document.querySelector("main") as HTMLElement, next);
    await Promise.resolve();
  };
  const morph = (...rendered: Parameters<typeof page>) => render(page(...rendered));

  /** Puts the component into a shadow root of its own, where its first input is the only one. */
  const enterShadow = () => {
    draft.disconnect();
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    document.body.append(host);
    shadow.append(byId("root"));
    const field = shadow.querySelector("input") as HTMLInputElement;
    draft = new TextDraft(() => [field]);
    draft.observe(field.parentElement as HTMLElement);
    return shadow;
  };

  beforeEach(() => {
    const main = document.createElement("main");
    main.innerHTML = page({ one: "", two: "", other: "" });
    document.body.replaceChildren(main);
    names = ["one", "two", "more"];
    draft = new TextDraft(inputs);
    draft.observe(byId("root"));
  });

  afterEach(() => draft.disconnect());

  it("leaves a text to the server that nobody types", async () => {
    input("one").value = "page";
    expect(draft.active).toBe(false);
    await morph();
    expect(texts()).toEqual(["", "", ""]);
  });

  it.each([
    ["the value it rendered before", {}],
    ["another value", { one: "late", two: "late" }],
  ])(
    "keeps the text of every input while the user types and the server renders %s",
    async (_, values) => {
      type("one", "Dra");
      input("two").value = "2";
      expect(draft.active).toBe(true);
      await morph(values);
      expect(texts()).toEqual(["Dra", "2", ""]);
      expect(draft.active).toBe(true);
    },
  );

  it("keeps no attribute but the text, and no other input's text", async () => {
    type("one", "Dra");
    input("one").setAttribute("placeholder", "mine");
    input("other").value = "mine";
    await morph({ other: "served" });
    expect(input("one").hasAttribute("placeholder")).toBe(false);
    expect(texts()).toEqual(["Dra", "", "served"]);
  });

  it("does not take a text typed into another input for its own", () => {
    type("other", "mine");
    expect(draft.active).toBe(false);
  });

  it("does not take a text a script writes for a typed one", () => {
    input("one").value = "script";
    input("one").dispatchEvent(new Event("input", { bubbles: true }));
    expect(draft.active).toBe(false);
  });

  it("goes on as the focus moves inside the component, and ends as it leaves", async () => {
    type("one", "1");
    input("two").focus();
    input("other").focus();
    await tick();
    expect(draft.active).toBe(true);
    byId("outside").focus();
    await tick();
    expect(draft.active).toBe(false);
    await morph();
    expect(texts()).toEqual(["", "", ""]);
  });

  it.each([
    ["goes on", "two", true],
    ["ends", "outside", false],
  ])(
    "%s while a key press takes the focus to #%s, which is nowhere on the way",
    async (_, to, goesOn) => {
      type("one", "1");
      vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
      const relatedTarget = byId(to);
      input("one").dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget }));
      await tick();
      vi.restoreAllMocks();
      expect(draft.active).toBe(goesOn);
    },
  );

  it("goes on where a morph takes out the element that has the focus", async () => {
    const chip = document.createElement("button");
    byId("root").append(chip);
    type("one", "typed");
    chip.focus();
    await tick();
    reportRemovals();
    await morph({ one: "7" });
    expect(chip.isConnected).toBe(false);
    expect([draft.active, input("one").value]).toEqual([true, "typed"]);
    input("one").focus();
    input("one").blur();
    await tick();
    expect(draft.active).toBe(false);
  });

  it("goes on while the window loses the focus and the input keeps it", async () => {
    type("one", "1");
    input("one").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await tick();
    expect(draft.active).toBe(true);
  });

  it("goes on in a shadow root while the focus is in the component", async () => {
    draft.disconnect();
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    document.body.append(host);
    shadowRoot.append(byId("root"));
    const field = shadowRoot.querySelector("input") as HTMLInputElement;
    draft = new TextDraft(() => [field]);
    draft.observe(field.parentElement as HTMLElement);
    field.focus();
    draft.begin(field);
    field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await tick();
    expect(draft.active).toBe(true);
    field.blur();
    await tick();
    expect(draft.active).toBe(false);
  });

  it("ends as the focus goes nowhere", async () => {
    type("one", "1");
    input("one").blur();
    await tick();
    expect(draft.active).toBe(false);
  });

  describe("once a script moved the component, which dropped the focus", () => {
    beforeEach(async () => {
      type("one", "1");
      const root = byId("root");
      draft.disconnect();
      const place = document.createElement("section");
      root.replaceWith(place);
      place.append(root);
      draft.observe(root);
      await tick();
      expect(document.activeElement).toBe(document.body);
      expect(draft.active).toBe(true);
    });

    it("ends as the user goes on elsewhere on the page", async () => {
      byId("outside").focus();
      await tick();
      expect(draft.active).toBe(false);
    });

    it("ends also where a dialog keeps the event to itself", async () => {
      byId("outside").addEventListener("focusin", (event) => event.stopPropagation());
      byId("outside").focus();
      await tick();
      expect(draft.active).toBe(false);
    });

    it("goes on as the focus is given back to the component", async () => {
      input("two").focus();
      await tick();
      expect(draft.active).toBe(true);
    });
  });

  describe.each(["the page", "a shadow root"])(
    "as one script moves the component in %s",
    (place) => {
      let root: HTMLElement;
      /** Moves the component, which Stimulus answers once the script is over. */
      const move = () => {
        const section = document.createElement("section");
        root.replaceWith(section);
        section.append(root);
        queueMicrotask(() => {
          draft.disconnect();
          draft.observe(root);
        });
      };
      const focus = (where: string) => {
        (where === "beside it"
          ? query<HTMLElement>("#beside", root.getRootNode() as ParentNode)
          : byId("outside")
        ).focus();
      };

      beforeEach(() => {
        root = byId("root");
        root.insertAdjacentHTML("afterend", '<button type="button" id="beside">Beside</button>');
        if (place === "a shadow root") {
          const shadow = enterShadow();
          shadow.append(query("#beside"));
        }
        const [field] = root.querySelectorAll("input");
        field?.focus();
        draft.begin(field as HTMLInputElement);
      });

      it("goes on where the focus is nowhere, or comes back to it", async () => {
        move();
        await tick();
        expect(draft.active).toBe(true);
        move();
        root.querySelector("input")?.focus();
        await tick();
        expect(draft.active).toBe(true);
      });

      it.each(["elsewhere", "beside it"])(
        "ends where the focus goes %s, ahead of the move or after it",
        async (where) => {
          const field = root.querySelector("input") as HTMLInputElement;
          for (const isAhead of [true, false]) {
            field.focus();
            draft.begin(field);
            if (isAhead) focus(where);
            move();
            if (!isAhead) focus(where);
            await tick();
            expect(draft.active, `ahead: ${isAhead}`).toBe(false);
          }
        },
      );
    },
  );

  it("goes on as the focus comes back to the component in a shadow root", async () => {
    const shadowRoot = enterShadow();
    const field = shadowRoot.querySelector("input") as HTMLInputElement;
    draft.begin(field);
    field.focus();
    await tick();
    expect(draft.active).toBe(true);
    byId("outside").focus();
    await tick();
    expect(draft.active).toBe(false);
  });

  it("ends as the form of the inputs is reset, unless the page cancels that", async () => {
    type("one", "1");
    const form = byId("form") as HTMLFormElement;
    const cancel = (event: Event) => event.preventDefault();
    form.addEventListener("reset", cancel);
    form.reset();
    (byId("next") as HTMLFormElement).reset();
    await tick();
    expect(draft.active).toBe(true);
    form.removeEventListener("reset", cancel);
    form.reset();
    await tick();
    expect(document.activeElement).toBe(input("one"));
    expect(draft.active).toBe(false);
    await morph({ one: "served" });
    expect(texts()).toEqual(["served", "", ""]);
  });

  it("ends as Turbo submits the form of the inputs, not another one", () => {
    type("one", "1");
    byId("next").dispatchEvent(new CustomEvent("turbo:submit-start", { bubbles: true }));
    expect(draft.active).toBe(true);
    byId("form").dispatchEvent(new CustomEvent("turbo:submit-start", { bubbles: true }));
    expect(draft.active).toBe(false);
    type("one", "12");
    expect(draft.active).toBe(true);
  });

  it("ends as the component takes the text in, and begins with the next one", async () => {
    type("one", "1");
    draft.settle();
    expect(draft.active).toBe(false);
    await morph({ one: "served" });
    expect(texts()).toEqual(["served", "", ""]);
    type("one", "2");
    expect(draft.active).toBe(true);
  });

  it("begins with a text the component puts in itself, as one pasted", async () => {
    input("two").focus();
    draft.begin(input("one"));
    input("one").value = "12";
    await morph({ two: "served" });
    expect(texts()).toEqual(["12", "", ""]);
    input("two").blur();
    await tick();
    expect(draft.active).toBe(false);
  });

  describe.each(["one", "two"])("a text typed into %s", (typed) => {
    const served = { one: "7", two: "8", other: "9" };
    beforeEach(() => {
      type("one", "1");
      type("two", "2");
      input(typed).focus();
    });

    it.each([
      ["the first input for another item", { one: "one-2" }],
      ["the first input without an id", { one: "" }],
      ["the last input for another item", { two: "two-2" }],
      ["the last input without an id", { two: "" }],
    ])("is the server's in every input once it renders %s", async (_, ids) => {
      await morph(served, ids);
      expect(draft.active).toBe(false);
      expect(texts()).toEqual(["7", "8", "9"]);
      expect(input("one").getAttribute("value")).toBe("7");
    });

    it("is gone from every input where the server renders none", async () => {
      await morph({}, { two: "" });
      expect(texts()).toEqual(["", "", ""]);
      expect(input("one").defaultValue).toBe("");
    });

    it.each([
      ["fewer inputs", "", ["7", "9"]],
      [
        "more inputs",
        '<input id="two" value="8"><input name="more" value="6">',
        ["7", "8", "6", "9"],
      ],
    ])("is the server's in every input once it renders %s", async (_, second, shown) => {
      await render(page(served).replace(/<input id="two"[^>]*>/, second));
      expect(draft.active).toBe(false);
      expect([...document.querySelectorAll("input")].map(({ value }) => value)).toEqual(shown);
    });

    it("is the server's in every input once the morph makes an input of another element", async () => {
      input("other").before(Object.assign(document.createElement("input"), { type: "hidden" }));
      const joining = query<HTMLInputElement>('[type="hidden"]');
      await render(
        page(served).replace(/<input[^>]*name="other"/, '<input name="more" value="6">$&'),
      );
      expect(input("more")).toBe(joining);
      expect(draft.active).toBe(false);
      expect([...texts(), input("more").value]).toEqual(["7", "8", "9", "6"]);
    });

    it("stays where the server renders an input in a wrapper of its own", async () => {
      await render(page(served).replace(/<input id="two"[^>]*>/, (each) => `<b>${each}</b>`));
      expect(draft.active).toBe(true);
      expect(texts()).toEqual(["1", "2", "9"]);
    });
  });

  it("lets a reset bring back what the server rendered last", async () => {
    type("one", "1");
    await morph({ one: "7", two: "8", other: "9" });
    expect(texts()).toEqual(["1", "", "9"]);
    (byId("form") as HTMLFormElement).reset();
    expect(texts()).toEqual(["7", "8", "9"]);
  });

  it("leaves the caret where it is in a text it keeps", async () => {
    type("one", "typed");
    input("one").setSelectionRange(2, 2);
    const write = vi.spyOn(input("one"), "value", "set");
    await morph({ one: "7" });
    expect(input("one").defaultValue).toBe("7");
    expect(write).not.toHaveBeenCalled();
  });

  it("ends in an input that leaves the page with its wrapper", async () => {
    const wrapped = (id: string) =>
      page({ one: "7", two: "8" }, { two: `two-${id}` }).replace(
        /<input id="two-[^>]*>/,
        (each) => `<span id="${id}">${each}</span>`,
      );
    await render(wrapped("a"));
    type("one", "1");
    type("two", "2");
    await render(wrapped("b"));
    expect(draft.active).toBe(false);
    expect(texts()).toEqual(["7", "8", ""]);
  });

  it("leaves a text alone in an input the page keeps from the morph", async () => {
    type("one", "1");
    input("one").addEventListener("turbo:before-morph-element", (event) => event.preventDefault());
    await morph({ one: "7", two: "8" }, { two: "" });
    expect(texts()).toEqual(["1", "8", ""]);
  });

  it("asks for the inputs as often for many elements of a morph as for one, and never without a draft", async () => {
    const counts: number[] = [];
    for (const extra of ["", "<i></i>".repeat(20)]) {
      const html = page().replace("</div>", `${extra}</div>`);
      await render(html);
      type("one", "1");
      let reads = 0;
      const before = draft;
      before.disconnect();
      draft = new TextDraft(() => {
        reads += 1;
        return inputs();
      });
      draft.observe(byId("root"));
      type("one", "1");
      reads = 0;
      await render(html);
      counts.push(reads);
      draft.settle();
      reads = 0;
      await render(html);
      expect(reads).toBe(0);
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
  });

  it("does not go on in an input that takes the place of the typed one", () => {
    type("one", "1");
    names = ["two"];
    expect(draft.active).toBe(false);
  });

  it("hears nothing once disconnected", async () => {
    type("one", "1");
    draft.disconnect();
    await tick();
    expect(draft.active).toBe(false);
    type("one", "2");
    expect(draft.active).toBe(false);
    draft.begin(input("one"));
    byId("outside").focus();
    (byId("form") as HTMLFormElement).reset();
    await tick();
    expect(draft.active).toBe(true);
    draft.settle();
    await morph();
    expect(texts()).toEqual(["", "", ""]);
  });
});
