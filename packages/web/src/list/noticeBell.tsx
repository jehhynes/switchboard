// The list header's bell (architecture.md § Web page, List header): the server's notices, each with its time, its action and, where the server
// allows it, ×.
import type { NoticeAction, PageHeader, PageNotice } from '@switchboard/shared/routes/listHeaderRoutes';
import { timeAgo, timeAt } from '@switchboard/shared/time';
import { fullTime } from '../shell/formatTime.js';
import { Menu } from '../shell/menu.js';

/** The notice actions only this computer's page runs (architecture.md § Remote access); a paired device's page leaves their buttons out. */
const LOCAL_ACTIONS: ReadonlySet<NoticeAction['kind']> = new Set(['settings', 'holder-restart']);

/** A notice's action as this page offers it, or null where it offers none. */
export function noticeAction(notice: PageNotice, local: boolean): NoticeAction | null {
  return notice.action === undefined || (!local && LOCAL_ACTIONS.has(notice.action.kind)) ? null : notice.action;
}

/** When a notice first showed, as the bell lists it: how long ago (`timeAgo`) within a day, else when (`timeAt`). */
export function noticeTime(at: number, now: number): string {
  return now - at < 24 * 60 * 60_000 ? timeAgo(Math.min(at, now), now) : timeAt(at, now);
}

/** Whether the bell shows: while an action notice is there; a transient notice is listed but not counted. */
export function bellShows(header: PageHeader | null): boolean {
  return (header?.notices ?? []).some((one) => one.class === 'action');
}

export interface NoticeBellProps {
  header: PageHeader | null;
  /** Whether the page is this computer's, which runs every notice's action. */
  local: boolean;
  now: number;
  /** A notice's action, which this page offers; the notices close first. */
  act(action: NoticeAction): void;
  /** × on the notice `id`, or Dismiss all with null, which closes the notices. */
  dismiss(id: string | null): void;
}

/**
 * The bell, with the count of action notices; it opens the notices, then Dismiss all, as a menu (menu.tsx) that holds no menu rows. Nothing while
 * no action notice is there.
 */
export function NoticeBell({ header, local, now, act, dismiss }: NoticeBellProps) {
  const notices = header?.notices ?? [];
  const count = notices.filter((one) => one.class === 'action').length;

  if (count === 0) {
    return null;
  }

  const label = `Notices: ${count}`;

  return (
    <Menu
      class="menu-anchor notice-anchor"
      attrs={{ 'data-key': 'notices' }}
      button={(open, toggle) => (
        <button type="button" class="icon notice-bell" data-action="list-notices" aria-haspopup="dialog" aria-expanded={open} title={label} aria-label={label} onClick={toggle}>
          <span class="codicon codicon-bell" aria-hidden="true"></span>
          <span class="notice-count" aria-hidden="true">
            {count}
          </span>
        </button>
      )}
    >
      {(close) => (
        <div class="glass menu notice-panel" role="dialog" aria-label="Notices">
          <div class="notice-head">
            <span class="codicon codicon-bell" aria-hidden="true"></span>
            <h2 class="notice-title">Notices</h2>
            {notices.some((one) => one.dismissible) ? (
              <button type="button" class="notice-link" data-action="list-notice-dismiss-all"
                onClick={() => {
                  close();
                  dismiss(null);
                }}
              >
                Dismiss all
              </button>
            ) : null}
          </div>
          <ul class="notice-list">
            {notices.map((notice) => {
              const action = noticeAction(notice, local);

              return (
                <li key={notice.id} class={`notice ${notice.class}`} data-id={notice.id}>
                  <span class={`codicon codicon-${notice.class === 'transient' ? 'sync' : 'warning'} notice-icon`} aria-hidden="true"></span>
                  <div class="notice-body">
                    <p class="notice-text">{notice.text}</p>
                    <p class="notice-meta">
                      <time dateTime={new Date(notice.at).toISOString()} title={fullTime(notice.at)}>
                        {noticeTime(notice.at, now)}
                      </time>
                      {action === null ? null : (
                        <button type="button" class="notice-link" data-action="list-notice-action" data-id={notice.id} data-kind={action.kind}
                          onClick={() => {
                            close();
                            act(action);
                          }}
                        >
                          {action.label}
                        </button>
                      )}
                    </p>
                  </div>
                  {notice.dismissible ? (
                    <button type="button" class="icon dismiss" data-action="list-notice-dismiss" data-id={notice.id} title="Dismiss" aria-label="Dismiss" onClick={() => dismiss(notice.id)}>
                      <span class="codicon codicon-close" aria-hidden="true"></span>
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Menu>
  );
}
