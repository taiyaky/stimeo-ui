import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubmitOnceController } from "../src/controllers/submit_once_controller";
import { query } from "./helpers/dom";
import { recordListeners } from "./helpers/listeners";
import { betweenNeighbours, MORPH_PLACES, type MorphPlace } from "./helpers/morph_places";
import {
  countConnections,
  countMoves,
  disconnectAndStopApplication,
  restoreFromCache,
} from "./helpers/stimulus";
import { morphElement } from "./helpers/turbo_morph";

type SubmitControl = HTMLButtonElement | HTMLInputElement;

/**
 * A page Turbo morphs while a form of it is submitting. The server knows nothing of the
 * submission: its state stays or is written again, and the end gives back the server's markup.
 * Turbo itself is loaded here, so no test lets a submit event through to it.
 */
describe("SubmitOnceController through a page morph", () => {
  let application: Application;

  const form = () => query<HTMLFormElement>("#form");
  const control = (selector: string) => query<SubmitControl>(selector);
  const controller = () => {
    const found = application.getControllerForElementAndIdentifier(
      query("#root"),
      "stimeo--submit-once",
    );
    if (!(found instanceof SubmitOnceController)) throw new Error("submit-once did not connect");
    return found;
  };

  const turboStart = (submitter: SubmitControl) =>
    form().dispatchEvent(
      new CustomEvent("turbo:submit-start", {
        bubbles: true,
        detail: { formSubmission: { formElement: form(), submitter } },
      }),
    );
  /** Starts one as Turbo does, which first disables the submitter and marks the form busy. */
  const turboRequestStarted = (submitter: SubmitControl) => {
    submitter.disabled = true;
    form().setAttribute("aria-busy", "true");
    turboStart(submitter);
  };
  const turboEnd = (success = true, contentType?: string) =>
    form().dispatchEvent(
      new CustomEvent("turbo:submit-end", {
        bubbles: true,
        detail: { success, fetchResponse: { contentType } },
      }),
    );
  const streamType = "text/vnd.turbo-stream.html; charset=utf-8";
  /** Ends one as Turbo does, which first enables the submitter and drops the form's mark. */
  const turboFinished = () => {
    control("#send").disabled = false;
    form().removeAttribute("aria-busy");
    turboEnd(true, streamType);
  };

  const BUSY = 'data-stimeo--submit-once-busy-label-value="Saving"';
  const SEND = '<button id="send" type="submit">Save</button>';
  const seen: string[] = [];
  const note = (event: Event) => {
    const { reason, success } = (event as CustomEvent<{ reason?: string; success?: boolean }>)
      .detail;
    seen.push([event.type.replace("stimeo--submit-once:", ""), reason, success].join(" ").trim());
  };
  const types = ["start", "end", "reconcile"].map((name) => `stimeo--submit-once:${name}`);

  /** A page around the controller, with `contents` beside its one form's controls. */
  const page = (controls: string, attributes = "", beside = "", outside = "") => `
    <div id="root" data-controller="stimeo--submit-once" ${attributes}>
      <form id="form" action="#">${controls}</form>${beside}
    </div>${outside}`;

  const open = async (html: string) => {
    document.body.innerHTML = `<div id="page">${html}</div>`;
    application = Application.start();
    application.register("stimeo--submit-once", SubmitOnceController);
    await vi.advanceTimersByTimeAsync(0);
  };

  /** Puts a copy of the page in place, as Turbo renders one from its cache. */
  const restore = async () => {
    application = await restoreFromCache(
      application,
      (restored) => restored.register("stimeo--submit-once", SubmitOnceController),
      () => vi.advanceTimersByTimeAsync(0),
    );
  };

  /** A second submit of the form, which the guard cancels. */
  const submitAgain = () => {
    const event = new SubmitEvent("submit", {
      submitter: control("#send"),
      bubbles: true,
      cancelable: true,
    });
    form().dispatchEvent(event);
    return event;
  };

  /** Morphs the element with `id` into the server's markup for it. */
  const morph = async (html: string, id = "page") => {
    const rendered = document.createElement("div");
    rendered.innerHTML = id === "page" ? `<div id="page">${html}</div>` : html;
    const element = rendered.querySelector(`#${id}`);
    if (!element) throw new Error(`the server renders no #${id}`);
    morphElement(query(`#${id}`), element);
    await vi.advanceTimersByTimeAsync(0);
  };

  /** Whether the form and the control named `id` carry everything a submission writes. */
  const guarded = (id = "send") => [
    form().getAttribute("aria-busy"),
    form().getAttribute("data-submitting"),
    control(`#${id}`).disabled,
    control(`#${id}`).getAttribute("aria-busy"),
  ];
  const GUARDED = ["true", "true", true, "true"];
  const FREE = [null, null, false, null];

  /** What this controller left on the page: its records and the mark on the submitter. */
  const traces = () =>
    Array.from(document.querySelectorAll("*")).flatMap((element) =>
      element
        .getAttributeNames()
        .filter((name) => /^data-stimeo--submit-once-(.*-lease|label|submitter)$/.test(name)),
    );

  beforeEach(() => {
    vi.useFakeTimers();
    seen.length = 0;
    for (const type of types) document.addEventListener(type, note);
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const type of types) document.removeEventListener(type, note);
    document.body.innerHTML = "";
  });

  it.each([
    ["a new submission", () => turboStart(control("#send"))],
    ["one Turbo disabled the submitter for", () => turboRequestStarted(control("#send"))],
  ])("keeps the form guarded for %s, and gives back the server's markup", async (_, begin) => {
    await open(page(SEND, BUSY));
    begin();
    await morph(page(SEND.replace("Save", "Submit"), BUSY));

    expect(guarded()).toEqual(GUARDED);
    expect(control("#send").textContent).toBe("Saving");
    expect(submitAgain().defaultPrevented).toBe(true);
    turboEnd();

    expect(guarded()).toEqual(FREE);
    expect(control("#send").textContent).toBe("Submit");
    expect(traces()).toEqual([]);
    expect(seen).toEqual(["start", "end turbo true"]);
  });

  it("keeps the values the server gave the attributes for the end of the submission", async () => {
    await open(page(SEND, BUSY));
    turboStart(control("#send"));
    const sent = '<button id="send" type="submit" disabled aria-busy="false">Closed</button>';
    await morph(page(sent, BUSY).replace("<form", '<form aria-busy="false"'));
    expect(guarded()).toEqual(GUARDED);
    turboEnd();

    expect(guarded()).toEqual(["false", null, true, "false"]);
    expect(control("#send").textContent).toBe("Closed");
    expect(traces()).toEqual([]);
  });

  it("guards the form again after each of several morphs", async () => {
    await open(page(SEND, BUSY));
    turboStart(control("#send"));
    for (const label of ["Submit", "Send", "Store"]) {
      await morph(page(SEND.replace("Save", label), BUSY));
      expect([...guarded(), control("#send").textContent]).toEqual([...GUARDED, "Saving"]);
    }
    turboEnd();

    expect([...guarded(), control("#send").textContent]).toEqual([...FREE, "Store"]);
  });

  it("marks a form without an id as submitting again after each morph", async () => {
    const unnamed = page(SEND, BUSY).replace(' id="form"', "");
    await open(unnamed);
    const own = query<HTMLFormElement>("#root form");
    const marks = () => ["data-submitting", "aria-busy"].map((name) => own.getAttribute(name));
    const turbo = (type: string) =>
      own.dispatchEvent(new CustomEvent(`turbo:submit-${type}`, { bubbles: true, detail: {} }));
    turbo("start");
    expect(marks()).toEqual(["true", "true"]);

    for (const _ of [1, 2]) {
      await morph(unnamed);
      expect(query("#root form")).toBe(own);
      expect(marks()).toEqual(["true", "true"]);
    }
    turbo("end");

    expect(marks()).toEqual([null, null]);
    expect(traces()).toEqual([]);
    expect(seen).toEqual(["start", "end turbo"]);
  });

  describe("the label of the submitter", () => {
    const parts = (idle: string, busy: string) => `
      <button id="send" type="submit">
        <span id="idle" data-stimeo--submit-once-target="idle">${idle}</span>
        <span id="busy" data-stimeo--submit-once-target="busy" hidden>${busy}</span>
      </button>`;
    const shown = () =>
      [query("#idle"), query("#busy")].filter((part) => !part.hidden).map((part) => part.id);

    it("is swapped again on an input", async () => {
      const input = (value: string) => `<input id="send" type="submit" value="${value}">`;
      await open(page(input("Save"), BUSY));
      turboStart(control("#send"));
      await morph(page(input("Submit"), BUSY));
      expect(control("#send").value).toBe("Saving");
      turboEnd();

      expect(control("#send").value).toBe("Submit");
      expect(traces()).toEqual([]);
    });

    it("is swapped again in aria-label", async () => {
      const icon = (label: string) =>
        `<button id="send" type="submit" aria-label="${label}"><i></i></button>`;
      await open(page(icon("Save"), BUSY));
      turboStart(control("#send"));
      await morph(page(icon("Submit"), BUSY));
      expect(control("#send").getAttribute("aria-label")).toBe("Saving");
      turboEnd();

      expect(control("#send").getAttribute("aria-label")).toBe("Submit");
      expect(traces()).toEqual([]);
    });

    it("is swapped again between the idle and busy parts", async () => {
      await open(page(parts("Save", "Saving")));
      turboStart(control("#send"));
      await morph(page(parts("Submit", "Submitting")));
      expect(shown()).toEqual(["busy"]);
      expect(query("#busy").textContent).toBe("Submitting");
      turboEnd();

      expect(shown()).toEqual(["idle"]);
      expect(traces()).toEqual([]);
    });

    it.each(["idle", "busy"])(
      "shows the busy part again after a morph of the %s part alone",
      async (id) => {
        await open(page(parts("Save", "Saving")));
        turboStart(control("#send"));
        await morph(page(parts("Save", "Saving")), id);
        expect(shown()).toEqual(["busy"]);
        turboEnd();

        expect(shown()).toEqual(["idle"]);
      },
    );

    it("moves to the parts that took the place of the ones it swapped", async () => {
      await open(page(parts("Save", "Saving")));
      turboStart(control("#send"));
      const [idle, busy] = [query("#idle"), query("#busy")];
      await morph(page(parts("Submit", "Submitting").replace(/id="(idle|busy)"/g, 'id="new-$1"')));
      expect([query("#new-idle").hidden, query("#new-busy").hidden]).toEqual([true, false]);
      turboEnd();

      expect([query("#new-idle").hidden, query("#new-busy").hidden]).toEqual([false, true]);
      for (const part of [idle, busy]) expect(part.isConnected).toBe(false);
      expect(traces()).toEqual([]);
    });

    it("gives both parts back once the page takes one of them for its own", async () => {
      const fields = (note: string) => `<p id="note">${note}</p>${parts("Save", "Saving")}`;
      await open(page(fields("1")));
      turboStart(control("#send"));
      query("#idle").removeAttribute("data-stimeo--submit-once-target");
      await morph(page(fields("2")), "note");
      expect(shown()).toEqual(["idle"]);
      turboEnd();

      expect(shown()).toEqual(["idle"]);
      expect(traces()).toEqual([]);
    });

    it("takes the busy label of the markup the server sent", async () => {
      await open(page(SEND, BUSY));
      turboStart(control("#send"));
      await morph(page(SEND.replace(">", ' data-submit-once-busy-label="Storing">'), BUSY));
      expect(control("#send").textContent).toBe("Storing");
      turboEnd();

      expect(control("#send").textContent).toBe("Save");
    });

    const icon = (attributes = "", name = "Save") =>
      `<button id="send" type="submit" aria-label="${name}" ${attributes}><i></i></button>`;
    it.each([
      ["for the form", BUSY, "", ""],
      ["for the button", "", 'data-submit-once-busy-label="Saving"', ""],
      ["but an empty one for the button", BUSY, "", 'data-submit-once-busy-label=""'],
    ])("gives aria-label back once the server declares no busy label %s", async (...declared) => {
      const [, forForm, before, after] = declared;
      const next = after ? forForm : "";
      await open(page(icon(before), forForm));
      turboStart(control("#send"));
      expect(control("#send").getAttribute("aria-label")).toBe("Saving");
      for (const _ of ["a morph", "the next"]) {
        await morph(page(icon(after), next));
        expect(guarded()).toEqual(GUARDED);
        expect(control("#send").getAttribute("aria-label")).toBe("Save");
      }
      turboEnd();

      expect(control("#send").getAttribute("aria-label")).toBe("Save");
      expect(traces()).toEqual([]);
    });

    it.each([
      ["a button of another kind", 'type="button" form="form"'],
      ["a button of another form", 'type="submit" form="other"'],
    ])("comes back once the server renders the submitter as %s", async (_, kind) => {
      const inner = parts("Save", "Saving").replace(/<\/?button.*?>/g, "");
      const beside = (attributes: string) =>
        page(
          "",
          BUSY,
          `<button id="send" ${attributes} aria-label="Save">${inner}</button><form id="other"></form>`,
        );
      const label = () => [control("#send").getAttribute("aria-label"), ...shown()];
      const submits = beside('type="submit" form="form"');
      await open(submits);
      turboStart(control("#send"));
      expect(label()).toEqual(["Saving", "busy"]);
      for (const _ of ["a morph", "the next"]) {
        await morph(beside(kind));
        expect(label()).toEqual(["Save", "idle"]);
        expect(control("#send").disabled).toBe(false);
      }
      await morph(submits);
      expect(guarded()).toEqual(GUARDED);
      expect(label()).toEqual(["Saving", "busy"]);
      turboEnd();

      expect(label()).toEqual(["Save", "idle"]);
      expect(traces()).toEqual([]);
    });

    it("leaves a structure the server put in the button", async () => {
      const rich = SEND.replace("Save", "<b>Save</b> all");
      await open(page(SEND, BUSY));
      turboStart(control("#send"));
      await morph(page(rich, BUSY));
      expect(guarded()).toEqual(GUARDED);
      expect(control("#send").innerHTML).toBe("<b>Save</b> all");
      turboEnd();

      expect(control("#send").innerHTML).toBe("<b>Save</b> all");
      expect(traces()).toEqual([]);
    });

    it("follows the server from the text to aria-label", async () => {
      await open(page(SEND, BUSY));
      turboStart(control("#send"));
      await morph(page('<button id="send" type="submit" aria-label="Save all">S</button>', BUSY));
      const label = () => [
        control("#send").getAttribute("aria-label"),
        control("#send").textContent,
      ];
      expect(label()).toEqual(["Saving", "S"]);
      // Text the page writes from here on is its own, also where it repeats the busy label.
      control("#send").textContent = "Saving";
      turboEnd();

      expect(label()).toEqual(["Save all", "Saving"]);
    });

    it("keeps a label the page wrote after the morph", async () => {
      await open(page(SEND, BUSY));
      turboStart(control("#send"));
      await morph(page(SEND, BUSY));
      control("#send").textContent = "Uploading 40%";
      turboEnd();

      expect(control("#send").textContent).toBe("Uploading 40%");
      expect(traces()).toEqual([]);
    });
  });

  it("leaves what the page changed itself when a morph renders another part of the form", async () => {
    const fields = `<p id="note">1</p><button id="send" type="submit" aria-label="Save">s</button>
      <button id="other" type="submit">Other</button>`;
    await open(page(fields, BUSY));
    turboStart(control("#send"));
    await morph(page(fields, BUSY));
    control("#send").disabled = false;
    control("#other").setAttribute("aria-busy", "false");
    control("#send").setAttribute("aria-label", "Page label");
    form().setAttribute("data-submitting", "page");
    form().setAttribute("aria-busy", "false");
    await morph(page(fields.replace(">1<", ">2<"), BUSY), "note");

    expect(query("#note").textContent).toBe("2");
    expect(guarded()).toEqual(["false", "page", false, "true"]);
    expect(control("#other").getAttribute("aria-busy")).toBe("false");
    expect(control("#send").getAttribute("aria-label")).toBe("Page label");
  });

  it("leaves a part the page showed itself when a morph renders another part of the form", async () => {
    const fields = `<p id="note">1</p><button id="send" type="submit">
      <span id="idle" data-stimeo--submit-once-target="idle">Save</span>
      <span id="busy" data-stimeo--submit-once-target="busy" hidden>Saving</span></button>`;
    await open(page(fields));
    turboStart(control("#send"));
    query("#idle").hidden = false;
    query("#busy").hidden = true;
    await morph(page(fields.replace(">1<", ">2<")), "note");

    expect([query("#idle").hidden, query("#busy").hidden]).toEqual([false, true]);
  });

  describe("the submit controls the server adds, replaces and takes away", () => {
    it("guards a new one once, whether or not it is a target", async () => {
      await open(page(SEND));
      turboStart(control("#send"));
      const writes: string[] = [];
      const setAttribute = Element.prototype.setAttribute;
      vi.spyOn(Element.prototype, "setAttribute").mockImplementation(function (
        this: Element,
        name: string,
        value: string,
      ) {
        if (this.isConnected && /^(disabled|aria-busy)$/.test(name))
          writes.push(`${this.id} ${name}`);
        setAttribute.call(this, name, value);
      });
      await morph(
        page(`${SEND}<button id="plain" type="submit">Plain</button>
          <button id="target" type="submit" data-stimeo--submit-once-target="submit">T</button>`),
      );
      vi.restoreAllMocks();

      for (const id of ["send", "plain", "target"]) expect(guarded(id)).toEqual(GUARDED);
      expect(writes.filter((write) => /^(plain|target)/.test(write)).sort()).toEqual([
        "plain aria-busy",
        "plain disabled",
        "target aria-busy",
        "target disabled",
      ]);
      turboEnd();

      for (const id of ["send", "plain", "target"]) expect(guarded(id)).toEqual(FREE);
    });

    it("guards the one that took the submitter's place, with the label it came with", async () => {
      await open(page(SEND, BUSY));
      const submitter = control("#send");
      turboStart(submitter);
      const ends: unknown[] = [];
      document.addEventListener("stimeo--submit-once:end", (event) =>
        ends.push((event as CustomEvent<{ submitter: unknown }>).detail.submitter),
      );
      await morph(page('<input id="store" type="submit" value="Store">', BUSY));
      expect(submitter.isConnected).toBe(false);
      expect(guarded("store")).toEqual(GUARDED);
      expect(control("#store").value).toBe("Store");
      turboEnd();

      expect(guarded("store")).toEqual(FREE);
      expect(ends).toEqual([submitter]);
      expect(traces()).toEqual([]);
    });

    it("leaves one the server disables as it was sent", async () => {
      await open(page(SEND));
      turboStart(control("#send"));
      await morph(page(`${SEND}<button id="off" type="submit" disabled>Off</button>`));
      turboEnd();

      expect(control("#off").disabled).toBe(true);
      expect(control("#off").hasAttribute("aria-busy")).toBe(false);
    });

    it("lets go of one that submits the form no longer", async () => {
      await open(page(`${SEND}<button id="other" type="submit">Other</button>`));
      turboStart(control("#send"));
      await morph(page(`${SEND}<button id="other" type="button">Other</button>`));
      expect(guarded()).toEqual(GUARDED);
      expect(control("#other").disabled).toBe(false);

      // The button is the page's own from here on.
      control("#other").disabled = true;
      turboEnd();
      expect(control("#other").disabled).toBe(true);
    });

    it("lets go of the submitter once it is a button of another kind, with the label it came with", async () => {
      await open(page(SEND, BUSY));
      turboStart(control("#send"));
      await morph(page('<button id="send" type="button">Details</button>', BUSY));
      expect(control("#send").textContent).toBe("Details");
      expect(control("#send").disabled).toBe(false);
      turboEnd();

      expect(control("#send").textContent).toBe("Details");
      expect(traces()).toEqual([]);
    });

    it("guards one outside the controller again, also when the server renders it alone", async () => {
      const outside = '<button id="outer" type="submit" form="form">Outer</button>';
      await open(page(SEND, "", "", outside));
      turboStart(control("#send"));
      await morph(page(SEND, "", "", outside));
      expect(guarded("outer")).toEqual(GUARDED);
      await morph(outside, "outer");
      expect(guarded("outer")).toEqual(GUARDED);
      turboEnd();

      expect(guarded("outer")).toEqual(FREE);
    });
  });

  describe("a form that leaves the controller or the page before its submission ends", () => {
    const outer = '<button id="outer" type="submit" form="form">Outer</button>';
    /** Turbo reports the end on the form, or on the root element once the form is off the page. */
    const reportEnd = (gone: HTMLFormElement, detail = {}) =>
      (gone.isConnected ? gone : document.documentElement).dispatchEvent(
        new CustomEvent("turbo:submit-end", {
          bubbles: true,
          detail: { success: true, formSubmission: { formElement: gone }, ...detail },
        }),
      );

    it("lets go of its controls elsewhere at the morph, and ends with the request", async () => {
      await open(page(SEND, "", `<p id="aside">a</p>${outer}`));
      const gone = form();
      turboStart(control("#send"));
      expect(control("#outer").disabled).toBe(true);
      gone.remove();
      await morph('<p id="aside">b</p>', "aside");
      expect(control("#outer").disabled).toBe(false);
      expect(control("#outer").hasAttribute("aria-busy")).toBe(false);
      expect(seen).toEqual(["start"]);
      reportEnd(gone);

      expect(seen).toEqual(["start", "end turbo true"]);
    });

    it("ends with the request when it only left the controller", async () => {
      await open(page(SEND, "", "", `<p id="aside"></p>${outer}`));
      turboStart(control("#send"));
      query("#aside").append(form());
      reportEnd(form());

      expect(seen).toEqual(["start", "end turbo true"]);
      expect([guarded(), guarded("outer")]).toEqual([FREE, FREE]);
    });

    it("ends with the request when a new form took its place without a morph", async () => {
      await open(page(SEND, "", outer));
      const gone = form();
      turboStart(control("#send"));
      gone.outerHTML = `<form id="form" action="#">${SEND}</form>`;
      await vi.advanceTimersByTimeAsync(0);
      expect(control("#outer").disabled).toBe(true);
      reportEnd(gone, { success: false });
      expect(control("#outer").disabled).toBe(false);
      expect(seen).toEqual(["start", "end turbo false"]);

      turboStart(control("#send"));
      expect(guarded("outer")).toEqual(GUARDED);
    });

    it("ends also where a successful stream would hold the guard", async () => {
      const hold = 'data-stimeo--submit-once-hold-on-stream-success-value="true"';
      await open(page(SEND, hold, outer));
      const gone = form();
      turboStart(control("#send"));
      gone.remove();
      reportEnd(gone, { fetchResponse: { contentType: streamType } });

      expect(control("#outer").disabled).toBe(false);
      expect(seen).toEqual(["start", "end turbo true"]);
    });

    it("ends nothing for another controller's form", async () => {
      await open(page(SEND));
      turboStart(control("#send"));
      reportEnd(document.createElement("form"));

      expect(guarded()).toEqual(GUARDED);
      expect(seen).toEqual(["start"]);
    });

    it("stops hearing of it once the controller left the page", async () => {
      await open(page(SEND));
      const gone = form();
      turboStart(control("#send"));
      query("#root").remove();
      await vi.advanceTimersByTimeAsync(0);
      reportEnd(gone);

      expect(seen).toEqual(["start"]);
    });
  });

  it("leaves the form to an instance the server nested around it", async () => {
    const labelled = page(SEND.replace("<button", '<button aria-label="Save draft"'), BUSY);
    await open(labelled);
    turboStart(control("#send"));
    expect(control("#send").getAttribute("aria-label")).toBe("Saving");
    await morph(
      labelled
        .replace("<form", '<div id="nested" data-controller="stimeo--submit-once"><form')
        .replace("</form>", "</form></div>"),
    );
    const isLetGo = () => {
      expect(guarded()).toEqual(FREE);
      expect(control("#send").getAttribute("aria-label")).toBe("Save draft");
      expect(traces()).toEqual([]);
      expect(seen).toEqual(["start"]);
    };
    isLetGo();
    turboEnd();

    isLetGo();
  });

  it("leaves the form to an instance the server nested on it", async () => {
    await open(page(SEND));
    turboStart(control("#send"));
    await morph(
      page(SEND)
        .replace("<form", '<form data-controller="stimeo--submit-once"')
        .replace('action="#"', 'action="#new"'),
    );
    expect(guarded()).toEqual(FREE);
    turboEnd();

    expect(guarded()).toEqual(FREE);
  });

  describe("a guard held after a successful stream", () => {
    const hold = 'data-stimeo--submit-once-hold-on-stream-success-value="true"';
    /** What Turbo does before `turbo:submit-end`: enable the submitter, clear the form. */
    it("is written again without the form's aria-busy, which Turbo cleared", async () => {
      await open(page(SEND, hold));
      turboRequestStarted(control("#send"));
      turboFinished();
      await morph(page(SEND, hold));
      expect(guarded()).toEqual([null, "true", true, "true"]);
      controller().finish();

      expect(guarded()).toEqual(FREE);
      expect(traces()).toEqual([]);
    });

    it("covers the submitter Turbo enables after a morph took it over", async () => {
      await open(page(SEND, hold));
      turboRequestStarted(control("#send"));
      await morph(page(SEND, hold));
      turboFinished();
      expect(control("#send").disabled).toBe(true);
      controller().finish();

      expect(guarded()).toEqual(FREE);
    });
  });

  describe("that moves an element of the submission", () => {
    const OUTER = '<button id="outer" type="submit" form="form">Outer</button>';
    const formOf = (controls: string) => `<form id="form" action="#">${controls}</form>`;
    const host = (html: string) =>
      `<div id="root" data-controller="stimeo--submit-once" ${BUSY}>${html}</div>`;

    describe.each<[string, string, boolean, (send: string, place?: MorphPlace) => string]>([
      [
        "the controller's element",
        "root",
        true,
        (send, place) => `${betweenNeighbours(host(formOf(send)), place)}${OUTER}`,
      ],
      [
        "its form",
        "form",
        false,
        (send, place) => `${host(betweenNeighbours(formOf(send), place))}${OUTER}`,
      ],
      [
        "the submitter",
        "send",
        false,
        (send, place) => `${host(formOf(betweenNeighbours(send, place)))}${OUTER}`,
      ],
      [
        "a button outside the controller",
        "outer",
        false,
        (send, place) => `${host(formOf(send))}${betweenNeighbours(OUTER, place)}`,
      ],
    ])("%s", (_, id, reconnects, markup) => {
      it.each(MORPH_PLACES)("keeps the guard when it %s", async (place, moves) => {
        await open(markup(SEND));
        const [moved, send, outer] = [query(`#${id}`), control("#send"), control("#outer")];
        turboRequestStarted(send);
        const [elementMoves, connections] = [
          countMoves(moved),
          countConnections(SubmitOnceController),
        ];

        await morph(markup(SEND.replace("Save", "Submit"), place));
        expect(elementMoves()).toEqual(moves);
        expect(connections()).toEqual(reconnects ? moves : [0, 0]);
        expect([query(`#${id}`), control("#send"), control("#outer")]).toEqual([
          moved,
          send,
          outer,
        ]);
        expect([...guarded(), send.textContent]).toEqual([...GUARDED, "Saving"]);
        expect(guarded("outer")).toEqual(GUARDED);

        turboFinished();
        expect([...guarded(), send.textContent]).toEqual([...FREE, "Submit"]);
        expect(guarded("outer")).toEqual(FREE);
        expect(traces()).toEqual([]);
        expect(seen).toEqual(["start", "end turbo true"]);
      });
    });
  });

  it("gives a page copied after the morph back as the server sent it", async () => {
    await open(page(SEND, BUSY));
    turboRequestStarted(control("#send"));
    await morph(page(SEND.replace("Save", "Submit"), BUSY));
    await restore();

    expect([...guarded(), control("#send").textContent]).toEqual([...FREE, "Submit"]);
    expect(traces()).toEqual([]);
    expect(seen).toEqual(["start", "reconcile"]);
  });

  it("neither reports, announces nor times the submission again", async () => {
    const values = `data-stimeo--submit-once-timeout-value="1000"
      data-stimeo--submit-once-announce-text-value="Saving"
      data-stimeo--submit-once-announce-ready-text-value="Saved"`;
    const said: unknown[] = [];
    const listen = (event: Event) => said.push((event as CustomEvent).detail.message);
    window.addEventListener("stimeo--announcer:announce", listen);
    await open(page(SEND, values));
    turboStart(control("#send"));
    await vi.advanceTimersByTimeAsync(600);
    const timers = vi.getTimerCount();
    await morph(page(SEND, values));
    expect(vi.getTimerCount()).toBe(timers);
    await vi.advanceTimersByTimeAsync(399);
    expect(guarded()).toEqual(GUARDED);
    await vi.advanceTimersByTimeAsync(1);
    window.removeEventListener("stimeo--announcer:announce", listen);

    expect(guarded()).toEqual(FREE);
    expect(seen).toEqual(["start", "end timeout false"]);
    expect(said).toEqual(["Saving", "Saved"]);
  });

  // The root element reports each element a morph renders, so on a page of many forms every
  // controller with nothing to guard would answer for every one of them.
  it("listens to the page only while a submission runs", async () => {
    const ledger = recordListeners();
    const heard = () =>
      ["turbo:morph-element", "turbo:submit-end"].map(
        (type) => ledger.live(document.documentElement, type).length,
      );
    await open(page(SEND, "", '<form id="second"><button id="more">More</button></form>'));
    expect(heard()).toEqual([0, 0]);

    const fire = (type: string) =>
      query("#second").dispatchEvent(new CustomEvent(`turbo:${type}`, { bubbles: true }));
    turboStart(control("#send"));
    fire("submit-start");
    expect(heard()).toEqual([1, 1]);
    turboEnd();
    expect(heard()).toEqual([1, 1]);
    fire("submit-end");
    expect(heard()).toEqual([0, 0]);

    turboStart(control("#send"));
    query("#page").append(query("#root"));
    await vi.advanceTimersByTimeAsync(0);
    expect(heard()).toEqual([1, 1]);
    query("#root").remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard()).toEqual([0, 0]);
    expect(seen).toEqual(["start", "start", "end turbo true", "end turbo", "start"]);
  });

  it("writes nothing with no submission running, before one and after", async () => {
    await open(page(SEND, BUSY));
    const sent = page(SEND.replace("Save", "Submit"), BUSY);
    await morph(sent);
    const served = () => query("#page").innerHTML.replace(/\s+/g, " ").trim();
    const expected = sent.replace(/\s+/g, " ").trim();
    expect(served()).toBe(expected);
    turboStart(control("#send"));
    turboEnd();
    await morph(sent);

    expect(served()).toBe(expected);
    expect(seen).toEqual(["start", "end turbo true"]);
  });
});
