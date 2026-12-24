import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { genericDataset } from '../server/generic-data.mjs';
import { encodeDataset, decodeDataset, hydrateDataset, readExternalDataset } from '../server/private-data-contract.mjs';
import { parseProfilePackage } from '../public/profile-import.mjs';
import { tailorCv } from '../shared/cv-tailor.mjs';
import { buildMessages, needsVerifiedStory } from '../server/interview.mjs';
import { renderPresentation } from '../shared/presentation.mjs';

test('empty provider roundtrip preserves absence of candidate facts', () => {
 const d=hydrateDataset(decodeDataset(encodeDataset(genericDataset())));
 assert.equal(d.CV_PROFILE.identity.name,'');
 assert.deepEqual(d.CV_PROFILE.experiences,[]);
 assert.deepEqual(d.PERSONAL,[]);
 assert.equal(tailorCv(d.CV_PROFILE).experiences.length,0);
});
test('malformed and prototype-bearing inputs fail closed', () => {
 for(const s of ['null','[]','{','{"version":99}','{"__proto__":{}}'])assert.throws(()=>decodeDataset(s));
 const d=genericDataset();d.records.PERSONAL=[{id:'fictional',a:42}];
 assert.throws(()=>decodeDataset(JSON.stringify(d)));
 assert.throws(()=>readExternalDataset('.',process.cwd()));
});
test('browser import accepts explicit fictional data and rejects invalid fields',()=>{
 const fixture=readFileSync(new URL('../fixtures/profile.synthetic.json',import.meta.url),'utf8');
 assert.ok(parseProfilePackage(fixture));
 for(const s of ['{','null','{"resume":{}}','{"resume":"'+ 'x'.repeat(12001)+'"}'])assert.throws(()=>parseProfilePackage(s));
});
test('prompts preserve untrusted-data boundary and missing-story guard',()=>{
 const messages=buildMessages({question:'Tell me about a challenge',language:'en',resume:'',job:'',playbook:'',style:''});
 assert.match(messages[0].content,/Never invent employers/);
 assert.match(messages[1].content,/not provided/);
 assert.equal(needsVerifiedStory({intent:'behavioral',question:'Tell me about a challenge',resume:'',playbook:''}),true);
});
test('presentation substitution never evaluates supplied text',()=>{
 assert.equal(renderPresentation({text:{sample:'${globalThis.secret}'}},'sample'), '${globalThis.secret}');
});
test('generic mode exposes no private playbook entries on /api/preparation', async () => {
 process.env.INTERVIEWLAB_DATA_MODE = 'generic';
 process.env.INTERVIEWLAB_DATA_DIR = '';
 const { buildPreparation } = await import('../server/study.mjs');
 const prep = buildPreparation();
 assert.deepEqual(prep.cards, []);
 assert.equal(prep.counts.total, 0);
 assert.equal(prep.counts.personal, 0);
 assert.equal(prep.counts.technical, 0);
});
