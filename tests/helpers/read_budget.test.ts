import { describe, expect, it } from "vitest";
import { withReadBudget } from "./read_budget";

/**
 * Pins both sides of the budget the parser suite relies on: a scan that moves forward
 * reads the counted text as it would the string, and one that stops advancing is ended
 * by its own reads — by index, by `length` or through a method alike.
 */
describe("withReadBudget", () => {
  it("reads as the string it was given", () => {
    const text = withReadBudget("<a>é</a>");
    expect(text.length).toBe(8);
    expect(text[1]).toBe("a");
    expect(text[8]).toBeUndefined();
    expect(text.indexOf(">", 3)).toBe(7);
    expect(text.startsWith("</", 4)).toBe(true);
    expect(text.slice(4)).toBe("</a>");
    expect(text.toUpperCase()).toBe("<A>É</A>");
    expect(/é/.exec(text)?.index).toBe(3);
  });

  it("lets a scan make every read its length allows, and not one more", () => {
    const text = withReadBudget("ab", 2);
    for (let read = 0; read < 6; read += 1) expect(text[0]).toBe("a");
    expect(() => text[0]).toThrow("the scan read its 2 characters more than 6 times");
  });

  it("gives an empty text reads of its own", () => {
    const text = withReadBudget("", 1);
    expect(text.length).toBe(0);
    expect(() => text.length).toThrow("the scan read its 0 characters more than 1 times");
  });

  it.each<[string, (text: string) => unknown]>([
    ["an index", (text) => text[0]],
    ["length", (text) => text.length],
    ["a method", (text) => text.startsWith("<!--", 0)],
  ])("ends a loop that keeps reading by %s", (_, read) => {
    const text = withReadBudget("<!DOCTYPE html <b");
    const spin = (): void => {
      for (let turn = 0; turn < 10_000; turn += 1) read(text);
    };
    expect(spin).toThrow("the scan read its 17 characters more than 1800 times");
  });
});
