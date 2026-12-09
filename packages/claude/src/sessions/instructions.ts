import type { ProviderInstructions } from '@switchboard/domain/contract/provider';

/** What a Claude session is told: it asks the operator in a reply, which the conversation view draws as a card (PRD R103). */
export const CLAUDE_INSTRUCTIONS: ProviderInstructions = {
  questionReport: false,
  ask: "When you need the operator's answer or choice, or cannot continue without them, ask. Do not report or write a file for a question.",
  rules: {
    view: '- Text written directly before a tool call in the same response can be saved only as thinking, so it never reaches the view.',
    ask: "- Don't ask the operator with AskUserQuestion in this session, even where the report contract or a skill says to: its menu holds the whole session until it is answered in the terminal, so the operator's messages wait behind it. Ask in a reply instead, as above.",
  },
};
