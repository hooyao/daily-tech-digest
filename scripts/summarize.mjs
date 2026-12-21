import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { readJSON } from './lib/common.mjs';
import config from '../config.json' with { type: 'json' };

const settings = config.copilot;
const flags = ['--no-auto-update', '--no-custom-instructions', '--disable-builtin-mcps', '--no-ask-user',
  '--sync-session=off', '--disallow-temp-dir', '--available-tools', '--deny-tool', 'read', 'write', 'shell', 'url', 'memory'];

function launch(dir, args, timeout) {
  const child = spawn('copilot', [...args, ...flags], {
    cwd: dir, timeout, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...Object.fromEntries(['PATH','PATHEXT','HOME','USERPROFILE','SystemRoot','LOCALAPPDATA','APPDATA','TEMP','CI','COPILOT_ENTRA_AUTH_AUD']
      .map(key => [key, process.env[key]])), COPILOT_AUTO_UPDATE: 'false',
      COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN }
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdin.once('error', reject);
    child.once('close', (code, signal) => code === 0 && !signal ? resolve() : reject(new Error(`Copilot failed: ${signal || code}`)));
  });
  return { child, done };
}

export function latestLuna(models) {
  const ids = models.filter(m => !m._meta?.copilotEnablement || m._meta.copilotEnablement === 'enabled')
    .map(m => m.modelId).filter(id => /^gpt-\d+(?:\.\d+)*-luna$/.test(id));
  const version = id => id.slice(4, -5).split('.').map(Number);
  ids.sort((a,b) => {
    const x = version(a), y = version(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const delta = (y[i] ?? 0) - (x[i] ?? 0);
      if (delta) return delta;
    }
    return 0;
  });
  if (!ids.length) throw new Error('No enabled GPT Luna in the Copilot model catalog');
  return ids[0];
}

// ACP session/new lists the account's models. No session/prompt or model request is sent.
export async function resolveLuna() {
  const cwd = await mkdtemp(join(tmpdir(), 'digest-models-'));
  const { child, done } = launch(cwd, ['--acp'], 30000);
  const lines = createInterface({ input: child.stdout });
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc:'2.0', id, method, params }) + '\n');
  try {
    const catalog = new Promise((resolve, reject) => {
      lines.on('line', line => {
        try {
          const message = JSON.parse(line);
          if (message.error) return reject(new Error(`Copilot catalog request failed: ${message.error.code}`));
          if (message.id === 1) send(2, 'session/new', { cwd, mcpServers:[] });
          if (message.id === 2) resolve(latestLuna(message.result?.models?.availableModels ?? []));
        } catch (error) { reject(error); }
      });
    });
    send(1, 'initialize', { protocolVersion:1, clientCapabilities:{} });
    return await Promise.race([catalog, done.then(() => { throw new Error('Copilot closed before returning a catalog'); })]);
  } finally {
    lines.close();
    child.kill();
    await done.catch(() => {});
    await rm(cwd, { recursive:true, force:true });
  }
}

export async function summarize(input, model, promptName = 'digest') {
  const prompt = await readFile(`prompts/${promptName}.md`, 'utf8') + '\n' + JSON.stringify(input);
  const dir = await mkdtemp(join(tmpdir(), 'digest-'));
  const usage = join(dir, 'usage.json');
  try {
    const { child, done } = launch(dir, ['--model', model, '--max-ai-credits', String(settings.maxAiCredits),
      '--usage-output-file', usage, '-s'], settings.timeoutSeconds * 1000);
    const chunks = [];
    let size = 0;
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 512_000) child.kill(); else chunks.push(chunk);
    });
    child.stdin.end(prompt);
    await done;
    if (size > 512_000 || (await readJSON(usage)).currentModel !== model) throw new Error('Oversized response or unexpected Copilot model');
    return Buffer.concat(chunks).toString('utf8');
  } finally { await rm(dir, { recursive: true, force: true }); }
}
