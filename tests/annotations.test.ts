import { beforeAll, describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { annotationProblems, listBundleTools, type ListedTool } from '@chrischall/mcp-utils/test';

// Hosts read these hints to tell additive creates from irreversible or
// externally visible actions; the spec's defaults (destructive, open-world)
// would mark every create as dangerous. (chrischall/fleet-audit#463)
// Read off the built bundle's tools/list — what a host sees, healthcheck included.
describe('tool annotations', () => {
  let tools: Map<string, ListedTool>;
  beforeAll(async () => {
    const listed = await listBundleTools({ root: join(import.meta.dirname, '..') });
    tools = new Map(listed.map((t) => [t.name, t]));
  }, 60_000);

  it('meets the fleet annotation rules', () => {
    expect(annotationProblems([...tools.values()])).toEqual([]);
  });

  // The inverse test: a write is additive only if a later call in this tool set
  // restores the prior state. Nothing here deletes, voids or archives a client,
  // invoice, payment, expense, project or time entry, so every create is destructive.
  it.each([
    'freshbooks_create_client',
    'freshbooks_create_invoice',
    'freshbooks_record_payment',
    'freshbooks_create_expense',
    'freshbooks_create_project',
    'freshbooks_create_time_entry',
  ])('%s has no inverse, so it is destructive', (name) => {
    expect(tools.get(name)?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('auth_exchange spends a single-use code, so it is destructive', () => {
    expect(tools.get('freshbooks_auth_exchange')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
  });

  it.each(['freshbooks_update_invoice', 'freshbooks_update_estimate', 'freshbooks_send_estimate'])(
    '%s is destructive',
    (name) => {
      expect(tools.get(name)?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    },
  );

  it('accept_estimate is irreversible but idempotent', () => {
    expect(tools.get('freshbooks_accept_estimate')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
  });

  it.each(['freshbooks_decline_estimate', 'freshbooks_auth_url'])(
    '%s never sends a request, so it is read-only and closed-world',
    (name) => {
      expect(tools.get(name)?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    },
  );
});
