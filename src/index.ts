export { StreonorS15 } from './device.js';
export type { S15ConnectionState, S15DeckSnapshot, S15SourceImage } from './device.js';
export { S15Error, S15TransportError } from './errors.js';
export type { S15ErrorCode } from './errors.js';
export type { S15ImageOptions, S15ImageSource } from './image.js';
export { getS15DeviceInfo } from './interface.js';
export type { S15DeviceCandidate, S15DeviceInfo } from './interface.js';
export {
  ALL_WIRE_KEYS,
  INPUT_REPORT_SIZE,
  KEY_LAYOUT,
  MAIN_KEY_IMAGE_SIZE,
  MAX_JPEG_SIZE,
  OUTPUT_REPORT_SIZE,
  PRODUCT_ID,
  S15_DEVICE_FILTER,
  STRIP_IMAGE_SIZE,
  STRIP_KEYS,
  VENDOR_ID,
  VENDOR_USAGE,
  VENDOR_USAGE_PAGE,
  imageSizeForKey,
  isMainWireKey,
  isStripWireKey,
  keyForPosition,
  positionForKey,
} from './model.js';
export type { S15KeyEvent, S15KeyPosition } from './model.js';
export { parseKeyReport } from './protocol.js';
export type { S15JpegImage } from './protocol.js';
