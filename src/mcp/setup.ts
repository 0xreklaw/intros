/**
 * Copy-paste prompts that tell Cursor or ChatGPT how to wire this Intros
 * instance as an MCP server. The page shows them; the person pastes one into
 * their agent.
 */

export interface McpSetup {
  /** Base app URL, no trailing slash. */
  origin: string
  /** App password. Empty when the local server is open without one. */
  password: string
}

export function mcpUrl(setup: McpSetup): string {
  if (!setup.password) return `${setup.origin}/mcp`
  return `${setup.origin}/mcp?token=${encodeURIComponent(setup.password)}`
}

export function cursorPrompt(setup: McpSetup): string {
  const url = `${setup.origin}/mcp`
  const auth = setup.password
    ? {
        url,
        headers: { Authorization: `Bearer ${setup.password}` },
      }
    : { url }
  const config = {
    mcpServers: {
      intros: auth,
    },
  }
  return `Set up the Intros MCP server for me in Cursor, then use it.

1. Create or update \`.cursor/mcp.json\` in this project so it contains exactly this (merge with any other servers I already have; keep the \`intros\` entry):

\`\`\`json
${JSON.stringify(config, null, 2)}
\`\`\`

2. If Cursor does not pick it up, tell me to reload MCP / restart Cursor.
3. Confirm the \`intros\` tools are available (\`list_clients\`, \`find_intros\`, and the rest).
4. Call \`list_clients\`, then help me find who my clients should introduce me to.

Do the file edit yourself. Do not ask me to configure MCP by hand.`
}

export function chatgptPrompt(setup: McpSetup): string {
  const url = mcpUrl(setup)
  return `Connect Intros as a custom MCP server, then use it.

Name: Intros
Server URL: ${url}
Authentication: No authentication

In ChatGPT: open Plugins → Add custom MCP server → paste that URL → choose No authentication → create and enable it.

Once the tools load (\`list_clients\`, \`find_intros\`, and the rest), call \`list_clients\` and help me find who my clients should introduce me to.

If you can add the connector yourself, do that. Otherwise give me only the clicks I still need, then wait for me to enable it and continue.`
}

export function claudePrompt(setup: McpSetup): string {
  const url = `${setup.origin}/mcp`
  const auth = setup.password
    ? {
        type: "http",
        url,
        headers: { Authorization: `Bearer ${setup.password}` },
      }
    : { type: "http", url }
  const config = {
    mcpServers: {
      intros: auth,
    },
  }
  return `Set up the Intros MCP server for me in Claude, then use it.

1. Add this to my Claude MCP config (Claude Code: \`.mcp.json\` in the project, or Claude Desktop config). Merge with any other servers; keep the \`intros\` entry:

\`\`\`json
${JSON.stringify(config, null, 2)}
\`\`\`

2. Reload / restart if the tools do not appear.
3. Confirm \`list_clients\` and \`find_intros\` are available.
4. Call \`list_clients\`, then help me find who my clients should introduce me to.

Do the config edit yourself when you can. Do not ask me to wire MCP by hand.`
}
