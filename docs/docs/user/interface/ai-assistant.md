---
sidebar_position: 11
title: AI Assistant
---

# AI Assistant

Sigilweaver Loom includes an optional AI assistant that helps you build and understand data workflows using natural language.

:::warning[AI Is Not a Substitute for Understanding Your Data]
The assistant will eventually produce results that are **subtly wrong** - a filter on the wrong column, a join that silently drops rows, an aggregation that looks reasonable but answers a slightly different question than the one you asked. These mistakes pass validation because they are structurally valid; they are just semantically incorrect.

Sigilweaver Loom includes multiple layers of automated validation (schema checks, column verification, config enrichment), but no guardrail catches every mistake. **AI is not a replacement for critical thinking.** Always review the generated tools, wires, and configurations before running a workflow against real data, and verify the output against your expectations.
:::

## Enabling the AI Assistant

1. Open the **Settings** tab in the left pane and expand **AI**.
2. Turn on **Built-in Studio AI**. With it off, Studio shows no AI controls (including **Ask AI**, pinning and conversation export) and sends nothing to any model provider, whether or not external agent access is on. To use an agent you run yourself instead, see [External Agents](./external-agents.md).
3. Choose a **Provider**: OpenAI, Anthropic, Google, Mistral or OpenAI-compatible.
4. Enter your **API Key**. For an OpenAI-compatible provider, also enter its **Base URL**. The key is optional if that server does not need one.
5. Pick a **Model**. The refresh button next to the field loads the provider's model list. You can also type a model name.
6. Select **Test Connection** to confirm the connection works. It sends one short request to the model.

For a model server on your own computer or network, see [Local model servers](#local-model-servers).

The **AI** tab then appears next to **Workflow** in the left pane.

Other AI settings:

| Setting                    | Meaning                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| **Max Agent Iterations**   | The most tool-use steps per turn (1 to 100, default 25).                                  |
| **Share sample data with the AI provider** | Off by default. When on, the assistant also sees sample rows, query results, min/max/mean and frequent values. When off it sees column names, types and row, null and unique counts only. |
| **Ask before destructive edits** | On by default. The assistant waits for your approval before it removes tools or replaces a non-empty canvas. |
| **Expression Assist Model** | Use a different, usually smaller, model for the **Ask AI** and **AI Assist** buttons in Filter and Calculate. |
| **Post-Turn Audit**        | After each turn, a second model call reviews the work and flags problems. It costs one extra model call per turn. |

## What leaves your machine

You bring your own model provider, and Loom does not run one. Requests go from Studio through the Server's AI proxy to the provider you chose.

To do its job the assistant always reads, and therefore sends to the provider:

- your workflow's tools, settings, comments and wires,
- column names and types, and row, null and unique counts,
- file names found by its file search,
- database table and column names.

Only when **Share sample data with the AI provider** is on does it also send data values: sample rows from tool outputs, rows returned by read-only queries it runs against your connections, and min, max, mean and most frequent values from column profiles. With it off, values that Server error messages quote (for example the values that failed a type conversion) are also removed before the error reaches the assistant; this is best effort, based on how those messages are worded. Values you type into the chat or into tool settings are sent either way.

If that data is sensitive, use a provider you are allowed to send it to, or leave the assistant off. Studio stores your API key and the recent chat history on your machine in the app's local storage. The key is not encrypted there, so do not use a key you cannot afford to expose on a shared computer. The key travels through the Loom Server you are connected to, so that Server can see it.

## Local model servers

You can run the model yourself with Ollama, LM Studio, vLLM or another OpenAI-compatible server. Choose **OpenAI-compatible** as the provider and enter the server's **Base URL**, for example `http://localhost:11434/v1` for Ollama or `http://localhost:1234/v1` for LM Studio. An empty Base URL means `http://localhost:11434`.

The Server's AI proxy blocks `localhost` and private network addresses unless they are allowed, as a safeguard against server-side request forgery. How you allow one depends on which Server Studio uses:

- **Desktop app with its built-in Server.** Under **Base URL**, turn on **Allow this local model server**. Only that exact address (scheme, host and port, such as `http://localhost:11434`) is allowed, and Studio restarts its built-in Server so the change applies. The restart can take up to about a minute. If a workflow is running, Studio asks first, because the restart stops it. If the Server does not come back, the message under the box offers **Retry**. For an address on your local network rather than this computer, the text under the box says that your prompts and workflow context go to that machine: allow it only on a network you trust. Every server you allowed is listed under **Base URL**, each with **Remove**, also while the Base URL points somewhere else. The list is kept with the app's settings.

  The box appears only for a recognised local address: `localhost` or a name ending in `.localhost`, a name without dots (such as `gpu-box`), a name ending in `.local`, `.lan` or `.home.arpa`, an IPv4 address in `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or `100.64.0.0/10`, or the IPv6 address `::1` or one in `fc00::/7`. For any other name, even one that leads to a machine on your network (a VPN name such as `*.ts.net`, for example), use the model server's IP address or a `.local` or `.lan` name instead. Link-local addresses (such as `169.254.169.254`), `0.0.0.0` and multicast addresses can never be allowed.
- **Another Server** (External or Hub mode). Studio cannot change that Server's settings. Its operator adds the origin to `AI_ALLOWED_PRIVATE_UPSTREAMS`, for example `["http://localhost:11434"]`; see [Server configuration](../../admin/server-configuration.md#ai-proxy). There, `localhost` means the computer that Server runs on, not yours.

**Test Connection** sends a short request through the proxy, so it shows whether the model server can be reached. When the address is not allowed, the message says what to allow, or which origin to ask the Server's admin to add.

## Capabilities

The AI assistant can:

- **Build workflows** - Describe what you want in plain language and the assistant creates the tools, wires, and configuration for you.
- **Add and configure tools** - Ask it to insert inputs, filters, joins, formulas, outputs, and other tools onto the canvas.
- **Write expressions** - Generate Polars expressions for Calculate and Filter tools based on a description of what you need.
- **Explain workflows** - Select a workflow and ask "What does this workflow do?" to get a step-by-step explanation.
- **Inspect data** - Ask the assistant to preview schemas, column profiles and sample rows from any tool output, or to look at a database schema and run a read-only query.

## How Results Are Validated

The AI assistant is not a black box. Several layers of validation run automatically to catch mistakes before they reach your workflow:

1. **Schema validation** - Every action the assistant takes (adding tools, creating wires, updating configuration) is validated against strict schemas. Malformed actions are rejected before they touch your workflow.

2. **Compiler checks** - When building multi-step workflows, the compiler validates that all tool types exist, step IDs are unique, and connections reference valid tools and sockets.

3. **Column verification** - The assistant is instructed to always check actual column metadata from your data before writing expressions or configuring tools. It does not invent column names.

4. **Config enrichment** - Filter expressions, join keys, and summarize aggregations are normalized to match the format the execution engine expects, closing the gap between how an LLM describes an operation and how the system executes it.

5. **Self-check** - The assistant can validate the workflow the way the **Validate** button does and run every tool except writers on the Server, then read the row counts, columns or errors and fix what it finds.

6. **Iteration limits** - The assistant has a configurable step limit (default: 25) to prevent runaway loops. If more steps are needed, you explicitly choose to continue.

7. **Fully visible actions** - Every tool call is displayed in the chat, and each turn that changed the canvas ends with a **Canvas changes** summary of the tools added, removed and changed.

For more detail on the engineering approach, see the [AI Development Philosophy](../../developer/ai-philosophy.md) in the Developer Guide.

## Using the AI Tab

Click the **AI** tab in the left panel to open the chat interface. Type a message describing what you want, and the assistant will respond with actions and explanations.

### Example Prompts

| Goal | Prompt |
| --- | --- |
| Start from scratch | "Build a workflow that reads a CSV, filters rows where amount > 100, and writes the result to Parquet" |
| Add a step | "Add a Calculate tool that calculates total as price * quantity" |
| Understand a workflow | "What does this workflow do?" |
| Fix an expression | "The filter expression is failing - help me fix it" |
| Explore data | "Show me the schema of the Read tool" |

### Tool Calls

When the assistant modifies your workflow it executes **tool calls** - discrete actions like adding a tool, creating a wire, or updating configuration. Each tool call is shown in the chat so you can see exactly what changed.

### Suggested Prompts

An empty conversation offers prompts that fit the canvas. On an empty canvas they help you start a workflow. When a validation problem or a failed run is showing, the first suggestion diagnoses it. With a tool selected they are about that tool, and after a successful run they help you check and explain the results.

### Diagnose with AI

Validation problems in the **Problems** tab and failed runs in the run log have a **Diagnose with AI** button. It sends the assistant the failing tool's settings, the columns arriving at its inputs and the error, and asks for a targeted fix. Error text is redacted the same way as other error messages unless **Share sample data** is on. The request is shown, collapsed, above the reply.

Every canvas edit the assistant proposes during a diagnosis stops at **Approve this change?** first, whatever **Ask before destructive edits** is set to. **Decline** leaves the canvas as it was.

### Explain and Document

The **Explain** menu above the chat summarizes the whole workflow or the selected tool together with the tools that feed it. Choose **Explain and document this workflow** or **Explain and document the selection** to have the assistant also suggest short tool comments; they are applied only after you approve them. Plain explanations never change the canvas.

### Ask AI in Filter and Calculate

When you write the expression yourself (**Advanced** mode in Filter or in a Calculate operation), an **Ask AI** button appears under the expression editor. Describe what you want, for example "keep rows where age is over 18", and press Enter. The assistant knows the columns arriving at the tool and the expression already in the editor, so you can also ask it to change that expression.

The answer is a **proposal**: the expression and a one or two sentence explanation. Nothing changes in the tool until you choose:

- **Apply** replaces the expression with the proposal. It is a single edit, so undo (`Ctrl+Z`) brings back the previous expression.
- **Try again** asks once more with the same request.
- **Discard** drops the proposal.

The Basic-mode **AI Assist** buttons build conditions and operations directly, as before.

### Pinning Tools

Pin tools to keep them in the assistant's view on every message. Choose **Pin** above the chat and tick tools of the current workflow, or use **Pin the selected tool** at the top of the menu. Pinned tools show as chips above the chat; the **x** on a chip unpins it.

For each pinned tool the assistant receives, with every message, its full settings (instead of the shortened canvas summary), what it is connected to, and the input and output columns Studio already knows. Columns are known once you have opened the tool's settings or previewed it; pinning never runs anything. Values are sent only as described in [What leaves your machine](#what-leaves-your-machine).

You can pin up to 5 tools per workflow tab, and the added context is kept short. A pin disappears when its tool is deleted. Pins belong to the workflow tab and last while Studio is open; they are not saved with the workflow.

### Exporting a Conversation

The **Export conversation as Markdown** button above the chat downloads the current conversation as a `.md` file: its name, the workflow, when it started and was exported, each of your messages and the assistant's replies with their times, a one-line summary of each tool call and the canvas changes of each turn. Provider settings are not included, and API keys, tokens and values of password or key arguments are replaced with `[redacted]`. To get the full system prompt and raw tool output instead, use the chat log export in [Debug Mode](#debug-mode).

### Conversations

Each workflow tab keeps its own named conversations. Use the conversation picker above the chat to start a new one, switch between them, rename one or delete one. A conversation is named after its first message until you rename it. Conversations are saved for each workflow on this computer (up to 10 conversations of 50 messages each) and come back when you open the workflow again.

### Reviewing and Reverting a Turn

A turn that changed the canvas shows **Canvas changes** under the reply, listing tools added, removed and changed and connections added or removed. **Show before and after** lists each changed setting with its old and new value. **Revert this turn** reverses the whole turn. It is available while the canvas is still as the turn left it and no turn is running; after you make other edits, use undo (`Ctrl+Z`) instead. After reverting, **Redo** (`Ctrl+Shift+Z`) brings the turn back.

With **Ask before destructive edits** on, the assistant stops and shows **Approve this change?** before removing tools or replacing a non-empty canvas, listing what would be removed and which tools would lose their input. **Decline** leaves the canvas unchanged and the assistant is told not to retry.

### Continuing Long Tasks

Complex workflows may require multiple steps. If the assistant reaches its step limit, a **Continue** button appears so you can let it keep working.

## Tips

- Be specific about column names, file paths, and conditions for the best results.
- You can ask follow-up questions - the assistant remembers the conversation context.
- **Review generated workflows before running them.** The assistant may make assumptions about your data that are plausible but wrong. A workflow that runs without errors is not necessarily a workflow that produces correct results.
- Use the **Workflow** tab to inspect the generated JSON or Python code at any time.
- Use **Revert this turn**, or undo (`Ctrl+Z`), to reverse a whole assistant turn.
- When in doubt, break complex requests into smaller steps and verify each one before moving on. A five-step conversation that you verify as you go is more reliable than a single prompt that builds everything at once.

## Debug Mode

For advanced users, debug mode expands tool call details in the chat to show full arguments and results. Toggle it with the bug button under the AI tab header. The same row has buttons to export the chat log and to clear the chat history.
