/** Files AI Guard never scans: dependencies, build output, generated and vendored code. */
export const DEFAULT_IGNORE_PATTERNS = [
  // Core — always skip
  '**/node_modules/**',
  '**/.next/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/out/**',
  '**/.git/**',
  // Build artifacts and caches
  '**/.cache/**',
  '**/.turbo/**',
  '**/.nx/**',
  '**/.parcel-cache/**',
  '**/.webpack/**',
  '**/tmp/**',
  '**/temp/**',
  // Package manager artifacts
  '**/.yarn/**',
  '**/.pnp.*',
  // Framework generated
  '**/.expo/**',
  '**/.svelte-kit/**',
  '**/storybook-static/**',
  '**/.storybook/generated/**',
  // Generated code
  '**/generated/**',
  '**/__generated__/**',
  '**/vendor/**',
  // Minified bundles (vendored jQuery, CDN copies): not source anyone reviews
  '**/*.min.js',
  '**/*.min.mjs',
  '**/*.min.cjs',
  // Test outputs
  '**/test-results/**',
  '**/playwright-report/**',
  // Misc
  '**/.docusaurus/**',
  '**/.vitepress/cache/**',
];

/** Whether a repository-relative path falls under DEFAULT_IGNORE_PATTERNS. */
export function isDefaultIgnored(relPath: string): boolean {
  const normalized = '/' + relPath.replace(/\\/g, '/') + '/';
  return DEFAULT_IGNORE_PATTERNS.some((pattern) => {
    const segment = pattern.replace(/^\*\*\//, '').replace(/\/\*\*$/, '');
    // File-name patterns: **/*.min.js
    if (segment.startsWith('*.')) return normalized.slice(0, -1).endsWith(segment.slice(1));
    return segment === '.pnp.*' ? normalized.split('/').some((p) => p.startsWith('.pnp.')) : normalized.includes('/' + segment + '/');
  });
}
