import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import type { ProviderValues } from '@volant/domain/contract/provider';

/** Claude Code's `--permission-mode` choices. */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'] as const;

/** Claude's settings in settings.json's `sessions` object, which keeps their keys from before Codex had its own. */
export const CLAUDE_SETTINGS: ProviderSettings = {
  fields: [
    { key: 'model', label: 'Model', type: 'text', default: '', hint: "Claude's default" },
    { key: 'permissionMode', label: 'Permission mode', type: 'select', default: 'auto', options: PERMISSION_MODES },
    { key: 'claudePath', label: 'Claude Code path', type: 'path', help: 'Its full path, when Volant Code’s PATH does not include it.', default: 'claude', advanced: true },
    {
      key: 'codeMode',
      label: 'Code Mode',
      type: 'boolean',
      help: 'New Claude sessions use Claude Code’s Code Mode, with your subscription sign-in rather than your Claude settings’ gateway. Sessions already started keep their mode.',
      default: false,
      advanced: true,
    },
  ],
  permissionModes: PERMISSION_MODES,
  launch: { permissionMode: 'permissionMode', model: 'model' },
};

/** Claude's own settings, as `CLAUDE_SETTINGS` declares them. */
export interface ClaudeSettings {
  model: string;
  permissionMode: string;
  claudePath: string;
  codeMode: boolean;
}

/** Claude's settings from the values settings.json holds for its fields, which settings checks by each field's type. */
export function claudeSettings(values: ProviderValues): ClaudeSettings {
  return values as unknown as ClaudeSettings;
}

/** Claude Code's stable model aliases, which follow each new model version. */
export const CLAUDE_ALIASES = ['opus', 'sonnet', 'haiku', 'opus[1m]', 'sonnet[1m]'];

/** Whether a model name is Claude's: a full Claude model name or one of Claude Code's aliases. */
export function claudeOwnsModel(model: string): boolean {
  return /^(claude(?:-|$)|sonnet(?:\[|$)|opus(?:\[|$)|haiku(?:\[|$))/.test(model.toLowerCase());
}
