"""Monid HTTP transport and pricing for the per-check spend guard."""

import hashlib
import json
import math
import os
from collections import OrderedDict
from decimal import Decimal, InvalidOperation
from threading import Lock
from time import monotonic, sleep
from urllib.parse import urlsplit

import requests
from urllib3.util import Timeout

BASE_URL = "https://api.monid.ai"
CACHE_TTL = 3600
CACHE_SIZE = 256
RUN_SECONDS = 20
POLL_SECONDS = 2
_cache = OrderedDict()
_cache_lock = Lock()


class MonidError(Exception):
    def __init__(self, status: str, message: str, *, possibly_billed: bool = False):
        super().__init__(message)
        self.status = status
        self.possibly_billed = possibly_billed


class MonidClient:
    def __init__(self, key: str):
        self._headers = {"Authorization": f"Bearer {key}"}
        self._cache_scope = hashlib.sha256(key.encode()).digest()

    def _request(self, method: str, path: str, payload: dict | None = None,
                 deadline: float | None = None) -> tuple[int, dict]:
        remaining = 5 if deadline is None else deadline - monotonic()
        if remaining <= 0:
            raise MonidError("timeout", "Monid took too long to finish.", possibly_billed=True)
        try:
            response = requests.request(method, BASE_URL + path, headers=self._headers, json=payload,
                                        timeout=Timeout(total=remaining), allow_redirects=False)
        except requests.Timeout:
            raise MonidError("timeout", "Monid took too long to respond.", possibly_billed=True) from None
        except requests.RequestException:
            raise MonidError("unavailable", "Monid could not be reached.", possibly_billed=True) from None
        if response.status_code in (401, 402, 408):
            status, message = {
                401: ("unauthorized", "Monid authorization failed."),
                402: ("insufficient_balance", "The Monid wallet has insufficient balance."),
                408: ("timeout", "Monid took too long to finish."),
            }[response.status_code]
            raise MonidError(status, message, possibly_billed=response.status_code == 408)
        if not 200 <= response.status_code < 300:
            raise MonidError("unavailable", f"Monid returned HTTP {response.status_code}.",
                             possibly_billed=response.status_code >= 500)
        try:
            data = response.json()
        except ValueError:
            data = None
        if not isinstance(data, dict):
            raise MonidError("invalid_response", "Monid returned an unexpected response.", possibly_billed=True)
        return response.status_code, data

    def _metadata(self, path: str, payload: dict) -> dict:
        key = (self._cache_scope, path, *payload.values())
        with _cache_lock:
            cached = _cache.get(key)
            if cached and monotonic() - cached[0] < CACHE_TTL:
                _cache.move_to_end(key)
                return cached[1]
        _, data = self._request("POST", path, payload)
        with _cache_lock:
            _cache[key] = (monotonic(), data)
            _cache.move_to_end(key)
            while len(_cache) > CACHE_SIZE:
                _cache.popitem(last=False)
        return data

    def discover(self, query: str, limit: int = 5) -> dict:
        if not isinstance(query, str) or not query.strip() or len(query) > 400 or type(limit) is not int or not 1 <= limit <= 20:
            raise ValueError("Give a search query and a limit from 1 to 20.")
        return self._metadata("/v1/discover", {"query": query, "limit": limit})

    def inspect(self, provider: str, endpoint: str) -> dict:
        return self._metadata("/v1/inspect", {"provider": provider, "endpoint": endpoint})

    def run(self, provider: str, endpoint: str, input: dict, *, deadline: float = math.inf) -> dict:
        stop = min(monotonic() + RUN_SECONDS, deadline)
        if stop <= monotonic():
            raise MonidError("timeout", "No time remains for a Monid run.")
        status, result = self._request("POST", "/v1/run", {
            "provider": provider, "endpoint": endpoint, "input": input,
        }, stop)
        if status == 202:
            run_id = result.get("runId")
            if (not isinstance(run_id, str) or not 1 <= len(run_id) <= 128
                    or not all(c.isascii() and (c.isalnum() or c in "-_") for c in run_id)):
                raise MonidError("invalid_response", "Monid did not return a valid run ID.", possibly_billed=True)
            while result.get("status") not in ("COMPLETED", "FAILED"):
                remaining = stop - monotonic()
                if remaining <= POLL_SECONDS:
                    raise MonidError("timeout", "Monid did not finish within the polling budget.", possibly_billed=True)
                sleep(POLL_SECONDS)
                try:
                    _, result = self._request("GET", f"/v1/runs/{run_id}", deadline=stop)
                except MonidError as exc:
                    raise MonidError(exc.status, str(exc), possibly_billed=True) from None

            if result["status"] == "COMPLETED" and isinstance(result.get("result"), dict):
                result = {**result, **result["result"]}
        upstream = result.get("providerResponse")
        upstream_status = upstream.get("httpStatus") if isinstance(upstream, dict) else None
        if (result.get("status") == "FAILED" or "output" not in result
                or (upstream_status is not None and (type(upstream_status) is not int or not 200 <= upstream_status < 300))):
            raise MonidError("failed", "The Monid provider did not return usable data.", possibly_billed=True)
        return result

    def balance(self) -> dict:
        return self._request("GET", "/v1/wallet/balance")[1]


def usd(value, currency="USD") -> Decimal:
    if isinstance(value, dict):
        currency = value.get("currency", currency)
        value = value.get("value")
    if currency != "USD" or not isinstance(value, (str, int, float, Decimal)) or isinstance(value, bool):
        raise ValueError("Pricing must be in USD.")
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        raise ValueError("Invalid USD amount.") from None
    if not amount.is_finite() or amount < 0 or amount > 1_000_000 or amount.as_tuple().exponent < -12:
        raise ValueError("Invalid USD amount.")
    return amount


def price_estimate(price: dict, expected_items: int | None = None) -> Decimal:
    if not isinstance(price, dict):
        raise ValueError("No usable price was returned.")
    currency = price.get("currency", "USD")
    if currency != "USD":
        raise ValueError("Pricing must be in USD.")
    amount = usd(price.get("amount"), currency)
    flat = usd(price.get("flatFee") if price.get("flatFee") is not None else 0, currency)
    kind = price.get("type")
    if kind == "PER_CALL":
        return amount + flat
    if kind in ("PER_RESULT", "PER_UNIT"):
        if type(expected_items) is not int or not 1 <= expected_items <= 10_000:
            raise ValueError("This price requires a bounded result or unit count.")
        return amount * expected_items + flat
    if kind == "TIERED":
        tiers = price.get("tiers") or []
        if not isinstance(tiers, list) or any(not isinstance(tier, dict) for tier in tiers):
            raise ValueError("Invalid pricing tiers.")
        setup = (
            usd(tier.get("amount", tier.get("price")), tier.get("currency", currency))
            for tier in tiers
            if any("setup" in str(tier.get(field, "")).lower().replace("_", "").replace("-", "").replace(" ", "")
                   for field in ("type", "name", "label", "kind"))
        )
        return amount + flat + sum(setup)
    raise ValueError("Unknown Monid price type.")


def spend_limits() -> tuple[Decimal, int]:
    try:
        cap = usd(os.environ.get("MONID_MAX_RUN_USD", "0.02"))
        runs = max(0, int(os.environ.get("MONID_MAX_RUNS_PER_CHECK", "2")))
    except ValueError:
        return Decimal(0), 0
    return cap, runs


def fake_mode() -> bool:
    return os.environ.get("RADAR_FAKE_MONID") == "1"


def live_client() -> MonidClient | None:
    key = os.environ.get("MONID_API_KEY", "").strip()
    return MonidClient(key) if key and not fake_mode() else None


def short(text, limit=200) -> str:
    return " ".join(text.split())[:limit] if isinstance(text, str) else ""


def output_links(output) -> tuple[list[str], str]:
    if isinstance(output, str) and output.lstrip().startswith(("{", "[")):
        try:
            output = json.loads(output)
        except (ValueError, RecursionError):
            pass
    urls = {}
    titles = {}
    pending = [output]
    for _ in range(600):
        if not pending:
            break
        value = pending.pop()
        if isinstance(value, list):
            pending.extend(reversed(value[:100]))
        if isinstance(value, dict):
            title = short(value.get("title") or value.get("name") or value.get("summary"), 120)
            if title and len(titles) < 3:
                titles[title] = None
            for key in ("link", "url", "source", "source_url", "sourceUrl", "website"):
                url = value.get(key)
                if isinstance(url, str) and len(url) <= 2048 and len(urls) < 20:
                    try:
                        parsed = urlsplit(url)
                        if parsed.scheme in {"https", "http"} and parsed.hostname and not parsed.username:
                            urls[url] = None
                    except ValueError:
                        continue
            pending.extend(reversed(list(value.values())[:100]))
    return list(urls), short(" · ".join(titles) or output)


def bounded_count(schema, inputs: dict, expected: int | None) -> int:
    # Require the count to be present in the inspected schema and the actual request.
    properties = schema.get("properties", {}) if isinstance(schema, dict) else {}
    keys = ("limit", "count", "num", "max_results", "maxResults", "num_results", "numResults",
            "result_limit", "resultLimit", "units", "quantity")
    values = [inputs[key] for key in keys if isinstance(properties, dict) and key in inputs and key in properties]
    if (not values or type(expected) is not int
            or any(type(value) is not int or not 1 <= value <= expected for value in values)):
        raise ValueError("Set a supported input limit within expected_items for this price.")
    return expected


class MonidCheck:
    """Guard billed requests and keep a record of the tools used on one trip check."""

    def __init__(self, client: MonidClient):
        self.client = client
        self.cap, self.max_runs = spend_limits()
        self.attempts = 0
        self.trace = []
        self.sources = []
        self.candidates = {}
        self.inspected = {}

    def call(self, step: str, args: dict, *, deadline: float) -> dict:
        started = monotonic()
        row = {"step": step, "chosen": False, "price": None, "status": "completed",
               "summary": "", "skipped_reason": None}
        try:
            if step == "discover":
                row["query"] = short(args.get("query"), 400)
                return self.discover(row, **args)
            row.update(provider=short(args.get("provider"), 100), endpoint=short(args.get("endpoint"), 200),
                       reason=short(args.get("reason"), 160))
            pair = (args.get("provider"), args.get("endpoint"))
            if not all(isinstance(value, str) for value in pair) or pair not in self.candidates:
                raise ValueError("Discover this endpoint before selecting it.")
            row["chosen"] = True
            if step == "inspect":
                return self.inspect(row, **args)
            return self.run(row, deadline, **args)
        except MonidError as exc:
            row.update(status=exc.status, summary=str(exc))
        except ValueError as exc:
            row.update(status="skipped", skipped_reason=str(exc))
        except (TypeError, ArithmeticError):
            row.update(status="skipped", skipped_reason="The tool arguments or pricing were invalid.")
        finally:
            row["ms"] = round((monotonic() - started) * 1000)
            self.trace.append(row)
        return {"status": row["status"], "error": row["skipped_reason"] or row["summary"]}

    def discover(self, row: dict, query: str, limit: int = 5) -> dict:
        data = self.client.discover(query, limit)
        results = data.get("results")
        if not isinstance(results, list):
            raise MonidError("invalid_response", "Monid did not return an endpoint list.")
        candidates = []
        for item in results[:limit]:
            if not isinstance(item, dict):
                continue
            provider, endpoint = item.get("provider"), item.get("endpoint")
            if not (isinstance(provider, str) and 0 < len(provider) <= 100
                    and isinstance(endpoint, str) and 0 < len(endpoint) <= 200):
                continue
            self.candidates[(provider, endpoint)] = item
            candidates.append({key: item.get(key) for key in ("provider", "providerName", "endpoint", "price")})
        row["candidates"] = candidates
        row["summary"] = f"{len(candidates)} candidate tools found."
        return data

    def inspect(self, row: dict, provider: str, endpoint: str, reason: str) -> dict:
        data = self.client.inspect(provider, endpoint)
        row.update(price=data.get("price"), summary=short(data.get("summary") or data.get("description"))
                   or "Checked input schema and price.")
        self.inspected[provider, endpoint] = data
        return data

    def run(self, row: dict, deadline: float, provider: str, endpoint: str, input: dict,
            reason: str, expected_items: int | None = None) -> dict:
        inspected = self.inspected.get((provider, endpoint))
        if inspected is None:
            raise ValueError("Inspect this endpoint before running it.")
        price = row["price"] = inspected.get("price")
        if self.attempts >= self.max_runs:
            raise ValueError(f"The {self.max_runs}-run limit for this check has been reached.")
        if not isinstance(input, dict):
            raise ValueError("Use an input object matching the inspected schema.")
        if isinstance(price, dict) and price.get("type") in ("PER_RESULT", "PER_UNIT"):
            expected_items = bounded_count(inspected.get("inputSchema"), input, expected_items)
        estimate = price_estimate(price, expected_items)
        row["estimated_usd"] = float(estimate)
        if estimate > self.cap:
            raise ValueError(f"Estimated cost ${estimate:f} exceeds the ${self.cap:f} per-run cap.")
        if monotonic() >= deadline:
            raise ValueError("No time remains for another tool call.")

        self.attempts += 1
        row["spent_usd"] = float(estimate)
        try:
            result = self.client.run(provider, endpoint, input, deadline=deadline)
        except MonidError as exc:
            if not exc.possibly_billed:
                row["spent_usd"] = 0
            raise
        output = result["output"]
        urls, highlight = output_links(output)
        row["summary"] = highlight or ("Provider data returned." if output else "The provider returned no results.")
        name = short(inspected.get("providerName") or self.candidates[provider, endpoint].get("providerName")) or provider
        source_id = f"monid-{self.attempts}"
        if output:
            self.sources.append({"id": source_id, "name": f"{name} {endpoint}", "url": urls[0] if urls else None,
                                 "urls": urls, "ok": True, "monid_provider": name})
        # Retain URLs separately so a large provider payload cannot hide the citation targets.
        return {"status": "completed", "provider": provider, "endpoint": endpoint,
                "source_id": source_id, "source_urls": urls, "output": output}


def fake_trace() -> list[dict]:
    price = {"type": "PER_CALL", "amount": {"value": "0.015", "currency": "USD"}}
    selected = {"provider": "serpapi", "endpoint": "/google/events"}
    common = {"skipped_reason": None, "status": "simulated", "spent_usd": 0}
    return [
        {**common, "step": "discover", "query": "Seattle stadium events near Colman Dock",
         "chosen": False, "price": None, "ms": 127, "summary": "2 candidate tools found.",
         "candidates": [
             {**selected, "providerName": "SerpApi", "price": price},
             {"provider": "crawl4ai", "providerName": "Crawl4AI", "endpoint": "/google/news",
              "price": {"type": "PER_CALL", "amount": {"value": "0.00012", "currency": "USD"}}},
         ]},
        {**common, **selected, "step": "inspect", "chosen": True, "price": price, "ms": 98,
         "reason": "Venue start times can help anticipate ferry and road crowds.",
         "summary": "Checked event search inputs and per-call pricing."},
        {**common, **selected, "step": "run", "chosen": True, "price": price, "ms": 614, "estimated_usd": 0.015,
         "reason": "Look for a Lumen Field event near the downtown ferry terminal.",
         "summary": "Seattle Sounders home match at Lumen Field, 7:00 PM PT."},
    ]
