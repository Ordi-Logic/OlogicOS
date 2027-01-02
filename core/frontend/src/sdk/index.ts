/**
 * API publique du cœur à destination des modules (`import … from '@ologicos/sdk'`).
 * Les modules n'importent RIEN d'autre du cœur : ce fichier est le contrat stable.
 */
export { apiFetch, apiDownload, apiUpload, ApiError } from '../auth/session';
export { useModuleEvents, useUserEvents, sendModuleMessage, useModuleBatchProgress } from './socket';
export type { UserEvent, ModuleBatchProgress } from './socket';
export { useOpenWorkspace, useWorkspaceHandoff, useWorkspaceCloseGuard } from './workspace';
export type { WorkspaceHandoff, FileRef } from './workspace';
export { useFileOpener } from './fileOpener';
export type { FileOpener } from './fileOpener';
export { useAppDeployer } from './appDeployer';
export type { AppDeployer } from './appDeployer';
import { useSyncExternalStore } from 'react';
import { getRunOnDraft, subscribeRunOnDraft } from '../auth/session';
/** Satellite choisi dans la modale d'une NOUVELLE instance (`null` = console maître) ; réactif. */
export const useRunOnDraft = (): string | null => useSyncExternalStore(subscribeRunOnDraft, getRunOnDraft);
export { useOpenInstanceCreator, useOpenInstanceEditor } from './instanceCreator';
export type { InstancePrefill } from './instanceCreator';
export { Markdown } from '../components/Markdown';
export { useInstances, useModules } from './data';
export { useLiveData, useLiveInterval } from './liveData';
export type { LiveData, LiveDataOptions } from './liveData';
export { useModuleSnapshot } from './moduleSnapshot';
export type { ModuleSnapshot, ModuleSnapshotOptions } from './moduleSnapshot';
export { useIsActive } from './activity';
export { useAction } from './action';
export type { RunOptions } from './action';
export { StaleBadge } from '../components/StaleBadge';
export { useReportStale } from '../components/StaleZone';
export { InstancePicker } from '../components/InstancePicker';
export { IntegrationPicker } from '../components/IntegrationPicker';
export { LATEST_RELEASE, RepoPicker, type RepoSelection } from '../components/RepoPicker';
export { CredentialSourcePicker } from '../components/credentials/CredentialSourcePicker';
export { useVaultBindings } from '../components/credentials/useVaultBindings';
export type { VaultBindings } from '../components/credentials/useVaultBindings';
export { useIntegrationOptions } from '../apps/system/integrationsApi';
export type { IntegrationOption, IntegrationCategory } from '../apps/system/integrationsApi';
export { HudPanel, StatusDot, Button, IconButton, Modal, inputClass } from '../components/ui';
export { useConfirm, type ConfirmOptions, type PromptOptions } from '../components/confirm';
import { useAuth } from '../auth/session';
/** Vrai si l'utilisateur connecté a l'un des rôles donnés (l'autorisation réelle reste appliquée par le serveur). */
export const useAuthRole = (roles: string[]) => useAuth((s) => !!s.user && roles.includes(s.user.role));
export { Sparkline, Meter } from '../components/charts';
export { Icon } from '../components/Icon';
export { tm } from '../i18n';
export type { Instance, InstanceStatus, SystemEvent, WidgetProps, WorkspaceProps, SettingsProps, Manifest } from '../types';
/** Vrai dans la vue mobile Pocket : le module peut adapter sa mise en page (tiroirs, cibles tactiles). */
export { useIsPocket } from '../shell/pocket/context';
