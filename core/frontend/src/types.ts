export type Role = 'admin' | 'operator' | 'viewer';
export type Locale = 'fr' | 'en';
export type ThemeId = 'ologicos-dark' | 'ologicos-light' | 'custom';
export type Severity = 'info' | 'warning' | 'error' | 'critical';
export type InstanceStatus = 'unknown' | 'ok' | 'degraded' | 'down';

export interface CustomTheme { base: 'dark' | 'light'; accent: string }

export type DisplayMode = 'auto' | 'stacked' | 'carousel' | 'single';
export const DISPLAY_MODES: readonly DisplayMode[] = ['auto', 'stacked', 'carousel', 'single'];

export interface WidgetVariantDef { id: string; defaultSize?: { w: number; h: number }; minStackedHeight?: number; /** Le modèle sait aussi se rendre en vue agrégée (`mode: 'aggregate'`). */ supportsAggregate?: boolean }

export interface WidgetEntry {
  id: string;
  moduleId: string;
  /** `aggregate` : le Widget du module reçoit `instanceIds` (inchangé). `single` : le cœur gère l'affichage multi-instances (`displayMode`). */
  mode: 'single' | 'aggregate';
  /** Hérité : équivaut à `targetInstanceId` pour les anciens widgets. */
  instanceId?: string;
  /** Modèle de widget (`ui.widget.variants` du manifeste). Absent = modèle standard. */
  variant?: string;
  x: number; y: number; w: number; h: number;
  /** Version de grille (`2` = rangées fines ; absent = ancienne grille, migrée au chargement). */
  g?: number;
  /** Absent = ancien widget, migré en `single` au chargement. Défaut des nouveaux widgets : `auto`. */
  displayMode?: DisplayMode;
  targetInstanceId?: string;
  carouselAutoPlay?: boolean;
  carouselIntervalSec?: number;
  includedInstanceIds?: string[];
  focusOnAlert?: boolean;
  /** Colonnes en affichage multi-instances (liste / agrégé). Absent = auto ; toujours bornées par la largeur réelle du widget. */
  columns?: number;
  /** Vue mobile uniquement : rang dans la colonne et hauteur. La disposition du bureau (`x/y/w/h`) n'en dépend pas. */
  mobileOrder?: number;
  mobileHeight?: MobileHeight;
}

export const MOBILE_HEIGHTS = ['s', 'm', 'l'] as const;
export type MobileHeight = (typeof MOBILE_HEIGHTS)[number];

export const DESKTOP_ACCENTS = ['cyan', 'amber', 'emerald', 'violet', 'rose'] as const;
export type DesktopAccent = (typeof DESKTOP_ACCENTS)[number];
/** Icônes proposées pour un bureau (doivent exister dans `components/Icon.tsx` et dans la liste blanche du serveur). */
export const DESKTOP_ICONS = ['grid', 'monitor', 'server', 'activity', 'cpu', 'shield', 'layers', 'globe', 'radar', 'box', 'database', 'home', 'wifi', 'bell', 'key'] as const;

/** Bureau virtuel (`/api/desktops`) : sa propre grille de widgets. `rev` = jeton de compare-and-set. */
export interface Desktop {
  id: string; name: string; icon: string; order: number;
  widgets: WidgetEntry[];
  accentThemeOverride: DesktopAccent | null;
  rev: number;
  /** `shared` : visible en lecture seule par les autres utilisateurs (qui peuvent le dupliquer). Défaut : privé. */
  visibility?: 'private' | 'shared';
}

export interface User {
  id: string; email: string; role: Role; locale: Locale; theme: ThemeId;
  displayName?: string; allowedModules?: '*' | string[]; isActive?: boolean;
  customTheme: CustomTheme | null; desktopLayout: WidgetEntry[]; launcherFavorites?: string[];
  twoFactorEnabled?: boolean; totpEnabled?: boolean; duoEnabled?: boolean; duoAvailable?: boolean; mustSetup2fa?: boolean;
  /** Profil personnel (« Mon profil »). */
  sshPublicKeys?: string[]; username?: string | null; firstName?: string; lastName?: string; mobile?: string; phone?: string; jobTitle?: string; organization?: string; avatar?: string;
  timezone?: string; dateFormat?: 'auto' | 'dmy' | 'mdy' | 'ymd'; timeFormat?: 'auto' | '24h' | '12h';
  notifications?: { inApp: boolean; email: boolean; sound: boolean; minSeverity: 'info' | 'warning' | 'error' | 'critical' };
  smbPasswordSet?: boolean;
  serviceOnly?: boolean; groupIds?: string[];
  /** `local` ou identifiant du fournisseur d'identité externe (LDAP/OIDC). */
  authSource?: string;
  /** Verrouillage après inactivité (préférence) et délai maximal imposé par l'administrateur (0 = aucun). */
  autoLock?: { delayMin: number; action: 'lock' | 'kiosk' };
  autoLockMaxMin?: number;
}

export type FieldType = 'string' | 'number' | 'boolean' | 'select' | 'secret' | 'url' | 'duration';
export interface FieldDef {
  key: string; type: FieldType; label?: string; required?: boolean; encrypted?: boolean;
  default?: unknown; min?: number; max?: number; options?: string[];
}

export interface I18nText { fr: string; en: string }
export type AlertSeverity = 'info' | 'warning' | 'critical';
export interface AlertDefinition {
  eventKey: string; label: I18nText; description: I18nText; defaultEnabled?: boolean; defaultSeverity?: AlertSeverity; defaultConsecutiveCount?: number;
  defaultThreshold?: { value: number; unit: string; min?: number; max?: number };
}
/** Surcharges d'une alerte pour une instance (seuls les écarts aux défauts du manifeste sont stockés). */
export interface AlertPolicy { enabled?: boolean; consecutiveCount?: number; cooldownMinutes?: number; severityOverride?: 'default' | AlertSeverity; thresholdOverride?: number | null }
export interface AlertPoliciesView {
  instanceId: string; moduleId: string; intervalSec: number; definitions: AlertDefinition[]; alertPolicies: Record<string, AlertPolicy>;
}

/** Emplacement d'identifiant qu'une instance peut remplir depuis le coffre-fort (`instanceConfig.credentialSlots`). */
export interface CredentialSlot {
  id: string;
  label: { fr: string; en: string };
  accepts: { type: string; map: Record<string, string>; set?: Record<string, unknown>; values?: Record<string, unknown> }[];
}

export interface Manifest {
  singleton?: boolean;
  /** Services du cœur requis : un module n'est exécutable sur un satellite que si toutes ses permissions sont pontées (voir RunOnPicker). */
  permissions?: string[];
  satellite?: { supported?: boolean; placement?: { modes?: Array<'failover' | 'replicated'> } };
  federation?: { files?: unknown } & Record<string, unknown>;
  id: string; version: string; name: string; description?: string; icon?: string; category?: string;
  connectors?: string[];
  instanceConfig: { autoGenerateFromSchema?: boolean; schema: FieldDef[]; credentialSlots?: CredentialSlot[] };
  alertDefinitions?: AlertDefinition[];
  jobs?: { id: string; defaultInterval?: string; configurable?: boolean }[];
  events?: string[];
  mcp?: { tools?: { name: string; description: string; readOnly?: boolean; destructive?: boolean; adminOnly?: boolean; internal?: boolean }[] };
  /** Services publiables derrière un reverse proxy (registre d'exposition du cœur). */
  exposes?: { id: string }[];
  /** Recette de déploiement, exécutée par le module qui déclare `ui.appDeployer`. */
  deploy?: object;
  ui?: { widget?: { supportsAggregate?: boolean; defaultMultiInstanceMode?: DisplayMode; minStackedHeight?: number; variants?: WidgetVariantDef[] }; workspace?: object; settings?: object; pocket?: PocketManifest; fileOpener?: FileOpenerManifest; appDeployer?: boolean };
}

/** `ui.fileOpener` du manifeste : fichiers que le Workspace du module sait ouvrir. */
export interface FileOpenerManifest { maxBytes?: number; extensions: string[]; filenames?: string[] }

/** `ui.pocket` du manifeste : contributions d'un module à la vue mobile Pocket. */
export interface PocketQuickAction { id: string; tool: string; label: string; icon?: string; confirm?: boolean }
export interface PocketManifest { chat?: boolean; incidents?: { list: string; ack: string }; quickActions?: PocketQuickAction[] }

export interface ModuleInfo {
  id: string; status: 'loaded' | 'error' | 'disabled'; error: string | null; version: string | null; manifest: Manifest | null;
  /** Masqué de l'interface par l'administrateur (Paramètres système → Modules affichés). */
  hidden?: boolean;
}

export interface Instance {
  id: string; moduleId: string; name: string; enabled: boolean; config: Record<string, unknown>;
  status: InstanceStatus; lastSeenAt: string | null; tags: string[]; createdAt: string; updatedAt: string;
  /** slot → id de l'entrée du coffre-fort liée. */
  vaultBindings?: Record<string, string>;
  /** Propriétaire (id utilisateur) et partage : `shared` = visible/utilisable par les autres, `private` = propriétaire + admin. */
  ownerId?: string | null;
  visibility?: 'private' | 'shared';
  /** Droit de modifier / supprimer / changer le partage (propriétaire ou admin). */
  canManage?: boolean;
  /** Satellite d'exécution ; `null` ou absent = console maître. */
  satelliteId?: string | null;
  /** Placement multi-nœuds (cluster) ; `null` dans `nodes` = console maître. Absent = mono-nœud d'après `satelliteId`. */
  placement?: Placement;
  /** Dernier résultat par nœud (clé `master` ou id de satellite) pour un placement répliqué. */
  placementState?: Record<string, { status: string; online?: boolean; lastRunAt?: string | null }>;
}

export type PlacementMode = 'single' | 'failover' | 'replicated';
export interface Placement { mode: PlacementMode; nodes: Array<string | null>; failback: boolean; graceSeconds: number }

export interface SystemEvent {
  id: string; ts: string; type: string; severity: Severity;
  moduleId: string | null; instanceId: string | null; payload: Record<string, unknown>; ack?: boolean;
  /** Courriel du compte à l'origine de l'événement, résolu par `GET /api/events`. */
  actor?: string;
}

/** Props standard des composants UI fournis par les modules. */
export interface WidgetProps { instanceId?: string; instanceIds?: string[]; mode: 'single' | 'aggregate'; /** Rendu dense (mode liste) : facultatif pour les modules. */ compact?: boolean; /** Modèle choisi ; absent = standard. */ variant?: string }
export interface WorkspaceProps { initialInstanceId?: string; initialRef?: string }
export interface SettingsProps {
  moduleId: string;
  instance?: Instance | null;
  /** Valeurs initiales d'une création (ex. service détecté par le scanner réseau). Absent en édition, jamais de secret. */
  defaults?: { name?: string; config?: Record<string, unknown> };
  onClose: () => void;
}
