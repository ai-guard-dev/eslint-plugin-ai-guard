import { ruleTester } from '../helpers/rule-tester';
import { noUnsanitizedHtml } from '../../src/rules/security/no-unsanitized-html';

const jsx = { languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } } };
const script = (expr: string): string =>
  `<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ${expr} }} />;`;

// JSON-LD built only from literals in the file cannot contain injected
// markup; JSON built from props, fetched data or imports still can.
ruleTester.run('no-unsanitized-html (static JSON)', noUnsanitizedHtml, {
  valid: [
    { code: script(`JSON.stringify({ '@context': 'https://schema.org', '@type': 'Person', name: 'Ada', age: 36 })`), ...jsx },
    {
      code: `const crumbs = { '@type': 'BreadcrumbList', itemListElement: [{ position: 1, name: 'Home', item: 'https://x.dev' }] };\n${script('JSON.stringify(crumbs)')}`,
      ...jsx,
    },
    {
      code: `const SITE = 'https://x.dev';\nconst org = { url: \`\${SITE}/about\`, logo: SITE + '/logo.png', env: process.env.NEXT_PUBLIC_URL };\n${script('JSON.stringify(org)')}`,
      ...jsx,
    },
    { code: `const list = [{ a: 1 }, { b: -2, c: null }];\n${script('JSON.stringify(list)')}`, ...jsx },
  ],
  invalid: [
    // Content from a post / props
    {
      code: `const ld = { headline: post.title };\n${script('JSON.stringify(ld)')}`,
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
    {
      code: script('JSON.stringify({ name: props.name })'),
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
    // Imported data
    {
      code: `import schema from './schema.json';\n${script('JSON.stringify(schema)')}`,
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
    // Spread and computed keys
    {
      code: `const base = { a: 1 };\n${script('JSON.stringify({ ...base, b: user })')}`,
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
    // Mutated after declaration
    {
      code: `const ld = { name: 'x' };\nld.name = input;\n${script('JSON.stringify(ld)')}`,
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
    {
      code: `const ld = { items: [] };\nld.items.push(input);\n${script('JSON.stringify(ld)')}`,
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
    // `let` can be reassigned
    {
      code: `let ld = { name: 'x' };\n${script('JSON.stringify(ld)')}`,
      ...jsx,
      errors: [{ messageId: 'jsonHtml' }],
    },
  ],
});
