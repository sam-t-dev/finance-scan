"""Tests for run_scan.py (mocked HTTP)."""

from __future__ import annotations

import io
import json
import unittest
from unittest import mock

import run_scan as rs


class _MockResponse:
    def __init__(self, status: int, body: bytes):
        self.status = status
        self._body = body

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class MockOpener:
    def __init__(self, routes):
        self.routes = routes
        self.calls = []
        self.requests = []

    def open(self, req, timeout=None):
        self.requests.append(req)
        self.calls.append((req.method, req.full_url, req.data))
        key = (req.method, req.full_url)
        if key not in self.routes:
            raise AssertionError("unexpected request " + str(key))
        status, obj = self.routes[key]
        return _MockResponse(status, json.dumps(obj).encode("utf-8"))


class RunScanTests(unittest.TestCase):
    def test_merge_batches_and_sort(self):
        base = "https://example.test"
        routes = {
            ("GET", base + "/api/scan/universe"): (200, {"tickers": ["AAA", "BBB"]}),
            ("POST", base + "/api/scan"): (
                200,
                {
                    "scan_time": "2026-01-01T00:00:00.000Z",
                    "results": [{"ticker": "AAA", "confidence": 50}],
                    "skipped": [{"ticker": "BBB", "reason": "filters_not_met"}],
                },
            ),
        }
        opener = MockOpener(routes)
        with mock.patch.object(rs.time, "sleep"):
            out = rs.merge_scan(base, "secret-token", ["AAA", "BBB"], opener=opener)
        self.assertEqual(len(out["results"]), 1)
        self.assertEqual(out["results"][0]["ticker"], "AAA")
        skipped = {s["ticker"]: s["reason"] for s in out["skipped"]}
        self.assertEqual(skipped.get("BBB"), "filters_not_met")
        for _method, _url, data in opener.calls:
            if data:
                self.assertNotIn(b"secret-token", data)
        for _method, url, _data in opener.calls:
            self.assertNotIn("secret-token", url)

    def test_user_agent_header(self):
        base = "https://example.test"
        url = base + "/api/scan/universe"
        routes = {( "GET", url): (200, {"tickers": ["AAPL"]})}
        opener = MockOpener(routes)
        rs.fetch_universe(base, "tok", opener=opener)
        self.assertEqual(len(opener.requests), 1)
        self.assertEqual(opener.requests[0].get_header("User-agent"), rs.USER_AGENT)

    def test_token_not_in_stdout(self):
        base = "https://example.test"
        routes = {
            ("GET", base + "/api/scan/universe"): (200, {"tickers": []}),
        }
        opener = MockOpener(routes)
        buf = io.StringIO()
        with mock.patch.object(rs, "load_token", return_value="TOPSECRET"):
            with mock.patch.object(rs, "merge_scan", return_value={"scan_time": "t", "results": [], "skipped": [], "errors": []}):
                with mock.patch.object(rs, "fetch_universe", return_value=[]):
                    with mock.patch("sys.stdout", buf):
                        rs.main([])
        self.assertNotIn("TOPSECRET", buf.getvalue())


if __name__ == "__main__":
    unittest.main()