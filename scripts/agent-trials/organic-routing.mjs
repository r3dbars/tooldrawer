// Independent local routing diagnostic. Does not test agent behavior.
import { readFileSync } from 'node:fs';
import { searchTools } from '../../src/worker/find-tool-search.js';
const tasks = JSON.parse(readFileSync(new URL('../../tests/organic-100.json',import.meta.url)));
const results = tasks.map(({tool,prompt,split})=>{
  const target = ({speak:'voice',clean_audio:'clean-audio'})[tool] || tool;
  const rank = searchTools(prompt).liveMatches.slice(0,3).findIndex(t=>t.id===target)+1;
  return {tool,split,rank};
});
console.table(['all','public','holdout',...new Set(results.map(r=>r.tool))].map(group=>{
  const rows = results.filter(r=>group==='all'||r.tool===group||r.split===group);
  return {group,n:rows.length,first:rows.filter(r=>r.rank===1).length,topThree:rows.filter(r=>r.rank).length};
}));
