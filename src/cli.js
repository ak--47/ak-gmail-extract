#!/usr/bin/env node
import { resolve } from 'node:path';
import { Command } from 'commander';
import { getGmailClient, tokenPathForAccount } from './auth.js';
import { extract } from './extract.js';
import { slugifyQuery, sanitizeName } from './writer.js';

const program = new Command();

program
  .name('ak-gmail-extract')
  .description('Extract Gmail conversation threads (.eml + JSON + attachments) for any Gmail search query.')
  .version('0.1.0');

const credOpt = ['-c, --credentials <path>', 'OAuth Desktop client JSON', './credentials.json'];
const accountOpt = ['-a, --account <name>', 'which Gmail account to use (e.g. personal, work)', 'personal'];
const tokenOpt = ['-t, --token <path>', 'cached OAuth token JSON (default: token.<account>.json)'];
const tokenPath = (o) => resolve(o.token ?? tokenPathForAccount(o.account));

program
  .command('auth')
  .description('Run the one-time Google OAuth handshake (opens a browser).')
  .option(...credOpt)
  .option(...accountOpt)
  .option(...tokenOpt)
  .action(async (o) => {
    try {
      await getGmailClient({
        credentialsPath: resolve(o.credentials),
        tokenPath: tokenPath(o),
        forceConsent: true,
      });
      console.log('\n✓ Authorized. Token cached. You can now run `extract`.');
    } catch (e) {
      console.error(`\nAuth failed: ${e.message}`);
      process.exit(1);
    }
  });

program
  .command('extract')
  .description('Extract all threads matching a Gmail search query.')
  .argument('<query>', 'Gmail search query (same syntax as the Gmail web UI search box)')
  .option('-o, --out <dir>', 'base output directory', './output')
  .option('-n, --name <name>', 'run folder name under --out (default: slug derived from the query)')
  .option('--max <n>', 'cap number of threads (default: all)', (v) => parseInt(v, 10))
  .option('--concurrency <n>', 'parallel thread fetches', (v) => parseInt(v, 10), 5)
  .option('--no-attachments', 'do not download attachment bytes (metadata only)')
  .option('--force', 're-extract threads already present on disk', false)
  .option(...credOpt)
  .option(...accountOpt)
  .option(...tokenOpt)
  .action(async (query, o) => {
    try {
      const gmail = await getGmailClient({
        credentialsPath: resolve(o.credentials),
        tokenPath: tokenPath(o),
      });
      const runName = o.name ? sanitizeName(o.name) : slugifyQuery(query);
      const runDir = resolve(o.out, runName);
      await extract(gmail, {
        query,
        runName,
        outDir: runDir,
        max: o.max,
        concurrency: o.concurrency,
        downloadAttachments: o.attachments, // --no-attachments => false
        force: o.force,
      });
    } catch (e) {
      console.error(`\nExtraction failed: ${e.message}`);
      process.exit(1);
    }
  });

program.parseAsync(process.argv);
