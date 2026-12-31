import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewGuardController } from "../src/controllers/preview_guard_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { captureSpeech } from "./helpers/speech";
import {
  countConnections,
  disconnectAndStopApplication,
  restoreFromCache,
} from "./helpers/stimulus";
import { tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

const startPreview = () => document.documentElement.setAttribute("data-turbo-preview", "");
const endPreview = () => document.documentElement.removeAttribute("data-turbo-preview");
const PLACEHOLDER = 'data-stimeo--preview-guard-placeholder-value="—"';

/**
 * Behavioral tests for {@link PreviewGuardController}: hide/show driven by the
 * `html[data-turbo-preview]` attribute (watched with a MutationObserver), the two guard
 * forms `placeholder` selects, the leased inline `visibility`, the guard across Turbo's
 * cache, and the focus hand-back bookkeeping.
 *
 * happy-dom has no CSS cascade, so it neither drops focus out of a `visibility: hidden`
 * subtree nor models `!important`. Those halves need a real engine; what is asserted here
 * is the bookkeeping the controller owns either way — which element the guard recorded,
 * and whether it hands it back.
 */
describe("PreviewGuardController", () => {
  let application: Application;

  const mount = async (attrs = "", html = "¥123,456") => {
    document.body.innerHTML = `<span id="g" data-controller="stimeo--preview-guard" ${attrs}>${html}</span>`;
    application = Application.start();
    application.register("stimeo--preview-guard", PreviewGuardController);
    await tick();
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    endPreview();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    endPreview();
    vi.restoreAllMocks();
  });

  const el = () => query("#g");
  const record = (name: "hide" | "show") => {
    const details: unknown[] = [];
    el().addEventListener(`stimeo--preview-guard:${name}`, (e) =>
      details.push((e as CustomEvent).detail),
    );
    return details;
  };
  /**
   * Takes the element out and puts it back — Stimulus disconnects and reconnects the same
   * instance. `between` runs on the detached node, where value callbacks cannot reach it.
   */
  const moveInPage = async (between?: (node: HTMLElement) => void) => {
    const node = el();
    node.remove();
    await tick();
    between?.(node);
    document.body.append(node);
    await tick();
  };

  it("hides the element while a Turbo preview is on screen", async () => {
    await mount();
    const hides = record("hide");
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);

    startPreview();
    await tick();
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
    expect(el().style.visibility).toBe("hidden");
    expect(hides).toEqual([{}]);
  });

  it("restores the element when the preview clears", async () => {
    await mount();
    const shows = record("show");
    startPreview();
    await tick();

    endPreview();
    await tick();
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
    expect(el().style.visibility).toBe("");
    expect(shows).toEqual([{}]);
  });

  it("takes the placeholder's place in the element when one is declared", async () => {
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    expect(el().textContent).toBe("—");
    expect(el().style.visibility).toBe(""); // content swap, not visibility

    endPreview();
    await tick();
    expect(el().textContent).toBe("¥123,456"); // original restored
  });

  it("puts the displaced child markup back intact", async () => {
    await mount(PLACEHOLDER, "<strong>¥</strong>123,456");
    startPreview();
    await tick();
    expect(el().textContent).toBe("—");

    endPreview();
    await tick();
    expect(el().innerHTML).toBe("<strong>¥</strong>123,456");
  });

  it("hides immediately when connected during a preview", async () => {
    startPreview();
    await mount();
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
    expect(el().style.visibility).toBe("hidden");
  });

  it("clears a guarded hook it finds already on the element", async () => {
    // A snapshot frozen mid-guard carries the flag, and nothing in the DOM says what was
    // underneath it — so the connection that finds it starts from unguarded.
    await mount('data-preview-hidden="true"');
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
  });

  it("gives an authored visibility back, not the empty string", async () => {
    await mount('style="visibility: collapse"');
    startPreview();
    await tick();
    expect(el().style.visibility).toBe("hidden");

    endPreview();
    await tick();
    expect(el().style.visibility).toBe("collapse");
  });

  it("leaves a visibility the consumer wrote while guarded alone", async () => {
    await mount('style="visibility: visible"');
    startPreview();
    await tick();
    el().style.visibility = "collapse"; // the consumer takes the declaration over

    endPreview();
    await tick();
    expect(el().style.visibility).toBe("collapse");
  });

  it("follows a placeholder changed while the guard is up", async () => {
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    expect(el().textContent).toBe("—");

    el().setAttribute("data-stimeo--preview-guard-placeholder-value", "···");
    await tick();
    expect(el().textContent).toBe("···");

    endPreview();
    await tick();
    expect(el().textContent).toBe("¥123,456"); // still the original underneath
  });

  it("switches guard form when the placeholder is emptied while the guard is up", async () => {
    await mount(PLACEHOLDER);
    startPreview();
    await tick();

    el().setAttribute("data-stimeo--preview-guard-placeholder-value", "");
    await tick();
    expect(el().textContent).toBe("¥123,456"); // content back
    expect(el().style.visibility).toBe("hidden"); // …and hidden instead

    endPreview();
    await tick();
    expect(el().style.visibility).toBe("");
  });

  it("does not re-announce the guard when the placeholder changes", async () => {
    // `hide` reports that the guard went up, and re-forming it does not put it back up.
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    const hides = record("hide");
    const shows = record("show");

    el().setAttribute("data-stimeo--preview-guard-placeholder-value", "···");
    await tick();
    el().setAttribute("data-stimeo--preview-guard-placeholder-value", "");
    await tick();

    expect(hides).toEqual([]);
    expect(shows).toEqual([]);
  });

  it("does not put the held content back for a stand-in text change", async () => {
    await mount(PLACEHOLDER, "<strong>¥</strong>123,456");
    startPreview();
    await tick();

    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) for (const node of r.addedNodes) added.push(node.textContent ?? "");
    });
    observer.observe(el(), { childList: true });

    el().setAttribute("data-stimeo--preview-guard-placeholder-value", "···");
    await tick();
    observer.disconnect();

    expect(added).toEqual(["···"]); // only the new stand-in, never the held subtree
  });

  it("ignores a placeholder changed while no guard is up", async () => {
    await mount(PLACEHOLDER);
    el().setAttribute("data-stimeo--preview-guard-placeholder-value", "···");
    await tick();
    expect(el().textContent).toBe("¥123,456");
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
  });

  it("keeps the guard up through turbo:before-cache while the preview is on screen", async () => {
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    const shows = record("show");
    expect(el().textContent).toBe("—");

    // Turbo dispatches it on pages that stay as well, where the stale value must not flash.
    document.dispatchEvent(new Event("turbo:before-cache"));
    expect(el().textContent).toBe("—");
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
    expect(shows).toEqual([]);

    endPreview();
    await tick();
    expect(el().textContent).toBe("¥123,456");
    expect(shows).toEqual([{}]);
  });

  it("records the content a placeholder displaces until the guard comes down", async () => {
    await mount(PLACEHOLDER, "<strong>¥</strong>123,456");
    startPreview();
    await tick();
    expect(el().getAttribute("data-stimeo--preview-guard-content")).toBe(
      JSON.stringify("<strong>¥</strong>123,456"),
    );

    endPreview();
    await tick();
    expect(el().hasAttribute("data-stimeo--preview-guard-content")).toBe(false);
  });

  it("puts back the content a page restored while guarded had displaced", async () => {
    await mount(PLACEHOLDER, "<strong>¥</strong>123,456");
    startPreview();
    await tick();

    // The copy is taken while guarded; the restored page is rendered with no preview on
    // screen, before its controllers connect.
    const restoring = restoreFromCache(application, (restored) =>
      restored.register("stimeo--preview-guard", PreviewGuardController),
    );
    endPreview();
    application = await restoring;

    expect(el().innerHTML).toBe("<strong>¥</strong>123,456");
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
    expect(el().hasAttribute("data-stimeo--preview-guard-content")).toBe(false);
  });

  it("drops the hook and leaves the content for a record that is not JSON", async () => {
    await mount(
      `${PLACEHOLDER} data-preview-hidden="true" data-stimeo--preview-guard-content="{"`,
      "—",
    );
    expect(el().textContent).toBe("—");
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
    expect(el().hasAttribute("data-stimeo--preview-guard-content")).toBe(false);
  });

  it("gives a page restored while guarded in the visibility form its authored visibility back", async () => {
    await mount('style="visibility: collapse"');
    startPreview();
    await tick();
    expect(el().style.visibility).toBe("hidden");

    const restoring = restoreFromCache(application, (restored) =>
      restored.register("stimeo--preview-guard", PreviewGuardController),
    );
    endPreview();
    application = await restoring;

    expect(el().style.visibility).toBe("collapse");
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
    expect(
      el()
        .getAttributeNames()
        .filter((name) => name.endsWith("-lease")),
    ).toEqual([]);
  });

  describe("a Turbo morph into a copy of the page taken while guarded", () => {
    /** The element as a copy of the page carries it while the guard is up. */
    const guardedCopy = async (): Promise<HTMLElement> => {
      startPreview();
      await tick();
      const copy = el().cloneNode(true) as HTMLElement;
      expect(copy.getAttribute("data-preview-hidden")).toBe("true");
      return copy;
    };
    const leftovers = () =>
      el()
        .getAttributeNames()
        .filter((name) => /-(?:lease|content|hidden)$/.test(name));

    it.each([
      ["none", "", ""],
      ["its author's", 'style="visibility: collapse"', "collapse"],
    ])(
      "shows an element whose guard has come down, with %s visibility",
      async (_, attrs, shown) => {
        await mount(attrs);
        const copy = await guardedCopy();
        endPreview();
        await tick();
        const shows = record("show");

        morphElement(el(), copy);
        expect(el().style.visibility).toBe("hidden");
        await tick();

        expect(el().style.visibility).toBe(shown);
        expect(leftovers()).toEqual([]);
        expect(shows).toEqual([]);
      },
    );

    it("puts back the content the copy's placeholder displaced", async () => {
      await mount(PLACEHOLDER, "<strong>¥123</strong>,456");
      const copy = await guardedCopy();
      endPreview();
      await tick();

      morphElement(el(), copy);
      expect(el().textContent).toBe("—");
      await tick();

      expect(el().innerHTML).toBe("<strong>¥123</strong>,456");
      expect(leftovers()).toEqual([]);
    });

    it("guards the content of the copy, not its placeholder, when a preview begins with it", async () => {
      await mount(PLACEHOLDER, "<strong>¥123</strong>,456");
      const copy = await guardedCopy();
      endPreview();
      await tick();
      const hides = record("hide");

      morphElement(el(), copy);
      startPreview();
      await tick();
      expect(el().textContent).toBe("—");
      expect(hides).toEqual([{}]);
      endPreview();
      await tick();

      expect(el().innerHTML).toBe("<strong>¥123</strong>,456");
      expect(leftovers()).toEqual([]);
    });

    it.each([
      ["visibility", ""],
      ["placeholder", PLACEHOLDER],
    ])("keeps the guard up through it while the preview is on screen: %s", async (_, attrs) => {
      await mount(attrs, "<strong>¥123</strong>,456");
      const copy = await guardedCopy();
      const hides = record("hide");

      morphElement(el(), copy);
      await tick();
      expect(el().getAttribute("data-preview-hidden")).toBe("true");
      expect(attrs ? el().textContent : el().style.visibility).toBe(attrs ? "—" : "hidden");
      // The record goes on naming what the placeholder displaced, for a copy taken now.
      const content = "data-stimeo--preview-guard-content";
      expect(el().getAttribute(content)).toBe(copy.getAttribute(content));
      expect(hides).toEqual([]);
      endPreview();
      await tick();

      expect(el().innerHTML).toBe("<strong>¥123</strong>,456");
      expect(el().style.visibility).toBe("");
      expect(leftovers()).toEqual([]);
    });
  });

  it.each([
    ["visibility", ""],
    ["placeholder", PLACEHOLDER],
  ])("keeps the guard up on an element a Turbo morph moved: %s", async (_, attrs) => {
    await mount(attrs);
    startPreview();
    await tick();
    const [guarded, hides] = [el(), record("hide")];
    const connections = countConnections(PreviewGuardController);

    const rendered = document.createElement("body");
    rendered.innerHTML = `<section><span id="g" data-controller="stimeo--preview-guard" ${attrs}>¥123,456</span></section>`;
    morphElement(document.body, rendered);
    expect(guarded.parentElement?.localName).toBe("section");
    expect(guarded.hasAttribute("data-preview-hidden")).toBe(false);
    await tick();

    expect(connections()).toEqual([1, 1]);
    expect(el()).toBe(guarded);
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
    expect(attrs ? el().textContent : el().style.visibility).toBe(attrs ? "—" : "hidden");
    expect(hides).toEqual([]);
    endPreview();
    await tick();
    expect([el().textContent, el().style.visibility]).toEqual(["¥123,456", ""]);
  });

  it("does not touch an element it never guarded on turbo:before-cache", async () => {
    await mount('style="visibility: collapse"');

    document.dispatchEvent(new Event("turbo:before-cache"));
    expect(el().style.visibility).toBe("collapse");
  });

  it("keeps the guard across an in-page move, so no stale value flashes", async () => {
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    const node = el();

    node.remove(); // Stimulus disconnects; teardown leaves the guard as it is
    await tick();
    expect(node.textContent).toBe("—");
  });

  it("still reports the guard after an in-page move puts the element back", async () => {
    // The same instance comes back still guarding, so the hook has to keep describing it —
    // a consumer stylesheet reading it would otherwise drop the guarded look mid-preview.
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    const hides = record("hide");

    await moveInPage();
    expect(el().textContent).toBe("—");
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
    expect(hides).toEqual([]); // the guard never came down, so nothing to announce
  });

  it("still reports the guard after an in-page move in the visibility form", async () => {
    await mount();
    startPreview();
    await tick();

    await moveInPage();
    expect(el().style.visibility).toBe("hidden");
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
  });

  it("follows a placeholder changed while the element was detached", async () => {
    // The value callback runs before `connect()` and has no connection to act on, so the
    // reconnect is what has to read the current declaration.
    await mount(PLACEHOLDER);
    startPreview();
    await tick();

    await moveInPage((node) => {
      node.setAttribute("data-stimeo--preview-guard-placeholder-value", "···");
    });
    expect(el().textContent).toBe("···");
    expect(el().getAttribute("data-preview-hidden")).toBe("true");
  });

  it("comes down on reconnect when the preview ended while the element was detached", async () => {
    await mount(PLACEHOLDER);
    startPreview();
    await tick();
    const shows = record("show");

    await moveInPage(endPreview);
    expect(el().textContent).toBe("¥123,456");
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
    expect(shows).toEqual([{}]);
  });

  it("leaves an unguarded element alone across an in-page move", async () => {
    await mount();
    await moveInPage();
    expect(el().hasAttribute("data-preview-hidden")).toBe(false);
    expect(el().style.visibility).toBe("");
  });

  it("stops observing on disconnect", async () => {
    await mount();
    const node = el();
    node.remove();
    await tick();

    startPreview();
    await tick();
    expect(node.hasAttribute("data-preview-hidden")).toBe(false); // observer severed
  });

  it("hands focus back to the descendant the guard took it from", async () => {
    await mount(PLACEHOLDER, '<button id="b">¥123,456</button>');
    query("#b").focus();
    const focus = vi.spyOn(query("#b"), "focus");
    startPreview();
    await tick();
    // happy-dom keeps no CSS cascade, so stand in for the drop a real engine performs.
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    endPreview();
    await tick();
    expect(document.activeElement).toBe(query("#b"));
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  });

  it("hands focus back to the element itself when it held it", async () => {
    await mount('tabindex="0"');
    el().focus();
    startPreview();
    await tick();
    (document.activeElement as HTMLElement | null)?.blur();

    endPreview();
    await tick();
    expect(document.activeElement).toBe(el());
  });

  it("does not chase focus that was never inside the element", async () => {
    await mount();
    document.body.insertAdjacentHTML("beforeend", '<button id="outside">x</button>');
    query("#outside").focus();
    startPreview();
    await tick();
    (document.activeElement as HTMLElement | null)?.blur(); // something else drops focus

    endPreview();
    await tick();
    expect(document.activeElement).toBe(document.body); // not ours to hand back
  });

  it("leaves focus resting outside the element alone", async () => {
    await mount();
    document.body.insertAdjacentHTML("beforeend", '<button id="outside">x</button>');
    const outside = query("#outside");
    outside.focus();

    startPreview();
    await tick();
    endPreview();
    await tick();
    expect(document.activeElement).toBe(outside);
  });

  it("has no a11y violations", async () => {
    await mount();
    await expectNoA11yViolations(el());
  });

  it("reads the owned preview placeholder and restores the consumer text", async () => {
    await mount('data-stimeo--preview-guard-placeholder-value="Balance unavailable"', "Balance 42");
    const original = await captureSpeech({ container: el(), steps: 0 });
    startPreview();
    await tick();
    const placeholder = await captureSpeech({ container: el(), steps: 0 });
    endPreview();
    await tick();
    const restored = await captureSpeech({ container: el(), steps: 0 });
    expect([original, placeholder, restored]).toEqual([
      ["Balance 42"],
      ["Balance unavailable"],
      ["Balance 42"],
    ]);
  });
});
