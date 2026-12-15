import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { buildVaultGraph, colorGroup, constellation, localGraph, searchVault, type ColorMode, type VaultGraph as Graph } from '@shared/vault';
import { Markdown } from '@renderer/components/Markdown';
import { VaultCanvas, type CanvasEdge, type CanvasNode } from '@renderer/components/VaultCanvas';
import { Button, Empty, Input, Select, Tabs, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useChanged } from '@renderer/lib/use-changed';
import { useQuery } from '@renderer/lib/use-query';
import { useRowCursor } from '@renderer/lib/use-row-cursor';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { notesContract, type VaultNoteMeta } from './contract';
import { useSwapIn } from '@renderer/lib/swap';

const notes = api(notesContract);

const cssVar = (name: string, fallback: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** Colours of the graph come from the tokens, so the theme lab retunes them. */
function readPalette() {
  return {
    groups: ['--frame', '--accent-diamond', '--accent-fleur', '--accent-spade', '--hush', '--accent-ring', '--pulse'].map((v) => cssVar(v, '#8c929c')),
    ghost: cssVar('--glitch', '#9060cc'),
    line: cssVar('--hair-color', '#99a2ad'),
    text: cssVar('--text', '#e8ecf1'),
    dim: cssVar('--dim', '#5c6572'),
    select: cssVar('--chrome-1', '#f4f7fa'),
  };
}

/** `[[a|b]]` → b, `[[a#h]]` → a › h, so the preview reads as text. */
const readable = (md: string): string => md.replace(/!?\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (_m, target: string, heading: string | undefined, alias: string | undefined) => alias || (heading ? `${target} › ${heading}` : target));

function NotePanel({ meta, graph, onOpen, noteByPath }: { meta: VaultNoteMeta; graph: Graph; onOpen: (id: string) => void; noteByPath: Map<string, VaultNoteMeta> }) {
  const file = useQuery(() => notes.vaultRead({ path: meta.path }), [meta.path, meta.mtimeMs], []);
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  // the text being edited; null = untouched, so the file's own text shows (and follows reloads)
  const [edited, setEdited] = useState<string | null>(null);
  const draft = edited ?? file.data?.content ?? '';
  const dirty = edited !== null;
  const [stale, setStale] = useState(false);
  const go = useNav((s) => s.go);

  const save = useCallback(async () => {
    if (!file.data || !dirty) return;
    try {
      const result = await notes.vaultWrite({ path: meta.path, content: draft, baseMtimeMs: file.data.mtimeMs });
      setEdited(null);
      setStale(false);
      file.reload();
      notify(ru.vault.saved(result.backup), 'ok');
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error as { code: string }).code === 'CONFLICT') setStale(true);
      notify(errorText(error), 'warn');
    }
  }, [file, dirty, draft, meta.path]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'ы') && mode === 'edit') {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, save]);

  const backlinks = graph.backlinks[meta.path] ?? [];
  const outlinks = graph.outlinks[meta.path] ?? [];
  const label = (id: string): string => noteByPath.get(id)?.title ?? id.replace(/^ghost:/, '');
  const modeRef = useRef<HTMLDivElement>(null);
  useSwapIn(modeRef, mode, ['view', 'edit']);

  return (
    <div className="vault__panel">
      <div className="vault__phead">
        <div className="vault__ptitle truncate" title={meta.path}>
          {meta.title}
        </div>
        <div className="dim mono truncate">{meta.path}</div>
        <div className="row row--wrap">
          {ru.vault.zone[meta.zone] && <span className="badge">{ru.vault.zone[meta.zone]}</span>}
          {meta.tags.map((t) => (
            <span key={t} className="badge">
              #{t}
            </span>
          ))}
          {meta.desk.map((d) => {
            const [type, id] = d.split(':') as [string, string];
            const screen = type === 'lead' ? 'leads' : type === 'project' ? 'projects' : type === 'task' ? 'tasks' : 'projects';
            return (
              <button key={d} type="button" className="badge badge--accent vault__desk" title={ru.vault.deskLinks} onClick={() => go(screen, { id: Number(id), ...(type === 'client' ? { tab: 'clients' } : {}) })}>
                {ru.vault.desk[type] ?? type} #{id}
              </button>
            );
          })}
        </div>
      </div>
      <Tabs
        tabs={[
          { id: 'view', label: ru.vault.view },
          { id: 'edit', label: ru.vault.edit },
        ]}
        value={mode}
        onChange={setMode}
      />
      <div className="vault__pbody" ref={modeRef}>
        {file.error ? (
          <div className="err mono">{errorText(file.error)}</div>
        ) : mode === 'view' ? (
          <Markdown source={readable(file.data?.content ?? '')} />
        ) : (
          <>
            <Textarea className="vault__editor" mono value={draft} onChange={(e) => setEdited(e.target.value)} />
            <div className="row">
              <Button variant="primary" small disabled={!dirty} onClick={() => void save()}>
                {ru.vault.save}
              </Button>
              {stale && (
                <Button small onClick={() => { setEdited(null); setStale(false); file.reload(); }}>
                  {ru.vault.reload}
                </Button>
              )}
              <span className="dim mono">{dirty ? '●' : ''}</span>
            </div>
            {stale && <div className="mono">{ru.vault.conflict}</div>}
          </>
        )}
      </div>
      <div className="vault__links">
        <div className="caps dim">{ru.vault.backlinks} · {backlinks.length}</div>
        {backlinks.length === 0 ? <div className="dim mono">{ru.vault.noBacklinks}</div> : backlinks.map((id) => (
          <button key={id} type="button" className="vault__link" onClick={() => onOpen(id)}>
            {label(id)}
          </button>
        ))}
        <div className="caps dim">{ru.vault.outgoing} · {outlinks.length}</div>
        {outlinks.map((id) => (
          <button key={id} type="button" className={cx('vault__link', id.startsWith('ghost:') && 'is-ghost')} onClick={() => onOpen(id)}>
            {label(id)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Memory = the user's vault as a graph: local around the selected note by default, or the whole constellation. */
export function VaultGraphView({ focus }: { focus: string | null }) {
  const status = useQuery(() => notes.vaultStatus(), [], ['settings']);
  const scan = useQuery(() => notes.vaultScan(), [status.data?.path], ['vault', 'notes', 'settings']);
  const metas = useMemo(() => scan.data?.notes ?? [], [scan.data]);
  const graph = useMemo(() => buildVaultGraph(metas), [metas]);
  const noteByPath = useMemo(() => new Map(metas.map((n) => [n.path, n])), [metas]);

  // the note asked for; when it is gone (or none was asked) the best-connected note is shown
  const [picked, setSelected] = useState<string | null>(focus);
  const [depth, setDepth] = useState(1);
  const [global, setGlobal] = useState(false);
  const [color, setColor] = useState<ColorMode>('folder');
  const [ghosts, setGhosts] = useState(true);
  const [folder, setFolder] = useState('');
  const [q, setQ] = useState('');
  const [asList, setAsList] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const canvasEl = useRef<HTMLCanvasElement>(null);
  const canvas = useRef<VaultCanvas | null>(null);

  if (useChanged(focus) && focus) {
    setSelected(focus);
    setGlobal(false);
  }

  // the best-connected note is where the picture starts
  const best = useMemo(() => [...graph.nodes].filter((n) => n.type === 'note').sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id))[0]?.id ?? null, [graph]);
  const selected = picked && (noteByPath.has(picked) || picked.startsWith('ghost:')) ? picked : best;

  const hits = useMemo(() => searchVault(metas, q), [metas, q]);
  const folders = useMemo(() => [...new Set(metas.map((n) => n.folder.split('/')[0] ?? ''))].sort(), [metas]);

  const shown = useMemo(() => {
    if (global) {
      const c = constellation(graph);
      return {
        nodes: c.nodes.map<CanvasNode>((s) => ({ id: s.id, label: s.label, group: s.id, ghost: false, degree: s.count + s.ghosts, hot: false, star: true })),
        edges: c.edges.map<CanvasEdge>((e) => ({ a: e.a, b: e.b, weight: e.weight })),
      };
    }
    if (!selected) return { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] };
    const local = localGraph(graph, selected, depth);
    const keep = new Set(local.nodes.filter((n) => (ghosts || n.type !== 'ghost') && (!folder || n.type === 'ghost' || n.folder.split('/')[0] === folder || n.id === selected)).map((n) => n.id));
    return {
      nodes: local.nodes.filter((n) => keep.has(n.id)).map<CanvasNode>((n) => ({ id: n.id, label: n.label, group: colorGroup(n, color), ghost: n.type === 'ghost', degree: n.degree, hot: hits.has(n.id) })),
      edges: local.edges.filter((e) => keep.has(e.a) && keep.has(e.b)),
    };
  }, [graph, global, selected, depth, ghosts, folder, color, hits]);

  const empty = metas.length === 0;
  const select = useEffectEvent((id: string) => {
    if (global) {
      // a star: continue with the best-connected note of that folder
      const best = metas.filter((n) => (n.folder || '/') === id).map((n) => ({ n, d: graph.nodes.find((x) => x.id === n.path)?.degree ?? 0 })).sort((a, b) => b.d - a.d)[0];
      setGlobal(false);
      if (best) setSelected(best.n.path);
      return;
    }
    setSelected(id);
  });

  useEffect(() => {
    const el = canvasEl.current;
    if (!el || asList || empty) return;
    const c = new VaultCanvas(el, readPalette(), {
      onHover: (id, at) => setHover(id && at ? { id, x: at.x, y: at.y } : null),
      onSelect: (id) => select(id),
    });
    c.setReduced(document.documentElement.dataset['motion'] === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches);
    canvas.current = c;
    c.resize();
    const observer = new ResizeObserver(() => c.resize());
    observer.observe(el);
    return () => {
      observer.disconnect();
      c.dispose();
      canvas.current = null;
    };
  }, [asList, empty]);

  useEffect(() => {
    canvas.current?.setGraph(shown.nodes, shown.edges, global ? 'global' : (selected ?? 'none'));
  }, [shown, global, selected, asList]);
  useEffect(() => {
    canvas.current?.setSelected(selected);
  }, [selected, shown]);
  useEffect(() => {
    canvas.current?.setPalette(readPalette());
  }, [color]);

  const chosen = selected ? noteByPath.get(selected) : undefined;
  const hoverMeta = hover ? noteByPath.get(hover.id) : undefined;
  const hoverNode = hover ? graph.nodes.find((n) => n.id === hover.id) : undefined;

  const pickVault = async () => {
    try {
      await notes.vaultChoose();
      status.reload();
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const createNote = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const { path } = await notes.vaultCreate({ name, content: `# ${name}\n\n` });
      setCreating(false);
      setNewName('');
      scan.reload();
      setSelected(path);
      notify(ru.vault.created(path), 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const rows = [...metas].sort((a, b) => (graph.nodes.find((n) => n.id === b.path)?.degree ?? 0) - (graph.nodes.find((n) => n.id === a.path)?.degree ?? 0));
  const nav = useRowCursor(rows.length, { onOpen: (i) => rows[i] && (setSelected(rows[i]!.path), setAsList(false)) });

  if (status.data && !status.data.exists) {
    return (
      <div className="vault__empty">
        <Empty>{status.data.path ? ru.vault.notFound : ru.vault.notSet}</Empty>
        <div className="row">
          <Button variant="primary" onClick={() => void pickVault()}>
            {ru.vault.choose}
          </Button>
          <Button onClick={() => useNav.getState().go('settings', { tab: 'reverse' })}>{ru.vault.toSettings}</Button>
        </div>
      </div>
    );
  }
  if (scan.data && metas.length === 0) {
    return (
      <div className="vault__empty">
        <Empty>{ru.vault.emptyClosed}</Empty>
        <div className="row">
          <Button variant="primary" onClick={() => useNav.getState().go('settings', { tab: 'reverse' })}>
            {ru.vault.toSettings}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="vault">
      <div className="vault__toolbar">
        <Input style={{ width: 220 }} placeholder={ru.vault.search} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="row">
          <Button small variant={global ? 'ghost' : 'default'} onClick={() => setGlobal(false)}>
            {ru.vault.modeLocal}
          </Button>
          <Button small variant={global ? 'default' : 'ghost'} onClick={() => setGlobal(true)}>
            {ru.vault.modeGlobal}
          </Button>
        </div>
        <label className="vault__range" title={ru.vault.depth}>
          <span>{ru.vault.depth}</span>
          <input type="range" min={1} max={3} step={1} value={depth} disabled={global} onChange={(e) => setDepth(Number(e.target.value))} />
          <b>{depth}</b>
        </label>
        <Select value={color} options={(['folder', 'tag', 'type'] as const).map((c) => ({ value: c, label: ru.vault.color[c] ?? c }))} onChange={(c) => setColor(c)} style={{ width: 120 }} />
        <Select value={folder} options={[{ value: '', label: ru.vault.allFolders }, ...folders.filter(Boolean).map((f) => ({ value: f, label: f }))]} onChange={setFolder} style={{ width: 140 }} />
        <Toggle checked={ghosts} onChange={setGhosts} label={ru.vault.ghosts} />
        <span className="grow" />
        {creating ? (
          <Input
            autoFocus
            style={{ width: 200 }}
            placeholder={ru.vault.newNotePlaceholder}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createNote();
              if (e.key === 'Escape') setCreating(false);
            }}
            onBlur={() => !newName && setCreating(false)}
          />
        ) : (
          <Button small variant="ghost" onClick={() => (status.data?.systemFolder ? setCreating(true) : notify(ru.vault.newNoteNoFolder, 'warn'))}>
            {ru.vault.newNote}
          </Button>
        )}
        <span className="dim mono">{ru.vault.stats(metas.length, graph.edges.length, graph.nodes.filter((n) => n.type === 'ghost').length)}</span>
        <Button small variant="ghost" onClick={() => setAsList((v) => !v)}>
          {asList ? ru.vault.graph : ru.vault.list}
        </Button>
        <Button small variant="ghost" onClick={() => scan.reload()}>
          {ru.vault.refresh}
        </Button>
      </div>
      {scan.data?.truncated && <div className="dim mono vault__note">{ru.vault.truncated}</div>}
      <div className="vault__main">
        <div className="vault__stage">
          {asList ? (
            <div className="vault__list" tabIndex={0} onKeyDown={nav.onKeyDown}>
              <table className="table">
                <thead>
                  <tr>
                    <th>{ru.vault.columns.name}</th>
                    <th>{ru.vault.columns.folder}</th>
                    <th className="num">{ru.vault.columns.links}</th>
                    <th>{ru.vault.columns.tags}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((n, i) => (
                    <tr key={n.path} data-row={i} className={cx(nav.cursor === i && 'is-cursor', selected === n.path && 'is-selected')} onClick={() => { nav.setCursor(i); setSelected(n.path); setAsList(false); }}>
                      <td>{n.title}</td>
                      <td className="mono dim">{n.folder}</td>
                      <td className="num">{graph.nodes.find((x) => x.id === n.path)?.degree ?? 0}</td>
                      <td className="mono dim">{n.tags.map((t) => `#${t}`).join(' ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              <canvas ref={canvasEl} className="vault__canvas" />
              <div className="vault__hint dim mono">{ru.vault.pinHint}</div>
              {hover && hoverNode && (
                <div className="vault__card" style={{ left: Math.min(hover.x + 14, 9999), top: hover.y + 14 }}>
                  <b>{hoverNode.label}</b>
                  {hoverMeta ? (
                    <>
                      <div className="dim mono">{hoverMeta.path}</div>
                      {hoverMeta.tags.length > 0 && <div className="mono">{hoverMeta.tags.map((t) => `#${t}`).join(' ')}</div>}
                      <div>{hoverMeta.excerpt || '—'}</div>
                    </>
                  ) : (
                    <div className="dim mono">{hoverNode.type === 'ghost' ? ru.vault.ghostNote : ''}</div>
                  )}
                  <div className="dim mono">{hoverNode.degree} links</div>
                </div>
              )}
            </>
          )}
        </div>
        <aside className="vault__side">
          {chosen ? (
            <NotePanel key={chosen.path} meta={chosen} graph={graph} noteByPath={noteByPath} onOpen={(id) => setSelected(id)} />
          ) : selected?.startsWith('ghost:') ? (
            <div className="vault__panel">
              <div className="vault__ptitle">{selected.replace('ghost:', '')}</div>
              <div className="dim mono">{ru.vault.ghostNote}</div>
              <div className="vault__links">
                <div className="caps dim">{ru.vault.backlinks} · {(graph.backlinks[selected] ?? []).length}</div>
                {(graph.backlinks[selected] ?? []).map((id) => (
                  <button key={id} type="button" className="vault__link" onClick={() => setSelected(id)}>
                    {noteByPath.get(id)?.title ?? id}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <Empty>{ru.vault.select}</Empty>
          )}
        </aside>
      </div>
    </div>
  );
}
