// @ts-expect-error Turbo publishes no type declarations; the shape it is used at is stated below.
import * as untypedTurbo from "@hotwired/turbo";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureId } from "../../src/utils/aria_ids";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { HeldTarget } from "../../src/utils/held_target";
import { isSameItem } from "../../src/utils/same_item";
import { StylePropertyLease } from "../../src/utils/style_property_lease";
import { TabindexLoan } from "../../src/utils/tabindex_loan";
import { byId, query } from "../helpers/dom";
import { leaseHost } from "../helpers/lease_host";
import { separateCopy } from "../helpers/separate_copy";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** The part of Turbo's untyped ESM build that renders what `morphElement` does not. */
const turbo = untypedTurbo as {
  /** Reloads a frame as `refresh="morph"` does: its own children, after an event on the frame. */
  morphTurboFrameElements(currentFrame: Element, newFrame: Element): void;
};

/**
 * An id the server did not render, through Turbo morphs. The morph throws an element away whose
 * id has no counterpart, so {@link ensureId} takes the id off while the morph pairs the elements,
 * and an element with a generated id stays like one without any.
 */
describe("an element with a generated id across Turbo morphs", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  const render = (html: string): HTMLElement => {
    const page = document.createElement("main");
    page.id = "page";
    page.innerHTML = html;
    return page;
  };
  const mount = (html: string): void => document.body.replaceChildren(render(html));
  const refresh = (html: string): void => morphElement(byId("page"), render(html));
  const item = (attributes = "", content = '<button type="button">Go</button>') =>
    `<section><p class="item" ${attributes}>${content}</p></section>`;
  const theItem = () => query(".item");

  it("stays with its id and the focus inside", () => {
    mount(item());
    const element = theItem();
    const id = ensureId(element, "note");
    query("button").focus();

    refresh(item());
    refresh(item("", '<button type="button">Go on</button>'));

    expect(theItem()).toBe(element);
    expect(element.id).toBe(id);
    expect(document.activeElement?.textContent).toBe("Go on");
  });

  it("stays as a child of a frame that reloads by morph", () => {
    mount(item());
    const element = theItem();
    const id = ensureId(element, "note");

    turbo.morphTurboFrameElements(query("section"), query("section", render(item("", "Done"))));

    expect(theItem()).toBe(element);
    expect([element.id, element.textContent]).toEqual([id, "Done"]);
  });

  it("stays behind the elements the morph renders, inserts and removes ahead of it", () => {
    const list = (...names: string[]) =>
      `<ul>${names.map((name) => `<li title="${name}">${name}</li>`).join("")}</ul>`;
    mount(list("a", "b", "c"));
    const elements = [...query("ul").children];
    const ids = elements.map((element) => ensureId(element));

    refresh(list("a", "x", "b", "c", "d"));
    expect([...query("ul").children].slice(0, 3)).toEqual(elements);
    expect(elements.map(({ id }) => id)).toEqual(ids);

    refresh(list("a"));
    expect([...query("ul").children]).toEqual(elements.slice(0, 1));
    expect(query("li").id).toBe(ids[0]);
  });

  it("is replaced where the id is the page's own, as Turbo does by itself", () => {
    mount(item());
    const element = theItem();
    ensureId(element, "note");
    element.id = "mine";

    refresh(item());

    expect(theItem()).not.toBe(element);
    expect(element.id).toBe("mine");
  });

  it("takes the id the server starts to render, and is that item from then on", () => {
    mount(item());
    const element = theItem();
    ensureId(element, "note");

    refresh(item('id="invoice"'));

    expect(theItem()).toBe(element);
    expect(ensureId(element, "note")).toBe("invoice");
    refresh(item('id="receipt"'));
    expect(theItem()).not.toBe(element);
  });

  it("leaves the id of the element around it to the server", () => {
    mount(item());
    ensureId(theItem(), "note");

    refresh(item().replace("<section>", '<section id="notes">'));

    expect(query("section").id).toBe("notes");
  });

  it("is found by the id in a rendering that has it, as a copy of the page does", () => {
    mount('<ul><li class="a">A</li><li class="b">B</li></ul>');
    const [a, b] = [query(".a"), query(".b")];
    const copied = (element: HTMLElement) => `<li id="${ensureId(element)}">copy</li>`;

    refresh(`<ul>${copied(b)}${copied(a)}</ul>`);

    expect([...query("ul").children]).toEqual([b, a]);
  });

  it.each(["the parent", "the element"])("has the id once the page cancels %s", async (which) => {
    mount(item());
    const element = theItem();
    const id = ensureId(element, "note");
    const cancelled = which === "the parent" ? query("section") : element;
    cancelled.addEventListener("turbo:before-morph-element", (event) => {
      if (event.target === cancelled) event.preventDefault();
    });

    refresh(item('title="new"'));
    await tick();

    expect(theItem()).toBe(element);
    expect([element.id, element.title]).toEqual([id, ""]);
  });

  it("has the id for a pass an earlier element's morph asked for, where the page cancels", async () => {
    const content =
      "<section><p>first</p></section><section class='list'><p class='item'>x</p></section>";
    mount(content);
    const element = theItem();
    const id = ensureId(element, "note");
    const list = query(".list");
    const heard: string[] = [];
    const morphed = () => queueMicrotask(() => heard.push(element.id));
    query("section").addEventListener("turbo:morph-element", morphed, { once: true });
    const cancel = (event: Event) => event.preventDefault();
    list.addEventListener("turbo:before-morph-element", cancel);

    refresh(content);
    await tick();

    expect(theItem()).toBe(element);
    expect(heard).toEqual([id]);
  });

  it.each<[string, () => EventTarget, (event: Event) => void]>([
    ["and stops the event", () => document, (event) => event.stopImmediatePropagation()],
    ["from the window", () => window, () => {}],
  ])("has the id in the end where the page cancels %s", async (_, target, act) => {
    mount(item());
    const element = theItem();
    const id = ensureId(element, "note");
    const section = query("section");
    const cancel = (event: Event) => {
      if (event.target !== section) return;
      event.preventDefault();
      act(event);
    };
    target().addEventListener("turbo:before-morph-element", cancel);

    refresh(item('title="new"'));
    await tick();
    target().removeEventListener("turbo:before-morph-element", cancel);

    expect([element.id, element.title]).toEqual([id, ""]);
  });

  it("has the id at the end of a morph that leaves the element out as permanent", () => {
    mount(item("data-turbo-permanent"));
    const element = theItem();
    const id = ensureId(element, "note");

    refresh(item("data-turbo-permanent", "Done"));

    expect(element.id).toBe(id);
    expect(element.textContent).toBe("Go");
  });

  it("follows the page's morphs once, however many ids it generates", () => {
    mount(item("", "<i></i><b></b>"));
    ensureId(query("i"));
    const listen = [document, window].map((target) => vi.spyOn(target, "addEventListener"));

    ensureId(theItem());
    ensureId(query("b"));

    for (const spy of listen) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("has the id once its parent goes away in the middle of the morph", async () => {
    mount("<section><p>first</p><p class='item'>second</p></section>");
    const element = theItem();
    const id = ensureId(element, "note");
    const section = query("section");
    section.addEventListener("turbo:before-morph-element", ({ target }) => {
      if (target !== section) section.remove();
    });

    refresh("<section><p>first</p><p class='item'>second</p></section>");
    await tick();

    expect(element.isConnected).toBe(false);
    expect(element.id).toBe(id);
  });

  it("has the id for the page's listeners from its own announcement on", () => {
    mount(item());
    const id = ensureId(theItem(), "note");
    const heard: string[] = [];
    const listen = (event: Event) => {
      const { localName } = event.target as Element;
      heard.push(`${event.type} ${localName} ${document.getElementById(id) !== null}`);
    };
    const types = [
      "turbo:before-morph-element",
      "turbo:before-morph-attribute",
      "turbo:morph-element",
    ];
    for (const type of types) document.addEventListener(type, listen);
    refresh(item("", "Done"));
    for (const type of types) document.removeEventListener(type, listen);

    expect(heard).toEqual([
      "turbo:before-morph-element main true",
      "turbo:before-morph-attribute main true",
      "turbo:before-morph-element section false",
      "turbo:before-morph-element p true",
      "turbo:before-morph-attribute p true",
      "turbo:before-morph-attribute p true",
      "turbo:before-morph-element button true",
      "turbo:morph-element p true",
      "turbo:morph-element section true",
      "turbo:morph-element main true",
    ]);
  });

  it("has the id once the page's observers hear of the morph, even of a cancelled one", async () => {
    mount(item());
    const id = ensureId(theItem(), "note");
    const heard: boolean[] = [];
    const observer = new MutationObserver(() => {
      heard.push(document.getElementById(id) !== null);
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    query("section").addEventListener("turbo:before-morph-element", (event) =>
      event.preventDefault(),
    );

    refresh(item());
    await tick();
    observer.disconnect();

    expect(heard).toEqual([true]);
  });

  it("gets the same id again, unless another element of the page has it", () => {
    mount(item());
    const element = theItem();
    const id = ensureId(element, "note");
    element.removeAttribute("id");
    expect(ensureId(element, "note")).toBe(id);

    element.removeAttribute("id");
    query("button").id = id;
    expect(ensureId(element, "note")).not.toBe(id);
  });

  it("knows an id that another file of the package generated", async () => {
    const other = await separateCopy(() => import("../../src/utils/aria_ids"));
    mount(item('data-value="1"'));
    const element = theItem();
    const id = other.ensureId(element, "note");

    expect(isSameItem(element, query(".item", render(item('data-value="1"'))))).toBe(true);
    refresh(item('data-value="1"'));

    expect(theItem()).toBe(element);
    expect(element.id).toBe(id);
  });

  it.each([true, false])("keeps what the package lent it by its data-value: %s", (isGenerated) => {
    mount(item('data-value="1" hidden style="width: 1px"'));
    const element = theItem();
    if (isGenerated) ensureId(element, "note");
    const host = leaseHost("stimeo--probe");
    const hidden = new AttributeLease("hidden", host);
    const width = new StylePropertyLease("width", host);
    const stop = new TabindexLoan("-1", "stimeo--probe", { acrossMorphs: host });
    hidden.write(element, null);
    width.write(element, "5px");
    stop.lend(element);
    element.focus();
    const lent = () => [element.hidden, element.style.width, element.getAttribute("tabindex")];

    refresh(item('data-value="1" hidden style="width: 1px"'));

    expect(lent()).toEqual([false, "5px", "-1"]);
    expect(document.activeElement).toBe(element);

    refresh(item('data-value="2" hidden style="width: 1px"'));
    expect(theItem()).toBe(element);
    expect(lent().slice(0, 2)).toEqual([true, "1px"]);
    expect(hidden.isOther(element)).toBe(true);
  });

  it("is the item of its data-value for the one that takes its place", () => {
    mount(item('data-value="1"'));
    const targets = () => [...document.querySelectorAll<HTMLElement>(".item")];
    const held = new HeldTarget(
      { scope: { containsElement: (element: Element) => document.contains(element) } },
      "item",
      targets,
      () => {},
    );
    held.take();
    ensureId(theItem(), "note");
    const replace = (value: string) => {
      const former = theItem();
      former.replaceWith(query(".item", render(item(`data-value="${value}"`))));
      held.take();
      held.depart(former);
    };

    replace("1");
    expect(held.isOther).toBe(false);
    replace("2");
    expect(held.isOther).toBe(true);
  });
});
