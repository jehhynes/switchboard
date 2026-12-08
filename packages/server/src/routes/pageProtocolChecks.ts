/**
 * The views the server sends the web page, checked against the fields the page reads (core's routes/, architecture.md § Conversation API):
 * a server view that no longer carries one of them fails the server's build, so the page's types cannot drift from what the server sends.
 */

import type { NativeRequest } from '@switchboard/core';
import type { ChangeRow as WireChangeRow, ChangesList as WireChangesList, DiffData as WireDiffData, FileData as WireFileData } from '@switchboard/shared/routes/changeRoutes';
import type { MessageView as WireMessageView, ReplyView as WireReplyView, StateView as WireStateView } from '@switchboard/shared/routes/conversationRoutes';
import type { ArtifactView as WireArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { HistoryCategory as WireHistoryCategory, HistoryEntry as WireHistoryEntry, HistoryLink as WireHistoryLink, HistorySection as WireHistorySection, HistoryView as WireHistoryView } from '@switchboard/shared/routes/historyRoutes';
import type { InfoNotice as WireInfoNotice, PageGroup as WirePageGroup, PageHeader as WirePageHeader, PageNotice as WirePageNotice, PageRow as WirePageRow, SourceGroup as WireSourceGroup } from '@switchboard/shared/routes/listHeaderRoutes';
import type { ScopeView as WireScopeView, WorkItemEntry as WireWorkItemEntry } from '@switchboard/shared/routes/selectionRoutes';
import type { NativeRequest as WireNativeRequest, SessionView as WireSessionView } from '@switchboard/shared/routes/sessionRoutes';
import type { ArtifactView, MessageView, ReplyView, ScopeView, SessionView, StateView, WorkItemEntry } from '../conversation/conversation.js';
import type { PageHeader, PageListGroup, PageRow, SourceGroup } from '../read-model/readModel.js';
import type { CATEGORIES, Entry, HistoryView, Section } from '../read-model/history.js';
import type { InfoNotice, PageNotice } from '../read-model/notices.js';
import type { ChangeRow, ChangesView, DiffView, FileView } from '../changes/changes.js';

/** `Sent`, which must carry every field `Read` has, with types the page accepts. */
type Carries<Sent extends Read, Read> = Sent;

export type PageProtocolChecks = [
  Carries<SessionView, WireSessionView>,
  Carries<NativeRequest, WireNativeRequest>,
  Carries<WorkItemEntry, WireWorkItemEntry>,
  Carries<ScopeView, WireScopeView>,
  Carries<MessageView, WireMessageView>,
  Carries<ReplyView, WireReplyView>,
  Carries<StateView, WireStateView>,
  Carries<ArtifactView, WireArtifactView>,
  Carries<PageRow, WirePageRow>,
  Carries<PageListGroup, WirePageGroup>,
  Carries<PageHeader, WirePageHeader>,
  Carries<PageNotice, WirePageNotice>,
  Carries<InfoNotice, WireInfoNotice>,
  Carries<SourceGroup, WireSourceGroup>,
  Carries<(typeof CATEGORIES)[number], WireHistoryCategory>,
  Carries<HistoryView, WireHistoryView>,
  Carries<Section, WireHistorySection>,
  Carries<Entry, WireHistoryEntry>,
  Carries<Entry['links'][number], WireHistoryLink>,
  Carries<ChangeRow, WireChangeRow>,
  Carries<ChangesView & { scopeGen: number }, WireChangesList>,
  Carries<DiffView, WireDiffData>,
  Carries<FileView, WireFileData>,
];
