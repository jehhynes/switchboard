import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** Core's tests and helpers must declare workspace imports so incremental checks run them when those workspaces change. */
export function checkCoreTestDependencies(root) {
  const dir = 'packages/core';
  const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  const allowed = new Set([pkg.name, ...Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }), ...(pkg.switchboard?.testDependencies ?? [])]);
  const failures = [];

  function scan(path, inTest = false) {
    if (!existsSync(join(root, path))) return;
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      const file = `${path}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'coverage'].includes(entry.name)) scan(file, inTest || entry.name === 'test');
      } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && (inTest || /\.test\.[^.]+$/.test(entry.name))) {
        const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
        const missing = new Set();
        const imported = (node) => {
          if (!node || !(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return;
          const name = /^(@switchboard\/[^/]+)(?:\/|$)/.exec(node.text)?.[1];
          if (name && !allowed.has(name)) missing.add(name);
        };
        const visit = (node) => {
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) imported(node.moduleSpecifier);
          else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) imported(node.moduleReference.expression);
          else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) imported(node.argument.literal);
          else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) imported(node.arguments[0]);
          ts.forEachChild(node, visit);
        };
        visit(source);
        for (const name of missing) failures.push(`${file} imports ${name}, absent from packages/core/package.json dependencies and switchboard.testDependencies`);
      }
    }
  }

  scan(`${dir}/src`);
  scan(`${dir}/test`, true);
  return failures.sort();
}
