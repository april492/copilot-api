import {
  adminModelsResponseSchema,
  modelConfigSnapshotSchema,
  modelVisibilityResponseSchema,
} from "@copilot-api/admin-contracts"

import { jsonRequest, requestAndParse } from "./client"

export function fetchAdminModels() {
  return requestAndParse(adminModelsResponseSchema, "/models")
}

export function fetchModelConfig() {
  return requestAndParse(modelConfigSnapshotSchema, "/model-config")
}

export function saveModelVisibility(modelId: string, hidden: boolean) {
  return requestAndParse(
    modelVisibilityResponseSchema,
    `/model-visibility/${encodeURIComponent(modelId)}`,
    jsonRequest(
      {
        hidden,
      },
      { method: "PUT" },
    ),
  )
}
