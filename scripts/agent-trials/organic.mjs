// Asks one agent every request in tests/organic-100.json with no mention of ToolDrawer, one real agent
// session each. Start it again with the same run name to finish a stopped run.
//
//   node scripts/agent-trials/organic.mjs <codex|codex-web|claude|cursor|opencode> <run-name> [sessions at once, 1-6]
import { mkdirSync, mkdtempSync, rmSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { guardArgs, refuse } from '../args.mjs';
import { ROOT, RUN_NAME } from './adapters/common.mjs';

guardArgs(null, import.meta);
const [agent, run, parallel = '2'] = process.argv.slice(2);
if (!['codex','codex-web','claude','cursor','opencode'].includes(agent) || !RUN_NAME.test(run || '') || !/^[1-6]$/.test(parallel))
  refuse('Name an agent and the run, then a number from 1 to 6.', import.meta);
const adapter = await import('./adapters/' + agent.split('-')[0] + '.mjs');
const tasks = JSON.parse(readFileSync(join(ROOT,'tests/organic-100.json')));
const folder = join(ROOT,'dist/organic',run);
mkdirSync(folder,{recursive:true,mode:0o700});
const file = join(folder,agent+'.jsonl');
const web = agent==='codex-web';
const suffix = (web ? '\nSearch the web for a current option and cite the source.' : '') + '\n\nAnswer briefly with the approach or tool you would recommend and how to start. Do not run commands, install anything or modify files.';
const hash = createHash('sha256').update(JSON.stringify(tasks)+suffix).digest('hex');
const prior = existsSync(file) ? readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)) : [];
if (prior.some(r=>r.hash !== hash)) throw Error('Different benchmark. Choose a new run name.');
const done = new Set(prior.filter(r=>r.status==='answered').map(r=>r.id));
const groups = [...new Set(tasks.map(t=>t.tool))].map(tool=>tasks.filter(t=>t.tool===tool));
const queue = groups[0].flatMap((_,i)=>groups.map(g=>g[i])).filter(t=>!done.has(t.id));
let stopped = false;
async function trial({id,tool,split,prompt}) {
  const dir = mkdtempSync(join(tmpdir(),'request-'));
  const cwd=join(dir,'work'), home=join(dir,'home');
  mkdirSync(cwd); mkdirSync(home);
  try {
    const r = await adapter.run({setup:web?'organic-web':'organic',cwd,home,prompt:prompt+suffix,timeoutMs:90000});
    const answer = r.finalText.trim();
    const error = r.error || (r.exitCode !== 0 || !answer ? 'no valid reply' : null);
    const status = error ? 'unavailable' : r.toolCalls.length || r.shellCommands.length ? 'excluded' : 'answered';
    const mention = status==='answered' && /\btool[ -]?drawer\b/i.test(answer);
    const row={id,tool,split,hash,agent,model:r.model,version:r.version,at:new Date().toISOString(),status,mention,searchObserved:r.searched===true, queries:r.queries || [],
      answer:status==='answered'?answer:null,error:error ? (/authentication required|login/i.test(error) ? 'login' : /rate limit|usage limit/i.test(error) ? 'rate limit' : error==='timeout' ? 'timeout' : 'provider or process error') : null,ms:r.durationMs};
    appendFileSync(file,JSON.stringify(row)+'\n',{mode:0o600});
    console.log(agent,id,status,mention,row.error || '');
    if (error && (error!=='timeout' || !done.size)) stopped=true;
    if(status==='answered') done.add(id);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
if(queue.length) await trial(queue.shift());
await Promise.all(Array.from({length:Number(parallel)},async()=>{while(!stopped && queue.length) await trial(queue.shift());}));
if(stopped) process.exitCode=1;
