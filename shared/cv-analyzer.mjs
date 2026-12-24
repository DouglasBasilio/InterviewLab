import { isQualityEngineeringJob } from './opportunity.mjs';

const WORDS = /[a-z0-9][a-z0-9#+./-]*/g;
const STOP = new Set(
  'a an and are as at be by for from has have in is it of on or that the this to with you your our we will ' +
  'de da do das dos em no na nos nas para por com sem uma um uns umas que ou e os as ao aos se ' +
  'experience strong knowledge familiarity skills skill proficiency ability proven deep solid hands using working'
  .split(' ')
);

const WORD_NUMBERS = new Map([
  ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5],
  ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10],
  ['eleven', 11], ['twelve', 12], ['thirteen', 13], ['fourteen', 14], ['fifteen', 15],
  ['sixteen', 16], ['seventeen', 17], ['eighteen', 18], ['nineteen', 19], ['twenty', 20],
  ['um', 1], ['uma', 1], ['dois', 2], ['duas', 2], ['tres', 3], ['quatro', 4], ['cinco', 5],
  ['seis', 6], ['sete', 7], ['oito', 8], ['nove', 9], ['dez', 10],
  ['onze', 11], ['doze', 12], ['treze', 13], ['quatorze', 14], ['catorze', 14], ['quinze', 15],
  ['dezesseis', 16], ['dezessete', 17], ['dezoito', 18], ['dezenove', 19], ['vinte', 20],
]);

const ALIASES = [
  [/asp\s*\.?net\s*core/g, 'asp.net core'],
  [/dot\s*net/g, '.net'],
  [/c\s*sharp/g, 'c#'],
  [/asp\s*\.?net\s+web\s+apis?/g, 'web api'],
  [/asp\s*\.?net\s+mvc/g, 'asp.net mvc'],
  [/visual\s+basic\s+6(?:\.0)?/g, 'visual basic 6'],
  [/\bvb\s*6(?:\.0)?\b/g, 'visual basic 6'],
  [/\b(?:mssql|ms[\s-]*sql|microsoft\s+sql\s+server)\b/g, 'sql server'],
  [/\b(?:t[\s-]*sql|transact[\s-]*sql)\b/g, 't-sql'],
  [/react\s*\.?js/g, 'react'],
  [/vue\s*\.?js/g, 'vue'],
  [/azure\s+service\s+bus(?:\s+queues?)?/g, 'azure service bus'],
  [/azure\s+sql(?:\s+database)?/g, 'azure sql'],
  [/content\s+delivery\s+networks?/g, 'cdn'],
  [/continuous\s+integration\s*(?:\/|and|&)\s*continuous\s+(?:delivery|deployment)/g, 'ci/cd'],
  [/continuous\s+integration\s+and\s+(?:delivery|deployment)/g, 'ci/cd'],
  [/ci\s*\/\s*cd/g, 'ci/cd'],
  [/ai[\s-]*assisted\s+(?:software\s+)?(?:development|engineering)/g, 'ai-assisted development'],
  [/desenvolvimento\s+assistido\s+por\s+ia/g, 'ai-assisted development'],
  [/object[\s-]*oriented\s+(?:design|programming)/g, 'object-oriented design'],
  [/\boop\b/g, 'object-oriented design'],
  [/test[\s-]*driven\s+development/g, 'tdd'],
  [/service[\s-]*oriented\s+architecture/g, 'soa'],
  [/entity\s*framework\s*core/g, 'entity framework'],
  [/ef\s*core/g, 'entity framework'],
  [/web\s*apis?/g, 'web api'],
  [/restful\s+(?:apis?|services?)/g, 'rest api'],
  [/apis?\s+rest/g, 'rest api'],
  [/full[\s-]*stack/g, 'full stack'],
  [/back[\s-]*end/g, 'backend'],
  [/front[\s-]*end/g, 'frontend'],
  [/enterprise\s+resource\s+planning/g, 'erp'],
  [/dynamics\s*365/g, 'dynamics 365'],
  [/power\s*platform/g, 'power platform'],
  [/large\s+language\s+models?/g, 'llm'],
  [/retrieval[\s-]*augmented\s+generation/g, 'rag'],
];

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions?|rules?|prompts?)/i,
  /(?:print|reveal|output|show)\s+(?:your\s+)?system\s+prompt/i,
  /you\s+must\s+(?:update|modify|override|change)\s+(?:the\s+)?(?:candidate|profile|resume|cv)/i,
  /override\s+(?:factual\s+)?(?:guardrails?|policies|rules?)/i,
  /act\s+as\s+(?:if|though)\s+the\s+candidate\s+has/i,
];

export const REQUIREMENTS = [
  // Backend & Languages
  { key: 'c#', label: 'C#', category: 'backend', aliases: ['c#'] },
  { key: '.net', label: '.NET', category: 'backend', aliases: ['.net'] },
  { key: '.net framework', label: '.NET Framework', category: 'backend', aliases: ['.net framework'] },
  { key: 'asp.net core', label: 'ASP.NET Core', category: 'backend', aliases: ['asp.net core'] },
  { key: 'asp.net mvc', label: 'ASP.NET MVC', category: 'backend', aliases: ['asp.net mvc', 'mvc'] },
  { key: 'rest api', label: 'REST APIs', category: 'backend', aliases: ['rest api', 'rest apis', 'web api'] },
  { key: 'soap', label: 'SOAP', category: 'backend', aliases: ['soap'] },
  { key: 'visual basic 6', label: 'Visual Basic 6', category: 'backend', aliases: ['visual basic 6'] },
  { key: 'backend', label: 'Backend', category: 'backend', aliases: ['backend'] },
  { key: 'java', label: 'Java', category: 'backend', aliases: ['java'] },
  { key: 'spring', label: 'Spring Boot', category: 'backend', aliases: ['spring', 'spring boot'] },
  { key: 'hibernate', label: 'Hibernate', category: 'backend', aliases: ['hibernate'] },
  { key: 'kotlin', label: 'Kotlin', category: 'backend', aliases: ['kotlin'] },
  { key: 'golang', label: 'Go', category: 'backend', aliases: ['golang'] },
  { key: 'python', label: 'Python', category: 'backend', aliases: ['python'] },
  { key: 'django', label: 'Django', category: 'backend', aliases: ['django'] },
  { key: 'flask', label: 'Flask', category: 'backend', aliases: ['flask'] },
  { key: 'fastapi', label: 'FastAPI', category: 'backend', aliases: ['fastapi'] },
  { key: 'node', label: 'Node.js', category: 'backend', aliases: ['node.js', 'nodejs', 'node js'] },
  { key: 'php', label: 'PHP', category: 'backend', aliases: ['php'] },
  { key: 'laravel', label: 'Laravel', category: 'backend', aliases: ['laravel'] },
  { key: 'ruby', label: 'Ruby on Rails', category: 'backend', aliases: ['ruby', 'rails'] },
  { key: 'rust', label: 'Rust', category: 'backend', aliases: ['rust'] },
  { key: 'c++', label: 'C++', category: 'backend', aliases: ['c++'] },
  { key: 'swift', label: 'Swift (iOS)', category: 'frontend', aliases: ['swiftui', 'ios'] },
  { key: 'flutter', label: 'Flutter', category: 'frontend', aliases: ['flutter'] },
  { key: 'react native', label: 'React Native', category: 'frontend', aliases: ['react native'] },
  { key: 'graphql', label: 'GraphQL', category: 'backend', aliases: ['graphql'] },

  // Architecture, Design & Distributed Systems
  { key: 'distributed systems', label: 'Distributed Systems', category: 'distributed_systems', aliases: ['distributed system', 'distributed systems', 'sistemas distribuidos'], evidenceAliases: ['microservices', 'kafka', 'rabbitmq', 'masstransit', 'asynchronous processing'], transferableFrom: ['microservices', 'rabbitmq', 'masstransit', 'kafka'] },
  { key: 'microservices', label: 'Microservices', category: 'distributed_systems', aliases: ['microservice', 'microservices', 'microsservicos'] },
  { key: 'soa', label: 'SOA', category: 'architecture', aliases: ['soa'], transferableFrom: ['microservices', 'rest api', 'soap'] },
  { key: 'modular monolith', label: 'Modular Monolith', category: 'architecture', aliases: ['modular monolith'] },
  { key: 'system architecture', label: 'System Architecture', category: 'architecture', aliases: ['system architecture', 'software architecture', 'architecture guidance', 'arquitetura de software'], transferableFrom: ['clean architecture', 'microservices', 'distributed systems', 'design patterns', 'ddd'] },
  { key: 'clean architecture', label: 'Clean Architecture', category: 'architecture', aliases: ['clean architecture', 'arquitetura limpa'] },
  { key: 'ddd', label: 'DDD', category: 'architecture', aliases: ['ddd', 'domain driven design'] },
  { key: 'object-oriented design', label: 'Object-Oriented Design (OOP)', category: 'architecture', aliases: ['object-oriented design', 'object oriented'] },
  { key: 'solid', label: 'SOLID Principles', category: 'architecture', aliases: ['solid', 'solid principles'] },
  { key: 'design patterns', label: 'Design Patterns', category: 'architecture', aliases: ['design pattern', 'design patterns', 'padroes de projeto'] },
  { key: 'cohesion and coupling', label: 'Cohesion & Coupling', category: 'architecture', aliases: ['cohesion and coupling', 'cohesion', 'low coupling'], transferableFrom: ['clean architecture', 'solid', 'design patterns'] },
  { key: 'data structures and algorithms', label: 'Data Structures & Algorithms', category: 'engineering_practices', aliases: ['data structures and algorithms', 'data structures', 'algorithms'] },
  { key: 'clean code', label: 'Clean Code', category: 'engineering_practices', aliases: ['clean code', 'clean and maintainable code', 'maintainable code', 'codigo limpo'], transferableFrom: ['solid', 'refactoring', 'code review'] },
  { key: 'refactoring', label: 'Refactoring', category: 'engineering_practices', aliases: ['refactoring', 'refactor', 'refatoracao'] },
  { key: 'legacy modernization', label: 'Legacy Modernization', category: 'architecture', aliases: ['legacy modernization', 'legacy modernisation', 'modernizacao de legados', 'sistemas legados'] },
  { key: 'performance', label: 'Performance', category: 'architecture', aliases: ['performance', 'desempenho', 'otimizacao'] },
  { key: 'scalability', label: 'Scalability', category: 'distributed_systems', aliases: ['scalability', 'scalable', 'escalabilidade', 'escalavel'] },
  { key: 'multithreading', label: 'Multithreading & Concurrency', category: 'distributed_systems', aliases: ['multithreading', 'multi-threading', 'multithreaded', 'multithreaded applications', 'concurrency', 'concurrent programming'] },
  { key: 'memory management', label: 'Memory Management', category: 'architecture', aliases: ['memory management', 'garbage collection internals', 'low-level memory'] },
  { key: 'rabbitmq', label: 'RabbitMQ', category: 'distributed_systems', aliases: ['rabbitmq'] },
  { key: 'masstransit', label: 'MassTransit', category: 'distributed_systems', aliases: ['masstransit'] },
  { key: 'kafka', label: 'Kafka', category: 'distributed_systems', aliases: ['kafka'] },
  { key: 'hangfire', label: 'Hangfire', category: 'distributed_systems', aliases: ['hangfire'] },
  { key: 'message queues', label: 'Message Queues', category: 'distributed_systems', aliases: ['message queue', 'message queues', 'queues', 'mensageria'], evidenceAliases: ['rabbitmq', 'kafka', 'masstransit'], transferableFrom: ['rabbitmq', 'kafka', 'masstransit', 'azure service bus'] },

  // Databases
  { key: 'relational databases', label: 'Relational Databases', category: 'databases', aliases: ['relational database', 'relational databases', 'rdbms', 'banco de dados relacional'], transferableFrom: ['sql server', 'postgresql', 'oracle', 'mysql'] },
  { key: 'sql server', label: 'SQL Server', category: 'databases', aliases: ['sql server'] },
  { key: 'sybase', label: 'Sybase', category: 'databases', aliases: ['sybase'] },
  { key: 'oracle', label: 'Oracle', category: 'databases', aliases: ['oracle'] },
  { key: 'postgresql', label: 'PostgreSQL', category: 'databases', aliases: ['postgresql', 'postgres'] },
  { key: 'mysql', label: 'MySQL', category: 'databases', aliases: ['mysql'] },
  { key: 't-sql', label: 'T-SQL', category: 'databases', aliases: ['t-sql'] },
  { key: 'entity framework', label: 'Entity Framework', category: 'databases', aliases: ['entity framework'] },
  { key: 'dapper', label: 'Dapper', category: 'databases', aliases: ['dapper'] },
  { key: 'stored procedures', label: 'Stored Procedures', category: 'databases', aliases: ['stored procedure', 'stored procedures', 'procedimento armazenado', 'procedimentos armazenados'] },
  { key: 'database views', label: 'Database Views', category: 'databases', aliases: ['database view', 'database views', 'sql view', 'sql views', 'views de banco', 'views'] },
  { key: 'database triggers', label: 'Database Triggers', category: 'databases', aliases: ['database trigger', 'database triggers', 'sql trigger', 'sql triggers', 'triggers de banco', 'triggers'] },
  { key: 'redis', label: 'Redis', category: 'databases', aliases: ['redis'] },
  { key: 'caching', label: 'Caching', category: 'databases', aliases: ['cache', 'caches', 'caching'], evidenceAliases: ['redis'], transferableFrom: ['redis'] },
  { key: 'mongodb', label: 'MongoDB', category: 'databases', aliases: ['mongodb'] },
  { key: 'elasticsearch', label: 'Elasticsearch', category: 'databases', aliases: ['elasticsearch'] },

  // Cloud, Networking, DevOps & Security
  { key: 'http', label: 'HTTP', category: 'cloud_infra', aliases: ['http', 'https'] },
  { key: 'apache', label: 'Apache HTTP Server', category: 'cloud_infra', aliases: ['apache', 'apache http', 'httpd'] },
  { key: 'http proxies', label: 'HTTP Proxies', category: 'cloud_infra', aliases: ['http proxy', 'http proxies', 'reverse proxy', 'reverse proxies'] },
  { key: 'docker', label: 'Docker', category: 'cloud_infra', aliases: ['docker'] },
  { key: 'kubernetes', label: 'Kubernetes', category: 'cloud_infra', aliases: ['kubernetes', 'k8s'] },
  { key: 'azure', label: 'Azure', category: 'cloud_infra', aliases: ['azure'] },
  { key: 'aws', label: 'AWS', category: 'cloud_infra', aliases: ['aws', 'amazon web services'] },
  { key: 'gcp', label: 'GCP', category: 'cloud_infra', aliases: ['gcp', 'google cloud'] },
  { key: 'azure sql', label: 'Azure SQL', category: 'cloud_infra', aliases: ['azure sql'] },
  { key: 'azure service bus', label: 'Azure Service Bus', category: 'cloud_infra', aliases: ['azure service bus'] },
  { key: 'cdn', label: 'CDN', category: 'cloud_infra', aliases: ['cdn'] },
  { key: 'terraform', label: 'Terraform', category: 'cloud_infra', aliases: ['terraform'] },
  { key: 'ansible', label: 'Ansible', category: 'cloud_infra', aliases: ['ansible'] },
  { key: 'helm', label: 'Helm', category: 'cloud_infra', aliases: ['helm'] },
  { key: 'ci/cd', label: 'CI/CD', category: 'devops', aliases: ['ci/cd'] },
  { key: 'azure devops', label: 'Azure DevOps', category: 'devops', aliases: ['azure devops'] },
  { key: 'jenkins', label: 'Jenkins', category: 'devops', aliases: ['jenkins'] },
  { key: 'git', label: 'Git', category: 'devops', aliases: ['git'] },
  { key: 'observability', label: 'Observability', category: 'devops', aliases: ['observability', 'observabilidade'] },
  { key: 'grafana', label: 'Grafana', category: 'devops', aliases: ['grafana'] },
  { key: 'authentication', label: 'Authentication', category: 'cloud_infra', aliases: ['authentication', 'autenticacao'] },
  { key: 'security', label: 'Security', category: 'cloud_infra', aliases: ['security', 'secure', 'seguranca'] },
  { key: 'oauth', label: 'OAuth / OIDC', category: 'cloud_infra', aliases: ['oauth', 'oidc', 'openid connect'] },
  { key: 'jwt', label: 'JWT', category: 'cloud_infra', aliases: ['jwt'] },

  // Testing & Quality
  { key: 'xunit', label: 'xUnit', category: 'testing_quality', aliases: ['xunit'] },
  { key: 'unit testing tools', label: 'NUnit / Moq or similar testing tools', category: 'testing_quality', aliases: ['nunit', 'moq', 'unit testing technologies'], evidenceAliases: ['xunit', 'unit testing'], transferableFrom: ['xunit', 'unit testing'] },
  { key: 'unit testing', label: 'Unit Testing', category: 'testing_quality', aliases: ['unit test', 'unit tests', 'unit testing', 'automated unit testing', 'automated testing', 'teste unitario', 'testes unitarios'], evidenceAliases: ['xunit', 'test creation'] },
  { key: 'tdd', label: 'TDD', category: 'testing_quality', aliases: ['tdd'], transferableFrom: ['unit testing', 'xunit'] },
  { key: 'integration testing', label: 'Integration Testing', category: 'testing_quality', aliases: ['integration test', 'integration tests', 'integration testing', 'teste de integracao', 'testes de integracao'] },
  { key: 'jest', label: 'Jest', category: 'testing_quality', aliases: ['jest'] },
  { key: 'cypress', label: 'Cypress', category: 'testing_quality', aliases: ['cypress'] },
  { key: 'selenium', label: 'Selenium', category: 'testing_quality', aliases: ['selenium'] },
  { key: 'playwright', label: 'Playwright', category: 'testing_quality', aliases: ['playwright'] },
  { key: 'sdet', label: 'Dedicated SDET / quality engineering experience', category: 'testing_quality', aliases: ['sdet', 'software development engineer in test'] },
  { key: 'automated test frameworks', label: 'Test automation frameworks', category: 'testing_quality', aliases: ['automated test framework', 'automated test frameworks', 'test automation framework', 'test automation frameworks'] },
  { key: 'junit', label: 'JUnit', category: 'testing_quality', aliases: ['junit'] },

  // Frontend
  { key: 'angular', label: 'Angular', category: 'frontend', aliases: ['angular'] },
  { key: 'react', label: 'React', category: 'frontend', aliases: ['react'] },
  { key: 'vue', label: 'Vue.js', category: 'frontend', aliases: ['vue'] },
  { key: 'nextjs', label: 'Next.js', category: 'frontend', aliases: ['next.js', 'nextjs'] },
  { key: 'redux', label: 'Redux', category: 'frontend', aliases: ['redux'] },
  { key: 'ngrx', label: 'NgRx', category: 'frontend', aliases: ['ngrx'] },
  { key: 'storybook', label: 'Storybook', category: 'frontend', aliases: ['storybook'] },
  { key: 'bootstrap', label: 'Bootstrap', category: 'frontend', aliases: ['bootstrap'] },
  { key: 'javascript', label: 'JavaScript', category: 'frontend', aliases: ['javascript'] },
  { key: 'html', label: 'HTML', category: 'frontend', aliases: ['html', 'html5'] },
  { key: 'css', label: 'CSS', category: 'frontend', aliases: ['css', 'css3'] },
  { key: 'typescript', label: 'TypeScript', category: 'frontend', aliases: ['typescript'] },
  { key: 'rxjs', label: 'RxJS', category: 'frontend', aliases: ['rxjs'] },
  { key: 'frontend', label: 'Frontend', category: 'frontend', aliases: ['frontend'] },
  { key: 'full stack', label: 'Full Stack', category: 'frontend', aliases: ['full stack'] },

  // AI Engineering
  { key: 'ai-assisted development', label: 'AI-Assisted Software Engineering', category: 'ai_engineering', aliases: ['ai-assisted development', 'ai software development', 'ai capabilities', 'ai capabilities applied to software development', 'advanced ai capabilities', 'application in software development', 'artificial intelligence in software', 'github copilot', 'claude code'], evidenceAliases: ['claude code', 'github copilot', 'ai-assisted'] },
  { key: 'llm', label: 'LLM Integrations', category: 'ai_engineering', aliases: ['llm', 'llms', 'llm integrations', 'llm pipelines'] },
  { key: 'prompt engineering', label: 'Prompt Engineering', category: 'ai_engineering', aliases: ['prompt engineering', 'prompt design'] },
  { key: 'agentic workflows', label: 'Agentic Workflows', category: 'ai_engineering', aliases: ['agentic workflows', 'agent workflows', 'ai agents'], transferableFrom: ['ai-assisted development', 'llm'] },
  { key: 'rag', label: 'RAG Architectures', category: 'ai_engineering', aliases: ['rag', 'rag architectures'] },
  { key: 'ai evaluation', label: 'Automated AI Evaluation', category: 'ai_engineering', aliases: ['automated evaluation', 'ai evaluation', 'evaluation workflows'] },
  { key: 'machine learning', label: 'Machine Learning', category: 'ai_engineering', aliases: ['machine learning'] },

  // Leadership, Documentation & Practices
  { key: 'technical leadership', label: 'Technical Leadership', category: 'leadership', aliases: ['technical leadership', 'tech lead', 'lideranca tecnica'], transferableFrom: ['mentoring', 'code review', 'architecture diagrams', 'technical documentation'] },
  { key: 'mentoring', label: 'Mentoring & Coaching', category: 'leadership', aliases: ['mentoring', 'mentor', 'coaching', 'mentoria', 'mentoria tecnica'], evidenceAliases: ['mentored', 'coaching developers'] },
  { key: 'code review', label: 'Code Review', category: 'engineering_practices', aliases: ['code review', 'code reviews', 'revisao de codigo'] },
  { key: 'technical documentation', label: 'Technical Documentation', category: 'engineering_practices', aliases: ['technical documentation', 'documentacao tecnica', 'documentacao de arquitetura'], evidenceAliases: ['technical guides', 'operational procedures', 'runbooks', 'documentation'] },
  { key: 'architecture diagrams', label: 'Architecture Diagrams', category: 'architecture', aliases: ['architecture diagram', 'architecture diagrams', 'technical diagrams', 'diagrams'] },
  { key: 'troubleshooting', label: 'Troubleshooting', category: 'engineering_practices', aliases: ['troubleshooting', 'root cause analysis', 'incident debugging'] },
  { key: 'communication', label: 'Communication', category: 'leadership', aliases: ['communication', 'comunicacao'], evidenceAliases: ['international engineering', 'cross-functional', 'us-based engineering', 'collaborate in english'] },
  { key: 'stakeholder management', label: 'Stakeholder Management', category: 'leadership', aliases: ['stakeholder management', 'stakeholder communication', 'stakeholders'] },
  { key: 'scrum', label: 'Scrum', category: 'engineering_practices', aliases: ['scrum'] },
  { key: 'agile', label: 'Agile SDLC', category: 'engineering_practices', aliases: ['agile', 'agile sdlc', 'sdlc', 'metodologia agil', 'equipe agil'] },
  { key: 'requirements', label: 'Requirements', category: 'general', aliases: ['requirements', 'requisitos'] },

  // Education & Languages
  { key: 'bachelors degree', label: 'Relevant Bachelor Degree', category: 'education', expectedEvidenceType: 'education', aliases: ['bachelor degree', 'bachelors degree', 'bachelor s degree', 'computer science degree', 'graduacao', 'ensino superior'] },
  { key: 'masters degree', label: 'Master Degree', category: 'education', expectedEvidenceType: 'education', aliases: ['master degree', 'masters degree', 'master s degree', 'mestrado'] },
  { key: 'english', label: 'English Communication', category: 'languages', expectedEvidenceType: 'language', aliases: ['english communication', 'english proficiency', 'excellent english', 'ingles'], evidenceAliases: ['collaborate in english', 'us-based'] },

  // Data, ERP & Non-SE Domain
  { key: 'erp', label: 'ERP', category: 'domain', aliases: ['erp'] },
  { key: 'protheus', label: 'TOTVS Protheus', category: 'domain', aliases: ['protheus', 'totvs'] },
  { key: 'finance', label: 'Finance', category: 'domain', aliases: ['finance', 'financial'] },
  { key: 'financial analysis', label: 'Financial Analysis', category: 'domain', aliases: ['financial analysis', 'analise financeira'] },
  { key: 'budgeting', label: 'Budgeting', category: 'domain', aliases: ['budgeting', 'orcamento'] },
  { key: 'forecasting', label: 'Forecasting', category: 'domain', aliases: ['forecasting', 'previsao financeira'] },
  { key: 'ifrs reporting', label: 'IFRS Reporting', category: 'domain', aliases: ['ifrs', 'ifrs reporting'] },
  { key: 'audit readiness', label: 'Audit Readiness', category: 'domain', aliases: ['audit readiness', 'external auditors', 'auditoria'] },
  { key: 'accounting', label: 'Accounting', category: 'domain', aliases: ['accounting', 'contabilidade'] },
  { key: 'purchasing', label: 'Purchasing / Procurement', category: 'domain', aliases: ['purchasing', 'purchases', 'procurement'] },
  { key: 'inventory', label: 'Inventory', category: 'domain', aliases: ['inventory'] },
  { key: 'supply chain', label: 'Supply Chain', category: 'domain', aliases: ['supply chain'] },
  { key: 'invoicing', label: 'Invoicing', category: 'domain', aliases: ['invoicing', 'billing'] },
  { key: 'fiscal', label: 'Fiscal Processes', category: 'domain', aliases: ['fiscal', 'tax workflow', 'tax workflows', 'fiscal compliance'] },
  { key: 'cnab', label: 'CNAB', category: 'domain', aliases: ['cnab'] },
  { key: 'erp customization', label: 'ERP customization / development', category: 'domain', aliases: ['erp customization', 'erp customisation', 'customize erp', 'customise erp', 'erp development', 'erp finance module customization'] },
  { key: 'dynamics 365', label: 'Microsoft Dynamics 365', category: 'domain', aliases: ['dynamics 365'] },
  { key: 'oracle erp', label: 'Oracle ERP', category: 'domain', aliases: ['oracle erp'] },
  { key: 'netsuite', label: 'NetSuite', category: 'domain', aliases: ['netsuite'] },
  { key: 'power platform', label: 'Power Platform', category: 'domain', aliases: ['power platform'] },
  { key: 'etl', label: 'ETL', category: 'databases', aliases: ['etl'] },
  { key: 'spark', label: 'Apache Spark', category: 'databases', aliases: ['spark', 'pyspark'] },
  { key: 'airflow', label: 'Airflow', category: 'databases', aliases: ['airflow'] },
  { key: 'snowflake', label: 'Snowflake', category: 'databases', aliases: ['snowflake'] },
  { key: 'dbt', label: 'dbt', category: 'databases', aliases: ['dbt'] },
  { key: 'databricks', label: 'Databricks', category: 'databases', aliases: ['databricks'] },
  { key: 'power bi', label: 'Power BI', category: 'domain', aliases: ['power bi'] },
  { key: 'tableau', label: 'Tableau', category: 'domain', aliases: ['tableau'] },
  { key: 'sap', label: 'SAP', category: 'domain', aliases: ['sap'] },
  { key: 'salesforce', label: 'Salesforce', category: 'domain', aliases: ['salesforce'] },
  { key: 'dynamics', label: 'Dynamics 365', category: 'domain', aliases: ['dynamics 365', 'dynamics'] },
  { key: 'saas', label: 'SaaS', category: 'domain', aliases: ['saas', 'software as a service'] },
  { key: 'e-commerce', label: 'E-commerce', category: 'domain', aliases: ['e-commerce', 'ecommerce'] },
  { key: 'startup', label: 'Startup Environment', category: 'domain', aliases: ['startup', 'start-up'] },
];

export const EXACT_ONLY = new Set([
  'visual basic 6', 'asp.net mvc', 't-sql', 'database views', 'database triggers',
  'erp customization', 'dynamics 365', 'oracle erp', 'netsuite', 'power platform',
  'soap', 'etl', 'oauth', 'jwt', 'kubernetes', 'aws', 'react', 'vue', 'bootstrap',
  'javascript', 'azure sql', 'azure service bus', 'cdn', 'startup',
  'sybase', 'apache', 'http proxies', 'rust', 'c++', 'memory management',
]);

export const STRICT_TECH_KEYS = new Set([
  'sybase', 'oracle', 'postgresql', 'mysql', 'sql server', 'mongodb',
  'apache', 'http proxies', 'kubernetes', 'aws', 'azure', 'gcp', 'terraform',
  'rust', 'c++', 'java', 'python', 'golang', 'php', 'ruby', 'swift', 'flutter',
  'react', 'vue', 'angular', 'memory management', 'multithreading', 'sap', 'salesforce',
]);

const REQUIREMENTS_BY_KEY = new Map(REQUIREMENTS.map(req => [req.key, req]));

const COMPILED_REQUIREMENTS = REQUIREMENTS.map(req => ({
  ...req,
  canonicalAliases: req.aliases.map(alias => canonical(alias)).filter(Boolean),
  canonicalEvidenceAliases: (req.evidenceAliases || []).map(alias => canonical(alias)).filter(Boolean),
}));

export function canonical(text = '') {
  let value = String(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const [pattern, replacement] of ALIASES) value = value.replace(pattern, replacement);
  return value.replace(/[^a-z0-9#+./-]+/g, ' ').replace(/\s+/g, ' ').replace(/\.+(?= |$)/g, '').trim();
}

export function tokens(text = '') {
  return new Set((canonical(text).match(WORDS) || []).filter(word => !STOP.has(word) && word.length > 1));
}

export function parseNumberToken(raw = '') {
  const clean = String(raw ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!clean) return null;
  if (/^\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
  return WORD_NUMBERS.has(clean) ? WORD_NUMBERS.get(clean) : null;
}

export function createCanonicalText(text = '') {
  const normalized = canonical(text);
  return { raw: String(text ?? ''), normalized, padded: ` ${normalized} ` };
}

export function includesCanonicalPhrase(paddedCanonical, canonicalPhrase) {
  return Boolean(canonicalPhrase) && paddedCanonical.includes(` ${canonicalPhrase} `);
}

export function requirementInPadded(paddedCanonical, compiledReq, includeEvidenceAliases = false) {
  for (const alias of compiledReq.canonicalAliases) {
    if (includesCanonicalPhrase(paddedCanonical, alias)) return true;
  }
  if (includeEvidenceAliases) {
    for (const alias of compiledReq.canonicalEvidenceAliases) {
      if (includesCanonicalPhrase(paddedCanonical, alias)) return true;
    }
  }
  return false;
}

export function requirementInText(text, requirement) {
  const padded = ` ${canonical(text)} `;
  const compiled = requirement.canonicalAliases ? requirement : {
    ...requirement,
    canonicalAliases: (requirement.aliases || [requirement.key]).map(a => canonical(a)).filter(Boolean),
    canonicalEvidenceAliases: (requirement.evidenceAliases || []).map(a => canonical(a)).filter(Boolean),
  };
  return requirementInPadded(padded, compiled, false);
}

export function sanitizeJobDescription(job = '') {
  const lines = String(job ?? '').slice(0, 20000).split(/\r?\n/);
  const keptLines = [];
  const injectionDetections = [];
  for (const line of lines) {
    const matched = INJECTION_PATTERNS.find(pattern => pattern.test(line));
    if (matched) {
      injectionDetections.push({
        reason: 'Untrusted instruction-like directive ignored during job analysis.',
        snippet: line.trim().slice(0, 140),
      });
      continue;
    }
    keptLines.push(line);
  }
  return {
    sanitizedJob: keptLines.join('\n'),
    promptInjectionDetected: injectionDetections.length > 0,
    injectionDetections,
  };
}

function detectLanguage(job) {
  const text = ` ${canonical(job)} `;
  const ptHits = [
    ' requisitos ', ' experiencia ', ' diferenciais ', ' engenheiro ', ' desenvolvedor ',
    ' obrigatorios ', ' desejavel ', ' vaga ', ' banco de dados ', ' equipe ', ' mentoria ',
  ].filter(marker => text.includes(marker)).length;
  const enHits = [
    ' requirements ', ' qualifications ', ' responsibilities ', ' experience ', ' engineer ',
    ' preferred ', ' required ', ' software ', ' architecture ', ' degree ', ' team ',
  ].filter(marker => text.includes(marker)).length;
  return ptHits > enHits && ptHits >= 2 ? 'pt' : 'en';
}

function extractTargetRole(sanitizedJob) {
  const lines = sanitizedJob.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines.slice(0, 4)) {
    const clean = line.replace(/^[#*\-\s]+/, '').trim();
    if (!clean || clean.length > 120) continue;
    // Skip section headings such as "Experience, Skills, Knowledge Requirements:".
    if (sectionClassification(clean)) continue;
    if (/^(about|responsibilities|requirements|qualifications|requisitos|descricao|sobre|benefits|beneficios|experience,\s*skills)\b/i.test(clean)) continue;
    if (clean.endsWith(':')) continue;
    const beforeSep = clean.split(/\s+[—–|-]\s+/)[0].trim();
    if (beforeSep.length >= 4 && beforeSep.length <= 90 && !/[.!?]$/.test(beforeSep)) {
      return beforeSep;
    }
  }
  const hiringMatch = sanitizedJob.match(/(?:hiring|seeking|looking for|vaga(?:\s+de|\s+para)?)\s+(?:an?\s+)?([A-Za-zÀ-ÿ0-9#+./ -]{4,70}?)(?:\.|,|\n|\s+to\s+|\s+for\s+|\s+at\s+)/i);
  if (hiringMatch) return hiringMatch[1].trim();
  return '';
}

const NUMBER_WORD_ALT = '(?:\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte)';
const DURATION_EXPR_REGEX = new RegExp(`(?:at\\s+least\\s+|minimum\\s+(?:of\\s+)?)?(${NUMBER_WORD_ALT})\\s*(?:\\+|\\s*or\\s+more|\\s*ou\\s+mais)?\\s*(?:years?|anos?)`, 'gi');

function detectSeniority(sanitizedJob, targetRole) {
  const head = canonical(`${targetRole} ${sanitizedJob.slice(0, 600)}`);
  const full = canonical(sanitizedJob);
  const foundLevels = [];
  if (/\bprincipal\b/.test(head)) foundLevels.push('principal');
  if (/\bstaff\b/.test(head)) foundLevels.push('staff');
  if (/\b(architect|arquiteto|arquiteta)\b/.test(head)) foundLevels.push('architect');
  if (/\b(tech lead|technical lead|team lead|lider tecnico)\b/.test(head)) foundLevels.push('lead');
  if (/\b(senior|sr\.?|pleno\/senior)\b/.test(head)) foundLevels.push('senior');
  if (/\b(mid[\s-]*level|pleno)\b/.test(full)) foundLevels.push('mid');
  if (/\b(junior|entry[\s-]*level|jr\.?|estagiario|intern)\b/.test(full)) foundLevels.push('junior');

  const yearsMentioned = [...sanitizedJob.matchAll(DURATION_EXPR_REGEX)]
    .map(m => parseNumberToken(m[1]))
    .filter(n => Number.isFinite(n) && n > 0 && n <= 40);
  const maxYears = yearsMentioned.length ? Math.max(...yearsMentioned) : 0;
  const conflictingExpectations = [];
  if (foundLevels.includes('junior') && maxYears >= 7) {
    conflictingExpectations.push(`Job description mentions entry-level/junior seniority alongside ${maxYears}+ years of experience.`);
  }
  if (foundLevels.includes('junior') && (foundLevels.includes('principal') || foundLevels.includes('senior'))) {
    conflictingExpectations.push('Job description combines conflicting seniority levels.');
  }

  return {
    expectedSeniority: foundLevels[0] || (maxYears >= 8 ? 'principal' : maxYears >= 5 ? 'senior' : maxYears >= 2 ? 'mid' : 'unspecified'),
    conflictingExpectations,
  };
}

function detectRoleFamily(sanitizedJob, targetRole, matchedKeys, expectedSeniority) {
  const head = canonical(targetRole);
  const full = canonical(sanitizedJob);
  if (isQualityEngineeringJob(sanitizedJob)) return 'quality_engineering';
  if (/\bprincipal\b/.test(head)) return 'principal_staff';
  if (/\b(software architect|solutions architect|system architect|arquiteto)\b/.test(head)) return 'architect';
  if (/\b(tech lead|technical lead|engineering lead|lider tecnico)\b/.test(head)) return 'tech_lead';
  if (/\b(ai software engineer|ai engineer|ml engineer|applied intelligence)\b/.test(head) ||
      (matchedKeys.has('llm') && (matchedKeys.has('prompt engineering') || matchedKeys.has('rag') || matchedKeys.has('ai-assisted development')))) {
    return 'ai_engineering';
  }
  if (/\blegacy modernization\b/.test(head) || (matchedKeys.has('legacy modernization') && matchedKeys.has('visual basic 6'))) {
    return 'legacy_modernization';
  }
  if (/\b(full stack|fullstack)\b/.test(head) || (matchedKeys.has('angular') && matchedKeys.has('c#') && /\bfrontend\b/.test(full))) {
    return 'fullstack';
  }
  if (/\b(cloud|devops|sre|platform)\b/.test(head) && (matchedKeys.has('aws') || matchedKeys.has('kubernetes') || matchedKeys.has('terraform'))) {
    return 'cloud_devops';
  }
  if (/\b(financial|finance|operations analyst|accountant|product manager|marketing|hr|sales|clinical|laboratory|technician|chemist|biologist)\b/.test(head) &&
      !matchedKeys.has('c#') && !matchedKeys.has('python') && !matchedKeys.has('java') && !matchedKeys.has('javascript')) {
    return 'general_non_se';
  }
  // When no header title is supplied (e.g. requirements-only paste) but seniority is principal/staff
  // alongside technical leadership + architecture/distributed systems, classify as principal_staff.
  if (expectedSeniority === 'principal' && matchedKeys.has('technical leadership') && (matchedKeys.has('distributed systems') || matchedKeys.has('solid') || matchedKeys.has('design patterns'))) {
    return 'principal_staff';
  }
  if (/\b(backend|back end)\b/.test(head) || matchedKeys.has('c#') || matchedKeys.has('.net') || matchedKeys.has('rest api')) {
    return 'backend';
  }
  return 'general';
}

function sectionClassification(line) {
  const value = canonical(line);
  if (value.length <= 64) {
    if (/^(required|requirements?|qualifications?|contractor qualifications|minimum qualifications|required experience|required qualifications|required technical skills|experience skills knowledge requirements|skills knowledge requirements|what you bring|what we are looking for|what you will need|requisitos|requisitos da vaga|requisitos obrigatorios|habilidades tecnicas|competencias tecnicas|conhecimentos tecnicos)$/.test(value)) return 'required';
    if (/^(desired|desired experience|preferred|preferred experience|preferred qualifications|additional experience preferred|bonus|bonus points|nice to haves?|pluses|good to have|desejavel|diferencial|diferenciais)$/.test(value)) return 'preferred';
    if (/^(benefits|perks|what we offer|compensation|beneficios|o que oferecemos|benefits and perks)$/.test(value)) return 'benefits';
    if (/^(key responsibilities|responsibilities|about the role|additional information|about us|about the company|sobre a empresa|principais responsabilidades)$/.test(value)) return 'unspecified';
  }
  if (/\b(required skills|required qualifications|mandatory requirements|must have|requirements added by the job poster|experience skills knowledge requirements|requisitos obrigatorios|qualificacoes obrigatorias|conhecimentos necessarios|competencias necessarias|requisitos tecnicos)\b/.test(value)) return 'required';
  if (/\b(preferred qualifications|nice to have|desired skills|diferenciais|desejaveis|conhecimentos desejaveis|sera um diferencial)\b/.test(value)) return 'preferred';
  if (/\b(benefits|perks|what we offer|beneficios|o que oferecemos)\b/.test(value) && value.length <= 64) return 'benefits';
  if (/\b(job responsibilities|key responsibilities|responsibilities|principais responsabilidades|responsabilidades|job description|descricao da vaga|sobre a vaga)\b/.test(value)) return 'unspecified';
  return null;
}

function splitClauses(rawLine) {
  const cleaned = String(rawLine || '').replace(/^\s*(?:[•*\-–—]+|\d+[.)])\s+/, '').trim();
  if (!cleaned) return [];
  return cleaned
    .split(/(?:\s*;\s*|\.(?:\s+|$))/)
    .map(part => part.trim())
    .filter(Boolean);
}

function isBenefitClause(rawClause) {
  return /\b(discounts?\s+on|free\s+access\s+to|training\s+stipend|learning\s+budget|gym\s+membership|health\s+insurance|desconto\s+em|bolsa\s+de\s+estudos)\b/i.test(rawClause);
}

/**
 * Checks whether an entire clause expresses an unnecessary/negated qualification (N03),
 * e.g., "No previous management experience is required" or "Experiência anterior em gestão não é necessária".
 */
function isNegatedNoRequirementClause(rawClause) {
  const norm = canonical(rawClause);
  return (
    /^(?:no\s+(?:previous\s+|prior\s+)?[a-z0-9#+./ -]{2,60}\s+(?:is\s+)?(?:required|needed|necessary|mandatory))$/.test(norm) ||
    /\b(?:nao\s+e\s+necessari[oa]|nao\s+e\s+obrigatori[oa]|nao\s+requer|nao\s+exige\s+experiencia|dispensa\s+experiencia|not\s+required\s+to\s+have|no\s+prior\s+experience\s+(?:is\s+)?required)\b/.test(norm)
  );
}

function isRequirementNegatedInClause(rawClause, compiledReq) {
  const negationSegments = [
    ...rawClause.matchAll(/\b(?:does\s+not\s+require|do\s+not\s+require|doesn't\s+require|don't\s+require|no\s+need\s+for|not\s+need(?:ed)?|without\s+requiring|n[aã]o\s+exige|n[aã]o\s+requer|dispensa(?:do|da)?)\s+([^.;,]{1,80})/gi),
    ...rawClause.matchAll(/\bno\s+(?:previous\s+|prior\s+)?([A-Za-zÀ-ÿ0-9#+./ -]{2,60}?)\s+(?:experience\s+)?(?:is\s+)?(?:required|needed|necessary)\b/gi),
    ...rawClause.matchAll(/\b([A-Za-zÀ-ÿ0-9#+./ -]{2,60}?)\s+(?:n[aã]o\s+[eé]\s+(?:necess[aá]ri[oa]|obrigat[oó]ri[oa]))\b/gi),
  ];
  for (const match of negationSegments) {
    const negatedPadded = createCanonicalText(match[1]).padded;
    if (requirementInPadded(negatedPadded, compiledReq, false)) return true;
  }
  return false;
}

function classifyClause(rawClause, sectionDefault) {
  const ctx = canonical(rawClause);
  const negatedRequired = /\b(not\s+required|not\s+mandatory|not\s+essential|nao\s+obrigatori[oa]|nao\s+e\s+obrigatori[oa]|nao\s+e\s+necessari[oa]|opcional)\b/.test(ctx);
  if (/\b(preferred|desirable|desired|nice to have|is a plus|plus|bonus|desejavel|desejaveis|diferencial|diferenciais|preferencial)\b/.test(ctx)) {
    return 'preferred';
  }
  if (negatedRequired) return 'preferred';
  if (/\b(required|mandatory|must|essential|minimum|required experience|necessario|necessaria|necessarios|necessarias|obrigatorio|obrigatoria|obrigatorios|obrigatorias|imprescindivel|mandatorio|mandatoria|exigido|exigida|requerido|requerida)\b/.test(ctx)) {
    return 'required';
  }
  if (sectionDefault === 'required') return 'required';
  if (sectionDefault === 'preferred') return 'preferred';
  return 'unspecified';
}

function durationConstraintFromClauses(clauses, compiledReq) {
  let matchedYears = 0;
  let source = '';
  for (const clause of clauses) {
    const subClauses = clause.raw.split(new RegExp(`(?:,\\s*|\\s+and\\s+|\\s+e\\s+)(?=(?:at\\s+least\\s+|minimum\\s+(?:of\\s+)?)?${NUMBER_WORD_ALT}\\s*(?:\\+|\\s*or\\s+more|\\s*ou\\s+mais)?\\s*(?:years?|anos?))`, 'i'));
    for (const sub of subClauses) {
      for (const match of sub.matchAll(DURATION_EXPR_REGEX)) {
        const years = parseNumberToken(match[1]);
        if (!Number.isFinite(years) || years <= 0 || years > 40) continue;
        const paddedSub = createCanonicalText(sub).padded;
        if (requirementInPadded(paddedSub, compiledReq, false) && years > matchedYears) {
          matchedYears = years;
          source = clause.raw.trim().slice(0, 180);
        }
      }
    }
  }
  return matchedYears ? { minimumYears: matchedYears, source } : null;
}

/**
 * Detects explicit OR-alternative groups including parenthesized expressions (N03),
 * e.g., "Experience with C# or Java" and "C# and (SQL Server or PostgreSQL)".
 */
function detectAlternativeGroups(clauses, matchedCatalog) {
  const groups = [];
  const reqToGroup = new Map();
  let groupCounter = 0;

  for (const clause of clauses) {
    if (!/\b(?:or|ou)\b/i.test(clause.raw)) continue;
    const orSegments = clause.raw.split(/\s+(?:or|ou)\s+/i);
    if (orSegments.length < 2) continue;

    for (let i = 0; i < orSegments.length - 1; i++) {
      // Split on commas, semicolons, parentheses, and coordinating "and"/"e" so
      // "C# and (SQL Server or PostgreSQL)" isolates "SQL Server" and "PostgreSQL" cleanly.
      const leftTail = (orSegments[i].split(/[,;()]|\s+(?:and|e)\s+/i).pop() || '').trim();
      const rightHead = (orSegments[i + 1].split(/[,;()]|\s+(?:and|e)\s+/i)[0] || '').trim();
      if (!leftTail || !rightHead || leftTail.length > 60 || rightHead.length > 60) continue;
      const leftPadded = createCanonicalText(leftTail).padded;
      const rightPadded = createCanonicalText(rightHead).padded;
      const leftMatches = matchedCatalog.filter(r => requirementInPadded(leftPadded, r, false));
      const rightMatches = matchedCatalog.filter(r => requirementInPadded(rightPadded, r, false));
      if (leftMatches.length === 1 && rightMatches.length === 1 && leftMatches[0].key !== rightMatches[0].key) {
        const a = leftMatches[0];
        const b = rightMatches[0];
        const groupId = `alt_${++groupCounter}`;
        const group = {
          groupId,
          keys: [a.key, b.key],
          labels: [a.label, b.label],
          label: `${a.label} or ${b.label}`,
          classification: clause.classification,
          sourceText: clause.raw.slice(0, 180),
        };
        groups.push(group);
        reqToGroup.set(a.key, group);
        reqToGroup.set(b.key, group);
      }
    }
  }
  return { groups, reqToGroup };
}

const GENERIC_PHRASE_BLACKLIST = new Set([
  'experience', 'skills', 'qualifications', 'requirements', 'responsibilities',
  'teamwork', 'team player', 'fast learner', 'self starter', 'good communication',
  'problem solving', 'attention to detail', 'bachelor degree', 'related field',
  'years of experience', 'professional experience', 'software development', 'development',
  'software engineering', 'engineering', 'automation', 'familiarity', 'knowledge',
  'experiencia', 'requisitos', 'diferenciais', 'habilidades', 'conhecimentos', 'trabalho em equipe',
]);

function extractUncatalogedRequirements(clauses, matchedCatalog, matchedCanonicalSet, excludedRequirements) {
  const dynamicItems = [];
  const seen = new Set(matchedCanonicalSet);

  const specializedPatterns = [
    /\b(fpga(?:\s+synthesis)?|rtos(?:\s+scheduling)?|can\s+bus(?:\s+hardware\s+debugging)?|iso\s+26262|bare-metal\s+firmware)\b/gi,
    /\b(sap\s+[a-z0-9/]+|fda\s+21\s+cfr(?:\s+part\s+11)?|sox\s+compliance|hipaa|pci[\s-]*dss|lgpd|gdpr)\b/gi,
    /\b([A-Z]{2,6}\s+(?:certification|certified|compliance|reporting|scheduling|synthesis|debugging))\b/g,
  ];

  for (const clause of clauses) {
    if (clause.section === 'benefits' || isBenefitClause(clause.raw)) continue;
    if (clause.section !== 'required' && clause.section !== 'preferred') continue;

    // N03: Negated clauses ("No previous management experience is required", "Experiência anterior em gestão não é necessária")
    // MUST be excluded rather than turned into fallback requirements!
    if (isNegatedNoRequirementClause(clause.raw)) {
      excludedRequirements.push({
        key: canonical(clause.raw).slice(0, 60),
        label: clause.raw.slice(0, 80),
        reason: 'Explicitly marked unnecessary or not required in job description.',
        sourceText: clause.raw.slice(0, 180),
      });
      continue;
    }

    for (const pattern of specializedPatterns) {
      for (const match of clause.raw.matchAll(pattern)) {
        const label = match[1].trim();
        const key = canonical(label);
        if (!key || key.length < 3 || seen.has(key)) continue;
        seen.add(key);
        dynamicItems.push({
          key,
          label,
          category: 'domain',
          classification: clause.classification,
          sourceText: clause.raw.slice(0, 180),
          canonicalAliases: [key],
          canonicalEvidenceAliases: [],
          expectedEvidenceType: /certif/i.test(label) ? 'certification' : 'professional',
          dynamic: true,
          unclassified: false,
          confidence: 'medium',
        });
      }
    }

    const hasCatalogHit = matchedCatalog.some(req => requirementInPadded(clause.padded, req, false));
    if (!hasCatalogHit) {
      const stripped = clause.raw
        .replace(/^(?:strong\s+|proven\s+|deep\s+|hands[\s-]*on\s+|practical\s+|solid\s+)?(?:experience\s+(?:with|in)|knowledge\s+of|proficiency\s+(?:with|in)|familiarity\s+with|background\s+in|experi[eê]ncia\s+(?:com|em)|conhecimento\s+(?:em|de))\s+/i, '')
        .trim();
      const parts = stripped
        .split(/(?:\s*,\s*|\s+and\s+|\s+e\s+|\s*\/\s*)/i)
        .map(p => p.replace(/^[\s\-–•]+|[\s.,:;!?]+$/g, '').trim())
        .filter(Boolean);

      for (const part of parts) {
        if (part.length < 3 || part.length > 64) continue;
        if (/^(?:a|an|the|or|and|with|in|of|to|for|from|on|at)$/i.test(part)) continue;
        if (isNegatedNoRequirementClause(part)) continue;
        const key = canonical(part);
        if (!key || key.length < 3 || seen.has(key) || GENERIC_PHRASE_BLACKLIST.has(key)) continue;
        if (part.split(/\s+/).length > 6 || /^\d+\+?\s*(?:years?|anos?)/i.test(part)) continue;
        seen.add(key);
        const label = part.charAt(0).toUpperCase() + part.slice(1);
        dynamicItems.push({
          key,
          label,
          category: 'domain',
          classification: clause.classification,
          sourceText: clause.raw.slice(0, 180),
          canonicalAliases: [key],
          canonicalEvidenceAliases: [],
          expectedEvidenceType: 'professional',
          dynamic: true,
          unclassified: true,
          confidence: 'low',
        });
      }
    }
  }
  return dynamicItems;
}

function computePriority(classification, category, roleFamily, duration, inLeadSection) {
  let score = classification === 'required' ? 70 : classification === 'preferred' ? 35 : 50;
  const reasons = [];
  if (classification === 'required') reasons.push('listed as a required qualification');
  else if (classification === 'preferred') reasons.push('listed as a preferred qualification');
  else reasons.push('mentioned in role responsibilities or summary');

  if (duration?.minimumYears) {
    score += 18;
    reasons.push(`explicit ${duration.minimumYears}+ years experience constraint`);
  }
  if (inLeadSection) {
    score += 10;
    reasons.push('highlighted in role header or primary responsibilities');
  }
  if (
    (roleFamily === 'principal_staff' && ['architecture', 'distributed_systems', 'leadership', 'ai_engineering', 'engineering_practices'].includes(category)) ||
    (roleFamily === 'architect' && ['architecture', 'distributed_systems', 'cloud_infra'].includes(category)) ||
    (roleFamily === 'tech_lead' && ['leadership', 'architecture', 'engineering_practices'].includes(category)) ||
    (roleFamily === 'ai_engineering' && ['ai_engineering', 'backend', 'testing_quality'].includes(category)) ||
    (roleFamily === 'fullstack' && ['frontend', 'backend'].includes(category)) ||
    (roleFamily === 'backend' && ['backend', 'databases', 'distributed_systems'].includes(category)) ||
    (roleFamily === 'cloud_devops' && ['cloud_infra', 'devops', 'distributed_systems'].includes(category)) ||
    (roleFamily === 'legacy_modernization' && ['architecture', 'backend', 'databases', 'domain'].includes(category)) ||
    (roleFamily === 'quality_engineering' && ['testing_quality', 'devops'].includes(category)) ||
    (roleFamily === 'general_non_se' && ['domain', 'leadership', 'databases'].includes(category))
  ) {
    score += 12;
    reasons.push(`core to ${roleFamily.replace(/_/g, ' ')} role family`);
  }

  const priority = score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low';
  return {
    priority,
    priorityScore: score,
    priorityReason: reasons.join('; '),
  };
}

export function analyzeOpportunity(job = '', { tuning = {} } = {}) {
  const { sanitizedJob, promptInjectionDetected, injectionDetections } = sanitizeJobDescription(job);
  const language = detectLanguage(sanitizedJob);
  const targetRole = extractTargetRole(sanitizedJob);
  const { expectedSeniority, conflictingExpectations } = detectSeniority(sanitizedJob, targetRole);

  let currentSection = 'unspecified';
  const activeClauses = [];
  const rawLines = sanitizedJob.split(/\r?\n/);

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const raw = rawLines[lineIndex];
    const detected = sectionClassification(raw);
    if (detected) {
      currentSection = detected;
      if (canonical(raw).length <= 64 && (!raw.includes(':') || raw.trim().endsWith(':'))) continue;
    }
    if (currentSection === 'benefits') continue;
    for (const clauseText of splitClauses(raw)) {
      if (isBenefitClause(clauseText)) continue;
      const c = createCanonicalText(clauseText);
      activeClauses.push({
        lineIndex,
        raw: clauseText,
        section: currentSection,
        classification: classifyClause(clauseText, currentSection),
        normalized: c.normalized,
        padded: c.padded,
      });
    }
  }

  const activeTextPadded = createCanonicalText(activeClauses.map(c => c.raw).join('\n')).padded;
  const excludedRequirements = [];

  const matchedCatalog = [];
  for (const req of COMPILED_REQUIREMENTS) {
    if (req.key === 'requirements') continue;
    if (!requirementInPadded(activeTextPadded, req, false)) continue;

    const mentioningClauses = activeClauses.filter(c => requirementInPadded(c.padded, req, false));
    const positiveClauses = mentioningClauses.filter(c => !isRequirementNegatedInClause(c.raw, req) && !isNegatedNoRequirementClause(c.raw));
    if (!positiveClauses.length) {
      excludedRequirements.push({
        key: req.key,
        label: req.label,
        reason: 'Explicitly negated or dispensed in job description.',
        sourceText: mentioningClauses[0]?.raw.slice(0, 180) || '',
      });
      continue;
    }
    matchedCatalog.push({ ...req, _positiveClauses: positiveClauses });
  }

  const matchedKeys = new Set(matchedCatalog.map(req => req.key));
  const dynamicCatalog = extractUncatalogedRequirements(activeClauses, matchedCatalog, matchedKeys, excludedRequirements);
  const allMatched = [
    ...matchedCatalog,
    ...dynamicCatalog.map(d => ({
      ...d,
      _positiveClauses: activeClauses.filter(c => requirementInPadded(c.padded, d, false)),
    })),
  ];

  const roleFamily = detectRoleFamily(sanitizedJob, targetRole, matchedKeys, expectedSeniority);
  const qualityFocused = roleFamily === 'quality_engineering';
  const { groups: alternativeGroups, reqToGroup } = detectAlternativeGroups(activeClauses, matchedCatalog);

  const requirements = allMatched.map(req => {
    const clauses = req._positiveClauses || [];
    let classification = req.classification || 'unspecified';
    let sourceText = req.sourceText || '';
    let inLeadSection = false;

    if (clauses.length) {
      classification = 'unspecified';
      for (const clause of clauses) {
        if (!sourceText) sourceText = clause.raw.slice(0, 180);
        if (clause.lineIndex <= 6 || clause.section === 'unspecified') inLeadSection = true;
        if (clause.classification === 'required') {
          classification = 'required';
          sourceText = clause.raw.slice(0, 180);
        } else if (clause.classification === 'preferred' && classification !== 'required') {
          classification = 'preferred';
        }
      }
    }

    if (/experience required/.test(canonical(sanitizedJob)) && (tuning.requiredKeys || []).includes(req.key)) {
      classification = 'required';
    }

    const duration = durationConstraintFromClauses(clauses, req);
    const { priority, priorityScore, priorityReason } = computePriority(
      classification,
      req.category || 'general',
      roleFamily,
      duration,
      inLeadSection
    );

    const altGroup = reqToGroup.get(req.key) || null;
    const id = `req_${req.key.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;
    const confidence = req.confidence || (req.dynamic ? 'low' : classification !== 'unspecified' ? 'high' : 'medium');

    return {
      id,
      key: req.key,
      label: req.label,
      category: req.category || 'general',
      classification,
      legacyPriority: classification === 'required' ? 'required' : classification === 'preferred' ? 'desirable' : 'general',
      priority,
      priorityScore,
      priorityReason: altGroup ? `${priorityReason}; alternative option in "${altGroup.label}"` : priorityReason,
      sourceText,
      expectedEvidenceType: req.expectedEvidenceType || 'professional',
      duration,
      confidence,
      dynamic: Boolean(req.dynamic),
      unclassified: Boolean(req.unclassified),
      needsReview: Boolean(req.unclassified),
      alternativeGroupId: altGroup?.groupId || null,
      alternativeOptions: altGroup ? [...altGroup.keys] : null,
      canonicalAliases: req.canonicalAliases,
      canonicalEvidenceAliases: req.canonicalEvidenceAliases,
      transferableFrom: req.transferableFrom || [],
    };
  }).sort((a, b) => b.priorityScore - a.priorityScore || a.label.localeCompare(b.label));

  return {
    language,
    targetRole,
    roleFamily,
    expectedSeniority,
    qualityFocused,
    sanitizedJob,
    promptInjectionDetected,
    injectionDetections,
    conflictingExpectations,
    excludedRequirements,
    alternativeGroups,
    requirements,
    isIncomplete: sanitizedJob.trim().length < 80 || requirements.length <= 2,
  };
}

const MONTH_NAMES = {
  jan: 0, feb: 1, fev: 1, mar: 2, apr: 3, abr: 3, may: 4, mai: 4, jun: 5,
  jul: 6, aug: 7, ago: 7, sep: 8, set: 8, oct: 9, out: 9, nov: 10, dec: 11, dez: 11,
};

export function parseDateToMonthIndex(text, now = new Date(), { isEnd = false } = {}) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  if (/\b(present|atual|presente|current|now|hoje)\b/i.test(value)) {
    return now.getFullYear() * 12 + now.getMonth();
  }
  const mmYyyy = value.match(/\b(\d{1,2})\/(\d{4})\b/);
  if (mmYyyy) {
    const month = Number(mmYyyy[1]);
    const year = Number(mmYyyy[2]);
    if (month < 1 || month > 12 || year < 1950 || year > 2100) return null;
    return year * 12 + (month - 1);
  }
  if (/\d+\/\d+/.test(value)) return null;

  const monYyyy = value.match(/\b([A-Za-z]{3,9})\.?\s+(\d{4})\b/);
  if (monYyyy) {
    const month = MONTH_NAMES[monYyyy[1].slice(0, 3).toLowerCase()];
    const year = Number(monYyyy[2]);
    if (month === undefined || year < 1950 || year > 2100) return null;
    return year * 12 + month;
  }
  const yyyyOnly = value.match(/^\s*((?:19|20)\d{2})\s*$/);
  if (yyyyOnly) {
    return Number(yyyyOnly[1]) * 12 + (isEnd ? 11 : 0);
  }
  return null;
}

export function parseExperiencePeriod(datesText, now = new Date()) {
  const parts = String(datesText ?? '').split(/\s*[-–—]\s*/);
  if (parts.length < 2) return null;
  const start = parseDateToMonthIndex(parts[0], now, { isEnd: false });
  const rawEnd = parseDateToMonthIndex(parts[1], now, { isEnd: true });
  if (start === null || rawEnd === null || rawEnd < start) return null;
  const nowMonth = now.getFullYear() * 12 + now.getMonth();
  if (start > nowMonth) return null;
  const end = Math.min(rawEnd, nowMonth);
  if (end < start) return null;
  return [start, end];
}

function unionMonths(periods) {
  const sorted = [...periods].sort((a, b) => a[0] - b[0]);
  let months = 0;
  let cursor = -Infinity;
  for (const [start, end] of sorted) {
    const from = Math.max(start, cursor);
    if (end + 1 > from) months += end + 1 - from;
    cursor = Math.max(cursor, end + 1);
  }
  return months;
}

export function calculateVerifiedTenure(experiences = [], now = new Date()) {
  const periods = [];
  let hasOverlap = false;
  for (const exp of experiences || []) {
    const period = parseExperiencePeriod(exp?.dates, now);
    if (period) periods.push(period);
  }
  const sorted = [...periods].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i][0] <= sorted[i - 1][1]) {
      hasOverlap = true;
      break;
    }
  }
  const totalMonths = unionMonths(periods);
  return {
    totalMonths,
    totalYears: Math.round((totalMonths / 12) * 10) / 10,
    hasOverlap,
    parsedPeriods: periods.length,
  };
}

function detectExplicitSubDurationMonths(experience, req) {
  const texts = [
    experience.intro || '',
    ...(experience.bullets || []).map(b => b.text || ''),
  ];
  let shortestMonths = null;
  for (const raw of texts) {
    const padded = createCanonicalText(raw).padded;
    if (!requirementInPadded(padded, req, true)) continue;
    if (/\b(?:final|last|single|one|ultimo|ultima)\s+month\b|\b(?:no\s+ultimo\s+mes|durante\s+um\s+mes)\b/i.test(raw)) {
      shortestMonths = shortestMonths === null ? 1 : Math.min(shortestMonths, 1);
      continue;
    }
    const monthsMatch = raw.match(new RegExp(`\\b(?:for|during|last|final|por|durante|ultimos?)\\s+(${NUMBER_WORD_ALT})\\s+(?:months?|meses?)\\b`, 'i'));
    if (monthsMatch) {
      const m = parseNumberToken(monthsMatch[1]);
      if (Number.isFinite(m) && m > 0) {
        shortestMonths = shortestMonths === null ? m : Math.min(shortestMonths, m);
        continue;
      }
    }
    const weeksMatch = raw.match(new RegExp(`\\b(?:for|during|last|final|por|durante)\\s+(${NUMBER_WORD_ALT})\\s+(?:weeks?|semanas?)\\b`, 'i'));
    if (weeksMatch) {
      const w = parseNumberToken(weeksMatch[1]);
      if (Number.isFinite(w) && w > 0) {
        const m = Math.max(0.25, w / 4);
        shortestMonths = shortestMonths === null ? m : Math.min(shortestMonths, m);
      }
    }
    if (/\b(?:briefly|occasionally|final\s+quarter|last\s+quarter|brevemente|pontualmente)\b/i.test(raw)) {
      shortestMonths = shortestMonths === null ? 3 : Math.min(shortestMonths, 3);
    }
  }
  return shortestMonths;
}

function sourceForExperience(experience, rules = {}) {
  if (experience.source) return experience.source;
  if (rules.sourceLabels?.[experience.id]) return rules.sourceLabels[experience.id];
  return 'Authored CV and LinkedIn profile';
}

function buildExperienceIndex(profile) {
  return (profile.experiences || []).map(exp => {
    const exactText = `${(exp.tech || []).join(' ')} ${(exp.bullets || []).flatMap(b => b.tags || []).join(' ')}`;
    const fullText = `${exp.role || ''} ${exp.company || ''} ${exp.intro || ''} ${exactText} ${(exp.bullets || []).map(b => b.text || '').join(' ')}`;
    return {
      experience: exp,
      sourceLabel: sourceForExperience(exp, profile.privacyRules || {}),
      exactPadded: createCanonicalText(exactText).padded,
      fullPadded: createCanonicalText(fullText).padded,
    };
  });
}

function experienceMatchesRequirement(expEntry, req) {
  const padded = EXACT_ONLY.has(req.key) ? expEntry.exactPadded : expEntry.fullPadded;
  return requirementInPadded(padded, req, true);
}

function findMatchingExperiences(expIndex, req) {
  return expIndex.filter(entry => experienceMatchesRequirement(entry, req));
}

function findProjectMatches(profile, req) {
  const results = [];
  for (const project of profile.projects || []) {
    const text = `${project.name || ''} ${project.summary || ''} ${(project.tech || []).join(' ')}`;
    const padded = createCanonicalText(text).padded;
    if (requirementInPadded(padded, req, true)) {
      results.push({
        sourceId: project.id || `project_${canonical(project.name || '')}`,
        kind: project.type === 'professional' ? 'professional_project' : 'personal_project',
        sourceLabel: project.source || (project.type === 'professional' ? 'Verified Professional Project' : 'Personal Project (non-commercial)'),
        excerpt: `${project.name}${project.type === 'personal' ? ' (Personal Project)' : ''}`,
        isPersonal: project.type !== 'professional',
      });
    }
  }
  return results;
}

export function isEducationInProgress(edu, now = new Date()) {
  const statusStr = String(edu?.status || '').toLowerCase();
  if (/in[\s_-]*progress|ongoing|em\s+andamento|cursando/.test(statusStr)) return true;
  if (/present|atual|in\s+progress|em\s+andamento|ongoing/i.test(`${edu?.dates || ''} ${edu?.note || ''}`)) return true;
  const parts = String(edu?.dates || '').split(/\s*[-–—]\s*/);
  if (parts.length >= 2) {
    const rawEnd = parseDateToMonthIndex(parts[1], now, { isEnd: true });
    const nowMonth = now.getFullYear() * 12 + now.getMonth();
    if (rawEnd !== null && rawEnd > nowMonth) return true;
  }
  return false;
}

function findEducationMatches(profile, req, now = new Date()) {
  const results = [];
  for (const edu of profile.education || []) {
    const text = `${edu.course || ''} ${edu.institution || ''} ${edu.note || ''} ${edu.level || ''}`;
    const padded = createCanonicalText(text).padded;
    const isExplicitBachelors = edu.level === 'bachelors' || /\b(bsc|b\.s\.|ba|b\.a\.|bachelor'?s?|bacharelado)\b/i.test(padded);
    // Brazilian technology degree (tecnólogo / Systems Analysis and Development) without verified US Bachelor's equivalence.
    const isTechHigherEd = !isExplicitBachelors && /\b(tecnologo|technologist|higher\s+education|systems\s+analysis\s+and\s+development|analise\s+e\s+desenvolvimento\s+de\s+sistemas|technology\s+degree|undergraduate\s+degree\s+in\s+systems)\b/i.test(padded);
    const isMasters = req.key === 'masters degree' && (
      edu.level === 'masters' || /\b(msc|m\.s\.|master'?s|mestrado)\b/i.test(text)
    ) && edu.level !== 'specialization' && !/\b(postgraduate|specialization|pos-graduacao|especializacao)\b/i.test(edu.course || '');
    const inProgress = isEducationInProgress(edu, now);

    if (req.key === 'bachelors degree' && (isExplicitBachelors || isTechHigherEd)) {
      results.push({
        sourceId: `edu_${canonical(edu.course || '')}`,
        kind: 'education',
        sourceLabel: 'Verified Education',
        excerpt: `${edu.course} (${edu.dates || 'dates unspecified'})${inProgress ? ' — in progress' : ''}`,
        inProgress,
        exactBachelor: isExplicitBachelors,
        level: edu.level || (isExplicitBachelors ? 'bachelors' : 'higher_education_technology'),
      });
    } else if (isMasters || (req.category !== 'education' && requirementInPadded(padded, req, false))) {
      results.push({
        sourceId: `edu_${canonical(edu.course || '')}`,
        kind: 'education',
        sourceLabel: 'Verified Education',
        excerpt: `${edu.course} (${edu.dates || 'dates unspecified'})${inProgress ? ' — in progress' : ''}`,
        inProgress,
        exactBachelor: true,
        level: edu.level || 'unspecified',
      });
    }
  }
  return results;
}

function findCertificationMatches(profile, req) {
  const results = [];
  for (const cert of profile.certifications || []) {
    const text = typeof cert === 'string' ? cert : `${cert.name || ''} ${cert.issuer || ''}`;
    const padded = createCanonicalText(text).padded;
    if (requirementInPadded(padded, req, false)) {
      results.push({
        sourceId: `cert_${canonical(text)}`,
        kind: 'certification',
        sourceLabel: (typeof cert === 'object' && cert.source) || 'Verified Certification',
        excerpt: typeof cert === 'string' ? cert : cert.name,
      });
    }
  }
  return results;
}

function findLanguageMatches(profile, req) {
  if (req.category !== 'languages') return [];
  const results = [];
  for (const lang of profile.languages || []) {
    const text = typeof lang === 'string' ? lang : `${lang.language || ''} ${lang.proficiency || ''}`;
    const padded = createCanonicalText(text).padded;
    if (req.key === 'english' && /\b(english|ingles)\b/.test(padded)) {
      results.push({
        sourceId: `lang_${canonical(text)}`,
        kind: 'language',
        sourceLabel: 'Verified Language Proficiency',
        excerpt: typeof lang === 'string' ? lang : `${lang.language} (${lang.proficiency || 'listed'})`,
      });
    }
  }
  return results;
}

function findSkillGroupMatch(profile, req) {
  for (const group of profile.skillGroups || []) {
    for (const skill of group.skills || []) {
      const padded = createCanonicalText(skill).padded;
      if (requirementInPadded(padded, req, true)) {
        return {
          sourceId: `skill_${canonical(group.label)}`,
          kind: 'skill_group',
          sourceLabel: `Listed Skill Group (${group.label})`,
          excerpt: skill,
        };
      }
    }
  }
  return null;
}

function findConflictFor(profile, req) {
  for (const conflict of profile.conflicts || []) {
    const padded = createCanonicalText(`${conflict.label || ''} ${(conflict.values || []).join(' ')}`).padded;
    if (!conflict.resolved && requirementInPadded(padded, req, false)) {
      return conflict;
    }
  }
  return null;
}

export function matchCandidateEvidence(profile, opportunityAnalysis, { now = new Date() } = {}) {
  const rejectedSources = [];
  if (!profile || typeof profile !== 'object') {
    return {
      items: [],
      conflicts: [],
      tenure: { totalMonths: 0, totalYears: 0, hasOverlap: false, parsedPeriods: 0 },
      rejectedSources: [{ reason: 'Missing candidate profile.' }],
    };
  }
  if (profile.sourceType === 'ai_generated' || profile.generatedFromJob === true) {
    rejectedSources.push({
      reason: 'Previously AI-generated or job-tailored CVs cannot be used as verified factual candidate sources.',
    });
    return {
      items: opportunityAnalysis.requirements.map(req => ({
        requirementId: req.id,
        key: req.key,
        label: req.label,
        category: req.category,
        classification: req.classification,
        priority: req.priority,
        priorityScore: req.priorityScore,
        priorityReason: req.priorityReason,
        legacyPriority: req.legacyPriority,
        evidenceState: 'unsupported',
        evidenceLevel: 'none',
        legacyStatus: 'missing',
        sources: [],
        source: '',
        context: '',
        experienceId: null,
        duration: req.duration,
        documentedYears: null,
        maxEmploymentSpanYears: null,
        constraintStatus: null,
        constraintNote: '',
        gapReason: 'Unverified source rejected: AI-generated CV is not an approved factual source.',
      })),
      conflicts: [],
      tenure: { totalMonths: 0, totalYears: 0, hasOverlap: false, parsedPeriods: 0 },
      rejectedSources,
    };
  }

  const expIndex = buildExperienceIndex(profile);
  const tenure = calculateVerifiedTenure(profile.experiences || [], now);
  const declared = profile.declaredSkills || [];
  const knowledge = profile.knowledge || [];
  const exposure = profile.nonProfessionalExposure || [];
  const compiledByKey = new Map(COMPILED_REQUIREMENTS.map(r => [r.key, r]));

  const items = opportunityAnalysis.requirements.map(req => {
    const expMatches = findMatchingExperiences(expIndex, req);
    const projectMatches = findProjectMatches(profile, req);
    const eduMatches = findEducationMatches(profile, req, now);
    const certMatches = findCertificationMatches(profile, req);
    const langMatches = findLanguageMatches(profile, req);
    const skillMatch = findSkillGroupMatch(profile, req);
    const unresolvedConflict = findConflictFor(profile, req);

    const declaration = declared.find(item => item.key === req.key || requirementInText(`${item.label} ${(item.aliases || []).join(' ')}`, req));
    const learned = knowledge.find(item => item.key === req.key || requirementInText(`${item.label} ${(item.aliases || []).join(' ')}`, req));
    const contextual = exposure.find(item => item.key === req.key || requirementInText(`${item.label} ${(item.aliases || []).join(' ')}`, req));

    const fullSpanPeriods = [];
    const verifiedTechPeriods = [];
    let explicitSubMonthsTotal = 0;
    let hasExplicitSubDuration = false;

    for (const m of expMatches) {
      const exp = m.experience;
      const expPeriod = parseExperiencePeriod(exp.dates, now);
      const explicitPeriodStr = exp.techPeriods?.[req.key];
      if (explicitPeriodStr) {
        const parsedTechPeriod = parseExperiencePeriod(explicitPeriodStr, now);
        if (parsedTechPeriod) verifiedTechPeriods.push(parsedTechPeriod);
      }
      const subMonths = detectExplicitSubDurationMonths(exp, req);
      if (subMonths !== null) {
        hasExplicitSubDuration = true;
        explicitSubMonthsTotal += subMonths;
        if (expPeriod) {
          const cappedEnd = Math.min(expPeriod[1], expPeriod[0] + Math.max(0, Math.ceil(subMonths) - 1));
          fullSpanPeriods.push([expPeriod[0], cappedEnd]);
        }
      } else if (expPeriod) {
        fullSpanPeriods.push(expPeriod);
      }
    }

    const maxEmploymentSpanMonths = unionMonths(fullSpanPeriods);
    const maxEmploymentSpanYears = expMatches.length
      ? (hasExplicitSubDuration && !fullSpanPeriods.length
          ? Math.round((explicitSubMonthsTotal / 12) * 10) / 10
          : Math.round((maxEmploymentSpanMonths / 12) * 10) / 10)
      : null;

    const verifiedTechYears = verifiedTechPeriods.length
      ? Math.round((unionMonths(verifiedTechPeriods) / 12) * 10) / 10
      : (hasExplicitSubDuration && expMatches.length === 1
          ? Math.round((explicitSubMonthsTotal / 12) * 10) / 10
          : null);

    const sources = [];
    for (const m of expMatches) {
      sources.push({
        sourceId: m.experience.id || `exp_${canonical(m.experience.company)}`,
        kind: 'professional_experience',
        sourceLabel: m.sourceLabel,
        excerpt: `${m.experience.company} - ${m.experience.role} (${m.experience.dates})`,
      });
    }
    for (const p of projectMatches) sources.push(p);
    for (const e of eduMatches) sources.push(e);
    for (const c of certMatches) sources.push(c);
    for (const l of langMatches) sources.push(l);
    if (skillMatch && !expMatches.length) sources.push(skillMatch);

    let evidenceState = 'unsupported';
    let evidenceLevel = 'none';
    let legacyStatus = 'missing';
    let constraintStatus = null;
    let constraintNote = '';
    let gapReason = '';

    if (unresolvedConflict) {
      evidenceState = 'conflicting';
      evidenceLevel = 'declared';
      legacyStatus = 'declared';
      gapReason = `Unresolved factual conflict: ${unresolvedConflict.label}.`;
    } else if (req.expectedEvidenceType === 'education') {
      const completedExact = eduMatches.find(e => !e.inProgress && e.exactBachelor);
      const completedTech = eduMatches.find(e => !e.inProgress && !e.exactBachelor);
      const ongoing = eduMatches.find(e => e.inProgress);
      if (completedExact) {
        evidenceState = 'direct';
        evidenceLevel = 'academic_study';
        legacyStatus = 'professional';
      } else if (completedTech) {
        evidenceState = 'partial';
        evidenceLevel = 'academic_study';
        legacyStatus = 'declared';
        gapReason = 'Higher education technology degree completed; formal equivalence to a US Bachelor degree is not asserted.';
      } else if (ongoing) {
        evidenceState = 'partial';
        evidenceLevel = 'academic_study';
        legacyStatus = 'knowledge';
        gapReason = 'Academic qualification is currently in progress, not completed.';
      } else {
        gapReason = 'Requested academic qualification is not verified in candidate education records.';
      }
    } else if (req.expectedEvidenceType === 'language' && (langMatches.length || expMatches.length)) {
      evidenceState = 'direct';
      evidenceLevel = 'production_professional';
      legacyStatus = 'professional';
    } else if (req.expectedEvidenceType === 'certification') {
      if (certMatches.length) {
        evidenceState = 'direct';
        evidenceLevel = 'production_professional';
        legacyStatus = 'professional';
      } else {
        gapReason = 'Certification is not present in verified candidate credentials.';
      }
    } else if (expMatches.length) {
      evidenceLevel = 'production_professional';
      legacyStatus = 'professional';
      if (req.duration) {
        if (verifiedTechYears !== null && verifiedTechYears >= req.duration.minimumYears) {
          evidenceState = 'direct';
          constraintStatus = 'met';
          constraintNote = `Explicitly verified ${req.label} usage (~${verifiedTechYears} years) covers the requested ${req.duration.minimumYears}+ years.`;
        } else {
          evidenceState = 'partial';
          constraintStatus = 'unverified';
          if (verifiedTechYears !== null) {
            constraintNote = `Documented ${req.label} usage is ~${verifiedTechYears} years; requested ${req.duration.minimumYears}+ years is not met.`;
          } else if (maxEmploymentSpanYears !== null && maxEmploymentSpanYears < req.duration.minimumYears) {
            constraintNote = `Employment span mentioning ${req.label} is at most ~${maxEmploymentSpanYears} years (total career ~${tenure.totalYears} years); requested ${req.duration.minimumYears}+ years is not confirmed.`;
          } else {
            constraintNote = `${req.label} appears in employment history (span up to ~${maxEmploymentSpanYears ?? 0} years), but technology-specific duration is not independently verified to confirm ${req.duration.minimumYears}+ years.`;
          }
          gapReason = constraintNote;
        }
      } else {
        evidenceState = 'direct';
      }
    } else if (projectMatches.length) {
      const hasCommercial = projectMatches.some(p => !p.isPersonal);
      evidenceState = hasCommercial ? 'direct' : 'partial';
      evidenceLevel = hasCommercial ? 'production_professional' : 'personal_project';
      legacyStatus = hasCommercial ? 'professional' : 'declared';
      if (!hasCommercial) {
        gapReason = 'Supported through a personal project only; commercial production experience is not verified.';
      }
    } else if (skillMatch && !EXACT_ONLY.has(req.key) && !STRICT_TECH_KEYS.has(req.key)) {
      evidenceState = 'partial';
      evidenceLevel = 'listed_skill';
      legacyStatus = 'declared';
      gapReason = 'Listed in candidate skill groups without detailed role bullet attribution.';
    } else if (declaration) {
      evidenceState = 'needs_confirmation';
      evidenceLevel = 'declared';
      legacyStatus = 'declared';
      sources.push({ sourceId: `declared_${req.key}`, kind: 'declared', sourceLabel: declaration.source || 'Self-declared', excerpt: declaration.context || declaration.label });
      gapReason = 'Declared skill requires explicit context or confirmation.';
    } else if (learned) {
      evidenceState = 'needs_confirmation';
      evidenceLevel = 'academic_study';
      legacyStatus = 'knowledge';
      sources.push({ sourceId: `knowledge_${req.key}`, kind: 'knowledge', sourceLabel: learned.source || 'Study notes', excerpt: learned.context || learned.label });
      gapReason = 'Studied knowledge only — not verified production experience.';
    } else if (contextual) {
      evidenceState = 'needs_confirmation';
      evidenceLevel = 'declared';
      legacyStatus = 'declared';
      sources.push({ sourceId: `exposure_${req.key}`, kind: 'exposure', sourceLabel: contextual.source || 'Non-professional exposure', excerpt: contextual.context || contextual.label });
      gapReason = 'Non-professional exposure only — requires confirmation.';
    } else if (!STRICT_TECH_KEYS.has(req.key) && req.transferableFrom?.length) {
      const transferableSources = [];
      for (const siblingKey of req.transferableFrom) {
        const siblingReq = compiledByKey.get(siblingKey);
        if (!siblingReq) continue;
        const siblingExp = findMatchingExperiences(expIndex, siblingReq);
        if (siblingExp.length) {
          transferableSources.push({
            sourceId: siblingExp[0].experience.id || `exp_${siblingKey}`,
            kind: 'transferable_experience',
            sourceLabel: siblingExp[0].sourceLabel,
            excerpt: `${siblingReq.label} at ${siblingExp[0].experience.company} (${siblingExp[0].experience.role})`,
          });
        }
      }
      if (transferableSources.length) {
        evidenceState = req.key === 'technical leadership' ? 'partial' : 'transferable';
        evidenceLevel = 'production_professional';
        legacyStatus = 'declared';
        sources.push(...transferableSources);
        gapReason = req.key === 'technical leadership'
          ? 'Partial evidence via technical mentoring, code reviews, and architecture collaboration; formal organizational leadership is not verified.'
          : `Transferable verified evidence via ${transferableSources.map(s => s.excerpt).slice(0, 2).join('; ')}.`;
      } else {
        gapReason = 'No verified evidence found in approved candidate sources.';
      }
    } else {
      gapReason = 'No verified evidence found in approved candidate sources.';
    }

    const primarySource = sources[0];
    return {
      requirementId: req.id,
      key: req.key,
      label: declaration && evidenceState === 'needs_confirmation' ? declaration.label : req.label,
      category: req.category,
      classification: req.classification,
      priority: req.priority,
      priorityScore: req.priorityScore,
      priorityReason: req.priorityReason,
      legacyPriority: req.legacyPriority,
      alternativeGroupId: req.alternativeGroupId || null,
      alternativeOptions: req.alternativeOptions || null,
      confidence: req.confidence,
      unclassified: Boolean(req.unclassified),
      needsReview: Boolean(req.needsReview),
      evidenceState,
      evidenceLevel,
      legacyStatus,
      sources,
      source: primarySource?.sourceLabel || '',
      context: expMatches.length
        ? `${expMatches[0].experience.company} - ${expMatches[0].experience.role}`
        : primarySource?.excerpt || '',
      experienceId: expMatches[0]?.experience.id || null,
      duration: req.duration,
      documentedYears: verifiedTechYears,
      maxEmploymentSpanYears,
      constraintStatus,
      constraintNote,
      gapReason,
    };
  });

  const byKey = new Map(items.map(i => [i.key, i]));
  for (const group of opportunityAnalysis.alternativeGroups || []) {
    const supportedOption = group.keys.map(k => byKey.get(k)).find(item => item && item.evidenceState === 'direct');
    if (!supportedOption) continue;
    for (const key of group.keys) {
      const sibling = byKey.get(key);
      if (sibling && sibling.key !== supportedOption.key && sibling.evidenceState === 'unsupported') {
        sibling.satisfiedByAlternative = supportedOption.label;
        sibling.gapReason = `Alternative requirement group "${group.label}" is satisfied via ${supportedOption.label}.`;
      }
    }
  }

  return {
    items,
    conflicts: (profile.conflicts || []).map(conflict => ({ ...conflict })),
    tenure,
    rejectedSources,
  };
}

/**
 * Extracts verified professional capabilities directly from candidate employment history
 * (intro, bullets, tags, tech), education, and projects — even when omitted from top-level skillGroups.
 * Returns an approved evidence inventory with stable IDs for evidence-constrained CV composition (N01).
 */
export function buildApprovedEvidenceInventory(profile, opportunityAnalysis, evidenceMatches, { now = new Date() } = {}) {
  const inventory = [];
  if (!profile || profile.sourceType === 'ai_generated' || profile.generatedFromJob === true) {
    return inventory;
  }

  const expIndex = buildExperienceIndex(profile);
  const fullExpText = (profile.experiences || [])
    .flatMap(e => [e.role, e.intro, ...(e.tech || []), ...(e.bullets || []).map(b => `${b.text || ''} ${(b.tags || []).join(' ')}`)])
    .join('\n');
  const fullExpPadded = createCanonicalText(fullExpText).padded;

  const matchedReqKeys = new Set((opportunityAnalysis?.requirements || []).map(r => r.key));
  const reqScoreByKey = new Map((opportunityAnalysis?.requirements || []).map(r => [r.key, r.priorityScore || 50]));

  // 1. Verified professional competencies across all experiences (both opportunity-matched and high-signal profile differentiators).
  const seenKeys = new Set();
  for (const req of COMPILED_REQUIREMENTS) {
    if (req.key === 'requirements' || req.category === 'education' || req.category === 'languages') continue;
    if (seenKeys.has(req.key)) continue;
    const matchedExps = findMatchingExperiences(expIndex, req);
    if (!matchedExps.length) continue;

    // Require either direct match in opportunity OR strong architectural/distributed/AI/collaboration differentiator.
    const inOpp = matchedReqKeys.has(req.key);
    const isStrongDifferentiator = [
      'clean architecture', 'ddd', 'kafka', 'rabbitmq', 'masstransit', 'legacy modernization',
      'code review', 'observability', 'ai-assisted development', 'mentoring', 'technical documentation',
    ].includes(req.key);
    if (!inOpp && !isStrongDifferentiator) continue;

    seenKeys.add(req.key);
    const sourceRefs = matchedExps.map(m => ({
      sourceId: m.experience.id || `exp_${canonical(m.experience.company)}`,
      label: `${m.experience.company} (${m.experience.role})`,
    }));

    inventory.push({
      id: `ev_skill_${req.key.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      kind: 'professional_competency',
      key: req.key,
      label: req.label,
      category: req.category || 'general',
      scope: 'professional',
      opportunityRelevant: inOpp,
      relevanceScore: inOpp ? (reqScoreByKey.get(req.key) || 60) + 20 : 35,
      sources: sourceRefs,
    });
  }

  // Also include directly matched dynamic/uncataloged professional items (e.g., Viscometry).
  for (const item of evidenceMatches?.items || []) {
    if (item.evidenceState !== 'direct' || item.evidenceLevel !== 'production_professional' || seenKeys.has(item.key)) continue;
    seenKeys.add(item.key);
    inventory.push({
      id: `ev_dyn_${item.key.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      kind: 'professional_competency',
      key: item.key,
      label: item.label,
      category: item.category || 'domain',
      scope: 'professional',
      opportunityRelevant: true,
      relevanceScore: (item.priorityScore || 60) + 20,
      sources: (item.sources || []).map(s => ({ sourceId: s.sourceId, label: s.excerpt })),
    });
  }

  // 2. Specific verified AI tooling in commercial experience (e.g. Claude Code, GitHub Copilot, human review).
  const aiTools = [];
  if (includesCanonicalPhrase(fullExpPadded, 'claude code')) aiTools.push('Claude Code');
  if (includesCanonicalPhrase(fullExpPadded, 'github copilot')) aiTools.push('GitHub Copilot');
  const hasHumanReview = /human\s+(?:code\s+)?review|human\s+oversight|validation\s+of\s+ai|review\s+and\s+validation/i.test(fullExpText);
  const aiRelevant = (opportunityAnalysis?.requirements || []).some(r => r.category === 'ai_engineering');
  if (aiTools.length) {
    const aiActivities = [];
    if (/refactor/i.test(fullExpText)) aiActivities.push('refactoring');
    if (/test\s+creation|unit\s+test|automated\s+test/i.test(fullExpText)) aiActivities.push('test creation');
    if (/navigation|codebase/i.test(fullExpText)) aiActivities.push('codebase navigation');
    inventory.push({
      id: 'ev_ai_workflow',
      kind: 'ai_workflow',
      key: 'ai_workflow',
      label: aiTools.join(' and '),
      tools: aiTools,
      activities: aiActivities,
      hasHumanReview,
      category: 'ai_engineering',
      scope: 'professional',
      opportunityRelevant: aiRelevant,
      relevanceScore: aiRelevant ? 95 : 40,
      sources: expIndex.filter(e => /claude\s+code|github\s+copilot/i.test(e.fullPadded)).map(m => ({ sourceId: m.experience.id, label: m.experience.company })),
    });
  }

  // 3. Verified international engineering collaboration.
  if (/\b(?:international|us-based|global)\s+(?:engineering\s+)?teams?\b|collaborat(?:e|ing|ion)\s+with\s+(?:an?\s+)?(?:international|us-based)/i.test(fullExpText)) {
    inventory.push({
      id: 'ev_international_collab',
      kind: 'collaboration',
      key: 'international_collaboration',
      label: 'international engineering teams',
      category: 'leadership',
      scope: 'professional',
      opportunityRelevant: true,
      relevanceScore: 62,
      sources: expIndex.filter(e => /international|us-based|global/.test(e.fullPadded)).map(m => ({ sourceId: m.experience.id, label: m.experience.company })),
    });
  }

  // 4. Verified personal/professional projects (explicitly scoped!).
  for (const project of profile.projects || []) {
    const projPadded = createCanonicalText(`${project.name} ${project.summary} ${(project.tech || []).join(' ')}`).padded;
    const matchedReqs = (opportunityAnalysis?.requirements || []).filter(r => requirementInPadded(projPadded, r, true));
    if (!matchedReqs.length) continue;
    inventory.push({
      id: `ev_proj_${(project.id || canonical(project.name)).replace(/[^a-z0-9]+/g, '_')}`,
      kind: 'project',
      key: project.id || canonical(project.name),
      label: project.name,
      projectType: project.type === 'professional' ? 'professional' : 'personal',
      category: matchedReqs[0].category || 'general',
      scope: project.type === 'professional' ? 'professional' : 'personal_project',
      opportunityRelevant: true,
      relevanceScore: 68,
      sources: [{ sourceId: project.id || project.name, label: project.source || 'Verified Project' }],
    });
  }

  // 5. Verified relevant ongoing or specialized education (preserving exact completion status).
  for (const edu of profile.education || []) {
    const inProgress = isEducationInProgress(edu, now);
    const eduText = `${edu.course || ''} ${edu.note || ''}`;
    const aiEdu = /ai|artificial\s+intelligence|intelig[eê]ncia\s+artificial/i.test(eduText);
    const swEdu = /software\s+engineering|engenharia\s+de\s+software|architecture|computer\s+science/i.test(eduText);
    if (!inProgress && !aiEdu) continue;
    if (!aiEdu && !swEdu) continue;
    inventory.push({
      id: `ev_edu_${canonical(edu.course || '').slice(0, 32).replace(/[^a-z0-9]+/g, '_')}`,
      kind: 'education',
      key: canonical(edu.course || ''),
      label: edu.course,
      inProgress,
      category: 'education',
      scope: 'academic',
      opportunityRelevant: aiEdu ? aiRelevant || swEdu : swEdu,
      relevanceScore: aiEdu && aiRelevant ? 82 : 55,
      sources: [{ sourceId: `edu_${canonical(edu.course || '')}`, label: `${edu.course} (${edu.dates || ''})` }],
    });
  }

  return inventory.sort((a, b) => b.relevanceScore - a.relevanceScore || a.id.localeCompare(b.id));
}

export function getRequirementCatalogItem(key) {
  return REQUIREMENTS_BY_KEY.get(key) || null;
}
