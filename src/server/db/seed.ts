import { getDb, seedCatalog } from './database.js';

const db = getDb();
const stats = seedCatalog(db);
console.log(
  `Seeded Twiggy catalog: ${stats.restaurants} restaurants, ${stats.dishes} dishes, ${stats.injectionsFlagged} prompt-injection descriptions sanitized.`
);
