import { afterEach, describe, expect, it } from "vitest";
import { typeKey } from "../helpers/keyboard";
import { leaseHost } from "../helpers/lease_host";
import { separateCopy } from "../helpers/separate_copy";
import { morphAttributes } from "../helpers/turbo_morph";

/**
 * Two copies of a utility on one page — two separately built entries, or an entry beside the
 * barrel — coordinate as one copy does: the leases of an attribute share one stack whichever
 * copy constructed them, a restored copy's records are read under every lease's name, the
 * loans of a `tabindex` are counted together, one Escape press reaches one layer, and the
 * focus traps share one `Tab`, one background and one scroll lock.
 */
describe("two copies of a utility on one page", () => {
  const attributeLeases = () => separateCopy(() => import("../../src/utils/attribute_lease"));
  const styleLeases = () => separateCopy(() => import("../../src/utils/style_property_lease"));
  const stateRegions = () => separateCopy(() => import("../../src/utils/state_regions"));
  const tabindexLoans = () => separateCopy(() => import("../../src/utils/tabindex_loan"));
  const escapeLayers = () => separateCopy(() => import("../../src/utils/escape_layer"));
  const focusTraps = () => separateCopy(() => import("../../src/utils/focus_trap"));

  afterEach(() => {
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
  });

  describe("ARIA ids before their elements enter the document", () => {
    for (const copied of [false, true]) {
      it(`keeps detached ids distinct with ${copied ? "separate copies" : "one copy"}`, async () => {
        const first = await separateCopy(() => import("../../src/utils/aria_ids"));
        const second = copied
          ? await separateCopy(() => import("../../src/utils/aria_ids"))
          : first;
        const one = document.createElement("p");
        const other = document.createElement("p");

        expect(first.ensureId(one, "detached-description")).not.toBe(
          second.ensureId(other, "detached-description"),
        );
        document.body.append(one, other);
        expect(document.getElementById(one.id)).toBe(one);
        expect(document.getElementById(other.id)).toBe(other);
      });
    }
  });

  describe("AttributeLease", () => {
    const textarea = () => {
      const element = document.createElement("textarea");
      element.setAttribute("aria-invalid", "false");
      return element;
    };

    it("keeps the other copy's lease on top when the lower one, which wrote the same value, returns first", async () => {
      const { AttributeLease: First } = await attributeLeases();
      const { AttributeLease: Second } = await attributeLeases();
      const element = textarea();
      const lower = new First<HTMLElement>("aria-invalid", leaseHost("stimeo--lower"));
      const upper = new Second<HTMLElement>("aria-invalid", leaseHost("stimeo--upper"));
      lower.write(element, "true");
      upper.write(element, "true");

      lower.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("true");
      upper.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
    });

    it("writes a base lease of one copy beneath the other copy's lease", async () => {
      const { AttributeLease: First } = await attributeLeases();
      const { AttributeLease: Second } = await attributeLeases();
      const element = textarea();
      const counter = new First<HTMLElement>("aria-invalid", leaseHost("stimeo--counter"));
      const field = new Second<HTMLElement>("aria-invalid", leaseHost("stimeo--field"), {
        base: true,
      });
      counter.write(element, "true");

      field.write(element, "false");
      expect(element.getAttribute("aria-invalid")).toBe("true");
      counter.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("false");
    });

    it("reads a restored copy's records under the names the other copy's leases carry", async () => {
      const { AttributeLease: First } = await attributeLeases();
      const { AttributeLease: Second } = await attributeLeases();
      const element = textarea();
      new First<HTMLElement>("aria-invalid", leaseHost("stimeo--outer")).write(element, "outer");
      new First<HTMLElement>("aria-invalid", leaseHost("stimeo--inner")).write(element, "inner");
      const restored = element.cloneNode() as HTMLElement;
      const outer = new First<HTMLElement>("aria-invalid", leaseHost("stimeo--outer"));
      const inner = new Second<HTMLElement>("aria-invalid", leaseHost("stimeo--inner"));

      inner.return(restored);
      expect(restored.getAttribute("aria-invalid")).toBe("outer");
      outer.return(restored);

      expect(restored.getAttribute("aria-invalid")).toBe("false");
    });

    it("brings a morph to the leases of both copies through the first one's listener", async () => {
      const { AttributeLease: First } = await attributeLeases();
      const { AttributeLease: Second, leasedAuthorValue } = await attributeLeases();
      const element = textarea();
      document.body.append(element);
      const lower = new First<HTMLElement>("aria-invalid", leaseHost("stimeo--lower"));
      const upper = new Second<HTMLElement>("aria-invalid", leaseHost("stimeo--upper"));
      lower.write(element, "spelling");
      upper.write(element, "true");

      morphAttributes(element, { "aria-invalid": "grammar" });
      expect(leasedAuthorValue(element, "aria-invalid")).toBe("grammar");
      upper.write(element, "true");
      upper.return(element);
      // The lower lease has not written since the morph, so the server's value is the one due.
      expect(element.getAttribute("aria-invalid")).toBe("grammar");
      lower.write(element, "spelling");
      upper.write(element, "true");
      upper.return(element);
      expect(element.getAttribute("aria-invalid")).toBe("spelling");
      lower.return(element);

      expect(element.getAttribute("aria-invalid")).toBe("grammar");
    });
  });

  it("keeps what a lease of either copy lasts with across a morph, attribute, declaration and loan", async () => {
    const { AttributeLease: First } = await attributeLeases();
    const { StylePropertyLease } = await styleLeases();
    const { AttributeLease: Second } = await attributeLeases();
    const { TabindexLoan } = await tabindexLoans();
    const element = document.createElement("div");
    element.id = "held";
    document.body.append(element);
    new First("aria-expanded", leaseHost("stimeo--first")).write(element, "true");
    new StylePropertyLease("opacity", leaseHost("stimeo--style")).write(element, "0.5");
    const label = new Second("aria-label", leaseHost("stimeo--second"));
    label.write(element, "Held");
    new TabindexLoan("-1", "stimeo--loan").lend(element);

    morphAttributes(element);

    expect(element.getAttribute("aria-expanded")).toBe("true");
    expect(element.style.getPropertyValue("opacity")).toBe("0.5");
    expect(element.getAttribute("aria-label")).toBe("Held");
    expect(element.getAttribute("tabindex")).toBe("-1");
    expect(label.displaced(element)).toBe(false);
  });

  it("StylePropertyLease keeps the other copy's lease on top when the lower one, which wrote the same declaration, returns first", async () => {
    const { StylePropertyLease: First } = await styleLeases();
    const { StylePropertyLease: Second } = await styleLeases();
    const element = document.createElement("div");
    element.style.setProperty("opacity", "1");
    const lower = new First("opacity", leaseHost("stimeo--lower"));
    const upper = new Second("opacity", leaseHost("stimeo--upper"));
    lower.write(element, "0.5");
    upper.write(element, "0.5");

    lower.return(element);
    expect(element.style.getPropertyValue("opacity")).toBe("0.5");
    upper.return(element);

    expect(element.style.getPropertyValue("opacity")).toBe("1");
  });

  it("StylePropertyLease brings a morph to the leases of both copies through the first one's listener", async () => {
    const { StylePropertyLease: First } = await styleLeases();
    const { StylePropertyLease: Second } = await styleLeases();
    const element = document.createElement("div");
    element.style.setProperty("--progress", "1");
    document.body.append(element);
    const lower = new First("--progress", leaseHost("stimeo--lower"));
    const upper = new Second("--progress", leaseHost("stimeo--upper"));
    lower.write(element, "3");
    upper.write(element, "4");

    morphAttributes(element, { style: "--progress: 2" });
    upper.write(element, "4");
    upper.return(element);
    // The lower lease has not written since the morph, so the server's value is the one due.
    expect(element.style.getPropertyValue("--progress")).toBe("2");
    lower.write(element, "3");
    upper.write(element, "4");
    upper.return(element);
    expect(element.style.getPropertyValue("--progress")).toBe("3");
    lower.return(element);

    expect(element.style.getPropertyValue("--progress")).toBe("2");
  });

  it("returns a region to a hidden lease from another entry before applying hidden", async () => {
    const { AttributeLease } = await attributeLeases();
    const { StateRegions } = await stateRegions();
    const region = document.createElement("button");
    const lower = new AttributeLease("hidden", leaseHost("lower"));
    const upper = new StateRegions({ whenTrue: () => [region] }, leaseHost("upper"));
    const moves: boolean[] = [];
    lower.write(region, null);
    upper.reflect(region, true);
    lower.write(region, "", () => moves.push(region.hasAttribute("hidden")));
    expect(region.hidden).toBe(false);
    expect(moves).toEqual([]);
    upper.release(region);
    expect(moves).toEqual([false]);
    expect(region.hidden).toBe(true);
    lower.return(region);
    expect(region.outerHTML).toBe("<button></button>");
  });

  it("StateRegions keeps the other copy's instance on top when the lower one, which hid the region too, releases first", async () => {
    const { StateRegions: First } = await stateRegions();
    const { StateRegions: Second } = await stateRegions();
    document.body.innerHTML = `<div id="host"><p id="region">Details</p></div>`;
    const host = document.getElementById("host") as HTMLElement;
    const region = document.getElementById("region") as HTMLElement;
    const lower = new First({ whenTrue: () => [region] }, leaseHost("stimeo--lower"));
    const upper = new Second({ whenTrue: () => [region] }, leaseHost("stimeo--upper"));
    lower.reflect(host, false);
    upper.reflect(host, false);

    lower.release(host);
    expect(region.hidden).toBe(true);
    upper.release(host);

    expect(region.hidden).toBe(false);
  });

  it("TabindexLoan keeps a tabindex two copies lend under one owner until the last of them returns", async () => {
    const { TabindexLoan: First } = await tabindexLoans();
    const { TabindexLoan: Second } = await tabindexLoans();
    const element = document.createElement("div");
    const one = new First("-1", "stimeo-focus-trap");
    const other = new Second("-1", "stimeo-focus-trap");
    one.lend(element);
    other.lend(element);

    one.returnAll();
    expect(element.getAttribute("tabindex")).toBe("-1");
    other.returnAll();

    expect(element.hasAttribute("tabindex")).toBe(false);
  });

  it("EscapeLayer hands one press to the layer activated last, whichever copy activated it", async () => {
    const { EscapeLayer: First } = await escapeLayers();
    const { EscapeLayer: Second } = await escapeLayers();
    const dismissed: string[] = [];
    const lower = new First();
    const upper = new Second();
    lower.activate(document, { onDismiss: () => dismissed.push("lower"), regions: () => [] });
    upper.activate(document, { onDismiss: () => dismissed.push("upper"), regions: () => [] });

    // Registry ownership is independent of focus; dispatch through the document's body.
    typeKey(document.body, "Escape");
    expect(dismissed).toEqual(["upper"]);
    expect(upper.ownsEscape).toBe(true);
    upper.deactivate();
    expect(lower.ownsEscape).toBe(true);
    lower.deactivate();
  });

  it("holdsEscapeLayer sees a layer and a modal another copy opened inside the place", async () => {
    const { EscapeLayer: Other } = await escapeLayers();
    const { FocusTrap } = await focusTraps();
    const { holdsEscapeLayer } = await escapeLayers();
    document.body.innerHTML = '<div id="place"><div id="inside"><button>1</button></div></div>';
    const inside = document.getElementById("inside") as HTMLElement;
    const place = inside.parentElement as HTMLElement;
    const layer = new Other();
    layer.activate(document, { onDismiss: () => {}, regions: () => [inside] });
    expect(holdsEscapeLayer(place)).toBe(true);
    layer.deactivate();
    expect(holdsEscapeLayer(place)).toBe(false);

    const trap = new FocusTrap(() => inside, { onEscape: () => {} });
    trap.activate();
    expect(holdsEscapeLayer(place)).toBe(true);
    trap.deactivate();
    expect(holdsEscapeLayer(place)).toBe(false);
  });

  it("retreatFocus stays in a layer another copy opened", async () => {
    const { EscapeLayer: Other } = await escapeLayers();
    const { retreatFocus } = await separateCopy(() => import("../../src/utils/retreat_focus"));
    document.body.innerHTML = `
      <div id="layer"><button id="inside">1</button>
        <div id="notice"><button id="close">2</button></div></div><button id="next">3</button>`;
    const byId = (id: string) => document.getElementById(id) as HTMLElement;
    const layer = new Other();
    layer.activate(document, { onDismiss: () => {}, regions: () => [byId("layer")] });
    byId("close").focus();
    retreatFocus(byId("notice"), null);
    expect(document.activeElement?.id).toBe("inside");
    layer.deactivate();
  });

  it("a copy that keeps no regions is inside no place, and holds no element", async () => {
    const { EscapeLayer, holdsEscapeLayer, openLayerRegions } = await escapeLayers();
    const dismissed: string[] = [];
    const layer = new EscapeLayer();
    layer.activate(document, { onDismiss: () => dismissed.push("own"), regions: () => [] });
    const shared = globalThis as unknown as Record<
      symbol,
      WeakMap<Document, { stack: unknown[] }> | undefined
    >;
    const stack = shared[Symbol.for("stimeo-ui.escape-layer.registry.v1")]?.get(document)?.stack;
    stack?.push({ onDismiss: () => dismissed.push("other"), claims: null });

    expect(holdsEscapeLayer(document.body)).toBe(false);
    expect([...openLayerRegions(document)]).toEqual([]);
    typeKey(document.body, "Escape");
    expect(dismissed).toEqual(["other"]);
    stack?.pop();
    layer.deactivate();
  });

  describe("FocusTrap", () => {
    const mount = () => {
      document.body.innerHTML = `
        <p id="page">Page</p>
        <div id="lower"><button id="lower-first">Lower first</button><button id="lower-last">Lower last</button></div>
        <div id="upper"><button id="upper-first">Upper first</button><button id="upper-last">Upper last</button></div>`;
      return (id: string) => document.getElementById(id) as HTMLElement;
    };
    /** Keeps the focus established by the active trap, including its shadow-root host. */
    const tab = () => typeKey(document.activeElement ?? document.body, "Tab");

    it("hands Tab to the trap activated last and keeps the one below it background", async () => {
      const { FocusTrap: First } = await focusTraps();
      const { FocusTrap: Second } = await focusTraps();
      const byId = mount();
      const lower = new First(() => byId("lower"));
      const upper = new Second(() => byId("upper"));
      lower.activate();
      upper.activate();

      expect(document.activeElement?.id).toBe("upper-first");
      byId("upper-last").focus();
      tab();
      expect(document.activeElement?.id).toBe("upper-first");
      expect([byId("upper").closest("[inert]"), byId("lower").inert, byId("page").inert]).toEqual([
        null,
        true,
        true,
      ]);

      upper.deactivate();
      expect([byId("lower").closest("[inert]"), byId("page").inert]).toEqual([null, true]);
      lower.deactivate({ restoreFocus: false });
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    });

    it("keeps the page locked until the last trap of either copy is released", async () => {
      const { FocusTrap: First } = await focusTraps();
      const { FocusTrap: Second } = await focusTraps();
      const byId = mount();
      document.body.style.overflow = "scroll";
      const lower = new First(() => byId("lower"));
      const upper = new Second(() => byId("upper"));
      lower.activate();
      upper.activate();

      lower.deactivate({ restoreFocus: false });
      expect(document.body.style.overflow).toBe("hidden");
      upper.deactivate({ restoreFocus: false });

      expect(document.body.style.overflow).toBe("scroll");
    });
  });
});
