import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod4"
import {
  MAX_OFFER_CHARS,
  MAX_SEARCH_BUDGET_MICRO,
  SOCIAL_PLATFORMS,
} from "../clients/types"
import { routeApi, type ApiResponse } from "../web/api"

/**
 * Tools an agent uses to run Intros. Every tool calls the same JSON API as the
 * app, so a search from Cursor and a search from the website do the same work.
 * Zod 4 is only for these schemas: the MCP SDK needs its JSON Schema output,
 * and the rest of the app stays on Zod 3.
 */

const INSTRUCTIONS = `Intros finds people your clients can introduce you to.

A client is a company. Start with list_clients.

add_people adds specific people and starts the rest on its own: their network is read, then everyone is rated and the best matches are reviewed. Pass names, or people with an optional company. For a name with no company, the current company is found and added as a client, and the person is added there. A company you name is created when it is not already a client. Pass the whole list in one call. Set start to false to only add them. If a result says queued, the worker is still reading. import_network_status reports that import. You do not need the website open, and you do not need to stay on the call until it finishes.

add_client adds a company by name and website and immediately starts reading who works there and who they know. delete_client removes that company, its employees, and the introductions stored on them. A person who works at a different client is left there. Read list_clients first so you delete the right company. add_employee adds one person to a client and starts that read too. Rating and review follow the read.

Each employee needs handles, not URLs, on the networks turned on in settings. Read them from get_client, then set_employee_accounts. Send all three handles: null clears one. import_network then reads who they follow and who follows them. It spends money (each network stops around one dollar) and can take a few minutes. If the result says queued, the worker continues, then rates and reviews. import_network_status reports the import.

find_intros reads the current ranking: who would buy what this workspace sells. The offer is search.query in settings. Omit the query to use that offer, which the worker keeps up to date. Pass a query only to narrow it, such as "agencies". That spends money and runs in the background. If queued is true or pending is above zero, the worker is still going. Call again with watch true to check. watch does not start work. score true asks for another pass. Review of the best matches happens on its own and can spend the profile budget from settings.

enrich_people fills in a connection from find_intros: profile, email, phone and socials, and returns why they match plus how to reach them. It spends money. Set dryRun true only to preview the cost. get_person reads the same person, including that reason and those contacts.

delete_person removes one person from a client. Pass the client id and the person id from get_client (an employee) or find_intros (a connection). An employee is deleted, including the network stored on them. A connection is removed from that client's introductions. A person who works at a different client is left there. Read the person first so you delete the right one when names match.

get_settings and update_settings cover the offer, the signals to watch for, the profile budget, which countries to keep, and which networks to read. They apply to the whole workspace. search.query is what you sell. search.signals are events to notice in a profile, often with a priority. Changing either rates every client again. A signal is only seen when it is already written on the person. Read settings before you update them, and send the full value: an update replaces that section.`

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

const destructive = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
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
      description:
        "Add a client company by name and website. Starts reading who works there and who they know.",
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
    "delete_client",
    {
      title: "Delete client",
      description:
        "Delete a client company, its employees, and the introductions stored on them. A person who works at a different client is left there. Pass the client id from list_clients. Read the list first when two companies have similar names.",
      inputSchema: z.object({
        clientId: id.describe("Client id from list_clients."),
      }),
      annotations: destructive,
    },
    async ({ clientId }) => run("DELETE", `/api/clients/${clientId}`)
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
        "Add one person at a client by name and start reading who they know.",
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
        "Read who this employee follows and who follows them, on every network enabled in settings. Each network is read up to the accounts-per-network setting, and one network stopping does not skip the others. Spends money. Each network stops at about one dollar. Can take a few minutes. If the result says queued, poll import_network_status.",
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
        "Read who to ask for an introduction: the people most likely to buy what this workspace sells. This is the same ranking the website shows. Omit query to use the offer in settings. A query narrows that offer, spends money, and runs in the background. score true asks for another pass. If queued is true or pending is above zero, the worker is still going; call again with watch true to check. watch does not start work.",
      inputSchema: z.object({
        clientId: id,
        query: z
          .string()
          .trim()
          .max(500)
          .optional()
          .describe(
            'Optional narrow on the offer, such as "agencies". Omit to rank everyone against what you sell.'
          ),
        score: z
          .boolean()
          .default(false)
          .describe(
            "True asks the worker for another pass. False returns the ratings already saved."
          ),
        review: z
          .boolean()
          .default(false)
          .describe(
            "True asks the worker to look again at the best matches. It already does this after rating. Can spend the profile budget."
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
      const text = query?.trim() || null
      // A custom question, or an explicit pass, starts a background rating.
      // A plain read returns the rows the worker has already saved.
      const start =
        !watching && (score === true || review === true || text !== null)
      return run("POST", `/api/clients/${clientId}/search`, {
        query: text,
        score: start,
        review: false,
        watch: watching,
      })
    }
  )

  server.registerTool(
    "delete_person",
    {
      title: "Delete person",
      description:
        "Remove one person from a client. Pass the client id and the person id from get_client or find_intros. An employee is deleted, including the network stored on them. A connection is removed from this client's introductions. A person who works at a different client is left there. Read the person first when two people share a name.",
      inputSchema: z.object({
        clientId: id,
        personId: id.describe("Person id from get_client or find_intros."),
      }),
      annotations: destructive,
    },
    async ({ clientId, personId }) =>
      run("DELETE", `/api/clients/${clientId}/people/${personId}`)
  )

  server.registerTool(
    "get_person",
    {
      title: "Get person",
      description:
        "One connection in full: why they match, email, phone, social profiles, title, company and bio. writeBrief asks the model for a short profile when none is saved for the current facts.",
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
        "Enrich connections from find_intros so you can decide and reach out. Fetches the LinkedIn profile, work email, phone and social profiles, then returns those plus why they match. Spends money. Set dryRun true to preview the cost without fetching.",
      inputSchema: z.object({
        clientId: id,
        personIds: z
          .array(id)
          .min(1)
          .max(50)
          .describe("Person ids from find_intros."),
        dryRun: z.boolean().default(false),
      }),
      annotations: paid,
    },
    async ({ clientId, personIds, dryRun }) =>
      run("POST", `/api/clients/${clientId}/enrich`, {
        personIds,
        dryRun: dryRun === true,
      })
  )

  server.registerTool(
    "get_settings",
    {
      title: "Get settings",
      description:
        "Workspace settings: what you sell, which events to watch for, the profile budget, which networks to read, and which countries to keep or hide.",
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
        "Replace one settings section. Read get_settings first and send the full section. search.query is what you sell. search.signals are events to notice in a profile, often written with a priority. Changing either rates every client again. search.budgetMicro is the most one review may spend on profiles, in millionths of a dollar (1000000 is one dollar). social.platforms is which networks to read. social.maxPerList is how many accounts to keep from each network (10 to 2000). social.mutualOnly keeps only accounts that follow each other. countries.blocked always wins. countries.allowed, when non-empty, keeps only those countries and hides people with no place. Codes are two letters, such as US.",
      inputSchema: z.discriminatedUnion("section", [
        z.object({
          section: z.literal("search"),
          query: z.string().trim().min(1).max(MAX_OFFER_CHARS),
          signals: z
            .string()
            .trim()
            .max(MAX_OFFER_CHARS)
            .optional()
            .default(""),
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
          signals: input.signals,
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
