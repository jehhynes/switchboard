import { conversationRules as rules } from '@switchboard/domain/conversation/conversationRules';
import { CLAUDE_INSTRUCTIONS } from './instructions.js';

/** The conversation rules with Claude's lines, for a Code Mode session whose artifact folder is `artifactsDir`. */
export function conversationRules(artifactsDir: string): string {
  return rules(artifactsDir, CLAUDE_INSTRUCTIONS.rules);
}
