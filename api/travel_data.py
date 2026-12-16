"""Monid endpoints and normalized evidence shared by trip checks and Deep Dive."""

import json
from urllib.parse import urlsplit

from api.monid import short

FETCH = ("tinyfish", "/free/fetch")
SEARCH = ("tinyfish", "/free/search")
NEWS = ("crawl4ai", "/google/news")
EVENTS = ("serpapi", "/google/events")
FRESHNESS = {"day": 1440, "week": 10080, "month": 43200, "year": 525600}


def rows(output, *keys):
    if isinstance(output, str):
        try:
            output = json.loads(output)
        except (ValueError, RecursionError):
            return None
    for _ in range(4):
        if isinstance(output, list):
            return [row for row in output if isinstance(row, dict)]
        if not isinstance(output, dict):
            return None
        output = next((output[key] for key in (*keys, "rows", "results", "items", "data") if key in output), None)
    return None


def public_url(value):
    if not isinstance(value, str) or len(value) > 2048:
        return False
    try:
        parsed = urlsplit(value)
        return parsed.scheme in {"http", "https"} and bool(parsed.hostname) and parsed.username is None
    except ValueError:
        return False


def search_rows(output, *, events=False):
    values = rows(output, "events_results", "events") if events else rows(output, "articles", "news")
    if values is None:
        info = output.get("search_information") if events and isinstance(output, dict) else None
        if not isinstance(info, dict) or info.get("events_results_state") != "Fully empty":
            return None
        values = []
    results = []
    for row in values:
        url = row.get("url") or row.get("link")
        if not public_url(url):
            continue
        snippet = row.get("snippet") or row.get("summary") or row.get("description") or row.get("content")
        item = {"url": url, "title": short(row.get("title"), 200), "snippet": short(snippet, 600),
                "published": row.get("published") or row.get("published_date")}
        if events:
            item.update({key: row[key] for key in ("date", "venue", "address") if key in row})
        results.append(item)
    return results[:(8 if events else 12)]


def fetch_pages(check, urls, reason, *, deadline, source_ids=None):
    return check.lookup(FETCH, {"body": {"urls": urls, "format": "markdown", "ttl": 0,
                                         "per_url_timeout_ms": 18000}}, reason, deadline=deadline, source_ids=source_ids)


def web_search(check, query, domains=(), time_range=None, *, deadline, reason, source_ids=None):
    inputs = {"query": query}
    if domains:
        inputs["include_domains"] = ",".join(domains)
    if time_range:
        inputs["recency_minutes"] = FRESHNESS[time_range]
    return check.lookup(SEARCH, {"queryParams": inputs}, reason, deadline=deadline, source_ids=source_ids)


def news_search(check, query, time_range, *, deadline, source_ids=None):
    days = FRESHNESS[time_range] // 1440
    return check.lookup(NEWS, {"body": {"query": f"{query} when:{days}d", "limit": 12, "timeout": 20}},
                        "Puget Sound local news", deadline=deadline, source_ids=source_ids)
