"""Minimal Supabase REST (PostgREST) client for the sync job.

Uses the service key (a GitHub secret), which bypasses Row Level Security. Plain
`requests` — no SDK.

Header note: the new-style keys (`sb_secret_…` / `sb_publishable_…`) must be sent in
the `apikey` header ONLY — if they're also placed in `Authorization: Bearer`, the
platform tries to parse them as a JWT and rejects the request (403). The legacy
`eyJ…` JWT keys, on the other hand, DO need the Bearer header to convey the role.
"""

import os
from typing import Any

import requests


def _config() -> tuple[str, str]:
    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_SERVICE_KEY")
    if not url or not key:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_KEY must be set")
    return url.rstrip("/"), key


def _auth_headers(key: str) -> dict[str, str]:
    headers = {"apikey": key}
    # Only legacy JWT keys go in the Authorization header. New sb_* keys must not.
    if not key.startswith("sb_"):
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _raise_for_status(response: requests.Response) -> None:
    if response.status_code >= 400:
        raise RuntimeError(
            f"Supabase {response.request.method} {response.url} -> {response.status_code}: {response.text[:500]}"
        )


def select(table: str, params: dict[str, str]) -> list[dict[str, Any]]:
    url, key = _config()
    response = requests.get(f"{url}/rest/v1/{table}", headers=_auth_headers(key), params=params, timeout=30)
    _raise_for_status(response)
    return response.json()


def upsert(table: str, rows: list[dict[str, Any]], on_conflict: str) -> None:
    """Insert or update rows. Only the columns present in the rows are written."""
    if not rows:
        return
    url, key = _config()
    headers = _auth_headers(key)
    headers["Content-Type"] = "application/json"
    headers["Prefer"] = "resolution=merge-duplicates,return=minimal"
    response = requests.post(
        f"{url}/rest/v1/{table}", headers=headers, params={"on_conflict": on_conflict}, json=rows, timeout=30
    )
    _raise_for_status(response)


def patch(table: str, filters: dict[str, str], values: dict[str, Any]) -> None:
    url, key = _config()
    headers = _auth_headers(key)
    headers["Content-Type"] = "application/json"
    headers["Prefer"] = "return=minimal"
    response = requests.patch(f"{url}/rest/v1/{table}", headers=headers, params=filters, json=values, timeout=30)
    _raise_for_status(response)
