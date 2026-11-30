import {
  PORTABLE_WORKFLOW_POLICY,
  analyzeGithubIssuePrompt,
  attachIssueArtifactPrompt,
  createGithubIssuePrompt,
  dailyBriefPrompt,
  fixGithubIssuePrompt,
  handleGithubIssuePrompt,
  learnCommitPrompt,
  portableHandoffPrompt,
  portableResumePrompt,
  postGithubCommentPrompt,
  tagGithubIssuePrompt,
  timelineTracePrompt,
  wikiIngestPrompt,
  wikiRecallPrompt,
} from '../../src/workflows/prompts';
import { resolveVerbTokens } from '../../src/acp/verb-compose';

import {
  CliError, parseDate, parseIssueRef, parseRepo, parseWorkflowArgs,
  readInputFile, requireCount, requiredFlag,
} from './arguments';
import type { WorkflowArguments } from './arguments';

export interface WorkflowMetadata {
  name: string;
  summary: string;
  args: string;
  prerequisites: string[];
  effects: string[];
  adaptations: string[];
}

interface Workflow extends WorkflowMetadata {
  flags: string[];
  render: (args: WorkflowArguments) => string | Promise<string>;
}

const PORTABLE = { runtime: 'portable' } as const;
const GITHUB = ['Git checkout', 'Authenticated gh CLI available to the executing agent'];
const ISSUE_ADAPTATIONS = ['Progress is reported in the host session, not through Krypton tools.'];
const ANALYSIS_ADAPTATIONS = ['No Krypton bug-trail generation or validation.', 'Local analysis bundle must not be staged or committed.'];

function one(args: WorkflowArguments, grammar: string): string {
  requireCount(args.positional, 1, 1, grammar);
  return args.positional[0];
}

function issueWorkflow(
  name: string,
  summary: string,
  render: Workflow['render'],
  effects: string[],
  adaptations: string[] = [],
  args: string = '<issue-ref>',
): Workflow {
  return {
    name, summary, args, flags: [], render, effects,
    prerequisites: GITHUB, adaptations: [...ISSUE_ADAPTATIONS, ...adaptations],
  };
}

export const WORKFLOWS: readonly Workflow[] = [
  {
    name: 'wiki', summary: 'Capture durable conversation knowledge in docs/wiki/', args: '[<hint>]',
    flags: [], prerequisites: ['Current host conversation', 'Repository file tools'],
    effects: ['local-writes'], adaptations: ['Uses the host conversation rather than a Krypton transcript.'],
    render(args): string {
      requireCount(args.positional, 0, 1, '[<hint>]');
      return wikiIngestPrompt(args.positional[0] ?? '', PORTABLE);
    },
  },
  {
    name: 'recall', summary: 'Answer a question from the repository wiki', args: '<question>',
    flags: [], prerequisites: ['docs/wiki/ and read access'], effects: ['read-only'], adaptations: [],
    render: (args): string => wikiRecallPrompt(one(args, '<question>')),
  },
  {
    name: 'learn', summary: 'Explain a commit as a learning note', args: '<sha> --repo <name> --output <path>',
    flags: ['repo', 'output'], prerequisites: ['Git checkout', 'File tools; research tools for external claims'],
    effects: ['local-writes'], adaptations: ['Caller selects the output file; no knowledge-vault discovery.'],
    render(args): string {
      const sha = one(args, '<sha> --repo <name> --output <path>');
      if (!/^[a-f0-9]{7,40}$/i.test(sha)) throw new CliError('INVALID_ARGUMENT', 'Commit ID must be 7–40 hexadecimal characters');
      return learnCommitPrompt({ sha, repo: requiredFlag(args, 'repo'), path: requiredFlag(args, 'output') }, PORTABLE);
    },
  },
  {
    name: 'timeline', summary: 'Trace project history with evidence', args: 'trace <topic>',
    flags: [], prerequisites: ['Git checkout and repository read access'], effects: ['read-only'],
    adaptations: ['Missing .krypton/timeline/events/ records are evidence gaps, not a setup failure.'],
    render(args): string {
      requireCount(args.positional, 2, 2, 'trace <topic>');
      if (args.positional[0] !== 'trace') throw new CliError('INVALID_ARGUMENT', 'Only timeline trace is portable');
      return timelineTracePrompt(args.positional[1]) +
        '\nIf .krypton/timeline/events/ is absent, state that evidence gap and use the smallest relevant Git/code/docs history.';
    },
  },
  {
    name: 'handoff', summary: 'Write a local Markdown handoff', args: '--output <path>',
    flags: ['output'], prerequisites: ['Current host conversation', 'Repository file tools'],
    effects: ['local-writes'], adaptations: ['Explicit local file instead of harness handoff storage.'],
    render(args): string {
      requireCount(args.positional, 0, 0, '--output <path>');
      return portableHandoffPrompt(requiredFlag(args, 'output'));
    },
  },
  {
    name: 'resume', summary: 'Resume from a caller-selected Markdown handoff', args: '--handoff-file <path>',
    flags: ['handoff-file'], prerequisites: ['Explicit handoff file', 'Tools to verify checkout references'],
    effects: ['resumed-work'], adaptations: ['No automatic handoff selection, lane binding or Xenon access.'],
    async render(args): Promise<string> {
      requireCount(args.positional, 0, 0, '--handoff-file <path>');
      const path = requiredFlag(args, 'handoff-file');
      return portableResumePrompt(path, await readInputFile(path));
    },
  },
  {
    name: 'daily', summary: 'Summarize a day from caller-supplied evidence', args: '<YYYY-MM-DD> --evidence-file <path>',
    flags: ['evidence-file'], prerequisites: ['Explicit evidence file'], effects: ['read-only'],
    adaptations: ['Reply-only brief; no Krypton telemetry collection or output file.'],
    async render(args): Promise<string> {
      const date = parseDate(one(args, '<YYYY-MM-DD> --evidence-file <path>'));
      const evidence = await readInputFile(requiredFlag(args, 'evidence-file'));
      return dailyBriefPrompt(date, JSON.stringify(evidence), undefined, PORTABLE);
    },
  },
  {
    name: 'create-github-issue', summary: 'Draft and create a GitHub issue', args: '<description> [-R <owner/repo>]',
    flags: ['repo'], prerequisites: GITHUB, effects: ['github-writes'],
    adaptations: ['Attribution names the actual host agent/model.'],
    render(args): string {
      const description = one(args, '<description> [-R <owner/repo>]');
      return createGithubIssuePrompt(description, args.values.repo ? parseRepo(args.values.repo) : undefined, PORTABLE);
    },
  },
  issueWorkflow('analyze-github-issue', 'Investigate an issue and write a local fix plan', (args): string =>
    analyzeGithubIssuePrompt(parseIssueRef(one(args, '<issue-ref>')), PORTABLE),
  ['local-writes', 'github-writes'], ANALYSIS_ADAPTATIONS),
  issueWorkflow('fix-github-issue', 'Implement and verify a scoped issue fix', (args): string =>
    fixGithubIssuePrompt(parseIssueRef(one(args, '<issue-ref>')), PORTABLE), ['local-writes']),
  issueWorkflow('tag-github-issue', 'Apply appropriate issue labels', (args): string => {
    requireCount(args.positional, 1, Infinity, '<issue-ref> [<label>…]');
    return tagGithubIssuePrompt(parseIssueRef(args.positional[0]), args.positional.slice(1), PORTABLE);
  }, ['github-writes'], [], '<issue-ref> [<label>…]'),
  issueWorkflow('post-github-comment', 'Draft and post a comment to an issue', (args): string =>
    postGithubCommentPrompt(parseIssueRef(one(args, '<issue-ref>')), PORTABLE), ['github-writes']),
  issueWorkflow('attach-issue-artifact', 'Attach issue artifacts using the preview API', (args): string => {
    requireCount(args.positional, 1, Infinity, '<issue-ref> [<file-or-url>…]');
    return attachIssueArtifactPrompt(parseIssueRef(args.positional[0]), args.positional.slice(1), PORTABLE);
  }, ['github-writes'], ['Requires GitHub Issue Artifacts preview access; no active-ticket lookup.'],
  '<issue-ref> [<file-or-url>…]'),
  issueWorkflow('handle-github-issue', 'Analyze, conditionally fix, then comment', (args): string => {
    const ref = parseIssueRef(one(args, '<issue-ref>'));
    // Compose trusted templates before user data can enter a token-expansion pass.
    return resolveVerbTokens(handleGithubIssuePrompt(ref), (name): string | undefined => {
      if (name === 'analyze-github-issue') return analyzeGithubIssuePrompt(ref, PORTABLE);
      if (name === 'fix-github-issue') return fixGithubIssuePrompt(ref, PORTABLE);
      if (name === 'post-github-comment') return postGithubCommentPrompt(ref, PORTABLE);
      return undefined;
    });
  }, ['local-writes', 'github-writes'], ANALYSIS_ADAPTATIONS),
];

// Deliberately explicit: root coverage test forces a decision for every new built-in.
export const EXCLUSIONS: Readonly<Record<string, string>> = {
  new: 'Krypton session operation',
  'new!': 'Krypton session operation',
  cancel: 'Krypton session operation',
  restart: 'Krypton backend operation',
  mem: 'Krypton memory storage',
  mcp: 'Krypton MCP status',
  panels: 'Krypton UI operation',
  assist: 'Krypton sidecar runtime',
  live: 'Krypton voice runtime',
  home: 'Krypton browser surface',
  dashboard: 'Krypton browser surface',
  gallery: 'Krypton browser surface',
  'ui-gallery': 'Krypton browser surface',
  docs: 'Krypton browser surface',
  analyses: 'Krypton browser surface',
  trail: 'Krypton bug-trail runtime',
  reviews: 'Krypton browser surface',
  push: 'Krypton resource publishing runtime',
  usage: 'Krypton telemetry',
  xenon: 'Krypton Xenon configuration and publishing',
  termctrl: 'Krypton browser surface',
  profiler: 'Krypton wire profiler',
  hurl: 'Krypton browser surface',
  commands: 'Use kwf list or kwf show instead',
  tools: 'Krypton tool reference',
  telegram: 'Krypton controller settings',
  lesson: 'Krypton global lesson storage tools',
  lessons: 'Krypton global lesson index',
  draw: 'External tldraw app integration deferred in v1',
  ui: 'Krypton interactive UI renderer',
  review: 'Requires Krypton peer messaging and reviewer runtime',
  'review-thread': 'Krypton snapshot and verdict UI',
  orchestrator: 'Krypton orchestrator runtime',
  polly: 'Requires Krypton worker lanes and peer messaging',
  debby: 'Requires Krypton worker lanes and peer messaging',
  salty: 'Requires Krypton worker lanes and peer messaging',
  rails: 'Requires Krypton architecture-check runtime',
  ticket: 'Krypton shared ticket storage',
  'dispatch-github-issue': 'Requires Krypton lane spawning',
  queue: 'Krypton prompt queue',
  unqueue: 'Krypton prompt queue',
};

/**
 * Built-ins that kwf runs itself instead of printing as instructions (spec 407).
 * `args` is the subcommand grammar; `kwf e2e` is the entry point.
 */
export const RUNTIMES: readonly WorkflowMetadata[] = [
  {
    name: 'e2e',
    summary: 'Set up, run and track end-to-end tests (Krypton E2E Adapter Contract v1)',
    args: '[status [<case>] | run <case|all> [k=v…] [--fresh] | rerun | cancel | check [--result <path>] | init [<hint>] | case <issue> | report <case|runId>]',
    prerequisites: ['Project root as the working directory (or --root)', 'git and gh for commit marks and issue links (optional)'],
    effects: ['runs-project-commands', 'local-writes'],
    adaptations: [
      'Runs with this shell\'s environment; no login shell is spawned.',
      'kwf e2e check replaces the e2e_adapter_check tool.',
      'No explorer page (open): read runs with status <case> or a valence report.',
    ],
  },
];

export function findRuntime(name: string): WorkflowMetadata | undefined {
  const normalized = name.startsWith('#') ? name.slice(1) : name;
  return RUNTIMES.find((entry) => entry.name === normalized);
}

export function findWorkflow(name: string): Workflow {
  const normalized = name.startsWith('#') ? name.slice(1) : name;
  const workflow = WORKFLOWS.find((entry) => entry.name === normalized);
  if (workflow) return workflow;
  if (findRuntime(normalized)) {
    throw new CliError('UNSUPPORTED_WORKFLOW', `${normalized} is a runtime, not an instruction: run kwf ${normalized} <subcommand> (kwf show ${normalized})`);
  }
  const reason = Object.prototype.hasOwnProperty.call(EXCLUSIONS, normalized) ? EXCLUSIONS[normalized] : undefined;
  throw new CliError(reason ? 'UNSUPPORTED_WORKFLOW' : 'UNKNOWN_WORKFLOW',
    reason ? `${normalized}: ${reason}` : `Unknown workflow ${JSON.stringify(normalized)}. Run kwf list.`);
}

export function metadata(workflow: Workflow): WorkflowMetadata {
  const { flags: _flags, render: _render, ...result } = workflow;
  return result;
}

export async function renderWorkflow(workflow: Workflow, args: string[]): Promise<string> {
  return PORTABLE_WORKFLOW_POLICY + await workflow.render(parseWorkflowArgs(args, workflow.flags));
}
