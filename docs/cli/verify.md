# verify

One verdict for the current change, for an agent to check before calling work done, or a person before merging.

```bash
ai-guard verify                # uncommitted changes vs HEAD
ai-guard verify --base main    # everything on this branch
ai-guard verify --json         # machine-readable verdict
```

| Option | Description |
|---|---|
| `--base <ref>` | Compare through the merge-base with this ref |
| `--staged` | Verify staged changes only |
| `--preset <name>` | Lint preset: `agent` (default), `recommended`, `strict`, `security` |
| `--strict` | Also fail on findings to disclose (duplicates are reported but never fail) |
| `--no-duplicates` | Skip duplicate-code detection |
| `--json` | Output the verdict as JSON |

**Exit codes:** `0` pass, `1` blocking findings, `2` the change couldn't be fully verified (Git failure, or a file that doesn't parse).

## What it checks

| Source | Blocking | To disclose |
|---|---|---|
| **Lint**, on lines the change added or edited | Errors in the preset, plus `no-placeholder-implementation`, `no-tautological-assertion`, `no-test-env-branch` | `no-assertionless-test`, `no-silent-fallback`, `no-unsanitized-html` |
| **Python code**, on lines the change added or edited (see below) | Stubs and elided code, `except: pass`, hardcoded secrets, SQL built by formatting, shell commands built from values, dynamic `eval`/`exec` | `yaml.load` without a safe Loader, `verify=False`, imports nothing in the repository provides |
| **[Test integrity](test-integrity.md)** | Focused tests | Deleted, skipped, removed or weakened tests |
| **[Agent config](scan-agent-config.md)** the change touched | Hidden text, inline secrets, exfiltration | Unpinned MCP servers and other warnings |
| **[Duplicates](duplicates.md)**, code the change copied from elsewhere in the repository | Never | Every duplicate the change introduced (skipped in repositories with more than 1,000 candidate files) |

**Only what the change introduced counts.** Problems already in a touched file are counted but never block, so an agent isn't pushed into fixing legacy code it didn't write. Deleted lines count too: emptying a `catch` body is attributed to the change even though the `catch` line itself didn't change.

**Disclosures** don't fail the verdict. Tests sometimes should change, so the requirement is that the user gets told.

## Python checks

Changed `.py` files are checked by a built-in tokenizer (no Python installation needed, nothing is executed). Findings use virtual rule IDs `ai-guard/python/<check>`:

| Check | Level | Reports | Stays quiet on |
|---|---|---|---|
| `placeholder-implementation` | blocking | A function whose body is only `pass` / `...` / `return None` / `raise NotImplementedError` and is marked unfinished (`# TODO`, `# FIXME`, "not implemented yet"); a top-level function that only raises `NotImplementedError`; comments such as `# ... rest of the code unchanged` that stand in for deleted code | `@abstractmethod`, `@overload`, `@singledispatch`, `Protocol`/`ABC` classes, base classes ("subclasses must implement"), fallbacks in `except ImportError:`, test files, `.pyi` stubs |
| `empty-except` | blocking | `except:`, `except Exception:` or `except BaseException:` whose body is only `pass` | Specific exceptions (`except FileNotFoundError: pass`) and handlers with a comment saying why |
| `hardcoded-secret` | blocking | Credentials in assignments, keyword arguments, defaults and dict literals, using the same heuristics as `no-hardcoded-secret` | Environment lookups, placeholders, labels, f-strings, docstrings, short fixtures in tests |
| `sql-string-format` | blocking | `execute()`, `text()` and `read_sql()` given SQL built with f-strings, `%`, `.format()` or `+`, directly or through a variable | Parameterized queries; f-strings that only interpolate UPPER_CASE constants |
| `shell-injection` | blocking | `os.system`/`os.popen`/`subprocess.getoutput`, or `subprocess.*(..., shell=True)`, with a command built from values | Argument lists, constant commands |
| `eval-dynamic` | blocking | `eval()`/`exec()` of anything but a string literal | `model.eval()`, `ast.literal_eval`, a module's own `eval`, tests, `setup.py` |
| `unsafe-yaml-load` | disclose | `yaml.load` without `SafeLoader`/`CSafeLoader` | `yaml.safe_load` |
| `tls-verify-disabled` | disclose | `verify=False` passed to an HTTP client call (`requests`, `httpx`, `boto3`, …) or `session.verify = False` | Unrelated `verify` parameters |
| `undeclared-import` | disclose | An import that is not the standard library, not a module in the repository, and not provided by any package in `requirements*.txt`, `pyproject.toml`, `Pipfile`, `setup.py`/`setup.cfg` or `environment.yml` (module names such as `yaml`, `cv2`, `bs4` are mapped to their projects) | Imports inside `try:` / `if TYPE_CHECKING:` / platform checks; repositories without any Python dependency file |

The Claude Code PostToolUse hook runs the same checks on each edited `.py` file and reports only what the edit introduced compared with the session's starting version (undeclared imports are left to the check when Claude finishes).

## In Claude Code

`ai-guard init-hooks --agent claude` and the AI Guard plugin run this automatically when Claude finishes. See [Claude Code integration](../integrations/claude-code.md).
