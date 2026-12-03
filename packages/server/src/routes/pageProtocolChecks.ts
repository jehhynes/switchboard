/**
 * The views the server sends the web page, checked against the fields the page reads (`@switchboard/protocol`, architecture.md § Conversation API):
 * a server view that no longer carries one of them fails the server's build, so the page's types cannot drift from what the server sends.
 */

import type { ScreenPrompt } from '@switchboard/conversation';
import type * as Page from '@switchboard/protocol';
import type { NativeRequest } from '../conversation/conversationAdapter.js';
import type { ArtifactView, ConversationEntry, MessageView, ReplyView, ScopeView, SessionView, StateView } from '../conversation/conversation.js';
import type { SourceGroup } from '../read-model/listView.js';
import type { CATEGORIES, Entry, HistoryView, Section } from '../read-model/history.js';
import type { PageAction } from '../work-item-actions/pageActions.js';
import type { PageHeader, PageListGroup, PageRow } from '../read-model/pageList.js';
import type { InfoNotice, PageNotice } from '../read-model/notices.js';
import type { ChangeRow, ChangesView, DiffView, FileView } from '../changes/changes.js';

/** `Sent`, which must carry every field `Read` has, with types the page accepts. */
type Carries<Sent extends Read, Read> = Sent;

export type PageProtocolChecks = [
  Carries<SessionView, Page.SessionView>,
  Carries<NativeRequest, Page.NativeRequest>,
  Carries<ConversationEntry, Page.ConversationEntry>,
  Carries<ScopeView, Page.ScopeView>,
  Carries<MessageView, Page.MessageView>,
  Carries<ReplyView, Page.ReplyView>,
  Carries<StateView, Page.StateView>,
  Carries<ArtifactView, Page.ArtifactView>,
  Carries<PageRow, Page.PageRow>,
  Carries<PageAction, Page.PageAction>,
  Carries<PageListGroup, Page.PageGroup>,
  Carries<PageHeader, Page.PageHeader>,
  Carries<PageNotice, Page.PageNotice>,
  Carries<InfoNotice, Page.InfoNotice>,
  Carries<SourceGroup, Page.SourceGroup>,
  Carries<(typeof CATEGORIES)[number], Page.HistoryCategory>,
  Carries<HistoryView, Page.HistoryView>,
  Carries<Section, Page.HistorySection>,
  Carries<Entry, Page.HistoryEntry>,
  Carries<Entry['links'][number], Page.HistoryLink>,
  Carries<ScreenPrompt, Page.ScreenPrompt>,
  Carries<ChangeRow, Page.ChangeRow>,
  Carries<ChangesView & { scopeGen: number }, Page.ChangesList>,
  Carries<DiffView, Page.DiffData>,
  Carries<FileView, Page.FileData>,
];
