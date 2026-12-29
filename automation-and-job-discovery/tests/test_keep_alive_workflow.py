from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
KEEP_ALIVE = REPO_ROOT / ".github" / "workflows" / "keep-alive.yml"


def _curl_lines():
    # Read the workflow as text so the test needs no YAML parser dependency.
    return [line.strip() for line in KEEP_ALIVE.read_text().splitlines() if "curl " in line]


def test_keep_alive_curl_fails_on_http_error_status():
    curl_lines = _curl_lines()
    assert curl_lines, "keep-alive.yml has no curl ping"
    unchecked = [
        line
        for line in curl_lines
        if " -f " not in f" {line} " and "--fail" not in line
    ]
    assert not unchecked, (
        "keep-alive curl does not fail on HTTP 4xx/5xx, so a failed ping looks green: "
        + "; ".join(unchecked)
    )
