export {
  safeGet,
  createNullProtoRecord,
  safeJsonParse,
  validateExternalUrl,
  sanitizeImageSrc,
  type ExternalUrlPolicy,
  type ExternalUrlValidation,
  type SafeJsonResult,
} from "./safe-map";

export {
  HttpPrimitiveError,
  createTimedAbortSignal,
  matchesRasterImageMagicBytes,
  readStreamWithByteCap,
  fetchExternalBytes,
  fetchExternalJson,
  fetchLocalApiJson,
  type TimedAbortHandle,
  type ExternalBytesFetchOptions,
  type ExternalBytesFetchResult,
  type ExternalJsonFetchOptions,
  type LocalApiFetchOptions,
  type LocalApiFetchResult,
} from "./http";

export {
  ApiError,
  readBoundedJsonBody,
  classifyApiError,
  apiErrorResponse,
} from "./api";

export { MonotonicRequestGuard } from "./request-guard";
