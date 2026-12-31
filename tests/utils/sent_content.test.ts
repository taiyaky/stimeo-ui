import { afterEach, describe, expect, it, vi } from "vitest";
import { itemIn, sentBy } from "../../src/utils/sent_content";
import { query } from "../helpers/dom";

const FORM = `
  <form action="/items/1" method="post">
    <input type="hidden" name="authenticity_token" value="t1">
    <input type="hidden" name="_method" value="delete">
    <input type="text" name="reason" value="old">
    <input type="checkbox" name="notify" value="1" checked>
    <input type="radio" name="kind" value="soft" checked>
    <input type="radio" name="kind" value="hard">
    <textarea name="note">Note</textarea>
    <select name="to"><option value="a" selected>A</option><option value="b">B</option></select>
    <select name="tags" multiple>
      <option value="x" selected>X</option><option value="y" selected>Y</option>
    </select>
    <input type="text" value="unnamed" id="unnamed">
    <output name="total">1</output>
    <input type="submit" name="other" value="Other" id="other">
    <button type="submit" name="commit" value="go" formaction="/go" formmethod="get">Go</button>
  </form>`;

describe("sentBy", () => {
  const mount = (html = FORM) => {
    document.body.innerHTML = html;
  };
  const form = () => query<HTMLFormElement>("form");
  const read = () => sentBy(query("button"), form());
  const field = <T extends HTMLElement = HTMLInputElement>(name: string) =>
    query<T>(`[name="${name}"]`);
  const visit = (address: string) => history.replaceState(null, "", address);

  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    visit("/");
  });

  it("reads the same from the same markup rendered again", () => {
    mount();
    const before = read();
    mount();

    expect(read()).toEqual(before);
  });

  it.each<[string, () => void]>([
    ["the action", () => form().setAttribute("action", "/items/2")],
    ["the method", () => form().setAttribute("method", "get")],
    ["the encoding", () => form().setAttribute("enctype", "multipart/form-data")],
    ["the button's action", () => query("button").setAttribute("formaction", "/stop")],
    ["the button's method", () => query("button").setAttribute("formmethod", "get")],
    ["the button's encoding", () => query("button").setAttribute("formenctype", "text/plain")],
    ["a form that leaves the page", () => mount("")],
  ])("tells where and how it goes by %s", (_, change) => {
    mount(FORM.replace('formaction="/go" formmethod="get"', ""));
    const [button, owner] = [query("button"), form()];
    const before = sentBy(button, owner);

    change();

    const after = sentBy(button, owner);
    expect(after.to).not.toBe(before.to);
    expect(after.content).toBe(before.content);
  });

  it.each<[string, () => void]>([
    ["a hidden value", () => field("_method").setAttribute("value", "patch")],
    ["the name of a field", () => field("_method").setAttribute("name", "method")],
    ["a text the user typed", () => Object.assign(field("reason"), { value: "new" })],
    ["a checkbox", () => Object.assign(field("notify"), { checked: false })],
    ["a radio button", () => Object.assign(query('[value="hard"]'), { checked: true })],
    ["a textarea", () => Object.assign(field("note"), { value: "Other" })],
    ["a select", () => Object.assign(field("to"), { value: "b" })],
    ["one of several options", () => Object.assign(query('[value="y"]'), { selected: false })],
    ["an option that is disabled", () => Object.assign(query('[value="y"]'), { disabled: true })],
    ["a field that is disabled", () => Object.assign(field("reason"), { disabled: true })],
    ["a field that goes", () => field("reason").remove()],
    ["a field that comes", () => form().insertAdjacentHTML("beforeend", '<input name="all">')],
    ["the button's name", () => query("button").setAttribute("name", "save")],
    ["the button's value", () => query("button").setAttribute("value", "stop")],
    ["a button that is disabled", () => Object.assign(query("button"), { disabled: true })],
  ])("tells what is sent by %s", (_, change) => {
    mount();
    const before = read();

    change();

    expect(read().content).not.toBe(before.content);
    expect(read().to).toBe(before.to);
  });

  it.each<[string, () => void]>([
    ["a field without a name", () => Object.assign(query("#unnamed"), { value: "new" })],
    ["a button nobody pressed", () => query("#other").setAttribute("value", "New")],
    ["the words of the button", () => query("button").replaceChildren("Send")],
    ["a total the page works out", () => query("output").replaceChildren("2")],
    ["the place the answer is shown in", () => form().setAttribute("target", "other")],
  ])("leaves out %s", (_, change) => {
    mount();
    const before = read();

    change();

    expect(read()).toEqual(before);
  });

  it("reads an element of the page's own that is a field of the form", () => {
    mount();
    const own = Object.assign(document.createElement("x-editor"), { value: "one" });
    own.setAttribute("name", "body");
    // Unlike a browser, the test DOM lists no such element among those of the form.
    Object.defineProperty(form(), "elements", { value: [...form().elements, own] });
    const before = read();

    own.value = "two";

    expect(read().content).not.toBe(before.content);
  });

  it("leaves out the token under the name the page gives it, and only there", () => {
    mount();
    const unnamed = read();
    field("authenticity_token").setAttribute("value", "t2");
    expect(read()).not.toEqual(unnamed);

    document.head.innerHTML = '<meta name="csrf-param" content="authenticity_token">';
    const named = read();
    field("authenticity_token").setAttribute("value", "t3");
    expect(read()).toEqual(named);
  });

  it("reads a form with a field named action, and one without a button", () => {
    mount('<form action="/items/1"><input name="action" value="x"></form>');
    const before = sentBy(form(), form());

    form().setAttribute("action", "/items/2");

    expect(sentBy(form(), form()).to).not.toBe(before.to);
  });

  it("reads where a link leads", () => {
    const read = (attributes: string) => {
      mount(`<a ${attributes}>Delete</a>`);
      return sentBy(query("a"), null).to;
    };

    const all = ['href="/items/1"', 'href="/items/2"', 'href=""', ""].map(read);
    expect(new Set(all).size).toBe(4);
    expect(read('href="/items/1"')).toBe(all[0]);
  });

  it.each<[string, readonly boolean[]]>([
    ["<form></form>", [false, true, true]],
    ['<form action=""></form>', [false, true, true]],
    ['<form action="?all=1"></form>', [false, false, true]],
    ['<form action="/items/1"></form>', [false, false, false]],
    ['<form action="http://["></form>', [false, false, false]],
  ])("reads the address of %s from the page as it is", (html, expected) => {
    visit("/items?page=1");
    mount(html);
    const before = sentBy(form(), form()).to;

    const isOther = ["/items?page=1#row", "/items?page=2", "/others"].map((address) => {
      visit(address);
      return sentBy(form(), form()).to !== before;
    });

    expect(isOther).toEqual(expected);
  });

  it.each([
    ["a link", '<a href="/items/1">Look</a>'],
    ["a button that submits nothing", '<button type="button">Ask</button>'],
    [
      "a button with an address of its own",
      '<form><button formaction="/items/1">Go</button></form>',
    ],
  ])("reads the same for %s, whatever the address of the page", (_, html) => {
    visit("/items?page=1");
    mount(html);
    const trigger = query("a, button");
    const read = () => sentBy(trigger, trigger.closest("form")).to;
    const before = read();

    visit("/others");

    expect(read()).toBe(before);
  });

  it("reads a button's own empty address from the page, ahead of the form's", () => {
    mount('<form action="/items/1"><button formaction="">Go</button></form>');
    const before = read().to;

    visit("/others");

    expect(read().to).not.toBe(before);
  });

  it.each(["action", "method", "enctype"])(
    "leaves out the %s of the form where the button has its own",
    (name) => {
      mount('<form action="/a" method="post" enctype="text/plain"><button>Go</button></form>');
      const change = () => form().setAttribute(name, "get");
      const button = query("button");
      const before = read().to;
      button.setAttribute(`form${name}`, form().getAttribute(name) ?? "");
      // What the button says takes the place of the same said by the form.
      expect(read().to).toBe(before);

      change();
      expect(read().to).toBe(before);
      button.removeAttribute(`form${name}`);

      expect(read().to).not.toBe(before);
    },
  );

  describe("with a part that takes the user's answer", () => {
    const FIELDS = `<form><fieldset>
        <input type="hidden" name="key" value="a"><input name="reason" value="old">
        <input type="checkbox" name="notify" value="1"><textarea name="note">Note</textarea>
        <select name="to"><option value="a" selected>A</option><option value="b">B</option></select>
      </fieldset><input name="outside" value="old"><button>Go</button></form>`;
    const read = () => sentBy(query("button"), form(), query("fieldset")).content;

    it.each<[string, () => void, boolean]>([
      ["a text", () => Object.assign(field("reason"), { value: "new" }), false],
      ["a checkbox", () => Object.assign(field("notify"), { checked: true }), false],
      ["a textarea", () => Object.assign(field("note"), { value: "new" }), false],
      ["a select", () => Object.assign(field("to"), { value: "b" }), false],
      ["a text elsewhere", () => Object.assign(field("outside"), { value: "new" }), true],
      ["the server's hidden value", () => field("key").setAttribute("value", "b"), true],
      ["the server's text", () => field("reason").setAttribute("value", "new"), true],
      ["the server's checkbox", () => field("notify").setAttribute("checked", ""), true],
      ["the server's textarea", () => field("note").replaceChildren("new"), true],
      ["the server's choice", () => query('[value="b"]').setAttribute("selected", ""), true],
      ["what is disabled", () => Object.assign(field("reason"), { disabled: true }), true],
    ])("reads %s there: %#", (_, change, isTold) => {
      mount(FIELDS);
      const before = read();

      change();

      expect(read() !== before).toBe(isTold);
    });
  });

  /** Turbo marks the choice a browser makes where the server renders none, as it syncs a select. */
  const CHOICES: [string, string, boolean][] = [
    ["the first choice", '<select name="to"><option value="a" class="on"><option></select>', false],
    [
      "the first choice there can be",
      `<select name="to"><option value="a" disabled><option value="b" class="on"></select>`,
      false,
    ],
    ["another choice", '<select name="to"><option value="a"><option class="on"></select>', true],
    [
      "one of several choices",
      '<select name="to" multiple><option value="a" class="on"></select>',
      true,
    ],
    [
      "a choice of a list",
      '<select name="to" size="2"><option value="a" class="on"></select>',
      true,
    ],
  ];

  it.each(CHOICES)("tells %s from none only where it is not made anyway", (_, select, isTold) => {
    mount(`<form>${select}<button>Go</button></form>`);
    // Unlike a browser, the test DOM has no property for it.
    const size = Number(query("select").getAttribute("size"));
    Object.defineProperty(query("select"), "size", { value: size });
    const read = () => [sentBy(query("button"), form(), form()).content, itemIn(form())];
    const before = read();

    query(".on").setAttribute("selected", "");

    expect(read().map((each, index) => each !== before[index])).toEqual([isTold, isTold]);
  });

  it("fires no formdata event", () => {
    mount();
    const listener = vi.fn();
    form().addEventListener("formdata", listener);

    read();

    expect(listener).not.toHaveBeenCalled();
    new FormData(form());
    form().dispatchEvent(new Event("formdata"));
    expect(listener).toHaveBeenCalled();
  });
});

describe("itemIn", () => {
  const SURFACE = `
    <div class="surface">
      <h2>Delete A?</h2><p>It is  gone
        for good.</p>
      <a href="/items/1">Look</a>
      <form action="/items/1" method="post">
        <input type="hidden" name="authenticity_token" value="t1">
        <input type="hidden" name="_method" value="delete">
        <input type="text" name="reason" value="old">
        <input type="checkbox" name="notify" value="1" checked>
        <textarea name="note">Note</textarea>
        <select name="to"><option value="a" selected>To</option><option value="b">By</option></select>
        <button name="commit" value="go" formaction="/go" formmethod="get">Go</button>
      </form></div>`;
  const surface = () => query(".surface");
  const mount = (attributes = "") => {
    document.head.innerHTML = '<meta name="csrf-param" content="authenticity_token">';
    document.body.innerHTML = SURFACE.replace("<div", `<div ${attributes}`);
  };
  const change = (selector: string, name: string, value: string | null) => () =>
    value === null
      ? query(selector).removeAttribute(name)
      : query(selector).setAttribute(name, value);

  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it.each<[string, () => void]>([
    ["the words", () => query("h2").replaceChildren("Delete B?")],
    ["a link", change("a", "href", "/items/2")],
    ["the action of a form", change("form", "action", "/items/2")],
    ["the method of a form", change("form", "method", "get")],
    ["a hidden value", change("[name=_method]", "value", "patch")],
    ["the name of a field", change("[name=_method]", "name", "method")],
    ["the server's text in a field", change("[name=reason]", "value", "new")],
    ["the server's checkbox", change("[name=notify]", "checked", null)],
    ["the server's text in a textarea", () => query("textarea").replaceChildren("Other")],
    ["the server's choice", change("[value=b]", "selected", "")],
    ["the value of an option", change("[value=b]", "value", "c")],
    ["the button's name", change("button", "name", "save")],
    ["the button's value", change("button", "value", "stop")],
    ["the button's action", change("button", "formaction", "/stop")],
    ["the button's method", change("button", "formmethod", "post")],
    ["the form of the button", change("button", "form", "other")],
    ["a field that goes", () => query("[name=reason]").remove()],
  ])("tells %s, unless a key names the item", (_, act) => {
    for (const key of ["", 'id=""', 'id="a"', 'data-value="1"']) {
      mount(key);
      const before = itemIn(surface());

      act();

      expect(itemIn(surface()) === before, key).toBe(key.length > 5);
    }
  });

  it("tells one key from another, and from none", () => {
    const keys = ["", 'id="a"', 'id="b"', 'data-value="a"', 'id="a" data-value="a"'];
    const items = keys.map((key) => {
      mount(key);
      return itemIn(surface());
    });

    expect(new Set(items).size).toBe(keys.length);
  });

  const framed = (attributes: string, content: string) => {
    mount();
    query("h2").insertAdjacentHTML(
      "afterend",
      `<turbo-frame id="f" ${attributes}>${content}</turbo-frame>`,
    );
    return itemIn(surface());
  };

  it("counts a frame that loads its contents by their address", () => {
    const contents = `<p>Loaded</p><a href="/x">Link</a>
      <turbo-frame id="inner" src="/inner">Inner</turbo-frame>`;
    const loading = framed('src="/frame"', "Loading");

    expect(framed('src="/frame"', contents)).toBe(loading);
    expect(framed(`src="${new URL("/frame", document.baseURI).href}"`, contents)).toBe(loading);
    expect(framed('src="/other"', "Loading")).not.toBe(loading);
    expect(framed("", "Loading")).not.toBe(loading);
    expect(framed("", contents)).not.toBe(framed("", "Loading"));
  });

  it("counts what it says itself inside a frame that loaded it", () => {
    mount();
    const frame = document.createElement("turbo-frame");
    frame.setAttribute("src", "/frame");
    surface().before(frame);
    frame.append(surface());
    const before = itemIn(surface());

    query("h2").replaceChildren("Delete B?");

    expect(itemIn(surface())).not.toBe(before);
  });

  it.each<[string, () => void]>([
    ["a text the user typed", () => Object.assign(query("[name=reason]"), { value: "new" })],
    ["a box the user cleared", () => Object.assign(query("[name=notify]"), { checked: false })],
    ["a note the user typed", () => Object.assign(query("textarea"), { value: "new" })],
    ["a choice of the user's", () => Object.assign(query("select"), { value: "b" })],
    ["another CSRF token", change("[name=authenticity_token]", "value", "t2")],
    ["other white space", () => query("p").replaceChildren("It is gone for   good.")],
    ["attributes that say how it looks", change("p", "class", "note")],
  ])("leaves out %s", (_, act) => {
    mount();
    const before = itemIn(surface());

    act();

    expect(itemIn(surface())).toBe(before);
  });
});
