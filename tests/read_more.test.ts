import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReadMoreController } from "../src/controllers/read_more_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { byId, query } from "./helpers/dom";
import { FakeResizeObserver } from "./helpers/resize_observer";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents } from "./helpers/state_events";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * Behavioral tests for `ReadMoreController`: the borrowed Disclosure
 * convention (`aria-expanded` + `data-state`) and the overflow-detection that
 * hides the toggle when the text is not actually clamped.
 *
 * happy-dom returns 0 for `scrollHeight` / `clientHeight`, so overflow is
 * simulated by stubbing those getters on the content element.
 */

/** Stubs the content box so `scrollHeight > clientHeight` reflects `overflowing`. */
function stubOverflow(element: HTMLElement, overflowing: boolean): void {
  Object.defineProperty(element, "scrollHeight", {
    value: overflowing ? 200 : 50,
    configurable: true,
  });
  Object.defineProperty(element, "clientHeight", { value: 50, configurable: true });
}

/** Reports a box resize of `element` through every observer created so far. */
function resizeBox(element: Element): void {
  for (const observer of FakeResizeObserver.instances) observer.trigger(element);
}

describe("ReadMoreController", () => {
  let application: Application | undefined;

  const start = async (
    overflowing: boolean,
    options: {
      state?: "collapsed" | "expanded" | null;
      collapsedValue?: boolean;
      contentHtml?: string;
      triggerHtml?: string;
    } = {},
  ) => {
    const state = options.state === undefined ? "collapsed" : options.state;
    const stateAttribute = state ? `data-state="${state}"` : "";
    const valueAttribute =
      options.collapsedValue === undefined
        ? ""
        : `data-stimeo--read-more-collapsed-value="${String(options.collapsedValue)}"`;
    const ariaExpanded = state === "expanded" ? "true" : "false";
    document.body.innerHTML = `
      <div data-controller="stimeo--read-more" ${valueAttribute}>
        <p id="bio" data-stimeo--read-more-target="content" ${stateAttribute}>
          ${options.contentHtml ?? "A long biography that may or may not exceed its clamp."}
        </p>
        <button data-stimeo--read-more-target="trigger"
                data-action="stimeo--read-more#toggle"
                aria-expanded="${ariaExpanded}" aria-controls="bio" hidden>${
                  options.triggerHtml ?? "Read more"
                }</button>
      </div>`;
    stubOverflow(byId("bio"), overflowing);
    application = Application.start();
    application.register("stimeo--read-more", ReadMoreController);
    await tick();
  };

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
  });

  const content = () => query("[data-stimeo--read-more-target='content']");
  const trigger = () => query<HTMLButtonElement>("[data-stimeo--read-more-target='trigger']");

  /** Puts a control on each side of `button`, and notes which takes focus while it is shown. */
  const controlsAround = (button: HTMLElement) => {
    const root = query("[data-controller='stimeo--read-more']");
    root.insertAdjacentHTML("beforebegin", '<button type="button" id="previous">P</button>');
    root.insertAdjacentHTML("afterend", '<button type="button" id="next">N</button>');
    const seen: string[] = [];
    const [previous, next] = ["previous", "next"].map((id) => {
      const control = document.getElementById(id) as HTMLButtonElement;
      const state = () => (button.hidden ? "hidden" : "shown");
      control.addEventListener("focus", () => seen.push(`${id} while ${state()}`));
      return control;
    }) as [HTMLButtonElement, HTMLButtonElement];
    return { previous, next, seen };
  };

  it("shows the toggle when the text overflows its clamp", async () => {
    await start(true);
    expect(trigger().hidden).toBe(false);
    expect(content().getAttribute("data-state")).toBe("collapsed");
  });

  it("hides the toggle when the text fits (no overflow)", async () => {
    await start(false);
    expect(trigger().hidden).toBe(true);
  });

  it.each([
    [50, true],
    [51, true],
    [52, false],
  ])("with %d px of text in a 50 px box, hides the toggle: %s", async (scrollHeight, hidden) => {
    await start(true);
    Object.defineProperty(content(), "scrollHeight", { value: scrollHeight, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(trigger().hidden).toBe(hidden);
  });

  it.each(["markers", "identifier"])(
    "returns disclosure attributes on %s removal",
    async (kind) => {
      await start(true);
      const text = content();
      const button = trigger();
      button.click();
      expect(text.getAttribute("data-state")).toBe("expanded");
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(button.hidden).toBe(false);

      if (kind === "markers") {
        text.removeAttribute("data-stimeo--read-more-target");
        button.removeAttribute("data-stimeo--read-more-target");
      } else {
        query("[data-controller='stimeo--read-more']").removeAttribute("data-controller");
      }
      await tick();

      expect(text.getAttribute("data-state")).toBe("collapsed");
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.hidden).toBe(true);
    },
  );

  /** What the component writes on the content and on the trigger, whether they are targets or not. */
  const written = () => [
    byId("bio").getAttribute("data-state"),
    byId("more").getAttribute("aria-expanded"),
    byId("more").getAttribute("hidden"),
  ];
  /** Text that fits, and its trigger, as an author writes them without a state. */
  const BARE = `<p id="bio" data-stimeo--read-more-target="content">Text</p>
    <button id="more" data-stimeo--read-more-target="trigger" aria-controls="bio">More</button>`;
  const connectTo = async (html: string) => {
    document.body.innerHTML = html;
    application = Application.start();
    application.register("stimeo--read-more", ReadMoreController);
    await tick();
  };
  const stopBeingTargets = () => {
    for (const id of ["bio", "more"]) byId(id).removeAttribute("data-stimeo--read-more-target");
  };

  it("gives both targets back what they were written with where they stop being ones on the way", async () => {
    await connectTo(`<div data-controller="stimeo--read-more">${BARE}</div>`);
    expect(written()).toEqual(["collapsed", "false", ""]);
    const root = query("[data-controller]");
    const parked = document.createElement("div");
    parked.append(root);
    await tick();
    expect(document.body.contains(root)).toBe(false);
    document.body.append(root);
    stopBeingTargets();
    await tick();
    expect(written()).toEqual([null, null, null]);
  });

  it("gives them back on a restored page too, where they come behind the ones in use", async () => {
    await connectTo(`<div data-controller="stimeo--read-more">${BARE}</div>`);
    const root = query("[data-controller]");
    root.insertAdjacentHTML("afterbegin", BARE.replace(/ (id|aria-controls)="\w+"/g, ""));
    await tick();
    const html = document.body.innerHTML;
    if (application) disconnectAndStopApplication(application);
    await connectTo(html);
    expect(written()).toEqual(["collapsed", "false", ""]);
    stopBeingTargets();
    await tick();
    expect(written()).toEqual([null, null, null]);
  });

  it("expands and collapses, syncing aria-expanded and data-state", async () => {
    await start(true);
    trigger().click();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(content().getAttribute("data-state")).toBe("expanded");
    // The toggle stays visible while expanded so the user can collapse again.
    expect(trigger().hidden).toBe(false);

    trigger().click();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(content().getAttribute("data-state")).toBe("collapsed");
  });

  it("keeps the trigger visible while expanded even when the text does not overflow", async () => {
    await start(false, { state: "expanded" });

    expect(content().getAttribute("data-state")).toBe("expanded");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().hidden).toBe(false);
  });

  it("hides the trigger that collapses text that fits, once focus has gone to the next control", async () => {
    await start(false, { state: "expanded" });
    const button = trigger();
    const { next, seen } = controlsAround(button);
    button.focus();

    button.click();

    expect(content().getAttribute("data-state")).toBe("collapsed");
    expect(button.hidden).toBe(true);
    expect(document.activeElement).toBe(next);
    expect(seen).toEqual(["next while shown"]);
  });

  it("seeds a fresh render as collapsed from the default Value", async () => {
    await start(true, { state: null });

    expect(content().getAttribute("data-state")).toBe("collapsed");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("seeds a fresh render as expanded from collapsed=false", async () => {
    await start(false, { state: null, collapsedValue: false });

    expect(content().getAttribute("data-state")).toBe("expanded");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().hidden).toBe(false);
  });

  it("stays expanded on reconnect when the restored DOM reads expanded (DOM wins over Value)", async () => {
    await start(true, { state: "expanded" });

    expect(content().getAttribute("data-state")).toBe("expanded");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().hidden).toBe(false);
  });

  it("stays collapsed on reconnect when the DOM reads collapsed (DOM wins over collapsed=false)", async () => {
    await start(true, { state: "collapsed", collapsedValue: false });

    expect(content().getAttribute("data-state")).toBe("collapsed");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("reads the collapsed Value at connect only and keeps the DOM state over a later declaration", async () => {
    await start(true, { state: null, collapsedValue: false });
    const host = query("[data-controller='stimeo--read-more']");
    const reconnect = async () => {
      host.remove();
      await tick();
      document.body.append(host);
      await tick();
    };
    const events = captureStateEvents("stimeo--read-more");
    expect(content().getAttribute("data-state")).toBe("expanded");

    // A declaration rewritten after connect does not move the state, and a reconnect
    // keeps what the DOM shows rather than the new declaration.
    host.setAttribute("data-stimeo--read-more-collapsed-value", "true");
    await tick();
    expect(content().getAttribute("data-state")).toBe("expanded");
    await reconnect();
    expect(content().getAttribute("data-state")).toBe("expanded");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");

    trigger().click();
    host.setAttribute("data-stimeo--read-more-collapsed-value", "false");
    await tick();
    expect(content().getAttribute("data-state")).toBe("collapsed");
    await reconnect();
    expect(content().getAttribute("data-state")).toBe("collapsed");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");

    // Only the user's collapse moved the state.
    expect(events.names()).toEqual(["close"]);
    events.stop();
  });

  it("hands focus on before it hides the trigger, to the previous control with none behind", async () => {
    await start(true);
    const button = trigger();
    const { next, seen } = controlsAround(button);
    next.remove();
    button.focus();

    stubOverflow(content(), false);
    window.dispatchEvent(new Event("resize"));

    expect(button.hidden).toBe(true);
    expect(document.activeElement?.id).toBe("previous");
    expect(seen).toEqual(["previous while shown"]);
  });

  it("takes focus out of a trigger the page has hidden itself", async () => {
    await start(true);
    const button = trigger();
    const { next } = controlsAround(button);
    button.focus();
    button.hidden = true;
    expect(document.activeElement).toBe(button);

    stubOverflow(content(), false);
    window.dispatchEvent(new Event("resize"));

    expect(button.hidden).toBe(true);
    expect(document.activeElement).toBe(next);
  });

  it("leaves focus elsewhere alone when it hides the trigger", async () => {
    await start(true);
    controlsAround(trigger());
    document.getElementById("previous")?.focus();

    stubOverflow(content(), false);
    window.dispatchEvent(new Event("resize"));

    expect(trigger().hidden).toBe(true);
    expect(document.activeElement?.id).toBe("previous");
  });

  it("keeps the trigger shown when a listener of the focus it hands on expands the text", async () => {
    await start(true);
    const button = trigger();
    const { next } = controlsAround(button);
    next.addEventListener("focus", () => controller().toggle(), { once: true });
    button.focus();

    stubOverflow(content(), false);
    window.dispatchEvent(new Event("resize"));

    expect(content().getAttribute("data-state")).toBe("expanded");
    expect(button.hidden).toBe(false);
  });

  it("re-evaluates same-box overflow after content mutations", async () => {
    await start(false);
    expect(trigger().hidden).toBe(true);

    stubOverflow(content(), true);
    content().textContent = "A longer biography inserted by a Turbo Stream.";
    await tick();
    expect(trigger().hidden).toBe(false);

    stubOverflow(content(), false);
    content().textContent = "Short.";
    await tick();
    expect(trigger().hidden).toBe(true);
  });

  it("re-evaluates overflow when descendant media loads", async () => {
    await start(false, { contentHtml: `<img id="portrait" alt="" /> Biography.` });
    expect(trigger().hidden).toBe(true);

    stubOverflow(content(), true);
    byId("portrait").dispatchEvent(new Event("load"));

    expect(trigger().hidden).toBe(false);
  });

  it("re-evaluates overflow on viewport resize", async () => {
    await start(false);
    expect(trigger().hidden).toBe(true);

    stubOverflow(content(), true);
    window.dispatchEvent(new Event("resize"));
    expect(trigger().hidden).toBe(false);

    stubOverflow(content(), false);
    window.dispatchEvent(new Event("resize"));
    expect(trigger().hidden).toBe(true);
  });

  it("synchronizes targets added after connect from the retained logical state", async () => {
    document.body.innerHTML = `
      <div id="host" data-controller="stimeo--read-more"
           data-stimeo--read-more-collapsed-value="false"></div>`;
    application = Application.start();
    application.register("stimeo--read-more", ReadMoreController);
    await tick();

    const addedContent = document.createElement("p");
    addedContent.id = "late-content";
    addedContent.setAttribute("data-stimeo--read-more-target", "content");
    addedContent.setAttribute("data-state", "collapsed");
    stubOverflow(addedContent, false);
    const addedTrigger = document.createElement("button");
    addedTrigger.setAttribute("data-stimeo--read-more-target", "trigger");
    addedTrigger.setAttribute("data-action", "stimeo--read-more#toggle");
    addedTrigger.setAttribute("aria-expanded", "false");
    addedTrigger.hidden = true;
    byId("host").append(addedContent, addedTrigger);
    await tick();

    expect(addedContent.getAttribute("data-state")).toBe("expanded");
    expect(addedTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(addedTrigger.hidden).toBe(false);
  });

  it("synchronizes a content target that arrives alone after connect", async () => {
    document.body.innerHTML = `
      <div id="host" data-controller="stimeo--read-more">
        <button data-stimeo--read-more-target="trigger"
                data-action="stimeo--read-more#toggle"
                aria-expanded="false" hidden>Read more</button>
      </div>`;
    application = Application.start();
    application.register("stimeo--read-more", ReadMoreController);
    await tick();
    expect(trigger().hidden).toBe(true);

    const addedContent = document.createElement("p");
    addedContent.setAttribute("data-stimeo--read-more-target", "content");
    addedContent.setAttribute("data-state", "expanded");
    stubOverflow(addedContent, true);
    byId("host").append(addedContent);
    await tick();

    expect(addedContent.getAttribute("data-state")).toBe("collapsed");
    expect(trigger().hidden).toBe(false);
  });

  it("synchronizes a trigger target that arrives alone after connect", async () => {
    document.body.innerHTML = `
      <div id="host" data-controller="stimeo--read-more">
        <p id="bio" data-stimeo--read-more-target="content" data-state="collapsed">
          A long biography that exceeds its clamp.
        </p>
      </div>`;
    stubOverflow(byId("bio"), true);
    application = Application.start();
    application.register("stimeo--read-more", ReadMoreController);
    await tick();

    const addedTrigger = document.createElement("button");
    addedTrigger.setAttribute("data-stimeo--read-more-target", "trigger");
    addedTrigger.setAttribute("data-action", "stimeo--read-more#toggle");
    addedTrigger.setAttribute("aria-expanded", "true");
    addedTrigger.hidden = true;
    byId("host").append(addedTrigger);
    await tick();

    expect(addedTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(addedTrigger.hidden).toBe(false);
  });

  it("synchronizes a trigger that stays after an earlier one leaves", async () => {
    await start(true);
    const original = trigger();
    original.click();
    const successor = original.cloneNode(true) as HTMLButtonElement;
    successor.setAttribute("aria-expanded", "false");
    successor.hidden = true;
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(trigger()).toBe(successor);
    expect(successor.getAttribute("aria-expanded")).toBe("true");
    expect(successor.hidden).toBe(false);
  });

  it("rebinds content observation after target replacement and ignores the old target", async () => {
    await start(true);
    const oldContent = content();
    const replacement = document.createElement("p");
    replacement.id = "replacement";
    replacement.setAttribute("data-stimeo--read-more-target", "content");
    replacement.setAttribute("data-state", "expanded");
    stubOverflow(replacement, false);

    oldContent.replaceWith(replacement);
    await tick();

    expect(replacement.getAttribute("data-state")).toBe("collapsed");
    expect(trigger().hidden).toBe(true);

    stubOverflow(replacement, true);
    oldContent.textContent = "Detached content must no longer drive the controller.";
    await tick();
    expect(trigger().hidden).toBe(true);

    replacement.textContent = "The replacement now overflows.";
    await tick();
    expect(trigger().hidden).toBe(false);
  });

  it("hides a trigger that takes the place of a focused one of text that fits", async () => {
    await start(true);
    const oldTrigger = trigger();
    oldTrigger.focus();
    const replacement = document.createElement("button");
    replacement.setAttribute("data-stimeo--read-more-target", "trigger");
    replacement.setAttribute("data-action", "stimeo--read-more#toggle");
    stubOverflow(content(), false);
    oldTrigger.replaceWith(replacement);
    await tick();
    expect(replacement.hidden).toBe(true);

    replacement.hidden = false;
    oldTrigger.dispatchEvent(new FocusEvent("blur"));
    expect(replacement.hidden).toBe(false);
  });

  it("has no machine-detectable a11y violations in either state", async () => {
    await start(true);
    const noRegion = { rules: { region: { enabled: false } } };
    await expectNoA11yViolations(document.body, noRegion);
    trigger().click();
    await expectNoA11yViolations(document.body, noRegion);
  });

  it("announces the toggle's expanded state and flips it on toggle", async () => {
    await start(true);
    const before = await captureSpeech({ container: trigger(), steps: 0 });
    expect(before).toEqual(["button, Read more, not expanded"]);

    trigger().click();
    const after = await captureSpeech({ container: trigger(), steps: 0 });
    expect(after).toEqual(["button, Read more, expanded"]);
  });

  it("releases resize, mutation and load work after disconnect", async () => {
    await start(true);
    const button = trigger();
    button.focus();
    stubOverflow(content(), false);

    application?.unload("stimeo--read-more");
    content().textContent = "Short after disconnect.";
    content().dispatchEvent(new Event("load"));
    window.dispatchEvent(new Event("resize"));
    button.blur();
    await tick();

    expect(button.hidden).toBe(false);
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  const controller = () =>
    application?.getControllerForElementAndIdentifier(
      query("[data-controller='stimeo--read-more']"),
      "stimeo--read-more",
    ) as ReadMoreController;

  it("ignores a toggle called on a disconnected instance", async () => {
    await start(true);
    const instance = controller();
    const events = captureStateEvents("stimeo--read-more");
    instance.disconnect();

    instance.toggle();

    expect(content().getAttribute("data-state")).toBe("collapsed");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(events.seen).toEqual([]);
    events.stop();
  });

  it("keeps one content observation while a sync leaves the content target in place", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    await start(true);
    const onContent = () => observe.mock.calls.filter(([target]) => target === content()).length;
    expect(onContent()).toBe(1);

    controller().triggerTargetConnected();
    controller().contentTargetConnected();

    expect(onContent()).toBe(1);
    observe.mockRestore();
  });

  it("stops observing when the content target leaves while connected", async () => {
    await start(true);
    const leaving = content();
    leaving.remove();
    await tick();

    // Nothing is observed any more: the detached text and a resize leave the trigger alone.
    stubOverflow(leaving, false);
    leaving.textContent = "Detached";
    window.dispatchEvent(new Event("resize"));
    await tick();
    expect(trigger().hidden).toBe(false);
  });

  it("releases the viewport and load listeners when the content target leaves while connected", async () => {
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    try {
      await start(true);
      const onResize = added.mock.calls.find(([type]) => type === "resize")?.[1];
      expect(onResize).toBeDefined();
      const leaving = content();
      const removedFromContent = vi.spyOn(leaving, "removeEventListener");

      leaving.remove();
      await tick();

      expect(removed).toHaveBeenCalledWith("resize", onResize);
      expect(removedFromContent).toHaveBeenCalledWith("load", expect.any(Function), true);
    } finally {
      added.mockRestore();
      removed.mockRestore();
    }
  });

  it("keeps re-evaluating on viewport resizes after disconnect and connect", async () => {
    await start(true);
    const instance = controller();
    instance.disconnect();
    instance.connect();

    stubOverflow(content(), false);
    window.dispatchEvent(new Event("resize"));

    expect(trigger().hidden).toBe(true);
  });

  describe("content box", () => {
    it("re-evaluates overflow when the content box resizes", async () => {
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
      await start(false);
      expect(trigger().hidden).toBe(true);

      stubOverflow(content(), true);
      resizeBox(content());

      expect(trigger().hidden).toBe(false);
    });

    it("stops watching the box of a replaced content target", async () => {
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
      await start(true);
      const oldContent = content();
      const replacement = document.createElement("p");
      replacement.setAttribute("data-stimeo--read-more-target", "content");
      stubOverflow(replacement, false);
      oldContent.replaceWith(replacement);
      await tick();
      expect(trigger().hidden).toBe(true);

      stubOverflow(replacement, true);
      resizeBox(oldContent);
      expect(trigger().hidden).toBe(true);

      resizeBox(replacement);
      expect(trigger().hidden).toBe(false);
    });

    it("disconnects its ResizeObserver on disconnect", async () => {
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
      await start(true);
      const [observer] = FakeResizeObserver.instances;
      expect(observer?.observed.has(content())).toBe(true);

      controller().disconnect();

      expect(observer?.disconnected).toBe(true);
    });
  });

  it("is a safe no-op when the content/trigger targets are absent", async () => {
    document.body.innerHTML = `<div data-controller="stimeo--read-more"></div>`;
    application = Application.start();
    application.register("stimeo--read-more", ReadMoreController);
    await tick();

    const host = query("[data-controller='stimeo--read-more']");
    const instance = application.getControllerForElementAndIdentifier(
      host,
      "stimeo--read-more",
    ) as ReadMoreController;
    expect(() => instance.toggle()).not.toThrow();
  });

  // --- Trigger labels ---

  describe("trigger labels", () => {
    const expandedLabel = (root: ParentNode = document) =>
      query("[data-stimeo--read-more-target='expandedLabel']", root);
    const collapsedLabel = (root: ParentNode = document) =>
      query("[data-stimeo--read-more-target='collapsedLabel']", root);
    /** The visibility of both halves of the pair inside the single trigger. */
    const labelVisibility = () => ({
      expanded: expandedLabel().hidden,
      collapsed: collapsedLabel().hidden,
    });

    it("shows the half that belongs to the state and hides the other, both ways", async () => {
      await start(true, {
        triggerHtml: `
          <span data-stimeo--read-more-target="collapsedLabel">Read more</span>
          <span data-stimeo--read-more-target="expandedLabel" hidden>Read less</span>`,
      });

      expect(labelVisibility()).toEqual({ expanded: true, collapsed: false });

      trigger().click();
      expect(labelVisibility()).toEqual({ expanded: false, collapsed: true });

      trigger().click();
      expect(labelVisibility()).toEqual({ expanded: true, collapsed: false });
    });

    it("overrides the authored visibility that contradicts the state, silently", async () => {
      // Which half shows is a pure function of the state, so the first reflection
      // settles it rather than reading the authored `hidden` back. Settling the
      // halves is not a move of the state, so the baseline connection says nothing.
      const capture = captureStateEvents("stimeo--read-more");
      await start(true, {
        state: "collapsed",
        triggerHtml: `
          <span data-stimeo--read-more-target="collapsedLabel" hidden>Read more</span>
          <span data-stimeo--read-more-target="expandedLabel">Read less</span>`,
      });

      expect(labelVisibility()).toEqual({ expanded: true, collapsed: false });
      expect(capture.seen).toEqual([]);
      capture.stop();
    });

    it("leaves a lone half as authored while a complete pair elsewhere moves", async () => {
      document.body.innerHTML = `
        <div data-controller="stimeo--read-more">
          <p id="paired-bio" data-stimeo--read-more-target="content" data-state="collapsed">
            A long biography that exceeds its clamp.
          </p>
          <button id="paired" data-stimeo--read-more-target="trigger"
                  data-action="stimeo--read-more#toggle"
                  aria-expanded="false" aria-controls="paired-bio">
            <span data-stimeo--read-more-target="collapsedLabel" hidden>Read more</span>
            <span data-stimeo--read-more-target="expandedLabel">Read less</span>
          </button>
        </div>
        <div data-controller="stimeo--read-more">
          <p id="lone-bio" data-stimeo--read-more-target="content" data-state="collapsed">
            Another long biography that exceeds its clamp.
          </p>
          <button id="lone" data-stimeo--read-more-target="trigger"
                  data-action="stimeo--read-more#toggle"
                  aria-expanded="false" aria-controls="lone-bio">
            <span data-stimeo--read-more-target="expandedLabel">Read less</span>
          </button>
        </div>`;
      stubOverflow(byId("paired-bio"), true);
      stubOverflow(byId("lone-bio"), true);
      application = Application.start();
      application.register("stimeo--read-more", ReadMoreController);
      await tick();

      expect(expandedLabel(byId("paired")).hidden).toBe(true);
      expect(collapsedLabel(byId("paired")).hidden).toBe(false);
      // A half with no counterpart inside its own trigger keeps what the author wrote:
      // hiding it would take the trigger's only label with it.
      expect(expandedLabel(byId("lone")).hidden).toBe(false);
    });

    it("reflects a half that arrives after connect", async () => {
      await start(true, {
        triggerHtml: `<span data-stimeo--read-more-target="collapsedLabel" hidden>Read more</span>`,
      });
      expect(collapsedLabel().hidden).toBe(true);

      const late = document.createElement("span");
      late.setAttribute("data-stimeo--read-more-target", "expandedLabel");
      late.textContent = "Read less";
      trigger().append(late);
      await tick();

      expect(labelVisibility()).toEqual({ expanded: true, collapsed: false });
    });

    it("settles the pair when the collapsed half arrives after connect", async () => {
      await start(true, {
        triggerHtml: `<span data-stimeo--read-more-target="expandedLabel">Read less</span>`,
      });
      // The pair is incomplete, so the lone half keeps what the author wrote.
      expect(expandedLabel().hidden).toBe(false);

      const late = document.createElement("span");
      late.setAttribute("data-stimeo--read-more-target", "collapsedLabel");
      late.hidden = true;
      late.textContent = "Read more";
      trigger().append(late);
      await tick();

      expect(labelVisibility()).toEqual({ expanded: true, collapsed: false });
    });
  });

  // --- State events ---

  describe("state events", () => {
    let capture: ReturnType<typeof captureStateEvents>;

    beforeEach(() => {
      capture = captureStateEvents("stimeo--read-more");
    });

    afterEach(() => {
      capture.stop();
    });

    it("reports a trigger click as user, after the state attributes are written", async () => {
      await start(true);
      const states: string[] = [];
      query("[data-controller='stimeo--read-more']").addEventListener(
        "stimeo--read-more:open",
        () => {
          states.push(
            `${content().getAttribute("data-state")} ${trigger().getAttribute("aria-expanded")}`,
          );
        },
      );

      trigger().click();

      expect(capture.names()).toEqual(["open"]);
      expect(capture.reasons()).toEqual(["user"]);
      expect(states).toEqual(["expanded true"]);
      expect(capture.seen[0]?.bubbles).toBe(true);
      expect(capture.seen[0]?.cancelable).toBe(false);

      trigger().click();
      expect(capture.names()).toEqual(["open", "close"]);
    });

    it("stays silent while connect establishes the baseline", async () => {
      const fresh = captureStateEvents("stimeo--read-more");
      await start(true, { state: "expanded" });

      expect(content().getAttribute("data-state")).toBe("expanded");
      expect(fresh.seen).toEqual([]);
      fresh.stop();
    });

    it("stays silent while a resize re-evaluates the overflow", async () => {
      await start(true);
      trigger().click();
      capture.clear();

      window.dispatchEvent(new Event("resize"));
      await tick();

      expect(capture.seen).toEqual([]);
    });
  });

  /**
   * An engine that knows the standard `line-clamp` lays the lines it hides out nowhere, so the
   * box measures as if everything fitted. It is told by the computed `continue`.
   */
  describe("text whose hidden lines no scroll metric counts", () => {
    /**
     * Stubs the engine: `scrollHeight` counts the hidden lines only while the text's own style
     * lifts the clamp, holds the box and stops transitions.
     *
     * @returns the text's own style at each reading of its lifted height
     */
    const clamp = (
      content: HTMLElement,
      computed: string,
      unclamped: number,
      overflow = "hidden",
    ): Map<string, string>[] => {
      const original = window.getComputedStyle.bind(window);
      vi.stubGlobal("getComputedStyle", (element: Element, pseudo?: string | null) => {
        const style = original(element, pseudo);
        if (element !== content) return style;
        return {
          inlineSize: "120.25px",
          blockSize: "50.5px",
          display: "flow-root",
          overflowY: overflow,
          getPropertyValue: (name: string) =>
            name === "continue" ? computed : style.getPropertyValue(name),
        };
      });
      const lifted = () => {
        const { style } = content;
        return [
          ["line-clamp", "none"],
          ["min-block-size", "50.5px"],
          ["max-block-size", "50.5px"],
          ["display", "flow-root"],
          ["transition-duration", "0s"],
          ["transition-delay", "0s"],
        ].every(
          ([name, value]) =>
            style.getPropertyValue(name as string) === value &&
            style.getPropertyPriority(name as string) === "important",
        );
      };
      const readings: Map<string, string>[] = [];
      Object.defineProperty(content, "scrollHeight", {
        configurable: true,
        get: () => {
          if (!lifted()) return 50;
          const { style } = content;
          readings.push(
            new Map(
              Array.from(style, (name) => [
                name,
                `${style.getPropertyValue(name)} ${style.getPropertyPriority(name)}`,
              ]),
            ),
          );
          return unclamped;
        },
      });
      Object.defineProperty(content, "clientHeight", { configurable: true, value: 50 });
      return readings;
    };

    /** The style writes a re-measure of the text makes. */
    const measure = (content: HTMLElement): number => {
      const writes = new MutationObserver(() => {});
      writes.observe(content, { attributes: true, attributeFilter: ["style"] });
      window.dispatchEvent(new Event("resize"));
      const count = writes.takeRecords().length;
      writes.disconnect();
      return count;
    };

    const trigger = () => query("[data-stimeo--read-more-target='trigger']");

    it.each(["collapse", "discard"])(
      "shows the trigger when the text is taller without its `continue: %s`",
      async (computed) => {
        await start(false);
        expect(trigger().hidden).toBe(true);
        clamp(byId("bio"), computed, 200);
        measure(byId("bio"));
        expect(trigger().hidden).toBe(false);
      },
    );

    it.each([
      ["as tall as", 50],
      ["a rounding pixel taller than", 51],
    ])("hides the trigger when the whole text is %s its box", async (_name, unclamped) => {
      await start(true);
      expect(trigger().hidden).toBe(false);
      clamp(byId("bio"), "collapse", unclamped);
      measure(byId("bio"));
      expect(trigger().hidden).toBe(true);
    });

    it.each(["", "auto", "-webkit-legacy"])(
      "writes nothing to text whose computed `continue` is %j",
      async (computed) => {
        await start(false);
        clamp(byId("bio"), computed, 200);
        expect(measure(byId("bio"))).toBe(0);
        expect(trigger().hidden).toBe(true);
      },
    );

    it.each(["visible", "clip"])(
      "makes text whose overflow is %s scrollable, at the width it has",
      async (overflow) => {
        await start(false);
        const readings = clamp(byId("bio"), "collapse", 200, overflow);
        measure(byId("bio"));
        expect(readings).toHaveLength(1);
        expect(readings[0]?.get("overflow")).toBe("hidden important");
        expect(readings[0]?.get("min-inline-size")).toBe("120.25px important");
        expect(readings[0]?.get("max-inline-size")).toBe("120.25px important");
        expect(trigger().hidden).toBe(false);
      },
    );

    it.each(["hidden", "auto", "scroll"])(
      "holds no width of text whose overflow is %s, which its neighbours would answer to",
      async (overflow) => {
        await start(false);
        const readings = clamp(byId("bio"), "collapse", 200, overflow);
        measure(byId("bio"));
        expect(readings).toHaveLength(1);
        expect(
          [...(readings[0]?.keys() ?? [])].filter((name) => /overflow|inline/.test(name)),
        ).toEqual([]);
        expect(trigger().hidden).toBe(false);
      },
    );

    it("writes nothing to text that overflows its box already", async () => {
      await start(false);
      clamp(byId("bio"), "collapse", 200);
      stubOverflow(byId("bio"), true);
      expect(measure(byId("bio"))).toBe(0);
      expect(trigger().hidden).toBe(false);
    });

    it("writes nothing to expanded text", async () => {
      await start(false, { state: "expanded" });
      clamp(byId("bio"), "collapse", 200);
      expect(measure(byId("bio"))).toBe(0);
      expect(trigger().hidden).toBe(false);
    });

    it("leaves text without a style attribute without one", async () => {
      await start(false);
      clamp(byId("bio"), "collapse", 200);
      expect(measure(byId("bio"))).toBeGreaterThan(0);
      expect(byId("bio").hasAttribute("style")).toBe(false);
    });

    it.each([
      ["values the measurement writes itself", "max-height: 80px; overflow: auto !important;"],
      ["an empty attribute", ""],
    ])("gives the text its own style back: %s", async (_name, style) => {
      await start(false);
      const content = byId("bio");
      content.style.cssText = style;
      if (style === "") content.setAttribute("style", "");
      const authored = content.getAttribute("style");
      clamp(content, "collapse", 200);
      expect(measure(content)).toBeGreaterThan(0);
      expect(content.getAttribute("style")).toBe(authored);
      expect(trigger().hidden).toBe(false);
    });

    it("lets the authored transition back only after the clamp has settled", async () => {
      await start(false);
      const content = byId("bio");
      content.style.cssText = "transition: all 1s;";
      clamp(content, "collapse", 200);
      const settledUnder: string[] = [];
      Object.defineProperty(content, "clientHeight", {
        configurable: true,
        get: () => {
          settledUnder.push(content.style.getPropertyValue("transition-duration"));
          return 50;
        },
      });
      measure(content);
      // The last reading lays the text out as authored, with its transitions still stopped.
      expect(content.style.getPropertyValue("line-clamp")).toBe("");
      expect(settledUnder.at(-1)).toBe("0s");
      expect(content.style.getPropertyValue("transition-duration")).not.toBe("0s");
    });
  });
});
