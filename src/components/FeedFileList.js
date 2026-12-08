import React, { useState } from 'react';
import { folderOf } from '../utils/feedUtils';

export const CHAT_PAGES = [
  ['tutor', 'Tutor'],
  ['teacher', 'Teacher'],
  ['topic_teacher', 'Topic teacher'],
  ['literature_teacher', 'Literature teacher'],
  ['economic_teacher', 'Economics teacher'],
  ['spiritual_teacher', 'Spiritual teacher'],
  ['quiz-chat', 'Quiz chat'],
];

const ICONS = { note: 'Aa', image: '▧', video: '▶', audio: '♪', pdf: 'PDF' };
const selectable = item => item.type === 'note' && Boolean(item.text?.trim());

export default function FeedFileList({ items, sort, chunk, chunkSize, chunked, chunkItems, currentPaths, picked,
  onToggle, onSelectChunk, onOpen, onCopy, onPractise, onClear, status, showChatPages, chatPage, onChatPage }) {
  const [rowLimit, setRowLimit] = useState(300);
  const [collapsed, setCollapsed] = useState(() => new Set());
  const requiredRows = chunked ? (chunk + 1) * chunkSize : 300;
  const visibleCount = Math.max(rowLimit, requiredRows);
  const visibleItems = items.slice(0, visibleCount);
  const groups = [];
  if (sort === 'folder') {
    for (const item of visibleItems) {
      const folder = folderOf(item.path);
      const group = groups[groups.length - 1];
      if (group?.folder === folder) group.items.push(item);
      else groups.push({ folder, items: [item] });
    }
  }
  const toggleFolder = folder => setCollapsed(previous => {
    const next = new Set(previous);
    if (next.has(folder)) next.delete(folder); else next.add(folder);
    return next;
  });
  const renderFile = (item, depth = 0) => <div key={item.path} title={item.path}
    className={`feed-file-row${currentPaths.has(item.path) ? ' feed-file-row--current' : ''}${picked.has(item.path) ? ' feed-file-row--picked' : ''}`}
    style={{ paddingLeft: `${depth * 12}px` }}>
    <input type="checkbox" checked={picked.has(item.path)} disabled={!selectable(item)}
      aria-label={`Select ${item.path}`} onChange={event => onToggle(item.path, event.target.checked)} />
    <span className={`feed-file-list-icon feed-file-icon--${item.type}`} aria-hidden="true">{ICONS[item.type]}</span>
    <button type="button" className="feed-file-list-name" title={item.path} onClick={() => onOpen(item)}>{item.name}</button>
  </div>;

  return <section className="feed-file-list" aria-label="Feed files">
    <div className="feed-file-list-tools">
      <button type="button" onClick={onSelectChunk} disabled={!chunkItems.some(selectable)}>Select chunk</button>
    </div>
    {picked.size > 0 && <div className="feed-file-selection">
      <span className="feed-file-selection-count">{picked.size} selected</span>
      <div className="feed-file-selection-actions">
        <button type="button" onClick={onCopy}>Copy</button>
        <button type="button" onClick={onPractise}>Practise</button>
        {showChatPages && <select aria-label="Open chat page" value={chatPage} onChange={event => onChatPage(event.target.value)}>
          <option value="">Chat page…</option>
          {CHAT_PAGES.map(([page, label]) => <option key={page} value={page}>{label}</option>)}
        </select>}
        <button type="button" onClick={onClear}>Clear</button>
      </div>
      {status && <p className="feed-file-selection-status" role="status">{status}</p>}
    </div>}
    <div className="feed-file-list-scroll">
      {sort === 'folder' ? groups.map(group => {
        const isCollapsed = collapsed.has(group.folder);
        const depth = group.folder === '(top level)' ? 0 : group.folder.split('/').length;
        return <div className="feed-file-group" key={group.folder}>
          <button type="button" className="feed-file-group-toggle" aria-expanded={!isCollapsed}
            style={{ paddingLeft: `${depth * 12}px` }} onClick={() => toggleFolder(group.folder)}>
            <span aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span><span>{group.folder}</span>
          </button>
          {!isCollapsed && group.items.map(item => renderFile(item, depth + 1))}
        </div>;
      }) : visibleItems.map(item => renderFile(item))}
      {items.length > visibleCount && <button type="button" className="feed-file-list-more"
        onClick={() => setRowLimit(visibleCount + 300)}>Show more files</button>}
    </div>
  </section>;
}
