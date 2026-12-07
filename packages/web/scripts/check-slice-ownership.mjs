import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

// The page's state rule (store.ts, architecture.md § Web page, State): each slice has one owner, the module that takes its writer from the
// store, and only that module holds the writer; other features read the slice through the selectors the owner exports, and a slice's
// value has no writable property, so what a selector returns cannot change it. Only main.ts, which puts the page together, and the slices'
// owners use the store; any other module may name it only to take it and hand it on to the owners it builds, as an argument or a property of
// one, so no component receives the whole store to use.
const PACKAGE = join(import.meta.dirname, '..');
const STORE = join(PACKAGE, 'src/shell/store.ts').replaceAll('\\', '/');
const PAGE = join(PACKAGE, 'src/main.ts').replaceAll('\\', '/');

/** Whether `node`, a reference to the store, only declares it or hands it on: a type, a parameter or binding's name, or an argument, alone or as a property of an object literal argument. */
function handsOn(node) {
  const parent = node.parent;

  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isTypeReferenceNode(parent)) return true;
  if ((ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isPropertySignature(parent)) && (parent.name === node || parent.propertyName === node)) return true;

  // `ports.store`, or `store: value` in an object literal, stands for the expression it is part of.
  const value = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : ts.isPropertyAssignment(parent) && parent.name === node ? parent.initializer : node;
  const argument = (expression) => (ts.isCallExpression(expression.parent) || ts.isNewExpression(expression.parent)) && expression.parent.arguments?.includes(expression) === true;
  const property = ts.isShorthandPropertyAssignment(value.parent) || (ts.isPropertyAssignment(value.parent) && value.parent.initializer === value) ? value.parent.parent : null;

  return argument(value) || (property !== null && ts.isObjectLiteralExpression(property) && argument(property));
}

/** Each break of the rule in `files`, as `<path> <line>: <rule>`, the path relative to the package, and where each slice is owned. */
function sliceRule(program, checker, files) {
  const fromStore = (type, name) => type.getSymbol()?.name === name && type.getSymbol()?.declarations?.some((one) => one.getSourceFile().fileName === STORE) === true;
  const where = (node) => {
    const file = node.getSourceFile();

    return `${relative(PACKAGE, file.fileName).replaceAll('\\', '/')} ${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  };
  // A slice's value holds no writable property, so a selector that returns part of it gives no way to change it.
  const writable = (type, seen = new Set()) => {
    const declared = type.getSymbol()?.declarations ?? [];

    if (seen.has(type) || declared.some((one) => program.isSourceFileDefaultLibrary(one.getSourceFile()) || one.getSourceFile().fileName.includes('/node_modules/'))) return [];
    seen.add(type);

    if (type.isUnion()) return type.types.flatMap((one) => writable(one, seen));
    if ((type.flags & ts.TypeFlags.Object) === 0 || type.getCallSignatures().length > 0) return [];

    return checker.getPropertiesOfType(type).flatMap((property) => {
      const readonly = property.valueDeclaration !== undefined && (ts.getCombinedModifierFlags(property.valueDeclaration) & ts.ModifierFlags.Readonly) !== 0;

      return [...(readonly ? [] : [property.name]), ...writable(checker.getTypeOfSymbol(property), seen)];
    });
  };
  const paths = new Set(files.map((file) => file.replaceAll('\\', '/')));
  const sources = program.getSourceFiles().filter((file) => paths.has(file.fileName) && file.fileName !== STORE);
  // The slices each file owns, by name, and the writer types it may hold.
  const owners = new Map();
  const writers = new Map();
  const breaks = [];
  const held = [];
  const stores = [];

  for (const file of sources) {
    const visit = (node) => {
      if (ts.isIdentifier(node) || ts.isCallExpression(node) || ts.isElementAccessExpression(node)) {
        const type = checker.getTypeAtLocation(node);

        if (fromStore(type, 'Writer')) held.push({ node, type: checker.typeToString(type) });
        if (fromStore(type, 'Store')) stores.push(node);
      }

      // A writer's `set` is only called, never handed out as a value.
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'set' && fromStore(checker.getTypeAtLocation(node.expression), 'Writer') && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
        breaks.push(`${where(node)}: hands out a slice's set`);
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'own' && fromStore(checker.getTypeAtLocation(node.expression.expression), 'Store')) {
        const name = node.arguments[0];

        const writer = checker.getTypeAtLocation(node);
        const value = checker.getTypeArguments(writer)[1];

        writers.set(file.fileName, (writers.get(file.fileName) ?? new Set()).add(checker.typeToString(writer)));
        for (const property of value === undefined ? [] : writable(value)) breaks.push(`${where(node)}: keeps ${property} writable`);

        if (name === undefined || !ts.isStringLiteral(name)) {
          breaks.push(`${where(node)}: Slice name must be a string literal`);
        } else if (owners.has(name.text)) {
          breaks.push(`${where(node)}: owns ${name.text}, which ${owners.get(name.text)} owns`);
        } else {
          owners.set(name.text, where(node));
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(file);
  }

  for (const { node, type } of held) {
    if (writers.get(node.getSourceFile().fileName)?.has(type) !== true) breaks.push(`${where(node)}: holds a ${type} it does not own`);
  }

  // Once per file, at its first reference.
  const outside = new Set();

  for (const node of stores) {
    const file = node.getSourceFile().fileName;

    if (file !== PAGE && !writers.has(file) && !outside.has(file) && !handsOn(node)) {
      outside.add(file);
      breaks.push(`${where(node)}: uses the store but owns no slice`);
    }
  }

  return { breaks: [...new Set(breaks)], owners };
}

const sourceFiles = (dir) =>
  readdirSync(join(PACKAGE, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name) && !name.endsWith('.d.ts') && !/(^|[\\/])test[\\/]/.test(name))
    .map((name) => join(PACKAGE, dir, name));

const sources = sourceFiles('src');
const fixtures = sourceFiles('src/shell/test/fixtures/slices');
const { options } = ts.getParsedCommandLineOfConfigFile(join(PACKAGE, 'tsconfig.json'), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')); },
});
const program = ts.createProgram([...fixtures, ...sources], { ...options, incremental: false });
const checker = program.getTypeChecker();

assert.deepEqual(sliceRule(program, checker, fixtures).breaks.sort(), [
  'src/shell/test/fixtures/slices/indexed.ts 9: uses the store but owns no slice',
  'src/shell/test/fixtures/slices/keeper.ts 14: uses the store but owns no slice',
  "src/shell/test/fixtures/slices/leak.ts 12: hands out a slice's set",
  'src/shell/test/fixtures/slices/mutable.ts 5: keeps count writable',
  'src/shell/test/fixtures/slices/mutable.ts 5: keeps inner writable',
  'src/shell/test/fixtures/slices/mutable.ts 5: keeps label writable',
  'src/shell/test/fixtures/slices/outsider.ts 6: holds a Writer<"leak", string> it does not own',
  'src/shell/test/fixtures/slices/rival.ts 7: holds a Writer<"leak", string> it does not own',
  'src/shell/test/fixtures/slices/twice.ts 5: owns counter, which src/shell/test/fixtures/slices/counter.ts 5 owns',
  'src/shell/test/fixtures/slices/twice.ts 6: Slice name must be a string literal',
], 'Slice ownership fixture diagnostics');

const { breaks, owners } = sliceRule(program, checker, sources);
if (breaks.length > 0) {
  console.error(`Slice ownership:\n${breaks.join('\n')}`);
  process.exit(1);
}
assert.match(owners.get('selection') ?? '', /^src\/shell\/selection\.ts /, 'Owner of selection');
assert.match(owners.get('opened') ?? '', /^src\/tabs\/tabs\.ts /, 'Owner of opened');
assert.match(owners.get('routing') ?? '', /^src\/shell\/route\.ts /, 'Owner of routing');
assert.match(owners.get('rowControl') ?? '', /^src\/list\/rowControl\.ts /, 'Owner of rowControl');
assert.match(owners.get('links') ?? '', /^src\/tabs\/linksSlice\.ts /, 'Owner of links');
