import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLAUDE_INSTRUCTIONS, claudeProvider } from '@switchboard/claude';
import type { ClaudeReportPorts, ClaudeRunnerPorts, ClaudeSignalPorts, ClaudeStopPorts, HeldResumePorts, MarkerWatchPorts } from '@switchboard/claude';
import { codexProvider } from '@switchboard/codex';
import type { CodexInstructionPorts, CodexReadPorts, CodexRunnerPorts, CodexStopPorts, ThreadResumePorts } from '@switchboard/codex';
import { conversationRules } from '@switchboard/domain/conversation/conversationRules';
import { reportTools } from '@switchboard/domain/reports/reports';
import { sessionContract } from '@switchboard/domain/settings/template';
import type { Exec, ProviderInstructions } from '@switchboard/domain/contract/provider';

const fixture = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')) as T;

const exec: Exec = async () => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false });
const INSTRUCTIONS: Record<string, ProviderInstructions> = {
  claude: claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec, settingsPath: '', held: {} as HeldResumePorts, stops: {} as ClaudeStopPorts, signals: { onHolderGone: () => {} } as unknown as ClaudeSignalPorts, markers: {} as Omit<MarkerWatchPorts, 'read'>, reports: {} as ClaudeReportPorts, runners: { held: {}, background: {} } as unknown as ClaudeRunnerPorts }).instructions,
  codex: codexProvider({ conversation: {} as never, exec, appServer: { request: async () => ({}), close: () => {} }, codexHome: '', env: {}, threads: {} as ThreadResumePorts, stops: {} as Omit<CodexStopPorts, 'consoles'>, reads: {} as CodexReadPorts, consoles: { ensure: async () => {}, end: async () => {}, close: async () => {}, unended: () => [] }, instructions: {} as CodexInstructionPorts, runners: { thread: {}, exec: {} } as unknown as CodexRunnerPorts, titles: { title: () => null } }).instructions,
};

describe("the providers' instructions", () => {
  it('give every contract the server wrote before they moved into the providers, byte for byte', () => {
    const contracts = fixture<{ provider: string; reports: string[]; contract: string }[]>('server/src/reports/test/fixtures/contracts.json');
    const tools = reportTools();

    expect(new Set(contracts.map((one) => one.provider))).toEqual(new Set(['claude', 'codex']));

    for (const { provider, reports, contract } of contracts) {
      expect(sessionContract('s-1', 'node "C:/h/server.js" report', reports, INSTRUCTIONS[provider]!.ask, tools)).toBe(contract);
    }
  });

  it('give the conversation rules the server wrote before they moved into the providers, byte for byte', () => {
    const rules = fixture<{ provider: string; dir: string; rules: string }[]>('domain/src/conversation/test/fixtures/rules.json');

    expect(rules.map((one) => one.provider)).toEqual(['claude', 'claude', 'codex', 'codex']);

    for (const { provider, dir, rules: text } of rules) {
      expect(conversationRules(dir, INSTRUCTIONS[provider]!.rules)).toBe(text);
    }
  });

  it('offer only Codex sessions the question report, because a background Codex run cannot wait on the operator (mechanics M31)', () => {
    expect(INSTRUCTIONS['codex']!.questionReport).toBe(true);
    expect(INSTRUCTIONS['claude']!.questionReport).toBe(false);
  });

  it('leave the provider lines out of the conversation rules of a provider not registered', () => {
    const claude = conversationRules('D:/git/app/.wip/artifacts/w7', CLAUDE_INSTRUCTIONS.rules);
    const unknown = conversationRules('D:/git/app/.wip/artifacts/w7', undefined);

    expect(unknown).toBe(claude.replace(`${CLAUDE_INSTRUCTIONS.rules.view}\n`, '').replace(`${CLAUDE_INSTRUCTIONS.rules.ask}\n`, ''));
    expect(unknown).not.toContain('AskUserQuestion in this session');
    expect(unknown).not.toContain('request_user_input');
  });
});
