import pLimit from 'p-limit';
import { listThreadIds, getThreadMessages } from './gmail.js';
import { parseMessage } from './parse.js';
import {
  writeThread,
  writeManifest,
  threadAlreadyExtracted,
  loadThreadSummaries,
} from './writer.js';

/**
 * Run a full extraction: search → fetch each thread raw → parse → write.
 *
 * opts: { query, outDir, max, concurrency, downloadAttachments, force }
 * gmail: authenticated gmail client (from auth.getGmailClient).
 */
export async function extract(gmail, opts) {
  const {
    query,
    runName,
    outDir,
    max,
    concurrency = 5,
    downloadAttachments = true,
    force = false,
  } = opts;

  console.log(`\nSearching: ${query}`);
  console.log(`Run folder: ${outDir}`);
  const threadIds = await listThreadIds(gmail, query, max);
  console.log(`Found ${threadIds.length} thread(s).`);
  if (threadIds.length === 0) {
    await writeManifest(outDir, makeManifest(query, runName, outDir, [], [], 0, 0));
    return { threads: 0, messages: 0, skipped: 0 };
  }

  const limit = pLimit(concurrency);
  let writtenCount = 0;
  let skipped = 0;
  const errors = [];

  let done = 0;
  const tasks = threadIds.map((threadId) =>
    limit(async () => {
      try {
        if (!force && (await threadAlreadyExtracted(outDir, threadId))) {
          skipped++;
          logProgress(++done, threadIds.length, `skip ${threadId} (exists)`);
          return;
        }

        const thread = await getThreadMessages(gmail, threadId);
        const messages = [];
        for (const gmailMsg of thread.messages || []) {
          messages.push(await parseMessage(gmailMsg));
        }

        const threadJson = await writeThread(outDir, threadId, query, messages, {
          downloadAttachments,
        });

        writtenCount++;
        logProgress(++done, threadIds.length, `${threadId} (${threadJson.messageCount} msg)`);
      } catch (e) {
        errors.push({ threadId, error: e.message });
        logProgress(++done, threadIds.length, `ERROR ${threadId}: ${e.message}`);
      }
    })
  );

  await Promise.all(tasks);

  // Build the navigation manifest from every thread.json on disk (covers
  // threads written this run plus any skipped/pre-existing ones).
  const threads = await loadThreadSummaries(outDir);
  const totalMessages = threads.reduce((n, t) => n + t.messageCount, 0);
  await writeManifest(outDir, makeManifest(query, runName, outDir, threads, errors, skipped, writtenCount));

  console.log(
    `\nDone. ${writtenCount} thread(s) written, ${skipped} skipped, ` +
      `${totalMessages} message(s) across ${threads.length} thread(s), ${errors.length} error(s).`
  );
  console.log(`Output: ${outDir}`);
  console.log(`Manifest: ${outDir}/manifest.json`);
  if (errors.length) {
    console.log(`See manifest.json for error details.`);
  }

  return {
    threads: threads.length,
    messages: totalMessages,
    skipped,
    errors: errors.length,
  };
}

function makeManifest(query, runName, outDir, threads, errors, skipped = 0, written = 0) {
  const allDates = threads.flatMap((t) => [t.startDate, t.endDate]).filter(Boolean).sort();
  const participants = [...new Set(threads.flatMap((t) => t.participants))].sort();
  return {
    name: runName,
    query,
    outDir,
    extractedAt: new Date().toISOString(),
    threadCount: threads.length,
    messageCount: threads.reduce((n, t) => n + t.messageCount, 0),
    writtenThisRun: written,
    skippedCount: skipped,
    errorCount: errors.length,
    dateRange: { start: allDates[0] || null, end: allDates[allDates.length - 1] || null },
    participants,
    threads,
    errors,
  };
}

function logProgress(done, total, msg) {
  console.log(`[${String(done).padStart(String(total).length)}/${total}] ${msg}`);
}
