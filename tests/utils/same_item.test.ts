import { describe, expect, it } from "vitest";
import { ensureId } from "../../src/utils/aria_ids";
import { isOtherItem, isSameItem } from "../../src/utils/same_item";

/** Which two elements {@link isSameItem} takes for one item, and {@link isOtherItem} for two. */
describe("the item an element stands for", () => {
  const element = (attributes: string): Element => {
    const template = document.createElement("template");
    template.innerHTML = `<p ${attributes}></p>`;
    return template.content.firstElementChild as Element;
  };

  it.each([
    ["the same id", 'id="a"', 'id="a"', "same"],
    ["the same data-value", 'data-value="1"', 'data-value="1"', "same"],
    ["both the same", 'id="a" data-value="1"', 'id="a" data-value="1"', "same"],
    ["another id", 'id="a"', 'id="b"', "other"],
    ["another data-value", 'data-value="1"', 'data-value="2"', "other"],
    ["neither", "", "", "untold"],
    ["only empty ones", 'id="" data-value=""', 'id="" data-value=""', "untold"],
    [
      "another id beside the same data-value",
      'id="a" data-value="1"',
      'id="b" data-value="1"',
      "other",
    ],
    [
      "another data-value beside the same id",
      'id="a" data-value="1"',
      'id="a" data-value="2"',
      "other",
    ],
    ["an id only before", 'id="a" data-value="1"', 'data-value="1"', "untold"],
    ["an id only after", 'data-value="1"', 'id="a" data-value="1"', "untold"],
    ["a data-value only before", 'id="a" data-value="1"', 'id="a"', "untold"],
    ["a data-value only after", 'id="a"', 'id="a" data-value="1"', "untold"],
    ["nothing before", "", 'id="a" data-value="1"', "untold"],
    ["nothing after", 'id="a" data-value="1"', "", "untold"],
    ["empty ones before", 'id="" data-value=""', 'id="a" data-value="1"', "untold"],
    ["empty ones after", 'id="a" data-value="1"', 'id="" data-value=""', "untold"],
  ])("is told by %s", (_, before, after, expected) => {
    expect(isSameItem(element(before), element(after))).toBe(expected === "same");
    expect(isOtherItem(element(before), element(after))).toBe(expected === "other");
  });

  it("is not told by an id a component generated", () => {
    const [unnamed, valued] = [element(""), element('data-value="1"')];
    ensureId(unnamed);
    ensureId(valued);

    expect(isSameItem(unnamed, element(""))).toBe(false);
    expect(isSameItem(valued, element('data-value="1"'))).toBe(true);
    expect(isSameItem(element('data-value="1"'), valued)).toBe(true);
    expect(isSameItem(valued, element('data-value="2"'))).toBe(false);
    expect(isSameItem(valued, element('data-value="1" id="mine"'))).toBe(true);
  });

  it("is told by the id the page wrote over a generated one", () => {
    const named = element('data-value="1"');
    ensureId(named);
    named.id = "mine";

    expect(isSameItem(named, element('data-value="1"'))).toBe(false);
  });
});
