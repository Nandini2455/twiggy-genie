import { createApp } from './app.js';
import { CONFIG, getActiveLlmProvider } from './config.js';
import { getDb, seedCatalog } from './db/database.js';
import { startOrderSimulator } from './services/simulator.js';

const db = getDb();
const stats = seedCatalog(db);
const llm = getActiveLlmProvider();

const app = createApp(db, {
  getSelfBaseUrl: () => `http://127.0.0.1:${CONFIG.port}`,
});

const server = app.listen(CONFIG.port, () => {
  startOrderSimulator(db, CONFIG.orderSimIntervalMs);
  console.log(`\n🍛 Twiggy & Genie server running on http://localhost:${CONFIG.port}`);
  console.log(`   Catalog: ${stats.restaurants} restaurants, ${stats.dishes} dishes (${stats.injectionsFlagged} prompt injections sanitized)`);
  console.log(`   MCP endpoint: http://localhost:${CONFIG.port}/mcp (Streamable HTTP, Bearer auth)`);
  console.log(`   Eval token:   POST http://localhost:${CONFIG.port}/api/eval/token`);
  console.log(`   Agent engine: ${llm.provider} (${llm.model})\n`);
});

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
