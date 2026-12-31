import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerStimeo } from "../src/index";
import { byId } from "./helpers/dom";
import { KINDS, type LayerKind } from "./helpers/escape_kinds";
import { typeKey } from "./helpers/keyboard";
import { DISMISSALS, dismissNotice } from "./helpers/notice_kinds";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { delay, tick } from "./helpers/timing";

/*
 * A notice dismissed inside an open layer takes itself away and nothing else: focus stays in
 * the innermost layer around it, on the next stop, the previous one or what opened the layer.
 * Several of these layers close when focus leaves them, so a move to the page outside would
 * close two levels for one press.
 */

/** A layer a notice can sit in, with where focus goes when no stop is left beside the notice. */
interface Place extends LayerKind {
  /** The stop before the notice: `inside` unless the items of the layer are out of `Tab`. */
  previous: "out-inside" | "out-trigger";
}

const MENUS = ["menu", "menubar", "context-menu"];

const PLACES: readonly Place[] = [
  ...KINDS.filter(
    ({ kind, container }) => container && !["dialog", "toast", "dismissible"].includes(kind),
  ).map((kind) => ({
    ...kind,
    previous: MENUS.includes(kind.kind) ? ("out-trigger" as const) : ("out-inside" as const),
  })),
  {
    kind: "hover-card",
    container: true,
    markup: (p, slot) => {
      const actions = `focusin->stimeo--hover-card#open focusout->stimeo--hover-card#close`;
      return `
        <span data-controller="stimeo--hover-card" data-stimeo--hover-card-open-delay-value="0"
              data-stimeo--hover-card-close-delay-value="0">
          <a id="${p}-trigger" href="/u" data-stimeo--hover-card-target="trigger"
             aria-expanded="false" aria-controls="${p}-overlay" data-action="${actions}">@user</a>
          <div id="${p}-overlay" data-stimeo--hover-card-target="card" data-action="${actions}" hidden>
            <a id="${p}-inside" href="/u/follow">Follow</a>${slot}</div>
        </span>`;
    },
    open: (p) => byId(`${p}-trigger`).focus(),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
    previous: "out-inside",
  },
  {
    kind: "focus, without inert",
    container: true,
    markup: (p, slot) => `
      <div id="${p}-overlay" data-controller="stimeo--focus">
        <button type="button" id="${p}-trigger">First</button>
        <button type="button" id="${p}-inside">Control</button>${slot}
      </div>`,
    open: (p) => byId(`${p}-overlay`).setAttribute("data-stimeo--focus-trap-value", "true"),
    isOpen: (p) => byId(`${p}-overlay`).getAttribute("data-stimeo--focus-trap-value") === "true",
    previous: "out-inside",
  },
];

const dialog = KINDS.find(({ kind }) => kind === "dialog") as LayerKind;
const popover = PLACES.find(({ kind }) => kind === "popover") as Place;
const dropdown = PLACES.find(({ kind }) => kind === "dropdown") as Place;

const focused = () => document.activeElement?.id || document.activeElement?.localName;

describe("a notice dismissed inside an open layer", () => {
  let application: Application;

  /** Mounts `html` between two controls of the page. */
  const mount = async (html: string): Promise<void> => {
    document.body.innerHTML = `
      <button type="button" id="before">Before</button>${html}
      <button type="button" id="next">Next</button>`;
    await tick();
  };

  /** Lets the timers of a layer that closes on a delay run. */
  const settle = () => delay(5);

  beforeEach(() => {
    application = Application.start();
    registerStimeo(application);
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    document.body.style.overflow = "";
  });

  it("covers each way each notice is dismissed from its own control", () => {
    expect(DISMISSALS.map(({ kind, how }) => `${kind}: ${how}`)).toEqual([
      "toast: Escape",
      "toast: close button",
      "dismissible: Escape",
      "dismissible: close button",
      "flash: close button",
    ]);
  });

  describe.each(PLACES)("$kind", (place) => {
    /** Opens the layer with the notice, and `after`, at its end. */
    const open = async (notice: string, after = ""): Promise<void> => {
      await mount(place.markup("out", `${notice}${after}`));
      place.open("out");
      await settle();
      expect(place.isOpen("out")).toBe(true);
    };

    it.each(DISMISSALS)("stays open with focus before the $kind: $how", async (notice) => {
      await open(notice.markup("in"));
      dismissNotice("in", notice.how);
      await settle();
      expect(document.getElementById("in-overlay")).toBeNull();
      expect(place.isOpen("out")).toBe(true);
      expect(focused()).toBe(place.previous);

      typeKey(document.activeElement as Element, "Escape");
      await settle();
      expect(place.isOpen("out")).toBe(false);
    });

    it.each(DISMISSALS)("stays open with focus after the $kind: $how", async (notice) => {
      await open(notice.markup("in"), '<button type="button" id="later">Later</button>');
      dismissNotice("in", notice.how);
      await settle();
      expect(place.isOpen("out")).toBe(true);
      expect(focused()).toBe("later");
    });

    it.each(DISMISSALS)("stays open with focus on its opener: $kind, $how", async (notice) => {
      await open(notice.markup("in"));
      byId("in-inside").focus();
      byId("out-inside").remove();
      dismissNotice("in", notice.how);
      await settle();
      expect(place.isOpen("out")).toBe(true);
      expect(focused()).toBe("out-trigger");
    });
  });

  describe.each(DISMISSALS)("$kind, $how", (notice) => {
    it("leaves focus on the layer's own content when nothing in it is a Tab stop", async () => {
      await mount(popover.markup("out", notice.markup("in")));
      byId("out-overlay").tabIndex = -1;
      popover.open("out");
      byId("in-inside").focus();
      byId("out-inside").remove();
      byId("out-trigger").setAttribute("disabled", "");
      dismissNotice("in", notice.how);
      expect(popover.isOpen("out")).toBe(true);
      expect(focused()).toBe("out-overlay");
    });

    it("moves on to the layer around when the one it was in has no place for focus", async () => {
      await mount(popover.markup("out", popover.markup("mid", notice.markup("in"))));
      popover.open("out");
      popover.open("mid");
      byId("in-inside").focus();
      byId("mid-inside").remove();
      byId("mid-trigger").setAttribute("disabled", "");
      dismissNotice("in", notice.how);
      expect(popover.isOpen("mid")).toBe(false);
      expect(popover.isOpen("out")).toBe(true);
      expect(focused()).toBe("out-inside");
    });

    it("goes to the next stop of the page from outside every layer, one open or not", async () => {
      await mount(`${notice.markup("in")}<button type="button" id="after">After</button>
        ${popover.markup("out", "")}`);
      popover.open("out");
      dismissNotice("in", notice.how);
      expect(focused()).toBe("after");
    });

    it("stays in a dialog, before the notice", async () => {
      await mount(dialog.markup("out", notice.markup("in")));
      byId("out-overlay").tabIndex = -1;
      dialog.open("out");
      dismissNotice("in", notice.how);
      expect(dialog.isOpen("out")).toBe(true);
      expect(focused()).toBe("out-inside");
    });

    it("leaves focus nowhere in a dialog with nothing else in it, which stays open", async () => {
      await mount(dropdown.markup("out", dialog.markup("mid", notice.markup("in"))));
      byId("mid-overlay").tabIndex = -1;
      byId("out-overlay").tabIndex = -1;
      dropdown.open("out");
      dialog.open("mid");
      byId("in-inside").focus();
      byId("mid-inside").remove();
      dismissNotice("in", notice.how);
      expect(dialog.isOpen("mid")).toBe(true);
      expect(focused()).toBe("body");
    });
  });

  it("goes to a fallback its author declared outside the layer, which that move closes", async () => {
    const root = `<div data-stimeo--dismissible-target="root">
      <button type="button" id="close" data-action="stimeo--dismissible#dismiss">Dismiss</button></div>`;
    await mount(`<div data-controller="stimeo--dismissible">${popover.markup("out", root)}
      <button type="button" id="fallback" data-stimeo--dismissible-target="fallback">Back</button>
    </div>`);
    popover.open("out");
    byId("close").focus();
    byId("close").click();
    expect(focused()).toBe("fallback");
    expect(popover.isOpen("out")).toBe(false);
  });
});
