"""Structural comparison of two workflow files.

Where the text diff shows changed lines of JSON, this names what changed in
workflow terms: tools added, removed or modified (with each changed setting),
connections added or removed, containers changed and edited metadata.

Workflow files come from users and older Studio versions, so every field is
read defensively; entries that cannot be read are counted in ``skipped``
rather than dropped silently.
"""

import json
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

# Settings values larger than this (as JSON) are summarised, not returned.
MAX_VALUE_CHARS = 2000
# Config changes listed per tool before the rest are only counted.
MAX_CONFIG_CHANGES = 200

_META_FIELDS = ("name", "description", "author")
_CONTAINER_FIELDS = ("title", "color", "collapsed", "muted")


class _Response(BaseModel):
    """Every field is always sent, so the API schema marks them all required."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class ToolRef(_Response):
    id: str
    type: str
    comment: str = ""


class FieldChange(_Response):
    """One changed value: a tool setting (dotted path) or a named field."""

    path: str
    change: Literal["added", "removed", "changed"]
    before: Any = None
    after: Any = None


class ToolChange(_Response):
    id: str
    type: str
    comment: str = ""
    changes: list[FieldChange] = Field(default_factory=list)
    config_changes: list[FieldChange] = Field(default_factory=list)
    # Changes past MAX_CONFIG_CHANGES that are not listed.
    more_config_changes: int = 0
    moved: bool = False


class WireRef(_Response):
    from_tool: str
    from_socket: str
    to_tool: str
    to_socket: str


class ContainerRef(_Response):
    id: str
    title: str


class ContainerChange(_Response):
    id: str
    title: str
    changes: list[FieldChange] = Field(default_factory=list)
    tools_added: list[str] = Field(default_factory=list)
    tools_removed: list[str] = Field(default_factory=list)


class DiffSummary(_Response):
    tools_added: int = 0
    tools_removed: int = 0
    tools_modified: int = 0
    tools_moved_only: int = 0
    connections_added: int = 0
    connections_removed: int = 0
    containers_changed: int = 0
    metadata_changed: int = 0


class StructuralDiff(_Response):
    tools_added: list[ToolRef] = Field(default_factory=list)
    tools_removed: list[ToolRef] = Field(default_factory=list)
    tools_modified: list[ToolChange] = Field(default_factory=list)
    connections_added: list[WireRef] = Field(default_factory=list)
    connections_removed: list[WireRef] = Field(default_factory=list)
    containers_added: list[ContainerRef] = Field(default_factory=list)
    containers_removed: list[ContainerRef] = Field(default_factory=list)
    containers_modified: list[ContainerChange] = Field(default_factory=list)
    metadata_changes: list[FieldChange] = Field(default_factory=list)
    # Entries that could not be read (no id, not an object, bad wire).
    skipped: int = 0
    summary: DiffSummary = Field(default_factory=DiffSummary)


class UnreadableWorkflowError(ValueError):
    """A revision's file is not a JSON object."""


def load_document(blob: bytes) -> dict[str, Any]:
    """Parse a stored workflow file, raising UnreadableWorkflowError."""
    try:
        data = json.loads(blob.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise UnreadableWorkflowError(f"Not valid JSON: {e}") from e
    if not isinstance(data, dict):
        raise UnreadableWorkflowError("The file is not a JSON object")
    return data


def _text(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return ""


def _bounded(value: Any) -> Any:
    """The value itself, or a short description when it is very large."""
    try:
        encoded = json.dumps(value, ensure_ascii=False, sort_keys=True)
    except (TypeError, ValueError):
        return repr(value)[:MAX_VALUE_CHARS]
    if len(encoded) <= MAX_VALUE_CHARS:
        return value
    return f"(large value, {len(encoded):,} characters)"


def _by_id(items: object, counter: list[int]) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    if not isinstance(items, list):
        return result
    for item in items:
        item_id = _text(item.get("id")) if isinstance(item, dict) else ""
        if not item_id or item_id in result:
            counter[0] += 1
            continue
        assert isinstance(item, dict)
        result[item_id] = item
    return result


def config_changes(before: Any, after: Any, path: str = "") -> list[FieldChange]:
    """Changed settings between two config values, by dotted path.

    Objects are compared key by key; lists and scalars are compared whole.
    """
    if isinstance(before, dict) and isinstance(after, dict):
        changes: list[FieldChange] = []
        for key in sorted(set(before) | set(after), key=str):
            child = f"{path}.{key}" if path else str(key)
            if key not in before:
                changes.append(FieldChange(path=child, change="added", after=_bounded(after[key])))
            elif key not in after:
                changes.append(
                    FieldChange(path=child, change="removed", before=_bounded(before[key]))
                )
            else:
                changes.extend(config_changes(before[key], after[key], child))
        return changes
    if before == after:
        return []
    return [
        FieldChange(
            path=path or "(config)",
            change="changed",
            before=_bounded(before),
            after=_bounded(after),
        )
    ]


def _field(name: str, before: Any, after: Any) -> FieldChange | None:
    if before == after:
        return None
    if before in (None, "") and after not in (None, ""):
        return FieldChange(path=name, change="added", after=_bounded(after))
    if after in (None, "") and before not in (None, ""):
        return FieldChange(path=name, change="removed", before=_bounded(before))
    return FieldChange(path=name, change="changed", before=_bounded(before), after=_bounded(after))


def _tool_ref(tool: dict[str, Any], tool_id: str) -> ToolRef:
    return ToolRef(
        id=tool_id,
        type=_text(tool.get("type")) or "Tool",
        comment=_text(tool.get("comment")),
    )


def _wires(items: object, counter: list[int]) -> set[tuple[str, str, str, str]]:
    result: set[tuple[str, str, str, str]] = set()
    if not isinstance(items, list):
        return result
    for wire in items:
        source = wire.get("from") if isinstance(wire, dict) else None
        target = wire.get("to") if isinstance(wire, dict) else None
        if not isinstance(source, dict) or not isinstance(target, dict):
            counter[0] += 1
            continue
        key = (
            _text(source.get("tool")),
            _text(source.get("socket")),
            _text(target.get("tool")),
            _text(target.get("socket")),
        )
        if not key[0] or not key[2]:
            counter[0] += 1
            continue
        result.add(key)
    return result


def _tool_ids(value: object) -> set[str]:
    if not isinstance(value, list):
        return set()
    return {_text(t) for t in value if _text(t)}


def _wire_ref(key: tuple[str, str, str, str]) -> WireRef:
    return WireRef(from_tool=key[0], from_socket=key[1], to_tool=key[2], to_socket=key[3])


def structural_diff(old: dict[str, Any], new: dict[str, Any]) -> StructuralDiff:
    """What changed from ``old`` to ``new``, in workflow terms."""
    skipped = [0]
    diff = StructuralDiff()

    old_tools = _by_id(old.get("tools"), skipped)
    new_tools = _by_id(new.get("tools"), skipped)
    for tool_id in sorted(new_tools.keys() - old_tools.keys()):
        diff.tools_added.append(_tool_ref(new_tools[tool_id], tool_id))
    for tool_id in sorted(old_tools.keys() - new_tools.keys()):
        diff.tools_removed.append(_tool_ref(old_tools[tool_id], tool_id))

    moved_only = 0
    for tool_id in sorted(old_tools.keys() & new_tools.keys()):
        before, after = old_tools[tool_id], new_tools[tool_id]
        field_changes = [
            change
            for change in (
                _field("type", before.get("type"), after.get("type")),
                _field("engine", before.get("engine"), after.get("engine")),
                _field("comment", before.get("comment"), after.get("comment")),
                _field("sockets", before.get("sockets"), after.get("sockets")),
            )
            if change is not None
        ]
        settings = config_changes(before.get("config") or {}, after.get("config") or {})
        moved = (before.get("x"), before.get("y")) != (after.get("x"), after.get("y"))
        if not field_changes and not settings and not moved:
            continue
        if not field_changes and not settings:
            moved_only += 1
        ref = _tool_ref(after, tool_id)
        diff.tools_modified.append(
            ToolChange(
                id=tool_id,
                type=ref.type,
                comment=ref.comment,
                changes=field_changes,
                config_changes=settings[:MAX_CONFIG_CHANGES],
                more_config_changes=max(0, len(settings) - MAX_CONFIG_CHANGES),
                moved=moved,
            )
        )

    old_wires = _wires(old.get("wires"), skipped)
    new_wires = _wires(new.get("wires"), skipped)
    diff.connections_added = [_wire_ref(w) for w in sorted(new_wires - old_wires)]
    diff.connections_removed = [_wire_ref(w) for w in sorted(old_wires - new_wires)]

    old_meta = old.get("meta") if isinstance(old.get("meta"), dict) else {}
    new_meta = new.get("meta") if isinstance(new.get("meta"), dict) else {}
    assert isinstance(old_meta, dict) and isinstance(new_meta, dict)
    for name in _META_FIELDS:
        change = _field(name, old_meta.get(name), new_meta.get(name))
        if change is not None:
            diff.metadata_changes.append(change)

    old_boxes = _by_id(old_meta.get("containers"), skipped)
    new_boxes = _by_id(new_meta.get("containers"), skipped)
    for box_id in sorted(new_boxes.keys() - old_boxes.keys()):
        diff.containers_added.append(
            ContainerRef(id=box_id, title=_text(new_boxes[box_id].get("title")))
        )
    for box_id in sorted(old_boxes.keys() - new_boxes.keys()):
        diff.containers_removed.append(
            ContainerRef(id=box_id, title=_text(old_boxes[box_id].get("title")))
        )
    for box_id in sorted(old_boxes.keys() & new_boxes.keys()):
        before_box, after_box = old_boxes[box_id], new_boxes[box_id]
        box_changes = [
            change
            for change in (
                _field(name, before_box.get(name), after_box.get(name))
                for name in _CONTAINER_FIELDS
            )
            if change is not None
        ]
        before_ids = _tool_ids(before_box.get("toolIds"))
        after_ids = _tool_ids(after_box.get("toolIds"))
        if box_changes or before_ids != after_ids:
            diff.containers_modified.append(
                ContainerChange(
                    id=box_id,
                    title=_text(after_box.get("title")),
                    changes=box_changes,
                    tools_added=sorted(after_ids - before_ids),
                    tools_removed=sorted(before_ids - after_ids),
                )
            )

    diff.skipped = skipped[0]
    diff.summary = DiffSummary(
        tools_added=len(diff.tools_added),
        tools_removed=len(diff.tools_removed),
        tools_modified=len(diff.tools_modified) - moved_only,
        tools_moved_only=moved_only,
        connections_added=len(diff.connections_added),
        connections_removed=len(diff.connections_removed),
        containers_changed=len(diff.containers_added)
        + len(diff.containers_removed)
        + len(diff.containers_modified),
        metadata_changed=len(diff.metadata_changes),
    )
    return diff
