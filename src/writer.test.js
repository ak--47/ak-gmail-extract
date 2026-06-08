import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  sanitizeName,
  slugifyQuery,
  writeThread,
  writeManifest,
  loadThreadSummaries,
  threadAlreadyExtracted,
} from './writer.js';

const CRLF = '\r\n';

async function tmp() {
  return mkdtemp(join(tmpdir(), 'akx-test-'));
}

test('sanitizeName replaces path-illegal chars and collapses whitespace', () => {
  assert.equal(sanitizeName('a/b\\c:d*e?f%g|h"i<j>k'), 'a-b-c-d-e-f-g-h-i-j-k');
  assert.equal(sanitizeName('  hello   world  '), 'hello world');
  assert.equal(sanitizeName('a\x00\x1fb'), 'ab');
});

test('sanitizeName falls back when empty, and caps length at 120', () => {
  assert.equal(sanitizeName(''), 'untitled');
  assert.equal(sanitizeName('', 'fallbk'), 'fallbk');
  assert.equal(sanitizeName('x'.repeat(200)).length, 120);
});

test('slugifyQuery produces a readable slug + 6-char hash suffix', () => {
  const slug = slugifyQuery('from:bob@acme.com');
  assert.match(slug, /^from-bob-acme-com-[0-9a-f]{6}$/);
  assert.equal(slugifyQuery('{from:a}'), slugifyQuery('{from:a}')); // deterministic
  assert.match(slugifyQuery('{from:a}'), /^from-a-[0-9a-f]{6}$/); // braces stripped
});

test('slugifyQuery hash disambiguates queries that truncate to the same slug', () => {
  const a = slugifyQuery('a'.repeat(70) + 'X');
  const b = slugifyQuery('a'.repeat(70) + 'Y');
  assert.notEqual(a, b); // different queries => different folders
  assert.equal(a.slice(0, -7), b.slice(0, -7)); // same readable prefix
});

function message({ id, from, to, cc = [], subject, snippet, date, body, attachments = [] }) {
  const eml = Buffer.from(
    [
      `From: ${from.name} <${from.address}>`,
      `To: ${to.map((a) => `${a.name} <${a.address}>`).join(', ')}`,
      `Subject: ${subject}`,
      '',
      body,
      '',
    ].join(CRLF),
    'utf8'
  );
  const record = {
    messageId: id,
    from,
    to,
    cc,
    subject,
    snippet,
    date,
  };
  return { eml, record, attachments };
}

test('writeThread writes mbox (mboxrd-escaped), thread.json, and attachments', async () => {
  const dir = await tmp();
  try {
    const messages = [
      message({
        id: 'msgA',
        from: { name: 'Me', address: 'me@gmail.com' },
        to: [{ name: 'Bob', address: 'bob@acme.com' }],
        cc: [{ name: 'Carol', address: 'carol@acme.com' }],
        subject: 'Project kickoff',
        snippet: 'Hi &amp; bye',
        date: '2024-01-02T09:30:00.000Z',
        body: ['From here we go', '>From quoted', 'normal line'].join(CRLF),
        attachments: [
          {
            filename: 'spec.pdf',
            mimeType: 'application/pdf',
            size: 8,
            content: Buffer.from('%PDF-1.4', 'latin1'),
          },
        ],
      }),
      message({
        id: 'msgB',
        from: { name: 'Dave', address: 'dave@acme.com' },
        to: [{ name: 'Me', address: 'me@gmail.com' }],
        subject: 'Re: Project kickoff',
        snippet: 'reply',
        date: '2024-01-03T10:00:00.000Z',
        body: 'thanks',
      }),
    ];

    const tj = await writeThread(dir, 'thread1', 'from:bob@acme.com', messages, {
      downloadAttachments: true,
    });

    // returned thread.json
    assert.equal(tj.threadId, 'thread1');
    assert.equal(tj.query, 'from:bob@acme.com');
    assert.equal(tj.subject, 'Project kickoff');
    assert.equal(tj.messageCount, 2);
    assert.deepEqual(
      [...tj.participants].sort(),
      ['bob@acme.com', 'carol@acme.com', 'dave@acme.com', 'me@gmail.com']
    );

    // thread.json on disk matches
    const onDisk = JSON.parse(await readFile(join(dir, 'thread1', 'thread.json'), 'utf8'));
    assert.deepEqual(onDisk.messages.map((m) => m.seq), [1, 2]);
    assert.equal(onDisk.messages[0].attachments[0].file, join('attachments', 'msgA', 'spec.pdf'));

    // attachment bytes written
    const attBytes = await readFile(join(dir, 'thread1', 'attachments', 'msgA', 'spec.pdf'));
    assert.equal(attBytes.toString('latin1'), '%PDF-1.4');

    // mbox: separator line + mboxrd escaping of "From "-prefixed body lines
    const mbox = await readFile(join(dir, 'thread1', 'thread.mbox'), 'utf8');
    assert.match(mbox, /^From me@gmail\.com /m);
    assert.match(mbox, /^>From here we go$/m); // "From " line gets one '>'
    assert.match(mbox, /^>>From quoted$/m); // already-quoted gets another '>'
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('writeThread with downloadAttachments:false records metadata but no bytes', async () => {
  const dir = await tmp();
  try {
    const messages = [
      message({
        id: 'msgA',
        from: { name: 'Me', address: 'me@gmail.com' },
        to: [{ name: 'Bob', address: 'bob@acme.com' }],
        subject: 'No bytes',
        snippet: 's',
        date: '2024-01-02T09:30:00.000Z',
        body: 'hi',
        attachments: [
          { filename: 'a.pdf', mimeType: 'application/pdf', size: 3, content: Buffer.from('abc') },
        ],
      }),
    ];
    await writeThread(dir, 'thread1', 'q', messages, { downloadAttachments: false });
    const tj = JSON.parse(await readFile(join(dir, 'thread1', 'thread.json'), 'utf8'));
    assert.equal(tj.messages[0].attachments[0].file, null);
    await assert.rejects(stat(join(dir, 'thread1', 'attachments', 'msgA', 'a.pdf')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('threadAlreadyExtracted reflects presence of thread.json', async () => {
  const dir = await tmp();
  try {
    assert.equal(await threadAlreadyExtracted(dir, 'nope'), false);
    await writeThread(
      dir,
      'thread1',
      'q',
      [
        message({
          id: 'm',
          from: { name: 'Me', address: 'me@gmail.com' },
          to: [{ name: 'Bob', address: 'bob@acme.com' }],
          subject: 's',
          snippet: 's',
          date: '2024-01-02T09:30:00.000Z',
          body: 'hi',
        }),
      ],
      { downloadAttachments: true }
    );
    assert.equal(await threadAlreadyExtracted(dir, 'thread1'), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadThreadSummaries decodes snippet entities and sorts by start date', async () => {
  const dir = await tmp();
  try {
    // later thread written first to prove sorting is by date, not write order
    await writeThread(
      dir,
      'later',
      'q',
      [
        message({
          id: 'l1',
          from: { name: 'Z', address: 'z@acme.com' },
          to: [{ name: 'Me', address: 'me@gmail.com' }],
          subject: 'Later thread',
          snippet: 'later',
          date: '2024-02-01T00:00:00.000Z',
          body: 'b',
        }),
      ],
      { downloadAttachments: true }
    );
    await writeThread(
      dir,
      'earlier',
      'q',
      [
        message({
          id: 'e1',
          from: { name: 'Me', address: 'me@gmail.com' },
          to: [{ name: 'Bob', address: 'bob@acme.com' }],
          subject: 'Earlier thread',
          snippet: 'Tom &amp; Jerry &lt;3',
          date: '2024-01-01T00:00:00.000Z',
          body: 'b',
        }),
      ],
      { downloadAttachments: true }
    );

    const summaries = await loadThreadSummaries(dir);
    assert.equal(summaries.length, 2);
    assert.deepEqual(
      summaries.map((s) => s.subject),
      ['Earlier thread', 'Later thread']
    );
    const earlier = summaries[0];
    assert.equal(earlier.messages[0].snippet, 'Tom & Jerry <3'); // entities decoded
    assert.equal(earlier.messages[0].from, 'Me <me@gmail.com>');
    assert.equal(earlier.mbox, 'earlier/thread.mbox');
    assert.equal(earlier.json, 'earlier/thread.json');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('writeManifest writes the manifest verbatim', async () => {
  const dir = await tmp();
  try {
    const manifest = { name: 'run', query: 'q', threadCount: 0, threads: [], errors: [] };
    await writeManifest(dir, manifest);
    const onDisk = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(onDisk, manifest);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
