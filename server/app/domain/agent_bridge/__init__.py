"""External agent access: the parts of Loom an outside agent works through.

- `catalog`: the tool catalog (sockets, defaults, field docs) Studio exports.
- `editing`: plain-dict edit operations on a workflow (add, configure,
  connect, remove), with the checks Studio's canvas applies.
- `validation`: structural and config checks for a workflow.
- `live`: the in-memory registry of workflows Studio shares while External
  Agent Access is on, and the connection file that tells a local agent
  where to reach it.

The MCP server in `app.mcp` exposes these to an agent; the HTTP routes in
`app.api.routes.agent_bridge` connect them to Studio.
"""
