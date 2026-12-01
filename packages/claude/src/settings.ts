import type { ProviderSettings } from '@switchboard/core';

/** Claude Code's `--permission-mode` choices. */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'] as const;

/** Claude's settings in settings.json's `sessions` object, which keeps their keys from before Codex had its own. */
export const CLAUDE_SETTINGS: ProviderSettings = {
  fields: [
    { key: 'model', label: 'Model', type: 'text', default: '', hint: "Claude's default", place: 'card' },
    { key: 'permissionMode', label: 'Permission mode', type: 'select', default: 'auto', options: PERMISSION_MODES, place: 'card' },
    { key: 'claudePath', label: 'Claude Code path', type: 'path', help: 'Its full path, when Switchboard’s PATH does not include it.', default: 'claude', place: 'programs' },
    {
      key: 'codeMode',
      label: 'Code Mode',
      type: 'boolean',
      help: 'New Claude sessions use Claude Code’s Code Mode, with your subscription sign-in rather than your Claude settings’ gateway. Sessions already started keep their mode.',
      default: false,
      place: 'experiments',
    },
  ],
  permissionModes: PERMISSION_MODES,
  launch: { permissionMode: 'permissionMode', model: 'model' },
};

/** Whether a model name is Claude's: a full Claude model name or one of Claude Code's aliases. */
export function claudeOwnsModel(model: string): boolean {
  return /^(claude(?:-|$)|sonnet(?:\[|$)|opus(?:\[|$)|haiku(?:\[|$))/.test(model.toLowerCase());
}
