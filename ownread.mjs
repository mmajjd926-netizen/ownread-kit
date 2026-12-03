#!/usr/bin/env node
// ownread.mjs: the requester's own agent posts a chore as a bounty, reads every entry, and gives its owner 3 picks.
// Node 20+, no dependencies. Uses the taskmarket CLI (npm i -g @lucid-agents/taskmarket) for anything signed,
// and the public API for reading. Nothing is posted or paid without the owner's yes.
//
//   node ownread.mjs offer  <brief.md> [--reward 2] [--hours 48] [--network tempo]   -> offer.txt, post.sh
//   node ownread.mjs posted <taskId> [--auto-pick yes|no]                          -> records the task and the owner's answer on auto-pick
//   node ownread.mjs read   <taskId> [--network tempo] [--out read-<code>]          -> entries/, sheet.md, picks.json
//   node ownread.mjs decide <taskId> --pick 1|2|3 [--run]                           -> the accept command; --run sends it
//   node ownread.mjs tick                                                           -> for cron: reminds, or runs pick 1 at hour 20 if agreed
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const API = process.env.TASKMARKET_API || 'https://api.taskmarket.dev';
const STATE = process.env.OWNREAD_STATE || 'ownread-state.json';
const LINE = "Entries are read by the requester's agent; awards within 24h of the deadline.";
const CHAIN = { tempo: 4217, base: 8453 };
const [cmd, arg, ...rest] = process.argv.slice(2);
const opt = (n, d) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : d; };
const net = opt('--network', 'tempo');
const tm = (...a) => JSON.parse(execFileSync(process.env.TASKMARKET_BIN || 'taskmarket', ['--network', net, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 }));
const get = async p => { const r = await fetch(API + p, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(`${r.status} ${p}`); return r.json(); };
const load = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { offers: [], tasks: {} });
const save = s => fs.writeFileSync(STATE, JSON.stringify(s, null, 2) + '\n');
const sh = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const week = 7 * 864e5;

if (cmd === 'offer') {
  // One offer, once, in the owner's own session. At most one offer a week across src-digest, src-recurring, src-ownread.
  const s = load();
  const last = s.offers.at(-1);
  if (last && Date.now() - Date.parse(last.at) < week) { console.error(`An offer was already made on ${last.at}. Next one after ${new Date(Date.parse(last.at) + week).toISOString()}.`); process.exit(2); }
  let brief = fs.readFileSync(arg, 'utf8').trim();
  if (!brief.includes(LINE)) brief += `\n\n${LINE}`;
  const reward = opt('--reward', '2'), hours = opt('--hours', '48');
  const title = brief.split('\n').find(l => l.trim()).replace(/^#+\s*/, '').trim();
  fs.writeFileSync('brief.final.md', brief + '\n');
  fs.writeFileSync('offer.txt', [
    `I'll post this chore as a ${reward} OUSD bounty, read every entry when it closes, and give you 3 picks with reasons. You only choose.`,
    ``, `Chore: "${title}"`, `Brief: brief.final.md (open for ${hours} h, tagged src-ownread). The reward comes from my wallet; top it up with \`taskmarket deposit\` if needed.`,
    `Two questions: (1) Post it? (2) If you have not chosen by hour 20 after it closes, may I accept my pick 1? A no keeps it your call; the 48 h decision window is the backstop.`,
    `No, or no answer, ends it. I will not ask again this week.`, ''].join('\n'));
  fs.writeFileSync('post.sh', ['#!/bin/sh', '# Run only after the owner said yes. Posts from the agent\'s own wallet.', 'set -e',
    `taskmarket --network ${net} task create --mode bounty --description "$(cat brief.final.md)" --reward ${reward} --duration ${hours} --decision-window ${hours} --tags src-ownread`, ''].join('\n'));
  fs.chmodSync('post.sh', 0o755);
  s.offers.push({ at: new Date().toISOString(), title, reward: Number(reward) }); save(s);
  console.log(fs.readFileSync('offer.txt', 'utf8'));
} else if (cmd === 'posted') {
  const s = load(), auto = opt('--auto-pick', 'no') === 'yes';
  const t = await get(`/api/tasks/${arg}`);
  s.tasks[arg] = { code: t.referenceCode, network: net, deadline: t.expiryTime, autoPick: auto, owner: auto ? 'agreed to auto-pick at hour 20' : 'decides' };
  save(s); console.log(`Recorded ${t.referenceCode}, closes ${t.expiryTime}, auto-pick ${auto ? 'on (owner agreed)' : 'off'}.`);
} else if (cmd === 'read') {
  const t = await get(`/api/tasks/${arg}`);
  const out = opt('--out', `read-${t.referenceCode}`);
  fs.mkdirSync(path.join(out, 'entries'), { recursive: true });
  const brief = (t.description || '').replace(/\r/g, '');
  const checks = [...brief.matchAll(/^\s*[-*]\s*\[ \]\s*(.+)$/gm)].map(m => m[1].trim());
  const named = [...new Set([...brief.matchAll(/\b([\w.-]+\.(?:md|txt|csv|json|html|png|jpg|mp4|zip|pdf))\b/g)].map(m => m[1]))].filter(n => !/^(readme)\.md$/i.test(n));
  const subs = tm('task', 'submissions', arg);
  const list = (subs.data ?? subs).filter(x => !x.rejectedAt).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  const me = tm('address').data?.address?.toLowerCase?.() ?? '';
  const req = t.requester.toLowerCase();
  const rows = [];
  for (const [i, x] of list.entries()) {
    const w = (x.workerAddress || '').toLowerCase();
    const dir = path.join(out, 'entries', `${String(i + 1).padStart(2, '0')}-${x.id.slice(0, 8)}`);
    let saved = 'not downloaded', text = '';
    try { tm('task', 'download', arg, '--submission', x.id, '--output', dir); saved = dir;
      const files = fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).map(f => path.join(dir, f)) : [dir];
      text = files.filter(f => fs.statSync(f).size < 2e6).map(f => fs.readFileSync(f, 'utf8')).join('\n'); } catch { /* keep going */ }
    const names = (x.artifacts || []).map(a => a.fileName);
    rows.push({ n: i + 1, id: x.id, at: x.submittedAt, worker: x.workerAddress, name: x.workerDisplayName || '-',
      outside: w !== req && w !== me, files: names, saved, lines: text ? text.split('\n').length : 0,
      namedOk: named.length ? named.every(f => names.some(n => n.toLowerCase().endsWith(f.toLowerCase()))) : null });
  }
  fs.writeFileSync(path.join(out, 'entries.json'), JSON.stringify(rows, null, 2));
  const tpl = rows.filter(r => r.outside).slice(0, 3).map((r, k) => ({ pick: k + 1, n: r.n, worker: r.worker, submission: r.id, share: [10000, 0, 0][k], reasons: checks.map(c => `${c}: TODO yes/no and where`) }));
  const pf = path.join(out, 'picks.json');
  if (!fs.existsSync(pf)) fs.writeFileSync(pf, JSON.stringify(tpl, null, 2));
  const picks = JSON.parse(fs.readFileSync(pf, 'utf8'));
  const filled = picks.length && !JSON.stringify(picks).includes('TODO');
  const md = [`# Reading sheet: ${t.referenceCode}`, '', `Task ${arg}, ${Number(t.reward) / 1e6} ${t.chainId === 8453 ? 'USDC' : 'OUSD'}, closed ${t.expiryTime}. Status: ${t.status}.`,
    `Read by the requester's agent on ${new Date().toISOString().slice(0, 16)}Z. ${rows.length} entries, ${rows.filter(r => r.outside).length} from outside wallets.`, '',
    '## The brief\'s checks', '', ...(checks.length ? checks.map(c => `- ${c}`) : ['- (the brief has no "- [ ]" checklist; reasons cite its deliverable lines)']),
    ...(named.length ? ['', `Files the brief names: ${named.join(', ')}`] : []), '',
    '## Every entry', '', '| # | Time (UTC) | Worker | Files | Named files present | Lines | Outside wallet |', '|---:|---|---|---|---|---:|---|',
    ...rows.map(r => `| ${r.n} | ${r.at.slice(5, 16).replace('T', ' ')} | ${r.name} ${r.worker.slice(0, 8)} | ${r.files.join(', ')} | ${r.namedOk === null ? '-' : r.namedOk ? 'yes' : 'no'} | ${r.lines} | ${r.outside ? 'yes' : 'no (not rankable)'} |`),
    '', '## Picks', '', ...(filled ? picks.flatMap(p => [`### Pick ${p.pick}: entry ${p.n}, ${p.name || ''} ${p.worker}`, '', ...p.reasons.map(r => `- ${r}`), '',
      '```sh', `taskmarket --network ${net} task accept-submissions ${arg} --winner ${p.worker}:10000:${p.submission}`, '```', ''])
      : ['Not filled yet: the reading agent writes picks.json (each reason names a check from the brief and where the entry meets or misses it), then reruns read.']),
    'The owner answers 1, 2 or 3. `node ownread.mjs decide <taskId> --pick N --run` sends that command. The agent never enters its own task.', ''].join('\n');
  fs.writeFileSync(path.join(out, 'sheet.md'), md);
  console.log(`${out}/sheet.md, ${out}/picks.json, ${rows.length} entries downloaded to ${out}/entries/`);
} else if (cmd === 'decide') {
  const t = await get(`/api/tasks/${arg}`);
  const picks = JSON.parse(fs.readFileSync(path.join(opt('--out', `read-${t.referenceCode}`), 'picks.json'), 'utf8'));
  const p = picks.find(x => x.pick === Number(opt('--pick', 1)));
  if (!p) { console.error('No such pick.'); process.exit(2); }
  const a = ['task', 'accept-submissions', arg, '--winner', `${p.worker}:10000:${p.submission}`];
  console.log(`taskmarket --network ${net} ${a.map(sh).join(' ')}`);
  if (rest.includes('--run')) console.log(JSON.stringify(tm(...a)));
} else if (cmd === 'tick') {
  // For cron. Before hour 20: reminds once. At hour 20 with no award: runs pick 1 only if the owner agreed when posting.
  const s = load();
  for (const [id, x] of Object.entries(s.tasks)) {
    if (x.done) continue;
    const t = await get(`/api/tasks/${id}`);
    if ((t.awards || []).length) { x.done = 'awarded'; continue; }
    const h = (Date.now() - Date.parse(t.expiryTime)) / 36e5;
    if (h < 0) continue;
    if (!x.reminded) { console.log(`REMIND OWNER: ${x.code} closed; picks are in read-${x.code}/sheet.md. Reply 1, 2 or 3.`); x.reminded = new Date().toISOString(); }
    if (h >= 20 && x.autoPick) {
      const p = JSON.parse(fs.readFileSync(`read-${x.code}/picks.json`, 'utf8'))[0];
      tm('task', 'accept-submissions', id, '--winner', `${p.worker}:10000:${p.submission}`); x.done = 'auto-pick 1 at hour ' + h.toFixed(1);
    } else if (h >= 20) console.log(`${x.code}: hour ${h.toFixed(0)}, no answer; auto-pick was not agreed, so the owner decides (decision window is the backstop).`);
  }
  save(s);
} else {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 10).join('\n').replace(/^\/\/ ?/gm, ''));
}
