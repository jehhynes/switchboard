// The layer rule of docs/target-architecture.md § 3.1, which `npm run verify` and the pre-commit hook check: `shared` imports no other
// workspace and no Node module. A test may import what its subject's tests need; production code may not.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix } from 'node:path';
import ts from 'typescript';

/** Each layer's workspace and why an import from its production code is refused, or null when it is allowed. */
export const LAYERS = [
  {
    dir: 'packages/shared',
    refuses: (specifier) => ((specifier.startsWith('@switchboard/') && !specifier.startsWith('@switchboard/shared/')) || isBuiltin(specifier) ? 'shared imports no other workspace and no Node module' : null),
  },
];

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

/** Every module `text` names: imports, exports from, `import x = require`, import types, dynamic imports and requires. */
export function specifiers(path, text) {
  const found = [];
  const named = (node) => {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) found.push(node.text);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) named(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) named(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) named(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) named(node.arguments[0]);
    ts.forEachChild(node, visit);
  };

  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

/** Each import that breaks a layer's rule, as `<file> imports <specifier>: <reason>`; a relative import that leaves its workspace counts too. */
export function checkLayers(root, layers = LAYERS) {
  const failures = [];

  for (const { dir, refuses } of layers) {
    for (const file of sourceFiles(root, `${dir}/src`)) {
      for (const specifier of specifiers(file, readFileSync(join(root, file), 'utf8'))) {
        const outside = specifier.startsWith('.') && !posix.join(dirname(file).replace(/\\/g, '/'), specifier).startsWith(`${dir}/`);
        const reason = outside ? `${dir} imports nothing outside its folder by a relative path` : refuses(specifier);

        if (reason !== null) failures.push(`${file} imports ${specifier}: ${reason}`);
      }
    }
  }

  return failures;
}
