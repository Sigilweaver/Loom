"""The Hub's compose files give every storage path a mounted volume.

The production Hub container runs with a read-only root filesystem, so a
storage path that is relative, or that no volume covers, fails at the first
write. This caught ``ARTIFACT_STORAGE_PATH`` falling back to ``./artifacts``.
"""

from pathlib import Path, PurePosixPath

import pytest

yaml = pytest.importorskip("yaml")

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_FILES = [
    REPO_ROOT / "docker" / "docker-compose.yml",
    REPO_ROOT / "hub" / "docker-compose.yml",
]
STORAGE_VARIABLES = ("WORKFLOW_STORAGE_PATH", "ARTIFACT_STORAGE_PATH")


def _hub_service(compose_file: Path) -> dict:
    return yaml.safe_load(compose_file.read_text())["services"]["hub"]


def _mount_targets(service: dict) -> list[PurePosixPath]:
    targets = []
    for volume in service.get("volumes", []):
        if isinstance(volume, dict):
            targets.append(PurePosixPath(volume["target"]))
        else:
            targets.append(PurePosixPath(volume.split(":")[1]))
    return targets


@pytest.mark.parametrize("compose_file", COMPOSE_FILES, ids=lambda p: str(p.relative_to(REPO_ROOT)))
@pytest.mark.parametrize("variable", STORAGE_VARIABLES)
def test_storage_path_is_on_a_volume(compose_file: Path, variable: str) -> None:
    service = _hub_service(compose_file)
    value = service["environment"].get(variable)
    assert value, f"{variable} is not set for the hub service in {compose_file.name}"

    path = PurePosixPath(value)
    assert path.is_absolute(), f"{variable}={value} is relative"
    mounts = _mount_targets(service)
    assert any(path == m or m in path.parents for m in mounts), (
        f"{variable}={value} is not on a mounted volume ({[str(m) for m in mounts]})"
    )


@pytest.mark.parametrize("compose_file", COMPOSE_FILES, ids=lambda p: str(p.relative_to(REPO_ROOT)))
def test_named_volumes_are_declared(compose_file: Path) -> None:
    compose = yaml.safe_load(compose_file.read_text())
    declared = set(compose.get("volumes") or {})
    for volume in compose["services"]["hub"].get("volumes", []):
        source = volume["source"] if isinstance(volume, dict) else volume.split(":")[0]
        if not source.startswith((".", "/", "$")):
            assert source in declared, f"volume {source} is used but not declared"
