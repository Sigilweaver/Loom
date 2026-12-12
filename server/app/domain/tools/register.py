"""Register all tool implementations"""

# Import tool implementations to trigger @register_tool decorators
from app.domain.tools.implementations import (
    BinTool,
    CleanseTool,
    FilterTool,
    FindReplaceTool,
    FormulaTool,
    GenerateRowsTool,
    InputTool,
    JoinTool,
    JSONParseTool,
    NearestJoinTool,
    OutputTool,
    PivotTool,
    SampleTool,
    SelectTool,
    SortTool,
    SplitTextTool,
    SummarizeTool,
    TextInputTool,
    TopNTool,
    UnionTool,
    UniqueTool,
    UnpivotTool,
    WindowTool,
)

# Tools are automatically registered via @register_tool decorator
# This file just needs to be imported somewhere to trigger registration

__all__ = [
    "InputTool",
    "OutputTool",
    "FilterTool",
    "SelectTool",
    "FormulaTool",
    "UnionTool",
    "SummarizeTool",
    "SortTool",
    "JoinTool",
    "SampleTool",
    "UniqueTool",
    "PivotTool",
    "UnpivotTool",
    "SplitTextTool",
    "WindowTool",
    "CleanseTool",
    "TextInputTool",
    "TopNTool",
    "FindReplaceTool",
    "BinTool",
    "GenerateRowsTool",
    "JSONParseTool",
    "NearestJoinTool",
]
