// Offline replay. Input: exported session text via stdin. No API calls or key required.
import fs from 'node:fs';
import { createApp } from '../server/app.mjs';
import { dataset } from '../server/private-data.mjs';
import { loadLlmConfig } from '../server/llm/config.mjs';
import { post } from './interview-request.mjs';
const args = process.argv.slice(2);
const usage = 'Usage: node scripts/replay-interview.mjs <company> <guide.json> < exported-session.txt';
if (args.includes('-h') || args.includes('--help') || args.length < 2) {
  console.error(usage);
  process.exit(2);
}
const [company, guidePath] = args;
if (!company.trim() || !guidePath.trim() || !fs.existsSync(guidePath)) {
  console.error(`Invalid arguments or guide file not found.\n${usage}`);
  process.exit(2);
}
const fields = Object.entries(dataset.browserProfiles||{}).find(([k])=>k.toLowerCase().startsWith(company.toLowerCase()+'-'))?.[1].profile;
const introGuide = JSON.parse(fs.readFileSync(guidePath,'utf8'));
if (!fields || String(introGuide.company || '').toLowerCase() !== company.toLowerCase()) {
  console.error(`No matching local profile and guide for "${company}".\n${usage}`);
  process.exit(2);
}
const input = fs.readFileSync(0,'utf8').trim();
if (!input) {
  console.error(`Empty session transcript on stdin.\n${usage}`);
  process.exit(2);
}
const rows = input.split(/\r?\n/);
let calls=0;
const provider=(id,kind)=>({id,kind,model:kind==='cloud'?'openai/gpt-oss-20b':'qwen2.5:3b',capabilities:{streaming:true},
  async health(){}, async generate(){throw Error('unexpected generation');},
  async *stream(){calls++;throw Error('Replay requires a provider for this question.');}});
const app=createApp({introGuide,openInterview:true,preferPrepared:true,cloudConsent:true,
  llmProvider:provider('ollama','local'), cloudProvider:provider('groq','cloud'), usageLogger:{record(){}},
  llmConfig:loadLlmConfig({LLM_MODE:'hybrid',LLM_CLOUD_ENABLED:'1',GROQ_API_KEY:'gsk_'+'x'.repeat(35),GROQ_MODEL:'openai/gpt-oss-20b'},
    {betaApproval:true,primaryInterview:true})});
const history=[];
for(const row of rows){
  const match=row.match(/^\[(\d\d:\d\d:\d\d)\] (.+)$/);
  if(!match || /Áudio da aba:/.test(row))continue;
  const [,time,question]=match;
  const start=performance.now();
  let first;
  try{
    const raw=await post(app,'/api/answer-stream',{...fields,activeCompany:company,question,mode:'interview',language:'en',sessionLanguage:'en',history:history.slice(-2)},
      chunk=>{if(first==null && /"text":/.test(chunk))first=performance.now()-start;});
    const events=raw.trim().split('\n').map(x=>JSON.parse(x)),m=events[0].meta;
    const answer=events.map(x=>x.text||'').join('');
    history.push({question,answer,intent:m.intent});
    console.log('REPLAY '+JSON.stringify({time,q:m.normalizedQuestion,sections:m.evidenceSections,source:m.source,ms:+first.toFixed(2),answer}));
  }catch(e){console.error(time,e.message);process.exitCode=1;}
}
if(calls) {console.error('Provider attempts:',calls);process.exitCode=1;}
