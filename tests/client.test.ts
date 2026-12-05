// FreshBooks uses four different error envelopes across its six URL families, so a
// single generic parser is wrong for most of them. These pin each documented shape.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { extractErrorMessage, FreshbooksClient } from '../src/client.js';

describe('extractErrorMessage', () => {
  it('reads the accounting shape (response.errors[])', () => {
    expect(
      extractErrorMessage({ response: { errors: [{ message: 'Client not found.', errno: 1012 }] } }),
    ).toBe('Client not found.');
  });

  it('reads a non-array accounting errors object', () => {
    expect(extractErrorMessage({ response: { errors: { message: 'Bad request', errno: 1001 } } })).toBe(
      'Bad request',
    );
  });

  it('reads the accounting-business shape (errors.details[].reason)', () => {
    expect(
      extractErrorMessage({
        errors: { message: 'Validation failed', details: [{ reason: 'name is required' }] },
      }),
    ).toBe('Validation failed (name is required)');
  });

  it('reads the payments shape (errors.details[].field)', () => {
    expect(
      extractErrorMessage({
        errors: { message: 'Invalid', details: [{ field: 'amount', message: 'must be positive' }] },
      }),
    ).toBe('amount: must be positive');
  });

  it('reads the projects/timetracking flat shape (error)', () => {
    expect(extractErrorMessage({ error: 'Not found' })).toBe('Not found');
  });

  it('returns null when nothing recognizable is present', () => {
    expect(extractErrorMessage({ unexpected: true })).toBeNull();
    expect(extractErrorMessage(null)).toBeNull();
    expect(extractErrorMessage('a string')).toBeNull();
  });
});

/** Build a client wired to a canned response, with credentials present. */
function clientWith(handler: (url: string, init: RequestInit) => Response, storePath: string) {
  const env = process.env;
  env.FRESHBOOKS_CLIENT_ID = 'cid';
  env.FRESHBOOKS_CLIENT_SECRET = 'csecret';
  env.FRESHBOOKS_REFRESH_TOKEN = 'rt';
  const fetchImpl = (async (url: string, init: RequestInit) => {
    if (String(url).includes('/auth/oauth/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'at',
          refresh_token: 'rt2',
          created_at: Math.floor(Date.now() / 1000),
          expires_in: 3600,
        }),
        { status: 200 },
      );
    }
    return handler(String(url), init);
  }) as unknown as typeof fetch;
  return new FreshbooksClient({ fetchImpl, storePath });
}

describe('FreshbooksClient', () => {
  it('resolves all three identifiers from /users/me', async () => {
    const c = clientWith(
      () =>
        new Response(
          JSON.stringify({
            response: {
              identity_id: 42,
              email: 'a@b.com',
              business_memberships: [
                { business: { id: 77213, account_id: 'xZNQ1X', business_uuid: 'uuid-1', name: 'Acme' } },
              ],
            },
          }),
          { status: 200 },
        ),
      '/tmp/fb-client-test-1.json',
    );
    const id = await c.getIdentity();
    expect(id).toMatchObject({
      accountId: 'xZNQ1X',
      businessId: 77213,
      businessUuid: 'uuid-1',
      email: 'a@b.com',
    });
  });

  it('fails usefully when the identity has no business membership', async () => {
    const c = clientWith(
      () => new Response(JSON.stringify({ response: { business_memberships: [] } }), { status: 200 }),
      '/tmp/fb-client-test-2.json',
    );
    await expect(c.getIdentity()).rejects.toThrow(/could not resolve a freshbooks account/i);
  });

  it('tells the caller a 404 is probably the wrong identifier, not a missing record', async () => {
    // The three ids are not interchangeable and FreshBooks just 404s — without this
    // hint the failure reads as "the invoice does not exist", which sends you hunting
    // in the wrong place entirely.
    const c = clientWith((url) => {
      if (url.includes('/users/me')) {
        return new Response(
          JSON.stringify({
            response: { business_memberships: [{ business: { id: 1, account_id: 'acct', business_uuid: 'u' } }] },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ response: { errors: [{ message: 'Not found', errno: 1012 }] } }), {
        status: 404,
      });
    }, '/tmp/fb-client-test-3.json');

    await expect(c.accountingGet('invoices/invoices', 9, 'invoice')).rejects.toMatchObject({
      hint: expect.stringMatching(/accountId|businessId|businessUuid/),
    });
  });

  it('unwraps the accounting envelope and surfaces pagination', async () => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) {
        return new Response(
          JSON.stringify({
            response: { business_memberships: [{ business: { id: 1, account_id: 'acct', business_uuid: 'u' } }] },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          response: { result: { invoices: [{ id: 1 }, { id: 2 }], page: 1, pages: 3, total: 25 } },
        }),
        { status: 200 },
      );
    }, '/tmp/fb-client-test-4.json');

    const res = await c.accountingList('invoices/invoices', 'invoices');
    expect(res.items).toHaveLength(2);
    expect(res).toMatchObject({ page: 1, pages: 3, total: 25 });
  });
});

describe('errors delivered with a 200 status (live-observed)', () => {
  // FreshBooks' accounting family returns some failures as HTTP 200 with an
  // `response.errors[]` body and NO `response.result`. Observed live: `items` on an
  // account without that feature answers 200 + errno 12001 "You do not have access to
  // items." Checking only `res.ok` turns that into a silently empty list, which reads
  // as "you have no items" rather than "you cannot see items".
  it('surfaces a 200 + response.errors body as an error, not an empty result', async () => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) {
        return new Response(
          JSON.stringify({
            response: { business_memberships: [{ business: { id: 1, account_id: 'acct', business_uuid: 'u' } }] },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          response: { errors: [{ errno: 12001, message: 'You do not have access to items.' }] },
        }),
        { status: 200 },
      );
    }, '/tmp/fb-client-test-5.json');

    await expect(c.accountingList('items/items', 'items')).rejects.toThrow(/do not have access to items/i);
  });
});

describe('accountId resolution (live-observed)', () => {
  // Live: business.account_id came back NULL on a real owner account, while the usable
  // accountId sat at roles[0].accountid. Trusting business.account_id alone makes every
  // accounting call target `/accounting/account/null/...`.
  it('falls back to roles[].accountid when business.account_id is null', async () => {
    const c = clientWith(
      () =>
        new Response(
          JSON.stringify({
            response: {
              identity_id: 1,
              email: 'a@b.com',
              roles: [{ role: 'client', accountid: 'XyM7Y3' }],
              business_memberships: [
                { role: 'owner', business: { id: 14754156, account_id: null, business_uuid: 'u', name: '' } },
              ],
            },
          }),
          { status: 200 },
        ),
      '/tmp/fb-client-test-6.json',
    );
    const id = await c.getIdentity();
    expect(id.accountId).toBe('XyM7Y3');
    expect(id.businessId).toBe(14754156);
  });

  it('falls back to business_clients[].account_id as a last resort', async () => {
    const c = clientWith(
      () =>
        new Response(
          JSON.stringify({
            response: {
              business_memberships: [
                {
                  business: {
                    id: 5,
                    account_id: null,
                    business_uuid: 'u',
                    business_clients: [{ account_id: 'ZZ9' }],
                  },
                },
              ],
            },
          }),
          { status: 200 },
        ),
      '/tmp/fb-client-test-7.json',
    );
    expect((await c.getIdentity()).accountId).toBe('ZZ9');
  });
});

describe('account role and 403 handling (live-observed)', () => {
  // Live finding: an identity can be OWNER of a business that has no accounting
  // account (business.account_id === null) while its only accounting role is
  // `client` on someone else's account. Reads succeed there; every write 403s.
  // A bare "Permission Denied" sends you looking at OAuth scopes, which are fine.
  it('reports the role held on the resolved account', async () => {
    const c = clientWith(
      () =>
        new Response(
          JSON.stringify({
            response: {
              roles: [{ role: 'client', accountid: 'XyM7Y3' }],
              business_memberships: [{ role: 'owner', business: { id: 1, account_id: null, business_uuid: 'u' } }],
            },
          }),
          { status: 200 },
        ),
      '/tmp/fb-client-test-8.json',
    );
    const id = await c.getIdentity();
    expect(id.accountId).toBe('XyM7Y3');
    expect(id.accountRole).toBe('client');
  });

  it('explains a 403 in terms of account role, not scopes', async () => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) {
        return new Response(
          JSON.stringify({
            response: {
              roles: [{ role: 'client', accountid: 'acct' }],
              business_memberships: [{ role: 'owner', business: { id: 1, account_id: null, business_uuid: 'u' } }],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ response: { errors: [{ message: 'Permission Denied.' }] } }), {
        status: 403,
      });
    }, '/tmp/fb-client-test-9.json');

    await expect(c.accountingWrite('users/clients', 'client', { email: 'x@example.com' })).rejects.toMatchObject(
      { hint: expect.stringMatching(/client|owner|admin/i) },
    );
  });
});

describe('business-scoped families (projects / timetracking / comments)', () => {
  // A different id (businessId, not accountId), a different envelope (bare, with a
  // `meta` block rather than flat page/pages/total) and a different error shape
  // (`error` string). Reusing the accounting reader here silently returns nothing.
  const identity = {
    response: {
      roles: [{ role: 'owner', accountid: 'acct' }],
      business_memberships: [{ role: 'owner', business: { id: 14754156, account_id: 'acct', business_uuid: 'u' } }],
    },
  };

  it('lists from the bare envelope and reads pagination out of meta', async () => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) return new Response(JSON.stringify(identity), { status: 200 });
      return new Response(
        JSON.stringify({
          meta: { total: 3, per_page: 30, page: 1, pages: 1 },
          projects: [{ id: 1, title: 'Patio' }, { id: 2, title: 'Garage' }, { id: 3, title: 'Deck' }],
        }),
        { status: 200 },
      );
    }, '/tmp/fb-biz-1.json');

    const res = await c.businessList('projects', 'projects', 'projects');
    expect(res.items).toHaveLength(3);
    expect(res).toMatchObject({ page: 1, pages: 1, total: 3 });
  });

  it('targets businessId, not accountId', async () => {
    const seen: string[] = [];
    const c = clientWith((url) => {
      seen.push(url);
      if (url.includes('/users/me')) return new Response(JSON.stringify(identity), { status: 200 });
      return new Response(JSON.stringify({ meta: {}, time_entries: [] }), { status: 200 });
    }, '/tmp/fb-biz-2.json');

    await c.businessList('timetracking', 'time_entries', 'time_entries');
    expect(seen.some((u) => u.includes('/timetracking/business/14754156/time_entries'))).toBe(true);
    expect(seen.some((u) => u.includes('/timetracking/business/acct/'))).toBe(false);
  });

  it('surfaces the flat `error` string these families use', async () => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) return new Response(JSON.stringify(identity), { status: 200 });
      return new Response(JSON.stringify({ error: 'Project not found' }), { status: 404 });
    }, '/tmp/fb-biz-3.json');

    await expect(c.businessGet('projects', 'projects', 9, 'project')).rejects.toThrow(/Project not found/);
  });

  // A 200 whose body lacks the single key is a miss, not a record: hand back null
  // like accountingGet does, never the raw envelope. (chrischall/fleet-audit#847)
  it.each([
    ['an empty body', {}],
    ['a meta-only envelope', { meta: { total: 0 } }],
  ])('returns null when the single key is absent from %s', async (_label, body) => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) return new Response(JSON.stringify(identity), { status: 200 });
      return new Response(JSON.stringify(body), { status: 200 });
    }, '/tmp/fb-biz-4.json');

    await expect(c.businessGet('projects', 'projects', 9, 'project')).resolves.toBeNull();
  });
});

describe('visibility-filtered lists (live-observed)', () => {
  // Live: expenses reported total:16 while returning ZERO rows — the count includes
  // records the identity may not read. Reporting "16 expenses" and showing none, or
  // paging through 16 empty pages, are both wrong.
  it('flags a non-zero total that returned no rows', async () => {
    const c = clientWith((url) => {
      if (url.includes('/users/me')) {
        return new Response(
          JSON.stringify({
            response: { business_memberships: [{ business: { id: 1, account_id: 'acct', business_uuid: 'u' } }] },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ response: { result: { expenses: [], page: 1, pages: 16, per_page: 1, total: 16 } } }),
        { status: 200 },
      );
    }, '/tmp/fb-filtered.json');

    const res = await c.accountingList('expenses/expenses', 'expenses', { perPage: 1 });
    expect(res.items).toHaveLength(0);
    expect(res.total).toBe(16);
    expect(res.note).toMatch(/not visible|permission/i);
  });
});

describe('auto-review findings (PR #2)', () => {
  const identity = {
    response: {
      roles: [{ role: 'owner', accountid: 'acct' }],
      business_memberships: [{ role: 'owner', business: { id: 7, account_id: 'acct', business_uuid: 'u' } }],
    },
  };
  const withIdentity =
    (rest: (url: string) => Response) =>
    (url: string): Response =>
      url.includes('/users/me') ? new Response(JSON.stringify(identity), { status: 200 }) : rest(url);

  it('passes through the extra meta fields the time-entry tool advertises', async () => {
    // The tool description, README and API docs all promise total_logged/total_unbilled.
    // Reading meta for page/pages/total only means an agent asked "how much unbilled time
    // is there?" picks this tool and gets a response with no such field.
    const c = clientWith(
      withIdentity(
        () =>
          new Response(
            JSON.stringify({
              meta: {
                total: 2, per_page: 30, page: 1, pages: 1,
                total_logged: 7200, total_unbilled: 3600, total_logged_per_client: [{ client_id: 1 }],
              },
              time_entries: [{ id: 1 }, { id: 2 }],
            }),
            { status: 200 },
          ),
      ),
      '/tmp/fb-meta.json',
    );
    const res = await c.businessList('timetracking', 'time_entries', 'time_entries');
    expect(res.meta).toMatchObject({ total_logged: 7200, total_unbilled: 3600 });
    // The pagination keys are already surfaced at the top level; don't duplicate them.
    expect(res.meta).not.toHaveProperty('page');
  });

  it('does not claim a permission boundary when you simply paged past the end', async () => {
    // items:0 + total>0 is also true for page 99 of 1 page. Telling the caller those rows
    // are permission-hidden is a confident wrong answer in the opposite direction.
    const c = clientWith(
      withIdentity(
        () =>
          new Response(
            JSON.stringify({ response: { result: { invoices: [], page: 99, pages: 1, per_page: 10, total: 5 } } }),
            { status: 200 },
          ),
      ),
      '/tmp/fb-overpage.json',
    );
    const res = await c.accountingList('invoices/invoices', 'invoices', { page: 99 });
    expect(res.note).toBeUndefined();
  });

  it('still flags the real visibility filter (in range, rows withheld)', async () => {
    const c = clientWith(
      withIdentity(
        () =>
          new Response(
            JSON.stringify({ response: { result: { expenses: [], page: 1, pages: 16, per_page: 1, total: 16 } } }),
            { status: 200 },
          ),
      ),
      '/tmp/fb-filtered2.json',
    );
    expect((await c.accountingList('expenses/expenses', 'expenses', { perPage: 1 })).note).toMatch(/permission/i);
  });

  it('escapes a path-traversing string id instead of retargeting the request', async () => {
    // freshbooks_get_record is the only tool taking a non-numeric id; a `/` or `?` in it
    // would otherwise redirect the call and defeat the enum's bounding of reachable paths.
    const seen: string[] = [];
    const c = clientWith(
      withIdentity((url) => {
        seen.push(url);
        return new Response(JSON.stringify({ response: { result: { tax: null } } }), { status: 200 });
      }),
      '/tmp/fb-escape.json',
    );
    await c.accountingGet('taxes/taxes', '../../systems/systems?x=1', 'tax');
    const call = seen.find((u) => !u.includes('/users/me')) ?? '';
    expect(call).toContain('taxes/taxes/');
    expect(call).not.toContain('../');
    expect(call).toContain('%2F');
  });
});

// FRESHBOOKS_ACCOUNT_ID is not a credential the caller recovers — it is an
// override the connector's OWNER sets on the registration, for the unusual
// identity that belongs to no business. So the advice needs the same
// environment split as the credential advice, for the same reason: on a hosted
// registration "Set FRESHBOOKS_ACCOUNT_ID" names something the reader has no
// way to do, and there is a person who can.
describe('the no-business hint is environment-aware', () => {
  const saved = process.env.MCP_DATA_DIR;
  beforeEach(() => delete process.env.MCP_DATA_DIR);
  afterEach(() => {
    if (saved === undefined) delete process.env.MCP_DATA_DIR;
    else process.env.MCP_DATA_DIR = saved;
  });

  /** An identity that resolves to no account and no business. */
  async function noBusinessHint(): Promise<string> {
    const client = clientWith(
      () =>
        new Response(JSON.stringify({ response: { business_memberships: [], roles: [] } }), {
          status: 200,
        }),
      `/tmp/fb-nobiz-${Math.random().toString(16).slice(2)}.json`,
    );
    try {
      await client.getIdentity();
      throw new Error('expected getIdentity to fail with no business membership');
    } catch (e) {
      const err = e as { message?: string; hint?: string; data?: { hint?: string } };
      return [err.message, err.hint, err.data?.hint].filter(Boolean).join(' ');
    }
  }

  it('points a HOSTED caller at the owner rather than at a shell', async () => {
    process.env.MCP_DATA_DIR = '/data/state/reg_x';
    const text = await noBusinessHint();
    expect(text).toMatch(/owner|owns this connector/i);
    expect(text).not.toMatch(/\bset FRESHBOOKS_ACCOUNT_ID/i);
  });

  it('still tells a LOCAL caller to set it', async () => {
    const text = await noBusinessHint();
    expect(text).toMatch(/\bset FRESHBOOKS_ACCOUNT_ID/i);
  });
});

// An identity can belong to several businesses — its own, plus others where it
// is a member or a client. Taking memberships[0] let the API's ordering decide
// whose books every write landed in, and FRESHBOOKS_ACCOUNT_ID moved only the
// accounting half, so invoices went to one business and projects/time entries
// to another. (chrischall/fleet-audit#114)
describe('identity with several business memberships', () => {
  const savedAccount = process.env.FRESHBOOKS_ACCOUNT_ID;
  const savedBusiness = process.env.FRESHBOOKS_BUSINESS_ID;
  beforeEach(() => {
    delete process.env.FRESHBOOKS_ACCOUNT_ID;
    delete process.env.FRESHBOOKS_BUSINESS_ID;
  });
  afterEach(() => {
    if (savedAccount === undefined) delete process.env.FRESHBOOKS_ACCOUNT_ID;
    else process.env.FRESHBOOKS_ACCOUNT_ID = savedAccount;
    if (savedBusiness === undefined) delete process.env.FRESHBOOKS_BUSINESS_ID;
    else process.env.FRESHBOOKS_BUSINESS_ID = savedBusiness;
  });

  const ME = {
    response: {
      identity_id: 1,
      email: 'a@b.com',
      roles: [
        { role: 'client', accountid: 'CLIENTACCT' },
        { role: 'owner', accountid: 'OWNACCT' },
      ],
      business_memberships: [
        { role: 'client', business: { id: 111, account_id: 'CLIENTACCT', business_uuid: 'u1', name: 'Vendor Co' } },
        { role: 'owner', business: { id: 222, account_id: 'OWNACCT', business_uuid: 'u2', name: 'My Co' } },
      ],
    },
  };

  function multiClient(calls: string[] = []) {
    return clientWith((url, init) => {
      calls.push(`${init.method ?? 'GET'} ${url}`);
      if (url.includes('/users/me')) return new Response(JSON.stringify(ME), { status: 200 });
      if (url.includes('/projects/')) {
        return new Response(JSON.stringify({ project: { id: 9 }, projects: [], meta: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ response: { result: { invoice: { id: 9 }, invoices: [] } } }), {
        status: 200,
      });
    }, `/tmp/fb-multi-${Math.random().toString(16).slice(2)}.json`);
  }

  it('takes businessId from the membership FRESHBOOKS_ACCOUNT_ID names, not memberships[0]', async () => {
    process.env.FRESHBOOKS_ACCOUNT_ID = 'OWNACCT';
    const id = await multiClient().getIdentity();
    expect(id).toMatchObject({ accountId: 'OWNACCT', businessId: 222, businessUuid: 'u2', businessRole: 'owner' });
  });

  it('honours FRESHBOOKS_BUSINESS_ID and derives the matching accountId', async () => {
    process.env.FRESHBOOKS_BUSINESS_ID = '222';
    const id = await multiClient().getIdentity();
    expect(id).toMatchObject({ accountId: 'OWNACCT', businessId: 222, businessName: 'My Co' });
  });

  it('refuses an unknown FRESHBOOKS_BUSINESS_ID and lists the real ones', async () => {
    process.env.FRESHBOOKS_BUSINESS_ID = '999';
    await expect(multiClient().getIdentity()).rejects.toThrow(/999[\s\S]*111[\s\S]*222/);
  });

  it('surfaces every membership in get_identity instead of guessing silently', async () => {
    const id = await multiClient().getIdentity();
    expect(id.businesses).toHaveLength(2);
    expect(id.businesses?.map((b) => b.businessId)).toEqual([111, 222]);
    expect(id.note).toMatch(/FRESHBOOKS_BUSINESS_ID/);
  });

  it('refuses writes while the business is ambiguous, before anything is sent', async () => {
    const calls: string[] = [];
    const c = multiClient(calls);
    await expect(c.accountingWrite('invoices/invoices', 'invoice', { a: 1 })).rejects.toThrow(
      /FRESHBOOKS_BUSINESS_ID/,
    );
    await expect(c.businessWrite('projects', 'projects', 'project', { a: 1 })).rejects.toThrow(
      /FRESHBOOKS_BUSINESS_ID/,
    );
    expect(calls.filter((x) => !x.startsWith('GET'))).toEqual([]);
  });

  it('still allows reads while ambiguous', async () => {
    const c = multiClient();
    await expect(c.accountingList('invoices/invoices', 'invoices')).resolves.toBeDefined();
  });

  it('allows writes once the business is chosen explicitly', async () => {
    process.env.FRESHBOOKS_BUSINESS_ID = '222';
    const calls: string[] = [];
    const c = multiClient(calls);
    await c.businessWrite('projects', 'projects', 'project', { a: 1 });
    await c.accountingWrite('invoices/invoices', 'invoice', { a: 1 });
    expect(calls).toContain('POST https://api.freshbooks.com/projects/business/222/projects');
    expect(calls).toContain('POST https://api.freshbooks.com/accounting/account/OWNACCT/invoices/invoices');
  });

  it('refuses a FRESHBOOKS_ACCOUNT_ID no membership carries when there are several', async () => {
    process.env.FRESHBOOKS_ACCOUNT_ID = 'NOPE';
    await expect(multiClient().getIdentity()).rejects.toThrow(/FRESHBOOKS_BUSINESS_ID/);
  });

  it('refuses FRESHBOOKS_ACCOUNT_ID naming a different business than FRESHBOOKS_BUSINESS_ID', async () => {
    process.env.FRESHBOOKS_BUSINESS_ID = '222';
    process.env.FRESHBOOKS_ACCOUNT_ID = 'CLIENTACCT';
    await expect(multiClient().getIdentity()).rejects.toThrow(/CLIENTACCT[\s\S]*222/);
  });

  it('accepts FRESHBOOKS_ACCOUNT_ID when it matches the chosen business', async () => {
    process.env.FRESHBOOKS_BUSINESS_ID = '222';
    process.env.FRESHBOOKS_ACCOUNT_ID = 'OWNACCT';
    const id = await multiClient().getIdentity();
    expect(id).toMatchObject({ accountId: 'OWNACCT', businessId: 222 });
  });

  // business.account_id has been observed null on a real owner account. With
  // several memberships, falling back to roles[0].accountid pairs the chosen
  // business with whichever account FreshBooks listed first — often a vendor's.
  describe('when the chosen business carries no account_id', () => {
    const NULL_ME = {
      response: {
        identity_id: 1,
        email: 'a@b.com',
        roles: [
          { role: 'client', accountid: 'CLIENTACCT' },
          { role: 'owner', accountid: 'OWNACCT' },
        ],
        business_memberships: [
          { role: 'client', business: { id: 111, account_id: null, business_uuid: 'u1', name: 'Vendor Co' } },
          { role: 'owner', business: { id: 222, account_id: null, business_uuid: 'u2', name: 'My Co' } },
        ],
      },
    };
    function nullClient(calls: string[] = []) {
      return clientWith((url, init) => {
        calls.push(`${init.method ?? 'GET'} ${url}`);
        if (url.includes('/users/me')) return new Response(JSON.stringify(NULL_ME), { status: 200 });
        if (url.includes('/projects/')) {
          return new Response(JSON.stringify({ project: { id: 9 }, projects: [], meta: {} }), { status: 200 });
        }
        return new Response(JSON.stringify({ response: { result: { invoice: { id: 9 }, invoices: [] } } }), {
          status: 200,
        });
      }, `/tmp/fb-multi-null-${Math.random().toString(16).slice(2)}.json`);
    }

    it('refuses accounting writes rather than pairing businessId 222 with the first role account', async () => {
      process.env.FRESHBOOKS_BUSINESS_ID = '222';
      const calls: string[] = [];
      const c = nullClient(calls);
      const id = await c.getIdentity();
      expect(id.businessId).toBe(222);
      expect(id.note).toMatch(/account_id/);
      await expect(c.accountingWrite('invoices/invoices', 'invoice', { a: 1 })).rejects.toThrow(/222/);
      expect(calls.filter((x) => !x.startsWith('GET'))).toEqual([]);
    });

    it('names FRESHBOOKS_ACCOUNT_ID as the way to confirm the pairing', async () => {
      process.env.FRESHBOOKS_BUSINESS_ID = '222';
      const c = nullClient();
      const err = (await c.accountingWrite('invoices/invoices', 'invoice', { a: 1 }).catch((e: unknown) => e)) as {
        hint?: string;
      };
      expect(err.hint).toMatch(/FRESHBOOKS_ACCOUNT_ID/);
    });

    it('still allows project and time-entry writes, which use only the chosen businessId', async () => {
      process.env.FRESHBOOKS_BUSINESS_ID = '222';
      const calls: string[] = [];
      const c = nullClient(calls);
      await expect(c.businessWrite('projects', 'projects', 'project', { a: 1 })).resolves.toBeDefined();
      expect(calls.some((x) => x.startsWith('POST') && x.includes('/projects/business/222/'))).toBe(true);
    });

    it('honours an explicit FRESHBOOKS_BUSINESS_ID + FRESHBOOKS_ACCOUNT_ID pair set by the operator', async () => {
      process.env.FRESHBOOKS_BUSINESS_ID = '222';
      process.env.FRESHBOOKS_ACCOUNT_ID = 'OWNACCT';
      const calls: string[] = [];
      const c = nullClient(calls);
      const id = await c.getIdentity();
      expect(id).toMatchObject({ accountId: 'OWNACCT', businessId: 222 });
      expect(id.note).toMatch(/FRESHBOOKS_ACCOUNT_ID/);
      await expect(c.accountingWrite('invoices/invoices', 'invoice', { a: 1 })).resolves.toBeDefined();
      expect(calls.some((x) => x.startsWith('POST') && x.includes('/accounting/account/OWNACCT/'))).toBe(true);
    });

    it('does not treat FRESHBOOKS_ACCOUNT_ID alone as confirming the pairing', async () => {
      process.env.FRESHBOOKS_ACCOUNT_ID = 'OWNACCT';
      const calls: string[] = [];
      const c = nullClient(calls);
      await expect(c.getIdentity()).rejects.toThrow(/FRESHBOOKS_BUSINESS_ID/);
      expect(calls.filter((x) => !x.startsWith('GET'))).toEqual([]);
    });
  });
});
