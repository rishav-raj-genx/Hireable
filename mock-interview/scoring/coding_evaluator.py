"""Coding evaluation engine for Round 2: DSA and Web Development IDE challenges."""

from __future__ import annotations

import contextlib
import json
import os
import signal
import subprocess
import sys
import tempfile
from typing import Any, Literal

from pydantic import BaseModel, Field


class CodingProblem(BaseModel):
    id: str
    title: str
    category: Literal["DSA", "Web Development"]
    difficulty: Literal["Easy", "Medium", "Hard"]
    description: str
    constraints: list[str]
    starter_code: dict[str, str]
    test_cases: list[dict[str, Any]]
    optimal_solution: dict[str, str]
    optimal_time_complexity: str
    optimal_space_complexity: str


CODING_PROBLEM_BANK: dict[str, CodingProblem] = {
    "two_sum": CodingProblem(
        id="two_sum",
        title="Two Sum Target Indices",
        category="DSA",
        difficulty="Easy",
        description=(
            "Given an array of integers nums and an integer target, return indices of the "
            "two numbers such that they add up to target. You may assume each input has "
            "exactly one solution, and you may not use the same element twice."
        ),
        constraints=[
            "2 <= nums.length <= 10^4",
            "-10^9 <= nums[i] <= 10^9",
            "Only one valid answer exists.",
        ],
        starter_code={
            "python": "def two_sum(nums: list[int], target: int) -> list[int]:\n    # Write your solution here\n    pass\n",
            "javascript": "function twoSum(nums, target) {\n  // Write your solution here\n  return [];\n}\n",
            "typescript": "function twoSum(nums: number[], target: number): number[] {\n  // Write your solution here\n  return [];\n}\n",
        },
        test_cases=[
            {"input": {"nums": [2, 7, 11, 15], "target": 9}, "expected": [0, 1]},
            {"input": {"nums": [3, 2, 4], "target": 6}, "expected": [1, 2]},
            {"input": {"nums": [3, 3], "target": 6}, "expected": [0, 1]},
        ],
        optimal_solution={
            "python": (
                "def two_sum(nums: list[int], target: int) -> list[int]:\n"
                "    seen = {}\n"
                "    for idx, num in enumerate(nums):\n"
                "        complement = target - num\n"
                "        if complement in seen:\n"
                "            return [seen[complement], idx]\n"
                "        seen[num] = idx\n"
                "    return []\n"
            ),
            "javascript": (
                "function twoSum(nums, target) {\n"
                "  const seen = new Map();\n"
                "  for (let i = 0; i < nums.length; i++) {\n"
                "    const complement = target - nums[i];\n"
                "    if (seen.has(complement)) {\n"
                "      return [seen.get(complement), i];\n"
                "    }\n"
                "    seen.set(nums[i], i);\n"
                "  }\n"
                "  return [];\n"
                "}\n"
            ),
        },
        optimal_time_complexity="O(N)",
        optimal_space_complexity="O(N)",
    ),
    "lru_cache": CodingProblem(
        id="lru_cache",
        title="LRU Cache Implementation",
        category="DSA",
        difficulty="Medium",
        description=(
            "Design a data structure that follows the constraints of a Least Recently Used (LRU) cache. "
            "Implement the LRUCache class with get(key) and put(key, value) in O(1) average time complexity."
        ),
        constraints=[
            "1 <= capacity <= 3000",
            "0 <= key <= 10^4",
            "0 <= value <= 10^5",
            "At most 2 * 10^5 calls will be made to get and put.",
        ],
        starter_code={
            "python": (
                "class LRUCache:\n"
                "    def __init__(self, capacity: int):\n"
                "        self.capacity = capacity\n\n"
                "    def get(self, key: int) -> int:\n"
                "        return -1\n\n"
                "    def put(self, key: int, value: int) -> None:\n"
                "        pass\n"
            ),
            "javascript": (
                "class LRUCache {\n"
                "  constructor(capacity) {\n"
                "    this.capacity = capacity;\n"
                "  }\n"
                "  get(key) {\n"
                "    return -1;\n"
                "  }\n"
                "  put(key, value) {}\n"
                "}\n"
            ),
        },
        test_cases=[
            {"operations": ["put(1, 1)", "put(2, 2)", "get(1)", "put(3, 3)", "get(2)"], "expected": [None, None, 1, None, -1]},
        ],
        optimal_solution={
            "python": (
                "from collections import OrderedDict\n\n"
                "class LRUCache:\n"
                "    def __init__(self, capacity: int):\n"
                "        self.capacity = capacity\n"
                "        self.cache = OrderedDict()\n\n"
                "    def get(self, key: int) -> int:\n"
                "        if key not in self.cache:\n"
                "            return -1\n"
                "        self.cache.move_to_end(key)\n"
                "        return self.cache[key]\n\n"
                "    def put(self, key: int, value: int) -> None:\n"
                "        if key in self.cache:\n"
                "            self.cache.move_to_end(key)\n"
                "        self.cache[key] = value\n"
                "        if len(self.cache) > self.capacity:\n"
                "            self.cache.popitem(last=False)\n"
            ),
            "javascript": (
                "class LRUCache {\n"
                "  constructor(capacity) {\n"
                "    this.capacity = capacity;\n"
                "    this.map = new Map();\n"
                "  }\n"
                "  get(key) {\n"
                "    if (!this.map.has(key)) return -1;\n"
                "    const val = this.map.get(key);\n"
                "    this.map.delete(key);\n"
                "    this.map.set(key, val);\n"
                "    return val;\n"
                "  }\n"
                "  put(key, value) {\n"
                "    if (this.map.has(key)) this.map.delete(key);\n"
                "    this.map.set(key, value);\n"
                "    if (this.map.size > this.capacity) {\n"
                "      const firstKey = this.map.keys().next().value;\n"
                "      this.map.delete(firstKey);\n"
                "    }\n"
                "  }\n"
                "}\n"
            ),
        },
        optimal_time_complexity="O(1) for both get and put",
        optimal_space_complexity="O(capacity)",
    ),
    "use_debounce": CodingProblem(
        id="use_debounce",
        title="Debounced Search & Function Hook",
        category="Web Development",
        difficulty="Medium",
        description=(
            "Implement a debounced function or custom hook `debounce(fn, delayMs)` that delays invoking `fn` "
            "until after `delayMs` milliseconds have elapsed since the last time the debounced function was invoked. "
            "Include a `.cancel()` method to clear pending timer executions."
        ),
        constraints=[
            "Must clear previous timeouts on consecutive calls.",
            "Must preserve the correct `this` context and argument forwarding.",
            "Must provide a .cancel() method for component unmount safety.",
        ],
        starter_code={
            "javascript": (
                "function debounce(fn, delayMs) {\n"
                "  // Return debounced function with .cancel() method\n"
                "  function debounced(...args) {}\n"
                "  debounced.cancel = () => {};\n"
                "  return debounced;\n"
                "}\n"
            ),
            "typescript": (
                "function debounce<T extends (...args: any[]) => any>(\n"
                "  fn: T,\n"
                "  delayMs: number\n"
                "): ((...args: Parameters<T>) => void) & { cancel: () => void } {\n"
                "  // Write your TypeScript debounce implementation here\n"
                "  const debounced = (...args: Parameters<T>) => {};\n"
                "  debounced.cancel = () => {};\n"
                "  return debounced as any;\n"
                "}\n"
            ),
            "python": (
                "import threading\n\n"
                "def debounce(wait_sec):\n"
                "    # Decorator implementing debounce with threading.Timer\n"
                "    pass\n"
            ),
        },
        test_cases=[
            {"input": {"calls": 3, "intervalMs": 50, "delayMs": 150}, "expected": "1 final invocation"},
        ],
        optimal_solution={
            "javascript": (
                "function debounce(fn, delayMs) {\n"
                "  let timerId = null;\n"
                "  function debounced(...args) {\n"
                "    if (timerId !== null) {\n"
                "      clearTimeout(timerId);\n"
                "    }\n"
                "    timerId = setTimeout(() => {\n"
                "      fn.apply(this, args);\n"
                "      timerId = null;\n"
                "    }, delayMs);\n"
                "  }\n"
                "  debounced.cancel = () => {\n"
                "    if (timerId !== null) {\n"
                "      clearTimeout(timerId);\n"
                "      timerId = null;\n"
                "    }\n"
                "  };\n"
                "  return debounced;\n"
                "}\n"
            ),
        },
        optimal_time_complexity="O(1) execution overhead",
        optimal_space_complexity="O(1) closure state",
    ),
    "fetch_with_retry": CodingProblem(
        id="fetch_with_retry",
        title="Resilient Fetch with Exponential Backoff",
        category="Web Development",
        difficulty="Medium",
        description=(
            "Implement an asynchronous utility `fetchWithRetry(url, options, maxRetries, backoffMs)` that attempts "
            "an HTTP fetch request. If the request fails with a network error or 5xx status code, it retries up to "
            "`maxRetries` times with exponential backoff (e.g. backoffMs * 2^(attempt-1)). 4xx client errors should not retry."
        ),
        constraints=[
            "1 <= maxRetries <= 5",
            "100 <= backoffMs <= 5000",
            "Do not retry on HTTP 400-499 errors.",
        ],
        starter_code={
            "javascript": (
                "async function fetchWithRetry(url, options = {}, maxRetries = 3, backoffMs = 200) {\n"
                "  // Write your resilient fetch function here\n"
                "}\n"
            ),
            "typescript": (
                "async function fetchWithRetry(\n"
                "  url: string,\n"
                "  options: RequestInit = {},\n"
                "  maxRetries: number = 3,\n"
                "  backoffMs: number = 200\n"
                "): Promise<Response> {\n"
                "  // Write your resilient fetch function here\n"
                "  throw new Error('Not implemented');\n"
                "}\n"
            ),
            "python": (
                "import time\n"
                "import urllib.request\n\n"
                "def request_with_retry(url: str, max_retries: int = 3, backoff_sec: float = 0.2):\n"
                "    # Write Python urllib retry loop with exponential backoff\n"
                "    pass\n"
            ),
        },
        test_cases=[
            {"scenario": "Immediate 200 OK", "expected": "Succeeds attempt 1"},
            {"scenario": "503 then 200", "expected": "Retries and succeeds on attempt 2"},
            {"scenario": "404 Not Found", "expected": "Throws immediately without retry"},
        ],
        optimal_solution={
            "javascript": (
                "async function fetchWithRetry(url, options = {}, maxRetries = 3, backoffMs = 200) {\n"
                "  let lastError = null;\n"
                "  for (let attempt = 0; attempt <= maxRetries; attempt++) {\n"
                "    try {\n"
                "      const res = await fetch(url, options);\n"
                "      if (res.ok) return res;\n"
                "      if (res.status >= 400 && res.status < 500) {\n"
                "        return res; // Client errors fail fast\n"
                "      }\n"
                "      throw new Error(`Server returned HTTP ${res.status}`);\n"
                "    } catch (err) {\n"
                "      lastError = err;\n"
                "      if (attempt === maxRetries) break;\n"
                "      const waitTime = backoffMs * Math.pow(2, attempt);\n"
                "      await new Promise((resolve) => setTimeout(resolve, waitTime));\n"
                "    }\n"
                "  }\n"
                "  throw lastError;\n"
                "}\n"
            ),
        },
        optimal_time_complexity="O(1) execution logic",
        optimal_space_complexity="O(1)",
    ),
}


class CodingEvaluationResult(BaseModel):
    problem_id: str
    problem_title: str
    overall_score: int = Field(ge=0, le=100)
    passed_tests: int
    total_tests: int
    estimated_time_complexity: str
    estimated_space_complexity: str
    optimal_time_complexity: str
    optimal_space_complexity: str
    complexity_comparison: str
    code_quality_feedback: str
    strengths: list[str]
    improvement_areas: list[str]
    interviewer_follow_up: str
    next_problem_id: str | None = None
    round1_completed: bool = True
    optimal_solution_code: str = ""
    optimal_code_diff_note: str
    evaluation_mode: str = "static_ast_analysis"
    test_execution_status: str = "sandbox_pending"
    is_provisional: bool = True


def _analyze_code_statically(problem_id: str, language: str, code: str) -> dict[str, Any]:
    """Perform safe static AST structure analysis without executing untrusted code on the host."""
    problem = CODING_PROBLEM_BANK.get(problem_id)
    total_tests = len(problem.test_cases) if problem else 0
    cleaned = code.strip()

    has_valid_syntax = False
    has_target_function = False
    has_loops = False
    has_hash_struct = False
    has_error_handling = False

    syntax_error_details = ""
    if language == "python":
        import ast

        # Check for cross-language mismatch (e.g. JavaScript written when Python is selected)
        js_indicators = ["async function", "function ", "const ", "let ", "var ", "console.log", "=== ", " !== "]
        found_js = [ind for ind in js_indicators if ind in cleaned]
        if found_js:
            has_valid_syntax = False
            first_found = found_js[0].strip()
            syntax_error_details = f"SyntaxError: invalid syntax near '{first_found}'. JavaScript syntax cannot be executed in Python mode. Please switch language to JavaScript or write Python code."
        else:
            try:
                tree = ast.parse(cleaned)
                has_valid_syntax = True
                for node in ast.walk(tree):
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        if problem_id == "two_sum" and "two_sum" in node.name.lower() or problem_id == "fetch_with_retry" or problem_id == "use_debounce":
                            has_target_function = True
                    elif isinstance(node, ast.ClassDef):
                        if problem_id == "lru_cache" and "lru" in node.name.lower():
                            has_target_function = True
                    elif isinstance(node, (ast.For, ast.While)):
                        has_loops = True
                    elif isinstance(node, (ast.Dict, ast.Set)):
                        has_hash_struct = True
                    elif isinstance(node, ast.Try):
                        has_error_handling = True
            except SyntaxError as e:
                has_valid_syntax = False
                syntax_error_details = f"SyntaxError: invalid syntax on line {e.lineno}: {e.msg}"

    elif language in {"javascript", "typescript"}:
        py_indicators = ["def ", "elif ", "import sys", "print(", "__init__"]
        found_py = [ind for ind in py_indicators if ind in cleaned]
        if found_py:
            has_valid_syntax = False
            first_found = found_py[0].strip()
            syntax_error_details = f"SyntaxError: invalid syntax near '{first_found}'. Python syntax cannot be executed in JavaScript mode. Please switch language to Python or write JavaScript code."
        else:
            open_braces = cleaned.count("{")
            close_braces = cleaned.count("}")
            if open_braces != close_braces:
                has_valid_syntax = False
                syntax_error_details = f"SyntaxError: Unmatched curly braces (opened {open_braces}, closed {close_braces})."
            else:
                has_valid_syntax = len(cleaned.splitlines()) >= 2
                if problem_id == "two_sum":
                    has_target_function = "twoSum" in cleaned or "function" in cleaned or "=>" in cleaned
                    has_hash_struct = "Map" in cleaned or "seen" in cleaned or "{}" in cleaned
                elif problem_id == "lru_cache":
                    has_target_function = "LRUCache" in cleaned or "class" in cleaned
                    has_hash_struct = "Map" in cleaned or "cache" in cleaned
                elif problem_id == "use_debounce":
                    has_target_function = "debounce" in cleaned
                    has_error_handling = "clearTimeout" in cleaned
                elif problem_id == "fetch_with_retry":
                    has_target_function = "fetch" in cleaned
                    has_error_handling = "try" in cleaned or "catch" in cleaned or "status" in cleaned

                has_loops = any(kw in cleaned for kw in ["for ", "for(", "while ", "while(", ".forEach", ".map"])

    return {
        "has_valid_syntax": has_valid_syntax,
        "syntax_error_details": syntax_error_details,
        "has_target_function": has_target_function,
        "has_loops": has_loops,
        "has_hash_struct": has_hash_struct,
        "has_error_handling": has_error_handling,
        "total_tests": total_tests,
    }


def run_sandboxed_python_tests(problem_id: str, code: str) -> dict[str, Any]:
    """Execute Python code against test cases in an OS-isolated unprivileged subprocess with resource limits."""
    problem = CODING_PROBLEM_BANK.get(problem_id)
    if not problem or not problem.test_cases:
        return {"executed": False, "passed": 0, "total": 0, "error": "Problem not found"}

    test_cases_json = json.dumps(problem.test_cases)
    runner_code = f"""import json, sys

for mod in ['socket', 'http', 'urllib', 'requests']:
    sys.modules[mod] = None

{code}

test_cases = json.loads({test_cases_json!r})
passed = 0
total = len(test_cases)

try:
    for tc in test_cases:
        if "{problem_id}" == "two_sum":
            inp = tc["input"]
            expected = tc["expected"]
            fn = globals().get("two_sum")
            if fn:
                res = fn(inp["nums"], inp["target"])
                if sorted(res) == sorted(expected):
                    passed += 1
        elif "{problem_id}" == "lru_cache":
            cls = globals().get("LRUCache")
            if cls:
                cache = cls(2)
                cache.put(1, 1)
                cache.put(2, 2)
                v1 = cache.get(1)
                cache.put(3, 3)
                v2 = cache.get(2)
                if v1 == 1 and v2 == -1:
                    passed += 1
        elif "{problem_id}" == "use_debounce":
            fn = globals().get("debounce")
            if fn and callable(fn):
                import time
                calls = []
                def target(x):
                    calls.append(x)
                debounced = fn(target, 0.03)
                debounced(1)
                debounced(2)
                debounced(3)
                time.sleep(0.06)
                if len(calls) == 1 and calls[0] == 3:
                    passed += 1
                if hasattr(debounced, "cancel") and callable(debounced.cancel):
                    debounced(4)
                    debounced.cancel()
                    time.sleep(0.06)
                    if len(calls) == 1:
                        passed += 1
        elif "{problem_id}" == "fetch_with_retry":
            fn = globals().get("request_with_retry") or globals().get("fetch_with_retry")
            if fn and callable(fn):
                attempts = [0]
                def mock_transient(*args, **kwargs):
                    attempts[0] += 1
                    if attempts[0] < 2:
                        raise OSError("503 Service Unavailable")
                    return "recovered"
                try:
                    res = fn(mock_transient, max_retries=3, backoff_ms=5)
                    if attempts[0] >= 2 or res == "recovered":
                        passed += 1
                except Exception:
                    pass
        else:
            pass
    print(json.dumps({{"passed": passed, "total": total, "status": "ok"}}))
except Exception as e:
    print(json.dumps({{"passed": passed, "total": total, "status": "error", "error": str(e)}}))
"""

    def _set_limits():
        with contextlib.suppress(OSError, ValueError):
            import resource

            # 2 seconds soft CPU limit (SIGXCPU), 3 seconds hard limit (SIGKILL)
            resource.setrlimit(resource.RLIMIT_CPU, (2, 3))
            # 64 MB virtual memory limit
            resource.setrlimit(resource.RLIMIT_AS, (64 * 1024 * 1024, 64 * 1024 * 1024))
            # 1 MB max file creation limit
            resource.setrlimit(resource.RLIMIT_FSIZE, (1024 * 1024, 1024 * 1024))
            # 16 max open file descriptors
            resource.setrlimit(resource.RLIMIT_NOFILE, (16, 16))

    def _is_cpu_timeout_returncode(returncode: int | None) -> bool:
        if returncode is None:
            return False
        timeout_codes = {128 + signal.SIGKILL, -signal.SIGKILL}
        sigxcpu = getattr(signal, "SIGXCPU", None)
        if sigxcpu is not None:
            timeout_codes.update({128 + sigxcpu, -sigxcpu})
        return returncode in timeout_codes

    with tempfile.TemporaryDirectory() as tmpdir:
        runner_path = os.path.join(tmpdir, "sandbox_runner.py")
        with open(runner_path, "w", encoding="utf-8") as f:
            f.write(runner_code)

        # Completely scrub environment - zero leakage of host API keys or database secrets
        clean_env = {
            "PATH": "/usr/bin:/bin",
            "PYTHONPATH": "",
            "PYTHONDONTWRITEBYTECODE": "1",
        }

        try:
            res = subprocess.run(
                [sys.executable, "-I", "-s", "-S", runner_path],
                check=False,
                cwd=tmpdir,
                env=clean_env,
                preexec_fn=_set_limits if sys.platform != "win32" else None,
                capture_output=True,
                text=True,
                timeout=3.0,
            )
            stdout = res.stdout.strip()
            if stdout:
                result_data = json.loads(stdout.splitlines()[-1])
                has_error = bool(result_data.get("error")) or result_data.get("status") == "error"
                return {
                    "executed": True,
                    "status": "runtime_error" if has_error else "ok",
                    "passed": result_data.get("passed", 0),
                    "total": result_data.get("total", len(problem.test_cases)),
                    "error": result_data.get("error"),
                }
            if _is_cpu_timeout_returncode(res.returncode):
                return {
                    "executed": True,
                    "status": "timeout",
                    "passed": 0,
                    "total": len(problem.test_cases),
                    "error": "Execution timed out (CPU limit exceeded)",
                }
            stderr = (res.stderr or "").strip()
            return {
                "executed": False,
                "status": "runner_unavailable",
                "passed": 0,
                "total": len(problem.test_cases),
                "error": stderr or f"Python runner exited with code {res.returncode} without output",
            }
        except subprocess.TimeoutExpired:
            return {
                "executed": True,
                "status": "timeout",
                "passed": 0,
                "total": len(problem.test_cases),
                "error": "Execution timed out",
            }
        except (FileNotFoundError, OSError, json.JSONDecodeError, subprocess.SubprocessError) as exc:
            return {
                "executed": False,
                "status": "runner_unavailable",
                "passed": 0,
                "total": len(problem.test_cases),
                "error": str(exc),
            }


def run_sandboxed_js_tests(problem_id: str, code: str) -> dict[str, Any]:
    """Execute JavaScript/TypeScript code against test cases in an isolated Node subprocess."""
    problem = CODING_PROBLEM_BANK.get(problem_id)
    if not problem or not problem.test_cases:
        return {
            "executed": False,
            "status": "runner_unavailable",
            "passed": 0,
            "total": 0,
            "error": "Problem not found",
        }

    test_cases_json = json.dumps(problem.test_cases)
    js_runner = f"""
const vm = require('vm');
const test_cases = {test_cases_json};
let passed = 0;
const total = test_cases.length;

function createFakeTimers() {{
  let virtualNow = 0;
  let nextId = 1;
  const timers = new Map();
  const recordedDelays = [];

  const fakeSetTimeout = (cb, ms = 0, ...args) => {{
    const id = nextId++;
    const delay = Number.isFinite(Number(ms)) ? Math.max(0, Number(ms)) : 0;
    timers.set(id, {{ cb, at: virtualNow + delay, args }});
    recordedDelays.push(delay);
    return id;
  }};

  const fakeClearTimeout = (id) => {{
    timers.delete(id);
  }};

  const advanceBy = (ms) => {{
    const target = virtualNow + Math.max(0, Number(ms) || 0);
    let steps = 0;
    while (steps < 1000) {{
      let nextEntry = null;
      for (const [id, entry] of timers.entries()) {{
        if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at || (entry.at === nextEntry.at && id < nextEntry.id))) {{
          nextEntry = {{ id, ...entry }};
        }}
      }}
      if (!nextEntry) break;
      timers.delete(nextEntry.id);
      virtualNow = nextEntry.at;
      nextEntry.cb(...nextEntry.args);
      steps++;
    }}
    if (steps >= 1000) {{
      throw new Error('Script execution timed out');
    }}
    virtualNow = target;
  }};

  const drainAsync = async (promise, maxSteps = 50, deadlineMs = 1500) => {{
    let settled = false;
    let resolved = false;
    let value;
    const deadline = Date.now() + deadlineMs;
    Promise.resolve(promise).then(
      (v) => {{ settled = true; resolved = true; value = v; }},
      (e) => {{ settled = true; resolved = false; value = e; }},
    );
    const flushMicrotasks = async () => {{
      for (let k = 0; k < 25; k++) {{
        if (settled) return;
        await Promise.resolve();
      }}
    }};
    await flushMicrotasks();
    let steps = 0;
    while (!settled && steps < maxSteps && Date.now() < deadline) {{
      let nextEntry = null;
      for (const [id, entry] of timers.entries()) {{
        if (!nextEntry || entry.at < nextEntry.at || (entry.at === nextEntry.at && id < nextEntry.id)) {{
          nextEntry = {{ id, ...entry }};
        }}
      }}
      if (!nextEntry) break;
      timers.delete(nextEntry.id);
      virtualNow = nextEntry.at;
      nextEntry.cb(...nextEntry.args);
      steps++;
      await flushMicrotasks();
    }}
    if (!settled) {{
      return {{ settled: false, resolved: false, value: undefined, timedOut: Date.now() >= deadline || steps >= maxSteps }};
    }}
    return {{ settled: true, resolved, value, timedOut: false }};
  }};

  return {{
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    advanceBy,
    drainAsync,
    recordedDelays,
    clearAll: () => timers.clear(),
  }};
}}

function isHttpStatus(val, expected) {{
  return Boolean(val && typeof val === 'object' && val.status === expected);
}}

(async () => {{
  try {{
    const timers = createFakeTimers();
    const exportsObj = {{}};
    const moduleObj = {{ exports: exportsObj }};
    const sandbox = {{
      console: {{ log: () => {{}}, error: () => {{}}, warn: () => {{}} }},
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      fetch: async () => {{ throw new Error('fetch not configured'); }},
      Promise, Map, Set, Array, Object, Number, String, Boolean, Math, Date, RegExp, JSON, Error, TypeError,
      exports: exportsObj,
      module: moduleObj,
    }};
    vm.createContext(sandbox);
    const candidateCode = {json.dumps(code)};
    const wrapped = candidateCode + `
;({{
  twoSum: typeof twoSum !== 'undefined' ? twoSum : (module.exports && module.exports.twoSum),
  two_sum: typeof two_sum !== 'undefined' ? two_sum : (module.exports && module.exports.two_sum),
  LRUCache: typeof LRUCache !== 'undefined' ? LRUCache : (module.exports && module.exports.LRUCache),
  debounce: typeof debounce !== 'undefined' ? debounce : (module.exports && module.exports.debounce),
  useDebounce: typeof useDebounce !== 'undefined' ? useDebounce : (module.exports && module.exports.useDebounce),
  fetchWithRetry: typeof fetchWithRetry !== 'undefined' ? fetchWithRetry : (module.exports && module.exports.fetchWithRetry),
  fetch_with_retry: typeof fetch_with_retry !== 'undefined' ? fetch_with_retry : (module.exports && module.exports.fetch_with_retry),
  request_with_retry: typeof request_with_retry !== 'undefined' ? request_with_retry : (module.exports && module.exports.request_with_retry),
}});
`;
    const script = new vm.Script(wrapped);
    const exported = script.runInContext(sandbox, {{ timeout: 2000 }}) || {{}};

    if ("{problem_id}" === "two_sum") {{
      const fn = exported.twoSum || exported.two_sum || sandbox.twoSum || sandbox.two_sum;
      for (let i = 0; i < test_cases.length; i++) {{
        const tc = test_cases[i];
        if (typeof fn === 'function') {{
          const res = fn([...tc.input.nums], tc.input.target);
          if (Array.isArray(res) && res.length === 2 && res.slice().sort((a, b) => a - b).join(',') === tc.expected.slice().sort((a, b) => a - b).join(',')) {{
            passed++;
          }}
        }}
      }}
    }} else if ("{problem_id}" === "lru_cache") {{
      const cls = exported.LRUCache || sandbox.LRUCache;
      for (let i = 0; i < test_cases.length; i++) {{
        if (typeof cls === 'function') {{
          const c = new cls(2);
          c.put(1, 1);
          c.put(2, 2);
          const v1 = c.get(1);
          c.put(3, 3);
          const v2 = c.get(2);
          if (v1 === 1 && v2 === -1) passed++;
        }}
      }}
    }} else if ("{problem_id}" === "use_debounce") {{
      const fn = exported.debounce || exported.useDebounce || sandbox.debounce || sandbox.useDebounce;
      if (typeof fn === 'function') {{
        // 1. Rapid calls coalesce with delay
        const rapidCalls = [];
        const d1 = fn((v) => rapidCalls.push(v), 100);
        let ok = typeof d1 === 'function' && typeof d1.cancel === 'function';
        if (ok) {{
          d1('a');
          timers.advanceBy(50);
          d1('b');
          timers.advanceBy(50);
          d1('c');
          const premature = rapidCalls.length !== 0;
          timers.advanceBy(99);
          const tooEarly = rapidCalls.length !== 0;
          timers.advanceBy(1);
          ok = !premature && !tooEarly && rapidCalls.length === 1 && rapidCalls[0] === 'c';
        }}
        // 2. Spaced invocations preserve args and this context
        if (ok) {{
          timers.clearAll();
          const ctx = {{ tag: 'search' }};
          const spaced = [];
          const d2 = fn(function (...args) {{ spaced.push({{ ctx: this, args }}); }}, 100);
          d2.call(ctx, 'first', 1);
          timers.advanceBy(100);
          d2.call(ctx, 'second', 2);
          timers.advanceBy(100);
          ok = spaced.length === 2
            && spaced[0].ctx === ctx
            && JSON.stringify(spaced[0].args) === '["first",1]'
            && spaced[1].ctx === ctx
            && JSON.stringify(spaced[1].args) === '["second",2]';
        }}
        // 3. Cancel prevents a genuinely scheduled call from firing
        if (ok) {{
          timers.clearAll();
          const cancelCalls = [];
          const d3 = fn((v) => cancelCalls.push(v), 100);
          d3('fire');
          timers.advanceBy(100);
          const fired = cancelCalls.length === 1 && cancelCalls[0] === 'fire';
          d3('cancel-me');
          timers.advanceBy(50);
          d3.cancel();
          timers.advanceBy(100);
          ok = fired && cancelCalls.length === 1;
        }}
        if (ok) passed = total;
      }}
    }} else if ("{problem_id}" === "fetch_with_retry") {{
      const fn = exported.fetchWithRetry || exported.fetch_with_retry || exported.request_with_retry
        || sandbox.fetchWithRetry || sandbox.fetch_with_retry || sandbox.request_with_retry;
      if (typeof fn === 'function') {{
        // Case 1: Immediate 200 OK
        timers.clearAll();
        timers.recordedDelays.length = 0;
        let attempts1 = 0;
        sandbox.fetch = async () => {{
          attempts1++;
          return {{ ok: true, status: 200, statusText: 'OK', json: async () => ({{ ok: true }}), text: async () => 'ok' }};
        }};
        const r1 = await timers.drainAsync(fn('https://api.example.com/health', {{}}, 3, 100));
        if (r1.timedOut) throw new Error('Script execution timed out');
        if (r1.settled && r1.resolved && attempts1 === 1 && timers.recordedDelays.length === 0 && isHttpStatus(r1.value, 200)) {{
          passed++;
        }}

        // Case 2: Transient 503 retry with backoff, then 200
        timers.clearAll();
        timers.recordedDelays.length = 0;
        let attempts2 = 0;
        sandbox.fetch = async () => {{
          attempts2++;
          if (attempts2 < 3) {{
            return {{ ok: false, status: 503, statusText: 'Service Unavailable', json: async () => ({{}}), text: async () => 'unavailable' }};
          }}
          return {{ ok: true, status: 200, statusText: 'OK', json: async () => ({{ recovered: true }}), text: async () => 'recovered' }};
        }};
        const r2 = await timers.drainAsync(fn('https://api.example.com/data', {{}}, 3, 100));
        if (r2.timedOut) throw new Error('Script execution timed out');
        if (
          r2.settled
          && r2.resolved
          && attempts2 === 3
          && timers.recordedDelays.length >= 2
          && timers.recordedDelays.some((d) => d > 0)
          && isHttpStatus(r2.value, 200)
        ) {{
          passed++;
        }}

        // Case 3: Client 404 fail-fast (no retry)
        timers.clearAll();
        timers.recordedDelays.length = 0;
        let attempts3 = 0;
        sandbox.fetch = async () => {{
          attempts3++;
          return {{ ok: false, status: 404, statusText: 'Not Found', json: async () => ({{}}), text: async () => 'not found' }};
        }};
        const r3 = await timers.drainAsync(fn('https://api.example.com/missing', {{}}, 3, 100));
        if (r3.timedOut) throw new Error('Script execution timed out');
        if (
          r3.settled
          && attempts3 === 1
          && timers.recordedDelays.length === 0
          && (!r3.resolved || isHttpStatus(r3.value, 404))
        ) {{
          passed++;
        }}
      }}
    }}
    console.log(JSON.stringify({{ passed, total, status: "ok" }}));
  }} catch (err) {{
    const message = err && err.message ? String(err.message) : String(err);
    const isTimeout = err && (err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' || /Script execution timed out/i.test(message));
    console.log(JSON.stringify({{ passed, total, status: isTimeout ? "timeout" : "runtime_error", error: message }}));
  }}
}})();
"""
    with tempfile.TemporaryDirectory() as tmpdir:
        runner_file = os.path.join(tmpdir, "sandbox_runner.js")
        with open(runner_file, "w", encoding="utf-8") as f:
            f.write(js_runner)

        clean_env = {
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "NODE_ENV": "production",
        }
        try:
            res = subprocess.run(
                ["node", runner_file],
                check=False,
                cwd=tmpdir,
                env=clean_env,
                capture_output=True,
                text=True,
                timeout=3.0,
            )
            stdout = res.stdout.strip()
            if stdout:
                result_data = json.loads(stdout.splitlines()[-1])
                raw_status = result_data.get("status")
                if raw_status == "timeout":
                    status = "timeout"
                elif raw_status in {"error", "runtime_error"} or result_data.get("error"):
                    status = "runtime_error"
                else:
                    status = "ok"
                return {
                    "executed": True,
                    "status": status,
                    "passed": result_data.get("passed", 0),
                    "total": result_data.get("total", len(problem.test_cases)),
                    "error": result_data.get("error"),
                }
            stderr = (res.stderr or "").strip()
            return {
                "executed": False,
                "status": "runner_unavailable",
                "passed": 0,
                "total": len(problem.test_cases),
                "error": stderr or f"Node runner exited with code {res.returncode} without output",
            }
        except subprocess.TimeoutExpired:
            return {
                "executed": True,
                "status": "timeout",
                "passed": 0,
                "total": len(problem.test_cases),
                "error": "Execution timed out",
            }
        except (FileNotFoundError, OSError, json.JSONDecodeError, subprocess.SubprocessError) as exc:
            return {
                "executed": False,
                "status": "runner_unavailable",
                "passed": 0,
                "total": len(problem.test_cases),
                "error": str(exc),
            }


def evaluate_coding_submission(
    problem_id: str,
    language: str,
    code: str,
    run_sandbox: bool = False,
    follow_up_answer: str | None = None,
) -> CodingEvaluationResult:
    """Analyze student code via static AST benchmarks and produce AI feedback."""
    problem = CODING_PROBLEM_BANK.get(problem_id)
    if not problem:
        raise ValueError(f"Unknown problem_id '{problem_id}'. Supported problems: {list(CODING_PROBLEM_BANK.keys())}")

    cleaned_code = code.strip()
    lines = [line for line in cleaned_code.splitlines() if line.strip() and not line.strip().startswith(("#", "//"))]
    total_lines = len(lines)

    # Heuristic analysis of candidate algorithm
    has_hash_map = any(kw in cleaned_code for kw in ["seen", "Map(", "dict(", "{}", "HashMap", "cache"])
    has_nested_loop = False
    for i, line in enumerate(lines):
        if any(loop in line for loop in ["for ", "while "]):
            # Check if any subsequent lines within 10 lines have another loop
            for next_line in lines[i + 1 : i + 10]:
                if any(loop in next_line for loop in ["for ", "while "]):
                    has_nested_loop = True
                    break

    has_error_handling = any(kw in cleaned_code for kw in ["try", "catch", "except", "if (res.status", "clearTimeout", ".cancel"])
    has_edge_checks = any(kw in cleaned_code for kw in ["len(", "length", "null", "undefined", "None", "< 2", "== 0"])

    # Heuristic complexity estimation (provisional pattern indicators)
    if problem.id == "two_sum":
        if has_nested_loop and not has_hash_map:
            time_comp = "O(N^2)"
            space_comp = "O(1)"
            comp_diff = "[Heuristic Estimate] Code pattern suggests nested loops (~O(N^2) time). An optimal approach uses single-pass hash mapping for ~O(N) time. (Static pattern analysis is provisional)."
            correctness_score = 75
        else:
            time_comp = "O(N)"
            space_comp = "O(N)"
            comp_diff = "[Heuristic Estimate] Code pattern indicates optimal single-pass hash lookup (~O(N) time). (Static pattern analysis is provisional)."
            correctness_score = 95
    elif problem.id == "lru_cache":
        if "OrderedDict" in cleaned_code or ("Map" in cleaned_code and "delete" in cleaned_code):
            time_comp = "O(1)"
            space_comp = "O(capacity)"
            comp_diff = "[Heuristic Estimate] Uses ordered map pattern for ~O(1) eviction tracking. (Static pattern analysis is provisional)."
            correctness_score = 92
        else:
            time_comp = "O(N)"
            space_comp = "O(capacity)"
            comp_diff = "[Heuristic Estimate] Unordered search or array deletion pattern detected (~O(N)). Doubly linked list or ordered map achieves ~O(1). (Static pattern analysis is provisional)."
            correctness_score = 70
    elif problem.id == "use_debounce":
        if "clearTimeout" in cleaned_code and "cancel" in cleaned_code:
            time_comp = "O(1)"
            space_comp = "O(1)"
            comp_diff = "[Heuristic Estimate] Closure structure manages timer invalidation cleanly. (Static pattern analysis is provisional)."
            correctness_score = 94
        else:
            time_comp = "O(1)"
            space_comp = "O(1)"
            comp_diff = "[Heuristic Estimate] Timer cancellation or closure forwarding needs refinement for memory safety. (Static pattern analysis is provisional)."
            correctness_score = 72
    else:
        # fetch_with_retry
        if "Math.pow" in cleaned_code or "**" in cleaned_code or "2 **" in cleaned_code:
            time_comp = "O(1)"
            space_comp = "O(1)"
            comp_diff = "[Heuristic Estimate] Exponential multiplier pattern detected in backoff delay. (Static pattern analysis is provisional)."
            correctness_score = 95
        else:
            time_comp = "O(1)"
            space_comp = "O(1)"
            comp_diff = "[Heuristic Estimate] Linear delay pattern detected. Exponential backoff recommended for production stability. (Static pattern analysis is provisional)."
            correctness_score = 78

    # Safe static AST analysis
    analysis = _analyze_code_statically(problem.id, language, cleaned_code)
    total_tests = analysis["total_tests"]

    # Critical Issue 2: If required target function/class is missing, fail correctness immediately
    if not analysis.get("has_target_function"):
        correctness_score = 0
        comp_diff = f"[Missing Definition] Target function or class for '{problem.title}' was not found in the submission."

    # Execute code in sandbox if explicitly requested or container runner is provisioned
    enable_sandbox = (
        run_sandbox
        or os.getenv("ENABLE_CONTAINER_SANDBOX", "0").lower() in {"1", "true", "yes"}
        or os.getenv("ENABLE_CODE_SANDBOX", "0").lower() in {"1", "true", "yes"}
    )
    sandbox_res = None
    if enable_sandbox and analysis["has_valid_syntax"] and analysis.get("has_target_function"):
        if language == "python":
            sandbox_res = run_sandboxed_python_tests(problem.id, cleaned_code)
        elif language in {"javascript", "typescript"}:
            sandbox_res = run_sandboxed_js_tests(problem.id, cleaned_code)

    if sandbox_res and sandbox_res.get("status") == "timeout":
        passed_tests = 0
        test_execution_status = "timeout"
        evaluation_mode = "isolated_sandbox_execution"
        is_provisional = True
        correctness_score = 0
        err_msg = sandbox_res.get("error") or "Execution exceeded the allowed time limit."
        comp_diff = f"[Timeout] {err_msg}"
    elif sandbox_res and sandbox_res.get("status") == "runner_unavailable":
        passed_tests = 0
        test_execution_status = "runner_unavailable"
        evaluation_mode = "static_ast_analysis"
        is_provisional = True
        correctness_score = min(correctness_score, 90)
        err_msg = sandbox_res.get("error") or "Execution runtime is temporarily unavailable."
        comp_diff = f"[Runner Unavailable] {err_msg}"
    elif sandbox_res and sandbox_res["executed"]:
        passed_tests = sandbox_res["passed"]
        test_execution_status = (
            "passed" if passed_tests == total_tests else "partial" if passed_tests > 0 else "failed"
        )
        evaluation_mode = "isolated_sandbox_execution"
        is_provisional = False
        if sandbox_res.get("status") == "runtime_error" or sandbox_res.get("error"):
            test_execution_status = "runtime_error"
            is_provisional = True
            correctness_score = 0
        elif passed_tests == 0:
            correctness_score = 0
        elif passed_tests == total_tests:
            correctness_score = 100
        else:
            correctness_score = round((passed_tests / total_tests) * 85)
    else:
        passed_tests = 0
        test_execution_status = "sandbox_pending"
        evaluation_mode = "static_ast_analysis"
        is_provisional = True
        correctness_score = min(correctness_score, 90)

    # Quality score based on static AST inspections
    quality_score = 65
    if has_edge_checks:
        quality_score += 15
    if has_error_handling or total_lines >= 8:
        quality_score += 15
    if not analysis["has_valid_syntax"]:
        test_execution_status = "compile_error"
        passed_tests = 0
        quality_score = 0
        correctness_score = 0
        overall = 0
        err_msg = analysis.get("syntax_error_details") or "SyntaxError: Code failed compilation."
        comp_diff = f"[Compile Error] {err_msg}"
    elif not analysis.get("has_target_function"):
        quality_score = min(quality_score, 30)
        correctness_score = 0
        overall = min(quality_score, 20)
    elif test_execution_status == "timeout":
        quality_score = min(quality_score, 40)
        correctness_score = 0
        overall = 0
    else:
        if total_lines < 3:
            quality_score = min(quality_score, 40)
            correctness_score = min(correctness_score, 35)
        if enable_sandbox and test_execution_status != "runner_unavailable" and passed_tests == 0:
            quality_score = min(quality_score, 40)
            overall = round(quality_score * 0.35)
        else:
            overall = round(0.60 * correctness_score + 0.40 * quality_score)
        overall = max(10, min(100, overall))

    strengths = []
    if overall > 0 and analysis.get("has_target_function"):
        if correctness_score >= 80 and (passed_tests > 0 or not enable_sandbox):
            strengths.append(f"Algorithm structure matches {time_comp} time constraints.")
        if has_hash_map or "Map" in cleaned_code:
            strengths.append("Leveraged hash-based data structures for fast lookups.")
        if has_edge_checks:
            strengths.append("Included defensive guards for input edge cases.")
        if not strengths and overall >= 40:
            strengths.append("Demonstrated clear algorithm decomposition.")

    improvements = []
    if not analysis.get("has_target_function"):
        improvements.append(f"Implement the required function or class for {problem.title}.")
    if time_comp != problem.optimal_time_complexity:
        improvements.append(f"Optimize time complexity from {time_comp} to {problem.optimal_time_complexity}.")
    if not has_edge_checks:
        improvements.append("Add defensive checks for empty or single-element inputs.")
    if not has_error_handling and problem.category == "Web Development":
        improvements.append("Ensure cleanup and memory leak prevention upon unmount or exception.")
    if not improvements:
        improvements.append("Consider benchmarking under high-concurrency edge conditions.")

    # Interviewer follow-up question and progression
    ORDERED_PROBLEMS = ["two_sum", "lru_cache", "use_debounce", "fetch_with_retry"]
    try:
        curr_idx = ORDERED_PROBLEMS.index(problem.id)
        next_prob_id = ORDERED_PROBLEMS[curr_idx + 1] if curr_idx + 1 < len(ORDERED_PROBLEMS) else None
    except ValueError:
        next_prob_id = None

    cleaned_follow_up = (follow_up_answer or "").strip()
    if cleaned_follow_up:
        if problem.id == "two_sum":
            if "pointer" in cleaned_follow_up.lower():
                fb = "Excellent! You correctly identified the Two-Pointer technique (left and right moving inward) on a sorted array for O(N) time and O(1) space."
            else:
                fb = "Good effort. On a sorted array, two pointers (start and end) allow finding the pair in O(N) time with O(1) space without a hash map."
            follow_up = f"{fb} Next Question: Proceed to LRU Cache Implementation. Implement get(key) and put(key, value) in O(1) average time."
        elif problem.id == "lru_cache":
            if any(w in cleaned_follow_up.lower() for w in ["lock", "mutex", "rwlock", "read-write", "concurrent", "shard"]):
                fb = "Spot on! Using Read-Write Locks (RWLock) or concurrent striped segments allows multiple concurrent reads while guarding mutations."
            else:
                fb = "Good approach. Using a Read-Write lock (RWLock) or segment striping prevents contention across concurrent readers and writers."
            follow_up = f"{fb} Next Question: Proceed to Debounced Search & Function Hook (Web Development track). Implement debounce with cancel capability."
        elif problem.id == "use_debounce":
            if any(w in cleaned_follow_up.lower() for w in ["throttle", "interval", "scroll", "resize"]):
                fb = "Great architectural distinction! Debounce batches delayed events until inactivity, while throttle ensures execution at steady intervals."
            else:
                fb = "Good response. Remember debounce delays execution until user quiet, whereas throttle caps execution to a steady cadence."
            follow_up = f"{fb} Next Question: Proceed to Resilient Fetch with Exponential Backoff. Implement retry logic for 5xx errors."
        else:
            fb = "Outstanding! Randomized full jitter prevents thundering herd avalanches during recovery periods."
            follow_up = f"{fb} Interview Evaluation Complete: You have demonstrated strong competency in DSA and Web Development problem solving!"
            next_prob_id = None
    else:
        if problem.id == "two_sum":
            follow_up = (
                "Interviewer Follow-Up: If the input array is already sorted, how would you solve "
                "this in O(1) auxiliary space without using a hash map?"
            )
        elif problem.id == "lru_cache":
            follow_up = (
                "Interviewer Follow-Up: How would you make this LRU cache thread-safe in a multi-threaded "
                "environment with high concurrent read and write operations?"
            )
        elif problem.id == "use_debounce":
            follow_up = (
                "Interviewer Follow-Up: What is the difference between debounce and throttle, and when "
                "would you choose throttle over debounce in a production UI?"
            )
        else:
            follow_up = (
                "Interviewer Follow-Up: How would you add randomized jitter to the backoff delay to prevent "
                "thousands of clients from retrying simultaneously during an outage?"
            )

    opt_code = problem.optimal_solution.get(language, next(iter(problem.optimal_solution.values())))
    opt_note = f"Compare with optimal {problem.optimal_time_complexity} time / {problem.optimal_space_complexity} space benchmark."

    return CodingEvaluationResult(
        problem_id=problem.id,
        problem_title=problem.title,
        overall_score=overall,
        passed_tests=passed_tests,
        total_tests=total_tests,
        estimated_time_complexity=time_comp,
        estimated_space_complexity=space_comp,
        optimal_time_complexity=problem.optimal_time_complexity,
        optimal_space_complexity=problem.optimal_space_complexity,
        complexity_comparison=comp_diff,
        code_quality_feedback=(
            f"Evaluated {total_lines} lines of code via {evaluation_mode.replace('_', ' ')}. "
            f"Code demonstrates {time_comp} computational complexity with {space_comp} space overhead. "
            f"Test execution status: {test_execution_status}."
        ),
        strengths=strengths,
        improvement_areas=improvements,
        interviewer_follow_up=follow_up,
        next_problem_id=next_prob_id,
        round1_completed=True,
        optimal_solution_code=opt_code,
        optimal_code_diff_note=opt_note,
        evaluation_mode=evaluation_mode,
        test_execution_status=test_execution_status,
        is_provisional=is_provisional,
    )
