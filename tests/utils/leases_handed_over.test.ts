import { afterEach, describe, expect, it } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { StylePropertyLease } from "../../src/utils/style_property_lease";
import { byId, query } from "../helpers/dom";
import { leaseHost } from "../helpers/lease_host";
import { morphElement } from "../helpers/turbo_morph";

/** The element of a controller with the identifier the lease writes under. */
const host = (content: string, attributes = "") =>
  `<div data-controller="stimeo--other stimeo--host" ${attributes}>${content}</div>`;
/** The host the lease writes for, which the test connects. */
const own = (content: string, attributes = "") => host(content, `data-own ${attributes}`);
const HELD = '<p id="held" data-state="closed" style="--size: 1px"></p>';

/** What the server renders before and after, and whether what the lease wrote is still there. */
const MOVES: readonly (readonly [string, string, string, boolean])[] = [
  [
    "in the container of another item",
    `<section id="one">${own(HELD)}</section>`,
    `<section id="two">${host(HELD)}</section>`,
    false,
  ],
  [
    "in another controller of its kind, while both stay",
    own(HELD, 'id="a"') + host("", 'id="b"'),
    host("", 'id="a"') + host(HELD, 'id="b"'),
    false,
  ],
  [
    "in another wrapper of its own controller",
    own(`<section id="one">${HELD}</section>`, 'id="a"'),
    host(`<section id="two">${HELD}</section>`, 'id="a"'),
    true,
  ],
  [
    "in its controller, which moves",
    `${own(HELD, 'id="a"')}<section id="two"></section>`,
    `<section id="two">${host(HELD, 'id="a"')}</section>`,
    true,
  ],
  [
    "in one of its kind inside its own",
    own(host(HELD, 'id="b"'), 'id="a"'),
    host(host(HELD, 'id="b"'), 'id="a"'),
    true,
  ],
  [
    "outside its controller, where it has been",
    own("", 'id="a"') + HELD,
    host("", 'id="a"') + HELD,
    true,
  ],
  [
    "outside its controller, in one of another kind",
    `${own("", 'id="a"')}<div data-controller="stimeo--host-group" id="b">${HELD}</div>`,
    `${host("", 'id="a"')}<div data-controller="stimeo--host-group" id="b">${HELD}</div>`,
    true,
  ],
  [
    "out of its controller, in none",
    own(HELD, 'id="a"'),
    `${host("", 'id="a"')}<section>${HELD}</section>`,
    true,
  ],
];

const LEASES = {
  AttributeLease: () => {
    const lease = new AttributeLease<HTMLElement>("data-state", connect());
    return {
      lease,
      write: () => lease.write(byId("held"), "open"),
      shown: () => byId("held").getAttribute("data-state"),
      values: ["closed", "open"],
    };
  },
  StylePropertyLease: () => {
    const lease = new StylePropertyLease("--size", connect());
    return {
      lease,
      write: () => lease.write(byId("held"), "9px"),
      shown: () => byId("held").style.getPropertyValue("--size"),
      values: ["1px", "9px"],
    };
  },
};

/** Puts the stub of a connected controller in the place the page has for it. */
function connect() {
  const stub = leaseHost();
  const place = query("[data-own]");
  for (const { name, value } of place.attributes) stub.element.setAttribute(name, value);
  stub.element.append(...place.childNodes);
  place.replaceWith(stub.element);
  return stub;
}

describe.each(Object.entries(LEASES))("%s through a morph that renders its element", (_, take) => {
  const page = (content: string) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = content;
    return root;
  };

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each(MOVES)("%s", (_place, before, after, isKept) => {
    document.body.replaceChildren(page(before));
    const { lease, write, shown, values } = take();
    const element = byId("held");
    const [author, written] = values;
    write();
    expect(shown()).toBe(written);

    for (const _again of [1, 2]) {
      morphElement(byId("page"), page(after));
      expect(byId("held")).toBe(element);
      expect(shown()).toBe(isKept ? written : author);
      expect(lease.displaced(element)).toBe(!isKept);
    }
    lease.return(element);

    expect(shown()).toBe(author);
  });
});
