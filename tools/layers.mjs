// The layer rule of docs/target-architecture.md § 3.1, which `npm run verify` and the pre-commit hook check: `shared` imports no other
// workspace and no Node module; `domain` imports only `shared`, not the route, event or schema declaration modules, and only types from
// the route files, so it declares no route or event; no workspace imports core's root entry, which holds only the source-plugin contract
// for plugins in other repositories, and so no Node code; no module (an implementation package) imports the server. A test may import what
// its subject's tests need; production code may not.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix } from 'node:path';
import ts from 'typescript';

/** The modules that declare routes, events and their schemas, which a route or event declaration imports. */
const DECLARATIONS = new Set(['@switchboard/shared/routes/route', '@switchboard/shared/routes/event', '@switchboard/shared/routes/schema']);

/**
 * Each layer's workspace and why an import from its production code is refused, or null when it is allowed; `typeOnly` is true when the
 * import brings in types alone, and `target` is a relative specifier resolved from the repository root, such as `packages/server/src/x.js`.
 */
export const LAYERS = [
  {
    dir: 'packages/shared',
    refuses: (specifier) => ((specifier.startsWith('@switchboard/') && !specifier.startsWith('@switchboard/shared/')) || isBuiltin(specifier) ? 'shared imports no other workspace and no Node module' : null),
  },
  {
    dir: 'packages/domain',
    refuses: (specifier, typeOnly) => {
      if (DECLARATIONS.has(specifier)) return 'domain declares no route or event, so it imports no route, event or schema declaration module';
      if (specifier.startsWith('@switchboard/shared/routes/') && !typeOnly) return 'domain declares no route or event, so it imports only types from a route file';
      return specifier.startsWith('@switchboard/shared/') || specifier.startsWith('@switchboard/domain/') || specifier.startsWith('.') ? null : 'domain imports only shared';
    },
  },
  {
    // Every workspace.
    dir: null,
    refuses: (specifier) => (specifier === '@switchboard/core' ? "core's root entry is the source-plugin contract for other repositories; import core's subpath" : null),
  },
  {
    // The modules, without the folder boundary the layers above have.
    dirs: ['packages/claude', 'packages/codex', 'packages/github', 'packages/zoho'],
    refuses: (specifier, typeOnly, target) =>
      specifier === '@switchboard/server' || specifier.startsWith('@switchboard/server/') || target.startsWith('packages/server/') ? 'a module imports no server code' : null,
  },
];

/** The workspace folders the root manifest's `workspaces` lists, such as `packages/core`. */
function workspaces(root) {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces;
}

const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'test', 'coverage']);

/** The production source files under `dir`, relative to `root` with forward slashes. */
function sourceFiles(root, dir) {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(root, path);
    return SOURCE.test(entry.name) && !/\.test\.[^.]+$/.test(entry.name) ? [path] : [];
  });
}

/** Whether an import or export declaration brings in types alone: `import type`, `export type`, or named imports each marked `type`. */
function typeOnly(node) {
  if (ts.isExportDeclaration(node)) return node.isTypeOnly || (node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((element) => element.isTypeOnly));
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  return clause.name === undefined && clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((element) => element.isTypeOnly);
}

/** Every module `text` names, with whether it brings in types alone: imports, exports from, `import x = require`, import types, dynamic imports and requires. */
export function imports(path, text) {
  const found = [];
  const named = (node, types) => {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) found.push({ specifier: node.text, typeOnly: types });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) named(node.moduleSpecifier, typeOnly(node));
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) named(node.moduleReference.expression, node.isTypeOnly);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) named(node.argument.literal, true);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) named(node.arguments[0], false);
    ts.forEachChild(node, visit);
  };

  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

/** Every module `text` names. */
export function specifiers(path, text) {
  return imports(path, text).map(({ specifier }) => specifier);
}

/** Each import that breaks a layer's rule, as `<file> imports <specifier>: <reason>`; a relative import that leaves its workspace counts too. */
export function checkLayers(root, layers = LAYERS) {
  const failures = [];

  for (const { dir, dirs, refuses } of layers) {
    for (const folder of dirs ?? (dir === null ? workspaces(root) : [dir])) {
      for (const file of sourceFiles(root, `${folder}/src`)) {
        for (const { specifier, typeOnly } of imports(file, readFileSync(join(root, file), 'utf8'))) {
          const target = specifier.startsWith('.') ? posix.join(dirname(file).replace(/\\/g, '/'), specifier) : specifier;
          const outside = typeof dir === 'string' && specifier.startsWith('.') && !target.startsWith(`${dir}/`);
          const reason = outside ? `${dir} imports nothing outside its folder by a relative path` : refuses(specifier, typeOnly, target);

          if (reason !== null) failures.push(`${file} imports ${specifier}: ${reason}`);
        }
      }
    }
  }

  return failures;
}
