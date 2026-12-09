import type { ProviderDescriptor } from '@switchboard/shared/routes/newSessionRoutes';

/**
 * A session's provider as its mark, with its name as the tooltip and the accessible name; a provider with no descriptor as its ID in text; an
 * absent one, as a conversation without a session has, as nothing.
 */
export function ProviderMark({ provider, mark, class: className = 'provider' }: { provider: string | undefined | null; mark: Omit<ProviderDescriptor, 'id'> | undefined; class?: string }) {
  if (provider === undefined || provider === null || provider === '') {
    return null;
  }

  if (mark === undefined) {
    return (
      <span class={className} title="Session provider">
        {provider}
      </span>
    );
  }

  const color = mark.color;
  const style = color && /^#[a-f0-9]{6}$/i.test(color.light) && /^#[a-f0-9]{6}$/i.test(color.dark) ? `--provider-color: light-dark(${color.light}, ${color.dark})` : undefined;

  return (
    <span class={className} role="img" style={style} title={mark.label} aria-label={mark.label}>
      <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
        <path fill="currentColor" d={mark.icon} />
      </svg>
    </span>
  );
}
