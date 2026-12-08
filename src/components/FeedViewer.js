import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import useLiveFeed from '../hooks/useLiveFeed';
import useFolderChat from '../hooks/useFolderChat';
import useFolderPractice from '../hooks/useFolderPractice';
import useDropboxFeed from '../hooks/useDropboxFeed';
import useReadAloud from '../hooks/useReadAloud';
import { changedPaths, childFolders, filterFeed, folderOf, scopeItems, scopeTrail, sortItems } from '../utils/feedUtils';
import { CHAT_MARKER, visibleChatMarkdown } from '../utils/chatUtils';
import { selectionText } from '../utils/selectionUtils';
import FeedMarkdown from './FeedMarkdown';
import FeedChat from './FeedChat';
import FeedPractice from './FeedPractice';
import FeedFileList, { CHAT_PAGES } from './FeedFileList';
import { WORKSHEET_MARKER } from '../utils/worksheetUtils';
import './FeedViewer.css';

const FILTERS = [['all', 'Everything'], ['note', 'Notes'], ['pdf', 'PDFs'], ['image', 'Images'], ['video', 'Videos'], ['audio', 'Audio']];
const LABELS = { note: 'Note', image: 'Image', video: 'Video', audio: 'Audio' };

// The drill-down scope travels in the URL, so a folder stays bookmarkable and survives a reload.
function readScope() {
  return (new URLSearchParams(window.location.search).get('p') || '').replace(/^\/+|\/+$/g, '');
}

function Note({ item, formatted }) {
  return formatted && item.text
    ? <FeedMarkdown text={item.text} plainText={!/\.(md|markdown)$/i.test(item.name)} />
    : <div className="feed-plain-text">{visibleChatMarkdown(item.text || '') || (!item.error && <span className="feed-muted">Empty note</span>)}</div>;
}

function NoteWarnings({ item }) {
  return <>
    {item.truncated && <p className="feed-file-warning">Preview limited. Open the original for the full note.</p>}
    {item.error && <p className="feed-file-warning">{item.error}</p>}
  </>;
}

function Media({ item, onExpand }) {
  const container = useRef(null);
  const video = useRef(null);
  // Audio is a playlist: its player exists as soon as the card does (so "continue to next" can
  // always find it), and it keeps playing when scrolled off screen or when the tab is hidden.
  const audio = item.type === 'audio';
  const [nearby, setNearby] = useState(audio);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [item.url]);
  useEffect(() => {
    if (audio) return undefined;
    if (!window.IntersectionObserver) { setNearby(true); return; }
    const load = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNearby(true);
    }, { rootMargin: '500px' });
    const pause = new IntersectionObserver(entries => {
      if (!entries[0].isIntersecting) video.current?.pause();
    });
    load.observe(container.current);
    pause.observe(container.current);
    return () => { load.disconnect(); pause.disconnect(); };
  }, [audio]);
  useEffect(() => {
    if (audio) return undefined;
    const pauseHidden = () => { if (document.hidden) video.current?.pause(); };
    document.addEventListener('visibilitychange', pauseHidden);
    return () => document.removeEventListener('visibilitychange', pauseHidden);
  }, [audio]);
  // One thing plays at a time: starting any audio or video pauses every other player in the feed.
  const pauseOthers = () => {
    const scope = container.current?.closest('.feed-app') || document;
    scope.querySelectorAll('video, audio').forEach(other => { if (other !== video.current) other.pause(); });
  };
  const player = item.type === 'audio'
    ? <audio ref={video} src={item.url} controls preload="metadata" aria-label={item.name} onPlay={pauseOthers} onError={() => setFailed(true)} />
    : <video ref={video} src={item.url} controls playsInline preload="metadata" aria-label={item.name} onPlay={pauseOthers} onError={() => setFailed(true)} />;
  return <div className="feed-media" ref={container}>
    {failed ? <div className="feed-media-error">Chrome could not display this {item.type}. <a href={item.url} target="_blank" rel="noreferrer">Open original file</a></div>
      : nearby && (item.type === 'image'
        ? <button className="feed-image-button" onClick={() => onExpand(item)} aria-label={`Enlarge ${item.name}`}><img src={item.url} alt={item.name} loading="lazy" onError={() => setFailed(true)} /></button>
        : player)}
  </div>;
}

// The filename in the card header doubles as the rename control.
function FileName({ item, onRename, as: Tag = 'h2' }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async event => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await onRename(item, draft);
      setEditing(false);
      setError('');
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  };
  if (!editing) {
    return <Tag className="feed-file-name">
      <button type="button" title={`Rename ${item.name}`} onClick={() => { setDraft(item.name); setError(''); setEditing(true); }}>{item.name}</button>
    </Tag>;
  }
  return <form className="feed-rename" onSubmit={submit}>
    <input autoFocus value={draft} disabled={busy} aria-label={`New name for ${item.name}`} spellCheck="false"
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setEditing(false); setError(''); } }} />
    <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save name'}</button>
    <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>Cancel</button>
    {error && <p className="feed-file-warning" role="alert">{error}</p>}
  </form>;
}

const FeedCard = memo(function FeedCard({ item, onExpand, formatted, chat, practice, onRename, onOpen, expandAll, expandEpoch }) {
  const [expanded, setExpanded] = useState(expandAll);
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const copyTimer = useRef(null);
  const cardRef = useRef(null);
  const collapseScroll = useRef(false);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  // Follow the navbar's Expand all / Collapse all (each click bumps expandEpoch); a card's own button still wins afterwards.
  useEffect(() => { setExpanded(expandAll); }, [expandAll, expandEpoch]);
  useLayoutEffect(() => {
    if (!collapseScroll.current) return;
    collapseScroll.current = false;
    const card = cardRef.current;
    const scroller = card?.closest('.feed-scroll');
    if (card && scroller && card.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
      card.scrollIntoView?.({ block: 'start' });
    }
  }, [expanded]);
  // Open the file the way double-clicking it would: Typora for Markdown, Word for DOCX, Preview for a PDF.
  const openInApp = async options => {
    if (opening) return;
    setOpening(true);
    try {
      await (options ? onOpen(item, options) : onOpen(item));
      setOpenError('');
    } catch (problem) { setOpenError(problem.message); }
    finally { setOpening(false); }
  };
  const openButton = <button disabled={opening} title={`Open ${item.name} in the app this Mac uses for it`} onClick={() => openInApp()}>{opening ? 'Opening…' : 'Open in app'}</button>;
  const editable = /\.(txt|md|markdown)$/i.test(item.name);
  const editButton = editable && <button disabled={opening} title={`Edit ${item.name} in CotEditor`} onClick={() => openInApp({ editor: true })}>Edit in CotEditor</button>;
  const openFailure = openError && <p className="feed-file-warning" role="alert">{openError}</p>;
  if (item.type === 'pdf') {
    return <article ref={cardRef} className="feed-card" data-feed-path={item.path}>
      <a className="feed-pdf-link" href={item.url} target="_blank" rel="noreferrer" aria-label={`Open PDF ${item.path} in a new tab or window`}>
        <span className="feed-file-icon feed-file-icon--pdf" aria-hidden="true">PDF</span>
        <span className="feed-pdf-path">{item.path}</span><span aria-hidden="true">↗</span>
      </a>
      <footer className="feed-pdf-rename"><FileName item={item} onRename={onRename} as="div" /><div className="feed-card-actions">{openButton}</div></footer>
      {openFailure}
    </article>;
  }
  const date = new Date(item.modified);
  const longNote = (item.text || '').length > 600 || (item.text || '').split('\n').length > 10;
  const tags = [...new Set((item.text || '').match(/#[\p{L}\p{N}_-]+/gu) || [])].slice(0, 8);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(visibleChatMarkdown(item.text || ''));
      setCopied(true);
      copyTimer.current = setTimeout(() => setCopied(false), 1600);
    } catch { setCopied(false); }
  };
  return <article ref={cardRef} className="feed-card" data-feed-path={item.path}>
    <header className="feed-card-heading">
      <span className={`feed-file-icon feed-file-icon--${item.type}`} aria-hidden="true">{item.type === 'note' ? 'Aa' : item.type === 'image' ? '▧' : item.type === 'audio' ? '♪' : '▶'}</span>
      <div><FileName item={item} onRename={onRename} /><p title={item.path}>{item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) + ' · ' : ''}{LABELS[item.type]} <span aria-hidden="true">·</span> <time dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, {date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time></p></div>
    </header>
    {item.type === 'note'
      ? <><div className={`feed-note${longNote && !expanded ? ' feed-note--clipped' : ''}`} onMouseUp={event => chat.capture(event, item)} onKeyUp={event => chat.capture(event, item)}><Note item={item} formatted={formatted} /></div>
        <NoteWarnings item={item} />
        <footer className={`feed-card-footer${longNote && expanded ? ' feed-card-footer--sticky' : ''}`}><div className="feed-tags">{tags.map(tag => <span key={tag}>{tag}</span>)}</div><div className="feed-card-actions">
          {longNote && <button onClick={() => { if (expanded) collapseScroll.current = true; setExpanded(value => !value); }}>{expanded ? 'Collapse' : 'Read more'}</button>}
          {openButton}{editButton}<button onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          <button disabled={chat.busy || chat.saving || !item.text?.trim()} onClick={() => chat.add(item)}>Add note</button>
          <button disabled={chat.busy || chat.saving || !item.text?.trim()} title="Open Context & chat with only this note checked" onClick={() => chat.focus(item)}>Ask about this</button>
          {chat.selection?.path === item.path && <button disabled={chat.busy || chat.saving} onClick={() => chat.add(item, chat.selection.text)}>Add selection</button>}
          {(item.chat || item.text?.startsWith(CHAT_MARKER)) && <button disabled={chat.busy || chat.saving} onClick={() => chat.load(item)}>Continue chat</button>}
          {(item.worksheet || item.text?.startsWith(WORKSHEET_MARKER)) && <button disabled={practice.busy || practice.saving} onClick={() => practice.load(item)}>Continue practice</button>}
        </div></footer>{openFailure}</>
      : <><Media item={item} onExpand={onExpand} />
        <footer className="feed-card-footer"><div className="feed-tags" />
          <div className="feed-card-actions">{item.type === 'image' && <button onClick={() => onExpand(item)}>Enlarge here</button>}{openButton}</div>
        </footer>{openFailure}</>}
  </article>;
});

const SLIDESHOW_INTERVALS = [3, 5, 10];

function readSlideshowSeconds() {
  const saved = Number(localStorage.getItem('feed-slideshow-seconds'));
  return SLIDESHOW_INTERVALS.includes(saved) ? saved : 5;
}

// The dialog is the image lightbox and slideshow; notes open in their own app instead.
function PreviewDialog({ images, initialPath, initialPlaying, onClose }) {
  const dialog = useRef(null);
  const touchStart = useRef(null);
  const [playing, setPlaying] = useState(initialPlaying);
  const [seconds, setSeconds] = useState(readSlideshowSeconds);
  const [hidden, setHidden] = useState(() => document.hidden);
  const [fullscreen, setFullscreen] = useState(false);
  const [stepEpoch, setStepEpoch] = useState(0);
  const [cursor, setCursor] = useState(() => {
    const index = Math.max(0, images.findIndex(image => image.path === initialPath));
    return { index, path: images[index]?.path ?? initialPath };
  });

  // Follow the current image by path across list refreshes; fall back to a clamped index if removed.
  const found = images.findIndex(image => image.path === cursor.path);
  const activeIndex = found >= 0 ? found : Math.min(cursor.index, Math.max(0, images.length - 1));
  const item = images[activeIndex];

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    return () => {
      if (document.fullscreenElement === element) Promise.resolve(document.exitFullscreen?.()).catch(() => {});
      element?.close();
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    if (!images.length) {
      closeRef.current(null);
      return;
    }
    if (item && (cursor.index !== activeIndex || cursor.path !== item.path)) {
      setCursor({ index: activeIndex, path: item.path });
    }
  }, [images.length, activeIndex, item, cursor.index, cursor.path]);

  useEffect(() => {
    localStorage.setItem('feed-slideshow-seconds', String(seconds));
  }, [seconds]);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    const onFullscreen = () => setFullscreen(document.fullscreenElement === dialog.current);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, []);

  const step = delta => {
    if (!images.length) return;
    const next = (activeIndex + delta + images.length) % images.length;
    setCursor({ index: next, path: images[next].path });
    setStepEpoch(epoch => epoch + 1);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  const toggleFullscreen = () => {
    const element = dialog.current;
    if (!element) return;
    const result = document.fullscreenElement === element ? document.exitFullscreen?.() : element.requestFullscreen?.();
    Promise.resolve(result).catch(() => {});
  };
  const fullscreenRef = useRef(toggleFullscreen);
  fullscreenRef.current = toggleFullscreen;

  useEffect(() => {
    if (!playing || hidden || images.length < 2) return undefined;
    const timer = setTimeout(() => stepRef.current(1), seconds * 1000);
    return () => clearTimeout(timer);
  }, [playing, hidden, seconds, activeIndex, stepEpoch, images.length]);

  useEffect(() => {
    if (images.length < 2) return;
    const next = images[(activeIndex + 1) % images.length];
    if (next?.url) new Image().src = next.url;
  }, [images, activeIndex]);

  useEffect(() => {
    const onKeyDown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      const target = event.target;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName) || target?.isContentEditable) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepRef.current(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepRef.current(1);
      } else if (event.key === ' ') {
        event.preventDefault();
        setPlaying(value => !value);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        fullscreenRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!item) return null;

  const close = () => onClose(item);
  const cycleSeconds = () => setSeconds(value => SLIDESHOW_INTERVALS[(SLIDESHOW_INTERVALS.indexOf(value) + 1) % SLIDESHOW_INTERVALS.length]);
  const onTouchStart = event => {
    // Ignore multi-touch gestures so pinch-zoom does not advance the slide.
    touchStart.current = event.touches?.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
      : null;
  };
  const onTouchEnd = event => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || !event.changedTouches?.length) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
  };

  return <dialog ref={dialog} className="feed-dialog" onCancel={close} onClick={event => { if (event.target === dialog.current) close(); }} aria-label={item.name}>
    <div className="feed-dialog-content">
      <header>
        <h2>{item.name}</h2>
        <span className="feed-dialog-counter">{activeIndex + 1} / {images.length}</span>
        <button onClick={close} autoFocus aria-label="Close preview">×</button>
      </header>
      <div className="feed-dialog-stage" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <img src={item.url} alt={item.name} />
      </div>
      <div className="feed-dialog-controls">
        <button type="button" onClick={() => step(-1)} aria-label="Previous image" title="Previous (←)">‹ Prev</button>
        <button type="button" className={playing ? 'is-active' : ''} onClick={() => setPlaying(value => !value)} aria-label={playing ? 'Pause slideshow' : 'Play slideshow'} title="Play / Pause (Space)">{playing ? 'Pause' : 'Play'}</button>
        <button type="button" onClick={() => step(1)} aria-label="Next image" title="Next (→)">Next ›</button>
        <button type="button" onClick={cycleSeconds} aria-label={`Slideshow interval ${seconds} seconds`} title="Slideshow interval (3s / 5s / 10s)">{seconds}s</button>
        <button type="button" className={fullscreen ? 'is-active' : ''} onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} title="Fullscreen (F)">{fullscreen ? 'Exit full' : 'Fullscreen'}</button>
        {item.url && <a href={item.url} target="_blank" rel="noreferrer">Open original file ↗</a>}
      </div>
    </div>
  </dialog>;
}

const CHUNK = 15;
const SORTS = { recent: { label: 'Newest', next: 'created' }, created: { label: 'Created', next: 'name' }, name: { label: 'Name A\u2013Z', next: 'folder' }, folder: { label: 'Folder', next: 'recent' } };

export default function FeedViewer({ onOpenReader }) {
  const [recursive, setRecursive] = useState(true);
  const [scope, setScope] = useState(() => readScope());
  const [items, setItems] = useState(null);
  const dropbox = useDropboxFeed();
  const feed = useLiveFeed(recursive, items, dropbox);
  const chat = useFolderChat(feed);
  const practice = useFolderPractice(feed, chat);
  const [pending, setPending] = useState(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [formattedNotes, setFormattedNotes] = useState(true);
  const [selected, setSelected] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [selectionStatus, setSelectionStatus] = useState('');
  const [chatPage, setChatPage] = useState('');
  const [scrollTarget, setScrollTarget] = useState(null);
  const [limit, setLimit] = useState(40);
  const [dark, setDark] = useState(() => localStorage.getItem('feed-dark') === 'true');
  const [sort, setSort] = useState(() => SORTS[localStorage.getItem('feed-sort')] ? localStorage.getItem('feed-sort') : 'recent');
  const [audioContinue, setAudioContinue] = useState(() => localStorage.getItem('feed-audio-continue') !== 'false');
  const [playbackRate, setPlaybackRate] = useState(1);
  const [pendingPlay, setPendingPlay] = useState(null);
  const [expandAll, setExpandAll] = useState(() => localStorage.getItem('feed-expand') === 'true');
  const [expandEpoch, setExpandEpoch] = useState(0);
  const expandEvery = value => { setExpandAll(value); setExpandEpoch(epoch => epoch + 1); };
  // Chunks: show CHUNK files at a time with Prev/Next instead of one endless scroll.
  const [chunked, setChunked] = useState(() => localStorage.getItem('feed-chunked') !== 'false');
  const [chunk, setChunk] = useState(0);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('feed-collapsed') === 'true');
  const [noteScale, setNoteScale] = useState(() => {
    const saved = Number(localStorage.getItem('feed-font'));
    return saved >= 0.8 && saved <= 2 ? saved : 1;
  });
  const scrolling = useRef(null);
  const sentinel = useRef(null);
  const search = useRef(null);

  // Descending is a filter over paths already scanned, so it costs no reads and no requests.
  const goTo = React.useCallback(path => {
    const next = (path || '').replace(/^\/+|\/+$/g, '');
    setScope(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('p', next); else url.searchParams.delete('p');
    window.history.pushState(null, '', url);
  }, []);
  const up = () => goTo(trail.length > 1 ? trail[trail.length - 2].path : '');

  useEffect(() => {
    const onPop = () => setScope(readScope());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // A different folder has different subfolders, so the old scope would hide everything.
  const opened = useRef(feed.snapshot?.folder);
  useEffect(() => {
    const folder = feed.snapshot?.folder;
    if (folder && opened.current && folder !== opened.current) goTo('');
    if (folder) opened.current = folder;
  }, [feed.snapshot?.folder, goTo]);

  useEffect(() => {
    setPicked(new Set());
    setSelectionStatus('');
    setChatPage('');
    setScrollTarget(null);
  }, [feed.snapshot?.folder]);

  useEffect(() => {
    const focusSearch = event => {
      if (event.key === '/' && !selected && !practice.open && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) {
        event.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [selected, practice.open]);

  useEffect(() => { localStorage.setItem('feed-dark', String(dark)); }, [dark]);
  useEffect(() => { localStorage.setItem('feed-sort', sort); }, [sort]);
  useEffect(() => { localStorage.setItem('feed-audio-continue', String(audioContinue)); }, [audioContinue]);
  useEffect(() => { localStorage.setItem('feed-expand', String(expandAll)); }, [expandAll]);
  useEffect(() => { localStorage.setItem('feed-collapsed', String(collapsed)); }, [collapsed]);
  useEffect(() => { localStorage.setItem('feed-chunked', String(chunked)); }, [chunked]);
  useEffect(() => { localStorage.setItem('feed-font', String(noteScale)); }, [noteScale]);
  useEffect(() => {
    if (!feed.snapshot) { setItems(null); setPending(null); return; }
    const next = feed.snapshot.items;
    if (items === null) { setItems(next); return; }
    const changes = changedPaths(items, next);
    if (!changes.size) { setPending(null); return; }
    const playing = [...(scrolling.current?.querySelectorAll('video, audio') || [])].some(media => !media.paused);
    if ((scrolling.current?.scrollTop || 0) < 60 && !selected && !playing) {
      setItems(next);
      setPending(null);
    } else {
      setPending({ items: next, count: changes.size });
    }
  }, [feed.snapshot, items, selected]);

  const scoped = useMemo(() => scopeItems(items || [], scope), [items, scope]);
  const folders = useMemo(() => childFolders(scoped, scope), [scoped, scope]);
  const trail = useMemo(() => scopeTrail(scope), [scope]);
  const filtered = useMemo(() => sortItems(filterFeed(scoped, query, filter), sort), [scoped, query, filter, sort]);
  const ordered = useMemo(() => sortItems(items || [], sort), [items, sort]);
  const existingPaths = useMemo(() => new Set((items || []).map(item => item.path)), [items]);
  const activePicked = useMemo(() => new Set([...picked].filter(path => existingPaths.has(path))), [picked, existingPaths]);
  const visiblePaths = useMemo(() => new Set(filtered.map(item => item.path)), [filtered]);
  const pickedItems = useMemo(() => [
    ...ordered.filter(item => activePicked.has(item.path) && visiblePaths.has(item.path)),
    ...ordered.filter(item => activePicked.has(item.path) && !visiblePaths.has(item.path)),
  ], [ordered, activePicked, visiblePaths]);
  // Bulk add covers the notes matching the current filter and search, minus saved chats and worksheets.
  const collectable = useMemo(() => filtered.filter(item => item.type === 'note' && item.text?.trim()
    && !item.chat && !item.worksheet && !item.text.startsWith(CHAT_MARKER) && !item.text.startsWith(WORKSHEET_MARKER)), [filtered]);
  useEffect(() => { setLimit(40); setChunk(0); setScrollTarget(null); setPendingPlay(null); scrolling.current?.scrollTo(0, 0); }, [query, filter, sort, scope]);
  const chunkCount = Math.max(1, Math.ceil(filtered.length / CHUNK));
  const currentChunk = Math.min(chunk, chunkCount - 1);
  const shown = useMemo(() => chunked ? filtered.slice(currentChunk * CHUNK, (currentChunk + 1) * CHUNK) : filtered.slice(0, limit),
    [chunked, filtered, currentChunk, limit]);
  const currentPaths = useMemo(() => new Set(chunked ? shown.map(item => item.path) : []), [chunked, shown]);
  // Focus moves to the feed itself, so Space scrolls the new chunk instead of pressing Next again.
  const goToChunk = index => {
    setScrollTarget(null);
    setChunk(Math.min(Math.max(index, 0), chunkCount - 1));
    scrolling.current?.scrollTo(0, 0);
    scrolling.current?.focus({ preventScroll: true });
  };
  const jumpToFile = item => {
    const index = filtered.findIndex(entry => entry.path === item.path);
    if (index < 0) return;
    if (chunked) setChunk(Math.floor(index / CHUNK));
    else setLimit(value => Math.max(value, index + 1));
    setScrollTarget({ path: item.path });
  };
  // The target card exists only after React renders its new chunk or higher scroll-all limit.
  useEffect(() => {
    if (!scrollTarget) return;
    const card = [...(scrolling.current?.querySelectorAll('[data-feed-path]') || [])]
      .find(element => element.dataset.feedPath === scrollTarget.path);
    if (!card) return;
    card.scrollIntoView?.({ block: 'center' });
    setScrollTarget(null);
  }, [scrollTarget, shown]);
  // Playlist state read by window-level media listeners, kept fresh on every render.
  const playlist = useRef(null);
  playlist.current = { filtered, jumpToFile, audioContinue, playbackRate };
  const lastAudioPath = useRef(null);
  const hasAudio = useMemo(() => filtered.some(item => item.type === 'audio'), [filtered]);
  const images = useMemo(() => filtered.filter(item => item.type === 'image'), [filtered]);
  const hasImages = images.length > 0;
  // 'play' and 'ended' do not bubble, so the playlist listens for them at the window in capture phase.
  useEffect(() => {
    const onPlay = event => {
      if (event.target?.tagName !== 'AUDIO') return;
      lastAudioPath.current = event.target.closest('[data-feed-path]')?.dataset.feedPath || null;
    };
    const onEnded = event => {
      if (event.target?.tagName !== 'AUDIO' || !playlist.current.audioContinue) return;
      const path = event.target.closest('[data-feed-path]')?.dataset.feedPath;
      const index = playlist.current.filtered.findIndex(item => item.type === 'audio' && item.path === path);
      if (index < 0) return;
      const next = playlist.current.filtered.slice(index + 1).find(item => item.type === 'audio');
      if (!next) return;
      playlist.current.jumpToFile(next);
      setPendingPlay(next.path);
    };
    window.addEventListener('play', onPlay, true);
    window.addEventListener('ended', onEnded, true);
    return () => {
      window.removeEventListener('play', onPlay, true);
      window.removeEventListener('ended', onEnded, true);
    };
  }, []);
  // Play the queued next track once its card has rendered (a new chunk or a raised limit may have just mounted it).
  useEffect(() => {
    if (!pendingPlay) return;
    const card = [...(scrolling.current?.querySelectorAll('[data-feed-path]') || [])]
      .find(element => element.dataset.feedPath === pendingPlay);
    const player = card?.querySelector('audio');
    if (!player) return;
    player.playbackRate = playlist.current.playbackRate;
    player.play().catch(() => {});
    setPendingPlay(null);
  }, [pendingPlay, shown]);
  // '-' and '+' change the current track's speed; the same speed carries over to the next track.
  useEffect(() => {
    const rate = event => {
      if (!['-', '_', '+', '='].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      const target = event.target;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
      const players = [...(scrolling.current?.querySelectorAll('audio') || [])];
      const player = players.find(element => !element.paused && !element.ended)
        || players.find(element => (element.closest('[data-feed-path]')?.dataset.feedPath) === lastAudioPath.current);
      if (!player) return;
      const step = event.key === '-' || event.key === '_' ? -0.1 : 0.1;
      const next = Math.min(3, Math.max(0.5, Math.round((playlist.current.playbackRate + step) * 10) / 10));
      player.playbackRate = next;
      setPlaybackRate(next);
    };
    window.addEventListener('keydown', rate);
    return () => window.removeEventListener('keydown', rate);
  }, []);
  // Right-click (or two-finger click): while reading, it stops; otherwise highlighted text is read aloud.
  const readAloud = useReadAloud();
  const readSelection = event => {
    if (readAloud.speaking) {
      event.preventDefault();
      readAloud.stop();
      return;
    }
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (text && readAloud.supported && selection.rangeCount && scrolling.current?.contains(selection.anchorNode)) {
      event.preventDefault();
      readAloud.speak(text);
    }
  };
  const stopReading = useRef(null);
  stopReading.current = readAloud.speaking ? readAloud.stop : null;
  useEffect(() => {
    const escape = event => { if (event.key === 'Escape' && stopReading.current) stopReading.current(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);
  const chunkKeys = useRef(null);
  chunkKeys.current = chunked && !selected && !practice.open ? goToChunk : null;
  const chunkIndex = useRef(currentChunk);
  chunkIndex.current = currentChunk;
  // ← / → step through chunks unless you are typing or a dialog is open.
  useEffect(() => {
    const step = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (!chunkKeys.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
      const target = event.target;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
      event.preventDefault();
      chunkKeys.current(chunkIndex.current + (event.key === 'ArrowRight' ? 1 : -1));
    };
    window.addEventListener('keydown', step);
    return () => window.removeEventListener('keydown', step);
  }, []);
  useEffect(() => {
    if (!window.IntersectionObserver || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) setLimit(value => value + 40);
    }, { root: scrolling.current, rootMargin: '500px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [filtered.length, limit]);

  const counts = useMemo(() => scoped.reduce((result, item) => {
    result[item.type] = (result[item.type] || 0) + 1;
    return result;
  }, {}), [scoped]);
  const openPreview = React.useCallback(item => setSelected({ path: item.path, playing: false }), []);
  const closePreview = item => {
    setSelected(null);
    if (item) jumpToFile(item);
  };
  const renameHandler = useRef(feed.renameItem);
  renameHandler.current = feed.renameItem;
  const rename = React.useCallback((item, name) => renameHandler.current(item, name), []);
  const openHandler = useRef(feed.openExternally);
  openHandler.current = feed.openExternally;
  const openInApp = React.useCallback((item, options) => (options ? openHandler.current(item, options) : openHandler.current(item)), []);
  const togglePicked = (path, checked) => {
    setPicked(previous => {
      const next = new Set(previous);
      if (checked) next.add(path); else next.delete(path);
      return next;
    });
    setSelectionStatus('');
  };
  const selectChunk = () => {
    setPicked(previous => {
      const next = new Set(previous);
      for (const item of shown) if (item.type === 'note' && item.text?.trim()) next.add(item.path);
      return next;
    });
    setSelectionStatus('');
  };
  const copyPicked = async () => {
    try {
      await navigator.clipboard.writeText(selectionText(pickedItems));
      setSelectionStatus(`Copied ${pickedItems.length} files`);
    } catch (problem) { setSelectionStatus(problem.message); }
  };
  const practisePicked = async () => {
    try { await navigator.clipboard.writeText(selectionText(pickedItems)); } catch { /* Practice still works without clipboard access. */ }
    if (chat.useOnly(pickedItems) !== false) practice.launch();
  };
  const clearPicked = () => { setPicked(new Set()); setSelectionStatus(''); setChatPage(''); };
  const openChatPage = async page => {
    setChatPage('');
    if (!page) return;
    try {
      await navigator.clipboard.writeText(selectionText(pickedItems));
      await feed.openChatPage(page);
      const label = CHAT_PAGES.find(([id]) => id === page)?.[1] || page;
      setSelectionStatus(`Copied. Paste into ${label}.`);
    } catch (problem) { setSelectionStatus(problem.message); }
  };
  const leaveChat = action => {
    if (chat.busy || chat.saving || practice.busy || practice.saving) return;
    if ((!chat.dirty && !practice.dirty) || window.confirm('Leave this folder and discard unsaved chat or worksheet changes?')) action();
  };
  const applyUpdates = () => {
    setItems(pending.items);
    setPending(null);
    scrolling.current?.scrollTo({ top: 0 });
  };

  const resize = step => setNoteScale(value => Math.min(2, Math.max(0.8, Math.round((value + step) * 10) / 10)));

  return <div className={`feed-app${dark ? ' feed-dark' : ''}${chat.open ? ' feed-app--chat' : ''}${collapsed ? ' feed-collapsed' : ''}`}
    style={{ '--feed-note-scale': noteScale }}>
    <button className="feed-sidebar-toggle" onClick={() => setCollapsed(value => !value)} aria-expanded={!collapsed}
      aria-label={collapsed ? 'Show the sidebar' : 'Hide the sidebar for more reading room'}
      title={collapsed ? 'Show the sidebar' : 'Hide the sidebar for more reading room'}>{collapsed ? '\u2630' : '\u00d7'}</button>
    <aside className="feed-sidebar">
      <div className="feed-brand"><span aria-hidden="true">▤</span><div>Folder feed<small>Your files, in the flow.</small></div></div>
      <div className="feed-source-label">YOUR FOLDER</div>
      <div className="feed-folder" title={feed.snapshot?.folder}>{feed.snapshot?.folder?.split('/').filter(Boolean).pop() || 'Choose a folder'}</div>
      {!feed.isServer && <button className="feed-open-folder" onClick={() => leaveChat(feed.chooseFolder)}>{feed.hasFolder ? 'Change folder' : 'Open folder'} <span aria-hidden="true">↗</span></button>}
      <nav aria-label="File types">{FILTERS.map(([type, label]) => <button key={type} className={filter === type ? 'is-active' : ''} onClick={() => setFilter(type)} aria-pressed={filter === type}><span>{label}</span><span>{type === 'all' ? scoped.length : counts[type] || 0}</span></button>)}</nav>
      <label className="feed-recursive"><input type="checkbox" checked={recursive} onChange={event => { setRecursive(event.target.checked); if (!event.target.checked) goTo(''); }} /> Include subfolders</label>
      {feed.hasFolder && <button className="feed-chat-launch" aria-expanded={chat.open} onClick={() => chat.setOpen(value => !value)}>Context & chat · {chat.session.context.filter(item => item.enabled !== false).length}</button>}
      <button className="feed-practice-launch" aria-haspopup="dialog" onClick={practice.launch}>Practice worksheets ↗</button>
      {items !== null && <FeedFileList items={filtered} sort={sort} chunk={currentChunk} chunkSize={CHUNK}
        chunked={chunked} chunkItems={shown} currentPaths={currentPaths} picked={activePicked} onToggle={togglePicked}
        onSelectChunk={selectChunk} onOpen={jumpToFile} onCopy={copyPicked} onPractise={practisePicked} onClear={clearPicked}
        status={selectionStatus} showChatPages={feed.isServer && !feed.stopped} chatPage={chatPage} onChatPage={openChatPage} />}
      <div className="feed-sidebar-bottom"><button onClick={() => leaveChat(onOpenReader)}>Open file reader ↗</button><button onClick={() => setDark(value => !value)}>{dark ? 'Light appearance' : 'Dark appearance'}</button>{feed.isServer && !feed.stopped && <button onClick={() => leaveChat(feed.stop)}>Stop local server</button>}{feed.isDropbox && <button onClick={() => leaveChat(dropbox.signOut)}>Sign out of Dropbox</button>}</div>
    </aside>
    <main className="feed-main">
      {items !== null && filtered.length > 0 && <nav className="feed-navbar" aria-label="Feed controls">
        {chunked && <>
          <button onClick={() => goToChunk(currentChunk - 1)} disabled={currentChunk === 0} aria-label="Previous chunk" title="Previous chunk (←)">‹ Prev</button>
          <select value={currentChunk} onChange={event => goToChunk(Number(event.target.value))} aria-label="Chunk">
            {Array.from({ length: chunkCount }, (_, index) => <option key={index} value={index}>{index * CHUNK + 1}–{Math.min((index + 1) * CHUNK, filtered.length)}{sort === 'folder' ? ` · ${folderOf(filtered[index * CHUNK].path)}` : ''}</option>)}
          </select>
          <span className="feed-navbar-count">of {filtered.length}</span>
          <button onClick={() => goToChunk(currentChunk + 1)} disabled={currentChunk >= chunkCount - 1} aria-label="Next chunk" title="Next chunk (→)">Next ›</button>
        </>}
        <button className={`feed-chunk-toggle${chunked ? ' is-active' : ''}`} onClick={() => setChunked(value => !value)} aria-pressed={chunked} title={`Show ${CHUNK} files at a time, or scroll through everything`}>{chunked ? `Chunks of ${CHUNK}` : 'Scroll all'}</button>
        <span className="feed-font-size"><button onClick={() => resize(-0.1)} disabled={noteScale <= 0.8} aria-label="Smaller note text" title="Smaller note text">A−</button><button onClick={() => resize(0.1)} disabled={noteScale >= 2} aria-label="Larger note text" title="Larger note text">A+</button></span>
        <button className="feed-expand-all" onClick={() => expandEvery(!expandAll)} aria-pressed={expandAll} title={expandAll ? 'Long notes are shown in full. Click to clip them all behind Read more' : 'Long notes are clipped. Click to show them all in full'}>State: {expandAll ? 'Expanded' : 'Collapsed'}</button>
      </nav>}
      <div className="feed-scroll" ref={scrolling} tabIndex={-1} onContextMenu={readSelection}>
        <div className="feed-column">
          <div className="feed-page-heading"><div><p>YOUR PERSONAL STREAM</p><h1>{FILTERS.find(([type]) => type === filter)[1]}</h1><div className="feed-subtitle">A little space for everything you save.</div></div><div className="feed-heading-actions"><button className={`feed-sort${sort !== 'recent' ? ' is-active' : ''}`} onClick={() => setSort(value => SORTS[value].next)} aria-pressed={sort !== 'recent'} title="Cycle: newest save, creation date (oldest first), filename A–Z, or folder by folder (folders A–Z, files A–Z inside)">Sort: {SORTS[sort].label}</button>{hasAudio && <button className={`feed-audio-continue${audioContinue ? ' is-active' : ''}`} onClick={() => setAudioContinue(value => !value)} aria-pressed={audioContinue} title={audioContinue ? 'When a track ends, play the next audio file in this list. Press - or + to change speed.' : 'Stop after the current track. Press - or + to change speed.'}>Continue · {playbackRate.toFixed(1)}x</button>}{hasImages && <button className="feed-slideshow-start" onClick={() => setSelected({ path: images[0].path, playing: true })} title="Play a slideshow of the images in this list">Slideshow</button>}<button className={`txt-md-toggle-btn feed-format-toggle${formattedNotes ? ' active' : ''}`} onClick={() => setFormattedNotes(value => !value)} aria-pressed={formattedNotes} title="Toggle formatted view (bullets * lines, auto-link, paragraphs)">TXT&gt;MD</button>{feed.hasFolder && !feed.stopped && <button className="feed-refresh" onClick={feed.refresh} aria-label="Refresh folder" title="Refresh folder">↻</button>}</div></div>
          <label className="feed-search"><span aria-hidden="true">⌕</span><input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search filenames, notes, or #tags" aria-label="Search feed" /><kbd>/</kbd></label>
          {feed.hasFolder && (scope || folders.length > 0) && <div className="feed-tree">
            <nav className="feed-crumbs" aria-label="Folder path">
              <button className="feed-crumb" onClick={() => goTo('')} disabled={!scope}>{feed.snapshot?.folder?.split('/').filter(Boolean).pop() || 'Folder'}</button>
              {trail.map((step, index) => <React.Fragment key={step.path}>
                <span aria-hidden="true">/</span>
                <button className="feed-crumb" onClick={() => goTo(step.path)} disabled={index === trail.length - 1}>{step.name}</button>
              </React.Fragment>)}
            </nav>
            <div className="feed-folders">
              {scope && <button className="feed-folder-chip feed-folder-up" onClick={up}>↑ up</button>}
              {folders.map(folder => <button key={folder.path} className="feed-folder-chip" onClick={() => goTo(folder.path)} title={`Show only ${folder.name}`}>{folder.name} <span>{folder.count}</span></button>)}
            </div>
          </div>}
          {dropbox.error && <div className="feed-notice" role="alert">{dropbox.error}</div>}
          {feed.error && <div className="feed-notice" role="alert">{feed.error} <button onClick={feed.refresh}>Retry</button></div>}
          {pending && <button className="feed-update" onClick={applyUpdates}>{pending.count} {pending.count === 1 ? 'change' : 'changes'} available · Show updates ↑</button>}
          {feed.stopped && <div className="feed-notice">The local server has stopped. Run the launcher again to reconnect.</div>}
          {!feed.hasFolder && <div className="feed-empty"><div aria-hidden="true">▤</div><h2>Your folder becomes a feed.</h2><p>Choose a folder of notes, PDFs, and images. Save files in your usual apps and see updates here.</p><div className="feed-empty-actions"><button className="feed-primary" onClick={feed.chooseFolder}>Choose a folder</button>{dropbox.configured && <button className="feed-primary feed-connect" onClick={dropbox.signIn} disabled={dropbox.restoring}>{dropbox.restoring ? 'Connecting\u2026' : 'Connect Dropbox'}</button>}</div><small>A chosen folder stays on this computer. Dropbox reads only this app's own folder.</small></div>}
          {feed.hasFolder && items === null && feed.loading && <div className="feed-empty" role="status">Reading your folder…</div>}
          {items !== null && filtered.length === 0 && <div className="feed-empty"><h2>{query ? 'No matching files' : 'Nothing here yet'}</h2><p>{query ? 'Try another filename, phrase, or hashtag.' : 'Save a .txt, .md, .docx, .pdf, image, or video in this folder, or include subfolders.'}</p>{scope && <button className="feed-primary" onClick={() => goTo('')}>Show the whole folder</button>}</div>}
          <div className="feed-cards">{shown.map(item => <FeedCard key={item.path} item={item} onExpand={openPreview} formatted={formattedNotes} chat={chat} practice={practice} onRename={rename} onOpen={openInApp} expandAll={expandAll} expandEpoch={expandEpoch} />)}</div>
          {chunked && chunkCount > 1 && <div className="feed-more"><button onClick={() => goToChunk(currentChunk + 1)} disabled={currentChunk >= chunkCount - 1}>{currentChunk >= chunkCount - 1 ? 'Last chunk' : `Next ${CHUNK} files ›`}</button></div>}
          {!chunked && filtered.length > limit && <div ref={sentinel} className="feed-more"><button onClick={() => setLimit(value => value + 40)}>Load more files</button></div>}
          {!chunked && filtered.length > 0 && filtered.length <= limit && <p className="feed-end">You're all caught up. New saves will appear here.</p>}
        </div>
      </div>
    </main>
    {readAloud.speaking && <button className="feed-reading" onClick={readAloud.stop} title="Stop reading (right-click or Esc)">🔊 Reading aloud · Stop</button>}
    <FeedChat chat={chat} folder={feed.snapshot?.folder} stopped={feed.stopped} onPractice={practice.launch} notes={collectable} />
    <FeedPractice practice={practice} chat={chat} folder={feed.snapshot?.folder} stopped={feed.stopped} />
    {selected && <PreviewDialog images={images} initialPath={selected.path} initialPlaying={selected.playing} onClose={closePreview} />}
  </div>;
}
