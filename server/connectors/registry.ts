import { googleDriveConnector } from './google-drive.ts';
import { googleSheetsConnector } from './google-sheets.ts';
import { httpWebhookConnector } from './http-webhook.ts';
import { messagingConnector } from './messaging.ts';
import type {
  AppConnector,
  ConnectorActionDef,
  ConnectorDescriptor,
  ConnectorTriggerDef,
} from './types.ts';

const CONNECTOR_MAP = new Map<string, AppConnector>();

export function registerConnector(connector: AppConnector): void {
  CONNECTOR_MAP.set(connector.id, connector);
}

registerConnector(messagingConnector);
registerConnector(googleSheetsConnector);
registerConnector(googleDriveConnector);
registerConnector(httpWebhookConnector);

export function getConnector(connectorId: string): AppConnector | undefined {
  return CONNECTOR_MAP.get(connectorId);
}

export function listConnectors(): AppConnector[] {
  return Array.from(CONNECTOR_MAP.values());
}

export function listConnectorDescriptors(): ConnectorDescriptor[] {
  return listConnectors().map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    authType: c.authType,
    requiredScopes: c.requiredScopes,
    credentialFields: c.credentialFields,
    triggers: c.triggers,
    actions: c.actions,
  }));
}

export function findTriggerDef(connectorId: string, triggerId: string): ConnectorTriggerDef | undefined {
  return getConnector(connectorId)?.triggers.find((t) => t.id === triggerId);
}

export function findActionDef(connectorId: string, actionId: string): ConnectorActionDef | undefined {
  return getConnector(connectorId)?.actions.find((a) => a.id === actionId);
}
