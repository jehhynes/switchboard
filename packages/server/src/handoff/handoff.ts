// Continue on another provider…: reads the work item's sessions through their providers' exporters, sizes the conversation against each
// provider and model it may continue on, and continues it: writes the file, then stops the session and starts the new one through the flow.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactsDir } from '@volant/core/folders/paths';
import { carriedCount, fitText, fits, handoffFile, handoffPrompt, readBudget, tokensOf } from '@volant/domain/conversation/handoff';
import type { CarriedSession, HandoffFile } from '@volant/domain/conversation/handoff';
import type { ProviderKind } from '@volant/domain/contract/provider';
import type { Session } from '@volant/domain/model';
import type { Carried } from '@volant/domain/transitions/workItemCommands';
import type { Registry } from '@volant/shared/registry';
import type { HandoffPreview, HandoffTarget } from '@volant/shared/routes/handoffRoutes';
import type { InstalledProvider } from '../new-session/providerList.js';

export interface HandoffDeps {
  /** The work item's sessions, oldest first. */
  sessionsFor(workItemId: number): Session[];
  providers: Pick<Registry<ProviderKind>, 'get'>;
  /** The providers a new session can start in, with their models. */
  installed(): Promise<InstalledProvider[]>;
  /**
   * Stops the work item's session and starts the new one with `prompt`, as the flow's New session in this work item… does with `carried`: the
   * session, or why not. `made` runs with the session in the transaction that makes it.
   */
  start(workItemId: number, prompt: string, provider: string, model: string, made: (sessionId: string) => void, carried: Carried): Promise<{ sessionId: string } | { refused: string }>;
  now(): number;
}

/** What the work item carries: its sessions' entries, the size of all of them, how many messages they hold, and the session it continues from. */
interface Conversation {
  carried: CarriedSession[];
  tokens: number;
  messages: number;
  latest: Session;
  /** Which sessions it read, and which copy of each, to tell whether the work item's sessions changed since. */
  read: string;
}

/** A target with the window its model takes, before it is worded. */
type Sized = Omit<HandoffTarget, 'fits' | 'text'> & { window: number | null };

const NOTHING = 'The work item has no session to continue from.';
const CHANGED = "The work item's sessions changed while Volant Code read them. Open Continue on another provider… again.";

/** The sessions and the copies of each, as a key that changes when a session starts or a `/clear` or `/resume` makes a new copy. */
function readKey(sessions: readonly Session[]): string {
  return sessions.map((one) => `${one.id}:${one.nativeSessionId ?? ''}:${one.retiredIds.length}`).join(' ');
}

/** The file name of a handoff written at `at`, such as `handoff-2026-12-11-1020.md`, and `handoff-2026-12-11-1020-2.md` for its second `copy`. */
function fileName(at: number, copy: number): string {
  return `handoff-${new Date(at).toISOString().slice(0, 16).replace('T', '-').replace(':', '')}${copy === 1 ? '' : `-${copy}`}.md`;
}

/** Writes `text` to a new file at `path`: false when a file is there already. */
async function createdWith(path: string, text: string): Promise<boolean> {
  try {
    await writeFile(path, text, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }

    throw error;
  }
}

export class Handoffs {
  constructor(private readonly deps: HandoffDeps) {}

  /**
   * The work item's sessions as the file carries them, each read by its own provider. Why not when it has none, or when the latest session that
   * started cannot be read; an earlier one that cannot be read is carried with why.
   */
  async #conversation(workItemId: number): Promise<Conversation | { refused: string }> {
    const sessions = this.deps.sessionsFor(workItemId);
    const latest = sessions.at(-1);
    const current = [...sessions].reverse().find((one) => one.nativeSessionId !== null);

    if (latest === undefined || current === undefined) {
      return { refused: NOTHING };
    }

    const carried: CarriedSession[] = [];

    // Oldest first by start, as the file reads, whichever session is current.
    for (const session of [...sessions].sort((a, b) => a.startedAt - b.startedAt)) {
      const kind = this.deps.providers.get(session.provider);
      const read = kind === undefined ? { error: `${session.provider} is not a registered provider.` } : await kind.exportConversation(session);

      if (session === current && !Array.isArray(read)) {
        return { refused: `The messages of the ${kind?.label ?? session.provider} session could not be read: ${read.error}` };
      }

      carried.push({ provider: kind?.label ?? session.provider, startedAt: session.startedAt, carried: read });
    }

    return { carried, tokens: tokensOf(handoffFile(carried, Infinity).markdown), messages: carriedCount(carried), latest, read: readKey(sessions) };
  }

  /** Each installed provider but the latest session's, with each of its models, the configured one first, and the window each model takes. */
  async #targets(latest: Session): Promise<Sized[]> {
    const installed = (await this.deps.installed()).filter((one) => one.id !== latest.provider);
    const targets = installed.flatMap(({ id, kind, configured, choices }) => {
      const ordered = [...choices.filter((one) => one.id === configured), ...choices.filter((one) => one.id !== configured)];

      return ordered.map((choice) => ({ id: `${id} ${choice.id}`, provider: id, providerLabel: kind.label, model: choice.id, modelLabel: choice.label, kind }));
    });
    const windows = await Promise.all(targets.map((one) => one.kind.contextWindow(one.model)));

    return targets.map(({ kind: _kind, ...one }, index) => ({ ...one, window: windows[index]! }));
  }

  /** What Continue on another provider… would carry from the work item and where it fits; the first target that fits is chosen. */
  async preview(workItemId: number): Promise<HandoffPreview | { refused: string }> {
    const conversation = await this.#conversation(workItemId);

    if ('refused' in conversation) {
      return conversation;
    }

    // Targets whose windows take the same budget share a file.
    const files = new Map<number, HandoffFile>();
    const fileFor = (window: number | null) => {
      const budget = window === null ? null : readBudget(window);

      return budget === null ? null : (files.get(budget) ?? files.set(budget, handoffFile(conversation.carried, budget)).get(budget)!);
    };
    const targets = (await this.#targets(conversation.latest)).map(({ window, ...one }): HandoffTarget => {
      const readTokens = fileFor(window)?.readTokens ?? conversation.tokens;

      return { ...one, fits: fits(readTokens, window), text: fitText(conversation.tokens, readTokens, one.providerLabel, one.modelLabel, window) };
    });

    return { messages: conversation.messages, tokens: conversation.tokens, targets, chosen: (targets.find((one) => one.fits) ?? targets[0])?.id ?? null };
  }

  /**
   * Continues the work item on `provider` with `model`: reads its sessions again, refuses a target not offered or one the part read first
   * does not fit, writes the file, its part read first sized for the target's window, to its artifact folder, then stops its session and starts the new one, whose first message reads the file and adds
   * `note`. The session, or why not.
   */
  async continue(workItemId: number, provider: string, model: string, note: string | null, made: (sessionId: string) => void): Promise<{ sessionId: string } | { refused: string }> {
    const conversation = await this.#conversation(workItemId);

    if ('refused' in conversation) {
      return conversation;
    }

    const target = (await this.#targets(conversation.latest)).find((one) => one.provider === provider && one.model === model);

    if (target === undefined) {
      return { refused: 'Choose a provider and model the dialog offers.' };
    }

    const file = target.window === null ? null : handoffFile(conversation.carried, readBudget(target.window));

    if (file === null || !fits(file.readTokens, target.window)) {
      return { refused: fitText(conversation.tokens, file?.readTokens ?? conversation.tokens, target.providerLabel, target.modelLabel, target.window) };
    }

    const folder = artifactsDir(conversation.latest.cwd, workItemId);
    let path = join(folder, fileName(this.deps.now(), 1));

    try {
      await mkdir(folder, { recursive: true });

      // A file already written, by a handoff in the same minute, is kept: the session that file's prompt names reads it.
      for (let copy = 2; !(await createdWith(path, file.markdown)); copy++) {
        path = join(folder, fileName(this.deps.now(), copy));
      }
    } catch (error) {
      return { refused: `The conversation could not be written to ${path}: ${(error as Error).message}` };
    }

    // A session started or a new copy made while the sessions were read would be stopped without its messages carried. Checked with no wait
    // before the flow stops the sessions; one that starts during that stop refuses the new session.
    if (readKey(this.deps.sessionsFor(workItemId)) !== conversation.read) {
      return { refused: CHANGED };
    }

    return this.deps.start(workItemId, handoffPrompt(path, file.readThrough, note), provider, model, made, { label: target.providerLabel, messages: conversation.messages, tokens: conversation.tokens });
  }
}
