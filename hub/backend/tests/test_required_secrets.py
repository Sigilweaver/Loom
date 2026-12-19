"""Hub's startup check on required secrets."""

import secrets

import pytest
from cryptography.fernet import Fernet

from app import main
from app.config import settings

PLACEHOLDER = "CHANGE_ME_IN_PRODUCTION"
REQUIRED = ("session_secret", "connection_encryption_key", "server_registration_secret")


@pytest.fixture
def secrets_env(monkeypatch):
    """Give every required secret a real value, restored after the test.

    The check writes generated values into os.environ, so each variable is
    registered with monkeypatch first and put back afterwards.
    """
    for name in REQUIRED:
        default = Fernet.generate_key().decode() if name == "connection_encryption_key" else "set"
        monkeypatch.setattr(settings, name, getattr(settings, name) or default)
        monkeypatch.setenv(name.upper(), getattr(settings, name))
    monkeypatch.setattr(settings, "allow_insecure_defaults", False)
    monkeypatch.setattr(settings, "secret_key", "")
    monkeypatch.setattr(settings, "setup_token", "")
    return monkeypatch


def test_all_required_secrets_set_starts(secrets_env):
    main.validate_required_secrets()


def test_secret_key_is_no_longer_required(secrets_env):
    secrets_env.setattr(settings, "secret_key", "")
    main.validate_required_secrets()


@pytest.mark.parametrize("name", REQUIRED)
@pytest.mark.parametrize("value", ["", PLACEHOLDER])
def test_empty_or_placeholder_secret_refuses_to_start(secrets_env, name, value):
    secrets_env.setattr(settings, name, value)
    with pytest.raises(SystemExit) as exc:
        main.validate_required_secrets()
    message = str(exc.value)
    assert name.upper() in message
    assert PLACEHOLDER in message
    assert "SECRET_KEY" not in message.replace(name.upper(), "")


def test_insecure_defaults_replace_the_placeholder(secrets_env):
    secrets_env.setattr(settings, "allow_insecure_defaults", True)
    secrets_env.setattr(settings, "session_secret", PLACEHOLDER)
    main.validate_required_secrets()
    assert settings.session_secret not in ("", PLACEHOLDER)
    assert len(settings.session_secret) >= 32


def test_missing_secret_message_gives_the_matching_recipe(secrets_env):
    secrets_env.setattr(settings, "connection_encryption_key", "")
    with pytest.raises(SystemExit) as exc:
        main.validate_required_secrets()
    message = str(exc.value)
    assert "Fernet.generate_key()" in message
    assert "token_urlsafe" not in message
    assert "init-secrets.sh" in message


# A hex string (the openssl rand -hex 32 recipe used for the other secrets)
# decodes to the wrong length, so stored connections could never be encrypted.
@pytest.mark.parametrize(
    "bad_key", [secrets.token_hex(32), secrets.token_urlsafe(16), "not-a-key"]
)
def test_invalid_encryption_key_refuses_to_start(secrets_env, bad_key):
    secrets_env.setattr(settings, "connection_encryption_key", bad_key)
    with pytest.raises(SystemExit) as exc:
        main.validate_required_secrets()
    message = str(exc.value)
    assert "CONNECTION_ENCRYPTION_KEY is not a valid Fernet key" in message
    assert "Fernet.generate_key()" in message
    assert bad_key not in message


def test_insecure_defaults_do_not_replace_an_invalid_encryption_key(secrets_env):
    secrets_env.setattr(settings, "allow_insecure_defaults", True)
    secrets_env.setattr(settings, "connection_encryption_key", "not-a-key")
    with pytest.raises(SystemExit):
        main.validate_required_secrets()
    assert settings.connection_encryption_key == "not-a-key"


def test_missing_and_invalid_problems_are_reported_together(secrets_env):
    secrets_env.setattr(settings, "session_secret", "")
    secrets_env.setattr(settings, "connection_encryption_key", "not-a-key")
    with pytest.raises(SystemExit) as exc:
        main.validate_required_secrets()
    message = str(exc.value)
    assert "SESSION_SECRET" in message
    assert "not a valid Fernet key" in message


def test_a_short_setup_token_refuses_to_start(secrets_env):
    secrets_env.setattr(settings, "setup_token", "letmein")
    with pytest.raises(SystemExit) as exc:
        main.validate_required_secrets()
    message = str(exc.value)
    assert "SETUP_TOKEN" in message
    assert "at least 16" in message
    assert "letmein" not in message


def test_a_long_enough_setup_token_starts(secrets_env):
    secrets_env.setattr(settings, "setup_token", "x" * 16)
    main.validate_required_secrets()


def test_older_env_file_with_unused_keys_still_loads(tmp_path):
    from app.config import Settings

    env_file = tmp_path / ".env"
    env_file.write_text(
        "SECRET_KEY=old-value\n"
        "ALGORITHM=HS256\n"
        "ACCESS_TOKEN_EXPIRE_MINUTES=1440\n"
        "JWT_PRIVATE_KEY=\n"
        "JWT_ISSUER=sigilweaver-loom-hub\n"
    )
    Settings(_env_file=env_file)
