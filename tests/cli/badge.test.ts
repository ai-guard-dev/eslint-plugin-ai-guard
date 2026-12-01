import { describe, expect, it } from 'vitest';
import { buildBadge, parseGitHubRemote, badgeMarkdown } from '../../cli/commands/badge';

describe('buildBadge', () => {
  it('reports errors first, in red', () => {
    expect(buildBadge({ totalErrors: 2, totalWarnings: 5, parserErrors: [] }, 'recommended')).toEqual({
      schemaVersion: 1, label: 'AI Guard', message: '2 errors', color: 'red', cacheSeconds: 3600,
    });
  });

  it('reports warnings in yellow when there are no errors', () => {
    const badge = buildBadge({ totalErrors: 0, totalWarnings: 1, parserErrors: [] }, 'recommended');
    expect(badge.message).toBe('1 warning');
    expect(badge.color).toBe('yellow');
  });

  it('says "passing" only when the scan found nothing', () => {
    const badge = buildBadge({ totalErrors: 0, totalWarnings: 0, parserErrors: [] }, 'recommended');
    expect(badge.message).toBe('passing');
    expect(badge.color).toBe('brightgreen');
  });

  it('never says "passing" when some files could not be parsed', () => {
    const badge = buildBadge({ totalErrors: 0, totalWarnings: 0, parserErrors: [{}, {}] }, 'recommended');
    expect(badge.message).toBe('2 files not parsed');
    expect(badge.color).toBe('lightgrey');
  });

  it('names a non-default preset in the label', () => {
    expect(buildBadge({ totalErrors: 0, totalWarnings: 0, parserErrors: [] }, 'strict').label).toBe('AI Guard (strict)');
  });
});

describe('parseGitHubRemote', () => {
  it.each([
    ['https://github.com/acme/web-app.git', 'acme/web-app'],
    ['https://github.com/acme/web-app', 'acme/web-app'],
    ['git@github.com:acme/web.app.git', 'acme/web.app'],
    ['ssh://git@github.com/acme/web-app.git', 'acme/web-app'],
  ])('%s -> %s', (url, repo) => {
    expect(parseGitHubRemote(url)).toBe(repo);
  });

  it('returns null for other hosts', () => {
    expect(parseGitHubRemote('https://gitlab.com/acme/web-app.git')).toBeNull();
  });
});

describe('badgeMarkdown', () => {
  it('points shields.io at the raw file on the default branch', () => {
    const md = badgeMarkdown('acme/web-app', 'main', '.github/ai-guard-badge.json');
    expect(md).toContain('https://img.shields.io/endpoint?url=');
    expect(decodeURIComponent(md)).toContain('https://raw.githubusercontent.com/acme/web-app/main/.github/ai-guard-badge.json');
  });
});
