import type { CallToolResult } from '@modelcontextprotocol/server';
import { asRecord, asString, briefDate, briefLine, briefResult, isRecord } from '@chrischall/mcp-utils';
import type { ListResult } from '../client.js';
import type { DueInvoices } from './_due.js';

/**
 * Who writes the brief lines' text: a client's name is typed into FreshBooks by
 * the account's users or by the client itself (its portal profile), never by
 * this server — so the lines ride in the untrusted-data envelope.
 */
const BRIEF_WHO_WROTE =
  "Client names below are written in FreshBooks by the account's users and its clients, not by this server.";

/** A string or finite number from an invoice field, as text; blank → undefined. */
function text(v: unknown): string | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : asString(v);
}

function money(v: unknown): string | undefined {
  if (!isRecord(v)) return undefined;
  const amount = text(v.amount);
  if (amount === undefined) return undefined;
  const code = text(v.code);
  return code ? `${amount} ${code}` : amount;
}

/** The day a line prints for an invoice, which is also the day a date range filters on. */
export function invoiceDueDate(item: unknown): string {
  return briefDate(asRecord(item)?.due_date);
}

/** The status a line prints. A missing one reads "no status" rather than a guess. */
function invoiceStatus(inv: Record<string, unknown>): string {
  return text(inv.v3_status) ?? text(inv.payment_status) ?? text(inv.display_status) ?? 'no status';
}

/**
 * Whether an invoice is settled, not sent yet, or still owed. Nothing left
 * outstanding settles it whatever its status says; an unknown state is open, so
 * it is counted rather than lost.
 */
export function invoiceState(item: unknown): 'paid' | 'draft' | 'open' {
  const inv = asRecord(item) ?? {};
  const owed = isRecord(inv.outstanding) ? text(inv.outstanding.amount) : undefined;
  const status = invoiceStatus(inv);
  if (status === 'draft') return 'draft';
  return status === 'paid' || (owed !== undefined && Number(owed) === 0) ? 'paid' : 'open';
}

/**
 * One FreshBooks invoice as one brief line (the mcp-host context-groups
 * contract, `briefLine`). Read only from fields the invoice carries:
 * `invoice_number` (else `id`), the client (`organization`, else
 * `fname lname`), the amount still owed (`outstanding`, else `amount`),
 * `due_date` (FreshBooks' computed YYYY-MM-DD) and the status (`v3_status`,
 * else `payment_status`, else `display_status`). A missing status reads
 * "no status" rather than a guess.
 */
export function invoiceBriefLine(item: unknown): string {
  const inv = asRecord(item) ?? {};
  const number = text(inv.invoice_number) ?? text(inv.id) ?? '(unnumbered)';
  const person = [text(inv.fname), text(inv.lname)].filter(Boolean).join(' ');
  const who = text(inv.organization) ?? (person || undefined);
  const owed = money(inv.outstanding) ?? money(inv.amount);
  return briefLine({
    title: [`Invoice ${number}`, who, owed].filter(Boolean).join(', '),
    date: invoiceDueDate(inv),
    status: invoiceStatus(inv),
  });
}

/**
 * One page of invoices as the brief answer, notes included: `-- none` for an
 * empty page, then `-- N of M shown` when FreshBooks' total exceeds the rows on
 * the page (which also keeps rows this identity cannot read from vanishing),
 * or `-- more` when only `pages` says another page exists.
 */
export function invoiceBriefResult(list: ListResult): CallToolResult {
  return briefResult(list.items.map(invoiceBriefLine), {
    whoWrote: BRIEF_WHO_WROTE,
    ...(list.total !== null
      ? { total: list.total }
      : { more: list.pages !== null && (list.page ?? 1) < list.pages }),
  });
}

/**
 * The invoices due in a range as the brief answer. What the range leaves out is
 * noted first: how far the read got, unpaid invoices due before it, and
 * unpaid invoices with no due date.
 */
export function dueInvoiceBriefResult(due: DueInvoices): CallToolResult {
  const header: string[] = [];
  if (due.total !== null && due.read < due.total) {
    const next = due.next_page !== null ? `; page ${due.next_page} continues` : '';
    header.push(`read ${due.read} of ${due.total} invoices${next}`);
  }
  if (due.unpaid_due_before_start > 0) {
    header.push(`${due.unpaid_due_before_start} unpaid due before ${due.start}, not shown`);
  }
  if (due.unpaid_undated > 0) header.push(`${due.unpaid_undated} unpaid with no due date, not shown`);
  return briefResult(due.items.map(invoiceBriefLine), {
    whoWrote: BRIEF_WHO_WROTE,
    header,
    more: due.next_page !== null,
  });
}
