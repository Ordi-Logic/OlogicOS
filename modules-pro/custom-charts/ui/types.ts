export type ChartType = 'line' | 'area' | 'bar' | 'gauge' | 'stat-sparkline';
export type Range = '15m' | '1h' | '6h' | '24h' | '7d' | '30d';
export const RANGES: Range[] = ['15m', '1h', '6h', '24h', '7d', '30d'];
export const WIDGET_RANGES: Range[] = ['1h', '6h', '24h', '7d'];
export const COLORS = ['series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6'] as const;
export const UNITS = ['W', 'kW', '°C', '%', 'Mbps', 'B/s', 'ms', 'GB'];

export type DbModuleId = 'postgres-manager' | 'mysql-manager' | 'sqlserver-manager' | 'oracle-manager' | 'mongodb-manager';
export interface DbInstance { moduleId: DbModuleId; engine: string; modes: DbMode[]; instanceId: string; name: string }
export type DbMode = 'table' | 'sql' | 'find' | 'aggregate';
export interface DbQuery { mode: DbMode; schema?: string; name?: string; whereFilters?: never[]; sql?: string; collection?: string; filterJson?: string; aggregationPipeline?: string }
export interface DbSpec { database: string; query: DbQuery; timeField: string; valueField?: string }
export interface DbSchema { databases?: string[]; objects?: { schema?: string; name: string; kind: string }[]; fields?: { name: string; type: string }[] }
export interface SeriesDef {
  db?: DbSpec;
  id?: string; label: string; moduleId: string; instanceId: string; metricPath: string; collection?: string;
  aggregation: 'avg' | 'max' | 'min' | 'sum' | 'last'; color: string; yAxisId: 'left' | 'right'; unit: string;
  multiplier: number; offset: number; thresholdValue?: number; thresholdColor?: string;
}
export interface AxisCfg { min?: number; max?: number }
export interface ChartDef {
  id: string; title: { fr: string; en: string }; gridSpan: 1 | 2; height: 'compact' | 'normal' | 'tall'; chartType: ChartType;
  stacked: boolean; smooth: boolean; fill: 'null' | 'linear'; yLeft?: AxisCfg; yRight?: AxisCfg; series: SeriesDef[];
}
export interface Probe { id: string; label: string; eventName: string; jsonPath: string; filter?: { path: string; equals: string }; minIntervalSec: number }
export interface Board { cols: 1 | 2 | 3 | 4; charts: ChartDef[]; probes: Probe[]; title?: string }
export interface BoardResponse { instanceId: string; name: string; config: { refreshSec: number; defaultRange: Range }; board: Board }

export interface Stats { min: number | null; max: number | null; avg: number | null; last: number | null; count: number }
export interface SeriesResult { id: string; points: (number | null)[]; stats: Stats; error?: string }
export interface QueryResult {
  from: number; to: number; bucketMs: number; range: Range; times: number[]; partial: boolean; coverage: number | null;
  charts: { id: string; series: SeriesResult[] }[];
}
export interface CatalogMetric { path: string; collection: string; label?: string; last: number | null; ts: string | null; unitHint: string }
export interface Catalog { modules: { moduleId: string; instances: { id: string; name: string; enabled: boolean; metrics: CatalogMetric[] }[] }[] }
export interface TemplateInfo { id: string; available: boolean; missing: number; board: Board }

export const emptyChart = (n: number): ChartDef => ({
  id: `c${Date.now().toString(36)}${n}`, title: { fr: '', en: '' }, gridSpan: 1, height: 'normal', chartType: 'line', stacked: false, smooth: true, fill: 'null', series: [],
});
export const emptySeries = (n: number): SeriesDef => ({
  label: '', moduleId: '', instanceId: '', metricPath: '', aggregation: 'avg', color: COLORS[n % 6], yAxisId: 'left', unit: '', multiplier: 1, offset: 0,
});
