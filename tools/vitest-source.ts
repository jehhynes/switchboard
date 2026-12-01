/**
 * Resolve the workspace packages by their `source` export condition, so tests import other workspaces' source rather than their `dist`
 * and run with no build (docs/testing.md). The rest are Vite's default conditions, which a set list replaces: `resolve` applies in the
 * jsdom environment, `ssr.resolve` in the node one.
 */
export const sourceConditions = {
  resolve: { conditions: ['source', 'module', 'browser', 'development|production'] },
  ssr: { resolve: { conditions: ['source', 'module', 'node', 'development|production'] } },
};
