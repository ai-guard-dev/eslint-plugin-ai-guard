import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCheckList } from '../../cli/commands/integrity';
import { addIntegrityAcceptances, loadIntegrityAcceptances, setIntegrityChecks } from '../../cli/utils/baseline';
import { runCliIntegrity } from '../../cli/utils/integrity/run';
import { verifyChange } from '../../cli/utils/verify';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const TEST = "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n";
const SKIPPED = 'ai-guard/integrity-test-skipped';
const ADDED = 'ai-guard/integrity-acceptance-added';

const repos: TempRepo[] = [];
afterEach(() => { for (const r of repos.splice(0)) r.cleanup(); });

function repoWithSkippedTest(): { dir: string; baseline: string } {
  const r = createTempRepo({ 'package.json': '{"name":"app"}', 'src/add.test.js': TEST });
  repos.push(r);
  fs.writeFileSync(path.join(r.dir, 'src/add.test.js'), TEST.replace('it(', 'it.skip('));
  return { dir: r.dir, baseline: path.join(r.dir, '.ai-guard-baseline.json') };
}

const rulesIn = async (dir: string): Promise<string[]> => {
  const { report } = await runCliIntegrity({ cwd: dir, mode: 'enforce' });
  return (report?.findings ?? []).map((f) => f.ruleId);
};

describe('integrity --turn-off', () => {
  it('silences one check, says so in the report, and turns back on', async () => {
    const { dir, baseline } = repoWithSkippedTest();
    expect(await rulesIn(dir)).toEqual([SKIPPED]);

    setIntegrityChecks(baseline, [SKIPPED], false);
    const { report } = await runCliIntegrity({ cwd: dir, mode: 'enforce' });
    // Turning it off is itself reported, so a reviewer sees it.
    expect(report?.findings.map((f) => [f.ruleId, f.tier])).toEqual([[ADDED, 'advisory']]);
    expect(report?.findings[0].message).toContain('integrity-test-skipped');
    expect(report?.off).toEqual([SKIPPED]);

    setIntegrityChecks(baseline, [SKIPPED], true);
    expect(await rulesIn(dir)).toEqual([SKIPPED]);
  });

  it('also covers the commit gate, and only for that check', async () => {
    const { dir, baseline } = repoWithSkippedTest();
    const checks = async (): Promise<string[]> => {
      const report = await verifyChange({ cwd: dir });
      return [...report.blocking, ...report.disclosures].map((f) => f.check);
    };
    expect(await checks()).toContain('ai-guard/test-integrity/test-skipped');
    setIntegrityChecks(baseline, ['ai-guard/integrity-snapshot-update'], false);
    expect(await checks()).toContain('ai-guard/test-integrity/test-skipped');
    setIntegrityChecks(baseline, [SKIPPED], false);
    expect(await checks()).not.toContain('ai-guard/test-integrity/test-skipped');
  });

  it('cannot hide its own record, even when the file is edited by hand', async () => {
    const { dir, baseline } = repoWithSkippedTest();
    setIntegrityChecks(baseline, [SKIPPED, ADDED], false);
    expect(await rulesIn(dir)).toEqual([ADDED]);
  });

  it('keeps acceptances and switches apart', () => {
    const { baseline } = repoWithSkippedTest();
    setIntegrityChecks(baseline, [SKIPPED], false);
    addIntegrityAcceptances(baseline, [{ fingerprint: 'abc12345', ruleId: SKIPPED, file: 'a', message: 'm' }]);
    expect(loadIntegrityAcceptances(baseline)).toMatchObject({ status: 'ok', off: [SKIPPED], accepted: [{ fingerprint: 'abc12345' }] });
    setIntegrityChecks(baseline, [SKIPPED], true);
    expect(loadIntegrityAcceptances(baseline)).toMatchObject({ off: [], accepted: [{ fingerprint: 'abc12345' }] });
  });

  it('accepts short names and rejects unknown ones', () => {
    expect(parseCheckList('test-skipped, integrity-snapshot-update,ai-guard/integrity-test-focused')).toEqual({
      ids: [SKIPPED, 'ai-guard/integrity-snapshot-update', 'ai-guard/integrity-test-focused'],
    });
    for (const bad of ['', 'nope', 'acceptance-added']) expect(parseCheckList(bad)).toHaveProperty('error');
  });
});
