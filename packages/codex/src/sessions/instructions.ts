import type { ProviderInstructions } from '@switchboard/domain/contract/provider';

/**
 * What a Codex session is told. A background Codex run cannot wait on the operator mid-turn, so it reports its question and ends its turn
 * (mechanics M31); the view can show its request_user_input request.
 */
export const CODEX_INSTRUCTIONS: ProviderInstructions = {
  questionReport: true,
  ask: 'Ask the operator only with the question report. Do not write a file for a question.',
  rules: {
    view: '- File mentions use @path or @"path with spaces"; read the named files when needed. Image mentions are attached as images.',
    ask: "- You may ask a question with request_user_input; the view can show its request and return the operator's answer.",
  },
};
