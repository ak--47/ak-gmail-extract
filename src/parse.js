import { simpleParser } from 'mailparser';

/** Decode Gmail's base64url `raw` field into an RFC822 (.eml) Buffer. */
export function decodeRawMessage(rawBase64Url) {
  return Buffer.from(rawBase64Url, 'base64url');
}

/** Normalize a mailparser address list into [{ name, address }]. */
function normalizeAddresses(addressObj) {
  if (!addressObj || !addressObj.value) return [];
  return addressObj.value.map((a) => ({
    name: a.name || '',
    address: a.address || '',
  }));
}

/**
 * Parse one Gmail thread message into a normalized record plus its raw eml
 * Buffer and attachment buffers. Gmail-level metadata (id, labels, snippet)
 * comes from `gmailMsg`; everything else is parsed from the RFC822 body.
 *
 * Returns { eml, record, attachments } where:
 *   eml         = Buffer (the .eml file contents)
 *   record      = JSON-serializable message metadata (no buffers)
 *   attachments = [{ filename, mimeType, size, content: Buffer }]
 */
export async function parseMessage(gmailMsg) {
  const eml = decodeRawMessage(gmailMsg.raw);
  const parsed = await simpleParser(eml);

  const attachments = (parsed.attachments || []).map((att, i) => ({
    filename: att.filename || `attachment-${i + 1}${extFromMime(att.contentType)}`,
    mimeType: att.contentType || 'application/octet-stream',
    size: att.size ?? (att.content ? att.content.length : 0),
    content: att.content, // Buffer
  }));

  const record = {
    messageId: gmailMsg.id,
    rfc822MessageId: parsed.messageId || null,
    inReplyTo: parsed.inReplyTo || null,
    references: normalizeReferences(parsed.references),
    date: parsed.date ? parsed.date.toISOString() : internalDateToISO(gmailMsg.internalDate),
    from: normalizeAddresses(parsed.from)[0] || { name: '', address: '' },
    to: normalizeAddresses(parsed.to),
    cc: normalizeAddresses(parsed.cc),
    bcc: normalizeAddresses(parsed.bcc),
    subject: parsed.subject || '',
    snippet: gmailMsg.snippet || '',
    labels: gmailMsg.labelIds || [],
    bodyText: parsed.text || '',
    bodyHtmlPresent: Boolean(parsed.html),
    attachments: attachments.map((a) => ({
      filename: a.filename,
      mimeType: a.mimeType,
      size: a.size,
    })),
  };

  return { eml, record, attachments };
}

function normalizeReferences(refs) {
  if (!refs) return [];
  return Array.isArray(refs) ? refs : [refs];
}

function internalDateToISO(internalDate) {
  if (!internalDate) return null;
  return new Date(Number(internalDate)).toISOString();
}

function extFromMime(mime) {
  if (!mime) return '';
  const map = {
    'application/pdf': '.pdf',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'text/plain': '.txt',
    'text/html': '.html',
  };
  return map[mime] || '';
}
