import { CopyButton } from "@/components/copy-button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Notice } from "@/components/page-header"

function PromptCard({
  id,
  title,
  hint,
  text,
}: {
  id: string
  title: string
  hint: string
  text: string
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
        </div>
        <CopyButton targetId={id} />
      </CardHeader>
      <CardContent>
        <pre
          id={id}
          className="max-h-64 overflow-auto rounded-md border border-border/70 bg-muted/40 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-foreground"
        >
          {text}
        </pre>
      </CardContent>
    </Card>
  )
}

/** Prompts someone can paste into Cursor, ChatGPT, or Claude to wire MCP. */
export function McpSetup({
  cursor,
  chatgpt,
  claude,
  passwordSet,
}: {
  cursor: string
  chatgpt: string
  claude: string
  passwordSet: boolean
}) {
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-4">
      {!passwordSet ? (
        <Notice tone="info">
          No app password is set. These prompts work on this machine. Set{" "}
          <span className="font-mono">APP_PASSWORD</span> before sharing a
          public URL.
        </Notice>
      ) : null}
      <p className="text-[13px] text-muted-foreground">
        Copy a prompt, paste it into that agent, and let it finish the setup.
      </p>
      <PromptCard
        id="mcp-prompt-cursor"
        title="Cursor"
        hint="Paste into the Cursor agent chat."
        text={cursor}
      />
      <PromptCard
        id="mcp-prompt-chatgpt"
        title="ChatGPT"
        hint="Paste into ChatGPT (agent / plugins)."
        text={chatgpt}
      />
      <PromptCard
        id="mcp-prompt-claude"
        title="Claude"
        hint="Paste into Claude Code or Claude Desktop."
        text={claude}
      />
    </div>
  )
}
