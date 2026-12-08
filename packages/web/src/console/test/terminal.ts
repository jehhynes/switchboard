import type { TerminalDescriptor } from '@switchboard/domain/contract/provider';

/** A provider's terminal as the server describes it: some of its CLI's dark theme colours, each with its light theme colour. */
export const TERMINAL: TerminalDescriptor = {
  lightColors: {
    text: { '#ffffff': '#000000', '#999999': '#666666', '#ffc107': '#966c1e', '#b1b9f9': '#5769f7' },
    background: { '#373737': '#f0f0f0', '#225c2b': '#69db7c' },
  },
};
