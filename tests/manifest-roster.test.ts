import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { checkManifestRoster, listBundleTools } from '@chrischall/mcp-utils/test';

/**
 * `manifest.json`'s tool roster must equal the SERVED roster, both ways, with
 * no blank descriptions. An mcpb host reads this to decide what to show; drift
 * between the manifest and the server otherwise goes unnoticed.
 * (chrischall/fleet-audit#1007)
 */
describe('manifest.json tool roster', () => {
  it('names exactly the served tools', async () => {
    const root = join(import.meta.dirname, '..');
    expect(checkManifestRoster({ root, registered: await listBundleTools({ root }) })).toEqual([]);
  }, 60_000);
});
