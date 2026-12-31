import { Application, Controller } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isConnected, type MorphFollower } from "../../src/utils/element_morphs";
import { TabindexLoan } from "../../src/utils/tabindex_loan";
import { separateCopy } from "../helpers/separate_copy";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { morphAttributes, morphElement } from "../helpers/turbo_morph";

/**
 * Behavioral tests for {@link followElementMorphs}: which follower is asked about an element, how
 * often, and that what one morph left alone says nothing about the next.
 */
describe("the followers of the document's morphs", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const mount = (): HTMLElement => {
    document.body.innerHTML = '<p id="kept" title="page"></p>';
    return document.body.firstElementChild as HTMLElement;
  };

  /** Follows `element` alone under `name`, keeping its `title` until `state.keeps` is emptied. */
  const follow = async (name: string, element: HTMLElement) => {
    const { followElementMorphs } = await separateCopy(
      () => import("../../src/utils/element_morphs"),
    );
    const state = { keeps: ["title"] };
    const settle = vi.fn();
    const follower = vi.fn<MorphFollower>((reported) =>
      reported === element ? { keeps: state.keeps, settle } : undefined,
    );
    followElementMorphs(name, follower);
    return { state, settle, follower };
  };

  /** Morphs `element` while the page cancels the morph of it. */
  const cancelMorph = (element: HTMLElement): void => {
    element.addEventListener("turbo:before-morph-element", (event) => event.preventDefault(), {
      once: true,
    });
    morphElement(element, element.cloneNode(true) as HTMLElement);
  };

  it("asks one copy of a follower once, whichever copies follow under its name", async () => {
    const element = mount();
    const first = await follow("stimeo--copies", element);
    const second = await follow("stimeo--copies", element);

    morphAttributes(element, { title: "server" });

    expect(first.follower).toHaveBeenCalledOnce();
    expect(first.settle).toHaveBeenCalledOnce();
    expect(second.follower).not.toHaveBeenCalled();
    expect(element.title).toBe("page");
  });

  it("takes the server's value after a cancelled morph that would have kept the page's", async () => {
    const element = mount();
    const { state } = await follow("stimeo--cancelled", element);
    cancelMorph(element);
    state.keeps = [];

    morphAttributes(element, { title: "server" });

    expect(element.title).toBe("server");
  });

  it("takes the server's tabindex once a loan that outlasted a cancelled morph is returned", () => {
    const element = mount();
    const loan = new TabindexLoan("-1", "stimeo--loan");
    loan.lend(element);
    cancelMorph(element);
    loan.returnAll();

    morphAttributes(element, { tabindex: "0" });

    expect(element.getAttribute("tabindex")).toBe("0");
  });

  it("settles with the answer from before the morph where that keeps nothing", async () => {
    const element = mount();
    const { state, follower, settle } = await follow("stimeo--nothing", element);
    state.keeps = [];

    morphAttributes(element, { title: "server" });

    expect(follower).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledOnce();
  });

  it("asks again about an element whose next morph is only reported at its end", async () => {
    const element = mount();
    const { follower, settle } = await follow("stimeo--reported", element);
    const rendered = element.cloneNode(true) as HTMLElement;
    morphElement(element, rendered);

    element.dispatchEvent(
      new CustomEvent("turbo:morph-element", { bubbles: true, detail: { newElement: rendered } }),
    );

    expect(follower).toHaveBeenCalledTimes(2);
    expect(settle).toHaveBeenCalledTimes(2);
  });
});

describe("whether a controller is connected to its element", () => {
  const identifier = "stimeo--host";

  it("tells one that was unloaded from the one registered again on the same element", async () => {
    class HostController extends Controller {}
    document.body.innerHTML = `<div data-controller="${identifier}"></div>`;
    const application = Application.start();
    const current = (): Controller | null =>
      application.getControllerForElementAndIdentifier(
        document.body.firstElementChild as Element,
        identifier,
      );
    try {
      application.register(identifier, HostController);
      await vi.waitFor(() => expect(current()).not.toBeNull());
      const former = current() as Controller;
      expect(isConnected(former)).toBe(true);

      application.unload(identifier);
      expect(isConnected(former)).toBe(false);

      application.register(identifier, HostController);
      await vi.waitFor(() => expect(current()).not.toBeNull());
      expect(isConnected(current() as Controller)).toBe(true);
      expect(isConnected(former)).toBe(false);
    } finally {
      disconnectAndStopApplication(application);
      document.body.innerHTML = "";
    }
  });
});
