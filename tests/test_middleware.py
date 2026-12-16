"""Tests for Request and Correlation-ID Middleware."""

from fastapi.testclient import TestClient


def test_middleware_auto_generates_ids(client: TestClient):
    """When client provides no headers, middleware generates both IDs."""
    res = client.get("/health")
    assert res.status_code == 200

    # Response headers must contain both IDs
    assert "X-Request-ID" in res.headers
    assert "X-Correlation-ID" in res.headers
    assert "X-Response-Time-Ms" in res.headers

    req_id = res.headers["X-Request-ID"]
    corr_id = res.headers["X-Correlation-ID"]

    assert req_id.startswith("req-")
    assert corr_id.startswith("corr-")


def test_middleware_propagates_incoming_correlation_id(client: TestClient):
    """When client provides X-Correlation-ID, middleware propagates it."""
    custom_corr_id = "corr-custom-client-trace-12345"
    custom_req_id = "req-custom-client-call-99999"

    res = client.get(
        "/health",
        headers={
            "X-Correlation-ID": custom_corr_id,
            "X-Request-ID": custom_req_id,
        },
    )
    assert res.status_code == 200
    assert res.headers["X-Correlation-ID"] == custom_corr_id
    assert res.headers["X-Request-ID"] == custom_req_id


def test_middleware_headers_on_error_responses(client: TestClient):
    """Errors must also include X-Request-ID and X-Correlation-ID headers."""
    res = client.get(
        "/api/v1/sessions/non-existent-session-id",
        headers={"X-Correlation-ID": "corr-error-trace-001"},
    )
    assert res.status_code == 404
    assert res.headers.get("X-Correlation-ID") == "corr-error-trace-001"
    assert "X-Request-ID" in res.headers
