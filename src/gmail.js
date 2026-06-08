// Thin wrappers around the Gmail REST API. `q` is the raw Gmail search query
// (same mini-language as the Gmail web UI search box).

/**
 * List all thread IDs matching the query, paginating through every page.
 * Stops early once `max` ids are collected (max <= 0 / undefined = no cap).
 */
export async function listThreadIds(gmail, q, max) {
  const ids = [];
  let pageToken;
  const cap = max && max > 0 ? max : Infinity;

  do {
    const { data } = await gmail.users.threads.list({
      userId: 'me',
      q,
      maxResults: 100,
      pageToken,
    });
    for (const t of data.threads || []) {
      ids.push(t.id);
      if (ids.length >= cap) return ids;
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return ids;
}

/**
 * Fetch a full thread with every message in raw RFC822 form.
 * Returns { id, messages: [{ id, threadId, labelIds, snippet, internalDate, raw }] }
 * in thread order. `raw` is base64url-encoded RFC822 (decode in parse.js).
 *
 * Note: threads.get does NOT support format='raw' (only full/metadata/minimal),
 * so we get the ordered message ids via threads.get(minimal), then fetch each
 * message's raw body via messages.get(raw) — which itself returns labelIds,
 * snippet and internalDate alongside the raw bytes.
 */
export async function getThreadMessages(gmail, id) {
  const { data: thread } = await gmail.users.threads.get({
    userId: 'me',
    id,
    format: 'minimal',
  });

  const messages = [];
  for (const m of thread.messages || []) {
    const { data } = await gmail.users.messages.get({
      userId: 'me',
      id: m.id,
      format: 'raw',
    });
    messages.push(data);
  }
  return { id, messages };
}
