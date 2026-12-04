// The inventory of implementation names (docs/testing.md), which `npm run verify` checks
// against tools/implementation-names-inventory.json:
//
// - Imports: no source file imports an implementation package except files of a composition root (apps/server, the tsc build's
//   snapshot worker script, and the page's and the extension's entry files that list link kinds) and tests, which assemble their subject. The inventory lists today's other importers; the list can only shrink.
//   The page's and the extension's entry files may import only an implementation's browser-safe links entry (`@switchboard/github/links`).
// - Known names: per workspace, the comparisons of shared code with an implementation's name or flag and the union types
//   that name one. A workspace's count must not rise. Implementation packages and composition roots are not shared code.
//
// The inventory must match: a rise fails, and so does a fall until `node tools/implementation-names.mjs --update` records it, so a fix
// lowers the inventory in the same commit. `--update` refuses to record a rise; a commit that moves counted code between
// workspaces edits the inventory by hand. `--list [workspace dir]` prints each counted place. See docs/testing.md.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { loadWorkspaces } from './check-plan.mjs';

export const INVENTORY = 'tools/implementation-names-inventory.json';
export const IMPLEMENTATIONS = ['@switchboard/claude', '@switchboard/codex', '@switchboard/github', '@switchboard/zoho'];
/** Composition roots: a workspace's dir, or one entry file of a workspace that is otherwise shared code. */
export const COMPOSITION_ROOTS = ['apps/server', 'packages/server/src/read-model/snapshotWorkerMain.ts', 'packages/web/src/entry.ts', 'extensions/chrome/src/entry.ts'];
const isRoot = (path) => COMPOSITION_ROOTS.some((root) => path === root || path.startsWith(`${root}/`));
/** The browser's composition roots, which bundle no implementation code but its links entry. */
export const LINKS_ONLY_ROOTS = ['packages/web/src/entry.ts', 'extensions/chrome/src/entry.ts'];
const NAMES = new Set(['claude', 'codex', 'github', 'zoho', 'adhoc', 'schedule', 'app-server']);
const FLAGS = new Set(['codeMode', 'withoutCodeMode', 'execution']);

const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'test', 'tests', 'coverage']);
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken]);

/** The source files under `dir`, relative to `root` with forward slashes, without tests, builds and dependencies. */
function sourceFiles(root, dir) {
  const files = [];

  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;

    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) files.push(...sourceFiles(root, path));
    } else if (SOURCE.test(entry.name) && !/\.test\.[^.]+$/.test(entry.name)) {
      files.push(path);
    }
  }

  return files;
}

const isString = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const isLiteralName = (node) => isString(node) && NAMES.has(node.text);
const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);

export function parse(path, text) {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : /\.[mc]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
}

/** The constants `file` declares as a name, such as `const ADHOC_SOURCE = 'adhoc'`. */
export function nameConstants(file) {
  const found = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isLiteralName(node.initializer) && (ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)) found.push(node.name.text);
    ts.forEachChild(node, visit);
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
 * The implementation packages `file` imports, and the places it compares with a name, a constant of `constants` that holds
 * one, or a flag, or declares a union or `as const` list of names.
 */
export function scan(file, constants = new Set()) {
  const isName = (node) => isLiteralName(node) || (ts.isIdentifier(node) && constants.has(node.text)) || (ts.isPropertyAccessExpression(node) && constants.has(node.name.text));
  const isNameType = (node) => (ts.isLiteralTypeNode(node) && isLiteralName(node.literal)) || (ts.isTypeQueryNode(node) && constants.has(ts.isIdentifier(node.exprName) ? node.exprName.text : node.exprName.right.text));
  const imports = new Set();
  const specifiers = new Set();
  const places = [];
  const place = (node, what) => places.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, what, text: node.getText(file).replace(/\s+/g, ' ').slice(0, 80) });
  const imported = (specifier) => {
    if (specifier && (ts.isStringLiteral(specifier) || ts.isNoSubstitutionTemplateLiteral(specifier))) {
      const pkg = IMPLEMENTATIONS.find((p) => specifier.text === p || specifier.text.startsWith(`${p}/`));
      if (pkg) {
        imports.add(pkg);
        specifiers.add(specifier.text);
      }
    }
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) imported(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) imported(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) imported(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) imported(node.arguments[0]);

    if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind) && [node.left, node.right].map(unwrap).some((side) => isName(side) || isFlag(side))) place(node, 'comparison');
    else if (ts.isCaseClause(node) && isName(unwrap(node.expression))) place(node.expression, 'case');
    else if (ts.isUnionTypeNode(node) && node.types.some(isNameType)) place(node, 'union');
    else if (ts.isAsExpression(node) && ts.isArrayLiteralExpression(node.expression) && node.type.getText(file) === 'const' && node.expression.elements.some(isName)) place(node, 'union');
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'includes' && ts.isArrayLiteralExpression(node.expression.expression) && node.expression.expression.elements.some(isName)) place(node, 'comparison');
    else if (isFlag(node) && isTested(node)) place(node, 'flag test');

    ts.forEachChild(node, visit);
  };

  visit(file);
  return { imports: [...imports], specifiers: [...specifiers], places };
}

/**
 * The current inventory under `root`: `imports`, file to packages, and `counts` and `places`, per shared workspace dir; and `linksOnly`, each
 * import by a browser's composition root of more than an implementation's links entry, which never passes.
 */
export function takeInventory(root) {
  const imports = {};
  const counts = {};
  const places = {};
  const linksOnly = [];

  const workspaces = loadWorkspaces(root).map((w) => ({ ...w, files: sourceFiles(root, w.dir).map((path) => parse(path, readFileSync(join(root, path), 'utf8'))) }));
  const constants = new Set(workspaces.flatMap((w) => w.files.flatMap(nameConstants)));

  for (const w of workspaces) {
    const shared = !IMPLEMENTATIONS.includes(w.name) && !isRoot(w.dir);
    if (shared) [counts[w.dir], places[w.dir]] = [0, []];

    for (const file of w.files) {
      const path = file.fileName;
      const found = scan(file, constants);
      const outside = isRoot(path) ? [] : found.imports.filter((p) => p !== w.name);

      if (outside.length > 0) imports[path] = outside.sort();
      if (LINKS_ONLY_ROOTS.includes(path)) {
        for (const specifier of found.specifiers.filter((one) => !IMPLEMENTATIONS.some((pkg) => one === `${pkg}/links`)).sort()) {
          linksOnly.push(`${path} imports ${specifier}; the page's and the extension's entry files may import only an implementation's links entry, such as @switchboard/github/links`);
        }
      }
      if (shared && !isRoot(path)) {
        counts[w.dir] += found.places.length;
        places[w.dir].push(...found.places.map((p) => ({ path, ...p })));
      }
    }
  }

  return { imports, counts, places, linksOnly };
}

export function readInventory(root) {
  const { imports = {}, counts = {} } = JSON.parse(readFileSync(join(root, INVENTORY), 'utf8'));
  return { imports, counts };
}

function importPairs(imports) {
  return new Set(Object.entries(imports).flatMap(([path, pkgs]) => pkgs.map((p) => `${path} imports ${p}`)));
}

/** How `current` differs from `recorded`: `added`, imports and rises, which fail and `--update` refuses; and `removed`, imports and falls, which `--update` records. */
export function compare(recorded, current) {
  const [before, after] = [importPairs(recorded.imports), importPairs(current.imports)];
  const added = [...after].filter((p) => !before.has(p)).sort().map((p) => `${p}; only a composition root (${COMPOSITION_ROOTS.join(', ')}) may import an implementation package`);

  added.push(...[...(current.linksOnly ?? [])].sort());
  const removed = [...before].filter((p) => !after.has(p)).sort().map((p) => `${p} no longer`);

  for (const dir of [...new Set([...Object.keys(recorded.counts), ...Object.keys(current.counts)])].sort()) {
    const [was, is] = [recorded.counts[dir] ?? 0, current.counts[dir] ?? 0];

    if (is > was) added.push(`${dir} has ${is} comparisons with implementation names or flags, up from ${was}; node tools/implementation-names.mjs --list ${dir} lists them`);
    else if (is < was) removed.push(`${dir} has ${is} comparisons with implementation names or flags, down from ${was}`);
  }

  return { added, removed };
}

/** The failures of the inventory check under `root`, as lines; none when the inventory matches. */
export function checkNames(root) {
  const { added, removed } = compare(readInventory(root), takeInventory(root));

  return [
    ...added,
    ...(removed.length > 0 ? [...removed, `record ${removed.length === 1 ? 'this' : 'these'} in ${INVENTORY} with node tools/implementation-names.mjs --update`] : []),
  ];
}

/** Records the current inventory under `root`, unless it adds an import or raises a count; returns the refusals. */
export function updateNames(root) {
  const current = takeInventory(root);
  const { added } = compare(readInventory(root), current);

  if (added.length > 0) return added;

  const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(join(root, INVENTORY), `${JSON.stringify({ imports: sorted(current.imports), counts: sorted(current.counts) }, null, 2)}\n`);
  return [];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.cwd();
  const at = process.argv.indexOf('--list');

  if (at >= 0) {
    const only = process.argv[at + 1];
    for (const [dir, list] of Object.entries(takeInventory(root).places)) {
      if (!only || relative(only, dir) === '') for (const p of list) console.log(`${p.path}:${p.line}: ${p.what}: ${p.text}`);
    }
  } else {
    const failures = process.argv.includes('--update') ? updateNames(root) : checkNames(root);

    for (const line of failures) console.error(`names: ${line}`);
    if (process.argv.includes('--update') && failures.length > 0) console.error(`names: not recorded; a commit that moves counted code between workspaces edits ${INVENTORY} by hand`);
    process.exit(failures.length > 0 ? 1 : 0);
  }
}
