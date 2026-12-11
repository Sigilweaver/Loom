"""Single sign-on with an OpenID Connect provider.

A fake provider answers Hub's discovery, key set and token requests through
an httpx MockTransport. It signs ID tokens with a key made for the test, so
every check Hub makes on a token runs as it would against a real provider.
"""

import base64
import hashlib
import secrets
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from joserfc import jwt
from joserfc.jwk import RSAKey
from sqlalchemy import select

from app.config import settings
from app.db.models import AuditEvent, User
from app.domain.auth import oidc
from app.domain.auth.cookies import SESSION_COOKIE
from app.main import app
from tests.conftest import TestSessionLocal, create_user_direct, ensure_owner_exists

pytestmark = pytest.mark.usefixtures("setup_database")

ISSUER = "https://idp.example.test"
CLIENT_ID = "loom-hub"
CLIENT_SECRET = "hub-client-secret"
REDIRECT_URI = "https://hub.test/api/v1/auth/oidc/callback"


class FakeProvider:
    """Just enough of an OpenID Connect provider for Hub's side of the flow."""

    def __init__(self) -> None:
        self.key = RSAKey.generate_key(2048, parameters={"kid": "key-1"}, private=True)
        self.published = [self.key]
        self.issuer_in_discovery = ISSUER
        self.codes: dict[str, dict[str, Any]] = {}
        self.token_requests: list[httpx.Request] = []
        self.jwks_fetches = 0
        # Changes to the next ID token's claims, or a whole other signing key.
        self.claim_overrides: dict[str, Any] = {}
        self.signing_key: RSAKey | None = None

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/.well-known/openid-configuration":
            return httpx.Response(
                200,
                json={
                    "issuer": self.issuer_in_discovery,
                    "authorization_endpoint": f"{ISSUER}/authorize",
                    "token_endpoint": f"{ISSUER}/token",
                    "jwks_uri": f"{ISSUER}/jwks",
                },
            )
        if path == "/jwks":
            self.jwks_fetches += 1
            return httpx.Response(
                200, json={"keys": [k.as_dict(private=False) for k in self.published]}
            )
        if path == "/token":
            return self._token(request)
        return httpx.Response(404)

    def authorize(self, location: str, sub: str = "idp-user-1", **claims: Any) -> dict[str, str]:
        """Play the provider's sign-in page: remember the request, hand back a code."""
        parts = urlsplit(location)
        assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{ISSUER}/authorize"
        query = {k: v[0] for k, v in parse_qs(parts.query).items()}
        assert query["response_type"] == "code"
        assert query["client_id"] == CLIENT_ID
        assert query["redirect_uri"] == REDIRECT_URI
        assert query["code_challenge_method"] == "S256"
        code = secrets.token_urlsafe(16)
        self.codes[code] = {"query": query, "sub": sub, "claims": claims}
        return {"code": code, "state": query["state"]}

    def _token(self, request: httpx.Request) -> httpx.Response:
        self.token_requests.append(request)
        form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
        grant = self.codes.pop(form.get("code", ""), None)
        if grant is None:
            return httpx.Response(400, json={"error": "invalid_grant"})
        query = grant["query"]
        # PKCE: the verifier must hash to the challenge from the sign-in request.
        digest = hashlib.sha256(form.get("code_verifier", "").encode()).digest()
        challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
        if challenge != query["code_challenge"] or form.get("redirect_uri") != REDIRECT_URI:
            return httpx.Response(400, json={"error": "invalid_grant"})
        if not self._client_authenticated(request, form):
            return httpx.Response(401, json={"error": "invalid_client"})
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "sub": grant["sub"],
            "iat": now,
            "exp": now + 300,
            "nonce": query["nonce"],
            "preferred_username": grant["sub"],
            **grant["claims"],
            **self.claim_overrides,
        }
        claims = {k: v for k, v in claims.items() if v is not None}
        key = self.signing_key or self.key
        id_token = jwt.encode({"alg": "RS256", "kid": key.kid}, claims, key)
        return httpx.Response(200, json={"id_token": id_token, "token_type": "Bearer"})

    @staticmethod
    def _client_authenticated(request: httpx.Request, form: dict[str, str]) -> bool:
        if settings.oidc_token_auth_method == "client_secret_post":
            return form.get("client_id") == CLIENT_ID and form.get("client_secret") == CLIENT_SECRET
        expected = base64.b64encode(f"{CLIENT_ID}:{CLIENT_SECRET}".encode()).decode()
        return request.headers.get("authorization") == f"Basic {expected}"


@pytest.fixture
def idp(monkeypatch) -> FakeProvider:
    provider = FakeProvider()
    monkeypatch.setattr(settings, "oidc_issuer", ISSUER)
    monkeypatch.setattr(settings, "oidc_client_id", CLIENT_ID)
    monkeypatch.setattr(settings, "oidc_client_secret", CLIENT_SECRET)
    monkeypatch.setattr(settings, "oidc_redirect_uri", REDIRECT_URI)
    monkeypatch.setattr(settings, "oidc_allow_signup", True)
    monkeypatch.setattr(settings, "oidc_role_claim", "")
    monkeypatch.setattr(settings, "oidc_token_auth_method", "client_secret_basic")
    monkeypatch.setattr(
        oidc,
        "http_client_factory",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(provider.handle)),
    )
    oidc.reset_caches()
    yield provider
    oidc.reset_caches()


def hub_client() -> httpx.AsyncClient:
    """A browser on https, so the Secure cookies are kept and sent."""
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://hub.test")


async def sign_in(
    client: httpx.AsyncClient, idp: FakeProvider, sub: str = "idp-user-1", **claims: Any
) -> httpx.Response:
    """Run the whole flow in one browser and return Hub's answer to the callback."""
    start = await client.get("/api/v1/auth/oidc/login")
    assert start.status_code == 303, start.text
    answer = idp.authorize(start.headers["location"], sub=sub, **claims)
    return await client.get("/api/v1/auth/oidc/callback", params=answer)


def sso_error(response: httpx.Response) -> str | None:
    assert response.status_code == 303
    query = parse_qs(urlsplit(response.headers["location"]).query)
    return query.get("sso_error", [None])[0]


async def _user(username: str) -> User | None:
    async with TestSessionLocal() as db:
        return (
            await db.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()


async def _events(event_type: str) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        query = select(AuditEvent).where(AuditEvent.event_type == event_type)
        return list((await db.execute(query.order_by(AuditEvent.timestamp))).scalars().all())


class TestConfig:
    async def test_off_by_default(self):
        async with hub_client() as client:
            response = await client.get("/api/v1/auth/oidc/config")
        assert response.json()["enabled"] is False
        async with hub_client() as client:
            response = await client.get("/api/v1/auth/oidc/login")
        assert sso_error(response) == "not_enabled"

    async def test_on_with_label(self, idp, monkeypatch):
        monkeypatch.setattr(settings, "oidc_button_label", "Sign in with Acme")
        async with hub_client() as client:
            response = await client.get("/api/v1/auth/oidc/config")
        assert response.json() == {"enabled": True, "label": "Sign in with Acme"}

    def test_startup_check_names_missing_settings(self, monkeypatch):
        monkeypatch.setattr(settings, "oidc_issuer", ISSUER)
        monkeypatch.setattr(settings, "oidc_client_id", CLIENT_ID)
        monkeypatch.setattr(settings, "oidc_client_secret", "")
        monkeypatch.setattr(settings, "oidc_redirect_uri", REDIRECT_URI)
        assert oidc.configuration_problems() == ["OIDC_CLIENT_SECRET is not set"]

    def test_startup_check_refuses_plain_http(self, monkeypatch):
        monkeypatch.setattr(settings, "oidc_issuer", "http://idp.example.test")
        monkeypatch.setattr(settings, "oidc_client_id", CLIENT_ID)
        monkeypatch.setattr(settings, "oidc_client_secret", CLIENT_SECRET)
        monkeypatch.setattr(settings, "oidc_redirect_uri", REDIRECT_URI)
        monkeypatch.setattr(settings, "oidc_allow_insecure_http", False)
        assert oidc.configuration_problems() == ["OIDC_ISSUER must be an https:// URL"]
        monkeypatch.setattr(settings, "oidc_allow_insecure_http", True)
        assert oidc.configuration_problems() == []

    def test_startup_check_stops_hub(self, monkeypatch):
        from app.main import validate_oidc_settings

        monkeypatch.setattr(settings, "oidc_issuer", ISSUER)
        monkeypatch.setattr(settings, "oidc_client_id", "")
        with pytest.raises(SystemExit):
            validate_oidc_settings()


class TestSignIn:
    async def test_new_user_gets_an_account_and_a_session(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            response = await sign_in(client, idp, sub="abc-123", preferred_username="dana")
            assert response.status_code == 303
            assert response.headers["location"] == "/"
            assert client.cookies.get(SESSION_COOKIE)
            # The state cookie is spent.
            assert client.cookies.get(oidc.STATE_COOKIE) is None
            me = await client.get("/api/v1/auth/me")
        assert me.status_code == 200
        assert me.json()["username"] == "dana"
        assert me.json()["role"] == "user"

        user = await _user("dana")
        assert user is not None
        assert user.oidc_subject == f"{ISSUER}|abc-123"
        assert user.password_hash == oidc.NO_PASSWORD

        (registered,) = await _events("auth.registered")
        assert registered.auth_method == "oidc"
        assert registered.details["method"] == "oidc"
        (succeeded,) = await _events("auth.login_succeeded")
        assert succeeded.auth_method == "oidc"
        assert succeeded.actor_identity == "dana"

    async def test_returning_user_is_matched_by_subject_not_name(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            await sign_in(client, idp, sub="abc-123", preferred_username="dana")
        # The provider now reports another username for the same account.
        async with hub_client() as client:
            response = await sign_in(client, idp, sub="abc-123", preferred_username="dana.r")
            assert sso_error(response) is None
            me = await client.get("/api/v1/auth/me")
        assert me.json()["username"] == "dana"
        assert await _user("dana.r") is None

    async def test_uses_pkce_and_basic_client_auth(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            await sign_in(client, idp)
        (request,) = idp.token_requests
        assert request.headers["authorization"].startswith("Basic ")
        assert b"client_secret" not in request.content
        assert b"code_verifier=" in request.content

    async def test_client_secret_post(self, idp, monkeypatch):
        monkeypatch.setattr(settings, "oidc_token_auth_method", "client_secret_post")
        await ensure_owner_exists()
        async with hub_client() as client:
            response = await sign_in(client, idp)
        assert sso_error(response) is None
        assert "authorization" not in idp.token_requests[0].headers

    async def test_admin_sees_the_account_as_sso_linked(self, idp, owner_headers):
        async with hub_client() as client:
            await sign_in(client, idp, sub="s1", preferred_username="erin")
        async with hub_client() as client:
            response = await client.get("/api/v1/users", headers=owner_headers)
        users = {u["username"]: u for u in response.json()["users"]}
        assert users["erin"]["sso_linked"] is True
        assert users["owner"]["sso_linked"] is False


class TestRefusals:
    async def test_state_from_another_browser_is_refused(self, idp):
        await ensure_owner_exists()
        async with hub_client() as attacker:
            start = await attacker.get("/api/v1/auth/oidc/login")
            answer = idp.authorize(start.headers["location"])
        async with hub_client() as victim:
            await victim.get("/api/v1/auth/oidc/login")
            response = await victim.get("/api/v1/auth/oidc/callback", params=answer)
            assert victim.cookies.get(SESSION_COOKIE) is None
        assert sso_error(response) == "state_mismatch"

    async def test_no_state_cookie(self, idp):
        async with hub_client() as client:
            response = await client.get(
                "/api/v1/auth/oidc/callback", params={"code": "x", "state": "y"}
            )
        assert sso_error(response) == "state_missing"

    async def test_tampered_state_cookie(self, idp):
        login = oidc.new_login_state()
        value = oidc.encode_state_cookie(login)
        payload, signature = value.rsplit(".", 1)
        forged = payload + "." + ("0" * len(signature))
        async with hub_client() as client:
            client.cookies.set(oidc.STATE_COOKIE, forged, path=oidc.STATE_COOKIE_PATH)
            response = await client.get(
                "/api/v1/auth/oidc/callback", params={"code": "x", "state": login.state}
            )
        assert sso_error(response) == "state_invalid"

    async def test_expired_state_cookie(self, idp, monkeypatch):
        login = oidc.new_login_state()
        login.created -= oidc.STATE_MAX_AGE_SECONDS + 1
        async with hub_client() as client:
            client.cookies.set(
                oidc.STATE_COOKIE, oidc.encode_state_cookie(login), path=oidc.STATE_COOKIE_PATH
            )
            response = await client.get(
                "/api/v1/auth/oidc/callback", params={"code": "x", "state": login.state}
            )
        assert sso_error(response) == "state_expired"

    async def test_provider_error_is_recorded(self, idp):
        async with hub_client() as client:
            await client.get("/api/v1/auth/oidc/login")
            response = await client.get(
                "/api/v1/auth/oidc/callback", params={"error": "access_denied"}
            )
        assert sso_error(response) == "provider_refused"
        (failed,) = await _events("auth.login_failed")
        assert failed.auth_method == "oidc"
        assert failed.details["reason"] == "provider_refused"

    @pytest.mark.parametrize(
        "claims",
        [
            {"nonce": "not-the-nonce"},
            {"aud": "another-client"},
            {"iss": "https://evil.example.test"},
            {"exp": int(time.time()) - 3600},
            {"azp": "another-client"},
            {"aud": ["another-client", CLIENT_ID]},
            {"nonce": None},
        ],
        ids=["nonce", "audience", "issuer", "expired", "azp", "multi-aud-no-azp", "no-nonce"],
    )
    async def test_bad_id_token_claims(self, idp, claims):
        await ensure_owner_exists()
        idp.claim_overrides = claims
        async with hub_client() as client:
            response = await sign_in(client, idp)
            assert client.cookies.get(SESSION_COOKIE) is None
        assert sso_error(response) == "id_token_invalid"
        assert await _user("idp-user-1") is None

    async def test_token_signed_with_an_unpublished_key(self, idp):
        await ensure_owner_exists()
        idp.signing_key = RSAKey.generate_key(2048, parameters={"kid": "key-1"}, private=True)
        async with hub_client() as client:
            response = await sign_in(client, idp)
        assert sso_error(response) == "id_token_invalid"

    async def test_keys_are_fetched_again_after_rotation(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            assert sso_error(await sign_in(client, idp)) is None
        assert idp.jwks_fetches == 1
        new_key = RSAKey.generate_key(2048, parameters={"kid": "key-2"}, private=True)
        idp.published = [new_key]
        idp.signing_key = new_key
        async with hub_client() as client:
            assert sso_error(await sign_in(client, idp)) is None
        assert idp.jwks_fetches == 2

    async def test_discovery_for_another_issuer_is_refused(self, idp):
        idp.issuer_in_discovery = "https://evil.example.test"
        async with hub_client() as client:
            response = await client.get("/api/v1/auth/oidc/login")
        assert sso_error(response) == "provider_misconfigured"

    async def test_existing_username_is_never_linked(self, idp):
        await ensure_owner_exists()
        await create_user_direct("frank", "admin")
        async with hub_client() as client:
            response = await sign_in(client, idp, sub="x", preferred_username="frank")
            assert client.cookies.get(SESSION_COOKIE) is None
        assert sso_error(response) == "username_taken"
        frank = await _user("frank")
        assert frank is not None and frank.oidc_subject is None

    async def test_signup_can_be_turned_off(self, idp, monkeypatch):
        await ensure_owner_exists()
        monkeypatch.setattr(settings, "oidc_allow_signup", False)
        async with hub_client() as client:
            response = await sign_in(client, idp)
        assert sso_error(response) == "signup_disabled"

    async def test_cannot_claim_a_hub_with_no_owner(self, idp):
        async with hub_client() as client:
            response = await sign_in(client, idp)
        assert sso_error(response) == "setup_required"
        assert await _user("idp-user-1") is None

    async def test_disabled_account_is_refused(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            await sign_in(client, idp, sub="g1", preferred_username="gail")
        async with TestSessionLocal() as db:
            user = (await db.execute(select(User).where(User.username == "gail"))).scalar_one()
            user.disabled_at = user.created_at
            await db.commit()
        async with hub_client() as client:
            response = await sign_in(client, idp, sub="g1")
            assert client.cookies.get(SESSION_COOKIE) is None
        assert sso_error(response) == "account_disabled"


class TestRoles:
    async def test_role_follows_the_claim(self, idp, monkeypatch):
        monkeypatch.setattr(settings, "oidc_role_claim", "groups")
        monkeypatch.setattr(settings, "oidc_admin_values", "hub-admins")
        monkeypatch.setattr(settings, "oidc_auditor_values", "hub-auditors")
        await ensure_owner_exists()
        async with hub_client() as client:
            await sign_in(client, idp, sub="h1", preferred_username="hana", groups=["hub-admins"])
        assert (await _user("hana")).role == "admin"

        async with hub_client() as client:
            await sign_in(client, idp, sub="h1", groups=["hub-auditors"])
        assert (await _user("hana")).role == "auditor"
        (synced,) = await _events("user.updated")
        assert synced.actor_type == "system"
        assert synced.details["role_from"] == "admin"
        assert synced.details["role_to"] == "auditor"

        async with hub_client() as client:
            await sign_in(client, idp, sub="h1", groups=[])
        assert (await _user("hana")).role == "user"

    async def test_owner_role_is_never_changed(self, idp, monkeypatch):
        monkeypatch.setattr(settings, "oidc_role_claim", "groups")
        owner, _ = await ensure_owner_exists()
        async with TestSessionLocal() as db:
            row = (await db.execute(select(User).where(User.id == owner.id))).scalar_one()
            row.oidc_subject = f"{ISSUER}|owner-sub"
            await db.commit()
        async with hub_client() as client:
            assert sso_error(await sign_in(client, idp, sub="owner-sub", groups=[])) is None
        assert (await _user("owner")).role == "owner"

    async def test_role_left_alone_without_a_role_claim(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            await sign_in(client, idp, sub="i1", preferred_username="ivan")
        async with TestSessionLocal() as db:
            user = (await db.execute(select(User).where(User.username == "ivan"))).scalar_one()
            user.role = "auditor"
            await db.commit()
        async with hub_client() as client:
            await sign_in(client, idp, sub="i1", groups=["hub-admins"])
        assert (await _user("ivan")).role == "auditor"


class TestPasswordLogin:
    async def test_sso_account_has_no_password(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            await sign_in(client, idp, sub="j1", preferred_username="joan")
        async with hub_client() as client:
            for guess in ("", "!oidc", "password123"):
                response = await client.post(
                    "/api/v1/auth/login", json={"username": "joan", "password": guess}
                )
                assert response.status_code in (401, 422)
        user = await _user("joan")
        assert user.failed_login_count == 0
        assert user.locked_until is None

    async def test_too_short_a_username_is_refused(self, idp):
        await ensure_owner_exists()
        async with hub_client() as client:
            response = await sign_in(client, idp, sub="k1", preferred_username="jo")
        assert sso_error(response) == "username_missing"
