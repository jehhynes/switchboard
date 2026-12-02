import { readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import { Store, useSlice } from '../store.js';
import type { Readable } from '../store.js';
import { mount, unmount } from '../island.js';

// The page's state rule (store.ts, architecture.md § Web page, State): each slice has one owner, the module that takes its writer from the
// store, and only that module holds the writer; other features read the slice through the selectors the owner exports, and a slice's
// value has no writable property, so what a selector returns cannot change it. Only main.ts, which puts the page together, and the slices'
// owners refer to the store, so no component receives the whole store.
const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const STORE = join(PACKAGE, 'src/shell/store.ts').replaceAll('\\', '/');
const PAGE = join(PACKAGE, 'src/main.ts').replaceAll('\\', '/');

/** Each break of the rule in `files`, as `<path> <line>: <rule>`, the path relative to the package, and where each slice is owned. */
function sliceRule(files: string[]): { breaks: string[]; owners: Map<string, string> } {
  const parsed = ts.getParsedCommandLineOfConfigFile(join(PACKAGE, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  const program = ts.createProgram(files, { ...parsed!.options, incremental: false, noEmit: true });
  const checker = program.getTypeChecker();
  const fromStore = (type: ts.Type, name: string): boolean => type.getSymbol()?.name === name && type.getSymbol()?.declarations?.some((one) => one.getSourceFile().fileName === STORE) === true;
  const where = (node: ts.Node): string => {
    const file = node.getSourceFile();

    return `${relative(PACKAGE, file.fileName).replaceAll('\\', '/')} ${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  };
  // A slice's value holds no writable property, so a selector that returns part of it gives no way to change it.
  const writable = (type: ts.Type, seen = new Set<ts.Type>()): string[] => {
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
  const sources = program.getSourceFiles().filter((file) => files.some((one) => one.replaceAll('\\', '/') === file.fileName) && file.fileName !== STORE);
  // The slices each file owns, by name, and the writer types it may hold.
  const owners = new Map<string, string>();
  const writers = new Map<string, Set<string>>();
  const breaks: string[] = [];
  const held: Array<{ node: ts.Node; type: string }> = [];
  const stores: ts.Node[] = [];

  for (const file of sources) {
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) || ts.isCallExpression(node)) {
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
        const value = checker.getTypeArguments(writer as ts.TypeReference)[1];

        writers.set(file.fileName, (writers.get(file.fileName) ?? new Set()).add(checker.typeToString(writer)));
        for (const property of value === undefined ? [] : writable(value)) breaks.push(`${where(node)}: keeps ${property} writable`);

        if (name === undefined || !ts.isStringLiteral(name)) {
          breaks.push(`${where(node)}: names a slice by no literal`);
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
  const outside = new Set<string>();

  for (const node of stores) {
    const file = node.getSourceFile().fileName;

    if (file !== PAGE && !writers.has(file) && !outside.has(file)) {
      outside.add(file);
      breaks.push(`${where(node)}: refers to the store but owns no slice`);
    }
  }

  return { breaks: [...new Set(breaks)], owners };
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(join(PACKAGE, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name) && !name.endsWith('.d.ts') && !/(^|[\\/])test[\\/]/.test(name))
    .map((name) => join(PACKAGE, dir, name));

describe("the page's state", () => {
  it('gives a slice to its first owner only', () => {
    const store = new Store();
    const counter = store.own('counter', 1);

    counter.set(2);
    expect(counter.get()).toBe(2);
    expect(() => store.own('counter', 3)).toThrow('The slice counter has an owner.');
    expect(counter.get()).toBe(2);
  });

  it("runs a slice's subscribers on each change, with the value before it, and not on a set of the same value or after unsubscribing", () => {
    const store = new Store();
    const counter = store.own('counter', 1);
    const seen: string[] = [];
    const first = counter.subscribe((next, before) => seen.push(`first ${before}>${next}`));

    counter.subscribe((next, before) => seen.push(`second ${before}>${next}`));
    counter.set(2);
    counter.set(2);
    first();
    counter.set(3);

    expect(seen).toEqual(['first 1>2', 'second 1>2', 'second 2>3']);
    expect(counter.get()).toBe(3);
  });

  it('runs a callback removed and subscribed again during a change from the next change only', () => {
    const store = new Store();
    const counter = store.own('counter', 0);
    const seen: string[] = [];
    const second = (next: number): void => void seen.push(`second ${next}`);
    let dropSecond = (): void => {};

    counter.subscribe((next) => {
      seen.push(`first ${next}`);
      if (next === 1) {
        dropSecond();
        dropSecond = counter.subscribe(second);
      }
    });
    dropSecond = counter.subscribe(second);

    counter.set(1);
    counter.set(2);

    expect(seen).toEqual(['first 1', 'first 2', 'second 2']);
  });

  it('runs a subscriber added during a change from the next change, and none removed during it', () => {
    const store = new Store();
    const counter = store.own('counter', 0);
    const seen: string[] = [];
    let late: (() => void) | null = null;
    const removed = (next: number): void => void seen.push(`removed ${next}`);

    counter.subscribe((next) => {
      seen.push(`first ${next}`);
      late ??= counter.subscribe((value) => seen.push(`late ${value}`));
      dropRemoved();
    });
    const dropRemoved = counter.subscribe(removed);

    counter.set(1);
    counter.set(2);

    expect(seen).toEqual(['first 1', 'first 2', 'late 2']);
  });

  it("redraws a component that reads a slice through useSlice after the change's microtasks, and stops when it leaves the page", async () => {
    const writer = new Store().own<'count', number>('count', 1);
    let subscribed = 0;
    const slice: Readable<number> = {
      get: writer.get,
      subscribe: (listener) => {
        const stop = writer.subscribe(listener);

        subscribed++;
        return () => {
          subscribed--;
          stop();
        };
      },
    };
    let draws = 0;
    const Count = () => {
      draws++;
      return h('b', null, String(useSlice(slice)));
    };
    const host = document.createElement('div');

    mount(host, h(Count, null));
    expect(host.textContent).toBe('1');
    writer.set(2);
    // Not at once: Preact redraws once the change's task has run its microtasks.
    expect(host.textContent).toBe('1');
    await Promise.resolve();
    expect(host.textContent).toBe('2');
    expect(draws).toBe(2);
    // A set of the same value draws nothing.
    writer.set(2);
    await Promise.resolve();
    expect(draws).toBe(2);
    expect(subscribed).toBe(1);
    unmount(host);
    expect(subscribed).toBe(0);
    writer.set(3);
    await Promise.resolve();
    expect(draws).toBe(2);
    expect(host.textContent).toBe('');
  });

  it('redraws a component whose slice changed between its draw and its subscription', async () => {
    const writer = new Store().own<'count', number>('count', 1);
    // The first read draws; the change comes before the component subscribes.
    let reads = 0;
    const slice: Readable<number> = {
      get: () => {
        reads++;
        if (reads === 2) writer.set(5);
        return writer.get();
      },
      subscribe: writer.subscribe,
    };
    const host = document.createElement('div');

    mount(host, h(() => h('b', null, String(useSlice(slice))), null));
    expect(host.textContent).toBe('1');
    await Promise.resolve();
    expect(host.textContent).toBe('5');
    unmount(host);
  });

  // Building a TypeScript program parses the standard library's and Preact's declarations: several seconds with coverage on a loaded machine.
  it('refuses a write to a slice from outside its owner, a writable value, a second owner and the store outside the owners', () => {
    expect(sliceRule(sourceFiles('src/shell/test/fixtures/slices')).breaks.sort()).toEqual([
      "src/shell/test/fixtures/slices/leak.ts 12: hands out a slice's set",
      'src/shell/test/fixtures/slices/mutable.ts 5: keeps count writable',
      'src/shell/test/fixtures/slices/mutable.ts 5: keeps inner writable',
      'src/shell/test/fixtures/slices/mutable.ts 5: keeps label writable',
      'src/shell/test/fixtures/slices/outsider.ts 2: refers to the store but owns no slice',
      'src/shell/test/fixtures/slices/outsider.ts 6: holds a Writer<"leak", string> it does not own',
      'src/shell/test/fixtures/slices/rival.ts 7: holds a Writer<"leak", string> it does not own',
      'src/shell/test/fixtures/slices/twice.ts 5: owns counter, which src/shell/test/fixtures/slices/counter.ts 5 owns',
      'src/shell/test/fixtures/slices/twice.ts 6: names a slice by no literal',
    ]);
  }, 60_000);

  it("finds no write to a slice from outside its owner in the page's source", () => {
    const { breaks, owners } = sliceRule(sourceFiles('src'));

    expect(breaks).toEqual([]);
    expect(owners.get('selection')).toMatch(/^src\/shell\/selection\.ts /);
    expect(owners.get('opened')).toMatch(/^src\/tabs\/tabs\.ts /);
    expect(owners.get('routing')).toMatch(/^src\/shell\/route\.ts /);
    expect(owners.get('rowControl')).toMatch(/^src\/list\/rowControl\.ts /);
    expect(owners.get('hostSelection')).toMatch(/^src\/tabs\/iframeBrowser\.ts /);
  }, 60_000);
});
