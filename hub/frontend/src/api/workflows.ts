/** Workflow storage: files, metadata and revision history. */

import type { Schemas } from "./schema";
import { request, requestBlob, requestText, requestVoid } from "./http";

export type WorkflowMetadata = Schemas["WorkflowMetadata"];

export type WorkflowContent = Schemas["WorkflowContentResponse"];

export type WorkflowListResponse = Schemas["WorkflowListResponse"];

export type WorkflowRevision = Schemas["WorkflowRevisionResponse"];

export type WorkflowRevisionListResponse = Schemas["WorkflowRevisionListResponse"];

export type WorkflowStructuredDiff = Schemas["WorkflowStructuredDiffResponse"];

export type StructuralDiff = Schemas["StructuralDiff"];

export type FieldChange = Schemas["FieldChange"];

/** List workflows (auto-filtered by ownership for regular users). */
export function listWorkflows(params?: {
  folder?: string;
  tag?: string;
  search?: string;
  uploadedBy?: string;
}): Promise<WorkflowListResponse> {
  return request("/workflows", {
    query: {
      folder: params?.folder,
      tag: params?.tag,
      search: params?.search,
      uploaded_by: params?.uploadedBy,
    },
  });
}

export function getWorkflow(id: string): Promise<WorkflowMetadata> {
  return request(`/workflows/${id}`);
}

export function getWorkflowContent(id: string): Promise<WorkflowContent> {
  return request(`/workflows/${id}/content`);
}

export function uploadWorkflow(
  file: File,
  folderPath?: string,
  tags?: string[],
  message?: string
): Promise<{ id: string; name: string; message: string }> {
  const formData = new FormData();
  formData.append("file", file);
  if (folderPath) formData.append("folder_path", folderPath);
  if (tags?.length) formData.append("tags", tags.join(","));
  if (message) formData.append("message", message);
  return request("/workflows", { method: "POST", body: formData });
}

/** Replace a workflow's file; the previous content stays in its history. */
export function replaceWorkflowFile(
  id: string,
  file: File,
  message?: string
): Promise<WorkflowMetadata> {
  const formData = new FormData();
  formData.append("file", file);
  if (message) formData.append("message", message);
  return request(`/workflows/${id}`, { method: "PUT", body: formData });
}

export function updateWorkflowMetadata(
  id: string,
  data: Schemas["WorkflowUpdateMetadataRequest"]
): Promise<WorkflowMetadata> {
  return request(`/workflows/${id}`, { method: "PATCH", json: data });
}

export function deleteWorkflow(id: string): Promise<void> {
  return requestVoid(`/workflows/${id}`, { method: "DELETE" });
}

/** Download the current .swwf file. */
export function downloadWorkflow(id: string): Promise<Blob> {
  return requestBlob(`/workflows/${id}/download`);
}

/** Revision history, newest first. */
export function listWorkflowRevisions(id: string): Promise<WorkflowRevisionListResponse> {
  return request(`/workflows/${id}/revisions`);
}

/** Download the .swwf file of one revision. */
export function downloadWorkflowRevision(id: string, revisionId: string): Promise<Blob> {
  return requestBlob(`/workflows/${id}/revisions/${revisionId}/download`);
}

/** Unified text diff between two revisions of a workflow. */
export function getWorkflowDiff(
  id: string,
  fromRevisionId: string,
  toRevisionId: string
): Promise<string> {
  return requestText(`/workflows/${id}/diff`, {
    query: { from: fromRevisionId, to: toRevisionId },
  });
}

/** What changed between two revisions, tool by tool. */
export function getWorkflowStructuredDiff(
  id: string,
  fromRevisionId: string,
  toRevisionId: string
): Promise<WorkflowStructuredDiff> {
  return request(`/workflows/${id}/structured-diff`, {
    query: { from: fromRevisionId, to: toRevisionId },
  });
}

/**
 * Roll back to a prior revision. Non-destructive: the revision's content
 * becomes current and a new revision recording the rollback is appended.
 */
export function rollbackWorkflow(
  id: string,
  revisionId: string,
  message?: string
): Promise<WorkflowMetadata> {
  return request(`/workflows/${id}/revisions/${revisionId}/rollback`, {
    method: "POST",
    json: message ? { message } : {},
  });
}
