import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { isTestFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);



/**
 * Variable name patterns that suggest secrets.
 */
const SECRET_NAME_PATTERN = /(?:secret|password|passwd|api[_-]?key|auth[_-]?token|access[_-]?token|private[_-]?key|client[_-]?secret|jwt[_-]?secret|encryption[_-]?key|signing[_-]?key)/i;

/**
 * Words that make a `…Token` something other than a credential: a pagination
 * cursor, a CSRF or cancellation token, a design or lexer token, a public key.
 */
const NON_CREDENTIAL_TOKEN_WORDS = new Set([
  'page', 'cursor', 'continuation', 'sync', 'csrf', 'xsrf', 'cancel', 'cancellation', 'design', 'color',
  'theme', 'lexer', 'syntax', 'public', 'publishable',
]);

/**
 * `token`, `githubToken`, `refresh_token`, `SLACK_TOKEN`, `credential`: the last
 * word is token or credential. The word alone is ambiguous, so these names are
 * reported only for values that look like an issued key (looksIssued).
 */
function isTokenName(name: string): boolean {
  const words = nameWords(name);
  return /^(?:token|credentials?)\d*$/.test(words[words.length - 1] ?? '') && !words.some((w) => NON_CREDENTIAL_TOKEN_WORDS.has(w));
}

/** Lower-case words of a camelCase, snake_case or kebab-case name. */
function nameWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Patterns that are definitely NOT secrets — common false positives.
 * Stored lowercase; comparison is case-insensitive (see isFalsePositiveValue).
 */
const FALSE_POSITIVE_VALUES = new Set([
  'password',
  'secret',
  'token',
  'key',
  'api_key',
  'apikey',
  '',
  'undefined',
  'null',
  'test',
  'example',
  'placeholder',
  'changeme',
  'your-api-key',
  'your-secret',
  'xxx',
  'todo',
]);

/**
 * Variable-name suffixes that indicate the value is a hash, digest, or
 * encrypted/encoded representation rather than a plaintext secret.
 * These are excluded to reduce false positives (H5).
 */
const NON_SECRET_NAME_SUFFIXES =
  /(?:hash|hashed|digest|checksum|encrypted|encoded|hmac|bcrypt|argon|salted|prefix|suffix|pattern|regex|format|length|len)$/i;

/**
 * Last word of a name that describes a secret instead of holding one:
 * `passwordLabel`, `secretRoute`, `API_KEY_HEADER`, `OPENAI_API_KEY_ENV`.
 */
const DESCRIPTIVE_NAME_WORDS = new Set([
  'label', 'placeholder', 'text', 'message', 'msg', 'hint', 'prompt', 'title', 'description', 'desc',
  'error', 'err', 'header', 'field', 'name', 'route', 'path', 'url', 'uri', 'endpoint', 'link', 'href',
  'env', 'var', 'regex', 'regexp', 'pattern', 'type', 'input', 'selector', 'param', 'query', 'column',
  'attr', 'attribute', 'policy', 'format', 'mask', 'icon', 'button', 'btn', 'page', 'screen', 'form',
  'template', 'tooltip', 'caption', 'heading',
]);

function describesSecret(name: string): boolean {
  const words = nameWords(name);
  const last = words[words.length - 1];
  return words.length > 1 && last !== undefined && DESCRIPTIVE_NAME_WORDS.has(last);
}

/** An environment variable name such as OPENAI_API_KEY (needs an underscore). */
const ENV_VAR_NAME_VALUE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** Words that make an UPPER_SNAKE value a placeholder credential (YOUR_API_KEY_HERE). */
const PLACEHOLDER_WORDS = new Set(['YOUR', 'MY', 'HERE', 'REPLACE', 'INSERT', 'CHANGE', 'ENTER', 'PUT', 'ADD', 'FILL', 'XXX', 'XXXX', 'TODO', 'DUMMY', 'FAKE', 'SAMPLE', 'EXAMPLE', 'PLACEHOLDER']);

function isEnvVarName(value: string): boolean {
  return ENV_VAR_NAME_VALUE.test(value) && !value.split('_').some((w) => PLACEHOLDER_WORDS.has(w) || /^X{3,}$/.test(w));
}

export const noHardcodedSecret = createRule({
  name: 'no-hardcoded-secret',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow hardcoded secrets, API keys, passwords, and tokens in source code. AI tools frequently generate placeholder credentials that get committed to version control, creating security vulnerabilities. Offers an editor suggestion that replaces the literal with a process.env lookup.',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      hardcodedSecret:
        'Possible hardcoded secret in variable `{{name}}`. AI tools frequently generate placeholder credentials that get committed to version control. Use environment variables (e.g., `process.env.{{envName}}`) instead.',
      hardcodedKeyArgument:
        'Hardcoded {{provider}} key passed to `{{callee}}`. Anyone who can read the code can use it. Read it from an environment variable (e.g., `process.env.{{envName}}`) and revoke this key if it was ever committed.',
      useEnv: 'Read it from `process.env.{{envName}}` (then set {{envName}} in your .env file or secrets manager).',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    const inTestFile = isTestFile(filename) || TEST_CONFIG_FILE.test(filename.replace(/\\/g, '/'));

    /**
     * @param quoted the name is a string key (`{ 'api-key': … }`, `o['api-key']`):
     *   such keys are often rule IDs, paths or labels, so the value must also
     *   look like a credential.
     */
    function check(name: string, valueNode: TSESTree.Node | null | undefined, quoted = false): void {
      if (!valueNode) return;
      // Only flag string literals and template literals with no expressions
      const value = getStringValue(valueNode as TSESTree.Expression);
      if (value === null) return;
      if (!isHardcodedSecret(name, value, { quoted, inTestFile })) return;

      const envName = toEnvVarName(name);
      context.report({
        node: valueNode,
        messageId: 'hardcodedSecret',
        data: { name, envName },
        // A suggestion, not a fix: the replacement reads a variable that may
        // not be set yet, so `eslint --fix` (or an agent running it) must
        // never apply it without a person choosing to.
        suggest: [
          {
            messageId: 'useEnv',
            data: { envName },
            fix: (fixer) => fixer.replaceText(valueNode, getProcessEnvAccessText(envName)),
          },
        ],
      });
    }

    /** new Stripe('sk_live_…'), octokit.auth('ghp_…'): no name to go by, so only complete provider keys count. */
    function checkArguments(node: TSESTree.CallExpression | TSESTree.NewExpression): void {
      if (inTestFile) return;
      for (const arg of node.arguments) {
        if (arg.type === AST_NODE_TYPES.SpreadElement) continue;
        const value = getStringValue(arg);
        const key = value === null ? null : providerKey(value);
        if (!key) continue;
        const callee = context.sourceCode.getText(node.callee).replace(/\s+/g, '');
        context.report({
          node: arg,
          messageId: 'hardcodedKeyArgument',
          data: { provider: key.provider, envName: key.envName, callee: callee.length > 40 ? 'this call' : callee },
          suggest: [
            {
              messageId: 'useEnv',
              data: { envName: key.envName },
              fix: (fixer) => fixer.replaceText(arg, getProcessEnvAccessText(key.envName)),
            },
          ],
        });
      }
    }

    return {
      CallExpression: checkArguments,
      NewExpression: checkArguments,

      // const SECRET = 'literal_value'
      VariableDeclarator(node) {
        if (node.id.type !== AST_NODE_TYPES.Identifier) return;
        check(node.id.name, node.init);
      },

      // obj.secret = 'literal_value', obj['api-key'] = '…', secret = '…'
      AssignmentExpression(node) {
        if (node.operator !== '=') return;
        if (node.left.type === AST_NODE_TYPES.Identifier) {
          check(node.left.name, node.right);
        } else if (node.left.type === AST_NODE_TYPES.MemberExpression) {
          const key = keyName(node.left.property, node.left.computed);
          if (key) check(key.name, node.right, key.quoted);
        }
      },

      // Default values: function f(apiKey = '…'), const { token = '…' } = o
      AssignmentPattern(node) {
        if (node.left.type !== AST_NODE_TYPES.Identifier) return;
        check(node.left.name, node.right);
      },

      // Object literals: { secret: 'value' }, { 'api_key': 'value' }
      Property(node) {
        if (isRuleMetaMessagesProperty(node)) return;
        if (node.parent?.type !== AST_NODE_TYPES.ObjectExpression) return;
        const key = keyName(node.key, node.computed);
        if (key) check(key.name, node.value, key.quoted);
      },

      // Class fields: class C { private apiKey = '…' }
      PropertyDefinition(node) {
        const key = keyName(node.key, node.computed);
        if (key) check(key.name, node.value, key.quoted);
      },
    };
  },
});

/**
 * Whether assigning the string `value` to something named `name` hardcodes a
 * credential. Shared with the Python checks in `ai-guard verify`, so both
 * languages make the same call.
 *
 * @param quoted the name is a string key (`{ 'api-key': … }`): such keys are
 *   often rule IDs, paths or labels, so the value must also look like a credential.
 */
export function isHardcodedSecret(name: string, literal: string, opts: { quoted?: boolean; inTestFile?: boolean } = {}): boolean {
  // `authToken = 'Bearer eyJ…'`: judge the credential, not the scheme before it
  const value = literal.replace(/^(?:Bearer|Basic|Token)\s+(?=\S+$)/i, '');
  // `stripeKey = 'sk_live_…'`: a complete provider key is a credential whatever the name is
  const issuedKey = !opts.inTestFile && isCompleteProviderKey(value);
  if (!issuedKey && !SECRET_NAME_PATTERN.test(name) && !(isTokenName(name) && looksIssued(value, opts.inTestFile === true))) return false;
  // Names that refer to hashes/digests/encrypted values, or describe a secret (its label, route, header, env var name…)
  if (NON_SECRET_NAME_SUFFIXES.test(name)) return false;
  if (describesSecret(name)) return false;
  // Obviously fake/placeholder values
  if (isFalsePositiveValue(value)) return false;
  if (value.length < 8) return false;
  // `apiKey = 'OPENAI_API_KEY'` names the environment variable
  if (isEnvVarName(value)) return false;
  // A password hash is not the password; 'WebSocketパスワード' is a translated label
  if (/^\$(?:2[abxy]|argon2\w*|scrypt)\$/.test(value)) return false;
  if (/[^\x00-\x7F]/.test(value) && !/\d/.test(value)) return false;
  if (opts.quoted && !issuedKey && (/[\s/]/.test(name) || !looksLikeCredential(value))) return false;
  // 'Password is required' — a message, not a credential
  if (isProse(value)) return false;
  // AUTH_TOKEN: 'auth_token', ForgotPassword: 'forgot-password' — a storage key or route
  if (spellsOwnName(name, value)) return false;
  // '0000…0000': too few distinct characters to be a key. A provider-format
  // placeholder ('ghp_xxxx…') in application code is still reported: it marks
  // where a real key is expected. In tests it is a fixture.
  if (isLowVarietyValue(value) && (opts.inTestFile || !KNOWN_KEY_PREFIX.test(value))) return false;
  // 'passwordpassword', 'abcabcabcabc': too repetitive to be a real credential
  if (!KNOWN_KEY_PREFIX.test(value) && isLowEntropyValue(value)) return false;
  // Test fixtures ('password123', 'correct-horse-battery'); generated-looking keys are still reported
  // ('sk-ant-x' and 'eyJhbGciOi...' are not whole keys).
  if (opts.inTestFile && !(KNOWN_KEY_PREFIX.test(value) && value.length >= 12 && !value.endsWith('...')) && !looksGenerated(value)) return false;
  return true;
}

/** Identifier key, or a string-literal key (`{ 'api_key': … }`, `o['api-key']`). */
function keyName(key: TSESTree.Node, computed: boolean): { name: string; quoted: boolean } | null {
  if (!computed && key.type === AST_NODE_TYPES.Identifier) return { name: key.name, quoted: false };
  if (key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string') return { name: key.value, quoted: true };
  return null;
}

/** No whitespace, and a digit or enough length to be a generated value. */
function looksLikeCredential(value: string): boolean {
  return !/\s/.test(value) && (/\d/.test(value) || value.length >= 20);
}

/** Provider key formats: OpenAI/Stripe `sk-`/`sk_`, AWS `AKIA`, GitHub `ghp_`, Slack `xoxb-`, Google `AIza`, JWTs. */
const KNOWN_KEY_PREFIX = /^(?:sk|pk|rk)[-_]|^AKIA[0-9A-Z]|^gh[pousr]_|^github_pat_|^xox[abposr]-|^AIza|^eyJ[\w-]+\./;

/**
 * Whole keys in formats only their issuer produces: Stripe, OpenAI, Anthropic,
 * AWS, GitHub, GitLab, Slack, npm. Google `AIza…` keys are left out: browser
 * keys (Maps, Firebase) are public by design.
 */
const COMPLETE_PROVIDER_KEY =
  /^(?:[sr]k_(?:live|test)_[0-9A-Za-z]{10,}|sk-(?:ant|proj|svcacct|or-v1)-[\w-]{20,}|sk-[0-9A-Za-z]{32,}|AKIA[0-9A-Z]{16}|gh[pousr]_[0-9A-Za-z]{36,}|github_pat_\w{50,}|glpat-[\w-]{20,}|xox[abpr]-\d+-[\w-]{10,}|npm_[0-9A-Za-z]{36})$/;

function isCompleteProviderKey(value: string): boolean {
  return COMPLETE_PROVIDER_KEY.test(value) && !/example|your|x{4,}/i.test(value) && !isLowVarietyValue(value);
}

/** Who issued a key, by its prefix, and the variable name their docs use for it. */
const PROVIDERS: Array<[prefix: RegExp, provider: string, envName: string]> = [
  [/^[sr]k_/, 'Stripe', 'STRIPE_SECRET_KEY'],
  [/^sk-ant-/, 'Anthropic', 'ANTHROPIC_API_KEY'],
  [/^sk-or-/, 'OpenRouter', 'OPENROUTER_API_KEY'],
  [/^sk-(?:proj|svcacct)-/, 'OpenAI', 'OPENAI_API_KEY'],
  [/^AKIA/, 'AWS access', 'AWS_ACCESS_KEY_ID'],
  [/^gh|^github_/, 'GitHub', 'GITHUB_TOKEN'],
  [/^glpat-/, 'GitLab', 'GITLAB_TOKEN'],
  [/^xox/, 'Slack', 'SLACK_TOKEN'],
  [/^npm_/, 'npm', 'NPM_TOKEN'],
];

/** The provider of a complete key, or null when `literal` is not one. Shared with the Python checks. */
export function providerKey(literal: string): { provider: string; envName: string } | null {
  const value = literal.replace(/^(?:Bearer|Basic|Token)\s+(?=\S+$)/i, '');
  if (!isCompleteProviderKey(value)) return null;
  const known = PROVIDERS.find(([prefix]) => prefix.test(value));
  return known ? { provider: known[1], envName: known[2] } : { provider: 'API', envName: 'API_KEY' };
}

/** Blockchain addresses (`TOKEN = '0xA0b8…'`) and Mapbox public tokens are meant to be public. */
const PUBLIC_VALUE = /^0x[0-9a-f]{40}$|^pk\.eyJ/i;

/**
 * A value some service issued: a provider key format, or an unbroken run of 16
 * or more letters and digits that is random-looking. Dotted or dashed names
 * (`color.primary.500`) have no such run. In tests only provider formats count,
 * and JWTs do not: they are usual fixtures.
 */
function looksIssued(value: string, inTestFile: boolean): boolean {
  if (PUBLIC_VALUE.test(value)) return false;
  if (KNOWN_KEY_PREFIX.test(value)) return !(inTestFile && value.startsWith('eyJ'));
  if (inTestFile || !looksGenerated(value)) return false;
  return value.split(/[^A-Za-z0-9]+/).some((run) => run.length >= 16 && /\d/.test(run) && /[a-z]/i.test(run));
}

/** Test-runner configuration and setup files hold fake credentials for local runs. */
const TEST_CONFIG_FILE = /(?:^|\/)(?:(?:playwright|cypress|vitest|jest)(?:\.[\w-]+)?\.config|(?:jest|vitest)\.setup|setup-?tests|test-?setup)\.[cm]?[jt]s$/i;

/**
 * At most 4 distinct characters once a provider prefix (`sk_live_`) is
 * removed: all zeros, `xxxx`, `xxxxyyyyzzzz`. Real keys and passwords of 8 or
 * more characters almost never repeat that much.
 */
function isLowVarietyValue(value: string): boolean {
  const body = value.replace(/^(?:[a-z]{2,4}[-_])?(?:live|test|prod)?[-_]?/i, '');
  if (body.length < 8) return new Set(value).size <= 2;
  return new Set(body.toLowerCase()).size <= 4;
}

/** Length 20 or more, no whitespace, letters and digits, and random-looking: machine-generated. */
function looksGenerated(value: string): boolean {
  return (
    value.length >= 20 &&
    !/\s/.test(value) &&
    /\d/.test(value) &&
    /[a-z]/i.test(value) &&
    shannonEntropy(value) >= GENERATED_MIN_ENTROPY
  );
}

/**
 * Shannon entropy in bits per character. Random keys score high (hex about
 * 4, base64 about 5); repeated or word-like values score low.
 */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** Below this, with few distinct characters, a value is too repetitive to be a credential. */
const MIN_SECRET_ENTROPY = 2.5;
/** Minimum entropy for a test-file value to count as a generated key. */
const GENERATED_MIN_ENTROPY = 3.0;

/**
 * Too repetitive to be a real secret: very low entropy with few distinct
 * characters ('aaaabbbbaaaa'), or a unit of 2–4 characters repeated
 * ('abcabcabcabc', 'xyxyxyxy'). Longer repeated units stay reported:
 * 'hunter2hunter2' and 'abcdef1234567890abcdef1234567890' are values AI
 * really writes as credentials. Short real passwords ('Admin@123') pass.
 */
function isLowEntropyValue(value: string): boolean {
  if (shannonEntropy(value) < MIN_SECRET_ENTROPY && new Set(value).size <= 6) return true;
  return /^(.{2,4}?)\1{2,}$/.test(value);
}

/** Two or more words separated by whitespace: a message or label. */
function isProse(value: string): boolean {
  return /[a-z]{2,}[,.!?]?\s+[a-z]{2,}/i.test(value.trim());
}

/**
 * The value is the key's own name as a slug or path, with no digits: one
 * path segment equals the name — `'auth_token'`, `'@app/auth_token'`,
 * `'forgot-password'`, `'reset-password/:token'`. A separator is required so a
 * plain-word password (`'adminpassword'`) is still reported.
 */
function spellsOwnName(name: string, value: string): boolean {
  if (/\d/.test(value) || !/^[A-Za-z_\-./:@]+$/.test(value) || !/[_\-./:@]/.test(value)) return false;
  const squash = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, '');
  const key = squash(name);
  if (key.length < 4) return false;
  return value.split(/[./:@]+/).some((segment) => {
    const s = squash(segment);
    // A slug naming the key: 'x-algolia-api-key' (a header name), 'app_session_secret' (a storage key).
    return s === key || (/[_-]/.test(segment) && (s.endsWith(key) || s.startsWith(key)));
  });
}

function getStringValue(node: TSESTree.Expression): string | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value;
  }
  if (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked ?? null;
  }
  return null;
}

function isRuleMetaMessagesProperty(node: TSESTree.Property): boolean {
  if (!node.parent || node.parent.type !== AST_NODE_TYPES.ObjectExpression) {
    return false;
  }

  const parentProperty = node.parent.parent;
  if (!parentProperty || parentProperty.type !== AST_NODE_TYPES.Property) {
    return false;
  }

  return (
    parentProperty.key.type === AST_NODE_TYPES.Identifier &&
    parentProperty.key.name === 'messages'
  );
}

/**
 * Case-insensitive check against the false-positive value set (M8).
 * Also normalizes underscores to hyphens so that 'YOUR_API_KEY' matches
 * 'your-api-key'.
 */
function isFalsePositiveValue(value: string): boolean {
  const normalized = value.toLowerCase().replace(/_/g, '-');
  return FALSE_POSITIVE_VALUES.has(normalized);
}

function toEnvVarName(name: string): string {
  // Convert camelCase/PascalCase to UPPER_SNAKE_CASE
  return name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[-\s]/g, '_')
    .toUpperCase();
}

function getProcessEnvAccessText(envName: string): string {
  if (/^[A-Z_$][A-Z0-9_$]*$/.test(envName)) {
    return `process.env.${envName}`;
  }

  return `process.env['${envName.replace(/'/g, "\\'")}']`;
}

export default noHardcodedSecret;
