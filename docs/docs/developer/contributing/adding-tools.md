---
sidebar_position: 2
---

# Adding Tools

Adding a new tool is the most common contribution to Sigilweaver Loom. This guide walks through the complete process: Server (where the transformation happens) and Studio (where the UI lives).

## Overview

A tool requires changes in two places, plus its documentation:

| Location | What | Why |
|----------|------|-----|
| Server | `BaseTool` implementation | Actual data transformation |
| Studio | Tool definition + config panel | UI and user configuration |
| Docs | Tool reference page | User documentation |

The `type` string must match exactly between them. If Server has `@register_tool("MyTool")`, Studio needs `type: 'MyTool'`.

Several tests check that the two sides agree (the tool contract snapshot, the Studio schema drift tests and the code export parity tests), so a tool that is only half added fails the test suite. The [file checklist](#file-checklist) at the end lists every file a new tool touches.

## Step 1: Server Implementation

Create a new file in `server/app/domain/tools/implementations/`:

```python
# server/app/domain/tools/implementations/my_tool.py

from typing import Any
import polars as pl

from pydantic import BaseModel, ConfigDict

from app.domain.tools.base import BaseTool
from app.domain.tools.registry import register_tool
from app.domain.models.common import DataSchema


class MyToolConfig(BaseModel):
    """Typed config. Defaults must match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    min_age: int = 0


@register_tool("MyTool")
class MyTool(BaseTool):
    """Brief description of what this tool does."""
    
    # engine defaults to "core/polars" from BaseTool.
    # Override for non-Polars tools: engine = "contrib/dbt"

    @classmethod
    def config_model(cls) -> type[MyToolConfig]:
        return MyToolConfig

    async def execute(
        self,
        config: dict[str, Any],
        inputs: dict[str, pl.LazyFrame]
    ) -> dict[str, pl.LazyFrame]:
        """Execute the transformation."""
        lf = inputs["input"]  # Input from socket "input"
        
        # Your transformation logic (keep it lazy!)
        min_age = config.get("min_age", 0)
        result = lf.filter(pl.col("age") > min_age)
        
        return {"output": result}  # Output to socket "output"

    async def get_output_schema(
        self,
        config: dict[str, Any],
        input_schemas: dict[str, DataSchema]
    ) -> dict[str, DataSchema]:
        """Return output schema without execution."""
        # For filters, schema passes through unchanged
        return {"output": input_schemas["input"]}
    
    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate configuration. Return error messages."""
        errors = []
        if config.get("min_age", 0) < 0:
            errors.append("min_age cannot be negative")
        return errors
```

### Config Validation and Unknown Keys

Before a run starts, the executor calls `validate_config()` on every tool that
will execute. Any error fails the run with a per-tool message, before data is
read. The default implementation parses the config through the model returned
by `config_model()`, so declaring a Pydantic model is usually enough.

A top-level config key the engine does not read has one defined outcome per
tool:

| Case | Outcome |
| --- | --- |
| Config model sets `extra="forbid"` (Sort) | Validation error; the run fails |
| Key starts with `_` (`_emit`) | Studio editor metadata; ignored |
| Key listed in the tool's `editor_state_keys` (Filter `conditionGroup`, Summarize `actions`) | Studio editor state; ignored |
| Tool sets `forwards_extra_config = True` (Input, Output) | Passed to the reader or writer as a format option |
| Anything else | The run continues and reports `"<tool_id> (<type>): unknown config key '<key>' is ignored"` in the response's `config_warnings` list and the server log |

If Studio stores editor state in your tool's config, list those keys in
`editor_state_keys` so they are not reported.

Every tool should declare a config model. The model is published at
`GET /api/workflow/tool/{type}/schema`, and the Studio contract snapshot (see
[Write Tests](#step-3-write-tests)) is built from it.

Studio only saves config keys whose value differs from the default (the `_emit`
map), so a key the user never changed is missing from the saved workflow. The
Server's defaults, in the config model and wherever `execute()` reads
`config.get(key, default)`, must therefore match Studio's `defaultConfig`.

### Register the Tool

Add an import to `server/app/domain/tools/implementations/__init__.py`:

```python
from app.domain.tools.implementations.my_tool import MyTool
```

And add it to the `__all__` list in the same file. Import it in `server/app/domain/tools/register.py` as well and add it to that file's `__all__`. The import triggers the `@register_tool` decorator, adding it to the registry.

### Code Generation and Safety

- **Code export.** Override `to_python_code()` so exported workflows contain real code instead of a `# TODO` comment. Tools that can do it put the Polars logic in an operation class in `server/app/domain/tools/expr_builder.py` with `execute()` and `to_code()`, and call it from both `execute()` and `to_python_code()`, so the engine and the export cannot drift.
- **Output size.** A tool that can multiply rows or columns (Pivot, cross Join, Unpivot, Split Text in rows mode) checks the output size first with a function in `server/app/domain/execution/safety.py`, backed by a `safety_max_*` setting in `server/app/config.py`. Document a new setting in `docs/docs/admin/server-configuration.md` and `server/README.md`.

### Key Server Rules

1. **Keep it lazy.** Never call `.collect()` in tools. The executor handles materialization.

2. **Socket IDs are strings.** Match them exactly with the Studio definition.

3. **Schema propagation matters.** `get_output_schema()` enables column dropdowns in the UI without running the whole pipeline.

4. **Validate config.** Return helpful error messages for invalid configurations.

## Step 2: Studio Definition

Add the tool to `studio/src/data/tools.ts`. Add its icon to the `lucide-react` mock list in `studio/src/test-setup.ts` too, or every test that imports the tool list fails:

```typescript
import { Wrench } from 'lucide-react';

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  // ... existing tools
  {
    type: 'MyTool',           // Must match @register_tool("MyTool")
    name: 'My Tool',          // Display name in UI
    icon: Wrench,             // Lucide icon component
    category: 'compute',      // connect | compute | reshape | combine
    defaultConfig: {
      min_age: 0,
    },
    sockets: [
      { id: 'input', direction: 'input' },
      { id: 'output', direction: 'output' },
    ],
    docsUrl: `${DOCS_BASE_URL}/tools/preparation/my-tool`,
  },
];
```

The palette categories are `connect`, `compute`, `reshape` and `combine`. Config panel folders and documentation folders still use the older names: `prepare/` (docs `preparation/`) holds Compute tools, `aggregate/` holds Reshape tools, `join/` holds Combine tools and `inout/` (docs `input-output/`) holds Connect tools.

### Create a Config Panel

If your tool needs custom configuration UI, create a config panel in the appropriate category directory:

```typescript
// studio/src/components/config/prepare/MyToolConfiguration.tsx

import { useToolConfiguration } from '@hooks/useToolConfiguration';
import { CommonSockets } from '@domain/workflow/constants/socketIds';

interface Props {
  toolId: string;
  config: Record<string, any>;
  onChange: (config: Record<string, any>) => void;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function MyToolConfiguration({ toolId, config, onChange, tools, wires, workflowMeta }: Props) {
  const { columns, loading, hasInput, updateField } = useToolConfiguration({
    toolId,
    socketId: CommonSockets.INPUT,
    tools,
    wires,
    workflowMeta,
    config,
    onChange,
  });

  return (
    <div className="space-y-4">
      <label className="block">
        <span className="text-sm font-medium">Minimum Age</span>
        <input
          type="number"
          value={config.min_age ?? 0}
          onChange={(e) => updateField('min_age', Number(e.target.value))}
          className="mt-1 block w-full rounded border px-3 py-2"
          disabled={!hasInput || loading}
        />
      </label>
    </div>
  );
}
```

Then register it in `studio/src/data/toolConfigComponents.tsx`:

```typescript
import { MyToolConfiguration } from '@components/config/prepare/MyToolConfiguration';

// Add to the TOOL_CONFIG_REGISTRY:
export const TOOL_CONFIG_REGISTRY: Record<string, ToolConfigEntry> = {
  // ... existing entries
  MyTool: { component: MyToolConfiguration, needsWorkflowContext: true },
};
```

Set `needsWorkflowContext: false` for panels that take only `config` and `onChange` (they cannot read upstream columns).

Build the panel from the primitives in `studio/src/components/primitives` (`ConfigSelect`, `ConfigText`, `ConfigNumber`, `ConfigBoolean` and others). Each calls `onChange(value, emitPatch)`; merge `emitPatch` into the config's `_emit` map so the changed key is saved.

### Register Everywhere Else in Studio

| File | What to add |
|------|-------------|
| `studio/src/data/toolConfigSchemas.ts` | A `ToolConfigSchema` for the AI assistant and add it to `SCHEMAS`. Keys and enum values must exist in the Server config model. |
| `studio/src/ai/prompts/toolReference.ts` | An entry in `TOOL_CONFIG_EXAMPLES` so the assistant's system prompt shows an example config |
| `studio/src/domain/workflow/services/workflowValidation.ts` | A `CONFIG_RULES` entry for required settings (shown by Validate) |
| `studio/src/domain/workflow/constants/toolTypes.ts` | The tool's type in `TOOL_TYPES`; `tools.ts` only accepts types listed there |
| `studio/src/domain/workflow/services/toolSummary.ts` | A summariser in `TOOL_SUMMARIZERS` for the one-line settings summary shown under the tool on the canvas. A type without one does not compile. |

### Simple Tools

Every tool type needs an entry in `TOOL_CONFIG_REGISTRY`, but a simple tool's panel can be small: Union's is a single `ConfigSelect`.

## Step 3: Write Tests

### Server Tests

Create `server/tests/test_my_tool.py`:

```python
import pytest
import polars as pl

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.implementations.my_tool import MyTool


@pytest.fixture
def sample_df():
    return pl.LazyFrame({
        "name": ["Alice", "Bob", "Charlie"],
        "age": [25, 35, 45]
    })


@pytest.mark.asyncio
async def test_my_tool_filters_correctly(sample_df):
    tool = MyTool()
    config = {"min_age": 30}
    result = await tool.execute(config, {"input": sample_df})
    
    df = result["output"].collect()
    assert len(df) == 2
    assert set(df["name"].to_list()) == {"Bob", "Charlie"}


@pytest.mark.asyncio
async def test_my_tool_schema_passthrough(sample_df):
    tool = MyTool()
    input_schema = DataSchema(columns=[
        ColumnSchema(name="name", dtype=PolarsDataType.STRING, nullable=True),
        ColumnSchema(name="age", dtype=PolarsDataType.INT64, nullable=False),
    ])
    
    result = await tool.get_output_schema(
        {"min_age": 30},
        {"input": input_schema}
    )
    
    assert result["output"] == input_schema


@pytest.mark.asyncio
async def test_my_tool_validates_config():
    tool = MyTool()
    errors = await tool.validate_config({"min_age": -5})
    assert len(errors) == 1
    assert "negative" in errors[0]
```

Also add the tool to the existing cross-tool tests:

- `tests/test_tool_config_schema.py`: the tool and its main config key in `test_tool_schema_exposes_key_property`
- `tests/test_tool_config_validation.py`: Studio's `defaultConfig` in `test_studio_default_configs_report_nothing`
- `tests/test_code_export_parity.py`: the tool's sockets in `_SOCKETS` and a test that runs it through the engine and the exported script

Then regenerate the Server contract snapshot that Studio's AI drift tests read:

```bash
cd server && UPDATE_TOOL_CONTRACT=1 uv run pytest tests/test_ai_tool_contract.py
```

This rewrites `studio/src/ai/__fixtures__/serverToolContract.json`. Commit it with the tool.

### Studio Tests

Create `studio/src/components/config/prepare/__tests__/MyToolConfiguration.test.tsx`:

```typescript
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { MyToolConfiguration } from '../MyToolConfiguration';

describe('MyToolConfiguration', () => {
  const defaultProps = {
    toolId: 'test-1',
    config: { min_age: 10 },
    onChange: vi.fn(),
    tools: [],
    wires: [],
    workflowMeta: { name: 'Test', defaultEngine: 'core/polars' },
  };

  it('renders current value', () => {
    render(<MyToolConfiguration {...defaultProps} />);
    expect(screen.getByRole('spinbutton')).toHaveValue(10);
  });

  it('calls onChange when value changes', () => {
    const onChange = vi.fn();
    render(<MyToolConfiguration {...defaultProps} onChange={onChange} />);
    
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '25' } });
    expect(onChange).toHaveBeenCalled();
  });
});
```

## Step 4: Verify Everything Works

```bash
# Server tests
cd server && uv run pytest tests/test_my_tool.py -v

# Studio tests
cd studio && bun run test MyToolConfig

# Full test suite
./scripts/test.py

# Manual testing
./scripts/dev.py
# Then drag your tool onto the canvas and verify it works
```

## Common Patterns

### Multiple Inputs

For tools like Join that take multiple inputs:

```python
# Backend
sockets = [
    { id: 'left', direction: 'input' },
    { id: 'right', direction: 'input' },
    { id: 'output', direction: 'output' },
]

async def execute(self, config, inputs):
    left_lf = inputs["left"]
    right_lf = inputs["right"]
    # Join logic...
```

### Multiple Outputs

For tools like Filter that split data:

```python
# Backend
sockets = [
    { id: 'input', direction: 'input' },
    { id: 'output-true', direction: 'output', type: 'T' },
    { id: 'output-false', direction: 'output', type: 'F' },
]

async def execute(self, config, inputs):
    lf = inputs["input"]
    true_result = lf.filter(condition)
    false_result = lf.filter(~condition)
    return {
        "output-true": true_result,
        "output-false": false_result,
    }
```

### Schema Changes

For tools that add or remove columns:

```python
async def get_output_schema(self, config, input_schemas):
    schema = input_schemas["input"]
    # Add a new column
    new_columns = schema.columns + [
        ColumnSchema(name="new_col", dtype=PolarsDataType.FLOAT64, nullable=True)
    ]
    return {"output": DataSchema(columns=new_columns)}
```

## Checklist

Before submitting a PR for a new tool:

- [ ] Backend implementation with `@register_tool` and a config model
- [ ] Registered in `implementations/__init__.py` and `register.py`
- [ ] `to_python_code()`, and a safety check if the tool can multiply rows or columns
- [ ] Frontend definition in `tools.ts`, icon in the `test-setup.ts` mock
- [ ] Config panel and its `toolConfigComponents.tsx` entry
- [ ] `toolConfigSchemas.ts`, `toolReference.ts`, `workflowValidation.ts`, `toolTypes.ts`, `toolSummary.ts`
- [ ] Server tests, cross-tool test entries and the regenerated contract snapshot
- [ ] Studio tests for the panel, validation and settings summary
- [ ] User docs page, sidebar and tool lists
- [ ] `CHANGELOG.md` entry
- [ ] Manual testing via UI
- [ ] All existing tests still pass

### File Checklist

The files a typical one-in, one-out tool touches, as for Split Text (`SplitText`):

| Area | File |
|------|------|
| Server | `server/app/domain/tools/implementations/<tool>.py` (new) |
| Server | `server/app/domain/tools/implementations/__init__.py` |
| Server | `server/app/domain/tools/register.py` |
| Server | `server/app/domain/tools/expr_builder.py` (shared operation for execute and code export) |
| Server | `server/app/domain/execution/safety.py` and `server/app/config.py` (only for a new size limit) |
| Server tests | `server/tests/test_<tool>.py` (new), `test_tool_config_schema.py`, `test_tool_config_validation.py`, `test_code_export_parity.py`, `test_safety.py` (if a limit was added) |
| Contract | `studio/src/ai/__fixtures__/serverToolContract.json` (regenerated) |
| Studio | `studio/src/data/tools.ts` |
| Studio | `studio/src/test-setup.ts` (icon in the `lucide-react` mock) |
| Studio | `studio/src/data/toolConfigSchemas.ts` |
| Studio | `studio/src/data/toolConfigComponents.tsx` |
| Studio | `studio/src/components/config/<folder>/<Tool>Configuration.tsx` (new) |
| Studio | `studio/src/domain/workflow/services/workflowValidation.ts` |
| Studio | `studio/src/domain/workflow/constants/toolTypes.ts` |
| Studio | `studio/src/domain/workflow/services/toolSummary.ts` |
| Studio | `studio/src/ai/prompts/toolReference.ts` |
| Studio tests | `studio/src/components/config/<folder>/__tests__/<Tool>Configuration.test.tsx` (new), `workflowValidation.test.ts`, `toolSummary.test.ts` |
| Docs | `docs/docs/user/tools/<folder>/<tool>.md` (new) and `docs/sidebars.ts` |
| Docs | Tool lists in `docs/docs/user/tools/index.md`, `user/concepts.md`, `user/interface/tool-palette.md`, `user/interface/wiring.md`, `user/interface/configuration-panel.md`, `user/interface/caching.md`, `developer/architecture/caching.md`, `developer/architecture/frontend.md`, `developer/reference/tool-registry.md` |
| Docs | `docs/docs/admin/server-configuration.md` and `server/README.md` (only for a new size limit) |
| Changelog | `CHANGELOG.md` |

---

Next: [Studio Patterns](./studio) or [Server Patterns](./server) for more detailed conventions.
