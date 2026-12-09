import { BUILT_IN_ACTIONS } from '../work-item-actions/builtInActions.js';
import { workActionRegistry } from '../work-item-actions/workActions.js';

/** The built-in work item actions, as the server's composition root (apps/server/src/main.ts) lists them. */
export const WORK_ACTIONS = workActionRegistry(BUILT_IN_ACTIONS);
