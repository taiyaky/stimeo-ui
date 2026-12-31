import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HeldTarget } from "../../src/utils/held_target";
import { ShownItem } from "../../src/utils/shown_item";
import { byId, query } from "../helpers/dom";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

describe("ShownItem", () => {
  const heard: string[] = [];
  let change: ShownItem;
  let surfaces: HeldTarget;
  const surface = (words: string, key = "") => `<p class="surface" ${key}>${words}</p>`;
  const page = (words: string, key = "") => {
    const root = document.createElement("div");
    root.id = "page";
    root.innerHTML = `<div id="host">${surface(words, key)}</div>`;
    return root;
  };
  const morph = (words: string) => morphElement(byId("page"), page(words));
  const shown = () => query(".surface");
  const create = (words: string, key = "") => {
    const holder = document.createElement("div");
    holder.innerHTML = surface(words, key);
    return holder.firstElementChild as HTMLElement;
  };
  /** Puts another element in the place of the surface, and reports it as Stimulus does. */
  const replace = (...next: Parameters<typeof create>) => {
    const former = shown();
    former.replaceWith(create(...next));
    surfaces.depart(former);
  };
  const start = (words = "A", key = "") => connect(page(words, key));
  const connect = (root: Element) => {
    document.body.replaceChildren(root);
    surfaces = new HeldTarget(
      { scope: { containsElement: (element) => byId("host").contains(element) } },
      "surface",
      () => [...byId("host").querySelectorAll<HTMLElement>(".surface")],
    );
    change = new ShownItem(surfaces, (isReplaced) => {
      heard.push(isReplaced ? "replaced" : "changed");
    });
    change.connect();
    change.observe(byId("host"));
  };

  beforeEach(() => {
    heard.length = 0;
    start();
  });
  afterEach(() => {
    change.disconnect();
    document.body.innerHTML = "";
  });

  it("tells a reading that differs after a morph, once", async () => {
    morph("B");
    expect(change.pending).toBe(true);
    expect(heard).toEqual([]);
    await tick();

    expect(change.pending).toBe(false);
    expect(heard).toEqual(["changed"]);
    morph("B");
    await tick();
    expect(heard).toEqual(["changed"]);
  });

  it("says nothing where the reading is the same", async () => {
    morph("A");
    expect(change.pending).toBe(true);
    await tick();

    expect(change.pending).toBe(false);
    expect(heard).toEqual([]);
  });

  it("compares with what stood ahead of the first of several morphs", async () => {
    morph("B");
    morph("C");
    await tick();
    morph("D");
    morph("C");
    await tick();

    expect(heard).toEqual(["changed"]);
  });

  it("waits for what a pass after the morph writes, and one that pass queues", async () => {
    document.addEventListener(
      "turbo:morph-element",
      () =>
        queueMicrotask(() =>
          queueMicrotask(() => {
            shown().textContent = "A";
          }),
        ),
      { once: true },
    );

    morph("B");
    await tick();

    expect(heard).toEqual([]);
  });

  it("judges at once when it is asked to, and not again", async () => {
    morph("B");
    change.settle();
    expect(heard).toEqual(["changed"]);
    expect(change.pending).toBe(false);
    await tick();
    change.settle();

    expect(heard).toEqual(["changed"]);
  });

  it("runs what suits the same item once it is told to be the same", async () => {
    const act = () => heard.push("act");
    change.whenSame(act);
    expect(heard).toEqual(["act"]);
    morph("A");
    change.whenSame(act);
    expect(heard).toEqual(["act", "act"]);
    shown().textContent = "B";
    change.whenSame(act);
    expect(heard).toEqual(["act", "act"]);
    shown().textContent = "A";
    await tick();
    expect(heard).toEqual(["act", "act", "act"]);
    morph("B");
    change.whenSame(act);
    await tick();

    expect(heard).toEqual(["act", "act", "act", "changed"]);
    change.settle();
    morph("B");
    await tick();
    expect(heard).toEqual(["act", "act", "act", "changed"]);
  });

  it.each([
    ["stops", () => change.disconnect()],
    ["follows another element", () => change.observe(shown())],
  ])("drops what is due once it %s", async (_, stop) => {
    morph("B");
    change.whenSame(() => heard.push("act"));
    stop();
    expect(change.pending).toBe(false);
    await tick();

    expect(heard).toEqual([]);
  });

  it("hears no morph once it stopped", async () => {
    change.disconnect();
    morph("B");
    await tick();

    expect(heard).toEqual([]);
  });

  it.each([
    ["the same id, whatever it says", 'id="a"', "B", 'id="a"'],
    ["the same data-value, whatever it says", 'data-value="1"', "B", 'data-value="1"'],
    ["the same words, where nothing names it", "", "A", ""],
  ])("says nothing of a replacement with %s", async (_, before, words, after) => {
    start("A", before);

    replace(words, after);
    expect(change.take()).toBe(true);
    await tick();
    expect(change.take()).toBe(false);

    expect(heard).toEqual([]);
  });

  it.each([
    ["another id", 'id="a"', "A", 'id="b"'],
    ["another data-value", 'data-value="1"', "A", 'data-value="2"'],
    ["another data-value under the same id", 'id="a" data-value="1"', "A", 'id="a" data-value="2"'],
    ["other words, where nothing names it", "", "B", ""],
    ["a name it had not", "", "A", 'id="a"'],
  ])("tells a replacement with %s, once", async (_, before, words, after) => {
    start("A", before);

    replace(words, after);
    expect(change.take()).toBe(true);
    expect(change.pending).toBe(false);
    expect(heard).toEqual([]);
    await tick();
    expect(heard).toEqual(["replaced"]);
    expect(change.take()).toBe(false);
    await tick();

    expect(heard).toEqual(["replaced"]);
  });

  it("compares the one that comes later with the one that left", async () => {
    const former = shown();
    former.remove();
    surfaces.depart(former);
    change.take();
    await tick();
    expect(heard).toEqual([]);

    byId("host").append(create("B"));
    change.take();
    await tick();

    expect(heard).toEqual(["replaced"]);
  });

  it("compares each replacement with the one ahead of it", async () => {
    for (const words of ["B", "B", "C"]) {
      replace(words);
      change.take();
      await tick();
    }

    expect(heard).toEqual(["replaced", "replaced"]);
  });

  it("compares with the first of the ones replaced in one task", async () => {
    replace("B");
    change.take();
    replace("A");
    change.take();
    await tick();

    expect(heard).toEqual([]);
  });

  it("compares with the surface as a morph left it", async () => {
    start("A", 'id="a"');
    shown().removeAttribute("id");
    replace("A");
    change.take();
    await tick();

    expect(heard).toEqual([]);
  });

  it("reports what a morph replaces as the morph's", async () => {
    morph("A");
    replace("B");
    change.take();
    expect(change.pending).toBe(true);
    await tick();

    expect(heard).toEqual(["changed"]);
  });

  it("compares with the one the state was given to", async () => {
    byId("host").prepend(create("B"));
    change.take();
    await tick();
    expect(heard).toEqual(["replaced"]);
    surfaces.renew();

    replace("B");
    change.take();
    await tick();

    expect(heard).toEqual(["replaced"]);
  });

  it("gives the state to the next one where none is there", async () => {
    const former = shown();
    former.remove();
    surfaces.depart(former);
    change.take();
    surfaces.renew();

    byId("host").append(create("B"));
    change.take();
    await tick();

    expect(heard).toEqual([]);
  });

  it.each([
    ["the same one", "A", []],
    ["another", "B", ["changed"]],
  ])("tells whether a morph brings %s back after one that took it", async (_, words, expected) => {
    const bare = page("");
    query(".surface", bare).remove();
    for (const count of [1, 2]) {
      const former = document.querySelector<HTMLElement>(".surface");
      morphElement(byId("page"), bare.cloneNode(true) as Element);
      if (former) surfaces.depart(former);
      change.take();
      await tick();
      expect([count, heard]).toEqual([count, ["changed"]]);
    }
    heard.length = 0;

    morph(words);
    change.take();
    await tick();

    expect(heard).toEqual(expected);
  });

  it("tells that a morph brings the first one", async () => {
    change.disconnect();
    const bare = page("");
    query(".surface", bare).remove();
    connect(bare);
    morphElement(byId("page"), bare.cloneNode(true) as Element);
    await tick();
    expect(heard).toEqual([]);

    morph("A");
    change.take();
    await tick();

    expect(heard).toEqual(["changed"]);
  });

  it("tells that a morph of a part of what it follows takes the surface", async () => {
    change.observe(byId("page"));
    const former = shown();

    morphElement(byId("host"), query("#host", page("")).cloneNode() as Element);
    surfaces.depart(former);
    change.take();
    await tick();

    expect(document.querySelector(".surface")).toBeNull();
    expect(heard).toEqual(["changed"]);
  });

  it("tells each time that a morph of all it follows renders none, where the page took it", async () => {
    change.observe(byId("page"));
    const bare = page("");
    query(".surface", bare).remove();
    const takeAway = async () => {
      const former = shown();
      former.remove();
      surfaces.depart(former);
      change.take();
      await tick();
    };
    await takeAway();
    morphElement(byId("host"), query("#host", bare.cloneNode(true) as Element));
    await tick();
    expect(heard).toEqual([]);

    for (const expected of [["changed"], ["changed"]]) {
      morphElement(byId("page"), bare.cloneNode(true) as Element);
      await tick();
      expect(heard).toEqual(expected);
    }
    // Following anew, as a component that opens does, it knows of none that is gone.
    change.observe(byId("page"));
    morphElement(byId("page"), bare.cloneNode(true) as Element);
    await tick();
    expect(heard).toEqual(["changed", "changed"]);

    byId("host").append(create("A"));
    change.take();
    await tick();
    await takeAway();
    heard.length = 0;
    morphElement(byId("page"), bare);
    await tick();

    expect(heard).toEqual(["changed"]);
  });

  it("leaves the state with one whose attribute is only away", async () => {
    const former = shown();
    former.classList.remove("surface");
    const next = create("B");
    byId("host").append(next);
    change.take();
    former.classList.add("surface");
    next.remove();
    change.take();
    await tick();

    expect(heard).toEqual([]);
  });

  it("compares with the surface held when it connects again", async () => {
    replace("B");
    change.connect();
    await tick();

    expect(heard).toEqual(["replaced"]);
  });
});
