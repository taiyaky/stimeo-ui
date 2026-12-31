import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { registerStimeo } from "../src/index";
import { controllersMatching } from "./helpers/controller_sources";
import { byId } from "./helpers/dom";
import { KINDS } from "./helpers/escape_kinds";
import { keyEvent, press as pressKey, typeKey } from "./helpers/keyboard";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * Table-driven pair matrix for the layered-Escape contract: for every
 * (outer, inner) overlay-kind pair, an inner layer opened from within an open
 * outer layer must close on the first press (it activated last) and the outer
 * on the second — one layer per press, newest first.
 *
 * The point of the table is coverage of the *pairs nobody thinks to write by
 * hand*: an Escape bug is typically a single pair-wise hole
 * (tooltip-in-dropdown, modal-in-dropdown, …) that hand-written per-scenario
 * cases miss. Adding an overlay kind here extends the sweep automatically, and a
 * component that answers Escape on neither `KINDS` nor `NO_KIND` fails the first test.
 */

/** What gives a component the press: a layer of its own, a trap that holds one, or the key itself. */
const ANSWERS_ESCAPE = [/\bEscapeLayer\b/, /\bFocusTrap\b/, /"Escape"/];

const SAME_TRAP = "the layer of its `FocusTrap`, which `dialog` has too";

/** The components that answer Escape without a row in `KINDS`, with the reason. */
const NO_KIND: Record<string, string> = {
  "alert-dialog": SAME_TRAP,
  "command-palette": SAME_TRAP,
  confirm: SAME_TRAP,
  "date-range-picker": "drops the range picked halfway, and nothing closes",
  drawer: SAME_TRAP,
  editable: "cancels the edit of the field that has focus, and nothing closes",
  focus: SAME_TRAP,
  "pointer-drag": "cancels the drag under way, and nothing closes",
  sidebar: SAME_TRAP,
};

describe("Escape layer pair matrix (inner closes first, outer second)", () => {
  let application: Application | undefined;

  afterEach(() => {
    // A test failing before Application.start() must not cascade a second
    // exception out of teardown (masking the real cause), so guard the stop —
    // and clear the reference even when the stop itself throws, or the next
    // test's teardown would re-throw against the same dead application.
    try {
      if (application) disconnectAndStopApplication(application);
    } finally {
      application = undefined;
      document.body.innerHTML = "";
      document.body.style.overflow = "";
    }
  });

  const pressEscape = (): KeyboardEvent => {
    const event = keyEvent("Escape", { bubbles: true, cancelable: true });
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) return pressKey(active, event);
    // Body focus models a document fallback without granting an element focus.
    typeKey(document, event);
    return event;
  };

  it("has a row, or a reason without one, for every component that answers Escape", () => {
    const kinds = KINDS.map(({ kind }) => kind);
    expect([...kinds, ...Object.keys(NO_KIND)].sort()).toEqual(controllersMatching(ANSWERS_ESCAPE));
  });

  const outers = KINDS.filter((kind) => kind.container);

  for (const outer of outers) {
    for (const inner of KINDS) {
      it(`closes ${inner.kind} nested in ${outer.kind} first, ${outer.kind} second`, async () => {
        document.body.innerHTML = outer.markup("out", inner.markup("in", ""));
        application = Application.start();
        registerStimeo(application);
        await tick();

        outer.open("out");
        expect(outer.isOpen("out")).toBe(true);
        inner.open("in");
        expect(inner.isOpen("in")).toBe(true);

        const first = pressEscape();
        expect(first.defaultPrevented).toBe(true);
        expect(inner.isOpen("in")).toBe(false);
        expect(outer.isOpen("out")).toBe(true);

        const second = pressEscape();
        expect(second.defaultPrevented).toBe(true);
        expect(outer.isOpen("out")).toBe(false);
      });
    }
  }
});
