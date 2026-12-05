export type ConversationThread = {
  id: string;
  title: string;
  pinned?: boolean;
  spaceId?: string | null;
  messages: Array<{ id: string; role: 'user' | 'assistant'; content: string }>;
};

export type ConversationSpace = { id: string; name: string; threadIds: string[] };

export function searchConversations(threads: ConversationThread[], query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return threads;
  return threads.filter((thread) => {
    const haystack = [thread.title, ...thread.messages.map((message) => message.content)]
      .join('\n')
      .toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export function renameConversation(thread: ConversationThread, title: string): ConversationThread {
  const normalized = title.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!normalized) throw new Error('Conversation title cannot be empty');
  return { ...thread, title: normalized };
}

export function pinConversation(thread: ConversationThread, pinned = true): ConversationThread {
  return { ...thread, pinned };
}

export function organizeConversation(
  thread: ConversationThread,
  space: ConversationSpace | null,
): ConversationThread {
  return { ...thread, spaceId: space?.id ?? null };
}

export function branchConversation(
  source: ConversationThread,
  fromMessageId: string,
  childThreadId: string,
  title = `${source.title} branch`,
): ConversationThread {
  const index = source.messages.findIndex((message) => message.id === fromMessageId);
  if (index < 0) throw new Error('Branch point was not found');
  return {
    ...source,
    id: childThreadId,
    title: title.trim().slice(0, 120),
    pinned: false,
    messages: source.messages.slice(0, index + 1).map((message) => ({ ...message })),
  };
}

export function editMessage(
  thread: ConversationThread,
  messageId: string,
  content: string,
): ConversationThread {
  const index = thread.messages.findIndex((message) => message.id === messageId);
  if (index < 0) throw new Error('Message was not found');
  const next = thread.messages.slice(0, index + 1).map((message) => ({ ...message }));
  next[index] = { ...next[index]!, content: content.trim() };
  return { ...thread, messages: next };
}

export function regenerateFromMessage(thread: ConversationThread, assistantMessageId: string) {
  const index = thread.messages.findIndex((message) => message.id === assistantMessageId);
  if (index < 0 || thread.messages[index]?.role !== 'assistant') {
    throw new Error('Assistant message was not found');
  }
  return { ...thread, messages: thread.messages.slice(0, index) };
}
