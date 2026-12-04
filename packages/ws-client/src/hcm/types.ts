export type FileMethod =
  "ReadJson" | "WriteJson" | "ListJson" | "DeleteJson" | "EditJson" | "CreateDirectoryJson" | "InfoJson" | "MoveJson" | "FindJson";
type TransferMethod = "DownloadInfo" | "DownloadChunk" | "UploadBegin" | "UploadChunk" | "UploadFinish" | "UploadCancel";
export type DirectFileCall = (method: FileMethod | TransferMethod, path: string, options: object) => Promise<unknown>;

/** Run the installed revision of this source on the answering node. */
export type DirectScriptCall = (source: string) => Promise<unknown>;

/** An evaluator owned and closed by the caller. */
export interface WshcmEvaluator {
  /** Native About report encoded as a JSON string, preserving line endings. */
  readonly directSystemReport?: () => Promise<string>;
  readonly directScriptCall?: DirectScriptCall;
  readonly directFileCall?: DirectFileCall;
  /** Present for evaluators backed by a temporary server module. */
  readonly moduleUrl?: string;
  eval(code: string): Promise<unknown>;
}
