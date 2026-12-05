import type { CallToolResult } from '@modelcontextprotocol/server';
import { asRecord, asString, briefDate, briefLine, briefResult, isRecord } from '@chrischall/mcp-utils';
import type { ListResult } from '../client.js';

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
    date: briefDate(inv.due_date),
    status: text(inv.v3_status) ?? text(inv.payment_status) ?? text(inv.display_status) ?? 'no status',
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
