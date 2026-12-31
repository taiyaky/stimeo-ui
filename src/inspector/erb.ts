import {
  ERB_ELEMENT_TAG,
  type ParsedAttr,
  PositionIndex,
  type SyntheticElement,
  type UnreadOutput,
} from "./html_parser";
import { type DataAttribute, readDataOption } from "./ruby_hash";
import {
  endOfLine,
  IDENT_CHAR,
  IDENT_START,
  maskHeredocs,
  readString,
  SPACE,
  type StringLiteral,
  skipLiteral,
  skipTrivia,
} from "./ruby_scan";

/*
 * The ERB layer: what the HTML parser is allowed to see of a Rails template.
 *
 * Three complementary passes run over the same source.
 * `neutralizeErb` blanks every ERB tag so the parser only ever tokenizes
 * static markup, `erbElements` decodes the one construct that blanking
 * would otherwise erase — a helper call whose `data:` hash renders as the
 * `data-controller` / `data-*-target` / `data-action` attributes the checker
 * exists to check — and `unreadOutputs` says what each output tag may add that
 * neither accounts for.
 */

/** Matches one ERB tag of any flavor (`<% %>`, `<%= %>`, `<%# %>`, `<%- -%>`). */
const ERB_TAG = /<%[\s\S]*?%>/g;

/**
 * Neutralizes ERB so the HTML parser only ever sees static markup.
 *
 * Every ERB tag — `<% %>`, `<%= %>`, `<%# %>`, plus the whitespace-trimming
 * variants `<%- -%>` — is replaced with spaces. Newlines inside the tag are
 * preserved so that 1-based line/column positions used in diagnostics line up
 * with the original source.
 *
 * The parser uses {@link erbRanges} to preserve unquoted value boundaries, and
 * validation passes can use the same offsets to identify generated values.
 * {@link erbElements} separately recovers attributes from literal `data:` hashes.
 *
 * @param source - Raw HTML/ERB source.
 * @returns The source with all ERB tags replaced by position-preserving spaces.
 */
export function neutralizeErb(source: string): string {
  return source.replace(ERB_TAG, (match) => match.replace(/[^\n]/g, " "));
}

/**
 * `[start, end)` offsets of every ERB tag in the raw source. Neutralization
 * preserves offsets, so a consumer can test a parsed range against these to
 * tell an authored value from a generated one.
 */
export function erbRanges(source: string): Array<readonly [number, number]> {
  return [...source.matchAll(ERB_TAG)].map(
    (match) => [match.index ?? 0, (match.index ?? 0) + match[0].length] as const,
  );
}

/** One ERB tag, split into the parts the passes below need. */
interface ErbTag {
  /** Offset of `<%`. */
  readonly start: number;
  /** Offset just past `%>`. */
  readonly end: number;
  /** Whether the tag renders its expression (`<%=` / `<%==`). */
  readonly output: boolean;
  /** Whether it renders the expression unescaped (`<%==`). */
  readonly raw: boolean;
  /** The Ruby source between the delimiters. */
  readonly code: string;
  /** Absolute offset of `code[0]`. */
  readonly codeStart: number;
}

/**
 * Decodes the elements a Rails helper renders from a literal `data:` hash, as
 * {@link SyntheticElement}s the HTML parser can splice into the tree.
 *
 * Only **output** tags (`<%= … %>`) that name a `data:` option produce an
 * element: they are the ones that put a tag on the page. Every other ERB tag
 * stays invisible, so a template full of `<% if %>` and `<%= t(".title") %>`
 * parses to static markup alone and carries no diagnostic of its own.
 *
 * A helper that opens a Ruby block (`form_with … do |f|`) becomes a
 * **container**: the markup up to its matching `<% end %>` nests inside it, so
 * a controller declared on the helper scopes the targets written underneath it.
 * Matching counts the block-opening and block-closing tokens inside every tag,
 * not just the shape of the tag as a whole, so neither an `<% if %>` in between
 * nor a block that opens and closes within one tag can shift the pairing.
 *
 * @param source - Raw HTML/ERB source.
 * @returns Elements ordered by source offset.
 */
export function erbElements(source: string): SyntheticElement[] {
  const tags = readErbTags(source);
  const blockEnds = matchBlocks(tags);
  const index = new PositionIndex(source);
  const elements: SyntheticElement[] = [];

  for (const [ordinal, tag] of tags.entries()) {
    if (!tag.output) continue;
    const option = readDataOption(tag.code, tag.codeStart);
    if (!option.found) continue;
    const end = blockEnds.get(ordinal) ?? tag.end;
    elements.push({
      tag: ERB_ELEMENT_TAG,
      attrs: option.attrs.map((attr) => toParsedAttr(attr, index)),
      start: tag.start,
      // The token a reader can act on is the delimiter that opens the call.
      sourceLength: tag.codeStart - tag.start,
      end,
      container: end > tag.end,
      opaque: option.opaque,
    });
  }
  return elements;
}

/**
 * Calls that render text: the helpers that translate, format or count a value. A name
 * counts only as a call, so a variable called `t` or `l` is not one of them.
 */
const TEXT_CALL =
  /^\s*(?:(?:I18n\.)?(?:t|translate|l|localize)|pluralize|number_(?:to|with)_\w+|(?:time_ago|distance_of_time)_in_words)(?:\(|\s+[^\s=])/;

/** A translation Rails leaves unescaped, by its key: `t(".intro_html")`, `t(".intro.html")`. */
const MARKUP_TRANSLATION = /^\s*(?:t|translate)[\s(]+["':][^"']*(?:_|\b)html(?![\w.])/;

/** A `render` or `yield` in the code a string interpolates. */
const RENDER_CALL = /\b(?:render|yield)\b/;

/**
 * What every **output** tag may add to the page that the tree does not show.
 *
 * One reading serves both places a tag can stand, because Rails escapes what an
 * expression returns unless the expression marks it as markup:
 *
 * - **In content**, a string and a {@link TEXT_CALL} are text. An unescaped output, a
 *   call that marks its result as markup and a `render` or `yield` at any depth are
 *   not. A tag {@link erbElements} decodes is a node of the tree, so it counts only for
 *   the markup it takes from elsewhere ({@link rendersElsewhere}).
 * - **In a start tag**, escaping does not stop an attribute (`data-action=click-&gt;…`),
 *   so only a string of words, each an attribute without a value, is ruled out. A string
 *   that sets a value is not read as the attribute it spells: whether it is rendered can
 *   hang on a condition, and what the browser reads hangs on the escaping.
 *
 * A rule that rests on an *absence* can therefore tell markup that lacks something from
 * markup it cannot see.
 *
 * @param source - Raw HTML/ERB source.
 * @returns One entry per output tag, ordered by source offset.
 */
export function unreadOutputs(source: string): UnreadOutput[] {
  return readErbTags(source)
    .filter((tag) => tag.output)
    .map((tag) => {
      const string = onlyString(tag.code);
      const text =
        !tag.raw &&
        !MARKUP_TRANSLATION.test(tag.code) &&
        !tag.code.includes(".html_safe") &&
        (string !== undefined || TEXT_CALL.test(tag.code));
      return {
        start: tag.start,
        elements:
          rendersElsewhere(tag.code) || !(text || readDataOption(tag.code, tag.codeStart).found),
        attributes: !(string?.literal && /^[a-z\s-]*$/i.test(string.value)),
      };
    });
}

/** The string an expression consists of, a trailing `if` or `unless` aside. */
function onlyString(code: string): StringLiteral | undefined {
  const start = skipTrivia(code, 0);
  if (code[start] !== '"' && code[start] !== "'") return undefined;
  const string = readString(code, start);
  return /^\s*(?:(?:if|unless)\b|$)/.test(code.slice(string.end)) ? string : undefined;
}

/**
 * Whether an expression renders markup from outside the file: it calls `render` or
 * `yield`, at any depth, or draws a Turbo frame that fetches its content (`src:`). A
 * `data:` option says nothing about that markup; to a partial it is one more argument.
 */
function rendersElsewhere(source: string): boolean {
  const code = maskHeredocs(source);
  let frame = false;
  let i = 0;
  while (i < code.length) {
    const char = code[i] as string;
    if (char === "#") {
      i = endOfLine(code, i);
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const string = readString(code, i);
      // Past the text the scanner decodes, a string holds the code it interpolates.
      if (RENDER_CALL.test(code.slice(string.contentEnd, string.end))) return true;
      i = string.end;
      continue;
    }
    const literal = skipLiteral(code, i);
    if (literal >= 0) {
      i = literal;
      continue;
    }
    // Any other character reads as an empty word, one step long.
    const end = identifierEnd(code, i);
    const word = code.slice(i, end);
    // A hash key (`render:`) and a symbol (`:render`) name something and call nothing.
    const name = code[i - 1] === ":" || (code[end] === ":" && code[end + 1] !== ":");
    if (name ? frame && word === "src" : word === "render" || word === "yield") return true;
    if (word === "turbo_frame_tag" || word === "turbo_frame") frame = true;
    i = Math.max(end, i + 1);
  }
  return false;
}

/**
 * Renders one decoded hash entry as the attribute the helper emits. The value
 * range is carried over when the Ruby literal is verbatim, so a machine fix
 * rewrites the string in place; `dynamicValue` states outright what the
 * ERB-overlap test cannot decide here, since every one of these offsets lies
 * inside an ERB tag whether the value is a literal or not. The anchored span
 * stays the Ruby key, which is the only spelling of the attribute the source
 * actually contains.
 */
function toParsedAttr(attr: DataAttribute, index: PositionIndex): ParsedAttr {
  const at = index.at(attr.keyStart);
  return {
    name: attr.name,
    value: attr.value ?? "",
    line: at.line,
    column: at.column,
    sourceLength: attr.keyEnd - attr.keyStart,
    valueStart: attr.valueStart,
    valueEnd: attr.valueEnd,
    dynamicValue: attr.value === null,
  };
}

/** Splits the source into ERB tags, dropping comments (`<%# … %>`). */
function readErbTags(source: string): ErbTag[] {
  const tags: ErbTag[] = [];
  for (const match of source.matchAll(ERB_TAG)) {
    const raw = match[0];
    const start = match.index ?? 0;
    let open = 2;
    let output = false;
    let unescaped = false;
    if (raw[open] === "#") continue;
    if (raw[open] === "=") {
      output = true;
      open++;
      unescaped = raw[open] === "=";
      if (unescaped) open++;
    } else if (raw[open] === "-") {
      open++;
    }
    let close = raw.length - 2; // at "%>"
    if (raw[close - 1] === "-") close--;
    tags.push({
      start,
      end: start + raw.length,
      output,
      raw: unescaped,
      code: raw.slice(open, close),
      codeStart: start + open,
    });
  }
  return tags;
}

/**
 * Pairs every block-opening token with the tag holding the `end` that closes it.
 *
 * @returns Offsets just past the closing tag, keyed by the opener's index in
 *   `tags`. An opener the template never closes is absent, which leaves it a
 *   leaf rather than swallowing the rest of the file.
 */
function matchBlocks(tags: readonly ErbTag[]): Map<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];
  for (const [ordinal, tag] of tags.entries()) {
    for (const event of blockEvents(tag.code)) {
      if (event === "open") {
        open.push(ordinal);
        continue;
      }
      const opener = open.pop();
      if (opener !== undefined) ends.set(opener, tag.end);
    }
  }
  return ends;
}

/** Whether a token opens a block or closes one; anything else emits nothing. */
type BlockEvent = "open" | "close";

/** Keywords that open a block wherever they appear. */
const BLOCK_OPENERS = new Set(["case", "begin", "def", "class", "module", "for"]);
/** Keywords that open a block in statement position and modify a value elsewhere. */
const BLOCK_MODIFIERS = new Set(["if", "unless", "while", "until"]);
/** Keywords that continue an open block rather than opening or closing one. */
const BLOCK_CONTINUERS = new Set(["elsif", "else", "when", "in", "then", "rescue", "ensure"]);

/**
 * The block-opening and block-closing tokens one ERB tag contributes, in source
 * order.
 *
 * Reading the tag as a whole — "does it end in `do`?" — is wrong in both
 * directions: a block that opens and closes inside one tag (`<% if a; b; end %>`)
 * would take the `<% end %>` meant for the helper around it, and a `do` that is
 * really a symbol (`mode: :do`) or is followed by a comment would gain or lose a
 * container. Counting tokens instead, with strings, symbols, comments and every
 * literal form stepped over, is what makes the pairing hold.
 */
function blockEvents(source: string): BlockEvent[] {
  const code = maskHeredocs(source);
  const events: BlockEvent[] = [];
  /** The previous significant token: `"value"` when a modifier can follow it. */
  let previous = "";
  /** Whether a `while`/`until`/`for` header is open, making its `do` syntax. */
  let loopHeader = false;
  let i = 0;

  while (i < code.length) {
    const char = code[i] as string;

    if (char === "\n" || char === ";") {
      previous = char;
      loopHeader = false;
      i++;
      continue;
    }
    if (SPACE.has(char)) {
      i++;
      continue;
    }
    if (char === "#") {
      i = endOfLine(code, i);
      previous = "\n";
      loopHeader = false;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      i = readString(code, i).end;
      previous = "value";
      continue;
    }
    // A symbol names a value, never a block: `mode: :do` opens nothing.
    if (char === ":" && IDENT_START.test(code[i + 1] ?? "")) {
      i = identifierEnd(code, i + 1);
      previous = "value";
      continue;
    }
    const literal = skipLiteral(code, i);
    if (literal >= 0) {
      i = literal;
      previous = "value";
      continue;
    }
    if (char === "{") {
      events.push("open");
      previous = "{";
      i++;
      continue;
    }
    if (char === "}") {
      events.push("close");
      previous = "value";
      i++;
      continue;
    }
    if (char === ")" || char === "]") {
      previous = "value";
      i++;
      continue;
    }
    if (!IDENT_START.test(char)) {
      previous = char;
      i++;
      continue;
    }

    const end = identifierEnd(code, i);
    const word = code.slice(i, end);
    // A hash key (`do:`) and a method name (`.end`) wear a keyword's spelling
    // without its meaning.
    const keyword = !(code[end] === ":" && code[end + 1] !== ":") && code[i - 1] !== ".";
    i = end;

    if (keyword && word === "end") {
      events.push("close");
      previous = "value";
    } else if (keyword && word === "do") {
      if (loopHeader) loopHeader = false;
      else events.push("open");
      previous = "do";
    } else if (keyword && BLOCK_OPENERS.has(word)) {
      events.push("open");
      loopHeader = word === "for";
      previous = word;
    } else if (keyword && BLOCK_MODIFIERS.has(word)) {
      // In statement position the keyword opens a block the template must
      // close; after a value it merely qualifies it and closes nothing.
      if (previous !== "value") {
        events.push("open");
        loopHeader = word !== "if" && word !== "unless";
      }
      previous = word;
    } else if (keyword && BLOCK_CONTINUERS.has(word)) {
      previous = word;
    } else {
      previous = "value";
    }
  }
  return events;
}

/** Offset just past the identifier starting at `start`. */
function identifierEnd(code: string, start: number): number {
  let end = start;
  while (end < code.length && IDENT_CHAR.test(code[end] as string)) end++;
  return end;
}
