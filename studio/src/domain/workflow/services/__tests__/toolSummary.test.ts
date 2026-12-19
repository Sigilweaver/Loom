import { describe, expect, it } from "vitest";
import type { ToolConfig } from "@domain/workflow/entities/workflow";
import { TOOL_DEFAULT_CONFIGS } from "@domain/workflow/constants/toolDefaults";
import { TOOL_TYPES } from "@domain/workflow/constants/toolTypes";
import { TOOL_DEFINITIONS } from "@data/tools";
import { generateComment } from "../commentGenerator";
import {
  SUMMARY_MAX_LENGTH,
  TOOL_SUMMARIZERS,
  getToolSummary,
  summarizeTool,
  truncateSummary,
} from "../toolSummary";

describe("tool summaries", () => {
  describe("registry", () => {
    it("has a summariser for every tool type", () => {
      for (const type of TOOL_TYPES) {
        expect(typeof TOOL_SUMMARIZERS[type], type).toBe("function");
      }
      expect(Object.keys(TOOL_SUMMARIZERS).sort()).toEqual([...TOOL_TYPES].sort());
    });

    it("covers exactly the tools in the palette", () => {
      expect(TOOL_DEFINITIONS.map((d) => d.type).sort()).toEqual([...TOOL_TYPES].sort());
    });

    it("is checked by the compiler", () => {
      // @ts-expect-error - every tool type needs a summariser
      const incomplete: typeof TOOL_SUMMARIZERS = { Input: () => "" };
      expect(incomplete).toBeDefined();
    });

    it("summarises every tool's default config without throwing", () => {
      for (const def of TOOL_DEFINITIONS) {
        expect(() => summarizeTool(def.type, def.defaultConfig)).not.toThrow();
        expect(summarizeTool(def.type, def.defaultConfig)).not.toContain("\n");
      }
    });

    it("says nothing for a new Read, Write, Filter, Sort, Join or Summarize", () => {
      for (const type of ["Input", "Output", "Filter", "Sort", "Join", "Summarize"] as const) {
        expect(summarizeTool(type, TOOL_DEFAULT_CONFIGS[type]), type).toBe("");
      }
    });

    it("says nothing for an unknown type or a missing config", () => {
      expect(summarizeTool("CustomTool", {})).toBe("");
      expect(summarizeTool("Sort", undefined)).toBe("");
      expect(summarizeTool("toString", {})).toBe("");
    });

    it("survives a config of the wrong shape", () => {
      const odd = { sortColumns: "Region", columnConfigs: 3, aggregations: [null, 7] } as unknown as ToolConfig;
      expect(summarizeTool("Sort", odd)).toBe("");
      expect(summarizeTool("Select", odd)).toBe("");
      expect(summarizeTool("Summarize", odd)).toBe("");
    });

    it("keeps the auto comment and the summary the same", () => {
      const config: ToolConfig = { sortColumns: [{ column: "Region", direction: "asc" }] };
      expect(generateComment("Sort", config)).toBe(summarizeTool("Sort", config));
    });
  });

  describe("truncation", () => {
    it("leaves short text alone", () => {
      expect(truncateSummary("sales.csv")).toBe("sales.csv");
      expect(truncateSummary("x".repeat(SUMMARY_MAX_LENGTH))).toHaveLength(SUMMARY_MAX_LENGTH);
    });

    it("cuts long text with an ellipsis", () => {
      const cut = truncateSummary("a".repeat(200));
      expect(cut).toHaveLength(SUMMARY_MAX_LENGTH);
      expect(cut.endsWith("…")).toBe(true);
      expect(truncateSummary("Region ↑, Amount ↓, Date ↑", 12)).toBe("Region ↑, A…");
    });
  });

  describe("caching", () => {
    it("remembers the summary per config object", () => {
      const config: ToolConfig = { sortColumns: [{ column: "Region", direction: "desc" }] };
      expect(getToolSummary("Sort", config)).toBe("Region ↓");
      // The same object again is answered from the cache...
      (config.sortColumns as Array<Record<string, unknown>>)[0]!.column = "Changed in place";
      expect(getToolSummary("Sort", config)).toBe("Region ↓");
      // ...while a new config object (how the store updates) is summarised again.
      expect(getToolSummary("Sort", { ...config })).toBe("Changed in place ↓");
    });

    it("does not mix up tool types that share a config object", () => {
      const config: ToolConfig = { columns: ["email"] };
      expect(getToolSummary("Unique", config)).toBe("Unique by email");
      expect(getToolSummary("Cleanse", config)).toBe("Trim in email");
    });
  });

  describe("Text Input tool", () => {
    it("counts rows and columns", () => {
      const config = { columns: [{ name: "a" }, { name: "b" }], rows: [["1", "2"]] } as unknown as ToolConfig;
      expect(generateComment("TextInput", config)).toBe("1 row, 2 columns");
    });

    it("says nothing without columns", () => {
      expect(generateComment("TextInput", { columns: [] })).toBe("");
    });
  });

  describe("Generate Rows tool", () => {
    it("shows the range with the default step", () => {
      expect(generateComment("GenerateRows", {})).toBe("1 to 10");
      expect(generateComment("GenerateRows", { kind: "date", start: "2024-01-01", end: "2024-12-31" })).toBe(
        "2024-01-01 to 2024-12-31"
      );
    });

    it("adds any other step", () => {
      expect(generateComment("GenerateRows", { start: 10, end: 0, step: -2.5 })).toBe("10 to 0 every -2.5");
      const config: ToolConfig = { kind: "datetime", start: "2024-01-01T09:00", end: "2024-01-01T17:00", step: "15m" };
      expect(generateComment("GenerateRows", config)).toBe("2024-01-01T09:00 to 2024-01-01T17:00 every 15m");
    });

    it("says nothing without a start or an end", () => {
      expect(generateComment("GenerateRows", { kind: "date", end: "2024-01-01" })).toBe("");
      expect(generateComment("GenerateRows", { start: null })).toBe("");
    });
  });

  describe("Input tool", () => {
    it("shows the file name", () => {
      expect(summarizeTool("Input", { category: "file", type: "csv", source: "/data/sales.csv" })).toBe("sales.csv");
      expect(summarizeTool("Input", { filePath: "C:\\Users\\data\\report.parquet" })).toBe("report.parquet");
    });

    it("adds the Excel sheet", () => {
      const config: ToolConfig = { category: "file", type: "excel", source: "/data/budget.xlsx", sheet_name: "2026" };
      expect(summarizeTool("Input", config)).toBe("budget.xlsx · 2026");
    });

    it("shows the database and the first line of the query", () => {
      const config: ToolConfig = {
        category: "database",
        type: "postgresql",
        connectionId: "c1",
        query: "-- orders this year\nSELECT *\nFROM orders",
      };
      expect(summarizeTool("Input", config)).toBe("PostgreSQL: SELECT *");
    });

    it("never shows a database source, which can hold a password", () => {
      const config: ToolConfig = {
        category: "database",
        type: "postgresql",
        source: "postgresql://me:secret@db.example/sales",
      };
      expect(summarizeTool("Input", config)).toBe("PostgreSQL");
      expect(summarizeTool("Input", { ...config, table: "orders" })).toBe("PostgreSQL: orders");
    });

    it("says nothing before a source is chosen", () => {
      expect(summarizeTool("Input", {})).toBe("");
      expect(summarizeTool("Input", { category: "database", type: "mysql" })).toBe("");
    });

    it("treats a database type as a database even without its category", () => {
      expect(summarizeTool("Input", { type: "postgresql", source: "postgresql://bob:hunter2@db.example" })).toBe(
        "PostgreSQL"
      );
      for (const type of ["postgres", "mysql", "mariadb", "mssql", "sqlite", "oracle", "Oracle"]) {
        const text = summarizeTool("Input", { type, source: `${type}://bob:hunter2@db.example/sales` });
        expect(text, type).not.toContain("hunter2");
        expect(text, type).not.toContain("bob");
      }
      expect(summarizeTool("Input", { type: "oracle", source: "oracle://u:p@h/x", table: "T" })).toBe("Oracle: T");
      expect(summarizeTool("Output", { type: "mysql", destination: "mysql://u:p@h/x", tableName: "t" })).toBe(
        "MySQL: t"
      );
    });

    it("drops the query and fragment of a URL, which can carry a token", () => {
      expect(
        summarizeTool("Input", { type: "csv", source: "https://files.example/data/sales.csv?X-Amz-Signature=abc&token=x" })
      ).toBe("sales.csv");
      expect(summarizeTool("Input", { type: "csv", source: "https://files.example/sales.csv#access_token=x" })).toBe(
        "sales.csv"
      );
      expect(summarizeTool("Input", { type: "csv", source: "https://files.example/?token=secret" })).toBe("");
      // A local file name may contain "#".
      expect(summarizeTool("Input", { type: "csv", source: "/data/report#2.csv" })).toBe("report#2.csv");
    });

    it("shows nothing for a source that carries a user name or password", () => {
      expect(summarizeTool("Input", { type: "csv", source: "https://bob:hunter2@files.example/sales.csv" })).toBe("");
      expect(summarizeTool("Input", { type: "csv", source: "s3://bob@bucket/sales.csv" })).toBe("");
      expect(summarizeTool("Input", { type: "csv", source: "bob:hunter2@files.example/sales.csv" })).toBe("");
      expect(summarizeTool("Output", { type: "csv", destination: "ftp://bob:pw@host/out.csv" })).toBe("");
      // An "@" in a plain file name is fine.
      expect(summarizeTool("Input", { type: "csv", source: "/data/me@2x.csv" })).toBe("me@2x.csv");
      expect(summarizeTool("Input", { type: "csv", source: "C:\\data\\sales.csv" })).toBe("sales.csv");
    });
  });

  describe("Output tool", () => {
    it("shows the file name", () => {
      expect(summarizeTool("Output", { type: "parquet", destination: "/out/out.parquet" })).toBe("out.parquet");
    });

    it("shows a database table", () => {
      const config: ToolConfig = { category: "database", type: "postgres", tableName: "dim_users" };
      expect(summarizeTool("Output", config)).toBe("PostgreSQL: dim_users");
    });
  });

  describe("Filter tool", () => {
    it("shows a condition in readable form", () => {
      const config: ToolConfig = {
        mode: "Basic",
        conditions: [{ column: "Amount", operator: "gt", value: "100" }],
        combinator: "and",
      };
      expect(summarizeTool("Filter", config)).toBe("[Amount] > 100");
    });

    it("joins conditions and nested groups from the condition tree", () => {
      const config = {
        mode: "Basic",
        conditionGroup: {
          id: "root",
          type: "group",
          combinator: "and",
          children: [
            { id: "1", type: "condition", column: "Region", operator: "eq", value: "West" },
            {
              id: "g",
              type: "group",
              combinator: "or",
              children: [
                { id: "2", type: "condition", column: "Amount", operator: "gte", value: "100" },
                { id: "3", type: "condition", column: "Note", operator: "is_null", value: "" },
              ],
            },
          ],
        },
      } as unknown as ToolConfig;
      expect(summarizeTool("Filter", config)).toBe('[Region] = "West" AND ([Amount] ≥ 100 OR [Note] is null)');
    });

    it("reads the older flat conditions and groups", () => {
      const config = {
        conditions: [{ column: "a", operator: "neq", value: "1" }],
        groups: [{ combinator: "or", conditions: [{ column: "b", operator: "contains", value: "x" }] }],
        combinator: "or",
      } as unknown as ToolConfig;
      expect(summarizeTool("Filter", config)).toBe('[a] ≠ 1 OR [b] contains "x"');
    });

    it("shows a custom expression on one line, without comments", () => {
      const config: ToolConfig = {
        mode: "Custom",
        expression: '# big orders\npl.col("Amount") > pl.lit(100)\n  & pl.col(\'Region\').is_in(["West"])',
      };
      expect(summarizeTool("Filter", config)).toBe('[Amount] > 100 & [Region].is_in(["West"])');
    });

    it("reads a legacy expression with no mode", () => {
      expect(summarizeTool("Filter", { expression: "pl.col('age') > 18" })).toBe("[age] > 18");
    });

    it("says nothing without conditions", () => {
      expect(summarizeTool("Filter", { mode: "Basic", conditions: [], expression: "" })).toBe("");
    });

    it("shows the expression the Server runs when there are no conditions, whatever the mode", () => {
      expect(summarizeTool("Filter", { mode: "Basic", expression: "pl.col('age') > 18" })).toBe("[age] > 18");
      expect(summarizeTool("Filter", { mode: "Basic", conditions: [], expression: "pl.col('age') > 18" })).toBe(
        "[age] > 18"
      );
      const emptyTree = { mode: "Basic", conditionGroup: { children: [] }, expression: 'pl.col("x").is_null()' };
      expect(summarizeTool("Filter", emptyTree as unknown as ToolConfig)).toBe("[x].is_null()");
    });

    it("leaves out conditions still waiting for a value, as the panel does", () => {
      const config: ToolConfig = {
        mode: "Basic",
        conditions: [
          { column: "Amount", operator: "gt", value: "100" },
          { column: "Region", operator: "eq", value: "" },
          { column: "Name", operator: "contains", value: "   " },
          { column: "Note", operator: "is_not_null", value: "" },
        ],
        combinator: "and",
      };
      expect(summarizeTool("Filter", config)).toBe("[Amount] > 100 AND [Note] is not null");
      // Only half-finished conditions: falls back to the expression the panel sent.
      const unfinished: ToolConfig = {
        mode: "Basic",
        conditions: [{ column: "Region", operator: "eq", value: "" }],
        expression: "",
      };
      expect(summarizeTool("Filter", unfinished)).toBe("");
    });

    it("does not rewrite text inside string literals", () => {
      const config: ToolConfig = {
        mode: "Custom",
        expression: `pl.col("Note") == "see pl.col('x') and pl.lit(1)"`,
      };
      expect(summarizeTool("Filter", config)).toBe(`[Note] == "see pl.col('x') and pl.lit(1)"`);
      expect(summarizeTool("Filter", { mode: "Custom", expression: `pl.col("a") == pl.lit("it's (x)")` })).toBe(
        `[a] == "it's (x)"`
      );
      expect(summarizeTool("Filter", { mode: "Custom", expression: `pl.col("a") == 'b \\' pl.col("c")'` })).toBe(
        `[a] == 'b \\' pl.col("c")'`
      );
    });
  });

  describe("Select tool", () => {
    it("counts kept, renamed and retyped columns", () => {
      const config = {
        columnConfigs: [
          { name: "a", selected: true, rename: "x" },
          { name: "b", selected: false, rename: "y" },
          { name: "c", selected: true, rename: "c" },
          { name: "d", selected: true, targetType: "Int64" },
        ],
      } as unknown as ToolConfig;
      expect(summarizeTool("Select", config)).toBe("3 of 4 columns, 1 renamed, 1 retyped");
    });

    it("says when every column is kept", () => {
      const config = { columnConfigs: [{ name: "a" }, { name: "b" }] } as unknown as ToolConfig;
      expect(summarizeTool("Select", config)).toBe("All 2 columns");
    });

    it("reads the older column key", () => {
      const config = { columnConfigs: [{ column: "old", rename: "new" }] } as unknown as ToolConfig;
      expect(summarizeTool("Select", config)).toBe("All 1 column, 1 renamed");
    });

    it("says nothing without columns", () => {
      expect(summarizeTool("Select", { columnConfigs: [] })).toBe("");
    });
  });

  describe("Sort tool", () => {
    it("lists the keys with arrows", () => {
      const config: ToolConfig = {
        sortColumns: [
          { column: "Region", direction: "asc" },
          { column: "Amount", direction: "desc" },
        ],
      };
      expect(summarizeTool("Sort", config)).toBe("Region ↑, Amount ↓");
    });

    it("says nothing without keys", () => {
      expect(summarizeTool("Sort", { sortColumns: [] })).toBe("");
    });
  });

  describe("Formula tool", () => {
    it("shows one formula", () => {
      const config: ToolConfig = {
        operations: [{ column_name: "Total", expression: 'pl.col("Qty") * pl.col("Price")' }],
      };
      expect(summarizeTool("Formula", config)).toBe("Total = [Qty] * [Price]");
    });

    it("reads the builder's column name and counts the rest", () => {
      const config: ToolConfig = {
        operations: [
          { columnName: "a", expression: "1" },
          { columnName: "b", expression: "2" },
          { columnName: "c", expression: "3" },
        ],
      };
      expect(summarizeTool("Formula", config)).toBe("a = 1 (+2 more)");
    });

    it("names a structured operation that has no expression yet", () => {
      const config: ToolConfig = {
        operations: [{ columnName: "up", operationId: "uppercase", sourceColumn: "name", expression: "" }],
      };
      expect(summarizeTool("Formula", config)).toBe("up = uppercase([name])");
    });

    it("falls back to the legacy single expression", () => {
      expect(summarizeTool("Formula", { column_name: "result", expression: "a + b" })).toBe("result = a + b");
      expect(summarizeTool("Formula", { operations: [], expression: "", column_name: "" })).toBe("");
    });
  });

  describe("Sample tool", () => {
    it("describes each mode", () => {
      expect(summarizeTool("Sample", { mode: "FirstN", n: 50 })).toBe("First 50 rows");
      expect(summarizeTool("Sample", { mode: "LastN", n: 1 })).toBe("Last 1 row");
      expect(summarizeTool("Sample", { mode: "EveryN", n: 5 })).toBe("1 in every 5 rows");
      expect(summarizeTool("Sample", { mode: "RandomPercent", percent: 25 })).toBe("Random 25%");
    });

    it("uses defaults when n is missing", () => {
      expect(summarizeTool("Sample", { mode: "FirstN" })).toBe("First 100 rows");
    });
  });

  describe("Unique tool", () => {
    it("lists the key columns", () => {
      expect(summarizeTool("Unique", { columns: ["email", "date"] })).toBe("Unique by email, date");
    });

    it("defaults to all columns and notes strict mode", () => {
      expect(summarizeTool("Unique", { columns: [] })).toBe("Unique rows (all columns)");
      expect(summarizeTool("Unique", { columns: ["id"], mode: "Strict" })).toBe("Unique by id, strict");
    });
  });

  describe("Union tool", () => {
    it("shows how columns are matched", () => {
      expect(summarizeTool("Union", { mode: "ByName" })).toBe("Stack by column name");
      expect(summarizeTool("Union", { mode: "ByPosition" })).toBe("Stack by position");
      expect(summarizeTool("Union", {})).toBe("Stack by column name");
    });
  });

  describe("Join tool", () => {
    it("shows the join type and key", () => {
      const config: ToolConfig = { joinType: "inner", leftKeys: ["CustomerID"], rightKeys: ["CustomerID"] };
      expect(summarizeTool("Join", config)).toBe("Inner join on CustomerID");
    });

    it("pairs keys with different names", () => {
      const config: ToolConfig = { joinType: "left", leftKeys: ["id", "date"], rightKeys: ["user_id", "date"] };
      expect(summarizeTool("Join", config)).toBe("Left join on id = user_id, date");
    });

    it("needs no keys for a cross join, and says nothing otherwise", () => {
      expect(summarizeTool("Join", { joinType: "cross" })).toBe("Cross join");
      expect(summarizeTool("Join", { joinType: "outer", leftKeys: [], rightKeys: [] })).toBe("");
    });
  });

  describe("Summarize tool", () => {
    it("shows the groups and the aggregations", () => {
      const config: ToolConfig = {
        groupByColumns: ["Region"],
        aggregations: [{ column: "Amount", operation: "Sum", outputName: "Total" }],
      };
      expect(summarizeTool("Summarize", config)).toBe("Group by Region · Sum(Amount)");
    });

    it("lists several aggregations without groups", () => {
      const config: ToolConfig = {
        aggregations: [
          { column: "x", operation: "Mean" },
          { column: "id", operation: "CountDistinct" },
        ],
      };
      expect(summarizeTool("Summarize", config)).toBe("Mean(x), CountDistinct(id)");
    });

    it("skips aggregations with no column", () => {
      expect(summarizeTool("Summarize", TOOL_DEFAULT_CONFIGS.Summarize)).toBe("");
      const config: ToolConfig = { groupByColumns: ["a"], aggregations: [{ column: "", operation: "Sum" }] };
      expect(summarizeTool("Summarize", config)).toBe("Group by a");
    });
  });

  describe("Pivot tool", () => {
    it("describes the pivot", () => {
      const config: ToolConfig = { on: "category", index: ["date"], values: "amount", aggregateFunction: "sum" };
      expect(summarizeTool("Pivot", config)).toBe("Pivot category · Sum(amount) by date");
    });

    it("says nothing without a column to pivot on", () => {
      expect(summarizeTool("Pivot", TOOL_DEFAULT_CONFIGS.Pivot)).toBe("");
    });
  });

  describe("Unpivot tool", () => {
    it("lists the columns and the kept ones", () => {
      expect(summarizeTool("Unpivot", { on: ["Q1", "Q2"], index: ["Region"] })).toBe("Unpivot Q1, Q2 · keep Region");
      expect(summarizeTool("Unpivot", { on: ["revenue"] })).toBe("Unpivot revenue");
    });

    it("says nothing without columns", () => {
      expect(summarizeTool("Unpivot", TOOL_DEFAULT_CONFIGS.Unpivot)).toBe("");
    });
  });

  describe("SplitText tool", () => {
    it("should be empty until a column is chosen", () => {
      expect(generateComment("SplitText", { column: "", delimiter: "," })).toBe("");
    });

    it("should describe columns mode with the count", () => {
      const config: ToolConfig = { column: "name", delimiter: ",", count: 3 };
      expect(generateComment("SplitText", config)).toBe('Split name on "," into 3 columns');
    });

    it("should use the default delimiter and count", () => {
      expect(generateComment("SplitText", { column: "name" })).toBe('Split name on "," into 2 columns');
    });

    it("should use the singular for one column", () => {
      const config: ToolConfig = { column: "name", delimiter: ";", count: 1 };
      expect(generateComment("SplitText", config)).toBe('Split name on ";" into 1 column');
    });

    it("should describe rows mode and name a space delimiter", () => {
      const config: ToolConfig = { column: "tags", delimiter: " ", mode: "rows" };
      expect(generateComment("SplitText", config)).toBe("Split tags on space into rows");
    });
  });

  describe("Cleanse tool", () => {
    it("should be empty without columns", () => {
      expect(generateComment("Cleanse", { columns: [] })).toBe("");
    });

    it("should be empty when no option is on", () => {
      expect(generateComment("Cleanse", { columns: ["name"], trim: "none" })).toBe("");
    });

    it("should name the default trim and up to two columns", () => {
      expect(generateComment("Cleanse", { columns: ["name", "city"] })).toBe("Trim in name, city");
    });

    it("should list the steps in the order they run", () => {
      const config: ToolConfig = {
        columns: ["name"],
        trim: "end",
        case: "title",
        remove_punctuation: true,
      };
      expect(generateComment("Cleanse", config)).toBe(
        "Remove punctuation, trim end, title case in name"
      );
    });

    it("should count columns and many steps", () => {
      const config: ToolConfig = {
        columns: ["a", "b", "c"],
        collapse_whitespace: true,
        remove_digits: true,
        blanks_to_null: true,
      };
      expect(generateComment("Cleanse", config)).toBe("4 clean-ups in 3 columns");
    });

    it("should describe all text columns and number nulls", () => {
      expect(generateComment("Cleanse", { all_text_columns: true, case: "upper" })).toBe(
        "Trim, upper case in all text columns"
      );
      expect(generateComment("Cleanse", { columns: ["n"], trim: "none", nulls_to_zero: true })).toBe(
        "Nulls to 0 in n"
      );
    });
  });

  describe("Nearest Join tool", () => {
    it("should be empty without both key columns", () => {
      expect(generateComment("NearestJoin", { leftOn: "time", rightOn: "" })).toBe("");
      expect(generateComment("NearestJoin", {})).toBe("");
    });

    it("should describe the default direction on one key name", () => {
      expect(generateComment("NearestJoin", { leftOn: "time", rightOn: "time" })).toBe(
        "Nearest time at or before"
      );
    });

    it("should describe two key names, groups and a tolerance", () => {
      const config: ToolConfig = {
        leftOn: "trade_time",
        rightOn: "quote_time",
        byLeft: ["ticker"],
        byRight: ["symbol"],
        direction: "nearest",
        tolerance: "5m",
      };
      expect(generateComment("NearestJoin", config)).toBe(
        "Nearest quote_time to trade_time per ticker within 5m"
      );
    });

    it("should describe forward with a number tolerance", () => {
      const config: ToolConfig = { leftOn: "x", rightOn: "x", direction: "forward", tolerance: 0.5 };
      expect(generateComment("NearestJoin", config)).toBe("Nearest x at or after within 0.5");
    });
  });

  describe("Top N tool", () => {
    it("should be empty without an order column", () => {
      expect(generateComment("TopN", { n: 5, order_by: [], group_by: [], ties: "exact" })).toBe("");
    });

    it("should describe the highest rows per group", () => {
      const config: ToolConfig = {
        n: 3,
        order_by: [{ column: "sales", descending: true }],
        group_by: ["store", "region"],
      };
      expect(generateComment("TopN", config)).toBe("Top 3 by sales per store, region");
    });

    it("should describe the lowest rows, the default N, more keys and ties", () => {
      const config: ToolConfig = {
        order_by: [{ column: "price" }, { column: "name", descending: true }],
        ties: "include",
      };
      expect(generateComment("TopN", config)).toBe("Bottom 5 by price +1 more with ties");
    });
  });

  describe("Find Replace tool", () => {
    it("should be empty until the three columns are chosen", () => {
      expect(
        generateComment("FindReplace", { column: "state", findColumn: "code", replaceColumn: "" })
      ).toBe("");
    });

    it("should describe an in-place replace", () => {
      const config: ToolConfig = { column: "state", findColumn: "code", replaceColumn: "name" };
      expect(generateComment("FindReplace", config)).toBe("Replace state by code -> name");
    });

    it("should describe a new column, ignoring case and nulls for the rest", () => {
      const config: ToolConfig = {
        column: "state",
        findColumn: "code",
        replaceColumn: "name",
        outputColumn: "state_name",
        caseSensitive: false,
        unmatched: "null",
      };
      expect(generateComment("FindReplace", config)).toBe(
        "Replace state by code -> name into state_name (ignoring case, others null)"
      );
    });
  });

  describe("Bin tool", () => {
    it("should be empty without a column", () => {
      expect(generateComment("Bin", { column: "", method: "equalWidth", count: 4 })).toBe("");
    });

    it("should describe equal width bins, with the default count", () => {
      expect(generateComment("Bin", { column: "price" })).toBe("Bin price into 4 bins");
      expect(generateComment("Bin", { column: "price", count: 10, groupBy: ["store", "region"] })).toBe(
        "Bin price into 10 bins per store, region"
      );
    });

    it("should describe quantiles", () => {
      expect(generateComment("Bin", { column: "sales", method: "quantile", count: 4, groupBy: ["store"] })).toBe(
        "Bin sales into 4 quantiles per store"
      );
    });

    it("should describe break points, and be empty without them", () => {
      expect(generateComment("Bin", { column: "age", method: "breaks", breaks: [18, 35.5, 65] })).toBe(
        "Bin age at 18, 35.5, 65"
      );
      expect(generateComment("Bin", { column: "age", method: "breaks", breaks: [] })).toBe("");
    });
  });

  describe("JSON Parse tool", () => {
    it("should be empty without a column or a field", () => {
      expect(generateComment("JSONParse", { column: "", fields: [], keep_original: true })).toBe("");
      expect(generateComment("JSONParse", { column: "data", fields: [] })).toBe("");
      expect(generateComment("JSONParse", { column: "", fields: [{ path: "a" }] })).toBe("");
    });

    it("should name the fields and the column", () => {
      const config: ToolConfig = { column: "payload", fields: [{ path: "address.city" }, { path: "id" }] };
      expect(generateComment("JSONParse", config)).toBe("Parse address.city, id from payload");
    });

    it("should count the fields past two", () => {
      const config: ToolConfig = {
        column: "payload",
        fields: [{ path: "a" }, { path: "b" }, { path: "c" }, { path: "" }, { path: "d" }],
      };
      expect(generateComment("JSONParse", config)).toBe("Parse a, b +2 more from payload");
    });
  });

  describe("Window tool", () => {
    it("should be empty without calculations", () => {
      expect(generateComment("Window", { group_by: [], order_by: [], operations: [] })).toBe("");
    });

    it("should describe one calculation and its groups", () => {
      const config: ToolConfig = {
        group_by: ["store", "region"],
        operations: [{ function: "running_sum", column: "sales", output_name: "t" }],
      };
      expect(generateComment("Window", config)).toBe("Running total of sales per store, region");
    });

    it("should name previous and next values", () => {
      expect(generateComment("Window", { operations: [{ function: "lag", column: "sales", output_name: "p" }] })).toBe(
        "Previous value of sales"
      );
      expect(generateComment("Window", { operations: [{ function: "lead", column: "sales", output_name: "n" }] })).toBe(
        "Next value of sales"
      );
    });

    it("should leave out the column for row number", () => {
      const config: ToolConfig = { operations: [{ function: "row_number", output_name: "n" }] };
      expect(generateComment("Window", config)).toBe("Row number");
    });

    it("should count several calculations", () => {
      const config: ToolConfig = {
        group_by: ["store"],
        operations: [
          { function: "lag", column: "sales", output_name: "p" },
          { function: "rank", column: "sales", output_name: "r" },
        ],
      };
      expect(generateComment("Window", config)).toBe("2 calculations per store");
    });
  });

  describe("Unknown tool type", () => {
    it("should return empty string", () => {
      expect(generateComment("CustomTool", {})).toBe("");
    });
  });
});
