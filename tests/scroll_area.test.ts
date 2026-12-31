import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScrollAreaController } from "../src/controllers/scroll_area_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { FontEvents, withDocumentFonts as withFonts } from "./helpers/font_events";
import { FakeResizeObserver } from "./helpers/resize_observer";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

const markup = (inner = "") => `
  <div data-controller="stimeo--scroll-area"
       data-stimeo--scroll-area-orientation-value="vertical">
    <div data-stimeo--scroll-area-target="viewport" aria-label="Log output">${inner}</div>
  </div>`;

/** Installs a counted native font event source for the duration of `run`. */
const withDocumentFonts = async (run: (fonts: FontEvents) => Promise<void>): Promise<void> => {
  const fonts = new FontEvents();
  await withFonts(document, fonts, () => run(fonts));
};

/**
 * Behavioral tests for {@link ScrollAreaController}: overflow detection, the
 * conditional `tabindex`/`role` on the viewport, `data-scroll` position buckets,
 * the scroll-progress custom property, the `reach` event, and resize teardown.
 *
 * happy-dom has no layout engine, so `scrollHeight`/`clientHeight`/`scrollTop`
 * are stubbed to drive the overflow and position logic deterministically.
 */
describe("ScrollAreaController", () => {
  let application: Application;

  const start = async (html: string) => {
    document.body.innerHTML = html;
    application = Application.start();
    application.register("stimeo--scroll-area", ScrollAreaController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--scroll-area']") as HTMLElement;
  const viewport = () =>
    document.querySelector<HTMLElement>(
      "[data-stimeo--scroll-area-target='viewport']",
    ) as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    ) as ScrollAreaController | null;

  /** A detached viewport target carrying the given geometry. */
  const detachedViewport = (
    attributes: Record<string, string>,
    geometry: { scrollHeight: number; clientHeight: number; scrollTop: number },
  ) => {
    const element = document.createElement("div");
    element.setAttribute("data-stimeo--scroll-area-target", "viewport");
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    for (const [key, value] of Object.entries(geometry)) {
      Object.defineProperty(element, key, { configurable: true, value });
    }
    return element;
  };

  /** Stubs viewport geometry and notifies the controller via a viewport resize. */
  const layout = (geometry: { scrollHeight: number; clientHeight: number; scrollTop: number }) => {
    for (const [key, value] of Object.entries(geometry)) {
      Object.defineProperty(viewport(), key, { configurable: true, value });
    }
    window.dispatchEvent(new Event("resize"));
  };

  it.each(["root", "target"])(
    "keeps its state and its morph work through turbo:before-cache, from %s",
    async (origin) => {
      // Turbo also dispatches the event on a page that stays (a promoted frame
      // navigation, a popstate without Turbo state, a refresh of a cached URL).
      await start(markup());
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      expect(root().getAttribute("data-overflow")).toBe("true");
      expect(viewport().getAttribute("role")).toBe("region");
      const source = origin === "root" ? root() : viewport();
      source.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      document.dispatchEvent(new Event("turbo:before-cache"));
      expect(root().getAttribute("data-overflow")).toBe("true");
      viewport().removeAttribute("role");
      source.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await tick();
      expect(root().getAttribute("data-overflow")).toBe("true");
      expect(root().getAttribute("data-scroll")).toBe("start");
      expect(viewport().getAttribute("role")).toBe("region");
      expect(viewport().getAttribute("tabindex")).toBe("0");
    },
  );

  it("gives back the tab stop and the role a restored viewport carries once it does not overflow", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");

    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--scroll-area", ScrollAreaController),
    );

    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
    expect(
      viewport()
        .getAttributeNames()
        .filter((name) => /-(lease|loan)$/.test(name)),
    ).toEqual([]);
  });

  it("takes over the tab stop and the role a restored viewport carries while it overflows", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    application = await restoreFromCache(application, (restored) => {
      for (const [key, value] of Object.entries({
        scrollHeight: 800,
        clientHeight: 200,
        scrollTop: 0,
      })) {
        Object.defineProperty(viewport(), key, { configurable: true, value });
      }
      restored.register("stimeo--scroll-area", ScrollAreaController);
    });
    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().getAttribute("role")).toBe("region");

    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
    await tick();

    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("marks the viewport keyboard-scrollable when content overflows", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().getAttribute("role")).toBe("region");
    expect(root().getAttribute("data-scroll")).toBe("start");
  });

  it("does not add tabindex when the content fits", async () => {
    await start(markup());
    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
    expect(root().getAttribute("data-overflow")).toBe("false");
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("removes the tabindex it added once the content fits again", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");
    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
    expect(viewport().hasAttribute("tabindex")).toBe(false);
  });

  it("does not make the viewport a tab stop when it holds focusable content", async () => {
    await start(markup(`<a href="#deep">deep link</a>`));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(viewport().getAttribute("tabindex")).toBe("-1");
  });

  it("keeps a newly editable viewport in the Tab order and preserves an authored override", async () => {
    await start(markup('<button type="button">Jump</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    viewport().setAttribute("contenteditable", "");
    await tick();
    expect(viewport().hasAttribute("tabindex")).toBe(false);

    viewport().removeAttribute("contenteditable");
    await tick();
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    viewport().setAttribute("tabindex", "2");
    viewport().replaceChildren();
    await tick();
    expect(viewport().getAttribute("tabindex")).toBe("2");
    viewport().setAttribute("tabindex", "-1");
    controller()?.disconnect();
    expect(viewport().getAttribute("tabindex")).toBe("-1");
  });

  it("returns a restored negative tabindex when the viewport no longer overflows", async () => {
    await start(markup('<button type="button">Action</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--scroll-area", ScrollAreaController),
    );
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("data-stimeo--scroll-area-tabindex-loan")).toBe(false);
  });

  it("returns a restored zero tabindex when a descendant now supplies the Tab stop", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");
    application = await restoreFromCache(application, (restored) => {
      for (const [key, value] of Object.entries({
        scrollHeight: 800,
        clientHeight: 200,
        scrollTop: 0,
      })) {
        Object.defineProperty(viewport(), key, { configurable: true, value });
      }
      viewport().innerHTML = '<button type="button">Action</button>';
      restored.register("stimeo--scroll-area", ScrollAreaController);
    });
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    controller()?.disconnect();
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("data-stimeo--scroll-area-tabindex-loan")).toBe(false);
  });

  it.each([
    ["keeps", "-1", '<button type="button">Action</button>'],
    ["turns into zero", "0", "<p>Text</p>"],
  ])("%s a restored negative tabindex to match the restored content", async (_, reach, content) => {
    await start(markup('<button type="button">Action</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    application = await restoreFromCache(application, (restored) => {
      for (const [key, value] of Object.entries({
        scrollHeight: 800,
        clientHeight: 200,
        scrollTop: 0,
      })) {
        Object.defineProperty(viewport(), key, { configurable: true, value });
      }
      viewport().innerHTML = content;
      restored.register("stimeo--scroll-area", ScrollAreaController);
    });
    expect(viewport().getAttribute("tabindex")).toBe(reach);
    controller()?.disconnect();
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("data-stimeo--scroll-area-tabindex-loan")).toBe(false);
  });

  it("names the region by overflow and name alone while the Tab stop moves", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    const state = () => [viewport().getAttribute("role"), viewport().getAttribute("tabindex")];
    expect(state()).toEqual(["region", "0"]);

    viewport().innerHTML = '<button type="button">Action</button>';
    await tick();
    expect(state()).toEqual(["region", "-1"]);

    viewport().removeAttribute("aria-label");
    await tick();
    expect(state()).toEqual([null, "-1"]);

    viewport().setAttribute("aria-label", "Log output");
    await tick();
    expect(state()).toEqual(["region", "-1"]);

    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
    window.dispatchEvent(new Event("resize"));
    expect(state()).toEqual([null, null]);
  });

  it("does not rewrite the region role when only the Tab stop moves", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    const writes: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) writes.push(record.attributeName ?? "");
    });
    observer.observe(viewport(), { attributes: true });
    viewport().innerHTML = '<button type="button">Action</button>';
    await tick();
    observer.disconnect();
    expect(writes).toContain("tabindex");
    expect(writes).not.toContain("role");
  });

  it.each([
    ["a viewport of its own", markup()],
    [
      "a viewport that is the host",
      `<div data-controller="stimeo--scroll-area"
            data-stimeo--scroll-area-target="viewport" aria-label="Log output"></div>`,
    ],
  ])("measures once when it lends the role and the Tab stop, on %s", async (_name, html) => {
    await start(html);
    await tick();
    const queries = vi.spyOn(viewport(), "querySelectorAll");
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("role")).toBe("region");
    const passes = queries.mock.calls.length;
    expect(passes).toBeGreaterThan(0);
    await tick();
    expect(queries).toHaveBeenCalledTimes(passes);

    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
    expect(viewport().hasAttribute("role")).toBe(false);
    queries.mockClear();
    await tick();
    expect(queries).not.toHaveBeenCalled();
  });

  it("answers a Tab stop a descendant gains in the turn the viewport is lent one", async () => {
    await start(`
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-label="Log output"><p>Line</p></div>
      </div>
    `);
    await tick();
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");
    viewport().querySelector("p")?.setAttribute("tabindex", "0");
    await tick();
    expect(viewport().getAttribute("tabindex")).toBe("-1");
  });

  describe("a press", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const press = (target: Element, type = "mousedown") =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    /** Starts with an overflowing viewport holding `content`. */
    const scrolling = async (content: string, attributes = "") => {
      await start(`
        <div data-controller="stimeo--scroll-area">
          <div data-stimeo--scroll-area-target="viewport" aria-label="Log output" ${attributes}>
            <p>Line</p>${content}
          </div>
        </div>
      `);
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      return viewport().querySelector("p") as HTMLElement;
    };

    it.each(["pointerdown", "pointerup", "mousedown"])(
      "finds no focusable region beside a descendant Tab stop, from %s to the next frame",
      async (type) => {
        const line = await scrolling("<button>Action</button>");
        line.addEventListener(type, (event) => event.stopPropagation());
        expect(viewport().getAttribute("tabindex")).toBe("-1");
        const frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
        press(line, type);
        expect(viewport().hasAttribute("tabindex")).toBe(false);
        line.textContent = "A line the page writes for the press";
        await tick();
        expect(viewport().hasAttribute("tabindex")).toBe(false);
        expect(frames).toHaveBeenCalledTimes(1);
        frames.mock.calls[0]?.[0](0);
        expect(viewport().getAttribute("tabindex")).toBe("-1");
        expect(viewport().getAttribute("role")).toBe("region");
      },
    );

    it("puts no mouse-button listener on the region, which would announce it as clickable", async () => {
      await scrolling("");
      controller()?.disconnect();
      const added = vi.spyOn(viewport(), "addEventListener");
      controller()?.connect();
      const types = added.mock.calls.map(([type]) => type);
      expect(types).toContain("scroll");
      expect(types.filter((type) => ["click", "mousedown", "mouseup"].includes(type))).toEqual([]);
    });

    it("ignores a press outside the region", async () => {
      await scrolling("<button>Action</button>");
      const outside = document.createElement("p");
      document.body.append(outside);
      press(outside);
      expect(viewport().getAttribute("tabindex")).toBe("-1");
    });

    it("measures once for the events of one press", async () => {
      const line = await scrolling("<button>Action</button>");
      vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
      const queries = vi.spyOn(viewport(), "querySelectorAll");
      press(line, "pointerdown");
      const passes = queries.mock.calls.length;
      expect(passes).toBeGreaterThan(0);
      press(line, "mousedown");
      expect(queries).toHaveBeenCalledTimes(passes);
    });

    it.each([
      ["a lent Tab stop", "", "", "0"],
      ["an authored tabindex", "<button>Action</button>", 'tabindex="-1"', "-1"],
    ])("leaves %s in place", async (_name, content, attributes, value) => {
      press(await scrolling(content, attributes));
      expect(viewport().getAttribute("tabindex")).toBe(value);
      await frame();
      expect(viewport().getAttribute("tabindex")).toBe(value);
    });

    it("lends nothing after the controller disconnects", async () => {
      press(await scrolling("<button>Action</button>"));
      controller()?.disconnect();
      await frame();
      expect(viewport().hasAttribute("tabindex")).toBe(false);
      press(viewport());
      await frame();
      expect(viewport().hasAttribute("tabindex")).toBe(false);
    });

    it("does not reach a viewport that takes the place of the pressed one", async () => {
      const line = await scrolling("<button>Action</button>");
      const requested = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(7);
      const cancelled = vi.spyOn(window, "cancelAnimationFrame");
      press(line);
      requested.mockRestore();
      const next = detachedViewport(
        { "aria-label": "Next log" },
        { scrollHeight: 800, clientHeight: 200, scrollTop: 0 },
      );
      next.innerHTML = "<button>Action</button>";
      viewport().replaceWith(next);
      await tick();
      expect(next.getAttribute("tabindex")).toBe("-1");
      expect(cancelled).toHaveBeenCalledWith(7);
    });
  });

  it("keeps an authored role beside a descendant Tab stop", async () => {
    await start(`
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" role="log" aria-label="Log output">
          <button type="button">Action</button>
        </div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("role")).toBe("log");
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    controller()?.disconnect();
    expect(viewport().getAttribute("role")).toBe("log");
  });

  it("lends a Tab stop when the checked radio of a descendant's group is outside", async () => {
    await start(
      `<input type="radio" name="delivery" checked>${markup(
        '<input type="radio" name="delivery">',
      )}`,
    );
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().getAttribute("role")).toBe("region");
  });

  it.each([
    ["a checked descendant", '<input type="radio" name="delivery" checked>'],
    ["an unchecked group", '<input type="radio" name="other">'],
    ["an unnamed radio", '<input type="radio">'],
    ["a different form owner", '<form><input type="radio" name="delivery"></form>'],
    ["a non-radio control", '<input type="checkbox" name="delivery">'],
  ])("keeps the viewport out of the order beside %s", async (_name, inner) => {
    await start(`<input type="radio" name="delivery" checked>${markup(inner)}`);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("tabindex")).toBe("-1");
    expect(viewport().getAttribute("role")).toBe("region");
  });

  it("updates the radio loan on native selection changes and stops on disconnect", async () => {
    await start(
      `<input id="outside-radio" type="radio" name="delivery" checked>${markup(
        '<input id="inside-radio" type="radio" name="delivery">',
      )}`,
    );
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();
    const inside = document.getElementById("inside-radio") as HTMLInputElement;
    const outside = document.getElementById("outside-radio") as HTMLInputElement;
    expect(viewport().getAttribute("tabindex")).toBe("0");

    inside.checked = true;
    inside.dispatchEvent(new Event("change", { bubbles: true }));
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    expect(viewport().getAttribute("role")).toBe("region");

    outside.checked = true;
    outside.dispatchEvent(new Event("change", { bubbles: true }));
    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().getAttribute("role")).toBe("region");

    controller()?.disconnect();
    inside.checked = true;
    inside.dispatchEvent(new Event("change", { bubbles: true }));
    outside.checked = true;
    outside.dispatchEvent(new Event("change", { bubbles: true }));
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
    expect(root().hasAttribute("data-overflow")).toBe(false);
  });

  it("releases radio selection subscriptions when a viewport is replaced or disconnected", async () => {
    const registrations = vi.spyOn(document, "addEventListener");
    try {
      await start(markup());
      const signals = () =>
        registrations.mock.calls
          .filter(([name]) => name === "change")
          .map(([, , options]) => (typeof options === "object" ? options.signal : undefined));
      const first = signals()[0];
      expect(first).toBeDefined();
      expect(first?.aborted).toBe(false);

      const replacement = detachedViewport(
        { "aria-label": "Replacement log" },
        { scrollHeight: 800, clientHeight: 200, scrollTop: 0 },
      );
      viewport().replaceWith(replacement);
      await tick();
      expect(first?.aborted).toBe(true);
      const second = signals()[1];
      expect(second).toBeDefined();
      expect(second?.aborted).toBe(false);

      controller()?.disconnect();
      expect(second?.aborted).toBe(true);
    } finally {
      registrations.mockRestore();
    }
  });

  it("follows radio group membership and naming changes inside the viewport", async () => {
    await start(
      `<input type="radio" name="delivery" checked>${markup(
        '<input id="inside-radio" type="radio" name="delivery">',
      )}`,
    );
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");

    const inside = document.getElementById("inside-radio") as HTMLInputElement;
    inside.name = "other";
    await tick();
    expect(viewport().getAttribute("tabindex")).toBe("-1");
    expect(viewport().getAttribute("role")).toBe("region");

    inside.name = "delivery";
    viewport().removeAttribute("aria-label");
    await tick();
    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().hasAttribute("role")).toBe(false);

    viewport().setAttribute("aria-label", "Delivery choices");
    await tick();
    expect(viewport().getAttribute("role")).toBe("region");
  });

  it.each([
    ["bare contenteditable", "<div contenteditable>Edit</div>"],
    ["plaintext-only contenteditable", '<div contenteditable="plaintext-only">Edit</div>'],
    ["summary", "<details><summary>Details</summary><p>Content</p></details>"],
    ["iframe", '<iframe title="Preview"></iframe>'],
    ["audio controls", '<audio controls style="display:block"></audio>'],
    ["video controls", "<video controls></video>"],
  ])("does not add a second tab stop for %s", async (_name, candidate) => {
    await start(markup(candidate));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("tabindex")).toBe("-1");
  });

  it.each([
    ["a hidden input", '<input type="hidden">'],
    ["a control disabled by its fieldset", "<fieldset disabled><button>Save</button></fieldset>"],
  ])("keeps the viewport reachable when its only candidate is %s", async (_name, candidate) => {
    await start(markup(candidate));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  /**
   * An ancestor can take every control inside away from Tab — `inert`, a disabled `fieldset`,
   * CSS `visibility` — without a mutation or a new size inside the viewport.
   */
  describe("an ancestor that takes the content away from Tab", () => {
    const overflowing = { scrollHeight: 800, clientHeight: 200, scrollTop: 0 };
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const tabindex = () => viewport().getAttribute("tabindex");

    /** Counts the full measurement passes from here on, by their reads of the geometry. */
    const countPasses = () => {
      const pass = vi.fn(() => overflowing.scrollHeight);
      Object.defineProperty(viewport(), "scrollHeight", { configurable: true, get: pass });
      return pass;
    };

    it.each([
      ["a control inside", "<button>Save</button>", "-1"],
      ["nothing to stop on", "<p>Text</p>", "0"],
    ])("keeps the Tab stop it settled with %s while inert", async (_name, content, settled) => {
      await start(`<div id="page">${markup(content)}</div>`);
      layout(overflowing);
      expect(tabindex()).toBe(settled);

      byId("page").inert = true;
      layout(overflowing);
      expect(tabindex()).toBe(settled);

      byId("page").inert = false;
      await tick();
      expect(tabindex()).toBe(settled);
    });

    it("settles what changed inside only once the ancestor stops being inert", async () => {
      await start(`<div id="page">${markup('<button id="save">Save</button>')}</div>`);
      layout(overflowing);
      byId("page").inert = true;
      layout(overflowing);

      byId("save").remove();
      await tick();
      expect(tabindex()).toBe("-1");
      byId("page").inert = false;
      await tick();
      expect(tabindex()).toBe("0");
    });

    it("finds the inert ancestor a component slots it into", async () => {
      await start(`<div id="host">${markup('<button id="save">Save</button>')}</div>`);
      const shadow = byId("host").attachShadow({ mode: "open" });
      shadow.innerHTML = "<section><slot></slot></section>";
      const panel = shadow.firstElementChild as HTMLElement;
      // happy-dom assigns nothing to a slot.
      Object.defineProperty(root(), "assignedSlot", { value: panel.firstElementChild });
      layout(overflowing);
      panel.inert = true;
      layout(overflowing);

      byId("save").remove();
      await tick();
      expect(tabindex()).toBe("-1");
      panel.inert = false;
      await tick();
      expect(tabindex()).toBe("0");
    });

    it.each([
      ["the nearer", ["near", "far"]],
      ["the farther", ["far", "near"]],
    ])("waits for both inert ancestors when %s is released first", async (_name, order) => {
      await start(
        `<div id="far"><div id="near">${markup('<button id="save">Save</button>')}</div></div>`,
      );
      layout(overflowing);
      byId("far").inert = true;
      byId("near").inert = true;
      byId("save").remove();
      await tick();

      byId(order[0] as string).inert = false;
      await tick();
      expect(tabindex()).toBe("-1");
      byId(order[1] as string).inert = false;
      await tick();
      expect(tabindex()).toBe("0");
    });

    it("lends nothing to a region that connects under an inert ancestor until it is released", async () => {
      await start(`<div id="page" inert>${markup("<button>Save</button>")}</div>`);
      layout(overflowing);
      expect(root().getAttribute("data-overflow")).toBe("true");
      expect(viewport().getAttribute("role")).toBe("region");
      expect(tabindex()).toBeNull();

      byId("page").inert = false;
      await tick();
      expect(tabindex()).toBe("-1");
    });

    it("keeps the Tab stop beside a checked radio that is inert along with it", async () => {
      await start(
        `<div id="page"><input type="radio" name="delivery" checked>${markup(
          '<input type="radio" name="delivery">',
        )}</div>`,
      );
      layout(overflowing);
      expect(tabindex()).toBe("0");

      byId("page").inert = true;
      layout(overflowing);
      expect(tabindex()).toBe("0");
      byId("page").inert = false;
      await tick();
      expect(tabindex()).toBe("0");
    });

    it.each(["near", "far"])("follows the %s fieldset around it", async (id) => {
      await start(
        `<fieldset id="far"><fieldset id="near">${markup("<button>Save</button>")}</fieldset></fieldset>`,
      );
      layout(overflowing);
      expect(tabindex()).toBe("-1");

      byId<HTMLFieldSetElement>(id).disabled = true;
      await tick();
      expect(tabindex()).toBe("0");
      byId<HTMLFieldSetElement>(id).disabled = false;
      await tick();
      expect(tabindex()).toBe("-1");
    });

    it("measures nothing for its ancestors while the content fits", async () => {
      await start(`<fieldset id="set">${markup("<button>Save</button>")}</fieldset>`);
      layout(overflowing);
      layout({ ...overflowing, scrollHeight: 200 });
      expect(tabindex()).toBeNull();
      await tick();
      const passes = countPasses();

      byId<HTMLFieldSetElement>("set").disabled = true;
      await tick();
      expect(passes).not.toHaveBeenCalled();
    });

    it("lets go of the ancestors with the viewport and on disconnect", async () => {
      const observe = vi.spyOn(MutationObserver.prototype, "observe");
      const release = vi.spyOn(MutationObserver.prototype, "disconnect");
      try {
        await start(`<fieldset id="set">${markup("<button>Save</button>")}</fieldset>`);
        layout(overflowing);
        /** The order of the observations of the fieldset their observers still hold. */
        const held = () =>
          observe.mock.invocationCallOrder.filter(
            (order, index) =>
              observe.mock.calls[index]?.[0] === byId("set") &&
              !release.mock.invocationCallOrder.some(
                (released, call) =>
                  released > order &&
                  release.mock.instances[call] === observe.mock.instances[index],
              ),
          );
        const first = held();
        expect(first).toHaveLength(1);
        layout(overflowing);
        expect(held()).toEqual(first);

        viewport().replaceWith(detachedViewport({ "aria-label": "Next log" }, overflowing));
        await tick();
        expect(held()).toHaveLength(1);
        expect(held()).not.toEqual(first);

        controller()?.disconnect();
        expect(held()).toEqual([]);
      } finally {
        observe.mockRestore();
        release.mockRestore();
      }
    });

    it("gives up a Tab stop its content has taken over when it receives focus", async () => {
      await start(markup('<button id="save">Save</button>'));
      let visible = false;
      byId("save").checkVisibility = () => visible;
      layout(overflowing);
      expect(tabindex()).toBe("0");

      visible = true;
      viewport().focus();
      expect(tabindex()).toBe("-1");
      expect(document.activeElement).toBe(viewport());
    });

    it("keeps its Tab stop on focus while nothing inside takes one", async () => {
      await start(markup("<p>Text</p>"));
      layout(overflowing);
      viewport().focus();
      expect(tabindex()).toBe("0");
      expect(document.activeElement).toBe(viewport());
    });
  });

  it.each([
    ["an empty aria-label", 'aria-label=""'],
    ["a whitespace-only aria-label", 'aria-label="   "'],
    ["an unresolved aria-labelledby", 'aria-labelledby="missing-label"'],
  ])("does not create a region for %s", async (_name, namingAttribute) => {
    await start(`
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" ${namingAttribute}></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("follows the resolved aria-labelledby text while connected", async () => {
    await start(`
      <span id="log-label">Updates</span>
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-labelledby="log-label"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("role")).toBe("region");
    await tick();

    const label = document.getElementById("log-label");
    if (!label) throw new Error("Expected the accessible-name source");
    label.textContent = "";
    await tick();

    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("follows aria-labelledby sources added and removed outside the viewport", async () => {
    await start(`
      <div id="labels"></div>
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-labelledby="late-label"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().hasAttribute("role")).toBe(false);

    const label = document.createElement("span");
    label.id = "late-label";
    label.textContent = "Updates";
    document.getElementById("labels")?.append(label);
    await tick();
    expect(viewport().getAttribute("role")).toBe("region");

    label.remove();
    await tick();
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("resolves an aria-labelledby reference when an existing element takes its id", async () => {
    await start(`
      <span id="placeholder">Updates</span>
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-labelledby="late-label"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().hasAttribute("role")).toBe(false);
    await tick();

    document.getElementById("placeholder")?.setAttribute("id", "late-label");
    await tick();

    expect(viewport().getAttribute("role")).toBe("region");
  });

  it("retains name observers across unrelated refreshes and document id changes", async () => {
    await start(`
      <span id="log-label">Updates</span>
      <span id="unrelated">Other</span>
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-labelledby="log-label"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    const observes = vi.spyOn(MutationObserver.prototype, "observe");
    const queries = vi.spyOn(viewport(), "querySelectorAll");

    window.dispatchEvent(new Event("resize"));
    await tick();
    expect(observes).not.toHaveBeenCalled();
    queries.mockClear();

    document.getElementById("unrelated")?.setAttribute("id", "still-unrelated");
    await tick();
    expect(queries).not.toHaveBeenCalled();
  });

  it("stops following a label source the viewport no longer references", async () => {
    await start(`
      <span id="old-label">Old</span>
      <span id="new-label">New</span>
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-labelledby="old-label"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();
    viewport().setAttribute("aria-labelledby", "new-label");
    await tick();
    const queries = vi.spyOn(viewport(), "querySelectorAll");

    (document.getElementById("old-label") as HTMLElement).textContent = "Renamed";
    await tick();

    expect(queries).not.toHaveBeenCalled();
  });

  it("follows a late aria-labelledby source for a replacement viewport that references the same id", async () => {
    await start(`
      <div id="labels"></div>
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" aria-labelledby="late-label"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();

    const replacement = detachedViewport(
      { "aria-labelledby": "late-label" },
      { scrollHeight: 800, clientHeight: 200, scrollTop: 0 },
    );
    viewport().replaceWith(replacement);
    controller()?.viewportTargetConnected();
    await tick();
    expect(replacement.getAttribute("tabindex")).toBe("0");
    expect(replacement.hasAttribute("role")).toBe(false);

    const label = document.createElement("span");
    label.id = "late-label";
    label.textContent = "Updates";
    document.getElementById("labels")?.append(label);
    await tick();

    expect(replacement.getAttribute("role")).toBe("region");
  });

  it("takes the tab stop when its only control is not rendered", async () => {
    // A button revealed on demand (a "jump to bottom" that appears only when there is
    // something to jump to) still matches the focusable selector while `display: none`.
    // Counting it would leave the viewport unreachable by keyboard for exactly as long
    // as it has nothing else to offer.
    await start(markup('<button type="button" id="jump" style="display:none">Jump</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("ignores a control inside a hidden subtree", async () => {
    await start(markup('<div hidden><button type="button">Buried</button></div>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("hands the tab stop back when a hidden control is revealed", async () => {
    await start(markup('<button type="button" id="jump" style="display:none">Jump</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");

    // The revealed button supplies a Tab stop inside the viewport, so the viewport
    // gives up its sequential Tab stop.
    (document.getElementById("jump") as HTMLElement).style.display = "";
    await tick();

    expect(viewport().getAttribute("tabindex")).toBe("-1");
    expect(viewport().getAttribute("role")).toBe("region");
  });

  it("follows a control revealed by a state hook on the viewport itself", async () => {
    // The real shape this exists for: `[data-has-new] .jump { display: block }`. The
    // button's own attributes never change — only an ancestor's do — so an attribute
    // filter scoped to the control could not see it.
    await start(
      `<div data-controller="stimeo--scroll-area">
         <div data-stimeo--scroll-area-target="viewport" aria-label="Log output">
           <style>.jump { display: none; } [data-has-new] .jump { display: block; }</style>
           <button type="button" class="jump">Jump</button>
         </div>
       </div>`,
    );
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("0");

    viewport().setAttribute("data-has-new", "true");
    await tick();

    expect(viewport().getAttribute("tabindex")).toBe("-1");
  });

  it("responds to a viewport attribute even when the separate host carries the same value", async () => {
    await start(markup('<button type="button">Action</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();
    expect(root().getAttribute("data-overflow")).toBe("true");
    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
    viewport().setAttribute("data-overflow", "true");
    await tick();
    expect(root().getAttribute("data-overflow")).toBe("false");
  });

  it("re-measures a host viewport when another script rewrites a hook to the value it last wrote", async () => {
    await start(`
      <div data-controller="stimeo--scroll-area"
           data-stimeo--scroll-area-target="viewport" aria-label="Log output"></div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();
    expect(root().getAttribute("data-overflow")).toBe("true");

    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
    root().setAttribute("data-overflow", "true");
    await tick();

    expect(root().getAttribute("data-overflow")).toBe("false");
    expect(viewport().hasAttribute("tabindex")).toBe(false);
  });

  it.each([
    "data-expanded",
    "data-expanded-lease",
    "data-expanded-tabindex-loan",
    "data-expanded-hidden-region",
  ])("re-measures content whose geometry changes with %s", async (attribute) => {
    await start(markup('<div id="content">Content</div>'));
    layout({ scrollHeight: 100, clientHeight: 100, scrollTop: 0 });
    await tick();
    expect(root().getAttribute("data-overflow")).toBe("false");
    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 300 });
    document.getElementById("content")?.setAttribute(attribute, "true");
    await tick();

    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("re-measures on an outside hook write after the viewport moves off the host and back", async () => {
    await start(`
      <div data-controller="stimeo--scroll-area"
           data-stimeo--scroll-area-target="viewport" aria-label="Log output">
        <div id="inner" aria-label="Inner log"></div>
      </div>
    `);
    const inner = document.getElementById("inner") as HTMLElement;
    const target = "data-stimeo--scroll-area-target";
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();

    // The rebind is queued first, so it lets go of the host before the host's observer
    // has delivered the records of the measurement that follows.
    root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 300 });
    root().removeAttribute(target);
    for (const [key, value] of Object.entries({
      scrollHeight: 800,
      clientHeight: 200,
      scrollTop: 300,
    })) {
      Object.defineProperty(inner, key, { configurable: true, value });
    }
    inner.setAttribute(target, "viewport");
    await tick();

    inner.removeAttribute(target);
    root().setAttribute(target, "viewport");
    root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    await tick();
    expect(root().getAttribute("data-scroll")).toBe("middle");

    Object.defineProperty(root(), "scrollTop", { configurable: true, value: 600 });
    root().setAttribute("data-scroll", "middle");
    await tick();

    expect(root().getAttribute("data-scroll")).toBe("end");
  });

  it("takes the tab stop back when the control is removed again", async () => {
    await start(markup('<button type="button" id="jump">Jump</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("-1");

    (document.getElementById("jump") as HTMLElement).remove();
    await tick();

    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("re-measures overflow when a content change removes both the control and the scroll", async () => {
    // The hazard the content observer carries: it decides reachability, so it has
    // to decide it against the *current* geometry. A fixed-height viewport whose content
    // shrinks fires no resize and no scroll, so a cached overflow value stays stale — and
    // the tab stop would be handed to a box that no longer scrolls.
    await start(markup('<button type="button" id="jump">Jump</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("-1"); // its own control holds the stop

    (document.getElementById("jump") as HTMLElement).remove();
    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
    await tick();

    expect(root().getAttribute("data-overflow")).toBe("false");
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("takes the tab stop when a content change adds scroll and removes the control", async () => {
    // The mirror image: a content change can also start the scroll, so the content
    // observer has to add the tab stop as well as remove it.
    await start(markup('<button type="button" id="jump">Jump</button>'));
    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
    expect(viewport().hasAttribute("tabindex")).toBe(false);

    (document.getElementById("jump") as HTMLElement).remove();
    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 800 });
    await tick();

    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("releases the former viewport's attributes and measures the replacement and its content mutations", async () => {
    await start(markup());
    const oldViewport = viewport();
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(oldViewport.getAttribute("tabindex")).toBe("0");

    const replacement = document.createElement("div");
    replacement.setAttribute("data-stimeo--scroll-area-target", "viewport");
    replacement.setAttribute("aria-label", "Replacement log");
    for (const [key, value] of Object.entries({
      scrollHeight: 800,
      clientHeight: 200,
      scrollTop: 600,
    })) {
      Object.defineProperty(replacement, key, { configurable: true, value });
    }
    oldViewport.replaceWith(replacement);
    await tick();

    expect(oldViewport.hasAttribute("tabindex")).toBe(false);
    expect(oldViewport.hasAttribute("role")).toBe(false);
    expect(replacement.getAttribute("tabindex")).toBe("0");
    expect(replacement.getAttribute("role")).toBe("region");
    expect(root().getAttribute("data-scroll")).toBe("end");

    Object.defineProperty(oldViewport, "scrollTop", { configurable: true, value: 300 });
    oldViewport.dispatchEvent(new Event("scroll"));
    expect(root().getAttribute("data-scroll")).toBe("end");

    replacement.appendChild(document.createElement("button"));
    await tick();
    expect(replacement.getAttribute("tabindex")).toBe("-1");
    expect(replacement.getAttribute("role")).toBe("region");
  });

  it("removes host state when the viewport target disappears", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 600 });
    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(root().getAttribute("data-scroll")).toBe("end");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("1");

    viewport().remove();
    await tick();

    expect(root().hasAttribute("data-overflow")).toBe(false);
    expect(root().hasAttribute("data-scroll")).toBe(false);
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("");
  });

  it("accepts markup without a viewport target", async () => {
    await start('<div data-controller="stimeo--scroll-area"></div>');

    expect(root().hasAttribute("data-overflow")).toBe(false);
    expect(root().hasAttribute("data-scroll")).toBe(false);
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("");
  });

  it("binds a viewport target added at runtime", async () => {
    await start('<div data-controller="stimeo--scroll-area"></div>');
    const added = detachedViewport(
      { "aria-label": "Log output" },
      { scrollHeight: 800, clientHeight: 200, scrollTop: 0 },
    );

    root().append(added);
    controller()?.viewportTargetConnected();
    await tick();

    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(added.getAttribute("tabindex")).toBe("0");
    expect(added.getAttribute("role")).toBe("region");
  });

  it("releases the listeners and size observation of a viewport that leaves", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      await start(markup());
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      await tick();
      const former = viewport();
      expect(FakeResizeObserver.instances.some((o) => o.observed.has(former))).toBe(true);
      const releases = vi.spyOn(former, "removeEventListener");

      former.remove();
      controller()?.viewportTargetDisconnected();
      await tick();
      expect(root().hasAttribute("data-scroll")).toBe(false);

      Object.defineProperty(former, "scrollTop", { configurable: true, value: 300 });
      former.dispatchEvent(new Event("scroll"));
      await tick();
      expect(root().hasAttribute("data-scroll")).toBe(false);
      expect(releases).toHaveBeenCalledWith("load", expect.any(Function), true);
      expect(FakeResizeObserver.instances.some((o) => o.observed.has(former))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      FakeResizeObserver.instances = [];
    }
  });

  it("drops a pending scroll frame when the viewport leaves", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextHandle = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      frames.set(handle, callback);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      frames.delete(handle);
    });

    try {
      await start(markup());
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      await tick();
      Object.defineProperty(viewport(), "scrollTop", { configurable: true, value: 300 });
      viewport().dispatchEvent(new Event("scroll"));
      expect(frames.size).toBe(1);

      viewport().remove();
      controller()?.viewportTargetDisconnected();
      await tick();
      for (const callback of [...frames.values()]) callback(0);

      expect(root().hasAttribute("data-scroll")).toBe(false);
      expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves viewport Tab-stop and region attributes absent after a post-disconnect content change", async () => {
    // After disconnect, hiding the former focusable control leaves the viewport
    // without a controller-provided Tab stop or region role.
    await start(markup('<button type="button" id="jump">Jump</button>'));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("tabindex")).toBe("-1");

    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    ) as { disconnect(): void } | null;
    controller?.disconnect();

    (document.getElementById("jump") as HTMLElement).style.display = "none";
    await tick();

    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("reports middle and end positions with progress", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 300 });
    expect(root().getAttribute("data-scroll")).toBe("middle");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0.5");

    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 600 });
    expect(root().getAttribute("data-scroll")).toBe("end");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("1");
  });

  it("coalesces a scroll burst without rescanning descendants", async () => {
    await start(`
      <div data-controller="stimeo--scroll-area"
           data-stimeo--scroll-area-target="viewport" aria-label="Log output">
        <button type="button">Action</button>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await tick();
    const queries = vi.spyOn(viewport(), "querySelectorAll");
    const attributeWrites = vi.spyOn(root(), "setAttribute");
    const propertyWrites = vi.spyOn(root().style, "setProperty");
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");

    Object.defineProperty(viewport(), "scrollTop", { configurable: true, value: 300 });
    viewport().dispatchEvent(new Event("scroll"));
    viewport().dispatchEvent(new Event("scroll"));
    viewport().dispatchEvent(new Event("scroll"));
    await tick();

    expect(root().getAttribute("data-scroll")).toBe("middle");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0.5");
    expect(queries).not.toHaveBeenCalled();
    expect(
      attributeWrites.mock.calls.filter(([attribute]) => attribute === "data-scroll"),
    ).toHaveLength(1);
    expect(propertyWrites).toHaveBeenCalledTimes(1);
    expect(frames).toHaveBeenCalledOnce();
  });

  it("keeps scroll work on its frame after its own metadata writes and re-measures external ones", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextHandle = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      frames.set(handle, callback);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      frames.delete(handle);
    });

    try {
      await start(`
        <div data-controller="stimeo--scroll-area"
             data-stimeo--scroll-area-target="viewport" aria-label="Log output">
          <button type="button">Action</button>
        </div>
      `);
      layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
      await tick();

      // Overflow changes its lease metadata while progress stays at zero. A later
      // scroll waits for its frame even while those self-generated records deliver.
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      Object.defineProperty(viewport(), "scrollTop", { configurable: true, value: 300 });
      viewport().dispatchEvent(new Event("scroll"));
      expect(frames.size).toBe(1);
      await tick();

      expect(root().getAttribute("data-overflow")).toBe("true");
      expect(root().getAttribute("data-scroll")).toBe("start");
      expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0");
      expect(frames.size).toBe(1);

      for (const [handle, callback] of frames) {
        frames.delete(handle);
        callback(0);
      }
      await tick();
      expect(root().getAttribute("data-scroll")).toBe("middle");
      expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0.5");
      expect(frames.size).toBe(0);

      // An external metadata change remains a structural input, so it re-measures
      // the current geometry and supersedes a pending position-only scroll frame.
      Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
      Object.defineProperty(viewport(), "scrollTop", { configurable: true, value: 0 });
      root().removeAttribute("data-stimeo--scroll-area-data-overflow-lease");
      viewport().dispatchEvent(new Event("scroll"));
      expect(frames.size).toBe(1);
      await tick();

      expect(root().getAttribute("data-overflow")).toBe("false");
      expect(root().getAttribute("data-scroll")).toBe("start");
      expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0");
      expect(root().hasAttribute("data-stimeo--scroll-area-data-overflow-lease")).toBe(true);
      expect(frames.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("cancels a pending scroll frame on disconnect", async () => {
    // Frames are held by handle so that a cancel really removes one, as an engine
    // does: a frame still held after disconnect would write the state hooks back
    // onto a host the teardown just returned to its authored markup.
    const frames = new Map<number, FrameRequestCallback>();
    let nextHandle = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      frames.set(handle, callback);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      frames.delete(handle);
    });

    try {
      await start(markup());
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      Object.defineProperty(viewport(), "scrollTop", { configurable: true, value: 300 });
      viewport().dispatchEvent(new Event("scroll"));
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--scroll-area",
      );
      expect(frames.size).toBe(1);

      controller?.disconnect();
      for (const callback of [...frames.values()]) callback(0);

      expect(root().hasAttribute("data-scroll")).toBe(false);
      expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("drops a pending scroll frame when a full measurement pass supersedes it", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextHandle = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      frames.set(handle, callback);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      frames.delete(handle);
    });

    try {
      await start(markup());
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      Object.defineProperty(viewport(), "scrollTop", { configurable: true, value: 300 });
      viewport().dispatchEvent(new Event("scroll"));
      expect(frames.size).toBe(1);

      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 600 });

      expect(root().getAttribute("data-scroll")).toBe("end");
      expect(frames.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("re-measures when descendant media finishes loading", async () => {
    await start(markup('<img id="delayed" alt="">'));
    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
    expect(root().getAttribute("data-overflow")).toBe("false");

    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 800 });
    document.getElementById("delayed")?.dispatchEvent(new Event("load"));

    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("re-measures when the viewport's own box resizes", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      await start(markup());
      expect(root().getAttribute("data-overflow")).toBe("false");

      for (const [key, value] of Object.entries({ scrollHeight: 800, clientHeight: 200 })) {
        Object.defineProperty(viewport(), key, { configurable: true, value });
      }
      for (const observer of FakeResizeObserver.instances) {
        if (observer.observed.has(viewport())) observer.trigger();
      }

      expect(root().getAttribute("data-overflow")).toBe("true");
    } finally {
      vi.unstubAllGlobals();
      FakeResizeObserver.instances = [];
    }
  });

  it("re-measures when document fonts fail to load", async () => {
    await withDocumentFonts(async (fonts) => {
      await start(markup());
      layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
      Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 800 });

      fonts.dispatchEvent(new Event("loadingerror"));

      expect(root().getAttribute("data-overflow")).toBe("true");
    });
  });

  it.each(["loadingdone", "loadingerror"])(
    "runs the full measurement pass on %s at an unchanged viewport width",
    async (type) => {
      await withDocumentFonts(async (fonts) => {
        await start(markup());
        layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
        Object.defineProperty(viewport(), "clientWidth", { configurable: true, value: 200 });
        const edges: string[] = [];
        root().addEventListener("stimeo--scroll-area:reach", (event) => {
          edges.push((event as CustomEvent<{ edge: string }>).detail.edge);
        });
        for (const [key, value] of Object.entries({ scrollHeight: 800, scrollTop: 600 })) {
          Object.defineProperty(viewport(), key, { configurable: true, value });
        }

        fonts.dispatchEvent(new Event(type));

        expect(fonts.deliveries).toBe(1);
        expect(viewport().clientWidth).toBe(200);
        expect(root().getAttribute("data-overflow")).toBe("true");
        expect(root().getAttribute("data-scroll")).toBe("end");
        expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("1");
        expect(viewport().getAttribute("tabindex")).toBe("0");
        expect(viewport().getAttribute("role")).toBe("region");
        expect(edges).toEqual(["end"]);
      });
    },
  );

  it("keeps one font callback through consecutive connects and releases every generation", async () => {
    await withDocumentFonts(async (fonts) => {
      await start(markup());
      const instance = controller();
      if (!instance) throw new Error("Scroll area did not connect");
      instance.connect();
      instance.connect();
      fonts.dispatchEvent(new Event("loadingdone"));
      fonts.dispatchEvent(new Event("loadingerror"));
      expect(fonts.deliveries).toBe(2);
      instance.disconnect();
      instance.disconnect();
      fonts.dispatchEvent(new Event("loadingdone"));
      fonts.dispatchEvent(new Event("loadingerror"));
      expect(fonts.deliveries).toBe(2);
      instance.connect();
      fonts.dispatchEvent(new Event("loadingdone"));
      fonts.dispatchEvent(new Event("loadingerror"));
      expect(fonts.deliveries).toBe(4);
      instance.disconnect();
      fonts.dispatchEvent(new Event("loadingdone"));
      fonts.dispatchEvent(new Event("loadingerror"));
      expect(fonts.deliveries).toBe(4);
    });
  });

  it("releases the former font source when consecutive connects resolve a different source", async () => {
    await withDocumentFonts(async (former) => {
      await start(markup());
      const next = new FontEvents();
      await withFonts(document, next, async () => {
        controller()?.connect();
        former.dispatchEvent(new Event("loadingdone"));
        former.dispatchEvent(new Event("loadingerror"));
        expect(former.deliveries).toBe(0);
        next.dispatchEvent(new Event("loadingdone"));
        next.dispatchEvent(new Event("loadingerror"));
        expect(next.deliveries).toBe(2);
        controller()?.disconnect();
        next.dispatchEvent(new Event("loadingdone"));
        next.dispatchEvent(new Event("loadingerror"));
        expect(next.deliveries).toBe(2);
      });
    });
  });

  it("releases the former font source when consecutive connects find the API absent", async () => {
    await withDocumentFonts(async (former) => {
      await start(markup());
      await withFonts(document, undefined, async () => {
        expect(() => controller()?.connect()).not.toThrow();
        former.dispatchEvent(new Event("loadingdone"));
        former.dispatchEvent(new Event("loadingerror"));
        expect(former.deliveries).toBe(0);
      });
    });
  });

  it("selects the new ownerDocument font source after disconnect and adoption", async () => {
    await withDocumentFonts(async (globalFonts) => {
      const owner = document.implementation.createHTMLDocument("Other font source");
      const ownerFonts = new FontEvents();
      await withFonts(owner, ownerFonts, async () => {
        await start(markup());
        const element = root();
        const instance = controller();
        if (!instance) throw new Error("Scroll area did not connect");
        instance.disconnect();
        owner.body.append(owner.adoptNode(element));
        expect(element.ownerDocument).toBe(owner);
        instance.connect();
        globalFonts.dispatchEvent(new Event("loadingdone"));
        globalFonts.dispatchEvent(new Event("loadingerror"));
        expect(globalFonts.deliveries).toBe(0);
        ownerFonts.dispatchEvent(new Event("loadingdone"));
        ownerFonts.dispatchEvent(new Event("loadingerror"));
        expect(ownerFonts.deliveries).toBe(2);
        instance.disconnect();
        ownerFonts.dispatchEvent(new Event("loadingdone"));
        ownerFonts.dispatchEvent(new Event("loadingerror"));
        expect(ownerFonts.deliveries).toBe(2);
      });
    });
  });

  // Direct lifecycle calls isolate font rebinding from Stimulus's asynchronous document scan.
  it("releases the former document font source on a consecutive connect after adoption", async () => {
    await withDocumentFonts(async (former) => {
      const owner = document.implementation.createHTMLDocument("Adopted font source");
      const next = new FontEvents();
      await withFonts(owner, next, async () => {
        await start(markup());
        const element = root();
        const instance = controller();
        if (!instance) throw new Error("Scroll area did not connect");
        owner.body.append(owner.adoptNode(element));
        instance.connect();
        former.dispatchEvent(new Event("loadingdone"));
        former.dispatchEvent(new Event("loadingerror"));
        expect(former.deliveries).toBe(0);
        next.dispatchEvent(new Event("loadingdone"));
        next.dispatchEvent(new Event("loadingerror"));
        expect(next.deliveries).toBe(2);
        instance.disconnect();
      });
    });
  });

  it("disconnects the held font source even if the element was adopted without reconnecting", async () => {
    await withDocumentFonts(async (held) => {
      const owner = document.implementation.createHTMLDocument("Unobserved font source");
      const unobserved = new FontEvents();
      await withFonts(owner, unobserved, async () => {
        await start(markup());
        const element = root();
        const instance = controller();
        if (!instance) throw new Error("Scroll area did not connect");
        held.dispatchEvent(new Event("loadingdone"));
        expect(held.deliveries).toBe(1);
        owner.body.append(owner.adoptNode(element));
        instance.disconnect();
        held.dispatchEvent(new Event("loadingdone"));
        held.dispatchEvent(new Event("loadingerror"));
        unobserved.dispatchEvent(new Event("loadingdone"));
        unobserved.dispatchEvent(new Event("loadingerror"));
        expect(held.deliveries).toBe(1);
        expect(unobserved.deliveries).toBe(0);
      });
    });
  });

  it("re-measures when document fonts finish loading and releases the listener", async () => {
    await withDocumentFonts(async (fonts) => {
      await start(markup());
      layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });
      Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 800 });
      fonts.dispatchEvent(new Event("loadingdone"));
      expect(root().getAttribute("data-overflow")).toBe("true");

      expect(fonts.deliveries).toBe(1);
      controller()?.disconnect();
      const writes = vi.spyOn(root(), "setAttribute");
      fonts.dispatchEvent(new Event("loadingdone"));
      fonts.dispatchEvent(new Event("loadingerror"));
      expect(fonts.deliveries).toBe(1);
      expect(writes).not.toHaveBeenCalled();
      writes.mockRestore();
    });
  });

  it("re-measures a retained viewport when orientation changes", async () => {
    await start(markup());
    for (const [key, value] of Object.entries({
      scrollHeight: 200,
      clientHeight: 200,
      scrollTop: 0,
      scrollWidth: 800,
      clientWidth: 200,
      scrollLeft: 300,
    })) {
      Object.defineProperty(viewport(), key, { configurable: true, value });
    }
    window.dispatchEvent(new Event("resize"));
    expect(root().getAttribute("data-overflow")).toBe("false");

    root().setAttribute("data-stimeo--scroll-area-orientation-value", "horizontal");
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    ) as ScrollAreaController | null;
    controller?.orientationValueChanged();

    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(root().getAttribute("data-scroll")).toBe("middle");
  });

  it("reports logical progress from start to end in a horizontal RTL viewport", async () => {
    await start(
      markup().replace(
        'data-stimeo--scroll-area-orientation-value="vertical"',
        'data-stimeo--scroll-area-orientation-value="horizontal"',
      ),
    );
    viewport().style.direction = "rtl";
    for (const [key, value] of Object.entries({
      scrollWidth: 800,
      clientWidth: 200,
      scrollLeft: -300,
    })) {
      Object.defineProperty(viewport(), key, { configurable: true, value });
    }
    window.dispatchEvent(new Event("resize"));

    expect(root().getAttribute("data-scroll")).toBe("middle");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0.5");

    Object.defineProperty(viewport(), "scrollLeft", { configurable: true, value: -600 });
    viewport().dispatchEvent(new Event("scroll"));
    await tick();
    expect(root().getAttribute("data-scroll")).toBe("end");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("1");
  });

  it("dispatches reach once per edge arrival", async () => {
    await start(markup());
    const edges: string[] = [];
    root().addEventListener("stimeo--scroll-area:reach", (event) => {
      edges.push((event as CustomEvent<{ edge: string }>).detail.edge);
    });
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 }); // start
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 300 }); // middle (no edge)
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 600 }); // end
    expect(edges).toEqual(["start", "end"]);
  });

  it("keeps the last reached edge when a later viewport target is added", async () => {
    await start(markup());
    const edges: string[] = [];
    root().addEventListener("stimeo--scroll-area:reach", (event) => {
      edges.push((event as CustomEvent<{ edge: string }>).detail.edge);
    });
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(edges).toEqual(["start"]);

    const later = document.createElement("div");
    later.setAttribute("data-stimeo--scroll-area-target", "viewport");
    root().append(later);
    await tick();

    expect(root().getAttribute("data-scroll")).toBe("start");
    expect(edges).toEqual(["start"]);
  });

  it("dispatches reach again only after leaving and re-entering an edge", async () => {
    await start(markup());
    const edges: string[] = [];
    root().addEventListener("stimeo--scroll-area:reach", (event) => {
      edges.push((event as CustomEvent<{ edge: string }>).detail.edge);
    });

    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 300 });
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });

    expect(edges).toEqual(["start", "start"]);
  });

  it("publishes finite zero progress when there is no scroll range", async () => {
    await start(markup());
    layout({ scrollHeight: 200, clientHeight: 200, scrollTop: 0 });

    expect(root().getAttribute("data-scroll")).toBe("start");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0");
  });

  it.each([
    [
      "vertical overflow first when both axes overflow at different positions",
      { scrollHeight: 800, clientHeight: 200, scrollTop: 600, scrollWidth: 800, clientWidth: 200 },
      "end",
      "1",
    ],
    [
      "horizontal overflow when the vertical axis fits",
      { scrollHeight: 200, clientHeight: 200, scrollTop: 0, scrollWidth: 800, clientWidth: 200 },
      "middle",
      "0.5",
    ],
  ])("uses %s for orientation=both", async (_name, geometry, position, progress) => {
    await start(
      markup().replace(
        'data-stimeo--scroll-area-orientation-value="vertical"',
        'data-stimeo--scroll-area-orientation-value="both"',
      ),
    );
    for (const [key, value] of Object.entries({ ...geometry, scrollLeft: 300 })) {
      Object.defineProperty(viewport(), key, { configurable: true, value });
    }
    window.dispatchEvent(new Event("resize"));

    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(root().getAttribute("data-scroll")).toBe(position);
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe(progress);
  });

  it("stops reacting to resizes after disconnect", async () => {
    await start(markup());
    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 }); // fits
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    );
    controller?.disconnect();
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 }); // would overflow
    expect(root().hasAttribute("data-overflow")).toBe(false);
    expect(viewport().hasAttribute("tabindex")).toBe(false);
  });

  it("releases its window and font subscriptions on disconnect", async () => {
    await withDocumentFonts(async (fonts) => {
      const windowReleases = vi.spyOn(window, "removeEventListener");
      try {
        await start(markup());
        fonts.dispatchEvent(new Event("loadingdone"));
        fonts.dispatchEvent(new Event("loadingerror"));
        expect(fonts.deliveries).toBe(2);

        controller()?.disconnect();
        fonts.dispatchEvent(new Event("loadingdone"));
        fonts.dispatchEvent(new Event("loadingerror"));

        expect(windowReleases).toHaveBeenCalledWith("resize", expect.any(Function));
        expect(fonts.deliveries).toBe(2);
      } finally {
        windowReleases.mockRestore();
      }
    });
  });

  it("keeps its window and font subscriptions through turbo:before-cache", async () => {
    await withDocumentFonts(async (fonts) => {
      const windowReleases = vi.spyOn(window, "removeEventListener");
      try {
        await start(markup());
        layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });

        document.dispatchEvent(new Event("turbo:before-cache"));
        Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 800 });
        fonts.dispatchEvent(new Event("loadingdone"));
        expect(root().getAttribute("data-overflow")).toBe("true");
        Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
        fonts.dispatchEvent(new Event("loadingerror"));
        expect(root().getAttribute("data-overflow")).toBe("false");

        expect(windowReleases).not.toHaveBeenCalledWith("resize", expect.any(Function));
        expect(fonts.deliveries).toBe(2);
      } finally {
        windowReleases.mockRestore();
      }
    });
  });

  it("disconnects every mutation observer it opened when disconnected", async () => {
    const observes = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnects = vi.spyOn(MutationObserver.prototype, "disconnect");
    observes.mockClear();
    try {
      await start(`
        <span id="log-label">Updates</span>
        <div data-controller="stimeo--scroll-area">
          <div data-stimeo--scroll-area-target="viewport" aria-labelledby="log-label"></div>
        </div>
      `);
      const label = document.getElementById("log-label");
      const opened = observes.mock.contexts.filter((_, index) => {
        const [target, options] = observes.mock.calls[index] ?? [];
        return (
          target === viewport() ||
          target === label ||
          (target === document.documentElement && options?.attributeFilter?.includes("id"))
        );
      });
      expect(opened).toHaveLength(3);

      controller()?.disconnect();

      for (const observer of opened) expect(disconnects.mock.contexts).toContain(observer);
    } finally {
      observes.mockRestore();
      disconnects.mockRestore();
    }
  });

  it("removes the tabindex/role it added when disconnected (no Turbo residue)", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 }); // overflow → attrs added
    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().getAttribute("role")).toBe("region");
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    );
    controller?.disconnect();
    expect(viewport().hasAttribute("tabindex")).toBe(false);
    expect(viewport().hasAttribute("role")).toBe(false);
  });

  it("restores authored host hooks when disconnected", async () => {
    await start(`
      <div data-controller="stimeo--scroll-area"
           data-overflow="authored" data-scroll="authored"
           style="--stimeo--scroll-progress: 0.25">
        <div data-stimeo--scroll-area-target="viewport" aria-label="Log output"></div>
      </div>
    `);
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 600 });
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    );
    controller?.disconnect();

    expect(root().getAttribute("data-overflow")).toBe("authored");
    expect(root().getAttribute("data-scroll")).toBe("authored");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("0.25");
  });

  it("keeps every borrowed hook through turbo:before-cache and keeps measuring", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 600 });

    document.dispatchEvent(new Event("turbo:before-cache"));

    expect(viewport().getAttribute("tabindex")).toBe("0");
    expect(viewport().getAttribute("role")).toBe("region");
    expect(root().getAttribute("data-overflow")).toBe("true");
    expect(root().getAttribute("data-scroll")).toBe("end");
    expect(root().style.getPropertyValue("--stimeo--scroll-progress")).toBe("1");

    Object.defineProperty(viewport(), "scrollHeight", { configurable: true, value: 150 });
    viewport().append(document.createElement("button"));
    await tick();
    expect(root().getAttribute("data-overflow")).toBe("false");
    expect(viewport().hasAttribute("tabindex")).toBe(false);
  });

  it("preserves a consumer-provided role/tabindex it did not add", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--scroll-area">
        <div data-stimeo--scroll-area-target="viewport" role="log" tabindex="0"
             aria-label="Log output"></div>
      </div>`;
    application = Application.start();
    application.register("stimeo--scroll-area", ScrollAreaController);
    await tick();
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--scroll-area",
    );
    controller?.disconnect();
    // The controller never added these, so it must not strip them.
    expect(viewport().getAttribute("role")).toBe("log");
    expect(viewport().getAttribute("tabindex")).toBe("0");
  });

  it("keeps a role the page wrote over the region once the content fits", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    expect(viewport().getAttribute("role")).toBe("region");
    viewport().setAttribute("role", "log");
    layout({ scrollHeight: 801, clientHeight: 200, scrollTop: 0 });

    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("role")).toBe("log");
  });

  it("keeps a role the page wrote over the region on disconnect", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    viewport().setAttribute("role", "log");
    layout({ scrollHeight: 801, clientHeight: 200, scrollTop: 0 });

    controller()?.disconnect();

    expect(viewport().getAttribute("role")).toBe("log");
  });

  it("keeps a role the page wrote over the region on a restored viewport", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    viewport().setAttribute("role", "log");
    application = await restoreFromCache(application, (restored) => {
      for (const [key, value] of Object.entries({
        scrollHeight: 800,
        clientHeight: 200,
        scrollTop: 0,
      })) {
        Object.defineProperty(viewport(), key, { configurable: true, value });
      }
      restored.register("stimeo--scroll-area", ScrollAreaController);
    });
    expect(viewport().getAttribute("role")).toBe("log");

    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });

    expect(viewport().getAttribute("role")).toBe("log");
    expect(
      viewport()
        .getAttributeNames()
        .filter((name) => name.endsWith("-lease")),
    ).toEqual([]);
  });

  it.each(["the page that stays", "a restored page"])(
    "treats a region role the page writes back over its own as the one it wrote, on %s",
    async (where) => {
      // The role is the lease's while it holds the value the lease wrote, whoever wrote it
      // last; the restored page inherits that from the record, as the page that stays does.
      await start(markup());
      layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
      viewport().setAttribute("role", "log");
      if (where === "a restored page") {
        application = await restoreFromCache(application, (restored) => {
          for (const [key, value] of Object.entries({
            scrollHeight: 800,
            clientHeight: 200,
            scrollTop: 0,
          })) {
            Object.defineProperty(viewport(), key, { configurable: true, value });
          }
          restored.register("stimeo--scroll-area", ScrollAreaController);
        });
      }
      viewport().setAttribute("role", "region");

      layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 });

      expect(viewport().hasAttribute("role")).toBe(false);
    },
  );

  it("has no machine-detectable a11y violations", async () => {
    await start(markup());
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    await expectNoA11yViolations(root());
  });

  // --- Speech-order check -----------------------------------------------------

  it("announces the scroll region by its name once it overflows", async () => {
    await start(markup("<p>only content</p>"));
    layout({ scrollHeight: 800, clientHeight: 200, scrollTop: 0 });
    // The named region the controller exposes for keyboard reach must announce.
    const phrases = await captureSpeech({ container: root(), steps: 1 });
    expect(phrases).toEqual(["region, Log output", "paragraph"]);
  });

  it("exposes no region role before it overflows", async () => {
    await start(markup("<p>only content</p>"));
    layout({ scrollHeight: 150, clientHeight: 200, scrollTop: 0 }); // fits → no region
    const phrases = await captureSpeech({ container: root(), steps: 1 });
    // The simulated speech keeps the viewport's name and paragraph but omits
    // the region role when the content fits.
    expect(phrases).toEqual(["Log output", "paragraph"]);
  });
});
