import { describe, expect, it } from 'vitest';
import { checkPython, maskStrings } from '../../cli/utils/python/checks';
import { loadPythonProject, undeclaredImports } from '../../cli/utils/python/imports';

const ids = (code: string, file = 'app/service.py'): string[] => checkPython(code, file).map((i) => i.ruleId.replace('ai-guard/python/', ''));
const lines = (...l: string[]): string => l.join('\n') + '\n';

describe('maskStrings', () => {
  it('keeps positions and hides string contents', () => {
    const code = `f("a(b", 'c,d') + x`;
    const masked = maskStrings(code);
    expect(masked).toHaveLength(code.length);
    expect(masked.replace(/\u0001/g, '_')).toBe('f(_____, _____) + x');
  });
});

describe('placeholder-implementation', () => {
  it('reports stubs marked as unfinished', () => {
    expect(ids(lines('def charge(order):', '    # TODO: implement payment', '    pass'))).toEqual(['placeholder-implementation']);
    expect(ids(lines('def charge(order):', '    """Not implemented yet."""', '    return None'))).toEqual(['placeholder-implementation']);
    expect(ids(lines('async def sync_users():', '    raise NotImplementedError'))).toEqual(['placeholder-implementation']);
    expect(ids(lines('def parse(x): pass  # TODO'))).toEqual(['placeholder-implementation']);
    expect(ids(lines('class Billing:', '    def refund(self, order):', '        raise NotImplementedError("not implemented yet")'))).toEqual(['placeholder-implementation']);
  });

  it('reports elision comments that stand in for code', () => {
    expect(ids(lines('def a():', '    return 1', '', '# ... rest of the code remains the same'))).toEqual(['placeholder-implementation']);
    expect(ids(lines('class A:', '    def a(self):', '        return 1', '    # existing methods unchanged'))).toEqual(['placeholder-implementation']);
  });

  it('accepts intentional empty bodies and abstract contracts', () => {
    expect(ids(lines('def noop():', '    pass'))).toEqual([]);
    expect(ids(lines('class Base:', '    def save(self):', '        raise NotImplementedError'))).toEqual([]);
    expect(ids(lines('class Storage:', '    def save(self):', '        raise NotImplementedError("Subclasses must implement save")'))).toEqual([]);
    expect(ids(lines('from abc import ABC, abstractmethod', 'class Repo(ABC):', '    @abstractmethod', '    def get(self):', '        # TODO document', '        ...'))).toEqual([]);
    expect(ids(lines('from typing import Protocol', 'class Greeter(Protocol):', '    def greet(self) -> str: ...'))).toEqual([]);
    expect(ids(lines('from typing import overload', '@overload', 'def f(x: int) -> int: ...'))).toEqual([]);
    expect(ids(lines('from functools import singledispatch', '@singledispatch', 'def show(x):', '    raise NotImplementedError'))).toEqual([]);
    expect(ids(lines('class NotFound(Exception):', '    pass'))).toEqual([]);
    // Shapes from CPython and matplotlib.
    expect(ids(lines('class SystemRandom:', '    def seed(self, *args):', '        "Stub method.  Not used for a system random number generator."', '        return None'))).toEqual([]);
    expect(ids(lines('class LayoutEngine:', '    def execute(self, fig):', '        # subclasses must implement this.', '        raise NotImplementedError'))).toEqual([]);
    expect(ids(lines('class Colormap:', '    def reversed(self):', '        """This function is not implemented for the base class."""', '        raise NotImplementedError()'))).toEqual([]);
    expect(ids(lines('try:', '    from _ctypes import fast', 'except ImportError:', '    def fast(*args):', '        raise NotImplementedError'))).toEqual([]);
    expect(ids(lines('def nameprep(s):', "    raise NotImplementedError('IDNA 2008 does not utilise nameprep protocol')"))).toEqual([]);
    expect(ids(lines('def connect():', '    check(user)', '    # FIXME: also check that good credentials succeed; Gmane is anonymous, at least as used', '    # for the other tests.'))).toEqual([]);
    // Section labels followed by code are not elisions.
    expect(ids(lines('# Other helpers', 'def b():', '    return 2'))).toEqual([]);
    // Stubs in tests are test-integrity's concern.
    expect(ids(lines('def test_later():', '    # TODO', '    pass'), 'tests/test_x.py')).toEqual([]);
    // Markers inside strings are text, not comments.
    expect(ids(lines('MSG = "# ... rest of the code"'))).toEqual([]);
  });
});

describe('empty-except', () => {
  it('reports broad handlers that only pass', () => {
    expect(ids(lines('try:', '    run()', 'except:', '    pass'))).toEqual(['empty-except']);
    expect(ids(lines('try:', '    run()', 'except Exception as e:', '    pass'))).toEqual(['empty-except']);
    expect(ids(lines('try:', '    run()', 'except (ValueError, Exception): ...'))).toEqual(['empty-except']);
  });

  it('accepts specific exceptions, explained ones and real handlers', () => {
    expect(ids(lines('try:', '    os.remove(p)', 'except FileNotFoundError:', '    pass'))).toEqual([]);
    expect(ids(lines('try:', '    run()', 'except Exception:', '    pass  # best effort: telemetry must never break the request'))).toEqual([]);
    expect(ids(lines('try:', '    run()', 'except Exception:', '    # the cache is optional', '    pass'))).toEqual([]);
    expect(ids(lines('try:', '    run()', 'except Exception:', '    log.exception("run failed")'))).toEqual([]);
    expect(ids(lines('try:', '    run()', 'except MyException:', '    pass'))).toEqual([]);
  });
});

describe('hardcoded-secret', () => {
  it('reports credentials in assignments, keyword arguments, defaults and dicts', () => {
    expect(ids(lines('OPENAI_API_KEY = "sk-proj-4f9a8b7c6d5e"'))).toEqual(['hardcoded-secret']);
    expect(ids(lines('class C:', '    def __init__(self):', '        self.client_secret = "a8f5f167f44f4964e6c998dee827110c"'))).toEqual(['hardcoded-secret']);
    expect(ids(lines('client = Client(api_key="AKIAIOSFODNN7EXAMPLE1")'))).toEqual(['hardcoded-secret']);
    expect(ids(lines('def connect(password: str = "hunter2hunter2"):', '    return password'))).toEqual(['hardcoded-secret']);
    expect(ids(lines('CONFIG = {"api_key": "ghp_16C7e42F292c6912E7710c838347Ae178B4a"}'))).toEqual(['hardcoded-secret']);
  });

  it('accepts environment lookups, placeholders, labels and comparisons', () => {
    expect(ids(lines('API_KEY = os.environ["API_KEY"]'))).toEqual([]);
    expect(ids(lines('API_KEY = "OPENAI_API_KEY"'))).toEqual([]);
    expect(ids(lines('PASSWORD_LABEL = "Enter your password"'))).toEqual([]);
    expect(ids(lines('password = "changeme"'))).toEqual([]);
    expect(ids(lines('API_KEY_HEADER = "x-api-key-header"'))).toEqual([]);
    expect(ids(lines('if password == "hunter2hunter2":', '    pass'))).toEqual([]);
    expect(ids(lines('token = f"{prefix}-{suffix}-value"'))).toEqual([]);
    expect(ids(lines('def test_login():', '    login(password="password123")'), 'tests/test_auth.py')).toEqual([]);
    // Examples inside docstrings are text.
    expect(ids(lines('"""Usage: Client(api_key="sk-live-4f9a8b7c6d5e4f3a")"""'))).toEqual([]);
  });
});

describe('sql-string-format', () => {
  it('reports SQL built by formatting', () => {
    expect(ids(lines('cur.execute(f"SELECT * FROM users WHERE id = {user_id}")'))).toEqual(['sql-string-format']);
    expect(ids(lines('cur.execute("SELECT * FROM users WHERE name = \'%s\'" % name)'))).toEqual(['sql-string-format']);
    expect(ids(lines('cur.execute("DELETE FROM t WHERE id = {}".format(i))'))).toEqual(['sql-string-format']);
    expect(ids(lines('db.session.execute(text("UPDATE users SET name = \'" + name + "\'"))'))).toEqual(['sql-string-format']);
    const viaVariable = checkPython(lines('def find(cur, email):', '    query = f"SELECT id FROM users WHERE email = \'{email}\'"', '    cur.execute(query)'), 'app/db.py');
    expect(viaVariable.map((i) => [i.ruleId, i.line])).toEqual([['ai-guard/python/sql-string-format', 2]]);
  });

  it('accepts parameterized queries and constant table names', () => {
    expect(ids(lines('cur.execute("SELECT * FROM users WHERE id = %s", (user_id,))'))).toEqual([]);
    expect(ids(lines('cur.execute("SELECT * FROM users WHERE id = :id", {"id": user_id})'))).toEqual([]);
    expect(ids(lines('cur.execute(f"SELECT * FROM {TABLE} WHERE id = %s", (user_id,))'))).toEqual([]);
    expect(ids(lines('log.info(f"select from {where}")'))).toEqual([]);
    expect(ids(lines('query = f"SELECT id FROM users WHERE email = \'{email}\'"', 'query = "SELECT 1 FROM t"', 'cur.execute(query)'))).toEqual([]);
  });
});

describe('shell-injection and eval-dynamic', () => {
  it('reports shell commands and code built at run time', () => {
    expect(ids(lines('subprocess.run(f"git log {ref}", shell=True)'))).toEqual(['shell-injection']);
    expect(ids(lines('os.system("rm -rf " + path)'))).toEqual(['shell-injection']);
    expect(ids(lines('out = subprocess.getoutput("ls %s" % d)'))).toEqual(['shell-injection']);
    expect(ids(lines('result = eval(request.args["expr"])'))).toEqual(['eval-dynamic']);
    expect(ids(lines('exec(code_from_user)'))).toEqual(['eval-dynamic']);
  });

  it('accepts argument lists, constant commands and look-alikes', () => {
    expect(ids(lines('subprocess.run(["git", "log", ref])'))).toEqual([]);
    expect(ids(lines('subprocess.run(f"git log {ref}")'))).toEqual([]); // no shell: the f-string is one argv entry
    expect(ids(lines('subprocess.run("make build", shell=True)'))).toEqual([]);
    expect(ids(lines('model.eval()'))).toEqual([]);
    expect(ids(lines('value = ast.literal_eval(text)'))).toEqual([]);
    expect(ids(lines('exec("print(1)")'))).toEqual([]);
    expect(ids(lines('exec(open("version.py").read())'), 'setup.py')).toEqual([]);
    expect(ids(lines('def test_roundtrip():', '    assert eval(repr(z)) == z'), 'tests/test_repr.py')).toEqual([]);
    expect(ids(lines('def eval(image, *args):', '    return image.point(args[0])', 'out = eval(img, fn)'))).toEqual([]);
    expect(ids(lines('from asteval import eval', 'x = eval(expr)'))).toEqual([]);
  });
});

describe('unsafe-yaml-load and tls-verify-disabled', () => {
  it('reports unsafe loaders and disabled verification', () => {
    expect(ids(lines('data = yaml.load(f)'))).toEqual(['unsafe-yaml-load']);
    expect(ids(lines('data = yaml.load(f, Loader=yaml.Loader)'))).toEqual(['unsafe-yaml-load']);
    expect(ids(lines('r = requests.get(url, verify=False)'))).toEqual(['tls-verify-disabled']);
    expect(ids(lines('client = httpx.AsyncClient(timeout=5, verify=False)'))).toEqual(['tls-verify-disabled']);
    expect(ids(lines('session.verify = False'))).toEqual(['tls-verify-disabled']);
    expect(ids(lines('s3 = boto3.client("s3", verify=False)'))).toEqual(['tls-verify-disabled']);
  });

  it('ignores verify flags that are not about TLS', () => {
    expect(ids(lines('@array_function_dispatch(_dispatcher, verify=False)', 'def f(x):', '    return x'))).toEqual([]);
    expect(ids(lines('def __init__(self, filename=None, sign=False, verify=False):', '    self.verify = verify'))).toEqual([]);
  });

  it('accepts safe loaders and verification', () => {
    expect(ids(lines('data = yaml.safe_load(f)'))).toEqual([]);
    expect(ids(lines('data = yaml.load(f, Loader=yaml.SafeLoader)'))).toEqual([]);
    expect(ids(lines('data = yaml.load(f, yaml.CSafeLoader)'))).toEqual([]);
    expect(ids(lines('r = requests.get(url, verify="/etc/ssl/ca.pem")'))).toEqual([]);
    expect(ids(lines('VERIFY = False'))).toEqual([]);
  });
});

describe('robustness', () => {
  it('never throws on malformed or unusual input', () => {
    for (const code of ['def (', '"""unterminated', 'x = (\n', 'except', '\t\tif x:\n pass', 'f"{', 'class :', '\\\n', '']) {
      expect(() => checkPython(code, 'a.py')).not.toThrow();
    }
  });

  it('stays fast on inputs that make naive regexes backtrack', () => {
    const start = Date.now();
    // Shape from CPython's gettext.py: exec of a long triple-quoted template formatted with %.
    checkPython(`exec('''if True:\n${'    x = 1\n'.repeat(400)}''' % result, ns)\n`, 'a.py');
    checkPython(`x = f"${'\\\\'.repeat(5000)}\n`, 'a.py');
    checkPython(`cur.execute(f"SELECT ${'\\\\a'.repeat(5000)}\n`, 'a.py');
    checkPython(`${'('.repeat(3000)}${')'.repeat(3000)}\n`, 'a.py');
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('skips type stubs and non-Python files', () => {
    expect(ids('def f():\n    # TODO\n    pass\n', 'pkg/mod.pyi')).toEqual([]);
    expect(ids('def f():\n    # TODO\n    pass\n', 'pkg/mod.js')).toEqual([]);
  });
});

describe('undeclared-import', () => {
  const project = loadPythonProject('/nonexistent', []);
  it('is null without any manifest', () => {
    expect(project).toBeNull();
  });

  const withManifest = {
    local: new Set(['app', 'utils', 'tests']),
    declared: new Set(['requests', 'pyyaml', 'psycopg2-binary', 'grpcio', 'django', 'djangorestframework', 'python-dotenv', 'beautifulsoup4']),
    manifests: ['requirements.txt'],
  };
  const found = (code: string): string[] => undeclaredImports(code, withManifest).map((i) => i.message.split('`')[1]);

  it('reports modules that nothing provides', () => {
    expect(found(lines('import requests', 'import fastjsonx'))).toEqual(['fastjsonx']);
    expect(found(lines('from openai_helpers.client import Client'))).toEqual(['openai_helpers']);
  });

  it('accepts the standard library, local modules, declared packages and their import names', () => {
    expect(found(lines(
      'import os, sys, json',
      'from __future__ import annotations',
      'import yaml',
      'import psycopg2',
      'import grpc',
      'from bs4 import BeautifulSoup',
      'from dotenv import load_dotenv',
      'from rest_framework import serializers',
      'from django.db import models',
      'from app.models import User',
      'from . import views',
      'from .utils import helper',
      'import pytest',
      'from google.cloud import storage',
    ))).toEqual([]);
  });

  it('accepts optional and platform-specific imports', () => {
    expect(found(lines('try:', '    import ujson as json', 'except ImportError:', '    import json'))).toEqual([]);
    expect(found(lines('from typing import TYPE_CHECKING', 'if TYPE_CHECKING:', '    from mypy_boto3_s3 import S3Client'))).toEqual([]);
    expect(found(lines('import sys', 'if sys.platform == "win32":', '    import winshell'))).toEqual([]);
  });

  // False positives found by running verify on djangoproject.com, netbox,
  // full-stack-fastapi-template and openai/whisper.
  const real = (declared: string[]) => (code: string): string[] =>
    undeclaredImports(code, { local: new Set(['app']), declared: new Set(declared), manifests: ['requirements.txt'] }).map((i) => i.message.split('`')[1]);

  it('maps import names that differ from the package name', () => {
    const f = real(['django', 'django-money', 'social-auth-app-django', 'social-auth-core', 'djangorestframework-simplejwt']);
    expect(f(lines('from djmoney.models.fields import MoneyField', 'from social_django.utils import psa', 'from social_core.backends.github import GithubOAuth2', 'from rest_framework_simplejwt.views import TokenObtainPairView'))).toEqual([]);
  });

  it('accepts modules a declared package installs as a required dependency', () => {
    expect(real(['fastapi', 'sqlmodel', 'alembic'])(lines('from starlette.middleware.cors import CORSMiddleware', 'import sqlalchemy as sa', 'from pydantic import BaseModel'))).toEqual([]);
    expect(real(['tiktoken', 'torch'])(lines('import regex as re'))).toEqual([]);
    expect(real(['boto3'])(lines('from botocore.config import Config'))).toEqual([]);
  });

  it('still reports a module when the package that would provide it is not declared', () => {
    expect(real(['django'])(lines('from botocore.config import Config', 'from starlette.requests import Request'))).toEqual(['botocore', 'starlette']);
  });
});
