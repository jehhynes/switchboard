import { conversationRules as rules } from '@switchboard/conversation';
import { CLAUDE_INSTRUCTIONS } from './instructions.js';

export { DICTATION_RULES } from '@switchboard/conversation';

/** The conversation rules with Claude's lines, for a Code Mode session whose artifact folder is `artifactsDir`. */
export function conversationRules(artifactsDir: string): string {
  return rules(artifactsDir, CLAUDE_INSTRUCTIONS.rules);
}
