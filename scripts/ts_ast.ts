/**
 * TypeScript syntax support for build tools. The compiler reads each input from
 * an isolated, in-memory project without resolving its imports or loading a lib.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { wasmURL } from "@typescript/typescript-wasip1-wasm";
import * as ts from "typescript/ast";
import { API, DiagnosticCategory } from "typescript/sync";
import { instantiateWasmSync, WasmTransport } from "typescript/wasm";

let session: API | undefined;

/** Share one synchronous compiler per process, starting it only when needed. */
export function compiler(): API {
  if (session) return session;
  const cwd = process.cwd();
  if (process.versions.bun) {
    // Bun's child process pipes lack the descriptors required by the native sync client.
    const instance = instantiateWasmSync(new WebAssembly.Module(readFileSync(wasmURL)));
    session = new API({ transport: new WasmTransport({ instance, cwd }) });
  } else {
    session = new API({ cwd });
  }
  return session;
}

export type ClassDeclaration = ts.ClassDeclaration;
export type Expression = ts.Expression;
export type Node = ts.Node;
export type SourceFile = ts.SourceFile;
export type Statement = ts.Statement;
/** One comment's span and kind, as the scanner reports it. */
export type CommentRange = ts.CommentRange;
/** The enum is also a type: a set of kinds is spelled `ReadonlySet<SyntaxKind>`. */
export type SyntaxKind = ts.SyntaxKind;

export const {
  getJSDocTags,
  getLeadingCommentRanges,
  getNameOfDeclaration,
  isArrayBindingPattern,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isAwaitExpression,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isBreakStatement,
  isCallExpression,
  isCaseClause,
  isCatchClause,
  isClassDeclaration,
  isClassLikeDeclaration: isClassLike,
  isComputedPropertyName,
  isConditionalExpression,
  isContinueStatement,
  isDefaultClause,
  isDeleteExpression,
  isDoStatement,
  isElementAccessExpression,
  isEnumDeclaration,
  isExportDeclaration,
  isExpressionStatement,
  isExpressionWithTypeArguments,
  isForInStatement,
  isForOfStatement,
  isForStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isGetAccessorDeclaration,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isImportTypeNode,
  isInterfaceDeclaration,
  isLabeledStatement,
  isLiteralTypeNode,
  isMethodDeclaration,
  isModuleBlock,
  isNewExpression,
  isNonNullExpression,
  isNumericLiteral,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isReturnStatement,
  isSatisfiesExpression,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isSourceFile,
  isStringLiteral,
  isSpreadAssignment,
  isSwitchStatement,
  isThrowStatement,
  isTryStatement,
  isTypeAssertion: isTypeAssertionExpression,
  isTypeLiteralNode,
  isTypeOnlyImportDeclaration,
  isTypeReferenceNode,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVariableStatement,
  isVoidExpression,
  isWhileStatement,
  ScriptTarget,
  SyntaxKind,
} = ts;

/** Syntactic modifiers, excluding decorators. */
export function getModifiers(node: Node) {
  return node.getModifiers();
}

/** Literal strings include backtick-delimited strings without substitutions. */
export function isStringLiteralLike(node: Node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/** Require the diagnostic channel even when there are no syntax errors. */
function requireDiagnostics(fileName: string, diagnostics: unknown): void {
  if (!Array.isArray(diagnostics)) {
    throw new Error(`${fileName}: parser diagnostics are unavailable`);
  }
}

/** The local syntax tree and its diagnostics survive disposal of the compiler snapshot. */
function readSyntax(fileName: string, text: string, target: ts.ScriptTarget) {
  const path = resolve(fileName);
  const snapshot = compiler().createSnapshot({
    fileSystem: { kind: "full", files: { [path]: text } },
    createPrograms: [
      {
        rootFiles: [path],
        compilerOptions: {
          target,
          allowJs: true,
          allowNonTsExtensions: true,
          noLib: true,
          noResolve: true,
          types: [],
        },
      },
    ],
  });
  try {
    const program = snapshot.operation.createdPrograms[0];
    const file = program.getSourceFile(path);
    if (!file) throw new Error(`${fileName}: parser did not return a source file`);
    const diagnostics = program.getSyntacticDiagnostics(path);
    requireDiagnostics(fileName, diagnostics);
    return {
      file,
      languageVersion: program.getCompilerOptions().target,
      errors: diagnostics.filter((d) => d.category === DiagnosticCategory.Error),
    };
  } finally {
    snapshot.dispose();
  }
}

/**
 * Parses TS, TSX or JavaScript and throws on syntax errors. Lines and columns start at one.
 * Columns count JavaScript string code units, so a surrogate pair spans two columns.
 */
export function parseSource(
  fileName: string,
  text: string,
  target: ts.ScriptTarget = ScriptTarget.Latest,
) {
  const { file, errors, languageVersion } = readSyntax(fileName, text, target);
  if (errors.length) {
    throw new Error(
      errors
        .map((d) => {
          const { line, character } = file.getLineAndCharacterOfPosition(d.pos);
          return `${fileName}:${line + 1}:${character + 1} TS${d.code}: ${d.text}`;
        })
        .join("\n"),
    );
  }
  return Object.assign(file, { languageVersion });
}

/** Only syntax diagnostics count when deciding whether a source edit is a valid program. */
export function syntaxErrors(fileName: string, text: string): string[] {
  return readSyntax(fileName, text, ScriptTarget.Latest).errors.map((d) => d.text);
}

/**
 * Applies `visit` to each direct child of `node`.
 *
 * Returning a value from `visit` stops the walk and yields that value, which is
 * how the callers implement "find the first child that…" without a second pass.
 */
export function eachChild<T>(
  node: ts.Node,
  visit: (child: ts.Node) => T | undefined,
): T | undefined {
  return node.forEachChild(visit);
}
