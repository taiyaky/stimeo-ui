import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  depositFocus,
  focusedOrigins,
  focusFirst,
  focusOrigin,
  holdFocus,
  isFocusLost,
  releaseFocus,
  takeDeposit,
} from "../../src/utils/focus_deposit";
import { followMorphFocus } from "../../src/utils/morph_focus";
import { byId } from "../helpers/dom";
import { recordListeners } from "../helpers/listeners";
import { separateCopy } from "../helpers/separate_copy";
import { tick } from "../helpers/timing";
import { morphContent } from "../helpers/turbo_morph";

/** Unit tests for the way back that waits while a frame loads. */
describe("focus deposit", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <turbo-frame id="outer"><turbo-frame id="frame"><button id="in"></button>
        <button id="second"></button></turbo-frame></turbo-frame>
      <button id="out"></button><div id="plain"><button id="in-plain"></button></div>`;
  });

  afterEach(() => {
    takeDeposit();
    for (const id of ["outer", "frame", "plain"]) {
      const host = document.getElementById(id);
      if (host) releaseFocus(host, false);
    }
    document.body.replaceChildren();
  });

  const active = () => document.activeElement?.id;
  const waiting = () => {
    const origins = takeDeposit();
    depositFocus(origins);
    return origins.map(({ element }) => element.id);
  };

  describe("focusOrigin", () => {
    it("records the frames around the element, innermost first, and not the element itself", () => {
      const frames = (id: string) => focusOrigin(byId(id)).frames.map(({ id: frame }) => frame);
      expect(frames("in")).toEqual(["frame", "outer"]);
      expect(frames("frame")).toEqual(["outer"]);
      expect(frames("in-plain")).toEqual([]);
      holdFocus(byId("plain"));
      expect(frames("in-plain")).toEqual(["plain"]);
    });
  });

  describe("focusedOrigins", () => {
    it("lists the focused element and the open hosts around it, and nothing on the body", () => {
      expect(focusedOrigins()).toEqual([]);
      const shadow = byId("plain").attachShadow({ mode: "open" });
      shadow.innerHTML = '<button id="deep"></button>';
      (shadow.firstElementChild as HTMLElement).focus();
      expect(focusedOrigins().map(({ id }) => id)).toEqual(["deep", "plain"]);
    });
  });

  describe("focusFirst", () => {
    it("passes over what is gone, held, unusable or refuses focus, and says it found one", () => {
      const gone = document.createElement("button");
      byId("second").toggleAttribute("disabled", true);
      byId("in-plain").focus = () => {};
      const origins = [gone, byId("second"), byId("in-plain"), byId("out"), byId("in")];
      expect(focusFirst(origins.map(focusOrigin))).toBe(true);
      expect(active()).toBe("out");
    });

    it("passes over what is not rendered", () => {
      byId("in").checkVisibility = () => false;
      expect(focusFirst(["in", "second"].map((id) => focusOrigin(byId(id))))).toBe(true);
      expect(active()).toBe("second");
    });

    it("is settled by the first place when that holds focus already", () => {
      byId("in").focus();
      expect(focusFirst(["in", "second"].map((id) => focusOrigin(byId(id))))).toBe(true);
      expect(active()).toBe("in");
    });

    it("says so when it found none", () => {
      expect(focusFirst([])).toBe(false);
      holdFocus(byId("frame"));
      expect(focusFirst([focusOrigin(byId("in"))])).toBe(false);
      expect(active()).toBe("");
    });

    it("finds a replacement by id in the innermost frame that is still there", () => {
      const origin = focusOrigin(byId("in"));
      byId("frame").innerHTML = '<b></b><button id="in" class="inner"></button>';
      expect(focusFirst([origin])).toBe(true);
      expect(document.activeElement?.className).toBe("inner");

      byId("outer").innerHTML = '<button id="in" class="outer"></button>';
      expect(focusFirst([origin])).toBe(true);
      expect(document.activeElement?.className).toBe("outer");
    });

    it("looks for an id that is no plain selector, and for none without an id", () => {
      byId("in").id = "a:b.1";
      const odd = focusOrigin(byId("a:b.1"));
      byId("second").removeAttribute("id");
      const anonymous = focusOrigin(byId("frame").lastElementChild as HTMLElement);
      byId("frame").innerHTML = '<button id="a:b.1"></button>';
      expect(focusFirst([anonymous])).toBe(false);
      expect(focusFirst([odd])).toBe(true);
      expect(active()).toBe("a:b.1");
    });

    it("settles for where a focus listener sends focus, and stops when it is superseded", () => {
      byId("in").addEventListener("focus", () => byId("out").focus());
      expect(focusFirst(["in", "second"].map((id) => focusOrigin(byId(id))))).toBe(true);
      expect(active()).toBe("out");

      expect(focusFirst([focusOrigin(byId("second"))], {}, () => true)).toBe(true);
      expect(active()).toBe("out");
    });
  });

  describe("isFocusLost", () => {
    it("is true on nothing, and where no user can be", () => {
      expect(isFocusLost()).toBe(true);
      byId("in").focus();
      expect(isFocusLost()).toBe(false);
      byId("outer").hidden = true;
      expect(isFocusLost()).toBe(true);
      byId("outer").hidden = false;
      byId("frame").toggleAttribute("inert", true);
      expect(isFocusLost()).toBe(true);
      byId("frame").removeAttribute("inert");
      byId("in").checkVisibility = () => false;
      expect(isFocusLost()).toBe(true);
    });

    it("does not count focus inside a container about to go", () => {
      byId("in").focus();
      expect(isFocusLost(byId("frame"))).toBe(true);
      expect(isFocusLost(byId("plain"))).toBe(false);
    });
  });

  describe("the wait", () => {
    it("begins only for a place a loading frame holds back", () => {
      depositFocus([focusOrigin(byId("in"))]);
      expect(waiting()).toEqual([]);
      holdFocus(byId("frame"));
      depositFocus([focusOrigin(byId("out"))]);
      expect(waiting()).toEqual([]);
      depositFocus([focusOrigin(byId("out")), focusOrigin(byId("in"))]);
      expect(waiting()).toEqual(["out", "in"]);
    });

    it("reads the frames of a place on the page anew, for a host that is no Turbo frame", () => {
      const origins = [focusOrigin(byId("in-plain"))];
      holdFocus(byId("plain"));
      depositFocus(origins);
      expect(waiting()).toEqual(["in-plain"]);
      byId("plain").innerHTML = '<button id="in-plain"></button>';
      releaseFocus(byId("plain"), true);
      expect(active()).toBe("in-plain");
    });

    it("keeps the frames of a place that has been replaced already", () => {
      const origins = [focusOrigin(byId("in"))];
      holdFocus(byId("frame"));
      byId("frame").innerHTML = '<button id="in"></button>';
      depositFocus(origins);
      releaseFocus(byId("frame"), true);
      expect(active()).toBe("in");
    });

    it("puts a later way back ahead of the one that waits", () => {
      holdFocus(byId("outer"));
      depositFocus([focusOrigin(byId("in"))]);
      depositFocus([focusOrigin(byId("second"))]);
      expect(waiting()).toEqual(["second", "in"]);
    });

    it("ends when it is taken over", () => {
      holdFocus(byId("frame"));
      depositFocus([focusOrigin(byId("in"))]);
      expect(takeDeposit().map(({ id }) => id)).toEqual(["in"]);
      expect(takeDeposit()).toEqual([]);
    });

    it.each([
      ["focus reaches an element", () => byId("out").focus(), []],
      [
        "the page is pressed",
        () => byId("plain").dispatchEvent(new Event("pointerdown", { bubbles: true })),
        [],
      ],
      [
        "focus reaches an element that keeps the event to itself",
        () => {
          byId("out").addEventListener("focusin", (event) => event.stopPropagation());
          byId("out").focus();
        },
        [],
      ],
      [
        "the page is pressed on an element that keeps the event to itself",
        () => {
          byId("out").addEventListener("pointerdown", (event) => event.stopPropagation());
          byId("out").dispatchEvent(new Event("pointerdown", { bubbles: true }));
        },
        [],
      ],
      ["Turbo replaces the page", () => render({ renderMethod: "replace" }), []],
      ["Turbo renders the page without naming how", () => render(undefined), []],
      ["Turbo morphs the page", () => render({ renderMethod: "morph" }), ["in"]],
      ["Turbo carries the frame to the next page", () => render(nextBody("frame")), ["in"]],
      [
        "Turbo carries what the frame is in",
        () => {
          byId("frame").removeAttribute("id");
          render(nextBody("outer"));
        },
        ["in"],
      ],
      [
        "Turbo carries the frame on past a preview",
        () => {
          render(nextBody("frame"));
          render(nextBody("frame"));
        },
        ["in"],
      ],
      [
        "Turbo carries the frame to a page, which leaves for one without it",
        () => {
          render(nextBody("frame"));
          render(nextBody("plain"));
        },
        [],
      ],
      ["Turbo carries another element", () => render(nextBody("plain")), []],
      [
        "Turbo carries nothing for a permanent frame without an id",
        () => {
          const next = nextBody("frame");
          byId("frame").id = "";
          render(next);
        },
        [],
      ],
      [
        "the next page has the frame, not as a permanent one",
        () => {
          const next = nextBody("frame");
          next.newBody.firstElementChild?.removeAttribute("data-turbo-permanent");
          render(next);
        },
        [],
      ],
      [
        "the next page has a permanent frame, which is none here",
        () => {
          const next = nextBody("frame");
          byId("frame").removeAttribute("data-turbo-permanent");
          render(next);
        },
        [],
      ],
    ])("and listens for as long as it lasts: %s", (_, change, left) => {
      const ledger = recordListeners();
      holdFocus(byId("frame"));
      expect(ledger.live(document)).toEqual([]);
      depositFocus([focusOrigin(byId("in"))]);
      expect(ledger.live(document).map(({ type }) => type)).toEqual([
        "focusin",
        "pointerdown",
        "turbo:before-render",
      ]);
      change();
      expect(ledger.live(document)).toHaveLength(left.length * 3);
      expect(waiting()).toEqual(left);
      takeDeposit();
      expect(ledger.live(document)).toEqual([]);
    });

    it("keeps no more of a page that leaves than what goes on to the next one", () => {
      holdFocus(byId("frame"));
      holdFocus(byId("plain"));
      depositFocus([focusOrigin(byId("in")), focusOrigin(byId("in-plain"))]);

      render(nextBody("frame"));

      const origins = takeDeposit();
      expect(origins.map(({ id }) => id)).toEqual(["in"]);
      expect(origins[0]?.frames).toEqual([byId("frame")]);
    });

    it("ends when what goes on to the next page holds it back no longer", () => {
      holdFocus(byId("outer"));
      depositFocus([focusOrigin(byId("in"))]);
      render(nextBody("frame"));
      expect(waiting()).toEqual([]);
    });

    /** Makes the element with `id` permanent, here and in the body Turbo is about to show. */
    const nextBody = (id: string) => {
      byId(id).toggleAttribute("data-turbo-permanent", true);
      const newBody = document.createElement("body");
      newBody.innerHTML = `<div id="${id}" data-turbo-permanent></div>`;
      return { renderMethod: "replace", newBody };
    };

    const render = (detail: object | undefined) =>
      document.documentElement.dispatchEvent(
        new CustomEvent("turbo:before-render", { bubbles: true, detail }),
      );
  });

  describe("holdFocus and releaseFocus", () => {
    it("takes focus out of the frame and gives it back without scrolling", () => {
      byId("in").focus();
      holdFocus(byId("frame"));
      expect(active()).toBe("");
      const options: unknown[] = [];
      const { focus } = HTMLElement.prototype;
      byId("in").focus = function (this: HTMLElement, given?: FocusOptions) {
        options.push(given);
        focus.call(this, given);
      };
      releaseFocus(byId("frame"), true);
      expect(active()).toBe("in");
      expect(options).toEqual([{ preventScroll: true }]);
      expect(waiting()).toEqual([]);
    });

    it("leaves focus on the frame itself and outside it", () => {
      byId("frame").tabIndex = -1;
      for (const id of ["frame", "out"]) {
        byId(id).focus();
        holdFocus(byId("frame"));
        expect(active()).toBe(id);
        expect(waiting()).toEqual([]);
        releaseFocus(byId("frame"), true);
        expect(active()).toBe(id);
      }
    });

    it("forgets the way back when a blur listener sends focus elsewhere", () => {
      byId("in").focus();
      byId("in").addEventListener("blur", () => byId("out").focus());
      holdFocus(byId("frame"));
      expect(active()).toBe("out");
      expect(waiting()).toEqual([]);
    });

    it("drops the way back without restoring it, unless another frame still holds it", () => {
      byId("in").focus();
      holdFocus(byId("frame"));
      releaseFocus(byId("frame"), false);
      expect(active()).toBe("");
      expect(waiting()).toEqual([]);

      byId("in").focus();
      holdFocus(byId("outer"));
      holdFocus(byId("frame"));
      releaseFocus(byId("frame"), false);
      expect(waiting()).toEqual(["in"]);
      releaseFocus(byId("outer"), true);
      expect(active()).toBe("in");
    });

    it("leaves the way back of another frame waiting", () => {
      holdFocus(byId("plain"));
      byId("in").focus();
      holdFocus(byId("frame"));
      releaseFocus(byId("plain"), true);
      expect(waiting()).toEqual(["in"]);
      releaseFocus(byId("frame"), true);
      expect(active()).toBe("in");
    });

    it("leaves focus that rests in the page without a move where it is, and forgets the way back", () => {
      byId("in").focus();
      holdFocus(byId("frame"));
      // Focus that a listener stopped from being reported.
      window.addEventListener("focusin", (event) => event.stopImmediatePropagation(), {
        capture: true,
        once: true,
      });
      byId("out").focus();
      expect(waiting()).toEqual(["in"]);
      releaseFocus(byId("frame"), true);
      expect(active()).toBe("out");
      expect(waiting()).toEqual([]);
    });

    it("lets a listener of the returned focus start a new wait", () => {
      byId("in").focus();
      holdFocus(byId("frame"));
      byId("in").addEventListener("focus", () => holdFocus(byId("frame")), { once: true });
      releaseFocus(byId("frame"), true);
      expect(active()).toBe("");
      expect(waiting()).toEqual(["in"]);
    });
  });

  describe("a focus that a morph has just taken", () => {
    /** Has a morph put the page into a container, which takes the focus off what has it. */
    const move = () => {
      const rendered = document.createElement("body");
      rendered.innerHTML = `<section>${document.body.innerHTML}</section>`;
      morphContent(document.body, rendered);
      expect(active()).toBe("");
    };
    beforeEach(followMorphFocus);

    it("is where the way back begins, and stays down until the frame is loaded", async () => {
      byId("in").focus();
      move();
      expect(focusedOrigins().map(({ id }) => id)).toEqual(["in"]);
      holdFocus(byId("frame"));
      await tick();
      expect(active()).toBe("");
      expect(waiting()).toEqual(["in"]);
      releaseFocus(byId("frame"), true);
      expect(active()).toBe("in");
    });

    it("is lost where its element is disabled meanwhile", async () => {
      byId("out").focus();
      move();
      expect(isFocusLost()).toBe(false);
      byId("out").toggleAttribute("disabled", true);
      expect(isFocusLost()).toBe(true);
      await tick();
      expect(active()).toBe("");
    });

    it("comes back outside of the frame", async () => {
      byId("out").focus();
      move();
      holdFocus(byId("frame"));
      await tick();
      expect(active()).toBe("out");
    });
  });

  it("is one deposit for separately imported copies", async () => {
    const other = await separateCopy(() => import("../../src/utils/focus_deposit"));
    byId("in").focus();
    holdFocus(byId("frame"));
    other.releaseFocus(byId("frame"), true);
    expect(active()).toBe("in");
  });
});
