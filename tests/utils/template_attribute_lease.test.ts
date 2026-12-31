import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { TemplateAttributeLease } from "../../src/utils/template_attribute_lease";
import { leaseHost } from "../helpers/lease_host";
import { morphAttributes, morphElement } from "../helpers/turbo_morph";

/** Template intent survives release, cache copies and temporary covering leases. */
describe("TemplateAttributeLease", () => {
  let element: HTMLElement;
  let lease: TemplateAttributeLease;
  const record = "data-stimeo--reading-aria-valuetext-template";

  beforeEach(() => {
    element = document.createElement("div");
    document.body.append(element);
    element.setAttribute("aria-valuetext", "Author");
    lease = new TemplateAttributeLease("aria-valuetext", leaseHost("stimeo--reading"));
  });

  afterEach(() => {
    lease.release(element);
    document.body.innerHTML = "";
  });

  it("leaves no intent or mutation for an empty source until a template is set", () => {
    const observer = new MutationObserver(() => {});
    observer.observe(element, { attributes: true });

    lease.render(element, "", null);

    expect(element.getAttribute("aria-valuetext")).toBe("Author");
    expect(element.hasAttribute(record)).toBe(false);
    expect(observer.takeRecords()).toHaveLength(0);
    lease.render(element, "{value}", "40");
    expect(element.getAttribute("aria-valuetext")).toBe("40");
    expect(observer.takeRecords().some((mutation) => mutation.attributeName === record)).toBe(true);
    observer.disconnect();
  });

  it("suspends a template without forgetting its source", () => {
    lease.render(element, "{value}", "40");
    lease.render(element, "{value}", null);
    expect(element.getAttribute("aria-valuetext")).toBe("Author");
    lease.render(element, "{value}", "60");
    expect(element.getAttribute("aria-valuetext")).toBe("60");
  });

  it("resumes a released template on a copy of its authored baseline", () => {
    lease.render(element, "{value}", "40");
    lease.release(element);
    const copy = element.cloneNode(true) as HTMLElement;
    const restored = new TemplateAttributeLease("aria-valuetext", leaseHost("stimeo--reading"));
    restored.render(copy, "{value}", "60");
    expect(copy.getAttribute("aria-valuetext")).toBe("60");
    restored.release(copy);
    expect(copy.getAttribute("aria-valuetext")).toBe("Author");
  });

  it("continues an active template on a copy and restores its authored baseline", () => {
    lease.render(element, "{value}", "40");
    const copy = element.cloneNode(true) as HTMLElement;
    const restored = new TemplateAttributeLease("aria-valuetext", leaseHost("stimeo--reading"));

    restored.render(copy, "{value}", "60");
    expect(copy.getAttribute("aria-valuetext")).toBe("60");
    restored.release(copy);
    expect(copy.getAttribute("aria-valuetext")).toBe("Author");
  });

  it("continues copied template intent when the attribute ownership record was dropped", () => {
    lease.render(element, "{value}", "40");
    const copy = element.cloneNode(true) as HTMLElement;
    copy.removeAttribute("data-stimeo--reading-aria-valuetext-lease");
    const restored = new TemplateAttributeLease("aria-valuetext", leaseHost("stimeo--reading"));

    restored.render(copy, "{value}", "60");

    expect(copy.getAttribute("aria-valuetext")).toBe("60");
    restored.release(copy);
  });

  it("returns a restored ownership record when no template intent remains", () => {
    const writer = new AttributeLease("aria-valuetext", leaseHost("stimeo--reading"), {
      base: true,
    });
    writer.write(element, "40");
    const copy = element.cloneNode(true) as HTMLElement;
    lease.render(copy, "", null);
    expect(copy.getAttribute("aria-valuetext")).toBe("Author");
    expect(copy.hasAttribute("data-stimeo--reading-aria-valuetext-lease")).toBe(false);
    writer.returnAll();
  });

  it("yields to a change made while released", () => {
    lease.render(element, "{value}", "40");
    lease.release(element);
    element.setAttribute("aria-valuetext", "Page");
    lease.render(element, "{value}", "60");
    expect(element.getAttribute("aria-valuetext")).toBe("Page");
    lease.render(element, "Value {value}", "Value 60");
    expect(element.getAttribute("aria-valuetext")).toBe("Value 60");
    lease.release(element);
    expect(element.getAttribute("aria-valuetext")).toBe("Page");
  });

  it("detects an author's edit at release even without a render", () => {
    lease.render(element, "{value}", "40");
    element.removeAttribute("aria-valuetext");
    lease.release(element);
    const copy = element.cloneNode(true) as HTMLElement;
    const restored = new TemplateAttributeLease("aria-valuetext", leaseHost("stimeo--reading"));
    restored.render(copy, "{value}", "60");
    expect(copy.hasAttribute("aria-valuetext")).toBe(false);
  });

  it("keeps its authored baseline when released beneath a temporary cover", () => {
    lease.render(element, "{value}", "40");
    const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
    cover.write(element, "Cover");
    lease.release(element);
    expect(element.getAttribute("aria-valuetext")).toBe("Cover");
    cover.returnAll();
    expect(element.getAttribute("aria-valuetext")).toBe("Author");
    lease.render(element, "{value}", "60");
    expect(element.getAttribute("aria-valuetext")).toBe("60");
  });

  it("can resume beneath a cover that was acquired while released", () => {
    lease.render(element, "{value}", "40");
    lease.release(element);
    const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
    cover.write(element, "Cover");
    lease.render(element, "{value}", "60");
    expect(element.getAttribute("aria-valuetext")).toBe("Cover");
    cover.returnAll();
    expect(element.getAttribute("aria-valuetext")).toBe("60");
  });

  it("does not mistake an author's change over a cover for a continued lease", () => {
    lease.render(element, "{value}", "40");
    const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
    cover.write(element, "Cover");
    element.setAttribute("aria-valuetext", "Page");
    lease.render(element, "{value}", "60");
    cover.returnAll();
    expect(element.getAttribute("aria-valuetext")).toBe("Page");
  });

  it("ends yielded ownership before another base writer takes the authored value", () => {
    lease.render(element, "{value}", "40");
    element.setAttribute("aria-valuetext", "Page");
    lease.render(element, "{value}", "60");
    const next = new AttributeLease("aria-valuetext", leaseHost("stimeo--next"), { base: true });
    next.write(element, "Next");
    expect(element.getAttribute("aria-valuetext")).toBe("Next");
    next.returnAll();
    expect(element.getAttribute("aria-valuetext")).toBe("Page");
  });

  it("reacquires the author's new baseline over a stale covering hold", () => {
    lease.render(element, "{value}", "40");
    const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
    cover.write(element, "Cover");
    element.setAttribute("aria-valuetext", "Page");
    lease.render(element, "Value {value}", "Value 60");
    expect(element.getAttribute("aria-valuetext")).toBe("Value 60");
    lease.release(element);
    expect(element.getAttribute("aria-valuetext")).toBe("Page");
    cover.returnAll();
    expect(element.getAttribute("aria-valuetext")).toBe("Page");
  });

  it.each([
    "",
    "true",
    "[]",
    '[1,"40",false]',
    '["{value}",40,false]',
    '["{value}",null,1]',
    '["{value}",null,false,0]',
  ])("ignores an unreadable intent record %j", (malformed) => {
    element.setAttribute(record, malformed);
    lease.render(element, "{value}", "40");
    expect(element.getAttribute("aria-valuetext")).toBe("40");
    lease.release(element);
    expect(element.getAttribute("aria-valuetext")).toBe("Author");
  });

  it("records an identical authored value without claiming to distinguish identical author writes", () => {
    lease.render(element, "{value}", "Author");
    const copy = element.cloneNode(true) as HTMLElement;
    const restored = new TemplateAttributeLease("aria-valuetext", leaseHost("stimeo--reading"));
    restored.render(copy, "{value}", "60");
    restored.release(copy);
    expect(copy.getAttribute("aria-valuetext")).toBe("Author");
  });

  describe("through a Turbo morph", () => {
    const text = () => element.getAttribute("aria-valuetext");

    it("renders on when the server sends the author's value again", () => {
      lease.render(element, "{value}", "40");
      morphAttributes(element, { "aria-valuetext": "Author" });

      lease.render(element, "{value}", "60");
      expect(text()).toBe("60");
      lease.release(element);

      expect(text()).toBe("Author");
    });

    it.each(["Server", null])("yields to %j, a new value the server sends", (sent) => {
      lease.render(element, "{value}", "40");
      morphAttributes(element, { "aria-valuetext": sent });

      lease.render(element, "{value}", "60");
      expect(text()).toBe(sent);
      lease.render(element, "{value}", "70");
      expect(text()).toBe(sent);
      lease.release(element);

      expect(text()).toBe(sent);
    });

    it("yields to a new value the server sends though a temporary cover shows its own again", () => {
      const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
      lease.render(element, "{value}", "40");
      cover.write(element, "Wait");
      morphAttributes(element, { "aria-valuetext": "Server" });
      cover.write(element, "Wait");

      lease.render(element, "{value}", "60");
      expect(text()).toBe("Wait");
      cover.return(element);

      expect(text()).toBe("Server");
    });

    it("renders on over the text it wrote last, sent by the server, and leaves that text", () => {
      lease.render(element, "{value}", "40");
      morphAttributes(element, { "aria-valuetext": "40" });

      lease.render(element, "{value}", "60");
      lease.render(element, "{value}", "70");
      expect(text()).toBe("70");
      lease.release(element);

      expect(text()).toBe("40");
    });

    it("yields to a value the server sends while released, though it was the author's before its own text", () => {
      lease.render(element, "{value}", "40");
      morphAttributes(element, { "aria-valuetext": "40" });
      lease.render(element, "{value}", null);
      morphAttributes(element, { "aria-valuetext": "Author" });

      lease.render(element, "{value}", "60");

      expect(text()).toBe("Author");
    });

    it("renders on beneath a cover after a morph to a copy that shows the cover's earlier value", () => {
      const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
      lease.render(element, "{value}", null);
      cover.write(element, "Wait 1");
      const copy = element.cloneNode(true) as HTMLElement;
      cover.write(element, "Wait 2");
      morphElement(element, copy);

      lease.render(element, "{value}", "60");
      cover.write(element, "Wait 2");
      cover.return(element);
      expect(text()).toBe("60");
      lease.release(element);

      expect(text()).toBe("Author");
    });

    it("renders on after a morph to a copy that shows a text it wrote before", () => {
      lease.render(element, "{value}", "40");
      const copy = element.cloneNode(true) as HTMLElement;
      lease.render(element, "{value}", "60");
      morphElement(element, copy);
      expect(text()).toBe("40");

      lease.render(element, "{value}", "70");
      expect(text()).toBe("70");
      lease.release(element);

      expect(text()).toBe("Author");
    });

    it("renders on after a morph to a copy that shows the value of a cover that has left", () => {
      const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
      lease.render(element, "{value}", "40");
      cover.write(element, "Wait");
      const copy = element.cloneNode(true) as HTMLElement;
      cover.return(element);
      morphElement(element, copy);
      expect(text()).toBe("Wait");

      lease.render(element, "{value}", "60");
      expect(text()).toBe("60");
      lease.release(element);

      expect(text()).toBe("Author");
    });

    it("yields to a value the page wrote before the copy was taken", () => {
      lease.render(element, "{value}", "40");
      element.setAttribute("aria-valuetext", "Page");
      const copy = element.cloneNode(true) as HTMLElement;
      element.setAttribute("aria-valuetext", "40");
      morphElement(element, copy);

      lease.render(element, "{value}", "60");

      expect(text()).toBe("Page");
    });

    it("gives the author's value back when it is released from a text it wrote before", () => {
      lease.render(element, "{value}", "40");
      const copy = element.cloneNode(true) as HTMLElement;
      lease.render(element, "{value}", "60");
      morphElement(element, copy);

      lease.release(element);
      expect(text()).toBe("Author");
      lease.render(element, "{value}", "70");

      expect(text()).toBe("70");
    });

    it.each([
      ["Author", "60"],
      ["Server", "Server"],
    ])("decides on %j, sent while its value was released, beneath a cover", (sent, shown) => {
      const cover = new AttributeLease("aria-valuetext", leaseHost("stimeo--cover"));
      lease.render(element, "{value}", "40");
      lease.render(element, "{value}", null);
      cover.write(element, "Wait");
      morphAttributes(element, { "aria-valuetext": sent });
      cover.write(element, "Wait");

      lease.render(element, "{value}", "60");
      cover.return(element);

      expect(text()).toBe(shown);
    });

    it("starts a new template over the value the server sent", () => {
      lease.render(element, "{value}", "40");
      morphAttributes(element, { "aria-valuetext": "Server" });

      lease.render(element, "{value}%", "40%");
      expect(text()).toBe("40%");
      lease.release(element);

      expect(text()).toBe("Server");
    });
  });
});
