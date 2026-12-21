import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJSON } from './lib/common.mjs';
import { itemsOf } from './build_digest.mjs';
import config from '../config.json' with { type: 'json' };

const settings = config.copilot;

export async function summarize(candidates, prior) {
  const already_published = prior ? itemsOf(prior).map(i => i.title_en) : [];
  const input = candidates.items.map(({ id, source, kind, title_en, excerpt, quality, truncated }) =>
    ({ id, source, kind, title_en, excerpt, quality, truncated }));
  const prompt = await readFile('prompts/digest.md', 'utf8') + '\n' + JSON.stringify({ already_published, candidates: input });
  const dir = await mkdtemp(join(tmpdir(), 'digest-'));
  const usage = join(dir, 'usage.json');
  try {
    const child = spawn('copilot', ['--model', settings.model, '--max-ai-credits', String(settings.maxAiCredits),
      '--no-auto-update', '--no-custom-instructions', '--disable-builtin-mcps', '--no-ask-user',
      '--sync-session=off', '--disallow-temp-dir', '--available-tools', '--deny-tool', 'read', 'write', 'shell', 'url', 'memory',
      '--usage-output-file', usage, '-s'], {
      cwd: dir, timeout: settings.timeoutSeconds * 1000, stdio: ['pipe', 'pipe', 'inherit'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
        SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, CI: 'true', COPILOT_AUTO_UPDATE: 'false',
        COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN }
    });
    const chunks = [];
    let size = 0;
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 512_000) child.kill(); else chunks.push(chunk);
    });
    const done = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.stdin.on('error', reject);
      child.on('close', (code, signal) => code === 0 && !signal && size <= 512_000 ? resolve() : reject(new Error(`Copilot failed: ${signal || code}`)));
    });
    child.stdin.end(prompt);
    await done;
    if ((await readJSON(usage)).currentModel !== settings.model) throw new Error('Unexpected Copilot model');
    return Buffer.concat(chunks).toString('utf8');
  } finally { await rm(dir, { recursive: true, force: true }); }
}
