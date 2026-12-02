import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The transition modules and the domain module they share import no persistence or Node module (target-architecture.md § 3.1, § 4.2).
const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..');
const TRANSITIONS = ['transitions/domain.ts', 'transitions/notes.ts', 'transitions/assignment.ts', 'transitions/triage.ts', 'transitions/starts.ts', 'reports/reports.ts', 'transitions/facts.ts', 'transitions/assignmentHistory.ts'];
const PERSISTENCE = new Set(['../queries/work.js', '../queries/store.js', '../queries/sessions.js', '../conversation/conversationQueries.js']);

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
      "import { WorkQueries } from '../queries/work.js';",
      "import type { Store } from '../queries/store.js';",
      "export type { SessionQueries } from '../queries/sessions.js';",
      "export const load = () => import('../conversation/conversationQueries.js');",
      "const fs = require('node:fs');",
      "import type { DatabaseSync } from 'node:sqlite';",
      "export * as rows from '../queries/work.js';",
      "export type * as stores from '../queries/store.js';",
      "import paths = require('node:path');",
      "export type Queries = import('../queries/sessions.js').SessionQueries;",
      "import { inReview } from '../list/group.js';",
      "import type { Ticket } from '../model.js';",
    ].join('\n');

    expect(persistenceImports(text)).toEqual(['../queries/work.js', '../queries/store.js', '../queries/sessions.js', '../conversation/conversationQueries.js', 'node:fs', 'node:sqlite', '../queries/work.js', '../queries/store.js', 'node:path', '../queries/sessions.js']);
  });

  it.each(TRANSITIONS)('%s imports no persistence or Node module', (file) => {
    expect(persistenceImports(readFileSync(join(SRC, file), 'utf8'))).toEqual([]);
  });
});
