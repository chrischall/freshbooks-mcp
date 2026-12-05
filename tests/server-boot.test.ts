// Spawn the REAL built artifacts and drive the MCP handshake: the npm bin with
// node_modules, and the .mcpb bundle alone with NO node_modules (an eager import
// of an externalized dep dies there with ERR_MODULE_NOT_FOUND). No credentials:
// the server must still boot and answer tools/list.
import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 14,
  mustInclude: ['freshbooks_healthcheck', 'freshbooks_get_identity', 'freshbooks_list_invoices'],
  blankEnv: ['FRESHBOOKS_CLIENT_ID', 'FRESHBOOKS_CLIENT_SECRET', 'FRESHBOOKS_REFRESH_TOKEN'],
});
