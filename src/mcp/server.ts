import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod4"
import { MAX_SEARCH_BUDGET_MICRO, SOCIAL_PLATFORMS } from "../clients/types"
import { routeApi, type ApiResponse } from "../web/api"

/**
 * Tools an agent uses to run Intros. Every tool calls the same JSON API as the
 * app, so a search from Cursor and a search from the website do the same work.
 * Zod 4 is only for these schemas: the MCP SDK needs its JSON Schema output,
 * and the rest of the app stays on Zod 3.
 */

const INSTRUCTIONS = `Intros finds people your clients can introduce you to.

A client is a company. Start with list_clients.

add_people adds specific people and starts reading who they know. Pass names, or people with an optional company. For a name with no company, the current company is found and added as a client, and the person is added there. A company you name is created when it is not already a client. Pass the whole list in one call. Set start to false to only add them. If a result says queued, poll import_network_status with that clientId and employeeId.

add_client adds a company by name and website, with no people yet. import_employees then pulls people who work there (this spends money). add_employee adds one person to a client you already have, without starting a lookup.

Each employee needs handles, not URLs, on the networks turned on in settings. Read them from get_client, then set_employee_accounts. Send all three handles: null clears one. import_network then reads who they follow and who follows them. It spends money (it stops around one dollar) and can take a few minutes. If the result says queued, poll import_network_status.

find_intros rates everyone in those networks against a search such as "founders and business owners in marketing". Omit the query to use the default in settings. Scoring spends money. If pending is above zero or queued is true, call find_intros again with watch true until pending is 0. watch does not start work. Then call it with review true for a closer look at the best matches; that can spend the profile budget from settings.

get_person reads one match. enrich_people fetches full LinkedIn profiles. It defaults to a dry run that only reports the cost; set dryRun false to fetch.

get_settings and update_settings cover the default search, the profile budget, which countries to keep, and which networks to read. They apply to the whole workspace. Read settings before you update them, and send the full value: an update replaces that section.`

const id = z.uuid()

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

const writes = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}

const paid = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
}

function toolResult(res: ApiResponse) {
  if (res.status >= 400) {
    const message =
      res.body &&
      typeof res.body === "object" &&
      "error" in res.body &&
      typeof res.body.error === "string"
        ? res.body.error
        : `Request failed (${res.status})`
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: message }],
    }
  }
  const structured =
    res.body && typeof res.body === "object" && !Array.isArray(res.body)
      ? (res.body as Record<string, unknown>)
      : undefined
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(res.body, null, 2) },
    ],
    ...(structured ? { structuredContent: structured } : {}),
  }
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, string>
): Promise<ApiResponse> {
  return routeApi({
    method,
    path,
    query: new URLSearchParams(query),
    readBody: async () => body ?? {},
  })
}

async function run(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, string>
) {
  return toolResult(await call(method, path, body, query))
}

export function createIntrosServer(): McpServer {
  const server = new McpServer(
    {
      name: "intros",
      version: "0.1.0",
      title: "Intros",
      description: "Find people your clients can introduce you to.",
    },
    { instructions: INSTRUCTIONS }
  )

  server.registerTool(
    "list_clients",
    {
      title: "List clients",
      description:
        "List client companies, with how many employees, connections, and strong matches each has.",
      annotations: readOnly,
    },
    async () => run("GET", "/api/clients")
  )

  server.registerTool(
    "get_client",
    {
      title: "Get client",
      description:
        "One client and its employees: name, title, handles, and how many people each employee's network holds.",
      inputSchema: z.object({
        clientId: id.describe("Client id from list_clients."),
      }),
      annotations: readOnly,
    },
    async ({ clientId }) => run("GET", `/api/clients/${clientId}`)
  )

  server.registerTool(
    "add_client",
    {
      title: "Add client",
      description: "Add a client company. Does not look anyone up yet.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200),
        domain: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("Website or domain, such as acme.com."),
      }),
      annotations: writes,
    },
    async (body) => run("POST", "/api/clients", body)
  )

  server.registerTool(
    "add_people",
    {
      title: "Add people",
      description:
        "Add one or more people by full name and start reading who they know. With no company, each person's current company is found and added as a client, or they are added to that company if it already exists. Pass company or clientId to put them on a company you name. Pass the whole list in one call. Set start to false to only add them. If a result says queued, poll import_network_status.",
      inputSchema: z.object({
        people: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(200),
              company: z
                .string()
                .trim()
                .max(200)
                .nullish()
                .describe("Company to use. Omit to use their current company."),
              clientId: id
                .nullish()
                .describe("Existing client to add them to."),
            })
          )
          .max(50)
          .optional(),
        names: z
          .array(z.string().trim().min(1).max(200))
          .max(50)
          .optional()
          .describe(
            "A plain list of full names, when every person should be looked up."
          ),
        company: z
          .string()
          .trim()
          .max(200)
          .nullish()
          .describe("Company for every name in names."),
        clientId: id
          .nullish()
          .describe("Existing client for every name in names."),
        start: z
          .boolean()
          .optional()
          .describe("Start reading their networks. Defaults to true."),
      }),
      annotations: paid,
    },
    async (body) => run("POST", "/api/people", body)
  )

  server.registerTool(
    "add_employee",
    {
      title: "Add employee",
      description:
        "Add one person at a client by name. Does not look up their accounts.",
      inputSchema: z.object({
        clientId: id,
        name: z.string().trim().min(1).max(200),
      }),
      annotations: writes,
    },
    async ({ clientId, name }) =>
      run("POST", `/api/clients/${clientId}/employees`, { name })
  )

  server.registerTool(
    "import_employees",
    {
      title: "Import employees",
      description:
        "Look up people who work at the client, from its domain. Spends money. Safe to run again: people already there are updated, not duplicated.",
      inputSchema: z.object({ clientId: id }),
      annotations: paid,
    },
    async ({ clientId }) =>
      run("POST", `/api/clients/${clientId}/import-employees`)
  )

  server.registerTool(
    "set_employee_accounts",
    {
      title: "Set employee accounts",
      description:
        "Set an employee's handles on X, Instagram, and LinkedIn. Handles only, never URLs: jane, not https://x.com/jane. LinkedIn is the slug, such as jane-doe. Send all three. Null clears one. Read the employee from get_client first so you do not wipe an account you meant to keep.",
      inputSchema: z.object({
        clientId: id,
        employeeId: id.describe("Employee id from get_client."),
        x: z.string().trim().max(200).nullable(),
        instagram: z.string().trim().max(200).nullable(),
        linkedin: z.string().trim().max(500).nullable(),
      }),
      annotations: { ...writes, idempotentHint: true },
    },
    async ({ clientId, employeeId, x, instagram, linkedin }) =>
      run("PUT", `/api/clients/${clientId}/employees/${employeeId}/socials`, {
        x,
        instagram,
        linkedin,
      })
  )

  server.registerTool(
    "import_network",
    {
      title: "Import network",
      description:
        "Read who this employee follows and who follows them, on the networks enabled in settings. Spends money and stops at about one dollar. Can take a few minutes. If the result says queued, poll import_network_status.",
      inputSchema: z.object({
        clientId: id,
        employeeId: id,
      }),
      annotations: paid,
    },
    async ({ clientId, employeeId }) =>
      run(
        "POST",
        `/api/clients/${clientId}/employees/${employeeId}/import-network`
      )
  )

  server.registerTool(
    "import_network_status",
    {
      title: "Import network status",
      description:
        "Whether the latest network import for this employee is queued, running, done, or failed. Does not start one.",
      inputSchema: z.object({
        clientId: id,
        employeeId: id,
      }),
      annotations: readOnly,
    },
    async ({ clientId, employeeId }) =>
      run(
        "GET",
        `/api/clients/${clientId}/employees/${employeeId}/import-network`
      )
  )

  server.registerTool(
    "find_intros",
    {
      title: "Find intros",
      description:
        "Rate people in this client's networks and rank who to ask for an introduction. Omit query to use the default search. score true spends money and judges anyone not judged yet. review true runs a closer pass on the best matches and can spend the profile budget. If pending is above zero or queued is true, call again with watch true until pending is 0. watch only reports progress and does not start work.",
      inputSchema: z.object({
        clientId: id,
        query: z
          .string()
          .trim()
          .max(500)
          .optional()
          .describe(
            'Who you are looking for, such as "founders in marketing". Omit for the default search.'
          ),
        score: z
          .boolean()
          .default(true)
          .describe("False returns saved ratings only and spends nothing."),
        review: z
          .boolean()
          .default(false)
          .describe(
            "Look again at the best matches. Can spend the profile budget."
          ),
        watch: z
          .boolean()
          .default(false)
          .describe("Only report progress. Does not start rating or review."),
      }),
      annotations: paid,
    },
    async ({ clientId, query, score, review, watch }) => {
      const watching = watch === true
      return run("POST", `/api/clients/${clientId}/search`, {
        query: query || null,
        score: watching ? false : score !== false,
        review: watching ? false : review === true,
        watch: watching,
      })
    }
  )

  server.registerTool(
    "get_person",
    {
      title: "Get person",
      description:
        "Everything held on one person in a client's network: title, company, bio, experience, and which employees know them. writeBrief asks the model for a short profile when none is saved for the current facts.",
      inputSchema: z.object({
        clientId: id,
        personId: id.describe("Person id from find_intros."),
        writeBrief: z.boolean().default(false),
      }),
      annotations: { ...writes, idempotentHint: true },
    },
    async ({ clientId, personId, writeBrief }) =>
      run("GET", `/api/clients/${clientId}/people/${personId}`, undefined, {
        write: writeBrief === true ? "1" : "0",
      })
  )

  server.registerTool(
    "enrich_people",
    {
      title: "Enrich people",
      description:
        "Fetch full LinkedIn profiles for people from find_intros, about a tenth of a cent each. dryRun defaults to true and only reports who would be fetched and the cost. Set dryRun false to fetch, then find_intros rates them again on the next search.",
      inputSchema: z.object({
        clientId: id,
        personIds: z.array(id).min(1).max(50),
        dryRun: z.boolean().default(true),
      }),
      annotations: paid,
    },
    async ({ clientId, personIds, dryRun }) =>
      run("POST", `/api/clients/${clientId}/enrich`, {
        personIds,
        dryRun: dryRun !== false,
      })
  )

  server.registerTool(
    "get_settings",
    {
      title: "Get settings",
      description:
        "Workspace settings: the default search and profile budget, which networks to read, and which countries to keep or hide.",
      annotations: readOnly,
    },
    async () => {
      const [search, countries, social] = await Promise.all([
        call("GET", "/api/settings/search"),
        call("GET", "/api/settings/countries"),
        call("GET", "/api/settings/social"),
      ])
      const failed = [search, countries, social].find(
        (res) => res.status >= 400
      )
      if (failed) return toolResult(failed)
      const section = (res: ApiResponse) =>
        res.body && typeof res.body === "object" && "settings" in res.body
          ? res.body.settings
          : res.body
      return toolResult({
        status: 200,
        body: {
          search: section(search),
          countries: section(countries),
          social: section(social),
        },
      })
    }
  )

  server.registerTool(
    "update_settings",
    {
      title: "Update settings",
      description:
        "Replace one settings section. Read get_settings first and send the full section. search.query is the default search. search.budgetMicro is the most one review may spend on profiles, in millionths of a dollar (1000000 is one dollar). social.platforms is which networks to read. social.maxPerList is how many accounts to take from one follower list (10 to 2000). social.mutualOnly keeps only accounts that follow each other. countries.blocked always wins. countries.allowed, when non-empty, keeps only those countries and hides people with no place. Codes are two letters, such as US.",
      inputSchema: z.discriminatedUnion("section", [
        z.object({
          section: z.literal("search"),
          query: z.string().trim().min(1).max(500),
          budgetMicro: z.number().int().min(0).max(MAX_SEARCH_BUDGET_MICRO),
        }),
        z.object({
          section: z.literal("social"),
          platforms: z
            .array(z.enum(SOCIAL_PLATFORMS))
            .max(SOCIAL_PLATFORMS.length),
          maxPerList: z.number().int().min(10).max(2000),
          mutualOnly: z.boolean(),
        }),
        z.object({
          section: z.literal("countries"),
          blocked: z.array(z.string().trim().length(2)).max(300),
          allowed: z.array(z.string().trim().length(2)).max(300),
        }),
      ]),
      annotations: { ...writes, idempotentHint: true },
    },
    async (input) => {
      if (input.section === "search") {
        return run("PUT", "/api/settings/search", {
          query: input.query,
          budgetMicro: input.budgetMicro,
        })
      }
      if (input.section === "social") {
        return run("PUT", "/api/settings/social", {
          platforms: input.platforms,
          maxPerList: input.maxPerList,
          mutualOnly: input.mutualOnly,
        })
      }
      const upper = (codes: string[]) => codes.map((code) => code.toUpperCase())
      return run("PUT", "/api/settings/countries", {
        blocked: upper(input.blocked),
        allowed: upper(input.allowed),
      })
    }
  )

  return server
}
