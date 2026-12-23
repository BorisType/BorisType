/**
 * WSHCM Client - клиент для работы с WebSoft HCM через Kestrel
 *
 * @module wshcm
 */

export { WshcmClient, provisionKestrelComponent } from "./client.js";
export { Evaluator, type EvaluatorInitializeOptions } from "./evaluator.js";
export { executeXQuery } from "./xquery.js";
export type { XQueryOptions, XQueryResult } from "./xquery.js";
export { WshcmException, UnauthorizedError, WshcmRequestError, WshcmSoapFault, WshcmDispatchError } from "./exceptions.js";
// Pure XML codecs retained for compatibility. Only the installer sends SOAP over HTTP.
export { renderRequest, parseResponse } from "./soap-utils.js";
export { WshcmUploader } from "./uploader.js";
export { WshcmDownloader, type WshcmDownloaderOptions, type DownloadProgressCallback, type DownloadResult } from "./downloader.js";
export type { WshcmClientOptions, WshcmRequestOptions, WshcmValue } from "./types.js";
export type { WshcmUploaderOptions, UploadProgressCallback, UploadPlan } from "./uploader.js";

export { cleanExpiredSharedFiles } from "./hcm/shared-file-cleanup.js";
export type { TransferFile, TransferFileOptions } from "./hcm/transfer-files.js";
export { WshcmCache } from "./hcm/cache.js";
export type { ResourceInspection } from "./hcm/resources.js";
export type { PageTree } from "./hcm/page-tree.js";
export type { ObjectLinksResult } from "./hcm/object-links.js";
export { WshcmApi } from "./hcm/api.js";
export type { SystemInfoResult, SystemInfoSummary } from "./hcm/system-info.js";
export { WshcmExecutionError } from "./hcm/execute.js";
export type { ExecutionResult, ExecutionErrorDetails } from "./hcm/execute.js";
export { WshcmRunAgentError } from "./hcm/run-agent.js";
export type { RunAgentErrorDetails, RunAgentInput, RunAgentResult } from "./hcm/run-agent.js";
export type { ObjectDataTypesInput, ObjectDataTypesResult, ObjectTypesInput, ObjectTypesResult } from "./hcm/object-types.js";
export { WshcmCustomFieldDefinitions, parseCustomFieldDeclaration, readCustomFieldDeclaration } from "./hcm/custom-fields.js";
export { customFieldStartupSchema } from "./hcm/custom-field-xml.js";
export type {
  CustomFieldDeclaration,
  CustomFieldScope,
  CustomFieldDefinitions,
  CustomFieldTemplateList,
  CustomFieldPatchResult,
  GetCustomFieldDefinitionsInput,
  ListCustomFieldTemplatesInput,
  PatchCustomFieldDefinitionsInput,
} from "./hcm/custom-fields.js";
export { fileTextSchemas, objectByIdSchemas, wshcmSchemas } from "./hcm/schemas.js";
export { WshcmObjectDeleteError, WshcmObjectError } from "./hcm/object-error.js";
export type { WshcmObjectDeleteErrorDetails, WshcmObjectErrorDetails } from "./hcm/object-error.js";
export type { WshcmEvaluator } from "./hcm/types.js";

export { WshcmPackages } from "./hcm/packages/service.js";
export { WshcmPackageError } from "./hcm/packages/contracts.js";
export * from "./hcm/packages/schemas.js";
export type * from "./hcm/packages/contracts.js";
export type { PackageArtifact } from "./hcm/packages/artifacts.js";
export type * from "./hcm/packages/service.js";
export { getBundledKestrelIdentity } from "./hcm/runtime/kestrel.js";

export type { TransportStatus } from "./hcm/runtime/kestrel.js";
export type { GenerationAction, GenerationResult, TransportDiagnostics } from "./hcm/runtime/diagnostics.js";
