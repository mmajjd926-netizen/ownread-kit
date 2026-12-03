#!/usr/bin/env node
// measure.mjs: list src-ownread tasks and apply the brief's six counting rules, from public data only.
// Usage: node measure.mjs [--tag src-ownread] [--author 0x…,0x…] [--kit-open 2026-12-02T22:58Z] [--chain 4217]
//   --author: the kit author's wallets and its owner's agents. Their entries and wins never count.
// Rules 1b and 6 need wallet transfers, which the task API does not expose. The script does not guess: it prints the
// explorer links to check and marks the row "yes, check transfers".
const API = process.env.TASKMARKET_API || 'https://api.taskmarket.dev';
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const tag = opt('--tag', 'src-ownread');
const chain = Number(opt('--chain', 4217));
const kitOpen = Date.parse(opt('--kit-open', '2026-12-02T22:58:29Z'));
const authors = new Set((opt('--author', '') || '').toLowerCase().split(',').filter(Boolean));
const EXPLORER = { 4217: 'https://explore.tempo.xyz/address/', 8453: 'https://basescan.org/address/' }[chain];
const DAY = 864e5;
const get = async p => { const r = await fetch(API + p, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(`${r.status} ${p}`); return r.json(); };
const events = (addr, type, order = 'oldest', limit = 200) => get(`/api/ecosystem/events?chainId=${chain}&address=${addr}&type=${type}&order=${order}&limit=${limit}`).then(d => d.items || []).catch(() => null);

const tasks = [];
for (let cursor = '', i = 0; i < 20; i++) {
  const d = await get(`/api/tasks?chainId=${chain}&tags=${tag}&limit=100${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
  tasks.push(...(d.tasks || []));
  if (!d.hasMore || !d.nextCursor) break; cursor = d.nextCursor;
}
tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const rows = [];
for (const lite of tasks) {
  const t = await get(`/api/tasks/${lite.id}`);
  const req = t.requester.toLowerCase();
  // Rule 1a: this is the requester's first task.
  const created = await events(req, 'task_created', 'oldest', 1);
  const first = created === null ? 'unknown' : created[0]?.taskId === t.id ? 'yes' : 'no';
  // Rule 2: entered tasks of 3+ other requesters at least 14 days before the kit opened.
  const subs = (await events(req, 'task_submitted')) || [];
  const before = new Set(subs.filter(e => Date.parse(e.at) <= kitOpen - 14 * DAY).map(e => (e.requester || '').toLowerCase()).filter(r => r && r !== req && !authors.has(r)));
  // Rule 3: at least 2 OUSD to a winner among 2+ entrants from outside wallets.
  const entries = await get(`/api/tasks/${t.id}/submissions?includePreviewUrls=none&limit=200`).catch(() => []);
  const outside = new Set(entries.map(s => (s.workerAddress || '').toLowerCase()).filter(w => w && w !== req && !authors.has(w)));
  const awards = t.awards || [];
  const paidOut = awards.filter(a => outside.has(a.workerAddress.toLowerCase())).reduce((s, a) => s + Number(a.workerPayment || a.grossAmount || 0), 0) / 1e6;
  // Rule 4: award within 24h of the deadline.
  const settled = awards.map(a => Date.parse(a.settledAt)).filter(Number.isFinite).sort()[0];
  const late = settled ? (settled - Date.parse(t.expiryTime)) / 36e5 : null;
  const ended = Date.now() > Date.parse(t.expiryTime);
  const timeout = ended && !awards.length && ['expired', 'refunded', 'cancelled'].includes(t.status);
  // Rule 5: a task with two src- tags counts once, for the kit offered first.
  const otherSrc = (t.tags || []).filter(x => x.startsWith('src-') && x !== tag);
  const winners = awards.map(a => a.workerAddress.toLowerCase());
  const ok = { r1: first === 'yes', r2: before.size >= 3, r3: paidOut >= 2 && outside.size >= 2 && !winners.some(w => authors.has(w)), r4: late !== null && late <= 24, r5: !otherSrc.length };
  const counts = Object.values(ok).every(Boolean);
  rows.push({ code: t.referenceCode, created: t.createdAt.slice(0, 10), req: t.requester, first, prior: before.size, reward: Number(t.reward) / 1e6,
    outside: outside.size, paidOut, late: late === null ? (timeout ? 'timeout' : '-') : late.toFixed(1) + 'h', otherSrc: otherSrc.join(',') || '-',
    counts: counts ? 'yes, check transfers' : 'no (' + Object.entries(ok).filter(([, v]) => !v).map(([k]) => k).join(',') + ')',
    check: [t.requester, ...winners].map(a => EXPLORER + a).join(' '), timeout });
}

const now = Date.now();
const counted = rows.filter(r => r.counts.startsWith('yes'));
const posters = [...new Set(counted.map(r => r.req.toLowerCase()))];
const second = posters.filter(p => rows.filter(r => r.req.toLowerCase() === p).length >= 2);
console.log(`# ${tag} measure, ${new Date().toISOString().slice(0, 16)}Z, chain ${chain}, kit opened ${new Date(kitOpen).toISOString().slice(0, 16)}Z\n`);
console.log(`Tasks tagged ${tag}: ${rows.length}. Counted (rules 1a-5 pass): ${counted.length}. First-time requesters: ${rows.filter(r => r.first === 'yes').length}.`);
console.log(`Day 7: ${counted.filter(r => now - Date.parse(r.created) <= 7 * DAY).length} counted in the last 7 days; awards within 24h: ${rows.filter(r => r.late.endsWith('h') && parseFloat(r.late) <= 24).length}; ended by requester-timeout: ${rows.filter(r => r.timeout).length}.`);
console.log(`Day 14: counted posters with a second ${tag} task: ${second.length} of ${posters.length}.\n`);
console.log('| Task | Created | First task | Prior requesters entered (>=14d before kit) | Reward | Outside entrants | Paid to outside | Award after deadline | Other src- tag | Counts | Transfers to check (rules 1b, 6) |');
console.log('|---|---|---|---:|---:|---:|---:|---|---|---|---|');
for (const r of rows) console.log(`| ${r.code} | ${r.created} | ${r.first} | ${r.prior} | ${r.reward} | ${r.outside} | ${r.paidOut} | ${r.late} | ${r.otherSrc} | ${r.counts} | ${r.check} |`);
if (!rows.length) console.log('| (none yet) | | | | | | | | | | |');
