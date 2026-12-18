import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { briefWindowParams, isBriefView, minifiedResult } from "@chrischall/mcp-utils";
import type { FreshbooksClient, ListOptions } from "../client.js";
import { CONFIRM_DESCRIPTION, confirmTokenParam, confirmWrite } from "./_confirm.js";
import { lineSchema } from "./_lines.js";
import { assertNonEmptyUpdate } from "./_payload.js";
import { assertClientRecipients, schemaAllowNonClientRecipients } from "./_recipients.js";
import { moneyMeta } from "./_hints.js";
import { invoiceBriefResult } from "./_brief.js";
import { dueInvoicesResult, listInvoicesDue } from "./_due.js";

import { ACCOUNTING_RESOURCES } from "../resources.js";

/**
 * The invoicing subset gets dedicated typed tools; the shared map is the single source of
 * truth for paths so these cannot drift from `freshbooks_list_records`.
 */
const RESOURCES = {
  invoices: ACCOUNTING_RESOURCES.invoices,
  clients: ACCOUNTING_RESOURCES.clients,
  estimates: ACCOUNTING_RESOURCES.estimates,
  payments: ACCOUNTING_RESOURCES.payments,
  items: ACCOUNTING_RESOURCES.items,
} as const;

const pageArgs = z.object({
  page: z.number().int().positive().optional().describe("1-based page number"),
  per_page: z
    .number()
    .int()
    .positive()
    .max(100)
    .optional()
    .describe("Results per page (max 100)"),
  search: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe(
      'Raw FreshBooks filter params passed through verbatim, e.g. {"search[customerid]": 123} or ' +
        '{"include[]": "lines"}. Field names are not validated.',
    ),
});

const { start, end } = briefWindowParams();

const invoiceListArgs = pageArgs.extend({
  start: start.describe(
    "First due date of the range, YYYY-MM-DD, inclusive, in your time zone. Omit for no lower bound.",
  ),
  end: end.describe(
    "Last due date of the range, YYYY-MM-DD, inclusive, in your time zone. Omit for no upper bound.",
  ),
  view: z
    .enum(["full", "brief"])
    .optional()
    .describe(
      '"full" (default) returns FreshBooks\' invoices plus page/pages/total; "brief" returns one line ' +
        "per invoice: Invoice <number>, <client>, <amount> — <due date or \"no date\"> — <status>, " +
        'inside the untrusted-data envelope as data (client names are third-party text), with "-- " note ' +
        'lines for an empty page ("-- none") or a partial one ("-- N of M shown", "-- more"), and for ' +
        "unpaid invoices a start/end range leaves out.",
    ),
});

/** The words a person says for the other lists. */
const LIST_ALIASES: Record<string, string[]> = {
  clients: ["clients", "customers"],
  estimates: ["estimates", "quotes"],
  payments: ["payments", "paid", "money in"],
};

export function registerInvoicingTools(
  server: McpServer,
  client: FreshbooksClient,
): void {
  // ---- Reads -------------------------------------------------------------
  // The invoice list is this server's one canonical read (whats-due: "what's
  // owed / overdue?"), so it alone gains the brief view the host speaks from.
  server.registerTool(
    "freshbooks_list_invoices",
    {
      description:
        "List invoices for the authenticated FreshBooks account — what clients owe, with each " +
        "invoice's due date and status. Supports pagination and raw FreshBooks filter params. " +
        'Returns items plus page/pages/total; view "brief" returns one line per invoice instead. ' +
        "start/end keep the invoices due in that range, paid or not, reading up to 10 pages from " +
        "`page` (next_page says where to continue) and counting what the range leaves out: unpaid " +
        "invoices due before start, which may be overdue, and unpaid ones with no due date. For " +
        "everything overdue, omit start.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: moneyMeta("whats-due", {
        canonical: true,
        when: { start: "start", end: "end" },
        aliases: ["invoices", "unpaid", "overdue", "outstanding", "owed", "billing"],
      }),
      inputSchema: invoiceListArgs,
    },
    async ({ page, per_page, search, view, start, end }) => {
      const read = (opts: ListOptions) =>
        client.accountingList(RESOURCES.invoices.path, RESOURCES.invoices.list, opts);
      const opts = { page, perPage: per_page, filters: search };
      if (start !== undefined || end !== undefined) {
        return dueInvoicesResult(await listInvoicesDue(read, { start, end }, opts), isBriefView(view));
      }
      const list = await read(opts);
      if (isBriefView(view)) return invoiceBriefResult(list);
      return minifiedResult(list);
    },
  );

  for (const [name, res] of Object.entries(RESOURCES)) {
    if (name !== "invoices") {
      server.registerTool(
        `freshbooks_list_${name}`,
        {
          description:
            `List ${name} for the authenticated FreshBooks account. Supports pagination and raw ` +
            `FreshBooks filter params. Returns items plus page/pages/total.`,
          annotations: { readOnlyHint: true, openWorldHint: true },
          _meta: moneyMeta("lookup", LIST_ALIASES[name] ? { aliases: LIST_ALIASES[name] } : {}),
          inputSchema: pageArgs,
        },
        async ({ page, per_page, search }) =>
          minifiedResult(
            await client.accountingList(res.path, res.list, {
              page,
              perPage: per_page,
              filters: search,
            }),
          ),
      );
    }

    server.registerTool(
      `freshbooks_get_${name.replace(/s$/, "")}`,
      {
        description: `Get a single ${name.replace(/s$/, "")} by its numeric FreshBooks id.`,
        annotations: { readOnlyHint: true, openWorldHint: true },
        _meta: moneyMeta("lookup"),
        inputSchema: z.object({
          id: z
            .number()
            .int()
            .positive()
            .describe(`The ${name.replace(/s$/, "")} id`),
        }),
      },
      async ({ id }) =>
        minifiedResult(await client.accountingGet(res.path, id, res.single)),
    );
  }

  // ---- Writes (confirmation-gated) -------------------------------------------
  // destructiveHint is true on every create in this server: no tool here deletes,
  // voids or archives what it creates (invoice soft-delete via vis_state is still an
  // open question in docs/FRESHBOOKS-API.md), so nothing restores the prior state.
  server.registerTool(
    "freshbooks_create_client",
    {
      description:
        "Create a client (customer) in FreshBooks. " + CONFIRM_DESCRIPTION,
      _meta: moneyMeta("change"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: z.object({
        email: z.string().optional().describe("Client's email address"),
        fname: z.string().optional().describe("First name"),
        lname: z.string().optional().describe("Last name"),
        organization: z
          .string()
          .optional()
          .describe("Company / organization name"),
        currency_code: z
          .string()
          .optional()
          .describe('Currency code, e.g. "USD"'),
        fields: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Additional raw FreshBooks client fields, merged into the payload.",
          ),
        confirmToken: confirmTokenParam,
      }),
    },
    async (args, ctx) => {
      const { confirmToken, fields, ...rest } = args;
      const payload = { ...stripUndefined(rest), ...(fields ?? {}) };
      const gate = await confirmWrite(ctx, {
        tool: "freshbooks_create_client",
        action: "client.create",
        summary: "Create FreshBooks client",
        method: "POST",
        path: RESOURCES.clients.path,
        body: { client: payload },
        confirmToken,
        args,
      });
      if (gate) return gate;
      return minifiedResult(
        await client.accountingWrite(
          RESOURCES.clients.path,
          RESOURCES.clients.single,
          payload,
        ),
      );
    },
  );

  server.registerTool(
    "freshbooks_create_invoice",
    {
      description:
        "Create an invoice for a client. Created invoices start as drafts. " + CONFIRM_DESCRIPTION,
      _meta: moneyMeta("change"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: z.object({
        customerid: z
          .number()
          .int()
          .positive()
          .describe("Client id to invoice (see freshbooks_list_clients)"),
        create_date: z.string().optional().describe("Invoice date, YYYY-MM-DD"),
        due_offset_days: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("Days until due"),
        currency_code: z
          .string()
          .optional()
          .describe('Currency code, e.g. "USD"'),
        notes: z.string().optional(),
        lines: z.array(lineSchema).optional().describe("Invoice line items"),
        fields: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Additional raw FreshBooks invoice fields, merged into the payload.",
          ),
        allow_non_client_recipients: schemaAllowNonClientRecipients,
        confirmToken: confirmTokenParam,
      }),
    },
    async (args, ctx) => {
      const { confirmToken, fields, allow_non_client_recipients, ...rest } = args;
      const payload = { ...stripUndefined(rest), ...(fields ?? {}) };
      const gate = await confirmWrite(ctx, {
        tool: "freshbooks_create_invoice",
        action: "invoice.create",
        summary: "Create FreshBooks invoice",
        method: "POST",
        path: RESOURCES.invoices.path,
        body: { invoice: payload },
        options: { allow_non_client_recipients: allow_non_client_recipients === true },
        confirmToken,
        args,
      });
      if (gate) return gate;
      if (payload.email_recipients !== undefined && allow_non_client_recipients !== true) {
        await assertClientRecipients(client, payload.customerid, payload.email_recipients, "the new invoice");
      }
      return minifiedResult(
        await client.accountingWrite(
          RESOURCES.invoices.path,
          RESOURCES.invoices.single,
          payload,
        ),
      );
    },
  );

  server.registerTool(
    "freshbooks_update_invoice",
    {
      description:
        "Update an existing invoice. Only the supplied fields are sent. " + CONFIRM_DESCRIPTION +
        " Note that changing " +
        "an invoice out of draft can email it to the client. email_recipients in fields must be " +
        "addresses on the invoice's client record unless allow_non_client_recipients is set, which " +
        "is only for addresses the user named themselves.",
      _meta: moneyMeta("change"),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: z.object({
        id: z.number().int().positive().describe("Invoice id"),
        fields: z
          .record(z.string(), z.unknown())
          .describe(
            'Raw FreshBooks invoice fields to change, e.g. {"notes": "..."}.',
          ),
        allow_non_client_recipients: schemaAllowNonClientRecipients,
        confirmToken: confirmTokenParam,
      }),
    },
    async (args, ctx) => {
      const { id, fields, allow_non_client_recipients, confirmToken } = args;
      assertNonEmptyUpdate(fields, `invoice ${id}`, 'Pass at least one field in `fields`, e.g. {"notes": "..."}.');
      const gate = await confirmWrite(ctx, {
        tool: "freshbooks_update_invoice",
        action: "invoice.update",
        summary: `Update FreshBooks invoice ${id}`,
        method: "PUT",
        path: `${RESOURCES.invoices.path}/${id}`,
        body: { invoice: fields },
        target: id,
        highlights: {
          ...(fields.email_recipients === undefined ? {} : { recipients: fields.email_recipients }),
          ...(allow_non_client_recipients === true
            ? { warning: "allow_non_client_recipients is set: recipients will NOT be checked against the client." }
            : {}),
        },
        options: { allow_non_client_recipients: allow_non_client_recipients === true },
        confirmToken,
        args,
      });
      if (gate) return gate;
      if (fields.email_recipients !== undefined && allow_non_client_recipients !== true) {
        const invoice = await client.accountingGet(RESOURCES.invoices.path, id, RESOURCES.invoices.single);
        const customerid =
          invoice !== null && typeof invoice === "object"
            ? (invoice as Record<string, unknown>).customerid
            : undefined;
        await assertClientRecipients(client, customerid, fields.email_recipients, `invoice ${id}`);
      }
      return minifiedResult(
        await client.accountingWrite(
          RESOURCES.invoices.path,
          RESOURCES.invoices.single,
          fields,
          { id },
        ),
      );
    },
  );

  server.registerTool(
    "freshbooks_record_payment",
    {
      description:
        "Record a payment against an invoice. " + CONFIRM_DESCRIPTION,
      _meta: moneyMeta("change"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: z.object({
        invoiceid: z
          .number()
          .int()
          .positive()
          .describe("Invoice the payment applies to"),
        amount: z
          .object({
            amount: z
              .string()
              .describe('Decimal amount as a string, e.g. "150.00"'),
            code: z.string().describe('Currency code, e.g. "USD"'),
          })
          .describe("Payment amount"),
        date: z.string().optional().describe("Payment date, YYYY-MM-DD"),
        type: z
          .string()
          .optional()
          .describe('Payment type, e.g. "Check", "Credit"'),
        note: z.string().optional(),
        confirmToken: confirmTokenParam,
      }),
    },
    async (args, ctx) => {
      const { confirmToken, ...rest } = args;
      const payload = stripUndefined(rest);
      const gate = await confirmWrite(ctx, {
        tool: "freshbooks_record_payment",
        action: "payment.create",
        summary: "Record FreshBooks payment",
        method: "POST",
        path: RESOURCES.payments.path,
        body: { payment: payload },
        target: payload.invoiceid as number,
        confirmToken,
        args,
      });
      if (gate) return gate;
      return minifiedResult(
        await client.accountingWrite(
          RESOURCES.payments.path,
          RESOURCES.payments.single,
          payload,
        ),
      );
    },
  );
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined),
  );
}
