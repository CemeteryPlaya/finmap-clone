import * as pg from './schema-pg';
import * as sqlite from './schema-sqlite';

/**
 * Таблицы для сервисов (Р3 плана 2026-10-20-vercel-postgres): по типам — таблицы SQLite, на деле — таблицы диалекта,
 * к которому привязан процесс (bindSchema при открытии базы). Сервисы пишут один код для обоих диалектов; имена,
 * колонки и ключи совпадают (тест паритета).
 */
export type Dialect = 'sqlite' | 'pg';

export let users = sqlite.users;
export let sessions = sqlite.sessions;
export let auditLog = sqlite.auditLog;
export let auditUndo = sqlite.auditUndo;
export let currencies = sqlite.currencies;
export let companies = sqlite.companies;
export let companyAccess = sqlite.companyAccess;
export let projects = sqlite.projects;
export let accounts = sqlite.accounts;
export let categories = sqlite.categories;
export let counterparties = sqlite.counterparties;
export let tags = sqlite.tags;
export let splitPresets = sqlite.splitPresets;
export let userPreferences = sqlite.userPreferences;
export let exchangeRates = sqlite.exchangeRates;
export let fixedRates = sqlite.fixedRates;
export let imports = sqlite.imports;
export let operations = sqlite.operations;
export let operationLines = sqlite.operationLines;
export let operationTags = sqlite.operationTags;
export let attachments = sqlite.attachments;
export let savedFilters = sqlite.savedFilters;
export let stockItemGroups = sqlite.stockItemGroups;
export let stockItems = sqlite.stockItems;
export let stockItemPrices = sqlite.stockItemPrices;
export let stockComboParts = sqlite.stockComboParts;
export let stockWarehouses = sqlite.stockWarehouses;
export let stockDocs = sqlite.stockDocs;
export let stockDocLines = sqlite.stockDocLines;
export let stockBatches = sqlite.stockBatches;
export let stockAllocations = sqlite.stockAllocations;
export let stockDocPayments = sqlite.stockDocPayments;
export let stockDocPostings = sqlite.stockDocPostings;
export let analyticsIndicatorParts = sqlite.analyticsIndicatorParts;
export let analyticsSettings = sqlite.analyticsSettings;
export let workshopSettings = sqlite.workshopSettings;
export let workshopMaterials = sqlite.workshopMaterials;
export let workshopProducts = sqlite.workshopProducts;
export let workshopRecipeLines = sqlite.workshopRecipeLines;
export let workshopShifts = sqlite.workshopShifts;
export let workshopBatches = sqlite.workshopBatches;
export let workshopBatchLines = sqlite.workshopBatchLines;
export let workshopOutputs = sqlite.workshopOutputs;
export let workshopOutputEntries = sqlite.workshopOutputEntries;
export let workshopMoves = sqlite.workshopMoves;
export let workshopPayments = sqlite.workshopPayments;
export let workshopPaymentShifts = sqlite.workshopPaymentShifts;
export let workshopOrders = sqlite.workshopOrders;
export let senetConnections = sqlite.senetConnections;
export let senetOffices = sqlite.senetOffices;
export let senetShifts = sqlite.senetShifts;
export let senetRules = sqlite.senetRules;
export let senetCashMoves = sqlite.senetCashMoves;
export let senetPostings = sqlite.senetPostings;
export let senetReviewItems = sqlite.senetReviewItems;
export let senetSyncRuns = sqlite.senetSyncRuns;
export let senetRaw = sqlite.senetRaw;
export let senetTransactions = sqlite.senetTransactions;
export let senetSoldItems = sqlite.senetSoldItems;
export let senetBarPurchases = sqlite.senetBarPurchases;
export let senetChecks = sqlite.senetChecks;
export let senetRefills = sqlite.senetRefills;
export let senetStock = sqlite.senetStock;
export let senetGoodsMoves = sqlite.senetGoodsMoves;
export let senetLoad = sqlite.senetLoad;
export let senetDataSpans = sqlite.senetDataSpans;
export let senetTickets = sqlite.senetTickets;
export let senetZones = sqlite.senetZones;
export let senetGuestLinks = sqlite.senetGuestLinks;

export const sqliteTables = {
  users: sqlite.users,
  sessions: sqlite.sessions,
  auditLog: sqlite.auditLog,
  auditUndo: sqlite.auditUndo,
  currencies: sqlite.currencies,
  companies: sqlite.companies,
  companyAccess: sqlite.companyAccess,
  projects: sqlite.projects,
  accounts: sqlite.accounts,
  categories: sqlite.categories,
  counterparties: sqlite.counterparties,
  tags: sqlite.tags,
  splitPresets: sqlite.splitPresets,
  userPreferences: sqlite.userPreferences,
  exchangeRates: sqlite.exchangeRates,
  fixedRates: sqlite.fixedRates,
  imports: sqlite.imports,
  operations: sqlite.operations,
  operationLines: sqlite.operationLines,
  operationTags: sqlite.operationTags,
  attachments: sqlite.attachments,
  savedFilters: sqlite.savedFilters,
  stockItemGroups: sqlite.stockItemGroups,
  stockItems: sqlite.stockItems,
  stockItemPrices: sqlite.stockItemPrices,
  stockComboParts: sqlite.stockComboParts,
  stockWarehouses: sqlite.stockWarehouses,
  stockDocs: sqlite.stockDocs,
  stockDocLines: sqlite.stockDocLines,
  stockBatches: sqlite.stockBatches,
  stockAllocations: sqlite.stockAllocations,
  stockDocPayments: sqlite.stockDocPayments,
  stockDocPostings: sqlite.stockDocPostings,
  analyticsIndicatorParts: sqlite.analyticsIndicatorParts,
  analyticsSettings: sqlite.analyticsSettings,
  workshopSettings: sqlite.workshopSettings,
  workshopMaterials: sqlite.workshopMaterials,
  workshopProducts: sqlite.workshopProducts,
  workshopRecipeLines: sqlite.workshopRecipeLines,
  workshopShifts: sqlite.workshopShifts,
  workshopBatches: sqlite.workshopBatches,
  workshopBatchLines: sqlite.workshopBatchLines,
  workshopOutputs: sqlite.workshopOutputs,
  workshopOutputEntries: sqlite.workshopOutputEntries,
  workshopMoves: sqlite.workshopMoves,
  workshopPayments: sqlite.workshopPayments,
  workshopPaymentShifts: sqlite.workshopPaymentShifts,
  workshopOrders: sqlite.workshopOrders,
  senetConnections: sqlite.senetConnections,
  senetOffices: sqlite.senetOffices,
  senetShifts: sqlite.senetShifts,
  senetRules: sqlite.senetRules,
  senetCashMoves: sqlite.senetCashMoves,
  senetPostings: sqlite.senetPostings,
  senetReviewItems: sqlite.senetReviewItems,
  senetSyncRuns: sqlite.senetSyncRuns,
  senetRaw: sqlite.senetRaw,
  senetTransactions: sqlite.senetTransactions,
  senetSoldItems: sqlite.senetSoldItems,
  senetBarPurchases: sqlite.senetBarPurchases,
  senetChecks: sqlite.senetChecks,
  senetRefills: sqlite.senetRefills,
  senetStock: sqlite.senetStock,
  senetGoodsMoves: sqlite.senetGoodsMoves,
  senetLoad: sqlite.senetLoad,
  senetDataSpans: sqlite.senetDataSpans,
  senetTickets: sqlite.senetTickets,
  senetZones: sqlite.senetZones,
  senetGuestLinks: sqlite.senetGuestLinks,
};

export const pgTables = {
  users: pg.users,
  sessions: pg.sessions,
  auditLog: pg.auditLog,
  auditUndo: pg.auditUndo,
  currencies: pg.currencies,
  companies: pg.companies,
  companyAccess: pg.companyAccess,
  projects: pg.projects,
  accounts: pg.accounts,
  categories: pg.categories,
  counterparties: pg.counterparties,
  tags: pg.tags,
  splitPresets: pg.splitPresets,
  userPreferences: pg.userPreferences,
  exchangeRates: pg.exchangeRates,
  fixedRates: pg.fixedRates,
  imports: pg.imports,
  operations: pg.operations,
  operationLines: pg.operationLines,
  operationTags: pg.operationTags,
  attachments: pg.attachments,
  savedFilters: pg.savedFilters,
  stockItemGroups: pg.stockItemGroups,
  stockItems: pg.stockItems,
  stockItemPrices: pg.stockItemPrices,
  stockComboParts: pg.stockComboParts,
  stockWarehouses: pg.stockWarehouses,
  stockDocs: pg.stockDocs,
  stockDocLines: pg.stockDocLines,
  stockBatches: pg.stockBatches,
  stockAllocations: pg.stockAllocations,
  stockDocPayments: pg.stockDocPayments,
  stockDocPostings: pg.stockDocPostings,
  analyticsIndicatorParts: pg.analyticsIndicatorParts,
  analyticsSettings: pg.analyticsSettings,
  workshopSettings: pg.workshopSettings,
  workshopMaterials: pg.workshopMaterials,
  workshopProducts: pg.workshopProducts,
  workshopRecipeLines: pg.workshopRecipeLines,
  workshopShifts: pg.workshopShifts,
  workshopBatches: pg.workshopBatches,
  workshopBatchLines: pg.workshopBatchLines,
  workshopOutputs: pg.workshopOutputs,
  workshopOutputEntries: pg.workshopOutputEntries,
  workshopMoves: pg.workshopMoves,
  workshopPayments: pg.workshopPayments,
  workshopPaymentShifts: pg.workshopPaymentShifts,
  workshopOrders: pg.workshopOrders,
  senetConnections: pg.senetConnections,
  senetOffices: pg.senetOffices,
  senetShifts: pg.senetShifts,
  senetRules: pg.senetRules,
  senetCashMoves: pg.senetCashMoves,
  senetPostings: pg.senetPostings,
  senetReviewItems: pg.senetReviewItems,
  senetSyncRuns: pg.senetSyncRuns,
  senetRaw: pg.senetRaw,
  senetTransactions: pg.senetTransactions,
  senetSoldItems: pg.senetSoldItems,
  senetBarPurchases: pg.senetBarPurchases,
  senetChecks: pg.senetChecks,
  senetRefills: pg.senetRefills,
  senetStock: pg.senetStock,
  senetGoodsMoves: pg.senetGoodsMoves,
  senetLoad: pg.senetLoad,
  senetDataSpans: pg.senetDataSpans,
  senetTickets: pg.senetTickets,
  senetZones: pg.senetZones,
  senetGuestLinks: pg.senetGuestLinks,
};

let bound: Dialect | null = null;

/** Диалект процесса: первая привязка выбирает таблицы, повтор того же — без изменений, другой — ошибка. */
export function bindSchema(dialect: Dialect): void {
  if (bound === dialect) return;
  if (bound !== null) throw new Error(`Схема уже привязана к ${bound}: один процесс — один диалект`);
  bound = dialect;
  if (dialect === 'sqlite') return;
  users = pg.users as unknown as typeof sqlite.users;
  sessions = pg.sessions as unknown as typeof sqlite.sessions;
  auditLog = pg.auditLog as unknown as typeof sqlite.auditLog;
  auditUndo = pg.auditUndo as unknown as typeof sqlite.auditUndo;
  currencies = pg.currencies as unknown as typeof sqlite.currencies;
  companies = pg.companies as unknown as typeof sqlite.companies;
  companyAccess = pg.companyAccess as unknown as typeof sqlite.companyAccess;
  projects = pg.projects as unknown as typeof sqlite.projects;
  accounts = pg.accounts as unknown as typeof sqlite.accounts;
  categories = pg.categories as unknown as typeof sqlite.categories;
  counterparties = pg.counterparties as unknown as typeof sqlite.counterparties;
  tags = pg.tags as unknown as typeof sqlite.tags;
  splitPresets = pg.splitPresets as unknown as typeof sqlite.splitPresets;
  userPreferences = pg.userPreferences as unknown as typeof sqlite.userPreferences;
  exchangeRates = pg.exchangeRates as unknown as typeof sqlite.exchangeRates;
  fixedRates = pg.fixedRates as unknown as typeof sqlite.fixedRates;
  imports = pg.imports as unknown as typeof sqlite.imports;
  operations = pg.operations as unknown as typeof sqlite.operations;
  operationLines = pg.operationLines as unknown as typeof sqlite.operationLines;
  operationTags = pg.operationTags as unknown as typeof sqlite.operationTags;
  attachments = pg.attachments as unknown as typeof sqlite.attachments;
  savedFilters = pg.savedFilters as unknown as typeof sqlite.savedFilters;
  stockItemGroups = pg.stockItemGroups as unknown as typeof sqlite.stockItemGroups;
  stockItems = pg.stockItems as unknown as typeof sqlite.stockItems;
  stockItemPrices = pg.stockItemPrices as unknown as typeof sqlite.stockItemPrices;
  stockComboParts = pg.stockComboParts as unknown as typeof sqlite.stockComboParts;
  stockWarehouses = pg.stockWarehouses as unknown as typeof sqlite.stockWarehouses;
  stockDocs = pg.stockDocs as unknown as typeof sqlite.stockDocs;
  stockDocLines = pg.stockDocLines as unknown as typeof sqlite.stockDocLines;
  stockBatches = pg.stockBatches as unknown as typeof sqlite.stockBatches;
  stockAllocations = pg.stockAllocations as unknown as typeof sqlite.stockAllocations;
  stockDocPayments = pg.stockDocPayments as unknown as typeof sqlite.stockDocPayments;
  stockDocPostings = pg.stockDocPostings as unknown as typeof sqlite.stockDocPostings;
  analyticsIndicatorParts = pg.analyticsIndicatorParts as unknown as typeof sqlite.analyticsIndicatorParts;
  analyticsSettings = pg.analyticsSettings as unknown as typeof sqlite.analyticsSettings;
  workshopSettings = pg.workshopSettings as unknown as typeof sqlite.workshopSettings;
  workshopMaterials = pg.workshopMaterials as unknown as typeof sqlite.workshopMaterials;
  workshopProducts = pg.workshopProducts as unknown as typeof sqlite.workshopProducts;
  workshopRecipeLines = pg.workshopRecipeLines as unknown as typeof sqlite.workshopRecipeLines;
  workshopShifts = pg.workshopShifts as unknown as typeof sqlite.workshopShifts;
  workshopBatches = pg.workshopBatches as unknown as typeof sqlite.workshopBatches;
  workshopBatchLines = pg.workshopBatchLines as unknown as typeof sqlite.workshopBatchLines;
  workshopOutputs = pg.workshopOutputs as unknown as typeof sqlite.workshopOutputs;
  workshopOutputEntries = pg.workshopOutputEntries as unknown as typeof sqlite.workshopOutputEntries;
  workshopMoves = pg.workshopMoves as unknown as typeof sqlite.workshopMoves;
  workshopPayments = pg.workshopPayments as unknown as typeof sqlite.workshopPayments;
  workshopPaymentShifts = pg.workshopPaymentShifts as unknown as typeof sqlite.workshopPaymentShifts;
  workshopOrders = pg.workshopOrders as unknown as typeof sqlite.workshopOrders;
  senetConnections = pg.senetConnections as unknown as typeof sqlite.senetConnections;
  senetOffices = pg.senetOffices as unknown as typeof sqlite.senetOffices;
  senetShifts = pg.senetShifts as unknown as typeof sqlite.senetShifts;
  senetRules = pg.senetRules as unknown as typeof sqlite.senetRules;
  senetCashMoves = pg.senetCashMoves as unknown as typeof sqlite.senetCashMoves;
  senetPostings = pg.senetPostings as unknown as typeof sqlite.senetPostings;
  senetReviewItems = pg.senetReviewItems as unknown as typeof sqlite.senetReviewItems;
  senetSyncRuns = pg.senetSyncRuns as unknown as typeof sqlite.senetSyncRuns;
  senetRaw = pg.senetRaw as unknown as typeof sqlite.senetRaw;
  senetTransactions = pg.senetTransactions as unknown as typeof sqlite.senetTransactions;
  senetSoldItems = pg.senetSoldItems as unknown as typeof sqlite.senetSoldItems;
  senetBarPurchases = pg.senetBarPurchases as unknown as typeof sqlite.senetBarPurchases;
  senetChecks = pg.senetChecks as unknown as typeof sqlite.senetChecks;
  senetRefills = pg.senetRefills as unknown as typeof sqlite.senetRefills;
  senetStock = pg.senetStock as unknown as typeof sqlite.senetStock;
  senetGoodsMoves = pg.senetGoodsMoves as unknown as typeof sqlite.senetGoodsMoves;
  senetLoad = pg.senetLoad as unknown as typeof sqlite.senetLoad;
  senetDataSpans = pg.senetDataSpans as unknown as typeof sqlite.senetDataSpans;
  senetTickets = pg.senetTickets as unknown as typeof sqlite.senetTickets;
  senetZones = pg.senetZones as unknown as typeof sqlite.senetZones;
  senetGuestLinks = pg.senetGuestLinks as unknown as typeof sqlite.senetGuestLinks;
}

/** Диалект, к которому привязан процесс (по умолчанию — SQLite). */
export function currentDialect(): Dialect {
  return bound ?? 'sqlite';
}

/** Все таблицы привязанного диалекта по имени свойства (выгрузка и загрузка базы целиком). */
export function boundTables(): typeof sqliteTables {
  return currentDialect() === 'pg' ? (pgTables as unknown as typeof sqliteTables) : sqliteTables;
}
