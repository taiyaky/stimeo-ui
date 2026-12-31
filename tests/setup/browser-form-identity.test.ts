import { Application, Controller } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";

/**
 * The setup shim makes happy-dom hand a page one object per `<form>` and `<select>`, as
 * a browser does: a mutation record and `closest()` name the element a query returns.
 * The `<div>` rows are the control, an element happy-dom does not wrap.
 */
describe.each([
  { tag: "form", child: '<input name="q">' },
  { tag: "select", child: "<option>One</option>" },
  { tag: "div", child: "<span></span>" },
])("the identity of a <$tag> under the setup shim", ({ tag, child }) => {
  let application: Application | undefined;

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
  });

  const mount = (attributes = ""): HTMLElement => {
    document.body.innerHTML = `<${tag} id="host" ${attributes}>${child}</${tag}>`;
    const host = document.getElementById("host");
    if (!host) throw new Error(`Missing <${tag}>`);
    return host;
  };

  it("names the queried element in the records of an attribute set and removed", () => {
    const host = mount();
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { attributes: true, subtree: true });

    host.setAttribute("data-step", "1");
    host.removeAttribute("data-step");
    const records = observer.takeRecords();
    observer.disconnect();

    expect(records.map(({ attributeName }) => attributeName)).toEqual(["data-step", "data-step"]);
    expect(records.every(({ target }) => target === host)).toBe(true);
  });

  it("names the queried element in the records of an insertion and a removal", () => {
    const host = mount();
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { childList: true, subtree: true });

    host.append("text");
    host.remove();
    const [inserted, removed] = observer.takeRecords();
    observer.disconnect();

    expect(inserted?.target === host).toBe(true);
    expect(removed?.removedNodes[0] === host).toBe(true);
  });

  it("returns the queried element from closest() on itself and on a descendant", () => {
    const host = mount();

    expect(host.closest("#host") === host).toBe(true);
    expect(host.firstElementChild?.closest("#host") === host).toBe(true);
    expect(host.closest("[data-absent]")).toBeNull();
  });

  it("keeps one controller on the element through attribute writes and a move", async () => {
    const calls: string[] = [];
    const elements = new Set<Element>();
    class Probe extends Controller {
      override connect(): void {
        calls.push("connect");
        elements.add(this.element);
      }
      override disconnect(): void {
        calls.push("disconnect");
      }
    }
    const host = mount('data-controller="probe"');
    application = Application.start();
    application.register("probe", Probe);
    await tick();

    host.setAttribute("data-step", "1");
    await tick();
    expect(calls).toEqual(["connect"]);

    const wrapper = document.createElement("section");
    document.body.append(wrapper);
    wrapper.append(host);
    await tick();
    expect(calls).toEqual(["connect", "disconnect", "connect"]);
    expect([...elements].every((element) => element === host)).toBe(true);
    expect(elements.size).toBe(1);
  });

  it("connects the element once as a target through attribute writes", async () => {
    let connected = 0;
    class Probe extends Controller {
      static override targets = ["part"];
      partTargetConnected(): void {
        connected += 1;
      }
    }
    document.body.innerHTML = `<section data-controller="probe">
      <${tag} id="host" data-probe-target="part">${child}</${tag}>
    </section>`;
    application = Application.start();
    application.register("probe", Probe);
    await tick();

    document.getElementById("host")?.setAttribute("data-step", "1");
    await tick();

    expect(connected).toBe(1);
  });

  it("runs the element's own window action once", async () => {
    let calls = 0;
    class Probe extends Controller {
      note(): void {
        calls += 1;
      }
    }
    const host = mount('data-controller="probe" data-action="ping@window->probe#note"');
    application = Application.start();
    application.register("probe", Probe);
    await tick();
    host.setAttribute("data-step", "1");
    await tick();

    window.dispatchEvent(new Event("ping"));

    expect(calls).toBe(1);
  });
});
