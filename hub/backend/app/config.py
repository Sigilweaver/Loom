"""Configuration management for Hub backend"""

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables"""

    model_config = SettingsConfigDict(env_file=".env", case_sensitive=False)

    # Server
    host: str = "0.0.0.0"
    port: int = 25802
    reload: bool = False
    log_level: str = "info"
    log_format: str = "text"  # "text" or "json"
    environment: str = "development"  # "development" or "production"

    # Static files - serve frontend from this directory (empty = disabled)
    static_files_path: str = ""

    # CORS - Allow Hub frontend (25803) and Studio (25810)
    cors_origins: list[str] = ["http://localhost:25803", "http://localhost:25810"]

    # Database
    database_url: str = "postgresql+asyncpg://sigilweaver_loom:sigilweaver_loom@localhost:25801/sigilweaver_loom_hub"

    # Authentication - Session
    # MUST be set via env (32+ random bytes). No default - Hub refuses to boot if empty.
    # Generate: python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
    session_secret: str = ""
    session_lifetime_hours: int = 24
    # Mark the web app's session cookies Secure (sent over HTTPS only).
    # Browsers treat http://localhost as secure, so this stays on in
    # development. Turn it off only for a Hub served over plain HTTP on
    # another host, which also exposes sessions and passwords on the network.
    session_cookie_secure: bool = True

    # First-run setup token. While Hub has no users, creating the first
    # account (the Owner) needs this token, so whoever reaches a new Hub first
    # cannot claim it. Empty: Hub derives one from SESSION_SECRET and logs it
    # at startup. It is not needed once the Owner exists.
    setup_token: str = ""

    # Unused. Kept only so an older .env that still sets SECRET_KEY,
    # ALGORITHM or ACCESS_TOKEN_EXPIRE_MINUTES loads (unknown .env keys are
    # refused). Hub does not require or read them.
    secret_key: str = ""
    algorithm: str = "HS256"
    access_token_expire_minutes: int = 60 * 24  # 24 hours

    # Server polling
    server_poll_interval_seconds: int = 30
    server_timeout_seconds: int = 10

    # Health-poller failure handling.
    # Number of consecutive failed health checks before a server is marked
    # offline. Transient blips below this threshold leave status untouched.
    server_offline_threshold: int = 3
    # Exponential-backoff cap (seconds) between retry attempts for a
    # failing server. Backoff doubles per failure starting at 1s.
    server_backoff_max_seconds: int = 60

    # Periodic background cleanup.
    # Interval between session-cleanup passes, in seconds.
    session_cleanup_interval_seconds: int = 3600
    # Max number of expired session rows removed per pass. Keeps the
    # delete transaction short on large/long-lived deployments.
    session_cleanup_batch_size: int = 1000

    # Durable execution dispatch (docs/developer/architecture/hub-execution.md).
    # A claimed execution whose heartbeat is older than this many seconds has
    # lost its lease: a queued one is claimed again, a running one is marked
    # failed (the Hub that ran it is assumed to have stopped).
    execution_stale_seconds: int = Field(default=120, ge=30)
    # Executions one Hub process runs at the same time.
    execution_max_concurrent: int = Field(default=32, ge=1)
    # Claims of one execution before it is marked failed instead of claimed
    # again. Only claims lost before the request reaches the Server count.
    execution_max_attempts: int = Field(default=3, ge=1)
    # On shutdown, how long running executions may finish before they are
    # marked interrupted.
    execution_shutdown_grace_seconds: float = Field(default=5.0, ge=0)

    # Workflow storage
    workflow_storage_path: str = "./workflows"

    # Execution artifact storage (content-addressed output blobs)
    artifact_storage_path: str = "./artifacts"

    # Server Token (Capability) Settings
    # jwt_private_key and jwt_issuer are unused (Server tokens are random
    # strings looked up in the token store); kept so older .env files load.
    jwt_private_key: str = ""
    jwt_issuer: str = "sigilweaver-loom-hub"
    # Server token lifetime in seconds (default 5 minutes)
    server_token_ttl_seconds: int = 300

    # Backend for server-token storage.
    #   "memory":   In-process dict. Tokens lost on restart, cannot be shared
    #               across Hub replicas. Default to preserve dev workflow.
    #   "postgres": Tokens persisted to server_tokens table with atomic
    #               claim semantics. Required when running multiple Hub
    #               instances behind a load balancer.
    token_store_backend: str = "memory"

    # Connection Storage
    # Fernet encryption key for credentials
    # Generate with: from cryptography.fernet import Fernet
    #                print(Fernet.generate_key().decode())
    connection_encryption_key: str = ""

    # Failure notification webhooks (off until an admin or schedule owner
    # turns one on). Webhook targets must be public addresses; to deliver to
    # a service on your own network, list its origin here, for example
    # ["http://alerts.internal:8080"]. Set as a JSON list in the environment.
    webhook_allowed_private_hosts: list[str] = []
    # Seconds to wait for a webhook target to answer, per attempt.
    webhook_timeout_seconds: float = Field(default=10.0, gt=0, le=60)

    # Server Registration
    # Shared secret that servers must provide to register with Hub.
    # MUST be set via env. No default - Hub refuses to boot if empty.
    server_registration_secret: str = ""

    # Dev-only override: auto-generate ephemeral values for the secrets above
    # at startup instead of refusing to boot. Logs the generated values once.
    # NEVER enable this in production: tokens/sessions will not survive restart.
    allow_insecure_defaults: bool = False

    # Rate limiting. Per-route limits return 429 with a Retry-After header.
    # On by default so a Hub exposed to a network limits password guessing;
    # the test suite turns it off (tests/conftest.py). Limits are counted in
    # memory per Hub process. Behind a reverse proxy, set uvicorn's
    # FORWARDED_ALLOW_IPS to the proxy's address so clients are told apart
    # by their own address rather than all sharing the proxy's.
    rate_limit_enabled: bool = True
    rate_limit_login: str = "10/15 minutes"
    rate_limit_register: str = "5/hour"
    rate_limit_server_registration: str = "20/hour"
    rate_limit_capability_token: str = "60/minute"
    rate_limit_internal_authorize: str = "600/minute"

    # Account lockout. After this many wrong passwords in a row, the account
    # cannot sign in for login_lockout_minutes, even with the right password.
    # Rate limiting counts per address; this counts per account, so it also
    # slows guessing spread across many addresses. 0 turns lockout off.
    login_lockout_threshold: int = 10
    login_lockout_minutes: int = 15

    # Single sign-on with an OpenID Connect provider (Keycloak, Authentik,
    # Entra ID, Google and others). Off while OIDC_ISSUER is empty. Hub uses
    # the authorization code flow with PKCE as a confidential client.
    oidc_issuer: str = ""
    oidc_client_id: str = ""
    oidc_client_secret: str = ""
    # Hub's callback as the provider sees it, for example
    # https://hub.example.com/api/v1/auth/oidc/callback
    oidc_redirect_uri: str = ""
    oidc_scopes: str = "openid profile email"
    # How Hub sends the client secret to the token endpoint.
    oidc_token_auth_method: str = "client_secret_basic"  # or client_secret_post
    # The claim used as the username of an account Hub creates.
    oidc_username_claim: str = "preferred_username"
    # Create an account (role User) the first time someone signs in.
    oidc_allow_signup: bool = True
    # Optional role mapping. When OIDC_ROLE_CLAIM is set (for example
    # "groups"), every sign-in sets the role from that claim: a value listed
    # in OIDC_ADMIN_VALUES makes an Admin, one in OIDC_AUDITOR_VALUES an
    # Auditor, anything else a User. The Owner's role never changes.
    oidc_role_claim: str = ""
    oidc_admin_values: str = ""
    oidc_auditor_values: str = ""
    # Text of the button on the sign-in page.
    oidc_button_label: str = "Sign in with SSO"
    # Allow http:// provider URLs. For a provider on localhost in
    # development only: tokens and codes then cross the network in clear.
    oidc_allow_insecure_http: bool = False


settings = Settings()
