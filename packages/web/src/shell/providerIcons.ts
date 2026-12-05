import type { ProviderDescriptor } from '@switchboard/core';

const escape = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * A session's provider as its mark, with its name as the tooltip and the accessible name; a provider with no descriptor as its ID in text; an
 * absent one, as a conversation without a session has, as nothing.
 */
export function providerMark(provider: string | undefined | null, mark: Omit<ProviderDescriptor, 'id'> | undefined, className = 'provider'): string {
  if (provider === undefined || provider === null || provider === '') {
    return '';
  }

  if (mark === undefined) {
    return `<span class="${className}" title="Session provider">${escape(provider)}</span>`;
  }

  const name = escape(mark.label);
  const color = mark.color;
  const style = color && /^#[a-f0-9]{6}$/i.test(color.light) && /^#[a-f0-9]{6}$/i.test(color.dark)
    ? ` style="--provider-color: light-dark(${color.light}, ${color.dark})"`
    : '';

  return `<span class="${className}" role="img"${style} title="${name}" aria-label="${name}"><svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false"><path fill="currentColor" d="${escape(mark.icon)}"/></svg></span>`;
}
