import { mintMeta } from '@chrischall/mcp-utils/mint';

/**
 * `_meta` for a FreshBooks tool (`_meta.mint`, the mcp-host context-groups
 * contract): every tool here is in the `money` domain.
 *
 * `subject` and `when` would name THIS tool's own argument names, never values.
 * Neither is used: FreshBooks has no per-call set of the person's subjects to
 * list (the account is fixed by the credential; clients are counterparties,
 * not subjects), and the invoice list takes no date range.
 */
export const moneyMeta = mintMeta('money');
