// Context-group hints (`_meta.mint`, the mcp-host context-groups contract):
// read off `tools/list`, which is what a host sees, for every tool this server
// serves. The contract rules come from the mcp-utils /test kit; the intent
// table below is this server's decision. Only the mcp-utils healthcheck goes
// unhinted — it takes no `_meta` and joins no group.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createTestHarness,
  expectCanonicalReadContract,
  expectMintHintContract,
  listRegisteredTools,
  mintHintReport,
  type ListedTool,
} from '@chrischall/mcp-utils/test';
import { FreshbooksClient } from '../src/client.js';
import { registerAccountTools } from '../src/tools/account.js';
import { registerAuthTools } from '../src/tools/auth.js';
import { registerEstimateTools } from '../src/tools/estimates.js';
import { registerExpenseTools } from '../src/tools/expenses.js';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';
import { registerInvoicingTools } from '../src/tools/invoicing.js';
import { registerProjectTools } from '../src/tools/projects.js';
import { registerRecordTools } from '../src/tools/records.js';
import { invoiceBriefLine } from '../src/tools/_brief.js';
import { UNTRUSTED_CONTENT_RULE } from '@chrischall/mcp-utils';

/** The intent every tool declares — this table is the assertion, so a new tool cannot skip the decision. */
const EXPECTED_INTENT: Record<string, string> = {
  freshbooks_auth_url: 'other',
  freshbooks_auth_exchange: 'other',
  freshbooks_get_identity: 'lookup',
  freshbooks_list_invoices: 'whats-due',
  freshbooks_get_invoice: 'lookup',
  freshbooks_list_clients: 'lookup',
  freshbooks_get_client: 'lookup',
  freshbooks_list_estimates: 'lookup',
  freshbooks_get_estimate: 'lookup',
  freshbooks_list_payments: 'lookup',
  freshbooks_get_payment: 'lookup',
  freshbooks_list_items: 'lookup',
  freshbooks_get_item: 'lookup',
  freshbooks_create_client: 'change',
  freshbooks_create_invoice: 'change',
  freshbooks_update_invoice: 'change',
  freshbooks_record_payment: 'change',
  freshbooks_accept_estimate: 'change',
  freshbooks_decline_estimate: 'other',
  freshbooks_update_estimate: 'change',
  freshbooks_send_estimate: 'send',
  freshbooks_list_expenses: 'lookup',
  freshbooks_get_expense: 'lookup',
  freshbooks_list_expense_categories: 'lookup',
  freshbooks_create_expense: 'change',
  freshbooks_list_projects: 'lookup',
  freshbooks_get_project: 'lookup',
  freshbooks_create_project: 'change',
  freshbooks_list_time_entries: 'lookup',
  freshbooks_create_time_entry: 'change',
  freshbooks_list_services: 'lookup',
  freshbooks_list_records: 'lookup',
  freshbooks_get_record: 'lookup',
};

const INVOICES = [
  {
    id: 11,
    invoice_number: '0000101',
    organization: 'Example Studio',
    due_date: '2026-11-20',
    v3_status: 'overdue',
    outstanding: { amount: '150.00', code: 'USD' },
  },
  {
    id: 12,
    invoice_number: '0000102',
    fname: 'Sam',
    lname: 'Sample',
    v3_status: 'draft',
    amount: { amount: '75.50', code: 'USD' },
  },
  {
    id: 13,
    invoice_number: '0000103',
    organization: 'A client with a very long organization name that keeps going well past any sensible width',
    due_date: '2026-12-01',
    payment_status: 'unpaid',
    outstanding: { amount: '1200.00', code: 'USD' },
  },
  { id: 14 },
];

/** What the stubbed invoice list answers; a test may swap it for its own page. */
let listBody: Record<string, unknown> = { invoices: INVOICES, page: 1, pages: 1, total: INVOICES.length };

/** When set, the stub answers the requested `page` of these rows at the requested `per_page`. */
let pagedRows: Record<string, unknown>[] | null = null;

function listAnswer(url: string): Record<string, unknown> {
  if (!pagedRows) return listBody;
  const query = new URL(url).searchParams;
  const page = Number(query.get('page') ?? 1);
  const perPage = Number(query.get('per_page') ?? 15);
  return {
    invoices: pagedRows.slice((page - 1) * perPage, page * perPage),
    page,
    pages: Math.ceil(pagedRows.length / perPage),
    total: pagedRows.length,
  };
}

const IDENTITY = {
  response: {
    identity_id: 1,
    email: 'owner@example.com',
    business_memberships: [{ business: { id: 7, account_id: 'acct', business_uuid: 'u', name: 'Example' } }],
  },
};

function stubClient(): { client: FreshbooksClient; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    const u = String(url);
    if (u.includes('/auth/oauth/token')) {
      return new Response(
        JSON.stringify({ access_token: 'at', refresh_token: 'rt2', created_at: Math.floor(Date.now() / 1000), expires_in: 3600 }),
        { status: 200 },
      );
    }
    urls.push(u);
    if (u.includes('/users/me')) return new Response(JSON.stringify(IDENTITY), { status: 200 });
    return new Response(
      JSON.stringify({ response: { result: listAnswer(u) } }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { urls, client: new FreshbooksClient({ fetchImpl, storePath: '/tmp/fb-hints-test.json' }) };
}

async function harness() {
  const { client, urls } = stubClient();
  const h = await createTestHarness((s) => {
    registerAuthTools(s);
    registerAccountTools(s, client);
    registerHealthcheckTools(s, client);
    registerInvoicingTools(s, client);
    registerEstimateTools(s, client);
    registerExpenseTools(s, client);
    registerProjectTools(s, client);
    registerRecordTools(s, client);
  });
  return { h, urls };
}

async function served(): Promise<ListedTool[]> {
  const { client } = stubClient();
  return listRegisteredTools([
    (s) => registerAuthTools(s),
    (s) => registerAccountTools(s, client),
    (s) => registerHealthcheckTools(s, client),
    (s) => registerInvoicingTools(s, client),
    (s) => registerEstimateTools(s, client),
    (s) => registerExpenseTools(s, client),
    (s) => registerProjectTools(s, client),
    (s) => registerRecordTools(s, client),
  ]);
}

/** EXPECTED_INTENT regrouped the way mintHintReport reports it. */
function expectedByIntent(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, intent] of Object.entries(EXPECTED_INTENT)) (out[intent] ??= []).push(name);
  return out;
}

beforeEach(() => {
  pagedRows = null;
  listBody = { invoices: INVOICES, page: 1, pages: 1, total: INVOICES.length };
  process.env.FRESHBOOKS_CLIENT_ID = 'cid';
  process.env.FRESHBOOKS_CLIENT_SECRET = 'csecret';
  process.env.FRESHBOOKS_REFRESH_TOKEN = 'rt';
});

describe('_meta.mint on tools/list', () => {
  it('meets the host contract: money domain, a hint on every tool but the healthcheck', async () => {
    expectMintHintContract(await served(), { prefix: 'freshbooks', domain: 'money' });
  });

  it('declares the intent table for every served tool, so a new tool cannot skip the decision', async () => {
    const { byIntent } = mintHintReport(await served(), { prefix: 'freshbooks' });
    const sorted = (r: Record<string, string[]>) =>
      Object.fromEntries(Object.keys(r).sort().map((k) => [k, [...r[k]].sort()]));
    expect(sorted(byIntent)).toEqual(sorted(expectedByIntent()));
  });

  it('leaves only the mcp-utils healthcheck unhinted', async () => {
    const unhinted = (await served()).filter((t) => !t._meta?.mint).map((t) => t.name);
    expect(unhinted).toEqual(['freshbooks_healthcheck']);
  });

  it('marks one canonical read: the invoice list for whats-due', async () => {
    expect(mintHintReport(await served(), { prefix: 'freshbooks' }).canonical).toEqual(['freshbooks_list_invoices']);
  });

  it('the canonical invoice read names no subject (FreshBooks has no listable subjects) and carries spoken words', async () => {
    const invoices = (await served()).find((t) => t.name === 'freshbooks_list_invoices')!;
    expect(invoices._meta!.mint).toEqual({
      domain: 'money',
      intent: 'whats-due',
      canonical: true,
      when: { start: 'start', end: 'end' },
      aliases: ['invoices', 'unpaid', 'overdue', 'outstanding', 'owed', 'billing'],
    });
  });

  it('records the decision for every canonical read: the invoice list is ranged on the due date', async () => {
    expectCanonicalReadContract(await served(), { freshbooks_list_invoices: 'ranged' });
  });

  it('every canonical read accepts view: brief', async () => {
    const { canonical } = mintHintReport(await served(), { prefix: 'freshbooks' });
    for (const t of (await served()).filter((x) => canonical.includes(x.name))) {
      const view = t.inputSchema?.properties?.view as { enum?: unknown[] } | undefined;
      expect(view?.enum, t.name).toEqual(['full', 'brief']);
    }
  });
});

type Envelope = { untrusted_content: boolean; note: string; data: string[] };

/** The brief answer: one minified untrusted-data envelope whose `data` is the lines. */
async function brief(args: Record<string, unknown> = {}): Promise<Envelope> {
  const { h } = await harness();
  const res = await h.callTool('freshbooks_list_invoices', { view: 'brief', ...args });
  await h.close();
  expect(res.isError).toBeFalsy();
  const content = res.content as Array<{ type: string; text: string }>;
  expect(content).toHaveLength(1);
  expect(content[0].text).not.toMatch(/\n/); // minified
  return JSON.parse(content[0].text) as Envelope;
}

describe('freshbooks_list_invoices view: brief', () => {
  it('fences the lines in the untrusted-data envelope, note first, data: string[]', async () => {
    const env = await brief();
    expect(Object.keys(env)).toEqual(['untrusted_content', 'note', 'data']);
    expect(env.untrusted_content).toBe(true);
    expect(env.note).toMatch(/^Client names below are written in FreshBooks/);
    expect(env.note).toContain(UNTRUSTED_CONTENT_RULE);
    expect(Array.isArray(env.data)).toBe(true);
  });

  it('answers the single note line "-- none" for an empty list', async () => {
    listBody = { invoices: [], page: 1, pages: 0, total: 0 };
    expect((await brief()).data).toEqual(['-- none']);
  });

  it('says how much of the list a page shows: "-- N of M shown"', async () => {
    listBody = { invoices: INVOICES.slice(0, 2), page: 1, pages: 2, total: 4 };
    const { data } = await brief({ per_page: 2 });
    expect(data).toHaveLength(3);
    expect(data[2]).toBe('-- 2 of 4 shown');
  });

  it('says "-- more" when FreshBooks reports further pages but no total', async () => {
    listBody = { invoices: INVOICES.slice(0, 2), page: 1, pages: 3 };
    expect((await brief()).data.at(-1)).toBe('-- more');
  });

  it('keeps the rows FreshBooks will not show visible as a note, not an empty answer', async () => {
    listBody = { invoices: [], page: 1, pages: 1, total: 3 };
    expect((await brief()).data).toEqual(['-- none', '-- 0 of 3 shown']);
  });

  it('answers one line per invoice, ≤ 120 chars, "title — <ISO date | no date> — <status>"', async () => {
    const lines = (await brief()).data;
    expect(lines).toHaveLength(INVOICES.length);
    for (const line of lines) {
      expect(line.length, line).toBeLessThanOrEqual(120);
      expect(line, line).toMatch(/^.+ — (\d{4}-\d{2}-\d{2}|no date) — \S.*$/);
    }
    expect(lines[0]).toBe('Invoice 0000101, Example Studio, 150.00 USD — 2026-11-20 — overdue');
    expect(lines[1]).toBe('Invoice 0000102, Sam Sample, 75.50 USD — no date — draft');
    expect(lines[2]).toMatch(/^Invoice 0000103, A client with a very long .*… — 2026-12-01 — unpaid$/);
    expect(lines[3]).toBe('Invoice 14 — no date — no status');
  });

  it('cuts the WHOLE line to ≤ 120 chars, title first, when the status alone would overflow', () => {
    const line = invoiceBriefLine({
      invoice_number: '9',
      organization: 'Example Studio',
      due_date: '2026-11-20',
      v3_status: 'a status FreshBooks never sends but which is long enough to overflow the line on its own '.repeat(2),
    });
    expect(line.length).toBeLessThanOrEqual(120);
    expect(line.startsWith('Invoice 9')).toBe(true);
    expect(line).toContain(' — 2026-11-20 — a status');
  });

  it('keeps one item on one line when a client name carries a newline', () => {
    const line = invoiceBriefLine({ invoice_number: '9', organization: 'Example\nStudio', v3_status: 'sent' });
    expect(line).toBe('Invoice 9, Example Studio — no date — sent');
  });

  it('passes the page and filters through, the same request the full view sends', async () => {
    const { h, urls } = await harness();
    await h.callTool('freshbooks_list_invoices', { view: 'brief', page: 2, search: { 'search[customerid]': 5 } });
    await h.close();
    const list = urls.find((u) => u.includes('/invoices/invoices'))!;
    expect(list).toContain('page=2');
    expect(decodeURIComponent(list)).toContain('search[customerid]=5');
  });

  it('keeps the full view the default', async () => {
    const { h } = await harness();
    const res = await h.callTool('freshbooks_list_invoices', {});
    await h.close();
    const text = (res.content as Array<{ type: string; text: string }>)[0].text;
    expect(JSON.parse(text)).toMatchObject({ items: [{ id: 11 }, { id: 12 }, { id: 13 }, { id: 14 }], total: 4 });
  });
});

/** An unpaid invoice due on `due_date`, numbered by its id. */
function unpaid(id: number, due_date?: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    invoice_number: String(id),
    ...(due_date ? { due_date } : {}),
    v3_status: 'sent',
    outstanding: { amount: '10.00', code: 'USD' },
    ...over,
  };
}

const PAID = { v3_status: 'paid', outstanding: { amount: '0.00', code: 'USD' } };

describe('freshbooks_list_invoices start/end', () => {
  const WEEK = { start: '2026-12-07', end: '2026-12-13' };

  it('keeps the invoices due in the range, both ends inclusive', async () => {
    pagedRows = [
      unpaid(1, '2026-12-06', PAID),
      unpaid(2, '2026-12-07'),
      unpaid(3, '2026-12-10', PAID),
      unpaid(4, '2026-12-13'),
      unpaid(5, '2026-12-14'),
    ];
    expect((await brief(WEEK)).data).toEqual([
      'Invoice 2, 10.00 USD — 2026-12-07 — sent',
      'Invoice 3, 0.00 USD — 2026-12-10 — paid',
      'Invoice 4, 10.00 USD — 2026-12-13 — sent',
    ]);
  });

  it('leaves an omitted end open', async () => {
    pagedRows = [unpaid(1, '2026-12-01'), unpaid(2, '2026-12-07'), unpaid(3, '2027-01-31')];
    expect((await brief({ end: '2026-12-07' })).data).toHaveLength(2);
    expect((await brief({ start: '2026-12-07' })).data).toEqual([
      '-- 1 unpaid due before 2026-12-07, not shown',
      'Invoice 2, 10.00 USD — 2026-12-07 — sent',
      'Invoice 3, 10.00 USD — 2027-01-31 — sent',
    ]);
  });

  it('counts unpaid invoices due before the range, but not paid or draft ones', async () => {
    pagedRows = [
      unpaid(1, '2026-11-01', { v3_status: 'overdue' }),
      unpaid(2, '2026-12-06'),
      unpaid(3, '2026-11-01', PAID),
      unpaid(4, '2026-11-01', { v3_status: 'draft' }),
    ];
    expect((await brief(WEEK)).data).toEqual(['-- 2 unpaid due before 2026-12-07, not shown', '-- none']);
  });

  it('puts undated open invoices in one note and says nothing of undated paid ones', async () => {
    pagedRows = [unpaid(1, '2026-12-08'), unpaid(2), unpaid(3), unpaid(4, undefined, PAID)];
    expect((await brief(WEEK)).data).toEqual([
      '-- 2 unpaid with no due date, not shown',
      'Invoice 1, 10.00 USD — 2026-12-08 — sent',
    ]);
  });

  it('reads every page, 100 rows at a time, so a match on a later page is found', async () => {
    pagedRows = Array.from({ length: 250 }, (_, i) => unpaid(i + 1, i === 249 ? '2026-12-08' : '2027-01-01'));
    const { h, urls } = await harness();
    const res = await h.callTool('freshbooks_list_invoices', { view: 'brief', ...WEEK, search: { 'search[customerid]': 5 } });
    await h.close();
    const env = JSON.parse((res.content as Array<{ text: string }>)[0].text) as Envelope;
    expect(env.data).toEqual(['Invoice 250, 10.00 USD — 2026-12-08 — sent']);
    const lists = urls.filter((u) => u.includes('/invoices/invoices')).map((u) => new URL(u).searchParams);
    expect(lists.map((q) => [q.get('page'), q.get('per_page')])).toEqual([['1', '100'], ['2', '100'], ['3', '100']]);
    for (const q of lists) {
      expect(q.get('search[customerid]')).toBe('5');
      // The dates are this tool's own filter; no FreshBooks parameter is made up for them.
      expect([...q.keys()].sort()).toEqual(['page', 'per_page', 'search[customerid]']);
    }
  });

  it('says where it stopped when the list is longer than one call reads, and continues from that page', async () => {
    pagedRows = Array.from({ length: 12 }, (_, i) => unpaid(i + 1, i === 11 ? '2026-12-08' : '2027-01-01'));
    expect((await brief({ ...WEEK, per_page: 1 })).data).toEqual([
      '-- read 10 of 12 invoices; page 11 continues',
      '-- none',
      '-- more',
    ]);
    expect((await brief({ ...WEEK, per_page: 1, page: 11 })).data).toEqual([
      '-- read 2 of 12 invoices',
      'Invoice 12, 10.00 USD — 2026-12-08 — sent',
    ]);
  });

  it('says so when FreshBooks counts invoices it does not return', async () => {
    listBody = { invoices: [], page: 1, pages: 1, total: 3 };
    expect((await brief(WEEK)).data).toEqual(['-- read 0 of 3 invoices', '-- none']);
  });

  it('keeps reading full pages when FreshBooks names no page count', async () => {
    listBody = { invoices: [unpaid(1, '2026-12-08')] };
    expect((await brief(WEEK)).data).toEqual(['Invoice 1, 10.00 USD — 2026-12-08 — sent']);
    expect((await brief({ ...WEEK, per_page: 1 })).data.at(-1)).toBe('-- more');
  });

  it('applies the range to the full view too, with the same counts as fields', async () => {
    pagedRows = [unpaid(1, '2026-12-08'), unpaid(2, '2026-12-01'), unpaid(3)];
    const { h } = await harness();
    const res = await h.callTool('freshbooks_list_invoices', WEEK);
    await h.close();
    expect(JSON.parse((res.content as Array<{ text: string }>)[0].text)).toEqual({
      items: [pagedRows[0]],
      ...WEEK,
      read: 3,
      total: 3,
      next_page: null,
      unpaid_due_before_start: 1,
      unpaid_undated: 1,
    });
  });

  it('refuses a range that ends before it starts, and a date that is not one', async () => {
    const { h, urls } = await harness();
    const reversed = await h.callTool('freshbooks_list_invoices', { start: '2026-12-13', end: '2026-12-07' });
    expect(reversed.isError).toBe(true);
    expect((reversed.content as Array<{ text: string }>)[0].text).toContain('start 2026-12-13 is after end 2026-12-07');
    const bad = await h.callTool('freshbooks_list_invoices', { start: 'tomorrow' });
    expect(bad.isError).toBe(true);
    await h.close();
    expect(urls.filter((u) => u.includes('/invoices/invoices'))).toEqual([]);
  });

  it('sends one unchanged request when no date is given', async () => {
    const { h, urls } = await harness();
    await h.callTool('freshbooks_list_invoices', { view: 'brief' });
    await h.close();
    const lists = urls.filter((u) => u.includes('/invoices/invoices'));
    expect(lists).toHaveLength(1);
    expect(new URL(lists[0]).search).toBe('');
  });
});
