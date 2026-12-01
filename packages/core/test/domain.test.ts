import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The transition modules and the domain module they share import no persistence or Node module (target-architecture.md § 3.1, § 4.2).
const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');
const TRANSITIONS = ['domain.ts', 'notes.ts', 'assignment.ts', 'triage.ts', 'starts.ts', 'reports.ts', 'facts.ts', 'assignmentHistory.ts'];
const PERSISTENCE = new Set(['./work.js', './store.js', './sessions.js', './conversationQueries.js']);

/** Each import in `text` of a persistence or Node module, in any form: import, export from, `import x = require`, an import type, a dynamic import and require. */
function persistenceImports(text: string): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      names.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      names.push(node.moduleReference.expression.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      names.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const [first] = node.arguments;

      if (first !== undefined && ts.isStringLiteralLike(first)) names.push(first.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, true));
  return names.filter((name) => PERSISTENCE.has(name) || name.startsWith('node:'));
}

describe('the transition modules', () => {
  it('finds an import of a persistence or Node module in each form', () => {
    const text = [
      "import { WorkQueries } from './work.js';",
      "import type { Store } from './store.js';",
      "export type { SessionQueries } from './sessions.js';",
      "export const load = () => import('./conversationQueries.js');",
      "const fs = require('node:fs');",
      "import type { DatabaseSync } from 'node:sqlite';",
      "export * as rows from './work.js';",
      "export type * as stores from './store.js';",
      "import paths = require('node:path');",
      "export type Queries = import('./sessions.js').SessionQueries;",
      "import { inReview } from './group.js';",
      "import type { Ticket } from './model.js';",
    ].join('\n');

    expect(persistenceImports(text)).toEqual(['./work.js', './store.js', './sessions.js', './conversationQueries.js', 'node:fs', 'node:sqlite', './work.js', './store.js', 'node:path', './sessions.js']);
  });

  it.each(TRANSITIONS)('%s imports no persistence or Node module', (file) => {
    expect(persistenceImports(readFileSync(join(SRC, file), 'utf8'))).toEqual([]);
  });
});
