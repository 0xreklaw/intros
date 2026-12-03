import { PageBody, PageHeader } from "@/components/page-header"
import { McpSetup } from "@/components/mcp-setup"
import { env } from "@/src/config"
import { chatgptPrompt, claudePrompt, cursorPrompt } from "@/src/mcp/setup"
import { publicOrigin } from "@/src/web/public-url"

export const dynamic = "force-dynamic"

export default async function AgentsPage() {
  const setup = {
    origin: await publicOrigin(),
    password: env.APP_PASSWORD ?? "",
  }
  return (
    <>
      <PageHeader
        title="Agents"
        description="Paste a prompt into Cursor, ChatGPT, or Claude. The agent sets up MCP and can run Intros."
      />
      <PageBody>
        <McpSetup
          cursor={cursorPrompt(setup)}
          chatgpt={chatgptPrompt(setup)}
          claude={claudePrompt(setup)}
          passwordSet={Boolean(setup.password)}
        />
      </PageBody>
    </>
  )
}
