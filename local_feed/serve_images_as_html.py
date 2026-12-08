#!/usr/bin/env python3
"""Write feed.html + feed-data.js next to the files picked in Finder.

Used by the "serve_images_as_html" Automator Quick Action, but works from a shell too:

    python3 serve_images_as_html.py IMG_1.jpg IMG_2.jpg notes.txt   # just these files
    python3 serve_images_as_html.py ~/Pictures/trip                  # everything in the folder (and below)

feed.html is the viewer (the same every run); feed-data.js lists the files. Images, videos and audio are
not copied: the page loads them from their own paths, so the folder works when moved or synced (iCloud),
and feed.html opens straight from Finder with no server. Note text is copied into feed-data.js because a
page opened from a file can show images but cannot read other files' text.
Prints the path of feed.html.
"""
import json
import os
import sys
import time

TYPES = {
    **dict.fromkeys(('.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp', '.svg', '.heic'), 'image'),
    **dict.fromkeys(('.mp4', '.webm', '.mov', '.m4v', '.ogv'), 'video'),
    **dict.fromkeys(('.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.opus'), 'audio'),
    **dict.fromkeys(('.txt', '.md', '.markdown'), 'note'),
    '.pdf': 'pdf',
}
PAGE, DATA = 'feed.html', 'feed-data.js'
MARKER = '<!-- serve_images_as_html viewer -->'
NOTE_LIMIT = 200_000  # characters of a note kept in the page
SKIP_DIRS = {'node_modules', '__pycache__'}


def kind(path):
    return TYPES.get(os.path.splitext(path)[1].lower())


def collect(paths):
    """Expand folders (recursively, skipping hidden items) and keep the supported files, in the order given."""
    files = []
    for path in paths:
        if os.path.isdir(path):
            for root, dirs, names in os.walk(path):
                dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in SKIP_DIRS)
                files += [os.path.join(root, name) for name in sorted(names) if not name.startswith('.')]
        else:
            files.append(path)
    seen, result = set(), []
    for path in files:
        path = os.path.abspath(path)
        if path in seen or os.path.basename(path) in (PAGE, DATA) or not kind(path):
            continue
        seen.add(path)
        result.append(path)
    return result


def item(path, base):
    stat = os.stat(path)
    entry = {
        'path': os.path.relpath(path, base).replace(os.sep, '/'),
        'name': os.path.basename(path),
        'type': kind(path),
        'size': stat.st_size,
        'modified': stat.st_mtime * 1000,
        # Creation time exists on macOS; elsewhere fall back to modified.
        'created': getattr(stat, 'st_birthtime', stat.st_mtime) * 1000,
    }
    if entry['type'] == 'note':
        with open(path, encoding='utf-8', errors='replace') as handle:
            text = handle.read(NOTE_LIMIT + 1)
        entry['text'] = text[:NOTE_LIMIT]
        entry['truncated'] = len(text) > NOTE_LIMIT
    return entry


def main(argv):
    if not argv:
        sys.exit('Pick some files or a folder.')
    first = os.path.abspath(argv[0])
    # The page goes in the folder that was picked, or next to the first picked file.
    base = first if len(argv) == 1 and os.path.isdir(first) else os.path.dirname(first)
    files = collect(argv)
    if not files:
        sys.exit('None of the picked items are images, videos, audio, notes or PDFs.')
    page = os.path.join(base, PAGE)
    if os.path.exists(page):
        with open(page, encoding='utf-8', errors='replace') as handle:
            if MARKER not in handle.read(4096):
                sys.exit(f'{page} already exists and was not made by this tool; not overwriting it.')
    data = {'title': os.path.basename(base) or base, 'made': time.strftime('%Y-%m-%d %H:%M'),
            'items': [item(path, base) for path in files]}
    with open(os.path.join(base, DATA), 'w', encoding='utf-8') as handle:
        # '<\/' keeps a note containing '</script>' harmless even if this data is ever inlined in a page.
        handle.write('window.FEED_DATA = ' + json.dumps(data, ensure_ascii=False).replace('</', '<\\/') + ';\n')
    with open(page, 'w', encoding='utf-8') as handle:
        handle.write(VIEWER)
    print(page)


VIEWER = '<!DOCTYPE html>\n' + MARKER + r'''
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Feed</title>
<style>
  :root { --bg: #f4f2ec; --panel: #fffdf8; --ink: #1f2a22; --muted: #6d776e; --line: #e2ded3; --accent: #427354; }
  body.dark { --bg: #131814; --panel: #1b221d; --ink: #e6ebe3; --muted: #95a196; --line: #2c362f; --accent: #8fc29b; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.6 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
  header { position: sticky; top: 0; z-index: 2; background: var(--bg); border-bottom: 1px solid var(--line); padding: 12px 20px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  header h1 { font: 600 18px Georgia, serif; margin: 0 12px 0 0; }
  header .count { color: var(--muted); font-size: 12px; margin-right: auto; }
  button { font: 600 12px -apple-system, sans-serif; padding: 7px 11px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: var(--muted); cursor: pointer; }
  button:hover, button.on { color: var(--accent); border-color: var(--accent); }
  main { max-width: 760px; margin: 0 auto; padding: 24px 16px 60px; display: grid; gap: 18px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
  .card h2 { font-size: 14px; margin: 0; padding: 14px 18px 2px; overflow-wrap: anywhere; }
  .card .meta { color: var(--muted); font-size: 11px; padding: 0 18px 12px; }
  .card img { display: block; width: 100%; max-height: 620px; object-fit: contain; cursor: zoom-in; background: #0001; }
  .card video { display: block; width: 100%; max-height: 620px; background: #151b16; }
  .card audio { display: block; width: calc(100% - 36px); margin: 0 18px 16px; }
  .card pre { white-space: pre-wrap; overflow-wrap: anywhere; font: 14px/1.65 Georgia, serif; margin: 0; padding: 0 18px 16px; }
  .card pre.clip { max-height: 320px; overflow: hidden; mask-image: linear-gradient(#000 80%, #0000); }
  .card .more { margin: 0 18px 14px; }
  .card a { color: var(--accent); display: inline-block; padding: 0 18px 16px; font-size: 13px; }
  .empty { text-align: center; color: var(--muted); }
  #show { position: fixed; inset: 0; z-index: 10; background: #0b0f0c; color: #e6ebe3; display: none; flex-direction: column; }
  #show.open { display: flex; }
  #show .top, #show .controls { display: flex; align-items: center; gap: 10px; padding: 10px 16px; flex-shrink: 0; }
  #show .controls { justify-content: center; flex-wrap: wrap; }
  #show .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 14px; }
  #show .counter { color: #a0aea1; font-size: 12px; }
  #show .stage { flex: 1; min-height: 0; display: grid; place-items: center; touch-action: pan-y; }
  #show .stage img { max-width: 100%; max-height: 100%; object-fit: contain; }
  #show button { background: #1d251f; border-color: #344137; color: #e6ebe3; }
  #show button.on, #show button:hover { border-color: #8fc29b; color: #9fc7a3; }
  #show .close { font-size: 22px; line-height: 1; padding: 2px 10px; }
</style>
</head>
<body>
<header>
  <h1 id="title">Feed</h1><span class="count" id="count"></span>
  <span id="filters"></span>
  <button id="sort" title="Order the list">Sort: Name</button>
  <button id="continue" class="on" title="When an audio file ends, play the next one">Audio: continue</button>
  <button id="slideshow" title="Play the images in this list">Slideshow</button>
  <button id="dark" title="Dark mode">◐</button>
</header>
<main id="feed"></main>
<div id="show" role="dialog" aria-modal="true" aria-label="Slideshow">
  <div class="top"><span class="name" id="show-name"></span><span class="counter" id="show-counter"></span><button class="close" id="show-close" aria-label="Close slideshow">×</button></div>
  <div class="stage" id="show-stage"><img id="show-img" alt=""></div>
  <div class="controls">
    <button id="show-prev" title="Previous (←)">‹ Prev</button>
    <button id="show-play" title="Play / pause (Space)">Play</button>
    <button id="show-next" title="Next (→)">Next ›</button>
    <button id="show-seconds" title="Seconds per image">5s</button>
    <button id="show-full" title="Fullscreen (F)">Fullscreen</button>
  </div>
</div>
<script src="feed-data.js"></script>
<script>
(() => {
  const data = window.FEED_DATA;
  const $ = id => document.getElementById(id);
  const make = (tag, props = {}, children = []) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
  if (!data) { document.body.append(make('p', { className: 'empty', textContent: 'feed-data.js is missing: keep it in the same folder as feed.html.' })); return; }
  // Paths are relative to this page; encode each part so spaces and # in names still load.
  const src = item => item.path.split('/').map(encodeURIComponent).join('/');
  const LABELS = { all: 'All', image: 'Images', video: 'Videos', audio: 'Audio', note: 'Notes', pdf: 'PDFs' };
  const SORTS = { name: 'Name', created: 'Created', modified: 'Newest' };
  const SORT_ORDER = ['name', 'created', 'modified'];
  const SECONDS = [3, 5, 10];
  const store = (key, value) => { try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { return null; } };
  const state = { filter: 'all', sort: SORTS[store('feed-page-sort')] ? store('feed-page-sort') : 'name', continueAudio: store('feed-page-continue') !== 'false' };
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  $('title').textContent = data.title;
  document.title = data.title;
  if (store('feed-page-dark') === 'true') document.body.classList.add('dark');

  const list = () => {
    const items = data.items.filter(item => state.filter === 'all' || item.type === state.filter);
    if (state.sort === 'name') return items.sort((a, b) => byName.compare(a.name, b.name) || a.path.localeCompare(b.path));
    if (state.sort === 'created') return items.sort((a, b) => a.created - b.created || byName.compare(a.name, b.name));
    return items.sort((a, b) => b.modified - a.modified || byName.compare(a.name, b.name));
  };
  const images = () => list().filter(item => item.type === 'image');

  function card(item) {
    const date = new Date(state.sort === 'created' ? item.created : item.modified);
    const parts = [make('h2', { textContent: item.name }),
      make('div', { className: 'meta', textContent: `${item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) + ' · ' : ''}${LABELS[item.type]} · ${date.toLocaleString()}` })];
    if (item.type === 'image') {
      const img = make('img', { src: src(item), alt: item.name, loading: 'lazy', title: 'Open in slideshow' });
      img.addEventListener('click', () => slideshow.open(item.path, false));
      parts.push(img);
    } else if (item.type === 'video') {
      parts.push(make('video', { src: src(item), controls: true, preload: 'metadata', playsInline: true }));
    } else if (item.type === 'audio') {
      parts.push(make('audio', { src: src(item), controls: true, preload: 'metadata' }));
    } else if (item.type === 'note') {
      const pre = make('pre', { textContent: item.text + (item.truncated ? '\n\n[…note cut short]' : '') });
      parts.push(pre);
      if (item.text.length > 1200) {
        pre.classList.add('clip');
        const more = make('button', { className: 'more', textContent: 'Show all' });
        more.addEventListener('click', () => { const clipped = pre.classList.toggle('clip'); more.textContent = clipped ? 'Show all' : 'Show less'; });
        parts.push(more);
      }
    }
    parts.push(make('a', { href: src(item), target: '_blank', rel: 'noreferrer', textContent: 'Open original file ↗' }));
    const article = make('article', { className: 'card' }, parts);
    article.dataset.path = item.path;
    return article;
  }

  function render() {
    const items = list();
    $('feed').replaceChildren(...(items.length ? items.map(card) : [make('p', { className: 'empty', textContent: 'Nothing here.' })]));
    $('count').textContent = `${items.length} of ${data.items.length} · made ${data.made}`;
    $('sort').textContent = `Sort: ${SORTS[state.sort]}`;
    $('slideshow').hidden = !images().length;
    $('continue').hidden = !items.some(item => item.type === 'audio');
    $('continue').classList.toggle('on', state.continueAudio);
    const types = ['all', ...Object.keys(LABELS).filter(type => type !== 'all' && data.items.some(item => item.type === type))];
    $('filters').replaceChildren(...(types.length > 2 ? types.map(type => {
      const button = make('button', { textContent: LABELS[type], className: state.filter === type ? 'on' : '' });
      button.addEventListener('click', () => { state.filter = type; render(); });
      return button;
    }) : []));
  }

  $('sort').addEventListener('click', () => { state.sort = SORT_ORDER[(SORT_ORDER.indexOf(state.sort) + 1) % SORT_ORDER.length]; store('feed-page-sort', state.sort); render(); });
  $('continue').addEventListener('click', () => { state.continueAudio = !state.continueAudio; store('feed-page-continue', String(state.continueAudio)); render(); });
  $('dark').addEventListener('click', () => store('feed-page-dark', String(document.body.classList.toggle('dark'))));
  $('slideshow').addEventListener('click', () => { const first = images()[0]; if (first) slideshow.open(first.path, true); });

  // One thing plays at a time; when an audio file ends, the next audio in the list starts.
  document.addEventListener('play', event => {
    document.querySelectorAll('audio, video').forEach(other => { if (other !== event.target) other.pause(); });
  }, true);
  document.addEventListener('ended', event => {
    if (event.target.tagName !== 'AUDIO' || !state.continueAudio) return;
    const players = [...document.querySelectorAll('#feed audio')];
    const next = players[players.indexOf(event.target) + 1];
    if (next) { next.scrollIntoView({ block: 'center', behavior: 'smooth' }); next.play().catch(() => {}); }
  }, true);

  const slideshow = (() => {
    let list = [], index = 0, playing = false, seconds = SECONDS.includes(Number(store('feed-page-seconds'))) ? Number(store('feed-page-seconds')) : 5, timer = null, touch = null;
    const show = $('show');
    const isOpen = () => show.classList.contains('open');
    const schedule = () => {
      clearTimeout(timer);
      if (playing && !document.hidden && list.length > 1) timer = setTimeout(() => step(1), seconds * 1000);
    };
    const draw = () => {
      const item = list[index];
      $('show-img').src = src(item);
      $('show-img').alt = item.name;
      $('show-name').textContent = item.name;
      $('show-counter').textContent = `${index + 1} / ${list.length}`;
      $('show-play').textContent = playing ? 'Pause' : 'Play';
      $('show-play').classList.toggle('on', playing);
      $('show-seconds').textContent = `${seconds}s`;
      if (list.length > 1) new Image().src = src(list[(index + 1) % list.length]);  // preload the next one
      schedule();
    };
    const step = delta => { index = (index + delta + list.length) % list.length; draw(); };
    const open = (path, play) => {
      list = images();
      if (!list.length) return;
      index = Math.max(0, list.findIndex(item => item.path === path));
      playing = play;
      show.classList.add('open');
      document.body.style.overflow = 'hidden';
      draw();
    };
    const close = () => {
      if (!isOpen()) return;
      clearTimeout(timer);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      show.classList.remove('open');
      document.body.style.overflow = '';
      // Land on the image you stopped at.
      const card = [...document.querySelectorAll('.card')].find(element => element.dataset.path === list[index].path);
      card?.scrollIntoView({ block: 'center' });
    };
    const toggle = () => { playing = !playing; draw(); };
    const fullscreen = () => { (document.fullscreenElement ? document.exitFullscreen() : show.requestFullscreen?.())?.catch?.(() => {}); };
    $('show-prev').addEventListener('click', () => step(-1));
    $('show-next').addEventListener('click', () => step(1));
    $('show-play').addEventListener('click', toggle);
    $('show-close').addEventListener('click', close);
    $('show-full').addEventListener('click', fullscreen);
    $('show-seconds').addEventListener('click', () => { seconds = SECONDS[(SECONDS.indexOf(seconds) + 1) % SECONDS.length]; store('feed-page-seconds', String(seconds)); draw(); });
    $('show-stage').addEventListener('click', event => { if (event.target === $('show-stage')) close(); });
    $('show-stage').addEventListener('touchstart', event => { touch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null; }, { passive: true });
    $('show-stage').addEventListener('touchend', event => {
      if (!touch) return;
      const dx = event.changedTouches[0].clientX - touch.x, dy = event.changedTouches[0].clientY - touch.y;
      touch = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
    });
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('fullscreenchange', () => $('show-full').classList.toggle('on', Boolean(document.fullscreenElement)));
    window.addEventListener('keydown', event => {
      if (!isOpen() || event.altKey || event.ctrlKey || event.metaKey) return;
      const keys = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), ' ': toggle, Escape: close, f: fullscreen, F: fullscreen };
      if (!keys[event.key]) return;
      event.preventDefault();  // also stops Space from clicking the focused button
      keys[event.key]();
    });
    return { open };
  })();

  render();
})();
</script>
</body>
</html>
'''

if __name__ == '__main__':
    main(sys.argv[1:])
