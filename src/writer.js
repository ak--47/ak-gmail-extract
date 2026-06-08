import { mkdir, writeFile, access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/** Make a string safe for use as a single filesystem path segment. */
export function sanitizeName(name, fallback = 'untitled') {
  const cleaned = (name || '')
    .replace(/[\x00-\x1f]/g, '') // strip control chars
    .replace(/[/\\?%*:|"<>]/g, '-') // path-illegal chars
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

/**
 * Derive a readable, collision-safe folder name from a Gmail query.
 * e.g. "{from:(a@x.com b@y.com)} after:2025/10/31"
 *   -> "from-a-x-com-b-y-com-after-2025-10-31-1a2b3c"
 * The 6-char hash suffix disambiguates queries that truncate to the same slug.
 */
export function slugifyQuery(query, maxLen = 60) {
  const slug = (query || '')
    .toLowerCase()
    .replace(/[@:/]/g, ' ')
    .replace(/[{}()[\]"']/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
  const hash = createHash('sha1').update(query || '').digest('hex').slice(0, 6);
  return `${slug || 'query'}-${hash}`;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** True if a thread folder already has a thread.json (already extracted). */
export async function threadAlreadyExtracted(outDir, threadId) {
  return exists(join(outDir, threadId, 'thread.json'));
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format a Date as a unix `asctime` string for the mbox "From " separator. */
function asctime(d) {
  if (!d || isNaN(d.getTime())) d = new Date(0);
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ${d.getUTCFullYear()}`
  );
}

/**
 * Build one mbox entry for a message: a "From " separator line followed by the
 * RFC822 body with mboxrd-style escaping (lines matching /^>*From / get an
 * extra ">"). Lines normalized to LF. Returns a latin1 Buffer (byte-preserving).
 */
function buildMboxEntry(record, eml) {
  const from = record.from?.address || 'MAILER-DAEMON';
  const date = record.date ? new Date(record.date) : new Date(0);
  const sep = `From ${from} ${asctime(date)}\n`;

  const body = eml.toString('latin1').replace(/\r\n/g, '\n');
  const escaped = body
    .split('\n')
    .map((line) => (/^>*From /.test(line) ? '>' + line : line))
    .join('\n');

  const entry = sep + escaped + (escaped.endsWith('\n') ? '' : '\n') + '\n';
  return Buffer.from(entry, 'latin1');
}

/**
 * Write one fully-parsed thread to disk:
 *   <outDir>/<threadId>/thread.mbox    (the entire conversation, one file)
 *   <outDir>/<threadId>/thread.json    (guide to the messages within)
 *   <outDir>/<threadId>/attachments/<msgId>/<filename>
 *
 * `messages` is an array of { eml, record, attachments } from parse.js,
 * in thread order. `downloadAttachments=false` skips writing attachment bytes
 * (metadata still recorded in thread.json).
 */
export async function writeThread(outDir, threadId, query, messages, { downloadAttachments }) {
  const threadDir = join(outDir, threadId);
  await mkdir(threadDir, { recursive: true });

  const participants = new Set();
  const messageRecords = [];
  const mboxParts = [];

  for (let i = 0; i < messages.length; i++) {
    const { eml, record, attachments } = messages[i];
    const seq = i + 1;

    // append this message to the thread's single mbox file
    mboxParts.push(buildMboxEntry(record, eml));

    // attachments
    const attachmentMeta = [];
    if (attachments.length && downloadAttachments) {
      const attDir = join(threadDir, 'attachments', record.messageId);
      await mkdir(attDir, { recursive: true });
      const usedNames = new Set();
      for (const att of attachments) {
        const fname = sanitizeName(att.filename, 'attachment');
        let unique = fname;
        let n = 1;
        while (usedNames.has(unique)) {
          const dot = fname.lastIndexOf('.');
          unique = dot > 0 ? `${fname.slice(0, dot)}-${n}${fname.slice(dot)}` : `${fname}-${n}`;
          n++;
        }
        usedNames.add(unique);
        await writeFile(join(attDir, unique), att.content);
        attachmentMeta.push({
          filename: att.filename,
          mimeType: att.mimeType,
          size: att.size,
          file: join('attachments', record.messageId, unique),
        });
      }
    } else {
      for (const att of attachments) {
        attachmentMeta.push({
          filename: att.filename,
          mimeType: att.mimeType,
          size: att.size,
          file: null,
        });
      }
    }

    if (record.from?.address) participants.add(record.from.address);
    for (const addr of [...record.to, ...record.cc]) {
      if (addr.address) participants.add(addr.address);
    }

    messageRecords.push({
      seq,
      ...record,
      attachments: attachmentMeta,
    });
  }

  await writeFile(join(threadDir, 'thread.mbox'), Buffer.concat(mboxParts));

  const subject = messageRecords[0]?.subject || '';
  const threadJson = {
    threadId,
    query,
    subject,
    participants: [...participants],
    messageCount: messageRecords.length,
    mboxFile: 'thread.mbox',
    extractedAt: new Date().toISOString(),
    messages: messageRecords,
  };

  await writeFile(join(threadDir, 'thread.json'), JSON.stringify(threadJson, null, 2));
  return threadJson;
}

/** Write the run-level manifest summarizing the whole extraction. */
export async function writeManifest(outDir, manifest) {
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

/** Render an address object as "Name <addr>" (or just the address). */
function fmtAddr(a) {
  if (!a || !a.address) return '';
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/** Decode the common HTML entities Gmail leaves in snippets (&amp; last). */
function decodeEntities(s) {
  return (s || '')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

/**
 * Compact, LLM-navigable summary of one thread.json — enough to decide what to
 * open without reading the full thread.json / thread.mbox.
 */
function summarizeThread(tj) {
  const dates = tj.messages.map((m) => m.date).filter(Boolean).sort();
  const attachmentCount = tj.messages.reduce((n, m) => n + (m.attachments?.length || 0), 0);
  return {
    threadId: tj.threadId,
    subject: tj.subject,
    participants: tj.participants,
    messageCount: tj.messageCount,
    startDate: dates[0] || null,
    endDate: dates[dates.length - 1] || null,
    attachmentCount,
    mbox: `${tj.threadId}/${tj.mboxFile || 'thread.mbox'}`,
    json: `${tj.threadId}/thread.json`,
    messages: tj.messages.map((m) => ({
      seq: m.seq,
      date: m.date,
      from: fmtAddr(m.from),
      to: m.to.map(fmtAddr),
      cc: m.cc.map(fmtAddr),
      subject: m.subject,
      snippet: decodeEntities(m.snippet),
      attachments: (m.attachments || []).map((a) => a.filename),
    })),
  };
}

/**
 * Scan a run folder for every <threadId>/thread.json and return compact
 * per-thread summaries, sorted by start date ascending (chronological).
 * Used to build the navigation manifest — covers threads written this run AND
 * any skipped/pre-existing ones already on disk.
 */
export async function loadThreadSummaries(outDir) {
  let entries = [];
  try {
    entries = await readdir(outDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const summaries = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      const tj = JSON.parse(await readFile(join(outDir, e.name, 'thread.json'), 'utf8'));
      summaries.push(summarizeThread(tj));
    } catch {
      /* not a thread folder, or unreadable — skip */
    }
  }
  summaries.sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));
  return summaries;
}
