import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isCallExpression,
  isExportDeclaration,
  isImportDeclaration,
  type Node,
  parseSource,
} from "../../scripts/ts_ast";
import {
  type ElementNode,
  ERB_ELEMENT_TAG,
  parseHtml,
  type SyntheticElement,
  walk,
} from "../../src/inspector/html_parser";
import { withReadBudget } from "../helpers/read_budget";
import { withinTimeLimit } from "../helpers/time_limit";

/**
 * Parses `source` on a budget of reads, so a scan that stops advancing fails the test
 * that called it instead of holding the worker or filling its memory with nodes. A loop
 * that reads none of the source, such as the search for a line, is stopped by the clock.
 */
function parse(source: string, synthetics?: readonly SyntheticElement[]): ElementNode {
  return withinTimeLimit(() => parseHtml(withReadBudget(source), synthetics));
}

/** Collects every element node (excluding the synthetic root) into a flat list. */
function flatten(root: ElementNode): ElementNode[] {
  const nodes: ElementNode[] = [];
  walk(root, (node) => nodes.push(node));
  return nodes;
}

/** The modules a source loads: by an import, a re-export, an `import()` or a `require()`. */
function modulesLoaded(path: string): string[] {
  const file = parseSource(path, readFileSync(path, "utf8"));
  const loaded: string[] = [];
  const visit = (node: Node): void => {
    if (isImportDeclaration(node) || isExportDeclaration(node)) {
      if (node.moduleSpecifier) loaded.push(node.moduleSpecifier.getText(file));
    } else if (
      isCallExpression(node) &&
      ["import", "require"].includes(node.expression.getText(file))
    ) {
      loaded.push(node.arguments.map((argument) => argument.getText(file)).join());
    }
    node.forEachChild(visit);
  };
  visit(file);
  return loaded;
}

/**
 * Tests for the lenient HTML parser: attribute extraction with accurate
 * positions, tolerant nesting, void/raw-text handling.
 */
describe("parseHtml", () => {
  it("imports nothing, so the Inspector needs no dependency to read markup", () => {
    const path = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../..",
      "src/inspector/html_parser.ts",
    );
    expect(modulesLoaded(path)).toEqual([]);
  });

  it("builds a tree with parent/child relationships", () => {
    const root = parse("<div><span></span><img/></div>");
    expect(root.children).toHaveLength(1);
    const div = root.children[0];
    expect(div?.tag).toBe("div");
    expect(div?.children[0]?.tag).toBe("span");
    expect(div?.children[0]?.parent).toBe(div);
    expect(div?.children[1]?.tag).toBe("img");
  });

  it("records attribute names lowercased with values and positions", () => {
    const root = parse(`<div\n  data-controller="stimeo--menu">`);
    const attr = root.children[0]?.attrs[0];
    expect(attr?.name).toBe("data-controller");
    expect(attr?.value).toBe("stimeo--menu");
    expect(attr?.line).toBe(2);
    expect(attr?.column).toBe(3);
  });

  it("parses boolean attributes and unquoted values", () => {
    const root = parse("<input hidden type=text>");
    const attrs = root.children[0]?.attrs ?? [];
    expect(attrs.map((a) => a.name)).toEqual(["hidden", "type"]);
    expect(attrs[0]?.value).toBe("");
    expect(attrs[1]?.value).toBe("text");
  });

  it("records absolute value offsets (and none for boolean attributes)", () => {
    const source = `<div id="x" hidden data=y>`;
    const attrs = parse(source).children[0]?.attrs ?? [];
    const [id, hidden, data] = attrs;
    expect(source.slice(id?.valueStart, id?.valueEnd)).toBe("x");
    expect(hidden?.valueStart).toBeUndefined();
    expect(source.slice(data?.valueStart, data?.valueEnd)).toBe("y");
  });

  it("treats void elements as childless", () => {
    const root = parse("<ul><br><li></li></ul>");
    const ul = root.children[0];
    // <br> is void, so <li> is a sibling of <br>, both children of <ul>.
    expect(ul?.children.map((c) => c.tag)).toEqual(["br", "li"]);
  });

  it("skips raw-text content so markup inside <script> is not parsed", () => {
    const root = parse(
      `<div data-controller="stimeo--otp"><script>el.on('stimeo--otp:complete')</script></div>`,
    );
    const nodes = flatten(root);
    // Only <div> and <script>; the script's text yields no extra elements.
    expect(nodes.map((n) => n.tag)).toEqual(["div", "script"]);
  });

  it("tolerates unclosed and stray tags without throwing", () => {
    expect(() => parse("<div><span> 1 < 2 </div>")).not.toThrow();
    const root = parse("<div><p>text");
    expect(flatten(root).map((n) => n.tag)).toEqual(["div", "p"]);
  });

  it("marks parsed markup as such", () => {
    const div = parse("<div></div>").children[0];
    expect(div?.origin).toBe("markup");
    expect(div?.opaque).toBe(false);
  });

  it("reads a lone < at the end of the input as text", () => {
    expect(flatten(parse("<div></div><")).map((n) => n.tag)).toEqual(["div"]);
  });

  it("resumes parsing after a comment, a declaration and a raw-text element", () => {
    const source = `<!-- <em>note</em><s>hidden</s> --><a></a><!DOCTYPE html><b></b><?xml v?><i></i><script></script><p></p>`;
    expect(flatten(parse(source)).map((n) => n.tag)).toEqual(["a", "b", "i", "script", "p"]);
  });

  /**
   * A construct the input never closes runs to the end of the input, so nothing
   * after its opener is read as markup, and the scan never goes back to read it again.
   */
  describe("constructs left open", () => {
    /** The tags parsed from `source`. */
    function tags(source: string): string[] {
      return flatten(parse(source)).map((n) => n.tag);
    }

    it("finishes unterminated declarations and processing instructions without revisiting markup", () => {
      expect(tags("<!DOCTYPE html><a></a><?xml v?><b></b>")).toEqual(["a", "b"]);
      expect(tags("<!DOCTYPE html <b")).toEqual([]);
      expect(tags("<?xml version='1.0' <b")).toEqual([]);
    });

    it("treats an unclosed comment as running to the end of the input", () => {
      expect(tags(`<!-- <div data-controller="stimeo--menu">`)).toEqual([]);
    });

    it("treats an unclosed declaration as running to the end of the input", () => {
      expect(tags("<a></a><!DOCTYPE html <b")).toEqual(["a"]);
    });

    it("treats an unclosed end tag as running to the end of the input", () => {
      expect(tags("<a></a></b <i")).toEqual(["a"]);
    });

    it("does not parse markup inside a raw-text element with no end tag", () => {
      expect(tags("<a></a><script><b></b>")).toEqual(["a", "script"]);
    });

    it("treats a raw-text element whose end tag never closes as running to the end", () => {
      expect(tags("<a></a><script>x</script <b")).toEqual(["a", "script"]);
    });
  });

  /**
   * Splicing puts elements the parser cannot tokenize — a Rails helper's
   * rendered tag — at their source offset, so the caller's decoded wiring lands
   * in the same scope the template puts it in.
   */
  describe("spliced-in elements", () => {
    /** A synthetic element spanning `[start, end)` of the source. */
    function synthetic(start: number, end: number, container = false): SyntheticElement {
      return {
        tag: ERB_ELEMENT_TAG,
        attrs: [],
        start,
        sourceLength: 3,
        end,
        container,
        opaque: false,
      };
    }

    it("nests a leaf at the element that encloses its offset", () => {
      const source = `<div>  <span></span></div>`;
      const root = parse(source, [synthetic(5, 7)]);
      const div = root.children[0];
      expect(div?.children.map((c) => c.tag)).toEqual([ERB_ELEMENT_TAG, "span"]);
      expect(div?.children[0]?.origin).toBe("erb");
    });

    it("takes the markup inside a container's span as its children", () => {
      //         0123456789…      the container covers the blanked helper + <p>
      const source = `      <p></p>     <b></b>`;
      const root = parse(source, [synthetic(0, 13, true)]);
      const [container, bold] = root.children;
      expect(container?.children.map((c) => c.tag)).toEqual(["p"]);
      expect(bold?.tag).toBe("b");
    });

    it("reports the source position of its offset", () => {
      const root = parse("<div>\n  x\n</div>", [synthetic(8, 9)]);
      expect(root.children[0]?.children[0]).toMatchObject({ line: 2, column: 3 });
    });

    it("drops one that falls inside a start tag, where no element boundary is", () => {
      // A helper called between attributes contributes to *that* tag; splicing
      // it as a sibling would put its wiring on the wrong element.
      const source = `<div        id="x"></div>`;
      const root = parse(source, [synthetic(5, 11)]);
      expect(flatten(root).map((n) => n.tag)).toEqual(["div"]);
    });

    it("drops one that falls inside raw-text content", () => {
      const source = `<script>        </script>`;
      const root = parse(source, [synthetic(9, 15)]);
      expect(flatten(root).map((n) => n.tag)).toEqual(["script"]);
    });

    it("drops one that falls inside a comment", () => {
      const source = `<!--        --><b></b>`;
      const root = parse(source, [synthetic(5, 10)]);
      expect(flatten(root).map((n) => n.tag)).toEqual(["b"]);
    });

    it("drops one that falls inside a markup declaration", () => {
      const source = `<!DOCTYPE        ><b></b>`;
      const root = parse(source, [synthetic(10, 15)]);
      expect(flatten(root).map((n) => n.tag)).toEqual(["b"]);
    });

    it("drops one that falls inside an end tag", () => {
      const source = `<div></div       ><b></b>`;
      const root = parse(source, [synthetic(11, 15)]);
      expect(flatten(root).map((n) => n.tag)).toEqual(["div", "b"]);
    });

    it("carries the opaque flag through", () => {
      const root = parse("  ", [{ ...synthetic(0, 2), opaque: true }]);
      expect(root.children[0]?.opaque).toBe(true);
    });

    it("closes a container that markup left open, together with that markup", () => {
      // The `<p>` is never closed, so the container's own end is the only thing
      // that can say where it stops; the `<b>` after it is a sibling.
      //                0123456789…       the container covers the helper + <p>
      const source = `      <p>Hint     <b></b>`;
      const root = parse(source, [synthetic(0, 13, true)]);
      const [container, bold] = root.children;
      expect(container?.children.map((c) => c.tag)).toEqual(["p"]);
      expect(bold?.tag).toBe("b");
    });

    it("closes nested containers that expire at the same offset", () => {
      //               both helpers blanked   <p> unclosed   sibling
      const source = `${" ".repeat(12)}<p>x<b></b>`;
      const root = parse(source, [synthetic(0, 16, true), synthetic(6, 16, true)]);
      const [outer, bold] = root.children;
      const inner = outer?.children[0];
      expect(inner?.tag).toBe(ERB_ELEMENT_TAG);
      expect(inner?.children.map((c) => c.tag)).toEqual(["p"]);
      expect(bold?.tag).toBe("b");
    });

    it("splices one that begins at the end of the input", () => {
      const root = parse("<b></b>", [synthetic(7, 7)]);
      expect(root.children.map((c) => c.tag)).toEqual(["b", ERB_ELEMENT_TAG]);
    });

    it("closes a container that ends with the input before splicing one at the end", () => {
      // The container covers the blanked helper and the <p>; the leaf sits at the end.
      const source = `      <p></p>`;
      const root = parse(source, [synthetic(0, 13, true), synthetic(13, 13)]);
      const [container, leaf] = root.children;
      expect(container?.children.map((c) => c.tag)).toEqual(["p"]);
      expect(leaf?.tag).toBe(ERB_ELEMENT_TAG);
    });

    it("reports the source span of the token that introduced it", () => {
      const root = parse("     ", [{ ...synthetic(0, 5), sourceLength: 4 }]);
      expect(root.children[0]?.sourceLength).toBe(4);
    });
  });

  describe("unread ERB", () => {
    /**
     * Parses `template` with each `@` standing for a one-character ERB tag that may
     * render `adds`. The tag is blanked, the way the caller hands the source over.
     */
    const parse = (
      template: string,
      synthetics: readonly SyntheticElement[] = [],
      adds = { elements: true, attributes: true },
    ) => {
      const at = [...template].flatMap((char, index) => (char === "@" ? [index] : []));
      return parseHtml(
        template.replaceAll("@", " "),
        synthetics,
        at.map((offset) => [offset, offset + 1] as const),
        at.map((start) => ({ start, ...adds })),
      );
    };
    /** The tags carrying each mark, in document order. */
    const marks = (root: ElementNode) => {
      const content: string[] = root.hasUnreadContent ? [root.tag] : [];
      const attributes: string[] = [];
      walk(root, (node) => {
        if (node.hasUnreadContent) content.push(node.tag);
        if (node.hasUnreadAttributes) attributes.push(node.tag);
      });
      return { content, attributes };
    };

    it("marks the innermost element whose content holds it", () => {
      expect(marks(parse("<div><p>a</p>@</div>"))).toEqual({ content: ["div"], attributes: [] });
      expect(marks(parse("<div><p>@</p></div>"))).toEqual({ content: ["p"], attributes: [] });
      expect(marks(parse("<div><br>@</div>"))).toEqual({ content: ["div"], attributes: [] });
      expect(marks(parse("<div></div>@"))).toEqual({ content: ["#root"], attributes: [] });
      expect(marks(parse("<div></div>"))).toEqual({ content: [], attributes: [] });
    });

    it("marks the start tag that takes it as attributes", () => {
      for (const tag of ["<p @>x</p>", "<p @ id=a>x</p>", '<p id="a" @>x</p>', "<p id=a @>x</p>"]) {
        expect(marks(parse(`<div>${tag}</div>`)), tag).toEqual({ content: [], attributes: ["p"] });
      }
      expect(marks(parse("<div><input @></div>"))).toEqual({ content: [], attributes: ["input"] });
    });

    it("leaves a tag alone when the output is part of an attribute's value", () => {
      for (const tag of [
        '<p id="@">',
        '<p id="a@b">',
        "<p id=@>",
        "<p id=a@>",
        "<p id='@' hidden>",
      ]) {
        expect(marks(parse(`<div>${tag}x</p></div>`)), tag).toEqual({
          content: [],
          attributes: [],
        });
      }
      // The same tag is marked for the output that stands outside the value.
      expect(marks(parse('<p id="@" @>x</p>'))).toEqual({ content: [], attributes: ["p"] });
    });

    it("marks nothing where the output renders no element", () => {
      for (const source of [
        "<!-- @ --><b></b>",
        "<!DOCTYPE @><b></b>",
        "<div></div @><b></b>",
        "<script>@</script><b></b>",
        "<textarea>@</textarea><b></b>",
        "<script>@",
      ]) {
        expect(marks(parse(source)), source).toEqual({ content: [], attributes: [] });
      }
    });

    it("marks a rendered container whose content holds it", () => {
      const container: SyntheticElement = {
        tag: ERB_ELEMENT_TAG,
        attrs: [],
        start: 0,
        sourceLength: 1,
        end: 4,
        container: true,
        opaque: false,
      };
      expect(marks(parse("  @ x", [container]))).toEqual({
        content: [ERB_ELEMENT_TAG],
        attributes: [],
      });
      expect(marks(parse("    @", [container]))).toEqual({ content: ["#root"], attributes: [] });
    });

    it("marks each place only for what the output may add there", () => {
      const source = "<p @>@</p>";
      expect(marks(parse(source, [], { elements: true, attributes: false }))).toEqual({
        content: ["p"],
        attributes: [],
      });
      expect(marks(parse(source, [], { elements: false, attributes: true }))).toEqual({
        content: [],
        attributes: ["p"],
      });
    });
  });
});
