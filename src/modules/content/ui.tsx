import { useRef, useState } from 'react';
import { addMonths, monthGrid, startOfMonth } from '@shared/dates';
import { CONTENT_PLATFORMS, CONTENT_STATUSES, type ContentPlatform, type ContentStatus } from '@shared/domain';
import { Badge, Button, Chip, ConfirmButton, DateInput, Drawer, Empty, Field, Input, NumberInput, ScreenHeader, Select, Tabs, Textarea, TimeInput } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatDay, formatMonth, todayKey } from '@renderer/lib/format';
import { useForm } from '@renderer/lib/form';
import { useQuery } from '@renderer/lib/use-query';
import { useRowCursor } from '@renderer/lib/use-row-cursor';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { contentContract, type ContentPost } from './contract';
import { useArrival, useChanged } from '@renderer/lib/use-changed';

const content = api(contentContract);

const statusTone = (s: ContentStatus): 'ok' | 'accent' | 'default' => (s === 'posted' ? 'ok' : s === 'ready' ? 'accent' : 'default');

interface PostForm {
  title: string;
  platform: ContentPlatform;
  status: ContentStatus;
  plannedOn: string | null;
  plannedTime: string | null;
  signalNumber: number | null;
  notes: string;
}

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

function PostDrawer({ open, onClose }: { open: { id: number } | { date: string | null } | null; onClose: () => void }) {
  const id = open && 'id' in open ? open.id : null;
  const detail = useQuery(() => (id ? content.get({ id }) : Promise.resolve(null)), [id], ['content']);
  const form = useForm<PostForm>({ title: '', platform: 'telegram', status: 'idea', plannedOn: null, plannedTime: null, signalNumber: null, notes: '' });
  const post = detail.data;

  // a new post for a day, or a fresh copy of the saved one, fills the form (from the first render on)
  const openChanged = useChanged(open, true);
  const postChanged = useChanged(post?.updatedAt);
  if (openChanged || postChanged) {
    if (open && 'date' in open) form.reset({ title: '', platform: 'telegram', status: 'idea', plannedOn: open.date, plannedTime: null, signalNumber: null, notes: '' });
    else if (post && post.id === id) form.reset({ title: post.title, platform: post.platform, status: post.status, plannedOn: post.plannedOn, plannedTime: post.plannedTime, signalNumber: post.signalNumber, notes: post.notes });
  }

  if (!open) return null;
  const v = form.values;
  const save = async () => {
    try {
      if (id) await content.update({ id, patch: v });
      else {
        await content.create(v);
        onClose();
      }
      notify(ru.common.saved, 'ok');
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
  };
  const fileAction = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));

  return (
    <Drawer
      open
      title={id ? ru.content.post(id) : ru.content.newPost}
      meta={post ? <Badge tone={statusTone(post.status)}>{ru.enums.contentStatus[post.status]}</Badge> : undefined}
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" onClick={() => void save()} disabled={!form.dirty && !!id}>
            {ru.common.save}
          </Button>
          <span className="grow" />
          {id && <ConfirmButton onConfirm={() => fileAction(() => content.remove({ id }).then(onClose))}>{ru.common.delete}</ConfirmButton>}
        </>
      }
    >
      <Field label={ru.content.fields.title} error={form.errors['title']}>
        <Input value={v.title} onChange={(e) => form.set('title', e.target.value)} autoFocus={!id} />
      </Field>
      <div className="grid-2">
        <Field label={ru.content.fields.platform}>
          <Select value={v.platform} options={CONTENT_PLATFORMS.map((p) => ({ value: p, label: ru.enums.contentPlatform[p] ?? p }))} onChange={(p) => form.set('platform', p)} />
        </Field>
        <Field label={ru.content.fields.status}>
          <Select value={v.status} options={CONTENT_STATUSES.map((s) => ({ value: s, label: ru.enums.contentStatus[s] ?? s }))} onChange={(s) => form.set('status', s)} />
        </Field>
      </div>
      <div className="grid-3">
        <Field label={ru.content.fields.plannedOn} error={form.errors['plannedOn']}>
          <DateInput value={v.plannedOn} onChange={(d) => form.set('plannedOn', d || null)} />
        </Field>
        <Field label={ru.content.fields.plannedTime} error={form.errors['plannedTime']}>
          <TimeInput value={v.plannedTime} onChange={(t) => form.set('plannedTime', t || null)} />
        </Field>
        <Field label={ru.content.fields.signalNumber} error={form.errors['signalNumber']}>
          <div className="row">
            <NumberInput value={v.signalNumber} onChange={(n) => form.set('signalNumber', n === null ? null : Math.trunc(n))} />
            <Button small title={ru.content.nextNumber} onClick={() => fileAction(() => content.nextSignalNumber().then((n) => form.set('signalNumber', n)))}>
              +1
            </Button>
          </div>
        </Field>
      </div>
      <Field label={ru.content.fields.notes}>
        <Textarea rows={5} value={v.notes} onChange={(e) => form.set('notes', e.target.value)} />
      </Field>
      {post?.postedAt && <div className="dim mono">&gt; {ru.content.postedAt(formatDateTime(post.postedAt))}</div>}
      {id && (
        <div className="stack stack--tight">
          <div className="row">
            <span className="caps dim">{ru.content.files}</span>
            <Button small onClick={() => fileAction(() => content.attachFiles({ id }))}>
              + {ru.content.attach}
            </Button>
          </div>
          {post?.files.length ? (
            post.files.map((path, index) => (
              <div key={path} className="file-row">
                <span className="truncate grow" title={path}>
                  {fileName(path)}
                </span>
                <Button small onClick={() => fileAction(() => content.openFile({ id, index }))}>
                  {ru.content.openFile}
                </Button>
                <Button small onClick={() => fileAction(() => content.revealFile({ id, index }))}>
                  {ru.content.reveal}
                </Button>
                <Button small variant="ghost" onClick={() => fileAction(() => content.detachFile({ id, index }))}>
                  ✕
                </Button>
              </div>
            ))
          ) : (
            <Empty>{ru.content.noFiles}</Empty>
          )}
        </div>
      )}
    </Drawer>
  );
}

function PostChip({ post, onOpen }: { post: ContentPost; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={cx('post-chip', `post-chip--${post.status}`)}
      title={`${ru.enums.contentPlatform[post.platform]} · ${post.title} · ${ru.enums.contentStatus[post.status]}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      {ru.content.platformShort[post.platform]} {post.plannedTime ? `${post.plannedTime} ` : ''}
      {post.title}
    </button>
  );
}

function ContentScreen({ params }: ScreenProps) {
  const [mode, setMode] = useState<'calendar' | 'list'>('calendar');
  const [month, setMonth] = useState(startOfMonth(todayKey()));
  const [platforms, setPlatforms] = useState<ContentPlatform[]>([]);
  const [open, setOpen] = useState<{ id: number } | { date: string | null } | null>(null);
  const grid = monthGrid(month);
  const range = mode === 'calendar' ? { from: grid[0]!, to: grid[41]! } : {};
  const list = useQuery(() => content.list({ ...range, ...(platforms.length ? { platforms } : {}), unscheduled: true }), [mode, month, platforms.join()], ['content']);
  const today = todayKey();

  if (useArrival(params)) {
    if (params.id !== undefined) setOpen({ id: params.id });
    if (params.action === 'create') setOpen({ date: today });
  }

  const posts = list.data ?? [];
  const byDay = new Map<string, ContentPost[]>();
  for (const post of posts) {
    if (!post.plannedOn) continue;
    byDay.set(post.plannedOn, [...(byDay.get(post.plannedOn) ?? []), post]);
  }
  const unscheduled = posts.filter((p) => !p.plannedOn);
  const nav = useRowCursor(mode === 'list' ? posts.length : 0, { onOpen: (i) => posts[i] && setOpen({ id: posts[i]!.id }) });

  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, mode, ['calendar', 'list']);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader
        title={ru.content.title}
        meta={mode === 'calendar' ? formatMonth(month) : undefined}
        actions={
          <>
            {mode === 'calendar' && (
              <>
                <Button small onClick={() => setMonth(addMonths(month, -1))}>
                  ‹
                </Button>
                <Button small onClick={() => setMonth(startOfMonth(today))}>
                  {ru.content.today}
                </Button>
                <Button small onClick={() => setMonth(addMonths(month, 1))}>
                  ›
                </Button>
              </>
            )}
            <Button onClick={() => setOpen({ date: today })}>+ {ru.content.add}</Button>
          </>
        }
      />
      <div className="screen__toolbar">
        <Tabs
          tabs={[
            { id: 'calendar', label: ru.content.modes['calendar'] ?? '' },
            { id: 'list', label: ru.content.modes['list'] ?? '' },
          ]}
          value={mode}
          onChange={setMode}
        />
        <div className="chips">
          {CONTENT_PLATFORMS.map((p) => (
            <Chip key={p} active={platforms.includes(p)} onClick={() => setPlatforms((v) => (v.includes(p) ? v.filter((x) => x !== p) : [...v, p]))}>
              {ru.enums.contentPlatform[p]}
            </Chip>
          ))}
        </div>
      </div>
      <div key={mode} className={cx('screen__body', mode === 'list' && 'screen__body--flush')} tabIndex={mode === 'list' ? 0 : undefined} onKeyDown={mode === 'list' ? nav.onKeyDown : undefined}>
        {mode === 'calendar' ? (
          <div className="stack">
            <div className="calendar">
              {ru.content.weekdays.map((d) => (
                <div key={d} className="calendar__head">
                  {d}
                </div>
              ))}
              {grid.map((day) => (
                <div
                  key={day}
                  className={cx('calendar__day', day.slice(0, 7) !== month.slice(0, 7) && 'calendar__day--other', day === today && 'calendar__day--today')}
                  onDoubleClick={() => setOpen({ date: day })}
                >
                  <span className="calendar__num">{Number(day.slice(8))}</span>
                  {(byDay.get(day) ?? []).map((post) => (
                    <PostChip key={post.id} post={post} onOpen={() => setOpen({ id: post.id })} />
                  ))}
                </div>
              ))}
            </div>
            {unscheduled.length > 0 && (
              <div className="stack stack--tight">
                <div className="caps dim">{ru.content.unscheduled}</div>
                <div className="row row--wrap">
                  {unscheduled.map((post) => (
                    <PostChip key={post.id} post={post} onOpen={() => setOpen({ id: post.id })} />
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : posts.length === 0 && list.data ? (
          <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
            <Empty>{ru.content.empty}</Empty>
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{ru.content.columns.date}</th>
                <th>{ru.content.columns.time}</th>
                <th>{ru.content.columns.platform}</th>
                <th>{ru.content.columns.title}</th>
                <th>{ru.content.columns.status}</th>
                <th className="num">{ru.content.columns.signal}</th>
              </tr>
            </thead>
            <tbody>
              {posts.map((post, index) => (
                <tr key={post.id} data-row={index} className={cx(nav.cursor === index && 'is-cursor')} onClick={() => { nav.setCursor(index); setOpen({ id: post.id }); }}>
                  <td className="mono">{post.plannedOn ? formatDay(post.plannedOn) : '—'}</td>
                  <td className="mono dim">{post.plannedTime ?? ''}</td>
                  <td>
                    <Badge>{ru.enums.contentPlatform[post.platform]}</Badge>
                  </td>
                  <td>{post.title}</td>
                  <td>
                    <Badge tone={statusTone(post.status)}>{ru.enums.contentStatus[post.status]}</Badge>
                  </td>
                  <td className="num">{post.signalNumber ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <PostDrawer open={open} onClose={() => setOpen(null)} />
    </div>
  );
}

export default defineUi({
  id: 'content',
  title: ru.nav.content,
  sigil: 'fleur',
  Screen: ContentScreen,
  commands: () => [{ id: 'content:new', title: ru.palette.newPost, keywords: 'post пост', run: () => useNav.getState().go('content', { action: 'create' }) }],
});
