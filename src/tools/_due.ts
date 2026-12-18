import type { CallToolResult } from '@modelcontextprotocol/server';
import { McpToolError, NO_DATE, inBriefWindow, minifiedResult } from '@chrischall/mcp-utils';
import type { FreshbooksClient, ListOptions, ListResult } from '../client.js';
import { dueInvoiceBriefResult, invoiceDueDate, invoiceState } from './_brief.js';

/** Pages one ranged call reads before it stops and says where to continue. */
const MAX_PAGES = 10;
/** FreshBooks' largest page, so a whole invoice list costs as few requests as it can. */
const RANGE_PER_PAGE = 100;

/** An inclusive range of due dates; an omitted end is open. */
export interface DueRange {
  start?: string;
  end?: string;
}

/** The invoices due in a range, and what the range left out. */
export interface DueInvoices extends DueRange {
  items: unknown[];
  /** How many invoices were read to find them. */
  read: number;
  /** How many invoices FreshBooks counts in the list. */
  total: number | null;
  /** The page to continue from when the list was longer than one call reads. */
  next_page: number | null;
  /** Unpaid, sent invoices due before `start`: still owed, but outside the range. */
  unpaid_due_before_start: number;
  /** Unpaid invoices with no due date, which fall in no range. */
  unpaid_undated: number;
  /** FreshBooks counted rows it would not return; see `withVisibilityNote`. */
  note?: string;
}

/**
 * Read the invoice list and keep what is due in `range`. No due-date filter of
 * FreshBooks' own is verified for this endpoint (docs/FRESHBOOKS-API.md), and
 * its list is not known to be in due-date order, so every page is read (from
 * `opts.page`, at most {@link MAX_PAGES}) and filtered here.
 */
export async function listInvoicesDue(
  list: (opts: ListOptions) => ReturnType<FreshbooksClient['accountingList']>,
  range: DueRange,
  opts: ListOptions,
): Promise<DueInvoices> {
  const { start, end } = range;
  if (start !== undefined && end !== undefined && start > end) {
    throw new McpToolError(`start ${start} is after end ${end}.`, { hint: 'Swap them, or omit one.' });
  }
  const perPage = opts.perPage ?? RANGE_PER_PAGE;
  const firstPage = opts.page ?? 1;
  const rows: unknown[] = [];
  let last: ListResult;
  let page = firstPage;
  let more: boolean;
  do {
    last = await list({ ...opts, page, perPage });
    rows.push(...last.items);
    more = last.items.length > 0 && (last.pages !== null ? page < last.pages : last.items.length >= perPage);
    page += 1;
  } while (more && page < firstPage + MAX_PAGES);

  const out: DueInvoices = {
    items: [],
    ...range,
    read: rows.length,
    total: last.total,
    next_page: more ? page : null,
    unpaid_due_before_start: 0,
    unpaid_undated: 0,
    ...(last.note ? { note: last.note } : {}),
  };
  for (const row of rows) {
    const due = invoiceDueDate(row);
    if (inBriefWindow(due, start, end)) {
      out.items.push(row);
      continue;
    }
    const state = invoiceState(row);
    if (state === 'paid') continue;
    if (due === NO_DATE) out.unpaid_undated += 1;
    else if (state !== 'draft' && start !== undefined && due < start) out.unpaid_due_before_start += 1;
  }
  return out;
}

/** The ranged answer in the view asked for. */
export function dueInvoicesResult(due: DueInvoices, brief: boolean): CallToolResult {
  return brief ? dueInvoiceBriefResult(due) : minifiedResult(due);
}
