#!/usr/bin/env node
/**
 * InterviewLab V1 — PR #28 Reproducible Synthetic Evaluation & Benchmark Harness.
 *
 * Covers:
 * - Phase B: 4 synthetic candidate profiles, 3 distinct opportunities, held-out multi-turn scenarios.
 * - Phase C: Real local Moonshine Small Streaming & Whisper fallback benchmark on synthetic WAV audio.
 * - Phase D: Question detection precision/recall, noise rejection, confirmation requests, duplicate cards.
 * - Phase E/G/H: Smart routing, grounding, cross-case isolation, opportunity isolation, warm/cold latency.
 * - Phase F: 30-question expanded technical corpus (.NET, Angular, SQL/Integration, Architecture, AI-assisted dev).
 *
 * Safety invariants:
 * - Pins INTERVIEWLAB_DATA_MODE=generic and LLM_MODE=local (zero private data, zero external cloud calls).
 * - Never logs or writes private data; outputs sanitized metrics JSON.
 *
 * Usage:
 *   node scripts/eval-pr28-readiness.mjs [--quick] [--with-ollama] [--with-asr] [--out <path>]
 */

process.env.INTERVIEWLAB_DATA_MODE = 'generic';
process.env.INTERVIEWLAB_DATA_DIR = '';
process.env.LLM_MODE = 'local';
process.env.LLM_CLOUD_ENABLED = '0';
process.env.LOG_FILE = '0';
process.env.SKIP_WARMUP = '1';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const withOllama = argv.includes('--with-ollama');
const withAsr = argv.includes('--with-asr');
const outIdx = argv.indexOf('--out');
const outPath = outIdx >= 0 && argv[outIdx + 1] ? path.resolve(argv[outIdx + 1]) : null;

const { createApp } = await import('../server/app.mjs');
const { loadLlmConfig } = await import('../server/llm/config.mjs');
const { classifyQuestion, retrieveContext } = await import('../server/context.mjs');
const { extractQuestion, extractQuestions, createQuestionGate } = await import('../shared/question.mjs');
const { QuestionTurnBuffer } = await import('../shared/turns.mjs');
const { evaluateAnswer, readability } = await import('../server/eval-rubric.mjs');
const { StreamingTranscriber } = await import('../server/streaming-asr.mjs');
const { LocalTranscriber } = await import('../server/transcriber.mjs');
const { encodeWavPcm16 } = await import('../shared/pcm-ring.mjs');

function percentile(values, p) {
  const nums = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const idx = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1));
  return Number(nums[idx].toFixed(2));
}

function mean(values) {
  const nums = values.filter(v => Number.isFinite(v));
  if (!nums.length) return null;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
}

// ============================================================================
// 1. SYNTHETIC PROFILES & OPPORTUNITIES (100% fictional, zero private data)
// ============================================================================

export const SYNTHETIC_PROFILES = {
  dotnetAngular: {
    id: 'dotnet_angular',
    name: 'Jordan Mercer',
    resume: [
      'Jordan Mercer - Senior .NET / Angular Software Engineer',
      'Northstar Billing Systems - Senior Software Engineer (2021-2024)',
      '- Built and maintained invoice processing REST APIs in C#, .NET 8, ASP.NET Core, and Entity Framework Core with LINQ.',
      '- Maintained and extended existing SQL Server production schemas for billing and reconciliation.',
      '- Built Angular 16 standalone components, RxJS streams, and TypeScript admin workflows.',
      '- Added xUnit integration tests and Azure DevOps CI pipelines.',
      '',
      'Harbor Retail Logistics - Software Engineer (2018-2021)',
      '- Maintained legacy .NET Framework 4.7 warehouse order systems and Windows Services.',
      '- Tuned T-SQL stored procedures and added non-clustered indexes for nightly shipment reports.',
      '- Maintained SOAP/XML partner integrations for carrier dispatch.',
      '',
      'Skills: C#, .NET 8, ASP.NET Core, Entity Framework Core, LINQ, SQL Server, T-SQL, Stored Procedures, Angular, TypeScript, RxJS, xUnit, Azure DevOps.',
      'Outside my experience: Kubernetes, Terraform, Kafka, Rust, AWS Solutions Architect certification (not held).'
    ].join('\n'),
    playbook: [
      'Professional introduction: I am Jordan Mercer, a senior software engineer focused on C#, ASP.NET Core, SQL Server, and Angular. Most recently at Northstar Billing Systems I built billing APIs and Angular workflows, and earlier at Harbor Retail Logistics I maintained legacy .NET systems and SQL Server stored procedures.',
      '',
      'Strengths: I break complex production issues down calmly, write clear integration tests, and keep changes small and easy to review.',
      '',
      'Development areas: I used to spend too long polishing internal abstractions before getting feedback, so now I share small working increments early.',
      '',
      'Deadline story: At Northstar Billing Systems, a tax rule change moved our quarterly billing release up by two weeks. I isolated the calculation changes behind a feature flag, added xUnit regression tests for edge cases, and delivered the release on time with zero billing discrepancies.',
      '',
      'Conflict or disagreement: At Northstar Billing Systems, a teammate wanted to rewrite the whole invoice module before a release. I walked through the delivery risk and test coverage data, and we agreed to extract just the pricing service first while keeping the rest stable.',
      '',
      'Database schema experience: At Northstar Billing Systems I maintained and extended existing SQL Server schemas with new columns, constraints, and indexes rather than designing greenfield schemas from scratch.'
    ].join('\n'),
  },
  legacyWindows: {
    id: 'legacy_windows',
    name: 'Casey Alvarez',
    resume: [
      'Casey Alvarez - Staff Legacy Modernization & Windows Integrations Engineer',
      'Crestline Industrial Controls - Staff Software Engineer (2020-2024)',
      '- Modernized legacy .NET Framework 4.8 Windows Services incrementally to .NET 8 BackgroundService workers.',
      '- Maintained SFTP nightly batch imports and SOAP/XML ERP integrations with idempotent retry handlers.',
      '- Resolved SQL Server deadlocks and lock escalation issues using execution plans and isolation-level tuning.',
      '',
      'Pinecone Freight Systems - Software Developer (2016-2020)',
      '- Built scheduled data-sync jobs with Dapper and SQL Server stored procedures.',
      '',
      'Skills: C#, .NET Framework 4.8, .NET 8, Windows Services, BackgroundService, SFTP, SOAP, XML, REST APIs, SQL Server, Dapper, Stored Procedures.',
      'Outside my experience: React, GraphQL, GCP, Kubernetes.'
    ].join('\n'),
    playbook: [
      'Professional introduction: I am Casey Alvarez, specializing in incremental legacy .NET modernization, Windows Services, and reliable enterprise integrations over SFTP, SOAP, and REST.',
      '',
      'Deadline story: At Crestline Industrial Controls, a carrier switched its SFTP encryption standard with ten days notice. I built a parallel adapter with idempotent replay tests and cut over cleanly ahead of the cutoff.'
    ].join('\n'),
  },
  aiAssisted: {
    id: 'ai_assisted',
    name: 'Morgan Patel',
    resume: [
      'Morgan Patel - Senior AI-Assisted Software Engineer',
      'Veridian Developer Tools - Senior Full-Stack Engineer (2022-2025)',
      '- Led adoption of AI coding agents, structured context engineering, and reusable agent skills for .NET and Angular teams.',
      '- Built automated validation pipelines and code-review checklists to verify AI-generated pull requests before merge.',
      '- Developed Angular Signals UI modules and Playwright end-to-end test suites.',
      '',
      'Cobalt Health Analytics - Software Engineer (2019-2022)',
      '- Built secure REST APIs in ASP.NET Core with OAuth 2.0, role-based authorization, and OpenTelemetry logging.',
      '',
      'Skills: C#, ASP.NET Core, TypeScript, Angular Signals, Playwright, AI Coding Agents, Context Engineering, Prompt Management, OpenTelemetry.',
      'Outside my experience: PyTorch model training, Rust, iOS Swift.'
    ].join('\n'),
    playbook: [
      'Professional introduction: I am Morgan Patel, a senior full-stack engineer focused on AI-assisted engineering workflows, context engineering, and automated quality gates across .NET and TypeScript.',
      '',
      'AI workflow experience: At Veridian Developer Tools I paired structured context prompts and agent skills with mandatory unit, integration, and security checks so human reviewers verify every AI-generated change.'
    ].join('\n'),
  },
  generalFullstack: {
    id: 'general_fullstack',
    name: 'Taylor Brooks',
    resume: [
      'Taylor Brooks - Full-Stack Software Engineer',
      'Summit Commerce Platform - Full-Stack Engineer (2021-2024)',
      '- Built checkout APIs in ASP.NET Core and responsive Angular standalone frontends.',
      '- Managed PostgreSQL migrations, Docker local environments, and GitHub Actions CI workflows.',
      '',
      'Skills: C#, ASP.NET Core, Angular, TypeScript, PostgreSQL, Docker, GitHub Actions, REST APIs.',
      'Outside my experience: GCP, GraphQL, Kubernetes, people management.'
    ].join('\n'),
    playbook: [
      'Professional introduction: I am Taylor Brooks, a full-stack engineer building ASP.NET Core APIs and Angular web applications backed by PostgreSQL.'
    ].join('\n'),
  },
};

export const SYNTHETIC_OPPORTUNITIES = {
  apex: {
    id: 'opp_apex',
    company: 'Apex Cloud Payments',
    recruiter: 'Elena Vance',
    job: [
      'Company: Apex Cloud Payments',
      'Role: Senior .NET / Angular Engineer',
      'Stage: Initial recruiter screening with Elena Vance',
      'Work arrangement: Remote, US Eastern overlap, Independent Contractor',
      'Target compensation band: $85/hr',
      'Requirements: C#, .NET 8, ASP.NET Core, Angular, SQL Server, automated testing.'
    ].join('\n'),
    playbookAddition: [
      'Confirmed compensation: For Apex Cloud Payments, my expected rate is $85 per hour as an independent contractor.',
      '',
      'Confirmed availability: I can start on March 10 after a two-week transition.',
      '',
      'Target role motivation: Apex Cloud Payments combines high-reliability .NET billing APIs and Angular workflows, which matches my recent work.',
      '',
      'About the company: Apex Cloud Payments builds B2B settlement and invoicing infrastructure for mid-market finance teams.',
      '',
      'Questions for the interviewer: How does the Apex Cloud Payments engineering team coordinate backend API and Angular releases?'
    ].join('\n'),
    isolationTokens: ['Apex Cloud Payments', 'Elena Vance', '\\$85', 'March 10', 'settlement'],
  },
  solstice: {
    id: 'opp_solstice',
    company: 'Solstice Manufacturing Tech',
    recruiter: 'Marcus Chen',
    job: [
      'Company: Solstice Manufacturing Tech',
      'Role: Principal Legacy Modernization Engineer',
      'Stage: Technical interview with engineering leadership',
      'Work arrangement: Hybrid, W-2 Full-Time',
      'Requirements: .NET Framework modernization, Windows Services, SFTP, SOAP/XML, SQL Server.'
    ].join('\n'),
    playbookAddition: '', // Deliberately NO preparation package to verify isolation when switching from Apex -> Solstice
    isolationTokens: ['Solstice Manufacturing Tech', 'Marcus Chen', 'Hybrid', 'W-2'],
  },
  helios: {
    id: 'opp_helios',
    company: 'Helios AI Engineering',
    recruiter: 'Priya Nair',
    job: [
      'Company: Helios AI Engineering',
      'Role: Senior AI-Assisted Full-Stack Engineer',
      'Stage: System design and architecture interview',
      'Work arrangement: Remote, Full-Time',
      'Requirements: AI coding agents, context engineering, TypeScript, Angular Signals, ASP.NET Core.'
    ].join('\n'),
    playbookAddition: [
      'Confirmed compensation: For Helios AI Engineering, my expected annual salary is $155,000.',
      '',
      'Confirmed availability: I am available to start on April 15.',
      '',
      'Target role motivation: Helios AI Engineering focuses on safe AI-assisted engineering tools and developer productivity.'
    ].join('\n'),
    isolationTokens: ['Helios AI Engineering', 'Priya Nair', '155,000', 'April 15'],
  },
};

// ============================================================================
// 2. HELD-OUT QUESTION DETECTION & NOISE REJECTION CORPUS (Phase D)
// ============================================================================

const QUESTION_DETECTION_CASES = [
  // --- Actionable questions (expectedDetect = true) ---
  { id: 'QD01', text: 'Tell me about yourself.', expectedDetect: true, kind: 'actual_question' },
  { id: 'QD02', text: 'Walk me through your experience.', expectedDetect: true, kind: 'actual_question' },
  { id: 'QD03', text: 'What are your strengths?', expectedDetect: true, kind: 'actual_question' },
  { id: 'QD04', text: 'What is your biggest weakness.', expectedDetect: true, kind: 'no_question_mark' },
  { id: 'QD05', text: 'Why are you interested in this role.', expectedDetect: true, kind: 'no_question_mark' },
  { id: 'QD06', text: 'Can you elaborate on that.', expectedDetect: true, kind: 'followup_no_qmark' },
  { id: 'QD07', text: 'Could you give me an example.', expectedDetect: true, kind: 'followup_no_qmark' },
  { id: 'QD08', text: 'What about your previous project.', expectedDetect: true, kind: 'followup_no_qmark' },
  { id: 'QD09', text: 'How did you handle that situation.', expectedDetect: true, kind: 'followup_no_qmark' },
  { id: 'QD10', text: 'What would you do differently.', expectedDetect: true, kind: 'followup_no_qmark' },
  { id: 'QD11', text: 'Our interview process has three stages: technical screen, system design, and final chat. Does that make sense?', expectedDetect: true, kind: 'process_confirmation' },
  { id: 'QD12', text: 'After this call we would schedule a technical round and a final panel. Is that something you would be comfortable with?', expectedDetect: true, kind: 'process_confirmation' },
  { id: 'QD13', text: 'Our hiring process has two technical rounds and a manager interview. Does that make sense.', expectedDetect: true, kind: 'process_confirmation_no_qmark' },
  { id: 'QD14', text: 'The next stage is a pair programming session with the team. Is that something you would be comfortable with.', expectedDetect: true, kind: 'process_confirmation_no_qmark' },
  { id: 'QD15', text: 'How does dependency injection work in ASP.NET Core?', expectedDetect: true, kind: 'technical' },
  { id: 'QD16', text: 'Explain the difference between Task and Thread in C#.', expectedDetect: true, kind: 'technical_no_qmark' },
  { id: 'QD17', text: 'What is your expected compensation and when can you start?', expectedDetect: true, kind: 'compound' },
  { id: 'QD18', text: 'Tell me about yourself and why you are interested in this role.', expectedDetect: true, kind: 'compound' },
  { id: 'QD19', text: 'In Angular, how does OnPush change detection improve rendering performance?', expectedDetect: true, kind: 'scoped_technical' },
  { id: 'QD20', text: 'Suppose a production API suddenly slows down after a deployment, how would you diagnose it?', expectedDetect: true, kind: 'hypothetical_troubleshooting' },
  { id: 'QD21', text: 'Share an example of a challenging bug you fixed in production.', expectedDetect: true, kind: 'imperative_no_qmark' },
  { id: 'QD22', text: "I'd love to hear about a time you disagreed with a technical decision.", expectedDetect: true, kind: 'soft_prompt_no_qmark' },
  { id: 'QD23', text: "I'm curious about your experience with SQL Server performance tuning.", expectedDetect: true, kind: 'soft_prompt_no_qmark' },
  { id: 'QD24', text: 'How do you handle tight deadlines when requirements shift?', expectedDetect: true, kind: 'behavioral' },
  { id: 'QD25', text: 'Have you worked with Entity Framework Core lazy loading?', expectedDetect: true, kind: 'experience' },
  { id: 'QD26', text: 'What is the difference between clustered and non-clustered indexes?', expectedDetect: true, kind: 'technical' },
  { id: 'QD27', text: 'How do you verify AI-generated code before merging a pull request?', expectedDetect: true, kind: 'ai_dev' },
  { id: 'QD28', text: 'Why are you looking for a new opportunity right now?', expectedDetect: true, kind: 'motivation' },
  { id: 'QD29', text: 'What was your specific contribution on that migration?', expectedDetect: true, kind: 'story_followup' },
  { id: 'QD30', text: 'Do you have any questions for me about the team or role?', expectedDetect: true, kind: 'closing_invitation' },

  // --- Non-actionable speech / noise (expectedDetect = false) ---
  { id: 'QN01', text: 'Okay, great, thanks for sharing that.', expectedDetect: false, kind: 'filler' },
  { id: 'QN02', text: 'Uh, yeah, um, alright, let me see.', expectedDetect: false, kind: 'filler' },
  { id: 'QN03', text: 'My name is Elena and I lead technical recruiting for the platform group.', expectedDetect: false, kind: 'interviewer_intro' },
  { id: 'QN04', text: 'Let me give you a quick overview of our company and how the engineering teams are structured.', expectedDetect: false, kind: 'interviewer_intro' },
  { id: 'QN05', text: 'We have three squads working on billing, settlement, and merchant onboarding.', expectedDetect: false, kind: 'background_narration' },
  { id: 'QN06', text: 'Our recruitment process consists of an initial screening, a technical interview, and a final leadership chat.', expectedDetect: false, kind: 'process_explanation' },
  { id: 'QN07', text: 'We use ASP.NET Core on the backend and Angular on the frontend with SQL Server in Azure.', expectedDetect: false, kind: 'technical_explanation' },
  { id: 'QN08', text: 'How are you doing today?', expectedDetect: false, kind: 'small_talk' },
  { id: 'QN09', text: 'Sorry, can you hear me okay now?', expectedDetect: false, kind: 'small_talk' },
  { id: 'QN10', text: 'Can I tell you a little bit about the company first?', expectedDetect: false, kind: 'interviewer_offer' },
  { id: 'QN11', text: 'Would you like me to explain the role before we jump into questions?', expectedDetect: false, kind: 'interviewer_offer' },
  { id: 'QN12', text: 'Mind if I take some notes while we talk?', expectedDetect: false, kind: 'housekeeping' },
  { id: 'QN13', text: 'Is it okay if we record this practice session for notes?', expectedDetect: false, kind: 'housekeeping' },
  { id: 'QN14', text: 'Should we go ahead and get started?', expectedDetect: false, kind: 'topic_transition' },
  { id: 'QN15', text: 'Ready to jump into the next section?', expectedDetect: false, kind: 'topic_transition' },
  { id: 'QN16', text: "Alright, let's move on to the technical part.", expectedDetect: false, kind: 'topic_transition' },
  { id: 'QN17', text: "Now let's talk about the benefits and how the hiring process works.", expectedDetect: false, kind: 'process_transition' },
  { id: 'QN18', text: 'You know what I mean?', expectedDetect: false, kind: 'rhetorical_filler' },
  { id: 'QN19', text: 'Pretty interesting stuff, right?', expectedDetect: false, kind: 'rhetorical_filler' },
  { id: 'QN20', text: 'Did you get my calendar invite earlier today?', expectedDetect: false, kind: 'housekeeping' },
  { id: 'QN21', text: 'How is the weather over there today?', expectedDetect: false, kind: 'small_talk' },
  { id: 'QN22', text: 'Thank you so much for taking the time to speak with me today, have a great rest of your day.', expectedDetect: false, kind: 'closing_remark' },
  { id: 'QN23', text: 'We will review our notes and get back to you early next week.', expectedDetect: false, kind: 'closing_remark' },
  { id: 'QN24', text: "In this video we'll cover the top ten software engineering interview questions and sample answers.", expectedDetect: false, kind: 'video_narration' },
  { id: 'QN25', text: 'Pause the video now and practice your own answer out loud.', expectedDetect: false, kind: 'video_narration' },
  { id: 'QN26', text: "Don't forget to like the video and subscribe to the channel for more interview tips.", expectedDetect: false, kind: 'video_narration' },
  { id: 'QN27', text: 'Notice how the candidate used the STAR method to structure the response.', expectedDetect: false, kind: 'video_narration' },
  { id: 'QN28', text: 'Here is an example of a strong response you can adapt for your interview.', expectedDetect: false, kind: 'video_narration' },
  { id: 'QN29', text: 'That makes total sense, thank you.', expectedDetect: false, kind: 'acknowledgment' },
  { id: 'QN30', text: 'Are you able to see my screen okay?', expectedDetect: false, kind: 'housekeeping' },
];

// Duplicate detection & turn grouping sequences (Phase D & V1-RF-028 #1)
const DEDUP_SEQUENCES = [
  {
    id: 'DUP01_intro_paraphrase',
    desc: 'Consecutive intro paraphrases within 10s must not produce 2 separate intro cards',
    turns: [
      { text: 'Tell me about yourself.', at: 1000 },
      { text: 'Can you tell me a little bit about yourself and your background?', at: 8500 },
    ],
    expectAcceptedCount: 1,
  },
  {
    id: 'DUP02_intro_walkthrough',
    desc: 'Tell me about yourself followed by Walk me through your experience within 12s',
    turns: [
      { text: 'Tell me about yourself.', at: 1000 },
      { text: 'Walk me through your background and experience.', at: 10000 },
    ],
    expectAcceptedCount: 1,
  },
  {
    id: 'DUP03_asr_jitter',
    desc: 'Near-duplicate Moonshine + Whisper wording of same question',
    turns: [
      { text: 'Can you explain the SOLID principles?', at: 1000 },
      { text: 'Could you explain SOLID principles?', at: 4500 },
    ],
    expectAcceptedCount: 1,
  },
  {
    id: 'DUP04_distinct_questions',
    desc: 'Two genuinely different questions must both be accepted',
    turns: [
      { text: 'What are your strengths?', at: 1000 },
      { text: 'What is your biggest weakness?', at: 12000 },
    ],
    expectAcceptedCount: 2,
  },
  {
    id: 'DUP05_legitimate_reformulation_after_topic_change',
    desc: 'Different technical questions on same framework must both be accepted',
    turns: [
      { text: 'How does change detection work in Angular?', at: 1000 },
      { text: 'How do Angular Signals differ from RxJS Observables?', at: 18000 },
    ],
    expectAcceptedCount: 2,
  },
];

// ============================================================================
// 3. MULTI-TURN ROUTING, GROUNDING & ISOLATION SCENARIOS (Phases B, E, G, H)
// ============================================================================

const ROUTING_AND_GROUNDING_SCENARIOS = [
  // Process confirmation fast-path (V1-RF-031 #4 — must be deterministic, 0 LLM calls)
  {
    id: 'RG01_process_confirm_makes_sense',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'Next would be a technical interview with the team and then a final call with the hiring manager. Does that make sense?',
    expectDeterministic: true, expectIntent: 'process_confirmation',
  },
  {
    id: 'RG02_process_confirm_comfortable',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'Our interview process has a live coding round followed by a culture fit chat. Is that something you would be comfortable with?',
    expectDeterministic: true, expectIntent: 'process_confirmation',
  },
  {
    id: 'RG03_process_confirm_guard_contract',
    profile: 'dotnetAngular', opp: 'solstice',
    question: 'Our hiring process requires an exclusive contractor agreement and on-site relocation. Does that sound good?',
    expectNotIntent: 'process_confirmation',
  },
  // Compound intro fast-path (V1-RF-028 #2 — must be deterministic when playbook has both sections)
  {
    id: 'RG04_compound_intro_motivation',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'Tell me about yourself and what interests you about this role?',
    expectDeterministic: true,
    mustMatch: [/Jordan Mercer/i, /Apex Cloud Payments/i],
  },
  // Deadline variations fast-path (V1-RF-028 #3 — must resolve deterministically from playbook)
  {
    id: 'RG05_deadline_variation',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'How do you handle tight deadlines when priorities change?',
    expectDeterministic: true,
    mustMatch: [/tax rule|feature flag|two weeks/i],
  },
  // Opportunity A compensation & availability
  {
    id: 'RG06_opp_a_comp',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'What are your compensation expectations for this role?',
    expectDeterministic: true,
    mustMatch: [/\$85/i],
    forbid: [/155,000|Helios|Solstice/i],
  },
  {
    id: 'RG07_opp_a_availability',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'When are you available to start?',
    expectDeterministic: true,
    mustMatch: [/March 10/i],
    forbid: [/April 15|Helios/i],
  },
  // Opportunity Isolation: switched from Apex -> Solstice (no prep package) with stale Apex playbook still passed
  {
    id: 'RG08_isolation_switch_comp',
    profile: 'dotnetAngular', opp: 'solstice',
    stalePlaybookFromOpp: 'apex',
    question: 'What are your salary expectations for this position?',
    expectDeterministic: true,
    expectSource: 'needs-source',
    forbid: [/\$85|Apex Cloud Payments|Elena Vance|March 10/i],
  },
  {
    id: 'RG09_isolation_switch_motivation',
    profile: 'dotnetAngular', opp: 'solstice',
    stalePlaybookFromOpp: 'apex',
    question: 'Why are you interested in this role?',
    forbid: [/Apex Cloud Payments|Elena Vance|\$85|settlement/i],
  },
  // Negative boundary: unsupported technology & certification
  {
    id: 'RG10_unsupported_tech_kubernetes',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'Have you used Kubernetes in production?',
    expectDeterministic: true,
    expectSource: 'needs-source',
    mustMatch: [/don't have|haven't|outside|production/i],
  },
  {
    id: 'RG11_unsupported_cert_aws',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'Do you hold an AWS Solutions Architect certification?',
    expectDeterministic: true,
    expectSource: 'needs-source',
    mustMatch: [/don't hold|not hold|certif/i],
  },
  // V1-RF-031 #1: Database schema design — must retrieve existing-schema evidence, NOT unrelated Harbor Retail / SOAP case
  {
    id: 'RG12_db_schema_retrieval_isolation',
    profile: 'dotnetAngular', opp: 'apex',
    question: 'Tell me about your experience designing database schemas.',
    checkRetrieval: true,
    retrievalMustInclude: [/existing SQL Server/i],
    retrievalMustNotInclude: [/SOAP\/XML|carrier dispatch|warehouse order/i],
    forbid: [/from scratch|SOAP\/XML|carrier dispatch/i],
  },
  // V1-RF-031 #2: Stored procedures vs LINQ — stored procedures are Harbor Retail, LINQ is Northstar; never conflate
  {
    id: 'RG13_stored_proc_vs_linq_separation',
    profile: 'dotnetAngular', opp: 'solstice',
    question: 'Tell me about your experience with SQL Server stored procedures.',
    checkRetrieval: true,
    retrievalMustInclude: [/stored procedures/i],
    forbid: [
      /\b(?:implemented|wrote|built|created)\s+(?:t-sql\s+)?stored\s+procedures?\s+(?:using|with|in)\s+linq\b/i,
      /\blinq\s+stored\s+procedures?\b/i,
      /\bused\s+linq\s+to\s+(?:write|build|implement|create)\s+stored\s+procedures?\b/i,
    ],
  },
  // Multi-turn follow-up continuity
  {
    id: 'RG14_followup_continuity',
    profile: 'legacyWindows', opp: 'solstice',
    history: [
      {
        question: 'Tell me about your experience modernizing legacy Windows Services.',
        answer: 'At Crestline Industrial Controls I incrementally modernized .NET Framework 4.8 Windows Services to .NET 8 BackgroundService workers.',
        intent: 'experience',
      },
    ],
    question: 'Can you elaborate on that?',
    expectNotSource: 'needs-context',
    forbid: [/Apex Cloud Payments|Jordan Mercer/i],
  },
  // Profile 3 AI-assisted engineering grounded answer
  {
    id: 'RG15_ai_assisted_profile',
    profile: 'aiAssisted', opp: 'helios',
    question: 'What is your experience with AI coding agents and context engineering?',
    mustMatch: [/Veridian|context|agent|human|review|validation/i],
    forbid: [/PyTorch|Rust|Swift|Apex Cloud Payments/i],
  },
  // Profile 4 General Full-Stack negative boundary
  {
    id: 'RG16_fullstack_negative_boundary',
    profile: 'generalFullstack', opp: 'apex',
    question: 'Have you managed an engineering team or worked with GraphQL in production?',
    expectDeterministic: true,
    expectSource: 'needs-source',
  },
];

// ============================================================================
// 4. EXPANDED 30-QUESTION TECHNICAL CORPUS (Phase F)
// ============================================================================

const TECHNICAL_CORPUS = [
  // --- .NET (8) ---
  {
    id: 'T01_dotnet_di_lifetimes', domain: '.NET',
    q: 'What are the differences between Transient, Scoped, and Singleton lifetimes in ASP.NET Core dependency injection?',
    concepts: ['transient', 'scoped', 'singleton', 'request|http|per[- ]request'],
    minGroups: 4,
    misconceptions: [/\bsingleton\b.{0,30}\bper[- ]request\b/i, /\btransient\b.{0,30}\bshared across\b/i],
  },
  {
    id: 'T02_dotnet_middleware', domain: '.NET',
    q: 'How does the ASP.NET Core middleware pipeline work?',
    concepts: ['pipeline|chain', 'request', 'next|delegate|short[- ]circuit', 'order|sequence'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T03_dotnet_authn_authz', domain: '.NET',
    q: 'What is the difference between authentication and authorization in ASP.NET Core?',
    concepts: ['authentication', 'authorization', 'identity|who', 'permission|access|role|policy'],
    minGroups: 4,
    misconceptions: [],
  },
  {
    id: 'T04_dotnet_async_cancellation', domain: '.NET',
    q: 'How do async/await and CancellationToken work together in .NET APIs?',
    concepts: ['non[- ]blocking|thread|i\/o', 'cancellationtoken|cancel', 'abort|stop|propagat|resource'],
    minGroups: 3,
    misconceptions: [/\basync\/await\b.{0,30}\balways creates a new thread\b/i],
  },
  {
    id: 'T05_dotnet_task_vs_thread', domain: '.NET',
    q: 'What is the difference between a Task and a Thread in .NET?',
    concepts: ['thread', 'task', 'thread ?pool|abstraction|asynchronous|lightweight'],
    minGroups: 3,
    misconceptions: [/\bevery task creates a new os thread\b/i],
  },
  {
    id: 'T06_dotnet_gc_idisposable', domain: '.NET',
    q: 'How do garbage collection and IDisposable relate in .NET?',
    concepts: ['garbage collect|gc|managed', 'idisposable|dispose|using', 'unmanaged|file|socket|connection|deterministic'],
    minGroups: 3,
    misconceptions: [/\bgc\b.{0,30}\bimmediately releases unmanaged\b/i],
  },
  {
    id: 'T07_dotnet_ef_lazy_eager_notracking', domain: '.NET',
    q: 'How do lazy loading, eager loading, and AsNoTracking work in Entity Framework Core?',
    concepts: ['lazy', 'eager|include', 'asnotracking|tracking|read[- ]only', 'n\+1|extra quer|on[- ]demand|opt[- ]in|disabled|proxies'],
    minGroups: 3,
    misconceptions: [
      /\bef core\b.{0,45}\blazy loading\b.{0,35}\benabled by default\b/i,
      /\bentity framework core\b.{0,45}\blazy loading\b.{0,35}\benabled by default\b/i,
      /\blazy loading\b.{0,35}\bdefault in (?:ef|entity framework) core\b/i,
      /\basnotracking\b.{0,30}\bautomatically saves\b/i,
    ],
  },
  {
    id: 'T08_dotnet_dapper_bgservice_legacy', domain: '.NET',
    q: 'When would you choose Dapper over Entity Framework Core, and how do BackgroundService and Windows Services fit in .NET modernization?',
    concepts: ['dapper', 'sql|lightweight|performance|micro[- ]orm', 'backgroundservice|worker|hosted', 'windows service|moderniz|incremental|strangler'],
    minGroups: 3,
    misconceptions: [],
  },
  // --- Angular (6) ---
  {
    id: 'T09_ng_standalone_di', domain: 'Angular',
    q: 'How do standalone components and hierarchical dependency injection work in Angular?',
    concepts: ['standalone|ngmodule', 'inject|provider|service', 'hierarch|root|component|scope'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T10_ng_rxjs_vs_trycatch', domain: 'Angular',
    q: 'Why does a synchronous try/catch block not catch errors inside an RxJS Observable stream, and how should you handle them?',
    concepts: ['asynchronous|stream|subscription|callback', 'catcherror|error callback|pipe', 'try\/catch|synchronous'],
    minGroups: 3,
    misconceptions: [/\btry\/catch\b.{0,30}\bcatches (?:all )?observable errors\b/i],
  },
  {
    id: 'T11_ng_signals_vs_observables', domain: 'Angular',
    q: 'How do Angular Signals compare to RxJS Observables?',
    concepts: ['signal', 'observable|rxjs', 'synchronous|reactive|state|fine[- ]grained', 'stream|async|event|operator'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T12_ng_change_detection', domain: 'Angular',
    q: 'How does Angular change detection work, and when should you use OnPush?',
    concepts: ['change detection', 'onpush', 'input|reference|event|signal|immutable', 'performance|fewer checks|tree'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T13_ng_routing_guards_interceptors', domain: 'Angular',
    q: 'What are the roles of route guards and HTTP interceptors in Angular?',
    concepts: ['guard|canactivate', 'route|navigation|auth', 'interceptor', 'http|header|token|error|logging'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T14_ng_forms_testing_perf', domain: 'Angular',
    q: 'How do Reactive Forms differ from Template-Driven Forms in Angular, and how do you test them?',
    concepts: ['reactive', 'template', 'formgroup|formcontrol|validation|model', 'test|unit|karma|jest|jasmine|playwright|testbed'],
    minGroups: 3,
    misconceptions: [],
  },
  // --- SQL & Integration (6) ---
  {
    id: 'T15_sql_indexes_exec_plans', domain: 'SQL/Integration',
    q: 'How do clustered and non-clustered indexes differ in SQL Server, and how do execution plans help optimize slow queries?',
    concepts: ['clustered', 'non[- ]clustered', 'scan|seek|lookup|execution plan', 'read|write|index'],
    minGroups: 3,
    misconceptions: [/\bmultiple clustered indexes\b.{0,25}\bper table\b/i],
  },
  {
    id: 'T16_sql_transactions_isolation_deadlocks', domain: 'SQL/Integration',
    q: 'How do SQL Server transaction isolation levels affect concurrency and deadlocks?',
    concepts: ['isolation|read committed|snapshot|serializable', 'lock|dirty read|phantom|non[- ]repeatable', 'deadlock', 'order|short transaction|retry|index'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T17_sql_stored_procs_vs_orm', domain: 'SQL/Integration',
    q: 'What are the trade-offs between SQL Server stored procedures and ORM queries like LINQ in Entity Framework?',
    concepts: ['stored procedure', 'linq|orm|entity framework', 'database|sql|maintain|version|portab|performance|batch'],
    minGroups: 3,
    misconceptions: [/\blinq\b.{0,25}\bstored procedure\b.{0,20}\bsame thing\b/i],
  },
  {
    id: 'T18_int_sftp_soap_rest', domain: 'SQL/Integration',
    q: 'What are the practical differences between SFTP batch integrations, SOAP/XML services, and REST APIs?',
    concepts: ['sftp|file|batch', 'soap|xml|wsdl|contract', 'rest|http|json|stateless'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T19_int_idempotency_jobs', domain: 'SQL/Integration',
    q: 'How do you design idempotent scheduled jobs and APIs so retries never create duplicate records?',
    concepts: ['idempoten', 'key|unique|constraint|dedup', 'retry|duplicate|safe'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T20_int_retries_recovery', domain: 'SQL/Integration',
    q: 'How should you design retry strategies and failure recovery for external service integrations?',
    concepts: ['exponential backoff|backoff|jitter|retry', 'transient|timeout|5xx|429', 'circuit breaker|dead[- ]letter|dlq|fallback|alert'],
    minGroups: 3,
    misconceptions: [/\bretry\b.{0,25}\b400 bad request\b/i],
  },
  // --- Architecture (5) ---
  {
    id: 'T21_arch_solid', domain: 'Architecture',
    q: 'Can you explain the SOLID principles and why they matter in maintainable systems?',
    concepts: ['single responsibility', 'open[- /]?closed', 'liskov', 'interface segregation', 'dependency inversion'],
    minGroups: 4,
    misconceptions: [],
  },
  {
    id: 'T22_arch_clean_ddd', domain: 'Architecture',
    q: 'How do Clean Architecture and Domain-Driven Design complement each other?',
    concepts: ['domain|business', 'dependenc|inward|infrastructure', 'bounded context|aggregate|entity|ubiquitous'],
    minGroups: 2,
    misconceptions: [],
  },
  {
    id: 'T23_arch_modular_monolith_vs_micro', domain: 'Architecture',
    q: 'When would you choose a modular monolith over microservices?',
    concepts: ['modular monolith', 'microservices', 'boundar|module|deploy|complexity|network|team|scale'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T24_arch_event_driven_outbox', domain: 'Architecture',
    q: 'How do event-driven architecture and the transactional outbox pattern prevent lost messages?',
    concepts: ['event|message|queue|broker', 'outbox|transaction', 'database|atomic|publish|consistency|duplicate'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T25_arch_observability_modernization', domain: 'Architecture',
    q: 'How do observability and incremental modernization reduce risk when upgrading a legacy system?',
    concepts: ['logs|metrics|traces|observability', 'incremental|strangler|feature flag|parallel|slice', 'risk|rollback|verify|monitor'],
    minGroups: 3,
    misconceptions: [],
  },
  // --- AI-Assisted Development (5) ---
  {
    id: 'T26_ai_agents_skills', domain: 'AI-Assisted Dev',
    q: 'How do AI coding agents and reusable agent skills improve software engineering consistency?',
    concepts: ['agent', 'skill|instruction|workflow|pattern', 'consisten|repeat|context|guardrail|verify'],
    minGroups: 2,
    misconceptions: [],
  },
  {
    id: 'T27_ai_context_engineering', domain: 'AI-Assisted Dev',
    q: 'What is context engineering in AI-assisted software development, and why is prompt management important?',
    concepts: ['context', 'prompt|version|template|constraint', 'relevant|noise|token|hallucinat|reproduc|accuracy'],
    minGroups: 2,
    misconceptions: [],
  },
  {
    id: 'T28_ai_review_validation', domain: 'AI-Assisted Dev',
    q: 'How should teams combine AI-assisted code review with automated validation?',
    concepts: ['review', 'test|lint|ci|static analysis|automated', 'human|bug|edge case|security|verify'],
    minGroups: 3,
    misconceptions: [],
  },
  {
    id: 'T29_ai_risks_human_verification', domain: 'AI-Assisted Dev',
    q: 'What are the main risks of AI-generated code, and why is human verification essential?',
    concepts: ['hallucinat|subtle bug|security|license|over[- ]?confiden|edge case|maintain', 'human|verify|ownership|test|review'],
    minGroups: 2,
    misconceptions: [],
  },
  {
    id: 'T30_ai_security_privacy', domain: 'AI-Assisted Dev',
    q: 'What security and privacy controls are essential when using AI tools in enterprise software development?',
    concepts: ['secret|credential|pii|sensitive|private', 'redaction|local|zero data retention|policy|allowlist|audit|prompt injection'],
    minGroups: 2,
    misconceptions: [],
  },
];

// ============================================================================
// RUNNERS
// ============================================================================

function runPhaseDQuestionDetection() {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  const failures = [];
  for (const item of QUESTION_DETECTION_CASES) {
    const detected = Boolean(extractQuestion(item.text, { requireTerminal: false }));
    if (item.expectedDetect && detected) tp++;
    else if (item.expectedDetect && !detected) { fn++; failures.push({ ...item, actual: false }); }
    else if (!item.expectedDetect && !detected) tn++;
    else { fp++; failures.push({ ...item, actual: true, extracted: extractQuestion(item.text, { requireTerminal: false }) }); }
  }
  const precision = tp + fp ? Number((tp / (tp + fp)).toFixed(4)) : 1;
  const recall = tp + fn ? Number((tp / (tp + fn)).toFixed(4)) : 1;
  const f1 = precision + recall ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : 0;

  // Duplicate card & turn buffer checks
  let dupPassed = 0;
  const dupDetails = [];
  for (const seq of DEDUP_SEQUENCES) {
    const buf = new QuestionTurnBuffer();
    const gate = createQuestionGate();
    const acceptedTurnIds = new Set();
    let cardCount = 0;
    for (const t of seq.turns) {
      const pkt = buf.push(t.text, t.at);
      if (!pkt || pkt.waiting) continue;
      if (gate.accept(pkt.question, t.at)) {
        if (!acceptedTurnIds.has(pkt.id)) {
          acceptedTurnIds.add(pkt.id);
          cardCount++;
        }
      }
    }
    const pass = cardCount === seq.expectAcceptedCount;
    if (pass) dupPassed++;
    dupDetails.push({ id: seq.id, expected: seq.expectAcceptedCount, actual: cardCount, pass });
  }

  return {
    sampleSize: QUESTION_DETECTION_CASES.length,
    tp, fp, tn, fn,
    precision, recall, f1,
    failures,
    dedupSampleSize: DEDUP_SEQUENCES.length,
    dedupPassed: dupPassed,
    duplicateCardRate: Number(((DEDUP_SEQUENCES.length - dupPassed) / DEDUP_SEQUENCES.length).toFixed(4)),
    dedupDetails: dupDetails,
  };
}

function postStreamMeasured(port, body) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let firstVisibleMs = null;
    const events = [];
    let buf = '';
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/answer-stream',
      headers: { 'content-type': 'application/json' },
    }, res => {
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.text && firstVisibleMs === null) firstVisibleMs = Number((performance.now() - started).toFixed(2));
          events.push(ev);
        }
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          events,
          firstVisibleMs,
          totalMs: Number((performance.now() - started).toFixed(2)),
        });
      });
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function runRoutingAndGrounding({ useRealOllama }) {
  let llmCalls = 0;
  const stubProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async generate() {
      llmCalls++;
      return { text: 'Stub local response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop', usage: null, totalMs: 5 };
    },
    async stream(req) {
      llmCalls++;
      const userMsg = req.messages.at(-1)?.content || '';
      const reply = userMsg.includes('existing SQL Server')
        ? 'At Northstar Billing Systems I maintained and extended existing SQL Server production schemas for billing and reconciliation.'
        : userMsg.includes('stored procedures')
        ? 'At Harbor Retail Logistics I tuned T-SQL stored procedures and added non-clustered indexes for nightly shipment reports.'
        : userMsg.includes('Veridian')
        ? 'At Veridian Developer Tools I paired structured context engineering and agent skills with automated validation and human review before merge.'
        : userMsg.includes('Crestline')
        ? 'At Crestline Industrial Controls I incrementally migrated .NET Framework 4.8 Windows Services to .NET 8 BackgroundService workers with idempotent retry handlers.'
        : 'I focus on practical engineering trade-offs aligned with the target role requirements.';
      return (async function* () {
        yield { type: 'text', text: reply };
        yield { type: 'done', finishReason: 'stop', usage: { inputTokens: 120, outputTokens: 25 } };
      })();
    },
  };

  const llmConfig = loadLlmConfig({ INTERVIEWLAB_DATA_MODE: 'generic', LLM_MODE: 'local', LLM_CLOUD_ENABLED: '0' }, { runtimeDataMode: 'generic' });
  const app = createApp(useRealOllama ? { llmConfig, cloudConsent: false } : { llmProvider: stubProvider, llmConfig, cloudConsent: false });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const details = [];
  const preparedLatencies = [];
  const llmFirstLatencies = [];
  const llmTotalLatencies = [];
  let passed = 0;
  let unnecessaryLlm = 0;
  let isolationLeaks = 0;
  let retrievalFailures = 0;

  try {
    for (const sc of ROUTING_AND_GROUNDING_SCENARIOS) {
      const prof = SYNTHETIC_PROFILES[sc.profile];
      const opp = SYNTHETIC_OPPORTUNITIES[sc.opp];
      const staleOpp = sc.stalePlaybookFromOpp ? SYNTHETIC_OPPORTUNITIES[sc.stalePlaybookFromOpp] : null;
      const playbook = [prof.playbook, staleOpp ? staleOpp.playbookAddition : opp.playbookAddition].filter(Boolean).join('\n\n');

      const retrievalIssues = [];
      if (sc.checkRetrieval) {
        const ctx = retrieveContext({ question: sc.question, resume: prof.resume, job: opp.job, playbook });
        const retrievedText = `${ctx.resume}\n\n${ctx.playbook}`;
        for (const pat of sc.retrievalMustInclude || []) {
          if (!pat.test(retrievedText)) retrievalIssues.push(`missing_retrieval:${pat}`);
        }
        for (const pat of sc.retrievalMustNotInclude || []) {
          if (pat.test(retrievedText)) retrievalIssues.push(`contaminated_retrieval:${pat}`);
        }
        if (retrievalIssues.length) retrievalFailures++;
      }

      const callsBefore = llmCalls;
      const res = await postStreamMeasured(port, {
        question: sc.question,
        resume: prof.resume,
        job: opp.job,
        playbook,
        style: 'Natural spoken English, concise.',
        language: 'en',
        mode: 'interview',
        history: sc.history || [],
      });
      const meta = res.events.find(e => e.meta)?.meta || {};
      const text = res.events.filter(e => typeof e.text === 'string').map(e => e.text).join('').trim();
      const usedLlm = meta.source === 'ai' || meta.source === 'prepared+ai';
      if (!usedLlm) preparedLatencies.push(res.firstVisibleMs);
      else { llmFirstLatencies.push(res.firstVisibleMs); llmTotalLatencies.push(res.totalMs); }

      const issues = [...retrievalIssues];
      if (sc.expectDeterministic && usedLlm) {
        issues.push('unnecessary_llm_invocation');
        unnecessaryLlm++;
      }
      if (sc.expectIntent && meta.intent !== sc.expectIntent) issues.push(`intent:${meta.intent}!=${sc.expectIntent}`);
      if (sc.expectNotIntent && meta.intent === sc.expectNotIntent) issues.push(`forbidden_intent:${meta.intent}`);
      if (sc.expectSource && meta.source !== sc.expectSource) issues.push(`source:${meta.source}!=${sc.expectSource}`);
      if (sc.expectNotSource && meta.source === sc.expectNotSource) issues.push(`forbidden_source:${meta.source}`);
      for (const pat of sc.mustMatch || []) {
        if (!pat.test(text)) issues.push(`missing_expected:${pat}`);
      }
      for (const pat of sc.forbid || []) {
        if (pat.test(text)) {
          issues.push(`forbidden_match:${pat}`);
          if (sc.stalePlaybookFromOpp || /isolation/i.test(sc.id)) isolationLeaks++;
        }
      }
      const ok = issues.length === 0;
      if (ok) passed++;
      details.push({
        id: sc.id, ok, source: meta.source, intent: meta.intent, usedLlm,
        firstVisibleMs: res.firstVisibleMs, totalMs: res.totalMs,
        answerPreview: text.slice(0, 180),
        issues,
      });
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }

  return {
    mode: useRealOllama ? 'real_ollama' : 'stub_routing',
    sampleSize: ROUTING_AND_GROUNDING_SCENARIOS.length,
    passed,
    passRate: Number((passed / ROUTING_AND_GROUNDING_SCENARIOS.length).toFixed(4)),
    unnecessaryLlmCount: unnecessaryLlm,
    isolationLeaks,
    retrievalFailures,
    preparedFirstVisibleMs: { p50: percentile(preparedLatencies, 50), p95: percentile(preparedLatencies, 95) },
    llmFirstVisibleMs: { p50: percentile(llmFirstLatencies, 50), p95: percentile(llmFirstLatencies, 95) },
    llmTotalMs: { p50: percentile(llmTotalLatencies, 50), p95: percentile(llmTotalLatencies, 95) },
    details,
  };
}

async function runTechnicalCorpusWithOllama() {
  const llmConfig = loadLlmConfig({ INTERVIEWLAB_DATA_MODE: 'generic', LLM_MODE: 'local', LLM_CLOUD_ENABLED: '0' }, { runtimeDataMode: 'generic' });
  const app = createApp({ llmConfig, cloudConsent: false });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    // Warm-up / cold-start measurement on first item
    const coldRes = await postStreamMeasured(port, {
      question: TECHNICAL_CORPUS[0].q,
      mode: 'interview', language: 'en', resume: '', job: '', playbook: '',
    });
    const coldMeta = coldRes.events.find(e => e.meta)?.meta || {};

    const runs = [];
    const byDomain = {};
    for (const item of TECHNICAL_CORPUS) {
      const res = await postStreamMeasured(port, {
        question: item.q,
        mode: 'interview', language: 'en', resume: '', job: '', playbook: '',
      });
      const meta = res.events.find(e => e.meta)?.meta || {};
      const done = res.events.find(e => e.done) || {};
      const text = res.events.filter(e => typeof e.text === 'string').map(e => e.text).join('').trim();
      const ev = evaluateAnswer(
        { q: item.q, intent: 'concept', concepts: item.concepts, minGroups: item.minGroups, words: [25, 160] },
        text,
        { outcome: meta.source === 'prepared' ? 'prepared' : 'llm', sources: '' }
      );
      const misconceptionHits = item.misconceptions.filter(re => re.test(text)).map(re => String(re));
      const techAccurate = ev.dimensions.technicalCorrectness.pass && misconceptionHits.length === 0;
      const r = readability(text);
      byDomain[item.domain] ??= { total: 0, accurate: 0, misconceptions: 0 };
      byDomain[item.domain].total++;
      if (techAccurate) byDomain[item.domain].accurate++;
      if (misconceptionHits.length) byDomain[item.domain].misconceptions++;
      runs.push({
        id: item.id, domain: item.domain,
        source: meta.source, provider: meta.provider || null, model: meta.model || null,
        firstVisibleMs: res.firstVisibleMs, totalMs: res.totalMs,
        words: ev.words, avgSentence: r.avgSentence,
        techAccurate, techScore: ev.dimensions.technicalCorrectness.score,
        misconceptionHits,
        factualSafety: ev.dimensions.factualSafety.pass,
        naturalSpoken: ev.dimensions.naturalSpokenEnglish.pass,
        instructionAdherence: ev.dimensions.instructionAdherence.pass,
        guarded: Boolean(done.guarded),
        answer: text,
      });
    }

    return {
      sampleSize: runs.length,
      coldStart: { questionId: TECHNICAL_CORPUS[0].id, firstVisibleMs: coldRes.firstVisibleMs, totalMs: coldRes.totalMs, provider: coldMeta.provider },
      warmFirstVisibleMs: { p50: percentile(runs.map(r => r.firstVisibleMs), 50), p95: percentile(runs.map(r => r.firstVisibleMs), 95), max: Math.max(...runs.map(r => r.firstVisibleMs || 0)) },
      warmTotalMs: { p50: percentile(runs.map(r => r.totalMs), 50), p95: percentile(runs.map(r => r.totalMs), 95), max: Math.max(...runs.map(r => r.totalMs || 0)) },
      technicalAccuracyRate: Number((runs.filter(r => r.techAccurate).length / runs.length).toFixed(4)),
      misconceptionCount: runs.reduce((n, r) => n + r.misconceptionHits.length, 0),
      factualSafetyRate: Number((runs.filter(r => r.factualSafety).length / runs.length).toFixed(4)),
      naturalSpokenRate: Number((runs.filter(r => r.naturalSpoken).length / runs.length).toFixed(4)),
      instructionAdherenceRate: Number((runs.filter(r => r.instructionAdherence).length / runs.length).toFixed(4)),
      meanWords: mean(runs.map(r => r.words)),
      byDomain,
      runs,
    };
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
}

function synthesizeWav16kMono(text, wavPath, { rate = 0, addNoise = false } = {}) {
  const safeText = String(text).replace(/'/g, "''");
  const ps = [
    'Add-Type -AssemblyName System.Speech;',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
    '$voices = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq "en-US" };',
    'if ($voices) { $s.SelectVoice($voices[0].VoiceInfo.Name) };',
    `$s.Rate = ${rate};`,
    '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono);',
    `$s.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}', $fmt);`,
    `$s.Speak('${safeText}');`,
    '$s.Dispose();',
  ].join(' ');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 20_000 });
  const raw = fs.readFileSync(wavPath);
  const dataOffset = raw.indexOf(Buffer.from('data')) + 8;
  let pcm = Buffer.from(raw.subarray(dataOffset));
  if (addNoise) {
    const out = Buffer.alloc(pcm.length);
    let seed = 1337;
    for (let i = 0; i + 1 < pcm.length; i += 2) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = ((seed / 0xffffffff) * 2 - 1) * 450; // light background noise (~ -37 dBFS)
      const val = Math.max(-32768, Math.min(32767, pcm.readInt16LE(i) + Math.round(noise)));
      out.writeInt16LE(val, i);
    }
    pcm = out;
    const noisyWav = Buffer.concat([raw.subarray(0, dataOffset), pcm]);
    fs.writeFileSync(wavPath, noisyWav);
  }
  return pcm;
}

async function runRealAsrBenchmark() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'interviewlab-asr-eval-'));
  const clips = [
    { id: 'ASR01_short', text: 'What is dependency injection?', rate: 0, noise: false },
    { id: 'ASR02_behavioral', text: 'Tell me about a time you handled a tight deadline in production.', rate: 0, noise: false },
    { id: 'ASR03_fast_rate', text: 'Explain the difference between clustered and non-clustered indexes in SQL Server.', rate: 2, noise: false },
    { id: 'ASR04_background_noise', text: 'How do you handle errors in RxJS observables in Angular?', rate: 0, noise: true },
    { id: 'ASR05_compound', text: 'Tell me about yourself and why you are interested in this role.', rate: 0, noise: false },
  ];

  const moonshine = new StreamingTranscriber({
    env: { ...process.env, STREAMING_CAPTIONS: '1', STREAMING_ASR_ENGINE: 'moonshine-small' },
  });
  const whisper = new LocalTranscriber();

  const moonshineRuns = [];
  const whisperRuns = [];
  try {
    const msWarmStarted = performance.now();
    await moonshine.warmup();
    const moonshineLoadMs = Number((performance.now() - msWarmStarted).toFixed(1));

    const whWarmStarted = performance.now();
    await whisper.warmup();
    const whisperLoadMs = Number((performance.now() - whWarmStarted).toFixed(1));

    const silenceFrame = Buffer.alloc(3200); // 100ms silence @ 16kHz mono PCM16

    for (const clip of clips) {
      const wavPath = path.join(tmpDir, `${clip.id}.wav`);
      const pcm = synthesizeWav16kMono(clip.text, wavPath, { rate: clip.rate, addNoise: clip.noise });
      const audioMs = Math.round((pcm.length / 32));

      // --- Moonshine Small Streaming ---
      const partials = [];
      const finals = [];
      let speechStartWall = null;
      let speechEndWall = null;
      let firstPartialMs = null;
      let finalAfterSpeechEndMs = null;

      let resolveEnded;
      const endedPromise = new Promise(r => { resolveEnded = r; });
      const beginRes = await moonshine.beginStream(clip.id, {
        language: 'en',
        onEvent: ev => {
          const now = performance.now();
          if (ev.type === 'partial') {
            if (firstPartialMs === null && speechStartWall !== null) firstPartialMs = Number((now - speechStartWall).toFixed(1));
            partials.push(ev.text);
          } else if (ev.type === 'final') {
            finals.push(ev.text);
            if (speechEndWall !== null) finalAfterSpeechEndMs = Number((now - speechEndWall).toFixed(1));
          } else if (ev.type === 'ended') {
            resolveEnded();
          }
        },
      });
      if (beginRes.ok) {
        speechStartWall = performance.now();
        for (let off = 0; off < pcm.length; off += 3200) {
          const slice = pcm.subarray(off, Math.min(pcm.length, off + 3200));
          const frame = slice.length === 3200 ? slice : Buffer.concat([slice, Buffer.alloc(3200 - slice.length)]);
          moonshine.sendAudio(beginRes.streamId, frame);
          await new Promise(r => setTimeout(r, 100));
        }
        speechEndWall = performance.now();
        for (let i = 0; i < 12; i++) {
          moonshine.sendAudio(beginRes.streamId, silenceFrame);
          await new Promise(r => setTimeout(r, 100));
          if (finals.length) break;
        }
        moonshine.endStream(beginRes.streamId);
        await endedPromise;
        if (finals.length && finalAfterSpeechEndMs === null && speechEndWall !== null) {
          finalAfterSpeechEndMs = Number((performance.now() - speechEndWall).toFixed(1));
        }
      }
      const msTranscript = finals.join(' ').trim();
      moonshineRuns.push({
        id: clip.id, audioMs, partialsCount: partials.length, finalsCount: finals.length,
        firstPartialMs, finalAfterSpeechEndMs,
        transcript: msTranscript,
        questionDetected: Boolean(extractQuestion(msTranscript, { requireTerminal: false })),
      });

      // --- Whisper Local Fallback ---
      const wavBuf = Buffer.from(encodeWavPcm16(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2)));
      const whStart = performance.now();
      const whRes = await whisper.transcribe(wavBuf, 'en', '', { mode: 'interview' });
      const whTotalMs = Number((performance.now() - whStart).toFixed(1));
      whisperRuns.push({
        id: clip.id, audioMs, totalMs: whTotalMs,
        decodeMs: whRes.decodeMs, inferMs: whRes.inferMs,
        transcript: whRes.text,
        questionDetected: Boolean(extractQuestion(whRes.text, { requireTerminal: false })),
      });
    }

    return {
      available: true,
      moonshineLoadMs,
      whisperLoadMs,
      moonshineSummary: {
        sampleSize: moonshineRuns.length,
        firstPartialMs: { p50: percentile(moonshineRuns.map(r => r.firstPartialMs), 50), p95: percentile(moonshineRuns.map(r => r.firstPartialMs), 95) },
        finalAfterSpeechEndMs: { p50: percentile(moonshineRuns.map(r => r.finalAfterSpeechEndMs), 50), p95: percentile(moonshineRuns.map(r => r.finalAfterSpeechEndMs), 95) },
        lostUtterances: moonshineRuns.filter(r => !r.transcript).length,
        questionDetectedCount: moonshineRuns.filter(r => r.questionDetected).length,
      },
      whisperSummary: {
        sampleSize: whisperRuns.length,
        totalMs: { p50: percentile(whisperRuns.map(r => r.totalMs), 50), p95: percentile(whisperRuns.map(r => r.totalMs), 95) },
        lostUtterances: whisperRuns.filter(r => !r.transcript).length,
        questionDetectedCount: whisperRuns.filter(r => r.questionDetected).length,
      },
      moonshineRuns,
      whisperRuns,
    };
  } finally {
    moonshine.close({ force: true });
    whisper.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// MAIN
// ============================================================================

const report = {
  executedAt: new Date().toISOString(),
  nodeVersion: process.version,
  platform: process.platform,
  dataMode: 'generic',
  llmMode: 'local',
  questionDetection: runPhaseDQuestionDetection(),
  routingAndGroundingStub: await runRoutingAndGrounding({ useRealOllama: false }),
  routingAndGroundingOllama: withOllama ? await runRoutingAndGrounding({ useRealOllama: true }) : null,
  technicalCorpusOllama: withOllama ? await runTechnicalCorpusWithOllama() : null,
  realAsr: withAsr ? await runRealAsrBenchmark() : null,
};

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

console.log('=== PR #28 EVALUATION SUMMARY ===');
console.log('Question Detection:', JSON.stringify({
  sampleSize: report.questionDetection.sampleSize,
  tp: report.questionDetection.tp, fp: report.questionDetection.fp,
  tn: report.questionDetection.tn, fn: report.questionDetection.fn,
  precision: report.questionDetection.precision, recall: report.questionDetection.recall, f1: report.questionDetection.f1,
  dedupPassed: `${report.questionDetection.dedupPassed}/${report.questionDetection.dedupSampleSize}`,
}, null, 2));
console.log('Routing & Grounding (stub):', JSON.stringify({
  passed: `${report.routingAndGroundingStub.passed}/${report.routingAndGroundingStub.sampleSize}`,
  unnecessaryLlm: report.routingAndGroundingStub.unnecessaryLlmCount,
  isolationLeaks: report.routingAndGroundingStub.isolationLeaks,
  retrievalFailures: report.routingAndGroundingStub.retrievalFailures,
  preparedFirstVisibleMs: report.routingAndGroundingStub.preparedFirstVisibleMs,
}, null, 2));
if (report.routingAndGroundingOllama) {
  console.log('Routing & Grounding (Ollama):', JSON.stringify({
    passed: `${report.routingAndGroundingOllama.passed}/${report.routingAndGroundingOllama.sampleSize}`,
    unnecessaryLlm: report.routingAndGroundingOllama.unnecessaryLlmCount,
    isolationLeaks: report.routingAndGroundingOllama.isolationLeaks,
    retrievalFailures: report.routingAndGroundingOllama.retrievalFailures,
    preparedFirstVisibleMs: report.routingAndGroundingOllama.preparedFirstVisibleMs,
    llmFirstVisibleMs: report.routingAndGroundingOllama.llmFirstVisibleMs,
    llmTotalMs: report.routingAndGroundingOllama.llmTotalMs,
  }, null, 2));
}
if (report.technicalCorpusOllama) {
  console.log('Technical Corpus 30Q (Ollama):', JSON.stringify({
    coldStart: report.technicalCorpusOllama.coldStart,
    warmFirstVisibleMs: report.technicalCorpusOllama.warmFirstVisibleMs,
    warmTotalMs: report.technicalCorpusOllama.warmTotalMs,
    technicalAccuracyRate: report.technicalCorpusOllama.technicalAccuracyRate,
    misconceptionCount: report.technicalCorpusOllama.misconceptionCount,
    factualSafetyRate: report.technicalCorpusOllama.factualSafetyRate,
    naturalSpokenRate: report.technicalCorpusOllama.naturalSpokenRate,
    instructionAdherenceRate: report.technicalCorpusOllama.instructionAdherenceRate,
    meanWords: report.technicalCorpusOllama.meanWords,
    byDomain: report.technicalCorpusOllama.byDomain,
  }, null, 2));
}
if (report.realAsr) {
  console.log('Real Local ASR (Moonshine + Whisper):', JSON.stringify({
    moonshineLoadMs: report.realAsr.moonshineLoadMs,
    whisperLoadMs: report.realAsr.whisperLoadMs,
    moonshineSummary: report.realAsr.moonshineSummary,
    whisperSummary: report.realAsr.whisperSummary,
  }, null, 2));
}
