import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ConfirmController } from "../../src/controllers/confirm_controller";
import { byId, query } from "../helpers/dom";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphContent, morphElement } from "../helpers/turbo_morph";

type TurboConfirm = (message: string, form?: HTMLFormElement) => Promise<boolean>;

/** What the server renders of one row; what is left out is the first row's. */
interface Row {
  item?: string;
  value?: string;
  token?: string;
  message?: string;
  commit?: string;
}
const REQUEST = 'data-action="click->stimeo--confirm#request"';

/** The operations a prompt can ask about, each without an `id` that tells one row from another. */
const OPERATIONS = {
  button: ({ item = "1", value = "a", token = "t", message = "Delete A?", commit = "go" }: Row) => `
    <form class="row" action="/items/${item}" method="post">
      <input type="hidden" name="authenticity_token" value="${token}">
      <input type="hidden" name="key" value="${value}">
      <button type="submit" class="ask" name="commit" value="${commit}" ${REQUEST}
              data-stimeo--confirm-message-param="${message}">Delete</button></form>`,
  form: ({ item = "1", value = "a", token = "t", message = "Delete A?", commit = "go" }: Row) => `
    <form class="row" action="/items/${item}" method="post" data-turbo-confirm="${message}"
          data-action="submit->stimeo--confirm#request">
      <input type="hidden" name="authenticity_token" value="${token}">
      <input type="hidden" name="key" value="${value}">
      <button type="submit" class="ask" name="commit" value="${commit}">Delete</button></form>`,
};
type Operation = keyof typeof OPERATIONS;
const operations = Object.keys(OPERATIONS) as Operation[];

describe("a confirm prompt about what a Turbo morph renders again", () => {
  let application: Application;
  let submitted: string[];
  const events: unknown[] = [];
  const report = (event: Event) => events.push((event as CustomEvent).detail);
  const hook = () =>
    (window as unknown as { Turbo: { config: { forms: { confirm: TurboConfirm } } } }).Turbo.config
      .forms.confirm;
  const onSubmit = (event: Event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    submitted.push(String((event.target as Element).getAttribute("action")));
  };
  const page = (rows: string) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `
      <div data-controller="stimeo--confirm">
        <div id="dialog" data-stimeo--confirm-target="dialog" role="alertdialog" hidden>
          <p data-stimeo--confirm-target="message"></p>
          <button type="button" data-stimeo--confirm-target="cancel"
                  data-action="stimeo--confirm#cancel"></button>
          <button type="button" id="yes" data-stimeo--confirm-target="confirm"
                  data-action="stimeo--confirm#confirm"></button>
        </div>
        ${rows}
      </div>`;
    return root;
  };
  const start = async (rows: string) => {
    document.body.replaceChildren(page(rows));
    application = Application.start();
    application.register("stimeo--confirm", ConfirmController);
    await tick();
  };
  const morph = (rows: string) => morphElement(byId("page"), page(rows));
  const isOpen = () => !byId("dialog").hidden;
  const ask = async () => {
    query<HTMLButtonElement>(".ask").click();
    await tick();
  };
  const answer = async () => {
    byId("yes").click();
    await tick();
  };

  beforeEach(() => {
    submitted = [];
    document.head.innerHTML = '<meta name="csrf-param" content="authenticity_token">';
    Object.assign(window, { Turbo: { config: { forms: {} } } });
    document.addEventListener("submit", onSubmit);
    document.addEventListener("stimeo--confirm:resolve", report);
  });
  afterEach(() => {
    document.removeEventListener("submit", onSubmit);
    document.removeEventListener("stimeo--confirm:resolve", report);
    events.length = 0;
    disconnectAndStopApplication(application);
    Object.assign(window, { Turbo: undefined });
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  describe.each(operations)("asked by a %s", (operation) => {
    const render = OPERATIONS[operation];

    it.each<[string, Row]>([
      ["the same markup", {}],
      ["another CSRF token", { token: "t2" }],
    ])("goes on after %s", async (_, next) => {
      await start(render({}));
      await ask();

      morph(render(next));
      await tick();
      expect(isOpen()).toBe(true);
      await answer();

      expect(events).toEqual([{ confirmed: true }]);
      expect(submitted).toEqual(["/items/1"]);
    });

    it.each<[string, Row]>([
      ["another action", { item: "2" }],
      ["another hidden value under the same action", { value: "b" }],
      ["other words", { message: "Delete B?" }],
      ["another value of the button", { commit: "stop" }],
    ])("is cancelled by %s", async (_, next) => {
      await start(render({}));
      await ask();
      expect(isOpen()).toBe(true);

      morph(render(next));
      await tick();

      expect(isOpen()).toBe(false);
      expect(events).toEqual([{ confirmed: false }]);
      await answer();
      expect(submitted).toEqual([]);
    });

    it("cancels a yes given in the task of the morph", async () => {
      await start(render({}));
      await ask();

      morph(render({ item: "2" }));
      byId("yes").click();
      await tick();

      expect(events).toEqual([{ confirmed: false }]);
      expect(submitted).toEqual([]);
    });

    it("sends nothing once the row asked about went and the next took its form", async () => {
      await start(render({}) + render({ item: "2", value: "b", message: "Delete B?" }));
      await ask();

      morph(render({ item: "2", value: "b", message: "Delete B?" }));
      await tick();
      await answer();

      expect(events).toEqual([{ confirmed: false }]);
      expect(submitted).toEqual([]);
    });
  });

  it("is cancelled where the morph puts back a text the user typed", async () => {
    const row = `<form><input name="note"><button class="ask" ${REQUEST}>Send</button></form>`;
    await start(row);
    query<HTMLInputElement>("[name=note]").value = "typed";
    await ask();

    morph(row);
    query<HTMLInputElement>("[name=note]").value = "";
    await tick();

    expect(events).toEqual([{ confirmed: false }]);
  });

  it("waits for the fields other components fill again after the morph", async () => {
    await start(OPERATIONS.button({}));
    await ask();

    morph(OPERATIONS.button({ value: "" }));
    // A pass of another component's, which runs after the ones of this one.
    queueMicrotask(() => query("[name=key]").setAttribute("value", "a"));
    await tick();

    expect(isOpen()).toBe(true);
  });

  it("is cancelled where the morph takes away what it asks about", async () => {
    await start(`<div id="one">${OPERATIONS.button({})}</div>`);
    await ask();

    morph("");
    await tick();

    expect(isOpen()).toBe(false);
    expect(events).toEqual([{ confirmed: false }]);
  });

  it("judges a form outside the controller, which a button in it submits", async () => {
    const far = (item: string) => {
      const root = document.createElement("div");
      root.id = "far";
      root.innerHTML = `<form id="form" action="/items/${item}"></form>`;
      return root;
    };
    await start(`<button class="ask" form="form" ${REQUEST}>Delete</button>`);
    document.body.append(far("1"));
    await ask();
    morphElement(byId("far"), far("1"));
    await tick();
    expect(isOpen()).toBe(true);

    morphElement(byId("far"), far("2"));
    await tick();

    expect(isOpen()).toBe(false);
  });

  /** What stands outside the controller: the forms a button reaches by its `form` attribute. */
  const far = (html: string) => {
    const root = document.createElement("div");
    root.id = "far";
    root.innerHTML = html;
    return root;
  };
  const rowForm = (id: string, item: string, key = "a") =>
    `<form id="${id}" action="/items/${item}" method="post">
       <input type="hidden" name="key" value="${key}"></form>`;
  const reaches = (form: string) =>
    `<button class="ask" form="${form}" ${REQUEST}
             data-stimeo--confirm-message-param="Delete?">Delete</button>`;
  const expectCancelled = async () => {
    expect(isOpen()).toBe(false);
    expect(events).toEqual([{ confirmed: false }]);
    await answer();
    expect(submitted).toEqual([]);
  };

  describe("asked by a button of a form elsewhere on the page", () => {
    const askOf = async (forms: string) => {
      await start(reaches("one"));
      document.body.append(far(forms));
      await ask();
      expect(isOpen()).toBe(true);
    };

    it.each([
      ["another form", "two", []],
      ["the same form", "one", ["/items/1"]],
    ])("answers for %s a morph has the button submit", async (_, form, expected) => {
      await askOf(rowForm("one", "1") + rowForm("two", "2"));

      morph(reaches(form));
      await tick();
      expect(isOpen()).toBe(form === "one");
      await answer();

      expect(submitted).toEqual(expected);
    });

    it.each<[string, string]>([
      ["another action", rowForm("one", "2")],
      ["another value", rowForm("one", "1", "b")],
      ["another field", rowForm("one", "1").replace("</form>", '<input name="all"></form>')],
      ["no form any more", ""],
    ])("is cancelled where a stream puts %s there", async (_, rendered) => {
      await askOf(rowForm("one", "1"));

      byId("far").replaceWith(far(rendered));
      await tick();

      await expectCancelled();
    });

    it("is cancelled by a morph that puts no element on the page and takes none away", async () => {
      await askOf(rowForm("one", "1"));
      const field = query("[name=key]");

      field.setAttribute("value", "b");
      field.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await tick();

      await expectCancelled();
    });

    it("goes on where a stream puts the same form there, twice", async () => {
      await askOf(rowForm("one", "1"));

      for (const _ of [1, 2]) {
        byId("far").replaceWith(far(rowForm("one", "1")));
        await tick();
        expect(isOpen()).toBe(true);
      }
      await answer();

      expect(submitted).toEqual(["/items/1"]);
    });

    it("cancels a yes given in the task that puts another form there", async () => {
      await askOf(rowForm("one", "1"));

      byId("far").replaceWith(far(rowForm("one", "1", "b")));
      byId("yes").click();
      await tick();

      await expectCancelled();
    });

    it("cancels a yes once a script has given the form another address", async () => {
      await askOf(rowForm("one", "1"));

      byId("one").setAttribute("action", "/items/2");
      await answer();

      await expectCancelled();
    });

    it("sends what a script writes into a field meanwhile", async () => {
      await askOf(rowForm("one", "1"));

      query("[name=key]", byId("far")).setAttribute("value", "b");
      byId("far").append("12:01");
      await tick();
      expect(isOpen()).toBe(true);
      await answer();

      expect(submitted).toEqual(["/items/1"]);
    });

    it("compares a morph with what a script wrote before it", async () => {
      await askOf(rowForm("one", "1"));
      query("[name=key]", byId("far")).setAttribute("value", "b");

      morphElement(byId("far"), far(rowForm("one", "1", "c")));
      await tick();

      await expectCancelled();
    });

    it("asks about what an `open` listener has made of the form", async () => {
      const onOpen = () => {
        byId("one").setAttribute("action", "/items/1?sure=1");
        query("[name=key]", byId("far")).setAttribute("value", "sure");
      };
      document.addEventListener("stimeo--confirm:open", onOpen, { once: true });
      await askOf(rowForm("one", "1"));

      byId("far").replaceWith(far(rowForm("one", "1?sure=1", "sure")));
      await tick();
      await answer();

      expect(submitted).toEqual(["/items/1?sure=1"]);
    });
  });

  it("is cancelled where the button that submitted the form goes to another", async () => {
    const forms = (owner: string) => `
      <form id="one" action="/items/1" data-action="submit->stimeo--confirm#request"
            data-turbo-confirm="Delete?"></form>
      <form id="two" action="/items/2"></form>
      <button class="ask" form="${owner}" name="commit" value="go">Delete</button>`;
    await start(forms("one"));
    await ask();
    expect(isOpen()).toBe(true);

    morph(forms("two"));
    await tick();

    await expectCancelled();
  });

  describe("about an element that leaves", () => {
    const LINK = `<a class="ask" href="#gone" ${REQUEST}
                     data-stimeo--confirm-message-param="Go?">Go</a>`;

    it.each<[string, string]>([
      ["a button", OPERATIONS.button({})],
      ["the button of a form", OPERATIONS.form({})],
      ["a link", LINK],
    ])("is cancelled once %s is taken off the page", async (_, row) => {
      await start(`<div id="list">${row}</div>`);
      await ask();
      expect(isOpen()).toBe(true);

      byId("list").replaceChildren();
      await tick();

      await expectCancelled();
    });

    it("is cancelled where the same row comes in its place", async () => {
      await start(`<div id="list">${OPERATIONS.button({})}</div>`);
      await ask();

      byId("list").innerHTML = OPERATIONS.button({});
      await tick();

      await expectCancelled();
    });

    it("goes on where it moves on the page, and others come and go", async () => {
      await start(`<div id="list">${OPERATIONS.button({})}</div><div id="done"></div>`);
      await ask();

      byId("done").append(query(".row"));
      byId("list").innerHTML = OPERATIONS.button({ item: "2" }).replace("ask", "other");
      await tick();
      expect(isOpen()).toBe(true);
      await answer();

      expect(submitted).toEqual(["/items/1"]);
    });

    it("hears nothing of the page once it was answered", async () => {
      const observe = vi.spyOn(MutationObserver.prototype, "observe");
      const release = vi.spyOn(MutationObserver.prototype, "disconnect");
      onTestFinished(() => {
        observe.mockRestore();
        release.mockRestore();
      });
      await start(`<div id="list">${OPERATIONS.button({})}</div>`);
      await ask();
      const ofPage = observe.mock.contexts.filter(
        (_, at) => observe.mock.calls[at]?.[0] === document,
      );
      expect(ofPage).toHaveLength(1);
      expect(release.mock.contexts).not.toContain(ofPage[0]);
      await answer();
      expect(release.mock.contexts).toContain(ofPage[0]);

      byId("list").replaceChildren();
      await tick();

      expect(events).toEqual([{ confirmed: true }]);
    });
  });

  describe("with fields of the form in the dialog", () => {
    /** A controller whose dialog asks for a reason, and carries a hidden value and a rating. */
    const asking = ({ key = "a", reason = "", row = "1" } = {}) => {
      const root = document.createElement("main");
      root.id = "page";
      root.innerHTML = `<div data-controller="stimeo--confirm">
        <form action="/items/1" method="post"><button class="ask" ${REQUEST}>Delete</button>
          <div id="row"><input type="hidden" name="row" value="${row}"></div>
          <div id="dialog" data-stimeo--confirm-target="dialog" role="alertdialog" hidden>
            <p data-stimeo--confirm-target="message"></p>
            <input type="hidden" name="key" value="${key}">
            <input type="hidden" name="rating" value="0">
            <input name="reason" value="${reason}">
            <select name="kind"><option value="soft"><option value="hard"></select>
            <div id="tags"></div>
            <button type="button" id="yes" data-action="stimeo--confirm#confirm">Yes</button>
          </div></form></div><p id="other"></p>`;
      return root;
    };
    /** The same with no field in the dialog. */
    const noFields = () => {
      const root = asking();
      for (const field of root.querySelectorAll("#dialog input, #dialog select")) field.remove();
      return root;
    };
    /** Says yes through the action, as a control outside the dialog does. */
    const yesWithoutDialog = async () => {
      const host = query('[data-controller="stimeo--confirm"]');
      const controller = application?.getControllerForElementAndIdentifier(host, "stimeo--confirm");
      (controller as ConfirmController).confirm();
      await tick();
    };
    /** The user's answers, as a field and as the components in the dialog write them. */
    const ANSWERS: Readonly<Record<string, () => void>> = {
      "types a text": () => Object.assign(query("[name=reason]"), { value: "typed" }),
      "picks another choice": () => Object.assign(query("[name=kind]"), { value: "hard" }),
      "gives a rating": () => query("[name=rating]").setAttribute("value", "3"),
      "adds a tag": () => {
        byId("tags").innerHTML = '<input type="hidden" name="tags[]" value="spam">';
      },
    };
    const answers = Object.keys(ANSWERS);
    const open = async (answerWith?: string) => {
      document.body.replaceChildren(asking());
      application = Application.start();
      application.register("stimeo--confirm", ConfirmController);
      await tick();
      await ask();
      if (answerWith) ANSWERS[answerWith]?.();
      await tick();
      expect(isOpen()).toBe(true);
    };
    const morphOther = () => morphElement(byId("other"), byId("other").cloneNode() as Element);
    const sends = () => new URLSearchParams([...new FormData(query("form"))] as [string, string][]);
    /** Puts all that the dialog of `rendered` holds in place of what the open one does. */
    const fill = (rendered: Element) => {
      byId("dialog").innerHTML = query("#dialog", rendered).innerHTML;
    };

    it.each(answers)("goes on where the user %s, whatever is rendered elsewhere", async (what) => {
      await open(what);
      const answered = sends().toString();
      expect(answered).not.toBe("row=1&key=a&rating=0&reason=&kind=soft");

      for (const _ of [1, 2]) {
        morphOther();
        await tick();
        expect(isOpen()).toBe(true);
      }
      morphOther();
      await answer();

      expect(submitted).toEqual(["/items/1"]);
      expect(sends().toString()).toBe(answered);
    });

    it.each(
      answers.flatMap((what) => [
        [what, "the page", () => morphElement(byId("page"), asking())] as const,
        [
          what,
          "what the dialog holds",
          () => morphContent(byId("dialog"), query("#dialog", asking())),
        ] as const,
        [
          what,
          "the dialog, without a morph",
          () => byId("dialog").replaceWith(query("#dialog", asking())),
        ] as const,
        [what, "all the dialog holds, without a morph", () => fill(asking())] as const,
      ]),
    )(
      "goes on where the user %s and the server renders %s as it was asked",
      async (_, _what, render) => {
        await open(_);

        render();
        await tick();
        expect(isOpen()).toBe(true);
        await answer();

        expect(submitted).toEqual(["/items/1"]);
        expect(sends().get("key")).toBe("a");
        expect(sends().getAll("tags[]")).toEqual([]);
        expect(sends().get("rating")).toBe("0");
        expect(sends().get("kind")).toBe("soft");
      },
    );

    it.each(
      ["", ...answers].flatMap((what) => [
        [what, "the page", () => morphElement(byId("page"), asking({ key: "b" }))] as const,
        [
          what,
          "what the dialog holds",
          () => morphContent(byId("dialog"), query("#dialog", asking({ key: "b" }))),
        ] as const,
        [
          what,
          "the dialog, without a morph",
          () => byId("dialog").replaceWith(query("#dialog", asking({ key: "b" }))),
        ] as const,
        [what, "all the dialog holds, without a morph", () => fill(asking({ key: "b" }))] as const,
        [
          what,
          "a field of the page, without a morph",
          () => byId("row").replaceWith(query("#row", asking({ row: "2" }))),
        ] as const,
      ]),
    )(
      "is cancelled after '%s' where %s is rendered with another value",
      async (what, _, render) => {
        await open(what);

        render();
        await tick();

        await expectCancelled();
      },
    );

    describe("told by its button of the yes", () => {
      const YES =
        '<button type="button" id="yes" data-action="stimeo--confirm#confirm">Yes</button>';
      const [ACTION, TARGET] = ["data-action", "data-stimeo--confirm-target"];
      /** Opens a dialog whose button of the yes is `button`, in place of the usual one. */
      const openWith = async (button: string) => {
        const rendered = (key: string) => {
          const root = asking({ key });
          const yes = query("#yes", root);
          expect(yes.outerHTML).toBe(YES);
          yes.outerHTML = button;
          return root;
        };
        document.body.replaceChildren(rendered("a"));
        application = Application.start();
        application.register("stimeo--confirm", ConfirmController);
        await tick();
        await ask();
        expect(isOpen()).toBe(true);
        return rendered;
      };

      it.each<[string, string]>([
        ["an action among others", `<b ${ACTION}="a#b click->stimeo--confirm#confirm c#d"></b>`],
        ["an action with an option", `<b ${ACTION}="stimeo--confirm#confirm:prevent"></b>`],
        ["an action of a named event", `<b ${ACTION}="x:y@window->stimeo--confirm#confirm"></b>`],
        ["its target alone", `<b ${TARGET}="confirm"></b>`],
        ["a button that submits", `<button ${ACTION}="stimeo--confirm#confirm"></button>`],
        ["a form around it", `<div ${ACTION}="submit->stimeo--confirm#confirm"><b></b></div>`],
      ])("is cancelled for another item: %s", async (_, button) => {
        const rendered = await openWith(button);

        fill(rendered("a"));
        await tick();
        expect(isOpen()).toBe(true);
        fill(rendered("b"));
        await tick();

        expect(events).toEqual([{ confirmed: false }]);
      });

      it("is cancelled where the part with the second of two is another item's", async () => {
        await openWith(`${YES}<div id="part">${YES}</div>`);

        byId("part").innerHTML = `<input name="key" value="b">${YES}`;
        await tick();

        await expectCancelled();
      });

      it.each<[string, string]>([
        ["a button of another action", `<b ${ACTION}="stimeo--confirm#cancel"></b>`],
        ["an action of a longer name", `<b ${ACTION}="my-stimeo--confirm#confirm"></b>`],
        [
          "the button of a confirm in the dialog",
          `<div data-controller="stimeo--confirm">${YES}<b ${TARGET}="confirm"></b></div>`,
        ],
      ])("goes on where the answer brings %s", async (_, button) => {
        await openWith(YES);

        byId("tags").innerHTML = `<input type="hidden" name="tags[]" value="spam">${button}`;
        await tick();

        expect(isOpen()).toBe(true);
      });
    });

    describe("while the dialog is away", () => {
      const [taken, brought] = [
        async () => {
          const dialog = byId("dialog");
          dialog.remove();
          await tick();
          return dialog;
        },
        async (dialog: Element) => {
          query("form").append(dialog);
          await tick();
        },
      ];
      const sameItem = () => query("#dialog", asking());

      it.each(["", ...answers])("goes on after '%s' with the same item's", async (what) => {
        await open(what);

        await taken();
        morphOther();
        await tick();
        expect(events).toEqual([]);
        await brought(sameItem());
        expect(isOpen()).toBe(true);
        await answer();

        expect(submitted).toEqual(["/items/1"]);
        expect(sends().toString()).toBe("row=1&key=a&rating=0&reason=&kind=soft");
      });

      it("goes on with the very one, which nobody has answered in", async () => {
        await open();

        await brought(await taken());

        expect(isOpen()).toBe(true);
      });

      it.each<[string, () => Element]>([
        ["another item's", () => query("#dialog", asking({ key: "b" }))],
        ["one with no field", () => query("#dialog", noFields())],
      ])("is cancelled by %s, also after a morph meanwhile", async (_, next) => {
        await open("adds a tag");

        await taken();
        morphOther();
        byId("page").firstElementChild?.append(next());
        await tick();

        await expectCancelled();
      });

      it("is cancelled by one with no field, after a morph in the task between the two", async () => {
        await open();
        byId("yes").remove();
        await tick();

        byId("dialog").remove();
        morphOther();
        query("form").append(query("#dialog", noFields()));
        await tick();

        await expectCancelled();
      });

      it("takes a yes in the task it leaves for no other content than was asked about", async () => {
        await open();
        byId("yes").remove();
        await tick();

        byId("dialog").remove();
        await yesWithoutDialog();

        expect(events).toEqual([{ confirmed: false }]);
        expect(submitted).toEqual([]);
      });

      it.each<[string, () => void]>([
        ["a morph", () => morphElement(byId("row"), query("#row", asking({ row: "2" })))],
        ["a stream", () => byId("row").replaceWith(query("#row", asking({ row: "2" })))],
      ])("is cancelled once the very one is back beside another row of %s", async (_, render) => {
        await open();
        const dialog = await taken();

        render();
        await tick();
        expect(events).toEqual([]);
        await brought(dialog);

        await expectCancelled();
      });

      it("is cancelled at once where the form goes to another address", async () => {
        await open();
        await taken();

        query("form").setAttribute("action", "/items/2");
        byId("other").append("12:01");
        await tick();

        expect(events).toEqual([{ confirmed: false }]);
      });

      it("takes a yes for no other content than was asked about", async () => {
        await open();
        await taken();

        await yesWithoutDialog();

        expect(events).toEqual([{ confirmed: false }]);
        expect(submitted).toEqual([]);
      });

      it("takes a yes where the dialog has no field to send", async () => {
        document.body.replaceChildren(noFields());
        application = Application.start();
        application.register("stimeo--confirm", ConfirmController);
        await tick();
        await ask();
        await taken();

        await yesWithoutDialog();

        expect(submitted).toEqual(["/items/1"]);
      });
    });

    describe("that was answered, with a morph elsewhere in the same task", () => {
      it.each<[string, () => void]>([
        ["another row's field", () => byId("row").replaceWith(query("#row", asking({ row: "2" })))],
        [
          "another row's dialog",
          () => byId("dialog").replaceWith(query("#dialog", asking({ key: "b" }))),
        ],
        [
          "a field in the dialog",
          () => byId("dialog").insertAdjacentHTML("afterbegin", '<input name="key" value="b">'),
        ],
      ])("is cancelled by %s ahead of the morph", async (_, render) => {
        await open("adds a tag");

        render();
        morphOther();
        await tick();

        await expectCancelled();
      });

      it("is cancelled by another row's value in a morph before it", async () => {
        await open("adds a tag");

        morphContent(byId("row"), query("#row", asking({ row: "2" })));
        morphOther();
        await tick();

        await expectCancelled();
      });

      it("is cancelled by a field in the dialog that is told of ahead of the morph", async () => {
        await open("adds a tag");

        byId("dialog").insertAdjacentHTML("afterbegin", '<input name="key" value="b">');
        // The page's own observers have run, and nothing is judged yet.
        await Promise.resolve();
        morphOther();
        await tick();

        await expectCancelled();
      });

      it("goes on with what is rendered as it was", async () => {
        await open("adds a tag");

        byId("other").replaceWith(byId("other").cloneNode());
        morphOther();
        await tick();

        expect(isOpen()).toBe(true);
      });
    });

    it("is cancelled where the last field of the page goes", async () => {
      await open();

      byId("row").replaceChildren();
      await tick();

      await expectCancelled();
    });

    it.each<[string, () => void]>([
      ["a morph elsewhere", morphOther],
      ["its fields come again", () => byId("row").replaceWith(query("#row", asking()))],
    ])("sends what a script writes into a field after %s", async (_, render) => {
      await open();
      render();
      await tick();

      query("[name=row]").setAttribute("value", "2");
      byId("other").append("12:01");
      await tick();
      expect(isOpen()).toBe(true);
      await answer();

      expect(submitted).toEqual(["/items/1"]);
    });

    it("compares a morph with what was asked where nothing told of its start", async () => {
      await open("gives a rating");

      byId("other").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await tick();

      await expectCancelled();
    });
  });

  it("does not take the yes to one prompt for one to the prompt asked as it is cancelled", async () => {
    await start(OPERATIONS.button({}));
    await ask();
    const second = vi.fn();
    const askAgain = () => void hook()("Another?").then(second);
    document.addEventListener("stimeo--confirm:resolve", askAgain, { once: true });

    morph(OPERATIONS.button({ item: "2" }));
    byId("yes").click();
    await tick();

    expect(events).toEqual([{ confirmed: false }]);
    expect(second).not.toHaveBeenCalled();
    expect(isOpen()).toBe(true);
    await answer();
    expect(second).toHaveBeenCalledWith(true);
    expect(submitted).toEqual([]);
  });

  it("goes on with a submission Turbo asks about, which it has read already", async () => {
    await start(OPERATIONS.button({}));
    const settled = vi.fn();
    void hook()("Delete A?", query<HTMLFormElement>("form")).then(settled);
    await tick();

    morph(OPERATIONS.button({ item: "2", value: "b" }));
    await tick();
    expect(isOpen()).toBe(true);
    await answer();

    expect(settled).toHaveBeenCalledWith(true);
  });

  it("is cancelled where a link leads elsewhere, and follows the same one", async () => {
    const link = (href: string) =>
      `<a class="ask" href="${href}" ${REQUEST} data-stimeo--confirm-message-param="Go?">Go</a>`;
    await start(link("#first"));
    await ask();
    morph(link("#first"));
    await tick();
    expect(isOpen()).toBe(true);

    morph(link("#second"));
    await tick();

    expect(events).toEqual([{ confirmed: false }]);
  });

  it.each([
    ["a link", `<a class="ask" href="/bye" ${REQUEST}>Go</a>`, true],
    [
      "a button that sends nothing",
      `<button type="button" class="ask" ${REQUEST}>Go</button>`,
      true,
    ],
    [
      "a button with an address of its own",
      `<form><button class="ask" formaction="/items/1" ${REQUEST}>Go</button></form>`,
      true,
    ],
    [
      "a form that goes to the page itself",
      `<form><button class="ask" ${REQUEST}>Go</button></form>`,
      false,
    ],
  ])("follows the address of the page for %s only as it leads there", async (_, row, goesOn) => {
    await start(row);
    await ask();
    onTestFinished(() => history.replaceState(null, "", "/"));

    history.replaceState(null, "", "/filtered");
    document.body.append(document.createElement("i"));
    await tick();

    expect(isOpen()).toBe(goesOn);
  });

  it("is cancelled by other words in a morph whose start the page keeps to itself", async () => {
    const button = (message: string) =>
      `<button type="button" class="ask" ${REQUEST}
               data-stimeo--confirm-message-param="${message}">Delete <i>it</i></button>`;
    await start(button("Delete A?"));
    await ask();
    query(".ask").addEventListener("turbo:before-morph-element", (event) => {
      if (event.target === event.currentTarget) event.stopPropagation();
    });

    morphElement(query(".ask"), query(".ask", page(button("Delete B?"))));
    await tick();

    expect(isOpen()).toBe(false);
  });

  it("keeps a prompt of a button that sends nothing", async () => {
    const button = (message: string) =>
      `<button type="button" class="ask" ${REQUEST}
               data-stimeo--confirm-message-param="${message}">Ask</button>`;
    await start(button("Leave?"));
    await ask();
    morph(button("Leave?"));
    await tick();
    expect(isOpen()).toBe(true);

    morph(button("Stay?"));
    await tick();

    expect(isOpen()).toBe(false);
  });
});

describe("a confirm prompt whose dialog is rendered again", () => {
  const TITLE = "<h2>Are you sure?</h2>";
  let application: Application;
  let submitted: string[];
  const events: unknown[] = [];
  const report = (event: Event) => events.push((event as CustomEvent).detail);
  const onSubmit = (event: Event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    submitted.push(String((event.target as Element).getAttribute("action")));
  };
  const page = (key: string, title: string, place = "here") => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = '<div id="here"></div><div id="there"></div><div id="away" hidden></div>';
    query(`#${place}`, root).innerHTML = `
      <div id="host" data-controller="stimeo--confirm">
        <div ${key} class="dialog" data-stimeo--confirm-target="dialog" role="alertdialog"
             aria-label="Confirm" hidden>${title}
          <p data-stimeo--confirm-target="message">Sure?</p>
          <button type="button" data-stimeo--confirm-target="cancel"
                  data-action="stimeo--confirm#cancel">No</button>
          <button type="button" class="yes" data-stimeo--confirm-target="confirm"
                  data-action="stimeo--confirm#confirm">Yes</button>
        </div>
        <div id="row">${OPERATIONS.button({})}</div>
      </div>`;
    return root;
  };
  const dialog = () => query(".dialog");
  const ask = async () => {
    query<HTMLButtonElement>(".ask").focus();
    query<HTMLButtonElement>(".ask").click();
    await tick();
    expect(dialog().hidden).toBe(false);
  };
  const start = async (key: string, title = TITLE) => {
    document.body.replaceChildren(page(key, title));
    application = Application.start();
    application.register("stimeo--confirm", ConfirmController);
    await tick();
    await ask();
  };

  beforeEach(() => {
    submitted = [];
    document.addEventListener("submit", onSubmit);
    document.addEventListener("stimeo--confirm:resolve", report);
  });
  afterEach(() => {
    document.removeEventListener("submit", onSubmit);
    document.removeEventListener("stimeo--confirm:resolve", report);
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  describe.each<[string, (key: string, title: string) => void]>([
    ["by a morph", (key, title) => morphElement(byId("page"), page(key, title))],
    [
      "into another element",
      (key, title) => dialog().replaceWith(query(".dialog", page(key, title))),
    ],
  ])("%s", (_, render) => {
    it.each([
      ["with the same id, whatever it says", 'id="dialog"', "<h2>Really?</h2>"],
      ["with the same data-value, whatever it says", 'data-value="1"', "<h2>Really?</h2>"],
      ["without either, which says the same", "", TITLE],
    ])("goes on in one %s", async (_, key, title) => {
      await start(key);

      for (const _ of [1, 2]) {
        render(key, title);
        await tick();
      }

      expect(dialog().hidden).toBe(false);
      expect(dialog().contains(document.activeElement)).toBe(true);
      expect(query("p", dialog()).textContent).toBe("Delete A?");
      expect(events).toEqual([]);
      query<HTMLButtonElement>(".yes").click();
      await tick();
      expect(events).toEqual([{ confirmed: true }]);
      expect(submitted).toEqual(["/items/1"]);
    });

    it.each([
      ["with another id", 'id="dialog"', 'id="other"', TITLE],
      ["with another data-value", 'data-value="1"', 'data-value="2"', TITLE],
      ["without either, which says something else", "", "", "<h2>Really?</h2>"],
    ])("is cancelled by one %s", async (_, before, after, title) => {
      await start(before);

      render(after, title);
      await tick();

      expect(dialog().hidden).toBe(true);
      expect(events).toEqual([{ confirmed: false }]);
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(document.activeElement).toBe(query(".ask"));
      query<HTMLButtonElement>(".yes").click();
      await tick();
      expect(submitted).toEqual([]);
      await ask();
    });
  });

  it.each([
    ["with an id", 'id="dialog"'],
    ["without one", ""],
  ])("goes on where a morph moves it %s", async (_, key) => {
    await start(key);

    morphElement(byId("page"), page(key, TITLE, "there"));
    await tick();

    expect(byId("there").contains(dialog())).toBe(true);
    expect(dialog().hidden).toBe(false);
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    query<HTMLButtonElement>(".yes").click();
    await tick();
    expect(events).toEqual([{ confirmed: true }]);
  });

  it("goes on after a choice of the user's in one without an id", async () => {
    const title = `${TITLE}<select><option value="soft">A</option><option value="hard">B</option></select>`;
    await start("", title);
    query<HTMLSelectElement>("select").value = "hard";

    morphElement(byId("page"), page("", title));
    await tick();

    expect(dialog().hidden).toBe(false);
    expect(events).toEqual([]);
  });

  it("goes on in a dialog that comes in the task it is asked in", async () => {
    await start('id="dialog"');
    query<HTMLButtonElement>(".yes").click();
    await tick();
    events.length = 0;

    dialog().replaceWith(query(".dialog", page('id="other"', TITLE)));
    await ask();

    expect(dialog().id).toBe("other");
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(events).toEqual([]);
  });

  it("is cancelled once the server drops the identifier", async () => {
    await start('id="dialog"');
    const rendered = page('id="dialog"', TITLE);
    query("#host", rendered).removeAttribute("data-controller");

    morphElement(byId("page"), rendered);
    await tick();

    expect(events).toEqual([{ confirmed: false }]);
    expect(document.body.style.overflow).toBe("");
  });

  it("is cancelled where a morph moves it into content that is away", async () => {
    await start('id="dialog"');

    morphElement(byId("page"), page('id="dialog"', TITLE, "away"));
    await tick();

    expect(dialog().hidden).toBe(true);
    expect(events).toEqual([{ confirmed: false }]);
    expect(document.body.style.overflow).toBe("");
  });

  it.each([
    ["takes", "renders the same one", TITLE, true],
    ["cancels", "makes another item of it", "<h2>Really?</h2>", false],
  ])("%s a yes given in the task of a morph that %s", async (_, _change, title, confirmed) => {
    await start("");

    morphElement(byId("page"), page("", title));
    query<HTMLButtonElement>(".yes").click();
    await tick();

    expect(events).toEqual([{ confirmed }]);
    expect(submitted).toEqual(confirmed ? ["/items/1"] : []);
  });
});
