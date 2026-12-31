import { checkSource, didYouMean } from "../check";
import { buildInspectionReport, sortedControllerEntries } from "../cli";
import type { ExamplesIndex } from "../examples";
import type { CheckReport, ControllerManifest, Manifest, ManifestSource } from "../types";
import { DIAGNOSTIC_CODES, NOT_EVALUATED } from "../types";

/*
 * Tool definitions and pure handlers for the `stimeo mcp` server.
 *
 * Each MCP tool wraps an existing pure engine function (`checkSource`,
 * `buildInspectionReport`, manifest lookups) so the server, the CLI, and the
 * editor integration reach the same verdict from one engine. Each handler takes
 * `args` plus the slice of `ToolContext` it needs (the manifest, the
 * example index, or both) and returns a plain JSON-serializable object; the
 * handlers perform no I/O, so they are unit-tested directly without a
 * protocol round-trip.
 *
 * All tools are read-only: `stimeo_check` inspects a source string passed by
 * the client (no filesystem traversal), the others only read the bundled
 * manifest and example index.
 */

/** Names of the tools exposed by the MCP server. */
export type ToolName = "stimeo_check" | "stimeo_catalog" | "stimeo_controller" | "stimeo_example";

/**
 * Everything the tool dispatcher needs: the reflected manifest plus the
 * bundled example index (both generated at build time next to the CLI).
 */
export interface ToolContext {
  readonly manifest: Manifest;
  readonly manifestSource?: ManifestSource;
  readonly examples: ExamplesIndex;
}

/** Minimal JSON Schema subset used to describe tool inputs in `tools/list`. */
export interface ToolInputSchema {
  readonly type: "object";
  readonly properties: Readonly<
    Record<string, { readonly type: string; readonly description: string }>
  >;
  readonly required?: readonly string[];
  readonly additionalProperties: boolean;
}

/**
 * MCP tool annotations (protocol 2025-03-26+): machine-readable behavior hints.
 * Every tool here is read-only and closed-world (it only consults the bundled
 * manifest and the strings the client sends), so clients can skip destructive-
 * action confirmation UX.
 */
export interface ToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly openWorldHint: boolean;
}

/**
 * JSON Schema for a tool result (`outputSchema` in `tools/list`). Typed as a
 * plain JSON object rather than a full JSON Schema model: the schemas below
 * are hand-written literals, and their conformance to what the handlers
 * actually return is locked by tests rather than by the type.
 */
export type ToolOutputSchema = Readonly<Record<string, unknown>>;

/** One entry of the `tools/list` response. */
export interface ToolDescriptor {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  readonly annotations: ToolAnnotations;
  readonly inputSchema: ToolInputSchema;
  readonly outputSchema: ToolOutputSchema;
}

/** Shared annotations: every tool is read-only over bundled data. */
const READ_ONLY_ANNOTATIONS: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };

/** JSON Schema fragment for a `readonly string[]` field. */
const STRING_ARRAY = { type: "array", items: { type: "string" } } as const;

/** JSON Schema for one diagnostic inside a {@link CheckReport}. */
const DIAGNOSTIC_SCHEMA = {
  type: "object",
  properties: {
    code: { type: "string", enum: DIAGNOSTIC_CODES },
    severity: { type: "string", enum: ["error", "warning"] },
    message: { type: "string" },
    line: { type: "integer", description: "1-based line where the problem was detected." },
    column: { type: "integer", description: "1-based column where the problem was detected." },
    suggestion: { type: "string", description: "Human-readable fix suggestion, when available." },
  },
  required: ["code", "severity", "message", "line", "column"],
} as const;

/** JSON Schema for the `stimeo_check` result (mirrors {@link CheckReport}). */
const CHECK_REPORT_SCHEMA: ToolOutputSchema = {
  type: "object",
  description: "Aggregated check result; same shape as `stimeo check --json`.",
  properties: {
    ok: { type: "boolean", description: "True when no error-severity diagnostics were found." },
    checkedFiles: { type: "integer" },
    errorCount: { type: "integer" },
    warningCount: { type: "integer" },
    inspection: {
      type: "object",
      properties: {
        manifest: {
          type: "object",
          properties: {
            packageVersion: { type: "string" },
            schemaVersion: { type: "integer" },
            source: { type: "string", enum: ["package-bundled", "provided"] },
          },
          required: ["packageVersion", "schemaVersion", "source"],
        },
        scope: {
          type: "object",
          properties: {
            kind: { type: "string", const: "snippet" },
            sources: {
              ...STRING_ARRAY,
              description: "Display label for the supplied string; no file was read.",
            },
            announcerCheck: { type: "string", const: "not-run" },
          },
          required: ["kind", "sources", "announcerCheck"],
        },
        notEvaluated: {
          type: "array",
          items: { type: "string", enum: NOT_EVALUATED },
          description: "Outside this static check, even when there are no diagnostics.",
        },
      },
      required: ["manifest", "scope", "notEvaluated"],
    },
    files: {
      type: "array",
      description: "Only files that produced at least one diagnostic.",
      items: {
        type: "object",
        properties: {
          file: { type: "string" },
          diagnostics: { type: "array", items: DIAGNOSTIC_SCHEMA },
        },
        required: ["file", "diagnostics"],
      },
    },
  },
  required: ["ok", "checkedFiles", "errorCount", "warningCount", "files", "inspection"],
};

/** JSON Schema for the `stimeo_catalog` result (mirrors {@link CatalogResult}). */
const CATALOG_RESULT_SCHEMA: ToolOutputSchema = {
  type: "object",
  properties: {
    schemaVersion: { type: "integer" },
    packageVersion: { type: "string" },
    controllerCount: { type: "integer" },
    controllers: {
      type: "object",
      description: 'Keyed by controller identifier, e.g. "stimeo--menu".',
      additionalProperties: {
        type: "object",
        properties: {
          targets: STRING_ARRAY,
          values: STRING_ARRAY,
          actions: STRING_ARRAY,
          events: STRING_ARRAY,
        },
        required: ["targets", "values", "actions", "events"],
      },
    },
  },
  required: ["schemaVersion", "packageVersion", "controllerCount", "controllers"],
};

/** JSON Schema for the `stimeo_example` result (mirrors {@link ExampleResult}). */
const EXAMPLE_RESULT_SCHEMA: ToolOutputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: 'Controller identifier, e.g. "stimeo--menu".' },
    file: {
      type: "string",
      description:
        "Repo-relative path the example was read from, e.g. examples/menu/_demo.html.erb.",
    },
    source: { type: "string", description: "The HTML/ERB example source." },
    guidance: { type: "string", description: "How to consume the example correctly." },
  },
  required: ["id", "file", "source", "guidance"],
};

/** JSON Schema fragment for a controller Value condition. */
const VALUE_CONDITION_SCHEMA = {
  type: "object",
  description: "Own-value condition arming a rule; absent means unconditional.",
  properties: {
    value: { type: "string" },
    type: { type: "string", enum: ["boolean", "string"] },
    equals: STRING_ARRAY,
    default: { type: "string" },
  },
  required: ["value", "type", "equals", "default"],
} as const;

/** JSON Schema fragment for a content condition (how many targets an element holds). */
const CONTENT_CONDITION_SCHEMA = {
  type: "object",
  description:
    "Condition on the element's own contents arming the rule; absent means it does not " +
    "depend on them. Evaluated per element, unlike the scope-level `when`.",
  properties: {
    target: { type: "string", description: "Target counted inside the element." },
    min: { type: "integer", description: "Arms the rule when the count is at least this." },
    max: { type: "integer", description: "Arms the rule when the count is at most this." },
  },
  required: ["target"],
} as const;

/** JSON Schema fragment for an element condition (the element's own tag). */
const ELEMENT_CONDITION_SCHEMA = {
  type: "object",
  description:
    "Tags the rule is disarmed on because they name the role natively (a <table>'s " +
    "<caption>, a <fieldset>'s <legend>, an <input>'s <label for>); absent means the " +
    "rule applies to every spelling.",
  properties: {
    exceptTags: {
      type: "array",
      items: { type: "string" },
      description: "Lowercase tag names whose native naming path disarms the rule.",
    },
  },
  required: ["exceptTags"],
} as const;

/** JSON Schema fragment for a file-level condition (how many carry a role). */
const DOCUMENT_CONDITION_SCHEMA = {
  type: "object",
  description:
    "Condition on the whole file: how many elements in it carry a role. Backs ARIA's " +
    "conditional name levels (a toolbar's name becomes required on the second toolbar). " +
    "Counts per file, which under-approximates a page built from partials.",
  properties: {
    role: { type: "string", description: "Role counted across the file." },
    atLeast: { type: "integer", description: "Holds at this many or more." },
    focusable: {
      type: "boolean",
      description:
        "Counts only Tab-reachable carriers of the role; absent counts all. ARIA qualifies " +
        "a separator's condition by focusability (a decorative hr cannot be landed on) but " +
        "a toolbar's not at all.",
    },
  },
  required: ["role", "atLeast"],
} as const;

/** JSON Schema for the `stimeo_controller` result (mirrors {@link ControllerContract}). */
const CONTROLLER_CONTRACT_SCHEMA: ToolOutputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: 'Controller identifier, e.g. "stimeo--tabs".' },
    targets: STRING_ARRAY,
    values: STRING_ARRAY,
    valueConstraints: {
      type: "array",
      description: "Statically checkable semantic bounds on authored Stimulus Values.",
      items: {
        type: "object",
        properties: {
          value: { type: "string", description: "Camel-case declared Value name." },
          type: { type: "string", enum: ["number", "string"] },
          finite: { type: "boolean" },
          greaterThan: { type: "number" },
          integer: { type: "boolean" },
          allowedValues: {
            ...STRING_ARRAY,
            description: "Accepted literals for a String Value constraint.",
          },
          suggestion: { type: "string" },
        },
        required: ["value", "type", "suggestion"],
      },
    },
    valueSyntaxConstraints: {
      type: "array",
      description:
        "Grammar contracts on String Values whose accepted set cannot be enumerated. " +
        "Its own field so an engine that predates it skips these instead of reading " +
        "them through allowedValues.",
      items: {
        type: "object",
        properties: {
          value: { type: "string", description: "Camel-case declared Value name." },
          type: { type: "string", enum: ["string"] },
          syntax: {
            type: "string",
            enum: ["regexp", "json-object"],
            description: "Grammar the whole literal must satisfy.",
          },
          entries: {
            type: "string",
            enum: ["regexp"],
            description: "For a json-object syntax, the grammar every property value must satisfy.",
          },
          suggestion: { type: "string" },
        },
        required: ["value", "type", "syntax", "suggestion"],
      },
    },
    valueRelations: {
      type: "array",
      description: "Statically checkable relationships between authored Stimulus Values.",
      items: {
        type: "object",
        properties: {
          left: { type: "string", description: "Camel-case left Value name." },
          operator: { type: "string", enum: ["less-than-or-equal"] },
          right: { type: "string", description: "Camel-case right Value name." },
          leftDefault: { type: "number" },
          rightDefault: { type: "number" },
          suggestion: { type: "string" },
        },
        required: ["left", "operator", "right", "leftDefault", "rightDefault", "suggestion"],
      },
    },
    actions: STRING_ARRAY,
    events: STRING_ARRAY,
    requiredTargets: {
      ...STRING_ARRAY,
      description: "Targets that must be present at least once inside the controller scope.",
    },
    actionParams: {
      type: "array",
      description:
        "What each action reads out of `event.params`. Stimulus builds them from " +
        "`data-<identifier>-<param>-param` on the element carrying the `data-action`; " +
        "a missing or misspelled one leaves the action bound and doing nothing.",
      items: {
        type: "object",
        properties: {
          action: { type: "string", description: "The action method the param belongs to." },
          param: { type: "string", description: "The param name, as `event.params` reads it." },
          required: {
            type: "boolean",
            description: "True when the action can reach the value no other way.",
          },
          allowedValues: {
            ...STRING_ARRAY,
            description: "The literal values the reader accepts, when it accepts a fixed set.",
          },
          integer: {
            type: "boolean",
            description: "True when the reader takes a whole number and returns on anything else.",
          },
          suggestion: { type: "string" },
        },
        required: ["action", "param", "suggestion"],
      },
    },
    conditionalTargets: {
      type: "array",
      description:
        "Targets that become required only once another optional target appears — an " +
        "opt-in feature that is incomplete without its whole set. Omitting one half " +
        "passes every other check and silently does nothing.",
      items: {
        type: "object",
        properties: {
          whenPresent: { type: "string", description: "The optional target that turns it on." },
          require: { ...STRING_ARRAY, description: "Targets required once it appears." },
          requireSameTargetHost: {
            type: "string",
            description:
              "Target name of the element each required entry must share with `whenPresent`. " +
              "A pair resolved per host — halves split across two of them leave both incomplete.",
          },
          suggestion: { type: "string" },
        },
        required: ["whenPresent", "require", "suggestion"],
      },
    },
    templateRoots: {
      type: "array",
      description:
        "`<template>` targets whose content must be exactly one element — the row the " +
        "controller clones. A row is cloned on its own, so a wrapper around it, or a " +
        "second element beside it, is never rendered and the widget adds nothing.",
      items: {
        type: "object",
        properties: {
          template: { type: "string", description: "Target name of the `<template>`." },
          rootTarget: {
            type: "string",
            description: "Target its one element must carry, where the row is a declared part.",
          },
          suggestion: { type: "string" },
        },
        required: ["template", "suggestion"],
      },
    },
    requiredActions: {
      type: "array",
      description:
        "Action bindings required on a particular element in one configured Value state.",
      items: {
        type: "object",
        properties: {
          target: { type: "string", description: 'Target name; "" means the scope element.' },
          action: { type: "string", description: "Public action method that must be wired." },
          eventTypes: {
            ...STRING_ARRAY,
            description: "Event types that make the binding usable for this contract.",
          },
          when: VALUE_CONDITION_SCHEMA,
          suggestion: { type: "string" },
        },
        required: ["target", "action", "eventTypes", "suggestion"],
      },
    },
    actionCompletion: {
      type: "array",
      description:
        "States an action opens that the consumer's own wiring has to close. Wiring the " +
        "opening action without any closing one leaves the controller busy for good, and " +
        "nothing else in the markup reveals it.",
      items: {
        type: "object",
        properties: {
          opens: { type: "string", description: "Action that opens the state." },
          whenTriggeredBy: {
            ...STRING_ARRAY,
            description: "Event types for that action the controller cannot complete itself.",
          },
          closedBy: { ...STRING_ARRAY, description: "Any one of these closes it again." },
          escapeValue: {
            type: "string",
            description: "Value whose non-zero number supplies an automatic exit instead.",
          },
          suggestion: { type: "string" },
        },
        required: ["opens", "whenTriggeredBy", "closedBy", "suggestion"],
      },
    },
    expectedActions: {
      type: "array",
      description:
        "Actions some element of the scope has to run, whichever element and event that is. " +
        "The controller offers no other way to reach them, so leaving one unwired draws an " +
        "unwired-action warning.",
      items: {
        type: "object",
        properties: {
          action: { type: "string", description: "Action method that has to be wired." },
          reveals: {
            type: "string",
            description: "Target the action reveals; a control inside it cannot run the action.",
          },
          whenButtonIn: {
            type: "array",
            items: { type: "string" },
            description: "The rule applies only where one of these targets holds a button.",
          },
          suggestion: { type: "string" },
        },
        required: ["action", "suggestion"],
      },
    },
    a11y: {
      type: "array",
      description: "Author-supplied ARIA the controller relies on but never sets itself.",
      items: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: 'Target name; "" means the data-controller element itself.',
          },
          attrs: { ...STRING_ARRAY, description: "At least one of these must be present." },
          values: { ...STRING_ARRAY, description: "Allowed values; absent = any value." },
          or: {
            type: "array",
            description: "Alternative attribute groups; satisfying any group satisfies the rule.",
            items: {
              type: "object",
              properties: { attrs: STRING_ARRAY, values: STRING_ARRAY },
              required: ["attrs"],
            },
          },
          when: VALUE_CONDITION_SCHEMA,
          whenContains: CONTENT_CONDITION_SCHEMA,
          whenElement: ELEMENT_CONDITION_SCHEMA,
          whenDocument: DOCUMENT_CONDITION_SCHEMA,
          severity: {
            type: "string",
            enum: ["error", "warning"],
            description:
              'Level of an unmet requirement; absent means "error". ARIA recommends some ' +
              "names rather than requiring them, and those report as warnings.",
          },
          escalateWhen: DOCUMENT_CONDITION_SCHEMA,
          suggestion: { type: "string" },
        },
        required: ["target", "attrs", "suggestion"],
      },
    },
    keyboard: {
      type: "array",
      description: "Targets whose keyboard focusability the author must provide.",
      items: {
        type: "object",
        properties: {
          target: { type: "string" },
          reach: {
            type: "string",
            enum: ["tab", "focus"],
            description: 'How focus arrives; defaults to "tab" (steady Tab stop).',
          },
          suggestion: { type: "string" },
        },
        required: ["target", "suggestion"],
      },
    },
    hosts: {
      type: "array",
      description:
        "Scope or target host-element contracts that prevent the controller from competing " +
        "with an incompatible native interaction.",
      items: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: 'Target name; "" means the data-controller element itself.',
          },
          mode: {
            type: "string",
            enum: ["non-interactive", "non-interactive-or-button"],
            description: "Supported static host family.",
          },
          buttonTypes: {
            ...STRING_ARRAY,
            description: "Literal button types admitted by non-interactive-or-button.",
          },
          inputTypes: {
            ...STRING_ARRAY,
            description:
              "Literal input types admitted in either mode (a native control the controller composes with).",
          },
          suggestion: { type: "string" },
        },
        required: ["target", "mode", "suggestion"],
      },
    },
    managedAria: {
      type: "array",
      description: "ARIA the controller recomputes at runtime; authoring it is a warning.",
      items: {
        type: "object",
        properties: {
          target: { type: "string" },
          attrs: STRING_ARRAY,
          suggestion: { type: "string" },
        },
        required: ["target", "attrs", "suggestion"],
      },
    },
    compositions: {
      type: "array",
      description:
        "Cross-controller value alignments: when the companion controller is co-located on " +
        "the named target, its value (authored or default) must be one of the allowed set.",
      items: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: 'Host target hosting the companion; "" means the data-controller element.',
          },
          fallbackToScope: {
            type: "boolean",
            description: "Check the scope element when the target is absent.",
          },
          coController: { type: "string", description: "Companion controller identifier." },
          when: VALUE_CONDITION_SCHEMA,
          require: {
            type: "object",
            description: "Companion-value requirement (first allowed value is canonical).",
            properties: {
              value: { type: "string" },
              oneOf: STRING_ARRAY,
              default: { type: "string" },
            },
            required: ["value", "oneOf", "default"],
          },
          suggestion: { type: "string" },
        },
        required: ["target", "coController", "require", "suggestion"],
      },
    },
    eventConflicts: {
      type: "array",
      description:
        "Events of this controller that must not run the listed actions of another one while " +
        "its values are set as described. Such wiring draws a composition-mismatch warning.",
      items: {
        type: "object",
        properties: {
          event: { type: "string", description: "Event name, without the identifier." },
          runs: {
            type: "object",
            additionalProperties: STRING_ARRAY,
            description: "Actions the event must not run, by receiving controller.",
          },
          when: VALUE_CONDITION_SCHEMA,
          whenListed: {
            type: "object",
            description:
              "JSON string-list value that names one of anyOf; a list that is absent or " +
              "malformed counts as naming one.",
            properties: { value: { type: "string" }, anyOf: STRING_ARRAY },
            required: ["value", "anyOf"],
          },
          exceptInside: {
            ...STRING_ARRAY,
            description: "Targets of this controller inside which a receiver is no conflict.",
          },
          suggestion: { type: "string" },
        },
        required: ["event", "runs", "when", "whenListed", "exceptInside", "suggestion"],
      },
    },
    companions: {
      type: "array",
      description:
        "Controllers the named target must ALSO declare. Unlike compositions (which only " +
        "check an already co-located companion), these report the companion being missing.",
      items: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: 'Target that must declare it; "" means the data-controller element.',
          },
          controller: { type: "string", description: "Required companion identifier." },
          suggestion: { type: "string" },
        },
        required: ["target", "controller", "suggestion"],
      },
    },
    targetDeclarations: {
      type: "array",
      description:
        "Reverse direction: elements in scope carrying the attribute must be declared as the " +
        "named target, or the controller never manages them.",
      items: {
        type: "object",
        properties: {
          attr: { type: "string", description: 'Marking attribute, e.g. "role".' },
          values: { ...STRING_ARRAY, description: "Marking values; absent = any value." },
          target: {
            type: "string",
            description: "Target the matched element must be declared as.",
          },
          suggestion: { type: "string" },
        },
        required: ["attr", "target", "suggestion"],
      },
    },
    cardinality: {
      type: "array",
      description:
        "Set-level count bounds: how many of the named target may or must exist per scope or " +
        "per container target, optionally narrowed to elements carrying an attribute.",
      items: {
        type: "object",
        properties: {
          within: {
            type: "string",
            description: 'Container target bounding the count; "" means the whole scope.',
          },
          target: { type: "string", description: "Target name being counted." },
          attr: { type: "string", description: "Count only elements carrying this attribute." },
          values: { ...STRING_ARRAY, description: "Restrict the attribute to these values." },
          min: { type: "integer", description: "Smallest permitted count (inclusive)." },
          max: { type: "integer", description: "Largest permitted count (inclusive)." },
          severity: { type: "string", enum: ["error", "warning"] },
          excludeTemplateContents: {
            type: "boolean",
            description: "Exclude targets and containers across template contents from the scope.",
          },
          when: VALUE_CONDITION_SCHEMA,
          suggestion: { type: "string" },
        },
        required: ["within", "target", "suggestion"],
      },
    },
    forbiddenAria: {
      type: "array",
      description:
        "Rules that warn when authored ARIA may be stale. A menu with items can keep " +
        'aria-busy="true" while more items are loading. The application decides when to clear it.',
      items: {
        type: "object",
        properties: {
          target: { type: "string" },
          attrs: STRING_ARRAY,
          values: { ...STRING_ARRAY, description: "Forbidden values; absent = any value." },
          whenContains: CONTENT_CONDITION_SCHEMA,
          suggestion: { type: "string" },
        },
        required: ["target", "attrs", "suggestion"],
      },
    },
  },
  required: [
    "id",
    "targets",
    "values",
    "valueConstraints",
    "valueRelations",
    "actionParams",
    "actions",
    "events",
    "requiredTargets",
    "conditionalTargets",
    "templateRoots",
    "requiredActions",
    "actionCompletion",
    "a11y",
    "keyboard",
    "hosts",
    "managedAria",
    "compositions",
    "companions",
    "targetDeclarations",
    "cardinality",
    "forbiddenAria",
  ],
};

/**
 * Raised when `tools/call` arguments fail validation. The server maps this to
 * a JSON-RPC "Invalid params" (-32602) protocol error, per the MCP spec's
 * distinction between protocol errors and tool execution errors.
 */
export class InvalidToolArgsError extends Error {}

/**
 * Raised when a tool runs but cannot produce a result (e.g. unknown controller
 * id). The server maps this to a tool result with `isError: true`, so the
 * calling model sees the message and can self-correct.
 */
export class ToolExecutionError extends Error {}

/** Report filename used by `stimeo_check` when the client does not send one. */
export const DEFAULT_CHECK_FILENAME = "source.erb";

/** Catalog view of one controller: the reflected `data-*` API surface only. */
export interface CatalogController {
  readonly targets: readonly string[];
  readonly values: readonly string[];
  readonly actions: readonly string[];
  readonly events: readonly string[];
}

/**
 * Result of `stimeo_catalog`: every controller's API surface, without the
 * per-controller contract rules (those come from `stimeo_controller`), keeping
 * the discovery payload small for model consumption.
 */
export interface CatalogResult {
  readonly schemaVersion: number;
  readonly packageVersion: string;
  readonly controllerCount: number;
  readonly controllers: Readonly<Record<string, CatalogController>>;
}

/** Result of `stimeo_controller`: the full manifest entry plus its id. */
export interface ControllerContract extends ControllerManifest {
  readonly id: string;
}

/** Result of `stimeo_example`: one controller's verified example markup. */
export interface ExampleResult {
  readonly id: string;
  /** Repo-relative path the example was read from. */
  readonly file: string;
  /** The HTML/ERB source. */
  readonly source: string;
  /** How to consume the example correctly ({@link EXAMPLE_GUIDANCE}). */
  readonly guidance: string;
}

/**
 * Consumption note attached to every `stimeo_example` result. The examples are
 * headless demos: the `stimeo--*` data attributes are the contract; class
 * attributes are demo styling placeholders the consumer must replace.
 */
export const EXAMPLE_GUIDANCE =
  "Verified example from the library's own demo markup (it passes stimeo_check against the " +
  "bundled manifest). Behavior and accessibility come from the data-* attributes and any " +
  "role/aria-* attributes shown; keep those intact. class attributes are demo styling " +
  "placeholders — the library ships no CSS, so replace them with your own classes. ERB " +
  "helpers/comments illustrate Rails usage and can be adapted.";

/**
 * Tool descriptors advertised via `tools/list`.
 *
 * Each description includes "Rails", "Stimulus", "accessible", and "component"
 * so a client can find an individual tool by any of these terms. The
 * `stimeo_catalog` description also lists representative component names so
 * a search for a specific widget can lead to the catalog.
 */
export const TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [
  {
    name: "stimeo_check",
    title: "Check Stimeo UI markup",
    description:
      "Statically check HTML or ERB source that uses Stimeo UI (stimeo--*) controllers — " +
      "the headless, accessible Stimulus UI component library for Rails. " +
      "Returns a CheckReport with diagnostics — unknown controllers/targets/values/action " +
      "methods, missing required targets, actions nothing wires, missing or invalid " +
      "author-supplied ARIA, " +
      "keyboard-focusability prerequisites, incompatible interactive hosts, and misaligned " +
      "cross-controller composition values — each with a fix suggestion when available. " +
      "Call this to validate any Rails view, ERB template, or HTML you write or edit with " +
      "these components. ok=true means zero static errors; inspect remaining warnings, the manifest, and scope. Use the CLI with layouts for the run-wide announcer hint.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: "The HTML or ERB source to check.",
        },
        filename: {
          type: "string",
          description:
            'Optional filename reported in diagnostics (e.g. "app/views/users/show.html.erb").',
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
    outputSchema: CHECK_REPORT_SCHEMA,
  },
  {
    name: "stimeo_catalog",
    title: "List Stimeo UI controllers",
    description:
      "List every Stimeo UI controller with its targets, values, actions, and events. " +
      "Stimeo UI is a headless, accessible (WAI-ARIA APG) Stimulus UI component library " +
      "for Rails: dialog/modal, drawer, dropdown menu, tabs, accordion, combobox, " +
      "listbox, tooltip, popover, toast, carousel, data grid, date picker, tree view, and " +
      "many more. " +
      "Start here to find which stimeo--* controller implements a requested component and " +
      "the data-* API it accepts before writing markup.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    outputSchema: CATALOG_RESULT_SCHEMA,
  },
  {
    name: "stimeo_controller",
    title: "Get one controller's usage contract",
    description:
      "Fetch the full usage contract of one Stimeo UI controller by identifier " +
      '(e.g. "stimeo--tabs"): targets, values, actions, events, required targets, and the ' +
      "accessibility contract — author-supplied ARIA requirements, keyboard-focusability " +
      "prerequisites, supported host-element shapes, the ARIA attributes the controller " +
      "manages at runtime (which the author must NOT hardcode), and cross-controller " +
      "composition value alignments. " +
      "Use it after stimeo_catalog to write correct, accessible Rails ERB or HTML markup " +
      "for that Stimulus component.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: 'Controller identifier, e.g. "stimeo--tabs".',
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    outputSchema: CONTROLLER_CONTRACT_SCHEMA,
  },
  {
    name: "stimeo_example",
    title: "Get one controller's verified example markup",
    description:
      "Fetch verified example markup for one Stimeo UI controller by identifier " +
      '(e.g. "stimeo--menu"). The example is the library\'s own verified demo markup — it passes ' +
      "stimeo_check against the bundled manifest, so use it as the reference for correct " +
      "structure, required targets, and author-supplied ARIA. class attributes in it are " +
      "demo styling placeholders to replace; the stimeo--* data attributes and role/aria-* " +
      "attributes are the contract to keep. " +
      "Copy it as the starting point when adding that accessible Stimulus component to a " +
      "Rails ERB view.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: 'Controller identifier, e.g. "stimeo--menu".',
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    outputSchema: EXAMPLE_RESULT_SCHEMA,
  },
];

/**
 * Narrows unknown `tools/call` arguments to a record, treating absence as
 * empty. Unknown keys are rejected so behavior matches the advertised
 * `additionalProperties: false` in every tool's input schema.
 */
function asArgsRecord(args: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new InvalidToolArgsError("Tool arguments must be an object.");
  }
  const record = args as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new InvalidToolArgsError(`Unknown argument "${key}".`);
    }
  }
  return record;
}

/** Reads a required string property from tool arguments. */
function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new InvalidToolArgsError(`Argument "${key}" is required and must be a string.`);
  }
  return value;
}

/** Reads an optional string property from tool arguments. */
function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new InvalidToolArgsError(`Argument "${key}" must be a string when given.`);
  }
  return value;
}

/**
 * `stimeo_check`: runs the engine on one in-memory source and aggregates the
 * diagnostics into a {@link CheckReport}, exactly like `stimeo check --json`
 * does for files on disk.
 */
export function runCheckTool(
  manifest: Manifest,
  args: unknown,
  manifestSource: ManifestSource = "provided",
): CheckReport {
  const record = asArgsRecord(args, ["source", "filename"]);
  const source = requireString(record, "source");
  const filename = optionalString(record, "filename") ?? DEFAULT_CHECK_FILENAME;
  return buildInspectionReport(
    [{ file: filename, diagnostics: checkSource(source, manifest) }],
    manifest,
    manifestSource,
    "snippet",
  );
}

/** `stimeo_catalog`: the API surface of every controller, sorted by identifier. */
export function runCatalogTool(manifest: Manifest): CatalogResult {
  // Null-prototype dictionary: manifest keys come from parsed JSON, and
  // assigning a hostile "__proto__" key onto a plain object would silently
  // rewrite the dictionary's prototype instead of storing the entry.
  const controllers: Record<string, CatalogController> = Object.create(null);
  for (const [id, controller] of sortedControllerEntries(manifest)) {
    controllers[id] = {
      targets: controller.targets,
      values: controller.values,
      actions: controller.actions,
      events: controller.events,
    };
  }
  return {
    schemaVersion: manifest.schemaVersion,
    packageVersion: manifest.packageVersion,
    controllerCount: Object.keys(controllers).length,
    controllers,
  };
}

/**
 * Prototype-safe dictionary lookup. The manifest and example dictionaries are
 * parsed JSON, so bare bracket access would resolve prototype keys
 * ("constructor", "toString", "__proto__", …) to inherited members and fake a
 * successful lookup for a nonexistent id — a hostile key must read as absent.
 */
export function getOwn<T>(dict: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(dict, key) ? dict[key] : undefined;
}

/**
 * `stimeo_controller`: one controller's full contract (a11y and keyboard
 * requirements included). Unknown ids produce a tool execution error with a
 * "did you mean" hint so the calling model can self-correct.
 */
export function runControllerTool(manifest: Manifest, args: unknown): ControllerContract {
  const record = asArgsRecord(args, ["id"]);
  const id = requireString(record, "id");
  const controller = getOwn(manifest.controllers, id);
  if (!controller) {
    const hint = didYouMean(id, Object.keys(manifest.controllers));
    throw new ToolExecutionError(
      `Unknown controller "${id}".${hint ? ` ${hint}` : ""} Use stimeo_catalog to list available controllers.`,
    );
  }
  return { id, ...controller };
}

/**
 * `stimeo_example`: one controller's verified example markup, straight from
 * the bundled example index. Unknown ids produce a tool execution error with a
 * "did you mean" hint so the calling model can self-correct.
 */
export function runExampleTool(examples: ExamplesIndex, args: unknown): ExampleResult {
  const record = asArgsRecord(args, ["id"]);
  const id = requireString(record, "id");
  const entry = getOwn(examples.examples, id);
  if (!entry) {
    const hint = didYouMean(id, Object.keys(examples.examples));
    throw new ToolExecutionError(
      `No example for controller "${id}".${hint ? ` ${hint}` : ""} Use stimeo_catalog to list available controllers.`,
    );
  }
  return { id, file: entry.file, source: entry.source, guidance: EXAMPLE_GUIDANCE };
}

/**
 * Dispatches one `tools/call` invocation to its handler.
 *
 * @throws InvalidToolArgsError for unknown tool names or malformed arguments
 *   (protocol error), {@link ToolExecutionError} for failures inside a tool
 *   (returned as an `isError` tool result).
 */
export function callTool(context: ToolContext, name: string, args: unknown): unknown {
  switch (name) {
    case "stimeo_check":
      return runCheckTool(context.manifest, args, context.manifestSource);
    case "stimeo_catalog":
      asArgsRecord(args, []);
      return runCatalogTool(context.manifest);
    case "stimeo_controller":
      return runControllerTool(context.manifest, args);
    case "stimeo_example":
      return runExampleTool(context.examples, args);
    default:
      throw new InvalidToolArgsError(`Unknown tool "${name}".`);
  }
}
