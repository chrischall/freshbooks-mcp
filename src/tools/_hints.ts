import { mintMeta } from '@chrischall/mcp-utils/mint';

/**
 * `_meta` for a FreshBooks tool (`_meta.mint`, the mcp-host context-groups
 * contract): every tool here is in the `money` domain.
 *
 * `subject` and `when` name THIS tool's own argument names, never values. The
 * invoice list declares `when` for its due-date range. `subject` is not used:
 * FreshBooks has no per-call set of the person's subjects to list (the account
 * is fixed by the credential; clients are counterparties, not subjects).
 */
export const moneyMeta = mintMeta('money');
