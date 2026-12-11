"""Hub's startup check on required secrets."""

import pytest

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
        monkeypatch.setattr(settings, name, getattr(settings, name) or "set")
        monkeypatch.setenv(name.upper(), getattr(settings, name))
    monkeypatch.setattr(settings, "allow_insecure_defaults", False)
    monkeypatch.setattr(settings, "secret_key", "")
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
