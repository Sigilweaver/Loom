import { describe, expect, it } from "vitest";
import type { ToolConfig } from "@domain/workflow/entities/workflow";
import { generateComment } from "../commentGenerator";

describe("commentGenerator", () => {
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
    it("should return filename from source path", () => {
      const config: ToolConfig = { source: "/data/sales.csv" };
      expect(generateComment("Input", config)).toBe("sales.csv");
    });

    it("should return filename from filePath", () => {
      const config: ToolConfig = { filePath: "C:\\Users\\data\\report.parquet" };
      expect(generateComment("Input", config)).toBe("report.parquet");
    });

    it("should return database label for database category", () => {
      const config: ToolConfig = {
        category: "database",
        type: "postgres",
        connectionName: "prod-db",
        query: "SELECT * FROM orders",
      };
      expect(generateComment("Input", config)).toBe(
        "prod-db: SELECT * FROM orders"
      );
    });

    it("should return empty string for sparse config", () => {
      expect(generateComment("Input", {})).toBe("");
    });
  });

  describe("Output tool", () => {
    it("should return filename from destination", () => {
      const config: ToolConfig = { destination: "/out/result.csv" };
      expect(generateComment("Output", config)).toBe("result.csv");
    });

    it("should return database label with table name", () => {
      const config: ToolConfig = {
        category: "database",
        type: "postgres",
        connectionName: "warehouse",
        tableName: "dim_users",
      };
      expect(generateComment("Output", config)).toBe("warehouse: dim_users");
    });
  });

  describe("Filter tool", () => {
    it("should return expression in expression mode", () => {
      const config: ToolConfig = {
        mode: "Expression",
        expression: "pl.col('age') > 18",
      };
      expect(generateComment("Filter", config)).toBe("pl.col('age') > 18");
    });

    it("should format single condition", () => {
      const config: ToolConfig = {
        conditions: [{ column: "status", operator: "=", value: "active" }],
      };
      expect(generateComment("Filter", config)).toBe("status = active");
    });

    it("should summarize multiple conditions", () => {
      const config: ToolConfig = {
        conditions: [
          { column: "a", operator: ">", value: 1 },
          { column: "b", operator: "<", value: 10 },
        ],
        combinator: "and",
      };
      expect(generateComment("Filter", config)).toBe("2 conditions (AND)");
    });

    it("should return empty for no conditions", () => {
      const config: ToolConfig = { conditions: [] };
      expect(generateComment("Filter", config)).toBe("");
    });
  });

  describe("Select tool", () => {
    it("should count columns", () => {
      const config: ToolConfig = {
        columnConfigs: [{ column: "a" }, { column: "b" }, { column: "c" }],
      };
      expect(generateComment("Select", config)).toBe("3 columns");
    });

    it("should show single rename", () => {
      const config: ToolConfig = {
        columnConfigs: [{ column: "old_name", rename: "new_name" }],
      };
      expect(generateComment("Select", config)).toBe("old_name → new_name");
    });

    it("should count renames", () => {
      const config: ToolConfig = {
        columnConfigs: [
          { column: "a", rename: "x" },
          { column: "b", rename: "b" },
          { column: "c", rename: "z" },
        ],
      };
      expect(generateComment("Select", config)).toBe("3 columns, 2 renamed");
    });
  });

  describe("Sort tool", () => {
    it("should show single sort", () => {
      const config: ToolConfig = {
        sortColumns: [{ column: "price", direction: "desc" }],
      };
      expect(generateComment("Sort", config)).toBe("by price DESC");
    });

    it("should show first + count for multiple sorts", () => {
      const config: ToolConfig = {
        sortColumns: [
          { column: "date", direction: "asc" },
          { column: "id", direction: "desc" },
        ],
      };
      expect(generateComment("Sort", config)).toBe("by date ASC, +1 more");
    });

    it("should return empty for no sort columns", () => {
      expect(generateComment("Sort", { sortColumns: [] })).toBe("");
    });
  });

  describe("Formula tool", () => {
    it("should show single formula assignment", () => {
      const config: ToolConfig = {
        operations: [{ column_name: "total", expression: "qty * price" }],
      };
      expect(generateComment("Formula", config)).toBe("total = qty * price");
    });

    it("should count multiple formulas", () => {
      const config: ToolConfig = {
        operations: [
          { column_name: "a", expression: "1" },
          { column_name: "b", expression: "2" },
          { column_name: "c", expression: "3" },
        ],
      };
      expect(generateComment("Formula", config)).toBe("3 formulas");
    });

    it("should fall back to legacy single expression", () => {
      const config: ToolConfig = {
        column_name: "result",
        expression: "a + b",
      };
      expect(generateComment("Formula", config)).toBe("result = a + b");
    });
  });

  describe("Sample tool", () => {
    it("should describe FirstN", () => {
      const config: ToolConfig = { mode: "FirstN", n: 50 };
      expect(generateComment("Sample", config)).toBe("First 50 rows");
    });

    it("should describe RandomPercent", () => {
      const config: ToolConfig = { mode: "RandomPercent", percent: 25 };
      expect(generateComment("Sample", config)).toBe("Random 25%");
    });

    it("should use defaults when n is missing", () => {
      const config: ToolConfig = { mode: "FirstN" };
      expect(generateComment("Sample", config)).toBe("First 100 rows");
    });
  });

  describe("Unique tool", () => {
    it("should show single column", () => {
      const config: ToolConfig = { columns: ["email"] };
      expect(generateComment("Unique", config)).toBe("by email");
    });

    it("should count multiple columns", () => {
      const config: ToolConfig = { columns: ["a", "b", "c"] };
      expect(generateComment("Unique", config)).toBe("by 3 columns");
    });

    it("should default to all columns", () => {
      expect(generateComment("Unique", { columns: [] })).toBe("All columns");
    });
  });

  describe("Union tool", () => {
    it("should show union mode", () => {
      expect(generateComment("Union", { mode: "by Position" })).toBe(
        "Concatenate by Position"
      );
    });

    it("should default to by Name", () => {
      expect(generateComment("Union", {})).toBe("Concatenate by Name");
    });
  });

  describe("Join tool", () => {
    it("should show join type and key", () => {
      const config: ToolConfig = {
        joinType: "left",
        leftKeys: ["id"],
        rightKeys: ["user_id"],
      };
      expect(generateComment("Join", config)).toBe("Left on id");
    });

    it("should count multiple keys", () => {
      const config: ToolConfig = {
        joinType: "inner",
        leftKeys: ["a", "b"],
        rightKeys: ["c", "d"],
      };
      expect(generateComment("Join", config)).toBe("Inner on 2 keys");
    });

    it("should show type only when no keys", () => {
      const config: ToolConfig = { joinType: "outer" };
      expect(generateComment("Join", config)).toBe("Outer");
    });
  });

  describe("Summarize tool", () => {
    it("should show single aggregation with group", () => {
      const config: ToolConfig = {
        groupByColumns: ["region"],
        aggregations: [{ column: "sales", operation: "Sum" }],
      };
      expect(generateComment("Summarize", config)).toBe("Sum sales by region");
    });

    it("should count multiple aggregations and groups", () => {
      const config: ToolConfig = {
        groupByColumns: ["a", "b"],
        aggregations: [
          { column: "x", operation: "Sum" },
          { column: "y", operation: "Avg" },
        ],
      };
      expect(generateComment("Summarize", config)).toBe(
        "2 aggregations by 2 groups"
      );
    });

    it("should return empty for no aggregations", () => {
      expect(generateComment("Summarize", {})).toBe("");
    });
  });

  describe("Pivot tool", () => {
    it("should describe pivot", () => {
      const config: ToolConfig = {
        on: "category",
        index: ["date"],
        values: "amount",
      };
      expect(generateComment("Pivot", config)).toBe(
        "Pivot category by date (amount)"
      );
    });

    it("should return empty for sparse config", () => {
      expect(generateComment("Pivot", {})).toBe("");
    });
  });

  describe("Unpivot tool", () => {
    it("should describe single column unpivot", () => {
      const config: ToolConfig = { on: ["revenue"] };
      expect(generateComment("Unpivot", config)).toBe("Unpivot revenue");
    });

    it("should count multiple columns", () => {
      const config: ToolConfig = { on: ["a", "b", "c"] };
      expect(generateComment("Unpivot", config)).toBe("Unpivot 3 columns");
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

    it("should describe quantile tiles", () => {
      expect(generateComment("Bin", { column: "sales", method: "quantile", count: 4, groupBy: ["store"] })).toBe(
        "Bin sales into 4 tiles per store"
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
