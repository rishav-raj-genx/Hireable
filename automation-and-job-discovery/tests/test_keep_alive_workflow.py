import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
KEEP_ALIVE = REPO_ROOT / ".github" / "workflows" / "keep-alive.yml"
AUTOMATION_WORKER = REPO_ROOT / ".github" / "workflows" / "automation-worker.yml"


def _curl_lines():
    # Read the workflow as text so the test needs no YAML parser dependency.
    return [line.strip() for line in KEEP_ALIVE.read_text().splitlines() if "curl " in line]


def test_keep_alive_curl_fails_on_http_error_status():
    curl_lines = _curl_lines()
    assert curl_lines, "keep-alive.yml has no curl ping"
    fail_flag = re.compile(r"(?:^|\s)(?:--fail(?:-with-body)?|-[A-Za-z]*f[A-Za-z]*)(?:\s|$)")
    unchecked = [line for line in curl_lines if not fail_flag.search(line)]
    assert not unchecked, (
        "keep-alive curl does not fail on HTTP 4xx/5xx, so a failed ping looks green: "
        + "; ".join(unchecked)
    )


def test_keep_alive_curl_surfaces_error_output():
    curl_lines = _curl_lines()
    assert curl_lines, "keep-alive.yml has no curl ping"
    show_err = re.compile(r"(?:^|\s)(?:--show-error|-[A-Za-z]*S[A-Za-z]*)(?:\s|$)")
    silent = [line for line in curl_lines if not show_err.search(line)]
    assert not silent, "keep-alive curl omits -S/--show-error: " + "; ".join(silent)


def test_automation_worker_guards_and_non_swe_queries():
    text = AUTOMATION_WORKER.read_text(encoding="utf-8")
    assert "concurrency:" in text
    assert "cancel-in-progress: false" in text
    assert "timeout-minutes:" in text
    assert "verify-jobs" in text
    assert '--role "Business Analyst"' in text
    assert '--role "Operations Associate"' in text

