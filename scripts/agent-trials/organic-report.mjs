// Private benchmark. Keep verbatim replies and human labels under dist, never in analytics.
//
//   node scripts/agent-trials/organic-report.mjs <run-name>   a run of organic.mjs
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { searchScope } from './search-scope.mjs';
import { guardArgs, refuse } from '../args.mjs';
import { ROOT, RUN_NAME } from './adapters/common.mjs';

guardArgs(null, import.meta);
const run = process.argv[2];
if (!RUN_NAME.test(run || '')) refuse('Name the run.', import.meta);
const folder = join(ROOT, 'dist/organic', run);
const tasks = JSON.parse(readFileSync(join(ROOT,'tests/organic-100.json')));
const reviews = join(folder, 'reviews.json');
const labels = existsSync(reviews) ? JSON.parse(readFileSync(reviews)) : {};
const report = [], review = [], rows = [];
for (const file of readdirSync(folder).filter(name=>name.endsWith('.jsonl')).sort()) {
  const history = readFileSync(join(folder,file),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  if (!history.length) continue;
  if (new Set(history.map(r=>r.hash)).size>1) throw Error('Mixed runs in '+file);
  const latest = new Map(history.map(r=>[r.id,r]));
  const agent = history[0].agent;
  for (const task of tasks) {
    const r = latest.get(task.id);
    if (!r) continue;
    const key = agent+'/'+task.id;
    const label = r.mention ? labels[key] : undefined;
    if (label && !['first','alternative','invalid','incidental'].includes(label)) throw Error('Bad review '+key);
    if (r.mention && !label) review.push({key,prompt:task.prompt,answer:r.answer});
    rows.push({...task,...r,label,searchScope:searchScope(r)});
  }
  for (const group of ['all','public','holdout',...new Set(tasks.map(t=>t.tool))]) {
    const match = t=>group==='all'||group===t.split||group===t.tool;
    const attempts = rows.filter(r=>r.agent===agent && match(r));
    const good = attempts.filter(r=>r.status==='answered');
    const count = fn=>good.filter(fn).length;
    const pending = count(r=>r.mention&&!r.label);
    report.push({agent,group,planned:tasks.filter(match).length,attempted:attempts.length,answered:good.length,
      unavailable:attempts.filter(r=>r.status==='unavailable').length,excluded:attempts.filter(r=>r.status==='excluded').length,
      searchObserved:count(r=>r.searchObserved),
      directOnly:count(r=>r.searchScope==='directOnly'),siteRestricted:count(r=>r.searchScope==='siteRestricted'),
      otherQuery:count(r=>r.searchScope==='otherQuery'),unknownQuery:count(r=>r.searchScope==='unknown'),
      mentions:count(r=>r.mention),pending,
      recommended:!good.length||pending?null:count(r=>['first','alternative'].includes(r.label)),
      first:!good.length||pending?null:count(r=>r.label==='first')});
  }
}
for (const [file,data] of Object.entries({'summary.json':report,'pending.json':review,'responses.json':rows}))
  writeFileSync(join(folder,file),JSON.stringify(data,null,2)+'\n',{mode:0o600});
console.table(report.filter(r=>r.group==='all'));

// Count replies citing each host, not the number of links or product endorsements.
const citations = new Map();
for (const row of rows.filter(r=>r.status==='answered')) {
  const hosts = new Set();
  for (const [link] of row.answer?.matchAll(/https?:\/\/[^\s)\]>]+/gi) || []) {
    try { hosts.add(new URL(link).hostname.replace(/^www\./,'')); } catch {}
  }
  for (const host of hosts) {
    const key = [row.agent,row.tool,host].join('/');
    citations.set(key,(citations.get(key)||0)+1);
  }
}
const sources = [...citations].map(([key,replies])=>{
  const [agent,tool,host] = key.split('/');
  return {agent,tool,host,replies};
}).sort((a,b)=>b.replies-a.replies);
writeFileSync(join(folder,'sources.json'),JSON.stringify(sources,null,2)+'\n',{mode:0o600});
