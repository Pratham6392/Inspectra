"""A small JSON client for Inspectra's API, using only the standard library (urllib).

`request` raises `InspectraAPIError` so eval code can report what went wrong; tracing code
must use `try_request`, which logs and returns None instead of raising into the user's app.
"""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request
from typing import Any, Optional

from ._dotenv import load_dotenv

logger = logging.getLogger("inspectra")

DEFAULT_HOST = "http://localhost:4318"
DEFAULT_TIMEOUT_S = 30.0


class InspectraAPIError(Exception):
    """The API answered with an error, or could not be reached (status 0)."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(f"{status} {code}: {message}" if status else message)
        self.status = status
        self.code = code
        self.message = message


class HttpClient:
    def __init__(
        self,
        api_key: Optional[str] = None,
        host: Optional[str] = None,
        timeout_s: float = DEFAULT_TIMEOUT_S,
    ) -> None:
        load_dotenv()
        self.api_key = api_key or os.environ.get("INSPECTRA_API_KEY") or ""
        self.host = (host or os.environ.get("INSPECTRA_HOST") or DEFAULT_HOST).rstrip("/")
        self.timeout_s = timeout_s

    def request(self, method: str, path: str, body: Any = None) -> Any:
        if not self.api_key:
            raise InspectraAPIError(0, "unauthorized", "no API key (set INSPECTRA_API_KEY)")
        data = None if body is None else json.dumps(body, default=str).encode("utf-8")
        req = urllib.request.Request(
            self.host + path,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as res:
                raw = res.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as err:
            raise _api_error(err) from None
        except (urllib.error.URLError, OSError, ValueError) as err:
            raise InspectraAPIError(0, "unreachable", f"{self.host}: {err}") from None

    def get(self, path: str) -> Any:
        return self.request("GET", path)

    def post(self, path: str, body: Any) -> Any:
        return self.request("POST", path, body)

    def try_request(self, method: str, path: str, body: Any = None) -> Any:
        """Like `request`, but logs failures and returns None. For tracing paths."""
        try:
            return self.request(method, path, body)
        except Exception as err:  # noqa: BLE001 - tracing must never break the user's code
            logger.warning("inspectra request failed: %s", err)
            return None


def _api_error(err: urllib.error.HTTPError) -> InspectraAPIError:
    code, message = "http_error", err.reason or ""
    try:
        payload = json.loads(err.read() or b"{}")
        code = payload.get("error", code)
        message = payload.get("message", message)
        issues = payload.get("issues")
        if issues:
            message += ": " + "; ".join(f"{i.get('path')}: {i.get('message')}" for i in issues)
    except (ValueError, AttributeError):
        pass
    return InspectraAPIError(err.code, str(code), str(message))
