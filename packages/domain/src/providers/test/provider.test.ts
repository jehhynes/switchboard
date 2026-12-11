import { describe, expect, it } from 'vitest';
import type { ModeSupport, ProviderDeclaration, ProviderDeclarations, ProviderSessionView, SessionModes } from '../../contract/provider.js';
import type { ConversationAdapter } from '../../contract/conversation.js';
import type { Session } from '../../model.js';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import { activeModes, checkModes, NO_TERMINAL, noConsoleOf, sessionViewOf, startMode } from '../provider.js';

/** A field of a made-up provider holding its new sessions' mode, as `launch.mode` names it. */
const MODE_FIELD = { key: 'kite.mode', label: 'Mode', type: 'select', default: 'terminal', options: ['terminal', 'structured'] } as const;
const SETTINGS: ProviderSettings = { fields: [MODE_FIELD], permissionModes: [], launch: { permissionMode: '', model: '', mode: 'kite.mode' } };

const session = (patch: Partial<Session> = {}): Session => ({ id: 's1', provider: 'kite', shortId: 'k1', state: 'idle', ...patch }) as Session;

/** A made-up provider declaring `modes` whose view of every session runs in `shown`. */
function provider(modes: ModeSupport, shown: SessionModes): ProviderDeclaration {
  const view = (one: Session): ProviderSessionView => ({ displayId: one.shortId, messageResumes: true, waitsOn: null, pending: [], held: true, noMessages: null, noConsole: null, modes: shown, limitContinues: 'Kite waits' });

  return { label: 'Kite', icon: '', program: { name: 'Kite', setting: 'kitePath' }, settings: SETTINGS, ownsModel: () => false, view, modes };
}

/** An adapter with the members named, each a function. */
const adapter = (...members: Array<'requests' | 'answer' | 'pasteText'>): Pick<ConversationAdapter, 'requests' | 'answer' | 'pasteText'> =>
  Object.fromEntries(members.map((member) => [member, () => undefined])) as unknown as Pick<ConversationAdapter, 'requests' | 'answer' | 'pasteText'>;

describe("a session's modes", () => {
  it('are both for a provider that runs them together, else the one it runs', () => {
    expect(activeModes({ run: 'together' })).toEqual(['terminal', 'structured']);
    expect(activeModes({ run: 'only', mode: 'structured' })).toEqual(['structured']);
    expect(activeModes({ run: 'switch', mode: 'terminal', switchRefusal: null })).toEqual(['terminal']);
  });

  it('give a console only while terminal mode is active, keeping the reason the view gives', () => {
    expect(noConsoleOf({ noConsole: null, modes: { run: 'only', mode: 'terminal' } })).toBeNull();
    expect(noConsoleOf({ noConsole: null, modes: { run: 'together' } })).toBeNull();
    expect(noConsoleOf({ noConsole: null, modes: { run: 'only', mode: 'structured' } })).toBe(NO_TERMINAL);
    expect(noConsoleOf({ noConsole: null, modes: { run: 'switch', mode: 'structured', switchRefusal: null } })).toBe(NO_TERMINAL);
    expect(noConsoleOf({ noConsole: 'No thread yet.', modes: { run: 'together' } })).toBe('No thread yet.');
  });
});

describe('a session as its provider shows it', () => {
  it("is its provider's view while the view's modes match the declared ones", () => {
    const providers: ProviderDeclarations = [['kite', provider({ run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' })]];

    expect(sessionViewOf(providers, session())).toMatchObject({ displayId: 'k1', held: true, noMessages: null, modes: { run: 'only', mode: 'structured' }, limitContinues: 'Kite waits' });
  });

  it('is shown with nothing the server can do, and reported as a defect, when its view runs otherwise than its provider declares', () => {
    const cases: Array<[ModeSupport, SessionModes, SessionModes, string]> = [
      [{ run: 'together' }, { run: 'only', mode: 'structured' }, { run: 'together' }, 'its view runs only but the provider declares together'],
      [{ run: 'only', mode: 'terminal' }, { run: 'only', mode: 'structured' }, { run: 'only', mode: 'terminal' }, 'its view runs only structured but the provider declares only terminal'],
      [{ run: 'switch' }, { run: 'together' }, { run: 'switch', mode: 'terminal', switchRefusal: 'Kite showed this session in modes it does not declare.' }, 'its view runs together but the provider declares switch'],
    ];

    for (const [declared, shown, modes, mismatch] of cases) {
      const defects: string[] = [];
      const view = sessionViewOf([['kite', provider(declared, shown)]], session({ state: 'waiting' }), (reason) => defects.push(reason));

      expect(view).toEqual({
        displayId: 'k1',
        messageResumes: false,
        waitsOn: 'question',
        pending: [],
        held: false,
        noMessages: 'Kite showed this session in modes it does not declare, so this session takes no messages here.',
        noConsole: 'Kite showed this session in modes it does not declare, so this session has no console here.',
        modes,
        limitContinues: null,
      });
      expect(defects).toEqual([`Provider kite showed session s1 in modes it does not declare: ${mismatch}.`]);
    }
  });

  it('of a provider that is not registered takes no messages and has no console', () => {
    expect(sessionViewOf([], session())).toMatchObject({ held: false, noMessages: 'Volant Code has no provider kite, so this session takes no messages here.', noConsole: 'Volant Code has no provider kite, so this session has no console here.', limitContinues: null });
  });
});

describe("a provider's declared modes", () => {
  const declared = (modes: ModeSupport, settings: ProviderSettings = SETTINGS) => ({ label: 'Kite', modes, settings });

  it('pass with the members each mode needs', () => {
    expect(checkModes(declared({ run: 'together' }), adapter('requests', 'answer'))).toBeNull();
    expect(checkModes(declared({ run: 'only', mode: 'structured' }), adapter('requests', 'answer'))).toBeNull();
    expect(checkModes(declared({ run: 'only', mode: 'terminal' }), adapter('pasteText'))).toBeNull();
    expect(checkModes(declared({ run: 'switch' }), adapter('requests', 'answer', 'pasteText'))).toBeNull();
  });

  it('refuse structured mode without native requests and their answers, and a typed terminal without pasteText', () => {
    const structured = 'Kite runs structured sessions, but its conversation adapter has no requests and answer.';

    expect(checkModes(declared({ run: 'together' }), adapter('requests'))).toBe(structured);
    expect(checkModes(declared({ run: 'only', mode: 'structured' }), adapter('answer', 'pasteText'))).toBe(structured);
    expect(checkModes(declared({ run: 'switch' }), adapter('pasteText'))).toBe(structured);
    expect(checkModes(declared({ run: 'only', mode: 'terminal' }), adapter('requests', 'answer'))).toBe('Kite runs terminal sessions, but its conversation adapter has no pasteText.');
    expect(checkModes(declared({ run: 'switch' }), adapter('requests', 'answer'))).toBe('Kite runs terminal sessions, but its conversation adapter has no pasteText.');
  });

  it('refuse switching unless launch.mode names a select of the two modes with one as its default', () => {
    const full = adapter('requests', 'answer', 'pasteText');
    const refusal = 'Kite switches modes, but settings.launch.mode does not name a select field of terminal and structured with one of them as its default.';
    const withField = (field: object | null, key: string | null = 'kite.mode'): ProviderSettings => ({ ...SETTINGS, fields: field === null ? [] : [{ ...MODE_FIELD, ...field }], launch: { permissionMode: '', model: '', ...(key === null ? {} : { mode: key }) } });

    expect(checkModes(declared({ run: 'switch' }, withField({}, null)), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField(null)), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ type: 'text' })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ options: ['terminal'] })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ options: ['terminal', 'structured', 'both'] })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ default: 'both' })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ options: ['structured', 'terminal'], default: 'structured' })), full)).toBeNull();
  });
});

describe("a new session's mode", () => {
  it("is the provider's one mode, structured for one that runs both together, and for one that switches the operator's choice, else its setting", () => {
    expect(startMode({ run: 'only', mode: 'structured' }, {}, SETTINGS, 'terminal')).toBe('structured');
    expect(startMode({ run: 'together' }, {}, SETTINGS, null)).toBe('structured');
    expect(startMode({ run: 'switch' }, { 'kite.mode': 'structured' }, SETTINGS, null)).toBe('structured');
    expect(startMode({ run: 'switch' }, { 'kite.mode': 'structured' }, SETTINGS, 'terminal')).toBe('terminal');
  });
});
