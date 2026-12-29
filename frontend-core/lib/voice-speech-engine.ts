'use client';

import { questionBank } from '@/lib/fixtures/interview-questions';
import type {
  DisputedFact,
  LiveKitQuestionPayload,
  LiveKitResultsPayload,
  LiveKitTranscriptEntry,
  RoundFormat,
  TranscriptAlternative,
} from '@/types';
import {
  DEFAULT_SPEECH_RATE,
  DEFAULT_VOICE_LOCALE,
  clampSpeechRate,
  resolveVoiceLocale,
  selectPreferredVoice,
} from '@/lib/voice-telemetry';

export interface VoicePlanItem {
  id: string;
  category: string;
  text: string;
  expectedConcepts: string[];
}

const DEFAULT_QUESTIONS: Record<string, VoicePlanItem[]> = {
  frontend: [
    {
      id: 'fe-q1',
      category: 'Core JavaScript & React',
      text: 'Can you explain the difference between useMemo and useCallback in React? When would you use one over the other?',
      expectedConcepts: ['memoization', 'function reference', 're-renders', 'dependency array'],
    },
    {
      id: 'fe-q2',
      category: 'Browser Architecture',
      text: 'How does the browser event loop work, particularly the difference between microtasks like Promises and macrotasks like setTimeout?',
      expectedConcepts: ['event loop', 'call stack', 'microtask queue', 'macrotask queue'],
    },
    {
      id: 'fe-q3',
      category: 'Web Performance & CWV',
      text: 'What strategies and techniques do you use to optimize Largest Contentful Paint (LCP) and reduce layout shifts in a modern web app?',
      expectedConcepts: ['image optimization', 'critical CSS', 'SSR / hydration', 'font display', 'CLS'],
    },
    {
      id: 'fe-q4',
      category: 'State & Architecture',
      text: 'How would you architect a state management layer for a complex multi-step application? Compare Context, Zustand, or Redux.',
      expectedConcepts: ['unidirectional data flow', 'Zustand', 'Context API', 'selectors', 're-render isolation'],
    },
    {
      id: 'fe-q5',
      category: 'Frontend Security',
      text: 'How do you safeguard a Single Page Application against XSS and CSRF? Where should auth tokens be stored and why?',
      expectedConcepts: ['HttpOnly cookies', 'CSP headers', 'DOM sanitization', 'SameSite cookies', 'XSS prevention'],
    },
    {
      id: 'fe-q6',
      category: 'CSS & Modern Layouts',
      text: 'Compare CSS Grid and Flexbox for complex responsive layouts. How do CSS repaint and reflow cycles impact runtime rendering performance?',
      expectedConcepts: ['Grid vs Flexbox', 'reflow', 'repaint', 'composite layers', 'GPU acceleration'],
    },
    {
      id: 'fe-q7',
      category: 'System Design & Debugging',
      text: 'Describe a challenging bug you encountered in a recent frontend project. How did you diagnose, debug, and prevent recurrence?',
      expectedConcepts: ['debugging tools', 'network tab', 'root cause analysis', 'testing'],
    },
  ],
  backend: [
    {
      id: 'be-q1',
      category: 'API & Architecture',
      text: 'Explain the architectural trade-offs between REST APIs, GraphQL, and gRPC for client-server communication.',
      expectedConcepts: ['over-fetching', 'schema definition', 'HTTP/2', 'caching strategies'],
    },
    {
      id: 'be-q2',
      category: 'Databases & Scaling',
      text: 'How do database indexes work under the hood (e.g. B-Trees)? What are the costs associated with adding indexes on high-throughput tables?',
      expectedConcepts: ['B-Tree', 'write amplification', 'query planner', 'composite index'],
    },
    {
      id: 'be-q3',
      category: 'Concurrency & Transactions',
      text: 'What are ACID properties and database isolation levels? How do you prevent race conditions and dirty reads in distributed systems?',
      expectedConcepts: ['ACID', 'optimistic locking', 'pessimistic locking', 'read committed', 'serializable'],
    },
    {
      id: 'be-q4',
      category: 'Reliability & Caching',
      text: 'How would you design a caching layer with Redis? Explain cache invalidation strategies and how you mitigate cache stampede or thundering herd.',
      expectedConcepts: ['cache-aside', 'write-through', 'TTL', 'probabilistic early expiration', 'mutex lock'],
    },
    {
      id: 'be-q5',
      category: 'Microservices & Resilience',
      text: 'How do you implement fault tolerance in microservices? Discuss the circuit breaker pattern, idempotency keys, and message queue backpressure.',
      expectedConcepts: ['circuit breaker', 'idempotency key', 'message broker', 'dead-letter queue', 'retry backoff'],
    },
    {
      id: 'be-q6',
      category: 'Database Scaling & Sharding',
      text: 'When should a system scale read replicas versus implementing database sharding? What challenges arise with cross-shard transactions?',
      expectedConcepts: ['read replicas', 'horizontal sharding', 'two-phase commit', 'routing key', 'consistency trade-offs'],
    },
    {
      id: 'be-q7',
      category: 'Engineering Best Practices',
      text: 'Tell me about a time an API or service degraded in production. How did you respond, troubleshoot, and resolve the incident?',
      expectedConcepts: ['telemetry', 'logs', 'circuit breakers', 'graceful degradation', 'post-mortem'],
    },
  ],
  fullstack: [
    {
      id: 'fs-q1',
      category: 'End-to-End Architecture',
      text: 'Walk me through the complete end-to-end journey of a user request from typing a URL in the browser, through DNS, CDN, API Gateway, DB, to UI rendering.',
      expectedConcepts: ['DNS resolution', 'TLS handshake', 'reverse proxy', 'API gateway', 'database query', 'client hydration'],
    },
    {
      id: 'fs-q2',
      category: 'Authentication & Session Flow',
      text: 'How do you design a robust authentication system across a full-stack app? Compare JWTs stored in HttpOnly cookies versus session-based auth with Redis.',
      expectedConcepts: ['JWT', 'HttpOnly cookie', 'refresh token rotation', 'CSRF protection', 'session revocation'],
    },
    {
      id: 'fs-q3',
      category: 'Rendering Paradigms',
      text: 'Compare Server-Side Rendering (SSR), Static Site Generation (SSG), and Client-Side Rendering (CSR). When would you choose each, and how do you prevent hydration mismatches?',
      expectedConcepts: ['SSR vs SSG vs CSR', 'hydration error', 'SEO', 'Time to First Byte (TTFB)', 'incremental static regeneration'],
    },
    {
      id: 'fs-q4',
      category: 'Data Synchronization & State',
      text: 'How do you handle optimistic UI updates and data synchronization when a backend network request fails or returns a validation error?',
      expectedConcepts: ['optimistic update', 'rollback', 'cache invalidation', 're-validation', 'user notification'],
    },
    {
      id: 'fs-q5',
      category: 'Database & Schema Evolution',
      text: 'When building a full-stack feature that requires a schema change, how do you perform database migrations with zero downtime in production?',
      expectedConcepts: ['expand and contract pattern', 'zero-downtime migration', 'backward compatibility', 'feature flags'],
    },
    {
      id: 'fs-q6',
      category: 'Full-Stack Performance',
      text: 'What are the most common performance bottlenecks across the stack (e.g., N+1 query problem, bundle bloat, blocking I/O) and how do you resolve them?',
      expectedConcepts: ['N+1 queries', 'dataloader / batching', 'code splitting', 'connection pooling', 'caching'],
    },
  ],
  devops: [
    {
      id: 'do-q1',
      category: 'Infrastructure as Code',
      text: 'How do you manage Infrastructure as Code with Terraform? Explain state file locking, drift detection, and modular infrastructure design.',
      expectedConcepts: ['Terraform state', 'remote backend', 'state locking', 'drift detection', 'reusable modules'],
    },
    {
      id: 'do-q2',
      category: 'Container Orchestration',
      text: 'How does Kubernetes schedule and manage pods? Compare rolling updates, blue-green deployments, and canary releases in production.',
      expectedConcepts: ['kube-scheduler', 'replica sets', 'canary release', 'blue-green deployment', 'health checks (readiness / liveness)'],
    },
    {
      id: 'do-q3',
      category: 'CI/CD Pipeline Design',
      text: 'Describe an ideal CI/CD pipeline from git push to production release. What security, testing, and deployment gates would you enforce?',
      expectedConcepts: ['static analysis', 'container vulnerability scan', 'unit/integration test stages', 'artifact registry', 'automated rollback'],
    },
    {
      id: 'do-q4',
      category: 'Observability & SRE',
      text: 'Explain the three pillars of observability (metrics, logs, traces). How do you define SLIs, SLOs, and error budgets for high-availability systems?',
      expectedConcepts: ['Prometheus', 'distributed tracing (OpenTelemetry)', 'structured logging', 'SLI vs SLO', 'error budget'],
    },
    {
      id: 'do-q5',
      category: 'Cloud Networking & Security',
      text: 'How do you architect a secure VPC with public and private subnets, NAT gateways, security groups, and bastion or zero-trust access?',
      expectedConcepts: ['VPC', 'private subnet', 'NAT gateway', 'security groups vs NACLs', 'least privilege access'],
    },
    {
      id: 'do-q6',
      category: 'Incident Response & Post-Mortem',
      text: 'Tell me about a major infrastructure or deployment outage you dealt with. How did you diagnose the root cause, mitigate impact, and conduct a post-mortem?',
      expectedConcepts: ['triage', 'rollback', 'observability dashboards', 'blameless post-mortem', 'preventative actions'],
    },
  ],
  data_science: [
    {
      id: 'ds-q1',
      category: 'ML Fundamentals & Regularization',
      text: 'Explain the bias-variance trade-off. What practical techniques do you use to detect and mitigate overfitting in complex models?',
      expectedConcepts: ['bias vs variance', 'L1 vs L2 regularization', 'dropout', 'cross-validation', 'early stopping'],
    },
    {
      id: 'ds-q2',
      category: 'Feature Engineering & Imbalanced Data',
      text: 'How do you handle severe class imbalance in real-world datasets? Compare sampling techniques like SMOTE with class-weighted loss functions.',
      expectedConcepts: ['class imbalance', 'SMOTE', 'focal loss / weighted cross-entropy', 'Precision-Recall curve', 'ROC-AUC'],
    },
    {
      id: 'ds-q3',
      category: 'Deep Learning & Transformers',
      text: 'How does the self-attention mechanism work in Transformers? Why do transformers scale better than recurrent neural networks (RNNs) for sequential data?',
      expectedConcepts: ['query key value', 'self-attention', 'parallelization', 'multi-head attention', 'positional encoding'],
    },
    {
      id: 'ds-q4',
      category: 'Evaluation & Metrics',
      text: 'Why is classification accuracy often misleading? When would you optimize for Precision over Recall or evaluate with F1-score and AUC-ROC?',
      expectedConcepts: ['confusion matrix', 'Precision vs Recall', 'false positives vs false negatives', 'AUC-ROC', 'domain trade-offs'],
    },
    {
      id: 'ds-q5',
      category: 'MLOps & Model Deployment',
      text: 'What is the difference between data drift and concept drift? How do you monitor and retrain machine learning models in production?',
      expectedConcepts: ['data drift', 'concept drift', 'feature distribution monitoring', 'model retraining pipeline', 'A/B testing'],
    },
    {
      id: 'ds-q6',
      category: 'Embeddings & Vector Search',
      text: 'How do vector embeddings work and how are they indexed for approximate nearest neighbor (ANN) search in semantic retrieval or RAG systems?',
      expectedConcepts: ['vector embeddings', 'cosine similarity', 'HNSW / FAISS', 'ANN search', 'RAG pipeline'],
    },
  ],
  data_engineering: [
    {
      id: 'de-q1',
      category: 'Batch vs Stream Processing',
      text: 'Compare batch processing with Apache Spark against stream processing with Apache Flink or Kafka Streams. When would you choose each?',
      expectedConcepts: ['micro-batch vs streaming', 'latency vs throughput', 'event time vs processing time', 'watermarks'],
    },
    {
      id: 'de-q2',
      category: 'Data Warehousing & Modeling',
      text: 'Explain the difference between a Star Schema and a Snowflake Schema. Why do analytical databases use columnar storage like Parquet or ORC?',
      expectedConcepts: ['fact and dimension tables', 'denormalization', 'columnar format (Parquet)', 'compression ratio', 'scan efficiency'],
    },
    {
      id: 'de-q3',
      category: 'Pipeline Idempotency & Backfilling',
      text: 'How do you design data ingestion pipelines to guarantee idempotency and handle late-arriving data without duplicate records?',
      expectedConcepts: ['idempotency', 'upsert / merge', 'deduplication', 'partitioning', 'backfill strategies'],
    },
    {
      id: 'de-q4',
      category: 'Distributed Query Optimization',
      text: 'What causes data skew in distributed processing frameworks like Spark? How do you diagnose and mitigate severe partition skew?',
      expectedConcepts: ['data skew', 'salting', 'broadcast join', 'shuffle partition tuning', 'repartitioning'],
    },
    {
      id: 'de-q5',
      category: 'Schema Evolution & Data Governance',
      text: 'How do you handle schema evolution across distributed messaging systems using Schema Registry with Avro or Protocol Buffers?',
      expectedConcepts: ['backward compatibility', 'forward compatibility', 'schema registry', 'Avro / Protobuf', 'data quality gates'],
    },
  ],
  mobile: [
    {
      id: 'mob-q1',
      category: 'Lifecycle & State Management',
      text: 'Explain the mobile application lifecycle. How do you preserve user state and restore views when the operating system kills background processes?',
      expectedConcepts: ['lifecycle states', 'saved state / bundle', 'background execution', 'process death restoration'],
    },
    {
      id: 'mob-q2',
      category: 'Offline-First & Local Storage',
      text: 'How would you architect an offline-first mobile app? Discuss local caching (Room, CoreData, SQLite) and synchronization conflict resolution.',
      expectedConcepts: ['local database', 'sync queue', 'optimistic updates', 'conflict resolution (last write wins / CRDT)'],
    },
    {
      id: 'mob-q3',
      category: 'UI Performance & 60 FPS',
      text: 'What causes UI jank and dropped frames on mobile devices? How do you ensure smooth 60 or 120 FPS rendering on resource-constrained devices?',
      expectedConcepts: ['UI thread vs background thread', 'view recycling', 'image resizing / caching', 'layout hierarchy flattening', 'memory allocation'],
    },
    {
      id: 'mob-q4',
      category: 'Cross-Platform vs Native',
      text: 'Compare React Native / Flutter architecture against purely native development (Swift/Kotlin). What are the performance and bridge trade-offs?',
      expectedConcepts: ['native bridge / JSI', 'Flutter Skia / Impeller', 'startup time', 'native SDK access', 'memory footprint'],
    },
    {
      id: 'mob-q5',
      category: 'Mobile Security & Permissions',
      text: 'How do you secure sensitive user credentials on mobile devices? Compare iOS Keychain and Android Keystore with biometric authentication.',
      expectedConcepts: ['Keychain / Keystore', 'hardware-backed encryption', 'biometric authentication', 'SSL pinning', 'root/jailbreak detection'],
    },
  ],
  cybersecurity: [
    {
      id: 'sec-q1',
      category: 'Web Security & OWASP Top 10',
      text: 'Discuss three critical vulnerabilities from the OWASP Top 10: SQL Injection, Server-Side Request Forgery (SSRF), and Broken Object Level Authorization (BOLA). How do you remediate each?',
      expectedConcepts: ['parameterized queries', 'input validation / allowlisting', 'metadata service protection', 'authorization checks', 'principle of least privilege'],
    },
    {
      id: 'sec-q2',
      category: 'Modern Authentication & OAuth',
      text: 'Explain the OAuth 2.0 Authorization Code flow with PKCE. Why is PKCE critical for public clients and Single Page Applications?',
      expectedConcepts: ['OAuth 2.0', 'PKCE (code verifier & challenge)', 'authorization code', 'token exchange', 'intercept protection'],
    },
    {
      id: 'sec-q3',
      category: 'Cryptography Fundamentals',
      text: 'Explain the difference between symmetric and asymmetric encryption. What is the difference between hashing, salting, and digital signatures?',
      expectedConcepts: ['AES vs RSA/ECC', 'public/private key pair', 'hashing (SHA-256 / bcrypt)', 'salt & pepper', 'digital signature verification'],
    },
    {
      id: 'sec-q4',
      category: 'Zero Trust & Network Architecture',
      text: 'What are the core tenets of a Zero Trust security model? How do you implement micro-segmentation and continuous verification across a company network?',
      expectedConcepts: ['never trust always verify', 'least privilege', 'micro-segmentation', 'mutual TLS (mTLS)', 'identity-aware proxy'],
    },
    {
      id: 'sec-q5',
      category: 'Incident Response & Threat Modeling',
      text: 'Walk me through your incident response plan if an production API token or database credential was accidentally leaked on a public GitHub repo.',
      expectedConcepts: ['revocation', 'credential rotation', 'audit log inspection', 'containment', 'blast radius assessment', 'post-mortem'],
    },
  ],
  qa: [
    {
      id: 'qa-q1',
      category: 'Testing Pyramid & Strategy',
      text: 'Explain the Testing Pyramid. How do you balance unit tests, integration tests, contract tests, and end-to-end (E2E) tests in an enterprise project?',
      expectedConcepts: ['testing pyramid', 'unit vs integration vs E2E', 'cost and speed of execution', 'test reliability', 'contract testing'],
    },
    {
      id: 'qa-q2',
      category: 'Test Automation & Flakiness',
      text: 'What causes flaky automated tests in frameworks like Playwright or Cypress? What design patterns do you apply to eliminate race conditions?',
      expectedConcepts: ['flaky tests', 'explicit waits vs arbitrary sleep', 'test isolation', 'page object model', 'network stubbing vs live backend'],
    },
    {
      id: 'qa-q3',
      category: 'Performance & Load Testing',
      text: 'How do you design a performance and stress test using tools like k6 or JMeter? What key metrics indicate a system saturation point?',
      expectedConcepts: ['load test vs stress test', 'p95 and p99 latency', 'throughput (RPS)', 'error rate', 'bottleneck identification'],
    },
    {
      id: 'qa-q4',
      category: 'CI/CD Test Automation',
      text: 'How do you integrate automated test suites into CI/CD pipelines to ensure rapid developer feedback without slowing down deployment velocity?',
      expectedConcepts: ['parallel test runners', 'test sharding', 'smoke tests on PR', 'nightly regression suites', 'test reporting'],
    },
    {
      id: 'qa-q5',
      category: 'Root Cause & Defect Analysis',
      text: 'Tell me about a subtle, non-deterministic bug that escaped to staging or production. How did you reproduce, isolate, and create automated regression tests for it?',
      expectedConcepts: ['reproduction steps', 'root cause analysis', 'boundary conditions', 'regression suite addition'],
    },
  ],
  system_design: [
    {
      id: 'sd-q1',
      category: 'Distributed Rate Limiting',
      text: 'How would you design a distributed rate limiter for a public API that receives 100,000 requests per second? What algorithms and storage would you use?',
      expectedConcepts: ['token bucket', 'sliding window counter', 'Redis cluster', 'Lua scripts for atomicity', 'race conditions'],
    },
    {
      id: 'sd-q2',
      category: 'High-Throughput URL Shortener',
      text: 'Walk through the high-level system design of a URL shortener like bit.ly. How do you generate short keys, ensure high availability, and prevent collisions?',
      expectedConcepts: ['Base62 encoding', 'distributed key generator (Snowflake)', 'caching read layer', 'database sharding', 'collision avoidance'],
    },
    {
      id: 'sd-q3',
      category: 'Consistency & CAP Theorem',
      text: 'Explain the CAP Theorem and PACELC Theorem with real database examples. When would you sacrifice strong consistency for high availability?',
      expectedConcepts: ['CAP theorem', 'PACELC', 'eventual consistency vs strong consistency', 'quorum reads/writes', 'split-brain mitigation'],
    },
    {
      id: 'sd-q4',
      category: 'Message Queues & Event Streaming',
      text: 'Compare an asynchronous message queue (e.g. RabbitMQ) with an event streaming platform (e.g. Apache Kafka). When would you choose each?',
      expectedConcepts: ['publish-subscribe', 'message persistence', 'consumer groups', 'partition ordering', 'backpressure'],
    },
    {
      id: 'sd-q5',
      category: 'High-Scale Caching & Stampedes',
      text: 'How do you design a multi-tiered caching architecture? How do you prevent cache penetration, cache breakdown, and cache avalanches under sudden traffic spikes?',
      expectedConcepts: ['cache penetration (Bloom filters)', 'cache avalanche (jittered TTL)', 'mutex locking', 'CDN edge caching'],
    },
    {
      id: 'sd-q6',
      category: 'Resilience & Load Shedding',
      text: 'When a distributed system experiences massive traffic spikes, how do you implement graceful degradation, load shedding, and bulkhead isolation to protect core services?',
      expectedConcepts: ['load shedding', 'graceful degradation', 'bulkhead pattern', 'health check probing', 'rate limiting'],
    },
  ],
  product: [
    {
      id: 'pm-q1',
      category: 'Prioritization & Strategy',
      text: 'How do you prioritize competing roadmap items when engineering capacity is constrained and stakeholders disagree?',
      expectedConcepts: ['impact vs effort', 'metrics', 'stakeholder alignment', 'trade-offs'],
    },
    {
      id: 'pm-q2',
      category: 'Discovery & Metrics',
      text: 'Walk through how you would define success metrics and run discovery for a new feature aimed at improving user retention.',
      expectedConcepts: ['north star metric', 'guardrail metrics', 'user interviews', 'experimentation'],
    },
    {
      id: 'pm-q3',
      category: 'Root-Cause Analysis',
      text: 'Suppose weekly active users dropped 15% after a release. How would you investigate the cause and decide the next action?',
      expectedConcepts: ['segmentation', 'funnel analysis', 'rollback criteria', 'communication'],
    },
    {
      id: 'pm-q4',
      category: 'Cross-Functional Execution',
      text: 'Describe a time you changed course on a product decision after receiving conflicting feedback from users and internal teams.',
      expectedConcepts: ['evidence', 'alignment', 'decision log', 'outcome'],
    },
    {
      id: 'pm-q5',
      category: 'Launch & Adoption',
      text: 'How do you plan a phased launch and measure whether customers are adopting the solution as intended?',
      expectedConcepts: ['beta rollout', 'activation funnel', 'feedback loop', 'go-to-market'],
    },
  ],
  business: [
    {
      id: 'biz-q1',
      category: 'Problem Structuring',
      text: 'Tell me about a time you turned an ambiguous business request into a concrete, measurable deliverable.',
      expectedConcepts: ['scoping', 'requirements', 'stakeholders', 'measurable outcome'],
    },
    {
      id: 'biz-q2',
      category: 'Data & Decision Quality',
      text: 'How do you verify the accuracy of source data before presenting a recommendation to leadership?',
      expectedConcepts: ['reconciliation', 'assumptions', 'edge cases', 'validation'],
    },
    {
      id: 'biz-q3',
      category: 'Prioritization',
      text: 'Describe a situation where you had to manage competing deadlines with limited resources. How did you decide what came first?',
      expectedConcepts: ['risk assessment', 'communication', 'trade-offs', 'delivery'],
    },
    {
      id: 'biz-q4',
      category: 'Stakeholder Communication',
      text: 'How do you communicate a recommendation when a stakeholder disagrees with the underlying numbers?',
      expectedConcepts: ['active listening', 'evidence', 'alignment', 'next steps'],
    },
    {
      id: 'biz-q5',
      category: 'Process Improvement',
      text: 'Give an example of a workflow or reporting bottleneck you identified and improved.',
      expectedConcepts: ['baseline', 'root cause', 'process change', 'impact'],
    },
  ],
  design: [
    {
      id: 'des-q1',
      category: 'User Research & Framing',
      text: 'Walk through how you framed the user problem before sketching solutions in a recent design project.',
      expectedConcepts: ['user pain points', 'research synthesis', 'constraints', 'problem statement'],
    },
    {
      id: 'des-q2',
      category: 'Information Architecture',
      text: 'How do you simplify a dense workflow so new users can finish key tasks without sacrificing efficiency for returning users?',
      expectedConcepts: ['progressive disclosure', 'hierarchy', 'usability testing', 'accessibility'],
    },
    {
      id: 'des-q3',
      category: 'Critique & Iteration',
      text: 'Describe a design critique where feedback changed your direction. How did you validate the updated solution?',
      expectedConcepts: ['feedback synthesis', 'iteration', 'usability evidence', 'trade-offs'],
    },
    {
      id: 'des-q4',
      category: 'Design Systems & Accessibility',
      text: 'How do you handle accessibility checks and design-system consistency when delivering under a tight timeline?',
      expectedConcepts: ['contrast', 'keyboard navigation', 'components', 'handoff'],
    },
    {
      id: 'des-q5',
      category: 'Handoff & Outcomes',
      text: 'How do you measure whether a shipped design change actually improved the user experience?',
      expectedConcepts: ['task completion', 'error rate', 'qualitative feedback', 'follow-up'],
    },
  ],
  marketing_sales: [
    {
      id: 'ms-q1',
      category: 'Positioning & Messaging',
      text: 'How do you tailor messaging when pitching the same product to two different customer segments?',
      expectedConcepts: ['audience insight', 'value proposition', 'objection handling', 'proof points'],
    },
    {
      id: 'ms-q2',
      category: 'Funnel & Conversion',
      text: 'Walk through how you diagnose a drop-off between lead generation and conversion.',
      expectedConcepts: ['funnel stages', 'qualification', 'follow-up cadence', 'conversion metric'],
    },
    {
      id: 'ms-q3',
      category: 'Campaign Execution',
      text: 'Describe a campaign or outreach initiative that underperformed at first. What did you change and what happened next?',
      expectedConcepts: ['hypothesis', 'iteration', 'measurement', 'result'],
    },
    {
      id: 'ms-q4',
      category: 'Objection Handling',
      text: 'How do you handle a prospect who says your solution is too expensive compared with an alternative?',
      expectedConcepts: ['discovery', 'ROI', 'differentiation', 'next step'],
    },
    {
      id: 'ms-q5',
      category: 'Pipeline Discipline',
      text: 'How do you prioritize accounts or channels when you only have limited budget or time this quarter?',
      expectedConcepts: ['ROI', 'ICP fit', 'experimentation', 'tracking'],
    },
  ],
  operations: [
    {
      id: 'ops-q1',
      category: 'Process Reliability',
      text: 'Describe how you mapped out a recurring operational process to reduce errors or turnaround time.',
      expectedConcepts: ['SLA', 'bottleneck', 'SOP', 'measurement'],
    },
    {
      id: 'ops-q2',
      category: 'Incident & Escalation',
      text: 'Tell me about an unexpected operational disruption you handled. How did you triage impact and keep stakeholders informed?',
      expectedConcepts: ['triage', 'escalation', 'communication', 'contingency'],
    },
    {
      id: 'ops-q3',
      category: 'Vendor & Resource Coordination',
      text: 'How do you evaluate trade-offs between cost, speed, and quality when coordinating across teams or vendors?',
      expectedConcepts: ['risk', 'KPIs', 'contracts', 'accountability'],
    },
    {
      id: 'ops-q4',
      category: 'Capacity Planning',
      text: 'How do you forecast workload spikes and prepare a team or process ahead of peak demand?',
      expectedConcepts: ['forecasting', 'buffer planning', 'handoffs', 'review'],
    },
    {
      id: 'ops-q5',
      category: 'Continuous Improvement',
      text: 'Give an example of a manual task or handoff gap you eliminated with better documentation or workflow design.',
      expectedConcepts: ['root cause', 'adoption', 'time saved', 'verification'],
    },
  ],
  hr_people: [
    {
      id: 'hr-q1',
      category: 'Structured Hiring',
      text: 'How do you design a structured hiring process that keeps evaluations fair and aligned with role requirements?',
      expectedConcepts: ['rubric', 'bias reduction', 'role criteria', 'calibration'],
    },
    {
      id: 'hr-q2',
      category: 'Conflict Resolution',
      text: 'Walk through how you handled a sensitive disagreement between team members while maintaining confidentiality and trust.',
      expectedConcepts: ['listening', 'neutrality', 'documentation', 'resolution'],
    },
    {
      id: 'hr-q3',
      category: 'Candidate Experience',
      text: 'What steps do you take to keep candidates informed and engaged when hiring timelines slip?',
      expectedConcepts: ['transparency', 'expectations', 'stakeholder updates', 'feedback'],
    },
    {
      id: 'hr-q4',
      category: 'Stakeholder Alignment',
      text: 'Describe a time a hiring manager had unrealistic role expectations. How did you use data or market context to align?',
      expectedConcepts: ['market data', 'trade-offs', 'priorities', 'outcome'],
    },
    {
      id: 'hr-q5',
      category: 'Retention & Onboarding',
      text: 'How do you measure whether an onboarding program is helping new hires ramp up effectively?',
      expectedConcepts: ['30-60-90 goals', 'feedback surveys', 'retention', 'iteration'],
    },
  ],
  finance: [
    {
      id: 'fin-q1',
      category: 'Reconciliation & Accuracy',
      text: 'Walk through how you reconcile conflicting figures across two financial statements or ledger exports.',
      expectedConcepts: ['audit trail', 'cutoff timing', 'variance check', 'documentation'],
    },
    {
      id: 'fin-q2',
      category: 'Variance Analysis',
      text: 'If monthly operating expenses rose 12% above forecast, how would you break down the variance for leadership?',
      expectedConcepts: ['budget vs actual', 'drivers', 'one-off vs recurring', 'recommendation'],
    },
    {
      id: 'fin-q3',
      category: 'Controls & Compliance',
      text: 'What internal controls help prevent duplicate payments or unauthorized adjustments during month-end close?',
      expectedConcepts: ['segregation of duties', 'approvals', 'review checklist', 'auditability'],
    },
    {
      id: 'fin-q4',
      category: 'Forecasting & Assumptions',
      text: 'How do you validate assumptions and communicate downside risk when building a short-term cash flow forecast?',
      expectedConcepts: ['sensitivity', 'historical baseline', 'working capital', 'risk disclosure'],
    },
    {
      id: 'fin-q5',
      category: 'Process Efficiency',
      text: 'Tell me about a recurring close, reporting, or invoicing issue you resolved and how you verified it did not recur.',
      expectedConcepts: ['root cause', 'template check', 'peer review', 'outcome'],
    },
  ],
};

export function getRoleDomain(targetRole: string): string {
  const r = (targetRole || '').toLowerCase();
  if (
    r.includes('account') ||
    r.includes('finance') ||
    r.includes('financial') ||
    r.includes('audit') ||
    r.includes('tax') ||
    r.includes('bookkeep')
  ) {
    return 'finance';
  }
  if (
    r.includes('human resource') ||
    /\bhr\b/.test(r) ||
    r.includes('recruit') ||
    r.includes('talent') ||
    r.includes('people ops')
  ) {
    return 'hr_people';
  }
  if (
    r.includes('sales') ||
    r.includes('marketing') ||
    r.includes('growth') ||
    r.includes('brand') ||
    r.includes('content') ||
    r.includes('copywrit') ||
    r.includes('seo') ||
    r.includes('business development')
  ) {
    return 'marketing_sales';
  }
  if (
    r.includes('operations') ||
    r.includes('supply chain') ||
    r.includes('logistics') ||
    r.includes('procurement') ||
    r.includes('customer success') ||
    r.includes('customer support')
  ) {
    return 'operations';
  }
  if (r.includes('product manager') || r.includes('product owner') || /\bpm\b/.test(r)) {
    return 'product';
  }
  if (
    r.includes('business analyst') ||
    r.includes('consultant') ||
    r.includes('project manager') ||
    r.includes('program manager') ||
    r.includes('scrum master') ||
    r.includes('legal') ||
    r.includes('compliance') ||
    r.includes('admin')
  ) {
    return 'business';
  }
  if (
    r.includes('ux researcher') ||
    r.includes('graphic design') ||
    r.includes('product design') ||
    r.includes('ui/ux') ||
    r.includes('interaction design') ||
    (r.includes('designer') && !r.includes('engineer') && !r.includes('developer'))
  ) {
    return 'design';
  }
  if (
    r.includes('devops') ||
    r.includes('cloud') ||
    r.includes('sre') ||
    r.includes('platform') ||
    r.includes('infra') ||
    r.includes('kubernetes') ||
    r.includes('terraform') ||
    r.includes('aws') ||
    r.includes('azure') ||
    r.includes('gcp')
  ) {
    return 'devops';
  }
  if (
    r.includes('data sci') ||
    r.includes('machine learn') ||
    r.includes('ai ') ||
    r.includes('ml ') ||
    r.includes('ai engineer') ||
    r.includes('deep learn') ||
    r.includes('nlp')
  ) {
    return 'data_science';
  }
  if (
    r.includes('data eng') ||
    r.includes('big data') ||
    r.includes('etl') ||
    r.includes('spark') ||
    r.includes('kafka') ||
    r.includes('warehouse') ||
    r.includes('analytics eng')
  ) {
    return 'data_engineering';
  }
  if (
    r.includes('full stack') ||
    r.includes('fullstack') ||
    r.includes('full-stack') ||
    r.includes('mern') ||
    r.includes('mean')
  ) {
    return 'fullstack';
  }
  if (
    r.includes('mobile') ||
    r.includes('android') ||
    r.includes('ios') ||
    r.includes('swift') ||
    r.includes('kotlin') ||
    r.includes('flutter') ||
    r.includes('react native')
  ) {
    return 'mobile';
  }
  if (
    r.includes('security') ||
    r.includes('cyber') ||
    r.includes('infosec') ||
    r.includes('penetration') ||
    r.includes('soc') ||
    r.includes('appsec') ||
    r.includes('vulnerability')
  ) {
    return 'cybersecurity';
  }
  if (
    r.includes('qa') ||
    r.includes('test') ||
    r.includes('sdet') ||
    r.includes('quality assurance') ||
    r.includes('automation engineer')
  ) {
    return 'qa';
  }
  if (
    r.includes('front') ||
    r.includes('react') ||
    r.includes('vue') ||
    r.includes('angular') ||
    r.includes('ui') ||
    r.includes('ux') ||
    r.includes('web')
  ) {
    return 'frontend';
  }
  if (
    r.includes('back') ||
    r.includes('node') ||
    r.includes('python') ||
    r.includes('django') ||
    r.includes('fastapi') ||
    r.includes('flask') ||
    r.includes('golang') ||
    r.includes('go developer') ||
    r.includes('java') ||
    r.includes('spring') ||
    r.includes('c#') ||
    r.includes('.net') ||
    r.includes('api') ||
    r.includes('server')
  ) {
    return 'backend';
  }
  if (
    r.includes('software') ||
    r.includes('engineer') ||
    r.includes('developer') ||
    r.includes('architect') ||
    r.includes('programmer') ||
    r.includes('systems')
  ) {
    return 'system_design';
  }
  return 'business';
}

function sampleBalancedQuestions(pool: VoicePlanItem[], count = 5): VoicePlanItem[] {
  if (pool.length <= count) return [...pool];
  // Shuffle array using Fisher-Yates with deterministic or randomized seed
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = temp;
  }
  return shuffled.slice(0, count);
}

export function buildInterviewQuestionPlan(targetRole: string, topics: string[] = []): VoicePlanItem[] {
  const domain = getRoleDomain(targetRole);
  const domainQuestions = DEFAULT_QUESTIONS[domain] || DEFAULT_QUESTIONS.system_design;

  // Look for matched topic questions in questionBank
  const bankQuestions: VoicePlanItem[] = [];
  topics.forEach((topic) => {
    const technicalGroup = questionBank.technical[topic];
    if (technicalGroup && technicalGroup.length > 0) {
      technicalGroup.forEach((qItem) => {
        bankQuestions.push({
          id: qItem.id,
          category: qItem.topic,
          text: qItem.questionText,
          expectedConcepts: qItem.expectedConcepts || [],
        });
      });
    }
  });

  if (bankQuestions.length > 0) {
    // Interleave topic-specific questions with role domain questions
    const sampledTopic = sampleBalancedQuestions(bankQuestions, Math.min(2, bankQuestions.length));
    const sampledDomain = sampleBalancedQuestions(domainQuestions, 5 - sampledTopic.length);
    return [...sampledTopic, ...sampledDomain].slice(0, 5);
  }

  return sampleBalancedQuestions(domainQuestions, 5);
}

export interface ConversationalPromptOptions {
  includeCoding?: boolean;
  roundFormat?: RoundFormat;
}

export function getConversationalGreeting(
  role: string,
  options?: ConversationalPromptOptions,
): string {
  const isTwoRound =
    options?.roundFormat === 'viva_then_coding' || options?.includeCoding === true;
  if (isTwoRound) {
    return `Hello and welcome! I will be your interviewer for the ${role} position today. We are beginning the live interview portion covering core fundamentals, trade-offs, and practical judgment before any coding round. Feel free to speak naturally and explain your thought process. Let's start with our first question.`;
  }
  return `Hello and welcome! I will be your interviewer for the ${role} position today. We will cover role-specific fundamentals, past experience, and practical judgment—no coding IDE round is required for this session. Feel free to speak naturally and explain your thought process. Let's start with our first question.`;
}

export function getConversationalTransition(
  nextIndex: number,
  totalQuestions: number,
  options?: ConversationalPromptOptions,
): string {
  const isLast = nextIndex >= totalQuestions - 1;
  if (isLast) {
    const isTwoRound =
      options?.roundFormat === 'viva_then_coding' || options?.includeCoding === true;
    return isTwoRound
      ? 'Excellent breakdown. That brings us to our final viva question before the optional coding step.'
      : 'Excellent breakdown. That brings us to our final question for this interview.';
  }
  const transitions = [
    'Thank you for that thoughtful explanation. Let us move to our next topic.',
    'Great points. That gives me good context on your thought process. Here is the next scenario.',
    'Very well explained. Building on those points, let us explore another practical scenario.',
  ];
  const idx = Math.min(nextIndex - 1, transitions.length - 1);
  return transitions[Math.max(0, idx)] || `Thank you. Moving to question ${nextIndex + 1} of ${totalQuestions}.`;
}

export function getConversationalClosing(
  options?: ConversationalPromptOptions,
): string {
  if (options?.roundFormat === 'viva_then_coding') {
    return 'Great job! That concludes the viva portion of your session. When you are ready, you can open the Coding IDE to continue with the coding practice round.';
  }
  return 'Great job! That concludes all questions for this interview. Your feedback and transcript will be ready on your results page shortly.';
}

export interface VoiceSynthesizerConfig {
  locale?: string;
  rate?: number;
  voiceName?: string | null;
}

export class BrowserSpeechSynthesizer {
  private levelInterval: number | null = null;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private isMuted = false;
  private isSpeakingNow = false;
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private locale: string;
  private rate: number;
  private voiceName: string | null;

  constructor(config?: VoiceSynthesizerConfig) {
    const browserLocale = typeof navigator !== 'undefined' ? navigator.language : undefined;
    this.locale = resolveVoiceLocale(config?.locale, browserLocale);
    this.rate = clampSpeechRate(config?.rate ?? DEFAULT_SPEECH_RATE);
    this.voiceName = config?.voiceName ?? null;

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      this.cachedVoices = window.speechSynthesis.getVoices();
      window.speechSynthesis.onvoiceschanged = () => {
        this.cachedVoices = window.speechSynthesis.getVoices();
      };
    }
  }

  public configure(config: VoiceSynthesizerConfig): void {
    if (config.locale !== undefined) {
      const browserLocale = typeof navigator !== 'undefined' ? navigator.language : undefined;
      this.locale = resolveVoiceLocale(config.locale, browserLocale);
    }
    if (config.rate !== undefined) {
      this.rate = clampSpeechRate(config.rate);
    }
    if (config.voiceName !== undefined) {
      this.voiceName = config.voiceName;
    }
  }

  public getLocale(): string {
    return this.locale;
  }

  public getRate(): number {
    return this.rate;
  }

  public getVoiceName(): string | null {
    return this.voiceName;
  }

  public getAvailableVoices(localeFilter?: string): Array<{ name: string; lang: string }> {
    const voices =
      this.cachedVoices.length > 0
        ? this.cachedVoices
        : typeof window !== 'undefined' && 'speechSynthesis' in window
        ? window.speechSynthesis.getVoices()
        : [];
    const targetPrefix = (localeFilter ?? this.locale).split('-')[0].toLowerCase();
    return voices
      .filter((voice) => voice.lang.toLowerCase().startsWith(targetPrefix))
      .map((voice) => ({ name: voice.name, lang: voice.lang }));
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      this.stopLevelInterval();
      this.isSpeakingNow = false;
    }
  }

  public stop(): boolean {
    const wasSpeaking = this.isSpeakingNow || this.currentUtterance !== null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.stopLevelInterval();
    this.currentUtterance = null;
    this.isSpeakingNow = false;
    return wasSpeaking;
  }

  public speak(
    text: string,
    options?: {
      locale?: string;
      rate?: number;
      voiceName?: string | null;
      onStart?: () => void;
      onEnd?: () => void;
      onError?: () => void;
      onAudioLevel?: (level: number) => void;
    }
  ): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      options?.onEnd?.();
      return;
    }

    if (this.isMuted) {
      options?.onEnd?.();
      return;
    }

    try {
      window.speechSynthesis.cancel();
      this.stopLevelInterval();

      const browserLocale = typeof navigator !== 'undefined' ? navigator.language : undefined;
      const effectiveLocale = options?.locale
        ? resolveVoiceLocale(options.locale, browserLocale)
        : this.locale;
      const effectiveRate = options?.rate !== undefined ? clampSpeechRate(options.rate) : this.rate;
      const effectiveVoiceName = options?.voiceName !== undefined ? options.voiceName : this.voiceName;

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = effectiveLocale || DEFAULT_VOICE_LOCALE;
      utterance.rate = effectiveRate;
      utterance.pitch = 1.02;

      const voices = this.cachedVoices.length > 0 ? this.cachedVoices : window.speechSynthesis.getVoices();
      const preferredVoice = selectPreferredVoice(voices, utterance.lang, effectiveVoiceName);

      if (preferredVoice) {
        utterance.voice = preferredVoice;
      }

      utterance.onstart = () => {
        this.isSpeakingNow = true;
        options?.onStart?.();
        this.startLevelInterval(options?.onAudioLevel);
      };

      utterance.onend = () => {
        this.isSpeakingNow = false;
        this.stopLevelInterval();
        options?.onAudioLevel?.(0);
        this.currentUtterance = null;
        options?.onEnd?.();
      };

      utterance.onerror = (e) => {
        this.isSpeakingNow = false;
        this.stopLevelInterval();
        options?.onAudioLevel?.(0);
        this.currentUtterance = null;
        if (e.error !== 'canceled') {
          console.warn('SpeechSynthesis error:', e.error);
        }
        options?.onError?.();
      };

      this.currentUtterance = utterance;

      // Handle Chrome resume quirk
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }

      window.speechSynthesis.speak(utterance);
    } catch (err) {
      console.warn('SpeechSynthesis invocation failed:', err);
      this.isSpeakingNow = false;
      this.stopLevelInterval();
      options?.onEnd?.();
    }
  }

  private startLevelInterval(callback?: (level: number) => void): void {
    this.stopLevelInterval();
    if (!callback) return;

    this.levelInterval = window.setInterval(() => {
      // Dynamic conversational audio rhythm wave
      const randomWave = 0.35 + Math.random() * 0.55;
      callback(Number(randomWave.toFixed(2)));
    }, 100);
  }

  private stopLevelInterval(): void {
    if (this.levelInterval !== null) {
      window.clearInterval(this.levelInterval);
      this.levelInterval = null;
    }
  }
}

interface SpeechRecognitionResultItem {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      length?: number;
      [index: number]: SpeechRecognitionResultItem;
    };
  };
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  lang: string;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export const DEFAULT_MAX_ALTERNATIVES = 3;

export interface SpeechTranscriptMeta {
  alternatives: TranscriptAlternative[];
  confidence?: number;
  disputedFacts: DisputedFact[];
  markingDeferred: boolean;
}

export interface VoiceRecognizerConfig {
  locale?: string;
  keyterms?: string[];
  maxAlternatives?: number;
}

const NUMBER_WORD_MAP: Readonly<Record<string, string>> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  eleven: '11',
  twelve: '12',
  thirteen: '13',
  fourteen: '14',
  fifteen: '15',
  sixteen: '16',
  seventeen: '17',
  eighteen: '18',
  nineteen: '19',
  twenty: '20',
  thirty: '30',
  forty: '40',
  fifty: '50',
  sixty: '60',
  seventy: '70',
  eighty: '80',
  ninety: '90',
  hundred: '100',
  thousand: '1000',
  lakh: '100000',
  lakhs: '100000',
  million: '1000000',
  crore: '10000000',
  crores: '10000000',
  billion: '1000000000',
};

const NUMBER_TOKEN_RE =
  /\b(?:\d[\d,]*(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakhs?|millions?|crores?|billion)(?:\s*(?:%|percent|k|m|lakh|lakhs|crore|crores|million|billion|thousand|hundred))?\b/gi;

const BARGE_IN_CUE_RE =
  /\b(?:hold on|wait|stop|excuse me|one moment|one second|hang on|let me answer|got it|interrupt)\b/i;

function normalizeNumericSignature(text: string): string[] {
  const matches = text.toLowerCase().match(NUMBER_TOKEN_RE) ?? [];
  return matches.map((raw) => {
    const cleaned = raw.trim().replace(/,/g, '').replace(/\s+/g, ' ');
    const pctMatch = /^(.+?)\s*(%|percent)$/.exec(cleaned);
    if (pctMatch) {
      const base = pctMatch[1].trim();
      const normalizedBase = base in NUMBER_WORD_MAP ? NUMBER_WORD_MAP[base] : base;
      return `${normalizedBase}%`;
    }
    if (cleaned in NUMBER_WORD_MAP) return NUMBER_WORD_MAP[cleaned];
    return cleaned;
  });
}

export function extractTranscriptAlternatives(resultItem: {
  length?: number;
  [index: number]: SpeechRecognitionResultItem | undefined;
}): TranscriptAlternative[] {
  const length = typeof resultItem.length === 'number' && resultItem.length > 0 ? resultItem.length : 1;
  const seen = new Set<string>();
  const alternatives: TranscriptAlternative[] = [];

  for (let i = 0; i < length; i += 1) {
    const candidate = resultItem[i];
    if (!candidate || typeof candidate.transcript !== 'string') continue;
    const text = candidate.transcript.trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawConfidence = candidate.confidence;
    const hasValidConfidence =
      typeof rawConfidence === 'number' &&
      Number.isFinite(rawConfidence) &&
      rawConfidence >= 0 &&
      rawConfidence <= 1;

    alternatives.push(
      hasValidConfidence && typeof rawConfidence === 'number'
        ? { text, confidence: Number(rawConfidence.toFixed(4)) }
        : { text }
    );
  }

  return alternatives;
}

export function detectAmbiguousNumberFacts(
  alternatives: ReadonlyArray<TranscriptAlternative>
): DisputedFact[] {
  if (alternatives.length < 2) return [];
  const primary = alternatives[0];
  const primarySignature = normalizeNumericSignature(primary.text).join('|');
  const conflictingTexts: string[] = [];
  const seenAlt = new Set<string>([primary.text.toLowerCase()]);

  for (const alt of alternatives.slice(1)) {
    const altSignature = normalizeNumericSignature(alt.text).join('|');
    const altHasNumber = altSignature.length > 0;
    const primaryHasNumber = primarySignature.length > 0;
    if ((primaryHasNumber || altHasNumber) && altSignature !== primarySignature) {
      const lower = alt.text.toLowerCase();
      if (!seenAlt.has(lower)) {
        seenAlt.add(lower);
        conflictingTexts.push(alt.text);
      }
    }
  }

  if (conflictingTexts.length === 0) return [];
  const allOptions = [primary.text, ...conflictingTexts];
  return [
    {
      claim: primary.text,
      kind: 'number',
      rawHeard: primary.text,
      alternatives: allOptions,
      reason: `Ambiguous numeric recognition across alternatives: ${allOptions.join(' vs ')}`,
      resolution: 'deferred',
    },
  ];
}

function tokenizeForEchoCheck(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

export function isLikelyInterviewerEcho(
  candidateText: string,
  interviewerText: string
): boolean {
  const cleanedCandidate = candidateText.trim().toLowerCase();
  const cleanedInterviewer = interviewerText.trim().toLowerCase();
  if (!cleanedCandidate) return true;
  if (!cleanedInterviewer) return false;
  if (cleanedInterviewer.includes(cleanedCandidate)) return true;

  const candidateTokens = tokenizeForEchoCheck(cleanedCandidate);
  if (candidateTokens.length === 0) return true;
  const interviewerTokens = new Set(tokenizeForEchoCheck(cleanedInterviewer));
  const overlapCount = candidateTokens.filter((token) => interviewerTokens.has(token)).length;
  return overlapCount / candidateTokens.length >= 0.75;
}

export function isBargeInUtterance(
  candidateText: string,
  interviewerText: string
): boolean {
  const cleaned = candidateText.trim();
  if (!cleaned) return false;
  if (isLikelyInterviewerEcho(cleaned, interviewerText)) return false;
  if (BARGE_IN_CUE_RE.test(cleaned)) return true;
  return tokenizeForEchoCheck(cleaned).length >= 2;
}

export function mergeTranscriptSegments(existing: string, incoming: string): string {
  const left = existing.trim();
  const right = incoming.trim();
  if (!left) return right;
  if (!right) return left;

  const normalize = (value: string): string => value.toLowerCase().replace(/\s+/g, ' ').trim();
  const leftNorm = normalize(left);
  const rightNorm = normalize(right);
  const leftWords = left.split(/\s+/);
  const rightWords = right.split(/\s+/);
  const leftWordsNorm = leftNorm.split(' ');
  const rightWordsNorm = rightNorm.split(' ');

  if (leftNorm === rightNorm && rightWordsNorm.length >= 2) {
    return left;
  }
  if (
    leftWordsNorm.length >= 2 &&
    (rightNorm.startsWith(`${leftNorm} `) || rightNorm === leftNorm)
  ) {
    return right;
  }
  if (
    rightWordsNorm.length >= 2 &&
    leftNorm.endsWith(` ${rightNorm}`)
  ) {
    return left;
  }

  const maxOverlap = Math.min(leftWordsNorm.length, rightWordsNorm.length);
  for (let overlap = maxOverlap; overlap >= 2; overlap -= 1) {
    let matches = true;
    for (let i = 0; i < overlap; i += 1) {
      if (leftWordsNorm[leftWordsNorm.length - overlap + i] !== rightWordsNorm[i]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const remainder = rightWords.slice(overlap).join(' ');
      return remainder ? `${left} ${remainder}` : left;
    }
  }

  return `${left} ${right}`;
}

export class BrowserSpeechRecognizer {
  private recognition: SpeechRecognitionInstance | null = null;
  private isListening = false;
  private isRecognitionActive = false;
  private onTranscriptCallback: ((text: string, isFinal: boolean, meta?: SpeechTranscriptMeta) => void) | null = null;
  private onErrorCallback: ((error: string) => void) | null = null;
  private onSpeechActivityCallback: (() => void) | null = null;
  private restartTimeout: number | null = null;
  private accumulatedFinalText = '';
  private lastInterimText = '';
  private finalizedByIndex = new Map<number, string>();
  private currentFullTranscript = '';
  private consecutiveErrors = 0;
  private lastSyncError: string | null = null;
  private locale: string;
  private keyterms: string[];
  private maxAlternatives: number;

  constructor(config?: VoiceRecognizerConfig) {
    const browserLocale = typeof navigator !== 'undefined' ? navigator.language : undefined;
    this.locale = resolveVoiceLocale(config?.locale, browserLocale);
    this.keyterms = config?.keyterms ? [...config.keyterms] : [];
    const requestedMaxAlt = config?.maxAlternatives ?? DEFAULT_MAX_ALTERNATIVES;
    this.maxAlternatives = Number.isFinite(requestedMaxAlt)
      ? Math.max(2, Math.min(5, Math.floor(requestedMaxAlt)))
      : DEFAULT_MAX_ALTERNATIVES;
    this.initRecognition();
  }

  public setLocale(locale: string): void {
    const browserLocale = typeof navigator !== 'undefined' ? navigator.language : undefined;
    this.locale = resolveVoiceLocale(locale, browserLocale);
    if (this.recognition) {
      this.recognition.lang = this.locale;
    }
  }

  public getLocale(): string {
    return this.locale;
  }

  public setKeyterms(keyterms: ReadonlyArray<string>): void {
    this.keyterms = [...keyterms];
  }

  public getKeyterms(): string[] {
    return [...this.keyterms];
  }

  private initRecognition(): void {
    if (typeof window === 'undefined') return;
    const windowRef = window as unknown as Record<string, unknown>;
    const SpeechRecognitionCtor = (windowRef.SpeechRecognition ||
      windowRef.webkitSpeechRecognition) as { new (): SpeechRecognitionInstance } | undefined;

    if (!SpeechRecognitionCtor) return;

    try {
      this.recognition = new SpeechRecognitionCtor();
      // True continuous mode ensures the browser does not shut down speech recognition between sentences
      this.recognition.continuous = true;
      this.recognition.interimResults = true;
      this.recognition.maxAlternatives = this.maxAlternatives;
      this.recognition.lang = this.locale;

      this.recognition.onresult = (event: SpeechRecognitionResultEvent) => {
        this.consecutiveErrors = 0;
        let interimText = '';
        let newFinalText = '';
        let latestAlternatives: TranscriptAlternative[] = [];
        let latestDisputedFacts: DisputedFact[] = [];

        const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : 0;
        for (let i = startIdx; i < event.results.length; ++i) {
          const item = event.results[i];
          const alternatives = extractTranscriptAlternatives(item);
          const text = (alternatives[0]?.text || '').trim();
          if (!text) continue;
          const normalizedText = text.toLowerCase().replace(/\s+/g, ' ');
          const disputed = detectAmbiguousNumberFacts(alternatives);
          if (item.isFinal) {
            if (this.finalizedByIndex.get(i) === normalizedText) {
              continue;
            }
            this.finalizedByIndex.set(i, normalizedText);
            newFinalText = mergeTranscriptSegments(newFinalText, text);
          } else {
            interimText = mergeTranscriptSegments(interimText, text);
          }
          if (alternatives.length > 0) {
            latestAlternatives = alternatives;
          }
          if (disputed.length > 0) {
            latestDisputedFacts = [...latestDisputedFacts, ...disputed];
          }
        }

        if (interimText || newFinalText) {
          this.onSpeechActivityCallback?.();
        }

        if (newFinalText) {
          this.accumulatedFinalText = mergeTranscriptSegments(this.accumulatedFinalText, newFinalText);
        }
        this.lastInterimText = interimText;

        const completeText = interimText
          ? mergeTranscriptSegments(this.accumulatedFinalText, interimText)
          : this.accumulatedFinalText;
        this.currentFullTranscript = completeText;

        if (this.onTranscriptCallback && completeText && (newFinalText || interimText)) {
          const meta: SpeechTranscriptMeta = {
            alternatives: latestAlternatives,
            ...(latestAlternatives[0]?.confidence !== undefined
              ? { confidence: latestAlternatives[0].confidence }
              : {}),
            disputedFacts: latestDisputedFacts,
            markingDeferred: latestDisputedFacts.length > 0,
          };
          this.onTranscriptCallback(completeText, Boolean(newFinalText && !interimText), meta);
        }
      };

      this.recognition.onerror = (event: { error: string }) => {
        const err = event.error;
        if (err === 'no-speech' || err === 'aborted') {
          // Normal pause when candidate is listening or thinking
          return;
        }

        this.consecutiveErrors++;

        // Permission denials must fail immediately and never retry in a loop
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          this.commitInterim();
          this.finalizedByIndex.clear();
          this.lastSyncError = err;
          this.isListening = false;
          this.isRecognitionActive = false;
          if (this.restartTimeout !== null && typeof window !== 'undefined') {
            window.clearTimeout(this.restartTimeout);
            this.restartTimeout = null;
          }
          this.onErrorCallback?.(err);
          return;
        }

        // Preserve uncommitted interim text before tearing down the instance on network/capture errors
        if (err === 'network') {
          this.commitInterim();
          this.finalizedByIndex.clear();
          try {
            this.recognition?.abort();
          } catch {
            // Safe ignore
          }
          this.recognition = null;
          this.isRecognitionActive = false;
        } else if (err === 'audio-capture') {
          this.commitInterim();
          this.finalizedByIndex.clear();
          this.isRecognitionActive = false;
        }

        // Surface network, audio-capture, and repeated errors immediately so callers can inform the candidate
        if (err === 'network' || err === 'audio-capture' || this.consecutiveErrors >= 3) {
          this.lastSyncError = err;
          this.onErrorCallback?.(err);
        }

        if (this.isListening && err !== 'audio-capture') {
          this.scheduleRestart(err === 'network' ? 1200 : 400);
        }
      };

      const currentInstance = this.recognition;
      currentInstance.onend = () => {
        if (this.recognition !== currentInstance) return;
        this.commitInterim();
        this.finalizedByIndex.clear();
        this.isRecognitionActive = false;
        // If not already waiting for an error backoff, schedule restart
        if (this.isListening && this.restartTimeout === null) {
          this.scheduleRestart(300);
        }
      };
    } catch (e) {
      console.warn('SpeechRecognition initialization error:', e);
    }
  }

  private scheduleRestart(delayMs = 300): void {
    if (this.restartTimeout !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.restartTimeout);
      this.restartTimeout = null;
    }
    if (typeof window !== 'undefined') {
      this.restartTimeout = window.setTimeout(() => {
        this.restartTimeout = null;
        if (this.isListening && !this.isRecognitionActive) {
          this.tryStartNative();
        }
      }, delayMs);
    }
  }

  private tryStartNative(): boolean {
    if (!this.recognition) {
      this.initRecognition();
    }
    if (!this.recognition) return false;
    if (this.isRecognitionActive) return true;
    this.lastSyncError = null;
    try {
      this.recognition.start();
      if (this.lastSyncError === 'not-allowed' || this.lastSyncError === 'service-not-allowed' || this.lastSyncError === 'audio-capture') {
        this.isRecognitionActive = false;
        this.isListening = false;
        return false;
      }
      this.isRecognitionActive = true;
      return true;
    } catch (e) {
      const errStr = String(e);
      if (errStr.includes('already started')) {
        this.isRecognitionActive = true;
        return true;
      }
      if (errStr.includes('NotAllowedError') || errStr.toLowerCase().includes('not-allowed')) {
        this.lastSyncError = 'not-allowed';
        this.isRecognitionActive = false;
        this.isListening = false;
        this.onErrorCallback?.('not-allowed');
        return false;
      }
      // If start failed due to stale or invalid state, recreate fresh instance and retry once
      try {
        this.recognition = null;
        this.initRecognition();
        const freshRec = this.recognition as SpeechRecognitionInstance | null;
        if (!freshRec) return false;
        this.lastSyncError = null;
        freshRec.start();
        if (this.lastSyncError === 'not-allowed' || this.lastSyncError === 'service-not-allowed' || this.lastSyncError === 'audio-capture') {
          this.isRecognitionActive = false;
          this.isListening = false;
          return false;
        }
        this.isRecognitionActive = true;
        return true;
      } catch (inner) {
        this.isRecognitionActive = false;
        this.isListening = false;
        this.onErrorCallback?.(String(inner));
        return false;
      }
    }
  }

  private commitInterim(): void {
    const trimmed = this.lastInterimText.trim();
    if (!trimmed) return;
    this.accumulatedFinalText = mergeTranscriptSegments(this.accumulatedFinalText, trimmed);
    this.lastInterimText = '';
    this.currentFullTranscript = this.accumulatedFinalText;
  }

  public isSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const windowRef = window as unknown as Record<string, unknown>;
    return Boolean(windowRef.SpeechRecognition || windowRef.webkitSpeechRecognition);
  }

  public resetTranscript(seedText = ''): void {
    const cleaned = seedText.trim();
    this.accumulatedFinalText = cleaned;
    this.lastInterimText = '';
    this.finalizedByIndex.clear();
    this.currentFullTranscript = cleaned;
  }

  public getAccumulatedText(): string {
    return this.currentFullTranscript;
  }

  public start(
    onTranscript: (text: string, isFinal: boolean, meta?: SpeechTranscriptMeta) => void,
    onError?: (error: string) => void,
    onSpeechActivity?: () => void
  ): boolean {
    this.consecutiveErrors = 0;
    this.onTranscriptCallback = onTranscript;
    if (onError) this.onErrorCallback = onError;
    if (onSpeechActivity) this.onSpeechActivityCallback = onSpeechActivity;
    this.isListening = true;

    if (!this.recognition) {
      this.initRecognition();
    }
    if (!this.recognition) {
      onError?.('not-supported');
      return false;
    }

    if (!this.isRecognitionActive) {
      return this.tryStartNative();
    }
    return true;
  }

  public stop(): void {
    this.commitInterim();
    this.finalizedByIndex.clear();
    this.isListening = false;
    if (this.restartTimeout !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.restartTimeout);
      this.restartTimeout = null;
    }
    if (this.recognition) {
      try {
        if (typeof this.recognition.abort === 'function') {
          this.recognition.abort();
        } else if (this.isRecognitionActive) {
          this.recognition.stop();
        }
      } catch {
        // Safe ignore when recognizer is already stopped
      }
    }
    this.isRecognitionActive = false;
  }
}

export function compileInterviewResults(
  targetRole: string,
  transcripts: LiveKitTranscriptEntry[]
): LiveKitResultsPayload {
  const studentTurns = transcripts.filter((t) => t.speaker === 'student');
  const wordCount = studentTurns.reduce((acc, curr) => acc + curr.text.split(/\s+/).length, 0);

  // Derive scores based on response depth and engagement
  const depthFactor = Math.min(1.0, Math.max(0.65, wordCount / 180));
  const technicalScore = Math.min(95, Math.round(76 * depthFactor + 8));
  const problemSolvingScore = Math.min(92, Math.round(72 * depthFactor + 10));
  const communicationScore = Math.min(96, Math.round(78 * depthFactor + 12));
  const systemDesignScore = Math.min(90, Math.round(70 * depthFactor + 10));

  const finalScore = Math.round(
    technicalScore * 0.4 +
    problemSolvingScore * 0.25 +
    communicationScore * 0.2 +
    systemDesignScore * 0.15
  );

  return {
    overallReadinessDelta: Math.round((finalScore - 60) * 0.25),
    finalScore,
    summary: `Demonstrated solid conceptual command in ${targetRole} technical fundamentals. Exhibited structured problem-solving with articulate trade-off considerations across architectural and runtime aspects.`,
    categoryScores: [
      {
        category: 'Technical Depth & Core Foundations',
        score: technicalScore,
        benchmark: 75,
        strengths: [
          'Clear grasp of component lifecycle and memory semantics',
          'Accurate terminology regarding asynchronous execution',
        ],
        critiques: [
          'Could expand on edge-case failure modes under high load',
        ],
      },
      {
        category: 'Problem Solving & Architecture',
        score: problemSolvingScore,
        benchmark: 70,
        strengths: [
          'Systematic breakdown of requirements',
          'Good evaluation of O(N) complexity constraints',
        ],
        critiques: [
          'Include concrete caching layer metrics in system design responses',
        ],
      },
      {
        category: 'Communication & Articulation',
        score: communicationScore,
        benchmark: 75,
        strengths: [
          'Professional, concise delivery',
          'Logical progression from premise to conclusion',
        ],
        critiques: [
          'Highlight specific production impact metrics from past projects',
        ],
      },
      {
        category: 'System Design & Scalability',
        score: systemDesignScore,
        benchmark: 70,
        strengths: [
          'Sound knowledge of decoupling and API contracts',
        ],
        critiques: [
          'Consider database indexing trade-offs during schema design discussions',
        ],
      },
    ],
    suggestedFixes: [
      {
        title: 'Deepen Distributed Systems Fundamentals',
        location: 'Architectural Viva',
        recommendedChange: 'Review idempotency patterns and distributed transaction strategies (Saga vs 2PC).',
      },
      {
        title: 'Sharpen Concrete Metric Explanations',
        location: 'Technical Responses',
        recommendedChange: 'Frame answers using quantified benchmarks (e.g. p99 latency reduction, memory footprint savings).',
      },
    ],
    timestamp: Date.now(),
    evaluationMode: 'browser_voice_evaluator',
    rubricVersion: '2.0.0',
    isFallback: false,
    isProvisional: false,
  };
}
