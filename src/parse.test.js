import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeRawMessage, parseMessage } from './parse.js';

/** Encode an RFC822 string as Gmail's base64url `raw` field. */
function toRaw(eml) {
  return Buffer.from(eml, 'utf8').toString('base64url');
}

const CRLF = '\r\n';
function eml(lines) {
  return lines.join(CRLF);
}

test('decodeRawMessage round-trips base64url (incl. -_ chars)', () => {
  // 0xFB 0xFF encodes to standard "+/8=" => base64url "-_8".
  assert.deepEqual(decodeRawMessage('-_8'), Buffer.from([0xfb, 0xff]));
  const bytes = Buffer.from([0x00, 0x10, 0xfb, 0xff, 0x7f]);
  const url = bytes.toString('base64url');
  assert.deepEqual(decodeRawMessage(url), bytes);
});

test('parseMessage extracts headers, body, and gmail-level metadata', async () => {
  const raw = toRaw(
    eml([
      'MIME-Version: 1.0',
      'From: Bob <bob@acme.com>',
      'To: Me <me@gmail.com>',
      'Cc: Carol <carol@acme.com>',
      'Subject: Project kickoff',
      'Date: Tue, 02 Jan 2024 09:30:00 +0000',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hello Bob, see attached.',
      '',
    ])
  );
  const gmailMsg = {
    id: 'm1',
    threadId: 't1',
    labelIds: ['INBOX', 'IMPORTANT'],
    snippet: 'Hello Bob',
    internalDate: '1704187800000',
    raw,
  };

  const { eml: emlBuf, record, attachments } = await parseMessage(gmailMsg);

  assert.ok(Buffer.isBuffer(emlBuf));
  assert.deepEqual(record.from, { name: 'Bob', address: 'bob@acme.com' });
  assert.deepEqual(record.to, [{ name: 'Me', address: 'me@gmail.com' }]);
  assert.deepEqual(record.cc, [{ name: 'Carol', address: 'carol@acme.com' }]);
  assert.equal(record.subject, 'Project kickoff');
  assert.match(record.bodyText, /Hello Bob, see attached\./);
  assert.equal(record.bodyHtmlPresent, false);
  assert.equal(record.date, '2024-01-02T09:30:00.000Z');
  assert.equal(record.messageId, 'm1');
  assert.deepEqual(record.labels, ['INBOX', 'IMPORTANT']);
  assert.equal(record.snippet, 'Hello Bob');
  assert.deepEqual(attachments, []);
});

test('parseMessage falls back to internalDate when no Date header', async () => {
  const internalDate = '1704187800000';
  const raw = toRaw(
    eml([
      'From: Bob <bob@acme.com>',
      'To: Me <me@gmail.com>',
      'Subject: No date header',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'body',
      '',
    ])
  );
  const { record } = await parseMessage({ id: 'm2', snippet: '', internalDate, raw });
  assert.equal(record.date, new Date(Number(internalDate)).toISOString());
});

test('parseMessage parses attachments and exposes their bytes', async () => {
  const pdf = Buffer.from('%PDF-1.4\n', 'latin1');
  const raw = toRaw(
    eml([
      'MIME-Version: 1.0',
      'From: Bob <bob@acme.com>',
      'To: Me <me@gmail.com>',
      'Subject: With attachment',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'see attached',
      '--B',
      'Content-Type: application/pdf; name="spec.pdf"',
      'Content-Disposition: attachment; filename="spec.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdf.toString('base64'),
      '--B--',
      '',
    ])
  );
  const { record, attachments } = await parseMessage({ id: 'm3', snippet: '', raw });

  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].filename, 'spec.pdf');
  assert.equal(attachments[0].mimeType, 'application/pdf');
  assert.ok(Buffer.isBuffer(attachments[0].content));
  assert.deepEqual(attachments[0].content, pdf);
  // record.attachments is the buffer-free metadata copy
  assert.deepEqual(record.attachments, [
    { filename: 'spec.pdf', mimeType: 'application/pdf', size: attachments[0].size },
  ]);
  assert.equal(attachments[0].size, pdf.length);
});

test('parseMessage names unnamed attachments from their MIME type', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const raw = toRaw(
    eml([
      'MIME-Version: 1.0',
      'From: Bob <bob@acme.com>',
      'To: Me <me@gmail.com>',
      'Subject: Unnamed attachment',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'body',
      '--B',
      'Content-Type: image/png',
      'Content-Disposition: attachment',
      'Content-Transfer-Encoding: base64',
      '',
      png.toString('base64'),
      '--B--',
      '',
    ])
  );
  const { attachments } = await parseMessage({ id: 'm4', snippet: '', raw });
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].filename, 'attachment-1.png');
});
