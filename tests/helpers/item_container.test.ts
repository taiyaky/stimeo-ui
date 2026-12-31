import { afterEach, describe, expect, it } from "vitest";
import { query } from "./dom";
import { readItem } from "./item_container";

afterEach(() => {
  document.body.replaceChildren();
});

/** A snapshot retains the value the field held when it was read. */
describe("readItem", () => {
  it("captures the current value of a field outside a form on each read", () => {
    document.body.innerHTML = '<section><textarea id="note">Saved</textarea></section>';
    const note = query<HTMLTextAreaElement>("#note");
    const saved = readItem();

    note.value = "Draft";

    expect(note.textContent).toBe("Saved");
    expect(saved).toHaveProperty("values[0][1]", "Saved");
    expect(readItem()).toHaveProperty("values[0][1]", "Draft");
  });
});
