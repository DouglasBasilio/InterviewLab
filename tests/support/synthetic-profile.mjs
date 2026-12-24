// Entirely fictional candidate material. It describes no real person, employer or career.
export const RESUME = `Fictional Example Candidate - Senior Software Engineer (fictional)
Acme Fictional Corp - Senior Engineer (2021-2024)
- Built an invoicing API in C# and SQL Server used by 12 internal teams.
- Added automated tests with xUnit and a CI pipeline in Azure DevOps.
- Mentored two junior engineers.
Beta Example Ltd - Engineer (2018-2021)
- Maintained a customer portal in Angular and TypeScript.
- Migrated reports from stored procedures to a reporting service.
Skills: C#, .NET, SQL Server, Azure DevOps, Angular, TypeScript, xUnit.`;

// The job text names requirements the candidate does NOT claim (Kubernetes, Terraform, 10+ years, a certification).
export const JOB = `Example Company is hiring a Senior Backend Engineer. Responsibilities: design and build APIs in C#/.NET, improve reliability,
mentor engineers. Requirements: 10+ years of experience, Kubernetes, Terraform, an AWS Solutions Architect certification, payments domain knowledge.`;

// Headings are deliberately NOT the ones the generic reply looks for ("Outage story", "Migration notes").
export const PLAYBOOK = `Professional introduction: I am a senior engineer building C# APIs and Angular front ends.

Outage story: Situation: a nightly job locked a table and slowed the invoicing API. Task: restore service. Action: I found the blocking query, moved it off-peak and added an index. Result: latency returned to normal and I added an alert.

Migration notes: I moved customer reports from stored procedures to a reporting service and wrote the cut-over checklist.`;

export const STYLE = 'Natural spoken English, concise. Never invent my experience.';

export const BASE = { resume: RESUME, job: JOB, playbook: PLAYBOOK, style: STYLE, language: 'en', mode: 'interview', history: [] };
