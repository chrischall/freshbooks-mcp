// Packaging invariants that otherwise only fail once a tag exists — after
// release-please has already cut a GitHub Release, when `npm publish --provenance`
// rejects the whole publish and the registry/plugin steps silently skip.
// The fleet-wide checks come from the mcp-utils /test kit; the rest are this
// repo's own decisions.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPackaging, checkReleaseFiles } from '@chrischall/mcp-utils/test';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

describe('packaging', () => {
  const pkg = read('package.json');

  it('passes the fleet packaging checks (package.json, plugin, .mcp.json, server.json, manifest schema)', () => {
    expect(checkPackaging({ root: ROOT })).toEqual([]);
  });

  it('registers every version-bearing file in release-please extra-files, all at one version', () => {
    expect(checkReleaseFiles({ root: ROOT, versionFiles: ['src/version.ts'] })).toEqual([]);
  });

  it('carries no unused dotenv runtime dependency', () => {
    // Nothing loads a .env file (loadDotenvSafely is never called), so dotenv was dead
    // weight in every install. (chrischall/fleet-audit#462)
    expect(pkg.dependencies?.dotenv).toBeUndefined();
  });

  it('lets a Claude Desktop (.mcpb) user choose the business and confirm its accountId', () => {
    // A multi-business identity has writes refused until FRESHBOOKS_BUSINESS_ID is
    // set; the Desktop extension UI can only set what user_config exposes.
    const m = read('manifest.json');
    for (const [key, env] of [
      ['freshbooks_business_id', 'FRESHBOOKS_BUSINESS_ID'],
      ['freshbooks_account_id', 'FRESHBOOKS_ACCOUNT_ID'],
    ]) {
      expect(m.user_config[key], key).toBeDefined();
      expect(m.user_config[key].required, key).toBe(false);
      expect(m.server.mcp_config.env[env]).toBe(`\${user_config.${key}}`);
    }
  });

  it('keeps the mcpb node floor on an LTS release', () => {
    // Not 26 — an LTS floor is what lets LTS users install the .mcpb at all.
    expect(read('manifest.json').compatibility.runtimes.node).toBe('>=22.5');
  });

  it('does not set bump-minor-pre-major', () => {
    // That flag downgrades every breaking change to a minor while below 1.0; it
    // kept this server on 0.x through the SDK v2 migration. The repos that
    // behave correctly omit it.
    expect(read('release-please-config.json').packages['.']['bump-minor-pre-major']).toBeUndefined();
  });
});
