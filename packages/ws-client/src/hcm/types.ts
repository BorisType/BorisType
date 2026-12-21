import type { WshcmRequestOptions } from "../types.js";
export type FileMethod =
  | "ReadJson"
  | "WriteTextJson"
  | "EditTextJson"
  | "WriteJson"
  | "ListJson"
  | "DeleteJson"
  | "EditJson"
  | "CreateDirectoryJson"
  | "InfoJson"
  | "MoveJson"
  | "FindJson";
type TransferMethod = "DownloadInfo" | "DownloadChunk" | "UploadPlan" | "UploadBegin" | "UploadChunk" | "UploadFinish" | "UploadCancel";
export type DirectFileCall = (method: FileMethod | TransferMethod, path: string, options: object) => Promise<unknown>;

export type ObjectReadOperation =
  "package_target" | "page_tree" | "object_links" | "get_object" | "get_form" | "list_types" | "list_data_types";
/** JSON response from a fixed, read-only operation on the answering node. */
export type DirectObjectRead = (operation: ObjectReadOperation, input: object) => Promise<string>;

export type PlatformRoute =
  "objects/mutate" | "execute" | "xquery" | "agents/run" | "cache" | "resources/inspect" | "custom-fields" | "packages";
/** A fixed operation on the answering node. Returns its native JSON envelope. */
export type DirectPlatformCall = (route: PlatformRoute, input: object, options?: WshcmRequestOptions) => Promise<string>;

/** Direct operations on one Kestrel generation. No script or SOAP fallback. */
export interface WshcmEvaluator {
  readonly directPlatformCall: DirectPlatformCall;
  readonly directObjectRead: DirectObjectRead;
  /** Native About report encoded as a JSON string, preserving line endings. */
  readonly directSystemReport: () => Promise<string>;
  readonly directFileCall: DirectFileCall;
}
