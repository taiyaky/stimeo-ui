import { describe, expect, it, vi } from "vitest";
import { AttributeLease, leasedAuthorValue } from "../../src/utils/attribute_lease";
import { StateRegions } from "../../src/utils/state_regions";
import { leaseHost } from "../helpers/lease_host";

/** Contract tests for temporary, authored-value-preserving attribute control. */
describe("AttributeLease", () => {
  describe("hidden region records", () => {
    const record = "data-lower-hidden-region";
    const lower = (element: HTMLElement) =>
      new StateRegions({ whenTrue: () => [element] }, leaseHost("lower"));

    it.each([null, "", "until-found"])(
      "retains the original %s across a page edit, a release and a copied reflection",
      (original) => {
        const element = document.createElement("span");
        if (original !== null) element.setAttribute("hidden", original);
        lower(element).reflect(element, original === null);
        const cover = new AttributeLease("hidden", leaseHost("upper"));
        cover.write(element, original);
        element.hidden = original === null;
        cover.return(element);
        const edited = original === null ? "" : null;
        expect(element.getAttribute("hidden")).toBe(edited);
        expect(element.hasAttribute(record)).toBe(true);

        const copy = element.cloneNode(true) as HTMLElement;
        const renewed = lower(copy);
        renewed.reflect(copy, original !== null);
        renewed.release(copy);
        expect(copy.getAttribute("hidden")).toBe(original);
        expect(copy.hasAttribute(record)).toBe(false);
      },
    );

    it.each([null, "until-found"])(
      "drops the region record when a lease returns the authored %s",
      (original) => {
        const element = document.createElement("span");
        if (original !== null) element.setAttribute("hidden", original);
        lower(element).reflect(element, original === null);
        const cover = new AttributeLease("hidden", leaseHost("upper"));
        cover.write(element, original === null ? "" : null);
        expect(element.hasAttribute(record)).toBe(true);
        cover.return(element);
        expect(element.getAttribute("hidden")).toBe(original);
        expect(element.hasAttribute(record)).toBe(false);
      },
    );

    it("keeps the record of a covered write returned to a different value from the author's", () => {
      const element = document.createElement("span");
      const owner = lower(element);
      owner.reflect(element, true);
      const cover = new AttributeLease("hidden", leaseHost("upper"));
      cover.write(element, null);
      owner.reflect(element, false);
      cover.return(element);
      expect(element.hidden).toBe(true);
      expect(element.getAttribute(record)).toBe("[null,true]");
      const copy = element.cloneNode(true) as HTMLElement;
      lower(copy).release(copy);
      expect(copy.hidden).toBe(false);
    });

    it("ignores a malformed hidden value instead of claiming the element", () => {
      for (const [hidden, token] of [
        [true, []],
        [true, [""]],
        [true, ["a", "b"]],
        [true, [1]],
        [false, ["hidden"]],
      ]) {
        const element = document.createElement("span");
        const encoded = JSON.stringify([null, hidden, token]);
        element.setAttribute(record, encoded);
        lower(element).release(element);
        expect(element.getAttribute(record)).toBe(encoded);
      }
    });
  });

  it("preserves a covered attribute's record independently of the region's visibility", () => {
    const element = document.createElement("button");
    const owner = new AttributeLease("aria-pressed", leaseHost("lower"));
    const cover = new AttributeLease("aria-pressed", leaseHost("upper"));
    owner.write(element, "true");
    cover.write(element, "false");
    element.setAttribute("aria-pressed", "mixed");
    cover.return(element);
    expect(element.getAttribute("aria-pressed")).toBe("mixed");
    const copy = element.cloneNode(true) as HTMLElement;
    owner.write(copy, "true");
    owner.return(copy);
    expect(copy.hasAttribute("aria-pressed")).toBe(false);
  });

  it("does not activate an unlinked lower lease on return", () => {
    const element = document.createElement("div");
    const owner = new AttributeLease("hidden", leaseHost("owner"));
    const cover = new AttributeLease("hidden", leaseHost("cover"));
    const move = vi.fn();
    owner.write(element, "", move);
    element.hidden = false;
    cover.write(element, null);
    move.mockClear();
    cover.return(element);
    expect(move).not.toHaveBeenCalled();
    expect(element.hidden).toBe(false);
  });

  it.each(["write", "return"])("keeps a newer request from the same lease during %s", (action) => {
    const element = document.createElement("div");
    element.setAttribute("hidden", "until-found");
    const owner = new AttributeLease("hidden", leaseHost("owner"));
    const show = () => owner.write(element, null);
    show();
    if (action === "write") owner.write(element, "", show);
    else owner.return(element, show);
    expect(element.hasAttribute("hidden")).toBe(false);
    owner.returnAll();
    expect(element.outerHTML).toBe('<div hidden="until-found"></div>');
  });

  it("does not replay a covered observer notification as a retreat", () => {
    const element = document.createElement("div");
    const owner = new AttributeLease("tabindex", leaseHost("owner"));
    const cover = new AttributeLease("tabindex", leaseHost("cover"));
    const notify = vi.fn();
    owner.write(element, "0");
    cover.write(element, "-1");
    owner.write(element, "1", notify);
    cover.return(element);
    expect(element.tabIndex).toBe(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it("uses a covered hide callback once the owner underneath takes effect", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("hidden", leaseHost("lower"));
    const upper = new AttributeLease("hidden", leaseHost("upper"));
    const move = vi.fn(() => element.hidden);
    const fallback = vi.fn();
    lower.write(element, null);
    upper.write(element, null);
    lower.write(element, "", move);
    expect(move).not.toHaveBeenCalled();
    upper.return(element, fallback);
    expect(move).toHaveReturnedWith(false);
    expect(fallback).not.toHaveBeenCalled();
    expect(element.hidden).toBe(true);
  });

  it.each(["write", "return"])("respects a new lease acquired during %s", (action) => {
    const element = document.createElement("div");
    element.setAttribute("hidden", "until-found");
    const owner = new AttributeLease("hidden", leaseHost("lower"));
    const cover = new AttributeLease("hidden", leaseHost("upper"));
    const show = vi.fn().mockImplementationOnce(() => cover.write(element, null));
    owner.write(element, null);
    if (action === "write") owner.write(element, "", show);
    else owner.return(element, show);
    expect(show).toHaveBeenCalledOnce();
    expect(element.hasAttribute("hidden")).toBe(false);
    cover.return(element);
    expect(element.hasAttribute("hidden")).toBe(true);
    owner.return(element);
    expect(element.outerHTML).toBe('<div hidden="until-found"></div>');
  });

  it.each(["write", "return"])("preserves a page edit made during %s", (action) => {
    const element = document.createElement("div");
    const owner = new AttributeLease("hidden", leaseHost("lower"));
    const edit = () => element.setAttribute("hidden", "until-found");
    element.hidden = true;
    owner.write(element, null);
    if (action === "write") owner.write(element, "", edit);
    else owner.return(element, edit);
    expect(element.getAttribute("hidden")).toBe("until-found");
    owner.return(element);
    expect(element.outerHTML).toBe('<div hidden="until-found"></div>');
  });

  it("returns the most recent lower value after a synchronous update", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("hidden", leaseHost("lower"));
    const upper = new AttributeLease("hidden", leaseHost("upper"));
    lower.write(element, "");
    upper.write(element, null);
    upper.return(element, () => lower.write(element, null));
    expect(element.hasAttribute("hidden")).toBe(false);
    lower.return(element);
    expect(element.outerHTML).toBe("<div></div>");
  });

  it("runs the return callback only before a value actually changes", () => {
    const element = document.createElement("div");
    element.setAttribute("hidden", "until-found");
    const lower = new AttributeLease("hidden", leaseHost("lower"));
    const upper = new AttributeLease("hidden", leaseHost("upper"));
    const seen: (string | null)[] = [];
    const observe = () => seen.push(element.getAttribute("hidden"));
    lower.write(element, null);
    upper.write(element, null);
    lower.return(element, observe);
    expect(seen).toEqual([]);
    upper.return(element, observe);
    expect(seen).toEqual([null]);
    expect(element.getAttribute("hidden")).toBe("until-found");
    upper.write(element, "until-found");
    upper.return(element, observe);
    expect(seen).toEqual([null]);
  });

  it("restores an authored value after temporary writes", () => {
    const element = document.createElement("div");
    element.setAttribute("aria-valuemin", "1");
    const lease = new AttributeLease("aria-valuemin", leaseHost("stimeo--probe"));

    lease.write(element, "2");
    lease.write(element, "3");
    lease.return(element);

    expect(element.getAttribute("aria-valuemin")).toBe("1");
  });

  it("restores authored empty attributes rather than treating them as absent", () => {
    const element = document.createElement("div");
    element.setAttribute("data-state", "");
    const lease = new AttributeLease("data-state", leaseHost("stimeo--probe"));

    lease.write(element, "active");
    lease.return(element);

    expect(element.hasAttribute("data-state")).toBe(true);
    expect(element.getAttribute("data-state")).toBe("");
  });

  it("removes a value that had no authored predecessor", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("aria-valuenow", leaseHost("stimeo--probe"));

    lease.write(element, "5");
    lease.return(element);

    expect(element.hasAttribute("aria-valuenow")).toBe(false);
  });

  it("can own absence and restore the authored value later", () => {
    const element = document.createElement("div");
    element.setAttribute("aria-valuemax", "10");
    const lease = new AttributeLease("aria-valuemax", leaseHost("stimeo--probe"));

    lease.write(element, null);
    expect(element.hasAttribute("aria-valuemax")).toBe(false);
    lease.return(element);

    expect(element.getAttribute("aria-valuemax")).toBe("10");
  });

  it("does not overwrite a value a consumer authored after the lease write", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("aria-valuenow", leaseHost("stimeo--probe"));

    lease.write(element, "5");
    element.setAttribute("aria-valuenow", "consumer");
    lease.return(element);

    expect(element.getAttribute("aria-valuenow")).toBe("consumer");
  });

  it("returns leases for every tracked element and is idempotent", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    second.setAttribute("role", "group");
    const lease = new AttributeLease<HTMLElement>("role", leaseHost("stimeo--probe"));

    lease.write(first, "region");
    lease.write(second, "region");
    lease.returnAll();
    const release = vi.spyOn(lease, "return");
    lease.returnAll();

    expect(release).not.toHaveBeenCalled();
    expect(first.hasAttribute("role")).toBe(false);
    expect(second.getAttribute("role")).toBe("group");
  });

  it("skips DOM writes when the leased value is already reflected", () => {
    const element = document.createElement("div");
    const setAttribute = vi.spyOn(element, "setAttribute");
    const lease = new AttributeLease("data-state", leaseHost("stimeo--probe"));

    lease.write(element, "active");
    lease.write(element, "active");

    expect(setAttribute.mock.calls.filter(([name]) => name === "data-state")).toHaveLength(1);
    lease.returnAll();
  });

  it("returns without a DOM write when the value it last wrote is the author's", () => {
    for (const authored of ["false", null]) {
      const element = document.createElement("div");
      if (authored !== null) element.setAttribute("aria-expanded", authored);
      const lease = new AttributeLease<HTMLElement>("aria-expanded", leaseHost("stimeo--probe"));
      lease.write(element, "true");
      lease.write(element, authored);
      const setAttribute = vi.spyOn(element, "setAttribute");
      const removeAttribute = vi.spyOn(element, "removeAttribute");

      lease.return(element);

      expect(setAttribute).not.toHaveBeenCalled();
      expect(removeAttribute.mock.calls.filter(([name]) => name === "aria-expanded")).toEqual([]);
      expect(element.getAttribute("aria-expanded")).toBe(authored);
    }
  });

  it("returns every outstanding lease on demand", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    second.setAttribute("role", "group");
    const lease = new AttributeLease<HTMLElement>("role", leaseHost("stimeo--probe"));

    lease.write(first, "region");
    lease.write(second, "region");
    lease.returnAll();

    expect(first.hasAttribute("role")).toBe(false);
    expect(second.getAttribute("role")).toBe("group");
  });
});

/**
 * The record a lease leaves in the DOM. A page Turbo restores from its cache is a clone
 * of the elements a lease wrote; the instance that connects to it has no memory of the
 * earlier writes, so the author's value has to travel with the markup.
 */
describe("AttributeLease records", () => {
  const OWNER = "stimeo--probe";
  const STIMULUS_SUFFIX = /-(value|target|outlet|class|param)$/;

  /** The attributes `element` carries whose name ends in `-lease`. */
  const records = (element: Element): string[] =>
    element.getAttributeNames().filter((name) => name.endsWith("-lease"));

  it("gives the author's value back from a restored clone of a written element", () => {
    const element = document.createElement("div");
    element.setAttribute("hidden", "");
    new AttributeLease<HTMLElement>("hidden", leaseHost(OWNER)).write(element, null);
    const restored = element.cloneNode(true) as HTMLElement;
    const lease = new AttributeLease<HTMLElement>("hidden", leaseHost(OWNER));

    lease.write(restored, null);
    lease.return(restored);

    expect(restored.getAttribute("hidden")).toBe("");
    expect(records(restored)).toEqual([]);
  });

  it("tells an absent authored value from an empty one across a restore", () => {
    const absent = document.createElement("div");
    const empty = document.createElement("div");
    empty.setAttribute("aria-label", "");
    const first = new AttributeLease<HTMLElement>("aria-label", leaseHost(OWNER));
    first.write(absent, "Open");
    first.write(empty, "Open");
    const restoredAbsent = absent.cloneNode() as HTMLElement;
    const restoredEmpty = empty.cloneNode() as HTMLElement;
    const second = new AttributeLease<HTMLElement>("aria-label", leaseHost(OWNER));

    second.write(restoredAbsent, "Close");
    second.write(restoredEmpty, "Close");
    second.returnAll();

    expect(restoredAbsent.hasAttribute("aria-label")).toBe(false);
    expect(restoredEmpty.getAttribute("aria-label")).toBe("");
  });

  it("names the record after the owner and the attribute, never with a Stimulus suffix", () => {
    for (const attribute of ["hidden", "aria-expanded", "data-state", "data-open-value"]) {
      const element = document.createElement("div");
      new AttributeLease<HTMLElement>(attribute, leaseHost(OWNER)).write(element, "x");

      expect(records(element)).toEqual([`data-${OWNER}-${attribute}-lease`]);
      expect(records(element)[0]).not.toMatch(STIMULUS_SUFFIX);
    }
  });

  it("places no record while the attribute still holds the author's value", () => {
    const element = document.createElement("div");
    element.setAttribute("data-state", "closed");
    const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

    lease.write(element, "closed");
    expect(records(element)).toEqual([]);

    lease.write(element, "open");
    expect(element.getAttribute(`data-${OWNER}-data-state-lease`)).toBe('["closed","open"]');
  });

  it("removes the record on return, also when a consumer has taken the value over", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease<HTMLElement>("aria-busy", leaseHost(OWNER));

    lease.write(element, "true");
    element.setAttribute("aria-busy", "consumer");
    lease.return(element);

    expect(element.getAttribute("aria-busy")).toBe("consumer");
    expect(records(element)).toEqual([]);
  });

  it("keeps two owners' records apart, so their leases still unwind last in, first out", () => {
    const element = document.createElement("div");
    element.setAttribute("data-state", "authored");
    new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--outer")).write(
      element,
      "outer",
    );
    new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--inner")).write(
      element,
      "inner",
    );
    const restored = element.cloneNode() as HTMLElement;
    const outer = new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--outer"));
    const inner = new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--inner"));

    outer.write(restored, "outer");
    inner.write(restored, "inner");
    inner.return(restored);
    expect(restored.getAttribute("data-state")).toBe("outer");
    outer.return(restored);

    expect(restored.getAttribute("data-state")).toBe("authored");
    expect(records(restored)).toEqual([]);
  });

  it("takes the current value as the author's when no record survived", () => {
    // Turbo's morph keeps only the server's attributes: the record goes and the server
    // value is what the author wrote. The copy is what a later connection meets.
    const original = document.createElement("div");
    new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).write(original, "open");
    const element = original.cloneNode() as HTMLElement;
    element.removeAttribute(`data-${OWNER}-data-state-lease`);
    element.setAttribute("data-state", "server");
    const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

    lease.write(element, "open");
    lease.return(element);

    expect(element.getAttribute("data-state")).toBe("server");
  });

  it("takes the current value as the author's when the record is not one it could write", () => {
    for (const malformed of ["not json", "1", '{"a":1}']) {
      const element = document.createElement("div");
      element.setAttribute("data-state", "server");
      element.setAttribute(`data-${OWNER}-data-state-lease`, malformed);
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

      lease.write(element, "open");
      lease.return(element);

      expect(element.getAttribute("data-state")).toBe("server");
      expect(records(element)).toEqual([]);
    }
  });

  it("records the author's value over a record it could not read, so a later copy still knows it", () => {
    for (const malformed of ["not json", "1", '{"a":1}']) {
      const element = document.createElement("div");
      element.setAttribute("data-state", "server");
      element.setAttribute(`data-${OWNER}-data-state-lease`, malformed);
      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).write(element, "open");
      const restored = element.cloneNode() as HTMLElement;
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

      lease.write(restored, "open");
      lease.return(restored);

      expect(restored.getAttribute("data-state")).toBe("server");
      expect(records(restored)).toEqual([]);
    }
  });

  describe("a copy it never wrote", () => {
    /** A copy of an element whose authored `data-state` an earlier lease replaced. */
    const restoredDefault = (authored: string | null): HTMLElement => {
      const element = document.createElement("div");
      if (authored !== null) element.setAttribute("data-state", authored);
      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).write(element, "open");
      return element.cloneNode() as HTMLElement;
    };

    it("returns the author's value its record holds, while the copy carries the value written last", () => {
      for (const authored of [null, "", "closed"]) {
        const restored = restoredDefault(authored);
        const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

        lease.return(restored);

        expect(restored.getAttribute("data-state")).toBe(authored);
        expect(records(restored)).toEqual([]);
      }
    });

    it("returns a copy carrying either of the values a lease wrote last", () => {
      for (const [authored, written] of [
        [null, ""],
        ["", null],
      ] as const) {
        const element = document.createElement("div");
        if (authored !== null) element.setAttribute("hidden", authored);
        new AttributeLease<HTMLElement>("hidden", leaseHost(OWNER)).write(element, written);
        const restored = element.cloneNode() as HTMLElement;

        new AttributeLease<HTMLElement>("hidden", leaseHost(OWNER)).return(restored);

        expect(restored.getAttribute("hidden")).toBe(authored);
        expect(records(restored)).toEqual([]);
      }
    });

    it("leaves a value that replaced the one written last, and drops the record", () => {
      const restored = restoredDefault(null);
      restored.setAttribute("data-state", "closing");

      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(restored);

      expect(restored.getAttribute("data-state")).toBe("closing");
      expect(records(restored)).toEqual([]);
    });

    it("returns nothing without a record it can read, and leaves that record", () => {
      for (const malformed of [
        null,
        "not json",
        '"closed"',
        '["closed"]',
        '["closed", "open", 1]',
        '["closed", 1]',
        '[1, "open"]',
      ]) {
        const element = document.createElement("div");
        element.setAttribute("data-state", "open");
        if (malformed !== null) element.setAttribute(`data-${OWNER}-data-state-lease`, malformed);

        new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(element);

        expect(element.getAttribute("data-state")).toBe("open");
        expect(element.getAttribute(`data-${OWNER}-data-state-lease`)).toBe(malformed);
      }
    });

    it("takes the author's value from the record when it writes the copy, whatever value the copy carries", () => {
      // The lease that wrote the element would also return to the author's value once it
      // writes over a value the page put there.
      const restored = restoredDefault(null);
      restored.setAttribute("data-state", "settling");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

      lease.write(restored, "open");
      lease.return(restored);

      expect(restored.hasAttribute("data-state")).toBe(false);
      expect(records(restored)).toEqual([]);
    });

    it("reads nothing from a copy it neither holds nor carries a record on when it returns it", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--outer")).write(
        element,
        "outer",
      );
      const restored = element.cloneNode() as HTMLElement;
      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(restored);
      // A morph then keeps only what the server sent.
      restored.removeAttribute("data-stimeo--outer-data-state-lease");
      restored.setAttribute("data-state", "server");
      const outer = new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--outer"));

      outer.write(restored, "open");
      outer.return(restored);

      expect(restored.getAttribute("data-state")).toBe("server");
    });

    it("leaves it alone on returnAll, which returns only what it holds", () => {
      const restored = restoredDefault(null);
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

      lease.returnAll();

      expect(restored.getAttribute("data-state")).toBe("open");
      expect(records(restored)).toEqual([`data-${OWNER}-data-state-lease`]);
    });
  });

  describe("two leases of one owner on one element", () => {
    const RECORD = `data-${OWNER}-data-state-lease`;
    /** An element authored `data-state="authored"`, written by `first` and then `second`. */
    const shared = () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      const first = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      const second = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      first.write(element, "first");
      second.write(element, "second");
      return { element, first, second };
    };

    it("gives the element back the live lease's value when the later one returns", () => {
      const { element, first, second } = shared();

      second.return(element);

      expect(element.getAttribute("data-state")).toBe("first");
      expect(element.getAttribute(RECORD)).toBe('["authored","first"]');
      first.return(element);
      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("keeps the record and the live value when the earlier one returns, and the last one returns the author's", () => {
      const { element, first, second } = shared();

      first.return(element);

      expect(element.getAttribute("data-state")).toBe("second");
      expect(element.getAttribute(RECORD)).toBe('["authored","second"]');
      second.return(element);
      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("keeps the record while any live lease holds the element, returning down the leases in turn", () => {
      const { element, first, second } = shared();
      const third = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      third.write(element, "third");

      third.return(element);
      expect(element.getAttribute("data-state")).toBe("second");
      second.return(element);
      expect(element.getAttribute("data-state")).toBe("first");
      expect(element.getAttribute(RECORD)).toBe('["authored","first"]');
      first.return(element);

      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("gives the element back the value the live lease wrote last", () => {
      const { element, first, second } = shared();
      first.write(element, "first again");
      second.write(element, "second again");

      second.return(element);

      expect(element.getAttribute("data-state")).toBe("first again");
    });

    it("gives the second of them its own hold on a copy the first took the recorded one of", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).write(element, "open");
      const restored = element.cloneNode() as HTMLElement;
      const first = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      const second = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));

      first.write(restored, "one");
      second.write(restored, "two");
      second.return(restored);

      expect(restored.getAttribute("data-state")).toBe("one");
      first.return(restored);
      expect(restored.getAttribute("data-state")).toBe("authored");
    });

    it("returns its own value though a lease of another attribute holds the element", () => {
      const element = document.createElement("div");
      new AttributeLease<HTMLElement>("data-other", leaseHost(OWNER)).write(element, "x");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      lease.write(element, "open");

      lease.return(element);

      expect(element.hasAttribute("data-state")).toBe(false);
      expect(records(element)).toEqual([`data-${OWNER}-data-other-lease`]);
    });
  });

  describe("a lease handed over", () => {
    const lease = (owner = OWNER) =>
      new AttributeLease<HTMLElement>("data-state", leaseHost(owner));
    const authored = () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      return element;
    };

    it("keeps its value until the next lease of the owner returns the author's", () => {
      const element = authored();
      const first = lease();
      first.write(element, "first");

      first.handOver();
      first.returnAll();

      expect(element.getAttribute("data-state")).toBe("first");
      expect(lease().release(element)).toBe("released");
      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("is taken in its place, beneath a lease that came after it", () => {
      const element = authored();
      const first = lease();
      const upper = lease("upper");
      first.write(element, "first");
      upper.write(element, "upper");
      first.handOver();
      const next = lease();

      next.write(element, "next");

      expect(element.getAttribute("data-state")).toBe("upper");
      upper.return(element);
      expect(element.getAttribute("data-state")).toBe("next");
      expect(first.release(element)).toBe("absent");
      expect(element.getAttribute("data-state")).toBe("next");
      next.return(element);
      expect(element.getAttribute("data-state")).toBe("authored");
    });

    it("leaves the hold of another live lease of the owner with that lease", () => {
      const element = authored();
      const first = lease();
      const second = lease();
      first.write(element, "first");
      second.write(element, "second");
      second.handOver();

      lease().return(element);

      expect(element.getAttribute("data-state")).toBe("first");
      expect(lease().release(element)).toBe("absent");
      first.return(element);
      expect(element.getAttribute("data-state")).toBe("authored");
    });
  });

  describe("an element it holds", () => {
    it("keeps what it remembers over the record on the element", () => {
      const element = document.createElement("div");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      lease.write(element, "open");
      element.setAttribute(`data-${OWNER}-data-state-lease`, '["elsewhere", "open"]');

      lease.return(element);

      expect(element.hasAttribute("data-state")).toBe(false);
    });

    it("keeps the record of a value the page replaced, until the return", () => {
      const element = document.createElement("div");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      lease.write(element, "open");
      element.setAttribute("data-state", "settling");

      expect(records(element)).toEqual([`data-${OWNER}-data-state-lease`]);
      lease.return(element);
      expect(element.getAttribute("data-state")).toBe("settling");
      expect(records(element)).toEqual([]);
    });

    it("records the author's value with the value it wrote last, and no record once it writes the author's", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "closed");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      const record = () => element.getAttribute(`data-${OWNER}-data-state-lease`);

      lease.write(element, "open");
      expect(record()).toBe('["closed","open"]');
      lease.write(element, null);
      expect(record()).toBe('["closed",null]');
      lease.write(element, "closed");
      expect(record()).toBeNull();
    });
  });

  describe("what a return says", () => {
    /** A copy of an element whose authored `data-state` an earlier lease of the owner replaced. */
    const copied = (): HTMLElement => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "closed");
      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).write(element, "open");
      return element.cloneNode() as HTMLElement;
    };

    it("says it returned a lease it holds, and a copy's record, whatever value the element carries", () => {
      const element = document.createElement("div");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      lease.write(element, "open");
      expect(lease.return(element)).toBe(true);

      expect(new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(copied())).toBe(
        true,
      );
      const replaced = copied();
      replaced.setAttribute("data-state", "settling");
      expect(new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(replaced)).toBe(
        true,
      );
      expect(replaced.getAttribute("data-state")).toBe("settling");
    });

    it("says there was nothing to return without a record, or once it returned", () => {
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      const element = document.createElement("div");
      element.setAttribute("data-state", "open");
      expect(lease.return(element)).toBe(false);

      element.setAttribute(`data-${OWNER}-data-state-lease`, '"closed"');
      expect(lease.return(element)).toBe(false);

      const restored = copied();
      lease.return(restored);
      expect(lease.return(restored)).toBe(false);
      expect(restored.getAttribute("data-state")).toBe("closed");
    });

    it("says there was nothing to return from an element another live lease of the owner holds", () => {
      const restored = copied();
      const peer = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      peer.write(restored, "settling");

      expect(new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(restored)).toBe(
        false,
      );
      expect(restored.getAttribute("data-state")).toBe("settling");
      expect(restored.getAttribute(`data-${OWNER}-data-state-lease`)).toBe('["closed","settling"]');
      peer.return(restored);
      expect(restored.getAttribute("data-state")).toBe("closed");
    });

    it("says it returned a copy's record of its own owner only", () => {
      expect(
        new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--other")).return(copied()),
      ).toBe(false);
      expect(new AttributeLease<HTMLElement>("hidden", leaseHost(OWNER)).return(copied())).toBe(
        false,
      );
    });

    it("says it returned a hold beneath another owner's lease, which leaves the element as it shows", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "closed");
      const lease = new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER));
      const above = new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--other"));
      lease.write(element, "open");
      above.write(element, "settling");

      expect(lease.return(element)).toBe(true);
      expect(element.getAttribute("data-state")).toBe("settling");
      expect(lease.return(element)).toBe(false);
      above.return(element);
      expect(element.getAttribute("data-state")).toBe("closed");
    });

    it("says it returned the hold a copy's record lists beneath another owner's", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "closed");
      new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).write(element, "open");
      new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--other")).write(
        element,
        "settling",
      );
      const restored = element.cloneNode() as HTMLElement;

      expect(new AttributeLease<HTMLElement>("data-state", leaseHost(OWNER)).return(restored)).toBe(
        true,
      );
      expect(restored.getAttribute("data-state")).toBe("settling");
      expect(restored.hasAttribute(`data-${OWNER}-data-state-lease`)).toBe(false);
      new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--other")).return(restored);
      expect(restored.getAttribute("data-state")).toBe("closed");
    });
  });

  it("takes a value the page wrote as the author's though an owner that left had shown the same", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("aria-label", leaseHost("stimeo--lower"));
    const upper = new AttributeLease("aria-label", leaseHost("stimeo--upper"));
    lower.write(element, "Lower");
    upper.write(element, "Upper");
    element.setAttribute("aria-label", "Page");
    upper.return(element);
    element.setAttribute("aria-label", "Upper");

    const later = new AttributeLease("aria-label", leaseHost("stimeo--later"));
    later.write(element, "Later");
    later.return(element);

    expect(element.getAttribute("aria-label")).toBe("Upper");
  });

  describe("leasedAuthorValue", () => {
    it("answers what the page wrote between two owners, which their returns lead back to", () => {
      const element = document.createElement("div");
      const lower = new AttributeLease("aria-label", leaseHost("stimeo--lower"));
      const upper = new AttributeLease("aria-label", leaseHost("stimeo--upper"));
      element.setAttribute("aria-label", "Author");
      lower.write(element, "Lower");
      element.setAttribute("aria-label", "Page");
      upper.write(element, "Upper");

      expect(leasedAuthorValue(element, "aria-label")).toBe("Page");
      lower.return(element);
      upper.return(element);
      expect(element.getAttribute("aria-label")).toBe("Page");
    });

    it("reads the author's value a lease of any owner records while it holds the attribute moved", () => {
      const field = document.createElement("input");
      field.type = "password";
      const lease = new AttributeLease<HTMLInputElement>("type", leaseHost("stimeo--reveal"));
      expect(leasedAuthorValue(field, "type")).toBeUndefined();

      lease.write(field, "text");
      expect(leasedAuthorValue(field, "type")).toBe("password");
      expect(leasedAuthorValue(field.cloneNode() as Element, "type")).toBe("password");
      lease.return(field);
      expect(leasedAuthorValue(field, "type")).toBeUndefined();
    });

    it("reads an absent author's value as null, and skips what is no record of the attribute", () => {
      const element = document.createElement("div");
      new AttributeLease<HTMLElement>("role", leaseHost(OWNER)).write(element, "img");
      expect(leasedAuthorValue(element, "role")).toBeNull();

      const other = document.createElement("div");
      other.setAttribute("x-role-lease", '["region","img"]');
      other.setAttribute(`data-${OWNER}-role-lease`, '"region"');
      other.setAttribute("data-elsewhere-role-lease", '["status","img"]');
      expect(leasedAuthorValue(other, "role")).toBe("status");
    });
  });

  describe("leases of two owners on one element", () => {
    const outerRecord = "data-stimeo--outer-data-state-lease";
    const innerRecord = "data-stimeo--inner-data-state-lease";
    const outerLease = () =>
      new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--outer"));
    const innerLease = () =>
      new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--inner"));
    /** An element authored `data-state="authored"`, written by an outer and then an inner lease. */
    const stacked = () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      const outer = outerLease();
      const inner = innerLease();
      outer.write(element, "outer-1");
      inner.write(element, "inner");
      return { element, outer, inner };
    };

    it("gives the element back what the outer lease wrote last, though it wrote again under the inner one", () => {
      const { element, outer, inner } = stacked();
      outer.write(element, "outer-2");
      inner.write(element, "inner");

      inner.return(element);
      expect(element.getAttribute("data-state")).toBe("outer-2");
      outer.return(element);

      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("returns the author's value from the inner lease once the outer one returned first", () => {
      const { element, outer, inner } = stacked();

      outer.return(element);
      expect(element.getAttribute("data-state")).toBe("inner");
      inner.return(element);

      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("gives a restored copy back what the outer lease wrote there, where it wrote before the inner one", () => {
      const { element } = stacked();
      const restored = element.cloneNode() as HTMLElement;
      const outer = outerLease();
      const inner = innerLease();

      outer.write(restored, "outer-2");
      inner.write(restored, "inner");
      inner.return(restored);
      expect(restored.getAttribute("data-state")).toBe("outer-2");
      outer.return(restored);

      expect(restored.getAttribute("data-state")).toBe("authored");
      expect(records(restored)).toEqual([]);
    });

    it("gives a restored copy neither lease wrote back what the outer one wrote, and then the author's value", () => {
      const { element } = stacked();
      const restored = element.cloneNode() as HTMLElement;

      innerLease().return(restored);
      expect(restored.getAttribute("data-state")).toBe("outer-1");
      outerLease().return(restored);

      expect(restored.getAttribute("data-state")).toBe("authored");
      expect(records(restored)).toEqual([]);
    });

    it("returns the author's value from a restored copy whose outer lease returned first", () => {
      const { element } = stacked();
      const restored = element.cloneNode() as HTMLElement;

      outerLease().return(restored);
      expect(restored.getAttribute(outerRecord)).toBeNull();
      innerLease().return(restored);

      expect(restored.getAttribute("data-state")).toBe("authored");
      expect(records(restored)).toEqual([]);
    });

    it("keeps the record of an inner lease that writes the author's value, so a copy still returns to the outer one", () => {
      const { element, inner } = stacked();
      inner.write(element, "authored");
      expect(element.getAttribute(innerRecord)).not.toBeNull();
      const restored = element.cloneNode() as HTMLElement;

      innerLease().return(restored);

      expect(restored.getAttribute("data-state")).toBe("outer-1");
    });

    it("gives the element back the absence the outer lease wrote", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      const outer = outerLease();
      const inner = innerLease();
      outer.write(element, null);
      inner.write(element, "inner");

      inner.return(element);
      expect(element.hasAttribute("data-state")).toBe(false);
      outer.return(element);

      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("takes a value the page wrote over the outer lease as the author's", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      const outer = outerLease();
      const inner = innerLease();
      outer.write(element, "outer-1");
      element.setAttribute("data-state", "page");

      inner.write(element, "inner");
      expect(element.getAttribute(innerRecord)).toBe(
        `[["page","authored"],"inner",false,"${outerRecord}"]`,
      );
      inner.return(element);

      expect(element.getAttribute("data-state")).toBe("page");
      expect(element.getAttribute(innerRecord)).toBeNull();
    });

    it("puts on top of a copy the lease written over a value the page put there, whichever was constructed first", () => {
      for (const [first, second] of [
        ["stimeo--column-a1", "stimeo--column-b1"],
        ["stimeo--column-b2", "stimeo--column-a2"],
      ] as const) {
        const lease = (owner: string) =>
          new AttributeLease<HTMLElement>("data-state", leaseHost(owner));
        const shown = first.includes("-a") ? first : second;
        const beneath = shown === first ? second : first;
        // Construct both in registration order, so either one may be read first.
        lease(first);
        lease(second);
        const element = document.createElement("div");
        element.setAttribute("data-state", "authored");
        lease(beneath).write(element, "beneath");
        element.setAttribute("data-state", "page");
        lease(shown).write(element, "shown");
        const restored = element.cloneNode() as HTMLElement;

        lease(shown).return(restored);

        expect(restored.getAttribute("data-state")).toBe("page");
      }
    });

    it("hands back the page's value from the lease written over it once the lease it lay on returned first", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      new AttributeLease<HTMLElement>("data-state", leaseHost("stimeo--lower")).write(
        element,
        "lower",
      );
      element.setAttribute("data-state", "page");
      const outer = outerLease();
      const inner = innerLease();
      outer.write(element, "outer");
      inner.write(element, "inner");

      outer.return(element);
      inner.return(element);

      expect(element.getAttribute("data-state")).toBe("page");
    });

    it("keeps the inner lease's value when the outer one, which wrote the same value, returns first", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      const outer = outerLease();
      const inner = innerLease();
      outer.write(element, "same");
      inner.write(element, "same");

      outer.return(element);
      expect(element.getAttribute("data-state")).toBe("same");
      inner.return(element);

      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("keeps the inner lease's value when the outer one returns after writing that value beneath it", () => {
      const { element, outer, inner } = stacked();
      outer.write(element, "inner");

      outer.return(element);
      expect(element.getAttribute("data-state")).toBe("inner");
      inner.return(element);

      expect(element.getAttribute("data-state")).toBe("authored");
      expect(records(element)).toEqual([]);
    });

    it("shows nothing the outer lease writes beneath the inner one until the inner one returns", () => {
      const { element, outer, inner } = stacked();

      outer.write(element, "outer-2");
      expect(element.getAttribute("data-state")).toBe("inner");
      expect(element.getAttribute(outerRecord)).toBe('["authored","outer-2"]');
      inner.return(element);

      expect(element.getAttribute("data-state")).toBe("outer-2");
    });

    it("keeps the inner lease on top of a restored copy the outer lease writes first", () => {
      const { element } = stacked();
      const restored = element.cloneNode() as HTMLElement;
      const outer = outerLease();
      const inner = innerLease();

      outer.write(restored, "outer-2");
      expect(restored.getAttribute("data-state")).toBe("inner");
      inner.return(restored);
      expect(restored.getAttribute("data-state")).toBe("outer-2");
      outer.return(restored);

      expect(restored.getAttribute("data-state")).toBe("authored");
      expect(records(restored)).toEqual([]);
    });

    it("returns a restored copy to the author's value, though the inner lease writes it before the outer one returns it", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      outerLease().write(element, "outer-1");
      const restored = element.cloneNode() as HTMLElement;
      const outer = outerLease();
      const inner = innerLease();

      inner.write(restored, "inner");
      outer.return(restored);
      expect(restored.getAttribute("data-state")).toBe("inner");
      inner.return(restored);

      expect(restored.getAttribute("data-state")).toBe("authored");
      expect(records(restored)).toEqual([]);
    });

    it("records an outer lease that holds the author's value beneath the inner one, so a copy stacks them as the page did", () => {
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      outerLease().write(element, "authored");
      expect(element.getAttribute(outerRecord)).toBeNull();
      innerLease().write(element, "inner");
      expect(element.getAttribute(outerRecord)).toBe('["authored","authored"]');
      const restored = element.cloneNode() as HTMLElement;
      const outer = outerLease();
      const inner = innerLease();

      outer.write(restored, "outer-2");
      expect(restored.getAttribute("data-state")).toBe("inner");
      inner.return(restored);
      expect(restored.getAttribute("data-state")).toBe("outer-2");
      outer.return(restored);

      expect(restored.getAttribute("data-state")).toBe("authored");
      expect(records(restored)).toEqual([]);
    });
  });

  describe("a base lease", () => {
    const baseRecord = "data-stimeo--base-aria-invalid-lease";
    const otherRecord = "data-stimeo--other-aria-invalid-lease";
    const baseLease = () =>
      new AttributeLease<HTMLElement>("aria-invalid", leaseHost("stimeo--base"), { base: true });
    const otherLease = () =>
      new AttributeLease<HTMLElement>("aria-invalid", leaseHost("stimeo--other"));
    const authored = () => {
      const element = document.createElement("div");
      element.setAttribute("aria-invalid", "false");
      return element;
    };

    it("writes beneath the lease of another owner that holds the element", () => {
      const element = authored();
      const other = otherLease();
      const base = baseLease();
      other.write(element, "true");

      base.write(element, "false");
      expect(element.getAttribute("aria-invalid")).toBe("true");
      expect(element.getAttribute(otherRecord)).toBe(`["false","true","${baseRecord}"]`);
      base.write(element, "spelling");
      expect(element.getAttribute("aria-invalid")).toBe("true");
      other.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("spelling");
      base.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
      expect(records(element)).toEqual([]);
    });

    it("leaves the element to the other owner's lease when it returns first", () => {
      const element = authored();
      const other = otherLease();
      const base = baseLease();
      other.write(element, "true");
      base.write(element, "true");

      base.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("true");
      other.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
      expect(records(element)).toEqual([]);
    });

    it("shows its write once the page wrote over the other owner's lease, and takes the author's value from the bottom of the stack", () => {
      const element = authored();
      const other = otherLease();
      const base = baseLease();
      other.write(element, "true");
      element.setAttribute("aria-invalid", "page");
      base.write(element, "spelling");
      expect(element.getAttribute("aria-invalid")).toBe("spelling");
      other.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("spelling");

      base.write(element, "grammar");
      base.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
    });

    it("lies under another owner's lease written after it, as any lease does", () => {
      const element = authored();
      const base = baseLease();
      const other = otherLease();
      base.write(element, "false");
      other.write(element, "true");

      expect(element.getAttribute("aria-invalid")).toBe("true");
      other.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
    });

    it("keeps its place beneath the other owner's lease on a restored copy it writes first", () => {
      const element = authored();
      otherLease().write(element, "true");
      baseLease().write(element, "false");
      const restored = element.cloneNode() as HTMLElement;
      const base = baseLease();
      const other = otherLease();

      base.write(restored, "false");
      expect(restored.getAttribute("aria-invalid")).toBe("true");
      other.return(restored);

      expect(restored.getAttribute("aria-invalid")).toBe("false");
      expect(records(restored)).toEqual([]);
    });
  });

  /** A base lease that keeps the page's value starts beneath an owner that wrote the same as it. */
  describe.each(["Page", null])("a base lease over the page's own %j", (page) => {
    const lease = (owner: string, options = {}) =>
      new AttributeLease<HTMLElement>("aria-valuetext", leaseHost(`stimeo--${owner}`), options);
    const base = { base: true, preserveAuthor: true };
    const started = (
      uppers: readonly AttributeLease<HTMLElement>[],
      lower = lease("base", base),
    ) => {
      const element = document.createElement("div");
      element.setAttribute("aria-valuetext", "Author");
      for (const upper of uppers) upper.write(element, "Text");
      if (page === null) element.removeAttribute("aria-valuetext");
      else element.setAttribute("aria-valuetext", page);
      lower.write(element, "Text");
      return { element, lower };
    };

    it.each([
      ["one owner", [lease("upper")]],
      ["another base owner", [lease("upper", base)]],
      ["two owners", [lease("top"), lease("upper")]],
    ])("leaves it to %s above that wrote the same", (_, uppers) => {
      const { element, lower } = started(uppers);

      lower.return(element);
      expect(element.getAttribute("aria-valuetext")).toBe("Text");
      for (const upper of uppers) upper.return(element);

      expect(element.getAttribute("aria-valuetext")).toBe(page);
      expect(records(element)).toEqual([]);
    });

    it("leaves it to the owner above on a restored copy", () => {
      const { element } = started([lease("upper")]);
      const restored = element.cloneNode() as HTMLElement;

      lease("base", base).return(restored);
      expect(restored.getAttribute("aria-valuetext")).toBe("Text");
      lease("upper").return(restored);

      expect(restored.getAttribute("aria-valuetext")).toBe(page);
      expect(records(restored)).toEqual([]);
    });

    it("is the author's value of every owner while they hold the element", () => {
      const { element } = started([lease("upper")]);

      expect(leasedAuthorValue(element, "aria-valuetext")).toBe(page);
    });
  });

  describe("after the page replaced the value of the top lease", () => {
    const lowerLease = () =>
      new AttributeLease<HTMLElement>("aria-invalid", leaseHost("stimeo--lower"));
    const upperLease = () =>
      new AttributeLease<HTMLElement>("aria-invalid", leaseHost("stimeo--upper"));
    /**
     * An element authored `aria-invalid="false"`, held by a lower and then an upper lease, whose
     * value the page then replaces with `"page"`, as a Turbo morph puts the server's value back.
     */
    const replaced = () => {
      const element = document.createElement("div");
      element.setAttribute("aria-invalid", "false");
      const lower = lowerLease();
      const upper = upperLease();
      lower.write(element, "lower");
      upper.write(element, "upper");
      element.setAttribute("aria-invalid", "page");
      return { element, lower, upper };
    };

    it("shows the next write of a lease beneath the top", () => {
      const { element, lower, upper } = replaced();

      lower.write(element, "lower-2");
      expect(element.getAttribute("aria-invalid")).toBe("lower-2");
      upper.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("lower-2");
      lower.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
      expect(records(element)).toEqual([]);
    });

    it("gives back, on the return of a lease beneath the top whose write the element shows, what that lease gives back on top", () => {
      const { element, lower, upper } = replaced();
      lower.write(element, "lower-2");

      lower.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("false");
      upper.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
      expect(records(element)).toEqual([]);
    });

    it("leaves the page's value on every return while no lease has written since", () => {
      const { element, lower, upper } = replaced();

      lower.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("page");
      upper.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("page");
      expect(records(element)).toEqual([]);
    });

    it("shows the top lease again once it writes, and nothing beneath it until it returns", () => {
      const { element, lower, upper } = replaced();
      lower.write(element, "lower-2");

      upper.write(element, "upper-2");
      lower.write(element, "lower-3");
      expect(element.getAttribute("aria-invalid")).toBe("upper-2");
      upper.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("lower-3");
    });

    it("decides a restored copy the same way", () => {
      const { element } = replaced();
      const restored = element.cloneNode() as HTMLElement;
      const lower = lowerLease();
      const upper = upperLease();

      lower.write(restored, "lower-2");
      expect(restored.getAttribute("aria-invalid")).toBe("lower-2");
      upper.return(restored);
      lower.return(restored);

      expect(restored.getAttribute("aria-invalid")).toBe("false");
      expect(records(restored)).toEqual([]);
    });
  });

  it("takes back the hold a copy's record described, though another lease's return removed that record", () => {
    const element = document.createElement("div");
    const belowLease = () =>
      new AttributeLease<HTMLElement>("aria-describedby", leaseHost("stimeo--below"));
    const coverLease = () =>
      new AttributeLease<HTMLElement>("aria-describedby", leaseHost("stimeo--cover"));
    belowLease().write(element, "below");
    coverLease().write(element, null);
    const restored = element.cloneNode() as HTMLElement;
    const below = belowLease();
    const cover = coverLease();

    below.return(restored);
    cover.return(restored);
    below.write(restored, "v");
    cover.write(restored, "x");

    expect(restored.getAttribute("aria-describedby")).toBe("x");
    cover.return(restored);
    expect(restored.getAttribute("aria-describedby")).toBe("v");
    below.return(restored);
    expect(restored.hasAttribute("aria-describedby")).toBe(false);
    expect(records(restored)).toEqual([]);
  });

  describe("a restored copy, decided as the live page", () => {
    /** Runs `then` on the live element and, with leases constructed afresh, on a copy taken after `before`. */
    const liveAndCopy = (
      owners: readonly string[],
      before: (leases: AttributeLease<HTMLElement>[], element: HTMLElement) => void,
      then: (leases: AttributeLease<HTMLElement>[], element: HTMLElement) => void,
    ) => {
      const make = () =>
        owners.map((owner) => new AttributeLease<HTMLElement>("data-state", leaseHost(owner)));
      const element = document.createElement("div");
      element.setAttribute("data-state", "authored");
      const live = make();
      before(live, element);
      const restored = element.cloneNode() as HTMLElement;
      const fresh = make();
      then(live, element);
      then(fresh, restored);
      return { element, restored };
    };

    it("orders two leases, the later one written over a value the page put there, as the live page did", () => {
      const { element, restored } = liveAndCopy(
        ["stimeo--first", "stimeo--second"],
        ([first, second], target) => {
          first?.write(target, "first");
          target.setAttribute("data-state", "page-1");
          second?.write(target, "second");
          target.setAttribute("data-state", "page-2");
        },
        ([first, second], target) => {
          second?.write(target, "second-2");
          first?.write(target, "first-2");
        },
      );

      expect(element.getAttribute("data-state")).toBe("second-2");
      expect(restored.getAttribute("data-state")).toBe("second-2");
    });

    it("gives the author's value back and leaves no record once every lease returns, one owner holding beneath and above another", () => {
      const { element, restored } = liveAndCopy(
        ["stimeo--a", "stimeo--b", "stimeo--a"],
        ([first, other, second], target) => {
          first?.write(target, "x");
          other?.write(target, "y");
          second?.write(target, "z");
        },
        (leases, target) => {
          for (const lease of leases) lease.return(target);
        },
      );

      expect([element.getAttribute("data-state"), records(element)]).toEqual(["authored", []]);
      expect([restored.getAttribute("data-state"), records(restored)]).toEqual(["authored", []]);
    });

    it("takes a hold that showed the author's value alone, and so left no record, by its first write on a copy", () => {
      const { element, restored } = liveAndCopy(
        ["stimeo--first", "stimeo--second"],
        ([first], target) => first?.write(target, "authored"),
        ([first, second], target) => {
          second?.write(target, "second");
          first?.write(target, "first");
        },
      );

      expect(element.getAttribute("data-state")).toBe("second");
      expect(restored.getAttribute("data-state")).toBe("first");
    });

    it("gives the hold an owner's record describes to the first of the owner's two leases to write on a copy", () => {
      const { element, restored } = liveAndCopy(
        ["stimeo--twice", "stimeo--twice"],
        ([lower, upper], target) => {
          lower?.write(target, "lower");
          upper?.write(target, "upper");
        },
        ([lower], target) => lower?.write(target, "lower-2"),
      );

      expect(element.getAttribute("data-state")).toBe("upper");
      expect(restored.getAttribute("data-state")).toBe("lower-2");
    });
  });
});

describe("AttributeLease authored value adoption", () => {
  it.each([null, "", "authored"])(
    "adopts an observed page value %s without writing it",
    (value) => {
      const element = document.createElement("div");
      const lease = new AttributeLease("aria-checked", leaseHost("stimeo--adopting"));
      lease.write(element, "false");
      if (value === null) element.removeAttribute("aria-checked");
      else element.setAttribute("aria-checked", value);
      const set = vi.spyOn(element, "setAttribute");
      const remove = vi.spyOn(element, "removeAttribute");
      expect(lease.adopt(element)).toBe(true);
      expect(set.mock.calls.some(([name]) => name === "aria-checked")).toBe(false);
      expect(remove.mock.calls.some(([name]) => name === "aria-checked")).toBe(false);
      lease.write(element, "true");
      lease.return(element);
      expect(element.getAttribute("aria-checked")).toBe(value);
    },
  );

  it("keeps an explicitly repeated value as authored after another controlled write", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("aria-checked", leaseHost("stimeo--repeat"));
    lease.write(element, "false");
    element.setAttribute("aria-checked", "false");
    lease.adopt(element);
    lease.write(element, "true");
    lease.return(element);
    expect(element.getAttribute("aria-checked")).toBe("false");
  });

  it("retains an unchanged hold when a connection resumes", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("tabindex", leaseHost("stimeo--resuming"));
    lease.write(element, "0");
    expect(lease.adopt(element, { ifChanged: true })).toBe(false);
    lease.return(element);
    expect(element.hasAttribute("tabindex")).toBe(false);
  });

  it("adopts a changed value when a connection resumes", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("tabindex", leaseHost("stimeo--changed"));
    lease.write(element, "0");
    element.setAttribute("tabindex", "7");
    expect(lease.adopt(element, { ifChanged: true })).toBe(true);
    lease.write(element, "-1");
    lease.return(element);
    expect(element.getAttribute("tabindex")).toBe("7");
  });

  it("keeps a covering hold during a resumed connection", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("tabindex", leaseHost("stimeo--lower"));
    const upper = new AttributeLease("tabindex", leaseHost("stimeo--upper"));
    lower.write(element, "0");
    upper.write(element, "-1");
    expect(lower.adopt(element, { ifChanged: true })).toBe(false);
    upper.return(element);
    expect(element.getAttribute("tabindex")).toBe("0");
    lower.return(element);
    expect(element.hasAttribute("tabindex")).toBe(false);
  });

  it.each(["lower", "upper"] as const)(
    "carries the new authored value through linked holds when %s returns first",
    (first) => {
      const element = document.createElement("div");
      element.setAttribute("tabindex", "authored");
      const lower = new AttributeLease("tabindex", leaseHost("stimeo--linked-lower"));
      const upper = new AttributeLease("tabindex", leaseHost("stimeo--linked-upper"));
      lower.write(element, "0");
      upper.write(element, "-1");
      element.setAttribute("tabindex", "page");
      lower.adopt(element);
      lower.write(element, "1");
      upper.write(element, "2");
      if (first === "lower") {
        lower.return(element);
        expect(element.getAttribute("tabindex")).toBe("2");
        upper.return(element);
      } else {
        upper.return(element);
        expect(element.getAttribute("tabindex")).toBe("1");
        lower.return(element);
      }
      expect(element.getAttribute("tabindex")).toBe("page");
    },
  );

  it("makes an adopted upper hold independent of the value underneath", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("tabindex", leaseHost("stimeo--independent-lower"));
    const upper = new AttributeLease("tabindex", leaseHost("stimeo--independent-upper"));
    lower.write(element, "0");
    upper.write(element, "-1");
    element.setAttribute("tabindex", "7");
    upper.adopt(element);
    upper.write(element, "1");
    upper.return(element);
    expect(element.getAttribute("tabindex")).toBe("7");
    lower.return(element);
    expect(element.getAttribute("tabindex")).toBe("7");
  });

  it("preserves adopted stacked values on a restored copy", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("tabindex", leaseHost("stimeo--copied-lower"));
    const upper = new AttributeLease("tabindex", leaseHost("stimeo--copied-upper"));
    lower.write(element, "0");
    upper.write(element, "-1");
    element.setAttribute("tabindex", "7");
    lower.adopt(element);
    lower.write(element, "1");
    upper.write(element, "2");
    const copy = element.cloneNode(true) as HTMLElement;
    const copiedLower = new AttributeLease("tabindex", leaseHost("stimeo--copied-lower"));
    const copiedUpper = new AttributeLease("tabindex", leaseHost("stimeo--copied-upper"));
    copiedLower.return(copy);
    expect(copy.getAttribute("tabindex")).toBe("2");
    copiedUpper.return(copy);
    expect(copy.getAttribute("tabindex")).toBe("7");
    expect(copy.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("takes an adopted copy into the lease's held population", () => {
    const element = document.createElement("div");
    const owner = "stimeo--adopted-copy";
    new AttributeLease("tabindex", leaseHost(owner)).write(element, "0");
    const copy = element.cloneNode(true) as HTMLElement;
    copy.setAttribute("tabindex", "7");
    const restored = new AttributeLease("tabindex", leaseHost(owner));
    expect(restored.adopt(copy, { ifChanged: true })).toBe(true);
    restored.returnAll();
    expect(copy.getAttribute("tabindex")).toBe("7");
    expect(copy.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("leaves an unreadable ownership record unadopted without throwing", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("aria-checked", leaseHost("stimeo--unreadable-adopter"));
    element.setAttribute("aria-checked", "true");
    element.setAttribute("data-stimeo--unreadable-adopter-aria-checked-lease", "{");
    const before = element.outerHTML;
    let adopted: boolean | undefined;

    expect(() => {
      adopted = lease.adopt(element, { ifChanged: true });
    }).not.toThrow();
    expect(adopted).toBe(false);
    expect(element.outerHTML).toBe(before);
  });

  it("keeps an unrelated copied lease unknown when its record is removed before return", () => {
    const element = document.createElement("div");
    const owner = "stimeo--unclaimed-copy";
    new AttributeLease("aria-checked", leaseHost(owner)).write(element, "false");
    const copy = element.cloneNode(true) as HTMLElement;
    const unrelated = new AttributeLease("aria-checked", leaseHost("stimeo--unheld-copy-adopter"));
    expect(unrelated.adopt(copy)).toBe(false);
    copy.removeAttribute(`data-${owner}-aria-checked-lease`);
    const restored = new AttributeLease("aria-checked", leaseHost(owner));

    expect(restored.return(copy)).toBe(false);
    expect(copy.getAttribute("aria-checked")).toBe("false");
  });

  it("preserves an independently adopted upper baseline when a lower hold later adopts", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("tabindex", leaseHost("stimeo--barrier-lower"));
    const middle = new AttributeLease("tabindex", leaseHost("stimeo--barrier-middle"));
    const upper = new AttributeLease("tabindex", leaseHost("stimeo--barrier-upper"));
    lower.write(element, "0");
    middle.write(element, "1");
    upper.write(element, "2");
    element.setAttribute("tabindex", "7");
    middle.adopt(element);
    element.setAttribute("tabindex", "9");
    lower.adopt(element);
    upper.write(element, "3");
    upper.return(element);
    expect(element.getAttribute("tabindex")).toBe("1");
    middle.return(element);

    expect(element.getAttribute("tabindex")).toBe("7");
    lower.return(element);
    expect(element.getAttribute("tabindex")).toBe("7");
  });

  it("carries an adopted repeated value into a copy before another controlled write", () => {
    const element = document.createElement("div");
    const owner = "stimeo--immediate-adopt-copy";
    const lease = new AttributeLease("aria-checked", leaseHost(owner));
    lease.write(element, "false");
    element.setAttribute("aria-checked", "false");
    lease.adopt(element);
    const copy = element.cloneNode(true) as HTMLElement;
    const restored = new AttributeLease("aria-checked", leaseHost(owner));
    restored.write(copy, "true");
    restored.return(copy);

    expect(copy.getAttribute("aria-checked")).toBe("false");
  });

  it("leaves an unheld element untouched", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("tabindex", leaseHost("stimeo--unheld"));
    element.setAttribute("tabindex", "7");
    expect(lease.adopt(element)).toBe(false);
    expect(element.outerHTML).toBe('<div tabindex="7"></div>');
  });
});

describe("AttributeLease write notification", () => {
  it("keeps both requests when a second lease hides the element during retreat", () => {
    const element = document.createElement("button");
    const lower = new AttributeLease("hidden", leaseHost("lower"));
    const upper = new AttributeLease("hidden", leaseHost("upper"));
    lower.write(element, null);
    lower.write(element, "", () => upper.write(element, ""));
    expect(element.hidden).toBe(true);
    upper.return(element);
    expect(element.hidden).toBe(true);
    lower.return(element);
    expect(element.outerHTML).toBe("<button></button>");
  });

  it("notifies before a real attribute write, once for each change", () => {
    const element = document.createElement("div");
    const lease = new AttributeLease("tabindex", leaseHost("stimeo--notified"));
    const before: Array<string | null> = [];
    const callback = () => before.push(element.getAttribute("tabindex"));
    lease.write(element, "0", callback);
    lease.write(element, "0", callback);
    lease.write(element, null, callback);
    expect(before).toEqual([null, "0"]);
  });

  it("does not notify for a write covered by another lease", () => {
    const element = document.createElement("div");
    const lower = new AttributeLease("tabindex", leaseHost("stimeo--silent-lower"));
    const upper = new AttributeLease("tabindex", leaseHost("stimeo--silent-upper"));
    lower.write(element, "0");
    upper.write(element, "-1");
    const callback = vi.fn();
    lower.write(element, "1", callback);
    expect(callback).not.toHaveBeenCalled();
    upper.return(element);
    expect(element.getAttribute("tabindex")).toBe("1");
  });
});
