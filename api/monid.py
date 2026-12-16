"""Monid HTTP transport and pricing for the per-check spend guard."""

import hashlib
import json
import math
import os
from collections import OrderedDict
from concurrent.futures import Future, TimeoutError as WaitTimeout
from decimal import Decimal, InvalidOperation
from threading import Lock
from time import monotonic, sleep
from urllib.parse import urlsplit

import requests
from urllib3.util import Timeout

BASE_URL = "https://api.monid.ai"
CACHE_TTL = 600
CACHE_SIZE = 256
RUN_SECONDS = 72
POLL_SECONDS = 1
MAX_POLL_SECONDS = 5
DEFAULT_MAX_RUNS = 10
_cache = OrderedDict()
_cache_lock = Lock()
_inflight = {}

# The migrated provider is excluded even when returned by catalog discovery.
EXCLUDED_PROVIDERS = {"tavily"}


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
        try:
            data = response.json()
        except ValueError:
            data = None
        if not 200 <= response.status_code < 300:
            provider_response = data.get("providerResponse") if isinstance(data, dict) else None
            upstream = provider_response.get("httpStatus") if isinstance(provider_response, dict) else None
            if type(upstream) is int and upstream >= 400:
                raise MonidError("failed", "The Monid provider did not return usable data.")
            raise MonidError("unavailable", f"Monid returned HTTP {response.status_code}.",
                             possibly_billed=response.status_code >= 500)
        if not isinstance(data, dict):
            raise MonidError("invalid_response", "Monid returned an unexpected response.", possibly_billed=True)
        return response.status_code, data

    def _metadata(self, path: str, payload: dict, *, details=False, deadline=None):
        key = (self._cache_scope, path, *payload.values())
        with _cache_lock:
            cached = cached_value(key)
        if cached is not None:
            return (cached, True) if details else cached
        stop = min(monotonic() + 5, deadline) if deadline is not None else None
        _, data = self._request("POST", path, payload, stop)
        with _cache_lock:
            save_value(key, data)
        return (data, False) if details else data

    def discover(self, query: str, limit: int = 5, **options):
        if not isinstance(query, str) or not query.strip() or len(query) > 400 or type(limit) is not int or not 1 <= limit <= 20:
            raise ValueError("Give a search query and a limit from 1 to 20.")
        return self._metadata("/v1/discover", {"query": query, "limit": limit}, **options)

    def inspect(self, provider: str, endpoint: str, **options):
        return self._metadata("/v1/inspect", {"provider": provider, "endpoint": endpoint}, **options)

    def run(self, provider: str, endpoint: str, input: dict, *, deadline: float = math.inf, progress=None, set_run_id=None) -> dict:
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
            if set_run_id:
                set_run_id(run_id)
            delay = POLL_SECONDS
            failures = 0
            while result.get("status") not in ("COMPLETED", "FAILED"):
                remaining = stop - monotonic()
                if remaining <= delay:
                    raise MonidError("timeout", "Monid did not finish within the polling budget.", possibly_billed=True)
                if progress:
                    progress("polling")
                sleep(delay)
                delay = min(MAX_POLL_SECONDS, delay * 1.6)
                try:
                    _, result = self._request("GET", f"/v1/runs/{run_id}", deadline=stop)
                    failures = 0
                except MonidError as exc:
                    failures += 1
                    if failures <= 2 and exc.status in {"timeout", "unavailable"} and monotonic() < stop:
                        continue  # A status GET can be retried without submitting another run.
                    raise MonidError(exc.status, str(exc), possibly_billed=True) from None

            if result["status"] == "COMPLETED" and isinstance(result.get("result"), dict):
                result = {**result, **result["result"]}
        if "runId" in result and set_run_id:
            set_run_id(result["runId"])
        upstream = result.get("providerResponse")
        upstream_status = upstream.get("httpStatus") if isinstance(upstream, dict) else None
        if (result.get("status") == "FAILED" or
                (upstream_status is not None and (type(upstream_status) is not int or not 200 <= upstream_status < 300))):
            raise MonidError("failed", "The Monid provider did not return usable data.")
        if "output" not in result or result.get("status", "COMPLETED") != "COMPLETED":
            raise MonidError("invalid_response", "Monid did not confirm a completed run.", possibly_billed=True)
        return result

    def balance(self) -> dict:
        return self._request("GET", "/v1/wallet/balance")[1]


def cached_value(key):
    cached = _cache.get(key)
    if cached and monotonic() - cached[0] < CACHE_TTL:
        _cache.move_to_end(key)
        return cached[1]
    return None


def save_value(key, value):
    _cache[key] = (monotonic(), value)
    _cache.move_to_end(key)
    while len(_cache) > CACHE_SIZE:
        _cache.popitem(last=False)


def charged_usd(result, estimate):
    # Run status responses can expose the settled amount directly.
    if isinstance(result.get("cost"), dict):
        try:
            return usd(result["cost"])
        except ValueError:
            pass
    billing = result.get("billing")
    if isinstance(billing, dict):
        for field in ("actualCost", "reportedCost"):
            cost = billing.get(field)
            if isinstance(cost, dict) and cost.get("unit") == "MICRO_DOLLAR":
                try:
                    return usd(Decimal(str(cost["value"])) / 1_000_000, cost.get("currency"))
                except (KeyError, ValueError, InvalidOperation):
                    continue
    return estimate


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
        setup = []
        for tier in tiers:
            types = [str(tier.get(field, "")).lower().replace("_", "").replace("-", "").replace(" ", "")
                     for field in ("type", "name", "label", "kind")]
            if "when" in tier or "selector" in tier or not any("setup" in kind for kind in types):
                raise ValueError("This tiered price has no verified upper bound.")
            setup.append(usd(tier.get("amount", tier.get("price")), tier.get("currency", currency)))
        default = price.get("default")
        if default is not None:
            if not isinstance(default, dict) or default.get("type") != "PER_CALL":
                raise ValueError("This tiered price has no verified upper bound.")
            amount = max(amount, price_estimate(default))
        return amount + flat + sum(setup)
    raise ValueError("Unknown Monid price type.")


def spend_limits() -> tuple[Decimal, int, Decimal]:
    try:
        cap = usd(os.environ.get("MONID_MAX_RUN_USD", "0.02"))
        runs = max(0, int(os.environ.get("MONID_MAX_RUNS_PER_CHECK", str(DEFAULT_MAX_RUNS))))
        total = usd(os.environ.get("MONID_MAX_CHECK_USD", "0.05"))
    except ValueError:
        return Decimal(0), 0, Decimal(0)
    return cap, runs, total


def fake_mode() -> bool:
    return os.environ.get("RADAR_FAKE_MONID") == "1"


def live_client() -> MonidClient | None:
    key = os.environ.get("MONID_API_KEY", "").strip()
    return MonidClient(key) if key and not fake_mode() else None


def short(text, limit=200) -> str:
    return " ".join(text.split())[:limit] if isinstance(text, str) else ""


def output_links(output) -> tuple[dict[str, str], str]:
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
                            urls.setdefault(url, title or parsed.hostname)
                    except ValueError:
                        continue
            pending.extend(reversed(list(value.values())[:100]))
    return urls, short(" · ".join(titles) or output)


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

    def __init__(self, client: MonidClient, progress=None):
        self.client = client
        self.cap, self.max_runs, self.total_cap = spend_limits()
        self.attempts = 0
        self.committed = Decimal(0)
        self.trace = []
        self.sources = []
        self.candidates = {}
        self.inspected = {}
        self.lock = Lock()
        self.progress = progress
        self.events_endpoint = None

    def publish(self, row, status):
        if self.progress:
            self.progress({
                "tool": f"monid.{row['step']}", "context": row.get("reason") or row.get("query") or "Monid",
                "provider": row.get("provider"), "endpoint": row.get("endpoint"),
                "status": status, "ms": row.get("ms"), "sources": row.get("sources", []),
                "simulated": status == "simulated",
            })

    def call(self, step: str, args: dict, *, deadline: float, fixed=False, source_ids=None) -> dict:
        started = monotonic()
        row = {"step": step, "chosen": False, "price": None, "status": "completed",
               "summary": "", "skipped_reason": None, "spent_usd": 0}
        try:
            if step == "discover":
                row["query"] = short(args.get("query"), 400)
                return self.discover(row, deadline, **args)
            row.update(provider=short(args.get("provider"), 100), endpoint=short(args.get("endpoint"), 200),
                       reason=short(args.get("reason"), 160))
            pair = (args.get("provider"), args.get("endpoint"))
            if not all(isinstance(value, str) for value in pair) or pair[0].lower() in EXCLUDED_PROVIDERS:
                raise ValueError("Choose a supported Monid endpoint.")
            if not fixed and pair not in self.candidates:
                raise ValueError("Discover this endpoint before selecting it.")
            row["chosen"] = True
            if step == "inspect":
                return self.inspect(row, deadline, **args)
            if not fixed and pair == self.events_endpoint:
                raise ValueError("The venue search is already part of this check.")
            result = self.run(row, deadline, source_ids=source_ids, **args)
            if not fixed and result["source_urls"]:
                urls, name = result["source_urls"], result["provider_name"]
                self.sources.append({"id": result["source_id"], "name": f"{name} {pair[1]}", "url": urls[0],
                                     "urls": urls, "ok": True, "monid_provider": name})
            return result
        except MonidError as exc:
            row.update(status=exc.status, summary=str(exc))
        except ValueError as exc:
            row.update(status="skipped", skipped_reason=str(exc))
        except (TypeError, ArithmeticError):
            row.update(status="skipped", skipped_reason="The tool arguments or pricing were invalid.")
        finally:
            row["ms"] = round((monotonic() - started) * 1000)
            with self.lock:
                self.trace.append(row)
            self.publish(row, row["status"])
        return {"status": row["status"], "error": row["skipped_reason"] or row["summary"]}

    def discover(self, row: dict, deadline: float, query: str, limit: int = 5) -> dict:
        data, cached = self.client.discover(query, limit, details=True, deadline=deadline)
        results = data.get("results")
        if not isinstance(results, list):
            raise MonidError("invalid_response", "Monid did not return an endpoint list.")
        candidates = []
        accepted = []
        for item in results[:limit]:
            if not isinstance(item, dict):
                continue
            provider, endpoint = item.get("provider"), item.get("endpoint")
            if not (isinstance(provider, str) and 0 < len(provider) <= 100
                    and isinstance(endpoint, str) and 0 < len(endpoint) <= 200):
                continue
            if provider.lower() in EXCLUDED_PROVIDERS:
                continue
            self.candidates[(provider, endpoint)] = item
            accepted.append(item)
            candidates.append({key: item.get(key) for key in ("provider", "providerName", "endpoint", "price")})
        row["candidates"] = candidates
        row["summary"] = f"{len(candidates)} candidate tools found."
        if cached:
            row["status"] = "cached"
        return {**data, "results": accepted}

    def inspect(self, row: dict, deadline: float, provider: str, endpoint: str, reason: str) -> dict:
        data, cached = self.client.inspect(provider, endpoint, details=True, deadline=deadline)
        row.update(price=data.get("price"), summary=short(data.get("summary") or data.get("description"))
                   or "Checked input schema and price.")
        if cached:
            row["status"] = "cached"
        self.inspected[provider, endpoint] = data
        return data

    def lookup(self, pair, inputs, reason, *, deadline, expected_items=None, source_ids=None):
        provider, endpoint = pair
        args = {"provider": provider, "endpoint": endpoint, "reason": reason}
        if pair not in self.inspected:
            inspection = self.call("inspect", args, deadline=deadline, fixed=True)
            if "error" in inspection:
                return inspection
        return self.call("run", {**args, "input": inputs, "expected_items": expected_items},
                         deadline=deadline, fixed=True, source_ids=source_ids)

    def run(self, row: dict, deadline: float, provider: str, endpoint: str, input: dict,
            reason: str, expected_items: int | None = None, source_ids=None) -> dict:
        inspected = self.inspected.get((provider, endpoint))
        if inspected is None:
            raise ValueError("Inspect this endpoint before running it.")
        price = row["price"] = inspected.get("price")
        if not isinstance(input, dict):
            raise ValueError("Use an input object matching the inspected schema.")
        if isinstance(price, dict) and price.get("type") in ("PER_RESULT", "PER_UNIT"):
            expected_items = checked_count(price, inspected, input, expected_items)
        estimate = price_estimate(price, expected_items)
        row["estimated_usd"] = float(estimate)
        cache_key = (self.client._cache_scope, "run", provider, endpoint, json.dumps(input, sort_keys=True))
        with self.lock:
            source_id = f"monid-{len(self.sources) + 1}"
        result = self.run_cached(row, cache_key, provider, endpoint, input, estimate, deadline)
        output = result["output"]
        links, highlight = output_links(output)
        row["summary"] = highlight or ("Provider data returned." if output else "The provider returned no results.")
        name = short(inspected.get("providerName") or self.candidates.get((provider, endpoint), {}).get("providerName")) or provider
        row["sources"] = [
            {"url": url, "title": title,
             "source_id": source_ids.get(url) if isinstance(source_ids, dict) else source_ids or source_id}
            for url, title in links.items()
        ]
        return {"status": row["status"], "provider": provider, "endpoint": endpoint, "provider_name": name,
                "source_id": source_id, "source_urls": list(links), "output": output}

    def run_cached(self, row, key, provider, endpoint, inputs, estimate, deadline):
        with _cache_lock:
            cached = cached_value(key)
            if cached is not None:
                row["status"] = "cached"
                return cached
            pending = _inflight.get(key)
            owner = pending is None
            if owner:
                with self.lock:
                    if self.attempts >= self.max_runs:
                        raise ValueError(f"The {self.max_runs}-run limit for this check has been reached.")
                    if estimate > self.cap:
                        raise ValueError(f"Estimated cost ${estimate:f} exceeds the ${self.cap:f} per-run cap.")
                    if self.committed + estimate > self.total_cap:
                        raise ValueError(f"This lookup would exceed the ${self.total_cap:f} per-check cap.")
                    if monotonic() >= deadline:
                        raise ValueError("No time remains for another tool call.")
                    self.attempts += 1
                    self.committed += estimate
                pending = _inflight[key] = Future()

        if not owner:
            try:
                result = pending.result(timeout=max(0, deadline - monotonic()))
            except WaitTimeout:
                raise MonidError("timeout", "A matching Monid run is still pending.") from None
            row["status"] = "cached"
            return result

        try:
            self.publish(row, "running")

            def poll(status):
                row["polls"] = row.get("polls", 0) + 1
                self.publish(row, status)

            try:
                result = self.client.run(provider, endpoint, inputs, deadline=deadline,
                                         progress=poll,
                                         set_run_id=lambda run_id: row.update(run_id=run_id))
            except MonidError as exc:
                if exc.possibly_billed:
                    row["possibly_billed_usd"] = float(estimate)
                else:
                    with self.lock:
                        self.committed -= estimate
                raise
            charge = charged_usd(result, estimate)
            row["spent_usd"] = float(charge)
            with self.lock:
                self.committed += charge - estimate
            with _cache_lock:
                save_value(key, result)
            pending.set_result(result)
            return result
        except Exception as exc:
            pending.set_exception(exc)
            raise
        finally:
            with _cache_lock:
                del _inflight[key]


def checked_count(price, inspected, inputs, expected):
    if price_estimate(price, 1) == 0:
        return 1
    if (inspected.get("provider"), inspected.get("endpoint")) == ("tinyfish", "/free/fetch"):
        urls = inputs.get("body", inputs).get("urls")
        if isinstance(urls, list) and 1 <= len(urls) <= 10:
            return len(urls)
    schema = inspected.get("inputSchema")
    if schema:
        return bounded_count(schema, inputs, expected)
    for name in ("queryParams", "body", "pathParams"):
        if isinstance(inputs.get(name), dict):
            properties = inspected.get("input", {}).get(name, {}).get("properties", {})
            if properties:
                return bounded_count({"properties": properties}, inputs[name], expected)
    raise ValueError("Set a supported input limit within expected_items for this price.")


def fake_trace() -> list[dict]:
    price = {"type": "PER_CALL", "amount": {"value": "0.015", "currency": "USD"}}
    selected = {"provider": "serpapi", "endpoint": "/google/events"}
    common = {"skipped_reason": None, "status": "simulated", "spent_usd": 0}
    fixed = []
    for provider, endpoint, amount, reason in (
        ("tinyfish", "/free/fetch", 0, "Official travel advisories"),
        ("tinyfish", "/free/search", 0, "Official commute hazards"),
        ("crawl4ai", "/google/news", 0.00012, "Puget Sound local news"),
    ):
        for step in ("inspect", "run"):
            fixed.append({**common, "step": step, "provider": provider, "endpoint": endpoint,
                          "chosen": True, "price": {"type": "PER_CALL", "amount": amount},
                          "ms": 0, "reason": reason})
    return [
        *fixed,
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
