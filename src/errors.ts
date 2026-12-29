export type S15ErrorCode =
  | 'WEBHID_UNAVAILABLE'
  | 'DEVICE_NOT_FOUND'
  | 'AMBIGUOUS_DEVICE'
  | 'INVALID_INTERFACE'
  | 'INVALID_STATE'
  | 'OPEN_FAILED'
  | 'CLOSE_FAILED'
  | 'RECONNECT_FAILED'
  | 'TRANSPORT_ERROR'
  | 'INVALID_IMAGE'
  | 'IMAGE_ENCODE_FAILED';

export class S15Error extends Error {
  readonly code: S15ErrorCode;

  constructor(code: S15ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'S15Error';
    this.code = code;
  }
}

export class S15TransportError extends S15Error {
  readonly operation: string;
  readonly reportIndex: number;
  readonly reportCount: number;

  constructor(operation: string, reportIndex: number, reportCount: number, cause: unknown) {
    super(
      'TRANSPORT_ERROR',
      `${operation} failed at output report ${String(reportIndex + 1)}/${String(reportCount)}.`,
      { cause },
    );
    this.name = 'S15TransportError';
    this.operation = operation;
    this.reportIndex = reportIndex;
    this.reportCount = reportCount;
  }
}
