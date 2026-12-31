import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FrameLoadingController } from "../src/controllers/frame_loading_controller";
import { byId } from "./helpers/dom";
import { recordListeners } from "./helpers/listeners";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/**
 * Which requests are a load of the frame, and how one that puts no content in it ends. The events
 * carry the part of Turbo's detail the controller reads, in the order Turbo dispatches them: the
 * button of a form is disabled from the request to just before `turbo:submit-end`.
 */
describe("FrameLoadingController and the requests of its frame", () => {
  let application: Application;
  let seen: string[];

  beforeEach(async () => {
    document.body.innerHTML = `
      <turbo-frame id="list" data-controller="stimeo--frame-loading">
        <div data-stimeo--frame-loading-target="content">
          <a id="link" href="/next"></a>
          <form id="form"><button id="send"></button></form>
          <turbo-frame id="nested"></turbo-frame>
        </div>
      </turbo-frame>
      <turbo-frame id="other"></turbo-frame>`;
    application = Application.start();
    application.register("stimeo--frame-loading", FrameLoadingController);
    await tick();
    seen = [];
    for (const type of ["start", "end"]) {
      byId("list").addEventListener(`stimeo--frame-loading:${type}`, () => seen.push(type));
    }
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const fire = (id: string, type: string, detail: object | null = null) => {
    const event = new CustomEvent(`turbo:${type}`, { bubbles: true, cancelable: true, detail });
    byId(id).dispatchEvent(event);
    return event;
  };
  /** The options of the newest request, by which Turbo's `submit-end` names its own. */
  let options: object;
  const request = (id: string, headers: Record<string, string> = { "Turbo-Frame": "list" }) => {
    const controller = new AbortController();
    const { signal } = controller;
    options = { headers, signal };
    fire(id, "before-fetch-request", { fetchOptions: options });
    return controller;
  };
  const respond = (id: string, isHTML: unknown) =>
    fire(id, "before-fetch-response", { fetchResponse: { isHTML } });
  const submit = () => {
    byId("send").focus();
    const controller = request("form");
    byId("send").toggleAttribute("disabled", true);
    return controller;
  };
  /** Ends a submission of the form, the newest one unless told, with what Turbo reports of it. */
  const submitEnd = (result: object = {}, fetchOptions = options) => {
    byId("send").removeAttribute("disabled");
    fire("form", "submit-end", { formSubmission: { fetchRequest: { fetchOptions } }, ...result });
  };
  const loading = () => byId("list").hasAttribute("data-frame-loading");

  describe("a request that is no load of the frame", () => {
    it("is one that fetches ahead of a click on a link", () => {
      byId("send").focus();
      request("link", { "X-Sec-Purpose": "prefetch", "Turbo-Frame": "list" });
      expect(loading()).toBe(false);
      expect(document.activeElement).toBe(byId("send"));
    });

    it("does not end or replace the load that runs", async () => {
      const load = request("list");
      request("link", { "X-Sec-Purpose": "prefetch" });
      respond("link", null);
      fire("link", "fetch-request-error");
      await tick();
      expect(loading()).toBe(true);
      load.abort();
      await tick();
      expect(seen).toEqual(["start", "end"]);
    });

    it.each([
      ["another frame", "other", false],
      ["the frame itself", "list", true],
      ["a frame inside it", "nested", true],
      ["a frame that is not on the page", "gone", true],
    ])("is told by the frame a form names: %s", (_, frame, expected) => {
      request("form", { "Turbo-Frame": frame });
      expect(loading()).toBe(expected);
    });

    it("is one of a form that loads the page", () => {
      byId("send").focus();
      request("form", {});
      expect(loading()).toBe(false);
      expect(document.activeElement).toBe(byId("send"));
    });
  });

  describe("a load of the frame itself that puts no content in it", () => {
    it.each<[string, (load: AbortController) => void]>([
      ["is aborted", (load) => load.abort()],
      ["fails", () => fire("list", "fetch-request-error")],
      ["answers with no HTML", () => respond("list", null)],
      ["answers without the frame", () => fire("list", "frame-missing")],
      [
        "answers with what a later listener takes over",
        () => {
          document.addEventListener(
            "turbo:before-fetch-response",
            (event) => event.preventDefault(),
            { once: true },
          );
          respond("list", ["text/vnd.turbo-stream.html"]);
        },
      ],
    ])("ends when it %s, and gives focus back", async (_, end) => {
      byId("send").focus();
      const load = request("list");
      expect(document.activeElement).toBe(document.body);
      end(load);
      await tick();
      expect(seen).toEqual(["start", "end"]);
      expect(loading()).toBe(false);
      expect(document.activeElement).toBe(byId("send"));
    });

    it("goes on after an HTML response, and after one that is not described", async () => {
      request("list");
      respond("list", ["text/html"]);
      fire("list", "before-fetch-response");
      await tick();
      expect(loading()).toBe(true);
    });

    it("ends when it is aborted while its HTML response arrives", async () => {
      const load = request("list");
      respond("list", ["text/html"]);
      load.abort();
      await tick();
      expect(seen).toEqual(["start", "end"]);
    });

    it("has given focus back by the time it reports the end", () => {
      byId("send").focus();
      request("list");
      let focused: Element | null = null;
      byId("list").addEventListener("stimeo--frame-loading:end", () => {
        focused = document.activeElement;
      });
      fire("list", "frame-load");
      expect(focused).toBe(byId("send"));
    });

    it("goes on when the aborted request was replaced", async () => {
      const first = request("list");
      first.abort();
      const second = request("list");
      await tick();
      expect(seen).toEqual(["start"]);
      second.abort();
      await tick();
      expect(seen).toEqual(["start", "end"]);
    });

    it("goes on when an earlier request is aborted late", async () => {
      const first = request("form");
      const sent = options;
      request("list");
      first.abort();
      submitEnd({}, sent);
      await tick();
      expect(loading()).toBe(true);
    });

    it("listens to the newest request alone, until the controller lets go", async () => {
      const ledger = recordListeners();
      // The ledger leaves out real signals, so plain targets stand in for them.
      const signals = [new EventTarget(), new EventTarget()] as const;
      const heard = () => signals.map((signal) => ledger.live(signal, "abort").length);
      for (const signal of signals)
        fire("list", "before-fetch-request", { fetchOptions: { signal } });
      expect(heard()).toEqual([0, 1]);
      byId("list").removeAttribute("data-controller");
      await tick();
      expect(heard()).toEqual([0, 0]);
    });

    it("goes on when the frame is off the page, being carried to the next one", async () => {
      const load = request("list");
      const frame = byId("list");
      frame.toggleAttribute("data-turbo-permanent", true);
      frame.remove();
      load.abort();
      await Promise.resolve();
      document.body.append(frame);
      await tick();
      expect(loading()).toBe(true);
      expect(seen).toEqual(["start"]);
    });
  });

  describe("a permanent frame Turbo carries to the next page during a load", () => {
    /** Takes the frame out, puts it back a few microtasks later, and sends its request again. */
    const carry = async (load: AbortController): Promise<AbortController> => {
      const frame = byId("list");
      frame.toggleAttribute("data-turbo-permanent", true);
      frame.remove();
      load.abort();
      for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
      document.body.append(frame);
      return request("list");
    };

    it("ends with the content of the request sent again, not with its response", async () => {
      await carry(request("list"));
      await tick();

      respond("list", true);
      await tick();
      expect(loading()).toBe(true);
      expect(seen).toEqual(["start"]);

      fire("list", "frame-load");
      expect(seen).toEqual(["start", "end"]);
    });

    it("ends when the request sent again is aborted", async () => {
      const again = await carry(request("list"));
      await tick();
      again.abort();
      await tick();
      expect(seen).toEqual(["start", "end"]);
    });

    it("listens once from then on, and no more once the controller lets go", async () => {
      const ledger = recordListeners();
      await carry(request("list"));
      await tick();
      const heard = () => ledger.live(byId("list")).map(({ type }) => type);
      expect(heard()).toEqual([...new Set(heard())]);
      expect(heard()).toContain("turbo:before-fetch-request");

      byId("list").removeAttribute("data-controller");
      await tick();

      expect(heard()).toEqual([]);
    });
  });

  describe("a load a form started that puts no content in the frame", () => {
    it.each<[string, (load: AbortController) => void]>([
      ["is aborted", (load) => load.abort()],
      ["fails", () => fire("form", "fetch-request-error")],
      ["answers with no HTML", () => respond("form", undefined)],
      ["ends without a result", () => {}],
    ])("ends once its button can take focus again when it %s", async (_, end) => {
      const load = submit();
      end(load);
      await tick();
      expect(loading()).toBe(true);
      submitEnd();
      expect(seen).toEqual(["start", "end"]);
      expect(document.activeElement).toBe(byId("send"));
    });

    it("ends when the abort and the end of the submission come in the same task", () => {
      const load = submit();
      load.abort();
      submitEnd();
      expect(seen).toEqual(["start", "end"]);
    });

    /** Turbo reports on the document element for a form that is no longer on the page. */
    const report = (type: string, detail: object) =>
      document.documentElement.dispatchEvent(
        new CustomEvent(`turbo:${type}`, { bubbles: true, cancelable: true, detail }),
      );
    /** Reports the response to the form, and gives what the end of its submission says of it. */
    const answer = (isHTML: unknown, takenOver = false) => {
      const fetchResponse = { isHTML };
      const takeOver = (event: Event) => event.preventDefault();
      if (takenOver) window.addEventListener("turbo:before-fetch-response", takeOver);
      report("before-fetch-response", { fetchResponse });
      window.removeEventListener("turbo:before-fetch-response", takeOver);
      return { fetchResponse };
    };

    it.each<[string, () => object]>([
      ["fails", () => ({ error: new Error("network") })],
      ["answers with no HTML", () => answer(null)],
      ["answers with what a later listener takes over", () => answer(["text/html"], true)],
    ])("ends when the form is off the page and it %s", async (_, end) => {
      submit();
      const result = end();
      await tick();
      expect(loading()).toBe(true);
      byId("form").remove();
      report("submit-end", {
        formSubmission: { fetchRequest: { fetchOptions: options } },
        ...result,
      });
      expect(seen).toEqual(["start", "end"]);
      expect(loading()).toBe(false);
    });

    it.each(["form", "list"])(
      "ends when a listener on #%s keeps its events to itself",
      async (id) => {
        for (const type of ["turbo:before-fetch-response", "turbo:submit-end"]) {
          byId(id).addEventListener(type, (event) => event.stopPropagation());
        }
        submit();
        const fetchResponse = { isHTML: ["text/html"] };
        byId("form").addEventListener("turbo:before-fetch-response", (event) =>
          event.preventDefault(),
        );
        fire("form", "before-fetch-response", { fetchResponse });
        await tick();
        expect(loading()).toBe(true);
        submitEnd({ fetchResponse });
        expect(seen).toEqual(["start", "end"]);
        expect(document.activeElement).toBe(byId("send"));
      },
    );

    it("goes on over the answers of the rest of the page while the form is off it", async () => {
      submit();
      byId("form").remove();
      answer(null, true);
      report("before-fetch-response", {});
      report("fetch-request-error", {});
      report("submit-end", { formSubmission: { fetchRequest: { fetchOptions: {} } } });
      report("submit-end", { formSubmission: {} });
      await tick();
      expect(loading()).toBe(true);
      report("submit-end", {
        formSubmission: { fetchRequest: { fetchOptions: options } },
        ...answer(["text/html"]),
      });
      expect(loading()).toBe(true);
      fire("list", "frame-load");
      expect(seen).toEqual(["start", "end"]);
    });

    it("goes on when the submission it replaced ends", async () => {
      const first = submit();
      const sent = options;
      first.abort();
      submit();
      submitEnd({}, sent);
      await tick();
      expect(loading()).toBe(true);
    });

    it("listens to the page until the load ends", () => {
      const ledger = recordListeners();
      submit();
      expect(ledger.live(document).length).toBeGreaterThan(0);
      fire("list", "frame-load");
      expect(ledger.live(document)).toEqual([]);
    });

    it("listens to the page for no request of the frame itself", () => {
      const ledger = recordListeners();
      request("list");
      expect(ledger.live(document)).toEqual([]);
    });

    it("goes on after the submission when the response is one the frame renders", async () => {
      submit();
      submitEnd({ fetchResponse: { isHTML: ["text/html"] } });
      await tick();
      expect(loading()).toBe(true);
      fire("list", "frame-load");
      expect(seen).toEqual(["start", "end"]);
    });
  });

  /**
   * An HTML response with nothing in its body (Rails' `head :ok`) is one Turbo neither renders nor
   * reports. The body arrives after the response, and after the end of a submission.
   */
  describe("a load whose HTML response turns out to be empty", () => {
    const html = (responseHTML: Promise<string>) => ({
      fetchResponse: { isHTML: ["text/html"], responseHTML },
    });
    const unread = () => ({
      fetchResponse: {
        isHTML: ["text/html"],
        get responseHTML(): Promise<string> {
          throw new TypeError("body stream already read");
        },
      },
    });
    const dropped = () => html(Promise.reject(new TypeError("network error")));

    it.each<[string, () => object]>([
      ["is empty", () => html(Promise.resolve(""))],
      ["stops arriving", dropped],
      ["is one another listener read", unread],
    ])("ends when the body of a load of the frame itself %s", async (_, answer) => {
      byId("send").focus();
      request("list");
      fire("list", "before-fetch-response", answer());
      expect(loading()).toBe(true);
      await tick();
      expect(seen).toEqual(["start", "end"]);
      expect(loading()).toBe(false);
      expect(document.activeElement).toBe(byId("send"));
    });

    it("ends after the submission of a form, whose button takes focus again", async () => {
      submit();
      const answer = html(Promise.resolve(""));
      fire("form", "before-fetch-response", answer);
      await tick();
      expect(loading()).toBe(true);
      submitEnd(answer);
      await tick();
      expect(seen).toEqual(["start", "end"]);
      expect(document.activeElement).toBe(byId("send"));
    });

    // The listeners run where a copy taken a moment later, or a moment earlier, would tell.
    const atTheEnd = (read: () => void) =>
      window.addEventListener("turbo:submit-end", read, { capture: true, once: true });
    const beforeTurbo = (read: () => void) =>
      byId("form").addEventListener("turbo:before-fetch-response", read);
    it.each([
      ["goes on over content taken at the end of the submission", atTheEnd, "Text", ["start"]],
      ["ends over nothing taken at the end of the submission", atTheEnd, "", ["start", "end"]],
      ["ends over content taken before Turbo reads it", beforeTurbo, "Text", ["start", "end"]],
    ])("%s", async (_, listen, body, told) => {
      const response = new Response(body, { headers: { "content-type": "text/html" } });
      const answer = {
        fetchResponse: {
          isHTML: ["text/html"],
          get responseHTML() {
            return response.clone().text();
          },
        },
      };
      listen(() => void response.text());
      submit();
      fire("form", "before-fetch-response", answer);
      await tick();
      submitEnd(answer);
      await tick();
      expect(seen).toEqual(told);
    });

    it.each(["<p>Other</p>", " "])("goes on when the body is %j", async (body) => {
      request("list");
      fire("list", "before-fetch-response", html(Promise.resolve(body)));
      await tick();
      expect(loading()).toBe(true);
      const answer = html(Promise.resolve(body));
      submit();
      fire("form", "before-fetch-response", answer);
      submitEnd(answer);
      await tick();
      expect(loading()).toBe(true);
      expect(seen).toEqual(["start"]);
    });

    it("goes on when the empty body is that of a request another one replaced", async () => {
      const first = request("list");
      let arrive = (_body: string) => {};
      const body = new Promise<string>((resolve) => {
        arrive = resolve;
      });
      fire("list", "before-fetch-response", html(body));
      await tick();
      first.abort();
      request("list");
      arrive("");
      await tick();
      expect(loading()).toBe(true);
    });
  });
});
