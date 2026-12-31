import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EscapeLayer } from "../../src/utils/escape_layer";
import { FocusTrap } from "../../src/utils/focus_trap";
import {
  dismissWithin,
  exitChecks,
  isConcealed,
  isLeaving,
  leavePlaces,
  retreatFocus,
  whileLeaving,
} from "../../src/utils/retreat_focus";
import { byId } from "../helpers/dom";

describe("isLeaving", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("answers for the element an exit check is on, for everything inside it, and for nothing else", () => {
    document.body.innerHTML = `
      <div id="root"><p id="part"><button id="inside"></button></p></div><button id="next"></button>`;
    const checks = exitChecks(byId("root"));
    const whole = () => true;
    checks.add(whole);
    expect(["root", "part", "inside", "next"].map((id) => isLeaving(byId(id)))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    checks.delete(whole);
    expect(isLeaving(byId("inside"))).toBe(false);
  });

  it("asks each check about the element itself, so an owner can answer for part of its root", () => {
    document.body.innerHTML = `
      <div id="root"><p id="going"><button id="one"></button></p><button id="two"></button></div>`;
    const checks = exitChecks(byId("root"));
    const part = (candidate: Element) => byId("going").contains(candidate);
    checks.add(part);
    expect(isLeaving(byId("one"))).toBe(true);
    expect(isLeaving(byId("two"))).toBe(false);
    checks.delete(part);
  });

  it("finds an exit check on the host of the shadow tree the element is in", () => {
    document.body.innerHTML = `<div id="host"></div>`;
    const shadow = byId("host").attachShadow({ mode: "open" });
    const inside = document.createElement("button");
    shadow.append(inside);
    const checks = exitChecks(byId("host"));
    const whole = () => true;
    checks.add(whole);
    expect(isLeaving(inside)).toBe(true);
    checks.delete(whole);
    expect(isLeaving(inside)).toBe(false);
  });

  it("is true for a subtree focus is being moved out of, and false once it has moved", () => {
    document.body.innerHTML = `
      <div id="root"><button id="close"></button></div><button id="next"></button>`;
    const seen: boolean[] = [];
    byId("next").addEventListener("focus", () => seen.push(isLeaving(byId("close"))));
    byId("close").focus();
    retreatFocus(byId("root"), null);
    expect(seen).toEqual([true]);
    expect(isLeaving(byId("close"))).toBe(false);
  });
});

describe("isConcealed", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("is true for a surface inside something hidden, and false once that is shown", () => {
    document.body.innerHTML = `<div id="place" hidden><p id="host"><b id="surface"></b></p></div>`;
    expect(isConcealed(byId("host"), byId("surface"))).toBe(true);
    byId("place").hidden = false;
    expect(isConcealed(byId("host"), byId("surface"))).toBe(false);
  });

  it("leaves out what the caller hides itself, which is the surface unless it says more", () => {
    document.body.innerHTML = `<div id="shade" hidden><b id="surface" hidden></b></div>`;
    const [shade, surface] = [byId("shade"), byId("surface")];
    expect(isConcealed(document.body, surface)).toBe(true);
    expect(isConcealed(document.body, surface, [surface, shade])).toBe(false);
    shade.hidden = false;
    expect(isConcealed(document.body, surface)).toBe(false);
    expect(isConcealed(document.body, surface, [])).toBe(true);
  });

  it("asks about the host while there is no surface", () => {
    document.body.innerHTML = `<div id="place" hidden><p id="host"></p></div><p id="other"></p>`;
    expect(isConcealed(byId("host"), null)).toBe(true);
    expect(isConcealed(byId("other"), null)).toBe(false);
  });

  it("is true for a host that has left the page, wherever its surface is", () => {
    document.body.innerHTML = `<b id="surface"></b>`;
    expect(isConcealed(document.createElement("div"), byId("surface"))).toBe(true);
  });

  it("reads exit checks and hidden hosts through a shadow boundary", () => {
    document.body.innerHTML = `<div id="host"></div>`;
    const shadow = byId("host").attachShadow({ mode: "open" });
    const surface = document.createElement("div");
    shadow.append(surface);
    expect(isConcealed(surface, surface)).toBe(false);
    byId("host").hidden = true;
    expect(isConcealed(surface, surface)).toBe(true);
    byId("host").hidden = false;
    whileLeaving([byId("host")], () => expect(isConcealed(surface, surface)).toBe(true));
    expect(isConcealed(surface, surface)).toBe(false);
  });

  it("asks an exit check about the surface, so an owner can answer for part of its root", () => {
    document.body.innerHTML = `<div id="root"><p id="going"></p><p id="staying"></p></div>`;
    const part = (candidate: Element) => candidate === byId("going");
    exitChecks(byId("root")).add(part);
    expect(isConcealed(document.body, byId("going"))).toBe(true);
    expect(isConcealed(document.body, byId("staying"))).toBe(false);
    exitChecks(byId("root")).delete(part);
  });
});

describe("whileLeaving", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("knows every root as leaving for as long as it runs, and no longer when it throws", () => {
    document.body.innerHTML = `<div id="one"></div><div id="two"></div>`;
    const leaving = () => ["one", "two"].map((id) => isLeaving(byId(id)));
    const failing = () =>
      whileLeaving([byId("one"), byId("two")], () => {
        expect(leaving()).toEqual([true, true]);
        throw new Error("listener failed");
      });
    expect(failing).toThrow("listener failed");
    expect(leaving()).toEqual([false, false]);
  });

  it("keeps an outer call over the same root in place when an inner one ends", () => {
    document.body.innerHTML = `<div id="one"></div>`;
    whileLeaving([byId("one")], () => {
      whileLeaving([byId("one")], () => {});
      expect(isLeaving(byId("one"))).toBe(true);
    });
    expect(isLeaving(byId("one"))).toBe(false);
  });
});

describe("dismissWithin", () => {
  let traps: Record<string, FocusTrap>;
  let dismissed: string[];

  /** Activates a trap on the element with `id`; closing it runs `onDismiss` after the record. */
  const trap = (id: string, onDismiss: (trap: FocusTrap) => void = (own) => own.deactivate()) => {
    const own = new FocusTrap(() => byId(id), {
      onDismiss: () => {
        dismissed.push(id);
        onDismiss(own);
      },
    });
    traps[id] = own;
    own.activate();
    return own;
  };

  beforeEach(() => {
    traps = {};
    dismissed = [];
    document.body.innerHTML = `
      <div id="place"><div id="one"><button>1</button></div><div id="two"><button>2</button></div></div>
      <div id="other"><button>3</button></div>`;
  });

  afterEach(() => {
    for (const own of Object.values(traps)) own.deactivate({ restoreFocus: false });
    document.body.replaceChildren();
  });

  it("closes the traps inside a place, the most recent first, and leaves the others active", () => {
    trap("one");
    trap("other");
    trap("two");
    dismissWithin([byId("place")]);
    expect(dismissed).toEqual(["two", "one"]);
    expect(traps.other?.active).toBe(true);
  });

  it("closes a trap whose container is the place itself, and the same trap only once", () => {
    trap("one");
    dismissWithin([null, byId("one"), undefined, byId("place")]);
    expect(dismissed).toEqual(["one"]);
  });

  it("does nothing without a trap inside: no place is known as leaving", () => {
    trap("other");
    dismissWithin([byId("place"), null]);
    expect(dismissed).toEqual([]);
    expect(isLeaving(byId("place"))).toBe(false);
  });

  it("knows the places as leaving while the traps close, and a trap asked for there stays off", () => {
    const seen: boolean[] = [];
    trap("two", (own) => {
      own.deactivate();
      seen.push(isLeaving(byId("place")), trap("one").active);
    });
    dismissWithin([byId("place")]);
    expect(seen).toEqual([true, false]);
    expect(isLeaving(byId("place"))).toBe(false);
  });

  it("closes the traps of several places, the most recent first, ahead of moving focus out", () => {
    trap("one");
    trap("two");
    leavePlaces([byId("one"), null, byId("two")]);
    expect(dismissed).toEqual(["two", "one"]);
    expect(document.activeElement).toBe(byId("other").firstElementChild);
  });

  it("skips a trap that another one's listeners released first", () => {
    trap("one");
    trap("two", (own) => {
      own.deactivate();
      traps.one?.deactivate();
    });
    dismissWithin([byId("place")]);
    expect(dismissed).toEqual(["two"]);
  });

  it("leaves the caller's own trap alone, and releases a trap that gave no way to close", () => {
    const plain = new FocusTrap(() => byId("two"), {});
    trap("one");
    plain.activate();
    traps.one?.dismissWithin(byId("place"));
    expect(plain.active).toBe(false);
    expect(dismissed).toEqual([]);
    expect(traps.one?.active).toBe(true);
  });
});

describe("retreatFocus inside open layers", () => {
  let release: (() => void)[];

  /** Opens a layer that belongs to the elements with `ids`. */
  const layer = (...ids: string[]) => {
    const own = new EscapeLayer();
    own.activate(document, { onDismiss: () => {}, regions: () => [null, ...ids.map(byId)] });
    release.push(() => own.deactivate());
    return own;
  };

  /** Moves focus out of the notice, and says where it went. */
  const retreat = (fallback: HTMLElement | null = null) => {
    byId("close").focus();
    retreatFocus(byId("notice"), fallback);
    return document.activeElement?.id || document.activeElement?.localName;
  };

  beforeEach(() => {
    release = [];
    document.body.innerHTML = `
      <button id="before"></button>
      <div id="outer"><button id="outer-first"></button>
        <div id="inner"><button id="first"></button><button id="second"></button>
          <div id="content"><div id="notice"><button id="close"></button></div></div>
        </div><button id="outer-last"></button></div>
      <button id="after"></button>`;
  });

  afterEach(() => {
    for (const run of release) run();
    document.body.replaceChildren();
  });

  it("goes to the next stop of the page while no layer is open around the subtree", () => {
    expect(retreat()).toBe("outer-last");
    const closed = layer("inner");
    closed.deactivate();
    layer("before");
    expect(retreat()).toBe("outer-last");
  });

  it("stays in the innermost layer, whichever opened last: the next stop, then the nearest before", () => {
    layer("inner");
    layer("outer");
    expect(retreat()).toBe("second");
    byId("inner").append(byId("first"));
    expect(retreat()).toBe("first");
  });

  it("goes past a layer with no place for focus to the one around it, and then to the page", () => {
    layer("inner");
    layer("outer");
    for (const id of ["first", "second"]) byId(id).remove();
    expect(retreat()).toBe("outer-last");
    for (const id of ["outer-first", "outer-last"]) byId(id).remove();
    expect(retreat()).toBe("after");
  });

  it("takes the nearest element around the subtree that a script can focus, after the stops", () => {
    layer("inner");
    for (const id of ["inner", "content"]) byId(id).tabIndex = -1;
    expect(retreat()).toBe("second");
    for (const id of ["first", "second"]) byId(id).remove();
    expect(retreat()).toBe("content");
    byId("content").removeAttribute("tabindex");
    expect(retreat()).toBe("inner");
    vi.spyOn(byId("inner"), "checkVisibility").mockReturnValue(false);
    expect(retreat()).toBe("outer-last");
  });

  it("takes no element around the subtree when none of them is in a layer", () => {
    byId("content").tabIndex = -1;
    for (const id of ["outer-last", "after"]) byId(id).remove();
    expect(retreat()).toBe("second");
  });

  it("does not take the subtree's own layer for one around it", () => {
    layer("notice");
    expect(retreat()).toBe("outer-last");
  });

  it("goes to an explicit destination first, outside the layer too", () => {
    layer("inner");
    expect(retreat(byId("before"))).toBe("before");
  });

  it("passes over what is leaving with the layer, which no focus move reaches", () => {
    layer("inner");
    const reached = vi.fn();
    byId("inner").addEventListener("focusin", (event) => {
      if (event.target !== byId("close")) reached();
    });
    const checks = exitChecks(byId("inner"));
    const whole = () => true;
    checks.add(whole);
    expect(retreat()).toBe("outer-last");
    expect(reached).not.toHaveBeenCalled();
    checks.delete(whole);
  });

  it.each([
    [true, "body"],
    [false, "content"],
  ])("keeps the order of the page in a trap that isolates: %s", (isolate, expected) => {
    layer("outer");
    const trap = new FocusTrap(() => byId("inner"), {
      isolate,
      autoFocus: false,
      onEscape: () => {},
    });
    release.push(() => trap.deactivate({ restoreFocus: false }));
    for (const id of ["first", "second"]) byId(id).remove();
    for (const id of ["content", "outer"]) byId(id).tabIndex = -1;
    trap.activate();
    expect(retreat()).toBe(expected);
  });
});

describe("retreatFocus", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("closes a modal open inside the subtree although focus is elsewhere", () => {
    document.body.innerHTML = `
      <button id="outside"></button><div id="root"><div id="modal"><button></button></div></div>`;
    const trap = new FocusTrap(() => byId("modal"), { autoFocus: () => false });
    byId("outside").focus();
    trap.activate();
    expect(document.activeElement).toBe(byId("outside"));
    retreatFocus(byId("root"), null);
    expect(trap.active).toBe(false);
    expect(document.activeElement).toBe(byId("outside"));
  });

  it("skips unusable destinations and keeps focus outside a hiding subtree", () => {
    document.body.innerHTML = `
      <button id="before"></button><div id="root"><button id="close"></button></div>
      <button id="after"></button><button disabled id="disabled"></button>
      <h2 tabindex="-1" id="heading"></h2>`;
    const root = byId("root");
    byId("close").focus();
    const heading = byId("heading");
    const move = vi.spyOn(heading, "focus");
    const options = { preventScroll: true };
    retreatFocus(root, [null, byId("disabled"), byId("close"), heading], options);
    expect(document.activeElement).toBe(heading);
    expect(move).toHaveBeenCalledWith(options);
    retreatFocus(root, [byId("after")], options);
    expect(document.activeElement).toBe(heading);
    byId("close").focus();
    const after = vi.spyOn(byId("after"), "focus");
    retreatFocus(root, [byId("disabled")], options);
    expect(after).toHaveBeenCalledWith(options);
    expect(document.activeElement).toBe(byId("after"));
  });

  it("respects a safe destination chosen by the page during the move", () => {
    document.body.innerHTML = `
      <button id="chosen"></button>
      <div id="root"><button id="close"></button></div>
      <button id="after"></button><button id="preferred"></button>`;
    byId("preferred").addEventListener("focus", () => byId("chosen").focus());
    byId("close").focus();
    retreatFocus(byId("root"), byId("preferred"));
    expect(document.activeElement).toBe(byId("chosen"));
  });

  it("accepts a preferred destination that is only programmatically focusable", () => {
    document.body.innerHTML = `
      <div id="root"><button id="close">Close</button></div>
      <button>Next</button><h2 tabindex="-1" id="heading">Results</h2>`;
    byId("close").focus();
    retreatFocus(byId("root"), byId("heading"));
    expect(document.activeElement).toBe(byId("heading"));
  });

  it("skips a dismissal still handing focus to a second dismissal", () => {
    document.body.innerHTML = `
      <button id="before">Show</button>
      <div id="first"><button id="one">First</button></div>
      <div id="second"><button id="two">Second</button></div>`;
    byId("one").focus();
    let destination: Element | null = null;
    byId("two").addEventListener(
      "focus",
      () => {
        retreatFocus(byId("second"), byId("one"));
        destination = document.activeElement;
      },
      { once: true },
    );
    retreatFocus(byId("first"), null);
    expect(destination).toBe(byId("before"));
    expect(document.activeElement).toBe(byId("before"));
    byId("two").focus();
    retreatFocus(byId("second"), byId("one"));
    expect(document.activeElement).toBe(byId("one"));
  });

  it("continues when the preferred destination starts leaving during focus", () => {
    document.body.innerHTML = `
      <div id="root"><button id="close">Close</button></div>
      <button id="next">Next</button><button id="fallback">Preferred</button>`;
    const fallback = byId("fallback");
    fallback.addEventListener("focus", () => exitChecks(fallback).add(() => true));
    byId("close").focus();
    retreatFocus(byId("root"), fallback);
    expect(document.activeElement).toBe(byId("next"));
  });

  it("releases a focused SVG link before dismissal when the body cannot take focus", () => {
    document.body.innerHTML = `
      <div id="root"><svg><a href="#" tabindex="0"><text>More</text></a></svg></div>`;
    const link = document.querySelector("svg a");
    if (!(link instanceof SVGElement)) throw new Error("Missing SVG link");
    link.focus();
    expect(document.activeElement).toBe(link);
    vi.spyOn(document.body, "focus").mockImplementation(() => {});
    retreatFocus(byId("root"), null);
    expect(document.activeElement).toBe(document.body);
  });

  it("tries a refused preferred destination only once and continues past a refused Tab stop", () => {
    document.body.innerHTML = `
      <div id="root"><button id="close">Close</button></div>
      <button id="refused">Preferred</button><button id="following">Following</button>
      <button id="available">Continue</button>`;
    const refused = vi.spyOn(byId("refused"), "focus").mockImplementation(() => {});
    const following = vi.spyOn(byId("following"), "focus").mockImplementation(() => {});
    byId("close").focus();
    retreatFocus(byId("root"), byId("refused"));
    expect(refused).toHaveBeenCalledTimes(1);
    expect(following).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(byId("available"));
  });
});
