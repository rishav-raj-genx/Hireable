from unittest.mock import MagicMock, patch

from src.job_discovery.aggregator import JobAggregator
from src.job_discovery.jsearch_client import JSearchClient
from src.job_discovery.rss_fetcher import RSSJobFetcher


def test_jsearch_rejects_linkedin_and_missing_links_and_preserves_attribution() -> None:
    assert JSearchClient._normalize_job({
        "job_id": "li-root",
        "job_title": "SWE",
        "employer_name": "X",
        "job_apply_link": "https://linkedin.com/jobs/view/1",
        "job_google_link": "https://www.google.com/search?q=swe",
        "job_publisher": "LinkedIn",
    }) is None

    assert JSearchClient._normalize_job({
        "job_id": "li-www",
        "job_title": "SWE",
        "employer_name": "X",
        "job_apply_link": "https://www.linkedin.com/jobs/view/2",
        "job_publisher": "LinkedIn",
    }) is None

    assert JSearchClient._normalize_job({
        "job_id": "li-sub",
        "job_title": "SWE",
        "employer_name": "X",
        "job_apply_link": "https://in.linkedin.com/jobs/view/3",
        "job_publisher": "LinkedIn",
    }) is None

    assert JSearchClient._normalize_job({
        "job_id": "li-google",
        "job_title": "SWE",
        "employer_name": "X",
        "job_google_link": "https://www.linkedin.com/jobs/view/4",
    }) is None

    assert JSearchClient._normalize_job({
        "job_id": "missing",
        "job_title": "No Links",
        "employer_name": "X",
    }) is None

    valid = JSearchClient._normalize_job({
        "job_id": "ok-1",
        "job_title": "Frontend Engineer",
        "employer_name": "Acme",
        "job_apply_link": "https://boards.greenhouse.io/acme/jobs/1",
        "job_google_link": "https://www.google.com/search?q=acme",
        "job_publisher": "Greenhouse",
    })
    assert valid is not None
    assert valid["url"] == "https://boards.greenhouse.io/acme/jobs/1"
    assert valid["source_publisher"] == "Greenhouse"
    assert valid["source_attribution_url"] == "https://www.google.com/search?q=acme"

    sanitized_attr = JSearchClient._normalize_job({
        "job_id": "ok-2",
        "job_title": "Backend Engineer",
        "employer_name": "Beta",
        "job_apply_link": "https://jobs.lever.co/beta/2",
        "job_google_link": "https://www.linkedin.com/jobs/view/9",
        "job_publisher": "Lever",
    })
    assert sanitized_attr is not None
    assert sanitized_attr["source_publisher"] == "Lever"
    assert sanitized_attr["source_attribution_url"] is None


@patch("requests.get")
def test_rss_and_aggregator_preserve_source_attribution(mock_get: MagicMock) -> None:
    rss_xml = b"""<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Acme: Backend Engineer</title>
        <link>https://weworkremotely.com/remote-jobs/acme-backend</link>
        <description>Build Python APIs.</description>
        <pubDate>Tue, 20 Oct 2026 08:00:00 GMT</pubDate>
      </item>
    </channel></rss>"""

    mock_resp = MagicMock()
    mock_resp.raise_for_status.return_value = None
    mock_resp.iter_content.return_value = [rss_xml]
    mock_get.return_value = mock_resp

    fetcher = RSSJobFetcher(feeds=[{
        "name": "WeWorkRemotely Programming",
        "url": "https://weworkremotely.com/categories/remote-programming-jobs.rss",
        "source": "weworkremotely_rss",
    }])
    rss_jobs = fetcher.fetch_all()
    assert len(rss_jobs) == 1
    assert rss_jobs[0]["source_publisher"] == "We Work Remotely"
    assert rss_jobs[0]["source_attribution_url"] == "https://weworkremotely.com"

    scored = JobAggregator()._score_jsearch_jobs(rss_jobs, ["Python"], "Backend Engineer")
    assert len(scored) == 1
    assert scored[0]["source_publisher"] == "We Work Remotely"
    assert scored[0]["source_attribution_url"] == "https://weworkremotely.com"
