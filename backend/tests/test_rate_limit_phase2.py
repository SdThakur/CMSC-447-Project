"""Phase 2: the sign-in limit holds (B5)."""
from app.middleware import rate_limiter


def test_failed_logins_lock_the_email(client):
    email = "lockout-check@ci.test"
    for _ in range(rate_limiter.LOGIN_FAILURE_LIMIT):
        res = client.post("/api/auth/login", json={"email": email, "password": "wrong"})
        assert res.status_code == 401
    locked = client.post("/api/auth/login", json={"email": email.upper(), "password": "wrong"})
    assert locked.status_code == 429
    assert "15 minutes" in locked.json()["detail"]


def test_forwarded_for_header_does_not_reset_the_ip_limit(client):
    statuses = []
    for i in range(rate_limiter.AUTH_LIMIT + 1):
        res = client.post(
            "/api/auth/login",
            json={"email": f"spoof-{i}@ci.test", "password": "wrong"},
            headers={"X-Forwarded-For": f"203.0.113.{i}"},
        )
        statuses.append(res.status_code)
    assert statuses[:-1] == [401] * rate_limiter.AUTH_LIMIT
    assert statuses[-1] == 429


def test_page_load_auth_reads_use_the_general_limit(client, admin_headers):
    for _ in range(rate_limiter.AUTH_LIMIT + 5):
        assert client.get("/api/auth/me", headers=admin_headers).status_code == 200


def test_vercel_client_ip_comes_from_platform_header(monkeypatch):
    class Req:
        headers = {"x-real-ip": "198.51.100.7", "X-Forwarded-For": "1.2.3.4"}
        client = type("C", (), {"host": "10.0.0.1"})()

    monkeypatch.setattr(rate_limiter, "ON_VERCEL", True)
    assert rate_limiter.client_ip(Req()) == "198.51.100.7"
    monkeypatch.setattr(rate_limiter, "ON_VERCEL", False)
    assert rate_limiter.client_ip(Req()) == "10.0.0.1"
