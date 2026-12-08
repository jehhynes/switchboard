import type { ProviderSettings } from '@switchboard/shared/routes/settingsRoutes';
import type { ProviderValues } from '@switchboard/domain/contract/provider';

/** The modes a background Codex session can finish in; the others need a person to approve each action (mechanics M31). */
export const CODEX_PERMISSION_MODES = ['auto', 'plan', 'dontAsk', 'bypassPermissions'] as const;

export type CodexPermissionMode = (typeof CODEX_PERMISSION_MODES)[number];

export function isCodexPermissionMode(mode: string): mode is CodexPermissionMode {
  return (CODEX_PERMISSION_MODES as readonly string[]).includes(mode);
}

/** Codex's sessions default to its sandbox; gh and git work there only with the operator's own Codex and git settings (mechanics M151). */
const SANDBOX_HELP = 'On Windows, commands in Codex’s sandbox cannot read your stored sign-ins: gh needs GH_TOKEN passed through Codex’s shell environment, and git needs OpenSSL with gh as its credential helper. Use bypassPermissions for a skill that needs more.';

/** Codex's settings in settings.json's `sessions` object: its program path, and its session defaults under `sessions.codex`. */
export const CODEX_SETTINGS: ProviderSettings = {
  fields: [
    { key: 'codexPath', label: 'Codex path', type: 'path', help: 'Its full path, when Switchboard’s PATH does not include it, as for a Codex installed through nvm.', default: 'codex', advanced: true },
    { key: 'codex.model', label: 'Model', type: 'text', default: '', hint: "Codex's default" },
    { key: 'codex.permissionMode', label: 'Permission mode', type: 'select', help: SANDBOX_HELP, default: 'auto', options: CODEX_PERMISSION_MODES },
  ],
  permissionModes: CODEX_PERMISSION_MODES,
  launch: { permissionMode: 'codex.permissionMode', model: 'codex.model' },
};

/** Codex's own settings, as `CODEX_SETTINGS` declares them. */
export interface CodexOwnSettings {
  codexPath: string;
  model: string;
  permissionMode: string;
}

/** Codex's settings from the values settings.json holds for its fields, which settings checks by each field's type. */
export function codexSettings(values: ProviderValues): CodexOwnSettings {
  return { codexPath: values['codexPath'] as string, model: values['codex.model'] as string, permissionMode: values['codex.permissionMode'] as string };
}

/** Whether a model name is Codex's: an OpenAI model name. */
export function codexOwnsModel(model: string): boolean {
  return /^(gpt-|chatgpt-|codex(?:-|$)|o[134](?:-|$))/.test(model.toLowerCase());
}
