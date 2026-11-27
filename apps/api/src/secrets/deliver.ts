// The delivery protocol lives in @scalia/delivery, shared with the agent so the two sides cannot
// drift. This module keeps the API's import path stable.
export type { DeliverableSecret, DeliveredSecret, DeliveryBundle } from "@scalia/delivery";
export { deliverToVm, openDelivery, REDACTION_MIN_LENGTH, redactionValues } from "@scalia/delivery";
