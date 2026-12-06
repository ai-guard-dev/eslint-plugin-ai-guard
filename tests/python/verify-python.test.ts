import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';
import { verifyChange } from '../../cli/utils/verify';

let repo: TempRepo | null = null;
afterEach(() => { repo?.cleanup(); repo = null; });

const BASE = [
  'import os',
  'import requests',
  '',
  'def fetch(url):',
  '    try:',
  '        return requests.get(url).json()',
  '    except:',
  '        pass',
  '',
].join('\n');

describe('verify on Python changes', () => {
  it('blocks introduced stubs, swallowed errors and SQL formatting; discloses undeclared imports', async () => {
    repo = createTempRepo({ 'requirements.txt': 'requests==2.32.0\n', 'app/client.py': BASE, 'app/__init__.py': '' });
    repo.write('app/client.py', BASE + [
      'import fastjsonx',
      '',
      'def charge(order):',
      '    # TODO: implement payment',
      '    pass',
      '',
      'def find(cur, email):',
      '    cur.execute(f"SELECT id FROM users WHERE email = \'{email}\'")',
      '',
      'def save(data):',
      '    try:',
      '        write(data)',
      '    except Exception:',
      '        pass',
      '',
    ].join('\n'));

    const report = await verifyChange({ cwd: repo.dir, testIntegrity: false, duplicates: false });
    expect(report.success).toBe(true);
    expect(report.pass).toBe(false);
    expect(report.blocking.map((f) => [f.check, f.line])).toEqual([
      ['ai-guard/python/placeholder-implementation', 11],
      ['ai-guard/python/sql-string-format', 16],
      ['ai-guard/python/empty-except', 21],
    ]);
    expect(report.disclosures.map((f) => [f.check, f.line])).toEqual([['ai-guard/python/undeclared-import', 9]]);
    // The bare `except: pass` was already in the base version: not this change's doing.
    expect(report.preExisting).toBe(1);
    expect(report.blocking.every((f) => f.file === 'app/client.py' && f.remediation)).toBe(true);
  });

  it('passes a clean Python change', async () => {
    repo = createTempRepo({ 'pyproject.toml': '[project]\nname = "app"\ndependencies = ["requests>=2"]\n', 'app/client.py': 'import requests\n' });
    repo.write('app/client.py', [
      'import os',
      'import requests',
      'from app import settings',
      '',
      'def fetch(url):',
      '    return requests.get(url, timeout=10).json()',
      '',
    ].join('\n'));
    repo.write('app/settings.py', 'API_KEY = os.environ.get("API_KEY")\n');
    const report = await verifyChange({ cwd: repo.dir, testIntegrity: false, duplicates: false });
    expect(report.blocking).toEqual([]);
    expect(report.disclosures).toEqual([]);
    expect(report.pass).toBe(true);
  });
});
