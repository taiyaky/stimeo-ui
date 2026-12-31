// @ts-expect-error Turbo publishes no type declarations; the shape it is used at is stated below.
import * as untypedTurbo from "@hotwired/turbo";
import { beforeEach, describe, expect, it } from "vitest";
import { removeDismissed } from "../../src/utils/dismissed_items";
import { rememberedAt } from "../helpers/dismissed_items";
import { separateCopy } from "../helpers/separate_copy";
import { morphElement } from "../helpers/turbo_morph";

/** The parts of Turbo's untyped ESM build that render what `morphElement` does not. */
const turbo = untypedTurbo as {
  /** Morphs the children alone, as `<turbo-stream action="update" method="morph">` does. */
  morphChildren(currentElement: Element, newElement: Element): void;
  /** Reloads a frame as `refresh="morph"` does: its own children, after an event on the frame. */
  morphTurboFrameElements(currentFrame: Element, newFrame: Element): void;
};

const notice = (key: string, words = "Saved") => `<p ${key}><b>${words}</b></p>`;

/** Unit tests for the dismissed items a Turbo morph leaves out of the page. */
describe("removeDismissed", () => {
  let list: Element;

  const element = (html: string): Element => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    return holder.firstElementChild as Element;
  };
  const listOf = (...items: string[]) => `<div id="list">${items.join("")}</div>`;
  const shown = () => Array.from(list.children, (item) => item.textContent);
  const morph = (...items: string[]) => morphElement(list, element(listOf(...items)));
  const child = (index = 0) => list.children[index] as Element;

  beforeEach(() => {
    document.body.innerHTML = listOf(notice('id="a"', "A"), notice('id="b"', "B"));
    list = document.body.firstElementChild as Element;
  });

  it("removes the item and leaves the others", () => {
    removeDismissed(child());

    expect(shown()).toEqual(["B"]);
  });

  it("removes an item that has no parent without a complaint", () => {
    expect(() => removeDismissed(element(notice('id="a"')))).not.toThrow();
  });

  it("remembers no item that nothing could tell from the next one", () => {
    list.innerHTML = notice("", "A") + notice('id=""', "B") + notice('id="c"', "C");

    for (let left = 3; left > 1; left--) removeDismissed(child());
    expect(shown()).toEqual(["C"]);
    expect(rememberedAt(list)).toBe(0);

    removeDismissed(child());
    expect(rememberedAt(list)).toBe(1);
  });

  it.each(["id", "data-value"])("keeps an item with the same %s out of every morph", (key) => {
    list.innerHTML = notice(`${key}="a"`, "A") + notice(`${key}="b"`, "B");
    removeDismissed(child());

    for (let time = 0; time < 3; time++) {
      morph(notice(`${key}="a"`, "A"), notice(`${key}="b"`, "B"));
      expect(shown()).toEqual(["B"]);
    }
  });

  it("changes nothing on the page while it keeps the item out", async () => {
    removeDismissed(child());
    const seen: MutationRecord[] = [];
    const observer = new MutationObserver((records) => void seen.push(...records));
    observer.observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });

    morph(notice('id="a"', "A"), notice('id="b"', "B"));

    expect([...seen, ...observer.takeRecords()]).toEqual([]);
    observer.disconnect();
  });

  it("keeps out every item dismissed from the same place", () => {
    list.insertAdjacentHTML("beforeend", notice('id="c"', "C"));
    removeDismissed(child());
    removeDismissed(child());

    morph(notice('id="a"', "A"), notice('id="b"', "B"), notice('id="c"', "C"));

    expect(shown()).toEqual(["C"]);
  });

  it("finds the item where the server renders it at another place among its siblings", () => {
    removeDismissed(child());

    morph(notice('id="b"', "B"), notice('id="c"', "C"), notice('id="a"', "A"));

    expect(shown()).toEqual(["B", "C"]);
  });

  it("shows an item of the same id with other words", () => {
    removeDismissed(child());

    morph(notice('id="a"', "Not saved"), notice('id="b"', "B"));

    expect(shown()).toEqual(["Not saved", "B"]);
  });

  it("reads the words alone, whatever the white space and the attributes", () => {
    list.innerHTML = '<p id="a">Draft <b>saved</b></p>';
    removeDismissed(child());

    morph('<p id="a" class="new">\n  Draft\n  <b data-nonce="2">saved</b>\n</p>');

    expect(shown()).toEqual([]);
  });

  it("shows an item again that nothing identifies", () => {
    list.innerHTML = notice("", "A");
    removeDismissed(child());

    morph(notice("", "A"));

    expect(shown()).toEqual(["A"]);
  });

  it("forgets the item once the server renders the place without it", () => {
    removeDismissed(child());
    morph(notice('id="b"', "B"));

    morph(notice('id="a"', "A"), notice('id="b"', "B"));

    expect(shown()).toEqual(["A", "B"]);
  });

  it("remembers the item while the page cancels the morph of the place", () => {
    removeDismissed(child());
    list.addEventListener("turbo:before-morph-element", (event) => event.preventDefault(), {
      once: true,
    });
    morph(notice('id="b"', "B"));

    morph(notice('id="a"', "A"), notice('id="b"', "B"));

    expect(shown()).toEqual(["B"]);
  });

  it("leaves alone an item that is on the page again, and forgets it", () => {
    removeDismissed(child());
    list.insertAdjacentHTML("beforeend", notice('id="a"', "A"));

    morph(notice('id="a"', "A"), notice('id="b"', "B"));
    expect(shown()).toEqual(["A", "B"]);

    child().remove();
    morph(notice('id="a"', "A"), notice('id="b"', "B"));
    expect(shown()).toEqual(["A", "B"]);
  });

  it("shows the item in another element than the one it was dismissed from", () => {
    document.body.insertAdjacentHTML("beforeend", '<div id="other"></div>');
    const other = document.body.lastElementChild as Element;
    removeDismissed(child());

    morphElement(other, element(`<div id="other">${notice('id="a"', "A")}</div>`));

    expect(other.textContent).toBe("A");
  });

  it("shows the item in a copy of the page, as one restored from Turbo's cache is", () => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    removeDismissed(child());
    document.documentElement.replaceChild(copy, document.body);
    list = copy.firstElementChild as Element;

    morph(notice('id="a"', "A"), notice('id="b"', "B"));

    expect(shown()).toEqual(["A", "B"]);
  });

  it("keeps the item out where the morph starts above the place", () => {
    removeDismissed(child());
    const page = document.createElement("body");
    page.innerHTML = listOf(notice('id="a"', "A"), notice('id="b"', "B"));

    morphElement(document.body, page);

    expect(document.body.firstElementChild).toBe(list);
    expect(shown()).toEqual(["B"]);
  });

  it("shows the item where a morph reports the place only once it has rendered it", () => {
    removeDismissed(child());
    const rendered = element(listOf(notice('id="a"', "A"), notice('id="b"', "B")));
    list.innerHTML = rendered.innerHTML;
    list.dispatchEvent(
      new CustomEvent("turbo:morph-element", { bubbles: true, detail: { newElement: rendered } }),
    );

    expect(shown()).toEqual(["A", "B"]);
  });

  describe("once a form was sent", () => {
    /** Reports the end of a submission, as Turbo does ahead of rendering the answer. */
    const send = (detail?: { readonly formSubmission: { readonly isSafe: boolean } }) => {
      document.body.insertAdjacentHTML("beforeend", "<form></form>");
      const form = document.body.lastElementChild as Element;
      form.dispatchEvent(new CustomEvent("turbo:submit-end", { bubbles: true, detail }));
    };
    const page = [notice('id="a"', "A"), notice('id="b"', "B")];

    it.each([
      ["with a method that changes something", { formSubmission: { isSafe: false } }],
      ["in a way that does not say", undefined],
    ])("shows the same words again when it was sent %s", (_, detail) => {
      removeDismissed(child());
      send(detail);

      morph(...page);

      expect(shown()).toEqual(["A", "B"]);
    });

    it("keeps the item out when it was sent with GET", () => {
      removeDismissed(child());
      send({ formSubmission: { isSafe: true } });

      morph(...page);

      expect(shown()).toEqual(["B"]);
    });

    it("keeps an item out that was dismissed after it, whichever copy removed it", async () => {
      const copy = await separateCopy(() => import("../../src/utils/dismissed_items"));
      removeDismissed(child());
      send();
      morph(...page);
      copy.removeDismissed(child());

      for (let time = 0; time < 2; time++) morph(...page);

      expect(shown()).toEqual(["B"]);
    });
  });

  it("shares what was dismissed with every copy of the library on the page", async () => {
    const copy = await separateCopy(() => import("../../src/utils/dismissed_items"));
    removeDismissed(child());
    copy.removeDismissed(child());

    morph(notice('id="a"', "A"), notice('id="b"', "B"));

    expect(shown()).toEqual([]);
  });

  describe("in a turbo-frame", () => {
    const frameOf = (...items: string[]) => element(`<div id="frame">${items.join("")}</div>`);
    const reload = (...items: string[]) => {
      turbo.morphTurboFrameElements(list, frameOf(...items));
      rendered();
    };
    /** Turbo reports a frame once it rendered it, whichever way it did. */
    const rendered = () =>
      list.dispatchEvent(new CustomEvent("turbo:frame-render", { bubbles: true }));

    beforeEach(() => {
      list.id = "frame";
      removeDismissed(child());
    });

    it("keeps the item out of a frame that reloads by morph", () => {
      for (let time = 0; time < 2; time++) {
        reload(notice('id="a"', "A"), notice('id="b"', "B"));
        expect(shown()).toEqual(["B"]);
      }
    });

    it("forgets the item once the frame reloads without it", () => {
      reload(notice('id="b"', "B"));

      reload(notice('id="a"', "A"), notice('id="b"', "B"));

      expect(shown()).toEqual(["A", "B"]);
    });

    it("forgets the item once the frame shows another page", () => {
      list.innerHTML = notice('id="b"', "B");
      rendered();

      reload(notice('id="a"', "A"), notice('id="b"', "B"));

      expect(shown()).toEqual(["A", "B"]);
    });

    it("leaves a frame alone that nothing was dismissed from", () => {
      document.body.insertAdjacentHTML("beforeend", '<div id="other"></div>');
      list = document.body.lastElementChild as Element;

      reload(notice('id="a"', "A"));

      expect(shown()).toEqual(["A"]);
    });
  });

  it("shows the item where a stream updates the content of the place alone", () => {
    removeDismissed(child());

    turbo.morphChildren(list, element(listOf(notice('id="a"', "A"), notice('id="b"', "B"))));

    expect(shown()).toEqual(["A", "B"]);
  });
});
