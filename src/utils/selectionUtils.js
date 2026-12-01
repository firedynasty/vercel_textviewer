import { visibleChatMarkdown } from './chatUtils';

// Format picked notes for another chat page, including previews that were cut short.
export function selectionText(items) {
  return items.map(item => {
    const text = visibleChatMarkdown(item.text || '');
    return `Source: ${item.path}\n\n${text}${item.truncated ? '\n[Preview limited: the file is longer than this]' : ''}`;
  }).join('\n\n---\n\n');
}
