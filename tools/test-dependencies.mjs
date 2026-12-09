import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript/ast';
import { parse } from './boundaries.mjs';

/**
 * Each workspace's tests and helpers must declare the workspaces they import, so incremental checks run them when those
 * workspaces change. The tools' tests (tools/test) run only when a file outside every workspace changes, so they import none.
 */
export function checkTestDependencies(root) {
  const read = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
  const failures = [];

  function scan(path, allowed, refusal, inTest = false) {
    if (!existsSync(join(root, path))) return;
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      const file = `${path}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'coverage'].includes(entry.name)) scan(file, allowed, refusal, inTest || entry.name === 'test');
      } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && (inTest || /\.test\.[^.]+$/.test(entry.name))) {
        const source = parse(file, readFileSync(join(root, file), 'utf8'));
        const missing = new Set();
        const imported = (node) => {
          if (!node || !(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return;
          const name = /^(@volant\/[^/]+)(?:\/|$)/.exec(node.text)?.[1];
          if (name && !allowed.has(name)) missing.add(name);
        };
        const visit = (node) => {
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) imported(node.moduleSpecifier);
          else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) imported(node.moduleReference.expression);
          else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) imported(node.argument.literal);
          else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) imported(node.arguments[0]);
          node.forEachChild(visit);
        };
        visit(source);
        for (const name of missing) failures.push(`${file} imports ${name}${refusal}`);
      }
    }
  }

  for (const dir of read('.').workspaces) {
    const pkg = read(dir);
    const allowed = new Set([pkg.name, ...Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }), ...(pkg.volant?.testDependencies ?? [])]);
    const refusal = `, absent from ${dir}/package.json dependencies and volant.testDependencies`;

    scan(`${dir}/src`, allowed, refusal);
    scan(`${dir}/test`, allowed, refusal, true);
  }
  scan('tools/test', new Set(), ': the tools\' tests run only when a file outside every workspace changes, so they import no workspace', true);
  return failures.sort();
}
