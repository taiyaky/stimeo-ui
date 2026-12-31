import { beforeEach, describe, expect, it } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { HeldTarget } from "../../src/utils/held_target";
import { leaseHost } from "../helpers/lease_host";
import { morphAttributes } from "../helpers/turbo_morph";

/** Unit tests for the element of a singular target that carries a component's state. */
describe("HeldTarget", () => {
  let host: HTMLElement;
  let inScope: boolean;
  let returned: string[];
  /** The target callbacks the controller got from the helper, `+` an arrival, `-` a departure. */
  let reported: string[];
  let held: HeldTarget;

  const element = (id: string) => {
    const created = document.createElement("div");
    created.id = id;
    created.setAttribute("data-panel", "");
    return created;
  };
  const targets = () => Array.from(host.querySelectorAll<HTMLElement>("[data-panel]"));
  /** What `each` reaches, in order, the current element marked with `*`. */
  const reached = () => {
    const seen: string[] = [];
    held.each(({ id }, isCurrent) => seen.push(isCurrent ? `${id}*` : id));
    return seen;
  };

  beforeEach(() => {
    host = document.createElement("div");
    inScope = true;
    returned = [];
    reported = [];
    const controller = {
      scope: { containsElement: () => inScope },
      panelTargetConnected: ({ id }: HTMLElement) => void reported.push(`+${id}`),
      panelTargetDisconnected: (each: HTMLElement) => {
        reported.push(`-${each.id}`);
        held.depart(each);
      },
    };
    held = new HeldTarget(controller, "panel", targets, ({ id }) => void returned.push(id));
  });

  it("holds nothing before a target resolves", () => {
    expect(held.take()).toBe(false);
    expect(held.current).toBeNull();
    expect(reached()).toEqual([]);
  });

  it("takes the first target and says so once", () => {
    host.append(element("a"), element("b"));

    expect(held.take()).toBe(true);
    expect(held.current?.id).toBe("a");
    expect(held.take()).toBe(false);
    expect(reached()).toEqual(["a*"]);
  });

  it("stays on the current element while no target resolves", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.removeAttribute("data-panel");

    expect(held.take()).toBe(false);
    expect(held.current).toBe(a);
    expect(reached()).toEqual(["a*"]);
    expect(returned).toEqual([]);
  });

  it("moves onto another target and still reaches the earlier one, before the current one", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.removeAttribute("data-panel");
    host.append(element("b"));

    expect(held.take()).toBe(true);
    expect(held.current?.id).toBe("b");
    expect(reached()).toEqual(["a", "b*"]);
  });

  it("lists the elements still held from before the current one", () => {
    const [a, b] = [element("a"), element("b")];
    host.append(a);
    held.take();
    expect(held.earlier).toEqual([]);

    host.prepend(b);
    held.take();
    expect(held.earlier).toEqual([a]);
    expect(held.current).toBe(b);
  });

  it("moves onto another target for a read, and still reports the move to the next take", () => {
    const [a, b] = [element("a"), element("b")];
    host.append(a);
    held.take();

    host.prepend(b);

    expect(held.resolve()?.id).toBe("b");
    expect(held.resolve()?.id).toBe("b");
    expect(reached()).toEqual(["a", "b*"]);
    expect(held.take()).toBe(true);
    expect(held.take()).toBe(false);
  });

  it("reads the current element while no target resolves, and nothing once it departed", () => {
    expect(held.resolve()).toBeNull();
    const a = element("a");
    host.append(a);
    held.take();

    a.removeAttribute("data-panel");

    expect(held.resolve()).toBe(a);
    held.depart(a);
    expect(held.resolve()).toBeNull();
    expect(held.take()).toBe(true);
  });

  it("moves back onto an earlier element that is first again", () => {
    const a = element("a");
    const b = element("b");
    host.append(a);
    held.take();
    a.before(b);
    held.take();
    expect(reached()).toEqual(["a", "b*"]);
    b.before(a);

    expect(held.take()).toBe(true);
    expect(held.current).toBe(a);
    expect(reached()).toEqual(["b", "a*"]);
  });

  it("reaches each element once when a write lets go of one", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.before(element("b"));
    held.take();
    a.remove();
    const seen: string[] = [];

    held.each((each) => {
      seen.push(each.id);
      held.depart(a);
    });

    expect(seen).toEqual(["a", "b"]);
  });

  it("gives a departed element back and says the current one changed", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.remove();
    held.depart(a);

    expect(returned).toEqual(["a"]);
    expect(held.current).toBeNull();
    expect(reached()).toEqual([]);
    expect(held.take()).toBe(true);
    expect(held.take()).toBe(false);
  });

  it("moves onto the target left after a departure", () => {
    const a = element("a");
    host.append(a, element("b"));
    held.take();
    a.remove();
    held.depart(a);

    expect(held.take()).toBe(true);
    expect(reached()).toEqual(["b*"]);
  });

  it("finds the target left after a departure while its attribute is away", () => {
    const [a, b] = [element("a"), element("b")];
    host.append(a, b);
    held.take();
    a.remove();
    held.depart(a);
    // The component reads the element that left as gone until it moves on by itself.
    expect(held.current).toBeNull();
    b.removeAttribute("data-panel");

    expect(held.take()).toBe(true);
    expect(reached()).toEqual(["b*"]);
  });

  it("finds nothing once the target left after a departure departs too", () => {
    const [a, b] = [element("a"), element("b")];
    host.append(a, b);
    held.take();
    a.remove();
    held.depart(a);
    b.removeAttribute("data-panel");
    held.depart(b);

    expect(held.resolve()).toBeNull();
  });

  it("stays on the current element rather than on the one a departure left first", () => {
    const [a, b, c] = [element("a"), element("b"), element("c")];
    host.append(a, b);
    held.take();
    a.remove();
    held.depart(a);
    b.before(c);
    held.take();
    c.removeAttribute("data-panel");
    b.removeAttribute("data-panel");

    expect(held.resolve()).toBe(c);
  });

  it("holds nothing that is still listed once the controller has left it", async () => {
    host.append(element("a"));
    held.take();
    inScope = false;
    await Promise.resolve();
    expect(reported).toEqual(["-a"]);

    // Stimulus goes on listing the element the controller was on.
    expect(targets()).toHaveLength(1);
    expect(held.take()).toBe(true);
    expect(held.current).toBeNull();
    await Promise.resolve();
    expect(reported).toEqual(["-a"]);
  });

  it("keeps an element whose departure is delivered while it still resolves", () => {
    const a = element("a");
    host.append(a);
    held.take();

    held.depart(a);

    expect(returned).toEqual([]);
    expect(held.current).toBe(a);
    expect(held.take()).toBe(false);
  });

  it("keeps the current element when an earlier one departs", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.before(element("b"));
    held.take();
    a.remove();
    held.depart(a);

    expect(returned).toEqual(["a"]);
    expect(held.take()).toBe(false);
    expect(reached()).toEqual(["b*"]);
  });

  it("gives back an element that still matches but left the controller's scope", () => {
    const a = element("a");
    host.append(a);
    held.take();
    inScope = false;

    held.depart(a);

    expect(returned).toEqual(["a"]);
    expect(held.current).toBeNull();
  });

  it("gives back an element it never held", () => {
    host.append(element("a"));
    held.take();

    held.depart(element("copy"));

    expect(returned).toEqual(["copy"]);
    expect(held.current?.id).toBe("a");
  });

  it("starts a connection on the first target and gives back what left while it was away", () => {
    const a = element("a");
    const b = element("b");
    host.append(a);
    held.take();
    a.before(b);
    held.take();
    a.remove();

    held.connect();

    expect(returned).toEqual(["a"]);
    expect(reached()).toEqual(["b*"]);
    expect(held.take()).toBe(false);
  });

  it("starts a connection with nothing once its element left while it was away", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.remove();

    held.connect();

    expect(returned).toEqual(["a"]);
    expect(held.current).toBeNull();
    expect(held.take()).toBe(false);
  });

  it("moves onto the first target and reaches every element in one call", () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.before(element("b"));
    const seen: string[] = [];

    held.show(({ id }, isCurrent) => void seen.push(isCurrent ? `${id}*` : id));

    expect(seen).toEqual(["a", "b*"]);
    expect(held.take()).toBe(false);
  });

  it("reports the departure of an element that came and went within one task", async () => {
    host.append(element("a"));
    held.take();
    const passing = element("passing");
    host.prepend(passing);
    held.take();
    passing.remove();
    expect(held.current).toBe(passing);

    await Promise.resolve();

    expect(reported).toEqual(["-passing"]);
    expect(returned).toEqual(["passing"]);
    expect(held.current).toBeNull();
    held.take();
    expect(reached()).toEqual(["a*"]);
  });

  it("reports the departure of an element that left the scope within the task", async () => {
    host.append(element("a"));
    held.take();
    inScope = false;

    await Promise.resolve();

    expect(reported).toEqual(["-a"]);
    expect(returned).toEqual(["a"]);
  });

  it("reports nothing for an element that is still the first target after the task", async () => {
    host.append(element("a"));
    held.take();

    await Promise.resolve();

    expect(reported).toEqual([]);
    expect(reached()).toEqual(["a*"]);
  });

  it("reports nothing for an earlier element that is still a target behind the first", async () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.before(element("b"));
    held.take();

    await Promise.resolve();

    expect(reported).toEqual([]);
    expect(reached()).toEqual(["a", "b*"]);
  });

  it("reports nothing for an element whose departure was reported in the meantime", async () => {
    const a = element("a");
    host.append(a);
    held.take();
    a.remove();
    held.depart(a);

    await Promise.resolve();

    expect(reported).toEqual([]);
    expect(returned).toEqual(["a"]);
  });

  it("reports an element that stood first only for the task as one that moved", async () => {
    const a = element("a");
    host.append(a, element("b"));
    held.take();
    await Promise.resolve();
    a.removeAttribute("data-panel");
    held.take();
    a.setAttribute("data-panel", "");

    await Promise.resolve();

    expect(reported).toEqual(["-b", "+b"]);
    expect(returned).toEqual([]);
    expect(held.take()).toBe(true);
    expect(reached()).toEqual(["b", "a*"]);
  });

  describe("tells an element of another item from the one it moved off", () => {
    /** Has the only target leave, as its delivered departure tells the component. */
    const leave = () => {
      const former = held.current;
      if (!former) return;
      former.remove();
      held.depart(former);
      held.take();
    };
    const replace = (id: string, value = "") => {
      leave();
      const next = element(id);
      if (value) next.dataset.value = value;
      host.append(next);
      held.take();
    };

    it.each<[string, [id: string, value?: string], [id: string, value?: string], boolean]>([
      ["the same id", ["a"], ["a"], false],
      ["another id", ["a"], ["b"], true],
      ["no id", ["a"], [""], true],
      ["an id after none", [""], ["b"], true],
      ["no id after none", [""], [""], true],
      ["the same data-value", ["", "x"], ["", "x"], false],
      ["another data-value", ["", "x"], ["", "y"], true],
      ["another data-value beside the same id", ["a", "x"], ["a", "y"], true],
    ])("by %s", (_, former, next, isOther) => {
      replace(...former);
      expect(held.isOther).toBe(false);

      replace(...next);

      expect(held.isOther).toBe(isOther);
    });

    it("not in the same element that comes back, whether it has an id or not", () => {
      replace("");
      const only = held.current as HTMLElement;
      leave();

      host.append(only);

      expect(held.take()).toBe(true);
      expect(held.isOther).toBe(false);
    });

    it("across a time without one", () => {
      replace("a");
      leave();
      expect(held.current).toBeNull();
      expect(held.isOther).toBe(false);

      replace("b");
      expect(held.isOther).toBe(true);
      expect(held.take()).toBe(false);
      expect(held.isOther).toBe(true);
    });

    it("by the id it had last", () => {
      replace("a");
      (held.current as HTMLElement).id = "b";

      replace("b");

      expect(held.isOther).toBe(false);
    });

    it.each(["a", ""])(
      "once the former one has left, not while its attribute is away: %o",
      (id) => {
        replace(id);
        const a = held.current as HTMLElement;
        a.removeAttribute("data-panel");
        host.append(element("b"));

        expect(held.take()).toBe(true);
        expect(held.current?.id).toBe("b");
        expect(held.isOther).toBe(false);
        held.depart(a);

        // It is the element the component moved onto before, so that is no second move.
        expect(held.take()).toBe(false);
        expect(held.current?.id).toBe("b");
        expect(held.isOther).toBe(true);
      },
    );

    it("not in the one whose attribute was away, once it is first again", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      host.append(element("b"));
      held.take();
      a.setAttribute("data-panel", "");

      expect(held.take()).toBe(true);
      expect(held.current).toBe(a);
      expect(held.isOther).toBe(false);
      a.remove();
      held.depart(a);
      expect(held.take()).toBe(true);
      expect(held.isOther).toBe(true);
    });

    it("not once some other target has left while its attribute is away", () => {
      replace("a");
      held.current?.removeAttribute("data-panel");
      const behind = element("c");
      host.append(element("b"), behind);
      held.take();

      behind.remove();
      held.depart(behind);

      expect(held.current?.id).toBe("b");
      expect(held.isOther).toBe(false);
    });

    it("at once where the former one stays a target behind it", () => {
      replace("a");
      host.prepend(element("b"));

      expect(held.take()).toBe(true);
      expect(held.current?.id).toBe("b");
      expect(held.isOther).toBe(true);
    });

    it("not after the departure of one it no longer stands in for", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      host.append(element("b"));
      held.take();
      held.renew();
      held.depart(a);

      expect(held.take()).toBe(false);
      expect(held.isOther).toBe(false);
    });

    it("not where the state was given while its attribute was away and stayed away", async () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      held.renew();
      await Promise.resolve();
      a.remove();
      held.depart(a);

      replace("b");

      expect(held.isOther).toBe(false);
    });

    it("not where the state was given once the one that stood in had left as well", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.remove();
      const b = element("b");
      host.append(b);
      held.take();
      b.remove();
      held.renew();
      held.depart(a);
      held.depart(b);

      replace("c");

      expect(held.isOther).toBe(false);
    });

    it.each([
      ["the former one first", "a", 0, true],
      ["the former one first", "b", 0, false],
      ["the former one last", "a", 1, true],
      ["the former one last", "b", 1, false],
    ])(
      "from the stand-in the state was given to, where both have left, %s, and %s comes",
      (_, id, order, isOther) => {
        replace("a");
        const a = held.current as HTMLElement;
        a.remove();
        const b = element("b");
        host.append(b);
        held.take();
        held.renew();
        b.remove();
        for (const former of order ? [b, a] : [a, b]) held.depart(former);

        replace(id);

        expect(held.isOther).toBe(isOther);
      },
    );

    it("where the state was given while its attribute was away for part of a task", async () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      held.renew();
      a.setAttribute("data-panel", "");
      await Promise.resolve();

      replace("b");

      expect(held.isOther).toBe(true);
    });

    it("at once where its attribute is back before another comes ahead of it", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      held.renew();
      a.setAttribute("data-panel", "");
      host.prepend(element("b"));

      expect(held.take()).toBe(true);
      expect(held.current?.id).toBe("b");
      expect(held.isOther).toBe(true);
    });

    it("in the one that is back after another took the state over meanwhile", async () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      held.renew();
      const b = element("b");
      host.append(b);
      held.take();
      a.setAttribute("data-panel", "");
      held.take();
      await Promise.resolve();

      expect(held.current).toBe(a);
      expect(held.isOther).toBe(true);
    });

    it("in the one whose attribute was away, once its departure was delivered", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      host.append(element("b"));
      held.take();
      held.renew();
      held.depart(a);

      a.setAttribute("data-panel", "");

      expect(held.take()).toBe(true);
      expect(held.current).toBe(a);
      expect(held.isOther).toBe(true);
    });

    it("once the former one's attribute is back behind it", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      host.prepend(element("b"));
      held.take();
      expect(held.isOther).toBe(false);

      a.setAttribute("data-panel", "");

      expect(held.take()).toBe(false);
      expect(held.current?.id).toBe("b");
      expect(held.isOther).toBe(true);
    });

    it.each([
      ["the one that was away, first again", "after", "a"],
      ["the one that stood in, still ahead", "before", "b"],
    ] as const)(
      "not in the one that stays where the state was given in between: %s",
      (_, place, id) => {
        replace("a");
        const a = held.current as HTMLElement;
        a.removeAttribute("data-panel");
        a[place](element("b"));
        held.take();
        held.renew();
        expect(held.take()).toBe(false);

        a.setAttribute("data-panel", "");

        expect(held.take()).toBe(id === "a");
        expect(held.current?.id).toBe(id);
        expect(held.isOther).toBe(false);
        // From then on the state is that one's alone.
        replace(id === "a" ? "b" : "a");
        expect(held.isOther).toBe(true);
      },
    );

    it("not in the one whose attribute was away, after two others in a row stood in for it", () => {
      replace("a");
      const a = held.current as HTMLElement;
      a.removeAttribute("data-panel");
      for (const id of ["b", "c"]) {
        host.querySelector("[data-panel]")?.removeAttribute("data-panel");
        host.append(element(id));
        held.take();
        expect(held.isOther).toBe(false);
      }

      a.setAttribute("data-panel", "");

      expect(held.take()).toBe(true);
      expect(held.current).toBe(a);
      expect(held.isOther).toBe(false);
    });

    it.each([
      ["the same item again", "a", false],
      ["another item with the same id twice", "b", true],
      ["a third item", "c", true],
    ])(
      "by the element the state is of, where two replace it within a task: %s",
      (_, id, isOther) => {
        replace("a");
        const former = held.current as HTMLElement;
        const between = element("b");
        former.replaceWith(between);
        held.take();
        between.replaceWith(element(id));

        held.depart(former);
        held.depart(between);

        expect(held.take()).toBe(true);
        expect(held.current?.id).toBe(id);
        expect(held.isOther).toBe(isOther);
      },
    );

    it.each([
      ["has left", (panel: HTMLElement) => panel.remove()],
      ["lost its attribute", (panel: HTMLElement) => panel.removeAttribute("data-panel")],
    ])("not where the state was given after the current one %s", (_, away) => {
      replace("a");
      const a = held.current as HTMLElement;
      away(a);
      held.take();
      held.renew();
      held.take();
      held.depart(a);
      held.take();

      host.append(element("b"));

      expect(held.take()).toBe(true);
      expect(held.isOther).toBe(false);
    });

    it("until the state is one of its own", () => {
      replace("a");
      leave();
      held.renew();

      replace("b");

      expect(held.isOther).toBe(false);
      replace("c");
      expect(held.isOther).toBe(true);
    });
  });

  it("finds the owner of a node on the current element and on the targets behind it", () => {
    host.append(element("a"), element("b"));
    const [first, second] = targets() as [HTMLElement, HTMLElement];
    const inside = document.createElement("span");
    first.append(inside);
    held.take();

    expect(held.ownerOf(inside)).toBe(first);
    expect(held.ownerOf(second)).toBe(second);
    expect(held.ownerOf(host)).toBeNull();
    expect(held.ownerOf(null)).toBeNull();
    expect(held.current).toBe(first);
  });

  it("finds the owner of a node on an element whose attribute is away", () => {
    host.append(element("a"), element("b"));
    const first = targets()[0] as HTMLElement;
    held.take();

    first.removeAttribute("data-panel");

    expect(held.ownerOf(first)).toBe(first);
    held.depart(first);
    expect(held.ownerOf(first)).toBeNull();
  });

  it("needs no callback of the controller's own", async () => {
    held = new HeldTarget({ scope: { containsElement: () => inScope } }, "panel", targets);
    const a = element("a");
    host.append(a);
    held.take();
    a.remove();

    await Promise.resolve();

    expect(reached()).toEqual(["a*"]);
    held.depart(a);
    expect(reached()).toEqual([]);
  });
});

/**
 * What a component writes through its lease on the elements it holds, once a Turbo morph has
 * replaced those values: a value written again is the component's, and one that was not is the
 * server's.
 */
describe("HeldTarget over a lease whose values a morph replaced", () => {
  let host: HTMLElement;
  let open: boolean;
  let hidden: AttributeLease<HTMLElement>;
  let held: HeldTarget;

  const targets = () => Array.from(host.querySelectorAll<HTMLElement>("[data-panel]"));
  const panel = () => {
    const created = document.createElement("div");
    created.setAttribute("data-panel", "");
    return created;
  };
  const reflect = () =>
    held.each((element, isCurrent) => hidden.write(element, isCurrent && open ? null : ""));
  /** The server renders the panel again, with or without `hidden`. */
  const renders = (element: HTMLElement, isHidden: boolean) =>
    morphAttributes(element, { "data-panel": "", hidden: isHidden ? "" : null });
  /** What `element` shows once another component has borrowed its `hidden` and given it back. */
  const afterLoan = (element: HTMLElement) => {
    const other = new AttributeLease<HTMLElement>("hidden", leaseHost("other"));
    other.write(element, element.hidden ? null : "");
    other.return(element);
    return element.hidden;
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("div");
    document.body.append(host);
    open = true;
    hidden = new AttributeLease<HTMLElement>("hidden", leaseHost("held"));
    const controller = {
      scope: { containsElement: () => true },
      panelTargetConnected: () => void (held.take() && reflect()),
      panelTargetDisconnected: (element: HTMLElement) => {
        held.depart(element);
        if (held.take()) reflect();
      },
    };
    held = new HeldTarget(controller, "panel", targets, (element) => void hidden.return(element));
  });

  it("goes back to the state written again on the current element, not to the server's", () => {
    const current = panel();
    current.hidden = true;
    host.append(current);
    held.take();
    reflect();
    renders(current, true);
    expect(current.hidden).toBe(true);

    reflect();

    expect(current.hidden).toBe(false);
    expect(afterLoan(current)).toBe(false);
    current.removeAttribute("data-panel");
    held.depart(current);
    expect(current.hidden).toBe(true);
  });

  it("goes back to the state written again while the target attribute is away", () => {
    const current = panel();
    current.hidden = true;
    host.append(current);
    held.take();
    reflect();
    renders(current, true);
    current.removeAttribute("data-panel");

    expect(held.take()).toBe(false);
    reflect();
    current.setAttribute("data-panel", "");

    expect(current.hidden).toBe(false);
    expect(afterLoan(current)).toBe(false);
  });

  it("goes back to the state written again on an earlier element", () => {
    const [former, next] = [panel(), panel()];
    host.append(former);
    held.take();
    reflect();
    host.prepend(next);
    held.take();
    reflect();
    renders(former, false);
    expect(former.hidden).toBe(false);

    reflect();

    expect(former.hidden).toBe(true);
    expect(afterLoan(former)).toBe(true);
    former.removeAttribute("data-panel");
    held.depart(former);
    expect(former.hidden).toBe(false);
  });

  it("goes back to the state written once an element that stood first for the task moved", async () => {
    const [former, passing] = [panel(), panel()];
    former.hidden = true;
    host.append(former, passing);
    held.take();
    reflect();
    renders(former, true);
    former.removeAttribute("data-panel");
    if (held.take()) reflect();
    former.setAttribute("data-panel", "");
    await Promise.resolve();

    expect(held.current).toBe(former);
    expect(former.hidden).toBe(false);
    expect(afterLoan(former)).toBe(false);
    expect(afterLoan(passing)).toBe(true);
  });

  it("goes back to the state written again beneath a loan that lies over it", () => {
    const current = panel();
    current.hidden = true;
    host.append(current);
    held.take();
    reflect();
    renders(current, true);
    const other = new AttributeLease<HTMLElement>("hidden", leaseHost("other"));
    other.write(current, "until-found");

    current.removeAttribute("data-panel");
    held.show((element) => void hidden.write(element, null));
    current.setAttribute("data-panel", "");
    expect(current.getAttribute("hidden")).toBe("until-found");
    other.return(current);

    expect(current.hidden).toBe(false);
  });

  it("leaves the server's value where nothing was written again", () => {
    const current = panel();
    current.hidden = true;
    host.append(current);
    held.take();
    reflect();
    const other = new AttributeLease<HTMLElement>("hidden", leaseHost("other"));
    other.write(current, "until-found");
    renders(current, true);

    other.write(current, "until-found");
    other.return(current);

    expect(current.hidden).toBe(true);
    current.removeAttribute("data-panel");
    held.depart(current);
    expect(current.hidden).toBe(true);
  });
});
