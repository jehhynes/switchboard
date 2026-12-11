// Continue on another provider…: a Codex thread's user and assistant messages and its tool calls, read from its rollout file, and a model's
// context window from Codex's own model cache.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toolError, toolLine, toolTarget } from '@volant/domain/conversation/handoff';
import type { CarriedEntry, CarriedTool } from '@volant/domain/conversation/handoff';
import type { Session } from '@volant/domain/model';
import { jsonObject } from './fileTail.js';

/** The folders under Codex's home that hold rollouts, by date folders: live threads', then archived ones'. */
const ROLLOUT_FOLDERS = ['sessions', 'archived_sessions'];

/** How many lines are parsed before other work gets a turn, so a long rollout does not hold the event loop. */
const LINES_PER_TURN = 500;

const object = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The text items of an item's content, joined; an image or a mention adds nothing. */
function textOf(content: unknown): string {
  return (Array.isArray(content) ? content.map(object) : [])
    .filter((part) => part['type'] === 'text' || part['type'] === 'Text')
    .map((part) => String(part['text'] ?? ''))
    .join('\n');
}

/** A command as Codex records it: the script a shell runs, `pwsh -Command <script>` or `bash -lc <script>`, else its words joined. */
function commandText(command: unknown): string {
  if (typeof command === 'string') {
    return command;
  }

  const words = Array.isArray(command) ? command.map(String) : [];

  return words.length >= 3 && /^[-/]/.test(words.at(-2)!) ? words.at(-1)! : words.join(' ');
}

/** A path as Codex records some, as a `file://` URL or plain. */
const plainPath = (path: unknown): string => String(path ?? '').replace(/^file:\/\/\/?/, '');

/**
 * A tool call of a completed item, with its error when it failed: a command, a patch, an MCP tool call, a web search, an image viewed or a
 * subagent started; null for any other item, such as a wait, a sleep or a subagent's later activity.
 */
function toolCall(item: Record<string, unknown>): CarriedTool | null {
  const failed = item['status'] === 'failed' || item['status'] === 'declined';

  switch (item['type']) {
    case 'CommandExecution': {
      const code = item['exit_code'];
      const call: CarriedTool = { role: 'tool', text: toolLine('Shell', commandText(item['command'])) };

      return failed || (typeof code === 'number' && code !== 0) ? { ...call, error: toolError(`${typeof code === 'number' ? `Exit code ${code}: ` : ''}${String(item['aggregated_output'] ?? item['status'])}`) } : call;
    }

    case 'FileChange': {
      const changes = Object.entries(object(item['changes'])).map(([path, change]) => `${String(object(change)['type'] ?? 'update')} ${path}`);
      const call: CarriedTool = { role: 'tool', text: toolLine('Patch', changes.join(', ')) };

      return failed ? { ...call, error: toolError(String(item['stderr'] || item['stdout'] || item['status'])) } : call;
    }

    case 'McpToolCall': {
      const call: CarriedTool = { role: 'tool', text: toolLine(`${String(item['server'] ?? 'mcp')}.${String(item['tool'] ?? 'tool')}`, toolTarget(item['arguments'])) };
      const result = object(item['result']);
      const error = textOf(result['content']) || String(object(item['error'])['message'] ?? item['status']);

      return failed || result['isError'] === true ? { ...call, error: toolError(error) } : call;
    }

    case 'WebSearch':
      return { role: 'tool', text: toolLine('Web search', String(item['query'] ?? '')) };

    case 'Extension':
      return item['kind'] === 'web.search' ? { role: 'tool', text: toolLine('Web search', String(item['query'] ?? '')) } : item['kind'] === 'clock.sleep' ? null : { role: 'tool', text: toolLine(String(item['kind'] ?? 'Extension'), '') };

    case 'ImageView':
      return { role: 'tool', text: toolLine('View image', plainPath(item['path'])) };

    case 'SubAgentActivity':
      return item['kind'] === 'started' ? { role: 'tool', text: toolLine('Subagent', String(item['agent_path'] ?? '')) } : null;

    default:
      return null;
  }
}

/**
 * The entry of one rollout line: an `item_completed` event of a `UserMessage` or `AgentMessage` item, or of a tool call, as Codex 0.171 to
 * 0.174 write them; null for any other line, such as reasoning, the developer instructions or the environment it adds as user content.
 */
export function rolloutMessage(line: string): CarriedEntry | null {
  if (!line.includes('"item_completed"')) {
    return null;
  }

  const raw = jsonObject(line);
  const payload = object(raw?.['payload']);
  const item = object(payload['item']);

  if (raw?.['type'] !== 'event_msg' || payload['type'] !== 'item_completed') {
    return null;
  }

  if (item['type'] !== 'UserMessage' && item['type'] !== 'AgentMessage') {
    return toolCall(item);
  }

  const text = textOf(item['content']);

  return text.trim() === '' ? null : { role: item['type'] === 'UserMessage' ? 'user' : 'assistant', text };
}

/** A rollout's messages and tool calls in order, parsed a bounded number of lines at a time. */
export async function rolloutMessages(text: string): Promise<CarriedEntry[]> {
  const lines = text.split('\n');
  const messages: CarriedEntry[] = [];

  for (let start = 0; start < lines.length; start += LINES_PER_TURN) {
    for (const line of lines.slice(start, start + LINES_PER_TURN)) {
      const message = rolloutMessage(line);

      if (message !== null) {
        messages.push(message);
      }
    }

    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  return messages;
}

/** The rollout file of thread `threadId` in Codex's home, `rollout-<time>-<thread>.jsonl` under a date folder; null when there is none. */
export async function findRollout(codexHome: string, threadId: string): Promise<string | null> {
  const suffix = `-${threadId}.jsonl`;

  for (const folder of ROLLOUT_FOLDERS) {
    let names: string[];

    try {
      names = await readdir(join(codexHome, folder), { recursive: true });
    } catch {
      continue;
    }

    const name = names.find((one) => one.endsWith(suffix) && /(^|[\\/])rollout-[^\\/]*$/.test(one));

    if (name !== undefined) {
      return join(codexHome, folder, name);
    }
  }

  return null;
}

/** A Codex session's messages and tool calls from its thread's rollout; none for a session that never started a thread; why not when there is no rollout. */
export async function exportCodex(codexHome: string, session: Pick<Session, 'nativeSessionId'>): Promise<CarriedEntry[] | { error: string }> {
  if (session.nativeSessionId === null) {
    return [];
  }

  const path = await findRollout(codexHome, session.nativeSessionId);

  if (path === null) {
    return { error: `Codex has no rollout of thread ${session.nativeSessionId}.` };
  }

  try {
    return await rolloutMessages(await readFile(path, 'utf8'));
  } catch (error) {
    return { error: `Codex's rollout could not be read: ${(error as Error).message}` };
  }
}

/**
 * A Codex model's context window as Codex itself counts it: its model cache's `context_window` times `effective_context_window_percent`, the
 * `modelContextWindow` Codex reports for a thread of the model; null when the cache does not list it.
 */
export async function codexWindow(codexHome: string, model: string): Promise<number | null> {
  let cache: Record<string, unknown> | null;

  try {
    cache = jsonObject(await readFile(join(codexHome, 'models_cache.json'), 'utf8'));
  } catch {
    return null;
  }

  const entry = (Array.isArray(cache?.['models']) ? cache['models'].map(object) : []).find((one) => one['slug'] === model.trim());
  const window = entry?.['context_window'];
  const percent = entry?.['effective_context_window_percent'];

  if (typeof window !== 'number' || window <= 0) {
    return null;
  }

  return Math.floor((window * (typeof percent === 'number' && percent > 0 && percent <= 100 ? percent : 100)) / 100);
}
