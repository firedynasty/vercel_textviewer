import React from 'react';
import { createRoot } from 'react-dom/client';
import { act, Simulate } from 'react-dom/test-utils';
import FeedViewer from './FeedViewer';
import FeedMarkdown from './FeedMarkdown';
import useLiveFeed from '../hooks/useLiveFeed';

jest.mock('../hooks/useLiveFeed');

let container, root, state;
const original = { path: 'note.txt', name: 'note.txt', type: 'note', modified: 1000, size: 11, text: 'First #test' };

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollTo = jest.fn();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  localStorage.clear();
  state = { snapshot: { folder: '/notes', items: [original] }, hasFolder: true, isServer: true, refresh: jest.fn(), stop: jest.fn(), renameItem: jest.fn().mockResolvedValue('renamed.txt'), openExternally: jest.fn().mockResolvedValue('note.txt') };
  useLiveFeed.mockImplementation(() => state);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render() { act(() => root.render(<FeedViewer onOpenReader={jest.fn()} />)); }

test('holds changes while reading, applies them on request, and removes deleted files', () => {
  render();
  container.querySelector('.feed-scroll').scrollTop = 300;
  state = { ...state, snapshot: { folder: '/notes', items: [{ ...original, modified: 2000, text: 'Edited #test' }] } };
  render();
  expect(container.querySelector('.feed-note').textContent).toContain('First');
  expect(container.querySelector('.feed-update').textContent).toContain('1 change');
  act(() => Simulate.click(container.querySelector('.feed-update')));
  expect(container.querySelector('.feed-note').textContent).toContain('Edited');
  container.querySelector('.feed-scroll').scrollTop = 0;
  state = { ...state, snapshot: { folder: '/notes', items: [] } };
  render();
  expect(container.querySelectorAll('.feed-card')).toHaveLength(0);
});

test('updates automatically at the top and searches note contents', () => {
  render();
  state = { ...state, snapshot: { folder: '/notes', items: [original, { ...original, path: 'other.md', name: 'other.md', text: 'Other #work' }] } };
  render();
  expect(container.querySelectorAll('.feed-card')).toHaveLength(2);
  act(() => Simulate.change(container.querySelector('input[type="search"]'), { target: { value: '#work' } }));
  expect(container.querySelectorAll('.feed-card')).toHaveLength(1);
  expect(container.querySelector('.feed-card').textContent).toContain('other.md');
});

test('Markdown renders formatting while keeping raw HTML and javascript links inert', () => {
  act(() => root.render(<FeedMarkdown text={'# Title\n\n**Bold** and [bad](javascript:alert%281%29)\n\n<script>window.attacked=true</script>'} />));
  expect(container.querySelector('h1').textContent).toBe('Title');
  expect(container.querySelector('strong').textContent).toBe('Bold');
  expect(container.querySelector('script')).toBe(null);
  expect(container.querySelector('a').getAttribute('href')).toBe(null);
  expect(window.attacked).toBeUndefined();
});

test('TXT>MD starts on, formats plain-text notes, and reversibly toggles the original text', () => {
  const text = 'PROJECT NOTES\n\n**Plan**\n* First\n* Second\n\nLine one\nLine two\n\nhttps://example.com';
  state.snapshot.items = [{ ...original, text }];
  render();
  const toggle = container.querySelector('.feed-format-toggle');
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelector('.feed-note h4').textContent).toBe('PROJECT NOTES');
  expect(container.querySelector('.feed-note strong').textContent).toBe('Plan');
  expect(container.querySelectorAll('.feed-note li')).toHaveLength(2);
  expect(container.querySelector('.feed-note br')).not.toBe(null);
  expect(container.querySelector('.feed-note a').href).toBe('https://example.com/');
  act(() => Simulate.click(toggle));
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect(container.querySelector('.feed-plain-text').textContent).toBe(text);
  expect(container.querySelector('.feed-note strong')).toBe(null);
  // A saved update should respect the user's current display setting.
  state = { ...state, snapshot: { folder: '/notes', items: [{ ...original, modified: 2000, text: '**Updated**' }] } };
  render();
  expect(container.querySelector('.feed-plain-text').textContent).toBe('**Updated**');
  act(() => Simulate.click(toggle));
  expect(container.querySelector('.feed-note strong').textContent).toBe('Updated');
});

test('copying keeps the original source and Open in app hands the file to the desktop', async () => {
  const text = '# Heading\n\n* First\n* Second';
  state.snapshot.items = [{ ...original, text }];
  navigator.clipboard = { writeText: jest.fn().mockResolvedValue() };
  render();
  const action = label => [...container.querySelectorAll('.feed-card-actions button')].find(button => button.textContent === label);
  await act(async () => Simulate.click(action('Copy')));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(text);
  await act(async () => Simulate.click(action('Open in app')));
  expect(state.openExternally).toHaveBeenCalledWith(state.snapshot.items[0]);
  expect(container.querySelector('[role="alert"]')).toBe(null);
  expect(container.querySelector('dialog')).toBe(null);
  state.openExternally.mockRejectedValueOnce(new Error('No desktop app is set up to open this file.'));
  await act(async () => Simulate.click(action('Open in app')));
  expect(container.querySelector('[role="alert"]').textContent).toContain('No desktop app');
  await act(async () => Simulate.click(action('Edit in CotEditor')));
  expect(state.openExternally).toHaveBeenLastCalledWith(state.snapshot.items[0], { editor: true });
});

test('DOCX appears under Notes with searchable, copyable text and an original link in its preview', async () => {
  const text = 'Word document #practice\n\nExtracted paragraph';
  state.snapshot.items = [
    { ...original, path: 'practice.docx', name: 'practice.docx', text, url: 'blob:word-document' },
    { path: 'photo.png', name: 'photo.png', type: 'image', modified: 1000, size: 10, url: 'blob:photo' },
  ];
  navigator.clipboard = { writeText: jest.fn().mockResolvedValue() };
  render();
  const notes = [...container.querySelectorAll('nav button')].find(button => button.textContent.startsWith('Notes'));
  expect(notes.textContent).toBe('Notes1');
  act(() => Simulate.click(notes));
  act(() => Simulate.change(container.querySelector('input[type="search"]'), { target: { value: '#practice' } }));
  expect(container.querySelectorAll('.feed-card')).toHaveLength(1);
  expect(container.querySelector('.feed-card h2').textContent).toBe('practice.docx');
  await act(async () => Simulate.click([...container.querySelectorAll('.feed-card-actions button')].find(button => button.textContent === 'Copy')));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(text);
  await act(async () => Simulate.click([...container.querySelectorAll('.feed-card-actions button')].find(button => button.textContent === 'Open in app')));
  expect(state.openExternally).toHaveBeenCalledWith(state.snapshot.items[0]);
  expect(container.querySelector('.feed-card').textContent).toContain('Extracted paragraph');
});

test('an image enlarges in the viewer and also opens in its desktop app', async () => {
  state.snapshot.items = [{ path: 'court.png', name: 'court.png', type: 'image', modified: 1000, size: 10, url: 'blob:photo' }];
  render();
  const action = label => [...container.querySelectorAll('.feed-card-actions button')].find(button => button.textContent === label);
  await act(async () => Simulate.click(action('Open in app')));
  expect(state.openExternally).toHaveBeenCalledWith(state.snapshot.items[0]);
  act(() => Simulate.click(action('Enlarge here')));
  expect(container.querySelector('dialog img').getAttribute('src')).toBe('blob:photo');
  act(() => Simulate.click(container.querySelector('dialog button')));
  expect(container.querySelector('dialog')).toBe(null);
});

test('PDF sidebar filter lists searchable paths that open separately without loading an inline preview', () => {
  const pdf = { path: 'references/guide.pdf', name: 'guide.pdf', type: 'pdf', modified: 1000, size: 100, url: '/files/references/guide.pdf' };
  state.snapshot.items = [original, pdf];
  render();
  const filter = [...container.querySelectorAll('nav button')].find(button => button.textContent.startsWith('PDFs'));
  expect(filter.textContent).toBe('PDFs1');
  act(() => Simulate.click(filter));
  expect(container.querySelectorAll('.feed-card')).toHaveLength(1);
  const link = container.querySelector('.feed-pdf-link');
  expect(link.textContent).toContain(pdf.path);
  expect(link.getAttribute('href')).toBe(pdf.url);
  expect(link.target).toBe('_blank');
  expect(link.rel).toBe('noreferrer');
  expect(container.querySelector('.feed-card iframe, .feed-card embed, .feed-card object, .feed-card video, .feed-card img')).toBe(null);
  act(() => Simulate.change(container.querySelector('input[type="search"]'), { target: { value: 'references' } }));
  expect(container.querySelectorAll('.feed-card')).toHaveLength(1);
  act(() => Simulate.change(container.querySelector('input[type="search"]'), { target: { value: 'missing' } }));
  expect(container.querySelectorAll('.feed-card')).toHaveLength(0);
});

test('the filename in the header renames the file, reporting what the folder refuses', async () => {
  render();
  const title = () => container.querySelector('.feed-file-name button');
  expect(title().textContent).toBe('note.txt');
  act(() => Simulate.click(title()));
  const field = container.querySelector('.feed-rename input');
  expect(field.value).toBe('note.txt');
  act(() => Simulate.change(field, { target: { value: 'Bits and bytes' } }));
  await act(async () => Simulate.submit(container.querySelector('.feed-rename')));
  expect(state.renameItem).toHaveBeenCalledWith(original, 'Bits and bytes');
  expect(container.querySelector('.feed-rename')).toBe(null);
  state.renameItem.mockRejectedValueOnce(new Error('A file with that name is already in this folder.'));
  act(() => Simulate.click(title()));
  act(() => Simulate.change(container.querySelector('.feed-rename input'), { target: { value: 'taken.txt' } }));
  await act(async () => Simulate.submit(container.querySelector('.feed-rename')));
  expect(container.querySelector('[role="alert"]').textContent).toContain('already in this folder');
  expect(container.querySelector('.feed-rename input').value).toBe('taken.txt');
  act(() => Simulate.click([...container.querySelectorAll('.feed-rename button')].find(button => button.textContent === 'Cancel')));
  expect(container.querySelector('.feed-rename')).toBe(null);
  expect(title().textContent).toBe('note.txt');
});

test('the sort button cycles newest, created, name, and folder order, and is remembered', () => {
  state.snapshot.items = [{ ...original, path: 'other.md', name: 'other.md', modified: 2000 }, original];
  render();
  const names = () => [...container.querySelectorAll('.feed-file-name button')].map(button => button.textContent);
  const sort = () => container.querySelector('.feed-sort');
  expect(names()).toEqual(['other.md', 'note.txt']);
  expect(sort().getAttribute('aria-pressed')).toBe('false');
  act(() => Simulate.click(sort()));
  // Without creation dates the created sort falls back to modified, oldest first.
  expect(names()).toEqual(['note.txt', 'other.md']);
  expect(sort().textContent).toContain('Created');
  expect(localStorage.getItem('feed-sort')).toBe('created');
  act(() => root.unmount());
  root = createRoot(container);
  render();
  expect(names()).toEqual(['note.txt', 'other.md']);
  act(() => Simulate.click(container.querySelector('.feed-sort')));
  expect(sort().textContent).toBe('Sort: Name A–Z');
  act(() => Simulate.click(container.querySelector('.feed-sort')));
  expect(sort().textContent).toBe('Sort: Folder');
  expect(container.querySelector('.feed-navbar select option').textContent).toBe('1–2 · (top level)');
  act(() => Simulate.click(container.querySelector('.feed-sort')));
  expect(names()).toEqual(['other.md', 'note.txt']);
  expect(localStorage.getItem('feed-sort')).toBe('recent');
});

test('one navbar State button toggles every card between Collapsed and Expanded across every card and is remembered', () => {
  const long = { ...original, path: 'long.md', name: 'long.md', modified: 2000, text: 'Line\n'.repeat(40) };
  state.snapshot.items = [long, original];
  render();
  const clipped = () => container.querySelectorAll('.feed-note--clipped').length;
  const toggle = () => container.querySelector('.feed-navbar .feed-expand-all');
  const cardButton = () => [...container.querySelectorAll('.feed-card-actions button')].find(button => /Read more|Collapse/.test(button.textContent));
  expect(clipped()).toBe(1);
  expect(toggle().textContent).toBe('State: Collapsed');
  act(() => Simulate.click(toggle()));
  expect(clipped()).toBe(0);
  expect(toggle().textContent).toBe('State: Expanded');
  expect(cardButton().textContent).toBe('Collapse');
  expect(localStorage.getItem('feed-expand')).toBe('true');
  act(() => root.unmount());
  root = createRoot(container);
  render();
  expect(clipped()).toBe(0);
  act(() => Simulate.click(cardButton()));
  expect(clipped()).toBe(1);
  act(() => Simulate.click(toggle()));
  expect(clipped()).toBe(1);
  expect(toggle().textContent).toBe('State: Collapsed');
  expect(localStorage.getItem('feed-expand')).toBe('false');
  act(() => Simulate.click(cardButton()));
  expect(clipped()).toBe(0);
  act(() => Simulate.click(toggle()));
  act(() => Simulate.click(toggle()));
  expect(clipped()).toBe(1);
});

test('expanded long note footers are sticky, collapsed and short note footers are static, and Collapse scrolls an off-screen card header into view', () => {
  const long = { ...original, path: 'long.md', name: 'long.md', modified: 2000, text: 'Line\n'.repeat(40) };
  const photo = { path: 'photo.png', name: 'photo.png', type: 'image', modified: 500, size: 10, url: 'blob:photo' };
  state.snapshot.items = [long, original, photo];
  render();
  const footerFor = path => container.querySelector(`article[data-feed-path="${path}"] .feed-card-footer`);
  const cardToggle = path => [...container.querySelectorAll(`article[data-feed-path="${path}"] .feed-card-actions button`)].find(button => /Read more|Collapse/.test(button.textContent));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(false);
  expect(footerFor('note.txt').classList.contains('feed-card-footer--sticky')).toBe(false);
  expect(footerFor('photo.png').classList.contains('feed-card-footer--sticky')).toBe(false);

  act(() => Simulate.click(cardToggle('long.md')));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(true);
  expect(footerFor('note.txt').classList.contains('feed-card-footer--sticky')).toBe(false);

  const scroller = container.querySelector('.feed-scroll');
  const longCard = container.querySelector('article[data-feed-path="long.md"]');
  const scrollIntoView = jest.fn();
  longCard.scrollIntoView = scrollIntoView;
  scroller.getBoundingClientRect = () => ({ top: 100 });
  longCard.getBoundingClientRect = () => ({ top: 100 });

  // Card header is already visible: Collapse must not scroll.
  act(() => Simulate.click(cardToggle('long.md')));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(false);
  expect(scrollIntoView).not.toHaveBeenCalled();

  // Re-expand and position the card header above the .feed-scroll viewport: Collapse scrolls it into view.
  act(() => Simulate.click(cardToggle('long.md')));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(true);
  longCard.getBoundingClientRect = () => ({ top: -250 });
  act(() => Simulate.click(cardToggle('long.md')));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(false);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });

  // Navbar State: Expanded makes long note sticky without affecting short notes or images; State: Collapsed does not scroll.
  scrollIntoView.mockClear();
  act(() => Simulate.click(container.querySelector('.feed-navbar .feed-expand-all')));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(true);
  expect(footerFor('note.txt').classList.contains('feed-card-footer--sticky')).toBe(false);
  expect(footerFor('photo.png').classList.contains('feed-card-footer--sticky')).toBe(false);
  act(() => Simulate.click(container.querySelector('.feed-navbar .feed-expand-all')));
  expect(footerFor('long.md').classList.contains('feed-card-footer--sticky')).toBe(false);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test('the navbar shows 15 files per chunk with Prev, Next, and a chunk picker', () => {
  state.snapshot.items = Array.from({ length: 32 }, (_, index) => ({ ...original, path: `n${index}.txt`, name: `n${index}.txt`, modified: 1000 - index }));
  render();
  const cards = () => [...container.querySelectorAll('.feed-card h2')].map(heading => heading.textContent);
  const nav = label => container.querySelector(`.feed-navbar [aria-label="${label}"]`);
  expect(cards()).toHaveLength(15);
  expect(cards()[0]).toBe('n0.txt');
  expect(nav('Previous chunk').disabled).toBe(true);
  act(() => Simulate.click(nav('Next chunk')));
  expect(cards()[0]).toBe('n15.txt');
  act(() => Simulate.change(nav('Chunk'), { target: { value: '2' } }));
  expect(cards()).toEqual(['n30.txt', 'n31.txt']);
  expect(nav('Next chunk').disabled).toBe(true);
  expect(document.activeElement).toBe(container.querySelector('.feed-scroll'));
  const press = (key, target = document.body) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  press('ArrowLeft');
  expect(cards()[0]).toBe('n15.txt');
  press('ArrowRight');
  expect(cards()[0]).toBe('n30.txt');
  press('ArrowRight');
  expect(cards()[0]).toBe('n30.txt');
  press('ArrowLeft', container.querySelector('input[type="search"]'));
  expect(cards()[0]).toBe('n30.txt');
  act(() => Simulate.click(container.querySelector('.feed-chunk-toggle')));
  expect(cards()).toHaveLength(32);
  expect(localStorage.getItem('feed-chunked')).toBe('false');
});

test('right-clicking highlighted note text reads it aloud; while reading, right-click (even on a selection) or Esc stops', async () => {
  jest.useFakeTimers();
  const spoken = [];
  const synth = { speak: jest.fn(utterance => spoken.push(utterance.text)), cancel: jest.fn(), getVoices: () => [{ name: 'Ava (Premium)', lang: 'en-US' }], speaking: false, paused: false };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
  try {
    state.snapshot.items = [{ ...original, text: 'Be still. And know that I am God.' }];
    render();
    const note = container.querySelector('.feed-note');
    const rightClick = target => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      act(() => { target.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(rightClick(note)).toBe(false);
    const range = document.createRange();
    range.selectNodeContents(note);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    expect(rightClick(note)).toBe(true);
    act(() => { jest.advanceTimersByTime(50); });
    expect(spoken).toEqual(['Be still.']);
    expect(container.querySelector('.feed-reading').textContent).toContain('Reading aloud');
    expect(rightClick(note)).toBe(true);
    expect(container.querySelector('.feed-reading')).toBe(null);
    expect(rightClick(note)).toBe(true);
    expect(container.querySelector('.feed-reading')).not.toBe(null);
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(container.querySelector('.feed-reading')).toBe(null);
    window.getSelection().removeAllRanges();
  } finally {
    jest.useRealTimers();
    delete window.SpeechSynthesisUtterance;
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined });
  }
});

test('slideshow button appears only with images, opens at 1 / N, wraps on arrows, pauses on Space, cycles interval, and closes via cancel or button', () => {
  jest.useFakeTimers();
  try {
    render();
    expect(container.querySelector('.feed-slideshow-start')).toBe(null);

    const img1 = { path: 'a.png', name: 'a.png', type: 'image', modified: 3000, size: 10, url: 'blob:a' };
    const img2 = { path: 'b.png', name: 'b.png', type: 'image', modified: 2000, size: 10, url: 'blob:b' };
    const img3 = { path: 'c.png', name: 'c.png', type: 'image', modified: 1000, size: 10, url: 'blob:c' };
    state = { ...state, snapshot: { folder: '/notes', items: [original, img1, img2, img3] } };
    render();

    const start = container.querySelector('.feed-slideshow-start');
    expect(start).not.toBe(null);
    expect(start.textContent).toBe('Slideshow');

    act(() => Simulate.click(start));
    const dialog = () => container.querySelector('dialog');
    const counter = () => container.querySelector('.feed-dialog-counter').textContent;
    const shownImg = () => container.querySelector('dialog img').getAttribute('src');
    const playBtn = () => container.querySelector('dialog [aria-label*="slideshow"]');
    const intervalBtn = () => container.querySelector('dialog [aria-label^="Slideshow interval"]');

    expect(dialog()).not.toBe(null);
    expect(counter()).toBe('1 / 3');
    expect(shownImg()).toBe('blob:a');
    expect(playBtn().textContent).toBe('Pause');

    const press = (key, options = {}, target = document.body) => act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
    });

    // ArrowRight advances, ArrowLeft wraps from first to last.
    press('ArrowRight');
    expect(counter()).toBe('2 / 3');
    expect(shownImg()).toBe('blob:b');
    press('ArrowLeft');
    expect(counter()).toBe('1 / 3');
    press('ArrowLeft');
    expect(counter()).toBe('3 / 3');
    expect(shownImg()).toBe('blob:c');

    // Keys ignored when modifier held or focus is in an input.
    press('ArrowRight', { ctrlKey: true });
    expect(counter()).toBe('3 / 3');
    press('ArrowRight', {}, container.querySelector('input[type="search"]'));
    expect(counter()).toBe('3 / 3');

    // Timer advances automatically after default 5s, and a manual step restarts the timer.
    act(() => { jest.advanceTimersByTime(3000); });
    press('ArrowRight');
    expect(counter()).toBe('1 / 3');
    act(() => { jest.advanceTimersByTime(3000); });
    expect(counter()).toBe('1 / 3');
    act(() => { jest.advanceTimersByTime(2000); });
    expect(counter()).toBe('2 / 3');
    expect(shownImg()).toBe('blob:b');

    press(' ');
    expect(playBtn().textContent).toBe('Play');
    act(() => { jest.advanceTimersByTime(10000); });
    expect(counter()).toBe('2 / 3');
    press(' ');
    expect(playBtn().textContent).toBe('Pause');

    // Interval cycles 5 -> 10 -> 3 -> 5 and persists to localStorage.
    expect(intervalBtn().textContent).toBe('5s');
    act(() => Simulate.click(intervalBtn()));
    expect(intervalBtn().textContent).toBe('10s');
    expect(localStorage.getItem('feed-slideshow-seconds')).toBe('10');
    act(() => Simulate.click(intervalBtn()));
    expect(intervalBtn().textContent).toBe('3s');
    expect(localStorage.getItem('feed-slideshow-seconds')).toBe('3');
    act(() => Simulate.click(intervalBtn()));
    expect(intervalBtn().textContent).toBe('5s');
    expect(localStorage.getItem('feed-slideshow-seconds')).toBe('5');

    // Cancel event (Esc) removes the dialog.
    act(() => { dialog().dispatchEvent(new Event('cancel')); });
    expect(dialog()).toBe(null);

    // Clicking an image in the feed opens it paused at its own index (not 0), and × closes it.
    const enlargeButtons = [...container.querySelectorAll('.feed-card-actions button')].filter(b => b.textContent === 'Enlarge here');
    act(() => Simulate.click(enlargeButtons[1]));
    expect(counter()).toBe('2 / 3');
    expect(shownImg()).toBe('blob:b');
    expect(playBtn().textContent).toBe('Play');
    act(() => { jest.advanceTimersByTime(10000); });
    expect(counter()).toBe('2 / 3');

    act(() => Simulate.click(container.querySelector('dialog [aria-label="Close preview"]')));
    expect(dialog()).toBe(null);

    // Slideshow follows filtered sort order (e.g. Created = oldest first).
    act(() => Simulate.click(container.querySelector('.feed-sort')));
    act(() => Simulate.click(container.querySelector('.feed-slideshow-start')));
    expect(shownImg()).toBe('blob:c');
    expect(counter()).toBe('1 / 3');
    act(() => Simulate.click(container.querySelector('dialog [aria-label="Close preview"]')));
  } finally {
    jest.useRealTimers();
  }
});

test('slideshow runs across all chunks, pauses when tab is hidden, preloads next, keeps audio speed keys active, supports touch swipe and fullscreen', () => {
  jest.useFakeTimers();
  const preloaded = [];
  const RealImage = window.Image;
  window.Image = function () {
    return { set src(value) { preloaded.push(value); } };
  };
  const images = Array.from({ length: 18 }, (_, index) => ({
    path: `img${index}.png`,
    name: `img${index}.png`,
    type: 'image',
    modified: 10000 - index,
    size: 10,
    url: `blob:${index}`,
  }));
  const song = { path: 'song.mp3', name: 'song.mp3', type: 'audio', modified: 20000, size: 10, url: 'blob:song' };
  state.snapshot.items = [song, ...images];
  try {
    render();
    // Only 15 cards are mounted in chunk 0, yet slideshow covers all 18 images.
    expect(container.querySelectorAll('.feed-card')).toHaveLength(15);
    const audio = container.querySelector('audio');
    Object.defineProperty(audio, 'paused', { configurable: true, value: false });
    Object.defineProperty(audio, 'ended', { configurable: true, value: false });

    act(() => Simulate.click(container.querySelector('.feed-slideshow-start')));
    expect(container.querySelector('.feed-dialog-counter').textContent).toBe('1 / 18');
    expect(preloaded).toContain('blob:1');

    // Audio playback rate shortcut '+' still works while slideshow is open.
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true })); });
    expect(audio.playbackRate).toBe(1.1);

    // Navigate to image 17 (last) via ArrowLeft, then close: feed jumps to chunk 1 containing img17.png.
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(container.querySelector('.feed-dialog-counter').textContent).toBe('18 / 18');
    act(() => Simulate.click(container.querySelector('dialog [aria-label="Close preview"]')));
    expect(container.querySelector('article[data-feed-path="img17.png"]')).not.toBe(null);

    // Reopen slideshow and test document.hidden pausing the timer.
    act(() => Simulate.click(container.querySelector('.feed-slideshow-start')));
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { jest.advanceTimersByTime(10000); });
    expect(container.querySelector('.feed-dialog-counter').textContent).toBe('1 / 18');

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { jest.advanceTimersByTime(5000); });
    expect(container.querySelector('.feed-dialog-counter').textContent).toBe('2 / 18');

    // Touch swipe left (> 50px) advances to next; swipe right goes previous.
    const stage = container.querySelector('.feed-dialog-stage');
    act(() => Simulate.touchStart(stage, { touches: [{ clientX: 200, clientY: 100 }] }));
    act(() => Simulate.touchEnd(stage, { changedTouches: [{ clientX: 120, clientY: 105 }] }));
    expect(container.querySelector('.feed-dialog-counter').textContent).toBe('3 / 18');
    act(() => Simulate.touchStart(stage, { touches: [{ clientX: 100, clientY: 100 }] }));
    act(() => Simulate.touchEnd(stage, { changedTouches: [{ clientX: 180, clientY: 100 }] }));
    expect(container.querySelector('.feed-dialog-counter').textContent).toBe('2 / 18');

    // Fullscreen toggle calls requestFullscreen / exitFullscreen safely when present.
    const dialogEl = container.querySelector('dialog');
    dialogEl.requestFullscreen = jest.fn().mockResolvedValue();
    document.exitFullscreen = jest.fn().mockResolvedValue();
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true })); });
    expect(dialogEl.requestFullscreen).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: dialogEl });
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', bubbles: true })); });
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
  } finally {
    window.Image = RealImage;
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    delete document.exitFullscreen;
    jest.useRealTimers();
  }
});

test('slideshow keeps current image by path on list refresh, clamps if removed, and closes when empty', () => {
  const imgA = { path: 'a.png', name: 'a.png', type: 'image', modified: 3000, size: 10, url: 'blob:a' };
  const imgB = { path: 'b.png', name: 'b.png', type: 'image', modified: 2000, size: 10, url: 'blob:b' };
  const imgC = { path: 'c.png', name: 'c.png', type: 'image', modified: 1000, size: 10, url: 'blob:c' };
  const imgX = { path: 'x.png', name: 'x.png', type: 'image', modified: 4000, size: 10, url: 'blob:x' };
  state.snapshot.items = [imgA, imgB, imgC];
  render();

  const enlargeButtons = [...container.querySelectorAll('.feed-card-actions button')].filter(b => b.textContent === 'Enlarge here');
  act(() => Simulate.click(enlargeButtons[2]));
  expect(container.querySelector('.feed-dialog-counter').textContent).toBe('3 / 3');
  expect(container.querySelector('dialog img').getAttribute('src')).toBe('blob:c');

  // Prepend imgX and apply updates: imgC moves from index 2 to index 3, so dialog stays on imgC.
  state = { ...state, snapshot: { folder: '/notes', items: [imgX, imgA, imgB, imgC] } };
  render();
  act(() => Simulate.click(container.querySelector('.feed-update')));
  expect(container.querySelector('.feed-dialog-counter').textContent).toBe('4 / 4');
  expect(container.querySelector('dialog img').getAttribute('src')).toBe('blob:c');

  // Remove imgC: index 3 clamps to 2 (last remaining image, imgB).
  state = { ...state, snapshot: { folder: '/notes', items: [imgX, imgA, imgB] } };
  render();
  act(() => Simulate.click(container.querySelector('.feed-update')));
  expect(container.querySelector('.feed-dialog-counter').textContent).toBe('3 / 3');
  expect(container.querySelector('dialog img').getAttribute('src')).toBe('blob:b');

  // Remove all images: dialog closes automatically.
  state = { ...state, snapshot: { folder: '/notes', items: [original] } };
  render();
  act(() => Simulate.click(container.querySelector('.feed-update')));
  expect(container.querySelector('dialog')).toBe(null);
});
