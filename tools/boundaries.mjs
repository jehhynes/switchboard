// The boundary rule of docs/architecture.md § Boundaries, which `npm run verify` and the pre-commit hook check. It has no exceptions file:
// each failure is fixed in the code.
//
// - Imports. Each workspace belongs to a layer, and each layer's production code imports only the layers `MAY_IMPORT` gives it. Only a
//   composition root imports a module (an implementation package): apps/server, and the page's and the extension's entry files, which import
//   a module's links entry only. Nothing imports core's root entry, the source-plugin contract for other repositories.
// - Implementation names. Production code under src/ outside the modules and the composition roots does not compare with an implementation's
//   name or flag, declare a union or list of the names, or pass a name as a literal argument. The argument check stays because an
//   implementation's name passed as an argument is code choosing an implementation by name. The rule reads code, not operator-facing strings:
//   a provider's name in copy or a flag's name is not caught.
//
// The layer edges and the names rule bind production code under each workspace's src/. Tests, and a workspace's tooling outside src/ (build
// scripts, configuration, the extension check), are held to the module edge alone: they run in Node and are in no bundle, so the other edges, which
// keep runtime code browser-safe and pure, do not bind them, and they may name the implementations they set up or check; a test assembles its
// subject with real collaborators and recorded fixtures, and `testMayImportModule` gives its exceptions.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { API } from 'typescript/sync';
import * as ts from 'typescript/ast';

/** Each workspace folder's layer; a workspace in the root manifest that is not here fails the rule. */
export const LAYERS = {
  'packages/shared': 'shared',
  'packages/domain': 'domain',
  'packages/core': 'core',
  'packages/holder': 'holder',
  'packages/server': 'server',
  'packages/web': 'web',
  'extensions/chrome': 'extension',
  'extensions/firefox': 'extension',
  'packages/github': 'module',
  'packages/zoho': 'module',
  'packages/claude': 'module',
  'packages/codex': 'module',
  'apps/server': 'app',
};

/**
 * The layers each layer's production code imports. A module imports core's Node-only subpaths and the holder's client entry; the holder
 * imports only `@volant/core/folders/answers` from core; the server imports the page's asset list from web. `app`, the server's
 * composition root and CLI, imports every layer.
 */
export const MAY_IMPORT = {
  shared: ['shared'],
  domain: ['shared', 'domain'],
  core: ['shared', 'domain', 'core'],
  holder: ['shared', 'core', 'holder'],
  module: ['shared', 'domain', 'core', 'holder'],
  server: ['shared', 'domain', 'core', 'holder', 'web', 'server'],
  web: ['shared', 'domain', 'web'],
  extension: ['shared', 'domain', 'extension'],
  app: ['shared', 'domain', 'core', 'holder', 'module', 'server', 'web', 'extension', 'app'],
};

/** The browser's composition roots: entry files that list the link kinds and import a module's links entry only. */
export const ENTRY_FILES = ['packages/web/src/entry.ts', 'extensions/chrome/src/entry.ts', 'extensions/firefox/src/entry.ts'];

/** The modules that declare routes, events and their schemas, which a route or event declaration imports. */
const DECLARATIONS = new Set(['@volant/shared/routes/route', '@volant/shared/routes/event', '@volant/shared/routes/schema']);

/** The implementations' names: providers, sources and code hosts, the built-in sources, and Codex's execution. */
const NAMES = new Set(['claude', 'codex', 'github', 'zoho', 'adhoc', 'schedule', 'app-server']);
const FLAGS = new Set(['codeMode', 'withoutCodeMode', 'execution']);

const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'coverage']);
/** A test file: in a `test` folder, which the builds leave out, or named `*.test.*`. */
const isTest = (path) => /\/test\//.test(path) || /\.test\.[^.]+$/.test(path);

/** The source files under `dir`, relative to `root` with forward slashes, without builds and dependencies. */
function sourceFiles(root, dir) {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(root, path);
    return SOURCE.test(entry.name) ? [path] : [];
  });
}

/** TypeScript's compiler, a child process TypeScript's API starts at the first parse and ends when this process exits. */
let compiler;

/** Each file parsed, by path, with its text: the test-dependency check and this one parse the same tests. */
const parsed = new Map();

/** Parses `text` as the language the extension of `path` names. */
export function parse(path, text) {
  const known = parsed.get(path);
  if (known?.text === text) return known.file;

  // The syntax tree stays readable after the lease ends; only the compiler's copy is freed.
  const lease = (compiler ??= new API()).createSourceFile(path, text);
  lease.dispose();
  parsed.set(path, { text, file: lease.sourceFile });
  return lease.sourceFile;
}

/** Whether an import or export declaration brings in types alone: `import type`, `export type`, or named imports each marked `type`. */
function typeOnly(node) {
  if (ts.isExportDeclaration(node)) return node.isTypeOnly || (node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((element) => element.isTypeOnly));
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  return clause.name === undefined && clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((element) => element.isTypeOnly);
}

/** Every module `file` names, with whether it brings in types alone: imports, exports from, `import x = require`, import types, dynamic imports and requires. */
function importsOf(file) {
  const found = [];
  const named = (node, types) => {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) found.push({ specifier: node.text, typeOnly: types });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) named(node.moduleSpecifier, typeOnly(node));
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) named(node.moduleReference.expression, node.isTypeOnly);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) named(node.argument.literal, true);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) named(node.arguments[0], false);
    node.forEachChild(visit);
  };

  visit(file);
  return found;
}

/** Every module `text` names. */
export function specifiers(path, text) {
  return importsOf(parse(path, text)).map(({ specifier }) => specifier);
}

const isString = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const isLiteralName = (node) => isString(node) && NAMES.has(node.text);
/** `node` without parentheses and the type-only wrappers that leave its value as it is: `as`, `satisfies`, `<T>` and `!`. */
const unwrap = (node) => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertion(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node);
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken]);

/** The constants `file` declares as a name, such as `const ADHOC_SOURCE = 'adhoc'`, each with the name it holds. */
export function nameConstants(file) {
  const found = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isLiteralName(node.initializer) && (ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)) found.push([node.name.text, node.initializer.text]);
    node.forEachChild(visit);
  };

  visit(file);
  return found;
}

/** A reference to a flag: `codeMode` or `x.codeMode`, not the `codeMode` of `x.codeMode` on its own. */
function isFlag(node) {
  if (ts.isPropertyAccessExpression(node)) return FLAGS.has(node.name.text);
  if (ts.isElementAccessExpression(node)) return isString(node.argumentExpression) && FLAGS.has(node.argumentExpression.text);
  return ts.isIdentifier(node) && FLAGS.has(node.text) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node);
}

/** Whether `node` is tested as a condition: by `if`, a loop, `?:`, `!`, `&&` or `||`. */
function isTested(node) {
  let child = node;
  let parent = node.parent;

  while (ts.isParenthesizedExpression(parent)) [child, parent] = [parent, parent.parent];

  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return parent.expression === child;
  if (ts.isForStatement(parent)) return parent.condition === child;
  if (ts.isConditionalExpression(parent)) return parent.condition === child;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  return ts.isBinaryExpression(parent) && LOGICAL.has(parent.operatorToken.kind);
}

/**
 * The places `file` uses an implementation's name: compares with a name, a constant of `constants` (constant name to the name it holds), or a
 * flag; declares a union or `as const` list of names; or passes a name as a literal argument. A constant that holds a name may be passed: the
 * module that owns the name exports it for that, as domain's built-in sources do.
 */
export function namePlaces(file, constants = new Map()) {
  const constantOf = (node) => (ts.isIdentifier(node) ? constants.get(node.text) : ts.isPropertyAccessExpression(node) ? constants.get(node.name.text) : undefined);
  const isName = (node) => isLiteralName(node) || constantOf(node) !== undefined;
  const isNameType = (node) => (ts.isLiteralTypeNode(node) && isLiteralName(node.literal)) || (ts.isTypeQueryNode(node) && constants.has(ts.isIdentifier(node.exprName) ? node.exprName.text : node.exprName.right.text));
  const places = [];
  const place = (node, what) => places.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, what, text: node.getText(file).replace(/\s+/g, ' ').slice(0, 80) });

  const visit = (node) => {
    if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind) && [node.left, node.right].map(unwrap).some((side) => isName(side) || isFlag(side))) place(node, 'comparison');
    else if (ts.isCaseClause(node) && isName(unwrap(node.expression))) place(node.expression, 'case');
    else if (ts.isUnionTypeNode(node) && node.types.some(isNameType)) place(node, 'union');
    else if (ts.isAsExpression(node) && ts.isArrayLiteralExpression(node.expression) && node.type.getText(file) === 'const' && node.expression.elements.some(isName)) place(node, 'union');
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'includes' && ts.isArrayLiteralExpression(node.expression.expression) && node.expression.expression.elements.some(isName)) place(node, 'comparison');
    else if (isFlag(node) && isTested(node)) place(node, 'flag test');

    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && !(ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)) {
      for (const argument of node.arguments ?? []) if (isLiteralName(unwrap(argument))) place(argument, 'argument');
    }

    node.forEachChild(visit);
  };

  visit(file);
  return places;
}

/** The root manifest's workspaces as `{ dir, name, layer, links }`, `links` the source file of its links entry, if it has one. */
function workspacesOf(root) {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces.map((dir) => {
    const manifest = join(root, dir, 'package.json');
    const pkg = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {};
    const links = pkg.exports?.['./links']?.source;
    return { dir, name: pkg.name ?? null, layer: LAYERS[dir] ?? null, links: links ? posix.join(dir, links) : null };
  });
}

/**
 * What `specifier`, in `file`, names: a workspace (`{ workspace, subpath, relative }`, `subpath` such as `links` or '' for the root entry), a
 * path outside every workspace (`{ outside: path }`), a Node module (`{ node: true }`) or a package (`{}`).
 */
function resolve(file, specifier, workspaces) {
  if (specifier.startsWith('.')) {
    const path = posix.join(dirname(file), specifier);
    const workspace = workspaces.find((w) => path === w.dir || path.startsWith(`${w.dir}/`));
    return workspace ? { workspace, subpath: null, relative: true, path } : { outside: path };
  }
  if (isBuiltin(specifier)) return { node: true };
  const workspace = workspaces.find((w) => w.name !== null && (specifier === w.name || specifier.startsWith(`${w.name}/`)));
  return workspace ? { workspace, subpath: specifier.slice(workspace.name.length + 1), relative: false } : {};
}

const ROOTS = "only a composition root imports a module: apps/server, and the page's and the extension's entry files";
const listed = (layers) => `${layers.slice(0, -1).join(', ')}${layers.length > 1 ? ' and ' : ''}${layers.at(-1)}`;

/** Why production code in `from` (a workspace) may not import `specifier`, which names `target`; null when it may. */
function refusal(from, path, specifier, typeOnlyImport, target) {
  const layer = from.layer;

  if (target.outside !== undefined) return `${layer} imports nothing outside the workspaces`;
  if (target.node) return ['shared', 'domain'].includes(layer) ? `${layer} imports no Node module` : null;
  if (target.workspace === undefined) return layer === 'domain' ? 'domain imports only shared' : null;

  const to = target.workspace;
  if (to.layer === 'core' && ['', 'index'].includes(target.subpath)) return "core's root entry is the source-plugin contract for other repositories; import core's subpath";
  if (target.relative ? isTest(`${target.path}/`) : /(^|\/)test\//.test(`${target.subpath}/`)) return 'production code imports no test code';
  if (to === from) return null;
  if (target.relative && to.layer !== layer) return `a relative path does not leave its layer; import ${to.name ?? to.dir} by name`;
  if (to.layer === 'module') {
    if (ENTRY_FILES.includes(path)) return target.subpath === 'links' ? null : "the page's and the extension's entry files import only a module's links entry, such as @volant/github/links";
    return layer === 'app' ? null : ROOTS;
  }
  if (!MAY_IMPORT[layer].includes(to.layer)) return `${layer} imports only ${listed(MAY_IMPORT[layer])}`;
  if (layer === 'holder' && to.layer === 'core' && target.subpath !== 'folders/answers') return 'the holder imports only @volant/core/folders/answers from core';
  if (layer === 'module' && to.layer === 'holder' && target.subpath !== '') return "a module imports only the holder's client entry, @volant/holder";
  if (layer === 'domain' && DECLARATIONS.has(specifier)) return 'domain declares no route or event, so it imports no route, event or schema declaration module';
  if (layer === 'domain' && specifier.startsWith('@volant/shared/routes/') && !typeOnlyImport) return 'domain declares no route or event, so it imports only types from a route file';
  return null;
}

/**
 * Whether a test in `from` may import a module, `to`: a links entry anywhere, since links entries are browser-safe declarations and recorded
 * fixtures hold real links; any of a module's code in the server's tests, which build the production root with the built-ins (§ 10.1), and in
 * domain's, whose provider fixtures take the built-in providers' declarations from their source, as domain cannot depend on the modules
 * that depend on it; and its own code in a module's tests.
 */
function testMayImportModule(from, to, subpath) {
  return subpath === 'links' || ['app', 'server', 'domain'].includes(from.layer) || from === to;
}

/** Why a module's links entry, or a file it imports, may not import `target`: the page and the extension bundle them. */
function linksRefusal(from, target) {
  const browserSafe = target.workspace === from || ['shared', 'domain'].includes(target.workspace?.layer);
  return browserSafe ? null : "the page and the extension bundle a module's links entry, so it and what it imports import only shared and domain";
}

/** The production files of `workspace` its links entry reaches by relative imports, the entry included. */
function linksFiles(workspace, production, workspaces) {
  const byPath = new Map(production.map((one) => [one.path.replace(/\.[^./]+$/, ''), one]));
  const reached = new Map();
  const visit = (path) => {
    const one = byPath.get(path.replace(/\.[^./]+$/, ''));
    if (one === undefined || reached.has(one.path)) return;
    reached.set(one.path, one);
    for (const { specifier } of importsOf(one.file)) if (specifier.startsWith('.')) visit(resolve(one.path, specifier, workspaces).path ?? '');
  };

  if (workspace.links !== null) visit(workspace.links);
  return [...reached.values()];
}

/** Each place under `root` that breaks the boundary rule, as `<file> imports <specifier>: <reason>` or `<file>:<line>: <what>: <code>`. */
export function checkBoundaries(root) {
  const workspaces = workspacesOf(root);
  const failures = workspaces.filter((w) => w.layer === null).map((w) => `${w.dir} has no layer; add it to LAYERS in tools/boundaries.mjs`);
  const files = workspaces.filter((w) => w.layer !== null).flatMap((w) => sourceFiles(root, w.dir).map((path) => ({ workspace: w, path, file: parse(path, readFileSync(join(root, path), 'utf8')) })));
  const production = files.filter(({ workspace, path }) => path.startsWith(`${workspace.dir}/src/`) && !isTest(path));
  const constants = new Map(production.flatMap(({ file }) => nameConstants(file)));
  const inSrc = new Set(production.map(({ path }) => path));
  const links = new Set(workspaces.filter((w) => w.layer === 'module').flatMap((w) => linksFiles(w, production.filter((one) => one.workspace === w), workspaces)).map(({ path }) => path));
  const testRefusal = `${ROOTS}; a test imports a module's links entry, and a module's code only in the server's and domain's tests`;

  for (const { workspace, path, file } of files) {
    const test = isTest(path);
    const runtime = inSrc.has(path);

    for (const { specifier, typeOnly: types } of importsOf(file)) {
      const target = resolve(path, specifier, workspaces);
      const module = target.workspace?.layer === 'module' && target.workspace !== workspace;
      const reason = runtime
        ? refusal(workspace, path, specifier, types, target) ?? (links.has(path) ? linksRefusal(workspace, target) : null)
        : test
          ? module && !testMayImportModule(workspace, target.workspace, target.subpath) ? testRefusal : null
          : module && workspace.layer !== 'app' ? ROOTS : null;

      if (reason !== null) failures.push(`${path} imports ${specifier}: ${reason}`);
    }

    if (runtime && !['module', 'app'].includes(workspace.layer) && !ENTRY_FILES.includes(path)) {
      for (const p of namePlaces(file, constants)) failures.push(`${path}:${p.line}: names an implementation outside the modules (${p.what}): ${p.text}`);
    }
  }

  return failures;
}
