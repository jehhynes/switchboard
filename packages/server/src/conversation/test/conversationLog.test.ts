import { describe, expect, it } from 'vitest';
import { storeOwners } from '../../test/owners.js';
import { ConversationLog } from '../conversationLog.js';
import type { ConversationChange } from '@volant/domain/contract/conversation';
import { migrated } from '../../test/migrated.js';

class Screen extends ConversationLog {
  screen(text: string): string { return this.publish({ text, at: 5, via: 'screen', answers: null, transcriptUuid: null }); }
  remove(id: string): void { this.withdraw(id); }
}

describe('ConversationLog native entries', () => {
  it('confirms a typed message by native client ID, preserving identity across replay and identical texts', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0; const changes: ConversationChange[] = [];
    const deps = { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) };
    const log = new ConversationLog('s1', 1, deps);
    store.conversations.addMessage({id:'client-1',sessionId:'s1',workItemId:1,at:1,origin:'typed',text:'hello',transcriptUuid:null,provisional:true,withdrawn:false,delivery:'uncertain',error:'lost',opId:'op1',pastedAt:null});
    log.message('native-1','hello',2,'client-1');
    log.message('native-1','hello',2,'client-1');
    log.message('native-2','hello',3,null);
    expect(store.conversations.conversation('s1',null,100).items).toHaveLength(2);
    expect(store.conversations.message('client-1')).toMatchObject({delivery:'sent',error:null,transcriptUuid:'native-1',provisional:false,at:2});
    const reopened = new ConversationLog('s1',1,deps);
    reopened.message('native-1','hello',2,'client-1');
    reopened.reply('reply-1','Hello.\n[state]\nReady.',4);
    reopened.reply('reply-1','Hello.\n[state]\nReady.',4);
    expect(store.conversations.conversation('s1',null,100).items).toHaveLength(3);
    expect(store.conversations.latestReplies('s1',10)[0]).toMatchObject({opening:'Hello.',primaryResponse:'Hello.',source:'transcript',transcriptUuid:'reply-1'});
    expect(store.conversations.workItemStates(1).map(s=>s.headline)).toEqual(['Ready.']);
    store.close();
  });

  it('keeps another session client ID separate and updates an existing reply and status in place', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0;
    const log = new ConversationLog('s1',1,{store:store.conversations,now:()=>1000,newId:()=>String(++id),log:()=>{},onChange:()=>{}});
    store.conversations.addMessage({id:'foreign',sessionId:'s2',workItemId:2,at:1,origin:'typed',text:'secret',transcriptUuid:null,provisional:true,withdrawn:false,delivery:'open',error:null,opId:null,pastedAt:null});
    log.message('native-1','hello',2,'foreign');
    log.reply('reply-1','First.\n[state]\nWorking.',3);
    log.reply('reply-1','Revised.\n[state]\nDone.',3);
    expect(store.conversations.message('foreign')).toMatchObject({sessionId:'s2',delivery:'open'});
    expect(store.conversations.latestReplies('s1',10)).toHaveLength(1);
    expect(store.conversations.latestReplies('s1',10)[0]?.opening).toBe('Revised.');
    expect(store.conversations.workItemStates(1).map(s=>s.headline)).toEqual(['Done.']);
    store.close();
  });

  it('passes on the artifact tags of a transcript copy once per reply and tag, never those of a screen copy', () => {
    const store = migrated.open(); storeOwners(store, [1, 2], { s1: 1, s2: 2 }); let id = 0; const changes: ConversationChange[] = [];
    const log = new Screen('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) });
    const tagged = () => changes.filter((change) => change.type === 'artifacts');

    log.screen('Done.\n[artifact: D:/r/report.md]');
    expect(tagged()).toEqual([]);
    log.reply('reply-1', 'Done.\n[artifact: D:/r/report.md]', 4);
    log.reply('reply-1', 'Done.\n[artifact: D:/r/report.md]\n[artifact: D:/r/other.md | title: Other]', 4);
    expect(tagged()).toEqual([
      { type: 'artifacts', replyId: expect.any(String), artifacts: [{ path: 'D:/r/report.md', title: null, kind: null }] },
      { type: 'artifacts', replyId: expect.any(String), artifacts: [{ path: 'D:/r/other.md', title: 'Other', kind: null }] },
    ]);
    expect(store.conversations.latestReplies('s1', 10).find((reply) => reply.transcriptUuid === 'reply-1')?.opening).toBe('Done.');
    store.close();
  });

  it('rewrites the latest eligible reply and restores it when the screen rewrite is withdrawn', () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const changes: ConversationChange[] = [];
    const log = new Screen('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: change => changes.push(change) });
    log.screen('First answer.');
    const original = log.screen('Second answer.');
    log.screen('[aside] Checking.');
    log.screen('[state]\nReady.');
    log.remove(log.screen('Unconfirmed answer.'));
    changes.length = 0;

    const rewrite = log.screen('[rewrite] Corrected answer.');
    expect(store.conversations.reply(original)?.rewrittenBy).toBe(rewrite);
    expect(store.conversations.reply(rewrite)?.replaces).toBe(original);
    expect(changes).toEqual(expect.arrayContaining([
      { type: 'reply', reply: expect.objectContaining({ id: original, rewrittenBy: rewrite }) },
      { type: 'reply', reply: expect.objectContaining({ id: rewrite, replaces: original }) },
    ]));

    changes.length = 0;
    log.remove(rewrite);
    expect(store.conversations.reply(rewrite)).toMatchObject({ withdrawn: true, replaces: null });
    expect(store.conversations.reply(original)).toMatchObject({ withdrawn: false, rewrittenBy: null });
    expect(changes).toEqual(expect.arrayContaining([
      { type: 'reply', reply: expect.objectContaining({ id: rewrite, withdrawn: true, replaces: null }) },
      { type: 'reply', reply: expect.objectContaining({ id: original, rewrittenBy: null }) },
    ]));
    store.close();
  });

  it("rewrites the reply before a moved transcript copy's place, not the one its screen copy rewrote, and logs a withdrawn screen copy", () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const logs: string[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: (line) => logs.push(line), onChange: () => {} });
    const copy = { answers: null, transcriptUuid: null };

    const first = log.publish({ ...copy, text: 'Port 8765.', at: 1, via: 'transcript' });
    const rewrite = log.publish({ ...copy, text: '[rewrite] Port 8799.', at: 2, via: 'screen' });
    expect(store.conversations.reply(first)?.rewrittenBy).toBe(rewrite);

    const second = log.publish({ ...copy, text: 'Port 8770.', at: 3, via: 'transcript' });
    log.publish({ ...copy, text: '[rewrite] Port 8799.', at: 4, via: 'transcript', replaces: rewrite });
    expect(store.conversations.reply(first)?.rewrittenBy).toBeNull();
    expect(store.conversations.reply(second)?.rewrittenBy).toBe(rewrite);
    expect(store.conversations.reply(rewrite)).toMatchObject({ replaces: second, opening: 'Port 8799.', source: 'transcript' });

    log.withdraw(log.publish({ ...copy, text: 'Not a reply.', at: 5, via: 'screen' }));
    expect(logs).toEqual(['session s1: removed a reply read from the screen, because its transcript did not confirm it']);
    store.close();
  });

  it("takes a status from a reply's transcript copy, never its screen copy, and a reply that is only a status rewrites nothing", () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change) => changes.push(change) });
    const copy = { answers: null, transcriptUuid: null };

    const reply = log.publish({ ...copy, text: 'Fixed.\n\n[state]\nAll green.', at: 1, via: 'screen' });
    expect(store.conversations.reply(reply)).toMatchObject({ opening: 'Fixed.', source: 'screen' });
    expect(store.conversations.latestState('s1')).toBeNull();

    log.publish({ ...copy, text: 'Fixed.\n\n[state]\n## Where it stands\n- All green.', at: 100, via: 'transcript', replaces: reply });
    expect(store.conversations.latestState('s1')).toMatchObject({ id: `st-${reply}`, replyId: reply, at: 100, headline: 'Where it stands', body: '- All green.' });
    expect(changes.filter((change) => change.type === 'state')).toHaveLength(1);

    const only = log.publish({ ...copy, text: '[rewrite]\n[state]\nNext: ship it.', at: 200, via: 'transcript' });
    expect(store.conversations.reply(only)).toMatchObject({ opening: '', replaces: null });
    expect(store.conversations.reply(reply)?.rewrittenBy).toBeNull();
    expect(store.conversations.latestState('s1')?.headline).toBe('Next: ship it.');
    store.close();
  });

  it("updates a status in place when a later line of its reply joins it", () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change) => changes.push(change) });
    const copy = { answers: null, transcriptUuid: 'a1', via: 'transcript' as const, at: 1 };

    const reply = log.publish({ ...copy, text: 'Done.\n[state]\nFirst part.' });
    log.publish({ ...copy, text: 'Done.\n[state]\nFirst part.\n\nSecond part.', replaces: reply, transcriptUuid: null, move: false });

    const states = changes.flatMap((change) => (change.type === 'state' ? [change.state] : []));

    expect(states.map((state) => [state.headline, state.body])).toEqual([['First part.', null], ['First part.', 'Second part.']]);
    expect(new Set(states.map((state) => state.id)).size).toBe(1);
    expect(store.conversations.workItemStates(1)).toHaveLength(1);
    store.close();
  });

  it('answers the message a new copy names, keeps the answer and line of the reply a later screen copy updates, and takes those of a transcript copy', () => {
    const store = migrated.open();
    storeOwners(store, [1], { s1: 1 });
    let id = 0;
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: () => {} });

    const reply = log.publish({ text: 'Drawing', at: 1, via: 'screen', answers: 'm-a', transcriptUuid: null });
    log.publish({ text: 'Drawing more', at: 2, via: 'screen', replaces: reply, answers: 'm-b', transcriptUuid: null });
    expect(store.conversations.reply(reply)).toMatchObject({ answers: 'm-a', transcriptUuid: null, at: 1 });

    log.publish({ text: 'Drawn.', at: 3, via: 'transcript', replaces: reply, answers: 'm-b', transcriptUuid: 'a1' });
    log.publish({ text: 'Drawn, joined.', at: 4, via: 'transcript', replaces: reply, answers: 'm-b', transcriptUuid: null, move: false });
    expect(store.conversations.reply(reply)).toMatchObject({ answers: 'm-b', transcriptUuid: 'a1', at: 4, opening: 'Drawn, joined.' });
    store.close();
  });

  it('stores and passes on nothing a read finishes after Delete removed its session', () => {
    const store = migrated.open(); storeOwners(store, [1], { s1: 1 }); let id = 0; const changes: ConversationChange[] = [];
    const log = new ConversationLog('s1', 1, { store: store.conversations, now: () => 1000, newId: () => String(++id), log: () => {}, onChange: (change: ConversationChange) => changes.push(change) });

    store.deleteWorkItem(1);
    log.message('native-1', 'hello', 2, null);
    log.reply('reply-1', 'Done.\n[state]\nReady.\n[artifact: D:/r/report.md]', 3);
    log.note('Settings changed.');

    expect(changes).toEqual([]);
    expect(store.conversations.conversation('s1', null, 100).items).toEqual([]);
    expect(store.conversations.workItemStates(1)).toEqual([]);
    store.close();
  });
});
