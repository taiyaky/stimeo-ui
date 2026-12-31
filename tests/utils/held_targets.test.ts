import { beforeEach, describe, expect, it } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { HeldTargets } from "../../src/utils/held_targets";
import { leaseHost } from "../helpers/lease_host";

/** Unit tests for the elements of a plural target, each of which shows a state of its own. */
describe("HeldTargets", () => {
  let host: HTMLElement;
  let returned: string[];
  /** The departures the controller got, from Stimulus' stand-in below or from the helper. */
  let departed: string[];
  let held: HeldTargets;

  const element = (id: string) => {
    const created = document.createElement("div");
    created.id = id;
    created.setAttribute("data-test-target", "item");
    return created;
  };
  const add = (id: string) => host.appendChild(element(id));
  const ids = () => held.all.map(({ id }) => id);
  const controller = {
    identifier: "test",
    scope: { containsElement: (each: Element) => each.closest("[data-host]") === host },
    itemTargetDisconnected: (each: HTMLElement) => {
      departed.push(each.id);
      held.depart(each);
    },
  };
  const marked = '[data-test-target~="item"]';
  const targets = () => [
    ...(host.matches(marked) ? [host] : []),
    ...host.querySelectorAll<HTMLElement>(marked),
  ];

  beforeEach(() => {
    host = document.createElement("div");
    host.setAttribute("data-host", "");
    document.body.replaceChildren(host);
    returned = [];
    departed = [];
    held = new HeldTargets(controller, "item", targets, ({ id }) => void returned.push(id));
  });

  it("lists the targets that resolve, in document order", () => {
    expect(ids()).toEqual([]);
    add("a");
    add("b");
    expect(ids()).toEqual(["a", "b"]);
    host.prepend(element("c"));
    expect(ids()).toEqual(["c", "a", "b"]);
  });

  it("keeps the place of an element whose attribute is away", () => {
    const a = add("a");
    const b = add("b");
    add("c");
    held.connect();
    a.removeAttribute("data-test-target");
    b.removeAttribute("data-test-target");
    expect(ids()).toEqual(["a", "b", "c"]);
    a.setAttribute("data-test-target", "item");
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(returned).toEqual([]);
  });

  it("does not list an element whose attribute was away before the first look", () => {
    const a = add("a");
    add("b");
    a.removeAttribute("data-test-target");
    expect(ids()).toEqual(["b"]);
  });

  it("leaves out an element that left the controller, before its departure is delivered", () => {
    const a = add("a");
    const b = add("b");
    add("c");
    const nested = document.createElement("div");
    nested.setAttribute("data-host", "");
    host.append(nested);
    held.connect();
    a.remove();
    nested.append(b);
    b.removeAttribute("data-test-target");
    expect(ids()).toEqual(["c"]);
    expect(returned).toEqual([]);
  });

  it("leaves out the controller's element once the identifier has left it", () => {
    host.setAttribute("data-test-target", "item");
    host.id = "root";
    add("a");
    expect(ids()).toEqual(["root", "a"]);
    host.removeAttribute("data-host");
    expect(held.all).toEqual([]);
  });

  it("answers for one element, and for the owner of a node, while the attribute is away", () => {
    const a = add("a");
    const b = add("b");
    const inside = a.appendChild(document.createElement("span"));
    held.connect();
    a.removeAttribute("data-test-target");

    expect(held.includes(a)).toBe(true);
    expect(held.includes(inside)).toBe(false);
    expect(held.includes(null)).toBe(false);
    expect(held.ownerOf(inside)).toBe(a);
    expect(held.ownerOf(b)).toBe(b);
    expect(held.ownerOf(document.body)).toBeNull();
  });

  it("answers for one that has just come, and not for one that has left", async () => {
    const a = add("a");
    held.connect();
    await Promise.resolve();
    const b = add("b");

    expect(held.includes(b)).toBe(true);
    b.remove();
    a.remove();
    expect([held.includes(a), held.includes(b)]).toEqual([false, false]);
    await Promise.resolve();
    // It was asked for while it was one, so its departure is made up for.
    expect(departed).toEqual(["b"]);
  });

  it("gives an element back and forgets it once its departure is delivered", () => {
    const a = add("a");
    add("b");
    held.connect();
    a.removeAttribute("data-test-target");
    expect(held.depart(a)).toBe(true);

    expect(returned).toEqual(["a"]);
    expect(ids()).toEqual(["b"]);
  });

  it("keeps an element that moved within the controller", () => {
    const a = add("a");
    add("b");
    held.connect();
    host.append(a);
    expect(held.depart(a)).toBe(false);

    expect(returned).toEqual([]);
    expect(ids()).toEqual(["b", "a"]);
    a.removeAttribute("data-test-target");
    expect(ids()).toEqual(["b", "a"]);
  });

  it("gives back an element it never listed", () => {
    held.depart(element("cached"));
    expect(returned).toEqual(["cached"]);
  });

  it("gives back what left while the controller was away, on the next connection", () => {
    const a = add("a");
    const b = add("b");
    add("c");
    held.connect();
    a.removeAttribute("data-test-target");
    b.remove();
    held.connect();

    expect(returned).toEqual(["a", "b"]);
    expect(ids()).toEqual(["c"]);
  });

  it("holds the elements of a connection before anything asks for them", () => {
    const a = add("a");
    held.connect();
    a.removeAttribute("data-test-target");
    expect(ids()).toEqual(["a"]);
  });

  it("reports an element that came and went within one task", async () => {
    const a = add("a");
    const b = add("b");
    add("c");
    expect(ids()).toEqual(["a", "b", "c"]);
    a.removeAttribute("data-test-target");
    b.remove();
    expect(departed).toEqual([]);
    await Promise.resolve();

    expect(departed).toEqual(["a", "b"]);
    expect(returned).toEqual(["a", "b"]);
    expect(ids()).toEqual(["c"]);
  });

  it("reads the list once for a connection, however many elements arrive or leave", async () => {
    let reads = 0;
    const counted = () => {
      reads += 1;
      return targets();
    };
    held = new HeldTargets(controller, "item", counted);
    const all = ["a", "b", "c", "d"].map(add);
    held.connect();
    await Promise.resolve();
    expect(reads).toBe(1);
    expect(all.every((each) => held.includes(each))).toBe(true);
    expect(reads).toBe(1);

    held.connect();
    expect(reads).toBe(2);
    for (const each of all) held.depart(each);
    host.replaceChildren();
    for (const each of all) held.depart(each);
    expect(reads).toBe(2);
  });

  it("does not report a departure twice", async () => {
    const a = add("a");
    expect(ids()).toEqual(["a"]);
    a.remove();
    held.depart(a);
    await Promise.resolve();

    expect(departed).toEqual([]);
    expect(returned).toEqual(["a"]);
  });

  it("gives the state of an element that left to no element of another item", async () => {
    const checked = new AttributeLease<HTMLElement>("aria-checked", leaseHost("test"));
    held = new HeldTargets(controller, "item", targets, (each) => checked.return(each));
    const a = add("a");
    held.connect();
    checked.write(a, "true");

    // The mark leaves for good, and the next item takes the place while nothing is delivered.
    a.removeAttribute("data-test-target");
    const b = element("b");
    a.replaceWith(b);
    expect(held.all).toEqual([b]);
    expect(b.hasAttribute("aria-checked")).toBe(false);
    expect(a.getAttribute("aria-checked")).toBe("true");

    held.depart(a);
    await Promise.resolve();
    expect(held.all).toEqual([b]);
    expect(b.hasAttribute("aria-checked")).toBe(false);
    expect(a.hasAttribute("aria-checked")).toBe(false);
    expect(departed).toEqual([]);
  });

  it("does not need a callback of the component's, nor something to give back", async () => {
    held = new HeldTargets({ identifier: "test", scope: controller.scope }, "item", targets);
    const a = add("a");
    expect(ids()).toEqual(["a"]);
    a.removeAttribute("data-test-target");
    await Promise.resolve();

    expect(ids()).toEqual(["a"]);
    held.depart(a);
    expect(ids()).toEqual([]);
  });
});
