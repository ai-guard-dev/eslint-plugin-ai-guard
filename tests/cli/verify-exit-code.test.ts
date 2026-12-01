import { describe, expect, it } from 'vitest';
import { verifyExitCode } from '../../cli/commands/verify';
import type { VerifyFinding, VerifyReport } from '../../cli/utils/verify';

function finding(source: VerifyFinding['source']): VerifyFinding {
  return {
    id: source,
    source,
    check: source === 'duplication' ? 'ai-guard/duplicates/new-duplicate' : 'ai-guard/no-console-in-handler',
    severity: 'warning',
    blocking: false,
    file: 'src/a.ts',
    line: 1,
    message: 'm',
  } as VerifyFinding;
}

function report(disclosures: VerifyFinding[]): VerifyReport {
  return {
    success: true, pass: true, root: '/r', base: 'HEAD', mode: 'working-tree',
    changedFiles: 1, lintedFiles: 1, testFilesAnalyzed: 0, agentConfigFiles: 0,
    blocking: [], disclosures, preExisting: 0, errors: [], durationMs: 1,
  };
}

describe('verifyExitCode', () => {
  it('--strict fails on a disclosure other than a duplicate', () => {
    expect(verifyExitCode(report([finding('lint')]), true)).toBe(1);
  });

  it('--strict does not fail on duplicates alone, so existing --strict CI keeps passing', () => {
    expect(verifyExitCode(report([finding('duplication')]), true)).toBe(0);
  });

  it('without --strict, disclosures never fail', () => {
    expect(verifyExitCode(report([finding('lint'), finding('duplication')]), false)).toBe(0);
  });
});
