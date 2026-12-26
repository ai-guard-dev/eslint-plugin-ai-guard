import { describe, expect, it } from 'vitest';
import { Linter } from 'eslint';
import plugin from '../../src/index';

// The other rule tests use the TypeScript parser. espree, ESLint's default, leaves
// out TypeScript-only fields (`implements`, `returnType`), so a rule that reads
// them unguarded crashes on plain JavaScript.
const SOURCE = `
import { SITE_URL } from './site';
class Store extends Base {
  #count = 0;
  static ready = false;
  handler = async () => 1;
  static async load() { const n = 1; return n; }
  async size() { const n = this.items.length; return n; }
}
export async function read(file) { const n = 1; return n; }
export default async function () { const n = 2; return n; }
env.lookup = async () => null;
fs.readFile('a.json', (err, data) => { JSON.parse(data); });
async function hook(request) { const body = await request.text(); verifySignature(body); return JSON.parse(body); }
function parse({ body }, [input], ...params) { JSON.parse(body); JSON.parse(input); JSON.parse(params); JSON.parse(payload); }
const faqs = [{ q: 'a' }];
const Page = ({ css }) => <>
  <style dangerouslySetInnerHTML={{ __html: css }} />
  <script dangerouslySetInnerHTML={{ __html: JSON.stringify({ url: SITE_URL, items: faqs.map((f) => f.q) }) }} />
</>;
try { read(); } catch {}
`;

const MUST_REPORT = new Set(['no-async-without-await', 'no-unsafe-deserialize', 'no-empty-catch']);

describe('every rule with the default JavaScript parser', () => {
  for (const name of Object.keys(plugin.rules)) {
    it(name, () => {
      const messages = new Linter().verify(
        SOURCE,
        [{
          files: ['**/*.jsx'],
          languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
          plugins: { 'ai-guard': plugin as never }, // the plugin's rule types come from typescript-eslint
          rules: { [`ai-guard/${name}`]: 'error' },
        }],
        'src/widget.jsx',
      );
      if (MUST_REPORT.has(name)) expect(messages.length).toBeGreaterThan(0); // proves the source was linted
      expect(messages.filter((m) => m.fatal || m.ruleId !== `ai-guard/${name}`)).toEqual([]);
    });
  }
});
