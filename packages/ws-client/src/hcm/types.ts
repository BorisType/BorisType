export type FileMethod =
  "ReadJson" | "WriteJson" | "ListJson" | "DeleteJson" | "EditJson" | "CreateDirectoryJson" | "InfoJson" | "MoveJson" | "FindJson";
type TransferMethod = "DownloadInfo" | "DownloadChunk" | "UploadBegin" | "UploadChunk" | "UploadFinish" | "UploadCancel";
export type DirectFileCall = (method: FileMethod | TransferMethod, path: string, options: object) => Promise<unknown>;

/** Run the installed revision of this source on the answering node. */
export type DirectScriptCall = (source: string) => Promise<unknown>;

export type ObjectReadOperation = "get_object" | "get_form" | "list_types" | "list_data_types";
/** JSON response from a fixed, read-only operation on the answering node. */
export type DirectObjectRead = (operation: ObjectReadOperation, input: object) => Promise<string>;

export type PlatformRoute = "objects/mutate" | "xquery" | "agents/run" | "custom-fields" | "packages";
/** A fixed operation on the answering node. Returns its native JSON envelope. */
export type DirectPlatformCall = (route: PlatformRoute, input: object) => Promise<string>;

/** An evaluator owned and closed by the caller. */
export interface WshcmEvaluator {
  readonly directPlatformCall?: DirectPlatformCall;
  readonly directObjectRead?: DirectObjectRead;
  /** Native About report encoded as a JSON string, preserving line endings. */
  readonly directSystemReport?: () => Promise<string>;
  readonly directScriptCall?: DirectScriptCall;
  readonly directFileCall?: DirectFileCall;
  /** Present for evaluators backed by a temporary server module. */
  readonly moduleUrl?: string;
  eval(code: string): Promise<unknown>;
}
