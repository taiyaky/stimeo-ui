import { describe, expect, it } from "vitest";
import { erbElements, erbRanges, neutralizeErb, unreadOutputs } from "../../src/inspector/erb";
import { withinTimeLimit } from "../helpers/time_limit";

/**
 * Tests for ERB neutralization: tags must be blanked while line/column layout
 * is preserved so downstream diagnostics keep accurate positions.
 */
describe("neutralizeErb", () => {
  it("replaces output tags with position-preserving spaces", () => {
    const input = `<a title="<%= t("x") %>">`;
    const output = neutralizeErb(input);
    expect(output.length).toBe(input.length);
    expect(output).not.toContain("<%");
    expect(output.startsWith(`<a title="`)).toBe(true);
    expect(output.endsWith(`">`)).toBe(true);
    // The neutralized span between the quotes is all whitespace.
    expect(output.slice(10, -2).trim()).toBe("");
  });

  it("preserves newlines inside multi-line ERB so line numbers are stable", () => {
    const input = "<% if cond\n   thing %>\n<div></div>";
    const output = neutralizeErb(input);
    // The newline inside the ERB block is kept; only non-newline chars blanked.
    expect(output.split("\n")).toHaveLength(3);
    expect(output.endsWith("<div></div>")).toBe(true);
  });

  it("handles comment and trim variants", () => {
    expect(neutralizeErb("<%# secret %>x")).toBe("             x");
    expect(neutralizeErb("<%- a -%>x")).toBe("         x");
  });

  it("leaves non-ERB markup untouched", () => {
    const input = `<div data-controller="stimeo--menu"></div>`;
    expect(neutralizeErb(input)).toBe(input);
  });
});

describe("erbRanges", () => {
  it("reports each tag's span so a value can be tested for interpolation", () => {
    const source = `<a title="<%= x %>">`;
    expect(erbRanges(source)).toEqual([[source.indexOf("<%"), source.indexOf("%>") + 2]]);
  });
});

/**
 * Tests for the elements recovered from Rails helper calls. The contract is
 * narrow on purpose: only an output tag naming a `data:` option becomes an
 * element, so a template without one is parsed as plain markup.
 */
describe("erbElements", () => {
  it("recovers a helper's data: hash as attributes", () => {
    const source = `<%= f.text_area :body, data: { "stimeo--menu-target": "item" } %>`;
    const [element] = withinTimeLimit(() => erbElements(source));
    expect(element?.attrs.map((a) => [a.name, a.value])).toEqual([
      ["data-stimeo--menu-target", "item"],
    ]);
    expect(element?.start).toBe(0);
    expect(element?.container).toBe(false);
    expect(element?.opaque).toBe(false);
  });

  it("marks a value the helper computes as dynamic", () => {
    const [element] = erbElements(`<%= tag.div data: { controller: kind } %>`);
    expect(element?.attrs[0]?.dynamicValue).toBe(true);
  });

  it("spans a block helper through its matching end tag", () => {
    const source = `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>\n<% end %>`;
    const [element] = erbElements(source);
    expect(element?.container).toBe(true);
    expect(element?.end).toBe(source.length);
  });

  it("is not fooled by an intervening block that is not the helper's", () => {
    const source = [
      `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
      `<% if cond %>`,
      `<% end %>`,
      `<% end %>`,
      `<div></div>`,
    ].join("\n");
    const [element] = erbElements(source);
    // The second `end` closes the helper; the div that follows stays outside it.
    expect(element?.end).toBe(source.lastIndexOf("<% end %>") + "<% end %>".length);
  });

  it("leaves an unclosed block a leaf rather than swallowing the file", () => {
    const source = `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>\n<div></div>`;
    const [element] = erbElements(source);
    expect(element?.container).toBe(false);
  });

  /**
   * Which markup a helper scopes is decided by where its block ends, so the
   * pairing has to survive every spelling of a block that is not one.
   */
  describe("block pairing", () => {
    /** Where the helper's container ends, or `null` when it stays a leaf. */
    function containerEnd(source: string): number | null {
      const [element] = erbElements(source);
      return element?.container ? (element?.end ?? null) : null;
    }

    it("keeps a block that opens and closes inside one tag out of the pairing", () => {
      const source = [
        `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
        `<% if cond; audit!; end %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(source)).toBe(source.length);
    });

    it.each(['render "row" if cond', 'render("row") if cond', "refresh if cond"])(
      "pairs the helper block with a modifier inside (%s)",
      (statement) => {
        const source = [
          `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
          `<% ${statement} %>`,
          `<% end %>`,
        ].join("\n");
        expect(containerEnd(source)).toBe(source.length);
      },
    );

    it("does not open a block on a symbol that spells a keyword", () => {
      // `mode: :do` names a value; the `<% end %>` belongs to the `<% if %>`.
      const source = [
        `<% if show %>`,
        `<%= render "menu", data: { controller: "stimeo--menu" }, mode: :do %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(source)).toBeNull();
    });

    it("ignores a block keyword in the comment after do", () => {
      const source = [
        `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| # end of form %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(source)).toBe(source.length);
    });

    it.each(["while ready?; rows.each do |row|", "if ready? then if permitted?"])(
      "counts a nested block following a statement boundary (%s)",
      (statement) => {
        const source = [
          `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
          `<% ${statement} %>`,
          `<% end %>`,
          `<% end %>`,
          `<% end %>`,
        ].join("\n");
        expect(containerEnd(source)).toBe(source.length);
      },
    );

    it("counts a brace block, and lets a hash literal cancel itself out", () => {
      const braced = `<%= tag.div data: { controller: "stimeo--menu" } %>`;
      expect(containerEnd(braced)).toBeNull();
      const block = [
        `<% items.each { |i| %>`,
        `<%= tag.div data: { controller: "stimeo--menu" } %>`,
        `<% } %>`,
      ].join("\n");
      expect(containerEnd(block)).toBeNull();
    });

    it("does not count the do that belongs to a while header", () => {
      const standalone = [
        `<% while more? do %>`,
        `<%= tag.div data: { controller: "stimeo--menu" } %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(standalone)).toBeNull();

      const source = [
        `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
        `<% while more? do %>`,
        `<% end %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(source)).toBe(source.length);
    });

    it("counts a case block inside the container, so its end does not close the helper", () => {
      const source = [
        `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
        `<% case mode %>`,
        `<% when :compact %>`,
        `<% end %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(source)).toBe(source.length);
    });

    it("drops a comment tag whole, whatever its later lines spell", () => {
      // `<%#` comments out the entire tag, so the `end` on its second line closes
      // nothing and the helper still pairs with the last tag.
      const source = [
        `<%= form_with url: "/x", data: { controller: "stimeo--menu" } do |f| %>`,
        `<%# closed by the`,
        `end below %>`,
        `<% end %>`,
      ].join("\n");
      expect(containerEnd(source)).toBe(source.length);
    });
  });

  it("ignores tags that render nothing", () => {
    // A non-output tag puts no element on the page, and a comment is not code.
    expect(erbElements(`<% x = { data: { controller: "stimeo--menu" } } %>`)).toEqual([]);
    expect(erbElements(`<%# data: { controller: "stimeo--menu" } %>`)).toEqual([]);
  });

  it("ignores an output tag that names no data: option", () => {
    expect(erbElements(`<%= render "components/menu" %>`)).toEqual([]);
  });

  it("flags a helper whose data: option cannot be enumerated", () => {
    const [element] = erbElements(`<%= f.text_area :body, data: field_attrs %>`);
    expect(element?.opaque).toBe(true);
    expect(element?.attrs).toEqual([]);
  });

  it("positions attributes at the hash key in the original template", () => {
    const source = `<div>\n  <%= tag.span data: { controller: "stimeo--menu" } %>\n</div>`;
    const [element] = erbElements(source);
    expect(element?.attrs[0]).toMatchObject({ line: 2, column: 24 });
  });

  it("spans the tokens the source holds, not the names they render as", () => {
    const source = `<%= tag.span data: { "stimeo--menu-target": "item" } %>`;
    const [element] = erbElements(source);
    expect(element?.sourceLength).toBe("<%=".length);
    expect(element?.attrs[0]?.sourceLength).toBe(`"stimeo--menu-target"`.length);
  });

  it("spans the whole delimiter of a raw output tag", () => {
    const [element] = erbElements(`<%== tag.span data: { controller: "stimeo--menu" } %>`);
    expect(element?.sourceLength).toBe("<%==".length);
  });

  it("keeps a trimming close out of the helper's code", () => {
    // The `-` of `-%>` belongs to the delimiter; read as code, it would make
    // the hash one term of a larger expression.
    const [element] = erbElements(`<%= tag.div data: { controller: "stimeo--menu" } -%>`);
    expect(element?.opaque).toBe(false);
    expect(element?.attrs.map((a) => [a.name, a.value])).toEqual([
      ["data-controller", "stimeo--menu"],
    ]);
  });
});

describe("unreadOutputs", () => {
  /** What the single output tag of `<%= code %>` may add, by the place it stands in. */
  const unread = (code: string, open = "<%=") => {
    const [output] = withinTimeLimit(() => unreadOutputs(`${open} ${code} %>`));
    return { elements: output?.elements ?? false, attributes: output?.attributes ?? false };
  };

  it("reports where each output tag begins", () => {
    const source = `<p><%= render "a" %></p><% render "b" %><%# render "c" %><%- d -%><%== body %>`;
    expect(unreadOutputs(source).map((output) => output.start)).toEqual([
      3,
      source.lastIndexOf("<%"),
    ]);
  });

  it("knows the element a helper with a data option renders", () => {
    for (const code of [
      `tag.div data: { controller: "stimeo--menu" }`,
      "tag.div data: attrs",
      `link_to "Render", path, data: { action: "click->x#render" }`,
      `link_to t(".render"), path, data: { turbo: false }, render: true`,
      `button_tag :render, data: { yield: "x" }`,
      `button_tag %w[render yield].first, data: { x: 1 } # render`,
      `button_tag "#{count} items", data: { x: 1 }`,
      "tag.p <<~TEXT, data: { x: 1 }\n  render this\nTEXT\n",
      `image_tag "a.png", data: { x: 1 }, src: path`,
      `turbo_frame_tag "a", data: { x: 1 }`,
    ]) {
      expect(unread(code).elements, code).toBe(false);
    }
  });

  it("reports markup from elsewhere whatever data option stands beside it", () => {
    for (const code of [
      `render "a", data: { x: 1 }`,
      `render(Button.new(data: { x: 1 }))`,
      "yield :a, data: { x: 1 }",
      `helpers.render "a", data: { x: 1 }`,
      `tag.div render("a"), data: { x: 1 }`,
      `tag.div "#{count} of #{render "a"}", data: { x: 1 }`,
      `turbo_frame_tag "a", src: path, data: { x: 1 }`,
      `turbo_frame_tag "a", :src => path, data: { x: 1 }`,
      `tag.turbo_frame id: "a", src: path, data: { x: 1 }`,
    ]) {
      expect(unread(code).elements, code).toBe(true);
    }
  });

  it("takes text for text", () => {
    for (const code of [
      `"Save"`,
      `'Save'`,
      `"Save" if draft`,
      `"Save" unless saved`,
      `"Total: #{total}"`,
      `"<b>Save</b>"`,
      `t(".title")`,
      `t ".title"`,
      `t(".html_note")`,
      `t(".xhtml")`,
      `t(key)`,
      `translate(".title")`,
      `I18n.t(".title")`,
      `I18n.t("title_html")`,
      `l(due)`,
      `l due, format: :short`,
      `localize(due)`,
      `pluralize(count, "day")`,
      `number_to_currency(total)`,
      `number_with_delimiter total`,
      `time_ago_in_words(at)`,
      `distance_of_time_in_words(from, to)`,
    ]) {
      expect(unread(code).elements, code).toBe(false);
    }
  });

  it("does not take markup in a string or a translation for text", () => {
    for (const code of [
      `"<b>Save</b>".html_safe`,
      `"Save" + button`,
      `"#{render "a"}"`,
      `"#{yield :a}"`,
      `t(".title_html")`,
      `t ".title.html", name: name`,
      `translate(:title_html)`,
      `t(".title").html_safe`,
      `t(".title", link: render("a"))`,
    ]) {
      expect(unread(code).elements, code).toBe(true);
    }
    expect(unread(`"<b>Save</b>"`, "<%==").elements).toBe(true);
    expect(unread(`t(".title")`, "<%==").elements).toBe(true);
  });

  it("does not take a name that only starts like a text helper for one", () => {
    for (const code of [
      "t",
      "l",
      "t = tab",
      "title",
      "tag.div(class: name)",
      "t.name",
      "link_to(name, path)",
      "render(row)",
      "number_field_tag(:n)",
      "form.t(:x)",
    ]) {
      expect(unread(code).elements, code).toBe(true);
    }
  });

  it("counts any output but words that set no value as attributes", () => {
    for (const code of [
      `"hidden"`,
      `'hidden' if closed`,
      `"hidden inert" unless open`,
      `"data-turbo-permanent" if sticky`,
      `""`,
    ]) {
      expect(unread(code).attributes, code).toBe(false);
    }
    for (const code of [
      `'data-action="click->x#y"'.html_safe`,
      `"data-action=click->x#y" if admin?`,
      `"aria-label=Save"`,
      `"hidden #{more}"`,
      `"hidden" + more`,
      "attrs",
      "tag.attributes(data: { x: 1 })",
      `t(".attributes")`,
    ]) {
      expect(unread(code).attributes, code).toBe(true);
    }
  });
});
