export type Lang = 'fr' | 'en';
export interface Bi { fr: string; en: string }
export type SectionType = 'executive-summary' | 'kpi-grid' | 'module-table' | 'chart-block' | 'alerts-digest' | 'text-notes' | 'database_query_report';
export const SECTION_TYPES: SectionType[] = ['executive-summary', 'kpi-grid', 'module-table', 'chart-block', 'alerts-digest', 'text-notes', 'database_query_report'];
export const CATEGORIES = ['infrastructure', 'security-network', 'backup-compliance', 'energy-ops', 'executive'] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SectionConfig = Record<string, any>;
export interface Section { id: string; type: SectionType; title?: Bi; config: SectionConfig }
export interface Schedule { enabled: boolean; frequency: 'daily' | 'weekly' | 'monthly'; dayOfWeek: number; dayOfMonth: number; hour: number; periodDays: number }
export interface Branding { title: Bi; subtitle: Bi; logo: 'default' | 'custom'; orientation: 'portrait' | 'landscape'; format: 'A4' | 'Letter'; toc: boolean; footerPagination: boolean }
export interface PrintDelivery { printerInstanceId: string; copies: number; duplex: boolean; colorMode: 'auto' | 'monochrome' | 'color' }
export interface Delivery { format: 'pdf' | 'html'; storage: string[]; email: { instanceId: string; to: string[] } | null; notify: string[]; print?: PrintDelivery | null }
export type PrinterState = 'ready' | 'printing' | 'toner' | 'error' | 'offline' | 'unknown'
export interface PrinterOption { instanceId: string; name: string; location: string | null; state: PrinterState; ready: boolean; printEnabled: boolean }
export interface DeliveryResult { kind: 'storage' | 'email' | 'notify' | 'print' | 'all'; instanceId: string | null; ok: boolean; code?: string; ref?: string }
export interface TemplateInput { name: Bi; description: string; category: (typeof CATEGORIES)[number]; favorite: boolean; branding: Branding; sections: Section[]; schedule: Schedule; delivery?: Delivery | null }
export interface Template extends TemplateInput { id: string; updatedAt?: string }
export interface Preset extends TemplateInput { presetId: string }

export interface SourceInfo { id: string; moduleId: string; label: Bi; columns: { key: string; label: Bi; type: string }[]; kpis: { key: string; label: Bi; unit: string }[] }
export interface MetricSource { moduleId: string; instances: { id: string; name: string }[] }

export interface ArchiveSummary { id: string; templateId: string; generatedAt: string; generatedBy: string; periodStart: string; periodEnd: string; trigger: 'manual' | 'schedule' | 'mcp'; status: 'ok' | 'degraded'; failedSections?: string[]; deliveries?: DeliveryResult[]; templateSnapshot?: { name: Bi } }
export interface Overview {
  recent: (ArchiveSummary & { templateName?: Bi | null })[]; favorites: { id: string; name: Bi }[]; upcoming: { templateId: string; name: Bi; at: string }[];
}

// ── Section « base de données » ──
export type DbModuleId = 'postgres-manager' | 'mysql-manager' | 'sqlserver-manager' | 'oracle-manager' | 'mongodb-manager';
export type DbMode = 'table' | 'sql' | 'find' | 'aggregate';
export interface DbInstance { moduleId: DbModuleId; engine: string; modes: DbMode[]; instanceId: string; name: string; status: string }
export interface DbSchema { databases?: string[]; objects?: { schema?: string; name: string; kind: string }[]; fields?: { name: string; type: string }[] }
export const DB_FORMATS = ['text', 'number', 'currency', 'date', 'datetime', 'boolean', 'badge'] as const;
export const DB_OPERATIONS = ['sum', 'count', 'avg', 'min', 'max'] as const;
export const DB_FILTER_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'isNull', 'notNull'] as const;
export interface DbFilter { field: string; op: (typeof DB_FILTER_OPS)[number]; value?: string | number | boolean }
export interface DbQuery { mode: DbMode; schema?: string; name?: string; whereFilters?: DbFilter[]; periodField?: string; sql?: string; collection?: string; filterJson?: string; aggregationPipeline?: string }
export interface DbColumn { field: string; label: string; format: (typeof DB_FORMATS)[number]; currency?: string; align?: 'left' | 'center' | 'right'; width?: number }
export interface DbGroup { field: string; label: string; sortDirection?: 'asc' | 'desc'; sortByAggregation?: { index: number; direction: 'asc' | 'desc' }; pageBreakBetweenGroups?: boolean }
export interface DbAggregation { field: string; operation: (typeof DB_OPERATIONS)[number]; label: string }
export interface DbSort { field: string; direction: 'asc' | 'desc'; nullsLast?: boolean }
export interface DbSectionConfig {
  source: { moduleId: DbModuleId | ''; instanceId: string; database: string };
  query: DbQuery; columns: DbColumn[]; groupBy: DbGroup[]; aggregations: DbAggregation[]; sortBy: DbSort[]; summaryOnly: boolean; maxRows: number;
}
export type DataRow =
  | { t: 'group'; level: number; text: string; pageBreak: boolean }
  | { t: 'row'; cells: { text: string; tone: 'ok' | 'warn' | 'danger' | null }[] }
  | { t: 'subtotal' | 'total'; level: number; label: string; span: number; cells: string[] };

// ── Modèle de rendu (calculé par le backend : identique à l'export) ──
export interface MdSeg { text: string; b?: boolean; i?: boolean; c?: boolean }
export type MdBlock = { t: 'h'; level: number; segs: MdSeg[] } | { t: 'p'; segs: MdSeg[] } | { t: 'ul'; items: MdSeg[][] };
export interface Geo {
  width: number; height: number; plot: { x: number; y: number; w: number; h: number };
  yTicks: { v: number; y: number }[]; xTicks: { t: number; x: number }[];
  lines: { index: number; label: string; unit: string; segments: [number, number][][] }[];
}
interface BlockBase { id: string; n: number; title: string }
export type DocBlock = BlockBase & (
  | { kind: 'unavailable'; message: string }
  | { kind: 'text'; md: MdBlock[]; ai: { label: string; md: MdBlock[] } | null }
  | { kind: 'kpi'; items: { label: string; value: string; unavailable: boolean }[] }
  | { kind: 'table'; columns: { label: string; type: string }[]; rows: { text: string; tone: 'ok' | 'warn' | 'danger' | null }[][]; total: number; note: string }
  | { kind: 'data-table'; columns: { label: string; align: 'left' | 'center' | 'right'; width: number }[]; rows: DataRow[]; notes: string[]; empty: boolean }
  | { kind: 'chart'; geo: Geo; partial: string; xLabels: { x: number; text: string }[]; yLabels: { y: number; text: string }[]; legend: { label: string; unit: string; min: string; avg: string; max: string; last: string; error: string | null }[] }
  | { kind: 'alerts'; total: number; groups: { moduleId: string; counts: { warning: number; error: number; critical: number }; events: { ts: string; type: string; severity: string; tone: string }[] }[] }
);
export interface Doc {
  meta: {
    lang: Lang; title: string; subtitle: string; organization: string; logo: string | null; orientation: 'portrait' | 'landscape'; format: 'A4' | 'Letter';
    toc: boolean; footerPagination: boolean; generatedAt: string; generatedBy: string; periodText: string; archiveId: string;
    t: { toc: string; generated: string; period: string; by: string; none: string; noData: string; min: string; avg: string; max: string; last: string; severity: Record<string, string>; archive: string };
  };
  blocks: DocBlock[];
}
