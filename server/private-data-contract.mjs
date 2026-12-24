import { realpathSync, readFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { parseProfilePackage } from '../public/profile-import.mjs';
import { PRESENTATION_KEYS } from './presentation-keys.mjs';
export const DATA_VERSION = 1;
const fail = () => { throw new Error('Invalid private dataset (schema v1). No legacy fallback was attempted.'); };
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(x => typeof x === 'string');
export function encodeDataset(value) {
  return JSON.stringify(value, (_key, v) => v instanceof RegExp ? { $regex: v.source, flags: v.flags } : v, 2);
}
export function decodeDataset(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 8 * 1024 * 1024) fail();
  let value;
  try { value = JSON.parse(text); } catch { fail(); }
  let nodes = 0;
  function visit(v, depth = 0) {
    if (++nodes > 200000 || depth > 30) fail();
    if (typeof v === 'string' && v.length > 200000) fail();
    if (v === null || typeof v !== 'object') return;
    for (const [k, item] of Object.entries(v)) {
      if (['__proto__', 'prototype', 'constructor'].includes(k)) fail();
      visit(item, depth + 1);
    }
  }
  visit(value);
  return validateDataset(value);
}
export function validateDataset(v) {
  if (!object(v) || v.version !== DATA_VERSION || !object(v.records) || Object.keys(v).some(k => !['version','records','localPlaybook','browserProfiles','presentation','tuning','defaultBrowserProfile'].includes(k))) fail();
  const r = v.records;
  const required = ['CV_PROFILE','TECHNICAL','PERSONAL','PROFILE','LESSONS','REFERENCES','PLAYBOOK_ANSWERS',
    'EXPERIENCE_INDEX','EXPERIENCE_BOUNDARIES','COMPANY_ALIASES','CURRENT_COMPANY','CURRENT_PROJECT_FACT_LABELS','CURRENT_PROJECT_SECTIONS'];
  if (required.some(k => !(k in r)) || Object.keys(r).some(k => !required.includes(k))) fail();
  for (const k of ['TECHNICAL','PERSONAL','REFERENCES','EXPERIENCE_INDEX','EXPERIENCE_BOUNDARIES']) if (!Array.isArray(r[k])) fail();
  for (const k of ['CV_PROFILE','PROFILE','LESSONS','PLAYBOOK_ANSWERS','COMPANY_ALIASES']) if (!object(r[k])) fail();
  const cv = r.CV_PROFILE;
  if(cv.professionalSummary!==undefined&&typeof cv.professionalSummary!=='string')fail();
  if (!object(cv.identity) || typeof cv.identity.name !== 'string' || typeof cv.identity.defaultTitle !== 'string' || !strings(cv.identity.phones)) fail();
  for (const k of ['email','linkedin','citizenship']) if (typeof cv.identity[k] !== 'string') fail();
  for (const k of ['experiences','education','skillGroups','residenceHistory']) if (!Array.isArray(cv[k])) fail();
  for (const e of cv.experiences) {
    if (!object(e) || !['id','role','company','location','dates','intro'].every(k=>typeof e[k]==='string') || !Array.isArray(e.bullets) || !strings(e.tech)) fail();
    for (const b of e.bullets) if (!object(b) || typeof b.text!=='string' || (b.tags!==undefined&&!strings(b.tags))) fail();
  }
  for (const e of cv.education) if (!object(e) || !['course','institution','dates'].every(k=>typeof e[k]==='string')) fail();
  for (const e of cv.residenceHistory) if (!object(e) || typeof e.country!=='string' || typeof e.status!=='string') fail();
  for (const k of ['experienceGaps','sourceNotes','conflicts','declaredSkills','nonProfessionalExposure','knowledge','confirmationCandidates']) if (cv[k]!==undefined&&!Array.isArray(cv[k])) fail();
  for (const k of ['declaredSkills','nonProfessionalExposure','knowledge']) for (const e of cv[k]||[]) if (!object(e)||typeof e.key!=='string'||typeof e.label!=='string') fail();
  for (const e of cv.confirmationCandidates||[]) if (!object(e)||typeof e.id!=='string'||typeof e.experienceId!=='string'||(e.bullet!==undefined&&(!object(e.bullet)||typeof e.bullet.text!=='string'))) fail();
  for (const g of cv.skillGroups) if (!object(g) || typeof g.label !== 'string' || !strings(g.skills)) fail();
  for (const entry of [...r.TECHNICAL, ...r.PERSONAL]) {
    if (!object(entry) || typeof entry.id !== 'string' || typeof entry.a !== 'string' || !strings(entry.q) || !strings(entry.keys)) fail();
    if (entry.aPt !== undefined && (typeof entry.aPt !== 'string' || !entry.aPt.trim())) fail();
    for (const k of ['needs','neg']) if(entry[k]!==undefined&&!strings(entry[k])) fail();
    if(entry.follow!==undefined&&!Array.isArray(entry.follow)) fail();
  }
  for (const item of Object.values(r.PLAYBOOK_ANSWERS)) if (!object(item) || typeof item.a !== 'string') fail();
  for (const item of Object.values(r.COMPANY_ALIASES)) if (!object(item) || typeof item.label !== 'string' || !strings(item.aliases)) fail();
  for (const item of r.EXPERIENCE_BOUNDARIES) if (!object(item) || typeof item.label !== 'string' || !strings(item.aliases) || typeof item.en !== 'string' || typeof item.pt !== 'string') fail();
  for (const item of r.EXPERIENCE_INDEX) if (!object(item) || typeof item.id !== 'string' || !object(item.match)) fail();
  if (typeof r.CURRENT_COMPANY !== 'string' || !strings(r.CURRENT_PROJECT_SECTIONS)) fail();
  for (const k of ['sources','checks','fit','plan']) if (!Array.isArray(r.PROFILE[k])) fail();
  for (const k of ['name','role','requisition']) if(typeof r.PROFILE[k]!=='string') fail();
  for (const k of ['sources','checks','plan']) if(!strings(r.PROFILE[k])) fail();
  for (const e of r.PROFILE.fit) if(!object(e)||!['area','evidence','practice'].every(k=>typeof e[k]==='string')) fail();
  for (const lesson of Object.values(r.LESSONS)) {
    if(!object(lesson)) fail();
    if(lesson.followup!==undefined&&(!object(lesson.followup)||typeof lesson.followup.q!=='string'||typeof lesson.followup.a!=='string')) fail();
  }
  for (const ref of r.REFERENCES) if(!object(ref)||typeof ref.title!=='string'||typeof ref.url!=='string'||!/^https?:\/\//i.test(ref.url)) fail();
  validatePattern(r.CURRENT_PROJECT_FACT_LABELS);
  for(const e of r.EXPERIENCE_INDEX)validatePattern(e.match);
  if (v.localPlaybook !== undefined && typeof v.localPlaybook !== 'string') fail();
  if (v.browserProfiles !== undefined && !object(v.browserProfiles)) fail();
  if (v.defaultBrowserProfile !== undefined && (typeof v.defaultBrowserProfile !== 'string' || !(v.defaultBrowserProfile in (v.browserProfiles || {})))) fail();
  if (v.presentation !== undefined) {
    const p = v.presentation;
    if (!object(p) || !object(p.text) || !object(p.patterns) || !object(p.cvRules)) fail();
    if (Object.keys(p).some(k => !['text','patterns','cvRules','diagrams'].includes(k))) fail();
    for (const kind of ['text','patterns']) {
      if (Object.keys(p[kind]).length !== PRESENTATION_KEYS[kind].length || PRESENTATION_KEYS[kind].some(k => !(k in p[kind]))) fail();
    }
    for (const t of Object.values(p.text)) if (!(typeof t === 'string' || (object(t) && Object.keys(t).length === 1 && strings(t.parts) && t.parts.length <= 16))) fail();
    for (const r of Object.values(p.patterns)) validatePattern(r);
    if (p.cvRules.bulletRanges !== undefined) {
      if (!object(p.cvRules.bulletRanges)) fail();
      for (const range of Object.values(p.cvRules.bulletRanges)) if (!Array.isArray(range) || range.length !== 2 || !range.every(n=>Number.isInteger(n)&&n>=0&&n<=10) || range[0]>range[1]) fail();
    }
    for (const k of ['titles','sourceLabels']) if(p.cvRules[k]!==undefined&&(!object(p.cvRules[k])||!Object.values(p.cvRules[k]).every(v=>typeof v==='string'))) fail();
    if(p.diagrams!==undefined) {
      if(!object(p.diagrams)||Object.keys(p.diagrams).length>20||!Object.keys(p.diagrams).every(k=>/^[a-z][A-Za-z0-9]{0,40}$/.test(k)))fail();
      for(const d of Object.values(p.diagrams)){
        if(!object(d)||!['caption','ariaLabel'].every(k=>typeof d[k]==='string')||(d.note!==undefined&&typeof d.note!=='string')||!Array.isArray(d.nodes)||!Array.isArray(d.edges)||d.nodes.length>50||d.edges.length>100)fail();
        if(Object.keys(d).some(k=>!['caption','ariaLabel','note','nodes','edges','viewBox','noteX','noteY','intro','intent'].includes(k)))fail();
        if(d.viewBox!==undefined&&!(typeof d.viewBox==='string'&&/^0 0 [0-9]{2,4} [0-9]{2,4}$/.test(d.viewBox)))fail();
        for(const k of ['noteX','noteY'])if(d[k]!==undefined&&!(Number.isFinite(d[k])&&d[k]>=0&&d[k]<=2000))fail();
        for(const k of ['intro','intent'])if(d[k]!==undefined&&!(typeof d[k]==='string'&&d[k].length<=1000))fail();
        for(const n of d.nodes)if(!Array.isArray(n)||n.length!==6||!n.slice(0,4).every(x=>Number.isFinite(x)&&x>=0&&x<=2000)||!n.slice(4).every(x=>typeof x==='string'))fail();
        for(const e of d.edges)if(!Array.isArray(e)||e.length!==1||typeof e[0]!=='string'||e[0].length>500||!/^[MmLlCcQqSsTtAaHhVvZz0-9.,\s-]+$/.test(e[0]))fail();
      }
    }
  }
  if (v.tuning !== undefined) validateTuning(v.tuning);
  for (const [key, profile] of Object.entries(v.browserProfiles || {})) {
    if (!/^[a-z0-9][a-z0-9.-]*\.json$/i.test(key)) fail();
    try { parseProfilePackage(JSON.stringify(profile)); } catch { fail(); }
  }
  return v;
}
const TUNING_KEYS = ['speechCorrections','hotwords','turnJoins','studyCategories','studyDefaultCategory','studyProvenance','storyAliases','playbookAliases','synonymAdditions','namedRecruiter','residence','storyRewrites','cv'];
const CV_TUNING_KEYS = ['priorityKeys','focusKeys','requiredKeys','summaryErpKeys','summaryLegacyKeys','groupOrders'];
const shortStrings = (a, max = 200) => Array.isArray(a) && a.length <= max && a.every(x => typeof x === 'string' && x.length > 0 && x.length <= 120);
/** Optional, data-only personal tuning. Nothing here is executable; patterns pass validatePattern. */
export function validateTuning(t) {
  if (!object(t) || Object.keys(t).some(k => !TUNING_KEYS.includes(k))) fail();
  if (t.speechCorrections !== undefined) {
    if (!Array.isArray(t.speechCorrections) || t.speechCorrections.length > 300) fail();
    for (const rule of t.speechCorrections) {
      if (!object(rule) || Object.keys(rule).some(k => !['pattern','replacement'].includes(k)) || typeof rule.replacement !== 'string' || rule.replacement.length > 500) fail();
      validatePattern(rule.pattern);
    }
  }
  if (t.hotwords !== undefined && (typeof t.hotwords !== 'string' || t.hotwords.length > 4000)) fail();
  if (t.turnJoins !== undefined) {
    if (!Array.isArray(t.turnJoins) || t.turnJoins.length > 50) fail();
    for (const join of t.turnJoins) {
      if (!object(join) || Object.keys(join).some(k => !['previous','current'].includes(k))) fail();
      validatePattern(join.previous); validatePattern(join.current);
    }
  }
  if (t.studyCategories !== undefined && (!object(t.studyCategories) || Object.keys(t.studyCategories).length > 500
    || !Object.entries(t.studyCategories).every(([k, x]) => /^[a-z0-9_]{1,80}$/.test(k) && typeof x === 'string' && x.length <= 120))) fail();
  if (t.storyAliases !== undefined && (!object(t.storyAliases) || Object.keys(t.storyAliases).length > 100
    || !Object.entries(t.storyAliases).every(([k, x]) => /^[a-z0-9_]{1,80}$/.test(k) && typeof x === 'string' && /^[a-z0-9_]{1,80}$/.test(x)))) fail();
  if (t.playbookAliases !== undefined && (!object(t.playbookAliases) || Object.keys(t.playbookAliases).length > 100
    || !Object.entries(t.playbookAliases).every(([k, x]) => /^[a-z0-9_]{1,80}$/.test(k) && typeof x === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(x)))) fail();
  if (t.synonymAdditions !== undefined) {
    if (!Array.isArray(t.synonymAdditions) || t.synonymAdditions.length > 50) fail();
    for (const item of t.synonymAdditions) {
      if (!object(item) || Object.keys(item).some(k => !['anchor','add'].includes(k)) || typeof item.anchor !== 'string' || !shortStrings(item.add, 100)) fail();
    }
  }
  if (t.namedRecruiter !== undefined) {
    const r = t.namedRecruiter;
    if (!object(r) || Object.keys(r).some(k => !['pattern','labels','references'].includes(k))) fail();
    validatePattern(r.pattern);
    for (const k of ['labels','references']) if (r[k] !== undefined && !shortStrings(r[k], 20)) fail();
  }
  if (t.residence !== undefined) {
    const r = t.residence;
    const slug = x => typeof x === 'string' && /^[a-z0-9_]{1,80}$/.test(x);
    if (!object(r) || Object.keys(r).some(k => !['country','contextTerms','returnParts','intents'].includes(k))) fail();
    if (typeof r.country !== 'string' || !/^[A-Za-z .'-]{1,60}$/.test(r.country)) fail();
    if (r.contextTerms !== undefined && (!shortStrings(r.contextTerms, 20) || !r.contextTerms.every(x => /^[A-Za-z .'-]{1,60}$/.test(x)))) fail();
    if (r.returnParts !== undefined && !(Array.isArray(r.returnParts) && r.returnParts.length === 3 && r.returnParts.every(x => typeof x === 'string' && x.length <= 300))) fail();
    if (r.intents !== undefined && (!object(r.intents) || Object.keys(r.intents).some(k => !['stay','return'].includes(k)) || !Object.values(r.intents).every(slug))) fail();
  }
  if (t.storyRewrites !== undefined) {
    if (!object(t.storyRewrites) || Object.keys(t.storyRewrites).some(k => k !== 'initiative_story')) fail();
    const r = t.storyRewrites.initiative_story;
    if (!object(r) || Object.keys(r).some(k => !['replacements','whenSuffix','storyId'].includes(k))) fail();
    if (r.replacements !== undefined && !(Array.isArray(r.replacements) && r.replacements.length <= 10 && r.replacements.every(p => Array.isArray(p) && p.length === 2 && p.every(x => typeof x === 'string' && x.length <= 400)))) fail();
    if (r.whenSuffix !== undefined && (typeof r.whenSuffix !== 'string' || r.whenSuffix.length > 300)) fail();
    if (r.storyId !== undefined && !(typeof r.storyId === 'string' && /^[a-z0-9_]{1,80}$/.test(r.storyId))) fail();
  }
  for (const k of ['studyDefaultCategory','studyProvenance']) if (t[k] !== undefined && (typeof t[k] !== 'string' || t[k].length > 300)) fail();
  if (t.cv !== undefined) {
    const c = t.cv;
    if (!object(c) || Object.keys(c).some(k => !CV_TUNING_KEYS.includes(k))) fail();
    for (const k of ['priorityKeys','requiredKeys','summaryErpKeys','summaryLegacyKeys']) if (c[k] !== undefined && !shortStrings(c[k])) fail();
    if (c.focusKeys !== undefined && (!object(c.focusKeys) || Object.keys(c.focusKeys).some(k => !['default','quality'].includes(k)) || !Object.values(c.focusKeys).every(x => shortStrings(x)))) fail();
    if (c.groupOrders !== undefined && (!object(c.groupOrders) || Object.keys(c.groupOrders).some(k => !['backend','default','quality'].includes(k)) || !Object.values(c.groupOrders).every(x => shortStrings(x, 40)))) fail();
  }
  return t;
}
export function validatePattern(v) {
  if (!object(v) || typeof v.$regex !== 'string' || v.$regex.length > 4096 || typeof v.flags !== 'string' || !/^(?!.*(.).*\1)[imsu]*$/.test(v.flags)) fail();
  // Exclude common pathological shapes/backreferences. Datasets remain trusted local configuration.
  if (/\\[1-9]|\([^)]*[+*][^)]*\)[+*{]/.test(v.$regex)) fail();
  try { return new RegExp(v.$regex, v.flags); } catch { fail(); }
}
export function hydrateDataset(dataset) {
  // Regex is data, never executable JS. Only designated matcher fields are accepted.
  const r = structuredClone(dataset.records);
  r.CURRENT_PROJECT_FACT_LABELS = validatePattern(r.CURRENT_PROJECT_FACT_LABELS);
  for (const item of r.EXPERIENCE_INDEX) item.match = validatePattern(item.match);
  return r;
}
export function readExternalDataset(directory, sourceRoot) {
  if (!path.isAbsolute(directory)) throw new Error('INTERVIEWLAB_DATA_DIR must be absolute.');
  const root = realpathSync(directory), source = realpathSync(sourceRoot);
  const relative = path.relative(source, root);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) throw new Error('Private data must be outside the application source tree.');
  const file = path.join(root, 'dataset.v1.json');
  if (lstatSync(file).isSymbolicLink() || realpathSync(file) !== file || lstatSync(file).size > 8 * 1024 * 1024) fail();
  return decodeDataset(readFileSync(file, 'utf8'));
}
