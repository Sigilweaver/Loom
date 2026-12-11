"""Single sign-on with an OpenID Connect provider.

Hub signs users in with the authorization code flow and PKCE, as a
confidential client:

1. ``/auth/oidc/login`` makes a random ``state``, ``nonce`` and PKCE code
   verifier, keeps them in a short-lived cookie signed with SESSION_SECRET,
   and sends the browser to the provider.
2. The provider sends the browser back to ``/auth/oidc/callback`` with a
   code. Hub checks ``state`` against the cookie, exchanges the code (with
   the verifier and the client secret) for tokens, and verifies the ID
   token's signature against the provider's published keys, and its issuer,
   audience, expiry and nonce.
3. The account is found by the provider's subject (``sub``), never by name,
   so a provider account cannot take over a Hub account that shares its
   username.

ID tokens are verified with joserfc. Discovery documents and key sets are
cached in memory and the keys are fetched again when a token names a key
Hub has not seen.
"""

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from joserfc.jwt import JWTClaimsRegistry

from app.config import settings

STATE_COOKIE = "loom_hub_oidc"
STATE_COOKIE_PATH = "/api/v1/auth/oidc"
STATE_MAX_AGE_SECONDS = 600
DISCOVERY_TTL_SECONDS = 3600
CLOCK_LEEWAY_SECONDS = 60
ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"]
# Stored as the password hash of an account made by single sign-on. It is
# not a valid hash, so no password matches it until an admin sets one.
NO_PASSWORD = "!oidc"


class OidcError(Exception):
    """A sign-in that cannot go on. ``code`` is shown to the user on the sign-in page."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code


@dataclass
class Provider:
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str


def _default_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=10.0, follow_redirects=False)


# Replaced in tests with a client that answers as a fake provider.
http_client_factory: Callable[[], httpx.AsyncClient] = _default_client

_provider_cache: tuple[float, Provider] | None = None
_keys_cache: KeySet | None = None


def reset_caches() -> None:
    global _provider_cache, _keys_cache
    _provider_cache = None
    _keys_cache = None


def enabled() -> bool:
    return bool(settings.oidc_issuer)


def configuration_problems() -> list[str]:
    """What is missing or unsafe in the OIDC settings, when OIDC is on."""
    if not enabled():
        return []
    problems = [
        f"{name.upper()} is not set"
        for name in ("oidc_client_id", "oidc_client_secret", "oidc_redirect_uri")
        if not getattr(settings, name)
    ]
    for name in ("oidc_issuer", "oidc_redirect_uri"):
        value = getattr(settings, name)
        if value and not _url_allowed(value):
            problems.append(f"{name.upper()} must be an https:// URL")
    if settings.oidc_token_auth_method not in ("client_secret_basic", "client_secret_post"):
        problems.append("OIDC_TOKEN_AUTH_METHOD must be client_secret_basic or client_secret_post")
    if "openid" not in settings.oidc_scopes.split():
        problems.append("OIDC_SCOPES must include openid")
    return problems


def _url_allowed(url: str) -> bool:
    parts = urlsplit(url)
    if parts.scheme == "https":
        return bool(parts.netloc)
    return parts.scheme == "http" and bool(parts.netloc) and settings.oidc_allow_insecure_http


def _same_issuer(a: str, b: str) -> bool:
    return a.rstrip("/") == b.rstrip("/")


async def provider() -> Provider:
    """The provider's endpoints, from its discovery document."""
    global _provider_cache
    now = time.monotonic()
    if _provider_cache and now - _provider_cache[0] < DISCOVERY_TTL_SECONDS:
        return _provider_cache[1]
    url = settings.oidc_issuer.rstrip("/") + "/.well-known/openid-configuration"
    try:
        async with http_client_factory() as client:
            response = await client.get(url)
        response.raise_for_status()
        doc = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise OidcError("provider_unavailable", f"discovery failed: {exc}") from exc
    if not isinstance(doc, dict):
        raise OidcError("provider_unavailable", "discovery document is not an object")
    issuer = doc.get("issuer")
    if not isinstance(issuer, str) or not _same_issuer(issuer, settings.oidc_issuer):
        # A discovery document for another issuer would let that issuer's
        # tokens through. Refuse it.
        raise OidcError("provider_misconfigured", "discovery issuer does not match OIDC_ISSUER")
    endpoints = {}
    for key in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
        value = doc.get(key)
        if not isinstance(value, str) or not _url_allowed(value):
            raise OidcError("provider_misconfigured", f"discovery {key} is missing or not https")
        endpoints[key] = value
    found = Provider(issuer=issuer, **endpoints)
    _provider_cache = (now, found)
    return found


async def _key_set(found: Provider, *, refresh: bool = False) -> KeySet:
    global _keys_cache
    if _keys_cache is not None and not refresh:
        return _keys_cache
    try:
        async with http_client_factory() as client:
            response = await client.get(found.jwks_uri)
        response.raise_for_status()
        _keys_cache = KeySet.import_key_set(response.json())
    except (httpx.HTTPError, ValueError, JoseError) as exc:
        raise OidcError("provider_unavailable", f"key set fetch failed: {exc}") from exc
    return _keys_cache


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@dataclass
class LoginState:
    state: str
    nonce: str
    code_verifier: str
    created: int


def new_login_state() -> LoginState:
    return LoginState(
        state=secrets.token_urlsafe(32),
        nonce=secrets.token_urlsafe(32),
        code_verifier=secrets.token_urlsafe(64),
        created=int(time.time()),
    )


def _sign(payload: bytes) -> str:
    return hmac.new(
        settings.session_secret.encode(), b"loom-hub-oidc:" + payload, hashlib.sha256
    ).hexdigest()


def encode_state_cookie(login: LoginState) -> str:
    payload = _b64url(json.dumps(login.__dict__, separators=(",", ":")).encode())
    return f"{payload}.{_sign(payload.encode())}"


def decode_state_cookie(value: str | None) -> LoginState:
    """The login state from the cookie, if it is ours and fresh."""
    if not value or "." not in value:
        raise OidcError("state_missing")
    payload, signature = value.rsplit(".", 1)
    if not hmac.compare_digest(signature, _sign(payload.encode())):
        raise OidcError("state_invalid")
    try:
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        login = LoginState(**data)
    except (ValueError, TypeError) as exc:
        raise OidcError("state_invalid") from exc
    if time.time() - login.created > STATE_MAX_AGE_SECONDS:
        raise OidcError("state_expired")
    return login


def authorization_url(found: Provider, login: LoginState) -> str:
    challenge = _b64url(hashlib.sha256(login.code_verifier.encode()).digest())
    query = urlencode(
        {
            "response_type": "code",
            "client_id": settings.oidc_client_id,
            "redirect_uri": settings.oidc_redirect_uri,
            "scope": settings.oidc_scopes,
            "state": login.state,
            "nonce": login.nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    separator = "&" if "?" in found.authorization_endpoint else "?"
    return f"{found.authorization_endpoint}{separator}{query}"


async def exchange_code(found: Provider, code: str, login: LoginState) -> str:
    """Trade the code for tokens and return the ID token."""
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": settings.oidc_redirect_uri,
        "code_verifier": login.code_verifier,
    }
    extra: dict[str, Any] = {}
    if settings.oidc_token_auth_method == "client_secret_post":
        data["client_id"] = settings.oidc_client_id
        data["client_secret"] = settings.oidc_client_secret
    else:
        extra["auth"] = httpx.BasicAuth(settings.oidc_client_id, settings.oidc_client_secret)
    try:
        async with http_client_factory() as client:
            response = await client.post(
                found.token_endpoint,
                data=data,
                headers={"Accept": "application/json"},
                **extra,
            )
        body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise OidcError("token_exchange_failed", str(exc)) from exc
    if response.status_code != 200 or not isinstance(body, dict):
        raise OidcError("token_exchange_failed", f"token endpoint answered {response.status_code}")
    id_token = body.get("id_token")
    if not isinstance(id_token, str):
        raise OidcError("token_exchange_failed", "no id_token in the token response")
    return id_token


async def verify_id_token(found: Provider, id_token: str, login: LoginState) -> dict[str, Any]:
    """Check the ID token's signature and claims, and return the claims."""
    keys = await _key_set(found)
    try:
        token = jwt.decode(id_token, keys, algorithms=ALGORITHMS)
    except JoseError:
        # The provider may have rotated its keys since they were cached.
        keys = await _key_set(found, refresh=True)
        try:
            token = jwt.decode(id_token, keys, algorithms=ALGORITHMS)
        except JoseError as exc:
            raise OidcError("id_token_invalid", f"signature: {exc}") from exc
    claims = token.claims
    registry = JWTClaimsRegistry(
        leeway=CLOCK_LEEWAY_SECONDS,
        iss={"essential": True, "value": found.issuer},
        aud={"essential": True, "value": settings.oidc_client_id},
        sub={"essential": True},
        exp={"essential": True},
        iat={"essential": True},
        nonce={"essential": True, "value": login.nonce},
    )
    try:
        registry.validate(claims)
    except JoseError as exc:
        raise OidcError("id_token_invalid", f"claims: {exc}") from exc
    audience = claims.get("aud")
    azp = claims.get("azp")
    if isinstance(audience, list) and len(audience) > 1 and azp != settings.oidc_client_id:
        raise OidcError("id_token_invalid", "token names several audiences but not Hub as azp")
    if azp is not None and azp != settings.oidc_client_id:
        raise OidcError("id_token_invalid", "token was issued to another client")
    return dict(claims)


def subject_key(issuer: str, sub: str) -> str:
    """The stored identity of a provider account: issuer and subject together."""
    return f"{issuer.rstrip('/')}|{sub}"


def _split(values: str) -> set[str]:
    return {v.strip() for v in values.split(",") if v.strip()}


def role_from_claims(claims: dict[str, Any]) -> str | None:
    """The role the claims give, or None when no role claim is configured."""
    if not settings.oidc_role_claim:
        return None
    raw = claims.get(settings.oidc_role_claim)
    values = {str(v) for v in raw} if isinstance(raw, list) else ({str(raw)} if raw else set())
    if values & _split(settings.oidc_admin_values):
        return "admin"
    if values & _split(settings.oidc_auditor_values):
        return "auditor"
    return "user"


def username_from_claims(claims: dict[str, Any]) -> str | None:
    value = claims.get(settings.oidc_username_claim)
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not 3 <= len(value) <= 255:
        return None
    return value
