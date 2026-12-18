import { readFile, writeFile, access, readdir } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { createServer } from 'node:http';
import { google } from 'googleapis';
import open from 'open';

// Read-only — we never modify mail.
const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the OAuth client JSON path. If the given path exists, use it.
 * Otherwise fall back to common names in the same directory — Google's default
 * download is `client_secret_<...>.json`, and people often keep it as
 * `client_secret.json` instead of renaming to `credentials.json`.
 */
async function resolveCredentialsPath(credentialsPath) {
  if (await fileExists(credentialsPath)) return credentialsPath;

  const dir = dirname(credentialsPath);
  let entries = [];
  try {
    entries = await readdir(dir);
  } catch {
    entries = [];
  }
  const preferred = ['credentials.json', 'client_secret.json'];
  for (const name of preferred) {
    if (entries.includes(name)) return join(dir, name);
  }
  const globbed = entries
    .filter((f) => /^client_secret.*\.json$/i.test(f))
    .sort();
  if (globbed.length) return join(dir, globbed[0]);

  throw new Error(
    `OAuth client JSON not found. Looked for ${basename(credentialsPath)}, ` +
      `credentials.json, or client_secret*.json in ${dir}.\n` +
      `Create a Desktop OAuth client in Google Cloud Console and save it there. See README.`
  );
}

/**
 * Load a Desktop OAuth client from a downloaded credentials JSON.
 * Returns an unauthenticated OAuth2Client (no redirect_uri set yet —
 * the loopback flow assigns it per-run from the ephemeral server port).
 */
async function loadClient(credentialsPath) {
  const resolved = await resolveCredentialsPath(credentialsPath);
  if (resolved !== credentialsPath) {
    console.log(`Using OAuth client: ${resolved}`);
  }
  const raw = JSON.parse(await readFile(resolved, 'utf8'));
  const cfg = raw.installed || raw.web;
  if (!cfg) {
    throw new Error(
      `credentials.json has no "installed" or "web" block — is it a Desktop OAuth client?`
    );
  }
  return new google.auth.OAuth2(cfg.client_id, cfg.client_secret);
}

/**
 * Interactive loopback OAuth handshake. Spins up a localhost server on an
 * ephemeral port, opens the consent page, captures the ?code, exchanges it
 * for tokens, and persists them to tokenPath. Returns the authed client.
 */
async function runConsentFlow(client, tokenPath, expectedEmail) {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://localhost');
        if (!url.searchParams.has('code') && !url.searchParams.has('error')) {
          // Ignore stray requests (e.g. favicon).
          res.writeHead(204).end();
          return;
        }
        const err = url.searchParams.get('error');
        if (err) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end(`OAuth error: ${err}. You can close this tab.`);
          server.close();
          reject(new Error(`OAuth consent denied/failed: ${err}`));
          return;
        }
        const code = url.searchParams.get('code');
        const { tokens } = await client.getToken(code);
        client.setCredentials(tokens);
        const email = await fetchEmail(client);
        if (expectedEmail && email !== expectedEmail) {
          throw new Error(
            `Signed in as ${email}, but ${basename(tokenPath)} belongs to ${expectedEmail}. ` +
              `Token not saved. Re-run and pick ${expectedEmail}, or use a different --account.`
          );
        }
        await writeFile(tokenPath, JSON.stringify({ ...tokens, email }, null, 2));
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          '<html><body style="font-family:sans-serif"><h2>✓ Authorized</h2>' +
            '<p>Token saved. You can close this tab and return to the terminal.</p></body></html>'
        );
        server.close();
        resolve(client);
      } catch (e) {
        try {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end(`Token exchange failed: ${e.message}`);
        } catch {
          /* response may already be sent */
        }
        server.close();
        reject(e);
      }
    });

    server.on('error', reject);

    // Port 0 → OS picks a free port; read it back to build redirect_uri.
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const redirectUri = `http://127.0.0.1:${port}`;
      client.redirectUri = redirectUri;
      const authUrl = client.generateAuthUrl({
        access_type: 'offline', // request a refresh token
        prompt: 'consent', // force refresh-token issuance every time
        scope: SCOPES,
        redirect_uri: redirectUri,
      });
      console.log('\nOpening browser for Google consent...');
      console.log('If it does not open, visit this URL manually:\n');
      console.log(authUrl + '\n');
      open(authUrl).catch(() => {
        /* headless / no browser — user uses the printed URL */
      });
    });
  });
}

async function fetchEmail(client) {
  const gmail = google.gmail({ version: 'v1', auth: client });
  const { data } = await gmail.users.getProfile({ userId: 'me' });
  return data.emailAddress;
}

/**
 * Token file for a named account (e.g. "personal", "work"). Each account gets
 * its own file so switching accounts never overwrites the other's token.
 */
export function tokenPathForAccount(account) {
  if (!/^[a-z0-9_-]+$/i.test(account)) {
    throw new Error(`Invalid account name "${account}" — use letters, digits, - or _.`);
  }
  return `token.${account}.json`;
}

/**
 * Returns an authenticated gmail client. Uses the cached token file (token.<account>.json) when present
 * (auto-refreshing access tokens), otherwise runs the interactive consent flow.
 * Pass forceConsent=true (the `auth` subcommand) to re-run the handshake.
 */
export async function getGmailClient({ credentialsPath, tokenPath, forceConsent = false }) {
  const client = await loadClient(credentialsPath);

  // Persist refreshed tokens back to disk automatically.
  client.on('tokens', async (tokens) => {
    try {
      const existing = (await fileExists(tokenPath))
        ? JSON.parse(await readFile(tokenPath, 'utf8'))
        : {};
      await writeFile(tokenPath, JSON.stringify({ ...existing, ...tokens }, null, 2));
    } catch {
      /* best-effort cache update */
    }
  });

  const haveToken = await fileExists(tokenPath);
  // Email recorded at first consent; re-consent must sign in as the same account.
  const saved = haveToken ? JSON.parse(await readFile(tokenPath, 'utf8')) : null;
  const expectedEmail = saved?.email;
  if (forceConsent || !haveToken) {
    await runConsentFlow(client, tokenPath, expectedEmail);
  } else {
    client.setCredentials(saved);
    // Validate / refresh; if the refresh token is dead, fall back to consent.
    try {
      await client.getAccessToken();
    } catch (e) {
      console.warn(`Saved token unusable (${e.message}). Re-running consent...`);
      await runConsentFlow(client, tokenPath, expectedEmail);
    }
  }
  console.log(`Gmail account: ${expectedEmail ?? (await fetchEmail(client))}`);

  return google.gmail({ version: 'v1', auth: client });
}
