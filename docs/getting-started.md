# Getting Started

## Install

```bash
npm i -D eslint-plugin-ai-guard
```

## ESLint 9 and 10 (flat config)

```js
import aiGuard from 'eslint-plugin-ai-guard';

export default [aiGuard.configs['flat/recommended']];
```

## ESLint 8 (eslintrc)

```js
module.exports = {
  plugins: ['ai-guard'],
  extends: ['plugin:ai-guard/recommended'],
};
```

## Presets

- `recommended`: adoption-first, low-noise defaults
- `strict`: all rules at error
- `security`: security-only rules
- `agent`: focused high-signal rules for AI agent workflows
