import { beforeEach, describe, expect, it } from "vitest";
import { query } from "./dom";
import { changedAttributes } from "./mutations";

/** The tests that expect no change at all rest on the helper seeing one. */
describe("changedAttributes", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="outer"><p id="inner" hidden></p></div><p id="other"></p>';
  });

  it("names what changes on and inside the element, as the run ends too", async () => {
    const changed = await changedAttributes(query("#outer"), () => {
      query("#outer").setAttribute("title", "a");
      query("#inner").removeAttribute("hidden");
    });
    expect(changed).toEqual(["title", "hidden"]);
  });

  it("names what changed while an asynchronous run went on", async () => {
    const changed = await changedAttributes(query("#outer"), async () => {
      query("#inner").removeAttribute("hidden");
      await new Promise((resolve) => setTimeout(resolve, 0));
      query("#outer").setAttribute("title", "a");
    });
    expect(changed).toEqual(["hidden", "title"]);
  });

  it("names an attribute that is written with the value it had", async () => {
    const changed = await changedAttributes(query("#outer"), () => {
      query("#inner").setAttribute("hidden", "");
    });
    expect(changed).toEqual(["hidden"]);
  });

  it("names nothing for a change of the content, outside the element or after the run", async () => {
    const changed = await changedAttributes(query("#outer"), () => {
      query("#inner").textContent = "text";
      query("#other").setAttribute("title", "a");
    });
    query("#outer").setAttribute("title", "a");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).toEqual([]);
  });
});
