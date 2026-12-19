/**
 * Failure notification webhooks: one Hub-wide webhook (admins and owners)
 * and one per schedule (the schedule's creator). All start switched off.
 */

import type { Schemas } from "./schema";
import { request, requestVoid } from "./http";

export type WebhookSettings = Schemas["WebhookSettingsResponse"];
export type WebhookSettingsUpdate = Schemas["WebhookSettingsUpdate"];
export type WebhookDelivery = Schemas["WebhookDeliveryResponse"];
export type WebhookDeliveries = Schemas["WebhookDeliveriesResponse"];

/** Where a webhook's settings live: the Hub-wide one or a schedule's own. */
export type WebhookScope =
  { kind: "global" } | { kind: "schedule"; scheduleId: string };

function base(scope: WebhookScope): string {
  return scope.kind === "global"
    ? "/notifications/webhook"
    : `/schedules/${scope.scheduleId}/webhook`;
}

export function getWebhook(scope: WebhookScope): Promise<WebhookSettings> {
  return request(base(scope));
}

export function saveWebhook(
  scope: WebhookScope,
  data: WebhookSettingsUpdate,
): Promise<WebhookSettings> {
  return request(base(scope), { method: "PUT", json: data });
}

/** Remove a schedule's webhook. */
export function deleteScheduleWebhook(scheduleId: string): Promise<void> {
  return requestVoid(`/schedules/${scheduleId}/webhook`, { method: "DELETE" });
}

/** Send a test event to the saved URL (works while the webhook is off). */
export function testWebhook(scope: WebhookScope): Promise<WebhookDelivery> {
  return request(`${base(scope)}/test`, { method: "POST" });
}

/** Recent deliveries, newest first. The Hub-wide list includes every schedule's. */
export function listWebhookDeliveries(
  scope: WebhookScope,
  limit = 20,
): Promise<WebhookDeliveries> {
  return request(`${base(scope)}/deliveries`, { query: { limit } });
}
