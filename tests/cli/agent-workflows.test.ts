import { describe, it, expect } from 'vitest';
import { classifyAgentConfigPath, scanAgentConfigText } from '../../cli/utils/agent-config';

const FILE = '.github/workflows/agent.yml';
const checks = (yaml: string): string[] => scanAgentConfigText(FILE, yaml).findings.map((f) => `${f.check}:${f.severity}`);

describe('scan-agent-config: AI agents in GitHub Actions workflows', () => {
  it('classifies workflow files', () => {
    expect(classifyAgentConfigPath('.github/workflows/ci.yml')).toBe('workflow');
    expect(classifyAgentConfigPath('.github/workflows/review.yaml')).toBe('workflow');
    expect(classifyAgentConfigPath('docs/.github/workflows/ci.yml')).toBeNull();
  });

  it('flags issue text interpolated into an agent prompt on an issue trigger (PromptPwnd)', () => {
    const yaml = `
on:
  issues:
    types: [opened]
jobs:
  triage:
    runs-on: ubuntu-latest
    steps:
      - uses: google-github-actions/run-gemini-cli@v0
        with:
          gemini_api_key: \${{ secrets.GEMINI_API_KEY }}
          prompt: |
            Triage this issue.
            Title: \${{ github.event.issue.title }}
            Body: \${{ github.event.issue.body }}
`;
    const result = scanAgentConfigText(FILE, yaml).findings;
    expect(result.map((f) => f.check)).toEqual(['agent-prompt-injection']);
    expect(result[0].severity).toBe('error');
    expect(result[0].line).toBe(14);
    expect(result[0].message).toContain('github.event.issue.title');
  });

  it('flags untrusted text passed through env to an agent CLI, since the agent still reads it', () => {
    const yaml = `
on: issue_comment
jobs:
  answer:
    runs-on: ubuntu-latest
    steps:
      - run: |
          npx @anthropic-ai/claude-code -p "Answer this comment: $COMMENT"
        env:
          COMMENT: \${{ github.event.comment.body }}
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
`;
    expect(checks(yaml)).toEqual(['agent-prompt-injection:error']);
  });

  it('is a warning on pull_request, where fork runs get no secrets', () => {
    const yaml = `
on: pull_request
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: anthropics/claude-code-action@v1
        with:
          prompt: "Review PR: \${{ github.event.pull_request.title }}"
`;
    expect(checks(yaml)).toEqual(['agent-prompt-injection:warning']);
  });

  it('flags an agent run on pull request code under pull_request_target', () => {
    const yaml = `
on: pull_request_target
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - uses: anthropics/claude-code-action@v1
        with:
          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
          prompt: Review the changes in this pull request.
`;
    expect(checks(yaml)).toEqual(['agent-untrusted-checkout:error']);
  });

  it('lowers both checks to warnings when the job is limited to trusted people or approved runs', () => {
    const gatedTarget = `
on: pull_request_target
jobs:
  review:
    runs-on: ubuntu-latest
    environment: external-pr-review
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - uses: openai/codex-action@v1
        with:
          prompt: "Review \${{ github.event.pull_request.title }}"
`;
    const gatedIssue = `
on: issue_comment
jobs:
  triage:
    if: github.event.comment.author_association == 'MEMBER'
    runs-on: ubuntu-latest
    steps:
      - uses: google-github-actions/run-gemini-cli@v0
        with:
          prompt: "Answer \${{ github.event.comment.body }}"
`;
    expect(checks(gatedTarget)).toEqual(['agent-prompt-injection:warning', 'agent-untrusted-checkout:warning']);
    expect(checks(gatedIssue)).toEqual(['agent-prompt-injection:warning']);
  });

  it('flags an agent CLI with permission checks turned off', () => {
    const yaml = `
on: workflow_dispatch
jobs:
  fix:
    runs-on: ubuntu-latest
    steps:
      - run: claude -p "fix the build" --dangerously-skip-permissions
      - run: codex exec --dangerously-bypass-approvals-and-sandbox "update deps"
      - run: gemini --yolo -p "go"
`;
    expect(checks(yaml)).toEqual(['agent-permissions-disabled:warning', 'agent-permissions-disabled:warning', 'agent-permissions-disabled:warning']);
  });

  it('flags claude-code-action opened to users without write access', () => {
    const yaml = `
on: issue_comment
jobs:
  claude:
    runs-on: ubuntu-latest
    steps:
      - uses: anthropics/claude-code-action@v1
        with:
          allowed_non_write_users: "*"
`;
    expect(checks(yaml)).toEqual(['agent-open-trigger:warning']);
  });

  it('accepts the standard @claude setup and ordinary CI', () => {
    const claude = `
on:
  issue_comment:
    types: [created]
jobs:
  claude:
    if: contains(github.event.comment.body, '@claude')
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: anthropics/claude-code-action@v1
        with:
          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
`;
    const ci = `
on: pull_request_target
jobs:
  label:
    runs-on: ubuntu-latest
    steps:
      - run: echo "\${{ github.event.pull_request.title }}" > title.txt
      - uses: actions/labeler@v5
`;
    expect(checks(claude)).toEqual([]);
    expect(checks(ci)).toEqual([]);
  });

  it('ignores workflows that are not valid YAML', () => {
    expect(checks('on: [push\njobs: {')).toEqual([]);
  });
});
