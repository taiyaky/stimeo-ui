import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { registerStimeo } from "../../src/index";
import { byId, query } from "../helpers/dom";
import { KINDS, type LayerKind } from "../helpers/escape_kinds";
import { keyEvent, typeKey } from "../helpers/keyboard";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/*
 * Which layer a press of Escape closes after the page rendered the outer one again: the one the
 * user opened last, as before it. Only the user puts a layer on top of the others.
 */

const kindOf = (name: string): LayerKind => {
  const kind = KINDS.find((candidate) => candidate.kind === name);
  if (!kind) throw new Error(`no kind ${name}`);
  return kind;
};
const OUTERS = [
  "navigation-menu",
  "menubar",
  "dropdown",
  "menu",
  "context-menu",
  "popover",
  "hover-card",
  "tooltip",
].map(kindOf);
/** Those with several panels, of which one is open. */
const PANELLED = ["navigation-menu", "menubar"];
const INNERS = ["dropdown", "popover", "tooltip", "dialog"].map(kindOf);

/** Presses Escape where focus is, and says whether a layer consumed the press. */
const pressEscape = (): boolean => {
  const event = keyEvent("Escape");
  typeKey(document.activeElement ?? document, event);
  return event.defaultPrevented;
};

describe("the order Escape closes layers in, across renders", () => {
  let application: Application;

  /** The outer layer with the inner one in it, or beside it where it holds no such content. */
  const render = (outer: LayerKind, inner: LayerKind | null) => {
    const page = document.createElement("main");
    page.id = "page";
    const nested = inner?.markup("in", "") ?? "";
    page.innerHTML = `<div id="place">${outer.markup("out", outer.container ? nested : "")}</div>
      <div id="next">${outer.container ? "" : nested}</div>`;
    return page;
  };
  const start = async (outer: LayerKind, inner: LayerKind | null) => {
    // Turbo would fetch the link the pointer comes to.
    document.head.innerHTML = '<meta name="turbo-prefetch" content="false">';
    document.body.replaceChildren(render(outer, inner));
    application = Application.start();
    registerStimeo(application);
    await tick();
    outer.open("out");
    inner?.open("in");
    await tick();
    expect(outer.isOpen("out")).toBe(true);
    if (inner) expect(inner.isOpen("in")).toBe(true);
  };
  const root = () => query("[data-controller]", byId("place"));

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    document.body.style.overflow = "";
  });

  /** What the page does to the outer layer while the inner one is open. */
  const RENDERS: Readonly<Record<string, (outer: LayerKind, inner: LayerKind) => void>> = {
    "a morph renders it closed again": (outer, inner) =>
      morphElement(byId("page"), render(outer, inner)),
    "a morph renders it open": (outer, inner) => {
      const page = render(outer, inner);
      query("#out-overlay", page).hidden = false;
      query("#out-trigger", page).setAttribute("aria-expanded", "true");
      morphElement(byId("page"), page);
    },
    "its trigger and its surface get another beside them": () => {
      for (const id of ["out-overlay", "out-trigger"]) {
        const more = byId(id).cloneNode() as HTMLElement;
        more.hidden = true;
        more.id = `${id}-more`;
        if (more.hasAttribute("aria-controls")) {
          more.setAttribute("aria-controls", "out-overlay-more");
        }
        byId(id).after(more);
      }
    },
    "it moves on the page": () => byId("next").append(root()),
  };
  /** Shown while the pointer is over them, which one that moves leaves behind. */
  const HOVERED = ["hover-card", "tooltip"];
  const rendersOf = (...kinds: LayerKind[]) =>
    Object.keys(RENDERS).filter(
      (what) =>
        what !== "it moves on the page" || !kinds.some(({ kind }) => HOVERED.includes(kind)),
    );

  for (const outer of OUTERS) {
    for (const inner of INNERS) {
      it.each(rendersOf(outer, inner))(
        `closes a ${inner.kind} opened over a ${outer.kind} first once %s`,
        async (what) => {
          await start(outer, inner);

          RENDERS[what]?.(outer, inner);
          await tick();
          expect([outer.isOpen("out"), inner.isOpen("in")]).toEqual([true, true]);

          expect(pressEscape()).toBe(true);
          expect([outer.isOpen("out"), inner.isOpen("in")]).toEqual([true, false]);
          expect(pressEscape()).toBe(true);
          expect(outer.isOpen("out")).toBe(false);
          expect(pressEscape()).toBe(false);
        },
      );
    }

    it.each([
      ["surface", "out-overlay", ""],
      ["trigger", "out-trigger", ""],
      ["surface and its trigger", "out-overlay", "out-trigger"],
    ])(`closes a ${outer.kind} a morph gave another %s`, async (_, ...ids) => {
      await start(outer, null);
      const former = ids.filter((id) => id).map((id) => byId(id));
      const page = render(outer, null);
      for (const id of ids.filter((id) => id)) {
        // Turbo keeps no element for one of another kind, whatever their ids.
        const own = query(`#${id}`, page);
        const next = document.createElement("section");
        for (const { name, value } of own.attributes) next.setAttribute(name, value);
        next.append(...own.childNodes);
        own.replaceWith(next);
      }

      morphElement(byId("page"), page);
      await tick();
      for (const element of former) expect(element.isConnected).toBe(false);
      // Among several panels, one that has just come starts closed.
      const isKept = ids[0] === "out-trigger" || !PANELLED.includes(outer.kind);
      expect(outer.isOpen("out")).toBe(isKept);

      expect(pressEscape()).toBe(isKept);
      expect(outer.isOpen("out")).toBe(false);
      expect(pressEscape()).toBe(false);
    });

    it(`closes a ${outer.kind} first once the user opened it again over another layer`, async () => {
      const other = kindOf("tooltip");
      await start(outer, null);
      byId("next").innerHTML = other.markup("in", "");
      await tick();
      other.open("in");
      expect(pressEscape()).toBe(true);
      expect([outer.isOpen("out"), other.isOpen("in")]).toEqual([true, false]);
      expect(pressEscape()).toBe(true);
      other.open("in");

      outer.open("out");
      expect([outer.isOpen("out"), other.isOpen("in")]).toEqual([true, true]);

      expect(pressEscape()).toBe(true);
      expect([outer.isOpen("out"), other.isOpen("in")]).toEqual([false, true]);
    });
  }

  it.each(PANELLED)("puts a %s on top again as the user goes on to another panel", async (name) => {
    const outer = kindOf(name);
    const other = kindOf("tooltip");
    await start(outer, null);
    RENDERS["its trigger and its surface get another beside them"]?.(outer, other);
    byId("out-trigger-more").hidden = false;
    byId("next").innerHTML = other.markup("in", "");
    await tick();
    other.open("in");
    expect([outer.isOpen("out"), other.isOpen("in")]).toEqual([true, true]);

    byId("out-trigger-more").focus();
    byId("out-trigger-more").click();
    expect(byId("out-overlay-more").hidden).toBe(false);
    expect(pressEscape()).toBe(true);

    expect([byId("out-overlay-more").hidden, other.isOpen("in")]).toEqual([true, true]);
  });
});
